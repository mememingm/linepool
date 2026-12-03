/// <reference lib="es2024.promise" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { gzipSync } from 'node:zlib';
import { randomInt, randomUUID } from 'node:crypto';
import { Database } from '../../src/database.js';
import { Environment } from '../../src/environment.js';
import { creditPoints, lockPointAccount } from '../../src/points-wallet.js';
import { OwnlineDelivery, deliverSafely } from '../../src/ownline/delivery.js';
import { OwnlineOtp, otpPoolSql } from '../../src/ownline/otp.js';
import { availableNumber, availableNumbersSql } from '../../src/ownline/commerce-common.js';
import { OwnlineHeroSms, type HeroSmsReply } from '../../src/ownline/herosms.js';
import { openOwnlineTestServer } from './ownline-test-server.js';

/**
 * HeroSMS partner Protocol API (migration 083) on the disposable OwnLine database: pool eligibility, OwnLine exclusion,
 * GET_COUNT / GET_NUMBER / FINISH_ACTIVATION semantics, PUSH_SMS delivery against a local mock HeroSMS, and the HTTP
 * surface (key, gzip, numeric JSON types).
 */

const INBOUND = 'itest-herosms-inbound-key-0123456789';
const OUTBOUND = 'itest-herosms-outbound-key-9876543210';
const SERVICES = ['dr', 'tg', 'wa', 'go', 'lf', 'ds', 'tw', 'ig'];

type Official = { shopId: string; connectionId: string; provider: string; agentId: string | null };

/** Same isolated configuration as run.ts, plus HeroSMS switched on (or the given overrides). */
function heroEnvironment(base: Environment, overrides: Record<string, string> = {}) {
  const previous = process.env;
  try {
    process.env = {
      NODE_ENV: 'development', SITE_ID: 'ownline', DATABASE_URL: base.values.DATABASE_URL, PC_MODE: 'mock',
      LOCAL_SANDBOX: 'true', PROCESS_ROLE: 'api', ADMIN_POINTS_GRANT_ENABLED: 'true',
      PC_BASE_URL: 'http://127.0.0.1:1', PC_CLIENT_SECRET: 'itest-local-unused', PC_APPLICATION_ID: 'mock-ownline',
      PC_ISSUER: 'mock-pinclode', PC_AUTH_CALLBACK_URL: 'http://127.0.0.1:5198/api/pc/auth/callback', PC_NUMBER_REGION: 'us',
      HEROSMS_ENABLED: 'true', HEROSMS_INBOUND_KEY: INBOUND, HEROSMS_OUTBOUND_KEY: OUTBOUND,
      HEROSMS_SERVICES: SERVICES.join(','), HEROSMS_COUNTRY: 'usa',
      ...overrides,
    };
    return new Environment();
  } finally {
    process.env = previous;
  }
}

async function official(db: Database): Promise<Official> {
  const { rows: [row] } = await db.query<{ shop_id: string; connection_id: string; provider: string; agent_id: string | null }>(
    `SELECT shop.id AS shop_id,shop.connection_id,account.provider,account.agent_id FROM shops shop
      JOIN upstream_accounts account ON account.id=shop.connection_id
      WHERE shop.site_id='ownline' AND shop.kind='OFFICIAL' AND shop.status='ACTIVE'`);
  assert.ok(row, 'OwnLine seed must create an active official shop');
  return { shopId: row.shop_id, connectionId: row.connection_id, provider: row.provider, agentId: row.agent_id };
}

/** A fresh unlisted number on `connectionId`; `area` fixes the digits after the country code. */
async function freshNumber(db: Database, connectionId: string, provider: string, area = `${randomInt(2, 10)}${randomInt(10, 100)}`) {
  const id = randomUUID();
  const number = `+1${area}${randomInt(2, 10)}${randomInt(0, 1_000_000).toString().padStart(6, '0')}`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities)
      VALUES($1,'us',$2,$3,'ONLINE',now()+interval '20 days',ARRAY['NUMBER_LEASE'])`, [id, number, connectionId]);
    await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
      VALUES($1,$2,$3,NULL)`, [provider, `itest-herosms:${id}`, id]);
  });
  return { id, number, digits: number.replace(/\D/g, '') };
}

async function user(db: Database, points = 0) {
  const userId = randomUUID();
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name) VALUES($1,$2,'itest-no-login','HeroSMS itest')`,
      [userId, `itest-herosms-${userId}@example.invalid`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [userId]);
    if (points > 0) await creditPoints(client, await lockPointAccount(client, userId), {
      points, type: 'SEED_CREDIT', businessId: `itest-herosms-funding:${userId}`, description: 'HeroSMS integration funding',
    });
  });
  return userId;
}

/** Stores a PinClode receipt and runs the real delivery path for it (the path the receive webhook uses). */
async function sms(db: Database, environment: Environment, base: Official, numberId: string, sender: string, body: string,
  externalMessageId = `itest-herosms:${randomUUID()}`) {
  const { rows: [binding] } = await db.query<{ external_number_id: string; phone_number: string }>(
    `SELECT b.external_number_id,n.phone_number FROM provider_resource_bindings b JOIN phone_numbers n ON n.id=b.number_id
      WHERE b.number_id=$1`, [numberId]);
  const occurredAt = new Date();
  await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,external_number_id,
      external_project_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at,ingested_at)
    VALUES($1,$2,$3,$4,NULL,$3,$5,$6,'CONNECTION_IMPORTED',$7::jsonb,now(),now()) ON CONFLICT DO NOTHING`,
  [base.provider, externalMessageId, base.connectionId, binding!.external_number_id, base.agentId, numberId,
    JSON.stringify({ sender, content: body, occurredAt: occurredAt.toISOString(), connectionId: base.connectionId,
      ownerAgentId: base.agentId, upstreamAccountId: base.connectionId, phoneNumber: binding!.phone_number })]);
  const delivery = new OwnlineDelivery(environment);
  await db.transaction(client => deliverSafely(client, delivery, {
    provider: base.provider, externalMessageId, connectionId: base.connectionId, numberId,
    occurredAt: occurredAt.toISOString(), sender, body,
  }));
  return externalMessageId;
}

const body = (reply: HeroSmsReply) => reply.body as Record<string, unknown> & { status: string };

export async function runOwnlineHeroSmsTests(db: Database, mock: Environment) {
  const environment = heroEnvironment(mock);
  const herosms = new OwnlineHeroSms(db, environment);
  const base = await official(db);
  const admin = await user(db);
  const call = (request: Record<string, unknown>) => herosms.handle({ key: INBOUND, ...request });
  const getNumber = (service: string, extra: Record<string, unknown> = {}) => call({
    action: 'GET_NUMBER', country: 'usa', operator: 'any', service, sum: 0.5, currency: 840, activationType: 'SMS', ...extra,
  });
  const finish = (activationId: unknown, status: unknown) => call({ action: 'FINISH_ACTIVATION', activationId, status });
  const counts = async () => {
    const reply = body(await call({ action: 'GET_COUNT' }));
    assert.equal(reply.status, 'SUCCESS');
    const map = reply.countMap as Record<string, Record<string, Record<string, { SMS: number }>>>;
    assert.deepEqual(Object.keys(map), ['usa']);
    assert.deepEqual(Object.keys(map.usa!), ['any']);
    const result: Record<string, number> = {};
    for (const [service, value] of Object.entries(map.usa!.any!)) {
      assert.equal(typeof value.SMS, 'number');
      result[service] = value.SMS;
    }
    return result;
  };
  /** Ends every open activation (as HeroSMS would, status 5) and empties the pool, so each case controls its own stock. */
  const resetPool = async () => {
    const { rows } = await db.query<{ id: string }>("SELECT id FROM ownline_herosms_activations WHERE status='ACTIVE'");
    for (const row of rows) assert.equal(body(await finish(Number(row.id), 5)).status, 'SUCCESS');
    await db.query(`UPDATE ownline_herosms_numbers SET enabled=false,disabled_at=now(),updated_at=now() WHERE enabled`);
  };
  const pool = async (count: number, area?: string) => {
    const numbers = [];
    for (let index = 0; index < count; index += 1) numbers.push(await freshNumber(db, base.connectionId, base.provider, area));
    const result = await herosms.add(admin, { numberIds: numbers.map(item => item.id) });
    assert.deepEqual(result.rejected, []);
    return numbers;
  };

  await test('HS1 pool eligibility: official, idle, no lease/lock/one-time use and no OwnLine activity in 60 days', async () => {
    const fresh = await freshNumber(db, base.connectionId, base.provider);
    const eligible = await herosms.eligible({ search: fresh.digits, limit: 10 });
    assert.deepEqual(eligible.items.map(item => item.numberId), [fresh.id]);
    assert.deepEqual(await herosms.add(admin, { numbers: [fresh.number] }), { added: [fresh.id], rejected: [] });
    assert.deepEqual((await herosms.add(admin, { numberIds: [fresh.id] })).rejected, [{ numberId: fresh.id, reason: 'ALREADY_IN_POOL' }]);
    assert.equal((await herosms.eligible({ search: fresh.digits, limit: 10 })).items.length, 0, 'a pool number is no longer listed as eligible');

    const { rows: [agentShop] } = await db.query<{ connection_id: string; provider: string }>(
      `SELECT s.connection_id,a.provider FROM shops s JOIN upstream_accounts a ON a.id=s.connection_id
        WHERE s.site_id='ownline' AND s.kind='AGENT' LIMIT 1`);
    assert.ok(agentShop, 'seed must contain an agent shop');
    const foreign = await freshNumber(db, agentShop.connection_id, agentShop.provider);
    assert.deepEqual((await herosms.add(admin, { numberIds: [foreign.id] })).rejected, [{ numberId: foreign.id, reason: 'NOT_OFFICIAL' }]);

    const locked = await freshNumber(db, base.connectionId, base.provider);
    const holder = await user(db);
    await db.query(`INSERT INTO ownline_number_locks(user_id,number_id,expires_at) VALUES($1,$2,now()+interval '10 minutes')`, [holder, locked.id]);
    assert.deepEqual((await herosms.add(admin, { numberIds: [locked.id] })).rejected, [{ numberId: locked.id, reason: 'LOCKED' }]);
    // The database refuses it too, whoever writes the row.
    await assert.rejects(db.query('INSERT INTO ownline_herosms_numbers(number_id) VALUES($1)', [locked.id]), /OWNLINE_HEROSMS_INELIGIBLE:LOCKED/);
    await db.query('DELETE FROM ownline_number_locks WHERE number_id=$1', [locked.id]);
    assert.deepEqual((await herosms.add(admin, { numberIds: [locked.id] })).added, [locked.id]);

    // One-time codes: waiting blocks, a recent (failed) order blocks for 60 days, an older one does not.
    const otp = new OwnlineOtp(db, environment);
    // Settle one-time orders the OTP suite left waiting, so the number picked below has only this test's order.
    await db.query(`UPDATE ownline_otp_orders SET starts_at=now()-interval '20 minutes',expires_at=now()-interval '5 minutes' WHERE status='WAITING'`);
    for (;;) {
      const settled = await otp.settleDue();
      if (settled.captured + settled.released === 0) break;
    }
    const buyer = await user(db, 1000);
    const { items } = await otp.platforms();
    const google = items.find(item => item.id === 'google');
    assert.ok(google);
    const order = await otp.create(buyer, { platformId: 'google', quoteVersion: google.quoteVersion }, `herosms-${randomUUID()}`);
    const { rows: [otpRow] } = await db.query<{ number_id: string }>('SELECT number_id FROM ownline_otp_orders WHERE order_id=$1', [order.id]);
    const otpNumber = otpRow!.number_id;
    const blocker = async (numberId: string) =>
      (await db.query<{ reason: string | null }>('SELECT ownline_herosms_join_blocker($1) AS reason', [numberId])).rows[0]!.reason;
    assert.deepEqual((await herosms.add(admin, { numberIds: [otpNumber] })).rejected, [{ numberId: otpNumber, reason: 'OTP_WAITING' }]);
    await db.query(`UPDATE ownline_otp_orders SET starts_at=now()-interval '20 minutes',expires_at=now()-interval '5 minutes' WHERE order_id=$1`, [order.id]);
    await otp.settleDue();
    assert.equal(await blocker(otpNumber), 'RECENT_OTP');
    // Any other one-time order on that number from earlier suites ages out too, so only this rule is measured.
    await db.query(`UPDATE ownline_otp_orders SET created_at=now()-interval '61 days',starts_at=now()-interval '61 days',
        expires_at=now()-interval '61 days'+interval '15 minutes',settled_at=now()-interval '61 days' WHERE number_id=$1 AND status<>'WAITING'`, [otpNumber]);
    assert.equal(await blocker(otpNumber), null);

    // Leases: an ACTIVE/HELD lease blocks; a released one blocks until 60 days after its last activity.
    const { rows: [leased] } = await db.query<{ id: string; number_id: string }>(
      `SELECT l.id,l.number_id FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
        JOIN shops s ON s.connection_id=n.upstream_account_id AND s.kind='OFFICIAL'
        WHERE l.status IN ('ACTIVE','HELD') LIMIT 1`);
    assert.ok(leased, 'earlier suites leave at least one official lease');
    assert.equal(await blocker(leased.number_id), 'LEASED');
    const rollback = new Error('herosms-itest-rollback');
    await assert.rejects(db.transaction(async client => {
      await client.query(`UPDATE ownline_leases SET status='RELEASED',released_at=now() WHERE id=$1`, [leased.id]);
      const reason = async () => (await client.query<{ reason: string | null }>('SELECT ownline_herosms_join_blocker($1) AS reason', [leased.number_id])).rows[0]!.reason;
      assert.equal(await reason(), 'RECENT_LEASE');
      await client.query(`UPDATE ownline_lease_periods SET starts_at=starts_at-interval '400 days',ends_at=ends_at-interval '400 days' WHERE number_id=$1`, [leased.number_id]);
      await client.query(`UPDATE ownline_leases SET created_at=created_at-interval '400 days',started_at=started_at-interval '400 days',
          expires_at=expires_at-interval '400 days',hold_until=hold_until-interval '400 days',released_at=now()-interval '61 days'
        WHERE number_id=$1`, [leased.number_id]);
      assert.equal(await reason(), null);
      throw rollback;
    }), (error: unknown) => error === rollback);
  });

  await test('HS2 OwnLine never sells a pool number, nor one within 60 days of leaving the pool', async () => {
    await resetPool();
    const reserved = await freshNumber(db, base.connectionId, base.provider);
    const inOtpPool = async (numberId: string) => Boolean((await db.query(`SELECT 1 FROM (${otpPoolSql()}) p WHERE id=$2`, ['telegram', numberId])).rowCount);
    assert.equal(await inOtpPool(reserved.id), true);

    // A number the official shop is selling right now (listed, sellable) is delisted when it joins the pool.
    const { rows: [selling] } = await db.query<{ id: string }>(
      `SELECT av.id FROM (${availableNumbersSql()}) av WHERE ownline_herosms_join_blocker(av.id) IS NULL ORDER BY av.id LIMIT 1`, [base.shopId]);
    assert.ok(selling, 'the official shop must have a sellable number');
    const inShop = async (numberId: string) => Boolean((await db.query(`SELECT 1 FROM (${availableNumbersSql()}) av WHERE id=$2`, [base.shopId, numberId])).rowCount);
    assert.equal(await inShop(selling.id), true);

    assert.deepEqual((await herosms.add(admin, { numberIds: [reserved.id, selling.id] })).rejected, []);
    assert.equal(await inOtpPool(reserved.id), false, 'one-time codes skip pool numbers');
    assert.equal(await inShop(selling.id), false, 'whole-number sales, holds and trials skip pool numbers');
    assert.equal(await availableNumber(db, base.shopId, selling.id), null);
    const { rows: [listing] } = await db.query<{ listed: boolean }>('SELECT listed FROM ownline_number_listings WHERE number_id=$1', [selling.id]);
    assert.equal(listing?.listed, false);
    // Backstops: every allocation table refuses the number.
    const holder = await user(db);
    await assert.rejects(db.query(`INSERT INTO ownline_number_locks(user_id,number_id,expires_at) VALUES($1,$2,now()+interval '5 minutes')`,
      [holder, reserved.id]), /OWNLINE_HEROSMS_RESERVED/);
    await assert.rejects(db.query('UPDATE ownline_number_listings SET listed=true WHERE number_id=$1', [selling.id]), /OWNLINE_HEROSMS_RESERVED/);
    await assert.rejects(db.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by) VALUES($1,$2,true,$3)`,
      [reserved.id, base.shopId, admin]), /OWNLINE_HEROSMS_RESERVED/);

    // Leaving the pool keeps the number out of OwnLine for 60 days.
    await herosms.disable(admin, reserved.id);
    await herosms.disable(admin, selling.id);
    assert.equal(await inOtpPool(reserved.id), false);
    await assert.rejects(db.query('UPDATE ownline_number_listings SET listed=true WHERE number_id=$1', [selling.id]), /OWNLINE_HEROSMS_RESERVED/);
    await db.query(`UPDATE ownline_herosms_numbers SET disabled_at=now()-interval '61 days' WHERE number_id=ANY($1::uuid[])`, [[reserved.id, selling.id]]);
    assert.equal(await inOtpPool(reserved.id), true);
    await db.query('UPDATE ownline_number_listings SET listed=true WHERE number_id=$1', [selling.id]);
    assert.equal(await inShop(selling.id), true);
  });

  await test('HS3 GET_COUNT reports exactly what GET_NUMBER can issue, and 0 for services without numbers', async () => {
    await resetPool();
    assert.deepEqual(await counts(), Object.fromEntries(SERVICES.map(service => [service, 0])));
    const numbers = await pool(3);
    assert.deepEqual(await counts(), Object.fromEntries(SERVICES.map(service => [service, 3])));
    const issued: number[] = [];
    for (;;) {
      const reply = body(await getNumber('tg'));
      if (reply.status === 'NO_NUMBERS') break;
      assert.equal(reply.status, 'SUCCESS');
      issued.push(reply.number as number);
      assert.ok(issued.length <= 3);
    }
    assert.deepEqual([...issued].sort(), numbers.map(item => Number(item.digits)).sort());
    // A number in an activation is unavailable to every service: counts are simultaneous availability.
    assert.deepEqual(await counts(), Object.fromEntries(SERVICES.map(service => [service, 0])));
    const { rows } = await db.query<{ id: string }>("SELECT id FROM ownline_herosms_activations WHERE status='ACTIVE'");
    for (const row of rows) assert.equal(body(await finish(Number(row.id), 4)).status, 'SUCCESS');
    assert.deepEqual(await counts(), Object.fromEntries(SERVICES.map(service => [service, 3])));
  });

  await test('HS4 30 concurrent identical GET_NUMBER requests never issue the same number twice', async () => {
    await resetPool();
    const numbers = await pool(12);
    const replies = (await Promise.all(Array.from({ length: 30 }, () => getNumber('wa')))).map(body);
    const success = replies.filter(reply => reply.status === 'SUCCESS');
    assert.equal(success.length, 12);
    assert.equal(replies.filter(reply => reply.status === 'NO_NUMBERS').length, 18);
    assert.equal(new Set(success.map(reply => reply.number)).size, 12, 'every number is issued once');
    assert.equal(new Set(success.map(reply => reply.activationId)).size, 12);
    assert.deepEqual(success.map(reply => reply.number as number).sort(), numbers.map(item => Number(item.digits)).sort());
    const { rows: [active] } = await db.query<{ activations: number; numbers: number }>(
      "SELECT count(*)::int AS activations,count(DISTINCT number_id)::int AS numbers FROM ownline_herosms_activations WHERE status='ACTIVE'");
    assert.deepEqual(active, { activations: 12, numbers: 12 });
  });

  await test('HS5 exceptionPhoneSet prefixes are never issued', async () => {
    await resetPool();
    const excluded = await pool(2, '555');
    const allowed = await pool(2, '556');
    const first = body(await getNumber('go', { exceptionPhoneSet: ['1555'] }));
    const second = body(await getNumber('go', { exceptionPhoneSet: ['1555', '1999'] }));
    const third = body(await getNumber('go', { exceptionPhoneSet: ['1555'] }));
    assert.deepEqual([first.status, second.status, third.status], ['SUCCESS', 'SUCCESS', 'NO_NUMBERS']);
    assert.deepEqual([first.number, second.number].sort(), allowed.map(item => Number(item.digits)).sort());
    assert.ok([first, second].every(reply => String(reply.number).startsWith('1556')));
    // Without the exception the other two are still available.
    assert.equal((await counts()).go, 2);
    assert.ok(excluded.every(item => item.digits.startsWith('1555')));
  });

  await test('HS6 FINISH_ACTIVATION is idempotent and never changes a finished activation', async () => {
    await resetPool();
    await pool(1);
    const issued = body(await getNumber('lf'));
    assert.equal(issued.status, 'SUCCESS');
    assert.deepEqual(body(await finish(issued.activationId, 3)), { status: 'SUCCESS' });
    assert.deepEqual(body(await finish(issued.activationId, 3)), { status: 'SUCCESS' });
    assert.deepEqual(body(await finish(String(issued.activationId), 4)), { status: 'SUCCESS' });
    const { rows: [row] } = await db.query<{ status: string; finish_status: number }>(
      'SELECT status,finish_status FROM ownline_herosms_activations WHERE id=$1', [issued.activationId]);
    assert.deepEqual(row, { status: 'FINISHED', finish_status: 3 });
    assert.deepEqual(body(await finish(999_999_999, 3)), { status: 'ERROR', error: 'ACTIVATION_NOT_FOUND' });
    assert.deepEqual(body(await finish(issued.activationId, 2)), { status: 'ERROR', error: 'BAD_STATUS' });
  });

  await test('HS7 status 1/3 stop a service for good; four cancellations (4/15) stop it; 5 only releases', async () => {
    await resetPool();
    await pool(1);
    const cycle = async (service: string, status: number) => {
      const issued = body(await getNumber(service));
      assert.equal(issued.status, 'SUCCESS', `${service} must be issuable before finishing with ${status}`);
      assert.equal(body(await finish(issued.activationId, status)).status, 'SUCCESS');
    };
    await cycle('tg', 3);
    let now = await counts();
    assert.equal(now.tg, 0);
    assert.equal(now.wa, 1);
    assert.equal(body(await getNumber('tg')).status, 'NO_NUMBERS');
    await cycle('wa', 1);
    assert.equal((await counts()).wa, 0);
    for (let cancel = 1; cancel <= 3; cancel += 1) {
      await cycle('ds', cancel % 2 ? 4 : 15);
      assert.equal((await counts()).ds, 1, `still offered after ${cancel} cancellations`);
    }
    await cycle('ds', 4);
    assert.equal((await counts()).ds, 0);
    assert.equal(body(await getNumber('ds')).status, 'NO_NUMBERS');
    await cycle('go', 5);
    now = await counts();
    assert.equal(now.go, 1);
    assert.equal(now.ig, 1);
  });

  await test('HS8 PUSH_SMS: every SMS of an active activation is delivered once, retried every 10 s until SUCCESS', async () => {
    await resetPool();
    const requests: { headers: IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
    const answers: (() => { status: number; body: string })[] = [
      () => ({ status: 200, body: JSON.stringify({ status: 'ERROR', error: 'TEMPORARY' }) }),
      () => ({ status: 502, body: 'Bad gateway' }),
    ];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        requests.push({ headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> });
        assert.equal(request.url, '/agent/api/sms');
        const answer = answers.shift()?.() ?? { status: 200, body: JSON.stringify({ status: 'SUCCESS' }) };
        response.writeHead(answer.status, { 'Content-Type': 'application/json' }).end(answer.body);
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const pushing = new OwnlineHeroSms(db, heroEnvironment(mock, { HEROSMS_API_BASE: `http://127.0.0.1:${address.port}` }));
      const [number] = await pool(1);
      const idle = await freshNumber(db, base.connectionId, base.provider);
      await sms(db, environment, base, idle.id, 'Telegram', 'Telegram code 11111 (no activation: never pushed)');
      const issued = body(await getNumber('tg'));
      assert.equal(issued.status, 'SUCCESS');
      const text = 'Telegram code: 58213. Do not give this code to anyone, even if they say they are from Telegram!';
      const external = await sms(db, environment, base, number!.id, '+1 (234) 555-0100', text);
      await sms(db, environment, base, number!.id, '+1 (234) 555-0100', text, external); // the same receipt again
      const outbox = async () => (await db.query<{ id: string; status: string; attempts: number; due_in: number }>(
        `SELECT id,status,attempts,EXTRACT(EPOCH FROM next_attempt_at-now())::float AS due_in FROM ownline_herosms_sms_outbox
          WHERE activation_id=$1 ORDER BY id`, [issued.activationId])).rows;
      assert.equal((await outbox()).length, 1, 'one outbox row per stored SMS');
      assert.equal((await db.query('SELECT 1 FROM ownline_herosms_sms_outbox o JOIN ownline_messages m ON m.id=o.message_id WHERE m.number_id=$1', [idle.id])).rowCount, 0);

      assert.deepEqual(await pushing.pushDue(), { delivered: 0, failed: 1 });
      let [row] = await outbox();
      assert.equal(row!.status, 'PENDING');
      assert.ok(row!.due_in > 8 && row!.due_in <= 10.5, `retry is scheduled 10 s later (got ${row!.due_in})`);
      assert.deepEqual(await pushing.pushDue(), { delivered: 0, failed: 0 }, 'not resent before the retry time');
      await db.query('UPDATE ownline_herosms_sms_outbox SET next_attempt_at=now() WHERE id=$1', [row!.id]);
      assert.deepEqual(await pushing.pushDue(), { delivered: 0, failed: 1 });
      await db.query('UPDATE ownline_herosms_sms_outbox SET next_attempt_at=now() WHERE id=$1', [row!.id]);
      assert.deepEqual(await pushing.pushDue(), { delivered: 1, failed: 0 });
      [row] = await outbox();
      assert.equal(row!.status, 'DELIVERED');
      assert.equal(row!.attempts, 3);
      await db.query('UPDATE ownline_herosms_sms_outbox SET next_attempt_at=now()-interval \'1 minute\'');
      assert.deepEqual(await pushing.pushDue(), { delivered: 0, failed: 0 }, 'a delivered SMS is never sent again');

      assert.equal(requests.length, 3);
      for (const request of requests) {
        assert.deepEqual(request.body, { action: 'PUSH_SMS', key: OUTBOUND, smsId: Number(row!.id), phone: issued.number,
          phoneFrom: '+1 (234) 555-0100', text });
        assert.equal(typeof request.body.smsId, 'number');
        assert.equal(typeof request.body.phone, 'number');
        assert.equal(request.headers['user-agent'], 'OwnLine-HeroSMS/1.0');
        assert.match(String(request.headers['content-type']), /application\/json/);
      }
      // After FINISH_ACTIVATION new SMS on the number are no longer pushed.
      assert.equal(body(await finish(issued.activationId, 3)).status, 'SUCCESS');
      await sms(db, environment, base, number!.id, 'Telegram', 'Telegram code 22222 after the activation ended');
      assert.equal((await outbox()).length, 1);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  await test('HS9 HTTP surface: bad key rejected, gzip in and out, numeric JSON fields, malformed JSON and disabled switch', async () => {
    await resetPool();
    await pool(2);
    const server = await openOwnlineTestServer(db, environment, {});
    try {
      const url = `${server.base}/partners/herosms`;
      const post = (payload: string | Blob, headers: Record<string, string> = {}) =>
        fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'HeroSMS-itest', ...headers }, body: payload });

      const bad = await post(JSON.stringify({ action: 'GET_COUNT', key: 'wrong-key-wrong-key' }));
      assert.equal(bad.status, 403);
      assert.deepEqual(await bad.json(), { status: 'ERROR', error: 'BAD_KEY' });
      const missing = await post(JSON.stringify({ action: 'GET_COUNT' }));
      assert.equal(missing.status, 403);

      const zipped = await post(new Blob([new Uint8Array(gzipSync(Buffer.from(JSON.stringify({ action: 'GET_COUNT', key: INBOUND }))))]),
        { 'Content-Encoding': 'gzip', 'Accept-Encoding': 'gzip' });
      assert.equal(zipped.status, 200);
      assert.equal(zipped.headers.get('content-encoding'), 'gzip');
      const count = await zipped.json() as { status: string; countMap: { usa: { any: Record<string, { SMS: number }> } } };
      assert.equal(count.status, 'SUCCESS');
      assert.equal(count.countMap.usa.any.tg!.SMS, 2);

      // Any Content-Type is read as JSON; numbers go out as JSON numbers, never strings.
      const issued = await post(JSON.stringify({ action: 'GET_NUMBER', key: INBOUND, country: 'usa', operator: 'any', service: 'tw',
        sum: 0.35, currency: 840, activationType: 'SMS' }), { 'Content-Type': 'text/plain' });
      assert.equal(issued.status, 200);
      const raw = await issued.text();
      assert.match(raw, /"number":\d{11}[,}]/);
      assert.match(raw, /"activationId":\d+[,}]/);
      const parsed = JSON.parse(raw) as { status: string; number: unknown; activationId: unknown };
      assert.equal(parsed.status, 'SUCCESS');
      assert.equal(typeof parsed.number, 'number');
      assert.equal(typeof parsed.activationId, 'number');
      const done = await post(JSON.stringify({ action: 'FINISH_ACTIVATION', key: INBOUND, activationId: parsed.activationId, status: 4 }));
      assert.deepEqual(await done.json(), { status: 'SUCCESS' });

      const malformed = await post('{"action":');
      assert.equal(malformed.status, 400);
      assert.deepEqual(await malformed.json(), { status: 'ERROR', error: 'INVALID_JSON' });
      const unknown = await post(JSON.stringify({ action: 'GET_SOMETHING', key: INBOUND }));
      assert.deepEqual(await unknown.json(), { status: 'ERROR', error: 'UNKNOWN_ACTION' });
    } finally {
      await server.close();
    }
    const disabled = new OwnlineHeroSms(db, heroEnvironment(mock, { HEROSMS_ENABLED: 'false' }));
    assert.deepEqual(await disabled.handle({ action: 'GET_COUNT', key: INBOUND }), { httpStatus: 404, body: { status: 'ERROR', error: 'DISABLED' } });
  });

  await test('HS10 only SMS activations for the configured country, operator "any" and services are issued', async () => {
    await resetPool();
    await pool(1);
    assert.equal(body(await getNumber('tg', { activationType: 'RENT_SMS', estimatedDate: '2026-12-31T12:00:00' })).status, 'NO_NUMBERS');
    assert.equal(body(await getNumber('tg', { country: 'england' })).status, 'NO_NUMBERS');
    assert.equal(body(await getNumber('tg', { operator: 'vodafone' })).status, 'NO_NUMBERS');
    assert.equal(body(await getNumber('zz')).status, 'NO_NUMBERS');
    assert.equal(body(await getNumber('tg', { country: 'USA', operator: 'Any' })).status, 'SUCCESS');
    assert.equal(body(await call({ action: 'GET_NUMBER', country: 'usa' })).status, 'ERROR');
    await resetPool();
  });
}
