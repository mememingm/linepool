import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Database } from '../../src/database.js';
import { Environment } from '../../src/environment.js';
import { ApiFailure } from '../../src/http.js';
import { MockOwnlinePcProvider } from '../../src/ownline/pc-mock.js';
import { OwnlineStock } from '../../src/ownline/stock.js';
import { OwnlineAgentInventory } from '../../src/ownline/agent-inventory.js';
import { familyContext } from './family-context.js';

type AgentFixture = {
  userId: string;
  agentId: string;
  connectionId: string;
  externalAccountId: string;
  numberId: string;
  externalNumberId: string;
  phoneNumber: string;
  user: { id: string; authKind: 'PINCLODE'; agentId: string };
};

/** Derived Environment for one scenario key; the parsed deployment values and sandbox boundary stay intact. */
function configured(base: Environment, overrides: Record<string, unknown>): Environment {
  const copy = Object.create(base) as Environment;
  Object.defineProperty(copy, 'values', { value: { ...base.values, ...overrides }, enumerable: true });
  return copy;
}

async function assertApiFailure(work: () => Promise<unknown>, code: string) {
  await assert.rejects(work, (error: unknown) => {
    assert.ok(error instanceof ApiFailure);
    const response = error.getResponse() as { error: { code: string } };
    assert.equal(response.error.code, code);
    return true;
  });
}

function digits(bytes: number) {
  return randomUUID().replace(/\D/g, '').padEnd(bytes, '0').slice(0, bytes);
}

const areaCodes = ['213', '415', '646', '305', '512'];

/** One isolated trusted OwnLine agent with a mock connection, two upstream resources and one bound number. */
async function agentFixture(db: Database, environment: Environment): Promise<AgentFixture> {
  const family = familyContext(environment);
  const userId = randomUUID();
  const agentId = randomUUID();
  const connectionId = randomUUID();
  const suffix = randomUUID().replace(/-/g, '');
  const externalAccountId = `itest-o7-${suffix}`;
  const areaCode = areaCodes[parseInt(suffix.slice(0, 2), 16) % areaCodes.length]!;
  const phoneNumber = `+1${areaCode}${'2' + digits(6)}`;
  const numberId = randomUUID();
  const externalNumberId = `itest-o7-number:${suffix}`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,auth_kind,role)
      VALUES($1,$2,'!PINCLODE:no-local-password',$3,'PINCLODE','USER')`, [userId, `${userId}@pinclode.invalid`, `O7 agent ${suffix.slice(0, 6)}`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [userId]);
    await client.query('INSERT INTO agents(id,user_id,name) VALUES($1,$2,$3)',
      [agentId, userId, `O7 agent ${suffix.slice(0, 6)}`]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES($6,$1,$2,$3,$4,$5)`, [family.applicationId, family.issuer,
      `itest-o7-subject:${suffix}`, userId, agentId, family.site]);
    await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,owner_kind,agent_id,
        application_id,issuer,subject,auth_status,capabilities,enabled_capabilities)
      VALUES($1,'pingcode-mock',$2,$7,'AGENT',$3,$4,$5,$6,'ACTIVE',ARRAY['NUMBER_LEASE']::text[],
        ARRAY['NUMBER_LEASE']::text[])`, [connectionId, externalAccountId, agentId, family.applicationId,
      family.issuer, `itest-o7-subject:${suffix}`, family.site]);
    await client.query(`INSERT INTO pc_mock_resources(site_id,application_id,issuer,external_account_id,external_number_id,
        phone_number,region_id,capabilities,resource_expires_at)
      VALUES($8,$1,$2,$3,$4,$5,'us',ARRAY['NUMBER_LEASE']::text[],now()+interval '90 days'),
        ($8,$1,$2,$3,$6,$7,'us',ARRAY['NUMBER_LEASE']::text[],now()+interval '90 days')`,
    [family.applicationId, family.issuer, externalAccountId, externalNumberId, phoneNumber,
      `${externalNumberId}:2`, `+1${areaCode}${'3' + digits(6)}`, family.site]);
    await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,
        resource_expires_at,pc_capabilities,capability)
      VALUES($1,'us',$2,$3,'ONLINE',now()+interval '90 days',ARRAY['NUMBER_LEASE']::text[],'RECEIVE')`,
    [numberId, phoneNumber, connectionId]);
    await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
      VALUES('pingcode-mock',$1,$2,NULL)`, [externalNumberId, numberId]);
  });
  return { userId, agentId, connectionId, externalAccountId, numberId, externalNumberId, phoneNumber,
    user: { id: userId, authKind: 'PINCLODE', agentId } };
}

async function resourceCount(db: Database, connectionId: string) {
  const { rows: [row] } = await db.query<{ resources: number; numbers: number }>(`SELECT
      (SELECT count(*)::int FROM pc_mock_resources r JOIN upstream_accounts a ON a.external_account_id=r.external_account_id
        AND a.storefront_id=r.site_id AND a.application_id=r.application_id AND a.issuer=r.issuer
        WHERE a.id=$1) AS resources,
      (SELECT count(*)::int FROM phone_numbers WHERE upstream_account_id=$1) AS numbers`, [connectionId]);
  assert.ok(row);
  return row;
}

async function expireMockOperations(db: Database) {
  await db.query("UPDATE ownline_mock_operations SET ready_at=now()-interval '1 second' WHERE ready_at>now()");
}

async function openStock(db: Database, environment: Environment) {
  const provider = new MockOwnlinePcProvider(db, environment);
  return { provider, stock: new OwnlineStock(db, environment, provider, new OwnlineAgentInventory(db, environment)) };
}

export async function runOwnlineStockTests(db: Database, environment: Environment): Promise<void> {
  await test('OW7 stock purchase stays in the provider fixture until the snapshot imports it', async () => {
    const agent = await agentFixture(db, environment);
    const { stock } = await openStock(db, environment);
    const before = await resourceCount(db, agent.connectionId);
    const order = await stock.submit(agent.user, { country: 'us', areaCode: '415', quantity: 3 }, randomUUID());
    assert.equal(order.status, 'SUBMITTED');
    assert.equal(order.quantity, 3);
    await stock.sweep();
    const processing = await stock.agentOrders(agent.user);
    assert.equal(processing.items.find(item => item.id === order.id)?.status, 'PROCESSING');
    await expireMockOperations(db);
    await stock.sweep();
    const succeeded = (await stock.agentOrders(agent.user)).items.find(item => item.id === order.id);
    assert.equal(succeeded?.status, 'SUCCEEDED');
    assert.equal(succeeded?.delivered, 3);
    assert.equal(succeeded?.failureReason, null);
    const after = await resourceCount(db, agent.connectionId);
    assert.equal(after.resources, before.resources + 3);
    assert.equal(after.numbers, before.numbers, 'stock completion must not insert phone_numbers directly');
    const { rows: tasks } = await db.query<{ scope_kind: string; status: string }>(`SELECT scope_kind,status FROM provider_sync_tasks
      WHERE upstream_account_id=$1 AND provider='pingcode-mock'`, [agent.connectionId]);
    assert.deepEqual(tasks, [{ scope_kind: 'ACCOUNT', status: 'PENDING' }]);
    const { rows: numbers } = await db.query<{ id: string }>(`SELECT n.id FROM pc_mock_resources r
      JOIN provider_resource_bindings b ON b.external_number_id=r.external_number_id
      JOIN phone_numbers n ON n.id=b.number_id WHERE r.external_account_id=$1`, [agent.externalAccountId]);
    assert.deepEqual(numbers.map(row => row.id), [agent.numberId], 'purchased resources are unbound until the worker snapshot');
  });

  await test('OW7 stock failure records the provider reason without importing resources', async () => {
    const agent = await agentFixture(db, environment);
    const failing = configured(environment, { OWNLINE_MOCK_STOCK_SCENARIO: 'FAILURE' });
    const { stock } = await openStock(db, failing);
    const before = await resourceCount(db, agent.connectionId);
    const order = await stock.submit(agent.user, { country: 'us', quantity: 2 }, randomUUID());
    await stock.sweep();
    await expireMockOperations(db);
    await stock.sweep();
    const failed = (await stock.agentOrders(agent.user)).items.find(item => item.id === order.id);
    assert.equal(failed?.status, 'FAILED');
    assert.equal(failed?.delivered, 0);
    assert.equal(failed?.failureReason, 'MOCK_STOCK_FAILURE');
    assert.deepEqual(await resourceCount(db, agent.connectionId), before);
  });

  await test('OW7 stock submission is idempotent and rejects a changed payload', async () => {
    const agent = await agentFixture(db, environment);
    const { stock } = await openStock(db, environment);
    const key = randomUUID();
    const first = await stock.submit(agent.user, { country: 'us', areaCode: '646', quantity: 2 }, key);
    const replay = await stock.submit(agent.user, { country: 'us', areaCode: '646', quantity: 2 }, key);
    assert.equal(replay.id, first.id);
    const { rows } = await db.query<{ count: number }>('SELECT count(*)::int AS count FROM ownline_stock_orders WHERE agent_id=$1', [agent.agentId]);
    assert.equal(rows[0]?.count, 1);
    await assertApiFailure(() => stock.submit(agent.user, { country: 'us', areaCode: '646', quantity: 3 }, key), 'IDEMPOTENCY_CONFLICT');
    await assertApiFailure(() => stock.submit({ id: agent.userId, authKind: 'LOCAL', agentId: null },
      { country: 'us', quantity: 1 }, randomUUID()), 'PC_AGENT_REQUIRED');
  });

  await test('OW7 agent A cannot see or act on agent B orders, numbers or provider references', async () => {
    const first = await agentFixture(db, environment);
    const second = await agentFixture(db, environment);
    const { stock, provider } = await openStock(db, environment);
    const order = await stock.submit(first.user, { country: 'us', quantity: 1 }, randomUUID());
    await stock.sweep();
    await stock.sweep();
    const { rows: [stored] } = await db.query<{ provider_order_id: string }>('SELECT provider_order_id FROM ownline_stock_orders WHERE id=$1', [order.id]);
    assert.ok(stored?.provider_order_id);
    const otherOrders = await stock.agentOrders(second.user);
    assert.equal(otherOrders.items.some(item => item.id === order.id), false);
    const otherNumbers = await stock.agentNumbers(second.user);
    assert.equal(otherNumbers.items.some(item => item.id === first.numberId), false);
    assert.equal(otherNumbers.items.length, 1);
    await assertApiFailure(() => provider.purchaseStatus(second.connectionId, stored.provider_order_id), 'PROVIDER_ORDER_NOT_FOUND');
    await assertApiFailure(() => provider.quota(second.connectionId, first.numberId), 'NUMBER_NOT_FOUND');
    await assertApiFailure(() => provider.topUp(second.connectionId, first.numberId, 100, randomUUID()), 'NUMBER_NOT_FOUND');
    const ownQuota = await provider.quota(first.connectionId, first.numberId);
    assert.equal(ownQuota.state, 'OK');
    assert.equal(ownQuota.total, 100);
  });

  await test('OW7 top-up applies after ten seconds exactly once and quota counts provider messages', async () => {
    const agent = await agentFixture(db, environment);
    const { provider } = await openStock(db, environment);
    await db.query(`INSERT INTO pc_mock_messages(external_message_id,external_number_id,sender,body,occurred_at)
      VALUES($1,$2,'Mock PinClode','Use code 123456',now())`, [`itest-o7-message:${randomUUID()}`, agent.externalNumberId]);
    const initial = await provider.quota(agent.connectionId, agent.numberId);
    assert.equal(initial.total, 100);
    assert.equal(initial.remaining, 99);
    const key = randomUUID();
    const first = await provider.topUp(agent.connectionId, agent.numberId, 100, key);
    assert.equal(first.status, 'PENDING');
    assert.equal((await provider.quota(agent.connectionId, agent.numberId)).total, 100);
    await expireMockOperations(db);
    const applied = await provider.topUp(agent.connectionId, agent.numberId, 100, key);
    assert.equal(applied.status, 'APPLIED');
    const replay = await provider.topUp(agent.connectionId, agent.numberId, 100, key);
    assert.equal(replay.status, 'APPLIED');
    const quota = await provider.quota(agent.connectionId, agent.numberId);
    assert.equal(quota.total, 200);
    assert.equal(quota.remaining, 199);
    await assertApiFailure(() => provider.topUp(agent.connectionId, agent.numberId, 300, key), 'IDEMPOTENCY_CONFLICT');
  });

  await test('OW7 mock provider and stock purchase refuse a non-sandbox environment', async () => {
    const agent = await agentFixture(db, environment);
    const unsafe = configured(environment, { LOCAL_SANDBOX: false });
    const { provider, stock } = await openStock(db, unsafe);
    await assertApiFailure(async () => provider.purchase(agent.connectionId, { country: 'us', quantity: 1 }, randomUUID()), 'PC_MOCK_UNAVAILABLE');
    await assertApiFailure(() => stock.submit(agent.user, { country: 'us', quantity: 1 }, randomUUID()), 'PC_MOCK_UNAVAILABLE');
    await assertApiFailure(() => stock.sweep(), 'PC_MOCK_UNAVAILABLE');
  });
}
