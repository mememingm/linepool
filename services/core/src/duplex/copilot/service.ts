import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  duplexCopilotCallBriefResponseSchema,
  duplexCopilotDraftResponseSchema,
  duplexCopilotSummarizeResponseSchema,
  duplexCopilotVisionResponseSchema,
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
import { includesCapability } from '../capabilities.js';
import { DuplexOutboundService } from '../outbound.js';
import { filterThreadForCopilot, hasPromptInjection, isMultiSegmentSms, isOtpSms, mergeCheckHints } from './filter.js';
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
  private readonly visionInflightByUser = new Map<string, number>();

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

  async vision(
    userId: string,
    leaseId: string,
    peer: string,
    input: DuplexCopilotVisionInput,
  ): Promise<DuplexCopilotVisionResponse> {
    this.requireSite();
    const startedAt = Date.now();
    await this.verifyAccountAndLease(userId, leaseId);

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

      // L0 OTP & prompt-injection sanitization for caption.
      const rawCaption = (target.text ?? '').trim().slice(0, 1000);
      const captionIsOtp = rawCaption.length > 0 && isOtpSms(rawCaption);
      const safeCaption = captionIsOtp ? '' : rawCaption;
      const captionInjection = target.direction === 'IN' && rawCaption.length > 0 && hasPromptInjection(rawCaption);

      const filtered = filterThreadForCopilot(thread.items, { maxMessages: 10 });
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
        const extractedIsOtp = extractedText.length > 0 && isOtpSms(extractedText);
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
              .filter(item => !isOtpSms(item.draftEn) && !isOtpSms(item.backTranslationZh))
              .slice(0, 3)
          : [];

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
    const startedAt = Date.now();
    await this.verifyAccountAndLease(userId, leaseId);
    const thread = await this.outbound.thread(userId, leaseId, peer);
    const filtered = filterThreadForCopilot(thread.items, { maxMessages: 12 });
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
        && !isOtpSms(result.output.followUpDraftEn)
        && !isOtpSms(result.output.followUpBackZh);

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
}
