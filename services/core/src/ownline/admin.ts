import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  ownlineAdminAuditQuerySchema, ownlineAdminDeliveriesQuerySchema, ownlineAdminNumberHoldInputSchema,
  ownlineAdminNumbersQuerySchema, ownlineAdminOrdersQuerySchema,
  ownlineAdminOverviewQuerySchema, ownlineAdminOverviewSchema, ownlineAdminOverviewSeriesSchema,
  ownlineAdminRehomeNumberInputSchema, ownlineAdminSwapNumberInputSchema, ownlineAdminTerminateRefundInputSchema,
  ownlineAdminUserStatusInputSchema, ownlineAdminUsersQuerySchema, ownlineAdminNumberSchema,
  ownlinePointsGrantInputSchema, ownlineReasonInputSchema,
  type OwnlineAdminAuditPage, type OwnlineAdminNumber, type OwnlineAdminOverview, type OwnlineAdminOverviewSeries,
  type OwnlineAdminShopFilter, type OwnlineAdminShopKind,
  type OwnlineNumberStatus, type OwnlineUpstreamHealth,
} from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { reserveOrderNumber } from '../order-numbers.js';
import { adjustPoints, compensatePoints, lockPointAccount, refundOrderPoints } from '../points-wallet.js';
import { herosmsReservedSql, lockOwnlineNumber, shopHasPlanSql } from './commerce-common.js';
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
  source_missing: boolean; resource_status: string; manual_hold: boolean; hold_reason: string | null;
  resource_expires_at: Date | null; upstream_health: OwnlineUpstreamHealth; open_issue_count: number;
  lease_id: string | null; shop_id: string | null; shop_kind: OwnlineAdminShopKind | null; shop_status: string | null; connection_id: string; listed: boolean;
};
type OrderRow = PageRow & {
  id: string; order_number: string; kind: 'RENT' | 'RENEW' | 'SMS_PACK' | 'HOLD_EXTEND'; fulfillment_status: string;
  number: string; lease_id: string | null; plan_days: number | null; pack_size: number | null;
  points: number; created_at: Date; expires_at: Date | null; buyer: string;
  shop_id: string | null; shop_name: string | null; shop_kind: OwnlineAdminShopKind | null;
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
  source_missing: boolean; resource_status: string; manual_hold: boolean; hold_reason: string | null;
  resource_expires_at: Date | null; upstream_health: OwnlineUpstreamHealth; open_issue_count: number;
  lease_id: string | null; shop_id: string | null; shop_kind: OwnlineAdminShopKind | null; shop_status: string | null; connection_id: string; listed: boolean;
};

const ownlineNumberRows = `WITH ownline_admin_numbers AS (
  SELECT n.id,n.phone_number,substring(n.phone_number FROM 3 FOR 3) AS area,
    n.source_missing,n.resource_status,n.manual_hold,n.hold_reason,n.resource_expires_at,
    n.upstream_account_id AS connection_id,shop.id AS shop_id,shop.kind AS shop_kind,shop.status AS shop_status,
    CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN lease.id END AS lease_id,
    COALESCE(listing.listed,false) AS listed,
    (SELECT count(*)::int FROM pc_connection_issues pci WHERE pci.number_id=n.id AND pci.resolved_at IS NULL) AS open_issue_count,
    CASE
      WHEN EXISTS (SELECT 1 FROM pc_connection_issues pci WHERE pci.number_id=n.id AND pci.resolved_at IS NULL AND pci.kind='ACCOUNT_CONFLICT') THEN 'CONFLICT'
      WHEN n.source_missing THEN 'MISSING'
      WHEN n.resource_status NOT IN ('ONLINE','LOCAL') THEN 'OFFLINE'
      WHEN n.resource_expires_at IS NOT NULL AND n.resource_expires_at<=now() THEN 'EXPIRED'
      ELSE 'HEALTHY'
    END AS upstream_health,
    CASE
      WHEN lease.id IS NOT NULL AND lease.expires_at>now() THEN 'LEASED'
      WHEN lease.id IS NOT NULL AND lease.hold_until>now() THEN 'HELD'
      WHEN release.id IS NOT NULL THEN 'PENDING'
      WHEN number_lock.id IS NOT NULL THEN 'LOCKED'
      WHEN shop.id IS NOT NULL AND shop.status='ACTIVE' AND account.status='ACTIVE' AND account.auth_status='ACTIVE'
        AND account.access_expires_at>now() AND NOT account.historical_only
        AND account.capabilities @> ARRAY['NUMBER_LEASE']::text[]
        AND account.enabled_capabilities @> ARRAY['NUMBER_LEASE']::text[]
        AND n.resource_status IN ('LOCAL','ONLINE') AND NOT n.source_missing AND n.sale_enabled AND NOT n.manual_hold
        AND n.pc_capabilities @> ARRAY['NUMBER_LEASE']::text[]
        AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now())
        AND ${shopHasPlanSql('shop.id')}
        AND COALESCE(listing.listed,false)
        THEN 'AVAILABLE'
      ELSE 'UNAVAILABLE'
    END AS status,
    CASE WHEN shop.id IS NULL THEN NULL
      WHEN shop.kind='OFFICIAL' AND shop.status='ACTIVE' THEN '官方店铺'
      WHEN shop.kind='OFFICIAL' THEN COALESCE(NULLIF(agent.name,''),'旧官方店')
      ELSE COALESCE(NULLIF(profile.name,''),agent.name) END AS shop,
    CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN owner.public_no END AS owner_public_no,
    CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN owner.display_name END AS owner_display_name,
    CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN lease.expires_at END AS lease_expires_at,
    release.released_at,release.relist_available_at,n.created_at,
    to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
  FROM phone_numbers n
  JOIN upstream_accounts account ON account.id=n.upstream_account_id AND account.storefront_id='ownline' AND account.owner_kind='AGENT'
  LEFT JOIN LATERAL (
    SELECT s.id,s.kind,s.status,s.agent_id
    FROM shops s
    WHERE s.connection_id=account.id AND s.site_id='ownline'
    ORDER BY (s.status='ACTIVE') DESC,COALESCE(s.suspended_at,s.created_at) DESC,s.created_at DESC,s.id DESC
    LIMIT 1
  ) shop ON true
  LEFT JOIN ownline_number_listings listing ON listing.number_id=n.id AND listing.shop_id=shop.id
  LEFT JOIN ownline_shop_profiles profile ON profile.shop_id=shop.id
  LEFT JOIN agents agent ON agent.id=shop.agent_id
  LEFT JOIN ownline_leases lease ON lease.number_id=n.id AND lease.status IN ('ACTIVE','HELD')
  LEFT JOIN users owner ON owner.id=lease.user_id
  LEFT JOIN ownline_number_locks number_lock ON number_lock.number_id=n.id AND number_lock.expires_at>now()
  LEFT JOIN ownline_number_releases release ON release.number_id=n.id AND release.relisted_at IS NULL
)`;

const adminNumberSelectCols = `id,phone_number,area,status,shop,owner_public_no,owner_display_name,
  lease_expires_at,released_at,relist_available_at,source_missing,resource_status,manual_hold,hold_reason,
  resource_expires_at,upstream_health,open_issue_count,lease_id,shop_id,shop_kind,shop_status,connection_id,listed,cursor_time`;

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
    sourceMissing: row.source_missing,
    resourceStatus: row.resource_status,
    manualHold: row.manual_hold,
    holdReason: row.hold_reason,
    pcExpiresAt: iso(row.resource_expires_at),
    upstreamHealth: row.upstream_health,
    openIssueCount: row.open_issue_count,
    leaseId: row.lease_id,
    shopId: row.shop_id,
    shopKind: row.shop_kind,
    shopStatus: row.shop_status,
    connectionId: row.connection_id,
    listed: row.listed,
  });
}
function mapOrder(row: OrderRow) {
  const status = row.fulfillment_status === 'COMPLETED' ? 'COMPLETED'
    : row.fulfillment_status === 'FAILED' || row.fulfillment_status === 'CANCELLED' ? 'FAILED' : 'PENDING';
  return {
    id: row.id, orderNo: row.order_number, kind: row.kind, status, number: row.number, leaseId: row.lease_id,
    planDays: row.plan_days, packSize: row.pack_size, points: row.points, createdAt: iso(row.created_at)!,
    expiresAt: iso(row.expires_at), failureReason: null, buyer: row.buyer,
    shopId: row.shop_id, shopName: row.shop_name, shopKind: row.shop_kind,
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

type ShopScope = { mode: 'OFFICIAL' | 'AGENTS' | 'ALL' | 'SHOP'; uuid: string | null; value: OwnlineAdminShopFilter };
function parseShopScope(shopId: OwnlineAdminShopFilter | undefined, defaultAll = true): ShopScope {
  const resolved: OwnlineAdminShopFilter = shopId ?? (defaultAll ? 'ALL' : 'OFFICIAL');
  if (resolved === 'OFFICIAL') return { mode: 'OFFICIAL', uuid: null, value: 'OFFICIAL' };
  if (resolved === 'AGENTS') return { mode: 'AGENTS', uuid: null, value: 'AGENTS' };
  if (resolved === 'ALL') return { mode: 'ALL', uuid: null, value: 'ALL' };
  return { mode: 'SHOP', uuid: resolved, value: resolved };
}
const ORDER_SHOP_ID_EXPR = 'COALESCE(op.shop_id,hp.shop_id,ot.shop_id,l_init.shop_id,l_period.shop_id,l_pack.shop_id,u.shop_id)';

@Injectable()
export class OwnlineAdmin {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private requireOwnline() {
    if (this.environment.siteId !== 'ownline') fail(404, 'NOT_FOUND', 'Not found');
  }

  private async validateShopScope(shopId: OwnlineAdminShopFilter | undefined, defaultAll = true): Promise<ShopScope> {
    const scope = parseShopScope(shopId, defaultAll);
    if (scope.mode === 'SHOP' && scope.uuid) {
      const { rows: [shop] } = await this.db.query<{ kind: string }>(
        'SELECT kind FROM shops WHERE id=$1 AND site_id=$2', [scope.uuid, this.environment.siteId]);
      if (!shop) fail(404, 'SHOP_NOT_FOUND', 'Shop not found');
      if (shop.kind === 'OFFICIAL') return { mode: 'OFFICIAL', uuid: null, value: 'OFFICIAL' };
    }
    return scope;
  }

  private async resolveTimeZone(rawTz?: string): Promise<string> {
    const tz = rawTz?.trim();
    if (!tz) return 'Asia/Shanghai';
    const { rowCount } = await this.db.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [tz]);
    if (!rowCount) fail(400, 'VALIDATION_ERROR', 'Unknown time zone');
    return tz;
  }

  private async computeSeries(client: Pick<PoolClient, 'query'>, tz: string, days: number, shopScope: ShopScope): Promise<OwnlineAdminOverviewSeries> {
    const userWalletFilter = `(
      b.shop_mode = 'ALL'
      OR (b.shop_mode = 'OFFICIAL' AND u.shop_id IS NULL)
      OR (b.shop_mode = 'AGENTS' AND u.shop_id IS NOT NULL)
      OR (b.shop_mode = 'SHOP' AND u.shop_id = b.shop_uuid)
    )`;
    const rechargeWalletFilter = `(
      b.shop_mode = 'ALL'
      OR (b.shop_mode = 'OFFICIAL' AND u.shop_id IS NULL AND r.source_payload#>>'{ownlineRecharge,shopId}' IS NULL)
      OR (b.shop_mode = 'AGENTS' AND (u.shop_id IS NOT NULL OR r.source_payload#>>'{ownlineRecharge,shopId}' IS NOT NULL))
      OR (b.shop_mode = 'SHOP' AND (u.shop_id = b.shop_uuid OR r.source_payload#>>'{ownlineRecharge,shopId}' = b.shop_uuid::text))
    )`;
    const baseCte = `WITH params AS (
        SELECT $1::text AS tz, $2::int AS days, $3::text AS shop_mode, $4::uuid AS shop_uuid,
          ((now() AT TIME ZONE $1)::date - ($2::int - 1)) AS start_day,
          (now() AT TIME ZONE $1)::date AS end_day
      ),
      bounds AS (
        SELECT tz, days, shop_mode, shop_uuid, start_day, end_day,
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
        FROM orders o
        JOIN users u ON u.id = o.user_id
        CROSS JOIN bounds b
        LEFT JOIN ownline_order_funding f ON f.order_id = o.id AND f.released_at IS NULL
        WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline'
          AND o.fulfillment_status = 'COMPLETED'
          AND ${userWalletFilter}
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
        FROM recharge_orders r
        JOIN users u ON u.id = r.user_id
        CROSS JOIN bounds b
        WHERE r.sales_storefront_id = 'ownline' AND r.status = 'SUCCEEDED'
          AND ${rechargeWalletFilter}
          AND COALESCE(r.credited_at, r.paid_at, r.created_at) >= b.start_ts
          AND COALESCE(r.credited_at, r.paid_at, r.created_at) < b.end_ts
        GROUP BY 1
      ),
      bonus_grants_raw AS (
        SELECT (g.created_at AT TIME ZONE b.tz)::date AS day, g.points::bigint AS points
        FROM ownline_campaign_grants g
        JOIN users u ON u.id = g.user_id
        CROSS JOIN bounds b
        WHERE ${userWalletFilter}
          AND g.created_at >= b.start_ts AND g.created_at < b.end_ts
        UNION ALL
        SELECT (r.redeemed_at AT TIME ZONE b.tz)::date AS day, r.points::bigint AS points
        FROM ownline_gift_redemptions r
        JOIN users u ON u.id = r.user_id
        CROSS JOIN bounds b
        WHERE ${userWalletFilter}
          AND r.redeemed_at >= b.start_ts AND r.redeemed_at < b.end_ts
        UNION ALL
        SELECT (COALESCE(rw.granted_at, rw.created_at) AT TIME ZONE b.tz)::date AS day, rw.points::bigint AS points
        FROM ownline_referral_rewards rw
        JOIN users u ON u.id = rw.inviter_id
        CROSS JOIN bounds b
        WHERE rw.status = 'GRANTED'
          AND ${userWalletFilter}
          AND COALESCE(rw.granted_at, rw.created_at) >= b.start_ts
          AND COALESCE(rw.granted_at, rw.created_at) < b.end_ts
        UNION ALL
        SELECT (l.created_at AT TIME ZONE b.tz)::date AS day, l.delta::bigint AS points
        FROM point_ledger l
        JOIN users u ON u.id = l.user_id AND u.auth_kind = 'LOCAL'
        CROSS JOIN bounds b
        WHERE l.type = 'COMPENSATION' AND l.delta > 0
          AND ${userWalletFilter}
          AND COALESCE(l.business_id, '') NOT LIKE 'admin_terminate_refund:%'
          AND COALESCE(l.business_id, '') NOT LIKE 'admin-terminate-refund:%'
          AND l.created_at >= b.start_ts AND l.created_at < b.end_ts
      ),
      bonus_grants_daily AS (
        SELECT day, COALESCE(sum(points), 0)::bigint AS bonus_granted
        FROM bonus_grants_raw GROUP BY 1
      ),
      refunded_raw AS (
        SELECT (COALESCE(f.released_at, pr.settled_at, o.created_at) AT TIME ZONE b.tz)::date AS day,
          COALESCE(f.total_points, pr.points, o.total_points)::bigint AS points
        FROM orders o
        JOIN users u ON u.id = o.user_id
        CROSS JOIN bounds b
        LEFT JOIN ownline_order_funding f ON f.order_id = o.id
        LEFT JOIN point_reservations pr ON pr.id = o.point_reservation_id
        WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline'
          AND ${userWalletFilter}
          AND (f.released_at IS NOT NULL OR pr.status = 'RELEASED')
          AND COALESCE(f.released_at, pr.settled_at, o.created_at) >= b.start_ts
          AND COALESCE(f.released_at, pr.settled_at, o.created_at) < b.end_ts
        UNION ALL
        SELECT (pl.created_at AT TIME ZONE b.tz)::date AS day, pl.delta::bigint AS points
        FROM point_ledger pl
        JOIN orders o ON o.point_reservation_id = pl.reservation_id
        JOIN users u ON u.id = o.user_id
        LEFT JOIN ownline_order_funding f ON f.order_id = o.id
        CROSS JOIN bounds b
        WHERE pl.type = 'ORDER_REFUND' AND pl.delta > 0
          AND o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline'
          AND ${userWalletFilter}
          AND f.released_at IS NULL
          AND pl.created_at >= b.start_ts AND pl.created_at < b.end_ts
        UNION ALL
        SELECT (pl.created_at AT TIME ZONE b.tz)::date AS day, pl.delta::bigint AS points
        FROM point_ledger pl
        JOIN ownline_leases l ON pl.business_id IN ('admin_terminate_refund:' || l.id::text, 'admin-terminate-refund:' || l.id::text)
        JOIN shops s ON s.id = l.shop_id AND s.site_id = 'ownline'
        JOIN users u ON u.id = pl.user_id
        CROSS JOIN bounds b
        WHERE pl.type = 'COMPENSATION' AND pl.delta > 0
          AND (pl.business_id LIKE 'admin_terminate_refund:%' OR pl.business_id LIKE 'admin-terminate-refund:%')
          AND ${userWalletFilter}
          AND pl.created_at >= b.start_ts AND pl.created_at < b.end_ts
      ),
      refunded_daily AS (
        SELECT day, count(*)::int AS order_refunded_count,
          COALESCE(sum(points), 0)::bigint AS order_refunded_points
        FROM refunded_raw GROUP BY 1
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
        JOIN users u ON u.id = r.user_id
        CROSS JOIN bounds b
        WHERE (
            e.kind IN ('PAYMENT_CHARGEBACK', 'PAYMENT_REFUNDED')
            OR (e.kind = 'PAYMENT_STATE_AFTER_SUCCESS'
              AND lower(COALESCE(e.details->>'state', '')) IN ('chargeback', 'refunded'))
          )
          AND ${rechargeWalletFilter}
          AND e.created_at >= b.start_ts AND e.created_at < b.end_ts
      ),
      disputes_daily AS (
        SELECT (d.created_at AT TIME ZONE b.tz)::date AS day,
          count(*)::int AS dispute_count,
          COALESCE(sum(d.amount_minor), 0)::bigint AS dispute_points
        FROM dispute_rows d CROSS JOIN bounds b
        GROUP BY 1
      )`;

    const seriesParams = [tz, days, shopScope.mode, shopScope.uuid];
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
      ORDER BY s.day ASC`, seriesParams);
    const { rows: [disabledRow] } = await client.query<{ disabled_users: number }>(`${baseCte}
      SELECT count(DISTINCT d.user_id)::int AS disabled_users
      FROM dispute_rows d
      JOIN users u ON u.id = d.user_id AND u.account_status = 'DISABLED'
      WHERE d.is_chargeback`, seriesParams);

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

    return ownlineAdminOverviewSeriesSchema.parse({ days, tz, shopId: shopScope.value, daily, finance, kinds });
  }

  async overviewSeries(rawQuery: unknown = {}): Promise<OwnlineAdminOverviewSeries> {
    this.requireOwnline();
    const query = ownlineAdminOverviewQuerySchema.parse(rawQuery ?? {});
    const [tz, shopScope] = await Promise.all([
      this.resolveTimeZone(query.tz),
      this.validateShopScope(query.shopId, false),
    ]);
    return this.db.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      return this.computeSeries(client, tz, query.days, shopScope);
    });
  }

  async overview(rawQuery: unknown = {}): Promise<OwnlineAdminOverview> {
    this.requireOwnline();
    const query = ownlineAdminOverviewQuerySchema.parse(rawQuery ?? {});
    const [tz, shopScope] = await Promise.all([
      this.resolveTimeZone(query.tz),
      this.validateShopScope(query.shopId, false),
    ]);
    return this.db.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const numberCounts = await client.query<{ status: OwnlineNumberStatus; count: number }>(`${ownlineNumberRows}
        SELECT status,count(*)::int AS count FROM ownline_admin_numbers
        WHERE ($1::text = 'ALL'
          OR ($1::text = 'OFFICIAL' AND shop_kind = 'OFFICIAL' AND shop_status = 'ACTIVE')
          OR ($1::text = 'AGENTS' AND shop_kind = 'AGENT')
          OR ($1::text = 'SHOP' AND shop_id = $2::uuid))
        GROUP BY status`, [shopScope.mode, shopScope.uuid]);
      const processingPacks = await client.query<{ count: number }>(`SELECT count(*)::int AS count
        FROM orders o JOIN users u ON u.id = o.user_id
        WHERE o.product_type='OWNLINE' AND o.sales_storefront_id='ownline'
          AND o.operation_kind='SMS_PACK' AND o.fulfillment_status='PROCESSING'
          AND ($2::text = 'ALL'
            OR ($2::text = 'OFFICIAL' AND u.shop_id IS NULL)
            OR ($2::text = 'AGENTS' AND u.shop_id IS NOT NULL)
            OR ($2::text = 'SHOP' AND u.shop_id = $3::uuid))
          AND (o.created_at AT TIME ZONE $1)::date=(now() AT TIME ZONE $1)::date`,
      [tz, shopScope.mode, shopScope.uuid]);
      const extra = await client.query<{ expiring_soon: number; stock_processing: number; delivery_failed: number }>(`SELECT
        (SELECT count(*)::int FROM ownline_leases l
          JOIN shops s ON s.id = l.shop_id AND s.site_id = 'ownline'
          WHERE l.status IN ('ACTIVE','HELD')
            AND l.expires_at>now() AND l.expires_at<=now()+interval '3 days'
            AND ($1::text = 'ALL'
              OR ($1::text = 'OFFICIAL' AND s.kind = 'OFFICIAL')
              OR ($1::text = 'AGENTS' AND s.kind = 'AGENT')
              OR ($1::text = 'SHOP' AND l.shop_id = $2::uuid))) AS expiring_soon,
        (SELECT count(*)::int FROM ownline_stock_orders WHERE status IN ('SUBMITTED','PROCESSING')) AS stock_processing,
        (SELECT count(*)::int FROM ownline_delivery_attempts a
          LEFT JOIN LATERAL (
            SELECT s.id, s.kind, s.status FROM shops s
            WHERE s.connection_id = a.connection_id AND s.site_id = 'ownline'
            ORDER BY (s.status = 'ACTIVE') DESC, COALESCE(s.suspended_at, s.created_at) DESC, s.created_at DESC, s.id DESC LIMIT 1
          ) s ON true
          WHERE a.status='FAILED'
            AND ($1::text = 'ALL'
              OR ($1::text = 'OFFICIAL' AND s.kind = 'OFFICIAL' AND s.status = 'ACTIVE')
              OR ($1::text = 'AGENTS' AND s.kind = 'AGENT')
              OR ($1::text = 'SHOP' AND s.id = $2::uuid))) AS delivery_failed`,
      [shopScope.mode, shopScope.uuid]);
      const recent = await client.query<OrderRow>(`${this.orderSelect()}
        WHERE o.product_type='OWNLINE' AND o.sales_storefront_id='ownline' AND o.operation_kind IN ('RENT','RENEW','SMS_PACK','HOLD_EXTEND')
          AND ($1::text = 'ALL'
            OR ($1::text = 'OFFICIAL' AND (s.kind = 'OFFICIAL' OR ${ORDER_SHOP_ID_EXPR} IS NULL))
            OR ($1::text = 'AGENTS' AND ${ORDER_SHOP_ID_EXPR} IS NOT NULL AND COALESCE(s.kind, 'AGENT') <> 'OFFICIAL')
            OR ($1::text = 'SHOP' AND ${ORDER_SHOP_ID_EXPR} = $2::uuid))
        ORDER BY o.created_at DESC,o.id ASC LIMIT 6`, [shopScope.mode, shopScope.uuid]);
      const ecoRes = await client.query<{
        active_shops: number; orders: number; spend_points: string | number;
        recharge_count: number; recharged_points: string | number;
      }>(`WITH bounds AS (
          SELECT
            (((now() AT TIME ZONE $1)::date - ($2::int - 1))::timestamp AT TIME ZONE $1) AS start_ts,
            (((now() AT TIME ZONE $1)::date + 1)::timestamp AT TIME ZONE $1) AS end_ts
        )
        SELECT
          (SELECT count(*)::int FROM shops WHERE site_id = 'ownline' AND kind = 'AGENT' AND status = 'ACTIVE') AS active_shops,
          (SELECT count(*)::int
            FROM orders o JOIN users u ON u.id = o.user_id CROSS JOIN bounds b
            WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline'
              AND o.fulfillment_status = 'COMPLETED' AND u.shop_id IS NOT NULL
              AND o.created_at >= b.start_ts AND o.created_at < b.end_ts) AS orders,
          (SELECT COALESCE(sum(
              CASE WHEN COALESCE(o.request_payload->>'kind', '') = 'TRIAL' THEN 0
                ELSE COALESCE(f.cash_points, o.total_points) END
            ), 0)::bigint
            FROM orders o JOIN users u ON u.id = o.user_id CROSS JOIN bounds b
            LEFT JOIN ownline_order_funding f ON f.order_id = o.id AND f.released_at IS NULL
            WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline'
              AND o.fulfillment_status = 'COMPLETED' AND u.shop_id IS NOT NULL
              AND o.created_at >= b.start_ts AND o.created_at < b.end_ts) AS spend_points,
          (SELECT count(*)::int
            FROM recharge_orders r JOIN users u ON u.id = r.user_id CROSS JOIN bounds b
            WHERE r.sales_storefront_id = 'ownline' AND r.status = 'SUCCEEDED'
              AND (u.shop_id IS NOT NULL OR r.source_payload#>>'{ownlineRecharge,shopId}' IS NOT NULL)
              AND COALESCE(r.credited_at, r.paid_at, r.created_at) >= b.start_ts
              AND COALESCE(r.credited_at, r.paid_at, r.created_at) < b.end_ts) AS recharge_count,
          (SELECT COALESCE(sum(r.points), 0)::bigint
            FROM recharge_orders r JOIN users u ON u.id = r.user_id CROSS JOIN bounds b
            WHERE r.sales_storefront_id = 'ownline' AND r.status = 'SUCCEEDED'
              AND (u.shop_id IS NOT NULL OR r.source_payload#>>'{ownlineRecharge,shopId}' IS NOT NULL)
              AND COALESCE(r.credited_at, r.paid_at, r.created_at) >= b.start_ts
              AND COALESCE(r.credited_at, r.paid_at, r.created_at) < b.end_ts) AS recharged_points`,
      [tz, query.days]);
      const series = await this.computeSeries(client, tz, query.days, shopScope);
      const numbers: Record<OwnlineNumberStatus, number> = {
        AVAILABLE: 0, LOCKED: 0, LEASED: 0, HELD: 0, PENDING: 0, UNAVAILABLE: 0,
      };
      for (const row of numberCounts.rows) numbers[row.status] = row.count;
      const stats = extra.rows[0];
      const eco = ecoRes.rows[0];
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
        shopId: shopScope.value,
        daily: series.daily,
        finance: series.finance,
        kinds: series.kinds,
        agentEcosystem: {
          activeShops: eco?.active_shops ?? 0,
          orders: eco?.orders ?? 0,
          spendPoints: toInt(eco?.spend_points),
          rechargedPoints: toInt(eco?.recharged_points),
          rechargeCount: eco?.recharge_count ?? 0,
        },
      };
      return ownlineAdminOverviewSchema.parse(result);
    });
  }

  async users(rawQuery: unknown) {
    this.requireOwnline();
    const query = ownlineAdminUsersQuerySchema.parse(rawQuery);
    const shopScope = await this.validateShopScope(query.shopId, true);
    const search = safeSearch(query.search);
    const publicTerm = query.search?.trim() ?? '';
    const publicSearch = /^u?\d+$/i.test(publicTerm) ? publicTerm.replace(/^u/i, '') : null;
    const scope = `ownline-admin-users:${shopScope.value}:${search ?? ''}`;
    const cursor = cursorPosition(query.cursor, scope, uuidSchema);
    const { rows } = await this.db.query<UserPageRow>(`SELECT u.id,u.public_no,u.email,u.display_name,u.account_status,u.shop_id,
      CASE WHEN u.shop_id IS NULL THEN '官方店铺' ELSE COALESCE(NULLIF(scope_profile.name,''),scope_agent.name,'代理店铺') END AS shop_name,
      wallet.available_points AS balance,
      (SELECT count(*)::int FROM ownline_leases lease WHERE lease.user_id=u.id AND lease.status IN ('ACTIVE','HELD')
        AND lease.hold_until>now()) AS leases,
      u.created_at,to_char(u.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
      FROM users u JOIN point_accounts wallet ON wallet.user_id=u.id
      LEFT JOIN shops scope_shop ON scope_shop.id=u.shop_id AND scope_shop.site_id='ownline'
      LEFT JOIN agents scope_agent ON scope_agent.id=scope_shop.agent_id
      LEFT JOIN ownline_shop_profiles scope_profile ON scope_profile.shop_id=scope_shop.id
      WHERE u.auth_kind='LOCAL'
        AND ($1::text = 'ALL'
          OR ($1::text = 'OFFICIAL' AND u.shop_id IS NULL)
          OR ($1::text = 'AGENTS' AND u.shop_id IS NOT NULL)
          OR ($1::text = 'SHOP' AND u.shop_id = $2::uuid))
        AND ($3::text IS NULL OR strpos(lower(u.email),lower($3))>0
        OR strpos(lower(u.display_name),lower($3))>0 OR strpos(u.id::text,lower($3))>0
        OR ($4::text IS NOT NULL AND strpos(u.public_no::text,$4)>0))
        AND ($5::timestamptz IS NULL OR u.created_at<$5 OR (u.created_at=$5 AND u.id>$6::uuid))
      ORDER BY u.created_at DESC,u.id ASC LIMIT $7`,
    [shopScope.mode, shopScope.uuid, search, publicSearch, cursor?.time ?? null, cursor?.id ?? null, query.limit + 1]);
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
      let balanceAfter: number;
      if (input.points > 0) {
        const ledger = await compensatePoints(client, account, {
          points: input.points, actorId, reason: '官方发放', businessId, allowPinclodeAdmin: true,
        });
        // Official grants are bonus (spend-only, spent first, marketing cost), not cash (2026-11-18).
        if (account.available_points > beforeBalance) await addBonus(client, account, account.available_points - beforeBalance);
        balanceAfter = ledger.balance_after;
      } else {
        if (account.available_points + input.points < 0) {
          fail(409, 'INSUFFICIENT_POINTS', 'User balance is lower than the requested clawback amount');
        }
        const ledger = await adjustPoints(client, account, {
          delta: input.points,
          businessId,
          description: `官方扣减：${input.reason}`,
          payload: { actorId, targetUserId, points: input.points, reason: input.reason },
        });
        balanceAfter = ledger.balance_after;
      }
      const result = { balance: balanceAfter, points: input.points };
      await writeAudit(client, actorId, input.points > 0 ? 'OWNLINE_POINTS_GRANT' : 'OWNLINE_POINTS_CLAWBACK', targetUserId, input.reason,
        { balance: beforeBalance }, result);
      await client.query('UPDATE ownline_idempotency SET response=$4::jsonb WHERE user_id=$1 AND scope=$2 AND key=$3',
        [actorId, adminGrantScope, key, JSON.stringify(result)]);
      return result;
    });
  }

  async setUserStatus(actorId: string, targetUserId: string, rawInput: unknown) {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    targetUserId = uuidSchema.parse(targetUserId);
    const input = ownlineAdminUserStatusInputSchema.parse(rawInput);
    if (actorId === targetUserId) fail(409, 'CANNOT_MODIFY_SELF', 'You cannot change your own account status');
    return this.db.transaction(async client => {
      await requireActiveAdmin(client, actorId);
      const { rows: [target] } = await client.query<{
        id: string; email: string; role: string; auth_kind: string; account_status: string;
      }>('SELECT id,email,role,auth_kind,account_status FROM users WHERE id=$1 FOR UPDATE', [targetUserId]);
      if (!target) fail(404, 'NOT_FOUND', 'User not found');
      if (target.role !== 'USER' || target.auth_kind !== 'LOCAL') {
        fail(409, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'Only local buyer accounts can be enabled or disabled');
      }
      if (target.account_status === input.status) {
        return { id: target.id, status: input.status, sessionsRevoked: 0 };
      }
      await client.query('UPDATE users SET account_status=$2 WHERE id=$1', [target.id, input.status]);
      let sessionsRevoked = 0;
      if (input.status === 'DISABLED') {
        const res = await client.query('DELETE FROM sessions WHERE user_id=$1', [target.id]);
        sessionsRevoked = res.rowCount ?? 0;
        await client.query('DELETE FROM password_reset_tokens WHERE user_id=$1', [target.id]);
      }
      await writeAudit(client, actorId, 'OWNLINE_USER_STATUS', target.id, input.reason,
        { status: target.account_status, email: target.email },
        { status: input.status, sessionsRevoked });
      return { id: target.id, status: input.status, sessionsRevoked };
    });
  }

  async numbers(rawQuery: unknown) {
    this.requireOwnline();
    const query = ownlineAdminNumbersQuerySchema.parse(rawQuery);
    const shopScope = await this.validateShopScope(query.shopId, true);
    const search = safeSearch(query.search);
    const scope = `ownline-admin-numbers:${query.status ?? ''}:${query.upstreamHealth ?? ''}:${shopScope.value}:${search ?? ''}`;
    const cursor = cursorPosition(query.cursor, scope, uuidSchema);
    const { rows } = await this.db.query<NumberPageRow>(`${ownlineNumberRows}
      SELECT ${adminNumberSelectCols}
      FROM ownline_admin_numbers number
      WHERE ($1::text IS NULL OR strpos(number.phone_number,$1)>0
        OR strpos(number.id::text,lower($1))>0 OR strpos(COALESCE(number.area,''),$1)>0)
        AND ($2::text IS NULL OR number.status=$2)
        AND ($3::text IS NULL
          OR ($3='ISSUE' AND number.upstream_health<>'HEALTHY')
          OR ($3<>'ISSUE' AND number.upstream_health=$3))
        AND ($4::text = 'ALL'
          OR ($4::text = 'OFFICIAL' AND number.shop_kind = 'OFFICIAL' AND number.shop_status = 'ACTIVE')
          OR ($4::text = 'AGENTS' AND number.shop_kind = 'AGENT')
          OR ($4::text = 'SHOP' AND number.shop_id = $5::uuid))
        AND ($6::timestamptz IS NULL OR number.created_at<$6 OR (number.created_at=$6 AND number.id>$7::uuid))
      ORDER BY number.created_at DESC,number.id ASC LIMIT $8`,
    [search, query.status ?? null, query.upstreamHealth ?? null, shopScope.mode, shopScope.uuid, cursor?.time ?? null, cursor?.id ?? null, query.limit + 1]);
    return pageOf(rows, query.limit, scope, numberView);
  }

  async relist(actorId: string, numberId: string, rawInput: unknown): Promise<OwnlineAdminNumber> {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    numberId = uuidSchema.parse(numberId);
    const input = ownlineReasonInputSchema.parse(rawInput);
    return this.db.transaction(async client => {
      await lockOwnlineNumber(client, numberId);
      const { rows: [numRow] } = await client.query<{ id: string; source_missing: boolean; resource_status: string }>(
        `SELECT number.id,number.source_missing,number.resource_status FROM phone_numbers number
          JOIN upstream_accounts account ON account.id=number.upstream_account_id
          WHERE number.id=$1 AND account.storefront_id='ownline' FOR UPDATE OF number`, [numberId]);
      if (!numRow) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
      if (numRow.source_missing || !['ONLINE', 'LOCAL'].includes(numRow.resource_status)) {
        fail(409, 'NUMBER_UPSTREAM_UNAVAILABLE', 'Cannot relist a number that is offline or missing upstream');
      }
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
        SELECT ${adminNumberSelectCols} FROM ownline_admin_numbers WHERE id=$1`, [numberId]);
      if (!number) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
      return numberView({ ...number, released_at: updated.released_at, relist_available_at: null });
    });
  }

  async setNumberHold(actorId: string, numberId: string, rawInput: unknown): Promise<OwnlineAdminNumber> {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    numberId = uuidSchema.parse(numberId);
    const input = ownlineAdminNumberHoldInputSchema.parse(rawInput);
    return this.db.transaction(async client => {
      await lockOwnlineNumber(client, numberId);
      await requireActiveAdmin(client, actorId);
      const { rows: [before] } = await client.query<{ id: string; phone_number: string; manual_hold: boolean; hold_reason: string | null }>(
        `SELECT n.id,n.phone_number,n.manual_hold,n.hold_reason FROM phone_numbers n
          JOIN upstream_accounts a ON a.id=n.upstream_account_id
          WHERE n.id=$1 AND a.storefront_id='ownline' FOR UPDATE OF n`, [numberId]);
      if (!before) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
      await client.query(`UPDATE phone_numbers SET manual_hold=$2,hold_reason=$3,hold_updated_at=now() WHERE id=$1`,
        [numberId, input.hold, input.hold ? input.reason : null]);
      if (input.hold) {
        await client.query(`UPDATE ownline_number_listings SET listed=false,updated_by=$2,updated_at=now() WHERE number_id=$1 AND listed`,
          [numberId, actorId]);
      }
      await writeAudit(client, actorId, input.hold ? 'OWNLINE_NUMBER_HOLD' : 'OWNLINE_NUMBER_UNHOLD', numberId, input.reason,
        { phoneNumber: before.phone_number, manualHold: before.manual_hold, holdReason: before.hold_reason },
        { manualHold: input.hold, holdReason: input.hold ? input.reason : null });
      const { rows: [number] } = await client.query<NumberViewRow>(`${ownlineNumberRows}
        SELECT ${adminNumberSelectCols} FROM ownline_admin_numbers WHERE id=$1`, [numberId]);
      if (!number) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
      return numberView(number);
    });
  }

  async terminateAndRefund(actorId: string, numberId: string, rawInput: unknown) {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    numberId = uuidSchema.parse(numberId);
    const input = ownlineAdminTerminateRefundInputSchema.parse(rawInput);
    return this.db.transaction(async client => {
      await lockOwnlineNumber(client, numberId);
      await requireActiveAdmin(client, actorId);
      const { rows: [lease] } = await client.query<{
        id: string; user_id: string; number_id: string; shop_id: string; status: string;
        started_at: Date; expires_at: Date; hold_until: Date; phone_number: string;
      }>(`SELECT l.id,l.user_id,l.number_id,l.shop_id,l.status,l.started_at,l.expires_at,l.hold_until,n.phone_number
        FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
        WHERE l.number_id=$1 AND l.status IN ('ACTIVE','HELD') FOR UPDATE OF l`, [numberId]);
      if (!lease) fail(404, 'LEASE_NOT_FOUND', 'No active or held lease found on this number');

      const account = await lockPointAccount(client, lease.user_id, true);
      const beforeBalance = account.available_points;
      let refundedPoints = 0;

      if (input.refundMode !== 'NONE') {
        const { rows: [latestPeriod] } = await client.query<{
          order_id: string; starts_at: Date; ends_at: Date; total_points: number;
          point_reservation_id: string | null; request_payload: Record<string, unknown> | null;
        }>(`SELECT p.order_id,p.starts_at,p.ends_at,o.total_points,o.point_reservation_id,o.request_payload
          FROM ownline_lease_periods p JOIN orders o ON o.id=p.order_id
          WHERE p.lease_id=$1 ORDER BY p.ends_at DESC LIMIT 1`, [lease.id]);
        const isTrial = latestPeriod?.request_payload && (latestPeriod.request_payload as { kind?: unknown }).kind === 'TRIAL';
        if (latestPeriod && !isTrial && latestPeriod.total_points > 0) {
          if (input.refundMode === 'FULL') {
            refundedPoints = latestPeriod.total_points;
          } else {
            const nowMs = Date.now();
            const remainingMs = Math.max(0, lease.expires_at.getTime() - nowMs);
            const periodMs = Math.max(1, latestPeriod.ends_at.getTime() - latestPeriod.starts_at.getTime());
            refundedPoints = Math.min(latestPeriod.total_points, Math.max(0, Math.round((latestPeriod.total_points * remainingMs) / periodMs)));
          }
          if (refundedPoints > 0) {
            const businessId = `admin_terminate_refund:${lease.id}`;
            let refundedViaOrder = false;
            if (latestPeriod.point_reservation_id) {
              const { rows: [res] } = await client.query<{ id: string; status: string; points: number; refunded_points: number }>(
                'SELECT id,status,points,refunded_points FROM point_reservations WHERE id=$1 FOR UPDATE',
                [latestPeriod.point_reservation_id]);
              if (res && res.status === 'CAPTURED' && res.refunded_points + refundedPoints <= res.points) {
                await refundOrderPoints(client, account, {
                  reservationId: res.id,
                  points: refundedPoints,
                  businessId,
                  description: `管理员强退退费 ${lease.phone_number}`,
                  actorId,
                });
                refundedViaOrder = true;
              }
            }
            if (!refundedViaOrder) {
              await compensatePoints(client, account, {
                points: refundedPoints,
                actorId,
                reason: `管理员强退退费 (${lease.phone_number}): ${input.reason}`.slice(0, 500),
                businessId,
                allowPinclodeAdmin: true,
              });
            }
          }
        }
      }

      await client.query(`UPDATE ownline_leases SET status='RELEASED',released_at=clock_timestamp(),updated_at=now() WHERE id=$1`, [lease.id]);
      await client.query(`INSERT INTO ownline_number_releases(number_id,lease_id,released_at,relist_available_at)
        VALUES($1,$2,clock_timestamp(),clock_timestamp()+$3::int*interval '24 hours')
        ON CONFLICT DO NOTHING`, [numberId, lease.id, this.environment.values.OWNLINE_RESALE_COOLDOWN_DAYS]);
      await client.query(`UPDATE ownline_number_listings SET listed=false,updated_by=$2,updated_at=now() WHERE number_id=$1 AND listed`,
        [numberId, actorId]);

      await writeAudit(client, actorId, 'OWNLINE_LEASE_TERMINATE_REFUND', numberId, input.reason,
        { leaseId: lease.id, userId: lease.user_id, phoneNumber: lease.phone_number, status: lease.status, expiresAt: iso(lease.expires_at), balance: beforeBalance },
        { status: 'RELEASED', refundMode: input.refundMode, refundedPoints, balance: account.available_points });

      return {
        leaseId: lease.id,
        numberId,
        status: 'RELEASED' as const,
        refundMode: input.refundMode,
        refundedPoints,
        balance: account.available_points,
      };
    });
  }

  async swapNumber(actorId: string, numberId: string, rawInput: unknown) {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    numberId = uuidSchema.parse(numberId);
    const input = ownlineAdminSwapNumberInputSchema.parse(rawInput);
    if (input.targetNumberId === numberId) fail(400, 'VALIDATION_ERROR', 'Target number must be different from source number');
    return this.db.transaction(async client => {
      for (const id of [numberId, input.targetNumberId].sort()) {
        await lockOwnlineNumber(client, id);
      }
      await requireActiveAdmin(client, actorId);
      const { rows: [lease] } = await client.query<{
        id: string; user_id: string; number_id: string; shop_id: string; status: string;
        started_at: Date; expires_at: Date; hold_until: Date; phone_number: string;
      }>(`SELECT l.id,l.user_id,l.number_id,l.shop_id,l.status,l.started_at,l.expires_at,l.hold_until,n.phone_number
        FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
        WHERE l.number_id=$1 AND l.status IN ('ACTIVE','HELD') FOR UPDATE OF l`, [numberId]);
      if (!lease) fail(404, 'LEASE_NOT_FOUND', 'No active or held lease found on source number');

      const { rows: [target] } = await client.query<{
        id: string; phone_number: string; region_id: string; shop_id: string;
      }>(`SELECT n.id,n.phone_number,n.region_id,s.id AS shop_id
        FROM phone_numbers n
        JOIN upstream_accounts a ON a.id=n.upstream_account_id
        JOIN shops s ON s.connection_id=a.id AND s.id=$2 AND s.site_id='ownline' AND s.status='ACTIVE'
        WHERE n.id=$1
          AND n.resource_status IN ('ONLINE','LOCAL') AND NOT n.source_missing AND NOT n.manual_hold AND n.sale_enabled
          AND a.status='ACTIVE' AND a.auth_status='ACTIVE' AND NOT a.historical_only
          AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now())
          AND NOT EXISTS (SELECT 1 FROM ownline_leases l WHERE l.number_id=n.id AND l.status IN ('ACTIVE','HELD'))
          AND NOT EXISTS (SELECT 1 FROM ownline_lease_periods p WHERE p.number_id=n.id AND p.ends_at>clock_timestamp())
          AND NOT EXISTS (SELECT 1 FROM ownline_number_locks lk WHERE lk.number_id=n.id AND lk.expires_at>clock_timestamp())
          AND NOT EXISTS (SELECT 1 FROM ownline_number_releases r WHERE r.number_id=n.id AND r.relisted_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM ownline_otp_orders otp WHERE otp.number_id=n.id AND otp.status IN ('WAITING','SUCCESS'))
          AND NOT ${herosmsReservedSql('n.id')}
        FOR UPDATE OF n`, [input.targetNumberId, lease.shop_id]);
      if (!target) fail(409, 'TARGET_NUMBER_UNAVAILABLE', 'Replacement number is not healthy and available in the same shop');

      // End old lease and put old number in cooldown/unlisted.
      await client.query(`UPDATE ownline_leases SET status='RELEASED',released_at=clock_timestamp(),updated_at=now() WHERE id=$1`, [lease.id]);
      await client.query(`INSERT INTO ownline_number_releases(number_id,lease_id,released_at,relist_available_at)
        VALUES($1,$2,clock_timestamp(),clock_timestamp()+$3::int*interval '24 hours')
        ON CONFLICT DO NOTHING`, [numberId, lease.id, this.environment.values.OWNLINE_RESALE_COOLDOWN_DAYS]);
      await client.query(`UPDATE ownline_number_listings SET listed=false,updated_by=$2,updated_at=now() WHERE number_id=$1 AND listed`,
        [numberId, actorId]);

      const { rows: [clock] } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      const now = clock!.now;
      const remainingMs = Math.max(0, lease.expires_at.getTime() - now.getTime());
      const durationDays = Math.max(1, Math.min(365, Math.ceil(remainingMs / 86_400_000) || 1));
      const swapOrderId = randomUUID();
      const swapOrderNo = await reserveOrderNumber(client, 'ownline', now, 'OL');

      try {
        await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,
            unit_points,total_points,duration_days,idempotency_key,product_snapshot,source_channel,fulfillment_status,completed_at,
            product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,lease_id,target_number_id,
            number_snapshot,quote_version,amount_minor,currency,request_payload,receiving_mode,window_minutes)
          VALUES($1,$2,$3,$4,NULL,NULL,'Admin replacement swap',1,0,0,$5,$6,'{}'::jsonb,'DIRECT','COMPLETED',now(),
            'OWNLINE','ADMIN_SWAP','COMPENSATION','ownline',NULL,NULL,$7,$8,NULL,0,'USD',$9::jsonb,'HOSTED',NULL)`,
        [swapOrderId, swapOrderNo, lease.user_id, target.region_id, durationDays, `admin-swap:${lease.id}:${swapOrderId}`,
          target.id, target.phone_number,
          JSON.stringify({ kind: 'ADMIN_SWAP', actorId, fromLeaseId: lease.id, fromNumberId: numberId, reason: input.reason })]);
      } catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : '';
        if (code === '23514') {
          fail(503, 'MIGRATION_REQUIRED', 'Database migration 090 is required for $0 replacement swaps');
        }
        throw error;
      }

      const newLeaseId = randomUUID();
      const newStatus = lease.expires_at > now ? 'ACTIVE' : 'HELD';
      await client.query(`INSERT INTO ownline_leases(id,user_id,number_id,shop_id,initial_order_id,status,started_at,expires_at,hold_until)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [newLeaseId, lease.user_id, target.id, lease.shop_id, swapOrderId, newStatus, lease.started_at, lease.expires_at, lease.hold_until]);

      if (lease.expires_at > now) {
        try {
          await client.query(`INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,order_id,days,starts_at,ends_at)
            VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [newLeaseId, target.id, lease.user_id, swapOrderId, durationDays, now, lease.expires_at]);
        } catch (error) {
          const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : '';
          if (code === '23514') {
            fail(503, 'MIGRATION_REQUIRED', 'Database migration 090 is required for remaining-time replacement lease periods');
          }
          throw error;
        }
      }

      // Migrate LEASE-scoped forwarding targets to the replacement lease and disable old lease targets.
      const { rows: oldTargets } = await client.query<{
        id: string; channel: string; destination: string; webhook_secret_encrypted: Buffer | null;
        content_mode: string; status: string; verified_at: Date | null;
      }>(`SELECT id,channel,destination,webhook_secret_encrypted,content_mode,status,verified_at
        FROM ownline_forward_targets WHERE lease_id=$1 AND scope='LEASE' AND status IN ('ACTIVE','PAUSED') FOR UPDATE`, [lease.id]);
      let migratedForwardTargets = 0;
      for (const ft of oldTargets) {
        await client.query(`INSERT INTO ownline_forward_targets
          (user_id,shop_id,channel,destination,webhook_secret_encrypted,scope,lease_id,content_mode,status,verified_at)
          VALUES($1,$2,$3,$4,$5,'LEASE',$6,$7,$8,$9)`,
        [lease.user_id, lease.shop_id, ft.channel, ft.destination, ft.webhook_secret_encrypted,
          newLeaseId, ft.content_mode, ft.status, ft.verified_at]);
        await client.query(`UPDATE ownline_forward_targets SET status='DISABLED',updated_at=now() WHERE id=$1`, [ft.id]);
        migratedForwardTargets += 1;
      }

      await writeAudit(client, actorId, 'OWNLINE_LEASE_SWAP', numberId, input.reason,
        { oldLeaseId: lease.id, oldNumberId: numberId, oldNumber: lease.phone_number, userId: lease.user_id },
        { newLeaseId, newNumberId: target.id, newNumber: target.phone_number, swapOrderId, expiresAt: iso(lease.expires_at), holdUntil: iso(lease.hold_until), migratedForwardTargets });

      return {
        oldLeaseId: lease.id,
        newLeaseId,
        oldNumberId: numberId,
        newNumberId: target.id,
        newNumber: target.phone_number,
        expiresAt: iso(lease.expires_at)!,
        holdUntil: iso(lease.hold_until)!,
        migratedForwardTargets,
      };
    });
  }

  async rehomeNumber(actorId: string, numberId: string, rawInput: unknown): Promise<OwnlineAdminNumber> {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    numberId = uuidSchema.parse(numberId);
    const input = ownlineAdminRehomeNumberInputSchema.parse(rawInput);
    return this.db.transaction(async client => {
      await lockOwnlineNumber(client, numberId);
      await requireActiveAdmin(client, actorId);
      const { rows: [current] } = await client.query<{
        id: string; phone_number: string; upstream_account_id: string; provider: string;
      }>(`SELECT n.id,n.phone_number,n.upstream_account_id,a.provider
        FROM phone_numbers n JOIN upstream_accounts a ON a.id=n.upstream_account_id
        WHERE n.id=$1 AND a.storefront_id='ownline' FOR UPDATE OF n`, [numberId]);
      if (!current) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
      if (current.upstream_account_id === input.targetConnectionId) {
        fail(409, 'ALREADY_ON_CONNECTION', 'Number already belongs to the selected connection');
      }

      const { rows: [targetConn] } = await client.query<{ id: string; provider: string; shop_id: string | null }>(
        `SELECT a.id,a.provider,
          (SELECT s.id FROM shops s WHERE s.connection_id=a.id AND s.site_id='ownline' AND s.status='ACTIVE' LIMIT 1) AS shop_id
        FROM upstream_accounts a
        WHERE a.id=$1 AND a.storefront_id='ownline' AND a.owner_kind='AGENT'
          AND NOT a.historical_only AND a.status='ACTIVE' FOR SHARE OF a`, [input.targetConnectionId]);
      if (!targetConn) fail(404, 'PC_CONNECTION_NOT_FOUND', 'Target PinClode connection not found or inactive');
      if (targetConn.provider !== current.provider) {
        fail(409, 'PROVIDER_MISMATCH', 'Target connection must use the same provider');
      }

      const { rowCount: activeLease } = await client.query(
        `SELECT 1 FROM ownline_leases WHERE number_id=$1 AND status IN ('ACTIVE','HELD') LIMIT 1`, [numberId]);
      if (activeLease) fail(409, 'ACTIVE_LEASE_EXISTS', 'Terminate or swap the active lease before re-homing this number');
      const { rowCount: activeLock } = await client.query(
        `SELECT 1 FROM ownline_number_locks WHERE number_id=$1 AND expires_at>clock_timestamp() LIMIT 1`, [numberId]);
      if (activeLock) fail(409, 'NUMBER_LOCKED', 'Number currently has a checkout lock');
      const { rowCount: waitingOtp } = await client.query(
        `SELECT 1 FROM ownline_otp_orders WHERE number_id=$1 AND status='WAITING' LIMIT 1`, [numberId]);
      if (waitingOtp) fail(409, 'OTP_WAITING', 'Number currently has a waiting OTP order');
      const { rowCount: activeHero } = await client.query(
        `SELECT 1 FROM ownline_herosms_numbers WHERE number_id=$1 AND (enabled OR active_activation_id IS NOT NULL) LIMIT 1`, [numberId]);
      if (activeHero) fail(409, 'HEROSMS_ACTIVE', 'Disable the HeroSMS pool number and finish any active activation before re-homing');

      await client.query("SET LOCAL ownline.admin_number_rehome='on'");
      try {
        await client.query('DELETE FROM ownline_number_listings WHERE number_id=$1', [numberId]);
        await client.query(`UPDATE phone_numbers SET upstream_account_id=$2,source_missing=false WHERE id=$1`,
          [numberId, targetConn.id]);
        if (targetConn.shop_id) {
          await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
            VALUES($1,$2,false,$3)`, [numberId, targetConn.shop_id, actorId]);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (message.includes('immutable') || message.includes('cannot be deleted')) {
          fail(503, 'MIGRATION_REQUIRED', 'Database migration 090 is required to re-home numbers across accounts');
        }
        throw error;
      }

      // Resolve open drift/conflict issues for this number and queue a manual snapshot on target connection.
      await client.query(`UPDATE pc_connection_issues SET resolved_at=now()
        WHERE number_id=$1 AND resolved_at IS NULL AND kind IN ('SOURCE_MISSING','ACCOUNT_CONFLICT')`, [numberId]);
      const { rowCount: pendingTask } = await client.query(
        `SELECT 1 FROM provider_sync_tasks WHERE provider=$1 AND scope_kind='ACCOUNT'
          AND upstream_account_id=$2 AND external_project_id IS NULL AND status IN ('PENDING','RUNNING')`,
        [targetConn.provider, targetConn.id]);
      if (!pendingTask) {
        await client.query(`INSERT INTO provider_sync_tasks(provider,scope_kind,upstream_account_id,external_project_id,mode,status)
          VALUES($1,'ACCOUNT',$2,NULL,'MANUAL','PENDING')`, [targetConn.provider, targetConn.id]);
      }
      await client.query('UPDATE upstream_accounts SET next_poll_at=now() WHERE id=$1', [targetConn.id]);

      await writeAudit(client, actorId, 'OWNLINE_NUMBER_REHOME', numberId, input.reason,
        { phoneNumber: current.phone_number, connectionId: current.upstream_account_id },
        { connectionId: targetConn.id, targetShopId: targetConn.shop_id });

      const { rows: [number] } = await client.query<NumberViewRow>(`${ownlineNumberRows}
        SELECT ${adminNumberSelectCols} FROM ownline_admin_numbers WHERE id=$1`, [numberId]);
      if (!number) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
      return numberView(number);
    });
  }

  async audit(rawQuery: unknown): Promise<OwnlineAdminAuditPage> {
    this.requireOwnline();
    const query = ownlineAdminAuditQuerySchema.parse(rawQuery);
    const targetTypeExpr = `CASE
      WHEN a.action LIKE '%HEROSMS%' THEN 'HEROSMS'
      WHEN a.action LIKE '%OTP%' OR a.action LIKE '%SMS_VIEW%' THEN 'OTP'
      WHEN a.action LIKE '%RECHARGE%' THEN 'RECHARGE'
      WHEN a.action LIKE '%USER%' OR a.action LIKE '%POINTS%' OR a.action LIKE '%FEEDBACK%' THEN 'USER'
      WHEN a.action LIKE '%LEASE%' THEN 'LEASE'
      WHEN a.action LIKE '%NUMBER%' THEN 'NUMBER'
      WHEN a.action LIKE '%SHOP%' OR a.action LIKE '%PLAN%' OR a.action LIKE '%PRICING%' OR a.action LIKE '%HOLD_PLAN%' THEN 'SHOP'
      WHEN a.action LIKE 'PC_%' THEN 'PC_CONNECTION'
      WHEN a.action LIKE '%DELIVERY%' THEN 'DELIVERY'
      WHEN a.action LIKE '%CAMPAIGN%' OR a.action LIKE '%GIFT%' THEN 'CAMPAIGN'
      ELSE 'OTHER'
    END`;
    const values: unknown[] = [];
    const clauses: string[] = [];
    const add = (sql: string, value: unknown) => {
      values.push(value);
      clauses.push(sql.replaceAll('?', `$${values.length}`));
    };
    if (query.action) add('a.action=?', query.action);
    if (query.actorId) add('a.actor_id=?::uuid', query.actorId);
    if (query.targetType) add(`(${targetTypeExpr})=?`, query.targetType.toUpperCase());
    if (query.search) {
      const term = `%${query.search.replace(/[\\%_]/g, '\\$&')}%`;
      add(`(a.action ILIKE ? OR a.target_id ILIKE ? OR a.reason ILIKE ? OR u.email ILIKE ? OR u.display_name ILIKE ?)`, term);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const offset = (query.page - 1) * query.pageSize;

    const [countRes, rowsRes, actionsRes] = await Promise.all([
      this.db.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM admin_audit a JOIN users u ON u.id=a.actor_id ${whereSql}`, values),
      this.db.query<{
        id: string; actor_id: string; actor_name: string; actor_email: string; action: string;
        target_id: string; target_type: string; reason: string; before_data: unknown; after_data: unknown; created_at: Date;
      }>(`SELECT a.id,a.actor_id,COALESCE(NULLIF(u.display_name,''),u.email) AS actor_name,u.email AS actor_email,
          a.action,a.target_id,(${targetTypeExpr}) AS target_type,a.reason,a.before_data,a.after_data,a.created_at
        FROM admin_audit a JOIN users u ON u.id=a.actor_id
        ${whereSql}
        ORDER BY a.created_at DESC,a.id DESC
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, query.pageSize, offset]),
      this.db.query<{ action: string }>('SELECT DISTINCT action FROM admin_audit ORDER BY action LIMIT 100'),
    ]);
    const totalItems = countRes.rows[0]?.total ?? 0;
    return {
      items: rowsRes.rows.map(row => ({
        id: row.id,
        actorId: row.actor_id,
        actorName: row.actor_name,
        actorEmail: row.actor_email,
        action: row.action,
        targetId: row.target_id,
        targetType: row.target_type,
        reason: row.reason,
        beforeData: row.before_data ?? null,
        afterData: row.after_data ?? null,
        createdAt: row.created_at.toISOString(),
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
      actions: actionsRes.rows.map(r => r.action),
    };
  }

  private orderSelect() {
    return `SELECT o.id,o.order_number,o.operation_kind AS kind,o.fulfillment_status,
      COALESCE(n.phone_number,o.number_snapshot) AS number,COALESCE(period.lease_id,pack.lease_id,hp.lease_id,ot.lease_id,l_init.id) AS lease_id,
      CASE WHEN o.operation_kind IN ('RENT','RENEW','HOLD_EXTEND') THEN o.duration_days END AS plan_days,
      pack.size AS pack_size,o.total_points AS points,o.created_at,COALESCE(period.ends_at,hp.hold_until) AS expires_at,
      COALESCE(NULLIF(u.display_name,''),u.email) AS buyer,
      ${ORDER_SHOP_ID_EXPR} AS shop_id,
      CASE WHEN s.kind='OFFICIAL' OR ${ORDER_SHOP_ID_EXPR} IS NULL THEN '官方店铺'
        ELSE COALESCE(NULLIF(sp.name,''),sa.name,'代理店铺') END AS shop_name,
      CASE WHEN s.kind='AGENT' THEN 'AGENT' ELSE 'OFFICIAL' END AS shop_kind,
      to_char(o.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
      FROM orders o JOIN users u ON u.id=o.user_id
      LEFT JOIN phone_numbers n ON n.id=o.target_number_id
      LEFT JOIN ownline_order_plans op ON op.order_id=o.id
      LEFT JOIN ownline_order_hold_plans hp ON hp.order_id=o.id
      LEFT JOIN ownline_order_terms ot ON ot.order_id=o.id
      LEFT JOIN ownline_lease_periods period ON period.order_id=o.id
      LEFT JOIN ownline_sms_packs pack ON pack.order_id=o.id
      LEFT JOIN ownline_leases l_init ON l_init.initial_order_id=o.id
      LEFT JOIN ownline_leases l_period ON l_period.id=period.lease_id
      LEFT JOIN ownline_leases l_pack ON l_pack.id=pack.lease_id
      LEFT JOIN shops s ON s.id=${ORDER_SHOP_ID_EXPR} AND s.site_id='ownline'
      LEFT JOIN ownline_shop_profiles sp ON sp.shop_id=s.id
      LEFT JOIN agents sa ON sa.id=s.agent_id`;
  }

  async orders(rawQuery: unknown) {
    this.requireOwnline();
    const query = ownlineAdminOrdersQuerySchema.parse(rawQuery);
    const shopScope = await this.validateShopScope(query.shopId, true);
    const search = safeSearch(query.search);
    const scope = `ownline-admin-orders:${query.kind ?? ''}:${shopScope.value}:${search ?? ''}`;
    const cursor = cursorPosition(query.cursor, scope, uuidSchema);
    const { rows } = await this.db.query<OrderRow>(`${this.orderSelect()}
      WHERE o.product_type='OWNLINE' AND o.sales_storefront_id='ownline' AND o.operation_kind IN ('RENT','RENEW','SMS_PACK','HOLD_EXTEND')
        AND ($1::text IS NULL OR strpos(lower(o.order_number),lower($1))>0
          OR strpos(lower(COALESCE(n.phone_number,o.number_snapshot)),lower($1))>0
          OR strpos(lower(u.display_name),lower($1))>0 OR strpos(lower(u.email),lower($1))>0
          OR strpos(o.id::text,lower($1))>0)
        AND ($2::text IS NULL OR o.operation_kind=$2)
        AND ($3::text = 'ALL'
          OR ($3::text = 'OFFICIAL' AND (s.kind = 'OFFICIAL' OR ${ORDER_SHOP_ID_EXPR} IS NULL))
          OR ($3::text = 'AGENTS' AND ${ORDER_SHOP_ID_EXPR} IS NOT NULL AND COALESCE(s.kind, 'AGENT') <> 'OFFICIAL')
          OR ($3::text = 'SHOP' AND ${ORDER_SHOP_ID_EXPR} = $4::uuid))
        AND ($5::timestamptz IS NULL OR o.created_at<$5 OR (o.created_at=$5 AND o.id>$6::uuid))
      ORDER BY o.created_at DESC,o.id ASC LIMIT $7`,
    [search, query.kind ?? null, shopScope.mode, shopScope.uuid, cursor?.time ?? null, cursor?.id ?? null, query.limit + 1]);
    return pageOf(rows, query.limit, scope, mapOrder);
  }

  async deliveries(rawQuery: unknown) {
    this.requireOwnline();
    const query = ownlineAdminDeliveriesQuerySchema.parse(rawQuery);
    const search = safeSearch(query.search);
    const searchDigits = search ? (search.replace(/\D/g, '') || null) : null;
    const scope = `ownline-admin-deliveries:${query.outcome ?? ''}:${search ?? ''}`;
    const cursor = cursorPosition(query.cursor, scope, deliveryIdSchema, true);
    const limitPlusOne = query.limit + 1;
    const cursorClause = (tsExpr: string, providerExpr: string, idExpr: string, pTime: string, pId: string, pTie: string) =>
      `(${pTime}::timestamptz IS NULL OR ${tsExpr}<${pTime} OR (${tsExpr}=${pTime} AND (${providerExpr}>${pTie} OR (${providerExpr}=${pTie} AND ${idExpr}>${pId}))))`;
    const searchClause = (idExpr: string, phoneExpr: string, pSearch: string, pDigits: string) =>
      `(${pSearch}::text IS NULL OR strpos(lower(${idExpr}),lower(${pSearch}))>0 OR strpos(${phoneExpr},${pSearch})>0 OR (${pDigits}::text IS NOT NULL AND length(${pDigits})>=2 AND strpos(regexp_replace(${phoneExpr},'[^0-9]','','g'),${pDigits})>0))`;

    let rows: DeliveryRow[];
    if (query.outcome === 'DELIVERED' || query.outcome === 'NO_LEASE') {
      const res = await this.db.query<DeliveryRow>(`WITH top_facts AS (
          SELECT fact.provider,fact.external_message_id,fact.number_id,fact.outcome,fact.lease_id,fact.occurred_at,
            number.phone_number AS number
          FROM ownline_message_deliveries fact
          JOIN phone_numbers number ON number.id=fact.number_id
          WHERE fact.outcome=$1
            AND ${searchClause('fact.external_message_id', 'number.phone_number', '$2', '$3')}
            AND ${cursorClause('fact.occurred_at', 'fact.provider', 'fact.external_message_id', '$4', '$5', '$6')}
          ORDER BY fact.occurred_at DESC,fact.provider ASC,fact.external_message_id ASC
          LIMIT $7
        )
        SELECT f.provider,f.external_message_id,f.number,f.outcome,
          buyer.display_name AS buyer,f.occurred_at,
          COALESCE(attempt.attempts,0)::int AS attempts,
          attempt.last_error,
          COALESCE(attempt.status='FAILED' AND f.outcome='DELIVERED' AND attempt.last_error='${forwardEnqueueFailed}'
            AND receipt.processing_status='CONNECTION_IMPORTED' AND NOT (receipt.normalized_payload ? 'contentPurgedAt')
            AND jsonb_typeof(receipt.normalized_payload->'sender')='string'
            AND jsonb_typeof(receipt.normalized_payload->'content')='string'
            AND jsonb_typeof(receipt.normalized_payload->'occurredAt')='string',false) AS retryable,
          f.external_message_id AS id,
          to_char(f.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
          f.provider AS cursor_tie
        FROM top_facts f
        LEFT JOIN ownline_delivery_attempts attempt ON attempt.provider=f.provider AND attempt.external_message_id=f.external_message_id
        LEFT JOIN provider_message_receipts receipt ON receipt.provider=f.provider AND receipt.external_message_id=f.external_message_id
        LEFT JOIN ownline_leases fact_lease ON fact_lease.id=f.lease_id
        LEFT JOIN users buyer ON buyer.id=fact_lease.user_id
        ORDER BY f.occurred_at DESC,f.provider ASC,f.external_message_id ASC`,
      [query.outcome, search, searchDigits, cursor?.time ?? null, cursor?.id ?? null, cursor?.tie ?? null, limitPlusOne]);
      rows = res.rows;
    } else if (query.outcome === 'RETRYING' || query.outcome === 'FAILED') {
      const res = await this.db.query<DeliveryRow>(`WITH attempt_rows AS (
          SELECT a.provider,a.external_message_id,number.phone_number AS number,
            CASE WHEN a.status='RETRYING' THEN 'RETRYING' ELSE 'FAILED' END AS outcome,
            COALESCE(message.received_at,receipt.received_at) AS occurred_at,
            COALESCE(a.attempts,0)::int AS attempts,
            a.last_error,
            COALESCE(a.status='FAILED'
              AND receipt.processing_status='CONNECTION_IMPORTED' AND NOT (receipt.normalized_payload ? 'contentPurgedAt')
              AND jsonb_typeof(receipt.normalized_payload->'sender')='string'
              AND jsonb_typeof(receipt.normalized_payload->'content')='string'
              AND jsonb_typeof(receipt.normalized_payload->'occurredAt')='string',false) AS retryable
          FROM ownline_delivery_attempts a
          JOIN phone_numbers number ON number.id=a.number_id
          LEFT JOIN ownline_messages message ON message.provider=a.provider AND message.external_message_id=a.external_message_id
          LEFT JOIN provider_message_receipts receipt ON receipt.provider=a.provider AND receipt.external_message_id=a.external_message_id
          WHERE a.status=$1
            AND NOT EXISTS (SELECT 1 FROM ownline_message_deliveries f WHERE f.provider=a.provider AND f.external_message_id=a.external_message_id)
            AND COALESCE(message.received_at,receipt.received_at) IS NOT NULL
            AND ${searchClause('a.external_message_id', 'number.phone_number', '$2', '$3')}
            AND ${cursorClause('COALESCE(message.received_at,receipt.received_at)', 'a.provider', 'a.external_message_id', '$4', '$5', '$6')}
          ORDER BY COALESCE(message.received_at,receipt.received_at) DESC,a.provider ASC,a.external_message_id ASC
          LIMIT $7
        )
        SELECT provider,external_message_id,number,outcome,
          NULL::text AS buyer,occurred_at,attempts,last_error,retryable,
          external_message_id AS id,
          to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
          provider AS cursor_tie
        FROM attempt_rows
        ORDER BY occurred_at DESC,provider ASC,external_message_id ASC`,
      [query.outcome, search, searchDigits, cursor?.time ?? null, cursor?.id ?? null, cursor?.tie ?? null, limitPlusOne]);
      rows = res.rows;
    } else {
      const res = await this.db.query<DeliveryRow>(`WITH fact_top AS (
          SELECT fact.provider,fact.external_message_id,number.phone_number AS number,
            fact.outcome,fact.lease_id,fact.occurred_at,true AS has_fact
          FROM ownline_message_deliveries fact
          JOIN phone_numbers number ON number.id=fact.number_id
          WHERE ${searchClause('fact.external_message_id', 'number.phone_number', '$1', '$2')}
            AND ${cursorClause('fact.occurred_at', 'fact.provider', 'fact.external_message_id', '$3', '$4', '$5')}
          ORDER BY fact.occurred_at DESC,fact.provider ASC,fact.external_message_id ASC
          LIMIT $6
        ), attempt_top AS (
          SELECT a.provider,a.external_message_id,number.phone_number AS number,
            CASE WHEN a.status='RETRYING' THEN 'RETRYING' ELSE 'FAILED' END AS outcome,
            NULL::uuid AS lease_id,
            COALESCE(message.received_at,receipt.received_at) AS occurred_at,
            false AS has_fact
          FROM ownline_delivery_attempts a
          JOIN phone_numbers number ON number.id=a.number_id
          LEFT JOIN ownline_messages message ON message.provider=a.provider AND message.external_message_id=a.external_message_id
          LEFT JOIN provider_message_receipts receipt ON receipt.provider=a.provider AND receipt.external_message_id=a.external_message_id
          WHERE a.status IN ('RETRYING','FAILED')
            AND NOT EXISTS (SELECT 1 FROM ownline_message_deliveries f WHERE f.provider=a.provider AND f.external_message_id=a.external_message_id)
            AND COALESCE(message.received_at,receipt.received_at) IS NOT NULL
            AND ${searchClause('a.external_message_id', 'number.phone_number', '$1', '$2')}
            AND ${cursorClause('COALESCE(message.received_at,receipt.received_at)', 'a.provider', 'a.external_message_id', '$3', '$4', '$5')}
          ORDER BY COALESCE(message.received_at,receipt.received_at) DESC,a.provider ASC,a.external_message_id ASC
          LIMIT $6
        ), merged AS (
          SELECT * FROM (
            SELECT * FROM fact_top
            UNION ALL
            SELECT * FROM attempt_top
          ) combined
          ORDER BY combined.occurred_at DESC,combined.provider ASC,combined.external_message_id ASC
          LIMIT $6
        )
        SELECT m.provider,m.external_message_id,m.number,m.outcome,
          buyer.display_name AS buyer,m.occurred_at,
          COALESCE(attempt.attempts,0)::int AS attempts,
          attempt.last_error,
          COALESCE(attempt.status='FAILED' AND (NOT m.has_fact OR (m.outcome='DELIVERED' AND attempt.last_error='${forwardEnqueueFailed}'))
            AND receipt.processing_status='CONNECTION_IMPORTED' AND NOT (receipt.normalized_payload ? 'contentPurgedAt')
            AND jsonb_typeof(receipt.normalized_payload->'sender')='string'
            AND jsonb_typeof(receipt.normalized_payload->'content')='string'
            AND jsonb_typeof(receipt.normalized_payload->'occurredAt')='string',false) AS retryable,
          m.external_message_id AS id,
          to_char(m.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
          m.provider AS cursor_tie
        FROM merged m
        LEFT JOIN ownline_delivery_attempts attempt ON attempt.provider=m.provider AND attempt.external_message_id=m.external_message_id
        LEFT JOIN provider_message_receipts receipt ON receipt.provider=m.provider AND receipt.external_message_id=m.external_message_id
        LEFT JOIN ownline_leases fact_lease ON fact_lease.id=m.lease_id
        LEFT JOIN users buyer ON buyer.id=fact_lease.user_id
        ORDER BY m.occurred_at DESC,m.provider ASC,m.external_message_id ASC`,
      [search, searchDigits, cursor?.time ?? null, cursor?.id ?? null, cursor?.tie ?? null, limitPlusOne]);
      rows = res.rows;
    }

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
