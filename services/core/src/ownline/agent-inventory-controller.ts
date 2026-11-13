import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { OwnlineAgentInventory } from './agent-inventory.js';

/** Read-only inventory for trusted agents; available in both mock and real PC modes. */
@Controller('ownline/agent')
@UseGuards(SessionGuard)
export class OwnlineAgentInventoryController {
  constructor(private readonly inventory: OwnlineAgentInventory) {}

  @Get('numbers')
  async numbers(@Req() request: SessionRequest) {
    return { data: await this.inventory.numbers(request.user) };
  }
}
