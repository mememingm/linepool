import { Body, Controller, Get, Headers, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import {
  ownlineAdminAuditQuerySchema, ownlineAdminDeliveriesQuerySchema, ownlineAdminNumberHoldInputSchema,
  ownlineAdminNumbersQuerySchema, ownlineAdminOrdersQuerySchema, ownlineAdminOverviewQuerySchema,
  ownlineAdminRehomeNumberInputSchema, ownlineAdminSwapNumberInputSchema, ownlineAdminTerminateRefundInputSchema,
  ownlineAdminUserStatusInputSchema, ownlineAdminUsersQuerySchema, ownlinePointsGrantInputSchema, ownlineReasonInputSchema,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { userScopeOf } from '../shop-scope.js';
import { OwnlineAdmin } from './admin.js';

const uuidSchema = z.uuid();
const providerSchema = z.enum(['pingcode', 'pingcode-mock']);
const externalMessageIdSchema = z.string().trim().min(1).max(200);
const emptyBodySchema = z.strictObject({});

/** Admin session probe used by the OwnLine page middleware; LinePool's AdminController is not registered on this site. */
@Controller('admin')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminSessionController {
  @Get('session')
  session(@Req() request: SessionRequest) { return { data: request.user }; }
}

@Controller('ownline/admin')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminController {
  constructor(private readonly admin: OwnlineAdmin) {}

  @Get('overview')
  async overview(@Query(new SchemaPipe(ownlineAdminOverviewQuerySchema)) query: z.infer<typeof ownlineAdminOverviewQuerySchema> = { days: 30, segment: 'ALL' }) {
    return { data: await this.admin.overview(query) };
  }

  @Get('overview/series')
  async overviewSeries(@Query(new SchemaPipe(ownlineAdminOverviewQuerySchema)) query: z.infer<typeof ownlineAdminOverviewQuerySchema> = { days: 30, segment: 'ALL' }) {
    return { data: await this.admin.overviewSeries(query) };
  }

  @Get('users')
  async users(@Query(new SchemaPipe(ownlineAdminUsersQuerySchema)) query: z.infer<typeof ownlineAdminUsersQuerySchema>) {
    return { data: await this.admin.users(query) };
  }

  @Post('users/:id/status')
  async setUserStatus(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(ownlineAdminUserStatusInputSchema)) input: z.infer<typeof ownlineAdminUserStatusInputSchema>) {
    return { data: await this.admin.setUserStatus(request.user.id, id, input) };
  }

  @Post('users/:id/points-grant')
  async grantPoints(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(ownlinePointsGrantInputSchema)) input: z.infer<typeof ownlinePointsGrantInputSchema>,
    @Headers('idempotency-key') key: string) {
    const scope = userScopeOf(request);
    if (!scope) throw new ApiFailure(500, 'INTERNAL_ERROR', 'OwnLine host scope is missing');
    return { data: await this.admin.grantPoints(request.user.id, id, scope.shopId, input, key) };
  }

  @Get('numbers')
  async numbers(@Query(new SchemaPipe(ownlineAdminNumbersQuerySchema)) query: z.infer<typeof ownlineAdminNumbersQuerySchema>) {
    return { data: await this.admin.numbers(query) };
  }

  @Post('numbers/:id/relist')
  async relist(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(ownlineReasonInputSchema)) input: z.infer<typeof ownlineReasonInputSchema>) {
    return { data: await this.admin.relist(request.user.id, id, input) };
  }

  @Post('numbers/:id/hold')
  async setNumberHold(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(ownlineAdminNumberHoldInputSchema)) input: z.infer<typeof ownlineAdminNumberHoldInputSchema>) {
    return { data: await this.admin.setNumberHold(request.user.id, id, input) };
  }

  @Post('numbers/:id/terminate-refund')
  async terminateRefund(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(ownlineAdminTerminateRefundInputSchema)) input: z.infer<typeof ownlineAdminTerminateRefundInputSchema>) {
    return { data: await this.admin.terminateRefund(request.user.id, id, input) };
  }

  @Post('numbers/:id/swap')
  async swapNumber(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(ownlineAdminSwapNumberInputSchema)) input: z.infer<typeof ownlineAdminSwapNumberInputSchema>) {
    return { data: await this.admin.swapNumber(request.user.id, id, input) };
  }

  @Post('numbers/:id/rehome')
  async rehomeNumber(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(ownlineAdminRehomeNumberInputSchema)) input: z.infer<typeof ownlineAdminRehomeNumberInputSchema>) {
    return { data: await this.admin.rehomeNumber(request.user.id, id, input) };
  }

  @Get('audit')
  async audit(@Query(new SchemaPipe(ownlineAdminAuditQuerySchema)) query: z.infer<typeof ownlineAdminAuditQuerySchema>) {
    return { data: await this.admin.audit(query) };
  }

  @Get('orders')
  async orders(@Query(new SchemaPipe(ownlineAdminOrdersQuerySchema)) query: z.infer<typeof ownlineAdminOrdersQuerySchema>) {
    return { data: await this.admin.orders(query) };
  }

  @Get('deliveries')
  async deliveries(@Query(new SchemaPipe(ownlineAdminDeliveriesQuerySchema)) query: z.infer<typeof ownlineAdminDeliveriesQuerySchema>) {
    return { data: await this.admin.deliveries(query) };
  }

  @Post('deliveries/:provider/:id/retry')
  async retry(@Req() request: SessionRequest,
    @Param('provider', new SchemaPipe(providerSchema)) provider: string,
    @Param('id', new SchemaPipe(externalMessageIdSchema)) id: string,
    @Body(new SchemaPipe(emptyBodySchema)) _body: unknown) {
    return { data: await this.admin.retryDelivery(request.user.id, provider, id) };
  }
}
