import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import { ownlineBuyerApiNumbersSchema, ownlineBuyerKeyCreatedSchema, ownlineBuyerKeyStateSchema } from '@linepool/contracts/ownline';
import type { Database } from '../../src/database.js';
import { Environment } from '../../src/environment.js';
import { ApiFailure } from '../../src/http.js';
import { creditPoints, lockPointAccount } from '../../src/points-wallet.js';
import { OwnlineAnalytics } from '../../src/ownline/analytics.js';
import { OwnlineDelivery, deliverSafely, findOwnlineDeliveryCandidates, processOwnlineDeliveryCandidate } from '../../src/ownline/delivery.js';
import { OwnlineForwarding } from '../../src/ownline/forwarding.js';
import {
  ForwardSendError, OwnlineForwardSenders, validateForwardDestination,
} from '../../src/ownline/forward-senders.js';
import { OwnlineHolds } from '../../src/ownline/holds.js';
import { OwnlineOrdering } from '../../src/ownline/ordering.js';
import { WebhookInbox } from '../../src/providers/webhook-inbox.js';
import { openOwnlineTestServer, ownlineHostFetch } from './ownline-test-server.js';

type BaseFixture = { shopId: string; connectionId: string; provider: string; agentId: string };
type BuyerFixture = { id: string; email: string };
type NumberFixture = { id: string; number: string; externalNumberId: string };
type LeaseFixture = NumberFixture & { leaseId: string };
type ForwardJob = { id: string; target_id: string; message_id: string; status: string; attempts: number;
  next_attempt_at: Date; aggregate_count: number; last_error: string | null };
type ApiBody = { data?: unknown; error?: { code?: string; message?: string } };
type HttpResult = { response: Response; body: ApiBody; text: string };
type AgentShop = { shopId: string; host: string };

function apiCode(error: unknown): string | undefined {
  if (!(error instanceof ApiFailure)) return undefined;
  const body = error.getResponse();
  if (!body || typeof body !== 'object' || !('error' in body)) return undefined;
  const detail = body.error;
  return detail && typeof detail === 'object' && 'code' in detail && typeof detail.code === 'string' ? detail.code : undefined;
}

function expectApiCode(code: string) {
  return (error: unknown) => {
    assert.equal(apiCode(error), code);
    return true;
  };
}

function apiData<T>(body: ApiBody): T {
  assert.ok(body.data !== undefined, `successful response has data: ${JSON.stringify(body)}`);
  return body.data as T;
}

async function fixture(db: Database): Promise<BaseFixture> {
  await db.query(`INSERT INTO regions(id,name,english,prefix,area) VALUES('us','United States','United States','+1','North America')
    ON CONFLICT(id) DO NOTHING`);
  const { rows: [shop] } = await db.query<{ shop_id: string; connection_id: string; provider: string; agent_id: string }>(`SELECT s.id AS shop_id,s.connection_id,a.provider,a.agent_id
    FROM shops s JOIN upstream_accounts a ON a.id=s.connection_id
    WHERE s.site_id='ownline' AND s.kind='OFFICIAL' AND s.status='ACTIVE' ORDER BY s.created_at,s.id LIMIT 1`);
  assert.ok(shop, 'seeded active official OwnLine shop is required');
  await db.query(`INSERT INTO ownline_plan_durations(days,enabled,sort_order) VALUES(7,true,-1)
    ON CONFLICT(days) DO UPDATE SET enabled=true,updated_at=now()`);
  await db.query(`INSERT INTO ownline_shop_plans(shop_id,days,points_price) VALUES($1,7,70)
    ON CONFLICT(shop_id,days) DO UPDATE SET active=true`, [shop.shop_id]);
  return { shopId: shop.shop_id, connectionId: shop.connection_id, provider: shop.provider, agentId: shop.agent_id };
}

async function buyer(db: Database, label: string, shopId: string | null = null, points = 5_000): Promise<BuyerFixture> {
  const id = randomUUID();
  const email = `ownline-forward-${label}-${id}@example.invalid`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind,shop_id)
      VALUES($1,$2,'itest-no-login',$3,'USER','ACTIVE','LOCAL',$4)`, [id, email, `Forward ${label}`, shopId]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [id]);
    if (points > 0) {
      await creditPoints(client, await lockPointAccount(client, id), {
        points, type: 'SEED_CREDIT', businessId: `ownline-forward-funding:${id}`, description: 'OwnLine forwarding fixture funding',
      });
    }
  });
  return { id, email };
}

async function number(db: Database, base: BaseFixture): Promise<NumberFixture> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = randomUUID();
    const phone = `+1415${randomInt(2, 10)}${randomInt(0, 1_000_000).toString().padStart(6, '0')}`;
    const externalNumberId = `itest-ownline-forward:${id}`;
    try {
      await db.transaction(async client => {
        await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities)
          VALUES($1,'us',$2,$3,'ONLINE',now()+interval '365 days',ARRAY['NUMBER_LEASE'])`, [id, phone, base.connectionId]);
        await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
          VALUES($1,$2,$3,NULL)`, [base.provider, externalNumberId, id]);
        await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
          SELECT $1,$2,true,created_by FROM shops WHERE id=$2`, [id, base.shopId]);
      });
      return { id, number: phone, externalNumberId };
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === '23505')) throw error;
    }
  }
  throw new Error('Could not allocate an OwnLine forwarding fixture number');
}

async function rent(db: Database, environment: Environment, base: BaseFixture, owner: BuyerFixture, item?: NumberFixture): Promise<LeaseFixture> {
  const targetNumber = item ?? await number(db, base);
  const hold = await new OwnlineHolds(db, environment).create(owner.id, base.shopId, targetNumber.id);
  const { rows: [plan] } = await db.query<{ version: number }>(
    'SELECT version FROM ownline_shop_plans WHERE shop_id=$1 AND days=7 AND active', [base.shopId]);
  assert.ok(plan, 'the official shop 7-day plan is active');
  const order = await new OwnlineOrdering(db, environment).rent(owner.id, base.shopId,
    { holdId: hold.id, planDays: 7, quoteVersion: plan.version }, randomUUID());
  assert.ok(order.leaseId);
  return { ...targetNumber, leaseId: order.leaseId };
}

async function makeHeld(db: Database, leaseId: string) {
  await db.query(`UPDATE ownline_lease_periods SET starts_at=now()-interval '9 days',ends_at=now()-interval '2 days'
    WHERE lease_id=$1`, [leaseId]);
  await db.query(`UPDATE ownline_leases SET started_at=now()-interval '9 days',expires_at=now()-interval '2 days',
    hold_until=now()+interval '5 days',status='HELD',updated_at=now() WHERE id=$1`, [leaseId]);
}

async function activeEmailTarget(forwarding: OwnlineForwarding, owner: BuyerFixture, shopId: string, label = 'active', leaseId?: string) {
  const created = await forwarding.create(owner.id, shopId, {
    channel: 'EMAIL', destination: `${label}-${randomUUID()}@example.invalid`,
    scope: leaseId === undefined ? 'ALL' : 'LEASE', ...(leaseId === undefined ? {} : { leaseId }), contentMode: 'CODE_ONLY',
  });
  const code = created.verification.mockCode;
  assert.ok(code, 'mock email mode returns a visible verification code');
  const verified = await forwarding.verify(owner.id, shopId, created.target.id, code);
  assert.equal(verified.status, 'ACTIVE');
  return created.target.id;
}

async function addReceipt(db: Database, base: BaseFixture, fixtureNumber: NumberFixture, suffix: string, receivedAt = new Date(Date.now() + 1_000)) {
  const externalMessageId = `itest-ownline-forward:${suffix}:${randomUUID()}`;
  const code = String(123400 + randomInt(0, 600));
  const body = `Your forwarding code is ${code}`;
  await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
      external_number_id,external_project_id,connection_id,owner_agent_id,number_id,processing_status,
      normalized_payload,received_at,ingested_at)
    VALUES($1,$2,$3,$4,NULL,$3,$5,$6,'CONNECTION_IMPORTED',$7::jsonb,$8,now())`,
  [base.provider, externalMessageId, base.connectionId, fixtureNumber.externalNumberId, base.agentId, fixtureNumber.id,
    JSON.stringify({ sender: 'OwnLine Forward Test', content: body, code, occurredAt: receivedAt.toISOString(),
      connectionId: base.connectionId, ownerAgentId: base.agentId, upstreamAccountId: base.connectionId,
      phoneNumber: fixtureNumber.number }), receivedAt]);
  return {
    externalMessageId, code,
    input: { provider: base.provider, externalMessageId, connectionId: base.connectionId, numberId: fixtureNumber.id,
      occurredAt: receivedAt, sender: 'OwnLine Forward Test', body },
  };
}

async function deliver(db: Database, environment: Environment, input: Awaited<ReturnType<typeof addReceipt>>['input']) {
  return db.transaction(client => deliverSafely(client, new OwnlineDelivery(environment), input));
}

async function jobsForMessage(db: Database, messageId: string) {
  const { rows } = await db.query<ForwardJob>(`SELECT id,target_id,message_id,status,attempts,next_attempt_at,
    aggregate_count,last_error FROM ownline_forward_jobs WHERE message_id=$1 ORDER BY target_id`, [messageId]);
  return rows;
}

async function getJob(db: Database, id: string) {
  const { rows: [job] } = await db.query<ForwardJob>(`SELECT id,target_id,message_id,status,attempts,next_attempt_at,
    aggregate_count,last_error FROM ownline_forward_jobs WHERE id=$1`, [id]);
  assert.ok(job, `forward job ${id} exists`);
  return job;
}

async function drainForwarding(forwarding: OwnlineForwarding, limit = 100) {
  const claimed = await forwarding.enqueueDue(limit);
  for (const item of claimed) await forwarding.processClaimed(item.id, item.target_id);
  return claimed;
}

async function createAgentShop(db: Database, environment: Environment): Promise<AgentShop> {
  const suffix = randomUUID().replaceAll('-', '');
  const agentUserId = randomUUID(), agentId = randomUUID(), connectionId = randomUUID(), shopId = randomUUID();
  const host = `forward-${suffix.slice(0, 20)}.itest.invalid`;
  const applicationId = environment.values.PC_APPLICATION_ID;
  const issuer = environment.values.PC_ISSUER;
  const subject = `ownline-forward-agent-${suffix}`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind)
      VALUES($1,$2,'itest-no-login','Forward fixture agent','USER','ACTIVE','PINCLODE')`,
    [agentUserId, `${agentUserId}@pinclode.invalid`]);
    await client.query("INSERT INTO agents(id,user_id,name,level) VALUES($1,$2,'Forward fixture agent',1)", [agentId, agentUserId]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES('ownline',$1,$2,$3,$4,$5)`, [applicationId, issuer, subject, agentUserId, agentId]);
    await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,status,owner_kind,historical_only,
        agent_id,application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_token,refresh_token,access_expires_at,refresh_expires_at)
      VALUES($1,$2,$3,'ownline','ACTIVE','AGENT',false,$4,$5,$6,$7,'ACTIVE',ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],
        'itest-access','itest-refresh',now()+interval '1 hour',now()+interval '7 days')`,
    [connectionId, environment.pcProvider, `ownline-forward-${suffix}`, agentId, applicationId, issuer, subject]);
    await client.query(`INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by)
      VALUES($1,'ownline','AGENT',$2,$3,$4)`, [shopId, agentId, connectionId, agentUserId]);
    await client.query(`INSERT INTO ownline_shop_domains(shop_id,hostname,status,is_primary,verification_token_hash,created_by,verified_at,activated_at)
      VALUES($1,$2,'ACTIVE',true,$3,$4,now(),now())`,
    [shopId, host, createHash('sha256').update(randomUUID()).digest('hex'), agentUserId]);
  });
  return { shopId, host };
}

function hostOrigin(environment: Environment, host: string) {
  const web = new URL(environment.values.WEB_ORIGIN);
  const port = environment.values.NODE_ENV !== 'production' && web.port ? `:${web.port}` : '';
  return `${web.protocol}//${host}${port}`;
}

async function httpApi(server: { base: string }, environment: Environment, path: string, input: {
  host: string; cookie?: string; method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown;
}): Promise<HttpResult> {
  const method = input.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', Host: input.host };
  if (input.cookie) headers.Cookie = input.cookie;
  if (method !== 'GET') headers.Origin = hostOrigin(environment, input.host);
  if (input.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await ownlineHostFetch(`${server.base}${path}`, {
    method, headers, ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }), redirect: 'manual',
  });
  const text = await response.text();
  let body: ApiBody = {};
  if (text) {
    try { body = JSON.parse(text) as ApiBody; } catch { /* Error pages are asserted by status below. */ }
  }
  return { response, body, text };
}

async function createHttpEmailTarget(server: { base: string }, environment: Environment,
  host: string, cookie: string, email: string) {
  const created = await httpApi(server, environment, '/ownline/forwarding/targets', {
    host, cookie, method: 'POST', body: { channel: 'EMAIL', destination: email, scope: 'ALL', contentMode: 'CODE_ONLY' },
  });
  assert.equal(created.response.status, 201, created.text);
  const data = apiData<{ target: { id: string }; verification: { mockCode: string | null } }>(created.body);
  const code = data.verification.mockCode;
  assert.ok(code, 'mock response exposes email verification code');
  const verified = await httpApi(server, environment, `/ownline/forwarding/targets/${data.target.id}/verify`, {
    host, cookie, method: 'POST', body: { code },
  });
  assert.equal(verified.response.status, 201, verified.text);
  return data.target.id;
}

function assertHttpCode(result: HttpResult, expected: number) {
  assert.equal(result.response.status, expected, result.text);
}

/** T1.8 forwarding integration scenarios use the OwnLine disposable database and local HTTP runtime. */
export async function runOwnlineForwardTests(db: Database, environment: Environment): Promise<void> {
  await test('buyer API keys isolate rentals, expose event metadata and stop working on revocation', async () => {
    const base = await fixture(db);
    const owner = await buyer(db, 'api-owner');
    const other = await buyer(db, 'api-other');
    const mine = await rent(db, environment, base, owner);
    const theirs = await rent(db, environment, base, other);
    const shop = await createAgentShop(db, environment);
    const server = await openOwnlineTestServer(db, environment, { owner: owner.email });
    const host = new URL(environment.values.WEB_ORIGIN).hostname;
    const keyPath = '/ownline/developer/key';
    const numbers = '/ownline/v1/numbers';
    const manager = (method: 'GET' | 'POST' | 'DELETE') => httpApi(server, environment, keyPath, { method, cookie: server.cookies.owner!, host });
    try {
      const created = await manager('POST');
      assert.equal(created.response.status, 201);
      const { key, secret } = ownlineBuyerKeyCreatedSchema.parse(created.body.data);
      const stored = await manager('GET');
      assert.deepEqual(stored.body.data, { key });
      assert.ok(!stored.text.includes(secret));
      assert.equal((await manager('POST')).response.status, 409);
      const read = (path: string, targetHost = host) => ownlineHostFetch(`${server.base}${path}`, { headers: { Host: targetHost, Authorization: `Bearer ${secret}` } });
      const list = await read(numbers);
      assert.equal(list.status, 200);
      assert.match(list.headers.get('cache-control') ?? '', /no-store/);
      const { items } = ownlineBuyerApiNumbersSchema.parse((await list.json()).data);
      assert.deepEqual(items.map(item => [item.leaseId, item.number]), [[mine.leaseId, mine.number]]);
      assert.equal((await read(numbers, shop.host)).status, 401);
      assert.equal((await read(`${numbers}/${theirs.leaseId}/events`)).status, 404);
      assert.equal((await read(keyPath)).status, 401);
      const eventPath = `${numbers}/${mine.leaseId}/events`;
      const when = new Date();
      const expected = [];
      for (const label of ['one', 'two']) {
        const receipt = await addReceipt(db, base, mine, label, when);
        const delivered = await deliver(db, environment, receipt.input);
        assert.ok(delivered?.messageId);
        expected.push({ leaseId: mine.leaseId, messageId: delivered.messageId, receivedAt: when.toISOString(),
          sender: receipt.input.sender, body: receipt.input.body, code: receipt.code });
      }
      const first = await (await read(`${eventPath}?limit=1`)).json();
      assert.equal(first.data.items.length, 1);
      assert.ok(first.data.nextCursor);
      const second = await (await read(`${eventPath}?limit=1&cursor=${encodeURIComponent(first.data.nextCursor)}`)).json();
      assert.equal(second.data.nextCursor, null);
      assert.deepEqual([...first.data.items, ...second.data.items].sort((a, b) => a.messageId.localeCompare(b.messageId)),
        expected.sort((a, b) => a.messageId.localeCompare(b.messageId)));
      await makeHeld(db, mine.leaseId);
      assert.equal((await read(eventPath)).status, 404);
      assert.deepEqual((await (await read(numbers)).json()).data.items, []);
      assert.deepEqual((await manager('DELETE')).body.data, { revoked: true });
      assert.equal(ownlineBuyerKeyStateSchema.parse((await manager('GET')).body.data).key, null);
      assert.equal((await read(numbers)).status, 401);
    } finally { await server.close(); }
  });

  await test('a precise paid receipt forwards its JSON event after the selected lease is released', async () => {
    const base = await fixture(db);
    const owner = await buyer(db, 'metadata-hook');
    const leased = await rent(db, environment, base, owner);
    const forwarding = new OwnlineForwarding(db, environment);
    const { target } = await forwarding.create(owner.id, base.shopId, {
      channel: 'WEBHOOK', destination: 'https://example.invalid/events', scope: 'LEASE', leaseId: leased.leaseId, contentMode: 'EVENT',
    });
    await forwarding.test(owner.id, base.shopId, target.id);
    const millisecond = new Date().toISOString().slice(0, -1);
    const receivedAt = `${millisecond}999Z`;
    await db.query(`UPDATE ownline_lease_periods SET starts_at=$2::timestamptz,
      ends_at=$2::timestamptz+days*interval '24 hours' WHERE lease_id=$1`, [leased.leaseId, `${millisecond}500Z`]);
    const receipt = { externalMessageId: `IN-${randomUUID()}`, externalNumberId: leased.externalNumberId,
      phoneNumber: leased.number, sender: 'OwnLine Forward Test', body: 'Your forwarding code is 123456',
      receivedAt, upstreamCreatedAt: receivedAt };
    let analyticsCalls = 0;
    let committedDuringAnalytics = false;
    let analyticsKey: string | undefined;
    const analytics = new OwnlineAnalytics(db, environment, undefined!, undefined!);
    analytics.record = async (event, userId, _props, options) => {
      if (event !== 'first_sms' || userId !== owner.id) return;
      analyticsCalls++;
      analyticsKey = options?.key;
      const fact = await db.query(`SELECT 1 FROM ownline_message_deliveries
        WHERE provider=$1 AND external_message_id=$2`, [base.provider, receipt.externalMessageId]);
      committedDuringAnalytics = fact.rowCount === 1;
    };
    const inbox = new WebhookInbox(db, environment, undefined!, undefined!, new OwnlineDelivery(environment, analytics));
    const ingested = await inbox.ingestConnectionInbound(base.connectionId, leased.id, receipt);
    assert.equal(ingested.status, 'IMPORTED');
    assert.equal(committedDuringAnalytics, true);
    assert.equal(analyticsKey, leased.leaseId);
    const repeated = await inbox.ingestConnectionInbound(base.connectionId, leased.id,
      { ...receipt, receivedAt: receivedAt.replace(/Z$/, '00+00:00') });
    assert.equal(repeated.status, 'IMPORTED');
    assert.equal(analyticsCalls, 1);
    const { rows: [fact] } = await db.query<{ message_id: string; outcome: string; occurred_at: string; received_at: string }>(`SELECT d.message_id,d.outcome,
      to_char(d.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
      to_char(m.received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS received_at
      FROM ownline_message_deliveries d JOIN ownline_messages m ON m.id=d.message_id
      WHERE d.provider=$1 AND d.external_message_id=$2`, [base.provider, receipt.externalMessageId]);
    assert.ok(fact);
    assert.equal(fact.outcome, 'DELIVERED');
    assert.equal(fact.occurred_at, receivedAt);
    assert.equal(fact.received_at, receivedAt);
    const [job] = await jobsForMessage(db, fact.message_id);
    assert.ok(job);
    assert.equal(job.target_id, target.id);
    await db.query(`UPDATE ownline_leases SET status='RELEASED',released_at=now() WHERE id=$1`, [leased.leaseId]);
    assert.ok((await drainForwarding(forwarding)).some(claimed => claimed.id === job.id));
    const { rows: [result] } = await db.query<{ payload: unknown }>(
      'SELECT payload FROM ownline_forward_mock_deliveries WHERE job_id=$1', [job.id]);
    assert.deepEqual(result?.payload, { type: 'sms.received', messageId: fact.message_id,
      leaseId: leased.leaseId, receivedAt, sender: receipt.sender, body: receipt.body, code: '123456' });
  });

  await test('OWF1 only paid delivered messages enqueue and mock sends; NO_LEASE and held-window messages stay private', async () => {
    const base = await fixture(db);
    const owner = await buyer(db, 'delivery');
    const leased = await rent(db, environment, base, owner);
    const forwarding = new OwnlineForwarding(db, environment);
    const targetId = await activeEmailTarget(forwarding, owner, base.shopId);
    const leaseTargetId = await activeEmailTarget(forwarding, owner, base.shopId, 'lease-scope', leased.leaseId);

    const paidReceipt = await addReceipt(db, base, leased, 'paid');
    const paid = await deliver(db, environment, paidReceipt.input);
    assert.equal(paid?.outcome, 'DELIVERED');
    assert.ok(paid?.messageId);
    assert.equal(paid?.leaseId, leased.leaseId);
    const paidJobs = await jobsForMessage(db, paid.messageId);
    assert.deepEqual(paidJobs.map(job => job.target_id).sort(), [targetId, leaseTargetId].sort());
    const claimed = await drainForwarding(forwarding);
    assert.equal(claimed.length, 2);
    const allScopeJob = paidJobs.find(job => job.target_id === targetId);
    assert.ok(allScopeJob);
    const leaseScopeJob = paidJobs.find(job => job.target_id === leaseTargetId);
    assert.ok(leaseScopeJob);
    assert.equal((await getJob(db, leaseScopeJob.id)).status, 'SENT');
    const sent = await getJob(db, allScopeJob.id);
    assert.equal(sent.status, 'SENT');
    assert.equal(sent.attempts, 1);
    const { rows: [mock] } = await db.query<{ channel: string; payload: { message: string } }>(
      'SELECT channel,payload FROM ownline_forward_mock_deliveries WHERE job_id=$1', [sent.id]);
    assert.equal(mock?.channel, 'EMAIL');
    assert.ok(mock?.payload.message.includes(paidReceipt.code));
    const secondLease = await rent(db, environment, base, owner);
    const secondReceipt = await addReceipt(db, base, secondLease, 'other-paid-lease');
    const secondDelivery = await deliver(db, environment, secondReceipt.input);
    assert.equal(secondDelivery?.outcome, 'DELIVERED');
    assert.ok(secondDelivery?.messageId);
    assert.deepEqual((await jobsForMessage(db, secondDelivery.messageId)).map(job => job.target_id), [targetId]);
    assert.equal((await drainForwarding(forwarding)).length, 1);

    const unleased = await number(db, base);
    const noLeaseReceipt = await addReceipt(db, base, unleased, 'no-lease');
    const noLease = await deliver(db, environment, noLeaseReceipt.input);
    assert.equal(noLease?.outcome, 'NO_LEASE');
    assert.ok(noLease?.messageId);
    assert.deepEqual(await jobsForMessage(db, noLease.messageId), []);

    await makeHeld(db, leased.leaseId);
    const heldReceipt = await addReceipt(db, base, leased, 'held-window');
    const held = await deliver(db, environment, heldReceipt.input);
    assert.equal(held?.outcome, 'NO_LEASE');
    assert.ok(held?.messageId);
    assert.deepEqual(await jobsForMessage(db, held.messageId), []);
  });

  await test('OWF2 previous-owner targets never receive a new owner paid-period message', async () => {
    const base = await fixture(db);
    const previousOwner = await buyer(db, 'previous');
    const currentOwner = await buyer(db, 'current');
    const fixtureNumber = await number(db, base);
    const forwarding = new OwnlineForwarding(db, environment);
    const previousTarget = await activeEmailTarget(forwarding, previousOwner, base.shopId, 'previous');
    const previousLease = await rent(db, environment, base, previousOwner, fixtureNumber);
    await db.query(`UPDATE ownline_lease_periods SET starts_at=now()-interval '20 days',ends_at=now()-interval '13 days'
      WHERE lease_id=$1`, [previousLease.leaseId]);
    await db.query(`UPDATE ownline_leases SET started_at=now()-interval '20 days',expires_at=now()-interval '13 days',
      hold_until=now()-interval '1 day',status='RELEASED',released_at=now()-interval '1 day',updated_at=now() WHERE id=$1`,
    [previousLease.leaseId]);

    const currentLease = await rent(db, environment, base, currentOwner, fixtureNumber);
    const currentTarget = await activeEmailTarget(forwarding, currentOwner, base.shopId, 'current');
    const receipt = await addReceipt(db, base, fixtureNumber, 'new-owner');
    const delivered = await deliver(db, environment, receipt.input);
    assert.equal(delivered?.outcome, 'DELIVERED');
    assert.ok(delivered?.messageId);
    assert.equal(delivered?.leaseId, currentLease.leaseId);
    const currentJobs = await jobsForMessage(db, delivered.messageId);
    assert.deepEqual(currentJobs.map(job => job.target_id), [currentTarget]);
    assert.notEqual(previousTarget, currentTarget);
    assert.equal((await drainForwarding(forwarding)).length, 1);
  });

  await test('OWF3 verification resend exposes the current code, caps wrong attempts, expires, and excludes pending targets', async () => {
    const base = await fixture(db);
    const owner = await buyer(db, 'verify');
    const leased = await rent(db, environment, base, owner);
    const forwarding = new OwnlineForwarding(db, environment);
    const pending = await forwarding.create(owner.id, base.shopId, {
      channel: 'EMAIL', destination: `pending-${randomUUID()}@example.invalid`, scope: 'ALL', contentMode: 'CODE_ONLY',
    });
    assert.ok(pending.verification.mockCode);
    const resend = await forwarding.test(owner.id, base.shopId, pending.target.id);
    assert.equal(resend.target.id, pending.target.id);
    const currentCode = resend.verification?.mockCode;
    assert.ok(currentCode, 'email resend returns its replacement mock code');
    assert.equal((await forwarding.verify(owner.id, base.shopId, pending.target.id, currentCode)).status, 'ACTIVE');

    const unverified = await forwarding.create(owner.id, base.shopId, {
      channel: 'EMAIL', destination: `unverified-${randomUUID()}@example.invalid`, scope: 'ALL', contentMode: 'CODE_ONLY',
    });
    const receipt = await addReceipt(db, base, leased, 'pending-target');
    const delivered = await deliver(db, environment, receipt.input);
    assert.equal(delivered?.outcome, 'DELIVERED');
    assert.ok(delivered?.messageId);
    assert.deepEqual((await jobsForMessage(db, delivered.messageId)).map(job => job.target_id), [pending.target.id]);
    assert.notEqual(unverified.target.id, pending.target.id);
    assert.equal((await drainForwarding(forwarding)).length, 1);

    const capped = await forwarding.create(owner.id, base.shopId, {
      channel: 'EMAIL', destination: `capped-${randomUUID()}@example.invalid`, scope: 'ALL', contentMode: 'CODE_ONLY',
    });
    const challengeResend = await forwarding.test(owner.id, base.shopId, capped.target.id);
    const challengeCode = challengeResend.verification?.mockCode;
    assert.ok(challengeCode);
    const wrongCode = challengeCode === '000000' ? '000001' : '000000';
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const expected = attempt === 5 ? 'FORWARD_VERIFY_EXPIRED' : 'FORWARD_VERIFY_INVALID';
      await assert.rejects(forwarding.verify(owner.id, base.shopId, capped.target.id, wrongCode), expectApiCode(expected));
    }
    const { rows: [challenge] } = await db.query<{ attempts: number; consumed_at: Date | null }>(
      'SELECT attempts,consumed_at FROM ownline_forward_verifications WHERE target_id=$1', [capped.target.id]);
    assert.deepEqual({ attempts: challenge?.attempts, consumed: Boolean(challenge?.consumed_at) }, { attempts: 5, consumed: true });
    const { rows: [stillPending] } = await db.query<{ status: string }>(
      'SELECT status FROM ownline_forward_targets WHERE id=$1', [capped.target.id]);
    assert.equal(stillPending?.status, 'PENDING_VERIFY');

    const expired = await forwarding.create(owner.id, base.shopId, {
      channel: 'EMAIL', destination: `expired-${randomUUID()}@example.invalid`, scope: 'ALL', contentMode: 'CODE_ONLY',
    });
    const expiring = await forwarding.test(owner.id, base.shopId, expired.target.id);
    const expiredCode = expiring.verification?.mockCode;
    assert.ok(expiredCode);
    await db.query(`UPDATE ownline_forward_verifications SET expires_at=now()-interval '1 second' WHERE target_id=$1`, [expired.target.id]);
    await assert.rejects(forwarding.verify(owner.id, base.shopId, expired.target.id, expiredCode),
      expectApiCode('FORWARD_VERIFY_EXPIRED'));
  });

  await test('OWF4 failures back off, fail on the fifth attempt, and pause after twenty consecutive failures', async () => {
    const base = await fixture(db);
    const owner = await buyer(db, 'failure');
    const leased = await rent(db, environment, base, owner);
    const forwarding = new OwnlineForwarding(db, environment);
    const targetId = await activeEmailTarget(forwarding, owner, base.shopId, 'failure');
    // This test owns the service instance and replaces its private mock transport to exercise delivery failures.
    const internal = forwarding as unknown as { senders: OwnlineForwardSenders };
    const mockSenders = internal.senders;
    const originalSend = mockSenders.mock.send;
    mockSenders.mock.send = async () => { throw new Error('deterministic mock transport failure'); };
    try {
      const firstReceipt = await addReceipt(db, base, leased, 'retry-one');
      const firstDelivery = await deliver(db, environment, firstReceipt.input);
      const firstJob = (await jobsForMessage(db, firstDelivery!.messageId))[0]!;
      const backoffMinutes = [1, 5, 15, 60];
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const claim = (await forwarding.enqueueDue(1))[0];
        assert.ok(claim);
        assert.equal(claim.id, firstJob.id);
        const before = Date.now();
        await forwarding.processClaimed(claim.id, claim.target_id);
        const job = await getJob(db, firstJob.id);
        assert.equal(job.attempts, attempt);
        if (attempt < 5) {
          assert.equal(job.status, 'RETRYING');
          assert.ok(job.next_attempt_at.getTime() >= before + backoffMinutes[attempt - 1]! * 60_000 - 1_000);
          await db.query('UPDATE ownline_forward_jobs SET next_attempt_at=now(),locked_until=NULL WHERE id=$1', [job.id]);
        } else assert.equal(job.status, 'FAILED');
      }

      for (let batch = 0; batch < 3; batch += 1) {
        const receipt = await addReceipt(db, base, leased, `retry-batch-${batch}`);
        const delivery = await deliver(db, environment, receipt.input);
        const job = (await jobsForMessage(db, delivery!.messageId))[0]!;
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          const claim = (await forwarding.enqueueDue(1))[0];
          assert.ok(claim);
          assert.equal(claim.id, job.id);
          await forwarding.processClaimed(claim.id, claim.target_id);
          const current = await getJob(db, job.id);
          assert.equal(current.attempts, attempt);
          if (attempt < 5) {
            assert.equal(current.status, 'RETRYING');
            await db.query('UPDATE ownline_forward_jobs SET next_attempt_at=now(),locked_until=NULL WHERE id=$1', [job.id]);
          } else assert.equal(current.status, 'FAILED');
        }
      }
      const { rows: [target] } = await db.query<{ status: string; consecutive_failures: number }>(
        'SELECT status,consecutive_failures FROM ownline_forward_targets WHERE id=$1', [targetId]);
      assert.deepEqual(target, { status: 'PAUSED', consecutive_failures: 20 });
    } finally {
      mockSenders.mock.send = originalSend;
    }
  });

  await test('OWF5 hourly forwarding sends at most sixty messages and merges the overflow notice', async () => {
    const base = await fixture(db);
    const owner = await buyer(db, 'rate-limit');
    const leased = await rent(db, environment, base, owner);
    const forwarding = new OwnlineForwarding(db, environment);
    const targetId = await activeEmailTarget(forwarding, owner, base.shopId, 'rate');
    const delivery = new OwnlineDelivery(environment);
    const messageIds: string[] = [];
    await db.transaction(async client => {
      for (let index = 0; index < 61; index += 1) {
        const receipt = await addReceipt(db, base, leased, `hour-${index}`, new Date(Date.now() + 2_000 + index));
        const result = await deliverSafely(client, delivery, receipt.input);
        assert.equal(result?.outcome, 'DELIVERED');
        messageIds.push(result!.messageId);
      }
    });
    const queued = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM ownline_forward_jobs
      WHERE target_id=$1 AND message_id=ANY($2::uuid[])`, [targetId, messageIds]);
    assert.equal(queued.rows[0]?.count, 61);
    const claims = await drainForwarding(forwarding, 100);
    assert.equal(claims.length, 61);
    const { rows: [counts] } = await db.query<{ sent: number; skipped: number; aggregate: number }>(`SELECT
        count(*) FILTER (WHERE status='SENT')::int AS sent,
        count(*) FILTER (WHERE status='SKIPPED')::int AS skipped,
        max(aggregate_count) FILTER (WHERE status='SENT')::int AS aggregate
      FROM ownline_forward_jobs WHERE target_id=$1 AND message_id=ANY($2::uuid[])`, [targetId, messageIds]);
    assert.deepEqual(counts, { sent: 60, skipped: 1, aggregate: 2 });
    const { rows: [mockCount] } = await db.query<{ count: number }>(`SELECT count(*)::int AS count
      FROM ownline_forward_mock_deliveries mock JOIN ownline_forward_jobs job ON job.id=mock.job_id
      WHERE job.target_id=$1 AND job.message_id=ANY($2::uuid[])`, [targetId, messageIds]);
    assert.equal(mockCount?.count, 60);
    const { rows: [summary] } = await db.query<{ message: string }>(`SELECT mock.payload->>'message' AS message
      FROM ownline_forward_mock_deliveries mock JOIN ownline_forward_jobs job ON job.id=mock.job_id
      WHERE job.target_id=$1 AND job.message_id=ANY($2::uuid[]) AND job.aggregate_count=2`, [targetId, messageIds]);
    assert.match(String(summary?.message), /^\+1 \(\d{3}\) \d{3}-\d{4} 还有 2 条新短信，请登录网站查看。$/);

    const queueLate = async (suffix: string) => {
      const receipt = await addReceipt(db, base, leased, suffix);
      const result = await deliver(db, environment, receipt.input);
      assert.ok(result);
      const job = (await jobsForMessage(db, result.messageId)).find(item => item.target_id === targetId);
      assert.ok(job);
      return job;
    };
    const firstLate = await queueLate('late-overflow-one');
    await drainForwarding(forwarding);
    const deferred = await getJob(db, firstLate.id);
    assert.equal(deferred.status, 'PENDING');
    assert.equal(deferred.attempts, 0, 'a full hourly window defers without a send attempt');
    assert.ok(deferred.next_attempt_at.getTime() > Date.now());
    const secondLate = await queueLate('late-overflow-two');
    await drainForwarding(forwarding);
    assert.equal((await getJob(db, firstLate.id)).status, 'SKIPPED');
    assert.equal((await getJob(db, secondLate.id)).aggregate_count, 2);
    const pending = await db.query(`SELECT id FROM ownline_forward_jobs WHERE target_id=$1 AND status IN ('PENDING','RETRYING')`, [targetId]);
    assert.equal(pending.rowCount, 1, 'late arrivals share one deferred notification');

    await db.query(`UPDATE ownline_forward_jobs SET sent_at=now()-interval '2 hours' WHERE target_id=$1 AND status='SENT'`, [targetId]);
    await db.query('UPDATE ownline_forward_jobs SET next_attempt_at=now(),locked_until=NULL WHERE id=$1', [secondLate.id]);
    // This test owns the service instance and replaces its private mock transport to exercise delivery failures.
    const internal = forwarding as unknown as { senders: OwnlineForwardSenders };
    const mockSenders = internal.senders;
    const originalSend = mockSenders.mock.send;
    mockSenders.mock.send = async (...args) => {
      if (args[2] === targetId) throw new Error('aggregate retry fixture');
      await originalSend.apply(mockSenders.mock, args);
    };
    try { await drainForwarding(forwarding); }
    finally { mockSenders.mock.send = originalSend; }
    assert.equal((await getJob(db, secondLate.id)).status, 'RETRYING');
    await db.query('UPDATE ownline_forward_jobs SET next_attempt_at=now(),locked_until=NULL WHERE id=$1', [secondLate.id]);
    await drainForwarding(forwarding);
    const retriedSummary = await db.query<{ message: string }>(`SELECT payload->>'message' AS message FROM ownline_forward_mock_deliveries WHERE job_id=$1`, [secondLate.id]);
    assert.match(String(retriedSummary.rows[0]?.message), /^\+1 \(\d{3}\) \d{3}-\d{4} 还有 2 条新短信，请登录网站查看。$/, 'a retry retains the merged count');

    await db.query(`UPDATE ownline_forward_jobs SET sent_at=now() WHERE id IN (
      SELECT id FROM ownline_forward_jobs WHERE target_id=$1 AND status='SENT' AND sent_at<now()-interval '1 hour'
      ORDER BY created_at,id LIMIT 59)`, [targetId]);
    const singleLate = await queueLate('single-late-notice');
    await drainForwarding(forwarding);
    assert.equal((await getJob(db, singleLate.id)).status, 'PENDING');
    await db.query(`UPDATE ownline_forward_jobs SET sent_at=now()-interval '2 hours' WHERE target_id=$1 AND status='SENT'`, [targetId]);
    await db.query('UPDATE ownline_forward_jobs SET next_attempt_at=now(),locked_until=NULL WHERE id=$1', [singleLate.id]);
    await drainForwarding(forwarding);
    const singleSummary = await db.query<{ message: string }>(`SELECT payload->>'message' AS message FROM ownline_forward_mock_deliveries WHERE job_id=$1`, [singleLate.id]);
    assert.match(String(singleSummary.rows[0]?.message), /^\+1 \(\d{3}\) \d{3}-\d{4} 还有 1 条新短信，请登录网站查看。$/);
  });

  await test('OWF6 webhook destinations reject private or HTTP endpoints and signatures verify without network I/O', async () => {
    const rejectedDestination = (error: unknown) => error instanceof ForwardSendError && error.code === 'destination_rejected';
    assert.throws(() => validateForwardDestination('WEBHOOK', 'https://127.0.0.1/hook', 'test'), rejectedDestination);
    assert.throws(() => validateForwardDestination('WEBHOOK', 'https://[::1]/hook', 'test'), rejectedDestination);
    assert.throws(() => validateForwardDestination('WEBHOOK', 'https://10.2.3.4/hook', 'test'), rejectedDestination);
    assert.throws(() => validateForwardDestination('WEBHOOK', 'http://example.invalid/hook', 'development'), rejectedDestination);
    assert.throws(() => validateForwardDestination('WEBHOOK', 'http://127.0.0.1/hook', 'production'), rejectedDestination);
    const base = await fixture(db);
    const owner = await buyer(db, 'webhook-private');
    await assert.rejects(new OwnlineForwarding(db, environment).create(owner.id, base.shopId, {
      channel: 'WEBHOOK', destination: 'https://127.0.0.1/hook', scope: 'ALL', contentMode: 'CODE_ONLY',
    }), expectApiCode('FORWARD_DESTINATION_REJECTED'));
    assert.equal(validateForwardDestination('WEBHOOK', 'http://127.0.0.1/hook', 'development').storedDestination,
      'http://127.0.0.1/hook');
    const publicDestination = validateForwardDestination('WEBHOOK', 'https://8.8.8.8/hooks/ownline', 'test');
    assert.equal(publicDestination.storedDestination, 'https://8.8.8.8/hooks/ownline');

    const senders = new OwnlineForwardSenders(environment);
    const secret = 'integration-only-webhook-secret';
    const capturedRequests: Array<{ options: { headers?: Record<string, string> }; body: string }> = [];
    const originalRequest = https.request;
    const mockedRequest = ((rawOptions: unknown, rawCallback: unknown) => {
      const options = rawOptions as { headers?: Record<string, string> };
      const callback = rawCallback as (response: IncomingMessage) => void;
      const request = new EventEmitter() as EventEmitter & {
        setTimeout: (_milliseconds: number, _callback?: () => void) => void;
        end: (body?: Buffer) => void;
        destroy: (error?: Error) => void;
      };
      request.setTimeout = () => {};
      request.destroy = error => request.emit('error', error ?? new Error('mock request destroyed'));
      request.end = body => {
        capturedRequests.push({ options, body: Buffer.from(body ?? '').toString('utf8') });
        const response = new EventEmitter() as EventEmitter & { statusCode: number };
        response.statusCode = 200;
        callback(response as unknown as IncomingMessage);
        queueMicrotask(() => { response.emit('data', Buffer.from('{}')); response.emit('end'); });
      };
      return request;
    }) as unknown as typeof https.request;
    try {
      https.request = mockedRequest;
      await senders.sendMessage('WEBHOOK', publicDestination.storedDestination, secret, 'Test Shop', 'signed test message');
    } finally {
      https.request = originalRequest;
    }
    const captured = capturedRequests[0];
    assert.ok(captured, 'the mocked HTTPS transport captured the production sender request');
    const timestamp = captured.options.headers?.['X-Timestamp'];
    const signature = captured.options.headers?.['X-Signature'];
    assert.ok(timestamp && /^\d{10}$/.test(timestamp));
    assert.ok(signature);
    const expected = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${captured.body}`).digest('hex')}`;
    assert.equal(signature, expected);
    const payload: unknown = JSON.parse(captured.body);
    assert.ok(payload && typeof payload === 'object' && 'message' in payload && 'sentAt' in payload);
    assert.equal(payload.message, 'signed test message');
    assert.ok(typeof payload.sentAt === 'string' && Number.isFinite(Date.parse(payload.sentAt)));

    const production = Object.create(environment, { values: { value: { ...environment.values, NODE_ENV: 'production' } } }) as Environment;
    const productionSenders = new OwnlineForwardSenders(production);
    const originalHttpRequest = http.request;
    http.request = (() => { throw new Error('production rejection must happen before network I/O'); }) as typeof http.request;
    try {
      await assert.rejects(productionSenders.sendMessage('WEBHOOK', 'http://127.0.0.1/hook', secret, 'Test Shop', 'old development target'), rejectedDestination);
    } finally { http.request = originalHttpRequest; }
  });

  await test('OWF7 enqueue failure rolls back only forwarding jobs and preserves message delivery', async () => {
    const base = await fixture(db);
    const owner = await buyer(db, 'enqueue-error');
    const leased = await rent(db, environment, base, owner);
    const forwarding = new OwnlineForwarding(db, environment);
    const targetId = await activeEmailTarget(forwarding, owner, base.shopId, 'enqueue');
    const receipt = await addReceipt(db, base, leased, 'enqueue-error');
    const functionName = `ownline_itest_forward_fail_${randomUUID().replaceAll('-', '')}`;
    const triggerName = `ownline_itest_forward_trigger_${randomUUID().replaceAll('-', '')}`;
    try {
      await db.query(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'itest forwarding enqueue failure'; END $$`);
      await db.query(`CREATE TRIGGER ${triggerName} BEFORE INSERT ON ownline_forward_jobs
        FOR EACH ROW WHEN (NEW.target_id='${targetId}'::uuid) EXECUTE FUNCTION ${functionName}()`);
      const delivered = await deliver(db, environment, receipt.input);
      assert.equal(delivered?.outcome, 'DELIVERED');
      assert.ok(delivered?.messageId);
      const { rows: [fact] } = await db.query<{ message_id: string; outcome: string }>(`SELECT message_id,outcome
        FROM ownline_message_deliveries WHERE provider=$1 AND external_message_id=$2`, [base.provider, receipt.input.externalMessageId]);
      assert.deepEqual(fact, { message_id: delivered.messageId, outcome: 'DELIVERED' });
      assert.deepEqual(await jobsForMessage(db, delivered.messageId), []);
    } finally {
      await db.query(`DROP TRIGGER IF EXISTS ${triggerName} ON ownline_forward_jobs`);
      await db.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
    }
    await db.query(`UPDATE ownline_delivery_attempts SET next_attempt_at=now()
      WHERE provider=$1 AND external_message_id=$2`, [base.provider, receipt.input.externalMessageId]);
    const candidate = (await db.transaction(client => findOwnlineDeliveryCandidates(client, new Date().toISOString(), 500)))
      .find(entry => entry.externalMessageId === receipt.input.externalMessageId);
    assert.ok(candidate, 'the committed inbox message still has a due forwarding retry');
    const delivery = new OwnlineDelivery(environment);
    assert.equal((await db.transaction(client => processOwnlineDeliveryCandidate(client, candidate, delivery)))?.outcome, 'DELIVERED');
    const jobs = await forwarding.enqueueDue(100);
    const queued = jobs.filter(job => job.target_id === targetId);
    assert.equal(queued.length, 1, 'delivery recovery enqueues exactly one forward');
    assert.equal(await db.transaction(client => processOwnlineDeliveryCandidate(client, candidate, delivery)), null);
    assert.deepEqual((await forwarding.enqueueDue(100)).filter(job => job.target_id === targetId), []);
  });

  await test('OWF8 HTTP forwarding targets are isolated between buyers and between official and agent shops', async () => {
    const agentShop = await createAgentShop(db, environment);
    const agentBuyerA = await buyer(db, 'scope-agent-a', agentShop.shopId);
    const agentBuyerB = await buyer(db, 'scope-agent-b', agentShop.shopId);
    const officialBuyer = await buyer(db, 'scope-official', null);
    const server = await openOwnlineTestServer(db, environment, {
      agentA: agentBuyerA.email, agentB: agentBuyerB.email, official: officialBuyer.email,
    });
    const officialHost = new URL(environment.values.WEB_ORIGIN).hostname;
    const cookieA = server.cookies.agentA;
    const cookieB = server.cookies.agentB;
    const cookieOfficial = server.cookies.official;
    assert.ok(cookieA && cookieB && cookieOfficial);
    try {
      const targetA = await createHttpEmailTarget(server, environment, agentShop.host, cookieA,
        `buyer-a-${randomUUID()}@example.invalid`);
      const targetB = await createHttpEmailTarget(server, environment, agentShop.host, cookieB,
        `buyer-b-${randomUUID()}@example.invalid`);
      const officialTarget = await createHttpEmailTarget(server, environment, officialHost, cookieOfficial,
        `official-${randomUUID()}@example.invalid`);

      const agentListA = await httpApi(server, environment, '/ownline/forwarding/targets', { host: agentShop.host, cookie: cookieA });
      const agentListB = await httpApi(server, environment, '/ownline/forwarding/targets', { host: agentShop.host, cookie: cookieB });
      const officialList = await httpApi(server, environment, '/ownline/forwarding/targets', { host: officialHost, cookie: cookieOfficial });
      assertHttpCode(agentListA, 200);
      assertHttpCode(agentListB, 200);
      assertHttpCode(officialList, 200);
      assert.deepEqual(apiData<{ items: Array<{ id: string }> }>(agentListA.body).items.map(item => item.id), [targetA]);
      assert.deepEqual(apiData<{ items: Array<{ id: string }> }>(agentListB.body).items.map(item => item.id), [targetB]);
      assert.deepEqual(apiData<{ items: Array<{ id: string }> }>(officialList.body).items.map(item => item.id), [officialTarget]);

      const readForeign = await httpApi(server, environment, `/ownline/forwarding/targets/${targetA}`, {
        host: agentShop.host, cookie: cookieB, method: 'PATCH', body: { contentMode: 'FULL' },
      });
      assertHttpCode(readForeign, 404);
      const changeForeign = await httpApi(server, environment, `/ownline/forwarding/targets/${targetB}`, {
        host: agentShop.host, cookie: cookieA, method: 'PATCH', body: { contentMode: 'FULL' },
      });
      assertHttpCode(changeForeign, 404);
      const deleteForeign = await httpApi(server, environment, `/ownline/forwarding/targets/${targetA}`, {
        host: agentShop.host, cookie: cookieB, method: 'DELETE',
      });
      assertHttpCode(deleteForeign, 404);
      const agentCannotReadOfficial = await httpApi(server, environment, `/ownline/forwarding/targets/${officialTarget}`, {
        host: agentShop.host, cookie: cookieA, method: 'PATCH', body: { contentMode: 'FULL' },
      });
      assertHttpCode(agentCannotReadOfficial, 404);
      const officialCannotReadAgent = await httpApi(server, environment, `/ownline/forwarding/targets/${targetA}`, {
        host: officialHost, cookie: cookieOfficial, method: 'PATCH', body: { contentMode: 'FULL' },
      });
      assertHttpCode(officialCannotReadAgent, 404);
    } finally {
      await server.close();
    }
  });

  await test('OWF9 real forwarding startup rejects missing credential configuration', () => {
    assert.equal(environment.siteId, 'ownline');
    const required = ['OWNLINE_FORWARD_SECRET_KEY', 'OWNLINE_TELEGRAM_BOT_TOKEN', 'OWNLINE_TELEGRAM_BOT_USERNAME',
      'SMTP_HOST', 'SMTP_FROM', 'SMTP_USER', 'SMTP_PASSWORD'] as const;
    const keys = ['DATABASE_URL', 'SITE_ID', 'PRODUCT', 'NODE_ENV', 'PC_MODE', 'OWNLINE_FORWARD_ENABLED', 'OWNLINE_FORWARD_MODE', ...required] as const;
    const previous = new Map<string, string | undefined>(keys.map(key => [key, process.env[key]]));
    try {
      process.env.DATABASE_URL = environment.values.DATABASE_URL;
      process.env.SITE_ID = environment.siteId;
      process.env.PRODUCT = environment.product;
      process.env.NODE_ENV = 'development';
      process.env.PC_MODE = 'mock';
      process.env.OWNLINE_FORWARD_ENABLED = 'true';
      process.env.OWNLINE_FORWARD_MODE = 'real';
      for (const key of required) delete process.env[key];
      // 2026-11-20: only the encryption key is mandatory; each channel turns on when its own settings exist.
      assert.throws(() => new Environment(), /Real forwarding requires OWNLINE_FORWARD_SECRET_KEY/);
      process.env.OWNLINE_FORWARD_SECRET_KEY = 'a'.repeat(64);
      process.env.OWNLINE_TELEGRAM_BOT_TOKEN = '123456:test-token';
      assert.throws(() => new Environment(), /OWNLINE_TELEGRAM_BOT_TOKEN and OWNLINE_TELEGRAM_BOT_USERNAME must be configured together/);
    } finally {
      for (const key of keys) {
        const value = previous.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
}
