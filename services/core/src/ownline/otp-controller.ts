import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  ownlineAdminOtpOrdersQuerySchema, ownlineAdminOtpPlatformInputSchema, ownlineOtpOrderInputSchema, ownlineOtpOrdersQuerySchema, ownlineOtpPlatformIdSchema,
  type OwnlineAdminOtpPlatformInput, type OwnlineOtpOrderInput,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { SchemaPipe } from '../http.js';
import { idempotencyKey } from './commerce-common.js';
import { OwnlineOtp } from './otp.js';

const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32,64}$/);

/** Platforms and prices; public so the buy page can show them before sign-in. Official host only (scope.ts). */
@Controller('ownline/otp')
export class OwnlineOtpPublicController {
  constructor(private readonly otp: OwnlineOtp) {}

  @Get('platforms')
  async platforms() { return { data: await this.otp.platforms() }; }

  /** The pickup link's data. Polled every few seconds by the link page and by wholesale buyers' programs. */
  @Get('links/:token')
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  async link(@Param('token', new SchemaPipe(tokenSchema)) token: string) { return { data: await this.otp.link(token) }; }
}

@Controller('ownline/otp/orders')
@UseGuards(SessionGuard)
export class OwnlineOtpOrdersController {
  constructor(private readonly otp: OwnlineOtp) {}

  @Get()
  async list(@Req() request: SessionRequest, @Query(new SchemaPipe(ownlineOtpOrdersQuerySchema)) query: { cursor?: string; limit: number }) {
    return { data: await this.otp.list(request.user.id, query) };
  }

  @Get(':id')
  async detail(@Req() request: SessionRequest, @Param('id', new SchemaPipe(z.string().uuid())) id: string) {
    return { data: await this.otp.detail(request.user.id, id) };
  }

  @Post()
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async create(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlineOtpOrderInputSchema)) input: OwnlineOtpOrderInput,
    @Headers('idempotency-key') key: string) {
    return { data: await this.otp.create(request.user.id, input, idempotencyKey(key)) };
  }
}

@Controller('ownline/admin/otp')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminOtpController {
  constructor(private readonly otp: OwnlineOtp) {}

  @Get('platforms')
  async platforms() { return { data: await this.otp.adminPlatforms() }; }

  @Get('orders')
  async orders(@Query(new SchemaPipe(ownlineAdminOtpOrdersQuerySchema)) query: z.infer<typeof ownlineAdminOtpOrdersQuerySchema>) {
    return { data: await this.otp.adminOrders(query) };
  }

  @Get('messages')
  async messages(@Query() query: Record<string, string | undefined>) {
    return { data: await this.otp.adminMessages(query ?? {}) };
  }

  @Patch('platforms/:id')
  async update(@Req() request: SessionRequest, @Param('id', new SchemaPipe(ownlineOtpPlatformIdSchema)) id: string,
    @Body(new SchemaPipe(ownlineAdminOtpPlatformInputSchema)) input: OwnlineAdminOtpPlatformInput) {
    return { data: await this.otp.updatePlatform(request.user.id, id, input) };
  }
}
