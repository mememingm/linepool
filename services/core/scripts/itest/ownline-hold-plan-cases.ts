import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Database } from '../../src/database.js';
import { Environment } from '../../src/environment.js';
import { ApiFailure } from '../../src/http.js';
import { creditPoints, lockPointAccount } from '../../src/points-wallet.js';
import { OwnlineCatalog } from '../../src/ownline/catalog.js';
import { OwnlineAdmin } from '../../src/ownline/admin.js';
import { OwnlineDelivery, deliverSafely } from '../../src/ownline/delivery.js';
import { OwnlineForwarding } from '../../src/ownline/forwarding.js';
import { OwnlineMessaging } from '../../src/ownline/message-controller.js';
import { OwnlineHolds } from '../../src/ownline/holds.js';
import { OwnlineLeases } from '../../src/ownline/leases.js';
import { OwnlineMaintenance } from '../../src/ownline/maintenance.js';
import { OwnlineOrdering } from '../../src/ownline/ordering.js';
const DAY = 86_400_000;


type BaseFixture = { shopId: string; connectionId: string; provider: string; buyerId: string };
type NumberFixture = { id: string; number: string };

function apiCode(error: unknown): string | undefined {
  if (!(error instanceof ApiFailure)) return undefined;
  const body = error.getResponse();
  if (!body || typeof body !== 'object' || !('error' in body)) return undefined;
  const detail = body.error;
  return detail && typeof detail === 'object' && 'code' in detail && typeof detail.code === 'string' ? detail.code : undefined;
}

function expectCode(code: string) {
  return (error: unknown) => {
    assert.equal(apiCode(error), code);
    return true;
  };
}

async function fixture(db: Database): Promise<BaseFixture> {
  await db.query(`INSERT INTO regions(id,name,english,prefix,area) VALUES('us','United States','United States','+1','North America')
    ON CONFLICT(id) DO NOTHING`);
  const { rows: [shop] } = await db.query<{ shop_id: string; connection_id: string; provider: string }>(`SELECT s.id AS shop_id,s.connection_id,a.provider
    FROM shops s JOIN upstream_accounts a ON a.id=s.connection_id
    WHERE s.site_id='ownline' AND s.kind='OFFICIAL' AND s.status='ACTIVE' ORDER BY s.created_at LIMIT 1`);
  assert.ok(shop, 'seeded active official OwnLine shop is required');
  await db.query(`INSERT INTO ownline_plan_durations(days,enabled,sort_order) VALUES(7,true,-1)
    ON CONFLICT(days) DO UPDATE SET enabled=true,updated_at=now()`);
  await db.query(`INSERT INTO ownline_shop_plans(shop_id,days,points_price) VALUES($1,7,70)
    ON CONFLICT(shop_id,days) DO UPDATE SET active=true`, [shop.shop_id]);
  await db.query(`INSERT INTO ownline_hold_durations(days,enabled) VALUES(30,true),(90,true)
    ON CONFLICT(days) DO UPDATE SET enabled=true,updated_at=now()`);
  await db.query(`INSERT INTO ownline_shop_hold_plans(shop_id,days,points_price) VALUES($1,30,60),($1,90,150)
    ON CONFLICT(shop_id,days) DO UPDATE SET active=true`, [shop.shop_id]);

  const buyerId = randomUUID();
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind)
      VALUES($1,$2,'itest-no-login','OwnLine hold-plan buyer','USER','ACTIVE','LOCAL')`,
    [buyerId, `ownline-hold-${buyerId}@example.invalid`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [buyerId]);
    await creditPoints(client, await lockPointAccount(client, buyerId), {
      points: 50_000, type: 'SEED_CREDIT', businessId: `ownline-hold-funding:${buyerId}`, description: 'OwnLine hold-plan fixture funding',
    });
  });
  return { shopId: shop.shop_id, connectionId: shop.connection_id, provider: shop.provider, buyerId };
}

async function number(db: Database, base: BaseFixture, pcDays = 365): Promise<NumberFixture> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = randomUUID();
    const phone = `+1213${randomInt(2, 10)}${randomInt(0, 1_000_000).toString().padStart(6, '0')}`;
    try {
      await db.transaction(async client => {
        await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities)
          VALUES($1,'us',$2,$3,'ONLINE',now()+$4::int*interval '1 day',ARRAY['NUMBER_LEASE'])`, [id, phone, base.connectionId, pcDays]);
        await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
          VALUES($1,$2,$3,NULL)`, [base.provider, `itest-ownline-hold:${id}`, id]);
        await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
          SELECT $1,$2,true,created_by FROM shops WHERE id=$2`, [id, base.shopId]);
      });
      return { id, number: phone };
    } catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== '23505') throw error;
    }
  }
  throw new Error('Could not allocate an OwnLine hold-plan fixture number');
}

async function lease(db: Database, environment: Environment, base: BaseFixture, pcDays = 365) {
  const fixtureNumber = await number(db, base, pcDays);
  const holds = new OwnlineHolds(db, environment);
  const ordering = new OwnlineOrdering(db, environment);
  const lock = await holds.create(base.buyerId, base.shopId, fixtureNumber.id);
  const { rows: [plan] } = await db.query<{ version: number }>(
    'SELECT version FROM ownline_shop_plans WHERE shop_id=$1 AND days=7 AND active', [base.shopId]);
  assert.ok(plan);
  const order = await ordering.rent(base.buyerId, base.shopId,
    { holdId: lock.id, planDays: 7, quoteVersion: plan.version }, randomUUID());
  assert.ok(order.leaseId);
  return { leaseId: order.leaseId, number: fixtureNumber, orderId: order.id };
}

async function holdPlanQuote(db: Database, environment: Environment, userId: string, leaseId: string, days: number) {
  const hold = await new OwnlineLeases(db, environment).holdOptions(userId, leaseId);
  const plan = hold.options.find(option => option.days === days);
  assert.ok(plan, `${days}-day hold option must be available`);
  return { planDays: days, quoteVersion: plan.quoteVersion, points: plan.points };
}

async function balance(db: Database, userId: string) {
  const { rows: [account] } = await db.query<{ available_points: number }>(
    'SELECT available_points FROM point_accounts WHERE user_id=$1', [userId]);
  assert.ok(account);
  return account.available_points;
}

async function periodCount(db: Database, leaseId: string) {
  const { rows: [row] } = await db.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM ownline_lease_periods WHERE lease_id=$1', [leaseId]);
  return row!.count;
}

async function makeHeld(db: Database, leaseId: string) {
  await db.query(`WITH bounds AS (SELECT ends_at FROM ownline_lease_periods WHERE lease_id=$1 ORDER BY ends_at DESC LIMIT 1)
    UPDATE ownline_lease_periods p SET starts_at=now()-interval '9 days',ends_at=now()-interval '2 days'
    FROM bounds WHERE p.lease_id=$1 AND p.ends_at=bounds.ends_at`, [leaseId]);
  await db.query(`UPDATE ownline_leases SET started_at=now()-interval '9 days',expires_at=now()-interval '2 days',
    hold_until=now()+interval '5 days',status='HELD',updated_at=now() WHERE id=$1`, [leaseId]);
}

/** T2.5 hold-extension integration scenarios run against the disposable OwnLine database. */
export async function runOwnlineHoldPlanTests(db: Database, environment: Environment): Promise<void> {
  await test('OWH1 ACTIVE and unexpired HELD leases can extend hold; RELEASED leases cannot', async () => {
    const activeBase = await fixture(db);
    const active = await lease(db, environment, activeBase);
    const ordering = new OwnlineOrdering(db, environment);
    const quote = await holdPlanQuote(db, environment, activeBase.buyerId, active.leaseId, 30);
    const extended = await ordering.extendHold(activeBase.buyerId, active.leaseId, quote, randomUUID());
    assert.equal(extended.kind, 'HOLD_EXTEND');

    const heldBase = await fixture(db);
    const held = await lease(db, environment, heldBase);
    await makeHeld(db, held.leaseId);
    const heldQuote = await holdPlanQuote(db, environment, heldBase.buyerId, held.leaseId, 30);
    const heldExtended = await new OwnlineOrdering(db, environment).extendHold(
      heldBase.buyerId, held.leaseId, heldQuote, randomUUID());
    assert.equal(heldExtended.kind, 'HOLD_EXTEND');

    await db.query(`UPDATE ownline_leases SET status='RELEASED',released_at=now(),updated_at=now() WHERE id=$1`, [active.leaseId]);
    await assert.rejects(new OwnlineOrdering(db, environment).extendHold(
      activeBase.buyerId, active.leaseId, quote, randomUUID()), expectCode('LEASE_NOT_HOLDABLE'));
  });

  await test('OWH2 hold extension enforces max days, current quote version, and idempotent charging', async () => {
    const base = await fixture(db);
    const rented = await lease(db, environment, base);
    const ordering = new OwnlineOrdering(db, environment);
    const quote = await holdPlanQuote(db, environment, base.buyerId, rented.leaseId, 30);
    const before = await balance(db, base.buyerId);
    const key = `hold-once-${randomUUID()}`;
    const first = await ordering.extendHold(base.buyerId, rented.leaseId, quote, key);
    const replay = await ordering.extendHold(base.buyerId, rented.leaseId, quote, key);
    assert.equal(replay.id, first.id, 'the idempotency key replays the original hold order');
    assert.equal(await balance(db, base.buyerId), before - quote.points);
    const { rows: [orders] } = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM orders
      WHERE user_id=$1 AND product_type='OWNLINE' AND operation_kind='HOLD_EXTEND'`, [base.buyerId]);
    assert.equal(orders?.count, 1);

    const adminOrders = await new OwnlineAdmin(db, environment).orders({ kind: 'HOLD_EXTEND', limit: 100 });
    const purchase = adminOrders.items.find(item => item.id === first.id);
    assert.ok(purchase, 'administrative order history includes the hold purchase');
    const { rows: [snapshot] } = await db.query<{ lease_id: string; days: number; hold_until: Date }>(
      'SELECT lease_id,days,hold_until FROM ownline_order_hold_plans WHERE order_id=$1', [first.id]);
    assert.ok(snapshot);
    assert.deepEqual({ leaseId: purchase.leaseId, planDays: purchase.planDays, expiresAt: purchase.expiresAt },
      { leaseId: rented.leaseId, planDays: 30, expiresAt: snapshot.hold_until.toISOString() });
    assert.equal(snapshot.lease_id, rented.leaseId);
    assert.equal(snapshot.days, 30);
    const { rows: [entry] } = await db.query<{ description: string }>(
      `SELECT description FROM point_ledger WHERE reference_id=$1 AND type='ORDER_RESERVE'`, [first.id]);
    assert.ok(entry);
    assert.match(entry.description, /hold|保号/i);
    assert.match(entry.description, /30/);
    assert.ok(entry.description.includes(rented.number.number.slice(-4)));

    const stale = await holdPlanQuote(db, environment, base.buyerId, rented.leaseId, 30);
    try {
      await db.query(`UPDATE ownline_shop_hold_plans SET points_price=points_price+1,version=version+1,updated_at=now()
        WHERE shop_id=$1 AND days=30`, [base.shopId]);
      await assert.rejects(ordering.extendHold(base.buyerId, rented.leaseId,
        { planDays: 30, quoteVersion: stale.quoteVersion }, randomUUID()), expectCode('PRICE_CHANGED'));
    } finally {
      await db.query(`UPDATE ownline_shop_hold_plans SET points_price=$2,version=version+1,updated_at=now()
        WHERE shop_id=$1 AND days=30`, [base.shopId, stale.points]);
    }

    const cappedBase = await fixture(db);
    const capped = await lease(db, environment, cappedBase);
    const maxDays = environment.values.OWNLINE_HOLD_MAX_DAYS;
    assert.ok(maxDays > 30, 'configured hold maximum must permit the standard 30-day option');
    const cappedQuote = await holdPlanQuote(db, environment, cappedBase.buyerId, capped.leaseId, 30);
    await db.query(`UPDATE ownline_leases SET hold_until=expires_at+($2::int-20)*interval '24 hours' WHERE id=$1`, [capped.leaseId, maxDays]);
    await assert.rejects(new OwnlineOrdering(db, environment).extendHold(
      cappedBase.buyerId, capped.leaseId, cappedQuote, randomUUID()), expectCode('HOLD_LIMIT_EXCEEDED'));
  });

  await test('OWH3 renewing after a hold extension never shortens the extended hold_until', async () => {
    const base = await fixture(db);
    const rented = await lease(db, environment, base);
    const ordering = new OwnlineOrdering(db, environment);
    const extension = await ordering.extendHold(base.buyerId, rented.leaseId,
      await holdPlanQuote(db, environment, base.buyerId, rented.leaseId, 30), randomUUID());
    const { rows: [afterHold] } = await db.query<{ hold_until: Date }>(
      'SELECT hold_until FROM ownline_leases WHERE id=$1', [rented.leaseId]);
    assert.ok(afterHold);
    const { rows: [renewalPlan] } = await db.query<{ version: number }>(
      'SELECT version FROM ownline_shop_plans WHERE shop_id=$1 AND days=7 AND active', [base.shopId]);
    assert.ok(renewalPlan);
    const renewed = await ordering.renew(base.buyerId, rented.leaseId, { planDays: 7, quoteVersion: renewalPlan.version }, randomUUID());
    assert.equal(renewed.planDays, 7);
    const { rows: [afterRenewal] } = await db.query<{ hold_until: Date }>(
      'SELECT hold_until FROM ownline_leases WHERE id=$1', [rented.leaseId]);
    assert.ok(afterRenewal);
    assert.ok(afterRenewal.hold_until.getTime() >= afterHold.hold_until.getTime(),
      `renewal shortened hold after extension ${extension.id}`);
  });

  await test('OWH4 hold extension creates no paid period or buyer-visible held-period message', async () => {
    const base = await fixture(db);
    const rented = await lease(db, environment, base);
    await makeHeld(db, rented.leaseId);
    const beforePeriods = await periodCount(db, rented.leaseId);
    const quote = await holdPlanQuote(db, environment, base.buyerId, rented.leaseId, 30);
    await new OwnlineOrdering(db, environment).extendHold(base.buyerId, rented.leaseId, quote, randomUUID());
    assert.equal(await periodCount(db, rented.leaseId), beforePeriods);

    const { rows: [leaseRow] } = await db.query<{ number_id: string }>(
      'SELECT number_id FROM ownline_leases WHERE id=$1', [rented.leaseId]);
    assert.ok(leaseRow);
    const forwarding = new OwnlineForwarding(db, environment);
    const target = await forwarding.create(base.buyerId, base.shopId, {
      channel: 'EMAIL', destination: `hold-${randomUUID()}@example.invalid`, scope: 'ALL', contentMode: 'CODE_ONLY',
    });
    assert.ok(target.verification.mockCode);
    await forwarding.verify(base.buyerId, base.shopId, target.target.id, target.verification.mockCode);
    const receivedAt = new Date();
    const externalMessageId = `ownline-hold-window:${randomUUID()}`;
    const { rows: [account] } = await db.query<{ agent_id: string }>(
      'SELECT agent_id FROM upstream_accounts WHERE id=$1', [base.connectionId]);
    assert.ok(account);
    const { rows: [binding] } = await db.query<{ external_number_id: string; external_project_id: string | null }>(
      'SELECT external_number_id,external_project_id FROM provider_resource_bindings WHERE provider=$1 AND number_id=$2',
      [base.provider, leaseRow.number_id]);
    assert.ok(binding);
    await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
        external_number_id,external_project_id,connection_id,owner_agent_id,number_id,processing_status,
        normalized_payload,received_at,ingested_at)
      VALUES($1,$2,$3,$4,$5,$3,$6,$7,'CONNECTION_IMPORTED',$8::jsonb,$9,now())`,
    [base.provider, externalMessageId, base.connectionId, binding.external_number_id, binding.external_project_id,
      account.agent_id, leaseRow.number_id,
      JSON.stringify({ sender: 'OwnLine test', content: 'Held window message 123456', code: '123456', occurredAt: receivedAt.toISOString(),
        connectionId: base.connectionId, ownerAgentId: account.agent_id, upstreamAccountId: base.connectionId,
        phoneNumber: rented.number.number }), receivedAt]);
    const delivered = await db.transaction(client => deliverSafely(client, new OwnlineDelivery(environment), {
      provider: base.provider, externalMessageId, connectionId: base.connectionId,
      numberId: leaseRow.number_id, occurredAt: receivedAt, sender: 'OwnLine test', body: 'Held window message 123456',
    }));
    assert.equal(delivered?.outcome, 'NO_LEASE');
    assert.ok(delivered?.messageId, 'the out-of-period receipt remains stored for its number');
    const visible = await new OwnlineMessaging(db, environment).messages(base.buyerId, rented.leaseId, { limit: 20 });
    assert.ok(!visible.items.some(item => item.id === delivered.messageId));
    const { rows: [forwarded] } = await db.query<{ count: number }>(`SELECT count(*)::int AS count
      FROM ownline_forward_jobs job JOIN ownline_messages message ON message.id=job.message_id
      WHERE message.external_message_id=$1`, [externalMessageId]);
    assert.equal(forwarded?.count ?? 0, 0);
  });

  await test('OWH5 maintenance honors the extended hold deadline before releasing a lease', async () => {
    const base = await fixture(db);
    const rented = await lease(db, environment, base);
    await makeHeld(db, rented.leaseId);
    const extension = await new OwnlineOrdering(db, environment).extendHold(base.buyerId, rented.leaseId,
      await holdPlanQuote(db, environment, base.buyerId, rented.leaseId, 30), randomUUID());
    const { rows: [extended] } = await db.query<{ hold_until: Date }>(
      'SELECT hold_until FROM ownline_leases WHERE id=$1', [rented.leaseId]);
    assert.ok(extended && extended.hold_until > new Date(), `hold extension ${extension.id} must be in the future`);

    const maintenance = new OwnlineMaintenance(db, environment);
    await maintenance.tick();
    const { rows: [stillHeld] } = await db.query<{ status: string }>(
      'SELECT status FROM ownline_leases WHERE id=$1', [rented.leaseId]);
    assert.equal(stillHeld?.status, 'HELD');
    const { rows: [deadline] } = await db.query<{ hold_until: Date }>(
      `UPDATE ownline_leases SET hold_until=now()-interval '1 second' WHERE id=$1 RETURNING hold_until`, [rented.leaseId]);
    assert.ok(deadline);
    await maintenance.tick();
    const { rows: [released] } = await db.query<{ status: string; released_at: Date }>(
      'SELECT status,released_at FROM ownline_leases WHERE id=$1', [rented.leaseId]);
    assert.equal(released?.status, 'RELEASED');
    const { rows: [release] } = await db.query<{ released_at: Date }>(
      'SELECT released_at FROM ownline_number_releases WHERE lease_id=$1', [rented.leaseId]);
    assert.ok(release);
    assert.equal(release.released_at.getTime(), deadline.hold_until.getTime());
  });

  await test('OWH6 opening 90 days enables rent on unexpired PC resources and renewal, while closed plans reject rent', async () => {
    const base = await fixture(db);
    const { rows: [duration] } = await db.query<{ enabled: boolean }>(
      'SELECT enabled FROM ownline_plan_durations WHERE days=90');
    assert.ok(duration, '90-day duration row must be seeded');
    await db.query('INSERT INTO ownline_shop_plans(shop_id,days,points_price) VALUES($1,90,540) ON CONFLICT(shop_id,days) DO UPDATE SET active=true',
      [base.shopId]);
    const { rows: [plan90] } = await db.query<{ version: number }>(
      'SELECT version FROM ownline_shop_plans WHERE shop_id=$1 AND days=90 AND active', [base.shopId]);
    assert.ok(plan90);
    const longNumber = await number(db, base, 365);
    const insufficientNumber = await number(db, base, 20);
    const closedNumber = await number(db, base, 365);
    const catalog = new OwnlineCatalog(db, environment);
    const holds = new OwnlineHolds(db, environment);
    const ordering = new OwnlineOrdering(db, environment);

    try {
      await db.query('UPDATE ownline_plan_durations SET enabled=false,updated_at=now() WHERE days=90');
      const initiallyClosed = await catalog.numberOffer(base.shopId, closedNumber.id);
      assert.ok(!initiallyClosed.plans.some(plan => plan.days === 90), '90 days stays closed until enabled');
      const closedLock = await holds.create(base.buyerId, base.shopId, closedNumber.id);
      await assert.rejects(ordering.rent(base.buyerId, base.shopId,
        { holdId: closedLock.id, planDays: 90, quoteVersion: plan90.version }, randomUUID()), expectCode('PLAN_UNAVAILABLE'));
      await db.query('DELETE FROM ownline_number_locks WHERE id=$1', [closedLock.id]);
      await db.query('UPDATE ownline_plan_durations SET enabled=true,updated_at=now() WHERE days=90');
      const longOffer = await catalog.numberOffer(base.shopId, longNumber.id);
      const longPlan = longOffer.plans.find(plan => plan.days === 90);
      assert.ok(longPlan, 'an adequately covered number offers 90 days');
      const numberPage = await catalog.numbers(base.shopId, { area: '213', limit: 100 });
      const shortItem = numberPage.items.find(item => item.id === insufficientNumber.id);
      assert.ok(shortItem);
      assert.ok(shortItem.planDays.includes(90), 'an unexpired PC resource can sell the enabled 90-day plan');
      const shortOffer = await catalog.numberOffer(base.shopId, insufficientNumber.id);
      assert.ok(shortOffer.plans.some(plan => plan.days === 90), 'the offer follows the same non-expired resource rule');

      const longLock = await holds.create(base.buyerId, base.shopId, longNumber.id);
      const rented = await ordering.rent(base.buyerId, base.shopId,
        { holdId: longLock.id, planDays: 90, quoteVersion: longPlan.quoteVersion }, randomUUID());
      assert.equal(rented.planDays, 90);
      assert.ok(rented.leaseId);
      await db.query('UPDATE phone_numbers SET resource_expires_at=now()-interval \'1 day\' WHERE id=$1', [longNumber.id]);
      const { rows: [renewalPlan90] } = await db.query<{ version: number }>(
        'SELECT version FROM ownline_shop_plans WHERE shop_id=$1 AND days=90 AND active', [base.shopId]);
      assert.ok(renewalPlan90);
      const renewed90 = await ordering.renew(base.buyerId, rented.leaseId,
        { planDays: 90, quoteVersion: renewalPlan90.version }, randomUUID());
      assert.equal(renewed90.planDays, 90, '90-day renewal remains available when PC expiry is short');

      const shortLock = await holds.create(base.buyerId, base.shopId, insufficientNumber.id);
      const shortRented = await ordering.rent(base.buyerId, base.shopId,
        { holdId: shortLock.id, planDays: 90, quoteVersion: longPlan.quoteVersion }, randomUUID());
      assert.equal(shortRented.planDays, 90);
      assert.ok(shortRented.leaseId, 'an unexpired upstream number can complete a longer local rental');
      const mixedNumber = await number(db, base, 365);
      const mixedLock = await holds.create(base.buyerId, base.shopId, mixedNumber.id);
      const mixedRented = await ordering.rent(base.buyerId, base.shopId,
        { holdId: mixedLock.id, planDays: 90, quoteVersion: longPlan.quoteVersion }, randomUUID());
      assert.equal(mixedRented.planDays, 90);
      assert.ok(mixedRented.leaseId, 'the mixed-duration rental must create a lease');
      const { rows: [renewalPlan7] } = await db.query<{ version: number }>(
        'SELECT version FROM ownline_shop_plans WHERE shop_id=$1 AND days=7 AND active', [base.shopId]);
      assert.ok(renewalPlan7);
      const mixedRenewed = await ordering.renew(base.buyerId, mixedRented.leaseId,
        { planDays: 7, quoteVersion: renewalPlan7.version }, randomUUID());
      assert.equal(mixedRenewed.planDays, 7);

      const { rows: [periods] } = await db.query<{ first_start: Date; first_end: Date; second_start: Date; second_order_id: string }>(`SELECT first.starts_at AS first_start,first.ends_at AS first_end,
          second.starts_at AS second_start,second.order_id AS second_order_id
        FROM ownline_lease_periods first JOIN ownline_lease_periods second ON second.lease_id=first.lease_id AND second.order_id<>first.order_id
        WHERE first.lease_id=$1 ORDER BY first.starts_at LIMIT 1`, [mixedRented.leaseId]);
      assert.ok(periods, '90-day rental and 7-day renewal create adjacent paid periods');
      assert.equal(periods.second_start.getTime(), periods.first_end.getTime());
      const overlapStart = new Date(periods.first_start.getTime() + DAY);
      const overlapEnd = new Date(overlapStart.getTime() + 7 * DAY);
      await assert.rejects(db.query(`UPDATE ownline_lease_periods SET starts_at=$2,ends_at=$3 WHERE order_id=$1`,
        [periods.second_order_id, overlapStart, overlapEnd]), (error: unknown) => {
        assert.ok(error && typeof error === 'object' && 'code' in error);
        assert.equal(error.code, '23P01', 'paid-period EXCLUDE constraint rejects overlaps');
        return true;
      });
    } finally {
      await db.query('UPDATE ownline_plan_durations SET enabled=$2,updated_at=now() WHERE days=$1', [90, duration.enabled]);
    }
  });
}
