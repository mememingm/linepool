import { createHmac } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import nodemailer, { type Transporter } from 'nodemailer';
import type { PoolClient } from 'pg';
import type { OwnlineForwardChannel, OwnlineReceiptNotification } from '@westripa/contracts/ownline';
import { Environment } from '../environment.js';
import { isLeaseFamily } from '../lease-family.js';
import { resolveTencentSesConfig, sanitizeForwardDetail, TencentSesSender } from '../tencent-ses.js';

export type ForwardMessage = {
  phone: string;
  sender: string;
  code: string | null;
  body: string;
  contentMode: 'CODE_ONLY' | 'FULL';
};

type SendResult = { statusCode: number; body: string };

export class ForwardSendError extends Error {
  constructor(readonly code: string) { super(code); }
}

function ipv4Public(address: string) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts;
  return !(a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && ((b === 0 && (c === 0 || c === 2)) || b === 168 || b === 88 && c === 99))
    || (a === 198 && (b === 18 || b === 19 || b === 51 && c === 100))
    || (a === 203 && b === 0 && c === 113) || a >= 224);
}

function ipv6Words(address: string): number[] | null {
  if (address.includes('%')) return null;
  let value = address.toLowerCase();
  const dotted = value.match(/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/)?.[1];
  if (dotted) {
    const octets = dotted.split('.').map(Number);
    if (octets.some(part => part < 0 || part > 255)) return null;
    const high = ((octets[0]! << 8) | octets[1]!).toString(16);
    const low = ((octets[2]! << 8) | octets[3]!).toString(16);
    value = value.slice(0, value.length - dotted.length) + high + ':' + low;
  }
  if ((value.match(/::/g) ?? []).length > 1) return null;
  const [leftText, rightText] = value.split('::');
  const left = leftText ? leftText.split(':') : [];
  const right = rightText ? rightText.split(':') : [];
  const parse = (word: string) => /^[0-9a-f]{1,4}$/.test(word) ? Number.parseInt(word, 16) : null;
  const groups = [...left, ...right].map(parse);
  if (groups.some(group => group === null)) return null;
  if (value.includes('::')) {
    const missing = 8 - groups.length;
    if (missing < 1) return null;
    return [...left.map(word => parse(word)!), ...Array(missing).fill(0), ...right.map(word => parse(word)!)];
  }
  return groups.length === 8 ? groups as number[] : null;
}

function publicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return ipv4Public(address);
  if (family !== 6) return false;
  const words = ipv6Words(address);
  if (!words) return false;
  // Only globally allocated unicast space is eligible. This excludes loopback, link-local, ULA,
  // unspecified, IPv4-mapped/translated, multicast and other non-global ranges.
  if ((words[0]! & 0xe000) !== 0x2000) return false;
  if (words[0] === 0x2002 || (words[0] === 0x2001 && (words[1] === 0 || words[1] === 2
    || (words[1]! >= 0x10 && words[1]! <= 0x1f) || words[1] === 0xdb8))) return false;
  return true;
}

async function resolvePublicAddress(hostname: string) {
  const ip = isIP(hostname);
  if (ip) {
    if (!publicAddress(hostname)) throw new ForwardSendError('destination_rejected');
    return { address: hostname, family: ip };
  }
  let answers: Array<{ address: string; family: number }>;
  try {
    answers = await dnsLookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new ForwardSendError('destination_dns_failed');
  }
  if (!answers.length || answers.some(answer => !publicAddress(answer.address))) {
    throw new ForwardSendError('destination_rejected');
  }
  return answers[0]!;
}

function pinnedLookup(address: string, family: number): LookupFunction {
  const lookup = (_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    if (options?.all) (callback as (error: null, addresses: Array<{ address: string; family: number }>) => void)(null, [{ address, family }]);
    else (callback as (error: null, address: string, family: number) => void)(null, address, family);
  };
  // Node exposes lookup through two overloads; one callback shape covers every socket call here.
  return lookup as unknown as LookupFunction;
}

async function postJson(urlText: string, payload: unknown, allowLocalHttp = false, extraHeaders: Record<string, string> = {}): Promise<SendResult> {
  let url: URL;
  try { url = new URL(urlText); } catch { throw new ForwardSendError('destination_rejected'); }
  if (url.username || url.password || url.hash || !url.hostname) throw new ForwardSendError('destination_rejected');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const localHttp = allowLocalHttp && url.protocol === 'http:' && host === '127.0.0.1' && process.env.NODE_ENV !== 'production';
  if (url.protocol !== 'https:' && !localHttp) throw new ForwardSendError('destination_rejected');
  const resolved = localHttp ? { address: host, family: 4 } : await resolvePublicAddress(host);
  const body = Buffer.from(JSON.stringify(payload));
  const transport = localHttp ? http : https;
  return new Promise<SendResult>((resolve, reject) => {
    const request = (transport.request as typeof https.request)({
      protocol: localHttp ? 'http:' : 'https:', hostname: host, port: url.port || undefined,
      method: 'POST', path: `${url.pathname}${url.search}`,
      headers: { 'content-type': 'application/json', 'content-length': body.byteLength, ...extraHeaders },
      ...(localHttp ? {} : {
        lookup: pinnedLookup(resolved.address, resolved.family),
        ...(isIP(host) ? {} : { servername: host }),
        agent: false,
      }),
    }, response => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.byteLength;
        if (size > 65536) { response.destroy(new ForwardSendError('remote_response_too_large')); return; }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({ statusCode: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      response.on('error', () => reject(new ForwardSendError('destination_unavailable')));
    });
    request.setTimeout(5000, () => request.destroy(new ForwardSendError('destination_timeout')));
    // setTimeout above only fires on an idle socket; a receiver trickling one byte every few seconds would hold the
    // single forwarding worker forever and stall every buyer's forwards. Hard total deadline:
    const deadline = setTimeout(() => {
      const timeout = new ForwardSendError('destination_timeout');
      request.destroy(timeout);
      reject(timeout);
    }, 10_000);
    deadline.unref();
    request.on('close', () => clearTimeout(deadline));
    request.on('error', error => reject(error instanceof ForwardSendError ? error : new ForwardSendError('destination_unavailable')));
    request.end(body);
  });
}

function requireSuccess(result: SendResult) {
  if (result.statusCode < 200 || result.statusCode >= 300) throw new ForwardSendError(`remote_http_${result.statusCode}`);
}

function webhookPayload(message: string) {
  return { message, sentAt: new Date().toISOString() };
}

const EMAIL_FOOTER = '\n\n——\n这封邮件由验证码转发自动发送。不想再收到，可以在网站「转发」页面暂停或删除这个邮箱。';

export class MockForwardSender {
  async send(client: Pick<PoolClient, 'query'>, jobId: string | null, targetId: string,
    channel: OwnlineForwardChannel, payload: unknown, kind: 'MESSAGE' | 'TEST' = 'MESSAGE') {
    await client.query(`INSERT INTO ownline_forward_mock_deliveries(job_id,target_id,kind,channel,payload)
      VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(job_id) DO NOTHING`,
    [jobId, targetId, kind, channel, JSON.stringify(payload)]);
  }
}

export class OwnlineForwardSenders {
  readonly mock = new MockForwardSender();
  private readonly config: Environment['values'];
  private readonly transporter?: Transporter;
  private readonly tencentSes?: TencentSesSender;

  constructor(environment: Environment) {
    this.config = environment.values;
    const sesConfig = isLeaseFamily(environment.siteId) ? resolveTencentSesConfig(this.config) : null;
    if (sesConfig) {
      this.tencentSes = new TencentSesSender(sesConfig);
    }
    if ((!sesConfig || !sesConfig.forwardTemplateId) && this.config.SMTP_HOST && this.config.SMTP_FROM) {
      this.transporter = nodemailer.createTransport({
        host: this.config.SMTP_HOST,
        port: this.config.SMTP_PORT,
        secure: this.config.SMTP_SECURE,
        requireTLS: this.config.NODE_ENV === 'production' && !this.config.SMTP_SECURE,
        auth: this.config.SMTP_USER ? { user: this.config.SMTP_USER, pass: this.config.SMTP_PASSWORD } : undefined,
      });
    }
  }

  /** Channels that can actually send right now. Mock mode records every channel locally. */
  availableChannels(mode: 'mock' | 'real'): OwnlineForwardChannel[] {
    if (mode === 'mock') return ['EMAIL', 'TELEGRAM', 'WEBHOOK', 'FEISHU', 'WECOM'];
    return [
      ...((this.tencentSes?.forwardTemplateId || this.transporter) ? ['EMAIL' as const] : []),
      ...(this.config.OWNLINE_TELEGRAM_BOT_TOKEN && this.config.OWNLINE_TELEGRAM_BOT_USERNAME ? ['TELEGRAM' as const] : []),
      'WEBHOOK', 'FEISHU', 'WECOM',
    ];
  }

  async sendEmailChallenge(recipient: string, shopName: string, code: string) {
    if (this.tencentSes) {
      try {
        await this.tencentSes.sendVerificationCode({
          to: recipient,
          siteName: shopName,
          subject: `${code} 是你的 ${shopName} 转发邮箱验证码`,
          code,
        });
        return;
      } catch {
        throw new ForwardSendError('email_delivery_failed');
      }
    }
    if (!this.transporter) throw new ForwardSendError('email_unavailable');
    try {
      const result = await this.transporter.sendMail({
        from: { name: shopName, address: this.config.SMTP_FROM }, to: recipient,
        subject: `邮箱验证码 ${code} / Email verification code`,
        text: [
          `你正在把这个邮箱设为 ${shopName} 的验证码转发地址。`, '',
          `验证码：${code}`, '10 分钟内有效。如果不是你本人操作，请忽略这封邮件。', '',
          `You are adding this address for code forwarding on ${shopName}.`,
          `Verification code: ${code} (expires in 10 minutes). If this wasn't you, ignore this email.`,
        ].join('\n'),
      });
      if (!result.accepted?.length) throw new ForwardSendError('email_not_accepted');
    } catch (error) {
      if (error instanceof ForwardSendError) throw error;
      throw new ForwardSendError('email_delivery_failed');
    }
  }

  async sendMessage(channel: OwnlineForwardChannel, destination: string, secret: string | null,
    shopName: string, message: string, subject?: string, html?: string, footer = true) {
    if (channel === 'EMAIL') {
      if (this.tencentSes?.forwardTemplateId) {
        try {
          const sent = await this.tencentSes.sendTemplate({
            to: destination,
            siteName: shopName,
            subject: (subject ?? `新短信 · ${shopName}`).slice(0, 150),
            templateId: this.tencentSes.forwardTemplateId,
            templateData: { detail: sanitizeForwardDetail(message) },
          });
          return sent.messageId;
        } catch {
          throw new ForwardSendError('email_delivery_failed');
        }
      }
      if (!this.transporter) throw new ForwardSendError('email_unavailable');
      try {
        const result = await this.transporter.sendMail({
          from: { name: shopName, address: this.config.SMTP_FROM }, to: destination,
          subject: subject ?? `新短信 · ${shopName}`, text: footer ? message + EMAIL_FOOTER : message, ...(html ? { html } : {}),
        });
        if (!result.accepted?.length) throw new ForwardSendError('email_not_accepted');
        return result.messageId ?? null;
      } catch (error) {
        if (error instanceof ForwardSendError) throw error;
        throw new ForwardSendError('email_delivery_failed');
      }
    }

    if (channel === 'TELEGRAM') {
      const token = this.config.OWNLINE_TELEGRAM_BOT_TOKEN;
      if (!token) throw new ForwardSendError('telegram_unavailable');
      const result = await postJson(`https://api.telegram.org/bot${token}/sendMessage`, {
        chat_id: destination, text: message, disable_web_page_preview: true,
      });
      requireSuccess(result);
      let parsed: { ok?: boolean; result?: { message_id?: number } };
      try { parsed = JSON.parse(result.body) as typeof parsed; } catch { throw new ForwardSendError('telegram_invalid_response'); }
      if (!parsed.ok) throw new ForwardSendError('telegram_send_failed');
      return parsed.result?.message_id === undefined ? null : String(parsed.result.message_id);
    }

    if (channel === 'WEBHOOK') return this.sendWebhook(destination, secret, webhookPayload(message));

    if (!secret) throw new ForwardSendError('destination_rejected');
    const endpoint = secret;
    const payload = channel === 'FEISHU'
      ? { msg_type: 'text', content: { text: message } }
      : { msgtype: 'text', text: { content: message } };
    const result = await postJson(endpoint, payload);
    requireSuccess(result);
    // Both bots report failures (revoked key, rate limit, bad payload) with HTTP 200 and an error code in the body.
    let parsed: { code?: number; StatusCode?: number; errcode?: number };
    try { parsed = JSON.parse(result.body) as typeof parsed; } catch { throw new ForwardSendError(`${channel.toLowerCase()}_invalid_response`); }
    const code = channel === 'FEISHU' ? parsed.code ?? parsed.StatusCode ?? 0 : parsed.errcode ?? -1;
    if (code !== 0) throw new ForwardSendError(`${channel.toLowerCase()}_error_${code}`);
    return null;
  }

  async sendWebhook(endpoint: string, secret: string | null, payload: OwnlineReceiptNotification | { message: string; sentAt: string }) {
    if (!secret) throw new ForwardSendError('webhook_secret_missing');
    // Signs `${timestamp}.${body}` (same scheme PinClode uses with us) so a captured delivery can't be replayed later.
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = createHmac('sha256', secret).update(`${timestamp}.${JSON.stringify(payload)}`).digest('hex');
    const result = await postJson(endpoint, payload, this.config.NODE_ENV !== 'production', {
      'X-Timestamp': timestamp, 'X-Signature': `sha256=${signature}`,
    });
    requireSuccess(result);
    return null;
  }

  async telegramUpdates(offset: number) {
    const token = this.config.OWNLINE_TELEGRAM_BOT_TOKEN;
    if (!token) throw new ForwardSendError('telegram_unavailable');
    const result = await postJson(`https://api.telegram.org/bot${token}/getUpdates?offset=${offset}&timeout=0&allowed_updates=%5B%22message%22%5D`, {});
    requireSuccess(result);
    let parsed: { ok?: boolean; result?: Array<{ update_id: number; message?: { text?: string; chat?: { id?: number | string } } }> };
    try { parsed = JSON.parse(result.body) as typeof parsed; } catch { throw new ForwardSendError('telegram_invalid_response'); }
    if (!parsed.ok || !Array.isArray(parsed.result)) throw new ForwardSendError('telegram_poll_failed');
    return parsed.result;
  }

  telegramStartUrl(token: string) {
    const username = this.config.OWNLINE_TELEGRAM_BOT_USERNAME;
    return username ? `https://t.me/${username}?start=${encodeURIComponent(token)}` : null;
  }
}

export type ForwardDestination = { storedDestination: string; encryptedEndpoint: string | null };

export function validateForwardDestination(channel: OwnlineForwardChannel, destination: string, nodeEnv: string): ForwardDestination {
  if (channel === 'EMAIL') {
    if (destination.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination)) {
      throw new ForwardSendError('destination_rejected');
    }
    return { storedDestination: destination.trim().toLowerCase(), encryptedEndpoint: null };
  }
  if (channel === 'TELEGRAM') {
    if (destination !== '') throw new ForwardSendError('destination_rejected');
    return { storedDestination: '', encryptedEndpoint: null };
  }

  let url: URL;
  try { url = new URL(destination); } catch { throw new ForwardSendError('destination_rejected'); }
  if (url.username || url.password || url.hash || !url.hostname || url.hostname.includes('%')) {
    throw new ForwardSendError('destination_rejected');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) throw new ForwardSendError('destination_rejected');
  const localHttp = channel === 'WEBHOOK' && nodeEnv !== 'production' && url.protocol === 'http:' && host === '127.0.0.1';
  if (channel === 'WEBHOOK') {
    if (url.protocol !== 'https:' && !localHttp) throw new ForwardSendError('destination_rejected');
    const staticIp = isIP(host);
    if (staticIp && !((localHttp && host === '127.0.0.1') || publicAddress(host))) throw new ForwardSendError('destination_rejected');
    return { storedDestination: url.toString(), encryptedEndpoint: null };
  }
  if (url.protocol !== 'https:') throw new ForwardSendError('destination_rejected');
  if (channel === 'FEISHU') {
    const official = host === 'open.feishu.cn' || host === 'open.larksuite.com';
    if (!official || url.port || url.search || !/^\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]{8,256}$/.test(url.pathname)) {
      throw new ForwardSendError('destination_rejected');
    }
  } else if (url.port || host !== 'qyapi.weixin.qq.com' || url.pathname !== '/cgi-bin/webhook/send'
    || [...url.searchParams.keys()].length !== 1 || !url.searchParams.get('key') || url.searchParams.getAll('key').length !== 1) {
    throw new ForwardSendError('destination_rejected');
  }
  const publicDestination = channel === 'FEISHU'
    ? `https://${host}/open-apis/bot/v2/hook/[redacted]`
    : `https://${host}/cgi-bin/webhook/send`;
  return { storedDestination: publicDestination, encryptedEndpoint: url.toString() };
}
