import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';
import type { ErrorRequestHandler } from 'express';
import { parseLead, validEventId } from './contracts.ts';
import { startWorker } from './delivery.ts';
import { createStore } from './store.ts';

type Options = {
  port?: number; host?: string; dataDir?: string; webhookUrl?: string; readyUrl?: string;
  webhookToken?: string; retryDelayMs?: number; publicDemo?: boolean;
};

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));

export async function startDemo(options: Options = {}): Promise<{ origin: string; close(): Promise<void> }> {
  const {
    port = 3100, host = '127.0.0.1', dataDir = '.data/postgres', webhookUrl, readyUrl,
    webhookToken, retryDelayMs = 2_500, publicDemo = false,
  } = options;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('PORT inválida.');
  if (!Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 300_000) {
    throw new Error('RETRY_DELAY_MS deve estar entre 0 e 300000.');
  }
  if (webhookUrl) {
    const target = URL.parse(webhookUrl);
    if (!target || !['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
      throw new Error('N8N_WEBHOOK_URL deve ser uma URL HTTP ou HTTPS sem credenciais embutidas.');
    }
  }
  if (readyUrl || webhookToken) {
    const ready = readyUrl ? URL.parse(readyUrl) : null;
    if (!ready || !webhookUrl || ready.origin !== new URL(webhookUrl).origin
        || ready.username || ready.password || !webhookToken || webhookToken.length < 32) {
      throw new Error('O destino remoto exige N8N_WEBHOOK_TOKEN e URLs HTTP(S) com a mesma origem e sem credenciais.');
    }
  }

  const dbPath = dataDir === 'memory://' ? dataDir : resolve(dataDir);
  if (dbPath !== 'memory://') await mkdir(dbPath, { recursive: true });
  const db = await PGlite.create(dbPath);
  const store = createStore(db);

  const app = express();
  app.disable('x-powered-by');
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', express.json({ limit: '16kb' }));

  app.get('/api/demo', (_req, res) => {
    res.json({ mode: webhookUrl ? 'n8n' : 'simulated', retryDelayMs, remoteDestination: Boolean(readyUrl) });
  });

  let submissions = 0;
  let windowEnds = 0;
  app.post('/api/leads', async (req, res) => {
    if (publicDemo) {
      const now = Date.now();
      if (now >= windowEnds) {
        windowEnds = now + 60_000;
        submissions = 0;
        await store.pruneDemoHistory();
      }
      if (submissions >= 30) {
        res.set('Retry-After', String(Math.max(1, Math.ceil((windowEnds - now) / 1000))));
        res.status(429).json({ code: 'demo_busy', error: 'A demo está ocupada. Tente novamente em um minuto.' });
        return;
      }
      submissions++;
    }
    const lead = parseLead(req.body);
    if (typeof lead === 'string') {
      res.status(400).json({ code: 'invalid_input', error: lead });
      return;
    }

    if (publicDemo) {
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      const [name, email] = lead.simulateFailure
        ? ['Rafa Lima', 'rafa@example.test'] : ['Alex Silva', 'alex@example.test'];
      if (!uuid.test(lead.eventId) || lead.name !== name || lead.email !== email || lead.source !== 'Demo do portfólio') {
        res.status(400).json({ code: 'demo_fixture_only', error: 'Use os dados fictícios dos cenários da demo.' });
        return;
      }
    }

    const result = await store.receive(lead);
    if (result === 'conflict') {
      res.status(409).json({ code: 'event_conflict', error: 'Já existe um evento com este ID e dados diferentes.' });
      return;
    }

    const duplicate = result === 'duplicate';
    res.status(duplicate ? 200 : 202).json({ eventId: lead.eventId, duplicate });
  });

  app.get('/api/leads/:eventId', async (req, res) => {
    const { eventId } = req.params;
    const lead = validEventId(eventId) ? await store.find(eventId) : null;
    if (!lead) {
      res.status(404).json({ code: 'lead_not_found', error: 'Lead não encontrado.' });
      return;
    }
    res.json(lead);
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ code: 'route_not_found', error: 'Rota não encontrada.' });
  });
  app.use(express.static(publicDir));

  const respondToError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) return next(error);
    const type = error && typeof error === 'object' && 'type' in error ? error.type : null;
    if (type === 'entity.parse.failed' || type === 'entity.too.large' || error instanceof URIError) {
      res.status(400).json({ code: 'invalid_input', error: 'A requisição é inválida ou excede o limite de tamanho.' });
      return;
    }
    console.error('A API não conseguiu concluir a requisição.');
    res.status(500).json({ code: 'internal_error', error: 'Não foi possível concluir a operação.' });
  };
  app.use(respondToError);

  const server = createServer(app);
  try {
    await store.initialize();
    await new Promise<void>((accept, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        accept();
      });
    });
  } catch (error) {
    await db.close();
    throw error;
  }

  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Endereço HTTP indisponível.');
  const ip = address.family === 'IPv6' ? `[${address.address}]` : address.address;
  const origin = `http://${ip}:${address.port}`;
  const stopWorker = startWorker(store, retryDelayMs, { webhookUrl, readyUrl, webhookToken });

  let closing: Promise<void> | undefined;
  function close() {
    closing ??= Promise.all([
      stopWorker(),
      new Promise<void>((accept, reject) => server.close(error => error ? reject(error) : accept())),
    ]).then(() => db.close());
    return closing;
  }

  return { origin, close };
}
