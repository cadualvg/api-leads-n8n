import { startDemo } from './server.ts';

const { env } = process;
const demo = await startDemo({
  port: env.PORT === undefined ? undefined : Number(env.PORT),
  host: env.HOST,
  dataDir: env.DATA_DIR,
  webhookUrl: env.N8N_WEBHOOK_URL,
  readyUrl: env.N8N_READY_URL,
  webhookToken: env.N8N_WEBHOOK_TOKEN,
  publicDemo: env.PUBLIC_DEMO === 'true',
  retryDelayMs: env.RETRY_DELAY_MS === undefined ? undefined : Number(env.RETRY_DELAY_MS),
});

console.log(`Demo da API de leads disponível em ${demo.origin}`);
console.log(env.N8N_WEBHOOK_URL ? 'Destino: webhook do n8n.' : 'Destino: simulador local.');

function shutDown() {
  demo.close().catch(() => {
    console.error('O servidor não conseguiu encerrar corretamente.');
    process.exitCode = 1;
  });
}

process.once('SIGINT', shutDown);
process.once('SIGTERM', shutDown);
