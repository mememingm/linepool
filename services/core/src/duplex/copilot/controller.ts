import { Body, Controller, Param, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  duplexCopilotDraftInputSchema,
  duplexCopilotSummarizeInputSchema,
  type DuplexCopilotDraftInput,
  type DuplexCopilotSummarizeInput,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../../authentication.js';
import { SchemaPipe } from '../../http.js';
import { DuplexCopilotService } from './service.js';

const uuid = z.string().uuid();
const peerSchema = z.string().min(1).max(40);
const summarizeBodySchema = z.preprocess(value => (value === undefined ? {} : value), duplexCopilotSummarizeInputSchema);

/**
 * Duplex-only SMS Copilot REST endpoints. Registered ONLY when SITE_ID === 'duplex'.
 * Draft-only: never sends SMS and never writes to duplex_outbound_messages.
 */
@Controller('duplex/leases')
@UseGuards(SessionGuard)
export class DuplexCopilotController {
  constructor(private readonly copilot: DuplexCopilotService) {}

  @Post(':leaseId/threads/:peer/copilot/summarize')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  async summarize(
    @Req() request: SessionRequest,
    @Param('leaseId', new SchemaPipe(uuid)) leaseId: string,
    @Param('peer', new SchemaPipe(peerSchema)) peer: string,
    @Body(new SchemaPipe(summarizeBodySchema)) input: DuplexCopilotSummarizeInput,
  ) {
    return { data: await this.copilot.summarize(request.user.id, leaseId, peer, input) };
  }

  @Post(':leaseId/threads/:peer/copilot/draft')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  async draft(
    @Req() request: SessionRequest,
    @Param('leaseId', new SchemaPipe(uuid)) leaseId: string,
    @Param('peer', new SchemaPipe(peerSchema)) peer: string,
    @Body(new SchemaPipe(duplexCopilotDraftInputSchema)) input: DuplexCopilotDraftInput,
  ) {
    return { data: await this.copilot.draft(request.user.id, leaseId, peer, input) };
  }
}
