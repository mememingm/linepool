import { Body, Controller, Get, Headers, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ownlinePurchaseOrderInputSchema, ownlinePurchaseQuoteInputSchema, type OwnlinePurchaseOrderInput, type OwnlinePurchaseQuoteInput } from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { SchemaPipe } from '../http.js';
import { OwnlineNumberPurchases } from './number-purchases.js';

/** Agent workbench: PinClode one-click number purchase on the agent's own PinClode account. */
@Controller('ownline/agent/number-purchases')
@UseGuards(SessionGuard)
export class OwnlineNumberPurchaseController {
  constructor(private readonly purchases: OwnlineNumberPurchases) {}

  @Get('plans')
  async plans(@Req() request: SessionRequest) {
    return { data: await this.purchases.plans(request.user) };
  }

  @Post('quotes')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async quote(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlinePurchaseQuoteInputSchema)) input: OwnlinePurchaseQuoteInput) {
    return { data: await this.purchases.quote(request.user, input) };
  }

  @Post('orders')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async order(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlinePurchaseOrderInputSchema)) input: OwnlinePurchaseOrderInput,
    @Headers('idempotency-key') key: string | undefined) {
    return { data: await this.purchases.order(request.user, input, key ?? '') };
  }

  @Get('orders')
  async orders(@Req() request: SessionRequest, @Query('cursor') cursor?: string) {
    return { data: await this.purchases.orders(request.user, typeof cursor === 'string' && cursor.length <= 512 ? cursor : undefined) };
  }

  @Get('orders/:orderId')
  async detail(@Req() request: SessionRequest, @Param('orderId') orderId: string) {
    return { data: await this.purchases.detail(request.user, orderId) };
  }
}
