import { Body, Controller, Get, Headers, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ownlineStockInputSchema, type OwnlineStockInput } from '@linepool/contracts/ownline';
import { AdminGuard } from '../administration.js';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { SchemaPipe } from '../http.js';
import { OwnlineStock } from './stock.js';

@Controller('ownline/agent')
@UseGuards(SessionGuard)
export class OwnlineStockController {
  constructor(private readonly stock: OwnlineStock) {}

  @Post('stock-orders')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async submit(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlineStockInputSchema)) input: OwnlineStockInput,
    @Headers('idempotency-key') idempotencyKey: string) {
    return { data: await this.stock.submit(request.user, input, idempotencyKey) };
  }

  @Get('stock-orders')
  async orders(@Req() request: SessionRequest) {
    return { data: await this.stock.agentOrders(request.user) };
  }

  @Get('numbers')
  async numbers(@Req() request: SessionRequest) {
    return { data: await this.stock.agentNumbers(request.user) };
  }
}

@Controller('ownline/admin')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminStockController {
  constructor(private readonly stock: OwnlineStock) {}

  @Get('stock-orders')
  async orders() {
    return { data: await this.stock.adminOrders() };
  }
}
