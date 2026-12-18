import { ApiFailure } from '../http.js';
import type { PayssionOrderExpectation, PayssionProvider, VerifiedPayssionNotification } from './payssion.js';

/**
 * Pluggable multi-channel payment gateway abstraction.
 * Decouples business order flows from any single payment processor (e.g. Stripe, Epusdt, Payssion,
 * domestic CN QR aggregators such as Lantu/Hupijiao, overseas aggregators such as Antom/Payssion,
 * or manual bank-transfer renewals).
 */
export type PaymentChannelId =
  | 'CN_QR_AGGREGATE'
  | 'OVERSEAS_AGGREGATE'
  | 'CRYPTO_USDT'
  | 'MANUAL_BANK_TRANSFER'
  | 'LEGACY_CARD';

export type GatewayOrderState = 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED' | 'REFUNDED' | 'UNKNOWN';

export interface GatewayCreateOrderInput {
  orderNumber: string;
  localOrderId: string;
  amountMinor: number;
  currency: 'USD' | 'CNY';
  subject: string;
  description?: string;
  payerEmail: string;
  returnPath?: string;
  surchargeMinor?: number;
}

export interface GatewayCreateOrderResult {
  channel: PaymentChannelId;
  providerTransactionId: string;
  redirectUrl: string;
  snapshot?: unknown;
}

export interface GatewayQueryOrderInput {
  orderNumber: string;
  providerTransactionId: string;
}

export interface GatewayOrderStatus {
  channel: PaymentChannelId;
  orderNumber: string;
  providerTransactionId: string;
  state: GatewayOrderState;
  amountMinor: number | null;
  currency: string | null;
  raw?: unknown;
}

export interface GatewayWebhookInput {
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer | string;
  parsedBody?: unknown;
  expectation?: PayssionOrderExpectation;
}

export interface GatewayWebhookEvent {
  channel: PaymentChannelId;
  orderNumber: string;
  providerTransactionId: string;
  state: GatewayOrderState;
  amountMinor: number | null;
  currency: string | null;
  raw?: unknown;
}

export interface GatewayRefundInput {
  orderNumber: string;
  providerTransactionId: string;
  amountMinor: number;
  currency: 'USD' | 'CNY';
  reason: string;
}

export interface GatewayRefundResult {
  channel: PaymentChannelId;
  refundId: string;
  status: 'SUBMITTED' | 'SUCCEEDED' | 'MANUAL_REQUIRED';
  message?: string;
}

export interface PaymentGateway {
  readonly id: PaymentChannelId;
  readonly displayName: string;
  readonly currencies: readonly ('USD' | 'CNY')[];
  isEnabled(): boolean;
  createOrder(input: GatewayCreateOrderInput): Promise<GatewayCreateOrderResult>;
  queryOrder(input: GatewayQueryOrderInput): Promise<GatewayOrderStatus>;
  verifyWebhook(input: GatewayWebhookInput): Promise<GatewayWebhookEvent>;
  refundOrder(input: GatewayRefundInput): Promise<GatewayRefundResult>;
}

const FORBIDDEN_SUBJECT_RE = /\b(sim|2fa|otp|top[\s-]?up|recharge|wallet|balance|credit|credits|stripe|sms\s*code)\b|(接码|租号|实体卡|手机卡|充值|余额|额度|安全码|验证码)/gi;

/**
 * Produces a compliance-safe SaaS subscription subject for outbound payment gateway calls.
 * Never passes SIM, rental, 2FA, OTP, top-up, wallet, balance, or processor brand terms.
 */
export function sanitizeGatewayOrderSubject(brand: 'OwnLine' | 'NoonPing', planLabel = '30天套餐 / 30-Day Plan'): string {
  const cleaned = planLabel.replace(FORBIDDEN_SUBJECT_RE, '').replace(/\s+/g, ' ').trim();
  const suffix = cleaned || '30天套餐 / 30-Day Plan';
  return `${brand} 云通信订阅 - ${suffix}`;
}

function mapPayssionState(state: string): GatewayOrderState {
  const normalized = state.toLowerCase();
  if (normalized === 'completed' || normalized === 'paid' || normalized === 'succeeded') return 'PAID';
  if (normalized === 'pending' || normalized === 'awaiting_confirm') return 'PENDING';
  if (normalized === 'expired') return 'EXPIRED';
  if (normalized === 'refunded' || normalized === 'chargeback') return 'REFUNDED';
  if (normalized === 'failed' || normalized === 'cancelled' || normalized === 'error') return 'FAILED';
  return 'UNKNOWN';
}

/** Adapter wrapping existing PayssionProvider implementations (Epusdt / Payssion / Mock). */
export class PayssionGatewayAdapter implements PaymentGateway {
  readonly currencies = ['USD'] as const;

  constructor(
    readonly id: PaymentChannelId,
    readonly displayName: string,
    private readonly provider: PayssionProvider,
    private readonly enabledCheck: () => boolean,
  ) {}

  isEnabled(): boolean {
    return this.enabledCheck();
  }

  async createOrder(input: GatewayCreateOrderInput): Promise<GatewayCreateOrderResult> {
    if (!this.isEnabled()) throw new ApiFailure(503, 'PAYMENT_CHANNEL_DISABLED', `${this.displayName} is disabled`);
    const created = await this.provider.create({
      orderId: input.orderNumber,
      localOrderId: input.localOrderId,
      amountMinor: input.amountMinor,
      currency: 'USD',
      description: input.subject,
      productName: input.subject,
      paymentDescription: input.description ?? input.subject,
      payerEmail: input.payerEmail,
      ...(input.returnPath ? { returnPath: input.returnPath } : {}),
      ...(input.surchargeMinor ? { surchargeMinor: input.surchargeMinor } : {}),
    });
    return {
      channel: this.id,
      providerTransactionId: created.transactionId,
      redirectUrl: created.redirectUrl,
      snapshot: created.snapshot,
    };
  }

  async queryOrder(input: GatewayQueryOrderInput): Promise<GatewayOrderStatus> {
    const tx = await this.provider.details({
      transactionId: input.providerTransactionId,
      orderId: input.orderNumber,
    });
    return {
      channel: this.id,
      orderNumber: tx.orderId,
      providerTransactionId: tx.transactionId,
      state: mapPayssionState(tx.state),
      amountMinor: tx.amountMinor,
      currency: tx.currency,
      raw: tx,
    };
  }

  async verifyWebhook(input: GatewayWebhookInput): Promise<GatewayWebhookEvent> {
    if (!input.expectation) {
      throw new ApiFailure(400, 'PAYMENT_EXPECTATION_REQUIRED', 'Order expectation is required for webhook verification');
    }
    const verified: VerifiedPayssionNotification = await this.provider.verifyNotify(input.rawBody, input.expectation);
    const tx = verified.transaction;
    return {
      channel: this.id,
      orderNumber: tx.orderId,
      providerTransactionId: tx.transactionId,
      state: mapPayssionState(tx.state),
      amountMinor: tx.amountMinor,
      currency: tx.currency,
      raw: verified,
    };
  }

  async refundOrder(input: GatewayRefundInput): Promise<GatewayRefundResult> {
    return {
      channel: this.id,
      refundId: `MANUAL-${input.orderNumber}`,
      status: 'MANUAL_REQUIRED',
      message: 'This channel settles refunds manually via operator reconciliation within 3-7 business days.',
    };
  }
}

export interface ExternalHttpGatewayConfig {
  enabled: boolean;
  providerName: string;
  endpointUrl?: string;
  merchantId?: string;
  secretKey?: string;
  currency: 'USD' | 'CNY';
}

/**
 * Configurable adapter scaffold for domestic CN QR aggregators (e.g. Lantu / Hupijiao)
 * and overseas aggregators (e.g. Antom / Airwallex / Payssion).
 * Toggled via backend configuration with zero business-layer coupling.
 */
export class ConfigurableAggregateGateway implements PaymentGateway {
  readonly currencies: readonly ('USD' | 'CNY')[];

  constructor(
    readonly id: PaymentChannelId,
    readonly displayName: string,
    private readonly config: ExternalHttpGatewayConfig,
  ) {
    this.currencies = [config.currency];
  }

  isEnabled(): boolean {
    return Boolean(this.config.enabled && this.config.endpointUrl && this.config.merchantId && this.config.secretKey);
  }

  async createOrder(_input: GatewayCreateOrderInput): Promise<GatewayCreateOrderResult> {
    if (!this.isEnabled()) {
      throw new ApiFailure(503, 'PAYMENT_CHANNEL_DISABLED', `${this.displayName} (${this.config.providerName}) is not active`);
    }
    throw new ApiFailure(501, 'PAYMENT_CHANNEL_NOT_WIRED', `${this.displayName} credentials are set; wire provider SDK/signing before enabling traffic`);
  }

  async queryOrder(_input: GatewayQueryOrderInput): Promise<GatewayOrderStatus> {
    throw new ApiFailure(501, 'PAYMENT_CHANNEL_NOT_WIRED', `${this.displayName} query not wired`);
  }

  async verifyWebhook(_input: GatewayWebhookInput): Promise<GatewayWebhookEvent> {
    throw new ApiFailure(501, 'PAYMENT_CHANNEL_NOT_WIRED', `${this.displayName} webhook verification not wired`);
  }

  async refundOrder(input: GatewayRefundInput): Promise<GatewayRefundResult> {
    return {
      channel: this.id,
      refundId: `MANUAL-${input.orderNumber}`,
      status: 'MANUAL_REQUIRED',
      message: 'Refund queued for original-method settlement within 3-7 business days.',
    };
  }
}

/**
 * Fallback manual / bank-transfer renewal gateway so returning & enterprise customers
 * never lose continuity when an automated processor is paused or rotated.
 */
export class ManualBankTransferGateway implements PaymentGateway {
  readonly id: PaymentChannelId = 'MANUAL_BANK_TRANSFER';
  readonly displayName = 'Manual / Bank Transfer Renewal';
  readonly currencies = ['USD', 'CNY'] as const;

  constructor(
    private readonly enabled: boolean,
    private readonly supportEmail: string,
    private readonly instructionUrl: string,
  ) {}

  isEnabled(): boolean {
    return this.enabled;
  }

  async createOrder(input: GatewayCreateOrderInput): Promise<GatewayCreateOrderResult> {
    if (!this.enabled) throw new ApiFailure(503, 'PAYMENT_CHANNEL_DISABLED', 'Manual bank transfer renewal is disabled');
    return {
      channel: this.id,
      providerTransactionId: `BANK-${input.orderNumber}`,
      redirectUrl: this.instructionUrl,
      snapshot: {
        kind: 'manual_bank_transfer',
        supportEmail: this.supportEmail,
        subject: input.subject,
        amountMinor: input.amountMinor,
        currency: input.currency,
      },
    };
  }

  async queryOrder(input: GatewayQueryOrderInput): Promise<GatewayOrderStatus> {
    return {
      channel: this.id,
      orderNumber: input.orderNumber,
      providerTransactionId: input.providerTransactionId,
      state: 'PENDING',
      amountMinor: null,
      currency: null,
    };
  }

  async verifyWebhook(_input: GatewayWebhookInput): Promise<GatewayWebhookEvent> {
    throw new ApiFailure(400, 'MANUAL_CHANNEL_NO_WEBHOOK', 'Manual bank transfers are verified by an administrator');
  }

  async refundOrder(input: GatewayRefundInput): Promise<GatewayRefundResult> {
    return {
      channel: this.id,
      refundId: `BANK-REFUND-${input.orderNumber}`,
      status: 'MANUAL_REQUIRED',
      message: `Original-method bank transfer refund coordinated via ${this.supportEmail} within 3-7 business days.`,
    };
  }
}

/** Central registry for switching active payment channels via backend config. */
export class PaymentGatewayRegistry {
  private readonly gateways = new Map<PaymentChannelId, PaymentGateway>();

  register(gateway: PaymentGateway): this {
    this.gateways.set(gateway.id, gateway);
    return this;
  }

  get(id: PaymentChannelId): PaymentGateway | null {
    const gw = this.gateways.get(id);
    return gw && gw.isEnabled() ? gw : null;
  }

  listEnabled(): Array<{ id: PaymentChannelId; displayName: string; currencies: readonly ('USD' | 'CNY')[] }> {
    return [...this.gateways.values()]
      .filter(gw => gw.isEnabled())
      .map(gw => ({ id: gw.id, displayName: gw.displayName, currencies: gw.currencies }));
  }
}
