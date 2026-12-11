import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import {
  ownlineAdminShopsQuerySchema, ownlineOpenShopInputSchema, ownlineOptionalReasonInputSchema, ownlineReasonInputSchema,
  ownlineShopProfileInputSchema, ownlineShopSlugSchema,
  type OwnlineAdminShopsQuery, type OwnlineOpenShopInput, type OwnlineShopProfileInput,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { SchemaPipe } from '../http.js';
import { OwnlineScopes, ownlineScopeOf } from './scope.js';
import { OwnlineShops } from './shops.js';

const shopIdPipe = new SchemaPipe(z.uuid());

@Controller('ownline/admin/shops')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminShopController {
  constructor(private readonly shops: OwnlineShops) {}

  @Get()
  async list(@Query(new SchemaPipe(ownlineAdminShopsQuerySchema)) query?: OwnlineAdminShopsQuery) {
    return { data: await this.shops.adminList(query) };
  }

  @Get(':id/summary')
  async summary(@Param('id', shopIdPipe) id: string) {
    return { data: await this.shops.adminSummary(id) };
  }

  @Post()
  async open(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlineOpenShopInputSchema)) input: OwnlineOpenShopInput) {
    return { data: await this.shops.openShop(request.user.id, input) };
  }

  @Post(':id/suspend')
  async suspend(@Req() request: SessionRequest, @Param('id', shopIdPipe) id: string,
    @Body(new SchemaPipe(ownlineReasonInputSchema)) input: { reason: string }) {
    return { data: await this.shops.suspendShop(request.user.id, id, input.reason) };
  }

  @Post(':id/unsuspend')
  async unsuspend(@Req() request: SessionRequest, @Param('id', shopIdPipe) id: string,
    @Body(new SchemaPipe(ownlineOptionalReasonInputSchema)) input: { reason?: string }) {
    return { data: await this.shops.unsuspendShop(request.user.id, id, input.reason) };
  }
}

@Controller('ownline/agent/shop')
@UseGuards(SessionGuard)
export class OwnlineAgentShopController {
  constructor(private readonly shops: OwnlineShops) {}

  @Get()
  async get(@Req() request: SessionRequest) { return { data: await this.shops.agentShop(request.user) }; }

  @Patch()
  async patch(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlineShopProfileInputSchema)) input: OwnlineShopProfileInput) {
    return { data: await this.shops.updateAgentShop(request.user, input) };
  }
}

@Controller('ownline/shops')
export class OwnlinePublicShopController {
  constructor(private readonly shops: OwnlineShops, private readonly scopes: OwnlineScopes) {}

  @Get(':slug')
  async get(@Req() request: Request, @Param('slug', new SchemaPipe(ownlineShopSlugSchema)) slug: string) {
    const shopId = await this.scopes.sellingShopId(ownlineScopeOf(request));
    return { data: await this.shops.publicShowcase(slug, shopId) };
  }
}
