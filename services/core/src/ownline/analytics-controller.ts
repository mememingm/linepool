import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ownlineAnalyticsQuerySchema, ownlineAnalyticsPeopleQuerySchema, ownlineAnalyticsTimelineQuerySchema,
  ownlineAppAnalyticsBatchSchema, ownlineWebAnalyticsBatchSchema,
  ownlineAppAnalyticsPeopleQuerySchema, ownlineAppAnalyticsTimelineQuerySchema,
  ownlineAdminInsightsUsersQuerySchema, ownlineAnalyticsInsightsQuerySchema, ownlineCohortPeopleQuerySchema,
  type OwnlineAppAnalyticsBatch, type OwnlineWebAnalyticsEvent,
} from '@westripa/contracts/ownline';
import { SessionGuard } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { OwnlineAnalytics } from './analytics.js';
import { OwnlineAnalyticsReport } from './analytics-report.js';
import { OwnlineAppAnalyticsReport } from './analytics-app-report.js';
import { OwnlineAnalyticsInsights } from './analytics-insights.js';
import { ownlineScopeOf, type OwnlineScopedRequest } from './scope.js';

/**
 * Buyer web & app batch upload. No session is required; when one exists the server fills user_id.
 * Exposes both `/ownline/events/app` and `/ownline/app-events`.
 */
@Controller('ownline')
export class OwnlineAnalyticsController {
  constructor(private readonly analytics: OwnlineAnalytics) {}

  @Post('events')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  async ingest(@Req() request: OwnlineScopedRequest,
    @Body(new SchemaPipe(ownlineWebAnalyticsBatchSchema)) body: { events: OwnlineWebAnalyticsEvent[] }) {
    if (ownlineScopeOf(request).kind !== 'OFFICIAL') {
      throw new ApiFailure(403, 'ANALYTICS_OFFICIAL_ONLY', 'Events are accepted on the official site only');
    }
    return { data: { accepted: await this.analytics.ingest(request, body.events) } };
  }

  /** App batch (076/084). Same rules: official host only, account from the session, failures ignored by the app. */
  @Post('events/app')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async ingestApp(@Req() request: OwnlineScopedRequest,
    @Body(new SchemaPipe(ownlineAppAnalyticsBatchSchema)) body: OwnlineAppAnalyticsBatch) {
    if (ownlineScopeOf(request).kind !== 'OFFICIAL') {
      throw new ApiFailure(403, 'ANALYTICS_OFFICIAL_ONLY', 'Events are accepted on the official site only');
    }
    return { data: { accepted: await this.analytics.ingestApp(request, body) } };
  }
  @Post('app-events')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async ingestAppAlias(@Req() request: OwnlineScopedRequest,
    @Body(new SchemaPipe(ownlineAppAnalyticsBatchSchema)) body: OwnlineAppAnalyticsBatch) {
    return this.ingestApp(request, body);
  }
}

/**
 * Admin reporting over raw 074/076/084 events + business fact tables (official site only; AdminGuard).
 * Exposes both `/ownline/admin/analytics/*` and `/ownline/admin/app-analytics`, `/ownline/admin/insights/*` aliases.
 */
@Controller('ownline/admin')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminAnalyticsController {
  constructor(
    private readonly report: OwnlineAnalyticsReport,
    private readonly appReport: OwnlineAppAnalyticsReport,
    private readonly insightsService: OwnlineAnalyticsInsights,
  ) {}

  @Get('analytics')
  async get(@Query(new SchemaPipe(ownlineAnalyticsQuerySchema)) query: unknown) {
    return { data: await this.report.get(query) };
  }

  /** Drill-down: the people behind one core-funnel step (2026-12-01). */
  @Get('analytics/people')
  async people(@Query(new SchemaPipe(ownlineAnalyticsPeopleQuerySchema)) query: unknown) {
    return { data: await this.report.people(query) };
  }

  /** One person's events in the range, for the drill-down's expanded row. */
  @Get('analytics/people/timeline')
  async timeline(@Query(new SchemaPipe(ownlineAnalyticsTimelineQuerySchema)) query: unknown) {
    return { data: await this.report.timeline(query) };
  }

  /** App usage report over channel 'app' rows (076/084). Same range rules as the web report. */
  @Get('analytics/app')
  async getApp(@Query(new SchemaPipe(ownlineAnalyticsQuerySchema)) query: unknown) {
    return { data: await this.appReport.get(query) };
  }

  @Get('app-analytics')
  async getAppAlias(@Query(new SchemaPipe(ownlineAnalyticsQuerySchema)) query: unknown) {
    return this.getApp(query);
  }

  /** App funnel step drill-down: installs/accounts behind one step. */
  @Get('analytics/app/people')
  async appPeople(@Query(new SchemaPipe(ownlineAppAnalyticsPeopleQuerySchema)) query: unknown) {
    return { data: await this.appReport.people(query) };
  }

  @Get('app-analytics/people')
  async appPeopleAlias(@Query(new SchemaPipe(ownlineAppAnalyticsPeopleQuerySchema)) query: unknown) {
    return this.appPeople(query);
  }

  /** One app install's event trail inside the range. */
  @Get('analytics/app/people/timeline')
  async appTimeline(@Query(new SchemaPipe(ownlineAppAnalyticsTimelineQuerySchema)) query: unknown) {
    return { data: await this.appReport.timeline(query) };
  }

  @Get('app-analytics/people/timeline')
  async appTimelineAlias(@Query(new SchemaPipe(ownlineAppAnalyticsTimelineQuerySchema)) query: unknown) {
    return this.appTimeline(query);
  }

  /** User 360° list: full-DB summary + per-user retention, number utilization, SMS and LTV. */
  @Get('analytics/users')
  async users(@Query(new SchemaPipe(ownlineAdminInsightsUsersQuerySchema)) query: unknown) {
    return { data: await this.insightsService.users(query) };
  }

  @Get('insights/users')
  async usersAlias(@Query(new SchemaPipe(ownlineAdminInsightsUsersQuerySchema)) query: unknown) {
    return this.users(query);
  }

  /** Single-user 360° profile: 30-day activity calendar, per-number lease utilization, unified Web+App timeline. */
  @Get('analytics/users/:id')
  async userDetail(@Param('id') id: string, @Query('tz') tz?: string) {
    return { data: await this.insightsService.userDetail(id, tz) };
  }

  @Get('insights/users/:id')
  async userDetailAlias(@Param('id') id: string, @Query('tz') tz?: string) {
    return this.userDetail(id, tz);
  }

  /** Cohort retention matrix, lease renewal rate, active number utilization & OTP platform performance. */
  @Get('analytics/insights')
  async insights(@Query(new SchemaPipe(ownlineAnalyticsInsightsQuerySchema)) query: unknown) {
    return { data: await this.insightsService.insights(query) };
  }

  @Get('insights')
  async insightsAlias(@Query(new SchemaPipe(ownlineAnalyticsInsightsQuerySchema)) query: unknown) {
    return this.insights(query);
  }

  /** Drill-down into one cohort retention cell (retained vs churned users/installs). */
  @Get('analytics/insights/cohort-people')
  async cohortPeople(@Query(new SchemaPipe(ownlineCohortPeopleQuerySchema)) query: unknown) {
    return { data: await this.insightsService.cohortPeople(query) };
  }

  @Get('insights/cohort-people')
  async cohortPeopleAlias(@Query(new SchemaPipe(ownlineCohortPeopleQuerySchema)) query: unknown) {
    return this.cohortPeople(query);
  }
}
