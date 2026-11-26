// Keep the original span for highlighting and the digits (including leading zeroes) for copying.
const digits = String.raw`(\d{3}[ -]\d{3}|\d{4,8})(?![\w/-]|[.,]\d|[ -]\d)`;
const englishLabel = String.raw`\b(?:(?:verification|security|log[ -]?in|sign[ -]in|authentication|forwarding)\s+code|one[ -]time\s+(?:code|passcode|password|pin)|otp)\b`;
const chineseLabel = '(?:验证代码|验证码|驗證碼|注册码|註冊碼|动态码|動態碼|动态密码|動態密碼)';
const phrases = [
  new RegExp(String.raw`${englishLabel}(?:\s+is)?\s*[:：]?\s*${digits}`, 'dgi'),
  new RegExp(String.raw`${chineseLabel}\s*(?:为|為|是)?\s*[:：]?\s*${digits}`, 'dg'),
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

/** A number only qualifies when the surrounding phrase identifies its verification purpose. */
export function matchOwnlineCode(body: string): { code: string; start: number; end: number } | null {
  let found: { code: string; start: number; end: number } | null = null;
  for (const phrase of phrases) {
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
