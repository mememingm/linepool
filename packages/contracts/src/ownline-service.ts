// Which service an SMS is from, read from its text (2026-11-20). Short codes are shared between brands (28440 sent
// both Yahoo and Varo codes), so the sender number alone can't name the service; the message text usually does.

/** Known brands with their display name. Order matters: more specific names first. */
const KNOWN: Array<[name: string, pattern: RegExp]> = [
  ['OpenAI', /\b(chatgpt|openai)\b/i],
  ['Citi', /\bciti\s+id\s+code\b/i],
  ['Google Gemini', /\bgemini\b/i],
  ['Google', /\bgoogle\b|^\s*G-\d{4,8}\b/i],
  ['WhatsApp', /\bwhats\s?app\b/i],
  ['Telegram', /\btelegram\b|t\.me\/login/i],
  ['Instagram', /\binstagram\b/i],
  ['Facebook', /\bfacebook\b/i],
  ['Messenger', /\bmessenger\b/i],
  ['TikTok', /\btik\s?tok\b/i],
  ['X (Twitter)', /\btwitter\b|\bX\s+App\b/i],
  ['Discord', /\bdiscord\b/i],
  ['Snapchat', /\bsnapchat\b/i],
  ['WeChat', /\bwechat\b|微信/i],
  ['Microsoft', /\bmicrosoft\b|\boutlook\b|\bhotmail\b/i],
  ['Apple', /\bapple\b|\bicloud\b|apple\s?账户|苹果/i],
  ['Yahoo', /\byahoo\b/i],
  ['AOL', /\baol\b/i],
  ['Amazon', /\bamazon\b|\baws\b/i],
  ['Shop', /\bis your shop (?:verification )?code\b/i],
  ['Shopify', /\bshopify\b/i],
  ['PayPal', /\bpaypal\b/i],
  ['Temu', /\btemu\b/i],
  ['Walmart', /\bwalmart\b/i],
  ['Venmo', /\bvenmo\b/i],
  ['Cash App', /\bcash\s?app\b/i],
  ['Zelle', /\bzelle\b/i],
  ['Chime', /\bchime\b/i],
  ['Varo', /\bvaro\b/i],
  ['OnePay', /\bonepay\b/i],
  ['GO2bank', /\bgo2bank\b/i],
  ['Wells Fargo', /\bwells\s?fargo\b/i],
  ['Citi', /\bciti\b/i],
  ['U.S. Bank', /\bu\.?s\.? bank\b/i],
  ['Chase', /\bchase\b/i],
  ['Bank of America', /\bbank of america\b|\bbofa\b/i],
  ['Coinbase', /\bcoinbase\b/i],
  ['Binance', /\bbinance\b/i],
  ['Affirm', /\baffirm\b/i],
  ['Uber', /\buber\b/i],
  ['Lyft', /\blyft\b/i],
  ['DoorDash', /\bdoordash\b/i],
  ['Airbnb', /\bairbnb\b/i],
  ['Tinder', /\btinder\b/i],
  ['LinkedIn', /\blinkedin\b/i],
  ['Reddit', /\breddit\b/i],
  ['Signal', /\bsignal\b/i],
  ['LINE', /\bLINE\b/],
  ['Viber', /\bviber\b/i],
  ['Steam', /\bsteam\b/i],
  ['GitHub', /\bgithub\b/i],
  ['Netflix', /\bnetflix\b/i],
  ['Spotify', /\bspotify\b/i],
  ['Claude', /\bclaude\b|\banthropic\b/i],
  ['eBay', /\bebay\b/i],
  ['Stripe', /\bstripe\b/i],
];

// Generic phrasings that name the sender; the captured name is used when no known brand matched.
const name = String.raw`([A-Z][A-Za-z0-9.&'’+ -]{1,24}?)`;
const GENERIC: RegExp[] = [
  new RegExp(String.raw`^\s*(?:<#>\s*)?\[${name}\]`),
  new RegExp(String.raw`^\s*(?:<#>\s*)?${name}\s*[:：]\s`),
  new RegExp(String.raw`\bis your ${name} (?:verification |security |login |sign[- ]in |phone verification |one[- ]time )?(?:code|otp|passcode|pin)\b`, 'i'),
  new RegExp(String.raw`\byour ${name} (?:verification|security|login|sign[- ]in|access) code\b`, 'i'),
  /(?:您的|你的)\s*([A-Za-z0-9][A-Za-z0-9 .&-]{0,24}?)\s*(?:账户|帐户|账号|帳號)?\s*(?:验证代码|验证码|注册码|驗證碼)/,
];
const NOT_A_NAME = /^(your|the|this|a|an|use|code|verification|security|one|new|we|you|it|enter|do|don'?t|never|please|hi|hello|alert|reminder|notice|attention|atenci[oó]n|important|urgent|fraud alert)$/i;

/** The service named in an SMS, or null when the text doesn't say. */
export function ownlineSmsService(body: string): string | null {
  for (const [label, pattern] of KNOWN) if (pattern.test(body)) return label;
  for (const pattern of GENERIC) {
    const found = body.match(pattern)?.[1]?.trim().replace(/[.:]+$/, '');
    if (found && found.length >= 2 && !NOT_A_NAME.test(found) && !/^\d+$/.test(found)
      && !/\b(code|codes|your|is|verification|password|pin|otp|digit)\b/i.test(found)) return found;
  }
  return null;
}

/**
 * How to show who sent an SMS: the service name when the text names one, otherwise the sender itself, with short
 * codes labelled so a bare "28440" doesn't look like a phone number.
 */
export function ownlineSenderLabel(sender: string, body: string): { label: string; service: string | null; detail: string; isShortCode: boolean } {
  const service = ownlineSmsService(body);
  const digits = sender.replace(/\D/g, '');
  const isNumber = digits.length > 0 && /^[\d\s+()-]+$/.test(sender);
  const isShortCode = isNumber && digits.length <= 6;
  const us = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits.length === 10 ? digits : null;
  const detail = !isNumber ? sender.trim()
    : isShortCode ? `发件短号 ${digits}`
      : us ? `+1 (${us.slice(0, 3)}) ${us.slice(3, 6)}-${us.slice(6)}` : `+${digits}`;
  return { label: service ?? detail, service, detail, isShortCode };
}
