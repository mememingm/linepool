import {
  Body, Controller, Get, Injectable, Optional, Param, Patch, Post, Query, Req, UseGuards,
  type OnModuleDestroy, type OnModuleInit,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { hash } from 'bcryptjs';
import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AdminGuard } from '../administration.js';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { lockOwnlineNumber } from '../ownline/commerce-common.js';
import { DuplexAiGovernanceService, purgeLeaseAiContextTx, purgeUserAiContextTx, type OfficialTeamAiPolicy } from './ai-governance.js';
import { isSensitiveAuthMessage } from './copilot/filter.js';
import {
  DuplexUsimboxHostingService,
  type HostingClaimRow,
} from './usimbox-hosting.js';
import { DuplexVoiceService } from './voice.js';

const uuidSchema = z.string().uuid();
const uuidPipe = new SchemaPipe(uuidSchema);
const DAY_MS = 86_400_000;
const US_E164 = /^\+1[2-9]\d{2}[2-9]\d{6}$/;

const loginIdSchema = z.string().trim().toLowerCase().refine(
  v => /^[a-z0-9][a-z0-9._+-]{1,62}[a-z0-9]$/.test(v) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
  'Use a valid username (3-64 chars) or email',
);

const createTeamSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
});

const updateTeamSchema = z.strictObject({
  name: z.string().trim().min(1).max(60).optional(),
  aiPolicy: z.enum(['DISABLED', 'COPILOT_ONLY', 'COPILOT_AND_AUTOPILOT']).optional(),
  aiDailyBudget: z.number().int().min(10).max(100_000).optional(),
}).refine(v => v.name !== undefined || v.aiPolicy !== undefined || v.aiDailyBudget !== undefined, {
  message: 'At least one team field must be provided',
});

const freezeTeamSchema = z.strictObject({
  reason: z.string().trim().min(3).max(200).optional(),
});

const createMemberSchema = z.strictObject({
  loginId: loginIdSchema,
  displayName: z.string().trim().min(1).max(60),
  password: z.string().min(8).max(72),
  label: z.string().trim().max(60).optional(),
});

const batchCreateMembersSchema = z.strictObject({
  items: z.array(z.strictObject({
    loginId: loginIdSchema,
    displayName: z.string().trim().min(1).max(60),
    password: z.string().min(8).max(72).optional(),
    label: z.string().trim().max(60).optional(),
  })).min(1).max(50),
});

const updateMemberSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(60).optional(),
  password: z.string().min(8).max(72).optional(),
  label: z.string().trim().max(60).nullable().optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  revokeNumbers: z.boolean().optional(),
});

const assignNumbersSchema = z.strictObject({
  memberUserId: uuidSchema,
  claimIds: z.array(uuidSchema).min(1).max(50),
});

const revokeNumbersSchema = z.strictObject({
  claimIds: z.array(uuidSchema).min(1).max(50),
  reason: z.string().trim().max(200).optional(),
});

const handoverOptionSchema = z.strictObject({
  enabled: z.boolean(),
  scopeFrom: z.string().datetime().optional(),
  scopeTo: z.string().datetime().optional(),
  expiresInDays: z.number().int().min(1).max(90).optional(),
  allowedPeers: z.array(z.string().trim().regex(US_E164)).max(50).optional(),
  reason: z.string().trim().min(3).max(200).optional(),
});

const reassignNumberSchema = z.strictObject({
  claimId: uuidSchema,
  toMemberUserId: uuidSchema,
  reason: z.string().trim().max(200).optional(),
  handover: handoverOptionSchema.optional(),
});

const createHandoverSchema = z.strictObject({
  claimId: uuidSchema,
  sourceLeaseId: uuidSchema,
  targetLeaseId: uuidSchema,
  scopeFrom: z.string().datetime(),
  scopeTo: z.string().datetime(),
  expiresInDays: z.number().int().min(1).max(90).default(14),
  allowedPeers: z.array(z.string().trim().regex(US_E164)).max(50).optional(),
  reason: z.string().trim().min(3).max(200),
});

const revokeHandoverSchema = z.strictObject({
  reason: z.string().trim().min(3).max(200).optional(),
});

const batchTokenSchema = z.strictObject({
  batchToken: z.string().regex(/^[a-f0-9]{64}$/),
});

const batchPreviewSchema = batchTokenSchema.extend({
  emailCode: z.string().regex(/^\d{6}$/).optional(),
});

const batchConfirmSchema = batchTokenSchema.extend({
  verificationId: uuidSchema,
  unitPricePoints: z.number().int().positive(),
  expectedEligibleCount: z.number().int().min(1).max(50),
  acknowledgedHostingTerms: z.literal(true),
  acknowledgedPartialSuccess: z.literal(true),
});

const adminUpdateOfficialTeamSchema = z.strictObject({
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  name: z.string().trim().min(1).max(60).optional(),
  maxMembers: z.number().int().min(1).max(1000).optional(),
  maxNumbers: z.number().int().min(1).max(50000).optional(),
  reason: z.string().trim().min(3).max(200),
});

const handoverMessagesQuerySchema = z.strictObject({
  peer: z.string().trim().regex(US_E164).optional(),
});

type OfficialTeamRow = {
  id: string;
  owner_user_id: string;
  name: string;
  status: 'ACTIVE' | 'SUSPENDED';
  max_members: number;
  max_numbers: number;
  ai_policy?: OfficialTeamAiPolicy;
  ai_daily_budget?: number;
  created_at: Date;
  updated_at: Date;
};

type ReassignmentRow = {
  id: string;
  team_id: string;
  claim_id: string;
  number_id: string;
  from_lease_id: string;
  from_user_id: string;
  to_user_id: string;
  to_lease_id: string | null;
  status: 'PENDING_SIP_REVOKE' | 'COMPLETED' | 'CANCELLED';
  requested_by: string;
  reason: string | null;
  handover_requested: boolean;
  handover_from_at: Date | null;
  handover_to_at: Date | null;
  handover_expires_at: Date | null;
  handover_peers: string[] | null;
  handover_reason: string | null;
  handover_grant_id: string | null;
  created_at: Date;
  completed_at: Date | null;
  updated_at: Date;
};

const NORMALIZED_SENDER_SQL = `(CASE
  WHEN BTRIM(m.sender) ~ '^1[2-9][0-9]{2}[2-9][0-9]{6}$' THEN '+' || BTRIM(m.sender)
  WHEN BTRIM(m.sender) ~ '^[2-9][0-9]{2}[2-9][0-9]{6}$' THEN '+1' || BTRIM(m.sender)
  ELSE BTRIM(m.sender)
END)`;

function isEmailUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: unknown; constraint?: unknown };
  return e.code === '23505' && typeof e.constraint === 'string' && e.constraint.includes('email');
}

function normalizePeers(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const cleaned = [...new Set(raw.filter((v): v is string => typeof v === 'string' && US_E164.test(v)))];
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Official C-End Team Workspace service (Phase 2A + 2B).
 * Works purely with verified NoonPing local accounts (no PinClode agent registration).
 * Enforces cross-team isolation on shared USIMBOX_HOSTING pools, SIP revocation gating during A->B reassignment,
 * read-only handover grants excluding OTP/sensitive auth SMS, and append-only team audit logging.
 */
@Injectable()
export class DuplexOfficialTeamService {
  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    private readonly hosting: DuplexUsimboxHostingService,
    @Optional() private readonly voice?: DuplexVoiceService,
    @Optional() private readonly aiGovernance?: DuplexAiGovernanceService,
  ) {}

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  private async requireOfficialLocalUser(client: Pick<PoolClient, 'query'>, userId: string) {
    const { rows: [user] } = await client.query<{
      id: string; email: string; display_name: string; available_points: number;
    }>(`SELECT u.id, u.email, u.display_name, COALESCE(pa.available_points, 0)::int AS available_points
        FROM users u
        LEFT JOIN point_accounts pa ON pa.user_id=u.id
        WHERE u.id=$1 AND u.auth_kind='LOCAL' AND u.account_status='ACTIVE' AND u.shop_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=u.id)
          AND NOT EXISTS (SELECT 1 FROM duplex_official_team_members otm WHERE otm.user_id=u.id)`,
    [userId]);
    if (!user) throw new ApiFailure(403, 'LOCAL_ACCOUNT_REQUIRED', '官方团队管理需使用官方站个人账号');
    return user;
  }

  private async resolveOwnedTeam(
    client: Pick<PoolClient, 'query'>,
    userId: string,
    teamId: string,
    requireActive = true,
    lock = false,
  ): Promise<{ team: OfficialTeamRow; walletPoints: number }> {
    this.requireSite();
    const user = await this.requireOfficialLocalUser(client, userId);
    const { rows: [team] } = await client.query<OfficialTeamRow>(
      `SELECT * FROM duplex_official_teams WHERE id=$1 AND owner_user_id=$2${lock ? ' FOR UPDATE' : ''}`,
      [teamId, userId],
    );
    if (!team) throw new ApiFailure(404, 'TEAM_NOT_FOUND', '官方团队不存在');
    if (requireActive && team.status !== 'ACTIVE') {
      throw new ApiFailure(403, 'TEAM_SUSPENDED', '当前官方团队已被冻结，暂不可执行写操作');
    }
    return { team, walletPoints: user.available_points };
  }

  private async writeAudit(
    client: Pick<PoolClient, 'query'>,
    teamId: string,
    actorId: string | null,
    action: string,
    targetType: string,
    targetId: string | null,
    reason: string | null,
    metadata: Record<string, unknown> = {},
  ) {
    await client.query(
      `INSERT INTO duplex_official_team_audit(team_id, actor_id, action, target_type, target_id, reason, metadata)
       VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,
      [teamId, actorId, action, targetType, targetId, reason, JSON.stringify(metadata)],
    );
  }

  private async writeMigration(
    client: Pick<PoolClient, 'query'>,
    params: {
      claimId: string;
      actorId: string | null;
      migrationType: 'TEAM_ASSIGN' | 'TEAM_REVOKE' | 'TEAM_REASSIGN';
      previousStatus: string | null;
      status: string;
      reason: string | null;
      teamId: string;
      numberId: string;
      fromLeaseId?: string | null;
      toLeaseId?: string | null;
      fromUserId?: string | null;
      toUserId?: string | null;
      metadata?: Record<string, unknown>;
    },
  ) {
    await client.query(
      `INSERT INTO number_migration_logs(
         claim_id, actor_id, previous_status, status, reason,
         migration_type, team_id, number_id, from_lease_id, to_lease_id, from_user_id, to_user_id, metadata
       ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)`,
      [
        params.claimId, params.actorId, params.previousStatus, params.status, params.reason,
        params.migrationType, params.teamId, params.numberId,
        params.fromLeaseId ?? null, params.toLeaseId ?? null,
        params.fromUserId ?? null, params.toUserId ?? null,
        params.metadata ? JSON.stringify(params.metadata) : null,
      ],
    );
  }

  private async freezeTeamRuntime(client: Pick<PoolClient, 'query'>, teamId: string) {
    const memberSessions = await client.query(
      'DELETE FROM sessions WHERE user_id IN (SELECT user_id FROM duplex_official_team_members WHERE team_id=$1)',
      [teamId],
    );
    await client.query(
      'DELETE FROM ownline_buyer_api_keys WHERE user_id IN (SELECT user_id FROM duplex_official_team_members WHERE team_id=$1)',
      [teamId],
    );
    await client.query(
      `UPDATE ownline_forward_jobs j SET status='SKIPPED', locked_until=NULL, last_error='TEAM_SUSPENDED'
        FROM ownline_forward_targets t
        WHERE j.target_id=t.id
          AND t.user_id IN (SELECT user_id FROM duplex_official_team_members WHERE team_id=$1)
          AND j.status IN ('PENDING','RETRYING')`,
      [teamId],
    );
    const pausedJobs = await client.query(
      `UPDATE duplex_batch_jobs SET status='PAUSED', last_error='TEAM_SUSPENDED', updated_at=now()
        WHERE status='RUNNING'
          AND (user_id IN (SELECT user_id FROM duplex_official_team_members WHERE team_id=$1)
            OR lease_id IN (SELECT id FROM ownline_leases WHERE official_team_id=$1 AND lease_source='TEAM_ASSIGN'))`,
      [teamId],
    );
    const failedOutbound = await client.query(
      `UPDATE duplex_outbound_messages o
        SET status=CASE WHEN o.attempts>0 THEN 'UNCERTAIN' ELSE 'FAILED' END,
            error_code='TEAM_SUSPENDED', claim_token=NULL, claim_deadline=NULL, updated_at=now()
        FROM ownline_leases l
        WHERE o.lease_id=l.id AND l.official_team_id=$1 AND l.lease_source='TEAM_ASSIGN' AND o.status='PENDING'`,
      [teamId],
    );
    const skippedAi = await client.query(
      `UPDATE duplex_autopilot_tasks t SET status='SKIPPED'
        FROM ownline_leases l
        WHERE t.lease_id=l.id AND l.official_team_id=$1 AND t.status IN ('PENDING','CLAIMED')`,
      [teamId],
    );
    await client.query(
      `UPDATE duplex_autopilot_line_configs lc SET mode='OFF', updated_at=now()
        FROM ownline_leases l
        WHERE lc.lease_id=l.id AND l.official_team_id=$1`,
      [teamId],
    );
    const { rows: teamLeases } = await client.query<{ id: string }>(
      `SELECT id FROM ownline_leases WHERE official_team_id=$1 AND lease_source='TEAM_ASSIGN'`,
      [teamId],
    );
    for (const tl of teamLeases) {
      await purgeLeaseAiContextTx(client, tl.id);
    }
    const stampedLeases = await client.query(
      `UPDATE ownline_leases
        SET sip_revoked_at=CASE WHEN sip_revoke_outcome='NO_VOICE_GRANTED' AND sip_revoked_at IS NOT NULL THEN sip_revoked_at ELSE NULL END,
            sip_revoke_retry_at=now(), updated_at=now()
        WHERE official_team_id=$1 AND lease_source='TEAM_ASSIGN' AND status IN ('ACTIVE','HELD')`,
      [teamId],
    );
    return {
      revokedMemberSessions: memberSessions.rowCount ?? 0,
      pausedBatchJobs: pausedJobs.rowCount ?? 0,
      failedOutboundMessages: failedOutbound.rowCount ?? 0,
      skippedAutopilotTasks: skippedAi.rowCount ?? 0,
      stampedTeamLeases: stampedLeases.rowCount ?? 0,
      evictedLeaseIds: teamLeases.map(tl => tl.id),
    };
  }

  private async lockDownLease(
    client: PoolClient,
    lease: { id: string; number_id: string; sip_revoked_at: Date | null; sip_revoke_outcome: string | null },
    errorCode: string,
    sipOutcome: string,
  ): Promise<{ sipConfirmed: boolean; submittingCount: number }> {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`duplex-send:${lease.id}`]);
    const sipNeverBound = lease.sip_revoke_outcome === 'NO_VOICE_GRANTED' && lease.sip_revoked_at !== null;
    await client.query(
      `UPDATE ownline_leases
        SET status='RELEASED',
            released_at=COALESCE(released_at, clock_timestamp()),
            expires_at=LEAST(expires_at, GREATEST(started_at + interval '1 millisecond', clock_timestamp())),
            sip_revoked_at=CASE WHEN $2::boolean THEN clock_timestamp() ELSE NULL END,
            sip_revoke_retry_at=now(),
            updated_at=now()
        WHERE id=$1`,
      [lease.id, sipNeverBound],
    );
    await client.query('DELETE FROM ownline_lease_periods WHERE lease_id=$1 AND starts_at>=clock_timestamp()', [lease.id]);
    await client.query(
      `UPDATE ownline_lease_periods p
        SET ends_at=GREATEST(p.starts_at + interval '1 microsecond', l.expires_at)
        FROM ownline_leases l
        WHERE p.lease_id=l.id AND l.id=$1 AND p.ends_at>l.expires_at`,
      [lease.id],
    );
    await client.query(
      `UPDATE duplex_batch_jobs SET status='CANCELLED', last_error=$2, completed_at=now(), updated_at=now()
        WHERE lease_id=$1 AND status IN ('RUNNING','PAUSED')`,
      [lease.id, errorCode],
    );
    await client.query(
      `UPDATE duplex_outbound_messages
        SET status=CASE WHEN attempts>0 THEN 'UNCERTAIN' ELSE 'FAILED' END,
            error_code=$2, claim_token=NULL, claim_deadline=NULL, updated_at=now()
        WHERE lease_id=$1 AND status='PENDING'`,
      [lease.id, errorCode],
    );
    await client.query(
      `UPDATE duplex_autopilot_tasks SET status='SKIPPED' WHERE lease_id=$1 AND status IN ('PENDING','CLAIMED')`,
      [lease.id],
    );
    await client.query(
      `UPDATE duplex_autopilot_line_configs SET mode='OFF', updated_at=now() WHERE lease_id=$1`,
      [lease.id],
    );
    await client.query(
      `UPDATE duplex_team_handover_grants SET revoked_at=now(), revoke_reason=$2
        WHERE target_lease_id=$1 AND revoked_at IS NULL`,
      [lease.id, errorCode],
    );
    await purgeLeaseAiContextTx(client, lease.id);
    const { rows: [sub] } = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM duplex_outbound_messages WHERE lease_id=$1 AND status='SUBMITTING'`,
      [lease.id],
    );
    let sipConfirmed = sipNeverBound;
    if (!sipNeverBound) {
      if (this.voice) {
        sipConfirmed = await this.voice.tryRevokeLeaseNow(client, lease.number_id, lease.id, sipOutcome);
      } else {
        sipConfirmed = false;
      }
    }
    return { sipConfirmed, submittingCount: sub?.count ?? 0 };
  }

  private async openEmployeeLease(
    client: PoolClient,
    params: {
      teamId: string;
      claimId: string;
      numberId: string;
      shopId: string;
      memberUserId: string;
      paidUntil: Date;
      holdDays: number;
    },
  ): Promise<{ id: string; startedAt: Date }> {
    const nowMs = Date.now();
    const periodDays = Math.max(1, Math.min(365, Math.ceil(Math.max(60_000, params.paidUntil.getTime() - nowMs) / DAY_MS)));
    const { rows: [lease] } = await client.query<{ id: string; started_at: Date }>(
      `WITH instant AS (SELECT clock_timestamp() AS at)
       INSERT INTO ownline_leases(
         user_id, number_id, shop_id, initial_order_id, status, started_at, expires_at, hold_until,
         capability_tier, lease_source, assigned_by_agent_id, official_team_id, hosting_claim_id,
         sip_revoked_at, sip_revoke_outcome
       )
       SELECT $1, $2, $3, NULL, 'ACTIVE', instant.at,
              GREATEST(instant.at + interval '1 minute', $4::timestamptz),
              GREATEST(instant.at + interval '1 minute', $4::timestamptz) + $5::int * interval '24 hours',
              'SEND', 'TEAM_ASSIGN', NULL, $6, $7, instant.at, 'NO_VOICE_GRANTED'
       FROM instant
       RETURNING id, started_at`,
      [params.memberUserId, params.numberId, params.shopId, params.paidUntil, params.holdDays, params.teamId, params.claimId],
    );
    await client.query(
      `INSERT INTO ownline_lease_periods(lease_id, number_id, user_id, order_id, days, starts_at, ends_at)
       VALUES($1, $2, $3, NULL, $4, $5, GREATEST($5::timestamptz + interval '1 minute', $6::timestamptz))`,
      [lease!.id, params.numberId, params.memberUserId, periodDays, lease!.started_at, params.paidUntil],
    );
    return { id: lease!.id, startedAt: lease!.started_at };
  }

  // ---- Team CRUD & Lifecycle ----

  async listTeams(userId: string) {
    this.requireSite();
    return this.db.transaction(async client => {
      await this.requireOfficialLocalUser(client, userId);
      const { rows } = await client.query<OfficialTeamRow & { member_count: number; hosted_count: number }>(
        `SELECT t.*,
            (SELECT count(*)::int FROM duplex_official_team_members m WHERE m.team_id=t.id) AS member_count,
            (SELECT count(*)::int FROM duplex_usimbox_hosting_claims c WHERE c.team_id=t.id AND c.status IN ('CONFIRMING','WRITING','DELIVERED','RELEASE_REQUESTED')) AS hosted_count
          FROM duplex_official_teams t
          WHERE t.owner_user_id=$1
          ORDER BY t.created_at ASC, t.id`,
        [userId],
      );
      return {
        items: rows.map(r => ({
          id: r.id,
          name: r.name,
          status: r.status,
          maxMembers: r.max_members,
          maxNumbers: r.max_numbers,
          aiPolicy: r.ai_policy ?? 'DISABLED',
          aiDailyBudget: r.ai_daily_budget ?? 500,
          memberCount: r.member_count,
          hostedCount: r.hosted_count,
          createdAt: r.created_at.toISOString(),
          updatedAt: r.updated_at.toISOString(),
        })),
      };
    });
  }

  async createTeam(userId: string, input: z.infer<typeof createTeamSchema>) {
    this.requireSite();
    return this.db.transaction(async client => {
      await this.requireOfficialLocalUser(client, userId);
      const { rows: [cnt] } = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM duplex_official_teams WHERE owner_user_id=$1',
        [userId],
      );
      if ((cnt?.count ?? 0) >= 5) {
        throw new ApiFailure(409, 'TEAM_COUNT_LIMIT', '单个官方账号最多创建 5 个团队空间');
      }
      const { rows: [created] } = await client.query<OfficialTeamRow>(
        `INSERT INTO duplex_official_teams(owner_user_id, name) VALUES($1, $2) RETURNING *`,
        [userId, input.name],
      );
      await this.writeAudit(client, created!.id, userId, 'TEAM_CREATED', 'TEAM', created!.id, null, { name: created!.name });
      return {
        id: created!.id,
        name: created!.name,
        status: created!.status,
        maxMembers: created!.max_members,
        maxNumbers: created!.max_numbers,
        createdAt: created!.created_at.toISOString(),
        updatedAt: created!.updated_at.toISOString(),
      };
    });
  }

  async overview(userId: string, teamId: string) {
    return this.db.transaction(async client => {
      const { team, walletPoints } = await this.resolveOwnedTeam(client, userId, teamId, false);
      const [claimStats, memberStats, pendingReassign, activeHandovers] = await Promise.all([
        client.query<{
          total_active: number; delivered: number; assigned: number; pending_delivery: number; expiring_soon: number;
        }>(
          `SELECT
             count(*) FILTER (WHERE c.status IN ('CONFIRMING','WRITING','DELIVERED','RELEASE_REQUESTED'))::int AS total_active,
             count(*) FILTER (WHERE c.status='DELIVERED')::int AS delivered,
             count(*) FILTER (WHERE c.status='DELIVERED' AND l.id IS NOT NULL)::int AS assigned,
             count(*) FILTER (WHERE c.status IN ('CONFIRMING','WRITING'))::int AS pending_delivery,
             count(*) FILTER (WHERE c.status='DELIVERED' AND c.paid_until IS NOT NULL AND c.paid_until <= now() + interval '5 days')::int AS expiring_soon
           FROM duplex_usimbox_hosting_claims c
           LEFT JOIN ownline_leases l ON l.hosting_claim_id=c.id AND l.official_team_id=c.team_id
             AND l.lease_source='TEAM_ASSIGN' AND l.status IN ('ACTIVE','HELD')
           WHERE c.team_id=$1 AND c.user_id=$2`,
          [team.id, userId],
        ),
        client.query<{ total: number; active: number }>(
          `SELECT count(*)::int AS total, count(*) FILTER (WHERE member_status='ACTIVE')::int AS active
           FROM duplex_official_team_members WHERE team_id=$1`,
          [team.id],
        ),
        client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM duplex_team_reassignments WHERE team_id=$1 AND status='PENDING_SIP_REVOKE'`,
          [team.id],
        ),
        client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM duplex_team_handover_grants
           WHERE team_id=$1 AND revoked_at IS NULL AND expires_at>now()`,
          [team.id],
        ),
      ]);
      const cs = claimStats.rows[0];
      const delivered = cs?.delivered ?? 0;
      const assigned = cs?.assigned ?? 0;
      const pendingHandoff = pendingReassign.rows[0]?.count ?? 0;
      return {
        id: team.id,
        name: team.name,
        status: team.status,
        maxMembers: team.max_members,
        maxNumbers: team.max_numbers,
        aiPolicy: team.ai_policy ?? 'DISABLED',
        aiDailyBudget: team.ai_daily_budget ?? 500,
        walletPoints,
        totalHosted: cs?.total_active ?? 0,
        deliveredNumbers: delivered,
        assignedNumbers: assigned,
        unassignedNumbers: Math.max(0, delivered - assigned - pendingHandoff),
        pendingDeliveryNumbers: cs?.pending_delivery ?? 0,
        pendingHandoffNumbers: pendingHandoff,
        expiringSoonNumbers: cs?.expiring_soon ?? 0,
        memberCount: memberStats.rows[0]?.total ?? 0,
        activeMemberCount: memberStats.rows[0]?.active ?? 0,
        activeHandoverGrants: activeHandovers.rows[0]?.count ?? 0,
        createdAt: team.created_at.toISOString(),
        updatedAt: team.updated_at.toISOString(),
      };
    });
  }

  async updateTeam(userId: string, teamId: string, input: z.infer<typeof updateTeamSchema>) {
    const out = await this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, false, true);
      const nextName = input.name ?? team.name;
      const nextAiPolicy = input.aiPolicy ?? team.ai_policy ?? 'DISABLED';
      const nextAiBudget = input.aiDailyBudget ?? team.ai_daily_budget ?? 500;
      const { rows: [updated] } = await client.query<OfficialTeamRow>(
        `UPDATE duplex_official_teams
            SET name=$2, ai_policy=$3, ai_daily_budget=$4, updated_at=now()
          WHERE id=$1 RETURNING *`,
        [team.id, nextName, nextAiPolicy, nextAiBudget],
      );
      const evictedLeaseIds: string[] = [];
      if (nextAiPolicy === 'DISABLED' && (team.ai_policy ?? 'DISABLED') !== 'DISABLED') {
        const { rows: teamLeases } = await client.query<{ id: string }>(
          `SELECT id FROM ownline_leases WHERE official_team_id=$1 AND lease_source='TEAM_ASSIGN'`,
          [team.id],
        );
        for (const tl of teamLeases) {
          await purgeLeaseAiContextTx(client, tl.id);
          evictedLeaseIds.push(tl.id);
        }
      }
      await this.writeAudit(client, team.id, userId, 'TEAM_UPDATED', 'TEAM', team.id, null, {
        before: { name: team.name, aiPolicy: team.ai_policy ?? 'DISABLED', aiDailyBudget: team.ai_daily_budget ?? 500 },
        after: { name: updated!.name, aiPolicy: updated!.ai_policy ?? 'DISABLED', aiDailyBudget: updated!.ai_daily_budget ?? 500 },
      });
      return {
        result: {
          id: updated!.id,
          name: updated!.name,
          status: updated!.status,
          maxMembers: updated!.max_members,
          maxNumbers: updated!.max_numbers,
          aiPolicy: updated!.ai_policy ?? 'DISABLED',
          aiDailyBudget: updated!.ai_daily_budget ?? 500,
          updatedAt: updated!.updated_at.toISOString(),
        },
        evictedLeaseIds,
      };
    });
    for (const lid of out.evictedLeaseIds) this.aiGovernance?.evictCache({ leaseId: lid });
    return out.result;
  }

  async setTeamFreeze(userId: string, teamId: string, frozen: boolean, reason?: string) {
    const out = await this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, false, true);
      const nextStatus: 'ACTIVE' | 'SUSPENDED' = frozen ? 'SUSPENDED' : 'ACTIVE';
      await client.query('UPDATE duplex_official_teams SET status=$2, updated_at=now() WHERE id=$1', [team.id, nextStatus]);
      const runtime = frozen ? await this.freezeTeamRuntime(client, team.id) : null;
      const evictedLeaseIds = runtime?.evictedLeaseIds ?? [];
      const publicRuntime = runtime
        ? {
            revokedMemberSessions: runtime.revokedMemberSessions,
            pausedBatchJobs: runtime.pausedBatchJobs,
            failedOutboundMessages: runtime.failedOutboundMessages,
            skippedAutopilotTasks: runtime.skippedAutopilotTasks,
            stampedTeamLeases: runtime.stampedTeamLeases,
          }
        : null;
      await this.writeAudit(client, team.id, userId, frozen ? 'TEAM_FROZEN' : 'TEAM_UNFROZEN', 'TEAM', team.id, reason ?? null, {
        previousStatus: team.status, nextStatus, ...(publicRuntime ? { runtime: publicRuntime } : {}),
      });
      return { result: { id: team.id, status: nextStatus, runtime: publicRuntime }, evictedLeaseIds };
    });
    for (const lid of out.evictedLeaseIds) this.aiGovernance?.evictCache({ leaseId: lid });
    return out.result;
  }

  // ---- Member Management ----

  async listMembers(userId: string, teamId: string) {
    return this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, false);
      const zone = this.environment.values.OWNLINE_TIME_ZONE;
      const { rows } = await client.query<{
        user_id: string; email: string; display_name: string; public_no: string | number;
        label: string | null; member_status: 'ACTIVE' | 'DISABLED'; created_at: Date;
        assigned_count: number; outbound_today: number;
      }>(
        `SELECT m.user_id, u.email, u.display_name, u.public_no, m.label, m.member_status, m.created_at,
            (SELECT count(*)::int FROM ownline_leases l
              WHERE l.user_id=m.user_id AND l.official_team_id=$1 AND l.lease_source='TEAM_ASSIGN' AND l.status='ACTIVE' AND l.expires_at>now()) AS assigned_count,
            (SELECT count(*)::int FROM duplex_outbound_messages o
              JOIN ownline_leases l ON l.id=o.lease_id
              WHERE l.official_team_id=$1 AND o.user_id=m.user_id
                AND (o.created_at AT TIME ZONE $2)::date=(now() AT TIME ZONE $2)::date) AS outbound_today
          FROM duplex_official_team_members m
          JOIN users u ON u.id=m.user_id
          WHERE m.team_id=$1
          ORDER BY (m.member_status='ACTIVE') DESC, m.created_at DESC`,
        [team.id, zone],
      );
      return {
        items: rows.map(r => ({
          userId: r.user_id,
          email: r.email,
          displayName: r.display_name,
          publicNo: `U${r.public_no}`,
          label: r.label,
          status: r.member_status,
          assignedCount: r.assigned_count,
          outboundToday: r.outbound_today,
          createdAt: r.created_at.toISOString(),
        })),
      };
    });
  }

  async createMember(userId: string, teamId: string, input: z.infer<typeof createMemberSchema>) {
    const passwordHash = await hash(input.password, 12);
    return this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, true, true);
      const { rows: [cnt] } = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM duplex_official_team_members WHERE team_id=$1',
        [team.id],
      );
      if ((cnt?.count ?? 0) >= team.max_members) {
        throw new ApiFailure(409, 'TEAM_MEMBER_LIMIT', `团队成员已达上限（${team.max_members} 人）`);
      }
      let createdUser: { id: string; email: string; display_name: string; public_no: string | number; created_at: Date };
      try {
        const { rows: [inserted] } = await client.query<{
          id: string; email: string; display_name: string; public_no: string | number; created_at: Date;
        }>(
          `INSERT INTO users(email, password_hash, display_name, shop_id, auth_kind, role, account_status)
           VALUES($1, $2, $3, NULL, 'LOCAL', 'USER', 'ACTIVE')
           RETURNING id, email, display_name, public_no, created_at`,
          [input.loginId, passwordHash, input.displayName],
        );
        createdUser = inserted!;
      } catch (error) {
        if (isEmailUniqueViolation(error)) {
          throw new ApiFailure(409, 'LOGIN_ID_EXISTS', '该登录工号或邮箱已被占用');
        }
        throw error;
      }
      await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [createdUser.id]);
      const label = input.label?.trim() || null;
      await client.query(
        `INSERT INTO duplex_official_team_members(user_id, team_id, member_status, label, created_by)
         VALUES($1, $2, 'ACTIVE', $3, $4)`,
        [createdUser.id, team.id, label, userId],
      );
      await this.writeAudit(client, team.id, userId, 'MEMBER_CREATED', 'MEMBER', createdUser.id, null, {
        loginId: createdUser.email, displayName: createdUser.display_name, label,
      });
      return {
        userId: createdUser.id,
        email: createdUser.email,
        displayName: createdUser.display_name,
        publicNo: `U${createdUser.public_no}`,
        label,
        status: 'ACTIVE' as const,
        assignedCount: 0,
        outboundToday: 0,
        createdAt: createdUser.created_at.toISOString(),
      };
    });
  }

  async batchCreateMembers(userId: string, teamId: string, input: z.infer<typeof batchCreateMembersSchema>) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const genPwd = () => {
      const bytes = randomBytes(10);
      let out = '';
      for (let i = 0; i < bytes.length; i++) out += alphabet[bytes[i]! % alphabet.length];
      return out;
    };
    const prepared: Array<{ loginId: string; displayName: string; label: string | null; password: string }> = [];
    const skipped: Array<{ loginId: string; reason: string }> = [];
    const seen = new Set<string>();
    for (const raw of input.items) {
      const loginId = raw.loginId.trim().toLowerCase();
      if (seen.has(loginId)) {
        skipped.push({ loginId, reason: '名单内账号重复' });
        continue;
      }
      seen.add(loginId);
      prepared.push({
        loginId,
        displayName: raw.displayName.trim(),
        label: raw.label?.trim() || null,
        password: raw.password ?? genPwd(),
      });
    }
    const hashCache = new Map<string, string>();
    for (const item of prepared) {
      if (!hashCache.has(item.password)) {
        hashCache.set(item.password, await hash(item.password, 10));
        await new Promise<void>(resolve => setImmediate(resolve));
      }
    }
    return this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, true, true);
      const { rows: [cnt] } = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM duplex_official_team_members WHERE team_id=$1',
        [team.id],
      );
      let memberCount = cnt?.count ?? 0;
      const created: Array<{ userId: string; email: string; displayName: string; publicNo: string; label: string | null; password: string }> = [];
      for (const item of prepared) {
        if (memberCount >= team.max_members) {
          skipped.push({ loginId: item.loginId, reason: `已达到成员上限（${team.max_members}）` });
          continue;
        }
        await client.query('SAVEPOINT official_team_batch_member');
        try {
          const { rows: [inserted] } = await client.query<{
            id: string; email: string; display_name: string; public_no: string | number;
          }>(
            `INSERT INTO users(email, password_hash, display_name, shop_id, auth_kind, role, account_status)
             VALUES($1, $2, $3, NULL, 'LOCAL', 'USER', 'ACTIVE')
             RETURNING id, email, display_name, public_no`,
            [item.loginId, hashCache.get(item.password)!, item.displayName],
          );
          await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [inserted!.id]);
          await client.query(
            `INSERT INTO duplex_official_team_members(user_id, team_id, member_status, label, created_by)
             VALUES($1, $2, 'ACTIVE', $3, $4)`,
            [inserted!.id, team.id, item.label, userId],
          );
          await client.query('RELEASE SAVEPOINT official_team_batch_member');
          memberCount += 1;
          created.push({
            userId: inserted!.id,
            email: inserted!.email,
            displayName: inserted!.display_name,
            publicNo: `U${inserted!.public_no}`,
            label: item.label,
            password: item.password,
          });
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT official_team_batch_member');
          await client.query('RELEASE SAVEPOINT official_team_batch_member');
          if (isEmailUniqueViolation(error)) {
            skipped.push({ loginId: item.loginId, reason: '登录账号已存在' });
          } else {
            throw error;
          }
        }
      }
      if (created.length > 0) {
        await this.writeAudit(client, team.id, userId, 'MEMBERS_BATCH_CREATED', 'TEAM', team.id, null, {
          createdCount: created.length, skippedCount: skipped.length,
        });
      }
      return { created, skipped };
    });
  }

  async updateMember(userId: string, teamId: string, memberUserId: string, input: z.infer<typeof updateMemberSchema>) {
    const newPasswordHash = input.password ? await hash(input.password, 12) : null;
    const out = await this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, true);
      const { rows: [member] } = await client.query<{ user_id: string; member_status: 'ACTIVE' | 'DISABLED'; label: string | null }>(
        `SELECT user_id, member_status, label FROM duplex_official_team_members
         WHERE user_id=$1 AND team_id=$2 FOR UPDATE`,
        [memberUserId, team.id],
      );
      if (!member) throw new ApiFailure(404, 'TEAM_MEMBER_NOT_FOUND', '团队成员不存在');

      let disabledPurge = false;
      const evictedLeaseIds: string[] = [];
      if (input.displayName !== undefined) {
        await client.query('UPDATE users SET display_name=$2 WHERE id=$1', [memberUserId, input.displayName]);
      }
      if (newPasswordHash) {
        await client.query('UPDATE users SET password_hash=$2 WHERE id=$1', [memberUserId, newPasswordHash]);
        await client.query('DELETE FROM sessions WHERE user_id=$1', [memberUserId]);
      }
      if (input.label !== undefined) {
        await client.query('UPDATE duplex_official_team_members SET label=$2, updated_at=now() WHERE user_id=$1', [memberUserId, input.label?.trim() || null]);
      }
      if (input.status !== undefined) {
        await client.query('UPDATE duplex_official_team_members SET member_status=$2, updated_at=now() WHERE user_id=$1', [memberUserId, input.status]);
        await client.query('UPDATE users SET account_status=$2 WHERE id=$1', [memberUserId, input.status]);
        if (input.status === 'DISABLED') {
          disabledPurge = true;
          await client.query('DELETE FROM sessions WHERE user_id=$1', [memberUserId]);
          await client.query('DELETE FROM ownline_buyer_api_keys WHERE user_id=$1', [memberUserId]);
          await client.query(
            `UPDATE ownline_forward_jobs j SET status='SKIPPED', locked_until=NULL, last_error='MEMBER_DISABLED'
              FROM ownline_forward_targets t
              WHERE j.target_id=t.id AND t.user_id=$1 AND j.status IN ('PENDING','RETRYING')`,
            [memberUserId],
          );
          await client.query(
            `UPDATE duplex_batch_jobs SET status='PAUSED', last_error='MEMBER_DISABLED', updated_at=now()
              WHERE user_id=$1 AND status='RUNNING'`,
            [memberUserId],
          );
          await client.query(
            `UPDATE duplex_outbound_messages o
              SET status=CASE WHEN o.attempts>0 THEN 'UNCERTAIN' ELSE 'FAILED' END,
                  error_code='MEMBER_DISABLED', claim_token=NULL, claim_deadline=NULL, updated_at=now()
              FROM ownline_leases l
              WHERE o.lease_id=l.id AND l.user_id=$1 AND l.official_team_id=$2 AND o.status='PENDING'`,
            [memberUserId, team.id],
          );
          await client.query(
            `UPDATE duplex_autopilot_tasks t SET status='SKIPPED'
              FROM ownline_leases l
              WHERE t.lease_id=l.id AND l.user_id=$1 AND l.official_team_id=$2 AND t.status IN ('PENDING','CLAIMED')`,
            [memberUserId, team.id],
          );
          await client.query(
            `UPDATE duplex_autopilot_line_configs lc SET mode='OFF', updated_at=now()
              FROM ownline_leases l
              WHERE lc.lease_id=l.id AND l.user_id=$1 AND l.official_team_id=$2`,
            [memberUserId, team.id],
          );
          // Always purge member AI caches & extracted thread context on disable regardless of revokeNumbers.
          await purgeUserAiContextTx(client, memberUserId);
          if (input.revokeNumbers) {
            const { rows: ownedClaims } = await client.query<{ hosting_claim_id: string }>(
              `SELECT hosting_claim_id FROM ownline_leases
                WHERE user_id=$1 AND official_team_id=$2 AND lease_source='TEAM_ASSIGN'
                  AND hosting_claim_id IS NOT NULL AND status IN ('ACTIVE','HELD')`,
              [memberUserId, team.id],
            );
            if (ownedClaims.length > 0) {
              const rev = await this.revokeTx(client, team, userId, ownedClaims.map(r => r.hosting_claim_id), 'MEMBER_DISABLED');
              evictedLeaseIds.push(...rev.evictedLeaseIds);
            }
          } else {
            await client.query(
              `UPDATE ownline_leases
                SET sip_revoked_at=CASE WHEN sip_revoke_outcome='NO_VOICE_GRANTED' AND sip_revoked_at IS NOT NULL THEN sip_revoked_at ELSE NULL END,
                    sip_revoke_retry_at=now(), updated_at=now()
                WHERE user_id=$1 AND official_team_id=$2 AND lease_source='TEAM_ASSIGN' AND status IN ('ACTIVE','HELD')`,
              [memberUserId, team.id],
            );
          }
        }
      }
      await this.writeAudit(client, team.id, userId, 'MEMBER_UPDATED', 'MEMBER', memberUserId, null, {
        statusChanged: input.status !== undefined ? { before: member.member_status, after: input.status } : undefined,
        passwordReset: Boolean(newPasswordHash),
        revokeNumbers: Boolean(input.revokeNumbers),
      });

      const zone = this.environment.values.OWNLINE_TIME_ZONE;
      const { rows: [updated] } = await client.query<{
        user_id: string; email: string; display_name: string; public_no: string | number;
        label: string | null; member_status: 'ACTIVE' | 'DISABLED'; created_at: Date;
        assigned_count: number; outbound_today: number;
      }>(
        `SELECT m.user_id, u.email, u.display_name, u.public_no, m.label, m.member_status, m.created_at,
            (SELECT count(*)::int FROM ownline_leases l
              WHERE l.user_id=m.user_id AND l.official_team_id=$2 AND l.lease_source='TEAM_ASSIGN' AND l.status='ACTIVE' AND l.expires_at>now()) AS assigned_count,
            (SELECT count(*)::int FROM duplex_outbound_messages o
              JOIN ownline_leases l ON l.id=o.lease_id
              WHERE l.official_team_id=$2 AND o.user_id=m.user_id
                AND (o.created_at AT TIME ZONE $3)::date=(now() AT TIME ZONE $3)::date) AS outbound_today
          FROM duplex_official_team_members m JOIN users u ON u.id=m.user_id WHERE m.user_id=$1`,
        [memberUserId, team.id, zone],
      );
      return {
        result: {
          userId: updated!.user_id,
          email: updated!.email,
          displayName: updated!.display_name,
          publicNo: `U${updated!.public_no}`,
          label: updated!.label,
          status: updated!.member_status,
          assignedCount: updated!.assigned_count,
          outboundToday: updated!.outbound_today,
          createdAt: updated!.created_at.toISOString(),
        },
        disabledPurge,
        evictedLeaseIds,
      };
    });
    if (out.disabledPurge) this.aiGovernance?.evictCache({ userId: memberUserId });
    for (const lid of out.evictedLeaseIds) this.aiGovernance?.evictCache({ leaseId: lid });
    return out.result;
  }

  // ---- Team Hosted Number Pool ----

  async listNumbers(userId: string, teamId: string) {
    return this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, false);
      const { rows: claims } = await client.query<HostingClaimRow & {
        assigned_lease_id: string | null;
        assigned_lease_status: 'ACTIVE' | 'HELD' | null;
        assigned_started_at: Date | null;
        assigned_user_id: string | null;
        assigned_display_name: string | null;
        assigned_email: string | null;
        assigned_member_status: 'ACTIVE' | 'DISABLED' | null;
        pending_reassignment_id: string | null;
        pending_to_user_id: string | null;
        pending_to_display_name: string | null;
        prior_lease_count: number;
      }>(
        `SELECT c.*, pn.pc_mms_supported, pn.pc_voice_supported, ot.name AS team_name,
            al.id AS assigned_lease_id, al.status AS assigned_lease_status, al.started_at AS assigned_started_at,
            al.user_id AS assigned_user_id, au.display_name AS assigned_display_name, au.email AS assigned_email,
            am.member_status AS assigned_member_status,
            pr.id AS pending_reassignment_id, pr.to_user_id AS pending_to_user_id, pu.display_name AS pending_to_display_name,
            (SELECT count(*)::int FROM ownline_leases hl
              WHERE hl.hosting_claim_id=c.id AND hl.official_team_id=c.team_id AND hl.status='RELEASED') AS prior_lease_count
          FROM duplex_usimbox_hosting_claims c
          LEFT JOIN phone_numbers pn ON pn.id=c.number_id
          LEFT JOIN duplex_official_teams ot ON ot.id=c.team_id
          LEFT JOIN LATERAL (
            SELECT l.id, l.status, l.started_at, l.user_id
            FROM ownline_leases l
            WHERE l.hosting_claim_id=c.id AND l.official_team_id=c.team_id
              AND l.lease_source='TEAM_ASSIGN' AND l.status IN ('ACTIVE','HELD')
            ORDER BY l.created_at DESC LIMIT 1
          ) al ON true
          LEFT JOIN users au ON au.id=al.user_id
          LEFT JOIN duplex_official_team_members am ON am.user_id=al.user_id AND am.team_id=c.team_id
          LEFT JOIN duplex_team_reassignments pr ON pr.claim_id=c.id AND pr.status='PENDING_SIP_REVOKE'
          LEFT JOIN users pu ON pu.id=pr.to_user_id
          WHERE c.team_id=$1 AND c.user_id=$2
          ORDER BY (c.status='DELIVERED') DESC, c.created_at DESC
          LIMIT 500`,
        [team.id, userId],
      );
      return {
        items: claims.map(row => ({
          claim: this.hosting.toClaimView(row),
          poolState: row.status !== 'DELIVERED'
            ? row.status
            : row.pending_reassignment_id
              ? 'PENDING_SIP_REVOKE'
              : row.assigned_lease_id
                ? 'ASSIGNED'
                : 'UNASSIGNED',
          assignment: row.assigned_lease_id ? {
            leaseId: row.assigned_lease_id,
            leaseStatus: row.assigned_lease_status!,
            startedAt: row.assigned_started_at!.toISOString(),
            memberUserId: row.assigned_user_id!,
            memberDisplayName: row.assigned_display_name!,
            memberEmail: row.assigned_email!,
            memberStatus: row.assigned_member_status!,
          } : null,
          pendingReassignment: row.pending_reassignment_id ? {
            id: row.pending_reassignment_id,
            toMemberUserId: row.pending_to_user_id!,
            toMemberDisplayName: row.pending_to_display_name ?? '',
          } : null,
          priorLeaseCount: row.prior_lease_count,
        })),
      };
    });
  }

  // ---- Assign, Revoke, Reassign (A -> B with SIP Revoke Gate) ----

  async assignNumbers(userId: string, teamId: string, input: z.infer<typeof assignNumbersSchema>) {
    return this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, true);
      const { rows: [member] } = await client.query<{ user_id: string; display_name: string }>(
        `SELECT m.user_id, u.display_name FROM duplex_official_team_members m
          JOIN users u ON u.id=m.user_id
          WHERE m.user_id=$1 AND m.team_id=$2 AND m.member_status='ACTIVE' AND u.account_status='ACTIVE'`,
        [input.memberUserId, team.id],
      );
      if (!member) throw new ApiFailure(404, 'TEAM_MEMBER_NOT_FOUND', '未找到启用中的团队成员');

      const uniqueClaimIds = [...new Set(input.claimIds)].sort();
      const { rows: claimRows } = await client.query<{
        id: string; number_id: string | null; shop_id: string; status: string; phone_number: string | null;
        paid_until: Date | null; hold_days: number | null; dispute_frozen: boolean; revocation_status: string;
        source_missing: boolean | null; resource_status: string | null;
      }>(
        `SELECT c.id, c.number_id, c.shop_id, c.status, c.phone_number, c.paid_until, c.hold_days,
            c.dispute_frozen, c.revocation_status, n.source_missing, n.resource_status
          FROM duplex_usimbox_hosting_claims c
          LEFT JOIN phone_numbers n ON n.id=c.number_id
          WHERE c.id=ANY($1::uuid[]) AND c.team_id=$2 AND c.user_id=$3
          ORDER BY c.id FOR UPDATE OF c`,
        [uniqueClaimIds, team.id, userId],
      );
      const byClaimId = new Map(claimRows.map(r => [r.id, r]));
      const assigned: Array<{ claimId: string; leaseId: string; phoneNumber: string }> = [];
      const skipped: Array<{ claimId: string; phoneNumber: string | null; reason: string }> = [];

      for (const claimId of uniqueClaimIds) {
        const claim = byClaimId.get(claimId);
        if (!claim) {
          skipped.push({ claimId, phoneNumber: null, reason: '号码不属于当前团队' });
          continue;
        }
        if (claim.status !== 'DELIVERED' || !claim.number_id || !claim.phone_number) {
          skipped.push({ claimId, phoneNumber: claim.phone_number, reason: '号码尚未交付或已进入释放' });
          continue;
        }
        if (claim.dispute_frozen) {
          skipped.push({ claimId, phoneNumber: claim.phone_number, reason: '争议冻结中，不可分配' });
          continue;
        }
        if (claim.revocation_status === 'PENDING_NOTICE') {
          skipped.push({ claimId, phoneNumber: claim.phone_number, reason: '处于撤回通知期，不可分配' });
          continue;
        }
        if (!claim.paid_until || claim.paid_until.getTime() <= Date.now()) {
          skipped.push({ claimId, phoneNumber: claim.phone_number, reason: '团队托管已到期，请先续费' });
          continue;
        }
        if (claim.source_missing || claim.resource_status !== 'ONLINE') {
          skipped.push({ claimId, phoneNumber: claim.phone_number, reason: '云槽当前离线或异常' });
          continue;
        }

        await lockOwnlineNumber(client, claim.number_id);
        const { rowCount: pendingReassign } = await client.query(
          `SELECT 1 FROM duplex_team_reassignments WHERE number_id=$1 AND status='PENDING_SIP_REVOKE' LIMIT 1`,
          [claim.number_id],
        );
        if (pendingReassign) {
          skipped.push({ claimId, phoneNumber: claim.phone_number, reason: '号码正在等待上一任员工 SIP 吊销确认' });
          continue;
        }
        const { rowCount: activeLease } = await client.query(
          `SELECT 1 FROM ownline_leases WHERE number_id=$1 AND status IN ('ACTIVE','HELD') LIMIT 1`,
          [claim.number_id],
        );
        if (activeLease) {
          skipped.push({ claimId, phoneNumber: claim.phone_number, reason: '号码当前已分配或被占用' });
          continue;
        }
        // Prevent bypassing SIP revocation confirmation via revoke + assign.
        const { rowCount: unrevokedPrior } = await client.query(
          `SELECT 1 FROM ownline_leases
            WHERE number_id=$1 AND status='RELEASED'
              AND (
                (sip_revoked_at IS NULL OR sip_revoked_at < LEAST(expires_at, COALESCE(released_at, expires_at)))
                OR EXISTS (SELECT 1 FROM duplex_outbound_messages WHERE lease_id=ownline_leases.id AND status='SUBMITTING')
              )
            LIMIT 1`,
          [claim.number_id],
        );
        if (unrevokedPrior) {
          skipped.push({ claimId, phoneNumber: claim.phone_number, reason: '前任员工 SIP 凭证或发信尚未确认隔离，请稍后重试' });
          continue;
        }

        const lease = await this.openEmployeeLease(client, {
          teamId: team.id,
          claimId: claim.id,
          numberId: claim.number_id,
          shopId: claim.shop_id,
          memberUserId: member.user_id,
          paidUntil: claim.paid_until,
          holdDays: claim.hold_days ?? 0,
        });
        await this.writeMigration(client, {
          claimId: claim.id,
          actorId: userId,
          migrationType: 'TEAM_ASSIGN',
          previousStatus: 'UNASSIGNED',
          status: 'ASSIGNED',
          reason: `Assigned to ${member.display_name}`,
          teamId: team.id,
          numberId: claim.number_id,
          toLeaseId: lease.id,
          toUserId: member.user_id,
        });
        await this.writeAudit(client, team.id, userId, 'NUMBER_ASSIGNED', 'CLAIM', claim.id, null, {
          phoneNumber: claim.phone_number, toUserId: member.user_id, leaseId: lease.id, paidUntil: claim.paid_until.toISOString(),
        });
        assigned.push({ claimId: claim.id, leaseId: lease.id, phoneNumber: claim.phone_number });
      }
      return { processed: assigned.length, assigned, skipped };
    });
  }

  private async revokeTx(
    client: PoolClient,
    team: OfficialTeamRow,
    actorId: string,
    claimIds: string[],
    reason?: string,
  ) {
    const uniqueClaimIds = [...new Set(claimIds)].sort();
    // Global lock order: lock all candidate claim numbers in ascending order BEFORE locking ownline_leases FOR UPDATE.
    const { rows: preRows } = await client.query<{ number_id: string }>(
      `SELECT DISTINCT c.number_id
        FROM duplex_usimbox_hosting_claims c
        WHERE c.id=ANY($1::uuid[]) AND c.team_id=$2 AND c.user_id=$3 AND c.number_id IS NOT NULL
        ORDER BY c.number_id`,
      [uniqueClaimIds, team.id, team.owner_user_id],
    );
    const lockedNumbers = new Set<string>();
    for (const row of preRows) {
      await lockOwnlineNumber(client, row.number_id);
      lockedNumbers.add(row.number_id);
    }
    const { rows } = await client.query<{
      claim_id: string; number_id: string; phone_number: string;
      lease_id: string; user_id: string; sip_revoked_at: Date | null; sip_revoke_outcome: string | null;
    }>(
      `SELECT c.id AS claim_id, c.number_id, c.phone_number, l.id AS lease_id, l.user_id,
              l.sip_revoked_at, l.sip_revoke_outcome
        FROM duplex_usimbox_hosting_claims c
        JOIN ownline_leases l ON l.hosting_claim_id=c.id AND l.official_team_id=c.team_id
          AND l.lease_source='TEAM_ASSIGN' AND l.status IN ('ACTIVE','HELD')
        WHERE c.id=ANY($1::uuid[]) AND c.team_id=$2 AND c.user_id=$3
        ORDER BY c.id FOR UPDATE OF l`,
      [uniqueClaimIds, team.id, team.owner_user_id],
    );
    const byClaimId = new Map(rows.map(r => [r.claim_id, r]));
    const skipped: Array<{ claimId: string; reason: string }> = [];
    const evictedLeaseIds: string[] = [];
    let processed = 0;

    for (const claimId of uniqueClaimIds) {
      const target = byClaimId.get(claimId);
      if (!target) {
        skipped.push({ claimId, reason: '号码当前未分配给员工' });
        continue;
      }
      if (!lockedNumbers.has(target.number_id)) {
        await lockOwnlineNumber(client, target.number_id);
        lockedNumbers.add(target.number_id);
      }
      const { sipConfirmed } = await this.lockDownLease(
        client,
        {
          id: target.lease_id,
          number_id: target.number_id,
          sip_revoked_at: target.sip_revoked_at,
          sip_revoke_outcome: target.sip_revoke_outcome,
        },
        'NUMBER_REVOKED_BY_TEAM',
        'TEAM_REVOKED',
      );
      evictedLeaseIds.push(target.lease_id);
      await this.writeMigration(client, {
        claimId: target.claim_id,
        actorId,
        migrationType: 'TEAM_REVOKE',
        previousStatus: 'ASSIGNED',
        status: sipConfirmed ? 'UNASSIGNED' : 'PENDING_SIP_REVOKE',
        reason: reason ?? 'Revoked to team pool',
        teamId: team.id,
        numberId: target.number_id,
        fromLeaseId: target.lease_id,
        fromUserId: target.user_id,
      });
      await this.writeAudit(client, team.id, actorId, 'NUMBER_REVOKED', 'CLAIM', target.claim_id, reason ?? null, {
        phoneNumber: target.phone_number, fromLeaseId: target.lease_id, fromUserId: target.user_id, sipConfirmed,
      });
      processed += 1;
    }
    return { processed, skipped, evictedLeaseIds };
  }

  async revokeNumbers(userId: string, teamId: string, input: z.infer<typeof revokeNumbersSchema>) {
    const out = await this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, true);
      return this.revokeTx(client, team, userId, input.claimIds, input.reason);
    });
    for (const lid of out.evictedLeaseIds) this.aiGovernance?.evictCache({ leaseId: lid });
    return { processed: out.processed, skipped: out.skipped };
  }

  async reassignNumber(userId: string, teamId: string, input: z.infer<typeof reassignNumberSchema>) {
    const out = await this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, true);
      const { rows: [claim] } = await client.query<{
        id: string; number_id: string | null; shop_id: string; status: string; phone_number: string | null;
        paid_until: Date | null; hold_days: number | null; dispute_frozen: boolean; revocation_status: string;
        source_missing: boolean | null; resource_status: string | null;
      }>(
        `SELECT c.id, c.number_id, c.shop_id, c.status, c.phone_number, c.paid_until, c.hold_days,
            c.dispute_frozen, c.revocation_status, n.source_missing, n.resource_status
          FROM duplex_usimbox_hosting_claims c
          LEFT JOIN phone_numbers n ON n.id=c.number_id
          WHERE c.id=$1 AND c.team_id=$2 AND c.user_id=$3 FOR UPDATE OF c`,
        [input.claimId, team.id, userId],
      );
      if (!claim) throw new ApiFailure(404, 'CLAIM_NOT_FOUND', '团队号码不存在');
      if (claim.status !== 'DELIVERED' || !claim.number_id || !claim.phone_number) {
        throw new ApiFailure(409, 'CLAIM_NOT_ACTIVE', '该号码尚未交付或正在释放');
      }
      if (claim.dispute_frozen || claim.revocation_status === 'PENDING_NOTICE') {
        throw new ApiFailure(409, 'CLAIM_LOCKED', '该号码处于撤回通知期或争议冻结中，暂不可换人');
      }
      if (!claim.paid_until || claim.paid_until.getTime() <= Date.now()) {
        throw new ApiFailure(409, 'HOSTING_EXPIRED', '该号码托管周期已到期，请先续费');
      }
      if (claim.source_missing || claim.resource_status !== 'ONLINE') {
        throw new ApiFailure(409, 'NUMBER_UPSTREAM_UNAVAILABLE', '该号码云槽离线不可用');
      }

      const { rows: [toMember] } = await client.query<{ user_id: string; display_name: string }>(
        `SELECT m.user_id, u.display_name FROM duplex_official_team_members m
          JOIN users u ON u.id=m.user_id
          WHERE m.user_id=$1 AND m.team_id=$2 AND m.member_status='ACTIVE' AND u.account_status='ACTIVE'`,
        [input.toMemberUserId, team.id],
      );
      if (!toMember) throw new ApiFailure(404, 'TEAM_MEMBER_NOT_FOUND', '目标员工不存在或未启用');

      await lockOwnlineNumber(client, claim.number_id);
      const { rowCount: existingPending } = await client.query(
        `SELECT 1 FROM duplex_team_reassignments WHERE number_id=$1 AND status='PENDING_SIP_REVOKE' LIMIT 1`,
        [claim.number_id],
      );
      if (existingPending) {
        throw new ApiFailure(409, 'REASSIGNMENT_PENDING_SIP_REVOKE', '该号码已有待确认 SIP 吊销的换人交接');
      }

      const { rows: [fromLease] } = await client.query<{
        id: string; user_id: string; started_at: Date; sip_revoked_at: Date | null; sip_revoke_outcome: string | null;
      }>(
        `SELECT id, user_id, started_at, sip_revoked_at, sip_revoke_outcome FROM ownline_leases
          WHERE hosting_claim_id=$1 AND official_team_id=$2 AND lease_source='TEAM_ASSIGN' AND status IN ('ACTIVE','HELD')
          ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [claim.id, team.id],
      );
      if (!fromLease) {
        throw new ApiFailure(409, 'NUMBER_NOT_ASSIGNED', '号码当前未分配给员工，请直接使用派号功能');
      }
      if (fromLease.user_id === toMember.user_id) {
        throw new ApiFailure(409, 'SAME_MEMBER_REASSIGN', '号码已分配给该员工，无需换人');
      }

      let handoverCfg: {
        fromAt: Date; toAt: Date; expiresAt: Date; peers: string[] | null; reason: string;
      } | null = null;
      if (input.handover?.enabled) {
        const now = new Date();
        const fromAt = input.handover.scopeFrom ? new Date(input.handover.scopeFrom) : fromLease.started_at;
        const toAt = input.handover.scopeTo ? new Date(input.handover.scopeTo) : now;
        if (toAt.getTime() < fromAt.getTime()) {
          throw new ApiFailure(400, 'INVALID_HANDOVER_RANGE', '交接时间范围结束时间不得早于开始时间');
        }
        const expiresInDays = input.handover.expiresInDays ?? 14;
        const reason = input.handover.reason?.trim() || input.reason?.trim() || '员工换人业务交接';
        if (reason.length < 3) {
          throw new ApiFailure(400, 'HANDOVER_REASON_REQUIRED', '请填写至少 3 个字的交接授权原因');
        }
        handoverCfg = {
          fromAt,
          toAt,
          expiresAt: new Date(now.getTime() + expiresInDays * DAY_MS),
          peers: normalizePeers(input.handover.allowedPeers),
          reason,
        };
      }

      const { sipConfirmed, submittingCount } = await this.lockDownLease(
        client,
        {
          id: fromLease.id,
          number_id: claim.number_id,
          sip_revoked_at: fromLease.sip_revoked_at,
          sip_revoke_outcome: fromLease.sip_revoke_outcome,
        },
        'NUMBER_REASSIGNED',
        'REASSIGN_REVOKED',
      );

      const readyNow = sipConfirmed && submittingCount === 0;
      const reassignmentId = randomUUID();
      if (!readyNow) {
        await client.query(
          `INSERT INTO duplex_team_reassignments(
             id, team_id, claim_id, number_id, from_lease_id, from_user_id, to_user_id,
             status, requested_by, reason,
             handover_requested, handover_from_at, handover_to_at, handover_expires_at, handover_peers, handover_reason
           ) VALUES($1,$2,$3,$4,$5,$6,$7,'PENDING_SIP_REVOKE',$8,$9,$10,$11,$12,$13,$14::jsonb,$15)`,
          [
            reassignmentId, team.id, claim.id, claim.number_id, fromLease.id, fromLease.user_id, toMember.user_id,
            userId, input.reason ?? null,
            Boolean(handoverCfg),
            handoverCfg?.fromAt ?? null, handoverCfg?.toAt ?? null, handoverCfg?.expiresAt ?? null,
            handoverCfg?.peers ? JSON.stringify(handoverCfg.peers) : null, handoverCfg?.reason ?? null,
          ],
        );
        await this.writeMigration(client, {
          claimId: claim.id,
          actorId: userId,
          migrationType: 'TEAM_REASSIGN',
          previousStatus: 'ASSIGNED',
          status: 'PENDING_SIP_REVOKE',
          reason: input.reason ?? 'Awaiting prior employee SIP/outbound isolation confirmation',
          teamId: team.id,
          numberId: claim.number_id,
          fromLeaseId: fromLease.id,
          fromUserId: fromLease.user_id,
          toUserId: toMember.user_id,
          metadata: { reassignmentId, sipConfirmed, submittingCount },
        });
        await this.writeAudit(client, team.id, userId, 'NUMBER_REASSIGN_PENDING_SIP', 'REASSIGNMENT', reassignmentId, input.reason ?? null, {
          claimId: claim.id, phoneNumber: claim.phone_number, fromLeaseId: fromLease.id,
          fromUserId: fromLease.user_id, toUserId: toMember.user_id, sipConfirmed, submittingCount,
        });
        return {
          reassignmentId,
          status: 'PENDING_SIP_REVOKE' as const,
          claimId: claim.id,
          phoneNumber: claim.phone_number,
          fromLeaseId: fromLease.id,
          toLeaseId: null,
          handoverGrantId: null,
        };
      }

      // SIP & outbound fully isolated -> immediately open employee B's brand-new lease (never mutating A's lease).
      const newLease = await this.openEmployeeLease(client, {
        teamId: team.id,
        claimId: claim.id,
        numberId: claim.number_id,
        shopId: claim.shop_id,
        memberUserId: toMember.user_id,
        paidUntil: claim.paid_until,
        holdDays: claim.hold_days ?? 0,
      });

      let handoverGrantId: string | null = null;
      if (handoverCfg) {
        const { rows: [grant] } = await client.query<{ id: string }>(
          `INSERT INTO duplex_team_handover_grants(
             team_id, claim_id, number_id, source_lease_id, source_user_id,
             target_lease_id, target_user_id, granted_by,
             scope_from, scope_to, allowed_peers, reason, expires_at
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13) RETURNING id`,
          [
            team.id, claim.id, claim.number_id, fromLease.id, fromLease.user_id,
            newLease.id, toMember.user_id, userId,
            handoverCfg.fromAt, handoverCfg.toAt,
            handoverCfg.peers ? JSON.stringify(handoverCfg.peers) : null,
            handoverCfg.reason, handoverCfg.expiresAt,
          ],
        );
        handoverGrantId = grant!.id;
        await this.writeAudit(client, team.id, userId, 'HANDOVER_GRANT_CREATED', 'HANDOVER_GRANT', handoverGrantId, handoverCfg.reason, {
          claimId: claim.id, sourceLeaseId: fromLease.id, targetLeaseId: newLease.id,
          targetUserId: toMember.user_id, scopeFrom: handoverCfg.fromAt.toISOString(),
          scopeTo: handoverCfg.toAt.toISOString(), expiresAt: handoverCfg.expiresAt.toISOString(),
          peerCount: handoverCfg.peers?.length ?? null,
        });
      }

      await client.query(
        `INSERT INTO duplex_team_reassignments(
           id, team_id, claim_id, number_id, from_lease_id, from_user_id, to_user_id, to_lease_id,
           status, requested_by, reason,
           handover_requested, handover_from_at, handover_to_at, handover_expires_at, handover_peers, handover_reason, handover_grant_id,
           completed_at
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'COMPLETED',$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,now())`,
        [
          reassignmentId, team.id, claim.id, claim.number_id, fromLease.id, fromLease.user_id, toMember.user_id, newLease.id,
          userId, input.reason ?? null,
          Boolean(handoverCfg),
          handoverCfg?.fromAt ?? null, handoverCfg?.toAt ?? null, handoverCfg?.expiresAt ?? null,
          handoverCfg?.peers ? JSON.stringify(handoverCfg.peers) : null, handoverCfg?.reason ?? null, handoverGrantId,
        ],
      );
      await this.writeMigration(client, {
        claimId: claim.id,
        actorId: userId,
        migrationType: 'TEAM_REASSIGN',
        previousStatus: 'ASSIGNED',
        status: 'COMPLETED',
        reason: input.reason ?? 'Reassigned cleanly after SIP isolation',
        teamId: team.id,
        numberId: claim.number_id,
        fromLeaseId: fromLease.id,
        toLeaseId: newLease.id,
        fromUserId: fromLease.user_id,
        toUserId: toMember.user_id,
        metadata: { reassignmentId, handoverGrantId },
      });
      await this.writeAudit(client, team.id, userId, 'NUMBER_REASSIGNED', 'REASSIGNMENT', reassignmentId, input.reason ?? null, {
        claimId: claim.id, phoneNumber: claim.phone_number, fromLeaseId: fromLease.id, toLeaseId: newLease.id,
        fromUserId: fromLease.user_id, toUserId: toMember.user_id, handoverGrantId,
      });

      return {
        reassignmentId,
        status: 'COMPLETED' as const,
        claimId: claim.id,
        phoneNumber: claim.phone_number,
        fromLeaseId: fromLease.id,
        toLeaseId: newLease.id,
        handoverGrantId,
      };
    });
    if (out.fromLeaseId) this.aiGovernance?.evictCache({ leaseId: out.fromLeaseId });
    return out;
  }

  /** Completes one PENDING_SIP_REVOKE reassignment once prior employee SIP revocation & outbound isolation are confirmed. */
  async completePendingReassignmentById(reassignmentId: string, actorId: string | null = null): Promise<{
    reassignmentId: string;
    status: 'PENDING_SIP_REVOKE' | 'COMPLETED' | 'CANCELLED';
    toLeaseId: string | null;
    handoverGrantId: string | null;
  }> {
    return this.db.transaction(async client => {
      const { rows: [r] } = await client.query<ReassignmentRow>(
        'SELECT * FROM duplex_team_reassignments WHERE id=$1 FOR UPDATE',
        [reassignmentId],
      );
      if (!r) throw new ApiFailure(404, 'REASSIGNMENT_NOT_FOUND', '换人交接记录不存在');
      if (r.status !== 'PENDING_SIP_REVOKE') {
        return { reassignmentId: r.id, status: r.status, toLeaseId: r.to_lease_id, handoverGrantId: r.handover_grant_id };
      }

      await lockOwnlineNumber(client, r.number_id);
      const { rows: [fromLease] } = await client.query<{
        id: string; status: string; expires_at: Date; released_at: Date | null; sip_revoked_at: Date | null;
      }>('SELECT id, status, expires_at, released_at, sip_revoked_at FROM ownline_leases WHERE id=$1 FOR UPDATE', [r.from_lease_id]);
      if (!fromLease || fromLease.status !== 'RELEASED') {
        return { reassignmentId: r.id, status: 'PENDING_SIP_REVOKE', toLeaseId: null, handoverGrantId: null };
      }

      const cutoffMs = Math.min(fromLease.expires_at.getTime(), (fromLease.released_at ?? fromLease.expires_at).getTime());
      let sipConfirmed = fromLease.sip_revoked_at !== null && fromLease.sip_revoked_at.getTime() >= cutoffMs;
      if (!sipConfirmed && this.voice) {
        sipConfirmed = await this.voice.tryRevokeLeaseNow(client, r.number_id, r.from_lease_id, 'REASSIGN_REVOKED');
      }
      const { rows: [sub] } = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM duplex_outbound_messages WHERE lease_id=$1 AND status='SUBMITTING'`,
        [r.from_lease_id],
      );
      if (!sipConfirmed || (sub?.count ?? 0) > 0) {
        await client.query('UPDATE duplex_team_reassignments SET updated_at=now() WHERE id=$1', [r.id]);
        return { reassignmentId: r.id, status: 'PENDING_SIP_REVOKE', toLeaseId: null, handoverGrantId: null };
      }

      // Re-verify team, claim, and target member are still eligible before opening B's lease.
      const { rows: [valid] } = await client.query<{
        shop_id: string; paid_until: Date; hold_days: number; phone_number: string;
      }>(
        `SELECT c.shop_id, c.paid_until, COALESCE(c.hold_days, 0) AS hold_days, c.phone_number
          FROM duplex_usimbox_hosting_claims c
          JOIN duplex_official_teams t ON t.id=c.team_id AND t.status='ACTIVE'
          JOIN duplex_official_team_members m ON m.team_id=t.id AND m.user_id=$3 AND m.member_status='ACTIVE'
          JOIN users u ON u.id=m.user_id AND u.account_status='ACTIVE'
          JOIN phone_numbers n ON n.id=c.number_id AND NOT n.source_missing AND n.resource_status='ONLINE'
          WHERE c.id=$1 AND c.team_id=$2 AND c.status='DELIVERED'
            AND NOT c.dispute_frozen AND c.revocation_status<>'PENDING_NOTICE'
            AND c.paid_until>now()`,
        [r.claim_id, r.team_id, r.to_user_id],
      );
      if (!valid) {
        await client.query(`UPDATE duplex_team_reassignments SET status='CANCELLED', updated_at=now() WHERE id=$1`, [r.id]);
        await this.writeAudit(client, r.team_id, actorId, 'NUMBER_REASSIGN_CANCELLED', 'REASSIGNMENT', r.id,
          'Target member, team, or hosting claim no longer eligible when SIP revocation completed', {});
        return { reassignmentId: r.id, status: 'CANCELLED', toLeaseId: null, handoverGrantId: null };
      }

      const { rowCount: occupied } = await client.query(
        `SELECT 1 FROM ownline_leases WHERE number_id=$1 AND status IN ('ACTIVE','HELD') LIMIT 1`,
        [r.number_id],
      );
      if (occupied) {
        await client.query(`UPDATE duplex_team_reassignments SET status='CANCELLED', updated_at=now() WHERE id=$1`, [r.id]);
        return { reassignmentId: r.id, status: 'CANCELLED', toLeaseId: null, handoverGrantId: null };
      }

      const newLease = await this.openEmployeeLease(client, {
        teamId: r.team_id,
        claimId: r.claim_id,
        numberId: r.number_id,
        shopId: valid.shop_id,
        memberUserId: r.to_user_id,
        paidUntil: valid.paid_until,
        holdDays: valid.hold_days,
      });

      let handoverGrantId: string | null = null;
      if (r.handover_requested && r.handover_from_at && r.handover_to_at && r.handover_expires_at && r.handover_reason) {
        const { rows: [grant] } = await client.query<{ id: string }>(
          `INSERT INTO duplex_team_handover_grants(
             team_id, claim_id, number_id, source_lease_id, source_user_id,
             target_lease_id, target_user_id, granted_by,
             scope_from, scope_to, allowed_peers, reason, expires_at
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13) RETURNING id`,
          [
            r.team_id, r.claim_id, r.number_id, r.from_lease_id, r.from_user_id,
            newLease.id, r.to_user_id, r.requested_by,
            r.handover_from_at, r.handover_to_at,
            r.handover_peers ? JSON.stringify(r.handover_peers) : null,
            r.handover_reason, r.handover_expires_at,
          ],
        );
        handoverGrantId = grant!.id;
        await this.writeAudit(client, r.team_id, actorId ?? r.requested_by, 'HANDOVER_GRANT_CREATED', 'HANDOVER_GRANT', handoverGrantId, r.handover_reason, {
          claimId: r.claim_id, sourceLeaseId: r.from_lease_id, targetLeaseId: newLease.id, targetUserId: r.to_user_id,
        });
      }

      await client.query(
        `UPDATE duplex_team_reassignments
          SET status='COMPLETED', to_lease_id=$2, handover_grant_id=$3, completed_at=now(), updated_at=now()
          WHERE id=$1`,
        [r.id, newLease.id, handoverGrantId],
      );
      await this.writeMigration(client, {
        claimId: r.claim_id,
        actorId: actorId ?? r.requested_by,
        migrationType: 'TEAM_REASSIGN',
        previousStatus: 'PENDING_SIP_REVOKE',
        status: 'COMPLETED',
        reason: r.reason ?? 'Completed after SIP revocation confirmation',
        teamId: r.team_id,
        numberId: r.number_id,
        fromLeaseId: r.from_lease_id,
        toLeaseId: newLease.id,
        fromUserId: r.from_user_id,
        toUserId: r.to_user_id,
        metadata: { reassignmentId: r.id, handoverGrantId },
      });
      await this.writeAudit(client, r.team_id, actorId ?? r.requested_by, 'NUMBER_REASSIGNED', 'REASSIGNMENT', r.id, r.reason, {
        claimId: r.claim_id, phoneNumber: valid.phone_number, fromLeaseId: r.from_lease_id, toLeaseId: newLease.id,
        fromUserId: r.from_user_id, toUserId: r.to_user_id, handoverGrantId,
      });

      return { reassignmentId: r.id, status: 'COMPLETED', toLeaseId: newLease.id, handoverGrantId };
    });
  }

  async completePendingReassignment(userId: string, teamId: string, reassignmentId: string) {
    const allowed = await this.db.transaction(async client => {
      await this.resolveOwnedTeam(client, userId, teamId, true);
      const { rows: [row] } = await client.query<{ id: string }>(
        'SELECT id FROM duplex_team_reassignments WHERE id=$1 AND team_id=$2',
        [reassignmentId, teamId],
      );
      if (!row) throw new ApiFailure(404, 'REASSIGNMENT_NOT_FOUND', '换人交接记录不存在');
      return row.id;
    });
    return this.completePendingReassignmentById(allowed, userId);
  }

  async completeDueReassignments(): Promise<void> {
    if (this.environment.siteId !== 'duplex') return;
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT id FROM duplex_team_reassignments WHERE status='PENDING_SIP_REVOKE' ORDER BY updated_at ASC LIMIT 20`,
    );
    for (const row of rows) {
      try {
        await this.completePendingReassignmentById(row.id, null);
      } catch {
        console.warn('Official team pending reassignment check deferred', { reassignmentId: row.id });
      }
    }
  }

  async listReassignments(userId: string, teamId: string) {
    return this.db.transaction(async client => {
      await this.resolveOwnedTeam(client, userId, teamId, false);
      const { rows } = await client.query<ReassignmentRow & {
        phone_number: string | null; from_name: string; to_name: string;
      }>(
        `SELECT r.*, c.phone_number, fu.display_name AS from_name, tu.display_name AS to_name
          FROM duplex_team_reassignments r
          JOIN duplex_usimbox_hosting_claims c ON c.id=r.claim_id
          JOIN users fu ON fu.id=r.from_user_id
          JOIN users tu ON tu.id=r.to_user_id
          WHERE r.team_id=$1
          ORDER BY (r.status='PENDING_SIP_REVOKE') DESC, r.created_at DESC
          LIMIT 100`,
        [teamId],
      );
      return {
        items: rows.map(r => ({
          id: r.id,
          claimId: r.claim_id,
          phoneNumber: r.phone_number,
          fromLeaseId: r.from_lease_id,
          fromUserId: r.from_user_id,
          fromDisplayName: r.from_name,
          toUserId: r.to_user_id,
          toDisplayName: r.to_name,
          toLeaseId: r.to_lease_id,
          status: r.status,
          reason: r.reason,
          handoverRequested: r.handover_requested,
          handoverGrantId: r.handover_grant_id,
          createdAt: r.created_at.toISOString(),
          completedAt: r.completed_at?.toISOString() ?? null,
        })),
      };
    });
  }

  // ---- Metadata-only Lease & Business Peer Selector (ZERO message bodies exposed to boss) ----

  async listClaimLeases(userId: string, teamId: string, claimId: string) {
    return this.db.transaction(async client => {
      await this.resolveOwnedTeam(client, userId, teamId, false);
      const { rows: [claim] } = await client.query<{ id: string; number_id: string | null }>(
        'SELECT id, number_id FROM duplex_usimbox_hosting_claims WHERE id=$1 AND team_id=$2 AND user_id=$3',
        [claimId, teamId, userId],
      );
      if (!claim) throw new ApiFailure(404, 'CLAIM_NOT_FOUND', '团队号码不存在');
      const { rows: leases } = await client.query<{
        id: string; user_id: string; display_name: string; email: string;
        status: string; started_at: Date; expires_at: Date; released_at: Date | null;
      }>(
        `SELECT l.id, l.user_id, u.display_name, u.email, l.status, l.started_at, l.expires_at, l.released_at
          FROM ownline_leases l
          JOIN users u ON u.id=l.user_id
          WHERE l.hosting_claim_id=$1 AND l.official_team_id=$2 AND l.lease_source='TEAM_ASSIGN'
          ORDER BY l.started_at DESC LIMIT 30`,
        [claim.id, teamId],
      );
      const items = [];
      for (const l of leases) {
        // Expose ONLY regular US E.164 peer numbers + aggregate counts/timestamps (never message bodies, never short codes).
        const { rows: peers } = await client.query<{ peer: string; message_count: number; last_at: Date }>(
          `WITH msgs AS (
             SELECT ${NORMALIZED_SENDER_SQL} AS peer, m.received_at AS at
             FROM ownline_messages m
             JOIN ownline_message_deliveries d ON d.message_id=m.id AND d.outcome='DELIVERED' AND d.lease_id=$1
             JOIN ownline_lease_periods p ON p.lease_id=d.lease_id AND d.occurred_at>=p.starts_at AND d.occurred_at<p.ends_at
             WHERE m.number_id=$2
             UNION ALL
             SELECT o.recipient AS peer, o.created_at AS at
             FROM duplex_outbound_messages o
             WHERE o.lease_id=$1
           )
           SELECT peer, count(*)::int AS message_count, max(at) AS last_at
           FROM msgs
           WHERE peer ~ '^\\+1[2-9][0-9]{2}[2-9][0-9]{6}$'
             AND peer !~ '^\\+1(800|833|844|855|866|877|888)[0-9]{7}$'
           GROUP BY peer
           ORDER BY last_at DESC LIMIT 50`,
          [l.id, claim.number_id],
        );
        items.push({
          leaseId: l.id,
          userId: l.user_id,
          displayName: l.display_name,
          email: l.email,
          status: l.status,
          startedAt: l.started_at.toISOString(),
          endedAt: (l.released_at ?? l.expires_at).toISOString(),
          businessPeers: peers.map(p => ({
            peer: p.peer,
            messageCount: p.message_count,
            lastAt: p.last_at.toISOString(),
          })),
        });
      }
      return { items };
    });
  }

  // ---- Boss-Authorized Read-Only Handover Grants ----

  async listHandovers(userId: string, teamId: string) {
    return this.db.transaction(async client => {
      await this.resolveOwnedTeam(client, userId, teamId, false);
      const { rows } = await client.query<{
        id: string; claim_id: string; phone_number: string | null;
        source_lease_id: string; source_user_id: string; source_name: string;
        target_lease_id: string; target_user_id: string; target_name: string;
        scope_from: Date; scope_to: Date; allowed_peers: string[] | null;
        reason: string; expires_at: Date; revoked_at: Date | null; revoke_reason: string | null; created_at: Date;
      }>(
        `SELECT g.id, g.claim_id, c.phone_number, g.source_lease_id, g.source_user_id, su.display_name AS source_name,
            g.target_lease_id, g.target_user_id, tu.display_name AS target_name,
            g.scope_from, g.scope_to, g.allowed_peers, g.reason, g.expires_at, g.revoked_at, g.revoke_reason, g.created_at
          FROM duplex_team_handover_grants g
          JOIN duplex_usimbox_hosting_claims c ON c.id=g.claim_id
          JOIN users su ON su.id=g.source_user_id
          JOIN users tu ON tu.id=g.target_user_id
          WHERE g.team_id=$1
          ORDER BY g.created_at DESC LIMIT 100`,
        [teamId],
      );
      return {
        items: rows.map(g => ({
          id: g.id,
          claimId: g.claim_id,
          phoneNumber: g.phone_number,
          sourceLeaseId: g.source_lease_id,
          sourceUserId: g.source_user_id,
          sourceDisplayName: g.source_name,
          targetLeaseId: g.target_lease_id,
          targetUserId: g.target_user_id,
          targetDisplayName: g.target_name,
          scopeFrom: g.scope_from.toISOString(),
          scopeTo: g.scope_to.toISOString(),
          allowedPeers: normalizePeers(g.allowed_peers),
          reason: g.reason,
          expiresAt: g.expires_at.toISOString(),
          revokedAt: g.revoked_at?.toISOString() ?? null,
          revokeReason: g.revoke_reason,
          active: g.revoked_at === null && g.expires_at.getTime() > Date.now(),
          createdAt: g.created_at.toISOString(),
        })),
      };
    });
  }

  async createHandover(userId: string, teamId: string, input: z.infer<typeof createHandoverSchema>) {
    const scopeFrom = new Date(input.scopeFrom);
    const scopeTo = new Date(input.scopeTo);
    if (scopeTo.getTime() < scopeFrom.getTime()) {
      throw new ApiFailure(400, 'INVALID_HANDOVER_RANGE', '交接结束时间不得早于开始时间');
    }
    if (input.sourceLeaseId === input.targetLeaseId) {
      throw new ApiFailure(400, 'INVALID_HANDOVER_LEASES', '来源租期与目标租期不能相同');
    }
    return this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, true);
      const { rows: [claim] } = await client.query<{ id: string; number_id: string; status: string }>(
        `SELECT id, number_id, status FROM duplex_usimbox_hosting_claims
          WHERE id=$1 AND team_id=$2 AND user_id=$3`,
        [input.claimId, team.id, userId],
      );
      if (!claim || claim.status !== 'DELIVERED') {
        throw new ApiFailure(404, 'CLAIM_NOT_FOUND', '团队有效号码不存在');
      }
      const { rows: [source] } = await client.query<{ id: string; user_id: string }>(
        `SELECT id, user_id FROM ownline_leases
          WHERE id=$1 AND hosting_claim_id=$2 AND official_team_id=$3 AND lease_source='TEAM_ASSIGN'`,
        [input.sourceLeaseId, claim.id, team.id],
      );
      const { rows: [target] } = await client.query<{ id: string; user_id: string }>(
        `SELECT id, user_id FROM ownline_leases
          WHERE id=$1 AND hosting_claim_id=$2 AND official_team_id=$3 AND lease_source='TEAM_ASSIGN'
            AND status='ACTIVE' AND expires_at>now()`,
        [input.targetLeaseId, claim.id, team.id],
      );
      if (!source || !target) {
        throw new ApiFailure(404, 'LEASE_NOT_FOUND', '来源租期或当前有效接收租期不属于该团队号码');
      }
      if (source.user_id === target.user_id) {
        throw new ApiFailure(400, 'INVALID_HANDOVER_USERS', '不能对同一员工自己创建交接授权');
      }
      const peers = normalizePeers(input.allowedPeers);
      const expiresAt = new Date(Date.now() + input.expiresInDays * DAY_MS);
      const { rows: [grant] } = await client.query<{ id: string; created_at: Date }>(
        `INSERT INTO duplex_team_handover_grants(
           team_id, claim_id, number_id, source_lease_id, source_user_id,
           target_lease_id, target_user_id, granted_by,
           scope_from, scope_to, allowed_peers, reason, expires_at
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13) RETURNING id, created_at`,
        [
          team.id, claim.id, claim.number_id, source.id, source.user_id,
          target.id, target.user_id, userId,
          scopeFrom, scopeTo, peers ? JSON.stringify(peers) : null, input.reason, expiresAt,
        ],
      );
      await this.writeAudit(client, team.id, userId, 'HANDOVER_GRANT_CREATED', 'HANDOVER_GRANT', grant!.id, input.reason, {
        claimId: claim.id, sourceLeaseId: source.id, targetLeaseId: target.id,
        targetUserId: target.user_id, scopeFrom: scopeFrom.toISOString(), scopeTo: scopeTo.toISOString(),
        expiresAt: expiresAt.toISOString(), peerCount: peers?.length ?? null,
      });
      return {
        id: grant!.id,
        claimId: claim.id,
        sourceLeaseId: source.id,
        targetLeaseId: target.id,
        scopeFrom: scopeFrom.toISOString(),
        scopeTo: scopeTo.toISOString(),
        allowedPeers: peers,
        reason: input.reason,
        expiresAt: expiresAt.toISOString(),
        createdAt: grant!.created_at.toISOString(),
      };
    });
  }

  async revokeHandover(userId: string, teamId: string, grantId: string, reason?: string) {
    return this.db.transaction(async client => {
      const { team } = await this.resolveOwnedTeam(client, userId, teamId, false);
      const { rows: [grant] } = await client.query<{ id: string; revoked_at: Date | null }>(
        'SELECT id, revoked_at FROM duplex_team_handover_grants WHERE id=$1 AND team_id=$2 FOR UPDATE',
        [grantId, team.id],
      );
      if (!grant) throw new ApiFailure(404, 'HANDOVER_NOT_FOUND', '交接授权不存在');
      if (!grant.revoked_at) {
        await client.query(
          'UPDATE duplex_team_handover_grants SET revoked_at=now(), revoked_by=$2, revoke_reason=$3 WHERE id=$1',
          [grant.id, userId, reason ?? 'Owner revoked handover'],
        );
        await this.writeAudit(client, team.id, userId, 'HANDOVER_GRANT_REVOKED', 'HANDOVER_GRANT', grant.id, reason ?? null, {});
      }
      return { id: grant.id, revoked: true };
    });
  }

  async listAudit(userId: string, teamId: string) {
    return this.db.transaction(async client => {
      await this.resolveOwnedTeam(client, userId, teamId, false);
      const { rows } = await client.query<{
        id: string; actor_id: string | null; actor_name: string | null; action: string;
        target_type: string; target_id: string | null; reason: string | null;
        metadata: Record<string, unknown>; created_at: Date;
      }>(
        `SELECT a.id, a.actor_id, u.display_name AS actor_name, a.action, a.target_type, a.target_id, a.reason, a.metadata, a.created_at
          FROM duplex_official_team_audit a
          LEFT JOIN users u ON u.id=a.actor_id
          WHERE a.team_id=$1
          ORDER BY a.created_at DESC LIMIT 100`,
        [teamId],
      );
      return {
        items: rows.map(r => ({
          id: r.id,
          actorId: r.actor_id,
          actorName: r.actor_name,
          action: r.action,
          targetType: r.target_type,
          targetId: r.target_id,
          reason: r.reason,
          metadata: r.metadata,
          createdAt: r.created_at.toISOString(),
        })),
      };
    });
  }

  // ---- Employee Read-Only Handover Access (Strict Isolation + Sensitive/OTP Exclusion + Audit) ----

  async listLeaseHandovers(employeeUserId: string, leaseId: string) {
    this.requireSite();
    const { rows: [lease] } = await this.db.query<{
      id: string; official_team_id: string | null; hosting_claim_id: string | null;
      active: boolean; team_active: boolean; member_active: boolean;
    }>(
      `SELECT l.id, l.official_team_id, l.hosting_claim_id,
          (l.status='ACTIVE' AND l.expires_at>now()) AS active,
          (ot.status='ACTIVE') AS team_active,
          (otm.member_status='ACTIVE' AND u.account_status='ACTIVE') AS member_active
        FROM ownline_leases l
        JOIN users u ON u.id=l.user_id
        LEFT JOIN duplex_official_teams ot ON ot.id=l.official_team_id
        LEFT JOIN duplex_official_team_members otm ON otm.user_id=l.user_id AND otm.team_id=l.official_team_id
        WHERE l.id=$1 AND l.user_id=$2`,
      [leaseId, employeeUserId],
    );
    if (!lease) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    if (!lease.official_team_id || !lease.hosting_claim_id || !lease.active || !lease.team_active || !lease.member_active) {
      return { items: [] };
    }
    const { rows } = await this.db.query<{
      id: string; scope_from: Date; scope_to: Date; allowed_peers: string[] | null;
      reason: string; expires_at: Date; created_at: Date;
    }>(
      `SELECT g.id, g.scope_from, g.scope_to, g.allowed_peers, g.reason, g.expires_at, g.created_at
        FROM duplex_team_handover_grants g
        JOIN duplex_usimbox_hosting_claims c ON c.id=g.claim_id AND c.status='DELIVERED'
        WHERE g.target_lease_id=$1 AND g.target_user_id=$2
          AND g.team_id=$3 AND g.claim_id=$4
          AND g.revoked_at IS NULL AND g.expires_at>now()
        ORDER BY g.created_at DESC`,
      [leaseId, employeeUserId, lease.official_team_id, lease.hosting_claim_id],
    );
    return {
      items: rows.map(g => ({
        id: g.id,
        scopeFrom: g.scope_from.toISOString(),
        scopeTo: g.scope_to.toISOString(),
        allowedPeers: normalizePeers(g.allowed_peers),
        reason: g.reason,
        expiresAt: g.expires_at.toISOString(),
        createdAt: g.created_at.toISOString(),
      })),
    };
  }

  async readHandoverMessages(employeeUserId: string, leaseId: string, grantId: string, peerFilter?: string) {
    this.requireSite();
    const retentionDays = this.environment.values.OWNLINE_SMS_RETENTION_DAYS;
    return this.db.transaction(async client => {
      const { rows: [grant] } = await client.query<{
        id: string; team_id: string; claim_id: string; number_id: string;
        source_lease_id: string; source_user_id: string;
        scope_from: Date; scope_to: Date; allowed_peers: string[] | null;
        reason: string; expires_at: Date;
      }>(
        `SELECT g.id, g.team_id, g.claim_id, g.number_id, g.source_lease_id, g.source_user_id,
            g.scope_from, g.scope_to, g.allowed_peers, g.reason, g.expires_at
          FROM duplex_team_handover_grants g
          JOIN ownline_leases tl ON tl.id=g.target_lease_id AND tl.user_id=$2
            AND tl.official_team_id=g.team_id AND tl.hosting_claim_id=g.claim_id
            AND tl.status='ACTIVE' AND tl.expires_at>now()
          JOIN duplex_official_teams ot ON ot.id=g.team_id AND ot.status='ACTIVE'
          JOIN duplex_official_team_members otm ON otm.team_id=g.team_id AND otm.user_id=$2 AND otm.member_status='ACTIVE'
          JOIN users u ON u.id=$2 AND u.account_status='ACTIVE'
          JOIN duplex_usimbox_hosting_claims c ON c.id=g.claim_id AND c.team_id=g.team_id AND c.status='DELIVERED'
          WHERE g.id=$1 AND g.target_lease_id=$3 AND g.target_user_id=$2
            AND g.revoked_at IS NULL AND g.expires_at>now()`,
        [grantId, employeeUserId, leaseId],
      );
      if (!grant) {
        throw new ApiFailure(404, 'HANDOVER_NOT_FOUND', '交接授权不存在、已过期或已撤销');
      }

      const allowedPeers = normalizePeers(grant.allowed_peers);
      if (peerFilter && allowedPeers && !allowedPeers.includes(peerFilter)) {
        throw new ApiFailure(404, 'HANDOVER_PEER_NOT_AUTHORIZED', '该联系人不在交接授权范围内');
      }

      // Strictly respects original source_lease paid periods, grant [scope_from, scope_to], AND original retention window.
      const { rows } = await client.query<{
        id: string; peer: string; direction: 'IN' | 'OUT'; text: string; at: Date; message_kind: string | null;
      }>(
        `SELECT * FROM (
           SELECT m.id, ${NORMALIZED_SENDER_SQL} AS peer, 'IN'::text AS direction,
                  m.body AS text, m.received_at AS at, m.message_kind
           FROM ownline_messages m
           JOIN ownline_message_deliveries d ON d.message_id=m.id AND d.outcome='DELIVERED'
             AND d.lease_id=$1 AND d.number_id=$2
           JOIN ownline_lease_periods p ON p.lease_id=d.lease_id AND p.number_id=$2 AND p.user_id=$3
             AND d.occurred_at>=p.starts_at AND d.occurred_at<p.ends_at
           WHERE m.number_id=$2
             AND m.received_at>=$4 AND m.received_at<=$5
             AND m.received_at + ($6::int * interval '24 hours') > now()
           UNION ALL
           SELECT o.id, o.recipient AS peer, 'OUT'::text AS direction,
                  o.content AS text, o.created_at AS at, o.message_kind
           FROM duplex_outbound_messages o
           WHERE o.lease_id=$1 AND o.user_id=$3
             AND o.created_at>=$4 AND o.created_at<=$5
             AND o.created_at + ($6::int * interval '24 hours') > now()
         ) items
         WHERE peer ~ '^\\+1[2-9][0-9]{2}[2-9][0-9]{6}$'
           AND peer !~ '^\\+1(800|833|844|855|866|877|888)[0-9]{7}$'
           AND ($7::text[] IS NULL OR peer = ANY($7::text[]))
           AND ($8::text IS NULL OR peer = $8)
         ORDER BY at ASC, id ASC LIMIT 400`,
        [
          grant.source_lease_id, grant.number_id, grant.source_user_id,
          grant.scope_from, grant.scope_to, retentionDays,
          allowedPeers, peerFilter ?? null,
        ],
      );

      let excludedSensitiveCount = 0;
      const peerSet = new Set<string>();
      const items: Array<{ id: string; peer: string; direction: 'IN' | 'OUT'; text: string; at: string; messageKind: string }> = [];

      for (const row of rows) {
        if (allowedPeers && !allowedPeers.includes(row.peer)) continue;
        if (peerFilter && row.peer !== peerFilter) continue;
        if (!US_E164.test(row.peer) || isSensitiveAuthMessage(row.peer, row.text)) {
          excludedSensitiveCount += 1;
          continue;
        }
        peerSet.add(row.peer);
        items.push({
          id: row.id,
          peer: row.peer,
          direction: row.direction,
          text: row.text,
          at: row.at.toISOString(),
          messageKind: row.message_kind === 'MMS' ? 'MMS' : 'SMS',
        });
      }

      // Append-only audit log of handover read (NEVER logs SMS body text).
      await this.writeAudit(client, grant.team_id, employeeUserId, 'HANDOVER_READ', 'HANDOVER_GRANT', grant.id, null, {
        targetLeaseId: leaseId,
        sourceLeaseId: grant.source_lease_id,
        peerFilter: peerFilter ?? null,
        returnedCount: items.length,
        excludedSensitiveCount,
      });

      return {
        grant: {
          id: grant.id,
          scopeFrom: grant.scope_from.toISOString(),
          scopeTo: grant.scope_to.toISOString(),
          allowedPeers,
          reason: grant.reason,
          expiresAt: grant.expires_at.toISOString(),
        },
        peers: [...peerSet],
        excludedSensitiveCount,
        items,
      };
    });
  }

  // ---- Admin Governance ----

  async adminListOfficialTeams() {
    this.requireSite();
    const { rows } = await this.db.query<OfficialTeamRow & {
      owner_email: string; owner_name: string; member_count: number; hosted_count: number; assigned_count: number;
    }>(
      `SELECT t.*, u.email AS owner_email, u.display_name AS owner_name,
          (SELECT count(*)::int FROM duplex_official_team_members m WHERE m.team_id=t.id) AS member_count,
          (SELECT count(*)::int FROM duplex_usimbox_hosting_claims c WHERE c.team_id=t.id AND c.status IN ('CONFIRMING','WRITING','DELIVERED')) AS hosted_count,
          (SELECT count(*)::int FROM ownline_leases l WHERE l.official_team_id=t.id AND l.lease_source='TEAM_ASSIGN' AND l.status='ACTIVE' AND l.expires_at>now()) AS assigned_count
        FROM duplex_official_teams t
        JOIN users u ON u.id=t.owner_user_id
        ORDER BY t.created_at DESC LIMIT 200`,
    );
    return {
      items: rows.map(r => ({
        id: r.id,
        name: r.name,
        status: r.status,
        ownerUserId: r.owner_user_id,
        ownerEmail: r.owner_email,
        ownerName: r.owner_name,
        maxMembers: r.max_members,
        maxNumbers: r.max_numbers,
        memberCount: r.member_count,
        hostedCount: r.hosted_count,
        assignedCount: r.assigned_count,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      })),
    };
  }

  async adminUpdateOfficialTeam(actorId: string, teamId: string, input: z.infer<typeof adminUpdateOfficialTeamSchema>) {
    this.requireSite();
    const out = await this.db.transaction(async client => {
      const { rows: [before] } = await client.query<OfficialTeamRow>(
        'SELECT * FROM duplex_official_teams WHERE id=$1 FOR UPDATE',
        [teamId],
      );
      if (!before) throw new ApiFailure(404, 'TEAM_NOT_FOUND', '官方团队不存在');
      const nextStatus = input.status ?? before.status;
      const nextName = input.name ?? before.name;
      const nextMaxMembers = input.maxMembers ?? before.max_members;
      const nextMaxNumbers = input.maxNumbers ?? before.max_numbers;
      const { rows: [after] } = await client.query<OfficialTeamRow>(
        `UPDATE duplex_official_teams
          SET status=$2, name=$3, max_members=$4, max_numbers=$5, updated_at=now()
          WHERE id=$1 RETURNING *`,
        [teamId, nextStatus, nextName, nextMaxMembers, nextMaxNumbers],
      );
      let evictedLeaseIds: string[] = [];
      if (nextStatus === 'SUSPENDED' && before.status !== 'SUSPENDED') {
        const runtime = await this.freezeTeamRuntime(client, teamId);
        evictedLeaseIds = runtime.evictedLeaseIds;
      }
      await this.writeAudit(client, teamId, actorId, 'ADMIN_TEAM_UPDATED', 'TEAM', teamId, input.reason, {
        before: { status: before.status, name: before.name, maxMembers: before.max_members, maxNumbers: before.max_numbers },
        after: { status: after!.status, name: after!.name, maxMembers: after!.max_members, maxNumbers: after!.max_numbers },
      });
      await client.query(
        `INSERT INTO admin_audit(actor_id, action, target_id, reason, before_data, after_data)
         VALUES($1, 'DUPLEX_OFFICIAL_TEAM_UPDATE', $2, $3, $4::jsonb, $5::jsonb)`,
        [
          actorId, teamId, input.reason,
          JSON.stringify({ status: before.status, name: before.name, maxMembers: before.max_members, maxNumbers: before.max_numbers }),
          JSON.stringify({ status: after!.status, name: after!.name, maxMembers: after!.max_members, maxNumbers: after!.max_numbers }),
        ],
      );
      return {
        result: {
          id: after!.id,
          name: after!.name,
          status: after!.status,
          maxMembers: after!.max_members,
          maxNumbers: after!.max_numbers,
          updatedAt: after!.updated_at.toISOString(),
        },
        evictedLeaseIds,
      };
    });
    for (const lid of out.evictedLeaseIds) this.aiGovernance?.evictCache({ leaseId: lid });
    return out.result;
  }
}

@Injectable()
export class DuplexOfficialTeamWorker implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly teams: DuplexOfficialTeamService) {}

  onModuleInit() {
    this.timer = setInterval(() => { void this.tick(); }, 15_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.teams.completeDueReassignments();
    } catch {
      console.warn('Official team reassignment sweep failed');
    } finally {
      this.running = false;
    }
  }
}

@Controller('duplex/teams')
@UseGuards(SessionGuard)
export class DuplexOfficialTeamController {
  constructor(
    private readonly teams: DuplexOfficialTeamService,
    private readonly hosting: DuplexUsimboxHostingService,
  ) {}

  @Get()
  async list(@Req() req: SessionRequest) {
    return { data: await this.teams.listTeams(req.user.id) };
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async create(@Req() req: SessionRequest, @Body(new SchemaPipe(createTeamSchema)) input: z.infer<typeof createTeamSchema>) {
    return { data: await this.teams.createTeam(req.user.id, input) };
  }

  @Get(':teamId/overview')
  async overview(@Req() req: SessionRequest, @Param('teamId', uuidPipe) teamId: string) {
    return { data: await this.teams.overview(req.user.id, teamId) };
  }

  @Patch(':teamId')
  async update(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(updateTeamSchema)) input: z.infer<typeof updateTeamSchema>,
  ) {
    return { data: await this.teams.updateTeam(req.user.id, teamId, input) };
  }

  @Post(':teamId/freeze')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  async freeze(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(freezeTeamSchema)) input: z.infer<typeof freezeTeamSchema>,
  ) {
    return { data: await this.teams.setTeamFreeze(req.user.id, teamId, true, input.reason) };
  }

  @Post(':teamId/unfreeze')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  async unfreeze(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(freezeTeamSchema)) input: z.infer<typeof freezeTeamSchema>,
  ) {
    return { data: await this.teams.setTeamFreeze(req.user.id, teamId, false, input.reason) };
  }

  @Get(':teamId/members')
  async listMembers(@Req() req: SessionRequest, @Param('teamId', uuidPipe) teamId: string) {
    return { data: await this.teams.listMembers(req.user.id, teamId) };
  }

  @Post(':teamId/members')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async createMember(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(createMemberSchema)) input: z.infer<typeof createMemberSchema>,
  ) {
    return { data: await this.teams.createMember(req.user.id, teamId, input) };
  }

  @Post(':teamId/members/batch')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async batchCreateMembers(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(batchCreateMembersSchema)) input: z.infer<typeof batchCreateMembersSchema>,
  ) {
    return { data: await this.teams.batchCreateMembers(req.user.id, teamId, input) };
  }

  @Patch(':teamId/members/:memberUserId')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async updateMember(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Param('memberUserId', uuidPipe) memberUserId: string,
    @Body(new SchemaPipe(updateMemberSchema)) input: z.infer<typeof updateMemberSchema>,
  ) {
    return { data: await this.teams.updateMember(req.user.id, teamId, memberUserId, input) };
  }

  @Get(':teamId/numbers')
  async listNumbers(@Req() req: SessionRequest, @Param('teamId', uuidPipe) teamId: string) {
    return { data: await this.teams.listNumbers(req.user.id, teamId) };
  }

  @Get(':teamId/claims/:claimId/leases')
  async listClaimLeases(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Param('claimId', uuidPipe) claimId: string,
  ) {
    return { data: await this.teams.listClaimLeases(req.user.id, teamId, claimId) };
  }

  @Post(':teamId/assignments/assign')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async assign(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(assignNumbersSchema)) input: z.infer<typeof assignNumbersSchema>,
  ) {
    return { data: await this.teams.assignNumbers(req.user.id, teamId, input) };
  }

  @Post(':teamId/assignments/revoke')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async revoke(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(revokeNumbersSchema)) input: z.infer<typeof revokeNumbersSchema>,
  ) {
    return { data: await this.teams.revokeNumbers(req.user.id, teamId, input) };
  }

  @Post(':teamId/assignments/reassign')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async reassign(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(reassignNumberSchema)) input: z.infer<typeof reassignNumberSchema>,
  ) {
    return { data: await this.teams.reassignNumber(req.user.id, teamId, input) };
  }

  @Get(':teamId/reassignments')
  async listReassignments(@Req() req: SessionRequest, @Param('teamId', uuidPipe) teamId: string) {
    return { data: await this.teams.listReassignments(req.user.id, teamId) };
  }

  @Post(':teamId/reassignments/:reassignmentId/complete')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async completeReassignment(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Param('reassignmentId', uuidPipe) reassignmentId: string,
  ) {
    return { data: await this.teams.completePendingReassignment(req.user.id, teamId, reassignmentId) };
  }

  @Get(':teamId/handovers')
  async listHandovers(@Req() req: SessionRequest, @Param('teamId', uuidPipe) teamId: string) {
    return { data: await this.teams.listHandovers(req.user.id, teamId) };
  }

  @Post(':teamId/handovers')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async createHandover(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(createHandoverSchema)) input: z.infer<typeof createHandoverSchema>,
  ) {
    return { data: await this.teams.createHandover(req.user.id, teamId, input) };
  }

  @Post(':teamId/handovers/:grantId/revoke')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async revokeHandover(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Param('grantId', uuidPipe) grantId: string,
    @Body(new SchemaPipe(revokeHandoverSchema)) input: z.infer<typeof revokeHandoverSchema>,
  ) {
    return { data: await this.teams.revokeHandover(req.user.id, teamId, grantId, input.reason) };
  }

  @Get(':teamId/audit')
  async listAudit(@Req() req: SessionRequest, @Param('teamId', uuidPipe) teamId: string) {
    return { data: await this.teams.listAudit(req.user.id, teamId) };
  }

  // ---- Phase 2B: Batch Cloud Import ----

  @Post(':teamId/hosting/batch/email-code')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async batchEmailCode(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(batchTokenSchema)) body: z.infer<typeof batchTokenSchema>,
  ) {
    return { data: await this.hosting.sendBatchCode(req.user.id, teamId, body.batchToken, req.ip) };
  }

  @Post(':teamId/hosting/batch/preview')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async batchPreview(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(batchPreviewSchema)) body: z.infer<typeof batchPreviewSchema>,
  ) {
    return { data: await this.hosting.previewBatch(req.user.id, teamId, body.batchToken, body.emailCode) };
  }

  @Post(':teamId/hosting/batch/confirm')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async batchConfirm(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(batchConfirmSchema)) body: z.infer<typeof batchConfirmSchema>,
  ) {
    return { data: await this.hosting.confirmBatch(req.user.id, teamId, body) };
  }

  @Get(':teamId/hosting/batches')
  async listBatches(@Req() req: SessionRequest, @Param('teamId', uuidPipe) teamId: string) {
    return { data: { items: await this.hosting.listBatches(req.user.id, teamId) } };
  }

  @Get(':teamId/hosting/batches/:batchId')
  async batchDetail(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Param('batchId', uuidPipe) batchId: string,
  ) {
    return { data: await this.hosting.batchDetail(req.user.id, teamId, batchId) };
  }
}

@Controller('duplex/leases')
@UseGuards(SessionGuard)
export class DuplexLeaseHandoverController {
  constructor(private readonly teams: DuplexOfficialTeamService) {}

  @Get(':id/handovers')
  async list(@Req() req: SessionRequest, @Param('id', uuidPipe) id: string) {
    return { data: await this.teams.listLeaseHandovers(req.user.id, id) };
  }

  @Get(':id/handovers/:grantId/messages')
  async messages(
    @Req() req: SessionRequest,
    @Param('id', uuidPipe) id: string,
    @Param('grantId', uuidPipe) grantId: string,
    @Query(new SchemaPipe(handoverMessagesQuerySchema)) query: z.infer<typeof handoverMessagesQuerySchema>,
  ) {
    return { data: await this.teams.readHandoverMessages(req.user.id, id, grantId, query.peer) };
  }
}

@Controller('duplex/admin/official-teams')
@UseGuards(SessionGuard, AdminGuard)
export class DuplexAdminOfficialTeamController {
  constructor(private readonly teams: DuplexOfficialTeamService) {}

  @Get()
  async list() {
    return { data: await this.teams.adminListOfficialTeams() };
  }

  @Patch(':teamId')
  async update(
    @Req() req: SessionRequest,
    @Param('teamId', uuidPipe) teamId: string,
    @Body(new SchemaPipe(adminUpdateOfficialTeamSchema)) input: z.infer<typeof adminUpdateOfficialTeamSchema>,
  ) {
    return { data: await this.teams.adminUpdateOfficialTeam(req.user.id, teamId, input) };
  }
}
