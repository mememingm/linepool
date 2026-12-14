import { Injectable } from '@nestjs/common';
import {
  ownlineAnalyticsQuerySchema, ownlineAppAnalyticsReportSchema,
  ownlineAppAnalyticsPeopleQuerySchema, ownlineAppAnalyticsPeopleSchema,
  ownlineAppAnalyticsTimelineQuerySchema, ownlineAnalyticsTimelineSchema,
  type DuplexFunnelItem,
  type OwnlineAnalyticsQuery, type OwnlineAppAnalyticsReportData,
  type OwnlineAppAnalyticsPeople, type OwnlineAnalyticsTimeline,
} from '@westripa/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { lookupIp } from './ip-geo.js';

const int = (value: unknown) => {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
};
const num = (value: unknown) => value === null || value === undefined ? null : Number(value);
const rate = (shown: number, missed: number) => shown + missed ? shown / (shown + missed) : null;

const DEV_MAKERS = ['redroid', 'genymotion', 'generic', 'emulator', 'sdk_gphone64_x86_64'];

/**
 * Range window over channel 'app' rows (076/084). Excludes internal accounts & emulator/dev builds when internal='exclude'.
 * Params: $1=from(date), $2=to(date), $3=unit('day'|'week'), $4=internal('exclude'|'include'), $5=internalEmails[], $6=tz.
 */
const base = String.raw`WITH params AS (
  SELECT ($1::date::timestamp AT TIME ZONE COALESCE($6::text, 'Asia/Shanghai')) AS t0,
    (($2::date + 1)::timestamp AT TIME ZONE COALESCE($6::text, 'Asia/Shanghai')) AS t1,
    $3::text AS unit, COALESCE($4::text, 'exclude') AS internal,
    COALESCE($5::text[], '{}') AS internal_emails,
    COALESCE($6::text, 'Asia/Shanghai') AS tz
),
internal_users AS (
  SELECT u.id FROM users u CROSS JOIN params p
  WHERE u.role <> 'USER' OR u.is_demo OR lower(u.email) = ANY(p.internal_emails)
),
internal_installs AS (
  SELECT DISTINCT e.install_id FROM ownline_analytics_events e
  WHERE e.channel = 'app' AND e.install_id IS NOT NULL
    AND (
      e.user_id IN (SELECT id FROM internal_users)
      OR lower(COALESCE(e.device, '')) = ANY(ARRAY['redroid','genymotion','generic','emulator','sdk_gphone64_x86_64'])
      OR e.app_version = '1.0.0'
    )
),
app_all AS (
  SELECT e.id, e.event, e.source_kind, e.install_id, e.user_id, e.props, e.device, e.app_version, e.lang,
    e.created_at, host(e.ip) AS ip, e.country,
    (e.install_id IN (SELECT install_id FROM internal_installs)) AS is_internal,
    CASE WHEN p.unit = 'week' THEN date_trunc('week', e.created_at AT TIME ZONE p.tz)::date::text
         ELSE (e.created_at AT TIME ZONE p.tz)::date::text END AS bucket
  FROM ownline_analytics_events e CROSS JOIN params p
  WHERE e.channel = 'app' AND e.install_id IS NOT NULL AND e.created_at >= p.t0 AND e.created_at < p.t1
),
app AS (
  SELECT a.* FROM app_all a CROSS JOIN params p WHERE p.internal = 'include' OR NOT a.is_internal
)`;

const activitySql = `${base}
SELECT bucket,
  count(DISTINCT install_id) FILTER (WHERE event = 'app_install' AND source_kind = 'APP'
    AND COALESCE(props->>'upgrade', 'false') <> 'true')::int AS installs,
  count(DISTINCT install_id) FILTER (WHERE source_kind = 'APP')::int AS active_installs,
  count(DISTINCT user_id)::int AS active_users,
  count(*) FILTER (WHERE event = 'app_open' AND source_kind = 'APP')::int AS sessions,
  count(DISTINCT user_id) FILTER (WHERE event = 'signup' AND source_kind = 'SERVER')::int AS signups
FROM app GROUP BY GROUPING SETS ((bucket), ()) ORDER BY bucket NULLS LAST`;

const internalExcludedSql = `${base}
SELECT count(DISTINCT install_id)::int AS n FROM app_all CROSS JOIN params p
WHERE p.internal = 'exclude' AND is_internal AND source_kind = 'APP'`;

const sessionSql = `${base}
SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY (props->>'seconds')::numeric) AS p50
FROM app WHERE event = 'app_background' AND props->>'seconds' ~ '^\\d+(\\.\\d+)?$'`;

/** Installs first seen in the range (not upgrades from a pre-analytics version), followed to the end of the range. */
const cohortCte = `${base},
cohort AS (
  SELECT install_id, min(created_at) AS at FROM app WHERE event = 'app_install' AND source_kind = 'APP'
    AND COALESCE(props->>'upgrade', 'false') <> 'true' GROUP BY install_id
)`;

const funnelSql = `${cohortCte},
people AS (
  SELECT c.install_id,
    bool_or(f.user_id IS NOT NULL) AS signed_in,
    bool_or(f.event = 'screen_view' AND f.props->>'screen' IN ('packs', 'pick')) AS shop_view,
    bool_or(f.event IN ('rent_success', 'pack_open') OR (f.event = 'trial_claim' AND f.props->>'success' = 'true')) AS got_number,
    bool_or(f.event = 'number_copy' OR (f.event = 'wait_start' AND COALESCE(f.props->>'demo', 'false') <> 'true')) AS wait_start,
    bool_or((f.event = 'first_sms' AND f.props->>'has_code' = 'true')
      OR (f.event = 'code_arrive' AND COALESCE(f.props->>'demo', 'false') <> 'true')) AS first_code,
    bool_or(f.event = 'code_copy' AND COALESCE(f.props->>'demo', 'false') <> 'true') AS code_copy
  FROM cohort c CROSS JOIN params p
  LEFT JOIN ownline_analytics_events f ON f.install_id = c.install_id AND f.channel = 'app'
    AND f.created_at >= c.at AND f.created_at < p.t1
  GROUP BY c.install_id
)
SELECT count(*)::int AS install,
  count(*) FILTER (WHERE signed_in)::int AS signed_in,
  count(*) FILTER (WHERE signed_in)::int AS signed_in_from_previous,
  count(*) FILTER (WHERE shop_view)::int AS shop_view,
  count(*) FILTER (WHERE signed_in AND shop_view)::int AS shop_view_from_previous,
  count(*) FILTER (WHERE got_number)::int AS got_number,
  count(*) FILTER (WHERE shop_view AND got_number)::int AS got_number_from_previous,
  count(*) FILTER (WHERE wait_start)::int AS wait_start,
  count(*) FILTER (WHERE got_number AND wait_start)::int AS wait_start_from_previous,
  count(*) FILTER (WHERE first_code)::int AS first_code,
  count(*) FILTER (WHERE wait_start AND first_code)::int AS first_code_from_previous,
  count(*) FILTER (WHERE code_copy)::int AS code_copy,
  count(*) FILTER (WHERE first_code AND code_copy)::int AS code_copy_from_previous
FROM people`;

/**
 * NoonPing bidirectional activation funnel (084):
 * Active/installed app -> signed in -> rented number (lease) -> sent outbound SMS -> received inbound SMS/reply.
 */
const duplexFunnelSql = `${base},
active_cohort AS (
  SELECT DISTINCT install_id FROM app WHERE source_kind='APP'
),
signed_in AS (
  SELECT DISTINCT c.install_id,e.user_id
  FROM active_cohort c
  JOIN ownline_analytics_events e ON e.install_id=c.install_id AND e.channel='app'
  CROSS JOIN params p
  WHERE e.user_id IS NOT NULL AND e.created_at<p.t1
),
rentals AS (
  SELECT DISTINCT s.install_id,l.id AS lease_id,l.user_id
  FROM signed_in s JOIN ownline_leases l ON l.user_id=s.user_id CROSS JOIN params p
  WHERE EXISTS (SELECT 1 FROM ownline_lease_periods lp WHERE lp.lease_id=l.id
    AND lp.starts_at<p.t1 AND lp.ends_at>p.t0)
),
sent AS (
  SELECT r.install_id,o.lease_id,o.number_id,o.recipient,
    COALESCE(o.sent_confirmed_at,o.updated_at) AS sent_at
  FROM rentals r JOIN duplex_outbound_messages o ON o.lease_id=r.lease_id AND o.user_id=r.user_id
  CROSS JOIN params p
  WHERE o.message_kind IN ('SMS','MMS') AND o.status IN ('SENT','DELIVERED') AND o.provider_message_id IS NOT NULL
    AND COALESCE(o.sent_confirmed_at,o.updated_at)>=p.t0 AND COALESCE(o.sent_confirmed_at,o.updated_at)<p.t1
),
replied AS (
  SELECT DISTINCT s.install_id FROM sent s CROSS JOIN params p
  WHERE EXISTS (
    SELECT 1 FROM ownline_message_deliveries d
    JOIN ownline_messages m ON m.id=d.message_id AND m.number_id=d.number_id
    WHERE d.lease_id=s.lease_id AND d.number_id=s.number_id AND d.outcome='DELIVERED'
      AND m.sender=s.recipient AND m.received_at>s.sent_at AND d.occurred_at<p.t1
  )
)
SELECT (SELECT count(*) FROM active_cohort)::int AS app_active,
  (SELECT count(DISTINCT install_id) FROM signed_in)::int AS signed_in,
  (SELECT count(DISTINCT install_id) FROM rentals)::int AS got_number,
  (SELECT count(DISTINCT install_id) FROM sent)::int AS outbound_sms,
  (SELECT count(*) FROM replied)::int AS inbound_reply`;

/** Drill-down behind one app funnel step ($7=step, $8=mode, $9=later steps). */
const appPeopleSql = `${cohortCte},
flags AS (
  SELECT c.install_id,
    true AS install,
    bool_or(f.user_id IS NOT NULL) AS signed_in,
    bool_or(f.event = 'screen_view' AND f.props->>'screen' IN ('packs', 'pick')) AS shop_view,
    bool_or(f.event IN ('rent_success', 'pack_open') OR (f.event = 'trial_claim' AND f.props->>'success' = 'true')) AS got_number,
    bool_or(f.event = 'number_copy' OR (f.event = 'wait_start' AND COALESCE(f.props->>'demo', 'false') <> 'true')) AS wait_start,
    bool_or((f.event = 'first_sms' AND f.props->>'has_code' = 'true')
      OR (f.event = 'code_arrive' AND COALESCE(f.props->>'demo', 'false') <> 'true')) AS first_code,
    bool_or(f.event = 'code_copy' AND COALESCE(f.props->>'demo', 'false') <> 'true') AS code_copy,
    (array_agg(f.user_id ORDER BY f.created_at DESC) FILTER (WHERE f.user_id IS NOT NULL))[1] AS user_id,
    (array_agg(f.app_version ORDER BY f.created_at DESC) FILTER (WHERE f.app_version IS NOT NULL))[1] AS version,
    (array_agg(f.device ORDER BY f.created_at DESC) FILTER (WHERE f.device IS NOT NULL))[1] AS maker,
    (array_agg(f.lang ORDER BY f.created_at DESC) FILTER (WHERE f.lang IS NOT NULL))[1] AS lang,
    (array_agg((f.props->>'notify')::boolean ORDER BY f.created_at DESC) FILTER (WHERE f.event = 'app_open' AND f.props ? 'notify'))[1] AS notify_on,
    (array_agg((f.props->>'battery')::boolean ORDER BY f.created_at DESC) FILTER (WHERE f.event = 'app_open' AND f.props ? 'battery'))[1] AS battery_exempt,
    (array_agg(host(f.ip) ORDER BY f.created_at DESC) FILTER (WHERE f.ip IS NOT NULL))[1] AS ip,
    (array_agg(f.country ORDER BY f.created_at DESC) FILTER (WHERE f.country IS NOT NULL))[1] AS country,
    min(f.created_at) AS first_seen, max(f.created_at) AS last_seen,
    count(*) FILTER (WHERE f.event = 'app_open' AND f.source_kind = 'APP')::int AS sessions,
    count(*)::int AS events,
    COALESCE(array_agg(DISTINCT f.props->>'screen') FILTER (WHERE f.event = 'screen_view' AND NULLIF(f.props->>'screen', '') IS NOT NULL), '{}') AS screens,
    (c.install_id IN (SELECT install_id FROM internal_installs)) AS internal
  FROM cohort c CROSS JOIN params p
  LEFT JOIN ownline_analytics_events f ON f.install_id = c.install_id AND f.channel = 'app'
    AND f.created_at >= c.at AND f.created_at < p.t1
  GROUP BY c.install_id
),
picked AS (
  SELECT f.* FROM flags f
  WHERE (to_jsonb(f)->>($7::text))::boolean
    AND ($8::text = 'reached' OR NOT EXISTS (SELECT 1 FROM unnest($9::text[]) AS later(step) WHERE (to_jsonb(f)->>later.step)::boolean))
)
SELECT p.*, u.email, u.public_no, count(*) OVER ()::int AS total
FROM picked p LEFT JOIN users u ON u.id = p.user_id
ORDER BY p.last_seen DESC LIMIT 200`;

const appTimelineSql = `${base}
SELECT created_at, event, props->>'screen' AS page, source_kind, NULL::text AS referrer_host, device, props, ip, country
FROM app_all WHERE install_id = $7::uuid ORDER BY created_at DESC, id DESC LIMIT 401`;

/** Day N = the calendar day N days after the install day in the selected tz; only installs whose day N has begun are eligible. */
const retentionSql = `${cohortCte},
days AS (SELECT install_id, (at AT TIME ZONE (SELECT tz FROM params))::date AS day FROM cohort),
today AS (SELECT (now() AT TIME ZONE (SELECT tz FROM params))::date AS day)
SELECT
  count(*) FILTER (WHERE d.day + 1 <= t.day)::int AS d1_eligible,
  count(*) FILTER (WHERE d.day + 1 <= t.day AND EXISTS (SELECT 1 FROM ownline_analytics_events o
    WHERE o.install_id = d.install_id AND o.event = 'app_open' AND o.source_kind = 'APP'
      AND (o.created_at AT TIME ZONE (SELECT tz FROM params))::date = d.day + 1))::int AS d1,
  count(*) FILTER (WHERE d.day + 7 <= t.day)::int AS d7_eligible,
  count(*) FILTER (WHERE d.day + 7 <= t.day AND EXISTS (SELECT 1 FROM ownline_analytics_events o
    WHERE o.install_id = d.install_id AND o.event = 'app_open' AND o.source_kind = 'APP'
      AND (o.created_at AT TIME ZONE (SELECT tz FROM params))::date = d.day + 7))::int AS d7
FROM days d CROSS JOIN today t`;

const screenSql = `${base}
SELECT props->>'screen' AS screen, count(*)::int AS views, count(DISTINCT install_id)::int AS installs
FROM app WHERE event = 'screen_view' AND source_kind = 'APP' AND NULLIF(props->>'screen', '') IS NOT NULL
GROUP BY 1 ORDER BY views DESC LIMIT 40`;

const packSql = `${base}
SELECT COALESCE(NULLIF(props->>'tier', ''), 'unknown') AS tier,
  count(*) FILTER (WHERE event = 'pack_swipe')::int AS swipes,
  count(*) FILTER (WHERE event = 'pack_open')::int AS opens,
  count(*) FILTER (WHERE event = 'pack_fail')::int AS fails
FROM app WHERE event IN ('pack_swipe', 'pack_open', 'pack_fail') AND source_kind = 'APP'
GROUP BY 1 ORDER BY tier`;

const faceSql = `${base}
SELECT props->>'face' AS face,
  count(*) FILTER (WHERE event = 'pack_open')::int AS opened,
  count(*) FILTER (WHERE event = 'pack_open' AND props->>'new' = 'true')::int AS first_time,
  count(*) FILTER (WHERE event = 'face_set')::int AS chosen
FROM app WHERE event IN ('pack_open', 'face_set') AND source_kind = 'APP' AND NULLIF(props->>'face', '') IS NOT NULL
GROUP BY 1 ORDER BY count(*) DESC, face LIMIT 40`;

const notifyCte = `${base},
deliveries AS (
  SELECT event, device, props, COALESCE(props->>'battery', 'unknown') AS battery
  FROM app WHERE source_kind = 'APP' AND COALESCE(props->>'demo', 'false') <> 'true'
    AND props ? 'outcome' AND props->>'waiting' = 'true'
    AND (event = 'notify_shown' OR event = 'notify_missed')
    AND (event <> 'notify_shown' OR props->>'outcome' = 'posted')
)`;
const notifySql = `${notifyCte}
SELECT
  count(*) FILTER (WHERE event = 'notify_shown')::int AS shown,
  count(*) FILTER (WHERE event = 'notify_missed')::int AS missed,
  count(*) FILTER (WHERE event = 'notify_shown' AND battery = 'true')::int AS exempt_shown,
  count(*) FILTER (WHERE event = 'notify_missed' AND battery = 'true')::int AS exempt_missed,
  count(*) FILTER (WHERE event = 'notify_shown' AND battery = 'false')::int AS plain_shown,
  count(*) FILTER (WHERE event = 'notify_missed' AND battery = 'false')::int AS plain_missed,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (props->>'delay_s')::numeric)
    FILTER (WHERE event = 'notify_shown' AND props->>'delay_s' ~ '^\\d+(\\.\\d+)?$') AS p50,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY (props->>'delay_s')::numeric)
    FILTER (WHERE event = 'notify_shown' AND props->>'delay_s' ~ '^\\d+(\\.\\d+)?$') AS p90
FROM deliveries`;
const notifyMakerSql = `${notifyCte}
SELECT COALESCE(device, 'unknown') AS maker,
  count(*) FILTER (WHERE event = 'notify_shown')::int AS shown,
  count(*) FILTER (WHERE event = 'notify_missed')::int AS missed
FROM deliveries GROUP BY 1 ORDER BY count(*) DESC, maker LIMIT 20`;

const latestCte = `${base},
latest AS (
  SELECT DISTINCT ON (install_id) install_id, app_version, device, lang, props
  FROM app WHERE event = 'app_open' AND source_kind = 'APP' ORDER BY install_id, created_at DESC
)`;
const latestSql = `${latestCte}
SELECT
  count(*) FILTER (WHERE props->>'notify' = 'false')::int AS notify_off,
  count(*) FILTER (WHERE props->>'dark' = 'true')::int AS dark,
  count(*) FILTER (WHERE props->>'dark' = 'false')::int AS light,
  count(*) FILTER (WHERE lang = 'zh')::int AS zh,
  count(*) FILTER (WHERE lang = 'en')::int AS en
FROM latest`;
const versionSql = `${latestCte}
SELECT COALESCE(app_version, 'unknown') AS version, count(*)::int AS installs FROM latest GROUP BY 1 ORDER BY installs DESC, version DESC LIMIT 20`;
const makerSql = `${latestCte}
SELECT COALESCE(device, 'unknown') AS maker, count(*)::int AS installs FROM latest GROUP BY 1 ORDER BY installs DESC, maker LIMIT 20`;

const failureSql = `${base}
SELECT event, COALESCE(NULLIF(props->>'reason', ''), 'unknown') AS reason, count(*)::int AS count
FROM app
WHERE event IN ('pack_fail', 'auth_fail', 'update_fail', 'rent_fail', 'topup_fail', 'renew_fail')
  OR (event IN ('number_hold', 'pick_hold') AND props->>'success' = 'false')
GROUP BY 1, 2 ORDER BY count DESC, event, reason LIMIT 30`;

const errorSql = `${base}
SELECT COALESCE(NULLIF(props->>'kind', ''), 'unknown') AS kind, count(*)::int AS count, count(DISTINCT install_id)::int AS installs
FROM app WHERE event = 'app_error' AND source_kind = 'APP' GROUP BY 1 ORDER BY count DESC LIMIT 20`;

const FUNNEL = ['install', 'signed_in', 'shop_view', 'got_number', 'wait_start', 'first_code', 'code_copy'] as const;
const DUPLEX_FUNNEL = ['app_active', 'signed_in', 'got_number', 'outbound_sms', 'inbound_reply'] as const;

function buckets(from: string, to: string, interval: 'day' | 'week') {
  const end = Date.parse(`${to}T00:00:00Z`);
  let cursor = Date.parse(`${from}T00:00:00Z`);
  const stride = interval === 'day' ? 86400000 : 7 * 86400000;
  if (interval === 'week') cursor -= ((new Date(cursor).getUTCDay() + 6) % 7) * 86400000;
  const list: string[] = [];
  for (; cursor <= end; cursor += stride) list.push(new Date(cursor).toISOString().slice(0, 10));
  return list;
}

type Row = Record<string, unknown>;

function internalEmails() {
  return (process.env.OWNLINE_ANALYTICS_INTERNAL_EMAILS ?? '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
}

async function runBounded<T>(tasks: ReadonlyArray<() => Promise<T>>, concurrency = 3): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let index = 0;
  const worker = async () => {
    while (index < tasks.length) {
      const current = index++;
      results[current] = await tasks[current]!();
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));
  return results;
}

/** Admin report for the mobile app (076/084). Supports internal/emulator exclusion, timezone selection, funnel drill-down, and NoonPing bidirectional funnel on Duplex. */
@Injectable()
export class OwnlineAppAnalyticsReport {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  async get(rawQuery: OwnlineAnalyticsQuery | unknown): Promise<OwnlineAppAnalyticsReportData> {
    const query = ownlineAnalyticsQuerySchema.parse(rawQuery);
    const values = [query.from, query.to, query.interval, query.internal, internalEmails(), query.tz];
    const run = (sql: string) => () => this.db.query<Row>(sql, values).then(result => result.rows);
    const isDuplex = this.environment.siteId === 'duplex';
    // Cap concurrency to 3 so report queries never starve pg.Pool (max=10) under live traffic.
    const results = await runBounded<Row[]>([
      run(activitySql), run(sessionSql), run(funnelSql), run(retentionSql), run(screenSql), run(packSql), run(faceSql),
      run(notifySql), run(notifyMakerSql), run(latestSql), run(versionSql), run(makerSql), run(failureSql), run(errorSql),
      run(internalExcludedSql), isDuplex ? run(duplexFunnelSql) : async () => [] as Row[],
    ], 3);
    const [activity, session, funnel, retention, screens, packs, faces, notify, makersNotify, latest, versions, makers,
      failures, errors, excluded, duplexRows] = results as [
      Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[],
    ];

    const total = activity.find(row => row.bucket === null) ?? {};
    const byBucket = new Map(activity.filter(row => row.bucket !== null).map(row => [String(row.bucket), row]));
    const f = funnel[0] ?? {};
    let previous = 0;
    const steps = FUNNEL.map(step => {
      const people = int(f[step]);
      const conversion = previous === 0 ? null : Math.min(1, int(f[`${step}_from_previous`]) / previous);
      previous = people;
      return { step, people, conversion };
    });

    let duplexFunnel: DuplexFunnelItem[] | undefined;
    if (isDuplex) {
      const df = duplexRows[0] ?? {};
      let prev = 0;
      duplexFunnel = DUPLEX_FUNNEL.map(step => {
        const people = int(df[step]);
        const conversion = prev === 0 ? null : people / prev;
        prev = people;
        return { step, people, conversion };
      });
    }

    const r = retention[0] ?? {};
    const n = notify[0] ?? {};
    const l = latest[0] ?? {};
    const delivery = (shown: unknown, missed: unknown) => ({ shown: int(shown), missed: int(missed), rate: rate(int(shown), int(missed)) });

    return ownlineAppAnalyticsReportSchema.parse({
      from: query.from, to: query.to, interval: query.interval,
      overview: {
        installs: int(total.installs), activeInstalls: int(total.active_installs), activeUsers: int(total.active_users),
        sessions: int(total.sessions), medianSessionSeconds: num(session[0]?.p50), signups: int(total.signups),
      },
      periods: buckets(query.from, query.to, query.interval).map(start => {
        const row = byBucket.get(start) ?? {};
        return { start, installs: int(row.installs), activeInstalls: int(row.active_installs),
          activeUsers: int(row.active_users), sessions: int(row.sessions) };
      }),
      funnel: steps,
      ...(duplexFunnel ? { duplexFunnel } : {}),
      retention: { d1: int(r.d1), d1Eligible: int(r.d1_eligible), d7: int(r.d7), d7Eligible: int(r.d7_eligible) },
      screens: screens.map(row => ({ screen: String(row.screen), views: int(row.views), installs: int(row.installs) })),
      packs: packs.map(row => ({ tier: String(row.tier), swipes: int(row.swipes), opens: int(row.opens), fails: int(row.fails) })),
      faces: faces.map(row => ({ face: String(row.face), opened: int(row.opened), firstTime: int(row.first_time), chosen: int(row.chosen) })),
      notifications: {
        ...delivery(n.shown, n.missed),
        p50DelaySeconds: num(n.p50), p90DelaySeconds: num(n.p90),
        batteryExempt: delivery(n.exempt_shown, n.exempt_missed), notExempt: delivery(n.plain_shown, n.plain_missed),
        notifyOffInstalls: int(l.notify_off),
        byMaker: makersNotify.map(row => ({ maker: String(row.maker), ...delivery(row.shown, row.missed) })),
      },
      versions: versions.map(row => ({ version: String(row.version), installs: int(row.installs) })),
      makers: makers.map(row => ({ maker: String(row.maker), installs: int(row.installs) })),
      preferences: { dark: int(l.dark), light: int(l.light), zh: int(l.zh), en: int(l.en) },
      failures: failures.map(row => ({ event: String(row.event), reason: String(row.reason), count: int(row.count) })),
      errors: errors.map(row => ({ kind: String(row.kind), count: int(row.count), installs: int(row.installs) })),
      internalExcluded: int(excluded[0]?.n),
    });
  }

  /** Drill-down behind one app funnel step. */
  async people(rawQuery: unknown): Promise<OwnlineAppAnalyticsPeople> {
    const query = ownlineAppAnalyticsPeopleQuerySchema.parse(rawQuery);
    const later = FUNNEL.slice(FUNNEL.indexOf(query.step) + 1);
    const { rows } = await this.db.query<Row>(appPeopleSql,
      [query.from, query.to, 'day', query.internal, internalEmails(), query.tz, query.step, query.mode, later]);
    return ownlineAppAnalyticsPeopleSchema.parse({
      total: int(rows[0]?.total),
      people: rows.map(row => {
        const ip = row.ip ? String(row.ip) : null;
        return {
          installId: String(row.install_id),
          userId: row.user_id ? String(row.user_id) : null,
          publicNo: row.public_no != null ? `U${row.public_no}` : null,
          email: row.email ? String(row.email) : null,
          internal: Boolean(row.internal),
          version: row.version ? String(row.version) : null,
          maker: row.maker ? String(row.maker) : null,
          lang: row.lang ? String(row.lang) : null,
          notifyOn: row.notify_on === null || row.notify_on === undefined ? null : Boolean(row.notify_on),
          batteryExempt: row.battery_exempt === null || row.battery_exempt === undefined ? null : Boolean(row.battery_exempt),
          firstSeen: new Date(String(row.first_seen)).toISOString(),
          lastSeen: new Date(String(row.last_seen)).toISOString(),
          sessions: int(row.sessions),
          events: int(row.events),
          furthest: [...FUNNEL].reverse().find(step => Boolean(row[step])) ?? 'install',
          screens: Array.isArray(row.screens) ? row.screens.map(String) : [],
          ip, country: row.country ? String(row.country) : null, geo: lookupIp(ip),
        };
      }),
    });
  }

  /** One install's raw app events inside the range (newest first). */
  async timeline(rawQuery: unknown): Promise<OwnlineAnalyticsTimeline> {
    const query = ownlineAppAnalyticsTimelineQuerySchema.parse(rawQuery);
    const { rows } = await this.db.query<Row>(appTimelineSql,
      [query.from, query.to, 'day', 'include', internalEmails(), query.tz, query.installId]);
    return ownlineAnalyticsTimelineSchema.parse({
      truncated: rows.length > 400,
      events: rows.slice(0, 400).map(row => {
        const ip = row.ip ? String(row.ip) : null;
        return {
          at: new Date(String(row.created_at)).toISOString(),
          event: String(row.event),
          page: row.page ? String(row.page) : null,
          kind: row.source_kind ? String(row.source_kind) : null,
          referrer: null,
          device: row.device ? String(row.device) : null,
          props: (row.props && typeof row.props === 'object' ? row.props : {}) as Record<string, unknown>,
          ip, country: row.country ? String(row.country) : null, geo: lookupIp(ip),
        };
      }),
    });
  }
}

export { DEV_MAKERS };
