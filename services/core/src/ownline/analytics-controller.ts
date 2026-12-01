import { Body, Controller, Get, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ownlineAnalyticsQuerySchema, ownlineAnalyticsPeopleQuerySchema, ownlineAnalyticsTimelineQuerySchema, ownlineAppAnalyticsBatchSchema, ownlineWebAnalyticsBatchSchema,
  type OwnlineAppAnalyticsBatch, type OwnlineWebAnalyticsEvent,
} from '@linepool/contracts/ownline';
import { SessionGuard } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { OwnlineAnalytics } from './analytics.js';
import { OwnlineAnalyticsReport } from './analytics-report.js';
import { OwnlineAppAnalyticsReport } from './analytics-app-report.js';
import { ownlineScopeOf, type OwnlineScopedRequest } from './scope.js';

/**
 * Buyer web batch upload. No session is required; when one exists the server fills user_id (the body cannot name one).
 * Only the official buyer web may report: shop domains answer through the same host guard, but analytics attribution is
 * official-only. The browser ignores every failure, so nothing here is allowed to affect the page.
 */
@Controller('ownline/events')
export class OwnlineAnalyticsController {
  constructor(private readonly analytics: OwnlineAnalytics) {}

  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  async ingest(@Req() request: OwnlineScopedRequest,
    @Body(new SchemaPipe(ownlineWebAnalyticsBatchSchema)) body: { events: OwnlineWebAnalyticsEvent[] }) {
    if (ownlineScopeOf(request).kind !== 'OFFICIAL') {
      throw new ApiFailure(403, 'ANALYTICS_OFFICIAL_ONLY', 'Events are accepted on the official site only');
    }
    return { data: { accepted: await this.analytics.ingest(request, body.events) } };
  }

  /** OwnLine app batch (076). Same rules: official host only, account from the session, failures ignored by the app. */
  @Post('app')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async ingestApp(@Req() request: OwnlineScopedRequest,
    @Body(new SchemaPipe(ownlineAppAnalyticsBatchSchema)) body: OwnlineAppAnalyticsBatch) {
    if (ownlineScopeOf(request).kind !== 'OFFICIAL') {
      throw new ApiFailure(403, 'ANALYTICS_OFFICIAL_ONLY', 'Events are accepted on the official site only');
    }
    return { data: { accepted: await this.analytics.ingestApp(request, body) } };
  }
}

/** Admin reporting over the raw 074 events (official site only; AdminGuard). */
@Controller('ownline/admin/analytics')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminAnalyticsController {
  constructor(private readonly report: OwnlineAnalyticsReport, private readonly appReport: OwnlineAppAnalyticsReport) {}

  @Get()
  async get(@Query(new SchemaPipe(ownlineAnalyticsQuerySchema)) query: unknown) {
    return { data: await this.report.get(query) };
  }

  /** Drill-down: the people behind one core-funnel step (2026-12-01).  */
  @Get('people')
  async people(@Query(new SchemaPipe(ownlineAnalyticsPeopleQuerySchema)) query: unknown) {
    return { data: await this.report.people(query) };
  }

  /** One person's events in the range, for the drill-down's expanded row. */
  @Get('people/timeline')
  async timeline(@Query(new SchemaPipe(ownlineAnalyticsTimelineQuerySchema)) query: unknown) {
    return { data: await this.report.timeline(query) };
  }

  /** App usage report over channel 'app' rows (076). Same range rules as the web report. */
  @Get('app')
  async getApp(@Query(new SchemaPipe(ownlineAnalyticsQuerySchema)) query: unknown) {
    return { data: await this.appReport.get(query) };
  }
}
