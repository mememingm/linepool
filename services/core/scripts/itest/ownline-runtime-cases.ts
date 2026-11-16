import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ownlineResponses } from '@linepool/contracts/ownline';
import type { Database } from '../../src/database.js';
import type { Environment } from '../../src/environment.js';
import { openOwnlineTestServer, ownlineFetch } from './ownline-test-server.js';
import { familyContext } from './family-context.js';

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
  } finally {
    await server.close();
  }
}
