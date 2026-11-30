const elements = {
  mode: document.getElementById('mode'),
  state: document.getElementById('state'),
  feedback: document.getElementById('feedback'),
  duplicate: document.getElementById('duplicate'),
  retry: document.getElementById('retry'),
  prediction: document.getElementById('prediction'),
  choices: document.getElementById('choices'),
  question: document.getElementById('question'),
  choiceA: document.getElementById('choice-a'),
  choiceB: document.getElementById('choice-b'),
  launch: document.getElementById('launch'),
  predictionResult: document.getElementById('prediction-result'),
  route: document.getElementById('route'),
  routeDestination: document.getElementById('route-destination'),
  run: document.getElementById('run'),
  eventId: document.getElementById('event-id'),
  leadName: document.getElementById('lead-name'),
  receipts: document.getElementById('receipts'),
  receiptEmpty: document.getElementById('receipt-empty'),
  attempts: document.getElementById('attempts'),
  attemptEmpty: document.getElementById('attempt-empty'),
};

const stateStyles = {
  pending: ['Na fila', 'neutral', 'queue'],
  processing: ['Enviando', 'neutral', 'sending'],
  retrying: ['Reenvio agendado', 'warning', 'retry'],
  delivered: ['Entregue', 'positive', 'done'],
  failed: ['Falha na entrega', 'danger', 'error'],
};

const predictions = {
  duplicate: ['Quantos eventos ficam gravados?', 'Um evento', 'Dois eventos'],
  retry: ['O que acontece depois do HTTP 503?', 'Há uma nova tentativa', 'A entrega é encerrada'],
};

const timeFormat = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
});

let running = false;
let scenario = 'duplicate';
let remoteDestination = false;
const attemptRows = new Map();

function selectScenario(next) {
  if (running || scenario === next) return;
  scenario = next;
  elements.duplicate.setAttribute('aria-pressed', String(next === 'duplicate'));
  elements.retry.setAttribute('aria-pressed', String(next === 'retry'));
  const [question, first, second] = predictions[next];
  elements.question.textContent = question;
  elements.choiceA.textContent = first;
  elements.choiceB.textContent = second;
  elements.prediction.reset();
  elements.run.hidden = true;
  elements.predictionResult.hidden = true;
  elements.route.dataset.stage = 'idle';
  updateText(elements.state, 'Aguardando');
  updateText(elements.feedback, 'Rode um cenário para acompanhar a fila e as tentativas de entrega.');
}

function updateText(element, text, tone = 'neutral') {
  if (element.textContent !== text) element.textContent = text;
  element.dataset.tone = tone;
}

function formatTime(value) {
  return timeFormat.format(new Date(value));
}

function requestError(result) {
  const detail = result.data?.message ?? result.data?.erro ?? result.data?.error;
  return typeof detail === 'string' ? detail : `A API respondeu com HTTP ${result.status}.`;
}

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
      ...options,
    });
  } catch (error) {
    const message = error.name === 'TimeoutError'
      ? 'A API demorou para responder.'
      : 'Falha de conexão com a API.';
    throw new Error(message, { cause: error });
  }
  const data = await response.json().catch(() => null);
  return { data, ok: response.ok, status: response.status };
}

function timelineItem({ title, badge, detail, at, tone = 'neutral' }) {
  const item = document.createElement('li');
  item.className = 'timeline-item';
  item.dataset.tone = tone;

  const heading = document.createElement('div');
  heading.className = 'timeline-title';

  const label = document.createElement('strong');
  label.textContent = title;
  const status = document.createElement('span');
  status.className = 'pill';
  updateText(status, badge, tone);
  heading.append(label, status);

  const description = document.createElement('p');
  description.className = 'timeline-detail';
  description.textContent = detail;

  const time = document.createElement('time');
  time.className = 'timeline-time';
  time.dateTime = at;
  time.textContent = formatTime(at);

  item.append(heading, description, time);
  return item;
}

function showReceipt(result) {
  const duplicate = result.data?.duplicate === true;
  let detail = requestError(result);
  if (result.ok) {
    detail = duplicate ? 'Mesmo ID. A API reaproveitou o evento existente.' : 'Novo evento gravado e colocado na fila.';
  }
  elements.receipts.append(timelineItem({
    title: 'POST /api/leads',
    badge: `HTTP ${result.status}`,
    detail,
    at: new Date().toISOString(),
    tone: result.ok ? 'positive' : 'danger',
  }));
  elements.receiptEmpty.hidden = true;
}

async function sendLead(lead, duplicate) {
  const result = await request('/api/leads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(lead),
  });
  showReceipt(result);
  if (!result.ok) throw new Error(requestError(result));
  if (result.data?.eventId !== lead.eventId || result.data?.duplicate !== duplicate) {
    throw new Error('A resposta da API divergiu do cenário executado.');
  }
}

function showAttempt(attempt) {
  const tone = { processing: 'neutral', succeeded: 'positive', failed: 'warning' }[attempt.status];
  const details = {
    processing: 'Aguardando a resposta do destino.',
    succeeded: 'O destino confirmou a entrega.',
    failed: attempt.error || 'A confirmação do destino falhou.',
  };
  const badge = attempt.httpStatus ? `HTTP ${attempt.httpStatus}` : attempt.status === 'processing' ? 'Enviando' : 'Sem resposta';
  return timelineItem({
    title: `Tentativa ${attempt.number}`,
    badge,
    detail: details[attempt.status],
    at: attempt.finishedAt || attempt.startedAt,
    tone,
  });
}

function showProgress(event) {
  const [label, tone, stage] = stateStyles[event.status];
  updateText(elements.state, label, tone);
  elements.route.dataset.stage = stage;

  for (const attempt of event.attempts) {
    const previous = attemptRows.get(attempt.number);
    const signature = `${attempt.status}|${attempt.httpStatus}|${attempt.finishedAt}`;
    if (previous?.signature === signature) continue;
    const row = showAttempt(attempt);
    if (previous) previous.row.replaceWith(row);
    else elements.attempts.append(row);
    attemptRows.set(attempt.number, { row, signature });
  }
  elements.attemptEmpty.hidden = event.attempts.length > 0;

  if (event.status === 'retrying' && event.nextAttemptAt) {
    updateText(elements.feedback, `Próxima tentativa às ${formatTime(event.nextAttemptAt)}.`, 'warning');
  } else if (event.status === 'pending' && remoteDestination) {
    updateText(elements.feedback, 'Aguardando o n8n. Se estiver em repouso, o destino pode levar alguns minutos para iniciar.');
  } else if (event.status !== 'failed' && event.status !== 'delivered') {
    updateText(elements.feedback, 'Acompanhando a entrega do evento.');
  }
}

async function waitForDelivery(eventId) {
  const path = `/api/leads/${encodeURIComponent(eventId)}`;
  const deadline = Date.now() + (remoteDestination ? 300_000 : 50_000);
  while (Date.now() < deadline) {
    const result = await request(path);
    if (!result.ok) throw new Error(requestError(result));
    showProgress(result.data);
    if (['delivered', 'failed'].includes(result.data.status)) return result.data;
    await new Promise(resolve => setTimeout(resolve, result.data.status === 'pending' && remoteDestination ? 1_000 : 380));
  }
  throw new Error('O acompanhamento expirou. O evento pode continuar na fila.');
}

function summarize(event, simulateFailure) {
  if (event.status === 'failed') {
    updateText(elements.feedback, 'A entrega terminou com falha. Consulte as tentativas abaixo.', 'danger');
    return;
  }

  if (simulateFailure && event.attempts.length > 1) {
    updateText(elements.feedback, 'A entrega foi confirmada após a nova tentativa.', 'positive');
  } else if (simulateFailure) {
    updateText(elements.feedback, 'O destino confirmou a primeira tentativa sem simular falha.');
  } else {
    const count = event.attempts.length;
    const attempts = count === 1 ? '1 tentativa de entrega' : `${count} tentativas de entrega`;
    updateText(elements.feedback, `2 envios à API, 1 evento gravado e ${attempts}.`, 'positive');
  }
}

function revealPrediction(event, simulateFailure, guess) {
  if (guess === null) return;
  const failedWith503 = event.attempts[0]?.httpStatus === 503;
  if (simulateFailure && !failedWith503) return;
  const outcome = simulateFailure && event.attempts.length === 1 ? '1' : '0';
  const matched = guess === outcome;
  const evidence = simulateFailure
    ? (outcome === '0' ? 'A API fez uma nova tentativa com o mesmo ID.' : 'O histórico ficou com uma única tentativa.')
    : 'A chave do evento manteve um único registro.';
  elements.predictionResult.hidden = false;
  updateText(elements.predictionResult, `${matched ? 'Você acertou!' : 'Veja o que aconteceu.'} ${evidence}`, matched ? 'positive' : 'neutral');
}

async function runScenario(event) {
  event.preventDefault();
  if (running) return;
  const simulateFailure = scenario === 'retry';
  const guess = new FormData(elements.prediction).get('guess');
  running = true;
  elements.duplicate.disabled = true;
  elements.retry.disabled = true;
  elements.choices.disabled = true;
  elements.launch.disabled = true;

  updateText(elements.state, 'Executando');
  updateText(elements.feedback, 'Enviando dados fictícios para a API.');
  elements.route.dataset.stage = 'api';
  elements.predictionResult.hidden = true;
  elements.predictionResult.textContent = '';
  elements.run.hidden = true;
  elements.receipts.replaceChildren();
  elements.attempts.replaceChildren();
  attemptRows.clear();
  elements.receiptEmpty.hidden = false;
  elements.attemptEmpty.hidden = false;

  try {
    const lead = {
      eventId: crypto.randomUUID(),
      name: simulateFailure ? 'Rafa Lima' : 'Alex Silva',
      email: simulateFailure ? 'rafa@example.test' : 'alex@example.test',
      source: 'Demo do portfólio',
      simulateFailure,
    };
    elements.eventId.textContent = lead.eventId;
    elements.leadName.textContent = `${lead.name} · ${lead.email}`;
    elements.run.hidden = false;

    await sendLead(lead, false);
    if (!simulateFailure) await sendLead(lead, true);
    const result = await waitForDelivery(lead.eventId);
    summarize(result, simulateFailure);
    revealPrediction(result, simulateFailure, guess);
  } catch (error) {
    updateText(elements.state, 'Execução interrompida', 'danger');
    updateText(elements.feedback, error.message, 'danger');
  } finally {
    running = false;
    elements.duplicate.disabled = false;
    elements.retry.disabled = false;
    elements.choices.disabled = false;
    elements.launch.disabled = false;
    if (document.activeElement === document.body) elements.launch.focus({ preventScroll: true });
  }
}

async function showMode() {
  try {
    const result = await request('/api/demo');
    if (!result.ok || !['n8n', 'simulated'].includes(result.data?.mode)) {
      throw new Error('Modo de entrega indisponível.');
    }
    if (result.data.mode === 'n8n') {
      remoteDestination = result.data.remoteDestination === true;
      updateText(elements.mode, 'Destino n8n', 'positive');
      elements.routeDestination.textContent = 'n8n';
    }
    else updateText(elements.mode, 'Destino simulado', 'warning');
  } catch {
    updateText(elements.mode, 'Destino indisponível', 'danger');
  }
}

elements.duplicate.addEventListener('click', () => selectScenario('duplicate'));
elements.retry.addEventListener('click', () => selectScenario('retry'));
elements.prediction.addEventListener('submit', runScenario);
elements.launch.disabled = false;
void showMode();
