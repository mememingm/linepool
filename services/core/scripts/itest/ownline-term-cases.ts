import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Database } from '../../src/database.js';
import type { Environment } from '../../src/environment.js';
import { ApiFailure } from '../../src/http.js';
import { creditPoints, lockPointAccount } from '../../src/points-wallet.js';
import { OwnlineAgentRevenueService } from '../../src/ownline/agent-revenue.js';
import { OwnlineCatalog } from '../../src/ownline/catalog.js';
import { availableNumbersSql } from '../../src/ownline/commerce-common.js';
import { OwnlineHolds } from '../../src/ownline/holds.js';
import { OwnlineOrdering } from '../../src/ownline/ordering.js';
import type { OwnlineShops } from '../../src/ownline/shops.js';
import { loadTermPricing, refillPool } from '../../src/ownline/term-pricing.js';

type Base = { shopId: string; connectionId: string; provider: string };
const DAY = 86_400_000;

function code(error: unknown) {
  if (!(error instanceof ApiFailure)) return undefined;
  const body = error.getResponse() as { error?: { code?: string } };
  return body.error?.code;
}

async function base(db: Database): Promise<Base> {
  await db.query(`INSERT INTO regions(id,name,english,prefix,area) VALUES('us','United States','United States','+1','North America')
    ON CONFLICT(id) DO NOTHING`);
  const { rows: [shop] } = await db.query<{ id: string; connection_id: string; provider: string }>(`SELECT s.id,s.connection_id,a.provider
    FROM shops s JOIN upstream_accounts a ON a.id=s.connection_id
    WHERE s.site_id='ownline' AND s.kind='OFFICIAL' AND s.status='ACTIVE' ORDER BY s.created_at,s.id LIMIT 1`);
  assert.ok(shop, 'seeded active official OwnLine shop is required');
  await db.query(`INSERT INTO ownline_plan_durations(days,enabled,sort_order) VALUES(30,true,1)
    ON CONFLICT(days) DO UPDATE SET enabled=true,updated_at=now()`);
  await db.query(`INSERT INTO ownline_shop_plans(shop_id,days,points_price) VALUES($1,30,699)
    ON CONFLICT(shop_id,days) DO UPDATE SET active=true,points_price=699,version=ownline_shop_plans.version+1`, [shop.id]);
  return { shopId: shop.id, connectionId: shop.connection_id, provider: shop.provider };
}

async function buyer(db: Database, label: string) {
  const id = randomUUID();
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind)
      VALUES($1,$2,'itest-no-login',$3,'USER','ACTIVE','LOCAL')`, [id, `ownline-term-${label}-${id}@example.invalid`, `Term ${label}`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [id]);
    await creditPoints(client, await lockPointAccount(client, id), {
      points: 10_000, type: 'SEED_CREDIT', businessId: `ownline-term-funding:${id}`, description: 'OwnLine term fixture funding',
    });
  });
  return id;
}

/** A number of the official connection whose PC period ends `days` (fractional) from now; `null` leaves no listing row. */
async function number(db: Database, shop: Base, days: number, listed: boolean | null = true) {
  const id = randomUUID();
  const phone = `+1305${randomInt(2, 10)}${randomInt(0, 1_000_000).toString().padStart(6, '0')}`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities)
      VALUES($1,'us',$2,$3,'ONLINE',now()+$4::float*interval '1 day',ARRAY['NUMBER_LEASE'])`, [id, phone, shop.connectionId, days]);
    await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
      VALUES($1,$2,$3,NULL)`, [shop.provider, `itest-ownline-term:${id}`, id]);
    if (listed !== null) {
      await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
        SELECT $1,$2,$3,created_by FROM shops WHERE id=$2`, [id, shop.shopId, listed]);
    }
  });
  return { id, phone };
}

async function withPricing(db: Database, shop: Base, poolSize: number | null, run: () => Promise<void>) {
  await db.query('INSERT INTO ownline_shop_term_pricing(shop_id,min_list_days,pool_size) VALUES($1,3,$2)', [shop.shopId, poolSize]);
  await db.query(`INSERT INTO ownline_shop_term_tiers(shop_id,max_days,points_price) VALUES($1,10,199),($1,20,399),($1,30,549)`, [shop.shopId]);
  try { await run(); } finally {
    await db.query('DELETE FROM ownline_shop_term_tiers WHERE shop_id=$1', [shop.shopId]);
    await db.query('DELETE FROM ownline_shop_term_pricing WHERE shop_id=$1', [shop.shopId]);
  }
}

export async function runOwnlineTermTests(db: Database, environment: Environment): Promise<void> {
  await test('OWT1 PC-aligned shop sells remaining PC days by tier, optionally plus a plan, never past the PC period', async () => {
    const shop = await base(db);
    await withPricing(db, shop, null, async () => {
      const eight = await number(db, shop, 8.5);
      const holds = new OwnlineHolds(db, environment);
      const ordering = new OwnlineOrdering(db, environment);
      const owner = await buyer(db, 'first');
      const hold = await holds.create(owner, shop.shopId, eight.id);
      const first = hold.plans.find(plan => plan.addDays === 0);
      const plus = hold.plans.find(plan => plan.addDays === 30);
      assert.deepEqual([first?.firstDays, first?.days, first?.points], [8, 8, 199]);
      assert.deepEqual([plus?.days, plus?.points], [38, 199 + 699]);
      await assert.rejects(ordering.rent(owner, shop.shopId, { holdId: hold.id, planDays: 9, quoteVersion: first!.quoteVersion }, randomUUID()),
        error => code(error) === 'PRICE_CHANGED');
      const order = await ordering.rent(owner, shop.shopId, { holdId: hold.id, planDays: 8, quoteVersion: first!.quoteVersion }, randomUUID());
      assert.equal(order.points, 199);
      const { rows: [lease] } = await db.query<{ expires_at: Date; resource_expires_at: Date }>(`SELECT l.expires_at,n.resource_expires_at
        FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id WHERE l.id=$1`, [order.leaseId]);
      assert.ok(lease!.expires_at <= lease!.resource_expires_at, 'the first period ends inside the PC period');
      assert.ok(Math.abs(lease!.expires_at.getTime() - Date.now() - 8 * DAY) < 60_000);
      const { rows: [terms] } = await db.query<{ first_days: number; first_points: number; add_days: number }>(
        'SELECT first_days,first_points,add_days FROM ownline_order_terms WHERE order_id=$1', [order.id]);
      assert.deepEqual(terms, { first_days: 8, first_points: 199, add_days: 0 });

      const longer = await number(db, shop, 15.2);
      const second = await buyer(db, 'plus');
      const hold2 = await holds.create(second, shop.shopId, longer.id);
      const option = hold2.plans.find(plan => plan.addDays === 30)!;
      assert.deepEqual([option.firstDays, option.points], [15, 399 + 699]);
      const order2 = await ordering.rent(second, shop.shopId, { holdId: hold2.id, planDays: 45, quoteVersion: option.quoteVersion }, randomUUID());
      assert.equal(order2.points, 1098);
      const { rows: [terms2] } = await db.query<{ first_points: number; add_days: number; add_points: number }>(
        'SELECT first_points,add_days,add_points FROM ownline_order_terms WHERE order_id=$1', [order2.id]);
      assert.deepEqual(terms2, { first_points: 399, add_days: 30, add_points: 699 });

      // Revenue lists the +30 rental as one to renew on PinClode, and counts both orders as cash.
      const shops = { requireAgentShop: async () => ({ shopId: shop.shopId }) } as unknown as OwnlineShops;
      const revenue = await new OwnlineAgentRevenueService(db, environment, shops).revenue({ id: owner } as never, 7);
      assert.ok(revenue.pcRenewals.some(row => row.leaseId === order2.leaseId));
      assert.ok(!revenue.pcRenewals.some(row => row.leaseId === order.leaseId));
      assert.ok(revenue.byKind.RENT.orders >= 2 && revenue.byKind.RENT.cash >= 199 + 1098);
      assert.equal(revenue.daily.length, 7);
    });
  });

  await test('OWT2 numbers under the minimum days leave the catalog and the pool refills only up to its size', async () => {
    const shop = await base(db);
    await withPricing(db, shop, null, async () => {
      const short = await number(db, shop, 2.5);
      const catalog = new OwnlineCatalog(db, environment);
      await assert.rejects(catalog.numberOffer(shop.shopId, short.id), error => code(error) === 'NUMBER_NOT_FOUND');
      const ok = await number(db, shop, 25.5);
      const offer = await catalog.numberOffer(shop.shopId, ok.id);
      assert.deepEqual([offer.number.firstDays, offer.number.fromPoints], [25, 549]);
      const summary = await catalog.summary(shop.shopId);
      assert.deepEqual(summary.tiers?.map(tier => [tier.minDays, tier.maxDays, tier.points]), [[3, 10, 199], [11, 20, 399], [21, 30, 549]]);

      const delisted = await number(db, shop, 12.5, false);
      const fresh = await number(db, shop, 20.5, null);
      const pricing = (await loadTermPricing(db, shop.shopId))!;
      const { rows: [before] } = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM (${availableNumbersSql()}) a`, [shop.shopId]);
      assert.equal(await refillPool(db, pricing, before!.count), 0, 'no pool size means no refill');
      const listed = await refillPool(db, { ...pricing, poolSize: before!.count + 1 }, before!.count);
      assert.equal(listed, 1);
      const { rows: [after] } = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM (${availableNumbersSql()}) a`, [shop.shopId]);
      assert.equal(after!.count, before!.count + 1);
      const { rows: rows } = await db.query<{ number_id: string; listed: boolean }>(`SELECT number_id,listed
        FROM ownline_number_listings WHERE shop_id=$1 AND number_id=ANY($2::uuid[])`,
      [shop.shopId, [delisted.id, fresh.id]]);
      assert.deepEqual(rows.sort((a, b) => a.number_id.localeCompare(b.number_id)),
        [{ number_id: fresh.id, listed: true }, { number_id: delisted.id, listed: false }].sort((a, b) => a.number_id.localeCompare(b.number_id)),
        'an explicit delist is never reversed by automatic refill');
    });
  });
}
