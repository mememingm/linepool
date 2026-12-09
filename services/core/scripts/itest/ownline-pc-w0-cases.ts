import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  ownlineOtpLinkSchema,
  ownlineOtpOrderSchema,
  ownlineOtpPlatformsSchema,
  ownlineResponses,
} from '@linepool/contracts/ownline';
import { Database } from '../../src/database.js';
import type { Environment } from '../../src/environment.js';
import { ApiFailure } from '../../src/http.js';
import { reserveOrderNumber } from '../../src/order-numbers.js';
import { PcHttpProvider } from '../../src/pc/http-provider.js';
import type { ConnectionRow } from '../../src/pc/model.js';
import { claimPollCandidate } from '../../src/pc/worker-scope.js';
import { PcWorker } from '../../src/pc/worker.js';
import { creditPoints, lockPointAccount, reserveOrderPoints, settleOrderPoints } from '../../src/points-wallet.js';
import { mapPingCodeInbound, pingCodeNumberSchema, type ProviderInbound } from '../../src/providers/pingcode-adapter.js';
import { MAX_PROVIDER_CLOCK_SKEW_MS, WebhookInbox } from '../../src/providers/webhook-inbox.js';
import { OwnlineDelivery, deliverSafely } from '../../src/ownline/delivery.js';
import { OwnlineOtp } from '../../src/ownline/otp.js';
import { openOwnlineTestServer, ownlineFetch } from './ownline-test-server.js';

const DAY = 86_400_000;

type NumberFixture = {
  id: string;
  phoneNumber: string;
  externalNumberId: string;
};

type RealPcFixture = {
  connectionId: string;
  agentUserId: string;
  agentId: string;
  shopId: string;
  adminId: string;
  plan: { id: string; version: number; points: number };
  workerEnv: Environment;
};

function randomUsPhone() {
  const digits = randomUUID().replace(/\D/g, '').padEnd(14, '0');
  return `+1${2 + (Number(digits[0]) % 7)}${digits.slice(1, 3)}${2 + (Number(digits[3]) % 7)}${digits.slice(4, 10)}`;
}

function realEnvironment(base: Environment): Environment {
  const env = Object.create(base) as Environment;
  Object.defineProperty(env, 'pcProvider', { value: 'pingcode' });
  Object.defineProperty(env, 'values', {
    value: {
      ...base.values,
      PC_MODE: 'real',
      PC_POLL_IDLE_SECONDS: 300,
      PC_POLL_MESSAGE_SECONDS: 10,
      OWNLINE_DELIVERY_SINCE: undefined,
    },
  });
  return env;
}

async function setupRealConnection(db: Database, baseEnv: Environment): Promise<RealPcFixture> {
  const workerEnv = realEnvironment(baseEnv);
  const connectionId = randomUUID();
  const agentUserId = randomUUID();
  const agentId = randomUUID();
  const shopId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  const subject = `w0-real-${suffix}`;
  const { rows: [admin] } = await db.query<{ id: string }>("SELECT id FROM users WHERE email='admin@ownline.local'");
  assert.ok(admin, 'seeded admin is required');
  const { rows: [plan] } = await db.query<{ id: string; version: number; points: number }>(
    `SELECT id,version,points_price AS points FROM lease_plans WHERE storefront_id='ownline' AND days=7 AND active ORDER BY version DESC,id LIMIT 1`,
  );
  assert.ok(plan, 'seeded 7-day OwnLine lease plan is required');
  await db.transaction(async client => {
    await client.query(
      `INSERT INTO users(id,email,password_hash,display_name,auth_kind)
       VALUES($1,$2,'!PINCLODE:no-local-password','W0 Real PC Agent','PINCLODE')`,
      [agentUserId, `w0-agent-${suffix}@pinclode.invalid`],
    );
    await client.query('INSERT INTO agents(id,user_id,name) VALUES($1,$2,$3)', [agentId, agentUserId, `W0 Agent ${suffix}`]);
    await client.query(
      `INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
       VALUES('ownline',$1,$2,$3,$4,$5)`,
      [workerEnv.values.PC_APPLICATION_ID, workerEnv.values.PC_ISSUER, subject, agentUserId, agentId],
    );
    await client.query(
      `INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,owner_kind,agent_id,
         application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_token,access_expires_at,
         refresh_expires_at,last_synced_at,next_poll_at)
       VALUES($1,'pingcode',$2,'ownline','AGENT',$3,$4,$5,$6,'ACTIVE',ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],
         'w0-access-token',now()+interval '1 hour',now()+interval '1 day',now(),now())`,
      [connectionId, subject, agentId, workerEnv.values.PC_APPLICATION_ID, workerEnv.values.PC_ISSUER, subject],
    );
    await client.query(
      `INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by) VALUES($1,'ownline','AGENT',$2,$3,$4)`,
      [shopId, agentId, connectionId, admin.id],
    );
  });
  return { connectionId, agentUserId, agentId, shopId, adminId: admin.id, plan, workerEnv };
}

async function addRealNumber(db: Database, fixture: RealPcFixture, suffix: string): Promise<NumberFixture> {
  const id = randomUUID();
  const phoneNumber = randomUsPhone();
  const externalNumberId = String(900000 + randomInt(10000, 9999999));
  await db.transaction(async client => {
    await client.query(
      `INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,
         resource_expires_at,pc_capabilities,capability,source_missing)
       VALUES($1,'us',$2,$3,'ONLINE',now()+interval '90 days',ARRAY['NUMBER_LEASE'],'RECEIVE',false)`,
      [id, phoneNumber, fixture.connectionId],
    );
    await client.query(
      `INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
       VALUES('pingcode',$1,$2,NULL)`,
      [externalNumberId, id],
    );
    await client.query(
      `INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by) VALUES($1,$2,false,$3)`,
      [id, fixture.shopId, fixture.adminId],
    );
  });
  void suffix;
  return { id, phoneNumber, externalNumberId };
}

async function addBuyer(db: Database, label: string, points = 5000): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = `w0-buyer-${label}-${id.slice(0, 8)}@example.invalid`;
  await db.transaction(async client => {
    await client.query(
      `INSERT INTO users(id,email,password_hash,display_name) VALUES($1,$2,'itest-no-login',$3)`,
      [id, email, `W0 Buyer ${label}`],
    );
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [id]);
    await creditPoints(client, await lockPointAccount(client, id), {
      points,
      type: 'SEED_CREDIT',
      businessId: `w0-funding:${id}`,
      description: 'W0 integration funding',
    });
  });
  return { id, email };
}

async function addLeasePeriod(
  db: Database,
  fixture: RealPcFixture,
  userId: string,
  number: NumberFixture,
  startsAt: Date,
  status: 'ACTIVE' | 'HELD' | 'RELEASED' = 'ACTIVE',
  releasedAt: Date | null = null,
) {
  const orderId = randomUUID();
  const leaseId = randomUUID();
  const endsAt = new Date(startsAt.getTime() + 7 * DAY);
  const holdUntil = new Date(endsAt.getTime() + 7 * DAY);
  await db.transaction(async client => {
    const orderNumber = await reserveOrderNumber(client, 'ownline', new Date(), 'OL');
    await client.query(
      `INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,
         unit_points,total_points,duration_days,idempotency_key,product_snapshot,source_channel,fulfillment_status,
         completed_at,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,target_number_id,
         number_snapshot,quote_version,amount_minor,currency,request_payload,receiving_mode)
       VALUES($1,$2,$3,'us',NULL,NULL,'W0 7-day lease',1,$4,$4,7,$5,'{}'::jsonb,'DIRECT','COMPLETED',
         now(),'OWNLINE','RENT','POINTS','ownline',$6,$7,$8,$9,0,'USD','{}'::jsonb,'HOSTED')`,
      [orderId, orderNumber, userId, fixture.plan.points, randomUUID(), fixture.plan.id, number.id, number.phoneNumber, fixture.plan.version],
    );
    const account = await lockPointAccount(client, userId);
    const reservation = await reserveOrderPoints(client, account, { orderId, points: fixture.plan.points });
    await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, reservation.id]);
    await settleOrderPoints(client, account, reservation.id, 'CAPTURED');
    await client.query(
      `INSERT INTO ownline_leases(id,user_id,number_id,shop_id,initial_order_id,status,
         started_at,expires_at,hold_until,released_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [leaseId, userId, number.id, fixture.shopId, orderId, status, startsAt, endsAt, holdUntil, releasedAt],
    );
    await client.query(
      `INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,order_id,days,starts_at,ends_at)
       VALUES($1,$2,$3,$4,7,$5,$6)`,
      [leaseId, number.id, userId, orderId, startsAt, endsAt],
    );
  });
  return { leaseId, orderId, startsAt, endsAt };
}

async function runPollMessages(
  db: Database,
  fixture: RealPcFixture,
  pages: Array<{ messages: ProviderInbound[]; hasMore: boolean; nextCursor: string | null }>,
) {
  const delivery = new OwnlineDelivery(fixture.workerEnv);
  const inbox = new WebhookInbox(db, fixture.workerEnv, undefined!, undefined!, delivery);
  let idx = 0;
  const requestedCursors: Array<string | undefined> = [];
  const requestedCreatedAfter: Array<string | undefined> = [];
  const http = {
    messages: async (_token: string, input: { cursor?: string; createdAfter?: string }) => {
      requestedCursors.push(input.cursor);
      requestedCreatedAfter.push(input.createdAfter);
      const current = pages[idx] ?? { messages: [], hasMore: false, nextCursor: null };
      idx += 1;
      return {
        messages: current.messages,
        page: { limit: 100, hasMore: current.hasMore, nextCursor: current.nextCursor },
      };
    },
  };
  await db.query('UPDATE upstream_accounts SET next_poll_at=now(),poll_claim_id=NULL,poll_claim_deadline=NULL WHERE id=$1', [fixture.connectionId]);
  const connection = await claimPollCandidate(db, {
    storefrontId: 'ownline',
    applicationId: fixture.workerEnv.values.PC_APPLICATION_ID!,
    issuer: fixture.workerEnv.values.PC_ISSUER!,
    provider: 'pingcode',
    claimId: randomUUID(),
    scope: { mode: 'list', ids: [fixture.connectionId], exclude: [] },
  });
  assert.ok(connection, 'connection claim must succeed');
  const worker = new PcWorker(db, fixture.workerEnv, {} as never, inbox, http as never, {} as never);
  const problem = await (worker as unknown as { pollRealMessages: (row: ConnectionRow) => Promise<string | null> }).pollRealMessages(connection);
  await db.query('UPDATE upstream_accounts SET poll_claim_id=NULL,poll_claim_deadline=NULL WHERE id=$1', [fixture.connectionId]);
  return { problem, requestedCursors, requestedCreatedAfter, calls: idx };
}

export async function runOwnlinePcW0Tests(db: Database, environment: Environment): Promise<void> {
  await test('W0-A (OwnLine) tolerates <=300s fast-clock SMS, preserves time, and quarantines >300s skew without stalling page or cursor', async () => {
    const fixture = await setupRealConnection(db, environment);
    const num = await addRealNumber(db, fixture, 'a1');
    const user = await addBuyer(db, 'w0a');
    const now = Date.now();
    const leaseStart = new Date(now - 60_000);
    const lease = await addLeasePeriod(db, fixture, user.id, num, leaseStart);

    // 1. Mock webhook still strictly rejects future timestamps (> now).
    const mockInbox = new WebhookInbox(db, environment, undefined!, undefined!, new OwnlineDelivery(environment));
    await assert.rejects(
      mockInbox.recordVerified(
        { scopeKind: 'PROJECT', externalProjectId: 'unused' },
        {
          eventId: `mock-future-${randomUUID()}`,
          messageId: `IN-${randomUUID()}`,
          numberId: num.externalNumberId,
          phoneNumber: num.phoneNumber,
          sender: 'MockSender',
          content: 'Your code is 111222',
          occurredAt: new Date(now + 5_000).toISOString(),
        },
      ),
      err => err instanceof ApiFailure && err.getStatus() === 400,
    );

    // 2. Real PC poll with +5s hardware fast-clock SMS (within 300s MAX_PROVIDER_CLOCK_SKEW_MS).
    assert.equal(MAX_PROVIDER_CLOCK_SKEW_MS, 5 * 60_000);
    const fastId = `IN-${randomUUID()}`;
    const fastOccurredAt = new Date(now + 5_000).toISOString();
    const fastCreatedAt = new Date(now - 2_000).toISOString();
    const firstPoll = await runPollMessages(db, fixture, [
      {
        messages: [
          {
            externalMessageId: fastId,
            externalNumberId: num.externalNumberId,
            phoneNumber: num.phoneNumber,
            sender: 'Google',
            body: 'G-548291 is your Google verification code.',
            receivedAt: fastOccurredAt,
            upstreamCreatedAt: fastCreatedAt,
          },
        ],
        hasMore: false,
        nextCursor: null,
      },
    ]);
    assert.equal(firstPoll.problem, null);

    const { rows: [fastDelivered] } = await db.query<{
      outcome: string; lease_id: string | null; received_at: Date; started_at: Date;
    }>(
      `SELECT d.outcome,d.lease_id,m.received_at,p.starts_at AS started_at
       FROM ownline_message_deliveries d
       JOIN ownline_messages m ON m.id=d.message_id
       JOIN ownline_lease_periods p ON p.lease_id=d.lease_id
       WHERE d.provider='pingcode' AND d.external_message_id=$1`,
      [`${fixture.connectionId}:${fastId}`],
    );
    assert.equal(fastDelivered?.outcome, 'DELIVERED');
    assert.equal(fastDelivered?.lease_id, lease.leaseId);
    assert.equal(fastDelivered?.received_at.toISOString(), fastOccurredAt, 'original fast-clock occurredAt preserved');
    assert.equal(fastDelivered?.started_at.toISOString(), leaseStart.toISOString(), 'lease starts_at never altered');

    const { rows: [acct1] } = await db.query<{ message_checkpoint: { completedThrough: string | null } }>(
      'SELECT message_checkpoint FROM upstream_accounts WHERE id=$1',
      [fixture.connectionId],
    );
    assert.equal(acct1?.message_checkpoint.completedThrough, fastCreatedAt);

    // 3. Same page contains an extreme +2h skewed SMS (bound) AND an unmapped +2h skewed SMS AND a normal SMS:
    //    bad messages are individually QUARANTINED; the normal SMS on the same page delivers and cursor advances!
    const badBoundId = `IN-${randomUUID()}`;
    const badUnmappedId = `IN-${randomUUID()}`;
    const normalId = `IN-${randomUUID()}`;
    const badCreatedAt = new Date(now - 1_000).toISOString();
    const goodCreatedAt = new Date(now).toISOString();
    const secondPoll = await runPollMessages(db, fixture, [
      {
        messages: [
          {
            externalMessageId: badBoundId,
            externalNumberId: num.externalNumberId,
            phoneNumber: num.phoneNumber,
            sender: 'BadClock',
            body: 'Your code is 999888',
            receivedAt: new Date(now + 2 * 3_600_000).toISOString(),
            upstreamCreatedAt: badCreatedAt,
          },
          {
            externalMessageId: badUnmappedId,
            externalNumberId: '99999999',
            phoneNumber: '+12135550199',
            sender: 'UnmappedBadClock',
            body: 'Your code is 777666',
            receivedAt: new Date(now + 2 * 3_600_000).toISOString(),
            upstreamCreatedAt: badCreatedAt,
          },
          {
            externalMessageId: normalId,
            externalNumberId: num.externalNumberId,
            phoneNumber: num.phoneNumber,
            sender: 'OpenAI',
            body: 'Your OpenAI verification code is: 314159',
            receivedAt: new Date(now - 1_500).toISOString(),
            upstreamCreatedAt: goodCreatedAt,
          },
        ],
        hasMore: false,
        nextCursor: null,
      },
    ]);
    assert.equal(secondPoll.problem, null);

    const { rows: quarantined } = await db.query<{
      external_message_id: string; status: string; last_error: string | null; processing_status: string;
    }>(
      `SELECT e.external_message_id,e.status,e.last_error,m.processing_status
       FROM provider_event_receipts e
       JOIN provider_message_receipts m ON m.provider=e.provider AND m.external_message_id=e.external_message_id
       WHERE e.provider='pingcode' AND e.external_message_id=ANY($1::text[])
       ORDER BY e.external_message_id`,
      [[`${fixture.connectionId}:${badBoundId}`, `${fixture.connectionId}:${badUnmappedId}`]],
    );
    assert.equal(quarantined.length, 2);
    for (const q of quarantined) {
      assert.equal(q.status, 'QUARANTINED');
      assert.equal(q.last_error, 'PC_MESSAGE_TIME_SKEW_EXCEEDED');
      assert.equal(q.processing_status, 'QUARANTINED');
    }
    const { rowCount: leakedBad } = await db.query(
      `SELECT 1 FROM ownline_messages WHERE provider='pingcode' AND external_message_id=ANY($1::text[])`,
      [[`${fixture.connectionId}:${badBoundId}`, `${fixture.connectionId}:${badUnmappedId}`]],
    );
    assert.equal(leakedBad, 0, 'quarantined skewed messages must not enter ownline_messages');

    const { rows: [normalDelivered] } = await db.query<{ outcome: string; lease_id: string | null }>(
      `SELECT outcome,lease_id FROM ownline_message_deliveries WHERE provider='pingcode' AND external_message_id=$1`,
      [`${fixture.connectionId}:${normalId}`],
    );
    assert.equal(normalDelivered?.outcome, 'DELIVERED');
    assert.equal(normalDelivered?.lease_id, lease.leaseId);

    const { rows: [acct2] } = await db.query<{ message_checkpoint: { completedThrough: string | null } }>(
      'SELECT message_checkpoint FROM upstream_accounts WHERE id=$1',
      [fixture.connectionId],
    );
    assert.equal(acct2?.message_checkpoint.completedThrough, goodCreatedAt, 'checkpoint advances past skewed row');

    // HTTP buyer inbox sees both valid codes (fast +5s and normal), never the quarantined rows.
    const server = await openOwnlineTestServer(db, environment, { buyer: user.email });
    try {
      const res = await ownlineFetch(server.base, `/ownline/leases/${lease.leaseId}/messages?limit=10`, server.cookies.buyer!, environment.values.WEB_ORIGIN);
      assert.equal(res.status, 200);
      const parsed = ownlineResponses.messages.parse(await res.json());
      assert.deepEqual(
        parsed.data.items.map(i => i.code).sort(),
        ['314159', '548291'],
      );
    } finally {
      await server.close();
    }
  });

  await test('W0-B (OwnLine) handles same-second multi-message cross-page cursor, idempotent replay, and T.000Z truncation on lease & OTP', async () => {
    const fixture = await setupRealConnection(db, environment);
    const num1 = await addRealNumber(db, fixture, 'b1');
    const buyer1 = await addBuyer(db, 'w0b-lease');

    // 1. Multi-message same-second across 2 pages + replay.
    const batchSecMs = Math.floor((Date.now() - 10_000) / 1000) * 1000;
    const batchTime = new Date(batchSecMs).toISOString();
    const lease1 = await addLeasePeriod(db, fixture, buyer1.id, num1, new Date(batchSecMs - 60_000));
    const ids = Array.from({ length: 4 }, () => `IN-${randomUUID()}`);
    const makeMsg = (id: string, code: string): ProviderInbound => ({
      externalMessageId: id,
      externalNumberId: num1.externalNumberId,
      phoneNumber: num1.phoneNumber,
      sender: 'Telegram',
      body: `Telegram code: ${code}`,
      receivedAt: batchTime,
      upstreamCreatedAt: batchTime,
    });
    const twoPages = [
      { messages: [makeMsg(ids[0]!, '10001'), makeMsg(ids[1]!, '10002')], hasMore: true, nextCursor: 'w0-cursor-p2' },
      { messages: [makeMsg(ids[2]!, '10003'), makeMsg(ids[3]!, '10004')], hasMore: false, nextCursor: null },
    ];
    const first = await runPollMessages(db, fixture, twoPages);
    assert.equal(first.problem, null);
    assert.deepEqual(first.requestedCursors, [undefined, 'w0-cursor-p2']);

    // Replay exact same two pages: 0 missing, 0 duplicates, 0 conflicts.
    const replay = await runPollMessages(db, fixture, twoPages);
    assert.equal(replay.problem, null);
    const { rows: [{ cnt: conflictCnt }] } = await db.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM provider_event_conflicts c
       JOIN provider_event_receipts e ON e.id=c.event_id WHERE e.upstream_account_id=$1`,
      [fixture.connectionId],
    );
    assert.equal(conflictCnt, 0);
    const { rows: [{ cnt: deliveredCnt }] } = await db.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM ownline_message_deliveries WHERE lease_id=$1 AND outcome='DELIVERED'`,
      [lease1.leaseId],
    );
    assert.equal(deliveredCnt, 4);

    // 2. Lease created at T.450Z, SMS occurredAt = T.000Z (same second truncated by PinClode).
    //    Also simulate an old relisted release well in the past (T - 2 days) to confirm old relisted numbers still qualify.
    const num2 = await addRealNumber(db, fixture, 'b2');
    const buyer2 = await addBuyer(db, 'w0b-trunc');
    const truncSecMs = Math.floor((Date.now() - 4_000) / 1000) * 1000;
    const truncWholeSec = new Date(truncSecMs);
    const leaseStart450 = new Date(truncSecMs + 450);
    const oldReleased = new Date(truncSecMs - 2 * DAY);
    const oldRelisted = new Date(truncSecMs - 1 * DAY);
    await db.query(
      `INSERT INTO ownline_number_releases(number_id,released_at,relist_available_at,relisted_at,relisted_by,relist_reason)
       VALUES($1,$2,$3,$3,$4,'Old relist before sale')`,
      [num2.id, oldReleased, oldRelisted, fixture.adminId],
    );
    const lease2 = await addLeasePeriod(db, fixture, buyer2.id, num2, leaseStart450);
    const truncMsgId = `IN-${randomUUID()}`;
    await runPollMessages(db, fixture, [
      {
        messages: [
          {
            externalMessageId: truncMsgId,
            externalNumberId: num2.externalNumberId,
            phoneNumber: num2.phoneNumber,
            sender: '732873',
            body: '704947 是您的验证码 X App。',
            receivedAt: truncWholeSec.toISOString(),
            upstreamCreatedAt: new Date(truncSecMs + 900).toISOString(),
          },
        ],
        hasMore: false,
        nextCursor: null,
      },
    ]);

    const { rows: [truncFact] } = await db.query<{
      outcome: string; lease_id: string | null; d_occurred_at: Date; m_received_at: Date; p_starts_at: Date;
    }>(
      `SELECT d.outcome,d.lease_id,d.occurred_at AS d_occurred_at,m.received_at AS m_received_at,p.starts_at AS p_starts_at
       FROM ownline_message_deliveries d
       JOIN ownline_messages m ON m.id=d.message_id
       JOIN ownline_lease_periods p ON p.lease_id=d.lease_id
       WHERE d.provider='pingcode' AND d.external_message_id=$1`,
      [`${fixture.connectionId}:${truncMsgId}`],
    );
    assert.equal(truncFact?.outcome, 'DELIVERED');
    assert.equal(truncFact?.lease_id, lease2.leaseId);
    assert.equal(truncFact?.m_received_at.toISOString(), truncWholeSec.toISOString(), 'ownline_messages.received_at keeps original .000Z');
    assert.equal(truncFact?.p_starts_at.toISOString(), leaseStart450.toISOString(), 'lease_periods.starts_at untouched');
    assert.equal(truncFact?.d_occurred_at.toISOString(), leaseStart450.toISOString(), 'deliveries.occurred_at uses GREATEST(occurredAt, starts_at)');

    // Non-whole-second (T.123Z < T.450Z) on same lease must stay NO_LEASE!
    const nonWholeId = `IN-${randomUUID()}`;
    await runPollMessages(db, fixture, [
      {
        messages: [
          {
            externalMessageId: nonWholeId,
            externalNumberId: num2.externalNumberId,
            phoneNumber: num2.phoneNumber,
            sender: 'Other',
            body: 'Your code is 445566',
            receivedAt: new Date(truncSecMs + 123).toISOString(),
            upstreamCreatedAt: new Date(truncSecMs + 950).toISOString(),
          },
        ],
        hasMore: false,
        nextCursor: null,
      },
    ]);
    const { rows: [nonWholeFact] } = await db.query<{ outcome: string }>(
      `SELECT outcome FROM ownline_message_deliveries WHERE provider='pingcode' AND external_message_id=$1`,
      [`${fixture.connectionId}:${nonWholeId}`],
    );
    assert.equal(nonWholeFact?.outcome, 'NO_LEASE');

    // HTTP messages endpoint with cursor pagination (limit=2 over 4 messages in lease1 + truncated SMS in lease2)
    const server = await openOwnlineTestServer(db, environment, { b1: buyer1.email, b2: buyer2.email });
    try {
      const seenIds: string[] = [];
      let cursor: string | null = null;
      do {
        const q = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2';
        const res = await ownlineFetch(server.base, `/ownline/leases/${lease1.leaseId}/messages${q}`, server.cookies.b1!, environment.values.WEB_ORIGIN);
        assert.equal(res.status, 200);
        const page = ownlineResponses.messages.parse(await res.json());
        seenIds.push(...page.data.items.map(item => item.id));
        cursor = page.data.nextCursor;
      } while (cursor !== null);
      assert.equal(seenIds.length, 4);
      assert.equal(new Set(seenIds).size, 4, 'cross-page cursor over same-second messages returns 4 unique messages');

      const res2 = await ownlineFetch(server.base, `/ownline/leases/${lease2.leaseId}/messages?limit=10`, server.cookies.b2!, environment.values.WEB_ORIGIN);
      assert.equal(res2.status, 200);
      const parsed2 = ownlineResponses.messages.parse(await res2.json());
      assert.deepEqual(parsed2.data.items.map(item => item.code), ['704947']);
    } finally {
      await server.close();
    }

    // 3. OTP order created at T.450Z, SMS occurredAt = T.000Z (same second truncated).
    const otpNum = await addRealNumber(db, fixture, 'b-otp');
    const otpBuyer = await addBuyer(db, 'w0b-otp', 500);
    const otp = new OwnlineOtp(db, environment);
    const platforms = ownlineOtpPlatformsSchema.parse(await otp.platforms());
    const telegram = platforms.items.find(p => p.id === 'telegram')!;
    assert.ok(telegram);
    const otpOrderId = randomUUID();
    const otpSecMs = Math.floor((Date.now() - 3_000) / 1000) * 1000;
    const otpStart450 = new Date(otpSecMs + 450);
    const otpExpires = new Date(otpStart450.getTime() + 15 * 60_000);
    const otpToken = randomBytes(24).toString('base64url');
    await db.transaction(async client => {
      const orderNo = await reserveOrderNumber(client, 'ownline', new Date(), 'OL');
      await client.query(
        `INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
           duration_days,window_minutes,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,
           target_number_id,number_snapshot,quote_version,request_payload,fulfillment_status,source_channel,receiving_mode,product_snapshot)
         VALUES($1,$2,$3,'us',NULL,NULL,'Telegram 一次性接码',1,$4,$4,NULL,15,$5,'OWNLINE','OTP','POINTS','ownline',NULL,$6,$7,$8,$9::jsonb,
           'PROCESSING','DIRECT','HOSTED','{}'::jsonb)`,
        [otpOrderId, orderNo, otpBuyer.id, telegram.points, randomUUID(), otpNum.id, otpNum.phoneNumber, telegram.quoteVersion,
          JSON.stringify({ kind: 'OTP', platformId: 'telegram', quoteVersion: telegram.quoteVersion })],
      );
      const acct = await lockPointAccount(client, otpBuyer.id);
      const resv = await reserveOrderPoints(client, acct, { orderId: otpOrderId, points: telegram.points });
      await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [otpOrderId, resv.id]);
      await client.query(
        `INSERT INTO ownline_otp_orders(order_id,user_id,number_id,platform_id,link_token,starts_at,expires_at)
         VALUES($1,$2,$3,'telegram',$4,$5,$6)`,
        [otpOrderId, otpBuyer.id, otpNum.id, otpToken, otpStart450, otpExpires],
      );
    });
    await runPollMessages(db, fixture, [
      {
        messages: [
          {
            externalMessageId: `IN-${randomUUID()}`,
            externalNumberId: otpNum.externalNumberId,
            phoneNumber: otpNum.phoneNumber,
            sender: 'Telegram',
            body: 'Telegram code: 63914',
            receivedAt: new Date(otpSecMs).toISOString(),
            upstreamCreatedAt: new Date(otpSecMs + 850).toISOString(),
          },
        ],
        hasMore: false,
        nextCursor: null,
      },
    ]);
    const link = ownlineOtpLinkSchema.parse(await otp.link(otpToken));
    assert.equal(link.code, '63914');
    assert.equal(link.codeReceivedAt, otpStart450.toISOString());
    await otp.settleDue();
    const settled = ownlineOtpOrderSchema.parse(await otp.detail(otpBuyer.id, otpOrderId));
    assert.equal(settled.status, 'SUCCESS');
    assert.equal(settled.code, '63914');
    assert.equal(settled.codeReceivedAt, otpStart450.toISOString());
  });

  await test('W0-C (OwnLine) enforces strict buyer isolation across handoff, blocks same-second .000Z cross-buyer leakage, and maps REPLACED to UNAVAILABLE', async () => {
    const fixture = await setupRealConnection(db, environment);
    const delivery = new OwnlineDelivery(fixture.workerEnv);

    // 1. Cross-second handoff + gap: Buyer A period -> gap -> Buyer B period.
    const num1 = await addRealNumber(db, fixture, 'c1');
    const buyerA = await addBuyer(db, 'w0c-a');
    const buyerB = await addBuyer(db, 'w0c-b');
    const now = Date.now();
    const aStart = new Date(now - 10 * DAY);
    const leaseA = await addLeasePeriod(db, fixture, buyerA.id, num1, aStart, 'RELEASED', new Date(now - 2 * DAY));
    const bStart = new Date(now - 60_000);
    const leaseB = await addLeasePeriod(db, fixture, buyerB.id, num1, bStart, 'ACTIVE', null);

    const msgAId = `IN-${randomUUID()}`;
    const msgGapId = `IN-${randomUUID()}`;
    const msgBId = `IN-${randomUUID()}`;
    await runPollMessages(db, fixture, [
      {
        messages: [
          {
            externalMessageId: msgAId,
            externalNumberId: num1.externalNumberId,
            phoneNumber: num1.phoneNumber,
            sender: 'Google',
            body: 'G-111111 is your Google verification code.',
            receivedAt: new Date(aStart.getTime() + DAY).toISOString(),
            upstreamCreatedAt: new Date(aStart.getTime() + DAY).toISOString(),
          },
          {
            externalMessageId: msgGapId,
            externalNumberId: num1.externalNumberId,
            phoneNumber: num1.phoneNumber,
            sender: 'Google',
            body: 'G-222222 is your Google verification code.',
            receivedAt: new Date(leaseA.endsAt.getTime() + 60_000).toISOString(),
            upstreamCreatedAt: new Date(leaseA.endsAt.getTime() + 60_000).toISOString(),
          },
          {
            externalMessageId: msgBId,
            externalNumberId: num1.externalNumberId,
            phoneNumber: num1.phoneNumber,
            sender: 'Google',
            body: 'G-333333 is your Google verification code.',
            receivedAt: new Date(bStart.getTime() + 5_000).toISOString(),
            upstreamCreatedAt: new Date(bStart.getTime() + 5_000).toISOString(),
          },
        ],
        hasMore: false,
        nextCursor: null,
      },
    ]);
    const { rows: [gapRow] } = await db.query<{ outcome: string; lease_id: string | null }>(
      `SELECT outcome,lease_id FROM ownline_message_deliveries WHERE provider='pingcode' AND external_message_id=$1`,
      [`${fixture.connectionId}:${msgGapId}`],
    );
    assert.equal(gapRow?.outcome, 'NO_LEASE');
    assert.equal(gapRow?.lease_id, null);

    // 2a. Same-second handoff: A ends at T.200Z, B starts at T.600Z, SMS arrives at T.000Z -> goes to A, NEVER to B!
    const num2 = await addRealNumber(db, fixture, 'c2');
    const secMs2 = Math.floor((now - 5_000) / 1000) * 1000;
    const t200 = new Date(secMs2 + 200);
    const t600 = new Date(secMs2 + 600);
    const leaseA2 = await addLeasePeriod(db, fixture, buyerA.id, num2, new Date(t200.getTime() - 7 * DAY), 'RELEASED', t200);
    const leaseB2 = await addLeasePeriod(db, fixture, buyerB.id, num2, t600, 'ACTIVE', null);
    const handoffSameSecId = `IN-${randomUUID()}`;
    await runPollMessages(db, fixture, [
      {
        messages: [
          {
            externalMessageId: handoffSameSecId,
            externalNumberId: num2.externalNumberId,
            phoneNumber: num2.phoneNumber,
            sender: 'Chase',
            body: 'Your verification code is 551199',
            receivedAt: new Date(secMs2).toISOString(),
            upstreamCreatedAt: new Date(secMs2 + 700).toISOString(),
          },
        ],
        hasMore: false,
        nextCursor: null,
      },
    ]);
    const { rows: [handoffFact] } = await db.query<{ outcome: string; lease_id: string | null }>(
      `SELECT outcome,lease_id FROM ownline_message_deliveries WHERE provider='pingcode' AND external_message_id=$1`,
      [`${fixture.connectionId}:${handoffSameSecId}`],
    );
    assert.equal(handoffFact?.outcome, 'DELIVERED');
    assert.equal(handoffFact?.lease_id, leaseA2.leaseId, 'must belong to prior owner A, never buyer B');

    // 2b. Same-second release guard: A ended before T, released at T.200Z (relisted at T.400Z), B starts at T.600Z, SMS T.000Z -> NO_LEASE!
    const num3 = await addRealNumber(db, fixture, 'c3');
    const secMs3 = Math.floor((now - 6_000) / 1000) * 1000;
    const oldEnd3 = new Date(secMs3 - 10_000);
    await addLeasePeriod(db, fixture, buyerA.id, num3, new Date(oldEnd3.getTime() - 7 * DAY), 'RELEASED', new Date(secMs3 + 200));
    await db.query(
      `INSERT INTO ownline_number_releases(number_id,released_at,relist_available_at,relisted_at,relisted_by,relist_reason)
       VALUES($1,$2,$3,$3,$4,'Same-second cooldown test')`,
      [num3.id, new Date(secMs3 + 200), new Date(secMs3 + 400), fixture.adminId],
    );
    const leaseB3 = await addLeasePeriod(db, fixture, buyerB.id, num3, new Date(secMs3 + 600), 'ACTIVE', null);
    const releaseGuardId = `IN-${randomUUID()}`;
    await runPollMessages(db, fixture, [
      {
        messages: [
          {
            externalMessageId: releaseGuardId,
            externalNumberId: num3.externalNumberId,
            phoneNumber: num3.phoneNumber,
            sender: 'Apple',
            body: 'Your Apple Account code is: 842019',
            receivedAt: new Date(secMs3).toISOString(),
            upstreamCreatedAt: new Date(secMs3 + 750).toISOString(),
          },
        ],
        hasMore: false,
        nextCursor: null,
      },
    ]);
    const { rows: [releaseFact] } = await db.query<{ outcome: string; lease_id: string | null }>(
      `SELECT outcome,lease_id FROM ownline_message_deliveries WHERE provider='pingcode' AND external_message_id=$1`,
      [`${fixture.connectionId}:${releaseGuardId}`],
    );
    assert.equal(releaseFact?.outcome, 'NO_LEASE', 'release guard blocks same-second attribution to B');
    assert.equal(releaseFact?.lease_id, null);

    // 2c. Same-second OTP exclusive guard:
    //     (i) prior lease ended at T.000Z with release at T.200Z (so delivery enters !period -> matchOtpMessage),
    //     (ii) prior same-platform OTP order ended at T.200Z; new OTP starts at T.450Z, SMS at T.000Z -> OTP gets NO code!
    const numOtpGuard = await addRealNumber(db, fixture, 'c-otp');
    const secMsOtp = Math.floor((now - 7_000) / 1000) * 1000;
    await addLeasePeriod(db, fixture, buyerA.id, numOtpGuard, new Date(secMsOtp - 7 * DAY), 'RELEASED', new Date(secMsOtp + 200));
    await db.query(
      `INSERT INTO ownline_number_releases(number_id,released_at,relist_available_at,relisted_at,relisted_by,relist_reason)
       VALUES($1,$2,$3,$3,$4,'OTP same-second release guard')`,
      [numOtpGuard.id, new Date(secMsOtp + 200), new Date(secMsOtp + 300), fixture.adminId],
    );
    const otpBuyer = await addBuyer(db, 'w0c-otp', 500);
    const otpOrderId = randomUUID();
    const otpToken = randomBytes(24).toString('base64url');
    const otpStart = new Date(secMsOtp + 450);
    await db.transaction(async client => {
      const orderNo = await reserveOrderNumber(client, 'ownline', new Date(), 'OL');
      await client.query(
        `INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
           duration_days,window_minutes,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,
           target_number_id,number_snapshot,quote_version,request_payload,fulfillment_status,source_channel,receiving_mode,product_snapshot)
         VALUES($1,$2,$3,'us',NULL,NULL,'Telegram 一次性接码',1,10,10,NULL,15,$4,'OWNLINE','OTP','POINTS','ownline',NULL,$5,$6,1,'{}'::jsonb,
           'PROCESSING','DIRECT','HOSTED','{}'::jsonb)`,
        [otpOrderId, orderNo, otpBuyer.id, randomUUID(), numOtpGuard.id, numOtpGuard.phoneNumber],
      );
      const acct = await lockPointAccount(client, otpBuyer.id);
      const resv = await reserveOrderPoints(client, acct, { orderId: otpOrderId, points: 10 });
      await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [otpOrderId, resv.id]);
      await client.query(
        `INSERT INTO ownline_otp_orders(order_id,user_id,number_id,platform_id,link_token,starts_at,expires_at)
         VALUES($1,$2,$3,'telegram',$4,$5,$6)`,
        [otpOrderId, otpBuyer.id, numOtpGuard.id, otpToken, otpStart, new Date(otpStart.getTime() + 15 * 60_000)],
      );
    });
    await db.transaction(async client => {
      const extMsg = `w0-otp-guard:${randomUUID()}`;
      await client.query(
        `INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,external_number_id,
           external_project_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at,ingested_at)
         VALUES('pingcode',$1,$2,$3,NULL,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb,now(),now())`,
        [extMsg, fixture.connectionId, numOtpGuard.externalNumberId, fixture.agentId, numOtpGuard.id,
          JSON.stringify({ sender: 'Telegram', content: 'Telegram code: 91827', occurredAt: new Date(secMsOtp).toISOString(),
            connectionId: fixture.connectionId, ownerAgentId: fixture.agentId, upstreamAccountId: fixture.connectionId, phoneNumber: numOtpGuard.phoneNumber })],
      );
      await deliverSafely(client, delivery, {
        provider: 'pingcode',
        externalMessageId: extMsg,
        connectionId: fixture.connectionId,
        numberId: numOtpGuard.id,
        occurredAt: new Date(secMsOtp).toISOString(),
        sender: 'Telegram',
        body: 'Telegram code: 91827',
      });
    });
    const { rows: [otpAfter] } = await db.query<{ code: string | null }>(
      'SELECT code FROM ownline_otp_orders WHERE order_id=$1',
      [otpOrderId],
    );
    assert.equal(otpAfter?.code, null, 'OTP same-second exclusive guard blocks code when prior lease/release overlapped [occurredAt, starts_at]');

    // (ii) Prior same-platform OTP order expired at T.200Z; new OTP order starts at T.450Z -> blocked at T.000Z.
    const numOtpPrev = await addRealNumber(db, fixture, 'c-otp-prev');
    const prevOrderId = randomUUID();
    const curOrderId = randomUUID();
    await db.transaction(async client => {
      const prevNo = await reserveOrderNumber(client, 'ownline', new Date(), 'OL');
      await client.query(
        `INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
           duration_days,window_minutes,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,
           target_number_id,number_snapshot,quote_version,request_payload,fulfillment_status,source_channel,receiving_mode,product_snapshot)
         VALUES($1,$2,$3,'us',NULL,NULL,'Telegram 一次性接码',1,10,10,NULL,15,$4,'OWNLINE','OTP','POINTS','ownline',NULL,$5,$6,1,'{}'::jsonb,
           'FAILED','DIRECT','HOSTED','{}'::jsonb)`,
        [prevOrderId, prevNo, buyerA.id, randomUUID(), numOtpPrev.id, numOtpPrev.phoneNumber],
      );
      const acctA = await lockPointAccount(client, buyerA.id);
      const resvA = await reserveOrderPoints(client, acctA, { orderId: prevOrderId, points: 10 });
      await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [prevOrderId, resvA.id]);
      await settleOrderPoints(client, acctA, resvA.id, 'RELEASED');
      await client.query(
        `INSERT INTO ownline_otp_orders(order_id,user_id,number_id,platform_id,status,link_token,starts_at,expires_at,settled_at)
         VALUES($1,$2,$3,'telegram','FAILED',$4,$5,$6,$6)`,
        [prevOrderId, buyerA.id, numOtpPrev.id, randomBytes(24).toString('base64url'), new Date(secMsOtp - 15 * 60_000), new Date(secMsOtp + 200)],
      );

      const curNo = await reserveOrderNumber(client, 'ownline', new Date(), 'OL');
      await client.query(
        `INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
           duration_days,window_minutes,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,
           target_number_id,number_snapshot,quote_version,request_payload,fulfillment_status,source_channel,receiving_mode,product_snapshot)
         VALUES($1,$2,$3,'us',NULL,NULL,'Telegram 一次性接码',1,10,10,NULL,15,$4,'OWNLINE','OTP','POINTS','ownline',NULL,$5,$6,1,'{}'::jsonb,
           'PROCESSING','DIRECT','HOSTED','{}'::jsonb)`,
        [curOrderId, curNo, otpBuyer.id, randomUUID(), numOtpPrev.id, numOtpPrev.phoneNumber],
      );
      const acctB = await lockPointAccount(client, otpBuyer.id);
      const resvB = await reserveOrderPoints(client, acctB, { orderId: curOrderId, points: 10 });
      await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [curOrderId, resvB.id]);
      await client.query(
        `INSERT INTO ownline_otp_orders(order_id,user_id,number_id,platform_id,link_token,starts_at,expires_at)
         VALUES($1,$2,$3,'telegram',$4,$5,$6)`,
        [curOrderId, otpBuyer.id, numOtpPrev.id, randomBytes(24).toString('base64url'), otpStart, new Date(otpStart.getTime() + 15 * 60_000)],
      );
    });
    await db.transaction(async client => {
      const extMsg = `w0-otp-prev:${randomUUID()}`;
      await client.query(
        `INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,external_number_id,
           external_project_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at,ingested_at)
         VALUES('pingcode',$1,$2,$3,NULL,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb,now(),now())`,
        [extMsg, fixture.connectionId, numOtpPrev.externalNumberId, fixture.agentId, numOtpPrev.id,
          JSON.stringify({ sender: 'Telegram', content: 'Telegram code: 44112', occurredAt: new Date(secMsOtp).toISOString(),
            connectionId: fixture.connectionId, ownerAgentId: fixture.agentId, upstreamAccountId: fixture.connectionId, phoneNumber: numOtpPrev.phoneNumber })],
      );
      await deliverSafely(client, delivery, {
        provider: 'pingcode',
        externalMessageId: extMsg,
        connectionId: fixture.connectionId,
        numberId: numOtpPrev.id,
        occurredAt: new Date(secMsOtp).toISOString(),
        sender: 'Telegram',
        body: 'Telegram code: 44112',
      });
    });
    const { rows: [otpPrevAfter] } = await db.query<{ code: string | null }>(
      'SELECT code FROM ownline_otp_orders WHERE order_id=$1',
      [curOrderId],
    );
    assert.equal(otpPrevAfter?.code, null, 'OTP same-second exclusive guard blocks code when prior same-platform OTP order overlapped [occurredAt, starts_at]');

    // Verify HTTP visibility for Buyer A and Buyer B across all leases
    const server = await openOwnlineTestServer(db, environment, { a: buyerA.email, b: buyerB.email });
    try {
      const readMsgs = async (cookie: string, leaseId: string) => {
        const res = await ownlineFetch(server.base, `/ownline/leases/${leaseId}/messages?limit=20`, cookie, environment.values.WEB_ORIGIN);
        assert.equal(res.status, 200);
        return ownlineResponses.messages.parse(await res.json()).data.items;
      };
      const msgsA1 = await readMsgs(server.cookies.a!, leaseA.leaseId);
      const msgsB1 = await readMsgs(server.cookies.b!, leaseB.leaseId);
      const msgsB2 = await readMsgs(server.cookies.b!, leaseB2.leaseId);
      const msgsB3 = await readMsgs(server.cookies.b!, leaseB3.leaseId);
      assert.deepEqual(msgsA1.map(m => m.code), ['111111']);
      assert.deepEqual(msgsB1.map(m => m.code), ['333333']);
      assert.deepEqual(msgsB2, []);
      assert.deepEqual(msgsB3, []);
    } finally {
      await server.close();
    }

    // 3. REPLACED status maps safely to UNAVAILABLE in snapshot and never blocks ACTIVE numbers in same batch.
    const parsedReplaced = pingCodeNumberSchema.parse({
      id: 778899,
      phoneNumber: '+12135550177',
      status: 'REPLACED',
      expiresAt: null,
    });
    assert.equal(parsedReplaced.status, 'UNAVAILABLE');
    const replacedExternal = '77889901';
    const activeExternal = '77889902';
    const activePhone = randomUsPhone();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({
      data: [
        { id: Number(replacedExternal), status: 'REPLACED', expiresAt: null },
        { id: Number(activeExternal), phoneNumber: activePhone, status: 'ACTIVE', expiresAt: new Date(now + 30 * DAY).toISOString() },
      ],
      page: { limit: 100, hasMore: false, nextCursor: null },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    try {
      const httpEnv = Object.create(fixture.workerEnv) as Environment;
      Object.defineProperty(httpEnv, 'values', {
        value: { ...fixture.workerEnv.values, PC_BASE_URL: 'https://pc-snapshot.invalid' },
      });
      const provider = new PcHttpProvider(httpEnv);
      const snap = await provider.snapshot('token', 'ext', async () => {});
      assert.equal(snap.progress.complete, true);
      const replacedRes = snap.resources.find(r => r.external_number_id === replacedExternal);
      const activeRes = snap.resources.find(r => r.external_number_id === activeExternal);
      assert.equal(replacedRes?.source_available, false);
      assert.equal(activeRes?.source_available, true);
      assert.equal(activeRes?.phone_number, activePhone);

      // Run PcWorker snapshot + poll with this mixed batch and verify ACTIVE number persists ONLINE while REPLACED is skipped/OFFLINE.
      const inbox = new WebhookInbox(db, fixture.workerEnv, undefined!, undefined!, delivery);
      const snapWorker = new PcWorker(db, fixture.workerEnv, {} as never, inbox, {
        snapshot: async () => snap,
        messages: async () => ({ messages: [], page: { hasMore: false, nextCursor: null } }),
      } as never, {} as never);
      await db.query('UPDATE upstream_accounts SET next_poll_at=now(),poll_claim_id=NULL,poll_claim_deadline=NULL WHERE id=$1', [fixture.connectionId]);
      const claimed = await claimPollCandidate(db, {
        storefrontId: 'ownline',
        applicationId: fixture.workerEnv.values.PC_APPLICATION_ID!,
        issuer: fixture.workerEnv.values.PC_ISSUER!,
        provider: 'pingcode',
        claimId: randomUUID(),
        scope: { mode: 'list', ids: [fixture.connectionId], exclude: [] },
      });
      assert.ok(claimed);
      await (snapWorker as unknown as { poll: (row: ConnectionRow) => Promise<void> }).poll(claimed);
      const { rows: [activeNumberRow] } = await db.query<{ id: string; resource_status: string }>(
        `SELECT n.id,n.resource_status FROM phone_numbers n
         JOIN provider_resource_bindings b ON b.number_id=n.id
         WHERE b.provider='pingcode' AND b.external_number_id=$1`,
        [activeExternal],
      );
      assert.equal(activeNumberRow?.resource_status, 'ONLINE', 'ACTIVE number in same batch as REPLACED must be persisted ONLINE');
      // Sanity check mapPingCodeInbound still works cleanly on valid inbound payloads.
      const mapped = mapPingCodeInbound({
        id: `IN-${randomUUID()}`, direction: 'INBOUND', numberId: Number(activeExternal), phoneNumber: activePhone,
        counterparty: 'Venmo', content: '1234 is your Venmo phone verification code.', status: 'RECEIVED',
        occurredAt: new Date(now - 1000).toISOString(), createdAt: new Date(now - 500).toISOString(),
      });
      assert.equal(mapped.externalNumberId, activeExternal);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}
