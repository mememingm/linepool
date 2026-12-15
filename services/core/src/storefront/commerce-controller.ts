import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  ownlineForwardTargetInputSchema,
  ownlineForwardTargetUpdateInputSchema,
  ownlineForwardVerifyInputSchema,
  ownlineHoldExtendInputSchema,
  ownlineHoldInputSchema,
  ownlineMarkReadInputSchema,
  ownlinePackInputSchema,
  ownlinePageQuerySchema,
  ownlinePointsQuerySchema,
  ownlineRechargeCreateInputSchema,
  ownlineRechargeMockPayInputSchema,
  ownlineRechargeOrderIdSchema,
  ownlineRechargeQuerySchema,
  ownlineRenewInputSchema,
  ownlineRentInputSchema,
  type OwnlineForwardTargetInput,
  type OwnlineForwardTargetUpdateInput,
  type OwnlineForwardVerifyInput,
  type OwnlineHoldExtendInput,
  type OwnlineHoldInput,
  type OwnlinePackInput,
  type OwnlinePointsQuery,
  type OwnlineRechargeCreateInput,
  type OwnlineRechargeMockPayInput,
  type OwnlineRechargeQuery,
  type OwnlineRenewInput,
  type OwnlineRentInput,
} from '@westripa/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { idempotencyKey } from '../ownline/commerce-common.js';
import { OwnlineBuyerKeys } from '../ownline/developer.js';
import { OwnlineForwarding } from '../ownline/forwarding.js';
import { OwnlineHolds } from '../ownline/holds.js';
import { OwnlineLeases } from '../ownline/leases.js';
import { OwnlineMessaging } from '../ownline/message-controller.js';
import { OwnlineOrdering } from '../ownline/ordering.js';
import { OwnlineSmsPacks } from '../ownline/quota.js';
import { OwnlineQuotaRefresh } from '../ownline/quota-refresh.js';
import { OwnlineRecharge } from '../ownline/recharge.js';
import { OwnlineReferrals } from '../ownline/referral.js';
import { OwnlineScopes, ownlineScopeOf } from '../ownline/scope.js';
import { userScopeOf } from '../shop-scope.js';
import { StorefrontHoldRateLimiter } from './hold-rate-limiter.js';

const uuid = new SchemaPipe(z.uuid());
const rechargeOrderId = new SchemaPipe(ownlineRechargeOrderIdSchema);
type PageQuery = z.infer<typeof ownlinePageQuerySchema>;

/**
 * Versioned authenticated Storefront Commerce & Buyer Portal facade (`/api/storefront/v1/*`).
 * Delegates 1-to-1 to existing domain services without duplicating transaction or money-safety logic.
 */
@Controller('storefront/v1')
@UseGuards(SessionGuard)
export class StorefrontCommerceController {
  constructor(
    private readonly scopes: OwnlineScopes,
    private readonly holds: OwnlineHolds,
    private readonly holdLimiter: StorefrontHoldRateLimiter,
    private readonly ordering: OwnlineOrdering,
    private readonly leases: OwnlineLeases,
    private readonly quota: OwnlineQuotaRefresh,
    private readonly messaging: OwnlineMessaging,
    private readonly recharges: OwnlineRecharge,
    private readonly forwarding: OwnlineForwarding,
    private readonly referrals: OwnlineReferrals,
    private readonly buyerKeys: OwnlineBuyerKeys,
    @Optional() private readonly packs?: OwnlineSmsPacks,
  ) {}

  private requireBuyerScope(request: SessionRequest) {
    const scope = userScopeOf(request);
    if (!scope) throw new ApiFailure(500, 'INTERNAL_ERROR', 'Buyer scope was not resolved');
    return scope;
  }

  private async requireSellingShop(request: SessionRequest) {
    const shopId = await this.scopes.sellingShopId(ownlineScopeOf(request));
    if (!shopId) throw new ApiFailure(409, 'OFFICIAL_SHOP_NOT_CONFIGURED', 'No shop is selling on this site yet');
    return shopId;
  }

  // ---------------------------------------------------------------- holds
  @Post('holds')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async createHold(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(ownlineHoldInputSchema)) input: OwnlineHoldInput,
  ) {
    const ip = request.ip ?? '-';
    this.holdLimiter.assertAllowed(ip, request.user.id);
    const hold = await this.holds.create(
      request.user.id,
      await this.scopes.sellingShopId(ownlineScopeOf(request)),
      input.numberId,
    );
    this.holdLimiter.record(ip, request.user.id, hold.expiresAt);
    return { data: hold };
  }

  @Get('holds/current')
  async currentHold(@Req() request: SessionRequest) {
    return {
      data: await this.holds.current(
        request.user.id,
        await this.scopes.sellingShopId(ownlineScopeOf(request)),
      ),
    };
  }

  @Delete('holds/:id')
  async releaseHold(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.holds.release(request.user.id, id) };
  }

  // ---------------------------------------------------------------- orders
  @Get('orders')
  async listOrders(
    @Req() request: SessionRequest,
    @Query(new SchemaPipe(ownlinePageQuerySchema)) input: PageQuery,
  ) {
    return { data: await this.ordering.list(request.user.id, input) };
  }

  @Get('orders/:id')
  async orderDetail(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.ordering.detail(request.user.id, id) };
  }

  @Post('orders')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async rent(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(ownlineRentInputSchema)) input: OwnlineRentInput,
    @Headers('idempotency-key') key: string,
  ) {
    return {
      data: await this.ordering.rent(
        request.user.id,
        await this.scopes.sellingShopId(ownlineScopeOf(request)),
        input,
        idempotencyKey(key),
      ),
    };
  }

  // ---------------------------------------------------------------- leases & messages
  @Get('leases')
  async listLeases(@Req() request: SessionRequest) {
    return { data: await this.leases.list(request.user.id) };
  }

  @Get('leases/:id')
  async leaseDetail(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.leases.detail(request.user.id, id) };
  }

  @Get('leases/:id/renewal-options')
  async renewalOptions(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.leases.renewalOptions(request.user.id, id) };
  }

  @Post('leases/:id/renewals')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async renew(
    @Req() request: SessionRequest,
    @Param('id', uuid) id: string,
    @Body(new SchemaPipe(ownlineRenewInputSchema)) input: OwnlineRenewInput,
    @Headers('idempotency-key') key: string,
  ) {
    return { data: await this.ordering.renew(request.user.id, id, input, idempotencyKey(key)) };
  }

  @Get('leases/:id/hold-options')
  async holdOptions(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.leases.holdOptions(request.user.id, id) };
  }

  @Post('leases/:id/hold-extensions')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async extendHold(
    @Req() request: SessionRequest,
    @Param('id', uuid) id: string,
    @Body(new SchemaPipe(ownlineHoldExtendInputSchema)) input: OwnlineHoldExtendInput,
    @Headers('idempotency-key') key: unknown,
  ) {
    return { data: await this.ordering.extendHold(request.user.id, id, input, idempotencyKey(key)) };
  }

  @Post('leases/:id/quota/refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async refreshQuota(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.quota.refresh(request.user.id, id) };
  }

  @Get('inbox')
  async inbox(@Req() request: SessionRequest) {
    return { data: await this.messaging.inbox(request.user.id) };
  }

  @Get('leases/:id/messages')
  async messages(
    @Req() request: SessionRequest,
    @Param('id', uuid) id: string,
    @Query(new SchemaPipe(ownlinePageQuerySchema)) query: PageQuery,
  ) {
    return { data: await this.messaging.messages(request.user.id, id, query) };
  }

  @Post('leases/:id/messages/read')
  @HttpCode(200)
  async markRead(
    @Req() request: SessionRequest,
    @Param('id', uuid) id: string,
    @Body(new SchemaPipe(ownlineMarkReadInputSchema)) input: z.infer<typeof ownlineMarkReadInputSchema>,
  ) {
    return { data: await this.messaging.markRead(request.user.id, id, input) };
  }

  // ---------------------------------------------------------------- sms packs (sandbox-only)
  @Get('sms-packs')
  async smsPacks() {
    if (!this.packs) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return { data: await this.packs.catalog() };
  }

  @Post('leases/:id/sms-packs')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async purchasePack(
    @Req() request: SessionRequest,
    @Param('id', uuid) id: string,
    @Body(new SchemaPipe(ownlinePackInputSchema)) input: OwnlinePackInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    if (!this.packs) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return { data: await this.packs.purchase(request.user.id, id, input, key) };
  }

  // ---------------------------------------------------------------- wallet & recharge
  @Get('points')
  async points(
    @Req() request: SessionRequest,
    @Query(new SchemaPipe(ownlinePointsQuerySchema)) input: OwnlinePointsQuery,
  ) {
    return { data: await this.ordering.points(request.user.id, input) };
  }

  @Get('recharge')
  async rechargeOverview(@Req() request: SessionRequest) {
    return { data: await this.recharges.overview(request.user.id, ownlineScopeOf(request), this.requireBuyerScope(request)) };
  }

  @Post('recharge/orders')
  @Throttle({ default: { limit: 12, ttl: 60000 } })
  async createRecharge(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(ownlineRechargeCreateInputSchema)) input: OwnlineRechargeCreateInput,
  ) {
    return {
      data: await this.recharges.createOrder(request.user.id, ownlineScopeOf(request), this.requireBuyerScope(request), input),
    };
  }

  @Get('recharge/orders/:id')
  async rechargeDetail(@Req() request: SessionRequest, @Param('id', rechargeOrderId) id: string) {
    return {
      data: await this.recharges.detail(request.user.id, ownlineScopeOf(request), this.requireBuyerScope(request), id),
    };
  }

  @Post('recharge/orders/:id/refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async refreshRecharge(@Req() request: SessionRequest, @Param('id', rechargeOrderId) id: string) {
    return {
      data: await this.recharges.refresh(request.user.id, ownlineScopeOf(request), this.requireBuyerScope(request), id),
    };
  }

  @Post('recharge/orders/:id/cancel')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @HttpCode(200)
  async cancelRecharge(@Req() request: SessionRequest, @Param('id', rechargeOrderId) id: string) {
    return {
      data: await this.recharges.cancel(request.user.id, ownlineScopeOf(request), this.requireBuyerScope(request), id),
    };
  }

  @Get('recharge/records')
  async rechargeRecords(
    @Req() request: SessionRequest,
    @Query(new SchemaPipe(ownlineRechargeQuerySchema)) input: OwnlineRechargeQuery,
  ) {
    return this.recharges.records(request.user.id, ownlineScopeOf(request), this.requireBuyerScope(request), input);
  }

  @Post('recharge/orders/:id/mock-pay')
  @HttpCode(200)
  async mockRechargePay(
    @Req() request: SessionRequest,
    @Param('id', rechargeOrderId) id: string,
    @Body(new SchemaPipe(ownlineRechargeMockPayInputSchema)) input: OwnlineRechargeMockPayInput,
  ) {
    return {
      data: await this.recharges.mockPay(request.user.id, ownlineScopeOf(request), this.requireBuyerScope(request), id, input.state),
    };
  }

  // ---------------------------------------------------------------- forwarding
  @Get('forwarding/targets')
  async forwardTargets(@Req() request: SessionRequest) {
    return { data: await this.forwarding.list(request.user.id, await this.requireSellingShop(request)) };
  }

  @Post('forwarding/targets')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async createForwardTarget(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(ownlineForwardTargetInputSchema)) input: OwnlineForwardTargetInput,
  ) {
    return { data: await this.forwarding.create(request.user.id, await this.requireSellingShop(request), input) };
  }

  @Patch('forwarding/targets/:id')
  async updateForwardTarget(
    @Req() request: SessionRequest,
    @Param('id', uuid) id: string,
    @Body(new SchemaPipe(ownlineForwardTargetUpdateInputSchema)) input: OwnlineForwardTargetUpdateInput,
  ) {
    return { data: await this.forwarding.update(request.user.id, await this.requireSellingShop(request), id, input) };
  }

  @Delete('forwarding/targets/:id')
  async removeForwardTarget(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.forwarding.remove(request.user.id, await this.requireSellingShop(request), id) };
  }

  @Post('forwarding/targets/:id/verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async verifyForwardTarget(
    @Req() request: SessionRequest,
    @Param('id', uuid) id: string,
    @Body(new SchemaPipe(ownlineForwardVerifyInputSchema)) input: OwnlineForwardVerifyInput,
  ) {
    return { data: await this.forwarding.verify(request.user.id, await this.requireSellingShop(request), id, input.code) };
  }

  @Post('forwarding/targets/:id/test')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async testForwardTarget(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.forwarding.test(request.user.id, await this.requireSellingShop(request), id) };
  }

  @Get('forwarding/jobs')
  async forwardJobs(@Req() request: SessionRequest) {
    return { data: await this.forwarding.jobs(request.user.id, await this.requireSellingShop(request)) };
  }

  // ---------------------------------------------------------------- developer API key
  @Get('developer/key')
  @Header('Cache-Control', 'no-store')
  async developerKey(@Req() request: SessionRequest) {
    return { data: await this.buyerKeys.state(request) };
  }

  @Post('developer/key')
  @Header('Cache-Control', 'no-store')
  async createDeveloperKey(@Req() request: SessionRequest) {
    return { data: await this.buyerKeys.create(request) };
  }

  @Delete('developer/key')
  @Header('Cache-Control', 'no-store')
  async revokeDeveloperKey(@Req() request: SessionRequest) {
    return { data: await this.buyerKeys.revoke(request) };
  }

  // ---------------------------------------------------------------- referral (official host only; enforced in OwnlineHostGuard)
  @Get('referral')
  async referralOverview(@Req() request: SessionRequest) {
    return { data: await this.referrals.overview(request.user.id) };
  }

  @Get('referral/friends')
  async referralFriends(
    @Req() request: SessionRequest,
    @Query(new SchemaPipe(ownlinePageQuerySchema)) input: PageQuery,
  ) {
    return { data: await this.referrals.friends(request.user.id, input) };
  }
}
