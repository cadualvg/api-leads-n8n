import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

const webhookUrl = 'http://127.0.0.1:5678/webhook/lead-delivery-demo';
const n8nEnv = {
  ...process.env,
  N8N_USER_FOLDER: `${process.cwd()}/.runtime/n8n-demo`,
  N8N_LISTEN_ADDRESS: '127.0.0.1',
  N8N_HOST: '127.0.0.1',
  N8N_PORT: '5678',
  N8N_RUNNERS_BROKER_LISTEN_ADDRESS: '127.0.0.1',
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
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        signal: AbortSignal.any([startup.signal, AbortSignal.timeout(6_000)]),
      });
      const result = await response.json();
      if (response.status === 400 && result.error === 'invalid_request') return;
    } catch { /* O webhook ainda está iniciando. */ }
    await wait(2_000, undefined, { signal: startup.signal });
  }
  throw new Error('O webhook de demonstração não ficou disponível.');
}

try {
  if (process.argv.includes('--prepare')) {
    await configure(['import:workflow', '--input=n8n/lead-delivery.json']);
    await configure(['publish:workflow', '--id=leadDeliveryDemo01']);
    // O banco inicial tem só o workflow fictício. O n8n cria uma nova chave em cada instância.
    await rm(`${n8nEnv.N8N_USER_FOLDER}/.n8n/config`, { force: true });
  } else {
    console.log('Iniciando o n8n de demonstração.');
    const n8n = run('n8n', ['start'], n8nEnv);
    await Promise.race([ready(), n8n.then(([code, signal]) => {
      throw new Error(`O n8n encerrou durante a inicialização (${signal || code}).`);
    })]);
    const api = run('node', ['src/index.ts'], {
      ...process.env,
      HOST: '0.0.0.0',
      PORT: process.env.PORT || '3100',
      PUBLIC_DEMO: 'true',
      DATA_DIR: process.env.DATA_DIR || 'memory://',
      N8N_WEBHOOK_URL: webhookUrl,
    });
    const [code, signal] = await Promise.race([n8n, api]);
    process.exitCode = signal === 'SIGTERM' ? 0 : code || 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  shutdown();
}
