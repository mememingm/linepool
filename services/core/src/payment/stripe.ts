import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiFailure } from '../http.js';
import type {
  CreatePaymentInput, CreatePaymentResult, PaymentDetailsInput, PayssionOrderExpectation, PayssionProvider,
  PayssionTransaction, VerifiedPayssionNotification,
} from './payssion.js';

/**
 * Stripe card top-ups (hosted Checkout, mode=payment) over plain fetch: no SDK dependency.
 *
 * Trust model: the Checkout Session read with the secret key is authoritative, so a refresh may credit a paid
 * session; webhooks are accepted only with a valid `Stripe-Signature` (HMAC-SHA256 over `${t}.${rawBody}`).
 * The API version is pinned to the webhook endpoint's version so event and API payloads have the same shape.
 */
export const STRIPE_API_VERSION = '2026-11-18.endive';
export const STRIPE_PM_ID = 'stripe:checkout';
/** Stripe's smallest USD charge. */
export const STRIPE_MIN_AMOUNT_MINOR = 50;
const STRIPE_API_BASE = 'https://api.stripe.com';
const MAX_WEBHOOK_BYTES = 512 * 1024;
const DEFAULT_TOLERANCE_SECONDS = 300;
/** Checkout allows 30 min..24 h; one extra minute keeps request latency from tripping the 30 min floor. */
const SESSION_LIFETIME_SECONDS = 31 * 60;
const ORDER_NUMBER = /^(OL|DX)R[A-F0-9]{28}$/;
const SESSION_ID = /^cs_(live|test)_[A-Za-z0-9]{1,250}$/;
const PAYMENT_INTENT_ID = /^pi_[A-Za-z0-9]{1,250}$/;

export type CreateStripePaymentInput = CreatePaymentInput;

export type StripeConfig = {
  secretKey: string;
  webhookSecret: string;
  /** Absolute HTTPS origin of the official site (or loopback HTTP in non-production tests). */
  siteOrigin: string;
  allowHttpLoopback?: boolean;
  /** Path (on siteOrigin) the buyer returns to; `?recharge=<order id>` is appended. */
  returnPath?: string;
  productName?: string;
  /** Checkout line for the card surcharge; disclosed separately from the top-up. */
  surchargeName?: string;
  timeoutMs?: number;
};

/** Saved under the order's `gateway` meta. */
export type StripeSnapshot = {
  kind: 'stripe_checkout';
  sessionId: string;
  livemode: boolean;
  expiresAt: string | null;
  paymentIntentId?: string | null;
  stripeMethod?: 'card' | 'wechat_pay';
};

export type StripeCheckoutSession = {
  id: string;
  object: 'checkout.session';
  status: 'open' | 'complete' | 'expired' | null;
  payment_status: 'paid' | 'unpaid' | 'no_payment_required';
  amount_total: number | null;
  currency: string | null;
  client_reference_id: string | null;
  metadata: Record<string, string> | null;
  payment_intent: string | { id: string } | null;
  url: string | null;
  expires_at: number | null;
  mode: string | null;
  livemode: boolean;
};

export type StripeEvent = {
  id: string;
  type: string;
  livemode: boolean;
  created: number;
  data: { object: Record<string, unknown> };
};

const invalidRequest = () => new ApiFailure(400, 'PAYMENT_REQUEST_INVALID', 'Payment request is invalid');
const invalidNotification = () => new ApiFailure(400, 'PAYMENT_NOTIFICATION_INVALID', 'Payment notification is invalid');
const signatureFailure = () => new ApiFailure(400, 'PAYMENT_SIGNATURE_INVALID', 'Payment notification signature is invalid');
const providerFailure = () => new ApiFailure(502, 'PAYMENT_PROVIDER_UNAVAILABLE', 'Payment provider is unavailable');
const providerResponseFailure = () => new ApiFailure(502, 'PAYMENT_PROVIDER_RESPONSE_INVALID', 'Payment provider response is invalid');
const providerRejected = (code?: string) => new ApiFailure(502, 'PAYMENT_PROVIDER_REJECTED',
  `Payment provider could not process the request${code ? ` (${code})` : ''}`);
const orderMismatch = () => new ApiFailure(409, 'PAYMENT_ORDER_MISMATCH', 'Payment details do not match the order');

/**
 * Verifies a `Stripe-Signature` header against the exact raw body. Any `v1` entry may match (secret rotation);
 * the timestamp must be within `toleranceSeconds` of now. Returns the parsed event on success.
 */
export function verifyStripeSignature(rawBody: string | Uint8Array, header: string | undefined | null, secret: string,
  options: { toleranceSeconds?: number; now?: number } = {}): StripeEvent {
  if (!secret) throw signatureFailure();
  const bytes = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : Buffer.from(rawBody);
  if (bytes.byteLength > MAX_WEBHOOK_BYTES) throw new ApiFailure(413, 'PAYMENT_NOTIFICATION_TOO_LARGE', 'Payment notification is too large');
  if (typeof header !== 'string' || header.length > 4096) throw signatureFailure();
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const key = part.slice(0, index).trim(), value = part.slice(index + 1).trim();
    if (key === 't' && /^\d{1,12}$/.test(value)) timestamp = Number(value);
    else if (key === 'v1' && /^[0-9a-f]{64}$/.test(value)) signatures.push(value);
  }
  if (timestamp === null || signatures.length === 0) throw signatureFailure();
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  const now = Math.floor((options.now ?? Date.now()) / 1000);
  if (Math.abs(now - timestamp) > tolerance) throw signatureFailure();
  const expected = createHmac('sha256', secret).update(`${timestamp}.`, 'utf8').update(bytes).digest();
  const matched = signatures.some(signature => timingSafeEqual(Buffer.from(signature, 'hex'), expected));
  if (!matched) throw signatureFailure();
  let source: string;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw invalidNotification(); }
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch { throw invalidNotification(); }
  const event = parsed as Partial<StripeEvent> | null;
  if (!event || typeof event !== 'object' || typeof event.id !== 'string' || typeof event.type !== 'string'
    || typeof event.data !== 'object' || event.data === null || typeof event.data.object !== 'object' || event.data.object === null) {
    throw invalidNotification();
  }
  return event as StripeEvent;
}

/** Test helper and documentation of the scheme: `t=<unix>,v1=<hex hmac>`. */
export function signStripePayload(rawBody: string, secret: string, timestamp: number): string {
  return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')}`;
}

export function stripeSessionOrderNumber(session: Pick<StripeCheckoutSession, 'client_reference_id' | 'metadata'>): string | null {
  const reference = session.client_reference_id;
  const meta = session.metadata?.ownline_order_number;
  if (typeof reference !== 'string' || !ORDER_NUMBER.test(reference)) return null;
  if (meta !== undefined && meta !== reference) return null;
  return reference;
}

export function stripePaymentIntentId(value: unknown): string | null {
  const id = typeof value === 'string' ? value : typeof value === 'object' && value !== null ? (value as { id?: unknown }).id : null;
  return typeof id === 'string' && PAYMENT_INTENT_ID.test(id) ? id : null;
}

/** Checkout Session → the shared transaction states used by OwnlineRecharge.applyObservation. */
export function stripeSessionState(session: Pick<StripeCheckoutSession, 'status' | 'payment_status'>): string {
  if (session.status === 'complete') {
    if (session.payment_status === 'paid') return 'completed';
    // Delayed-notification methods: the buyer finished Checkout but the money has not settled yet.
    if (session.payment_status === 'unpaid') return 'paid_awaiting_callback';
    return 'requires_review';
  }
  if (session.status === 'expired') return 'expired';
  if (session.status === 'open') return 'pending';
  return 'requires_review';
}

export function stripeSessionTransaction(session: StripeCheckoutSession, orderId: string): PayssionTransaction {
  return {
    transactionId: session.id, orderId, pmId: STRIPE_PM_ID,
    amountMinor: typeof session.amount_total === 'number' ? session.amount_total : -1,
    currency: (session.currency ?? '').toUpperCase(), state: stripeSessionState(session),
  };
}

function formBody(fields: Record<string, string | number | undefined>): URLSearchParams {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) body.append(key, String(value));
  return body;
}

function allowedSiteOrigin(raw: string, allowHttpLoopback: boolean): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw invalidRequest(); }
  const isHttps = url.protocol === 'https:';
  const isLoopbackHttp = allowHttpLoopback && url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if ((!isHttps && !isLoopbackHttp) || url.username || url.password) throw invalidRequest();
  return url.origin;
}

export class StripeProvider implements PayssionProvider {
  readonly pmId = STRIPE_PM_ID;
  private readonly origin: string;
  private readonly timeoutMs: number;
  private readonly fetcher: typeof fetch;

  constructor(private readonly config: StripeConfig, options: { fetcher?: typeof fetch } = {}) {
    if (!/^(sk|rk)_(live|test)_[A-Za-z0-9]+$/.test(config.secretKey) || !/^whsec_[A-Za-z0-9+/=_-]+$/.test(config.webhookSecret)) {
      throw invalidRequest();
    }
    this.origin = allowedSiteOrigin(config.siteOrigin, Boolean(config.allowHttpLoopback));
    this.timeoutMs = config.timeoutMs ?? 15_000;
    // Resolved per call so a test can stub globalThis.fetch after the provider is built.
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
  }

  get livemode() { return this.config.secretKey.includes('_live_'); }

  private async call(method: 'GET' | 'POST', path: string, body?: URLSearchParams, idempotencyKey?: string): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetcher(`${STRIPE_API_BASE}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.config.secretKey}`,
          'stripe-version': STRIPE_API_VERSION,
          ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        },
        body, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch { throw providerFailure(); }
    let json: Record<string, unknown>;
    try { json = await response.json() as Record<string, unknown>; } catch { throw providerResponseFailure(); }
    if (!response.ok) {
      // 5xx, 429 and idempotency races leave the outcome unknown; 4xx card/param errors are definitive rejections.
      if (response.status >= 500 || response.status === 429 || response.status === 409) throw providerFailure();
      const error = (json.error ?? {}) as { code?: unknown; type?: unknown };
      const code = typeof error.code === 'string' ? error.code : typeof error.type === 'string' ? error.type : String(response.status);
      throw providerRejected(code.replace(/[^a-z0-9_]/gi, '').slice(0, 60));
    }
    return json;
  }

  private session(json: Record<string, unknown>): StripeCheckoutSession {
    if (json.object !== 'checkout.session' || typeof json.id !== 'string' || !SESSION_ID.test(json.id)
      || typeof json.livemode !== 'boolean' || json.livemode !== this.livemode) throw providerResponseFailure();
    return json as unknown as StripeCheckoutSession;
  }

  returnUrl(localOrderId: string, path?: string) {
    const url = new URL(path ?? this.config.returnPath ?? '/app/points', this.origin);
    // A per-order path may come from an order purpose, never from the buyer; still keep it on the official origin.
    if (url.origin !== this.origin) throw invalidRequest();
    url.searchParams.set('recharge', localOrderId);
    url.hash = 'recharge';
    return url.toString();
  }

  async create(input: CreateStripePaymentInput): Promise<CreatePaymentResult> {
    if (!ORDER_NUMBER.test(input.orderId) || input.currency !== 'USD' || !Number.isSafeInteger(input.amountMinor)
      || input.amountMinor < STRIPE_MIN_AMOUNT_MINOR || !input.localOrderId || !/^[0-9a-f-]{36}$/i.test(input.localOrderId)) {
      throw invalidRequest();
    }
    const surcharge = input.surchargeMinor ?? 0;
    if (!Number.isSafeInteger(surcharge) || surcharge < 0 || surcharge >= input.amountMinor) throw invalidRequest();
    const returnUrl = this.returnUrl(input.localOrderId, input.returnPath);
    const email = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(input.payerEmail) ? input.payerEmail : undefined;
    const stripeMethod = input.stripePaymentMethod ?? 'card';
    const isWechat = stripeMethod === 'wechat_pay';
    const surchargeName = input.surchargeName ?? (isWechat
      ? '微信支付通道费 / WeChat Pay processing fee'
      : this.config.surchargeName ?? '银行卡通道费 / Card processing fee');
    const surchargeDescription = input.surchargeDescription ?? (isWechat
      ? 'Covers the WeChat Pay and Stripe processing fee / 覆盖微信支付与 Stripe 手续费'
      : 'Covers the card network and Stripe processing fee / 覆盖银行卡网络与 Stripe 手续费');
    const fields = formBody({
      mode: 'payment',
      client_reference_id: input.orderId,
      success_url: returnUrl,
      cancel_url: returnUrl,
      expires_at: Math.floor(Date.now() / 1000) + SESSION_LIFETIME_SECONDS,
      // API 2026-11-18 rejects payment_method_types on Checkout Sessions; lock each session to its chosen method via allowed_payment_method_types.
      'allowed_payment_method_types[0]': stripeMethod,
      ...(isWechat ? { 'payment_method_options[wechat_pay][client]': 'web' } : {}),
      locale: 'auto',
      submit_type: 'pay',
      customer_email: email,
      'line_items[0][quantity]': 1,
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': input.amountMinor - surcharge,
      'line_items[0][price_data][product_data][name]': input.productName ?? this.config.productName ?? 'OwnLine one-time service order',
      ...(input.productDescription ? { 'line_items[0][price_data][product_data][description]': input.productDescription } : {}),
      // Processing surcharge on its own line, so the buyer sees what it is before paying.
      ...(surcharge > 0 ? {
        'line_items[1][quantity]': 1,
        'line_items[1][price_data][currency]': 'usd',
        'line_items[1][price_data][unit_amount]': surcharge,
        'line_items[1][price_data][product_data][name]': surchargeName,
        'line_items[1][price_data][product_data][description]': surchargeDescription,
      } : {}),
      'metadata[ownline_order_number]': input.orderId,
      'metadata[ownline_order_id]': input.localOrderId,
      'metadata[ownline_stripe_method]': stripeMethod,
      ...(surcharge > 0 ? { 'metadata[ownline_credit_minor]': input.amountMinor - surcharge, 'metadata[ownline_fee_minor]': surcharge } : {}),
      'payment_intent_data[description]': input.paymentDescription ?? `OwnLine order ${input.orderId}`,
      'payment_intent_data[metadata][ownline_order_number]': input.orderId,
      'payment_intent_data[metadata][ownline_order_id]': input.localOrderId,
      'payment_intent_data[metadata][ownline_stripe_method]': stripeMethod,
    });
    // One session per order even if this request is retried.
    const session = this.session(await this.call('POST', '/v1/checkout/sessions', fields, `ownline-recharge-${input.orderId}`));
    if (stripeSessionOrderNumber(session) !== input.orderId || session.amount_total !== input.amountMinor
      || (session.currency ?? '').toLowerCase() !== 'usd') throw orderMismatch();
    let url: URL;
    try { url = new URL(session.url ?? ''); } catch { throw providerResponseFailure(); }
    if (url.protocol !== 'https:' || url.hostname !== 'checkout.stripe.com') {
      throw new ApiFailure(502, 'PAYMENT_REDIRECT_REJECTED', 'Payment redirect URL is not allowed');
    }
    const snapshot: StripeSnapshot = {
      kind: 'stripe_checkout', sessionId: session.id, livemode: session.livemode,
      expiresAt: typeof session.expires_at === 'number' ? new Date(session.expires_at * 1000).toISOString() : null,
      paymentIntentId: stripePaymentIntentId(session.payment_intent),
      stripeMethod,
    };
    return { transactionId: session.id, redirectUrl: url.toString(), snapshot };
  }

  async retrieveSession(sessionId: string): Promise<StripeCheckoutSession> {
    if (!SESSION_ID.test(sessionId)) throw invalidRequest();
    return this.session(await this.call('GET', `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`));
  }

  /** Authenticated read: authoritative, so a paid session reports `completed` and may be credited. */
  async details(input: PaymentDetailsInput): Promise<PayssionTransaction> {
    const session = await this.retrieveSession(input.transactionId);
    const orderNumber = stripeSessionOrderNumber(session);
    if (orderNumber !== input.orderId) throw orderMismatch();
    return stripeSessionTransaction(session, orderNumber);
  }

  /** Stops an open session from being paid (buyer cancelled). Errors mean it is already complete or expired. */
  async expire(sessionId: string): Promise<void> {
    if (!SESSION_ID.test(sessionId)) throw invalidRequest();
    await this.call('POST', `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`, new URLSearchParams());
  }

  /** Session that created a PaymentIntent (refund/dispute events only carry the PaymentIntent). */
  async sessionForPaymentIntent(paymentIntentId: string): Promise<StripeCheckoutSession | null> {
    if (!PAYMENT_INTENT_ID.test(paymentIntentId)) throw invalidRequest();
    const json = await this.call('GET', `/v1/checkout/sessions?limit=1&payment_intent=${encodeURIComponent(paymentIntentId)}`);
    const data = Array.isArray(json.data) ? json.data : [];
    return data.length ? this.session(data[0] as Record<string, unknown>) : null;
  }

  verifyWebhook(rawBody: string | Uint8Array, signatureHeader: string | undefined | null): StripeEvent {
    const event = verifyStripeSignature(rawBody, signatureHeader, this.config.webhookSecret);
    if (typeof event.livemode !== 'boolean' || event.livemode !== this.livemode) throw invalidNotification();
    return event;
  }

  /** Stripe webhooks are account-wide events, not per-order callbacks; OwnlineRecharge.stripeWebhook handles them. */
  async verifyNotify(_body: string | Uint8Array, _order: PayssionOrderExpectation): Promise<VerifiedPayssionNotification> {
    throw invalidNotification();
  }
}
