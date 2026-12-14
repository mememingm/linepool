import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  ownlineAdminAuditQuerySchema, ownlineAdminDeliveriesQuerySchema, ownlineAdminNumberHoldInputSchema,
  ownlineAdminNumberSchema, ownlineAdminNumbersQuerySchema, ownlineAdminOrdersQuerySchema,
  ownlineAdminOverviewQuerySchema, ownlineAdminOverviewSchema, ownlineAdminOverviewSeriesSchema,
  ownlineAdminRehomeNumberInputSchema, ownlineAdminSwapNumberInputSchema, ownlineAdminTerminateRefundInputSchema,
  ownlineAdminUserStatusInputSchema, ownlineAdminUsersQuerySchema, ownlinePointsGrantInputSchema, ownlineReasonInputSchema,
  type DuplexCapabilityCode, type OwnlineAdminB2bFinance, type OwnlineAdminNumber,
  type OwnlineAdminOverview, type OwnlineAdminOverviewSegment, type OwnlineAdminOverviewSeries,
  type OwnlineAdminRehomeNumberResult, type OwnlineAdminShopFilter, type OwnlineAdminShopKind,
  type OwnlineAdminSwapNumberResult, type OwnlineAdminTerminateRefundResult, type OwnlineAdminUserStatusResult,
  type OwnlineNumberStatus, type OwnlineUpstreamHealth,
} from '@westripa/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { isLeaseFamily, LEASE_FAMILY_DEFAULTS } from '../lease-family.js';
import { reserveOrderNumber } from '../order-numbers.js';
import { adjustPoints, compensatePoints, lockPointAccount, refundOrderPoints } from '../points-wallet.js';
import { DuplexVoiceService } from '../duplex/voice.js';
import { suspendBossTeam, type SuspendBossTeamResult } from '../duplex/team.js';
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
type NumberViewRow = {
  id: string; phone_number: string; area: string | null; status: OwnlineNumberStatus; shop: string | null;
  shop_id: string | null; shop_kind: OwnlineAdminShopKind | null; shop_status: string | null;
  connection_id: string; listed: boolean;
  owner_public_no: string | number | null; owner_display_name: string | null;
  lease_id: string | null; lease_source: 'PURCHASE' | 'TEAM_ASSIGN' | null;
  lease_expires_at: Date | null; released_at: Date | null; relist_available_at: Date | null;
  source_missing: boolean; resource_status: string; manual_hold: boolean; hold_reason: string | null;
  resource_expires_at: Date | null; upstream_health: OwnlineUpstreamHealth;
  open_issue_count: number; has_conflict: boolean;
  capability_tier: DuplexCapabilityCode | null; sip_revoked_at: Date | null; sip_revoke_pending: boolean;
};
type NumberPageRow = PageRow & NumberViewRow;
type OrderRow = PageRow & {
  id: string; order_number: string; kind: 'RENT' | 'RENEW' | 'SMS_PACK' | 'HOLD_EXTEND' | 'ADMIN_SWAP'; fulfillment_status: string;
  number: string; lease_id: string | null; plan_days: number | null; pack_size: number | null;
  points: number; created_at: Date; expires_at: Date | null; buyer: string;
  shop_id: string | null; shop_name: string | null; shop_kind: OwnlineAdminShopKind | null;
};
type DeliveryRow = PageRow & {
  provider: string; external_message_id: string; number: string; outcome: 'DELIVERED' | 'NO_LEASE' | 'RETRYING' | 'FAILED';
  buyer: string | null; occurred_at: Date; attempts: number; last_error: string | null;
  retryable: boolean;
};
type AuditRow = PageRow & {
  actor_id: string; actor_name: string | null; actor_email: string | null;
  action: string; target_id: string; target_type: string; reason: string;
  before_data: unknown; after_data: unknown; created_at: Date;
};
type OverviewDailyRow = {
  day: string;
  orders: number; rentals: number; renewals: number; otp: number; hold_extends: number; packs: number;
  cash_spent: string | number; cash_spent_orders: number; bonus_spent: string | number;
  entitlement_spent: string | number; entitlement_orders: number;
  recharge_count: number; cash_recharged: string | number; usdt_points: string | number;
  stripe_points: string | number; stripe_fee_minor: string | number;
  bonus_granted: string | number;
  order_refunded_count: number; order_refunded_points: string | number;
  dispute_count: number; dispute_points: string | number;
};
type GrantResult = { balance: number; points: number };

function toInt(value: string | number | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function buildOwnlineNumberRows(isDuplex: boolean) {
  const duplexCols = isDuplex
    ? `, CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN lease.lease_source END AS lease_source,
       CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN lease.capability_tier END AS capability_tier,
       CASE WHEN lease.id IS NOT NULL THEN lease.sip_revoked_at END AS sip_revoked_at,
       EXISTS(SELECT 1 FROM ownline_leases sl WHERE sl.number_id=n.id AND (
         (sl.status='RELEASED' AND (sl.sip_revoked_at IS NULL OR sl.sip_revoked_at<LEAST(sl.expires_at,COALESCE(sl.released_at,sl.expires_at))))
         OR (sl.status='HELD' AND sl.expires_at<=now() AND (sl.sip_revoked_at IS NULL OR sl.sip_revoked_at<sl.expires_at))
       )) AS sip_revoke_pending`
    : `, CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN 'PURCHASE'::text END AS lease_source,
       NULL::text AS capability_tier, NULL::timestamptz AS sip_revoked_at, false AS sip_revoke_pending`;
  return `WITH ownline_admin_numbers AS (
  SELECT n.id,n.phone_number,substring(n.phone_number FROM 3 FOR 3) AS area,
    n.upstream_account_id AS connection_id,
    n.source_missing,n.resource_status,n.manual_hold,n.hold_reason,n.resource_expires_at,
    COALESCE(listing.listed,false) AS listed,
    COALESCE((SELECT count(*)::int FROM pc_connection_issues ci WHERE ci.number_id=n.id AND ci.resolved_at IS NULL),0) AS open_issue_count,
    EXISTS(SELECT 1 FROM pc_connection_issues ci WHERE ci.number_id=n.id AND ci.kind='ACCOUNT_CONFLICT' AND ci.resolved_at IS NULL) AS has_conflict,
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
    shop.id AS shop_id,
    shop.kind AS shop_kind,
    shop.status AS shop_status,
    CASE WHEN shop.id IS NULL THEN NULL
      WHEN shop.kind='OFFICIAL' AND shop.status='ACTIVE' THEN '官方店铺'
      WHEN shop.kind='OFFICIAL' THEN COALESCE(NULLIF(agent.name,''),'旧官方店')
      ELSE COALESCE(NULLIF(profile.name,''),agent.name) END AS shop,
    CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN lease.id END AS lease_id,
    CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN owner.public_no END AS owner_public_no,
    CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN owner.display_name END AS owner_display_name,
    CASE WHEN lease.id IS NOT NULL AND (lease.expires_at>now() OR lease.hold_until>now()) THEN lease.expires_at END AS lease_expires_at,
    release.released_at,release.relist_available_at,n.created_at,
    to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time${duplexCols}
  FROM phone_numbers n
  JOIN upstream_accounts account ON account.id=n.upstream_account_id AND account.storefront_id=$1 AND account.owner_kind='AGENT'
  LEFT JOIN LATERAL (
    SELECT s.id,s.kind,s.status,s.agent_id
    FROM shops s
    WHERE s.connection_id=account.id AND s.site_id=$1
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
}

const adminNumberSelectCols = `id,phone_number,area,status,shop,shop_id,shop_kind,shop_status,connection_id,listed,
  owner_public_no,owner_display_name,lease_id,lease_source,lease_expires_at,released_at,relist_available_at,
  source_missing,resource_status,manual_hold,hold_reason,resource_expires_at,upstream_health,
  open_issue_count,has_conflict,capability_tier,sip_revoked_at,sip_revoke_pending,cursor_time`;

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
    shopId: row.shop_id, shopKind: row.shop_kind, shopStatus: row.shop_status,
    connectionId: row.connection_id, listed: row.listed,
    owner: row.owner_public_no === null || row.owner_display_name === null ? null
      : { publicNo: publicNo(row.owner_public_no), displayName: row.owner_display_name },
    leaseId: row.lease_id,
    leaseSource: row.lease_source,
    leaseExpiresAt: iso(row.lease_expires_at), releasedAt: iso(row.released_at), relistAvailableAt: iso(row.relist_available_at),
    sourceMissing: row.source_missing,
    resourceStatus: row.resource_status,
    manualHold: row.manual_hold,
    holdReason: row.hold_reason,
    pcExpiresAt: iso(row.resource_expires_at),
    upstreamHealth: row.upstream_health,
    openIssueCount: row.open_issue_count,
    capabilityTier: row.capability_tier,
    sipRevokedAt: iso(row.sip_revoked_at),
    sipRevokePending: row.sip_revoke_pending,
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
  constructor(
    private readonly db: Database, private readonly environment: Environment,
    @Optional() private readonly duplexVoice?: DuplexVoiceService,
  ) {}

  private requireOwnline() {
    if (!isLeaseFamily(this.environment.siteId)) fail(404, 'NOT_FOUND', 'Not found');
  }

  private get isDuplex() { return this.environment.siteId === 'duplex'; }
  private get numberRowsSql() { return buildOwnlineNumberRows(this.isDuplex); }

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
    if (!tz) return this.environment.values.OWNLINE_TIME_ZONE || 'Asia/Shanghai';
    const { rowCount } = await this.db.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [tz]);
    if (!rowCount) fail(400, 'VALIDATION_ERROR', 'Unknown time zone');
    return tz;
  }

  private async computeSeries(
    client: Pick<PoolClient, 'query'>,
    tz: string,
    days: number,
    shopScope: ShopScope,
    segment: OwnlineAdminOverviewSegment = 'ALL',
  ): Promise<OwnlineAdminOverviewSeries> {
    const siteId = this.environment.siteId;
    const effectiveSegment: OwnlineAdminOverviewSegment = this.isDuplex ? segment : 'ALL';
    const hasEntitlementOrders = this.isDuplex
      ? Boolean((await client.query<{ exists: boolean }>(
        `SELECT to_regclass('public.duplex_number_entitlement_orders') IS NOT NULL AS exists`,
      )).rows[0]?.exists)
      : false;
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
    const userSeg = `(b.segment = 'ALL' OR (b.segment = 'RETAIL' AND u.auth_kind = 'LOCAL') OR (b.segment = 'B2B' AND u.auth_kind = 'PINCLODE'))`;
    const entitlementCte = hasEntitlementOrders
      ? `entitlement_daily AS (
        SELECT (eo.created_at AT TIME ZONE b.tz)::date AS day,
          COALESCE(sum(eo.total_points), 0)::bigint AS entitlement_spent,
          count(*) FILTER (WHERE eo.total_points > 0)::int AS entitlement_orders
        FROM duplex_number_entitlement_orders eo
        JOIN users u ON u.id = eo.user_id
        CROSS JOIN bounds b
        WHERE u.auth_kind = 'PINCLODE'
          AND b.segment IN ('ALL', 'B2B')
          AND eo.created_at >= b.start_ts AND eo.created_at < b.end_ts
        GROUP BY 1
      ),`
      : `entitlement_daily AS (
        SELECT NULL::date AS day, 0::bigint AS entitlement_spent, 0::int AS entitlement_orders WHERE false
      ),`;
    const baseCte = `WITH params AS (
        SELECT $1::text AS tz, $2::int AS days, $3::text AS site_id,
          $4::text AS shop_mode, $5::uuid AS shop_uuid, $6::text AS segment,
          ((now() AT TIME ZONE $1)::date - ($2::int - 1)) AS start_day,
          (now() AT TIME ZONE $1)::date AS end_day
      ),
      bounds AS (
        SELECT tz, days, site_id, shop_mode, shop_uuid, segment, start_day, end_day,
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
        WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = b.site_id
          AND o.fulfillment_status = 'COMPLETED'
          AND ${userWalletFilter}
          AND ${userSeg}
          AND o.created_at >= b.start_ts AND o.created_at < b.end_ts
        GROUP BY 1
      ),
      ${entitlementCte}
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
        WHERE r.sales_storefront_id = b.site_id AND r.status = 'SUCCEEDED'
          AND ${rechargeWalletFilter}
          AND ${userSeg}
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
          AND ${userSeg}
          AND g.created_at >= b.start_ts AND g.created_at < b.end_ts
        UNION ALL
        SELECT (r.redeemed_at AT TIME ZONE b.tz)::date AS day, r.points::bigint AS points
        FROM ownline_gift_redemptions r
        JOIN users u ON u.id = r.user_id
        CROSS JOIN bounds b
        WHERE ${userWalletFilter}
          AND ${userSeg}
          AND r.redeemed_at >= b.start_ts AND r.redeemed_at < b.end_ts
        UNION ALL
        SELECT (COALESCE(rw.granted_at, rw.created_at) AT TIME ZONE b.tz)::date AS day, rw.points::bigint AS points
        FROM ownline_referral_rewards rw
        JOIN users u ON u.id = rw.inviter_id
        CROSS JOIN bounds b
        WHERE rw.status = 'GRANTED'
          AND ${userWalletFilter}
          AND ${userSeg}
          AND COALESCE(rw.granted_at, rw.created_at) >= b.start_ts
          AND COALESCE(rw.granted_at, rw.created_at) < b.end_ts
        UNION ALL
        SELECT (l.created_at AT TIME ZONE b.tz)::date AS day, l.delta::bigint AS points
        FROM point_ledger l
        JOIN users u ON u.id = l.user_id AND u.auth_kind = 'LOCAL'
        CROSS JOIN bounds b
        WHERE l.type = 'COMPENSATION' AND l.delta > 0
          AND ${userWalletFilter}
          AND ${userSeg}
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
        WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = b.site_id
          AND ${userWalletFilter}
          AND ${userSeg}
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
          AND o.product_type = 'OWNLINE' AND o.sales_storefront_id = b.site_id
          AND ${userWalletFilter}
          AND ${userSeg}
          AND f.released_at IS NULL
          AND pl.created_at >= b.start_ts AND pl.created_at < b.end_ts
        UNION ALL
        SELECT (pl.created_at AT TIME ZONE b.tz)::date AS day, pl.delta::bigint AS points
        FROM point_ledger pl
        JOIN ownline_leases l ON pl.business_id IN ('admin_terminate_refund:' || l.id::text, 'admin-terminate-refund:' || l.id::text)
        JOIN users u ON u.id = l.user_id
        JOIN shops s ON s.id = l.shop_id
        CROSS JOIN bounds b
        WHERE pl.type = 'COMPENSATION' AND pl.delta > 0
          AND (pl.business_id LIKE 'admin_terminate_refund:%' OR pl.business_id LIKE 'admin-terminate-refund:%')
          AND s.site_id = b.site_id
          AND ${userWalletFilter}
          AND ${userSeg}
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
        CROSS JOIN bounds b
        JOIN recharge_orders r ON r.id = e.recharge_order_id AND r.sales_storefront_id = b.site_id
        JOIN users u ON u.id = r.user_id
        WHERE ${userSeg}
          AND ${rechargeWalletFilter}
          AND (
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

    const seriesParams = [tz, days, siteId, shopScope.mode, shopScope.uuid, effectiveSegment];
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
        COALESCE(ed.entitlement_spent, 0)::bigint AS entitlement_spent,
        COALESCE(ed.entitlement_orders, 0)::int AS entitlement_orders,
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
      LEFT JOIN entitlement_daily ed ON ed.day = s.day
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

    let b2bFinance: OwnlineAdminB2bFinance | undefined;
    if (this.isDuplex) {
      const { rows: [b2bRow] } = await client.query<{
        recharged: string | number;
        entitlement_spent: string | number;
        entitlement_orders: number;
        disputed: string | number;
        wallet_balance: string | number;
      }>(`WITH bounds AS (
          SELECT
            (((now() AT TIME ZONE $1)::date - ($2::int - 1))::timestamp AT TIME ZONE $1) AS start_ts,
            (((now() AT TIME ZONE $1)::date + 1)::timestamp AT TIME ZONE $1) AS end_ts
        )
        SELECT
          COALESCE((SELECT sum(r.points)
            FROM recharge_orders r JOIN users u ON u.id = r.user_id CROSS JOIN bounds b
            WHERE r.sales_storefront_id = $3 AND r.status = 'SUCCEEDED' AND u.auth_kind = 'PINCLODE'
              AND COALESCE(r.credited_at, r.paid_at, r.created_at) >= b.start_ts
              AND COALESCE(r.credited_at, r.paid_at, r.created_at) < b.end_ts), 0)::bigint AS recharged,
          ${hasEntitlementOrders ? `COALESCE((SELECT sum(eo.total_points)
            FROM duplex_number_entitlement_orders eo JOIN users u ON u.id = eo.user_id CROSS JOIN bounds b
            WHERE u.auth_kind = 'PINCLODE' AND eo.created_at >= b.start_ts AND eo.created_at < b.end_ts), 0)::bigint` : '0::bigint'} AS entitlement_spent,
          ${hasEntitlementOrders ? `COALESCE((SELECT count(*) FILTER (WHERE eo.total_points > 0)
            FROM duplex_number_entitlement_orders eo JOIN users u ON u.id = eo.user_id CROSS JOIN bounds b
            WHERE u.auth_kind = 'PINCLODE' AND eo.created_at >= b.start_ts AND eo.created_at < b.end_ts), 0)::int` : '0::int'} AS entitlement_orders,
          COALESCE((SELECT sum(COALESCE(r.amount_minor,
              CASE WHEN (e.details->>'amountMinor') ~ '^[0-9]+$' THEN (e.details->>'amountMinor')::bigint ELSE 0 END))
            FROM point_exceptions e
            CROSS JOIN bounds b
            JOIN recharge_orders r ON r.id = e.recharge_order_id AND r.sales_storefront_id = $3
            JOIN users u ON u.id = r.user_id
            WHERE u.auth_kind = 'PINCLODE'
              AND (e.kind IN ('PAYMENT_CHARGEBACK', 'PAYMENT_REFUNDED')
                OR (e.kind = 'PAYMENT_STATE_AFTER_SUCCESS'
                  AND lower(COALESCE(e.details->>'state', '')) IN ('chargeback', 'refunded')))
              AND e.created_at >= b.start_ts AND e.created_at < b.end_ts), 0)::bigint AS disputed,
          COALESCE((SELECT sum(pa.available_points)
            FROM point_accounts pa JOIN users u ON u.id = pa.user_id
            WHERE u.auth_kind = 'PINCLODE'), 0)::bigint AS wallet_balance`,
      [tz, days, siteId]);
      b2bFinance = {
        recharged: toInt(b2bRow?.recharged),
        entitlementSpent: toInt(b2bRow?.entitlement_spent),
        entitlementOrders: toInt(b2bRow?.entitlement_orders),
        disputed: toInt(b2bRow?.disputed),
        walletBalance: toInt(b2bRow?.wallet_balance),
      };
    }

    const finance = {
      cashRecharged: { totalPoints: 0, usdtPoints: 0, stripePoints: 0, stripeFeeMinor: 0, count: 0 },
      cashSpent: { points: 0, orders: 0 },
      entitlementSpent: 0,
      entitlementOrders: 0,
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
      const entitlementSpent = toInt(row.entitlement_spent);
      const entitlementOrders = toInt(row.entitlement_orders);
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
      finance.entitlementSpent += entitlementSpent;
      finance.entitlementOrders += entitlementOrders;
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
        entitlementSpent,
        entitlementOrders,
        bonusGranted,
        bonusSpent,
        orderRefundedPoints,
        orderRefundedCount: row.order_refunded_count,
        disputePoints,
        disputeCount: row.dispute_count,
      };
    });

    return ownlineAdminOverviewSeriesSchema.parse({
      days,
      tz,
      shopId: shopScope.value,
      segment: effectiveSegment,
      daily,
      finance,
      ...(b2bFinance ? { b2bFinance } : {}),
      kinds,
    });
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
      return this.computeSeries(client, tz, query.days, shopScope, query.segment);
    });
  }

  async overview(rawQuery: unknown = {}): Promise<OwnlineAdminOverview> {
    this.requireOwnline();
    const query = ownlineAdminOverviewQuerySchema.parse(rawQuery ?? {});
    const [tz, shopScope] = await Promise.all([
      this.resolveTimeZone(query.tz),
      this.validateShopScope(query.shopId, false),
    ]);
    const siteId = this.environment.siteId;
    const segment: OwnlineAdminOverviewSegment = this.isDuplex ? (query.segment ?? 'ALL') : 'ALL';
    return this.db.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const numberSegAnd = this.isDuplex && segment === 'RETAIL'
        ? `AND shop_kind = 'OFFICIAL' AND COALESCE(lease_source, 'PURCHASE') = 'PURCHASE'`
        : this.isDuplex && segment === 'B2B'
          ? `AND (shop_kind IS DISTINCT FROM 'OFFICIAL' OR lease_source = 'TEAM_ASSIGN')`
          : '';
      const leaseSegAnd = this.isDuplex && segment === 'RETAIL'
        ? `AND l.lease_source = 'PURCHASE'`
        : this.isDuplex && segment === 'B2B'
          ? `AND l.lease_source = 'TEAM_ASSIGN'`
          : '';
      const orderSegAnd = this.isDuplex && segment === 'RETAIL'
        ? `AND u.auth_kind = 'LOCAL'`
        : this.isDuplex && segment === 'B2B'
          ? `AND u.auth_kind = 'PINCLODE'`
          : '';
      const numberCounts = await client.query<{ status: OwnlineNumberStatus; count: number }>(`${this.numberRowsSql}
        SELECT status,count(*)::int AS count FROM ownline_admin_numbers
        WHERE ($2::text = 'ALL'
          OR ($2::text = 'OFFICIAL' AND shop_kind = 'OFFICIAL' AND shop_status = 'ACTIVE')
          OR ($2::text = 'AGENTS' AND shop_kind = 'AGENT')
          OR ($2::text = 'SHOP' AND shop_id = $3::uuid))
          ${numberSegAnd}
        GROUP BY status`, [siteId, shopScope.mode, shopScope.uuid]);
      const processingPacks = await client.query<{ count: number }>(`SELECT count(*)::int AS count
        FROM orders o JOIN users u ON u.id = o.user_id
        WHERE o.product_type='OWNLINE' AND o.sales_storefront_id=$2
          AND o.operation_kind='SMS_PACK' AND o.fulfillment_status='PROCESSING'
          AND ($3::text = 'ALL'
            OR ($3::text = 'OFFICIAL' AND u.shop_id IS NULL)
            OR ($3::text = 'AGENTS' AND u.shop_id IS NOT NULL)
            OR ($3::text = 'SHOP' AND u.shop_id = $4::uuid))
          ${orderSegAnd}
          AND (o.created_at AT TIME ZONE $1)::date=(now() AT TIME ZONE $1)::date`,
      [tz, siteId, shopScope.mode, shopScope.uuid]);
      const extra = await client.query<{ expiring_soon: number; stock_processing: number; delivery_failed: number }>(`SELECT
        (SELECT count(*)::int FROM ownline_leases l
          JOIN shops s ON s.id = l.shop_id AND s.site_id = $1
          WHERE l.status IN ('ACTIVE','HELD')
            AND l.expires_at>now() AND l.expires_at<=now()+interval '3 days'
            ${leaseSegAnd}
            AND ($2::text = 'ALL'
              OR ($2::text = 'OFFICIAL' AND s.kind = 'OFFICIAL')
              OR ($2::text = 'AGENTS' AND s.kind = 'AGENT')
              OR ($2::text = 'SHOP' AND l.shop_id = $3::uuid))) AS expiring_soon,
        (SELECT count(*)::int FROM ownline_stock_orders WHERE status IN ('SUBMITTED','PROCESSING')) AS stock_processing,
        (SELECT count(*)::int FROM ownline_delivery_attempts a
          LEFT JOIN LATERAL (
            SELECT s.id, s.kind, s.status FROM shops s
            WHERE s.connection_id = a.connection_id AND s.site_id = $1
            ORDER BY (s.status = 'ACTIVE') DESC, COALESCE(s.suspended_at, s.created_at) DESC, s.created_at DESC, s.id DESC LIMIT 1
          ) s ON true
          WHERE a.status='FAILED'
            AND ($2::text = 'ALL'
              OR ($2::text = 'OFFICIAL' AND s.kind = 'OFFICIAL' AND s.status = 'ACTIVE')
              OR ($2::text = 'AGENTS' AND s.kind = 'AGENT')
              OR ($2::text = 'SHOP' AND s.id = $3::uuid))) AS delivery_failed`,
      [siteId, shopScope.mode, shopScope.uuid]);
      const recent = await client.query<OrderRow>(`${this.orderSelect()}
        WHERE o.product_type='OWNLINE' AND o.sales_storefront_id=$1
          AND o.operation_kind IN ('RENT','RENEW','SMS_PACK','HOLD_EXTEND','ADMIN_SWAP')
          ${orderSegAnd}
          AND ($2::text = 'ALL'
            OR ($2::text = 'OFFICIAL' AND (s.kind = 'OFFICIAL' OR ${ORDER_SHOP_ID_EXPR} IS NULL))
            OR ($2::text = 'AGENTS' AND ${ORDER_SHOP_ID_EXPR} IS NOT NULL AND COALESCE(s.kind, 'AGENT') <> 'OFFICIAL')
            OR ($2::text = 'SHOP' AND ${ORDER_SHOP_ID_EXPR} = $3::uuid))
        ORDER BY o.created_at DESC,o.id ASC LIMIT 6`, [siteId, shopScope.mode, shopScope.uuid]);
      const ecoRes = await client.query<{
        active_shops: number; orders: number; spend_points: string | number;
        recharge_count: number; recharged_points: string | number;
      }>(`WITH bounds AS (
          SELECT
            (((now() AT TIME ZONE $1)::date - ($2::int - 1))::timestamp AT TIME ZONE $1) AS start_ts,
            (((now() AT TIME ZONE $1)::date + 1)::timestamp AT TIME ZONE $1) AS end_ts
        )
        SELECT
          (SELECT count(*)::int FROM shops WHERE site_id = $3 AND kind = 'AGENT' AND status = 'ACTIVE') AS active_shops,
          (SELECT count(*)::int
            FROM orders o JOIN users u ON u.id = o.user_id CROSS JOIN bounds b
            WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = $3
              AND o.fulfillment_status = 'COMPLETED' AND u.shop_id IS NOT NULL
              AND o.created_at >= b.start_ts AND o.created_at < b.end_ts) AS orders,
          (SELECT COALESCE(sum(
              CASE WHEN COALESCE(o.request_payload->>'kind', '') = 'TRIAL' THEN 0
                ELSE COALESCE(f.cash_points, o.total_points) END
            ), 0)::bigint
            FROM orders o JOIN users u ON u.id = o.user_id CROSS JOIN bounds b
            LEFT JOIN ownline_order_funding f ON f.order_id = o.id AND f.released_at IS NULL
            WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = $3
              AND o.fulfillment_status = 'COMPLETED' AND u.shop_id IS NOT NULL
              AND o.created_at >= b.start_ts AND o.created_at < b.end_ts) AS spend_points,
          (SELECT count(*)::int
            FROM recharge_orders r JOIN users u ON u.id = r.user_id CROSS JOIN bounds b
            WHERE r.sales_storefront_id = $3 AND r.status = 'SUCCEEDED'
              AND (u.shop_id IS NOT NULL OR r.source_payload#>>'{ownlineRecharge,shopId}' IS NOT NULL)
              AND COALESCE(r.credited_at, r.paid_at, r.created_at) >= b.start_ts
              AND COALESCE(r.credited_at, r.paid_at, r.created_at) < b.end_ts) AS recharge_count,
          (SELECT COALESCE(sum(r.points), 0)::bigint
            FROM recharge_orders r JOIN users u ON u.id = r.user_id CROSS JOIN bounds b
            WHERE r.sales_storefront_id = $3 AND r.status = 'SUCCEEDED'
              AND (u.shop_id IS NOT NULL OR r.source_payload#>>'{ownlineRecharge,shopId}' IS NOT NULL)
              AND COALESCE(r.credited_at, r.paid_at, r.created_at) >= b.start_ts
              AND COALESCE(r.credited_at, r.paid_at, r.created_at) < b.end_ts) AS recharged_points`,
      [tz, query.days, siteId]);
      const series = await this.computeSeries(client, tz, query.days, shopScope, segment);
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
          otp: todayRow?.otp ?? 0,
          holdExtends: todayRow?.holdExtends ?? 0,
          points: this.isDuplex
            ? (todayRow?.cashSpent ?? 0) + (todayRow?.bonusSpent ?? 0)
            : (todayRow?.cashSpent ?? 0),
          cashSpent: todayRow?.cashSpent ?? 0,
          entitlementSpent: todayRow?.entitlementSpent ?? 0,
          entitlementOrders: todayRow?.entitlementOrders ?? 0,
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
        segment: series.segment,
        daily: series.daily,
        finance: series.finance,
        ...(series.b2bFinance ? { b2bFinance: series.b2bFinance } : {}),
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
      LEFT JOIN shops scope_shop ON scope_shop.id=u.shop_id AND scope_shop.site_id=$1
      LEFT JOIN agents scope_agent ON scope_agent.id=scope_shop.agent_id
      LEFT JOIN ownline_shop_profiles scope_profile ON scope_profile.shop_id=scope_shop.id
      WHERE u.auth_kind='LOCAL'
        AND ($2::text = 'ALL'
          OR ($2::text = 'OFFICIAL' AND u.shop_id IS NULL)
          OR ($2::text = 'AGENTS' AND u.shop_id IS NOT NULL)
          OR ($2::text = 'SHOP' AND u.shop_id = $3::uuid))
        AND ($4::text IS NULL OR strpos(lower(u.email),lower($4))>0
          OR strpos(lower(u.display_name),lower($4))>0 OR strpos(u.id::text,lower($4))>0
          OR ($5::text IS NOT NULL AND strpos(u.public_no::text,$5)>0))
        AND ($6::timestamptz IS NULL OR u.created_at<$6 OR (u.created_at=$6 AND u.id>$7::uuid))
      ORDER BY u.created_at DESC,u.id ASC LIMIT $8`,
    [this.environment.siteId, shopScope.mode, shopScope.uuid, search, publicSearch, cursor?.time ?? null, cursor?.id ?? null, query.limit + 1]);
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
      if (target.auth_kind !== 'LOCAL') fail(409, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'Points can only be adjusted on local users');
      if (target.account_status !== 'ACTIVE') fail(409, 'ACCOUNT_DISABLED', 'Cannot adjust points on a disabled user account');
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
          fail(409, 'INSUFFICIENT_POINTS', 'User balance is smaller than the requested clawback amount');
        }
        const ledger = await adjustPoints(client, account, {
          delta: input.points,
          businessId,
          description: `官方扣减：${input.reason}`,
          payload: { actorId, targetUserId, points: input.points, reason: input.reason },
        });
        // Keep bonus bucket <= available_points after clawback.
        await client.query(`UPDATE ownline_bonus_balances SET bonus_points=LEAST(bonus_points,$2),updated_at=now()
          WHERE account_id=$1 AND bonus_points>$2`, [account.id, ledger.balance_after]);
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

  async setUserStatus(actorId: string, targetUserId: string, rawInput: unknown): Promise<OwnlineAdminUserStatusResult & { id: string; sessionsRevoked: number }> {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    targetUserId = uuidSchema.parse(targetUserId);
    const input = ownlineAdminUserStatusInputSchema.parse(rawInput);
    if (actorId === targetUserId) {
      fail(409, 'CANNOT_MODIFY_SELF', 'Administrators cannot disable or modify their own account');
    }
    return this.db.transaction(async client => {
      await requireActiveAdmin(client, actorId);
      const { rows: [target] } = await client.query<{ id: string; role: string; auth_kind: string; account_status: string; email: string }>(
        'SELECT id,role,auth_kind,account_status,email FROM users WHERE id=$1 FOR UPDATE', [targetUserId]);
      if (!target) fail(404, 'USER_NOT_FOUND', 'User not found');
      if (target.role !== 'USER') {
        fail(409, 'ADMIN_PROTECTED', 'Administrator accounts cannot be disabled or enabled here');
      }
      if (target.auth_kind === 'PINCLODE') {
        if (!this.isDuplex) {
          fail(409, 'USER_NOT_MANAGEABLE', 'Only local buyer accounts can be disabled or enabled here');
        }
        const { rowCount: ownsOfficial } = await client.query(
          `SELECT 1 FROM agents g JOIN shops s ON s.agent_id=g.id
            WHERE g.user_id=$1 AND s.site_id='duplex' AND s.kind='OFFICIAL' AND s.status='ACTIVE' LIMIT 1`,
          [targetUserId],
        );
        if (ownsOfficial) {
          fail(409, 'OFFICIAL_SHOP_OWNER_PROTECTED', 'The active official shop owner account cannot be disabled here');
        }
      } else if (target.auth_kind !== 'LOCAL') {
        fail(409, 'USER_NOT_MANAGEABLE', 'Only local buyer accounts can be disabled or enabled here');
      }
      let revokedSessions = 0;
      let teamCascade: SuspendBossTeamResult | null = null;
      if (target.account_status !== input.status) {
        await client.query('UPDATE users SET account_status=$2 WHERE id=$1', [targetUserId, input.status]);
      }
      if (input.status === 'DISABLED') {
        const del = await client.query('DELETE FROM sessions WHERE user_id=$1', [targetUserId]);
        revokedSessions = del.rowCount ?? 0;
        await client.query('DELETE FROM password_reset_tokens WHERE user_id=$1', [targetUserId]);
        if (this.isDuplex) {
          const { rows: leases } = await client.query<{ id: string; number_id: string }>(
            `SELECT id,number_id FROM ownline_leases WHERE user_id=$1 AND status IN ('ACTIVE','HELD') FOR UPDATE`, [targetUserId]);
          if (leases.length) {
            await client.query(
              'UPDATE ownline_leases SET sip_revoked_at=NULL,sip_revoke_retry_at=now() WHERE id=ANY($1::uuid[])',
              [leases.map(l => l.id)]);
          }
          if (this.duplexVoice) {
            for (const lease of leases) {
              await this.duplexVoice.tryRevokeLeaseNow(client, lease.number_id, lease.id, 'USER_DISABLED_REVOKED');
            }
          }
          teamCascade = await suspendBossTeam(client, targetUserId, input.reason, actorId);
          revokedSessions += teamCascade.revokedMemberSessions;
        }
      }
      await writeAudit(client, actorId, 'OWNLINE_USER_STATUS', targetUserId, input.reason,
        { status: target.account_status, email: target.email, authKind: target.auth_kind },
        { status: input.status, revokedSessions, ...(teamCascade?.agentIds.length ? { teamCascade } : {}) });
      return { id: targetUserId, userId: targetUserId, status: input.status, sessionsRevoked: revokedSessions, revokedSessions };
    });
  }

  async numbers(rawQuery: unknown) {
    this.requireOwnline();
    const query = ownlineAdminNumbersQuerySchema.parse(rawQuery);
    const shopScope = await this.validateShopScope(query.shopId as OwnlineAdminShopFilter | undefined, true);
    const search = safeSearch(query.search);
    const health = query.upstreamHealth && query.upstreamHealth !== 'ALL' ? query.upstreamHealth : null;
    const leaseSource = query.leaseSource ?? 'ALL';
    const scope = `ownline-admin-numbers:${query.status ?? ''}:${health ?? ''}:${shopScope.value}:${leaseSource}:${search ?? ''}`;
    const cursor = cursorPosition(query.cursor, scope, uuidSchema);
    const leaseSourceClause = leaseSource === 'PURCHASE'
      ? `AND number.lease_source='PURCHASE'`
      : leaseSource === 'TEAM_ASSIGN'
        ? `AND number.lease_source='TEAM_ASSIGN'`
        : '';
    const { rows } = await this.db.query<NumberPageRow>(`${this.numberRowsSql}
      SELECT ${adminNumberSelectCols}
      FROM ownline_admin_numbers number
      WHERE ($2::text IS NULL OR strpos(number.phone_number,$2)>0
        OR strpos(number.id::text,lower($2))>0 OR strpos(COALESCE(number.area,''),$2)>0)
        AND ($3::text IS NULL OR number.status=$3)
        AND ($4::text IS NULL
          OR ($4='ISSUE' AND number.upstream_health<>'HEALTHY')
          OR ($4<>'ISSUE' AND number.upstream_health=$4))
        AND ($5::text = 'ALL'
          OR ($5::text = 'OFFICIAL' AND number.shop_kind = 'OFFICIAL' AND number.shop_status = 'ACTIVE')
          OR ($5::text = 'AGENTS' AND number.shop_kind = 'AGENT')
          OR ($5::text = 'SHOP' AND number.shop_id = $6::uuid))
        ${leaseSourceClause}
        AND ($7::timestamptz IS NULL OR number.created_at<$7 OR (number.created_at=$7 AND number.id>$8::uuid))
      ORDER BY number.created_at DESC,number.id ASC LIMIT $9`,
    [this.environment.siteId, search, query.status ?? null, health, shopScope.mode, shopScope.uuid, cursor?.time ?? null, cursor?.id ?? null, query.limit + 1]);
    return pageOf(rows, query.limit, scope, numberView);
  }

  private async readNumberView(client: Pick<PoolClient, 'query'>, numberId: string): Promise<NumberViewRow> {
    const { rows: [number] } = await client.query<NumberViewRow>(`${this.numberRowsSql}
      SELECT ${adminNumberSelectCols} FROM ownline_admin_numbers WHERE id=$2`, [this.environment.siteId, numberId]);
    if (!number) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
    return number;
  }

  async relist(actorId: string, numberId: string, rawInput: unknown): Promise<OwnlineAdminNumber> {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    numberId = uuidSchema.parse(numberId);
    const input = ownlineReasonInputSchema.parse(rawInput);
    return this.db.transaction(async client => {
      await lockOwnlineNumber(client, numberId);
      if (this.isDuplex) {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${this.environment.siteId}:number:${numberId}`]);
      }
      const { rows: [num] } = await client.query<{ id: string; source_missing: boolean; resource_status: string }>(`SELECT number.id,number.source_missing,number.resource_status FROM phone_numbers number
        JOIN upstream_accounts account ON account.id=number.upstream_account_id
        WHERE number.id=$1 AND account.storefront_id=$2 FOR UPDATE OF number`, [numberId, this.environment.siteId]);
      if (!num) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
      if (num.source_missing || !['ONLINE', 'LOCAL'].includes(num.resource_status)) {
        fail(409, 'NUMBER_UPSTREAM_UNAVAILABLE', 'Offline or carrier-missing numbers cannot be relisted');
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
      if (this.isDuplex) {
        if (!this.duplexVoice) fail(503, 'SIP_REVOCATION_PENDING', 'Carrier SIP revocation could not be verified');
        await this.duplexVoice.verifyRelist(client, numberId);
      }
      const { rows: [updated] } = await client.query<{ released_at: Date; relisted_at: Date }>(`UPDATE ownline_number_releases
        SET relisted_at=clock_timestamp(),relisted_by=$2,relist_reason=$3
        WHERE id=$1 AND relisted_at IS NULL AND relist_available_at<=clock_timestamp()
        RETURNING released_at,relisted_at`, [release.id, actorId, input.reason]);
      if (!updated) fail(409, 'RELIST_TOO_EARLY', 'The resale cooldown has not ended');
      await writeAudit(client, actorId, 'OWNLINE_NUMBER_RELIST', numberId, input.reason,
        { releaseId: release.id, releasedAt: iso(updated.released_at), relistAvailableAt: iso(release.relist_available_at) },
        { relistedAt: iso(updated.relisted_at), relistedBy: actorId });
      const number = await this.readNumberView(client, numberId);
      return numberView({ ...number, released_at: updated.released_at, relist_available_at: null });
    });
  }

  async setNumberHold(actorId: string, numberId: string, rawInput: unknown): Promise<OwnlineAdminNumber> {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    numberId = uuidSchema.parse(numberId);
    const input = ownlineAdminNumberHoldInputSchema.parse(rawInput);
    return this.db.transaction(async client => {
      await requireActiveAdmin(client, actorId);
      await lockOwnlineNumber(client, numberId);
      const { rows: [before] } = await client.query<{ id: string; phone_number: string; manual_hold: boolean; hold_reason: string | null }>(
        `SELECT n.id,n.phone_number,n.manual_hold,n.hold_reason FROM phone_numbers n
          JOIN upstream_accounts a ON a.id=n.upstream_account_id
          WHERE n.id=$1 AND a.storefront_id=$2 FOR UPDATE OF n`, [numberId, this.environment.siteId]);
      if (!before) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
      await client.query(
        `UPDATE phone_numbers SET manual_hold=$2,hold_reason=CASE WHEN $2 THEN $3 ELSE NULL END,hold_updated_at=now() WHERE id=$1`,
        [numberId, input.hold, input.reason]);
      if (input.hold) {
        await client.query(`UPDATE ownline_number_listings SET listed=false,updated_by=$2,updated_at=now()
          WHERE number_id=$1 AND listed`, [numberId, actorId]);
      }
      await writeAudit(client, actorId, input.hold ? 'OWNLINE_NUMBER_HOLD' : 'OWNLINE_NUMBER_UNHOLD', numberId, input.reason,
        { phoneNumber: before.phone_number, manualHold: before.manual_hold, holdReason: before.hold_reason },
        { manualHold: input.hold, holdReason: input.hold ? input.reason : null });
      return numberView(await this.readNumberView(client, numberId));
    });
  }

  async terminateAndRefund(actorId: string, numberId: string, rawInput: unknown) {
    return this.terminateRefund(actorId, numberId, rawInput);
  }

  async terminateRefund(actorId: string, numberId: string, rawInput: unknown): Promise<
    OwnlineAdminTerminateRefundResult & { status: 'RELEASED'; refundedPoints: number; balance: number }
  > {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    numberId = uuidSchema.parse(numberId);
    const input = ownlineAdminTerminateRefundInputSchema.parse(rawInput);
    return this.db.transaction(async client => {
      await requireActiveAdmin(client, actorId);
      await lockOwnlineNumber(client, numberId);
      const { rows: [lease] } = await client.query<{
        id: string; user_id: string; number_id: string; shop_id: string; status: string;
        started_at: Date; expires_at: Date; hold_until: Date; phone_number: string; capability_tier?: string;
        lease_source?: 'PURCHASE' | 'TEAM_ASSIGN';
      }>(`SELECT l.id,l.user_id,l.number_id,l.shop_id,l.status,l.started_at,l.expires_at,l.hold_until,n.phone_number${this.isDuplex ? ',l.capability_tier,l.lease_source' : ''}
        FROM ownline_leases l
        JOIN phone_numbers n ON n.id=l.number_id
        JOIN upstream_accounts a ON a.id=n.upstream_account_id AND a.storefront_id=$2
        WHERE l.number_id=$1 AND l.status IN ('ACTIVE','HELD') FOR UPDATE OF l`,
      [numberId, this.environment.siteId]);
      if (!lease) fail(409, 'LEASE_NOT_ACTIVE', 'Number does not have an active or held lease to terminate');
      if (this.isDuplex && lease.lease_source === 'TEAM_ASSIGN') {
        fail(
          409,
          input.refundMode !== 'NONE' ? 'TEAM_ASSIGN_REFUND_FORBIDDEN' : 'TEAM_ASSIGN_NOT_TERMINATABLE',
          'Team-assigned B2B leases cannot be terminated or refunded here; manage them via Team Workspace or Team Governance',
        );
      }

      const { rows: [latestOrder] } = await client.query<{
        order_id: string; total_points: number; point_reservation_id: string | null;
        starts_at: Date; ends_at: Date; is_trial: boolean;
      }>(`SELECT o.id AS order_id, o.total_points, o.point_reservation_id, p.starts_at, p.ends_at,
            COALESCE(o.request_payload->>'kind', '') = 'TRIAL' AS is_trial
          FROM ownline_lease_periods p JOIN orders o ON o.id=p.order_id
          WHERE p.lease_id=$1 AND o.fulfillment_status='COMPLETED' AND o.total_points>0
          ORDER BY p.ends_at DESC LIMIT 1`, [lease.id]);

      let refundPoints = 0;
      if (input.refundMode !== 'NONE' && latestOrder && !latestOrder.is_trial) {
        if (input.refundMode === 'FULL') {
          refundPoints = latestOrder.total_points;
        } else {
          const nowMs = Date.now();
          const startMs = latestOrder.starts_at.getTime();
          const endMs = latestOrder.ends_at.getTime();
          if (endMs > nowMs && endMs > startMs) {
            const ratio = Math.max(0, Math.min(1, (endMs - nowMs) / (endMs - startMs)));
            refundPoints = Math.round(latestOrder.total_points * ratio);
          }
        }
      }

      await client.query(
        `UPDATE ownline_leases
            SET status='RELEASED',
                released_at=clock_timestamp(),
                expires_at=LEAST(expires_at, GREATEST(started_at + interval '1 millisecond', clock_timestamp())),
                hold_until=LEAST(hold_until, GREATEST(started_at + interval '1 millisecond', clock_timestamp())),
                updated_at=now()
          WHERE id=$1`, [lease.id]);
      await client.query('SAVEPOINT admin_terminate_periods');
      try {
        await client.query(
          `DELETE FROM ownline_lease_periods WHERE lease_id=$1 AND starts_at>=clock_timestamp()`, [lease.id]);
        await client.query(
          `UPDATE ownline_lease_periods
              SET ends_at=GREATEST(starts_at + interval '1 millisecond', clock_timestamp())
            WHERE lease_id=$1 AND starts_at<clock_timestamp() AND ends_at>clock_timestamp()`, [lease.id]);
        await client.query('RELEASE SAVEPOINT admin_terminate_periods');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT admin_terminate_periods');
        await client.query('RELEASE SAVEPOINT admin_terminate_periods');
        if ((error as { code?: string })?.code !== '23514') throw error;
      }
      const cooldownDays = this.environment.values.OWNLINE_RESALE_COOLDOWN_DAYS;
      await client.query(`INSERT INTO ownline_number_releases(number_id,lease_id,released_at,relist_available_at)
        VALUES($1,$2,clock_timestamp(),clock_timestamp()+$3::int*interval '24 hours')
        ON CONFLICT (number_id) WHERE relisted_at IS NULL DO NOTHING`, [numberId, lease.id, cooldownDays]);
      await client.query(`UPDATE ownline_number_listings SET listed=false,updated_by=$2,updated_at=now()
        WHERE number_id=$1 AND listed`, [numberId, actorId]);

      let sipRevoked = false;
      if (this.isDuplex && this.duplexVoice) {
        sipRevoked = await this.duplexVoice.tryRevokeLeaseNow(client, numberId, lease.id, 'ADMIN_TERMINATE_REVOKED');
      }

      const account = await lockPointAccount(client, lease.user_id, true);
      const beforeAvailable = account.available_points;
      let balanceAfter: number | null = null;
      if (refundPoints > 0) {
        const businessId = `admin-terminate-refund:${lease.id}`;
        let refundedViaOrder = false;
        if (latestOrder?.point_reservation_id) {
          const { rows: [resv] } = await client.query<{ status: string; points: number; refunded_points: number }>(
            'SELECT status,points,refunded_points FROM point_reservations WHERE id=$1 FOR UPDATE',
            [latestOrder.point_reservation_id]);
          if (resv && resv.status === 'CAPTURED' && resv.refunded_points + refundPoints <= resv.points) {
            const entry = await refundOrderPoints(client, account, {
              reservationId: latestOrder.point_reservation_id,
              points: refundPoints,
              businessId,
              description: `管理员强退退款 (${lease.phone_number}): ${input.reason}`,
              actorId,
            });
            balanceAfter = entry.balance_after;
            refundedViaOrder = true;
          }
        }
        if (!refundedViaOrder) {
          const entry = await compensatePoints(client, account, {
            points: refundPoints,
            actorId,
            reason: `管理员强退补偿 (${lease.phone_number}): ${input.reason}`.slice(0, 500),
            businessId,
            allowPinclodeAdmin: true,
          });
          balanceAfter = entry.balance_after;
        }
        // Restore the order's bonus portion into ownline_bonus_balances so bonus points are not laundered into cash.
        // Keep ownline_order_funding.released_at NULL on COMPLETED orders so cash/bonus revenue attribution stays intact.
        if (latestOrder && account.available_points > beforeAvailable) {
          const { rows: [funding] } = await client.query<{
            total_points: number; bonus_points: number; released_at: Date | null;
          }>('SELECT total_points,bonus_points,released_at FROM ownline_order_funding WHERE order_id=$1 AND user_id=$2 FOR UPDATE',
            [latestOrder.order_id, lease.user_id]);
          if (funding && !funding.released_at && funding.bonus_points > 0 && funding.total_points > 0) {
            const bonusRefund = input.refundMode === 'FULL'
              ? Math.min(funding.bonus_points, refundPoints)
              : Math.min(funding.bonus_points, Math.round((refundPoints * funding.bonus_points) / funding.total_points));
            if (bonusRefund > 0) {
              await addBonus(client, account, bonusRefund);
            }
          }
        }
      }

      await writeAudit(client, actorId, 'OWNLINE_LEASE_TERMINATE_REFUND', lease.id, input.reason,
        { numberId, phoneNumber: lease.phone_number, userId: lease.user_id, status: lease.status, expiresAt: iso(lease.expires_at), balance: beforeAvailable },
        { status: 'RELEASED', refundMode: input.refundMode, refundPoints, balanceAfter, sipRevoked });
      return {
        leaseId: lease.id,
        numberId,
        status: 'RELEASED' as const,
        refundMode: input.refundMode,
        refundPoints,
        refundedPoints: refundPoints,
        balance: balanceAfter ?? beforeAvailable,
        balanceAfter,
        sipRevoked,
      };
    });
  }

  async swapNumber(actorId: string, sourceNumberId: string, rawInput: unknown): Promise<
    OwnlineAdminSwapNumberResult & { newNumber: string; migratedForwardTargets: number }
  > {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    sourceNumberId = uuidSchema.parse(sourceNumberId);
    const input = ownlineAdminSwapNumberInputSchema.parse(rawInput);
    if (sourceNumberId === input.targetNumberId) fail(400, 'VALIDATION_ERROR', 'Target number must differ from source number');
    const siteId = this.environment.siteId;
    const orderPrefix = LEASE_FAMILY_DEFAULTS[siteId as 'ownline' | 'duplex'].orderPrefix;

    return this.db.transaction(async client => {
      await requireActiveAdmin(client, actorId);
      // Lock both numbers in deterministic order to avoid deadlocks.
      const [first, second] = sourceNumberId < input.targetNumberId
        ? [sourceNumberId, input.targetNumberId] : [input.targetNumberId, sourceNumberId];
      await lockOwnlineNumber(client, first);
      await lockOwnlineNumber(client, second);

      const { rows: [oldLease] } = await client.query<{
        id: string; user_id: string; number_id: string; shop_id: string; status: 'ACTIVE' | 'HELD';
        started_at: Date; expires_at: Date; hold_until: Date; phone_number: string; connection_id: string;
        capability_tier?: DuplexCapabilityCode; lease_source?: 'PURCHASE' | 'TEAM_ASSIGN';
      }>(`SELECT l.id,l.user_id,l.number_id,l.shop_id,l.status,l.started_at,l.expires_at,l.hold_until,
            n.phone_number,s.connection_id${this.isDuplex ? ',l.capability_tier,l.lease_source' : ''}
          FROM ownline_leases l
          JOIN phone_numbers n ON n.id=l.number_id
          JOIN shops s ON s.id=l.shop_id AND s.site_id=$2
          WHERE l.number_id=$1 AND l.status IN ('ACTIVE','HELD') AND l.hold_until>now() FOR UPDATE OF l`,
      [sourceNumberId, siteId]);
      if (!oldLease) fail(409, 'LEASE_NOT_ACTIVE', 'Source number does not have an active or held lease');
      if (this.isDuplex && oldLease.lease_source === 'TEAM_ASSIGN') {
        fail(409, 'TEAM_ASSIGN_NOT_SWAPPABLE', 'Team-assigned B2B leases cannot be swapped here; use Team Workspace to revoke and reassign');
      }

      const { rows: [target] } = await client.query<{ id: string; phone_number: string; region_id: string }>(`SELECT n.id,n.phone_number,n.region_id
        FROM phone_numbers n
        JOIN upstream_accounts a ON a.id=n.upstream_account_id
        WHERE n.id=$1 AND n.upstream_account_id=$2
          AND n.resource_status IN ('ONLINE','LOCAL') AND NOT n.source_missing AND NOT n.manual_hold AND n.sale_enabled
          AND a.status='ACTIVE' AND a.auth_status='ACTIVE' AND NOT a.historical_only
          AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now())
          AND NOT EXISTS (SELECT 1 FROM ownline_leases l WHERE l.number_id=n.id AND l.status IN ('ACTIVE','HELD'))
          AND NOT EXISTS (SELECT 1 FROM ownline_lease_periods p WHERE p.number_id=n.id AND p.ends_at>clock_timestamp())
          AND NOT EXISTS (SELECT 1 FROM ownline_number_releases r WHERE r.number_id=n.id AND r.relisted_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM ownline_number_locks lk WHERE lk.number_id=n.id AND lk.expires_at>clock_timestamp())${this.isDuplex ? '' : `
          AND NOT EXISTS (SELECT 1 FROM ownline_otp_orders otp WHERE otp.number_id=n.id AND otp.status IN ('WAITING','SUCCESS'))
          AND NOT ${herosmsReservedSql('n.id')}`}
        FOR UPDATE OF n`, [input.targetNumberId, oldLease.connection_id]);
      if (!target) fail(409, 'TARGET_NUMBER_UNAVAILABLE', 'Replacement number is unavailable, offline, held, or not on the same shop connection');

      const nowMs = Date.now();
      const rawRemainingDays = Math.max(1, Math.ceil(Math.max(oldLease.expires_at.getTime() - nowMs, 86_400_000) / 86_400_000));
      if (rawRemainingDays > 365) {
        fail(409, 'SWAP_REMAINING_TOO_LONG', 'Leases with more than 365 days remaining cannot be swapped into a single period');
      }
      const remainingDays = rawRemainingDays;
      const swapOrderId = randomUUID();
      const orderNo = await reserveOrderNumber(client, siteId, new Date(), orderPrefix);
      const swapPayload = { kind: 'ADMIN_SWAP', fromLeaseId: oldLease.id, fromNumberId: sourceNumberId, actorId, reason: input.reason };

      await client.query('SAVEPOINT admin_swap_order');
      try {
        await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
            amount_minor,duration_days,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,
            target_number_id,number_snapshot,quote_version,request_payload,fulfillment_status,completed_at,source_channel,receiving_mode,product_snapshot)
          VALUES($1,$2,$3,$4,NULL,NULL,$5,1,0,0,0,$6,$7,'OWNLINE','ADMIN_SWAP','COMPENSATION',$8,NULL,$9,$10,NULL,$11::jsonb,
            'COMPLETED',now(),'ADMIN','HOSTED',$12::jsonb)`,
        [swapOrderId, orderNo, oldLease.user_id, target.region_id, `换号补偿 (${remainingDays} 天)`, remainingDays,
          `admin-swap:${oldLease.id}:${swapOrderId}`, siteId, target.id, target.phone_number, JSON.stringify(swapPayload),
          JSON.stringify({ number: target.phone_number, swappedFrom: oldLease.phone_number, shopId: oldLease.shop_id })]);
        await client.query('RELEASE SAVEPOINT admin_swap_order');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT admin_swap_order');
        await client.query('RELEASE SAVEPOINT admin_swap_order');
        if ((error as { code?: string })?.code === '23514') {
          fail(503, 'MIGRATION_REQUIRED', 'Apply migration 090/091 to enable $0 admin number swap');
        }
        throw error;
      }

      // Release old lease first and truncate open periods so forwarding, inbound SMS & SIP stay strictly bound to one holder.
      await client.query(
        `UPDATE ownline_leases
            SET status='RELEASED',
                released_at=clock_timestamp(),
                expires_at=LEAST(expires_at, GREATEST(started_at + interval '1 millisecond', clock_timestamp())),
                hold_until=LEAST(hold_until, GREATEST(started_at + interval '1 millisecond', clock_timestamp())),
                updated_at=now()
          WHERE id=$1`, [oldLease.id]);
      await client.query('SAVEPOINT admin_swap_close_periods');
      try {
        await client.query(
          `DELETE FROM ownline_lease_periods WHERE lease_id=$1 AND starts_at>=clock_timestamp()`, [oldLease.id]);
        await client.query(
          `UPDATE ownline_lease_periods
              SET ends_at=GREATEST(starts_at + interval '1 millisecond', clock_timestamp())
            WHERE lease_id=$1 AND starts_at<clock_timestamp() AND ends_at>clock_timestamp()`, [oldLease.id]);
        await client.query('RELEASE SAVEPOINT admin_swap_close_periods');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT admin_swap_close_periods');
        await client.query('RELEASE SAVEPOINT admin_swap_close_periods');
        if ((error as { code?: string })?.code !== '23514') throw error;
      }
      const cooldownDays = this.environment.values.OWNLINE_RESALE_COOLDOWN_DAYS;
      await client.query(`INSERT INTO ownline_number_releases(number_id,lease_id,released_at,relist_available_at)
        VALUES($1,$2,clock_timestamp(),clock_timestamp()+$3::int*interval '24 hours')
        ON CONFLICT (number_id) WHERE relisted_at IS NULL DO NOTHING`, [sourceNumberId, oldLease.id, cooldownDays]);
      await client.query(`UPDATE ownline_number_listings SET listed=false,updated_by=$2,updated_at=now()
        WHERE number_id=$1 AND listed`, [sourceNumberId, actorId]);

      const activeSwap = oldLease.expires_at.getTime() > nowMs;
      const newStartedAt = activeSwap ? new Date(nowMs) : oldLease.started_at;
      const { rows: [newLease] } = this.isDuplex
        ? await client.query<{ id: string }>(
            `INSERT INTO ownline_leases(user_id,number_id,shop_id,initial_order_id,status,started_at,expires_at,hold_until,capability_tier)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
            [oldLease.user_id, target.id, oldLease.shop_id, swapOrderId, oldLease.status,
              newStartedAt, oldLease.expires_at, oldLease.hold_until, oldLease.capability_tier ?? 'RECEIVE'])
        : await client.query<{ id: string }>(
            `INSERT INTO ownline_leases(user_id,number_id,shop_id,initial_order_id,status,started_at,expires_at,hold_until)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [oldLease.user_id, target.id, oldLease.shop_id, swapOrderId, oldLease.status,
              newStartedAt, oldLease.expires_at, oldLease.hold_until]);

      if (activeSwap) {
        await client.query('SAVEPOINT admin_swap_period');
        try {
          await client.query(`INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,order_id,days,starts_at,ends_at)
            VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [newLease!.id, target.id, oldLease.user_id, swapOrderId, remainingDays, newStartedAt, oldLease.expires_at]);
          await client.query('RELEASE SAVEPOINT admin_swap_period');
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT admin_swap_period');
          await client.query('RELEASE SAVEPOINT admin_swap_period');
          if ((error as { code?: string })?.code === '23514') {
            fail(503, 'MIGRATION_REQUIRED', 'Apply migration 090/091 to enable exact remaining-period swap');
          }
          throw error;
        }
      }

      // Migrate active/paused lease-scoped forwarding targets by cloning onto the new lease and disabling old targets
      // (guard_ownline_forward_target forbids mutating lease_id in place, preserves job FKs, and requires active shop + local buyer).
      const migrated = await client.query(
        `INSERT INTO ownline_forward_targets
            (user_id,shop_id,channel,destination,webhook_secret_encrypted,scope,lease_id,content_mode,status,verified_at)
          SELECT t.user_id,t.shop_id,t.channel,t.destination,t.webhook_secret_encrypted,'LEASE',$2,t.content_mode,t.status,t.verified_at
            FROM ownline_forward_targets t
            JOIN users u ON u.id=t.user_id AND u.auth_kind='LOCAL' AND u.role='USER' AND u.account_status='ACTIVE'
            JOIN shops s ON s.id=t.shop_id AND s.site_id IN ('ownline','duplex') AND s.status='ACTIVE'
           WHERE t.lease_id=$1 AND t.scope='LEASE' AND t.status IN ('ACTIVE','PAUSED')`,
        [oldLease.id, newLease!.id]);
      const migratedForwardTargets = migrated.rowCount ?? 0;
      await client.query(
        `UPDATE ownline_forward_targets SET status='DISABLED',updated_at=now()
          WHERE lease_id=$1 AND status<>'DISABLED'`, [oldLease.id]);

      if (this.isDuplex && this.duplexVoice) {
        await this.duplexVoice.tryRevokeLeaseNow(client, sourceNumberId, oldLease.id, 'ADMIN_SWAP_REVOKED');
      }

      await writeAudit(client, actorId, 'OWNLINE_LEASE_SWAP', oldLease.id, input.reason,
        { oldLeaseId: oldLease.id, oldNumberId: sourceNumberId, oldPhoneNumber: oldLease.phone_number, userId: oldLease.user_id },
        { newLeaseId: newLease!.id, newNumberId: target.id, newPhoneNumber: target.phone_number, swapOrderId, expiresAt: iso(oldLease.expires_at), capabilityTier: oldLease.capability_tier, migratedForwardTargets });
      return {
        oldLeaseId: oldLease.id,
        newLeaseId: newLease!.id,
        oldNumberId: sourceNumberId,
        newNumberId: target.id,
        newNumber: target.phone_number,
        newPhoneNumber: target.phone_number,
        expiresAt: oldLease.expires_at.toISOString(),
        holdUntil: oldLease.hold_until.toISOString(),
        migratedForwardTargets,
        ...(this.isDuplex ? { capabilityTier: oldLease.capability_tier ?? 'RECEIVE' } : {}),
      };
    });
  }

  async rehomeNumber(actorId: string, numberId: string, rawInput: unknown): Promise<OwnlineAdminNumber & OwnlineAdminRehomeNumberResult> {
    this.requireOwnline();
    actorId = uuidSchema.parse(actorId);
    numberId = uuidSchema.parse(numberId);
    const input = ownlineAdminRehomeNumberInputSchema.parse(rawInput);
    const siteId = this.environment.siteId;

    return this.db.transaction(async client => {
      await requireActiveAdmin(client, actorId);
      await lockOwnlineNumber(client, numberId);

      const { rows: [num] } = await client.query<{ id: string; phone_number: string; upstream_account_id: string; provider: string }>(
        `SELECT n.id,n.phone_number,n.upstream_account_id,a.provider FROM phone_numbers n
          JOIN upstream_accounts a ON a.id=n.upstream_account_id
          WHERE n.id=$1 AND a.storefront_id=$2 FOR UPDATE OF n`, [numberId, siteId]);
      if (!num) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
      if (num.upstream_account_id === input.targetConnectionId) {
        fail(409, 'SAME_CONNECTION', 'Number already belongs to the target connection');
      }

      const { rowCount: liveLease } = await client.query(
        `SELECT 1 FROM ownline_leases WHERE number_id=$1 AND status IN ('ACTIVE','HELD') LIMIT 1`, [numberId]);
      if (liveLease) fail(409, 'NUMBER_HAS_ACTIVE_LEASE', 'Terminate or swap the active/held lease before re-homing this number');
      const { rowCount: liveLock } = await client.query(
        `SELECT 1 FROM ownline_number_locks WHERE number_id=$1 AND expires_at>clock_timestamp() LIMIT 1`, [numberId]);
      if (liveLock) fail(409, 'NUMBER_LOCKED', 'Number is currently locked in checkout; wait for lock expiry first');
      if (!this.isDuplex) {
        const { rowCount: waitingOtp } = await client.query(
          `SELECT 1 FROM ownline_otp_orders WHERE number_id=$1 AND status='WAITING' LIMIT 1`, [numberId]);
        if (waitingOtp) fail(409, 'OTP_WAITING', 'Number currently has a waiting OTP order');
        const { rowCount: activeHero } = await client.query(
          `SELECT 1 FROM ownline_herosms_numbers WHERE number_id=$1 AND (enabled OR active_activation_id IS NOT NULL) LIMIT 1`, [numberId]);
        if (activeHero) fail(409, 'HEROSMS_ACTIVE', 'Disable the HeroSMS pool number and finish any active activation before re-homing');
      } else {
        const { rowCount: liveEntitlement } = await client.query(
          `SELECT 1 FROM duplex_number_entitlements WHERE number_id=$1 AND expires_at>now() LIMIT 1`, [numberId]);
        if (liveEntitlement) {
          fail(409, 'NUMBER_HAS_ACTIVE_ENTITLEMENT', 'Number has an active B2B capability entitlement and cannot be re-homed across accounts');
        }
      }

      const { rows: [targetConn] } = await client.query<{ id: string; provider: string }>(
        `SELECT id,provider FROM upstream_accounts WHERE id=$1 AND storefront_id=$2 AND owner_kind='AGENT'
          AND status='ACTIVE' AND NOT historical_only FOR UPDATE`, [input.targetConnectionId, siteId]);
      if (!targetConn) fail(404, 'PC_CONNECTION_NOT_FOUND', 'Target connection not found or inactive');
      if (targetConn.provider !== num.provider) fail(409, 'PROVIDER_MISMATCH', 'Target connection uses a different provider');

      const { rows: [targetShop] } = await client.query<{ id: string }>(
        `SELECT id FROM shops WHERE connection_id=$1 AND site_id=$2 AND status='ACTIVE' LIMIT 1`,
        [input.targetConnectionId, siteId]);

      const { rows: [conflictIssue] } = await client.query<{ ext_id: string | null }>(
        `SELECT NULLIF(details->>'externalNumberId','') AS ext_id
           FROM pc_connection_issues
          WHERE connection_id=$1 AND number_id=$2 AND kind='ACCOUNT_CONFLICT'
          ORDER BY (resolved_at IS NULL) DESC, last_seen_at DESC LIMIT 1`,
        [input.targetConnectionId, numberId]);

      await client.query("SELECT set_config('ownline.admin_number_rehome','on',true)");
      await client.query('SAVEPOINT admin_rehome_exec');
      try {
        await client.query(`UPDATE phone_numbers SET upstream_account_id=$2,source_missing=false WHERE id=$1`,
          [numberId, input.targetConnectionId]);
        if (conflictIssue?.ext_id) {
          await client.query(
            `UPDATE provider_resource_bindings SET external_number_id=$3
              WHERE provider=$1 AND number_id=$2 AND external_number_id IS DISTINCT FROM $3`,
            [num.provider, numberId, conflictIssue.ext_id]);
        }
        if (targetShop) {
          const updatedListing = await client.query(
            `UPDATE ownline_number_listings SET shop_id=$2,listed=false,updated_by=$3,updated_at=now() WHERE number_id=$1`,
            [numberId, targetShop.id, actorId]);
          if (!updatedListing.rowCount) {
            await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
              VALUES($1,$2,false,$3)`, [numberId, targetShop.id, actorId]);
          }
        } else {
          await client.query(`DELETE FROM ownline_number_listings WHERE number_id=$1`, [numberId]);
        }
        await client.query('RELEASE SAVEPOINT admin_rehome_exec');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT admin_rehome_exec');
        await client.query('RELEASE SAVEPOINT admin_rehome_exec');
        const pgCode = (error as { code?: string })?.code;
        const message = error instanceof Error ? error.message : '';
        if (pgCode === 'P0001' || message.includes('immutable') || message.includes('cannot be deleted')) {
          fail(503, 'MIGRATION_REQUIRED', 'Apply migration 090/091 to enable audited cross-account number re-home');
        }
        throw error;
      }

      const resolved = await client.query(
        `UPDATE pc_connection_issues SET resolved_at=now()
          WHERE number_id=$1 AND kind IN ('ACCOUNT_CONFLICT','SOURCE_MISSING') AND resolved_at IS NULL`, [numberId]);

      // Trigger an immediate snapshot sync on the destination account so binding/expiry/quota reconcile immediately.
      const { rowCount: pending } = await client.query(
        `SELECT 1 FROM provider_sync_tasks WHERE provider=$1 AND scope_kind='ACCOUNT'
          AND upstream_account_id=$2 AND external_project_id IS NULL AND status IN ('PENDING','RUNNING')`,
        [targetConn.provider, targetConn.id]);
      if (!pending) {
        await client.query(
          `INSERT INTO provider_sync_tasks(provider,scope_kind,upstream_account_id,external_project_id,mode,status)
            VALUES($1,'ACCOUNT',$2,NULL,'MANUAL','PENDING')`,
          [targetConn.provider, targetConn.id]);
      }
      await client.query('UPDATE upstream_accounts SET next_poll_at=now() WHERE id=$1', [targetConn.id]);

      await writeAudit(client, actorId, 'OWNLINE_NUMBER_REHOME', numberId, input.reason,
        { phoneNumber: num.phone_number, connectionId: num.upstream_account_id },
        { targetConnectionId: input.targetConnectionId, targetShopId: targetShop?.id ?? null, resolvedConflicts: resolved.rowCount ?? 0 });
      const number = numberView(await this.readNumberView(client, numberId));
      return {
        ...number,
        numberId,
        previousConnectionId: num.upstream_account_id,
        targetConnectionId: input.targetConnectionId,
        resolvedConflicts: resolved.rowCount ?? 0,
      };
    });
  }

  async audit(rawQuery: unknown) {
    this.requireOwnline();
    const query = ownlineAdminAuditQuerySchema.parse(rawQuery) as {
      action?: string; actorId?: string; targetId?: string; targetType?: string; search?: string;
      cursor?: string; limit?: number; page?: number; pageSize?: number;
    };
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
    const action = safeSearch(query.action);
    const targetId = safeSearch(query.targetId);
    const targetType = safeSearch(query.targetType)?.toUpperCase() ?? null;
    const search = safeSearch(query.search);
    const scope = `ownline-admin-audit:${action ?? ''}:${query.actorId ?? ''}:${targetId ?? ''}:${targetType ?? ''}:${search ?? ''}`;
    const cursor = cursorPosition(query.cursor, scope, uuidSchema);
    const usePageMode = !cursor && query.page !== undefined;
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? query.limit ?? 50;

    const filterValues: unknown[] = [];
    const filterClauses: string[] = [];
    const addFilter = (sql: string, value: unknown) => {
      filterValues.push(value);
      filterClauses.push(sql.replaceAll('?', `$${filterValues.length}`));
    };
    if (action) addFilter('a.action=?', action);
    if (query.actorId) addFilter('a.actor_id=?::uuid', query.actorId);
    if (targetId) addFilter('strpos(lower(a.target_id),lower(?))>0', targetId);
    if (targetType) addFilter(`(${targetTypeExpr})=?`, targetType);
    if (search) {
      addFilter(`(strpos(lower(a.action),lower(?))>0
        OR strpos(lower(a.target_id),lower(?))>0
        OR strpos(lower(a.reason),lower(?))>0
        OR strpos(lower(COALESCE(u.display_name,'')),lower(?))>0
        OR strpos(lower(COALESCE(u.email,'')),lower(?))>0)`, search);
    }
    const baseWhereSql = filterClauses.length ? `WHERE ${filterClauses.join(' AND ')}` : '';

    const listValues = [...filterValues];
    const listClauses = [...filterClauses];
    let limitOffsetSql: string;
    if (usePageMode) {
      const offset = (page - 1) * pageSize;
      listValues.push(pageSize + 1, offset);
      limitOffsetSql = `LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`;
    } else {
      if (cursor) {
        listValues.push(cursor.time, cursor.id);
        listClauses.push(`(a.created_at<$${listValues.length - 1}::timestamptz OR (a.created_at=$${listValues.length - 1}::timestamptz AND a.id>$${listValues.length}::uuid))`);
      }
      listValues.push(pageSize + 1);
      limitOffsetSql = `LIMIT $${listValues.length}`;
    }
    const listWhereSql = listClauses.length ? `WHERE ${listClauses.join(' AND ')}` : '';

    const [countRes, rowsRes, actionsRes] = await Promise.all([
      this.db.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM admin_audit a LEFT JOIN users u ON u.id=a.actor_id ${baseWhereSql}`, filterValues),
      this.db.query<AuditRow>(`SELECT a.id,a.actor_id,COALESCE(NULLIF(u.display_name,''),u.email) AS actor_name,u.email AS actor_email,
          a.action,a.target_id,(${targetTypeExpr}) AS target_type,a.reason,a.before_data,a.after_data,a.created_at,
          to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
        FROM admin_audit a LEFT JOIN users u ON u.id=a.actor_id
        ${listWhereSql}
        ORDER BY a.created_at DESC,a.id ASC
        ${limitOffsetSql}`,
      listValues),
      this.db.query<{ action: string }>('SELECT DISTINCT action FROM admin_audit ORDER BY action LIMIT 100'),
    ]);
    const totalItems = countRes.rows[0]?.total ?? 0;
    const paged = pageOf(rowsRes.rows, pageSize, scope, row => ({
      id: row.id,
      actorId: row.actor_id,
      actorName: row.actor_name ?? '',
      actorEmail: row.actor_email ?? '',
      action: row.action,
      targetId: row.target_id,
      targetType: row.target_type,
      reason: row.reason,
      beforeData: row.before_data ?? null,
      afterData: row.after_data ?? null,
      createdAt: iso(row.created_at)!,
    }));
    return {
      items: paged.items,
      nextCursor: paged.nextCursor,
      pagination: {
        page,
        pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / pageSize),
      },
      actions: actionsRes.rows.map(r => r.action),
    };
  }

  private orderSelect() {
    return `SELECT o.id,o.order_number,o.operation_kind AS kind,o.fulfillment_status,
      COALESCE(n.phone_number,o.number_snapshot) AS number,COALESCE(period.lease_id,pack.lease_id,hp.lease_id,ot.lease_id,l_init.id) AS lease_id,
      CASE WHEN o.operation_kind IN ('RENT','RENEW','HOLD_EXTEND','ADMIN_SWAP') THEN o.duration_days END AS plan_days,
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
      LEFT JOIN shops s ON s.id=${ORDER_SHOP_ID_EXPR} AND s.site_id=$1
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
      WHERE o.product_type='OWNLINE' AND o.sales_storefront_id=$1
        AND o.operation_kind IN ('RENT','RENEW','SMS_PACK','HOLD_EXTEND','ADMIN_SWAP')
        AND ($2::text IS NULL OR strpos(lower(o.order_number),lower($2))>0
          OR strpos(lower(COALESCE(n.phone_number,o.number_snapshot)),lower($2))>0
          OR strpos(lower(u.display_name),lower($2))>0 OR strpos(lower(u.email),lower($2))>0
          OR strpos(o.id::text,lower($2))>0)
        AND ($3::text IS NULL OR o.operation_kind=$3)
        AND ($4::text = 'ALL'
          OR ($4::text = 'OFFICIAL' AND (s.kind = 'OFFICIAL' OR ${ORDER_SHOP_ID_EXPR} IS NULL))
          OR ($4::text = 'AGENTS' AND ${ORDER_SHOP_ID_EXPR} IS NOT NULL AND COALESCE(s.kind, 'AGENT') <> 'OFFICIAL')
          OR ($4::text = 'SHOP' AND ${ORDER_SHOP_ID_EXPR} = $5::uuid))
        AND ($6::timestamptz IS NULL OR o.created_at<$6 OR (o.created_at=$6 AND o.id>$7::uuid))
      ORDER BY o.created_at DESC,o.id ASC LIMIT $8`,
    [this.environment.siteId, search, query.kind ?? null, shopScope.mode, shopScope.uuid, cursor?.time ?? null, cursor?.id ?? null, query.limit + 1]);
    return pageOf(rows, query.limit, scope, mapOrder);
  }

  async deliveries(rawQuery: unknown) {
    this.requireOwnline();
    const query = ownlineAdminDeliveriesQuerySchema.parse(rawQuery);
    const search = safeSearch(query.search);
    const searchDigits = search ? (search.replace(/\D/g, '') || null) : null;
    const scope = `ownline-admin-deliveries:${query.outcome ?? ''}:${search ?? ''}`;
    const cursor = cursorPosition(query.cursor, scope, deliveryIdSchema, true);
    const pageLimit = query.limit + 1;

    const mapDelivery = (row: DeliveryRow) => ({
      provider: row.provider, externalMessageId: row.external_message_id, number: row.number, outcome: row.outcome,
      buyer: row.buyer, occurredAt: iso(row.occurred_at)!, attempts: row.attempts, lastError: row.last_error,
      retryable: row.retryable,
    });

    const factRetryableSql = `COALESCE(attempt.status='FAILED' AND fact.outcome='DELIVERED'
      AND attempt.last_error='${forwardEnqueueFailed}'
      AND receipt.processing_status='CONNECTION_IMPORTED' AND NOT (receipt.normalized_payload ? 'contentPurgedAt')
      AND jsonb_typeof(receipt.normalized_payload->'sender')='string'
      AND jsonb_typeof(receipt.normalized_payload->'content')='string'
      AND jsonb_typeof(receipt.normalized_payload->'occurredAt')='string',false)`;
    const attemptRetryableSql = `COALESCE(attempt.status='FAILED'
      AND receipt.processing_status='CONNECTION_IMPORTED' AND NOT (receipt.normalized_payload ? 'contentPurgedAt')
      AND jsonb_typeof(receipt.normalized_payload->'sender')='string'
      AND jsonb_typeof(receipt.normalized_payload->'content')='string'
      AND jsonb_typeof(receipt.normalized_payload->'occurredAt')='string',false)`;

    if (query.outcome === 'DELIVERED' || query.outcome === 'NO_LEASE') {
      const { rows } = await this.db.query<DeliveryRow>(`SELECT
          fact.provider,fact.external_message_id,number.phone_number AS number,fact.outcome,
          buyer.display_name AS buyer,fact.occurred_at,
          COALESCE(attempt.attempts,0)::int AS attempts,attempt.last_error,
          ${factRetryableSql} AS retryable,
          fact.external_message_id AS id,
          to_char(fact.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
          fact.provider AS cursor_tie
        FROM ownline_message_deliveries fact
        JOIN phone_numbers number ON number.id=fact.number_id
        LEFT JOIN ownline_delivery_attempts attempt ON attempt.provider=fact.provider AND attempt.external_message_id=fact.external_message_id
        LEFT JOIN provider_message_receipts receipt ON receipt.provider=fact.provider AND receipt.external_message_id=fact.external_message_id
        LEFT JOIN ownline_leases fact_lease ON fact_lease.id=fact.lease_id
        LEFT JOIN users buyer ON buyer.id=fact_lease.user_id
        WHERE fact.outcome=$1
          AND ($2::text IS NULL OR strpos(lower(fact.external_message_id),lower($2))>0
            OR strpos(lower(number.phone_number),lower($2))>0
            OR ($3::text IS NOT NULL AND length($3)>=2
              AND strpos(regexp_replace(number.phone_number,'[^0-9]','','g'),$3)>0))
          AND ($4::timestamptz IS NULL OR fact.occurred_at<$4
            OR (fact.occurred_at=$4 AND (fact.provider>$6
              OR (fact.provider=$6 AND fact.external_message_id>$5))))
        ORDER BY fact.occurred_at DESC,fact.provider ASC,fact.external_message_id ASC
        LIMIT $7`,
      [query.outcome, search, searchDigits, cursor?.time ?? null, cursor?.id ?? null, cursor?.tie ?? null, pageLimit]);
      return pageOf(rows, query.limit, scope, mapDelivery);
    }

    if (query.outcome === 'RETRYING' || query.outcome === 'FAILED') {
      const { rows } = await this.db.query<DeliveryRow>(`WITH attempt_rows AS (
          SELECT attempt.provider,attempt.external_message_id,number.phone_number AS number,
            CASE WHEN attempt.status='RETRYING' THEN 'RETRYING' ELSE 'FAILED' END AS outcome,
            NULL::text AS buyer,
            COALESCE(message.received_at,receipt.received_at) AS occurred_at,
            attempt.attempts::int AS attempts,attempt.last_error,
            ${attemptRetryableSql} AS retryable
          FROM ownline_delivery_attempts attempt
          JOIN phone_numbers number ON number.id=attempt.number_id
          LEFT JOIN ownline_messages message ON message.provider=attempt.provider AND message.external_message_id=attempt.external_message_id
          LEFT JOIN provider_message_receipts receipt ON receipt.provider=attempt.provider AND receipt.external_message_id=attempt.external_message_id
          WHERE attempt.status=$1
            AND NOT EXISTS (SELECT 1 FROM ownline_message_deliveries f
              WHERE f.provider=attempt.provider AND f.external_message_id=attempt.external_message_id)
            AND ($2::text IS NULL OR strpos(lower(attempt.external_message_id),lower($2))>0
              OR strpos(lower(number.phone_number),lower($2))>0
              OR ($3::text IS NOT NULL AND length($3)>=2
                AND strpos(regexp_replace(number.phone_number,'[^0-9]','','g'),$3)>0))
        )
        SELECT provider,external_message_id,number,outcome,buyer,occurred_at,attempts,last_error,retryable,
          external_message_id AS id,
          to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
          provider AS cursor_tie
        FROM attempt_rows
        WHERE occurred_at IS NOT NULL
          AND ($4::timestamptz IS NULL OR occurred_at<$4
            OR (occurred_at=$4 AND (provider>$6
              OR (provider=$6 AND external_message_id>$5))))
        ORDER BY occurred_at DESC,provider ASC,external_message_id ASC
        LIMIT $7`,
      [query.outcome, search, searchDigits, cursor?.time ?? null, cursor?.id ?? null, cursor?.tie ?? null, pageLimit]);
      return pageOf(rows, query.limit, scope, mapDelivery);
    }

    // Unfiltered ("All"): bounded top-(limit+1) from deliveries + bounded top-(limit+1) from unresolved attempts,
    // avoiding a full-table UNION across both tables.
    const { rows } = await this.db.query<DeliveryRow>(`WITH fact_top AS (
        SELECT fact.provider,fact.external_message_id,number.phone_number AS number,fact.outcome,
          buyer.display_name AS buyer,fact.occurred_at,
          COALESCE(attempt.attempts,0)::int AS attempts,attempt.last_error,
          ${factRetryableSql} AS retryable
        FROM ownline_message_deliveries fact
        JOIN phone_numbers number ON number.id=fact.number_id
        LEFT JOIN ownline_delivery_attempts attempt ON attempt.provider=fact.provider AND attempt.external_message_id=fact.external_message_id
        LEFT JOIN provider_message_receipts receipt ON receipt.provider=fact.provider AND receipt.external_message_id=fact.external_message_id
        LEFT JOIN ownline_leases fact_lease ON fact_lease.id=fact.lease_id
        LEFT JOIN users buyer ON buyer.id=fact_lease.user_id
        WHERE ($1::text IS NULL OR strpos(lower(fact.external_message_id),lower($1))>0
            OR strpos(lower(number.phone_number),lower($1))>0
            OR ($2::text IS NOT NULL AND length($2)>=2
              AND strpos(regexp_replace(number.phone_number,'[^0-9]','','g'),$2)>0))
          AND ($3::timestamptz IS NULL OR fact.occurred_at<$3
            OR (fact.occurred_at=$3 AND (fact.provider>$5
              OR (fact.provider=$5 AND fact.external_message_id>$4))))
        ORDER BY fact.occurred_at DESC,fact.provider ASC,fact.external_message_id ASC
        LIMIT $6
      ), attempt_raw AS (
        SELECT attempt.provider,attempt.external_message_id,number.phone_number AS number,
          CASE WHEN attempt.status='RETRYING' THEN 'RETRYING' ELSE 'FAILED' END AS outcome,
          NULL::text AS buyer,
          COALESCE(message.received_at,receipt.received_at) AS occurred_at,
          attempt.attempts::int AS attempts,attempt.last_error,
          ${attemptRetryableSql} AS retryable
        FROM ownline_delivery_attempts attempt
        JOIN phone_numbers number ON number.id=attempt.number_id
        LEFT JOIN ownline_messages message ON message.provider=attempt.provider AND message.external_message_id=attempt.external_message_id
        LEFT JOIN provider_message_receipts receipt ON receipt.provider=attempt.provider AND receipt.external_message_id=attempt.external_message_id
        WHERE attempt.status IN ('RETRYING','FAILED')
          AND NOT EXISTS (SELECT 1 FROM ownline_message_deliveries f
            WHERE f.provider=attempt.provider AND f.external_message_id=attempt.external_message_id)
          AND ($1::text IS NULL OR strpos(lower(attempt.external_message_id),lower($1))>0
            OR strpos(lower(number.phone_number),lower($1))>0
            OR ($2::text IS NOT NULL AND length($2)>=2
              AND strpos(regexp_replace(number.phone_number,'[^0-9]','','g'),$2)>0))
      ), attempt_top AS (
        SELECT provider,external_message_id,number,outcome,buyer,occurred_at,attempts,last_error,retryable
        FROM attempt_raw
        WHERE occurred_at IS NOT NULL
          AND ($3::timestamptz IS NULL OR occurred_at<$3
            OR (occurred_at=$3 AND (provider>$5
              OR (provider=$5 AND external_message_id>$4))))
        ORDER BY occurred_at DESC,provider ASC,external_message_id ASC
        LIMIT $6
      ), combined AS (
        SELECT * FROM fact_top
        UNION ALL
        SELECT * FROM attempt_top
      )
      SELECT provider,external_message_id,number,outcome,buyer,occurred_at,attempts,last_error,retryable,
        external_message_id AS id,
        to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
        provider AS cursor_tie
      FROM combined
      ORDER BY occurred_at DESC,provider ASC,external_message_id ASC
      LIMIT $6`,
    [search, searchDigits, cursor?.time ?? null, cursor?.id ?? null, cursor?.tie ?? null, pageLimit]);
    return pageOf(rows, query.limit, scope, mapDelivery);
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
        JOIN pc_agent_identities identity ON identity.site_id=$4
          AND identity.agent_id=account.agent_id AND identity.user_id=(SELECT agent.user_id FROM agents agent WHERE agent.id=account.agent_id)
          AND identity.application_id=account.application_id AND identity.issuer=account.issuer AND identity.subject=account.subject
        WHERE account.id=$1 AND account.storefront_id=$4 AND account.provider=$2
          AND account.owner_kind='AGENT' AND account.agent_id IS NOT NULL AND NOT account.historical_only
          AND account.status='ACTIVE' AND account.auth_status='ACTIVE' AND account.access_expires_at>now()
          AND EXISTS(SELECT 1 FROM phone_numbers number WHERE number.id=$3 AND number.upstream_account_id=account.id)
        FOR SHARE OF account`, [attempt.connection_id, provider, attempt.number_id, this.environment.siteId]);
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
