import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { Database } from './database.js';
import { Environment } from './environment.js';
import { ApiFailure } from './http.js';
import { safeErrorDetails } from './error-summary.js';
import { isLeaseFamily } from './lease-family.js';
import type { UserShopScope } from './shop-scope.js';
import { resolveTencentSesConfig, TencentSesSender } from './tencent-ses.js';

const CODE_TTL_MS = 10 * 60_000;
const RESEND_MS = 60_000;
const MAX_SENDS_PER_HOUR = 5;
const MAX_NETWORK_SENDS_PER_HOUR = 10;
const MAX_GLOBAL_SENDS_PER_HOUR = 120;
const MAX_ATTEMPTS = 5;

const BUILTIN_DISPOSABLE_DOMAINS = new Set([
  'guerrillamailblock.com', 'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org',
  'sharklasers.com', 'grr.la', 'pokemail.net', 'spam4.me', 'euploading.com',
  'mailinator.com', 'tempmail.com', 'temp-mail.org', '10minutemail.com', 'yopmail.com',
  'trashmail.com', 'maildrop.cc', 'dispostable.com', 'fakeinbox.com', 'getnada.com',
  'mohmal.com', 'emailondeck.com', 'throwawaymail.com',
]);
const SAFE_TEST_DOMAINS = new Set(['example.com', 'ownline.test', 'duplex.test']);
let disposableCache: { at: number; set: Set<string> } | null = null;

function loadDisposableDomains(): Set<string> {
  if (disposableCache && Date.now() - disposableCache.at < 600_000) return disposableCache.set;
  const set = new Set<string>(BUILTIN_DISPOSABLE_DOMAINS);
  try {
    const file = process.env.OWNLINE_DISPOSABLE_DOMAINS_FILE || '/var/lib/ownline/disposable-domains.txt';
    for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const domain = raw.trim().toLowerCase();
      if (domain && !domain.startsWith('#') && !SAFE_TEST_DOMAINS.has(domain)) set.add(domain);
    }
  } catch { /* optional file: built-in blocklist still applies */ }
  disposableCache = { at: Date.now(), set };
  return set;
}

function isDisposableEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf('@');
  if (at < 1) return false;
  const domain = normalized.slice(at + 1);
  if (SAFE_TEST_DOMAINS.has(domain)) return false;
  const blocked = loadDisposableDomains();
  const parts = domain.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    if (blocked.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}

function networkPrefix(rawIp: string | undefined): string | null {
  if (!rawIp) return null;
  const clean = rawIp.trim().replace(/^::ffff:/, '');
  if (!clean) return null;
  if (clean.includes(':')) return clean.split(':').slice(0, 4).join(':');
  const octets = clean.split('.');
  return octets.length === 4 ? octets.slice(0, 3).join('.') : clean;
}

export type EmailCodePurpose = 'register' | 'signin' | 'hosting';

type Pending = { hash: Buffer; expiresAt: number; attempts: number; sentAt: number[] };

const digest = (code: string) => createHash('sha256').update(code).digest();

/**
 * Email ownership check before a lease-family account is created (2026-11-20).
 * Prefers Tencent Cloud SES when configured; falls back seamlessly to SMTP (nodemailer) otherwise.
 */
@Injectable()
export class RegistrationEmail {
  private readonly logger = new Logger(RegistrationEmail.name);
  private readonly pending = new Map<string, Pending>();
  private readonly networkSentAt = new Map<string, number[]>();
  private globalSentAt: number[] = [];
  private readonly transporter?: Transporter;
  private readonly tencentSes?: TencentSesSender;

  constructor(private readonly db: Database, private readonly environment: Environment) {
    const config = environment.values;
    if (isLeaseFamily(environment.siteId)) {
      const sesConfig = resolveTencentSesConfig(config);
      if (sesConfig) {
        this.tencentSes = new TencentSesSender(sesConfig);
      } else if (config.SMTP_HOST && config.SMTP_FROM) {
        this.transporter = nodemailer.createTransport({
          host: config.SMTP_HOST, port: config.SMTP_PORT, secure: config.SMTP_SECURE,
          requireTLS: config.NODE_ENV === 'production' && !config.SMTP_SECURE,
          auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD } : undefined,
          connectionTimeout: 6000, greetingTimeout: 6000, socketTimeout: 10000,
          disableFileAccess: true, disableUrlAccess: true,
        });
      }
    }
  }

  /** Whether registration must carry a verified email code on this site. */
  get required() { return Boolean(this.tencentSes || this.transporter); }

  private key(email: string, scope?: UserShopScope, purpose: EmailCodePurpose = 'register') {
    return `${purpose}|${scope?.shopId ?? 'official'}|${email.trim().toLowerCase()}`;
  }

  private sweep(now: number) {
    if (this.pending.size >= 500) {
      for (const [key, entry] of this.pending) if (entry.expiresAt < now && entry.sentAt.every(at => at < now - 3_600_000)) this.pending.delete(key);
    }
    if (this.networkSentAt.size >= 500) {
      for (const [net, times] of this.networkSentAt) {
        const recent = times.filter(at => at > now - 3_600_000);
        if (recent.length) this.networkSentAt.set(net, recent); else this.networkSentAt.delete(net);
      }
    }
  }

  private async emailTaken(email: string, scope?: UserShopScope) {
    const { rowCount } = scope
      ? await this.db.query('SELECT 1 FROM users WHERE email=lower($1) AND shop_id IS NOT DISTINCT FROM $2::uuid', [email, scope.shopId])
      : await this.db.query('SELECT 1 FROM users WHERE email=lower($1)', [email]);
    return Boolean(rowCount);
  }

  private async siteName(scope?: UserShopScope) {
    const { rows: [row] } = scope?.shopId
      ? await this.db.query<{ name: string }>('SELECT name FROM ownline_shop_profiles WHERE shop_id=$1', [scope.shopId])
      : await this.db.query<{ name: string }>(`SELECT COALESCE(NULLIF(p.name,''),g.name) AS name FROM shops s JOIN agents g ON g.id=s.agent_id
          LEFT JOIN ownline_shop_profiles p ON p.shop_id=s.id WHERE s.site_id=$1 AND s.kind='OFFICIAL' AND s.status='ACTIVE'
          ORDER BY s.created_at,s.id LIMIT 1`, [this.environment.siteId]);
    return row?.name?.trim() || this.environment.brandName;
  }

  async send(email: string, scope?: UserShopScope, purpose: EmailCodePurpose = 'register', clientIp?: string) {
    if (!this.tencentSes && !this.transporter) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const normalized = email.trim().toLowerCase();
    if (normalized.endsWith('@guest.ownline.invalid') || normalized.endsWith('@guest.duplex.invalid')) {
      throw new ApiFailure(400, 'EMAIL_INVALID', 'Use a real email address');
    }
    if (isDisposableEmail(email)) throw new ApiFailure(400, 'EMAIL_DISPOSABLE_BLOCKED', 'Temporary email addresses are not supported; please use a regular email');
    if (purpose === 'register' && await this.emailTaken(email, scope)) throw new ApiFailure(409, 'EMAIL_EXISTS', 'Email is already registered');
    const now = Date.now();
    this.sweep(now);
    const key = this.key(email, scope, purpose);
    const previous = this.pending.get(key);
    const recent = (previous?.sentAt ?? []).filter(at => at > now - 3_600_000);
    const last = recent.at(-1);
    if (last && now - last < RESEND_MS) {
      throw new ApiFailure(429, 'EMAIL_CODE_TOO_SOON', 'Wait before requesting another code', { retryAfterSeconds: Math.ceil((RESEND_MS - (now - last)) / 1000) });
    }
    if (recent.length >= MAX_SENDS_PER_HOUR) throw new ApiFailure(429, 'EMAIL_CODE_LIMIT', 'Too many codes requested for this email');
    const enforceQuotaGuard = !this.environment.values.LOCAL_SANDBOX || this.environment.values.NODE_ENV === 'production';
    const net = enforceQuotaGuard ? networkPrefix(clientIp) : null;
    const netRecent = net ? (this.networkSentAt.get(net) ?? []).filter(at => at > now - 3_600_000) : [];
    const globalRecent = enforceQuotaGuard ? this.globalSentAt.filter(at => at > now - 3_600_000) : [];
    if (enforceQuotaGuard) {
      if (net && netRecent.length >= MAX_NETWORK_SENDS_PER_HOUR) throw new ApiFailure(429, 'EMAIL_CODE_LIMIT', 'Too many verification codes requested from this network');
      if (globalRecent.length >= MAX_GLOBAL_SENDS_PER_HOUR) throw new ApiFailure(429, 'EMAIL_CODE_LIMIT', 'Verification email service is busy; please try again shortly');
    }
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    // Reserve the send slot before the first await, so parallel requests for one address hit the limits above.
    // The previous code stays valid until the new one is actually sent; a failed send gives the slot back.
    const reserved: Pending = previous
      ? { ...previous, sentAt: [...recent, now] }
      : { hash: digest(randomInt(0, 1_000_000).toString()), expiresAt: 0, attempts: MAX_ATTEMPTS, sentAt: [now] };
    this.pending.set(key, reserved);
    if (enforceQuotaGuard) {
      if (net) this.networkSentAt.set(net, [...netRecent, now]);
      this.globalSentAt = [...globalRecent, now];
    }
    const name = await this.siteName(scope).catch(() => this.environment.brandName);
    const action = purpose === 'hosting' ? '托管认领' : purpose === 'signin' ? '登录' : '注册';
    const subject = `${code} 是你的 ${name} ${action}验证码`;
    try {
      if (this.tencentSes) {
        await this.tencentSes.sendVerificationCode({ to: email, siteName: name, subject, code });
      } else {
        const result = await this.transporter!.sendMail({
          from: { name, address: this.environment.values.SMTP_FROM }, to: email,
          subject,
          text: [purpose === 'hosting' ? `你正在 ${name} 确认托管 USIMBox 线路。` : purpose === 'signin' ? `你正在用邮箱登录 ${name}（新邮箱会自动开通账户）。` : `你正在注册 ${name}。`, '', `验证码：${code}`,
            '10 分钟内有效。如果不是你本人操作，请忽略这封邮件。'].join('\n'),
          html: registrationHtml(name, code, purpose),
        });
        if (!result.accepted?.length) throw new Error('not accepted');
      }
    } catch (error) {
      this.logger.error({
        message: this.tencentSes
          ? 'Registration code email failed; check Tencent SES configuration.'
          : 'Registration code email failed; check SMTP configuration.',
        ...safeErrorDetails(error),
      });
      if (this.pending.get(key) === reserved) {
        if (previous) this.pending.set(key, previous); else this.pending.delete(key);
      }
      if (enforceQuotaGuard) {
        if (net) {
          const cur = (this.networkSentAt.get(net) ?? []).filter(at => at !== now && at > Date.now() - 3_600_000);
          if (cur.length) this.networkSentAt.set(net, cur); else this.networkSentAt.delete(net);
        }
        this.globalSentAt = this.globalSentAt.filter(at => at !== now && at > Date.now() - 3_600_000);
      }
      const sesCode = this.tencentSes && error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code : '';
      if (sesCode === 'FAILEDOPERATION_UNSUPPORTMAILTYPE' || sesCode === 'FAILEDOPERATION_INCORRECTEMAIL'
        || sesCode === 'INVALIDPARAMETERVALUE_INVALIDEMAILADDRESS') {
        throw new ApiFailure(400, 'EMAIL_INVALID', 'This email address is invalid or unsupported; check for typos or use a regular email');
      }
      throw new ApiFailure(503, 'EMAIL_DELIVERY_FAILED', 'Verification email could not be sent');
    }
    this.pending.set(key, { hash: digest(code), expiresAt: now + CODE_TTL_MS, attempts: 0, sentAt: reserved.sentAt });
    return { sent: true as const, expiresAt: new Date(now + CODE_TTL_MS).toISOString(), resendAfterSeconds: RESEND_MS / 1000 };
  }

  /** Throws unless `code` is the live code for this email; does not consume it (see `consume`). */
  check(email: string, code: string | undefined, scope?: UserShopScope, purpose: EmailCodePurpose = 'register') {
    if (!this.required) {
      if (purpose !== 'register') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
      return;
    }
    if (!code) throw new ApiFailure(400, 'EMAIL_CODE_REQUIRED', 'Enter the code sent to your email');
    const entry = this.pending.get(this.key(email, scope, purpose));
    if (!entry || entry.expiresAt < Date.now() || entry.attempts >= MAX_ATTEMPTS) {
      throw new ApiFailure(400, 'EMAIL_CODE_EXPIRED', 'The code has expired; request a new one');
    }
    if (!timingSafeEqual(entry.hash, digest(code))) {
      entry.attempts += 1;
      throw new ApiFailure(400, 'EMAIL_CODE_INVALID', 'The code is incorrect');
    }
  }

  consume(email: string, scope?: UserShopScope, purpose: EmailCodePurpose = 'register') {
    const entry = this.pending.get(this.key(email, scope, purpose));
    if (entry) entry.expiresAt = 0;
  }

  /** Best-effort transactional notification email (revocation notices, etc.); never throws or touches OTP rate limits. */
  async sendHostingNotification(to: string, subject: string, text: string): Promise<void> {
    const email = to.trim().toLowerCase();
    if (!email || email.endsWith('@guest.ownline.invalid') || email.endsWith('@guest.duplex.invalid')) return;
    if (!this.tencentSes && !this.transporter) return;
    try {
      const name = await this.siteName().catch(() => this.environment.brandName);
      if (this.transporter) {
        const esc = (v: string) => v.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
        await this.transporter.sendMail({
          from: { name, address: this.environment.values.SMTP_FROM },
          to: email,
          subject,
          text,
          html: `<div style="font-family:-apple-system,'PingFang SC',Arial,sans-serif;max-width:520px;margin:20px auto;padding:24px;border:1px solid #e2e1dc;background:#fff"><h2 style="margin:0 0 12px;font-size:17px;color:#111">${esc(subject)}</h2><p style="margin:0;font-size:14px;line-height:1.65;color:#333">${esc(text)}</p></div>`,
        });
      } else if (this.tencentSes?.forwardTemplateId) {
        const safeDetail = text.replace(/https?:\/\/\S+/gi, '[请在官网查看]').replace(/\s+/g, ' ').trim().slice(0, 160);
        await this.tencentSes.sendTemplate({
          to: email,
          siteName: name,
          subject,
          templateId: this.tencentSes.forwardTemplateId,
          templateData: { detail: safeDetail },
        });
      }
    } catch (error) {
      this.logger.warn({ message: 'Best-effort hosting notification email skipped', ...safeErrorDetails(error) });
    }
  }
}

function registrationHtml(name: string, code: string, purpose: EmailCodePurpose = 'register') {
  const action = purpose === 'hosting' ? '托管认领' : purpose === 'signin' ? '登录' : '注册';
  const esc = (text: string) => text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#f0efeb">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f0efeb"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fff;border:1px solid #e2e1dc">
<tr><td style="padding:22px 24px 4px;font-size:13px;color:#6b6b6b">${esc(name)} · ${action}验证</td></tr>
<tr><td style="padding:4px 24px 22px;font-family:-apple-system,'PingFang SC','Microsoft YaHei',Arial,sans-serif">
<div style="font-size:16px;font-weight:700;color:#111">你的${action}验证码</div>
<div style="margin:6px 0 14px;font:700 34px/1.2 Consolas,'Courier New',monospace;letter-spacing:6px;color:#111">${esc(code)}</div>
<p style="margin:0;font-size:14px;line-height:1.6;color:#444">${purpose === 'hosting' ? '仅用于本人认领 USIMBox 线路，请勿转发。' : purpose === 'signin' ? '把验证码填回页面即可登录，新邮箱会自动开通账户。' : '把验证码填回注册页面即可完成注册。'}10 分钟内有效。</p></td></tr>
<tr><td style="padding:14px 24px;border-top:1px solid #eee;font-size:12px;line-height:1.6;color:#8a8a8a">如果不是你本人操作，请忽略这封邮件，不会创建任何账户。</td></tr>
</table></td></tr></table></body></html>`;
}
