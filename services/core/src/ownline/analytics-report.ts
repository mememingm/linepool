import { Injectable } from '@nestjs/common';
import {
  ownlineAnalyticsQuerySchema, ownlineAnalyticsReportSchema, ownlineAnalyticsPeopleQuerySchema, ownlineAnalyticsPeopleSchema,
  ownlineAnalyticsTimelineQuerySchema, ownlineAnalyticsTimelineSchema,
  type OwnlineAnalyticsQuery, type OwnlineAnalyticsReportData, type OwnlineAnalyticsPeople, type OwnlineAnalyticsTimeline,
} from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { lookupIp } from './ip-geo.js';

type FunnelCounts<Step extends string> = Partial<Record<Step | `${Step}_from_previous`, number>>;
type FunnelRow<Step extends string> = FunnelCounts<Step> & { bucket: string | null; visitors_who_rented?: number | null; single_view?: number | null };
type SourceRow = {
  source_key: string; medium: string | null; campaign: string | null; invite: string | null; shop_host: string | null;
  visitors: number; signups: number; first_orders: number; recharge_amount: number | string;
};
type GiftRow = { batch_id: string; batch_name: string | null; redemptions: number; spend: number | string; cash_spend: number | string };
type InvitationRow = { shares: number; signups: number; spend: number | string; cash_spend: number | string };
type SmsRow = { p50: number | string | null; p90: number | string | null; under_minute: number; one_to_ten: number; over_ten: number };
type FailureRow = { event: 'number_hold' | 'rent_fail'; reason: string; count: number };
type PeopleRow = Record<typeof STEPS[number], boolean> & {
  person: string; email: string | null; internal: boolean; source_key: string | null; device: string | null; country: string | null;
  referrer: string | null; first_seen: Date; last_seen: Date; events: number; pages: number; landing: string | null;
  exit_page: string | null; total: number; ip: string | null; ips: number;
};
type TimelineRow = { created_at: Date; event: string; page: string | null; source_kind: string | null; referrer_host: string | null;
  device: string | null; props: Record<string, unknown> | null; ip: string | null; country: string | null };

const STEPS = ['visit', 'pick', 'number_view', 'number_hold', 'auth', 'recharge_paid', 'rent_success', 'first_sms', 'renew'] as const;
const TRIAL_STEPS = ['visit', 'trial_claim', 'first_sms', 'later_paid'] as const;
const int = (value: unknown) => {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
};

/**
 * Shared window over raw 074 events. `person` is the account when the event belongs to one, otherwise the browser visitor,
 * so a logged-in account never merges with another account that used the same browser. `attributed` gives each person the
 * earliest recorded first touch inside the 180-day retention window (historical first touch, even when it predates the
 * selected range); `scoped` applies the optional channel filter on that first touch.
 */
const sourceCte = String.raw`WITH params AS (
  SELECT $1::date AS from_day, $2::date AS to_day, $3::text AS unit, NULLIF($4::text, '') AS source,
    COALESCE($5::text, 'exclude') AS internal, COALESCE($6::text[], '{}') AS internal_emails
),
-- 2026-12-01: a browser that signed in belongs to the first account it signed in to, so its anonymous events before
-- (and after a sign-out) count for that account instead of as a second person.
ident AS (
  SELECT DISTINCT ON (visitor_id) visitor_id, user_id FROM ownline_analytics_events
  WHERE visitor_id IS NOT NULL AND user_id IS NOT NULL AND channel = 'web'
  ORDER BY visitor_id, created_at, id
),
internal_users AS (
  SELECT u.id FROM users u CROSS JOIN params p
  WHERE u.role <> 'USER' OR u.is_demo OR lower(u.email) = ANY(p.internal_emails)
),
web_events AS (
  SELECT e.*, COALESCE(e.user_id, i.user_id) AS account_id,
    COALESCE(e.user_id::text, i.user_id::text, e.visitor_id::text) AS person,
    COALESCE(e.user_id, i.user_id) IN (SELECT id FROM internal_users) AS is_internal
  FROM ownline_analytics_events e LEFT JOIN ident i ON e.user_id IS NULL AND i.visitor_id = e.visitor_id
  WHERE e.channel = 'web' AND COALESCE(e.user_id, e.visitor_id) IS NOT NULL
),
window_all AS (
  SELECT e.id, e.event, e.user_id, e.visitor_id, e.page, e.props, e.event_key, e.created_at, e.person, e.is_internal,
    e.device, e.country, e.referrer_host, e.source_kind, host(e.ip) AS ip,
    CASE WHEN p.unit = 'week' THEN date_trunc('week', e.created_at AT TIME ZONE 'UTC')::date::text
         ELSE (e.created_at AT TIME ZONE 'UTC')::date::text END AS bucket
  FROM web_events e CROSS JOIN params p
  WHERE e.created_at >= (p.from_day::timestamp AT TIME ZONE 'UTC')
    AND e.created_at < ((p.to_day + 1)::timestamp AT TIME ZONE 'UTC')
),
window_events AS (
  SELECT w.* FROM window_all w CROSS JOIN params p WHERE p.internal = 'include' OR NOT COALESCE(w.is_internal, false)
),
first_touch AS (
  SELECT DISTINCT ON (person) person, first_source
  FROM (
    SELECT e.person, e.first_source, e.created_at, e.id
    FROM web_events e CROSS JOIN params p
    WHERE e.first_source IS NOT NULL
      AND e.created_at >= (p.from_day::timestamp AT TIME ZONE 'UTC') - interval '180 days'
      AND e.created_at < ((p.to_day + 1)::timestamp AT TIME ZONE 'UTC')
  ) t ORDER BY person, created_at, id
),
attributed AS (
  SELECT w.*,
    NULLIF(ft.first_source->>'utm_source', '') AS utm_source,
    NULLIF(ft.first_source->>'utm_medium', '') AS medium,
    NULLIF(ft.first_source->>'utm_campaign', '') AS campaign,
    NULLIF(ft.first_source->>'invite', '') AS invite,
    NULLIF(ft.first_source->>'shop_host', '') AS shop_host,
    CASE WHEN ft.first_source IS NULL THEN 'unknown'
      WHEN NULLIF(ft.first_source->>'utm_source', '') IS NOT NULL THEN 'utm:' || lower(ft.first_source->>'utm_source')
      WHEN NULLIF(ft.first_source->>'invite', '') IS NOT NULL THEN 'invite:' || upper(ft.first_source->>'invite')
      WHEN NULLIF(ft.first_source->>'shop_host', '') IS NOT NULL THEN 'shop:' || lower(ft.first_source->>'shop_host')
      ELSE 'direct' END AS source_key
  FROM window_events w LEFT JOIN first_touch ft ON ft.person = w.person
),
scoped AS (
  SELECT a.* FROM attributed a CROSS JOIN params p
  WHERE p.source IS NULL OR a.source_key = p.source
    OR lower(a.utm_source) = lower(p.source) OR upper(a.invite) = upper(p.source) OR lower(a.shop_host) = lower(p.source)
)`;

const funnelSql = `${sourceCte},
people AS (
  SELECT bucket,
    bool_or(event = 'page_view') AS visit,
    bool_or((event = 'page_view' AND page LIKE '/buy%') OR event = 'area_select') AS pick,
    bool_or(event = 'number_view') AS number_view,
    bool_or(event = 'number_hold' AND props->>'success' = 'true') AS number_hold,
    bool_or(event IN ('signup', 'login')) AS auth,
    bool_or(event = 'recharge_paid') AS recharge_paid,
    bool_or(event = 'rent_success') AS rent_success,
    bool_or(event = 'first_sms') AS first_sms,
    bool_or(event = 'renew') AS renew,
    count(*) AS events
  FROM scoped GROUP BY GROUPING SETS ((bucket, person), (person))
)
SELECT bucket,
  count(*) FILTER (WHERE visit)::int AS visit,
  count(*) FILTER (WHERE pick)::int AS pick,
  count(*) FILTER (WHERE visit AND pick)::int AS pick_from_previous,
  count(*) FILTER (WHERE number_view)::int AS number_view,
  count(*) FILTER (WHERE pick AND number_view)::int AS number_view_from_previous,
  count(*) FILTER (WHERE number_hold)::int AS number_hold,
  count(*) FILTER (WHERE number_view AND number_hold)::int AS number_hold_from_previous,
  count(*) FILTER (WHERE auth)::int AS auth,
  count(*) FILTER (WHERE number_hold AND auth)::int AS auth_from_previous,
  count(*) FILTER (WHERE recharge_paid)::int AS recharge_paid,
  count(*) FILTER (WHERE auth AND recharge_paid)::int AS recharge_paid_from_previous,
  count(*) FILTER (WHERE rent_success)::int AS rent_success,
  count(*) FILTER (WHERE recharge_paid AND rent_success)::int AS rent_success_from_previous,
  count(*) FILTER (WHERE first_sms)::int AS first_sms,
  count(*) FILTER (WHERE rent_success AND first_sms)::int AS first_sms_from_previous,
  count(*) FILTER (WHERE renew)::int AS renew,
  count(*) FILTER (WHERE first_sms AND renew)::int AS renew_from_previous,
  count(*) FILTER (WHERE visit AND rent_success)::int AS visitors_who_rented,
  count(*) FILTER (WHERE visit AND events = 1)::int AS single_view
FROM people GROUP BY bucket ORDER BY bucket NULLS LAST`;

/** Trial outcomes belong to the claim's bucket, with follow-up events through the end of the report range. */
const trialSql = `${sourceCte},
claims AS (
  SELECT DISTINCT ON (person) person, user_id, bucket, event_key, created_at AS claimed_at
  FROM scoped WHERE event = 'trial_claim' AND props->>'success' = 'true'
  ORDER BY person, created_at, event_key
),
people AS (
  SELECT c.bucket,
    bool_or(s.event = 'page_view') AS visited,
    bool_or(s.event = 'page_view' AND s.bucket = c.bucket) AS visited_in_bucket,
    bool_or(s.event = 'rent_success' AND s.created_at > c.claimed_at) AS later_paid,
    bool_or(s.event = 'first_sms' AND s.props->>'trial' = 'true'
      AND s.event_key = l.id::text AND s.created_at > c.claimed_at) AS first_sms
  FROM claims c
  LEFT JOIN ownline_leases l ON l.user_id = c.user_id AND l.initial_order_id::text = c.event_key
  JOIN scoped s ON s.person = c.person
  GROUP BY c.person, c.bucket
)
SELECT bucket,
  count(*)::int AS trial_claim,
  CASE WHEN GROUPING(bucket) = 1 THEN count(*) FILTER (WHERE visited)::int
       ELSE count(*) FILTER (WHERE visited_in_bucket)::int END AS trial_claim_from_previous,
  count(*) FILTER (WHERE first_sms)::int AS first_sms,
  count(*) FILTER (WHERE first_sms)::int AS first_sms_from_previous,
  count(*) FILTER (WHERE later_paid)::int AS later_paid,
  count(*) FILTER (WHERE first_sms AND later_paid)::int AS later_paid_from_previous
FROM people GROUP BY GROUPING SETS ((bucket), ()) ORDER BY bucket NULLS LAST`;

const sourceSql = `${sourceCte}
SELECT source_key, medium, campaign, invite, shop_host,
  count(DISTINCT person) FILTER (WHERE event = 'page_view')::int AS visitors,
  count(DISTINCT person) FILTER (WHERE event = 'signup')::int AS signups,
  count(DISTINCT person) FILTER (WHERE event = 'rent_success' AND props->>'is_first' = 'true')::int AS first_orders,
  COALESCE(sum(CASE WHEN event = 'recharge_paid' AND props->>'amount' ~ '^[0-9]+$'
    THEN (props->>'amount')::bigint ELSE 0 END), 0)::bigint AS recharge_amount
FROM scoped GROUP BY source_key, medium, campaign, invite, shop_host
ORDER BY visitors DESC, source_key, medium NULLS FIRST`;

const giftSql = `${sourceCte},
redeems AS (
  SELECT DISTINCT ON (s.props->>'batch_id', s.person)
    s.props->>'batch_id' AS batch_id, s.person, s.created_at AS redeemed_at
  FROM scoped s
  WHERE s.event = 'gift_redeem' AND s.props->>'success' = 'true' AND NULLIF(s.props->>'batch_id', '') IS NOT NULL
  ORDER BY s.props->>'batch_id', s.person, s.created_at
),
redemption_counts AS (
  SELECT batch_id, count(*)::int AS redemptions FROM redeems GROUP BY batch_id
),
spend AS (
  SELECT r.batch_id,
    sum(CASE WHEN s.props->>'price' ~ '^[0-9]+$' THEN (s.props->>'price')::bigint ELSE 0 END)::bigint AS spend,
    sum(CASE WHEN s.props->>'cash_spend' ~ '^[0-9]+$' THEN (s.props->>'cash_spend')::bigint ELSE 0 END)::bigint AS cash_spend
  FROM redeems r JOIN scoped s ON s.person = r.person
    AND s.event IN ('rent_success', 'renew', 'pack_buy') AND s.created_at > r.redeemed_at
  GROUP BY r.batch_id
)
SELECT r.batch_id, b.name AS batch_name, r.redemptions, COALESCE(sp.spend, 0) AS spend,
  COALESCE(sp.cash_spend, 0) AS cash_spend
FROM redemption_counts r LEFT JOIN spend sp ON sp.batch_id = r.batch_id
LEFT JOIN ownline_gift_batches b ON b.id::text = r.batch_id
ORDER BY r.redemptions DESC, spend DESC`;

const invitationSql = `${sourceCte},
invited AS (
  SELECT person, min(created_at) AS signed_at FROM scoped
  WHERE event = 'signup' AND props->>'invited' = 'true' GROUP BY person
)
SELECT
  (SELECT count(DISTINCT person)::int FROM scoped WHERE event = 'invite_share') AS shares,
  (SELECT count(*)::int FROM invited) AS signups,
  COALESCE((SELECT sum(CASE WHEN s.props->>'price' ~ '^[0-9]+$' THEN (s.props->>'price')::bigint ELSE 0 END)
    FROM scoped s JOIN invited i ON i.person = s.person AND s.created_at > i.signed_at
    WHERE s.event IN ('rent_success', 'renew', 'pack_buy')), 0)::bigint AS spend,
  COALESCE((SELECT sum(CASE WHEN s.props->>'cash_spend' ~ '^[0-9]+$' THEN (s.props->>'cash_spend')::bigint ELSE 0 END)
    FROM scoped s JOIN invited i ON i.person = s.person AND s.created_at > i.signed_at
    WHERE s.event IN ('rent_success', 'renew', 'pack_buy')), 0)::bigint AS cash_spend`;

const smsSql = `${sourceCte},
durations AS (
  SELECT (props->>'seconds')::numeric AS seconds FROM scoped
  WHERE event = 'first_sms' AND props->>'seconds' ~ '^[0-9]+([.][0-9]+)?$'
)
SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) AS p50,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY seconds) AS p90,
  count(*) FILTER (WHERE seconds < 60)::int AS under_minute,
  count(*) FILTER (WHERE seconds >= 60 AND seconds <= 600)::int AS one_to_ten,
  count(*) FILTER (WHERE seconds > 600)::int AS over_ten
FROM durations`;

const internalSql = `${sourceCte}
SELECT count(DISTINCT person)::int AS n FROM window_all CROSS JOIN params p
WHERE p.internal = 'exclude' AND is_internal AND event = 'page_view'`;

/** Who reached a core-funnel step ($7); in 'stopped' mode ($8) only those with none of the later steps ($9). Flags mirror funnelSql. */
const peopleSql = `${sourceCte},
flags AS (
  SELECT person,
    bool_or(event = 'page_view') AS visit,
    bool_or((event = 'page_view' AND page LIKE '/buy%') OR event = 'area_select') AS pick,
    bool_or(event = 'number_view') AS number_view,
    bool_or(event = 'number_hold' AND props->>'success' = 'true') AS number_hold,
    bool_or(event IN ('signup', 'login')) AS auth,
    bool_or(event = 'recharge_paid') AS recharge_paid,
    bool_or(event = 'rent_success') AS rent_success,
    bool_or(event = 'first_sms') AS first_sms,
    bool_or(event = 'renew') AS renew,
    count(*)::int AS events, count(*) FILTER (WHERE event = 'page_view')::int AS pages,
    min(created_at) AS first_seen, max(created_at) AS last_seen,
    (array_agg(page ORDER BY created_at, id) FILTER (WHERE event = 'page_view'))[1] AS landing,
    (array_agg(page ORDER BY created_at DESC, id DESC) FILTER (WHERE event = 'page_view'))[1] AS exit_page,
    (array_agg(device ORDER BY created_at, id) FILTER (WHERE device IS NOT NULL))[1] AS device,
    (array_agg(country ORDER BY created_at, id) FILTER (WHERE country IS NOT NULL))[1] AS country,
    (array_agg(referrer_host ORDER BY created_at, id) FILTER (WHERE referrer_host IS NOT NULL))[1] AS referrer,
    (array_agg(ip ORDER BY created_at DESC, id DESC) FILTER (WHERE ip IS NOT NULL))[1] AS ip,
    count(DISTINCT ip)::int AS ips,
    min(source_key) AS source_key, bool_or(COALESCE(is_internal, false)) AS internal
  FROM scoped GROUP BY person
),
picked AS (
  SELECT f.* FROM flags f
  WHERE (to_jsonb(f)->>($7::text))::boolean
    AND ($8::text = 'reached' OR NOT EXISTS (SELECT 1 FROM unnest($9::text[]) AS later(step) WHERE (to_jsonb(f)->>later.step)::boolean))
)
SELECT p.*, u.email, count(*) OVER ()::int AS total
FROM picked p LEFT JOIN users u ON u.id::text = p.person
ORDER BY p.last_seen DESC LIMIT 200`;

const timelineSql = `${sourceCte}
SELECT created_at, event, page, source_kind, referrer_host, device, props, ip, country FROM window_all
WHERE person = $7::text ORDER BY created_at, id LIMIT 401`;

const failureSql = `${sourceCte}
SELECT event, COALESCE(NULLIF(props->>'reason', ''), 'unknown') AS reason, count(*)::int AS count
FROM scoped
WHERE (event = 'number_hold' AND props->>'success' = 'false') OR event = 'rent_fail'
GROUP BY event, reason ORDER BY count DESC, reason LIMIT 20`;

function steps<Step extends string>(order: readonly Step[], counts?: FunnelCounts<Step>) {
  let previous = 0;
  return order.map(step => {
    const people = int(counts?.[step]);
    const conversion = previous === 0 ? null : int(counts?.[`${step}_from_previous` as const]) / previous;
    previous = people;
    return { step, people, conversion };
  });
}

/** Every UTC day (or Monday-started week) touched by the inclusive range, including empty buckets. */
function buckets(from: string, to: string, interval: 'day' | 'week') {
  const end = Date.parse(`${to}T00:00:00Z`);
  let cursor = Date.parse(`${from}T00:00:00Z`);
  const stride = interval === 'day' ? 86400000 : 7 * 86400000;
  if (interval === 'week') cursor -= ((new Date(cursor).getUTCDay() + 6) % 7) * 86400000;
  const list: string[] = [];
  for (; cursor <= end; cursor += stride) list.push(new Date(cursor).toISOString().slice(0, 10));
  return list;
}

/**
 * Admin reporting over the 074 detail table. First phase reads raw events (low volume, 180-day retention) instead of
 * maintaining summary tables. All amounts are integer USD cents; dates are inclusive UTC calendar dates.
 */
@Injectable()
export class OwnlineAnalyticsReport {
  constructor(private readonly db: Database) {}

  async get(rawQuery: OwnlineAnalyticsQuery | unknown): Promise<OwnlineAnalyticsReportData> {
    const query = ownlineAnalyticsQuerySchema.parse(rawQuery);
    const values = [query.from, query.to, query.interval, query.source ?? null, query.internal, internalEmails()];
    const [funnel, trial, sources, gifts, invitations, sms, failures, internal] = await Promise.all([
      this.db.query<FunnelRow<typeof STEPS[number]>>(funnelSql, values),
      this.db.query<FunnelRow<typeof TRIAL_STEPS[number]>>(trialSql, values),
      this.db.query<SourceRow>(sourceSql, values),
      this.db.query<GiftRow>(giftSql, values),
      this.db.query<InvitationRow>(invitationSql, values),
      this.db.query<SmsRow>(smsSql, values),
      this.db.query<FailureRow>(failureSql, values),
      this.db.query<{ n: number }>(internalSql, values),
    ]);

    const total = funnel.rows.find(row => row.bucket === null);
    const trialTotal = trial.rows.find(row => row.bucket === null);
    const funnelByBucket = new Map(funnel.rows.filter(row => row.bucket !== null).map(row => [row.bucket!, row]));
    const trialByBucket = new Map(trial.rows.filter(row => row.bucket !== null).map(row => [row.bucket!, row]));
    const share = invitations.rows[0] ?? { shares: 0, signups: 0, spend: 0, cash_spend: 0 };
    const smsRow = sms.rows[0] ?? { p50: null, p90: null, under_minute: 0, one_to_ten: 0, over_ten: 0 };

    return ownlineAnalyticsReportSchema.parse({
      from: query.from, to: query.to, interval: query.interval,
      availableSources: [...new Set(sources.rows.map(row => row.source_key))].sort(),
      funnel: steps(STEPS, total),
      trialFunnel: steps(TRIAL_STEPS, { ...trialTotal, visit: total?.visit }),
      periods: buckets(query.from, query.to, query.interval).map(start => {
        const row = funnelByBucket.get(start);
        return {
          start,
          visitorsWhoRented: int(row?.visitors_who_rented),
          funnel: steps(STEPS, row),
          trialFunnel: steps(TRIAL_STEPS, { ...trialByBucket.get(start), visit: row?.visit }),
        };
      }),
      sources: sources.rows.map(row => ({
        source: row.source_key, medium: row.medium, campaign: row.campaign, invite: row.invite, shopHost: row.shop_host,
        visitors: int(row.visitors), signups: int(row.signups), firstOrders: int(row.first_orders),
        rechargeAmount: int(row.recharge_amount),
      })),
      trial: { claims: int(trialTotal?.trial_claim), laterPaid: int(trialTotal?.later_paid) },
      gifts: gifts.rows.map(row => ({
        batchId: row.batch_id, batchName: row.batch_name, redemptions: int(row.redemptions),
        spend: int(row.spend), cashSpend: int(row.cash_spend),
      })),
      invitations: { shares: int(share.shares), signups: int(share.signups), spend: int(share.spend), cashSpend: int(share.cash_spend) },
      firstSms: {
        p50Seconds: smsRow.p50 === null ? null : Number(smsRow.p50), p90Seconds: smsRow.p90 === null ? null : Number(smsRow.p90),
        underMinute: int(smsRow.under_minute), oneToTenMinutes: int(smsRow.one_to_ten), overTenMinutes: int(smsRow.over_ten),
      },
      failures: failures.rows.map(row => ({ event: row.event, reason: row.reason, count: int(row.count) })),
      singleView: int(total?.single_view),
      internalExcluded: int(internal.rows[0]?.n),
    });
  }

  /** People behind one core-funnel step. 'stopped' = this step is the furthest they got (no later step at all). */
  async people(rawQuery: unknown): Promise<OwnlineAnalyticsPeople> {
    const query = ownlineAnalyticsPeopleQuerySchema.parse(rawQuery);
    const later = STEPS.slice(STEPS.indexOf(query.step) + 1);
    const { rows } = await this.db.query<PeopleRow>(peopleSql,
      [query.from, query.to, 'day', query.source ?? null, query.internal, internalEmails(), query.step, query.mode, later]);
    return ownlineAnalyticsPeopleSchema.parse({
      total: int(rows[0]?.total),
      people: rows.map(row => ({
        person: row.person, kind: row.email ? 'account' : 'browser', email: row.email, internal: Boolean(row.internal),
        source: row.source_key ?? 'unknown', device: row.device, country: row.country, referrer: row.referrer,
        firstSeen: new Date(row.first_seen).toISOString(), lastSeen: new Date(row.last_seen).toISOString(),
        events: int(row.events), pages: int(row.pages), furthest: [...STEPS].reverse().find(step => row[step]) ?? 'visit',
        landing: row.landing, exitPage: row.exit_page,
        ip: row.ip, ipCount: int(row.ips), geo: lookupIp(row.ip),
      })),
    });
  }

  /** One person's raw events inside the range (internal people included, so a drill-down from include mode works). */
  async timeline(rawQuery: unknown): Promise<OwnlineAnalyticsTimeline> {
    const query = ownlineAnalyticsTimelineQuerySchema.parse(rawQuery);
    const { rows } = await this.db.query<TimelineRow>(timelineSql,
      [query.from, query.to, 'day', null, 'include', internalEmails(), query.person]);
    return ownlineAnalyticsTimelineSchema.parse({
      truncated: rows.length > 400,
      events: rows.slice(0, 400).map(row => ({
        at: new Date(row.created_at).toISOString(), event: row.event, page: row.page, kind: row.source_kind,
        referrer: row.referrer_host, device: row.device, props: row.props ?? {},
        ip: row.ip, country: row.country, geo: lookupIp(row.ip),
      })),
    });
  }
}

/** Extra test accounts to leave out of the report, by email (OWNLINE_ANALYTICS_INTERNAL_EMAILS, comma separated). */
function internalEmails() {
  return (process.env.OWNLINE_ANALYTICS_INTERNAL_EMAILS ?? '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
}
