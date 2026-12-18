import { Environment } from '../environment.js';
import { TurnstileVerifier } from '../turnstile.js';
import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  ownlineAdminOfficialPlanInputSchema, ownlineAdminOfficialTermPricingInputSchema,
  ownlineAgentBuyerLedgerQuerySchema, ownlineAgentBuyersQuerySchema, ownlineAgentOpenShopInputSchema,
  ownlineAgentOrdersQuerySchema, ownlineAgentPlanInputSchema, ownlineAgentPointsInputSchema,
  ownlineDomainInputSchema, ownlineListingInputSchema, ownlinePlanDaysSchema, ownlinePlanDurationInputSchema, ownlineReasonInputSchema,
  ownlineShopAssetKindSchema,
  type OwnlineAgentBuyerLedgerQuery, type OwnlineAgentBuyersQuery, type OwnlineAgentOpenShopInput,
  type OwnlineAgentOrdersQuery, type OwnlineAgentPlanInput, type OwnlineAgentPointsInput, type OwnlineListingInput,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { idempotencyKey } from './commerce-common.js';
import { OwnlineScopes, ownlineScopeOf } from './scope.js';
import { OwnlineAgentBuyers, OwnlineListings, OwnlineShopDomains, OwnlineShopPlans } from './selfserve.js';
import { OwnlineHoldPlans } from './hold-plans.js';
import { OwnlineShops } from './shops.js';

const uuid = new SchemaPipe(z.uuid());
const optionalShopId = new SchemaPipe(z.uuid().optional());

function officialPricingShopId(queryShopId?: string, bodyShopId?: string) {
  if (queryShopId && bodyShopId && queryShopId !== bodyShopId) {
    throw new ApiFailure(409, 'OFFICIAL_SHOP_REQUIRED', 'The supplied shop ids must match');
  }
  return queryShopId ?? bodyShopId;
}
const daysPipe = new SchemaPipe(z.coerce.number().pipe(ownlinePlanDaysSchema));
const assetKindPipe = new SchemaPipe(ownlineShopAssetKindSchema);

/** Host discovery, public shop images and the reverse-proxy certificate pre-check. No session. */
@Controller('ownline')
export class OwnlineSiteController {
  constructor(private readonly shops: OwnlineShops, private readonly domains: OwnlineShopDomains, private readonly environment: Environment,
    private readonly scopes: OwnlineScopes, private readonly turnstile: TurnstileVerifier) {}

  @Get('site')
  async site(@Req() request: Request) {
    const site = await this.shops.site(ownlineScopeOf(request));
    // SMS packs need a provider quota top-up; only the local mock sandbox has one (same rule as the module wiring).
    const config = this.environment.values;
    const packs = config.PC_MODE === 'mock' && config.LOCAL_SANDBOX && config.NODE_ENV !== 'production';
    const turnstileSiteKey = this.turnstile.siteKeyFor(request);
    if (site.kind === 'OFFICIAL') return { data: { ...site, packs, shopBaseDomain: this.scopes.shopBaseDomains[0] ?? null, turnstileSiteKey,
      telegramChannelUrl: config.OWNLINE_TG_CHANNEL_URL ?? '', telegramSupportUrl: config.OWNLINE_TG_SUPPORT_URL ?? '', telegramBotUrl: config.OWNLINE_TG_BOT_URL ?? '' } };
    return { data: site.kind === 'SHOP' ? { ...site, packs, turnstileSiteKey } : site };
  }

  @Get('shop-assets/:id')
  async asset(@Param('id', uuid) id: string, @Res() response: Response) {
    const asset = await this.shops.asset(id);
    // Asset rows are immutable (a new upload gets a new id), so they can be cached for long.
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    response.setHeader('Content-Type', asset.content_type);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'");
    response.setHeader('ETag', `"${asset.sha256}"`);
    response.end(asset.bytes);
  }

  /** Caddy `on_demand_tls.ask`: 200 lets the proxy obtain a certificate for `domain`, anything else refuses. */
  @Get('domains/tls-check')
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  async tlsCheck(@Query('domain') domain: unknown) {
    if (typeof domain !== 'string' || !await this.domains.tlsAllowed(domain)) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return { data: { allowed: true } };
  }
}

/** The signed-in PinClode agent manages only its own shop; no endpoint accepts a shop id. */
@Controller('ownline/agent')
@UseGuards(SessionGuard)
export class OwnlineAgentSelfServeController {
  constructor(private readonly shops: OwnlineShops, private readonly plans: OwnlineShopPlans, private readonly listings: OwnlineListings,
    private readonly buyers: OwnlineAgentBuyers, private readonly domains: OwnlineShopDomains) {}

  @Post('shop')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async open(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlineAgentOpenShopInputSchema)) input: OwnlineAgentOpenShopInput) {
    return { data: await this.shops.openAgentShop(request.user, input) };
  }

  /** Raw image body (express.raw is mounted for this path in main.ts). */
  @Post('shop/assets/:kind')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async upload(@Req() request: SessionRequest, @Param('kind', assetKindPipe) kind: 'LOGO' | 'FAVICON', @Headers('content-type') type: string | undefined) {
    const body: unknown = request.body;
    if (!Buffer.isBuffer(body)) throw new ApiFailure(415, 'UNSUPPORTED_IMAGE', 'Send the image file as the request body');
    return { data: await this.shops.uploadAsset(request.user, kind, type ?? '', body) };
  }

  @Delete('shop/assets/:kind')
  async removeAsset(@Req() request: SessionRequest, @Param('kind', assetKindPipe) kind: 'LOGO' | 'FAVICON') {
    return { data: await this.shops.removeAsset(request.user, kind) };
  }

  @Get('plans')
  async plansList(@Req() request: SessionRequest) { return { data: await this.plans.agentPlans(request.user) }; }

  @Put('plans/:days')
  async savePlan(@Req() request: SessionRequest, @Param('days', daysPipe) days: number,
    @Body(new SchemaPipe(ownlineAgentPlanInputSchema)) input: OwnlineAgentPlanInput) {
    return { data: await this.plans.savePlan(request.user, days, input) };
  }

  @Patch('numbers/listing')
  async listing(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlineListingInputSchema)) input: OwnlineListingInput) {
    return { data: await this.listings.set(request.user, input) };
  }

  /** List every sellable number in one request (no selection). */
  @Post('numbers/list-all')
  async listAll(@Req() request: SessionRequest) {
    return { data: await this.listings.listAll(request.user) };
  }

  @Get('buyers')
  async buyerList(@Req() request: SessionRequest, @Query(new SchemaPipe(ownlineAgentBuyersQuerySchema)) query: OwnlineAgentBuyersQuery) {
    return { data: await this.buyers.list(request.user, query) };
  }

  @Get('buyers/:id/ledger')
  async buyerLedger(@Req() request: SessionRequest, @Param('id', uuid) id: string,
    @Query(new SchemaPipe(ownlineAgentBuyerLedgerQuerySchema)) query: OwnlineAgentBuyerLedgerQuery) {
    return { data: await this.buyers.ledger(request.user, id, query) };
  }

  @Get('orders')
  async orderList(@Req() request: SessionRequest, @Query(new SchemaPipe(ownlineAgentOrdersQuerySchema)) query: OwnlineAgentOrdersQuery) {
    return { data: await this.buyers.orders(request.user, query) };
  }

  @Post('buyers/:id/points')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async points(@Req() request: SessionRequest, @Param('id', uuid) id: string,
    @Body(new SchemaPipe(ownlineAgentPointsInputSchema)) input: OwnlineAgentPointsInput, @Headers('idempotency-key') key: unknown) {
    return { data: await this.buyers.adjust(request.user, id, input, idempotencyKey(key)) };
  }

  @Get('domains')
  async domainList(@Req() request: SessionRequest) { return { data: await this.domains.list(request.user) }; }

  @Post('domains')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async addDomain(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlineDomainInputSchema)) input: { hostname: string }) {
    return { data: await this.domains.add(request.user, input.hostname) };
  }

  @Post('domains/:id/verify')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async verifyDomain(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.domains.verify(request.user, id) };
  }

  @Post('domains/:id/activate')
  async activateDomain(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.domains.activate(request.user, id) };
  }

  @Post('domains/:id/disable')
  async disableDomain(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.domains.disable(request.user, id) };
  }
}

@Controller('ownline/admin')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminSelfServeController {
  constructor(private readonly shops: OwnlineShops, private readonly plans: OwnlineShopPlans,
    private readonly holdPlans: OwnlineHoldPlans) {}

  @Get('official-pricing')
  async officialPricing(@Query('shopId', optionalShopId) shopId?: string) {
    return { data: await this.plans.officialPricing(this.holdPlans, shopId) };
  }

  @Put('official-pricing/plans/:days')
  async officialPlan(@Req() request: SessionRequest, @Param('days', daysPipe) days: number,
    @Query('shopId', optionalShopId) queryShopId: string | undefined,
    @Body(new SchemaPipe(ownlineAdminOfficialPlanInputSchema)) input: z.infer<typeof ownlineAdminOfficialPlanInputSchema>) {
    const shopId = await this.plans.setOfficialPlan(request.user.id, officialPricingShopId(queryShopId, input.shopId), days, input);
    return { data: await this.plans.officialPricing(this.holdPlans, shopId) };
  }

  @Put('official-pricing/term-pricing')
  async officialTermPricing(@Req() request: SessionRequest, @Query('shopId', optionalShopId) queryShopId: string | undefined,
    @Body(new SchemaPipe(ownlineAdminOfficialTermPricingInputSchema)) input: z.infer<typeof ownlineAdminOfficialTermPricingInputSchema>) {
    const shopId = await this.plans.setOfficialTermPricing(request.user.id, officialPricingShopId(queryShopId, input.shopId), input);
    return { data: await this.plans.officialPricing(this.holdPlans, shopId) };
  }

  @Post('shops/:id/official')
  async official(@Req() request: SessionRequest, @Param('id', uuid) id: string,
    @Body(new SchemaPipe(ownlineReasonInputSchema)) input: { reason: string }) {
    return { data: await this.shops.setOfficial(request.user.id, id, input.reason) };
  }

  @Get('plan-durations')
  async durations() { return { data: await this.plans.durations() }; }

  @Patch('plan-durations/:days')
  async duration(@Req() request: SessionRequest, @Param('days', daysPipe) days: number,
    @Body(new SchemaPipe(ownlinePlanDurationInputSchema)) input: { enabled: boolean }) {
    return { data: await this.plans.setDuration(request.user.id, days, input.enabled) };
  }
}

