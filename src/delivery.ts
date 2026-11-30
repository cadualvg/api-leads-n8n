import type { Delivery, DeliveryOutcome, LeadStore } from './store.ts';

const pollIntervalMs = 200;
type Destination = { webhookUrl?: string; readyUrl?: string; webhookToken?: string };

function outcomeFromStatus(status: number): DeliveryOutcome {
  return {
    httpStatus: status,
    error: status >= 200 && status < 300 ? null : `Destino respondeu HTTP ${status}.`,
    retryable: status === 408 || status === 429 || (status >= 500 && status <= 599),
  };
}

async function sendDelivery(delivery: Delivery, { webhookUrl, webhookToken }: Destination): Promise<DeliveryOutcome> {
  if (!webhookUrl) {
    const failFirst = delivery.simulateFailure && delivery.number === 1;
    return outcomeFromStatus(failFirst ? 503 : 200);
  }

  const { eventId, name, email, source, simulateFailure, number } = delivery;
  const timeout = AbortSignal.timeout(webhookToken ? 22_000 : 5_000);
  const headers = new Headers({ 'Content-Type': 'application/json', 'Idempotency-Key': eventId });
  if (webhookToken) headers.set('Authorization', `Bearer ${webhookToken}`);
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers,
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

export function startWorker(store: LeadStore, retryDelayMs: number, destination: Destination = {}) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let active = Promise.resolve();
  let checkAfter = 0;
  let readyUntil = 0;

  async function destinationReady() {
    const { readyUrl, webhookToken } = destination;
    if (!readyUrl || Date.now() < readyUntil) return true;
    if (Date.now() < checkAfter || !await store.hasReadyDelivery()) return false;
    try {
      const response = await fetch(readyUrl, {
        headers: { Authorization: `Bearer ${webhookToken}` },
        signal: AbortSignal.timeout(20_000),
        redirect: 'manual',
      });
      const ready = response.ok && (await response.json()).ok === true;
      if (ready) readyUntil = Date.now() + 5_000;
      else await response.body?.cancel().catch(() => {});
      return ready;
    } catch {
      return false;
    } finally {
      checkAfter = Date.now() + 2_500;
    }
  }

  async function deliverOne() {
    if (!await destinationReady()) return;
    const delivery = await store.claim();
    if (!delivery) return;
    const outcome = await sendDelivery(delivery, destination);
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
