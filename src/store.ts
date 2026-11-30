import type { PGlite } from '@electric-sql/pglite';
import { maxAttempts } from './contracts.ts';
import type { Attempt, LeadInput, LeadStatus } from './contracts.ts';

export type Delivery = LeadInput & { number: number };
export type DeliveryOutcome = { httpStatus: number | null; error: string | null; retryable: boolean };

type Lead = LeadInput & {
  status: LeadStatus;
  receivedAt: Date;
  nextAttemptAt: Date | null;
};

const leadFields = `event_id AS "eventId", name, email, source, simulate_failure AS "simulateFailure"`;

export function createStore(db: PGlite) {
  return {
    async pruneDemoHistory() {
      const expired = "status IN ('delivered', 'failed') AND received_at < now() - interval '1 hour'";
      await db.transaction(async tx => {
        await tx.query(`DELETE FROM attempts WHERE event_id IN (SELECT event_id FROM leads WHERE ${expired})`);
        await tx.query(`DELETE FROM leads WHERE ${expired}`);
      });
    },

    async initialize() {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS leads (
          event_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL,
          source TEXT NOT NULL,
          simulate_failure BOOLEAN NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'processing', 'retrying', 'delivered', 'failed')),
          attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
          received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          next_attempt_at TIMESTAMPTZ DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS leads_waiting ON leads (next_attempt_at, received_at, event_id)
          WHERE status IN ('pending', 'retrying');
        CREATE TABLE IF NOT EXISTS attempts (
          event_id TEXT NOT NULL REFERENCES leads (event_id),
          number INTEGER NOT NULL CHECK (number > 0),
          status TEXT NOT NULL DEFAULT 'processing'
            CHECK (status IN ('processing', 'succeeded', 'failed')),
          http_status INTEGER,
          started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          finished_at TIMESTAMPTZ,
          error TEXT,
          PRIMARY KEY (event_id, number)
        );
      `);

      await db.transaction(async tx => {
        await tx.query(`
          UPDATE attempts SET status = 'failed', finished_at = now(), error = $1
          WHERE status = 'processing'
        `, ['Execução interrompida. A entrega anterior não foi confirmada.']);
        await tx.query(`
          UPDATE leads SET
            status = CASE WHEN attempt_count < $1 THEN 'retrying' ELSE 'failed' END,
            next_attempt_at = CASE WHEN attempt_count < $1 THEN now() ELSE NULL END
          WHERE status = 'processing'
        `, [maxAttempts]);
      });
    },

    async receive(lead: LeadInput) {
      const inserted = await db.query<{ event_id: string }>(`
        INSERT INTO leads (event_id, name, email, source, simulate_failure)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (event_id) DO NOTHING
        RETURNING event_id
      `, [lead.eventId, lead.name, lead.email, lead.source, lead.simulateFailure]);
      if (inserted.rows.length) return 'new' as const;

      const existing = await db.query<LeadInput>(`
        SELECT ${leadFields} FROM leads WHERE event_id = $1
      `, [lead.eventId]);
      const previous = existing.rows[0];
      if (previous.name === lead.name && previous.email === lead.email &&
          previous.source === lead.source && previous.simulateFailure === lead.simulateFailure) {
        return 'duplicate' as const;
      }
      return 'conflict' as const;
    },

    async find(eventId: string) {
      return db.transaction(async tx => {
        const { rows: [lead] } = await tx.query<Lead>(`
          SELECT ${leadFields}, status, received_at AS "receivedAt", next_attempt_at AS "nextAttemptAt"
          FROM leads WHERE event_id = $1
        `, [eventId]);
        if (!lead) return null;

        const { rows: attempts } = await tx.query<Attempt>(`
          SELECT number, status, http_status AS "httpStatus", started_at AS "startedAt",
            finished_at AS "finishedAt", error
          FROM attempts WHERE event_id = $1 ORDER BY number
        `, [eventId]);
        return { ...lead, attempts };
      });
    },

    async hasReadyDelivery() {
      const { rows: [result] } = await db.query<{ ready: boolean }>(`
        SELECT EXISTS (
          SELECT 1 FROM leads WHERE status IN ('pending', 'retrying') AND next_attempt_at <= now()
        ) AS ready
      `);
      return result.ready;
    },

    async claim() {
      return db.transaction(async tx => {
        const { rows: [delivery] } = await tx.query<Delivery>(`
          UPDATE leads SET status = 'processing', attempt_count = attempt_count + 1, next_attempt_at = NULL
          WHERE event_id = (
            SELECT event_id FROM leads
            WHERE status IN ('pending', 'retrying') AND next_attempt_at <= now()
            ORDER BY next_attempt_at, received_at, event_id
            LIMIT 1
            FOR UPDATE SKIP LOCKED
          )
          RETURNING ${leadFields}, attempt_count AS number
        `);
        if (!delivery) return null;

        await tx.query('INSERT INTO attempts (event_id, number) VALUES ($1, $2)', [delivery.eventId, delivery.number]);
        return delivery;
      });
    },

    async finish(delivery: Delivery, outcome: DeliveryOutcome, retryDelayMs: number) {
      const shouldRetry = outcome.retryable && delivery.number < maxAttempts;
      const leadStatus = outcome.error === null ? 'delivered' : shouldRetry ? 'retrying' : 'failed';
      const attemptStatus = outcome.error === null ? 'succeeded' : 'failed';

      await db.transaction(async tx => {
        await tx.query(`
          UPDATE attempts SET status = $3, http_status = $4, finished_at = now(), error = $5
          WHERE event_id = $1 AND number = $2
        `, [delivery.eventId, delivery.number, attemptStatus, outcome.httpStatus, outcome.error]);
        await tx.query(`
          UPDATE leads SET status = $2,
            next_attempt_at = CASE WHEN $2 = 'retrying' THEN now() + $3 * interval '1 millisecond' ELSE NULL END
          WHERE event_id = $1
        `, [delivery.eventId, leadStatus, retryDelayMs]);
      });
    },
  };
}

export type LeadStore = ReturnType<typeof createStore>;
