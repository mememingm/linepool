import { Injectable } from '@nestjs/common';
import {
  ownlineAnalyticsQuerySchema, ownlineAnalyticsReportSchema,
  type OwnlineAnalyticsQuery, type OwnlineAnalyticsReportData,
} from '@linepool/contracts/ownline';
import { Database } from '../database.js';

type FunnelCounts = {
  visit: number; pick: number; number_view: number; number_hold: number; auth: number;
  recharge_paid: number; rent_success: number; first_sms: number; renew: number;
};
type FunnelRow = FunnelCounts & { bucket: string | null };
type TrialRow = { bucket: string | null; claims: number; later_paid: number; first_sms: number };
type SourceRow = {
  source_key: string; medium: string | null; campaign: string | null; invite: string | null; shop_host: string | null;
  visitors: number; signups: number; first_orders: number; recharge_amount: number | string;
};
type GiftRow = { batch_id: string; batch_name: string | null; redemptions: number; spend: number | string; cash_spend: number | string };
type InvitationRow = { shares: number; signups: number; spend: number | string; cash_spend: number | string };
type SmsRow = { p50: number | string | null; p90: number | string | null; under_minute: number; one_to_ten: number; over_ten: number };
type FailureRow = { event: 'number_hold' | 'rent_fail'; reason: string; count: number };

const EMPTY: FunnelCounts = {
  visit: 0, pick: 0, number_view: 0, number_hold: 0, auth: 0, recharge_paid: 0, rent_success: 0, first_sms: 0, renew: 0,
};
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
  SELECT $1::date AS from_day, $2::date AS to_day, $3::text AS unit, NULLIF($4::text, '') AS source
),
window_events AS (
  SELECT e.event, e.user_id, e.visitor_id, e.page, e.props, e.created_at,
    COALESCE(e.user_id::text, e.visitor_id::text) AS person,
    CASE WHEN p.unit = 'week' THEN date_trunc('week', e.created_at AT TIME ZONE 'UTC')::date::text
         ELSE (e.created_at AT TIME ZONE 'UTC')::date::text END AS bucket
  FROM ownline_analytics_events e CROSS JOIN params p
  WHERE e.created_at >= (p.from_day::timestamp AT TIME ZONE 'UTC')
    AND e.created_at < ((p.to_day + 1)::timestamp AT TIME ZONE 'UTC')
    AND COALESCE(e.user_id::text, e.visitor_id::text) IS NOT NULL
),
first_touch AS (
  SELECT DISTINCT ON (person) person, first_source
  FROM (
    SELECT COALESCE(e.user_id::text, e.visitor_id::text) AS person, e.first_source, e.created_at, e.id
    FROM ownline_analytics_events e CROSS JOIN params p
    WHERE e.first_source IS NOT NULL AND COALESCE(e.user_id::text, e.visitor_id::text) IS NOT NULL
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

const funnelSql = `${sourceCte}
SELECT bucket,
  count(DISTINCT person) FILTER (WHERE event = 'page_view')::int AS visit,
  count(DISTINCT person) FILTER (WHERE (event = 'page_view' AND page LIKE '/buy%') OR event = 'area_select')::int AS pick,
  count(DISTINCT person) FILTER (WHERE event = 'number_view')::int AS number_view,
  count(DISTINCT person) FILTER (WHERE event = 'number_hold' AND props->>'success' = 'true')::int AS number_hold,
  count(DISTINCT person) FILTER (WHERE event IN ('signup', 'login'))::int AS auth,
  count(DISTINCT person) FILTER (WHERE event = 'recharge_paid')::int AS recharge_paid,
  count(DISTINCT person) FILTER (WHERE event = 'rent_success')::int AS rent_success,
  count(DISTINCT person) FILTER (WHERE event = 'first_sms')::int AS first_sms,
  count(DISTINCT person) FILTER (WHERE event = 'renew')::int AS renew
FROM scoped GROUP BY GROUPING SETS ((bucket), ()) ORDER BY bucket NULLS LAST`;

/** Trial numbers are their own short path: claim, first SMS on the trial lease, then a later paid rental. */
const trialSql = `${sourceCte},
claims AS (
  SELECT person, min(created_at) AS claimed_at FROM scoped
  WHERE event = 'trial_claim' AND props->>'success' = 'true' GROUP BY person
),
people AS (
  SELECT c.person, c.claimed_at,
    EXISTS (SELECT 1 FROM scoped s WHERE s.person = c.person AND s.event = 'rent_success'
      AND s.created_at > c.claimed_at) AS paid,
    EXISTS (SELECT 1 FROM scoped s WHERE s.person = c.person AND s.event = 'first_sms'
      AND s.props->>'trial' = 'true' AND s.created_at > c.claimed_at) AS sms
  FROM claims c
)
SELECT bucket, count(*)::int AS claims, count(*) FILTER (WHERE paid)::int AS later_paid,
  count(*) FILTER (WHERE sms)::int AS first_sms
FROM (
  SELECT CASE WHEN p.unit = 'week' THEN date_trunc('week', t.claimed_at AT TIME ZONE 'UTC')::date::text
              ELSE (t.claimed_at AT TIME ZONE 'UTC')::date::text END AS bucket, t.*
  FROM people t CROSS JOIN params p
) x GROUP BY GROUPING SETS ((bucket), ()) ORDER BY bucket NULLS LAST`;

const sourceSql = `${sourceCte}
SELECT source_key, medium, campaign, invite, shop_host,
  count(DISTINCT person) FILTER (WHERE event = 'page_view')::int AS visitors,
  count(DISTINCT person) FILTER (WHERE event = 'signup')::int AS signups,
  count(DISTINCT person) FILTER (WHERE event = 'rent_success' AND props->>'is_first' = 'true')::int AS first_orders,
  COALESCE(sum(CASE WHEN event = 'recharge_paid' AND props->>'amount' ~ '^\d+$'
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
spend AS (
  SELECT r.batch_id, count(*)::int AS redemptions,
    COALESCE(sum(CASE WHEN s.props->>'price' ~ '^\d+$' THEN (s.props->>'price')::bigint ELSE 0 END), 0)::bigint AS spend,
    COALESCE(sum(CASE WHEN s.props->>'cash_spend' ~ '^\d+$' THEN (s.props->>'cash_spend')::bigint ELSE 0 END), 0)::bigint AS cash_spend
  FROM redeems r LEFT JOIN scoped s ON s.person = r.person
    AND s.event IN ('rent_success', 'renew', 'pack_buy') AND s.created_at > r.redeemed_at
  GROUP BY r.batch_id
)
SELECT sp.batch_id, b.name AS batch_name, sp.redemptions, sp.spend, sp.cash_spend
FROM spend sp LEFT JOIN ownline_gift_batches b ON b.id::text = sp.batch_id
ORDER BY sp.redemptions DESC, sp.spend DESC`;

const invitationSql = `${sourceCte},
invited AS (
  SELECT person, min(created_at) AS signed_at FROM scoped
  WHERE event = 'signup' AND props->>'invited' = 'true' GROUP BY person
)
SELECT
  (SELECT count(DISTINCT person)::int FROM scoped WHERE event = 'invite_share') AS shares,
  (SELECT count(*)::int FROM invited) AS signups,
  COALESCE((SELECT sum(CASE WHEN s.props->>'price' ~ '^\d+$' THEN (s.props->>'price')::bigint ELSE 0 END)
    FROM scoped s JOIN invited i ON i.person = s.person AND s.created_at > i.signed_at
    WHERE s.event IN ('rent_success', 'renew', 'pack_buy')), 0)::bigint AS spend,
  COALESCE((SELECT sum(CASE WHEN s.props->>'cash_spend' ~ '^\d+$' THEN (s.props->>'cash_spend')::bigint ELSE 0 END)
    FROM scoped s JOIN invited i ON i.person = s.person AND s.created_at > i.signed_at
    WHERE s.event IN ('rent_success', 'renew', 'pack_buy')), 0)::bigint AS cash_spend`;

const smsSql = `${sourceCte},
durations AS (
  SELECT (props->>'seconds')::numeric AS seconds FROM scoped
  WHERE event = 'first_sms' AND props->>'seconds' ~ '^\d+(\.\d+)?$'
)
SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) AS p50,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY seconds) AS p90,
  count(*) FILTER (WHERE seconds < 60)::int AS under_minute,
  count(*) FILTER (WHERE seconds >= 60 AND seconds <= 600)::int AS one_to_ten,
  count(*) FILTER (WHERE seconds > 600)::int AS over_ten
FROM durations`;

const failureSql = `${sourceCte}
SELECT event, COALESCE(NULLIF(props->>'reason', ''), 'unknown') AS reason, count(*)::int AS count
FROM scoped
WHERE (event = 'number_hold' AND props->>'success' = 'false') OR event = 'rent_fail'
GROUP BY event, reason ORDER BY count DESC, reason LIMIT 20`;

function steps(counts: readonly [string, number][]) {
  let previous: number | null = null;
  return counts.map(([step, people]) => {
    const conversion = previous === null || previous === 0 ? null : people / previous;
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
    const values = [query.from, query.to, query.interval, query.source ?? null];
    const [funnel, trial, sources, gifts, invitations, sms, failures] = await Promise.all([
      this.db.query<FunnelRow>(funnelSql, values),
      this.db.query<TrialRow>(trialSql, values),
      this.db.query<SourceRow>(sourceSql, values),
      this.db.query<GiftRow>(giftSql, values),
      this.db.query<InvitationRow>(invitationSql, values),
      this.db.query<SmsRow>(smsSql, values),
      this.db.query<FailureRow>(failureSql, values),
    ]);

    const total = funnel.rows.find(row => row.bucket === null) ?? { ...EMPTY, bucket: null };
    const trialTotal = trial.rows.find(row => row.bucket === null) ?? { bucket: null, claims: 0, later_paid: 0, first_sms: 0 };
    const funnelByBucket = new Map(funnel.rows.filter(row => row.bucket !== null).map(row => [row.bucket!, row]));
    const trialByBucket = new Map(trial.rows.filter(row => row.bucket !== null).map(row => [row.bucket!, row]));
    const overallSteps = steps(STEPS.map(step => [step, int(total[step])] as const));
    const share = invitations.rows[0] ?? { shares: 0, signups: 0, spend: 0, cash_spend: 0 };
    const smsRow = sms.rows[0] ?? { p50: null, p90: null, under_minute: 0, one_to_ten: 0, over_ten: 0 };

    return ownlineAnalyticsReportSchema.parse({
      from: query.from, to: query.to, interval: query.interval,
      availableSources: [...new Set(sources.rows.map(row => row.source_key))].sort(),
      funnel: overallSteps,
      trialFunnel: steps([['visit', int(total.visit)], ['trial_claim', int(trialTotal.claims)],
        ['first_sms', int(trialTotal.first_sms)], ['later_paid', int(trialTotal.later_paid)]]),
      periods: buckets(query.from, query.to, query.interval).map(start => {
        const row = funnelByBucket.get(start) ?? EMPTY;
        const trialRow = trialByBucket.get(start);
        return {
          start,
          funnel: steps(STEPS.map(step => [step, int(row[step])] as const)),
          trialFunnel: steps([['visit', int(row.visit)], ['trial_claim', int(trialRow?.claims)],
            ['first_sms', int(trialRow?.first_sms)], ['later_paid', int(trialRow?.later_paid)]]),
        };
      }),
      sources: sources.rows.map(row => ({
        source: row.source_key, medium: row.medium, campaign: row.campaign, invite: row.invite, shopHost: row.shop_host,
        visitors: int(row.visitors), signups: int(row.signups), firstOrders: int(row.first_orders),
        rechargeAmount: int(row.recharge_amount),
      })),
      trial: { claims: int(trialTotal.claims), laterPaid: int(trialTotal.later_paid) },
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
    });
  }
}
