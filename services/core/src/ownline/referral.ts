import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { Request, Response } from 'express';
import { mergeMap, type Observable } from 'rxjs';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { safeErrorDetails } from '../error-summary.js';
import { ApiFailure } from '../http.js';
import { lockPointAccount, type WalletClient } from '../points-wallet.js';
import { decodeCursor, encodeCursor, isCursorTime, isCursorUuid, type SqlClient } from './commerce-common.js';
import { grantInviteBonus } from './campaigns.js';
import { creditBonus } from './funding.js';
import { isLeaseFamily } from '../lease-family.js';

/**
 * Referral rewards (2026-11-18, docs/handoff/OWNLINE-REFERRAL-SPEC.md). Official-shop local buyers only, one level.
 * A friend's completed order earns the inviter RATE% of the order's cash part (bonus spending earns nothing), as bonus
 * credited SETTLE days later by the worker if the order is still completed; SETTLE=0 (default) credits it inside the
 * purchase transaction. Rewards cannot be withdrawn.
 */
export const INVITE_COOKIE = 'ol_invite';
const CODE = /^[A-Z0-9]{4,16}$/;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function maskName(name: string | null | undefined, email?: string | null) {
  const source = (name ?? '').trim() || (email ?? '').trim();
  return `${[...source][0] ?? '*'}**`;
}

function rule(environment: Environment) {
  const values = environment.values;
  return {
    enabled: values.OWNLINE_REFERRAL_ENABLED,
    ratePercent: values.OWNLINE_REFERRAL_RATE_PERCENT,
    rewardDays: values.OWNLINE_REFERRAL_REWARD_DAYS || null,
    settleDays: values.OWNLINE_REFERRAL_SETTLE_DAYS,
  };
}

/** The live binding for an invitee, using the same window the reward insert enforces. */
async function boundInviter(client: WalletClient, inviteeId: string): Promise<string | null> {
  const { rows: [row] } = await client.query<{ inviter_id: string }>(`SELECT inviter_id FROM ownline_referrals
    WHERE invitee_id=$1 AND (reward_until IS NULL OR reward_until>now())`, [inviteeId]);
  return row?.inviter_id ?? null;
}

/**
 * Locks the buyer and, when a live binding exists, the inviter in ascending user-ID order before any wallet,
 * number or order-number lock. `bind` takes the same per-invitee advisory lock before locking its two user rows,
 * so a binding cannot appear between this lookup and the purchase's reward insert.
 */
export async function lockReferralParticipants(client: WalletClient, buyerId: string): Promise<string | null> {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`ownline:referral:${buyerId}`]);
  const inviterId = await boundInviter(client, buyerId);
  const ids = inviterId ? [buyerId, inviterId].sort() : [buyerId];
  await client.query('SELECT id FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids]);
  return inviterId;
}

/**
 * Inside the purchase transaction, after the order is COMPLETED and its points are captured: queue the inviter's
 * reward. `inviterId` comes from `lockReferralParticipants`; the caller already holds both user rows, so the
 * reward insert's user foreign keys add no new lock. No-op for unbound buyers, expired windows, bonus-only orders
 * or a disabled programme.
 */
export async function recordReferralReward(client: WalletClient, environment: Environment, orderId: string,
  inviterId: string | null) {
  const isDuplex = environment.siteId === 'duplex';
  // The launch campaign's one-off bonus for both sides is switched separately from the percentage rebate.
  await grantInviteBonus(client, orderId, inviterId, isDuplex);
  const current = rule(environment);
  if (!current.enabled || !inviterId) return;
  const { rows: [row] } = await client.query<{ cash_points: number; invitee_id: string }>(
    `SELECT f.cash_points,f.user_id AS invitee_id FROM ownline_order_funding f
      JOIN orders o ON o.id=f.order_id AND o.fulfillment_status='COMPLETED'
      JOIN ownline_referrals r ON r.invitee_id=f.user_id AND r.inviter_id=$2
        AND (r.reward_until IS NULL OR r.reward_until>now())
      WHERE f.order_id=$1 AND f.released_at IS NULL`, [orderId, inviterId]);
  if (!row) return;
  const points = Math.floor(row.cash_points * current.ratePercent / 100);
  if (points <= 0) return;
  const { rows: [reward] } = await client.query<{ id: string }>(`INSERT INTO ownline_referral_rewards(order_id,inviter_id,invitee_id,order_points,rate_percent,points,settle_at)
    VALUES($1,$2,$3,$4,$5,$6,now()+$7::int*interval '24 hours') ON CONFLICT(order_id) DO NOTHING RETURNING id`,
  [orderId, inviterId, row.invitee_id, row.cash_points, current.ratePercent, points, current.settleDays]);
  if (!reward || current.settleDays > 0) return;
  // Instant credit (settle days = 0). A failure here must never fail the friend's purchase: undo just this step
  // and leave the reward PENDING for the worker sweep. Both user rows are already locked in ascending order.
  await client.query('SAVEPOINT ownline_referral_credit');
  try {
    await settleReward(client, reward.id, inviterId, isDuplex);
    await client.query('RELEASE SAVEPOINT ownline_referral_credit');
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT ownline_referral_credit');
    console.error('OwnLine instant referral credit failed', { rewardId: reward.id, type: error instanceof Error ? error.name : 'unknown' });
  }
}

type FriendRow = { id: string; display_name: string | null; email: string; bound_at: Date; reward_until: Date | null;
  first_order_at: Date | null; spent: number; earned: number; cursor_time: string };
type RewardRow = { id: string; display_name: string | null; email: string; order_number: string; order_points: number;
  points: number; status: 'PENDING' | 'GRANTED' | 'REVOKED'; created_at: Date; granted_at: Date | null; cursor_time: string };

@Injectable()
export class OwnlineReferrals {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private get isDuplex() { return this.environment.siteId === 'duplex'; }

  private disabled() { return new ApiFailure(404, 'REFERRAL_DISABLED', 'Referral rewards are not open'); }

  private async requireBuyer(userId: string) {
    if (!rule(this.environment).enabled) throw this.disabled();
    const teamClause = this.isDuplex
      ? ' AND NOT EXISTS (SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=users.id) AND NOT EXISTS (SELECT 1 FROM duplex_official_team_members otm WHERE otm.user_id=users.id)'
      : '';
    const { rows: [user] } = await this.db.query<{ ok: boolean }>(`SELECT (auth_kind='LOCAL' AND role='USER' AND shop_id IS NULL
      AND account_status='ACTIVE'${teamClause}) AS ok
      FROM users WHERE id=$1`, [userId]);
    if (!user?.ok) throw new ApiFailure(403, 'SELF_SERVICE_REQUIRED', 'Referral is available to official buyer accounts only');
  }

  private async codeFor(userId: string): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const { rows: [existing] } = await this.db.query<{ code: string }>('SELECT code FROM ownline_referral_codes WHERE user_id=$1', [userId]);
      if (existing) return existing.code;
      const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
      await this.db.query('INSERT INTO ownline_referral_codes(user_id,code) VALUES($1,$2) ON CONFLICT DO NOTHING', [userId, code]);
    }
    throw new ApiFailure(503, 'REFERRAL_CODE_UNAVAILABLE', 'Could not create an invite code; try again');
  }

  async overview(userId: string) {
    await this.requireBuyer(userId);
    const code = await this.codeFor(userId);
    const { rows: [stats] } = await this.db.query<{ invited: number; ordered: number; earned: number; pending: number }>(`SELECT
        (SELECT count(*)::int FROM ownline_referrals WHERE inviter_id=$1) AS invited,
        (SELECT count(DISTINCT r.invitee_id)::int FROM ownline_referrals r JOIN orders o ON o.user_id=r.invitee_id
          AND o.product_type='OWNLINE' AND o.fulfillment_status='COMPLETED' WHERE r.inviter_id=$1) AS ordered,
        (SELECT COALESCE(sum(points),0)::int FROM ownline_referral_rewards WHERE inviter_id=$1 AND status='GRANTED') AS earned,
        (SELECT COALESCE(sum(points),0)::int FROM ownline_referral_rewards WHERE inviter_id=$1 AND status='PENDING') AS pending`, [userId]);
    const current = rule(this.environment);
    return { enabled: true, code,
      rule: { ratePercent: current.ratePercent, rewardDays: current.rewardDays, capPerFriend: null, settleDays: current.settleDays },
      stats: stats ?? { invited: 0, ordered: 0, earned: 0, pending: 0 } };
  }

  async friends(userId: string, input: { cursor?: string; limit: number }) {
    await this.requireBuyer(userId);
    const cursor = decodeCursor(input.cursor);
    if (cursor && (!isCursorTime(cursor.at) || !isCursorUuid(cursor.id))) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    }
    const { rows } = await this.db.query<FriendRow>(`SELECT u.id,u.display_name,u.email,r.bound_at,r.reward_until,
        to_char(r.bound_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
        (SELECT min(o.created_at) FROM orders o WHERE o.user_id=u.id AND o.product_type='OWNLINE' AND o.fulfillment_status='COMPLETED') AS first_order_at,
        (SELECT COALESCE(sum(w.order_points),0)::int FROM ownline_referral_rewards w WHERE w.invitee_id=u.id AND w.inviter_id=$1 AND w.status<>'REVOKED') AS spent,
        (SELECT COALESCE(sum(w.points),0)::int FROM ownline_referral_rewards w WHERE w.invitee_id=u.id AND w.inviter_id=$1 AND w.status<>'REVOKED') AS earned
      FROM ownline_referrals r JOIN users u ON u.id=r.invitee_id
      WHERE r.inviter_id=$1 AND ($2::timestamptz IS NULL OR (r.bound_at,r.invitee_id)<($2::timestamptz,$3::uuid))
      ORDER BY r.bound_at DESC,r.invitee_id DESC LIMIT $4`, [userId, cursor?.at ?? null, cursor?.id ?? null, input.limit + 1]);
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page.at(-1);
    return {
      items: page.map(row => ({ id: row.id, name: maskName(row.display_name, row.email), joinedAt: row.bound_at.toISOString(),
        firstOrderAt: row.first_order_at?.toISOString() ?? null, spentPoints: row.spent, earnedPoints: row.earned,
        rewardUntil: row.reward_until?.toISOString() ?? null })),
      nextCursor: hasMore && last ? encodeCursor({ at: last.cursor_time, id: last.id }) : null,
    };
  }

  async rewards(userId: string, input: { cursor?: string; limit: number }) {
    await this.requireBuyer(userId);
    const cursor = decodeCursor(input.cursor);
    if (cursor && (!isCursorTime(cursor.at) || !isCursorUuid(cursor.id))) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    }
    const { rows } = await this.db.query<RewardRow>(`SELECT w.id,u.display_name,u.email,o.order_number,w.order_points,w.points,
        w.status,w.created_at,w.granted_at,
        to_char(w.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
      FROM ownline_referral_rewards w JOIN users u ON u.id=w.invitee_id JOIN orders o ON o.id=w.order_id
      WHERE w.inviter_id=$1 AND ($2::timestamptz IS NULL OR (w.created_at,w.id)<($2::timestamptz,$3::uuid))
      ORDER BY w.created_at DESC,w.id DESC LIMIT $4`, [userId, cursor?.at ?? null, cursor?.id ?? null, input.limit + 1]);
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page.at(-1);
    return {
      items: page.map(row => ({ id: row.id, friend: maskName(row.display_name, row.email), orderNo: row.order_number,
        orderPoints: row.order_points, points: row.points, status: row.status, createdAt: row.created_at.toISOString(),
        grantedAt: row.granted_at?.toISOString() ?? null })),
      nextCursor: hasMore && last ? encodeCursor({ at: last.cursor_time, id: last.id }) : null,
    };
  }

  /** Registration hook: binds a new official buyer to the owner of `code` once. Returns whether a binding was written. */
  async bind(inviteeId: string, code: string): Promise<boolean> {
    const current = rule(this.environment);
    if (!current.enabled || !CODE.test(code)) return false;
    const inviterTeamClause = this.isDuplex
      ? ' AND NOT EXISTS (SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=inviter.id) AND NOT EXISTS (SELECT 1 FROM duplex_official_team_members otm WHERE otm.user_id=inviter.id)'
      : '';
    const inviteeTeamClause = this.isDuplex
      ? ' AND NOT EXISTS (SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=invitee.id) AND NOT EXISTS (SELECT 1 FROM duplex_official_team_members otm WHERE otm.user_id=invitee.id)'
      : '';
    return this.db.transaction(async client => {
      // The same per-invitee lock as purchases, then both user rows in ascending order like a purchase.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`ownline:referral:${inviteeId}`]);
      const { rows: [pair] } = await client.query<{ inviter_id: string }>(`SELECT c.user_id AS inviter_id
        FROM ownline_referral_codes c
        JOIN users inviter ON inviter.id=c.user_id AND inviter.auth_kind='LOCAL' AND inviter.role='USER'
          AND inviter.shop_id IS NULL AND inviter.account_status='ACTIVE'${inviterTeamClause}
        WHERE c.code=$2 AND c.user_id<>$1`, [inviteeId, code]);
      if (!pair) return false;
      const ids = [inviteeId, pair.inviter_id].sort();
      await client.query('SELECT id FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids]);
      const { rowCount } = await client.query(`INSERT INTO ownline_referrals(invitee_id,inviter_id,reward_until)
        SELECT invitee.id,inviter.id,CASE WHEN $3::int IS NULL THEN NULL ELSE now()+$3::int*interval '24 hours' END
          FROM ownline_referral_codes c
          JOIN users inviter ON inviter.id=c.user_id AND inviter.auth_kind='LOCAL' AND inviter.role='USER'
            AND inviter.shop_id IS NULL AND inviter.account_status='ACTIVE'${inviterTeamClause}
          JOIN users invitee ON invitee.id=$1 AND invitee.auth_kind='LOCAL' AND invitee.role='USER' AND invitee.shop_id IS NULL${inviteeTeamClause}
          WHERE c.code=$2 AND invitee.id<>inviter.id
            AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id=invitee.id)
        ON CONFLICT(invitee_id) DO NOTHING`, [inviteeId, code, current.rewardDays]);
      return rowCount === 1;
    });
  }

  /** Worker: grants due rewards one transaction each; revokes those whose order no longer stands. */
  async settleDue(limit = 50): Promise<{ granted: number; revoked: number; deferred: number }> {
    const { rows } = await this.db.query<{ id: string; inviter_id: string }>(`SELECT id,inviter_id FROM ownline_referral_rewards
      WHERE status='PENDING' AND settle_at<=now() ORDER BY settle_at,id LIMIT $1`, [limit]);
    const result = { granted: 0, revoked: 0, deferred: 0 };
    for (const due of rows) {
      try {
        const outcome = await this.settleOne(due.id, due.inviter_id);
        if (outcome) result[outcome]++;
      } catch (error) {
        result.deferred++;
        console.error('OwnLine referral settlement failed; retrying later', { rewardId: due.id, ...safeErrorDetails(error) });
        // Move this reward behind the current due batch instead of leaving it at the head every minute.
        try {
          await this.db.query(`UPDATE ownline_referral_rewards SET settle_at=now()+interval '10 minutes'
            WHERE id=$1 AND status='PENDING'`, [due.id]);
        } catch (retryError) {
          console.error('OwnLine referral retry scheduling failed', { rewardId: due.id, ...safeErrorDetails(retryError) });
        }
      }
    }
    return result;
  }

  private async settleOne(rewardId: string, inviterId: string): Promise<'granted' | 'revoked' | 'deferred' | null> {
    return this.db.transaction(client => settleReward(client, rewardId, inviterId, this.isDuplex));
  }
}

/** Grants, revokes or defers one PENDING reward inside the caller's transaction. */
async function settleReward(client: WalletClient, rewardId: string, inviterId: string, isDuplex = false): Promise<'granted' | 'revoked' | 'deferred' | null> {
  // Same lock order as purchases: user, then point account, then the reward row.
  const account = await lockPointAccount(client, inviterId, true);
  const inviterTeamClause = isDuplex
    ? ' AND NOT EXISTS (SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=inviter.id) AND NOT EXISTS (SELECT 1 FROM duplex_official_team_members otm WHERE otm.user_id=inviter.id)'
    : '';
  const { rows: [reward] } = await client.query<{ id: string; points: number; status: string; order_ok: boolean;
    inviter_ok: boolean; display_name: string | null; email: string }>(`SELECT w.id,w.points,w.status,
      (o.fulfillment_status='COMPLETED' AND f.released_at IS NULL) AS order_ok,
      (inviter.account_status='ACTIVE' AND inviter.shop_id IS NULL${inviterTeamClause}) AS inviter_ok,u.display_name,u.email
    FROM ownline_referral_rewards w JOIN orders o ON o.id=w.order_id
    JOIN ownline_order_funding f ON f.order_id=w.order_id
    JOIN users inviter ON inviter.id=w.inviter_id JOIN users u ON u.id=w.invitee_id
    WHERE w.id=$1 AND w.inviter_id=$2 FOR UPDATE OF w`, [rewardId, inviterId]);
  if (!reward || reward.status !== 'PENDING') return null;
  if (!reward.order_ok) {
    await client.query(`UPDATE ownline_referral_rewards SET status='REVOKED',revoked_at=now(),revoke_reason='ORDER_NOT_COMPLETED'
      WHERE id=$1 AND status='PENDING'`, [reward.id]);
    return 'revoked';
  }
  if (!reward.inviter_ok || account.status !== 'ACTIVE') {
    // A restricted inviter keeps the reward pending; try again tomorrow instead of every minute.
    await client.query(`UPDATE ownline_referral_rewards SET settle_at=now()+interval '24 hours' WHERE id=$1 AND status='PENDING'`, [reward.id]);
    return 'deferred';
  }
  const entry = await creditBonus(client, account, { points: reward.points, businessId: `ownline-referral:${reward.id}`,
    description: `邀请返利 · 好友 ${maskName(reward.display_name, reward.email)}`, payload: { rewardId: reward.id, points: reward.points } });
  await client.query(`UPDATE ownline_referral_rewards SET status='GRANTED',granted_at=now(),ledger_id=$2
    WHERE id=$1 AND status='PENDING'`, [reward.id, entry.id]);
  return 'granted';
}

/** Worker-only minute loop for due referral rewards. */
@Injectable()
export class OwnlineReferralSweep implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(private readonly environment: Environment, private readonly referrals: OwnlineReferrals) {}
  onModuleInit() {
    if (!this.environment.isWorker || !isLeaseFamily(this.environment.siteId) || !this.environment.values.OWNLINE_REFERRAL_ENABLED) return;
    this.timer = setInterval(() => void this.referrals.settleDue().catch(error => console.error('OwnLine referral sweep failed', {
      type: error instanceof Error ? error.name : 'unknown',
    })), 60_000);
    this.timer.unref();
  }
  onModuleDestroy() { clearInterval(this.timer); }
}

/**
 * Binds a new account to its inviter after a successful POST /api/auth/register, reading the `ol_invite` cookie the
 * front end stored from `?invite=CODE`. Shared authentication stays unchanged; a binding failure never fails sign-up.
 */
@Injectable()
export class OwnlineReferralRegisterInterceptor implements NestInterceptor {
  constructor(private readonly referrals: OwnlineReferrals) {}
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const path = (request.originalUrl ?? request.url ?? '').split('?')[0]!.replace(/\/+$/, '');
    if (request.method !== 'POST' || path !== '/api/auth/register') return next.handle();
    const cookies: Record<string, unknown> = request.cookies ?? {};
    const raw = cookies[INVITE_COOKIE];
    const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    if (!code) return next.handle();
    return next.handle().pipe(mergeMap(async (result: unknown) => {
      const userId = (result as { data?: { id?: unknown } } | null)?.data?.id;
      if (typeof userId === 'string') {
        try { await this.referrals.bind(userId, code); } catch (error) {
          console.error('OwnLine referral binding failed', { type: error instanceof Error ? error.name : 'unknown' });
        }
        http.getResponse<Response>().clearCookie(INVITE_COOKIE, { path: '/' });
      }
      return result;
    }));
  }
}
