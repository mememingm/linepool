import assert from 'node:assert/strict';
import { test } from 'node:test';
import type pg from 'pg';
import { Database } from '../../src/database.js';
import { Environment, validateDeployment, type DeploymentValidationValues } from '../../src/environment.js';
import { siteCapabilities } from '../../src/pc/site.js';
import { familyContext } from './family-context.js';

/** Shared receive-only suite on a generated local family integration database. */
export async function runOwnlineIntegrationTests(db: Database, environment: Environment, _admin: pg.ClientConfig) {
  const family = familyContext(environment);
  await test('OW0 environment resolves the requested lease-family site', () => {
    assert.equal(environment.siteId, process.env.ITEST_SITE);
    assert.equal(environment.product, 'NUMBER_LEASE');
    assert.equal(environment.cookieName, family.site === 'duplex' ? 'duplex_session' : 'ownline_session');
  });
  await test('OW1 migrations 056 and 057 created the OwnLine tables', async () => {
    const { rows: [storefront] } = await db.query<{ product: string }>('SELECT product FROM storefronts WHERE id=$1', [family.site]);
    assert.equal(storefront?.product, 'NUMBER_LEASE');
    const { rows } = await db.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'ownline\\_%' ORDER BY 1");
    assert.deepEqual(rows.map(row => row.table_name), [
      'ownline_agent_point_grants', 'ownline_delivery_attempts', 'ownline_idempotency', 'ownline_lease_periods', 'ownline_leases',
      'ownline_message_deliveries', 'ownline_message_reads', 'ownline_messages', 'ownline_mock_operations', 'ownline_number_listings',
      'ownline_number_locks', 'ownline_number_releases', 'ownline_order_plans', 'ownline_pack_prices', 'ownline_plan_durations',
      'ownline_quota_snapshots', 'ownline_shop_assets', 'ownline_shop_domains', 'ownline_shop_plans', 'ownline_shop_profiles',
      'ownline_sms_packs', 'ownline_stock_orders',
    ]);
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
}
