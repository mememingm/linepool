import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { hash } from 'bcryptjs';
import pg from 'pg';
import { z } from 'zod';
import { migrateDatabase } from '../db/migrate.js';
import { seedOwnline } from '../db/ownline-seed.js';

const local = fileURLToPath(new URL('../../../.local/', import.meta.url));
const privatePath = `${local}ownline-credentials.json`;
const database = 'ownline_sandbox';
const secretsSchema = z.strictObject({ ownerPassword: z.string().min(16), appPassword: z.string().min(16), adminPassword: z.string().min(16), buyerPassword: z.string().min(16) });
type Secrets = z.infer<typeof secretsSchema>;

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('OwnLine local provisioning is disabled in production');
  const source = z.object({ adminUser: z.string().min(1), adminPassword: z.string().min(32) }).parse(
    JSON.parse(await readFile('D:/llinepool/services/core/.local/pg-credentials.json', 'utf8')));
  await mkdir(local, { recursive: true });
  let secrets: Secrets;
  try { secrets = secretsSchema.parse(JSON.parse(await readFile(privatePath, 'utf8'))); }
  catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    secrets = { ownerPassword: randomBytes(32).toString('base64url'), appPassword: randomBytes(32).toString('base64url'),
      adminPassword: randomBytes(18).toString('base64url'), buyerPassword: randomBytes(18).toString('base64url') };
    await writeFile(privatePath, `${JSON.stringify(secrets, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  }
  const config = { host: '127.0.0.1', port: 5433, connectionTimeoutMillis: 5000 };
  const admin = new pg.Client({ ...config, database: 'postgres', user: source.adminUser, password: source.adminPassword });
  try {
    await admin.connect();
    await admin.query('SELECT pg_advisory_lock(734102612)');
    for (const [role, password] of [['ownline_owner', secrets.ownerPassword], ['ownline_app', secrets.appPassword]]) {
      const { rows: [existing] } = await admin.query<{ rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean; rolreplication: boolean; rolbypassrls: boolean }>(
        'SELECT rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=$1', [role]);
      if (!existing) await admin.query(`CREATE ROLE ${pg.escapeIdentifier(role!)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${pg.escapeLiteral(password!)}`);
      else if (Object.values(existing).some(Boolean)) throw new Error('Existing OwnLine database role has unexpected elevated privileges');
    }
    const { rows: [existing] } = await admin.query<{ owner: string }>('SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=$1', [database]);
    if (!existing) await admin.query('CREATE DATABASE ownline_sandbox OWNER ownline_owner TEMPLATE template0');
    else if (existing.owner !== 'ownline_owner') throw new Error('Existing ownline_sandbox has an unexpected owner');
    await admin.query("ALTER DATABASE ownline_sandbox SET app.site_id='ownline'");
    await admin.query('REVOKE ALL ON DATABASE ownline_sandbox FROM PUBLIC');
    await admin.query('GRANT CONNECT ON DATABASE ownline_sandbox TO ownline_app');
  } finally { await admin.end(); }
  const owner = new pg.Client({ ...config, database, user: 'ownline_owner', password: secrets.ownerPassword });
  let seed;
  let applied: string[];
  try {
    await owner.connect();
    const { rows: [identity] } = await owner.query<{ site: string }>("SELECT current_setting('app.site_id',true) AS site");
    if (identity?.site !== 'ownline') throw new Error('Database site marker is not ownline');
    applied = await migrateDatabase(owner, new URL('../../../db/migrations/', import.meta.url));
    await owner.query('BEGIN');
    try {
      seed = await seedOwnline(owner, await hash(secrets.adminPassword, 12));
      // Preserve independently generated buyer credentials; never overwrite an existing buyer's password.
      const first = await owner.query('SELECT 1 FROM admin_audit WHERE action=$1', ['OWNLINE_SANDBOX_SEEDED']);
      if (!first.rowCount) {
        await owner.query('UPDATE users SET password_hash=$2 WHERE id=$1', [seed.buyerId, await hash(secrets.buyerPassword, 12)]);
        await owner.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason) VALUES($1,'OWNLINE_SANDBOX_SEEDED','ownline_sandbox','Explicit OwnLine local mock seed')`, [seed.adminId]);
      }
      await owner.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
      await owner.query('GRANT USAGE ON SCHEMA public TO ownline_app');
      await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ownline_app');
      await owner.query('GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO ownline_app');
      await owner.query('ALTER DEFAULT PRIVILEGES FOR ROLE ownline_owner IN SCHEMA public GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO ownline_app');
      await owner.query('ALTER DEFAULT PRIVILEGES FOR ROLE ownline_owner IN SCHEMA public GRANT USAGE,SELECT ON SEQUENCES TO ownline_app');
      await owner.query('COMMIT');
    } catch (error) { await owner.query('ROLLBACK'); throw error; }
  } finally { await owner.end(); }
  const url = new URL('postgresql://127.0.0.1:5433/ownline_sandbox');
  url.username = 'ownline_app'; url.password = secrets.appPassword;
  const values = {
    NODE_ENV: 'development', SITE_ID: 'ownline', PRODUCT: 'NUMBER_LEASE', ENABLED_MODULES: 'NUMBER_LEASE', LOCAL_SANDBOX: 'true',
    DATABASE_URL: url.href, API_HOST: '127.0.0.1', API_PORT: '3030', WEB_ORIGIN: 'http://127.0.0.1:5198',
    SELF_SERVICE_ORIGINS: 'http://127.0.0.1:5198', PC_MODE: 'mock', PC_APPLICATION_ID: 'mock-ownline', PC_ISSUER: 'mock-pinclode',
    PC_AUTH_CALLBACK_URL: 'http://127.0.0.1:5198/api/pc/auth/callback', PC_WORKER_SCOPE: 'agents', ADMIN_POINTS_GRANT_ENABLED: 'true',
    OWNLINE_DELIVERY_SINCE: '2026-11-12T00:00:00Z',
  };
  await writeFile(`${local}ownline-app.env`, `${Object.entries(values).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n')}\n`, { mode: 0o600 });
  url.username = 'ownline_owner'; url.password = secrets.ownerPassword;
  await writeFile(`${local}ownline-owner.env`, `SITE_ID=ownline\nDATABASE_URL=${JSON.stringify(url.href)}\n`, { mode: 0o600 });
  const app = new pg.Client({ ...config, database, user: 'ownline_app', password: secrets.appPassword });
  try {
    await app.connect();
    const { rows: [facts] } = await app.query(`SELECT current_database() AS database,current_user AS role,current_setting('app.site_id') AS site,
      (SELECT count(*)::int FROM schema_migrations) AS migrations,(SELECT count(*)::int FROM phone_numbers n JOIN upstream_accounts a ON a.id=n.upstream_account_id WHERE a.storefront_id='ownline') AS numbers`);
    console.log(JSON.stringify({ ...facts, appliedMigrations: applied!, credentials: 'services/core/.local/ownline-credentials.json', configuration: 'services/core/.local/ownline-app.env' }));
  } finally { await app.end(); }
}

try { await main(); }
catch (error) {
  // PostgreSQL errors may include SQL/password literals: print only the diagnostic code and sanitized context.
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'PROVISIONING_FAILED';
  console.error('OwnLine local provisioning failed', { type: error instanceof Error ? error.name : 'unknown', code,
    context: error instanceof Error && error.name === 'Error' ? error.message.replace(/postgres(?:ql)?:\/\/\S+/g, '[connection]') : 'Database operation rejected' });
  process.exitCode = 1;
}
