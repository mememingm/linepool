import { Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { ownlineAgentNumbersQuerySchema } from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { SchemaPipe } from '../http.js';
import { OwnlineAgentInventory } from './agent-inventory.js';

/** Read-only inventory for trusted agents; available in both mock and real PC modes. */
@Controller('ownline/agent')
@UseGuards(SessionGuard)
export class OwnlineAgentInventoryController {
  constructor(private readonly inventory: OwnlineAgentInventory) {}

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
}
