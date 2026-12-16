import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { duplexAutopilotStageSchema, type DuplexAutopilotStage } from '@linepool/contracts/ownline';
import { Environment } from '../../environment.js';
import type { AutopilotChatMessage } from './prompts.js';

const llmDecisionSchema = z.object({
  action: z.enum(['REPLY', 'HANDOFF', 'OPT_OUT', 'IGNORE']),
  replyEn: z.string().max(500).default(''),
  replyZh: z.string().max(600).default(''),
  nextStage: duplexAutopilotStageSchema.default('ENGAGED'),
  intentScore: z.coerce.number().int().min(0).max(100).default(20),
  deliveredCta: z.boolean().optional().default(false),
  extractedFacts: z.record(z.string(), z.unknown()).optional().default({}),
  reasonZh: z.string().max(300).default(''),
});

export type AutopilotLlmDecision = z.infer<typeof llmDecisionSchema>;

export type AutopilotLlmCallResult = {
  decision: AutopilotLlmDecision;
  modelUsed: string;
  promptTokens: number;
  completionTokens: number;
  usedFallback: boolean;
};

type EndpointConfig = {
  label: 'primary' | 'fallback';
  baseUrl: string;
  apiKey: string;
  model: string;
};

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced) return fenced[1]!.trim();
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1);
  return trimmed;
}

/**
 * Multi-provider HTTP LLM router for 7x24 Cloud Autopilot:
 * - Primary: configured COPILOT_BASE_URL / COPILOT_MODEL_FAST (e.g. DeepSeek)
 * - Automatic Failover: COPILOT_FALLBACK_BASE_URL / COPILOT_FALLBACK_MODEL (e.g. GPT-4o-mini / Gemini Flash)
 *   whenever primary hits 429, 5xx, network timeout, or malformed JSON.
 * - Zero-network deterministic mock when COPILOT_MODE=mock.
 */
@Injectable()
export class AutopilotLlmRouter {
  private readonly logger = new Logger('AutopilotLlmRouter');
  private readonly cooldownUntil = new Map<string, number>();

  constructor(private readonly environment: Environment) {}

  private endpoints(): EndpointConfig[] {
    const v = this.environment.values;
    const list: EndpointConfig[] = [];
    if (v.COPILOT_BASE_URL && v.COPILOT_API_KEY) {
      list.push({
        label: 'primary',
        baseUrl: v.COPILOT_BASE_URL.replace(/\/+$/, ''),
        apiKey: v.COPILOT_API_KEY,
        model: v.COPILOT_MODEL_FAST,
      });
    }
    if (v.COPILOT_FALLBACK_BASE_URL && v.COPILOT_FALLBACK_API_KEY && v.COPILOT_FALLBACK_MODEL) {
      list.push({
        label: 'fallback',
        baseUrl: v.COPILOT_FALLBACK_BASE_URL.replace(/\/+$/, ''),
        apiKey: v.COPILOT_FALLBACK_API_KEY,
        model: v.COPILOT_FALLBACK_MODEL,
      });
    }
    return list;
  }

  async decide(input: {
    messages: readonly AutopilotChatMessage[];
    temperature?: number;
    taskKind: 'INBOUND_REPLY' | 'PROACTIVE_ICEBREAK' | 'PROACTIVE_FOLLOWUP';
    currentStage: DuplexAutopilotStage;
    personaName: string;
  }): Promise<AutopilotLlmCallResult> {
    if (this.environment.values.COPILOT_MODE !== 'real') {
      return this.mockDecision(input);
    }

    const candidates = this.endpoints();
    if (candidates.length === 0) {
      throw new Error('AUTOPILOT_LLM_UNCONFIGURED: set COPILOT_BASE_URL and COPILOT_API_KEY');
    }

    const now = Date.now();
    // Sort healthy endpoints first; if all are in cooldown, still try them in priority order.
    const ordered = [...candidates].sort((a, b) => {
      const aCool = (this.cooldownUntil.get(a.label) ?? 0) > now ? 1 : 0;
      const bCool = (this.cooldownUntil.get(b.label) ?? 0) > now ? 1 : 0;
      return aCool - bCool;
    });

    let lastErr: Error | null = null;
    for (const ep of ordered) {
      try {
        const res = await this.callOpenAiCompat(ep, input.messages, input.temperature ?? 0.65);
        this.cooldownUntil.delete(ep.label);
        return {
          ...res,
          usedFallback: ep.label === 'fallback',
        };
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error('LLM request failed');
        const msg = lastErr.message;
        // Put rate-limited or 5xx endpoint into brief 45s cooldown so subsequent tasks failover immediately.
        if (/\b(429|500|502|503|504|timeout|abort)\b/i.test(msg)) {
          this.cooldownUntil.set(ep.label, Date.now() + 45_000);
        }
        this.logger.warn(`Autopilot LLM [${ep.label}:${ep.model}] failed (${msg}); trying next route`);
      }
    }
    throw lastErr ?? new Error('All Autopilot LLM routes failed');
  }

  private async callOpenAiCompat(
    ep: EndpointConfig,
    messages: readonly AutopilotChatMessage[],
    temperature: number,
  ): Promise<Omit<AutopilotLlmCallResult, 'usedFallback'>> {
    const url = ep.baseUrl.endsWith('/chat/completions') ? ep.baseUrl : `${ep.baseUrl}/chat/completions`;
    const timeoutMs = Math.max(12_000, this.environment.values.COPILOT_TIMEOUT_MS);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${ep.apiKey}`,
        },
        body: JSON.stringify({
          model: ep.model,
          messages,
          temperature: Math.min(1.1, Math.max(0.1, temperature)),
          max_tokens: 420,
          response_format: { type: 'json_object' },
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const errText = (await response.text().catch(() => '')).slice(0, 200);
        throw new Error(`HTTP ${response.status} ${errText}`);
      }
      const payload = await response.json() as {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const rawContent = payload.choices?.[0]?.message?.content ?? '';
      if (!rawContent.trim()) throw new Error('Empty LLM content');
      const parsedJson = JSON.parse(stripCodeFences(rawContent)) as unknown;
      const decision = llmDecisionSchema.parse(parsedJson);
      return {
        decision,
        modelUsed: payload.model || ep.model,
        promptTokens: Math.max(0, Math.round(payload.usage?.prompt_tokens ?? 0)),
        completionTokens: Math.max(0, Math.round(payload.usage?.completion_tokens ?? 0)),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private mockDecision(input: {
    taskKind: 'INBOUND_REPLY' | 'PROACTIVE_ICEBREAK' | 'PROACTIVE_FOLLOWUP';
    currentStage: DuplexAutopilotStage;
    personaName: string;
  }): AutopilotLlmCallResult {
    const pick = Math.floor(Math.random() * 3);
    if (input.taskKind === 'PROACTIVE_ICEBREAK') {
      const variants = [
        `Hey, this is ${input.personaName}. Quick question — are you still open to looking at new options this week?`,
        `Hi there, ${input.personaName} here. Reaching out quickly to see if you're the right person to chat about our latest offer?`,
        `Hey! It's ${input.personaName}. Hope your week is going well — mind if I share a quick detail that might help?`,
      ];
      return {
        decision: {
          action: 'REPLY',
          replyEn: variants[pick]!,
          replyZh: `你好，我是 ${input.personaName}，想简单确认一下这周是否方便了解我们的方案。`,
          nextStage: 'ICEBREAK',
          intentScore: 15,
          deliveredCta: false,
          extractedFacts: {},
          reasonZh: 'Mock 模式生成首轮破冰短信',
        },
        modelUsed: 'mock-autopilot',
        promptTokens: 120,
        completionTokens: 45,
        usedFallback: false,
      };
    }
    if (input.taskKind === 'PROACTIVE_FOLLOWUP') {
      return {
        decision: {
          action: 'REPLY',
          replyEn: `Hey, just bumping this up in case it got buried. No rush at all — let me know if you'd like the quick overview.`,
          replyZh: '轻轻跟进一下避免消息被刷掉，不急，有兴趣随时告诉我。',
          nextStage: input.currentStage === 'ICEBREAK' ? 'FOLLOWUP_1' : 'FOLLOWUP_2',
          intentScore: 15,
          deliveredCta: false,
          extractedFacts: {},
          reasonZh: 'Mock 模式生成沉默跟进短信',
        },
        modelUsed: 'mock-autopilot',
        promptTokens: 140,
        completionTokens: 42,
        usedFallback: false,
      };
    }
    return {
      decision: {
        action: 'REPLY',
        replyEn: `Thanks for getting back! Happy to share the details — what matters most for you right now?`,
        replyZh: '感谢回复！很乐意分享细节，你目前最看重哪一方面呢？',
        nextStage: 'ENGAGED',
        intentScore: 55,
        deliveredCta: false,
        extractedFacts: {},
        reasonZh: 'Mock 模式正常拟人推进对话',
      },
      modelUsed: 'mock-autopilot',
      promptTokens: 160,
      completionTokens: 48,
      usedFallback: false,
    };
  }
}
