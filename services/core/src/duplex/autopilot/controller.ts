import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  duplexAutopilotCampaignCreateInputSchema,
  duplexAutopilotLeadsImportInputSchema,
  duplexAutopilotLineBatchConfigureInputSchema,
  duplexAutopilotPlaybookInputSchema,
  duplexAutopilotSettingsUpdateInputSchema,
  type DuplexAutopilotCampaignCreateInput,
  type DuplexAutopilotLeadsImportInput,
  type DuplexAutopilotLineBatchConfigureInput,
  type DuplexAutopilotPlaybookInput,
  type DuplexAutopilotSettingsUpdateInput,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../../authentication.js';
import { SchemaPipe } from '../../http.js';
import { DuplexAutopilotService } from './service.js';

const uuidPipe = new SchemaPipe(z.uuid());
const peerPipe = new SchemaPipe(z.string().trim().min(5).max(32));
const addDncSchema = z.strictObject({
  peers: z.array(z.string().trim().min(7).max(32)).min(1).max(1000),
  reason: z.string().trim().max(60).optional(),
});

@Controller('duplex/agent/autopilot')
@UseGuards(SessionGuard)
export class DuplexAgentAutopilotController {
  constructor(private readonly autopilot: DuplexAutopilotService) {}

  @Get('overview')
  async overview(@Req() request: SessionRequest) {
    return { data: await this.autopilot.overview(request.user) };
  }

  @Patch('settings')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async updateSettings(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexAutopilotSettingsUpdateInputSchema)) input: DuplexAutopilotSettingsUpdateInput,
  ) {
    return { data: await this.autopilot.updateSettings(request.user, input) };
  }

  @Post('settings/test-telegram')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async testTelegram(@Req() request: SessionRequest) {
    return { data: await this.autopilot.sendTestTelegram(request.user) };
  }

  @Get('playbooks')
  async listPlaybooks(@Req() request: SessionRequest) {
    return { data: await this.autopilot.listPlaybooks(request.user) };
  }

  @Post('playbooks')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async createPlaybook(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexAutopilotPlaybookInputSchema)) input: DuplexAutopilotPlaybookInput,
  ) {
    return { data: await this.autopilot.createPlaybook(request.user, input) };
  }

  @Patch('playbooks/:id')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async updatePlaybook(
    @Req() request: SessionRequest,
    @Param('id', uuidPipe) id: string,
    @Body(new SchemaPipe(duplexAutopilotPlaybookInputSchema)) input: DuplexAutopilotPlaybookInput,
  ) {
    return { data: await this.autopilot.updatePlaybook(request.user, id, input) };
  }

  @Delete('playbooks/:id')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async deletePlaybook(@Req() request: SessionRequest, @Param('id', uuidPipe) id: string) {
    return { data: await this.autopilot.deletePlaybook(request.user, id) };
  }

  @Get('lines')
  async listLines(@Req() request: SessionRequest) {
    return { data: await this.autopilot.listLines(request.user) };
  }

  @Post('lines/configure')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async configureLines(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexAutopilotLineBatchConfigureInputSchema)) input: DuplexAutopilotLineBatchConfigureInput,
  ) {
    return { data: await this.autopilot.batchConfigureLines(request.user, input) };
  }

  @Post('lines/:leaseId/reset-circuit')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async resetCircuit(@Req() request: SessionRequest, @Param('leaseId', uuidPipe) leaseId: string) {
    return { data: await this.autopilot.resetLineCircuit(request.user, leaseId) };
  }

  @Get('campaigns')
  async listCampaigns(@Req() request: SessionRequest) {
    return { data: await this.autopilot.listCampaigns(request.user) };
  }

  @Post('campaigns')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async createCampaign(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexAutopilotCampaignCreateInputSchema)) input: DuplexAutopilotCampaignCreateInput,
  ) {
    return { data: await this.autopilot.createCampaign(request.user, input) };
  }

  @Post('campaigns/:id/leads')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async importLeads(
    @Req() request: SessionRequest,
    @Param('id', uuidPipe) id: string,
    @Body(new SchemaPipe(duplexAutopilotLeadsImportInputSchema)) input: DuplexAutopilotLeadsImportInput,
  ) {
    return { data: await this.autopilot.importCampaignLeads(request.user, id, input) };
  }

  @Post('campaigns/:id/start')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async startCampaign(@Req() request: SessionRequest, @Param('id', uuidPipe) id: string) {
    return { data: await this.autopilot.setCampaignStatus(request.user, id, 'RUNNING') };
  }

  @Post('campaigns/:id/pause')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async pauseCampaign(@Req() request: SessionRequest, @Param('id', uuidPipe) id: string) {
    return { data: await this.autopilot.setCampaignStatus(request.user, id, 'PAUSED') };
  }

  @Post('campaigns/:id/stop')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async stopCampaign(@Req() request: SessionRequest, @Param('id', uuidPipe) id: string) {
    return { data: await this.autopilot.setCampaignStatus(request.user, id, 'STOPPED') };
  }

  @Get('threads')
  async listThreads(
    @Req() request: SessionRequest,
    @Query('stage') stage?: string,
    @Query('handoffOnly') handoffOnly?: string,
  ) {
    return { data: await this.autopilot.listThreads(request.user, { stage, handoffOnly: handoffOnly === 'true' }) };
  }

  @Post('threads/:leaseId/:peer/takeover')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async takeoverThread(
    @Req() request: SessionRequest,
    @Param('leaseId', uuidPipe) leaseId: string,
    @Param('peer', peerPipe) peer: string,
  ) {
    return { data: await this.autopilot.setThreadTakeover(request.user, leaseId, peer, true) };
  }

  @Post('threads/:leaseId/:peer/resume')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async resumeThread(
    @Req() request: SessionRequest,
    @Param('leaseId', uuidPipe) leaseId: string,
    @Param('peer', peerPipe) peer: string,
  ) {
    return { data: await this.autopilot.setThreadTakeover(request.user, leaseId, peer, false) };
  }

  @Get('dnc')
  async listDnc(@Req() request: SessionRequest) {
    return { data: await this.autopilot.listDnc(request.user) };
  }

  @Post('dnc')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async addDnc(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(addDncSchema)) input: z.infer<typeof addDncSchema>,
  ) {
    return { data: await this.autopilot.addDnc(request.user, input.peers, input.reason) };
  }

  @Delete('dnc/:peer')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async removeDnc(@Req() request: SessionRequest, @Param('peer', peerPipe) peer: string) {
    return { data: await this.autopilot.removeDnc(request.user, peer) };
  }

  @Get('audit-logs')
  async listAuditLogs(@Req() request: SessionRequest) {
    return { data: await this.autopilot.listAuditLogs(request.user) };
  }
}

@Controller('duplex/leases/:leaseId/autopilot')
@UseGuards(SessionGuard)
export class DuplexEmployeeAutopilotController {
  constructor(private readonly autopilot: DuplexAutopilotService) {}

  @Get('status')
  async status(@Req() request: SessionRequest, @Param('leaseId', uuidPipe) leaseId: string) {
    return { data: await this.autopilot.employeeLeaseStatus(request.user.id, leaseId) };
  }

  @Post('threads/:peer/takeover')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async takeover(
    @Req() request: SessionRequest,
    @Param('leaseId', uuidPipe) leaseId: string,
    @Param('peer', peerPipe) peer: string,
  ) {
    return { data: await this.autopilot.employeeSetTakeover(request.user.id, leaseId, peer, true) };
  }

  @Post('threads/:peer/resume')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async resume(
    @Req() request: SessionRequest,
    @Param('leaseId', uuidPipe) leaseId: string,
    @Param('peer', peerPipe) peer: string,
  ) {
    return { data: await this.autopilot.employeeSetTakeover(request.user.id, leaseId, peer, false) };
  }
}
