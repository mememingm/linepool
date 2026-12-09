import { Body, Controller, Get, Injectable, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import type { PoolClient } from 'pg';
import { lockOwnlineNumber, type SqlClient } from '../ownline/commerce-common.js';
import { includesCapability } from './capabilities.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { safeErrorDetails } from '../error-summary.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { PcHttpFailure, PcHttpProvider } from '../pc/http-provider.js';

const uuidSchema = z.string().uuid();
const bindInputSchema = z.strictObject({
  rotateCredentials: z.boolean().optional(),
  inbound: z.boolean().optional(),
  outbound: z.boolean().optional(),
});
const callsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(400).optional(),
});

const voiceNumberStatusSchema = z.object({
  id: z.number().int().positive(),
  phoneNumber: z.string(),
  canonicalPhone: z.string().optional(),
  status: z.string().default('ACTIVE'),
  carrier: z.string().nullish(),
  region: z.string().nullish(),
  grantState: z.string().default('NONE'),
  gatewayStatus: z.string().default('unknown'),
  gatewayAvailability: z.string().optional(),
  busy: z.boolean().default(false),
  canDial: z.boolean().default(false),
  observedAt: z.string().nullish(),
  stale: z.boolean().default(false),
  voiceEnabled: z.boolean().default(false),
  allowOutbound: z.boolean().default(false),
  allowExternalClients: z.boolean().default(false),
}).passthrough();

const voiceClientItemSchema = z.object({
  client_id: z.string(),
  label: z.string().optional(),
  mode: z.string().optional(),
  sip_username: z.string(),
  enabled: z.boolean().default(true),
  inbound: z.boolean().default(true),
  outbound: z.boolean().default(true),
  suspended: z.boolean().default(false),
  effective_suspended: z.boolean().default(false),
  active_calls: z.number().int().nonnegative().default(0),
  created_at: z.string().nullish(),
  expires_at: z.string().nullish(),
  expired: z.boolean().default(false),
}).passthrough();

const voiceClientsListSchema = z.object({
  number: z.string().optional(),
  number_suspended: z.boolean().default(false),
  max_clients: z.number().int().nonnegative().default(8),
  items: z.array(voiceClientItemSchema),
}).passthrough();

const voiceBindResponseSchema = z.object({
  number: z.string(),
  client_id: z.string(),
  label: z.string().optional(),
  mode: z.string().optional(),
  sip_username: z.string(),
  authorization_username: z.string().optional(),
  sip_password: z.string().nullish(),
  ha1: z.string().nullish(),
  domain: z.string(),
  realm: z.string().optional(),
  sip_proxy: z.string(),
  websocket_url: z.string().nullish(),
  transport: z.string().default('tls'),
  registration_expires_seconds: z.number().int().positive().default(300),
  inbound: z.boolean().default(true),
  outbound: z.boolean().default(true),
  suspended: z.boolean().default(false),
  client_suspended: z.boolean().default(false),
  number_suspended: z.boolean().default(false),
  expires_at: z.string().nullish(),
  credentials_rotated: z.boolean().default(false),
}).passthrough();

const voiceCallItemSchema = z.object({
  id: z.string(),
  own_number: z.string().optional(),
  peer_number: z.string().default(''),
  direction: z.string().default('out'),
  state: z.string().default('ended'),
  outcome: z.string().default('missed'),
  started_at: z.string(),
  answered_at: z.string().nullish(),
  ended_at: z.string().nullish(),
  reason: z.string().nullish(),
  sip_code: z.number().int().nullish(),
  client_id: z.string().nullish(),
  client_label: z.string().nullish(),
  ai_handled: z.boolean().optional(),
}).passthrough();

const voiceCallsQueryResponseSchema = z.object({
  items: z.array(voiceCallItemSchema).default([]),
  nextCursor: z.string().nullish(),
  effectiveFrom: z.string().nullish(),
  effectiveTo: z.string().nullish(),
}).passthrough();

type LeaseVoiceContext = {
  leaseId: string;
  userId: string;
  numberId: string;
  phoneNumber: string;
  capabilityTier: string;
  active: boolean;
  authKind: string;
  accountStatus: string;
  accessToken: string | null;
};

/** Deterministic per-lease SIP clientId so a renewed or reassigned number never shares credentials across buyers. */
export function leaseVoiceClientId(leaseId: string) {
  return `np_${leaseId.replace(/-/g, '').slice(0, 24)}`;
}

function mapPcFailure(error: unknown): never {
  if (error instanceof ApiFailure) throw error;
  if (error instanceof PcHttpFailure) {
    if (error.status === 401 || error.status === 403) {
      throw new ApiFailure(502, 'PC_VOICE_AUTH_FAILED', 'Carrier voice authorization failed');
    }
    const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 502;
    throw new ApiFailure(status, error.reason, error.reason);
  }
  throw new ApiFailure(502, 'PC_VOICE_UNAVAILABLE', 'Voice service temporarily unavailable');
}

/**
 * Duplex Voice & SIP Application API bridge.
 * Strictly isolates SIP clients per lease (`np_<leaseId>`), clips call history to the buyer's own paid periods,
 * and auto-revokes credentials on lease expiry/release via OwnlineMaintenance. Never logs sip_password or ha1.
 */
@Injectable()
export class DuplexVoiceService {
  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    private readonly pc: PcHttpProvider,
  ) {}

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  private async leaseContext(userId: string, leaseId: string, client?: PoolClient): Promise<LeaseVoiceContext> {
    const sql: SqlClient = client ?? this.db;
    const { rows: [row] } = await sql.query<{
      id: string; user_id: string; number_id: string; phone_number: string;
      capability_tier: string; active: boolean; auth_kind: string; account_status: string; access_token: string | null;
    }>(`SELECT l.id, l.user_id, l.number_id, n.phone_number, l.capability_tier,
          (l.status='ACTIVE' AND l.expires_at>clock_timestamp()) AS active,
          u.auth_kind, u.account_status,
          CASE WHEN a.status='ACTIVE' AND a.auth_status='ACTIVE' AND a.access_expires_at>now()+interval '30 seconds'
            THEN a.access_token ELSE NULL END AS access_token
        FROM ownline_leases l
        JOIN users u ON u.id=l.user_id
        JOIN phone_numbers n ON n.id=l.number_id
        JOIN upstream_accounts a ON a.id=n.upstream_account_id AND a.storefront_id='duplex' AND a.provider='pingcode'
        WHERE l.id=$1 AND l.user_id=$2${client ? ' FOR UPDATE OF l' : ''}`,
    [leaseId, userId]);
    if (!row) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    return {
      leaseId: row.id,
      userId: row.user_id,
      numberId: row.number_id,
      phoneNumber: row.phone_number,
      capabilityTier: row.capability_tier,
      active: row.active,
      authKind: row.auth_kind,
      accountStatus: row.account_status,
      accessToken: row.access_token,
    };
  }

  private requireToken(ctx: LeaseVoiceContext): string {
    if (!ctx.accessToken) throw new ApiFailure(503, 'PC_CONNECTION_UNAVAILABLE', 'Carrier connection temporarily unavailable');
    return ctx.accessToken;
  }

  private async paidPeriods(userId: string, leaseId: string): Promise<Array<{ startsAt: Date; endsAt: Date }>> {
    const { rows } = await this.db.query<{ starts_at: Date; ends_at: Date }>(
      `SELECT starts_at, ends_at FROM ownline_lease_periods
        WHERE lease_id=$1 AND user_id=$2 ORDER BY starts_at ASC`,
      [leaseId, userId],
    );
    return rows.map(r => ({ startsAt: r.starts_at, endsAt: r.ends_at }));
  }

  async status(userId: string, leaseId: string) {
    this.requireSite();
    const ctx = await this.leaseContext(userId, leaseId);
    // Never query live carrier voice status for an expired/released lease or non-VOICE tier (prevents tenant leakage & unauthorized voice use).
    if (!ctx.active || ctx.accountStatus !== 'ACTIVE' || !includesCapability(ctx.capabilityTier, 'VOICE')) {
      return {
        leaseId: ctx.leaseId,
        active: false,
        phoneNumber: ctx.phoneNumber,
        voiceNumberId: 0,
        status: 'inactive',
        carrier: null,
        grantState: 'inactive',
        gatewayStatus: 'offline',
        busy: false,
        canDial: false,
        voiceEnabled: false,
        allowOutbound: false,
        allowExternalClients: false,
        numberSuspended: false,
        client: null,
      };
    }
    const token = this.requireToken(ctx);
    const clientId = leaseVoiceClientId(ctx.leaseId);
    try {
      const rawStatus = await this.pc.voiceNumberByPhone(token, ctx.phoneNumber);
      const num = voiceNumberStatusSchema.parse(rawStatus);
      let clients = { number_suspended: false, max_clients: 8, items: [] as z.infer<typeof voiceClientItemSchema>[] };
      try {
        clients = voiceClientsListSchema.parse(await this.pc.voiceClients(token, String(num.id)));
      } catch {
        // Non-fatal: still show number voice policy status even if clients list is temporarily unavailable.
      }
      const mine = clients.items.find(it => it.client_id === clientId) ?? null;
      return {
        leaseId: ctx.leaseId,
        active: ctx.active,
        phoneNumber: ctx.phoneNumber,
        voiceNumberId: num.id,
        status: num.status,
        carrier: num.carrier ?? null,
        grantState: num.grantState,
        gatewayStatus: num.gatewayStatus,
        busy: num.busy,
        canDial: num.canDial,
        voiceEnabled: num.voiceEnabled,
        allowOutbound: num.allowOutbound,
        allowExternalClients: num.allowExternalClients,
        numberSuspended: clients.number_suspended,
        client: mine ? {
          clientId: mine.client_id,
          label: mine.label ?? mine.client_id,
          sipUsername: mine.sip_username,
          enabled: mine.enabled,
          inbound: mine.inbound,
          outbound: mine.outbound,
          suspended: mine.suspended,
          effectiveSuspended: mine.effective_suspended,
          activeCalls: mine.active_calls,
          createdAt: mine.created_at ?? null,
        } : null,
      };
    } catch (error) {
      mapPcFailure(error);
    }
  }

  /**
   * Binds (or rotates) the lease-scoped SIP client and returns standard SIP credentials plus a ready-to-paste
   * JSON payload compatible with `simhub-phone-mobile` (`provisioning.dart` `_parseJsonProvisioning`).
   */
  async bindCredentials(userId: string, leaseId: string, input: z.infer<typeof bindInputSchema>) {
    this.requireSite();
    const { numberId } = await this.leaseContext(userId, leaseId);
    return this.db.transaction(async client => {
      await lockOwnlineNumber(client, numberId);
      const ctx = await this.leaseContext(userId, leaseId, client);
      if (ctx.authKind !== 'LOCAL') throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active local account is required');
      if (ctx.accountStatus !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', 'Account is not active');
      if (!ctx.active) throw new ApiFailure(409, 'LEASE_NOT_ACTIVE', 'This number is not in a paid period');
      if (!includesCapability(ctx.capabilityTier, 'VOICE')) {
        throw new ApiFailure(403, 'CAPABILITY_REQUIRED', 'This number\'s plan does not include voice calling');
      }
      const token = this.requireToken(ctx);
      const clientId = leaseVoiceClientId(ctx.leaseId);
      const tail = ctx.phoneNumber.slice(-4);
      try {
        const num = voiceNumberStatusSchema.parse(await this.pc.voiceNumberByPhone(token, ctx.phoneNumber));
        const raw = await this.pc.voiceBindClient(token, String(num.id), {
          clientId,
          label: `NoonPing ·${tail}`,
          inbound: input.inbound ?? true,
          outbound: input.outbound ?? true,
          rotateCredentials: input.rotateCredentials ?? false,
        });
        const bound = voiceBindResponseSchema.parse(raw);

        // Build JSON directly consumable by `simhub-phone-mobile` (maps `sip_password` -> `password`).
        const simhubProvisioning = {
          number: bound.number,
          label: bound.label ?? `NoonPing ·${tail}`,
          group: 'NoonPing',
          mode: bound.mode ?? 'per_number',
          sip_username: bound.sip_username,
          authorization_username: bound.authorization_username ?? bound.sip_username,
          ...(bound.sip_password ? { password: bound.sip_password } : {}),
          ...(bound.ha1 ? { ha1: bound.ha1 } : {}),
          domain: bound.domain,
          realm: bound.realm ?? bound.domain,
          sip_proxy: bound.sip_proxy,
          transport: bound.transport,
          media_encryption: bound.transport.toLowerCase() === 'tls' ? 'mandatory' : 'none',
          registration_expires_seconds: bound.registration_expires_seconds,
        };

        return {
          leaseId: ctx.leaseId,
          number: bound.number,
          clientId: bound.client_id,
          label: bound.label ?? `NoonPing ·${tail}`,
          sipUsername: bound.sip_username,
          authorizationUsername: bound.authorization_username ?? bound.sip_username,
          sipPassword: bound.sip_password ?? null,
          ha1: bound.ha1 ?? null,
          domain: bound.domain,
          realm: bound.realm ?? bound.domain,
          sipProxy: bound.sip_proxy,
          websocketUrl: bound.websocket_url ?? null,
          transport: bound.transport,
          registrationExpiresSeconds: bound.registration_expires_seconds,
          inbound: bound.inbound,
          outbound: bound.outbound,
          suspended: bound.suspended,
          credentialsRotated: bound.credentials_rotated,
          provisioningJson: JSON.stringify(simhubProvisioning),
        };
      } catch (error) {
        mapPcFailure(error);
      }
    });
  }

  async clientAction(userId: string, leaseId: string, action: 'suspend' | 'resume' | 'revoke') {
    this.requireSite();
    const { numberId } = await this.leaseContext(userId, leaseId);
    return this.db.transaction(async client => {
      await lockOwnlineNumber(client, numberId);
      const ctx = await this.leaseContext(userId, leaseId, client);
      if (ctx.authKind !== 'LOCAL') throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active local account is required');
      if (action === 'resume' && ctx.accountStatus !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', 'Account is not active');
      if (action === 'resume' && !ctx.active) throw new ApiFailure(409, 'LEASE_NOT_ACTIVE', 'This number is not in a paid period');
      if (action === 'resume' && !includesCapability(ctx.capabilityTier, 'VOICE')) {
        throw new ApiFailure(403, 'CAPABILITY_REQUIRED', 'This number\'s plan does not include voice calling');
      }
      const token = this.requireToken(ctx);
      const clientId = leaseVoiceClientId(ctx.leaseId);
      try {
        const num = voiceNumberStatusSchema.parse(await this.pc.voiceNumberByPhone(token, ctx.phoneNumber));
        const res = await this.pc.voiceClientAction(token, String(num.id), clientId, action);
        return { leaseId: ctx.leaseId, clientId, action, result: res };
      } catch (error) {
        mapPcFailure(error);
      }
    });
  }

  async calls(userId: string, leaseId: string, query: z.infer<typeof callsQuerySchema>) {
    this.requireSite();
    const ctx = await this.leaseContext(userId, leaseId);
    const token = this.requireToken(ctx);
    const periods = await this.paidPeriods(userId, leaseId);
    if (!periods.length) return { items: [], nextCursor: null };
    const minStart = periods[0]!.startsAt;
    const maxEnd = periods[periods.length - 1]!.endsAt;
    const now = new Date();
    const effectiveTo = maxEnd.getTime() < now.getTime() ? maxEnd : now;
    try {
      const num = voiceNumberStatusSchema.parse(await this.pc.voiceNumberByPhone(token, ctx.phoneNumber));
      const raw = await this.pc.voiceQueryCalls(token, String(num.id), {
        from: minStart.toISOString(),
        to: effectiveTo.toISOString(),
        limit: query.limit ?? 30,
        ...(query.cursor ? { cursor: query.cursor } : {}),
      });
      const parsed = voiceCallsQueryResponseSchema.parse(raw);
      // Belt-and-suspenders: keep only calls whose start timestamp falls inside one of this buyer's paid periods.
      const filtered = parsed.items.filter(item => {
        const ms = Date.parse(item.started_at);
        if (!Number.isFinite(ms)) return false;
        return periods.some(p => ms >= p.startsAt.getTime() && ms < p.endsAt.getTime());
      });
      return {
        items: filtered.map(item => {
          const startMs = Date.parse(item.started_at);
          const ansMs = item.answered_at ? Date.parse(item.answered_at) : NaN;
          const endMs = item.ended_at ? Date.parse(item.ended_at) : NaN;
          const durationSec = Number.isFinite(ansMs) && Number.isFinite(endMs) && endMs >= ansMs
            ? Math.round((endMs - ansMs) / 1000)
            : (Number.isFinite(startMs) && Number.isFinite(endMs) && item.outcome === 'answered' && endMs >= startMs
              ? Math.round((endMs - startMs) / 1000) : 0);
          return {
            id: item.id,
            peer: item.peer_number,
            direction: item.direction,
            state: item.state,
            outcome: item.outcome,
            startedAt: item.started_at,
            answeredAt: item.answered_at ?? null,
            endedAt: item.ended_at ?? null,
            durationSec,
            reason: item.reason ?? null,
            sipCode: item.sip_code ?? null,
            aiHandled: item.ai_handled === true,
          };
        }),
        nextCursor: parsed.nextCursor ?? null,
      };
    } catch (error) {
      mapPcFailure(error);
    }
  }

  /** Reconfirm every prior tenant before making a released number available again. */
  async verifyRelist(client: PoolClient, numberId: string) {
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM ownline_leases WHERE number_id=$1 AND status='RELEASED'", [numberId]);
    if (!rows.length) return;
    try {
      await this.revokeNumberClients(client, numberId, rows.map(row => row.id));
    } catch (error) {
      console.warn('Duplex SIP relist verification failed', { numberId, ...safeErrorDetails(error) });
      throw new ApiFailure(503, 'SIP_REVOCATION_PENDING', 'Carrier SIP revocation could not be verified');
    }
  }

  async sweepExpiredLeaseClients() {
    if (this.environment.siteId !== 'duplex') return;
    const { rows } = await this.db.query<{ id: string; number_id: string }>(`SELECT l.id,l.number_id
      FROM ownline_leases l
      JOIN users u ON u.id=l.user_id
      JOIN phone_numbers n ON n.id=l.number_id
      JOIN upstream_accounts a ON a.id=n.upstream_account_id AND a.storefront_id='duplex' AND a.provider='pingcode'
      WHERE (
          (l.status IN ('HELD','RELEASED') AND l.expires_at<=now() AND (l.sip_revoked_at IS NULL OR l.sip_revoked_at<l.expires_at))
          OR (u.account_status<>'ACTIVE' AND l.sip_revoked_at IS NULL)
          OR (l.capability_tier<>'VOICE' AND l.sip_revoked_at IS NULL
              AND EXISTS(SELECT 1 FROM duplex_order_capabilities c WHERE c.lease_id=l.id AND c.code='VOICE'))
        )
        AND l.sip_revoke_retry_at<=now()
      ORDER BY (u.account_status<>'ACTIVE') DESC,(l.status='HELD') DESC,l.sip_revoke_retry_at,l.expires_at,l.id LIMIT 20`);
    for (const lease of rows) {
      try {
        await this.db.transaction(async client => {
          await lockOwnlineNumber(client, lease.number_id);
          const due = await client.query(`SELECT 1 FROM ownline_leases l JOIN users u ON u.id=l.user_id
            WHERE l.id=$1 AND (
              (l.status IN ('HELD','RELEASED') AND l.expires_at<=now() AND (l.sip_revoked_at IS NULL OR l.sip_revoked_at<l.expires_at))
              OR (u.account_status<>'ACTIVE' AND l.sip_revoked_at IS NULL)
              OR (l.capability_tier<>'VOICE' AND l.sip_revoked_at IS NULL
                  AND EXISTS(SELECT 1 FROM duplex_order_capabilities c WHERE c.lease_id=l.id AND c.code='VOICE'))
            )
            AND l.sip_revoke_retry_at<=now() FOR UPDATE OF l`, [lease.id]);
          if (!due.rowCount) return;
          await this.revokeNumberClients(client, lease.number_id, [lease.id]);
          await client.query('UPDATE ownline_leases SET sip_revoked_at=clock_timestamp() WHERE id=$1', [lease.id]);
        });
      } catch (error) {
        await this.db.query(`UPDATE ownline_leases SET sip_revoke_retry_at=now()+interval '5 minutes'
          WHERE id=$1`, [lease.id]);
        console.warn('Duplex SIP revocation will retry', { leaseId: lease.id, ...safeErrorDetails(error) });
      }
    }
  }

  private async revokeNumberClients(client: PoolClient, numberId: string, leaseIds: string[]) {
    const { rows: [row] } = await client.query<{ phone_number: string; access_token: string }>(`SELECT n.phone_number,a.access_token
      FROM phone_numbers n JOIN upstream_accounts a ON a.id=n.upstream_account_id
      WHERE n.id=$1 AND a.storefront_id='duplex' AND a.provider='pingcode' AND a.status='ACTIVE'
        AND a.auth_status='ACTIVE' AND a.access_expires_at>now()+interval '30 seconds' AND a.access_token<>''`, [numberId]);
    if (!row) throw new ApiFailure(503, 'PC_CONNECTION_UNAVAILABLE', 'Carrier connection temporarily unavailable');
    const token = row.access_token;
    const num = voiceNumberStatusSchema.parse(await this.pc.voiceNumberByPhone(token, row.phone_number));
    const id = String(num.id);
    const targets = new Set(leaseIds.map(leaseVoiceClientId));
    const stillEnabled = async () => voiceClientsListSchema.parse(await this.pc.voiceClients(token, id))
      .items.filter(item => targets.has(item.client_id) && (item.enabled || item.active_calls > 0));
    const clients = await stillEnabled();
    if (!clients.length) return;
    for (const item of clients) await this.pc.voiceClientAction(token, id, item.client_id, 'revoke');
    if ((await stillEnabled()).length) throw new ApiFailure(503, 'SIP_REVOCATION_PENDING', 'Carrier SIP client remains active');
  }

}

@Controller('duplex/leases')
@UseGuards(SessionGuard)
export class DuplexVoiceController {
  constructor(private readonly voice: DuplexVoiceService) {}

  @Get(':id/voice')
  async status(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string) {
    return { data: await this.voice.status(request.user.id, id) };
  }

  @Post(':id/voice/credentials')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  async bindCredentials(
    @Req() request: SessionRequest,
    @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(bindInputSchema)) body: z.infer<typeof bindInputSchema>,
  ) {
    return { data: await this.voice.bindCredentials(request.user.id, id, body) };
  }

  @Post(':id/voice/suspend')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  async suspend(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string) {
    return { data: await this.voice.clientAction(request.user.id, id, 'suspend') };
  }

  @Post(':id/voice/resume')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  async resume(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string) {
    return { data: await this.voice.clientAction(request.user.id, id, 'resume') };
  }

  @Post(':id/voice/revoke')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  async revoke(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string) {
    return { data: await this.voice.clientAction(request.user.id, id, 'revoke') };
  }

  @Get(':id/voice/calls')
  async calls(
    @Req() request: SessionRequest,
    @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Query(new SchemaPipe(callsQuerySchema)) query: z.infer<typeof callsQuerySchema>,
  ) {
    return { data: await this.voice.calls(request.user.id, id, query) };
  }
}
