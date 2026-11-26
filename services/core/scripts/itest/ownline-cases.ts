import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type pg from 'pg';
import { Database } from '../../src/database.js';
import { Environment, validateDeployment, type DeploymentValidationValues } from '../../src/environment.js';
import { siteCapabilities } from '../../src/pc/site.js';
import { familyContext } from './family-context.js';
import { RuntimeModule } from '../../src/application.js';
import { PcWorker } from '../../src/pc/worker.js';

/** Shared receive-only suite on a generated local family integration database. */
export async function runOwnlineIntegrationTests(db: Database, environment: Environment, _admin: pg.ClientConfig) {
  const family = familyContext(environment);
  await test('OW0 environment resolves the requested lease-family site', () => {
    assert.equal(environment.siteId, process.env.ITEST_SITE);
    assert.equal(environment.product, 'NUMBER_LEASE');
    assert.equal(environment.cookieName, family.site === 'duplex' ? 'duplex_session' : 'ownline_session');
  });
  await test('OW1 lease-family migrations create the required commerce and forwarding tables', async () => {
    const { rows: [storefront] } = await db.query<{ product: string }>('SELECT product FROM storefronts WHERE id=$1', [family.site]);
    assert.equal(storefront?.product, 'NUMBER_LEASE');
    const { rows } = await db.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'ownline\\_%' ORDER BY 1");
    const tables = new Set(rows.map(row => row.table_name));
    for (const required of [
      'ownline_agent_point_grants', 'ownline_delivery_attempts', 'ownline_idempotency', 'ownline_lease_periods', 'ownline_leases',
      'ownline_message_deliveries', 'ownline_message_reads', 'ownline_messages', 'ownline_mock_operations', 'ownline_number_listings',
      'ownline_number_locks', 'ownline_number_releases', 'ownline_order_plans', 'ownline_pack_prices', 'ownline_plan_durations',
      'ownline_quota_snapshots', 'ownline_shop_assets', 'ownline_shop_domains', 'ownline_shop_plans', 'ownline_shop_profiles',
      'ownline_sms_packs', 'ownline_stock_orders', 'ownline_forward_targets', 'ownline_forward_verifications', 'ownline_forward_jobs',
      'ownline_hold_durations', 'ownline_shop_hold_plans', 'ownline_order_hold_plans',
    ]) assert.ok(tables.has(required), `missing OwnLine table: ${required}`);
  });
  await test('OW2 production OwnLine refuses unsafe deployment switches', () => {
    const base: DeploymentValidationValues = { NODE_ENV: 'production', SITE_ID: family.site, PROCESS_ROLE: 'worker', PC_MODE: 'mock',
      LOCAL_SANDBOX: true, PC_WORKER_SCOPE: 'list', PC_WORKER_CONNECTION_IDS: [] };
    assert.deepEqual(validateDeployment(base, {}), ['PC_MODE must be "real"', 'LOCAL_SANDBOX must be "false"',
      'PC_WORKER_SCOPE must be set explicitly', 'PC_WORKER_CONNECTION_IDS must not be empty when PC_WORKER_SCOPE=list',
      'OWNLINE_DELIVERY_SINCE must be set']);
    assert.deepEqual(validateDeployment({ ...base, PC_MODE: 'real', LOCAL_SANDBOX: false, PC_WORKER_SCOPE: 'agents',
      OWNLINE_DELIVERY_SINCE: '2026-11-12T00:00:00Z' }, { PC_WORKER_SCOPE: 'agents' }), []);
    assert.deepEqual(validateDeployment({ ...base, PROCESS_ROLE: 'api', PC_MODE: 'real', LOCAL_SANDBOX: false }, {}), []);
  });
  await test('OW3 OwnLine is receive-only at the capability layer', () => {
    assert.deepEqual(siteCapabilities(family.site, ['SEND_SMS']), ['NUMBER_LEASE']);
    assert.deepEqual(siteCapabilities('linepool'), ['SMS_CODE']);
    assert.deepEqual(siteCapabilities('once', ['SEND_SMS']), ['NUMBER_LEASE', 'SEND_SMS']);
  });
  await test('OW4 OwnLine seed has two isolated agents and five official US areas', async () => {
    const { rows } = await db.query<{ area: string; count: number }>(`SELECT substring(n.phone_number FROM 3 FOR 3) AS area,count(*)::int
      FROM phone_numbers n JOIN shops s ON s.connection_id=n.upstream_account_id
      WHERE s.site_id=$1 AND s.kind='OFFICIAL' AND s.status='ACTIVE' GROUP BY 1 ORDER BY 1`, [family.site]);
    assert.deepEqual(rows.map(row => row.area), ['213','305','415','512','646']);
    assert.ok(rows.every(row => row.count >= 5 && row.count <= 8));
    const { rows: shops } = await db.query<{ connections: number; kinds: number }>(`SELECT count(DISTINCT connection_id)::int AS connections,
      count(DISTINCT kind)::int AS kinds FROM shops WHERE site_id=$1 AND status='ACTIVE'`, [family.site]);
    assert.equal(shops[0]?.connections, 2);
    assert.equal(shops[0]?.kinds, 2);
  });
  await test('OW5 OwnLine database rejects SEND_SMS capabilities', async () => {
    await assert.rejects(db.transaction(async client => {
      await client.query(`UPDATE upstream_accounts SET capabilities=ARRAY['NUMBER_LEASE','SEND_SMS']
        WHERE storefront_id=$1 AND external_account_id=$2`, [family.site, family.externalAccountId('official')]);
    }), /capabilities exceed storefront product/);
  });
  await test('OW6 Mock worker finishes a successful poll without a false snapshot failure', async () => {
    const { rows: [connection] } = await db.query<{ id: string; poll_version: string }>(
      `SELECT id,poll_version FROM upstream_accounts WHERE storefront_id=$1 AND external_account_id=$2`,
      [family.site, family.externalAccountId('official')]);
    assert.ok(connection, 'seeded official Mock connection must exist');
    const workerEnvironment = Object.create(environment) as Environment;
    Object.defineProperty(workerEnvironment, 'values', { value: {
      ...environment.values, PROCESS_ROLE: 'worker', PC_WORKER_SCOPE: 'list', PC_WORKER_CONNECTION_IDS: [connection.id],
    }, enumerable: true });
    const workerDatabase = new Database(workerEnvironment);
    let app: INestApplicationContext | undefined;
    try {
      await db.query('UPDATE upstream_accounts SET next_poll_at=now() WHERE id=$1', [connection.id]);
      app = await NestFactory.createApplicationContext(RuntimeModule.forRoot(workerEnvironment, workerDatabase), {
        logger: false, abortOnError: false,
      });
      let settled: { problem: string | null; auth_status: string } | undefined;
      const deadline = Date.now() + 10_000;
      do {
        const { rows: [state] } = await db.query<{ problem: string | null; auth_status: string }>(
          `SELECT problem,auth_status FROM upstream_accounts WHERE id=$1 AND poll_version>$2::bigint
            AND last_synced_at IS NOT NULL AND poll_claim_id IS NULL`, [connection.id, connection.poll_version]);
        if (state) { settled = state; break; }
        await delay(25);
      } while (Date.now() < deadline);
      assert.ok(settled, 'Mock worker must finish its claimed snapshot and release the poll claim');
      assert.equal(settled.problem, null, 'a successful Mock snapshot must not show PC_SNAPSHOT_FAILED');
      assert.equal(settled.auth_status, 'ACTIVE');
    } finally {
      if (app) {
        try { await app.get(PcWorker).onModuleDestroy(); }
        finally { await app.close(); }
      } else await workerDatabase.onModuleDestroy();
    }
  });
}
