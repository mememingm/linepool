import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { safeErrorDetails } from '../error-summary.js';
import { HEROSMS_EXCLUSIVITY_DAYS, lockOwnlineNumber, type SqlClient } from './commerce-common.js';

/**
 * HeroSMS partner "Protocol API" (migration 083; spec: partners.hero-sms.com/docs/en/protocol-api and
 * HeroSMS-protocol-cn.pdf). HeroSMS POSTs JSON to one URL (POST /api/partners/herosms) with an `action`:
 *   GET_COUNT          every 10-20 s: how many pool numbers each service can get right now (true simultaneous count).
 *   GET_NUMBER         issue one number for a service; atomic, at most one active activation per number, < 3 s.
 *   FINISH_ACTIVATION  HeroSMS ends an activation (1 never again for the service, 3 sold, 4 cancelled, 5 refunded,
 *                      14/15/16 rental versions). Idempotent; we never finish an activation ourselves.
 * Every SMS stored for a number in an ACTIVE activation is pushed to HeroSMS (PUSH_SMS) from a durable outbox until
 * HeroSMS answers SUCCESS, then never again.
 *
 * Exclusivity: only numbers in ownline_herosms_numbers are offered, and OwnLine never sells a pool number, or one within
 * 60 days of leaving the pool (commerce-common.ts herosmsReservedSql + the 083 triggers).
 */

/** Same carrier-quota floor as one-time codes: a number with fewer SMS left is not offered. Unknown quota is accepted. */
const MIN_QUOTA = 3;
/** HeroSMS: a number cancelled (4/15) this many times for a service is not offered to that service again. */
export const HEROSMS_MAX_CANCELS = 4;
const BLOCKING_STATUSES = new Set([1, 3, 14]);
const CANCEL_STATUSES = new Set([4, 15]);
const FINISH_STATUSES = new Set([1, 3, 4, 5, 14, 15, 16]);
/** HeroSMS asks for a retry every 10 seconds until SUCCESS. */
const PUSH_RETRY_SECONDS = 10;
const PUSH_POLL_MS = 2000;
const PUSH_BATCH = 20;
const PUSH_TIMEOUT_MS = 8000;
/** A message synced from PinClode a little before the activation's own clock still belongs to it. */
const PUSH_START_SLACK_MINUTES = 5;

export type HeroSmsReply = { httpStatus: number; body: Record<string, unknown> };
export type HeroSmsTransport = (url: string, payload: Record<string, unknown>, headers: Record<string, string>)
  => Promise<{ httpStatus: number; body: unknown }>;

const digitsSql = (column: string) => `regexp_replace(${column},'[^0-9]','','g')`;

/**
 * FROM/WHERE of pool numbers that can be issued to service `serviceRef` right now. GET_COUNT counts exactly this
 * relation and GET_NUMBER locks from it, so the advertised count is what GET_NUMBER can actually issue.
 */
export function herosmsIssuableSql(serviceRef: string) {
  return `FROM ownline_herosms_numbers h
    JOIN phone_numbers n ON n.id=h.number_id
    JOIN upstream_accounts a ON a.id=n.upstream_account_id
    JOIN shops official_shop ON official_shop.connection_id=a.id AND official_shop.site_id='ownline' AND official_shop.kind='OFFICIAL' AND official_shop.status='ACTIVE'
    WHERE h.enabled AND h.active_activation_id IS NULL
      AND n.resource_status='ONLINE' AND NOT n.source_missing AND NOT n.manual_hold
      AND a.status='ACTIVE' AND a.auth_status='ACTIVE' AND NOT a.historical_only
      AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now()+interval '1 hour')
      AND ${digitsSql('n.phone_number')} ~ '^[1-9][0-9]{7,14}$'
      AND NOT EXISTS (SELECT 1 FROM ownline_quota_snapshots q WHERE q.number_id=n.id
        AND (q.state='EXHAUSTED' OR (q.remaining IS NOT NULL AND q.remaining<${MIN_QUOTA})))
      AND NOT EXISTS (SELECT 1 FROM ownline_herosms_service_history sh WHERE sh.number_id=h.number_id AND sh.service=${serviceRef}
        AND (sh.blocked_at IS NOT NULL OR sh.cancels>=${HEROSMS_MAX_CANCELS}))
      AND NOT EXISTS (SELECT 1 FROM ownline_leases l WHERE l.number_id=n.id AND l.status IN ('ACTIVE','HELD'))`;
}

/** Digits of a stored number as the JSON integer HeroSMS expects (country code included). */
export function phoneInteger(phone: string): number {
  const digits = phone.replace(/\D/g, '');
  const value = Number(digits);
  if (!/^[1-9]\d{7,14}$/.test(digits) || !Number.isSafeInteger(value)) throw new Error('Number cannot be sent to HeroSMS');
  return value;
}

function sameSecret(given: unknown, expected: string | undefined) {
  if (typeof given !== 'string' || !expected) return false;
  const a = createHash('sha256').update(given, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

const ulong = z.union([z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), z.string().regex(/^\d{1,15}$/).transform(Number)]);
const getNumberSchema = z.object({
  country: z.string().trim().min(1).max(64),
  operator: z.string().trim().max(64).optional().default('any'),
  service: z.string().trim().min(1).max(32),
  sum: z.union([z.number(), z.string().regex(/^\d+(\.\d+)?$/).transform(Number)]).optional(),
  currency: ulong.optional(),
  activationType: z.string().trim().min(1).max(32).optional().default('SMS'),
  exceptionPhoneSet: z.array(z.union([z.string().max(20), z.number().int().nonnegative()])).max(1000).optional(),
  estimatedDate: z.string().max(64).optional(),
});
const finishSchema = z.object({ activationId: ulong, status: z.union([z.number().int(), z.string().regex(/^\d{1,3}$/).transform(Number)]) });

const ok = (body: Record<string, unknown> = {}): HeroSmsReply => ({ httpStatus: 200, body: { status: 'SUCCESS', ...body } });
const noNumbers = (): HeroSmsReply => ({ httpStatus: 200, body: { status: 'NO_NUMBERS' } });
const failure = (error: string, httpStatus = 200): HeroSmsReply => ({ httpStatus, body: { status: 'ERROR', error } });

/**
 * Stores a PUSH_SMS for message `messageId` when its number is in an ACTIVE HeroSMS activation. Called by
 * OwnlineDelivery inside the transaction that inserted the message: one indexed INSERT ... SELECT, no network.
 */
export async function enqueueHeroSmsPush(client: SqlClient, input: {
  messageId: string; numberId: string; sender: string; body: string; occurredAt: string | Date;
}) {
  const sender = input.sender.trim().slice(0, 200) || 'unknown';
  await client.query(`INSERT INTO ownline_herosms_sms_outbox(message_id,activation_id,phone,phone_from,body)
    SELECT $1,a.id,a.phone,$3,$4 FROM ownline_herosms_activations a
      WHERE a.number_id=$2 AND a.status='ACTIVE' AND $5::timestamptz>=a.started_at-$6::int*interval '1 minute'
    ON CONFLICT (message_id) DO NOTHING`,
  [input.messageId, input.numberId, sender, input.body, input.occurredAt, PUSH_START_SLACK_MINUTES]);
}

const fetchTransport: HeroSmsTransport = async (url, payload, headers) => {
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) });
  const text = await response.text();
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { body = null; }
  return { httpStatus: response.status, body };
};

type PoolRow = { number_id: string; phone_number: string; enabled: boolean; added_at: Date; disabled_at: Date | null; note: string | null;
  active_activation_id: string | null; active_service: string | null; active_started_at: Date | null;
  sold: number; activations: number; blocked_services: string[]; cancel_counts: Record<string, number> | null; issuable: boolean };

export const herosmsServiceModeSchema = z.enum(['ACTIVE', 'PAUSED', 'INTERRUPTED']);
export type HeroSmsServiceMode = z.infer<typeof herosmsServiceModeSchema>;
export type HeroSmsServiceState = {
  mode: HeroSmsServiceMode;
  reason: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  effectiveEnabled: boolean;
};

export const herosmsServiceStateInputSchema = z.strictObject({
  mode: herosmsServiceModeSchema,
  reason: z.string().trim().max(500).optional(),
  abortActive: z.boolean().optional().default(false),
}).superRefine((value, ctx) => {
  if (value.mode === 'INTERRUPTED' && (!value.reason || value.reason.trim().length < 2)) {
    ctx.addIssue({ code: 'custom', path: ['reason'], message: 'A reason (at least 2 characters) is required when interrupting HeroSMS' });
  }
});
export type HerosmsServiceStateInput = z.infer<typeof herosmsServiceStateInputSchema>;

export const herosmsOptionalReasonSchema = z.strictObject({
  reason: z.string().trim().max(500).optional(),
});
export type HerosmsOptionalReasonInput = z.infer<typeof herosmsOptionalReasonSchema>;

function isPgErrorCode(error: unknown, ...codes: string[]): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && codes.includes(String((error as { code?: unknown }).code));
}

export const herosmsAddInputSchema = z.object({
  numberIds: z.array(z.uuid()).max(500).optional(),
  numbers: z.array(z.string().trim().regex(/^\+?[0-9\s()-]{8,24}$/)).max(500).optional(),
  note: z.string().trim().max(200).optional(),
}).refine(value => (value.numberIds?.length ?? 0) + (value.numbers?.length ?? 0) > 0, 'Give numberIds or numbers');
export type HerosmsAddInput = z.infer<typeof herosmsAddInputSchema>;

@Injectable()
export class OwnlineHeroSms {
  /** Replaced in integration tests by a mock HeroSMS; production uses fetch. */
  transport: HeroSmsTransport = fetchTransport;

  constructor(private readonly db: Database, private readonly environment: Environment) {}

  get enabled() { return this.environment.siteId === 'ownline' && this.environment.values.HEROSMS_ENABLED; }
  private get config() { return this.environment.values; }

  /** Reads persisted runtime service state; gracefully defaults to ACTIVE if migration 090 has not run yet. */
  async getServiceState(client: SqlClient = this.db): Promise<HeroSmsServiceState> {
    try {
      const { rows: [row] } = await client.query<{
        mode: HeroSmsServiceMode; reason: string | null; updated_at: Date | null; updated_by: string | null;
      }>(`SELECT s.mode,s.reason,s.updated_at,COALESCE(NULLIF(u.display_name,''),u.email,s.updated_by::text) AS updated_by
        FROM ownline_herosms_service_state s LEFT JOIN users u ON u.id=s.updated_by WHERE s.id=1`);
      const mode: HeroSmsServiceMode = row?.mode ?? 'ACTIVE';
      return {
        mode,
        reason: row?.reason ?? null,
        updatedAt: row?.updated_at?.toISOString() ?? null,
        updatedBy: row?.updated_by ?? null,
        effectiveEnabled: this.enabled && mode === 'ACTIVE',
      };
    } catch (error) {
      if (isPgErrorCode(error, '42P01', '42703')) {
        return { mode: 'ACTIVE', reason: null, updatedAt: null, updatedBy: null, effectiveEnabled: this.enabled };
      }
      throw error;
    }
  }

  private async cancelPendingOutbox(client: PoolClient, activationIds: string[] | null, reason: string): Promise<number> {
    const note = `CANCELLED: ${reason}`.slice(0, 300);
    await client.query('SAVEPOINT herosms_cancel_outbox');
    try {
      const result = activationIds === null
        ? await client.query(`UPDATE ownline_herosms_sms_outbox SET status='CANCELLED',locked_until=NULL,last_error=$1 WHERE status='PENDING'`, [note])
        : await client.query(`UPDATE ownline_herosms_sms_outbox SET status='CANCELLED',locked_until=NULL,last_error=$1
            WHERE status='PENDING' AND activation_id=ANY($2::bigint[])`, [note, activationIds]);
      await client.query('RELEASE SAVEPOINT herosms_cancel_outbox');
      return result.rowCount ?? 0;
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT herosms_cancel_outbox');
      if (!isPgErrorCode(error, '23514')) throw error;
      // Pre-090 fallback: status CHECK constraint only permits PENDING/DELIVERED; park next_attempt_at permanently.
      const result = activationIds === null
        ? await client.query(`UPDATE ownline_herosms_sms_outbox SET next_attempt_at='9999-12-31T00:00:00Z'::timestamptz,
            locked_until=NULL,last_error=$1 WHERE status='PENDING'`, [note])
        : await client.query(`UPDATE ownline_herosms_sms_outbox SET next_attempt_at='9999-12-31T00:00:00Z'::timestamptz,
            locked_until=NULL,last_error=$1 WHERE status='PENDING' AND activation_id=ANY($2::bigint[])`, [note, activationIds]);
      return result.rowCount ?? 0;
    }
  }

  /** Entry point for every HeroSMS request. Never throws: answers in HeroSMS's own status format. */
  async handle(body: unknown): Promise<HeroSmsReply> {
    if (!this.enabled) return failure('DISABLED', 404);
    const request = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    if (!sameSecret(request.key, this.config.HEROSMS_INBOUND_KEY)) return failure('BAD_KEY', 403);
    try {
      const state = await this.getServiceState();
      if (state.mode === 'INTERRUPTED') return failure('SERVICE_INTERRUPTED', 503);
      switch (request.action) {
        case 'GET_COUNT': return await this.getCount(state.mode);
        case 'GET_NUMBER': {
          if (state.mode === 'PAUSED') return noNumbers();
          const input = getNumberSchema.safeParse(request);
          return input.success ? await this.getNumber(input.data) : failure('BAD_REQUEST', 400);
        }
        case 'FINISH_ACTIVATION': {
          const input = finishSchema.safeParse(request);
          return input.success ? await this.finish(input.data.activationId, input.data.status) : failure('BAD_REQUEST', 400);
        }
        default: return failure('UNKNOWN_ACTION', 400);
      }
    } catch (error) {
      console.error('HeroSMS request failed', { action: typeof request.action === 'string' ? request.action.slice(0, 32) : null, ...safeErrorDetails(error) });
      return failure('INTERNAL_ERROR', 500);
    }
  }

  /** countMap for the configured country under operator "any": every configured service, 0 when paused/interrupted/empty. */
  async getCount(mode?: HeroSmsServiceMode): Promise<HeroSmsReply> {
    const services = this.config.HEROSMS_SERVICES;
    const activeMode = mode ?? (await this.getServiceState()).mode;
    if (activeMode !== 'ACTIVE') {
      const counts: Record<string, { SMS: number }> = {};
      for (const service of services) counts[service] = { SMS: 0 };
      return ok({ countMap: { [this.config.HEROSMS_COUNTRY]: { any: counts } } });
    }
    const { rows } = await this.db.query<{ service: string; count: number }>(
      `SELECT s.service,(SELECT count(*)::int ${herosmsIssuableSql('s.service')}) AS count
        FROM unnest($1::text[]) AS s(service)`, [services]);
    const counts: Record<string, { SMS: number }> = {};
    for (const service of services) counts[service] = { SMS: rows.find(row => row.service === service)?.count ?? 0 };
    return ok({ countMap: { [this.config.HEROSMS_COUNTRY]: { any: counts } } });
  }

  async getNumber(input: z.infer<typeof getNumberSchema>): Promise<HeroSmsReply> {
    const service = input.service.toLowerCase();
    if (input.country.toLowerCase() !== this.config.HEROSMS_COUNTRY.toLowerCase()) return noNumbers();
    if (input.operator.toLowerCase() !== 'any') return noNumbers();
    if (!this.config.HEROSMS_SERVICES.includes(service)) return noNumbers();
    // RENT_SMS and the call types are later items; only one-off SMS activations are issued for now.
    if (input.activationType.toUpperCase() !== 'SMS') return noNumbers();
    const prefixes = [...new Set((input.exceptionPhoneSet ?? []).map(item => String(item).replace(/\D/g, '')).filter(Boolean))]
      .map(prefix => `${prefix}%`);
    return this.db.transaction(async client => {
      // HeroSMS fails a test above 3 s; never queue behind a long lock.
      await client.query("SET LOCAL lock_timeout='1000ms'");
      await client.query("SET LOCAL statement_timeout='2500ms'");
      for (let attempt = 0; attempt < 3; attempt += 1) {
        // SKIP LOCKED + the row's own active_activation_id (re-checked on the latest row version) means concurrent
        // identical requests each lock a different number; the partial unique index is the last line of defence.
        const { rows: [candidate] } = await client.query<{ number_id: string; digits: string }>(
          `SELECT h.number_id,${digitsSql('n.phone_number')} AS digits ${herosmsIssuableSql('$1')}
            AND NOT (${digitsSql('n.phone_number')} LIKE ANY($2::text[]))
          ORDER BY random() LIMIT 1 FOR UPDATE OF h SKIP LOCKED`, [service, prefixes]);
        if (!candidate) return noNumbers();
        const phone = phoneInteger(candidate.digits);
        await client.query('SAVEPOINT herosms_issue');
        try {
          const { rows: [activation] } = await client.query<{ id: string }>(
            `INSERT INTO ownline_herosms_activations(number_id,phone,service,country,operator,activation_type,sum_amount,currency)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [candidate.number_id, phone, service, input.country, input.operator, 'SMS',
              input.sum !== undefined && Number.isFinite(input.sum) ? input.sum : null, input.currency ?? null]);
          await client.query('UPDATE ownline_herosms_numbers SET active_activation_id=$2,updated_at=now() WHERE number_id=$1',
            [candidate.number_id, activation!.id]);
          await client.query('RELEASE SAVEPOINT herosms_issue');
          return ok({ number: phone, activationId: Number(activation!.id) });
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT herosms_issue');
          if ((error as { code?: string }).code !== '23505') throw error;
        }
      }
      return noNumbers();
    });
  }

  /** Idempotent: an already finished id answers SUCCESS and keeps its first status. Unknown ids are an ERROR. */
  async finish(activationId: number, status: number): Promise<HeroSmsReply> {
    if (!FINISH_STATUSES.has(status)) return failure('BAD_STATUS');
    return this.db.transaction(async client => {
      const { rows: [activation] } = await client.query<{ id: string; number_id: string; service: string; status: string }>(
        'SELECT id,number_id,service,status FROM ownline_herosms_activations WHERE id=$1 FOR UPDATE', [activationId]);
      if (!activation) return failure('ACTIVATION_NOT_FOUND');
      if (activation.status !== 'ACTIVE') return ok();
      await client.query(`UPDATE ownline_herosms_activations SET status='FINISHED',finish_status=$2,finished_at=now() WHERE id=$1`,
        [activation.id, status]);
      await client.query(`UPDATE ownline_herosms_numbers SET active_activation_id=NULL,updated_at=now()
        WHERE number_id=$1 AND active_activation_id=$2`, [activation.number_id, activation.id]);
      if (BLOCKING_STATUSES.has(status)) {
        await client.query(`INSERT INTO ownline_herosms_service_history AS sh(number_id,service,blocked_at) VALUES($1,$2,now())
          ON CONFLICT (number_id,service) DO UPDATE SET blocked_at=COALESCE(sh.blocked_at,now()),updated_at=now()`,
        [activation.number_id, activation.service]);
      } else if (CANCEL_STATUSES.has(status)) {
        await client.query(`INSERT INTO ownline_herosms_service_history AS sh(number_id,service,cancels) VALUES($1,$2,1)
          ON CONFLICT (number_id,service) DO UPDATE SET cancels=sh.cancels+1,updated_at=now()`,
        [activation.number_id, activation.service]);
      }
      return ok();
    });
  }

  /** Sends due PUSH_SMS rows once each; anything but a SUCCESS answer is retried 10 seconds later. */
  async pushDue(limit = PUSH_BATCH): Promise<{ delivered: number; failed: number }> {
    if (!this.enabled) return { delivered: 0, failed: 0 };
    const state = await this.getServiceState();
    if (state.mode === 'INTERRUPTED') return { delivered: 0, failed: 0 };
    const { rows } = await this.db.query<{ id: string; phone: string; phone_from: string; body: string }>(
      `UPDATE ownline_herosms_sms_outbox o SET locked_until=now()+interval '30 seconds',attempts=o.attempts+1
        WHERE o.id IN (SELECT id FROM ownline_herosms_sms_outbox WHERE status='PENDING' AND next_attempt_at<=now()
          AND (locked_until IS NULL OR locked_until<now()) ORDER BY next_attempt_at,id LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING o.id,o.phone,o.phone_from,o.body`, [limit]);
    const url = `${this.config.HEROSMS_API_BASE.replace(/\/+$/, '')}/agent/api/sms`;
    const headers = { 'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json', 'User-Agent': this.config.HEROSMS_USER_AGENT };
    const results = await Promise.all(rows.map(async row => {
      let error: string;
      try {
        const reply = await this.transport(url, {
          action: 'PUSH_SMS', key: this.config.HEROSMS_OUTBOUND_KEY ?? '', smsId: Number(row.id), phone: Number(row.phone),
          phoneFrom: row.phone_from, text: row.body,
        }, headers);
        const status = reply.body && typeof reply.body === 'object' ? (reply.body as { status?: unknown }).status : undefined;
        if (status === 'SUCCESS') {
          await this.db.query(`UPDATE ownline_herosms_sms_outbox SET status='DELIVERED',delivered_at=now(),locked_until=NULL,last_error=NULL
            WHERE id=$1 AND status='PENDING'`, [row.id]);
          return true;
        }
        const detail = reply.body && typeof reply.body === 'object' ? (reply.body as { error?: unknown }).error : undefined;
        error = `HTTP ${reply.httpStatus} ${typeof status === 'string' ? status : 'NO_STATUS'}${typeof detail === 'string' ? `: ${detail}` : ''}`;
      } catch (caught) {
        error = caught instanceof Error ? `${caught.name}: ${caught.message}` : 'PUSH_FAILED';
      }
      await this.db.query(`UPDATE ownline_herosms_sms_outbox SET locked_until=NULL,last_error=$2,
          next_attempt_at=now()+$3::int*interval '1 second' WHERE id=$1 AND status='PENDING'`,
      [row.id, error.replace(/\s+/g, ' ').slice(0, 300), PUSH_RETRY_SECONDS]);
      return false;
    }));
    const delivered = results.filter(Boolean).length;
    return { delivered, failed: results.length - delivered };
  }

  // ---- Administration (official console) ----

  async status() {
    const serviceState = await this.getServiceState();
    const { rows: [counts] } = await this.db.query<{ pool: number; enabled: number; active: number; pending: number; delivered_24h: number; sold_30d: number }>(
      `SELECT (SELECT count(*)::int FROM ownline_herosms_numbers) AS pool,
        (SELECT count(*)::int FROM ownline_herosms_numbers WHERE enabled) AS enabled,
        (SELECT count(*)::int FROM ownline_herosms_activations WHERE status='ACTIVE') AS active,
        (SELECT count(*)::int FROM ownline_herosms_sms_outbox WHERE status='PENDING') AS pending,
        (SELECT count(*)::int FROM ownline_herosms_sms_outbox WHERE status='DELIVERED' AND delivered_at>now()-interval '24 hours') AS delivered_24h,
        (SELECT count(*)::int FROM ownline_herosms_activations WHERE finish_status IN (3,14) AND finished_at>now()-interval '30 days') AS sold_30d`);
    const count = await this.getCount(serviceState.mode);
    return {
      enabled: this.enabled, country: this.config.HEROSMS_COUNTRY, services: this.config.HEROSMS_SERVICES,
      endpointPath: '/api/partners/herosms', apiBase: this.config.HEROSMS_API_BASE,
      inboundKeyConfigured: Boolean(this.config.HEROSMS_INBOUND_KEY), outboundKeyConfigured: Boolean(this.config.HEROSMS_OUTBOUND_KEY),
      exclusivityDays: HEROSMS_EXCLUSIVITY_DAYS, counts: counts ?? null, countMap: count.body.countMap,
      serviceState,
    };
  }

  async setServiceState(actorId: string, input: HerosmsServiceStateInput) {
    if (this.environment.siteId !== 'ownline') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const reason = input.reason?.trim() || `HeroSMS service state changed to ${input.mode}`;
    return this.db.transaction(async client => {
      const before = await this.getServiceState(client);
      try {
        await client.query(`INSERT INTO ownline_herosms_service_state(id,mode,reason,updated_by,updated_at)
          VALUES(1,$1,$2,$3,now())
          ON CONFLICT (id) DO UPDATE SET mode=EXCLUDED.mode,reason=EXCLUDED.reason,updated_by=EXCLUDED.updated_by,updated_at=now()`,
        [input.mode, input.reason?.trim() || null, actorId]);
      } catch (error) {
        if (isPgErrorCode(error, '42P01', '42703')) {
          throw new ApiFailure(503, 'MIGRATION_REQUIRED', 'Database migration 090 is required for HeroSMS service state control');
        }
        throw error;
      }
      let abortedActivations = 0;
      let cancelledOutbox = 0;
      if (input.mode === 'INTERRUPTED' && input.abortActive) {
        const { rows: aborted } = await client.query<{ id: string; number_id: string }>(
          `UPDATE ownline_herosms_activations SET status='FINISHED',finish_status=4,finished_at=now()
            WHERE status='ACTIVE' RETURNING id::text,number_id`);
        abortedActivations = aborted.length;
        if (aborted.length > 0) {
          await client.query(`UPDATE ownline_herosms_numbers SET active_activation_id=NULL,updated_at=now()
            WHERE active_activation_id=ANY($1::bigint[])`, [aborted.map(row => row.id)]);
        }
        cancelledOutbox = await this.cancelPendingOutbox(client, null, reason);
      }
      const serviceState = await this.getServiceState(client);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_HEROSMS_SERVICE_STATE','herosms-service',$2,$3::jsonb,$4::jsonb)`,
      [actorId, reason, JSON.stringify(before), JSON.stringify({ serviceState, abortActive: input.abortActive, abortedActivations, cancelledOutbox })]);
      return { serviceState, abortedActivations, cancelledOutbox };
    });
  }

  async interruptActivation(actorId: string, activationId: number, rawReason?: string) {
    if (this.environment.siteId !== 'ownline') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const reason = rawReason?.trim() || `Admin interrupted HeroSMS activation #${activationId}`;
    return this.db.transaction(async client => {
      const { rows: [activation] } = await client.query<{ id: string; number_id: string; service: string; status: string }>(
        'SELECT id::text,number_id,service,status FROM ownline_herosms_activations WHERE id=$1 FOR UPDATE', [activationId]);
      if (!activation) throw new ApiFailure(404, 'HEROSMS_ACTIVATION_NOT_FOUND', 'HeroSMS activation not found');
      if (activation.status !== 'ACTIVE') throw new ApiFailure(409, 'HEROSMS_ACTIVATION_NOT_ACTIVE', 'HeroSMS activation is already finished');
      await client.query(`UPDATE ownline_herosms_activations SET status='FINISHED',finish_status=4,finished_at=now() WHERE id=$1`, [activation.id]);
      await client.query(`UPDATE ownline_herosms_numbers SET active_activation_id=NULL,updated_at=now()
        WHERE number_id=$1 AND active_activation_id=$2`, [activation.number_id, activation.id]);
      const cancelledOutbox = await this.cancelPendingOutbox(client, [activation.id], reason);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_HEROSMS_ACTIVATION_INTERRUPT',$2,$3,$4::jsonb,$5::jsonb)`,
      [actorId, activation.id, reason, JSON.stringify({ status: activation.status, numberId: activation.number_id, service: activation.service }),
        JSON.stringify({ status: 'FINISHED', finishStatus: 4, cancelledOutbox })]);
      return { activationId: Number(activation.id), numberId: activation.number_id, status: 'FINISHED' as const, cancelledOutbox };
    });
  }

  async disableAll(actorId: string, rawReason?: string) {
    if (this.environment.siteId !== 'ownline') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const reason = rawReason?.trim() || 'Admin batch disabled all HeroSMS pool numbers';
    return this.db.transaction(async client => {
      const { rows } = await client.query<{ number_id: string }>(
        `UPDATE ownline_herosms_numbers SET enabled=false,disabled_at=now(),disabled_by=$1,updated_at=now()
          WHERE enabled RETURNING number_id`, [actorId]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_HEROSMS_DISABLE_ALL','herosms-pool',$2,$3::jsonb,$4::jsonb)`,
      [actorId, reason, JSON.stringify({ enabledCount: rows.length }), JSON.stringify({ disabledCount: rows.length })]);
      return { disabledCount: rows.length };
    });
  }

  async listPool() {
    // `pool` is the outer alias; herosmsIssuableSql keeps its own `h`. Service '' matches no history row, so
    // idle_and_healthy means "could be issued to a service it has not been blocked for".
    const { rows } = await this.db.query<PoolRow>(
      `SELECT pool.number_id,n.phone_number,pool.enabled,pool.added_at,pool.disabled_at,pool.note,pool.active_activation_id::text,
          act.service AS active_service,act.started_at AS active_started_at,
          (SELECT count(*)::int FROM ownline_herosms_activations x WHERE x.number_id=pool.number_id AND x.finish_status IN (3,14)) AS sold,
          (SELECT count(*)::int FROM ownline_herosms_activations x WHERE x.number_id=pool.number_id) AS activations,
          COALESCE((SELECT array_agg(sh.service ORDER BY sh.service) FROM ownline_herosms_service_history sh
            WHERE sh.number_id=pool.number_id AND sh.blocked_at IS NOT NULL),'{}') AS blocked_services,
          (SELECT jsonb_object_agg(sh.service,sh.cancels) FROM ownline_herosms_service_history sh
            WHERE sh.number_id=pool.number_id AND sh.cancels>0) AS cancel_counts,
          EXISTS (SELECT 1 ${herosmsIssuableSql("''")} AND h.number_id=pool.number_id) AS issuable
        FROM ownline_herosms_numbers pool
        JOIN phone_numbers n ON n.id=pool.number_id
        LEFT JOIN ownline_herosms_activations act ON act.id=pool.active_activation_id
        ORDER BY pool.enabled DESC,n.phone_number`);
    return {
      items: rows.map(row => ({
        numberId: row.number_id, number: row.phone_number, enabled: row.enabled, note: row.note,
        addedAt: row.added_at.toISOString(), disabledAt: row.disabled_at?.toISOString() ?? null,
        ownlineSaleAllowedFrom: row.disabled_at ? new Date(row.disabled_at.getTime() + HEROSMS_EXCLUSIVITY_DAYS * 86_400_000).toISOString() : null,
        activeActivation: row.active_activation_id ? { id: Number(row.active_activation_id), service: row.active_service,
          startedAt: row.active_started_at?.toISOString() ?? null } : null,
        idleAndHealthy: row.issuable, activations: row.activations, sold: row.sold,
        blockedServices: row.blocked_services, cancelCounts: row.cancel_counts ?? {},
      })),
    };
  }

  /** Official-shop numbers that may join the pool now (ownline_herosms_join_blocker is NULL) and are online. */
  async eligible(input: { search?: string; limit: number }) {
    const digits = input.search?.replace(/\D/g, '') || null;
    const { rows } = await this.db.query<{ id: string; phone_number: string; resource_expires_at: Date | null; listed: boolean }>(
      `SELECT n.id,n.phone_number,n.resource_expires_at,COALESCE(li.listed,false) AS listed FROM phone_numbers n
        JOIN upstream_accounts a ON a.id=n.upstream_account_id
        JOIN shops s ON s.connection_id=a.id AND s.site_id='ownline' AND s.kind='OFFICIAL' AND s.status='ACTIVE'
        LEFT JOIN ownline_number_listings li ON li.number_id=n.id
        WHERE n.resource_status='ONLINE' AND NOT n.source_missing AND NOT n.manual_hold
          AND a.status='ACTIVE' AND a.auth_status='ACTIVE' AND NOT a.historical_only
          AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now()+interval '1 day')
          AND NOT EXISTS (SELECT 1 FROM ownline_herosms_numbers h WHERE h.number_id=n.id)
          AND ($1::text IS NULL OR strpos(${digitsSql('n.phone_number')},$1)>0)
          AND ownline_herosms_join_blocker(n.id) IS NULL
        ORDER BY n.phone_number LIMIT $2`, [digits, input.limit]);
    return { items: rows.map(row => ({ numberId: row.id, number: row.phone_number, listedInOwnlineShop: row.listed,
      resourceExpiresAt: row.resource_expires_at?.toISOString() ?? null })) };
  }

  /**
   * Adds numbers one by one, each under the OwnLine number lock (the lock every lease, hold and one-time sale takes),
   * so a concurrent OwnLine sale and the pool join cannot both win. A listed number is delisted in the same step.
   */
  async add(actorId: string, input: HerosmsAddInput) {
    const ids = new Set(input.numberIds ?? []);
    const unknown: string[] = [];
    if (input.numbers?.length) {
      const wanted = [...new Set(input.numbers.map(item => item.replace(/\D/g, '')))];
      const { rows } = await this.db.query<{ id: string; digits: string }>(
        `SELECT id,${digitsSql('phone_number')} AS digits FROM phone_numbers WHERE ${digitsSql('phone_number')}=ANY($1::text[])`, [wanted]);
      for (const digits of wanted) {
        const found = rows.filter(row => row.digits === digits);
        if (found.length === 1) ids.add(found[0]!.id); else unknown.push(digits);
      }
    }
    const added: string[] = [];
    const rejected: { numberId: string; reason: string }[] = unknown.map(digits => ({ numberId: digits, reason: 'NOT_FOUND' }));
    for (const numberId of ids) {
      const reason = await this.db.transaction(async client => this.addOne(client, actorId, numberId, input.note ?? null));
      if (reason) rejected.push({ numberId, reason }); else added.push(numberId);
    }
    return { added, rejected };
  }

  private async addOne(client: PoolClient, actorId: string, numberId: string, note: string | null): Promise<string | null> {
    const { rowCount: exists } = await client.query('SELECT 1 FROM phone_numbers WHERE id=$1', [numberId]);
    if (!exists) return 'NOT_FOUND';
    await lockOwnlineNumber(client, numberId);
    const { rows: [current] } = await client.query<{ enabled: boolean }>(
      'SELECT enabled FROM ownline_herosms_numbers WHERE number_id=$1 FOR UPDATE', [numberId]);
    if (current?.enabled) return 'ALREADY_IN_POOL';
    const { rows: [check] } = await client.query<{ reason: string | null }>('SELECT ownline_herosms_join_blocker($1) AS reason', [numberId]);
    if (check?.reason) return check.reason;
    await client.query(`UPDATE ownline_number_listings SET listed=false,updated_by=$2,updated_at=now() WHERE number_id=$1 AND listed`, [numberId, actorId]);
    await client.query('SAVEPOINT herosms_join');
    try {
      await client.query(`INSERT INTO ownline_herosms_numbers AS h(number_id,added_by,note) VALUES($1,$2,$3)
        ON CONFLICT (number_id) DO UPDATE SET enabled=true,disabled_at=NULL,disabled_by=NULL,added_by=EXCLUDED.added_by,
          note=COALESCE(EXCLUDED.note,h.note),updated_at=now()`, [numberId, actorId, note]);
      await client.query('RELEASE SAVEPOINT herosms_join');
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT herosms_join');
      const message = error instanceof Error ? error.message : '';
      const match = /OWNLINE_HEROSMS_INELIGIBLE:([A-Z_]+)/.exec(message);
      if (match) return match[1]!;
      throw error;
    }
    return null;
  }

  /** Leaving the pool stops new HeroSMS issues at once; OwnLine may sell the number again 60 days later. */
  async disable(actorId: string, numberId: string) {
    const { rowCount } = await this.db.query(`UPDATE ownline_herosms_numbers SET enabled=false,disabled_at=now(),disabled_by=$2,updated_at=now()
      WHERE number_id=$1 AND enabled`, [numberId, actorId]);
    if (!rowCount) throw new ApiFailure(404, 'HEROSMS_NUMBER_NOT_ENABLED', 'Number is not an enabled HeroSMS pool number');
    return { numberId, enabled: false };
  }

  async enable(actorId: string, numberId: string) {
    const reason = await this.db.transaction(client => this.addOne(client, actorId, numberId, null));
    if (reason && reason !== 'ALREADY_IN_POOL') throw new ApiFailure(409, 'HEROSMS_NUMBER_INELIGIBLE', `Number cannot join the pool: ${reason}`, { reason });
    return { numberId, enabled: true };
  }
}

/** Worker loop: pushes stored SMS to HeroSMS every 2 seconds; failed pushes retry 10 seconds later. */
@Injectable()
export class OwnlineHeroSmsPushWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;
  constructor(private readonly environment: Environment, private readonly herosms: OwnlineHeroSms) {}
  onApplicationBootstrap() {
    if (!this.environment.isWorker || !this.herosms.enabled) return;
    this.timer = setInterval(() => this.tick(), PUSH_POLL_MS);
    this.timer.unref();
    this.tick();
  }
  private tick() {
    if (this.running) return;
    this.running = this.herosms.pushDue().catch(error => console.error('HeroSMS push cycle failed', safeErrorDetails(error)))
      .finally(() => { this.running = undefined; });
  }
  async onModuleDestroy() { clearInterval(this.timer); await this.running; }
}
