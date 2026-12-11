import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  ownlineAdminInsightsUsersQuerySchema, ownlineAdminInsightsUsersSchema, ownlineAdminUserDetailSchema,
  ownlineAnalyticsInsightsQuerySchema, ownlineAnalyticsInsightsSchema,
  ownlineCohortPeopleQuerySchema, ownlineCohortPeopleSchema, analyticsTzSchema, ownlineSmsService,
  type OwnlineAdminInsightsUsers, type OwnlineAdminShopFilter, type OwnlineAdminUserDetail,
  type OwnlineAnalyticsInsights as OwnlineAnalyticsInsightsData, type OwnlineCohortPeople,
} from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { ApiFailure } from '../http.js';
import { lookupIp } from './ip-geo.js';

const uuidSchema = z.uuid();
const int = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

function internalEmails() {
  return (process.env.OWNLINE_ANALYTICS_INTERNAL_EMAILS ?? '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
}

type Row = Record<string, unknown>;
type ShopScope = { mode: 'OFFICIAL' | 'AGENTS' | 'ALL' | 'SHOP'; uuid: string | null };
function parseShopScope(shopId: OwnlineAdminShopFilter | undefined, defaultAll: boolean): ShopScope {
  const resolved: OwnlineAdminShopFilter = shopId ?? (defaultAll ? 'ALL' : 'OFFICIAL');
  if (resolved === 'OFFICIAL') return { mode: 'OFFICIAL', uuid: null };
  if (resolved === 'AGENTS') return { mode: 'AGENTS', uuid: null };
  if (resolved === 'ALL') return { mode: 'ALL', uuid: null };
  return { mode: 'SHOP', uuid: resolved };
}

const usersBaseCte = String.raw`WITH params AS (
  SELECT COALESCE($1::text, 'exclude') AS internal, COALESCE($2::text[], '{}') AS internal_emails,
    COALESCE($3::text, 'Asia/Shanghai') AS tz,
    COALESCE($4::text, 'ALL') AS shop_mode, $5::uuid AS shop_uuid
),
internal_users AS (
  SELECT u.id FROM users u CROSS JOIN params p
  WHERE u.role <> 'USER' OR u.is_demo OR lower(u.email) = ANY(p.internal_emails)
),
lease_sms AS (
  SELECT d.lease_id, count(*)::int AS sms_count,
    count(*) FILTER (WHERE m.code IS NOT NULL)::int AS code_count,
    max(d.occurred_at) AS last_sms_at
  FROM ownline_message_deliveries d
  JOIN ownline_messages m ON m.id = d.message_id
  WHERE d.outcome = 'DELIVERED' AND d.lease_id IS NOT NULL
  GROUP BY d.lease_id
),
lease_agg AS (
  SELECT l.user_id,
    count(*) FILTER (WHERE l.status IN ('ACTIVE', 'HELD') AND l.hold_until > now())::int AS active_leases,
    count(*)::int AS total_leases,
    count(*) FILTER (WHERE COALESCE(ls.sms_count, 0) > 0)::int AS used_leases,
    COALESCE(sum(ls.sms_count), 0)::int AS sms_total,
    COALESCE(sum(ls.code_count), 0)::int AS code_total,
    bool_or(l.status IN ('ACTIVE', 'HELD') AND l.expires_at > now() AND l.expires_at <= now() + interval '3 days') AS expiring_soon,
    bool_or(l.status = 'ACTIVE' AND l.expires_at > now() AND l.started_at < now() - interval '24 hours' AND COALESCE(ls.sms_count, 0) = 0) AS zero_sms_active,
    max(ls.last_sms_at) AS last_sms_at
  FROM ownline_leases l
  LEFT JOIN lease_sms ls ON ls.lease_id = l.id
  GROUP BY l.user_id
),
order_agg AS (
  SELECT o.user_id,
    COALESCE(sum(o.total_points), 0)::bigint AS total_spend,
    count(*) FILTER (WHERE o.operation_kind = 'RENEW')::int AS renewals,
    bool_or(COALESCE(o.request_payload->>'kind', '') = 'TRIAL') AS trial_claimed,
    bool_or(o.total_points > 0) AS has_paid_order
  FROM orders o
  WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline' AND o.fulfillment_status = 'COMPLETED'
  GROUP BY o.user_id
),
otp_agg AS (
  SELECT user_id, count(*)::int AS otp_orders FROM ownline_otp_orders GROUP BY user_id
),
recharge_agg AS (
  SELECT user_id, COALESCE(sum(amount_minor), 0)::bigint AS cash_recharged
  FROM recharge_orders
  WHERE sales_storefront_id = 'ownline' AND status = 'SUCCEEDED'
  GROUP BY user_id
),
event_agg AS (
  SELECT e.user_id,
    bool_or(e.channel = 'web') AS has_web,
    bool_or(e.channel = 'app') AS has_app,
    count(DISTINCT (e.created_at AT TIME ZONE p.tz)::date) FILTER (WHERE e.created_at >= now() - interval '7 days')::int AS active_days_7d,
    count(DISTINCT (e.created_at AT TIME ZONE p.tz)::date) FILTER (WHERE e.created_at >= now() - interval '30 days')::int AS active_days_30d,
    max(e.created_at) AS last_active_at,
    (array_agg(e.channel ORDER BY e.created_at DESC, e.id DESC))[1] AS last_active_channel,
    (array_agg(e.app_version ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.channel = 'app' AND e.app_version IS NOT NULL))[1] AS app_version,
    (array_agg(e.device ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.channel = 'app' AND e.device IS NOT NULL))[1] AS app_maker,
    (array_agg((e.props->>'notify')::boolean ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.channel = 'app' AND e.event = 'app_open' AND e.props ? 'notify'))[1] AS notify_on,
    (array_agg((e.props->>'battery')::boolean ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.channel = 'app' AND e.event = 'app_open' AND e.props ? 'battery'))[1] AS battery_exempt,
    (array_agg(host(e.ip) ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.ip IS NOT NULL))[1] AS last_ip,
    (array_agg(e.country ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.country IS NOT NULL))[1] AS last_country,
    (array_agg(
      CASE
        WHEN NULLIF(e.first_source->>'utm_source', '') IS NOT NULL THEN 'utm:' || lower(e.first_source->>'utm_source')
        WHEN NULLIF(e.first_source->>'invite', '') IS NOT NULL THEN 'invite:' || upper(e.first_source->>'invite')
        WHEN NULLIF(e.first_source->>'shop_host', '') IS NOT NULL THEN 'shop:' || lower(e.first_source->>'shop_host')
        WHEN COALESCE(NULLIF(e.first_source->>'ref_host', ''), NULLIF(e.referrer_host, '')) IS NOT NULL
          THEN 'ref:' || lower(COALESCE(NULLIF(e.first_source->>'ref_host', ''), NULLIF(e.referrer_host, '')))
        WHEN e.first_source IS NOT NULL THEN 'direct'
        ELSE NULL END
      ORDER BY e.created_at, e.id) FILTER (WHERE e.first_source IS NOT NULL OR e.referrer_host IS NOT NULL))[1] AS source
  FROM ownline_analytics_events e CROSS JOIN params p
  WHERE e.user_id IS NOT NULL
  GROUP BY e.user_id
),
enriched AS (
  SELECT u.id, u.public_no, u.email, u.display_name, u.account_status, u.shop_id,
    CASE WHEN u.shop_id IS NULL THEN '官方店铺' ELSE COALESCE(NULLIF(sp.name, ''), sa.name, '代理店铺') END AS shop_name,
    (u.id IN (SELECT id FROM internal_users)) AS is_internal,
    u.created_at,
    COALESCE(w.available_points, 0)::int AS balance,
    COALESCE(b.bonus_points, 0)::int AS bonus_balance,
    COALESCE(r.cash_recharged, 0)::bigint AS cash_recharged,
    COALESCE(o.total_spend, 0)::bigint AS total_spend,
    COALESCE(l.active_leases, 0)::int AS active_leases,
    COALESCE(l.total_leases, 0)::int AS total_leases,
    COALESCE(l.used_leases, 0)::int AS used_leases,
    COALESCE(l.sms_total, 0)::int AS sms_total,
    COALESCE(l.code_total, 0)::int AS code_total,
    COALESCE(o.renewals, 0)::int AS renewals,
    COALESCE(otp.otp_orders, 0)::int AS otp_orders,
    COALESCE(o.trial_claimed, false) AS trial_claimed,
    COALESCE(o.has_paid_order, false) AS has_paid_order,
    COALESCE(l.expiring_soon, false) AS expiring_soon,
    COALESCE(l.zero_sms_active, false) AS zero_sms_active,
    CASE WHEN COALESCE(ev.has_web, false) AND COALESCE(ev.has_app, false) THEN 'both'
      WHEN COALESCE(ev.has_app, false) THEN 'app'
      WHEN COALESCE(ev.has_web, false) THEN 'web'
      ELSE 'none' END AS channels,
    ev.app_version, ev.app_maker, ev.notify_on, ev.battery_exempt,
    COALESCE(ev.active_days_7d, 0)::int AS active_days_7d,
    COALESCE(ev.active_days_30d, 0)::int AS active_days_30d,
    GREATEST(ev.last_active_at, l.last_sms_at) AS last_active_at,
    ev.last_active_channel, ev.source, ev.last_ip, ev.last_country
  FROM users u
  LEFT JOIN point_accounts w ON w.user_id = u.id
  LEFT JOIN ownline_bonus_balances b ON b.user_id = u.id
  LEFT JOIN shops ss ON ss.id = u.shop_id AND ss.site_id = 'ownline'
  LEFT JOIN agents sa ON sa.id = ss.agent_id
  LEFT JOIN ownline_shop_profiles sp ON sp.shop_id = ss.id
  LEFT JOIN lease_agg l ON l.user_id = u.id
  LEFT JOIN order_agg o ON o.user_id = u.id
  LEFT JOIN otp_agg otp ON otp.user_id = u.id
  LEFT JOIN recharge_agg r ON r.user_id = u.id
  LEFT JOIN event_agg ev ON ev.user_id = u.id
  WHERE u.auth_kind = 'LOCAL'
),
scoped_users AS (
  SELECT e.* FROM enriched e CROSS JOIN params p
  WHERE (p.internal = 'include' OR NOT e.is_internal)
    AND (
      p.shop_mode = 'ALL'
      OR (p.shop_mode = 'OFFICIAL' AND e.shop_id IS NULL)
      OR (p.shop_mode = 'AGENTS' AND e.shop_id IS NOT NULL)
      OR (p.shop_mode = 'SHOP' AND e.shop_id = p.shop_uuid)
    )
)`;

function mapUserItem(row: Row) {
  return {
    id: String(row.id),
    publicNo: `U${row.public_no}`,
    email: String(row.email),
    displayName: String(row.display_name),
    status: String(row.account_status),
    accountStatus: String(row.account_status),
    shopId: row.shop_id ? String(row.shop_id) : null,
    shopName: String(row.shop_name),
    internal: Boolean(row.is_internal),
    createdAt: iso(row.created_at)!,
    balance: int(row.balance),
    bonusBalance: int(row.bonus_balance),
    cashRecharged: int(row.cash_recharged),
    totalSpend: int(row.total_spend),
    activeLeases: int(row.active_leases),
    totalLeases: int(row.total_leases),
    usedLeases: int(row.used_leases),
    smsTotal: int(row.sms_total),
    codeTotal: int(row.code_total),
    renewals: int(row.renewals),
    otpOrders: int(row.otp_orders),
    trialClaimed: Boolean(row.trial_claimed),
    channels: String(row.channels) as 'web' | 'app' | 'both' | 'none',
    appVersion: row.app_version ? String(row.app_version) : null,
    appMaker: row.app_maker ? String(row.app_maker) : null,
    notifyOn: row.notify_on === null || row.notify_on === undefined ? null : Boolean(row.notify_on),
    activeDays7d: int(row.active_days_7d),
    activeDays30d: int(row.active_days_30d),
    lastActiveAt: iso(row.last_active_at),
    lastActiveChannel: row.last_active_channel === 'web' || row.last_active_channel === 'app' ? row.last_active_channel : null,
    source: row.source ? String(row.source) : null,
  };
}

/**
 * User 360° insights, cohort retention matrix, lease renewal rate, number utilization and OTP platform analytics.
 * Combines business fact tables (leases, deliveries, messages, quotas, orders, OTP) with 074/076 event tables.
 */
@Injectable()
export class OwnlineAnalyticsInsights {
  constructor(private readonly db: Database) {}

  private async validateShopScope(shopId: OwnlineAdminShopFilter | undefined, defaultAll: boolean): Promise<ShopScope> {
    const scope = parseShopScope(shopId, defaultAll);
    if (scope.mode === 'SHOP' && scope.uuid) {
      const { rows: [shop] } = await this.db.query<{ kind: string }>(
        "SELECT kind FROM shops WHERE id=$1 AND site_id='ownline'", [scope.uuid]);
      if (!shop) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
      if (shop.kind === 'OFFICIAL') return { mode: 'OFFICIAL', uuid: null };
    }
    return scope;
  }

  async users(rawQuery: unknown): Promise<OwnlineAdminInsightsUsers> {
    const query = ownlineAdminInsightsUsersQuerySchema.parse(rawQuery);
    const shopScope = await this.validateShopScope(query.shopId, true);
    const search = query.search?.trim() || null;
    const publicSearch = search && /^u?\d+$/i.test(search) ? search.replace(/^u/i, '') : null;

    const orderBy = query.sort === 'spend' ? 'total_spend DESC, cash_recharged DESC, created_at DESC'
      : query.sort === 'joined' ? 'created_at DESC'
        : query.sort === 'leases' ? 'active_leases DESC, total_leases DESC, last_active_at DESC NULLS LAST'
          : query.sort === 'sms' ? 'sms_total DESC, last_active_at DESC NULLS LAST'
            : 'last_active_at DESC NULLS LAST, created_at DESC';

    const segmentFilter = query.segment === 'active_lease' ? 'active_leases > 0'
      : query.segment === 'zero_sms_lease' ? 'zero_sms_active'
        : query.segment === 'trial_unpaid' ? 'trial_claimed AND NOT has_paid_order'
          : query.segment === 'has_balance' ? 'balance > 0'
            : query.segment === 'active_7d' ? 'active_days_7d > 0'
              : query.segment === 'has_app' ? "channels IN ('app', 'both')"
                : query.segment === 'expiring_soon' ? 'expiring_soon'
                  : query.segment === 'disabled' ? "account_status = 'DISABLED'"
                    : 'true';

    const summarySql = `${usersBaseCte}
      SELECT count(*)::int AS total_users,
        count(*) FILTER (WHERE active_days_7d > 0)::int AS active_7d_users,
        count(*) FILTER (WHERE active_leases > 0)::int AS users_with_active_lease,
        count(*) FILTER (WHERE cash_recharged > 0 OR total_spend > 0)::int AS paid_users,
        count(*) FILTER (WHERE channels IN ('app', 'both'))::int AS app_users,
        COALESCE(sum(balance), 0)::bigint AS total_balance,
        COALESCE(sum(cash_recharged), 0)::bigint AS total_cash_recharged,
        COALESCE(sum(total_spend), 0)::bigint AS total_spend
      FROM scoped_users`;

    const listSql = `${usersBaseCte},
      filtered AS (
        SELECT * FROM scoped_users
        WHERE (${segmentFilter})
          AND ($6::text IS NULL OR strpos(lower(email), lower($6)) > 0
            OR strpos(lower(display_name), lower($6)) > 0
            OR strpos(id::text, lower($6)) > 0
            OR ($7::text IS NOT NULL AND strpos(public_no::text, $7) > 0))
      )
      SELECT *, count(*) OVER ()::int AS filtered_total
      FROM filtered
      ORDER BY ${orderBy}
      LIMIT $8 OFFSET $9`;

    const baseValues = [query.internal, internalEmails(), query.tz, shopScope.mode, shopScope.uuid];
    const [summaryRes, listRes] = await Promise.all([
      this.db.query<Row>(summarySql, baseValues),
      this.db.query<Row>(listSql, [...baseValues, search, publicSearch, query.limit, query.offset]),
    ]);
    const s = summaryRes.rows[0] ?? {};
    return ownlineAdminInsightsUsersSchema.parse({
      summary: {
        totalUsers: int(s.total_users),
        active7dUsers: int(s.active_7d_users),
        usersWithActiveLease: int(s.users_with_active_lease),
        paidUsers: int(s.paid_users),
        appUsers: int(s.app_users),
        totalBalance: int(s.total_balance),
        totalCashRecharged: int(s.total_cash_recharged),
        totalSpend: int(s.total_spend),
      },
      total: int(listRes.rows[0]?.filtered_total),
      items: listRes.rows.map(mapUserItem),
    });
  }

  async userDetail(rawUserId: string, rawTz?: unknown): Promise<OwnlineAdminUserDetail> {
    const userId = uuidSchema.parse(rawUserId);
    const tz = analyticsTzSchema.parse(rawTz);

    const userSql = String.raw`WITH params AS (
        SELECT $1::uuid AS user_id, COALESCE($2::text[], '{}') AS internal_emails,
          COALESCE($3::text, 'Asia/Shanghai') AS tz
      ),
      target_user AS (
        SELECT u.id, u.public_no, u.email, u.display_name, u.account_status, u.shop_id, u.created_at,
          (u.role <> 'USER' OR u.is_demo OR lower(u.email) = ANY(p.internal_emails)) AS is_internal
        FROM users u CROSS JOIN params p
        WHERE u.id = p.user_id AND u.auth_kind = 'LOCAL'
      ),
      lease_sms AS (
        SELECT d.lease_id, count(*)::int AS sms_count,
          count(*) FILTER (WHERE m.code IS NOT NULL)::int AS code_count,
          max(d.occurred_at) AS last_sms_at
        FROM ownline_leases l
        JOIN ownline_message_deliveries d ON d.lease_id = l.id AND d.outcome = 'DELIVERED'
        JOIN ownline_messages m ON m.id = d.message_id
        WHERE l.user_id = $1::uuid
        GROUP BY d.lease_id
      ),
      lease_agg AS (
        SELECT l.user_id,
          count(*) FILTER (WHERE l.status IN ('ACTIVE', 'HELD') AND l.hold_until > now())::int AS active_leases,
          count(*)::int AS total_leases,
          count(*) FILTER (WHERE COALESCE(ls.sms_count, 0) > 0)::int AS used_leases,
          COALESCE(sum(ls.sms_count), 0)::int AS sms_total,
          COALESCE(sum(ls.code_count), 0)::int AS code_total,
          bool_or(l.status IN ('ACTIVE', 'HELD') AND l.expires_at > now() AND l.expires_at <= now() + interval '3 days') AS expiring_soon,
          bool_or(l.status = 'ACTIVE' AND l.expires_at > now() AND l.started_at < now() - interval '24 hours' AND COALESCE(ls.sms_count, 0) = 0) AS zero_sms_active,
          max(ls.last_sms_at) AS last_sms_at
        FROM ownline_leases l
        LEFT JOIN lease_sms ls ON ls.lease_id = l.id
        WHERE l.user_id = $1::uuid
        GROUP BY l.user_id
      ),
      order_agg AS (
        SELECT o.user_id,
          COALESCE(sum(o.total_points), 0)::bigint AS total_spend,
          count(*) FILTER (WHERE o.operation_kind = 'RENEW')::int AS renewals,
          bool_or(COALESCE(o.request_payload->>'kind', '') = 'TRIAL') AS trial_claimed,
          bool_or(o.total_points > 0) AS has_paid_order
        FROM orders o
        WHERE o.user_id = $1::uuid AND o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline' AND o.fulfillment_status = 'COMPLETED'
        GROUP BY o.user_id
      ),
      otp_agg AS (
        SELECT user_id, count(*)::int AS otp_orders FROM ownline_otp_orders WHERE user_id = $1::uuid GROUP BY user_id
      ),
      recharge_agg AS (
        SELECT user_id, COALESCE(sum(amount_minor), 0)::bigint AS cash_recharged
        FROM recharge_orders
        WHERE user_id = $1::uuid AND sales_storefront_id = 'ownline' AND status = 'SUCCEEDED'
        GROUP BY user_id
      ),
      event_agg AS (
        SELECT e.user_id,
          bool_or(e.channel = 'web') AS has_web,
          bool_or(e.channel = 'app') AS has_app,
          count(DISTINCT (e.created_at AT TIME ZONE p.tz)::date) FILTER (WHERE e.created_at >= now() - interval '7 days')::int AS active_days_7d,
          count(DISTINCT (e.created_at AT TIME ZONE p.tz)::date) FILTER (WHERE e.created_at >= now() - interval '30 days')::int AS active_days_30d,
          max(e.created_at) AS last_active_at,
          (array_agg(e.channel ORDER BY e.created_at DESC, e.id DESC))[1] AS last_active_channel,
          (array_agg(e.app_version ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.channel = 'app' AND e.app_version IS NOT NULL))[1] AS app_version,
          (array_agg(e.device ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.channel = 'app' AND e.device IS NOT NULL))[1] AS app_maker,
          (array_agg((e.props->>'notify')::boolean ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.channel = 'app' AND e.event = 'app_open' AND e.props ? 'notify'))[1] AS notify_on,
          (array_agg((e.props->>'battery')::boolean ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.channel = 'app' AND e.event = 'app_open' AND e.props ? 'battery'))[1] AS battery_exempt,
          (array_agg(host(e.ip) ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.ip IS NOT NULL))[1] AS last_ip,
          (array_agg(e.country ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE e.country IS NOT NULL))[1] AS last_country,
          (array_agg(
            CASE
              WHEN NULLIF(e.first_source->>'utm_source', '') IS NOT NULL THEN 'utm:' || lower(e.first_source->>'utm_source')
              WHEN NULLIF(e.first_source->>'invite', '') IS NOT NULL THEN 'invite:' || upper(e.first_source->>'invite')
              WHEN NULLIF(e.first_source->>'shop_host', '') IS NOT NULL THEN 'shop:' || lower(e.first_source->>'shop_host')
              WHEN COALESCE(NULLIF(e.first_source->>'ref_host', ''), NULLIF(e.referrer_host, '')) IS NOT NULL
                THEN 'ref:' || lower(COALESCE(NULLIF(e.first_source->>'ref_host', ''), NULLIF(e.referrer_host, '')))
              WHEN e.first_source IS NOT NULL THEN 'direct'
              ELSE NULL END
            ORDER BY e.created_at, e.id) FILTER (WHERE e.first_source IS NOT NULL OR e.referrer_host IS NOT NULL))[1] AS source
        FROM ownline_analytics_events e CROSS JOIN params p
        WHERE e.user_id = $1::uuid
        GROUP BY e.user_id
      )
      SELECT u.id, u.public_no, u.email, u.display_name, u.account_status, u.shop_id,
        CASE WHEN u.shop_id IS NULL THEN '官方店铺' ELSE COALESCE(NULLIF(sp.name, ''), sa.name, '代理店铺') END AS shop_name,
        u.is_internal,
        u.created_at,
        COALESCE(w.available_points, 0)::int AS balance,
        COALESCE(b.bonus_points, 0)::int AS bonus_balance,
        COALESCE(r.cash_recharged, 0)::bigint AS cash_recharged,
        COALESCE(o.total_spend, 0)::bigint AS total_spend,
        COALESCE(l.active_leases, 0)::int AS active_leases,
        COALESCE(l.total_leases, 0)::int AS total_leases,
        COALESCE(l.used_leases, 0)::int AS used_leases,
        COALESCE(l.sms_total, 0)::int AS sms_total,
        COALESCE(l.code_total, 0)::int AS code_total,
        COALESCE(o.renewals, 0)::int AS renewals,
        COALESCE(otp.otp_orders, 0)::int AS otp_orders,
        COALESCE(o.trial_claimed, false) AS trial_claimed,
        COALESCE(o.has_paid_order, false) AS has_paid_order,
        COALESCE(l.expiring_soon, false) AS expiring_soon,
        COALESCE(l.zero_sms_active, false) AS zero_sms_active,
        CASE WHEN COALESCE(ev.has_web, false) AND COALESCE(ev.has_app, false) THEN 'both'
          WHEN COALESCE(ev.has_app, false) THEN 'app'
          WHEN COALESCE(ev.has_web, false) THEN 'web'
          ELSE 'none' END AS channels,
        ev.app_version, ev.app_maker, ev.notify_on, ev.battery_exempt,
        COALESCE(ev.active_days_7d, 0)::int AS active_days_7d,
        COALESCE(ev.active_days_30d, 0)::int AS active_days_30d,
        GREATEST(ev.last_active_at, l.last_sms_at) AS last_active_at,
        ev.last_active_channel, ev.source, ev.last_ip, ev.last_country
      FROM target_user u
      LEFT JOIN point_accounts w ON w.user_id = u.id
      LEFT JOIN ownline_bonus_balances b ON b.user_id = u.id
      LEFT JOIN shops ss ON ss.id = u.shop_id AND ss.site_id = 'ownline'
      LEFT JOIN agents sa ON sa.id = ss.agent_id
      LEFT JOIN ownline_shop_profiles sp ON sp.shop_id = ss.id
      LEFT JOIN lease_agg l ON l.user_id = u.id
      LEFT JOIN order_agg o ON o.user_id = u.id
      LEFT JOIN otp_agg otp ON otp.user_id = u.id
      LEFT JOIN recharge_agg r ON r.user_id = u.id
      LEFT JOIN event_agg ev ON ev.user_id = u.id`;

    const calendarSql = `WITH days AS (
        SELECT generate_series(
          ((now() AT TIME ZONE $2)::date - 29),
          (now() AT TIME ZONE $2)::date,
          interval '1 day'
        )::date AS day
      ),
      ev AS (
        SELECT (created_at AT TIME ZONE $2)::date AS day,
          bool_or(channel = 'web') AS web,
          bool_or(channel = 'app') AS app
        FROM ownline_analytics_events
        WHERE user_id = $1::uuid AND created_at >= now() - interval '32 days'
        GROUP BY 1
      ),
      sms AS (
        SELECT (d.occurred_at AT TIME ZONE $2)::date AS day, count(*)::int AS cnt
        FROM ownline_message_deliveries d
        JOIN ownline_leases l ON l.id = d.lease_id
        WHERE l.user_id = $1::uuid AND d.outcome = 'DELIVERED' AND d.occurred_at >= now() - interval '32 days'
        GROUP BY 1
      ),
      ord AS (
        SELECT (created_at AT TIME ZONE $2)::date AS day, count(*)::int AS cnt
        FROM orders
        WHERE user_id = $1::uuid AND product_type = 'OWNLINE' AND sales_storefront_id = 'ownline'
          AND fulfillment_status = 'COMPLETED' AND created_at >= now() - interval '32 days'
        GROUP BY 1
      )
      SELECT d.day::text AS day, COALESCE(ev.web, false) AS web, COALESCE(ev.app, false) AS app,
        COALESCE(sms.cnt, 0)::int AS sms, COALESCE(ord.cnt, 0)::int AS orders
      FROM days d
      LEFT JOIN ev ON ev.day = d.day
      LEFT JOIN sms ON sms.day = d.day
      LEFT JOIN ord ON ord.day = d.day
      ORDER BY d.day`;

    const leasesSql = `WITH renew_counts AS (
        SELECT p.lease_id, GREATEST(count(*) - 1, 0)::int AS renewals
        FROM ownline_lease_periods p
        WHERE p.user_id = $1::uuid
        GROUP BY p.lease_id
      ),
      sms_stats AS (
        SELECT d.lease_id, count(*)::int AS sms_count,
          count(*) FILTER (WHERE m.code IS NOT NULL)::int AS code_count,
          count(*) FILTER (WHERE d.occurred_at >= now() - interval '7 days')::int AS sms_7d,
          max(d.occurred_at) AS last_sms_at
        FROM ownline_message_deliveries d
        JOIN ownline_messages m ON m.id = d.message_id
        JOIN ownline_leases l ON l.id = d.lease_id
        WHERE l.user_id = $1::uuid AND d.outcome = 'DELIVERED'
        GROUP BY d.lease_id
      ),
      app_usage AS (
        SELECT props->>'lease_id' AS lease_id_text,
          count(*) FILTER (WHERE event = 'number_copy')::int AS number_copies,
          count(*) FILTER (WHERE event = 'code_copy' AND COALESCE(props->>'demo', 'false') <> 'true')::int AS code_copies
        FROM ownline_analytics_events
        WHERE user_id = $1::uuid AND channel = 'app' AND props ? 'lease_id'
        GROUP BY 1
      )
      SELECT l.id, n.phone_number, substring(n.phone_number FROM 3 FOR 3) AS area, l.status,
        COALESCE(o.request_payload->>'kind', '') = 'TRIAL' AS is_trial,
        l.started_at, l.expires_at, l.hold_until,
        COALESCE(rc.renewals, 0)::int AS renewals,
        COALESCE(ss.sms_count, 0)::int AS sms_count,
        COALESCE(ss.code_count, 0)::int AS code_count,
        COALESCE(ss.sms_7d, 0)::int AS sms_7d,
        ss.last_sms_at,
        q.total AS quota_total,
        CASE WHEN q.total IS NOT NULL AND q.remaining IS NOT NULL THEN GREATEST(q.total - q.remaining, 0) ELSE NULL END AS quota_used,
        COALESCE(au.number_copies, 0)::int AS app_number_copies,
        COALESCE(au.code_copies, 0)::int AS app_code_copies
      FROM ownline_leases l
      JOIN phone_numbers n ON n.id = l.number_id
      JOIN orders o ON o.id = l.initial_order_id
      LEFT JOIN renew_counts rc ON rc.lease_id = l.id
      LEFT JOIN sms_stats ss ON ss.lease_id = l.id
      LEFT JOIN ownline_quota_snapshots q ON q.number_id = l.number_id
      LEFT JOIN app_usage au ON au.lease_id_text = l.id::text
      WHERE l.user_id = $1::uuid
      ORDER BY (l.status = 'ACTIVE' AND l.expires_at > now()) DESC, l.started_at DESC LIMIT 100`;

    const leaseBodiesSql = `SELECT d.lease_id, m.body
      FROM ownline_message_deliveries d
      JOIN ownline_messages m ON m.id = d.message_id
      JOIN ownline_leases l ON l.id = d.lease_id
      WHERE l.user_id = $1::uuid AND d.outcome = 'DELIVERED'
      ORDER BY d.occurred_at DESC LIMIT 500`;

    const otpSql = `SELECT count(*)::int AS total,
        count(*) FILTER (WHERE o.status = 'SUCCESS')::int AS received,
        count(*) FILTER (WHERE o.status = 'FAILED')::int AS failed,
        count(*) FILTER (WHERE o.status = 'WAITING')::int AS waiting,
        COALESCE(sum(ord.total_points) FILTER (WHERE o.status = 'SUCCESS'), 0)::bigint AS spent
      FROM ownline_otp_orders o
      JOIN orders ord ON ord.id = o.order_id
      WHERE o.user_id = $1::uuid`;

    const rechargeSql = `SELECT count(*)::int AS total_count,
        count(*) FILTER (WHERE status = 'SUCCEEDED')::int AS paid_count,
        COALESCE(sum(amount_minor) FILTER (WHERE status = 'SUCCEEDED'), 0)::bigint AS paid_amount,
        count(*) FILTER (WHERE payment_method = 'STRIPE')::int AS stripe_count,
        count(*) FILTER (WHERE payment_method = 'STRIPE' AND status = 'SUCCEEDED')::int AS stripe_paid,
        count(*) FILTER (WHERE payment_method = 'EPUSDT')::int AS epusdt_count,
        count(*) FILTER (WHERE payment_method = 'EPUSDT' AND status = 'SUCCEEDED')::int AS epusdt_paid
      FROM recharge_orders
      WHERE user_id = $1::uuid AND sales_storefront_id = 'ownline'`;

    const timelineSql = `SELECT created_at, channel, source_kind, event,
        COALESCE(page, props->>'screen') AS page, device, props, host(ip) AS ip, country
      FROM ownline_analytics_events
      WHERE user_id = $1::uuid
      ORDER BY created_at DESC, id DESC LIMIT 200`;

    const [userRes, calendarRes, leasesRes, bodiesRes, otpRes, rechargeRes, timelineRes] = await Promise.all([
      this.db.query<Row>(userSql, [userId, internalEmails(), tz]),
      this.db.query<Row>(calendarSql, [userId, tz]),
      this.db.query<Row>(leasesSql, [userId]),
      this.db.query<{ lease_id: string; body: string }>(leaseBodiesSql, [userId]),
      this.db.query<Row>(otpSql, [userId]),
      this.db.query<Row>(rechargeSql, [userId]),
      this.db.query<Row>(timelineSql, [userId]),
    ]);

    const u = userRes.rows[0];
    if (!u) throw new ApiFailure(404, 'USER_NOT_FOUND', 'User not found');

    const serviceMap = new Map<string, Map<string, number>>();
    for (const row of bodiesRes.rows) {
      const svc = ownlineSmsService(row.body) ?? 'Other';
      let counts = serviceMap.get(row.lease_id);
      if (!counts) { counts = new Map(); serviceMap.set(row.lease_id, counts); }
      counts.set(svc, (counts.get(svc) ?? 0) + 1);
    }

    const nowMs = Date.now();
    const leases = leasesRes.rows.map(row => {
      const id = String(row.id);
      const status = String(row.status);
      const expiresAt = iso(row.expires_at)!;
      const startedAt = iso(row.started_at)!;
      const smsCount = int(row.sms_count);
      const sms7d = int(row.sms_7d);
      const quotaTotal = row.quota_total === null || row.quota_total === undefined ? null : int(row.quota_total);
      const quotaUsed = row.quota_used === null || row.quota_used === undefined ? null : int(row.quota_used);
      const active = status === 'ACTIVE' && Date.parse(expiresAt) > nowMs;
      const quotaLow = active && quotaTotal !== null && quotaTotal > 0 && quotaUsed !== null && (quotaTotal - quotaUsed) / quotaTotal <= 0.2;
      const health: 'active' | 'low' | 'zero_sms' | 'quota_low' | 'ended' = !active ? 'ended'
        : quotaLow ? 'quota_low'
          : smsCount === 0 ? 'zero_sms'
            : sms7d > 0 ? 'active' : 'low';
      const topServices = [...(serviceMap.get(id)?.entries() ?? [])]
        .sort((a, b) => b[1] - a[1]).slice(0, 5).map(([service, count]) => ({ service, count }));
      return {
        id, number: String(row.phone_number), area: row.area ? String(row.area) : null, status,
        isTrial: Boolean(row.is_trial), startedAt, expiresAt, holdUntil: iso(row.hold_until)!,
        renewals: int(row.renewals), smsCount, codeCount: int(row.code_count), sms7d,
        lastSmsAt: iso(row.last_sms_at), quotaUsed, quotaTotal,
        appNumberCopies: int(row.app_number_copies), appCodeCopies: int(row.app_code_copies),
        topServices, health,
      };
    });

    const lastIp = u.last_ip ? String(u.last_ip) : null;
    const otp = otpRes.rows[0] ?? {};
    const rec = rechargeRes.rows[0] ?? {};

    return ownlineAdminUserDetailSchema.parse({
      user: {
        ...mapUserItem(u),
        batteryExempt: u.battery_exempt === null || u.battery_exempt === undefined ? null : Boolean(u.battery_exempt),
        lastIp, lastCountry: u.last_country ? String(u.last_country) : null, lastGeo: lookupIp(lastIp),
      },
      dailyActivity: calendarRes.rows.map(row => ({
        day: String(row.day), web: Boolean(row.web), app: Boolean(row.app), sms: int(row.sms), orders: int(row.orders),
      })),
      leases,
      otpSummary: {
        total: int(otp.total), received: int(otp.received), failed: int(otp.failed),
        waiting: int(otp.waiting), spent: int(otp.spent),
      },
      rechargeSummary: {
        totalCount: int(rec.total_count), paidCount: int(rec.paid_count), paidAmount: int(rec.paid_amount),
        stripeCount: int(rec.stripe_count), stripePaid: int(rec.stripe_paid),
        epusdtCount: int(rec.epusdt_count), epusdtPaid: int(rec.epusdt_paid),
      },
      timeline: timelineRes.rows.map(row => {
        const ip = row.ip ? String(row.ip) : null;
        return {
          at: iso(row.created_at)!,
          channel: row.channel === 'app' ? 'app' : 'web',
          kind: row.source_kind ? String(row.source_kind) : null,
          event: String(row.event),
          page: row.page ? String(row.page) : null,
          device: row.device ? String(row.device) : null,
          props: (row.props && typeof row.props === 'object' ? row.props : {}) as Record<string, unknown>,
          ip, country: row.country ? String(row.country) : null, geo: lookupIp(ip),
        };
      }),
    });
  }

  /** Cohort retention matrix, lease renewal rate, number utilization, and OTP platform analytics. */
  async insights(rawQuery: unknown): Promise<OwnlineAnalyticsInsightsData> {
    const query = ownlineAnalyticsInsightsQuerySchema.parse(rawQuery);
    const shopScope = await this.validateShopScope(query.shopId, false);
    const emails = internalEmails();

    const cohortSql = this.buildCohortSql(query.cohortBy, query.metric);

    const renewalSql = `WITH internal_users AS (
        SELECT u.id FROM users u WHERE u.role <> 'USER' OR u.is_demo OR lower(u.email) = ANY($2::text[])
      ),
      base_leases AS (
        SELECT l.id, l.user_id, l.started_at, init.duration_days,
          (l.started_at + init.duration_days * interval '1 day') AS initial_end,
          EXISTS (SELECT 1 FROM orders r WHERE r.user_id = l.user_id AND r.target_number_id = l.number_id
            AND r.operation_kind = 'RENEW' AND r.fulfillment_status = 'COMPLETED'
            AND r.created_at >= l.started_at) AS renewed,
          EXISTS (SELECT 1 FROM orders h WHERE h.user_id = l.user_id AND h.target_number_id = l.number_id
            AND h.operation_kind = 'HOLD_EXTEND' AND h.fulfillment_status = 'COMPLETED'
            AND h.created_at >= l.started_at) AS held_only,
          EXISTS (SELECT 1 FROM ownline_message_deliveries d WHERE d.lease_id = l.id AND d.outcome = 'DELIVERED') AS has_sms,
          CASE WHEN init.duration_days <= 10 THEN '1-10'
            WHEN init.duration_days <= 20 THEN '11-20'
            WHEN init.duration_days <= 30 THEN '21-30'
            ELSE '31+' END AS tier
        FROM ownline_leases l
        JOIN orders init ON init.id = l.initial_order_id
        JOIN users u ON u.id = l.user_id
        WHERE COALESCE(init.request_payload->>'kind', '') <> 'TRIAL'
          AND ($1::text = 'include' OR l.user_id NOT IN (SELECT id FROM internal_users))
          AND ($3::text = 'ALL'
            OR ($3::text = 'OFFICIAL' AND u.shop_id IS NULL)
            OR ($3::text = 'AGENTS' AND u.shop_id IS NOT NULL)
            OR ($3::text = 'SHOP' AND u.shop_id = $4::uuid))
          AND (l.started_at + init.duration_days * interval '1 day') <= now()
      )
      SELECT tier,
        count(*)::int AS expired,
        count(*) FILTER (WHERE renewed)::int AS renewed,
        count(*) FILTER (WHERE NOT renewed AND held_only)::int AS held_only,
        count(*) FILTER (WHERE NOT renewed AND NOT held_only)::int AS churned,
        count(*) FILTER (WHERE has_sms)::int AS with_sms_expired,
        count(*) FILTER (WHERE has_sms AND renewed)::int AS with_sms_renewed,
        count(*) FILTER (WHERE NOT has_sms)::int AS zero_sms_expired,
        count(*) FILTER (WHERE NOT has_sms AND renewed)::int AS zero_sms_renewed
      FROM base_leases
      GROUP BY GROUPING SETS ((tier), ())
      ORDER BY tier NULLS LAST`;

    const utilSql = `WITH internal_users AS (
        SELECT u.id FROM users u WHERE u.role <> 'USER' OR u.is_demo OR lower(u.email) = ANY($2::text[])
      ),
      active_leases AS (
        SELECT l.id, l.number_id, l.user_id, l.started_at, l.expires_at,
          COALESCE(o.request_payload->>'kind', '') = 'TRIAL' AS is_trial,
          (SELECT count(*)::int FROM ownline_message_deliveries d WHERE d.lease_id = l.id AND d.outcome = 'DELIVERED') AS sms_count,
          (SELECT count(*)::int FROM ownline_message_deliveries d WHERE d.lease_id = l.id AND d.outcome = 'DELIVERED'
            AND d.occurred_at >= now() - interval '7 days') AS sms_7d,
          q.total AS quota_total, q.remaining AS quota_remaining
        FROM ownline_leases l
        JOIN orders o ON o.id = l.initial_order_id
        JOIN users u ON u.id = l.user_id
        LEFT JOIN ownline_quota_snapshots q ON q.number_id = l.number_id
        WHERE l.status = 'ACTIVE' AND l.expires_at > now()
          AND ($1::text = 'include' OR l.user_id NOT IN (SELECT id FROM internal_users))
          AND ($3::text = 'ALL'
            OR ($3::text = 'OFFICIAL' AND u.shop_id IS NULL)
            OR ($3::text = 'AGENTS' AND u.shop_id IS NOT NULL)
            OR ($3::text = 'SHOP' AND u.shop_id = $4::uuid))
      )
      SELECT
        count(*)::int AS total_leased,
        count(*) FILTER (WHERE sms_count > 0)::int AS with_sms,
        count(*) FILTER (WHERE sms_7d > 0)::int AS active_7d,
        count(*) FILTER (WHERE sms_count = 0 AND started_at < now() - interval '24 hours')::int AS zero_sms_24h,
        COALESCE(avg(sms_count) FILTER (WHERE sms_count > 0), 0)::float8 AS avg_sms_active,
        count(*) FILTER (WHERE quota_total IS NULL OR quota_total = 0 OR quota_remaining IS NULL)::int AS q_unknown,
        count(*) FILTER (WHERE quota_total > 0 AND quota_remaining IS NOT NULL AND quota_total - quota_remaining = 0)::int AS q_0,
        count(*) FILTER (WHERE quota_total > 0 AND quota_remaining IS NOT NULL AND quota_total - quota_remaining > 0 AND (quota_total - quota_remaining)::float / quota_total <= 0.2)::int AS q_1_20,
        count(*) FILTER (WHERE quota_total > 0 AND quota_remaining IS NOT NULL AND (quota_total - quota_remaining)::float / quota_total > 0.2 AND (quota_total - quota_remaining)::float / quota_total <= 0.5)::int AS q_21_50,
        count(*) FILTER (WHERE quota_total > 0 AND quota_remaining IS NOT NULL AND (quota_total - quota_remaining)::float / quota_total > 0.5 AND (quota_total - quota_remaining)::float / quota_total <= 0.8)::int AS q_51_80,
        count(*) FILTER (WHERE quota_total > 0 AND quota_remaining IS NOT NULL AND (quota_total - quota_remaining)::float / quota_total > 0.8)::int AS q_80p
      FROM active_leases`;

    const idleLeasesSql = `WITH internal_users AS (
        SELECT u.id FROM users u WHERE u.role <> 'USER' OR u.is_demo OR lower(u.email) = ANY($2::text[])
      )
      SELECT l.id AS lease_id, n.phone_number, l.user_id, u.public_no, u.email, l.started_at, l.expires_at,
        floor(EXTRACT(EPOCH FROM (now() - l.started_at)) / 3600)::int AS hours_since_start,
        COALESCE(o.request_payload->>'kind', '') = 'TRIAL' AS is_trial
      FROM ownline_leases l
      JOIN phone_numbers n ON n.id = l.number_id
      JOIN users u ON u.id = l.user_id
      JOIN orders o ON o.id = l.initial_order_id
      WHERE l.status = 'ACTIVE' AND l.expires_at > now()
        AND l.started_at < now() - interval '24 hours'
        AND ($1::text = 'include' OR l.user_id NOT IN (SELECT id FROM internal_users))
        AND ($3::text = 'ALL'
          OR ($3::text = 'OFFICIAL' AND u.shop_id IS NULL)
          OR ($3::text = 'AGENTS' AND u.shop_id IS NOT NULL)
          OR ($3::text = 'SHOP' AND u.shop_id = $4::uuid))
        AND NOT EXISTS (SELECT 1 FROM ownline_message_deliveries d WHERE d.lease_id = l.id AND d.outcome = 'DELIVERED')
      ORDER BY l.started_at ASC LIMIT 30`;

    const otpSql = `WITH internal_users AS (
        SELECT u.id FROM users u WHERE u.role <> 'USER' OR u.is_demo OR lower(u.email) = ANY($2::text[])
      ),
      scoped_otp AS (
        SELECT o.platform_id, p.name AS platform_name, o.user_id, o.status,
          CASE WHEN o.code_received_at IS NOT NULL THEN GREATEST(0, EXTRACT(EPOCH FROM (o.code_received_at - o.starts_at))) ELSE NULL END AS wait_s
        FROM ownline_otp_orders o
        JOIN ownline_otp_platforms p ON p.id = o.platform_id
        JOIN users u ON u.id = o.user_id
        WHERE o.created_at >= now() - ($3::int * interval '1 day')
          AND ($1::text = 'include' OR o.user_id NOT IN (SELECT id FROM internal_users))
          AND ($4::text = 'ALL'
            OR ($4::text = 'OFFICIAL' AND u.shop_id IS NULL)
            OR ($4::text = 'AGENTS' AND u.shop_id IS NOT NULL)
            OR ($4::text = 'SHOP' AND u.shop_id = $5::uuid))
      ),
      buyers AS (
        SELECT user_id, count(*)::int AS cnt FROM scoped_otp GROUP BY user_id
      )
      SELECT platform_id, max(platform_name) AS platform_name,
        count(*)::int AS total,
        count(*) FILTER (WHERE status = 'SUCCESS')::int AS received,
        count(*) FILTER (WHERE status = 'FAILED')::int AS failed,
        count(*) FILTER (WHERE status = 'WAITING')::int AS waiting,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_s) FILTER (WHERE wait_s IS NOT NULL) AS p50,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY wait_s) FILTER (WHERE wait_s IS NOT NULL) AS p90,
        (SELECT count(*)::int FROM buyers) AS total_buyers,
        (SELECT count(*)::int FROM buyers WHERE cnt > 1) AS repeat_buyers
      FROM scoped_otp
      GROUP BY GROUPING SETS ((platform_id), ())
      ORDER BY count(*) DESC, platform_id NULLS LAST`;

    const [cohortRes, renewalRes, utilRes, idleRes, otpRes] = await Promise.all([
      this.db.query<Row>(cohortSql, [query.days, query.internal, emails, query.tz, shopScope.mode, shopScope.uuid]),
      this.db.query<Row>(renewalSql, [query.internal, emails, shopScope.mode, shopScope.uuid]),
      this.db.query<Row>(utilSql, [query.internal, emails, shopScope.mode, shopScope.uuid]),
      this.db.query<Row>(idleLeasesSql, [query.internal, emails, shopScope.mode, shopScope.uuid]),
      this.db.query<Row>(otpSql, [query.internal, emails, query.days, shopScope.mode, shopScope.uuid]),
    ]);

    const renTotal = renewalRes.rows.find(r => r.tier === null) ?? {};
    const renTiers = renewalRes.rows.filter(r => r.tier !== null).map(r => {
      const expired = int(r.expired);
      const renewed = int(r.renewed);
      return { tier: String(r.tier), expired, renewed, rate: ratio(renewed, expired) };
    });
    const u = utilRes.rows[0] ?? {};
    const otpTotal = otpRes.rows.find(r => r.platform_id === null) ?? {};
    const otpPlatforms = otpRes.rows.filter(r => r.platform_id !== null).map(r => {
      const total = int(r.total);
      const received = int(r.received);
      const failed = int(r.failed);
      return {
        platformId: String(r.platform_id), platformName: String(r.platform_name ?? r.platform_id),
        total, received, failed, successRate: ratio(received, received + failed), p50Seconds: num(r.p50),
      };
    });

    return ownlineAnalyticsInsightsSchema.parse({
      cohorts: cohortRes.rows.map(r => ({
        start: String(r.cohort_start), size: int(r.size),
        d1: int(r.d1), d1Eligible: int(r.d1_eligible),
        d3: int(r.d3), d3Eligible: int(r.d3_eligible),
        d7: int(r.d7), d7Eligible: int(r.d7_eligible),
        d14: int(r.d14), d14Eligible: int(r.d14_eligible),
        d30: int(r.d30), d30Eligible: int(r.d30_eligible),
      })),
      renewals: {
        expiredLeases: int(renTotal.expired),
        renewedLeases: int(renTotal.renewed),
        heldOnlyLeases: int(renTotal.held_only),
        churnedLeases: int(renTotal.churned),
        rate: ratio(int(renTotal.renewed), int(renTotal.expired)),
        withSmsExpired: int(renTotal.with_sms_expired),
        withSmsRenewed: int(renTotal.with_sms_renewed),
        zeroSmsExpired: int(renTotal.zero_sms_expired),
        zeroSmsRenewed: int(renTotal.zero_sms_renewed),
        byTier: renTiers,
      },
      numberUtilization: {
        totalLeased: int(u.total_leased),
        withSms: int(u.with_sms),
        active7d: int(u.active_7d),
        zeroSmsOver24h: int(u.zero_sms_24h),
        avgSmsPerActive: Number(Number(u.avg_sms_active ?? 0).toFixed(1)),
        quotaBuckets: [
          { bucket: '0%', count: int(u.q_0) },
          { bucket: '1-20%', count: int(u.q_1_20) },
          { bucket: '21-50%', count: int(u.q_21_50) },
          { bucket: '51-80%', count: int(u.q_51_80) },
          { bucket: '>80%', count: int(u.q_80p) },
          { bucket: 'unknown', count: int(u.q_unknown) },
        ],
        idleLeases: idleRes.rows.map(r => ({
          leaseId: String(r.lease_id), number: String(r.phone_number),
          userId: String(r.user_id), userPublicNo: `U${r.public_no}`, userEmail: String(r.email),
          startedAt: iso(r.started_at)!, expiresAt: iso(r.expires_at)!,
          hoursSinceStart: int(r.hours_since_start), isTrial: Boolean(r.is_trial),
        })),
      },
      otp: {
        totalOrders: int(otpTotal.total), received: int(otpTotal.received),
        failed: int(otpTotal.failed), waiting: int(otpTotal.waiting),
        successRate: ratio(int(otpTotal.received), int(otpTotal.received) + int(otpTotal.failed)),
        p50Seconds: num(otpTotal.p50), p90Seconds: num(otpTotal.p90),
        repeatBuyers: int(otpTotal.repeat_buyers), totalBuyers: int(otpTotal.total_buyers),
        byPlatform: otpPlatforms,
      },
    });
  }

  /** Drill-down into any cohort retention cell (retained vs churned users/installs). */
  async cohortPeople(rawQuery: unknown): Promise<OwnlineCohortPeople> {
    const query = ownlineCohortPeopleQuerySchema.parse(rawQuery);
    const shopScope = await this.validateShopScope(query.shopId, false);
    const emails = internalEmails();
    const isInstall = query.cohortBy === 'app_install';
    const { subjectsCte, activityCte } = this.cohortCtes(query.cohortBy, query.metric, false);

    const sql = `WITH params AS (
        SELECT $1::date AS cohort_start, $2::int AS day_offset, $3::text AS state,
          $4::text AS internal, $5::text[] AS internal_emails, $6::text AS tz,
          $7::text AS shop_mode, $8::uuid AS shop_uuid,
          (now() AT TIME ZONE $6::text)::date AS today
      ),
      internal_users AS (
        SELECT u.id FROM users u CROSS JOIN params p
        WHERE u.role <> 'USER' OR u.is_demo OR lower(u.email) = ANY(p.internal_emails)
      ),
      internal_installs AS (
        SELECT DISTINCT e.install_id FROM ownline_analytics_events e
        WHERE e.channel = 'app' AND e.install_id IS NOT NULL
          AND (e.user_id IN (SELECT id FROM internal_users)
            OR lower(COALESCE(e.device, '')) = ANY(ARRAY['redroid','genymotion','generic','emulator','sdk_gphone64_x86_64'])
            OR e.app_version = '1.0.0')
      ),
      ${subjectsCte},
      ${activityCte},
      evaluated AS (
        SELECT s.subject_id, s.joined_at, s.anchor_day,
          max(a.active_at) AS last_active_at,
          bool_or(a.active_day >= s.anchor_day + p.day_offset) AS retained
        FROM subjects s CROSS JOIN params p
        LEFT JOIN activity a ON a.subject_id = s.subject_id
        WHERE date_trunc('week', s.anchor_day)::date = p.cohort_start
          AND s.anchor_day + p.day_offset <= p.today
        GROUP BY s.subject_id, s.joined_at, s.anchor_day
      ),
      picked AS (
        SELECT e.* FROM evaluated e CROSS JOIN params p
        WHERE (p.state = 'retained' AND COALESCE(e.retained, false))
           OR (p.state = 'churned' AND NOT COALESCE(e.retained, false))
      )
      SELECT p.subject_id AS id, p.joined_at, p.last_active_at,
        u.public_no, u.email,
        COALESCE((SELECT count(*)::int FROM ownline_leases l WHERE l.user_id = u.id AND l.status IN ('ACTIVE','HELD') AND l.hold_until > now()), 0) AS active_leases,
        COALESCE((SELECT count(*)::int FROM ownline_message_deliveries d JOIN ownline_leases l ON l.id = d.lease_id WHERE l.user_id = u.id AND d.outcome = 'DELIVERED'), 0) AS sms_total,
        COALESCE((SELECT sum(o.total_points)::bigint FROM orders o WHERE o.user_id = u.id AND o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline' AND o.fulfillment_status = 'COMPLETED'), 0) AS total_spend,
        count(*) OVER ()::int AS total
      FROM picked p
      LEFT JOIN users u ON u.id = ${isInstall
        ? '(SELECT e.user_id FROM ownline_analytics_events e WHERE e.install_id = p.subject_id AND e.user_id IS NOT NULL ORDER BY e.created_at DESC LIMIT 1)'
        : 'p.subject_id'}
      ORDER BY p.last_active_at DESC NULLS LAST, p.joined_at DESC LIMIT 100`;

    const { rows } = await this.db.query<Row>(sql, [query.cohortStart, query.dayOffset, query.state, query.internal, emails, query.tz, shopScope.mode, shopScope.uuid]);
    return ownlineCohortPeopleSchema.parse({
      total: int(rows[0]?.total),
      people: rows.map(r => ({
        id: String(r.id),
        kind: isInstall ? 'install' : 'user',
        publicNo: r.public_no != null ? `U${r.public_no}` : null,
        email: r.email ? String(r.email) : null,
        joinedAt: iso(r.joined_at)!,
        lastActiveAt: iso(r.last_active_at),
        activeLeases: int(r.active_leases),
        smsTotal: int(r.sms_total),
        totalSpend: int(r.total_spend),
      })),
    });
  }

  private cohortCtes(cohortBy: 'signup' | 'first_order' | 'app_install', metric: 'visit' | 'business', withWindow: boolean) {
    const windowClause = withWindow ? "AND created_at >= now() - (p.days * interval '1 day')" : '';
    const userShopFilter = `(
      p.shop_mode = 'ALL'
      OR (p.shop_mode = 'OFFICIAL' AND u.shop_id IS NULL)
      OR (p.shop_mode = 'AGENTS' AND u.shop_id IS NOT NULL)
      OR (p.shop_mode = 'SHOP' AND u.shop_id = p.shop_uuid)
    )`;
    const subjectsCte = cohortBy === 'signup'
      ? `subjects AS (
          SELECT u.id AS subject_id, u.created_at AS joined_at, (u.created_at AT TIME ZONE p.tz)::date AS anchor_day
          FROM users u CROSS JOIN params p
          WHERE u.auth_kind = 'LOCAL' ${windowClause.replace('created_at', 'u.created_at')}
            AND (p.internal = 'include' OR u.id NOT IN (SELECT id FROM internal_users))
            AND ${userShopFilter}
        )`
      : cohortBy === 'first_order'
        ? `subjects AS (
            SELECT o.user_id AS subject_id, min(o.created_at) AS joined_at, (min(o.created_at) AT TIME ZONE p.tz)::date AS anchor_day
            FROM orders o
            JOIN users u ON u.id = o.user_id
            CROSS JOIN params p
            WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline' AND o.fulfillment_status = 'COMPLETED'
              AND (p.internal = 'include' OR o.user_id NOT IN (SELECT id FROM internal_users))
              AND ${userShopFilter}
            GROUP BY o.user_id, p.tz${withWindow ? ', p.days' : ''}
            ${withWindow ? "HAVING min(o.created_at) >= now() - (p.days * interval '1 day')" : ''}
          )`
        : `subjects AS (
            SELECT e.install_id AS subject_id, min(e.created_at) AS joined_at, (min(e.created_at) AT TIME ZONE p.tz)::date AS anchor_day
            FROM ownline_analytics_events e CROSS JOIN params p
            WHERE e.channel = 'app' AND e.event = 'app_install' AND e.source_kind = 'APP'
              AND e.install_id IS NOT NULL AND COALESCE(e.props->>'upgrade', 'false') <> 'true'
              AND (p.internal = 'include' OR e.install_id NOT IN (SELECT install_id FROM internal_installs))
              AND (
                p.shop_mode = 'ALL'
                OR (p.shop_mode = 'OFFICIAL' AND NOT EXISTS (
                  SELECT 1 FROM ownline_analytics_events e2 JOIN users u ON u.id = e2.user_id
                  WHERE e2.install_id = e.install_id AND u.shop_id IS NOT NULL
                ))
                OR (p.shop_mode = 'AGENTS' AND EXISTS (
                  SELECT 1 FROM ownline_analytics_events e2 JOIN users u ON u.id = e2.user_id
                  WHERE e2.install_id = e.install_id AND u.shop_id IS NOT NULL
                ))
                OR (p.shop_mode = 'SHOP' AND EXISTS (
                  SELECT 1 FROM ownline_analytics_events e2 JOIN users u ON u.id = e2.user_id
                  WHERE e2.install_id = e.install_id AND u.shop_id = p.shop_uuid
                ))
              )
            GROUP BY e.install_id, p.tz${withWindow ? ', p.days' : ''}
            ${withWindow ? "HAVING min(e.created_at) >= now() - (p.days * interval '1 day')" : ''}
          )`;

    const activityCte = cohortBy === 'app_install'
      ? (metric === 'visit'
        ? `activity AS (
            SELECT e.install_id AS subject_id, (e.created_at AT TIME ZONE p.tz)::date AS active_day, e.created_at AS active_at
            FROM ownline_analytics_events e CROSS JOIN params p
            WHERE e.channel = 'app' AND e.install_id IS NOT NULL
          )`
        : `activity AS (
            SELECT e.install_id AS subject_id, (e.created_at AT TIME ZONE p.tz)::date AS active_day, e.created_at AS active_at
            FROM ownline_analytics_events e CROSS JOIN params p
            WHERE e.channel = 'app' AND e.install_id IS NOT NULL
              AND e.event IN ('code_copy','number_copy','wait_start','code_arrive','pack_open','rent_success','renew','recharge_paid')
          )`)
      : (metric === 'visit'
        ? `activity AS (
            SELECT e.user_id AS subject_id, (e.created_at AT TIME ZONE p.tz)::date AS active_day, e.created_at AS active_at
            FROM ownline_analytics_events e CROSS JOIN params p WHERE e.user_id IS NOT NULL
            UNION ALL
            SELECT l.user_id, (d.occurred_at AT TIME ZONE p.tz)::date, d.occurred_at
            FROM ownline_message_deliveries d JOIN ownline_leases l ON l.id = d.lease_id CROSS JOIN params p WHERE d.outcome = 'DELIVERED'
            UNION ALL
            SELECT o.user_id, (o.created_at AT TIME ZONE p.tz)::date, o.created_at
            FROM orders o CROSS JOIN params p WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline' AND o.fulfillment_status = 'COMPLETED'
          )`
        : `activity AS (
            SELECT l.user_id AS subject_id, (d.occurred_at AT TIME ZONE p.tz)::date AS active_day, d.occurred_at AS active_at
            FROM ownline_message_deliveries d JOIN ownline_leases l ON l.id = d.lease_id CROSS JOIN params p WHERE d.outcome = 'DELIVERED'
            UNION ALL
            SELECT o.user_id, (o.created_at AT TIME ZONE p.tz)::date, o.created_at
            FROM orders o CROSS JOIN params p WHERE o.product_type = 'OWNLINE' AND o.sales_storefront_id = 'ownline' AND o.fulfillment_status = 'COMPLETED'
            UNION ALL
            SELECT e.user_id, (e.created_at AT TIME ZONE p.tz)::date, e.created_at
            FROM ownline_analytics_events e CROSS JOIN params p
            WHERE e.user_id IS NOT NULL AND e.event IN ('code_copy','number_copy','wait_start','renew','rent_success','recharge_paid')
          )`);

    return { subjectsCte, activityCte };
  }

  private buildCohortSql(cohortBy: 'signup' | 'first_order' | 'app_install', metric: 'visit' | 'business') {
    const { subjectsCte, activityCte } = this.cohortCtes(cohortBy, metric, true);
    return `WITH params AS (
        SELECT $1::int AS days, $2::text AS internal, $3::text[] AS internal_emails, $4::text AS tz,
          $5::text AS shop_mode, $6::uuid AS shop_uuid,
          (now() AT TIME ZONE $4::text)::date AS today
      ),
      internal_users AS (
        SELECT u.id FROM users u CROSS JOIN params p
        WHERE u.role <> 'USER' OR u.is_demo OR lower(u.email) = ANY(p.internal_emails)
      ),
      internal_installs AS (
        SELECT DISTINCT e.install_id FROM ownline_analytics_events e
        WHERE e.channel = 'app' AND e.install_id IS NOT NULL
          AND (e.user_id IN (SELECT id FROM internal_users)
            OR lower(COALESCE(e.device, '')) = ANY(ARRAY['redroid','genymotion','generic','emulator','sdk_gphone64_x86_64'])
            OR e.app_version = '1.0.0')
      ),
      ${subjectsCte},
      ${activityCte},
      per_subject AS (
        SELECT s.subject_id,
          date_trunc('week', s.anchor_day)::date::text AS cohort_start,
          s.anchor_day,
          p.today,
          bool_or(a.active_day >= s.anchor_day + 1) AS r1,
          bool_or(a.active_day >= s.anchor_day + 3) AS r3,
          bool_or(a.active_day >= s.anchor_day + 7) AS r7,
          bool_or(a.active_day >= s.anchor_day + 14) AS r14,
          bool_or(a.active_day >= s.anchor_day + 30) AS r30
        FROM subjects s CROSS JOIN params p
        LEFT JOIN activity a ON a.subject_id = s.subject_id AND a.active_day > s.anchor_day
        GROUP BY s.subject_id, s.anchor_day, p.today
      )
      SELECT cohort_start,
        count(*)::int AS size,
        count(*) FILTER (WHERE anchor_day + 1 <= today)::int AS d1_eligible,
        count(*) FILTER (WHERE anchor_day + 1 <= today AND COALESCE(r1, false))::int AS d1,
        count(*) FILTER (WHERE anchor_day + 3 <= today)::int AS d3_eligible,
        count(*) FILTER (WHERE anchor_day + 3 <= today AND COALESCE(r3, false))::int AS d3,
        count(*) FILTER (WHERE anchor_day + 7 <= today)::int AS d7_eligible,
        count(*) FILTER (WHERE anchor_day + 7 <= today AND COALESCE(r7, false))::int AS d7,
        count(*) FILTER (WHERE anchor_day + 14 <= today)::int AS d14_eligible,
        count(*) FILTER (WHERE anchor_day + 14 <= today AND COALESCE(r14, false))::int AS d14,
        count(*) FILTER (WHERE anchor_day + 30 <= today)::int AS d30_eligible,
        count(*) FILTER (WHERE anchor_day + 30 <= today AND COALESCE(r30, false))::int AS d30
      FROM per_subject
      GROUP BY cohort_start
      ORDER BY cohort_start DESC`;
  }
}
