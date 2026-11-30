import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

const webhookUrl = 'http://127.0.0.1:5678/webhook/lead-delivery-demo';
const n8nEnv = {
  ...process.env,
  N8N_USER_FOLDER: `${process.cwd()}/.runtime/n8n-demo`,
  N8N_LISTEN_ADDRESS: '127.0.0.1',
  N8N_HOST: '127.0.0.1',
  N8N_PORT: '5678',
  N8N_RUNNERS_BROKER_LISTEN_ADDRESS: '127.0.0.1',
  // Webhook, Edit Fields e Respond to Webhook executam sem um runner de Code.
  N8N_RUNNERS_MODE: 'external',
  N8N_RUNNERS_AUTH_TOKEN: randomBytes(32).toString('hex'),
  NODE_OPTIONS: '--max-old-space-size=256',
  N8N_DIAGNOSTICS_ENABLED: 'false',
  N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
  N8N_TEMPLATES_ENABLED: 'false',
  N8N_PYTHON_ENABLED: 'false',
  N8N_COMMUNITY_PACKAGES_ENABLED: 'false',
  EXECUTIONS_DATA_SAVE_ON_SUCCESS: 'none',
  EXECUTIONS_DATA_SAVE_ON_ERROR: 'none',
  NODES_INCLUDE: JSON.stringify(['n8n-nodes-base.webhook', 'n8n-nodes-base.set', 'n8n-nodes-base.respondToWebhook']),
};

const children = new Set();
const startup = new AbortController();
const shutdown = () => {
  startup.abort();
  for (const child of children) child.kill('SIGTERM');
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
let demo;

function run(command, args, env) {
  const child = spawn(command, args, { env, stdio: 'inherit' });
  children.add(child);
  child.once('exit', () => children.delete(child));
  return once(child, 'exit');
}

async function configure(args) {
  const [code] = await run('n8n', args, n8nEnv);
  if (code !== 0) throw new Error(`n8n ${args[0]} falhou.`);
}

async function ready() {
  const deadline = Date.now() + 300_000;
  let lastStatus = 'sem resposta';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        signal: AbortSignal.any([startup.signal, AbortSignal.timeout(6_000)]),
      });
      const result = await response.json();
      lastStatus = `HTTP ${response.status}`;
      if (response.status === 400 && result.error === 'invalid_request') return;
    } catch { /* O webhook ainda está iniciando. */ }
    await wait(2_000, undefined, { signal: startup.signal });
  }
  throw new Error(`O webhook de demonstração não ficou disponível (${lastStatus}).`);
}

try {
  if (process.argv.includes('--prepare')) {
    await configure(['import:workflow', '--input=n8n/lead-delivery.json']);
    await configure(['publish:workflow', '--id=leadDeliveryDemo01']);
  } else {
    console.log('Iniciando o n8n de demonstração.');
    const n8n = run('n8n', ['start'], n8nEnv);
    await Promise.race([ready(), n8n.then(([code, signal]) => {
      throw new Error(`O n8n encerrou durante a inicialização (${signal || code}).`);
    })]);
    console.log('Webhook ativo. Iniciando a API de leads.');
    const { startDemo } = await import('../src/server.ts');
    demo = await startDemo({
      host: '0.0.0.0',
      port: Number(process.env.PORT || 3100),
      publicDemo: true,
      dataDir: process.env.DATA_DIR || 'memory://',
      webhookUrl,
    });
    console.log(`API de leads disponível em ${demo.origin}`);
    const [code, signal] = await n8n;
    process.exitCode = signal === 'SIGTERM' ? 0 : code || 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  shutdown();
  await demo?.close();
}
