import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import { ownlinePcWebhookCallbackInputSchema, ownlinePcWebhookSecretInputSchema } from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { ApiFailure, SchemaPipe, SignedWebhook } from '../http.js';
import { OwnlinePcWebhooks } from './pc-webhooks.js';

const tokenPipe = new SchemaPipe(z.string().regex(/^[A-Za-z0-9_-]{32,64}$/));
const uuidPipe = new SchemaPipe(z.uuid());
type RawRequest = Request & { rawBody?: Buffer };

/** PinClode pushes here; no session. The path token selects the connection, the HMAC signature authenticates it. */
@Controller('ownline/webhooks/pingcode')
export class OwnlinePcWebhookReceiver {
  constructor(private readonly webhooks: OwnlinePcWebhooks) {}

  @Post(':token')
  @HttpCode(200)
  @SignedWebhook()
  @Throttle({ default: { limit: 600, ttl: 60000 } })
  async receive(@Req() request: RawRequest, @Param('token', tokenPipe) token: string) {
    const raw = request.rawBody ?? (Buffer.isBuffer(request.body) ? request.body : undefined);
    if (!raw) throw new ApiFailure(415, 'WEBHOOK_RAW_BODY_REQUIRED', 'Webhook requires its raw request body');
    return { data: await this.webhooks.receive(token, raw, {
      eventId: request.get('x-pingcode-event-id'), timestamp: request.get('x-pingcode-timestamp'),
      signature: request.get('x-pingcode-signature'), test: request.get('x-pingcode-test'),
    }) };
  }
}

/** PinClode's application-level receive webhook: one URL and secret for the whole app; data.subject selects the user. */
@Controller('ownline/webhooks/pingcode-app')
export class OwnlinePcAppWebhookReceiver {
  constructor(private readonly webhooks: OwnlinePcWebhooks) {}

  @Post()
  @HttpCode(200)
  @SignedWebhook()
  @Throttle({ default: { limit: 1200, ttl: 60000 } })
  async receive(@Req() request: RawRequest) {
    const raw = request.rawBody ?? (Buffer.isBuffer(request.body) ? request.body : undefined);
    if (!raw) throw new ApiFailure(415, 'WEBHOOK_RAW_BODY_REQUIRED', 'Webhook requires its raw request body');
    return { data: await this.webhooks.receiveApp(raw, {
      eventId: request.get('x-pingcode-event-id'), timestamp: request.get('x-pingcode-timestamp'),
      signature: request.get('x-pingcode-signature'), test: request.get('x-pingcode-test'),
    }) };
  }
}

/** An agent sets up the receive webhook for their own PinClode account (callback URL first, then the secret). */
@Controller('ownline/agent/pc-webhook')
@UseGuards(SessionGuard)
export class OwnlineAgentPcWebhookController {
  constructor(private readonly webhooks: OwnlinePcWebhooks) {}

  @Get()
  async view(@Req() request: SessionRequest) { return { data: await this.webhooks.agentView(request.user) }; }

  @Post('route')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async issue(@Req() request: SessionRequest) { return { data: await this.webhooks.agentIssueRoute(request.user) }; }

  @Put('callback')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async saveCallback(@Req() request: SessionRequest,
    @Body(new SchemaPipe(ownlinePcWebhookCallbackInputSchema)) input: { callbackUrl: string | null }) {
    return { data: await this.webhooks.agentSaveCallbackUrl(request.user, input.callbackUrl) };
  }

  @Put()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async save(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlinePcWebhookSecretInputSchema)) input: { secret: string }) {
    return { data: await this.webhooks.agentSaveSecret(request.user, input.secret) };
  }

  @Delete()
  async remove(@Req() request: SessionRequest) { return { data: await this.webhooks.agentRemove(request.user) }; }
}

@Controller('ownline/admin/pc-webhooks')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminPcWebhookController {
  constructor(private readonly webhooks: OwnlinePcWebhooks) {}

  @Get()
  async list() { return { data: await this.webhooks.list() }; }

  @Put(':connectionId')
  async save(@Req() request: SessionRequest, @Param('connectionId', uuidPipe) connectionId: string,
    @Body(new SchemaPipe(ownlinePcWebhookSecretInputSchema)) input: { secret: string }) {
    return { data: await this.webhooks.saveSecret(request.user.id, connectionId, input.secret) };
  }

  @Delete(':connectionId')
  async remove(@Req() request: SessionRequest, @Param('connectionId', uuidPipe) connectionId: string) {
    return { data: await this.webhooks.remove(request.user.id, connectionId) };
  }
}
