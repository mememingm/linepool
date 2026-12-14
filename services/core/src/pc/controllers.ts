import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { pcAuthStartInputSchema, pcMessageCheckpointResetInputSchema, uuidSchema, type PcAuthStartInput } from '@westripa/contracts';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { SchemaPipe } from '../http.js';
import { PcAuthorization } from './authorization.js';
import { PcConnections } from './connections.js';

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
