import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { PayssionNotificationRequest } from '../payment/notification-body.js';
import {
  ownlineAdminRechargeQuerySchema,
  ownlineAdminRechargeResolveInputSchema,
  ownlineRechargeCreateInputSchema,
  ownlineRechargeMockPayInputSchema,
  ownlineRechargeOrderIdSchema,
  ownlineRechargeQuerySchema,
  type OwnlineAdminRechargeQuery,
  type OwnlineAdminRechargeResolveInput,
  type OwnlineRechargeCreateInput,
  type OwnlineRechargeMockPayInput,
  type OwnlineRechargeQuery,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { ApiFailure, SchemaPipe, SignedWebhook } from '../http.js';
import { ownlineScopeOf } from './scope.js';
import { OwnlineRecharge } from './recharge.js';
import { userScopeOf } from '../shop-scope.js';

const orderIdPipe = new SchemaPipe(ownlineRechargeOrderIdSchema);

@Controller('ownline/recharge')
@UseGuards(SessionGuard)
export class OwnlineRechargeController {
  constructor(private readonly recharges: OwnlineRecharge) {}

  @Get()
  async overview(@Req() request: SessionRequest) {
    const scope = userScopeOf(request);
    if (!scope) throw new ApiFailure(500, 'INTERNAL_ERROR', 'OwnLine buyer scope was not resolved');
    return { data: await this.recharges.overview(request.user.id, ownlineScopeOf(request), scope) };
  }

  @Get('channels')
  channels() {
    return { data: { channels: this.recharges.enabledChannels() } };
  }

  @Post('manual-transfer')
  @Throttle({ default: { limit: 12, ttl: 60000 } })
  async manualTransfer(@Req() request: SessionRequest, @Body() body: { amountMinor?: unknown; planLabel?: unknown }) {
    const amountMinor = typeof body?.amountMinor === 'number' ? body.amountMinor : Number(body?.amountMinor);
    const planLabel = typeof body?.planLabel === 'string' ? body.planLabel.slice(0, 60) : undefined;
    return { data: await this.recharges.createManualTransfer(request.user.id, amountMinor, planLabel) };
  }

  @Post('orders')
  @Throttle({ default: { limit: 12, ttl: 60000 } })
  async createOrder(@Req() request: SessionRequest,
    @Body(new SchemaPipe(ownlineRechargeCreateInputSchema)) input: OwnlineRechargeCreateInput) {
    const scope = userScopeOf(request);
    if (!scope) throw new ApiFailure(500, 'INTERNAL_ERROR', 'OwnLine buyer scope was not resolved');
    return { data: await this.recharges.createOrder(request.user.id, ownlineScopeOf(request), scope, input) };
  }

  @Get('orders/:id')
  async detail(@Req() request: SessionRequest, @Param('id', orderIdPipe) id: string) {
    const scope = userScopeOf(request);
    if (!scope) throw new ApiFailure(500, 'INTERNAL_ERROR', 'OwnLine buyer scope was not resolved');
    return { data: await this.recharges.detail(request.user.id, ownlineScopeOf(request), scope, id) };
  }

  @Post('orders/:id/refresh')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async refresh(@Req() request: SessionRequest, @Param('id', orderIdPipe) id: string) {
    const scope = userScopeOf(request);
    if (!scope) throw new ApiFailure(500, 'INTERNAL_ERROR', 'OwnLine buyer scope was not resolved');
    return { data: await this.recharges.refresh(request.user.id, ownlineScopeOf(request), scope, id) };
  }

  @Post('orders/:id/cancel')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @HttpCode(200)
  async cancel(@Req() request: SessionRequest, @Param('id', orderIdPipe) id: string) {
    const scope = userScopeOf(request);
    if (!scope) throw new ApiFailure(500, 'INTERNAL_ERROR', 'OwnLine buyer scope was not resolved');
    return { data: await this.recharges.cancel(request.user.id, ownlineScopeOf(request), scope, id) };
  }

  @Get('records')
  async records(@Req() request: SessionRequest,
    @Query(new SchemaPipe(ownlineRechargeQuerySchema)) input: OwnlineRechargeQuery) {
    const scope = userScopeOf(request);
    if (!scope) throw new ApiFailure(500, 'INTERNAL_ERROR', 'OwnLine buyer scope was not resolved');
    return this.recharges.records(request.user.id, ownlineScopeOf(request), scope, input);
  }

  @Post('orders/:id/mock-pay')
  async mockPay(@Req() request: SessionRequest, @Param('id', orderIdPipe) id: string,
    @Body(new SchemaPipe(ownlineRechargeMockPayInputSchema)) input: OwnlineRechargeMockPayInput) {
    const scope = userScopeOf(request);
    if (!scope) throw new ApiFailure(500, 'INTERNAL_ERROR', 'OwnLine buyer scope was not resolved');
    return { data: await this.recharges.mockPay(request.user.id, ownlineScopeOf(request), scope, id, input.state) };
  }
}

/** Provider callbacks are verified against the raw body; this controller intentionally has no session guard. */
@Controller('ownline/recharge')
@SkipThrottle()
export class OwnlineRechargeNotifyController {
  constructor(private readonly recharges: OwnlineRecharge) {}

  @Post('notify')
  @SignedWebhook()
  async notify(@Req() request: PayssionNotificationRequest) {
    const rawBody = request.rawBody ?? (Buffer.isBuffer(request.body) ? request.body : undefined);
    if (!rawBody) throw new ApiFailure(415, 'WEBHOOK_RAW_BODY_REQUIRED', 'Payment notification requires its raw request body');
    return { data: await this.recharges.notify(rawBody, ownlineScopeOf(request)) };
  }

  /** Epusdt GMPay callback: answer 200 + plain "ok" only after the verified result is committed; errors make it retry. */
  @Post('epusdt/notify')
  @SignedWebhook()
  @HttpCode(200)
  @Header('Content-Type', 'text/plain; charset=utf-8')
  async epusdtNotify(@Req() request: PayssionNotificationRequest) {
    const rawBody = request.rawBody ?? (Buffer.isBuffer(request.body) ? request.body : undefined);
    if (!rawBody) throw new ApiFailure(415, 'WEBHOOK_RAW_BODY_REQUIRED', 'Payment notification requires its raw request body');
    await this.recharges.notify(rawBody, ownlineScopeOf(request));
    return 'ok';
  }

  /** Stripe webhook: raw body (see http-configuration), Stripe-Signature verified before any read or write. */
  @Post('stripe/webhook')
  @SignedWebhook()
  @HttpCode(200)
  async stripeWebhook(@Req() request: PayssionNotificationRequest) {
    const rawBody = request.rawBody ?? (Buffer.isBuffer(request.body) ? request.body : undefined);
    if (!rawBody) throw new ApiFailure(415, 'WEBHOOK_RAW_BODY_REQUIRED', 'Payment notification requires its raw request body');
    const signature = request.headers['stripe-signature'];
    return this.recharges.stripeWebhook(rawBody, typeof signature === 'string' ? signature : undefined, ownlineScopeOf(request));
  }
}

@Controller('ownline/admin/recharges')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminRechargeController {
  constructor(private readonly recharges: OwnlineRecharge) {}

  @Get()
  async records(@Query(new SchemaPipe(ownlineAdminRechargeQuerySchema)) input: OwnlineAdminRechargeQuery) {
    return this.recharges.adminRecords(input);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  async resolve(@Req() request: SessionRequest, @Param('id', orderIdPipe) id: string,
    @Body(new SchemaPipe(ownlineAdminRechargeResolveInputSchema)) input: OwnlineAdminRechargeResolveInput) {
    return { data: await this.recharges.adminResolve(request.user.id, id, input.note) };
  }

  @Post(':id/refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async refresh(@Req() request: SessionRequest, @Param('id', orderIdPipe) id: string) {
    return { data: await this.recharges.adminRefresh(request.user.id, id) };
  }
}
