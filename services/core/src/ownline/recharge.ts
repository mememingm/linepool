import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { calculateRechargePoints, rechargeRulesSchema, type PaginatedResponse, type PaginationQuery, type RechargeRules } from '@westripa/contracts';
import type {
  OwnlineAdminRechargeQuery,
  OwnlineAdminRechargeRecord,
  OwnlineCardFee,
  OwnlineCardFeeRate,
  OwnlineRechargeCreateInput,
  OwnlineRechargeOrder,
  OwnlineRechargeOverview,
  OwnlineRechargeQuery,
  OwnlineRechargeRecord,
  OwnlineStripeMethod,
} from '@westripa/contracts/ownline';
import { ownlineCardCharge } from '@westripa/contracts/ownline';
import { MockPayssionProvider, type MockPayssionState, type PayssionProvider, type PayssionTransaction, type VerifiedPayssionNotification } from '../payment/payssion.js';
import { EpusdtProvider } from '../payment/epusdt.js';
import {
  STRIPE_MIN_AMOUNT_MINOR, StripeProvider, stripePaymentIntentId, stripeSessionOrderNumber, stripeSessionTransaction,
  type StripeCheckoutSession,
} from '../payment/stripe.js';
import { Recharge } from '../recharge.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { isLeaseFamily, LEASE_FAMILY_DEFAULTS } from '../lease-family.js';
import { ApiFailure } from '../http.js';
import { OwnlineAnalytics } from './analytics.js';
import { grantFirstTopup } from './campaigns.js';
import { suspendBossTeam } from '../duplex/team.js';
import { lockPointAccount, type WalletClient } from '../points-wallet.js';
import type { UserShopScope } from '../shop-scope.js';
import { normalizeHost, OwnlineScopes, type OwnlineScope } from './scope.js';
import { OwnlineShopPayments } from './shop-payments.js';

const pagination = (input: PaginationQuery, totalItems: number) => ({
  page: input.page, pageSize: input.pageSize, totalItems, totalPages: Math.ceil(totalItems / input.pageSize),
});

// Keep the existing OwnLine provider DI token stable for family wiring.
export const OWNLINE_PAYSSION_PROVIDER = Symbol('OWNLINE_PAYSSION_PROVIDER');
/** Stripe card channel beside the main (USDT) gateway; `provider` is null when STRIPE_* keys are not configured. */
export const OWNLINE_STRIPE_PROVIDER = Symbol('OWNLINE_STRIPE_PROVIDER');
export type OwnlineStripeGateway = { provider: StripeProvider | null };
/**
 * Customer-facing Checkout line for every Stripe order (top-ups and one-time OTP orders alike): the card buys a
 * one-time service order, never "credit", "balance" or "top-up" wording (Quek 2026-12-04).
 */
export const OWNLINE_STRIPE_SERVICE_NAME = 'OwnLine one-time service order';
export const DUPLEX_STRIPE_SERVICE_NAME = 'NoonPing one-time service order';
/** Payment methods whose SUCCEEDED state came from verified evidence (signed callback or authenticated API read). */
const VERIFIED_METHODS = ['EPUSDT', 'STRIPE'];
const ORDER_FIELDS = `r.id,r.user_id,r.order_number,r.currency,r.fraction_digits,r.amount_minor::float8 AS amount_minor,
  r.points,r.status,r.payment_method,r.provider_transaction_id,r.created_at,r.paid_at,r.credited_at,r.source_payload,r.last_error`;
// Keep the persisted OwnLine metadata key stable so existing recharge payloads remain readable.
const RECHARGE_META_KEY = 'ownlineRecharge';

type PaymentMode = 'mock' | 'real';
type RechargeRow = {
  id: string;
  user_id: string;
  order_number: string;
  currency: string;
  fraction_digits: number;
  amount_minor: number;
  points: number;
  status: string;
  payment_method: string | null;
  provider_transaction_id: string | null;
  created_at: Date;
  paid_at: Date | null;
  credited_at: Date | null;
  source_payload: unknown;
  last_error: string | null;
};
type RechargeRecordRow = Omit<OwnlineRechargeRecord, 'createdAt' | 'paidAt' | 'creditedAt'> & {
  createdAt: Date; paidAt: Date | null; creditedAt: Date | null;
};
type AdminRechargeRecordRow = Omit<OwnlineAdminRechargeRecord, 'createdAt' | 'paidAt' | 'creditedAt' | 'cardFee' | 'stripeMethod'> & {
  createdAt: Date; paidAt: Date | null; creditedAt: Date | null; cardFeeMeta: unknown; stripeMethod: string | null;
};
type RechargeMeta = {
  providerMode?: PaymentMode;
  providerName?: string;
  pmId?: string | null;
  providerTransactionId?: string | null;
  redirectUrl?: string | null;
  createState?: 'STARTED' | 'CREATED' | 'FAILED' | 'UNKNOWN';
  providerState?: string | null;
  mockState?: MockPayssionState;
  lastNotificationState?: string | null;
  gateway?: unknown;
  shopId?: string | null;
  /** OTP = one-time card order for a specific code purchase; no first-top-up bonus and service-specific copy. */
  purpose?: 'TOPUP' | 'OTP';
  /**
   * Stripe orders (2026-12-04): the buyer pays credit + processing surcharge. `amount_minor`/`points` stay the credit; Stripe
   * must report `chargedMinor`. Written once at create, with the rate used.
   */
  cardFee?: OwnlineCardFee & OwnlineCardFeeRate;
  /** Which Stripe Checkout payment method this order opened (`card` or `wechat_pay`). */
  stripeMethod?: OwnlineStripeMethod;
};
type RechargeSettingsRow = { rules: unknown; version: number };
type RechargeOwnerRow = { user_id: string };
type BuyerRow = { role: string; auth_kind: string; shop_id: string | null; account_status: string; available_points: number | null };
type CreateReservation = { row: RechargeRow; email: string; authKind: string; created: boolean };
type MockPayState = 'completed' | 'failed';
type PaymentContext = { shopId: string | null; provider: PayssionProvider };
type RechargeTransition = 'paid' | 'cancelled' | 'timeout';
type ObservationOutcome = { status: string; transition?: RechargeTransition };
type StripeWebhookResult = { received: true; handled: boolean; reason?: string; status?: string; orderId?: string };
type GatewayObservation = { transactionId: string; provider: PayssionProvider; transaction: PayssionTransaction } | { error: unknown };

function objectValue(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function rechargeMeta(payload: unknown): RechargeMeta {
  return objectValue(objectValue(payload)[RECHARGE_META_KEY]) as RechargeMeta;
}
function mergePayload(payload: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  const source = objectValue(payload);
  const previous = objectValue(source[RECHARGE_META_KEY]);
  return { ...source, [RECHARGE_META_KEY]: { ...previous, ...patch } };
}
/** The stored card surcharge, or null when absent or inconsistent (credit + fee must equal the charged total). */
function cardFeeOf(meta: RechargeMeta | unknown): OwnlineCardFee | null {
  const fee = objectValue(objectValue(meta).cardFee);
  const { creditMinor, feeMinor, chargedMinor } = fee;
  const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  if (!whole(creditMinor) || !whole(feeMinor) || !whole(chargedMinor) || creditMinor + feeMinor !== chargedMinor) return null;
  return { creditMinor, feeMinor, chargedMinor };
}
/**
 * The amount the payment provider must report for this order: the charged total (credit + surcharge) for a card order
 * with a stored surcharge whose credit is this order's amount, otherwise the order amount itself.
 */
function providerAmountMinor(row: Pick<RechargeRow, 'amount_minor' | 'payment_method' | 'source_payload'>): number {
  const fee = row.payment_method === 'STRIPE' ? cardFeeOf(rechargeMeta(row.source_payload)) : null;
  return fee && fee.creditMinor === row.amount_minor ? fee.chargedMinor : row.amount_minor;
}
const TRON_ADDRESS = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const DECIMAL_AMOUNT = /^\d{1,12}(?:\.\d{1,8})?$/;

function paymentInstruction(meta: RechargeMeta): OwnlineRechargeOrder['payment'] {
  const gateway = objectValue(meta.gateway);
  const address = typeof gateway.receiveAddress === 'string' ? gateway.receiveAddress : '';
  const amount = typeof gateway.actualAmount === 'string' ? gateway.actualAmount : '';
  const network = typeof gateway.network === 'string' ? gateway.network.toLowerCase() : '';
  const token = typeof gateway.token === 'string' ? gateway.token.toLowerCase() : '';
  const expiresAt = typeof gateway.expiresAt === 'string' && !Number.isNaN(Date.parse(gateway.expiresAt)) ? gateway.expiresAt : null;
  if (network !== 'tron' || token !== 'usdt' || !TRON_ADDRESS.test(address) || !DECIMAL_AMOUNT.test(amount) || Number(amount) <= 0) return null;
  return { network, token, address, amount, expiresAt };
}
function stripeMethodOf(paymentMethod: string | null, meta: RechargeMeta): OwnlineStripeMethod | null {
  if (paymentMethod !== 'STRIPE') return null;
  return meta.stripeMethod === 'wechat_pay' ? 'wechat_pay' : 'card';
}
function viewOrder(row: RechargeRow): OwnlineRechargeOrder {
  const meta = rechargeMeta(row.source_payload);
  const signedCompletion = row.status === 'SUCCEEDED' && VERIFIED_METHODS.includes(row.payment_method ?? '')
    && (meta.lastNotificationState === 'completed' || meta.lastNotificationState?.startsWith('completed:'));
  return {
    id: row.id,
    orderNumber: row.order_number,
    currency: row.currency,
    fractionDigits: row.fraction_digits,
    amountMinor: row.amount_minor,
    points: row.points,
    status: row.status as OwnlineRechargeOrder['status'],
    paymentMethod: row.payment_method,
    pmId: meta.pmId ?? null,
    providerState: signedCompletion ? 'completed' : meta.providerState ?? null,
    redirectUrl: meta.redirectUrl ?? null,
    payment: paymentInstruction(meta),
    cardFee: row.payment_method === 'STRIPE' ? cardFeeOf(meta) : null,
    stripeMethod: stripeMethodOf(row.payment_method, meta),
    createdAt: row.created_at.toISOString(),
    paidAt: row.paid_at?.toISOString() ?? null,
    creditedAt: row.credited_at?.toISOString() ?? null,
  };
}

function providerErrorCode(error: unknown): string {
  if (error instanceof ApiFailure) {
    const response = objectValue(error.getResponse());
    const details = objectValue(response.error);
    const code = details.code;
    if (typeof code === 'string' && /^[A-Z0-9_]{1,80}$/.test(code)) return code;
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Z0-9_]{1,80}$/.test(code)) return code;
  }
  return 'PAYMENT_PROVIDER_UNAVAILABLE';
}
function isManualProviderState(state: string): boolean {
  return ['paid_partial', 'paid_more', 'awaiting_confirm', 'refunded', 'chargeback'].includes(state.toLowerCase());
}

function isAwaitingPayment(order: RechargeRow): boolean {
  return order.status === 'PENDING' || order.status === 'CHECKING';
}

function hasSeenPaymentState(state: string): boolean {
  return state === 'paid_awaiting_callback' || state === 'completed' || isManualProviderState(state);
}

function hasSeenPayment(order: RechargeRow): boolean {
  return order.paid_at !== null || hasSeenPaymentState(rechargeMeta(order.source_payload).providerState ?? '');
}

function hasVerifiedUncreditedPayment(order: RechargeRow): order is RechargeRow & { provider_transaction_id: string } {
  return order.status === 'PAID_UNCREDITED' && order.paid_at !== null && Boolean(order.provider_transaction_id);
}

function mockState(value: unknown): MockPayssionState {
  const supported: MockPayssionState[] = ['pending', 'completed', 'failed', 'awaiting_confirm', 'paid_partial', 'paid_more', 'refunded', 'chargeback'];
  return typeof value === 'string' && supported.includes(value as MockPayssionState) ? value as MockPayssionState : 'pending';
}

function decodeNotificationOrderId(rawBody: string | Uint8Array, orderPrefix: string): string {
  let source: string;
  if (typeof rawBody === 'string') {
    if (Buffer.byteLength(rawBody, 'utf8') > 16 * 1024) throw new ApiFailure(413, 'PAYMENT_NOTIFICATION_TOO_LARGE', 'Payment notification is too large');
    source = rawBody;
  } else {
    if (rawBody.byteLength > 16 * 1024) throw new ApiFailure(413, 'PAYMENT_NOTIFICATION_TOO_LARGE', 'Payment notification is too large');
    try { source = new TextDecoder('utf-8', { fatal: true }).decode(rawBody); }
    catch { throw new ApiFailure(400, 'PAYMENT_NOTIFICATION_INVALID', 'Payment notification is invalid'); }
  }
  let orderId: unknown;
  try {
    if (source.trimStart().startsWith('{')) {
      const parsed: unknown = JSON.parse(source);
      orderId = objectValue(parsed).order_id;
    } else {
      orderId = new URLSearchParams(source).get('order_id');
    }
  } catch {
    throw new ApiFailure(400, 'PAYMENT_NOTIFICATION_INVALID', 'Payment notification is invalid');
  }
  if (typeof orderId !== 'string' || !new RegExp(`^(${orderPrefix}-R-[A-F0-9]{32}|${orderPrefix}R[A-F0-9]{28})$`).test(orderId)) {
    throw new ApiFailure(400, 'PAYMENT_NOTIFICATION_INVALID', 'Payment notification is invalid');
  }
  return orderId;
}

const STALE_SWEEP_MS = 10 * 60_000;
const STALE_CHECK_AFTER = '1 hour';
const STALE_FORCE_EXPIRE_AFTER = '24 hours';
const STALE_BATCH = 20;

@Injectable()
export class OwnlineRecharge implements OnModuleInit, OnModuleDestroy {
  private staleTimer?: NodeJS.Timeout;

  onModuleInit() {
    if (!this.environment.isApi || !isLeaseFamily(this.environment.siteId) || this.environment.values.PAYMENT_MODE !== 'real') return;
    this.staleTimer = setInterval(() => void this.expireStale().catch(error => console.error('OwnLine recharge stale sweep failed', {
      type: error instanceof Error ? error.name : 'unknown',
    })), STALE_SWEEP_MS);
    this.staleTimer.unref();
  }

  onModuleDestroy() { clearInterval(this.staleTimer); }

  /**
   * Abandoned checkouts otherwise stay PENDING until the buyer reopens them. Orders older than an hour are re-checked
   * with their gateway (expired there -> EXPIRED); anything still open after a day is closed locally unless the gateway
   * has seen a payment. A late signed callback can still credit an EXPIRED order, so closing one never loses money.
   */
  async expireStale(): Promise<void> {
    const { rows } = await this.db.query<{ id: string; user_id: string }>(
      `SELECT r.id,r.user_id FROM recharge_orders r
        WHERE r.sales_storefront_id=$1 AND r.status IN ('PENDING','CHECKING')
          AND r.created_at < now() - $2::interval
        ORDER BY r.created_at LIMIT $3`, [this.environment.siteId, STALE_CHECK_AFTER, STALE_BATCH]);
    for (const row of rows) {
      try { await this.observeByRefresh(row.user_id, row.id); }
      catch { /* gateway or lookup trouble: the local cut-off below still applies */ }
      const expired = await this.db.transaction(async client => {
        await lockPointAccount(client, row.user_id, true, this.environment.siteId === 'duplex');
        const { rows: [order] } = await client.query<RechargeRow>(
          `SELECT ${ORDER_FIELDS} FROM recharge_orders r WHERE r.id=$1 AND r.status IN ('PENDING','CHECKING')
            AND r.created_at < now() - $2::interval FOR UPDATE`, [row.id, STALE_FORCE_EXPIRE_AFTER]);
        if (!order || hasSeenPayment(order)) return;
        await this.persistMeta(client, order, {}, { status: 'EXPIRED', lastError: 'RECHARGE_STALE_EXPIRED' });
        return true;
      });
      if (expired) await this.recordTransition(row.user_id, row.id, 'timeout');
    }
  }

  constructor(
    private readonly recharge: Recharge,
    private readonly db: Database,
    private readonly environment: Environment,
    private readonly scopes: OwnlineScopes,
    @Inject(OWNLINE_PAYSSION_PROVIDER) private readonly provider: PayssionProvider,
    private readonly shopPayments: OwnlineShopPayments,
    private readonly analytics: OwnlineAnalytics,
    @Optional() @Inject(OWNLINE_STRIPE_PROVIDER) private readonly stripeGateway?: OwnlineStripeGateway,
  ) {}

  private orderIdentity() {
    const siteId = this.environment.siteId;
    if (!isLeaseFamily(siteId)) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return { siteId, orderPrefix: LEASE_FAMILY_DEFAULTS[siteId].orderPrefix };
  }

  private stripeProductName(): string {
    return this.environment.siteId === 'duplex' ? DUPLEX_STRIPE_SERVICE_NAME : OWNLINE_STRIPE_SERVICE_NAME;
  }

  private stripePaymentDescription(orderNumber: string): string {
    return this.environment.siteId === 'duplex' ? `NoonPing order ${orderNumber}` : `OwnLine order ${orderNumber}`;
  }
  /** Configured Stripe client (keys present), whether or not new Stripe orders are enabled. */
  private stripe(): StripeProvider | null {
    return this.stripeGateway?.provider ?? null;
  }

  /** New Stripe orders: official site, real payments, flag on, keys present. */
  private stripeOpen(): boolean {
    const config = this.environment.values;
    return config.PAYMENT_MODE === 'real' && config.OWNLINE_STRIPE_ENABLED && this.stripe() !== null;
  }

  /** New Stripe WeChat Pay orders: requires Stripe open plus its own kill-switch enabled. */
  private stripeWechatOpen(): boolean {
    return this.stripeOpen() && this.environment.values.OWNLINE_STRIPE_WECHAT_ENABLED;
  }
  /** Card surcharge rate from OWNLINE_STRIPE_FEE_PERCENT / OWNLINE_STRIPE_FEE_FIXED_CENTS. */
  private cardFeeRate(): OwnlineCardFeeRate {
    const config = this.environment.values;
    return { percentBps: Math.round(config.OWNLINE_STRIPE_FEE_PERCENT * 100), fixedMinor: config.OWNLINE_STRIPE_FEE_FIXED_CENTS };
  }

  /** WeChat Pay surcharge rate; falls back to the card rate when dedicated WeChat env vars are unset. */
  private wechatPayFeeRate(): OwnlineCardFeeRate {
    const config = this.environment.values;
    const percent = config.OWNLINE_STRIPE_WECHAT_FEE_PERCENT ?? config.OWNLINE_STRIPE_FEE_PERCENT;
    const fixedMinor = config.OWNLINE_STRIPE_WECHAT_FEE_FIXED_CENTS ?? config.OWNLINE_STRIPE_FEE_FIXED_CENTS;
    return { percentBps: Math.round(percent * 100), fixedMinor };
  }
  /** Smallest card credit in cents (OWNLINE_STRIPE_MIN_CREDIT_USD); anything cheaper is paid from balance. */
  private cardMinimumMinor() {
    return this.environment.values.OWNLINE_STRIPE_MIN_CREDIT_USD * 100;
  }

  /** Smallest WeChat Pay credit in cents (OWNLINE_STRIPE_WECHAT_MIN_CREDIT_USD), or OWNLINE_RECHARGE_TEST_CENTS during explicit operator tests when charged >= $0.50. */
  private wechatPayMinimumMinor() {
    const normal = this.environment.values.OWNLINE_STRIPE_WECHAT_MIN_CREDIT_USD * 100;
    const test = this.environment.values.OWNLINE_RECHARGE_TEST_CENTS;
    if (test && test < normal && ownlineCardCharge(test, this.wechatPayFeeRate()).chargedMinor >= STRIPE_MIN_AMOUNT_MINOR) {
      return test;
    }
    return normal;
  }
  async overview(userId: string, siteScope: OwnlineScope, userScope: UserShopScope): Promise<OwnlineRechargeOverview> {
    const shopId = this.scopeShopId(siteScope, userScope);
    const context = shopId === null ? { shopId, provider: this.provider } : await this.shopContext(shopId, false);
    if (!context) return this.disabledOverview();
    const buyer = await this.buyer(userId, shopId);
    const settings = await this.recharge.settings(this.environment.siteId);
    const rules = this.usableRules(settings.rules) ? this.amountPolicy(settings.rules) : null;
    const payment = this.paymentAvailability(context.provider);
    const stripeAvailable = shopId === null && Boolean(rules?.enabled) && this.stripeOpen();
    const wechatPayAvailable = shopId === null && Boolean(rules?.enabled) && this.stripeWechatOpen();
    return {
      enabled: Boolean(rules?.enabled && payment.available),
      pointsBalance: buyer.available_points ?? 0,
      rules,
      paymentMode: payment.mode,
      ownPaymentPage: payment.mode === 'real' && context.provider instanceof EpusdtProvider,
      stripeAvailable,
      ...(stripeAvailable ? { stripeFee: this.cardFeeRate(), stripeMinMinor: this.cardMinimumMinor() } : {}),
      wechatPayAvailable,
      ...(wechatPayAvailable ? { wechatPayFee: this.wechatPayFeeRate(), wechatPayMinMinor: this.wechatPayMinimumMinor() } : {}),
    };
  }

  /**
   * `exactAmount` (one-time code checkout, migration 080): the order's own price in cents, not a whole-dollar top-up.
   * It still respects the configured maximum; the official site only.
   */
  async createOrder(userId: string, siteScope: OwnlineScope, userScope: UserShopScope, input: OwnlineRechargeCreateInput,
    options: { exactAmount?: boolean; purpose?: 'TOPUP' | 'OTP' } = {}) {
    const scopeShop = this.scopeShopId(siteScope, userScope);
    const useCard = input.paymentMethod === 'STRIPE';
    const useWechat = input.paymentMethod === 'WECHAT_PAY';
    const useStripe = useCard || useWechat;
    const stripeMethod: OwnlineStripeMethod | null = useWechat ? 'wechat_pay' : useCard ? 'card' : null;
    if (useCard && (scopeShop !== null || !this.stripeOpen())) {
      throw new ApiFailure(409, 'PAYMENT_METHOD_UNAVAILABLE', 'Card payment is not available');
    }
    if (useWechat && (scopeShop !== null || !this.stripeWechatOpen())) {
      throw new ApiFailure(409, 'PAYMENT_METHOD_UNAVAILABLE', 'WeChat Pay is not available');
    }
    const context: PaymentContext = useStripe ? { shopId: null, provider: this.stripe()! }
      : scopeShop === null ? { shopId: null, provider: this.provider } : (await this.shopContext(scopeShop, true))!;
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
      throw new ApiFailure(400, 'RECHARGE_AMOUNT_INVALID', 'Recharge amount is invalid');
    }
    // Stripe (card / WeChat Pay): the buyer pays the surcharge on top; Stripe's $0.50 minimum applies to what is charged.
    const rate = useWechat ? this.wechatPayFeeRate() : useCard ? this.cardFeeRate() : null;
    const card = rate ? { ...ownlineCardCharge(input.amountMinor, rate), ...rate } : null;
    const stripeMinMinor = useWechat ? this.wechatPayMinimumMinor() : this.cardMinimumMinor();
    // Cheap items are never Stripe-charged one by one: top up at least the minimum, then pay from balance.
    if (useStripe && input.amountMinor < stripeMinMinor) {
      const minUsd = useWechat ? this.environment.values.OWNLINE_STRIPE_WECHAT_MIN_CREDIT_USD : this.environment.values.OWNLINE_STRIPE_MIN_CREDIT_USD;
      throw new ApiFailure(400, useWechat ? 'WECHAT_PAY_MINIMUM' : 'CARD_MINIMUM',
        `${useWechat ? 'WeChat Pay' : 'Card'} payments start at $${minUsd}; top up first and pay from balance`);
    }
    if (card && card.chargedMinor < STRIPE_MIN_AMOUNT_MINOR) {
      throw new ApiFailure(400, 'RECHARGE_AMOUNT_INVALID', 'Stripe payments must charge at least $0.50');
    }
    const siteId = this.environment.siteId;
    const allowPinclode = this.environment.siteId === 'duplex' && context.shopId === null;
    const reservation = await this.db.transaction(async client => {
      const account = await lockPointAccount(client, userId, true, allowPinclode);
      const buyer = await this.lockedBuyer(client, userId, context.shopId);
      const allowedKind = buyer.auth_kind === 'LOCAL' || (allowPinclode && buyer.auth_kind === 'PINCLODE');
      if (buyer.role !== 'USER' || !allowedKind || buyer.shop_id !== context.shopId || account.user_id !== userId) {
        throw new ApiFailure(403, 'SELF_SERVICE_REQUIRED', 'Recharge is available to official local users only');
      }
      // USDT keeps its original payload so existing idempotency keys replay unchanged.
      const requestPayload = JSON.stringify(useWechat ? { amountMinor: input.amountMinor, paymentMethod: 'WECHAT_PAY' }
        : useCard ? { amountMinor: input.amountMinor, paymentMethod: 'STRIPE' } : { amountMinor: input.amountMinor });
      const { rows: [existing] } = await client.query<RechargeRow & { same_request: boolean }>(
        `SELECT ${ORDER_FIELDS},request_payload=$3::jsonb AND sales_storefront_id=$4 AS same_request
         FROM recharge_orders r WHERE r.user_id=$1 AND r.idempotency_key=$2 FOR UPDATE`,
        [userId, input.idempotencyKey, requestPayload, siteId]);
      if (existing) {
        if (!existing.same_request) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was used for a different recharge request');
        return { row: existing, email: '', authKind: '', created: false } satisfies CreateReservation;
      }
      if (buyer.account_status !== 'ACTIVE' || account.status !== 'ACTIVE') {
        throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', 'Point account is restricted');
      }
      if (useStripe) {
        const { rows: [open] } = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM recharge_orders
           WHERE user_id=$1 AND sales_storefront_id=$2 AND payment_method='STRIPE'
             AND status IN ('PENDING','CHECKING') AND created_at > now() - interval '35 minutes'`,
          [userId, siteId],
        );
        if ((open?.n ?? 0) >= 3) {
          throw new ApiFailure(429, 'RECHARGE_PENDING_LIMIT', 'Too many unpaid card orders; complete or cancel an existing payment first');
        }
      }

      const { rows: [settings] } = await client.query<RechargeSettingsRow>(
        `SELECT rules,version FROM recharge_settings WHERE storefront_id=$1 FOR SHARE`, [siteId]);
      const rules = settings?.rules === null || settings?.rules === undefined ? null : rechargeRulesSchema.parse(settings.rules);
      if (!rules) throw new ApiFailure(409, 'RECHARGE_NOT_CONFIGURED', 'Recharge is not configured');
      if (!rules.enabled) throw new ApiFailure(409, 'RECHARGE_DISABLED', 'Recharge is disabled');
      if (!this.usableRules(rules)) throw new ApiFailure(409, 'RECHARGE_NOT_CONFIGURED', 'Recharge requires a USD exchange rate and amount presets');
      if (!this.paymentAvailability(context.provider).available) throw new ApiFailure(409, 'PAYMENT_NOT_CONFIGURED', 'Payment is not available');
      const policy = this.amountPolicy(rules);
      const isTestAmount = policy.presetsMinor.includes(input.amountMinor) && input.amountMinor === this.environment.values.OWNLINE_RECHARGE_TEST_CENTS;
      const { OWNLINE_RECHARGE_MIN: min, OWNLINE_RECHARGE_MAX: max } = this.environment.values;
      const wholeMinimum = Math.min(min, max) * 100;
      if (options.exactAmount && context.shopId !== null) throw new ApiFailure(403, 'SELF_SERVICE_REQUIRED', 'Exact-amount checkout is official only');
      if (options.exactAmount ? input.amountMinor > policy.maximumMinor
        : !isTestAmount && (input.amountMinor % 100 !== 0 || input.amountMinor < wholeMinimum || input.amountMinor > policy.maximumMinor)) {
        throw new ApiFailure(400, 'RECHARGE_AMOUNT_INVALID', `Enter a whole dollar amount between ${wholeMinimum / 100} and ${policy.maximumMinor / 100}`);
      }
      const converted = calculateRechargePoints(input.amountMinor, options.exactAmount ? { ...policy, minimumMinor: 1 } : policy);
      if (converted.error) throw new ApiFailure(400, 'RECHARGE_AMOUNT_INVALID', 'Recharge amount cannot be converted to points');
      const id = randomUUID();
      // ≤ 32 chars (Epusdt order_id limit): OLR/DXR + 28 hex.
      const orderNumber = `${this.orderIdentity().orderPrefix}R${randomUUID().replaceAll('-', '').toUpperCase().slice(0, 28)}`;
      const payment = this.paymentAvailability(context.provider);
      const conversion = JSON.stringify({ kind: 'RULES', rulesVersion: settings.version,
        exchangeAmountMinor: rules.exchangeAmountMinor, exchangePoints: rules.exchangePoints,
        currency: 'USD', fractionDigits: 2 });
      const sourcePayload = JSON.stringify({ [RECHARGE_META_KEY]: {
        providerName: context.provider instanceof StripeProvider ? 'stripe' : context.provider instanceof EpusdtProvider ? 'epusdt' : 'payssion',
        providerMode: payment.mode, pmId: payment.pmId,
        shopId: context.shopId,
        redirectUrl: null, createState: 'STARTED', providerState: null,
        ...(options.purpose === 'OTP' ? { purpose: 'OTP' as const } : {}),
        ...(card ? { cardFee: card } : {}),
        ...(stripeMethod ? { stripeMethod } : {}),
        ...(payment.mode === 'mock' ? { mockState: 'pending' } : {}),
      } });
      const { rows: [row] } = await client.query<RechargeRow>(`INSERT INTO recharge_orders
        (id,order_number,user_id,currency,fraction_digits,amount_minor,points,status,payment_method,idempotency_key,
         request_payload,conversion_snapshot,sales_storefront_id,source_payload)
        VALUES($1,$2,$3,'USD',2,$4,$5,'CHECKING',$6,$7,$8::jsonb,$9::jsonb,$10,$11::jsonb)
        RETURNING ${ORDER_FIELDS.replaceAll('r.', '')}`,
      [id, orderNumber, userId, input.amountMinor, converted.points, payment.mode === 'mock' ? 'MOCK'
        : context.provider instanceof StripeProvider ? 'STRIPE' : context.provider instanceof EpusdtProvider ? 'EPUSDT' : 'PAYSSION',
      input.idempotencyKey, requestPayload, conversion, siteId, sourcePayload]);
      const { rows: [user] } = await client.query<{ email: string }>('SELECT email FROM users WHERE id=$1', [userId]);
      return { row: row!, email: user!.email, authKind: buyer.auth_kind, created: true } satisfies CreateReservation;
    });

    if (reservation.created) {
      if (context.shopId === null) {
        const provider = (reservation.row.payment_method ?? 'unknown').toLowerCase();
        await this.analytics.record('recharge_create', userId, {
          amount: reservation.row.amount_minor, provider,
        }, { key: reservation.row.id });
      }
      await this.startProviderCheckout(userId, reservation.row, reservation.email, context.provider, reservation.authKind);
    }
    return this.detail(userId, siteScope, userScope, reservation.row.id);
  }

  async detail(userId: string, siteScope: OwnlineScope, userScope: UserShopScope, orderId: string): Promise<OwnlineRechargeOrder> {
    await this.buyer(userId, this.scopeShopId(siteScope, userScope));
    return viewOrder(await this.readOrder(userId, orderId));
  }

  async refresh(userId: string, siteScope: OwnlineScope, userScope: UserShopScope, orderId: string): Promise<OwnlineRechargeOrder> {
    await this.buyer(userId, this.scopeShopId(siteScope, userScope));
    await this.observeByRefresh(userId, orderId);
    return this.detail(userId, siteScope, userScope, orderId);
  }

  private async readOrder(userId: string, orderId: string): Promise<RechargeRow> {
    const { rows: [row] } = await this.db.query<RechargeRow>(
      `SELECT ${ORDER_FIELDS} FROM recharge_orders r WHERE r.id=$1 AND r.user_id=$2 AND r.sales_storefront_id=$3`,
      [orderId, userId, this.environment.siteId]);
    if (!row) throw new ApiFailure(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
    return row;
  }

  async cancel(userId: string, siteScope: OwnlineScope, userScope: UserShopScope, orderId: string): Promise<OwnlineRechargeOrder> {
    await this.buyer(userId, this.scopeShopId(siteScope, userScope));
    const snapshot = await this.readOrder(userId, orderId);
    if (snapshot.payment_method === 'STRIPE' && isAwaitingPayment(snapshot) && !hasSeenPayment(snapshot) && snapshot.provider_transaction_id) {
      // Close the hosted Checkout first so it cannot be paid after cancelling. A failure means it is already
      // complete or expired; the status read below decides which.
      try { await this.stripe()?.expire(snapshot.provider_transaction_id); } catch { /* read below */ }
    }
    const observed = isAwaitingPayment(snapshot) && !hasSeenPayment(snapshot) ? await this.queryGateway(snapshot) : null;
    const outcome = await this.db.transaction<{ paid: boolean; transition?: RechargeTransition }>(async client => {
      const account = await lockPointAccount(client, userId, true, this.environment.siteId === 'duplex');
      const { rows: [order] } = await client.query<RechargeRow>(
        `SELECT ${ORDER_FIELDS} FROM recharge_orders r WHERE r.id=$1 AND r.user_id=$2 AND r.sales_storefront_id=$3 FOR UPDATE`,
        [orderId, userId, this.environment.siteId]);
      if (!order || account.user_id !== order.user_id) throw new ApiFailure(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
      if (hasSeenPayment(order)) return { paid: true };
      if (!isAwaitingPayment(order)) return { paid: false };
      if (!observed || 'error' in observed || !this.matchesObservation(order, observed.transaction, observed.transactionId, observed.provider)) {
        throw new ApiFailure(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'Payment status could not be verified. Please try again.');
      }
      const { transaction, transactionId, provider } = observed;
      if (hasSeenPaymentState(transaction.state)) {
        const { transition } = await this.applyObservation(client, order, transaction, null, transactionId, provider);
        return { paid: true, transition };
      }
      if (transaction.state !== 'pending' && transaction.state !== 'expired' && transaction.state !== 'failed') {
        throw new ApiFailure(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'Payment status could not be verified. Please try again.');
      }
      await this.persistMeta(client, order, { cancelledAt: new Date().toISOString() }, { status: 'CANCELLED', lastError: 'CANCELLED_BY_BUYER' });
      return { paid: false, transition: 'cancelled' };
    });
    if (outcome.transition) await this.recordTransition(userId, orderId, outcome.transition);
    if (outcome.paid) throw new ApiFailure(409, 'RECHARGE_ALREADY_PAID', 'This recharge has already been paid and cannot be cancelled');
    return this.detail(userId, siteScope, userScope, orderId);
  }

  async records(userId: string, siteScope: OwnlineScope, userScope: UserShopScope, input: OwnlineRechargeQuery): Promise<PaginatedResponse<OwnlineRechargeRecord>> {
    await this.buyer(userId, this.scopeShopId(siteScope, userScope));
    const values: unknown[] = [this.environment.siteId, userId];
    const clauses = ['r.sales_storefront_id=$1', 'r.user_id=$2'];
    const add = (sql: string, value: unknown) => { values.push(value); clauses.push(sql.replace('?', `$${values.length}`)); };
    if (input.status) add('r.status=?', input.status);
    if (input.search) add('r.order_number ILIKE ?', `%${input.search.replace(/[\\%_]/g, '\\$&')}%`);
    const where = clauses.join(' AND ');
    return this.db.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { rows: [count] } = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM recharge_orders r WHERE ${where}`, values);
      const { rows } = await client.query<RechargeRecordRow>(`SELECT r.id,r.order_number AS "orderNumber",r.currency,
        r.fraction_digits AS "fractionDigits",r.amount_minor::float8 AS "amountMinor",r.points,r.status,
        r.payment_method AS "paymentMethod",r.created_at AS "createdAt",r.paid_at AS "paidAt",r.credited_at AS "creditedAt"
        FROM recharge_orders r WHERE ${where} ORDER BY r.created_at DESC,r.id DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, input.pageSize, (input.page - 1) * input.pageSize]);
      const data: OwnlineRechargeRecord[] = rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString(),
        paidAt: row.paidAt?.toISOString() ?? null, creditedAt: row.creditedAt?.toISOString() ?? null }));
      return { data, pagination: pagination(input, count!.total) };
    });
  }

  async adminRecords(input: OwnlineAdminRechargeQuery): Promise<PaginatedResponse<OwnlineAdminRechargeRecord>> {
    let effectiveShopId = input.shopId;
    if (effectiveShopId && effectiveShopId !== 'ALL' && effectiveShopId !== 'OFFICIAL' && effectiveShopId !== 'AGENTS') {
      const { rows: [shop] } = await this.db.query<{ kind: string }>(
        'SELECT kind FROM shops WHERE id=$1 AND site_id=$2', [effectiveShopId, this.environment.siteId]);
      if (!shop) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
      if (shop.kind === 'OFFICIAL') effectiveShopId = 'OFFICIAL';
    }
    const values: unknown[] = [this.environment.siteId];
    const clauses = ['r.sales_storefront_id=$1'];
    const add = (sql: string, value: unknown) => { values.push(value); clauses.push(sql.replace('?', `$${values.length}`)); };
    if (input.status) add('r.status=?', input.status);
    const method = input.paymentMethod ?? input.channel;
    if (method === 'STRIPE') clauses.push(`r.payment_method='STRIPE' AND COALESCE(r.source_payload#>>'{${RECHARGE_META_KEY},stripeMethod}','card')='card'`);
    if (method === 'WECHAT_PAY') clauses.push(`r.payment_method='STRIPE' AND r.source_payload#>>'{${RECHARGE_META_KEY},stripeMethod}'='wechat_pay'`);
    if (method === 'USDT') clauses.push("r.payment_method IN ('EPUSDT','USDT')");
    if (input.segment === 'RETAIL') clauses.push("u.auth_kind='LOCAL'");
    if (input.segment === 'B2B') clauses.push("u.auth_kind='PINCLODE'");
    if (effectiveShopId === 'OFFICIAL') {
      clauses.push(`u.shop_id IS NULL AND r.source_payload#>>'{${RECHARGE_META_KEY},shopId}' IS NULL`);
    } else if (effectiveShopId === 'AGENTS') {
      clauses.push(`(u.shop_id IS NOT NULL OR r.source_payload#>>'{${RECHARGE_META_KEY},shopId}' IS NOT NULL)`);
    } else if (effectiveShopId && effectiveShopId !== 'ALL') {
      values.push(effectiveShopId);
      const p = `$${values.length}`;
      clauses.push(`(u.shop_id=${p}::uuid OR r.source_payload#>>'{${RECHARGE_META_KEY},shopId}'=${p}::text)`);
    }
    const rawManualReview: boolean | 'true' | 'false' | undefined = input.manualReview;
    const onlyReview = input.onlyReview === 'true' && rawManualReview === undefined;
    const manualReviewFilter: boolean | undefined = rawManualReview === undefined
      ? undefined
      : (typeof rawManualReview === 'boolean' ? rawManualReview : rawManualReview === 'true');
    if (input.search) {
      const search = `%${input.search.replace(/[\\%_]/g, '\\$&')}%`;
      values.push(search);
      const p = `$${values.length}`;
      clauses.push(`(r.order_number ILIKE ${p} OR u.email ILIKE ${p} OR u.display_name ILIKE ${p}`
        + ` OR r.provider_transaction_id ILIKE ${p} OR r.last_error ILIKE ${p}`
        + ` OR r.source_payload#>>'{${RECHARGE_META_KEY},providerState}' ILIKE ${p} OR ('U'||u.public_no::text) ILIKE ${p})`);
    }
    return this.db.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const from = 'FROM recharge_orders r JOIN users u ON u.id=r.user_id';
      const resolvedShopId = `COALESCE(
        CASE WHEN (r.source_payload#>>'{${RECHARGE_META_KEY},shopId}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN (r.source_payload#>>'{${RECHARGE_META_KEY},shopId}')::uuid END,
        u.shop_id
      )`;
      const providerState = `r.source_payload#>>'{${RECHARGE_META_KEY},providerState}'`;
      const signedCompletion = `(r.status='SUCCEEDED' AND r.payment_method IN ('EPUSDT','STRIPE')
        AND split_part(r.source_payload#>>'{${RECHARGE_META_KEY},lastNotificationState}', ':', 1)='completed')`;
      const unsignedStates = "('pending','expired','paid_awaiting_callback')";
      // A settled order no longer needs review for delayed credit or an unknown create outcome. The original
      // exception rows retain their history, since changing their status requires a resolving actor.
      const openException = `e.recharge_order_id=r.id AND e.status='OPEN'
            AND (r.status<>'SUCCEEDED' OR e.kind NOT IN ('PAID_UNCREDITED','PAYMENT_CREATE_OUTCOME_UNKNOWN'))
            AND (${signedCompletion} AND e.kind='PAYMENT_STATE_AFTER_SUCCESS'
              AND e.details->>'notificationState' IS NULL AND e.details->>'state' IN ${unsignedStates}) IS NOT TRUE`;
      const lastError = `CASE WHEN ${signedCompletion} AND r.last_error='PAYMENT_STATE_AFTER_SUCCESS'
        AND ${providerState} IN ${unsignedStates} THEN NULL ELSE r.last_error END`;
      if (manualReviewFilter !== undefined) {
        add(`(r.status='PAID_UNCREDITED' OR EXISTS (SELECT 1 FROM point_exceptions e WHERE ${openException}))=?`, manualReviewFilter);
      } else if (onlyReview) {
        clauses.push(`(ex.has_open_exception OR r.status IN ('PAID_UNCREDITED','REFUNDED') OR (${lastError}) IS NOT NULL)`);
      }
      const where = clauses.join(' AND ');
      const listFrom = `${from}
        LEFT JOIN shops s ON s.id=${resolvedShopId} AND s.site_id=$1
        LEFT JOIN ownline_shop_profiles sp ON sp.shop_id=s.id
        LEFT JOIN agents sa ON sa.id=s.agent_id
        LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('kind',e.kind,'details',e.details,'createdAt',e.created_at)
          ORDER BY e.created_at) AS exceptions,count(*)>0 AS has_open_exception
          FROM point_exceptions e WHERE ${openException}) ex ON true`;
      const { rows: [count] } = await client.query<{ total: number }>(`SELECT count(*)::int AS total ${onlyReview ? listFrom : from} WHERE ${where}`, values);
      const { rows } = await client.query<AdminRechargeRecordRow>(`SELECT r.id,r.order_number AS "orderNumber",r.currency,
        r.fraction_digits AS "fractionDigits",r.amount_minor::float8 AS "amountMinor",r.points,r.status,
        r.payment_method AS "paymentMethod",r.provider_transaction_id AS "providerTransactionId",
        CASE WHEN ${signedCompletion} THEN 'completed' ELSE ${providerState} END AS "providerState",
        ${lastError} AS "lastError",
        r.created_at AS "createdAt",r.paid_at AS "paidAt",r.credited_at AS "creditedAt",
        r.user_id AS "userId",u.display_name AS "ownerName",u.email,('U'||u.public_no::text) AS "publicNo",
        CASE WHEN u.auth_kind='PINCLODE' THEN 'B2B_BOSS' ELSE 'RETAIL' END AS "buyerKind",
        ${resolvedShopId} AS "shopId",
        CASE WHEN ${resolvedShopId} IS NULL OR s.kind='OFFICIAL' THEN '官方店铺'
          ELSE COALESCE(NULLIF(sp.name,''),sa.name,'代理店铺') END AS "shopName",
        CASE WHEN s.kind='AGENT' OR (${resolvedShopId} IS NOT NULL AND s.kind IS DISTINCT FROM 'OFFICIAL') THEN 'AGENT' ELSE 'OFFICIAL' END AS "shopKind",
        COALESCE(ex.exceptions,'[]'::jsonb) AS exceptions,
        CASE WHEN r.payment_method='STRIPE' THEN r.source_payload->'${RECHARGE_META_KEY}' END AS "cardFeeMeta",
        CASE WHEN r.payment_method='STRIPE' THEN COALESCE(r.source_payload#>>'{${RECHARGE_META_KEY},stripeMethod}','card') END AS "stripeMethod",
        (COALESCE(ex.has_open_exception,false) OR r.status='PAID_UNCREDITED') AS "manualReview"
        ${listFrom} WHERE ${where} ORDER BY r.created_at DESC,r.id DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, input.pageSize, (input.page - 1) * input.pageSize]);
      const data: OwnlineAdminRechargeRecord[] = rows.map(({ cardFeeMeta, stripeMethod, ...row }) => ({ ...row, createdAt: row.createdAt.toISOString(),
        paidAt: row.paidAt?.toISOString() ?? null, creditedAt: row.creditedAt?.toISOString() ?? null,
        cardFee: cardFeeMeta ? cardFeeOf(cardFeeMeta) : null,
        stripeMethod: stripeMethod === 'wechat_pay' ? 'wechat_pay' : stripeMethod === 'card' ? 'card' : null }));
      return { data, pagination: pagination(input, count!.total) };
    });
  }

  /** Admin: resolve all open point_exceptions on a recharge order (clears manualReview for resolved exceptions). */
  async adminResolve(actorId: string, orderId: string, note: string) {
    return this.db.transaction(async client => {
      const { rows: [order] } = await client.query<{ id: string; order_number: string; user_id: string; status: string; last_error: string | null }>(
        `SELECT id,order_number,user_id,status,last_error FROM recharge_orders WHERE id=$1 AND sales_storefront_id=$2 FOR UPDATE`,
        [orderId, this.environment.siteId]);
      if (!order) throw new ApiFailure(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
      const { rows: resolved } = await client.query<{ id: string; kind: string }>(
        `UPDATE point_exceptions SET status='RESOLVED',reason=$2,resolved_by=$3,resolved_at=now(),updated_at=now()
          WHERE recharge_order_id=$1 AND status='OPEN' RETURNING id,kind`,
        [orderId, note, actorId]);
      const clearLastError = order.status === 'SUCCEEDED' && Boolean(order.last_error);
      if (resolved.length === 0 && !clearLastError) {
        throw new ApiFailure(409, 'NO_OPEN_MANUAL_REVIEW', 'This recharge order has no open manual review exceptions to resolve');
      }
      if (clearLastError) {
        await client.query(`UPDATE recharge_orders SET last_error=NULL WHERE id=$1`, [orderId]);
      }
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_RECHARGE_REVIEW_RESOLVE',$2,$3,$4::jsonb,$5::jsonb)`,
      [actorId, orderId, note,
        JSON.stringify({ orderNumber: order.order_number, status: order.status, lastError: order.last_error, openKinds: resolved.map(r => r.kind) }),
        JSON.stringify({ resolvedCount: resolved.length, resolvedIds: resolved.map(r => r.id) })]);
      return { orderId, resolvedCount: resolved.length, note, manualReview: order.status === 'PAID_UNCREDITED' };
    });
  }

  /** Admin: re-query authoritative payment gateway status for a recharge order. */
  async adminRefresh(actorId: string, orderId: string) {
    const { rows: [order] } = await this.db.query<{ id: string; user_id: string; order_number: string; status: string }>(
      `SELECT id,user_id,order_number,status FROM recharge_orders WHERE id=$1 AND sales_storefront_id=$2`,
      [orderId, this.environment.siteId]);
    if (!order) throw new ApiFailure(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
    const beforeStatus = order.status;
    await this.observeByRefresh(order.user_id, order.id);
    const { rows: [after] } = await this.db.query<{ status: string; last_error: string | null }>(
      `SELECT status,last_error FROM recharge_orders WHERE id=$1`, [order.id]);
    await this.db.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
      VALUES($1,'OWNLINE_RECHARGE_REFRESH',$2,'Admin re-queried gateway status',$3::jsonb,$4::jsonb)`,
    [actorId, order.id, JSON.stringify({ orderNumber: order.order_number, status: beforeStatus }),
      JSON.stringify({ status: after?.status ?? beforeStatus, lastError: after?.last_error ?? null })]);
    return { orderId: order.id, status: after?.status ?? beforeStatus, lastError: after?.last_error ?? null };
  }
  async notify(rawBody: string | Uint8Array, siteScope: OwnlineScope): Promise<{ accepted: true; status: string; orderId: string }> {
    if (siteScope.kind !== 'OFFICIAL' || !this.scopes.officialHosts.has(normalizeHost(siteScope.host))) {
      throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    }
    const orderNumber = decodeNotificationOrderId(rawBody, this.orderIdentity().orderPrefix);
    const siteId = this.environment.siteId;
    const { rows: [initial] } = await this.db.query<RechargeOwnerRow & { id: string; source_payload: unknown }>(
      `SELECT id,user_id,source_payload FROM recharge_orders WHERE order_number=$1 AND sales_storefront_id=$2`, [orderNumber, siteId]);
    if (!initial) throw new ApiFailure(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
    const provider = await this.orderProvider(initial.source_payload);

    const outcome = await this.db.transaction(async client => {
      const account = await lockPointAccount(client, initial.user_id, true, this.environment.siteId === 'duplex');
      const { rows: [order] } = await client.query<RechargeRow>(
        `SELECT ${ORDER_FIELDS} FROM recharge_orders r WHERE r.id=$1 AND r.user_id=$2 AND r.sales_storefront_id=$3 FOR UPDATE`,
        [initial.id, initial.user_id, siteId]);
      if (!order || account.user_id !== order.user_id) throw new ApiFailure(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
      const transactionId = await this.restoreOrFindTransaction(order);
      if (!transactionId) throw new ApiFailure(409, 'PAYMENT_TRANSACTION_UNAVAILABLE', 'Payment transaction is not available for verification');
      let verified: VerifiedPayssionNotification;
      try {
        verified = await provider.verifyNotify(rawBody, {
          transactionId, orderId: order.order_number, amountMinor: order.amount_minor, currency: order.currency,
          snapshot: rechargeMeta(order.source_payload).gateway,
        });
      } catch (error) {
        if (error instanceof ApiFailure && error.getStatus() < 500) throw error;
        await this.markProviderUnavailable(client, order, error);
        return;
      }
      return this.applyObservation(client, order, verified.transaction, verified.notificationState, transactionId, provider);
    });
    if (!outcome) throw new ApiFailure(503, 'PAYMENT_NOTIFY_RETRY', 'Payment notification could not be verified yet; please retry');
    if (outcome.transition) await this.recordTransition(initial.user_id, initial.id, outcome.transition);
    return { accepted: true, status: outcome.status, orderId: initial.id };
  }

  /**
   * Stripe webhook (POST /api/ownline/recharge/stripe/webhook). Events are account-wide, so anything that is not one
   * of our Checkout orders answers 200 and is ignored. Only a verified signature reaches the database. Credits go
   * through applyObservation → creditConfirmedPayment, which is idempotent per order (the event may repeat).
   * On `charge.dispute.created`, the regular USER account is locked and disabled and all active sessions/reset tokens cleared.
   */
  async stripeWebhook(rawBody: string | Uint8Array, signature: string | undefined, siteScope: OwnlineScope): Promise<StripeWebhookResult> {
    if (siteScope.kind !== 'OFFICIAL' || !this.scopes.officialHosts.has(normalizeHost(siteScope.host))) {
      throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    }
    const stripe = this.stripe();
    // Non-2xx keeps Stripe retrying (up to 3 days) until the keys are configured.
    if (!stripe) throw new ApiFailure(503, 'PAYMENT_NOT_CONFIGURED', 'Card payment is not configured');
    const event = stripe.verifyWebhook(rawBody, signature);
    const object = event.data.object;
    const ignored = (reason: string): StripeWebhookResult => ({ received: true, handled: false, reason });

    if (event.type.startsWith('checkout.session.')) {
      const session = object as unknown as StripeCheckoutSession;
      if (session.object !== 'checkout.session' || session.mode !== 'payment') return ignored('not_a_payment_session');
      const orderNumber = stripeSessionOrderNumber(session);
      if (!orderNumber) return ignored('not_an_ownline_order');
      let transaction = stripeSessionTransaction(session, orderNumber);
      if (event.type === 'checkout.session.async_payment_failed') transaction = { ...transaction, state: 'failed' };
      else if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.expired'].includes(event.type)) {
        return ignored('event_not_handled');
      }
      const paymentIntentId = stripePaymentIntentId(session.payment_intent);
      return this.applyStripeEvidence(orderNumber, session.id, transaction, `${transaction.state}:${paymentIntentId ?? event.id}`,
        paymentIntentId ? { paymentIntentId } : {});
    }

    if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
      const paymentIntentId = stripePaymentIntentId(object.payment_intent);
      if (!paymentIntentId) return ignored('no_payment_intent');
      const target = await this.stripeOrderForPaymentIntent(stripe, paymentIntentId);
      if (!target) return ignored('not_an_ownline_order');
      const number = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value : 0;
      const text = (value: unknown) => typeof value === 'string' ? value.replace(/[^A-Za-z0-9_]/g, '').slice(0, 80) : '';
      const refund = event.type === 'charge.refunded';
      const state = refund ? 'refunded' : 'chargeback';
      const detail = refund
        ? `refunded:${text(object.id)}:${number(object.amount_refunded)}/${number(object.amount)}`
        : `chargeback:${text(object.id)}:${number(object.amount)}:${text(object.reason)}`;
      return this.applyStripeEvidence(target.orderNumber, target.sessionId, {
        transactionId: target.sessionId, orderId: target.orderNumber, pmId: stripe.pmId,
        amountMinor: target.amountMinor, currency: 'USD', state,
      }, detail, { paymentIntentId });
    }
    return ignored('event_not_handled');
  }

  private async stripeOrderForPaymentIntent(stripe: StripeProvider, paymentIntentId: string) {
    const siteId = this.environment.siteId;
    const { rows: [row] } = await this.db.query<{ order_number: string; provider_transaction_id: string | null; amount_minor: number; payment_method: string; source_payload: unknown }>(
      `SELECT order_number,provider_transaction_id,amount_minor::float8 AS amount_minor,payment_method,source_payload FROM recharge_orders
        WHERE sales_storefront_id=$2 AND payment_method='STRIPE'
          AND source_payload#>>'{${RECHARGE_META_KEY},gateway,paymentIntentId}'=$1 LIMIT 1`, [paymentIntentId, siteId]);
    if (row?.provider_transaction_id) return { orderNumber: row.order_number, sessionId: row.provider_transaction_id, amountMinor: providerAmountMinor(row) };
    // Not recorded yet (e.g. the completed event was missed): ask Stripe which Checkout Session made this payment.
    const session = await stripe.sessionForPaymentIntent(paymentIntentId);
    const orderNumber = session ? stripeSessionOrderNumber(session) : null;
    if (!session || !orderNumber) return null;
    const { rows: [order] } = await this.db.query<{ amount_minor: number; payment_method: string; source_payload: unknown }>(
      `SELECT amount_minor::float8 AS amount_minor,payment_method,source_payload FROM recharge_orders
        WHERE order_number=$1 AND sales_storefront_id=$2 AND payment_method='STRIPE'`, [orderNumber, siteId]);
    return order ? { orderNumber, sessionId: session.id, amountMinor: providerAmountMinor(order) } : null;
  }

  private async applyStripeEvidence(orderNumber: string, sessionId: string, transaction: PayssionTransaction,
    notificationState: string, gatewayPatch: Record<string, unknown>): Promise<StripeWebhookResult> {
    const stripe = this.stripe()!;
    const siteId = this.environment.siteId;
    const { rows: [initial] } = await this.db.query<{ id: string; user_id: string }>(
      `SELECT id,user_id FROM recharge_orders WHERE order_number=$1 AND sales_storefront_id=$2 AND payment_method='STRIPE'`,
      [orderNumber, siteId]);
    if (!initial) return { received: true, handled: false, reason: 'order_not_found' };
    const outcome = await this.db.transaction(async client => {
      const account = await lockPointAccount(client, initial.user_id, true, this.environment.siteId === 'duplex');
      if (transaction.state === 'chargeback') {
        const { rows: [lockedUser] } = await client.query<{ id: string; role: string }>('SELECT id,role FROM users WHERE id=$1 FOR UPDATE', [initial.user_id]);
        await client.query("UPDATE users SET account_status='DISABLED' WHERE id=$1 AND role='USER'", [initial.user_id]);
        await client.query('DELETE FROM sessions WHERE user_id=$1', [initial.user_id]);
        await client.query('DELETE FROM password_reset_tokens WHERE user_id=$1', [initial.user_id]);
        if (siteId === 'duplex') {
          await client.query('UPDATE ownline_leases SET sip_revoked_at=NULL,sip_revoke_retry_at=now() WHERE user_id=$1', [initial.user_id]);
          if (lockedUser?.role === 'USER') {
            await suspendBossTeam(client, initial.user_id, `Stripe chargeback (${notificationState})`, null);
          }
        }
      }
      const { rows: [order] } = await client.query<RechargeRow>(
        `SELECT ${ORDER_FIELDS} FROM recharge_orders r WHERE r.id=$1 AND r.user_id=$2 AND r.sales_storefront_id=$3 FOR UPDATE`,
        [initial.id, initial.user_id, siteId]);
      if (!order || account.user_id !== order.user_id) throw new ApiFailure(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
      if (order.provider_transaction_id && order.provider_transaction_id !== sessionId) {
        const code = 'PAYMENT_TRANSACTION_MISMATCH';
        await this.persistMeta(client, order, {}, { lastError: code });
        await this.openException(client, order, code, { providerTransactionId: sessionId, notificationState });
        return { status: order.status } satisfies ObservationOutcome;
      }
      const meta = rechargeMeta(order.source_payload);
      const updated = Object.keys(gatewayPatch).length
        ? await this.persistMeta(client, order, { gateway: { ...objectValue(meta.gateway), ...gatewayPatch } })
        : order;
      // A signed event may also adopt the session when create's answer was lost (provider_transaction_id still null).
      return this.applyObservation(client, updated, transaction, notificationState, sessionId, stripe);
    });
    if (outcome.transition) await this.recordTransition(initial.user_id, initial.id, outcome.transition);
    return { received: true, handled: true, status: outcome.status, orderId: initial.id };
  }

  async mockPay(userId: string, siteScope: OwnlineScope, userScope: UserShopScope, orderId: string, state: MockPayState) {
    this.assertOfficial(siteScope, userScope);
    this.requireMockPay();
    await this.buyer(userId, null);
    const siteId = this.environment.siteId;
    const { rows: [owner] } = await this.db.query<RechargeOwnerRow>(
      `SELECT user_id FROM recharge_orders WHERE id=$1 AND user_id=$2 AND sales_storefront_id=$3`,
      [orderId, userId, siteId]);
    if (!owner) throw new ApiFailure(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
    const mockProvider = this.mockProvider();
    const setup = await this.db.transaction(async client => {
      const account = await lockPointAccount(client, userId, true, this.environment.siteId === 'duplex');
      const { rows: [order] } = await client.query<RechargeRow>(
        `SELECT ${ORDER_FIELDS} FROM recharge_orders r WHERE r.id=$1 AND r.user_id=$2 AND r.sales_storefront_id=$3 FOR UPDATE`,
        [orderId, userId, siteId]);
      if (!order || account.user_id !== order.user_id) throw new ApiFailure(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
      this.restoreMock(order);
      const providerState: MockPayssionState = state;
      const transaction = mockProvider.setState(order.order_number, providerState);
      const updated = await this.persistMeta(client, order, {
        mockState: providerState,
        providerTransactionId: transaction.transactionId,
        pmId: transaction.pmId,
        createState: 'CREATED',
        redirectUrl: `/app/points/mock?orderId=${encodeURIComponent(order.id)}`,
      }, { providerTransactionId: transaction.transactionId, status: order.status === 'CHECKING' ? 'PENDING' : undefined, clearError: true });
      return { order: updated };
    });
    this.restoreMock(setup.order);
    const body = mockProvider.createNotifyBody(setup.order.order_number, { state });
    await this.notify(body, siteScope);
    return this.detail(userId, siteScope, userScope, orderId);
  }

  private assertOfficial(siteScope: OwnlineScope, userScope: UserShopScope) {
    if (siteScope.kind !== 'OFFICIAL' || !this.scopes.officialHosts.has(normalizeHost(siteScope.host)) || userScope.shopId !== null) {
      throw new ApiFailure(409, 'OWNLINE_RECHARGE_UNAVAILABLE', 'Recharge is available on the official site only');
    }
  }

  /** null = official site; otherwise the agent shop of this host, which must also be the signed-in buyer's shop. */
  private scopeShopId(siteScope: OwnlineScope, userScope: UserShopScope): string | null {
    if (siteScope.kind === 'SHOP') {
      if (userScope.shopId !== siteScope.shopId) {
        throw new ApiFailure(409, 'OWNLINE_RECHARGE_UNAVAILABLE', 'Recharge is not available on this site');
      }
      return siteScope.shopId;
    }
    this.assertOfficial(siteScope, userScope);
    return null;
  }

  /** The agent shop's own merchant; `required` turns "not opened" into an error instead of null. */
  private async shopContext(shopId: string, required: boolean): Promise<PaymentContext | null> {
    const provider = await this.shopPayments.provider(shopId);
    if (provider) return { shopId, provider };
    if (required) throw new ApiFailure(409, 'SHOP_PAYMENT_NOT_OPEN', 'This shop has not opened online payment yet');
    return null;
  }

  /** The gateway that created an order: Stripe, its agent shop's merchant, or the official one. */
  private async orderProvider(sourcePayload: unknown): Promise<PayssionProvider> {
    if (rechargeMeta(sourcePayload).providerName === 'stripe') {
      const stripe = this.stripe();
      if (!stripe) throw new ApiFailure(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'Card payment configuration is unavailable');
      return stripe;
    }
    const shopId = rechargeMeta(sourcePayload).shopId;
    if (shopId === null || shopId === undefined) return this.provider;
    const provider = await this.shopPayments.provider(shopId, 'existing-order');
    if (!provider) throw new ApiFailure(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'The shop payment configuration is unavailable');
    return provider;
  }

  private async buyer(userId: string, shopId: string | null): Promise<BuyerRow> {
    const isDuplexOfficial = this.environment.siteId === 'duplex' && shopId === null;
    const { rows: [row] } = await this.db.query<BuyerRow & { is_team_member?: boolean }>(
      isDuplexOfficial
        ? `SELECT u.role,u.auth_kind,u.shop_id,u.account_status,a.available_points,
             EXISTS(SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=u.id) AS is_team_member
           FROM users u LEFT JOIN point_accounts a ON a.user_id=u.id WHERE u.id=$1`
        : `SELECT u.role,u.auth_kind,u.shop_id,u.account_status,a.available_points
           FROM users u LEFT JOIN point_accounts a ON a.user_id=u.id WHERE u.id=$1`,
      [userId],
    );
    if (!row) throw new ApiFailure(401, 'AUTH_REQUIRED', 'Authentication required');
    if (isDuplexOfficial && row.is_team_member) {
      throw new ApiFailure(403, 'TEAM_MANAGED_ACCOUNT', 'Team accounts are managed by your workspace owner and cannot top up');
    }
    const allowedKind = row.auth_kind === 'LOCAL' || (isDuplexOfficial && row.auth_kind === 'PINCLODE');
    if (row.role !== 'USER' || !allowedKind || row.shop_id !== shopId) {
      throw new ApiFailure(403, 'SELF_SERVICE_REQUIRED', 'Recharge is available to official local users only');
    }
    return row;
  }

  private async lockedBuyer(client: WalletClient, userId: string, shopId: string | null): Promise<BuyerRow> {
    const isDuplexOfficial = this.environment.siteId === 'duplex' && shopId === null;
    const { rows: [row] } = await client.query<BuyerRow & { is_team_member?: boolean }>(
      isDuplexOfficial
        ? `SELECT u.role,u.auth_kind,u.shop_id,u.account_status,a.available_points,
             EXISTS(SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=u.id) AS is_team_member
           FROM users u LEFT JOIN point_accounts a ON a.user_id=u.id WHERE u.id=$1`
        : `SELECT u.role,u.auth_kind,u.shop_id,u.account_status,a.available_points
           FROM users u LEFT JOIN point_accounts a ON a.user_id=u.id WHERE u.id=$1`,
      [userId],
    );
    if (!row) throw new ApiFailure(401, 'AUTH_REQUIRED', 'Authentication required');
    if (isDuplexOfficial && row.is_team_member) {
      throw new ApiFailure(403, 'TEAM_MANAGED_ACCOUNT', 'Team accounts are managed by your workspace owner and cannot top up');
    }
    const allowedKind = row.auth_kind === 'LOCAL' || (isDuplexOfficial && row.auth_kind === 'PINCLODE');
    if (row.role !== 'USER' || !allowedKind || row.shop_id !== shopId) {
      throw new ApiFailure(403, 'SELF_SERVICE_REQUIRED', 'Recharge is available to official local users only');
    }
    return row;
  }

  private disabledOverview(): OwnlineRechargeOverview {
    return { enabled: false, pointsBalance: 0, rules: null, paymentMode: this.environment.values.PAYMENT_MODE };
  }

  private usableRules(rules: RechargeRules | null): rules is RechargeRules {
    return rules !== null && rules.currency === 'USD' && rules.fractionDigits === 2
      && rules.exchangeAmountMinor !== null && rules.exchangePoints !== null
      && rules.exchangeAmountMinor === rules.exchangePoints && rules.presetsMinor.length > 0;
  }

  private amountPolicy(rules: RechargeRules): RechargeRules {
    const { OWNLINE_RECHARGE_PRESETS: presets, OWNLINE_RECHARGE_MIN: min, OWNLINE_RECHARGE_MAX: max } = this.environment.values;
    const minimumMinor = Math.min(min, max) * 100, maximumMinor = Math.max(min, max) * 100;
    const presetsMinor = [...new Set(presets.map(dollars => dollars * 100))]
      .filter(amount => amount >= minimumMinor && amount <= maximumMinor).sort((a, b) => a - b);
    const test = this.environment.values.OWNLINE_RECHARGE_TEST_CENTS;
    if (test && presetsMinor.length < 12) return { ...rules, minimumMinor: test, maximumMinor, presetsMinor: [test, ...presetsMinor] };
    return { ...rules, minimumMinor, maximumMinor, presetsMinor };
  }

  private paymentAvailability(provider: PayssionProvider = this.provider): { available: boolean; mode: PaymentMode; pmId: string | null } {
    const config = this.environment.values;
    const mode = config.PAYMENT_MODE;
    // pmId stays set while the flag is off, so existing Stripe orders still match their evidence.
    if (provider instanceof StripeProvider) return { available: this.stripeOpen(), mode, pmId: provider.pmId };
    const isMock = provider instanceof MockPayssionProvider;
    if (mode === 'mock') {
      const available = isMock && this.environment.values.NODE_ENV !== 'production';
      return { available, mode, pmId: available ? 'mock' : null };
    }
    const pmId = provider instanceof EpusdtProvider ? provider.pmId : config.PAYSSION_PM_ID || null;
    const available = !isMock && pmId !== null;
    return { available, mode, pmId: available ? pmId : null };
  }

  private requireMockPay() {
    if (this.environment.values.NODE_ENV !== 'development' || this.environment.values.PAYMENT_MODE !== 'mock'
      || !(this.provider instanceof MockPayssionProvider)) {
      throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    }
  }

  private mockProvider(): MockPayssionProvider {
    if (!(this.provider instanceof MockPayssionProvider)) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return this.provider;
  }

  private async startProviderCheckout(userId: string, order: RechargeRow, payerEmail: string, provider: PayssionProvider, payerAuthKind = 'LOCAL') {
    const availability = this.paymentAvailability(provider);
    const siteId = this.environment.siteId;
    let created: { transactionId: string; redirectUrl: string; snapshot?: unknown };
    try {
      const meta = rechargeMeta(order.source_payload);
      const cardFee = order.payment_method === 'STRIPE' ? cardFeeOf(meta) : null;
      const baseInput = {
        orderId: order.order_number,
        amountMinor: providerAmountMinor(order),
        currency: 'USD' as const,
        description: siteId === 'duplex' ? 'NoonPing points recharge' : 'OwnLine points recharge',
        payerEmail,
      };
      created = provider instanceof StripeProvider
        ? await provider.create({
            ...baseInput,
            ...(cardFee && cardFee.feeMinor > 0 && providerAmountMinor(order) === cardFee.chargedMinor ? { surchargeMinor: cardFee.feeMinor } : {}),
            stripePaymentMethod: meta.stripeMethod === 'wechat_pay' ? 'wechat_pay' as const : 'card' as const,
            productName: this.stripeProductName(),
            paymentDescription: this.stripePaymentDescription(order.order_number),
            ...(meta.purpose === 'OTP' ? { returnPath: '/otp' }
              : siteId === 'duplex' && payerAuthKind === 'PINCLODE' ? { returnPath: '/agent/wallet' } : {}),
            localOrderId: order.id,
          })
        : await provider.create(baseInput);
    } catch (error) {
      const code = providerErrorCode(error);
      const definitive = code === 'PAYMENT_PROVIDER_REJECTED';
      await this.db.transaction(async client => {
        await lockPointAccount(client, userId, true, this.environment.siteId === 'duplex');
        const { rows: [current] } = await client.query<RechargeRow>(
          `SELECT ${ORDER_FIELDS} FROM recharge_orders r WHERE r.id=$1 AND r.user_id=$2 AND r.sales_storefront_id=$3 FOR UPDATE`,
          [order.id, userId, siteId]);
        if (!current || current.status === 'SUCCEEDED') return;
        await this.persistMeta(client, current, { createState: definitive ? 'FAILED' : 'UNKNOWN' }, {
          status: definitive && current.status === 'CHECKING' ? 'FAILED' : undefined, lastError: code,
        });
        if (!definitive) await this.openException(client, current, 'PAYMENT_CREATE_OUTCOME_UNKNOWN', { code });
      });
      return;
    }

    await this.db.transaction(async client => {
      await lockPointAccount(client, userId, true, this.environment.siteId === 'duplex');
      const { rows: [current] } = await client.query<RechargeRow>(
        `SELECT ${ORDER_FIELDS} FROM recharge_orders r WHERE r.id=$1 AND r.user_id=$2 AND r.sales_storefront_id=$3 FOR UPDATE`,
        [order.id, userId, siteId]);
      if (!current || current.status === 'SUCCEEDED') return;
      if (current.provider_transaction_id && current.provider_transaction_id !== created.transactionId) {
        await this.persistMeta(client, current, { createState: 'UNKNOWN' }, { lastError: 'PAYMENT_TRANSACTION_MISMATCH' });
        await this.openException(client, current, 'PAYMENT_TRANSACTION_MISMATCH', { providerTransactionId: created.transactionId });
        return;
      }
      const redirectUrl = availability.mode === 'mock'
        ? `/app/points/mock?orderId=${encodeURIComponent(current.id)}`
        : created.redirectUrl;
      await this.persistMeta(client, current, {
        providerMode: availability.mode,
        pmId: availability.pmId,
        providerTransactionId: created.transactionId,
        redirectUrl,
        ...(created.snapshot ? { gateway: created.snapshot } : {}),
        createState: 'CREATED',
        providerState: availability.mode === 'mock' ? 'pending' : rechargeMeta(current.source_payload).providerState ?? null,
        ...(availability.mode === 'mock' ? { mockState: 'pending' as const } : {}),
      }, { providerTransactionId: created.transactionId, status: current.status === 'CHECKING' ? 'PENDING' : undefined, clearError: true });
    });
  }

  private async queryGateway(order: RechargeRow): Promise<GatewayObservation> {
    try {
      const transactionId = await this.restoreOrFindTransaction(order);
      const provider = await this.orderProvider(order.source_payload);
      if (!transactionId) throw new ApiFailure(409, 'PAYMENT_TRANSACTION_UNAVAILABLE', 'Payment transaction is not available');
      this.restoreMock(order);
      const transaction = await provider.details({ transactionId, orderId: order.order_number, amountMinor: providerAmountMinor(order) });
      return { transactionId, provider, transaction };
    } catch (error) { return { error }; }
  }

  private async observeByRefresh(userId: string, orderId: string) {
    const snapshot = await this.readOrder(userId, orderId);
    // A settled order is final here; later Stripe refunds/disputes arrive only as signed webhooks.
    if (snapshot.status === 'SUCCEEDED' && VERIFIED_METHODS.includes(snapshot.payment_method ?? '')) return;
    // Do gateway I/O before locking the wallet. A previously verified payment needs only local settlement.
    const observed = hasVerifiedUncreditedPayment(snapshot) ? null : await this.queryGateway(snapshot);
    const siteId = this.environment.siteId;
    const outcome = await this.db.transaction(async client => {
      const account = await lockPointAccount(client, userId, true, siteId === 'duplex');
      const { rows: [order] } = await client.query<RechargeRow>(
        `SELECT ${ORDER_FIELDS} FROM recharge_orders r WHERE r.id=$1 AND r.user_id=$2 AND r.sales_storefront_id=$3 FOR UPDATE`,
        [orderId, userId, siteId]);
      if (!order || account.user_id !== order.user_id) throw new ApiFailure(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
      if (hasVerifiedUncreditedPayment(order)) {
        return this.creditConfirmedPayment(client, order, order.provider_transaction_id);
      }
      if (!observed) return;
      if ('error' in observed) { await this.markProviderUnavailable(client, order, observed.error); return; }
      return this.applyObservation(client, order, observed.transaction, null, observed.transactionId, observed.provider);
    });
    if (outcome?.transition) await this.recordTransition(userId, orderId, outcome.transition);
  }

  private async restoreOrFindTransaction(order: RechargeRow): Promise<string | null> {
    const existing = order.provider_transaction_id ?? rechargeMeta(order.source_payload).providerTransactionId ?? null;
    if (this.provider instanceof MockPayssionProvider && this.environment.values.PAYMENT_MODE !== 'real') {
      const restored = this.provider.restore({ orderId: order.order_number, transactionId: existing ?? undefined,
        amountMinor: order.amount_minor, state: mockState(rechargeMeta(order.source_payload).mockState) });
      return restored.transactionId;
    }
    return existing;
  }

  private restoreMock(order: RechargeRow) {
    if (!(this.provider instanceof MockPayssionProvider) || this.environment.values.PAYMENT_MODE === 'real') return;
    this.provider.restore({ orderId: order.order_number,
      transactionId: order.provider_transaction_id ?? rechargeMeta(order.source_payload).providerTransactionId ?? undefined,
      amountMinor: order.amount_minor, state: mockState(rechargeMeta(order.source_payload).mockState) });
  }

  private matchesObservation(order: RechargeRow, transaction: PayssionTransaction, expectedTransactionId: string, provider: PayssionProvider): boolean {
    return transaction.transactionId === expectedTransactionId
      && transaction.pmId === this.paymentAvailability(provider).pmId
      && (order.provider_transaction_id === null || order.provider_transaction_id === transaction.transactionId)
      && transaction.orderId === order.order_number
      // Card orders: Stripe's amount_total must equal the stored charged total (credit + surcharge).
      && transaction.amountMinor === providerAmountMinor(order) && transaction.currency === 'USD'
      && order.currency === 'USD' && order.fraction_digits === 2;
  }

  private async applyObservation(client: WalletClient, order: RechargeRow, transaction: PayssionTransaction,
    notificationState: string | null, expectedTransactionId: string, provider: PayssionProvider): Promise<ObservationOutcome> {
    const unsignedEpusdt = notificationState === null && provider instanceof EpusdtProvider;
    const state = unsignedEpusdt && transaction.state === 'completed' ? 'paid_awaiting_callback' : transaction.state;
    if (unsignedEpusdt && (order.paid_at !== null || (rechargeMeta(order.source_payload).providerState === 'paid_awaiting_callback'
      && state !== 'paid_awaiting_callback'))) return { status: order.status };
    const notificationPatch = notificationState === null ? {} : { lastNotificationState: notificationState };
    if (!this.matchesObservation(order, transaction, expectedTransactionId, provider)) {
      const code = 'PAYMENT_EVIDENCE_MISMATCH';
      await this.persistMeta(client, order, { providerState: state, ...notificationPatch }, { lastError: code });
      await this.openException(client, order, code, { transactionId: transaction.transactionId, orderId: transaction.orderId,
        pmId: transaction.pmId, amountMinor: transaction.amountMinor, expectedAmountMinor: providerAmountMinor(order),
        currency: transaction.currency, state: transaction.state });
      return { status: order.status };
    }
    // Stripe async methods (e.g. WeChat Pay): once async_payment_failed marks the order FAILED, the Checkout Session
    // itself remains status=complete + payment_status=unpaid. Keep FAILED/failed instead of regressing to paid_awaiting_callback.
    if (provider instanceof StripeProvider && order.status === 'FAILED' && state === 'paid_awaiting_callback') {
      return { status: order.status };
    }

    let updated = await this.persistMeta(client, order, {
      providerTransactionId: transaction.transactionId,
      pmId: transaction.pmId,
      providerState: state,
      ...notificationPatch,
    }, { providerTransactionId: transaction.transactionId, clearError: true });

    if (order.status === 'SUCCEEDED') {
      if (state !== 'completed') {
        const code = isManualProviderState(state) ? `PAYMENT_${state.toUpperCase()}` : 'PAYMENT_STATE_AFTER_SUCCESS';
        await this.persistMeta(client, updated, {}, { lastError: code });
        await this.openException(client, order, code, {
          transactionId: transaction.transactionId, state: transaction.state, notificationState,
          amountMinor: transaction.amountMinor, currency: transaction.currency,
        });
      }
      return { status: 'SUCCEEDED' };
    }

    if (state === 'completed') {
      if (order.status === 'CANCELLED') {
        updated = await this.persistMeta(client, updated, { paidAfterCancel: true }, { status: 'EXPIRED' });
      }
      if (!isAwaitingPayment(updated) && updated.status !== 'EXPIRED' && updated.status !== 'PAID_UNCREDITED') {
        const code = 'PAYMENT_COMPLETED_FOR_CLOSED_ORDER';
        await this.persistMeta(client, updated, {}, { lastError: code });
        await this.openException(client, order, code, { transactionId: transaction.transactionId, state: transaction.state,
          notificationState, status: order.status });
        return { status: order.status };
      }
      return this.creditConfirmedPayment(client, updated, transaction.transactionId);
    }

    if (isManualProviderState(state)) {
      const kind = `PAYMENT_${state.toUpperCase()}`;
      await this.persistMeta(client, updated, {}, { lastError: kind });
      await this.openException(client, order, kind, { transactionId: transaction.transactionId, state: transaction.state,
        notificationState, amountMinor: transaction.amountMinor, currency: transaction.currency });
      return { status: order.status };
    }

    if (state === 'failed') {
      const nextStatus = isAwaitingPayment(order) ? 'FAILED' : undefined;
      await this.persistMeta(client, updated, {}, { status: nextStatus, clearError: true });
      return { status: nextStatus ?? order.status };
    }

    if (state === 'pending' || state === 'paid_awaiting_callback') {
      const nextStatus = order.status === 'CHECKING' ? 'PENDING' : undefined;
      await this.persistMeta(client, updated, {}, { status: nextStatus, clearError: true });
      return { status: nextStatus ?? order.status };
    }

    if (state === 'expired') {
      const nextStatus = isAwaitingPayment(order) ? 'EXPIRED' : undefined;
      await this.persistMeta(client, updated, {}, { status: nextStatus, clearError: true });
      return nextStatus ? { status: nextStatus, transition: 'timeout' } : { status: order.status };
    }

    const code = 'PAYMENT_STATE_REQUIRES_REVIEW';
    await this.persistMeta(client, updated, {}, { lastError: code });
    await this.openException(client, order, code, { transactionId: transaction.transactionId, state: transaction.state,
      notificationState, amountMinor: transaction.amountMinor, currency: transaction.currency });
    return { status: order.status };
  }

  private async creditConfirmedPayment(client: WalletClient, order: RechargeRow, transactionId: string): Promise<ObservationOutcome> {
    if (rechargeMeta(order.source_payload).providerState !== 'completed') {
      await this.persistMeta(client, order, { providerState: 'completed' });
    }
    const credited = await this.recharge.creditVerifiedInTransaction(client, order.id, {
      providerTransactionId: transactionId,
      amountMinor: order.amount_minor,
      currency: order.currency,
      paidAt: order.paid_at?.toISOString(),
    });
    if (credited.status !== 'SUCCEEDED' || credited.idempotent) return { status: credited.status };
    // One-time card orders already buy a specific order; a first-top-up bonus would leave spendable balance behind.
    if (rechargeMeta(order.source_payload).purpose !== 'OTP') await grantFirstTopup(client, order.id, this.environment.siteId === 'duplex');
    return { status: credited.status, transition: 'paid' };
  }

  private async recordTransition(userId: string, orderId: string, transition: RechargeTransition) {
    const options = { key: orderId, origin: { event: 'recharge_create' as const, key: orderId } };
    if (transition !== 'paid') {
      await this.analytics.record('recharge_cancel', userId, { reason: transition }, options);
      return;
    }
    try {
      const { rows: [payment] } = await this.db.query<{ amount: number; is_first: boolean; bonus: number; provider: string }>(`
        SELECT r.amount_minor::float8 AS amount, lower(r.payment_method) AS provider, NOT EXISTS (
          SELECT 1 FROM point_ledger earlier WHERE earlier.user_id=r.user_id
            AND earlier.type='RECHARGE' AND earlier.sequence<credit.sequence
        ) AS is_first, COALESCE(g.points,0) AS bonus
        FROM recharge_orders r JOIN point_ledger credit ON credit.id=r.points_ledger_id
        LEFT JOIN ownline_campaign_grants g ON g.kind='FIRST_TOPUP' AND g.subject_id=r.user_id
          AND g.source_id=r.id AND g.ledger_id IS NOT NULL
        WHERE r.id=$1 AND r.user_id=$2 AND r.sales_storefront_id=$3 AND r.status='SUCCEEDED'`, [orderId, userId, this.environment.siteId]);
      if (payment) await this.analytics.record('recharge_paid', userId, payment, options);
    } catch (error) {
      console.error('OwnLine recharge analytics failed', { type: error instanceof Error ? error.name : 'unknown' });
    }
  }

  private async markProviderUnavailable(client: WalletClient, order: RechargeRow, error: unknown) {
    if (order.paid_at !== null) return;
    const code = providerErrorCode(error);
    await this.persistMeta(client, order, {}, {
      status: order.status === 'PENDING' ? 'CHECKING' : undefined, lastError: code,
    });
  }

  private async persistMeta(client: WalletClient, row: RechargeRow, patch: Record<string, unknown>, options: {
    providerTransactionId?: string;
    status?: string;
    lastError?: string;
    clearError?: boolean;
  } = {}) {
    const sourcePayload = JSON.stringify(mergePayload(row.source_payload, patch));
    const { rows: [updated] } = await client.query<RechargeRow>(`UPDATE recharge_orders r SET
      source_payload=$2::jsonb,
      provider_transaction_id=COALESCE($3,r.provider_transaction_id),
      status=COALESCE($4,r.status),
      last_error=CASE WHEN $5::boolean THEN NULL WHEN $6::text IS NOT NULL THEN $6 ELSE r.last_error END
      WHERE r.id=$1 RETURNING ${ORDER_FIELDS.replaceAll('r.', '')}`,
    [row.id, sourcePayload, options.providerTransactionId ?? null, options.status ?? null, options.clearError ?? false, options.lastError ?? null]);
    return updated!;
  }

  private async openException(client: WalletClient, order: RechargeRow, kind: string, details: Record<string, unknown>) {
    await client.query(`INSERT INTO point_exceptions(user_id,recharge_order_id,kind,details)
      SELECT $1,$2,$3,$4::jsonb WHERE NOT EXISTS(SELECT 1 FROM point_exceptions
        WHERE user_id=$1 AND recharge_order_id=$2 AND kind=$3 AND status='OPEN')`,
    [order.user_id, order.id, kind, JSON.stringify(details)]);
  }
}
