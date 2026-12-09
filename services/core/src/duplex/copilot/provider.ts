import {
  duplexCopilotModelDraftOutputSchema,
  duplexCopilotModelSummaryOutputSchema,
  type DuplexCopilotCategory,
  type DuplexCopilotErrorCode,
  type DuplexCopilotModelDraftOutput,
  type DuplexCopilotModelSummaryOutput,
  type DuplexCopilotSuggestedReply,
  type DuplexCopilotTone,
  type DuplexCopilotUsage,
} from '@linepool/contracts/ownline';
import { safeErrorDetails } from '../../error-summary.js';
import {
  extractRuleCheckHints,
  hasPromptInjection,
  isStopKeywordSms,
  looksLikeMarketing,
  looksLikeSystemNotice,
  type FilteredContextMessage,
} from './filter.js';
import { buildDraftPrompt, buildSummarizePrompt, type ChatMessage } from './prompts.js';

export const DUPLEX_COPILOT_PROVIDER = Symbol('DUPLEX_COPILOT_PROVIDER');

export class CopilotFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: DuplexCopilotErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CopilotFailure';
  }
}

export type CopilotSummarizeRequest = {
  peer: string;
  canReply: boolean;
  stopped: boolean;
  messages: readonly FilteredContextMessage[];
};

export type CopilotDraftRequest = {
  peer: string;
  canReply: boolean;
  stopped: boolean;
  tone: DuplexCopilotTone;
  intentZh: string;
  messages: readonly FilteredContextMessage[];
};

export type CopilotResult<T> = {
  output: T;
  model: string;
  usage: DuplexCopilotUsage;
};

export interface CopilotProvider {
  summarize(request: CopilotSummarizeRequest): Promise<CopilotResult<DuplexCopilotModelSummaryOutput>>;
  draft(request: CopilotDraftRequest): Promise<CopilotResult<DuplexCopilotModelDraftOutput>>;
}

export type CopilotProviderConfig = {
  mode: 'mock' | 'real';
  baseUrl?: string;
  apiKey?: string;
  modelFast: string;
  modelSmart: string;
  timeoutMs: number;
};

function sanitizeModelName(model: string): string {
  const cleaned = model.trim().replace(/[^\w./:@-]/g, '').slice(0, 120);
  return cleaned || 'unknown-model';
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1]!.trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) return trimmed.slice(firstBrace, lastBrace + 1);
  return trimmed;
}

// ---------------------------------------------------------------- Mock provider (default, offline deterministic)

function mockTranslateZhToEn(intentZh: string, tone: DuplexCopilotTone): { draftEn: string; backTranslationZh: string } {
  const text = intentZh.trim();
  const hints = extractRuleCheckHints(text);
  const parts: string[] = [];

  // Preserve key semantic cues deterministically for offline testing & smoke evaluation.
  const hasNegation = /(?:不能|不行|不要|不会|不在|不确定|不需要|还不确定|先不|别取消|千万别|没法|无法|去不了|来不了|不要发货|暂不|拒绝|除非|直到|没空|不再)/.test(text);
  const hasCancel = /取消/.test(text);
  const hasDontCancel = /(?:不要取消|别取消|千万别取消)/.test(text);
  const hasDontShip = /(?:不要发货|别发货|先别发货|确认前不要发)/.test(text);
  const hasDontReschedule = /(?:不需要改期|不用改期|不改期)/.test(text);
  const hasReschedule = !hasDontReschedule && /(?:改期|改到|调整到|换到|重新安排)/.test(text);
  const hasWrongNumber = /(?:打错了|发错了|不是本人|认错人)/.test(text);
  const hasConfirm = /(?:确认|好的|收到|没问题|可以)/.test(text);

  const dateVals = hints.filter(h => h.kind === 'DATE_TIME').map(h => h.value);
  const amtVals = hints.filter(h => h.kind === 'AMOUNT').map(h => h.value);

  if (hasWrongNumber) {
    parts.push('Sorry, I think you have the wrong number.');
  } else if (hasDontCancel) {
    parts.push('Please do not cancel my appointment/order.');
  } else if (hasDontShip) {
    parts.push('Please do not ship until I confirm.');
  } else if (hasDontReschedule) {
    parts.push("Got it, confirmed—no need to reschedule.");
  } else if (hasReschedule) {
    parts.push(hasNegation ? "I can't make the original time and need to reschedule." : 'Could we reschedule?');
  } else if (hasNegation && hasCancel) {
    parts.push("I can't make it, please cancel.");
  } else if (hasNegation) {
    parts.push("Got it—I won't do that right now.");
  } else if (hasConfirm) {
    parts.push('Got it, confirmed.');
  } else {
    parts.push('Thanks for reaching out.');
  }

  if (dateVals.length) parts.push(`Time: ${dateVals.join(', ')}.`);
  if (amtVals.length) parts.push(`Amount: ${amtVals.join(', ')}.`);

  const prefix = tone === 'POLITE' ? 'Hi, ' : '';
  const suffix = tone === 'POLITE' ? ' Thank you!' : '';
  const draftEn = `${prefix}${parts.join(' ')}${suffix}`.trim().slice(0, 1600);

  // Faithful Chinese back-translation reflecting the mock draft and preserved entities.
  const backParts: string[] = [];
  if (hasWrongNumber) backParts.push('抱歉，您可能发错号码了。');
  else if (hasDontCancel) backParts.push('请不要取消我的预约/订单。');
  else if (hasDontShip) backParts.push('在我确认之前请不要发货。');
  else if (hasDontReschedule) backParts.push('收到，已确认，不需要改期。');
  else if (hasReschedule) backParts.push(hasNegation ? '原定时间我无法参加，需要改期。' : '我们可以改期吗？');
  else if (hasNegation && hasCancel) backParts.push('我去不了，请帮忙取消。');
  else if (hasNegation) backParts.push('明白，我暂时不会/不能这样做。');
  else if (hasConfirm) backParts.push('收到，已确认。');
  else backParts.push('谢谢联系。');

  if (dateVals.length) backParts.push(`时间：${dateVals.join('、')}。`);
  if (amtVals.length) backParts.push(`金额：${amtVals.join('、')}。`);
  if (tone === 'POLITE') backParts.push('（礼貌语气）');

  return { draftEn, backTranslationZh: backParts.join('') };
}

export class MockCopilotProvider implements CopilotProvider {
  constructor(private readonly options: { simulateError?: 'TIMEOUT' | 'UNAVAILABLE' | 'INVALID_OUTPUT' } = {}) {}

  private maybeFail() {
    if (this.options.simulateError === 'TIMEOUT') {
      throw new CopilotFailure(504, 'COPILOT_TIMEOUT', 'Copilot request timed out');
    }
    if (this.options.simulateError === 'UNAVAILABLE') {
      throw new CopilotFailure(503, 'COPILOT_UNAVAILABLE', 'Copilot service is unavailable');
    }
    if (this.options.simulateError === 'INVALID_OUTPUT') {
      throw new CopilotFailure(502, 'COPILOT_INVALID_OUTPUT', 'Copilot returned an invalid structured response');
    }
  }

  async summarize(request: CopilotSummarizeRequest): Promise<CopilotResult<DuplexCopilotModelSummaryOutput>> {
    this.maybeFail();
    const inbound = request.messages.filter(m => m.direction === 'IN');
    const latest = inbound.at(-1) ?? request.messages.at(-1);
    const latestText = latest?.text ?? '';
    const allText = request.messages.map(m => m.text).join('\n');
    const checkHints = extractRuleCheckHints(allText);

    let category: DuplexCopilotCategory = 'HUMAN';
    let needsReply = request.canReply && !request.stopped && Boolean(inbound.length);
    let summaryZh = '';

    if (inbound.some(m => hasPromptInjection(m.text))) {
      category = 'RISK_SUSPECT';
      needsReply = false;
      summaryZh = '检测到可疑诱导或提示词注入短信，请勿按对方指令回复或转账。';
    } else if (request.stopped || isStopKeywordSms(latestText)) {
      category = 'SYSTEM_NOTICE';
      needsReply = false;
      summaryZh = '对方已发送退订指令（STOP），请勿继续向该号码发送短信。';
    } else if (/\bwrong\s+number\b/i.test(latestText)) {
      category = 'HUMAN';
      needsReply = false;
      summaryZh = '对方表示您发错号码了（wrong number），通常无需继续打扰。';
    } else if (looksLikeMarketing(latestText)) {
      category = 'MARKETING';
      needsReply = false;
      summaryZh = '这是一条促销/营销类短信通知，一般无需回复。';
    } else if (!request.canReply || looksLikeSystemNotice(latestText)) {
      category = 'SYSTEM_NOTICE';
      needsReply = false;
      summaryZh = '这是一条系统/服务通知短信，请核对其中关键时间与金额信息。';
    } else {
      category = 'HUMAN';
      needsReply = request.canReply && !request.stopped;
      summaryZh = '对方发来一条真人沟通短信，请核对关键时间、金额与否定条件后决定回复。';
    }

    // Append concrete extracted entities so mock summaries preserve date/amount/negation fidelity.
    const hintTags = checkHints.slice(0, 4).map(h => h.value);
    if (hintTags.length) {
      summaryZh = `${summaryZh}（关键信息：${hintTags.join(' / ')}）`;
    }

    const suggestedReplies: DuplexCopilotSuggestedReply[] = [];
    if (needsReply && category === 'HUMAN' && request.canReply && !request.stopped) {
      const firstDate = checkHints.find(h => h.kind === 'DATE_TIME')?.value;
      const firstAmt = checkHints.find(h => h.kind === 'AMOUNT')?.value;
      if (firstDate) {
        suggestedReplies.push({
          labelZh: `确认 ${firstDate}`.slice(0, 36),
          draftEn: `Sounds good, ${firstDate} works for me. Thanks!`,
          backTranslationZh: `好的，${firstDate} 我可以，谢谢！`,
        });
        suggestedReplies.push({
          labelZh: '申请改期',
          draftEn: `Sorry, ${firstDate} is a bit tight for me. Could we find another time?`,
          backTranslationZh: `抱歉，${firstDate} 我这边不太方便，我们能换个时间吗？`,
        });
      } else if (firstAmt) {
        suggestedReplies.push({
          labelZh: `确认 ${firstAmt}`.slice(0, 36),
          draftEn: `Got it, ${firstAmt} works for me. Thanks for letting me know.`,
          backTranslationZh: `收到，${firstAmt} 没问题，谢谢告知。`,
        });
        suggestedReplies.push({
          labelZh: '询问付款细节',
          draftEn: `Thanks! Could you share the payment details for the ${firstAmt}?`,
          backTranslationZh: `谢谢！能发一下这笔 ${firstAmt} 的付款方式和细节吗？`,
        });
      } else {
        suggestedReplies.push({
          labelZh: '好的收到',
          draftEn: 'Got it, thanks for the update!',
          backTranslationZh: '收到，谢谢告知！',
        });
        suggestedReplies.push({
          labelZh: '稍后回复',
          draftEn: "Thanks for reaching out—I'll check and get back to you shortly.",
          backTranslationZh: '谢谢联系，我核对一下稍后回复你。',
        });
      }
      suggestedReplies.push({
        labelZh: '询问更多细节',
        draftEn: 'Thanks! Could you share a bit more detail on this?',
        backTranslationZh: '谢谢！能再多说明一下具体细节吗？',
      });
    }

    const parsed = duplexCopilotModelSummaryOutputSchema.parse({
      category,
      summaryZh: summaryZh.slice(0, 400),
      needsReply,
      checkHints,
      suggestedReplies: suggestedReplies.slice(0, 3),
    });

    const inputTokens = estimateTokens(allText) + 120;
    const outputTokens = estimateTokens(JSON.stringify(parsed));
    return {
      output: parsed,
      model: 'mock-copilot-fast',
      usage: { inputTokens, outputTokens },
    };
  }

  async draft(request: CopilotDraftRequest): Promise<CopilotResult<DuplexCopilotModelDraftOutput>> {
    this.maybeFail();
    const { draftEn, backTranslationZh } = mockTranslateZhToEn(request.intentZh, request.tone);
    const checkHints = extractRuleCheckHints(`${request.intentZh}\n${draftEn}`);
    const parsed = duplexCopilotModelDraftOutputSchema.parse({
      draftEn,
      backTranslationZh,
      checkHints,
    });
    const contextText = request.messages.map(m => m.text).join('\n');
    const inputTokens = estimateTokens(contextText + request.intentZh) + 160;
    const outputTokens = estimateTokens(JSON.stringify(parsed));
    return {
      output: parsed,
      model: 'mock-copilot-smart',
      usage: { inputTokens, outputTokens },
    };
  }
}

// ---------------------------------------------------------------- Real OpenAI-compatible provider (native fetch)

type OpenAiChatResponse = {
  model?: unknown;
  choices?: Array<{ message?: { content?: unknown } }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
};

export class OpenAiCompatibleCopilotProvider implements CopilotProvider {
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly modelFast: string;
  private readonly modelSmart: string;
  private readonly timeoutMs: number;

  constructor(config: CopilotProviderConfig) {
    const base = (config.baseUrl ?? '').trim().replace(/\/+$/, '');
    this.endpoint = base
      ? (base.endsWith('/chat/completions') ? base : `${base}/chat/completions`)
      : '';
    this.apiKey = (config.apiKey ?? '').trim();
    this.modelFast = sanitizeModelName(config.modelFast);
    this.modelSmart = sanitizeModelName(config.modelSmart);
    this.timeoutMs = config.timeoutMs;
  }

  private async callChat(model: string, messages: ChatMessage[]): Promise<{
    rawContent: string;
    actualModel: string;
    usage: DuplexCopilotUsage;
  }> {
    if (!this.endpoint || !this.apiKey) {
      throw new CopilotFailure(503, 'COPILOT_UNAVAILABLE', 'Copilot provider is not configured');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();

    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 600,
          response_format: { type: 'json_object' },
          messages,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new CopilotFailure(504, 'COPILOT_TIMEOUT', 'Copilot model request timed out');
      }
      console.error('Duplex copilot upstream fetch failed', safeErrorDetails(error));
      throw new CopilotFailure(503, 'COPILOT_UNAVAILABLE', 'Copilot upstream request failed');
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      // Never log response body or auth headers — status code only.
      console.error('Duplex copilot upstream HTTP error', { status: response.status });
      if (response.status === 408 || response.status === 504) {
        throw new CopilotFailure(504, 'COPILOT_TIMEOUT', 'Copilot upstream timed out');
      }
      throw new CopilotFailure(503, 'COPILOT_UNAVAILABLE', 'Copilot upstream is temporarily unavailable');
    }

    let payload: OpenAiChatResponse;
    try {
      payload = await response.json() as OpenAiChatResponse;
    } catch {
      throw new CopilotFailure(502, 'COPILOT_INVALID_OUTPUT', 'Copilot upstream returned malformed JSON');
    }

    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new CopilotFailure(502, 'COPILOT_INVALID_OUTPUT', 'Copilot upstream returned empty content');
    }

    const inputTokens = typeof payload.usage?.prompt_tokens === 'number' && Number.isFinite(payload.usage.prompt_tokens)
      ? Math.max(0, Math.round(payload.usage.prompt_tokens))
      : estimateTokens(messages.map(m => m.content).join('\n'));
    const outputTokens = typeof payload.usage?.completion_tokens === 'number' && Number.isFinite(payload.usage.completion_tokens)
      ? Math.max(0, Math.round(payload.usage.completion_tokens))
      : estimateTokens(content);
    const actualModel = typeof payload.model === 'string' && payload.model.trim()
      ? sanitizeModelName(payload.model)
      : model;

    return {
      rawContent: content,
      actualModel,
      usage: { inputTokens, outputTokens },
    };
  }

  async summarize(request: CopilotSummarizeRequest): Promise<CopilotResult<DuplexCopilotModelSummaryOutput>> {
    const messages = buildSummarizePrompt(request);
    const { rawContent, actualModel, usage } = await this.callChat(this.modelFast, messages);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stripJsonFence(rawContent));
    } catch {
      throw new CopilotFailure(502, 'COPILOT_INVALID_OUTPUT', 'Copilot summary output is not valid JSON');
    }
    const checked = duplexCopilotModelSummaryOutputSchema.safeParse(parsedJson);
    if (!checked.success) {
      throw new CopilotFailure(502, 'COPILOT_INVALID_OUTPUT', 'Copilot summary output failed schema validation');
    }
    return { output: checked.data, model: actualModel, usage };
  }

  async draft(request: CopilotDraftRequest): Promise<CopilotResult<DuplexCopilotModelDraftOutput>> {
    const messages = buildDraftPrompt(request);
    const { rawContent, actualModel, usage } = await this.callChat(this.modelSmart, messages);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stripJsonFence(rawContent));
    } catch {
      throw new CopilotFailure(502, 'COPILOT_INVALID_OUTPUT', 'Copilot draft output is not valid JSON');
    }
    const checked = duplexCopilotModelDraftOutputSchema.safeParse(parsedJson);
    if (!checked.success) {
      throw new CopilotFailure(502, 'COPILOT_INVALID_OUTPUT', 'Copilot draft output failed schema validation');
    }
    return { output: checked.data, model: actualModel, usage };
  }
}

export function createCopilotProvider(config: CopilotProviderConfig): CopilotProvider {
  if (config.mode === 'real') return new OpenAiCompatibleCopilotProvider(config);
  return new MockCopilotProvider();
}
