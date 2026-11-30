import type { Delivery, DeliveryOutcome, LeadStore } from './store.ts';

const pollIntervalMs = 200;
const webhookTimeoutMs = 5_000;

function outcomeFromStatus(status: number): DeliveryOutcome {
  return {
    httpStatus: status,
    error: status >= 200 && status < 300 ? null : `Destino respondeu HTTP ${status}.`,
    retryable: status === 408 || status === 429 || (status >= 500 && status <= 599),
  };
}

async function sendDelivery(delivery: Delivery, webhookUrl?: string): Promise<DeliveryOutcome> {
  if (!webhookUrl) {
    const failFirst = delivery.simulateFailure && delivery.number === 1;
    return outcomeFromStatus(failFirst ? 503 : 200);
  }

  const { eventId, name, email, source, simulateFailure, number } = delivery;
  const timeout = AbortSignal.timeout(webhookTimeoutMs);
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': eventId },
      body: JSON.stringify({ eventId, lead: { name, email, source }, attempt: number, simulateFailure }),
      redirect: 'manual',
      signal: timeout,
    });
    await response.body?.cancel().catch(() => {});
    return outcomeFromStatus(response.status);
  } catch {
    return {
      httpStatus: null,
      error: timeout.aborted ? 'O destino demorou demais para responder.' : 'Falha de conexão com o destino.',
      retryable: true,
    };
  }
}

export function startWorker(store: LeadStore, retryDelayMs: number, webhookUrl?: string) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let active = Promise.resolve();

  async function deliverOne() {
    const delivery = await store.claim();
    if (!delivery) return;
    const outcome = await sendDelivery(delivery, webhookUrl);
    await store.finish(delivery, outcome, retryDelayMs);
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(() => {
      active = deliverOne()
        .catch(() => console.error('O processo de entrega não conseguiu atualizar a fila.'))
        .finally(schedule);
    }, pollIntervalMs);
  }

  schedule();
  return async function stop() {
    stopped = true;
    clearTimeout(timer);
    await active;
  };
}
