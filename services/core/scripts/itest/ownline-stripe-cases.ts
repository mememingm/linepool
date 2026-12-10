import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Database } from '../../src/database.js';
import { Environment, validateDeployment, type DeploymentValidationValues } from '../../src/environment.js';
import { signStripePayload, verifyStripeSignature, StripeProvider } from '../../src/payment/stripe.js';
import { ownlineCardCharge } from '@linepool/contracts/ownline';
import { openOwnlineTestServer, ownlineHostFetch } from './ownline-test-server.js';

/**
 * Stripe card top-ups (payment/stripe.ts + OwnlineRecharge.stripeWebhook). Stripe's API is stubbed on
 * globalThis.fetch for api.stripe.com only; webhooks are signed locally with a throwaway secret.
 */
const SECRET_KEY = 'sk_test_itestOnlyNotARealKey000000';
const WEBHOOK_SECRET = 'whsec_itestOnlyNotARealSecret000000';
const RULES = { enabled: true, dailyMinor: null, currency: 'USD', fractionDigits: 2, minimumMinor: 100, maximumMinor: 100000,
  presetsMinor: [1000, 3000], exchangeAmountMinor: 100, exchangePoints: 100 };

type Session = {
  id: string; object: 'checkout.session'; status: 'open' | 'complete' | 'expired'; payment_status: 'paid' | 'unpaid';
  amount_total: number; currency: string; client_reference_id: string; metadata: Record<string, string>;
  payment_intent: string | null; url: string; expires_at: number; mode: 'payment'; livemode: false;
};

function stripeEnvironment(base: Environment, enabled: boolean, extra: Record<string, string> = {}) {
  const previous = process.env;
  try {
    process.env = {
      NODE_ENV: 'development', SITE_ID: 'ownline', DATABASE_URL: base.values.DATABASE_URL, PC_MODE: 'mock',
      LOCAL_SANDBOX: 'true', PROCESS_ROLE: 'api', ADMIN_POINTS_GRANT_ENABLED: 'true',
      PC_BASE_URL: 'http://127.0.0.1:1', PC_CLIENT_SECRET: 'itest-local-unused', PC_APPLICATION_ID: 'mock-ownline',
      PC_ISSUER: 'mock-pinclode', PC_AUTH_CALLBACK_URL: 'http://127.0.0.1:5198/api/pc/auth/callback', PC_NUMBER_REGION: 'us',
      PAYMENT_MODE: 'real', PAYMENT_PROVIDER: 'epusdt',
      EPUSDT_BASE_URL: 'https://epusdt.itest.invalid', EPUSDT_PID: 'itest', EPUSDT_SECRET_KEY: 'itest-secret',
      EPUSDT_NOTIFY_URL: 'https://shop.itest.invalid/api/ownline/recharge/epusdt/notify',
      OWNLINE_PUBLIC_BASE_URL: 'https://shop.itest.invalid',
      OWNLINE_STRIPE_ENABLED: enabled ? 'true' : 'false', STRIPE_SECRET_KEY: SECRET_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      ...extra,
    };
    return new Environment();
  } finally {
    process.env = previous;
  }
}

/** In-memory Stripe: Checkout Sessions created, read, expired and listed by PaymentIntent. */
function stubStripe() {
  const sessions = new Map<string, Session>();
  const calls: { method: string; path: string; idempotencyKey: string | null; body: URLSearchParams | null }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== 'api.stripe.com') return original(input, init);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), `Bearer ${SECRET_KEY}`);
    assert.equal(headers.get('stripe-version'), '2026-11-18.endive');
    const body = init?.body instanceof URLSearchParams ? init.body : null;
    calls.push({ method: init?.method ?? 'GET', path: url.pathname, idempotencyKey: headers.get('idempotency-key'), body });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    if (init?.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
      const id = `cs_test_${randomUUID().replaceAll('-', '')}`;
      // amount_total is the sum of every line item, like Stripe (top-up + card processing fee).
      let total = 0;
      for (let index = 0; body!.has(`line_items[${index}][quantity]`); index++) {
        total += Number(body!.get(`line_items[${index}][price_data][unit_amount]`)) * Number(body!.get(`line_items[${index}][quantity]`));
      }
      const session: Session = {
        id, object: 'checkout.session', status: 'open', payment_status: 'unpaid',
        amount_total: total, currency: body!.get('line_items[0][price_data][currency]')!,
        client_reference_id: body!.get('client_reference_id')!,
        metadata: { ownline_order_number: body!.get('metadata[ownline_order_number]')!, ownline_order_id: body!.get('metadata[ownline_order_id]')! },
        payment_intent: null, url: `https://checkout.stripe.com/c/pay/${id}`, expires_at: Number(body!.get('expires_at')),
        mode: 'payment', livemode: false,
      };
      sessions.set(id, session);
      return json(session);
    }
    const expire = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(url.pathname);
    if (expire && init?.method === 'POST') {
      const session = sessions.get(expire[1]!);
      if (!session) return json({ error: { type: 'invalid_request_error', code: 'resource_missing' } }, 404);
      if (session.status !== 'open') return json({ error: { type: 'invalid_request_error', code: 'checkout_session_not_open' } }, 400);
      session.status = 'expired';
      return json(session);
    }
    const one = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(url.pathname);
    if (one) {
      const session = sessions.get(one[1]!);
      return session ? json(session) : json({ error: { type: 'invalid_request_error', code: 'resource_missing' } }, 404);
    }
    if (url.pathname === '/v1/checkout/sessions') {
      const pi = url.searchParams.get('payment_intent');
      return json({ object: 'list', data: [...sessions.values()].filter(session => session.payment_intent === pi).slice(0, 1) });
    }
    return json({ error: { type: 'invalid_request_error' } }, 404);
  }) as typeof fetch;
  const pay = (sessionId: string) => {
    const session = sessions.get(sessionId)!;
    session.status = 'complete'; session.payment_status = 'paid';
    session.payment_intent = `pi_${randomUUID().replaceAll('-', '')}`;
    return session;
  };
  return { sessions, calls, pay, restore: () => { globalThis.fetch = original; } };
}

function event(type: string, object: unknown) {
  return JSON.stringify({ id: `evt_${randomUUID().replaceAll('-', '')}`, object: 'event', type, livemode: false,
    created: Math.floor(Date.now() / 1000), api_version: '2026-11-18.endive', data: { object } });
}

async function postWebhook(base: string, rawBody: string, signature?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8', accept: 'application/json' };
  headers['stripe-signature'] = signature ?? signStripePayload(rawBody, WEBHOOK_SECRET, Math.floor(Date.now() / 1000));
  const response = await ownlineHostFetch(`${base}/ownline/recharge/stripe/webhook`, { method: 'POST', headers, body: rawBody });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as Record<string, unknown> : null };
}

async function api(base: string, path: string, cookie: string, origin: string, body?: unknown) {
  const headers: Record<string, string> = { accept: 'application/json', cookie, origin };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await ownlineHostFetch(`${base}${path}`, { method: body === undefined ? 'GET' : 'POST', headers,
    body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as { data?: Record<string, unknown>; error?: { code?: string } } | null };
}

async function createBuyer(db: Database) {
  const id = randomUUID();
  const email = `ownline-stripe-${id}@example.invalid`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind)
      VALUES($1,$2,'itest-no-login','Stripe buyer','USER','ACTIVE','LOCAL')`, [id, email]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [id]);
  });
  return { id, email };
}

export async function runOwnlineStripeTests(db: Database, base: Environment): Promise<void> {
  await test('OS1 Stripe-Signature: valid, tampered, stale, wrong secret and rotated v1 entries', () => {
    const body = event('checkout.session.completed', { object: 'checkout.session' });
    const now = Date.now();
    const t = Math.floor(now / 1000);
    assert.equal(verifyStripeSignature(body, signStripePayload(body, WEBHOOK_SECRET, t), WEBHOOK_SECRET, { now }).type, 'checkout.session.completed');
    assert.throws(() => verifyStripeSignature(`${body} `, signStripePayload(body, WEBHOOK_SECRET, t), WEBHOOK_SECRET, { now }));
    assert.throws(() => verifyStripeSignature(body, signStripePayload(body, WEBHOOK_SECRET, t - 301), WEBHOOK_SECRET, { now }));
    assert.throws(() => verifyStripeSignature(body, signStripePayload(body, 'whsec_other', t), WEBHOOK_SECRET, { now }));
    assert.throws(() => verifyStripeSignature(body, undefined, WEBHOOK_SECRET, { now }));
    assert.throws(() => verifyStripeSignature(body, `t=${t}`, WEBHOOK_SECRET, { now }));
    const rotated = `${signStripePayload(body, 'whsec_old', t)},${signStripePayload(body, WEBHOOK_SECRET, t).split(',')[1]}`;
    assert.equal(verifyStripeSignature(body, rotated, WEBHOOK_SECRET, { now }).type, 'checkout.session.completed');
    assert.throws(() => new StripeProvider({ secretKey: 'pk_test_x', webhookSecret: WEBHOOK_SECRET, siteOrigin: 'https://a.test' }));
  });

  await test('OS2 production requires live Stripe keys only when OWNLINE_STRIPE_ENABLED=true', () => {
    const values = { NODE_ENV: 'production', SITE_ID: 'ownline', PC_MODE: 'real', LOCAL_SANDBOX: false, PROCESS_ROLE: 'api',
      PC_WORKER_SCOPE: 'agents', PC_WORKER_CONNECTION_IDS: [], PAYMENT_MODE: 'real', PAYMENT_PROVIDER: 'epusdt' } as unknown as DeploymentValidationValues;
    const epusdt = { EPUSDT_PID: 'p', EPUSDT_SECRET_KEY: 's', EPUSDT_BASE_URL: 'https://e.test', EPUSDT_NOTIFY_URL: 'https://e.test/n' };
    assert.deepEqual(validateDeployment(values, { ...epusdt }), []);
    const on = validateDeployment(values, { ...epusdt, OWNLINE_STRIPE_ENABLED: 'true', STRIPE_SECRET_KEY: SECRET_KEY });
    assert.ok(on.some(message => message.includes('STRIPE_SECRET_KEY')) && on.some(message => message.includes('STRIPE_WEBHOOK_SECRET')));
  });

  const stub = stubStripe();
  const settings = await db.query<{ rules: unknown }>(`SELECT rules FROM recharge_settings WHERE storefront_id='ownline'`);
  const buyer = await createBuyer(db);
  const environment = stripeEnvironment(base, true);
  let server: Awaited<ReturnType<typeof openOwnlineTestServer>> | undefined;
  let closed: Awaited<ReturnType<typeof openOwnlineTestServer>> | undefined;
  try {
    const { rows: [admin] } = await db.query<{ id: string }>(`SELECT id FROM users WHERE email='admin@ownline.local'`);
    await db.query(`INSERT INTO recharge_settings(storefront_id,rules,version,updated_by) VALUES('ownline',$1::jsonb,1,$2)
      ON CONFLICT(storefront_id) DO UPDATE SET rules=excluded.rules,version=recharge_settings.version+1,
        updated_by=excluded.updated_by,updated_at=now()`, [JSON.stringify(RULES), admin!.id]);
    server = await openOwnlineTestServer(db, environment, { buyer: buyer.email, admin: 'admin@ownline.local' });
    const origin = environment.values.WEB_ORIGIN;
    const disputeBuyer = await createBuyer(db);
    await server.close();
    server = await openOwnlineTestServer(db, environment, { buyer: buyer.email, dispute: disputeBuyer.email, admin: 'admin@ownline.local' });
    const cookie = server.cookies.buyer!;
    const disputeCookie = server.cookies.dispute!;
    const balance = async () => (await db.query<{ p: number }>('SELECT available_points AS p FROM point_accounts WHERE user_id=$1', [buyer.id])).rows[0]!.p;
    const ledger = async (orderId: string) => (await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM point_ledger WHERE recharge_order_id=$1 AND type='RECHARGE'`, [orderId])).rows[0]!.n;
    const order = async (orderId: string) => (await db.query<{ status: string; payment_method: string; provider_transaction_id: string | null; points: number; last_error: string | null; state: string | null }>(
      `SELECT status,payment_method,provider_transaction_id,points,last_error,source_payload#>>'{ownlineRecharge,providerState}' AS state
        FROM recharge_orders WHERE id=$1`, [orderId])).rows[0]!;
    const create = async (amountMinor: number) => {
      const result = await api(server!.base, '/ownline/recharge/orders', cookie, origin, { amountMinor, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' });
      assert.equal(result.status, 201, JSON.stringify(result.body));
      return result.body!.data!;
    };

    await test('OS3 overview offers Stripe; a STRIPE order opens one hosted Checkout Session', async () => {
      const overview = await api(server!.base, '/ownline/recharge', cookie, origin);
      assert.equal(overview.status, 200, JSON.stringify(overview.body));
      assert.equal(overview.body!.data!.stripeAvailable, true);
      assert.deepEqual(overview.body!.data!.stripeFee, { percentBps: 440, fixedMinor: 30 });
      assert.equal(overview.body!.data!.stripeMinMinor, 1000);
      const created = await create(1000);
      // $10 credit + card surcharge: ceil((1000 + 30) / 0.956) = 1078 charged, the order and its points stay $10.
      assert.equal(created.amountMinor, 1000);
      assert.equal(created.points, 1000);
      assert.deepEqual(created.cardFee, { creditMinor: 1000, feeMinor: 78, chargedMinor: 1078 });
      assert.match(String(created.redirectUrl), /^https:\/\/checkout\.stripe\.com\//);
      assert.equal(created.paymentMethod, 'STRIPE');
      assert.equal(created.payment, null);
      const row = await order(String(created.id));
      assert.equal(row.status, 'PENDING');
      assert.match(row.provider_transaction_id ?? '', /^cs_test_/);
      const call = stub.calls.find(item => item.path === '/v1/checkout/sessions' && item.method === 'POST')!;
      assert.equal(call.idempotencyKey, `ownline-recharge-${created.orderNumber}`);
      assert.equal(call.body!.get('mode'), 'payment');
      assert.equal(call.body!.get('success_url'), `https://shop.itest.invalid/app/points?recharge=${created.id}#recharge`);
      assert.equal(call.body!.get('line_items[0][price_data][unit_amount]'), '1000');
      assert.equal(call.body!.get('line_items[1][price_data][unit_amount]'), '78');
      // Checkout reads as a one-time service order, never credit / balance / top-up wording.
      assert.equal(call.body!.get('line_items[0][price_data][product_data][name]'), 'OwnLine one-time service order');
      assert.equal(call.body!.get('payment_intent_data[description]'), `OwnLine order ${created.orderNumber}`);
      assert.equal(call.body!.get('line_items[1][price_data][product_data][name]'), '银行卡通道费 / Card processing fee');
      assert.equal(call.body!.get('line_items[2][quantity]'), null);
      assert.equal(stub.sessions.get(row.provider_transaction_id!)!.amount_total, 1078);
      const { rows: [stored] } = await db.query<{ fee: Record<string, number> }>(
        `SELECT source_payload#>'{ownlineRecharge,cardFee}' AS fee FROM recharge_orders WHERE id=$1`, [created.id]);
      assert.deepEqual(stored!.fee, { creditMinor: 1000, feeMinor: 78, chargedMinor: 1078, percentBps: 440, fixedMinor: 30 });
      const tooSmall = await api(server!.base, '/ownline/recharge/orders', cookie, origin, { amountMinor: 10, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' });
      assert.equal(tooSmall.status, 400);
      // Below the $10 card minimum (OWNLINE_STRIPE_MIN_CREDIT_USD): top up first, pay cheap items from balance.
      const underMinimum = await api(server!.base, '/ownline/recharge/orders', cookie, origin, { amountMinor: 900, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' });
      assert.equal(underMinimum.status, 400);
      assert.match(JSON.stringify(underMinimum.body), /CARD_MINIMUM/);
    });

    await test('OS4 webhook: bad signature rejected; completed credits exactly once across duplicate and concurrent deliveries', async () => {
      const before = await balance();
      const created = await create(1000);
      const session = stub.pay(String((await order(String(created.id))).provider_transaction_id));
      const body = event('checkout.session.completed', session);
      const forged = await postWebhook(server!.base, body, signStripePayload(body, 'whsec_attacker', Math.floor(Date.now() / 1000)));
      assert.equal(forged.status, 400);
      assert.equal((await order(String(created.id))).status, 'PENDING');
      const results = await Promise.all([postWebhook(server!.base, body), postWebhook(server!.base, body),
        postWebhook(server!.base, event('checkout.session.completed', session))]);
      assert.ok(results.every(result => result.status === 200), JSON.stringify(results));
      const row = await order(String(created.id));
      assert.equal(row.status, 'SUCCEEDED');
      assert.equal(await ledger(String(created.id)), 1);
      // The first top-up also earns the FIRST_TOPUP bonus (grantFirstTopup), exactly once.
      const { rows: [grant] } = await db.query<{ points: number; n: number }>(`SELECT COALESCE(sum(points),0)::int AS points,count(*)::int AS n
        FROM ownline_campaign_grants WHERE kind='FIRST_TOPUP' AND source_id=$1`, [created.id]);
      assert.ok(grant!.n <= 1);
      assert.equal(row.points, 1000);
      assert.equal(await balance(), before + row.points + grant!.points);
      const view = await api(server!.base, `/ownline/recharge/orders/${created.id}`, cookie, origin);
      assert.equal(view.body!.data!.providerState, 'completed');
      // A later refresh must not touch a settled Stripe order.
      const calls = stub.calls.length;
      await api(server!.base, `/ownline/recharge/orders/${created.id}/refresh`, cookie, origin, {});
      assert.equal(stub.calls.length, calls);
    });

    await test('OS5 refund and dispute flag the credited order for review, and dispute disables the buyer account', async () => {
      const createdResult = await api(server!.base, '/ownline/recharge/orders', disputeCookie, origin,
        { amountMinor: 3000, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' });
      assert.equal(createdResult.status, 201, JSON.stringify(createdResult.body));
      const created = createdResult.body!.data!;
      const session = stub.pay(String((await order(String(created.id))).provider_transaction_id));
      assert.equal((await postWebhook(server!.base, event('checkout.session.completed', session))).status, 200);
      const disputeBalance = async () => (await db.query<{ p: number }>('SELECT available_points AS p FROM point_accounts WHERE user_id=$1', [disputeBuyer.id])).rows[0]!.p;
      const credited = await disputeBalance();
      const refund = await postWebhook(server!.base, event('charge.refunded', { id: 'ch_itest1', object: 'charge',
        payment_intent: session.payment_intent, amount: 3170, amount_refunded: 3170, refunded: true }));
      assert.equal(refund.status, 200, JSON.stringify(refund.body));
      assert.equal(refund.body!.handled, true);
      let row = await order(String(created.id));
      assert.equal(row.status, 'SUCCEEDED');
      assert.equal(row.state, 'refunded');
      assert.equal(row.last_error, 'PAYMENT_STATE_AFTER_SUCCESS');
      assert.equal(await disputeBalance(), credited);
      const dispute = await postWebhook(server!.base, event('charge.dispute.created', { id: 'dp_itest1', object: 'dispute',
        charge: 'ch_itest1', payment_intent: session.payment_intent, amount: 3000, reason: 'fraudulent' }));
      assert.equal(dispute.status, 200);
      row = await order(String(created.id));
      assert.equal(row.state, 'chargeback');
      const { rows: [userAfter] } = await db.query<{ account_status: string }>('SELECT account_status FROM users WHERE id=$1', [disputeBuyer.id]);
      assert.equal(userAfter!.account_status, 'DISABLED');
      const { rows: [sessionsAfter] } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM sessions WHERE user_id=$1', [disputeBuyer.id]);
      assert.equal(sessionsAfter!.n, 0);
      const exceptions = await db.query<{ kind: string }>(`SELECT kind FROM point_exceptions WHERE recharge_order_id=$1 AND status='OPEN'`, [created.id]);
      assert.ok(exceptions.rows.some(item => item.kind === 'PAYMENT_STATE_AFTER_SUCCESS'));
      const admin = await api(server!.base, `/ownline/admin/recharges?search=${created.orderNumber}`, server!.cookies.admin!, origin);
      assert.equal(admin.status, 200);
      const record = (admin.body as unknown as { data: { paymentMethod: string; manualReview: boolean; amountMinor: number; cardFee: unknown }[] }).data[0]!;
      assert.equal(record.paymentMethod, 'STRIPE');
      assert.equal(record.amountMinor, 3000);
      assert.deepEqual(record.cardFee, { creditMinor: 3000, feeMinor: 170, chargedMinor: 3170 });
      assert.equal(record.manualReview, true);
    });

    await test('OS6 unknown events, foreign sessions and wrong-livemode events are safely rejected or ignored', async () => {
      const unknown = await postWebhook(server!.base, event('customer.created', { id: 'cus_1', object: 'customer' }));
      assert.equal(unknown.status, 200);
      assert.equal(unknown.body!.handled, false);
      const foreign = await postWebhook(server!.base, event('checkout.session.completed', { id: 'cs_test_foreign', object: 'checkout.session',
        mode: 'subscription', status: 'complete', payment_status: 'paid', client_reference_id: null, metadata: {} }));
      assert.equal(foreign.status, 200);
      assert.equal(foreign.body!.handled, false);
      const wrongModeBody = JSON.stringify({ id: 'evt_live_mismatch', object: 'event', type: 'checkout.session.completed',
        livemode: true, created: Math.floor(Date.now() / 1000), data: { object: { object: 'checkout.session' } } });
      const wrongMode = await postWebhook(server!.base, wrongModeBody);
      assert.equal(wrongMode.status, 400);
    });

    await test('OS7 refresh credits a paid session without a webhook; cancel expires an open session', async () => {
      const paid = await create(1000);
      stub.pay(String((await order(String(paid.id))).provider_transaction_id));
      const refreshed = await api(server!.base, `/ownline/recharge/orders/${paid.id}/refresh`, cookie, origin, {});
      assert.equal(refreshed.status, 201, JSON.stringify(refreshed.body));
      assert.equal((await order(String(paid.id))).status, 'SUCCEEDED');
      assert.equal(await ledger(String(paid.id)), 1);
      const open = await create(1000);
      const cancelled = await api(server!.base, `/ownline/recharge/orders/${open.id}/cancel`, cookie, origin, {});
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
      const row = await order(String(open.id));
      assert.equal(row.status, 'CANCELLED');
      assert.equal(stub.sessions.get(row.provider_transaction_id!)!.status, 'expired');
    });

    await test('OS9 a paid session whose amount_total is not the stored charged total is never credited', async () => {
      const before = await balance();
      const created = await create(1000);
      const session = stub.pay(String((await order(String(created.id))).provider_transaction_id));
      // Paid only the credit (fee line missing): must not credit, opens PAYMENT_EVIDENCE_MISMATCH.
      const short = await postWebhook(server!.base, event('checkout.session.completed', { ...session, amount_total: 1000 }));
      assert.equal(short.status, 200, JSON.stringify(short.body));
      let row = await order(String(created.id));
      assert.notEqual(row.status, 'SUCCEEDED');
      assert.equal(row.last_error, 'PAYMENT_EVIDENCE_MISMATCH');
      assert.equal(await ledger(String(created.id)), 0);
      assert.equal(await balance(), before);
      const { rows: [exception] } = await db.query<{ details: Record<string, unknown> }>(`SELECT details FROM point_exceptions
        WHERE recharge_order_id=$1 AND kind='PAYMENT_EVIDENCE_MISMATCH'`, [created.id]);
      assert.equal(exception!.details.amountMinor, 1000);
      assert.equal(exception!.details.expectedAmountMinor, 1078);
      // The genuine event (amount_total 1078) then credits the $10 once.
      assert.equal((await postWebhook(server!.base, event('checkout.session.completed', session))).status, 200);
      row = await order(String(created.id));
      assert.equal(row.status, 'SUCCEEDED');
      assert.equal(row.points, 1000);
      assert.equal(await ledger(String(created.id)), 1);
    });

    await test('OS10 card surcharge formula: examples, minimum on the charged total, configurable rate', () => {
      const rate = { percentBps: 440, fixedMinor: 30 };
      assert.deepEqual(ownlineCardCharge(500, rate), { creditMinor: 500, feeMinor: 55, chargedMinor: 555 });
      assert.deepEqual(ownlineCardCharge(1000, rate), { creditMinor: 1000, feeMinor: 78, chargedMinor: 1078 });
      assert.deepEqual(ownlineCardCharge(5000, rate), { creditMinor: 5000, feeMinor: 262, chargedMinor: 5262 });
      // Worst-case net after 4.4% + 30c never falls below the credit.
      for (let credit = 1; credit <= 200000; credit += 7) {
        const { chargedMinor } = ownlineCardCharge(credit, rate);
        assert.ok(chargedMinor * (1 - 0.044) - 30 >= credit - 1e-9, String(credit));
        assert.ok((chargedMinor - 1) * (1 - 0.044) - 30 < credit, `minimal ${credit}`);
      }
      assert.deepEqual(ownlineCardCharge(1000, { percentBps: 0, fixedMinor: 0 }), { creditMinor: 1000, feeMinor: 0, chargedMinor: 1000 });
      assert.deepEqual(ownlineCardCharge(1000, { percentBps: 290, fixedMinor: 30 }), { creditMinor: 1000, feeMinor: 61, chargedMinor: 1061 });
      const custom = stripeEnvironment(base, true, { OWNLINE_STRIPE_FEE_PERCENT: '2.9', OWNLINE_STRIPE_FEE_FIXED_CENTS: '0' }).values;
      assert.equal(custom.OWNLINE_STRIPE_FEE_PERCENT, 2.9);
      assert.equal(custom.OWNLINE_STRIPE_FEE_FIXED_CENTS, 0);
      assert.equal(environment.values.OWNLINE_STRIPE_FEE_PERCENT, 4.4);
      assert.equal(environment.values.OWNLINE_STRIPE_FEE_FIXED_CENTS, 30);
      // Blank env placeholders must fall back to defaults instead of coercing to 0.
      const blankFees = stripeEnvironment(base, true, {
        OWNLINE_STRIPE_FEE_PERCENT: '', OWNLINE_STRIPE_FEE_FIXED_CENTS: '  ',
        OWNLINE_STRIPE_WECHAT_FEE_PERCENT: '', OWNLINE_STRIPE_WECHAT_FEE_FIXED_CENTS: ' ',
      }).values;
      assert.equal(blankFees.OWNLINE_STRIPE_FEE_PERCENT, 4.4);
      assert.equal(blankFees.OWNLINE_STRIPE_FEE_FIXED_CENTS, 30);
      assert.equal(blankFees.OWNLINE_STRIPE_WECHAT_FEE_PERCENT, undefined);
      assert.equal(blankFees.OWNLINE_STRIPE_WECHAT_FEE_FIXED_CENTS, undefined);
      assert.throws(() => stripeEnvironment(base, true, { OWNLINE_STRIPE_FEE_PERCENT: '4.444' }));
      assert.throws(() => stripeEnvironment(base, true, { OWNLINE_STRIPE_FEE_FIXED_CENTS: '-1' }));
    });

    await test('OS12 WeChat Pay via Stripe: $5 min, locked wechat_pay session, async webhook credit, and independent kill-switch', async () => {
      const overview = await api(server!.base, '/ownline/recharge', cookie, origin);
      assert.equal(overview.body!.data!.wechatPayAvailable, true);
      assert.deepEqual(overview.body!.data!.wechatPayFee, { percentBps: 440, fixedMinor: 30 });
      assert.equal(overview.body!.data!.wechatPayMinMinor, 500);
      const tooSmall = await api(server!.base, '/ownline/recharge/orders', cookie, origin,
        { amountMinor: 400, idempotencyKey: randomUUID(), paymentMethod: 'WECHAT_PAY' });
      assert.equal(tooSmall.status, 400);
      assert.match(JSON.stringify(tooSmall.body), /WECHAT_PAY_MINIMUM/);

      const before = await balance();
      const createdRes = await api(server!.base, '/ownline/recharge/orders', cookie, origin,
        { amountMinor: 500, idempotencyKey: randomUUID(), paymentMethod: 'WECHAT_PAY' });
      assert.equal(createdRes.status, 201, JSON.stringify(createdRes.body));
      const created = createdRes.body!.data!;
      assert.equal(created.paymentMethod, 'STRIPE');
      assert.equal(created.stripeMethod, 'wechat_pay');
      assert.deepEqual(created.cardFee, { creditMinor: 500, feeMinor: 55, chargedMinor: 555 });
      const call = [...stub.calls].reverse().find(item => item.path === '/v1/checkout/sessions' && item.method === 'POST')!;
      assert.equal(call.body!.get('allowed_payment_method_types[0]'), 'wechat_pay');
      assert.equal(call.body!.get('payment_method_options[wechat_pay][client]'), 'web');
      assert.equal(call.body!.get('line_items[1][price_data][product_data][name]'), '微信支付通道费 / WeChat Pay processing fee');
      assert.equal(call.body!.get('metadata[ownline_stripe_method]'), 'wechat_pay');

      const sessionId = String((await order(String(created.id))).provider_transaction_id);
      const session = stub.sessions.get(sessionId)!;
      // Delayed confirmation: completed+unpaid waits, async_payment_succeeded+paid credits once.
      const awaiting = await postWebhook(server!.base, event('checkout.session.completed', { ...session, status: 'complete', payment_status: 'unpaid' }));
      assert.equal(awaiting.status, 200);
      assert.equal((await order(String(created.id))).status, 'PENDING');
      assert.equal((await order(String(created.id))).state, 'paid_awaiting_callback');
      assert.equal(await balance(), before);

      const paidSession = stub.pay(sessionId);
      const settled = await postWebhook(server!.base, event('checkout.session.async_payment_succeeded', paidSession));
      assert.equal(settled.status, 200);
      assert.equal((await order(String(created.id))).status, 'SUCCEEDED');
      assert.equal(await ledger(String(created.id)), 1);
      assert.equal(await balance(), before + 500);

      const adminWechat = await api(server!.base, `/ownline/admin/recharges?paymentMethod=WECHAT_PAY&search=${created.orderNumber}`, server!.cookies.admin!, origin);
      assert.equal(adminWechat.status, 200);
      const records = (adminWechat.body as unknown as { data: { orderNumber: string; stripeMethod: string | null }[] }).data;
      assert.equal(records.length, 1);
      assert.equal(records[0]!.stripeMethod, 'wechat_pay');

      // Async failure: completed(unpaid) -> async_payment_failed -> refresh must keep FAILED/failed.
      const failCreatedRes = await api(server!.base, '/ownline/recharge/orders', cookie, origin,
        { amountMinor: 500, idempotencyKey: randomUUID(), paymentMethod: 'WECHAT_PAY' });
      assert.equal(failCreatedRes.status, 201, JSON.stringify(failCreatedRes.body));
      const failId = String(failCreatedRes.body!.data!.id);
      const failSessionId = String((await order(failId)).provider_transaction_id);
      const failSession = stub.sessions.get(failSessionId)!;
      failSession.status = 'complete';
      failSession.payment_status = 'unpaid';
      assert.equal((await postWebhook(server!.base, event('checkout.session.completed', failSession))).status, 200);
      assert.equal((await order(failId)).state, 'paid_awaiting_callback');
      assert.equal((await postWebhook(server!.base, event('checkout.session.async_payment_failed', failSession))).status, 200);
      assert.equal((await order(failId)).status, 'FAILED');
      assert.equal((await order(failId)).state, 'failed');
      const failRefreshed = await api(server!.base, `/ownline/recharge/orders/${failId}/refresh`, cookie, origin, {});
      assert.equal(failRefreshed.status, 201, JSON.stringify(failRefreshed.body));
      assert.equal((await order(failId)).status, 'FAILED');
      assert.equal((await order(failId)).state, 'failed');
    });

    await server.close();
    server = undefined;
    const noWechat = await openOwnlineTestServer(db, stripeEnvironment(base, true,
      { OWNLINE_STRIPE_WECHAT_ENABLED: 'false' }), { buyer: buyer.email });
    try {
      await test('OS13 OWNLINE_STRIPE_WECHAT_ENABLED=false hides WeChat Pay while keeping Card open', async () => {
        const overview = await api(noWechat.base, '/ownline/recharge', noWechat.cookies.buyer!, origin);
        assert.equal(overview.body!.data!.stripeAvailable, true);
        assert.equal(overview.body!.data!.wechatPayAvailable, false);
        const refused = await api(noWechat.base, '/ownline/recharge/orders', noWechat.cookies.buyer!, origin,
          { amountMinor: 500, idempotencyKey: randomUUID(), paymentMethod: 'WECHAT_PAY' });
        assert.equal(refused.status, 409);
        assert.equal(refused.body!.error!.code, 'PAYMENT_METHOD_UNAVAILABLE');
      });
    } finally { await noWechat.close(); }
    const custom = await openOwnlineTestServer(db, stripeEnvironment(base, true,
      { OWNLINE_STRIPE_FEE_PERCENT: '2.9', OWNLINE_STRIPE_FEE_FIXED_CENTS: '0' }), { buyer: buyer.email });
    try {
      await test('OS11 OWNLINE_STRIPE_FEE_* change the overview rate and the charged total', async () => {
        const overview = await api(custom.base, '/ownline/recharge', custom.cookies.buyer!, origin);
        assert.deepEqual(overview.body!.data!.stripeFee, { percentBps: 290, fixedMinor: 0 });
        const created = await api(custom.base, '/ownline/recharge/orders', custom.cookies.buyer!, origin,
          { amountMinor: 5000, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        // ceil(5000 / 0.971) = 5150
        assert.deepEqual(created.body!.data!.cardFee, { creditMinor: 5000, feeMinor: 150, chargedMinor: 5150 });
        const row = await order(String(created.body!.data!.id));
        assert.equal(stub.sessions.get(row.provider_transaction_id!)!.amount_total, 5150);
      });
    } finally { await custom.close(); }
    closed = await openOwnlineTestServer(db, stripeEnvironment(base, false), { buyer: buyer.email });
    await test('OS8 with OWNLINE_STRIPE_ENABLED=false the channel is hidden and STRIPE orders are refused', async () => {
      const overview = await api(closed!.base, '/ownline/recharge', closed!.cookies.buyer!, origin);
      assert.equal(overview.body!.data!.stripeAvailable, false);
      const refused = await api(closed!.base, '/ownline/recharge/orders', closed!.cookies.buyer!, origin,
        { amountMinor: 1000, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' });
      assert.equal(refused.status, 409);
      assert.equal(refused.body!.error!.code, 'PAYMENT_METHOD_UNAVAILABLE');
    });
  } finally {
    await server?.close();
    await closed?.close();
    stub.restore();
    if (settings.rows[0]) {
      await db.query(`UPDATE recharge_settings SET rules=$1::jsonb WHERE storefront_id='ownline'`, [JSON.stringify(settings.rows[0].rules)]);
    } else await db.query(`DELETE FROM recharge_settings WHERE storefront_id='ownline'`);
  }
}
