import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

const webhookPath = '/webhook/lead-delivery-demo';
const maxBodyBytes = 16 * 1024;
const digest = value => createHash('sha256').update(value).digest();

export async function startGateway({ port, token, webhookUrl, host = '0.0.0.0' }) {
  if (!token || token.length < 32) throw new Error('Configure um N8N_WEBHOOK_TOKEN com pelo menos 32 caracteres.');
  const expected = digest(`Bearer ${token}`);
  let ready = false;

  const server = createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(body);
    };
    if (req.method === 'GET' && req.url === '/health') return reply(200, '{"ok":true}');

    const check = req.method === 'GET' && req.url === '/ready';
    const deliver = req.method === 'POST' && req.url === webhookPath;
    if (!check && !deliver) return reply(404, '{"error":"not_found"}');
    if (!timingSafeEqual(digest(req.headers.authorization || ''), expected)) {
      return reply(401, '{"error":"unauthorized"}');
    }
    if (!ready) return reply(503, '{"error":"warming_up"}');
    if (check) return reply(200, '{"ok":true}');

    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBodyBytes) {
          res.setHeader('Connection', 'close');
          return reply(413, '{"error":"body_too_large"}');
        }
        chunks.push(chunk);
      }
      const result = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': req.headers['idempotency-key'] || '',
        },
        body: Buffer.concat(chunks).toString('utf8'),
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
      if ([200, 400, 503].includes(result.status)) return reply(result.status, await result.text());
      await result.body?.cancel();
    } catch {
      // A API registra a indisponibilidade de transporte como uma falha transitória.
    }
    reply(502, '{"error":"destination_unavailable"}');
  });

  server.requestTimeout = 20_000;
  server.listen(port, host);
  await once(server, 'listening');
  return {
    port: server.address().port,
    markReady: () => { ready = true; },
    close: () => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}
