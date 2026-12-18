import { ownlineSmsService } from './ownline-service.js';

// Keep the original span for highlighting and the digits (including leading zeroes) for copying.
const digits = String.raw`(\d{3}[ -]\d{3}|\d{4,8})(?![\w/-]|[.,]\d|[ -]\d)`;
const englishLabel = String.raw`\b(?:(?:verification|security|log[ -]?in|sign[ -]in|authentication|forwarding)\s+code|one[ -]time\s+(?:code|passcode|password|pin)|otp)\b`;
const chineseLabel = '(?:验证代码|驗證代碼|验证码|驗證碼|注册码|註冊碼|动态码|動態碼|动态密码|動態密碼|一次性密码|一次性密碼|安全码|安全碼|校验码|校驗碼|确认码|確認碼|恢复代码|恢復代碼|认证码|認證碼)';
const phrases = [
  new RegExp(String.raw`${englishLabel}(?:\s+is)?\s*[:：]?\s*${digits}`, 'dgi'),
  new RegExp(String.raw`${chineseLabel}\s*(?:为|為|是)?\s*[:：]?\s*(?:(?:G|FB)-)?${digits}`, 'dg'),
  // e.g. "G-123456 是您的 Google 验证码。" / "704947 是您的验证码 X App。" / "123456 是你的 Meta 账户验证码" / "123456 是您的亚马逊一次性密码"
  new RegExp(String.raw`(?<![\w/+.#-])(?:(?:G|FB)-)?${digits}\s*(?:是|为|為)\s*(?:您的|你的|您|你)?\s*[\u4e00-\u9fff\w .&-]{0,20}?\s*${chineseLabel}`, 'dg'),
  // e.g. "[bilibili]123456短信登录验证码，5分钟内有效" (reject Han prefix like "尾号1234" and label-led codes like "验证码为567890")
  new RegExp(String.raw`(?<![\w/+.#\u4e00-\u9fff-])(?:(?:G|FB)-)?${digits}\s*(?:短信)?(?:登录|登入|注册|註冊|安全|手机|手機)?\s*${chineseLabel}(?!\s*(?:为|為|是|[:：])\s*(?:(?:G|FB)-)?\d)`, 'dg'),
  new RegExp(String.raw`(?<![\w/+.#-])(?:G-)?${digits}\s+is\s+your\s+(?:[a-z][\w.-]*\s+)?${englishLabel}`, 'dgi'),
  // 2026-11-20, from live traffic: "152 001 is your Instagram code", "043-310 is your code", "Telegram code: 12345",
  // "Your 6-digit code is: 123456". A bare "code" only counts in these fixed shapes, never in free text.
  new RegExp(String.raw`(?<![\w/+.#-])${digits}\s+is\s+your\s+(?:[\w.&'-]+\s+){0,3}(?:code|passcode|pin)\b`, 'dgi'),
  new RegExp(String.raw`\b(?:\d-digit\s+)?(?:code|passcode)\s+is\s*[:：]\s*${digits}`, 'dgi'),
  new RegExp(String.raw`^\s*(?:<#>\s*)?[A-Z][\w .&'-]{1,24}\s+code\s*[:：]\s*${digits}`, 'dg'),
  new RegExp(String.raw`\(${digits}\)\s+code\b`, 'dgi'),
  new RegExp(String.raw`\buse\s+${digits}\s+to\s+(?:verify\s+your\s+(?:account|identity)|sign[ -]in|log[ -]in)\b`, 'dgi'),
  new RegExp(String.raw`\bconfirm your new device\s*:\s*${digits}`, 'dgi'),
];

// Use the detected service before applying templates like “Code:” that carry no brand next to the code.
const servicePhrases: Record<string, RegExp[]> = {
  OpenAI: [
    /(?:\b(?:openai|chatgpt)\s+verification\s+code(?:\s+is)?\s*[:：]?\s*|(?:验证代码|驗證代碼|验证码|驗證碼)\s*(?:为|為|是)?\s*[:：]?\s*)([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  Instagram: [
    /(?<![\w/+.#-])([0-9]{3}[ -]?[0-9]{3})\s+is\s+your\s+instagram\s+code\b/dgi,
  ],
  OnePay: [
    /\byour\s+onepay\s+verification\s+code(?:\s+is)?\s*[:：]?\s*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  Yahoo: [
    /\byour\s+6[ -]digit\s+code\s+is\s*[:：]?\s*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  Telegram: [
    /\btelegram\s+code\s*[:：]\s*([0-9]{5})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  Amazon: [
    /(?<![\w/+.#-])([0-9]{6})\s+is\s+your\s+(?:amazon\s+otp|sign[ -]in\s+code)\b/dgi,
  ],
  Venmo: [
    /(?<![\w/+.#-])([0-9]{4})\s+is\s+your\s+venmo\s+phone\s+verification\s+code\b/dgi,
    /(?<![\w/+.#-])([0-9]{6})\s+is\s+your\s+code\s+for\s+login\b/dgi,
  ],
  'Wells Fargo': [
    /\benter\b[^\d\r\n]{0,32}\bcode[ \t]*[:：]?[ \t]*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  Apple: [
    /(?:\b(?:apple\s+account\s+code|your\s+verification\s+code)\s+is\s*[:：]?\s*|(?:验证代码|驗證代碼|验证码|驗證碼)\s*(?:为|為|是)?\s*[:：]?\s*)([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  WeChat: [
    /\bwechat\s+verification\s+code\s*\(\s*([0-9]{6})\s*\)/dgi,
    /\(\s*([0-9]{6})\s*\)\s+code\b/dgi,
    /(?:验证代码|驗證代碼|验证码|驗證碼)\s*(?:为|為|是)?\s*[:：]?\s*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  WhatsApp: [
    /(?:\bwhats\s?app\s+(?:verification\s+)?code\b|\bc[oó]digo\s+de\s+whats\s?app\s+es\b|(?:验证代码|驗證代碼|验证码|驗證碼)(?:\s*(?:为|為|是))?)\s*[:：]?\s*([0-9]{3}-[0-9]{3})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  PayPal: [
    /(?<![\w/+.#-])([0-9]{6})\s+is\s+your\s+(?:(?:password\s+)?recovery|login|security|verification)\s+code\b/dgi,
    /\byour\s+security\s+code(?:\s+is)?\s*[:：]?\s*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  'Cash App': [
    /(?<![\w/+.#-])([0-9]{3}-[0-9]{3})\s+is\s+your\s+code\b/dgi,
    /\bcode\s*[:：]\s*([0-9]{3}-[0-9]{3})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  Google: [
    /^\s*G-([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)(?=\s+is\s+your\s+google\s+verification\s+code\b)/dgi,
  ],
  Facebook: [
    /(?<![\w/+.#-])(?:FB-)?([0-9]{5,6})\s+is\s+your\s+(?:facebook(?:\s+[\w-]+){0,2}\s+code|password\s+reset\s+code\s+for\s+facebook)\b/dgi,
    /\byour\s+code\s+is\s*[:：]?\s*(?:FB-)?([0-9]{5,6})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  Citi: [
    /\bciti\s+(?:id|verification|security|access|one[ -]time)\s+code(?:\s+is)?\s*[:：]?\s*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
  Chime: [
    /\bcode(?:[ \t]+[a-z]+){0,5}[ \t]+requested[ \t]+is[ \t]*[:：]?[ \t]*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)/dgi,
  ],
};

/** A number only qualifies when the surrounding phrase identifies its verification purpose. */
export function matchOwnlineCode(body: string): { code: string; start: number; end: number } | null {
  let found: { code: string; start: number; end: number } | null = null;
  const service = ownlineSmsService(body);
  const specific = service && Object.hasOwn(servicePhrases, service) ? servicePhrases[service] : undefined;
  for (const phrase of specific ? [...phrases, ...specific] : phrases) {
    for (const match of body.matchAll(phrase)) {
      const code = match[1]!.replace(/[ -]/g, '');
      if (found && found.code !== code) return null;
      if (!found) {
        const [start, end] = match.indices![1]!;
        found = { code, start, end };
      }
    }
  }
  return found;
}
