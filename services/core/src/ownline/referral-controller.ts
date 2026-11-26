import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ownlinePageQuerySchema } from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { SchemaPipe } from '../http.js';
import { OwnlineReferrals } from './referral.js';

/** Buyer referral pages (official host only; see officialOnlyPrefixes). */
@Controller('ownline/referral')
@UseGuards(SessionGuard)
export class OwnlineReferralController {
  constructor(private readonly referrals: OwnlineReferrals) {}

  @Get()
  async overview(@Req() request: SessionRequest) {
    return { data: await this.referrals.overview(request.user.id) };
  }

  @Get('friends')
  async friends(@Req() request: SessionRequest, @Query(new SchemaPipe(ownlinePageQuerySchema)) input: { cursor?: string; limit: number }) {
    return { data: await this.referrals.friends(request.user.id, input) };
  }

  @Get('rewards')
  async rewards(@Req() request: SessionRequest, @Query(new SchemaPipe(ownlinePageQuerySchema)) input: { cursor?: string; limit: number }) {
    return { data: await this.referrals.rewards(request.user.id, input) };
  }
}
