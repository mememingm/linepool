import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { pcConnectionInputSchema, pcMessagesQuerySchema, pcPlanInputSchema, pcReadInputSchema, pcSessionQuerySchema, pcWaitInputSchema,
  preferencesInputSchema, uuidSchema, type PcPlanInput } from '@westripa/contracts';
import { ownlineAccountProfileInputSchema } from '@westripa/contracts/ownline';
import { Authentication, SessionGuard, toUser, type SessionRequest, type UserRow } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { PcConnections } from '../pc/connections.js';
import { userScopeOf } from '../shop-scope.js';
import { RegistrationEmail } from '../registration-email.js';
import { Throttle } from '@nestjs/throttler';
const profileInput = ownlineAccountProfileInputSchema;

/** OwnLine's shared profile route preserves the nickname payload and also supports email/password updates. */
@Controller('account')
@UseGuards(SessionGuard)
export class OwnlineAccountController {
  constructor(private readonly db: Database, private readonly environment: Environment, private readonly authentication: Authentication,
    private readonly registrationEmail: RegistrationEmail) {}

  @Get()
  async account(@Req() request: SessionRequest) {
    const isDuplex = this.environment.siteId === 'duplex';
    const teamSelect = isDuplex
      ? `,tm.agent_id AS team_agent_id,tm.member_status AS team_member_status,
          COALESCE(ts_member.team_name, ta_member.name, ts_owner.team_name) AS team_name,
          COALESCE(ts_member.enabled, true) AS team_enabled`
      : '';
    const teamJoin = isDuplex
      ? `LEFT JOIN duplex_team_members tm ON tm.user_id=u.id
         LEFT JOIN agents ta_member ON ta_member.id=tm.agent_id
         LEFT JOIN duplex_team_settings ts_member ON ts_member.agent_id=tm.agent_id
         LEFT JOIN agents ta_owner ON ta_owner.user_id=u.id
         LEFT JOIN duplex_team_settings ts_owner ON ts_owner.agent_id=ta_owner.id`
      : '';
    const { rows: [row] } = await this.db.query<UserRow & { phone_number: string | null }>(`SELECT u.*,COALESCE(p.available_points,0) AS points_balance,
      (SELECT id FROM agents WHERE user_id=u.id) AS agent_id${teamSelect} FROM users u LEFT JOIN point_accounts p ON p.user_id=u.id ${teamJoin} WHERE u.id=$1`, [request.user.id]);
    if (!row) throw new ApiFailure(401, 'UNAUTHENTICATED', 'Login is required');
    return { data: { ...toUser(row, isDuplex), phoneNumber: row.phone_number, preferences: { expiryNotice: row.expiry_notice, language: 'zh-CN' },
      sandboxEnabled: this.environment.values.LOCAL_SANDBOX && this.environment.values.NODE_ENV !== 'production' } };
  }

  @Patch('profile')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async profile(@Req() request: SessionRequest, @Body(new SchemaPipe(profileInput)) input: z.infer<typeof profileInput>) {
    const profile = 'field' in input ? input : { field: 'displayName' as const, displayName: input.displayName };
    // Registration proves the email with a code; a plain email change would skip that and let anyone claim an address.
    // OwnLine has no email-change screen, so the API refuses it while verification is on.
    if (profile.field === 'email' && this.registrationEmail.required) {
      throw new ApiFailure(409, 'EMAIL_CHANGE_UNAVAILABLE', 'Email changes need verification and are not available yet');
    }
    return { data: await this.authentication.updateProfile(request.user.id, request.sessionToken, profile, userScopeOf(request)) };
  }

  @Patch('preferences')
  async preferences(@Req() request: SessionRequest, @Body(new SchemaPipe(preferencesInputSchema)) input: z.infer<typeof preferencesInputSchema>) {
    await this.db.query('UPDATE users SET expiry_notice=$2 WHERE id=$1', [request.user.id, input.expiryNotice]);
    return { data: { expiryNotice: input.expiryNotice, language: 'zh-CN' } };
  }
}

/** Shared trusted-PC data operations without registering LinePool shop product or aftersales controllers. */
@Controller('pc')
@UseGuards(SessionGuard)
export class OwnlinePcController {
  constructor(private readonly connections: PcConnections, private readonly db: Database, private readonly environment: Environment) {}
  /** Last read-log time per operator + number filter; the console polls, so one entry per 10 minutes is enough. */
  private readonly smsViewLogged = new Map<string, number>();
  /** The operator console shows buyers' SMS text and codes, so each view is recorded in admin_audit (071 retention scope). */
  private async logSmsView(userId: string, numberId: string | undefined, page: number) {
    const key = `${userId}:${numberId ?? 'all'}`;
    const now = Date.now();
    if ((this.smsViewLogged.get(key) ?? 0) > now - 10 * 60_000) return;
    this.smsViewLogged.set(key, now);
    if (this.smsViewLogged.size > 5_000) {
      for (const [k, at] of this.smsViewLogged) if (at <= now - 10 * 60_000) this.smsViewLogged.delete(k);
    }
    await this.db.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
      VALUES($1,'OWNLINE_SMS_VIEW',$2,'Operator viewed SMS list',NULL,$3::jsonb)`,
    [userId, numberId ?? 'all-numbers', JSON.stringify({ numberId: numberId ?? null, page })])
      .catch(error => console.error('OwnLine SMS view log failed', { type: error instanceof Error ? error.name : 'unknown' }));
  }
  @Get('session')
  async session(@Req() request: SessionRequest, @Query(new SchemaPipe(pcSessionQuerySchema)) query?: z.infer<typeof pcSessionQuerySchema>) {
    return { data: await this.connections.session(request.user, query) };
  }
  @Patch('connection')
  async capabilities(@Req() request: SessionRequest, @Body(new SchemaPipe(pcConnectionInputSchema)) input: z.infer<typeof pcConnectionInputSchema>) {
    return { data: await this.connections.capabilities(request.user, input.enabledCapabilities) };
  }
  @Get('messages')
  async messages(@Req() request: SessionRequest, @Query(new SchemaPipe(pcMessagesQuerySchema)) input: z.infer<typeof pcMessagesQuerySchema>) {
    const result = await this.connections.messages(request.user, input);
    await this.logSmsView(request.user.id, input.numberId, input.page);
    return result;
  }
  /** Per-day counts for the console trend chart (the message list is paged, so it cannot be counted client-side). */
  @Get('messages/daily')
  async daily(@Req() request: SessionRequest, @Query(new SchemaPipe(z.object({ days: z.coerce.number().int().min(1).max(90).default(30),
    tz: z.string().max(64).optional() }))) input: { days: number; tz?: string }) {
    // Use the browser's zone only if PostgreSQL knows it (its tzdata can lag Node's); otherwise the configured zone.
    const known = input.tz ? (await this.db.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [input.tz])).rowCount : 0;
    return { data: await this.connections.dailyCounts(request.user, input.days, known ? input.tz! : this.environment.values.OWNLINE_TIME_ZONE) };
  }
  @Post('messages/read')
  async read(@Req() request: SessionRequest, @Body(new SchemaPipe(pcReadInputSchema)) input: z.infer<typeof pcReadInputSchema>) {
    return { data: await this.connections.read(request.user, input.ids) };
  }
  @Post('wait')
  async wait(@Req() request: SessionRequest, @Body(new SchemaPipe(pcWaitInputSchema)) input: z.infer<typeof pcWaitInputSchema>) {
    return { data: await this.connections.wait(request.user, request.sessionToken, input) };
  }
  @Post('plans')
  async createPlan(@Req() request: SessionRequest, @Body(new SchemaPipe(pcPlanInputSchema)) input: PcPlanInput) {
    return { data: await this.connections.savePlan(request.user, input) };
  }
  @Patch('plans/:id')
  async plan(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(pcPlanInputSchema)) input: PcPlanInput) {
    return { data: await this.connections.savePlan(request.user, input, id) };
  }
  @Delete('plans/:id')
  async archivePlan(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string) {
    return { data: await this.connections.archivePlan(request.user, id) };
  }
}
