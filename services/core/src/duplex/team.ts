import { Body, Controller, Get, Headers, Injectable, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { hash } from 'bcryptjs';
import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  duplexAdminTeamsQuerySchema,
  duplexAdminTeamUpdateInputSchema,
  duplexTeamAssignInputSchema,
  duplexTeamEntitlementPurchaseInputSchema,
  duplexTeamEntitlementQuoteInputSchema,
  duplexTeamMemberBatchCreateInputSchema,
  duplexTeamMemberCreateInputSchema,
  duplexTeamMemberUpdateInputSchema,
  duplexTeamReassignInputSchema,
  duplexTeamRevokeInputSchema,
  type DuplexAdminTeam,
  type DuplexAdminTeamsQuery,
  type DuplexAdminTeamUpdateInput,
  type DuplexCapabilityCode,
  type DuplexTeamAssignInput,
  type DuplexTeamAssignResult,
  type DuplexTeamEntitlementOrder,
  type DuplexTeamEntitlementPurchaseInput,
  type DuplexTeamEntitlementQuote,
  type DuplexTeamEntitlementQuoteInput,
  type DuplexTeamMember,
  type DuplexTeamMemberBatchCreateInput,
  type DuplexTeamMemberBatchCreateResult,
  type DuplexTeamMemberCreateInput,
  type DuplexTeamMemberUpdateInput,
  type DuplexTeamOverview,
  type DuplexTeamReassignInput,
  type DuplexTeamRevokeInput,
} from '@linepool/contracts/ownline';
import { AdminGuard } from '../administration.js';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { reserveOrderNumber } from '../order-numbers.js';
import { adjustPoints, lockPointAccount } from '../points-wallet.js';
import { idempotencyKey, lockOwnlineNumber } from '../ownline/commerce-common.js';
import { CAPABILITY_ORDER, capabilityOffers, includesCapability, prorate } from './capabilities.js';

type AgentIdentity = { id: string; authKind: 'LOCAL' | 'PINCLODE'; agentId: string | null };
type BossContext = {
  userId: string;
  agentId: string;
  agentName: string;
  connectionId: string;
  teamName: string;
  enabled: boolean;
  maxMembers: number;
  maxAssignedNumbers: number;
  walletPoints: number;
};
type CandidateNumberRow = {
  id: string;
  phone_number: string;
  resource_status: string | null;
  source_missing: boolean;
  manual_hold: boolean;
  resource_expires_at: Date | null;
  pc_mms_supported: boolean | null;
  pc_voice_supported: boolean | null;
  entitlement_tier: DuplexCapabilityCode | null;
  entitlement_expires_at: Date | null;
  active_lease_id: string | null;
  active_lease_source: 'PURCHASE' | 'TEAM_ASSIGN' | 'USIMBOX_HOSTING' | null;
  active_lease_user_id: string | null;
  has_lock: boolean;
};

const uuidPipe = new SchemaPipe(z.string().uuid());
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PERIOD_DAYS = 365;

export type SuspendBossTeamResult = {
  agentIds: string[];
  revokedBossSessions: number;
  revokedMemberSessions: number;
  pausedBatchJobs: number;
  failedOutboundMessages: number;
  stampedTeamLeases: number;
};

async function freezeTeamRuntime(client: Pick<PoolClient, 'query'>, agentId: string) {
  const memberSessions = await client.query(
    `DELETE FROM sessions WHERE user_id IN (SELECT user_id FROM duplex_team_members WHERE agent_id=$1)`,
    [agentId],
  );
  const pausedJobs = await client.query(
    `UPDATE duplex_batch_jobs SET status='PAUSED', last_error='TEAM_SUSPENDED', updated_at=now()
      WHERE status='RUNNING'
        AND (user_id IN (SELECT user_id FROM duplex_team_members WHERE agent_id=$1)
          OR lease_id IN (SELECT id FROM ownline_leases WHERE assigned_by_agent_id=$1 AND lease_source='TEAM_ASSIGN'))`,
    [agentId],
  );
  const failedOutbound = await client.query(
    `UPDATE duplex_outbound_messages o
      SET status='FAILED', error_code='TEAM_SUSPENDED', claim_token=NULL, claim_deadline=NULL, updated_at=now()
      FROM ownline_leases l
      WHERE o.lease_id=l.id AND l.assigned_by_agent_id=$1 AND l.lease_source='TEAM_ASSIGN' AND o.status='PENDING'`,
    [agentId],
  );
    const stampedLeases = await client.query(
    `UPDATE ownline_leases
      SET sip_revoked_at=NULL, sip_revoke_retry_at=now(), updated_at=now()
      WHERE assigned_by_agent_id=$1 AND lease_source='TEAM_ASSIGN' AND status IN ('ACTIVE','HELD')`,
    [agentId],
  );
  return {
    revokedMemberSessions: memberSessions.rowCount ?? 0,
    pausedBatchJobs: pausedJobs.rowCount ?? 0,
    failedOutboundMessages: failedOutbound.rowCount ?? 0,
    stampedTeamLeases: stampedLeases.rowCount ?? 0,
  };
}

/**
 * Reversibly freezes a B2B boss's team workspace without deleting `duplex_number_entitlements`,
 * so won chargeback disputes or admin re-enable cleanly restore team access once re-enabled.
 */
export async function suspendBossTeam(
  client: Pick<PoolClient, 'query'>,
  bossUserId: string,
  _reason: string,
  actorId: string | null = null,
): Promise<SuspendBossTeamResult> {
  const bossDel = await client.query('DELETE FROM sessions WHERE user_id=$1', [bossUserId]);
  const { rows: agents } = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM agents WHERE user_id=$1 FOR UPDATE`,
    [bossUserId],
  );
  const result: SuspendBossTeamResult = {
    agentIds: agents.map(a => a.id),
    revokedBossSessions: bossDel.rowCount ?? 0,
    revokedMemberSessions: 0,
    pausedBatchJobs: 0,
    failedOutboundMessages: 0,
    stampedTeamLeases: 0,
  };
  for (const agent of agents) {
    const safeName = agent.name.trim().slice(0, 60) || null;
    await client.query(
      `INSERT INTO duplex_team_settings(agent_id, enabled, team_name, updated_by, updated_at)
        VALUES($1, false, $2, $3, now())
        ON CONFLICT(agent_id) DO UPDATE SET
          enabled=false,
          updated_by=COALESCE(EXCLUDED.updated_by, duplex_team_settings.updated_by),
          updated_at=now()`,
      [agent.id, safeName, actorId],
    );
    const frozen = await freezeTeamRuntime(client, agent.id);
    result.revokedMemberSessions += frozen.revokedMemberSessions;
    result.pausedBatchJobs += frozen.pausedBatchJobs;
    result.failedOutboundMessages += frozen.failedOutboundMessages;
    result.stampedTeamLeases += frozen.stampedTeamLeases;
  }
  return result;
}

function tierRank(code: DuplexCapabilityCode | null | undefined): number {
  const idx = CAPABILITY_ORDER.indexOf((code ?? 'RECEIVE') as DuplexCapabilityCode);
  return idx >= 0 ? idx : 0;
}

function isEmailUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: unknown; constraint?: unknown };
  return e.code === '23505' && typeof e.constraint === 'string' && e.constraint.includes('email');
}

function checkUpstreamSupport(row: CandidateNumberRow, capability: DuplexCapabilityCode): string | null {
  if (row.source_missing) return '号码在 PinClode 上游已移除';
  if (row.resource_status !== 'ONLINE') return '号码当前离线不可用';
  if (row.resource_expires_at && row.resource_expires_at.getTime() <= Date.now()) return '号码在 PinClode 上游已过期';
  if (row.active_lease_id && row.active_lease_source === 'PURCHASE') return '号码已被零售买家租用';
  if (row.active_lease_id && row.active_lease_source === 'USIMBOX_HOSTING') return '号码为 USIMBox 私有云托管卡，不可分配给团队成员';
  if (includesCapability(capability, 'MMS') && row.pc_mms_supported === false) {
    return '上游号码不支持彩信（mmsSupported=false）';
  }
  if (capability === 'VOICE' && row.pc_voice_supported === false) {
    return '上游号码不支持语音通话（voiceEnabled=false）';
  }
  return null;
}

@Injectable()
export class DuplexTeamService {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  private async resolveBoss(client: PoolClient, user: AgentIdentity, requireEnabled = true): Promise<BossContext> {
    this.requireSite();
    if (user.authKind !== 'PINCLODE' || !user.agentId) {
      throw new ApiFailure(403, 'PC_AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    }
    const { rows: [row] } = await client.query<{
      agent_id: string;
      agent_name: string;
      connection_id: string;
      team_name: string | null;
      enabled: boolean | null;
      max_members: number | null;
      max_assigned_numbers: number | null;
      available_points: number;
    }>(
      `SELECT g.id AS agent_id, g.name AS agent_name, a.id AS connection_id,
          ts.team_name, ts.enabled, ts.max_members, ts.max_assigned_numbers,
          COALESCE(pa.available_points, 0)::int AS available_points
        FROM upstream_accounts a
        JOIN agents g ON g.id=a.agent_id AND g.user_id=$1 AND g.status='ACTIVE'
        JOIN users u ON u.id=g.user_id AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
        JOIN pc_agent_identities i ON i.user_id=u.id AND i.agent_id=g.id AND i.site_id=a.storefront_id
          AND i.application_id=a.application_id AND i.issuer=a.issuer AND i.subject=a.subject
        LEFT JOIN duplex_team_settings ts ON ts.agent_id=g.id
        LEFT JOIN point_accounts pa ON pa.user_id=u.id
        WHERE a.storefront_id='duplex' AND a.agent_id=$2 AND a.owner_kind='AGENT' AND a.provider=$3
          AND NOT a.historical_only
          AND a.connection_purpose IS DISTINCT FROM 'USIMBOX_HOSTING'
          AND a.connection_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL'
          AND NOT EXISTS (SELECT 1 FROM duplex_usimbox_hosting_claims hc WHERE hc.connection_id=a.id)
        ORDER BY a.created_at DESC, a.id LIMIT 1`,
      [user.id, user.agentId, this.environment.pcProvider],
    );
    if (!row) {
      throw new ApiFailure(409, 'PC_CONNECTION_REQUIRED', 'Connect a trusted PinClode agent account first');
    }
    const enabled = row.enabled !== false;
    if (requireEnabled && !enabled) {
      throw new ApiFailure(403, 'TEAM_SUSPENDED', 'Your team workspace is currently suspended by platform administration');
    }
    return {
      userId: user.id,
      agentId: row.agent_id,
      agentName: row.agent_name,
      connectionId: row.connection_id,
      teamName: row.team_name?.trim() || row.agent_name,
      enabled,
      maxMembers: row.max_members ?? 50,
      maxAssignedNumbers: row.max_assigned_numbers ?? 1000,
      walletPoints: row.available_points,
    };
  }

  private async pricingShopId(client: PoolClient): Promise<string | null> {
    const { rows: [official] } = await client.query<{ id: string }>(
      `SELECT id FROM shops WHERE site_id='duplex' AND kind='OFFICIAL' AND status='ACTIVE' ORDER BY created_at, id LIMIT 1`,
    );
    return official?.id ?? null;
  }

  /** Ensures the boss has an internal AGENT shop row to satisfy ownline_leases.shop_id without needing a white-label domain. */
  private async ensureAgentShopId(client: PoolClient, boss: BossContext): Promise<string> {
    const { rows: [existing] } = await client.query<{ id: string }>(
      `SELECT id FROM shops WHERE site_id='duplex' AND agent_id=$1 AND status='ACTIVE' ORDER BY created_at DESC, id LIMIT 1 FOR UPDATE`,
      [boss.agentId],
    );
    if (existing) return existing.id;
    const id = randomUUID();
    await client.query(
      `INSERT INTO shops(id, site_id, kind, agent_id, connection_id, created_by)
        VALUES($1, 'duplex', 'AGENT', $2, $3, $4)`,
      [id, boss.agentId, boss.connectionId, boss.userId],
    );
    return id;
  }

  async overview(user: AgentIdentity): Promise<DuplexTeamOverview> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, false);
      const [stats, members, pricingShop] = await Promise.all([
        client.query<{ total: number; assigned: number; entitled: number }>(
          `SELECT
             count(*)::int AS total,
             count(*) FILTER (WHERE l.id IS NOT NULL)::int AS assigned,
             count(*) FILTER (WHERE ent.expires_at > now() AND ent.capability_tier <> 'RECEIVE')::int AS entitled
           FROM phone_numbers n
           LEFT JOIN ownline_leases l ON l.number_id=n.id AND l.status IN ('ACTIVE','HELD') AND l.lease_source='TEAM_ASSIGN' AND l.assigned_by_agent_id=$2
           LEFT JOIN duplex_number_entitlements ent ON ent.number_id=n.id AND ent.agent_id=$2
           WHERE n.upstream_account_id=$1 AND NOT n.source_missing`,
          [boss.connectionId, boss.agentId],
        ),
        client.query<{ total: number; active: number }>(
          `SELECT count(*)::int AS total, count(*) FILTER (WHERE member_status='ACTIVE')::int AS active
           FROM duplex_team_members WHERE agent_id=$1`,
          [boss.agentId],
        ),
        this.pricingShopId(client),
      ]);
      const tiers = await capabilityOffers(client, pricingShop);
      const totalNumbers = stats.rows[0]?.total ?? 0;
      const assignedNumbers = stats.rows[0]?.assigned ?? 0;
      return {
        agentId: boss.agentId,
        teamName: boss.teamName,
        enabled: boss.enabled,
        maxMembers: boss.maxMembers,
        maxAssignedNumbers: boss.maxAssignedNumbers,
        walletPoints: boss.walletPoints,
        totalNumbers,
        assignedNumbers,
        unassignedNumbers: Math.max(0, totalNumbers - assignedNumbers),
        entitledNumbers: stats.rows[0]?.entitled ?? 0,
        memberCount: members.rows[0]?.total ?? 0,
        activeMemberCount: members.rows[0]?.active ?? 0,
        tiers,
      };
    });
  }

  async listMembers(user: AgentIdentity): Promise<{ items: DuplexTeamMember[] }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, false);
      const zone = this.environment.values.OWNLINE_TIME_ZONE;
      const { rows } = await client.query<{
        user_id: string;
        email: string;
        display_name: string;
        public_no: string | number;
        label: string | null;
        member_status: 'ACTIVE' | 'DISABLED';
        created_at: Date;
        assigned_count: number;
        outbound_today: number;
      }>(
        `SELECT tm.user_id, u.email, u.display_name, u.public_no, tm.label, tm.member_status, tm.created_at,
            (SELECT count(*)::int FROM ownline_leases l
              WHERE l.user_id=tm.user_id AND l.assigned_by_agent_id=$1 AND l.status='ACTIVE' AND l.expires_at>now()) AS assigned_count,
            (SELECT count(*)::int FROM duplex_outbound_messages o
              WHERE o.connection_id=$2 AND o.user_id=tm.user_id
                AND (o.created_at AT TIME ZONE $3)::date=(now() AT TIME ZONE $3)::date) AS outbound_today
          FROM duplex_team_members tm
          JOIN users u ON u.id=tm.user_id
          WHERE tm.agent_id=$1
          ORDER BY (tm.member_status='ACTIVE') DESC, tm.created_at DESC`,
        [boss.agentId, boss.connectionId, zone],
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

  async createMember(user: AgentIdentity, input: DuplexTeamMemberCreateInput): Promise<DuplexTeamMember> {
    const passwordHash = await hash(input.password, 12);
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const { rows: [countRow] } = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM duplex_team_members WHERE agent_id=$1',
        [boss.agentId],
      );
      if ((countRow?.count ?? 0) >= boss.maxMembers) {
        throw new ApiFailure(409, 'TEAM_MEMBER_LIMIT', `At most ${boss.maxMembers} team members are allowed`);
      }
      await client.query(
        `INSERT INTO duplex_team_settings(agent_id, team_name) VALUES($1, $2) ON CONFLICT(agent_id) DO NOTHING`,
        [boss.agentId, boss.teamName],
      );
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
          throw new ApiFailure(409, 'LOGIN_ID_EXISTS', 'This login username or email is already in use');
        }
        throw error;
      }
      await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [createdUser.id]);
      const label = input.label?.trim() || null;
      await client.query(
        `INSERT INTO duplex_team_members(user_id, agent_id, member_status, label, created_by)
          VALUES($1, $2, 'ACTIVE', $3, $4)`,
        [createdUser.id, boss.agentId, label, boss.userId],
      );
      return {
        userId: createdUser.id,
        email: createdUser.email,
        displayName: createdUser.display_name,
        publicNo: `U${createdUser.public_no}`,
        label,
        status: 'ACTIVE',
        assignedCount: 0,
        outboundToday: 0,
        createdAt: createdUser.created_at.toISOString(),
      };
    });
  }

  async batchCreateMembers(
    user: AgentIdentity,
    input: DuplexTeamMemberBatchCreateInput,
  ): Promise<DuplexTeamMemberBatchCreateResult> {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const generatePassword = () => {
      const bytes = randomBytes(10);
      let out = '';
      for (let i = 0; i < bytes.length; i++) out += alphabet[bytes[i]! % alphabet.length];
      return out;
    };

    // Pre-check boss quota & deduplicate within request before running bcrypt.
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
        password: raw.password ?? generatePassword(),
      });
    }

    // Hash unique passwords outside the DB transaction with cooperative yields so large batches never stall the event loop.
    const hashCache = new Map<string, string>();
    for (const item of prepared) {
      if (!hashCache.has(item.password)) {
        hashCache.set(item.password, await hash(item.password, 10));
        await new Promise<void>(resolve => setImmediate(resolve));
      }
    }

    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const { rows: [countRow] } = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM duplex_team_members WHERE agent_id=$1',
        [boss.agentId],
      );
      let memberCount = countRow?.count ?? 0;

      await client.query(
        `INSERT INTO duplex_team_settings(agent_id, team_name) VALUES($1, $2) ON CONFLICT(agent_id) DO NOTHING`,
        [boss.agentId, boss.teamName],
      );

      const created: DuplexTeamMemberBatchCreateResult['created'] = [];
      for (const item of prepared) {
        if (memberCount >= boss.maxMembers) {
          skipped.push({ loginId: item.loginId, reason: `已达到员工人数上限（${boss.maxMembers}）` });
          continue;
        }
        await client.query('SAVEPOINT team_batch_member');
        try {
          const passwordHash = hashCache.get(item.password)!;
          const { rows: [inserted] } = await client.query<{
            id: string; email: string; display_name: string; public_no: string | number;
          }>(
            `INSERT INTO users(email, password_hash, display_name, shop_id, auth_kind, role, account_status)
              VALUES($1, $2, $3, NULL, 'LOCAL', 'USER', 'ACTIVE')
              RETURNING id, email, display_name, public_no`,
            [item.loginId, passwordHash, item.displayName],
          );
          const createdUser = inserted!;
          await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [createdUser.id]);
          await client.query(
            `INSERT INTO duplex_team_members(user_id, agent_id, member_status, label, created_by)
              VALUES($1, $2, 'ACTIVE', $3, $4)`,
            [createdUser.id, boss.agentId, item.label, boss.userId],
          );
          await client.query('RELEASE SAVEPOINT team_batch_member');
          memberCount += 1;
          created.push({
            userId: createdUser.id,
            email: createdUser.email,
            displayName: createdUser.display_name,
            publicNo: `U${createdUser.public_no}`,
            label: item.label,
            password: item.password,
          });
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT team_batch_member');
          await client.query('RELEASE SAVEPOINT team_batch_member');
          if (isEmailUniqueViolation(error)) {
            skipped.push({ loginId: item.loginId, reason: '登录账号已存在' });
          } else {
            throw error;
          }
        }
      }
      return { created, skipped };
    });
  }

  async updateMember(user: AgentIdentity, memberUserId: string, input: DuplexTeamMemberUpdateInput): Promise<DuplexTeamMember> {
    const newPasswordHash = input.password ? await hash(input.password, 12) : null;
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const { rows: [member] } = await client.query<{ user_id: string; member_status: 'ACTIVE' | 'DISABLED'; label: string | null }>(
        `SELECT user_id, member_status, label FROM duplex_team_members
          WHERE user_id=$1 AND agent_id=$2 FOR UPDATE`,
        [memberUserId, boss.agentId],
      );
      if (!member) throw new ApiFailure(404, 'TEAM_MEMBER_NOT_FOUND', 'Team member not found');

      if (input.displayName !== undefined) {
        await client.query('UPDATE users SET display_name=$2 WHERE id=$1', [memberUserId, input.displayName]);
      }
      if (newPasswordHash) {
        await client.query('UPDATE users SET password_hash=$2 WHERE id=$1', [memberUserId, newPasswordHash]);
        await client.query('DELETE FROM sessions WHERE user_id=$1', [memberUserId]);
      }
      if (input.label !== undefined) {
        await client.query('UPDATE duplex_team_members SET label=$2, updated_at=now() WHERE user_id=$1', [memberUserId, input.label?.trim() || null]);
      }
      if (input.status !== undefined) {
        await client.query('UPDATE duplex_team_members SET member_status=$2, updated_at=now() WHERE user_id=$1', [memberUserId, input.status]);
        await client.query('UPDATE users SET account_status=$2 WHERE id=$1', [memberUserId, input.status]);
        if (input.status === 'DISABLED') {
          await client.query('DELETE FROM sessions WHERE user_id=$1', [memberUserId]);
          await client.query(
            `UPDATE duplex_batch_jobs SET status='PAUSED', last_error='MEMBER_DISABLED', updated_at=now()
              WHERE user_id=$1 AND status='RUNNING'`,
            [memberUserId],
          );
          if (input.revokeNumbers) {
            const { rows: owned } = await client.query<{ number_id: string }>(
              `SELECT number_id FROM ownline_leases
                WHERE user_id=$1 AND assigned_by_agent_id=$2 AND status IN ('ACTIVE','HELD')`,
              [memberUserId, boss.agentId],
            );
            if (owned.length > 0) {
              await this.revokeTx(client, boss, owned.map(r => r.number_id));
            }
          }
        }
      }

      const zone = this.environment.values.OWNLINE_TIME_ZONE;
      const { rows: [updated] } = await client.query<{
        user_id: string; email: string; display_name: string; public_no: string | number;
        label: string | null; member_status: 'ACTIVE' | 'DISABLED'; created_at: Date;
        assigned_count: number; outbound_today: number;
      }>(
        `SELECT tm.user_id, u.email, u.display_name, u.public_no, tm.label, tm.member_status, tm.created_at,
            (SELECT count(*)::int FROM ownline_leases l
              WHERE l.user_id=tm.user_id AND l.assigned_by_agent_id=$2 AND l.status='ACTIVE' AND l.expires_at>now()) AS assigned_count,
            (SELECT count(*)::int FROM duplex_outbound_messages o
              WHERE o.connection_id=$3 AND o.user_id=tm.user_id
                AND (o.created_at AT TIME ZONE $4)::date=(now() AT TIME ZONE $4)::date) AS outbound_today
          FROM duplex_team_members tm JOIN users u ON u.id=tm.user_id WHERE tm.user_id=$1`,
        [memberUserId, boss.agentId, boss.connectionId, zone],
      );
      return {
        userId: updated!.user_id,
        email: updated!.email,
        displayName: updated!.display_name,
        publicNo: `U${updated!.public_no}`,
        label: updated!.label,
        status: updated!.member_status,
        assignedCount: updated!.assigned_count,
        outboundToday: updated!.outbound_today,
        createdAt: updated!.created_at.toISOString(),
      };
    });
  }

  private async loadCandidates(client: PoolClient, boss: BossContext, numberIds: string[]): Promise<Map<string, CandidateNumberRow>> {
    const unique = [...new Set(numberIds)];
    const { rows } = await client.query<CandidateNumberRow>(
      `SELECT n.id, n.phone_number, n.resource_status, n.source_missing, n.manual_hold, n.resource_expires_at,
          n.pc_mms_supported, n.pc_voice_supported,
          ent.capability_tier AS entitlement_tier, ent.expires_at AS entitlement_expires_at,
          l.id AS active_lease_id, l.lease_source AS active_lease_source, l.user_id AS active_lease_user_id,
          EXISTS(SELECT 1 FROM ownline_number_locks lk WHERE lk.number_id=n.id AND lk.expires_at>now()) AS has_lock
        FROM phone_numbers n
        LEFT JOIN duplex_number_entitlements ent ON ent.number_id=n.id AND ent.agent_id=$2
        LEFT JOIN ownline_leases l ON l.number_id=n.id AND l.status IN ('ACTIVE','HELD')
        WHERE n.upstream_account_id=$1 AND n.id=ANY($3::uuid[])
          AND EXISTS (SELECT 1 FROM upstream_accounts a WHERE a.id=n.upstream_account_id
            AND a.connection_purpose IS DISTINCT FROM 'USIMBOX_HOSTING'
            AND a.connection_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL')`,
      [boss.connectionId, boss.agentId, unique],
    );
    return new Map(rows.map(r => [r.id, r]));
  }

  async quoteEntitlements(user: AgentIdentity, input: DuplexTeamEntitlementQuoteInput): Promise<DuplexTeamEntitlementQuote> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const pricingShop = await this.pricingShopId(client);
      const offer = (await capabilityOffers(client, pricingShop)).find(t => t.code === input.capability);
      if (!offer || !offer.purchasable) {
        throw new ApiFailure(409, 'CAPABILITY_UNAVAILABLE', 'This capability tier is not currently purchasable');
      }
      const unitPoints = prorate(offer.surchargePer30d, input.days);
      const uniqueIds = [...new Set(input.numberIds)];
      const map = await this.loadCandidates(client, boss, uniqueIds);
      const ineligible: Array<{ numberId: string; phoneNumber: string; reason: string }> = [];
      let eligibleCount = 0;
      for (const id of uniqueIds) {
        const row = map.get(id);
        if (!row) {
          ineligible.push({ numberId: id, phoneNumber: id, reason: '号码不属于当前 PinClode 连接' });
          continue;
        }
        const reason = checkUpstreamSupport(row, input.capability);
        if (reason) {
          ineligible.push({ numberId: row.id, phoneNumber: row.phone_number, reason });
        } else {
          eligibleCount += 1;
        }
      }
      const totalPoints = unitPoints * eligibleCount;
      return {
        capability: input.capability,
        days: input.days,
        unitPoints,
        eligibleCount,
        totalPoints,
        walletPoints: boss.walletPoints,
        canAfford: boss.walletPoints >= totalPoints,
        ineligible,
      };
    });
  }

  async purchaseEntitlements(
    user: AgentIdentity,
    input: DuplexTeamEntitlementPurchaseInput,
    rawKey: unknown,
  ): Promise<DuplexTeamEntitlementOrder> {
    const key = idempotencyKey(rawKey);
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const { rows: [replay] } = await client.query<{
        id: string; order_no: string; capability_tier: DuplexCapabilityCode; days: number;
        number_count: number; unit_points: number; total_points: number; created_at: Date;
      }>(
        `SELECT id, order_no, capability_tier, days, number_count, unit_points, total_points, created_at
          FROM duplex_number_entitlement_orders WHERE agent_id=$1 AND idempotency_key=$2 FOR UPDATE`,
        [boss.agentId, key],
      );
      if (replay) {
        return {
          id: replay.id,
          orderNo: replay.order_no,
          capability: replay.capability_tier,
          days: replay.days,
          numberCount: replay.number_count,
          unitPoints: replay.unit_points,
          totalPoints: replay.total_points,
          walletPointsAfter: boss.walletPoints,
          createdAt: replay.created_at.toISOString(),
        };
      }

      const pricingShop = await this.pricingShopId(client);
      const offer = (await capabilityOffers(client, pricingShop)).find(t => t.code === input.capability);
      if (!offer || !offer.purchasable) {
        throw new ApiFailure(409, 'CAPABILITY_UNAVAILABLE', 'This capability tier is not currently purchasable');
      }
      const unitPoints = prorate(offer.surchargePer30d, input.days);
      const uniqueIds = [...new Set(input.numberIds)].sort();
      for (const id of uniqueIds) {
        await lockOwnlineNumber(client, id);
      }
      const map = await this.loadCandidates(client, boss, uniqueIds);
      const eligible: CandidateNumberRow[] = [];
      const ineligible: Array<{ numberId: string; phoneNumber: string; reason: string }> = [];
      for (const id of uniqueIds) {
        const row = map.get(id);
        if (!row) {
          ineligible.push({ numberId: id, phoneNumber: id, reason: '号码不属于当前连接' });
          continue;
        }
        const reason = checkUpstreamSupport(row, input.capability);
        if (reason) ineligible.push({ numberId: row.id, phoneNumber: row.phone_number, reason });
        else eligible.push(row);
      }
      if (ineligible.length > 0 && !input.skipIneligible) {
        throw new ApiFailure(409, 'NUMBERS_INELIGIBLE', '部分号码不支持所选功能档位或当前不可用', { ineligible });
      }
      if (eligible.length === 0) {
        throw new ApiFailure(409, 'NO_ELIGIBLE_NUMBERS', '没有符合购买条件的号码', { ineligible });
      }

      const totalPoints = unitPoints * eligible.length;
      if (input.expectedTotalPoints !== undefined && input.expectedTotalPoints !== totalPoints) {
        throw new ApiFailure(409, 'PRICE_CHANGED', '报价已更新，请重新确认价格');
      }

      const account = await lockPointAccount(client, boss.userId, false, true);
      if (totalPoints > 0 && account.available_points < totalPoints) {
        throw new ApiFailure(409, 'INSUFFICIENT_POINTS', '余额不足，请先为老板钱包充值');
      }

      const orderId = randomUUID();
      const orderNo = await reserveOrderNumber(client, 'duplex', new Date(), 'DXT');
      if (totalPoints > 0) {
        await adjustPoints(client, account, {
          delta: -totalPoints,
          businessId: `duplex_team_ent:${orderId}`,
          description: `团队号码能力开通 ${input.capability} × ${eligible.length} 个（${input.days} 天）`,
          payload: { orderId, orderNo, agentId: boss.agentId, capability: input.capability, days: input.days, count: eligible.length },
        });
      }

      const nowMs = Date.now();
      const maxHorizon = nowMs + MAX_PERIOD_DAYS * DAY_MS;
      for (const row of eligible) {
        const currentValid = row.entitlement_expires_at && row.entitlement_expires_at.getTime() > nowMs;
        const currentRank = currentValid ? tierRank(row.entitlement_tier) : 0;
        const targetRank = tierRank(input.capability);
        const baseMs = currentValid && currentRank === targetRank
          ? row.entitlement_expires_at!.getTime()
          : nowMs;
        const candidateEndMs = Math.min(maxHorizon, baseMs + input.days * DAY_MS);
        const finalEndMs = currentValid && targetRank > currentRank
          ? Math.max(candidateEndMs, Math.min(maxHorizon, row.entitlement_expires_at!.getTime()))
          : candidateEndMs;
        const finalTier: DuplexCapabilityCode = currentValid && currentRank > targetRank
          ? row.entitlement_tier!
          : input.capability;
        const expiresAt = new Date(finalEndMs);

        await client.query(
          `INSERT INTO duplex_number_entitlements(number_id, agent_id, capability_tier, expires_at, updated_by, updated_at)
            VALUES($1, $2, $3, $4, $5, now())
            ON CONFLICT(number_id) DO UPDATE SET
              agent_id=EXCLUDED.agent_id,
              capability_tier=EXCLUDED.capability_tier,
              expires_at=EXCLUDED.expires_at,
              updated_by=EXCLUDED.updated_by,
              updated_at=now()`,
          [row.id, boss.agentId, finalTier, expiresAt, boss.userId],
        );

        // Immediately sync any active team-assigned lease on this number so the employee gets the new capability right away.
        if (row.active_lease_id && row.active_lease_source === 'TEAM_ASSIGN') {
          await client.query(
            `UPDATE ownline_leases
              SET capability_tier=$2,
                  expires_at=GREATEST(expires_at, $3),
                  hold_until=GREATEST(hold_until, $3),
                  sip_revoked_at=CASE WHEN $2 <> 'VOICE' AND capability_tier='VOICE' THEN NULL ELSE sip_revoked_at END,
                  sip_revoke_retry_at=CASE WHEN $2 <> 'VOICE' AND capability_tier='VOICE' THEN now() ELSE sip_revoke_retry_at END,
                  updated_at=now()
              WHERE id=$1 AND status='ACTIVE'`,
            [row.active_lease_id, finalTier, expiresAt],
          );
          await client.query(
            `UPDATE ownline_lease_periods
              SET days=LEAST(365, GREATEST(days, CEIL(EXTRACT(EPOCH FROM ($2::timestamptz - starts_at)) / 86400.0)::int)),
                  ends_at=LEAST(starts_at + interval '365 days', GREATEST(ends_at, $2::timestamptz))
              WHERE id=(SELECT id FROM ownline_lease_periods WHERE lease_id=$1 ORDER BY ends_at DESC LIMIT 1)`,
            [row.active_lease_id, expiresAt],
          );
        }
      }

      const { rows: [savedOrder] } = await client.query<{ created_at: Date }>(
        `INSERT INTO duplex_number_entitlement_orders(
           id, order_no, agent_id, user_id, capability_tier, days, number_count, unit_points, total_points, number_ids, idempotency_key
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11) RETURNING created_at`,
        [orderId, orderNo, boss.agentId, boss.userId, input.capability, input.days, eligible.length,
          unitPoints, totalPoints, JSON.stringify(eligible.map(r => r.id)), key],
      );

      return {
        id: orderId,
        orderNo,
        capability: input.capability,
        days: input.days,
        numberCount: eligible.length,
        unitPoints,
        totalPoints,
        walletPointsAfter: account.available_points,
        createdAt: savedOrder!.created_at.toISOString(),
      };
    });
  }

  async listEntitlementOrders(user: AgentIdentity): Promise<{ items: DuplexTeamEntitlementOrder[] }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, false);
      const { rows } = await client.query<{
        id: string; order_no: string; capability_tier: DuplexCapabilityCode; days: number;
        number_count: number; unit_points: number; total_points: number; created_at: Date;
      }>(
        `SELECT id, order_no, capability_tier, days, number_count, unit_points, total_points, created_at
          FROM duplex_number_entitlement_orders
          WHERE agent_id=$1
          ORDER BY created_at DESC LIMIT 50`,
        [boss.agentId],
      );
      return {
        items: rows.map(r => ({
          id: r.id,
          orderNo: r.order_no,
          capability: r.capability_tier,
          days: r.days,
          numberCount: r.number_count,
          unitPoints: r.unit_points,
          totalPoints: r.total_points,
          createdAt: r.created_at.toISOString(),
        })),
      };
    });
  }

  private async assignTx(
    client: PoolClient,
    boss: BossContext,
    memberUserId: string,
    numberIds: string[],
  ): Promise<DuplexTeamAssignResult> {
    const { rows: [member] } = await client.query<{ user_id: string; member_status: string }>(
      `SELECT tm.user_id, tm.member_status FROM duplex_team_members tm
        JOIN users u ON u.id=tm.user_id
        WHERE tm.user_id=$1 AND tm.agent_id=$2 AND tm.member_status='ACTIVE' AND u.account_status='ACTIVE'`,
      [memberUserId, boss.agentId],
    );
    if (!member) throw new ApiFailure(404, 'TEAM_MEMBER_NOT_FOUND', 'Active team member not found');

    const { rows: [assignedCount] } = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ownline_leases
        WHERE assigned_by_agent_id=$1 AND lease_source='TEAM_ASSIGN' AND status IN ('ACTIVE','HELD')`,
      [boss.agentId],
    );
    const shopId = await this.ensureAgentShopId(client, boss);
    const uniqueIds = [...new Set(numberIds)].sort();
    for (const id of uniqueIds) {
      await lockOwnlineNumber(client, id);
    }
    const map = await this.loadCandidates(client, boss, uniqueIds);
    const skipped: Array<{ numberId: string; phoneNumber: string; reason: string }> = [];
    let processed = 0;
    let currentAssigned = assignedCount?.count ?? 0;

    for (const id of uniqueIds) {
      const row = map.get(id);
      if (!row) {
        skipped.push({ numberId: id, phoneNumber: id, reason: '号码不属于当前连接' });
        continue;
      }
      if (row.source_missing || row.resource_status !== 'ONLINE' || (row.resource_expires_at && row.resource_expires_at.getTime() <= Date.now())) {
        skipped.push({ numberId: row.id, phoneNumber: row.phone_number, reason: '号码离线或已过期' });
        continue;
      }
      if (row.active_lease_id || row.has_lock) {
        skipped.push({ numberId: row.id, phoneNumber: row.phone_number, reason: '号码已被占用或已分配' });
        continue;
      }
      if (currentAssigned >= boss.maxAssignedNumbers) {
        skipped.push({ numberId: row.id, phoneNumber: row.phone_number, reason: `已达到派号上限（${boss.maxAssignedNumbers}）` });
        continue;
      }

      const nowMs = Date.now();
      // Approach 2: B2B team numbers use the boss's own upstream PinClode plan directly (no extra NoonPing tier paywall).
      // SMS (SEND + bulk + AI) is always enabled; MMS follows pc_mms_supported; SIP Voice is checked live against PinClode in voice.ts.
      const tier: DuplexCapabilityCode = row.pc_mms_supported === false
        ? 'SEND'
        : row.pc_voice_supported === false
          ? 'MMS_VOICE'
          : 'VOICE';
      const endsMs = row.resource_expires_at
        ? Math.min(nowMs + MAX_PERIOD_DAYS * DAY_MS, Math.max(nowMs + 60 * 60 * 1000, row.resource_expires_at.getTime()))
        : nowMs + MAX_PERIOD_DAYS * DAY_MS;
      const periodDays = Math.max(1, Math.min(MAX_PERIOD_DAYS, Math.ceil((endsMs - nowMs) / DAY_MS)));
      const endsAt = new Date(Math.min(endsMs, nowMs + periodDays * DAY_MS));

      const { rows: [lease] } = await client.query<{ id: string; started_at: Date }>(
        `WITH instant AS (SELECT clock_timestamp() AS at)
         INSERT INTO ownline_leases(
           user_id, number_id, shop_id, initial_order_id, status, started_at, expires_at, hold_until,
           capability_tier, lease_source, assigned_by_agent_id
         )
         SELECT $1, $2, $3, NULL, 'ACTIVE', instant.at, GREATEST(instant.at + interval '1 minute', $4::timestamptz),
           GREATEST(instant.at + interval '1 minute', $4::timestamptz), $5, 'TEAM_ASSIGN', $6
         FROM instant
         RETURNING id, started_at`,
        [memberUserId, row.id, shopId, endsAt, tier, boss.agentId],
      );
      await client.query(
        `INSERT INTO ownline_lease_periods(lease_id, number_id, user_id, order_id, days, starts_at, ends_at)
         VALUES($1, $2, $3, NULL, $4, $5, LEAST($5::timestamptz + $4::int * interval '24 hours', GREATEST($5::timestamptz + interval '1 minute', $6::timestamptz)))`,
        [lease!.id, row.id, memberUserId, periodDays, lease!.started_at, endsAt],
      );
      processed += 1;
      currentAssigned += 1;
    }

    return { processed, skipped };
  }

  private async revokeTx(client: PoolClient, boss: BossContext, numberIds: string[]): Promise<DuplexTeamAssignResult> {
    const uniqueIds = [...new Set(numberIds)].sort();
    for (const id of uniqueIds) {
      await lockOwnlineNumber(client, id);
    }
    const { rows } = await client.query<{
      lease_id: string; number_id: string; phone_number: string; capability_tier: DuplexCapabilityCode;
    }>(
      `SELECT l.id AS lease_id, l.number_id, n.phone_number, l.capability_tier
        FROM ownline_leases l
        JOIN phone_numbers n ON n.id=l.number_id
        WHERE l.number_id=ANY($1::uuid[])
          AND l.assigned_by_agent_id=$2
          AND l.lease_source='TEAM_ASSIGN'
          AND l.status IN ('ACTIVE','HELD')
        FOR UPDATE OF l`,
      [uniqueIds, boss.agentId],
    );
    const foundByNumber = new Map(rows.map(r => [r.number_id, r]));
    const skipped: Array<{ numberId: string; phoneNumber: string; reason: string }> = [];
    let processed = 0;

    for (const id of uniqueIds) {
      const target = foundByNumber.get(id);
      if (!target) {
        skipped.push({ numberId: id, phoneNumber: id, reason: '号码当前未处于团队派发状态' });
        continue;
      }
      await client.query(
        `DELETE FROM ownline_lease_periods WHERE lease_id=$1 AND starts_at >= clock_timestamp()`,
        [target.lease_id],
      );
      await client.query(
        `UPDATE ownline_lease_periods
          SET ends_at = GREATEST(starts_at + interval '1 millisecond', LEAST(ends_at, clock_timestamp()))
          WHERE lease_id=$1 AND ends_at > clock_timestamp()`,
        [target.lease_id],
      );
      await client.query(
        `UPDATE ownline_leases
          SET status='RELEASED',
              released_at=clock_timestamp(),
              sip_revoke_retry_at=now(),
              updated_at=now()
          WHERE id=$1`,
        [target.lease_id],
      );
      await client.query(
        `UPDATE duplex_batch_jobs
          SET status='CANCELLED', last_error='NUMBER_REVOKED_BY_TEAM', completed_at=now(), updated_at=now()
          WHERE lease_id=$1 AND status IN ('RUNNING','PAUSED')`,
        [target.lease_id],
      );
      processed += 1;
    }
    return { processed, skipped };
  }

  async assignNumbers(user: AgentIdentity, input: DuplexTeamAssignInput): Promise<DuplexTeamAssignResult> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      let targetIds = input.numberIds ?? [];
      if (input.randomCount !== undefined) {
        const requireMms = input.minCapability ? includesCapability(input.minCapability, 'MMS') : false;
        const requireVoice = input.minCapability === 'VOICE';
        const { rows } = await client.query<{ id: string }>(
          `SELECT n.id
            FROM phone_numbers n
            LEFT JOIN ownline_leases l ON l.number_id=n.id AND l.status IN ('ACTIVE','HELD')
            LEFT JOIN ownline_number_locks lk ON lk.number_id=n.id AND lk.expires_at>now()
            WHERE n.upstream_account_id=$1
              AND NOT n.source_missing AND n.resource_status='ONLINE'
              AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now())
              AND l.id IS NULL AND lk.number_id IS NULL
              AND ($2::text IS NULL OR substring(n.phone_number FROM 3 FOR 3)=$2)
              AND ($3::boolean = false OR n.pc_mms_supported IS TRUE)
              AND ($4::boolean = false OR n.pc_voice_supported IS NOT FALSE)
            ORDER BY (n.pc_mms_supported IS TRUE) DESC, n.phone_number ASC
            LIMIT $5`,
          [boss.connectionId, input.area ?? null, requireMms, requireVoice, input.randomCount],
        );
        targetIds = rows.map(r => r.id);
        if (targetIds.length === 0) {
          throw new ApiFailure(409, 'NO_AVAILABLE_NUMBERS', '当前没有符合条件的未分配号码');
        }
      }
      return this.assignTx(client, boss, input.memberUserId, targetIds);
    });
  }

  async revokeNumbers(user: AgentIdentity, input: DuplexTeamRevokeInput): Promise<DuplexTeamAssignResult> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      return this.revokeTx(client, boss, input.numberIds);
    });
  }

  async reassignNumbers(user: AgentIdentity, input: DuplexTeamReassignInput): Promise<DuplexTeamAssignResult> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      await this.revokeTx(client, boss, input.numberIds);
      return this.assignTx(client, boss, input.toMemberUserId, input.numberIds);
    });
  }

  async adminListTeams(query: DuplexAdminTeamsQuery = {}): Promise<{ items: DuplexAdminTeam[] }> {
    this.requireSite();
    const zone = this.environment.values.OWNLINE_TIME_ZONE;
    const search = query.search?.trim() || null;
    const enabledFilter = query.enabled === 'true' ? true : query.enabled === 'false' ? false : null;
    const { rows } = await this.db.query<{
      agent_id: string;
      agent_name: string;
      boss_user_id: string;
      boss_account_status: 'ACTIVE' | 'DISABLED';
      is_official_shop_owner: boolean;
      team_name: string | null;
      enabled: boolean | null;
      max_members: number | null;
      max_assigned_numbers: number | null;
      connection_status: string | null;
      wallet_points: number;
      total_numbers: number;
      assigned_numbers: number;
      entitled_numbers: number;
      member_count: number;
      outbound_today: number;
      updated_at: Date | null;
    }>(
      `WITH latest_conn AS (
          SELECT DISTINCT ON (a.agent_id) a.agent_id, a.id AS connection_id, a.auth_status
          FROM upstream_accounts a
          WHERE a.storefront_id='duplex' AND a.owner_kind='AGENT' AND NOT a.historical_only
            AND a.connection_purpose IS DISTINCT FROM 'USIMBOX_HOSTING'
            AND a.connection_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL'
          ORDER BY a.agent_id, a.created_at DESC, a.id
        ),
        official_agents AS (
          SELECT DISTINCT s.agent_id
          FROM shops s
          WHERE s.site_id='duplex' AND s.kind='OFFICIAL' AND s.status='ACTIVE'
        ),
        num_stats AS (
          SELECT n.upstream_account_id AS connection_id, count(*)::int AS total_numbers
          FROM phone_numbers n
          JOIN latest_conn lc ON lc.connection_id=n.upstream_account_id
          WHERE NOT n.source_missing
          GROUP BY n.upstream_account_id
        ),
        lease_stats AS (
          SELECT l.assigned_by_agent_id AS agent_id, count(*)::int AS assigned_numbers
          FROM ownline_leases l
          WHERE l.lease_source='TEAM_ASSIGN' AND l.status='ACTIVE' AND l.expires_at>now()
            AND l.assigned_by_agent_id IS NOT NULL
          GROUP BY l.assigned_by_agent_id
        ),
        ent_stats AS (
          SELECT ent.agent_id, count(*)::int AS entitled_numbers
          FROM duplex_number_entitlements ent
          WHERE ent.expires_at>now() AND ent.capability_tier<>'RECEIVE'
          GROUP BY ent.agent_id
        ),
        member_stats AS (
          SELECT tm.agent_id, count(*)::int AS member_count
          FROM duplex_team_members tm
          GROUP BY tm.agent_id
        ),
        outbound_stats AS (
          SELECT o.connection_id, count(*)::int AS outbound_today
          FROM duplex_outbound_messages o
          JOIN latest_conn lc ON lc.connection_id=o.connection_id
          WHERE o.created_at >= ((now() AT TIME ZONE $1)::date::timestamp AT TIME ZONE $1)
            AND o.created_at < (((now() AT TIME ZONE $1)::date + 1)::timestamp AT TIME ZONE $1)
          GROUP BY o.connection_id
        )
        SELECT g.id AS agent_id, g.name AS agent_name,
          u.id AS boss_user_id, u.account_status AS boss_account_status,
          (oa.agent_id IS NOT NULL) AS is_official_shop_owner,
          ts.team_name, ts.enabled, ts.max_members, ts.max_assigned_numbers, ts.updated_at,
          lc.auth_status AS connection_status,
          COALESCE(pa.available_points, 0)::int AS wallet_points,
          COALESCE(ns.total_numbers, 0)::int AS total_numbers,
          COALESCE(ls.assigned_numbers, 0)::int AS assigned_numbers,
          COALESCE(es.entitled_numbers, 0)::int AS entitled_numbers,
          COALESCE(ms.member_count, 0)::int AS member_count,
          COALESCE(os.outbound_today, 0)::int AS outbound_today
        FROM agents g
        JOIN users u ON u.id=g.user_id AND u.auth_kind='PINCLODE'
        JOIN latest_conn lc ON lc.agent_id=g.id
        LEFT JOIN official_agents oa ON oa.agent_id=g.id
        LEFT JOIN duplex_team_settings ts ON ts.agent_id=g.id
        LEFT JOIN point_accounts pa ON pa.user_id=u.id
        LEFT JOIN num_stats ns ON ns.connection_id=lc.connection_id
        LEFT JOIN lease_stats ls ON ls.agent_id=g.id
        LEFT JOIN ent_stats es ON es.agent_id=g.id
        LEFT JOIN member_stats ms ON ms.agent_id=g.id
        LEFT JOIN outbound_stats os ON os.connection_id=lc.connection_id
        WHERE g.status='ACTIVE'
          AND ($2::text IS NULL
            OR strpos(lower(g.name), lower($2)) > 0
            OR strpos(lower(COALESCE(ts.team_name, '')), lower($2)) > 0
            OR strpos(g.id::text, lower($2)) > 0)
          AND ($3::boolean IS NULL OR COALESCE(ts.enabled, true) = $3)
        ORDER BY COALESCE(ns.total_numbers, 0) DESC, g.name ASC`,
      [zone, search, enabledFilter],
    );
    return {
      items: rows.map(r => ({
        agentId: r.agent_id,
        agentName: r.agent_name,
        bossUserId: r.boss_user_id,
        bossAccountStatus: r.boss_account_status === 'DISABLED' ? 'DISABLED' : 'ACTIVE',
        isOfficialShopOwner: r.is_official_shop_owner,
        teamName: r.team_name?.trim() || r.agent_name,
        enabled: r.enabled !== false,
        maxMembers: r.max_members ?? 50,
        maxAssignedNumbers: r.max_assigned_numbers ?? 1000,
        connectionStatus: r.connection_status,
        walletPoints: r.wallet_points,
        totalNumbers: r.total_numbers,
        assignedNumbers: r.assigned_numbers,
        entitledNumbers: r.entitled_numbers,
        memberCount: r.member_count,
        outboundToday: r.outbound_today,
        updatedAt: r.updated_at?.toISOString() ?? null,
      })),
    };
  }

  async adminUpdateTeam(actorId: string, agentId: string, input: DuplexAdminTeamUpdateInput): Promise<DuplexAdminTeam> {
    this.requireSite();
    await this.db.transaction(async client => {
      const { rows: [agent] } = await client.query<{ id: string; name: string; boss_status: string }>(
        `SELECT g.id, g.name, u.account_status AS boss_status
          FROM agents g JOIN users u ON u.id=g.user_id
          WHERE g.id=$1 AND g.status='ACTIVE' FOR UPDATE OF g`,
        [agentId],
      );
      if (!agent) throw new ApiFailure(404, 'AGENT_NOT_FOUND', 'Agent not found');
      const { rows: [before] } = await client.query<{
        enabled: boolean; team_name: string | null; max_members: number; max_assigned_numbers: number;
      }>('SELECT enabled, team_name, max_members, max_assigned_numbers FROM duplex_team_settings WHERE agent_id=$1 FOR UPDATE', [agentId]);

      const nextEnabled = input.enabled ?? before?.enabled ?? true;
      if (nextEnabled && agent.boss_status !== 'ACTIVE') {
        throw new ApiFailure(409, 'USER_DISABLED', 'Unban the boss account before re-enabling the team workspace');
      }
      const nextName = input.teamName !== undefined ? input.teamName : (before?.team_name ?? agent.name);
      const nextMaxMembers = input.maxMembers ?? before?.max_members ?? 50;
      const nextMaxAssigned = input.maxAssignedNumbers ?? before?.max_assigned_numbers ?? 1000;

      await client.query(
        `INSERT INTO duplex_team_settings(agent_id, enabled, team_name, max_members, max_assigned_numbers, updated_by, updated_at)
          VALUES($1, $2, $3, $4, $5, $6, now())
          ON CONFLICT(agent_id) DO UPDATE SET
            enabled=EXCLUDED.enabled,
            team_name=EXCLUDED.team_name,
            max_members=EXCLUDED.max_members,
            max_assigned_numbers=EXCLUDED.max_assigned_numbers,
            updated_by=EXCLUDED.updated_by,
            updated_at=now()`,
        [agentId, nextEnabled, nextName, nextMaxMembers, nextMaxAssigned, actorId],
      );

      if (!nextEnabled) {
        // Kick active team member sessions, pause running batch jobs, fail pending outbound SMS, and schedule SIP revocation.
        await freezeTeamRuntime(client, agentId);
      }

      await client.query(
        `INSERT INTO admin_audit(actor_id, action, target_id, reason, before_data, after_data)
          VALUES($1, 'DUPLEX_TEAM_UPDATE', $2, $3, $4::jsonb, $5::jsonb)`,
        [
          actorId,
          agentId,
          input.reason,
          JSON.stringify(before ?? { enabled: true, team_name: agent.name, max_members: 50, max_assigned_numbers: 1000 }),
          JSON.stringify({ enabled: nextEnabled, team_name: nextName, max_members: nextMaxMembers, max_assigned_numbers: nextMaxAssigned }),
        ],
      );
    });
    const list = await this.adminListTeams();
    const updated = list.items.find(item => item.agentId === agentId);
    if (!updated) throw new ApiFailure(404, 'AGENT_NOT_FOUND', 'Agent not found');
    return updated;
  }
}

@Controller('duplex/agent/team')
@UseGuards(SessionGuard)
export class DuplexAgentTeamController {
  constructor(private readonly team: DuplexTeamService) {}

  @Get('overview')
  async overview(@Req() request: SessionRequest) {
    return { data: await this.team.overview(request.user) };
  }

  @Get('members')
  async listMembers(@Req() request: SessionRequest) {
    return { data: await this.team.listMembers(request.user) };
  }

  @Post('members')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async createMember(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexTeamMemberCreateInputSchema)) input: DuplexTeamMemberCreateInput,
  ) {
    return { data: await this.team.createMember(request.user, input) };
  }

  @Post('members/batch')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async batchCreateMembers(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexTeamMemberBatchCreateInputSchema)) input: DuplexTeamMemberBatchCreateInput,
  ) {
    return { data: await this.team.batchCreateMembers(request.user, input) };
  }

  @Patch('members/:userId')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async updateMember(
    @Req() request: SessionRequest,
    @Param('userId', uuidPipe) userId: string,
    @Body(new SchemaPipe(duplexTeamMemberUpdateInputSchema)) input: DuplexTeamMemberUpdateInput,
  ) {
    return { data: await this.team.updateMember(request.user, userId, input) };
  }

  @Post('entitlements/quote')
  async quoteEntitlements(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexTeamEntitlementQuoteInputSchema)) input: DuplexTeamEntitlementQuoteInput,
  ) {
    return { data: await this.team.quoteEntitlements(request.user, input) };
  }

  @Post('entitlements/purchase')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async purchaseEntitlements(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexTeamEntitlementPurchaseInputSchema)) input: DuplexTeamEntitlementPurchaseInput,
    @Headers('idempotency-key') key: unknown,
  ) {
    return { data: await this.team.purchaseEntitlements(request.user, input, key) };
  }

  @Get('orders')
  async listOrders(@Req() request: SessionRequest) {
    return { data: await this.team.listEntitlementOrders(request.user) };
  }

  @Post('assignments/assign')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async assign(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexTeamAssignInputSchema)) input: DuplexTeamAssignInput,
  ) {
    return { data: await this.team.assignNumbers(request.user, input) };
  }

  @Post('assignments/revoke')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async revoke(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexTeamRevokeInputSchema)) input: DuplexTeamRevokeInput,
  ) {
    return { data: await this.team.revokeNumbers(request.user, input) };
  }

  @Post('assignments/reassign')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async reassign(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexTeamReassignInputSchema)) input: DuplexTeamReassignInput,
  ) {
    return { data: await this.team.reassignNumbers(request.user, input) };
  }
}

@Controller('duplex/admin/teams')
@UseGuards(SessionGuard, AdminGuard)
export class DuplexAdminTeamController {
  constructor(private readonly team: DuplexTeamService) {}

  @Get()
  async list(@Query(new SchemaPipe(duplexAdminTeamsQuerySchema)) query: DuplexAdminTeamsQuery) {
    return { data: await this.team.adminListTeams(query) };
  }

  @Patch(':agentId')
  async update(
    @Req() request: SessionRequest,
    @Param('agentId', uuidPipe) agentId: string,
    @Body(new SchemaPipe(duplexAdminTeamUpdateInputSchema)) input: DuplexAdminTeamUpdateInput,
  ) {
    return { data: await this.team.adminUpdateTeam(request.user.id, agentId, input) };
  }
}
