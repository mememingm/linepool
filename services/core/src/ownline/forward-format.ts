import type { ForwardMessage } from './forward-senders.js';

/** Services we can name from the SMS text. Order matters: more specific names first. */
const SERVICES: Array<[name: string, pattern: RegExp]> = [
  ['ChatGPT', /\b(chatgpt|openai)\b/i],
  ['Google Gemini', /\bgemini\b/i],
  ['Google', /\bgoogle\b|^G-\d{4,8}\b/i],
  ['WhatsApp', /\bwhatsapp\b/i],
  ['Telegram', /\btelegram\b/i],
  ['Instagram', /\binstagram\b/i],
  ['Facebook', /\bfacebook\b|\bmeta\b/i],
  ['Messenger', /\bmessenger\b/i],
  ['TikTok', /\btik\s?tok\b/i],
  ['X (Twitter)', /\btwitter\b|\bon X\b|\bX verification\b/i],
  ['Discord', /\bdiscord\b/i],
  ['Microsoft', /\bmicrosoft\b|\boutlook\b|\bhotmail\b/i],
  ['Apple', /\bapple\b|\bicloud\b/i],
  ['Yahoo', /\byahoo\b/i],
  ['Amazon', /\bamazon\b|\baws\b/i],
  ['PayPal', /\bpaypal\b/i],
  ['Tinder', /\btinder\b/i],
  ['Snapchat', /\bsnapchat\b/i],
  ['LinkedIn', /\blinkedin\b/i],
  ['Reddit', /\breddit\b/i],
  ['Signal', /\bsignal\b/i],
  ['LINE', /\bLINE\b/],
  ['Viber', /\bviber\b/i],
  ['Uber', /\buber\b/i],
  ['Airbnb', /\bairbnb\b/i],
  ['Steam', /\bsteam\b/i],
  ['GitHub', /\bgithub\b/i],
  ['Netflix', /\bnetflix\b/i],
  ['Spotify', /\bspotify\b/i],
  ['Claude', /\bclaude\b|\banthropic\b/i],
  ['eBay', /\bebay\b/i],
  ['Stripe', /\bstripe\b/i],
  ['Coinbase', /\bcoinbase\b/i],
  ['Binance', /\bbinance\b/i],
];

/** The service an SMS is from, guessed from its text; null when nothing matches. */
export function guessService(body: string): string | null {
  for (const [name, pattern] of SERVICES) if (pattern.test(body)) return name;
  return null;
}

/** +1 (201) 301-4943 for US numbers; other numbers keep their digits with a leading +. */
export function formatPhone(raw: string) {
  const digits = raw.replace(/\D/g, '');
  const us = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits.length === 10 ? digits : null;
  return us ? `+1 (${us.slice(0, 3)}) ${us.slice(3, 6)}-${us.slice(6)}` : digits ? `+${digits}` : raw;
}

/** Who sent the SMS, in words: short codes are what most services send codes from. */
export function describeSender(sender: string, body: string) {
  const service = guessService(body);
  const digits = sender.replace(/\D/g, '');
  const isDigits = digits.length > 0 && /^[\d\s+()-]+$/.test(sender);
  const from = !isDigits ? sender.trim()
    : digits.length <= 6 ? `短号码 ${digits}`
      : formatPhone(sender);
  return service && service.toLowerCase() !== sender.trim().toLowerCase() ? `${service}（${from}）` : from;
}

type Lines = { title: string; code: string | null; from: string; number: string; body: string | null };

function lines(message: ForwardMessage): Lines {
  const service = guessService(message.body);
  return {
    title: message.code ? `${service ? `${service} ` : ''}验证码` : `${service ? `${service} ` : ''}新短信`,
    code: message.code,
    from: describeSender(message.sender, message.body),
    number: formatPhone(message.phone),
    body: message.contentMode === 'FULL' ? message.body : null,
  };
}

/** Plain text for Telegram, Feishu, WeCom and the text part of emails. */
export function formatForwardMessage(message: ForwardMessage) {
  const l = lines(message);
  if (!l.code && !l.body) {
    return [`收到一条新短信，请登录网站查看。`, `来自：${l.from}`, `收件号码：${l.number}`].join('\n');
  }
  return [
    l.code ? `${l.title}：${l.code}` : l.title,
    `来自：${l.from}`,
    `收件号码：${l.number}`,
    ...(l.body ? ['', `短信内容：`, l.body] : []),
  ].join('\n');
}

/** Subject shows the code in the inbox list so the buyer rarely needs to open the mail. */
export function forwardEmailSubject(message: ForwardMessage) {
  const l = lines(message);
  const title = l.title.startsWith('验证码') ? l.title : ` ${l.title}`;
  return (l.code ? `${l.code} 是你的${title} · ${l.number}` : `${l.title} · ${l.number}`).slice(0, 150);
}

const escape = (text: string) => text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** Simple table-based HTML (works in QQ, Gmail, Outlook and phone mail apps). */
export function forwardEmailHtml(message: ForwardMessage, shopName: string, siteUrl: string | null) {
  const l = lines(message);
  const row = (label: string, value: string) => `<tr><td style="padding:6px 0;color:#6b6b6b;font-size:14px;width:84px;vertical-align:top">${escape(label)}</td>`
    + `<td style="padding:6px 0;color:#111;font-size:15px">${escape(value)}</td></tr>`;
  const code = l.code ? `<div style="margin:6px 0 18px;font:700 34px/1.2 Consolas,'Courier New',monospace;letter-spacing:6px;color:#111">${escape(l.code)}</div>` : '';
  const body = l.body ? `<div style="margin-top:14px;padding:12px 14px;background:#f5f5f2;border-left:3px solid #111;color:#222;font-size:14px;line-height:1.6;white-space:pre-wrap;word-break:break-word">${escape(l.body)}</div>` : '';
  const empty = !l.code && !l.body ? `<p style="margin:6px 0 14px;font-size:15px;color:#111">收到一条新短信，没有识别出验证码。请登录网站查看全文。</p>` : '';
  const link = siteUrl ? `<a href="${escape(siteUrl)}/app/inbox" style="color:#111">打开收件箱</a> · <a href="${escape(siteUrl)}/app/forwarding" style="color:#111">管理转发</a>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#f0efeb">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f0efeb"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fff;border:1px solid #e2e1dc">
<tr><td style="padding:22px 24px 6px;font-size:13px;color:#6b6b6b">${escape(shopName)} · 验证码转发</td></tr>
<tr><td style="padding:4px 24px 22px;font-family:-apple-system,'PingFang SC','Microsoft YaHei',Arial,sans-serif">
<div style="font-size:16px;font-weight:700;color:#111">${escape(l.title)}</div>${code}${empty}
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-top:1px solid #eee">${row('来自', l.from)}${row('收件号码', l.number)}</table>${body}
</td></tr>
<tr><td style="padding:14px 24px;border-top:1px solid #eee;font-size:12px;line-height:1.6;color:#8a8a8a">
这封邮件由验证码转发自动发送。不想再收到，可以在网站「转发」页面暂停或删除这个邮箱。${link ? `<br>${link}` : ''}</td></tr>
</table></td></tr></table></body></html>`;
}
