import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { OwnlinePcWebhook } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';

/** PinClode retries with the same event id; signatures older than this are rejected as replays. */
const MAX_SKEW_SECONDS = 300;
const WEBHOOK_PATH = '/api/ownline/webhooks/pingcode';

const envelopeSchema = z.object({
  eventId: z.string().min(1).max(200),
  event: z.string().min(1).max(60),
  occurredAt: z.string().optional(),
  test: z.boolean().optional(),
  data: z.object({ numberId: z.union([z.number(), z.string()]).optional() }).passthrough().optional(),
}).passthrough();

type WebhookRow = {
  connection_id: string; route_token: string; callback_url: string | null; secret_encrypted: Buffer | null; enabled: boolean;
  last_event_at: Date | null; last_test_at: Date | null; last_rejected_at: Date | null; last_rejected_reason: string | null;
};
type ConnectionRow = {
  id: string; subject: string; external_account_id: string; agent_name: string | null; auth_status: string;
};

type ViewRow = ConnectionRow & Partial<WebhookRow> & { secret_set?: boolean | null };

export type WebhookHeaders = { eventId?: string; timestamp?: string; signature?: string; test?: string };

/**
 * PinClode receive webhooks (sms.received / mms.received). Each agent PC account has its own signing secret, so every
 * connection gets its own callback path token. A verified push does not import the payload: it only schedules an
 * immediate Worker pull of that connection, keeping one ingestion path (dedup, delivery, quota, forwarding).
 */
@Injectable()
export class OwnlinePcWebhooks {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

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

  // ---------------------------------------------------------------- views
  private readonly selectSql = `SELECT a.id,a.subject,a.external_account_id,g.name AS agent_name,a.auth_status,
      w.route_token,w.callback_url,w.enabled,(w.secret_encrypted IS NOT NULL) AS secret_set,w.last_event_at,w.last_test_at,
      w.last_rejected_at,w.last_rejected_reason
    FROM upstream_accounts a LEFT JOIN agents g ON g.id=a.agent_id LEFT JOIN ownline_pc_webhooks w ON w.connection_id=a.id
    WHERE a.storefront_id=current_setting('app.site_id') AND a.owner_kind='AGENT' AND a.provider='pingcode' AND NOT a.historical_only`;
  private view(row: ViewRow): OwnlinePcWebhook {
    return {
      connectionId: row.id, agentName: row.agent_name, subject: row.subject, authStatus: row.auth_status,
      configured: Boolean(row.route_token), secretSet: Boolean(row.secret_set), enabled: row.enabled ?? false,
      callbackUrl: row.route_token ? row.callback_url ?? this.callbackUrl(row.route_token) : null,
      lastEventAt: row.last_event_at?.toISOString() ?? null, lastTestAt: row.last_test_at?.toISOString() ?? null,
      lastRejectedAt: row.last_rejected_at?.toISOString() ?? null, lastRejectedReason: row.last_rejected_reason ?? null,
    };
  }
  private meta() {
    return { publicBaseUrl: this.environment.values.OWNLINE_PUBLIC_BASE_URL ?? null, keyConfigured: Boolean(this.environment.values.OWNLINE_PC_WEBHOOK_KEY) };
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
  private diagnoseSignature(connectionId: string, secret: string, timestamp: string, rawBody: Buffer, provided: string, headers: WebhookHeaders) {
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
    console.error('PC webhook signature mismatch', JSON.stringify({ connectionId, matchedVariant: matched, event, test, eventIdHeader: headers.eventId ?? null,
      testHeader: headers.test ?? null, bodyBytes: rawBody.length, nonAscii: /[^\x00-\x7f]/.test(body), skewSeconds: Math.round(Date.now() / 1000 - Number(timestamp)) }));
  }

  // ---------------------------------------------------------------- receiver
  async receive(token: string, rawBody: Buffer, headers: WebhookHeaders): Promise<{ accepted: true; duplicate?: true; test?: true }> {
    // The route must belong to an OwnLine PinClode connection; anything else looks like a missing route.
    const { rows: [hook] } = await this.db.query<WebhookRow>(
      `SELECT w.* FROM ownline_pc_webhooks w JOIN upstream_accounts a ON a.id=w.connection_id
        AND a.storefront_id=current_setting('app.site_id') AND a.provider='pingcode'
        WHERE w.route_token=$1 AND w.enabled`, [token]);
    // Unknown tokens look exactly like a missing route.
    if (!hook) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const reject = async (reason: string, status = 401): Promise<never> => {
      await this.db.query(`UPDATE ownline_pc_webhooks SET last_rejected_at=now(),last_rejected_reason=$2 WHERE connection_id=$1`,
        [hook.connection_id, reason]);
      throw new ApiFailure(status, reason, 'Webhook rejected');
    };

    const timestamp = headers.timestamp ?? '';
    if (!/^\d{1,12}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) {
      return reject('WEBHOOK_TIMESTAMP_INVALID');
    }
    const provided = /^sha256=([a-f0-9]{64})$/i.exec(headers.signature ?? '')?.[1];
    if (!provided) return reject('WEBHOOK_SIGNATURE_INVALID');
    if (!hook.secret_encrypted) return reject('WEBHOOK_SECRET_MISSING');
    let secret: string;
    try { secret = this.decrypt(hook.secret_encrypted); } catch { return reject('WEBHOOK_SECRET_UNREADABLE', 500); }
    const expected = createHmac('sha256', secret).update(timestamp).update('.').update(rawBody).digest();
    if (!timingSafeEqual(expected, Buffer.from(provided, 'hex'))) {
      this.diagnoseSignature(hook.connection_id, secret, timestamp, rawBody, provided, headers);
      return reject('WEBHOOK_SIGNATURE_INVALID');
    }

    let envelope: z.infer<typeof envelopeSchema>;
    try { envelope = envelopeSchema.parse(JSON.parse(rawBody.toString('utf8'))); } catch { return reject('WEBHOOK_BODY_INVALID', 400); }
    if (headers.eventId && headers.eventId !== envelope.eventId) return reject('WEBHOOK_EVENT_ID_MISMATCH', 400);
    const test = envelope.test === true || headers.test === 'true';

    return this.db.transaction(async client => {
      const { rowCount: fresh } = await client.query(`INSERT INTO ownline_pc_webhook_events(connection_id,event_id,event,test)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [hook.connection_id, envelope.eventId, envelope.event, test]);
      if (!fresh) return { accepted: true as const, duplicate: true as const };
      if (test) {
        await client.query('UPDATE ownline_pc_webhooks SET last_test_at=now() WHERE connection_id=$1', [hook.connection_id]);
        return { accepted: true as const, test: true as const };
      }
      await client.query('UPDATE ownline_pc_webhooks SET last_event_at=now() WHERE connection_id=$1', [hook.connection_id]);
      console.log('PC webhook accepted', JSON.stringify({ connectionId: hook.connection_id, event: envelope.event, eventId: envelope.eventId }));
      if (envelope.event === 'sms.received' || envelope.event === 'mms.received') {
        // Pull this connection's messages now; the Worker scheduler runs every second.
        await client.query(`UPDATE upstream_accounts SET next_poll_at=now() WHERE id=$1 AND storefront_id=current_setting('app.site_id') AND status='ACTIVE'
          AND (next_poll_at IS NULL OR next_poll_at>now())`, [hook.connection_id]);
      }
      return { accepted: true as const };
    });
  }
}
