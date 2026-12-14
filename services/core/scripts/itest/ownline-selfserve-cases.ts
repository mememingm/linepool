import assert from 'node:assert/strict';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Database } from '../../src/database.js';
import { Environment } from '../../src/environment.js';
import { openOwnlineTestServer, ownlineHostFetch } from './ownline-test-server.js';
import { familyContext } from './family-context.js';
import { ownlineAgentBuyersSchema } from '@linepool/contracts/ownline';
import { maskOwnlinePhone } from '../../src/ownline/commerce-common.js';
import { creditPoints, lockPointAccount } from '../../src/points-wallet.js';

type ApiBody = { data?: unknown; error?: { code?: string; message?: string } };
type HttpResult = { status: number; headers: Headers; text: string; body: ApiBody };
type RequestInput = {
  host: string;
  cookie?: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
};
type AgentFixture = { userId: string; agentId: string; connectionId: string; email: string; cookie: string };
type ShopFixture = AgentFixture & {
  shopId: string;
  slug: string;
  host: string;
  nextHost: string;
  nextDomainId: string;
  domainId: string;
  numberId: string;
  number: string;
  catalogNumberId: string;
  catalogNumber: string;
};
type OwnlineTestServer = { base: string; cookies: Record<string, string>; close: () => Promise<void> };
type Scenario = {
  server: OwnlineTestServer;
  officialHost: string;
  officialNumberId: string;
  alpha: ShopFixture;
  beta: ShopFixture;
};

function apiData<T>(result: HttpResult): T {
  assert.ok(result.body.data !== undefined, `expected response data, received ${result.text}`);
  return result.body.data as T;
}

function assertStatus(result: HttpResult, expected: number) {
  assert.equal(result.status, expected, result.text);
}

function originForHost(environment: Environment, host: string) {
  const web = new URL(environment.values.WEB_ORIGIN);
  if (host === web.hostname) return web.origin;
  const port = environment.values.NODE_ENV !== 'production' && web.port ? `:${web.port}` : '';
  return `${web.protocol}//${host}${port}`;
}

async function send(server: Scenario['server'], environment: Environment, path: string, input: RequestInput): Promise<HttpResult> {
  const method = input.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', Host: input.host, ...input.headers };
  if (input.cookie) headers.Cookie = input.cookie;
  if (method !== 'GET' && method !== 'DELETE') headers.Origin = originForHost(environment, input.host);
  if (input.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await ownlineHostFetch(`${server.base}${path}`, {
    method,
    headers,
    ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
    redirect: 'manual',
  });
  const text = await response.text();
  let body: ApiBody = {};
  if (text) {
    try { body = JSON.parse(text) as ApiBody; } catch { /* Redirect responses may have no JSON body. */ }
  }
  return { status: response.status, headers: response.headers, text, body };
}

function responseCookie(result: HttpResult, cookieName: string) {
  const prefix = `${cookieName}=`;
  const cookies = result.headers.getSetCookie();
  for (let index = cookies.length - 1; index >= 0; index -= 1) {
    const pair = cookies[index]!.split(';', 1)[0]!;
    if (pair.startsWith(prefix) && /^[a-f0-9]{64}$/.test(pair.slice(prefix.length))) return pair;
  }
  throw new Error(`expected ${cookieName} session cookie`);
}

async function createAgent(db: Database, environment: Environment, label: string): Promise<Omit<AgentFixture, 'cookie'>> {
  const family = familyContext(environment);
  const userId = randomUUID(), agentId = randomUUID(), connectionId = randomUUID();
  const suffix = randomUUID();
  const email = `${family.site}-selfserve-${label}-${suffix}@example.invalid`;
  const subject = `itest-${family.site}-${suffix}`;
  const applicationId = family.applicationId;
  const issuer = family.issuer;
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind)
      VALUES($1,$2,'itest-no-login',$3,'USER','ACTIVE','PINCLODE')`, [userId, email, `${label} Self-serve Agent`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [userId]);
    await client.query('INSERT INTO agents(id,user_id,name,level) VALUES($1,$2,$3,1)', [agentId, userId, `${label} Self-serve Agent`]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES($1,$2,$3,$4,$5,$6)`, [family.site, applicationId, issuer, subject, userId, agentId]);
    await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,status,owner_kind,historical_only,
        agent_id,application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_token,refresh_token,access_expires_at,refresh_expires_at)
      VALUES($1,$2,$3,$4,'ACTIVE','AGENT',false,$5,$6,$7,$8,'ACTIVE',ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],
        'itest-access','itest-refresh',now()+interval '1 hour',now()+interval '7 days')`,
    [connectionId, environment.pcProvider, `itest-${family.site}-selfserve-${suffix}`, family.storefrontId, agentId, applicationId, issuer, subject]);
  });
  return { userId, agentId, connectionId, email };
}

async function addNumber(db: Database, environment: Environment, connectionId: string, area: string) {
  const family = familyContext(environment);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = randomUUID();
    const number = `+1${area}${randomInt(2, 10)}${randomInt(0, 1_000_000).toString().padStart(6, '0')}`;
    try {
      await db.transaction(async client => {
        await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities,capability)
          VALUES($1,'us',$2,$3,'ONLINE',now()+interval '90 days',ARRAY['NUMBER_LEASE'],'RECEIVE')`, [id, number, connectionId]);
        await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
          VALUES($1,$2,$3,NULL)`, [environment.pcProvider, `itest-${family.site}-selfserve:${id}`, id]);
      });
      return { id, number };
    } catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== '23505') throw error;
    }
  }
  throw new Error(`Could not allocate a unique ${family.fixtureName} self-serve fixture number`);
}

async function addDomain(db: Database, shopId: string, actorId: string, hostname: string, status: 'ACTIVE' | 'VERIFIED', primary: boolean) {
  const id = randomUUID();
  const tokenHash = createHash('sha256').update(randomUUID()).digest('hex');
  await db.query(`INSERT INTO ownline_shop_domains(id,shop_id,hostname,status,is_primary,verification_token_hash,created_by,verified_at,activated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,now(),CASE WHEN $4='ACTIVE' THEN now() END)`,
  [id, shopId, hostname, status, primary, tokenHash, actorId]);
  return id;
}

async function createScenario(db: Database, environment: Environment): Promise<Scenario> {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
  const alphaAgent = await createAgent(db, environment, `alpha-${suffix}`);
  const betaAgent = await createAgent(db, environment, `beta-${suffix}`);
  const server = await openOwnlineTestServer(db, environment, { alpha: alphaAgent.email, beta: betaAgent.email, admin: 'admin@ownline.local' });
  const officialHost = new URL(environment.values.WEB_ORIGIN).hostname;
  try {
    const alphaCookie = server.cookies['alpha'];
    assert.ok(alphaCookie);
    const betaCookie = server.cookies['beta'];
    assert.ok(betaCookie);
    const alpha: ShopFixture = {
      ...alphaAgent,
      cookie: alphaCookie,
      shopId: '', slug: `alpha-${suffix}`, host: `alpha-old-${suffix}.test`, nextHost: `alpha-new-${suffix}.test`,
      nextDomainId: '', domainId: '', numberId: '', number: '', catalogNumberId: '', catalogNumber: '',
    };
    const beta: ShopFixture = {
      ...betaAgent,
      cookie: betaCookie,
      shopId: '', slug: `beta-${suffix}`, host: `beta-${suffix}.test`, nextHost: '',
      nextDomainId: '', domainId: '', numberId: '', number: '', catalogNumberId: '', catalogNumber: '',
    };
    for (const [label, shop] of [['Alpha', alpha], ['Beta', beta]] as const) {
      const opened = await send(server, environment, '/ownline/agent/shop', {
        host: officialHost, cookie: shop.cookie, method: 'POST', body: {
          slug: shop.slug,
          profile: { name: `${label} Self-serve Shop`, intro: `${label} integration shop`, contact: '', footer: '', theme: 'amber', brandColor: '#286a50' },
        },
      });
      assertStatus(opened, 201);
      const { rows: [storedShop] } = await db.query<{ id: string }>(`SELECT id FROM shops
        WHERE site_id=$1 AND agent_id=$2 AND status='ACTIVE'`, [familyContext(environment).site, shop.agentId]);
      assert.ok(storedShop, `${label} agent API must create its shop`);
      shop.shopId = storedShop.id;

      const savedPlan = await send(server, environment, '/ownline/agent/plans/30', {
        host: officialHost, cookie: shop.cookie, method: 'PUT', body: { points: label === 'Alpha' ? 300 : 450, active: true },
      });
      assertStatus(savedPlan, 200);
      const number = await addNumber(db, environment, shop.connectionId, '213');
      shop.numberId = number.id;
      shop.number = number.number;
      const listing = await send(server, environment, '/ownline/agent/numbers/listing', {
        host: officialHost, cookie: shop.cookie, method: 'PATCH', body: { numberIds: [number.id], listed: true },
      });
      assertStatus(listing, 200);
      const catalogNumber = await addNumber(db, environment, shop.connectionId, '213');
      shop.catalogNumberId = catalogNumber.id;
      shop.catalogNumber = catalogNumber.number;
      const secondaryListing = await send(server, environment, '/ownline/agent/numbers/listing', {
        host: officialHost, cookie: shop.cookie, method: 'PATCH', body: { numberIds: [catalogNumber.id], listed: true },
      });
      assertStatus(secondaryListing, 200);
    }

    alpha.domainId = await addDomain(db, alpha.shopId, alpha.userId, alpha.host, 'ACTIVE', true);
    alpha.nextDomainId = await addDomain(db, alpha.shopId, alpha.userId, alpha.nextHost, 'VERIFIED', false);
    beta.domainId = await addDomain(db, beta.shopId, beta.userId, beta.host, 'ACTIVE', true);
    const officialCatalog = await send(server, environment, '/ownline/catalog/numbers?area=213&limit=100', { host: officialHost });
    assertStatus(officialCatalog, 200);
    const officialNumber = apiData<{ items: Array<{ id: string }> }>(officialCatalog).items[0];
    assert.ok(officialNumber, 'OwnLine seed must provide an available official listed number');
    return { server, officialHost, officialNumberId: officialNumber.id, alpha, beta };
  } catch (error) {
    await server.close();
    throw error;
  }
}

async function registerBuyer(server: Scenario['server'], environment: Environment, host: string, email: string, password: string, displayName: string) {
  const response = await send(server, environment, '/auth/register', {
    host, method: 'POST', body: { email, password, displayName },
  });
  assertStatus(response, 201);
  return { cookie: responseCookie(response, environment.cookieName), data: apiData<{ id: string; email: string }>(response) };
}

async function agentBuyerId(server: Scenario['server'], environment: Environment, host: string, agent: AgentFixture, email: string) {
  const response = await send(server, environment, `/ownline/agent/buyers?search=${encodeURIComponent(email)}`, {
    host, cookie: agent.cookie,
  });
  assertStatus(response, 200);
  const data = ownlineAgentBuyersSchema.parse(response.body.data);
  const buyer = data.items.find(item => item.email === email);
  assert.ok(buyer, `agent must see buyer ${email} in its shop`);
  return buyer;
}

async function grantPoints(server: Scenario['server'], environment: Environment, host: string, agent: AgentFixture, buyerId: string, delta: number) {
  const response = await send(server, environment, `/ownline/agent/buyers/${buyerId}/points`, {
    host, cookie: agent.cookie, method: 'POST', headers: { 'Idempotency-Key': `selfserve-${randomUUID()}` },
    body: { delta, reason: 'self-serve integration funding' },
  });
  assertStatus(response, 201);
  return apiData<{ balance: number; delta: number }>(response);
}

export async function runOwnlineSelfserveTests(db: Database, environment: Environment) {
  const scenario = await createScenario(db, environment);
  const { server, officialHost, officialNumberId, alpha, beta } = scenario;
  try {
    await test('OWS1 agent opens a shop, lists a priced number, and a buyer rents it over HTTP', async () => {
      const email = `buyer-${randomUUID()}@example.invalid`;
      const buyer = await registerBuyer(server, environment, alpha.host, email, 'Alpha-Selfserve-2026!', 'Alpha Buyer');
      const entry = await agentBuyerId(server, environment, officialHost, alpha, email);
      assert.equal(entry.canAdjustPoints, true);
      const grant = await grantPoints(server, environment, officialHost, alpha, entry.id, 500);
      assert.deepEqual(grant, { balance: 500, delta: 500 });

      const catalog = await send(server, environment, `/ownline/catalog/numbers?area=213&limit=100`, { host: alpha.host });
      assertStatus(catalog, 200);
      const page = apiData<{ items: Array<{ id: string; number: string; planDays: number[] }> }>(catalog);
      assert.ok(page.items.some(item => item.id === alpha.numberId && item.number === maskOwnlinePhone(alpha.number) && item.planDays.includes(30)));

      const offerResponse = await send(server, environment, `/ownline/catalog/numbers/${alpha.numberId}`, { host: alpha.host });
      assertStatus(offerResponse, 200);
      const offer = apiData<{ plans: Array<{ days: number; points: number; quoteVersion: number }> }>(offerResponse);
      const plan = offer.plans.find(item => item.days === 30);
      assert.ok(plan);
      assert.equal(plan.points, 300);

      const holdResponse = await send(server, environment, '/ownline/holds', {
        host: alpha.host, cookie: buyer.cookie, method: 'POST', body: { numberId: alpha.numberId },
      });
      assertStatus(holdResponse, 201);
      const hold = apiData<{ id: string }>(holdResponse);
      const orderResponse = await send(server, environment, '/ownline/orders', {
        host: alpha.host, cookie: buyer.cookie, method: 'POST', headers: { 'Idempotency-Key': `selfserve-rent-${randomUUID()}` },
        body: { holdId: hold.id, planDays: 30, quoteVersion: plan.quoteVersion },
      });
      assertStatus(orderResponse, 201);
      const order = apiData<{ id: string; number: string; leaseId: string | null; status: string; planDays: number; points: number }>(orderResponse);
      assert.equal(order.status, 'COMPLETED');
      assert.equal(order.number, alpha.number);
      assert.equal(order.planDays, 30);
      assert.equal(order.points, 300);
      assert.ok(order.leaseId);
      const { rows: [lease] } = await db.query<{ shop_id: string; plan_days: number; points_price: number }>(`SELECT lease.shop_id,snapshot.days AS plan_days,snapshot.points_price
        FROM ownline_leases lease JOIN ownline_lease_periods period ON period.lease_id=lease.id
        JOIN ownline_order_plans snapshot ON snapshot.order_id=period.order_id WHERE lease.id=$1`, [order.leaseId]);
      assert.deepEqual(lease, { shop_id: alpha.shopId, plan_days: 30, points_price: 300 });
      const { rows: [account] } = await db.query<{ available_points: number; shop_id: string }>(`SELECT points.available_points,buyer.shop_id
        FROM point_accounts points JOIN users buyer ON buyer.id=points.user_id WHERE buyer.id=$1`, [entry.id]);
      assert.deepEqual(account, { available_points: 200, shop_id: alpha.shopId });
    });

    await test('OWS2 official and agent domains expose only their own listed inventory', async () => {
      const official = await send(server, environment, '/ownline/catalog/numbers?area=213&limit=100', { host: officialHost });
      const alphaCatalog = await send(server, environment, '/ownline/catalog/numbers?area=213&limit=100', { host: alpha.host });
      const betaCatalog = await send(server, environment, '/ownline/catalog/numbers?area=213&limit=100', { host: beta.host });
      assertStatus(official, 200);
      assertStatus(alphaCatalog, 200);
      assertStatus(betaCatalog, 200);
      const officialIds = apiData<{ items: Array<{ id: string }> }>(official).items.map(item => item.id);
      const alphaIds = apiData<{ items: Array<{ id: string }> }>(alphaCatalog).items.map(item => item.id);
      const betaIds = apiData<{ items: Array<{ id: string }> }>(betaCatalog).items.map(item => item.id);
      assert.ok(officialIds.includes(officialNumberId));
      assert.ok(!officialIds.includes(alpha.numberId));
      assert.ok(!officialIds.includes(beta.numberId));
      assert.deepEqual(alphaIds, [alpha.catalogNumberId]);
      assert.deepEqual(betaIds.sort(), [beta.numberId, beta.catalogNumberId].sort());
    });

    await test('OWS3 an agent cannot manage another shop, number, or domain', async () => {
      const spoofedShop = await send(server, environment, '/ownline/agent/shop', {
        host: officialHost, cookie: alpha.cookie, method: 'PATCH', body: {
          shopId: beta.shopId, name: 'Injected target', intro: '', contact: '', footer: '', theme: 'amber', brandColor: null,
        },
      });
      assertStatus(spoofedShop, 400);
      assert.equal(spoofedShop.body.error?.code, 'VALIDATION_ERROR');

      const shopBefore = await send(server, environment, '/ownline/agent/shop', { host: officialHost, cookie: alpha.cookie });
      assertStatus(shopBefore, 200);
      const secondShop = await send(server, environment, '/ownline/agent/shop', {
        host: officialHost, cookie: alpha.cookie, method: 'POST', body: {
          slug: `second-${alpha.slug}`, profile: { name: 'Second shop', intro: '', contact: '', footer: '', theme: 'amber', brandColor: null },
        },
      });
      assertStatus(secondShop, 409);
      assert.equal(secondShop.body.error?.code, 'SHOP_ALREADY_OPEN');
      const shopAfter = await send(server, environment, '/ownline/agent/shop', { host: officialHost, cookie: alpha.cookie });
      assertStatus(shopAfter, 200);
      assert.deepEqual(shopAfter.body.data, shopBefore.body.data, 'An existing shop must retain its profile after a rejected second opening');

      const shopAdmin = await send(server, environment, `/ownline/admin/shops/${beta.shopId}/suspend`, {
        host: officialHost, cookie: alpha.cookie, method: 'POST', body: { reason: 'cross-shop authorization test' },
      });
      assertStatus(shopAdmin, 403);
      assert.equal(shopAdmin.body.error?.code, 'ADMIN_REQUIRED');

      const number = await send(server, environment, '/ownline/agent/numbers/listing', {
        host: officialHost, cookie: alpha.cookie, method: 'PATCH', body: { numberIds: [beta.numberId], listed: false },
      });
      assertStatus(number, 404);
      assert.equal(number.body.error?.code, 'NUMBER_NOT_FOUND');

      const domain = await send(server, environment, `/ownline/agent/domains/${beta.domainId}/activate`, {
        host: officialHost, cookie: alpha.cookie, method: 'POST',
      });
      assertStatus(domain, 404);
      assert.equal(domain.body.error?.code, 'DOMAIN_NOT_FOUND');

      const { rows: [stored] } = await db.query<{ listed: boolean; domain_status: string }>(`SELECT listing.listed,
        (SELECT status FROM ownline_shop_domains WHERE id=$2) AS domain_status
        FROM ownline_number_listings listing WHERE listing.number_id=$1`, [beta.numberId, beta.domainId]);
      assert.deepEqual(stored, { listed: true, domain_status: 'ACTIVE' });
    });

    await test('OWS4 a rotated shop domain redirects the old host with HTTP 301', async () => {
      const activated = await send(server, environment, `/ownline/agent/domains/${alpha.nextDomainId}/activate`, {
        host: officialHost, cookie: alpha.cookie, method: 'POST',
      });
      assertStatus(activated, 201);
      const result = await send(server, environment, '/ownline/site?from=old-domain', { host: alpha.host });
      assertStatus(result, 301);
      const location = result.headers.get('location');
      assert.ok(location);
      assert.equal(new URL(location).hostname, alpha.nextHost);
      assert.equal(new URL(location).origin, originForHost(environment, alpha.nextHost));
      assert.equal(new URL(location).pathname, '/api/ownline/site');
      assert.equal(new URL(location).search, '?from=old-domain');
      const newHostSite = await send(server, environment, '/ownline/site', { host: alpha.nextHost });
      assertStatus(newHostSite, 200);
      assert.equal((apiData<{ kind: string }>(newHostSite)).kind, 'SHOP');
      const { rows: [oldDomain] } = await db.query<{ status: string }>('SELECT status FROM ownline_shop_domains WHERE id=$1', [alpha.domainId]);
      assert.equal(oldDomain?.status, 'REDIRECTING');
    });

    await test('OWS5 an unknown host returns a neutral 404 without OwnLine branding', async () => {
      const unknownHost = `unknown-${randomUUID().replaceAll('-', '').slice(0, 10)}.test`;
      const result = await send(server, environment, '/ownline/catalog/summary', { host: unknownHost });
      assertStatus(result, 404);
      assert.match(result.headers.get('content-type') ?? '', /^text\/plain/);
      assert.doesNotMatch(result.text, /ownline/i);
    });

    await test('OWS7 official purchasers stay visible only to their lease shop and their platform points remain protected', async () => {
      const { rows: [original] } = await db.query<{ id: string }>("SELECT id FROM shops WHERE site_id='ownline' AND kind='OFFICIAL' AND status='ACTIVE'");
      assert.ok(original);
      const switchOfficial = async (shopId: string) => {
        const response = await send(server, environment, `/ownline/admin/shops/${shopId}/official`, {
          host: officialHost, cookie: server.cookies['admin'], method: 'POST', body: { reason: 'Buyer scope regression fixture' },
        });
        assertStatus(response, 201);
      };
      const email = `official-buyer-${randomUUID()}@example.invalid`;
      const buyer = await registerBuyer(server, environment, officialHost, email, 'Official-Buyer-2026!', 'Official purchaser');
      const unrelated = await registerBuyer(server, environment, officialHost, `unrelated-${randomUUID()}@example.invalid`, 'Unrelated-Buyer-2026!', 'Unrelated official buyer');
      await db.transaction(async client => {
        await creditPoints(client, await lockPointAccount(client, buyer.data.id), {
          points: 1000, type: 'SEED_CREDIT', businessId: `buyer-scope:${buyer.data.id}`, description: 'Buyer scope fixture funding',
        });
      });
      try {
        await switchOfficial(alpha.shopId);
        const offerResponse = await send(server, environment, `/ownline/catalog/numbers/${alpha.catalogNumberId}`, { host: officialHost });
        assertStatus(offerResponse, 200);
        const plan = apiData<{ plans: Array<{ days: number; points: number; quoteVersion: number }> }>(offerResponse).plans.find(item => item.days === 30);
        assert.ok(plan);
        const held = await send(server, environment, '/ownline/holds', {
          host: officialHost, cookie: buyer.cookie, method: 'POST', body: { numberId: alpha.catalogNumberId },
        });
        assertStatus(held, 201);
        const rented = await send(server, environment, '/ownline/orders', {
          host: officialHost, cookie: buyer.cookie, method: 'POST', headers: { 'Idempotency-Key': `official-buyer-${randomUUID()}` },
          body: { holdId: apiData<{ id: string }>(held).id, planDays: 30, quoteVersion: plan.quoteVersion },
        });
        assertStatus(rented, 201);
        assert.equal(apiData<{ status: string }>(rented).status, 'COMPLETED');
        const visible = await agentBuyerId(server, environment, officialHost, alpha, email);
        assert.equal(visible.id, buyer.data.id);
        assert.equal(visible.canAdjustPoints, false);
        assert.equal(visible.balance, 1000 - plan.points);
        // Another agent's console never sees this official purchaser.
        const other = await send(server, environment, `/ownline/agent/buyers?search=${encodeURIComponent(email)}`, { host: officialHost, cookie: beta.cookie });
        assertStatus(other, 200);
        assert.deepEqual(ownlineAgentBuyersSchema.parse(other.body.data).items, []);
        // Since 2026-11-18 the official shop's console lists every official-site user, read-only, even without a lease.
        const everyone = await send(server, environment, `/ownline/agent/buyers?search=${encodeURIComponent(unrelated.data.email)}`, { host: officialHost, cookie: alpha.cookie });
        assertStatus(everyone, 200);
        const listed = ownlineAgentBuyersSchema.parse(everyone.body.data).items;
        assert.deepEqual(listed.map(item => [item.id, item.canAdjustPoints]), [[unrelated.data.id, false]]);
        const denied = await send(server, environment, `/ownline/agent/buyers/${buyer.data.id}/points`, {
          host: officialHost, cookie: alpha.cookie, method: 'POST', headers: { 'Idempotency-Key': `denied-official-points-${randomUUID()}` },
          body: { delta: 100, reason: 'Official wallet must remain platform-managed' },
        });
        assertStatus(denied, 404);
        const { rows: [wallet] } = await db.query<{ available_points: number }>('SELECT available_points FROM point_accounts WHERE user_id=$1', [buyer.data.id]);
        assert.equal(wallet?.available_points, visible.balance);
      } finally {
        await switchOfficial(original.id);
      }
      const historical = await agentBuyerId(server, environment, officialHost, alpha, email);
      assert.equal(historical.canAdjustPoints, false, 'An official customer remains visible to the original lease shop after it becomes an agent shop');
    });
  } finally {
    await server.close();
  }
}

export async function runOwnlineSelfserveEmailIsolationTests(db: Database, environment: Environment) {
  const scenario = await createScenario(db, environment);
  const { server, officialHost, alpha, beta } = scenario;
  try {
    await test('OWS6 the same email has independent shop accounts, balances, and sessions', async () => {
      const email = `shared-${randomUUID()}@example.invalid`;
      const alphaPassword = `Alpha-${randomUUID()}-Secret1!`;
      const betaPassword = `Beta-${randomUUID()}-Secret2!`;
      const buyerA = await registerBuyer(server, environment, alpha.host, email, alphaPassword, 'Alpha Buyer');
      const buyerB = await registerBuyer(server, environment, beta.host, email, betaPassword, 'Beta Buyer');
      const { rows: users } = await db.query<{ id: string; shop_id: string }>(`SELECT id,shop_id FROM users
        WHERE email=$1 ORDER BY shop_id`, [email]);
      assert.equal(users.length, 2);
      const alphaUser = users.find(user => user.shop_id === alpha.shopId);
      const betaUser = users.find(user => user.shop_id === beta.shopId);
      assert.ok(alphaUser);
      assert.ok(betaUser);
      assert.notEqual(alphaUser.id, betaUser.id);
      const sameStoreA = await send(server, environment, '/auth/me', { host: alpha.host, cookie: buyerA.cookie });
      const sameStoreB = await send(server, environment, '/auth/me', { host: beta.host, cookie: buyerB.cookie });
      assertStatus(sameStoreA, 200);
      assertStatus(sameStoreB, 200);
      assert.equal(apiData<{ id: string }>(sameStoreA).id, buyerA.data.id);
      assert.equal(apiData<{ id: string }>(sameStoreB).id, buyerB.data.id);

      const wrongStoreCookie = await send(server, environment, '/auth/me', { host: beta.host, cookie: buyerA.cookie });
      assertStatus(wrongStoreCookie, 401);
      assert.equal(wrongStoreCookie.body.error?.code, 'UNAUTHENTICATED');
      const reverseWrongStoreCookie = await send(server, environment, '/auth/me', { host: alpha.host, cookie: buyerB.cookie });
      assertStatus(reverseWrongStoreCookie, 401);
      assert.equal(reverseWrongStoreCookie.body.error?.code, 'UNAUTHENTICATED');

      const wrongPasswordLogin = await send(server, environment, '/auth/login', {
        host: beta.host, method: 'POST', body: { email, password: alphaPassword },
      });
      assertStatus(wrongPasswordLogin, 401);
      assert.equal(wrongPasswordLogin.body.error?.code, 'INVALID_CREDENTIALS');
      const betaLogin = await send(server, environment, '/auth/login', {
        host: beta.host, method: 'POST', body: { email, password: betaPassword },
      });
      assertStatus(betaLogin, 201);
      assert.notEqual(responseCookie(betaLogin, environment.cookieName), buyerA.cookie);

      const alphaBuyer = await agentBuyerId(server, environment, officialHost, alpha, email);
      const betaBuyer = await agentBuyerId(server, environment, officialHost, beta, email);
      await grantPoints(server, environment, officialHost, alpha, alphaBuyer.id, 125);
      await grantPoints(server, environment, officialHost, beta, betaBuyer.id, 35);
      const crossStoreGrant = await send(server, environment, `/ownline/agent/buyers/${betaBuyer.id}/points`, {
        host: officialHost, cookie: alpha.cookie, method: 'POST', headers: { 'Idempotency-Key': `cross-store-${randomUUID()}` },
        body: { delta: 10, reason: 'cross-store grant must be rejected' },
      });
      assertStatus(crossStoreGrant, 404);
      const pointsA = await send(server, environment, '/ownline/points?limit=100', { host: alpha.host, cookie: buyerA.cookie });
      const pointsB = await send(server, environment, '/ownline/points?limit=100', { host: beta.host, cookie: buyerB.cookie });
      assertStatus(pointsA, 200);
      assertStatus(pointsB, 200);
      assert.equal(apiData<{ balance: number }>(pointsA).balance, 125);
      assert.equal(apiData<{ balance: number }>(pointsB).balance, 35);
      assert.notEqual(buyerA.cookie, buyerB.cookie);
    });
  } finally {
    await server.close();
  }
}
