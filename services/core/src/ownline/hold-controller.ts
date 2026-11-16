import { Body, Controller, Get, Headers, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  ownlineAgentPlanInputSchema, ownlineHoldExtendInputSchema, ownlinePlanDaysSchema, ownlinePlanDurationInputSchema,
  type OwnlineAgentPlanInput, type OwnlineHoldExtendInput,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { SchemaPipe } from '../http.js';
import { idempotencyKey } from './commerce-common.js';
import { OwnlineHoldPlans } from './hold-plans.js';
import { OwnlineLeases } from './leases.js';
import { OwnlineOrdering } from './ordering.js';

const uuid = new SchemaPipe(z.uuid());
const daysPipe = new SchemaPipe(z.coerce.number().pipe(ownlinePlanDaysSchema));

/** Buyers can extend only their own currently active lease or unexpired hold. */
@Controller('ownline/leases')
@UseGuards(SessionGuard)
export class OwnlineHoldController {
  constructor(private readonly leases: OwnlineLeases, private readonly ordering: OwnlineOrdering) {}

  @Get(':id/hold-options')
  async options(@Req() request: SessionRequest, @Param('id', uuid) id: string) {
    return { data: await this.leases.holdOptions(request.user.id, id) };
  }

  @Post(':id/hold-extensions')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async extend(@Req() request: SessionRequest, @Param('id', uuid) id: string,
    @Body(new SchemaPipe(ownlineHoldExtendInputSchema)) input: OwnlineHoldExtendInput,
    @Headers('idempotency-key') key: unknown) {
    return { data: await this.ordering.extendHold(request.user.id, id, input, idempotencyKey(key)) };
  }
}

/** The signed-in agent manages hold prices only for its own shop; no endpoint accepts a shop id. */
@Controller('ownline/agent')
@UseGuards(SessionGuard)
export class OwnlineAgentHoldPlansController {
  constructor(private readonly holdPlans: OwnlineHoldPlans) {}

  @Get('hold-plans')
  async list(@Req() request: SessionRequest) { return { data: await this.holdPlans.agentPlans(request.user) }; }

  @Put('hold-plans/:days')
  async save(@Req() request: SessionRequest, @Param('days', daysPipe) days: number,
    @Body(new SchemaPipe(ownlineAgentPlanInputSchema)) input: OwnlineAgentPlanInput) {
    return { data: await this.holdPlans.savePlan(request.user, days, input) };
  }
}

@Controller('ownline/admin')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminHoldPlansController {
  constructor(private readonly holdPlans: OwnlineHoldPlans) {}

  @Get('hold-durations')
  async durations() { return { data: await this.holdPlans.durations() }; }

  @Patch('hold-durations/:days')
  async setDuration(@Req() request: SessionRequest, @Param('days', daysPipe) days: number,
    @Body(new SchemaPipe(ownlinePlanDurationInputSchema)) input: { enabled: boolean }) {
    return { data: await this.holdPlans.setDuration(request.user.id, days, input.enabled) };
  }

  @Get('shops/:id/hold-plans')
  async officialPlans(@Param('id', uuid) shopId: string) {
    return { data: await this.holdPlans.adminPlans(shopId) };
  }

  @Put('shops/:id/hold-plans/:days')
  async saveOfficialPlan(@Req() request: SessionRequest, @Param('id', uuid) shopId: string,
    @Param('days', daysPipe) days: number, @Body(new SchemaPipe(ownlineAgentPlanInputSchema)) input: OwnlineAgentPlanInput) {
    return { data: await this.holdPlans.saveOfficialPlan(request.user.id, shopId, days, input) };
  }
}
