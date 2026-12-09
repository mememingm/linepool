import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  duplexCopilotDraftResponseSchema,
  duplexCopilotSummarizeResponseSchema,
  type DuplexCopilotDraftInput,
  type DuplexCopilotDraftResponse,
  type DuplexCopilotSummarizeInput,
  type DuplexCopilotSummarizeResponse,
  type DuplexCopilotWarning,
} from '@linepool/contracts/ownline';
import { Database } from '../../database.js';
import { Environment } from '../../environment.js';
import { safeErrorDetails } from '../../error-summary.js';
import { ApiFailure } from '../../http.js';
import { includesCapability } from '../capabilities.js';
import { DuplexOutboundService } from '../outbound.js';
import { filterThreadForCopilot, isMultiSegmentSms, isOtpSms, mergeCheckHints } from './filter.js';
import { CopilotFailure, DUPLEX_COPILOT_PROVIDER, type CopilotProvider } from './provider.js';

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
export class DuplexCopilotService {
  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    private readonly outbound: DuplexOutboundService,
    @Inject(DUPLEX_COPILOT_PROVIDER) private readonly provider: CopilotProvider,
  ) {}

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
    return lease;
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
    const startedAt = Date.now();
    await this.verifyAccountAndLease(userId, leaseId);
    const thread = await this.outbound.thread(userId, leaseId, peer);
    const filtered = filterThreadForCopilot(thread.items, {
      messageIds: input.messageIds,
      maxMessages: 15,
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

    try {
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
            .filter(item => !isOtpSms(item.draftEn) && !isOtpSms(item.backTranslationZh))
            .slice(0, 3)
        : [];

      return duplexCopilotSummarizeResponseSchema.parse({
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
    const startedAt = Date.now();
    const lease = await this.verifyAccountAndLease(userId, leaseId);
    const [thread, siteSendEnabled] = await Promise.all([
      this.outbound.thread(userId, leaseId, peer),
      this.outbound.sendEnabled(),
    ]);
    const filtered = filterThreadForCopilot(thread.items, { maxMessages: 15 });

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
}
