import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { pcAuthStartInputSchema, pcConnectionInputSchema, pcMessagesQuerySchema, pcPlanInputSchema,
  pcReadInputSchema, pcSessionQuerySchema, pcWaitInputSchema, pcMessageCheckpointResetInputSchema, agentSalesQuerySchema, agentDeliveriesQuerySchema, uuidSchema,
  type PcAuthStartInput, type PcPlanInput, type AgentDeliveriesQuery } from '@linepool/contracts';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { SchemaPipe } from '../http.js';
import { PcAuthorization } from './authorization.js';
import { PcConnections } from './connections.js';
import { shopProductInputSchema, type ShopProductInput } from '@linepool/contracts/admin';
import { ShopProducts } from './shop-products.js';
import { AgentAftersales } from './agent-aftersales.js';

const consentInput = z.strictObject({ state: z.string().regex(/^[a-f0-9]{64}$/),
  fixture: z.string().min(1).max(120).regex(/^[a-z0-9][a-z0-9-]*$/) });
const fixtureInput = z.strictObject({ externalNumberId: z.string().min(1).max(200), action: z.enum(['MISSING', 'RESTORE', 'EXPIRE']) });
const pauseInput = z.strictObject({ reason: z.string().trim().min(1).max(200) });
@Controller('pc')
export class PcAuthController {
  constructor(private readonly authorization: PcAuthorization) {}
  @Post('auth/start')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async start(@Req() request: Request, @Res({ passthrough: true }) response: Response,
    @Body(new SchemaPipe(pcAuthStartInputSchema)) input: PcAuthStartInput) {
    return { data: await this.authorization.start(request, response, input) };
  }
  @Get('mock/authorize')
  async consent(@Req() request: Request, @Res() response: Response, @Query('state') state?: string) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    response.type('html').send(await this.authorization.consent(request, typeof state === 'string' ? state : ''));
  }
  @Post('mock/authorize')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async choose(@Req() request: Request, @Res() response: Response,
    @Body(new SchemaPipe(consentInput)) input: z.infer<typeof consentInput>) {
    response.setHeader('Cache-Control', 'no-store');
    response.redirect(303, await this.authorization.choose(request, input.state, input.fixture));
  }
  @Get('auth/callback')
  async callback(@Req() request: Request, @Res() response: Response, @Query('state') state?: string, @Query('code') code?: string) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    await this.authorization.callback(request, response, typeof state === 'string' ? state : '', typeof code === 'string' ? code : '');
  }
}
@Controller('pc')
@UseGuards(SessionGuard)
export class PcController {
  constructor(private readonly connections: PcConnections, private readonly shopProducts: ShopProducts,
    private readonly aftersales: AgentAftersales) {}
  @Get('shop')
  async shop(@Req() request: SessionRequest) { return { data: await this.shopProducts.own(request.user) }; }
  @Get('shop/overview')
  async shopOverview(@Req() request: SessionRequest) { return { data: await this.aftersales.overview(request.user) }; }
  @Get('shop/sales')
  sales(@Req() request: SessionRequest, @Query(new SchemaPipe(agentSalesQuerySchema)) input: z.infer<typeof agentSalesQuerySchema>) {
    return this.aftersales.sales(request.user, input);
  }
  @Get('shop/sales/:allocationId')
  async sale(@Req() request: SessionRequest, @Param('allocationId', new SchemaPipe(uuidSchema)) allocationId: string) {
    return { data: await this.aftersales.sale(request.user, allocationId) };
  }
  @Get('shop/deliveries')
  deliveries(@Req() request: SessionRequest, @Query(new SchemaPipe(agentDeliveriesQuerySchema)) input: AgentDeliveriesQuery) {
    return this.aftersales.deliveries(request.user, input);
  }
  @Post('shop/products')
  async createShopProduct(@Req() request: SessionRequest, @Body(new SchemaPipe(shopProductInputSchema)) input: ShopProductInput) {
    return { data: await this.shopProducts.save(request.user, input) };
  }
  @Patch('shop/products/:id')
  async saveShopProduct(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(shopProductInputSchema)) input: ShopProductInput) {
    return { data: await this.shopProducts.save(request.user, input, id) };
  }
  @Get('session')
  async session(@Req() request: SessionRequest, @Query(new SchemaPipe(pcSessionQuerySchema)) query?: z.infer<typeof pcSessionQuerySchema>) {
    return { data: await this.connections.session(request.user, query) };
  }
  @Patch('connection')
  async capabilities(@Req() request: SessionRequest,
    @Body(new SchemaPipe(pcConnectionInputSchema)) input: z.infer<typeof pcConnectionInputSchema>) {
    return { data: await this.connections.capabilities(request.user, input.enabledCapabilities) };
  }
  @Get('messages')
  messages(@Req() request: SessionRequest, @Query(new SchemaPipe(pcMessagesQuerySchema)) input: z.infer<typeof pcMessagesQuerySchema>) {
    return this.connections.messages(request.user, input);
  }
  @Post('messages/read')
  async read(@Req() request: SessionRequest, @Body(new SchemaPipe(pcReadInputSchema)) input: z.infer<typeof pcReadInputSchema>) {
    return { data: await this.connections.read(request.user, input.ids) };
  }
  @Post('wait')
  async wait(@Req() request: SessionRequest, @Body(new SchemaPipe(pcWaitInputSchema)) input: z.infer<typeof pcWaitInputSchema>) {
    return { data: await this.connections.wait(request.user, request.sessionToken, input) };
  }
  @Post('plans')
  async createPlan(@Req() request: SessionRequest, @Body(new SchemaPipe(pcPlanInputSchema)) input: PcPlanInput) {
    return { data: await this.connections.savePlan(request.user, input) };
  }
  @Patch('plans/:id')
  async savePlan(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(pcPlanInputSchema)) input: PcPlanInput) {
    return { data: await this.connections.savePlan(request.user, input, id) };
  }
  @Delete('plans/:id')
  async archivePlan(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string) {
    return { data: await this.connections.archivePlan(request.user, id) };
  }
}
@Controller('admin/pc/connections')
@UseGuards(SessionGuard, AdminGuard)
export class PcAdminController {
  constructor(private readonly connections: PcConnections) {}
  @Get()
  async list() { return { data: await this.connections.adminConnections() }; }
  @Post(':id/poll')
  async poll(@Param('id', new SchemaPipe(uuidSchema)) id: string) { return { data: await this.connections.requestPoll(id) }; }
  @Post(':id/pause')
  async pause(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(pauseInput)) input: z.infer<typeof pauseInput>) {
    return { data: await this.connections.pause(request.user.id, id, input.reason) };
  }
  @Post(':id/reset-message-checkpoint')
  async resetMessageCheckpoint(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(pcMessageCheckpointResetInputSchema)) input: z.infer<typeof pcMessageCheckpointResetInputSchema>) {
    return { data: await this.connections.resetMessageCheckpoint(request.user.id, id, input.reason) };
  }
  @Post(':id/resume')
  async resume(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string) {
    return { data: await this.connections.resume(request.user.id, id) };
  }
  @Post(':id/mock-fixture')
  async fixture(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(fixtureInput)) input: z.infer<typeof fixtureInput>) {
    return { data: await this.connections.fixtureAction(request.user.id, id, input.externalNumberId, input.action) };
  }
}
