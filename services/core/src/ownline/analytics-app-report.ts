import { Injectable } from '@nestjs/common';
import {
  ownlineAnalyticsQuerySchema, ownlineAppAnalyticsReportSchema,
  type OwnlineAnalyticsQuery, type OwnlineAppAnalyticsReportData,
} from '@linepool/contracts/ownline';
import { Database } from '../database.js';

const int = (value: unknown) => {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
};
const num = (value: unknown) => value === null || value === undefined ? null : Number(value);
const rate = (shown: number, missed: number) => shown + missed ? shown / (shown + missed) : null;

/**
 * Range window over channel 'app' rows (076): the app's own events (source APP) plus the business events the server
 * recorded for app requests (source SERVER). A person is an install; `user_id` is filled once the install signs in.
 */
const base = String.raw`WITH params AS (
  SELECT ($1::date::timestamp AT TIME ZONE 'UTC') AS t0, (($2::date + 1)::timestamp AT TIME ZONE 'UTC') AS t1,
    $3::text AS unit
),
app AS (
  SELECT e.event, e.source_kind, e.install_id, e.user_id, e.props, e.device, e.app_version, e.lang, e.created_at,
    CASE WHEN p.unit = 'week' THEN date_trunc('week', e.created_at AT TIME ZONE 'UTC')::date::text
         ELSE (e.created_at AT TIME ZONE 'UTC')::date::text END AS bucket
  FROM ownline_analytics_events e CROSS JOIN params p
  WHERE e.channel = 'app' AND e.install_id IS NOT NULL AND e.created_at >= p.t0 AND e.created_at < p.t1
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

/** Day N = the UTC calendar day N days after the install day; only installs whose day N has begun are eligible. */
const retentionSql = `${cohortCte},
days AS (SELECT install_id, (at AT TIME ZONE 'UTC')::date AS day FROM cohort),
today AS (SELECT (now() AT TIME ZONE 'UTC')::date AS day)
SELECT
  count(*) FILTER (WHERE d.day + 1 <= t.day)::int AS d1_eligible,
  count(*) FILTER (WHERE d.day + 1 <= t.day AND EXISTS (SELECT 1 FROM ownline_analytics_events o
    WHERE o.install_id = d.install_id AND o.event = 'app_open' AND o.source_kind = 'APP'
      AND (o.created_at AT TIME ZONE 'UTC')::date = d.day + 1))::int AS d1,
  count(*) FILTER (WHERE d.day + 7 <= t.day)::int AS d7_eligible,
  count(*) FILTER (WHERE d.day + 7 <= t.day AND EXISTS (SELECT 1 FROM ownline_analytics_events o
    WHERE o.install_id = d.install_id AND o.event = 'app_open' AND o.source_kind = 'APP'
      AND (o.created_at AT TIME ZONE 'UTC')::date = d.day + 7))::int AS d7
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

/**
 * Background code notifications. shown = Android accepted the post while waiting on the matching lease;
 * missed = a qualifying code arrived in that wait window without an accepted post. Demo codes are excluded.
 * Rows without `outcome` predate this marker, so their shown/missed state cannot be verified and they stay out.
 */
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

/** Each active install as last seen in the range: version, maker, notification permission, look and language. */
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
WHERE event IN ('pack_fail', 'auth_fail', 'update_fail', 'rent_fail')
  OR (event IN ('number_hold', 'pick_hold') AND props->>'success' = 'false')
GROUP BY 1, 2 ORDER BY count DESC, event, reason LIMIT 30`;

const errorSql = `${base}
SELECT COALESCE(NULLIF(props->>'kind', ''), 'unknown') AS kind, count(*)::int AS count, count(DISTINCT install_id)::int AS installs
FROM app WHERE event = 'app_error' AND source_kind = 'APP' GROUP BY 1 ORDER BY count DESC LIMIT 20`;

const FUNNEL = ['install', 'signed_in', 'shop_view', 'got_number', 'wait_start', 'first_code', 'code_copy'] as const;

/** Every UTC day (or Monday-started week) touched by the inclusive range. */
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

/** Admin report for the OwnLine app (076). Reads raw events like the web report; 180-day retention applies. */
@Injectable()
export class OwnlineAppAnalyticsReport {
  constructor(private readonly db: Database) {}

  async get(rawQuery: OwnlineAnalyticsQuery | unknown): Promise<OwnlineAppAnalyticsReportData> {
    const query = ownlineAnalyticsQuerySchema.parse(rawQuery);
    const values = [query.from, query.to, query.interval];
    const run = (sql: string) => this.db.query<Row>(sql, values).then(result => result.rows);
    const [activity, session, funnel, retention, screens, packs, faces, notify, makersNotify, latest, versions, makers,
      failures, errors] = await Promise.all([
      run(activitySql), run(sessionSql), run(funnelSql), run(retentionSql), run(screenSql), run(packSql), run(faceSql),
      run(notifySql), run(notifyMakerSql), run(latestSql), run(versionSql), run(makerSql), run(failureSql), run(errorSql),
    ]);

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
    });
  }
}
