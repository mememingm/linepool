import { Body, Controller, Get, HttpCode, Injectable, Post, Put, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AdminGuard } from '../administration.js';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';

export type OfficialTeamAiPolicy = 'DISABLED' | 'COPILOT_ONLY' | 'COPILOT_AND_AUTOPILOT';
export type AiUsageFeature = 'SUMMARIZE' | 'DRAFT' | 'VISION' | 'CALL_BRIEF' | 'BATCH_REPLY' | 'AUTOPILOT';

export const AI_CONSENT_VERSION = 'v1-2026-12';
const DEFAULT_MONTHLY_AI_CREDITS_CAP = 300;

export const updateAiPreferencesSchema = z.strictObject({
  copilotEnabled: z.boolean(),
  inboundPrewarmEnabled: z.boolean().optional(),
  consentAccepted: z.boolean().optional(),
  consentVersion: z.string().trim().min(2).max(40).optional(),
});

/** Rough micro-USD cost estimator per 1M tokens so AI usage & cost remain independently auditable. */
function estimateCostMicros(inputTokens: number, outputTokens: number): number {
  const safeIn = Math.max(0, Math.round(inputTokens));
  const safeOut = Math.max(0, Math.round(outputTokens));
  // Conservative baseline: $0.30 / 1M input + $0.90 / 1M output -> micros per token = 0.30 / 0.90
  return Math.max(0, Math.round(safeIn * 0.3 + safeOut * 0.9));
}

async function safeExecSavepoint(client: Pick<PoolClient, 'query'>, name: string, sql: string, params: unknown[]) {
  await client.query(`SAVEPOINT ${name}`);
  try {
    const res = await client.query(sql, params);
    await client.query(`RELEASE SAVEPOINT ${name}`);
    return res.rowCount ?? 0;
  } catch (error) {
    await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
    await client.query(`RELEASE SAVEPOINT ${name}`);
    const code = (error as { code?: string })?.code;
    if (code === '42P01' || code === '42703') return 0;
    throw error;
  }
}

/**
 * Purges ALL AI summary caches, pending AI autopilot tasks, and extracted thread memory for one lease.
 * Called on AI disable, hosting release, team freeze, and employee A->B reassignment (T20 / §7.1).
 */
export async function purgeLeaseAiContextTx(client: Pick<PoolClient, 'query'>, leaseId: string): Promise<{
  deletedSummaries: number;
  skippedTasks: number;
  wipedThreads: number;
}> {
  const deletedSummaries = await safeExecSavepoint(
    client,
    'duplex_purge_ai_lease_sum',
    'DELETE FROM duplex_copilot_summary_cache WHERE lease_id = $1',
    [leaseId],
  );
  const skippedTasks = await safeExecSavepoint(
    client,
    'duplex_purge_ai_lease_tasks',
    `UPDATE duplex_autopilot_tasks SET status = 'SKIPPED'
      WHERE lease_id = $1 AND status IN ('PENDING', 'CLAIMED')`,
    [leaseId],
  );
  await safeExecSavepoint(
    client,
    'duplex_purge_ai_lease_cfg',
    `UPDATE duplex_autopilot_line_configs SET mode = 'OFF', updated_at = now() WHERE lease_id = $1`,
    [leaseId],
  );
  const wipedThreads = await safeExecSavepoint(
    client,
    'duplex_purge_ai_lease_threads',
    `UPDATE duplex_autopilot_threads
        SET extracted_facts = '{}'::jsonb,
            last_reply_zh = NULL,
            last_ai_reason_zh = NULL,
            recent_sent_shingles = '[]'::jsonb,
            human_takeover = true,
            human_takeover_at = COALESCE(human_takeover_at, now()),
            updated_at = now()
      WHERE lease_id = $1`,
    [leaseId],
  );
  return { deletedSummaries, skippedTasks, wipedThreads };
}

/** Purges ALL AI summary caches, tasks, and extracted thread memory across every lease owned by a user. */
export async function purgeUserAiContextTx(client: Pick<PoolClient, 'query'>, userId: string): Promise<{
  deletedSummaries: number;
  skippedTasks: number;
  wipedThreads: number;
}> {
  const deletedSummaries = await safeExecSavepoint(
    client,
    'duplex_purge_ai_user_sum',
    `DELETE FROM duplex_copilot_summary_cache
      WHERE lease_id IN (SELECT id FROM ownline_leases WHERE user_id = $1)`,
    [userId],
  );
  const skippedTasks = await safeExecSavepoint(
    client,
    'duplex_purge_ai_user_tasks',
    `UPDATE duplex_autopilot_tasks t SET status = 'SKIPPED'
       FROM ownline_leases l
      WHERE t.lease_id = l.id AND l.user_id = $1 AND t.status IN ('PENDING', 'CLAIMED')`,
    [userId],
  );
  await safeExecSavepoint(
    client,
    'duplex_purge_ai_user_cfg',
    `UPDATE duplex_autopilot_line_configs lc SET mode = 'OFF', updated_at = now()
       FROM ownline_leases l
      WHERE lc.lease_id = l.id AND l.user_id = $1`,
    [userId],
  );
  const wipedThreads = await safeExecSavepoint(
    client,
    'duplex_purge_ai_user_threads',
    `UPDATE duplex_autopilot_threads th
        SET extracted_facts = '{}'::jsonb,
            last_reply_zh = NULL,
            last_ai_reason_zh = NULL,
            recent_sent_shingles = '[]'::jsonb,
            human_takeover = true,
            human_takeover_at = COALESCE(th.human_takeover_at, now()),
            updated_at = now()
       FROM ownline_leases l
      WHERE th.lease_id = l.id AND l.user_id = $1`,
    [userId],
  );
  return { deletedSummaries, skippedTasks, wipedThreads };
}

/**
 * Phase 3 AI Value-Add Governance & Retention Cleanup Service (T20 / §7.1).
 *
 * Hard boundaries:
 * - AI is OFF by default (`duplex_ai_preferences.copilot_enabled = false`, `duplex_official_teams.ai_policy = 'DISABLED'`).
 * - No SMS/MMS content may be transmitted to any external LLM unless BOTH global site setting, user opt-in,
 *   and (for team members) team AI policy allow it AND monthly quota is available.
 * - Disabling AI, freezing a team, releasing hosting, or reassigning a line immediately purges AI caches & context.
 */
@Injectable()
export class DuplexAiGovernanceService {
  private readonly cacheEvictors: Array<(scope: { leaseId?: string; userId?: string }) => void> = [];

  constructor(private readonly db: Database, private readonly environment: Environment) {}

  registerCacheEvictor(fn: (scope: { leaseId?: string; userId?: string }) => void) {
    this.cacheEvictors.push(fn);
  }

  evictCache(scope: { leaseId?: string; userId?: string }) {
    for (const fn of this.cacheEvictors) {
      try { fn(scope); } catch { /* ignore */ }
    }
  }

  private notifyEvict(scope: { leaseId?: string; userId?: string }) {
    this.evictCache(scope);
  }

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  async getPreferences(userId: string) {
    this.requireSite();
    const { rows: [pref] } = await this.db.query<{
      copilot_enabled: boolean;
      inbound_prewarm_enabled: boolean;
      monthly_ai_credits_cap: number;
      consent_version: string | null;
      consented_at: Date | null;
      revoked_at: Date | null;
      updated_at: Date;
    }>(
      `SELECT copilot_enabled, inbound_prewarm_enabled, monthly_ai_credits_cap,
              consent_version, consented_at, revoked_at, updated_at
         FROM duplex_ai_preferences WHERE user_id = $1`,
      [userId],
    );
    const { rows: [team] } = await this.db.query<{
      team_id: string; team_status: string; member_status: string; ai_policy: OfficialTeamAiPolicy;
    }>(
      `SELECT ot.id AS team_id, ot.status AS team_status, otm.member_status, ot.ai_policy
         FROM duplex_official_team_members otm
         JOIN duplex_official_teams ot ON ot.id = otm.team_id
        WHERE otm.user_id = $1 LIMIT 1`,
      [userId],
    );
    const { rows: [usage] } = await this.db.query<{
      calls: number; input_tokens: number; output_tokens: number; cost_micros: number; filtered_sensitive: number;
    }>(
      `SELECT count(*)::int AS calls,
              COALESCE(sum(input_tokens), 0)::int AS input_tokens,
              COALESCE(sum(output_tokens), 0)::int AS output_tokens,
              COALESCE(sum(estimated_cost_micros), 0)::int AS cost_micros,
              COALESCE(sum(filtered_sensitive_count), 0)::int AS filtered_sensitive
         FROM duplex_ai_usage_ledger
        WHERE user_id = $1 AND created_at >= date_trunc('month', now())`,
      [userId],
    );
    const { rows: [site] } = await this.db.query<{ copilot_enabled: boolean }>(
      'SELECT copilot_enabled FROM duplex_site_settings WHERE id = 1',
    );
    const siteEnabled = site?.copilot_enabled !== false;
    const copilotEnabled = Boolean(pref?.copilot_enabled);
    const teamAiAllowed = !team || (team.team_status === 'ACTIVE' && team.member_status === 'ACTIVE' && team.ai_policy !== 'DISABLED');
    return {
      siteCopilotEnabled: siteEnabled,
      copilotEnabled,
      inboundPrewarmEnabled: copilotEnabled && Boolean(pref?.inbound_prewarm_enabled),
      monthlyAiCreditsCap: pref?.monthly_ai_credits_cap ?? DEFAULT_MONTHLY_AI_CREDITS_CAP,
      monthlyUsage: {
        calls: usage?.calls ?? 0,
        inputTokens: usage?.input_tokens ?? 0,
        outputTokens: usage?.output_tokens ?? 0,
        estimatedCostMicros: usage?.cost_micros ?? 0,
        filteredSensitiveCount: usage?.filtered_sensitive ?? 0,
      },
      consentVersion: pref?.consent_version ?? null,
      latestConsentVersion: AI_CONSENT_VERSION,
      consentedAt: pref?.consented_at?.toISOString() ?? null,
      revokedAt: pref?.revoked_at?.toISOString() ?? null,
      teamId: team?.team_id ?? null,
      teamAiPolicy: team?.ai_policy ?? null,
      teamAiAllowed,
      effectiveCopilotAllowed: siteEnabled && copilotEnabled && teamAiAllowed,
      retentionPolicy: {
        smsDays: this.environment.values.OWNLINE_SMS_RETENTION_DAYS,
        mmsMediaDays: 7,
        aiSummaryCacheDays: 7,
        aiThreadMemoryDays: 30,
        auditLogsAppendOnly: true,
      },
    };
  }

  async updatePreferences(userId: string, input: z.infer<typeof updateAiPreferencesSchema>) {
    this.requireSite();
    if (input.copilotEnabled && input.consentAccepted !== true) {
      throw new ApiFailure(400, 'AI_CONSENT_REQUIRED', '开启 AI 助手前需明确勾选同意 AI 数据处理与敏感码过滤说明');
    }
    const purged = await this.db.transaction(async client => {
      const nextPrewarm = input.copilotEnabled ? Boolean(input.inboundPrewarmEnabled) : false;
      const version = input.consentVersion ?? AI_CONSENT_VERSION;
      await client.query(
        `INSERT INTO duplex_ai_preferences(
           user_id, copilot_enabled, inbound_prewarm_enabled, consent_version, consented_at, revoked_at, updated_at
         ) VALUES(
           $1, $2, $3,
           CASE WHEN $2::boolean THEN $4 ELSE NULL END,
           CASE WHEN $2::boolean THEN now() ELSE NULL END,
           CASE WHEN $2::boolean THEN NULL ELSE now() END,
           now()
         )
         ON CONFLICT(user_id) DO UPDATE SET
           copilot_enabled = EXCLUDED.copilot_enabled,
           inbound_prewarm_enabled = EXCLUDED.inbound_prewarm_enabled,
           consent_version = CASE WHEN EXCLUDED.copilot_enabled THEN $4 ELSE duplex_ai_preferences.consent_version END,
           consented_at = CASE WHEN EXCLUDED.copilot_enabled THEN now() ELSE duplex_ai_preferences.consented_at END,
           revoked_at = CASE WHEN EXCLUDED.copilot_enabled THEN NULL ELSE now() END,
           updated_at = now()`,
        [userId, input.copilotEnabled, nextPrewarm, version],
      );
      if (!input.copilotEnabled) {
        return purgeUserAiContextTx(client, userId);
      }
      return null;
    });
    if (!input.copilotEnabled) {
      this.notifyEvict({ userId });
    }
    const prefs = await this.getPreferences(userId);
    return { ...prefs, purged };
  }

  /** User-triggered immediate purge of all cached AI summaries and thread memory. */
  async clearMyContext(userId: string) {
    this.requireSite();
    const purged = await this.db.transaction(client => purgeUserAiContextTx(client, userId));
    this.notifyEvict({ userId });
    return { purged };
  }

  /**
   * Hard pre-LLM authorization gate called by DuplexCopilotService before ANY model invocation.
   * Default OFF: throws 403 AI_NOT_ENABLED / 403 TEAM_AI_DISABLED / 409 LEASE_NOT_ACTIVE / 429 AI_MONTHLY_QUOTA_EXCEEDED.
   * Returns `{ teamId, remainingBudget }` so batch operations strictly cap LLM calls without overshooting quotas.
   */
  async assertCopilotAllowed(
    userId: string,
    leaseId: string,
    opts: { requireInboundPrewarm?: boolean } = {},
  ): Promise<{ teamId: string | null; remainingBudget: number }> {
    this.requireSite();
    const { rows: [pref] } = await this.db.query<{
      copilot_enabled: boolean; inbound_prewarm_enabled: boolean; monthly_ai_credits_cap: number;
    }>(
      'SELECT copilot_enabled, inbound_prewarm_enabled, monthly_ai_credits_cap FROM duplex_ai_preferences WHERE user_id = $1',
      [userId],
    );
    if (!pref?.copilot_enabled) {
      throw new ApiFailure(403, 'AI_NOT_ENABLED', 'AI 助手默认关闭，请先开启并同意 AI 数据处理说明后再使用');
    }
    if (opts.requireInboundPrewarm && !pref.inbound_prewarm_enabled) {
      throw new ApiFailure(403, 'AI_PREWARM_DISABLED', '用户未开启入站摘要预热');
    }
    // Verify the lease itself is ACTIVE & unexpired (released/held leases must never invoke LLMs or re-populate caches).
    const { rows: [leaseRow] } = await this.db.query<{
      active: boolean;
      team_id: string | null;
      team_status: string | null;
      ai_policy: OfficialTeamAiPolicy | null;
      ai_daily_budget: number | null;
      member_status: string | null;
    }>(
      `SELECT (l.status = 'ACTIVE' AND l.expires_at > now()) AS active,
              ot.id AS team_id, ot.status AS team_status, ot.ai_policy, ot.ai_daily_budget,
              otm.member_status
         FROM ownline_leases l
         LEFT JOIN duplex_official_teams ot ON ot.id = l.official_team_id
         LEFT JOIN duplex_official_team_members otm ON otm.team_id = ot.id AND otm.user_id = $1
        WHERE l.id = $2 AND l.user_id = $1`,
      [userId, leaseId],
    );
    if (!leaseRow) {
      throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    }
    if (!leaseRow.active) {
      throw new ApiFailure(409, 'LEASE_NOT_ACTIVE', 'Lease is not active');
    }
    let teamRemaining = Number.MAX_SAFE_INTEGER;
    if (leaseRow.team_id) {
      if (leaseRow.team_status !== 'ACTIVE' || leaseRow.member_status !== 'ACTIVE') {
        throw new ApiFailure(403, 'TEAM_SUSPENDED', '团队或成员已冻结，不可使用 AI 功能');
      }
      if (leaseRow.ai_policy === 'DISABLED') {
        throw new ApiFailure(403, 'TEAM_AI_DISABLED', '当前团队未开启 AI 助手权限，请联系团队管理员');
      }
      const { rows: [teamDaily] } = await this.db.query<{ calls: number }>(
        `SELECT count(*)::int AS calls FROM duplex_ai_usage_ledger
          WHERE team_id = $1 AND created_at >= date_trunc('day', now())`,
        [leaseRow.team_id],
      );
      teamRemaining = (leaseRow.ai_daily_budget ?? 0) - (teamDaily?.calls ?? 0);
      if (teamRemaining <= 0) {
        throw new ApiFailure(429, 'TEAM_AI_DAILY_BUDGET_EXCEEDED', '团队今日 AI 调用额度已达上限');
      }
    }
    const { rows: [monthUsage] } = await this.db.query<{ calls: number }>(
      `SELECT count(*)::int AS calls FROM duplex_ai_usage_ledger
        WHERE user_id = $1 AND created_at >= date_trunc('month', now())`,
      [userId],
    );
    const userRemaining = pref.monthly_ai_credits_cap - (monthUsage?.calls ?? 0);
    if (userRemaining <= 0) {
      throw new ApiFailure(429, 'AI_MONTHLY_QUOTA_EXCEEDED', '本月 AI 额度已用完，请下月重置或升级额度');
    }
    return { teamId: leaseRow.team_id ?? null, remainingBudget: Math.min(userRemaining, teamRemaining) };
  }

  async isInboundPrewarmAllowed(userId: string, leaseId: string): Promise<boolean> {
    try {
      await this.assertCopilotAllowed(userId, leaseId, { requireInboundPrewarm: true });
      return true;
    } catch {
      return false;
    }
  }

  /** Appends an immutable AI usage/cost record (NEVER stores raw SMS/MMS body). */
  async recordUsage(input: {
    userId: string;
    teamId: string | null;
    leaseId: string | null;
    feature: AiUsageFeature;
    model: string;
    inputTokens: number;
    outputTokens: number;
    filteredSensitiveCount: number;
  }): Promise<void> {
    if (this.environment.siteId !== 'duplex') return;
    try {
      await this.db.query(
        `INSERT INTO duplex_ai_usage_ledger(
           user_id, team_id, lease_id, feature, model,
           input_tokens, output_tokens, estimated_cost_micros, filtered_sensitive_count
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          input.userId,
          input.teamId,
          input.leaseId,
          input.feature,
          input.model.slice(0, 80),
          Math.max(0, Math.round(input.inputTokens)),
          Math.max(0, Math.round(input.outputTokens)),
          estimateCostMicros(input.inputTokens, input.outputTokens),
          Math.max(0, Math.round(input.filteredSensitiveCount)),
        ],
      );
    } catch {
      // Usage ledger write failure must not break an already completed AI response.
    }
  }

  async adminUsageSummary() {
    this.requireSite();
    const { rows: byFeature } = await this.db.query<{
      feature: AiUsageFeature; calls: number; input_tokens: number; output_tokens: number;
      estimated_cost_micros: number; filtered_sensitive_count: number;
    }>(
      `SELECT feature, count(*)::int AS calls,
              COALESCE(sum(input_tokens), 0)::int AS input_tokens,
              COALESCE(sum(output_tokens), 0)::int AS output_tokens,
              COALESCE(sum(estimated_cost_micros), 0)::int AS estimated_cost_micros,
              COALESCE(sum(filtered_sensitive_count), 0)::int AS filtered_sensitive_count
         FROM duplex_ai_usage_ledger
        WHERE created_at >= now() - interval '30 days'
        GROUP BY feature ORDER BY feature`,
    );
    const { rows: [counts] } = await this.db.query<{ opted_in_users: number; enabled_teams: number; cached_summaries: number }>(
      `SELECT
         (SELECT count(*)::int FROM duplex_ai_preferences WHERE copilot_enabled) AS opted_in_users,
         (SELECT count(*)::int FROM duplex_official_teams WHERE ai_policy <> 'DISABLED') AS enabled_teams,
         (SELECT count(*)::int FROM duplex_copilot_summary_cache) AS cached_summaries`,
    );
    return {
      windowDays: 30,
      optedInUsers: counts?.opted_in_users ?? 0,
      enabledTeams: counts?.enabled_teams ?? 0,
      cachedSummaries: counts?.cached_summaries ?? 0,
      byFeature: byFeature.map(r => ({
        feature: r.feature,
        calls: r.calls,
        inputTokens: r.input_tokens,
        outputTokens: r.output_tokens,
        estimatedCostMicros: r.estimated_cost_micros,
        filteredSensitiveCount: r.filtered_sensitive_count,
      })),
    };
  }
}

@Controller('duplex/ai')
@UseGuards(SessionGuard)
export class DuplexAiGovernanceController {
  constructor(private readonly ai: DuplexAiGovernanceService) {}

  @Get('preferences')
  async preferences(@Req() request: SessionRequest) {
    return { data: await this.ai.getPreferences(request.user.id) };
  }

  @Put('preferences')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async updatePreferences(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(updateAiPreferencesSchema)) input: z.infer<typeof updateAiPreferencesSchema>,
  ) {
    return { data: await this.ai.updatePreferences(request.user.id, input) };
  }

  @Post('clear-context')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async clearContext(@Req() request: SessionRequest) {
    return { data: await this.ai.clearMyContext(request.user.id) };
  }
}

@Controller('duplex/admin/ai')
@UseGuards(SessionGuard, AdminGuard)
export class DuplexAdminAiGovernanceController {
  constructor(private readonly ai: DuplexAiGovernanceService) {}

  @Get('usage')
  async usage() {
    return { data: await this.ai.adminUsageSummary() };
  }
}
