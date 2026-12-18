import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import {
  duplexCopilotBatchReplyResponseSchema,
  duplexCopilotCallBriefResponseSchema,
  duplexCopilotDraftResponseSchema,
  duplexCopilotSummarizeResponseSchema,
  duplexCopilotVisionResponseSchema,
  type DuplexCopilotBatchReplyInput,
  type DuplexCopilotBatchReplyIntentBucket,
  type DuplexCopilotBatchReplyItem,
  type DuplexCopilotBatchReplyResponse,
  type DuplexCopilotCallBriefInput,
  type DuplexCopilotCallBriefResponse,
  type DuplexCopilotDraftInput,
  type DuplexCopilotDraftResponse,
  type DuplexCopilotSummarizeInput,
  type DuplexCopilotSummarizeResponse,
  type DuplexCopilotVisionInput,
  type DuplexCopilotVisionResponse,
  type DuplexCopilotWarning,
} from '@linepool/contracts/ownline';
import { Database } from '../../database.js';
import { Environment } from '../../environment.js';
import { safeErrorDetails } from '../../error-summary.js';
import { ApiFailure } from '../../http.js';
import { DuplexAiGovernanceService } from '../ai-governance.js';
import { includesCapability } from '../capabilities.js';
import { DuplexOutboundService } from '../outbound.js';
import {
  filterThreadForCopilot, hasPromptInjection, isMultiSegmentSms, isSensitiveAuthMessage, isStopKeywordSms,
  looksLikeMarketing, looksLikeSystemNotice, mergeCheckHints,
} from './filter.js';
import { CopilotFailure, DUPLEX_COPILOT_PROVIDER, type CopilotProvider } from './provider.js';

const SUMMARY_CACHE_L1_MAX = 500;
const SUMMARY_CACHE_L1_TTL_MS = 10 * 60 * 1000;
const PREWARM_MAX_CONCURRENCY = 2;
const PREWARM_MAX_QUEUE = 50;
const PREWARM_USER_WINDOW_MS = 60_000;
const PREWARM_USER_LIMIT = 20;

type SummaryCacheEntry = {
  userId: string;
  leaseId: string;
  fingerprint: string;
  response: DuplexCopilotSummarizeResponse;
  expiresAt: number;
};

type InboundPrewarmTask = {
  userId: string;
  leaseId: string;
  peer: string;
};

/**
 * Duplex SMS Bilingual Copilot orchestration service.
 *
 * Hard boundaries:
 * - Strictly Duplex-only (`SITE_ID === 'duplex'`).
 * - Strictly read-only & draft-only: NEVER calls PinClode `/sms/send` and NEVER writes `duplex_outbound_messages`.
 * - L0 OTP filter strips every verification code BEFORE any LLM call.
 * - Any model error or timeout maps to structured `ApiFailure` and never disrupts core SMS flows.
 */
@Injectable()
export class DuplexCopilotService implements OnModuleDestroy {
  private readonly visionInflightByUser = new Map<string, number>();
  private readonly batchReplyInflightByUser = new Map<string, number>();
  private readonly summaryCacheL1 = new Map<string, SummaryCacheEntry>();
  private readonly inflightSummarize = new Map<string, Promise<DuplexCopilotSummarizeResponse>>();
  private readonly prewarmQueue = new Map<string, InboundPrewarmTask>();
  private readonly prewarmRunningKeys = new Set<string>();
  private readonly prewarmDirty = new Map<string, InboundPrewarmTask>();
  private readonly prewarmUserTimestamps = new Map<string, number[]>();
  private prewarmActiveCount = 0;
  private shuttingDown = false;

  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    private readonly outbound: DuplexOutboundService,
    @Inject(DUPLEX_COPILOT_PROVIDER) private readonly provider: CopilotProvider,
    @Optional() private readonly aiGovernance?: DuplexAiGovernanceService,
  ) {
    this.aiGovernance?.registerCacheEvictor(scope => this.evictSummaryCache(scope));
  }

  evictSummaryCache(scope: { leaseId?: string; userId?: string }) {
    for (const [key, entry] of this.summaryCacheL1) {
      if ((scope.leaseId && entry.leaseId === scope.leaseId) || (scope.userId && entry.userId === scope.userId)) {
        this.summaryCacheL1.delete(key);
      }
    }
    for (const [key, task] of this.prewarmQueue) {
      if ((scope.leaseId && task.leaseId === scope.leaseId) || (scope.userId && task.userId === scope.userId)) {
        this.prewarmQueue.delete(key);
      }
    }
    for (const [key, task] of this.prewarmDirty) {
      if ((scope.leaseId && task.leaseId === scope.leaseId) || (scope.userId && task.userId === scope.userId)) {
        this.prewarmDirty.delete(key);
      }
    }
  }

  onModuleDestroy() {
    this.shuttingDown = true;
    this.prewarmQueue.clear();
    this.prewarmDirty.clear();
  }

  private summaryCacheKey(leaseId: string, peer: string): string {
    return `${leaseId}|${peer}`;
  }

  private summaryFingerprint(input: {
    canReply: boolean;
    stopped: boolean;
    filteredOtpCount: number;
    promptInjectionDetected: boolean;
    messages: ReadonlyArray<{ id: string; direction: 'IN' | 'OUT'; text: string }>;
  }): string {
    const sig = [
      'v2',
      input.canReply ? '1' : '0',
      input.stopped ? '1' : '0',
      String(input.filteredOtpCount),
      input.promptInjectionDetected ? '1' : '0',
      input.messages.map(m => `${m.id}:${m.direction}:${m.text.length}`).join(','),
    ].join('|');
    return createHash('sha256').update(sig).digest('hex');
  }

  private getL1Summary(key: string, fingerprint: string): DuplexCopilotSummarizeResponse | null {
    const entry = this.summaryCacheL1.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now() || entry.fingerprint !== fingerprint) {
      this.summaryCacheL1.delete(key);
      return null;
    }
    // Refresh LRU order.
    this.summaryCacheL1.delete(key);
    this.summaryCacheL1.set(key, entry);
    return entry.response;
  }

  private setL1Summary(key: string, userId: string, leaseId: string, fingerprint: string, response: DuplexCopilotSummarizeResponse) {
    this.summaryCacheL1.delete(key);
    if (this.summaryCacheL1.size >= SUMMARY_CACHE_L1_MAX) {
      const oldestKey = this.summaryCacheL1.keys().next().value;
      if (oldestKey !== undefined) this.summaryCacheL1.delete(oldestKey);
    }
    this.summaryCacheL1.set(key, {
      userId,
      leaseId,
      fingerprint,
      response,
      expiresAt: Date.now() + SUMMARY_CACHE_L1_TTL_MS,
    });
  }

  private async readDbSummaryCache(
    leaseId: string,
    peer: string,
    fingerprint: string,
  ): Promise<DuplexCopilotSummarizeResponse | null> {
    try {
      const { rows: [row] } = await this.db.query<{ fingerprint: string; payload: unknown }>(
        `SELECT fingerprint, payload
          FROM duplex_copilot_summary_cache
          WHERE lease_id = $1 AND peer = $2 AND expires_at > now()`,
        [leaseId, peer],
      );
      if (!row || row.fingerprint !== fingerprint) return null;
      const parsed = duplexCopilotSummarizeResponseSchema.safeParse(row.payload);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private async writeDbSummaryCache(
    leaseId: string,
    peer: string,
    fingerprint: string,
    response: DuplexCopilotSummarizeResponse,
  ): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO duplex_copilot_summary_cache (lease_id, peer, fingerprint, payload, created_at, expires_at)
          VALUES ($1, $2, $3, $4::jsonb, now(), now() + interval '7 days')
          ON CONFLICT (lease_id, peer) DO UPDATE SET
            fingerprint = EXCLUDED.fingerprint,
            payload = EXCLUDED.payload,
            created_at = now(),
            expires_at = EXCLUDED.expires_at`,
        [leaseId, peer, fingerprint, JSON.stringify(response)],
      );
    } catch {
      // Cache persistence must never break core copilot summarize flow.
    }
  }

  /**
   * Fire-and-forget background pre-warming triggered after an inbound SMS/MMS commits for a duplex lease.
   * Deduplicated per (leaseId, peer), concurrency-capped, rate-guarded per user, and L0-filtered for OTPs.
   */
  scheduleInboundPrewarm(input: { userId: string; leaseId: string; peer: string; body: string; userOptedIn: boolean }): void {
    if (this.environment.siteId !== 'duplex' || this.shuttingDown || !input.userOptedIn) return;
    const peer = input.peer.trim();
    if (!input.userId || !input.leaseId || !peer || peer.length > 40) return;
    // L0 fast-path: pure verification code / sensitive auth SMS never needs background LLM pre-warming.
    if (input.body && isSensitiveAuthMessage(peer, input.body)) return;

    // Per-user sliding window guard to prevent spam bursts from exhausting LLM quota.
    const now = Date.now();
    const recent = (this.prewarmUserTimestamps.get(input.userId) ?? [])
      .filter(ts => now - ts < PREWARM_USER_WINDOW_MS);
    if (recent.length >= PREWARM_USER_LIMIT) {
      this.prewarmUserTimestamps.set(input.userId, recent);
      return;
    }
    recent.push(now);
    this.prewarmUserTimestamps.set(input.userId, recent);
    if (this.prewarmUserTimestamps.size > 1000) {
      for (const [uid, list] of this.prewarmUserTimestamps) {
        if (!list.length || now - list[list.length - 1]! >= PREWARM_USER_WINDOW_MS) {
          this.prewarmUserTimestamps.delete(uid);
        }
      }
    }

    const key = this.summaryCacheKey(input.leaseId, peer);
    const task: InboundPrewarmTask = { userId: input.userId, leaseId: input.leaseId, peer };
    if (this.prewarmRunningKeys.has(key)) {
      this.prewarmDirty.set(key, task);
      return;
    }
    if (!this.prewarmQueue.has(key) && this.prewarmQueue.size >= PREWARM_MAX_QUEUE) {
      const oldestKey = this.prewarmQueue.keys().next().value;
      if (oldestKey !== undefined) this.prewarmQueue.delete(oldestKey);
    }
    this.prewarmQueue.set(key, task);
    this.drainPrewarmQueue();
  }

  private drainPrewarmQueue(): void {
    while (!this.shuttingDown && this.prewarmActiveCount < PREWARM_MAX_CONCURRENCY && this.prewarmQueue.size > 0) {
      const next = this.prewarmQueue.entries().next().value as [string, InboundPrewarmTask] | undefined;
      if (!next) break;
      const [key, task] = next;
      this.prewarmQueue.delete(key);
      this.prewarmRunningKeys.add(key);
      this.prewarmActiveCount++;
      void this.runPrewarmTask(key, task);
    }
  }

  private async copilotEnabled(): Promise<boolean> {
    try {
      const { rows: [row] } = await this.db.query<{ copilot_enabled: boolean }>(
        'SELECT copilot_enabled FROM duplex_site_settings WHERE id=1');
      return row?.copilot_enabled !== false;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === '42703' || code === '42P01') return true;
      throw error;
    }
  }

  private async requireCopilotEnabled() {
    if (!await this.copilotEnabled()) {
      throw new ApiFailure(503, 'COPILOT_DISABLED', 'AI Copilot is temporarily disabled');
    }
  }

  private async runPrewarmTask(key: string, task: InboundPrewarmTask): Promise<void> {
    try {
      if (!await this.copilotEnabled()) return;
      if (this.aiGovernance && !await this.aiGovernance.isInboundPrewarmAllowed(task.userId, task.leaseId)) return;
      await this.summarize(task.userId, task.leaseId, task.peer, {});
    } catch (error) {
      console.warn('Duplex copilot inbound prewarm skipped/failed', {
        leaseId: task.leaseId,
        ...safeErrorDetails(error),
      });
    } finally {
      this.prewarmActiveCount = Math.max(0, this.prewarmActiveCount - 1);
      this.prewarmRunningKeys.delete(key);
      const dirty = this.prewarmDirty.get(key);
      if (dirty && !this.shuttingDown) {
        this.prewarmDirty.delete(key);
        this.prewarmQueue.set(key, dirty);
      }
      this.drainPrewarmQueue();
    }
  }

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  /** Verifies local active buyer account and reads lease capability/activity (read-only). */
  private async verifyAccountAndLease(userId: string, leaseId: string) {
    const { rows: [user] } = await this.db.query<{ auth_kind: string; account_status: string }>(
      'SELECT auth_kind,account_status FROM users WHERE id=$1', [userId],
    );
    if (!user || user.auth_kind !== 'LOCAL') {
      throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active local account is required');
    }
    if (user.account_status !== 'ACTIVE') {
      throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', 'Account is not active');
    }
    const { rows: [lease] } = await this.db.query<{ capability_tier: string; active: boolean }>(
      `SELECT capability_tier,(status='ACTIVE' AND expires_at>now()) AS active
        FROM ownline_leases WHERE id=$1 AND user_id=$2`,
      [leaseId, userId],
    );
    if (!lease) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    if (!lease.active) throw new ApiFailure(409, 'LEASE_NOT_ACTIVE', 'Lease is not active');
    const authz = this.aiGovernance
      ? await this.aiGovernance.assertCopilotAllowed(userId, leaseId)
      : { teamId: null, remainingBudget: Number.MAX_SAFE_INTEGER };
    return { ...lease, teamId: authz.teamId, remainingBudget: authz.remainingBudget };
  }

  private translateError(error: unknown): never {
    if (error instanceof ApiFailure) throw error;
    if (error instanceof CopilotFailure) {
      throw new ApiFailure(error.status, error.code, error.message);
    }
    console.error('Duplex copilot unexpected error', safeErrorDetails(error));
    throw new ApiFailure(503, 'COPILOT_UNAVAILABLE', 'Copilot is temporarily unavailable');
  }

  async summarize(
    userId: string,
    leaseId: string,
    peer: string,
    input: DuplexCopilotSummarizeInput,
  ): Promise<DuplexCopilotSummarizeResponse> {
    this.requireSite();
    await this.requireCopilotEnabled();
    const startedAt = Date.now();
    const lease = await this.verifyAccountAndLease(userId, leaseId);
    const thread = await this.outbound.thread(userId, leaseId, peer);
    const filtered = filterThreadForCopilot(thread.items, {
      messageIds: input.messageIds,
      maxMessages: 15,
      peer: thread.peer,
    });

    // L0 short-circuit: OTP-only threads NEVER invoke the LLM.
    if (filtered.messages.length === 0) {
      const isOtpOnly = filtered.filteredOtpCount > 0;
      return duplexCopilotSummarizeResponseSchema.parse({
        filteredOtpCount: filtered.filteredOtpCount,
        category: isOtpOnly ? 'OTP' : 'SYSTEM_NOTICE',
        summaryZh: isOtpOnly
          ? '该对话仅包含验证码/安全校验短信，已由规则层自动过滤，未发送给 AI。'
          : '该对话暂无可供摘要的有效短信内容。',
        needsReply: false,
        checkHints: [],
        suggestedReplies: [],
        model: 'l0-filter',
        latencyMs: Math.max(0, Date.now() - startedAt),
        usage: { inputTokens: 0, outputTokens: 0 },
      });
    }

    // L0 short-circuit: outbound-only thread (user sent messages, no inbound reply yet) -> 0ms honest status, never hallucinate "对方发来".
    if (!filtered.messages.some(m => m.direction === 'IN')) {
      const canFollowUp = thread.canReply && thread.stopped !== true;
      return duplexCopilotSummarizeResponseSchema.parse({
        filteredOtpCount: filtered.filteredOtpCount,
        category: 'HUMAN',
        summaryZh: '你已向对方发出消息，暂未收到对方回复。',
        needsReply: false,
        checkHints: [],
        suggestedReplies: canFollowUp
          ? [
            {
              labelZh: '礼貌跟进',
              draftEn: 'Hi, just following up on my last message—let me know when you have a moment. Thanks!',
              backTranslationZh: '你好，跟进一下我刚才发的消息，有空时告诉我一声，谢谢！',
            },
            {
              labelZh: '确认收到',
              draftEn: 'Hi! Just checking in to make sure my previous message came through.',
              backTranslationZh: '你好！确认一下我之前发的消息你这边收到了吗。',
            },
          ]
          : [],
        model: 'l0-outbound-only',
        latencyMs: Math.max(0, Date.now() - startedAt),
        usage: { inputTokens: 0, outputTokens: 0 },
      });
    }

    const useCache = !input.messageIds || input.messageIds.length === 0;
    const cacheKey = this.summaryCacheKey(leaseId, thread.peer);
    const fingerprint = useCache
      ? this.summaryFingerprint({
        canReply: thread.canReply,
        stopped: thread.stopped === true,
        filteredOtpCount: filtered.filteredOtpCount,
        promptInjectionDetected: filtered.promptInjectionDetected,
        messages: filtered.messages,
      })
      : '';

    if (useCache) {
      const l1Hit = this.getL1Summary(cacheKey, fingerprint);
      if (l1Hit) {
        return { ...l1Hit, latencyMs: Math.max(0, Date.now() - startedAt) };
      }
      const dbHit = await this.readDbSummaryCache(leaseId, thread.peer, fingerprint);
      if (dbHit) {
        this.setL1Summary(cacheKey, userId, leaseId, fingerprint, dbHit);
        return { ...dbHit, latencyMs: Math.max(0, Date.now() - startedAt) };
      }
    }

    const computeSummary = async (): Promise<DuplexCopilotSummarizeResponse> => {
      const result = await this.provider.summarize({
        peer: thread.peer,
        canReply: thread.canReply,
        stopped: thread.stopped === true,
        messages: filtered.messages,
      });

      const mergedHints = mergeCheckHints(
        result.output.checkHints,
        filtered.messages.map(m => m.text),
      );

      // Defense-in-depth: if prompt injection was detected at L0, force RISK_SUSPECT and needsReply=false.
      const category = filtered.promptInjectionDetected ? 'RISK_SUSPECT' : result.output.category;
      const needsReply = filtered.promptInjectionDetected || thread.stopped === true || !thread.canReply
        ? false
        : result.output.needsReply;
      // Defense-in-depth: never offer quick-reply chips on risky, OTP, marketing, stopped, or non-replyable threads.
      const allowSuggestions = needsReply
        && !filtered.promptInjectionDetected
        && thread.stopped !== true
        && thread.canReply
        && category !== 'RISK_SUSPECT'
        && category !== 'OTP'
        && category !== 'MARKETING';
      const suggestedReplies = allowSuggestions
        ? result.output.suggestedReplies
            .filter(item => !isSensitiveAuthMessage('', item.draftEn) && !isSensitiveAuthMessage('', item.backTranslationZh))
            .slice(0, 3)
        : [];

      const response = duplexCopilotSummarizeResponseSchema.parse({
        filteredOtpCount: filtered.filteredOtpCount,
        category,
        summaryZh: result.output.summaryZh,
        needsReply,
        checkHints: mergedHints,
        suggestedReplies,
        model: result.model,
        latencyMs: Math.max(0, Date.now() - startedAt),
        usage: result.usage,
      });
      if (useCache) {
        this.setL1Summary(cacheKey, userId, leaseId, fingerprint, response);
        await this.writeDbSummaryCache(leaseId, thread.peer, fingerprint, response);
      }
      await this.aiGovernance?.recordUsage({
        userId,
        teamId: lease.teamId,
        leaseId,
        feature: 'SUMMARIZE',
        model: result.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        filteredSensitiveCount: filtered.filteredOtpCount,
      });
      return response;
    };

    try {
      if (!useCache) {
        return await computeSummary();
      }
      const inflightKey = `${cacheKey}|${fingerprint}`;
      const existing = this.inflightSummarize.get(inflightKey);
      if (existing) {
        const shared = await existing;
        return { ...shared, latencyMs: Math.max(0, Date.now() - startedAt) };
      }
      const promise = computeSummary().finally(() => {
        if (this.inflightSummarize.get(inflightKey) === promise) {
          this.inflightSummarize.delete(inflightKey);
        }
      });
      this.inflightSummarize.set(inflightKey, promise);
      return await promise;
    } catch (error) {
      this.translateError(error);
    }
  }

  async draft(
    userId: string,
    leaseId: string,
    peer: string,
    input: DuplexCopilotDraftInput,
  ): Promise<DuplexCopilotDraftResponse> {
    this.requireSite();
    await this.requireCopilotEnabled();
    const startedAt = Date.now();
    const lease = await this.verifyAccountAndLease(userId, leaseId);
    const [thread, siteSendEnabled] = await Promise.all([
      this.outbound.thread(userId, leaseId, peer),
      this.outbound.sendEnabled(),
    ]);
    const filtered = filterThreadForCopilot(thread.items, { maxMessages: 15, peer: thread.peer });

    const warnings: DuplexCopilotWarning[] = [];
    if (thread.stopped === true) warnings.push('PEER_STOPPED');
    if (!thread.canReply) warnings.push('CANNOT_REPLY');
    if (!lease.active) warnings.push('LEASE_NOT_ACTIVE');
    if (!includesCapability(lease.capability_tier, 'SEND')) warnings.push('CAPABILITY_NO_SEND');
    if (!siteSendEnabled) warnings.push('SEND_DISABLED');
    if (filtered.promptInjectionDetected) warnings.push('PROMPT_INJECTION_DETECTED');

    try {
      const result = await this.provider.draft({
        peer: thread.peer,
        canReply: thread.canReply,
        stopped: thread.stopped === true,
        tone: input.tone,
        intentZh: input.intentZh,
        messages: filtered.messages,
      });

      if (isMultiSegmentSms(result.output.draftEn)) {
        warnings.push('MULTI_SEGMENT_SMS');
      }

      const mergedHints = mergeCheckHints(result.output.checkHints, [
        input.intentZh,
        result.output.draftEn,
      ]);

      await this.aiGovernance?.recordUsage({
        userId,
        teamId: lease.teamId,
        leaseId,
        feature: 'DRAFT',
        model: result.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        filteredSensitiveCount: filtered.filteredOtpCount,
      });

      return duplexCopilotDraftResponseSchema.parse({
        draftId: randomUUID(),
        draftEn: result.output.draftEn,
        backTranslationZh: result.output.backTranslationZh,
        checkHints: mergedHints,
        warnings,
        filteredOtpCount: filtered.filteredOtpCount,
        model: result.model,
        latencyMs: Math.max(0, Date.now() - startedAt),
        usage: result.usage,
      });
    } catch (error) {
      this.translateError(error);
    }
  }

  async vision(
    userId: string,
    leaseId: string,
    peer: string,
    input: DuplexCopilotVisionInput,
  ): Promise<DuplexCopilotVisionResponse> {
    this.requireSite();
    await this.requireCopilotEnabled();
    const startedAt = Date.now();
    const lease = await this.verifyAccountAndLease(userId, leaseId);

    const inflight = this.visionInflightByUser.get(userId) ?? 0;
    if (inflight >= 2) {
      throw new ApiFailure(429, 'RATE_LIMITED', 'Too many concurrent media analyses; please wait a moment');
    }
    this.visionInflightByUser.set(userId, inflight + 1);
    try {
      const thread = await this.outbound.thread(userId, leaseId, peer);
      const target = thread.items.find(item => item.id === input.messageId);
      if (!target) {
        throw new ApiFailure(404, 'MMS_MEDIA_NOT_FOUND', 'Message not found in this thread');
      }

      const ALLOWED_VISION_MIME = new Set([
        'image/jpeg', 'image/png', 'image/webp', 'image/gif',
        'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/aac', 'audio/amr',
      ]);
      const MAX_MEDIA_BYTES = 6 * 1024 * 1024;
      const normalizeMime = (raw: string): string => {
        const base = (raw.split(';')[0] ?? '').trim().toLowerCase();
        return base === 'image/jpg' ? 'image/jpeg' : base;
      };
      const expectedOrigin = (() => {
        try {
          return new URL(this.environment.values.OWNLINE_PUBLIC_BASE_URL ?? this.environment.values.WEB_ORIGIN).origin;
        } catch {
          return '';
        }
      })();

      let file: { bytes: Buffer; contentType: string; fileName: string } | null = null;
      if (target.direction === 'IN' && Array.isArray(target.attachments) && target.attachments.length > 0) {
        const chosen = input.mediaId
          ? target.attachments.find(a => a.mediaId === input.mediaId)
          : (target.attachments.find(a => ALLOWED_VISION_MIME.has(normalizeMime(a.contentType ?? ''))) ?? target.attachments[0]);
        if (!chosen) {
          throw new ApiFailure(404, 'MMS_MEDIA_NOT_FOUND', 'Attachment not found on message');
        }
        file = await this.outbound.downloadInboundMmsMedia(userId, leaseId, target.id, chosen.mediaId);
      } else if (Array.isArray(target.mediaUrls) && target.mediaUrls.length > 0) {
        for (const rawUrl of target.mediaUrls) {
          try {
            const isRelative = rawUrl.startsWith('/');
            const parsed = isRelative
              ? new URL(rawUrl, expectedOrigin || 'https://local.invalid')
              : new URL(rawUrl);
            if (!isRelative && expectedOrigin && parsed.origin !== expectedOrigin) continue;
            const m = /^\/api\/duplex\/public\/mms-media\/([A-Za-z0-9_-]{24,128})$/.exec(parsed.pathname);
            if (m?.[1]) {
              file = await this.outbound.ownedMmsMedia(userId, leaseId, m[1]);
              break;
            }
          } catch {
            // Ignore malformed URLs; never fetch arbitrary external hosts.
          }
        }
      }

      if (!file || !file.bytes.length) {
        throw new ApiFailure(404, 'MMS_MEDIA_NOT_FOUND', 'No analyzable MMS media found on this message');
      }
      const baseMime = normalizeMime(file.contentType);
      if (!ALLOWED_VISION_MIME.has(baseMime)) {
        throw new ApiFailure(400, 'MMS_MEDIA_TYPE_UNSUPPORTED', 'Media type is not supported for AI analysis');
      }
      if (file.bytes.length > MAX_MEDIA_BYTES) {
        throw new ApiFailure(413, 'MMS_MEDIA_TOO_LARGE', 'Media file exceeds 6MB analysis limit');
      }

      // Drop Buffer reference immediately after encoding to limit heap pressure during upstream I/O.
      const dataBase64 = file.bytes.toString('base64');
      file = null;

      // L0 sensitive-auth (OTP/PIN/reset-link/temp-password/CVV) & prompt-injection sanitization for caption.
      const rawCaption = (target.text ?? '').trim().slice(0, 1000);
      const captionIsOtp = rawCaption.length > 0 && isSensitiveAuthMessage('', rawCaption);
      const safeCaption = captionIsOtp ? '' : rawCaption;
      const captionInjection = target.direction === 'IN' && rawCaption.length > 0 && hasPromptInjection(rawCaption);

      const filtered = filterThreadForCopilot(thread.items, { maxMessages: 10, peer: thread.peer });
      const totalFilteredOtp = filtered.filteredOtpCount + (captionIsOtp ? 1 : 0);

      try {
        const result = await this.provider.analyzeMedia({
          peer: thread.peer,
          canReply: thread.canReply,
          stopped: thread.stopped === true,
          mimeType: baseMime,
          dataBase64,
          caption: safeCaption,
          questionZh: input.questionZh,
          messages: filtered.messages,
        });

        const extractedText = result.output.extractedText ?? '';
        const extractedIsOtp = extractedText.length > 0 && isSensitiveAuthMessage('', extractedText);
        const injectionDetected = filtered.promptInjectionDetected
          || captionInjection
          || (extractedText.length > 0 && hasPromptInjection(extractedText));

        const mergedHints = mergeCheckHints(result.output.checkHints, [
          safeCaption,
          extractedIsOtp ? '' : extractedText,
        ]).slice(0, 20);
        const category = injectionDetected
          ? 'RISK_SUSPECT'
          : (extractedIsOtp ? 'OTP' : result.output.category);
        const needsReply = injectionDetected || extractedIsOtp || thread.stopped === true || !thread.canReply
          ? false
          : result.output.needsReply;
        const allowSuggestions = needsReply
          && !injectionDetected
          && !extractedIsOtp
          && thread.stopped !== true
          && thread.canReply
          && category !== 'RISK_SUSPECT'
          && category !== 'OTP'
          && category !== 'MARKETING';
        const suggestedReplies = allowSuggestions
          ? result.output.suggestedReplies
              .filter(item => !isSensitiveAuthMessage('', item.draftEn) && !isSensitiveAuthMessage('', item.backTranslationZh))
              .slice(0, 3)
          : [];

        await this.aiGovernance?.recordUsage({
          userId,
          teamId: lease.teamId,
          leaseId,
          feature: 'VISION',
          model: result.model,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          filteredSensitiveCount: totalFilteredOtp,
        });

        return duplexCopilotVisionResponseSchema.parse({
          filteredOtpCount: totalFilteredOtp,
          category,
          summaryZh: injectionDetected
            ? '检测到图片/语音或对话中含可疑诱导指令，已拦截自动回复建议，请谨慎核实。'
            : result.output.summaryZh,
          extractedText: extractedIsOtp ? undefined : (extractedText || undefined),
          needsReply,
          checkHints: mergedHints,
          suggestedReplies,
          model: result.model,
          latencyMs: Math.max(0, Date.now() - startedAt),
          usage: result.usage,
        });
      } catch (error) {
        return this.translateError(error);
      }
    } finally {
      const cur = this.visionInflightByUser.get(userId) ?? 1;
      if (cur <= 1) this.visionInflightByUser.delete(userId);
      else this.visionInflightByUser.set(userId, cur - 1);
    }
  }

  async callBrief(
    userId: string,
    leaseId: string,
    peer: string,
    input: DuplexCopilotCallBriefInput,
  ): Promise<DuplexCopilotCallBriefResponse> {
    this.requireSite();
    await this.requireCopilotEnabled();
    const startedAt = Date.now();
    const lease = await this.verifyAccountAndLease(userId, leaseId);
    const thread = await this.outbound.thread(userId, leaseId, peer);
    const filtered = filterThreadForCopilot(thread.items, { maxMessages: 12, peer: thread.peer });
    const goal = input.goalZh?.trim() ?? '';

    // L0 short-circuit: no usable non-OTP messages and no explicit goal -> avoid unnecessary LLM call.
    if (filtered.messages.length === 0 && !goal) {
      const canFollowUp = thread.canReply && thread.stopped !== true;
      return duplexCopilotCallBriefResponseSchema.parse({
        scenarioZh: '通用美式电话开场与核对',
        openingEn: 'Hi, this is Alex calling regarding our recent inquiry. Do you have a quick minute?',
        openingZh: '你好，我是 Alex，打来确认一下我们近期的沟通事项，方便聊一分钟吗？',
        keyLines: [
          {
            labelZh: '请放慢语速',
            sayEn: 'Could you please speak a little slower so I can take notes?',
            meaningZh: '能麻烦您说慢一点吗，我记一下？',
          },
          {
            labelZh: '请短信确认',
            sayEn: 'Could you text the details to this number after our call?',
            meaningZh: '挂断后能把具体细节发短信到这个号码吗？',
          },
        ],
        checkHints: [],
        followUpDraftEn: canFollowUp ? 'Thanks for the call! Please text me here if anything changes.' : '',
        followUpBackZh: canFollowUp ? '谢谢接听！如有任何变动请随时发短信告诉我。' : '',
        riskFlagged: false,
        model: 'l0-template',
        latencyMs: Math.max(0, Date.now() - startedAt),
        usage: { inputTokens: 0, outputTokens: 0 },
      });
    }

    // L0 defense-in-depth: block untrusted prompt-injection threads from generating outbound follow-ups.
    if (filtered.promptInjectionDetected) {
      return duplexCopilotCallBriefResponseSchema.parse({
        scenarioZh: '高风险会话提醒（检测到可疑诱导短信）',
        openingEn: 'Hi, I am calling to independently verify the request before taking any action.',
        openingZh: '你好，我致电是想先独立核实这项请求，暂不执行任何操作。',
        keyLines: [
          {
            labelZh: '拒绝泄露信息',
            sayEn: 'I cannot share verification codes, passwords, or payment details over the phone.',
            meaningZh: '我无法在电话中提供验证码、密码或付款信息。',
          },
          {
            labelZh: '改走官方渠道',
            sayEn: 'I will verify this directly through your official website or support line.',
            meaningZh: '我会通过你们官方网站或官方客服直接核实。',
          },
        ],
        checkHints: [],
        followUpDraftEn: '',
        followUpBackZh: '',
        riskFlagged: true,
        model: 'l0-guard',
        latencyMs: Math.max(0, Date.now() - startedAt),
        usage: { inputTokens: 0, outputTokens: 0 },
      });
    }

    try {
      const result = await this.provider.callBrief({
        peer: thread.peer,
        goalZh: goal || undefined,
        messages: filtered.messages,
      });

      const mergedHints = mergeCheckHints(result.output.checkHints, [
        ...filtered.messages.map(m => m.text),
        goal,
      ]).slice(0, 20);

      const allowFollowUp = thread.canReply
        && thread.stopped !== true
        && !isSensitiveAuthMessage('', result.output.followUpDraftEn)
        && !isSensitiveAuthMessage('', result.output.followUpBackZh);

      await this.aiGovernance?.recordUsage({
        userId,
        teamId: lease.teamId,
        leaseId,
        feature: 'CALL_BRIEF',
        model: result.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        filteredSensitiveCount: filtered.filteredOtpCount,
      });

      return duplexCopilotCallBriefResponseSchema.parse({
        scenarioZh: result.output.scenarioZh,
        openingEn: result.output.openingEn,
        openingZh: result.output.openingZh,
        keyLines: result.output.keyLines,
        checkHints: mergedHints,
        followUpDraftEn: allowFollowUp ? result.output.followUpDraftEn : '',
        followUpBackZh: allowFollowUp ? result.output.followUpBackZh : '',
        riskFlagged: false,
        model: result.model,
        latencyMs: Math.max(0, Date.now() - startedAt),
        usage: result.usage,
      });
    } catch (error) {
      this.translateError(error);
    }
  }

  /**
   * Generates targeted per-customer English replies across up to 50 peers in parallel (bounded concurrency pool),
   * automatically classifying each inbound reply into actionable triage buckets so high-volume buyers can review & send
   * hundreds of replies without manually swiping one by one.
   */
  async batchReply(
    userId: string,
    leaseId: string,
    input: DuplexCopilotBatchReplyInput,
  ): Promise<DuplexCopilotBatchReplyResponse> {
    this.requireSite();
    await this.requireCopilotEnabled();
    const startedAt = Date.now();
    const lease = await this.verifyAccountAndLease(userId, leaseId);

    const inflight = this.batchReplyInflightByUser.get(userId) ?? 0;
    if (inflight >= 1) {
      throw new ApiFailure(429, 'RATE_LIMITED', 'A batch reply generation is already in progress; please wait');
    }
    this.batchReplyInflightByUser.set(userId, inflight + 1);
    try {
      return await this.runBatchReply(userId, leaseId, lease.teamId, lease.remainingBudget, input, startedAt);
    } finally {
      const next = (this.batchReplyInflightByUser.get(userId) ?? 1) - 1;
      if (next <= 0) this.batchReplyInflightByUser.delete(userId);
      else this.batchReplyInflightByUser.set(userId, next);
    }
  }

  private async runBatchReply(
    userId: string,
    leaseId: string,
    teamId: string | null,
    initialRemainingBudget: number,
    input: DuplexCopilotBatchReplyInput,
    startedAt: number,
  ): Promise<DuplexCopilotBatchReplyResponse> {

    const uniquePeers: string[] = [];
    const seen = new Set<string>();
    for (const raw of input.peers) {
      const p = raw.trim();
      if (!p || seen.has(p)) continue;
      seen.add(p);
      uniquePeers.push(p);
    }

    const userInstruction = input.instructionZh.trim();
    const defaultIntent = '根据对方最新一条来信的具体内容与上下文，直接、自然、有针对性地用美式英文回复对方的问题或诉求；简洁真诚，不要答非所问。';
    const effectiveIntent = userInstruction.length > 0
      ? `按以下统一回复方针，结合对方最新来信的内容有针对性地拟定英文回复：${userInstruction}`
      : defaultIntent;

    const classifyInbound = (text: string): { bucket: DuplexCopilotBatchReplyIntentBucket; labelZh: string; recommend: boolean } => {
      const t = text.trim();
      if (/\b(not interested|no thanks|no thank you|wrong number|don'?t text|do not text|leave me alone|remove me|take me off|unsubscribe|stop texting)\b/i.test(t)) {
        return { bucket: 'DECLINE_OPT_OUT', labelZh: '无意向 / 拒接', recommend: false };
      }
      if (looksLikeMarketing(t) || looksLikeSystemNotice(t)) {
        return { bucket: 'NO_REPLY_NEEDED', labelZh: '系统 / 通知', recommend: false };
      }
      if (/\b(interested|price|pricing|cost|how much|quote|details|more info|tell me more|yes|sure|sounds good|available|free|schedule|call|meet|demo|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today|week|am|pm)\b|\?/i.test(t)) {
        return { bucket: 'INTERESTED', labelZh: '有意向 / 询价约时', recommend: true };
      }
      return { bucket: 'GENERAL', labelZh: '普通回复', recommend: true };
    };

    const results = new Array<DuplexCopilotBatchReplyItem>(uniquePeers.length);
    let lastModel = 'l0-batch';
    let cursor = 0;
    // Shared remaining quota counter across parallel workers so a 50-peer batch can NEVER overshoot monthly/team caps.
    let remainingBudget = Math.max(0, initialRemainingBudget);
    const concurrency = Math.min(6, Math.max(1, uniquePeers.length));

    const runOne = async (idx: number) => {
      const peer = uniquePeers[idx]!;
      try {
        const thread = await this.outbound.thread(userId, leaseId, peer);
        const summaryFiltered = filterThreadForCopilot(thread.items, { maxMessages: 15, peer: thread.peer });
        const filtered = filterThreadForCopilot(thread.items, { maxMessages: 12, peer: thread.peer });
        const inboundMsgs = filtered.messages.filter(m => m.direction === 'IN');
        const latestIn = inboundMsgs.at(-1)?.text ?? '';
        const latestSnippet = latestIn.slice(0, 360);

        if (thread.stopped === true || (latestIn && isStopKeywordSms(latestIn))) {
          results[idx] = {
            peer: thread.peer, status: 'SKIPPED', intentBucket: 'DECLINE_OPT_OUT', intentLabelZh: '已退订 STOP',
            latestInbound: latestSnippet, summaryZh: '对方已发送退订指令（STOP），自动跳过。',
            draftEn: '', backTranslationZh: '', recommendedSend: false, skipReason: 'RECIPIENT_OPTED_OUT',
          };
          return;
        }
        if (!thread.canReply) {
          results[idx] = {
            peer: thread.peer, status: 'SKIPPED', intentBucket: 'NO_REPLY_NEEDED', intentLabelZh: '不可回复号段',
            latestInbound: latestSnippet, summaryZh: '该号码不支持双向回复，自动跳过。',
            draftEn: '', backTranslationZh: '', recommendedSend: false, skipReason: 'CANNOT_REPLY',
          };
          return;
        }
        if (filtered.promptInjectionDetected) {
          results[idx] = {
            peer: thread.peer, status: 'SKIPPED', intentBucket: 'RISK', intentLabelZh: '高风险隔离',
            latestInbound: latestSnippet, summaryZh: '检测到可疑诱导或注入内容，已自动隔离不群回。',
            draftEn: '', backTranslationZh: '', recommendedSend: false, skipReason: 'PROMPT_INJECTION_DETECTED',
          };
          return;
        }
        if (filtered.messages.length === 0) {
          results[idx] = {
            peer: thread.peer, status: 'SKIPPED', intentBucket: 'NO_REPLY_NEEDED',
            intentLabelZh: filtered.filteredOtpCount > 0 ? '验证码已过滤' : '无有效内容',
            latestInbound: '',
            summaryZh: filtered.filteredOtpCount > 0 ? '仅含验证码短信，已自动过滤跳过。' : '暂无有效对话内容，自动跳过。',
            draftEn: '', backTranslationZh: '', recommendedSend: false, skipReason: 'NO_USABLE_MESSAGES',
          };
          return;
        }
        if (inboundMsgs.length === 0) {
          results[idx] = {
            peer: thread.peer, status: 'SKIPPED', intentBucket: 'NO_REPLY_NEEDED', intentLabelZh: '暂未回复',
            latestInbound: '', summaryZh: '对方尚未回复，请使用「批量跟进」触达。',
            draftEn: '', backTranslationZh: '', recommendedSend: false, skipReason: 'NO_INBOUND_YET',
          };
          return;
        }

        const triage = classifyInbound(latestIn);
        // Check L1 summary cache using summarize()'s 15-message window fingerprint so cache lookups align on long threads.
        const fingerprint = this.summaryFingerprint({
          canReply: thread.canReply,
          stopped: false,
          filteredOtpCount: summaryFiltered.filteredOtpCount,
          promptInjectionDetected: summaryFiltered.promptInjectionDetected,
          messages: summaryFiltered.messages,
        });
        const cachedL1 = this.getL1Summary(this.summaryCacheKey(leaseId, thread.peer), fingerprint);
        const cachedSummaryZh = cachedL1 ? cachedL1.summaryZh.slice(0, 260) : '';
        if (cachedL1 && cachedL1.category === 'RISK_SUSPECT') {
          results[idx] = {
            peer: thread.peer, status: 'SKIPPED', intentBucket: 'RISK', intentLabelZh: '高风险隔离',
            latestInbound: latestSnippet, summaryZh: (cachedSummaryZh || '已标记为高风险来信，自动隔离。').slice(0, 260),
            draftEn: '', backTranslationZh: '', recommendedSend: false, skipReason: 'RISK_SUSPECT',
          };
          return;
        }

        // Skip LLM cost for pure decline/system notices unless user explicitly supplied a custom instruction.
        if (!triage.recommend && !userInstruction) {
          results[idx] = {
            peer: thread.peer, status: 'SKIPPED', intentBucket: triage.bucket, intentLabelZh: triage.labelZh,
            latestInbound: latestSnippet,
            summaryZh: (cachedSummaryZh || (triage.bucket === 'DECLINE_OPT_OUT' ? '对方表示无意向或发错号，默认跳过不打扰。' : '系统/推广通知，无需回复。')).slice(0, 260),
            draftEn: '', backTranslationZh: '', recommendedSend: false, skipReason: triage.bucket,
          };
          return;
        }

        // Enforce per-call quota reservation before invoking LLM so batchReply never overshoots user/team cap.
        if (remainingBudget <= 0) {
          results[idx] = {
            peer: thread.peer, status: 'SKIPPED', intentBucket: triage.bucket, intentLabelZh: 'AI 额度不足',
            latestInbound: latestSnippet,
            summaryZh: (cachedSummaryZh || '本月个人或团队 AI 调用额度已达上限，已跳过后续生成。').slice(0, 260),
            draftEn: '', backTranslationZh: '', recommendedSend: false, skipReason: 'AI_QUOTA_EXCEEDED',
          };
          return;
        }
        remainingBudget -= 1;

        const draft = await this.provider.draft({
          peer: thread.peer,
          canReply: thread.canReply,
          stopped: false,
          tone: input.tone,
          intentZh: effectiveIntent,
          messages: filtered.messages,
        });
        lastModel = draft.model;
        await this.aiGovernance?.recordUsage({
          userId,
          teamId,
          leaseId,
          feature: 'BATCH_REPLY',
          model: draft.model,
          inputTokens: draft.usage.inputTokens,
          outputTokens: draft.usage.outputTokens,
          filteredSensitiveCount: filtered.filteredOtpCount,
        });
        results[idx] = {
          peer: thread.peer,
          status: 'READY',
          intentBucket: triage.bucket,
          intentLabelZh: triage.labelZh,
          latestInbound: latestSnippet,
          summaryZh: (cachedSummaryZh || `对方来信：${latestSnippet.slice(0, 80)}`).slice(0, 260),
          draftEn: draft.output.draftEn.slice(0, 1600),
          backTranslationZh: draft.output.backTranslationZh.slice(0, 600),
          recommendedSend: triage.recommend,
          skipReason: triage.recommend ? null : triage.bucket,
        };
      } catch (error) {
        results[idx] = {
          peer, status: 'ERROR', intentBucket: 'GENERAL', intentLabelZh: '生成失败',
          latestInbound: '', summaryZh: '', draftEn: '', backTranslationZh: '',
          recommendedSend: false,
          skipReason: error instanceof ApiFailure ? String(error.message).slice(0, 140) : 'GENERATION_FAILED',
        };
      }
    };

    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (true) {
          const next = cursor++;
          if (next >= uniquePeers.length) break;
          await runOne(next);
        }
      }),
    );

    return duplexCopilotBatchReplyResponseSchema.parse({
      items: results,
      model: lastModel,
      latencyMs: Math.max(0, Date.now() - startedAt),
    });
  }
}
