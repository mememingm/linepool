import { Body, Controller, Get, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  ownlineAgentNumbersQuerySchema,
  ownlineListingInputSchema,
  type OwnlineListingInput,
} from '@westripa/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { SchemaPipe } from '../http.js';
import { OwnlineAgentInventory } from './agent-inventory.js';
import { OwnlineListings } from './selfserve.js';

/** Inventory and listing controls for trusted agents; available on both OwnLine and NoonPing. */
@Controller('ownline/agent')
@UseGuards(SessionGuard)
export class OwnlineAgentInventoryController {
  constructor(
    private readonly inventory: OwnlineAgentInventory,
    private readonly listings: OwnlineListings,
  ) {}

  @Get('numbers')
  async numbers(@Req() request: SessionRequest,
    @Query(new SchemaPipe(ownlineAgentNumbersQuerySchema)) query?: z.infer<typeof ownlineAgentNumbersQuerySchema>) {
    return { data: await this.inventory.numbers(request.user, query) };
  }

  @Get('numbers/summary')
  async summary(@Req() request: SessionRequest) {
    return { data: await this.inventory.summary(request.user) };
  }

  /** Pull the number list from PC now instead of waiting for the periodic snapshot. */
  @Post('numbers/sync')
  @Throttle({ default: { limit: 6, ttl: 60000 } })
  async sync(@Req() request: SessionRequest) {
    return { data: await this.inventory.syncNow(request.user) };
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
}
