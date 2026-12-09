import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  ownlineAdminDeliveriesQuerySchema, ownlineAdminNumbersQuerySchema, ownlineAdminOrdersQuerySchema,
  ownlineAdminOverviewQuerySchema, ownlineAdminOverviewSchema, ownlineAdminOverviewSeriesSchema,
  ownlineAdminUsersQuerySchema, ownlineAdminNumberSchema,
  ownlinePointsGrantInputSchema, ownlineReasonInputSchema,
  type OwnlineAdminNumber, type OwnlineAdminOverview, type OwnlineAdminOverviewSeries, type OwnlineNumberStatus,
} from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { compensatePoints, lockPointAccount } from '../points-wallet.js';
import { shopHasPlanSql } from './commerce-common.js';
import { forwardEnqueueFailed } from './delivery.js';
import { addBonus } from './funding.js';

const uuidSchema = z.uuid();
const adminGrantScope = 'admin_points_grant';
const cursorSchema = z.strictObject({
  v: z.literal(1), scope: z.string().min(1).max(400), time: z.iso.datetime({ offset: true }),
  id: z.string().min(1).max(200), tie: z.string().min(1).max(100).optional(),
});
const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);
const providerSchema = z.enum(['pingcode', 'pingcode-mock']);
const deliveryIdSchema = z.string().trim().min(1).max(200);

type Cursor = z.infer<typeof cursorSchema>;
type CursorPosition = { time: string; id: string; tie?: string };
type PageRow = { id: string; cursor_time: string; cursor_tie?: string };
type UserPageRow = PageRow & {
  public_no: string | number; email: string; display_name: string; account_status: string; shop_id: string | null; shop_name: string;
  balance: number; leases: number; created_at: Date;
};
type NumberPageRow = PageRow & {
  phone_number: string; area: string | null; status: OwnlineNumberStatus; shop: string | null;
  owner_public_no: string | number | null; owner_display_name: string | null;
  lease_expires_at: Date | null; released_at: Date | null; relist_available_at: Date | null;
};
type OrderRow = PageRow & {
  id: string; order_number: string; kind: 'RENT' | 'RENEW' | 'SMS_PACK' | 'HOLD_EXTEND'; fulfillment_status: string;
  number: string; lease_id: string | null; plan_days: number | null; pack_size: number | null;
  points: number; created_at: Date; expires_at: Date | null; buyer: string;
};
type DeliveryRow = PageRow & {
  provider: string; external_message_id: string; number: string; outcome: 'DELIVERED' | 'NO_LEASE' | 'RETRYING' | 'FAILED';
  buyer: string | null; occurred_at: Date; attempts: number; last_error: string | null;
  retryable: boolean;
};
type GrantResult = { balance: number; points: number };
type OverviewDailyRow = {
  day: string;
  orders: number;
  rentals: number;
  renewals: number;
  otp: number;
  hold_extends: number;
  packs: number;
  cash_spent: string | number;
  cash_spent_orders: number;
  bonus_spent: string | number;
  recharge_count: number;
  cash_recharged: string | number;
  usdt_points: string | number;
  stripe_points: string | number;
  stripe_fee_minor: string | number;
  bonus_granted: string | number;
  order_refunded_count: number;
  order_refunded_points: string | number;
  dispute_count: number;
  dispute_points: string | number;
};

const toInt = (value: string | number | null | undefined): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};

type NumberViewRow = {
  id: string; phone_number: string; area: string | null; status: OwnlineNumberStatus; shop: string | null;
  owner_public_no: string | number | null; owner_display_name: string | null;
  lease_expires_at: Date | null; released_at: Date | null; relist_available_at: Date | null;
};

const ownlineNumberRows = `WITH ownline_admin_numbers AS (
  SELECT n.id,n.phone_number,substring(n.phone_number FROM 3 FOR 3) AS area,
    CASE
      WHEN lease.id IS NOT NULL AND lease.expires_at>now() THEN 'LEASED'
      WHEN lease.id IS NOT NULL AND lease.hold_until>now() THEN 'HELD'
      WHEN release.id IS NOT NULL THEN 'PENDING'
      WHEN number_lock.id IS NOT NULL THEN 'LOCKED'
      WHEN shop.id IS NOT NULL AND account.status='ACTIVE' AND account.auth_status='ACTIVE'
        AND account.access_expires_at>now() AND NOT account.historical_only
        AND account.capabilities @> ARRAY['NUMBER_LEASE']::text[]
        AND account.enabled_capabilities @> ARRAY['NUMBER_LEASE']::text[]
        AND n.resource_status IN ('LOCAL','ONLINE') AND NOT n.source_missing AND n.sale_enabled AND NOT n.manual_hold
        AND n.pc_capabilities @> ARRAY['NUMBER_LEASE']::text[]
        AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now())
        AND ${shopHasPlanSql('shop.id')}
        AND EXISTS (SELECT 1 FROM ownline_number_listings listing WHERE listing.number_id=n.id AND listing.shop_id=shop.id AND listing.listed)
        THEN 'AVAILABLE'
      ELSE 'UNAVAILABLE'
    END AS status,
    CASE WHEN shop.id IS NULL THEN NULL
      WHEN shop.kind='OFFICIAL' THEN '官方店铺'
      ELSE COALESCE(NULLIF(profile.name,''),agent.name) END AS shop,
    CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN owner.public_no END AS owner_public_no,
    CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN owner.display_name END AS owner_display_name,
    CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN lease.expires_at END AS lease_expires_at,
    release.released_at,release.relist_available_at,n.created_at,
    to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
  FROM phone_numbers n
  JOIN upstream_accounts account ON account.id=n.upstream_account_id AND account.storefront_id='ownline' AND account.owner_kind='AGENT'
  LEFT JOIN shops shop ON shop.connection_id=account.id AND shop.site_id='ownline' AND shop.status='ACTIVE'
  LEFT JOIN ownline_shop_profiles profile ON profile.shop_id=shop.id
  LEFT JOIN agents agent ON agent.id=shop.agent_id
  LEFT JOIN ownline_leases lease ON lease.number_id=n.id AND lease.status IN ('ACTIVE','HELD')
  LEFT JOIN users owner ON owner.id=lease.user_id
  LEFT JOIN ownline_number_locks number_lock ON number_lock.number_id=n.id AND number_lock.expires_at>now()
  LEFT JOIN ownline_number_releases release ON release.number_id=n.id AND release.relisted_at IS NULL
)`;

function fail(status: number, code: string, message: string): never {
  throw new ApiFailure(status, code, message);
}
function requireIdempotencyKey(value: unknown): string {
  if (value === undefined || value === null || value === '') {
    fail(400, 'IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header is required');
  }
  const parsed = idempotencyKeySchema.safeParse(value);
  if (!parsed.success) fail(400, 'VALIDATION_ERROR', 'Idempotency-Key must contain 16–128 letters, digits, underscores or hyphens');
  return parsed.data;
}
function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
function cursorPosition(raw: string | undefined, scope: string, idSchema: z.ZodType<string>, requiresTie = false): CursorPosition | null {
  if (raw === undefined) return null;
  try {
    if (raw.length > 512) throw new Error('cursor too long');
    const decoded = cursorSchema.parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    if (decoded.scope !== scope || !idSchema.safeParse(decoded.id).success
      || (requiresTie && !decoded.tie) || (!requiresTie && decoded.tie !== undefined)) throw new Error('cursor scope');
    return { time: decoded.time, id: decoded.id, ...(decoded.tie === undefined ? {} : { tie: decoded.tie }) };
  } catch {
    throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor for this query');
  }
}
function nextCursor(row: PageRow, scope: string, tie = row.cursor_tie): string {
  const value: Cursor = { v: 1, scope, time: row.cursor_time, id: row.id, ...(tie === undefined ? {} : { tie }) };
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
function publicNo(value: string | number): string { return `U${value}`; }
function numberView(row: NumberViewRow): OwnlineAdminNumber {
  return ownlineAdminNumberSchema.parse({
    id: row.id, number: row.phone_number, area: row.area, status: row.status, shop: row.shop,
    owner: row.owner_public_no === null || row.owner_display_name === null ? null
      : { publicNo: publicNo(row.owner_public_no), displayName: row.owner_display_name },
    leaseExpiresAt: iso(row.lease_expires_at), releasedAt: iso(row.released_at), relistAvailableAt: iso(row.relist_available_at),
  });
}
function mapOrder(row: OrderRow) {
  const status = row.fulfillment_status === 'COMPLETED' ? 'COMPLETED'
    : row.fulfillment_status === 'FAILED' || row.fulfillment_status === 'CANCELLED' ? 'FAILED' : 'PENDING';
  return {
    id: row.id, orderNo: row.order_number, kind: row.kind, status, number: row.number, leaseId: row.lease_id,
    planDays: row.plan_days, packSize: row.pack_size, points: row.points, createdAt: iso(row.created_at)!,
    expiresAt: iso(row.expires_at), failureReason: null, buyer: row.buyer,
  };
}
function pageOf<T extends PageRow, V>(rows: T[], limit: number, scope: string, view: (row: T) => V) {
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items: items.map(view), nextCursor: hasMore && last ? nextCursor(last, scope) : null };
}
function safeSearch(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}
/** Site-scoped administrator check. A trusted PinClode identity can carry the ADMIN role, so authority comes from
 *  the active role rather than the authentication provider; target-specific rules (e.g. grants only to LOCAL
 *  accounts) stay in their own checks. */
async function requireActiveAdmin(client: Pick<PoolClient, 'query'>, actorId: string) {
  const { rowCount } = await client.query(`SELECT 1 FROM users
    WHERE id=$1 AND role='ADMIN' AND account_status='ACTIVE' FOR SHARE`, [actorId]);
  if (rowCount !== 1) fail(403, 'FORBIDDEN', 'Active administrator access is required');
}
async function writeAudit(client: Pick<PoolClient, 'query'>, actorId: string, action: string,
  targetId: string, reason: string, before: unknown, after: unknown) {
  await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
    VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)`,
  [actorId, action, targetId, reason, JSON.stringify(before), JSON.stringify(after)]);
}

@Injectable()
export class OwnlineAdmin {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private requireOwnline() {
    if (this.environment.siteId !== 'ownline') fail(404, 'NOT_FOUND', 'Not found');
  }

  private async resolveTimeZone(rawTz?: string): Promise<string> {
    const tz = rawTz?.trim();
    if (!tz) return 'Asia/Shanghai';
    const { rowCount } = await this.db.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [tz]);
    if (!rowCount) fail(400, 'VALIDATION_ERROR', 'Unknown time zone');
    return tz;
  }

  private async computeSeries(client: Pick<PoolClient, 'query'>, tz: string, days: number): Promise<OwnlineAdminOverviewSeries> {
    const baseCte = `WITH params AS (
        SELECT $1::text AS tz, $2::int AS days,
          ((now() AT TIME ZONE $1)::date - ($2::int - 1)) AS start_day,
          (now() AT TIME ZONE $1)::date AS end_day
      ),
      bounds AS (
        SELECT tz, days, start_day, end_day,
          (start_day::timestamp AT TIME ZONE tz) AS start_ts,
          ((end_day + 1)::timestamp AT TIME ZONE tz) AS end_ts
        FROM params
      ),
      span AS (
        SELECT generate_series(b.start_day, b.end_day, interval '1 day')::date AS day FROM bounds b
      ),
      completed_orders AS (
        SELECT (o.created_at AT TIME ZONE b.tz)::date AS day,
          count(*)::int AS orders,
          count(*) FILTER (WHERE o.operation_kind = 'RENT')::int AS rentals,
          count(*) FILTER (WHERE o.operation_kind = 'RENEW')::int AS renewals,
          count(*) FILTER (WHERE o.operation_kind = 'OTP')::int AS otp,
          count(*) FILTER (WHERE o.operation_kind = 'HOLD_EXTEND')::int AS hold_extends,
          count(*) FILTER (WHERE o.operation_kind = 'SMS_PACK')::int AS packs,
          COALESCE(sum(
            CASE WHEN COALESCE(o.request_payload->>'kind', '') = 'TRIAL' THEN 0
              ELSE COALESCE(f.cash_points, o.total_points) END
          ), 0)::bigint AS cash_spent,
          count(*) FILTER (
            WHERE COALESCE(o.request_payload->>'kind', '') <> 'TRIAL'
              AND COALESCE(f.cash_points, o.total_points) > 0
          )::int AS cash_spent_orders,
          COALESCE(sum(
            CASE WHEN COALESCE(o.request_payload->>'kind', '') = 'TRIAL' THEN 0
              ELSE COALESCE(f.bonus_points, 0) END
          ), 0)::bigint AS bonus_spent
        FROM orders o CROSS JOIN bounds b
        LEFT JOIN ownline_order_funding f ON f.order_id = o.id AND f.released_at IS NULL
        WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline'
          AND o.fulfillment_status = 'COMPLETED'
          AND o.created_at >= b.start_ts AND o.created_at < b.end_ts
        GROUP BY 1
      ),
      recharge_daily AS (
        SELECT (COALESCE(r.credited_at, r.paid_at, r.created_at) AT TIME ZONE b.tz)::date AS day,
          count(*)::int AS recharge_count,
          COALESCE(sum(r.points), 0)::bigint AS cash_recharged,
          COALESCE(sum(r.points) FILTER (
            WHERE r.payment_method IN ('EPUSDT', 'USDT')
              OR (r.payment_method IS DISTINCT FROM 'STRIPE'
                AND COALESCE(r.source_payload->'ownlineRecharge'->>'providerName', '') = 'epusdt')
          ), 0)::bigint AS usdt_points,
          COALESCE(sum(r.points) FILTER (WHERE r.payment_method = 'STRIPE'), 0)::bigint AS stripe_points,
          COALESCE(sum(
            CASE WHEN r.payment_method = 'STRIPE'
              AND (r.source_payload->'ownlineRecharge'->'cardFee'->>'feeMinor') ~ '^[0-9]+$'
            THEN (r.source_payload->'ownlineRecharge'->'cardFee'->>'feeMinor')::bigint
            ELSE 0 END
          ), 0)::bigint AS stripe_fee_minor
        FROM recharge_orders r CROSS JOIN bounds b
        WHERE r.sales_storefront_id = 'ownline' AND r.status = 'SUCCEEDED'
          AND COALESCE(r.credited_at, r.paid_at, r.created_at) >= b.start_ts
          AND COALESCE(r.credited_at, r.paid_at, r.created_at) < b.end_ts
        GROUP BY 1
      ),
      bonus_grants_raw AS (
        SELECT (g.created_at AT TIME ZONE b.tz)::date AS day, g.points::bigint AS points
        FROM ownline_campaign_grants g CROSS JOIN bounds b
        WHERE g.created_at >= b.start_ts AND g.created_at < b.end_ts
        UNION ALL
        SELECT (r.redeemed_at AT TIME ZONE b.tz)::date AS day, r.points::bigint AS points
        FROM ownline_gift_redemptions r CROSS JOIN bounds b
        WHERE r.redeemed_at >= b.start_ts AND r.redeemed_at < b.end_ts
        UNION ALL
        SELECT (COALESCE(rw.granted_at, rw.created_at) AT TIME ZONE b.tz)::date AS day, rw.points::bigint AS points
        FROM ownline_referral_rewards rw CROSS JOIN bounds b
        WHERE rw.status = 'GRANTED'
          AND COALESCE(rw.granted_at, rw.created_at) >= b.start_ts
          AND COALESCE(rw.granted_at, rw.created_at) < b.end_ts
        UNION ALL
        SELECT (l.created_at AT TIME ZONE b.tz)::date AS day, l.delta::bigint AS points
        FROM point_ledger l
        JOIN users u ON u.id = l.user_id AND u.auth_kind = 'LOCAL' AND u.shop_id IS NULL
        CROSS JOIN bounds b
        WHERE l.type = 'COMPENSATION' AND l.delta > 0
          AND l.created_at >= b.start_ts AND l.created_at < b.end_ts
      ),
      bonus_grants_daily AS (
        SELECT day, COALESCE(sum(points), 0)::bigint AS bonus_granted
        FROM bonus_grants_raw GROUP BY 1
      ),
      refunded_daily AS (
        SELECT (COALESCE(f.released_at, pr.settled_at, o.created_at) AT TIME ZONE b.tz)::date AS day,
          count(*)::int AS order_refunded_count,
          COALESCE(sum(COALESCE(f.total_points, pr.points, o.total_points)), 0)::bigint AS order_refunded_points
        FROM orders o CROSS JOIN bounds b
        LEFT JOIN ownline_order_funding f ON f.order_id = o.id
        LEFT JOIN point_reservations pr ON pr.id = o.point_reservation_id
        WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline'
          AND (f.released_at IS NOT NULL OR pr.status = 'RELEASED')
          AND COALESCE(f.released_at, pr.settled_at, o.created_at) >= b.start_ts
          AND COALESCE(f.released_at, pr.settled_at, o.created_at) < b.end_ts
        GROUP BY 1
      ),
      dispute_rows AS (
        SELECT e.id, e.user_id, e.created_at,
          COALESCE(r.amount_minor,
            CASE WHEN (e.details->>'amountMinor') ~ '^[0-9]+$' THEN (e.details->>'amountMinor')::bigint ELSE 0 END
          )::bigint AS amount_minor,
          (e.kind = 'PAYMENT_CHARGEBACK'
            OR (e.kind = 'PAYMENT_STATE_AFTER_SUCCESS' AND (
              lower(COALESCE(e.details->>'state', '')) = 'chargeback'
              OR lower(COALESCE(r.source_payload#>>'{ownlineRecharge,providerState}', '')) = 'chargeback'
            ))) AS is_chargeback
        FROM point_exceptions e
        JOIN recharge_orders r ON r.id = e.recharge_order_id AND r.sales_storefront_id = 'ownline'
        CROSS JOIN bounds b
        WHERE (
            e.kind IN ('PAYMENT_CHARGEBACK', 'PAYMENT_REFUNDED')
            OR (e.kind = 'PAYMENT_STATE_AFTER_SUCCESS'
              AND lower(COALESCE(e.details->>'state', '')) IN ('chargeback', 'refunded'))
          )
          AND e.created_at >= b.start_ts AND e.created_at < b.end_ts
      ),
      disputes_daily AS (
        SELECT (d.created_at AT TIME ZONE b.tz)::date AS day,
          count(*)::int AS dispute_count,
          COALESCE(sum(d.amount_minor), 0)::bigint AS dispute_points
        FROM dispute_rows d CROSS JOIN bounds b
        GROUP BY 1
      )`;

    const { rows: dailyRows } = await client.query<OverviewDailyRow>(`${baseCte}
      SELECT to_char(s.day, 'YYYY-MM-DD') AS day,
        COALESCE(co.orders, 0)::int AS orders,
        COALESCE(co.rentals, 0)::int AS rentals,
        COALESCE(co.renewals, 0)::int AS renewals,
        COALESCE(co.otp, 0)::int AS otp,
        COALESCE(co.hold_extends, 0)::int AS hold_extends,
        COALESCE(co.packs, 0)::int AS packs,
        COALESCE(co.cash_spent, 0)::bigint AS cash_spent,
        COALESCE(co.cash_spent_orders, 0)::int AS cash_spent_orders,
        COALESCE(co.bonus_spent, 0)::bigint AS bonus_spent,
        COALESCE(rd.recharge_count, 0)::int AS recharge_count,
        COALESCE(rd.cash_recharged, 0)::bigint AS cash_recharged,
        COALESCE(rd.usdt_points, 0)::bigint AS usdt_points,
        COALESCE(rd.stripe_points, 0)::bigint AS stripe_points,
        COALESCE(rd.stripe_fee_minor, 0)::bigint AS stripe_fee_minor,
        COALESCE(bg.bonus_granted, 0)::bigint AS bonus_granted,
        COALESCE(rf.order_refunded_count, 0)::int AS order_refunded_count,
        COALESCE(rf.order_refunded_points, 0)::bigint AS order_refunded_points,
        COALESCE(dd.dispute_count, 0)::int AS dispute_count,
        COALESCE(dd.dispute_points, 0)::bigint AS dispute_points
      FROM span s
      LEFT JOIN completed_orders co ON co.day = s.day
      LEFT JOIN recharge_daily rd ON rd.day = s.day
      LEFT JOIN bonus_grants_daily bg ON bg.day = s.day
      LEFT JOIN refunded_daily rf ON rf.day = s.day
      LEFT JOIN disputes_daily dd ON dd.day = s.day
      ORDER BY s.day ASC`, [tz, days]);
    const { rows: [disabledRow] } = await client.query<{ disabled_users: number }>(`${baseCte}
      SELECT count(DISTINCT d.user_id)::int AS disabled_users
      FROM dispute_rows d
      JOIN users u ON u.id = d.user_id AND u.account_status = 'DISABLED'
      WHERE d.is_chargeback`, [tz, days]);

    const finance = {
      cashRecharged: { totalPoints: 0, usdtPoints: 0, stripePoints: 0, stripeFeeMinor: 0, count: 0 },
      cashSpent: { points: 0, orders: 0 },
      bonus: { grantedPoints: 0, spentPoints: 0 },
      orderRefunded: { points: 0, count: 0 },
      disputes: { points: 0, count: 0, disabledUsers: disabledRow?.disabled_users ?? 0 },
    };
    const kinds = { RENT: 0, RENEW: 0, OTP: 0, HOLD_EXTEND: 0, SMS_PACK: 0 };

    const daily = dailyRows.map(row => {
      const cashRecharged = toInt(row.cash_recharged);
      const usdtPoints = toInt(row.usdt_points);
      const stripePoints = toInt(row.stripe_points);
      const stripeFeeMinor = toInt(row.stripe_fee_minor);
      const cashSpent = toInt(row.cash_spent);
      const bonusGranted = toInt(row.bonus_granted);
      const bonusSpent = toInt(row.bonus_spent);
      const orderRefundedPoints = toInt(row.order_refunded_points);
      const disputePoints = toInt(row.dispute_points);

      finance.cashRecharged.totalPoints += cashRecharged;
      finance.cashRecharged.usdtPoints += usdtPoints;
      finance.cashRecharged.stripePoints += stripePoints;
      finance.cashRecharged.stripeFeeMinor += stripeFeeMinor;
      finance.cashRecharged.count += row.recharge_count;
      finance.cashSpent.points += cashSpent;
      finance.cashSpent.orders += row.cash_spent_orders;
      finance.bonus.grantedPoints += bonusGranted;
      finance.bonus.spentPoints += bonusSpent;
      finance.orderRefunded.points += orderRefundedPoints;
      finance.orderRefunded.count += row.order_refunded_count;
      finance.disputes.points += disputePoints;
      finance.disputes.count += row.dispute_count;

      kinds.RENT += row.rentals;
      kinds.RENEW += row.renewals;
      kinds.OTP += row.otp;
      kinds.HOLD_EXTEND += row.hold_extends;
      kinds.SMS_PACK += row.packs;

      return {
        day: row.day,
        orders: row.orders,
        rentals: row.rentals,
        renewals: row.renewals,
        otp: row.otp,
        holdExtends: row.hold_extends,
        packs: row.packs,
        cashRecharged,
        usdtPoints,
        stripePoints,
        stripeFeeMinor,
        cashSpent,
        bonusGranted,
        bonusSpent,
        orderRefundedPoints,
        orderRefundedCount: row.order_refunded_count,
        disputePoints,
        disputeCount: row.dispute_count,
      };
    });

    return ownlineAdminOverviewSeriesSchema.parse({ days, tz, daily, finance, kinds });
  }

  async overviewSeries(rawQuery: unknown = {}): Promise<OwnlineAdminOverviewSeries> {
    this.requireOwnline();
    const query = ownlineAdminOverviewQuerySchema.parse(rawQuery ?? {});
    const tz = await this.resolveTimeZone(query.tz);
    return this.db.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      return this.computeSeries(client, tz, query.days);
    });
  }

  async overview(rawQuery: unknown = {}): Promise<OwnlineAdminOverview> {
    this.requireOwnline();
    const query = ownlineAdminOverviewQuerySchema.parse(rawQuery ?? {});
    const tz = await this.resolveTimeZone(query.tz);
    return this.db.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const numberCounts = await client.query<{ status: OwnlineNumberStatus; count: number }>(`${ownlineNumberRows}
        SELECT status,count(*)::int AS count FROM ownline_admin_numbers GROUP BY status`);
      const processingPacks = await client.query<{ count: number }>(`SELECT count(*)::int AS count
        FROM orders WHERE product_type='OWNLINE' AND sales_storefront_id='ownline'
          AND operation_kind='SMS_PACK' AND fulfillment_status='PROCESSING'
          AND (created_at AT TIME ZONE $1)::date=(now() AT TIME ZONE $1)::date`, [tz]);
      const extra = await client.query<{ expiring_soon: number; stock_processing: number; delivery_failed: number }>(`SELECT
        (SELECT count(*)::int FROM ownline_leases WHERE status IN ('ACTIVE','HELD')
          AND expires_at>now() AND expires_at<=now()+interval '3 days') AS expiring_soon,
        (SELECT count(*)::int FROM ownline_stock_orders WHERE status IN ('SUBMITTED','PROCESSING')) AS stock_processing,
        (SELECT count(*)::int FROM ownline_delivery_attempts WHERE status='FAILED') AS delivery_failed`);
      const recent = await client.query<OrderRow>(`${this.orderSelect()}
        WHERE o.product_type='OWNLINE' AND o.sales_storefront_id='ownline' AND o.operation_kind<>'OTP'
        ORDER BY o.created_at DESC,o.id ASC LIMIT 6`);
      const series = await this.computeSeries(client, tz, query.days);
      const numbers: Record<OwnlineNumberStatus, number> = {
        AVAILABLE: 0, LOCKED: 0, LEASED: 0, HELD: 0, PENDING: 0, UNAVAILABLE: 0,
      };
      for (const row of numberCounts.rows) numbers[row.status] = row.count;
      const stats = extra.rows[0];
      const todayRow = series.daily.at(-1);
      const pendingPacks = processingPacks.rows[0]?.count ?? 0;
      const result = {
        today: {
          rentals: todayRow?.rentals ?? 0,
          renewals: todayRow?.renewals ?? 0,
          packs: (todayRow?.packs ?? 0) + pendingPacks,
          points: todayRow?.cashSpent ?? 0,
          otp: todayRow?.otp ?? 0,
          holdExtends: todayRow?.holdExtends ?? 0,
          cashSpent: todayRow?.cashSpent ?? 0,
          bonusSpent: todayRow?.bonusSpent ?? 0,
          cashRecharged: todayRow?.cashRecharged ?? 0,
        },
        numbers,
        expiringSoon: stats?.expiring_soon ?? 0,
        stockProcessing: stats?.stock_processing ?? 0,
        deliveryFailed: stats?.delivery_failed ?? 0,
        recentOrders: recent.rows.map(row => mapOrder(row)),
        tz: series.tz,
        days: series.days,
        daily: series.daily,
        finance: series.finance,
        kinds: series.kinds,
      };
      return ownlineAdminOverviewSchema.parse(result);
    });
  }

  async users(rawQuery: unknown) {
    this.requireOwnline();
    const query = ownlineAdminUsersQuerySchema.parse(rawQuery);
    const search = safeSearch(query.search);
    const publicTerm = query.search?.trim() ?? '';
    const publicSearch = /^u?\d+$/i.test(publicTerm) ? publicTerm.replace(/^u/i, '') : null;
    const scope = `ownline-admin-users:${search ?? ''}`;
    const cursor = cursorPosition(query.cursor, scope, uuidSchema);
    const { rows } = await this.db.query<UserPageRow>(`SELECT u.id,u.public_no,u.email,u.display_name,u.account_status,u.shop_id,
      CASE WHEN u.shop_id IS NULL THEN '官方范围' ELSE COALESCE(NULLIF(scope_profile.name,''),scope_agent.name,'店铺') END AS shop_name,
      wallet.available_points AS balance,
      (SELECT count(*)::int FROM ownline_leases lease WHERE lease.user_id=u.id AND lease.status IN ('ACTIVE','HELD')
        AND lease.hold_until>now()) AS leases,
      u.created_at,to_char(u.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
      FROM users u JOIN point_accounts wallet ON wallet.user_id=u.id
      LEFT JOIN shops scope_shop ON scope_shop.id=u.shop_id AND scope_shop.site_id='ownline'
      LEFT JOIN agents scope_agent ON scope_agent.id=scope_shop.agent_id
      LEFT JOIN ownline_shop_profiles scope_profile ON scope_profile.shop_id=scope_shop.id
      WHERE u.auth_kind='LOCAL' AND ($1::text IS NULL OR strpos(lower(u.email),lower($1))>0
        OR strpos(lower(u.display_name),lower($1))>0 OR strpos(u.id::text,lower($1))>0
        OR ($2::text IS NOT NULL AND strpos(u.public_no::text,$2)>0))
        AND ($3::timestamptz IS NULL OR u.created_at<$3 OR (u.created_at=$3 AND u.id>$4::uuid))
      ORDER BY u.created_at DESC,u.id ASC LIMIT $5`, [search, publicSearch, cursor?.time ?? null, cursor?.id ?? null, query.limit + 1]);
    return pageOf(rows, query.limit, scope, row => ({
      id: row.id, publicNo: publicNo(row.public_no), email: row.email, displayName: row.display_name,
      shopId: row.shop_id, shopName: row.shop_name,
      status: row.account_status, balance: row.balance, leases: row.leases, createdAt: iso(row.created_at)!,
    }));
  }

  async grantPoints(actorId: string, targetUserId: string, shopId: string | null, rawInput: unknown, rawKey: unknown): Promise<GrantResult> {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    targetUserId = uuidSchema.parse(targetUserId);
    const input = ownlinePointsGrantInputSchema.parse(rawInput);
    const key = requireIdempotencyKey(rawKey);
    if (!this.environment.values.ADMIN_POINTS_GRANT_ENABLED) {
      fail(403, 'ADMIN_POINTS_GRANT_DISABLED', 'Manual point grants are disabled on this deployment');
    }
    const requestPayload = { actorId, targetUserId, shopId, points: input.points, reason: input.reason };
    const requestHash = createHash('sha256').update(JSON.stringify(requestPayload)).digest('hex');
    return this.db.transaction(async client => {
      await requireActiveAdmin(client, actorId);
      await client.query(`INSERT INTO ownline_idempotency(user_id,scope,key,request_hash,response)
        VALUES($1,$2,$3,$4,NULL) ON CONFLICT(user_id,scope,key) DO NOTHING`, [actorId, adminGrantScope, key, requestHash]);
      const { rows: [prior] } = await client.query<{ request_hash: string; response: GrantResult | null }>(`SELECT request_hash,response
        FROM ownline_idempotency WHERE user_id=$1 AND scope=$2 AND key=$3 FOR UPDATE`, [actorId, adminGrantScope, key]);
      if (!prior) fail(500, 'INTERNAL_ERROR', 'Idempotency record was not created');
      if (prior.request_hash !== requestHash) fail(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was used for a different request');
      if (prior.response !== null) return prior.response;

      const { rows: [target] } = await client.query<{ id: string; shop_id: string | null; auth_kind: string; account_status: string }>(
        'SELECT id,shop_id,auth_kind,account_status FROM users WHERE id=$1 AND shop_id IS NOT DISTINCT FROM $2::uuid FOR UPDATE', [targetUserId, shopId]);
      if (!target) fail(404, 'NOT_FOUND', 'User not found');
      if (target.auth_kind !== 'LOCAL') fail(409, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'Points can only be granted to local users');
      if (target.account_status !== 'ACTIVE') fail(409, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'Points can only be granted to active users');
      const account = await lockPointAccount(client, targetUserId);
      const beforeBalance = account.available_points;
      const businessId = `${adminGrantScope}:${actorId}:${key}`;
      const ledger = await compensatePoints(client, account, {
        points: input.points, actorId, reason: '官方发放', businessId, allowPinclodeAdmin: true,
      });
      // Official grants are bonus (spend-only, spent first, marketing cost), not cash (2026-11-18).
      if (account.available_points > beforeBalance) await addBonus(client, account, account.available_points - beforeBalance);
      const result = { balance: ledger.balance_after, points: input.points };
      await writeAudit(client, actorId, 'OWNLINE_POINTS_GRANT', targetUserId, input.reason,
        { balance: beforeBalance }, result);
      await client.query('UPDATE ownline_idempotency SET response=$4::jsonb WHERE user_id=$1 AND scope=$2 AND key=$3',
        [actorId, adminGrantScope, key, JSON.stringify(result)]);
      return result;
    });
  }

  async numbers(rawQuery: unknown) {
    this.requireOwnline();
    const query = ownlineAdminNumbersQuerySchema.parse(rawQuery);
    const search = safeSearch(query.search);
    const scope = `ownline-admin-numbers:${query.status ?? ''}:${search ?? ''}`;
    const cursor = cursorPosition(query.cursor, scope, uuidSchema);
    const { rows } = await this.db.query<NumberPageRow>(`${ownlineNumberRows}
      SELECT number.id,number.phone_number,number.area,number.status,number.shop,number.owner_public_no,number.owner_display_name,
        number.lease_expires_at,number.released_at,number.relist_available_at,number.cursor_time
      FROM ownline_admin_numbers number
      WHERE ($1::text IS NULL OR strpos(number.phone_number,$1)>0
        OR strpos(number.id::text,lower($1))>0 OR strpos(COALESCE(number.area,''),$1)>0)
        AND ($2::text IS NULL OR number.status=$2)
        AND ($3::timestamptz IS NULL OR number.created_at<$3 OR (number.created_at=$3 AND number.id>$4::uuid))
      ORDER BY number.created_at DESC,number.id ASC LIMIT $5`,
    [search, query.status ?? null, cursor?.time ?? null, cursor?.id ?? null, query.limit + 1]);
    return pageOf(rows, query.limit, scope, numberView);
  }

  async relist(actorId: string, numberId: string, rawInput: unknown): Promise<OwnlineAdminNumber> {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    numberId = uuidSchema.parse(numberId);
    const input = ownlineReasonInputSchema.parse(rawInput);
    return this.db.transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('ownline:number:'||$1,0))", [numberId]);
      const { rowCount: numberExists } = await client.query(`SELECT number.id FROM phone_numbers number
        JOIN upstream_accounts account ON account.id=number.upstream_account_id
        WHERE number.id=$1 AND account.storefront_id='ownline' FOR UPDATE OF number`, [numberId]);
      if (numberExists !== 1) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
      await requireActiveAdmin(client, actorId);
      const { rows: [release] } = await client.query<{ id: string; released_at: Date; relist_available_at: Date }>(
        `SELECT release.id,release.released_at,release.relist_available_at
          FROM ownline_number_releases release
          WHERE release.number_id=$1 AND release.relisted_at IS NULL FOR UPDATE OF release`, [numberId]);
      if (!release) fail(409, 'NUMBER_NOT_PENDING', 'Number is not pending relisting');
      const { rowCount: liveLease } = await client.query(`SELECT 1 FROM ownline_leases
        WHERE number_id=$1 AND status IN ('ACTIVE','HELD') AND hold_until>now() LIMIT 1`, [numberId]);
      if (liveLease) fail(409, 'NUMBER_NOT_PENDING', 'Number still has an active lease or hold');
      if (release.relist_available_at.getTime() > Date.now()) {
        fail(409, 'RELIST_TOO_EARLY', 'The resale cooldown has not ended');
      }
      const { rows: [updated] } = await client.query<{ released_at: Date; relisted_at: Date }>(`UPDATE ownline_number_releases
        SET relisted_at=clock_timestamp(),relisted_by=$2,relist_reason=$3
        WHERE id=$1 AND relisted_at IS NULL AND relist_available_at<=clock_timestamp()
        RETURNING released_at,relisted_at`, [release.id, actorId, input.reason]);
      if (!updated) fail(409, 'RELIST_TOO_EARLY', 'The resale cooldown has not ended');
      await writeAudit(client, actorId, 'OWNLINE_NUMBER_RELIST', numberId, input.reason,
        { releaseId: release.id, releasedAt: iso(updated.released_at), relistAvailableAt: iso(release.relist_available_at) },
        { relistedAt: iso(updated.relisted_at), relistedBy: actorId });
      const { rows: [number] } = await client.query<NumberViewRow>(`${ownlineNumberRows}
        SELECT id,phone_number,area,status,shop,owner_public_no,owner_display_name,lease_expires_at,released_at,
          relist_available_at,cursor_time
        FROM ownline_admin_numbers WHERE id=$1`, [numberId]);
      if (!number) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
      return numberView({ ...number, released_at: updated.released_at, relist_available_at: null });
    });
  }

  private orderSelect() {
    return `SELECT o.id,o.order_number,o.operation_kind AS kind,o.fulfillment_status,
      COALESCE(n.phone_number,o.number_snapshot) AS number,COALESCE(period.lease_id,pack.lease_id,hold_plan.lease_id) AS lease_id,
      CASE WHEN o.operation_kind IN ('RENT','RENEW','HOLD_EXTEND') THEN o.duration_days END AS plan_days,
      pack.size AS pack_size,o.total_points AS points,o.created_at,COALESCE(period.ends_at,hold_plan.hold_until) AS expires_at,
      COALESCE(NULLIF(u.display_name,''),u.email) AS buyer,
      to_char(o.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
      FROM orders o JOIN users u ON u.id=o.user_id
      LEFT JOIN phone_numbers n ON n.id=o.target_number_id
      LEFT JOIN ownline_lease_periods period ON period.order_id=o.id
      LEFT JOIN ownline_sms_packs pack ON pack.order_id=o.id
      LEFT JOIN ownline_order_hold_plans hold_plan ON hold_plan.order_id=o.id`;
  }

  async orders(rawQuery: unknown) {
    this.requireOwnline();
    const query = ownlineAdminOrdersQuerySchema.parse(rawQuery);
    const search = safeSearch(query.search);
    const scope = `ownline-admin-orders:${query.kind ?? ''}:${search ?? ''}`;
    const cursor = cursorPosition(query.cursor, scope, uuidSchema);
    const { rows } = await this.db.query<OrderRow>(`${this.orderSelect()}
      WHERE o.product_type='OWNLINE' AND o.sales_storefront_id='ownline' AND o.operation_kind<>'OTP'
        AND ($1::text IS NULL OR strpos(lower(o.order_number),lower($1))>0
          OR strpos(lower(COALESCE(n.phone_number,o.number_snapshot)),lower($1))>0
          OR strpos(lower(u.display_name),lower($1))>0 OR strpos(lower(u.email),lower($1))>0
          OR strpos(o.id::text,lower($1))>0)
        AND ($2::text IS NULL OR o.operation_kind=$2)
        AND ($3::timestamptz IS NULL OR o.created_at<$3 OR (o.created_at=$3 AND o.id>$4::uuid))
      ORDER BY o.created_at DESC,o.id ASC LIMIT $5`,
    [search, query.kind ?? null, cursor?.time ?? null, cursor?.id ?? null, query.limit + 1]);
    return pageOf(rows, query.limit, scope, mapOrder);
  }

  async deliveries(rawQuery: unknown) {
    this.requireOwnline();
    const query = ownlineAdminDeliveriesQuerySchema.parse(rawQuery);
    const scope = `ownline-admin-deliveries:${query.outcome ?? ''}`;
    const cursor = cursorPosition(query.cursor, scope, deliveryIdSchema, true);
    const { rows } = await this.db.query<DeliveryRow>(`WITH keys AS (
        SELECT provider,external_message_id FROM ownline_message_deliveries
        UNION
        SELECT provider,external_message_id FROM ownline_delivery_attempts WHERE status IN ('RETRYING','FAILED')
      ), deliveries AS (
        SELECT entry.provider,entry.external_message_id,number.phone_number AS number,
          CASE WHEN fact.provider IS NOT NULL THEN fact.outcome
            WHEN attempt.status='RETRYING' THEN 'RETRYING' ELSE 'FAILED' END AS outcome,
          fact_lease.user_id AS buyer_id,
          COALESCE(fact.occurred_at,message.received_at,receipt.received_at) AS occurred_at,
          COALESCE(attempt.attempts,0)::int AS attempts,
          attempt.last_error,
          COALESCE(attempt.status='FAILED' AND (fact.provider IS NULL OR
            (fact.outcome='DELIVERED' AND attempt.last_error='${forwardEnqueueFailed}'))
            AND receipt.processing_status='CONNECTION_IMPORTED' AND NOT (receipt.normalized_payload ? 'contentPurgedAt')
            AND jsonb_typeof(receipt.normalized_payload->'sender')='string'
            AND jsonb_typeof(receipt.normalized_payload->'content')='string'
            AND jsonb_typeof(receipt.normalized_payload->'occurredAt')='string',false) AS retryable,
          to_char(COALESCE(fact.occurred_at,message.received_at,receipt.received_at) AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
        FROM keys entry
        LEFT JOIN ownline_message_deliveries fact ON fact.provider=entry.provider AND fact.external_message_id=entry.external_message_id
        LEFT JOIN ownline_delivery_attempts attempt ON attempt.provider=entry.provider AND attempt.external_message_id=entry.external_message_id
        JOIN phone_numbers number ON number.id=COALESCE(fact.number_id,attempt.number_id)
        LEFT JOIN ownline_messages message ON message.provider=entry.provider AND message.external_message_id=entry.external_message_id
        LEFT JOIN provider_message_receipts receipt ON receipt.provider=entry.provider AND receipt.external_message_id=entry.external_message_id
        LEFT JOIN ownline_leases fact_lease ON fact_lease.id=fact.lease_id
      )
      SELECT deliveries.provider,deliveries.external_message_id,deliveries.number,deliveries.outcome,
        buyer.display_name AS buyer,deliveries.occurred_at,deliveries.attempts,deliveries.last_error,
        deliveries.retryable,
        deliveries.external_message_id AS id,deliveries.cursor_time,deliveries.provider AS cursor_tie
      FROM deliveries LEFT JOIN users buyer ON buyer.id=deliveries.buyer_id
      WHERE ($1::text IS NULL OR deliveries.outcome=$1)
        AND deliveries.occurred_at IS NOT NULL
        AND ($2::timestamptz IS NULL OR deliveries.occurred_at<$2 OR
          (deliveries.occurred_at=$2 AND (deliveries.provider>$4 OR
            (deliveries.provider=$4 AND deliveries.external_message_id>$3))))
      ORDER BY deliveries.occurred_at DESC,deliveries.provider ASC,deliveries.external_message_id ASC LIMIT $5`,
    [query.outcome ?? null, cursor?.time ?? null, cursor?.id ?? null, cursor?.tie ?? null, query.limit + 1]);
    return pageOf(rows, query.limit, scope, row => ({
      provider: row.provider, externalMessageId: row.external_message_id, number: row.number, outcome: row.outcome,
      buyer: row.buyer, occurredAt: iso(row.occurred_at)!, attempts: row.attempts, lastError: row.last_error,
      retryable: row.retryable,
    }));
  }

  async retryDelivery(actorId: string, rawProvider: unknown, rawExternalMessageId: unknown) {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    const provider = providerSchema.parse(rawProvider);
    const externalMessageId = deliveryIdSchema.parse(rawExternalMessageId);
    if (provider !== this.environment.pcProvider) fail(404, 'DELIVERY_NOT_RETRYABLE', 'Delivery attempt is not retryable');
    return this.db.transaction(async client => {
      await requireActiveAdmin(client, actorId);
      // The sweep and retention also lock the source receipt before changing its attempt.
      const { rows: [receipt] } = await client.query<{ retryable: boolean }>(`SELECT
          COALESCE(processing_status='CONNECTION_IMPORTED' AND NOT (normalized_payload ? 'contentPurgedAt')
            AND jsonb_typeof(normalized_payload->'sender')='string'
            AND jsonb_typeof(normalized_payload->'content')='string'
            AND jsonb_typeof(normalized_payload->'occurredAt')='string',false) AS retryable
        FROM provider_message_receipts WHERE provider=$1 AND external_message_id=$2 FOR UPDATE`, [provider, externalMessageId]);
      if (!receipt?.retryable) fail(409, 'DELIVERY_NOT_RETRYABLE', 'The source message is incomplete or its content has expired');
      const { rows: [attempt] } = await client.query<{ connection_id: string; number_id: string; attempts: number; last_error: string; status: string }>(
        `SELECT connection_id,number_id,attempts,last_error,status FROM ownline_delivery_attempts
          WHERE provider=$1 AND external_message_id=$2 FOR UPDATE`, [provider, externalMessageId]);
      if (!attempt || attempt.status !== 'FAILED') fail(409, 'DELIVERY_NOT_RETRYABLE', 'Delivery attempt is not retryable');
      const { rows: [connection] } = await client.query<{ id: string }>(`SELECT account.id
        FROM upstream_accounts account
        JOIN pc_agent_identities identity ON identity.site_id='ownline'
          AND identity.agent_id=account.agent_id AND identity.user_id=(SELECT agent.user_id FROM agents agent WHERE agent.id=account.agent_id)
          AND identity.application_id=account.application_id AND identity.issuer=account.issuer AND identity.subject=account.subject
        WHERE account.id=$1 AND account.storefront_id='ownline' AND account.provider=$2
          AND account.owner_kind='AGENT' AND account.agent_id IS NOT NULL AND NOT account.historical_only
          AND account.status='ACTIVE' AND account.auth_status='ACTIVE' AND account.access_expires_at>now()
          AND EXISTS(SELECT 1 FROM phone_numbers number WHERE number.id=$3 AND number.upstream_account_id=account.id)
        FOR SHARE OF account`, [attempt.connection_id, provider, attempt.number_id]);
      if (!connection) fail(409, 'DELIVERY_NOT_RETRYABLE', 'Delivery attempt is not retryable for this connection');
      const { rows: [fact] } = await client.query<{ outcome: string }>(`SELECT outcome FROM ownline_message_deliveries
        WHERE provider=$1 AND external_message_id=$2`, [provider, externalMessageId]);
      if (fact && !(fact.outcome === 'DELIVERED' && attempt.last_error === forwardEnqueueFailed)) {
        fail(409, 'DELIVERY_NOT_RETRYABLE', 'A recorded delivery outcome cannot be retried');
      }
      const { rows: [updated] } = await client.query<{ attempts: number; status: string; next_attempt_at: Date }>(`UPDATE ownline_delivery_attempts
        SET status='RETRYING',next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
        WHERE provider=$1 AND external_message_id=$2 AND status='FAILED'
        RETURNING attempts,status,next_attempt_at`, [provider, externalMessageId]);
      if (!updated) fail(409, 'DELIVERY_NOT_RETRYABLE', 'Delivery attempt is not retryable');
      await writeAudit(client, actorId, 'OWNLINE_DELIVERY_RETRY', `${provider}:${externalMessageId}`,
        'Manual OwnLine delivery retry', attempt, { ...updated, next_attempt_at: iso(updated.next_attempt_at) });
      return { retried: true };
    });
  }
}
