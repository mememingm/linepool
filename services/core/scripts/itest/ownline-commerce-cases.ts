import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomInt, randomUUID } from 'node:crypto';
import { Database } from '../../src/database.js';
import { Environment } from '../../src/environment.js';
import { ApiFailure } from '../../src/http.js';
import { creditPoints, lockPointAccount } from '../../src/points-wallet.js';
import {
  ownlineAreasSchema, ownlineCatalogSummarySchema, ownlineHoldSchema, ownlineLeaseDetailSchema, ownlineLeasesSchema,
  ownlineNumberOfferSchema, ownlineNumbersPageSchema, ownlineOrderSchema, ownlineOrdersPageSchema, ownlinePointsSchema,
  ownlinePublicNumberSchema, ownlineRenewalOptionsSchema, type OwnlineHold,
} from '@westripa/contracts/ownline';
import { OwnlineCatalog } from '../../src/ownline/catalog.js';
import { OwnlineHolds } from '../../src/ownline/holds.js';
import { OwnlineLeases } from '../../src/ownline/leases.js';
import { OwnlineMaintenance } from '../../src/ownline/maintenance.js';
import { OwnlineOrdering } from '../../src/ownline/ordering.js';

import { familyContext, type FamilyContext } from './family-context.js';
type NumberFixture = { id: string; number: string; area: string };

type Fixtures = {
  adminId: string;
  shopId: string;
  provider: string;
  buyerA: string;
  buyerB: string;
  poorBuyer: string;
  numbers: {
    lock: NumberFixture; replacement: NumberFixture; rent: NumberFixture; expiry5: NumberFixture; expiry10: NumberFixture;
    lifecycle: NumberFixture; insufficient: NumberFixture; renew: NumberFixture; renewHeld: NumberFixture;
    renewExpired: NumberFixture; agentOnly: NumberFixture;
  };
};

const DAY = 86_400_000;

function pgCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'string') return undefined;
  return error.code;
}

function failureCode(body: unknown): string | undefined {
  if (!body || typeof body !== 'object' || !('error' in body)) return undefined;
  const error = body.error;
  if (!error || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'string') return undefined;
  return error.code;
}

function required<T>(value: T | null | undefined, label: string): T {
  assert.ok(value, label);
  return value;
}

async function rejects(promise: Promise<unknown>, code: string, status?: number) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ApiFailure, `expected ApiFailure, received ${String(error)}`);
    assert.equal(failureCode(error.getResponse()), code);
    if (status !== undefined) assert.equal(error.getStatus(), status);
    return true;
  });
}

function near(actual: string | Date, expected: Date, tolerance = 10_000) {
  const value = actual instanceof Date ? actual.getTime() : Date.parse(actual);
  assert.ok(Math.abs(value - expected.getTime()) <= tolerance, `${new Date(value).toISOString()} is not within ${tolerance}ms of ${expected.toISOString()}`);
}

async function phone(db: Database, connectionId: string, area: string, days: number, shopId: string | null, family: FamilyContext): Promise<NumberFixture> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const number = `+1${area}${randomInt(2, 10)}${randomInt(0, 1_000_000).toString().padStart(6, '0')}`;
    const id = randomUUID();
    try {
      await db.transaction(async client => {
        const { rows: [account] } = await client.query<{ provider: string }>('SELECT provider FROM upstream_accounts WHERE id=$1', [connectionId]);
        assert.ok(account);
        await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities)
          VALUES($1,'us',$2,$3,'ONLINE',now()+$4::int*interval '1 day',ARRAY['NUMBER_LEASE'])`, [id, number, connectionId, days]);
        await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
          VALUES($1,$2,$3,NULL)`, [account.provider, `itest-${family.site}:${id}`, id]);
        if (shopId) {
          const { rowCount } = await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
            SELECT $1,$2,true,created_by FROM shops WHERE id=$2`, [id, shopId]);
          assert.equal(rowCount, 1, 'listed commerce fixture must belong to its shop');
        }
      });
      return { id, number, area };
    } catch (error) {
      if (pgCode(error) !== '23505') throw error;
    }
  }
  throw new Error(`Could not allocate a unique ${family.fixtureName} integration number`);
}

async function buyer(db: Database, points: number, family: FamilyContext) {
  const userId = randomUUID();
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name)
      VALUES($1,$2,'itest-no-login',$3)`, [userId, `itest-${family.site}-${userId}@example.invalid`, `${family.fixtureName} integration buyer`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [userId]);
    if (points > 0) {
      await creditPoints(client, await lockPointAccount(client, userId), {
        points, type: 'SEED_CREDIT', businessId: `itest-${family.site}-funding:${userId}`, description: `${family.fixtureName} integration funding`,
      });
    }
  });
  return userId;
}

async function plan(db: Database, shopId: string, days: 7 | 30) {
  const { rows: [row] } = await db.query<{ days: 7 | 30; points_price: number; version: number }>(
    'SELECT days,points_price,version FROM ownline_shop_plans WHERE shop_id=$1 AND days=$2 AND active', [shopId, days]);
  assert.ok(row, `Lease-family shop ${shopId} ${days}-day plan must be seeded`);
  return row;
}

async function seed(db: Database, environment: Environment): Promise<Fixtures> {
  const family = familyContext(environment);
  await db.query(`INSERT INTO regions(id,name,english,prefix,area) VALUES('us','United States','United States','+1','North America')
    ON CONFLICT (id) DO NOTHING`);
  await db.query(`INSERT INTO lease_plans(storefront_id,days,price_minor,points_price,currency,version,label)
    VALUES($1,7,700,70,'USD',1,'7 days'),($1,30,2000,200,'USD',1,'30 days')
    ON CONFLICT (storefront_id,days) DO NOTHING`, [family.storefrontId]);
  const { rows: [admin] } = await db.query<{ id: string }>('SELECT id FROM users WHERE email=$1', [family.accountEmail('admin')]);
  assert.ok(admin, `lease-family seed must create ${family.accountEmail('admin')}`);
  const { rows: [official] } = await db.query<{ shop_id: string; connection_id: string; provider: string }>(
    `SELECT shop.id AS shop_id,shop.connection_id,account.provider
      FROM shops shop JOIN upstream_accounts account ON account.id=shop.connection_id
      WHERE shop.site_id=$1 AND shop.kind='OFFICIAL' AND shop.status='ACTIVE'`, [family.site]);
  assert.ok(official, `${family.fixtureName} seed must create an active official shop`);
  await db.query(`INSERT INTO ownline_plan_durations(days,enabled,sort_order) VALUES(7,true,-1)
    ON CONFLICT(days) DO UPDATE SET enabled=true,sort_order=excluded.sort_order,updated_at=now()`);
  await db.query(`INSERT INTO ownline_shop_plans(shop_id,days,points_price) VALUES($1,7,70)
    ON CONFLICT(shop_id,days) DO NOTHING`, [official.shop_id]);

  // A second AGENT connection with no official shop proves that only official-shop numbers are sold.
  const agentUserId = randomUUID(), agentId = randomUUID(), connectionId = randomUUID(), subject = `itest-${family.site}-${randomUUID()}`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,auth_kind)
      VALUES($1,$2,'itest-no-login',$3,'PINCLODE')`, [agentUserId, `${family.site}-${agentUserId}@pinclode.invalid`, `${family.fixtureName} integration agent`]);
    await client.query('INSERT INTO agents(id,user_id,name) VALUES($1,$2,$3)', [agentId, agentUserId, `${family.fixtureName} integration agent`]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES($1,$2,$3,$4,$5,$6)`, [family.site, family.applicationId, family.issuer, subject, agentUserId, agentId]);
    await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,owner_kind,agent_id,
        application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_expires_at,last_synced_at)
      VALUES($1,'pingcode-mock',$2,$3,'AGENT',$4,$5,$6,$7,'ACTIVE',
        ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],now()+interval '1 day',now())`,
    [connectionId, `itest-${family.site}-${randomUUID()}`, family.storefrontId, agentId, family.applicationId, family.issuer, subject]);
  });
  const agentOnly = await phone(db, connectionId, '213', 90, null, family);

  return {
    adminId: admin.id, shopId: official.shop_id, provider: official.provider,
    buyerA: await buyer(db, 2000, family), buyerB: await buyer(db, 1000, family), poorBuyer: await buyer(db, 0, family),
    numbers: {
      lock: await phone(db, official.connection_id, '213', 90, official.shop_id, family),
      replacement: await phone(db, official.connection_id, '213', 90, official.shop_id, family),
      rent: await phone(db, official.connection_id, '415', 90, official.shop_id, family),
      // Expired at PC (negative days): the only expiry state that blocks a new rental.
      expiry5: await phone(db, official.connection_id, '415', -1, official.shop_id, family),
      expiry10: await phone(db, official.connection_id, '646', 10, official.shop_id, family),
      lifecycle: await phone(db, official.connection_id, '646', 90, official.shop_id, family),
      insufficient: await phone(db, official.connection_id, '305', 90, official.shop_id, family),
      renew: await phone(db, official.connection_id, '512', 90, official.shop_id, family),
      renewHeld: await phone(db, official.connection_id, '305', 90, official.shop_id, family),
      renewExpired: await phone(db, official.connection_id, '512', 90, official.shop_id, family),
      agentOnly,
    },
  };
}

async function available(db: Database, userId: string) {
  const { rows: [row] } = await db.query<{ available_points: number }>('SELECT available_points FROM point_accounts WHERE user_id=$1', [userId]);
  assert.ok(row);
  return row.available_points;
}

async function leaseCount(db: Database, numberId: string) {
  const { rows: [row] } = await db.query<{ count: string }>('SELECT count(*)::text AS count FROM ownline_leases WHERE number_id=$1', [numberId]);
  return Number(row?.count ?? 0);
}

async function orderCount(db: Database, userId: string) {
  const { rows: [row] } = await db.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM orders WHERE user_id=$1 AND product_type='OWNLINE'", [userId]);
  return Number(row?.count ?? 0);
}

async function leaseRow(db: Database, leaseId: string) {
  const { rows: [row] } = await db.query<{ id: string; status: string; expires_at: Date; hold_until: Date }>(
    'SELECT id,status,expires_at,hold_until FROM ownline_leases WHERE id=$1', [leaseId]);
  assert.ok(row, `lease ${leaseId} must exist`);
  return row;
}

/** Moves a lease (and its paid period) into the past without breaking the period-length check. */
async function moveLease(db: Database, leaseId: string, expiresAt: Date, holdUntil: Date) {
  await db.query(`WITH bounds AS (SELECT max(ends_at) AS ends_at FROM ownline_lease_periods WHERE lease_id=$1)
    UPDATE ownline_lease_periods period SET starts_at=period.starts_at+($2::timestamptz-bounds.ends_at),ends_at=$2::timestamptz
    FROM bounds WHERE period.lease_id=$1 AND bounds.ends_at IS NOT NULL`, [leaseId, expiresAt]);
  await db.query('UPDATE ownline_leases SET started_at=started_at+($2::timestamptz-expires_at),expires_at=$2,hold_until=$3 WHERE id=$1',
    [leaseId, expiresAt, holdUntil]);
}

async function setHold(db: Database, leaseId: string, holdUntil: Date) {
  await db.query('UPDATE ownline_leases SET hold_until=$2 WHERE id=$1', [leaseId, holdUntil]);
}

/** Shared lease-family commerce suite; OwnLine config names remain part of the shared backend schema. */
export async function runOwnlineCommerceTests(db: Database, environment: Environment) {
  const family = familyContext(environment);
  const fixtures = await seed(db, environment);
  const catalog = new OwnlineCatalog(db, environment);
  const holds = new OwnlineHolds(db, environment);
  const ordering = new OwnlineOrdering(db, environment);
  const leases = new OwnlineLeases(db, environment);
  const maintenance = new OwnlineMaintenance(db, environment);
  const rentOrderIds: string[] = [];
  let winner = '';
  let winnerHoldId = '';

  await test('OWC0 lease-family commerce runs against the configured site', () => {
    assert.equal(environment.siteId, family.site);
    assert.ok(fixtures.shopId);
  });

  await test('OWC1 public catalog exposes only allowed number fields', async () => {
    const summary = ownlineCatalogSummarySchema.parse(await catalog.summary(fixtures.shopId));
    assert.deepEqual(summary.countries.map(country => country.id), ['us']);
    assert.deepEqual(summary.plans.map(item => item.days), [7, 30]);
    assert.ok(summary.minPoints !== null);

    const areas = ownlineAreasSchema.parse(await catalog.areas(fixtures.shopId));
    assert.equal(areas.country, 'us');
    assert.ok(areas.areas.some(area => area.code === '213' && area.available >= 1));

    const page = ownlineNumbersPageSchema.parse(await catalog.numbers(fixtures.shopId, { area: '213', limit: 100 }));
    assert.ok(page.items.length >= 1);
    for (const item of page.items) {
      assert.deepEqual(Object.keys(item).sort(), ['area', 'id', 'number', 'planDays']);
      ownlinePublicNumberSchema.parse(item);
    }
    assert.ok(page.items.some(item => item.id === fixtures.numbers.lock.id));
    assert.ok(!page.items.some(item => item.id === fixtures.numbers.agentOnly.id));
    assert.ok(!page.items.some(item => item.id === fixtures.numbers.expiry5.id));

    const offer = ownlineNumberOfferSchema.parse(await catalog.numberOffer(fixtures.shopId, fixtures.numbers.lock.id));
    assert.equal(offer.number.id, fixtures.numbers.lock.id);
    assert.deepEqual(offer.plans.map(item => item.days), [7, 30]);
    assert.equal(offer.quota.state, 'UNKNOWN');
    assert.equal(offer.quota.source, fixtures.provider === 'pingcode-mock' ? 'mock' : 'pc');

    const first = ownlineNumbersPageSchema.parse(await catalog.numbers(fixtures.shopId, { area: '213', limit: 1 }));
    assert.equal(first.items.length, 1);
    assert.match(first.items[0]!.number, /^\+1213\*{7}$/);
    const firstCursor = required(first.nextCursor, 'a second 213 page is expected');
    assert.ok(!Buffer.from(firstCursor, 'base64url').toString('utf8').includes(fixtures.numbers.lock.number.slice(5)));
    const second = ownlineNumbersPageSchema.parse(await catalog.numbers(fixtures.shopId, { area: '213', limit: 1, cursor: firstCursor }));
    assert.notEqual(second.items[0]?.id, first.items[0]?.id);
    // Searching hidden local digits must never match or reveal masked numbers.
    const hiddenProbe = ownlineNumbersPageSchema.parse(await catalog.numbers(fixtures.shopId, { area: '213', digits: fixtures.numbers.lock.number.slice(-4), limit: 20 }));
    assert.equal(hiddenProbe.items.length, 0);
  });

  await test('OWC2 new rentals accept enabled plans on unexpired PC resources and reject expired numbers', async () => {
    const page = ownlineNumbersPageSchema.parse(await catalog.numbers(fixtures.shopId, { area: '646', limit: 100 }));
    const short = page.items.find(item => item.id === fixtures.numbers.expiry10.id);
    assert.ok(short);
    assert.deepEqual(short.planDays, [7, 30]);
    const offer = ownlineNumberOfferSchema.parse(await catalog.numberOffer(fixtures.shopId, fixtures.numbers.expiry10.id));
    assert.deepEqual(offer.plans.map(item => item.days), [7, 30]);
    const hold = ownlineHoldSchema.parse(await holds.create(fixtures.buyerA, fixtures.shopId, fixtures.numbers.expiry10.id));
    const thirty = await plan(db, fixtures.shopId, 30);
    const rented = ownlineOrderSchema.parse(await ordering.rent(fixtures.buyerA, fixtures.shopId,
      { holdId: hold.id, planDays: 30, quoteVersion: thirty.version }, `OWC2-${randomUUID()}`));
    assert.equal(rented.status, 'COMPLETED');
    assert.equal(rented.planDays, 30);
    assert.ok(rented.leaseId);
    rentOrderIds.push(rented.id);

    const expired = ownlineNumbersPageSchema.parse(await catalog.numbers(fixtures.shopId, { area: '415', limit: 100 }));
    assert.ok(!expired.items.some(item => item.id === fixtures.numbers.expiry5.id));
    await rejects(catalog.numberOffer(fixtures.shopId, fixtures.numbers.expiry5.id), 'NUMBER_NOT_FOUND', 404);
    await rejects(holds.create(fixtures.buyerA, fixtures.shopId, fixtures.numbers.expiry5.id), 'NUMBER_TAKEN', 409);
    assert.equal(await orderCount(db, fixtures.buyerA), 1, 'expired-number attempts must not create another order');
  });

  await test('OWC3 concurrent holds for one number allow exactly one buyer', async () => {
    const results = await Promise.allSettled([
      holds.create(fixtures.buyerA, fixtures.shopId, fixtures.numbers.lock.id),
      holds.create(fixtures.buyerB, fixtures.shopId, fixtures.numbers.lock.id),
    ]);
    const fulfilled = results.filter((result): result is PromiseFulfilledResult<OwnlineHold> => result.status === 'fulfilled');
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    const failure = rejected[0]!.reason;
    assert.ok(failure instanceof ApiFailure);
    assert.equal(failureCode(failure.getResponse()), 'NUMBER_TAKEN');
    assert.equal(failure.getStatus(), 409);
    winner = results[0]!.status === 'fulfilled' ? fixtures.buyerA : fixtures.buyerB;
    winnerHoldId = required(fulfilled[0], 'one competing hold must succeed').value.id;
    assert.equal((await db.query('SELECT 1 FROM ownline_number_locks WHERE number_id=$1', [fixtures.numbers.lock.id])).rowCount, 1);
  });

  await test('OWC4 a replacement hold releases the previous lock and repeats keep the expiry', async () => {
    assert.ok(winner);
    const previous = required(winnerHoldId, 'the winning hold must be recorded');
    const replacement = ownlineHoldSchema.parse(await holds.create(winner, fixtures.shopId, fixtures.numbers.replacement.id));
    assert.equal((await db.query('SELECT 1 FROM ownline_number_locks WHERE id=$1', [previous])).rowCount, 0);
    assert.equal((await db.query('SELECT 1 FROM ownline_number_locks WHERE user_id=$1', [winner])).rowCount, 1);
    const repeat = ownlineHoldSchema.parse(await holds.create(winner, fixtures.shopId, fixtures.numbers.replacement.id));
    assert.equal(repeat.id, replacement.id);
    assert.equal(repeat.expiresAt, replacement.expiresAt);
    assert.equal((await holds.current(winner, fixtures.shopId))?.id, replacement.id);
    assert.equal((await holds.release(winner, replacement.id)).released, true);
    assert.equal(await holds.current(winner, fixtures.shopId), null);
  });

  await test('OWC5 an expired hold is not current and frees the number', async () => {
    const expired = ownlineHoldSchema.parse(await holds.create(fixtures.buyerB, fixtures.shopId, fixtures.numbers.replacement.id));
    await db.query(`UPDATE ownline_number_locks SET created_at=now()-interval '20 minutes',expires_at=now()-interval '10 minutes' WHERE id=$1`, [expired.id]);
    assert.equal(await holds.current(fixtures.buyerB, fixtures.shopId), null);
    const taken = ownlineHoldSchema.parse(await holds.create(fixtures.buyerA, fixtures.shopId, fixtures.numbers.replacement.id));
    assert.equal((await db.query('SELECT 1 FROM ownline_number_locks WHERE id=$1', [expired.id])).rowCount, 0);
    assert.equal((await holds.current(fixtures.buyerA, fixtures.shopId))?.id, taken.id);
  });

  await test('OWC6 insufficient points leave no order, lease or ledger writes', async () => {
    const hold = ownlineHoldSchema.parse(await holds.create(fixtures.poorBuyer, fixtures.shopId, fixtures.numbers.insufficient.id));
    const seven = await plan(db, fixtures.shopId, 7);
    const key = `OWC6-${randomUUID()}`;
    await rejects(ordering.rent(fixtures.poorBuyer, fixtures.shopId, { holdId: hold.id, planDays: 7, quoteVersion: seven.version }, key), 'INSUFFICIENT_POINTS', 409);
    assert.equal(await orderCount(db, fixtures.poorBuyer), 0);
    assert.equal(await leaseCount(db, fixtures.numbers.insufficient.id), 0);
    assert.equal((await db.query('SELECT 1 FROM orders WHERE user_id=$1 AND idempotency_key=$2', [fixtures.poorBuyer, key])).rowCount, 0);
    assert.equal((await db.query(`SELECT 1 FROM point_ledger ledger JOIN orders o ON o.id=ledger.reference_id
      WHERE o.user_id=$1 AND o.idempotency_key=$2`, [fixtures.poorBuyer, key])).rowCount, 0);
    assert.equal(await available(db, fixtures.poorBuyer), 0);
    assert.equal((await holds.current(fixtures.poorBuyer, fixtures.shopId))?.id, hold.id);
    await holds.release(fixtures.poorBuyer, hold.id);
  });

  await test('OWC7 rent completes atomically, replays idempotently and rejects payload conflicts', async () => {
    const seven = await plan(db, fixtures.shopId, 7);
    const hold = ownlineHoldSchema.parse(await holds.create(fixtures.buyerA, fixtures.shopId, fixtures.numbers.rent.id));
    const key = `OWC7-${randomUUID()}`;
    const walletBefore = await available(db, fixtures.buyerA);
    const ordersBefore = await orderCount(db, fixtures.buyerA);
    const order = ownlineOrderSchema.parse(await ordering.rent(fixtures.buyerA, fixtures.shopId,
      { holdId: hold.id, planDays: 7, quoteVersion: seven.version }, key));
    rentOrderIds.push(order.id);
    const orderLeaseId = required(order.leaseId, 'a rent order must link its lease');
    const orderExpiry = required(order.expiresAt, 'a rent order must expose the new expiry');
    assert.match(order.orderNo, family.site === 'duplex' ? /^DX\d{10}$/ : /^OL\d{10}$/);
    const { rows: [day] } = await db.query<{ day: string }>("SELECT to_char((now() AT TIME ZONE 'Asia/Shanghai')::date,'YYMMDD') AS day");
    assert.equal(order.orderNo.slice(2, 8), day?.day);
    assert.equal(order.kind, 'RENT');
    assert.equal(order.status, 'COMPLETED');
    assert.equal(order.number, fixtures.numbers.rent.number);
    assert.equal(order.planDays, 7);
    assert.equal(order.points, seven.points_price);
    near(orderExpiry, new Date(Date.now() + 7 * DAY));
    assert.equal(await available(db, fixtures.buyerA), walletBefore - seven.points_price);
    assert.equal(await leaseCount(db, fixtures.numbers.rent.id), 1);
    assert.equal((await db.query('SELECT 1 FROM ownline_number_locks WHERE id=$1', [hold.id])).rowCount, 0);
    assert.equal((await leaseRow(db, orderLeaseId)).status, 'ACTIVE');
    assert.equal((await db.query('SELECT 1 FROM ownline_lease_periods WHERE lease_id=$1', [orderLeaseId])).rowCount, 1);

    const replayed = ownlineOrderSchema.parse(await ordering.rent(fixtures.buyerA, fixtures.shopId,
      { holdId: hold.id, planDays: 7, quoteVersion: seven.version }, key));
    assert.equal(replayed.id, order.id);
    assert.equal(await orderCount(db, fixtures.buyerA), ordersBefore + 1);
    assert.equal(await available(db, fixtures.buyerA), walletBefore - seven.points_price);

    await rejects(holds.create(fixtures.buyerB, fixtures.shopId, fixtures.numbers.rent.id), 'NUMBER_TAKEN', 409);
    const thirty = await plan(db, fixtures.shopId, 30);
    await rejects(ordering.rent(fixtures.buyerA, fixtures.shopId, { holdId: hold.id, planDays: 30, quoteVersion: thirty.version }, key),
      'IDEMPOTENCY_CONFLICT', 409);
  });

  await test('OWC8 active renewal starts at the current expiry and extends the hold', async () => {
    const seven = await plan(db, fixtures.shopId, 7);
    const hold = ownlineHoldSchema.parse(await holds.create(fixtures.buyerA, fixtures.shopId, fixtures.numbers.renew.id));
    const first = ownlineOrderSchema.parse(await ordering.rent(fixtures.buyerA, fixtures.shopId,
      { holdId: hold.id, planDays: 7, quoteVersion: seven.version }, `OWC8-${randomUUID()}`));
    rentOrderIds.push(first.id);
    const leaseId = required(first.leaseId, 'a rent order must link its lease');
    const expiry = new Date(required(first.expiresAt, 'a rent order must expose the new expiry'));

    const options = ownlineRenewalOptionsSchema.parse(await leases.renewalOptions(fixtures.buyerA, leaseId));
    assert.equal(options.renewable, true);
    assert.deepEqual(options.options.map(option => option.days), [7, 30]);
    for (const option of options.options) near(option.newExpiresAt, new Date(expiry.getTime() + option.days * DAY));
    assert.equal((await leases.detail(fixtures.buyerA, leaseId)).periods.length, 1);

    const renewed = ownlineOrderSchema.parse(await ordering.renew(fixtures.buyerA, leaseId,
      { planDays: 7, quoteVersion: seven.version }, `OWC8R-${randomUUID()}`));
    assert.equal(renewed.kind, 'RENEW');
    assert.equal(renewed.leaseId, leaseId);
    near(required(renewed.expiresAt, 'a renewal must expose the new expiry'), new Date(expiry.getTime() + 7 * DAY));
    const detail = ownlineLeaseDetailSchema.parse(await leases.detail(fixtures.buyerA, leaseId));
    assert.equal(detail.lease.status, 'ACTIVE');
    assert.equal(detail.periods.length, 2);
    near(detail.lease.holdUntil, new Date(expiry.getTime() + (7 + environment.values.OWNLINE_HOLD_DAYS) * DAY));
    const after = ownlineRenewalOptionsSchema.parse(await leases.renewalOptions(fixtures.buyerA, leaseId));
    near(required(after.options.find(option => option.days === 7), 'the 7-day option must remain').newExpiresAt,
      new Date(expiry.getTime() + (7 + 7) * DAY));
  });

  await test('OWC9 held leases renew from now; released leases reject renewal', async () => {
    const seven = await plan(db, fixtures.shopId, 7);
    const hold = ownlineHoldSchema.parse(await holds.create(fixtures.buyerA, fixtures.shopId, fixtures.numbers.renewHeld.id));
    const first = ownlineOrderSchema.parse(await ordering.rent(fixtures.buyerA, fixtures.shopId,
      { holdId: hold.id, planDays: 7, quoteVersion: seven.version }, `OWC9-${randomUUID()}`));
    rentOrderIds.push(first.id);
    const leaseId = required(first.leaseId, 'a rent order must link its lease');
    await moveLease(db, leaseId, new Date(Date.now() - DAY), new Date(Date.now() + 3 * DAY));
    await maintenance.tick();
    assert.equal((await leaseRow(db, leaseId)).status, 'HELD');
    const options = ownlineRenewalOptionsSchema.parse(await leases.renewalOptions(fixtures.buyerA, leaseId));
    assert.equal(options.renewable, true);
    near(required(options.options.find(option => option.days === 7), 'the 7-day option must remain').newExpiresAt,
      new Date(Date.now() + 7 * DAY));
    const renewed = ownlineOrderSchema.parse(await ordering.renew(fixtures.buyerA, leaseId,
      { planDays: 7, quoteVersion: seven.version }, `OWC9R-${randomUUID()}`));
    near(required(renewed.expiresAt, 'a renewal must expose the new expiry'), new Date(Date.now() + 7 * DAY));
    assert.equal((await leaseRow(db, leaseId)).status, 'ACTIVE');

    const hold2 = ownlineHoldSchema.parse(await holds.create(fixtures.buyerA, fixtures.shopId, fixtures.numbers.renewExpired.id));
    const expired = ownlineOrderSchema.parse(await ordering.rent(fixtures.buyerA, fixtures.shopId,
      { holdId: hold2.id, planDays: 7, quoteVersion: seven.version }, `OWC9E-${randomUUID()}`));
    rentOrderIds.push(expired.id);
    const expiredLeaseId = required(expired.leaseId, 'a rent order must link its lease');
    await moveLease(db, expiredLeaseId, new Date(Date.now() - 10 * DAY), new Date(Date.now() - 3 * DAY));
    await maintenance.tick();
    assert.equal((await leaseRow(db, expiredLeaseId)).status, 'RELEASED');
    const none = ownlineRenewalOptionsSchema.parse(await leases.renewalOptions(fixtures.buyerA, expiredLeaseId));
    assert.deepEqual(none, { renewable: false, options: [] });
    await rejects(ordering.renew(fixtures.buyerA, expiredLeaseId,
      { planDays: 7, quoteVersion: seven.version }, `OWC9X-${randomUUID()}`), 'LEASE_NOT_RENEWABLE', 409);
  });

  await test('OWC10 lifecycle queues release history and requires a manual relist after the cooldown', async () => {
    const seven = await plan(db, fixtures.shopId, 7);
    const hold = ownlineHoldSchema.parse(await holds.create(fixtures.buyerA, fixtures.shopId, fixtures.numbers.lifecycle.id));
    const order = ownlineOrderSchema.parse(await ordering.rent(fixtures.buyerA, fixtures.shopId,
      { holdId: hold.id, planDays: 7, quoteVersion: seven.version }, `OWC10-${randomUUID()}`));
    rentOrderIds.push(order.id);
    const leaseId = required(order.leaseId, 'a rent order must link its lease');
    await moveLease(db, leaseId, new Date(Date.now() - 2 * DAY), new Date(Date.now() + DAY));
    await maintenance.tick();
    assert.equal((await leaseRow(db, leaseId)).status, 'HELD');
    assert.equal((await db.query('SELECT 1 FROM ownline_number_releases WHERE number_id=$1', [fixtures.numbers.lifecycle.id])).rowCount, 0);

    await setHold(db, leaseId, new Date(Date.now() - 60 * 60 * 1000));
    await maintenance.tick();
    const released = await leaseRow(db, leaseId);
    assert.equal(released.status, 'RELEASED');
    const { rows: [history] } = await db.query<{ released_at: Date; relist_available_at: Date; relisted_at: Date | null }>(
      'SELECT released_at,relist_available_at,relisted_at FROM ownline_number_releases WHERE number_id=$1 AND relisted_at IS NULL',
      [fixtures.numbers.lifecycle.id]);
    assert.ok(history);
    assert.equal(history.released_at.getTime(), released.hold_until.getTime());
    assert.equal(history.relist_available_at.getTime() - history.released_at.getTime(),
      environment.values.OWNLINE_RESALE_COOLDOWN_DAYS * DAY);
    await rejects(catalog.numberOffer(fixtures.shopId, fixtures.numbers.lifecycle.id), 'NUMBER_NOT_FOUND', 404);

    await assert.rejects(db.query(`UPDATE ownline_number_releases SET relisted_at=now(),relisted_by=$2,relist_reason='integration'
      WHERE number_id=$1 AND relisted_at IS NULL`, [fixtures.numbers.lifecycle.id, fixtures.adminId]),
    (error: unknown) => pgCode(error) === '23514');

    const { rowCount } = await db.query(`UPDATE ownline_number_releases SET relisted_at=relist_available_at,relisted_by=$2,relist_reason='integration'
      WHERE number_id=$1 AND relisted_at IS NULL`, [fixtures.numbers.lifecycle.id, fixtures.adminId]);
    assert.equal(rowCount, 1);
    const offer = ownlineNumberOfferSchema.parse(await catalog.numberOffer(fixtures.shopId, fixtures.numbers.lifecycle.id));
    assert.equal(offer.number.id, fixtures.numbers.lifecycle.id);
  });

  await test('OWC11 order and points views match the contract and paginate', async () => {
    const all = ownlineOrdersPageSchema.parse(await ordering.list(fixtures.buyerA, { limit: 100 }));
    assert.ok(all.items.length >= 5);
    const orderPattern = family.site === 'duplex' ? /^DX\d{10}$/ : /^OL\d{10}$/;
    assert.ok(all.items.every(item => orderPattern.test(item.orderNo)));
    assert.ok(all.items.some(item => item.kind === 'RENT'));
    assert.ok(all.items.some(item => item.kind === 'RENEW'));
    assert.equal(new Set(all.items.map(item => item.id)).size, all.items.length);
    assert.equal(new Set(all.items.map(item => item.orderNo)).size, all.items.length);

    const first = ownlineOrdersPageSchema.parse(await ordering.list(fixtures.buyerA, { limit: 1 }));
    assert.equal(first.items.length, 1);
    const cursor = required(first.nextCursor, 'a second order page is expected');
    const second = ownlineOrdersPageSchema.parse(await ordering.list(fixtures.buyerA, { limit: 1, cursor }));
    assert.notEqual(second.items[0]?.id, first.items[0]?.id);

    const firstOrder = required(rentOrderIds[0], 'a rent order id must be recorded');
    const detail = ownlineOrderSchema.parse(await ordering.detail(fixtures.buyerA, firstOrder));
    assert.equal(detail.id, firstOrder);
    assert.ok(detail.leaseId);
    const foreign = await db.query<{ id: string }>('SELECT id FROM orders WHERE user_id=$1 LIMIT 1', [fixtures.buyerB]);
    const foreignOrder = foreign.rows[0];
    if (foreignOrder) await rejects(ordering.detail(fixtures.buyerA, foreignOrder.id), 'ORDER_NOT_FOUND', 404);

    const points = ownlinePointsSchema.parse(await ordering.points(fixtures.buyerA, { limit: 100 }));
    assert.equal(points.balance, await available(db, fixtures.buyerA));
    assert.ok(points.items.some(item => item.kind === 'GRANT' && item.points > 0));
    assert.ok(points.items.some(item => item.kind === 'SPEND' && item.points < 0 && item.orderNo !== null));
    assert.equal(points.items.reduce((total, item) => total + item.points, 0), points.balance);
    const page = ownlinePointsSchema.parse(await ordering.points(fixtures.buyerA, { limit: 1 }));
    assert.equal(page.items.length, 1);
    const pointCursor = required(page.nextCursor, 'a second points page is expected');
    const next = ownlinePointsSchema.parse(await ordering.points(fixtures.buyerA, { limit: 1, cursor: pointCursor }));
    assert.notEqual(next.items[0]?.id, page.items[0]?.id);
  });

  await test('OWC12 leases list only the buyer owns', async () => {
    const list = ownlineLeasesSchema.parse(await leases.list(fixtures.buyerA));
    assert.ok(list.items.length >= 5);
    const other = ownlineLeasesSchema.parse(await leases.list(fixtures.buyerB));
    assert.ok(other.items.every(item => !list.items.some(own => own.id === item.id)));
    const owned = required(list.items[0], 'buyer A must own at least one lease');
    await rejects(leases.detail(fixtures.buyerB, owned.id), 'LEASE_NOT_FOUND', 404);
  });
  await test('OWC13 commerce fixture restores the seeded 30-day-only duration configuration', async () => {
    await db.query("UPDATE ownline_shop_plans SET active=false,updated_at=now() WHERE shop_id=$1 AND days=7", [fixtures.shopId]);
    await db.query('UPDATE ownline_plan_durations SET enabled=false,updated_at=now() WHERE days=7');
  });
}
