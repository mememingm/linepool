import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ownlineAnalyticsReportSchema, ownlineAppAnalyticsReportSchema } from '@linepool/contracts/ownline';
import { creditPoints, lockPointAccount } from '../../src/points-wallet.js';
import { OwnlineAnalyticsRetention } from '../../src/ownline/analytics-retention.js';
import type { Database } from '../../src/database.js';
import type { Environment } from '../../src/environment.js';
import { openOwnlineTestServer, ownlineHostFetch } from './ownline-test-server.js';

type ApiBody = { data?: unknown; error?: { code?: string; message?: string } };
type HttpResult = { status: number; headers: Headers; body: ApiBody; text: string };
type Server = { base: string; cookies: Record<string, string>; close: () => Promise<void> };
type RegisteredBuyer = { id: string; email: string; password: string; cookie: string };

type RequestInput = {
  method?: string; body?: unknown; cookie?: string; visitor?: string; host?: string; origin?: string;
  idempotencyKey?: string; headers?: Record<string, string>;
};

const DAY = 86_400_000;

function data<T>(result: HttpResult): T {
  assert.ok(result.body.data !== undefined, `expected response data, received ${result.text}`);
  return result.body.data as T;
}

/** Session cookie minted by /auth/register. */
function sessionCookie(result: HttpResult, cookieName: string) {
  for (const cookie of result.headers.getSetCookie()) {
    const pair = cookie.split(';', 1)[0]!;
    if (pair.startsWith(`${cookieName}=`) && /^[a-f0-9]{64}$/.test(pair.slice(cookieName.length + 1))) return pair;
  }
  throw new Error(`expected ${cookieName} session cookie, received ${result.text}`);
}

/**
 * Real HTTP request against the disposable OwnLine database. Origin and the persisted browser `X-Visitor-Id` travel as
 * the buyer page sends them; the server decides both facts.
 */
async function call(server: Server, path: string, input: RequestInput = {}): Promise<HttpResult> {
  const headers: Record<string, string> = { Accept: 'application/json', ...input.headers };
  if (input.host) headers.Host = input.host;
  if (input.origin) headers.Origin = input.origin;
  if (input.cookie) headers.Cookie = input.cookie;
  if (input.visitor) headers['X-Visitor-Id'] = input.visitor;
  if (input.idempotencyKey) headers['Idempotency-Key'] = input.idempotencyKey;
  if (input.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await ownlineHostFetch(`${server.base}${path}`, {
    method: input.method ?? 'GET', headers, ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
  });
  const text = await response.text();
  let body: ApiBody = {};
  if (text) { try { body = JSON.parse(text) as ApiBody; } catch { /* redirects and plain-text 404s */ } }
  return { status: response.status, headers: response.headers, body, text };
}

/** One contract-valid web event, with the fields the buyer page always sends. */
function webEvent(overrides: Record<string, unknown> = {}) {
  return { event: 'page_view', session_id: randomUUID(), page: '/buy', props: {}, ...overrides };
}

function batch(...events: Array<Record<string, unknown>>) {
  return { events };
}

type StoredEvent = {
  event: string; source_kind: string; visitor_id: string | null; session_id: string | null; user_id: string | null;
  page: string | null; referrer_host: string | null; first_source: Record<string, unknown> | null;
  device: string | null; lang: string | null; props: Record<string, unknown>; event_key: string | null; created_at: Date;
};

const EVENT_COLUMNS = `event,source_kind,visitor_id,session_id,user_id,page,referrer_host,first_source,device,lang,props,event_key,created_at`;

async function rows(db: Database, visitorId: string): Promise<StoredEvent[]> {
  const result = await db.query<StoredEvent>(
    `SELECT ${EVENT_COLUMNS} FROM ownline_analytics_events WHERE visitor_id=$1 ORDER BY id`, [visitorId]);
  return result.rows;
}

async function rowsAfterAuthEvent(db: Database, visitorId: string, event: 'signup' | 'login'): Promise<StoredEvent[]> {
  // The event is written after visitor linking, independently of the auth response.
  const deadline = Date.now() + 3000;
  for (;;) {
    const stored = await rows(db, visitorId);
    if (stored.some(row => row.event === event) || Date.now() >= deadline) return stored;
    await delay(25);
  }
}

async function serverEvents(db: Database, userId: string): Promise<StoredEvent[]> {
  const result = await db.query<StoredEvent>(
    `SELECT ${EVENT_COLUMNS} FROM ownline_analytics_events WHERE source_kind='SERVER' AND user_id=$1 ORDER BY id`, [userId]);
  return result.rows;
}

async function count(db: Database, sql: string, values: unknown[] = []) {
  const { rows: [row] } = await db.query<{ count: string }>(`SELECT count(*)::text AS count ${sql}`, values);
  return Number(row?.count ?? 0);
}

/** Adds a verified agent domain so the SHOP scope path and `first_source.shop_host` verification are exercised. */
async function addShopDomain(db: Database) {
  const { rows: [shop] } = await db.query<{ id: string; created_by: string }>(`SELECT id,created_by FROM shops
    WHERE site_id='ownline' AND kind='AGENT' AND status='ACTIVE' ORDER BY created_at,id LIMIT 1`);
  assert.ok(shop, 'the OwnLine seed must provide an active agent shop');
  const hostname = `analytics-${randomBytes(6).toString('hex')}.itest.invalid`;
  await db.query(`INSERT INTO ownline_shop_domains(shop_id,hostname,status,is_primary,verification_token_hash,created_by,verified_at,activated_at)
    VALUES($1,$2,'ACTIVE',true,'itest-analytics-domain',$3,now(),now())`, [shop.id, hostname, shop.created_by]);
  return { shopId: shop.id, hostname };
}

/** Registers a local buyer and returns its id, email, password and session cookie. */
async function registerBuyer(server: Server, environment: Environment, label: string, visitor?: string): Promise<RegisteredBuyer> {
  const email = `itest-analytics-${label}-${randomUUID()}@example.invalid`;
  const password = `Itest-Analytics-${randomUUID()}-Pass1!`;
  const result = await call(server, '/auth/register', {
    method: 'POST', origin: environment.values.WEB_ORIGIN, visitor,
    body: { email, password, displayName: `Analytics ${label}` },
  });
  assert.equal(result.status, 201, result.text);
  return { id: data<{ id: string }>(result).id, email, password, cookie: sessionCookie(result, environment.cookieName) };
}

async function fund(db: Database, userId: string, points: number) {
  await db.transaction(async client => {
    await creditPoints(client, await lockPointAccount(client, userId), {
      points, type: 'SEED_CREDIT', businessId: `itest-analytics-funding:${userId}`, description: 'OwnLine analytics fixture funding',
    });
  });
}

async function catalogNumberIds(db: Database, server: Server) {
  const result = await call(server, '/ownline/catalog/numbers?limit=100');
  assert.equal(result.status, 200, result.text);
  const ids = data<{ items: Array<{ id: string }> }>(result).items.map(item => item.id);
  const { rows } = await db.query<{ id: string }>(`SELECT n.id FROM phone_numbers n
    WHERE n.id=ANY($1::uuid[]) AND (n.resource_expires_at IS NULL OR n.resource_expires_at > now() + interval '35 days')
      AND NOT EXISTS (SELECT 1 FROM ownline_lease_periods p WHERE p.number_id=n.id)
      AND NOT EXISTS (SELECT 1 FROM ownline_leases l WHERE l.number_id=n.id)`, [ids]);
  const clean = new Set(rows.map(row => row.id));
  return ids.filter(id => clean.has(id));
}

/** Holds and rents one catalog number through the real buyer routes; returns the replayable request. */
async function rent(server: Server, environment: Environment, cookie: string, numberId: string, visitor: string) {
  const offer = await call(server, `/ownline/catalog/numbers/${numberId}`);
  assert.equal(offer.status, 200, offer.text);
  const plans = data<{ plans: Array<{ days: number; quoteVersion: number }> }>(offer).plans;
  const plan = plans.find(item => item.days === 30);
  assert.ok(plan, 'the official 30-day plan must be purchasable');
  const hold = await call(server, '/ownline/holds', {
    method: 'POST', cookie, origin: environment.values.WEB_ORIGIN, visitor, body: { numberId },
  });
  assert.equal(hold.status, 201, hold.text);
  const body = { holdId: data<{ id: string }>(hold).id, planDays: plan.days, quoteVersion: plan.quoteVersion };
  const key = randomUUID();
  const order = await call(server, '/ownline/orders', {
    method: 'POST', cookie, origin: environment.values.WEB_ORIGIN, visitor, idempotencyKey: key, body,
  });
  assert.ok([200, 201].includes(order.status), order.text);
  return { order: data<{ id: string; status: string }>(order), key, body };
}

/**
 * OwnLine analytics integration suite (ITEST_SITE=ownline). Proves the 074 event store, the official-web ingest
 * boundary, visitor linkage, best-effort post-commit business events, the admin report guards and 180-day retention.
 */
export async function runOwnlineAnalyticsTests(db: Database, environment: Environment) {
  const server = await openOwnlineTestServer(db, environment, {
    admin: 'admin@ownline.local', buyer: 'buyer@ownline.local',
  });
  const adminCookie = server.cookies['admin']!;
  const buyerCookie = server.cookies['buyer']!;
  const origin = environment.values.WEB_ORIGIN;
  const domain = await addShopDomain(db);
  const blocked = `itest_analytics_block_${randomBytes(5).toString('hex')}`;
  let blockedInstalled = false;
  let buyer: RegisteredBuyer | undefined;
  try {
    await test('OWA1 an anonymous browser batch stores only allowlisted official-web fields', async () => {
      const visitor = randomUUID(), session = randomUUID();
      const response = await call(server, '/ownline/events', {
        method: 'POST', origin,
        body: batch({
          event: 'code_copy', visitor_id: visitor, session_id: session,
          page: `/buy/us/213?utm_source=newsletter&invite=AB12&phone=${encodeURIComponent('+12135550100')}`,
          referrer_host: 'example.org', device: 'desktop/chrome', lang: 'en',
          first_source: { utm_source: 'newsletter', utm_medium: 'email' },
          // An OTP reaches the browser; the whitelist must drop anything that is not `kind`.
          props: { kind: 'code', code: '123456', phone: '+12135550100' },
        }),
      });
      assert.equal(response.status, 200, response.text);
      assert.equal(data<{ accepted: number }>(response).accepted, 1, 'one batch row is acknowledged');

      const stored = await rows(db, visitor);
      assert.equal(stored.length, 1);
      const event = stored[0]!;
      assert.equal(event.event, 'code_copy');
      assert.equal(event.source_kind, 'WEB');
      assert.equal(event.session_id, session);
      assert.equal(event.user_id, null, 'an anonymous browser event has no account');
      assert.equal(event.page, '/buy/us/:area?utm_source=newsletter&invite=AB12', 'only allowlisted query values survive');
      assert.equal(event.referrer_host, 'example.org');
      assert.deepEqual(event.first_source, { utm_source: 'newsletter', utm_medium: 'email' });
      assert.equal(event.device, 'desktop/chrome');
      assert.equal(event.lang, 'en');
      assert.deepEqual(event.props, { kind: 'code' }, 'unknown browser props are stripped, including the OTP itself');
      assert.equal(event.event_key, null, 'a web event has no business transition key');
      assert.ok(Date.now() - event.created_at.getTime() < 60_000, 'the server clock stamps the receipt time');
    });

    await test('OWA2 unknown events, oversized fields and server-only events are rejected; a batch stops at 20', async () => {
      const visitor = randomUUID();
      const rejected: Array<[string, Record<string, unknown>]> = [
        ['unknown event', batch(webEvent({ visitor_id: visitor, event: 'signup' }))],
        ['server-only event', batch(webEvent({ visitor_id: visitor, event: 'rent_success' }))],
        ['unknown page route', batch(webEvent({ visitor_id: visitor, page: '/admin/secrets' }))],
        ['oversized page', batch(webEvent({ visitor_id: visitor, page: `/buy/${'a'.repeat(240)}` }))],
        ['oversized lang', batch(webEvent({ visitor_id: visitor, lang: 'english-please' }))],
        ['invalid visitor id', batch(webEvent({ visitor_id: 'not-a-uuid' }))],
        ['unknown prop value', batch({ event: 'cta_click', visitor_id: visitor, session_id: randomUUID(), page: '/',
          props: { button: 'delete_account', position: 'hero' } })],
      ];
      for (const [label, body] of rejected) {
        const response = await call(server, '/ownline/events', { method: 'POST', origin, body });
        assert.equal(response.status, 400, `${label} must be rejected: ${response.text}`);
      }
      assert.equal((await call(server, '/ownline/events', { method: 'POST', origin, body: batch() })).status, 400,
        'an empty batch is not an ingest');
      assert.equal((await call(server, '/ownline/events', {
        method: 'POST', origin, body: { events: [], user_id: randomUUID() },
      })).status, 400, 'unknown top-level fields, including a forged user id, are rejected');
      assert.equal((await call(server, '/ownline/events', {
        method: 'POST', origin, body: batch(...Array.from({ length: 21 }, () => webEvent({ visitor_id: visitor }))),
      })).status, 400, 'the ingest batch is limited to 20 events');
      assert.equal(await count(db, 'FROM ownline_analytics_events WHERE visitor_id=$1', [visitor]), 0,
        'no rejected input is persisted');

      const allowed = await call(server, '/ownline/events', {
        method: 'POST', origin, body: batch(...Array.from({ length: 20 }, () => webEvent({ visitor_id: visitor }))),
      });
      assert.equal(allowed.status, 200, allowed.text);
      assert.equal(data<{ accepted: number }>(allowed).accepted, 20);
      assert.equal(await count(db, 'FROM ownline_analytics_events WHERE visitor_id=$1', [visitor]), 20);
    });

    await test('OWA3 shop domains cannot report and official events keep only a verified shop host', async () => {
      const visitor = randomUUID();
      const port = new URL(origin).port;
      const shopOrigin = `${new URL(origin).protocol}//${domain.hostname}${port ? `:${port}` : ''}`;
      const shopResponse = await call(server, '/ownline/events', {
        method: 'POST', host: domain.hostname, origin: shopOrigin, body: batch(webEvent({ visitor_id: visitor })),
      });
      assert.equal(shopResponse.status, 403, `a shop host must not ingest buyer web events: ${shopResponse.text}`);
      assert.equal(await count(db, 'FROM ownline_analytics_events WHERE visitor_id=$1', [visitor]), 0);

      const foreign = await ownlineHostFetch(`${server.base}/ownline/events`, { method: 'OPTIONS', headers: {
        Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type,x-visitor-id',
      } });
      assert.equal(foreign.headers.get('access-control-allow-origin'), null,
        'a foreign origin receives no CORS grant for the ingest route');
      const sameOrigin = await ownlineHostFetch(`${server.base}/ownline/events`, { method: 'OPTIONS', headers: {
        Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
      } });
      assert.equal(sameOrigin.headers.get('access-control-allow-origin'), origin);

      const accepted = await call(server, '/ownline/events', {
        method: 'POST', origin,
        body: batch(
          webEvent({ visitor_id: visitor, first_source: { utm_source: 'newsletter', shop_host: domain.hostname } }),
          webEvent({ visitor_id: visitor, first_source: { utm_source: 'newsletter', shop_host: 'evil.example.org' } }),
        ),
      });
      assert.equal(accepted.status, 200, accepted.text);
      const stored = await rows(db, visitor);
      assert.equal(stored.length, 2);
      assert.deepEqual(stored[0]!.first_source, { utm_source: 'newsletter', shop_host: domain.hostname });
      assert.deepEqual(stored[1]!.first_source, { utm_source: 'newsletter' },
        'a host that is not one of our shops never enters the stored source');
    });

    await test('OWA4 a signed-in batch takes the account from the session, never from the body', async () => {
      buyer = await registerBuyer(server, environment, 'signed-in');
      await fund(db, buyer.id, 4000);
      const visitor = randomUUID();
      const accepted = await call(server, '/ownline/events', {
        method: 'POST', cookie: buyer.cookie, origin,
        body: batch(webEvent({ visitor_id: visitor, event: 'checkout_view', page: '/buy/checkout',
          props: { price: 200, balance_enough: true } })),
      });
      assert.equal(accepted.status, 200, accepted.text);
      const stored = await rows(db, visitor);
      assert.equal(stored.length, 1);
      assert.equal(stored[0]!.user_id, buyer.id);
      assert.deepEqual(stored[0]!.props, { price: 200, balance_enough: true });

      assert.equal((await call(server, '/ownline/events', {
        method: 'POST', cookie: buyer.cookie, origin,
        body: { events: [webEvent({ visitor_id: randomUUID() })], user_id: randomUUID() },
      })).status, 400, 'a body user id is rejected even from a signed-in browser');
    });

    await test('OWA5 signup and login link earlier anonymous events, capped at 500 rows and 30 days', async () => {
      const linkVisitor = randomUUID(), cappedVisitor = randomUUID();
      assert.equal((await call(server, '/ownline/events', {
        method: 'POST', origin,
        body: batch(webEvent({ visitor_id: linkVisitor }),
          webEvent({ visitor_id: linkVisitor, event: 'invite_share', page: '/app/invite' })),
      })).status, 200);

      const linked = await registerBuyer(server, environment, 'linked', linkVisitor);
      const stored = await rowsAfterAuthEvent(db, linkVisitor, 'signup');
      const anonymous = stored.filter(row => row.event !== 'signup');
      assert.equal(anonymous.length, 2);
      for (const row of anonymous) assert.equal(row.user_id, linked.id, 'registration links the pre-signup events');
      const signup = stored.find(row => row.event === 'signup');
      assert.ok(signup, 'registration records the server-side signup event');
      assert.equal(signup.user_id, linked.id);
      assert.equal(signup.visitor_id, linkVisitor);
      assert.deepEqual(signup.props, { invited: false });
      assert.ok(signup.event_key, 'the signup transition carries its idempotence key');

      await db.query(`INSERT INTO ownline_analytics_events(event,source_kind,visitor_id,session_id,page,props,created_at)
        SELECT 'page_view','WEB',$1,gen_random_uuid(),'/buy','{}'::jsonb,now()-make_interval(mins => slot)
        FROM generate_series(1,505) slot`, [cappedVisitor]);
      await db.query(`INSERT INTO ownline_analytics_events(event,source_kind,visitor_id,session_id,page,props,created_at)
        VALUES('page_view','WEB',$1,gen_random_uuid(),'/buy','{}'::jsonb,now()-interval '31 days'),
          ('page_view','WEB',$1,gen_random_uuid(),'/buy','{}'::jsonb,now()-interval '45 days')`, [cappedVisitor]);

      const login = await call(server, '/auth/login', {
        method: 'POST', origin, visitor: cappedVisitor, body: { email: linked.email, password: linked.password },
      });
      assert.equal(login.status, 201, login.text);
      const loginRows = await rowsAfterAuthEvent(db, cappedVisitor, 'login');
      assert.equal(loginRows.filter(row => row.event === 'login' && row.user_id === linked.id).length, 1,
        'login records its own server event for the same visitor');
      assert.equal(await count(db, `FROM ownline_analytics_events WHERE visitor_id=$1 AND user_id IS NULL
        AND created_at > now()-interval '30 days'`, [cappedVisitor]), 5, 'only the newest 500 anonymous events are linked');
      assert.equal(await count(db, `FROM ownline_analytics_events WHERE visitor_id=$1 AND user_id IS NULL
        AND created_at <= now()-interval '30 days'`, [cappedVisitor]), 2, 'events older than 30 days stay anonymous');
    });

    await test('OWA6 the administrator report is range-checked and closed to buyers', async () => {
      const today = new Date().toISOString().slice(0, 10);
      const from = new Date(Date.now() - 2 * DAY).toISOString().slice(0, 10);
      assert.equal((await call(server, `/ownline/admin/analytics?from=${from}&to=${today}`)).status, 401);
      assert.equal((await call(server, `/ownline/admin/analytics?from=${from}&to=${today}`, { cookie: buyerCookie })).status,
        403, 'a buyer cannot read the analytics report');

      const report = await call(server, `/ownline/admin/analytics?from=${from}&to=${today}`, { cookie: adminCookie });
      assert.equal(report.status, 200, report.text);
      const parsed = ownlineAnalyticsReportSchema.parse(report.body.data);
      assert.deepEqual([parsed.from, parsed.to, parsed.interval], [from, today, 'day']);
      const visit = parsed.funnel.find(step => step.step === 'visit');
      assert.ok(visit && visit.people >= 1, "today's web visitors appear in the funnel");
      assert.ok(parsed.periods.length >= 1);
      const newsletter = parsed.sources.find(row => row.source.includes('newsletter'));
      assert.ok(newsletter, 'the newsletter first source is grouped in the channel table');

      const filtered = await call(server,
        `/ownline/admin/analytics?from=${from}&to=${today}&source=${encodeURIComponent(newsletter.source)}`,
        { cookie: adminCookie });
      assert.equal(filtered.status, 200, filtered.text);
      const single = ownlineAnalyticsReportSchema.parse(filtered.body.data);
      assert.ok(single.sources.every(row => row.source === newsletter.source), 'the source filter narrows the grouping');

      assert.equal((await call(server, '/ownline/admin/analytics?from=2026-01-01&to=2026-06-01', { cookie: adminCookie })).status,
        400, 'more than 90 days is refused');
      assert.equal((await call(server, '/ownline/admin/analytics?from=2026-02-01&to=2026-01-01', { cookie: adminCookie })).status,
        400, 'an inverted range is refused');
      assert.equal((await call(server, '/ownline/admin/analytics', { cookie: adminCookie })).status, 200,
        'the default range is the last seven days');
      assert.equal((await call(server, '/ownline/admin/analytics?from=2026-01-01&interval=month', { cookie: adminCookie })).status,
        400, 'only day and week intervals exist');
    });

    await test('OWA7 retention purge deletes only events older than 180 days', async () => {
      const oldVisitor = randomUUID(), keptVisitor = randomUUID();
      for (const [visitor, age] of [[oldVisitor, 181], [oldVisitor, 200], [keptVisitor, 179]] as const) {
        await db.query(`INSERT INTO ownline_analytics_events(event,source_kind,visitor_id,session_id,page,props,created_at)
          VALUES('page_view','WEB',$1,gen_random_uuid(),'/buy','{}'::jsonb,now()-($2::int * interval '1 day'))`, [visitor, age]);
      }
      const deleted = await new OwnlineAnalyticsRetention(db).purge();
      assert.equal(typeof deleted, 'number', 'purge reports how many rows it removed');
      assert.ok(deleted >= 2, `both 181/200-day fixtures are removed, received ${deleted}`);
      assert.equal(await count(db, 'FROM ownline_analytics_events WHERE visitor_id=$1', [oldVisitor]), 0);
      assert.equal(await count(db, 'FROM ownline_analytics_events WHERE visitor_id=$1', [keptVisitor]), 1,
        'an event inside 180 days survives');
    });

    await test('OWA8 a committed rental records rent_success and survives an analytics outage', async () => {
      assert.ok(buyer, 'OWA4 registered the funded buyer');
      const visitor = randomUUID();
      const [firstNumber] = await catalogNumberIds(db, server);
      assert.ok(firstNumber, 'the official shop must list a purchasable number');
      const first = await rent(server, environment, buyer.cookie, firstNumber, visitor);
      assert.equal(first.order.status, 'COMPLETED');

      const afterFirst = await serverEvents(db, buyer.id);
      const success = afterFirst.find(row => row.event === 'rent_success');
      assert.ok(success, 'a successful rental writes its server event');
      assert.equal(success.source_kind, 'SERVER');
      assert.ok(Object.keys(success.props).length >= 1, 'the event carries its business facts');
      for (const key of Object.keys(success.props)) assert.match(key, /^[a-z0-9_]+$/, 'server props use snake_case');
      const facts = JSON.stringify(success.props);
      assert.ok(!/[^@\s]+@[^@\s]+\./.test(facts), 'no email reaches the event');
      assert.ok(!/\+1\d{10}/.test(facts), 'no phone number reaches the event');
      assert.ok(!/127\.0\.0\.1/.test(facts), 'no IP address reaches the event');
      assert.ok(success.event_key, 'the rental transition carries its idempotence key');

      // Replaying the same request returns the same order and never doubles the business event.
      const replay = await call(server, '/ownline/orders', {
        method: 'POST', cookie: buyer.cookie, origin, visitor, idempotencyKey: first.key, body: first.body,
      });
      assert.ok([200, 201].includes(replay.status), replay.text);
      assert.equal(data<{ id: string }>(replay).id, first.order.id, 'the replay returns the original order');
      assert.equal((await serverEvents(db, buyer.id)).filter(row => row.event === 'rent_success').length, 1,
        'a duplicate transition is stored once');

      // An analytics outage (the insert itself raises) must not fail or roll back the business operation.
      await db.query(`CREATE FUNCTION ${blocked}() RETURNS trigger LANGUAGE plpgsql AS $body$
        BEGIN RAISE EXCEPTION 'itest analytics outage'; END $body$`);
      await db.query(`CREATE TRIGGER ${blocked} BEFORE INSERT ON ownline_analytics_events
        FOR EACH ROW EXECUTE FUNCTION ${blocked}()`);
      blockedInstalled = true;
      const secondNumber = (await catalogNumberIds(db, server)).find(id => id !== firstNumber);
      assert.ok(secondNumber, 'a second purchasable number is required for the outage case');
      const duringOutage = await rent(server, environment, buyer.cookie, secondNumber, visitor);
      assert.equal(duringOutage.order.status, 'COMPLETED', 'the rental succeeds while analytics is down');
      assert.equal((await db.query('SELECT 1 FROM orders WHERE id=$1 AND fulfillment_status=$2',
        [duringOutage.order.id, 'COMPLETED'])).rowCount, 1, 'the order row stays committed');
      await db.query(`DROP TRIGGER ${blocked} ON ownline_analytics_events`);
      await db.query(`DROP FUNCTION ${blocked}()`);
      blockedInstalled = false;
      assert.equal((await serverEvents(db, buyer.id)).filter(row => row.event === 'rent_success').length, 1,
        'the outage wrote no analytics row and did not undo the rentals');
    });

    await test('OWA9 the event table has no free-text personal columns and 074 is a no-op on LinePool', async () => {
      const { rows: columns } = await db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns
        WHERE table_schema=current_schema() AND table_name='ownline_analytics_events'`);
      assert.ok(columns.length >= 12);
      for (const { column_name } of columns) {
        assert.ok(!/(phone|email|password|ip_address|token|secret|wallet)/i.test(column_name),
          `ownline_analytics_events must not store ${column_name}`);
      }
      const sql = readFileSync(new URL('../../../../db/migrations/074_ownline_analytics_events.sql', import.meta.url), 'utf8');
      await db.transaction(async client => {
        await client.query('CREATE SCHEMA itest_lp_074_check');
        await client.query('SET LOCAL search_path TO itest_lp_074_check');
        await client.query("SET LOCAL app.site_id = 'linepool'");
        await client.query(sql);
        const { rowCount } = await client.query(`SELECT 1 FROM information_schema.tables
          WHERE table_schema='itest_lp_074_check' AND table_name='ownline_analytics_events'`);
        assert.equal(rowCount, 0, '074 must not create ownline_analytics_events when app.site_id is linepool');
        await client.query('DROP SCHEMA itest_lp_074_check CASCADE');
      });
    });

    const install = randomUUID();
    const appHeaders = { 'X-Install-Id': install, 'X-App-Version': '0.7.6+22', 'X-App-Platform': 'android', 'X-App-Device': 'realme', 'X-App-Lang': 'zh' };
    const appBatch = (...events: Array<Record<string, unknown>>) => ({
      install_id: install, app_version: '0.7.6+22', platform: 'android', device: 'realme', lang: 'zh',
      events: events.map(event => ({ session_id: randomUUID(), ago_ms: 0, props: {}, ...event })),
    });

    await test('OWA10 an app batch is stored on channel app, dated by the server, and rejects free text', async () => {
      const response = await call(server, '/ownline/events/app', {
        method: 'POST', origin,
        body: appBatch({ event: 'app_install', props: { invite: false, upgrade: false } }, { event: 'app_open', ago_ms: 60_000, props: { cold: true, notify: true, battery: false, dark: false } },
          { event: 'screen_view', props: { screen: 'packs' } }),
      });
      assert.equal(response.status, 200, response.text);
      assert.equal(data<{ accepted: number }>(response).accepted, 3);
      const { rows: stored } = await db.query<{ event: string; source_kind: string; channel: string; user_id: string | null;
        app_version: string; platform: string; device: string; created_at: Date }>(`SELECT event,source_kind,channel,user_id,app_version,
        platform,device,created_at FROM ownline_analytics_events WHERE install_id=$1 ORDER BY id`, [install]);
      assert.deepEqual(stored.map(row => row.event), ['app_install', 'app_open', 'screen_view']);
      for (const row of stored) {
        assert.equal(row.source_kind, 'APP');
        assert.equal(row.channel, 'app');
        assert.equal(row.user_id, null, 'a signed-out app batch has no account');
        assert.equal(row.app_version, '0.7.6+22');
        assert.equal(row.platform, 'android');
        assert.equal(row.device, 'realme');
      }
      const drift = Date.now() - 60_000 - stored[1]!.created_at.getTime();
      assert.ok(Math.abs(drift) < 30_000, 'ago_ms dates the event on the server clock');

      for (const [label, body] of [
        ['free-text prop', appBatch({ event: 'code_copy', props: { body: 'Your code is 123456' } })],
        ['unknown event', appBatch({ event: 'rent_success' })],
        ['bad install id', { ...appBatch({ event: 'app_open' }), install_id: 'nope' }],
        ['future ago', appBatch({ event: 'app_open', ago_ms: 4 * DAY })],
      ] as const) {
        const rejected = await call(server, '/ownline/events/app', { method: 'POST', origin, body });
        assert.equal(rejected.status, 400, `${label} must be rejected: ${rejected.text}`);
      }
      const signedIn = await call(server, '/ownline/events/app', {
        method: 'POST', origin, cookie: buyerCookie, body: { ...appBatch({ event: 'app_open' }), install_id: randomUUID() },
      });
      assert.equal(signedIn.status, 200, signedIn.text);
      assert.equal(await count(db, `FROM ownline_analytics_events WHERE channel='app' AND event='app_open' AND user_id IS NOT NULL`), 1,
        'a signed-in batch takes the account from the session');
    });

    await test('OWA11 app sign-up links the install and app rentals are recorded on channel app, not on the web report', async () => {
      const email = `itest-analytics-app-${randomUUID()}@example.invalid`;
      const register = await call(server, '/auth/register', {
        method: 'POST', origin, headers: appHeaders,
        body: { email, password: `Itest-Analytics-${randomUUID()}-Pass1!`, displayName: 'Analytics app' },
      });
      assert.equal(register.status, 201, register.text);
      const userId = data<{ id: string }>(register).id;
      const cookie = sessionCookie(register, environment.cookieName);
      const deadline = Date.now() + 3000;
      while (await count(db, `FROM ownline_analytics_events WHERE event='signup' AND user_id=$1`, [userId]) === 0 && Date.now() < deadline) await delay(25);
      const { rows: [signup] } = await db.query<{ channel: string; install_id: string; visitor_id: string | null }>(
        `SELECT channel,install_id,visitor_id FROM ownline_analytics_events WHERE event='signup' AND user_id=$1`, [userId]);
      assert.deepEqual(signup, { channel: 'app', install_id: install, visitor_id: null });
      assert.equal(await count(db, `FROM ownline_analytics_events WHERE install_id=$1 AND source_kind='APP' AND user_id IS NULL`, [install]), 0,
        'earlier signed-out events of this install are linked to the account');

      await fund(db, userId, 100_000);
      const [numberId] = await catalogNumberIds(db, server);
      assert.ok(numberId, 'a clean catalog number is available');
      const offer = await call(server, `/ownline/catalog/numbers/${numberId}`);
      const plan = data<{ plans: Array<{ days: number; quoteVersion: number }> }>(offer).plans.find(item => item.days === 30)!;
      const hold = await call(server, '/ownline/holds', { method: 'POST', cookie, origin, headers: appHeaders, body: { numberId } });
      assert.equal(hold.status, 201, hold.text);
      const order = await call(server, '/ownline/orders', {
        method: 'POST', cookie, origin, headers: appHeaders, idempotencyKey: randomUUID(),
        body: { holdId: data<{ id: string }>(hold).id, planDays: plan.days, quoteVersion: plan.quoteVersion },
      });
      assert.ok([200, 201].includes(order.status), order.text);
      const { rows: rentals } = await db.query<{ channel: string; install_id: string; app_version: string }>(`SELECT channel,install_id,app_version
        FROM ownline_analytics_events WHERE event='rent_success' AND user_id=$1`, [userId]);
      assert.deepEqual(rentals, [{ channel: 'app', install_id: install, app_version: '0.7.6+22' }]);

      await call(server, '/ownline/events/app', {
        method: 'POST', origin, cookie,
        body: appBatch({ event: 'number_copy', props: { kind: 'number' } },
          { event: 'notify_shown', props: { delay_s: 4, demo: false, waiting: true, outcome: 'posted', battery: true } },
          { event: 'notify_missed', props: { delay_s: 300, waiting: true, outcome: 'not_posted', battery: false } },
          { event: 'pack_open', props: { tier: '3-10', face: 'tide', new: true, lucky: false } },
          { event: 'app_error', props: { kind: 'StateError', where: 'flutter' } }),
      });

      const today = new Date().toISOString().slice(0, 10);
      const app = await call(server, `/ownline/admin/analytics/app?from=${today}&to=${today}`, { cookie: adminCookie });
      assert.equal(app.status, 200, app.text);
      const report = ownlineAppAnalyticsReportSchema.parse(data(app));
      assert.ok(report.overview.installs >= 1);
      const step = (name: string) => report.funnel.find(item => item.step === name)!.people;
      assert.ok(step('install') >= 1 && step('signed_in') >= 1 && step('got_number') >= 1 && step('wait_start') >= 1);
      assert.equal(report.notifications.shown, 1);
      assert.equal(report.notifications.missed, 1);
      assert.equal(report.notifications.batteryExempt.rate, 1);
      assert.equal(report.notifications.notExempt.rate, 0);
      assert.equal(report.faces.find(face => face.face === 'tide')?.firstTime, 1);
      assert.equal(report.errors[0]?.kind, 'StateError');
      assert.equal((await call(server, `/ownline/admin/analytics/app?from=${today}&to=${today}`, { cookie: buyerCookie })).status, 403);

      const web = await call(server, `/ownline/admin/analytics?from=${today}&to=${today}`, { cookie: adminCookie });
      assert.equal(web.status, 200, web.text);
      ownlineAnalyticsReportSchema.parse(data(web));
      const { rows: [mixed] } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ownline_analytics_events
        WHERE channel='web' AND user_id=$1`, [userId]);
      assert.equal(mixed!.n, 0, 'app business events never land on the web channel');
    });

    await test('OWA12 076 is a no-op on LinePool', async () => {
      const sql = readFileSync(new URL('../../../../db/migrations/076_ownline_app_analytics.sql', import.meta.url), 'utf8');
      await db.transaction(async client => {
        await client.query('CREATE SCHEMA itest_lp_076_check');
        await client.query('SET LOCAL search_path TO itest_lp_076_check');
        await client.query("SET LOCAL app.site_id = 'linepool'");
        await client.query(sql);
        await client.query('DROP SCHEMA itest_lp_076_check CASCADE');
      });
    });
  } finally {
    if (blockedInstalled) {
      await db.query(`DROP TRIGGER IF EXISTS ${blocked} ON ownline_analytics_events`).catch(() => undefined);
      await db.query(`DROP FUNCTION IF EXISTS ${blocked}()`).catch(() => undefined);
    }
    await db.query('DELETE FROM ownline_shop_domains WHERE hostname=$1', [domain.hostname]).catch(() => undefined);
    await server.close();
  }
}
