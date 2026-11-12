import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { CreateOrderInput, OrderDetail, User } from '@linepool/contracts';
import { Database } from '../../src/database.js';
import { Environment, validateDeployment } from '../../src/environment.js';
import { ApiFailure } from '../../src/http.js';
import { LinePoolReceiving } from '../../src/linepool-receiving.js';
import { MockFulfillment } from '../../src/mock-fulfillment.js';
import { Ordering } from '../../src/ordering.js';
import { AgentAftersales } from '../../src/pc/agent-aftersales.js';
import { PcConnections } from '../../src/pc/connections.js';
import { LocalPlatformInventory, localProjectId } from '../../src/pc/local-inventory.js';
import { ShopDelivery } from '../../src/pc/shop-delivery.js';
import { PcWorker } from '../../src/pc/worker.js';
import { advanceMessageCheckpoint, parseMessageCheckpoint } from '../../src/pc/message-checkpoint.js';
import { releaseSnapshotTasks } from '../../src/pc/snapshot-tasks.js';
import { RuntimeModule } from '../../src/application.js';
import { AgentInventoryController } from '../../src/agent-inventory-controller.js';
import { AdminGuard, Administration } from '../../src/administration.js';
import { ShopProducts } from '../../src/pc/shop-products.js';
import { claimPollCandidate, claimRefreshCandidate, type WorkerScope } from '../../src/pc/worker-scope.js';
import { PcShopOrdering } from '../../src/pc/shop-ordering.js';
import { creditPoints, lockPointAccount, reserveOrderPoints } from '../../src/points-wallet.js';
import { MockReceivingProvider } from '../../src/providers/mock-receiving-provider.js';
import { Workspace } from '../../src/workspace.js';
import { reserveOrderNumber } from '../../src/order-numbers.js';
import { toUser, type UserRow } from '../../src/authentication.js';
import { AdminController } from '../../src/admin-controller.js';
import { CatalogSummaryController } from '../../src/controllers.js';
import { AdminPointsGrant } from '../../src/admin-points-grant.js';
import { digest } from '../../src/pc/model.js';
import { adminPointsGrantInputSchema } from '@linepool/contracts/admin';

const initialPoints = 1000;
const unitPoints = 37;
const mockConnectionId = '00000000-0000-4000-8000-000000000031';

type Fixtures = { adminId: string; agentId: string; agentUserId: string; connectionId: string; shopId: string; projectId: string };

async function seed(db: Database): Promise<Fixtures> {
  const fixtures = {
    adminId: randomUUID(), agentId: randomUUID(), agentUserId: randomUUID(), connectionId: randomUUID(), shopId: randomUUID(), projectId: '',
  };
  fixtures.projectId = localProjectId(fixtures.connectionId, 'Telegram');
  await db.transaction(async client => {
    await client.query("INSERT INTO regions(id,name,english,prefix,area) VALUES('us','United States','United States','+1','North America')");
    await client.query(`INSERT INTO offers(region_id,service,plan,name,duration_days,unit_points)
      VALUES('us','Telegram','week','Integration hosted week',7,$1)`, [unitPoints]);
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role)
      VALUES($1,'itest-admin@example.invalid','itest-no-login','Integration administrator','ADMIN')`, [fixtures.adminId]);
    const agentUserId = fixtures.agentUserId;
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,auth_kind)
      VALUES($1,$2,'itest-no-login','Integration agent','PINCLODE')`, [agentUserId, `${agentUserId}@pinclode.invalid`]);
    await client.query("INSERT INTO agents(id,user_id,name) VALUES($1,$2,'Integration shop agent')", [fixtures.agentId, agentUserId]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES('linepool','itest-linepool','itest-local','itest-agent',$1,$2)`, [agentUserId, fixtures.agentId]);
    await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,owner_kind,agent_id,
      application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_expires_at,last_synced_at)
      VALUES($1,'pingcode','itest-agent','linepool','AGENT',$2,'itest-linepool','itest-local','itest-agent','ACTIVE',
        ARRAY['SMS_CODE'],ARRAY['SMS_CODE'],now()+interval '1 day',now())`, [fixtures.connectionId, fixtures.agentId]);
    await client.query(`INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by)
      VALUES($1,'linepool','OFFICIAL',$2,$3,$4)`, [fixtures.shopId, fixtures.agentId, fixtures.connectionId, fixtures.adminId]);
    await client.query(`INSERT INTO shop_products(shop_id,region_id,platform_id,duration_days,name,unit_points)
      VALUES($1,'us','Telegram',7,'Integration shop week',$2)`, [fixtures.shopId, unitPoints]);
    await client.query(`INSERT INTO provider_projects(provider,external_project_id,platform_id,project_name,upstream_account_id)
      VALUES('pingcode',$1,'Telegram','Integration local Telegram',$2)`, [fixtures.projectId, fixtures.connectionId]);
    await client.query(`UPDATE upstream_accounts SET auth_status='ACTIVE',capabilities=ARRAY['SMS_CODE'],
      enabled_capabilities=ARRAY['SMS_CODE'],access_expires_at=now()+interval '1 day' WHERE id=$1`, [mockConnectionId]);
  });
  return fixtures;
}

async function secondAgent(db: Database, adminId: string) {
  const agentId = randomUUID(), userId = randomUUID(), connectionId = randomUUID(), shopId = randomUUID();
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,auth_kind)
      VALUES($1,$2,'itest-no-login','Integration second agent','PINCLODE')`, [userId, `itest-second-${userId}@example.invalid`]);
    await client.query("INSERT INTO agents(id,user_id,name) VALUES($1,$2,'Integration second agent')", [agentId, userId]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES('linepool','itest-linepool','itest-local',$1,$2,$3)`, [`itest-b-${agentId}`, userId, agentId]);
    await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,owner_kind,agent_id,
      application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_expires_at,last_synced_at)
      VALUES($1,'pingcode',$2,'linepool','AGENT',$3,'itest-linepool','itest-local',$2,'ACTIVE',
        ARRAY['SMS_CODE'],ARRAY['SMS_CODE'],now()+interval '1 day',now())`, [connectionId, `itest-b-${agentId}`, agentId]);
    await client.query(`INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by)
      VALUES($1,'linepool','AGENT',$2,$3,$4)`, [shopId, agentId, connectionId, adminId]);
  });
  return { agentId, userId, connectionId, shopId };
}


/** Builds an Environment that matches the seeded itest connection identity in a clean env, then restores process.env. */
async function withItestEnvironment<T>(run: (environment: Environment) => Promise<T> | T, mode: 'real' | 'mock' = 'real'): Promise<T> {
  const previous = process.env;
  const databaseUrl = previous.DATABASE_URL?.trim() || 'postgresql://itest@127.0.0.1:5433/itest';
  // Ambient shells can carry CRLF-polluted values, so this instance gets its own complete env (same shape as run.ts).
  process.env = {
    NODE_ENV: 'development', SITE_ID: 'linepool', PRODUCT: 'SMS_CODE', DATABASE_URL: databaseUrl,
    PC_MODE: mode, LOCAL_SANDBOX: 'false', PROCESS_ROLE: 'api',
    PC_BASE_URL: 'http://127.0.0.1:1', PC_CLIENT_SECRET: 'itest-secret',
    PC_APPLICATION_ID: 'itest-linepool', PC_ISSUER: 'itest-local',
    PC_AUTH_CALLBACK_URL: 'http://127.0.0.1:5178/api/pc/auth/callback', PC_NUMBER_REGION: 'us',
  };
  try { return await run(new Environment()); }
  finally { process.env = previous; }
}

async function withEnvironment<T>(site: 'linepool' | 'once', run: (environment: Environment) => Promise<T> | T,
  extra: Record<string, string> = {}): Promise<T> {
  const previous = process.env;
  const databaseUrl = previous.DATABASE_URL?.trim() || 'postgresql://itest@127.0.0.1:5433/itest';
  const product = site === 'once' ? 'NUMBER_LEASE' : 'SMS_CODE';
  process.env = {
    NODE_ENV: 'development', SITE_ID: site, PRODUCT: product, ENABLED_MODULES: product, DATABASE_URL: databaseUrl,
    PC_MODE: 'real', LOCAL_SANDBOX: 'false', PROCESS_ROLE: 'api',
    PC_BASE_URL: 'http://127.0.0.1:1', PC_CLIENT_SECRET: 'itest-client-secret',
    PC_APPLICATION_ID: 'itest-linepool', PC_ISSUER: 'itest-local',
    PC_AUTH_CALLBACK_URL: 'http://127.0.0.1:5178/api/pc/auth/callback', PC_NUMBER_REGION: 'us', ...extra,
  };
  try { return await run(new Environment()); }
  finally { process.env = previous; }
}

async function buyer(db: Database) {

  const userId = randomUUID();
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name)
      VALUES($1,$2,'itest-no-login','Integration buyer')`, [userId, `itest-${userId}@example.invalid`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [userId]);
    await creditPoints(client, await lockPointAccount(client, userId), {
      points: initialPoints, type: 'SEED_CREDIT', businessId: `itest-funding:${userId}`, description: 'Integration fixture funding',
    });
  });
  return userId;
}

function agentUser(userId: string, agentId: string): User {
  return { id: userId, email: `${userId}@example.invalid`, displayName: 'Integration agent', isDemo: false,
    pointsBalance: 0, createdAt: new Date().toISOString(), role: 'USER', authKind: 'PINCLODE', agentId };
}

async function stock(db: Database, fixtures: Fixtures, areaCode: string, provider: 'pingcode' | 'pingcode-mock' = 'pingcode') {
  const numberId = randomUUID();
  const phoneNumber = `+1${areaCode}5550101`;
  const projectId = provider === 'pingcode' ? fixtures.projectId : 'Telegram';
  const connectionId = provider === 'pingcode' ? fixtures.connectionId : mockConnectionId;
  const externalNumberId = `itest:${numberId}`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities)
      VALUES($1,'us',$2,$3,'ONLINE',now()+interval '90 days',ARRAY['SMS_CODE'])`, [numberId, phoneNumber, connectionId]);
    await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
      VALUES($1,$2,$3,$4)`, [provider, externalNumberId, numberId, provider === 'pingcode' ? null : projectId]);
    await client.query(`INSERT INTO number_platforms(number_id,platform_id,provider,external_project_id)
      VALUES($1,'Telegram',$2,$3)`, [numberId, provider, projectId]);
  });
  return { numberId, phoneNumber, externalNumberId };
}

function ordering(db: Database, environment: Environment) {
  return new Ordering(db, new Workspace(db, environment), new MockReceivingProvider(environment), environment,
    new LinePoolReceiving(db, environment), undefined, new PcShopOrdering(environment));
}

function request(areaCode: string, quantity = 1): CreateOrderInput {
  return { region: 'us', service: 'Telegram', plan: 'week', receivingMode: 'HOSTED', quantity, areaCode, idempotencyKey: randomUUID() };
}

async function wallet(db: Database, userId: string) {
  const { rows: [row] } = await db.query<{ available_points: number; frozen_points: number }>(
    'SELECT available_points,frozen_points FROM point_accounts WHERE user_id=$1', [userId]);
  assert.ok(row);
  return row;
}

async function orderState(db: Database, orderId: string) {
  const { rows: [row] } = await db.query<{ fulfillment_status: string; reservation_status: string; reservation_id: string }>(
    `SELECT o.fulfillment_status,r.status AS reservation_status,r.id AS reservation_id
      FROM orders o JOIN point_reservations r ON r.id=o.point_reservation_id WHERE o.id=$1`, [orderId]);
  assert.ok(row);
  return row;
}

async function ledger(db: Database, orderId: string) {
  return (await db.query<{ type: string; delta: number; frozen_delta: number; reference_id: string; reservation_id: string }>(
    'SELECT type,delta,frozen_delta,reference_id,reservation_id FROM point_ledger WHERE reference_id=$1 ORDER BY sequence', [orderId])).rows;
}

async function resetPollState(db: Database) {
  await db.query(`UPDATE upstream_accounts SET poll_claim_id=NULL,poll_claim_deadline=NULL,refresh_claim_id=NULL,refresh_claim_deadline=NULL,
    auth_status='ACTIVE',next_poll_at=NULL,access_expires_at=now()+interval '1 hour',refresh_expires_at=now()+interval '1 day'
    WHERE storefront_id='linepool' AND NOT historical_only`);
}

/** Makes one connection the only due candidate so scope assertions are deterministic. */
async function focusPolling(db: Database, connectionId: string) {
  await resetPollState(db);
  await db.query(`UPDATE upstream_accounts SET next_poll_at=now()+interval '1 hour'
    WHERE storefront_id='linepool' AND NOT historical_only AND id<>$1`, [connectionId]);
  await db.query('UPDATE upstream_accounts SET next_poll_at=NULL WHERE id=$1', [connectionId]);
}

export async function runIntegrationTests(db: Database, mock: Environment, shop: Environment) {
  const fixtures = await seed(db);
  const claimBase = { storefrontId: 'linepool', applicationId: 'itest-linepool', issuer: 'itest-local', provider: 'pingcode' as const };

  const n1: { ids: string[]; numbers: string[] } = { ids: [], numbers: [] };

  await test('N1 new orders use the Shanghai day and a daily sequence', async () => {
    const userId = await buyer(db);
    for (const area of ['301', '302', '303']) await stock(db, fixtures, area);
    const service = ordering(db, shop);
    const orders = [];
    for (const area of ['301', '302', '303']) orders.push(await service.create(userId, request(area)));
    const { rows: [day] } = await db.query<{ day: string }>("SELECT to_char((now() AT TIME ZONE 'Asia/Shanghai')::date,'YYMMDD') AS day");
    assert.ok(day);
    const expected = [`LP${day.day}0001`, `LP${day.day}0002`, `LP${day.day}0003`];
    assert.deepEqual(orders.map(order => order.orderNumber), expected);
    n1.ids = orders.map(order => order.id);
    n1.numbers = orders.map(order => order.orderNumber);
  });

  await test('N4 migration backfilled public numbers by created_at', async () => {
    const { rows } = await db.query<{ email: string; public_no: number }>(
      `SELECT email,public_no::int AS public_no FROM users WHERE email LIKE 'itest-legacy-%@example.invalid' ORDER BY public_no`);
    assert.deepEqual(rows, [
      { email: 'itest-legacy-first@example.invalid', public_no: 100001 },
      { email: 'itest-legacy-middle@example.invalid', public_no: 100002 },
      { email: 'itest-legacy-late@example.invalid', public_no: 100003 },
    ]);
    const { rows: [checks] } = await db.query<{ missing: number; duplicates: number }>(`SELECT
      count(*) FILTER (WHERE public_no IS NULL)::int AS missing,
      (SELECT count(*)::int FROM (SELECT public_no FROM users GROUP BY public_no HAVING count(*)>1) d) AS duplicates FROM users`);
    assert.deepEqual(checks, { missing: 0, duplicates: 0 });
  });

  await test('N5 a new user receives the next public number', async () => {
    const { rows: [before] } = await db.query<{ max: number }>('SELECT max(public_no)::int AS max FROM users');
    const { rows: [created] } = await db.query<{ public_no: number }>(
      `INSERT INTO users(email,password_hash,display_name) VALUES($1,'itest-no-login','Integration numbered user')
       RETURNING public_no::int AS public_no`, [`itest-numbered-${randomUUID()}@example.invalid`]);
    assert.ok(created && before);
    assert.equal(created.public_no, before.max + 1);
  });

  await test('N3 order numbers roll over at Shanghai midnight', async () => {
    const last = await db.transaction(client => reserveOrderNumber(client, 'linepool', '2026-12-31T15:59:00Z'));
    const next = await db.transaction(client => reserveOrderNumber(client, 'linepool', '2026-12-31T16:00:00Z'));
    const second = await db.transaction(client => reserveOrderNumber(client, 'linepool', '2026-12-31T16:00:00Z'));
    assert.equal(last, 'LP2612310001');
    assert.equal(next, 'LP2701010001');
    assert.equal(second, 'LP2701010002');
  });

  await test('N2 concurrent orders never reuse an order number', async () => {
    const users = await Promise.all(Array.from({ length: 10 }, () => buyer(db)));
    const areas = ['401', '402', '403', '404', '405', '406', '407', '408', '409'];
    for (const area of areas) await stock(db, fixtures, area);
    const service = ordering(db, shop);
    const results = await Promise.allSettled(users.map((userId, index) => service.create(userId, request(areas[index] ?? '410'))));
    const accepted = results.filter((result): result is PromiseFulfilledResult<OrderDetail> => result.status === 'fulfilled');
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    assert.equal(accepted.length, 9);
    assert.equal(rejected.length, 1);
    const numbers = accepted.map(result => result.value.orderNumber);
    assert.equal(new Set(numbers).size, numbers.length);
    assert.ok(numbers.every(number => /^LP\d{6}\d{4,}$/.test(number)));
    const failure = (rejected[0] as PromiseRejectedResult).reason;
    assert.ok(failure instanceof ApiFailure && failure.getStatus() === 409);
    const failedBuyer = users[results.findIndex(result => result.status === 'rejected')];
    const { rows: [failedOrders] } = await db.query<{ count: number }>('SELECT count(*)::int AS count FROM orders WHERE user_id=$1', [failedBuyer]);
    assert.equal(failedOrders!.count, 0);
  });

  await test('N6 order searches match new prefixes and legacy numbers', async () => {
    const aftersales = new AgentAftersales(db, shop);
    const aUser = agentUser(fixtures.agentUserId, fixtures.agentId);
    const prefix = n1.numbers[0]!.slice(0, 6);
    assert.equal(prefix.length, 6);
    const found = await aftersales.sales(aUser, { page: 1, pageSize: 50, q: prefix });
    assert.deepEqual(found.data.filter(row => n1.numbers.includes(row.orderNumber)).map(row => row.orderNumber).sort(), [...n1.numbers].sort());
    const lower = await aftersales.sales(aUser, { page: 1, pageSize: 50, q: prefix.toLowerCase() });
    assert.equal(lower.data.filter(row => n1.numbers.includes(row.orderNumber)).length, 3);
    // Accepted orders keep their commercial identity, so the legacy-format fixture is a new manual order.
    const legacyNumber = await stock(db, fixtures, '304');
    const legacyBuyer = await buyer(db);
    const legacyOrderId = randomUUID();
    const { rows: [legacyProduct] } = await db.query<{ id: string; plan: string | null; duration_days: number; unit_points: number }>(
      'SELECT id,plan,duration_days,unit_points FROM shop_products WHERE shop_id=$1', [fixtures.shopId]);
    assert.ok(legacyProduct);
    await db.transaction(async client => {
      await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
        duration_days,idempotency_key,fulfillment_status,completed_at,shop_id,shop_product_id)
        VALUES($1,'LP-LEGACYSEARCH0001',$2,'us','Telegram',$3,'Legacy search week',1,$4,$4,$5,$6,'COMPLETED',now(),$7,$8)`,
      [legacyOrderId, legacyBuyer, legacyProduct.plan, legacyProduct.unit_points, legacyProduct.duration_days, randomUUID(), fixtures.shopId, legacyProduct.id]);
      const reservation = await reserveOrderPoints(client, await lockPointAccount(client, legacyBuyer),
        { orderId: legacyOrderId, points: legacyProduct.unit_points, description: 'Legacy search fixture' });
      await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [legacyOrderId, reservation.id]);
      await client.query(`INSERT INTO number_allocations(number_id,platform_id,user_id,order_id,assigned_at,expires_at)
        VALUES($1,'Telegram',$2,$3,now(),now()+interval '7 days')`, [legacyNumber.numberId, legacyBuyer, legacyOrderId]);
    });
    const legacy = await aftersales.sales(aUser, { page: 1, pageSize: 50, q: 'LP-LEG' });
    assert.ok(legacy.data.some(row => row.orderNumber === 'LP-LEGACYSEARCH0001'));
  });

  await test('N7 agent responses omit public numbers and placeholder emails', async () => {
    const { rows: [row] } = await db.query<UserRow & { points_balance: number }>(
      'SELECT u.*,0::int AS points_balance FROM users u WHERE u.id=$1', [fixtures.agentUserId]);
    assert.ok(row);
    const user = toUser(row);
    assert.equal('publicNo' in user, false);
    assert.equal(user.email, '');
    assert.equal(JSON.stringify(user).includes('pinclode.invalid'), false);
    const sales = await new AgentAftersales(db, shop).sales(agentUser(fixtures.agentUserId, fixtures.agentId), { page: 1, pageSize: 50 });
    assert.ok(sales.data.length > 0);
    const serialized = JSON.stringify(sales);
    assert.equal(serialized.includes('publicNo'), false);
    assert.equal(serialized.includes('pinclode.invalid'), false);
    assert.ok(sales.data.every(sale => /^[a-f0-9]{8}$/.test(sale.buyer.ref)));
  });

  await test('Order deducts points and allocates exactly once', async () => {
    const userId = await buyer(db);
    const number = await stock(db, fixtures, '201');
    const input = request('201');
    const service = ordering(db, shop);
    const before = await wallet(db, userId);
    const [first, repeated] = await Promise.all([service.create(userId, input), service.create(userId, input)]);
    assert.equal(first.status, 'COMPLETED');
    assert.deepEqual(repeated, first);
    assert.equal(first.totalPoints, unitPoints);
    const after = await wallet(db, userId);
    assert.equal(before.available_points - after.available_points, first.totalPoints);
    assert.equal(after.frozen_points, 0);
    assert.equal(first.numbers.length, 1);
    assert.equal(first.numbers[0]!.id, number.numberId);
    const state = await orderState(db, first.id);
    assert.equal(state.reservation_status, 'CAPTURED');
    const entries = await ledger(db, first.id);
    assert.deepEqual(entries.map(row => [row.type, row.delta, row.frozen_delta]), [
      ['ORDER_RESERVE', -first.totalPoints, first.totalPoints], ['ORDER_CAPTURE', 0, -first.totalPoints],
    ]);
    assert.ok(entries.every(row => row.reference_id === first.id && row.reservation_id === state.reservation_id));
    const { rows: [counts] } = await db.query<{ allocations: number; unique_allocations: number; orders: number }>(
      `SELECT count(*)::int AS allocations,count(DISTINCT (number_id,platform_id))::int AS unique_allocations,
        (SELECT count(*)::int FROM orders WHERE user_id=$2 AND idempotency_key=$3) AS orders
        FROM number_allocations WHERE order_id=$1`, [first.id, userId, input.idempotencyKey]);
    assert.deepEqual(counts, { allocations: 1, unique_allocations: 1, orders: 1 });
  });

  await test('Allocation failure refunds the points reservation', async () => {
    const userId = await buyer(db);
    const number = await stock(db, fixtures, '203', 'pingcode-mock');
    const service = ordering(db, mock);
    const before = await wallet(db, userId);
    // Immediate stock shortage throws and rolls back the order, reservation and ledger atomically.
    await assert.rejects(service.create(userId, request('203', 2)), error => {
      if (!(error instanceof ApiFailure) || error.getStatus() !== 409) return false;
      const response = error.getResponse();
      if (typeof response !== 'object' || response === null || !('error' in response)) return false;
      const detail = response.error;
      return typeof detail === 'object' && detail !== null && 'code' in detail && detail.code === 'INSUFFICIENT_STOCK';
    });
    assert.deepEqual(await wallet(db, userId), before);
    const { rows: [rolledBack] } = await db.query<{ orders: number; reservations: number; ledger_entries: number }>(
      `SELECT (SELECT count(*)::int FROM orders WHERE user_id=$1) AS orders,
        (SELECT count(*)::int FROM point_reservations r JOIN point_accounts a ON a.id=r.account_id WHERE a.user_id=$1) AS reservations,
        (SELECT count(*)::int FROM point_ledger WHERE user_id=$1 AND type<>'SEED_CREDIT') AS ledger_entries`, [userId]);
    assert.deepEqual(rolledBack, { orders: 0, reservations: 0, ledger_entries: 0 });

    // Deferred Mock fulfillment exercises a persisted failure: the only reserved slot becomes unavailable
    // before allocation. Use the real database-backed provider and resolver, with no stubbed return values.
    const pending = await service.create(userId, request('203'), 'deferred-mock');
    assert.equal(pending.status, 'PROCESSING');
    assert.deepEqual(await wallet(db, userId), { available_points: initialPoints - pending.totalPoints, frozen_points: pending.totalPoints });
    await db.query('UPDATE number_platforms SET is_available=false WHERE number_id=$1 AND platform_id=$2', [number.numberId, 'Telegram']);
    const fulfillment = new MockFulfillment(db, undefined, new MockReceivingProvider(mock));
    const claim = await fulfillment.claim(pending.id);
    assert.ok(claim.token);
    const result = await fulfillment.resolve(pending.id, 'SUCCEEDED', 'Integration allocation attempt after inventory became unavailable', claim.token);
    assert.deepEqual(result, { changed: true, status: 'FAILED' });
    const state = await orderState(db, pending.id);
    assert.equal(state.fulfillment_status, 'FAILED');
    assert.equal(state.reservation_status, 'RELEASED');
    assert.deepEqual(await wallet(db, userId), before);
    const entries = await ledger(db, pending.id);
    assert.deepEqual(entries.map(row => [row.type, row.delta, row.frozen_delta]), [
      ['ORDER_RESERVE', -pending.totalPoints, pending.totalPoints], ['ORDER_RELEASE', pending.totalPoints, -pending.totalPoints],
    ]);
    assert.ok(entries.every(row => row.reservation_id === state.reservation_id));
    const { rows: [counts] } = await db.query<{ allocations: number; reserved_slots: number }>(
      `SELECT (SELECT count(*)::int FROM number_allocations WHERE order_id=$1) AS allocations,
        (SELECT count(*)::int FROM number_platforms WHERE reserved_order_id=$1) AS reserved_slots`, [pending.id]);
    assert.deepEqual(counts, { allocations: 0, reserved_slots: 0 });
  });

  await test('ShopDelivery delivers the same provider message only once', async () => {
    const userId = await buyer(db);
    const number = await stock(db, fixtures, '202');
    const purchased = await ordering(db, shop).create(userId, request('202'));
    assert.equal(purchased.status, 'COMPLETED');
    assert.equal(purchased.numbers.length, 1);
    const externalMessageId = `itest:${randomUUID()}`;
    // Read the database clock after purchase so the occurrence lies inside the committed allocation window.
    const { rows: [clock] } = await db.query<{ occurred_at: Date }>('SELECT clock_timestamp() AS occurred_at');
    assert.ok(clock);
    const input = {
      provider: 'pingcode', externalMessageId, connectionId: fixtures.connectionId, numberId: number.numberId,
      occurredAt: clock.occurred_at, sender: 'ITEST', body: 'Your integration code is 123456.',
    };
    await db.transaction(async client => {
      await client.query(`INSERT INTO lp_platform_code_rules(platform_id,enabled,rule,updated_by)
        VALUES('Telegram',true,$1::jsonb,$2)`, [JSON.stringify({
        senderAllowlist: ['ITEST'], bodyPrefix: 'Your integration code is ', bodySuffix: '.', codeLength: 6,
      }), fixtures.adminId]);
      await client.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
        external_number_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload)
        VALUES('pingcode',$1,$2,$3,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb)`, [externalMessageId,
        fixtures.connectionId, number.externalNumberId, fixtures.agentId, number.numberId, JSON.stringify({
          connectionId: fixtures.connectionId, upstreamAccountId: fixtures.connectionId,
          ownerAgentId: fixtures.agentId, phoneNumber: number.phoneNumber,
        })]);
    });
    const delivery = new ShopDelivery(shop);
    const first = await db.transaction(client => delivery.deliver(client, input));
    assert.ok(first);
    assert.equal(first.outcome, 'DELIVERED');
    assert.equal(first.platformId, 'Telegram');
    assert.equal(first.allocationId, purchased.numbers[0]!.allocationId);
    assert.equal(first.verificationCode, '123456');
    assert.ok(first.smsMessageId);
    const second = await db.transaction(client => delivery.deliver(client, input));
    // The cached result intentionally has no fresh matching basis; every persisted result field is the same.
    assert.deepEqual(second, { ...first, basis: null });
    const { rows: [counts] } = await db.query<{ deliveries: number; messages: number; linked_messages: number }>(
      `SELECT (SELECT count(*)::int FROM shop_message_deliveries WHERE provider=$1 AND external_message_id=$2) AS deliveries,
        (SELECT count(*)::int FROM sms_messages WHERE user_id=$3) AS messages,
        (SELECT count(*)::int FROM shop_message_deliveries d JOIN sms_messages m ON m.id=d.sms_message_id
          WHERE d.provider=$1 AND d.external_message_id=$2 AND m.id=$4 AND m.user_id=$3 AND m.allocation_id=$5) AS linked_messages`,
      [input.provider, externalMessageId, userId, first.smsMessageId, first.allocationId]);
    assert.deepEqual(counts, { deliveries: 1, messages: 1, linked_messages: 1 });
  });

  await test('Agent aftersales diagnoses delivered and unrecognized messages', async () => {
    const aftersales = new AgentAftersales(db, shop);
    const aUser = agentUser(fixtures.agentUserId, fixtures.agentId);
    const buyerId = await buyer(db);
    const number = await stock(db, fixtures, '208');
    const order = await ordering(db, shop).create(buyerId, request('208'));
    const allocationId = order.numbers[0]!.allocationId;
    assert.ok(allocationId);
    const deliveredId = `itest-delivered:${randomUUID()}`;
    const unmatchedId = `itest-unmatched:${randomUUID()}`;
    const occurredAt = new Date().toISOString();
    await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
      external_number_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at)
      VALUES('pingcode',$1,$2,$3,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb,now())`, [deliveredId,
      fixtures.connectionId, number.externalNumberId, fixtures.agentId, number.numberId, JSON.stringify({
        connectionId: fixtures.connectionId, ownerAgentId: fixtures.agentId, upstreamAccountId: fixtures.connectionId,
        externalNumberId: number.externalNumberId, phoneNumber: number.phoneNumber, sender: 'ITEST',
        content: 'Your integration code is 654321.', code: '654321', occurredAt,
      })]);
    await db.query(`INSERT INTO lp_platform_code_rules(platform_id,enabled,rule,updated_by)
      VALUES('Telegram',true,$1::jsonb,$2) ON CONFLICT(platform_id) DO UPDATE SET enabled=true,rule=EXCLUDED.rule,updated_by=EXCLUDED.updated_by`,
    [JSON.stringify({ senderAllowlist: ['ITEST'], bodyPrefix: 'Your integration code is ', bodySuffix: '.', codeLength: 6 }), fixtures.adminId]);
    const delivered = await db.transaction(client => new ShopDelivery(shop).deliver(client, {
      provider: 'pingcode', externalMessageId: deliveredId, connectionId: fixtures.connectionId, numberId: number.numberId,
      occurredAt, sender: 'ITEST', body: 'Your integration code is 654321.',
    }));
    assert.equal(delivered?.outcome, 'DELIVERED');
    await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
      external_number_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at)
      VALUES('pingcode',$1,$2,$3,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb,now())`, [unmatchedId,
      fixtures.connectionId, number.externalNumberId, fixtures.agentId, number.numberId, JSON.stringify({
        connectionId: fixtures.connectionId, ownerAgentId: fixtures.agentId, upstreamAccountId: fixtures.connectionId,
        externalNumberId: number.externalNumberId, phoneNumber: number.phoneNumber, sender: 'UNKNOWN',
        content: 'No matching platform keyword', occurredAt,
      })]);
    await db.query(`INSERT INTO shop_message_deliveries(provider,external_message_id,shop_id,connection_id,number_id,outcome,occurred_at)
      VALUES('pingcode',$1,$2,$3,$4,'UNMATCHED',$5)`, [unmatchedId, fixtures.shopId, fixtures.connectionId, number.numberId, occurredAt]);
    const detail = await aftersales.sale(aUser, allocationId);
    assert.ok(detail.diagnosis.includes('DELIVERED_OK'));
    assert.ok(detail.diagnosis.includes('MESSAGE_UNRECOGNIZED'));
  });

  await test('Agent deliveries filters UNRECOGNIZED as UNMATCHED plus AMBIGUOUS', async () => {
    const aftersales = new AgentAftersales(db, shop);
    const aUser = agentUser(fixtures.agentUserId, fixtures.agentId);
    const number = await stock(db, fixtures, '209');
    const occurredAt = new Date().toISOString();
    const rows = [
      { id: `itest-unmatched-filter:${randomUUID()}`, outcome: 'UNMATCHED', sender: 'UNKNOWN-A' },
      { id: `itest-ambiguous-filter:${randomUUID()}`, outcome: 'AMBIGUOUS', sender: 'UNKNOWN-B' },
    ];
    for (const row of rows) {
      await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
        external_number_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at)
        VALUES('pingcode',$1,$2,$3,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb,now())`, [row.id,
        fixtures.connectionId, number.externalNumberId, fixtures.agentId, number.numberId, JSON.stringify({
          connectionId: fixtures.connectionId, ownerAgentId: fixtures.agentId, upstreamAccountId: fixtures.connectionId,
          externalNumberId: number.externalNumberId, phoneNumber: number.phoneNumber, sender: row.sender,
          content: 'Message from an unidentified platform', occurredAt,
        })]);
      await db.query(`INSERT INTO shop_message_deliveries(provider,external_message_id,shop_id,connection_id,number_id,outcome,occurred_at)
        VALUES('pingcode',$1,$2,$3,$4,$5,$6)`, [row.id, fixtures.shopId, fixtures.connectionId, number.numberId, row.outcome, occurredAt]);
    }
    const from = new Date(Date.now() - 86400000).toISOString();
    const to = new Date(Date.now() + 60000).toISOString();
    const body = 'Message from an unidentified platform';
    const unrecognized = await aftersales.deliveries(aUser, { page: 1, pageSize: 10, outcome: 'UNRECOGNIZED', from, to });
    // Earlier tests persist their own unrecognized rows in the same shop and window.
    assert.deepEqual(unrecognized.data.filter(row => row.body === body).map(row => row.outcome).sort(), ['AMBIGUOUS', 'UNMATCHED']);
    const single = await aftersales.deliveries(aUser, { page: 1, pageSize: 10, outcome: 'AMBIGUOUS', from, to });
    assert.ok(single.data.length > 0);
    assert.ok(single.data.every(row => row.outcome === 'AMBIGUOUS'));
  });

  await test('Agent sales filters RECEIVING_EXCEPTION by number and service window', async () => {
    const aftersales = new AgentAftersales(db, shop);
    const aUser = agentUser(fixtures.agentUserId, fixtures.agentId);
    const buyerId = await buyer(db);
    const number = await stock(db, fixtures, '210');
    const order = await ordering(db, shop).create(buyerId, request('210'));
    const allocationId = order.numbers[0]!.allocationId;
    const receiptId = `itest-receiving-exception:${randomUUID()}`;
    const occurredAt = new Date().toISOString();
    await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
      external_number_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at)
      VALUES('pingcode',$1,$2,$3,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb,now())`, [receiptId,
      fixtures.connectionId, number.externalNumberId, fixtures.agentId, number.numberId, JSON.stringify({
        connectionId: fixtures.connectionId, ownerAgentId: fixtures.agentId, upstreamAccountId: fixtures.connectionId,
        externalNumberId: number.externalNumberId, phoneNumber: number.phoneNumber, sender: 'UNKNOWN',
        content: 'Message from an unidentified platform', occurredAt,
      })]);
    // UNMATCHED facts cannot reference an allocation, so the filter links them by number and window.
    await db.query(`INSERT INTO shop_message_deliveries(provider,external_message_id,shop_id,connection_id,number_id,outcome,occurred_at)
      VALUES('pingcode',$1,$2,$3,$4,'UNMATCHED',$5)`, [receiptId, fixtures.shopId, fixtures.connectionId, number.numberId, occurredAt]);
    const filtered = await aftersales.sales(aUser, { page: 1, pageSize: 50, risk: 'RECEIVING_EXCEPTION' });
    assert.ok(filtered.data.some(row => row.allocationId === allocationId));
    const resourceOnly = await aftersales.sales(aUser, { page: 1, pageSize: 50, risk: 'RESOURCE_UNAVAILABLE' });
    assert.equal(resourceOnly.data.some(row => row.allocationId === allocationId), false);
  });

  await test('Connection messages expose the shop delivery outcome', async () => {
    // The seeded connection uses the test application identity, so this instance gets a matching environment.
    const connections = await withItestEnvironment(environment => new PcConnections(db, environment));
    const aUser = agentUser(fixtures.agentUserId, fixtures.agentId);
    const number = await stock(db, fixtures, '211');
    const occurredAt = new Date().toISOString();
    const unrecognizedId = `itest-msg-unrecognized:${randomUUID()}`;
    const retryingId = `itest-msg-retrying:${randomUUID()}`;
    const plainId = `itest-msg-plain:${randomUUID()}`;
    for (const [id, sender] of [[unrecognizedId, 'BANK'], [retryingId, 'TELCO'], [plainId, 'OTHER']] as const) {
      await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
        external_number_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at)
        VALUES('pingcode',$1,$2,$3,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb,now())`, [id,
        fixtures.connectionId, number.externalNumberId, fixtures.agentId, number.numberId, JSON.stringify({
          connectionId: fixtures.connectionId, ownerAgentId: fixtures.agentId, upstreamAccountId: fixtures.connectionId,
          externalNumberId: number.externalNumberId, phoneNumber: number.phoneNumber, sender,
          content: 'Outcome fixture', occurredAt,
        })]);
    }
    await db.query(`INSERT INTO shop_message_deliveries(provider,external_message_id,shop_id,connection_id,number_id,outcome,occurred_at)
      VALUES('pingcode',$1,$2,$3,$4,'UNMATCHED',$5)`, [unrecognizedId, fixtures.shopId, fixtures.connectionId, number.numberId, occurredAt]);
    await db.query(`INSERT INTO shop_delivery_attempts(provider,external_message_id,connection_id,number_id,attempts,last_error,status,next_attempt_at)
      VALUES('pingcode',$1,$2,$3,1,'itest retry','RETRYING',now()+interval '30 seconds')`,
    [retryingId, fixtures.connectionId, number.numberId]);
    const list = await connections.messages(aUser, { numberId: number.numberId, page: 1, pageSize: 10 });
    const outcomes = new Map(list.data.map(message => [message.id, message.deliveryOutcome]));
    assert.equal(outcomes.get(unrecognizedId), 'UNMATCHED');
    assert.equal(outcomes.get(retryingId), 'RETRYING');
    assert.equal(outcomes.get(plainId), null);
    const session = await connections.session(aUser);
    const listed = session.numbers.find(item => item.id === number.numberId);
    assert.deepEqual(listed?.platforms.map(platform => platform.id), ['Telegram']);
  });

  await test('Agent overview reports a filled 30-day order series', async () => {
    const aftersales = new AgentAftersales(db, shop);
    const aUser = agentUser(fixtures.agentUserId, fixtures.agentId);
    const buyerId = await buyer(db);
    await stock(db, fixtures, '212');
    const order = await ordering(db, shop).create(buyerId, request('212'));
    assert.ok(order.numbers[0]?.allocationId);
    const overview = await aftersales.overview(aUser);
    // Purchased periods are immutable, so endingSoon is checked against the same rule instead of being faked.
    const { rows: [{ count: endingSoon }] } = await db.query<{ count: number }>(`SELECT count(*)::int count
      FROM number_allocations a JOIN orders o ON o.id=a.order_id WHERE o.shop_id=$1 AND o.fulfillment_status='COMPLETED'
        AND a.allocation_type='PLATFORM' AND a.receiving_mode='HOSTED' AND a.released_at IS NULL
        AND a.expires_at>now() AND a.expires_at<=now()+interval '3 days'`, [fixtures.shopId]);
    assert.equal(overview.endingSoon, endingSoon);
    assert.equal(overview.ordersByDay.length, 30);
    const dates = overview.ordersByDay.map(row => row.date);
    assert.deepEqual(dates, [...dates].sort());
    assert.match(dates.at(-1)!, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(overview.ordersByDay.at(-1)!.orders >= 1);
    assert.ok(overview.sales.orders7d >= overview.ordersByDay.at(-1)!.orders);
  });

  await test('Shop products report 30-day completed sales', async () => {
    const products = await withItestEnvironment(environment => new ShopProducts(db, environment));
    const aUser = agentUser(fixtures.agentUserId, fixtures.agentId);
    const buyerId = await buyer(db);
    const { rows: [product] } = await db.query<{ id: string; plan: string | null; duration_days: number; unit_points: number }>(
      `SELECT id,plan,duration_days,unit_points FROM shop_products WHERE shop_id=$1`, [fixtures.shopId]);
    assert.ok(product);
    const before = await products.own(aUser);
    const beforeSales = before.products.find(item => item.id === product.id)?.sales30d ?? 0;
    // The wallet binding is deferred to commit, so the reservation is created in the same transaction.
    await db.transaction(async client => {
      const orderId = randomUUID();
      await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
        duration_days,idempotency_key,fulfillment_status,completed_at,shop_id,shop_product_id)
        VALUES($1,$2,$3,'us','Telegram',$4,'Integration shop week',1,$5,$5,$6,$7,'COMPLETED',now(),$8,$9)`,
      [orderId, `LP-ITEST-${orderId}`, buyerId, product.plan, product.unit_points,
        product.duration_days, randomUUID(), fixtures.shopId, product.id]);
      const reservation = await reserveOrderPoints(client, await lockPointAccount(client, buyerId),
        { orderId, points: product.unit_points, description: 'Integration shop sale' });
      await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, reservation.id]);
    });
    const shop = await products.own(aUser);
    assert.equal(shop.products.find(item => item.id === product.id)?.sales30d, beforeSales + 1);
  });

  await test('Agent aftersales isolates shops and hides buyer identity', async () => {
    const aftersales = new AgentAftersales(db, shop);
    const aUser = agentUser(fixtures.agentUserId, fixtures.agentId);
    const localUser: User = { ...aUser, id: randomUUID(), authKind: 'LOCAL', agentId: null };
    const buyerId = await buyer(db);
    const number = await stock(db, fixtures, '206');
    const order = await ordering(db, shop).create(buyerId, request('206'));
    assert.equal(order.status, 'COMPLETED');
    const allocationId = order.numbers[0]!.allocationId;
    assert.ok(allocationId);

    const sales = await aftersales.sales(aUser, { page: 1, pageSize: 10 });
    assert.ok(sales.data.some(row => row.allocationId === allocationId));
    const detail = await aftersales.sale(aUser, allocationId);
    assert.match(detail.buyer.ref, /^[a-f0-9]{8}$/);
    assert.equal(JSON.stringify({ sales, detail }).includes(`itest-${buyerId}`), false);

    const second = await secondAgent(db, fixtures.adminId);
    // A separate number on B's connection proves the shop/connection boundary. The schema's
    // number identity guard rejects moving a referenced number to another connection, so this
    // fixture keeps the same-number transfer out of the SQL setup while the query still filters
    // every receipt by the agent's connection_id.
    const secondNumberId = randomUUID();
    const secondExternalNumberId = `itest-b:${secondNumberId}`;
    await db.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities)
      VALUES($1,'us',$2,$3,'ONLINE',now()+interval '90 days',ARRAY['SMS_CODE'])`,
    [secondNumberId, `+12065550199`, second.connectionId]);
    await db.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id)
      VALUES('pingcode',$1,$2)`, [secondExternalNumberId, secondNumberId]);
    const externalMessageId = `itest-b:${randomUUID()}`;
    await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
      external_number_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at)
      VALUES('pingcode',$1,$2,$3,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb,now())`, [externalMessageId,
      second.connectionId, secondExternalNumberId, second.agentId, secondNumberId, JSON.stringify({
        connectionId: second.connectionId, ownerAgentId: second.agentId, upstreamAccountId: second.connectionId,
        externalNumberId: secondExternalNumberId, phoneNumber: '+12065550199', sender: 'B-ONLY',
        content: 'B-only message', code: '999999', occurredAt: new Date().toISOString(),
      })]);
    const after = await aftersales.sale(aUser, allocationId);
    assert.equal(after.timeline.some(entry => entry.kind === 'MESSAGE' && entry.body === 'B-only message'), false);
    const secondSales = await aftersales.sales(agentUser(second.userId, second.agentId), { page: 1, pageSize: 10 });
    assert.equal(secondSales.data.length, 0);
    await assert.rejects(aftersales.sale(aUser, randomUUID()), error => error instanceof ApiFailure && error.getStatus() === 404);
    await assert.rejects(aftersales.overview(localUser), error => error instanceof ApiFailure && error.getStatus() === 403);
  });

  await test('Agent aftersales diagnoses pending, stale and resource risk', async () => {
    const aftersales = new AgentAftersales(db, shop);
    const aUser = agentUser(fixtures.agentUserId, fixtures.agentId);
    const buyerId = await buyer(db);
    const number = await stock(db, fixtures, '207');
    const order = await ordering(db, shop).create(buyerId, request('207'));
    const allocationId = order.numbers[0]!.allocationId;
    assert.ok(allocationId);
    const insertReceipt = async (externalMessageId: string, receivedAt: string, body: string) => {
      await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
        external_number_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at)
        VALUES('pingcode',$1,$2,$3,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb,$7)`, [externalMessageId,
        fixtures.connectionId, number.externalNumberId, fixtures.agentId, number.numberId, JSON.stringify({
          connectionId: fixtures.connectionId, ownerAgentId: fixtures.agentId, upstreamAccountId: fixtures.connectionId,
          externalNumberId: number.externalNumberId, phoneNumber: number.phoneNumber, sender: 'ITEST',
          content: body, code: '123456', occurredAt: receivedAt,
        }), receivedAt]);
    };
    const pendingId = `itest-pending:${randomUUID()}`;
    const oldId = `itest-old:${randomUUID()}`;
    await insertReceipt(pendingId, new Date().toISOString(), 'Pending body');
    await insertReceipt(oldId, new Date(Date.now() - 3600000).toISOString(), 'Old body');
    const detail = await aftersales.sale(aUser, allocationId);
    const messageOutcomes = detail.timeline.filter(entry => entry.kind === 'MESSAGE').map(entry => entry.outcome);
    assert.ok(messageOutcomes.includes('PENDING'));
    assert.ok(messageOutcomes.includes('NOT_PROCESSED'));
    assert.equal(detail.diagnosis.includes('NO_MESSAGE_RECEIVED'), false);
    assert.equal(detail.diagnosis.includes('CONNECTION_STALE'), false);

    await db.query("UPDATE upstream_accounts SET last_synced_at=now()-interval '20 minutes' WHERE id=$1", [fixtures.connectionId]);
    const stale = await aftersales.sale(aUser, allocationId);
    assert.ok(stale.diagnosis.includes('CONNECTION_STALE'));
    assert.equal(stale.diagnosis.includes('NO_MESSAGE_RECEIVED'), false);
    const staleOverview = await aftersales.overview(aUser);
    assert.ok(staleOverview.alerts.some(alert => alert.kind === 'CONNECTION_STALE'));
    await db.query('UPDATE upstream_accounts SET last_synced_at=now() WHERE id=$1', [fixtures.connectionId]);

    await db.query("UPDATE phone_numbers SET resource_expires_at=now()+interval '1 day' WHERE id=$1", [number.numberId]);
    const risk = await aftersales.sale(aUser, allocationId);
    assert.ok(risk.risks.includes('RESOURCE_EXPIRES_BEFORE_SERVICE'));
    assert.ok((await aftersales.overview(aUser)).alerts.some(alert => alert.kind === 'RESOURCE_EXPIRES_BEFORE_SERVICE'));
    await db.query('UPDATE phone_numbers SET resource_expires_at=NULL WHERE id=$1', [number.numberId]);
    assert.equal((await aftersales.sale(aUser, allocationId)).risks.includes('RESOURCE_EXPIRES_BEFORE_SERVICE'), false);

    await db.query("UPDATE shops SET status='SUSPENDED',suspended_at=now() WHERE id=$1", [fixtures.shopId]);
    const suspended = await aftersales.overview(aUser);
    assert.ok(suspended.alerts.some(alert => alert.kind === 'SHOP_SUSPENDED_WITH_ACTIVE_SERVICES'));
    assert.ok((await aftersales.sale(aUser, allocationId)).diagnosis.includes('SHOP_SUSPENDED_WITH_ACTIVE_SERVICES'));
  });

  await test('W1 agents scope selects an AGENT connection outside every list', async () => {
    await focusPolling(db, fixtures.connectionId);
    const claimed = await claimPollCandidate(db, { ...claimBase, claimId: randomUUID(),
      scope: { mode: 'agents', ids: [], exclude: [] } });
    assert.equal(claimed?.id, fixtures.connectionId);
  });

  await test('W2 agents scope never selects a SELF_SERVICE connection', async () => {
    // Migration 031 seeds the site's single SELF_SERVICE connection as pingcode-mock, so it is queried directly.
    await resetPollState(db);
    const claimed = await claimPollCandidate(db, { ...claimBase, provider: 'pingcode-mock', claimId: randomUUID(),
      scope: { mode: 'agents', ids: [], exclude: [] } });
    assert.equal(claimed, null);
  });

  await test('W3 agents scope never selects an excluded connection', async () => {
    const second = await secondAgent(db, fixtures.adminId);
    // Only the excluded connection is due, so a non-null claim would prove the exclusion failed.
    await focusPolling(db, second.connectionId);
    const claimed = await claimPollCandidate(db, { ...claimBase, claimId: randomUUID(),
      scope: { mode: 'agents', ids: [], exclude: [second.connectionId] } });
    assert.equal(claimed, null);
  });

  await test('W4 a paused connection is polled never and refreshed still', async () => {
    await resetPollState(db);
    await db.query(`UPDATE upstream_accounts SET polling_paused_at=now(),polling_paused_by=$2,polling_pause_reason='itest pause',
      access_expires_at=now()+interval '10 seconds',refresh_token='itest-refresh',refresh_expires_at=now()+interval '1 day'
      WHERE id=$1`, [fixtures.connectionId, fixtures.adminId]);
    const scope: WorkerScope = { mode: 'list', ids: [fixtures.connectionId], exclude: [] };
    assert.equal(await claimPollCandidate(db, { ...claimBase, claimId: randomUUID(), scope }), null);
    const refreshed = await claimRefreshCandidate(db, { ...claimBase, claimId: randomUUID(), earlySeconds: 7200, scope });
    assert.equal(refreshed?.id, fixtures.connectionId);
    await db.query(`UPDATE upstream_accounts SET polling_paused_at=NULL,polling_paused_by=NULL,polling_pause_reason=NULL,
      refresh_claim_id=NULL,refresh_claim_deadline=NULL,auth_status='ACTIVE' WHERE id=$1`, [fixtures.connectionId]);
    await resetPollState(db);
  });

  await test('W5 list scope with an empty allow-list selects nothing', async () => {
    await resetPollState(db);
    const scope: WorkerScope = { mode: 'list', ids: [], exclude: [] };
    assert.equal(await claimPollCandidate(db, { ...claimBase, claimId: randomUUID(), scope }), null);
    assert.equal(await claimRefreshCandidate(db, { ...claimBase, claimId: randomUUID(), earlySeconds: 7200, scope }), null);
  });

  await test('W6 pause endpoint rejects non-agent, duplicate pause, and audits both directions', async () => {
    await resetPollState(db);
    await withItestEnvironment(async environment => {
      const connections = new PcConnections(db, environment);
      await assert.rejects(() => connections.pause(fixtures.adminId, mockConnectionId, 'itest'),
        error => error instanceof ApiFailure && error.getStatus() === 400);
    }, 'mock');
    await withItestEnvironment(async environment => {
      const connections = new PcConnections(db, environment);
      await connections.pause(fixtures.adminId, fixtures.connectionId, 'itest reason');
      await assert.rejects(() => connections.pause(fixtures.adminId, fixtures.connectionId, 'again'),
        error => error instanceof ApiFailure && error.getStatus() === 409);
      await connections.resume(fixtures.adminId, fixtures.connectionId);
      const { rows } = await db.query<{ action: string; count: number }>(`SELECT action,count(*)::int count FROM admin_audit
        WHERE target_id=$1 AND action IN ('PC_POLLING_PAUSE','PC_POLLING_RESUME') GROUP BY action`, [fixtures.connectionId]);
      const counts = Object.fromEntries(rows.map(row => [row.action, row.count]));
      assert.equal(counts.PC_POLLING_PAUSE, 1);
      assert.equal(counts.PC_POLLING_RESUME, 1);
    });
  });

  await test('F1 production LinePool rejects unsafe deployment switches', async () => {
    const base = {
      NODE_ENV: 'production' as const, SITE_ID: 'linepool' as const, PROCESS_ROLE: 'worker' as const,
      PC_MODE: 'real' as const, LOCAL_SANDBOX: false, PC_WORKER_SCOPE: 'agents' as const,
      PC_WORKER_CONNECTION_IDS: [] as string[], SHOP_DELIVERY_SWEEP_SINCE: '2026-11-10T04:07:23.515Z',
    };
    const raw = { PC_WORKER_SCOPE: 'agents' };
    assert.deepEqual(validateDeployment(base, raw), []);
    assert.ok(validateDeployment({ ...base, PC_MODE: 'mock' }, raw).some(error => error.includes('PC_MODE')));
    assert.ok(validateDeployment({ ...base, LOCAL_SANDBOX: true }, raw).some(error => error.includes('LOCAL_SANDBOX')));
    assert.ok(validateDeployment(base, {}).some(error => error.includes('PC_WORKER_SCOPE')));
    assert.ok(validateDeployment({ ...base, PC_WORKER_SCOPE: 'list' }, raw)
      .some(error => error.includes('PC_WORKER_CONNECTION_IDS')));
    assert.ok(validateDeployment({ ...base, SHOP_DELIVERY_SWEEP_SINCE: undefined }, raw)
      .some(error => error.includes('SHOP_DELIVERY_SWEEP_SINCE')));
    assert.deepEqual(validateDeployment({ ...base, NODE_ENV: 'development' }, {}), []);
    assert.deepEqual(validateDeployment({ ...base, SITE_ID: 'once' }, {}), []);
  });

  await test('F2/F3/F4 message checkpoints recover from repeated cursor, missing time and corrupt data', async () => {
    const number = await stock(db, fixtures, '214');
    const claimId = randomUUID();
    const setCheckpoint = async (checkpoint: unknown) => {
      await db.query(`UPDATE upstream_accounts SET poll_claim_id=$2,poll_claim_deadline=now()+interval '1 hour',
        message_checkpoint=$3::jsonb,problem=NULL,auth_status='ACTIVE' WHERE id=$1`,
      [fixtures.connectionId, claimId, JSON.stringify(checkpoint)]);
      const { rows: [row] } = await db.query<{ id: string; message_checkpoint: unknown }>(
        'SELECT * FROM upstream_accounts WHERE id=$1', [fixtures.connectionId]);
      return row!;
    };
    const message = (id: string, createdAt: string | null) => ({
      externalMessageId: id, externalNumberId: number.externalNumberId, phoneNumber: number.phoneNumber,
      sender: 'ITEST', body: 'checkpoint fixture', receivedAt: new Date().toISOString(), upstreamCreatedAt: createdAt,
    });
    const inbox = { ingestTrusted: async () => ({ status: 'IMPORTED' }) };
    const run = async (http: { messages: () => Promise<unknown> }, checkpoint: unknown) => {
      const connection = await setCheckpoint(checkpoint);
      const worker = new PcWorker(db, shop, {} as never, inbox as never, http as never, {} as never);
      const result = await (worker as unknown as { pollRealMessages: (row: typeof connection) => Promise<string | null> })
        .pollRealMessages(connection);
      const { rows: [after] } = await db.query<{ message_checkpoint: { scan: unknown; completedThrough: string | null }; problem: string | null }>(
        'SELECT message_checkpoint,problem FROM upstream_accounts WHERE id=$1', [fixtures.connectionId]);
      return { result, after: after! };
    };

    const repeated = await run({ messages: async () => ({
      messages: [message(`itest-cursor:${randomUUID()}`, new Date().toISOString())],
      page: { hasMore: true, nextCursor: 'same-cursor' },
    }) }, { version: 1, completedThrough: '2026-01-01T00:00:00.000Z',
      scan: { createdAfter: null, cursor: 'same-cursor', headCreatedAt: null } });
    assert.equal(repeated.result, 'MESSAGE_CURSOR_RESET');
    assert.equal(repeated.after.problem, 'MESSAGE_CURSOR_RESET');
    assert.equal(repeated.after.message_checkpoint.scan, null);
    assert.equal(repeated.after.message_checkpoint.completedThrough, '2026-01-01T00:00:00.000Z');

    const missing = await run({ messages: async () => ({
      messages: [message(`itest-missing:${randomUUID()}`, null), message(`itest-valid:${randomUUID()}`, new Date().toISOString())],
      page: { hasMore: false, nextCursor: null },
    }) }, { version: 1, completedThrough: null, scan: null });
    assert.equal(missing.result, 'MESSAGE_CREATED_AT_MISSING');
    assert.equal(missing.after.problem, 'MESSAGE_CREATED_AT_MISSING');
    assert.equal(missing.after.message_checkpoint.scan, null);
    assert.ok(missing.after.message_checkpoint.completedThrough);

    const corrupt = await run({ messages: async () => { throw new Error('should not request messages for a corrupt checkpoint'); } },
      { version: 1, completedThrough: 'not-a-time', scan: { createdAfter: null, cursor: 'x', headCreatedAt: null } });
    assert.equal(corrupt.result, 'MESSAGE_CHECKPOINT_INVALID');
    assert.equal(corrupt.after.problem, 'MESSAGE_CHECKPOINT_INVALID');
    assert.equal(corrupt.after.message_checkpoint.scan, null);
    assert.equal(corrupt.after.message_checkpoint.completedThrough, null);

    // Pure helper boundaries, so a future refactor cannot silently change the persisted shape.
    const parsed = parseMessageCheckpoint({ version: 1, completedThrough: null, scan: null });
    assert.equal(parsed.corrupt, false);
    const advanced = advanceMessageCheckpoint(parsed.checkpoint, [], { hasMore: false, nextCursor: null }, new Set(), null);
    assert.equal(advanced.repeatedCursor, false);
    await resetPollState(db);
  });

  await test('F5 admin checkpoint reset preserves completedThrough and writes audit', async () => {
    await db.query(`UPDATE upstream_accounts SET message_checkpoint=$2::jsonb,problem='MESSAGE_CURSOR_RESET' WHERE id=$1`,
      [fixtures.connectionId, JSON.stringify({ version: 1, completedThrough: '2026-01-02T00:00:00.000Z',
        scan: { createdAfter: null, cursor: 'stuck', headCreatedAt: null } })]);
    const connections = new PcConnections(db, shop);
    const result = await connections.resetMessageCheckpoint(fixtures.adminId, fixtures.connectionId, 'itest reset');
    assert.deepEqual(result, { reset: true });
    const { rows: [row] } = await db.query<{ message_checkpoint: { scan: unknown; completedThrough: string | null }; problem: string | null }>(
      'SELECT message_checkpoint,problem FROM upstream_accounts WHERE id=$1', [fixtures.connectionId]);
    assert.equal(row?.message_checkpoint.scan, null);
    assert.equal(row?.message_checkpoint.completedThrough, '2026-01-02T00:00:00.000Z');
    assert.equal(row?.problem, null);
    const { rows: [audit] } = await db.query<{ count: number }>(`SELECT count(*)::int count FROM admin_audit
      WHERE action='PC_MESSAGE_CHECKPOINT_RESET' AND target_id=$1`, [fixtures.connectionId]);
    assert.equal(audit?.count, 1);
    await connections.resetMessageCheckpoint(fixtures.adminId, fixtures.connectionId, 'itest reset again');
    const guard = new AdminGuard();
    assert.throws(() => guard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: { role: 'USER' } }) }) } as never),
      error => error instanceof ApiFailure && error.getStatus() === 403);
  });

  await test('F6 pause revokes an in-flight poll claim without failing its sync task', async () => {
    await resetPollState(db);
    const claimId = randomUUID();
    await db.query(`UPDATE upstream_accounts SET poll_claim_id=$2,poll_claim_deadline=now()+interval '1 hour',
      poll_version=poll_version+1,access_expires_at=now()+interval '10 seconds',refresh_token='itest-refresh',
      refresh_expires_at=now()+interval '1 day',auth_status='ACTIVE' WHERE id=$1`, [fixtures.connectionId, claimId]);
    await db.query(`INSERT INTO provider_sync_tasks(provider,external_project_id,mode,status,started_at,pc_poll_claim_id,upstream_account_id)
      VALUES('pingcode',$1,'MANUAL','RUNNING',now(),$2,$3)`, [fixtures.projectId, claimId, fixtures.connectionId]);
    const { rows: [inflight] } = await db.query('SELECT * FROM upstream_accounts WHERE id=$1', [fixtures.connectionId]);
    const connections = new PcConnections(db, shop);
    await connections.pause(fixtures.adminId, fixtures.connectionId, 'itest in-flight pause');
    const { rows: [paused] } = await db.query<{ poll_claim_id: string | null; poll_version: string }>(
      'SELECT poll_claim_id,poll_version FROM upstream_accounts WHERE id=$1', [fixtures.connectionId]);
    assert.equal(paused?.poll_claim_id, null);
    const { rows: [running] } = await db.query<{ status: string; pc_poll_claim_id: string | null }>(
      "SELECT status,pc_poll_claim_id FROM provider_sync_tasks WHERE external_project_id=$1 AND status='RUNNING'", [fixtures.projectId]);
    assert.equal(running?.status, 'RUNNING');
    await db.transaction(client => releaseSnapshotTasks(client, inflight as never, 'PC_POLL_SUPERSEDED'));
    const { rows: [released] } = await db.query<{ status: string }>(
      "SELECT status FROM provider_sync_tasks WHERE external_project_id=$1", [fixtures.projectId]);
    assert.equal(released?.status, 'PENDING');
    const refreshed = await claimRefreshCandidate(db, { ...claimBase, claimId: randomUUID(), earlySeconds: 7200,
      scope: { mode: 'list', ids: [fixtures.connectionId], exclude: [] } });
    assert.equal(refreshed?.id, fixtures.connectionId);
    await db.query("UPDATE provider_sync_tasks SET status='SUCCEEDED' WHERE external_project_id=$1", [fixtures.projectId]);
    await db.query(`UPDATE upstream_accounts SET refresh_claim_id=NULL,refresh_claim_deadline=NULL,auth_status='ACTIVE' WHERE id=$1`,
      [fixtures.connectionId]);
    await connections.resume(fixtures.adminId, fixtures.connectionId);
  });

  await test('F7 old messages never reach a current buyer and repeats stay idempotent', async () => {
    const userId = await buyer(db);
    const number = await stock(db, fixtures, '213');
    // An earlier aftersales case suspends the seeded shop; open a new active official shop for this scenario.
    const officialShopId = randomUUID();
    await db.query(`INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by)
      VALUES($1,'linepool','OFFICIAL',$2,$3,$4)`, [officialShopId, fixtures.agentId, fixtures.connectionId, fixtures.adminId]);
    await db.query(`INSERT INTO shop_products(shop_id,region_id,platform_id,duration_days,name,unit_points)
      VALUES($1,'us','Telegram',7,'Integration shop week',$2)`, [officialShopId, unitPoints]);
    const purchased = await ordering(db, shop).create(userId, request('213'));
    assert.equal(purchased.status, 'COMPLETED');
    await db.query(`INSERT INTO lp_platform_code_rules(platform_id,enabled,rule,updated_by)
      VALUES('Telegram',true,$1::jsonb,$2) ON CONFLICT(platform_id) DO UPDATE SET enabled=true,rule=EXCLUDED.rule`,
    [JSON.stringify({ senderAllowlist: ['ITEST'], bodyPrefix: 'Your integration code is ', bodySuffix: '.', codeLength: 6 }), fixtures.adminId]);
    const oldId = `itest-old:${randomUUID()}`;
    const currentId = `itest-current:${randomUUID()}`;
    for (const id of [oldId, currentId]) {
      await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
        external_number_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload)
        VALUES('pingcode',$1,$2,$3,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb)`,
      [id, fixtures.connectionId, number.externalNumberId, fixtures.agentId, number.numberId, JSON.stringify({
        connectionId: fixtures.connectionId, upstreamAccountId: fixtures.connectionId,
        ownerAgentId: fixtures.agentId, phoneNumber: number.phoneNumber,
      })]);
    }
    const delivery = new ShopDelivery(shop);
    const old = await db.transaction(client => delivery.deliver(client, {
      provider: 'pingcode', externalMessageId: oldId, connectionId: fixtures.connectionId, numberId: number.numberId,
      occurredAt: new Date(Date.now() - 3600000), sender: 'ITEST', body: 'Your integration code is 111111.',
    }));
    assert.equal(old?.outcome, 'NO_BUYER');
    const { rows: [before] } = await db.query<{ count: number }>('SELECT count(*)::int count FROM sms_messages WHERE user_id=$1', [userId]);
    assert.equal(before?.count, 0);
    const { rows: [clock] } = await db.query<{ occurred_at: Date }>('SELECT clock_timestamp() AS occurred_at');
    assert.ok(clock);
    const input = { provider: 'pingcode', externalMessageId: currentId, connectionId: fixtures.connectionId,
      numberId: number.numberId, occurredAt: clock.occurred_at, sender: 'ITEST', body: 'Your integration code is 222222.' };
    const first = await db.transaction(client => delivery.deliver(client, input));
    const second = await db.transaction(client => delivery.deliver(client, input));
    assert.equal(first?.outcome, 'DELIVERED');
    assert.deepEqual(second, { ...first, basis: null });
    const { rows: [after] } = await db.query<{ count: number }>('SELECT count(*)::int count FROM sms_messages WHERE user_id=$1', [userId]);
    assert.equal(after?.count, 1);
  });

  await test('F8 /agent-inventory is only registered on LinePool', async () => {
    const linepoolControllers = await withEnvironment('linepool', environment =>
      Promise.resolve(RuntimeModule.forRoot(environment, db).controllers ?? []));
    assert.ok(linepoolControllers.includes(AgentInventoryController));
    const onceControllers = await withEnvironment('once', environment =>
      Promise.resolve(RuntimeModule.forRoot(environment, db).controllers ?? []));
    assert.equal(onceControllers.includes(AgentInventoryController), false);
  });

  /** One provider receipt on the fixture connection, so a 052 delivery fact or 053 attempt can reference it. */
  async function receipt(number: { numberId: string; externalNumberId: string; phoneNumber: string }, label: string) {
    const id = `itest-${label}:${randomUUID()}`;
    await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
      external_number_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload)
      VALUES('pingcode',$1,$2,$3,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb)`,
    [id, fixtures.connectionId, number.externalNumberId, fixtures.agentId, number.numberId, JSON.stringify({
      connectionId: fixtures.connectionId, upstreamAccountId: fixtures.connectionId,
      ownerAgentId: fixtures.agentId, phoneNumber: number.phoneNumber, sender: 'ITEST',
    })]);
    return id;
  }
  const administration = new Administration(db, new LocalPlatformInventory(db, shop));
  /** The summary's count row is untyped SQL output; read just the fields under test. */
  const counts = async (source: Administration) =>
    (await source.summary()) as unknown as { recentNoBuyer: number; stalledRetries: number; todayOrders: number };

  await test('G1 recentNoBuyer counts only NO_BUYER deliveries from the last 24 hours', async () => {
    const number = await stock(db, fixtures, '871');
    const before = (await counts(administration)).recentNoBuyer;
    for (const hoursAgo of [25, 1, 1]) {
      const id = await receipt(number, 'g1');
      await db.query(`INSERT INTO shop_message_deliveries(provider,external_message_id,shop_id,connection_id,number_id,outcome,platform_id,rule_version,occurred_at)
        VALUES('pingcode',$1,$2,$3,$4,'NO_BUYER','Telegram',1,now()-$5*interval '1 hour')`,
      [id, fixtures.shopId, fixtures.connectionId, number.numberId, hoursAgo]);
    }
    assert.equal((await counts(administration)).recentNoBuyer, before + 2);
  });

  await test('G2 stalledRetries counts RETRYING attempts overdue by more than 10 minutes', async () => {
    const number = await stock(db, fixtures, '872');
    const before = (await counts(administration)).stalledRetries;
    for (const due of ["now()-interval '30 minutes'", "now()+interval '30 minutes'"]) {
      const id = await receipt(number, 'g2');
      await db.query(`INSERT INTO shop_delivery_attempts(provider,external_message_id,connection_id,number_id,attempts,last_error,status,next_attempt_at)
        VALUES('pingcode',$1,$2,$3,1,'itest stalled','RETRYING',${due})`, [id, fixtures.connectionId, number.numberId]);
    }
    assert.equal((await counts(administration)).stalledRetries, before + 1);
  });

  await test('G3 "today" follows Asia/Shanghai even when the session timezone is UTC', async () => {
    const utc = new Database(shop);
    // Every pooled connection of this instance runs in UTC, the opposite of the sandbox default.
    utc.pool.on('connect', client => { void client.query("SET TIME ZONE 'UTC'"); });
    try {
      const { rows: [zone] } = await utc.query<{ timezone: string }>("SELECT current_setting('TimeZone') AS timezone");
      assert.equal(zone?.timezone, 'UTC');
      const summaries = new Administration(utc, new LocalPlatformInventory(utc, shop));
      const before = (await counts(summaries)).todayOrders;
      const userId = await buyer(db);
      // 00:30 today and 23:30 yesterday, Beijing time, passed as fixed SQL timestamps.
      for (const at of ["date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai')+interval '30 minutes'", "date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai')-interval '30 minutes'"]) {
        await db.transaction(async client => {
          const orderId = randomUUID();
          await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
            duration_days,idempotency_key,fulfillment_status,completed_at,created_at)
            VALUES($1,$2,$3,'us','Telegram','week','Integration hosted week',1,$4,$4,7,$5,'COMPLETED',now(),(${at}) AT TIME ZONE 'Asia/Shanghai')`,
          [orderId, `LP-ITEST-G3-${orderId}`, userId, unitPoints, randomUUID()]);
          const reservation = await reserveOrderPoints(client, await lockPointAccount(client, userId),
            { orderId, points: unitPoints, description: 'Day boundary fixture' });
          await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, reservation.id]);
        });
      }
      assert.equal((await counts(summaries)).todayOrders, before + 1);
    } finally {
      await utc.onModuleDestroy();
    }
  });

  await test('G4 shop deliveries name the agent whose shop received a NO_BUYER message', async () => {
    const page = await administration.shopDeliveries({ page: 1, pageSize: 20, outcome: 'NO_BUYER' });
    assert.ok(page.data.length > 0);
    const row = page.data.find(item => item.shopId === fixtures.shopId);
    assert.equal(row?.agentName, 'Integration agent');
    assert.ok(page.data.every(item => item.outcome === 'NO_BUYER'));
  });

  const codeOf = (failure: unknown) => ((failure as ApiFailure).getResponse() as { error?: { code?: string } }).error?.code;
  // K1–K4b: buyer waits on official shop numbers (real PC mode; SQL only, no provider client is constructed).
  const localUser = (id: string): User => ({ id, email: `${id}@example.invalid`, displayName: 'Integration buyer', isDemo: false,
    pointsBalance: 0, createdAt: new Date().toISOString(), role: 'USER', authKind: 'LOCAL', agentId: null });
  const session = async (userId: string) => {
    const token = `itest-session-${randomUUID()}-${randomUUID()}`;
    await db.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [digest(token), userId]);
    return token;
  };
  const officialService = async (areaCode: string) => {
    const userId = await buyer(db);
    await stock(db, fixtures, areaCode);
    const order = await ordering(db, shop).create(userId, request(areaCode));
    assert.equal(order.status, 'COMPLETED');
    const { rows: [allocation] } = await db.query<{ id: string }>('SELECT id FROM number_allocations WHERE order_id=$1', [order.id]);
    assert.ok(allocation);
    return { userId, allocationId: allocation.id };
  };
  const demands = async (where: string, values: unknown[]) => (await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM pc_wait_demands WHERE ${where}`, values)).rows[0]!.count;
  const deferPolling = () => db.query("UPDATE upstream_accounts SET next_poll_at=now()+interval '1 hour' WHERE id=$1", [fixtures.connectionId]);
  const pollDue = async () => (await db.query<{ due: boolean }>('SELECT next_poll_at<=now() AS due FROM upstream_accounts WHERE id=$1',
    [fixtures.connectionId])).rows[0]!.due;
  const waits = await withEnvironment('linepool', environment => new PcConnections(db, environment));
  const k: { userId: string; allocationId: string; token: string } = { userId: '', allocationId: '', token: '' };

  await test('K1 a buyer waits on an official shop number in real PC mode', async () => {
    const service = await officialService('891');
    const token = await session(service.userId);
    Object.assign(k, service, { token });
    await deferPolling();
    const result = await waits.waitInbox(localUser(service.userId), token, { allocationId: service.allocationId, waiting: true });
    assert.ok(result.waitingUntil && Date.parse(result.waitingUntil) > Date.now());
    assert.equal(await demands('connection_id=$1 AND session_hash=$2 AND allocation_id=$3', [fixtures.connectionId, digest(token), service.allocationId]), 1);
    assert.equal(await pollDue(), true);
  });

  await test('K2 repeated waits from one session renew the same demand', async () => {
    const before = await demands('connection_id=$1', [fixtures.connectionId]);
    const again = await waits.waitInbox(localUser(k.userId), k.token, { allocationId: k.allocationId, waiting: true });
    assert.ok(again.waitingUntil);
    assert.equal(await demands('connection_id=$1', [fixtures.connectionId]), before);
    assert.equal(await demands('session_hash=$1', [digest(k.token)]), 1);
  });

  await test('K3 cancelling removes only the current session and allocation', async () => {
    const otherToken = await session(k.userId);
    await waits.waitInbox(localUser(k.userId), otherToken, { allocationId: k.allocationId, waiting: true });
    const agentToken = await session(fixtures.agentUserId);
    await db.query(`INSERT INTO pc_wait_demands(connection_id,session_hash,number_id,waiting_until)
      VALUES($1,$2,NULL,now()+interval '2 minutes')`, [fixtures.connectionId, digest(agentToken)]);
    const cancelled = await waits.waitInbox(localUser(k.userId), k.token, { allocationId: k.allocationId, waiting: false });
    assert.equal(cancelled.waitingUntil, null);
    assert.equal(await demands('session_hash=$1', [digest(k.token)]), 0);
    assert.equal(await demands('session_hash=$1 AND allocation_id=$2', [digest(otherToken), k.allocationId]), 1);
    assert.equal(await demands('session_hash=$1 AND allocation_id IS NULL', [digest(agentToken)]), 1);
  });

  await test('K4 foreign, expired and released official services are rejected without writes', async () => {
    const stranger = await buyer(db);
    const strangerToken = await session(stranger);
    // Service periods are immutable, so the expired service is a completed official order seeded in the past.
    const expired = { userId: await buyer(db), allocationId: '' };
    const expiredNumber = await stock(db, fixtures, '892');
    // Earlier cases replace the seeded shop, so the fixture follows the currently ACTIVE official shop.
    const { rows: [product] } = await db.query<{ id: string; shop_id: string; plan: string | null; duration_days: number; unit_points: number }>(
      `SELECT p.id,p.shop_id,p.plan,p.duration_days,p.unit_points FROM shop_products p JOIN shops s ON s.id=p.shop_id
        WHERE s.site_id='linepool' AND s.kind='OFFICIAL' AND s.status='ACTIVE' AND s.connection_id=$1
          AND p.region_id='us' AND p.platform_id='Telegram' AND p.is_active AND NOT p.admin_hold ORDER BY p.created_at LIMIT 1`, [fixtures.connectionId]);
    assert.ok(product);
    await db.transaction(async client => {
      const orderId = randomUUID();
      await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
        duration_days,idempotency_key,fulfillment_status,completed_at,shop_id,shop_product_id)
        VALUES($1,$2,$3,'us','Telegram',$4,'Expired official week',1,$5,$5,$6,$7,'COMPLETED',now(),$8,$9)`,
      [orderId, `LP-ITEST-K4-${orderId}`, expired.userId, product.plan, product.unit_points, product.duration_days, randomUUID(), product.shop_id, product.id]);
      const reservation = await reserveOrderPoints(client, await lockPointAccount(client, expired.userId),
        { orderId, points: product.unit_points, description: 'Expired service fixture' });
      await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, reservation.id]);
      const { rows: [allocation] } = await client.query<{ id: string }>(`INSERT INTO number_allocations(number_id,platform_id,user_id,order_id,assigned_at,expires_at)
        VALUES($1,'Telegram',$2,$3,now()-interval '8 days',now()-interval '1 day') RETURNING id`, [expiredNumber.numberId, expired.userId, orderId]);
      expired.allocationId = allocation!.id;
    });
    const released = await officialService('893');
    await db.query('UPDATE number_allocations SET released_at=now() WHERE id=$1', [released.allocationId]);
    const cases: Array<[string, string, string]> = [
      [stranger, strangerToken, k.allocationId],
      [expired.userId, await session(expired.userId), expired.allocationId],
      [released.userId, await session(released.userId), released.allocationId],
    ];
    for (const [userId, token, allocationId] of cases) {
      await deferPolling();
      await assert.rejects(waits.waitInbox(localUser(userId), token, { allocationId, waiting: true }),
        (failure: unknown) => failure instanceof ApiFailure && failure.getStatus() === 404);
      assert.equal(await demands('session_hash=$1', [digest(token)]), 0);
      assert.equal(await pollDue(), false);
    }
  });

  await test('K4b non-official services keep the real-PC 409', async () => {
    const userId = await buyer(db);
    const number = await stock(db, fixtures, '894', 'pingcode-mock');
    const { rows: [allocation] } = await db.query<{ id: string }>(`INSERT INTO number_allocations(number_id,platform_id,user_id,assigned_at,expires_at)
      VALUES($1,'Telegram',$2,now(),now()+interval '7 days') RETURNING id`, [number.numberId, userId]);
    const token = await session(userId);
    await assert.rejects(waits.waitInbox(localUser(userId), token, { allocationId: allocation!.id, waiting: true }),
      (failure: unknown) => failure instanceof ApiFailure && failure.getStatus() === 409
        && codeOf(failure) === 'PC_PLATFORM_PROJECT_UNCONFIRMED');
    assert.equal(await demands('session_hash=$1', [digest(token)]), 0);
  });

  // K5–K8: LinePool beta-only manual point grants.
  const grants = await withEnvironment('linepool', environment => new AdminPointsGrant(db, environment), { ADMIN_POINTS_GRANT_ENABLED: 'true' });
  const grantInput = (points = 50, reason = 'Beta tester top-up') => ({ points, reason, idempotencyKey: `itest-grant-${randomUUID()}` });
  const status = (expected: number) => (failure: unknown) => failure instanceof ApiFailure && failure.getStatus() === expected;

  await test('K5 a grant credits COMPENSATION points with a neutral buyer description and an audit', async () => {
    const userId = await buyer(db);
    const before = await wallet(db, userId);
    const input = grantInput(50, 'Beta tester top-up');
    const result = await grants.grant(fixtures.adminId, userId, input);
    const after = await wallet(db, userId);
    assert.equal(after.available_points - before.available_points, 50);
    assert.deepEqual(result, { userId, points: 50, availablePoints: after.available_points, frozenPoints: after.frozen_points });
    const { rows: [entry] } = await db.query<{ type: string; delta: number; description: string }>(`SELECT l.type,l.delta,l.description
      FROM point_ledger l JOIN point_accounts a ON a.id=l.account_id WHERE a.user_id=$1 ORDER BY l.sequence DESC LIMIT 1`, [userId]);
    assert.deepEqual(entry, { type: 'COMPENSATION', delta: 50, description: '平台发放积分' });
    const { rows: audits } = await db.query<{ reason: string; after_data: { points: number; reason: string } }>(
      "SELECT reason,after_data FROM admin_audit WHERE action='USER_POINTS_GRANT' AND target_id=$1", [userId]);
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.reason, 'Beta tester top-up');
    assert.equal(audits[0]!.after_data.points, 50);
  });

  await test('K6 one idempotency key grants once; different parameters conflict', async () => {
    const userId = await buyer(db);
    const before = await wallet(db, userId);
    const input = grantInput(30);
    const first = await grants.grant(fixtures.adminId, userId, input);
    const repeated = await grants.grant(fixtures.adminId, userId, input);
    assert.deepEqual(repeated, first);
    assert.equal((await wallet(db, userId)).available_points - before.available_points, 30);
    await assert.rejects(grants.grant(fixtures.adminId, userId, { ...input, points: 31 }),
      (failure: unknown) => status(409)(failure) && codeOf(failure) === 'IDEMPOTENCY_CONFLICT');
  });

  await test('K7 grants reject a closed switch, non-admins, invalid input and disabled users', async () => {
    const userId = await buyer(db);
    const closed = await withEnvironment('linepool', environment => new AdminPointsGrant(db, environment));
    assert.equal(closed.enabled, false);
    await assert.rejects(closed.grant(fixtures.adminId, userId, grantInput()), status(403));
    await assert.rejects(grants.grant(userId, userId, grantInput()), status(403));
    for (const points of [0, -5, 1.5, 10001]) await assert.rejects(grants.grant(fixtures.adminId, userId, grantInput(points)), status(400));
    for (const reason of ['', ' ', 'x', 'y'.repeat(201)]) await assert.rejects(grants.grant(fixtures.adminId, userId, grantInput(10, reason)), status(400));
    assert.equal(adminPointsGrantInputSchema.safeParse(grantInput(0)).success, false);
    assert.equal(adminPointsGrantInputSchema.safeParse(grantInput(10, 'x')).success, false);
    await assert.rejects(grants.grant(fixtures.adminId, randomUUID(), grantInput()), status(404));
    await db.query("UPDATE users SET account_status='DISABLED' WHERE id=$1", [userId]);
    await assert.rejects(grants.grant(fixtures.adminId, userId, grantInput()),
      (failure: unknown) => status(403)(failure) && codeOf(failure) === 'ACCOUNT_RESTRICTED');
    const { rows: [audit] } = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM admin_audit WHERE action='USER_POINTS_GRANT' AND target_id=$1", [userId]);
    assert.equal(audit!.count, 0);
  });

  await test('K8 the grant endpoint does not exist on ONCE', async () => {
    const onceControllers = await withEnvironment('once', environment =>
      Promise.resolve(RuntimeModule.forRoot(environment, db).controllers ?? []));
    assert.equal(onceControllers.includes(AdminController), false);
    const onceGrants = await withEnvironment('once', environment => new AdminPointsGrant(db, environment), { ADMIN_POINTS_GRANT_ENABLED: 'true' });
    assert.equal(onceGrants.enabled, false);
    await assert.rejects(onceGrants.grant(fixtures.adminId, randomUUID(), grantInput()), status(404));
  });

  await test('K9 the public catalog summary lists only stocked offers and never stock counts', async () => {
    await stock(db, fixtures, '895');
    const summary = await new Workspace(db, shop).catalogSummary();
    assert.ok(summary.platforms.includes('Telegram'));
    assert.ok(summary.durationsDays.includes(7));
    assert.ok(summary.minUnitPoints !== null && summary.minUnitPoints > 0);
    assert.deepEqual(summary.regions.map(region => region.id), ['us']);
    assert.equal(summary.oneTime, false);
    assert.equal(JSON.stringify(summary).includes('vailableCount'), false);
    const linepoolControllers = await withEnvironment('linepool', environment =>
      Promise.resolve(RuntimeModule.forRoot(environment, db).controllers ?? []));
    assert.ok(linepoolControllers.includes(CatalogSummaryController));
  });
}
