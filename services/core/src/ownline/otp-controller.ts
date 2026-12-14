import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  ownlineAdminOtpOrdersQuerySchema, ownlineAdminOtpPlatformInputSchema, ownlineOtpOrderInputSchema, ownlineOtpOrdersQuerySchema, ownlineOtpPlatformIdSchema,
  ownlineReasonInputSchema,
  type OwnlineAdminOtpPlatformInput, type OwnlineOtpOrderInput,
} from '@westripa/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { Database } from '../database.js';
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
  private readonly smsViewLogged = new Map<string, number>();
  constructor(private readonly otp: OwnlineOtp, private readonly db: Database) {}

  private async logSmsView(userId: string, query: Record<string, string | undefined>) {
    const key = `${userId}:${query.usage ?? 'all'}:${query.search ?? ''}`;
    const now = Date.now();
    if ((this.smsViewLogged.get(key) ?? 0) > now - 10 * 60_000) return;
    this.smsViewLogged.set(key, now);
    if (this.smsViewLogged.size > 5_000) {
      for (const [k, at] of this.smsViewLogged) if (at <= now - 10 * 60_000) this.smsViewLogged.delete(k);
    }
    await this.db.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
      VALUES($1,'OWNLINE_SMS_VIEW',$2,'Admin viewed OTP/SMS list',NULL,$3::jsonb)`,
    [userId, 'admin-otp-messages', JSON.stringify({ usage: query.usage ?? null, code: query.code ?? null, shopId: query.shopId ?? null, hasSearch: Boolean(query.search?.trim()) })])
      .catch(error => console.error('OwnLine admin SMS view log failed', { type: error instanceof Error ? error.name : 'unknown' }));
  }

  @Get('platforms')
  async platforms() { return { data: await this.otp.adminPlatforms() }; }

  @Get('orders')
  async orders(@Query(new SchemaPipe(ownlineAdminOtpOrdersQuerySchema)) query: z.infer<typeof ownlineAdminOtpOrdersQuerySchema>) {
    return { data: await this.otp.adminOrders(query) };
  }

  @Get('messages')
  async messages(@Req() request: SessionRequest, @Query() query: Record<string, string | undefined>) {
    const result = await this.otp.adminMessages(query ?? {});
    await this.logSmsView(request.user.id, query ?? {});
    return { data: result };
  }

  @Patch('platforms/:id')
  async update(@Req() request: SessionRequest, @Param('id', new SchemaPipe(ownlineOtpPlatformIdSchema)) id: string,
    @Body(new SchemaPipe(ownlineAdminOtpPlatformInputSchema)) input: OwnlineAdminOtpPlatformInput) {
    return { data: await this.otp.updatePlatform(request.user.id, id, input) };
  }

  @Post('orders/:id/cancel')
  async cancelOrder(@Req() request: SessionRequest, @Param('id', new SchemaPipe(z.uuid())) id: string,
    @Body(new SchemaPipe(ownlineReasonInputSchema)) input: { reason: string }) {
    return { data: await this.otp.adminCancelOrder(request.user.id, id, input.reason) };
  }
}
