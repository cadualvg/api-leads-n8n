export type LeadInput = {
  eventId: string;
  name: string;
  email: string;
  source: string;
  simulateFailure: boolean;
};

export type LeadStatus = 'pending' | 'processing' | 'retrying' | 'delivered' | 'failed';
export type AttemptStatus = 'processing' | 'succeeded' | 'failed';

export type Attempt = {
  number: number;
  status: AttemptStatus;
  httpStatus: number | null;
  startedAt: Date;
  finishedAt: Date | null;
  error: string | null;
};

export const maxAttempts = 3;

const eventIdPattern = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validEventId(value: string): boolean {
  return eventIdPattern.test(value);
}

export function parseLead(value: unknown): LeadInput | string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return 'Envie um objeto JSON com eventId, name, email e source.';
  }

  const body = value as Record<string, unknown>;
  const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const source = typeof body.source === 'string' ? body.source.trim() : '';

  if (!validEventId(eventId)) return 'Informe um eventId válido de até 80 caracteres.';
  if (!name || name.length > 120) return 'Informe um nome de até 120 caracteres.';
  if (!emailPattern.test(email) || email.length > 254) return 'Informe um e-mail válido.';
  if (!source || source.length > 80) return 'Informe uma origem de até 80 caracteres.';
  if (body.simulateFailure !== undefined && typeof body.simulateFailure !== 'boolean') {
    return 'simulateFailure deve ser booleano.';
  }

  return { eventId, name, email, source, simulateFailure: body.simulateFailure === true };
}
