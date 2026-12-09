import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { paginatedResponseSchema, pcMessageSchema, pcSessionSchema } from '@linepool/contracts';
import {
  ownlineAdminOrdersPageSchema,
  ownlineResponses,
  type OwnlineAdminOverview,
} from '@linepool/contracts/ownline';
import { Database } from '../../src/database.js';
import type { Environment } from '../../src/environment.js';
import { compensatePoints, creditPoints, lockPointAccount } from '../../src/points-wallet.js';
import { openOwnlineTestServer, ownlineFetch } from './ownline-test-server.js';

const ORIGIN = 'http://127.0.0.1:5198';
const DAY = 86_400_000;

function shanghaiDayKey(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find(p => p.type === 'year')!.value;
  const m = parts.find(p => p.type === 'month')!.value;
  const d = parts.find(p => p.type === 'day')!.value;
  return `${y}-${m}-${d}`;
}

/** Noon in Asia/Shanghai for `daysAgo` calendar days before today, so it never straddles midnight. */
function shanghaiNoon(daysAgo: number, minuteOffset = 0): Date {
  const todayKey = shanghaiDayKey(new Date());
  const baseMs = Date.parse(`${todayKey}T12:00:00+08:00`);
  return new Date(baseMs - daysAgo * DAY + minuteOffset * 60_000);
}

/**
 * W1-A integration test suite:
 *  - W1A1: Admin overview server-side daily aggregation & 5-way financial reconciliation across >=3 cursor pages.
 *  - W1A2: Agent inventory server-side pagination, filtering, deep-link selectedNumber & full-inventory summary.
 *  - W1A3: /api/pc/session?includeNumbers=false slimming & default backward compatibility.
 *  - W1A4: /api/pc/messages server-side cross-page search, codesOnly & ownerPublicNo enrichment.
 */
export async function runOwnlineW1aReportTests(db: Database, environment: Environment): Promise<void> {
  const suffix = randomUUID().slice(0, 8);
  const agentEmail = `w1a-agent-${suffix}@pinclode.invalid`;
  const buyerEmail = `w1a-buyer-${suffix}@example.invalid`;
  const cbBuyerEmail = `w1a-cb-${suffix}@example.invalid`;
  const agentUserId = randomUUID();
  const agentId = randomUUID();
  const connectionId = randomUUID();
  const shopId = randomUUID();
  const shopPlanId = randomUUID();
  const buyerId = randomUUID();
  const cbBuyerId = randomUUID();

  const { rows: [adminRow] } = await db.query<{ id: string }>("SELECT id FROM users WHERE email='admin@ownline.local'");
  assert.ok(adminRow, 'seeded admin@ownline.local is required');

  // Create isolated W1-A agent, connection, shop, buyers, and 45 deterministic numbers.
  const numbers: Array<{
    id: string;
    phone: string;
    area: string;
    externalId: string;
    expectedStatus: 'AVAILABLE' | 'LEASED' | 'HELD' | 'PENDING' | 'LOCKED' | 'UNAVAILABLE';
    listed: boolean;
    soon: boolean;
    pcSoon: boolean;
    withoutExpiry: boolean;
  }> = [];

  const areaPool = ['212', '310', '415'] as const;
  let buyerPublicNo = '';

  await db.transaction(async client => {
    await client.query(
      `INSERT INTO users(id,email,password_hash,display_name,auth_kind,account_status)
       VALUES($1,$2,'!PINCLODE:no-local-password','W1A Agent','PINCLODE','ACTIVE')`,
      [agentUserId, agentEmail],
    );
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [agentUserId]);
    await client.query('INSERT INTO agents(id,user_id,name) VALUES($1,$2,$3)', [agentId, agentUserId, `W1A Agent ${suffix}`]);
    const subject = `w1a-sub-${suffix}`;
    await client.query(
      `INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
       VALUES('ownline',$1,$2,$3,$4,$5)`,
      [environment.values.PC_APPLICATION_ID, environment.values.PC_ISSUER, subject, agentUserId, agentId],
    );
    await client.query(
      `INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,owner_kind,agent_id,
         application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_token,access_expires_at,
         refresh_expires_at,last_synced_at,next_poll_at)
       VALUES($1,$2,$3,'ownline','AGENT',$4,$5,$6,$7,'ACTIVE',ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],
         'w1a-token',now()+interval '2 hours',now()+interval '30 days',now(),now()+interval '5 minutes')`,
      [connectionId, environment.pcProvider, subject, agentId, environment.values.PC_APPLICATION_ID, environment.values.PC_ISSUER, subject],
    );
    await client.query(
      `INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by,status)
       VALUES($1,'ownline','AGENT',$2,$3,$4,'ACTIVE')`,
      [shopId, agentId, connectionId, adminRow.id],
    );
    await client.query(
      `INSERT INTO ownline_shop_plans(id,shop_id,days,points_price,active,version)
       VALUES($1,$2,30,120,true,1)`,
      [shopPlanId, shopId],
    );

    const { rows: [bRow] } = await client.query<{ public_no: string }>(
      `INSERT INTO users(id,email,password_hash,display_name,auth_kind,account_status)
       VALUES($1,$2,'itest-no-login','W1A Buyer','LOCAL','ACTIVE') RETURNING public_no::text`,
      [buyerId, buyerEmail],
    );
    buyerPublicNo = `U${bRow!.public_no}`;
    const { rows: [bAcc] } = await client.query<{ id: string }>(
      'INSERT INTO point_accounts(user_id) VALUES($1) RETURNING id',
      [buyerId],
    );
    const buyerAccountId = bAcc!.id;

    await client.query(
      `INSERT INTO users(id,email,password_hash,display_name,auth_kind,account_status)
       VALUES($1,$2,'itest-no-login','W1A Chargeback Buyer','LOCAL','DISABLED')`,
      [cbBuyerId, cbBuyerEmail],
    );
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [cbBuyerId]);

    // Build 45 numbers: 15 AVAILABLE (10 listed, 5 unlisted; 3 pcSoon; 2 withoutExpiry on UNAVAILABLE/LEASED),
    // 10 LEASED (4 soon <= 3d, 6 > 15d), 6 HELD, 5 PENDING, 4 LOCKED, 5 UNAVAILABLE (OFFLINE).
    const specs: Array<{ status: typeof numbers[number]['expectedStatus']; listed: boolean; soon: boolean; pcSoon: boolean; withoutExpiry: boolean }> = [
      ...Array.from({ length: 10 }, (_, i) => ({ status: 'AVAILABLE' as const, listed: true, soon: false, pcSoon: i < 3, withoutExpiry: false })),
      ...Array.from({ length: 5 }, () => ({ status: 'AVAILABLE' as const, listed: false, soon: false, pcSoon: false, withoutExpiry: false })),
      ...Array.from({ length: 4 }, () => ({ status: 'LEASED' as const, listed: true, soon: true, pcSoon: false, withoutExpiry: false })),
      ...Array.from({ length: 6 }, (_, i) => ({ status: 'LEASED' as const, listed: true, soon: false, pcSoon: false, withoutExpiry: i < 2 })),
      ...Array.from({ length: 6 }, () => ({ status: 'HELD' as const, listed: false, soon: false, pcSoon: false, withoutExpiry: false })),
      ...Array.from({ length: 5 }, () => ({ status: 'PENDING' as const, listed: false, soon: false, pcSoon: false, withoutExpiry: false })),
      ...Array.from({ length: 4 }, () => ({ status: 'LOCKED' as const, listed: true, soon: false, pcSoon: false, withoutExpiry: false })),
      ...Array.from({ length: 5 }, () => ({ status: 'UNAVAILABLE' as const, listed: false, soon: false, pcSoon: false, withoutExpiry: false })),
    ];
    assert.equal(specs.length, 45);

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!;
      const id = randomUUID();
      const area = areaPool[i % areaPool.length]!;
      // Deterministic sortable phone numbers: +1<area>555<4 digits>
      const phone = `+1${area}555${String(1000 + i).padStart(4, '0')}`;
      const externalId = `w1a-ext-${suffix}-${i}`;
      const resourceStatus = spec.status === 'UNAVAILABLE' ? 'OFFLINE' : 'ONLINE';
      const resourceExpiresAt = spec.withoutExpiry
        ? null
        : spec.pcSoon
          ? new Date(Date.now() + 2 * DAY).toISOString()
          : new Date(Date.now() + 60 * DAY).toISOString();

      await client.query(
        `INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,
           resource_expires_at,pc_capabilities,capability,source_missing,sale_enabled,manual_hold)
         VALUES($1,'us',$2,$3,$4,$5,ARRAY['NUMBER_LEASE'],'RECEIVE',false,true,false)`,
        [id, phone, connectionId, resourceStatus, resourceExpiresAt],
      );
      await client.query(
        `INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
         VALUES($1,$2,$3,NULL)`,
        [environment.pcProvider, externalId, id],
      );
      if (spec.listed) {
        await client.query(
          `INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by) VALUES($1,$2,true,$3)`,
          [id, shopId, adminRow.id],
        );
      }
      if (spec.status === 'LEASED' || spec.status === 'HELD') {
        const initOrderId = randomUUID();
        const initResId = randomUUID();
        const oldAt = new Date(Date.now() - 45 * DAY).toISOString();
        await client.query(
          `INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
             duration_days,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,
             target_number_id,number_snapshot,quote_version,request_payload,fulfillment_status,source_channel,
             receiving_mode,product_snapshot,created_at)
           VALUES($1,$2,$3,'us',NULL,NULL,'W1A Lease Init',1,120,120,30,$4,'OWNLINE','RENT','POINTS','ownline',NULL,
             $5,$6,1,'{"source":"w1a-lease-init"}'::jsonb,'PROCESSING','DIRECT','HOSTED','{}'::jsonb,$7)`,
          [initOrderId, `OL${String(8800000000 + i).padStart(10, '0')}`, buyerId, `w1a-lease-init-${suffix}-${i}`, id, phone, oldAt],
        );
        await client.query(
          `INSERT INTO point_reservations(id,account_id,kind,business_id,points,status,request_payload,created_at,settled_at)
           VALUES($1,$2,'ORDER',$3,120,'CAPTURED','{"source":"w1a-lease-init"}'::jsonb,$4,$4)`,
          [initResId, buyerAccountId, initOrderId, oldAt],
        );
        await client.query(
          `UPDATE orders SET point_reservation_id=$2,fulfillment_status='COMPLETED',completed_at=$3 WHERE id=$1`,
          [initOrderId, initResId, oldAt],
        );
        const leaseExp = spec.status === 'LEASED'
          ? new Date(Date.now() + (spec.soon ? 2 : 20) * DAY)
          : new Date(Date.now() - 1 * DAY);
        const holdUntil = spec.status === 'LEASED'
          ? new Date(leaseExp.getTime() + 7 * DAY)
          : new Date(Date.now() + 5 * DAY);
        await client.query(
          `INSERT INTO ownline_leases(id,user_id,number_id,shop_id,initial_order_id,status,started_at,expires_at,hold_until)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [randomUUID(), buyerId, id, shopId, initOrderId, spec.status === 'LEASED' ? 'ACTIVE' : 'HELD', oldAt, leaseExp.toISOString(), holdUntil.toISOString()],
        );
      } else if (spec.status === 'PENDING') {
        await client.query(
          `INSERT INTO ownline_number_releases(number_id,released_at,relist_available_at)
           VALUES($1,now()-interval '1 day',now()+interval '6 days')`,
          [id],
        );
      } else if (spec.status === 'LOCKED') {
        const lockerId = randomUUID();
        await client.query(
          `INSERT INTO users(id,email,password_hash,display_name,auth_kind,account_status)
           VALUES($1,$2,'itest-no-login','W1A Locker','LOCAL','ACTIVE')`,
          [lockerId, `w1a-lock-${suffix}-${i}@example.invalid`],
        );
        await client.query(
          `INSERT INTO ownline_number_locks(number_id,user_id,created_at,expires_at)
           VALUES($1,$2,now(),now()+interval '10 minutes')`,
          [id, lockerId],
        );
      }

      numbers.push({
        id,
        phone,
        area,
        externalId,
        expectedStatus: spec.status,
        listed: spec.listed,
        soon: spec.soon,
        pcSoon: spec.pcSoon,
        withoutExpiry: spec.withoutExpiry,
      });
    }
  });

  const server = await openOwnlineTestServer(db, environment, {
    admin: 'admin@ownline.local',
    agent: agentEmail,
  });

  try {
    // =========================================================================
    // Group 1 (W1A1): Admin overview multi-page daily & 5-way finance accuracy
    // =========================================================================
    await test('W1A1 admin overview daily series & 5-way finance reconcile with 0-cent error across 3+ order pages', async () => {
      // Invalid timezone must be rejected with 400.
      const badTzRes = await ownlineFetch(server.base, '/ownline/admin/overview?days=30&tz=Mars/Olympus', server.cookies.admin!, ORIGIN);
      assert.equal(badTzRes.status, 400, 'invalid timezone must return 400');

      const beforeRes = await ownlineFetch(server.base, '/ownline/admin/overview?days=30&tz=Asia/Shanghai', server.cookies.admin!, ORIGIN);
      assert.equal(beforeRes.status, 200);
      const beforeOverview = ownlineResponses.adminOverview.parse(await beforeRes.json()).data;
      assert.ok(beforeOverview.daily && beforeOverview.finance && beforeOverview.kinds);

      const targetNum = numbers[0]!;
      const dayOffsets = [0, 1, 3, 10] as const;

      // Track expected deltas per Asia/Shanghai day and overall.
      const expectedDayOrders = new Map<string, {
        orders: number; rentals: number; renewals: number; otp: number; holdExtends: number;
        cashSpent: number; bonusSpent: number; cashRecharged: number; usdtPoints: number;
        stripePoints: number; stripeFeeMinor: number; bonusGranted: number;
        orderRefundedCount: number; orderRefundedPoints: number;
        disputeCount: number; disputePoints: number;
      }>();
      const ensureDay = (day: string) => {
        let row = expectedDayOrders.get(day);
        if (!row) {
          row = {
            orders: 0, rentals: 0, renewals: 0, otp: 0, holdExtends: 0,
            cashSpent: 0, bonusSpent: 0, cashRecharged: 0, usdtPoints: 0,
            stripePoints: 0, stripeFeeMinor: 0, bonusGranted: 0,
            orderRefundedCount: 0, orderRefundedPoints: 0,
            disputeCount: 0, disputePoints: 0,
          };
          expectedDayOrders.set(day, row);
        }
        return row;
      };

      let deltaCashSpentOrders = 0;
      let deltaRechargeCount = 0;

      await db.transaction(async client => {
        const { rows: [bAccRow] } = await client.query<{ id: string }>('SELECT id FROM point_accounts WHERE user_id=$1', [buyerId]);
        const buyerAccountId = bAccRow!.id;
        const insertCompletedOrder = async (
          kind: 'RENT' | 'RENEW' | 'HOLD_EXTEND' | 'OTP',
          totalPoints: number,
          cashPoints: number,
          bonusPoints: number,
          createdAt: Date,
          idx: number,
          isTrial = false,
        ) => {
          const orderId = randomUUID();
          const orderNo = `OL${String(8900000000 + idx).padStart(10, '0')}`;
          const durationDays = kind === 'OTP' ? null : 30;
          const windowMinutes = kind === 'OTP' ? 15 : null;
          const requestPayload = isTrial ? { kind: 'TRIAL' } : { kind, idx };
          await client.query(
            `INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
               duration_days,window_minutes,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,
               lease_plan_id,target_number_id,number_snapshot,quote_version,request_payload,fulfillment_status,
               source_channel,receiving_mode,product_snapshot,created_at)
             VALUES($1,$2,$3,'us',NULL,NULL,$4,1,$5,$5,$6,$7,$8,'OWNLINE',$9,'POINTS','ownline',NULL,$10,$11,1,
               $12::jsonb,'PROCESSING','DIRECT','HOSTED','{}'::jsonb,$13)`,
            [
              orderId, orderNo, buyerId, `W1A ${kind}`, totalPoints, durationDays, windowMinutes,
              `w1a-idem-${suffix}-${idx}`, kind, targetNum.id, targetNum.phone,
              JSON.stringify(requestPayload), createdAt.toISOString(),
            ],
          );
          if (totalPoints > 0) {
            const resId = randomUUID();
            await client.query(
              `INSERT INTO point_reservations(id,account_id,kind,business_id,points,status,request_payload,created_at,settled_at)
               VALUES($1,$2,'ORDER',$3,$4,'CAPTURED','{"source":"w1a-itest"}'::jsonb,$5,$5)`,
              [resId, buyerAccountId, orderId, totalPoints, createdAt.toISOString()],
            );
            await client.query(
              `UPDATE orders SET point_reservation_id=$2,fulfillment_status='COMPLETED',completed_at=$3 WHERE id=$1`,
              [orderId, resId, createdAt.toISOString()],
            );
            await client.query(
              `INSERT INTO ownline_order_funding(order_id,user_id,total_points,bonus_points,cash_points,created_at)
               VALUES($1,$2,$3,$4,$5,$6)`,
              [orderId, buyerId, totalPoints, bonusPoints, cashPoints, createdAt.toISOString()],
            );
          } else {
            await client.query(
              `UPDATE orders SET fulfillment_status='COMPLETED',completed_at=$2 WHERE id=$1`,
              [orderId, createdAt.toISOString()],
            );
          }

          const day = shanghaiDayKey(createdAt);
          const row = ensureDay(day);
          row.orders += 1;
          if (kind === 'RENT') row.rentals += 1;
          else if (kind === 'RENEW') row.renewals += 1;
          else if (kind === 'HOLD_EXTEND') row.holdExtends += 1;
          else if (kind === 'OTP') row.otp += 1;
          if (!isTrial) {
            row.cashSpent += cashPoints;
            row.bonusSpent += bonusPoints;
            if (cashPoints > 0) deltaCashSpentOrders += 1;
          }
        };

        let seq = 1;
        // 36 paid RENT orders + 1 free TRIAL order (37 RENT total) across 4 days
        for (let i = 0; i < 36; i++) {
          const dOff = dayOffsets[i % dayOffsets.length]!;
          const bonus = i % 3 === 0 ? 20 : 0;
          const cash = 120 - bonus;
          await insertCompletedOrder('RENT', 120, cash, bonus, shanghaiNoon(dOff, seq), seq++);
        }
        await insertCompletedOrder('RENT', 100, 0, 100, shanghaiNoon(0, seq), seq++, true);

        // 20 RENEW orders across 4 days (total non-OTP = 57 so far)
        for (let i = 0; i < 20; i++) {
          const dOff = dayOffsets[i % dayOffsets.length]!;
          await insertCompletedOrder('RENEW', 90, 90, 0, shanghaiNoon(dOff, seq), seq++);
        }

        // 6 HOLD_EXTEND orders (total non-OTP = 63 >= 3 pages of 25!)
        for (let i = 0; i < 6; i++) {
          const dOff = dayOffsets[i % dayOffsets.length]!;
          await insertCompletedOrder('HOLD_EXTEND', 30, 20, 10, shanghaiNoon(dOff, seq), seq++);
        }

        // 4 completed OTP orders (total completed = 67)
        for (let i = 0; i < 4; i++) {
          const dOff = dayOffsets[i % dayOffsets.length]!;
          const bonus = i < 2 ? 5 : 0;
          await insertCompletedOrder('OTP', 15, 15 - bonus, bonus, shanghaiNoon(dOff, seq), seq++);
        }

        // 2 timed-out refunded OTP orders (FAILED + released_at on ownline_order_funding + RELEASED reservation)
        for (const [rIdx, dOff] of [[1, 0], [2, 3]] as const) {
          const orderId = randomUUID();
          const resId = randomUUID();
          const at = shanghaiNoon(dOff, 200 + rIdx);
          await client.query(
            `INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
               duration_days,window_minutes,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,
               lease_plan_id,target_number_id,number_snapshot,quote_version,request_payload,fulfillment_status,
               source_channel,receiving_mode,product_snapshot,created_at)
             VALUES($1,$2,$3,'us',NULL,NULL,'W1A OTP Refund',1,15,15,NULL,15,$4,'OWNLINE','OTP','POINTS','ownline',NULL,
               $5,$6,1,'{"kind":"OTP"}'::jsonb,'PROCESSING','DIRECT','HOSTED','{}'::jsonb,$7)`,
            [orderId, `OL${String(8950000000 + rIdx).padStart(10, '0')}`, buyerId, `w1a-rf-${suffix}-${rIdx}`, targetNum.id, targetNum.phone, at.toISOString()],
          );
          await client.query(
            `INSERT INTO point_reservations(id,account_id,kind,business_id,points,status,request_payload,created_at,settled_at)
             VALUES($1,$2,'ORDER',$3,15,'RELEASED','{"source":"w1a-otp-refund"}'::jsonb,$4,$4)`,
            [resId, buyerAccountId, orderId, at.toISOString()],
          );
          await client.query(
            `UPDATE orders SET point_reservation_id=$2,fulfillment_status='FAILED' WHERE id=$1`,
            [orderId, resId],
          );
          await client.query(
            `INSERT INTO ownline_order_funding(order_id,user_id,total_points,bonus_points,cash_points,created_at,released_at)
             VALUES($1,$2,15,5,10,$3,$3)`,
            [orderId, buyerId, at.toISOString()],
          );
          const row = ensureDay(shanghaiDayKey(at));
          row.orderRefundedCount += 1;
          row.orderRefundedPoints += 15;
        }

        // 2 SUCCEEDED recharges: 1 EPUSDT (+5000 today), 1 STRIPE (+3000 credit + 145 feeMinor yesterday)
        const buyerAcc = await lockPointAccount(client, buyerId, true);
        const insertSucceededRecharge = async (input: {
          id: string; orderNo: string; amount: number; method: 'EPUSDT' | 'STRIPE';
          idem: string; txId: string; sourcePayload: Record<string, unknown>; at: Date;
        }) => {
          await client.query(
            `INSERT INTO recharge_orders(id,order_number,user_id,currency,fraction_digits,amount_minor,points,payment_method,
               status,provider_transaction_id,idempotency_key,request_payload,conversion_snapshot,source_payload,
               sales_storefront_id,paid_at,created_at)
             VALUES($1,$2,$3,'USD',2,$4::bigint,$4::int,$5,'PAID_UNCREDITED',$6,$7,'{}'::jsonb,'{}'::jsonb,$8::jsonb,'ownline',$9,$9)`,
            [input.id, input.orderNo, buyerId, input.amount, input.method, input.txId, input.idem, JSON.stringify(input.sourcePayload), input.at.toISOString()],
          );
          const ledger = await creditPoints(client, buyerAcc, {
            points: input.amount,
            type: 'RECHARGE',
            businessId: input.id,
            description: `W1A Recharge ${input.orderNo}`,
            rechargeOrderId: input.id,
          });
          await client.query(
            `UPDATE recharge_orders SET status='SUCCEEDED',points_ledger_id=$2,credited_at=$3 WHERE id=$1`,
            [input.id, ledger.id, input.at.toISOString()],
          );
        };

        const usdtRechargeId = randomUUID();
        const usdtAt = shanghaiNoon(0, 300);
        await insertSucceededRecharge({
          id: usdtRechargeId,
          orderNo: `OLR-USDT-${suffix}`,
          amount: 5000,
          method: 'EPUSDT',
          idem: `w1a-usdt-${suffix}`,
          txId: `tx-w1a-usdt-${suffix}`,
          sourcePayload: { ownlineRecharge: { providerName: 'epusdt' } },
          at: usdtAt,
        });
        {
          const row = ensureDay(shanghaiDayKey(usdtAt));
          row.cashRecharged += 5000;
          row.usdtPoints += 5000;
          deltaRechargeCount += 1;
        }

        const stripeRechargeId = randomUUID();
        const stripeAt = shanghaiNoon(1, 301);
        await insertSucceededRecharge({
          id: stripeRechargeId,
          orderNo: `OLR-STRIPE-${suffix}`,
          amount: 3000,
          method: 'STRIPE',
          idem: `w1a-stripe-${suffix}`,
          txId: `pi_w1a_stripe_${suffix}`,
          sourcePayload: { ownlineRecharge: { providerName: 'stripe', cardFee: { feeMinor: 145, totalMinor: 3145 } } },
          at: stripeAt,
        });
        {
          const row = ensureDay(shanghaiDayKey(stripeAt));
          row.cashRecharged += 3000;
          row.stripePoints += 3000;
          row.stripeFeeMinor += 145;
          deltaRechargeCount += 1;
        }

        // Bonus grants: 1 campaign FIRST_TOPUP (+100 yesterday) + 1 admin COMPENSATION (+250 today; point_ledger is append-only)
        const campAt = shanghaiNoon(1, 310);
        await client.query(
          `INSERT INTO ownline_campaign_grants(id,kind,user_id,subject_id,source_id,points,created_at)
           VALUES($1,'FIRST_TOPUP',$2,$2,$3,100,$4)`,
          [randomUUID(), buyerId, usdtRechargeId, campAt.toISOString()],
        );
        ensureDay(shanghaiDayKey(campAt)).bonusGranted += 100;

        await compensatePoints(client, buyerAcc, {
          points: 250,
          actorId: adminRow.id,
          businessId: `w1a-comp-${suffix}`,
          reason: 'W1A bonus grant test',
        });
        ensureDay(shanghaiDayKey(new Date())).bonusGranted += 250;

        // Disputes: 1 PAYMENT_CHARGEBACK against DISABLED cbBuyer (1500 minor today),
        //           1 PAYMENT_STATE_AFTER_SUCCESS (state='refunded', 800 minor yesterday)
        const cbRechargeId = randomUUID();
        const cbAt = shanghaiNoon(0, 320);
        await client.query(
          `INSERT INTO recharge_orders(id,order_number,user_id,currency,fraction_digits,amount_minor,points,payment_method,
             status,idempotency_key,request_payload,conversion_snapshot,source_payload,sales_storefront_id,created_at)
           VALUES($1,$2,$3,'USD',2,1500,1500,'STRIPE','FAILED',$4,'{}'::jsonb,'{}'::jsonb,$5::jsonb,'ownline',$6)`,
          [
            cbRechargeId, `OLR-CB-${suffix}`, cbBuyerId, `w1a-cb-${suffix}`,
            JSON.stringify({ ownlineRecharge: { providerName: 'stripe', providerState: 'chargeback' } }),
            cbAt.toISOString(),
          ],
        );
        await client.query(
          `INSERT INTO point_exceptions(user_id,recharge_order_id,kind,details,created_at)
           VALUES($1,$2,'PAYMENT_CHARGEBACK',$3::jsonb,$4)`,
          [cbBuyerId, cbRechargeId, JSON.stringify({ state: 'chargeback', amountMinor: 1500 }), cbAt.toISOString()],
        );
        {
          const row = ensureDay(shanghaiDayKey(cbAt));
          row.disputeCount += 1;
          row.disputePoints += 1500;
        }

        const refDisputeRechargeId = randomUUID();
        const refDisputeAt = shanghaiNoon(1, 321);
        await insertSucceededRecharge({
          id: refDisputeRechargeId,
          orderNo: `OLR-REF-${suffix}`,
          amount: 800,
          method: 'STRIPE',
          idem: `w1a-ref-${suffix}`,
          txId: `pi_w1a_ref_${suffix}`,
          sourcePayload: { ownlineRecharge: { providerName: 'stripe', providerState: 'refunded' } },
          at: refDisputeAt,
        });
        // This SUCCEEDED recharge also enters cashRecharged (stripePoints +800, count +1)
        {
          const row = ensureDay(shanghaiDayKey(refDisputeAt));
          row.cashRecharged += 800;
          row.stripePoints += 800;
          deltaRechargeCount += 1;
        }
        await client.query(
          `INSERT INTO point_exceptions(user_id,recharge_order_id,kind,details,created_at)
           VALUES($1,$2,'PAYMENT_STATE_AFTER_SUCCESS',$3::jsonb,$4)`,
          [buyerId, refDisputeRechargeId, JSON.stringify({ state: 'refunded', amountMinor: 800 }), refDisputeAt.toISOString()],
        );
        {
          const row = ensureDay(shanghaiDayKey(refDisputeAt));
          row.disputeCount += 1;
          row.disputePoints += 800;
        }
      });

      // Fetch overview & overview/series after inserting fixture rows.
      const afterRes = await ownlineFetch(server.base, '/ownline/admin/overview?days=30&tz=Asia/Shanghai', server.cookies.admin!, ORIGIN);
      assert.equal(afterRes.status, 200);
      const afterOverview = ownlineResponses.adminOverview.parse(await afterRes.json()).data;

      const seriesRes = await ownlineFetch(server.base, '/ownline/admin/overview/series?days=30&tz=Asia/Shanghai', server.cookies.admin!, ORIGIN);
      assert.equal(seriesRes.status, 200);
      const seriesData = ownlineResponses.adminOverviewSeries.parse(await seriesRes.json()).data;
      assert.deepEqual(seriesData.daily, afterOverview.daily, '/overview/series daily must match /overview daily');
      assert.deepEqual(seriesData.finance, afterOverview.finance, '/overview/series finance must match /overview finance');
      assert.deepEqual(seriesData.kinds, afterOverview.kinds, '/overview/series kinds must match /overview kinds');

      // Verify cursor pagination of /admin/orders spans >= 3 pages and matches every non-OTP completed order per day.
      const pagedOrderCountsByDay = new Map<string, number>();
      const windowDays = new Set(afterOverview.daily!.map(d => d.day));
      let cursor: string | null = null;
      let pageCount = 0;
      do {
        const qs = cursor ? `?limit=25&cursor=${encodeURIComponent(cursor)}` : '?limit=25';
        const res = await ownlineFetch(server.base, `/ownline/admin/orders${qs}`, server.cookies.admin!, ORIGIN);
        assert.equal(res.status, 200);
        const body = ownlineAdminOrdersPageSchema.parse((await res.json() as { data: unknown }).data);
        pageCount += 1;
        for (const item of body.items) {
          if (item.status !== 'COMPLETED') continue;
          const day = shanghaiDayKey(new Date(item.createdAt));
          if (!windowDays.has(day)) continue;
          pagedOrderCountsByDay.set(day, (pagedOrderCountsByDay.get(day) ?? 0) + 1);
        }
        cursor = body.nextCursor;
      } while (cursor);
      assert.ok(pageCount >= 3, `expected >= 3 cursor pages of admin orders, got ${pageCount}`);

      for (const row of afterOverview.daily!) {
        const nonOtpFromOverview = row.rentals + row.renewals + row.holdExtends + row.packs;
        assert.equal(
          nonOtpFromOverview,
          pagedOrderCountsByDay.get(row.day) ?? 0,
          `day ${row.day} non-OTP completed count must match full cursor scan of admin/orders`,
        );
      }

      // Reconcile every single day delta against beforeOverview with 0-cent error.
      const beforeByDay = new Map(beforeOverview.daily!.map(d => [d.day, d]));
      const sumDelta = {
        cashRecharged: 0, usdtPoints: 0, stripePoints: 0, stripeFeeMinor: 0,
        cashSpent: 0, bonusGranted: 0, bonusSpent: 0,
        orderRefundedCount: 0, orderRefundedPoints: 0,
        disputeCount: 0, disputePoints: 0,
        rentals: 0, renewals: 0, otp: 0, holdExtends: 0,
      };
      for (const afterRow of afterOverview.daily!) {
        const prev = beforeByDay.get(afterRow.day);
        assert.ok(prev, `day ${afterRow.day} must exist in beforeOverview`);
        const exp = expectedDayOrders.get(afterRow.day) ?? {
          orders: 0, rentals: 0, renewals: 0, otp: 0, holdExtends: 0,
          cashSpent: 0, bonusSpent: 0, cashRecharged: 0, usdtPoints: 0,
          stripePoints: 0, stripeFeeMinor: 0, bonusGranted: 0,
          orderRefundedCount: 0, orderRefundedPoints: 0,
          disputeCount: 0, disputePoints: 0,
        };
        assert.equal(afterRow.orders - prev.orders, exp.orders, `day ${afterRow.day} orders delta`);
        assert.equal(afterRow.rentals - prev.rentals, exp.rentals, `day ${afterRow.day} rentals delta`);
        assert.equal(afterRow.renewals - prev.renewals, exp.renewals, `day ${afterRow.day} renewals delta`);
        assert.equal(afterRow.otp - prev.otp, exp.otp, `day ${afterRow.day} otp delta`);
        assert.equal(afterRow.holdExtends - prev.holdExtends, exp.holdExtends, `day ${afterRow.day} holdExtends delta`);
        assert.equal(afterRow.cashSpent - prev.cashSpent, exp.cashSpent, `day ${afterRow.day} cashSpent delta`);
        assert.equal(afterRow.bonusSpent - prev.bonusSpent, exp.bonusSpent, `day ${afterRow.day} bonusSpent delta`);
        assert.equal(afterRow.cashRecharged - prev.cashRecharged, exp.cashRecharged, `day ${afterRow.day} cashRecharged delta`);
        assert.equal(afterRow.usdtPoints - prev.usdtPoints, exp.usdtPoints, `day ${afterRow.day} usdtPoints delta`);
        assert.equal(afterRow.stripePoints - prev.stripePoints, exp.stripePoints, `day ${afterRow.day} stripePoints delta`);
        assert.equal(afterRow.stripeFeeMinor - prev.stripeFeeMinor, exp.stripeFeeMinor, `day ${afterRow.day} stripeFeeMinor delta`);
        assert.equal(afterRow.bonusGranted - prev.bonusGranted, exp.bonusGranted, `day ${afterRow.day} bonusGranted delta`);
        assert.equal(afterRow.orderRefundedCount - prev.orderRefundedCount, exp.orderRefundedCount, `day ${afterRow.day} orderRefundedCount delta`);
        assert.equal(afterRow.orderRefundedPoints - prev.orderRefundedPoints, exp.orderRefundedPoints, `day ${afterRow.day} orderRefundedPoints delta`);
        assert.equal(afterRow.disputeCount - prev.disputeCount, exp.disputeCount, `day ${afterRow.day} disputeCount delta`);
        assert.equal(afterRow.disputePoints - prev.disputePoints, exp.disputePoints, `day ${afterRow.day} disputePoints delta`);

        sumDelta.cashRecharged += exp.cashRecharged;
        sumDelta.usdtPoints += exp.usdtPoints;
        sumDelta.stripePoints += exp.stripePoints;
        sumDelta.stripeFeeMinor += exp.stripeFeeMinor;
        sumDelta.cashSpent += exp.cashSpent;
        sumDelta.bonusGranted += exp.bonusGranted;
        sumDelta.bonusSpent += exp.bonusSpent;
        sumDelta.orderRefundedCount += exp.orderRefundedCount;
        sumDelta.orderRefundedPoints += exp.orderRefundedPoints;
        sumDelta.disputeCount += exp.disputeCount;
        sumDelta.disputePoints += exp.disputePoints;
        sumDelta.rentals += exp.rentals;
        sumDelta.renewals += exp.renewals;
        sumDelta.otp += exp.otp;
        sumDelta.holdExtends += exp.holdExtends;
      }

      // Reconcile the 5 independent financial summary totals with 0-cent error.
      const bf = beforeOverview.finance!;
      const af = afterOverview.finance!;
      assert.equal(af.cashRecharged.totalPoints - bf.cashRecharged.totalPoints, sumDelta.cashRecharged);
      assert.equal(af.cashRecharged.usdtPoints - bf.cashRecharged.usdtPoints, sumDelta.usdtPoints);
      assert.equal(af.cashRecharged.stripePoints - bf.cashRecharged.stripePoints, sumDelta.stripePoints);
      assert.equal(af.cashRecharged.stripeFeeMinor - bf.cashRecharged.stripeFeeMinor, sumDelta.stripeFeeMinor);
      assert.equal(af.cashRecharged.count - bf.cashRecharged.count, deltaRechargeCount);
      assert.equal(af.cashSpent.points - bf.cashSpent.points, sumDelta.cashSpent);
      assert.equal(af.cashSpent.orders - bf.cashSpent.orders, deltaCashSpentOrders);
      assert.equal(af.bonus.grantedPoints - bf.bonus.grantedPoints, sumDelta.bonusGranted);
      assert.equal(af.bonus.spentPoints - bf.bonus.spentPoints, sumDelta.bonusSpent);
      assert.equal(af.orderRefunded.points - bf.orderRefunded.points, sumDelta.orderRefundedPoints);
      assert.equal(af.orderRefunded.count - bf.orderRefunded.count, sumDelta.orderRefundedCount);
      assert.equal(af.disputes.points - bf.disputes.points, sumDelta.disputePoints);
      assert.equal(af.disputes.count - bf.disputes.count, sumDelta.disputeCount);
      assert.equal(af.disputes.disabledUsers - bf.disputes.disabledUsers, 1, 'disabled chargeback buyer must increment disabledUsers by 1');

      assert.equal(afterOverview.kinds!.RENT - beforeOverview.kinds!.RENT, sumDelta.rentals);
      assert.equal(afterOverview.kinds!.RENEW - beforeOverview.kinds!.RENEW, sumDelta.renewals);
      assert.equal(afterOverview.kinds!.OTP - beforeOverview.kinds!.OTP, sumDelta.otp);
      assert.equal(afterOverview.kinds!.HOLD_EXTEND - beforeOverview.kinds!.HOLD_EXTEND, sumDelta.holdExtends);

      // Verify today summary matches the last entry in daily.
      const todayRow = afterOverview.daily!.at(-1)!;
      assert.equal(afterOverview.today.rentals, todayRow.rentals);
      assert.equal(afterOverview.today.renewals, todayRow.renewals);
      assert.equal(afterOverview.today.otp, todayRow.otp);
      assert.equal(afterOverview.today.holdExtends, todayRow.holdExtends);
      assert.equal(afterOverview.today.cashSpent, todayRow.cashSpent);
      assert.equal(afterOverview.today.bonusSpent, todayRow.bonusSpent);
      assert.equal(afterOverview.today.cashRecharged, todayRow.cashRecharged);

      // Keep type assertion referenced.
      const _typed: OwnlineAdminOverview = afterOverview;
      assert.equal(_typed.tz, 'Asia/Shanghai');
    });

    // =========================================================================
    // Group 2 (W1A2): /agent/numbers server-side pagination & summary accuracy
    // =========================================================================
    await test('W1A2 /agent/numbers server pagination, filtering, deep-link selectedNumber & full summary', async () => {
      const page1Res = await ownlineFetch(server.base, '/ownline/agent/numbers?page=1&pageSize=10', server.cookies.agent!, ORIGIN);
      assert.equal(page1Res.status, 200);
      const page1 = ownlineResponses.agentNumbers.parse(await page1Res.json()).data;

      assert.equal(page1.items.length, 10, 'pageSize=10 must return 10 items');
      assert.deepEqual(page1.pagination, { page: 1, pageSize: 10, totalItems: 45, totalPages: 5 });
      assert.ok(page1.summary, 'summary must be present');
      assert.equal(page1.summary.total, 45);
      assert.deepEqual(page1.summary.counts, {
        AVAILABLE: 15,
        LEASED: 10,
        HELD: 6,
        PENDING: 5,
        LOCKED: 4,
        UNAVAILABLE: 5,
      });
      assert.equal(page1.summary.listedCount, 24, 'all 24 listed numbers (10 AVAILABLE + 10 LEASED + 4 LOCKED) count as listed');
      assert.equal(page1.summary.unlistedAvailableCount, 5);
      assert.equal(page1.summary.expiringSoon, 4);
      assert.equal(page1.summary.pcExpiringSoon, 3);
      assert.equal(page1.summary.areas.reduce((s, a) => s + a.total, 0), 45);
      assert.equal(page1.summary.areas.reduce((s, a) => s + a.available, 0), 15);

      // Lightweight /numbers/summary must match exactly.
      const summaryRes = await ownlineFetch(server.base, '/ownline/agent/numbers/summary', server.cookies.agent!, ORIGIN);
      assert.equal(summaryRes.status, 200);
      const summaryOnly = ownlineResponses.agentNumbersSummary.parse(await summaryRes.json()).data;
      assert.deepEqual(summaryOnly.summary, page1.summary);

      // status=SOON filter returns exactly the 4 expiring-soon LEASED numbers.
      const soonRes = await ownlineFetch(server.base, '/ownline/agent/numbers?status=SOON&page=1&pageSize=20', server.cookies.agent!, ORIGIN);
      assert.equal(soonRes.status, 200);
      const soonData = ownlineResponses.agentNumbers.parse(await soonRes.json()).data;
      assert.equal(soonData.items.length, 4);
      assert.equal(soonData.pagination?.totalItems, 4);
      assert.equal(soonData.summary?.total, 45, 'summary remains full-inventory even when filtered');

      // area=310 filter returns 15 numbers, all with area 310.
      const areaRes = await ownlineFetch(server.base, '/ownline/agent/numbers?area=310&page=1&pageSize=50', server.cookies.agent!, ORIGIN);
      assert.equal(areaRes.status, 200);
      const areaData = ownlineResponses.agentNumbers.parse(await areaRes.json()).data;
      assert.equal(areaData.items.length, 15);
      assert.ok(areaData.items.every(n => n.area === '310'));

      // Tail-digit search locates a number that would otherwise be on page 5.
      const lastNumber = numbers.at(-1)!;
      const tail = lastNumber.phone.slice(-4);
      const searchRes = await ownlineFetch(server.base, `/ownline/agent/numbers?search=${encodeURIComponent(tail)}&page=1&pageSize=10`, server.cookies.agent!, ORIGIN);
      assert.equal(searchRes.status, 200);
      const searchData = ownlineResponses.agentNumbers.parse(await searchRes.json()).data;
      assert.equal(searchData.items.length, 1);
      assert.equal(searchData.items[0]?.id, lastNumber.id);

      // Deep-link numberId returns selectedNumber even when not on page 1.
      const deepRes = await ownlineFetch(server.base, `/ownline/agent/numbers?page=1&pageSize=10&numberId=${encodeURIComponent(lastNumber.id)}`, server.cookies.agent!, ORIGIN);
      assert.equal(deepRes.status, 200);
      const deepData = ownlineResponses.agentNumbers.parse(await deepRes.json()).data;
      assert.equal(deepData.items.some(n => n.id === lastNumber.id), false, 'page-5 number should not be on page 1');
      assert.equal(deepData.selectedNumber?.id, lastNumber.id, 'selectedNumber must resolve deep-linked number');
    });

    // =========================================================================
    // Group 3 (W1A3): /api/pc/session?includeNumbers=false slimming & compat
    // =========================================================================
    await test('W1A3 /api/pc/session supports includeNumbers=false slimming while keeping default backward compat', async () => {
      const fullRes = await ownlineFetch(server.base, '/pc/session', server.cookies.agent!, ORIGIN);
      assert.equal(fullRes.status, 200);
      const fullSession = pcSessionSchema.parse((await fullRes.json() as { data: unknown }).data);
      assert.equal(fullSession.numbers.length, 45, 'default /pc/session must keep full numbers array');
      assert.deepEqual(fullSession.numberSummary, { total: 45, withoutExpiry: 2, missing: 0 });

      const slimRes = await ownlineFetch(server.base, '/pc/session?includeNumbers=false', server.cookies.agent!, ORIGIN);
      assert.equal(slimRes.status, 200);
      const slimSession = pcSessionSchema.parse((await slimRes.json() as { data: unknown }).data);
      assert.equal(slimSession.numbers.length, 0, 'includeNumbers=false must return empty numbers array');
      assert.deepEqual(slimSession.numberSummary, { total: 45, withoutExpiry: 2, missing: 0 });
    });

    // =========================================================================
    // Group 4 (W1A4): /api/pc/messages server-side cross-page search & ownerPublicNo
    // =========================================================================
    await test('W1A4 /api/pc/messages server-side cross-page search, codesOnly & ownerPublicNo enrichment', async () => {
      const leasedNumber = numbers.find(n => n.expectedStatus === 'LEASED')!;
      const availableNumber = numbers.find(n => n.expectedStatus === 'AVAILABLE')!;
      assert.ok(leasedNumber && availableNumber);

      // Insert 15 CONNECTION_IMPORTED receipts with strictly descending occurredAt:
      //  - #0..#9 (pages 1-2 with pageSize=5): ordinary messages (including #1 on unrented availableNumber)
      //  - #12 (page 3): target OTP message with keyword W1A_UNIQUE_TARGET + code 847291 on leasedNumber
      //  - #13 (page 3): target non-OTP message with keyword W1A_UNIQUE_TARGET (no code) on leasedNumber
      const baseTime = Date.now() - 60_000;
      await db.transaction(async client => {
        for (let i = 0; i < 15; i++) {
          const isTargetCode = i === 12;
          const isTargetText = i === 13;
          const isUnrented = i === 1;
          const num = isUnrented ? availableNumber : leasedNumber;
          const extMsgId = `w1a-msg-${suffix}-${String(i).padStart(2, '0')}`;
          const occurredAt = new Date(baseTime - i * 10_000).toISOString();
          const content = isTargetCode
            ? 'W1A_UNIQUE_TARGET verification code is 847291 for your account'
            : isTargetText
              ? 'W1A_UNIQUE_TARGET welcome notice with no digits'
              : isUnrented
                ? 'W1A_UNRENTED_PING hello from carrier'
                : i % 2 === 0
                  ? `Routine alert #${i} code 112233`
                  : `Routine notice #${i} without numeric token`;
          const code = isTargetCode ? '847291' : (!isTargetText && !isUnrented && i % 2 === 0 ? '112233' : null);
          const payload = {
            kind: 'INBOUND',
            provider: environment.pcProvider,
            upstreamAccountId: connectionId,
            connectionId,
            ownerAgentId: agentId,
            externalProjectId: null,
            externalMessageId: extMsgId,
            externalNumberId: num.externalId,
            phoneNumber: num.phone,
            sender: isTargetCode ? 'VerifyBot' : 'Carrier',
            title: '',
            content,
            code,
            occurredAt,
          };
          await client.query(
            `INSERT INTO provider_message_receipts(
               provider,external_message_id,external_project_id,external_number_id,
               raw_payload,normalized_payload,upstream_account_id,ingested_at,
               connection_id,owner_agent_id,number_id,processing_status)
             VALUES($1,$2,NULL,$3,$4::jsonb,$4::jsonb,$5,$6,$5,$7,$8,'CONNECTION_IMPORTED')`,
            [environment.pcProvider, extMsgId, num.externalId, JSON.stringify(payload), connectionId, occurredAt, agentId, num.id],
          );
        }
      });

      // Sanity: unfiltered page 1 (pageSize=5) does NOT contain message #12.
      const p1Res = await ownlineFetch(server.base, '/pc/messages?page=1&pageSize=5', server.cookies.agent!, ORIGIN);
      assert.equal(p1Res.status, 200);
      const p1 = paginatedResponseSchema(pcMessageSchema).parse(await p1Res.json());
      assert.equal(p1.pagination.totalItems, 15);
      assert.equal(p1.pagination.totalPages, 3);
      assert.equal(p1.data.some(m => m.body.includes('W1A_UNIQUE_TARGET')), false, 'target must sit on page 3 when unfiltered');

      // Cross-page server-side search + codesOnly=true hits page-3 OTP message directly on page 1 with ownerPublicNo!
      const hitRes = await ownlineFetch(
        server.base,
        '/pc/messages?page=1&pageSize=5&search=W1A_UNIQUE_TARGET&codesOnly=true',
        server.cookies.agent!,
        ORIGIN,
      );
      assert.equal(hitRes.status, 200);
      const hit = paginatedResponseSchema(pcMessageSchema).parse(await hitRes.json());
      assert.equal(hit.pagination.totalItems, 1);
      assert.equal(hit.data.length, 1);
      assert.equal(hit.data[0]!.verificationCode, '847291');
      assert.equal(hit.data[0]!.ownerPublicNo, buyerPublicNo, 'leased number message must include exact ownerPublicNo');

      // Case-insensitive search without codesOnly hits both #12 and #13 across pages.
      const ciRes = await ownlineFetch(
        server.base,
        '/pc/messages?page=1&pageSize=5&search=w1a_unique_target',
        server.cookies.agent!,
        ORIGIN,
      );
      assert.equal(ciRes.status, 200);
      const ci = paginatedResponseSchema(pcMessageSchema).parse(await ciRes.json());
      assert.equal(ci.pagination.totalItems, 2);
      assert.equal(ci.data.length, 2);

      // Unrented number message returns ownerPublicNo === null.
      const unrentedRes = await ownlineFetch(
        server.base,
        '/pc/messages?page=1&pageSize=5&search=W1A_UNRENTED_PING',
        server.cookies.agent!,
        ORIGIN,
      );
      assert.equal(unrentedRes.status, 200);
      const unrented = paginatedResponseSchema(pcMessageSchema).parse(await unrentedRes.json());
      assert.equal(unrented.data.length, 1);
      assert.equal(unrented.data[0]!.ownerPublicNo, null, 'unrented number message must return ownerPublicNo=null');
    });
  } finally {
    await server.close();
  }
}
