import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { compensatePoints, lockPointAccount, type WalletClient } from '../points-wallet.js';
import { addBonus } from './funding.js';
import { ownlineCursor, ownlinePage } from './messaging-access.js';

/**
 * Buyer feedback (migration 075, 2026-11-25): the app's 我的 → 意见反馈 sends a short text and an optional contact;
 * admins read it in the console and mark it read / done. A user may send at most 10 a day.
 */
export const feedbackInputSchema = z.strictObject({
  body: z.string().trim().min(1).max(2000),
  contact: z.string().trim().max(120).optional(),
  source: z.enum(['APP', 'WEB']).default('APP'),
  appVersion: z.string().trim().max(32).optional(),
  device: z.string().trim().max(80).optional(),
  lang: z.string().trim().max(8).optional(),
});
export type FeedbackInput = z.infer<typeof feedbackInputSchema>;

const feedbackStatus = z.enum(['NEW', 'READ', 'DONE']);
const statusSchema = z.strictObject({ status: feedbackStatus, expectedStatus: feedbackStatus });
const listQuerySchema = z.strictObject({
  status: z.enum(['NEW', 'READ', 'DONE', 'ALL']).default('ALL'),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const DAILY_LIMIT = 10;

/**
 * Feedback rewards (2026-12-04): an administrator can thank a user for useful feedback with $1 / $3 / $5 of gift
 * balance (赠送金), once per feedback and at most $10 per user per calendar month (Asia/Shanghai). The credit is the
 * same as the admin points grant (COMPENSATION ledger row + bonus bucket, so it is spend-only and spent first) and is
 * gated by the same ADMIN_POINTS_GRANT_ENABLED switch. No schema change: the ledger's unique
 * (account_id,type,business_id) identity with business ID `ownline_feedback_reward:<feedback id>` is the once-only
 * record, and the monthly cap sums those rows. 1 point = 1 US cent.
 */
export const FEEDBACK_REWARD_POINTS = [100, 300, 500] as const;
export const FEEDBACK_REWARD_MONTHLY_CAP = 1000;
const FEEDBACK_REWARD_PREFIX = 'ownline_feedback_reward:';
const FEEDBACK_REWARD_TIME_ZONE = 'Asia/Shanghai';
const rewardSchema = z.strictObject({ points: z.union([z.literal(100), z.literal(300), z.literal(500)]) });
type RewardRow = { points: number; rewarded_at: Date; actor: string | null };
const rewardView = (row: RewardRow) => ({ points: row.points, rewardedAt: row.rewarded_at.toISOString(), rewardedBy: row.actor });

@Injectable()
export class OwnlineFeedback {
  constructor(private readonly db: Database, private readonly environment: Environment) {}
  private get rewardEnabled() {
    return this.environment.siteId === 'ownline' && this.environment.values.ADMIN_POINTS_GRANT_ENABLED;
  }

  async send(userId: string, input: FeedbackInput) {
    const isDuplex = this.environment.siteId === 'duplex';
    const teamClause = isDuplex
      ? ' AND NOT EXISTS (SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=users.id)'
      : '';
    return this.db.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`ownline:feedback:${userId}`]);
      const { rows: [buyer] } = await client.query<{ ok: boolean }>(
        `SELECT (auth_kind='LOCAL' AND role='USER' AND shop_id IS NULL AND account_status='ACTIVE'${teamClause}) AS ok
         FROM users WHERE id=$1 FOR SHARE`,
        [userId],
      );
      if (!buyer?.ok) {
        throw new ApiFailure(403, 'SELF_SERVICE_REQUIRED', 'Feedback is available to official buyer accounts only');
      }
      const { rows: [count] } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ownline_feedback WHERE user_id=$1 AND created_at>statement_timestamp()-interval '24 hours'`, [userId]);
      if ((count?.n ?? 0) >= DAILY_LIMIT) throw new ApiFailure(429, 'FEEDBACK_TOO_MANY', 'Too much feedback today; please try again tomorrow');
      const { rows: [row] } = await client.query<{ id: string; created_at: Date }>(
        `INSERT INTO ownline_feedback(user_id,body,contact,source,app_version,device,lang,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,statement_timestamp()) RETURNING id,created_at`,
        [userId, input.body, input.contact || null, input.source, input.appVersion || null, input.device || null, input.lang || null]);
      return { id: row!.id, createdAt: row!.created_at.toISOString() };
    });
  }

  async adminList({ status, cursor, limit }: z.infer<typeof listQuerySchema>) {
    const scope = `admin:feedback:${status}`;
    const position = ownlineCursor(cursor, scope);
    const { rows } = await this.db.query<{
      id: string; body: string; contact: string | null; source: string; app_version: string | null; device: string | null;
      lang: string | null; status: string; created_at: Date; cursor_time: string; email: string; display_name: string | null;
      user_id: string | null; reward_points: number | null; rewarded_at: Date | null; reward_actor: string | null;
    }>(`SELECT f.id,f.body,f.contact,f.source,f.app_version,f.device,f.lang,f.status,f.created_at,u.email,u.display_name,f.user_id,
          reward.delta AS reward_points,reward.created_at AS rewarded_at,
          COALESCE(NULLIF(actor.display_name,''),actor.email) AS reward_actor,
          to_char(f.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
        FROM ownline_feedback f JOIN users u ON u.id=f.user_id
        LEFT JOIN point_accounts wallet ON wallet.user_id=f.user_id
        LEFT JOIN point_ledger reward ON reward.account_id=wallet.id AND reward.type='COMPENSATION'
          AND reward.business_id='${FEEDBACK_REWARD_PREFIX}'||f.id::text
        LEFT JOIN users actor ON actor.id::text=reward.request_payload->>'actorId'
        WHERE ($1='ALL' OR f.status=$1) AND ($2::timestamptz IS NULL OR (f.created_at,f.id)<($2::timestamptz,$3::uuid))
        ORDER BY f.created_at DESC,f.id DESC LIMIT $4`, [status, position?.time ?? null, position?.id ?? null, limit + 1]);
    const { items, nextCursor } = ownlinePage(rows, limit, scope, row => row.cursor_time);
    const { rows: [counts] } = await this.db.query<{ fresh: number; total: number }>(
      `SELECT count(*) FILTER (WHERE status='NEW')::int AS fresh, count(*)::int AS total FROM ownline_feedback`);
    return {
      counts: { new: counts?.fresh ?? 0, total: counts?.total ?? 0 },
      rewards: { enabled: this.rewardEnabled, points: [...FEEDBACK_REWARD_POINTS], monthlyCapPoints: FEEDBACK_REWARD_MONTHLY_CAP },
      nextCursor,
      items: items.map(row => ({
        id: row.id, body: row.body, contact: row.contact, source: row.source, appVersion: row.app_version, device: row.device,
        lang: row.lang, status: row.status, createdAt: row.created_at.toISOString(), email: row.email, displayName: row.display_name,
        userId: row.user_id,
        reward: row.reward_points !== null && row.rewarded_at ? rewardView({ points: row.reward_points, rewarded_at: row.rewarded_at, actor: row.reward_actor }) : null,
      })),
    };
  }

  async adminSetStatus(id: string, { status, expectedStatus }: z.infer<typeof statusSchema>) {
    const { rowCount } = await this.db.query('UPDATE ownline_feedback SET status=$2 WHERE id=$1 AND status=$3', [id, status, expectedStatus]);
    if (!rowCount) {
      const { rows: [current] } = await this.db.query('SELECT 1 FROM ownline_feedback WHERE id=$1', [id]);
      if (!current) throw new ApiFailure(404, 'NOT_FOUND', 'Feedback not found');
      throw new ApiFailure(409, 'FEEDBACK_STATUS_CONFLICT', 'Feedback status changed. Review the latest status and try again.');
    }
    return { id, status };
  }

  /** Credits gift balance for one feedback; a second reward for the same feedback is refused, never doubled. */
  async adminReward(actorId: string, id: string, { points }: z.infer<typeof rewardSchema>) {
    if (this.environment.siteId !== 'ownline') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    if (!this.rewardEnabled) throw new ApiFailure(403, 'ADMIN_POINTS_GRANT_DISABLED', 'Manual point grants are disabled on this deployment');
    const businessId = `${FEEDBACK_REWARD_PREFIX}${id}`;
    return this.db.transaction(async client => {
      // The feedback row lock serializes rewards for one feedback; the user/account lock below serializes the cap.
      const { rows: [feedback] } = await client.query<{ user_id: string | null }>(
        'SELECT user_id FROM ownline_feedback WHERE id=$1 FOR UPDATE', [id]);
      if (!feedback) throw new ApiFailure(404, 'NOT_FOUND', 'Feedback not found');
      if (!feedback.user_id) throw new ApiFailure(409, 'FEEDBACK_ANONYMOUS', 'Anonymous feedback cannot be rewarded');
      const userId = feedback.user_id;
      const { rows: [targetUser] } = await client.query<{ id: string; shop_id: string | null; auth_kind: string; account_status: string }>(
        'SELECT id,shop_id,auth_kind,account_status FROM users WHERE id=$1 FOR UPDATE', [userId]);
      if (!targetUser) throw new ApiFailure(404, 'NOT_FOUND', 'User not found');
      if (targetUser.shop_id !== null) {
        throw new ApiFailure(409, 'OFFICIAL_USER_REQUIRED', 'Feedback rewards are only available for official site users');
      }
      if (targetUser.auth_kind !== 'LOCAL' || targetUser.account_status !== 'ACTIVE') {
        throw new ApiFailure(409, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'Feedback rewards can only be granted to active local users');
      }
      const prior = await this.rewardOf(client, userId, businessId);
      if (prior) throw new ApiFailure(409, 'FEEDBACK_ALREADY_REWARDED', 'This feedback has already been rewarded', { reward: rewardView(prior) });
      const account = await lockPointAccount(client, userId);
      const { rows: [month] } = await client.query<{ used: number }>(`SELECT COALESCE(sum(delta),0)::int AS used FROM point_ledger
        WHERE account_id=$1 AND type='COMPENSATION' AND starts_with(business_id,$3)
          AND created_at>=(date_trunc('month',statement_timestamp() AT TIME ZONE $2) AT TIME ZONE $2)`,
      [account.id, FEEDBACK_REWARD_TIME_ZONE, FEEDBACK_REWARD_PREFIX]);
      const used = month?.used ?? 0, remaining = Math.max(0, FEEDBACK_REWARD_MONTHLY_CAP - used);
      if (points > remaining) {
        throw new ApiFailure(409, 'FEEDBACK_REWARD_CAP', 'This user has reached the monthly feedback reward cap',
          { capPoints: FEEDBACK_REWARD_MONTHLY_CAP, usedPoints: used, remainingPoints: remaining });
      }
      const before = account.available_points;
      const description = `反馈奖励 #${id.slice(0, 8)}`;
      const entry = await compensatePoints(client, account, { points, actorId, reason: description, businessId, allowPinclodeAdmin: true });
      // Same as the official grant: gift balance is spend-only and spent first.
      if (account.available_points > before) await addBonus(client, account, account.available_points - before);
      const result = { feedbackId: id, userId, points, balance: entry.balance_after, monthUsedPoints: used + points,
        monthRemainingPoints: remaining - points };
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_FEEDBACK_REWARD',$2,$3,$4::jsonb,$5::jsonb)`,
      [actorId, userId, `反馈奖励 #${id}`, JSON.stringify({ balance: before }), JSON.stringify({ ...result, ledgerId: entry.id })]);
      const reward = await this.rewardOf(client, userId, businessId);
      return { ...result, reward: reward ? rewardView(reward) : null };
    });
  }

  private async rewardOf(client: WalletClient, userId: string, businessId: string) {
    const { rows: [row] } = await client.query<RewardRow>(`SELECT reward.delta AS points,reward.created_at AS rewarded_at,
        COALESCE(NULLIF(actor.display_name,''),actor.email) AS actor
      FROM point_accounts wallet JOIN point_ledger reward ON reward.account_id=wallet.id
      LEFT JOIN users actor ON actor.id::text=reward.request_payload->>'actorId'
      WHERE wallet.user_id=$1 AND reward.type='COMPENSATION' AND reward.business_id=$2`, [userId, businessId]);
    return row;
  }
}

@Controller('ownline/feedback')
@UseGuards(SessionGuard)
export class OwnlineFeedbackController {
  constructor(private readonly feedback: OwnlineFeedback) {}

  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async send(@Req() request: SessionRequest, @Body(new SchemaPipe(feedbackInputSchema)) input: FeedbackInput) {
    return { data: await this.feedback.send(request.user.id, input) };
  }
}

@Controller('ownline/admin/feedback')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminFeedbackController {
  constructor(private readonly feedback: OwnlineFeedback) {}

  @Get()
  async list(@Query(new SchemaPipe(listQuerySchema)) query: z.infer<typeof listQuerySchema>) {
    return { data: await this.feedback.adminList(query) };
  }

  @Post(':id/reward')
  @HttpCode(200)
  async reward(@Req() request: SessionRequest, @Param('id', new SchemaPipe(z.uuid())) id: string,
    @Body(new SchemaPipe(rewardSchema)) input: z.infer<typeof rewardSchema>) {
    return { data: await this.feedback.adminReward(request.user.id, id, input) };
  }

  @Patch(':id')
  async setStatus(@Param('id', new SchemaPipe(z.uuid())) id: string, @Body(new SchemaPipe(statusSchema)) input: z.infer<typeof statusSchema>) {
    return { data: await this.feedback.adminSetStatus(id, input) };
  }
}
