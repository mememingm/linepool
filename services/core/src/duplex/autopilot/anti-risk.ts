import type {
  DuplexAutopilotAntiRiskConfig,
  DuplexAutopilotCtaItem,
  DuplexAutopilotRiskProfile,
  DuplexAutopilotStage,
} from '@linepool/contracts/ownline';
import { hasPromptInjection, isSensitiveAuthMessage, isStopKeywordSms } from '../copilot/filter.js';

/**
 * 6-Layer Deterministic Carrier Anti-Risk Engine for NoonPing 7x24 AI Autopilot.
 *
 * All carrier deliverability guardrails are enforced in deterministic TypeScript code —
 * never delegated solely to LLM prompts.
 */

export type ResolvedAntiRiskPolicy = {
  minProactiveIntervalSec: number;
  maxProactiveIntervalSec: number;
  minReplyDelaySec: number;
  maxReplyDelaySec: number;
  burstBeforeBreak: number;
  teaBreakMinSec: number;
  teaBreakMaxSec: number;
  similarityThreshold: number;
  maxDailyProactiveMature: number;
  zeroReplyPauseThreshold: number;
  maxOptOutRatePct: number;
  allowLinkInPitch: boolean;
};

export function resolveAntiRiskPolicy(
  profile: DuplexAutopilotRiskProfile,
  custom?: DuplexAutopilotAntiRiskConfig,
): ResolvedAntiRiskPolicy {
  const base: ResolvedAntiRiskPolicy = profile === 'CONSERVATIVE'
    ? {
      minProactiveIntervalSec: 75,
      maxProactiveIntervalSec: 210,
      minReplyDelaySec: 45,
      maxReplyDelaySec: 180,
      burstBeforeBreak: 10,
      teaBreakMinSec: 420,
      teaBreakMaxSec: 900,
      similarityThreshold: 0.45,
      maxDailyProactiveMature: 60,
      zeroReplyPauseThreshold: 35,
      maxOptOutRatePct: 4,
      allowLinkInPitch: false,
    }
    : {
      minProactiveIntervalSec: 45,
      maxProactiveIntervalSec: 150,
      minReplyDelaySec: 35,
      maxReplyDelaySec: 135,
      burstBeforeBreak: 14,
      teaBreakMinSec: 300,
      teaBreakMaxSec: 720,
      similarityThreshold: 0.52,
      maxDailyProactiveMature: 90,
      zeroReplyPauseThreshold: 45,
      maxOptOutRatePct: 5,
      allowLinkInPitch: true,
    };

  if (!custom) return base;
  const minP = custom.minProactiveIntervalSec ?? base.minProactiveIntervalSec;
  const maxP = Math.max(minP + 10, custom.maxProactiveIntervalSec ?? base.maxProactiveIntervalSec);
  const minR = custom.minReplyDelaySec ?? base.minReplyDelaySec;
  const maxR = Math.max(minR + 10, custom.maxReplyDelaySec ?? base.maxReplyDelaySec);
  const minB = custom.teaBreakMinSec ?? base.teaBreakMinSec;
  const maxB = Math.max(minB + 60, custom.teaBreakMaxSec ?? base.teaBreakMaxSec);
  return {
    minProactiveIntervalSec: minP,
    maxProactiveIntervalSec: maxP,
    minReplyDelaySec: minR,
    maxReplyDelaySec: maxR,
    burstBeforeBreak: custom.burstBeforeBreak ?? base.burstBeforeBreak,
    teaBreakMinSec: minB,
    teaBreakMaxSec: maxB,
    similarityThreshold: custom.similarityThreshold ?? base.similarityThreshold,
    maxDailyProactiveMature: custom.maxDailyProactiveMature ?? base.maxDailyProactiveMature,
    zeroReplyPauseThreshold: custom.zeroReplyPauseThreshold ?? base.zeroReplyPauseThreshold,
    maxOptOutRatePct: custom.maxOptOutRatePct ?? base.maxOptOutRatePct,
    allowLinkInPitch: custom.allowLinkInPitch ?? base.allowLinkInPitch,
  };
}

/** L1: Warm-up ramp calculator (day 1-2: 20/d -> day 3-4: 40/d -> day 5-7: 65/d -> mature cap, keeping 15% quota reserve). */
export function computeWarmupDay(warmupStartedAt: Date, now = new Date()): number {
  const days = Math.floor(Math.max(0, now.getTime() - warmupStartedAt.getTime()) / (24 * 60 * 60 * 1000));
  return days + 1;
}

export function computeDailyProactiveCap(input: {
  warmupStartedAt: Date;
  policy: ResolvedAntiRiskPolicy;
  overrideCap: number | null;
  carrierQuotaRemaining: number | null;
  now?: Date;
}): { warmupDay: number; dailyCap: number } {
  const warmupDay = computeWarmupDay(input.warmupStartedAt, input.now);
  const rampCap = warmupDay <= 2
    ? 20
    : warmupDay <= 4
      ? 40
      : warmupDay <= 7
        ? 65
        : input.policy.maxDailyProactiveMature;
  let cap = input.overrideCap !== null ? Math.min(input.overrideCap, Math.max(rampCap, 25)) : rampCap;
  // Reserve at least 15% (or min 8 SMS) of remaining carrier quota for inbound replies so conversations never stall.
  if (input.carrierQuotaRemaining !== null) {
    const reserve = Math.max(8, Math.ceil(input.carrierQuotaRemaining * 0.15));
    cap = Math.min(cap, Math.max(0, input.carrierQuotaRemaining - reserve));
  }
  return { warmupDay, dailyCap: Math.max(0, cap) };
}

/** L2: Human cadence & jitter (random interval + periodic tea-break pause). */
export function nextProactiveCooldownSec(
  policy: ResolvedAntiRiskPolicy,
  proactiveBurstCount: number,
): { delaySec: number; isTeaBreak: boolean } {
  const rand = (min: number, max: number) => min + Math.floor(Math.random() * Math.max(1, max - min + 1));
  if (proactiveBurstCount > 0 && proactiveBurstCount % policy.burstBeforeBreak === 0) {
    return { delaySec: rand(policy.teaBreakMinSec, policy.teaBreakMaxSec), isTeaBreak: true };
  }
  return { delaySec: rand(policy.minProactiveIntervalSec, policy.maxProactiveIntervalSec), isTeaBreak: false };
}

/** L2: Realistic human reading + typing delay for inbound SMS reply (35s - 150s range, scaled by message length). */
export function computeInboundReplyDelaySec(policy: ResolvedAntiRiskPolicy, inboundChars: number): number {
  const readSec = Math.min(25, Math.ceil(inboundChars / 18));
  const span = Math.max(10, policy.maxReplyDelaySec - policy.minReplyDelaySec);
  const jitter = Math.floor(Math.random() * span);
  return Math.min(policy.maxReplyDelaySec, policy.minReplyDelaySec + Math.floor(readSec * 0.6) + jitter);
}

/** L3: Anti-Fingerprint 3-gram word/character shingles + Jaccard similarity against recent outbound messages. */
export function extractTextShingles(text: string): string[] {
  const normalized = text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' <url> ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return [];
  const words = normalized.split(' ').filter(Boolean);
  const set = new Set<string>();
  if (words.length >= 3) {
    for (let i = 0; i <= words.length - 3; i++) {
      set.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
    }
  } else {
    set.add(normalized);
  }
  // Also add character 5-grams for short SMS robustness.
  const compact = normalized.replace(/\s+/g, '_');
  for (let i = 0; i <= Math.max(0, compact.length - 5); i += 2) {
    const gram = compact.slice(i, i + 5);
    if (gram.length >= 4) set.add(`c:${gram}`);
  }
  return [...set].slice(0, 64);
}

export function jaccardSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  let inter = 0;
  for (const item of b) {
    if (setA.has(item)) inter++;
  }
  const union = setA.size + b.length - inter;
  return union <= 0 ? 0 : inter / union;
}

export function maxSimilarityAgainstRecent(
  candidateShingles: readonly string[],
  recentEntries: ReadonlyArray<{ text?: string; shingles?: string[] }>,
): { maxSimilarity: number; closestText: string | null } {
  let maxSim = 0;
  let closestText: string | null = null;
  for (const entry of recentEntries) {
    const shingles = Array.isArray(entry.shingles) ? entry.shingles : [];
    const sim = jaccardSimilarity(candidateShingles, shingles);
    if (sim > maxSim) {
      maxSim = sim;
      closestText = typeof entry.text === 'string' ? entry.text : null;
    }
  }
  return { maxSimilarity: maxSim, closestText };
}

/** L4: Hard Pre-Send Compliance Gate (blocks carrier spam triggers, icebreak links/CTAs, UCS-2 bloat). */
const URL_RE = /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|io|co|me|ly|gl|cc|xyz|shop|vip|top|app)\b/i;
const SHORTENER_RE = /\b(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|rb\.gy|cutt\.ly|shorturl\.at)\b/i;
const CTA_HANDLE_RE = /\b(?:whatsapp|telegram|t\.me|wa\.me|wechat|signal|viber|line\s*id|instagram|insta|snapchat|dm\s+me)\b/i;
const SPAM_TRIGGER_RE = /\b(?:free\s+money|guaranteed\s+(?:profit|return|income)|act\s+now|limited\s+time\s+only|click\s+here\s+now|100%\s+free|risk[- ]?free|earn\s+\$\d+|make\s+\$\d+|winner|congratulations\s+you\s+won|crypto\s+airdrop|forex\s+signal|casino|viagra)\b/i;
const NON_GSM7_HEAVY_RE = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu;

export type ComplianceCheckResult = {
  ok: boolean;
  sanitizedText: string;
  flags: string[];
  hardBlockReason: string | null;
};

export function evaluateOutboundCompliance(input: {
  text: string;
  stage: DuplexAutopilotStage;
  allowLinkInPitch: boolean;
  forbiddenClaims: readonly string[];
}): ComplianceCheckResult {
  const flags: string[] = [];
  // Normalize smart quotes/dashes to GSM-7 ASCII so carriers don't split 1 SMS into 3 UCS-2 segments.
  let clean = input.text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(NON_GSM7_HEAVY_RE, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean) {
    return { ok: false, sanitizedText: '', flags: ['EMPTY_TEXT'], hardBlockReason: '生成正文为空' };
  }

  // Always block public URL shorteners (top US carrier 10DLC/P2P instant-filter trigger).
  if (SHORTENER_RE.test(clean)) {
    flags.push('SHORTENER_BLOCKED');
    return { ok: false, sanitizedText: clean, flags, hardBlockReason: '命中运营商高危短链域名' };
  }

  // First-touch icebreak / cold follow-up MUST NOT contain links or off-platform CTA handles.
  const isColdTouch = input.stage === 'NEW' || input.stage === 'ICEBREAK' || input.stage === 'FOLLOWUP_1' || input.stage === 'FOLLOWUP_2';
  if (isColdTouch) {
    if (URL_RE.test(clean)) {
      flags.push('ICEBREAK_URL_BLOCKED');
      return { ok: false, sanitizedText: clean, flags, hardBlockReason: '首轮破冰/冷跟进禁止包含链接' };
    }
    if (CTA_HANDLE_RE.test(clean)) {
      flags.push('ICEBREAK_CTA_BLOCKED');
      return { ok: false, sanitizedText: clean, flags, hardBlockReason: '首轮破冰/冷跟进禁止直接发 WhatsApp/TG 引流词' };
    }
  } else if (!input.allowLinkInPitch && URL_RE.test(clean)) {
    flags.push('LINK_DISALLOWED_BY_POLICY');
    return { ok: false, sanitizedText: clean, flags, hardBlockReason: '当前保守风控策略禁止发送 URL 链接' };
  }

  if (SPAM_TRIGGER_RE.test(clean)) {
    flags.push('SPAM_PHRASE_BLOCKED');
    return { ok: false, sanitizedText: clean, flags, hardBlockReason: '命中运营商垃圾营销高危词' };
  }

  // Excess ALL-CAPS check (ignore short acronyms like US / AI / OK / AM / PM).
  const letters = clean.replace(/[^A-Za-z]/g, '');
  const upper = clean.replace(/[^A-Z]/g, '');
  if (letters.length >= 20 && upper.length / letters.length > 0.35) {
    flags.push('ALL_CAPS_BLOCKED');
    return { ok: false, sanitizedText: clean, flags, hardBlockReason: '全大写字母比例过高（易触发垃圾短信拦截）' };
  }

  // Playbook forbidden claims check.
  const lower = clean.toLowerCase();
  for (const claim of input.forbiddenClaims) {
    const token = claim.trim().toLowerCase();
    if (token.length >= 3 && lower.includes(token)) {
      flags.push('FORBIDDEN_CLAIM');
      return { ok: false, sanitizedText: clean, flags, hardBlockReason: `命中剧本禁说红线：${claim}` };
    }
  }

  // Length guard: cold touch max 160 chars (single GSM-7 segment), engaged conversation max 280 chars.
  const maxChars = isColdTouch ? 160 : 280;
  if (clean.length > maxChars) {
    flags.push('LENGTH_TRIMMED');
    const slice = clean.slice(0, maxChars - 1);
    const lastEnd = Math.max(slice.lastIndexOf('.'), slice.lastIndexOf('?'), slice.lastIndexOf('!'));
    clean = lastEnd >= Math.floor(maxChars * 0.55) ? slice.slice(0, lastEnd + 1).trim() : `${slice.trim()}...`;
  }

  return { ok: true, sanitizedText: clean, flags, hardBlockReason: null };
}

/** L6: Hard opt-out / rejection / wrong-number detector before calling LLM. */
const SEMANTIC_OPT_OUT_RE = /\b(?:stop\s+texting|don'?t\s+text|do\s+not\s+text|remove\s+me|take\s+me\s+off|opt\s*out|unsubscribe|wrong\s+number|leave\s+me\s+alone|fuck\s+off|go\s+away|block(?:ed|ing)?\s+you|report(?:ed|ing)?\s+(?:spam|you)|scam(?:mer)?|spam(?:mer)?)\b/i;
const HOSTILE_OR_LEGAL_RE = /\b(?:tcpa|lawyer|attorney|sue\s+you|fcc|ftc|police|harassment|cease\s+and\s+desist|fraud|scam)\b/i;

export function inspectInboundSafety(body: string): {
  isOtp: boolean;
  isHardOptOut: boolean;
  isHostileLegal: boolean;
  isPromptInjection: boolean;
} {
  return {
    isOtp: isSensitiveAuthMessage('', body),
    isHardOptOut: isStopKeywordSms(body) || SEMANTIC_OPT_OUT_RE.test(body),
    isHostileLegal: HOSTILE_OR_LEGAL_RE.test(body),
    isPromptInjection: hasPromptInjection(body),
  };
}

/** L5: Circuit breaker evaluation on a line's live health counters. */
export function evaluateLineCircuitBreaker(input: {
  policy: ResolvedAntiRiskPolicy;
  consecutiveCarrierErrors: number;
  proactiveSentSinceReply: number;
  sentToday: number;
  optOutsToday: number;
}): { trip: boolean; cooldownHours: number; reason: string | null; healthScore: number } {
  let health = 100;
  health -= Math.min(60, input.consecutiveCarrierErrors * 20);
  if (input.sentToday >= 10) {
    const optOutPct = (input.optOutsToday / input.sentToday) * 100;
    health -= Math.min(40, Math.round(optOutPct * 5));
  }
  if (input.proactiveSentSinceReply >= 25) {
    health -= Math.min(30, Math.floor((input.proactiveSentSinceReply - 20) * 0.8));
  }
  const healthScore = Math.max(0, Math.min(100, health));

  if (input.consecutiveCarrierErrors >= 3) {
    return {
      trip: true,
      cooldownHours: 24,
      reason: `连续 ${input.consecutiveCarrierErrors} 次运营商发送失败/拒收，已自动熔断保护号码`,
      healthScore,
    };
  }
  if (input.sentToday >= 20 && (input.optOutsToday / input.sentToday) * 100 > input.policy.maxOptOutRatePct) {
    const pct = ((input.optOutsToday / input.sentToday) * 100).toFixed(1);
    return {
      trip: true,
      cooldownHours: 24,
      reason: `今日退订/拒接率达 ${pct}%（阈值 ${input.policy.maxOptOutRatePct}%），已自动暂停主动外发`,
      healthScore,
    };
  }
  if (input.proactiveSentSinceReply >= input.policy.zeroReplyPauseThreshold) {
    return {
      trip: true,
      cooldownHours: 12,
      reason: `连续主动发出 ${input.proactiveSentSinceReply} 条零回复，疑似话术或号段受限，已自动冷却 12 小时`,
      healthScore,
    };
  }
  return { trip: false, cooldownHours: 0, reason: null, healthScore };
}

/** Deterministic weighted rotation across a Playbook's CTA handle pool (e.g. multiple WhatsApp/TG accounts). */
export function pickCtaFromPool(pool: readonly DuplexAutopilotCtaItem[], seed: string): DuplexAutopilotCtaItem | null {
  if (!pool.length) return null;
  const totalWeight = pool.reduce((sum, item) => sum + Math.max(1, item.weight), 0);
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  let target = Math.abs(hash) % totalWeight;
  for (const item of pool) {
    target -= Math.max(1, item.weight);
    if (target < 0) return item;
  }
  return pool[0]!;
}
