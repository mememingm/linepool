import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { gzipSync } from 'node:zlib';
import { z } from 'zod';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { SchemaPipe, SignedWebhook } from '../http.js';
import { OwnlineHeroSms, herosmsAddInputSchema, type HerosmsAddInput, type HeroSmsReply } from './herosms.js';

/** JSON reply in HeroSMS's format; gzip when the caller accepts it (HeroSMS uses gzip for requests and responses). */
export function sendHeroSmsReply(request: Request, response: Response, reply: HeroSmsReply) {
  const json = Buffer.from(JSON.stringify(reply.body), 'utf8');
  response.status(reply.httpStatus);
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Vary', 'Accept-Encoding');
  if (/\bgzip\b/i.test(request.get('accept-encoding') ?? '')) {
    response.setHeader('Content-Encoding', 'gzip');
    response.end(gzipSync(json));
    return;
  }
  response.end(json);
}

/**
 * HeroSMS Protocol API: one URL, the `action` field picks the operation. No session or Origin (a server-to-server
 * call): the shared HeroSMS key in the body authenticates every request before anything is read or written, which is
 * what @SignedWebhook() declares to the Origin guard. Gzip request bodies are inflated by the JSON parser mounted for
 * this path in http-configuration.ts. Disabled (404) unless HEROSMS_ENABLED=true.
 */
@Controller('partners/herosms')
export class OwnlineHeroSmsProtocolController {
  constructor(private readonly herosms: OwnlineHeroSms) {}

  @Post()
  @HttpCode(200)
  @SignedWebhook()
  // GET_COUNT every 10-20 s plus bursts of concurrent GET_NUMBER (HeroSMS tests 30 at once).
  @Throttle({ default: { limit: 6000, ttl: 60000 } })
  async handle(@Req() request: Request, @Res() response: Response) {
    sendHeroSmsReply(request, response, await this.herosms.handle(request.body));
  }
}

const eligibleQuerySchema = z.object({
  search: z.string().trim().max(32).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

/** Official console: the HeroSMS pool (list, eligible numbers, add, disable, enable) and the integration status. */
@Controller('ownline/admin/herosms')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminHeroSmsController {
  constructor(private readonly herosms: OwnlineHeroSms) {}

  @Get()
  async status() { return { data: await this.herosms.status() }; }

  @Get('numbers')
  async numbers() { return { data: await this.herosms.listPool() }; }

  @Get('eligible')
  async eligible(@Query(new SchemaPipe(eligibleQuerySchema)) query: z.infer<typeof eligibleQuerySchema>) {
    return { data: await this.herosms.eligible(query) };
  }

  @Post('numbers')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async add(@Req() request: SessionRequest, @Body(new SchemaPipe(herosmsAddInputSchema)) input: HerosmsAddInput) {
    return { data: await this.herosms.add(request.user.id, input) };
  }

  @Post('numbers/:id/disable')
  async disable(@Req() request: SessionRequest, @Param('id', new SchemaPipe(z.uuid())) id: string) {
    return { data: await this.herosms.disable(request.user.id, id) };
  }

  @Post('numbers/:id/enable')
  async enable(@Req() request: SessionRequest, @Param('id', new SchemaPipe(z.uuid())) id: string) {
    return { data: await this.herosms.enable(request.user.id, id) };
  }
}
