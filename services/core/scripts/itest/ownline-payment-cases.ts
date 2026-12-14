import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Database } from '../../src/database.js';
import { Environment, validateDeployment, type DeploymentValidationValues } from '../../src/environment.js';
import { MockPayssionProvider, RealPayssionProvider } from '../../src/payment/payssion.js';
import { ApiFailure } from '../../src/http.js';
import { openOwnlineTestServer, ownlineHostFetch } from './ownline-test-server.js';
import { familyContext, type FamilyContext } from './family-context.js';

type ApiBody = { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
type BuyerFixture = { id: string; email: string };
type OwnlineTestServer = { base: string; cookies: Record<string, string>; close: () => Promise<void> };
type PaymentOrderFixture = { id: string; orderNumber: string };
type PaymentOrderRow = {
  id: string;
  order_number: string;
  currency: string;
  amount_minor: number;
  points: number;
  status: string;
  provider_transaction_id: string | null;
  points_ledger_id: string | null;
};
type RequestOptions = {
  cookie?: string;
  host?: string;
  origin?: string | null;
  method?: 'GET' | 'POST';
  body?: unknown;
  rawBody?: string;
  contentType?: string;
};

const ORDER_AMOUNT_MINOR = 500;
const RECHARGE_RULES = {
  enabled: true,
  dailyMinor: null,
  currency: 'USD',
  fractionDigits: 2,
  minimumMinor: 100,
  maximumMinor: 1000,
  presetsMinor: [100, 500, 1000],
  exchangeAmountMinor: 100,
  exchangePoints: 100,
};

function md5(parts: readonly string[]) {
  return createHash('md5').update(parts.join('|'), 'utf8').digest('hex');
}

function signedNotification(apiKey: string, secretKey: string, fields: {
  pm_id: string; amount: string; currency: string; order_id: string; state: string;
}) {
  return JSON.stringify({ ...fields, notify_sig: md5([
    apiKey, fields.pm_id, fields.amount, fields.currency, fields.order_id, fields.state, secretKey,
  ]) });
}

async function createBuyer(db: Database, family: FamilyContext, label: string, shopId: string | null = null): Promise<BuyerFixture> {
  const id = randomUUID();
  const email = `${family.site}-payment-${id}@example.invalid`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind,shop_id)
      VALUES($1,$2,'itest-no-login',$3,'USER','ACTIVE','LOCAL',$4)`, [id, email, `Payment ${label}`, shopId]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [id]);
  });
  return { id, email };
}

async function createAgentShop(db: Database, environment: Environment) {
  const family = familyContext(environment);
  const agentUserId = randomUUID();
  const agentId = randomUUID();
  const connectionId = randomUUID();
  const shopId = randomUUID();
  const suffix = randomUUID();
  const applicationId = family.applicationId;
  const issuer = family.issuer;
  const subject = `itest-${family.site}-payment-${suffix}`;
  const hostname = `shop-${suffix.replaceAll('-', '')}.itest.invalid`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind)
      VALUES($1,$2,'itest-no-login','Payment fixture agent','USER','ACTIVE','PINCLODE')`,
    [agentUserId, `${family.site}-${agentUserId}@pinclode.invalid`]);
    await client.query('INSERT INTO agents(id,user_id,name,level) VALUES($1,$2,$3,1)', [agentId, agentUserId, `Payment fixture ${suffix}`]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES($1,$2,$3,$4,$5,$6)`, [family.site, applicationId, issuer, subject, agentUserId, agentId]);
    await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,status,owner_kind,historical_only,
        agent_id,application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_token,refresh_token,access_expires_at,refresh_expires_at)
      VALUES($1,$2,$3,$4,'ACTIVE','AGENT',false,$5,$6,$7,$8,'ACTIVE',ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],
        'itest-access','itest-refresh',now()+interval '1 hour',now()+interval '7 days')`,
    [connectionId, environment.pcProvider, `itest-${family.site}-payment-${suffix}`, family.storefrontId, agentId, applicationId, issuer, subject]);
    await client.query(`INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by)
      VALUES($1,$2,'AGENT',$3,$4,$5)`, [shopId, family.site, agentId, connectionId, agentUserId]);
    await client.query(`INSERT INTO ownline_shop_domains(shop_id,hostname,status,is_primary,verification_token_hash,created_by,verified_at,activated_at)
      VALUES($1,$2,'ACTIVE',true,'itest-domain-token',$3,now(),now())`, [shopId, hostname, agentUserId]);
  });
  return { shopId, hostname };
}

async function pointBalance(db: Database, userId: string) {
  const { rows: [row] } = await db.query<{ available_points: number }>(
    'SELECT available_points FROM point_accounts WHERE user_id=$1', [userId]);
  assert.ok(row, `Point account for ${userId} exists`);
  return row.available_points;
}

async function rechargeLedgerCount(db: Database, userId: string, orderId: string) {
  const { rows: [row] } = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM point_ledger
    WHERE user_id=$1 AND type='RECHARGE' AND recharge_order_id=$2`, [userId, orderId]);
  return row!.count;
}

async function getOrder(db: Database, orderId: string): Promise<PaymentOrderRow> {
  const { rows: [row] } = await db.query<PaymentOrderRow>(`SELECT id,order_number,currency,amount_minor::float8,points,status,
      provider_transaction_id,points_ledger_id FROM recharge_orders WHERE id=$1`, [orderId]);
  assert.ok(row, `Recharge order ${orderId} exists`);
  return row;
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try { return JSON.parse(text) as unknown; } catch { return text; }
}

async function callApi(base: string, path: string, options: RequestOptions = {}) {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.host) headers.host = options.host;
  if (options.origin !== undefined && options.origin !== null) headers.origin = options.origin;
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers['content-type'] = options.contentType ?? 'application/json';
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['content-type'] = options.contentType ?? 'application/json';
  }
  const response = await ownlineHostFetch(`${base}${path}`, { method: options.method ?? 'GET', headers, body });
  return { response, body: await parseBody(response) };
}

function responseData(body: unknown): Record<string, unknown> {
  assert.ok(body && typeof body === 'object' && 'data' in body, 'Successful API response has a data envelope');
  const data = (body as ApiBody).data;
  assert.ok(data && typeof data === 'object');
  return data;
}

function errorCode(body: unknown) {
  return body && typeof body === 'object' && 'error' in body
    ? (body as ApiBody).error?.code
    : undefined;
}

async function createOrder(base: string, cookie: string, origin: string, amountMinor = ORDER_AMOUNT_MINOR): Promise<PaymentOrderFixture> {
  const result = await callApi(base, '/ownline/recharge/orders', {
    cookie, origin, method: 'POST', body: { amountMinor, idempotencyKey: randomUUID() },
  });
  assert.ok(result.response.ok, `Create recharge order returned ${result.response.status}: ${JSON.stringify(result.body)}`);
  const data = responseData(result.body);
  assert.equal(typeof data.id, 'string');
  assert.equal(typeof data.orderNumber, 'string');
  assert.equal(typeof data.redirectUrl, 'string');
  return { id: data.id as string, orderNumber: data.orderNumber as string };
}

async function setMockState(base: string, cookie: string, origin: string, order: PaymentOrderFixture, state: 'completed' | 'failed') {
  const result = await callApi(base, `/ownline/recharge/orders/${order.id}/mock-pay`, {
    cookie, origin, method: 'POST', body: { state },
  });
  assert.ok(result.response.ok, `Mock payment returned ${result.response.status}: ${JSON.stringify(result.body)}`);
}

function mockNotify(orderNumber: string, amountMinor = ORDER_AMOUNT_MINOR, state: 'pending' | 'completed' | 'failed' = 'completed', format: 'json' | 'form' = 'json') {
  const provider = new MockPayssionProvider();
  provider.restore({ orderId: orderNumber, amountMinor: ORDER_AMOUNT_MINOR, state });
  return provider.createNotifyBody(orderNumber, { amountMinor, state, format });
}

async function postNotify(base: string, rawBody: string, contentType = 'application/json', origin: string | null = null) {
  return callApi(base, '/ownline/recharge/notify', {
    method: 'POST', rawBody, contentType, origin,
  });
}

function assertNoCredit(order: PaymentOrderRow, ledgerCount: number) {
  assert.notEqual(order.status, 'SUCCEEDED');
  assert.equal(order.points_ledger_id, null);
  assert.equal(ledgerCount, 0);
}

async function testPayssionHttpProtocol() {
  await test('OP1 Real Payssion adapter signs USD form requests and accepts only an HTTPS allowlisted redirect', async () => {
    const apiKey = 'k';
    const secretKey = 's';
    const config = {
      mode: 'real' as const,
      apiKey,
      secretKey,
      baseUrl: 'https://payments.example.test/v1',
      pmId: 'itest-paymethod',
      redirectHosts: ['allowed.example.test'],
      returnUrl: 'https://shop.example.test/payment-return',
      timeoutMs: 2500,
    };
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const responses: unknown[] = [
      { result_code: 200, transaction: { transaction_id: 'tx-itest-001' }, redirect_url: 'http://allowed.example.test/checkout?order=1' },
      { result_code: 200, transaction: {
        transaction_id: 'tx-itest-001', order_id: 'OL-R-ITEST-001', pm_id: config.pmId,
        amount: '12.34', currency: 'USD', state: 'completed',
      } },
    ];
    const fetcher: typeof fetch = async (input, init = {}) => {
      requests.push({ url: String(input), init });
      const next = responses.shift();
      assert.notEqual(next, undefined, 'The adapter should issue only the expected local fake-provider requests');
      return new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const provider = new RealPayssionProvider(config, { fetcher });
    const created = await provider.create({
      orderId: 'OL-R-ITEST-001', amountMinor: 1234, currency: 'USD',
      description: 'OwnLine integration payment', payerEmail: 'buyer@example.invalid',
    });
    assert.equal(created.transactionId, 'tx-itest-001');
    assert.equal(created.redirectUrl, 'https://allowed.example.test/checkout?order=1');
    assert.equal(requests[0]?.url, 'https://payments.example.test/v1/payments');
    const createInit = requests[0]!.init;
    assert.equal(createInit.method, 'POST');
    assert.equal(createInit.redirect, 'error');
    assert.ok(createInit.signal instanceof AbortSignal, 'Provider requests have an abort timeout');
    const createFields = new URLSearchParams(String(createInit.body));
    assert.equal(createFields.get('api_key'), apiKey);
    assert.equal(createFields.get('pm_id'), config.pmId);
    assert.equal(createFields.get('amount'), '12.34');
    assert.equal(createFields.get('currency'), 'USD');
    assert.equal(createFields.get('order_id'), 'OL-R-ITEST-001');
    assert.equal(createFields.get('return_url'), config.returnUrl);
    assert.equal(createFields.get('api_sig'), md5([apiKey, config.pmId, '12.34', 'USD', 'OL-R-ITEST-001', secretKey]));

    const transaction = await provider.details({ transactionId: created.transactionId, orderId: 'OL-R-ITEST-001' });
    assert.deepEqual(transaction, {
      transactionId: 'tx-itest-001', orderId: 'OL-R-ITEST-001', pmId: config.pmId,
      amountMinor: 1234, currency: 'USD', state: 'completed',
    });
    assert.equal(requests[1]?.url, 'https://payments.example.test/v1/payment/details');
    const detailsFields = new URLSearchParams(String(requests[1]!.init.body));
    assert.equal(detailsFields.get('api_sig'), md5([apiKey, 'tx-itest-001', 'OL-R-ITEST-001', secretKey]));

    const mismatchedCurrency = signedNotification(apiKey, secretKey, {
      pm_id: config.pmId, amount: '12.34', currency: 'EUR', order_id: 'OL-R-ITEST-001', state: 'completed',
    });
    await assert.rejects(provider.verifyNotify(mismatchedCurrency, {
      transactionId: 'tx-itest-001', orderId: 'OL-R-ITEST-001', amountMinor: 1234, currency: 'USD',
    }));
    const mismatchedMethod = signedNotification(apiKey, secretKey, {
      pm_id: 'other-method', amount: '12.34', currency: 'USD', order_id: 'OL-R-ITEST-001', state: 'completed',
    });
    await assert.rejects(provider.verifyNotify(mismatchedMethod, {
      transactionId: 'tx-itest-001', orderId: 'OL-R-ITEST-001', amountMinor: 1234, currency: 'USD',
    }));

    const badRedirectProvider = new RealPayssionProvider(config, {
      fetcher: async () => new Response(JSON.stringify({ result_code: 200,
        transaction: { transaction_id: 'tx-itest-002' }, redirect_url: 'https://outside.example.test/pay' }), { status: 200 }),
    });
    await assert.rejects(badRedirectProvider.create({
      orderId: 'OL-R-ITEST-002', amountMinor: 100, currency: 'USD', description: 'test', payerEmail: 'buyer@example.invalid',
    }));
    const malformedSuccess = new RealPayssionProvider(config, {
      fetcher: async () => new Response(JSON.stringify({ result_code: 200,
        transaction: { transaction_id: 'tx-created-without-redirect' } }), { status: 200 }),
    });
    await assert.rejects(malformedSuccess.create({
      orderId: 'OL-R-ITEST-003', amountMinor: 100, currency: 'USD', description: 'test', payerEmail: 'buyer@example.invalid',
    }), (error: unknown) => error instanceof ApiFailure && errorCode(error.getResponse()) === 'PAYMENT_PROVIDER_RESPONSE_INVALID');
  });
}

async function testProductionValidation(site: FamilyContext['site']) {
  await test('OP2 production deployment requires HTTPS Payssion URLs and nonempty payment identifiers', () => {
    const base = {
      NODE_ENV: 'production' as const,
      SITE_ID: site,
      PROCESS_ROLE: 'api' as const,
      PC_MODE: 'real' as const,
      LOCAL_SANDBOX: false,
      PC_WORKER_SCOPE: 'agents' as const,
      PC_WORKER_CONNECTION_IDS: [],
    };
    const invalidValues = { ...base, PAYMENT_MODE: 'real' } as DeploymentValidationValues;
    const invalidRaw: NodeJS.ProcessEnv = {
      OWNLINE_DOMAIN_VERIFY: 'dns',
      PAYMENT_MODE: 'real',
      // The default gateway is Epusdt since 2026-11-19; this case checks Payssion explicitly.
      PAYMENT_PROVIDER: 'payssion',
      PAYSSION_API_KEY: '',
      PAYSSION_SECRET_KEY: '',
      PAYSSION_BASE_URL: 'http://payments.example.test',
      PAYSSION_PM_ID: '',
      PAYSSION_REDIRECT_HOSTS: 'allowed.example.test',
      PAYMENT_RETURN_URL: 'http://shop.example.test/return',
      PAYMENT_NOTIFY_URL: 'http://shop.example.test/api/ownline/recharge/notify',
    };
    const invalid = validateDeployment(invalidValues, invalidRaw);
    // The live gateway (Epusdt) has the same production guard: identifiers present, HTTPS gateway and callback.
    const epusdt = validateDeployment(invalidValues, { OWNLINE_DOMAIN_VERIFY: 'dns', PAYMENT_MODE: 'real', PAYMENT_PROVIDER: 'epusdt',
      EPUSDT_PID: '', EPUSDT_SECRET_KEY: '', EPUSDT_BASE_URL: 'http://pay.example.test', EPUSDT_NOTIFY_URL: 'http://shop.example.test/api/ownline/recharge/epusdt/notify' });
    for (const name of ['EPUSDT_PID', 'EPUSDT_SECRET_KEY', 'EPUSDT_BASE_URL', 'EPUSDT_NOTIFY_URL']) assert.ok(epusdt.some(message => message.includes(name)), name);
    assert.ok(invalid.some(message => /PAYSSION_API_KEY/i.test(message)));
    assert.ok(invalid.some(message => /PAYSSION_SECRET_KEY/i.test(message)));
    assert.ok(invalid.some(message => /PAYSSION_PM_ID/i.test(message)));
    assert.ok(invalid.filter(message => /https/i.test(message)).length >= 3, 'Base, return and notify URLs each require HTTPS in production');

    const valid = validateDeployment(invalidValues, {
      ...invalidRaw,
      PAYSSION_API_KEY: 'k',
      PAYSSION_SECRET_KEY: 's',
      PAYSSION_BASE_URL: 'https://payments.example.test',
      PAYSSION_PM_ID: 'itest-paymethod',
      PAYMENT_RETURN_URL: 'https://shop.example.test/return',
      PAYMENT_NOTIFY_URL: 'https://shop.example.test/api/ownline/recharge/notify',
    });
    assert.deepEqual(valid.filter(message => /PAYMENT|PAYSSION/i.test(message)), []);
  });
}

/** Lease-family payment scenarios run on the generated local integration database and HTTP runtime. */
export async function runOwnlinePaymentTests(db: Database, environment: Environment): Promise<void> {
  const family = familyContext(environment);
  await testPayssionHttpProtocol();
  await testProductionValidation(family.site);
  const admin = await db.query<{ id: string }>('SELECT id FROM users WHERE email=$1 AND role=\'ADMIN\' AND account_status=\'ACTIVE\'',
    [family.accountEmail('admin')]);
  assert.ok(admin.rows[0], `The seeded ${family.fixtureName} administrator exists`);
  const officialBuyer = await createBuyer(db, family, 'official');
  const restrictedBuyer = await createBuyer(db, family, 'restricted');
  const agentShop = await createAgentShop(db, environment);
  const proxyBuyer = await createBuyer(db, family, 'proxy', agentShop.shopId);
  const previousSettings = await db.query<{ rules: unknown; version: number; updated_at: Date; updated_by: string | null }>(
    'SELECT rules,version,updated_at,updated_by FROM recharge_settings WHERE storefront_id=$1', [family.storefrontId]);
  let server: OwnlineTestServer | undefined;
  try {
    // Keep the OFF state scoped to this disposable lease-family settings row.
    await db.query('DELETE FROM recharge_settings WHERE storefront_id=$1', [family.storefrontId]);
    server = await openOwnlineTestServer(db, environment, {
      buyer: officialBuyer.email,
      restricted: restrictedBuyer.email,
      proxy: proxyBuyer.email,
      admin: family.accountEmail('admin'),
    });
    const origin = environment.values.WEB_ORIGIN;
    const buyerCookie = server.cookies.buyer!;
    const restrictedCookie = server.cookies.restricted!;
    const proxyCookie = server.cookies.proxy!;
    const adminCookie = server.cookies.admin!;
    const agentOrigin = `${new URL(origin).protocol}//${agentShop.hostname}${new URL(origin).port ? `:${new URL(origin).port}` : ''}`;

    await test('OP3 C7 unconfigured recharge stays closed and creates no order', async () => {
      const overview = await callApi(server!.base, '/ownline/recharge', { cookie: buyerCookie, origin });
      assert.ok(overview.response.ok, `Recharge overview returned ${overview.response.status}`);
      const overviewData = responseData(overview.body);
      assert.equal(overviewData.rules, null);
      const before = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM recharge_orders WHERE user_id=$1`, [officialBuyer.id]);
      const create = await callApi(server!.base, '/ownline/recharge/orders', {
        cookie: buyerCookie, origin, method: 'POST', body: { amountMinor: ORDER_AMOUNT_MINOR, idempotencyKey: randomUUID() },
      });
      assert.equal(create.response.ok, false);
      assert.equal(errorCode(create.body), 'RECHARGE_NOT_CONFIGURED');
      const after = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM recharge_orders WHERE user_id=$1`, [officialBuyer.id]);
      assert.equal(after.rows[0]?.count, before.rows[0]?.count);
    });

    await db.query(`INSERT INTO recharge_settings(storefront_id,rules,version,updated_by)
      VALUES($1,$2::jsonb,1,$3)
      ON CONFLICT(storefront_id) DO UPDATE SET rules=excluded.rules,version=recharge_settings.version+1,
        updated_by=excluded.updated_by,updated_at=now()`, [family.storefrontId, JSON.stringify(RECHARGE_RULES), admin.rows[0]!.id]);

    await test('OP4 C1 completed single payment credits the buyer once and appears in recharge records', async () => {
      const before = await pointBalance(db, officialBuyer.id);
      const order = await createOrder(server!.base, buyerCookie, origin);
      const row = await getOrder(db, order.id);
      assert.equal(row.status, 'PENDING');
      assert.equal(row.currency, 'USD');
      assert.equal(row.amount_minor, ORDER_AMOUNT_MINOR);
      await setMockState(server!.base, buyerCookie, origin, order, 'completed');
      const notify = await postNotify(server!.base, mockNotify(order.orderNumber));
      assert.ok(notify.response.ok, `Signed notify returned ${notify.response.status}: ${JSON.stringify(notify.body)}`);
      const credited = await getOrder(db, order.id);
      assert.equal(credited.status, 'SUCCEEDED');
      assert.ok(credited.provider_transaction_id);
      assert.ok(credited.points_ledger_id);
      assert.equal(await pointBalance(db, officialBuyer.id), before + credited.points);
      assert.equal(await rechargeLedgerCount(db, officialBuyer.id, order.id), 1);
      const read = await callApi(server!.base, `/ownline/recharge/orders/${order.id}`, { cookie: buyerCookie, origin });
      assert.ok(read.response.ok);
      const records = await callApi(server!.base, '/ownline/recharge/records', { cookie: buyerCookie, origin });
      assert.ok(records.response.ok);
      assert.ok(JSON.stringify(records.body).includes(order.orderNumber));
      const adminRecords = await callApi(server!.base, '/ownline/admin/recharges', { cookie: adminCookie, origin });
      assert.ok(adminRecords.response.ok);
      assert.ok(JSON.stringify(adminRecords.body).includes(order.orderNumber));
    });

    await test('OP5 C2 concurrent and repeated notifications produce exactly one RECHARGE ledger entry', async () => {
      const before = await pointBalance(db, officialBuyer.id);
      const order = await createOrder(server!.base, buyerCookie, origin);
      await setMockState(server!.base, buyerCookie, origin, order, 'completed');
      const body = mockNotify(order.orderNumber);
      const simultaneous = await Promise.all([
        postNotify(server!.base, body),
        postNotify(server!.base, body),
      ]);
      assert.ok(simultaneous.every(result => result.response.ok), 'Concurrent duplicate callbacks are acknowledged safely');
      const repeated = await postNotify(server!.base, body);
      assert.ok(repeated.response.ok, `Repeated notify returned ${repeated.response.status}`);
      const row = await getOrder(db, order.id);
      assert.equal(row.status, 'SUCCEEDED');
      assert.equal(await rechargeLedgerCount(db, officialBuyer.id, order.id), 1);
      assert.equal(await pointBalance(db, officialBuyer.id), before + row.points);
    });

    await test('OP6 C3 invalid notification signature returns 403 without crediting points', async () => {
      const order = await createOrder(server!.base, buyerCookie, origin);
      const fields = JSON.parse(mockNotify(order.orderNumber)) as Record<string, string>;
      fields.notify_sig = `${fields.notify_sig.slice(0, -1)}${fields.notify_sig.endsWith('0') ? '1' : '0'}`;
      const result = await postNotify(server!.base, JSON.stringify(fields));
      assert.equal(result.response.status, 403);
      const row = await getOrder(db, order.id);
      assertNoCredit(row, await rechargeLedgerCount(db, officialBuyer.id, order.id));
    });

    await test('OP7 C4 amount, currency and payment-method mismatches are rejected without credit', async () => {
      const order = await createOrder(server!.base, buyerCookie, origin);
      const wrongAmount = await postNotify(server!.base, mockNotify(order.orderNumber, ORDER_AMOUNT_MINOR - 1));
      assert.equal(wrongAmount.response.ok, false, 'A correctly signed but mismatched amount is rejected');
      const wrongCurrencyFields = JSON.parse(mockNotify(order.orderNumber)) as Record<string, string>;
      wrongCurrencyFields.currency = 'EUR';
      const wrongCurrency = await postNotify(server!.base, JSON.stringify(wrongCurrencyFields));
      assert.equal(wrongCurrency.response.ok, false);
      const wrongMethodFields = JSON.parse(mockNotify(order.orderNumber)) as Record<string, string>;
      wrongMethodFields.pm_id = 'other-method';
      const wrongMethod = await postNotify(server!.base, JSON.stringify(wrongMethodFields));
      assert.equal(wrongMethod.response.ok, false);
      const row = await getOrder(db, order.id);
      assertNoCredit(row, await rechargeLedgerCount(db, officialBuyer.id, order.id));
    });

    await test('OP8 C5 stale notification does not roll back authoritative completed details', async () => {
      const order = await createOrder(server!.base, buyerCookie, origin);
      await setMockState(server!.base, buyerCookie, origin, order, 'completed');
      const stale = await postNotify(server!.base, mockNotify(order.orderNumber, ORDER_AMOUNT_MINOR, 'pending', 'form'),
        'application/x-www-form-urlencoded');
      assert.ok(stale.response.ok, `Old signed notification returned ${stale.response.status}: ${JSON.stringify(stale.body)}`);
      const row = await getOrder(db, order.id);
      assert.equal(row.status, 'SUCCEEDED');
      assert.equal(await rechargeLedgerCount(db, officialBuyer.id, order.id), 1);
    });

    await test('OP9 C6 proxy buyers and proxy domains cannot create official recharge orders', async () => {
      const before = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM recharge_orders`);
      const proxyAtOfficial = await callApi(server!.base, '/ownline/recharge/orders', {
        cookie: proxyCookie, origin, method: 'POST', body: { amountMinor: ORDER_AMOUNT_MINOR, idempotencyKey: randomUUID() },
      });
      assert.equal(proxyAtOfficial.response.ok, false);
      const officialAtProxy = await callApi(server!.base, '/ownline/recharge/orders', {
        cookie: buyerCookie, host: agentShop.hostname, origin: agentOrigin, method: 'POST',
        body: { amountMinor: ORDER_AMOUNT_MINOR, idempotencyKey: randomUUID() },
      });
      assert.equal(officialAtProxy.response.ok, false);
      const after = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM recharge_orders`);
      assert.equal(after.rows[0]?.count, before.rows[0]?.count);
    });

    await test('OP10 restricted paid order is recorded as PAID_UNCREDITED and refresh retry credits after restoration', async () => {
      const before = await pointBalance(db, restrictedBuyer.id);
      const order = await createOrder(server!.base, restrictedCookie, origin);
      await db.query(`UPDATE point_accounts SET status='REVIEW' WHERE user_id=$1`, [restrictedBuyer.id]);
      await setMockState(server!.base, restrictedCookie, origin, order, 'completed');
      const notify = await postNotify(server!.base, mockNotify(order.orderNumber));
      assert.ok(notify.response.ok, `Restricted payment observation returned ${notify.response.status}`);
      let row = await getOrder(db, order.id);
      assert.equal(row.status, 'PAID_UNCREDITED');
      assert.equal(row.points_ledger_id, null);
      assert.equal(await rechargeLedgerCount(db, restrictedBuyer.id, order.id), 0);
      const exception = await db.query<{ status: string; kind: string }>(`SELECT status,kind FROM point_exceptions
        WHERE user_id=$1 AND recharge_order_id=$2 AND kind='PAID_UNCREDITED'`, [restrictedBuyer.id, order.id]);
      assert.equal(exception.rows[0]?.status, 'OPEN');
      await db.query(`UPDATE point_accounts SET status='ACTIVE' WHERE user_id=$1`, [restrictedBuyer.id]);
      const retry = await callApi(server!.base, `/ownline/recharge/orders/${order.id}/refresh`, {
        cookie: restrictedCookie, origin, method: 'POST', body: {},
      });
      assert.ok(retry.response.ok, `Restored payment refresh returned ${retry.response.status}: ${JSON.stringify(retry.body)}`);
      row = await getOrder(db, order.id);
      assert.equal(row.status, 'SUCCEEDED');
      assert.equal(await rechargeLedgerCount(db, restrictedBuyer.id, order.id), 1);
      assert.equal(await pointBalance(db, restrictedBuyer.id), before + row.points);
    });

    await test('OP11 notify rejects duplicate keys, non-string values and oversized JSON/form bodies without CORS', async () => {
      const order = await createOrder(server!.base, buyerCookie, origin);
      const valid = JSON.parse(mockNotify(order.orderNumber)) as Record<string, string>;
      const duplicateJson = `{"pm_id":"${valid.pm_id}","pm_id":"${valid.pm_id}","amount":"${valid.amount}","currency":"${valid.currency}","order_id":"${valid.order_id}","state":"${valid.state}","notify_sig":"${valid.notify_sig}"}`;
      const duplicateJsonResult = await postNotify(server!.base, duplicateJson, 'application/json', 'https://attacker.example.test');
      assert.equal(duplicateJsonResult.response.ok, false);
      assert.equal(duplicateJsonResult.response.headers.get('access-control-allow-origin'), null);

      const duplicateForm = new URLSearchParams({
        pm_id: valid.pm_id, amount: valid.amount, currency: valid.currency, order_id: valid.order_id,
        state: valid.state, notify_sig: valid.notify_sig,
      }).toString().replace(`pm_id=${encodeURIComponent(valid.pm_id)}`, `pm_id=${encodeURIComponent(valid.pm_id)}&pm_id=${encodeURIComponent(valid.pm_id)}`);
      const duplicateFormResult = await postNotify(server!.base, duplicateForm, 'application/x-www-form-urlencoded');
      assert.equal(duplicateFormResult.response.ok, false);

      const nonString = JSON.stringify({ ...valid, amount: 500 });
      const nonStringResult = await postNotify(server!.base, nonString);
      assert.equal(nonStringResult.response.ok, false);

      const oversized = JSON.stringify({ ...valid, padding: 'x'.repeat(17 * 1024) });
      const oversizedResult = await postNotify(server!.base, oversized);
      assert.equal(oversizedResult.response.ok, false);
      const row = await getOrder(db, order.id);
      assertNoCredit(row, await rechargeLedgerCount(db, officialBuyer.id, order.id));
    });

    await test('OP12 accepted recharge source facts remain immutable outside provider state', async () => {
      const order = await createOrder(server!.base, buyerCookie, origin);
      const { rows: [before] } = await db.query<{ source_payload: unknown }>('SELECT source_payload FROM recharge_orders WHERE id=$1', [order.id]);
      await assert.rejects(db.transaction(client => client.query(`UPDATE recharge_orders
        SET source_payload=source_payload || '{"sourceFact":"changed"}'::jsonb WHERE id=$1`, [order.id])),
      /Accepted recharge identity and conversion are immutable/);
      const { rows: [after] } = await db.query<{ source_payload: unknown }>('SELECT source_payload FROM recharge_orders WHERE id=$1', [order.id]);
      assert.deepEqual(after!.source_payload, before!.source_payload);
      assert.equal(await rechargeLedgerCount(db, officialBuyer.id, order.id), 0);
    });
  } finally {
    await server?.close();
    if (previousSettings.rows[0]) {
      const prior = previousSettings.rows[0];
      await db.query(`UPDATE recharge_settings SET rules=$1::jsonb,version=$2,updated_at=$3,updated_by=$4 WHERE storefront_id=$5`,
        [JSON.stringify(prior.rules), prior.version, prior.updated_at, prior.updated_by, family.storefrontId]);
    } else {
      await db.query('DELETE FROM recharge_settings WHERE storefront_id=$1', [family.storefrontId]);
    }
  }
}
