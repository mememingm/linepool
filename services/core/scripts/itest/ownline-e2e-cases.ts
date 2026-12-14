import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ownlineResponses } from '@westripa/contracts/ownline';
import type { Database } from '../../src/database.js';
import type { Environment } from '../../src/environment.js';
import { openOwnlineTestServer, ownlineFetch } from './ownline-test-server.js';
import { familyContext } from './family-context.js';

/** End-to-end HTTP flow against shared lease-family routes on the disposable database and local Mock PC. */
export async function runOwnlineE2eTests(db: Database, environment: Environment) {
  const family = familyContext(environment);
  const { rows: [previousSeven] } = await db.query<{ enabled: boolean; sort_order: number }>(
    'SELECT enabled,sort_order FROM ownline_plan_durations WHERE days=7');
  const { rows: [previousShopPlan] } = await db.query<{ active: boolean }>(`SELECT p.active FROM ownline_shop_plans p
    JOIN shops s ON s.id=p.shop_id WHERE s.site_id=$1 AND s.kind='OFFICIAL' AND s.status='ACTIVE' AND p.days=7`, [family.site]);
  const server = await openOwnlineTestServer(db, environment, {
    buyer: family.accountEmail('buyer'), admin: family.accountEmail('admin'), agent: family.accountEmail('official'),
  });
  const buyer = server.cookies['buyer']!;
  const admin = server.cookies['admin']!;
  const agent = server.cookies['agent']!;
  const origin = environment.values.WEB_ORIGIN;
  try {
    // This suite exercises generic seven-day commerce; the product configuration remains thirty-day only.
    await db.query(`INSERT INTO ownline_plan_durations(days,enabled,sort_order) VALUES(7,true,-1)
      ON CONFLICT(days) DO UPDATE SET enabled=true,sort_order=-1`);
    await db.query(`INSERT INTO ownline_shop_plans(shop_id,days,points_price)
      SELECT id,7,70 FROM shops WHERE site_id=$1 AND kind='OFFICIAL' AND status='ACTIVE'
      ON CONFLICT(shop_id,days) DO UPDATE SET active=true`, [family.site]);
    await db.query(`INSERT INTO ownline_shop_profiles(shop_id,slug,name,intro,contact,footer,theme,updated_by)
      SELECT id,'itest-official-e2e','Official E2E shop','','','','amber',created_by FROM shops
      WHERE site_id=$1 AND kind='OFFICIAL' AND status='ACTIVE' ON CONFLICT(shop_id) DO NOTHING`, [family.site]);
    await test('OWE2E1 public catalog, hold, rent, renewal, pack and points work together', async () => {
      const areasResponse = await fetch(`${server.base}/ownline/catalog/areas?country=us`);
      assert.equal(areasResponse.status, 200);
      const areas = ownlineResponses.areas.parse(await areasResponse.json()).data;
      const area = areas.areas.find(item => item.code === '213');
      assert.ok(area && area.available > 0);

      const numbersResponse = await fetch(`${server.base}/ownline/catalog/numbers?country=us&area=213&limit=24`);
      assert.equal(numbersResponse.status, 200);
      const numbers = ownlineResponses.numbers.parse(await numbersResponse.json()).data;
      const candidate = numbers.items[0];
      assert.ok(candidate && candidate.planDays.includes(7));
      const offerResponse = await fetch(`${server.base}/ownline/catalog/numbers/${candidate.id}`);
      assert.equal(offerResponse.status, 200);
      const offer = ownlineResponses.numberOffer.parse(await offerResponse.json()).data;
      const plan = offer.plans.find(item => item.days === 7);
      assert.ok(plan);

      const holdResponse = await ownlineFetch(server.base, '/ownline/holds', buyer, origin, {
        method: 'POST', body: { numberId: candidate.id },
      });
      assert.equal(holdResponse.status, 201);
      const hold = ownlineResponses.hold.parse(await holdResponse.json()).data;
      assert.equal(hold.numberId, candidate.id);
      const current = await ownlineFetch(server.base, '/ownline/holds/current', buyer, origin);
      assert.equal(ownlineResponses.currentHold.parse(await current.json()).data?.id, hold.id);

      const rentBody = { holdId: hold.id, planDays: 7, quoteVersion: plan.quoteVersion };
      const rentKey = randomUUID();
      const rentResponse = await ownlineFetch(server.base, '/ownline/orders', buyer, origin, {
        method: 'POST', idempotencyKey: rentKey, body: rentBody,
      });
      assert.ok([200,201].includes(rentResponse.status));
      const order = ownlineResponses.order.parse(await rentResponse.json()).data;
      assert.match(order.orderNo, family.site === 'duplex' ? /^DX\d{10}$/ : /^OL\d{10}$/);
      assert.equal(order.kind, 'RENT');
      assert.ok(order.leaseId);
      const replay = await ownlineFetch(server.base, '/ownline/orders', buyer, origin, {
        method: 'POST', idempotencyKey: rentKey, body: rentBody,
      });
      assert.equal(ownlineResponses.order.parse(await replay.json()).data.id, order.id);

      const orders = ownlineResponses.orders.parse(await (await ownlineFetch(server.base, '/ownline/orders', buyer, origin)).json()).data;
      assert.ok(orders.items.some(item => item.id === order.id));
      const leases = ownlineResponses.leases.parse(await (await ownlineFetch(server.base, '/ownline/leases', buyer, origin)).json()).data;
      const lease = leases.items.find(item => item.id === order.leaseId);
      assert.ok(lease && lease.status === 'ACTIVE' && lease.renewable);

      const renewalResponse = await ownlineFetch(server.base, `/ownline/leases/${lease.id}/renewal-options`, buyer, origin);
      assert.equal(renewalResponse.status, 200);
      const renewal = ownlineResponses.renewalOptions.parse(await renewalResponse.json()).data;
      assert.ok(renewal.renewable);
      const renewalPlan = renewal.options.find(item => item.days === 7);
      assert.ok(renewalPlan);
      const renewedResponse = await ownlineFetch(server.base, `/ownline/leases/${lease.id}/renewals`, buyer, origin, {
        method: 'POST', idempotencyKey: randomUUID(), body: { planDays: 7, quoteVersion: renewalPlan.quoteVersion },
      });
      assert.ok([200,201].includes(renewedResponse.status));
      const renewed = ownlineResponses.order.parse(await renewedResponse.json()).data;
      assert.equal(renewed.kind, 'RENEW');
      assert.ok(renewed.expiresAt && Date.parse(renewed.expiresAt) > Date.parse(lease.expiresAt));

      const packs = ownlineResponses.packs.parse(await (await ownlineFetch(server.base, '/ownline/sms-packs', buyer, origin)).json()).data.packs;
      const pack = packs.find(item => item.size === 100);
      assert.ok(pack && pack.points);
      const packResponse = await ownlineFetch(server.base, `/ownline/leases/${lease.id}/sms-packs`, buyer, origin, {
        method: 'POST', idempotencyKey: randomUUID(), body: { size: 100 },
      });
      assert.ok([200,201].includes(packResponse.status));
      const packOrder = ownlineResponses.order.parse(await packResponse.json()).data;
      assert.equal(packOrder.kind, 'SMS_PACK');
      assert.equal(packOrder.packSize, 100);

      const points = ownlineResponses.points.parse(await (await ownlineFetch(server.base, '/ownline/points', buyer, origin)).json()).data;
      assert.ok(points.balance < 1000 && points.items.length >= 2);
      assert.ok(points.items.every(item => !/平台/.test(item.description)));
    });

    await test('OWE2E2 administrator and agent read the same live records', async () => {
      const overview = ownlineResponses.adminOverview.parse(await (await ownlineFetch(server.base, '/ownline/admin/overview', admin, origin)).json()).data;
      assert.ok(overview.today.rentals >= 1 && overview.today.renewals >= 1 && overview.today.packs >= 1);
      const users = ownlineResponses.adminUsers.parse(await (await ownlineFetch(server.base, '/ownline/admin/users?search=buyer', admin, origin)).json()).data;
      assert.ok(users.items.some(item => item.email === family.accountEmail('buyer') && item.leases >= 1));
      const numbers = ownlineResponses.adminNumbers.parse(await (await ownlineFetch(server.base, '/ownline/admin/numbers?status=LEASED', admin, origin)).json()).data;
      assert.ok(numbers.items.length >= 1);
      const agentNumbers = ownlineResponses.agentNumbers.parse(await (await ownlineFetch(server.base, '/ownline/agent/numbers', agent, origin)).json()).data;
      assert.ok(agentNumbers.items.some(item => item.status === 'LEASED' && item.leaseExpiresAt));
      // the agent sees who holds a sold number by public user number only
      assert.ok(agentNumbers.items.some(item => item.status === 'LEASED' && /^U\d+$/.test(item.ownerPublicNo ?? '')));
      assert.ok(agentNumbers.items.filter(item => item.status === 'AVAILABLE').every(item => item.ownerPublicNo === null));
      const ownShop = ownlineResponses.agentShop.parse(await (await ownlineFetch(server.base, '/ownline/agent/shop', agent, origin)).json()).data;
      assert.ok(ownShop?.slug);
      const shop = ownlineResponses.shopShowcase.parse(await (await fetch(`${server.base}/ownline/shops/${ownShop.slug}`)).json()).data;
      assert.ok(shop.totalAvailable >= 0);
      assert.deepEqual(Object.keys(shop).sort(), ['areas', 'brandColor', 'contact', 'faviconUrl', 'footer', 'intro', 'logoUrl', 'name', 'theme', 'totalAvailable']);
      const denied = await ownlineFetch(server.base, '/ownline/admin/overview', buyer, origin);
      assert.equal(denied.status, 403);
    });
  } finally {
    try {
      await db.query('UPDATE ownline_plan_durations SET enabled=$1,sort_order=$2 WHERE days=7',
        [previousSeven?.enabled ?? false, previousSeven?.sort_order ?? -1]);
      await db.query(`UPDATE ownline_shop_plans p SET active=$1 FROM shops s
        WHERE s.id=p.shop_id AND s.site_id=$2 AND s.kind='OFFICIAL' AND s.status='ACTIVE' AND p.days=7`,
        [previousShopPlan?.active ?? false, family.site]);
    } finally { await server.close(); }
  }
}
