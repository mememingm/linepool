import { Body, Controller, Get, Headers, Injectable, Optional, Param, Post, Req, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import {
  ownlineOtpOrderInputSchema, type OwnlineOtpCheckout, type OwnlineOtpOrderInput, type OwnlineRechargeOrder,
} from '@linepool/contracts/ownline';
import type { User } from '@linepool/contracts';
import { Authentication } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { safeErrorDetails } from '../error-summary.js';
import { userScopeOf } from '../shop-scope.js';
import { idempotencyKey } from './commerce-common.js';
import { OwnlineOtp } from './otp.js';
import { OwnlineRecharge } from './recharge.js';
import { ownlineScopeOf } from './scope.js';

type IntentRow = { id: string; user_id: string; recharge_id: string; platform_id: string; points: number; quote_version: number;
  status: 'PENDING' | 'ORDERED' | 'FAILED'; order_id: string | null; failure_code: string | null; recharge_status: string };

/**
 * One-time code checkout (migration 080). The buyer is signed in (on /otp by email code). With
 * enough balance it buys at once; otherwise it opens a recharge for exactly the price (whatever payment provider the
 * recharge flow uses) and records an intent. When the recharge is credited the intent places the order; a sold-out
 * platform or a raised price leaves the money in the wallet for the buyer to choose again.
 */
@Injectable()
export class OwnlineOtpIntents {
  constructor(private readonly db: Database, private readonly otp: OwnlineOtp) {}

  async read(userId: string, intentId: string) {
    const { rows: [row] } = await this.db.query<IntentRow>(`SELECT i.*,r.status AS recharge_status FROM ownline_otp_intents i
      JOIN recharge_orders r ON r.id=i.recharge_id WHERE (i.id=$1 OR i.recharge_id=$1) AND i.user_id=$2`, [intentId, userId]);
    if (!row) throw new ApiFailure(404, 'OTP_ORDER_NOT_FOUND', 'Checkout not found');
    return row;
  }

  /** Places the order of a credited intent (idempotent: the order key is derived from the intent). */
  async fulfil(intent: IntentRow): Promise<IntentRow> {
    if (intent.status !== 'PENDING') return intent;
    if (['FAILED', 'EXPIRED', 'CANCELLED', 'REFUNDED'].includes(intent.recharge_status)) {
      await this.db.query(`UPDATE ownline_otp_intents SET status='FAILED',failure_code='PAYMENT_NOT_COMPLETED',updated_at=now()
        WHERE id=$1 AND status='PENDING'`, [intent.id]);
      return { ...intent, status: 'FAILED', failure_code: 'PAYMENT_NOT_COMPLETED' };
    }
    if (intent.recharge_status !== 'SUCCEEDED') return intent;
    const { rows: [platform] } = await this.db.query<{ version: number; points_price: number }>(
      'SELECT version,points_price FROM ownline_otp_platforms WHERE id=$1 AND enabled', [intent.platform_id]);
    try {
      // A later price change does not cancel a paid purchase unless it now costs more than was paid.
      if (!platform) throw new ApiFailure(409, 'OTP_PLATFORM_UNAVAILABLE', 'Platform paused');
      if (platform.points_price > intent.points) throw new ApiFailure(409, 'PRICE_CHANGED', 'Price changed');
      const order = await this.otp.create(intent.user_id, { platformId: intent.platform_id, quoteVersion: platform.version },
        `otp-intent:${intent.id}`);
      await this.db.query(`UPDATE ownline_otp_intents SET status='ORDERED',order_id=$2,updated_at=now() WHERE id=$1 AND status='PENDING'`,
        [intent.id, order.id]);
      return { ...intent, status: 'ORDERED', order_id: order.id };
    } catch (error) {
      if (!(error instanceof ApiFailure) || error.getStatus() !== 409) throw error;
      const response = error.getResponse();
      const body = typeof response === 'object' && response !== null && 'error' in response ? response.error : null;
      const code = typeof body === 'object' && body !== null && 'code' in body && typeof body.code === 'string'
        ? body.code : 'OTP_UNAVAILABLE';
      // Refund placeholder: card payments for a failed one-time order are not refunded yet; the paid amount stays in
      // the wallet. This is the branch where the Stripe refund will run once the refund flow is implemented.
      await this.db.query(`UPDATE ownline_otp_intents SET status='FAILED',failure_code=$2,updated_at=now() WHERE id=$1 AND status='PENDING'`,
        [intent.id, code]);
      return { ...intent, status: 'FAILED', failure_code: code };
    }
  }

  /** Worker: intents whose recharge was credited (or ended) while nobody watched the page. */
  async sweep(limit = 50) {
    const { rows } = await this.db.query<IntentRow>(`SELECT i.*,r.status AS recharge_status FROM ownline_otp_intents i
      JOIN recharge_orders r ON r.id=i.recharge_id
      WHERE i.status='PENDING' AND r.status IN ('SUCCEEDED','FAILED','EXPIRED','CANCELLED','REFUNDED') ORDER BY i.created_at LIMIT $1`, [limit]);
    for (const row of rows) {
      try { await this.fulfil(row); } catch (error) { console.error('OwnLine one-time intent failed', { intentId: row.id, ...safeErrorDetails(error) }); }
    }
  }
}

@Injectable()
export class OwnlineOtpIntentSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;
  constructor(private readonly environment: Environment, private readonly intents: OwnlineOtpIntents) {}
  onApplicationBootstrap() {
    if (!this.environment.isWorker || this.environment.siteId !== 'ownline') return;
    this.timer = setInterval(() => this.tick(), 15000);
    this.timer.unref();
  }
  private tick() {
    if (this.running) return;
    this.running = this.intents.sweep().catch(error => console.error('OwnLine one-time intent sweep failed', safeErrorDetails(error)))
      .finally(() => { this.running = undefined; });
  }
  async onModuleDestroy() { clearInterval(this.timer); await this.running; }
}

@Controller('ownline/otp/checkout')
export class OwnlineOtpCheckoutController {
  constructor(private readonly db: Database, private readonly auth: Authentication, private readonly otp: OwnlineOtp,
    private readonly intents: OwnlineOtpIntents, @Optional() private readonly recharge?: OwnlineRecharge) {}

  /** The signed-in buyer. Guests were retired 2026-12-01: /otp signs the visitor in by email code first. */
  private async buyer(request: Request): Promise<User> {
    const session = await this.auth.getSession(request);
    if (!session) throw new ApiFailure(401, 'UNAUTHENTICATED', 'Login is required');
    if (session.user.authKind !== 'LOCAL' || session.user.role !== 'USER') {
      throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'Please use a buyer account for this site');
    }
    return session.user;
  }

  private async view(userId: string, intent: IntentRow, request: Request, recharge?: OwnlineRechargeOrder): Promise<OwnlineOtpCheckout> {
    const order = intent.order_id ? await this.otp.detail(userId, intent.order_id) : null;
    const payment = recharge ?? (this.recharge && intent.status === 'PENDING'
      ? await this.recharge.detail(userId, ownlineScopeOf(request), userScopeOf(request)!, intent.recharge_id) : null);
    return { kind: order ? 'ORDER' : 'PAYMENT', intentId: intent.id, status: intent.status, failureCode: intent.failure_code,
      order, recharge: payment ?? null };
  }

  @Post()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async start(@Req() request: Request,
    @Body(new SchemaPipe(ownlineOtpOrderInputSchema)) input: OwnlineOtpOrderInput, @Headers('idempotency-key') rawKey: string) {
    const key = idempotencyKey(rawKey);
    if (!this.recharge) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const user = await this.buyer(request);
    const { rows: [prior] } = await this.db.query<IntentRow>(`SELECT i.*,r.status AS recharge_status FROM ownline_otp_intents i
      JOIN recharge_orders r ON r.id=i.recharge_id WHERE i.user_id=$1 AND i.idempotency_key=$2`, [user.id, key]);
    if (prior) return { data: await this.view(user.id, prior, request) };
    const { rows: [state] } = await this.db.query<{ balance: number; price: number | null; version: number | null; ordered: string | null }>(
      `SELECT a.available_points AS balance,p.points_price AS price,p.version,
        (SELECT o.id FROM orders o WHERE o.user_id=$1 AND o.idempotency_key=$3) AS ordered
        FROM point_accounts a LEFT JOIN ownline_otp_platforms p ON p.id=$2 AND p.enabled WHERE a.user_id=$1`,
      [user.id, input.platformId, key]);
    if (!state?.price || !state.version) throw new ApiFailure(409, 'OTP_PLATFORM_UNAVAILABLE', 'This platform is not on sale');
    const stripeChoice = input.paymentMethod === 'STRIPE' || input.paymentMethod === 'WECHAT_PAY' ? input.paymentMethod : null;
    const useStripe = stripeChoice !== null;
    // Enough balance: buy right away, as the console does. A Stripe order (card / WeChat Pay) always pays for this
    // specific order, even when the wallet could cover it.
    if (state.ordered || (!useStripe && state.balance >= state.price)) {
      const order = await this.otp.create(user.id, input, key);
      return { data: { kind: 'ORDER', intentId: null, status: 'ORDERED', failureCode: null, order, recharge: null } satisfies OwnlineOtpCheckout };
    }
    if (state.version !== input.quoteVersion) throw new ApiFailure(409, 'PRICE_CHANGED', 'Price changed; request a current quote');
    // Reuse an unexpired pending USDT payment for the same platform and price instead of creating duplicate unpaid orders.
    if (!useStripe) {
      const { rows: [reusable] } = await this.db.query<IntentRow>(`SELECT i.*,r.status AS recharge_status
        FROM ownline_otp_intents i JOIN recharge_orders r ON r.id=i.recharge_id
        WHERE i.user_id=$1 AND i.platform_id=$2 AND i.points=$3 AND i.status='PENDING'
          AND r.status='PENDING' AND r.payment_method<>'STRIPE'
          AND (r.expires_at IS NULL OR r.expires_at>now()+interval '2 minutes')
        ORDER BY i.created_at DESC LIMIT 1`, [user.id, input.platformId, state.price]);
      if (reusable) return { data: await this.view(user.id, reusable, request) };
    }
    const recharge = await this.recharge.createOrder(user.id, ownlineScopeOf(request), userScopeOf(request)!,
      { amountMinor: state.price, idempotencyKey: `otp:${key}`, ...(stripeChoice ? { paymentMethod: stripeChoice } : {}) },
      { exactAmount: true, purpose: 'OTP' });
    const { rows: [intent] } = await this.db.query<IntentRow>(`INSERT INTO ownline_otp_intents
        (user_id,idempotency_key,recharge_id,platform_id,points,quote_version) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(user_id,idempotency_key) DO UPDATE SET updated_at=ownline_otp_intents.updated_at
      RETURNING *,$7::text AS recharge_status`,
    [user.id, key, recharge.id, input.platformId, state.price, state.version, 'PENDING']);
    return { data: await this.view(user.id, intent!, request, recharge) };
  }

  @Get('legacy')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async legacy(@Req() request: Request) {
    const userId = await this.auth.getLegacyOtpGuest(request);
    if (!userId) return { data: null };
    const { rows: [intent] } = await this.db.query<{ id: string }>(
      `SELECT id FROM ownline_otp_intents WHERE user_id=$1 AND status IN ('PENDING','ORDERED')
       ORDER BY (status='PENDING') DESC, created_at DESC LIMIT 1`, [userId],
    );
    return { data: { intentId: intent?.id ?? null } };
  }

  /** Polled by the payment page: re-checks the payment and places the order as soon as the money lands. */
  @Get(':id')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async status(@Req() request: Request, @Param('id', new SchemaPipe(z.string().uuid())) id: string) {
    const userId = (await this.auth.getSession(request))?.user.id ?? await this.auth.getLegacyOtpGuest(request);
    if (!userId) throw new ApiFailure(401, 'UNAUTHENTICATED', 'Login is required');
    let intent = await this.intents.read(userId, id);
    if (intent.status === 'PENDING' && this.recharge && intent.recharge_status !== 'SUCCEEDED') {
      try { await this.recharge.refresh(userId, ownlineScopeOf(request), userScopeOf(request)!, intent.recharge_id); }
      catch { /* the gateway may be slow; the next poll or the payment callback catches up */ }
      intent = await this.intents.read(userId, id);
    }
    intent = await this.intents.fulfil(intent);
    return { data: await this.view(userId, intent, request) };
  }
}
