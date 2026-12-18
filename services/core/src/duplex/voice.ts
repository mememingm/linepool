import { Body, Controller, Get, Injectable, Optional, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import type { DuplexAdminVoiceClient, DuplexAdminVoiceLeaseState, DuplexAdminVoiceNumberStatus, DuplexCapabilityCode } from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import type { PoolClient } from 'pg';
import { lockOwnlineNumber, type SqlClient } from '../ownline/commerce-common.js';
import { includesCapability } from './capabilities.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { safeErrorDetails } from '../error-summary.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { PcHttpFailure, PcHttpProvider } from '../pc/http-provider.js';
import { DuplexUsimboxHostingService } from './usimbox-hosting.js';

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
  leaseSource: string;
  isTeamAssign: boolean;
  isHosted: boolean;
  active: boolean;
  sourceMissing: boolean;
  resourceStatus: string;
  pcVoiceSupported: boolean | null;
  authKind: string;
  accountStatus: string;
  teamSuspended: boolean;
  memberDisabled: boolean;
  hostingClaimId: string | null;
  hostingActive: boolean;
  hostingVoicePurchased: boolean;
  hostingVoiceStatus: string | null;
  hostingVoiceReason: string | null;
  hostingSnapshotStale: boolean;
  hostingVoiceActive: boolean;
  accessToken: string | null;
};

const MAX_SIP_REVOKE_ATTEMPTS = 12;

function isPgMissingColumn(error: unknown): boolean {
  const code = (error as { code?: string })?.code;
  return code === '42703' || code === '42P01';
}

function mapVoiceClient(mine: z.infer<typeof voiceClientItemSchema>): DuplexAdminVoiceClient {
  return {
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
  };
}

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
    @Optional() private readonly hosting?: DuplexUsimboxHostingService,
  ) {}

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  async voiceEnabled(client: SqlClient = this.db): Promise<boolean> {
    try {
      const { rows: [row] } = await client.query<{ voice_enabled: boolean }>(
        'SELECT voice_enabled FROM duplex_site_settings WHERE id=1');
      return row?.voice_enabled !== false;
    } catch (error) {
      if (isPgMissingColumn(error)) return true;
      throw error;
    }
  }

  private async leaseContext(userId: string, leaseId: string, client?: PoolClient): Promise<LeaseVoiceContext> {
    const sql: SqlClient = client ?? this.db;
    const { rows: [row] } = await sql.query<{
      id: string; user_id: string; number_id: string; phone_number: string;
      capability_tier: string; lease_source: string; is_team_assign: boolean; is_hosted: boolean;
      active: boolean; source_missing: boolean; resource_status: string; pc_voice_supported: boolean | null;
      auth_kind: string; account_status: string; team_suspended: boolean; member_disabled: boolean;
      hosting_claim_id: string | null; hosting_active: boolean; hosting_voice_purchased: boolean;
      hosting_voice_status: string | null; hosting_voice_reason: string | null;
      hosting_snapshot_stale: boolean; hosting_voice_active: boolean;
      access_token: string | null;
    }>(`SELECT l.id, l.user_id, l.number_id, n.phone_number, l.capability_tier, l.lease_source,
          (l.lease_source='TEAM_ASSIGN') AS is_team_assign,
          (l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AS is_hosted,
          (l.status='ACTIVE' AND l.expires_at>clock_timestamp()) AS active,
          n.source_missing, n.resource_status, n.pc_voice_supported,
          u.auth_kind, u.account_status,
          (l.lease_source='TEAM_ASSIGN' AND (
            (l.assigned_by_agent_id IS NOT NULL AND COALESCE(ts.enabled,true)=false)
            OR (l.official_team_id IS NOT NULL AND COALESCE(ot.status,'SUSPENDED')<>'ACTIVE')
          )) AS team_suspended,
          (l.lease_source='TEAM_ASSIGN' AND (
            (l.assigned_by_agent_id IS NOT NULL AND COALESCE(tm.member_status,'DISABLED')<>'ACTIVE')
            OR (l.official_team_id IS NOT NULL AND COALESCE(otm.member_status,'DISABLED')<>'ACTIVE')
          )) AS member_disabled,
          h.id AS hosting_claim_id,
          ((l.lease_source<>'USIMBOX_HOSTING' AND l.hosting_claim_id IS NULL) OR (
            h.id IS NOT NULL AND h.status='DELIVERED'
            AND ((l.lease_source='USIMBOX_HOSTING' AND h.user_id=l.user_id AND h.team_id IS NULL)
              OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.team_id=l.official_team_id))
            AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
          )) AS hosting_active,
          COALESCE(h.voice_purchased AND COALESCE(h.voice_paid_until, h.paid_until) > now(), false) AS hosting_voice_purchased,
          h.native_voice_status AS hosting_voice_status,
          h.native_voice_reason AS hosting_voice_reason,
          ((l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND h.id IS NOT NULL AND h.native_valid_until IS NOT NULL AND h.native_valid_until<=now()) AS hosting_snapshot_stale,
          ((l.lease_source<>'USIMBOX_HOSTING' AND l.hosting_claim_id IS NULL) OR (
            h.id IS NOT NULL AND h.status='DELIVERED'
            AND ((l.lease_source='USIMBOX_HOSTING' AND h.user_id=l.user_id AND h.team_id IS NULL)
              OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.team_id=l.official_team_id))
            AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
            AND h.voice_purchased AND COALESCE(h.voice_paid_until, h.paid_until)>now()
            AND h.native_voice_status='SUPPORTED' AND n.pc_voice_supported=true
            AND (h.native_valid_until IS NULL OR h.native_valid_until>now())
          )) AS hosting_voice_active,
          CASE WHEN a.status='ACTIVE' AND a.auth_status='ACTIVE' AND a.access_expires_at>now()+interval '30 seconds'
            THEN a.access_token ELSE NULL END AS access_token
        FROM ownline_leases l
        JOIN users u ON u.id=l.user_id
        JOIN phone_numbers n ON n.id=l.number_id
        JOIN upstream_accounts a ON a.id=n.upstream_account_id AND a.storefront_id='duplex' AND a.provider='pingcode'
        LEFT JOIN duplex_team_settings ts ON ts.agent_id=l.assigned_by_agent_id
        LEFT JOIN duplex_team_members tm ON tm.user_id=l.user_id AND tm.agent_id=l.assigned_by_agent_id
        LEFT JOIN duplex_official_teams ot ON ot.id=l.official_team_id
        LEFT JOIN duplex_official_team_members otm ON otm.user_id=l.user_id AND otm.team_id=l.official_team_id
        LEFT JOIN duplex_usimbox_hosting_claims h ON (l.lease_source='USIMBOX_HOSTING' AND h.lease_id=l.id) OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.id=l.hosting_claim_id)
        WHERE l.id=$1 AND l.user_id=$2${client ? ' FOR UPDATE OF l' : ''}`,
    [leaseId, userId]);
    if (!row) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    return {
      leaseId: row.id,
      userId: row.user_id,
      numberId: row.number_id,
      phoneNumber: row.phone_number,
      capabilityTier: row.capability_tier,
      leaseSource: row.lease_source,
      isTeamAssign: row.is_team_assign,
      isHosted: row.is_hosted,
      active: row.active,
      sourceMissing: row.source_missing,
      resourceStatus: row.resource_status,
      pcVoiceSupported: row.pc_voice_supported,
      authKind: row.auth_kind,
      accountStatus: row.account_status,
      teamSuspended: row.team_suspended,
      memberDisabled: row.member_disabled,
      hostingClaimId: row.hosting_claim_id,
      hostingActive: row.hosting_active,
      hostingVoicePurchased: row.hosting_voice_purchased,
      hostingVoiceStatus: row.hosting_voice_status,
      hostingVoiceReason: row.hosting_voice_reason,
      hostingSnapshotStale: row.hosting_snapshot_stale,
      hostingVoiceActive: row.hosting_voice_active,
      accessToken: row.access_token,
    };
  }

  private assertHostedVoiceAllowed(ctx: LeaseVoiceContext) {
    if (!ctx.hostingActive) {
      throw new ApiFailure(409, 'HOSTING_NOT_ACTIVE', 'This hosted line is expired, native plan ended, or releasing');
    }
    if (!ctx.hostingVoicePurchased) {
      throw new ApiFailure(403, 'CAPABILITY_REQUIRED', 'Hosted line does not include the SIP voice add-on');
    }
    if (ctx.pcVoiceSupported !== true) {
      throw new ApiFailure(409, 'UPSTREAM_SLOT_VOICE_UNSUPPORTED', 'This cloud hosting slot does not support SIP voice');
    }
    if (ctx.hostingSnapshotStale || ctx.hostingVoiceStatus === 'UNKNOWN') {
      throw new ApiFailure(409, 'NATIVE_CAPABILITY_UNKNOWN', 'Unable to verify native voice eligibility right now; please retry shortly');
    }
    if (ctx.hostingVoiceStatus !== 'SUPPORTED') {
      throw new ApiFailure(409, 'NATIVE_VOICE_UNSUPPORTED', 'Current USIMBox native plan does not support voice calling');
    }
    if (!ctx.hostingVoiceActive) {
      throw new ApiFailure(409, 'HOSTING_VOICE_UNAVAILABLE', 'Hosted SIP voice is currently unavailable');
    }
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
    let ctx = await this.leaseContext(userId, leaseId);
    if (ctx.isHosted && ctx.hostingClaimId && ctx.hostingVoicePurchased
      && (ctx.hostingSnapshotStale || ctx.hostingVoiceStatus === 'UNKNOWN')) {
      if (await this.hosting?.refreshClaimById(ctx.hostingClaimId)) {
        ctx = await this.leaseContext(userId, leaseId);
      }
    }
    const siteVoiceEnabled = await this.voiceEnabled();
    const voicePermitted = ctx.isHosted
      ? ctx.hostingVoiceActive
      : (ctx.isTeamAssign || includesCapability(ctx.capabilityTier, 'VOICE'));
    // Never query live carrier voice status for an expired/released lease, suspended team/member, disabled switch, missing line, or unentitled lease.
    if (!ctx.active || ctx.accountStatus !== 'ACTIVE' || ctx.teamSuspended || ctx.memberDisabled
      || !voicePermitted
      || !siteVoiceEnabled || ctx.sourceMissing || ctx.resourceStatus !== 'ONLINE') {
      return {
        leaseId: ctx.leaseId,
        active: false,
        phoneNumber: ctx.phoneNumber,
        voiceNumberId: 0,
        status: !siteVoiceEnabled ? 'disabled' : (ctx.sourceMissing || ctx.resourceStatus !== 'ONLINE') ? 'upstream_unavailable' : 'inactive',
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
      void this.db.query('UPDATE phone_numbers SET pc_voice_supported=$2 WHERE id=$1 AND pc_voice_supported IS DISTINCT FROM $2', [ctx.numberId, num.voiceEnabled]).catch(() => undefined);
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
    const pre = await this.leaseContext(userId, leaseId);
    if (pre.isHosted && pre.hostingClaimId && pre.hostingVoicePurchased
      && (pre.hostingSnapshotStale || pre.hostingVoiceStatus === 'UNKNOWN')) {
      await this.hosting?.refreshClaimById(pre.hostingClaimId);
    }
    const { numberId } = pre;
    return this.db.transaction(async client => {
      await lockOwnlineNumber(client, numberId);
      const ctx = await this.leaseContext(userId, leaseId, client);
      if (ctx.authKind !== 'LOCAL') throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active local account is required');
      if (ctx.accountStatus !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', 'Account is not active');
      if (ctx.teamSuspended) throw new ApiFailure(403, 'TEAM_SUSPENDED', 'Your team workspace is currently suspended');
      if (ctx.memberDisabled) throw new ApiFailure(403, 'MEMBER_DISABLED', 'Your team member access is not active');
      if (!ctx.active) throw new ApiFailure(409, 'LEASE_NOT_ACTIVE', 'This number is not in a paid period');
      if (ctx.sourceMissing || ctx.resourceStatus !== 'ONLINE') {
        throw new ApiFailure(409, 'NUMBER_UPSTREAM_UNAVAILABLE', 'This number is currently offline or unavailable on the carrier');
      }
      if (ctx.isHosted) {
        this.assertHostedVoiceAllowed(ctx);
      } else if (!ctx.isTeamAssign && !includesCapability(ctx.capabilityTier, 'VOICE')) {
        throw new ApiFailure(403, 'CAPABILITY_REQUIRED', 'This number\'s plan does not include voice calling');
      }
      if (!await this.voiceEnabled(client)) {
        throw new ApiFailure(503, 'VOICE_DISABLED', 'Voice calling is temporarily unavailable');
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
        // Clear any prior revocation timestamp so future suspension, downgrade, or expiry triggers a fresh sweep.
        await client.query('UPDATE ownline_leases SET sip_revoked_at=NULL WHERE id=$1 AND sip_revoked_at IS NOT NULL', [ctx.leaseId]);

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
    const pre = await this.leaseContext(userId, leaseId);
    if (action === 'resume' && pre.isHosted && pre.hostingClaimId && pre.hostingVoicePurchased
      && (pre.hostingSnapshotStale || pre.hostingVoiceStatus === 'UNKNOWN')) {
      await this.hosting?.refreshClaimById(pre.hostingClaimId);
    }
    const { numberId } = pre;
    return this.db.transaction(async client => {
      await lockOwnlineNumber(client, numberId);
      const ctx = await this.leaseContext(userId, leaseId, client);
      if (ctx.authKind !== 'LOCAL') throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active local account is required');
      if (action === 'resume' && ctx.accountStatus !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', 'Account is not active');
      if (action === 'resume' && ctx.teamSuspended) throw new ApiFailure(403, 'TEAM_SUSPENDED', 'Your team workspace is currently suspended');
      if (action === 'resume' && ctx.memberDisabled) throw new ApiFailure(403, 'MEMBER_DISABLED', 'Your team member access is not active');
      if (action === 'resume' && !ctx.active) throw new ApiFailure(409, 'LEASE_NOT_ACTIVE', 'This number is not in a paid period');
      if (action === 'resume' && (ctx.sourceMissing || ctx.resourceStatus !== 'ONLINE')) {
        throw new ApiFailure(409, 'NUMBER_UPSTREAM_UNAVAILABLE', 'This number is currently offline or unavailable on the carrier');
      }
      if (action === 'resume') {
        if (ctx.isHosted) {
          this.assertHostedVoiceAllowed(ctx);
        } else if (!ctx.isTeamAssign && !includesCapability(ctx.capabilityTier, 'VOICE')) {
          throw new ApiFailure(403, 'CAPABILITY_REQUIRED', 'This number\'s plan does not include voice calling');
        }
      }
      if (action === 'resume' && !await this.voiceEnabled(client)) {
        throw new ApiFailure(503, 'VOICE_DISABLED', 'Voice calling is temporarily unavailable');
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
      `SELECT id FROM ownline_leases
        WHERE number_id=$1 AND status='RELEASED'
          AND (sip_revoked_at IS NULL OR sip_revoked_at<LEAST(expires_at,COALESCE(released_at,expires_at)))`, [numberId]);
    if (!rows.length) return;
    try {
      await this.revokeNumberClients(client, numberId, rows.map(row => row.id));
      await client.query(`UPDATE ownline_leases SET sip_revoked_at=clock_timestamp()
        WHERE id=ANY($1::uuid[])`, [rows.map(r => r.id)]);
    } catch (error) {
      console.warn('Duplex SIP relist verification failed', { numberId, ...safeErrorDetails(error) });
      throw new ApiFailure(503, 'SIP_REVOCATION_PENDING', 'Carrier SIP revocation could not be verified');
    }
  }

  /** Best-effort immediate SIP revocation used by Admin terminate-refund / swap / user-disable. Returns true when revoked. */
  async tryRevokeLeaseNow(client: PoolClient, numberId: string, leaseId: string, outcome = 'REVOKED'): Promise<boolean> {
    if (this.environment.siteId !== 'duplex') return false;
    try {
      await this.revokeNumberClients(client, numberId, [leaseId]);
      await this.markSipRevoked(client, leaseId, outcome);
      return true;
    } catch (error) {
      const notFound = error instanceof PcHttpFailure && error.status === 404;
      if (notFound) {
        const { rows: [num] } = await client.query<{ source_missing: boolean }>(
          'SELECT source_missing FROM phone_numbers WHERE id=$1', [numberId]);
        if (num?.source_missing) {
          await this.markSipRevoked(client, leaseId, 'SOURCE_MISSING_SKIPPED');
          return true;
        }
      }
      await client.query('UPDATE ownline_leases SET sip_revoked_at=NULL,sip_revoke_retry_at=now() WHERE id=$1', [leaseId]);
      console.warn('Duplex immediate SIP revocation deferred to sweep', { leaseId, numberId, ...safeErrorDetails(error) });
      return false;
    }
  }

  private async markSipRevoked(client: SqlClient, leaseId: string, outcome: string) {
    await client.query('SAVEPOINT duplex_sip_mark');
    try {
      await client.query(
        'UPDATE ownline_leases SET sip_revoked_at=clock_timestamp(),sip_revoke_outcome=$2 WHERE id=$1',
        [leaseId, outcome]);
      await client.query('RELEASE SAVEPOINT duplex_sip_mark');
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT duplex_sip_mark');
      await client.query('RELEASE SAVEPOINT duplex_sip_mark');
      if (!isPgMissingColumn(error)) throw error;
      await client.query('UPDATE ownline_leases SET sip_revoked_at=clock_timestamp() WHERE id=$1', [leaseId]);
    }
  }

  async sweepExpiredLeaseClients() {
    if (this.environment.siteId !== 'duplex') return;
    const { rows } = await this.db.query<{ id: string; number_id: string; source_missing: boolean }>(`SELECT l.id,l.number_id,n.source_missing
      FROM ownline_leases l
      JOIN users u ON u.id=l.user_id
      JOIN phone_numbers n ON n.id=l.number_id
      JOIN upstream_accounts a ON a.id=n.upstream_account_id AND a.storefront_id='duplex' AND a.provider='pingcode'
      WHERE (
          (l.status='RELEASED' AND (l.sip_revoked_at IS NULL OR l.sip_revoked_at<LEAST(l.expires_at,COALESCE(l.released_at,l.expires_at))))
          OR (l.status='HELD' AND l.expires_at<=now() AND (l.sip_revoked_at IS NULL OR l.sip_revoked_at<l.expires_at))
          OR (u.account_status<>'ACTIVE' AND l.sip_revoked_at IS NULL)
          OR (l.capability_tier<>'VOICE' AND l.sip_revoked_at IS NULL
              AND EXISTS(SELECT 1 FROM duplex_order_capabilities c WHERE c.lease_id=l.id AND c.code='VOICE'))
          OR (l.lease_source='TEAM_ASSIGN' AND l.sip_revoked_at IS NULL AND (
              (l.assigned_by_agent_id IS NOT NULL AND (
                (l.capability_tier<>'VOICE'
                  AND EXISTS(SELECT 1 FROM duplex_number_entitlement_orders eo WHERE eo.agent_id=l.assigned_by_agent_id AND eo.capability_tier='VOICE' AND eo.number_ids ? l.number_id::text))
                OR (l.capability_tier='VOICE' AND (
                  EXISTS(SELECT 1 FROM duplex_team_settings ts WHERE ts.agent_id=l.assigned_by_agent_id AND NOT ts.enabled)
                  OR EXISTS(SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=l.user_id AND tm.member_status<>'ACTIVE')
                ))
              ))
              OR (l.official_team_id IS NOT NULL AND (
                EXISTS(SELECT 1 FROM duplex_official_teams ot WHERE ot.id=l.official_team_id AND ot.status<>'ACTIVE')
                OR EXISTS(SELECT 1 FROM duplex_official_team_members otm WHERE otm.user_id=l.user_id AND otm.team_id=l.official_team_id AND otm.member_status<>'ACTIVE')
              ))
          ))
          OR ((l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND l.sip_revoked_at IS NULL AND EXISTS (
              SELECT 1 FROM duplex_usimbox_hosting_claims h
              WHERE ((l.lease_source='USIMBOX_HOSTING' AND h.lease_id=l.id) OR (l.hosting_claim_id IS NOT NULL AND h.id=l.hosting_claim_id)) AND (
                NOT (h.voice_purchased AND COALESCE(h.voice_paid_until, h.paid_until)>now())
                OR h.status<>'DELIVERED'
                OR h.native_line_status<>'active'
                OR h.native_expires_at<=now()
                OR h.paid_until<=now()
                OR h.native_voice_status<>'SUPPORTED'
                OR COALESCE(n.pc_voice_supported,false)=false
              )
          ))
        )
        AND l.sip_revoke_retry_at<=now()
      ORDER BY (u.account_status<>'ACTIVE') DESC,(l.status='HELD') DESC,l.sip_revoke_retry_at,l.expires_at,l.id LIMIT 20`);
    for (const lease of rows) {
      try {
        await this.db.transaction(async client => {
          await lockOwnlineNumber(client, lease.number_id);
          const due = await client.query(`SELECT 1 FROM ownline_leases l
            JOIN users u ON u.id=l.user_id
            JOIN phone_numbers n ON n.id=l.number_id
            WHERE l.id=$1 AND (
              (l.status='RELEASED' AND (l.sip_revoked_at IS NULL OR l.sip_revoked_at<LEAST(l.expires_at,COALESCE(l.released_at,l.expires_at))))
              OR (l.status='HELD' AND l.expires_at<=now() AND (l.sip_revoked_at IS NULL OR l.sip_revoked_at<l.expires_at))
              OR (u.account_status<>'ACTIVE' AND l.sip_revoked_at IS NULL)
              OR (l.capability_tier<>'VOICE' AND l.sip_revoked_at IS NULL
                  AND EXISTS(SELECT 1 FROM duplex_order_capabilities c WHERE c.lease_id=l.id AND c.code='VOICE'))
              OR (l.lease_source='TEAM_ASSIGN' AND l.sip_revoked_at IS NULL AND (
                  (l.assigned_by_agent_id IS NOT NULL AND (
                    (l.capability_tier<>'VOICE'
                      AND EXISTS(SELECT 1 FROM duplex_number_entitlement_orders eo WHERE eo.agent_id=l.assigned_by_agent_id AND eo.capability_tier='VOICE' AND eo.number_ids ? l.number_id::text))
                    OR (l.capability_tier='VOICE' AND (
                      EXISTS(SELECT 1 FROM duplex_team_settings ts WHERE ts.agent_id=l.assigned_by_agent_id AND NOT ts.enabled)
                      OR EXISTS(SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=l.user_id AND tm.member_status<>'ACTIVE')
                    ))
                  ))
                  OR (l.official_team_id IS NOT NULL AND (
                    EXISTS(SELECT 1 FROM duplex_official_teams ot WHERE ot.id=l.official_team_id AND ot.status<>'ACTIVE')
                    OR EXISTS(SELECT 1 FROM duplex_official_team_members otm WHERE otm.user_id=l.user_id AND otm.team_id=l.official_team_id AND otm.member_status<>'ACTIVE')
                  ))
              ))
              OR ((l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND l.sip_revoked_at IS NULL AND EXISTS (
                  SELECT 1 FROM duplex_usimbox_hosting_claims h
                  WHERE ((l.lease_source='USIMBOX_HOSTING' AND h.lease_id=l.id) OR (l.hosting_claim_id IS NOT NULL AND h.id=l.hosting_claim_id)) AND (
                    NOT (h.voice_purchased AND COALESCE(h.voice_paid_until, h.paid_until)>now())
                    OR h.status<>'DELIVERED'
                    OR h.native_line_status<>'active'
                    OR h.native_expires_at<=now()
                    OR h.paid_until<=now()
                    OR h.native_voice_status<>'SUPPORTED'
                    OR COALESCE(n.pc_voice_supported,false)=false
                  )
              ))
            )
            AND l.sip_revoke_retry_at<=now() FOR UPDATE OF l`, [lease.id]);
          if (!due.rowCount) return;
          await this.revokeNumberClients(client, lease.number_id, [lease.id]);
          await this.markSipRevoked(client, lease.id, 'REVOKED');
        });
      } catch (error) {
        const isNotFound = error instanceof PcHttpFailure && error.status === 404;
        let attempts = 0;
        try {
          const { rows: [updated] } = await this.db.query<{ sip_revoke_attempts: number }>(
            `UPDATE ownline_leases SET sip_revoke_attempts=sip_revoke_attempts+1, sip_revoke_retry_at=now()+interval '5 minutes'
              WHERE id=$1 RETURNING sip_revoke_attempts`, [lease.id]);
          attempts = updated?.sip_revoke_attempts ?? 0;
        } catch (colErr) {
          if (!isPgMissingColumn(colErr)) throw colErr;
          await this.db.query(`UPDATE ownline_leases SET sip_revoke_retry_at=now()+interval '5 minutes' WHERE id=$1`, [lease.id]);
        }
        // Stop infinite 5-minute 404 retry loops when the number disappeared upstream or carrier repeatedly returns 404.
        if (isNotFound && (lease.source_missing || attempts >= MAX_SIP_REVOKE_ATTEMPTS)) {
          const outcome = lease.source_missing ? 'SOURCE_MISSING_SKIPPED' : 'NOT_FOUND_SKIPPED';
          try {
            await this.db.query(
              `UPDATE ownline_leases SET sip_revoked_at=clock_timestamp(),sip_revoke_outcome=$2 WHERE id=$1`,
              [lease.id, outcome]);
          } catch (colErr) {
            if (!isPgMissingColumn(colErr)) throw colErr;
            await this.db.query('UPDATE ownline_leases SET sip_revoked_at=clock_timestamp() WHERE id=$1', [lease.id]);
          }
          console.warn('Duplex SIP revocation permanently settled after carrier 404', { leaseId: lease.id, outcome, attempts });
        } else {
          console.warn('Duplex SIP revocation will retry', { leaseId: lease.id, attempts, ...safeErrorDetails(error) });
        }
      }
    }
  }

  async adminNumberStatus(numberId: string): Promise<DuplexAdminVoiceNumberStatus> {
    this.requireSite();
    const { rows: [num] } = await this.db.query<{
      id: string; phone_number: string; source_missing: boolean; resource_status: string; access_token: string | null;
    }>(`SELECT n.id, n.phone_number, n.source_missing, n.resource_status,
          CASE WHEN a.status='ACTIVE' AND a.auth_status='ACTIVE' AND a.access_expires_at>now()+interval '30 seconds'
            THEN NULLIF(a.access_token,'') ELSE NULL END AS access_token
        FROM phone_numbers n
        JOIN upstream_accounts a ON a.id=n.upstream_account_id AND a.storefront_id='duplex'
        WHERE n.id=$1`, [numberId]);
    if (!num) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'Number not found');
    const leases = await this.loadAdminVoiceLeases('l.number_id=$1', [numberId]);
    let liveClients: DuplexAdminVoiceClient[] = [];
    let carrierError: string | null = null;
    if (num.access_token && !num.source_missing) {
      try {
        const remoteNum = voiceNumberStatusSchema.parse(await this.pc.voiceNumberByPhone(num.access_token, num.phone_number));
        await this.db.query('UPDATE phone_numbers SET pc_voice_supported=$2 WHERE id=$1 AND pc_voice_supported IS DISTINCT FROM $2', [num.id, remoteNum.voiceEnabled]);
        const list = voiceClientsListSchema.parse(await this.pc.voiceClients(num.access_token, String(remoteNum.id)));
        liveClients = list.items.map(mapVoiceClient);
      } catch (error) {
        carrierError = error instanceof PcHttpFailure ? error.reason : 'PC_VOICE_UNAVAILABLE';
      }
    } else if (num.source_missing) {
      carrierError = 'SOURCE_MISSING';
    } else {
      carrierError = 'PC_CONNECTION_UNAVAILABLE';
    }
    const clientById = new Map(liveClients.map(c => [c.clientId, c]));
    return {
      numberId: num.id,
      phoneNumber: num.phone_number,
      sourceMissing: num.source_missing,
      resourceStatus: num.resource_status,
      voiceEnabled: await this.voiceEnabled(),
      leases: leases.map(l => ({ ...l, liveClient: clientById.get(l.clientId) ?? null })),
      liveClients,
      carrierError,
    };
  }

  async adminUserStatus(userId: string): Promise<{ userId: string; voiceEnabled: boolean; leases: DuplexAdminVoiceLeaseState[] }> {
    this.requireSite();
    const leases = await this.loadAdminVoiceLeases('l.user_id=$1', [userId]);
    return { userId, voiceEnabled: await this.voiceEnabled(), leases };
  }

  private async loadAdminVoiceLeases(whereSql: string, params: unknown[]): Promise<DuplexAdminVoiceLeaseState[]> {
    type Row = {
      lease_id: string; user_id: string; public_no: string | number; email: string; account_status: string;
      number_id: string; phone_number: string; status: 'ACTIVE' | 'HELD' | 'RELEASED';
      capability_tier: DuplexCapabilityCode; expires_at: Date; hold_until: Date;
      sip_revoked_at: Date | null; sip_revoke_retry_at: Date | null;
      sip_revoke_attempts?: number; sip_revoke_outcome?: string | null;
      revocable: boolean;
    };
    let rows: Row[];
    try {
      const res = await this.db.query<Row>(`SELECT l.id AS lease_id, l.user_id, u.public_no, u.email, u.account_status,
          l.number_id, n.phone_number, l.status, l.capability_tier, l.expires_at, l.hold_until,
          l.sip_revoked_at, l.sip_revoke_retry_at, l.sip_revoke_attempts, l.sip_revoke_outcome,
          NOT (
            l.status='ACTIVE'
            AND l.expires_at>now()
            AND u.account_status='ACTIVE'
            AND (
              (l.lease_source<>'USIMBOX_HOSTING' AND l.hosting_claim_id IS NULL AND l.capability_tier='VOICE')
              OR ((l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND EXISTS (
                SELECT 1 FROM duplex_usimbox_hosting_claims h
                WHERE ((l.lease_source='USIMBOX_HOSTING' AND h.lease_id=l.id AND h.user_id=l.user_id AND h.team_id IS NULL)
                    OR (l.hosting_claim_id IS NOT NULL AND h.id=l.hosting_claim_id AND h.team_id=l.official_team_id))
                  AND h.status='DELIVERED'
                  AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
                  AND h.voice_purchased AND COALESCE(h.voice_paid_until, h.paid_until)>now()
                  AND h.native_voice_status='SUPPORTED' AND COALESCE(n.pc_voice_supported,false)=true
              ))
            )
            AND NOT (l.lease_source='TEAM_ASSIGN' AND (
              (l.assigned_by_agent_id IS NOT NULL AND (COALESCE(ts.enabled,true)=false OR COALESCE(tm.member_status,'DISABLED')<>'ACTIVE'))
              OR (l.official_team_id IS NOT NULL AND (COALESCE(ot.status,'SUSPENDED')<>'ACTIVE' OR COALESCE(otm.member_status,'DISABLED')<>'ACTIVE'))
            ))
          ) AS revocable
        FROM ownline_leases l
        JOIN users u ON u.id=l.user_id
        JOIN phone_numbers n ON n.id=l.number_id
        LEFT JOIN duplex_team_settings ts ON ts.agent_id=l.assigned_by_agent_id
        LEFT JOIN duplex_team_members tm ON tm.user_id=l.user_id AND tm.agent_id=l.assigned_by_agent_id
        LEFT JOIN duplex_official_teams ot ON ot.id=l.official_team_id
        LEFT JOIN duplex_official_team_members otm ON otm.user_id=l.user_id AND otm.team_id=l.official_team_id
        WHERE ${whereSql}
        ORDER BY (l.status IN ('ACTIVE','HELD')) DESC, l.created_at DESC LIMIT 30`, params);
      rows = res.rows;
    } catch (error) {
      if (!isPgMissingColumn(error)) throw error;
      const res = await this.db.query<Row>(`SELECT l.id AS lease_id, l.user_id, u.public_no, u.email, u.account_status,
          l.number_id, n.phone_number, l.status, l.capability_tier, l.expires_at, l.hold_until,
          l.sip_revoked_at, l.sip_revoke_retry_at,
          NOT (l.status='ACTIVE' AND l.expires_at>now() AND u.account_status='ACTIVE' AND l.capability_tier='VOICE') AS revocable
        FROM ownline_leases l
        JOIN users u ON u.id=l.user_id
        JOIN phone_numbers n ON n.id=l.number_id
        WHERE ${whereSql}
        ORDER BY (l.status IN ('ACTIVE','HELD')) DESC, l.created_at DESC LIMIT 30`, params);
      rows = res.rows;
    }
    return rows.map(r => ({
      leaseId: r.lease_id,
      userId: r.user_id,
      userPublicNo: `U${r.public_no}`,
      userEmail: r.email,
      userStatus: r.account_status,
      numberId: r.number_id,
      phoneNumber: r.phone_number,
      leaseStatus: r.status,
      capabilityTier: r.capability_tier,
      expiresAt: r.expires_at.toISOString(),
      holdUntil: r.hold_until.toISOString(),
      sipRevokedAt: r.sip_revoked_at?.toISOString() ?? null,
      sipRevokeRetryAt: r.sip_revoke_retry_at?.toISOString() ?? null,
      sipRevokeAttempts: r.sip_revoke_attempts ?? 0,
      sipRevokeOutcome: r.sip_revoke_outcome ?? null,
      clientId: leaseVoiceClientId(r.lease_id),
      revocable: Boolean(r.revocable),
    }));
  }

  async adminNumberAction(
    adminId: string,
    numberId: string,
    action: 'force-revoke' | 'suspend' | 'resume',
    input: { reason: string; leaseId?: string },
  ) {
    this.requireSite();
    return this.db.transaction(async client => {
      await lockOwnlineNumber(client, numberId);
      const { rows: [num] } = await client.query<{
        id: string; phone_number: string; source_missing: boolean; access_token: string | null;
      }>(`SELECT n.id, n.phone_number, n.source_missing,
            CASE WHEN a.status='ACTIVE' AND a.auth_status='ACTIVE' AND a.access_expires_at>now()+interval '30 seconds'
              THEN NULLIF(a.access_token,'') ELSE NULL END AS access_token
          FROM phone_numbers n
          JOIN upstream_accounts a ON a.id=n.upstream_account_id AND a.storefront_id='duplex'
          WHERE n.id=$1 FOR UPDATE OF n`, [numberId]);
      if (!num) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'Number not found');

      if (action === 'force-revoke') {
        let targets: Array<{ id: string }>;
        if (input.leaseId) {
          const { rows: [targeted] } = await client.query<{
            id: string; status: string; expires_at: Date; capability_tier: string; lease_source: string;
            is_hosted: boolean; account_status: string; team_suspended: boolean; member_disabled: boolean; hosting_voice_live: boolean;
          }>(`SELECT l.id, l.status, l.expires_at, l.capability_tier, l.lease_source,
                (l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AS is_hosted,
                u.account_status,
                (l.lease_source='TEAM_ASSIGN' AND (
                  (l.assigned_by_agent_id IS NOT NULL AND COALESCE(ts.enabled,true)=false)
                  OR (l.official_team_id IS NOT NULL AND COALESCE(ot.status,'SUSPENDED')<>'ACTIVE')
                )) AS team_suspended,
                (l.lease_source='TEAM_ASSIGN' AND (
                  (l.assigned_by_agent_id IS NOT NULL AND COALESCE(tm.member_status,'DISABLED')<>'ACTIVE')
                  OR (l.official_team_id IS NOT NULL AND COALESCE(otm.member_status,'DISABLED')<>'ACTIVE')
                )) AS member_disabled,
                ((l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND EXISTS (
                  SELECT 1 FROM duplex_usimbox_hosting_claims h
                  WHERE ((l.lease_source='USIMBOX_HOSTING' AND h.lease_id=l.id AND h.user_id=l.user_id AND h.team_id IS NULL)
                      OR (l.hosting_claim_id IS NOT NULL AND h.id=l.hosting_claim_id AND h.team_id=l.official_team_id))
                    AND h.status='DELIVERED'
                    AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
                    AND h.voice_purchased AND COALESCE(h.voice_paid_until, h.paid_until)>now()
                    AND h.native_voice_status='SUPPORTED' AND COALESCE(n.pc_voice_supported,false)=true
                )) AS hosting_voice_live
              FROM ownline_leases l
              JOIN users u ON u.id=l.user_id
              JOIN phone_numbers n ON n.id=l.number_id
              LEFT JOIN duplex_team_settings ts ON ts.agent_id=l.assigned_by_agent_id
              LEFT JOIN duplex_team_members tm ON tm.user_id=l.user_id AND tm.agent_id=l.assigned_by_agent_id
              LEFT JOIN duplex_official_teams ot ON ot.id=l.official_team_id
              LEFT JOIN duplex_official_team_members otm ON otm.user_id=l.user_id AND otm.team_id=l.official_team_id
              WHERE l.id=$1 AND l.number_id=$2 FOR UPDATE OF l`, [input.leaseId, numberId]);
          if (!targeted) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found for this number');
          const isLiveHealthyVoice = targeted.status === 'ACTIVE'
            && targeted.expires_at.getTime() > Date.now()
            && targeted.account_status === 'ACTIVE'
            && !targeted.team_suspended
            && !targeted.member_disabled
            && (targeted.is_hosted
              ? targeted.hosting_voice_live
              : targeted.capability_tier === 'VOICE');
          if (isLiveHealthyVoice) {
            throw new ApiFailure(409, 'ACTIVE_LEASE_PROTECTED', 'Cannot force-revoke an active buyer\'s live VOICE lease; suspend SIP or terminate the lease first');
          }
          targets = [{ id: targeted.id }];
        } else {
          const { rows } = await client.query<{ id: string }>(
            `SELECT l.id FROM ownline_leases l
              JOIN users u ON u.id=l.user_id
              JOIN phone_numbers n ON n.id=l.number_id
              LEFT JOIN duplex_team_settings ts ON ts.agent_id=l.assigned_by_agent_id
              LEFT JOIN duplex_team_members tm ON tm.user_id=l.user_id AND tm.agent_id=l.assigned_by_agent_id
              LEFT JOIN duplex_official_teams ot ON ot.id=l.official_team_id
              LEFT JOIN duplex_official_team_members otm ON otm.user_id=l.user_id AND otm.team_id=l.official_team_id
              WHERE l.number_id=$1 AND (
                l.status<>'ACTIVE'
                OR l.expires_at<=now()
                OR u.account_status<>'ACTIVE'
                OR (l.lease_source<>'USIMBOX_HOSTING' AND l.hosting_claim_id IS NULL AND l.capability_tier<>'VOICE')
                OR ((l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND NOT EXISTS (
                  SELECT 1 FROM duplex_usimbox_hosting_claims h
                  WHERE ((l.lease_source='USIMBOX_HOSTING' AND h.lease_id=l.id AND h.user_id=l.user_id AND h.team_id IS NULL)
                      OR (l.hosting_claim_id IS NOT NULL AND h.id=l.hosting_claim_id AND h.team_id=l.official_team_id))
                    AND h.status='DELIVERED'
                    AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
                    AND h.voice_purchased AND COALESCE(h.voice_paid_until, h.paid_until)>now()
                    AND h.native_voice_status='SUPPORTED' AND COALESCE(n.pc_voice_supported,false)=true
                ))
                OR (l.lease_source='TEAM_ASSIGN' AND (
                  (l.assigned_by_agent_id IS NOT NULL AND (COALESCE(ts.enabled,true)=false OR COALESCE(tm.member_status,'DISABLED')<>'ACTIVE'))
                  OR (l.official_team_id IS NOT NULL AND (COALESCE(ot.status,'SUSPENDED')<>'ACTIVE' OR COALESCE(otm.member_status,'DISABLED')<>'ACTIVE'))
                ))
              )
              ORDER BY l.created_at DESC LIMIT 20 FOR UPDATE OF l`, [numberId]);
          targets = rows;
        }
        if (!targets.length) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'No revocable leases found for this number');
        let carrierRevoked = false;
        let carrierNotFound = false;
        let carrierError: string | null = null;
        if (num.access_token) {
          try {
            await this.revokeNumberClients(client, numberId, targets.map(t => t.id));
            carrierRevoked = true;
          } catch (error) {
            carrierNotFound = error instanceof PcHttpFailure && error.status === 404;
            carrierError = error instanceof PcHttpFailure ? error.reason : error instanceof ApiFailure ? 'PC_VOICE_UNAVAILABLE' : 'CARRIER_REVOKE_FAILED';
          }
        } else {
          carrierError = 'PC_CONNECTION_UNAVAILABLE';
        }
        // Never stamp sip_revoked_at on transient carrier failures for a live number (would bypass verifyRelist & sweep).
        if (!carrierRevoked && !num.source_missing && !carrierNotFound) {
          throw new ApiFailure(503, 'SIP_REVOCATION_PENDING', `Carrier SIP revocation failed (${carrierError ?? 'UNKNOWN'}); retry once connection is healthy`);
        }
        const outcome = carrierRevoked ? 'ADMIN_REVOKED' : num.source_missing ? 'SOURCE_MISSING_SKIPPED' : 'NOT_FOUND_SKIPPED';
        for (const t of targets) {
          await this.markSipRevoked(client, t.id, outcome);
        }
        await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
          VALUES($1,'DUPLEX_VOICE_FORCE_REVOKE',$2,$3,$4::jsonb,$5::jsonb)`, [
          adminId, numberId, input.reason,
          JSON.stringify({ phoneNumber: num.phone_number, leaseIds: targets.map(t => t.id) }),
          JSON.stringify({ outcome, carrierRevoked, carrierError }),
        ]);
        return { numberId, action, leaseIds: targets.map(t => t.id), carrierRevoked, carrierError, outcome };
      }

      // suspend / resume targets the active (or specified) lease's SIP client on PinClode.
      const { rows: [target] } = input.leaseId
        ? await client.query<{ id: string }>('SELECT id FROM ownline_leases WHERE id=$1 AND number_id=$2 FOR UPDATE', [input.leaseId, numberId])
        : await client.query<{ id: string }>(`SELECT id FROM ownline_leases WHERE number_id=$1 AND status IN ('ACTIVE','HELD')
            ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [numberId]);
      if (!target) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'No active lease found for this number');
      if (!num.access_token) throw new ApiFailure(503, 'PC_CONNECTION_UNAVAILABLE', 'Carrier connection temporarily unavailable');
      const clientId = leaseVoiceClientId(target.id);
      let result: unknown;
      try {
        const remoteNum = voiceNumberStatusSchema.parse(await this.pc.voiceNumberByPhone(num.access_token, num.phone_number));
        result = await this.pc.voiceClientAction(num.access_token, String(remoteNum.id), clientId, action);
      } catch (error) {
        mapPcFailure(error);
      }
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)`, [
        adminId, action === 'suspend' ? 'DUPLEX_VOICE_SUSPEND' : 'DUPLEX_VOICE_RESUME',
        numberId, input.reason,
        JSON.stringify({ phoneNumber: num.phone_number, leaseId: target.id, clientId }),
        JSON.stringify({ action, result }),
      ]);
      return { numberId, leaseId: target.id, clientId, action, result };
    });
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
