import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiFailure } from '../http.js';
import type {
  CreatePaymentInput, CreatePaymentResult, PaymentDetailsInput, PayssionOrderExpectation, PayssionProvider,
  PayssionTransaction, VerifiedPayssionNotification,
} from './payssion.js';

/**
 * Epusdt GMPay v2.0.0 adapter (shared gateway, see the merchant guide). Every value that can change between the
 * test and live gateway — base URL, PID, secret, callback URL, chain, token, fiat currency — comes from config.
 *
 * Trust model: only the HMAC-signed callback can move an order to "completed". The public status query is
 * unsigned, so a paid status there is reported as `paid_awaiting_callback` and never credits on its own.
 */
export type EpusdtConfig = {
  baseUrl: string;
  pid: string;
  secretKey: string;
  notifyUrl: string;
  /** Optional browser return page after paying. */
  redirectUrl?: string;
  network: string;
  token: string;
  /** Fiat currency sent to the gateway (lower case, e.g. "usd"). OwnLine wallets are USD cents. */
  currency: string;
  /** Extra hosts allowed for payment_url besides the base URL's host. */
  paymentHosts?: readonly string[];
  timeoutMs?: number;
};

/** Gateway snapshot saved with the order; callbacks are reconciled against it. */
export type EpusdtSnapshot = {
  tradeId: string;
  amount: string;
  actualAmount: string;
  receiveAddress: string;
  token: string;
  network: string;
  expiresAt: string | null;
  paymentUrl: string;
};

const MAX_NOTIFY_BYTES = 16 * 1024;
const PATH_CREATE = '/payments/gmpay/v1/order/create-transaction';

const invalidRequest = () => new ApiFailure(400, 'PAYMENT_REQUEST_INVALID', 'Payment request is invalid');
const invalidNotification = () => new ApiFailure(400, 'PAYMENT_NOTIFICATION_INVALID', 'Payment notification is invalid');
const signatureFailure = () => new ApiFailure(403, 'PAYMENT_SIGNATURE_INVALID', 'Payment notification signature is invalid');
const orderMismatch = () => new ApiFailure(409, 'PAYMENT_ORDER_MISMATCH', 'Payment details do not match the order');
const providerFailure = () => new ApiFailure(502, 'PAYMENT_PROVIDER_UNAVAILABLE', 'Payment provider is unavailable');
const providerResponseFailure = () => new ApiFailure(502, 'PAYMENT_PROVIDER_RESPONSE_INVALID', 'Payment provider response is invalid');
const providerRejected = (code?: string) => new ApiFailure(502, 'PAYMENT_PROVIDER_REJECTED',
  `Payment provider could not process the request${code ? ` (${code})` : ''}`);

/** Canonical decimal text: no exponent, no trailing zeros ("25.50" → "25.5", "5.00" → "5"). */
export function canonicalDecimal(text: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(text)) throw invalidNotification();
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

/** HMAC-SHA256 over ASCII-sorted key=value pairs, skipping `signature`, null and empty strings. */
export function signEpusdt(fields: Record<string, string | null | undefined>, secret: string): string {
  const text = Object.keys(fields).filter(key => key !== 'signature' && fields[key] !== null && fields[key] !== undefined && fields[key] !== '')
    .sort().map(key => `${key}=${fields[key]}`).join('&');
  return createHmac('sha256', secret).update(text, 'utf8').digest('hex');
}

function sameSignature(actual: unknown, expected: string) {
  if (typeof actual !== 'string' || !/^[0-9a-f]{64}$/.test(actual)) return false;
  return timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

function minorToDecimal(amountMinor: number): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw invalidRequest();
  const cents = BigInt(amountMinor);
  return canonicalDecimal(`${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`);
}
function decimalToMinor(text: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(canonicalDecimal(text));
  if (!match) return null;
  const minor = BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  return minor > 0n && minor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : null;
}

/**
 * Parse a JSON object keeping every scalar as its exact source text (numbers stay decimal strings), so the
 * signature is checked against what the gateway actually sent rather than a float round-trip.
 */
function parseFlatJson(source: string): Record<string, string | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source, function (this: unknown, _key, value, context?: { source?: string }) {
      if (typeof value === 'number') return { __number: context?.source ?? String(value) };
      return value;
    });
  } catch { throw invalidNotification(); }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw invalidNotification();
  const result: Record<string, string | null> = Object.create(null) as Record<string, string | null>;
  for (const [key, value] of Object.entries(parsed)) {
    if (value === null) result[key] = null;
    else if (typeof value === 'string') result[key] = value;
    else if (typeof value === 'boolean') result[key] = String(value);
    else if (typeof value === 'object' && value !== null && '__number' in value) result[key] = canonicalDecimal(String((value as { __number: string }).__number));
    else throw invalidNotification();
  }
  return result;
}

function httpsBase(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw invalidRequest(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw invalidRequest();
  return url.toString().replace(/\/+$/, '');
}

export class EpusdtProvider implements PayssionProvider {
  readonly pmId: string;
  private readonly base: string;
  private readonly hosts: ReadonlySet<string>;
  private readonly timeoutMs: number;
  private readonly fetcher: typeof fetch;

  constructor(private readonly config: EpusdtConfig, options: { fetcher?: typeof fetch } = {}) {
    for (const value of [config.pid, config.secretKey, config.network, config.token, config.currency]) {
      if (typeof value !== 'string' || !value.trim()) throw invalidRequest();
    }
    this.base = httpsBase(config.baseUrl);
    httpsBase(config.notifyUrl);
    this.hosts = new Set([new URL(this.base).hostname, ...(config.paymentHosts ?? [])].map(host => host.toLowerCase()));
    this.timeoutMs = config.timeoutMs ?? 12_000;
    this.fetcher = options.fetcher ?? fetch;
    this.pmId = `epusdt:${config.network}:${config.token}`.toLowerCase();
  }

  async create(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(input.orderId) || input.currency !== 'USD') throw invalidRequest();
    const fields: Record<string, string> = {
      pid: this.config.pid, order_id: input.orderId, currency: this.config.currency,
      amount: minorToDecimal(input.amountMinor), network: this.config.network, token: this.config.token,
      notify_url: this.config.notifyUrl,
      ...(this.config.redirectUrl ? { redirect_url: this.config.redirectUrl } : {}),
    };
    fields.signature = signEpusdt(fields, this.config.secretKey);
    let response: Response;
    try {
      response = await this.fetcher(`${this.base}${PATH_CREATE}`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields), redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch { throw providerFailure(); }
    let body: Record<string, unknown>;
    try { body = await response.json() as Record<string, unknown>; } catch { throw providerResponseFailure(); }
    const code = String(body?.status_code ?? '');
    // 10002 = order already exists: the outcome is unknown until reconciled, so do not mark it failed.
    if (code === '10002') throw providerFailure();
    if (!response.ok || code !== '200') {
      if (response.status >= 500) throw providerFailure();
      throw providerRejected(code || String(response.status));
    }
    const data = (body.data ?? {}) as Record<string, unknown>;
    const text = (value: unknown) => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
    const snapshot: EpusdtSnapshot = {
      tradeId: text(data.trade_id), amount: text(data.amount), actualAmount: text(data.actual_amount),
      receiveAddress: text(data.receive_address), token: text(data.token).toLowerCase(), network: this.config.network,
      expiresAt: typeof data.expiration_time === 'number' ? new Date(data.expiration_time * 1000).toISOString() : null,
      paymentUrl: text(data.payment_url),
    };
    if (!snapshot.tradeId || !snapshot.actualAmount || !snapshot.receiveAddress || !snapshot.paymentUrl) throw providerResponseFailure();
    if (text(data.order_id) !== input.orderId || snapshot.token !== this.config.token.toLowerCase()
      || decimalToMinor(snapshot.amount || '0') !== input.amountMinor) throw orderMismatch();
    let payment: URL;
    try { payment = new URL(snapshot.paymentUrl); } catch { throw providerResponseFailure(); }
    if (payment.protocol !== 'https:' || !this.hosts.has(payment.hostname.toLowerCase())) {
      throw new ApiFailure(502, 'PAYMENT_REDIRECT_REJECTED', 'Payment redirect URL is not allowed');
    }
    return { transactionId: snapshot.tradeId, redirectUrl: payment.toString(), snapshot };
  }

  /** Unsigned status lookup: pending / expired only. Paid waits for the signed callback. */
  async details(input: PaymentDetailsInput): Promise<PayssionTransaction> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(input.transactionId)) throw invalidRequest();
    let body: Record<string, unknown>;
    try {
      const response = await this.fetcher(`${this.base}/pay/check-status/${encodeURIComponent(input.transactionId)}`,
        { redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs) });
      if (!response.ok) throw providerFailure();
      body = await response.json() as Record<string, unknown>;
    } catch (error) { throw error instanceof ApiFailure ? error : providerFailure(); }
    const data = (typeof body.data === 'object' && body.data !== null ? body.data : body) as Record<string, unknown>;
    const status = Number(data.status);
    const state = status === 1 ? 'pending' : status === 2 ? 'paid_awaiting_callback' : status === 3 ? 'expired' : null;
    if (!state) throw providerResponseFailure();
    return { transactionId: input.transactionId, orderId: input.orderId, pmId: this.pmId,
      amountMinor: input.amountMinor ?? 0, currency: 'USD', state };
  }

  async verifyNotify(body: string | Uint8Array, order: PayssionOrderExpectation): Promise<VerifiedPayssionNotification> {
    const source = typeof body === 'string' ? body : (() => {
      if (body.byteLength > MAX_NOTIFY_BYTES) throw new ApiFailure(413, 'PAYMENT_NOTIFICATION_TOO_LARGE', 'Payment notification is too large');
      try { return new TextDecoder('utf-8', { fatal: true }).decode(body); } catch { throw invalidNotification(); }
    })();
    if (Buffer.byteLength(source, 'utf8') > MAX_NOTIFY_BYTES) throw new ApiFailure(413, 'PAYMENT_NOTIFICATION_TOO_LARGE', 'Payment notification is too large');
    const fields = parseFlatJson(source);
    if (fields.pid !== this.config.pid) throw signatureFailure();
    if (!sameSignature(fields.signature, signEpusdt(fields, this.config.secretKey))) throw signatureFailure();

    const snapshot = order.snapshot as EpusdtSnapshot | undefined;
    if (!snapshot) throw orderMismatch();
    const same = (a: string | null | undefined, b: string | null | undefined) => typeof a === 'string' && typeof b === 'string'
      && canonicalDecimal(a) === canonicalDecimal(b);
    const required = ['trade_id', 'order_id', 'amount', 'actual_amount', 'receive_address', 'token', 'status'];
    if (required.some(key => !fields[key])) throw invalidNotification();
    if (fields.trade_id !== order.transactionId || fields.trade_id !== snapshot.tradeId || fields.order_id !== order.orderId
      || decimalToMinor(fields.amount!) !== order.amountMinor || !same(fields.actual_amount, snapshot.actualAmount)
      || fields.receive_address !== snapshot.receiveAddress || fields.token!.toLowerCase() !== snapshot.token
      || (fields.network && fields.network.toLowerCase() !== snapshot.network.toLowerCase())
      || (fields.currency && fields.currency.toLowerCase() !== this.config.currency.toLowerCase())) throw orderMismatch();
    const state = fields.status === '2' ? 'completed' : fields.status === '3' ? 'expired' : fields.status === '1' ? 'pending' : `status_${fields.status}`;
    return {
      transaction: { transactionId: fields.trade_id!, orderId: fields.order_id!, pmId: this.pmId,
        amountMinor: order.amountMinor, currency: 'USD', state },
      notificationState: `${state}${fields.block_transaction_id ? `:${fields.block_transaction_id}` : ''}`,
    };
  }
}
