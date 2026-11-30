import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const origin = new URL(process.argv[2]);
const mode = process.argv[3] || 'n8n';
assert.ok(['n8n', 'simulated'].includes(mode), 'Modo de teste desconhecido.');
const request = (path, options = {}) => fetch(new URL(path, origin), { signal: AbortSignal.timeout(15_000), ...options });
const startDeadline = Date.now() + 150_000;
let remoteDestination = false;
while (true) {
  const result = await request('/api/demo').catch(() => null);
  if (result?.ok) {
    const config = await result.json();
    assert.equal(config.mode, mode);
    remoteDestination = config.remoteDestination === true;
    break;
  }
  if (Date.now() >= startDeadline) throw new Error('A demo não ficou disponível.');
  await wait(1_500);
}

const home = await request('/');
assert.equal(home.status, 200);
assert.match(await home.text(), /O que acontece com o lead\?/);

function submit(data) {
  return request('/api/leads', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
}

async function checkScenario(simulateFailure) {
  const eventId = randomUUID();
  const data = {
    eventId,
    name: simulateFailure ? 'Rafa Lima' : 'Alex Silva',
    email: simulateFailure ? 'rafa@example.test' : 'alex@example.test',
    source: 'Demo do portfólio', simulateFailure,
  };
  const first = await submit(data);
  assert.equal(first.status, 202);
  assert.deepEqual(await first.json(), { eventId, duplicate: false });
  if (!simulateFailure) {
    const second = await submit(data);
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), { eventId, duplicate: true });
    const rejected = await submit({ ...data, email: 'outro@example.test' });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).code, 'demo_fixture_only');
  }
  const deadline = Date.now() + (remoteDestination ? 300_000 : 15_000);
  while (Date.now() < deadline) {
    const response = await request(`/api/leads/${eventId}`);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.notEqual(result.status, 'failed', JSON.stringify(result.attempts));
    if (result.status === 'delivered') {
      assert.deepEqual(result.attempts.map(attempt => attempt.httpStatus), simulateFailure ? [503, 200] : [200]);
      console.log(simulateFailure ? 'Reenvio verificado: HTTP 503 → 200.' : 'Duplicidade verificada: HTTP 202 → 200, uma entrega.');
      return;
    }
    await wait(400);
  }
  throw new Error('O histórico não confirmou a entrega.');
}

await checkScenario(false);
await checkScenario(true);
