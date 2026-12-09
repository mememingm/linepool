import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hash } from 'bcryptjs';
import { pcMessageSchema, pcSessionSchema, paginationSchema } from '@linepool/contracts';
import {
  duplexAdminSendStatsSchema,
  duplexAgentOutboundPageSchema,
  duplexAgentSendStatsSchema,
  ownlineAdminInsightsUsersSchema,
  ownlineAdminRechargesSchema,
  ownlineAdminUserDetailSchema,
  ownlineAgentNumbersSchema,
  ownlineAgentNumbersSummaryResponseSchema,
  ownlineAppAnalyticsReportSchema,
} from '@linepool/contracts/ownline';
import { Database } from '../../src/database.js';
import { Environment, SITE_DEFAULTS } from '../../src/environment.js';
import { reserveOrderNumber } from '../../src/order-numbers.js';
import { creditPoints, lockPointAccount, reserveOrderPoints, settleOrderPoints } from '../../src/points-wallet.js';
import { familyContext } from './family-context.js';
import { openOwnlineTestServer, ownlineHostFetch } from './ownline-test-server.js';

const DAY = 86_400_000;

function sha256Hex(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

async function createSessionCookie(db: Database, userId: string, cookieName: string) {
  const token = randomBytes(32).toString('hex');
  await db.query(
    `INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '2 hours')`,
    [sha256Hex(token), userId],
  );
  return `${cookieName}=${token}`;
}

async function apiJson(
  base: string,
  path: string,
  options: { method?: string; cookie?: string; origin?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.origin) headers.Origin = options.origin;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await ownlineHostFetch(`${base}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  let body: Record<string, unknown> | null = null;
  if (text) {
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* plain text */ }
  }
  return { status: response.status, body, text };
}

export async function runDuplexW3ConsoleTests(db: Database, base: Environment) {
  if (base.siteId !== 'duplex') return;
  const ctx = familyContext(base);
  const server = await openOwnlineTestServer(db, base, {});
  const origin = `http://127.0.0.1:${SITE_DEFAULTS.duplex.webPort}`;

  try {
    await test('W3-1: self-owned provider connection isolation, quota/tier inventory pagination, and inbound/outbound troubleshooting', async () => {
      const pwHash = await hash('W3TestPass!123', 4);
      const suffix = randomUUID().slice(0, 8);
      const seed = await db.transaction(async client => {
        const makeProvider = async (tag: string, phoneNumber: string) => {
          const userId = randomUUID();
          const agentId = randomUUID();
          const connId = randomUUID();
          const shopId = randomUUID();
          const numberId = randomUUID();
          const subject = `pc-w3-${tag}-${suffix}`;
          const extNumId = `ext-num-w3-${tag}-${suffix}`;

          await client.query(
            `INSERT INTO users(id,email,password_hash,display_name,role,auth_kind,account_status)
             VALUES($1,$2,$3,$4,'USER','PINCLODE','ACTIVE')`,
            [userId, `w3-provider-${tag}-${suffix}@duplex.local`, pwHash, `Provider ${tag.toUpperCase()}`],
          );
          await client.query(`INSERT INTO point_accounts(user_id) VALUES($1) ON CONFLICT (user_id) DO NOTHING`, [userId]);
          await client.query(
            `INSERT INTO agents(id,user_id,name,status) VALUES($1,$2,$3,'ACTIVE')`,
            [agentId, userId, `Provider ${tag.toUpperCase()}`],
          );
          await client.query(
            `INSERT INTO pc_agent_identities(user_id,agent_id,site_id,application_id,issuer,subject)
             VALUES($1,$2,'duplex',$3,$4,$5)`,
            [userId, agentId, base.values.PC_APPLICATION_ID, base.values.PC_ISSUER, subject],
          );
          await client.query(
            `INSERT INTO upstream_accounts(id,provider,owner_kind,storefront_id,agent_id,application_id,issuer,subject,external_account_id,
               status,auth_status,capabilities,enabled_capabilities,access_expires_at,refresh_expires_at,last_synced_at)
             VALUES($1,$2,'AGENT','duplex',$3,$4,$5,$6,$7,'ACTIVE','ACTIVE',ARRAY['NUMBER_LEASE']::text[],
               ARRAY['NUMBER_LEASE']::text[],now()+interval '2 hours',now()+interval '30 days',now())`,
            [connId, base.pcProvider, agentId, base.values.PC_APPLICATION_ID, base.values.PC_ISSUER, subject, `pc-acct-${tag}-${suffix}`],
          );
          await client.query(
            `INSERT INTO shops(id,site_id,agent_id,connection_id,kind,status,created_by)
             VALUES($1,'duplex',$2,$3,'AGENT','ACTIVE',$4)`,
            [shopId, agentId, connId, userId],
          );
          await client.query(
            `INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,source_missing,resource_expires_at,pc_capabilities)
             VALUES($1,'us',$2,$3,'ONLINE',false,now()+interval '60 days',ARRAY['NUMBER_LEASE']::text[])`,
            [numberId, phoneNumber, connId],
          );
          await client.query(
            `INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
             VALUES($1,$2,$3,NULL)`,
            [base.pcProvider, extNumId, numberId],
          );
          await client.query(
            `INSERT INTO ownline_quota_snapshots(number_id,state,total,remaining,source,checked_at)
             VALUES($1,'OK',300,245,'mock',now())`,
            [numberId],
          );
          return { userId, agentId, connId, shopId, numberId, phoneNumber, extNumId };
        };

        const providerA = await makeProvider('a', '+12125550141');
        const providerB = await makeProvider('b', '+13105550192');

        // Local buyer renting one SEND-tier number on each provider connection
        const buyerId = randomUUID();
        const buyerEmail = `w3-buyer-${suffix}@example.invalid`;
        await client.query(
          `INSERT INTO users(id,email,password_hash,display_name,role,auth_kind,account_status)
           VALUES($1,$2,$3,'W3 Buyer','USER','LOCAL','ACTIVE')`,
          [buyerId, buyerEmail, pwHash],
        );
        await client.query(`INSERT INTO point_accounts(user_id) VALUES($1) ON CONFLICT (user_id) DO NOTHING`, [buyerId]);
        const acc = await lockPointAccount(client, buyerId, true);
        await creditPoints(client, acc, { points: 20000, type: 'SEED_CREDIT', businessId: `w3-seed-${suffix}`, description: 'W3 seed' });

        const { rows: [plan] } = await client.query<{ id: string; days: number; points_price: number; version: number }>(
          `SELECT id,days,points_price,version FROM lease_plans WHERE storefront_id='duplex' ORDER BY days LIMIT 1`,
        );
        assert.ok(plan, 'Seeded duplex lease plan is required');

        const attachLeaseAndMessages = async (p: typeof providerA, tag: string, code: string) => {
          const orderId = randomUUID();
          const leaseId = randomUUID();
          const orderNo = await reserveOrderNumber(client, ctx.storefrontId, new Date(), ctx.orderPrefix);
          await client.query(
            `INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,
               unit_points,total_points,duration_days,idempotency_key,product_snapshot,source_channel,fulfillment_status,
               completed_at,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,target_number_id,
               number_snapshot,quote_version,amount_minor,currency,request_payload,receiving_mode)
             VALUES($1,$2,$3,'us',NULL,NULL,'W3 test lease',1,$4,$4,$5,$6,'{}'::jsonb,'DIRECT','COMPLETED',
               now(),'OWNLINE','RENT','POINTS','duplex',$7,$8,$9,$10,0,'USD','{}'::jsonb,'HOSTED')`,
            [orderId, orderNo, buyerId, plan.points_price, plan.days, randomUUID(), plan.id, p.numberId, p.phoneNumber, plan.version],
          );
          const resv = await reserveOrderPoints(client, acc, { orderId, points: plan.points_price, description: 'W3 rent' });
          await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, resv.id]);
          await settleOrderPoints(client, acc, resv.id, 'CAPTURED');
          const start = new Date(Date.now() - 3600_000);
          const end = new Date(start.getTime() + plan.days * DAY);
          const hold = new Date(end.getTime() + 7 * DAY);
          await client.query(
            `INSERT INTO ownline_leases(id,user_id,number_id,shop_id,initial_order_id,status,started_at,expires_at,hold_until,capability_tier)
             VALUES($1,$2,$3,$4,$5,'ACTIVE',$6,$7,$8,'SEND')`,
            [leaseId, buyerId, p.numberId, p.shopId, orderId, start, end, hold],
          );
          await client.query(
            `INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,order_id,days,starts_at,ends_at)
             VALUES($1,$2,$3,$4,$5,$6,$7)`,
            [leaseId, p.numberId, buyerId, orderId, plan.days, start, end],
          );

          // Inbound receipt (with verification code)
          const extMsgId = `w3-in-${tag}-${suffix}`;
          await client.query(
            `INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,external_number_id,
               external_project_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at,ingested_at)
             VALUES($1,$2,$3,$4,NULL,$3,$5,$6,'CONNECTION_IMPORTED',$7::jsonb,now(),now())`,
            [base.pcProvider, extMsgId, p.connId, p.extNumId, p.agentId, p.numberId, JSON.stringify({
              phoneNumber: p.phoneNumber,
              sender: '+14155550111',
              content: `W3_${tag.toUpperCase()} verification code is ${code}`,
              code,
              occurredAt: new Date(Date.now() - 30_000).toISOString(),
              connectionId: p.connId,
              ownerAgentId: p.agentId,
              upstreamAccountId: p.connId,
            })],
          );

          // Outbound messages: one DELIVERED, one FAILED with error_code
          const outDeliveredId = randomUUID();
          const outFailedId = randomUUID();
          const outNumBase = tag === 'a' ? '91001' : '92001';
          await client.query(
            `INSERT INTO duplex_outbound_messages(id,lease_id,user_id,number_id,connection_id,sender_number,recipient,
               content,idempotency_key,status,provider_message_id,attempts,error_code)
             VALUES
               ($1,$2,$3,$4,$5,$6,'+14155550188',$7,$8,'DELIVERED',$9,1,NULL),
               ($10,$2,$3,$4,$5,$6,'+14155550199',$11,$12,'FAILED',$13,2,'PC_STATUS_TIMEOUT')`,
            [
              outDeliveredId, leaseId, buyerId, p.numberId, p.connId, p.phoneNumber,
              `Secret outbound delivered ${tag.toUpperCase()} ${suffix}`, `w3-del-${tag}-${suffix}`, `OUT-${outNumBase}1`,
              outFailedId, `Secret outbound failed ${tag.toUpperCase()} ${suffix}`, `w3-fail-${tag}-${suffix}`, `OUT-${outNumBase}2`,
            ],
          );
          return { leaseId, outDeliveredId, outFailedId };
        };

        const dataA = await attachLeaseAndMessages(providerA, 'a', '731904');
        const dataB = await attachLeaseAndMessages(providerB, 'b', '842615');
        return { providerA, providerB, buyerId, buyerEmail, dataA, dataB };
      });

      const cookieA = await createSessionCookie(db, seed.providerA.userId, ctx.expectedCookieName);
      const cookieBuyer = await createSessionCookie(db, seed.buyerId, ctx.expectedCookieName);

      // 1) /pc/session?includeNumbers=false returns numberSummary without dumping full numbers
      const sessRes = await apiJson(server.base, '/pc/session?includeNumbers=false', { cookie: cookieA, origin });
      assert.equal(sessRes.status, 200, sessRes.text);
      const sess = pcSessionSchema.parse(sessRes.body?.data);
      assert.equal(sess.numbers.length, 0);
      assert.equal(sess.numberSummary?.total, 1);

      // 2) /ownline/agent/numbers returns pagination, summary, smsQuota, leaseCapability, outbound stats & isolates provider B
      const invRes = await apiJson(server.base, '/ownline/agent/numbers?page=1&pageSize=20', { cookie: cookieA, origin });
      assert.equal(invRes.status, 200, invRes.text);
      const inv = ownlineAgentNumbersSchema.parse(invRes.body?.data);
      assert.equal(inv.items.length, 1);
      assert.equal(inv.summary?.total, 1);
      assert.equal(inv.summary?.counts.LEASED, 1);
      assert.equal(inv.items[0]!.id, seed.providerA.numberId);
      assert.notEqual(inv.items[0]!.id, seed.providerB.numberId);
      assert.deepEqual(inv.items[0]!.smsQuota, { remaining: 245, total: 300, state: 'OK' });
      assert.equal(inv.items[0]!.leaseCapability, 'SEND');
      assert.deepEqual(inv.items[0]!.outbound, { total: 2, last24h: 2, failed: 1 });

      const sumRes = await apiJson(server.base, '/ownline/agent/numbers/summary', { cookie: cookieA, origin });
      assert.equal(sumRes.status, 200, sumRes.text);
      const sum = ownlineAgentNumbersSummaryResponseSchema.parse(sumRes.body?.data);
      assert.equal(sum.summary.total, 1);

      // 3) /pc/messages server-side search & codesOnly scoped strictly to provider A
      const inSearchRes = await apiJson(server.base, '/pc/messages?search=W3_A&codesOnly=true', { cookie: cookieA, origin });
      assert.equal(inSearchRes.status, 200, inSearchRes.text);
      const inData = (inSearchRes.body?.data as unknown[]).map(item => pcMessageSchema.parse(item));
      paginationSchema.parse(inSearchRes.body?.pagination);
      assert.equal(inData.length, 1);
      assert.equal(inData[0]!.verificationCode, '731904');

      const inCrossRes = await apiJson(server.base, '/pc/messages?search=W3_B', { cookie: cookieA, origin });
      assert.equal(inCrossRes.status, 200, inCrossRes.text);
      assert.equal((inCrossRes.body?.data as unknown[]).length, 0);

      // 4) /duplex/agent/outbound & /duplex/agent/stats show full outbound text/errorCode for A and zero rows from B
      const outRes = await apiJson(server.base, '/duplex/agent/outbound', { cookie: cookieA, origin });
      assert.equal(outRes.status, 200, outRes.text);
      const outPage = duplexAgentOutboundPageSchema.parse(outRes.body?.data);
      assert.equal(outPage.items.length, 2);
      assert.ok(outPage.items.every(item => item.from === seed.providerA.phoneNumber));
      assert.ok(outPage.items.every(item => !item.content.includes('Secret outbound delivered B')));
      const failedRow = outPage.items.find(item => item.group === 'FAILED');
      assert.ok(failedRow);
      assert.equal(failedRow.errorCode, 'PC_STATUS_TIMEOUT');
      assert.equal(failedRow.to, '+14155550199');
      assert.ok(failedRow.content.includes(`Secret outbound failed A ${suffix}`));

      // Cross-connection numberId filter must be rejected with 404
      const crossNumRes = await apiJson(server.base, `/duplex/agent/outbound?numberId=${seed.providerB.numberId}`, { cookie: cookieA, origin });
      assert.equal(crossNumRes.status, 404);

      const statsRes = await apiJson(server.base, '/duplex/agent/stats', { cookie: cookieA, origin });
      assert.equal(statsRes.status, 200, statsRes.text);
      const agentStats = duplexAgentSendStatsSchema.parse(statsRes.body?.data);
      assert.equal(agentStats.today.total, 2);
      assert.equal(agentStats.today.delivered, 1);
      assert.equal(agentStats.today.failed, 1);

      // 5) Local buyer must get 403 on provider console endpoints
      const buyerOutbound = await apiJson(server.base, '/duplex/agent/outbound', { cookie: cookieBuyer, origin });
      assert.equal(buyerOutbound.status, 403);
      const buyerStats = await apiJson(server.base, '/duplex/agent/stats', { cookie: cookieBuyer, origin });
      assert.equal(buyerStats.status, 403);
      const buyerInv = await apiJson(server.base, '/ownline/agent/numbers', { cookie: cookieBuyer, origin });
      assert.equal(buyerInv.status, 403);
    });

    await test('W3-2: duplex admin operational endpoints match frontend Zod schemas', async () => {
      const { rows: [admin] } = await db.query<{ id: string }>(
        `SELECT id FROM users WHERE role='ADMIN' AND account_status='ACTIVE' ORDER BY created_at LIMIT 1`,
      );
      assert.ok(admin, 'Seeded admin account is required');
      const adminCookie = await createSessionCookie(db, admin.id, ctx.expectedCookieName);

      const sendStatsRes = await apiJson(server.base, '/duplex/admin/stats', { cookie: adminCookie, origin });
      assert.equal(sendStatsRes.status, 200, sendStatsRes.text);
      duplexAdminSendStatsSchema.parse(sendStatsRes.body?.data);

      const rechargesRes = await apiJson(server.base, '/ownline/admin/recharges?page=1&pageSize=20', { cookie: adminCookie, origin });
      assert.equal(rechargesRes.status, 200, rechargesRes.text);
      ownlineAdminRechargesSchema.parse(rechargesRes.body);

      const appAnalyticsRes = await apiJson(server.base, '/ownline/admin/app-analytics?tz=Asia/Shanghai&internal=include', { cookie: adminCookie, origin });
      assert.equal(appAnalyticsRes.status, 200, appAnalyticsRes.text);
      const appAnalytics = ownlineAppAnalyticsReportSchema.parse(appAnalyticsRes.body?.data);
      assert.ok(appAnalytics.duplexFunnel && appAnalytics.duplexFunnel.length === 5);

      const insightsUsersRes = await apiJson(server.base, '/ownline/admin/insights/users?internal=include&limit=20&offset=0', { cookie: adminCookie, origin });
      assert.equal(insightsUsersRes.status, 200, insightsUsersRes.text);
      const users = ownlineAdminInsightsUsersSchema.parse(insightsUsersRes.body?.data);
      assert.ok(users.items.length >= 1);

      const firstUser = users.items[0]!;
      const detailRes = await apiJson(server.base, `/ownline/admin/insights/users/${firstUser.id}?tz=Asia/Shanghai`, { cookie: adminCookie, origin });
      assert.equal(detailRes.status, 200, detailRes.text);
      ownlineAdminUserDetailSchema.parse(detailRes.body?.data);
    });
  } finally {
    await server.close();
  }
}
