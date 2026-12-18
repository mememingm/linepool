import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { OwnlinePcWebhook } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { pingCodeMmsAttachmentSchema, pingCodeMmsMediaTypeSchema } from '../providers/pingcode-adapter.js';
import { OwnlineDelivery, deliverSafely } from './delivery.js';

/** PinClode retries with the same event id; signatures older than this are rejected as replays. */
const MAX_SKEW_SECONDS = 300;
const WEBHOOK_PATH = '/api/ownline/webhooks/pingcode';
/** Application-level receive webhook (PinClode 应用管理 → 收信 Webhook): one URL and secret, users told apart by data.subject. */
const APP_WEBHOOK_PATH = '/api/ownline/webhooks/pingcode-app';

const envelopeSchema = z.object({
  eventId: z.string().min(1).max(200),
  event: z.string().min(1).max(60),
  occurredAt: z.string().optional(),
  test: z.boolean().optional(),
  data: z.object({ numberId: z.union([z.number(), z.string()]).optional(), subject: z.string().max(200).optional() }).passthrough().optional(),
}).passthrough();

type WebhookRow = {
  connection_id: string; route_token: string; callback_url: string | null; secret_encrypted: Buffer | null; enabled: boolean;
  last_event_at: Date | null; last_test_at: Date | null; last_rejected_at: Date | null; last_rejected_reason: string | null;
};
type ConnectionRow = {
  id: string; subject: string; external_account_id: string; agent_name: string | null; auth_status: string;
};

type ViewRow = ConnectionRow & Partial<WebhookRow> & { secret_set?: boolean | null; last_push_at?: Date | null };

export type WebhookHeaders = { eventId?: string; timestamp?: string; signature?: string; test?: string };
type Envelope = z.infer<typeof envelopeSchema>;
type Reject = (reason: string, status?: number) => Promise<never>;
export type WebhookReceipt = { accepted: true; duplicate?: true; test?: true; unmatched?: true };

/** Application webhook status lives in memory (single API process): it is a setup hint, not an audit record. */
type AppWebhookStatus = { lastEventAt: Date | null; lastTestAt: Date | null; lastRejectedAt: Date | null; lastRejectedReason: string | null; lastUnmatchedAt: Date | null };

const mmsPayloadSchema = z.object({
  messageId: z.string().regex(/^IN-[0-9a-f-]{36}$/i),
  numberId: z.union([z.number().int().positive(), z.string().regex(/^[0-9]+$/)]).transform(v => String(v)),
  from: z.string().min(1).max(200),
  content: z.string().default(''),
  mmsSubject: z.string().optional().default(''),
  mediaType: pingCodeMmsMediaTypeSchema.optional().default('image_text'),
  attachments: z.array(pingCodeMmsAttachmentSchema).optional().default([]),
});

@Injectable()
export class OwnlinePcWebhooks {
  private readonly appStatus: AppWebhookStatus = { lastEventAt: null, lastTestAt: null, lastRejectedAt: null, lastRejectedReason: null, lastUnmatchedAt: null };

  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    @Optional() private readonly delivery?: OwnlineDelivery,
  ) {}

  private key(): Buffer {
    const raw = this.environment.values.OWNLINE_PC_WEBHOOK_KEY;
    if (!raw) throw new ApiFailure(503, 'PC_WEBHOOK_NOT_CONFIGURED', 'PC webhooks are not configured on this deployment');
    return /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  }
  private encrypt(secret: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }
  private decrypt(encrypted: Buffer) {
    const decipher = createDecipheriv('aes-256-gcm', this.key(), encrypted.subarray(0, 12));
    decipher.setAuthTag(encrypted.subarray(12, 28));
    return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString('utf8');
  }
  private callbackUrl(token: string) {
    const base = this.environment.values.OWNLINE_PUBLIC_BASE_URL?.replace(/\/+$/, '');
    return `${base ?? ''}${WEBHOOK_PATH}/${token}`;
  }
  private appCallbackUrl() {
    const base = this.environment.values.OWNLINE_PUBLIC_BASE_URL?.replace(/\/+$/, '');
    return `${base ?? ''}${APP_WEBHOOK_PATH}`;
  }

  // ---------------------------------------------------------------- views
  private readonly selectSql = `SELECT a.id,a.subject,a.external_account_id,g.name AS agent_name,a.auth_status,
      w.route_token,w.callback_url,w.enabled,(w.secret_encrypted IS NOT NULL) AS secret_set,w.last_event_at,w.last_test_at,
      w.last_rejected_at,w.last_rejected_reason,
      (SELECT max(e.received_at) FROM ownline_pc_webhook_events e WHERE e.connection_id=a.id AND NOT e.test) AS last_push_at
    FROM upstream_accounts a LEFT JOIN agents g ON g.id=a.agent_id LEFT JOIN ownline_pc_webhooks w ON w.connection_id=a.id
    WHERE a.storefront_id=current_setting('app.site_id') AND a.owner_kind='AGENT' AND a.provider='pingcode' AND NOT a.historical_only`;
  private view(row: ViewRow): OwnlinePcWebhook {
    return {
      connectionId: row.id, agentName: row.agent_name, subject: row.subject, authStatus: row.auth_status,
      configured: Boolean(row.route_token), secretSet: Boolean(row.secret_set), enabled: row.enabled ?? false,
      callbackUrl: row.route_token ? row.callback_url ?? this.callbackUrl(row.route_token) : null,
      // Verified non-test pushes from either the per-account route or the application webhook.
      lastEventAt: (row.last_push_at ?? row.last_event_at)?.toISOString() ?? null, lastTestAt: row.last_test_at?.toISOString() ?? null,
      lastRejectedAt: row.last_rejected_at?.toISOString() ?? null, lastRejectedReason: row.last_rejected_reason ?? null,
    };
  }
  private meta() {
    const iso = (value: Date | null) => value?.toISOString() ?? null;
    const app = this.appStatus;
    return {
      publicBaseUrl: this.environment.values.OWNLINE_PUBLIC_BASE_URL ?? null, keyConfigured: Boolean(this.environment.values.OWNLINE_PC_WEBHOOK_KEY),
      app: {
        callbackUrl: this.appCallbackUrl(), secretConfigured: Boolean(this.environment.values.OWNLINE_PC_APP_WEBHOOK_SECRET),
        lastEventAt: iso(app.lastEventAt), lastTestAt: iso(app.lastTestAt), lastRejectedAt: iso(app.lastRejectedAt),
        lastRejectedReason: app.lastRejectedReason, lastUnmatchedAt: iso(app.lastUnmatchedAt),
      },
    };
  }

  // ---------------------------------------------------------------- admin
  async list(): Promise<{ items: OwnlinePcWebhook[]; publicBaseUrl: string | null; keyConfigured: boolean }> {
    const { rows } = await this.db.query<ViewRow>(`${this.selectSql} ORDER BY g.name NULLS LAST,a.created_at`);
    return { items: rows.map(row => this.view(row)), ...this.meta() };
  }

  /** Issue the callback URL before the secret exists (PinClode asks for the URL first, then reveals the secret). */
  async issueRoute(actorId: string, connectionId: string) {
    await this.db.transaction(async client => {
      await this.requireConnection(client, connectionId);
      await client.query(`INSERT INTO ownline_pc_webhooks(connection_id,route_token,secret_encrypted,created_by)
        VALUES($1,$2,NULL,$3) ON CONFLICT(connection_id) DO NOTHING`, [connectionId, randomBytes(24).toString('base64url'), actorId]);
    });
  }
  private async requireConnection(client: PoolClient, connectionId: string) {
    const { rowCount } = await client.query(`SELECT 1 FROM upstream_accounts WHERE id=$1 AND storefront_id=current_setting('app.site_id')
      AND owner_kind='AGENT' AND provider='pingcode' AND NOT historical_only FOR UPDATE`, [connectionId]);
    if (!rowCount) throw new ApiFailure(404, 'PC_CONNECTION_NOT_FOUND', 'Connection not found');
  }

  // ---------------------------------------------------------------- agent self-service
  /** The signed-in agent's own real PC connection (null if not authorized yet). */
  private async agentConnection(user: { id: string; authKind: string; agentId?: string | null }) {
    if (user.authKind !== 'PINCLODE' || !user.agentId) throw new ApiFailure(403, 'PC_AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    const { rows: [row] } = await this.db.query<{ id: string }>(`SELECT a.id FROM upstream_accounts a
      JOIN agents g ON g.id=a.agent_id AND g.user_id=$1 AND g.status='ACTIVE'
      WHERE a.storefront_id=current_setting('app.site_id') AND a.agent_id=$2 AND a.owner_kind='AGENT' AND a.provider='pingcode' AND NOT a.historical_only
        ${this.environment.siteId === 'duplex' ? "AND a.connection_purpose IS DISTINCT FROM 'USIMBOX_HOSTING' AND NOT EXISTS (SELECT 1 FROM duplex_usimbox_hosting_claims hc WHERE hc.connection_id=a.id)" : ''}
      ORDER BY a.created_at DESC,a.id LIMIT 1`, [user.id, user.agentId]);
    return row?.id ?? null;
  }
  async agentView(user: { id: string; authKind: string; agentId?: string | null }) {
    const connectionId = await this.agentConnection(user);
    if (!connectionId) return { item: null, ...this.meta() };
    const { rows: [row] } = await this.db.query<ViewRow>(`${this.selectSql} AND a.id=$1`, [connectionId]);
    return { item: row ? this.view(row) : null, ...this.meta() };
  }
  private async requireAgentConnection(user: { id: string; authKind: string; agentId?: string | null }) {
    const connectionId = await this.agentConnection(user);
    if (!connectionId) throw new ApiFailure(409, 'PC_CONNECTION_REQUIRED', 'Authorize your PinClode account first');
    return connectionId;
  }
  async agentIssueRoute(user: { id: string; authKind: string; agentId?: string | null }) {
    await this.issueRoute(user.id, await this.requireAgentConnection(user));
    return this.agentView(user);
  }
  async agentSaveCallbackUrl(user: { id: string; authKind: string; agentId?: string | null }, callbackUrl: string | null) {
    const connectionId = await this.requireAgentConnection(user);
    await this.db.transaction(async client => {
      await this.requireConnection(client, connectionId);
      await client.query(`INSERT INTO ownline_pc_webhooks(connection_id,route_token,secret_encrypted,callback_url,created_by)
        VALUES($1,$2,NULL,$3,$4) ON CONFLICT(connection_id) DO UPDATE
          SET callback_url=EXCLUDED.callback_url,updated_at=now()`,
      [connectionId, randomBytes(24).toString('base64url'), callbackUrl, user.id]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_PC_WEBHOOK_CALLBACK',$2,'Agent saved a PinClode receive-webhook callback address',NULL,$3::jsonb)`,
      [user.id, connectionId, JSON.stringify({ callbackUrl })]);
    });
    return this.agentView(user);
  }
  async agentSaveSecret(user: { id: string; authKind: string; agentId?: string | null }, secret: string) {
    await this.saveSecret(user.id, await this.requireAgentConnection(user), secret);
    return this.agentView(user);
  }
  async agentRemove(user: { id: string; authKind: string; agentId?: string | null }) {
    await this.remove(user.id, await this.requireAgentConnection(user));
    return this.agentView(user);
  }

  /** Save (or replace) the signing secret shown by PinClode; the callback path token stays stable once issued. */
  async saveSecret(actorId: string, connectionId: string, secret: string) {
    const encrypted = this.encrypt(secret);
    await this.db.transaction(async client => {
      const { rowCount } = await client.query(`SELECT 1 FROM upstream_accounts WHERE id=$1 AND storefront_id=current_setting('app.site_id')
        AND owner_kind='AGENT' AND provider='pingcode' AND NOT historical_only FOR UPDATE`, [connectionId]);
      if (!rowCount) throw new ApiFailure(404, 'PC_CONNECTION_NOT_FOUND', 'Connection not found');
      await client.query(`INSERT INTO ownline_pc_webhooks(connection_id,route_token,secret_encrypted,created_by)
        VALUES($1,$2,$3,$4) ON CONFLICT(connection_id) DO UPDATE
          SET secret_encrypted=EXCLUDED.secret_encrypted,enabled=true,last_rejected_at=NULL,last_rejected_reason=NULL,updated_at=now()`,
      [connectionId, randomBytes(24).toString('base64url'), encrypted, actorId]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_PC_WEBHOOK_SECRET',$2,'Administrator saved a PinClode receive-webhook secret',NULL,$3::jsonb)`,
      [actorId, connectionId, JSON.stringify({ connectionId })]);
    });
    return this.list();
  }

  async remove(actorId: string, connectionId: string) {
    await this.db.transaction(async client => {
      // Only OwnLine connections; historical ones may still be cleaned up.
      const { rowCount } = await client.query(`SELECT 1 FROM upstream_accounts WHERE id=$1 AND storefront_id=current_setting('app.site_id')
        AND provider='pingcode' FOR UPDATE`, [connectionId]);
      if (!rowCount) throw new ApiFailure(404, 'PC_CONNECTION_NOT_FOUND', 'Connection not found');
      await client.query('DELETE FROM ownline_pc_webhooks WHERE connection_id=$1', [connectionId]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_PC_WEBHOOK_REMOVED',$2,'Administrator removed a PinClode receive webhook',NULL,NULL)`, [actorId, connectionId]);
    });
    return this.list();
  }

  /**
   * A signed push that does not match the documented scheme: try the usual alternatives and log only which one (if any)
   * matches, plus sizes and the event name. Never logs the body, the secret or the signature.
   */
  private diagnoseSignature(source: string, secret: string, timestamp: string, rawBody: Buffer, provided: string, headers: WebhookHeaders) {
    const hmac = (key: string | Buffer, ...parts: (string | Buffer)[]) => { const h = createHmac('sha256', key); for (const part of parts) h.update(part); return h.digest('hex'); };
    const body = rawBody.toString('utf8');
    let reserialized: string | null = null; let event: string | null = null; let test: unknown = null;
    try { const parsed = JSON.parse(body) as { event?: string; test?: unknown }; reserialized = JSON.stringify(parsed); event = parsed.event ?? null; test = parsed.test ?? null; } catch { /* not JSON */ }
    const variants: Record<string, string | null> = {
      'ts.body': hmac(secret, timestamp, '.', rawBody),
      'body': hmac(secret, rawBody),
      'tsbody': hmac(secret, timestamp, rawBody),
      'ts.reserialized': reserialized === null ? null : hmac(secret, timestamp, '.', reserialized),
      'reserialized': reserialized === null ? null : hmac(secret, reserialized),
      'ts.body/trimmed-secret': hmac(secret.trim(), timestamp, '.', rawBody),
      'ts.body/hex-secret': /^[a-f0-9]+$/i.test(secret) && secret.length % 2 === 0 ? hmac(Buffer.from(secret, 'hex'), timestamp, '.', rawBody) : null,
    };
    const matched = Object.entries(variants).find(([, value]) => value !== null && value.toLowerCase() === provided.toLowerCase())?.[0] ?? null;
    console.error('PC webhook signature mismatch', JSON.stringify({ source, matchedVariant: matched, event, test, eventIdHeader: headers.eventId ?? null,
      testHeader: headers.test ?? null, bodyBytes: rawBody.length, nonAscii: /[^\x00-\x7f]/.test(body), skewSeconds: Math.round(Date.now() / 1000 - Number(timestamp)) }));
  }

  // ---------------------------------------------------------------- receiver
  /** Timestamp window, HMAC over timestamp + "." + raw body, envelope shape and the event-id header. */
  private async verified(source: string, secret: string, rawBody: Buffer, headers: WebhookHeaders, reject: Reject): Promise<{ envelope: Envelope; test: boolean }> {
    const timestamp = headers.timestamp ?? '';
    if (!/^\d{1,12}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) {
      return reject('WEBHOOK_TIMESTAMP_INVALID');
    }
    const provided = /^sha256=([a-f0-9]{64})$/i.exec(headers.signature ?? '')?.[1];
    if (!provided) return reject('WEBHOOK_SIGNATURE_INVALID');
    const expected = createHmac('sha256', secret).update(timestamp).update('.').update(rawBody).digest();
    if (!timingSafeEqual(expected, Buffer.from(provided, 'hex'))) {
      this.diagnoseSignature(source, secret, timestamp, rawBody, provided, headers);
      return reject('WEBHOOK_SIGNATURE_INVALID');
    }
    let envelope: Envelope;
    try { envelope = envelopeSchema.parse(JSON.parse(rawBody.toString('utf8'))); } catch { return reject('WEBHOOK_BODY_INVALID', 400); }
    if (headers.eventId && headers.eventId !== envelope.eventId) return reject('WEBHOOK_EVENT_ID_MISMATCH', 400);
    return { envelope, test: envelope.test === true || headers.test === 'true' };
  }

  /** Pull these connections' messages now; the Worker scheduler runs every second. */
  private async wake(client: PoolClient, connectionIds: string[]) {
    await client.query(`UPDATE upstream_accounts SET next_poll_at=now() WHERE id=ANY($1::uuid[]) AND storefront_id=current_setting('app.site_id') AND status='ACTIVE'
      AND (next_poll_at IS NULL OR next_poll_at>now())`, [connectionIds]);
  }

  /**
   * PinClode's `/api/app/v1/sms` list does not include MMS; inbound MMS arrives via `mms.received` webhook.
   * On Duplex, project verified MMS directly through OwnlineDelivery so lease-period isolation stays identical to SMS.
   */
  private async ingestInboundMms(client: PoolClient, connectionIds: string[], envelope: Envelope) {
    if (this.environment.siteId !== 'duplex') return null;
    if (!this.delivery) throw new ApiFailure(503, 'MMS_DELIVERY_UNAVAILABLE', 'MMS delivery is unavailable');
    const parsed = mmsPayloadSchema.safeParse(envelope.data);
    const occurredAt = envelope.occurredAt;
    if (!parsed.success || !occurredAt || !Number.isFinite(Date.parse(occurredAt))) {
      throw new ApiFailure(400, 'WEBHOOK_BODY_INVALID', 'Invalid MMS payload');
    }
    const mms = parsed.data;
    const { rows: [num] } = await client.query<{ id: string; connection_id: string; agent_id: string; phone_number: string; external_project_id: string | null }>(
      `SELECT n.id, a.id AS connection_id, a.agent_id, n.phone_number, b.external_project_id
        FROM provider_resource_bindings b
        JOIN phone_numbers n ON n.id=b.number_id
        JOIN upstream_accounts a ON a.id=n.upstream_account_id
        WHERE b.provider='pingcode' AND b.external_number_id=$2 AND a.id=ANY($1::uuid[])
          AND a.storefront_id='duplex' AND a.provider=b.provider AND a.owner_kind='AGENT'`,
      [connectionIds, mms.numberId],
    );
    if (!num) throw new ApiFailure(503, 'MMS_BINDING_UNAVAILABLE', 'MMS number binding is unavailable');

    const metadata = { subject: mms.mmsSubject, mediaType: mms.mediaType, attachments: mms.attachments };
    const normalized = {
      sender: mms.from, content: mms.content, occurredAt, phoneNumber: num.phone_number,
      connectionId: num.connection_id, upstreamAccountId: num.connection_id, ownerAgentId: num.agent_id,
    };
    await client.query(`INSERT INTO provider_message_receipts(provider,external_message_id,external_number_id,external_project_id,
        raw_payload,normalized_payload,upstream_account_id,connection_id,owner_agent_id,number_id,processing_status,ingested_at)
      VALUES('pingcode',$1,$2,$7,'{}'::jsonb,$3::jsonb,$4,$4,$5,$6,'CONNECTION_IMPORTED',now())
      ON CONFLICT(provider,external_message_id) DO NOTHING`,
    [mms.messageId, mms.numberId, JSON.stringify(normalized), num.connection_id, num.agent_id, num.id, num.external_project_id]);
    const { rowCount: owned } = await client.query(`SELECT 1 FROM provider_message_receipts
      WHERE provider='pingcode' AND external_message_id=$1 AND connection_id=$2 AND number_id=$3
        AND external_number_id=$4 AND processing_status='CONNECTION_IMPORTED' FOR UPDATE`,
    [mms.messageId, num.connection_id, num.id, mms.numberId]);
    if (!owned) throw new ApiFailure(409, 'MMS_RECEIPT_CONFLICT', 'MMS receipt belongs to a different binding');

    const result = await deliverSafely(client, this.delivery, {
      provider: 'pingcode', externalMessageId: mms.messageId, connectionId: num.connection_id,
      numberId: num.id, occurredAt, sender: mms.from, body: mms.content, mms: metadata,
    }, { requireDelivery: true });
    if (!result) throw new ApiFailure(503, 'MMS_DELIVERY_UNAVAILABLE', 'MMS delivery failed');
    return result;
  }

  /** Legacy per-account route: the path token selects the connection, its own stored secret authenticates the push. */
  async receive(token: string, rawBody: Buffer, headers: WebhookHeaders): Promise<WebhookReceipt> {
    // The route must belong to an OwnLine PinClode connection; anything else looks like a missing route.
    const { rows: [hook] } = await this.db.query<WebhookRow>(
      `SELECT w.* FROM ownline_pc_webhooks w JOIN upstream_accounts a ON a.id=w.connection_id
        AND a.storefront_id=current_setting('app.site_id') AND a.provider='pingcode'
        WHERE w.route_token=$1 AND w.enabled`, [token]);
    // Unknown tokens look exactly like a missing route.
    if (!hook) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const reject: Reject = async (reason, status = 401) => {
      await this.db.query(`UPDATE ownline_pc_webhooks SET last_rejected_at=now(),last_rejected_reason=$2 WHERE connection_id=$1`,
        [hook.connection_id, reason]);
      throw new ApiFailure(status, reason, 'Webhook rejected');
    };

    if (!hook.secret_encrypted) return reject('WEBHOOK_SECRET_MISSING');
    let secret: string;
    try { secret = this.decrypt(hook.secret_encrypted); } catch { return reject('WEBHOOK_SECRET_UNREADABLE', 500); }
    const { envelope, test } = await this.verified(hook.connection_id, secret, rawBody, headers, reject);

    const result = await this.db.transaction(async client => {
      const { rowCount: fresh } = await client.query(`INSERT INTO ownline_pc_webhook_events(connection_id,event_id,event,test)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [hook.connection_id, envelope.eventId, envelope.event, test]);
      const duplicate = !fresh;
      if (duplicate && (test || envelope.event !== 'mms.received' || this.environment.siteId !== 'duplex')) {
        return { receipt: { accepted: true, duplicate: true } as const, delivery: null };
      }
      if (test) {
        await client.query('UPDATE ownline_pc_webhooks SET last_test_at=now() WHERE connection_id=$1', [hook.connection_id]);
        return { receipt: { accepted: true, test: true } as const, delivery: null };
      }
      await client.query('UPDATE ownline_pc_webhooks SET last_event_at=now() WHERE connection_id=$1', [hook.connection_id]);
      const delivery = envelope.event === 'mms.received' ? await this.ingestInboundMms(client, [hook.connection_id], envelope) : null;
      if (envelope.event === 'sms.received' || envelope.event === 'mms.received') await this.wake(client, [hook.connection_id]);
      const receipt: WebhookReceipt = duplicate ? { accepted: true, duplicate: true } : { accepted: true };
      return { receipt, delivery };
    });
    await result.delivery?.afterCommit?.();
    if (!result.receipt.duplicate && !result.receipt.test) {
      console.log('PC webhook accepted', { connectionId: hook.connection_id, event: envelope.event, eventId: envelope.eventId });
    }
    return result.receipt;
  }

  /** Application-level route: the signed subject scopes the connection candidates. */
  async receiveApp(rawBody: Buffer, headers: WebhookHeaders): Promise<WebhookReceipt> {
    const secret = this.environment.values.OWNLINE_PC_APP_WEBHOOK_SECRET;
    if (!secret) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const reject: Reject = async (reason, status = 401) => {
      this.appStatus.lastRejectedAt = new Date(); this.appStatus.lastRejectedReason = reason;
      throw new ApiFailure(status, reason, 'Webhook rejected');
    };
    const { envelope, test } = await this.verified('application', secret, rawBody, headers, reject);
    if (test) { this.appStatus.lastTestAt = new Date(); return { accepted: true, test: true }; }
    if (envelope.event !== 'sms.received' && envelope.event !== 'mms.received') {
      console.log('PC app webhook ignored', JSON.stringify({ event: envelope.event, eventId: envelope.eventId }));
      return { accepted: true };
    }
    const subject = envelope.data?.subject;
    if (!subject) return reject('WEBHOOK_BODY_INVALID', 400);

    const { rows } = await this.db.query<{ id: string }>(`SELECT id FROM upstream_accounts WHERE storefront_id=$2
      AND provider='pingcode' AND NOT historical_only AND subject=$1 ORDER BY created_at DESC,id`, [subject, this.environment.siteId]);
    if (!rows.length) {
      this.appStatus.lastUnmatchedAt = new Date();
      console.warn('PC app webhook without connection', { event: envelope.event, eventId: envelope.eventId });
      if (this.environment.siteId === 'duplex' && envelope.event === 'mms.received') {
        throw new ApiFailure(503, 'MMS_BINDING_UNAVAILABLE', 'MMS connection binding is unavailable');
      }
      return { accepted: true, unmatched: true };
    }
    const ids = rows.map(row => row.id);
    const result = await this.db.transaction(async client => {
      const { rowCount: fresh } = await client.query(`INSERT INTO ownline_pc_webhook_events(connection_id,event_id,event,test)
        VALUES($1,$2,$3,false) ON CONFLICT DO NOTHING`, [ids[0], envelope.eventId, envelope.event]);
      const duplicate = !fresh;
      if (duplicate && (envelope.event !== 'mms.received' || this.environment.siteId !== 'duplex')) {
        return { receipt: { accepted: true, duplicate: true } as const, delivery: null };
      }
      const delivery = envelope.event === 'mms.received' ? await this.ingestInboundMms(client, ids, envelope) : null;
      await this.wake(client, ids);
      const receipt: WebhookReceipt = duplicate ? { accepted: true, duplicate: true } : { accepted: true };
      return { receipt, delivery };
    });
    await result.delivery?.afterCommit?.();
    this.appStatus.lastEventAt = new Date();
    if (!result.receipt.duplicate) console.log('PC app webhook accepted', JSON.stringify({ connectionId: ids[0], event: envelope.event, eventId: envelope.eventId }));
    return result.receipt;
  }
}
