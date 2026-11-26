import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ownlinePointsSchema } from '@linepool/contracts/ownline';
import { Database } from '../../src/database.js';
import { Environment } from '../../src/environment.js';
import { adjustPoints, creditPoints, lockPointAccount } from '../../src/points-wallet.js';
import { creditBonus } from '../../src/ownline/funding.js';
import { OwnlineHolds } from '../../src/ownline/holds.js';
import { OwnlineOrdering } from '../../src/ownline/ordering.js';
import { OwnlineReferrals } from '../../src/ownline/referral.js';

type Shop = { shopId: string; connectionId: string; provider: string };

async function officialShop(db: Database): Promise<Shop> {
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
  return { shopId: shop.shop_id, connectionId: shop.connection_id, provider: shop.provider };
}

async function buyer(db: Database, cash: number, name = 'Referral buyer', shopId: string | null = null) {
  const id = randomUUID();
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind,shop_id)
      VALUES($1,$2,'itest-no-login',$3,'USER','ACTIVE','LOCAL',$4)`, [id, `ownline-ref-${id}@example.invalid`, name, shopId]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [id]);
    if (cash > 0) await creditPoints(client, await lockPointAccount(client, id), {
      points: cash, type: 'SEED_CREDIT', businessId: `ownline-ref-funding:${id}`, description: 'OwnLine referral fixture funding' });
  });
  return id;
}

async function bonus(db: Database, userId: string, points: number) {
  await db.transaction(async client => creditBonus(client, await lockPointAccount(client, userId), {
    points, businessId: `ownline-ref-bonus:${randomUUID()}`, description: 'fixture bonus', payload: { points } }));
}

async function number(db: Database, shop: Shop) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = randomUUID();
    const phone = `+1213${randomInt(2, 10)}${randomInt(0, 1_000_000).toString().padStart(6, '0')}`;
    try {
      await db.transaction(async client => {
        await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities)
          VALUES($1,'us',$2,$3,'ONLINE',now()+interval '365 days',ARRAY['NUMBER_LEASE'])`, [id, phone, shop.connectionId]);
        await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
          VALUES($1,$2,$3,NULL)`, [shop.provider, `itest-ownline-ref:${id}`, id]);
        await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
          SELECT $1,$2,true,created_by FROM shops WHERE id=$2`, [id, shop.shopId]);
      });
      return id;
    } catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== '23505') throw error;
    }
  }
  throw new Error('Could not allocate an OwnLine referral fixture number');
}

async function rent(db: Database, environment: Environment, shop: Shop, userId: string) {
  const lock = await new OwnlineHolds(db, environment).create(userId, shop.shopId, await number(db, shop));
  const { rows: [plan] } = await db.query<{ version: number }>(
    'SELECT version FROM ownline_shop_plans WHERE shop_id=$1 AND days=7 AND active', [shop.shopId]);
  assert.ok(plan);
  return new OwnlineOrdering(db, environment).rent(userId, shop.shopId, { holdId: lock.id, planDays: 7, quoteVersion: plan.version }, randomUUID());
}

async function wallet(db: Database, userId: string) {
  const { rows: [row] } = await db.query<{ available: number; bonus: number }>(`SELECT a.available_points AS available,
    COALESCE(b.bonus_points,0) AS bonus FROM point_accounts a LEFT JOIN ownline_bonus_balances b ON b.account_id=a.id WHERE a.user_id=$1`, [userId]);
  assert.ok(row);
  return row;
}

async function funding(db: Database, orderId: string) {
  const { rows: [row] } = await db.query<{ bonus_points: number; cash_points: number }>(
    'SELECT bonus_points,cash_points FROM ownline_order_funding WHERE order_id=$1', [orderId]);
  assert.ok(row, 'every OwnLine order records its funding split');
  return row;
}

/** The same configuration with a different referral settlement delay. */
function withSettleDays(base: Environment, days: number): Environment {
  return Object.assign(Object.create(Object.getPrototypeOf(base) as object) as Environment, base,
    { values: { ...base.values, OWNLINE_REFERRAL_SETTLE_DAYS: days } });
}

/** 067 USD wallet: bonus-first spending, funding split and 6% referral rewards. */
export async function runOwnlineReferralTests(db: Database, live: Environment): Promise<void> {
  const shop = await officialShop(db);
  // Production pays referrals at once (OWNLINE_REFERRAL_SETTLE_DAYS=0, 2026-11-18). OWR1-OWR4 pin a 7-day delay so the
  // pending / settle / revoke path keeps its coverage; OWR5 checks the immediate payout the site actually runs.
  const environment = withSettleDays(live, 7);
  const referrals = new OwnlineReferrals(db, environment);

  await test('OWR1 orders spend bonus before cash and record the split', async () => {
    const userId = await buyer(db, 1000);
    await bonus(db, userId, 50);
    assert.deepEqual(await wallet(db, userId), { available: 1050, bonus: 50 });
    const first = await rent(db, environment, shop, userId);
    assert.deepEqual(await funding(db, first.id), { bonus_points: 50, cash_points: 20 });
    assert.deepEqual(await wallet(db, userId), { available: 980, bonus: 0 });
    const second = await rent(db, environment, shop, userId);
    assert.deepEqual(await funding(db, second.id), { bonus_points: 0, cash_points: 70 });
    const points = ownlinePointsSchema.parse(await new OwnlineOrdering(db, environment).points(userId, { limit: 50 }));
    assert.equal(points.balance, 910);
    assert.equal(points.bonus, 0);
  });

  await test('OWR2 a bound friend\'s cash order pays the inviter 6% as bonus after settlement', async () => {
    const inviter = await buyer(db, 0, 'Inviter');
    const invitee = await buyer(db, 1000, '张三');
    const overview = await referrals.overview(inviter);
    assert.equal(overview.rule.ratePercent, 6);
    assert.match(overview.code, /^[A-Z0-9]{8}$/);
    assert.equal((await referrals.overview(inviter)).code, overview.code, 'the code is stable');
    assert.equal(await referrals.bind(invitee, overview.code), true);
    assert.equal(await referrals.bind(invitee, overview.code), false, 'a binding is written once');

    const order = await rent(db, environment, shop, invitee);
    const { rows: [reward] } = await db.query<{ id: string; points: number; order_points: number; status: string }>(
      'SELECT id,points,order_points,status FROM ownline_referral_rewards WHERE order_id=$1', [order.id]);
    assert.deepEqual({ points: reward?.points, order_points: reward?.order_points, status: reward?.status }, { points: 4, order_points: 70, status: 'PENDING' });
    assert.equal((await referrals.overview(inviter)).stats.pending, 4);

    await referrals.settleDue();
    assert.deepEqual(await wallet(db, inviter), { available: 0, bonus: 0 }, 'not credited before settle_at');
    await db.query("UPDATE ownline_referral_rewards SET settle_at=now()-interval '1 minute' WHERE id=$1", [reward!.id]);
    const settled = await referrals.settleDue();
    assert.ok(settled.granted >= 1);
    assert.deepEqual(await wallet(db, inviter), { available: 4, bonus: 4 });
    await referrals.settleDue();
    assert.deepEqual(await wallet(db, inviter), { available: 4, bonus: 4 }, 'a granted reward is credited once');

    const stats = (await referrals.overview(inviter)).stats;
    assert.deepEqual(stats, { invited: 1, ordered: 1, earned: 4, pending: 0 });
    const friends = await referrals.friends(inviter, { limit: 10 });
    assert.equal(friends.items[0]?.name, '张**');
    assert.equal(friends.items[0]?.earnedPoints, 4);
    const rewards = await referrals.rewards(inviter, { limit: 10 });
    assert.equal(rewards.items[0]?.status, 'GRANTED');
    const points = ownlinePointsSchema.parse(await new OwnlineOrdering(db, environment).points(inviter, { limit: 10 }));
    assert.equal(points.items[0]?.kind, 'REFERRAL');
    assert.equal(points.bonus, 4);
  });

  await test('OWR3 self-invites, shop buyers and buyers with orders cannot be bound', async () => {
    const inviter = await buyer(db, 1000, 'Inviter three');
    const { code } = await referrals.overview(inviter);
    assert.equal(await referrals.bind(inviter, code), false);
    const { rows: [agentShop] } = await db.query<{ id: string }>("SELECT id FROM shops WHERE site_id='ownline' AND kind<>'OFFICIAL' LIMIT 1");
    if (agentShop) assert.equal(await referrals.bind(await buyer(db, 0, 'Shop buyer', agentShop.id), code), false);
    const veteran = await buyer(db, 1000, 'Veteran');
    await rent(db, environment, shop, veteran);
    assert.equal(await referrals.bind(veteran, code), false);
    assert.equal(await referrals.bind(await buyer(db, 0), 'NOPE0000'), false);
  });

  await test('OWR4 bonus-paid orders earn no reward and revoked orders are not paid', async () => {
    const inviter = await buyer(db, 0, 'Inviter four');
    const { code } = await referrals.overview(inviter);
    const bonusOnly = await buyer(db, 0, 'Bonus friend');
    assert.equal(await referrals.bind(bonusOnly, code), true);
    await bonus(db, bonusOnly, 100);
    const free = await rent(db, environment, shop, bonusOnly);
    assert.deepEqual(await funding(db, free.id), { bonus_points: 70, cash_points: 0 });
    const { rowCount } = await db.query('SELECT 1 FROM ownline_referral_rewards WHERE order_id=$1', [free.id]);
    assert.equal(rowCount, 0);

    const payer = await buyer(db, 1000, 'Paying friend');
    assert.equal(await referrals.bind(payer, code), true);
    const paid = await rent(db, environment, shop, payer);
    await db.query("UPDATE orders SET fulfillment_status='FAILED',completed_at=NULL WHERE id=$1", [paid.id]);
    await db.query("UPDATE ownline_referral_rewards SET settle_at=now()-interval '1 minute' WHERE order_id=$1", [paid.id]);
    await referrals.settleDue();
    const { rows: [revoked] } = await db.query<{ status: string }>('SELECT status FROM ownline_referral_rewards WHERE order_id=$1', [paid.id]);
    assert.equal(revoked?.status, 'REVOKED');
    assert.deepEqual(await wallet(db, inviter), { available: 0, bonus: 0 });
  });

  await test('OWR5 a direct deduction clamps bonus to the remaining balance', async () => {
    const userId = await buyer(db, 0, 'Clamp');
    await bonus(db, userId, 100);
    await db.transaction(async client => adjustPoints(client, await lockPointAccount(client, userId), {
      delta: -60, businessId: `ownline-ref-deduct:${userId}`, description: 'fixture deduction', payload: { delta: -60 } }));
    assert.deepEqual(await wallet(db, userId), { available: 40, bonus: 40 });
  });
  await test('OWR5 with no settlement delay the inviter is paid as soon as the friend order completes', async () => {
    const immediate = withSettleDays(live, 0);
    const inviter = await buyer(db, 0, 'Inviter five');
    const invitee = await buyer(db, 1000, 'Instant friend');
    const { code } = await new OwnlineReferrals(db, immediate).overview(inviter);
    assert.equal(await new OwnlineReferrals(db, immediate).bind(invitee, code), true);
    const order = await rent(db, immediate, shop, invitee);
    const { rows: [reward] } = await db.query<{ status: string; points: number }>('SELECT status,points FROM ownline_referral_rewards WHERE order_id=$1', [order.id]);
    assert.deepEqual({ status: reward?.status, points: reward?.points }, { status: 'GRANTED', points: 4 });
    assert.deepEqual(await wallet(db, inviter), { available: 4, bonus: 4 });
  });

}
