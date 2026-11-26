import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  ownlineForwardMockBindInputSchema, ownlineForwardTargetInputSchema, ownlineForwardTargetUpdateInputSchema,
  ownlineForwardVerifyInputSchema,
  type OwnlineForwardTargetInput, type OwnlineForwardTargetUpdateInput, type OwnlineForwardVerifyInput,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { OwnlineScopes, ownlineScopeOf } from './scope.js';
import { OwnlineForwarding } from './forwarding.js';

const idPipe = new SchemaPipe(z.uuid());

/** The resolved host decides the shop; no forwarding route accepts a client-supplied shop id. */
@Controller('ownline/forwarding')
@UseGuards(SessionGuard)
export class OwnlineForwardController {
  constructor(private readonly forwarding: OwnlineForwarding, private readonly scopes: OwnlineScopes) {}

  private async shop(request: SessionRequest) {
    const shopId = await this.scopes.sellingShopId(ownlineScopeOf(request));
    // No official shop yet (or none for this host): say so instead of a bare NOT_FOUND on the buyer page.
    if (!shopId) throw new ApiFailure(409, 'OFFICIAL_SHOP_NOT_CONFIGURED', 'No shop is selling on this site yet');
    return shopId;
  }

  @Get('targets')
  async targets(@Req() request: SessionRequest) {
    return { data: await this.forwarding.list(request.user.id, await this.shop(request)) };
  }

  @Post('targets')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async create(@Req() request: SessionRequest,
    @Body(new SchemaPipe(ownlineForwardTargetInputSchema)) input: OwnlineForwardTargetInput) {
    return { data: await this.forwarding.create(request.user.id, await this.shop(request), input) };
  }

  @Patch('targets/:id')
  async update(@Req() request: SessionRequest, @Param('id', idPipe) id: string,
    @Body(new SchemaPipe(ownlineForwardTargetUpdateInputSchema)) input: OwnlineForwardTargetUpdateInput) {
    return { data: await this.forwarding.update(request.user.id, await this.shop(request), id, input) };
  }

  @Delete('targets/:id')
  async remove(@Req() request: SessionRequest, @Param('id', idPipe) id: string) {
    return { data: await this.forwarding.remove(request.user.id, await this.shop(request), id) };
  }

  @Post('targets/:id/verify')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async verify(@Req() request: SessionRequest, @Param('id', idPipe) id: string,
    @Body(new SchemaPipe(ownlineForwardVerifyInputSchema)) input: OwnlineForwardVerifyInput) {
    return { data: await this.forwarding.verify(request.user.id, await this.shop(request), id, input.code) };
  }

  @Post('targets/:id/test')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async test(@Req() request: SessionRequest, @Param('id', idPipe) id: string) {
    return { data: await this.forwarding.test(request.user.id, await this.shop(request), id) };
  }

  @Get('jobs')
  async jobs(@Req() request: SessionRequest) {
    return { data: await this.forwarding.jobs(request.user.id, await this.shop(request)) };
  }
}

/** Local mock only: simulates the Telegram bot's `/start <token>` handshake; never registered in real mode. */
@Controller('ownline/forwarding')
export class OwnlineForwardMockController {
  constructor(private readonly forwarding: OwnlineForwarding, private readonly scopes: OwnlineScopes) {}

  @Post('targets/:id/mock-bind')
  @UseGuards(SessionGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async mockBind(@Req() request: SessionRequest, @Param('id', idPipe) id: string,
    @Body(new SchemaPipe(ownlineForwardMockBindInputSchema)) input: { token: string; chatId: string }) {
    const shopId = await this.scopes.sellingShopId(ownlineScopeOf(request));
    if (!shopId) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return { data: await this.forwarding.mockBind(request.user.id, shopId, id, input.token, input.chatId) };
  }
}
