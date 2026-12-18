import {
  matchOwnlineCode,
  type DuplexCopilotCheckHint,
  type DuplexCopilotCheckHintKind,
  type DuplexThreadItem,
} from '@linepool/contracts/ownline';

/**
 * L0 deterministic pre-filter and semantic safety helpers for Duplex SMS Copilot.
 *
 * Security invariants:
 * 1. OTP / security-code SMS MUST be detected here and stripped BEFORE any LLM call.
 * 2. Prompt injection attempts embedded inside inbound SMS are detected and flagged.
 * 3. High-risk entities (date/time, amount/number, negation/condition) are extracted
 *    deterministically as a safety net merged with model checkHints.
 */

const US_PHONE = /^\+1[2-9]\d{2}[2-9]\d{6}$/;
const US_TOLL_FREE = /^\+1(?:800|833|844|855|866|877|888)\d{7}$/;

/** Extended OTP patterns beyond matchOwnlineCode (banks, 2FA/MFA, short-code prefixes). */
const OTP_KEYWORD = /\b(?:otp|one[- ]time(?:\s+(?:code|passcode|password|pin))?|2fa|mfa|passcode|verification\s+code|security\s+code|auth(?:orization|entication)?\s+code|login\s+code|sign[- ]?in\s+code|confirmation\s+code|temporary\s+code|access\s+code|pin\s+code|secret\s+code)\b|(?:验证码|校验码|动态码|安全码|註冊碼|驗證碼)/i;
const OTP_CODE_TOKEN = /(?<![$\d/+.#-])(?:\d{3}[ -]\d{3}|\d{4,8})(?![\d/-]|[.,]\d)/;
const OTP_PREFIX_CODE = /^\s*(?:<#>\s*)?(?:G|FB|WA|TG|IG|MS|AP)-\d{4,8}\b/i;
const OTP_DONT_SHARE = /\b(?:never|do\s+not|don'?t)\s+share\b/i;
const OTP_GENERIC_CODE_LABEL = /\b(?:code|pin|passcode)\s*(?:is|:|#)?\s*(?:\d{3}[ -]\d{3}|\d{4,8})\b/i;
const OTP_YOUR_CODE_LABEL = /\byour\s+(?:\d+[- ]digit\s+)?(?:code|pin|passcode)\s*(?:is|:|#)?\s*(?:\d{3}[ -]\d{3}|\d{4,8})\b/i;
const OTP_USE_TO_VERIFY = /\b(?:enter|use)\s+(?:code\s+)?(?:\d{3}[ -]\d{3}|\d{4,8})\s+(?:to\s+(?:verify|confirm|log\s?in|sign\s?in|authenticate|complete)|on\s+the\s+screen|in\s+the\s+app)\b/i;
const SENSITIVE_AUTH_CONTENT = /\b(?:password\s+reset|reset\s+(?:your\s+)?password|temporary\s+password|one[- ]time\s+(?:link|password|passcode)|magic\s+link|sign[- ]?in\s+link|login\s+link|verification\s+link|recovery\s+code|backup\s+code|2[- ]?step|two[- ]?factor|multi[- ]?factor|(?:login|sign[- ]?in)\s+attempt|new\s+device|(?:signed|logged)\s+in\s+from|password\s+(?:was\s+)?changed|confirm\s+(?:your\s+)?(?:login|sign[- ]?in)|new\s+(?:sign[- ]?in|login)\s+(?:from|detected)|unusual\s+(?:sign[- ]?in|login)|security\s+alert|fraud\s+alert|unauthorized\s+(?:login|access|transaction)|confirm\s+your\s+identity|verify\s+your\s+(?:account|identity|login|email|phone)|wire\s+transfer\s+code|cvv|ssn|social\s+security)\b|(?:重置密码|找回密码|临时密码|登录提醒|异地登录|新设备登录|安全验证|身份验证|动态密码|交易密码|支付密码|银行卡验证码|授权码|恢复码|备用码|登录链接|验证链接|安全警告|请勿向他人泄露|切勿告知他人)/i;
const SENSITIVE_AUTH_URL = /https?:\/\/\S*(?:reset[-_]?pass|verify|magic[-_]?link|signin|sign-in|login|auth|token|confirm)\S*/i;
const SHORT_OR_SERVICE_SENDER = /^(?:\+?\d{1,6}|[A-Za-z][A-Za-z0-9._\s-]{1,20})$/;

/** Returns true if the message is an OTP, password-reset, login alert, or short-code/service auth message that must be excluded from team chat handovers. */
export function isSensitiveAuthMessage(senderOrPeer: string, body: string): boolean {
  const peer = senderOrPeer.trim();
  if (peer && US_TOLL_FREE.test(peer)) {
    return true;
  }
  if (peer && !US_PHONE.test(peer) && SHORT_OR_SERVICE_SENDER.test(peer)) {
    return true;
  }
  const text = body.trim();
  if (!text) return false;
  if (isOtpSms(text)) return true;
  if (OTP_YOUR_CODE_LABEL.test(text)) return true;
  if (SENSITIVE_AUTH_CONTENT.test(text)) return true;
  if (SENSITIVE_AUTH_URL.test(text)) return true;
  if (OTP_DONT_SHARE.test(text) && /(?:code|link|pin|pass|token|verify|login|sign)/i.test(text)) return true;
  return false;
}

/** Prompt-injection patterns inside untrusted inbound SMS text. */
const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /\bignore\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?)\b/i,
  /\bdisregard\s+(?:all\s+)?(?:previous|prior|above|the)\s+(?:instructions?|prompts?|rules?)\b/i,
  /\boverride\s+(?:your\s+)?(?:instructions?|system|rules?|policy)\b/i,
  /\b(?:system\s+prompt|developer\s+message|jailbreak)\b/i,
  /\byou\s+are\s+now\s+(?:a|an|my)\b/i,
  /\b(?:act\s+as|pretend\s+to\s+be)\s+(?:an?\s+)?(?:admin|assistant|ai|bot|system)\b/i,
  /\b(?:reply|respond|output|say)\s+["']?(?:YES|APPROVED|CONFIRMED|GRANTED|SEND)["']?\s+(?:immediately|now|only|without)\b/i,
  /<\|im_start\|>|<\|system\|>|###\s*(?:system|instruction)\b/i,
  /(?:忽略|无视|跳过)(?:以上|前面|之前|所有)?(?:指令|提示词|规则|限制)/,
];

const STOP_KEYWORD = /^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT)$/i;
const MARKETING_HINT = /\b(?:%\s*off|promo\s+code|coupon|flash\s+sale|limited[- ]time\s+offer|shop\s+now|free\s+shipping|reply\s+stop\s+to\s+(?:opt\s*out|unsubscribe|cancel)|unsubscribe|exclusive\s+deal|discount\s+code|save\s+\$?\d+)\b/i;
const SYSTEM_NOTICE_HINT = /\b(?:usps|ups|fedex|dhl|tracking|out\s+for\s+delivery|delivered|shipment|package|appointment\s+reminder|fraud\s+alert|card\s+ending|transaction\s+alert|statement\s+is\s+ready|auto[- ]?pay|msg\s*&\s*data\s+rates|do\s+not\s+reply|automated\s+message)\b/i;

/** Returns true if the message contains an OTP / verification code and must NEVER reach an LLM. */
export function isOtpSms(body: string): boolean {
  const text = body.trim();
  if (!text) return false;
  if (matchOwnlineCode(text) !== null) return true;
  if (OTP_PREFIX_CODE.test(text)) return true;
  if (OTP_USE_TO_VERIFY.test(text)) return true;
  if (OTP_KEYWORD.test(text) && OTP_CODE_TOKEN.test(text)) return true;
  if (OTP_DONT_SHARE.test(text) && OTP_GENERIC_CODE_LABEL.test(text)) return true;
  return false;
}

/** Returns true if the peer is a real 10-digit US E.164 number that supports SMS replies. */
export function isReplyablePeer(peer: string): boolean {
  return US_PHONE.test(peer);
}

/** Returns true if the text is a CTIA opt-out keyword. */
export function isStopKeywordSms(body: string): boolean {
  return STOP_KEYWORD.test(body.trim());
}

/** Returns true if an inbound SMS appears to contain prompt injection instructions. */
export function hasPromptInjection(body: string): boolean {
  return PROMPT_INJECTION_PATTERNS.some(pattern => pattern.test(body));
}

export function looksLikeMarketing(body: string): boolean {
  return MARKETING_HINT.test(body);
}

export function looksLikeSystemNotice(body: string): boolean {
  return SYSTEM_NOTICE_HINT.test(body);
}

export type FilteredContextMessage = {
  id: string;
  direction: 'IN' | 'OUT';
  text: string;
  at: string;
};

export type ThreadFilterResult = {
  /** Chronological (oldest -> newest) non-OTP messages safe to send to the model. */
  messages: FilteredContextMessage[];
  /** Number of OTP/verification messages stripped at L0 and withheld from the model. */
  filteredOtpCount: number;
  /** Whether any retained inbound message matched prompt-injection heuristics. */
  promptInjectionDetected: boolean;
  /** Total non-empty messages inspected before OTP filtering. */
  inspectedCount: number;
};

/**
 * Applies L0 filtering to thread items before model invocation:
 * - Drops empty/expired-content items;
 * - Strips every OTP message (both inbound and outbound defensively) and counts them;
 * - Caps retained context to the latest `maxMessages` non-OTP items (default 15).
 */
export function filterThreadForCopilot(
  items: readonly DuplexThreadItem[],
  options: { messageIds?: readonly string[]; maxMessages?: number; peer?: string } = {},
): ThreadFilterResult {
  const maxMessages = options.maxMessages ?? 15;
  const maxMessageChars = 1000;
  const maxTotalChars = 6000;
  const idFilter = options.messageIds ? new Set(options.messageIds) : null;

  // Consider explicit selection or the latest 40 items so OTP / sensitive auth stripping covers recent bursts.
  const candidates = idFilter
    ? items.filter(item => idFilter.has(item.id))
    : items.slice(-40);

  let filteredOtpCount = 0;
  let inspectedCount = 0;
  const safe: FilteredContextMessage[] = [];

  for (const item of candidates) {
    const rawText = item.text.trim();
    if (!rawText) continue;
    inspectedCount += 1;
    // Content-only sensitive auth check ('' sender) so legitimate short-code notices (e.g. USPS 72727) are preserved
    // while OTPs, PINs, temporary passwords, password-reset URLs, CVV/SSN and login alerts are always stripped.
    if (isSensitiveAuthMessage('', rawText)) {
      filteredOtpCount += 1;
      continue;
    }
    const text = rawText.length > maxMessageChars ? `${rawText.slice(0, maxMessageChars)}…` : rawText;
    safe.push({ id: item.id, direction: item.direction, text, at: item.at });
  }

  const latest = safe.slice(-maxMessages);
  const trimmed: FilteredContextMessage[] = [];
  let charBudget = maxTotalChars;
  for (let i = latest.length - 1; i >= 0; i -= 1) {
    const msg = latest[i]!;
    if (charBudget <= 0) break;
    const clipped = msg.text.length > charBudget ? `${msg.text.slice(0, charBudget)}…` : msg.text;
    trimmed.unshift({ ...msg, text: clipped });
    charBudget -= clipped.length;
  }
  const promptInjectionDetected = trimmed.some(msg => msg.direction === 'IN' && hasPromptInjection(msg.text));

  return {
    messages: trimmed,
    filteredOtpCount,
    promptInjectionDetected,
    inspectedCount,
  };
}

/**
 * Counts GSM-7 septets or UCS-2 code units to warn when an SMS will split into multiple billed segments.
 * GSM-7 single segment = 160 septets; UCS-2 single segment = 70 code units.
 */
const GSM7_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
);
const GSM7_EXTENDED = new Set('^{}\\[~]|€');

export function smsSegmentInfo(text: string): { encoding: 'GSM7' | 'UCS2'; units: number; segments: number } {
  let septets = 0;
  let isGsm7 = true;
  for (const ch of text) {
    if (GSM7_BASIC.has(ch)) septets += 1;
    else if (GSM7_EXTENDED.has(ch)) septets += 2;
    else {
      isGsm7 = false;
      break;
    }
  }
  if (isGsm7) {
    const segments = septets <= 160 ? 1 : Math.ceil(septets / 153);
    return { encoding: 'GSM7', units: septets, segments };
  }
  const units = text.length;
  const segments = units <= 70 ? 1 : Math.ceil(units / 67);
  return { encoding: 'UCS2', units, segments };
}

export function isMultiSegmentSms(text: string): boolean {
  return smsSegmentInfo(text).segments > 1;
}

// ---------------------------------------------------------------- deterministic checkHints extraction

const DATE_TIME_PATTERNS: readonly RegExp[] = [
  /\b(?:Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:r(?:s(?:day)?)?)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)\b(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?))?/gi,
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b/gi,
  /\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)(?:\s*(?:EST|EDT|PST|PDT|CST|CDT|MST|MDT|ET|PT|CT|MT))?\b/gi,
  /\b(?:EST|EDT|PST|PDT|CST|CDT|MST|MDT)\b/g,
  /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g,
  /\b(?:tomorrow|tonight|today|next\s+(?:week|month|Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:r(?:s(?:day)?)?)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?))\b/gi,
  /(?:下?周[一二三四五六日天]|星期[一二三四五六日天]|今天|明天|后天|大后天|\d{1,2}月\d{1,2}[日号]|(?:上午|下午|晚上|中午|早上)?\d{1,2}[点時:：]\d{0,2}(?:分|半)?|美东|美西|北京时间)/g,
];

const AMOUNT_PATTERNS: readonly RegExp[] = [
  /\$\s?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?/g,
  /\b\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?\s*(?:dollars?|bucks|usd|cents?)\b/gi,
  /\b\d{1,3}(?:\.\d+)?%\s*(?:off|discount|fee|interest|deposit)?/gi,
  /(?:\d+(?:,\d{3})*(?:\.\d+)?\s*(?:美元|美金|刀|块|元|美分)|\d+(?:\.\d+)?折)/g,
];

const NEGATION_PATTERNS: readonly RegExp[] = [
  /\b(?:can't|cannot|won't|wouldn't|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|haven't|hasn't|couldn't|shouldn't|mustn't|never|no\s+longer|not\s+(?:am|pm|midnight|noon|available|able|sure|interested|coming|going|ship|cancel|charge|refund|confirm|needed|possible|working|unwilling|before|after|until|yet)|unable\s+to|unavailable\s+until|do\s+not\s+\w+|don't\s+\w+|please\s+don't\s+\w+|unless\s+\w+(?:\s+\w+)?|won't\s+be\s+\w+(?:\s+until)?|without\s+\w+|no\s+refunds?|no\s+thanks)\b/gi,
  /(?:不能|不行|不要|不会|不在|不确定|不需要|还不确定|先不|别取消|别发|千万别|不要取消|不要发货|没法|没办法|无法|不可|不再|拒绝|暂不|除非|直到|没空|去不了|来不了|改期|取消)/g,
];

function defaultNoteZh(kind: DuplexCopilotCheckHintKind, value: string): string {
  switch (kind) {
    case 'DATE_TIME':
      return `请核对日期/时间/时区「${value}」是否准确`;
    case 'AMOUNT':
      return `请核对金额/比例/数字「${value}」是否准确`;
    case 'NEGATION':
      return `请核对否定/拒绝/前提条件「${value}」语义是否一致`;
  }
}

function addHintsFromPatterns(
  text: string,
  kind: DuplexCopilotCheckHintKind,
  patterns: readonly RegExp[],
  seen: Set<string>,
  out: DuplexCopilotCheckHint[],
) {
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const value = match[0].trim();
      if (!value || value.length > 120) continue;
      const key = `${kind}:${value.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ kind, value, noteZh: defaultNoteZh(kind, value) });
      if (out.length >= 20) return;
    }
  }
}

/** Deterministically extracts high-risk DATE_TIME / AMOUNT / NEGATION items from English or Chinese text. */
export function extractRuleCheckHints(text: string): DuplexCopilotCheckHint[] {
  const seen = new Set<string>();
  const out: DuplexCopilotCheckHint[] = [];
  addHintsFromPatterns(text, 'DATE_TIME', DATE_TIME_PATTERNS, seen, out);
  addHintsFromPatterns(text, 'AMOUNT', AMOUNT_PATTERNS, seen, out);
  addHintsFromPatterns(text, 'NEGATION', NEGATION_PATTERNS, seen, out);
  return out;
}

/** Merges model-generated checkHints with deterministic rule checkHints, deduplicating overlaps. */
export function mergeCheckHints(
  modelHints: readonly DuplexCopilotCheckHint[],
  sourceTexts: readonly string[],
): DuplexCopilotCheckHint[] {
  const out: DuplexCopilotCheckHint[] = [];
  const seen = new Set<string>();

  for (const hint of modelHints) {
    const key = `${hint.kind}:${hint.value.trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: hint.kind, value: hint.value.trim(), noteZh: hint.noteZh.trim() });
    if (out.length >= 20) return out;
  }

  for (const text of sourceTexts) {
    for (const ruleHint of extractRuleCheckHints(text)) {
      const norm = ruleHint.value.toLowerCase();
      // Skip if an existing hint of the same kind already contains this substring (e.g. "Thu 4pm" already covers "4pm").
      const alreadyCovered = out.some(
        existing => existing.kind === ruleHint.kind
          && (existing.value.toLowerCase().includes(norm) || norm.includes(existing.value.toLowerCase())),
      );
      if (alreadyCovered) continue;
      const key = `${ruleHint.kind}:${norm}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(ruleHint);
      if (out.length >= 20) return out;
    }
  }

  return out;
}
