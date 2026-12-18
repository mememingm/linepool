import { Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  DuplexAutopilotAntiRiskConfig,
  DuplexAutopilotBusinessMode,
  DuplexAutopilotCtaItem,
  DuplexAutopilotFaqItem,
  DuplexAutopilotRiskProfile,
  DuplexAutopilotStage,
  DuplexAutopilotTone,
} from '@linepool/contracts/ownline';
import { Database } from '../../database.js';
import { Environment } from '../../environment.js';
import { DuplexAiGovernanceService } from '../ai-governance.js';
import { filterThreadForCopilot } from '../copilot/filter.js';
import { DuplexOutboundService } from '../outbound.js';
import {
  computeDailyProactiveCap,
  computeInboundReplyDelaySec,
  evaluateLineCircuitBreaker,
  evaluateOutboundCompliance,
  extractTextShingles,
  inspectInboundSafety,
  maxSimilarityAgainstRecent,
  nextProactiveCooldownSec,
  pickCtaFromPool,
  resolveAntiRiskPolicy,
} from './anti-risk.js';
import { AutopilotLlmRouter } from './llm-router.js';
import { buildAutopilotPrompt, type AutopilotPromptPlaybook } from './prompts.js';
import { AutopilotTelegramAlerts } from './telegram-alerts.js';
import { isWithinLocalSendWindow, nextLocalWindowOpenAt } from './us-timezones.js';

type TaskRow = {
  id: string;
  agent_id: string;
  lease_id: string;
  peer: string;
  kind: 'INBOUND_REPLY' | 'PROACTIVE_ICEBREAK' | 'PROACTIVE_FOLLOWUP';
  playbook_id: string | null;
  campaign_id: string | null;
  lead_id: string | null;
  attempts: number;
};

type PlaybookRow = {
  id: string;
  agent_id: string;
  name: string;
  business_mode: DuplexAutopilotBusinessMode;
  persona_name: string;
  persona_role: string;
  tone: DuplexAutopilotTone;
  product_summary: string;
  offer_highlights: unknown;
  faq_items: unknown;
  forbidden_claims: unknown;
  conversion_goal: string;
  cta_pool: unknown;
  icebreak_intent_zh: string;
  followup_schedule_hours: number[] | null;
  followup_intent_zh: string;
  handoff_intent_threshold: number;
  handoff_keywords: unknown;
  send_window_start_hour: number;
  send_window_end_hour: number;
  anti_risk_profile: DuplexAutopilotRiskProfile;
  anti_risk_config: unknown;
  enabled: boolean;
};

type LineContextRow = {
  lease_id: string;
  user_id: string;
  agent_id: string;
  number_id: string;
  phone_number: string;
  member_name: string;
  team_name: string;
  alert_telegram_chat_id: string | null;
  autopilot_kill_switch: boolean;
  autopilot_daily_budget: number;
  team_enabled: boolean;
  playbook_id: string | null;
  mode: 'OFF' | 'DRAFT' | 'AUTOPILOT';
  warmup_started_at: Date;
  daily_proactive_cap_override: number | null;
  health_score: number;
  consecutive_carrier_errors: number;
  proactive_sent_since_reply: number;
  sent_today: number;
  proactive_sent_today: number;
  replies_today: number;
  opt_outs_today: number;
  stats_day: string;
  circuit_open_until: Date | null;
  circuit_reason: string | null;
  proactive_burst_count: number;
  sms_quota_remaining: number | null;
  resource_status: string | null;
  source_missing: boolean;
  lease_active: boolean;
};

type ThreadRow = {
  stage: DuplexAutopilotStage;
  intent_score: number;
  extracted_facts: Record<string, unknown> | null;
  delivered_cta: string | null;
  ai_turns: number;
  human_takeover: boolean;
  recent_sent_shingles: unknown;
  campaign_id: string | null;
  lead_id: string | null;
};

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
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
    .map(x => ({ label: x.label, value: x.value, weight: typeof x.weight === 'number' && x.weight >= 1 ? Math.round(x.weight) : 1 }));
}

/**
 * 7x24 Cloud AI Autopilot Worker.
 * Runs independently of any open mobile App or Web browser inside `duplex-worker` or a dedicated `duplex-autopilot-worker`.
 */
@Injectable()
export class DuplexAutopilotWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('DuplexAutopilotWorker');
  private taskTimer: NodeJS.Timeout | null = null;
  private feedTimer: NodeJS.Timeout | null = null;
  private healthTimer: NodeJS.Timeout | null = null;
  private activeWorkers = 0;
  private feeding = false;
  private healthRunning = false;
  private shuttingDown = false;
  private schemaReady: boolean | null = null;
  private lastCarrierCheckAt = new Date(Date.now() - 60_000);

  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    private readonly outbound: DuplexOutboundService,
    private readonly llm: AutopilotLlmRouter,
    private readonly tg: AutopilotTelegramAlerts,
    @Optional() private readonly aiGovernance?: DuplexAiGovernanceService,
  ) {}

  onModuleInit() {
    if (!this.environment.runsAutopilotWorker) return;
    this.logger.log(`DuplexAutopilotWorker enabled (concurrency=${this.environment.values.AUTOPILOT_LLM_CONCURRENCY})`);
    this.taskTimer = setInterval(() => { void this.pumpTasks(); }, 1500);
    this.taskTimer.unref();
    this.feedTimer = setInterval(() => { void this.feedCampaigns(); }, 5000);
    this.feedTimer.unref();
    this.healthTimer = setInterval(() => { void this.syncCarrierFailures(); }, 15_000);
    this.healthTimer.unref();
  }

  onModuleDestroy() {
    this.shuttingDown = true;
    if (this.taskTimer) { clearInterval(this.taskTimer); this.taskTimer = null; }
    if (this.feedTimer) { clearInterval(this.feedTimer); this.feedTimer = null; }
    if (this.healthTimer) { clearInterval(this.healthTimer); this.healthTimer = null; }
  }

  private async ensureSchemaReady(): Promise<boolean> {
    if (this.schemaReady === true) return true;
    try {
      const { rows: [row] } = await this.db.query<{ ok: boolean }>(
        `SELECT to_regclass('public.duplex_autopilot_tasks') IS NOT NULL AS ok`,
      );
      this.schemaReady = Boolean(row?.ok);
      return this.schemaReady;
    } catch {
      return false;
    }
  }

  private async siteAiEnabled(): Promise<boolean> {
    try {
      const { rows: [row] } = await this.db.query<{ copilot_enabled: boolean }>(
        'SELECT copilot_enabled FROM duplex_site_settings WHERE id = 1',
      );
      return row?.copilot_enabled !== false;
    } catch {
      return true;
    }
  }

  /** Loop 1: Schedules due proactive ICEBREAK & FOLLOWUP tasks across RUNNING B2B campaigns. */
  private async feedCampaigns(): Promise<void> {
    if (this.shuttingDown || this.feeding) return;
    if (!await this.ensureSchemaReady()) return;
    if (!await this.siteAiEnabled()) return;
    this.feeding = true;
    try {
      const now = new Date();
      const { rows: campaigns } = await this.db.query<{
        id: string;
        agent_id: string;
        playbook_id: string;
        lease_ids: unknown;
      }>(
        `SELECT c.id, c.agent_id, c.playbook_id, c.lease_ids
           FROM duplex_autopilot_campaigns c
           JOIN duplex_team_settings ts ON ts.agent_id=c.agent_id
          WHERE c.status='RUNNING' AND ts.enabled=true AND ts.autopilot_kill_switch=false
          ORDER BY c.updated_at ASC
          LIMIT 25`,
      );
      for (const camp of campaigns) {
        if (this.shuttingDown) break;
        await this.feedSingleCampaign(camp, now);
      }
    } catch (err) {
      this.logger.warn(`feedCampaigns error: ${err instanceof Error ? err.message : 'unknown'}`);
    } finally {
      this.feeding = false;
    }
  }

  private async feedSingleCampaign(
    camp: { id: string; agent_id: string; playbook_id: string; lease_ids: unknown },
    now: Date,
  ): Promise<void> {
    const leaseIds = asStringArray(camp.lease_ids);
    if (leaseIds.length === 0) return;

    const { rows: [pb] } = await this.db.query<PlaybookRow>(
      'SELECT * FROM duplex_autopilot_playbooks WHERE id=$1 AND agent_id=$2 AND enabled=true',
      [camp.playbook_id, camp.agent_id],
    );
    if (!pb) return;
    const policy = resolveAntiRiskPolicy(pb.anti_risk_profile, (pb.anti_risk_config ?? {}) as DuplexAutopilotAntiRiskConfig);

    // Find eligible AUTOPILOT lines in this campaign that are online, not circuit-broken, past cooldown, and under L1 warm-up daily cap.
    const { rows: candidateLines } = await this.db.query<{
      lease_id: string;
      warmup_started_at: Date;
      daily_proactive_cap_override: number | null;
      proactive_sent_today: number;
      stats_day: string;
      sms_quota_remaining: number | null;
      proactive_burst_count: number;
    }>(
      `SELECT lc.lease_id, lc.warmup_started_at, lc.daily_proactive_cap_override,
              CASE WHEN lc.stats_day = CURRENT_DATE THEN lc.proactive_sent_today ELSE 0 END AS proactive_sent_today,
              lc.stats_day::text, qs.remaining AS sms_quota_remaining, lc.proactive_burst_count
         FROM duplex_autopilot_line_configs lc
         JOIN ownline_leases l ON l.id=lc.lease_id AND l.status='ACTIVE' AND l.expires_at>now() AND l.lease_source='TEAM_ASSIGN'
         JOIN phone_numbers n ON n.id=lc.number_id AND NOT n.source_missing AND n.resource_status='ONLINE'
         LEFT JOIN ownline_quota_snapshots qs ON qs.number_id=n.id
         JOIN duplex_team_members tm ON tm.user_id=l.user_id AND tm.agent_id=lc.agent_id AND tm.member_status='ACTIVE'
        WHERE lc.agent_id=$1
          AND lc.lease_id = ANY($2::uuid[])
          AND lc.mode='AUTOPILOT'
          AND (lc.circuit_open_until IS NULL OR lc.circuit_open_until <= now())
          AND (lc.next_proactive_allowed_at IS NULL OR lc.next_proactive_allowed_at <= now())
          AND NOT EXISTS (
            SELECT 1 FROM duplex_autopilot_tasks t
             WHERE t.lease_id=lc.lease_id AND t.kind IN ('PROACTIVE_ICEBREAK','PROACTIVE_FOLLOWUP')
               AND t.status IN ('PENDING','CLAIMED')
          )
        ORDER BY lc.last_proactive_at ASC NULLS FIRST
        LIMIT 20`,
      [camp.agent_id, leaseIds],
    );

    const eligibleLines = candidateLines.filter(line => {
      const { dailyCap } = computeDailyProactiveCap({
        warmupStartedAt: line.warmup_started_at,
        policy,
        overrideCap: line.daily_proactive_cap_override,
        carrierQuotaRemaining: line.sms_quota_remaining,
        now,
      });
      return line.proactive_sent_today < dailyCap;
    });
    if (eligibleLines.length === 0) return;

    const maxFollowups = Array.isArray(pb.followup_schedule_hours) ? pb.followup_schedule_hours.length : 0;

    // 1. Due multi-touch follow-ups first (preserve sticky assigned_lease_id!).
    if (maxFollowups > 0) {
      const eligibleSet = new Set(eligibleLines.map(l => l.lease_id));
      const { rows: dueFollowups } = await this.db.query<{
        id: string; peer: string; timezone: string; assigned_lease_id: string; touch_count: number;
      }>(
        `SELECT ld.id, ld.peer, ld.timezone, ld.assigned_lease_id, ld.touch_count
           FROM duplex_autopilot_leads ld
          WHERE ld.campaign_id=$1
            AND ld.status='WAITING_REPLY'
            AND ld.assigned_lease_id = ANY($2::uuid[])
            AND ld.next_touch_at IS NOT NULL
            AND ld.next_touch_at <= now()
            AND ld.touch_count <= $3
          ORDER BY ld.next_touch_at ASC
          LIMIT 20`,
        [camp.id, [...eligibleSet], maxFollowups],
      );
      for (const lead of dueFollowups) {
        if (!eligibleSet.has(lead.assigned_lease_id)) continue;
        if (!isWithinLocalSendWindow(lead.timezone, pb.send_window_start_hour, pb.send_window_end_hour, now)) {
          const deferred = nextLocalWindowOpenAt(lead.timezone, pb.send_window_start_hour, pb.send_window_end_hour, now);
          await this.db.query('UPDATE duplex_autopilot_leads SET next_touch_at=$2, updated_at=now() WHERE id=$1', [lead.id, deferred]);
          continue;
        }
        const enqueued = await this.enqueueProactiveTask({
          agentId: camp.agent_id,
          leaseId: lead.assigned_lease_id,
          peer: lead.peer,
          kind: 'PROACTIVE_FOLLOWUP',
          playbookId: pb.id,
          campaignId: camp.id,
          leadId: lead.id,
        });
        if (enqueued) eligibleSet.delete(lead.assigned_lease_id);
      }
      // Remove lines already given a follow-up in this cycle.
      for (let i = eligibleLines.length - 1; i >= 0; i--) {
        if (!eligibleSet.has(eligibleLines[i]!.lease_id)) eligibleLines.splice(i, 1);
      }
    }

    // 2. Fresh PENDING leads for first-touch ICEBREAK across remaining eligible lines.
    for (const line of eligibleLines) {
      if (this.shuttingDown) break;
      const { rows: [lead] } = await this.db.query<{
        id: string; peer: string; timezone: string; assigned_lease_id: string | null;
      }>(
        `SELECT ld.id, ld.peer, ld.timezone, ld.assigned_lease_id
           FROM duplex_autopilot_leads ld
          WHERE ld.campaign_id=$1
            AND ld.status='PENDING'
            AND (ld.next_touch_at IS NULL OR ld.next_touch_at <= now())
            AND (ld.assigned_lease_id IS NULL OR ld.assigned_lease_id=$2)
            AND NOT EXISTS (SELECT 1 FROM duplex_dnc_numbers d WHERE d.agent_id=$3 AND d.peer=ld.peer)
          ORDER BY ld.created_at ASC
          LIMIT 1`,
        [camp.id, line.lease_id, camp.agent_id],
      );
      if (!lead) break;

      if (!isWithinLocalSendWindow(lead.timezone, pb.send_window_start_hour, pb.send_window_end_hour, now)) {
        const deferred = nextLocalWindowOpenAt(lead.timezone, pb.send_window_start_hour, pb.send_window_end_hour, now);
        await this.db.query('UPDATE duplex_autopilot_leads SET next_touch_at=$2, updated_at=now() WHERE id=$1', [lead.id, deferred]);
        continue;
      }

      const ok = await this.enqueueProactiveTask({
        agentId: camp.agent_id,
        leaseId: line.lease_id,
        peer: lead.peer,
        kind: 'PROACTIVE_ICEBREAK',
        playbookId: pb.id,
        campaignId: camp.id,
        leadId: lead.id,
      });
      if (ok) {
        await this.db.query(
          `UPDATE duplex_autopilot_leads
              SET assigned_lease_id=$2, status='ICEBREAK_QUEUED', updated_at=now()
            WHERE id=$1 AND status='PENDING'`,
          [lead.id, line.lease_id],
        );
      }
    }

    // Auto-complete campaign when zero active leads remain.
    const { rows: [rem] } = await this.db.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM duplex_autopilot_leads
        WHERE campaign_id=$1 AND status IN ('PENDING','ICEBREAK_QUEUED','WAITING_REPLY')`,
      [camp.id],
    );
    if ((rem?.cnt ?? 0) === 0) {
      await this.db.query(
        `UPDATE duplex_autopilot_campaigns SET status='COMPLETED', updated_at=now() WHERE id=$1 AND status='RUNNING'`,
        [camp.id],
      );
    }
  }

  private async enqueueProactiveTask(input: {
    agentId: string;
    leaseId: string;
    peer: string;
    kind: 'PROACTIVE_ICEBREAK' | 'PROACTIVE_FOLLOWUP';
    playbookId: string;
    campaignId: string;
    leadId: string;
  }): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO duplex_autopilot_tasks(agent_id, lease_id, peer, kind, playbook_id, campaign_id, lead_id, status, run_after)
       VALUES($1, $2, $3, $4, $5, $6, $7, 'PENDING', now())
       ON CONFLICT (lease_id, peer, kind) WHERE status IN ('PENDING','CLAIMED') DO NOTHING
       RETURNING id`,
      [input.agentId, input.leaseId, input.peer, input.kind, input.playbookId, input.campaignId, input.leadId],
    );
    return rows.length > 0;
  }

  /** Loop 2: Claims due tasks up to AUTOPILOT_LLM_CONCURRENCY using SKIP LOCKED. */
  private async pumpTasks(): Promise<void> {
    if (this.shuttingDown) return;
    if (!await this.ensureSchemaReady()) return;
    const maxConcurrency = this.environment.values.AUTOPILOT_LLM_CONCURRENCY;
    const slots = maxConcurrency - this.activeWorkers;
    if (slots <= 0) return;

    try {
      // Recover stale claims from crashed workers (> 3 minutes old).
      await this.db.query(
        `UPDATE duplex_autopilot_tasks
            SET status = CASE WHEN attempts >= 3 THEN 'FAILED' ELSE 'PENDING' END,
                claim_token = NULL, claimed_at = NULL,
                last_error = COALESCE(last_error, 'Worker claim timed out'),
                updated_at = now()
          WHERE status='CLAIMED' AND claimed_at < now() - interval '3 minutes'`,
      );

      const claimToken = randomUUID();
      const { rows: claimed } = await this.db.query<TaskRow>(
        `WITH next_tasks AS (
           SELECT id FROM duplex_autopilot_tasks
            WHERE status='PENDING' AND run_after <= now()
            ORDER BY (kind='INBOUND_REPLY') DESC, run_after ASC, id ASC
            LIMIT $1
            FOR UPDATE SKIP LOCKED
         )
         UPDATE duplex_autopilot_tasks t
            SET status='CLAIMED', claim_token=$2, claimed_at=now(), attempts=t.attempts+1, updated_at=now()
           FROM next_tasks n
          WHERE t.id=n.id
          RETURNING t.id, t.agent_id, t.lease_id, t.peer, t.kind, t.playbook_id, t.campaign_id, t.lead_id, t.attempts`,
        [slots, claimToken],
      );

      for (const task of claimed) {
        this.activeWorkers += 1;
        void this.executeTask(task).finally(() => {
          this.activeWorkers = Math.max(0, this.activeWorkers - 1);
        });
      }
    } catch (err) {
      this.logger.warn(`pumpTasks error: ${err instanceof Error ? err.message : 'unknown'}`);
    }
  }

  private async executeTask(task: TaskRow): Promise<void> {
    try {
      if (!await this.siteAiEnabled()) {
        await this.markTask(task.id, 'SKIPPED', '站点全局 AI 开关已关闭');
        return;
      }
      const ctx = await this.loadLineContext(task.lease_id);
      if (!ctx) {
        await this.markTask(task.id, 'SKIPPED', '托管号码配置不存在或租约已失效');
        return;
      }
      if (!ctx.team_enabled || ctx.autopilot_kill_switch || ctx.mode !== 'AUTOPILOT') {
        await this.markTask(task.id, 'SKIPPED', '团队急停或该号码未处于全自动托管模式');
        return;
      }
      if (!ctx.lease_active || ctx.source_missing || ctx.resource_status !== 'ONLINE') {
        await this.markTask(task.id, 'SKIPPED', '号码租约非活跃或上游暂时离线');
        return;
      }

      // Enforce team daily AI budget kill-switch.
      const { rows: [budgetRow] } = await this.db.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM duplex_autopilot_audit_logs
          WHERE agent_id=$1 AND created_at >= CURRENT_DATE AND model_used IS NOT NULL`,
        [ctx.agent_id],
      );
      if ((budgetRow?.cnt ?? 0) >= ctx.autopilot_daily_budget) {
        await this.markTask(task.id, 'SKIPPED', `已达到团队每日 AI 调用预算上限（${ctx.autopilot_daily_budget}）`);
        return;
      }

      // L6: Check Team-Wide Global DNC Suppression List.
      const { rows: [dnc] } = await this.db.query<{ peer: string }>(
        'SELECT peer FROM duplex_dnc_numbers WHERE agent_id=$1 AND peer=$2',
        [ctx.agent_id, task.peer],
      );
      if (dnc) {
        await this.markTask(task.id, 'SKIPPED', '命中团队全局退订黑名单 (DNC)');
        if (task.lead_id) {
          await this.db.query(`UPDATE duplex_autopilot_leads SET status='OPT_OUT', updated_at=now() WHERE id=$1`, [task.lead_id]);
        }
        return;
      }

      const playbookId = task.playbook_id ?? ctx.playbook_id;
      if (!playbookId) {
        await this.markTask(task.id, 'SKIPPED', '该号码尚未绑定剧本');
        return;
      }
      const { rows: [pb] } = await this.db.query<PlaybookRow>(
        'SELECT * FROM duplex_autopilot_playbooks WHERE id=$1 AND agent_id=$2 AND enabled=true',
        [playbookId, ctx.agent_id],
      );
      if (!pb) {
        await this.markTask(task.id, 'SKIPPED', '绑定的剧本已禁用或已删除');
        return;
      }
      const policy = resolveAntiRiskPolicy(pb.anti_risk_profile, (pb.anti_risk_config ?? {}) as DuplexAutopilotAntiRiskConfig);

      // Proactive tasks also respect L5 circuit breaker & L1 daily warm-up cap.
      const isProactive = task.kind !== 'INBOUND_REPLY';
      if (isProactive) {
        if (ctx.circuit_open_until && ctx.circuit_open_until.getTime() > Date.now()) {
          await this.markTask(task.id, 'SKIPPED', `号码处于防风控熔断冷却期：${ctx.circuit_reason ?? ''}`);
          return;
        }
        const proactiveToday = ctx.stats_day === new Date().toISOString().slice(0, 10) ? ctx.proactive_sent_today : 0;
        const { dailyCap } = computeDailyProactiveCap({
          warmupStartedAt: ctx.warmup_started_at,
          policy,
          overrideCap: ctx.daily_proactive_cap_override,
          carrierQuotaRemaining: ctx.sms_quota_remaining,
        });
        if (proactiveToday >= dailyCap) {
          await this.markTask(task.id, 'SKIPPED', `已达到今日养号主动外发上限（${dailyCap} 条）`);
          return;
        }
      }

      // Ensure & load thread FSM state.
      const thread = await this.ensureThread(ctx.agent_id, task.lease_id, task.peer, pb.id, task.campaign_id, task.lead_id);
      if (thread.human_takeover || thread.stage === 'HANDOFF' || thread.stage === 'OPT_OUT') {
        await this.markTask(task.id, 'SKIPPED', `会话当前处于 ${thread.human_takeover ? '人工接管' : thread.stage} 状态`);
        return;
      }

      // Load thread messages and run L0 deterministic safety checks.
      const threadDetail = await this.outbound.thread(ctx.user_id, task.lease_id, task.peer);
      if (threadDetail.stopped) {
        await this.recordOptOut(ctx, task, thread, 'STOP', 'CTIA STOP keyword');
        await this.markTask(task.id, 'DONE');
        return;
      }
      const latestInbound = [...threadDetail.items].reverse().find(m => m.direction === 'IN');
      const latestInboundText = latestInbound?.text?.trim() ?? '';

      if (task.kind === 'INBOUND_REPLY') {
        if (!latestInboundText) {
          await this.markTask(task.id, 'SKIPPED', '最新来信为空或已过期');
          return;
        }
        const safety = inspectInboundSafety(latestInboundText);
        if (safety.isOtp) {
          await this.markTask(task.id, 'SKIPPED', 'L0 拦截：验证码短信不触发 AI 自动回复');
          return;
        }
        if (safety.isHardOptOut) {
          await this.recordOptOut(ctx, task, thread, 'HARD_OPT_OUT', latestInboundText);
          await this.markTask(task.id, 'DONE');
          return;
        }
        if (safety.isPromptInjection || safety.isHostileLegal) {
          const reason = safety.isPromptInjection ? '检测到疑似 Prompt 注入指令，已自动静默转人工' : '检测到投诉/法务高风险词，已立即暂停 AI 转人工';
          await this.triggerHandoff(ctx, pb, task, thread, 0, reason, latestInboundText, ['SAFETY_ESCALATION']);
          await this.markTask(task.id, 'DONE');
          return;
        }
        // Check playbook explicit handoff keywords.
        const handoffKws = asStringArray(pb.handoff_keywords);
        const lowInbound = latestInboundText.toLowerCase();
        const hitKw = handoffKws.find(kw => lowInbound.includes(kw.toLowerCase()));
        if (hitKw) {
          await this.triggerHandoff(ctx, pb, task, thread, Math.max(thread.intent_score, pb.handoff_intent_threshold), `命中转人工关键词「${hitKw}」`, latestInboundText, ['KEYWORD_HANDOFF']);
          await this.markTask(task.id, 'DONE');
          return;
        }
        // Customer replied! Reset zero-reply streak & bump reply counters.
        await this.db.query(
          `UPDATE duplex_autopilot_line_configs
              SET proactive_sent_since_reply=0,
                  replies_today = CASE WHEN stats_day=CURRENT_DATE THEN replies_today+1 ELSE 1 END,
                  sent_today = CASE WHEN stats_day=CURRENT_DATE THEN sent_today ELSE 0 END,
                  proactive_sent_today = CASE WHEN stats_day=CURRENT_DATE THEN proactive_sent_today ELSE 0 END,
                  opt_outs_today = CASE WHEN stats_day=CURRENT_DATE THEN opt_outs_today ELSE 0 END,
                  stats_day=CURRENT_DATE, updated_at=now()
            WHERE lease_id=$1`,
          [task.lease_id],
        );
        if (thread.lead_id) {
          await this.db.query(
            `UPDATE duplex_autopilot_leads SET status='ENGAGED', next_touch_at=NULL, updated_at=now()
              WHERE id=$1 AND status IN ('ICEBREAK_QUEUED','WAITING_REPLY','PENDING')`,
            [thread.lead_id],
          );
          if (thread.campaign_id && thread.stage !== 'ENGAGED' && thread.stage !== 'PITCH' && thread.stage !== 'CLOSING') {
            await this.db.query('UPDATE duplex_autopilot_campaigns SET replied_count=replied_count+1, updated_at=now() WHERE id=$1', [thread.campaign_id]);
          }
        }
      }

      // Filter OTPs & sensitive auth messages before passing conversation context to LLM.
      const filtered = filterThreadForCopilot(threadDetail.items, { maxMessages: 10 });
      if (task.kind === 'INBOUND_REPLY' && filtered.messages.length === 0) {
        await this.markTask(task.id, 'SKIPPED', 'L0 拦截：会话仅含验证码或敏感鉴权短信，不触发 AI 自动回复');
        return;
      }
      const leadRow = task.lead_id
        ? (await this.db.query<{ lead_name: string | null; lead_note: string | null; touch_count: number }>(
          'SELECT lead_name, lead_note, touch_count FROM duplex_autopilot_leads WHERE id=$1', [task.lead_id],
        )).rows[0]
        : null;

      // Load recent 25 outbound messages from this line for L3 anti-fingerprint deduplication.
      const { rows: recentLineMsgs } = await this.db.query<{ content: string }>(
        `SELECT content FROM duplex_outbound_messages
          WHERE lease_id=$1 AND content <> ''
          ORDER BY created_at DESC LIMIT 25`,
        [task.lease_id],
      );
      const recentShingles = recentLineMsgs.map(r => ({ text: r.content, shingles: extractTextShingles(r.content) }));
      const avoidPhrasings = recentLineMsgs.slice(0, 5).map(r => r.content);

      const ctaPool = asCtaArray(pb.cta_pool);
      const assignedCta = pickCtaFromPool(ctaPool, `${task.lease_id}:${task.peer}`);
      const forbiddenClaims = asStringArray(pb.forbidden_claims);
      const promptPlaybook: AutopilotPromptPlaybook = {
        name: pb.name,
        businessMode: pb.business_mode,
        personaName: pb.persona_name,
        personaRole: pb.persona_role,
        tone: pb.tone,
        productSummary: pb.product_summary,
        offerHighlights: asStringArray(pb.offer_highlights),
        faqItems: asFaqArray(pb.faq_items),
        forbiddenClaims,
        conversionGoal: pb.conversion_goal,
        icebreakIntentZh: pb.icebreak_intent_zh,
        followupIntentZh: pb.followup_intent_zh,
        handoffIntentThreshold: pb.handoff_intent_threshold,
        handoffKeywords: asStringArray(pb.handoff_keywords),
      };

      const targetStage: DuplexAutopilotStage = task.kind === 'PROACTIVE_ICEBREAK'
        ? 'ICEBREAK'
        : task.kind === 'PROACTIVE_FOLLOWUP'
          ? (thread.stage === 'ICEBREAK' ? 'FOLLOWUP_1' : 'FOLLOWUP_2')
          : (thread.stage === 'NEW' || thread.stage === 'ICEBREAK' || thread.stage === 'FOLLOWUP_1' || thread.stage === 'FOLLOWUP_2' ? 'ENGAGED' : thread.stage);

      // Run LLM with up to 2 automatic retries on L3 similarity collision or L4 compliance gate rejection.
      let retryFeedback: string | null = null;
      let finalCall: Awaited<ReturnType<AutopilotLlmRouter['decide']>> | null = null;
      let finalReply = '';
      const collectedRiskFlags: string[] = [];
      let totalPromptTokens = 0;
      let totalCompletionTokens = 0;

      for (let attempt = 0; attempt < 3; attempt++) {
        const promptMsgs = buildAutopilotPrompt({
          taskKind: task.kind,
          playbook: promptPlaybook,
          stage: targetStage,
          touchCount: leadRow?.touch_count ?? 0,
          leadName: leadRow?.lead_name,
          leadNote: leadRow?.lead_note,
          extractedFacts: thread.extracted_facts ?? {},
          messages: filtered.messages,
          assignedCta,
          ctaAlreadyDelivered: Boolean(thread.delivered_cta),
          allowLinkInPitch: policy.allowLinkInPitch,
          avoidPhrasings,
          retryFeedback,
        });

        const res = await this.llm.decide({
          messages: promptMsgs,
          temperature: 0.65 + attempt * 0.18,
          taskKind: task.kind,
          currentStage: targetStage,
          personaName: pb.persona_name,
        });
        totalPromptTokens += res.promptTokens;
        totalCompletionTokens += res.completionTokens;
        finalCall = res;

        if (res.decision.action === 'OPT_OUT' || res.decision.action === 'IGNORE') {
          break;
        }
        if (res.decision.action === 'HANDOFF' && !res.decision.replyEn.trim()) {
          break;
        }

        // L4 Pre-Send Compliance Gate
        const compliance = evaluateOutboundCompliance({
          text: res.decision.replyEn,
          stage: targetStage,
          allowLinkInPitch: policy.allowLinkInPitch,
          forbiddenClaims,
        });
        if (!compliance.ok) {
          collectedRiskFlags.push(...compliance.flags);
          retryFeedback = `Compliance blocked (${compliance.hardBlockReason}). Remove forbidden elements and rewrite naturally.`;
          continue;
        }

        // L3 Anti-Fingerprint Similarity Check
        const candShingles = extractTextShingles(compliance.sanitizedText);
        const simCheck = maxSimilarityAgainstRecent(candShingles, recentShingles);
        if (simCheck.maxSimilarity > policy.similarityThreshold) {
          collectedRiskFlags.push(`SIMILARITY_RETRY_${Math.round(simCheck.maxSimilarity * 100)}`);
          retryFeedback = `Draft was too similar (${Math.round(simCheck.maxSimilarity * 100)}%) to a recent outbound SMS ("${simCheck.closestText?.slice(0, 80) ?? ''}"). Use completely fresh sentence structure and wording.`;
          continue;
        }

        finalReply = compliance.sanitizedText;
        collectedRiskFlags.push(...compliance.flags);
        break;
      }

      if (!finalCall) {
        await this.markTask(task.id, 'FAILED', 'LLM 未返回有效决策');
        return;
      }

      await this.aiGovernance?.recordUsage({
        userId: ctx.user_id,
        teamId: null,
        leaseId: task.lease_id,
        feature: 'AUTOPILOT',
        model: finalCall.modelUsed,
        inputTokens: totalPromptTokens,
        outputTokens: totalCompletionTokens,
        filteredSensitiveCount: filtered.filteredOtpCount,
      });

      const decision = finalCall.decision;
      if (decision.action === 'OPT_OUT') {
        await this.recordOptOut(ctx, task, thread, 'AI_OPT_OUT', latestInboundText || decision.reasonZh);
        await this.recordAudit(ctx.agent_id, task.lease_id, task.peer, 'AI_OPT_OUT', thread.stage, 'OPT_OUT',
          0, finalCall.modelUsed, totalPromptTokens, totalCompletionTokens, decision.reasonZh, null, collectedRiskFlags);
        await this.markTask(task.id, 'DONE');
        return;
      }

      if (decision.action === 'IGNORE') {
        await this.recordAudit(ctx.agent_id, task.lease_id, task.peer, 'AI_IGNORE', thread.stage, thread.stage,
          decision.intentScore, finalCall.modelUsed, totalPromptTokens, totalCompletionTokens, decision.reasonZh, null, collectedRiskFlags);
        await this.markTask(task.id, 'DONE');
        return;
      }

      const shouldHandoff = decision.action === 'HANDOFF' || decision.intentScore >= pb.handoff_intent_threshold;

      // Send approved SMS if non-empty (holding line on handoff or standard reply/proactive touch).
      if (finalReply) {
        const idempKey = `autopilot:${task.id}`;
        await this.outbound.send(ctx.user_id, task.lease_id, { to: task.peer, content: finalReply }, idempKey);

        const nextBurst = isProactive ? ctx.proactive_burst_count + 1 : ctx.proactive_burst_count;
        const cooldown = isProactive ? nextProactiveCooldownSec(policy, nextBurst) : null;
        await this.db.query(
          `UPDATE duplex_autopilot_line_configs
              SET sent_today = CASE WHEN stats_day=CURRENT_DATE THEN sent_today+1 ELSE 1 END,
                  proactive_sent_today = CASE WHEN stats_day=CURRENT_DATE THEN proactive_sent_today + $2 ELSE $2 END,
                  replies_today = CASE WHEN stats_day=CURRENT_DATE THEN replies_today ELSE 0 END,
                  opt_outs_today = CASE WHEN stats_day=CURRENT_DATE THEN opt_outs_today ELSE 0 END,
                  proactive_sent_since_reply = CASE WHEN $2 > 0 THEN proactive_sent_since_reply + 1 ELSE proactive_sent_since_reply END,
                  proactive_burst_count = $3,
                  last_proactive_at = CASE WHEN $2 > 0 THEN now() ELSE last_proactive_at END,
                  next_proactive_allowed_at = CASE WHEN $4::int IS NOT NULL THEN now() + make_interval(secs => $4::int) ELSE next_proactive_allowed_at END,
                  stats_day = CURRENT_DATE,
                  updated_at = now()
            WHERE lease_id=$1`,
          [task.lease_id, isProactive ? 1 : 0, nextBurst, cooldown?.delaySec ?? null],
        );
      } else if (!shouldHandoff) {
        // All 3 retries failed compliance/similarity gate — escalate cleanly instead of sending risky text!
        await this.recordAudit(ctx.agent_id, task.lease_id, task.peer, 'RISK_GATE_BLOCKED', thread.stage, thread.stage,
          decision.intentScore, finalCall.modelUsed, totalPromptTokens, totalCompletionTokens,
          `连续 3 次生成未通过防风控闸门，已安全中止发送（${retryFeedback ?? ''}）`, null, collectedRiskFlags);
        await this.markTask(task.id, 'SKIPPED', '3 次生成均未通过防风控合规/查重闸门');
        return;
      }

      // Merge extracted facts and advance thread FSM.
      const mergedFacts = { ...(thread.extracted_facts ?? {}), ...(decision.extractedFacts ?? {}) };
      const nextStage: DuplexAutopilotStage = shouldHandoff
        ? 'HANDOFF'
        : isProactive
          ? targetStage
          : decision.nextStage;

      await this.db.query(
        `UPDATE duplex_autopilot_threads
            SET stage=$3,
                intent_score=GREATEST(intent_score, $4),
                extracted_facts=$5::jsonb,
                delivered_cta=COALESCE(delivered_cta, $6),
                ai_turns=ai_turns+1,
                human_takeover=CASE WHEN $7 THEN true ELSE human_takeover END,
                human_takeover_at=CASE WHEN $7 THEN now() ELSE human_takeover_at END,
                handoff_reason=CASE WHEN $7 THEN $8 ELSE handoff_reason END,
                last_ai_reason_zh=$9,
                last_reply_zh=$10,
                last_ai_sent_at=CASE WHEN $11 <> '' THEN now() ELSE last_ai_sent_at END,
                updated_at=now()
          WHERE lease_id=$1 AND peer=$2`,
        [
          task.lease_id,
          task.peer,
          nextStage,
          decision.intentScore,
          JSON.stringify(mergedFacts),
          decision.deliveredCta && assignedCta ? `${assignedCta.label}: ${assignedCta.value}` : null,
          shouldHandoff,
          shouldHandoff ? (decision.reasonZh || `意向分达到 ${decision.intentScore}`) : null,
          decision.reasonZh || null,
          decision.replyZh || null,
          finalReply,
        ],
      );

      // Update Campaign & Lead progression for proactive touches.
      if (isProactive && task.lead_id) {
        const nextTouchCount = (leadRow?.touch_count ?? 0) + 1;
        const schedule = Array.isArray(pb.followup_schedule_hours) ? pb.followup_schedule_hours : [];
        const nextHours = schedule[nextTouchCount - 1];
        const nextTouchAt = typeof nextHours === 'number' && nextHours > 0
          ? new Date(Date.now() + nextHours * 3600_000)
          : null;
        await this.db.query(
          `UPDATE duplex_autopilot_leads
              SET status=$2, touch_count=$3, last_touch_at=now(), next_touch_at=$4, updated_at=now()
            WHERE id=$1`,
          [task.lead_id, nextTouchAt ? 'WAITING_REPLY' : 'EXHAUSTED', nextTouchCount, nextTouchAt],
        );
        if (task.campaign_id && task.kind === 'PROACTIVE_ICEBREAK') {
          await this.db.query('UPDATE duplex_autopilot_campaigns SET sent_count=sent_count+1, updated_at=now() WHERE id=$1', [task.campaign_id]);
        }
      }

      if (shouldHandoff) {
        if (thread.lead_id) {
          await this.db.query(`UPDATE duplex_autopilot_leads SET status='HANDOFF', next_touch_at=NULL, updated_at=now() WHERE id=$1`, [thread.lead_id]);
        }
        if (thread.campaign_id) {
          await this.db.query('UPDATE duplex_autopilot_campaigns SET handoff_count=handoff_count+1, updated_at=now() WHERE id=$1', [thread.campaign_id]);
        }
        await this.tg.notifyHandoff({
          teamChatId: ctx.alert_telegram_chat_id,
          teamName: ctx.team_name,
          phoneNumber: ctx.phone_number,
          memberName: ctx.member_name,
          peer: task.peer,
          intentScore: decision.intentScore,
          reasonZh: decision.reasonZh || `高意向达标 (${decision.intentScore}分)`,
          latestInbound: latestInboundText,
          playbookName: pb.name,
        });
      }

      // Evaluate L5 circuit breaker after proactive send (e.g. zero-reply streak threshold).
      if (isProactive) {
        await this.checkAndTripCircuitBreaker(ctx, policy);
      }

      await this.recordAudit(
        ctx.agent_id,
        task.lease_id,
        task.peer,
        shouldHandoff ? 'AI_HANDOFF' : task.kind,
        thread.stage,
        nextStage,
        decision.intentScore,
        finalCall.modelUsed,
        totalPromptTokens,
        totalCompletionTokens,
        decision.reasonZh || null,
        finalReply || null,
        collectedRiskFlags,
      );
      await this.markTask(task.id, 'DONE');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      this.logger.warn(`Autopilot task ${task.id} (${task.kind}) failed: ${msg}`);
      if (task.attempts < 3 && !/OPTED_OUT|CAPABILITY_REQUIRED|TEAM_SUSPENDED|LEASE_NOT_ACTIVE/i.test(msg)) {
        await this.db.query(
          `UPDATE duplex_autopilot_tasks
              SET status='PENDING', claim_token=NULL, claimed_at=NULL,
                  run_after=now() + interval '45 seconds', last_error=$2, updated_at=now()
            WHERE id=$1`,
          [task.id, msg.slice(0, 300)],
        );
      } else {
        await this.markTask(task.id, 'FAILED', msg.slice(0, 300));
      }
    }
  }

  /** Loop 3: Feeds PinClode outbound delivery failures back into L5 line health & circuit breaker. */
  private async syncCarrierFailures(): Promise<void> {
    if (this.shuttingDown || this.healthRunning) return;
    if (!await this.ensureSchemaReady()) return;
    this.healthRunning = true;
    try {
      const since = this.lastCarrierCheckAt;
      const now = new Date();
      const { rows } = await this.db.query<{
        lease_id: string;
        failed_cnt: number;
        sent_cnt: number;
      }>(
        `SELECT o.lease_id,
                count(*) FILTER (WHERE o.status IN ('FAILED','REJECTED'))::int AS failed_cnt,
                count(*) FILTER (WHERE o.status IN ('SENT','DELIVERED'))::int AS sent_cnt
           FROM duplex_outbound_messages o
           JOIN duplex_autopilot_line_configs lc ON lc.lease_id=o.lease_id
          WHERE o.idempotency_key LIKE 'autopilot:%'
            AND o.updated_at > $1 AND o.updated_at <= $2
          GROUP BY o.lease_id`,
        [since, now],
      );
      this.lastCarrierCheckAt = now;

      for (const r of rows) {
        if (r.sent_cnt > 0 && r.failed_cnt === 0) {
          await this.db.query(
            `UPDATE duplex_autopilot_line_configs SET consecutive_carrier_errors=0, updated_at=now() WHERE lease_id=$1`,
            [r.lease_id],
          );
          continue;
        }
        if (r.failed_cnt > 0) {
          await this.db.query(
            `UPDATE duplex_autopilot_line_configs
                SET consecutive_carrier_errors=consecutive_carrier_errors+$2, updated_at=now()
              WHERE lease_id=$1`,
            [r.lease_id, r.failed_cnt],
          );
          const ctx = await this.loadLineContext(r.lease_id);
          if (ctx) {
            const pb = ctx.playbook_id
              ? (await this.db.query<PlaybookRow>('SELECT * FROM duplex_autopilot_playbooks WHERE id=$1', [ctx.playbook_id])).rows[0]
              : null;
            const policy = resolveAntiRiskPolicy(pb?.anti_risk_profile ?? 'BALANCED', (pb?.anti_risk_config ?? {}) as DuplexAutopilotAntiRiskConfig);
            await this.checkAndTripCircuitBreaker(ctx, policy);
          }
        }
      }
    } catch (err) {
      this.logger.warn(`syncCarrierFailures error: ${err instanceof Error ? err.message : 'unknown'}`);
    } finally {
      this.healthRunning = false;
    }
  }

  private async checkAndTripCircuitBreaker(
    ctx: LineContextRow,
    policy: ReturnType<typeof resolveAntiRiskPolicy>,
  ): Promise<void> {
    const { rows: [fresh] } = await this.db.query<{
      consecutive_carrier_errors: number;
      proactive_sent_since_reply: number;
      sent_today: number;
      opt_outs_today: number;
      circuit_open_until: Date | null;
    }>(
      `SELECT consecutive_carrier_errors, proactive_sent_since_reply,
              CASE WHEN stats_day=CURRENT_DATE THEN sent_today ELSE 0 END AS sent_today,
              CASE WHEN stats_day=CURRENT_DATE THEN opt_outs_today ELSE 0 END AS opt_outs_today,
              circuit_open_until
         FROM duplex_autopilot_line_configs WHERE lease_id=$1`,
      [ctx.lease_id],
    );
    if (!fresh) return;
    const evalRes = evaluateLineCircuitBreaker({
      policy,
      consecutiveCarrierErrors: fresh.consecutive_carrier_errors,
      proactiveSentSinceReply: fresh.proactive_sent_since_reply,
      sentToday: fresh.sent_today,
      optOutsToday: fresh.opt_outs_today,
    });
    const alreadyOpen = Boolean(fresh.circuit_open_until && fresh.circuit_open_until.getTime() > Date.now());
    if (evalRes.trip && !alreadyOpen) {
      await this.db.query(
        `UPDATE duplex_autopilot_line_configs
            SET health_score=$2,
                circuit_open_until=now() + make_interval(hours => $3),
                circuit_reason=$4,
                updated_at=now()
          WHERE lease_id=$1`,
        [ctx.lease_id, evalRes.healthScore, evalRes.cooldownHours, evalRes.reason],
      );
      await this.recordAudit(ctx.agent_id, ctx.lease_id, null, 'CIRCUIT_BREAKER_TRIPPED', null, null, null, null, 0, 0,
        evalRes.reason, null, ['CIRCUIT_TRIPPED']);
      await this.tg.notifyCircuitBreak({
        teamChatId: ctx.alert_telegram_chat_id,
        teamName: ctx.team_name,
        phoneNumber: ctx.phone_number,
        memberName: ctx.member_name,
        healthScore: evalRes.healthScore,
        cooldownHours: evalRes.cooldownHours,
        reason: evalRes.reason ?? '触发风控保护熔断',
      });
    } else {
      await this.db.query(
        `UPDATE duplex_autopilot_line_configs SET health_score=$2, updated_at=now() WHERE lease_id=$1`,
        [ctx.lease_id, evalRes.healthScore],
      );
    }
  }

  private async recordOptOut(
    ctx: LineContextRow,
    task: TaskRow,
    thread: ThreadRow,
    reason: string,
    sourceText: string,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO duplex_dnc_numbers(agent_id, peer, reason, source_lease_id, source_text)
       VALUES($1, $2, $3, $4, $5)
       ON CONFLICT (agent_id, peer) DO NOTHING`,
      [ctx.agent_id, task.peer, reason, task.lease_id, sourceText.slice(0, 240)],
    );
    await this.db.query(
      `UPDATE duplex_autopilot_threads SET stage='OPT_OUT', human_takeover=false, last_ai_reason_zh=$3, updated_at=now()
        WHERE lease_id=$1 AND peer=$2`,
      [task.lease_id, task.peer, `退订/拒接，已写入团队全局黑名单 (${reason})`],
    );
    await this.db.query(
      `UPDATE duplex_autopilot_line_configs
          SET opt_outs_today = CASE WHEN stats_day=CURRENT_DATE THEN opt_outs_today+1 ELSE 1 END,
              stats_day = CURRENT_DATE, updated_at=now()
        WHERE lease_id=$1`,
      [task.lease_id],
    );
    if (thread.lead_id) {
      await this.db.query(`UPDATE duplex_autopilot_leads SET status='OPT_OUT', next_touch_at=NULL, updated_at=now() WHERE id=$1`, [thread.lead_id]);
    }
    if (thread.campaign_id) {
      await this.db.query('UPDATE duplex_autopilot_campaigns SET opt_out_count=opt_out_count+1, updated_at=now() WHERE id=$1', [thread.campaign_id]);
    }
  }

  private async triggerHandoff(
    ctx: LineContextRow,
    pb: PlaybookRow,
    task: TaskRow,
    thread: ThreadRow,
    intentScore: number,
    reasonZh: string,
    latestInbound: string,
    riskFlags: string[],
  ): Promise<void> {
    await this.db.query(
      `UPDATE duplex_autopilot_threads
          SET stage='HANDOFF', intent_score=GREATEST(intent_score, $3),
              human_takeover=true, human_takeover_at=now(), handoff_reason=$4, last_ai_reason_zh=$4, updated_at=now()
        WHERE lease_id=$1 AND peer=$2`,
      [task.lease_id, task.peer, intentScore, reasonZh],
    );
    if (thread.lead_id) {
      await this.db.query(`UPDATE duplex_autopilot_leads SET status='HANDOFF', next_touch_at=NULL, updated_at=now() WHERE id=$1`, [thread.lead_id]);
    }
    if (thread.campaign_id) {
      await this.db.query('UPDATE duplex_autopilot_campaigns SET handoff_count=handoff_count+1, updated_at=now() WHERE id=$1', [thread.campaign_id]);
    }
    await this.recordAudit(ctx.agent_id, task.lease_id, task.peer, 'SAFETY_HANDOFF', thread.stage, 'HANDOFF',
      intentScore, null, 0, 0, reasonZh, null, riskFlags);
    await this.tg.notifyHandoff({
      teamChatId: ctx.alert_telegram_chat_id,
      teamName: ctx.team_name,
      phoneNumber: ctx.phone_number,
      memberName: ctx.member_name,
      peer: task.peer,
      intentScore,
      reasonZh,
      latestInbound,
      playbookName: pb.name,
    });
  }

  private async loadLineContext(leaseId: string): Promise<LineContextRow | null> {
    const { rows: [row] } = await this.db.query<LineContextRow>(
      `SELECT lc.lease_id, l.user_id, lc.agent_id, lc.number_id, n.phone_number,
              u.display_name AS member_name,
              COALESCE(ts.team_name, a.name) AS team_name,
              ts.alert_telegram_chat_id,
              COALESCE(ts.autopilot_kill_switch, false) AS autopilot_kill_switch,
              COALESCE(ts.autopilot_daily_budget, 2000) AS autopilot_daily_budget,
              COALESCE(ts.enabled, true) AS team_enabled,
              lc.playbook_id, lc.mode, lc.warmup_started_at, lc.daily_proactive_cap_override,
              lc.health_score, lc.consecutive_carrier_errors, lc.proactive_sent_since_reply,
              lc.sent_today, lc.proactive_sent_today, lc.replies_today, lc.opt_outs_today,
              lc.stats_day::text, lc.circuit_open_until, lc.circuit_reason, lc.proactive_burst_count,
              qs.remaining AS sms_quota_remaining, n.resource_status, n.source_missing,
              (l.status='ACTIVE' AND l.expires_at>now() AND l.lease_source='TEAM_ASSIGN' AND tm.member_status='ACTIVE') AS lease_active
         FROM duplex_autopilot_line_configs lc
         JOIN ownline_leases l ON l.id=lc.lease_id
         JOIN phone_numbers n ON n.id=lc.number_id
         LEFT JOIN ownline_quota_snapshots qs ON qs.number_id=n.id
         JOIN users u ON u.id=l.user_id
         JOIN agents a ON a.id=lc.agent_id
         LEFT JOIN duplex_team_settings ts ON ts.agent_id=lc.agent_id
         LEFT JOIN duplex_team_members tm ON tm.user_id=l.user_id AND tm.agent_id=lc.agent_id
        WHERE lc.lease_id=$1`,
      [leaseId],
    );
    return row ?? null;
  }

  private async ensureThread(
    agentId: string,
    leaseId: string,
    peer: string,
    playbookId: string,
    campaignId: string | null,
    leadId: string | null,
  ): Promise<ThreadRow> {
    await this.db.query(
      `INSERT INTO duplex_autopilot_threads(lease_id, peer, agent_id, playbook_id, campaign_id, lead_id)
       VALUES($1, $2, $3, $4, $5, $6)
       ON CONFLICT (lease_id, peer) DO UPDATE
         SET playbook_id = COALESCE(duplex_autopilot_threads.playbook_id, EXCLUDED.playbook_id),
             campaign_id = COALESCE(duplex_autopilot_threads.campaign_id, EXCLUDED.campaign_id),
             lead_id = COALESCE(duplex_autopilot_threads.lead_id, EXCLUDED.lead_id)`,
      [leaseId, peer, agentId, playbookId, campaignId, leadId],
    );
    const { rows: [row] } = await this.db.query<ThreadRow>(
      `SELECT stage, intent_score, extracted_facts, delivered_cta, ai_turns, human_takeover,
              recent_sent_shingles, campaign_id, lead_id
         FROM duplex_autopilot_threads WHERE lease_id=$1 AND peer=$2`,
      [leaseId, peer],
    );
    return row!;
  }

  private async markTask(id: string, status: 'DONE' | 'SKIPPED' | 'FAILED', error?: string): Promise<void> {
    await this.db.query(
      `UPDATE duplex_autopilot_tasks SET status=$2, claim_token=NULL, last_error=$3, updated_at=now() WHERE id=$1`,
      [id, status, error ?? null],
    );
  }

  private async recordAudit(
    agentId: string,
    leaseId: string | null,
    peer: string | null,
    eventType: string,
    stageBefore: string | null,
    stageAfter: string | null,
    intentScore: number | null,
    modelUsed: string | null,
    promptTokens: number,
    completionTokens: number,
    decisionSummaryZh: string | null,
    replyPreview: string | null,
    riskFlags: string[],
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO duplex_autopilot_audit_logs(
         agent_id, lease_id, peer, event_type, stage_before, stage_after, intent_score,
         model_used, prompt_tokens, completion_tokens, decision_summary_zh, reply_preview, risk_flags
       ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)`,
      [
        agentId, leaseId, peer, eventType, stageBefore, stageAfter, intentScore,
        modelUsed, promptTokens, completionTokens, decisionSummaryZh, replyPreview, JSON.stringify(riskFlags),
      ],
    );
  }
}

/**
 * Transactional hook invoked from `OwnlineDelivery` when a real inbound SMS/MMS arrives on Duplex.
 * Enqueues (or slides forward for burst debouncing) an `INBOUND_REPLY` task ONLY for active B2B AUTOPILOT lines.
 */
export async function enqueueAutopilotInboundIfArmed(
  client: PoolClient,
  input: { leaseId: string; sender: string; body: string },
): Promise<void> {
  if (!/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(input.sender)) return;
  await client.query('SAVEPOINT autopilot_inbound_hook');
  try {
    const { rows: [siteRow] } = await client.query<{ copilot_enabled: boolean }>(
      'SELECT copilot_enabled FROM duplex_site_settings WHERE id = 1',
    );
    if (siteRow?.copilot_enabled === false) {
      await client.query('RELEASE SAVEPOINT autopilot_inbound_hook');
      return;
    }
    const { rows: [line] } = await client.query<{
      agent_id: string;
      playbook_id: string | null;
      anti_risk_profile: DuplexAutopilotRiskProfile | null;
      anti_risk_config: unknown;
      kill_switch: boolean;
      team_enabled: boolean;
    }>(
      `SELECT lc.agent_id, lc.playbook_id, pb.anti_risk_profile, pb.anti_risk_config,
              COALESCE(ts.autopilot_kill_switch, false) AS kill_switch,
              COALESCE(ts.enabled, true) AS team_enabled
         FROM duplex_autopilot_line_configs lc
         JOIN ownline_leases l ON l.id=lc.lease_id AND l.lease_source='TEAM_ASSIGN' AND l.status='ACTIVE'
         LEFT JOIN duplex_autopilot_playbooks pb ON pb.id=lc.playbook_id AND pb.enabled=true
         LEFT JOIN duplex_team_settings ts ON ts.agent_id=lc.agent_id
        WHERE lc.lease_id=$1 AND lc.mode='AUTOPILOT'`,
      [input.leaseId],
    );
    if (!line || !line.playbook_id || line.kill_switch || !line.team_enabled) {
      await client.query('RELEASE SAVEPOINT autopilot_inbound_hook');
      return;
    }

    // Update last_inbound_at on existing thread; skip enqueue if already in human takeover or OPT_OUT.
    const { rows: [existingThread] } = await client.query<{ human_takeover: boolean; stage: string }>(
      `UPDATE duplex_autopilot_threads SET last_inbound_at=now(), updated_at=now()
        WHERE lease_id=$1 AND peer=$2
        RETURNING human_takeover, stage`,
      [input.leaseId, input.sender],
    );
    if (existingThread && (existingThread.human_takeover || existingThread.stage === 'HANDOFF' || existingThread.stage === 'OPT_OUT')) {
      await client.query('RELEASE SAVEPOINT autopilot_inbound_hook');
      return;
    }

    const policy = resolveAntiRiskPolicy(
      line.anti_risk_profile ?? 'BALANCED',
      (line.anti_risk_config ?? {}) as DuplexAutopilotAntiRiskConfig,
    );
    const delaySec = computeInboundReplyDelaySec(policy, input.body.length);

    // Debounce: if a PENDING INBOUND_REPLY already exists (customer sent burst texts), slide run_after forward.
    await client.query(
      `INSERT INTO duplex_autopilot_tasks(agent_id, lease_id, peer, kind, playbook_id, status, run_after)
       VALUES($1, $2, $3, 'INBOUND_REPLY', $4, 'PENDING', now() + make_interval(secs => $5))
       ON CONFLICT (lease_id, peer, kind) WHERE status IN ('PENDING','CLAIMED')
       DO UPDATE SET run_after = CASE
         WHEN duplex_autopilot_tasks.status = 'PENDING' THEN now() + make_interval(secs => $5)
         ELSE duplex_autopilot_tasks.run_after
       END, updated_at = now()`,
      [line.agent_id, input.leaseId, input.sender, line.playbook_id, delaySec],
    );
    await client.query('RELEASE SAVEPOINT autopilot_inbound_hook');
  } catch {
    // Never disrupt core SMS delivery even if migration 095 has not been applied yet.
    await client.query('ROLLBACK TO SAVEPOINT autopilot_inbound_hook');
    await client.query('RELEASE SAVEPOINT autopilot_inbound_hook');
  }
}

/**
 * Transactional hook invoked from `DuplexOutboundService.send` whenever a human employee sends a manual SMS.
 * Immediately switches the conversation to `human_takeover=true` and cancels pending AI auto-replies.
 */
export async function yieldAutopilotToHumanOnManualSend(
  client: PoolClient,
  input: { leaseId: string; peer: string; idempotencyKey: string },
): Promise<void> {
  if (input.idempotencyKey.startsWith('autopilot:')) return;
  await client.query('SAVEPOINT autopilot_human_yield');
  try {
    await client.query(
      `UPDATE duplex_autopilot_threads
          SET human_takeover=true, human_takeover_at=now(),
              handoff_reason=COALESCE(handoff_reason, '员工已手动发送消息，AI 自动退让'),
              updated_at=now()
        WHERE lease_id=$1 AND peer=$2 AND human_takeover=false`,
      [input.leaseId, input.peer],
    );
    await client.query(
      `UPDATE duplex_autopilot_tasks
          SET status='SKIPPED', last_error='员工已手动回复，取消 AI 自动回复', updated_at=now()
        WHERE lease_id=$1 AND peer=$2 AND kind='INBOUND_REPLY' AND status='PENDING'`,
      [input.leaseId, input.peer],
    );
    await client.query('RELEASE SAVEPOINT autopilot_human_yield');
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT autopilot_human_yield');
    await client.query('RELEASE SAVEPOINT autopilot_human_yield');
  }
}
