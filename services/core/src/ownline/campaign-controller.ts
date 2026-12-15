import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Req, UseGuards,
  type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { mergeMap, type Observable } from 'rxjs';
import { z } from 'zod';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { SchemaPipe } from '../http.js';
import { TurnstileVerifier } from '../turnstile.js';
import {
  CAMPAIGN_KEYS, OwnlineCampaigns, campaignPatchSchema, giftBatchInputSchema, redeemInputSchema,
  type CampaignKey, type CampaignPatch, type GiftBatchInput,
} from './campaigns.js';
import { OwnlineScopes, ownlineScopeOf } from './scope.js';
import { lookupIp } from './ip-geo.js';

const keyPipe = new SchemaPipe(z.enum(CAMPAIGN_KEYS as [CampaignKey, ...CampaignKey[]]));
const uuidPipe = new SchemaPipe(z.uuid());
const claimTrialInputSchema = z.strictObject({
  turnstileToken: z.string().trim().min(1).max(4096).optional(),
}).default({});

/** Buyer side of the launch campaigns (official host only; see officialOnlyPrefixes). */
@Controller('ownline/campaigns')
@UseGuards(SessionGuard)
export class OwnlineCampaignController {
  constructor(private readonly campaigns: OwnlineCampaigns, private readonly scopes: OwnlineScopes,
    private readonly turnstile: TurnstileVerifier) {}

  @Get()
  async status(@Req() request: SessionRequest) {
    await this.campaigns.noteSignals(request.user.id, this.campaigns.signals(request));
    const shopId = await this.scopes.sellingShopId(ownlineScopeOf(request));
    const data = await this.campaigns.status(request.user.id, shopId);
    if (this.turnstile.isNativeAppRequest(request)) {
      data.trial = { ...data.trial, enabled: false, eligible: false };
    }
    return { data };
  }

  @Post('trial')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async claimTrial(@Req() request: SessionRequest,
    @Body(new SchemaPipe(claimTrialInputSchema)) input: { turnstileToken?: string }) {
    await this.turnstile.verify(request, input.turnstileToken, { allowNativeAppBypass: false });
    const shopId = await this.scopes.sellingShopId(ownlineScopeOf(request));
    const ip = (request.ip ?? '').replace(/^::ffff:/, '');
    let hosting = false;
    try { hosting = Boolean(lookupIp(ip)?.hosting); } catch { /* geo lookup is best effort */ }
    return { data: await this.campaigns.claimTrial(request.user.id, shopId, { ...this.campaigns.signals(request), hosting }) };
  }

  @Post('redeem')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async redeem(@Req() request: SessionRequest, @Body(new SchemaPipe(redeemInputSchema)) input: { code: string }) {
    return { data: await this.campaigns.redeem(request.user.id, input.code, this.campaigns.signals(request)) };
  }
}

@Controller('ownline/admin/campaigns')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminCampaignController {
  constructor(private readonly campaigns: OwnlineCampaigns) {}

  @Get()
  async list() { return { data: await this.campaigns.adminList() }; }

  @Patch(':key')
  async update(@Req() request: SessionRequest, @Param('key', keyPipe) key: CampaignKey,
    @Body(new SchemaPipe(campaignPatchSchema)) patch: CampaignPatch) {
    return { data: await this.campaigns.adminUpdate(request.user.id, key, patch) };
  }

  @Get('trial-claims')
  async trialClaims() { return { data: await this.campaigns.adminTrialClaims() }; }

  @Get('gift-batches')
  async batches() { return { data: await this.campaigns.adminBatches() }; }

  @Post('gift-batches')
  async createBatch(@Req() request: SessionRequest, @Body(new SchemaPipe(giftBatchInputSchema)) input: GiftBatchInput) {
    return { data: await this.campaigns.adminCreateBatch(request.user.id, input) };
  }

  @Get('gift-batches/:id/codes')
  async codes(@Param('id', uuidPipe) id: string) { return { data: await this.campaigns.adminBatchCodes(id) }; }

  @Patch('gift-batches/:id')
  async setBatch(@Param('id', uuidPipe) id: string, @Body(new SchemaPipe(z.strictObject({ enabled: z.boolean() }))) input: { enabled: boolean }) {
    return { data: await this.campaigns.adminSetBatch(id, input.enabled) };
  }
}

/**
 * After a successful sign-in or sign-up, remembers the account's hashed network and device (never the raw values),
 * so invite rewards between two accounts of one person can be refused. Never fails the request.
 */
@Injectable()
export class OwnlineSignalInterceptor implements NestInterceptor {
  constructor(private readonly campaigns: OwnlineCampaigns) {}
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    const path = (request.originalUrl ?? request.url ?? '').split('?')[0]!.toLowerCase().replace(/\/{2,}/g, '/').replace(/\/+$/, '');
    if (request.method !== 'POST' || !/^\/api\/(?:storefront\/v1\/)?auth\/(?:register|login|email-signin)$/.test(path)) return next.handle();
    return next.handle().pipe(mergeMap(async (result: unknown) => {
      const userId = (result as { data?: { id?: unknown } } | null)?.data?.id;
      if (typeof userId === 'string') {
        try { await this.campaigns.noteSignals(userId, this.campaigns.signals(request)); } catch (error) {
          console.error('OwnLine signal record failed', { type: error instanceof Error ? error.name : 'unknown' });
        }
      }
      return result;
    }));
  }
}
