import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ApiFailure } from '../http.js';

const MAX_NOTIFY_BYTES = 16 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const MOCK_API_KEY = 'ownline-local-mock';
const MOCK_SECRET_KEY = 'ownline-local-mock-secret';

export type CreatePaymentInput = {
  orderId: string;
  amountMinor: number;
  currency: string;
  description: string;
  payerEmail: string;
  /** Local recharge order UUID, for gateways that return the buyer to an order page (Stripe). */
  localOrderId?: string;
  /**
   * Part of `amountMinor` that is a processing surcharge (Stripe only): shown as its own Checkout line so the
   * buyer sees it before paying. `amountMinor` stays the total to charge.
   */
  surchargeMinor?: number;
  /** Which Stripe Checkout payment method to lock this session to (`card` default, or `wechat_pay`). */
  stripePaymentMethod?: 'card' | 'wechat_pay';
  /** Optional override for the surcharge line item label and description (Stripe only). */
  surchargeName?: string;
  surchargeDescription?: string;
  /** Customer-facing Checkout line name (Stripe only); overrides the provider default for this order. */
  productName?: string;
  /** Optional line description shown under `productName` (Stripe only). */
  productDescription?: string;
  /** PaymentIntent description (Stripe only); overrides the default `OwnLine order <order>`. */
  paymentDescription?: string;
  /** Site path the buyer returns to (Stripe only), e.g. `/otp`; the order id is appended by the provider. */
  returnPath?: string;
};

/** `snapshot` carries provider-specific order facts (e.g. Epusdt actual amount/address) persisted for reconciliation. */
export type CreatePaymentResult = { transactionId: string; redirectUrl: string; snapshot?: unknown };
export type PaymentDetailsInput = { transactionId: string; orderId: string; amountMinor?: number };
export type PayssionTransaction = {
  transactionId: string;
  orderId: string;
  pmId: string;
  amountMinor: number;
  currency: string;
  state: string;
};
export type PayssionOrderExpectation = PaymentDetailsInput & {
  amountMinor: number;
  currency: string;
  /** Provider snapshot saved at create time (Epusdt). */
  snapshot?: unknown;
};
export type VerifiedPayssionNotification = {
  /** Current provider state fetched with payment/details; use this state for payment decisions. */
  transaction: PayssionTransaction;
  /** Signed state from the callback, retained for audit only. */
  notificationState: string;
};

export interface PayssionProvider {
  create(input: CreatePaymentInput): Promise<CreatePaymentResult>;
  details(input: PaymentDetailsInput): Promise<PayssionTransaction>;
  verifyNotify(body: string | Uint8Array, order: PayssionOrderExpectation): Promise<VerifiedPayssionNotification>;
}

export type MockPayssionConfig = { mode: 'mock' };
export type RealPayssionConfig = {
  mode: 'real';
  apiKey: string;
  secretKey: string;
  baseUrl: string;
  pmId: string;
  redirectHosts: readonly string[];
  returnUrl: string;
  timeoutMs?: number;
};
export type PayssionProviderConfig = MockPayssionConfig | RealPayssionConfig;
export type PayssionProviderOptions = { fetcher?: typeof fetch };

export type MockPayssionState =
  | 'pending'
  | 'completed'
  | 'failed'
  | 'awaiting_confirm'
  | 'paid_partial'
  | 'paid_more'
  | 'refunded'
  | 'chargeback';
export type MockNotificationOptions = {
  amountMinor?: number;
  state?: MockPayssionState;
  format?: 'json' | 'form';
};
export type MockPayssionRestoreInput = {
  orderId: string;
  transactionId?: string;
  amountMinor: number;
  state: MockPayssionState;
};

const decimalAmount = z.string().regex(/^\d+\.\d{2}$/);
const resultCode = z.union([z.literal(200), z.literal('200')]);
const createResponse = z.object({
  result_code: resultCode,
  redirect_url: z.string().min(1),
  transaction: z.object({
    transaction_id: z.string().min(1),
  }).passthrough(),
}).passthrough();
const detailsResponse = z.object({
  result_code: resultCode,
  transaction: z.object({
    transaction_id: z.string().min(1),
    order_id: z.string().min(1),
    pm_id: z.string().min(1),
    amount: decimalAmount,
    currency: z.string().min(1),
    state: z.string().min(1),
  }).passthrough(),
}).passthrough();

function invalidRequest(): ApiFailure {
  return new ApiFailure(400, 'PAYMENT_REQUEST_INVALID', 'Payment request is invalid');
}
function invalidNotification(): ApiFailure {
  return new ApiFailure(400, 'PAYMENT_NOTIFICATION_INVALID', 'Payment notification is invalid');
}
function signatureFailure(): ApiFailure {
  return new ApiFailure(403, 'PAYMENT_SIGNATURE_INVALID', 'Payment notification signature is invalid');
}
function orderMismatch(): ApiFailure {
  return new ApiFailure(409, 'PAYMENT_ORDER_MISMATCH', 'Payment details do not match the order');
}
function providerFailure(): ApiFailure {
  return new ApiFailure(502, 'PAYMENT_PROVIDER_UNAVAILABLE', 'Payment provider is unavailable');
}
function providerResponseFailure(): ApiFailure {
  return new ApiFailure(502, 'PAYMENT_PROVIDER_RESPONSE_INVALID', 'Payment provider response is invalid');
}
function providerRejected(): ApiFailure {
  return new ApiFailure(502, 'PAYMENT_PROVIDER_REJECTED', 'Payment provider could not process the request');
}
function assertProviderSuccess(data: unknown): void {
  if (typeof data !== 'object' || data === null || !('result_code' in data)
    || (typeof data.result_code !== 'number' && typeof data.result_code !== 'string')) {
    throw providerResponseFailure();
  }
  if (data.result_code !== 200 && data.result_code !== '200') throw providerRejected();
}

function requireText(value: string, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('|')) throw invalidRequest();
  return value;
}
function validateAmountMinor(amountMinor: number): void {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw invalidRequest();
}
function formatAmount(amountMinor: number): string {
  validateAmountMinor(amountMinor);
  const cents = BigInt(amountMinor);
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}
function parseAmount(amount: string): number {
  const match = decimalAmount.safeParse(amount);
  if (!match.success) throw providerResponseFailure();
  const [dollars = '', cents = ''] = amount.split('.');
  const minor = BigInt(dollars) * 100n + BigInt(cents);
  if (minor <= 0n || minor > BigInt(Number.MAX_SAFE_INTEGER)) throw providerResponseFailure();
  return Number(minor);
}
function md5(parts: readonly string[]): string {
  return createHash('md5').update(parts.join('|'), 'utf8').digest('hex');
}
function matchesSignature(actual: string, expected: string): boolean {
  if (!/^[\da-fA-F]{32}$/.test(actual)) return false;
  const actualBytes = Buffer.from(actual, 'hex');
  const expectedBytes = Buffer.from(expected, 'hex');
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}
function verifyNotifySignature(fields: NotifyFields, apiKey: string, secretKey: string): void {
  const expected = md5([apiKey, fields.pm_id, fields.amount, fields.currency, fields.order_id, fields.state, secretKey]);
  if (!matchesSignature(fields.notify_sig, expected)) throw signatureFailure();
}

type NotifyFields = {
  pm_id: string;
  amount: string;
  currency: string;
  order_id: string;
  state: string;
  notify_sig: string;
};

function readQuotedJsonString(source: string, start: number): { value: string; next: number } {
  if (source[start] !== '"') throw invalidNotification();
  let end = start + 1;
  while (end < source.length) {
    const char = source[end];
    if (char === '\\') {
      end += 2;
      continue;
    }
    if (char === '"') {
      try {
        const value: unknown = JSON.parse(source.slice(start, end + 1));
        if (typeof value !== 'string') throw invalidNotification();
        return { value, next: end + 1 };
      } catch {
        throw invalidNotification();
      }
    }
    end += 1;
  }
  throw invalidNotification();
}
function skipWhitespace(source: string, start: number): number {
  let index = start;
  while (index < source.length && /\s/.test(source[index] ?? '')) index += 1;
  return index;
}
function parseJsonStringRecord(source: string): Record<string, string> {
  const values: Record<string, string> = Object.create(null) as Record<string, string>;
  let index = skipWhitespace(source, 0);
  if (source[index] !== '{') throw invalidNotification();
  index = skipWhitespace(source, index + 1);
  if (source[index] === '}') {
    index = skipWhitespace(source, index + 1);
    if (index !== source.length) throw invalidNotification();
    return values;
  }
  while (index < source.length) {
    const key = readQuotedJsonString(source, index);
    if (Object.hasOwn(values, key.value)) throw invalidNotification();
    index = skipWhitespace(source, key.next);
    if (source[index] !== ':') throw invalidNotification();
    const valueStart = skipWhitespace(source, index + 1);
    const value = readQuotedJsonString(source, valueStart);
    values[key.value] = value.value;
    index = skipWhitespace(source, value.next);
    if (source[index] === '}') {
      index = skipWhitespace(source, index + 1);
      if (index !== source.length) throw invalidNotification();
      return values;
    }
    if (source[index] !== ',') throw invalidNotification();
    index = skipWhitespace(source, index + 1);
  }
  throw invalidNotification();
}
function decodeFormComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    throw invalidNotification();
  }
}
function parseFormStringRecord(source: string): Record<string, string> {
  const values: Record<string, string> = Object.create(null) as Record<string, string>;
  if (!source) return values;
  for (const pair of source.split('&')) {
    const separator = pair.indexOf('=');
    const key = decodeFormComponent(separator < 0 ? pair : pair.slice(0, separator));
    const value = decodeFormComponent(separator < 0 ? '' : pair.slice(separator + 1));
    if (Object.hasOwn(values, key)) throw invalidNotification();
    values[key] = value;
  }
  return values;
}
function parseNotifyBody(body: string | Uint8Array): NotifyFields {
  let source: string;
  if (typeof body === 'string') {
    if (Buffer.byteLength(body, 'utf8') > MAX_NOTIFY_BYTES) throw new ApiFailure(413, 'PAYMENT_NOTIFICATION_TOO_LARGE', 'Payment notification is too large');
    source = body;
  } else {
    if (body.byteLength > MAX_NOTIFY_BYTES) throw new ApiFailure(413, 'PAYMENT_NOTIFICATION_TOO_LARGE', 'Payment notification is too large');
    try {
      source = new TextDecoder('utf-8', { fatal: true }).decode(body);
    } catch {
      throw invalidNotification();
    }
  }
  const trimmed = source.trimStart();
  const values = trimmed.startsWith('{') ? parseJsonStringRecord(source) : parseFormStringRecord(source);
  const fields: NotifyFields = {
    pm_id: values.pm_id ?? '',
    amount: values.amount ?? '',
    currency: values.currency ?? '',
    order_id: values.order_id ?? '',
    state: values.state ?? '',
    notify_sig: values.notify_sig ?? '',
  };
  if (Object.values(fields).some(value => value.length === 0) || fields.state.includes('|')) throw invalidNotification();
  if (!decimalAmount.safeParse(fields.amount).success) throw invalidNotification();
  return fields;
}
function assertExpectation(order: PayssionOrderExpectation): void {
  requireText(order.orderId, 'orderId');
  requireText(order.transactionId, 'transactionId');
  validateAmountMinor(order.amountMinor);
  if (order.currency !== 'USD') throw invalidRequest();
}
async function verifyNotification(
  body: string | Uint8Array,
  order: PayssionOrderExpectation,
  apiKey: string,
  secretKey: string,
  pmId: string,
  loadDetails: (input: PaymentDetailsInput) => Promise<PayssionTransaction>,
): Promise<VerifiedPayssionNotification> {
  assertExpectation(order);
  const fields = parseNotifyBody(body);
  verifyNotifySignature(fields, apiKey, secretKey);
  if (fields.pm_id !== pmId || fields.order_id !== order.orderId || fields.currency !== order.currency
    || parseAmount(fields.amount) !== order.amountMinor) throw orderMismatch();
  const transaction = await loadDetails({ transactionId: order.transactionId, orderId: order.orderId });
  if (transaction.transactionId !== order.transactionId || transaction.orderId !== order.orderId
    || transaction.pmId !== pmId || transaction.currency !== order.currency || transaction.amountMinor !== order.amountMinor) {
    throw orderMismatch();
  }
  return { transaction, notificationState: fields.state };
}

function parseRedirectUrl(raw: string, redirectHosts: ReadonlySet<string>): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiFailure(502, 'PAYMENT_REDIRECT_REJECTED', 'Payment redirect URL is not allowed');
  }
  const authority = raw.match(/^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i)?.[1];
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const hasPortOrMalformedAuthority = !authority || authority.includes('@') || authority.includes('\\') || /\s/.test(authority)
    || (authority.startsWith('[') ? authority.indexOf(']') < 0 || authority.slice(authority.indexOf(']') + 1) !== '' : authority.includes(':'));
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || !host
    || hasPortOrMalformedAuthority || !redirectHosts.has(host)) {
    throw new ApiFailure(502, 'PAYMENT_REDIRECT_REJECTED', 'Payment redirect URL is not allowed');
  }
  url.protocol = 'https:';
  return url.toString();
}
function normalizedRedirectHosts(hosts: readonly string[]): ReadonlySet<string> {
  if (hosts.length === 0) throw invalidRequest();
  const result = new Set<string>();
  for (const host of hosts) {
    if (typeof host !== 'string' || host.length === 0 || /[\s/@?#]/.test(host)) throw invalidRequest();
    let parsed: URL;
    try {
      parsed = new URL(`https://${host}`);
    } catch {
      throw invalidRequest();
    }
    if (parsed.username || parsed.password || parsed.port || parsed.pathname !== '/' || parsed.search || parsed.hash
      || (!host.startsWith('[') && host.includes(':'))) throw invalidRequest();
    result.add(parsed.hostname.toLowerCase().replace(/\.$/, ''));
  }
  return result;
}
function baseEndpoint(baseUrl: string, path: 'payments' | 'payment/details'): string {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw invalidRequest();
  }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw invalidRequest();
  return `${base.toString().replace(/\/+$/, '')}/${path}`;
}
function validateReturnUrl(returnUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(returnUrl);
  } catch {
    throw invalidRequest();
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw invalidRequest();
  return parsed.toString();
}
function mockTransactionId(orderId: string): string {
  return `mock_${createHash('sha256').update(orderId, 'utf8').digest('hex').slice(0, 32)}`;
}

export class MockPayssionProvider implements PayssionProvider {
  private readonly orders = new Map<string, PayssionTransaction>();

  async create(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    validateCreateInput(input);
    const existing = this.orders.get(input.orderId);
    if (existing) {
      if (existing.amountMinor !== input.amountMinor || existing.currency !== input.currency) throw orderMismatch();
      return { transactionId: existing.transactionId, redirectUrl: this.mockRedirect(input.orderId) };
    }
    const transaction = this.restore({ orderId: input.orderId, amountMinor: input.amountMinor, state: 'pending' });
    return { transactionId: transaction.transactionId, redirectUrl: this.mockRedirect(input.orderId) };
  }

  async details(input: PaymentDetailsInput): Promise<PayssionTransaction> {
    const transaction = this.orders.get(input.orderId);
    if (!transaction || transaction.transactionId !== input.transactionId) throw orderMismatch();
    return { ...transaction };
  }

  verifyNotify(body: string | Uint8Array, order: PayssionOrderExpectation): Promise<VerifiedPayssionNotification> {
    return verifyNotification(body, order, MOCK_API_KEY, MOCK_SECRET_KEY, 'mock', input => this.details(input));
  }
  /** Restore the persisted mock state after a process restart. */
  restore(input: MockPayssionRestoreInput): PayssionTransaction {
    requireText(input.orderId, 'orderId');
    validateAmountMinor(input.amountMinor);
    const transactionId = mockTransactionId(input.orderId);
    if (input.transactionId !== undefined && input.transactionId !== transactionId) throw orderMismatch();
    const existing = this.orders.get(input.orderId);
    if (existing && (existing.amountMinor !== input.amountMinor || existing.transactionId !== transactionId)) throw orderMismatch();
    const transaction: PayssionTransaction = {
      transactionId,
      orderId: input.orderId,
      pmId: 'mock',
      amountMinor: input.amountMinor,
      currency: 'USD',
      state: input.state,
    };
    this.orders.set(input.orderId, transaction);
    return { ...transaction };
  }

  /** Advance the local provider's current state; local mock routes should call this explicitly. */
  setState(orderId: string, state: MockPayssionState): PayssionTransaction {
    const transaction = this.orders.get(orderId);
    if (!transaction) throw new ApiFailure(404, 'PAYMENT_ORDER_NOT_FOUND', 'Payment order not found');
    transaction.state = state;
    return { ...transaction };
  }

  /** Generate a signed callback body. Reuse the returned body to simulate duplicate delivery. */
  createNotifyBody(orderId: string, options: MockNotificationOptions = {}): string {
    const transaction = this.orders.get(orderId);
    if (!transaction) throw new ApiFailure(404, 'PAYMENT_ORDER_NOT_FOUND', 'Payment order not found');
    const fields = {
      pm_id: 'mock',
      amount: formatAmount(options.amountMinor ?? transaction.amountMinor),
      currency: transaction.currency,
      order_id: transaction.orderId,
      state: options.state ?? transaction.state,
    };
    const notify_sig = md5([MOCK_API_KEY, fields.pm_id, fields.amount, fields.currency, fields.order_id, fields.state, MOCK_SECRET_KEY]);
    const body = { ...fields, notify_sig };
    return options.format === 'form'
      ? new URLSearchParams(body).toString()
      : JSON.stringify(body);
  }

  private mockRedirect(orderId: string): string {
    return `/account/recharge/mock-payment?order_id=${encodeURIComponent(orderId)}`;
  }
}

export class RealPayssionProvider implements PayssionProvider {
  private readonly hosts: ReadonlySet<string>;
  private readonly endpointRoot: string;
  private readonly returnUrl: string;
  private readonly timeoutMs: number;
  private readonly fetcher: typeof fetch;

  constructor(private readonly config: RealPayssionConfig, options: PayssionProviderOptions = {}) {
    requireText(config.apiKey, 'apiKey');
    requireText(config.secretKey, 'secretKey');
    requireText(config.pmId, 'pmId');
    this.endpointRoot = baseEndpoint(config.baseUrl, 'payments').replace(/\/payments$/, '');
    this.hosts = normalizedRedirectHosts(config.redirectHosts);
    this.returnUrl = validateReturnUrl(config.returnUrl);
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 60_000) throw invalidRequest();
    this.fetcher = options.fetcher ?? fetch;
  }

  async create(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    validateCreateInput(input);
    const amount = formatAmount(input.amountMinor);
    const signature = md5([this.config.apiKey, this.config.pmId, amount, input.currency, input.orderId, this.config.secretKey]);
    const data = await this.post('payments', {
      api_key: this.config.apiKey,
      pm_id: this.config.pmId,
      amount,
      currency: input.currency,
      order_id: input.orderId,
      description: input.description,
      payer_email: input.payerEmail,
      return_url: this.returnUrl,
      api_sig: signature,
    });
    assertProviderSuccess(data);
    const parsed = createResponse.safeParse(data);
    if (!parsed.success) throw providerResponseFailure();
    return {
      transactionId: parsed.data.transaction.transaction_id,
      redirectUrl: parseRedirectUrl(parsed.data.redirect_url, this.hosts),
    };
  }

  async details(input: PaymentDetailsInput): Promise<PayssionTransaction> {
    requireText(input.transactionId, 'transactionId');
    requireText(input.orderId, 'orderId');
    const signature = md5([this.config.apiKey, input.transactionId, input.orderId, this.config.secretKey]);
    const data = await this.post('payment/details', {
      api_key: this.config.apiKey,
      transaction_id: input.transactionId,
      order_id: input.orderId,
      api_sig: signature,
    });
    assertProviderSuccess(data);
    const parsed = detailsResponse.safeParse(data);
    if (!parsed.success) throw providerResponseFailure();
    const transaction = parsed.data.transaction;
    const result: PayssionTransaction = {
      transactionId: transaction.transaction_id,
      orderId: transaction.order_id,
      pmId: transaction.pm_id,
      amountMinor: parseAmount(transaction.amount),
      currency: transaction.currency,
      state: transaction.state,
    };
    if (result.transactionId !== input.transactionId || result.orderId !== input.orderId
      || result.pmId !== this.config.pmId || result.currency !== 'USD') throw orderMismatch();
    return result;
  }

  verifyNotify(body: string | Uint8Array, order: PayssionOrderExpectation): Promise<VerifiedPayssionNotification> {
    return verifyNotification(body, order, this.config.apiKey, this.config.secretKey, this.config.pmId, input => this.details(input));
  }

  private async post(path: 'payments' | 'payment/details', fields: Record<string, string>): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.endpointRoot}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields),
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw providerFailure();
    }
    if (!response.ok) throw providerFailure();
    try {
      return await response.json() as unknown;
    } catch {
      throw providerResponseFailure();
    }
  }
}

export function createPayssionProvider(config?: MockPayssionConfig, options?: PayssionProviderOptions): MockPayssionProvider;
export function createPayssionProvider(config: RealPayssionConfig, options?: PayssionProviderOptions): RealPayssionProvider;
export function createPayssionProvider(config: PayssionProviderConfig, options?: PayssionProviderOptions): PayssionProvider;
export function createPayssionProvider(config?: PayssionProviderConfig, options?: PayssionProviderOptions): PayssionProvider;
export function createPayssionProvider(config: PayssionProviderConfig = { mode: 'mock' }, options: PayssionProviderOptions = {}): PayssionProvider {
  return config.mode === 'mock' ? new MockPayssionProvider() : new RealPayssionProvider(config, options);
}

function validateCreateInput(input: CreatePaymentInput): void {
  requireText(input.orderId, 'orderId');
  if (typeof input.description !== 'string' || input.description.length === 0
    || typeof input.payerEmail !== 'string' || input.payerEmail.length === 0) throw invalidRequest();
  validateAmountMinor(input.amountMinor);
  if (input.currency !== 'USD') throw invalidRequest();
}
