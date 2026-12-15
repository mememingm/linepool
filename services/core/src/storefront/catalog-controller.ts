import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import {
  ownlineAreasQuerySchema,
  ownlineNumbersQuerySchema,
  ownlinePickInputSchema,
  ownlineTierStockQuerySchema,
  type OwnlinePickInput,
} from '@westripa/contracts/ownline';
import { SchemaPipe } from '../http.js';
import { OwnlineCatalog } from '../ownline/catalog.js';
import { OwnlineScopes, ownlineScopeOf } from '../ownline/scope.js';

const uuid = z.string().uuid();

/**
 * Versioned public Storefront Catalog facade (`/api/storefront/v1/catalog/*`).
 * Unauthenticated; resolves the selling shop strictly from the request host.
 */
@Controller('storefront/v1/catalog')
export class StorefrontCatalogController {
  constructor(
    private readonly catalog: OwnlineCatalog,
    private readonly scopes: OwnlineScopes,
  ) {}

  private shop(request: Request) {
    return this.scopes.sellingShopId(ownlineScopeOf(request));
  }

  @Get('summary')
  async summary(@Req() request: Request) {
    return { data: await this.catalog.summary(await this.shop(request)) };
  }

  @Get('areas')
  async areas(
    @Req() request: Request,
    @Query(new SchemaPipe(ownlineAreasQuerySchema)) _input: { country: 'us' },
  ) {
    return { data: await this.catalog.areas(await this.shop(request)) };
  }

  @Get('tiers')
  async tiers(
    @Req() request: Request,
    @Query(new SchemaPipe(ownlineTierStockQuerySchema)) input: { area?: string },
  ) {
    return { data: await this.catalog.tierStock(await this.shop(request), input.area) };
  }

  @Post('pick')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async pick(
    @Req() request: Request,
    @Body(new SchemaPipe(ownlinePickInputSchema)) input: OwnlinePickInput,
  ) {
    return { data: await this.catalog.pick(await this.shop(request), input) };
  }

  @Get('numbers')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async numbers(
    @Req() request: Request,
    @Query(new SchemaPipe(ownlineNumbersQuerySchema)) input: { area?: string; digits?: string; cursor?: string; limit: number },
  ) {
    return { data: await this.catalog.numbers(await this.shop(request), input) };
  }

  @Get('numbers/:id')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async offer(@Req() request: Request, @Param('id', new SchemaPipe(uuid)) id: string) {
    return { data: await this.catalog.numberOffer(await this.shop(request), id) };
  }
}
