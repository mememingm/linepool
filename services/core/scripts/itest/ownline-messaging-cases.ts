import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { PoolClient } from 'pg';
import type { OwnlineQuota } from '@westripa/contracts/ownline';
import { Database } from '../../src/database.js';
import type { Environment } from '../../src/environment.js';
import { ApiFailure } from '../../src/http.js';
import { creditPoints, lockPointAccount, reserveOrderPoints, settleOrderPoints } from '../../src/points-wallet.js';
import { reserveOrderNumber } from '../../src/order-numbers.js';
import { OwnlineAnalytics } from '../../src/ownline/analytics.js';
import {
  OwnlineDelivery, OwnlineDeliverySweep, deliverSafely, findOwnlineDeliveryCandidates,
  type OwnlineDeliveryInput,
} from '../../src/ownline/delivery.js';
import { OwnlineMessaging } from '../../src/ownline/message-controller.js';
import { OwnlineQuotaService, OwnlineSmsPacks, readQuotaSnapshot } from '../../src/ownline/quota.js';
import type { OwnlinePcProvider } from '../../src/ownline/pc-provider.js';
import { familyContext, type FamilyContext } from './family-context.js';

const DAY = 86400000;
const HOUR = 3600000;

type NumberFixture = { id: string; phoneNumber: string; regionId: string; externalNumberId: string;
  externalProjectId: string | null };
type BaseFixture = {
  family: FamilyContext;
  connectionId: string;
  connectionProvider: string;
  agentId: string;
  shopId: string;
  plan: { id: string; version: number; points: number };
  numbers: NumberFixture[];
};
type LeaseOptions = { userId: string; number: NumberFixture; base: BaseFixture;
  status: 'ACTIVE' | 'HELD' | 'RELEASED'; startsAt: Date; endsAt: Date };

function hasCode(code: string, status = 409) {
  return (error: unknown) => {
    if (!(error instanceof ApiFailure) || error.getStatus() !== status) return false;
    const body = error.getResponse();
    return typeof body === 'object' && body !== null && 'error' in body
      && typeof body.error === 'object' && body.error !== null && 'code' in body.error
      && body.error.code === code;
  };
}

async function fixtures(db: Database, environment: Environment): Promise<BaseFixture> {
  const family = familyContext(environment);
  const { rows: [connection] } = await db.query<{ id: string; agent_id: string; provider: string }>(`SELECT id,agent_id,provider
    FROM upstream_accounts WHERE storefront_id=$1 AND external_account_id=$2
      AND owner_kind='AGENT' AND NOT historical_only LIMIT 1`, [family.storefrontId, family.externalAccountId('official')]);
  assert.ok(connection, `seeded official ${family.fixtureName} agent connection is required`);
  const { rows: [shop] } = await db.query<{ id: string }>(`SELECT id FROM shops
    WHERE site_id=$1 AND kind='OFFICIAL' AND status='ACTIVE' LIMIT 1`, [family.site]);
  assert.ok(shop, `seeded official ${family.fixtureName} shop is required`);
  const { rows: [plan] } = await db.query<{ id: string; version: number; points: number }>(`SELECT id,version,points_price AS points
    FROM lease_plans WHERE storefront_id=$1 AND days=7 AND active ORDER BY version DESC,id LIMIT 1`, [family.storefrontId]);
  assert.ok(plan, `seeded 7-day ${family.fixtureName} lease plan is required`);
  const { rows: numbers } = await db.query<{ id: string; phone_number: string; region_id: string;
    external_number_id: string | null; external_project_id: string | null }>(`SELECT n.id,n.phone_number,n.region_id,
      b.external_number_id,b.external_project_id
    FROM phone_numbers n
    LEFT JOIN provider_resource_bindings b ON b.number_id=n.id AND b.provider=$2
    WHERE n.upstream_account_id=$1
      AND NOT EXISTS(SELECT 1 FROM ownline_lease_periods p WHERE p.number_id=n.id)
      AND NOT EXISTS(SELECT 1 FROM ownline_leases l WHERE l.number_id=n.id AND l.status IN ('ACTIVE','HELD'))
      AND NOT EXISTS(SELECT 1 FROM ownline_number_locks k WHERE k.number_id=n.id)
    ORDER BY n.phone_number LIMIT 8`, [connection.id, connection.provider]);
  const bound: NumberFixture[] = [];
  for (const row of numbers) {
    const externalNumberId = row.external_number_id ?? `itest-${family.site}:${row.id}`;
    if (!row.external_number_id) {
      await db.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
        VALUES($1,$2,$3,NULL) ON CONFLICT(provider,number_id) DO NOTHING`,
      [connection.provider, externalNumberId, row.id]);
    }
    bound.push({ id: row.id, phoneNumber: row.phone_number, regionId: row.region_id,
      externalNumberId, externalProjectId: row.external_project_id });
  }
  assert.ok(bound.length >= 4, `seed at least four bound official ${family.fixtureName} numbers for messaging cases`);
  await db.query(`INSERT INTO ownline_pack_prices(size,points) VALUES (100,50),(300,120),(500,180)
    ON CONFLICT(size) DO NOTHING`);
  return {
    family,
    connectionId: connection.id, connectionProvider: connection.provider, agentId: connection.agent_id, shopId: shop.id,
    plan: { id: plan.id, version: plan.version, points: plan.points },
    numbers: bound,
  };
}

async function buyer(db: Database, base: BaseFixture, points = 5000): Promise<string> {
  const family = base.family;
  const userId = randomUUID();
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name)
      VALUES($1,$2,'itest-no-login',$3)`, [userId, `${family.site}-itest-${userId}@example.invalid`, `${family.fixtureName} integration buyer`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [userId]);
    await creditPoints(client, await lockPointAccount(client, userId), {
      points, type: 'SEED_CREDIT', businessId: `${family.site}-itest-funding:${userId}`,
      description: 'Integration fixture funding',
    });
  });
  return userId;
}

async function addLease(db: Database, options: LeaseOptions) {
  const orderId = randomUUID(), leaseId = randomUUID();
  const holdUntil = new Date(options.endsAt.getTime() + 7 * DAY);
  await db.transaction(async client => {
    const family = options.base.family;
    const orderNumber = await reserveOrderNumber(client, family.storefrontId, new Date(), family.orderPrefix);
    await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,
        unit_points,total_points,duration_days,idempotency_key,product_snapshot,source_channel,fulfillment_status,
        completed_at,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,target_number_id,
        number_snapshot,quote_version,amount_minor,currency,request_payload,receiving_mode)
      VALUES($1,$2,$3,$4,NULL,NULL,'Integration 7-day lease',1,$5,$5,7,$6,'{}'::jsonb,'DIRECT','COMPLETED',
        now(),'OWNLINE','RENT','POINTS',$11,$7,$8,$9,$10,0,'USD','{}'::jsonb,'HOSTED')`,
    [orderId, orderNumber, options.userId, options.number.regionId, options.base.plan.points, randomUUID(),
      options.base.plan.id, options.number.id, options.number.phoneNumber, options.base.plan.version, family.storefrontId]);
    const account = await lockPointAccount(client, options.userId);
    const reservation = await reserveOrderPoints(client, account, { orderId, points: options.base.plan.points });
    await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, reservation.id]);
    await settleOrderPoints(client, account, reservation.id, 'CAPTURED');
    await client.query(`INSERT INTO ownline_leases(id,user_id,number_id,shop_id,initial_order_id,status,
        started_at,expires_at,hold_until,released_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [leaseId, options.userId, options.number.id, options.base.shopId, orderId, options.status,
      options.startsAt, options.endsAt, holdUntil, options.status === 'RELEASED' ? new Date() : null]);
    await client.query(`INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,order_id,days,starts_at,ends_at)
      VALUES($1,$2,$3,$4,7,$5,$6)`,
    [leaseId, options.number.id, options.userId, orderId, options.startsAt, options.endsAt]);
  });
  return { leaseId, orderId };
}

async function addReceipt(db: Database, base: BaseFixture, number: NumberFixture, occurredAt: Date, label: string, text?: string) {
  const externalMessageId = `${base.family.site}-itest:${label}:${randomUUID()}`;
  const code = String(123000 + label.length);
  const body = text ?? `OwnLine integration ${label}, account ending 1096. Your login code is ${code}.`;
  await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
      external_number_id,external_project_id,connection_id,owner_agent_id,number_id,processing_status,
      normalized_payload,received_at,ingested_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONNECTION_IMPORTED',$9::jsonb,now(),now())`,
  [base.connectionProvider, externalMessageId, base.connectionId, number.externalNumberId, number.externalProjectId,
    base.connectionId, base.agentId, number.id, JSON.stringify({
      sender: 'OwnLine Test', content: body, code: '1096', occurredAt: occurredAt.toISOString(),
      connectionId: base.connectionId, ownerAgentId: base.agentId, upstreamAccountId: base.connectionId,
      phoneNumber: number.phoneNumber,
    })]);
  const input: OwnlineDeliveryInput = {
    provider: base.connectionProvider, externalMessageId, connectionId: base.connectionId, numberId: number.id,
    occurredAt: occurredAt.toISOString(), sender: 'OwnLine Test', body,
  };
  return { externalMessageId, input, code };
}

async function wallet(db: Database, userId: string) {
  const { rows: [row] } = await db.query<{ available_points: number; frozen_points: number }>(
    'SELECT available_points,frozen_points FROM point_accounts WHERE user_id=$1', [userId]);
  assert.ok(row);
  return row;
}

async function ledgerCount(db: Database, userId: string, type: string) {
  const { rows: [row] } = await db.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM point_ledger WHERE user_id=$1 AND type=$2', [userId, type]);
  return row?.count ?? 0;
}

async function reservationStatus(db: Database, orderId: string) {
  const { rows: [row] } = await db.query<{ status: string }>(`SELECT r.status FROM orders o
    JOIN point_reservations r ON r.id=o.point_reservation_id WHERE o.id=$1`, [orderId]);
  return row?.status ?? null;
}

type FakeStatus = 'PENDING' | 'APPLIED' | 'FAILED';
function fakeProvider(script: FakeStatus[]) {
  const statuses = [...script], remaining = new Map<string, number>();
  let calls = 0;
  const provider = {
    async topUp(_connectionId: string, numberId: string, size: 100 | 300 | 500, _key: string) {
      calls++;
      const status = statuses.shift() ?? 'APPLIED';
      if (status === 'APPLIED') remaining.set(numberId, (remaining.get(numberId) ?? 0) + size);
      return { providerRef: `itest-ref-${calls}`, status,
        failureReason: status === 'FAILED' ? 'Mock top-up declined 4321' : null };
    },
    async quota(_connectionId: string, numberId: string): Promise<OwnlineQuota> {
      return { state: 'OK', total: 1000, remaining: remaining.get(numberId) ?? 0,
        updatedAt: new Date().toISOString(), source: 'mock' };
    },
    async purchase(): Promise<{ providerOrderId: string; status: 'PROCESSING' }> {
      throw new Error('OwnLine messaging suite does not purchase stock');
    },
    async purchaseStatus(): Promise<{ status: 'PROCESSING' | 'SUCCEEDED' | 'FAILED'; delivered: number;
      failureReason: string | null }> {
      throw new Error('OwnLine messaging suite does not purchase stock');
    },
  };
  return {
    provider: provider as unknown as OwnlinePcProvider, calls: () => calls,
    remaining: (numberId: string) => remaining.get(numberId) ?? 0,
  };
}

/** Lease-family messaging and SMS pack cases run against shared ownline_* storage. */
export async function runOwnlineMessagingTests(db: Database, environment: Environment): Promise<void> {
  const family = familyContext(environment);
  await test('O6 messages match only the buyer paid period and hide gaps and prior owners', async () => {
    const base = await fixtures(db, environment);
    const number = base.numbers[0]!;
    const prior = await buyer(db, base), current = await buyer(db, base);
    const now = Date.now();
    const aStart = new Date(now - 10 * DAY), aEnd = new Date(now - 3 * DAY);
    const bStart = new Date(now - 2 * HOUR), bEnd = new Date(bStart.getTime() + 7 * DAY);
    const leaseA = await addLease(db, { userId: prior, number, base, status: 'RELEASED', startsAt: aStart, endsAt: aEnd });
    const leaseB = await addLease(db, { userId: current, number, base, status: 'ACTIVE', startsAt: bStart, endsAt: bEnd });
    const delivery = new OwnlineDelivery(environment);
    const before = await addReceipt(db, base, number, new Date(aStart.getTime() - DAY), 'before');
    const insideA = await addReceipt(db, base, number, new Date(aStart.getTime() + DAY), 'prior', 'Pizza special! Call: 203-632-5528');
    const gap = await addReceipt(db, base, number, new Date(aEnd.getTime() + DAY), 'gap');
    const insideB = await addReceipt(db, base, number, bStart, 'current');
    for (const receipt of [before, insideA, gap, insideB]) {
      await db.transaction(client => deliverSafely(client, delivery, receipt.input));
    }
    const { rows: facts } = await db.query<{ external_message_id: string; outcome: string; lease_id: string | null;
      message_id: string }>(`SELECT external_message_id,outcome,lease_id,message_id FROM ownline_message_deliveries
      WHERE provider=$1 AND external_message_id=ANY($2::text[]) ORDER BY external_message_id`,
    [base.connectionProvider, [before, insideA, gap, insideB].map(item => item.externalMessageId)]);
    const byReceipt = new Map(facts.map(row => [row.external_message_id, row]));
    assert.equal(byReceipt.get(before.externalMessageId)?.outcome, 'NO_LEASE');
    assert.equal(byReceipt.get(gap.externalMessageId)?.outcome, 'NO_LEASE');
    assert.deepEqual({ outcome: byReceipt.get(insideA.externalMessageId)?.outcome,
      lease: byReceipt.get(insideA.externalMessageId)?.lease_id }, { outcome: 'DELIVERED', lease: leaseA.leaseId });
    assert.deepEqual({ outcome: byReceipt.get(insideB.externalMessageId)?.outcome,
      lease: byReceipt.get(insideB.externalMessageId)?.lease_id }, { outcome: 'DELIVERED', lease: leaseB.leaseId });

    const messaging = new OwnlineMessaging(db, environment);
    const priorMessages = await messaging.messages(prior, leaseA.leaseId, { limit: 30 });
    const currentMessages = await messaging.messages(current, leaseB.leaseId, { limit: 30 });
    assert.deepEqual(priorMessages.items.map(item => item.id), [byReceipt.get(insideA.externalMessageId)!.message_id]);
    assert.equal(priorMessages.items[0]?.body, insideA.input.body);
    assert.equal(priorMessages.items[0]?.code, null, 'A phone suffix must not become a copyable code');
    assert.deepEqual(currentMessages.items.map(item => item.id), [byReceipt.get(insideB.externalMessageId)!.message_id]);
    assert.equal(currentMessages.items[0]?.code, insideB.code, 'Copy the login code, even when the account suffix comes first');
    assert.ok(!currentMessages.items.some(item => item.id === byReceipt.get(insideA.externalMessageId)!.message_id));
    assert.ok(!currentMessages.items.some(item => item.id === byReceipt.get(gap.externalMessageId)!.message_id));

    assert.deepEqual(await messaging.markRead(prior, leaseA.leaseId, {}), { updated: 1 });
    assert.ok((await messaging.messages(prior, leaseA.leaseId, { limit: 30 })).items[0]?.readAt);
    assert.deepEqual(await messaging.markRead(current, leaseB.leaseId,
      { ids: [byReceipt.get(insideA.externalMessageId)!.message_id] }), { updated: 0 });

    const pinclodeUserId = randomUUID();
    await db.query(`INSERT INTO users(id,email,password_hash,display_name,auth_kind)
      VALUES($1,$2,'itest-no-login','OwnLine PinClode buyer','PINCLODE')`,
    [pinclodeUserId, `${base.family.site}-pinclode-${pinclodeUserId}@example.invalid`]);
    await assert.rejects(messaging.messages(pinclodeUserId, leaseB.leaseId, { limit: 30 }),
      hasCode('SELF_SERVICE_ACCOUNT_REQUIRED', 403));
  });

  await test('O6 delivery failure keeps the receipt and later retry sweep succeeds', async () => {
    const base = await fixtures(db, environment);
    const number = base.numbers[0]!;
    const userId = await buyer(db, base);
    const now = Date.now();
    const { leaseId } = await addLease(db, { userId, number, base, status: 'ACTIVE',
      startsAt: new Date(now - DAY), endsAt: new Date(now + 6 * DAY) });
    const receipt = await addReceipt(db, base, number, new Date(now - 1000), 'retry');
    const analytics = new OwnlineAnalytics(db, environment, undefined!, undefined!);
    const committedKeys: string[] = [];
    analytics.record = async (event, buyerId, _props, options) => {
      if (event !== 'first_sms' || buyerId !== userId || !options?.key) return;
      const { rowCount } = await db.query(`SELECT 1 FROM ownline_message_deliveries
        WHERE provider=$1 AND external_message_id=$2 AND outcome='DELIVERED'`, [receipt.input.provider, receipt.externalMessageId]);
      if (rowCount === 1) committedKeys.push(options.key);
    };
    const delivery = new OwnlineDelivery(environment, analytics);
    let first = true;
    const flaky = {
      async deliver(client: PoolClient, input: OwnlineDeliveryInput) {
        if (first) {
          first = false;
          throw new Error('simulated projection failure 98765');
        }
        return delivery.deliver(client, input);
      },
    };
    assert.equal(await db.transaction(client => deliverSafely(client, flaky, receipt.input)), null);
    assert.deepEqual(committedKeys, []);
    const { rows: [receiptState] } = await db.query<{ processing_status: string }>(`SELECT processing_status
      FROM provider_message_receipts WHERE provider=$1 AND external_message_id=$2`,
    [receipt.input.provider, receipt.externalMessageId]);
    assert.equal(receiptState?.processing_status, 'CONNECTION_IMPORTED');
    let { rows: [attempt] } = await db.query<{ attempts: number; status: string; last_error: string }>(
      `SELECT attempts,status,last_error FROM ownline_delivery_attempts WHERE provider=$1 AND external_message_id=$2`,
      [receipt.input.provider, receipt.externalMessageId]);
    assert.equal(attempt?.attempts, 1);
    assert.equal(attempt?.status, 'RETRYING');
    assert.ok(!attempt?.last_error.includes('98765'));

    await db.query(`UPDATE ownline_delivery_attempts SET next_attempt_at=now()
      WHERE provider=$1 AND external_message_id=$2`, [receipt.input.provider, receipt.externalMessageId]);
    const candidates = await db.transaction(client => findOwnlineDeliveryCandidates(client,
      new Date(now - HOUR).toISOString(), 50));
    const candidate = candidates.find(item => item.externalMessageId === receipt.externalMessageId);
    assert.ok(candidate);
    assert.equal(candidate.source, 'RETRY');
    await new OwnlineDeliverySweep(db, environment, delivery).cycle(new Date(now - HOUR).toISOString());
    assert.deepEqual(committedKeys, [leaseId]);
    ({ rows: [attempt] } = await db.query<{ attempts: number; status: string; last_error: string }>(
      `SELECT attempts,status,last_error FROM ownline_delivery_attempts WHERE provider=$1 AND external_message_id=$2`,
      [receipt.input.provider, receipt.externalMessageId]));
    assert.equal(attempt, undefined);
    const { rows: [fact] } = await db.query<{ outcome: string }>(`SELECT outcome FROM ownline_message_deliveries
      WHERE provider=$1 AND external_message_id=$2`, [receipt.input.provider, receipt.externalMessageId]);
    assert.equal(fact?.outcome, 'DELIVERED');
  });

  await test('O6 pack PENDING retries to APPLIED, captures once and refreshes quota once', async () => {
    const base = await fixtures(db, environment);
    const number = base.numbers[1]!;
    const userId = await buyer(db, base);
    const now = Date.now();
    const lease = await addLease(db, { userId, number, base, status: 'ACTIVE',
      startsAt: new Date(now - DAY), endsAt: new Date(now + 6 * DAY) });
    const { rows: [price] } = await db.query<{ points: number }>(
      'SELECT points FROM ownline_pack_prices WHERE size=100 AND active');
    assert.ok(price);
    const fake = fakeProvider(['PENDING', 'APPLIED']);
    const quota = new OwnlineQuotaService(db, fake.provider, environment);
    const packs = new OwnlineSmsPacks(db, environment, fake.provider, quota);
    const before = await wallet(db, userId);
    const capturesBefore = await ledgerCount(db, userId, 'ORDER_CAPTURE');
    const key = `${base.family.site}-itest-pack-${randomUUID()}`;
    const order = await packs.purchase(userId, lease.leaseId, { size: 100 }, key);
    assert.equal(order.kind, 'SMS_PACK');
    assert.equal(order.status, 'PENDING');
    assert.equal(order.points, price.points);
    assert.deepEqual(await wallet(db, userId),
      { available_points: before.available_points - price.points, frozen_points: before.frozen_points + price.points });
    const { rows: [pack] } = await db.query<{ id: string; status: string }>(
      'SELECT id,status FROM ownline_sms_packs WHERE order_id=$1', [order.id]);
    assert.equal(pack?.status, 'PENDING');

    assert.deepEqual(await packs.processPending(10), { applied: 0, failed: 0, pending: 1 });
    assert.equal((await db.query<{ status: string }>('SELECT status FROM ownline_sms_packs WHERE id=$1',
      [pack!.id])).rows[0]?.status, 'PENDING');
    assert.equal(await reservationStatus(db, order.id), 'RESERVED');
    assert.deepEqual(await packs.processPending(10), { applied: 1, failed: 0, pending: 0 });
    assert.equal((await db.query<{ status: string }>('SELECT status FROM ownline_sms_packs WHERE id=$1',
      [pack!.id])).rows[0]?.status, 'APPLIED');
    assert.equal(await reservationStatus(db, order.id), 'CAPTURED');
    assert.deepEqual(await wallet(db, userId),
      { available_points: before.available_points - price.points, frozen_points: before.frozen_points });
    assert.equal(await ledgerCount(db, userId, 'ORDER_CAPTURE'), capturesBefore + 1);
    const snapshot = await db.transaction(client => readQuotaSnapshot(client, number.id));
    assert.equal(snapshot.state, 'OK');
    assert.equal(snapshot.remaining, 100);
    assert.equal(snapshot.source, 'mock');
    assert.equal(fake.remaining(number.id), 100);

    assert.deepEqual(await packs.processPending(10), { applied: 0, failed: 0, pending: 0 });
    assert.equal((await db.transaction(client => readQuotaSnapshot(client, number.id))).remaining, 100);
    assert.equal(await ledgerCount(db, userId, 'ORDER_CAPTURE'), capturesBefore + 1);
    assert.equal(fake.calls(), 2);
    const replay = await packs.purchase(userId, lease.leaseId, { size: 100 }, key);
    assert.equal(replay.id, order.id);
    assert.equal(replay.status, 'COMPLETED');
  });

  await test('O6 failed pack releases reserved points exactly once', async () => {
    const base = await fixtures(db, environment);
    const number = base.numbers[2]!;
    const userId = await buyer(db, base);
    const now = Date.now();
    const lease = await addLease(db, { userId, number, base, status: 'ACTIVE',
      startsAt: new Date(now - DAY), endsAt: new Date(now + 6 * DAY) });
    const fake = fakeProvider(['FAILED']);
    const quota = new OwnlineQuotaService(db, fake.provider, environment);
    const packs = new OwnlineSmsPacks(db, environment, fake.provider, quota);
    const before = await wallet(db, userId);
    const quotaBefore = await db.transaction(client => readQuotaSnapshot(client, number.id));
    const order = await packs.purchase(userId, lease.leaseId, { size: 300 }, `${base.family.site}-itest-fail-${randomUUID()}`);
    assert.deepEqual(await packs.processPending(10), { applied: 0, failed: 1, pending: 0 });
    const { rows: [pack] } = await db.query<{ status: string; failure_reason: string | null }>(
      'SELECT status,failure_reason FROM ownline_sms_packs WHERE order_id=$1', [order.id]);
    assert.equal(pack?.status, 'FAILED');
    assert.ok(pack?.failure_reason);
    assert.ok(!pack?.failure_reason?.includes('4321'));
    assert.equal((await db.query<{ fulfillment_status: string }>(
      'SELECT fulfillment_status FROM orders WHERE id=$1', [order.id])).rows[0]?.fulfillment_status, 'FAILED');
    assert.equal(await reservationStatus(db, order.id), 'RELEASED');
    assert.deepEqual(await wallet(db, userId), before);
    assert.equal(await ledgerCount(db, userId, 'ORDER_RELEASE'), 1);
    assert.equal(await ledgerCount(db, userId, 'ORDER_REFUND'), 0);
    assert.deepEqual(await db.transaction(client => readQuotaSnapshot(client, number.id)), quotaBefore);
    assert.deepEqual(await packs.processPending(10), { applied: 0, failed: 0, pending: 0 });
    assert.equal(await ledgerCount(db, userId, 'ORDER_RELEASE'), 1);
    assert.deepEqual(await wallet(db, userId), before);
    assert.equal(fake.calls(), 1);
  });

  await test('O6 old lease cannot buy or apply a pack after the number moves to another buyer', async () => {
    const base = await fixtures(db, environment);
    const number = base.numbers[3]!;
    const oldOwner = await buyer(db, base), newOwner = await buyer(db, base);
    const now = Date.now();
    const oldStart = new Date(now - 7 * DAY + HOUR), oldEnd = new Date(now + HOUR);
    const newStart = new Date(now + HOUR), newEnd = new Date(newStart.getTime() + 7 * DAY);
    const oldLease = await addLease(db, { userId: oldOwner, number, base, status: 'ACTIVE',
      startsAt: oldStart, endsAt: oldEnd });
    const fake = fakeProvider([]);
    const quota = new OwnlineQuotaService(db, fake.provider, environment);
    const packs = new OwnlineSmsPacks(db, environment, fake.provider, quota);
    const before = await wallet(db, oldOwner);
    const quotaBefore = await db.transaction(client => readQuotaSnapshot(client, number.id));
    const order = await packs.purchase(oldOwner, oldLease.leaseId, { size: 100 }, `${base.family.site}-itest-old-${randomUUID()}`);
    await db.query("UPDATE ownline_leases SET status='RELEASED',released_at=now() WHERE id=$1", [oldLease.leaseId]);
    await assert.rejects(packs.purchase(oldOwner, oldLease.leaseId, { size: 100 }, `${base.family.site}-itest-old2-${randomUUID()}`),
      hasCode('PACK_UNAVAILABLE'));
    await addLease(db, { userId: newOwner, number, base, status: 'ACTIVE', startsAt: newStart, endsAt: newEnd });
    assert.deepEqual(await packs.processPending(10), { applied: 0, failed: 1, pending: 0 });
    const { rows: [pack] } = await db.query<{ status: string; failure_reason: string | null }>(
      'SELECT status,failure_reason FROM ownline_sms_packs WHERE order_id=$1', [order.id]);
    assert.equal(pack?.status, 'FAILED');
    assert.equal(pack?.failure_reason, 'LEASE_NOT_ACTIVE');
    assert.deepEqual(await wallet(db, oldOwner), before);
    assert.equal(fake.calls(), 0);
    assert.deepEqual(await db.transaction(client => readQuotaSnapshot(client, number.id)), quotaBefore);
  });
}
