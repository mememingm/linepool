import { Injectable, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { matchOwnlineCode } from '@linepool/contracts/ownline';
import { enqueueAutopilotInboundIfArmed } from '../duplex/autopilot/worker.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { isLeaseFamily } from '../lease-family.js';
import { safeErrorDetails } from '../error-summary.js';
import { OwnlineAnalytics } from './analytics.js';
import { track } from './commerce-analytics.js';
import { lockOwnlineNumber } from './commerce-common.js';
import { enqueueOwnlineForwardJobs } from './forwarding.js';
import { DuplexCopilotService } from '../duplex/copilot/service.js';
export type OwnlineMmsMetadata = {
  subject: string;
  mediaType: 'image_text' | 'audio' | 'video';
  attachments: Array<{ mediaId: string; fileName: string; contentType: string; bytes: number; downloadPath?: string }>;
};
export type OwnlineDeliveryInput = {
  provider: string;
  externalMessageId: string;
  connectionId: string;
  numberId: string;
  occurredAt: string | Date;
  sender: string;
  body: string;
  mms?: OwnlineMmsMetadata | null;
};
export type OwnlineDeliveryOutcome = 'DELIVERED' | 'NO_LEASE';
export type OwnlineDeliveryResult = {
  outcome: OwnlineDeliveryOutcome;
  leaseId: string | null;
  messageId: string;
  afterCommit?: () => Promise<void>;
};

type DeliveryRow = { outcome: OwnlineDeliveryOutcome; lease_id: string | null; message_id: string };

function errorSummary(error: unknown) {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : 'OWNLINE_DELIVERY_FAILED';
  return raw.replace(/\d{4,}/g, '####').replace(/\s+/g, ' ').slice(0, 300) || 'OWNLINE_DELIVERY_FAILED';
}

const US_11_DIGITS = /^1[2-9]\d{2}[2-9]\d{6}$/;
const US_10_DIGITS = /^[2-9]\d{2}[2-9]\d{6}$/;

/** Normalizes carrier US 10/11-digit senders (e.g. `12062259703`) to E.164 (`+12062259703`); leaves short codes untouched. */
function normalizeDuplexSender(raw: string): string {
  const trimmed = raw.trim();
  if (US_11_DIGITS.test(trimmed)) return `+${trimmed}`;
  if (US_10_DIGITS.test(trimmed)) return `+1${trimmed}`;
  return trimmed;
}

export const forwardEnqueueFailed = 'OWNLINE_FORWARD_ENQUEUE_FAILED';

async function recordAttempt(client: PoolClient, input: Pick<OwnlineDeliveryInput, 'provider' | 'externalMessageId' | 'connectionId' | 'numberId'>,
  reason: string, terminal = false) {
  await client.query(`INSERT INTO ownline_delivery_attempts AS a(provider,external_message_id,connection_id,number_id,
      attempts,last_error,status,next_attempt_at)
    VALUES($1,$2,$3,$4,1,$5,CASE WHEN $6 THEN 'FAILED' ELSE 'RETRYING' END,now()+interval '2 minutes')
    ON CONFLICT(provider,external_message_id) DO UPDATE SET
      attempts=CASE WHEN EXCLUDED.last_error=$7 AND a.last_error<>$7 THEN 1 ELSE a.attempts+1 END,
      last_error=EXCLUDED.last_error,
      status=CASE WHEN $6 THEN 'FAILED' WHEN EXCLUDED.last_error=$7 AND a.last_error<>$7 THEN 'RETRYING'
        WHEN a.attempts+1>=5 THEN 'FAILED' ELSE 'RETRYING' END,
      next_attempt_at=CASE WHEN EXCLUDED.last_error=$7 AND a.last_error<>$7 THEN EXCLUDED.next_attempt_at
        ELSE now()+(LEAST(POWER(2,a.attempts+1),60)*interval '1 minute') END,
      updated_at=now()`, [input.provider, input.externalMessageId, input.connectionId, input.numberId, reason, terminal, forwardEnqueueFailed]);
}

/**
 * Runs one delivery in a savepoint so a projection failure cannot roll back the agent's imported receipt.
 * Retry state lives in ownline_delivery_attempts; the receipt and its delivery fact stay independent.
 */
export async function deliverSafely(client: PoolClient, delivery: Pick<OwnlineDelivery, 'deliver'>,
  input: OwnlineDeliveryInput, { requireDelivery = false } = {}): Promise<OwnlineDeliveryResult | null> {
  await client.query('SAVEPOINT ownline_delivery');
  try {
    const result = await delivery.deliver(client, input);
    let enqueued = true;
    if (result?.outcome === 'DELIVERED') {
      await client.query('SAVEPOINT ownline_forward_enqueue');
      try {
        await enqueueOwnlineForwardJobs(client, result.messageId);
        await client.query('RELEASE SAVEPOINT ownline_forward_enqueue');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT ownline_forward_enqueue');
        await client.query('RELEASE SAVEPOINT ownline_forward_enqueue');
        await recordAttempt(client, input, forwardEnqueueFailed);
        enqueued = false;
        console.warn('OwnLine forwarding enqueue failed; delivery was preserved', {
          externalMessageId: input.externalMessageId, ...safeErrorDetails(error),
        });
      }
    }
    if (result && enqueued) await client.query('DELETE FROM ownline_delivery_attempts WHERE provider=$1 AND external_message_id=$2',
      [input.provider, input.externalMessageId]);
    await client.query('RELEASE SAVEPOINT ownline_delivery');
    return result;
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT ownline_delivery');
    await client.query('RELEASE SAVEPOINT ownline_delivery');
    if (requireDelivery) throw error;
    const summary = errorSummary(error);
    await client.query('SAVEPOINT ownline_delivery_attempt');
    try {
      await recordAttempt(client, input, summary);
      await client.query('RELEASE SAVEPOINT ownline_delivery_attempt');
    } catch (attemptError) {
      await client.query('ROLLBACK TO SAVEPOINT ownline_delivery_attempt');
      await client.query('RELEASE SAVEPOINT ownline_delivery_attempt');
      console.error('OwnLine delivery attempt recording failed', {
        externalMessageId: input.externalMessageId, ...safeErrorDetails(attemptError),
      });
    }
    console.error('OwnLine delivery failed; agent receipt preserved', {
      externalMessageId: input.externalMessageId, connectionId: input.connectionId,
      numberId: input.numberId, ...safeErrorDetails(error),
    });
    return null;
  }
}

/**
 * Projects one trusted agent-connection SMS to the buyer whose own paid period contains occurred_at.
 * Messages are stored per number; a gap or prior-owner receipt is recorded as NO_LEASE and never attached
 * to another buyer's lease. Delivery facts are insert-only so a later retry can never rewrite history.
 */
@Injectable()
export class OwnlineDelivery {
  constructor(
    private readonly environment: Environment,
    @Optional() private readonly analytics?: OwnlineAnalytics,
    @Optional() private readonly copilot?: DuplexCopilotService,
  ) {}
  async deliver(client: PoolClient, input: OwnlineDeliveryInput): Promise<OwnlineDeliveryResult | null> {
    if (!isLeaseFamily(this.environment.siteId)) return null;
    const occurredAt = input.occurredAt;
    const occurredAtMs = typeof occurredAt === 'string' ? Date.parse(occurredAt) : occurredAt.getTime();
    if (!Number.isFinite(occurredAtMs)) throw new Error('OwnLine delivery occurrence time is invalid');
    const { rowCount: owned } = await client.query(`SELECT 1 FROM phone_numbers n
      JOIN upstream_accounts a ON a.id=n.upstream_account_id AND a.storefront_id=$3
      WHERE n.id=$1 AND n.upstream_account_id=$2`, [input.numberId, input.connectionId, this.environment.siteId]);
    if (!owned) throw new Error('OwnLine delivery number does not belong to the connection');

    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      [`${this.environment.siteId}-delivery:${input.provider}:${input.externalMessageId}`]);
    const existing = await this.existing(client, input);
    if (existing) return existing;

    // Serialize the paid-period lookup with opening or extending this number's lease.
    await lockOwnlineNumber(client, input.numberId);

    const wholeSecond = ((occurredAtMs % 1000) + 1000) % 1000 === 0;
    const { rows: [period] } = await client.query<{
      lease_id: string; user_id: string; initial_order_id: string | null; started_at: Date;
      trial: boolean; official: boolean; first_delivery: boolean;
      same_second_aligned: boolean; delivery_occurred_at: string;
    }>(`SELECT p.lease_id,l.user_id,l.initial_order_id,l.started_at,
        COALESCE(o.request_payload->>'kind','')='TRIAL' AS trial,COALESCE(s.kind='OFFICIAL',true) AS official,
        NOT EXISTS(SELECT 1 FROM ownline_message_deliveries d WHERE d.lease_id=p.lease_id AND d.outcome='DELIVERED') AS first_delivery,
        (p.starts_at>$2::timestamptz) AS same_second_aligned,
        to_char(GREATEST($2::timestamptz,p.starts_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS delivery_occurred_at
      FROM ownline_lease_periods p
      JOIN ownline_leases l ON l.id=p.lease_id
      LEFT JOIN orders o ON o.id=l.initial_order_id
      LEFT JOIN shops s ON s.id=l.shop_id
      WHERE p.number_id=$1
        AND (l.released_at IS NULL OR $2::timestamptz<l.released_at)
        AND (
          (p.starts_at<=$2::timestamptz AND $2::timestamptz<p.ends_at)
          OR (
            $3::boolean
            AND $2::timestamptz=date_trunc('second',$2::timestamptz)
            AND p.starts_at>$2::timestamptz
            AND date_trunc('second',p.starts_at)=$2::timestamptz
            AND p.starts_at<p.ends_at
            -- Guard against same-second zero-cooldown handoff: never attach a .000Z SMS to a new buyer if any prior
            -- lease period or release record was still open at or after that whole second.
            AND NOT EXISTS(
              SELECT 1 FROM ownline_lease_periods prev
              WHERE prev.number_id=p.number_id AND prev.lease_id<>p.lease_id AND prev.ends_at>=$2::timestamptz
            )
            AND NOT EXISTS(
              SELECT 1 FROM ownline_number_releases rel
              WHERE rel.number_id=p.number_id
                AND (rel.released_at>=$2::timestamptz OR rel.relisted_at IS NULL OR rel.relisted_at>=$2::timestamptz)
            )
          )
        )
      ORDER BY (p.starts_at<=$2::timestamptz) DESC, p.starts_at DESC LIMIT 1`, [input.numberId, occurredAt, wholeSecond]);
    const isDuplexMms = this.environment.siteId === 'duplex' && Boolean(input.mms);
    const normalizedSender = this.environment.siteId === 'duplex' ? normalizeDuplexSender(input.sender) : input.sender;
    const { rows: [inserted] } = isDuplexMms
      ? await client.query<{ id: string }>(`INSERT INTO ownline_messages
          (provider,external_message_id,number_id,sender,body,code,received_at,message_kind,mms_subject,media_type,attachments)
          VALUES($1,$2,$3,$4,$5,$6,$7,'MMS',$8,$9,$10::jsonb)
          ON CONFLICT(provider,external_message_id) DO NOTHING RETURNING id`,
        [input.provider, input.externalMessageId, input.numberId, normalizedSender, input.body,
          matchOwnlineCode(input.body)?.code ?? null, occurredAt,
          input.mms!.subject || null, input.mms!.mediaType, JSON.stringify(input.mms!.attachments)])
      : await client.query<{ id: string }>(`INSERT INTO ownline_messages
          (provider,external_message_id,number_id,sender,body,code,received_at)
          VALUES($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT(provider,external_message_id) DO NOTHING RETURNING id`,
        [input.provider, input.externalMessageId, input.numberId, normalizedSender, input.body,
          matchOwnlineCode(input.body)?.code ?? null, occurredAt]);
    const messageId = inserted?.id ?? (await client.query<{ id: string }>(
      'SELECT id FROM ownline_messages WHERE provider=$1 AND external_message_id=$2',
      [input.provider, input.externalMessageId])).rows[0]?.id;
    if (!messageId) throw new Error('OwnLine message was not stored');

    const outcome: OwnlineDeliveryOutcome = period ? 'DELIVERED' : 'NO_LEASE';
    const deliveryOccurredAt = period?.same_second_aligned ? period.delivery_occurred_at : occurredAt;
    await client.query(`INSERT INTO ownline_message_deliveries
      (provider,external_message_id,number_id,outcome,lease_id,message_id,occurred_at)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [input.provider, input.externalMessageId, input.numberId, outcome, period?.lease_id ?? null, messageId, deliveryOccurredAt]);
    if (this.environment.siteId === 'duplex' && period && outcome === 'DELIVERED') {
      await enqueueAutopilotInboundIfArmed(client, { leaseId: period.lease_id, sender: normalizedSender, body: input.body });
    }
    const trackFirstSms = period?.official && period.first_delivery && period.initial_order_id
      ? () => track(this.analytics, 'first_sms', period.user_id, {
        seconds: Math.max(0, Math.round((occurredAtMs - period.started_at.getTime()) / 1000)), trial: period.trial,
      }, { key: period.lease_id, origin: { event: ['rent_success', 'trial_claim'], key: period.initial_order_id! } })
      : undefined;
    // Privacy policy (NoonPingLegal.tsx) promises AI Copilot runs only when explicitly triggered or opted in
    // by the user. Do NOT silently transmit inbound SMS to an external LLM until per-user opt-in is persisted.
    const afterCommit = trackFirstSms
      ? async () => {
        await trackFirstSms();
      }
      : undefined;
    return {
      outcome, leaseId: period?.lease_id ?? null, messageId, afterCommit,
    };
  }

  private async existing(client: PoolClient, input: OwnlineDeliveryInput): Promise<OwnlineDeliveryResult | null> {
    const { rows: [row] } = await client.query<DeliveryRow>(`SELECT outcome,lease_id,message_id
      FROM ownline_message_deliveries WHERE provider=$1 AND external_message_id=$2`,
    [input.provider, input.externalMessageId]);
    if (row) return { outcome: row.outcome, leaseId: row.lease_id, messageId: row.message_id };
    // On Duplex, `mms.received` stores the bare PinClode messageId while the subsequent SMS poll
    // uses `${connectionId}:${messageId}` with an empty body. Skip duplicating the MMS as a blank SMS.
    const prefix = `${input.connectionId}:`;
    if (this.environment.siteId === 'duplex' && !input.mms && input.externalMessageId.startsWith(prefix)) {
      const bareId = input.externalMessageId.slice(prefix.length);
      if (bareId) {
        const { rows: [mmsRow] } = await client.query<DeliveryRow>(
          `SELECT d.outcome, d.lease_id, d.message_id
             FROM ownline_message_deliveries d
             JOIN ownline_messages m ON m.id = d.message_id
            WHERE d.provider = $1 AND d.external_message_id = $2 AND d.number_id = $3 AND m.message_kind = 'MMS'`,
          [input.provider, bareId, input.numberId],
        );
        if (mmsRow) return { outcome: mmsRow.outcome, leaseId: mmsRow.lease_id, messageId: mmsRow.message_id };
      }
    }
    return null;
  }
}

export type OwnlineDeliveryCandidate = {
  source: 'MISSED' | 'RETRY';
  provider: string;
  externalMessageId: string;
  connectionId: string;
  numberId: string;
  sender: string;
  body: string;
  occurredAt: string;
};
type CandidateRow = {
  source: 'MISSED' | 'RETRY'; provider: string; external_message_id: string; connection_id: string;
  number_id: string; sender: string; body: string; occurred_at: string;
};

/** Candidate query shared by the worker and the messaging integration suite. */
export async function findOwnlineDeliveryCandidates(client: Pick<PoolClient, 'query'>, since: string,
  limit = 50): Promise<OwnlineDeliveryCandidate[]> {
  const { rows } = await client.query<CandidateRow>(`WITH ownline_receipts AS (
      SELECT c.provider,c.external_message_id,c.connection_id,c.number_id,c.ingested_at,
        c.normalized_payload->>'sender' AS sender,c.normalized_payload->>'content' AS body,
        c.normalized_payload->>'occurredAt' AS occurred_at
      FROM provider_message_receipts c
      JOIN upstream_accounts a ON a.id=c.connection_id AND a.storefront_id=current_setting('app.site_id') AND a.provider=c.provider
      WHERE c.provider IN ('pingcode','pingcode-mock') AND c.processing_status='CONNECTION_IMPORTED'
        AND c.connection_id IS NOT NULL AND c.number_id IS NOT NULL
        AND c.normalized_payload IS NOT NULL AND c.ingested_at IS NOT NULL
    ), candidates AS (
      SELECT 'MISSED'::text AS source,r.*,r.ingested_at+interval '2 minutes' AS due_at FROM ownline_receipts r
      WHERE r.ingested_at < now()-interval '2 minutes'
        AND r.ingested_at >= GREATEST($1::timestamptz, now() - interval '7 days')
        AND NOT EXISTS(SELECT 1 FROM ownline_message_deliveries d WHERE d.provider=r.provider AND d.external_message_id=r.external_message_id)
        AND NOT EXISTS(SELECT 1 FROM ownline_delivery_attempts a WHERE a.provider=r.provider AND a.external_message_id=r.external_message_id)
      UNION ALL
      SELECT 'RETRY'::text AS source,r.*,a.next_attempt_at AS due_at FROM ownline_receipts r
      JOIN ownline_delivery_attempts a ON a.provider=r.provider AND a.external_message_id=r.external_message_id
      WHERE a.status='RETRYING' AND a.next_attempt_at<=now()
    )
    SELECT * FROM candidates ORDER BY due_at,external_message_id,provider LIMIT $2`, [since, limit]);
  return rows.map(row => ({
    source: row.source, provider: row.provider, externalMessageId: row.external_message_id,
    connectionId: row.connection_id, numberId: row.number_id, sender: row.sender,
    body: row.body, occurredAt: row.occurred_at,
  }));
}

/** Processes one candidate inside the caller's transaction. Any afterCommit hook must run after it commits. */
export async function processOwnlineDeliveryCandidate(client: PoolClient, candidate: OwnlineDeliveryCandidate,
  delivery: Pick<OwnlineDelivery, 'deliver'>): Promise<OwnlineDeliveryResult | null> {
  const { rows: [receipt] } = await client.query<{
    provider: string; external_message_id: string; connection_id: string | null; number_id: string | null;
    processing_status: string; normalized_payload: { sender?: string; content?: string; occurredAt?: string; contentPurgedAt?: string } | null;
  }>(`SELECT provider,external_message_id,connection_id,number_id,processing_status,normalized_payload
      FROM provider_message_receipts WHERE provider=$1 AND external_message_id=$2 FOR UPDATE SKIP LOCKED`,
  [candidate.provider, candidate.externalMessageId]);
  if (!receipt || receipt.processing_status !== 'CONNECTION_IMPORTED'
    || receipt.connection_id !== candidate.connectionId || receipt.number_id !== candidate.numberId) {
    return null;
  }
  if (candidate.source === 'RETRY') {
    const due = await client.query(`SELECT 1 FROM ownline_delivery_attempts
      WHERE provider=$1 AND external_message_id=$2 AND status='RETRYING' AND next_attempt_at<=now()`,
    [candidate.provider, candidate.externalMessageId]);
    if (!due.rowCount) return null;
  } else {
    const existing = await client.query(`SELECT 1 FROM ownline_message_deliveries
      WHERE provider=$1 AND external_message_id=$2`, [candidate.provider, candidate.externalMessageId]);
    if (existing.rowCount) return null;
  }
  const payload = receipt.normalized_payload;
  if (payload?.contentPurgedAt) {
    await recordAttempt(client, candidate, 'OWNLINE_RECEIPT_CONTENT_PURGED', true);
    return null;
  }
  if (typeof payload?.sender !== 'string' || typeof payload.content !== 'string'
    || typeof payload.occurredAt !== 'string' || !Number.isFinite(Date.parse(payload.occurredAt))) {
    await recordAttempt(client, candidate, 'OWNLINE_RECEIPT_INCOMPLETE', true);
    return null;
  }
  return deliverSafely(client, delivery, {
    provider: candidate.provider, externalMessageId: candidate.externalMessageId,
    connectionId: candidate.connectionId, numberId: candidate.numberId,
    sender: payload.sender, body: payload.content, occurredAt: payload.occurredAt,
  });
}

/** Worker-only recovery loop. The explicit start bound keeps historical receipts out of OwnLine inboxes. */
@Injectable()
export class OwnlineDeliverySweep implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  constructor(private readonly db: Database, private readonly environment: Environment,
    private readonly delivery: OwnlineDelivery) {}

  onApplicationBootstrap() {
    if (!this.environment.isWorker || !isLeaseFamily(this.environment.siteId)) return;
    // Reuse the established family sweep bound; each site's receipt data remains isolated in its own database.
    const since = this.environment.values.OWNLINE_DELIVERY_SINCE;
    if (!since) {
      console.warn('OWNLINE_DELIVERY_SINCE is not set; OwnLine delivery sweep is disabled');
      return;
    }
    console.log(`OwnLine delivery sweep started since ${since}`);
    this.timer = setInterval(() => this.tick(since), 60000);
    this.timer.unref();
    this.tick(since);
  }

  private tick(since: string) {
    if (this.running) return;
    this.running = this.cycle(since).catch(error => console.error('OwnLine delivery sweep failed', safeErrorDetails(error)))
      .finally(() => { this.running = undefined; });
  }

  async cycle(since: string) {
    const client = await this.db.pool.connect();
    let candidates;
    try {
      candidates = await findOwnlineDeliveryCandidates(client, since, 50);
    } finally {
      client.release();
    }
    for (const candidate of candidates) {
      try {
        const result = await this.db.transaction(transaction => processOwnlineDeliveryCandidate(transaction, candidate, this.delivery));
        await result?.afterCommit?.();
      } catch (error) {
        console.error('OwnLine delivery candidate failed', {
          externalMessageId: candidate.externalMessageId, ...safeErrorDetails(error),
        });
      }
    }
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }
}

