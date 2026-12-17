import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type {
  DuplexAutopilotAntiRiskConfig,
  DuplexAutopilotAuditLog,
  DuplexAutopilotBusinessMode,
  DuplexAutopilotCampaign,
  DuplexAutopilotCampaignCreateInput,
  DuplexAutopilotCampaignStatus,
  DuplexAutopilotCtaItem,
  DuplexAutopilotDncItem,
  DuplexAutopilotFaqItem,
  DuplexAutopilotLeadsImportInput,
  DuplexAutopilotLeadsImportResult,
  DuplexAutopilotLineBatchConfigureInput,
  DuplexAutopilotLineConfig,
  DuplexAutopilotLineMode,
  DuplexAutopilotOverview,
  DuplexAutopilotPlaybook,
  DuplexAutopilotPlaybookInput,
  DuplexAutopilotRiskProfile,
  DuplexAutopilotSettingsUpdateInput,
  DuplexAutopilotStage,
  DuplexAutopilotThread,
  DuplexAutopilotTone,
  DuplexEmployeeAutopilotStatus,
} from '@linepool/contracts/ownline';
import { Database } from '../../database.js';
import { Environment } from '../../environment.js';
import { ApiFailure } from '../../http.js';
import { computeDailyProactiveCap, resolveAntiRiskPolicy } from './anti-risk.js';
import { AutopilotTelegramAlerts } from './telegram-alerts.js';
import { resolveUsTimezone } from './us-timezones.js';

type AgentIdentity = { id: string; authKind: 'LOCAL' | 'PINCLODE'; agentId: string | null };
type BossCtx = {
  userId: string;
  agentId: string;
  teamName: string;
  enabled: boolean;
  killSwitch: boolean;
  dailyBudget: number;
  alertTelegramChatId: string | null;
};

function normalizeUsE164(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10 && /^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1') && /^[2-9]\d{2}[2-9]\d{6}$/.test(digits.slice(1))) return `+${digits}`;
  return null;
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function asFaqArray(v: unknown): DuplexAutopilotFaqItem[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is DuplexAutopilotFaqItem =>
    Boolean(x && typeof x === 'object' && typeof (x as Record<string, unknown>).q === 'string' && typeof (x as Record<string, unknown>).a === 'string'));
}

function asCtaArray(v: unknown): DuplexAutopilotCtaItem[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is DuplexAutopilotCtaItem =>
    Boolean(x && typeof x === 'object' && typeof (x as Record<string, unknown>).label === 'string' && typeof (x as Record<string, unknown>).value === 'string'))
    .map(x => ({ label: x.label, value: x.value, weight: typeof x.weight === 'number' ? Math.max(1, Math.round(x.weight)) : 1 }));
}

@Injectable()
export class DuplexAutopilotService {
  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    private readonly tg: AutopilotTelegramAlerts,
  ) {}

  private requireDuplex() {
    if (this.environment.siteId !== 'duplex') {
      throw new ApiFailure(404, 'NOT_FOUND', 'Autopilot is only available on NoonPing');
    }
  }

  private async resolveBoss(client: PoolClient, user: AgentIdentity, requireEnabled = true): Promise<BossCtx> {
    this.requireDuplex();
    if (user.authKind !== 'PINCLODE' || !user.agentId) {
      throw new ApiFailure(403, 'PINCLODE_AGENT_REQUIRED', 'AI Autopilot is exclusively available to B2B team workspaces');
    }
    const { rows: [row] } = await client.query<{
      agent_id: string;
      agent_name: string;
      team_name: string | null;
      enabled: boolean | null;
      autopilot_kill_switch: boolean | null;
      autopilot_daily_budget: number | null;
      alert_telegram_chat_id: string | null;
    }>(
      `SELECT ag.id AS agent_id, ag.name AS agent_name,
              ts.team_name, ts.enabled, ts.autopilot_kill_switch, ts.autopilot_daily_budget, ts.alert_telegram_chat_id
         FROM agents ag
         LEFT JOIN duplex_team_settings ts ON ts.agent_id=ag.id
        WHERE ag.id=$1`,
      [user.agentId],
    );
    if (!row) throw new ApiFailure(404, 'AGENT_NOT_FOUND', 'Team workspace not found');
    const enabled = row.enabled ?? true;
    if (requireEnabled && !enabled) {
      throw new ApiFailure(403, 'TEAM_SUSPENDED', 'Your team workspace is currently suspended');
    }
    return {
      userId: user.id,
      agentId: row.agent_id,
      teamName: row.team_name?.trim() || row.agent_name,
      enabled,
      killSwitch: row.autopilot_kill_switch ?? false,
      dailyBudget: row.autopilot_daily_budget ?? 2000,
      alertTelegramChatId: row.alert_telegram_chat_id ?? null,
    };
  }

  // ---------------------------------------------------------------- Overview & Settings
  async overview(user: AgentIdentity): Promise<DuplexAutopilotOverview> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, false);
      const [linesQ, campsQ, tasksQ, threadsQ, dncQ, budgetQ] = await Promise.all([
        client.query<{
          autopilot_lines: number;
          circuit_open: number;
          sent_today: number;
          replies_today: number;
        }>(
          `SELECT
             count(*) FILTER (WHERE mode='AUTOPILOT')::int AS autopilot_lines,
             count(*) FILTER (WHERE circuit_open_until IS NOT NULL AND circuit_open_until > now())::int AS circuit_open,
             COALESCE(sum(CASE WHEN stats_day=CURRENT_DATE THEN sent_today ELSE 0 END), 0)::int AS sent_today,
             COALESCE(sum(CASE WHEN stats_day=CURRENT_DATE THEN replies_today ELSE 0 END), 0)::int AS replies_today
           FROM duplex_autopilot_line_configs WHERE agent_id=$1`,
          [boss.agentId],
        ),
        client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM duplex_autopilot_campaigns WHERE agent_id=$1 AND status='RUNNING'`,
          [boss.agentId],
        ),
        client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM duplex_autopilot_tasks WHERE agent_id=$1 AND status IN ('PENDING','CLAIMED')`,
          [boss.agentId],
        ),
        client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM duplex_autopilot_threads WHERE agent_id=$1 AND stage='HANDOFF'`,
          [boss.agentId],
        ),
        client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM duplex_dnc_numbers WHERE agent_id=$1`,
          [boss.agentId],
        ),
        client.query<{ calls: number; tokens: number }>(
          `SELECT count(*) FILTER (WHERE model_used IS NOT NULL)::int AS calls,
                  COALESCE(sum(prompt_tokens + completion_tokens), 0)::int AS tokens
             FROM duplex_autopilot_audit_logs
            WHERE agent_id=$1 AND created_at >= CURRENT_DATE`,
          [boss.agentId],
        ),
      ]);
      return {
        killSwitch: boss.killSwitch,
        dailyAiBudgetCalls: boss.dailyBudget,
        aiCallsToday: budgetQ.rows[0]?.calls ?? 0,
        tokensToday: budgetQ.rows[0]?.tokens ?? 0,
        alertTelegramChatId: boss.alertTelegramChatId,
        telegramBotConfigured: this.tg.configured,
        autopilotLineCount: linesQ.rows[0]?.autopilot_lines ?? 0,
        circuitOpenLineCount: linesQ.rows[0]?.circuit_open ?? 0,
        runningCampaignCount: campsQ.rows[0]?.cnt ?? 0,
        pendingTaskCount: tasksQ.rows[0]?.cnt ?? 0,
        sentToday: linesQ.rows[0]?.sent_today ?? 0,
        repliesToday: linesQ.rows[0]?.replies_today ?? 0,
        handoffWaitingCount: threadsQ.rows[0]?.cnt ?? 0,
        dncCount: dncQ.rows[0]?.cnt ?? 0,
      };
    });
  }

  async updateSettings(user: AgentIdentity, input: DuplexAutopilotSettingsUpdateInput): Promise<DuplexAutopilotOverview> {
    await this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      await client.query(
        `INSERT INTO duplex_team_settings(agent_id, team_name) VALUES($1, $2) ON CONFLICT (agent_id) DO NOTHING`,
        [boss.agentId, boss.teamName],
      );
      await client.query(
        `UPDATE duplex_team_settings
            SET autopilot_kill_switch = COALESCE($2, autopilot_kill_switch),
                autopilot_daily_budget = COALESCE($3, autopilot_daily_budget),
                alert_telegram_chat_id = CASE WHEN $4::boolean THEN $5 ELSE alert_telegram_chat_id END,
                updated_by = $6,
                updated_at = now()
          WHERE agent_id=$1`,
        [
          boss.agentId,
          input.killSwitch ?? null,
          input.dailyAiBudgetCalls ?? null,
          input.alertTelegramChatId !== undefined,
          input.alertTelegramChatId ?? null,
          boss.userId,
        ],
      );
      if (input.killSwitch === true) {
        await client.query(
          `UPDATE duplex_autopilot_tasks SET status='SKIPPED', last_error='老板触发全局 AI 急停开关', updated_at=now()
            WHERE agent_id=$1 AND status='PENDING'`,
          [boss.agentId],
        );
      }
    });
    return this.overview(user);
  }

  async sendTestTelegram(user: AgentIdentity): Promise<{ ok: true }> {
    const boss = await this.db.transaction(client => this.resolveBoss(client, user, false));
    if (!boss.alertTelegramChatId) {
      throw new ApiFailure(400, 'TELEGRAM_CHAT_ID_MISSING', '请先填写并保存告警 Telegram Chat ID');
    }
    try {
      await this.tg.sendText(
        boss.alertTelegramChatId,
        `✅ 【NoonPing AI 托管测试通知】\n团队：${boss.teamName}\nTelegram 实时告警链路已打通！后续聊出高意向客户或触发防风控熔断将秒级推送到此会话。`,
      );
    } catch (err) {
      throw new ApiFailure(502, 'TELEGRAM_PUSH_FAILED', err instanceof Error ? err.message : 'Telegram 推送失败');
    }
    return { ok: true };
  }

  // ---------------------------------------------------------------- Playbooks
  private mapPlaybook(r: Record<string, unknown>): DuplexAutopilotPlaybook {
    return {
      id: String(r.id),
      name: String(r.name),
      businessMode: r.business_mode as DuplexAutopilotBusinessMode,
      personaName: String(r.persona_name),
      personaRole: String(r.persona_role),
      tone: r.tone as DuplexAutopilotTone,
      productSummary: String(r.product_summary ?? ''),
      offerHighlights: asStringArray(r.offer_highlights),
      faqItems: asFaqArray(r.faq_items),
      forbiddenClaims: asStringArray(r.forbidden_claims),
      conversionGoal: String(r.conversion_goal ?? ''),
      ctaPool: asCtaArray(r.cta_pool),
      icebreakIntentZh: String(r.icebreak_intent_zh ?? ''),
      followupScheduleHours: Array.isArray(r.followup_schedule_hours) ? r.followup_schedule_hours.map(Number) : [24, 72],
      followupIntentZh: String(r.followup_intent_zh ?? ''),
      handoffIntentThreshold: Number(r.handoff_intent_threshold ?? 80),
      handoffKeywords: asStringArray(r.handoff_keywords),
      sendWindowStartHour: Number(r.send_window_start_hour ?? 9),
      sendWindowEndHour: Number(r.send_window_end_hour ?? 20),
      antiRiskProfile: r.anti_risk_profile as DuplexAutopilotRiskProfile,
      antiRiskConfig: (r.anti_risk_config ?? {}) as DuplexAutopilotAntiRiskConfig,
      enabled: Boolean(r.enabled),
      boundLineCount: Number(r.bound_line_count ?? 0),
      createdAt: (r.created_at as Date).toISOString(),
      updatedAt: (r.updated_at as Date).toISOString(),
    };
  }

  async listPlaybooks(user: AgentIdentity): Promise<{ items: DuplexAutopilotPlaybook[] }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, false);
      const { rows } = await client.query<Record<string, unknown>>(
        `SELECT p.*,
                (SELECT count(*)::int FROM duplex_autopilot_line_configs lc
                  WHERE lc.playbook_id=p.id AND lc.mode='AUTOPILOT') AS bound_line_count
           FROM duplex_autopilot_playbooks p
          WHERE p.agent_id=$1
          ORDER BY p.updated_at DESC`,
        [boss.agentId],
      );
      return { items: rows.map(r => this.mapPlaybook(r)) };
    });
  }

  async createPlaybook(user: AgentIdentity, input: DuplexAutopilotPlaybookInput): Promise<DuplexAutopilotPlaybook> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const { rows: [row] } = await client.query<Record<string, unknown>>(
        `INSERT INTO duplex_autopilot_playbooks(
           agent_id, name, business_mode, persona_name, persona_role, tone,
           product_summary, offer_highlights, faq_items, forbidden_claims,
           conversion_goal, cta_pool, icebreak_intent_zh, followup_schedule_hours,
           followup_intent_zh, handoff_intent_threshold, handoff_keywords,
           send_window_start_hour, send_window_end_hour, anti_risk_profile, anti_risk_config,
           enabled, created_by
         ) VALUES(
           $1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,
           $11,$12::jsonb,$13,$14::int[],$15,$16,$17::jsonb,$18,$19,$20,$21::jsonb,$22,$23
         ) RETURNING *`,
        [
          boss.agentId, input.name, input.businessMode, input.personaName, input.personaRole, input.tone,
          input.productSummary, JSON.stringify(input.offerHighlights), JSON.stringify(input.faqItems), JSON.stringify(input.forbiddenClaims),
          input.conversionGoal, JSON.stringify(input.ctaPool), input.icebreakIntentZh, input.followupScheduleHours,
          input.followupIntentZh, input.handoffIntentThreshold, JSON.stringify(input.handoffKeywords),
          input.sendWindowStartHour, input.sendWindowEndHour, input.antiRiskProfile, JSON.stringify(input.antiRiskConfig ?? {}),
          input.enabled, boss.userId,
        ],
      );
      return this.mapPlaybook({ ...row!, bound_line_count: 0 });
    });
  }

  async updatePlaybook(user: AgentIdentity, id: string, input: DuplexAutopilotPlaybookInput): Promise<DuplexAutopilotPlaybook> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const { rows: [row] } = await client.query<Record<string, unknown>>(
        `UPDATE duplex_autopilot_playbooks
            SET name=$3, business_mode=$4, persona_name=$5, persona_role=$6, tone=$7,
                product_summary=$8, offer_highlights=$9::jsonb, faq_items=$10::jsonb, forbidden_claims=$11::jsonb,
                conversion_goal=$12, cta_pool=$13::jsonb, icebreak_intent_zh=$14, followup_schedule_hours=$15::int[],
                followup_intent_zh=$16, handoff_intent_threshold=$17, handoff_keywords=$18::jsonb,
                send_window_start_hour=$19, send_window_end_hour=$20, anti_risk_profile=$21, anti_risk_config=$22::jsonb,
                enabled=$23, updated_at=now()
          WHERE id=$1 AND agent_id=$2
          RETURNING *`,
        [
          id, boss.agentId, input.name, input.businessMode, input.personaName, input.personaRole, input.tone,
          input.productSummary, JSON.stringify(input.offerHighlights), JSON.stringify(input.faqItems), JSON.stringify(input.forbiddenClaims),
          input.conversionGoal, JSON.stringify(input.ctaPool), input.icebreakIntentZh, input.followupScheduleHours,
          input.followupIntentZh, input.handoffIntentThreshold, JSON.stringify(input.handoffKeywords),
          input.sendWindowStartHour, input.sendWindowEndHour, input.antiRiskProfile, JSON.stringify(input.antiRiskConfig ?? {}),
          input.enabled,
        ],
      );
      if (!row) throw new ApiFailure(404, 'PLAYBOOK_NOT_FOUND', 'Playbook not found');
      return this.mapPlaybook({ ...row, bound_line_count: 0 });
    });
  }

  async deletePlaybook(user: AgentIdentity, id: string): Promise<{ ok: true }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const { rows: [running] } = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM duplex_autopilot_campaigns WHERE agent_id=$1 AND playbook_id=$2 AND status='RUNNING'`,
        [boss.agentId, id],
      );
      if ((running?.cnt ?? 0) > 0) {
        throw new ApiFailure(409, 'PLAYBOOK_IN_USE', '请先停止使用该剧本的运行中任务再删除');
      }
      await client.query(`DELETE FROM duplex_autopilot_campaigns WHERE agent_id=$1 AND playbook_id=$2`, [boss.agentId, id]);
      const res = await client.query(`DELETE FROM duplex_autopilot_playbooks WHERE id=$1 AND agent_id=$2`, [id, boss.agentId]);
      if ((res.rowCount ?? 0) === 0) throw new ApiFailure(404, 'PLAYBOOK_NOT_FOUND', 'Playbook not found');
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- Lines & Health
  async listLines(user: AgentIdentity): Promise<{ items: DuplexAutopilotLineConfig[] }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, false);
      const { rows } = await client.query<{
        lease_id: string;
        number_id: string;
        phone_number: string;
        member_user_id: string;
        member_name: string;
        member_login_id: string;
        mode: DuplexAutopilotLineMode | null;
        playbook_id: string | null;
        playbook_name: string | null;
        anti_risk_profile: DuplexAutopilotRiskProfile | null;
        anti_risk_config: unknown;
        warmup_started_at: Date | null;
        daily_proactive_cap_override: number | null;
        health_score: number | null;
        consecutive_carrier_errors: number | null;
        sent_today: number | null;
        proactive_sent_today: number | null;
        replies_today: number | null;
        opt_outs_today: number | null;
        circuit_open_until: Date | null;
        circuit_reason: string | null;
        sms_quota_remaining: number | null;
        resource_status: string | null;
        source_missing: boolean;
      }>(
        `SELECT l.id AS lease_id, l.number_id, n.phone_number,
                l.user_id AS member_user_id, u.display_name AS member_name, u.email AS member_login_id,
                lc.mode, lc.playbook_id, pb.name AS playbook_name, pb.anti_risk_profile, pb.anti_risk_config,
                lc.warmup_started_at, lc.daily_proactive_cap_override, lc.health_score, lc.consecutive_carrier_errors,
                CASE WHEN lc.stats_day=CURRENT_DATE THEN lc.sent_today ELSE 0 END AS sent_today,
                CASE WHEN lc.stats_day=CURRENT_DATE THEN lc.proactive_sent_today ELSE 0 END AS proactive_sent_today,
                CASE WHEN lc.stats_day=CURRENT_DATE THEN lc.replies_today ELSE 0 END AS replies_today,
                CASE WHEN lc.stats_day=CURRENT_DATE THEN lc.opt_outs_today ELSE 0 END AS opt_outs_today,
                lc.circuit_open_until, lc.circuit_reason, qs.remaining AS sms_quota_remaining, n.resource_status, n.source_missing
           FROM ownline_leases l
           JOIN phone_numbers n ON n.id=l.number_id
           JOIN users u ON u.id=l.user_id
           LEFT JOIN ownline_quota_snapshots qs ON qs.number_id=n.id
           LEFT JOIN duplex_autopilot_line_configs lc ON lc.lease_id=l.id
           LEFT JOIN duplex_autopilot_playbooks pb ON pb.id=lc.playbook_id
          WHERE l.assigned_by_agent_id=$1 AND l.lease_source='TEAM_ASSIGN' AND l.status='ACTIVE' AND l.expires_at>now()
          ORDER BY (lc.mode='AUTOPILOT') DESC NULLS LAST, (lc.circuit_open_until > now()) DESC NULLS LAST, n.phone_number ASC`,
        [boss.agentId],
      );
      const now = new Date();
      return {
        items: rows.map(r => {
          const warmupAt = r.warmup_started_at ?? now;
          const policy = resolveAntiRiskPolicy(r.anti_risk_profile ?? 'BALANCED', (r.anti_risk_config ?? {}) as DuplexAutopilotAntiRiskConfig);
          const { warmupDay, dailyCap } = computeDailyProactiveCap({
            warmupStartedAt: warmupAt,
            policy,
            overrideCap: r.daily_proactive_cap_override,
            carrierQuotaRemaining: r.sms_quota_remaining,
            now,
          });
          return {
            leaseId: r.lease_id,
            numberId: r.number_id,
            phoneNumber: r.phone_number,
            memberUserId: r.member_user_id,
            memberName: r.member_name,
            memberLoginId: r.member_login_id,
            mode: r.mode ?? 'OFF',
            playbookId: r.playbook_id,
            playbookName: r.playbook_name,
            warmupStartedAt: warmupAt.toISOString(),
            warmupDay,
            dailyProactiveCap: dailyCap,
            dailyProactiveCapOverride: r.daily_proactive_cap_override,
            healthScore: r.health_score ?? 100,
            consecutiveCarrierErrors: r.consecutive_carrier_errors ?? 0,
            sentToday: r.sent_today ?? 0,
            proactiveSentToday: r.proactive_sent_today ?? 0,
            repliesToday: r.replies_today ?? 0,
            optOutsToday: r.opt_outs_today ?? 0,
            circuitOpenUntil: r.circuit_open_until && r.circuit_open_until > now ? r.circuit_open_until.toISOString() : null,
            circuitReason: r.circuit_open_until && r.circuit_open_until > now ? r.circuit_reason : null,
            upstreamOnline: !r.source_missing && r.resource_status === 'ONLINE',
          };
        }),
      };
    });
  }

  async batchConfigureLines(user: AgentIdentity, input: DuplexAutopilotLineBatchConfigureInput): Promise<{ updated: number }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      if (input.mode === 'AUTOPILOT' && !input.playbookId) {
        throw new ApiFailure(400, 'PLAYBOOK_REQUIRED', '开启全自动托管时必须绑定一个剧本');
      }
      if (input.playbookId) {
        const { rows: [pb] } = await client.query<{ id: string }>(
          'SELECT id FROM duplex_autopilot_playbooks WHERE id=$1 AND agent_id=$2',
          [input.playbookId, boss.agentId],
        );
        if (!pb) throw new ApiFailure(404, 'PLAYBOOK_NOT_FOUND', '所选剧本不存在');
      }
      const { rows: leases } = await client.query<{ id: string; number_id: string }>(
        `SELECT id, number_id FROM ownline_leases
          WHERE id = ANY($1::uuid[]) AND assigned_by_agent_id=$2 AND lease_source='TEAM_ASSIGN' AND status='ACTIVE'`,
        [input.leaseIds, boss.agentId],
      );
      for (const l of leases) {
        await client.query(
          `INSERT INTO duplex_autopilot_line_configs(lease_id, agent_id, number_id, playbook_id, mode, daily_proactive_cap_override, updated_by)
           VALUES($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (lease_id) DO UPDATE
             SET mode = EXCLUDED.mode,
                 playbook_id = CASE WHEN $8::boolean THEN EXCLUDED.playbook_id ELSE duplex_autopilot_line_configs.playbook_id END,
                 daily_proactive_cap_override = CASE WHEN $9::boolean THEN EXCLUDED.daily_proactive_cap_override ELSE duplex_autopilot_line_configs.daily_proactive_cap_override END,
                 updated_by = EXCLUDED.updated_by,
                 updated_at = now()`,
          [
            l.id, boss.agentId, l.number_id, input.playbookId ?? null, input.mode,
            input.dailyProactiveCapOverride ?? null, boss.userId,
            input.playbookId !== undefined, input.dailyProactiveCapOverride !== undefined,
          ],
        );
        if (input.mode === 'OFF') {
          await client.query(
            `UPDATE duplex_autopilot_tasks SET status='SKIPPED', last_error='号码已关闭 AI 托管', updated_at=now()
              WHERE lease_id=$1 AND status='PENDING'`,
            [l.id],
          );
        }
      }
      return { updated: leases.length };
    });
  }

  async resetLineCircuit(user: AgentIdentity, leaseId: string): Promise<{ ok: true }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const res = await client.query(
        `UPDATE duplex_autopilot_line_configs
            SET circuit_open_until=NULL, circuit_reason=NULL,
                consecutive_carrier_errors=0, proactive_sent_since_reply=0,
                health_score=GREATEST(health_score, 80), updated_by=$3, updated_at=now()
          WHERE lease_id=$1 AND agent_id=$2`,
        [leaseId, boss.agentId, boss.userId],
      );
      if ((res.rowCount ?? 0) === 0) throw new ApiFailure(404, 'LINE_CONFIG_NOT_FOUND', 'Line config not found');
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- Campaigns & Bulk Leads
  async listCampaigns(user: AgentIdentity): Promise<{ items: DuplexAutopilotCampaign[] }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, false);
      const { rows } = await client.query<{
        id: string;
        playbook_id: string;
        playbook_name: string;
        name: string;
        status: DuplexAutopilotCampaignStatus;
        lease_ids: unknown;
        total_leads: number;
        pending_leads: number;
        sent_count: number;
        replied_count: number;
        handoff_count: number;
        converted_count: number;
        opt_out_count: number;
        last_error: string | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT c.*, pb.name AS playbook_name,
                (SELECT count(*)::int FROM duplex_autopilot_leads ld
                  WHERE ld.campaign_id=c.id AND ld.status IN ('PENDING','ICEBREAK_QUEUED','WAITING_REPLY')) AS pending_leads
           FROM duplex_autopilot_campaigns c
           JOIN duplex_autopilot_playbooks pb ON pb.id=c.playbook_id
          WHERE c.agent_id=$1
          ORDER BY (c.status='RUNNING') DESC, c.created_at DESC`,
        [boss.agentId],
      );
      return {
        items: rows.map(r => ({
          id: r.id,
          playbookId: r.playbook_id,
          playbookName: r.playbook_name,
          name: r.name,
          status: r.status,
          leaseIds: asStringArray(r.lease_ids),
          totalLeads: r.total_leads,
          pendingLeads: r.pending_leads,
          sentCount: r.sent_count,
          repliedCount: r.replied_count,
          handoffCount: r.handoff_count,
          convertedCount: r.converted_count,
          optOutCount: r.opt_out_count,
          lastError: r.last_error,
          createdAt: r.created_at.toISOString(),
          updatedAt: r.updated_at.toISOString(),
        })),
      };
    });
  }

  async createCampaign(user: AgentIdentity, input: DuplexAutopilotCampaignCreateInput): Promise<DuplexAutopilotCampaign> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const { rows: [pb] } = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM duplex_autopilot_playbooks WHERE id=$1 AND agent_id=$2',
        [input.playbookId, boss.agentId],
      );
      if (!pb) throw new ApiFailure(404, 'PLAYBOOK_NOT_FOUND', '剧本不存在');

      // Validate leases belong to this team and ensure each participating line is configured in AUTOPILOT mode with this playbook.
      const { rows: validLeases } = await client.query<{ id: string; number_id: string }>(
        `SELECT id, number_id FROM ownline_leases
          WHERE id = ANY($1::uuid[]) AND assigned_by_agent_id=$2 AND lease_source='TEAM_ASSIGN' AND status='ACTIVE'`,
        [input.leaseIds, boss.agentId],
      );
      if (validLeases.length === 0) {
        throw new ApiFailure(400, 'NO_VALID_LINES', '至少选择一个已派发给员工的活跃团队号码');
      }
      for (const l of validLeases) {
        await client.query(
          `INSERT INTO duplex_autopilot_line_configs(lease_id, agent_id, number_id, playbook_id, mode, updated_by)
           VALUES($1, $2, $3, $4, 'AUTOPILOT', $5)
           ON CONFLICT (lease_id) DO UPDATE
             SET mode='AUTOPILOT', playbook_id=EXCLUDED.playbook_id, updated_by=EXCLUDED.updated_by, updated_at=now()`,
          [l.id, boss.agentId, l.number_id, pb.id, boss.userId],
        );
      }
      const validIds = validLeases.map(l => l.id);
      const status: DuplexAutopilotCampaignStatus = input.startImmediately ? 'RUNNING' : 'PAUSED';
      const { rows: [row] } = await client.query<{
        id: string; created_at: Date; updated_at: Date;
      }>(
        `INSERT INTO duplex_autopilot_campaigns(agent_id, playbook_id, name, status, lease_ids, created_by)
         VALUES($1, $2, $3, $4, $5::jsonb, $6)
         RETURNING id, created_at, updated_at`,
        [boss.agentId, pb.id, input.name, status, JSON.stringify(validIds), boss.userId],
      );
      return {
        id: row!.id,
        playbookId: pb.id,
        playbookName: pb.name,
        name: input.name,
        status,
        leaseIds: validIds,
        totalLeads: 0,
        pendingLeads: 0,
        sentCount: 0,
        repliedCount: 0,
        handoffCount: 0,
        convertedCount: 0,
        optOutCount: 0,
        lastError: null,
        createdAt: row!.created_at.toISOString(),
        updatedAt: row!.updated_at.toISOString(),
      };
    });
  }

  async importCampaignLeads(
    user: AgentIdentity,
    campaignId: string,
    input: DuplexAutopilotLeadsImportInput,
  ): Promise<DuplexAutopilotLeadsImportResult> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const { rows: [camp] } = await client.query<{ id: string }>(
        'SELECT id FROM duplex_autopilot_campaigns WHERE id=$1 AND agent_id=$2 FOR UPDATE',
        [campaignId, boss.agentId],
      );
      if (!camp) throw new ApiFailure(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');

      // Load team DNC set once for O(1) filtering across up to 10,000 leads.
      const { rows: dncRows } = await client.query<{ peer: string }>(
        'SELECT peer FROM duplex_dnc_numbers WHERE agent_id=$1',
        [boss.agentId],
      );
      const dncSet = new Set(dncRows.map(r => r.peer));

      let skippedInvalid = 0;
      let skippedDuplicate = 0;
      let skippedDnc = 0;
      const seen = new Set<string>();
      const valid: Array<{ peer: string; name: string | null; note: string | null; tz: string }> = [];

      for (const raw of input.leads) {
        const peer = normalizeUsE164(raw.peer);
        if (!peer) { skippedInvalid++; continue; }
        if (seen.has(peer)) { skippedDuplicate++; continue; }
        seen.add(peer);
        if (dncSet.has(peer)) { skippedDnc++; continue; }
        valid.push({
          peer,
          name: raw.leadName?.trim() || null,
          note: raw.leadNote?.trim() || null,
          tz: resolveUsTimezone(peer),
        });
      }

      let imported = 0;
      // Batch insert in chunks of 500 via UNNEST for blazing fast Postgres throughput.
      for (let i = 0; i < valid.length; i += 500) {
        const chunk = valid.slice(i, i + 500);
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO duplex_autopilot_leads(campaign_id, agent_id, peer, lead_name, lead_note, timezone)
           SELECT $1, $2, u.peer, u.lead_name, u.lead_note, u.tz
             FROM UNNEST($3::text[], $4::text[], $5::text[], $6::text[]) AS u(peer, lead_name, lead_note, tz)
           ON CONFLICT (campaign_id, peer) DO NOTHING
           RETURNING id`,
          [
            campaignId,
            boss.agentId,
            chunk.map(c => c.peer),
            chunk.map(c => c.name),
            chunk.map(c => c.note),
            chunk.map(c => c.tz),
          ],
        );
        imported += rows.length;
        skippedDuplicate += chunk.length - rows.length;
      }

      if (imported > 0) {
        await client.query(
          `UPDATE duplex_autopilot_campaigns
              SET total_leads = (SELECT count(*)::int FROM duplex_autopilot_leads WHERE campaign_id=$1),
                  status = CASE WHEN status='COMPLETED' THEN 'PAUSED' ELSE status END,
                  updated_at = now()
            WHERE id=$1`,
          [campaignId],
        );
      }

      return { imported, skippedInvalid, skippedDuplicate, skippedDnc };
    });
  }

  async setCampaignStatus(user: AgentIdentity, campaignId: string, status: 'RUNNING' | 'PAUSED' | 'STOPPED'): Promise<{ ok: true }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const res = await client.query(
        `UPDATE duplex_autopilot_campaigns SET status=$3, updated_at=now() WHERE id=$1 AND agent_id=$2`,
        [campaignId, boss.agentId, status],
      );
      if ((res.rowCount ?? 0) === 0) throw new ApiFailure(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
      if (status !== 'RUNNING') {
        await client.query(
          `UPDATE duplex_autopilot_tasks SET status='SKIPPED', last_error='任务已暂停或终止', updated_at=now()
            WHERE campaign_id=$1 AND status='PENDING' AND kind IN ('PROACTIVE_ICEBREAK','PROACTIVE_FOLLOWUP')`,
          [campaignId],
        );
        // Reset ICEBREAK_QUEUED back to PENDING so resuming picks them up cleanly.
        await client.query(
          `UPDATE duplex_autopilot_leads SET status='PENDING', updated_at=now()
            WHERE campaign_id=$1 AND status='ICEBREAK_QUEUED'`,
          [campaignId],
        );
      }
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- Live Threads & Human Takeover
  async listThreads(user: AgentIdentity, filter?: { stage?: string; handoffOnly?: boolean }): Promise<{ items: DuplexAutopilotThread[] }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, false);
      const conditions = ['t.agent_id=$1'];
      const params: unknown[] = [boss.agentId];
      if (filter?.handoffOnly) {
        conditions.push(`(t.stage='HANDOFF' OR t.human_takeover=true)`);
      } else if (filter?.stage && filter.stage !== 'ALL') {
        params.push(filter.stage);
        conditions.push(`t.stage=$${params.length}`);
      }
      const { rows } = await client.query<{
        lease_id: string;
        phone_number: string;
        member_name: string;
        peer: string;
        playbook_id: string | null;
        playbook_name: string | null;
        campaign_id: string | null;
        stage: DuplexAutopilotStage;
        intent_score: number;
        extracted_facts: Record<string, unknown> | null;
        delivered_cta: string | null;
        ai_turns: number;
        human_takeover: boolean;
        human_takeover_at: Date | null;
        handoff_reason: string | null;
        last_ai_reason_zh: string | null;
        last_reply_zh: string | null;
        last_inbound_at: Date | null;
        last_ai_sent_at: Date | null;
        updated_at: Date;
      }>(
        `SELECT t.*, n.phone_number, u.display_name AS member_name, pb.name AS playbook_name
           FROM duplex_autopilot_threads t
           JOIN ownline_leases l ON l.id=t.lease_id
           JOIN phone_numbers n ON n.id=l.number_id
           JOIN users u ON u.id=l.user_id
           LEFT JOIN duplex_autopilot_playbooks pb ON pb.id=t.playbook_id
          WHERE ${conditions.join(' AND ')}
          ORDER BY (t.stage='HANDOFF') DESC, t.intent_score DESC, t.updated_at DESC
          LIMIT 200`,
        params,
      );
      return {
        items: rows.map(r => ({
          leaseId: r.lease_id,
          phoneNumber: r.phone_number,
          memberName: r.member_name,
          peer: r.peer,
          playbookId: r.playbook_id,
          playbookName: r.playbook_name,
          campaignId: r.campaign_id,
          stage: r.stage,
          intentScore: r.intent_score,
          extractedFacts: r.extracted_facts ?? {},
          deliveredCta: r.delivered_cta,
          aiTurns: r.ai_turns,
          humanTakeover: r.human_takeover,
          humanTakeoverAt: r.human_takeover_at?.toISOString() ?? null,
          handoffReason: r.handoff_reason,
          lastAiReasonZh: r.last_ai_reason_zh,
          lastReplyZh: r.last_reply_zh,
          lastInboundAt: r.last_inbound_at?.toISOString() ?? null,
          lastAiSentAt: r.last_ai_sent_at?.toISOString() ?? null,
          updatedAt: r.updated_at.toISOString(),
        })),
      };
    });
  }

  async setThreadTakeover(user: AgentIdentity, leaseId: string, peer: string, takeover: boolean): Promise<{ ok: true }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      await this.applyThreadTakeover(client, boss.agentId, leaseId, peer, takeover, takeover ? '管理员在工作台手动接管' : null);
      return { ok: true };
    });
  }

  private async applyThreadTakeover(
    client: PoolClient,
    agentId: string,
    leaseId: string,
    peer: string,
    takeover: boolean,
    reason: string | null,
  ): Promise<void> {
    await client.query(
      `INSERT INTO duplex_autopilot_threads(lease_id, peer, agent_id, stage, human_takeover, human_takeover_at, handoff_reason)
       VALUES($1, $2, $3, $4, $5, CASE WHEN $5 THEN now() ELSE NULL END, $6)
       ON CONFLICT (lease_id, peer) DO UPDATE
         SET human_takeover = $5,
             human_takeover_at = CASE WHEN $5 THEN now() ELSE NULL END,
             stage = CASE WHEN NOT $5 AND duplex_autopilot_threads.stage='HANDOFF' THEN 'ENGAGED' ELSE duplex_autopilot_threads.stage END,
             handoff_reason = CASE WHEN $5 THEN COALESCE($6, duplex_autopilot_threads.handoff_reason) ELSE NULL END,
             updated_at = now()`,
      [leaseId, peer, agentId, takeover ? 'HANDOFF' : 'ENGAGED', takeover, reason],
    );
    if (takeover) {
      await client.query(
        `UPDATE duplex_autopilot_tasks SET status='SKIPPED', last_error='已切换人工接管', updated_at=now()
          WHERE lease_id=$1 AND peer=$2 AND status='PENDING'`,
        [leaseId, peer],
      );
    }
  }

  // ---------------------------------------------------------------- Global Team DNC & Audit
  async listDnc(user: AgentIdentity): Promise<{ items: DuplexAutopilotDncItem[] }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, false);
      const { rows } = await client.query<{
        peer: string; reason: string; source_text: string | null; created_at: Date;
      }>(
        `SELECT peer, reason, source_text, created_at FROM duplex_dnc_numbers
          WHERE agent_id=$1 ORDER BY created_at DESC LIMIT 500`,
        [boss.agentId],
      );
      return {
        items: rows.map(r => ({
          peer: r.peer, reason: r.reason, sourceText: r.source_text, createdAt: r.created_at.toISOString(),
        })),
      };
    });
  }

  async addDnc(user: AgentIdentity, rawPeers: string[], reason = 'MANUAL'): Promise<{ added: number }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      const peers = [...new Set(rawPeers.map(normalizeUsE164).filter((x): x is string => Boolean(x)))];
      if (!peers.length) return { added: 0 };
      const { rows } = await client.query<{ peer: string }>(
        `INSERT INTO duplex_dnc_numbers(agent_id, peer, reason)
         SELECT $1, u.peer, $2 FROM UNNEST($3::text[]) AS u(peer)
         ON CONFLICT (agent_id, peer) DO NOTHING
         RETURNING peer`,
        [boss.agentId, reason.slice(0, 60), peers],
      );
      await client.query(
        `UPDATE duplex_autopilot_leads SET status='OPT_OUT', next_touch_at=NULL, updated_at=now()
          WHERE agent_id=$1 AND peer = ANY($2::text[]) AND status IN ('PENDING','ICEBREAK_QUEUED','WAITING_REPLY')`,
        [boss.agentId, peers],
      );
      return { added: rows.length };
    });
  }

  async removeDnc(user: AgentIdentity, peer: string): Promise<{ ok: true }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, true);
      await client.query('DELETE FROM duplex_dnc_numbers WHERE agent_id=$1 AND peer=$2', [boss.agentId, peer]);
      return { ok: true };
    });
  }

  async listAuditLogs(user: AgentIdentity): Promise<{ items: DuplexAutopilotAuditLog[] }> {
    return this.db.transaction(async client => {
      const boss = await this.resolveBoss(client, user, false);
      const { rows } = await client.query<{
        id: string;
        lease_id: string | null;
        phone_number: string | null;
        peer: string | null;
        event_type: string;
        stage_before: string | null;
        stage_after: string | null;
        intent_score: number | null;
        model_used: string | null;
        prompt_tokens: number;
        completion_tokens: number;
        decision_summary_zh: string | null;
        reply_preview: string | null;
        risk_flags: unknown;
        created_at: Date;
      }>(
        `SELECT a.*, n.phone_number
           FROM duplex_autopilot_audit_logs a
           LEFT JOIN ownline_leases l ON l.id=a.lease_id
           LEFT JOIN phone_numbers n ON n.id=l.number_id
          WHERE a.agent_id=$1
          ORDER BY a.created_at DESC
          LIMIT 150`,
        [boss.agentId],
      );
      return {
        items: rows.map(r => ({
          id: r.id,
          leaseId: r.lease_id,
          phoneNumber: r.phone_number,
          peer: r.peer,
          eventType: r.event_type,
          stageBefore: r.stage_before,
          stageAfter: r.stage_after,
          intentScore: r.intent_score,
          modelUsed: r.model_used,
          promptTokens: r.prompt_tokens,
          completionTokens: r.completion_tokens,
          decisionSummaryZh: r.decision_summary_zh,
          replyPreview: r.reply_preview,
          riskFlags: asStringArray(r.risk_flags),
          createdAt: r.created_at.toISOString(),
        })),
      };
    });
  }

  // ---------------------------------------------------------------- Employee App Endpoints (B2B Assigned Leases Only)
  async employeeLeaseStatus(userId: string, leaseId: string): Promise<DuplexEmployeeAutopilotStatus> {
    this.requireDuplex();
    const { rows: [line] } = await this.db.query<{
      agent_id: string | null;
      mode: DuplexAutopilotLineMode | null;
      kill_switch: boolean | null;
      playbook_name: string | null;
      circuit_open_until: Date | null;
      circuit_reason: string | null;
    }>(
      `SELECT l.assigned_by_agent_id AS agent_id, lc.mode, ts.autopilot_kill_switch AS kill_switch,
              pb.name AS playbook_name, lc.circuit_open_until, lc.circuit_reason
         FROM ownline_leases l
         LEFT JOIN duplex_autopilot_line_configs lc ON lc.lease_id=l.id
         LEFT JOIN duplex_team_settings ts ON ts.agent_id=l.assigned_by_agent_id
         LEFT JOIN duplex_autopilot_playbooks pb ON pb.id=lc.playbook_id
        WHERE l.id=$1 AND l.user_id=$2`,
      [leaseId, userId],
    );
    if (!line || !line.agent_id) {
      return { lineMode: 'OFF', killSwitch: false, playbookName: null, circuitReason: null, threads: [] };
    }
    const { rows: threads } = await this.db.query<{
      peer: string;
      stage: DuplexAutopilotStage;
      intent_score: number;
      human_takeover: boolean;
      handoff_reason: string | null;
      last_ai_reason_zh: string | null;
      ai_turns: number;
    }>(
      `SELECT peer, stage, intent_score, human_takeover, handoff_reason, last_ai_reason_zh, ai_turns
         FROM duplex_autopilot_threads
        WHERE lease_id=$1
        ORDER BY updated_at DESC
        LIMIT 200`,
      [leaseId],
    );
    const circuitActive = Boolean(line.circuit_open_until && line.circuit_open_until.getTime() > Date.now());
    return {
      lineMode: line.mode ?? 'OFF',
      killSwitch: line.kill_switch ?? false,
      playbookName: line.playbook_name,
      circuitReason: circuitActive ? line.circuit_reason : null,
      threads: threads.map(t => ({
        peer: t.peer,
        stage: t.stage,
        intentScore: t.intent_score,
        humanTakeover: t.human_takeover,
        handoffReason: t.handoff_reason,
        lastAiReasonZh: t.last_ai_reason_zh,
        aiTurns: t.ai_turns,
      })),
    };
  }

  async employeeSetTakeover(userId: string, leaseId: string, peer: string, takeover: boolean): Promise<{ ok: true }> {
    this.requireDuplex();
    return this.db.transaction(async client => {
      const { rows: [lease] } = await client.query<{ assigned_by_agent_id: string | null }>(
        `SELECT assigned_by_agent_id FROM ownline_leases
          WHERE id=$1 AND user_id=$2 AND lease_source='TEAM_ASSIGN' AND status='ACTIVE'`,
        [leaseId, userId],
      );
      if (!lease?.assigned_by_agent_id) {
        throw new ApiFailure(403, 'TEAM_LINE_REQUIRED', 'Only assigned B2B team lines support Autopilot takeover');
      }
      await this.applyThreadTakeover(
        client,
        lease.assigned_by_agent_id,
        leaseId,
        peer,
        takeover,
        takeover ? '员工在 App 手动接管对话' : null,
      );
      return { ok: true };
    });
  }
}
