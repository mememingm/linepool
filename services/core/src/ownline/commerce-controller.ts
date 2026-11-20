import { Body, Controller, Delete, Get, Headers, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import {
  ownlineAreasQuerySchema, ownlineHoldInputSchema, ownlineNumbersQuerySchema, ownlinePageQuerySchema, ownlineRentInputSchema,
  ownlineRenewInputSchema, type OwnlineHoldInput, type OwnlineRentInput, type OwnlineRenewInput,
  ownlineTierStockQuerySchema, ownlinePickInputSchema, type OwnlinePickInput,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { Environment } from '../environment.js';
import { OwnlineCatalog } from './catalog.js';
import { OwnlineHolds } from './holds.js';
import { OwnlineLeases } from './leases.js';
import { OwnlineQuotaRefresh } from './quota-refresh.js';
import { OwnlineOrdering } from './ordering.js';
import { idempotencyKey } from './commerce-common.js';
import { OwnlineScopes, ownlineScopeOf } from './scope.js';

const uuid = z.string().uuid();

/** Public catalog: no session; sells only the shop resolved from the request host (official host = official shop). */
@Controller('ownline/catalog')
export class OwnlineCatalogController {
  constructor(private readonly catalog: OwnlineCatalog, private readonly scopes: OwnlineScopes, private readonly environment: Environment) {}
  private shop(request: Request) { return this.scopes.sellingShopId(ownlineScopeOf(request)); }

  @Get('summary')
  async summary(@Req() request: Request) { return { data: await this.catalog.summary(await this.shop(request)) }; }

  @Get('areas')
  async areas(@Req() request: Request, @Query(new SchemaPipe(ownlineAreasQuerySchema)) _input: { country: 'us' }) {
    return { data: await this.catalog.areas(await this.shop(request)) };
  }

  @Get('tiers')
  async tiers(@Req() request: Request, @Query(new SchemaPipe(ownlineTierStockQuerySchema)) input: { area?: string }) {
    return { data: await this.catalog.tierStock(await this.shop(request), input.area) };
  }

  @Post('pick')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async pick(@Req() request: Request, @Body(new SchemaPipe(ownlinePickInputSchema)) input: OwnlinePickInput) {
    return { data: await this.catalog.pick(await this.shop(request), input) };
  }

  @Get('numbers')
  async numbers(@Req() request: Request, @Query(new SchemaPipe(ownlineNumbersQuerySchema)) input: { area?: string; cursor?: string; limit: number }) {
    // Tier selling (2026-11-20): the public site never lists numbers. The list stays for local development and tests.
    if (this.environment.values.NODE_ENV === 'production') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return { data: await this.catalog.numbers(await this.shop(request), input) };
  }

  @Get('numbers/:id')
  async offer(@Req() request: Request, @Param('id', new SchemaPipe(uuid)) id: string) {
    return { data: await this.catalog.numberOffer(await this.shop(request), id) };
  }
}

@Controller('ownline/holds')
@UseGuards(SessionGuard)
export class OwnlineHoldsController {
  constructor(private readonly holds: OwnlineHolds, private readonly scopes: OwnlineScopes) {}

  /**
   * Holds cost nothing, so a script with many free accounts could keep every number locked. Per client IP, at most
   * MAX_HOLDERS_PER_IP accounts may hold a number at the same time (API memory; one API process). 2026-11-20.
   */
  private static readonly MAX_HOLDERS_PER_IP = 5;
  private readonly holdersByIp = new Map<string, Map<string, number>>();

  @Post()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async create(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlineHoldInputSchema)) input: OwnlineHoldInput) {
    const ip = request.ip ?? '-', now = Date.now();
    const holders = this.holdersByIp.get(ip) ?? new Map<string, number>();
    for (const [user, until] of holders) if (until <= now) holders.delete(user);
    if (!holders.has(request.user.id) && holders.size >= OwnlineHoldsController.MAX_HOLDERS_PER_IP) {
      throw new ApiFailure(429, 'HOLD_LIMIT', 'Too many numbers are being held from this network; try again in a few minutes');
    }
    const hold = await this.holds.create(request.user.id, await this.scopes.sellingShopId(ownlineScopeOf(request)), input.numberId);
    holders.set(request.user.id, new Date(hold.expiresAt).getTime());
    this.holdersByIp.set(ip, holders);
    if (this.holdersByIp.size > 10_000) {
      for (const [key, map] of this.holdersByIp) if ([...map.values()].every(until => until <= now)) this.holdersByIp.delete(key);
    }
    return { data: hold };
  }

  @Get('current')
  async current(@Req() request: SessionRequest) {
    return { data: await this.holds.current(request.user.id, await this.scopes.sellingShopId(ownlineScopeOf(request))) };
  }

  @Delete(':id')
  async release(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string) {
    return { data: await this.holds.release(request.user.id, id) };
  }
}

@Controller('ownline/orders')
@UseGuards(SessionGuard)
export class OwnlineOrdersController {
  constructor(private readonly ordering: OwnlineOrdering, private readonly scopes: OwnlineScopes) {}

  @Get()
  async list(@Req() request: SessionRequest, @Query(new SchemaPipe(ownlinePageQuerySchema)) input: { cursor?: string; limit: number }) {
    return { data: await this.ordering.list(request.user.id, input) };
  }

  @Get(':id')
  async detail(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string) {
    return { data: await this.ordering.detail(request.user.id, id) };
  }

  @Post()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async rent(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlineRentInputSchema)) input: OwnlineRentInput,
    @Headers('idempotency-key') key: string) {
    return { data: await this.ordering.rent(request.user.id, await this.scopes.sellingShopId(ownlineScopeOf(request)), input, idempotencyKey(key)) };
  }
}

@Controller('ownline/leases')
@UseGuards(SessionGuard)
export class OwnlineLeasesController {
  constructor(private readonly leases: OwnlineLeases, private readonly ordering: OwnlineOrdering,
    private readonly quota: OwnlineQuotaRefresh) {}

  /** Buyer "check quota" button: asks PinClode for this number's latest cached SMS quota. */
  @Post(':id/quota/refresh')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async refreshQuota(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string) {
    return { data: await this.quota.refresh(request.user.id, id) };
  }

  @Get()
  async list(@Req() request: SessionRequest) {
    return { data: await this.leases.list(request.user.id) };
  }

  @Get(':id')
  async detail(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string) {
    return { data: await this.leases.detail(request.user.id, id) };
  }

  @Get(':id/renewal-options')
  async renewalOptions(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string) {
    return { data: await this.leases.renewalOptions(request.user.id, id) };
  }

  @Post(':id/renewals')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async renew(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Body(new SchemaPipe(ownlineRenewInputSchema)) input: OwnlineRenewInput, @Headers('idempotency-key') key: string) {
    return { data: await this.ordering.renew(request.user.id, id, input, idempotencyKey(key)) };
  }
}

@Controller('ownline/points')
@UseGuards(SessionGuard)
export class OwnlinePointsController {
  constructor(private readonly ordering: OwnlineOrdering) {}

  @Get()
  async history(@Req() request: SessionRequest, @Query(new SchemaPipe(ownlinePageQuerySchema)) input: { cursor?: string; limit: number }) {
    return { data: await this.ordering.points(request.user.id, input) };
  }
}
