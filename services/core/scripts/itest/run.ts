import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { migrateDatabase } from '../../db/migrate.js';
import { Database } from '../../src/database.js';
import { Environment, SITE_DEFAULTS } from '../../src/environment.js';
import { isLeaseFamily } from '../../src/lease-family.js';
import { runOwnlineIntegrationTests } from './ownline-cases.js';
import { runOwnlineStockTests } from './ownline-stock-cases.js';
import { runOwnlineShopTests } from './ownline-shop-cases.js';
import { runOwnlineAdminTests } from './ownline-admin-cases.js';
import { runOwnlineCommerceTests } from './ownline-commerce-cases.js';
import { runOwnlineMessagingTests } from './ownline-messaging-cases.js';
import { runOwnlineRuntimeTests } from './ownline-runtime-cases.js';
import { runOwnlineE2eTests } from './ownline-e2e-cases.js';
import { runOwnlineSelfserveTests, runOwnlineSelfserveEmailIsolationTests } from './ownline-selfserve-cases.js';
import { runOwnlinePaymentTests } from './ownline-payment-cases.js';
import { runOwnlineForwardTests } from './ownline-forward-cases.js';
import { runOwnlineHoldPlanTests } from './ownline-hold-plan-cases.js';
import { runOwnlineReferralTests } from './ownline-referral-cases.js';
import { runOwnlineTermTests } from './ownline-term-cases.js';
import { runOwnlineAnalyticsTests } from './ownline-analytics-cases.js';
import { runOwnlineOtpCheckoutTests, runOwnlineOtpTests } from './ownline-otp-cases.js';
import { runOwnlineHeroSmsTests } from './ownline-herosms-cases.js';
import { runOwnlineStripeTests } from './ownline-stripe-cases.js';
import { runOwnlinePcW0Tests } from './ownline-pc-w0-cases.js';
import { runOwnlineW1aReportTests } from './ownline-w1a-report-cases.js';
import { runOwnlineW1bAdminPricingTests } from './ownline-w1b-admin-pricing-cases.js';
import { runDuplexCopilotTests } from './duplex-copilot-cases.js';
import { runDuplexPcW0Tests } from './duplex-pc-w0-cases.js';
import { runDuplexW2InfraTests } from './duplex-w2-infra-cases.js';
import { runDuplexW3ConsoleTests } from './duplex-w3-console-cases.js';
import { hash } from 'bcryptjs';
import { seedOwnline } from '../../db/ownline-seed.js';
import { schemaSnapshot, type SchemaDefinition } from './schema-snapshot.js';

/** Site under test is selected only by the explicit integration switch. */
const site = process.env.ITEST_SITE === 'duplex' ? 'duplex' : 'ownline';
if (process.env.ITEST_SITE && process.env.ITEST_SITE !== site) throw new Error('ITEST_SITE must be ownline or duplex');

// Explicit maintenance credentials only: never load .env or fall back to DATABASE_URL/PG*.
function targets() {
  if (process.env.NODE_ENV === 'production') throw new Error('Integration tests are disabled in production');
  let admin: URL;
  try { admin = new URL(process.env.TEST_DATABASE_ADMIN_URL ?? ''); }
  catch { throw new Error('TEST_DATABASE_ADMIN_URL must explicitly name the local postgres maintenance database'); }
  if (!['postgres:', 'postgresql:'].includes(admin.protocol) || admin.hostname !== '127.0.0.1'
    || !/^\d+$/.test(admin.port) || Number(admin.port) < 1 || Number(admin.port) > 65535 || Number(admin.port) === 5432
    || !admin.username || !admin.password || admin.pathname !== '/postgres' || admin.search || admin.hash) {
    throw new Error('Maintenance URL requires credentials, host 127.0.0.1, a non-5432 port, /postgres, and no URL options');
  }
  const database = `${site}_itest_${randomBytes(8).toString('hex')}_itest`;
  const target = new URL(admin.href);
  target.pathname = `/${database}`;
  // Hard-coded target policy; no environment flag can permit sandbox, remote hosts or another database name.
  if (target.hostname !== '127.0.0.1' || Number(target.port) === 5432
    || !/^(ownline|duplex)_itest_[a-f0-9]{16}_itest$/.test(database) || !database.endsWith('_itest')) {
    throw new Error('Integration target must be a fresh local <site>_itest_<suffix>_itest database');
  }
  const config = {
    host: '127.0.0.1', port: Number(admin.port),
    user: decodeURIComponent(admin.username), password: decodeURIComponent(admin.password),
    ssl: false, options: '-c search_path=public', connectionTimeoutMillis: 5000,
  };
  return { database, target, adminConfig: { ...config, database: 'postgres' }, testConfig: { ...config, database } };
}

function environment(target: URL, mode: 'mock' | 'real') {
  const previous = process.env;
  try {
    // The existing NODE_ENV=test helper permits *_test, not *_itest. This harness enforces its own stricter
    // database boundary above and supplies a completely isolated development configuration to the services.
    process.env = {
      NODE_ENV: 'development', SITE_ID: site, DATABASE_URL: target.href, PC_MODE: mode,
      LOCAL_SANDBOX: isLeaseFamily(site) ? 'true' : 'false', PROCESS_ROLE: 'api',
      ADMIN_POINTS_GRANT_ENABLED: isLeaseFamily(site) ? 'true' : 'false',
      // Only the SQL-backed shop ordering/delivery classes are constructed; no real provider client exists.
      PC_BASE_URL: 'http://127.0.0.1:1', PC_CLIENT_SECRET: 'itest-local-unused',
      PC_APPLICATION_ID: isLeaseFamily(site) ? `mock-${site}` : `itest-${site}`, PC_ISSUER: isLeaseFamily(site) ? 'mock-pinclode' : 'itest-local',
      PC_AUTH_CALLBACK_URL: `http://127.0.0.1:${SITE_DEFAULTS[site].webPort}/api/pc/auth/callback`, PC_NUMBER_REGION: 'us',
    };
    return new Environment();
  } finally {
    process.env = previous;
  }
}

async function assertIdentity(client: pg.Client, database: string, port: number) {
  const { rows: [identity] } = await client.query<{ database: string; host: string; port: number }>(
    'SELECT current_database() AS database, host(inet_server_addr()) AS host, inet_server_port() AS port');
  assert.deepEqual(identity, { database, host: '127.0.0.1', port });
}

async function main() {
  const { database, target, adminConfig, testConfig } = targets();
  const admin = new pg.Client(adminConfig);
  let created = false;
  let db: Database | undefined;
  try {
    // /postgres is used only for database lifecycle SQL; all migrations, fixtures and tests use the generated target.
    await admin.connect();
    await assertIdentity(admin, 'postgres', adminConfig.port);
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    created = true;
    const { rows: [siteSetting] } = await admin.query<{ statement: string }>(
      'SELECT format(\'ALTER DATABASE %I SET app.site_id=%L\',$1::text,$2::text) AS statement', [database, site]);
    await admin.query(siteSetting!.statement);
    console.log(`Created integration database ${database}`);
    const migration = new pg.Client(testConfig);
    try {
      await migration.connect();
      await assertIdentity(migration, database, testConfig.port);
      let ownlineSchema: SchemaDefinition[] | undefined;
      const applied = await migrateDatabase(migration, new URL('../../../../db/migrations/', import.meta.url), async file => {
        if (site === 'ownline' && file.startsWith('060_')) ownlineSchema = await schemaSnapshot(migration);
      });
      console.log(`Applied ${applied.length} migrations`);
      if (ownlineSchema) {
        assert.deepEqual(await schemaSnapshot(migration), ownlineSchema, 'Duplex 060 must preserve every OwnLine schema definition');
        console.log('Duplex conditional migration OwnLine schema comparison: unchanged');
      }
      if (isLeaseFamily(site)) {
        const snapshotDirectory = new URL('../../../../.local/', import.meta.url);
        await mkdir(snapshotDirectory, { recursive: true });
        await writeFile(new URL(`duplex-d1-${site}-schema.json`, snapshotDirectory), JSON.stringify(await schemaSnapshot(migration), null, 2));
        await migration.query('BEGIN');
        try {
          await seedOwnline(migration, await hash(randomBytes(24).toString('hex'), 4), site);
          // The product sells 30-day leases only, but the suites still exercise the generic plan logic with a 7-day fixture.
          await migration.query(`INSERT INTO lease_plans(storefront_id,days,price_minor,points_price,currency,label)
            VALUES($1,7,0,70,'CNY','7 天') ON CONFLICT(storefront_id,days) DO NOTHING`, [site]);
          await migration.query('COMMIT');
        } catch (error) { await migration.query('ROLLBACK'); throw error; }
      }
    } finally {
      await migration.end();
    }
    const mock = environment(target, 'mock');
    db = new Database(mock);
    // ITEST_ONLY=stripe runs just the Stripe suite (quick check of the card channel).
    if (site === 'ownline' && process.env.ITEST_ONLY === 'stripe') {
      await runOwnlineStripeTests(db, mock);
    } else if (process.env.ITEST_SUITE === 'copilot') {
      await runOwnlineMessagingTests(db, mock);
      await runDuplexCopilotTests(db, mock);
    } else if (process.env.ITEST_SUITE === 'w2') {
      await runDuplexW2InfraTests(db, mock);
    } else if (process.env.ITEST_SUITE === 'w3') {
      await runDuplexW3ConsoleTests(db, mock);
    } else {
      await runOwnlineIntegrationTests(db, mock, testConfig);
      await runOwnlineStockTests(db, mock);
      await runOwnlineShopTests(db, mock);
      await runOwnlineAdminTests(db, mock);
      await runOwnlineCommerceTests(db, mock);
      await runOwnlineMessagingTests(db, mock);
      await runDuplexCopilotTests(db, mock);
      await runDuplexPcW0Tests(db, mock);
      await runDuplexW2InfraTests(db, mock);
      await runDuplexW3ConsoleTests(db, mock);
      await runOwnlineRuntimeTests(db, mock);
      await runOwnlineE2eTests(db, mock);
      await runOwnlineSelfserveTests(db, mock);
      await runOwnlineSelfserveEmailIsolationTests(db, mock);
      await runOwnlinePaymentTests(db, mock);
      await runOwnlineForwardTests(db, mock);
      await runOwnlineHoldPlanTests(db, mock);
      await runOwnlineReferralTests(db, mock);
      await runOwnlineTermTests(db, mock);
      await runOwnlineAnalyticsTests(db, mock);
      if (site === 'ownline') {
        await runOwnlineOtpTests(db, mock);
        await runOwnlineOtpCheckoutTests(db, mock);
        await runOwnlineHeroSmsTests(db, mock);
        await runOwnlineStripeTests(db, mock);
        await runOwnlinePcW0Tests(db, mock);
        await runOwnlineW1aReportTests(db, mock);
        await runOwnlineW1bAdminPricingTests(db, mock);
      }
    }
  } finally {
    try {
      await db?.onModuleDestroy();
    } finally {
      try {
        if (created) {
          await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
          console.log(`Dropped integration database ${database}`);
        }
      } finally {
        await admin.end();
      }
    }
  }
}

try {
  await main();
} catch (error) {
  console.error('Integration harness failed:', error instanceof Error ? error.message : 'Unknown error');
  process.exitCode = 1;
}
