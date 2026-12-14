import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  ownlineAdminDeliveriesPageSchema, ownlineAdminNumbersPageSchema, ownlineAdminOrdersPageSchema,
  ownlineAdminOverviewSchema, ownlineAdminUsersPageSchema,
} from '@westripa/contracts/ownline';
import type { Environment } from '../../src/environment.js';
import type { Database } from '../../src/database.js';
import { ApiFailure } from '../../src/http.js';
import { OwnlineAdmin } from '../../src/ownline/admin.js';
import { OwnlineAdminController } from '../../src/ownline/admin-controller.js';
import { familyContext } from './family-context.js';

type FixtureUser = { id: string; email: string };
type FixtureConnection = { id: string; agent_id: string; external_account_id: string };

const grantReason = 'OwnLine 集成测试加积分';
const relistReason = 'OwnLine 集成测试重新上架';

function apiFailure(status: number, code: string) {
  return (error: unknown) => {
    if (!(error instanceof ApiFailure) || error.getStatus() !== status) return false;
    const response: unknown = error.getResponse();
    return typeof response === 'object' && response !== null && 'error' in response
      && typeof response.error === 'object' && response.error !== null && 'code' in response.error
      && response.error.code === code;
  };
}
function grantKey(label: string) {
  return `owgrant-${label}-${randomUUID()}`;
}

/** Integration cases for the shared lease-family administrator endpoints on generated local integration databases. */
export async function runOwnlineAdminTests(db: Database, environment: Environment): Promise<void> {
  const family = familyContext(environment);
  const admin = new OwnlineAdmin(db, environment);
  const { rows: [adminUser] } = await db.query<FixtureUser>('SELECT id,email FROM users WHERE email=$1', [family.accountEmail('admin')]);
  const { rows: [buyerUser] } = await db.query<FixtureUser>('SELECT id,email FROM users WHERE email=$1', [family.accountEmail('buyer')]);
  assert.ok(adminUser, `seed administrator ${family.accountEmail('admin')} is required`);
  assert.ok(buyerUser, `seed buyer ${family.accountEmail('buyer')} is required`);
  const { rows: [officialConnection] } = await db.query<FixtureConnection>(
    'SELECT id,agent_id,external_account_id FROM upstream_accounts WHERE storefront_id=$1 AND external_account_id=$2',
    [family.storefrontId, family.externalAccountId('official')]);
  const { rows: [agentConnection] } = await db.query<FixtureConnection>(
    'SELECT id,agent_id,external_account_id FROM upstream_accounts WHERE storefront_id=$1 AND external_account_id=$2',
    [family.storefrontId, family.externalAccountId('agent')]);
  assert.ok(officialConnection, `seed official ${family.fixtureName} connection is required`);
  assert.ok(agentConnection, `seed independent ${family.fixtureName} agent connection is required`);
  const { rows: [officialUser] } = await db.query<{ id: string }>(
    'SELECT user_id AS id FROM agents WHERE id=$1', [officialConnection.agent_id]);
  assert.ok(officialUser, 'official shop agent user is required');
  // Availability mirrors the catalog: an unexpired authorized connection and resource. Keep the seed valid for the suite.
  await db.query(`UPDATE upstream_accounts SET auth_status='ACTIVE',access_expires_at=now()+interval '2 hours'
    WHERE id=ANY($1::uuid[])`, [[officialConnection.id, agentConnection.id]]);

  async function withGrantEnabled<T>(enabled: boolean, run: () => Promise<T>): Promise<T> {
    const values = environment.values as unknown as Record<string, unknown>;
    const previous = values.ADMIN_POINTS_GRANT_ENABLED;
    values.ADMIN_POINTS_GRANT_ENABLED = enabled;
    try { return await run(); } finally { values.ADMIN_POINTS_GRANT_ENABLED = previous; }
  }
  async function balance(userId: string) {
    const { rows: [row] } = await db.query<{ available_points: number }>(
      'SELECT available_points FROM point_accounts WHERE user_id=$1', [userId]);
    return row?.available_points ?? 0;
  }
  async function newLocalUser(status: 'ACTIVE' | 'DISABLED') {
    const userId = randomUUID();
    await db.transaction(async client => {
      await client.query(`INSERT INTO users(id,email,password_hash,display_name,account_status)
        VALUES($1,$2,'itest-no-login','集成测试用户',$3)`, [userId, `itest-${family.site}-admin-${userId}@example.invalid`, status]);
      await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [userId]);
    });
    return userId;
  }
  async function numberView(numberId: string) {
    const page = await admin.numbers({ search: numberId, limit: 100 });
    const view = page.items.find(item => item.id === numberId);
    assert.ok(view, `number ${numberId} is in the administrator list`);
    return view;
  }
  const usedNumbers: string[] = [];
  async function freeOfficialNumber() {
    const { rows: [row] } = await db.query<{ id: string; phone_number: string }>(`SELECT n.id,n.phone_number
      FROM phone_numbers n
      JOIN shops shop ON shop.connection_id=n.upstream_account_id AND shop.site_id=$1 AND shop.kind='OFFICIAL' AND shop.status='ACTIVE'
      WHERE n.resource_status IN ('LOCAL','ONLINE') AND NOT n.source_missing AND n.sale_enabled AND NOT n.manual_hold
        AND NOT (n.id=ANY($2::uuid[]))
        AND NOT EXISTS(SELECT 1 FROM ownline_leases lease WHERE lease.number_id=n.id AND lease.status IN ('ACTIVE','HELD'))
        AND NOT EXISTS(SELECT 1 FROM ownline_number_locks number_lock WHERE number_lock.number_id=n.id)
        AND NOT EXISTS(SELECT 1 FROM ownline_number_releases release WHERE release.number_id=n.id AND release.relisted_at IS NULL)
      ORDER BY n.phone_number LIMIT 1`, [family.site, usedNumbers]);
    assert.ok(row, 'an unused seeded official number is required');
    usedNumbers.push(row.id);
    return row;
  }

  await test('OWA0 administrator controller returns the contract envelope', async () => {
    const controller = new OwnlineAdminController(admin);
    const overview = await controller.overview();
    ownlineAdminOverviewSchema.parse(overview.data);
  });

  await test('OWA1 administrator overview and pages match the contract with stable cursors', async () => {
    const overview = await admin.overview();
    ownlineAdminOverviewSchema.parse(overview);
    assert.deepEqual(Object.keys(overview.numbers).sort(),
      ['AVAILABLE', 'HELD', 'LEASED', 'LOCKED', 'PENDING', 'UNAVAILABLE']);
    assert.ok(overview.numbers.AVAILABLE >= 1, 'seeded official numbers are available');

    const firstUsers = await admin.users({ limit: 1 });
    ownlineAdminUsersPageSchema.parse(firstUsers);
    assert.equal(firstUsers.items.length, 1);
    assert.ok(firstUsers.nextCursor, 'more than one local user exists');
    const secondUsers = await admin.users({ limit: 1, cursor: firstUsers.nextCursor! });
    assert.notEqual(secondUsers.items[0]?.id, firstUsers.items[0]?.id);
    const buyerPage = await admin.users({ limit: 10, search: family.accountEmail('buyer') });
    assert.ok(buyerPage.items.some(user => user.id === buyerUser.id && user.email === family.accountEmail('buyer')));

    const firstNumbers = await admin.numbers({ limit: 2, search: '213' });
    ownlineAdminNumbersPageSchema.parse(firstNumbers);
    assert.equal(firstNumbers.items.length, 2);
    assert.ok(firstNumbers.items.every(number => number.area === '213'));
    assert.ok(firstNumbers.nextCursor);
    const secondNumbers = await admin.numbers({ limit: 2, search: '213', cursor: firstNumbers.nextCursor! });
    assert.ok(secondNumbers.items.every(number => !firstNumbers.items.some(first => first.id === number.id)));

    ownlineAdminOrdersPageSchema.parse(await admin.orders({ limit: 5 }));
    ownlineAdminDeliveriesPageSchema.parse(await admin.deliveries({ limit: 5 }));
  });

  await test('OWA2 points grant enforces the toggle, active local target, actor, idempotency and neutral description', async () => {
    const beforeDisabled = await balance(buyerUser.id);
    await withGrantEnabled(false, () => assert.rejects(
      admin.grantPoints(adminUser.id, buyerUser.id, null, { points: 5, reason: grantReason }, grantKey('disabled')),
      apiFailure(403, 'ADMIN_POINTS_GRANT_DISABLED')));
    assert.equal(await balance(buyerUser.id), beforeDisabled);

    await withGrantEnabled(true, async () => {
      await assert.rejects(admin.grantPoints(adminUser.id, buyerUser.id, null, { points: 5, reason: grantReason }, undefined),
        apiFailure(400, 'IDEMPOTENCY_KEY_REQUIRED'));
      await assert.rejects(admin.grantPoints(adminUser.id, buyerUser.id, null, { points: 5, reason: grantReason }, 'short'),
        apiFailure(400, 'VALIDATION_ERROR'));
      await assert.rejects(admin.grantPoints(buyerUser.id, buyerUser.id, null, { points: 5, reason: grantReason }, grantKey('actor')),
        apiFailure(403, 'FORBIDDEN'));
      await assert.rejects(admin.grantPoints(adminUser.id, officialUser.id, null, { points: 5, reason: grantReason }, grantKey('pinclode')),
        apiFailure(409, 'SELF_SERVICE_ACCOUNT_REQUIRED'));
      const inactive = await newLocalUser('DISABLED');
      await assert.rejects(admin.grantPoints(adminUser.id, inactive, null, { points: 5, reason: grantReason }, grantKey('inactive')),
        apiFailure(409, 'SELF_SERVICE_ACCOUNT_REQUIRED'));

      const before = await balance(buyerUser.id);
      const key = grantKey('success');
      const result = await admin.grantPoints(adminUser.id, buyerUser.id, null, { points: 7, reason: grantReason }, key);
      assert.deepEqual(result, { balance: before + 7, points: 7 });
      assert.equal(await balance(buyerUser.id), before + 7);

      const { rows: [ledger] } = await db.query<{ type: string; delta: number; description: string; request_payload: { reason?: string; actorId?: string } }>(
        `SELECT ledger.type,ledger.delta,ledger.description,ledger.request_payload FROM point_ledger ledger
          JOIN point_accounts account ON account.id=ledger.account_id WHERE account.user_id=$1
          ORDER BY ledger.sequence DESC LIMIT 1`, [buyerUser.id]);
      assert.equal(ledger?.type, 'COMPENSATION');
      assert.equal(ledger?.delta, 7);
      assert.equal(ledger?.description, '官方发放');
      assert.equal(ledger?.request_payload.reason, '官方发放', 'the buyer-facing ledger stays neutral');
      assert.notEqual(ledger?.request_payload.reason, grantReason, 'the private reason is not written to the buyer ledger');
      assert.equal(ledger?.request_payload.actorId, adminUser.id);
      const { rows: [audit] } = await db.query<{ action: string; target_id: string; reason: string }>(
        `SELECT action,target_id,reason FROM admin_audit WHERE action='OWNLINE_POINTS_GRANT' AND target_id=$1
          ORDER BY created_at DESC LIMIT 1`, [buyerUser.id]);
      assert.equal(audit?.reason, grantReason);
      const { rows: [businessCount] } = await db.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM point_ledger WHERE business_id=$1', [`admin_points_grant:${adminUser.id}:${key}`]);
      assert.equal(businessCount?.count, 1);

      assert.deepEqual(await admin.grantPoints(adminUser.id, buyerUser.id, null, { points: 7, reason: grantReason }, key), result);
      assert.equal(await balance(buyerUser.id), before + 7, 'a replayed key grants once');
      await assert.rejects(admin.grantPoints(adminUser.id, buyerUser.id, null, { points: 8, reason: grantReason }, key),
        apiFailure(409, 'IDEMPOTENCY_CONFLICT'));
      const otherTarget = await newLocalUser('ACTIVE');
      const otherBefore = await balance(otherTarget);
      await assert.rejects(admin.grantPoints(adminUser.id, otherTarget, null, { points: 7, reason: grantReason }, key),
        apiFailure(409, 'IDEMPOTENCY_CONFLICT'));
      assert.equal(await balance(otherTarget), otherBefore);
      assert.equal(await balance(buyerUser.id), before + 7);
    });
  });

  await test('OWA3 relist requires a pending release after cooldown, audits the administrator, and number status follows live state', async () => {
    const relistable = await freeOfficialNumber();
    await db.query(`INSERT INTO ownline_number_releases(number_id,released_at,relist_available_at)
      VALUES($1,now()-interval '40 days',now()-interval '10 days')`, [relistable.id]);
    const pending = await numberView(relistable.id);
    assert.equal(pending.status, 'PENDING');
    assert.ok(pending.releasedAt);
    assert.ok(pending.relistAvailableAt);

    const relisted = await admin.relist(adminUser.id, relistable.id, { reason: relistReason });
    assert.equal(relisted.id, relistable.id);
    assert.equal(relisted.status, 'AVAILABLE');
    assert.ok(relisted.releasedAt);
    assert.equal(relisted.relistAvailableAt, null);
    const { rows: [release] } = await db.query<{ relisted_by: string | null; relist_reason: string | null }>(
      `SELECT relisted_by,relist_reason FROM ownline_number_releases WHERE number_id=$1 ORDER BY released_at DESC LIMIT 1`,
      [relistable.id]);
    assert.equal(release?.relisted_by, adminUser.id);
    assert.equal(release?.relist_reason, relistReason);
    const { rows: [audit] } = await db.query<{ reason: string; actor_id: string }>(
      `SELECT reason,actor_id FROM admin_audit WHERE action='OWNLINE_NUMBER_RELIST' AND target_id=$1`, [relistable.id]);
    assert.equal(audit?.reason, relistReason);
    assert.equal(audit?.actor_id, adminUser.id);
    await assert.rejects(admin.relist(adminUser.id, relistable.id, { reason: relistReason }),
      apiFailure(409, 'NUMBER_NOT_PENDING'));

    const cooling = await freeOfficialNumber();
    await db.query(`INSERT INTO ownline_number_releases(number_id,released_at,relist_available_at)
      VALUES($1,now()-interval '1 day',now()+interval '5 days')`, [cooling.id]);
    assert.equal((await numberView(cooling.id)).status, 'PENDING');
    await assert.rejects(admin.relist(adminUser.id, cooling.id, { reason: relistReason }),
      apiFailure(409, 'RELIST_TOO_EARLY'));
    const { rows: [stillPending] } = await db.query<{ relisted_at: Date | null }>(
      'SELECT relisted_at FROM ownline_number_releases WHERE number_id=$1 ORDER BY released_at DESC LIMIT 1', [cooling.id]);
    assert.equal(stillPending?.relisted_at, null);

    const locked = await freeOfficialNumber();
    await db.query(`INSERT INTO ownline_number_locks(number_id,user_id,created_at,expires_at)
      VALUES($1,$2,now()-interval '20 minutes',now()-interval '10 minutes')`, [locked.id, buyerUser.id]);
    assert.equal((await numberView(locked.id)).status, 'AVAILABLE', 'an expired lock does not block the number');
    await db.query(`UPDATE ownline_number_locks SET created_at=now(),expires_at=now()+interval '10 minutes' WHERE number_id=$1`, [locked.id]);
    assert.equal((await numberView(locked.id)).status, 'LOCKED');
    await db.query('DELETE FROM ownline_number_locks WHERE number_id=$1', [locked.id]);
  });

  await test('OWA4 delivery retries only failed OwnLine attempts on a trusted agent connection', async () => {
    async function receipt(label: string, connection: FixtureConnection) {
      const { rows: [binding] } = await db.query<{ external_number_id: string; number_id: string; phone_number: string }>(
        `SELECT binding.external_number_id,number.id AS number_id,number.phone_number
          FROM provider_resource_bindings binding JOIN phone_numbers number ON number.id=binding.number_id
          WHERE binding.provider='pingcode-mock' AND number.upstream_account_id=$1
          ORDER BY binding.external_number_id LIMIT 1`, [connection.id]);
      assert.ok(binding, 'agent connection has a bound seeded number');
      const externalMessageId = `itest-admin-${label}:${randomUUID()}`;
      await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
        external_number_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at)
        VALUES('pingcode-mock',$1,$2,$3,$2,$4,$5,'CONNECTION_IMPORTED',$6::jsonb,now())`,
      [externalMessageId, connection.id, binding.external_number_id, connection.agent_id, binding.number_id,
        JSON.stringify({ connectionId: connection.id, ownerAgentId: connection.agent_id,
          upstreamAccountId: connection.id, phoneNumber: binding.phone_number,
          sender: 'TELCO', content: '集成测试短信', occurredAt: new Date().toISOString() })]);
      return { externalMessageId, numberId: binding.number_id, phoneNumber: binding.phone_number };
    }
    async function attempt(externalMessageId: string, numberId: string, status: 'FAILED' | 'RETRYING', attempts = 2) {
      await db.query(`INSERT INTO ownline_delivery_attempts(provider,external_message_id,connection_id,number_id,
        attempts,last_error,status,next_attempt_at) VALUES('pingcode-mock',$1,$2,$3,$4,'DELIVERY_WRITE_FAILED',$5,now()+interval '1 hour')`,
      [externalMessageId, agentConnection.id, numberId, attempts, status]);
    }

    const failed = await receipt('retry', agentConnection);
    await attempt(failed.externalMessageId, failed.numberId, 'FAILED', 3);
    const failedPage = await admin.deliveries({ outcome: 'FAILED', limit: 100 });
    ownlineAdminDeliveriesPageSchema.parse(failedPage);
    const listed = failedPage.items.find(item => item.externalMessageId === failed.externalMessageId);
    assert.ok(listed, 'the outstanding failed attempt is listed');
    assert.deepEqual({ outcome: listed.outcome, attempts: listed.attempts, lastError: listed.lastError },
      { outcome: 'FAILED', attempts: 3, lastError: 'DELIVERY_WRITE_FAILED' });

    await assert.rejects(admin.retryDelivery(buyerUser.id, 'pingcode-mock', failed.externalMessageId),
      apiFailure(403, 'FORBIDDEN'));
    await assert.rejects(admin.retryDelivery(adminUser.id, 'pingcode', failed.externalMessageId),
      apiFailure(404, 'DELIVERY_NOT_RETRYABLE'));
    assert.deepEqual(await admin.retryDelivery(adminUser.id, 'pingcode-mock', failed.externalMessageId), { retried: true });
    const { rows: [retrying] } = await db.query<{ status: string; attempts: number; next_attempt_at: Date }>(
      `SELECT status,attempts,next_attempt_at FROM ownline_delivery_attempts
        WHERE provider='pingcode-mock' AND external_message_id=$1`, [failed.externalMessageId]);
    assert.equal(retrying?.status, 'RETRYING');
    assert.equal(retrying?.attempts, 3, 'a manual retry does not fabricate an attempt count');
    assert.ok(retrying!.next_attempt_at.getTime() <= Date.now() + 5000, 'the retry is due immediately');
    const { rows: [audit] } = await db.query<{ reason: string }>(
      `SELECT reason FROM admin_audit WHERE action='OWNLINE_DELIVERY_RETRY' AND target_id=$1`,
      [`pingcode-mock:${failed.externalMessageId}`]);
    assert.equal(audit?.reason, 'Manual OwnLine delivery retry');
    await assert.rejects(admin.retryDelivery(adminUser.id, 'pingcode-mock', failed.externalMessageId),
      apiFailure(409, 'DELIVERY_NOT_RETRYABLE'));

    const alreadyRetrying = await receipt('retrying', agentConnection);
    await attempt(alreadyRetrying.externalMessageId, alreadyRetrying.numberId, 'RETRYING');
    await assert.rejects(admin.retryDelivery(adminUser.id, 'pingcode-mock', alreadyRetrying.externalMessageId),
      apiFailure(409, 'DELIVERY_NOT_RETRYABLE'));

    const recorded = await receipt('recorded', agentConnection);
    const { rows: [message] } = await db.query<{ id: string }>(`INSERT INTO ownline_messages(provider,external_message_id,number_id,sender,body,received_at)
      VALUES('pingcode-mock',$1,$2,'TELCO','集成测试短信',now()) RETURNING id`, [recorded.externalMessageId, recorded.numberId]);
    await db.query(`INSERT INTO ownline_message_deliveries(provider,external_message_id,number_id,outcome,lease_id,message_id,occurred_at)
      VALUES('pingcode-mock',$1,$2,'NO_LEASE',NULL,$3,now())`, [recorded.externalMessageId, recorded.numberId, message!.id]);
    await attempt(recorded.externalMessageId, recorded.numberId, 'FAILED');
    await assert.rejects(admin.retryDelivery(adminUser.id, 'pingcode-mock', recorded.externalMessageId),
      apiFailure(409, 'DELIVERY_NOT_RETRYABLE'));

    const { rows: [deliveryCount] } = await db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM (
        SELECT provider,external_message_id FROM ownline_message_deliveries
        UNION SELECT provider,external_message_id FROM ownline_delivery_attempts WHERE status IN ('RETRYING','FAILED')
      ) keys WHERE provider='pingcode-mock' AND external_message_id=$1`, [failed.externalMessageId]);
    assert.equal(deliveryCount?.count, 1, 'facts and outstanding attempts are not duplicated');
  });
}
