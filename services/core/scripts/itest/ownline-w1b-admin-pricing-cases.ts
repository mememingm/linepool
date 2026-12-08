import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ownlineOtpResponses, ownlineResponses, type OwnlineAgentPlan } from '@linepool/contracts/ownline';
import type { Database } from '../../src/database.js';
import type { Environment } from '../../src/environment.js';
import { offerPlans } from '../../src/ownline/term-pricing.js';
import { openOwnlineTestServer, ownlineFetch } from './ownline-test-server.js';

const ORIGIN = 'http://127.0.0.1:5198';
const PRICING = '/ownline/admin/official-pricing';
const OTP_ADMIN = '/ownline/admin/otp/platforms';

async function payload(response: Response): Promise<unknown> {
  const body = await response.json();
  assert.equal(response.status, 200, `${response.url}: ${JSON.stringify(body)}`);
  return body;
}

function thirtyDayPlan(plans: OwnlineAgentPlan[]) {
  const plan = plans.find(item => item.days === 30);
  assert.ok(plan, 'Expected the 30-day plan');
  return plan;
}

export async function runOwnlineW1bAdminPricingTests(db: Database, environment: Environment): Promise<void> {
  const server = await openOwnlineTestServer(db, environment, {
    admin: 'admin@ownline.local', buyer: 'buyer@ownline.local',
  });
  const admin = (path: string, input?: Parameters<typeof ownlineFetch>[4]) =>
    ownlineFetch(server.base, path, server.cookies.admin!, ORIGIN, input);
  const buyer = (path: string, input?: Parameters<typeof ownlineFetch>[4]) =>
    ownlineFetch(server.base, path, server.cookies.buyer!, ORIGIN, input);
  const publicGet = (path: string) => ownlineFetch(server.base, path, '', ORIGIN);

  try {
    await test('W1B1 official shop prices, buyer quotes, audit snapshots and admin boundaries over HTTP', async () => {
      const { rows: [shop] } = await db.query<{ id: string; connection_id: string; provider: string }>(`
        SELECT s.id,s.connection_id,a.provider FROM shops s JOIN upstream_accounts a ON a.id=s.connection_id
        WHERE s.site_id='ownline' AND s.kind='OFFICIAL' AND s.status='ACTIVE'`);
      assert.ok(shop, 'Expected an active official shop');
      const { rows: [agent] } = await db.query<{ id: string }>(`
        SELECT s.id FROM shops s JOIN ownline_shop_profiles p ON p.shop_id=s.id
        WHERE s.site_id='ownline' AND s.kind='AGENT' AND p.slug='lin-shop'`);
      assert.ok(agent, 'Expected the seeded white-label shop');
      const numberId = randomUUID();
      const phone = `+1305${randomInt(2, 10)}${randomInt(1_000_000).toString().padStart(6, '0')}`;
      const initialTerm = { minListDays: 3, poolSize: null, tiers: [{ maxDays: 20, points: 399 }, { maxDays: 30, points: 549 }] };
      const nextTerm = { minListDays: 4, poolSize: 12, tiers: [{ maxDays: 20, points: 429 }, { maxDays: 30, points: 579 }] };
      await db.transaction(async client => {
        await client.query(`INSERT INTO ownline_shop_term_pricing(shop_id,min_list_days,pool_size) VALUES($1,$2,$3)
          ON CONFLICT(shop_id) DO UPDATE SET min_list_days=EXCLUDED.min_list_days,pool_size=EXCLUDED.pool_size`,
        [shop.id, initialTerm.minListDays, initialTerm.poolSize]);
        await client.query('DELETE FROM ownline_shop_term_tiers WHERE shop_id=$1', [shop.id]);
        for (const tier of initialTerm.tiers) {
          await client.query('INSERT INTO ownline_shop_term_tiers(shop_id,max_days,points_price) VALUES($1,$2,$3)',
            [shop.id, tier.maxDays, tier.points]);
        }
        await client.query(`UPDATE ownline_shop_plans SET points_price=699,active=true WHERE shop_id=$1 AND days=30`, [shop.id]);
        await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities)
          VALUES($1,'us',$2,$3,'ONLINE',now()+interval '15 days 12 hours',ARRAY['NUMBER_LEASE'])`, [numberId, phone, shop.connection_id]);
        await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
          VALUES($1,$2,$3,NULL)`, [shop.provider, `itest-w1b:${numberId}`, numberId]);
        await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
          SELECT $1,id,true,created_by FROM shops WHERE id=$2`, [numberId, shop.id]);
      });

      const readPricing = async () => ownlineResponses.adminOfficialPricing.parse(await payload(await admin(PRICING))).data;
      const initial = await readPricing();
      const initialPlan = thirtyDayPlan(initial.plans);
      const initialHold = thirtyDayPlan(initial.holdPlans);
      assert.equal(initial.shopId, shop.id);
      assert.equal(initialPlan.points, 699);
      assert.ok(initialPlan.active && initialPlan.enabledByPlatform && initialPlan.version !== null);
      assert.ok(initial.termPricing);
      assert.deepEqual(initial.termPricing, { ...initialTerm, version: initial.termPricing.version });
      assert.equal(initial.durations.find(duration => duration.days === 30)?.enabled, true);
      const holds = `/ownline/admin/shops/${shop.id}/hold-plans`;
      assert.deepEqual(ownlineResponses.agentPlans.parse(await payload(await admin(holds))).data.items, initial.holdPlans);

      const planUpdate = { points: 799, active: true };
      const badShop = `?shopId=${agent.id}`;
      for (const [path, body] of [[PRICING, undefined], [`${PRICING}/plans/30`, planUpdate], [`${PRICING}/term-pricing`, nextTerm]] as const) {
        const input = body ? { method: 'PUT', body } : undefined;
        assert.equal((await buyer(path, input)).status, 403, `${path} must require an administrator`);
        const rejected = await admin(`${path}${badShop}`, input);
        assert.ok([403, 409].includes(rejected.status), `${path} must reject a white-label shop, received ${rejected.status}`);
      }
      assert.equal((await admin(`${PRICING}/plans/30`, { method: 'PUT', body: { ...planUpdate, shopId: agent.id } })).status, 409);
      for (const body of [
        { ...nextTerm, minListDays: 0 }, { ...nextTerm, minListDays: 31 },
        { ...nextTerm, poolSize: 0 }, { ...nextTerm, poolSize: 1.5 },
        { ...nextTerm, tiers: [nextTerm.tiers[1], nextTerm.tiers[0], nextTerm.tiers[1]] },
        { ...nextTerm, tiers: [nextTerm.tiers[0], { maxDays: 30, points: 0 }] },
      ]) {
        assert.equal((await admin(`${PRICING}/term-pricing`, { method: 'PUT', body })).status, 400, JSON.stringify(body));
      }
      assert.equal((await buyer(`${holds}/30`, { method: 'PUT', body: planUpdate })).status, 403);
      assert.equal((await admin(`/ownline/admin/shops/${agent.id}/hold-plans/30`, { method: 'PUT', body: planUpdate })).status, 409);
      assert.deepEqual(await readPricing(), initial, 'Rejected writes must leave official prices unchanged');

      const readOffer = async () => {
        const response = await publicGet(`/ownline/catalog/numbers/${numberId}`);
        const { data } = ownlineResponses.numberOffer.parse(await payload(response));
        assert.deepEqual(data.plans, await offerPlans(db, shop.id, numberId));
        const first = data.plans.find(plan => plan.addDays === 0);
        const extended = data.plans.find(plan => plan.addDays === 30);
        assert.ok(first && extended, 'Expected the first-period quote and the 30-day add-on');
        return { first, extended };
      };
      const readCatalog = async () => ownlineResponses.catalogSummary.parse(await payload(await publicGet('/ownline/catalog/summary'))).data;
      const initialOffer = await readOffer();
      assert.equal(initialOffer.first.points, 399);
      assert.equal(initialOffer.extended.points, 399 + 699);

      const afterPlan = ownlineResponses.adminOfficialPricing.parse(await payload(await admin(`${PRICING}/plans/30`, { method: 'PUT', body: planUpdate }))).data;
      const updatedPlan = thirtyDayPlan(afterPlan.plans);
      assert.equal(updatedPlan.points, planUpdate.points);
      assert.equal(updatedPlan.version, initialPlan.version + 1);
      assert.equal((await readCatalog()).plans.find(plan => plan.days === 30)?.points, planUpdate.points);
      const planOffer = await readOffer();
      assert.deepEqual(planOffer.first, initialOffer.first);
      assert.equal(planOffer.extended.points, 399 + 799);
      assert.ok(planOffer.extended.quoteVersion > initialOffer.extended.quoteVersion);

      const afterTerm = ownlineResponses.adminOfficialPricing.parse(await payload(await admin(`${PRICING}/term-pricing`, { method: 'PUT', body: nextTerm }))).data;
      assert.ok(afterTerm.termPricing);
      assert.deepEqual(afterTerm.termPricing, { ...nextTerm, version: initial.termPricing.version + 1 });
      assert.deepEqual((await readCatalog()).tiers, [{ minDays: 4, maxDays: 20, points: 429 }, { minDays: 21, maxDays: 30, points: 579 }]);
      const termOffer = await readOffer();
      assert.equal(termOffer.first.points, 429);
      assert.equal(termOffer.extended.points, 429 + 799);
      assert.ok(termOffer.first.quoteVersion > planOffer.first.quoteVersion);
      assert.ok(termOffer.extended.quoteVersion > planOffer.extended.quoteVersion);

      const holdUpdate = { points: initialHold.points === 301 ? 302 : 301, active: true };
      const savedHolds = ownlineResponses.agentPlans.parse(await payload(await admin(`${holds}/30`, { method: 'PUT', body: holdUpdate }))).data.items;
      assert.deepEqual(thirtyDayPlan(savedHolds), { ...initialHold, ...holdUpdate, version: (initialHold.version ?? 0) + 1 });
      const final = await readPricing();
      assert.deepEqual(final, { ...afterTerm, holdPlans: savedHolds });

      const { rows: audits } = await db.query<{ action: string; before_data: unknown; after_data: unknown }>(`
        SELECT DISTINCT ON (a.action) a.action,a.before_data,a.after_data FROM admin_audit a
        JOIN users u ON u.id=a.actor_id WHERE u.email='admin@ownline.local' AND a.target_id=$1
        AND a.action IN ('OWNLINE_OFFICIAL_SHOP_PLAN','OWNLINE_OFFICIAL_TERM_PRICING','OWNLINE_OFFICIAL_HOLD_PLAN')
        ORDER BY a.action,a.created_at DESC`, [shop.id]);
      const audit = (action: string, before: unknown, after: unknown) => {
        assert.deepEqual(audits.find(row => row.action === action), { action, before_data: before, after_data: after });
      };
      audit('OWNLINE_OFFICIAL_SHOP_PLAN', { days: 30, points: initialPlan.points, active: initialPlan.active, version: initialPlan.version },
        { days: 30, ...planUpdate, version: updatedPlan.version });
      audit('OWNLINE_OFFICIAL_TERM_PRICING', { shopId: shop.id, ...initial.termPricing }, { shopId: shop.id, ...afterTerm.termPricing });
      audit('OWNLINE_OFFICIAL_HOLD_PLAN', initialHold.version === null ? null : { days: 30, points: initialHold.points, active: initialHold.active, version: initialHold.version },
        { days: 30, ...holdUpdate, version: thirtyDayPlan(savedHolds).version });

      const holdDisabled = ownlineResponses.agentPlans.parse(await payload(await admin(`${holds}/30`, {
        method: 'PUT', body: { ...holdUpdate, active: false },
      }))).data.items;
      assert.deepEqual(thirtyDayPlan(holdDisabled), { ...thirtyDayPlan(savedHolds), active: false, version: (thirtyDayPlan(savedHolds).version ?? 0) + 1 });
      const poolDisabled = ownlineResponses.adminOfficialPricing.parse(await payload(await admin(`${PRICING}/term-pricing`, {
        method: 'PUT', body: { ...nextTerm, poolSize: null },
      }))).data;
      assert.deepEqual(poolDisabled.termPricing, { ...afterTerm.termPricing, poolSize: null, version: afterTerm.termPricing.version + 1 });
    });

    await test('W1B2 all OTP platforms are visible to admins and public quotes follow price and availability changes', async () => {
      const readAdmin = async () => ownlineOtpResponses.adminPlatforms.parse(await payload(await admin(OTP_ADMIN))).data.items;
      const readPublic = async () => ownlineOtpResponses.platforms.parse(await payload(await publicGet('/ownline/otp/platforms'))).data.items;
      const platforms = await readAdmin();
      assert.equal(platforms.length, 27);
      const before = platforms.find(item => item.enabled);
      assert.ok(before, 'Expected an enabled OTP platform');
      const path = `${OTP_ADMIN}/${before.id}`;
      const quote = async () => (await readPublic()).find(item => item.id === before.id);
      const initial = await quote();
      assert.equal(initial?.points, before.points);
      assert.equal(initial?.quoteVersion, before.version);
      const points = before.points === 100_000 ? before.points - 1 : before.points + 1;
      assert.equal((await buyer(OTP_ADMIN)).status, 403);
      assert.equal((await buyer(path, { method: 'PATCH', body: { points } })).status, 403);

      await payload(await admin(path, { method: 'PATCH', body: { points } }));
      const repriced = await quote();
      assert.ok(repriced);
      assert.equal(repriced.points, points);
      assert.ok(repriced.quoteVersion > before.version);

      await payload(await admin(path, { method: 'PATCH', body: { enabled: false } }));
      assert.equal(await quote(), undefined);
      const disabled = await readAdmin();
      assert.equal(disabled.length, 27);
      const disabledPlatform = disabled.find(item => item.id === before.id);
      assert.ok(disabledPlatform);
      assert.equal(disabledPlatform.enabled, false);
      assert.ok(disabledPlatform.version > repriced.quoteVersion);

      await payload(await admin(path, { method: 'PATCH', body: { enabled: true } }));
      const reenabled = await quote();
      const current = (await readAdmin()).find(item => item.id === before.id);
      assert.ok(reenabled && current?.enabled);
      assert.equal(reenabled.points, points);
      assert.equal(reenabled.quoteVersion, current.version);
      assert.ok(reenabled.quoteVersion > disabledPlatform.version);

      const { rows: audits } = await db.query<{ before_version: number; after_version: number; before_points: number; after_points: number; before_enabled: boolean; after_enabled: boolean }>(`
        SELECT (before_data->>'version')::int AS before_version,(after_data->>'version')::int AS after_version,
          (before_data->>'points_price')::int AS before_points,(after_data->>'points_price')::int AS after_points,
          (before_data->>'enabled')::boolean AS before_enabled,(after_data->>'enabled')::boolean AS after_enabled
        FROM admin_audit a JOIN users u ON u.id=a.actor_id
        WHERE u.email='admin@ownline.local' AND a.action='OWNLINE_OTP_PLATFORM' AND a.target_id=$1
          AND (after_data->>'version')::int>$2 ORDER BY after_version`, [before.id, before.version]);
      assert.deepEqual(audits, [
        { before_version: before.version, after_version: repriced.quoteVersion, before_points: before.points, after_points: points, before_enabled: true, after_enabled: true },
        { before_version: repriced.quoteVersion, after_version: disabledPlatform.version, before_points: points, after_points: points, before_enabled: true, after_enabled: false },
        { before_version: disabledPlatform.version, after_version: reenabled.quoteVersion, before_points: points, after_points: points, before_enabled: false, after_enabled: true },
      ]);
    });

    await test('W1B3 recharge review count and channel, status, and buyer filters over HTTP', async () => {
      const path = '/ownline/admin/recharges';
      const { rows: [owner] } = await db.query<{ id: string; uid: string }>(
        `SELECT id,'U'||public_no::text AS uid FROM users WHERE email='buyer@ownline.local'`);
      assert.ok(owner);
      const prefix = `W1B-${randomUUID()}`;
      const stripe = `${prefix}-stripe`;
      const usdt = `${prefix}-usdt`;
      await db.query(`INSERT INTO recharge_orders(order_number,user_id,sales_storefront_id,currency,fraction_digits,
          amount_minor,points,status,payment_method,paid_at,request_payload,conversion_snapshot)
        VALUES($1,$3,'ownline','USD',2,1000,1000,'PAID_UNCREDITED','STRIPE',now(),'{}','{}'),
          ($2,$3,'ownline','USD',2,1000,1000,'PENDING','EPUSDT',NULL,'{}','{}')`, [stripe, usdt, owner.id]);

      const list = async (filters: Record<string, string>) =>
        ownlineResponses.adminRecharges.parse(await payload(await admin(`${path}?${new URLSearchParams(filters)}`)));
      assert.equal((await buyer(path)).status, 403);
      const all = await list({ search: prefix, pageSize: '1' });
      assert.equal(all.pagination.totalItems, 2);
      assert.equal(all.data.length, 1);
      const review = await list({ search: prefix, manualReview: 'true', pageSize: '1' });
      assert.equal(review.pagination.totalItems, 1);
      assert.equal(review.data[0]?.orderNumber, stripe);
      assert.equal(review.data[0]?.publicNo, owner.uid);
      assert.equal(review.data[0]?.manualReview, true);
      assert.deepEqual((await list({ search: prefix, paymentMethod: 'USDT', status: 'PENDING' })).data.map(row => row.orderNumber), [usdt]);
      assert.equal((await list({ search: prefix, paymentMethod: 'STRIPE', status: 'PENDING' })).pagination.totalItems, 0);
      assert.ok((await list({ search: owner.uid, paymentMethod: 'STRIPE', manualReview: 'true' })).data.some(row => row.orderNumber === stripe));
    });
  } finally {
    await server.close();
  }
}
