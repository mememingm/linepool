import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ownlineResponses } from '@linepool/contracts/ownline';
import type { Database } from '../../src/database.js';
import type { Environment } from '../../src/environment.js';
import { openOwnlineTestServer, ownlineFetch } from './ownline-test-server.js';
import { familyContext } from './family-context.js';
import { PcHttpFailure, PcHttpSnapshotFailure } from '../../src/pc/http-provider.js';
import type { ConnectionRow, MockSnapshotProgress, PcResource } from '../../src/pc/model.js';
import { PcWorker } from '../../src/pc/worker.js';
import { claimPollCandidate } from '../../src/pc/worker-scope.js';
import { OwnlineAgentInventory } from '../../src/ownline/agent-inventory.js';

/** Real HTTP routes on the generated family database; providers remain local and mocked. */
export async function runOwnlineRuntimeTests(db: Database, environment: Environment) {
  const family = familyContext(environment);
  const server = await openOwnlineTestServer(db, environment, {
    admin: family.accountEmail('admin'), buyer: family.accountEmail('buyer'), agent: family.accountEmail('official'),
  });
  const adminCookie = server.cookies['admin']!;
  try {
    await test('OWHTTP1 anonymous catalog, authenticated buyer and trusted agent boundaries work over HTTP', async () => {
      const summary = await fetch(`${server.base}/ownline/catalog/summary`);
      assert.equal(summary.status, 200);
      ownlineResponses.catalogSummary.parse(await summary.json());
      assert.equal((await fetch(`${server.base}/ownline/leases`)).status, 401);
      assert.equal((await ownlineFetch(server.base, '/ownline/agent/numbers', server.cookies.buyer!, environment.values.WEB_ORIGIN)).status, 403);
      const inventory = await ownlineFetch(server.base, '/ownline/agent/numbers', server.cookies.agent!, environment.values.WEB_ORIGIN);
      assert.equal(inventory.status, 200);
      ownlineResponses.agentNumbers.parse(await inventory.json());
      assert.equal((await ownlineFetch(server.base, '/pc/session', server.cookies.agent!, environment.values.WEB_ORIGIN)).status, 200);
      assert.equal((await ownlineFetch(server.base, '/admin/session', server.cookies.buyer!, environment.values.WEB_ORIGIN)).status, 403);
      assert.equal((await ownlineFetch(server.base, '/admin/session', adminCookie, environment.values.WEB_ORIGIN)).status, 200);
    });
    await test('OWHTTP5 a stale tab naming another account gets SESSION_CHANGED instead of the current account data', async () => {
      const { rows: [buyer] } = await db.query<{ id: string }>('SELECT id FROM users WHERE email=$1', [family.accountEmail('buyer')]);
      const call = (expect?: string) => fetch(`${server.base}/ownline/leases`, { headers: {
        Cookie: server.cookies.buyer!, Origin: environment.values.WEB_ORIGIN, Accept: 'application/json',
        ...(expect === undefined ? {} : { 'X-Ownline-Expect-User': expect }) } });
      assert.equal((await call()).status, 200);
      assert.equal((await call(buyer!.id)).status, 200);
      const stale = await call(randomUUID());
      assert.equal(stale.status, 409);
      assert.equal(((await stale.json()) as { error: { code: string } }).error.code, 'SESSION_CHANGED');
      // Writes are refused the same way, before any business logic runs.
      const write = await fetch(`${server.base}/account/profile`, { method: 'PATCH', headers: {
        Cookie: server.cookies.buyer!, Origin: environment.values.WEB_ORIGIN, Accept: 'application/json', 'Content-Type': 'application/json',
        'X-Ownline-Expect-User': randomUUID() }, body: JSON.stringify({ displayName: 'Stale tab must not rename' }) });
      assert.equal(write.status, 409);
      const { rows: [after] } = await db.query<{ display_name: string }>('SELECT display_name FROM users WHERE id=$1', [buyer!.id]);
      assert.notEqual(after!.display_name, 'Stale tab must not rename');
    });
    await test(`${family.fixtureName} HTTP all registered outbound SMS surfaces are absent`, async () => {
      const lease = randomUUID();
      for (const path of [`once/leases/${lease}/outbound`, `once/leases/${lease}/chat/demo/send`,
        `ownline/leases/${lease}/outbound`, 'pc/send']) {
        const response = await ownlineFetch(server.base, `/${path}`, adminCookie, environment.values.WEB_ORIGIN, {
          method: 'POST', idempotencyKey: randomUUID(),
          body: { recipient: '+12135550100', body: 'Local receive-only boundary check' },
        });
        assert.equal(response.status, 404, `Outbound path ${path} must not exist`);
      }
      const capability = await ownlineFetch(server.base, '/pc/connection', server.cookies.agent!, environment.values.WEB_ORIGIN, {
        method: 'PATCH', body: { enabledCapabilities: ['SEND_SMS'] },
      });
      assert.ok([400, 409].includes(capability.status));
      const { rows: [connection] } = await db.query<{ capabilities: string[]; enabled_capabilities: string[] }>(
        'SELECT capabilities,enabled_capabilities FROM upstream_accounts WHERE storefront_id=$1 AND external_account_id=$2',
        [family.storefrontId, family.externalAccountId('official')]);
      assert.ok(connection && !connection.capabilities.includes('SEND_SMS') && !connection.enabled_capabilities.includes('SEND_SMS'));
    });
    if (environment.siteId === 'duplex') {
      await test('Duplex HTTP keeps every SMS send surface absent', async () => {
        const lease = randomUUID();
        for (const path of [`once/leases/${lease}/outbound`, `once/leases/${lease}/chat/demo/send`,
          `ownline/leases/${lease}/outbound`, `ownline/leases/${lease}/chat/demo/send`,
          `duplex/leases/${lease}/outbound`, `duplex/leases/${lease}/chat/demo/send`, 'pc/send']) {
          const response = await ownlineFetch(server.base, `/${path}`, adminCookie, environment.values.WEB_ORIGIN, {
            method: 'POST', idempotencyKey: randomUUID(),
            body: { recipient: '+12135550100', body: 'Receive-only boundary check' },
          });
          assert.equal(response.status, 404, `Duplex outbound path ${path} must not exist`);
        }
      });
    }
    await test(`${family.fixtureName} HTTP nickname form updates only the signed-in account`, async () => {
      const displayName = `${family.fixtureName} 集成买家`;
      const response = await ownlineFetch(server.base, '/account/profile', server.cookies.buyer!, environment.values.WEB_ORIGIN, {
        method: 'PATCH', body: { displayName },
      });
      assert.equal(response.status, 200);
      const { rows: [buyer] } = await db.query<{ display_name: string }>('SELECT display_name FROM users WHERE email=$1', [family.accountEmail('buyer')]);
      assert.equal(buyer?.display_name, displayName);
      const forbidden = await ownlineFetch(server.base, '/account/profile', server.cookies.buyer!, environment.values.WEB_ORIGIN, {
        method: 'PATCH', body: { displayName: 'Other account', userId: randomUUID() },
      });
      assert.equal(forbidden.status, 400);
    });
    await test('OWHTTP4 agents persist custom callback URLs without rotating routes or exposing another connection', async () => {
      const fixture = randomUUID();
      const emails = { a: `callback-a-${fixture}@pinclode.invalid`, b: `callback-b-${fixture}@pinclode.invalid` };
      await db.transaction(async client => {
        for (const [name, email] of Object.entries(emails)) {
          const userId = randomUUID(), agentId = randomUUID(), connectionId = randomUUID();
          const subject = `callback-${name}-${fixture}`;
          await client.query(`INSERT INTO users(id,email,password_hash,display_name,auth_kind)
            VALUES($1,$2,'!PINCLODE:no-local-password','Callback fixture','PINCLODE')`, [userId, email]);
          await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [userId]);
          await client.query('INSERT INTO agents(id,user_id,name) VALUES($1,$2,$3)', [agentId, userId, subject]);
          await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
            VALUES('ownline',$1,$2,$3,$4,$5)`, [environment.values.PC_APPLICATION_ID, environment.values.PC_ISSUER, subject, userId, agentId]);
          await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,owner_kind,agent_id,
              application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,next_poll_at)
            VALUES($1,'pingcode',$2,'ownline','AGENT',$3,$4,$5,$2,'ACTIVE',ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],now()+interval '1 day')`,
          [connectionId, subject, agentId, environment.values.PC_APPLICATION_ID, environment.values.PC_ISSUER]);
        }
      });
      const callbackEnvironment = Object.create(environment) as Environment;
      Object.defineProperty(callbackEnvironment, 'values', { value: { ...environment.values,
        ['OWNLINE_PC_WEBHOOK_' + 'KEY']: randomBytes(32).toString('hex') } });
      const callbacks = await openOwnlineTestServer(db, callbackEnvironment, { ...emails, buyer: 'buyer@ownline.local' });
      const request = (cookie: string, path: string, input: { method?: string; body?: unknown } = {}) =>
        ownlineFetch(callbacks.base, `/ownline/agent/pc-webhook${path}`, cookie, environment.values.WEB_ORIGIN, input);
      const read = async (cookie: string) => ownlineResponses.agentPcWebhook.parse(await (await request(cookie, '')).json()).data.item;
      try {
        const url = 'http://127.0.0.1:3079/webhook?source=ownline';
        const saved = await request(callbacks.cookies.a!, '/callback', { method: 'PUT', body: { callbackUrl: url } });
        assert.equal(saved.status, 200);
        const first = ownlineResponses.agentPcWebhook.parse(await saved.json()).data.item!;
        assert.equal(first.callbackUrl, url);
        assert.equal((await read(callbacks.cookies.a!))?.callbackUrl, url, 'reload reads the persisted manual URL');
        assert.equal((await read(callbacks.cookies.b!))?.callbackUrl, null, 'another agent remains unconfigured');
        assert.equal((await request(callbacks.cookies.a!, '', { method: 'PUT', body: { secret: 'callback-test-signing-secret' } })).status, 200);
        const before = await db.query<{ route_token: string; secret_encrypted: Buffer }>(
          'SELECT route_token,secret_encrypted FROM ownline_pc_webhooks WHERE connection_id=$1', [first.connectionId]);
        const otherUrl = 'https://receiver.example.test/events';
        assert.equal((await request(callbacks.cookies.b!, '/callback', { method: 'PUT', body: { callbackUrl: otherUrl } })).status, 200);
        assert.equal((await read(callbacks.cookies.a!))?.callbackUrl, url);
        assert.equal((await request(callbacks.cookies.a!, '/route', { method: 'POST', body: {} })).ok, true);
        assert.equal((await read(callbacks.cookies.a!))?.callbackUrl, url, 'regenerating the default does not erase a manual URL');
        assert.equal((await request(callbacks.cookies.buyer!, '/callback', { method: 'PUT', body: { callbackUrl: url } })).status, 403);
        for (const invalid of ['javascript:alert(1)', 'ftp://receiver.example.test/hook', '/relative', 'https://user:pass@receiver.example.test/hook', 'https://receiver.example.test/hook#fragment']) {
          assert.equal((await request(callbacks.cookies.a!, '/callback', { method: 'PUT', body: { callbackUrl: invalid } })).status, 400);
        }
        assert.equal((await request(callbacks.cookies.a!, '/callback', {
          method: 'PUT', body: { callbackUrl: otherUrl, connectionId: (await read(callbacks.cookies.b!))?.connectionId },
        })).status, 400);
        assert.equal((await read(callbacks.cookies.a!))?.callbackUrl, url, 'rejected writes leave the saved URL intact');
        const restored = await request(callbacks.cookies.a!, '/callback', { method: 'PUT', body: { callbackUrl: null } });
        assert.equal(restored.status, 200);
        const defaultUrl = ownlineResponses.agentPcWebhook.parse(await restored.json()).data.item!.callbackUrl;
        assert.ok(defaultUrl?.endsWith(`/api/ownline/webhooks/pingcode/${before.rows[0]!.route_token}`));
        const after = await db.query<{ route_token: string; secret_encrypted: Buffer; callback_url: string | null }>(
          'SELECT route_token,secret_encrypted,callback_url FROM ownline_pc_webhooks WHERE connection_id=$1', [first.connectionId]);
        assert.equal(after.rows[0]!.callback_url, null);
        assert.equal(after.rows[0]!.route_token, before.rows[0]!.route_token);
        assert.deepEqual(after.rows[0]!.secret_encrypted, before.rows[0]!.secret_encrypted);
        assert.equal((await read(callbacks.cookies.b!))?.callbackUrl, otherUrl);
      } finally { await callbacks.close(); }
    });
    await test('OWPC1 transport retry preserves offline facts and listing, then rechecks offline OwnLine resources early', async () => {
      const workerEnvironment = Object.create(environment) as Environment;
      Object.defineProperty(workerEnvironment, 'values', { value: { ...environment.values, PC_MODE: 'real',
        PC_POLL_IDLE_SECONDS: 300, PC_POLL_MESSAGE_SECONDS: 10 } });
      const connectionId = randomUUID(), agentId = randomUUID(), userId = randomUUID(), shopId = randomUUID();
      const numberAId = randomUUID(), numberBId = randomUUID(), suffix = randomUUID();
      const externalAccountId = `itest-offline-${suffix}`;
      const subject = `itest-offline-${suffix}`;
      const digits = randomUUID().replace(/\D/g, '').padEnd(14, '0');
      const phoneA = `+1213${2 + Number(digits[0]) % 8}${digits.slice(1, 7)}`;
      const phoneB = `+1415${2 + Number(digits[7]) % 8}${digits.slice(8, 14)}`;
      const externalA = `itest-offline:${suffix}:a`, externalB = `itest-offline:${suffix}:b`;
      const { rows: [admin] } = await db.query<{ id: string }>("SELECT id FROM users WHERE email='admin@ownline.local'");
      assert.ok(admin);
      const lastSyncedAt = new Date('2026-10-01T00:00:00.000Z');
      await db.transaction(async client => {
        await client.query(`INSERT INTO users(id,email,password_hash,display_name,auth_kind)
          VALUES($1,$2,'!PINCLODE:no-local-password','Snapshot worker fixture','PINCLODE')`, [userId, `${userId}@pinclode.invalid`]);
        await client.query('INSERT INTO agents(id,user_id,name) VALUES($1,$2,$3)', [agentId, userId, `Snapshot ${suffix.slice(0, 6)}`]);
        await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
          VALUES('ownline',$1,$2,$3,$4,$5)`, [workerEnvironment.values.PC_APPLICATION_ID, workerEnvironment.values.PC_ISSUER,
          subject, userId, agentId]);
        await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,owner_kind,agent_id,
            application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_token,access_expires_at,
            refresh_expires_at,last_synced_at,next_poll_at)
          VALUES($1,'pingcode',$2,'ownline','AGENT',$3,$4,$5,$6,'ACTIVE',ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],
            'itest-access',now()+interval '1 hour',now()+interval '1 day',$7,now())`,
        [connectionId, externalAccountId, agentId, workerEnvironment.values.PC_APPLICATION_ID, workerEnvironment.values.PC_ISSUER,
          subject, lastSyncedAt]);
        await client.query(`INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by)
          VALUES($1,'ownline','AGENT',$2,$3,$4)`, [shopId, agentId, connectionId, admin.id]);
        await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,
            resource_expires_at,pc_capabilities,capability,source_missing)
          VALUES($1,'us',$2,$3,'OFFLINE',now()+interval '90 days',ARRAY['NUMBER_LEASE'],'RECEIVE',false),
            ($4,'us',$5,$3,'ONLINE',now()+interval '90 days',ARRAY['NUMBER_LEASE'],'RECEIVE',false)`,
        [numberAId, phoneA, connectionId, numberBId, phoneB]);
        await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
          VALUES('pingcode',$1,$2,NULL),('pingcode',$3,$4,NULL)`, [externalA, numberAId, externalB, numberBId]);
        await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
          VALUES($1,$3,false,$4),($2,$3,false,$4)`, [numberAId, numberBId, shopId, admin.id]);
      });

      const readSources = async (availableA: boolean): Promise<PcResource[]> => {
        const { rows } = await db.query<{ id: string; external_number_id: string; phone_number: string; region_id: string;
          external_project_id: string | null; resource_expires_at: Date | null; pc_capabilities: PcResource['capabilities']; resource_status: string; source_missing: boolean }>(`SELECT n.id,b.external_number_id,n.phone_number,n.region_id,b.external_project_id,
            n.resource_expires_at,n.pc_capabilities,n.resource_status,n.source_missing
          FROM phone_numbers n JOIN provider_resource_bindings b ON b.number_id=n.id AND b.provider='pingcode'
          WHERE n.upstream_account_id=$1 ORDER BY n.id`, [connectionId]);
        return rows.map(row => ({ external_number_id: row.external_number_id, phone_number: row.phone_number, region_id: row.region_id,
          external_project_id: row.external_project_id, platform_id: null, capabilities: row.pc_capabilities,
          source_available: row.id === numberAId ? availableA : row.resource_status === 'ONLINE' && !row.source_missing,
          resource_expires_at: row.resource_expires_at }));
      };
      const completedProgress = (fetchedCount: number): MockSnapshotProgress => ({ complete: true, pageSize: 100,
        successfulPages: 1, fetchedCount, failedPage: null,
        pages: [{ cursor: null, nextCursor: null, fetchedCount, status: 'SUCCEEDED' }] });
      const incompleteProgress: MockSnapshotProgress = { complete: false, pageSize: 100, successfulPages: 1,
        fetchedCount: 1, failedPage: 2, pages: [
          { cursor: null, nextCursor: 'partial-page', fetchedCount: 1, status: 'SUCCEEDED' },
          { cursor: 'partial-page', nextCursor: null, fetchedCount: 0, status: 'FAILED' },
        ] };
      let snapshotCalls = 0;
      const http = {
        snapshot: async (): Promise<{ resources: PcResource[]; progress: MockSnapshotProgress }> => {
          snapshotCalls++;
          if (snapshotCalls === 1) {
            const failed: MockSnapshotProgress = { complete: false, pageSize: 100, successfulPages: 0, fetchedCount: 0,
              failedPage: 1, pages: [{ cursor: null, nextCursor: null, fetchedCount: 0, status: 'FAILED' }] };
            throw new PcHttpSnapshotFailure(failed, new PcHttpFailure('UNKNOWN', 'PC_TRANSPORT_UNKNOWN'));
          }
          const resources = await readSources(snapshotCalls !== 4);
          if (snapshotCalls === 3) return { resources: resources.filter(resource => resource.external_number_id === externalA), progress: incompleteProgress };
          return { resources, progress: completedProgress(resources.length) };
        },
        messages: async () => ({ messages: [], page: { hasMore: false, nextCursor: null } }),
      };
      const worker = new PcWorker(db, workerEnvironment, {} as never, {} as never, http as never, {} as never);
      const workerInternals = worker as unknown as { poll: (connection: ConnectionRow) => Promise<void>; nextSnapshotAt: Map<string, number> };
      const inventory = new OwnlineAgentInventory(db, workerEnvironment);
      const readInventory = () => inventory.numbers({ id: userId, authKind: 'PINCLODE', agentId });
      const queueSync = async () => {
        await db.query(`INSERT INTO provider_sync_tasks(provider,scope_kind,upstream_account_id,external_project_id,mode,status)
          VALUES('pingcode','ACCOUNT',$1,NULL,'MANUAL','PENDING')`, [connectionId]);
        await db.query('UPDATE upstream_accounts SET next_poll_at=now() WHERE id=$1', [connectionId]);
      };
      const poll = async () => {
        const connection = await claimPollCandidate(db, { storefrontId: 'ownline', applicationId: workerEnvironment.values.PC_APPLICATION_ID!,
          issuer: workerEnvironment.values.PC_ISSUER!, provider: 'pingcode', claimId: randomUUID(),
          scope: { mode: 'list', ids: [connectionId], exclude: [] } });
        assert.ok(connection, 'the test connection should be due for a worker poll');
        await workerInternals.poll(connection);
      };

      workerInternals.nextSnapshotAt.set(connectionId, Date.now() + 300_000);
      await queueSync();
      await poll();
      const afterFailure = await readInventory();
      const offlineA = afterFailure.items.find(item => item.id === numberAId);
      assert.equal(offlineA?.status, 'UNAVAILABLE');
      assert.equal(offlineA?.unavailableReason, 'OFFLINE');
      assert.equal(offlineA?.listed, false, 'transport failure must not alter the agent’s manual unlisting');
      assert.equal(afterFailure.syncProblem, 'PC_TRANSPORT_UNKNOWN');
      assert.equal(afterFailure.lastSyncedAt, lastSyncedAt.toISOString());
      assert.equal(workerInternals.nextSnapshotAt.has(connectionId), false, 'a transport error discards the cached snapshot deadline');
      const { rows: [retry] } = await db.query<{ seconds: number }>(`SELECT EXTRACT(EPOCH FROM (next_poll_at-now()))::float8 AS seconds
        FROM upstream_accounts WHERE id=$1`, [connectionId]);
      assert.ok(retry && retry.seconds > 0 && retry.seconds <= 10, 'retry should use the 10s message cadence instead of 300s idle cadence');

      await db.query('UPDATE upstream_accounts SET next_poll_at=now() WHERE id=$1', [connectionId]);
      await poll();
      assert.equal(snapshotCalls, 2, 'the next poll retries the snapshot after the cached deadline is cleared');
      const recovered = await readInventory();
      assert.equal(recovered.items.find(item => item.id === numberAId)?.status, 'AVAILABLE');
      assert.equal(recovered.items.find(item => item.id === numberAId)?.listed, false);
      assert.equal(recovered.syncProblem, null);
      assert.ok(Date.parse(recovered.lastSyncedAt!) > lastSyncedAt.getTime());
      const onlineDeadline = workerInternals.nextSnapshotAt.get(connectionId)! - Date.now();
      assert.ok(onlineDeadline > 290_000 && onlineDeadline <= 300_000, 'online snapshots retain the normal 300s interval');

      await queueSync();
      await poll();
      const afterPartial = await readInventory();
      assert.equal(snapshotCalls, 3);
      assert.equal(afterPartial.items.find(item => item.id === numberBId)?.status, 'AVAILABLE');
      assert.equal(afterPartial.items.find(item => item.id === numberBId)?.unavailableReason, null);
      assert.equal(afterPartial.lastSyncedAt, recovered.lastSyncedAt, 'an incomplete snapshot must not advance lastSyncedAt');
      assert.equal(afterPartial.syncProblem, 'PC_SNAPSHOT_FAILED');

      await queueSync();
      await poll();
      const sourceOffline = await readInventory();
      assert.equal(snapshotCalls, 4);
      assert.equal(sourceOffline.items.find(item => item.id === numberAId)?.status, 'UNAVAILABLE');
      assert.equal(sourceOffline.items.find(item => item.id === numberAId)?.unavailableReason, 'OFFLINE');
      assert.equal(sourceOffline.items.find(item => item.id === numberAId)?.listed, false);
      assert.equal(sourceOffline.items.find(item => item.id === numberBId)?.status, 'AVAILABLE');
      const offlineDeadline = workerInternals.nextSnapshotAt.get(connectionId)! - Date.now();
      assert.ok(offlineDeadline > 55_000 && offlineDeadline <= 60_000, 'a live OFFLINE resource is rechecked within 60s');

      await queueSync();
      await poll();
      const sourceRecovered = await readInventory();
      assert.equal(snapshotCalls, 5);
      assert.equal(sourceRecovered.items.find(item => item.id === numberAId)?.status, 'AVAILABLE');
      assert.equal(sourceRecovered.items.find(item => item.id === numberAId)?.listed, false);
      const recoveredDeadline = workerInternals.nextSnapshotAt.get(connectionId)! - Date.now();
      assert.ok(recoveredDeadline > 290_000 && recoveredDeadline <= 300_000, 'successful recovery restores the normal 300s interval');
    });
  } finally {
    await server.close();
  }
}
