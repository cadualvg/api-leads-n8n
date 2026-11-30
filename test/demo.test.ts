import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as esperar } from 'node:timers/promises';
import { startDemo } from '../src/server.ts';

type Tentativa = { number: number; status: string; httpStatus: number | null };
type Entrega = { eventId: string; status: string; attempts: Tentativa[] };
type Webhook = { eventId: string; attempt: number; simulateFailure: boolean };
type Pedido = Webhook & { idempotencyKey: string | string[] | undefined };

const pedidos: Pedido[] = [];
const n8nReal = process.env.N8N_TEST_WEBHOOK_URL;
let receptor: ReturnType<typeof createServer> | undefined;
let demo: Awaited<ReturnType<typeof startDemo>>;

before(async () => {
  let webhookUrl = n8nReal;
  if (!webhookUrl) {
    receptor = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const corpo = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Webhook;
      pedidos.push({ ...corpo, idempotencyKey: req.headers['idempotency-key'] });
      const falha = corpo.simulateFailure && corpo.attempt === 1;
      res.writeHead(falha ? 503 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: !falha, eventId: corpo.eventId, attempt: corpo.attempt }));
    });
    const servidor = receptor;
    await new Promise<void>((resolve, reject) => {
      servidor.once('error', reject);
      servidor.listen(0, '127.0.0.1', resolve);
    });
    const endereco = servidor.address();
    assert.ok(endereco && typeof endereco !== 'string');
    webhookUrl = `http://127.0.0.1:${endereco.port}/webhook/lead-delivery-demo`;
  }
  demo = await startDemo({ port: 0, dataDir: 'memory://', webhookUrl, retryDelayMs: 120 });
});

after(async () => {
  try {
    await demo?.close();
  } finally {
    const servidor = receptor;
    if (servidor?.listening) {
      await new Promise<void>((resolve, reject) => {
        servidor.close(erro => erro ? reject(erro) : resolve());
      });
    }
  }
});

function leadFicticio(simulateFailure = false) {
  return {
    eventId: randomUUID(),
    name: 'Marina Demo',
    email: 'marina@example.test',
    source: 'landing-page-demo',
    simulateFailure
  };
}

function enviar(origin: string, dados: unknown) {
  return fetch(`${origin}/api/leads`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(dados),
    signal: AbortSignal.timeout(6000)
  });
}

async function aguardarEntrega(origin: string, eventId: string): Promise<Entrega> {
  const limite = Date.now() + 12_000;
  while (Date.now() < limite) {
    const resposta = await fetch(`${origin}/api/leads/${eventId}`, { signal: AbortSignal.timeout(3000) });
    assert.equal(resposta.status, 200);
    const entrega = await resposta.json() as Entrega;
    if (entrega.status === 'delivered') return entrega;
    assert.notEqual(entrega.status, 'failed', JSON.stringify(entrega.attempts));
    await esperar(50);
  }
  throw new Error('Entrega não concluída dentro do tempo esperado.');
}

test('rejeita um lead inválido sem criar o evento', async () => {
  const lead = leadFicticio();
  const resposta = await enviar(demo.origin, { ...lead, email: 'invalido' });
  assert.equal(resposta.status, 400);
  assert.equal((await fetch(`${demo.origin}/api/leads/${lead.eventId}`)).status, 404);
  assert.equal(pedidos.length, 0);
});

test('deduplica duas requisições concorrentes e rejeita conflito com o mesmo ID', async () => {
  const lead = leadFicticio();
  const respostas = await Promise.all([enviar(demo.origin, lead), enviar(demo.origin, lead)]);
  assert.deepEqual(respostas.map(resposta => resposta.status).sort(), [200, 202]);
  for (const resposta of respostas) {
    assert.deepEqual(await resposta.json(), { eventId: lead.eventId, duplicate: resposta.status === 200 });
  }
  assert.equal((await enviar(demo.origin, { ...lead, name: 'Outro nome' })).status, 409);
  const entrega = await aguardarEntrega(demo.origin, lead.eventId);
  assert.deepEqual(entrega.attempts.map(tentativa => tentativa.httpStatus), [200]);
  if (!n8nReal) assert.equal(pedidos.filter(pedido => pedido.eventId === lead.eventId).length, 1);
});

test('mantém a falha 503 e a entrega 200 no histórico do mesmo evento', async () => {
  const lead = leadFicticio(true);
  assert.equal((await enviar(demo.origin, lead)).status, 202);
  const entrega = await aguardarEntrega(demo.origin, lead.eventId);
  assert.deepEqual(entrega.attempts.map(({ number, status, httpStatus }) => [number, status, httpStatus]), [
    [1, 'failed', 503], [2, 'succeeded', 200]
  ]);
  if (!n8nReal) {
    const tentativas = pedidos.filter(pedido => pedido.eventId === lead.eventId);
    assert.deepEqual(tentativas.map(pedido => pedido.attempt), [1, 2]);
    assert.ok(tentativas.every(pedido => pedido.idempotencyKey === lead.eventId));
  }
});

test('conserva a deduplicação e o histórico após reiniciar a API', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'api-leads-n8n-'));
  const lead = leadFicticio();
  try {
    const primeiro = await startDemo({ port: 0, dataDir });
    try {
      assert.equal((await enviar(primeiro.origin, lead)).status, 202);
      await aguardarEntrega(primeiro.origin, lead.eventId);
    } finally {
      await primeiro.close();
    }

    const reiniciado = await startDemo({ port: 0, dataDir });
    try {
      assert.equal((await enviar(reiniciado.origin, lead)).status, 200);
      const entrega = await aguardarEntrega(reiniciado.origin, lead.eventId);
      assert.deepEqual(entrega.attempts.map(tentativa => tentativa.httpStatus), [200]);
    } finally {
      await reiniciado.close();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
