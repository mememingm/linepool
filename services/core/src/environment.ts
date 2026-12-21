import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { rechargeRulesSchema } from '@linepool/contracts';
import { validateTestDatabase, validateTestSchema } from './test-database.js';
import { isLeaseFamily } from './lease-family.js';
import { resolveTencentSesConfig } from './tencent-ses.js';

export type SiteId = 'linepool' | 'once' | 'ownline' | 'duplex';
export type SiteProduct = 'SMS_CODE' | 'NUMBER_LEASE';
const productSchema = z.enum(['SMS_CODE', 'NUMBER_LEASE']);

/** Per-site deployment defaults. LinePool and ONCE values are the historical ones, unchanged. */
export const SITE_DEFAULTS: Record<SiteId, { product: SiteProduct; apiPort: number; webPort: number; cookie: string; name: string }> = {
  linepool: { product: 'SMS_CODE', apiPort: 3010, webPort: 5178, cookie: 'linepool_react_session', name: 'LINEPOOL' },
  once: { product: 'NUMBER_LEASE', apiPort: 3011, webPort: 5174, cookie: 'once_core_session', name: 'ONCE' },
  ownline: { product: 'NUMBER_LEASE', apiPort: 3030, webPort: 5198, cookie: 'ownline_session', name: 'OWNLINE' },
  duplex: { product: 'NUMBER_LEASE', apiPort: 3060, webPort: 5228, cookie: 'duplex_session', name: 'DUPLEX' },
};

export type DeploymentValidationValues = {
  NODE_ENV: 'development' | 'production' | 'test';
  SITE_ID: SiteId;
  PROCESS_ROLE: 'api' | 'worker' | 'autopilot_worker';
  PC_MODE: 'mock' | 'real' | 'disabled';
  LOCAL_SANDBOX: boolean;
  PC_WORKER_SCOPE: 'list' | 'agents';
  PC_WORKER_CONNECTION_IDS: string[];
  SHOP_DELIVERY_SWEEP_SINCE?: string;
  OWNLINE_DELIVERY_SINCE?: string;
  PAYMENT_MODE?: 'mock' | 'real';
  PAYMENT_PROVIDER?: 'epusdt' | 'payssion';
  PAYSSION_API_KEY?: string;
  PAYSSION_SECRET_KEY?: string;
  PAYSSION_BASE_URL?: string;
  PAYSSION_PM_ID?: string;
  PAYSSION_REDIRECT_HOSTS?: string[];
  PAYMENT_RETURN_URL?: string;
  PAYMENT_NOTIFY_URL?: string;
};

/** Production LinePool must declare every switch that would otherwise fail open into a silent no-op. */
export function validateDeployment(values: DeploymentValidationValues, rawEnv: NodeJS.ProcessEnv = process.env): string[] {
  if (values.NODE_ENV === 'production' && isLeaseFamily(values.SITE_ID)) return validateOwnlineDeployment(values, rawEnv);
  if (values.NODE_ENV !== 'production' || values.SITE_ID !== 'linepool') return [];
  const errors: string[] = [];
  if (values.PC_MODE !== 'real') errors.push('PC_MODE must be "real"');
  if (values.LOCAL_SANDBOX) errors.push('LOCAL_SANDBOX must be "false"');
  if (values.PROCESS_ROLE === 'worker') {
    if (!String(rawEnv.PC_WORKER_SCOPE ?? '').trim()) errors.push('PC_WORKER_SCOPE must be set explicitly');
    if (values.PC_WORKER_SCOPE === 'list' && values.PC_WORKER_CONNECTION_IDS.length === 0) {
      errors.push('PC_WORKER_CONNECTION_IDS must not be empty when PC_WORKER_SCOPE=list');
    }
    if (!values.SHOP_DELIVERY_SWEEP_SINCE) errors.push('SHOP_DELIVERY_SWEEP_SINCE must be set');
  }
  return errors;
}

function isHttpsUrl(value: string | undefined): boolean {
  if (!value?.trim()) return false;
  try { return new URL(value).protocol === 'https:'; }
  catch { return false; }
}

function isSafePublicHttpsOrigin(value: string | undefined): boolean {
  if (!value?.trim()) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return false;
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (/^(127\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host)) return false;
    if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return false;
    return true;
  } catch {
    return false;
  }
}

/** Lease-family production uses the existing OWNLINE_* configuration keys on each independent deployment. */
function validateOwnlineDeployment(values: DeploymentValidationValues, rawEnv: NodeJS.ProcessEnv): string[] {
  const errors: string[] = [];
  if (values.PC_MODE !== 'real') errors.push('PC_MODE must be "real"');
  if (values.LOCAL_SANDBOX) errors.push('LOCAL_SANDBOX must be "false"');
  if (String(rawEnv.OWNLINE_DOMAIN_VERIFY ?? '').trim() === 'mock') errors.push('OWNLINE_DOMAIN_VERIFY must not be "mock"');
  const provider = values.PAYMENT_PROVIDER ?? (rawEnv.PAYMENT_PROVIDER?.trim() || 'epusdt');
  if (values.PAYMENT_MODE === 'real' && provider === 'epusdt') {
    for (const name of ['EPUSDT_PID', 'EPUSDT_SECRET_KEY']) if (!rawEnv[name]?.trim()) errors.push(`${name} must be set`);
    for (const name of ['EPUSDT_BASE_URL', 'EPUSDT_NOTIFY_URL']) if (!isHttpsUrl(rawEnv[name])) errors.push(`${name} must be an HTTPS URL`);
  }
  if (values.PAYMENT_MODE === 'real' && provider === 'payssion') {
    const apiKey = values.PAYSSION_API_KEY ?? rawEnv.PAYSSION_API_KEY;
    const secretKey = values.PAYSSION_SECRET_KEY ?? rawEnv.PAYSSION_SECRET_KEY;
    const pmId = values.PAYSSION_PM_ID ?? rawEnv.PAYSSION_PM_ID;
    const redirectHosts = values.PAYSSION_REDIRECT_HOSTS
      ?? rawEnv.PAYSSION_REDIRECT_HOSTS?.split(',').map(host => host.trim()).filter(Boolean);
    if (!apiKey?.trim()) errors.push('PAYSSION_API_KEY must be set');
    if (!secretKey?.trim()) errors.push('PAYSSION_SECRET_KEY must be set');
    if (!pmId?.trim()) errors.push('PAYSSION_PM_ID must be set');
    if (!redirectHosts?.some(host => host.trim())) errors.push('PAYSSION_REDIRECT_HOSTS must contain at least one host');
    const urls: [string, string | undefined][] = [
      ['PAYSSION_BASE_URL', values.PAYSSION_BASE_URL ?? rawEnv.PAYSSION_BASE_URL],
      ['PAYMENT_RETURN_URL', values.PAYMENT_RETURN_URL ?? rawEnv.PAYMENT_RETURN_URL],
      ['PAYMENT_NOTIFY_URL', values.PAYMENT_NOTIFY_URL ?? rawEnv.PAYMENT_NOTIFY_URL],
    ];
    for (const [name, value] of urls) {
      if (!isHttpsUrl(value)) errors.push(`${name} must be an HTTPS URL`);
    }
  }
  if (String(rawEnv.OWNLINE_STRIPE_ENABLED ?? '').trim() === 'true' && values.PROCESS_ROLE !== 'worker') {
    if (!/^(sk|rk)_live_/.test(rawEnv.STRIPE_SECRET_KEY?.trim() ?? '')) errors.push('STRIPE_SECRET_KEY must be a live secret or restricted key');
    if (!/^whsec_/.test(rawEnv.STRIPE_WEBHOOK_SECRET?.trim() ?? '')) errors.push('STRIPE_WEBHOOK_SECRET must be set');
  }
  if (values.PROCESS_ROLE === 'worker') {
    if (!String(rawEnv.PC_WORKER_SCOPE ?? '').trim()) errors.push('PC_WORKER_SCOPE must be set explicitly');
    if (values.PC_WORKER_SCOPE === 'list' && values.PC_WORKER_CONNECTION_IDS.length === 0) {
      errors.push('PC_WORKER_CONNECTION_IDS must not be empty when PC_WORKER_SCOPE=list');
    }
    if (!values.OWNLINE_DELIVERY_SINCE) errors.push('OWNLINE_DELIVERY_SINCE must be set');
  }
  if (rawEnv.COPILOT_MODE === 'real') {
    if (rawEnv.COPILOT_BASE_URL?.trim() && !isHttpsUrl(rawEnv.COPILOT_BASE_URL.trim())) {
      errors.push('COPILOT_BASE_URL must be an HTTPS URL');
    }
    if (rawEnv.COPILOT_VISION_BASE_URL?.trim() && !isHttpsUrl(rawEnv.COPILOT_VISION_BASE_URL.trim())) {
      errors.push('COPILOT_VISION_BASE_URL must be an HTTPS URL');
    }
    if (rawEnv.COPILOT_FALLBACK_BASE_URL?.trim() && !isHttpsUrl(rawEnv.COPILOT_FALLBACK_BASE_URL.trim())) {
      errors.push('COPILOT_FALLBACK_BASE_URL must be an HTTPS URL');
    }
  }
  if (values.SITE_ID === 'duplex' && String(rawEnv.USIMBOX_HOSTING_ENABLED ?? '').trim() === 'true') {
    if (String(rawEnv.USIMBOX_HOSTING_MODE ?? '').trim() !== 'real') {
      errors.push('USIMBOX_HOSTING_MODE must be "real" when USIMBOX_HOSTING_ENABLED=true in production');
    }
    if (!isSafePublicHttpsOrigin(rawEnv.USIMBOX_BRIDGE_BASE_URL)) {
      errors.push('USIMBOX_BRIDGE_BASE_URL must be a public HTTPS URL without credentials, query, or fragment');
    }
    if ((rawEnv.USIMBOX_BRIDGE_SECRET?.trim() ?? '').length < 32) {
      errors.push('USIMBOX_BRIDGE_SECRET must be at least 32 characters in production');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawEnv.USIMBOX_HOSTING_CONNECTION_ID?.trim() ?? '')) {
      errors.push('USIMBOX_HOSTING_CONNECTION_ID must be set to a dedicated non-retail PinClode connection UUID in production');
    }
  }
  return errors;
}

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  SITE_ID: z.enum(['linepool', 'once', 'ownline', 'duplex']).default('linepool'),
  PRODUCT: productSchema.optional(),
  PROCESS_ROLE: z.enum(['api', 'worker', 'autopilot_worker']).default('api'),
  ENABLED_MODULES: z.string().transform(value => value.split(',').map(module => module.trim()).filter(Boolean))
    .pipe(z.array(productSchema).max(1)).optional(),
  LOCAL_SANDBOX: z.enum(['true','false']).default('false').transform(value => value === 'true'),
  API_HOST: z.string().default('127.0.0.1'),
  // Exact proxy IPs only; no blanket trust or attacker-controlled forwarding chain.
  TRUSTED_PROXY_IPS: z.string().default('').transform(value => value.split(',').map(ip => ip.trim()).filter(Boolean))
    .pipe(z.array(z.union([z.ipv4(), z.ipv6()]))),
  API_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  DATABASE_URL: z.string().url().refine(value => ['postgres:', 'postgresql:'].includes(new URL(value).protocol)),
  DB_POOL_MAX: z.coerce.number().int().min(2).max(30).default(10),
  DEMO_EMAIL: z.string().trim().toLowerCase().email().optional(),
  WEB_ORIGIN: z.string().url().refine(value => new URL(value).origin === value).optional(),
  PASSWORD_RESET_URL: z.string().url().refine(value => {
    const url = new URL(value);
    return !url.username && !url.password && !url.search && !url.hash;
  }, 'PASSWORD_RESET_URL must not contain credentials, query parameters or a fragment').optional(),
  SELF_SERVICE_ORIGINS: z.string().default('').transform(value => value.split(',').map(origin => origin.trim()).filter(Boolean))
    .pipe(z.array(z.string().url().refine(value => new URL(value).origin === value)).max(16)),
  SMTP_HOST: z.string().trim().default(''),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
  SMTP_USER: z.string().default(''),
  SMTP_PASSWORD: z.string().default(''),
  SMTP_FROM: z.union([z.literal(''), z.string().email()]).default(''),
  // Tencent Cloud SES API (lease-family verification codes; takes precedence over SMTP when configured).
  TENCENT_SES_SECRET_ID: z.string().trim().max(256).default(''),
  TENCENT_SES_SECRET_KEY: z.string().trim().max(256).default(''),
  TENCENT_SES_TOKEN: z.string().trim().max(2048).default(''),
  TENCENT_SES_REGION: z.string().trim().max(40).default('ap-hongkong'),
  TENCENT_SES_ENDPOINT: z.string().trim().max(253).default(''),
  TENCENT_SES_FROM: z.union([z.literal(''), z.string().trim().email()]).default(''),
  TENCENT_SES_TEMPLATE_ID: z.string().trim().max(20).default(''),
  TENCENT_SES_RESET_TEMPLATE_ID: z.string().trim().max(20).default(''),
  TENCENT_SES_FORWARD_TEMPLATE_ID: z.string().trim().max(20).default(''),
  // Cloudflare Turnstile (optional; both keys must be set to enforce human verification on web auth forms).
  TURNSTILE_SITE_KEY: z.string().trim().max(256).default(''),
  TURNSTILE_SECRET_KEY: z.string().trim().max(256).default(''),
  TURNSTILE_ALLOWED_HOSTS: z.string().default('').transform(value => value.split(',').map(host => host.trim().toLowerCase()).filter(Boolean)),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  PINGCODE_WEBHOOK_SECRET: z.string().default('').refine(value => value === ''
    || (Buffer.byteLength(value, 'utf8') >= 32 && Buffer.byteLength(value, 'utf8') <= 512),
  'PINGCODE_WEBHOOK_SECRET must be empty (disabled) or contain 32..512 bytes'),
  // Trusted local Mock account identifiers select database routing; they are not credentials.
  PINGCODE_EXTERNAL_ACCOUNT_ID: z.string().trim().min(1).max(200).default('mock-linepool'),
  ONCE_PINGCODE_EXTERNAL_ACCOUNT_ID: z.string().trim().min(1).max(200).default('mock-once'),
  OWNLINE_PINGCODE_EXTERNAL_ACCOUNT_ID: z.string().trim().min(1).max(200).default('mock-ownline'),
  DUPLEX_PINGCODE_EXTERNAL_ACCOUNT_ID: z.string().trim().min(1).max(200).default('mock-duplex'),
  PC_MODE: z.enum(['mock', 'real', 'disabled']).default('mock'),
  PAYMENT_MODE: z.enum(['mock', 'real']).default('mock'),
  /** Which real gateway PAYMENT_MODE=real uses. All gateway values below come from the environment, never code. */
  PAYMENT_PROVIDER: z.enum(['epusdt', 'payssion']).default('epusdt'),
  /** OwnLine top-up amounts in whole US dollars: quick-pick buttons and the custom-amount range. */
  OWNLINE_RECHARGE_PRESETS: z.string().default('10,30,50,100').transform(value => value.split(',').map(item => item.trim()).filter(Boolean).map(Number))
    .refine(list => list.length > 0 && list.length <= 12 && list.every(item => Number.isSafeInteger(item) && item > 0), 'OWNLINE_RECHARGE_PRESETS must be 1-12 positive whole dollar amounts'),
  OWNLINE_RECHARGE_MIN: z.coerce.number().int().min(1).default(1),
  OWNLINE_RECHARGE_MAX: z.coerce.number().int().min(1).max(1_000_000).default(100_000),
  /** Optional extra quick-pick in US cents below the whole-dollar rule, for cheap real-payment tests (e.g. 10 = $0.10). Unset = none. */
  OWNLINE_RECHARGE_TEST_CENTS: z.coerce.number().int().min(1).max(99).optional(),
  EPUSDT_BASE_URL: z.union([z.literal(''), z.string().trim().url()]).optional(),
  EPUSDT_PID: z.string().trim().optional(),
  EPUSDT_SECRET_KEY: z.string().trim().optional(),
  EPUSDT_NOTIFY_URL: z.union([z.literal(''), z.string().trim().url()]).optional(),
  /** Optional browser return page after paying on the gateway cashier. */
  EPUSDT_REDIRECT_URL: z.union([z.literal(''), z.string().trim().url()]).optional(),
  EPUSDT_NETWORK: z.string().trim().min(1).default('tron'),
  EPUSDT_TOKEN: z.string().trim().min(1).default('usdt'),
  EPUSDT_CURRENCY: z.string().trim().min(1).default('usd'),
  /** Extra hosts allowed in the gateway's payment_url, besides EPUSDT_BASE_URL's own host. */
  EPUSDT_PAYMENT_HOSTS: z.string().transform(value => value.split(',').map(host => host.trim()).filter(Boolean)).optional(),
  /** Server file with each agent shop's own Epusdt PID/secret (see ownline/shop-payments.ts); unset = agent shops cannot collect. */
  OWNLINE_SHOP_PAYMENTS_FILE: z.string().trim().optional(),
  PAYSSION_API_KEY: z.string().trim().optional(),
  PAYSSION_SECRET_KEY: z.string().trim().optional(),
  PAYSSION_BASE_URL: z.union([z.literal(''), z.string().trim().url()]).optional(),
  PAYSSION_PM_ID: z.string().trim().optional(),
  PAYSSION_REDIRECT_HOSTS: z.string().transform(value => value.split(',').map(host => host.trim()).filter(Boolean)).optional(),
  PAYMENT_RETURN_URL: z.union([z.literal(''), z.string().trim().url()]).optional(),
  PAYMENT_NOTIFY_URL: z.union([z.literal(''), z.string().trim().url()]).optional(),
  /**
   * Stripe card top-ups beside USDT (payment/stripe.ts). New Stripe orders only when OWNLINE_STRIPE_ENABLED=true,
   * PAYMENT_MODE=real and both keys are set; with the keys set but the flag off, existing Stripe orders still settle.
   */
  OWNLINE_STRIPE_ENABLED: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
  STRIPE_SECRET_KEY: z.string().trim().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().trim().optional(),
  OWNLINE_STRIPE_FEE_PERCENT: z.coerce.number().min(0).max(20).default(4.4)
    .refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, 'OWNLINE_STRIPE_FEE_PERCENT allows at most two decimals'),
  OWNLINE_STRIPE_FEE_FIXED_CENTS: z.coerce.number().int().min(0).max(500).default(30),
  OWNLINE_STRIPE_MIN_CREDIT_USD: z.coerce.number().int().min(1).max(1000).default(10),
  PC_BASE_URL: z.string().url().refine(value => {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  }, 'PC_BASE_URL must be an HTTP(S) deployment prefix without credentials, query or fragment').optional(),
  OWNLINE_PC_SMS_BASE_URL: z.string().url().pipe(z.string().refine(value => {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
  }, 'OWNLINE_PC_SMS_BASE_URL must be an HTTPS deployment prefix without credentials, query or fragment')).optional(),
  PC_CLIENT_SECRET: z.string().min(1).max(4096).optional(),
  PC_APPLICATION_ID: z.string().trim().min(1).max(200).optional(),
  PC_ISSUER: z.string().trim().min(1).max(500).optional(),
  PC_AUTH_CALLBACK_URL: z.string().url().refine(value => {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  }, 'PC_AUTH_CALLBACK_URL must not contain credentials, query or fragment').optional(),
  PC_NUMBER_REGION: z.enum(['us', 'gb', 'ca', 'sg', 'de', 'nl']).optional(),
  PC_NUMBER_CAPABILITIES: z.string().default('').transform(value => value.split(',').map(item => item.trim()).filter(Boolean))
    .pipe(z.array(z.literal('SEND_SMS')).max(1)),
  PC_REFRESH_EARLY_SECONDS: z.coerce.number().int().min(1).max(3600).default(300),
  PC_POLL_IDLE_SECONDS: z.coerce.number().int().min(1).max(86400).default(60),
  PC_POLL_WAIT_SECONDS: z.coerce.number().int().min(1).max(86400).default(5),
  // Real PC message cadence between full number snapshots (which keep PC_POLL_IDLE_SECONDS). Unset = same as idle.
  PC_POLL_MESSAGE_SECONDS: z.coerce.number().int().min(1).max(86400).optional(),
  PC_WAIT_SECONDS: z.coerce.number().int().min(1).max(3600).default(120),
  /** LinePool beta only: lets administrators grant points manually until real payment opens. */
  ADMIN_POINTS_GRANT_ENABLED: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
  PC_WORKER_CONNECTION_IDS: z.string().default('').transform(value => value.split(',').map(id => id.trim()).filter(Boolean))
    .pipe(z.array(z.uuid())),
  PC_WORKER_SCOPE: z.enum(['list', 'agents']).default('list'),
  PC_WORKER_EXCLUDE_CONNECTION_IDS: z.string().default('').transform(value => value.split(',').map(id => id.trim()).filter(Boolean))
    .pipe(z.array(z.uuid())),
  PC_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(3),
  PC_HTTP_MAX_CONCURRENT: z.coerce.number().int().min(1).max(16).default(6),
  SHOP_DELIVERY_SWEEP_SINCE: z.iso.datetime({ offset: true }).optional(),
  // Lease-family configuration retains the OWNLINE_* keys for both deployments.
  OWNLINE_DELIVERY_SINCE: z.iso.datetime({ offset: true }).optional(),
  OWNLINE_HOLD_DAYS: z.coerce.number().int().min(0).max(90).default(7),
  // SMS text and codes are cleared this many days after receipt (records stay; only content is removed).
  OWNLINE_SMS_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  OWNLINE_HOLD_MAX_DAYS: z.coerce.number().int().min(1).max(3650).default(365),
  OWNLINE_FORWARD_ENABLED: z.enum(['true', 'false']).default('true').transform(value => value === 'true'),
  OWNLINE_FORWARD_MODE: z.enum(['mock', 'real']).default('mock'),
  OWNLINE_FORWARD_SECRET_KEY: z.string().trim().refine(value => /^[a-f0-9]{64}$/i.test(value)
    || /^[A-Za-z0-9+/]{43}=$/.test(value), 'Forwarding encryption key must encode exactly 32 bytes').optional(),
  // Encrypts each PC connection's receive-webhook signing secret at rest (32 bytes, hex or base64).
  OWNLINE_PC_WEBHOOK_KEY: z.string().trim().refine(value => /^[a-f0-9]{64}$/i.test(value)
    || /^[A-Za-z0-9+/]{43}=$/.test(value), 'PC webhook encryption key must encode exactly 32 bytes').optional(),
  // Signing secret of the application-level receive webhook (PinClode 应用管理 → 收信 Webhook); unset = endpoint disabled.
  OWNLINE_PC_APP_WEBHOOK_SECRET: z.string().trim().min(8).max(512).optional(),
  // Public https origin PinClode can reach (shown to admins as the callback base); unset = path only.
  OWNLINE_PUBLIC_BASE_URL: z.string().trim().url().optional(),
  OWNLINE_TELEGRAM_BOT_TOKEN: z.string().trim().min(1).max(512).optional(),
  OWNLINE_TELEGRAM_BOT_USERNAME: z.string().trim().regex(/^[A-Za-z0-9_]{5,32}$/).optional(),
  // NoonPing official Telegram entry + @noonping_bot webhook bot.
  DUPLEX_TG_CHANNEL_URL: z.string().trim().max(300).optional(),
  DUPLEX_TG_SUPPORT_URL: z.string().trim().max(300).optional(),
  DUPLEX_TG_BOT_URL: z.string().trim().max(300).optional(),
  DUPLEX_TG_BOT_TOKEN: z.string().trim().min(1).max(512).optional(),
  DUPLEX_TG_WEBHOOK_SECRET: z.string().trim().min(8).max(256).optional(),
  DUPLEX_TG_CHANNEL_ID: z.string().trim().max(64).optional(),
  DUPLEX_TG_ADMIN_CHAT_ID: z.string().trim().max(64).optional(),
  // Operator-facing time zone: alert timestamps and the default for console day boundaries.
  OWNLINE_TIME_ZONE: z.string().trim().refine(zone => { try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; } },
    'OWNLINE_TIME_ZONE must be an IANA time zone').default('Asia/Shanghai'),
  // Operator alerts when the official shop's PinClode connection stops syncing (worker connection watch).
  OWNLINE_OPS_ALERT_EMAIL: z.string().trim().email().optional(),
  OWNLINE_OPS_ALERT_TELEGRAM_CHAT: z.string().trim().regex(/^-?\d{1,20}$/).optional(),
  OWNLINE_RESALE_COOLDOWN_DAYS: z.coerce.number().int().min(0).max(365).default(30),
  OWNLINE_LOCK_MINUTES: z.coerce.number().int().min(1).max(60).default(10),
  // Referral (2026-11-18): inviter gets RATE% of each friend order's cash part as bonus, SETTLE days after completion,
  // for orders within REWARD_DAYS of the friend's sign-up (0 = no limit). Official shop buyers only.
  /** Salt for the hashed network / device signals used against campaign abuse (ownline/campaigns.ts). */
  OWNLINE_SIGNAL_SALT: z.string().min(8).max(256).default('ownline-signal-v1'),
  OWNLINE_REFERRAL_ENABLED: z.enum(['true', 'false']).default('true').transform(value => value === 'true'),
  OWNLINE_REFERRAL_RATE_PERCENT: z.coerce.number().int().min(1).max(50).default(6),
  OWNLINE_REFERRAL_REWARD_DAYS: z.coerce.number().int().min(0).max(3650).default(365),
  OWNLINE_REFERRAL_SETTLE_DAYS: z.coerce.number().int().min(0).max(90).default(0),
  // Hosts that serve the official shop, the agent workbench and the admin console (comma list; WEB_ORIGIN's host is always included).
  OWNLINE_OFFICIAL_HOSTS: z.string().default('').transform(value => value.split(',').map(host => host.trim().toLowerCase()).filter(Boolean)),
  // Base domains that give every agent shop a default address `{slug}.{base}` (comma list; empty = off). The first is
  // current and used for links; later ones are former bases whose shop addresses 301 to the current base.
  OWNLINE_SHOP_BASE_DOMAINS: z.string().default('').transform(value => value.split(',').map(host => host.trim().toLowerCase()).filter(Boolean)),
  // How agent shop domains prove control: a DNS TXT record, or (non-production sandboxes only) an automatic mock pass.
  OWNLINE_DOMAIN_VERIFY: z.enum(['dns', 'mock']).default('dns'),
  // Optional CNAME target shown to agents when they point a domain at the site.
  OWNLINE_DNS_TARGET: z.string().trim().max(253).optional(),
  OWNLINE_DOMAIN_REDIRECT_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  OWNLINE_MOCK_STOCK_SCENARIO: z.enum(['SUCCESS', 'FAILURE', 'SLOW']).default('SUCCESS'),
  OWNLINE_MOCK_QUOTA_SCENARIO: z.enum(['normal', 'exhausted', 'unknown']).default('normal'),
  PC_MOCK_REFRESH_MODE: z.enum(['SUCCESS', 'REJECTED', 'UNKNOWN']).default('SUCCESS'),
  PC_MOCK_SNAPSHOT_PAGE_SIZE: z.coerce.number().int().min(1).max(1000).default(100),
  PC_MOCK_SNAPSHOT_FAIL_ACCOUNT: z.string().trim().max(200).default(''),
  PC_MOCK_SNAPSHOT_FAIL_PAGE: z.coerce.number().int().min(2).default(2),
  // Duplex SMS Copilot (only loaded when SITE_ID=duplex; defaults to zero-network mock mode).
  COPILOT_MODE: z.enum(['mock', 'real']).default('mock'),
  COPILOT_BASE_URL: z.union([z.literal(''), z.string().trim().url()]).optional(),
  COPILOT_API_KEY: z.string().trim().max(4096).optional(),
  COPILOT_MODEL_FAST: z.string().trim().min(1).max(120).default('gpt-4o-mini'),
  COPILOT_MODEL_SMART: z.string().trim().min(1).max(120).default('gpt-4o-mini'),
  COPILOT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  COPILOT_VISION_PROTOCOL: z.enum(['gemini', 'openai']).default('gemini'),
  COPILOT_VISION_BASE_URL: z.union([z.literal(''), z.string().trim().url()]).default('https://generativelanguage.googleapis.com/v1beta'),
  COPILOT_VISION_API_KEY: z.string().trim().max(4096).optional(),
  COPILOT_VISION_MODEL: z.string().trim().min(1).max(120).default('gemini-3.5-flash-lite'),
  // Optional fallback OpenAI-compatible LLM for Autopilot failover + worker concurrency controls.
  COPILOT_FALLBACK_BASE_URL: z.union([z.literal(''), z.string().trim().url()]).optional(),
  COPILOT_FALLBACK_API_KEY: z.string().trim().max(4096).optional(),
  COPILOT_FALLBACK_MODEL: z.string().trim().max(120).optional(),
  AUTOPILOT_LLM_CONCURRENCY: z.coerce.number().int().min(1).max(24).default(6),
  AUTOPILOT_WORKER_ENABLED: z.enum(['true', 'false']).default('true').transform(v => v === 'true'),
  // USIMBox -> NoonPing -> PinClode cloud hosting bridge (only active on SITE_ID=duplex; off by default).
  USIMBOX_HOSTING_ENABLED: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  USIMBOX_HOSTING_MODE: z.enum(['mock', 'real']).default('mock'),
  USIMBOX_BRIDGE_BASE_URL: z.union([z.literal(''), z.string().trim().url()]).optional(),
  USIMBOX_BRIDGE_SECRET: z.string().trim().max(512).default(''),
  USIMBOX_CLAIM_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(1800).default(600),
  // No quote or wallet reservation until the store has set its 30-day price and retention period.
  USIMBOX_HOSTING_PRICE_POINTS: z.coerce.number().int().positive().max(2147483647).optional(),
  USIMBOX_HOSTING_MMS_PRICE_POINTS: z.coerce.number().int().positive().max(2147483647).optional(),
  USIMBOX_HOSTING_VOICE_PRICE_POINTS: z.coerce.number().int().positive().max(2147483647).optional(),
  USIMBOX_HOSTING_HOLD_DAYS: z.coerce.number().int().min(0).max(365).optional(),
  USIMBOX_HOSTING_CONNECTION_ID: z.union([z.literal(''), z.string().trim().uuid()]).optional(),
  USIMBOX_HOSTING_PREPAY_ENABLED: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  // Optional display/validation configuration only; it never enables a payment provider.
  RECHARGE_RULES: z.string().optional().transform((value, context) => {
    if (!value?.trim()) return null;
    try { return rechargeRulesSchema.parse(JSON.parse(value)); }
    catch { context.addIssue({ code: 'custom', message: 'RECHARGE_RULES must be a valid recharge rules JSON object' }); return z.NEVER; }
  }),
}).transform(values => {
  const site = SITE_DEFAULTS[values.SITE_ID];
  const product = values.PRODUCT ?? site.product;
  const origin = values.WEB_ORIGIN ?? `http://127.0.0.1:${site.webPort}`;
  return {
    ...values,
    PRODUCT: product,
    ENABLED_MODULES: values.ENABLED_MODULES ?? [product],
    API_PORT: values.API_PORT ?? site.apiPort,
    WEB_ORIGIN: origin,
    PASSWORD_RESET_URL: values.PASSWORD_RESET_URL ?? `${origin}/reset-password`,
    PC_APPLICATION_ID: values.PC_APPLICATION_ID ?? (values.PC_MODE === 'mock' ? `mock-${values.SITE_ID}` : ''),
    PC_ISSUER: values.PC_ISSUER ?? (values.PC_MODE === 'mock' ? 'mock-pinclode' : ''),
    PC_AUTH_CALLBACK_URL: values.PC_AUTH_CALLBACK_URL ?? (values.PC_MODE === 'mock' ? `${origin}/api/pc/auth/callback` : ''),
  };
});
@Injectable()
export class Environment {
  readonly values = schema.parse(process.env.NODE_ENV === 'test'
    ? { ...process.env, DATABASE_URL: validateTestDatabase(process.env).connectionString }
    : process.env);
  readonly testSchema = this.values.NODE_ENV === 'test' ? validateTestSchema(process.env.TEST_DATABASE_SCHEMA) : undefined;
  readonly sessionMaxAge = this.values.SESSION_TTL_HOURS * 3600000;
  readonly allowedOrigins = this.values.SELF_SERVICE_ORIGINS.length
    ? this.values.SELF_SERVICE_ORIGINS : [this.values.WEB_ORIGIN];
  get siteId(): SiteId { return this.values.SITE_ID; }
  get product(): SiteProduct { return this.values.PRODUCT; }
  get processRole(): 'api' | 'worker' | 'autopilot_worker' { return this.values.PROCESS_ROLE; }
  get isApi() { return this.processRole === 'api'; }
  get isWorker() { return this.processRole === 'worker'; }
  get isAutopilotWorker() { return this.processRole === 'autopilot_worker'; }
  get runsAutopilotWorker() {
    return this.siteId === 'duplex'
      && this.values.AUTOPILOT_WORKER_ENABLED
      && (this.processRole === 'worker' || this.processRole === 'autopilot_worker');
  }
  get cookieName() { return SITE_DEFAULTS[this.siteId].cookie; }
  get pcProvider(): 'pingcode-mock' | 'pingcode' { return this.values.PC_MODE === 'mock' ? 'pingcode-mock' : 'pingcode'; }
  get selfServiceExternalAccountId() {
    if (this.siteId === 'ownline') return this.values.OWNLINE_PINGCODE_EXTERNAL_ACCOUNT_ID;
    if (this.siteId === 'duplex') return this.values.DUPLEX_PINGCODE_EXTERNAL_ACCOUNT_ID;
    return this.siteId === 'once' ? this.values.ONCE_PINGCODE_EXTERNAL_ACCOUNT_ID : this.values.PINGCODE_EXTERNAL_ACCOUNT_ID;
  }
  get enabledModules(): readonly SiteProduct[] { return this.values.ENABLED_MODULES; }
  isModuleEnabled(product: SiteProduct) { return this.enabledModules.includes(product); }
  get siteName() { return SITE_DEFAULTS[this.siteId].name; }
  get brandName() { return this.siteId === 'duplex' ? 'NoonPing' : this.siteId === 'ownline' ? 'OwnLine' : this.siteName; }
  get passwordResetUrl() { return this.values.PASSWORD_RESET_URL; }
  constructor() {
    const deploymentErrors = validateDeployment(this.values, process.env);
    if (deploymentErrors.length) {
      throw new Error(`Unsafe production deployment configuration:\n- ${deploymentErrors.join('\n- ')}`);
    }
    if (this.values.PC_MODE === 'disabled'
      && (this.siteId !== 'duplex' || this.values.NODE_ENV !== 'development' || !this.isApi)) {
      throw new Error('Disabled PC mode is only available to the local Duplex API');
    }
    if (this.values.PC_MODE === 'real') {
      const missing = ['PC_BASE_URL', 'PC_CLIENT_SECRET', 'PC_APPLICATION_ID', 'PC_ISSUER', 'PC_AUTH_CALLBACK_URL', 'PC_NUMBER_REGION']
        .filter(key => !this.values[key as keyof typeof this.values]);
      if (missing.length) throw new Error(`Real PinClode requires explicit configuration: ${missing.join(', ')}`);
      if (this.values.NODE_ENV === 'production' && (!this.values.PC_BASE_URL!.startsWith('https://')
        || !this.values.PC_AUTH_CALLBACK_URL.startsWith('https://'))) throw new Error('Production PinClode URLs must use HTTPS');
    }
    const expectedProduct = SITE_DEFAULTS[this.siteId].product;
    if (this.product !== expectedProduct || this.enabledModules.some(product => product !== expectedProduct)) {
      throw new Error('PRODUCT and ENABLED_MODULES must match SITE_ID');
    }
    if (!this.allowedOrigins.includes(new URL(this.passwordResetUrl).origin)) {
      throw new Error('PASSWORD_RESET_URL must use an allowed self-service origin');
    }
    if (this.values.PC_POLL_WAIT_SECONDS > this.values.PC_POLL_IDLE_SECONDS) {
      throw new Error('PC_POLL_WAIT_SECONDS must not exceed PC_POLL_IDLE_SECONDS');
    }
    const messageSeconds = this.values.PC_POLL_MESSAGE_SECONDS;
    if (messageSeconds !== undefined && (messageSeconds > this.values.PC_POLL_IDLE_SECONDS || messageSeconds < this.values.PC_POLL_WAIT_SECONDS)) {
      throw new Error('PC_POLL_MESSAGE_SECONDS must be between PC_POLL_WAIT_SECONDS and PC_POLL_IDLE_SECONDS');
    }
    if (Boolean(this.values.SMTP_USER) !== Boolean(this.values.SMTP_PASSWORD)) {
      throw new Error('SMTP_USER and SMTP_PASSWORD must be configured together');
    }
    if (isLeaseFamily(this.siteId)) {
      resolveTencentSesConfig(this.values, process.env);
    }
    if ((this.siteId === 'ownline' || this.siteId === 'duplex') && this.values.OWNLINE_FORWARD_ENABLED && this.values.OWNLINE_FORWARD_MODE === 'real') {
      // Only the encryption key is mandatory. Each channel turns on by itself once its own settings are present:
      // EMAIL needs SMTP_HOST + SMTP_FROM, TELEGRAM needs both bot settings; webhook, Feishu and WeCom need nothing.
      if (!this.values.OWNLINE_FORWARD_SECRET_KEY) throw new Error('Real forwarding requires OWNLINE_FORWARD_SECRET_KEY');
      if (Boolean(this.values.OWNLINE_TELEGRAM_BOT_TOKEN) !== Boolean(this.values.OWNLINE_TELEGRAM_BOT_USERNAME)) {
        throw new Error('OWNLINE_TELEGRAM_BOT_TOKEN and OWNLINE_TELEGRAM_BOT_USERNAME must be configured together');
      }
    }
    if (this.values.LOCAL_SANDBOX) {
      const database = new URL(this.values.DATABASE_URL);
      const sandboxDatabase = /_(sandbox|test)$/.test(database.pathname)
        || (isLeaseFamily(this.siteId) && /^\/(ownline|duplex)_itest_[a-f0-9]{16}_itest$/.test(database.pathname)
          && database.pathname.startsWith(`/${this.siteId}_itest_`));
      if (this.values.NODE_ENV === 'production' || this.values.API_HOST !== '127.0.0.1'
        || !['127.0.0.1','localhost'].includes(database.hostname) || !sandboxDatabase
        || new URL(this.values.WEB_ORIGIN).hostname !== '127.0.0.1'
        || this.allowedOrigins.some(origin => new URL(origin).hostname !== '127.0.0.1')) throw new Error('Sandbox requires an explicit isolated local database and loopback services');
    }
    if (this.values.NODE_ENV === 'production' && [this.values.WEB_ORIGIN, ...this.allowedOrigins].some(origin => !origin.startsWith('https://'))) {
      throw new Error('Production self-service origins must use HTTPS');
    }
  }
}
