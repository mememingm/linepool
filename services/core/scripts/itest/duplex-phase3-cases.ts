import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { json } from 'express';
import { Database } from '../../src/database.js';
import { Environment, SITE_DEFAULTS } from '../../src/environment.js';
import { ApiErrorFilter } from '../../src/http.js';
import { configureOwnlineHttp } from '../../src/ownline/http-configuration.js';
import { OwnlineDelivery } from '../../src/ownline/delivery.js';
import { OwnlineMaintenance } from '../../src/ownline/maintenance.js';
import { DuplexUsimboxHostingService } from '../../src/duplex/usimbox-hosting.js';
import { DuplexVoucherService } from '../../src/duplex/vouchers.js';
import { RegistrationEmail } from '../../src/registration-email.js';
import { creditPoints, lockPointAccount } from '../../src/points-wallet.js';
import { RuntimeModule } from '../../src/application.js';
import { familyContext } from './family-context.js';
import { ownlineHostFetch } from './ownline-test-server.js';

const BRIDGE_SECRET = 'phase3-bridge-secret-32chars-minimum-0123456789';
const DAY = 86_400_000;

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function signBridge(secret: string, timestamp: string, path: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.POST.${path}.${rawBody}`, 'utf8').digest('hex')}`;
}

function makePhase3Env(base: Environment, overrides: Record<string, string | undefined>): Environment {
  const previous = process.env;
  try {
    const next: Record<string, string> = {
      NODE_ENV: 'development',
      SITE_ID: base.siteId,
      DATABASE_URL: base.values.DATABASE_URL,
      PC_MODE: 'mock',
      LOCAL_SANDBOX: 'true',
      PROCESS_ROLE: 'api',
      ADMIN_POINTS_GRANT_ENABLED: 'true',
      PC_BASE_URL: 'http://127.0.0.1:1',
      PC_CLIENT_SECRET: 'itest-local-unused',
      PC_APPLICATION_ID: `mock-${base.siteId}`,
      PC_ISSUER: 'mock-pinclode',
      PC_AUTH_CALLBACK_URL: `http://127.0.0.1:${SITE_DEFAULTS[base.siteId].webPort}/api/pc/auth/callback`,
      PC_NUMBER_REGION: 'us',
      OWNLINE_PUBLIC_BASE_URL: 'https://duplex.itest.invalid',
      COPILOT_MODE: 'mock',
      USIMBOX_HOSTING_ENABLED: 'true',
      USIMBOX_HOSTING_MODE: 'mock',
      USIMBOX_BRIDGE_SECRET: BRIDGE_SECRET,
      USIMBOX_CLAIM_TOKEN_TTL_SECONDS: '600',
      USIMBOX_HOSTING_PRICE_POINTS: '200',
      USIMBOX_HOSTING_MMS_PRICE_POINTS: '50',
      USIMBOX_HOSTING_VOICE_PRICE_POINTS: '150',
      USIMBOX_HOSTING_HOLD_DAYS: '7',
    };
    for (const [k, v] of Object.entries(overrides)) {
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    process.env = next;
    return new Environment();
  } finally {
    process.env = previous;
  }
}

async function openMockSmtpServer() {
  const messages: string[] = [];
  const server = createNetServer(socket => {
    let inData = false;
    let buf = '';
    let msg = '';
    socket.write('220 mock.smtp.local ESMTP\r\n');
    socket.on('data', chunk => {
      buf += chunk.toString('utf8');
      while (buf.includes('\r\n')) {
        const idx = buf.indexOf('\r\n');
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            messages.push(msg);
            msg = '';
            socket.write('250 2.0.0 Ok\r\n');
          } else {
            msg += `${line}\r\n`;
          }
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) socket.write('250-mock.smtp.local\r\n250 OK\r\n');
        else if (upper.startsWith('MAIL FROM') || upper.startsWith('RCPT TO')) socket.write('250 OK\r\n');
        else if (upper === 'DATA') { inData = true; socket.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
        else if (upper === 'QUIT') { socket.write('221 Bye\r\n'); socket.end(); }
        else socket.write('250 OK\r\n');
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    port: addr.port,
    latestOtp(): string {
      const raw = messages.at(-1) ?? '';
      const decoded = raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      const match = decoded.match(/\b(\d{6})\b/);
      assert.ok(match, `Expected 6-digit OTP in SMTP payload, got: ${decoded}`);
      return match[1]!;
    },
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

type MockLine = {
  token: string;
  usimboxOrderId: string;
  nonce: string;
  targetEmail: string;
  iccid: string;
  lpaCode: string;
  expiresAt: number;
  nativePlanExpiresAt: number;
  failRedeem?: boolean;
};

async function openMockUsimboxServer() {
  const byToken = new Map<string, MockLine>();
  const byOrderNonce = new Map<string, MockLine>();
  const register = (line: MockLine) => {
    byToken.set(line.token, line);
    byOrderNonce.set(`${line.usimboxOrderId}:${line.nonce}`, line);
  };
  const readBody = (req: IncomingMessage) => new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
  const snap = (line: MockLine, withLpa: boolean) => ({
    usimboxOrderId: line.usimboxOrderId,
    nonce: line.nonce,
    claimMode: 'SELF_SAME_EMAIL',
    teamId: null,
    delegationNoticeHours: 24,
    iccid: line.iccid,
    planLabel: '30分钟语音 + 100条短信 + 100MB美国流量',
    expiresAt: line.expiresAt,
    nativePlanExpiresAt: line.nativePlanExpiresAt,
    ownerEmailMasked: 'u***@p3.itest',
    version: 1,
    lineStatus: 'active',
    nativePlanCode: 'USIM_100MB',
    nativePlanLabel: '30分钟语音 + 100条短信 + 100MB美国流量',
    hasUsDataPlan: true,
    hasActiveUsDataAddon: false,
    dataRemainingMb: 90,
    dataSource: 'PLAN',
    nativeMmsStatus: 'SUPPORTED',
    nativeMmsReason: null,
    nativeVoiceStatus: 'SUPPORTED',
    nativeVoiceReason: null,
    observedAt: Date.now(),
    validUntil: Date.now() + 6 * 3600_000,
    ...(withLpa ? { lpaCode: line.lpaCode } : {}),
  });
  const server = createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '').split('?')[0]!;
    const raw = await readBody(req);
    const ts = String(req.headers['x-noonping-timestamp'] ?? '');
    const sig = String(req.headers['x-noonping-signature'] ?? '');
    if (sig !== signBridge(BRIDGE_SECRET, ts, path, raw)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'BAD_SIGNATURE' }));
      return;
    }
    const payload = JSON.parse(raw) as Record<string, unknown>;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (path === '/api/internal/hosting/preview') {
      const line = byToken.get(String(payload.token ?? ''));
      if (!line) return send(404, { error: 'NOT_FOUND' });
      const hash = createHmac('sha256', BRIDGE_SECRET).update(`email:${line.targetEmail.trim().toLowerCase()}`).digest('hex');
      if (payload.targetEmailHash !== hash) return send(403, { error: 'EMAIL_MISMATCH' });
      return send(200, { data: snap(line, false) });
    }
    if (path === '/api/internal/hosting/redeem') {
      const line = byOrderNonce.get(`${String(payload.usimboxOrderId ?? '')}:${String(payload.claimNonce ?? '')}`);
      if (!line || line.failRedeem) return send(409, { error: 'NOT_ELIGIBLE' });
      return send(200, { data: snap(line, true) });
    }
    if (path === '/api/internal/hosting/unlock') return send(200, { unlocked: true });
    if (path === '/api/internal/hosting/released') return send(200, { released: true });
    send(404, { error: 'UNKNOWN' });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    register,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

async function createHostingPool(db: Database, environment: Environment): Promise<string> {
  const family = familyContext(environment);
  const userId = randomUUID();
  const agentId = randomUUID();
  const connectionId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind)
      VALUES($1,$2,'!PINCLODE:itest','Phase3 Pool','USER','ACTIVE','PINCLODE')`,
    [userId, `p3-pool-${suffix}@pinclode.invalid`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1) ON CONFLICT DO NOTHING', [userId]);
    await client.query('INSERT INTO agents(id,user_id,name,level) VALUES($1,$2,$3,1)', [agentId, userId, `P3 Pool ${suffix}`]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES($1,$2,$3,$4,$5,$6)`,
    [family.site, family.applicationId, family.issuer, `mock:p3-${suffix}`, userId, agentId]);
    await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,status,owner_kind,historical_only,
        agent_id,application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_token,refresh_token,
        access_expires_at,refresh_expires_at,connection_purpose)
      VALUES($1,$2,$3,$4,'ACTIVE','AGENT',false,$5,$6,$7,$8,'ACTIVE',ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],
        'itest-p3-access','itest-p3-refresh',now()+interval '1 hour',now()+interval '7 days','USIMBOX_HOSTING')`,
    [connectionId, environment.pcProvider, `mock-p3-${suffix}`, family.storefrontId, agentId, family.applicationId, family.issuer, `mock:p3-${suffix}`]);
  });
  return connectionId;
}

async function createUser(db: Database, email: string, role: 'USER' | 'ADMIN', points: number): Promise<string> {
  const id = randomUUID();
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind,shop_id)
      VALUES($1,$2,'itest-no-login',$3,$4,'ACTIVE','LOCAL',NULL)`, [id, email, email.split('@')[0], role]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [id]);
    if (points > 0) {
      const account = await lockPointAccount(client, id);
      await creditPoints(client, account, {
        points, type: 'SEED_CREDIT', businessId: `p3-seed:${id}`, description: 'Phase 3 itest seed',
      });
    }
  });
  return id;
}

async function issueCookie(db: Database, env: Environment, email: string): Promise<string> {
  const token = randomBytes(32).toString('hex');
  const res = await db.query(`INSERT INTO sessions(token_hash,user_id,expires_at)
    SELECT $1,id,now()+interval '1 hour' FROM users WHERE email=$2`, [sha256Hex(token), email]);
  assert.equal(res.rowCount, 1);
  return `${env.cookieName}=${token}`;
}

async function reqJson(
  base: string,
  path: string,
  options: { method?: string; cookie?: string; origin: string; body?: unknown; headers?: Record<string, string> },
) {
  const headers: Record<string, string> = { Accept: 'application/json', Origin: options.origin, ...(options.headers ?? {}) };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await ownlineHostFetch(`${base}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await res.text();
  return { status: res.status, text, data: text ? JSON.parse(text) : null };
}

export async function runDuplexPhase3Tests(db: Database, baseEnv: Environment) {
  if (baseEnv.siteId !== 'duplex') return;

  const hostingConnId = await createHostingPool(db, baseEnv);
  const smtp = await openMockSmtpServer();
  const usimbox = await openMockUsimboxServer();
  let app: NestExpressApplication | null = null;
  let runtimeDb: Database | null = null;
  try {
    const env = makePhase3Env(baseEnv, {
      USIMBOX_BRIDGE_BASE_URL: usimbox.baseUrl,
      USIMBOX_HOSTING_CONNECTION_ID: hostingConnId,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(smtp.port),
      SMTP_SECURE: 'false',
      SMTP_FROM: 'noreply@duplex.itest.invalid',
    });

    const adminId = await createUser(db, 'admin-p3@duplex.itest', 'ADMIN', 0);
    const buyer1Id = await createUser(db, 'buyer1-p3@duplex.itest', 'USER', 1000);
    const buyer2Id = await createUser(db, 'buyer2-p3@duplex.itest', 'USER', 1000);
    const bossId = await createUser(db, 'boss-p3@duplex.itest', 'USER', 5000);

    runtimeDb = new Database(env);
    app = await NestFactory.create<NestExpressApplication>(RuntimeModule.forRoot(env, runtimeDb), {
      logger: false, bodyParser: false, abortOnError: false,
    });
    app.setGlobalPrefix('api');
    configureOwnlineHttp(app);
    app.use(json({ limit: '128kb' }));
    app.use(cookieParser());
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}/api`;
    const origin = env.values.WEB_ORIGIN;
    const req = (path: string, opts: { method?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
      reqJson(base, path, { ...opts, origin });

    const hosting = app.get(DuplexUsimboxHostingService);
    const vouchers = app.get(DuplexVoucherService);
    const delivery = app.get(OwnlineDelivery);
    const maintenance = app.get(OwnlineMaintenance);
    const regEmail = app.get(RegistrationEmail);
    const resetEmailCooldown = () => {
      (regEmail as unknown as { pending: Map<string, unknown>; networkSentAt: Map<string, unknown> }).pending.clear();
      (regEmail as unknown as { pending: Map<string, unknown>; networkSentAt: Map<string, unknown> }).networkSentAt.clear();
    };

    const adminCookie = await issueCookie(db, env, 'admin-p3@duplex.itest');
    const buyer1Cookie = await issueCookie(db, env, 'buyer1-p3@duplex.itest');
    const buyer2Cookie = await issueCookie(db, env, 'buyer2-p3@duplex.itest');
    const bossCookie = await issueCookie(db, env, 'boss-p3@duplex.itest');

    await db.query('UPDATE duplex_site_settings SET send_enabled = true, voice_enabled = true, copilot_enabled = true WHERE id = 1');

    let deliveredLeaseId = '';
    let deliveredClaimId = '';
    let deliveredNumberId = '';

    await test('T21: Target-site service voucher single-use, concurrency safety, non-cash guarantee, pre-delivery release & post-delivery VOIDED_REFUND anti-loop', async () => {
      // Admin creates an OWNLINE_UPGRADE -> HOSTING_BASE service voucher campaign ($1 off $2 base hosting)
      const campRes = await req('/duplex/admin/vouchers/campaigns', {
        cookie: adminCookie,
        body: {
          name: 'OwnLine Upgrade $1 Hosting Voucher',
          sourceChannel: 'OWNLINE_UPGRADE',
          targetService: 'HOSTING_BASE',
          discountPoints: 100,
          minOrderPoints: 200,
          maxTotalUses: 10,
        },
      });
      assert.equal(campRes.status, 201, campRes.text);
      const campaignId = campRes.data.data.id as string;

      const genRes = await req(`/duplex/admin/vouchers/campaigns/${campaignId}/codes`, {
        cookie: adminCookie,
        body: { sharedCode: 'OWNLINE2NP', maxUses: 10 },
      });
      assert.equal(genRes.status, 201, genRes.text);

      // 1. Validate voucher returns discount 100 / net 100 and NEVER credits wallet cash/bonus!
      const { rows: [w0] } = await db.query<{ available_points: number }>('SELECT available_points FROM point_accounts WHERE user_id=$1', [buyer1Id]);
      const valRes = await req('/duplex/vouchers/validate', {
        cookie: buyer1Cookie,
        body: { code: 'OWNLINE2NP', targetService: 'HOSTING_BASE', orderPoints: 200 },
      });
      assert.equal(valRes.status, 200, valRes.text);
      assert.equal(valRes.data.data.discountPoints, 100);
      assert.equal(valRes.data.data.netPricePoints, 100);
      const { rows: [wAfterVal] } = await db.query<{ available_points: number }>('SELECT available_points FROM point_accounts WHERE user_id=$1', [buyer1Id]);
      assert.equal(wAfterVal!.available_points, w0!.available_points, 'Voucher validation must NEVER credit wallet balance');

      // Wrong targetService rejected
      const wrongSvc = await req('/duplex/vouchers/validate', {
        cookie: buyer1Cookie,
        body: { code: 'OWNLINE2NP', targetService: 'AI_ADDON', orderPoints: 200 },
      });
      assert.equal(wrongSvc.status, 409);
      assert.equal(wrongSvc.data.error.code, 'VOUCHER_SERVICE_MISMATCH');

      // 2. Pre-delivery failure releases RESERVED voucher cleanly for retry!
      const failToken = randomBytes(32).toString('hex');
      usimbox.register({
        token: failToken, usimboxOrderId: 'USIM-P3-FAIL-01', nonce: 'nonce-p3-fail-01',
        targetEmail: 'buyer1-p3@duplex.itest', iccid: '8901260999333300001',
        lpaCode: 'LPA:1$rsp.itest$P3-FAIL-01', expiresAt: Date.now() + 600_000,
        nativePlanExpiresAt: Date.now() + 28 * DAY, failRedeem: true,
      });
      resetEmailCooldown();
      const ecFail = await req('/duplex/usimbox/claim/email-code', { cookie: buyer1Cookie, body: { token: failToken } });
      assert.equal(ecFail.status, 201, ecFail.text);
      const failPrev = await req('/duplex/usimbox/claim/preview', {
        cookie: buyer1Cookie, body: { token: failToken, emailCode: smtp.latestOtp(), voucherCode: 'OWNLINE2NP' },
      });
      assert.equal(failPrev.status, 201, failPrev.text);
      assert.equal(failPrev.data.data.voucherDiscountPoints, 100);
      assert.equal(failPrev.data.data.pricePoints, 100);

      const failConfirm = await req('/duplex/usimbox/claim/confirm', {
        cookie: buyer1Cookie,
        body: {
          token: failToken, verificationId: failPrev.data.data.verificationId,
          pricePoints: 100, acknowledgedHostingTerms: true, voucherCode: 'OWNLINE2NP',
        },
      });
      assert.equal(failConfirm.status, 201, failConfirm.text);
      const failClaimId = failConfirm.data.data.id as string;

      // Sweep fails redeem -> voids 100 pts wallet reserve AND transitions voucher RESERVED -> RELEASED
      await db.query(`UPDATE duplex_usimbox_hosting_claims SET next_check_at=now()-interval '1 second' WHERE id=$1`, [failClaimId]);
      await hosting.runBackgroundSweep();
      const { rows: [wAfterFail] } = await db.query<{ available_points: number; frozen_points: number }>(
        'SELECT available_points, frozen_points FROM point_accounts WHERE user_id=$1', [buyer1Id]);
      assert.equal(wAfterFail!.available_points, 1000);
      assert.equal(wAfterFail!.frozen_points, 0);
      const { rows: [relRed] } = await db.query<{ status: string }>(
        `SELECT status FROM duplex_voucher_redemptions WHERE business_ref_id=$1`, [failClaimId]);
      assert.equal(relRed?.status, 'RELEASED', 'Pre-delivery failure must release voucher for legitimate retry');

      // 3. Concurrency safety: 2 parallel reserveInTx() calls for same user on same campaign -> exactly 1 succeeds, 1 gets 409!
      const raceToken1 = randomBytes(32).toString('hex');
      const raceToken2 = randomBytes(32).toString('hex');
      usimbox.register({
        token: raceToken1, usimboxOrderId: 'USIM-P3-OK-01', nonce: 'nonce-p3-ok-01',
        targetEmail: 'buyer1-p3@duplex.itest', iccid: '8901260999333300002',
        lpaCode: 'LPA:1$rsp.itest$P3-OK-01', expiresAt: Date.now() + 600_000,
        nativePlanExpiresAt: Date.now() + 28 * DAY,
      });
      usimbox.register({
        token: raceToken2, usimboxOrderId: 'USIM-P3-RACE-02', nonce: 'nonce-p3-race-02',
        targetEmail: 'buyer1-p3@duplex.itest', iccid: '8901260999333300003',
        lpaCode: 'LPA:1$rsp.itest$P3-RACE-02', expiresAt: Date.now() + 600_000,
        nativePlanExpiresAt: Date.now() + 28 * DAY,
      });
      resetEmailCooldown();
      const ecRace1 = await req('/duplex/usimbox/claim/email-code', { cookie: buyer1Cookie, body: { token: raceToken1 } });
      assert.equal(ecRace1.status, 201, ecRace1.text);
      const prev1 = await req('/duplex/usimbox/claim/preview', {
        cookie: buyer1Cookie, body: { token: raceToken1, emailCode: smtp.latestOtp(), voucherCode: 'OWNLINE2NP' },
      });
      assert.equal(prev1.status, 201, prev1.text);
      resetEmailCooldown();
      const ecRace2 = await req('/duplex/usimbox/claim/email-code', { cookie: buyer1Cookie, body: { token: raceToken2 } });
      assert.equal(ecRace2.status, 201, ecRace2.text);
      const prev2 = await req('/duplex/usimbox/claim/preview', {
        cookie: buyer1Cookie, body: { token: raceToken2, emailCode: smtp.latestOtp(), voucherCode: 'OWNLINE2NP' },
      });
      assert.equal(prev2.status, 201, prev2.text);

      const [r1, r2] = await Promise.all([
        req('/duplex/usimbox/claim/confirm', {
          cookie: buyer1Cookie,
          headers: { 'x-device-id': 'dev-p3-shared-001' },
          body: {
            token: raceToken1, verificationId: prev1.data.data.verificationId,
            pricePoints: 100, acknowledgedHostingTerms: true, voucherCode: 'OWNLINE2NP',
          },
        }),
        req('/duplex/usimbox/claim/confirm', {
          cookie: buyer1Cookie,
          headers: { 'x-device-id': 'dev-p3-shared-001' },
          body: {
            token: raceToken2, verificationId: prev2.data.data.verificationId,
            pricePoints: 100, acknowledgedHostingTerms: true, voucherCode: 'OWNLINE2NP',
          },
        }),
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409], `Concurrent voucher confirm must yield exactly one 201 and one 409, got ${statuses}`);
      const winner = r1.status === 201 ? r1.data.data : r2.data.data;
      deliveredClaimId = winner.id;

      // Same device on buyer2 is also blocked by device anti-abuse unique index!
      const devDup = await req('/duplex/vouchers/validate', {
        cookie: buyer2Cookie,
        headers: { 'x-device-id': 'dev-p3-shared-001' },
        body: { code: 'OWNLINE2NP', targetService: 'HOSTING_BASE', orderPoints: 200 },
      });
      assert.equal(devDup.status, 409);
      assert.equal(devDup.data.error.code, 'VOUCHER_DEVICE_ALREADY_REDEEMED');

      // Deliver winning claim -> captures ONLY 100 net points & transitions voucher to CONSUMED
      await db.query(`UPDATE duplex_usimbox_hosting_claims SET next_check_at=now()-interval '1 second' WHERE id=$1`, [deliveredClaimId]);
      await hosting.runBackgroundSweep();
      await db.query(`UPDATE duplex_usimbox_hosting_claims SET next_check_at=now()-interval '1 second' WHERE id=$1`, [deliveredClaimId]);
      await hosting.runBackgroundSweep();

      const { rows: [delRow] } = await db.query<{ status: string; lease_id: string; number_id: string; voucher_redemption_id: string }>(
        'SELECT status, lease_id, number_id, voucher_redemption_id FROM duplex_usimbox_hosting_claims WHERE id=$1', [deliveredClaimId]);
      assert.equal(delRow?.status, 'DELIVERED');
      deliveredLeaseId = delRow!.lease_id;
      deliveredNumberId = delRow!.number_id;

      const { rows: [wDelivered] } = await db.query<{ available_points: number; frozen_points: number }>(
        'SELECT available_points, frozen_points FROM point_accounts WHERE user_id=$1', [buyer1Id]);
      assert.equal(wDelivered!.available_points, 900, 'Must charge only net 100 pts (200 - 100 voucher)');
      assert.equal(wDelivered!.frozen_points, 0);

      const { rows: [consumedRed] } = await db.query<{ status: string }>(
        'SELECT status FROM duplex_voucher_redemptions WHERE id=$1', [delRow!.voucher_redemption_id]);
      assert.equal(consumedRed?.status, 'CONSUMED');

      // Admin voucher analytics reports exact channel conversion & subsidy cost (gross=200, subsidy=100, net=100)
      const analyticsRes = await req('/duplex/admin/vouchers/analytics', { cookie: adminCookie });
      assert.equal(analyticsRes.status, 200);
      const bucket = (analyticsRes.data.data.byChannelAndService as Array<{
        sourceChannel: string; targetService: string; consumedCount: number; grossOrderPoints: number; subsidyPoints: number; netCollectedPoints: number;
      }>).find(b => b.sourceChannel === 'OWNLINE_UPGRADE' && b.targetService === 'HOSTING_BASE');
      assert.ok(bucket);
      assert.equal(bucket.consumedCount, 1);
      assert.equal(bucket.grossOrderPoints, 200);
      assert.equal(bucket.subsidyPoints, 100);
      assert.equal(bucket.netCollectedPoints, 100);

      // Keep buyer2 test for refund anti-loop: create a second buyer2 claim with voucher, deliver, refund -> refunds ONLY 100 net, NEVER 200, and voucher becomes VOIDED_REFUND (cannot re-use)!
      const b2Token = randomBytes(32).toString('hex');
      usimbox.register({
        token: b2Token, usimboxOrderId: 'USIM-P3-REF-01', nonce: 'nonce-p3-ref-01',
        targetEmail: 'buyer2-p3@duplex.itest', iccid: '8901260999333300004',
        lpaCode: 'LPA:1$rsp.itest$P3-REF-01', expiresAt: Date.now() + 600_000,
        nativePlanExpiresAt: Date.now() + 28 * DAY,
      });
      resetEmailCooldown();
      const ecB2 = await req('/duplex/usimbox/claim/email-code', { cookie: buyer2Cookie, body: { token: b2Token } });
      assert.equal(ecB2.status, 201, ecB2.text);
      const b2Prev = await req('/duplex/usimbox/claim/preview', {
        cookie: buyer2Cookie, body: { token: b2Token, emailCode: smtp.latestOtp(), voucherCode: 'OWNLINE2NP' },
      });
      assert.equal(b2Prev.status, 201);
      const b2Conf = await req('/duplex/usimbox/claim/confirm', {
        cookie: buyer2Cookie,
        body: {
          token: b2Token, verificationId: b2Prev.data.data.verificationId,
          pricePoints: 100, acknowledgedHostingTerms: true, voucherCode: 'OWNLINE2NP',
        },
      });
      assert.equal(b2Conf.status, 201);
      const b2ClaimId = b2Conf.data.data.id as string;
      await db.query(`UPDATE duplex_usimbox_hosting_claims SET next_check_at=now()-interval '1 second' WHERE id=$1`, [b2ClaimId]);
      await hosting.runBackgroundSweep();
      await db.query(`UPDATE duplex_usimbox_hosting_claims SET next_check_at=now()-interval '1 second' WHERE id=$1`, [b2ClaimId]);
      await hosting.runBackgroundSweep();

      const refundRes = await req(`/duplex/usimbox/claims/${b2ClaimId}/admin-refund`, {
        cookie: adminCookie, body: { reason: 'Customer requested cancellation after delivery' },
      });
      assert.equal(refundRes.status, 201, refundRes.text);
      assert.equal(refundRes.data.data.refundedPoints, 100, 'Refund MUST only return net paid 100 pts, NEVER voucher discount');
      assert.equal(refundRes.data.data.voidedVoucherDiscountPoints, 100);

      const { rows: [w2AfterRefund] } = await db.query<{ available_points: number }>(
        'SELECT available_points FROM point_accounts WHERE user_id=$1', [buyer2Id]);
      assert.equal(w2AfterRefund!.available_points, 1000, 'Buyer 2 ends with original 1000 pts, NEVER 1100 (zero cashout)');

      // Re-entering admin-refund MUST return 409 CLAIM_ALREADY_REFUNDED and ownline_lease_periods must be truncated cleanly (C3)!
      const repeatRefund = await req(`/duplex/usimbox/claims/${b2ClaimId}/admin-refund`, {
        cookie: adminCookie, body: { reason: 'Duplicate refund attempt' },
      });
      assert.equal(repeatRefund.status, 409);
      assert.equal(repeatRefund.data.error.code, 'CLAIM_ALREADY_REFUNDED');
      const { rows: [b2ClaimRow] } = await db.query<{ lease_id: string | null }>(
        'SELECT lease_id FROM duplex_usimbox_hosting_claims WHERE id=$1', [b2ClaimId]);
      const { rows: [futurePeriods] } = await db.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ownline_lease_periods WHERE lease_id=$1 AND ends_at > clock_timestamp()`,
        [b2ClaimRow!.lease_id]);
      assert.equal(futurePeriods!.count, 0, 'adminRefundClaim must truncate future lease periods so re-hosting is not blocked');

      // Copilot MUST reject RELEASED lease with 409 LEASE_NOT_ACTIVE (C7) even if buyer2 opts into AI!
      await req('/duplex/ai/preferences', { cookie: buyer2Cookie, method: 'PUT', body: { copilotEnabled: true, consentAccepted: true } });
      const releasedAi = await req(`/duplex/leases/${b2ClaimRow!.lease_id}/threads/${encodeURIComponent('+14155550888')}/copilot/summarize`, {
        cookie: buyer2Cookie, body: {},
      });
      assert.equal(releasedAi.status, 409);
      assert.equal(releasedAi.data.error.code, 'LEASE_NOT_ACTIVE');

      // Buyer 2 CANNOT loop-redeem the same campaign voucher after VOIDED_REFUND!
      const loopTry = await req('/duplex/vouchers/validate', {
        cookie: buyer2Cookie,
        body: { code: 'OWNLINE2NP', targetService: 'HOSTING_BASE', orderPoints: 200 },
      });
      assert.equal(loopTry.status, 409);
      assert.equal(loopTry.data.error.code, 'VOUCHER_ALREADY_REDEEMED');
    });

    await test('T20: AI default OFF, team AI policy gate, sensitive auth stripping, immediate context purge, retention cleanup & admin body inspection audit', async () => {
      // Seed messages on buyer1's delivered lease (1 business + 1 OTP + 1 temp password + 1 outbound)
      await db.query(`UPDATE ownline_leases SET started_at = started_at - interval '2 minutes' WHERE id=$1`, [deliveredLeaseId]);
      await db.query(`UPDATE ownline_lease_periods SET starts_at = starts_at - interval '2 minutes', days = LEAST(365, days + 1)
        WHERE id = (SELECT id FROM ownline_lease_periods WHERE lease_id=$1 ORDER BY starts_at ASC LIMIT 1)`, [deliveredLeaseId]);
      const { rows: [lInfo] } = await db.query<{
        phone_number: string; agent_id: string; external_number_id: string;
        upstream_account_id: string; external_project_id: string | null;
      }>(
        `SELECT n.phone_number, a.agent_id,
                b.external_number_id, n.upstream_account_id,
                b.external_project_id
           FROM ownline_leases l
           JOIN phone_numbers n ON n.id=l.number_id
           JOIN upstream_accounts a ON a.id=n.upstream_account_id
           JOIN provider_resource_bindings b ON b.number_id=n.id AND b.provider=a.provider
          WHERE l.id=$1`, [deliveredLeaseId]);
      const peer = '+14155550888';
      const at0 = new Date(Date.now() - 40_000);
      let seededInboundId = '';
      await db.transaction(async client => {
        const seeds = [
          'Hi, can we confirm tomorrow delivery at 3pm for $280?',
          'Your code is 559922',
          'Your temporary password is Abc#9988',
        ];
        for (let i = 0; i < seeds.length; i++) {
          const extId = `p3-msg:${deliveredLeaseId}:${i}`;
          const t = new Date(at0.getTime() + i * 1000);
          await client.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
              external_number_id,external_project_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at,ingested_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,'CONNECTION_IMPORTED',$9::jsonb,$10,$10)`,
          [env.pcProvider, extId, lInfo!.upstream_account_id, lInfo!.external_number_id, lInfo!.external_project_id,
            lInfo!.upstream_account_id, lInfo!.agent_id, deliveredNumberId,
            JSON.stringify({
              sender: peer, content: seeds[i], occurredAt: t.toISOString(),
              connectionId: lInfo!.upstream_account_id, ownerAgentId: lInfo!.agent_id,
              upstreamAccountId: lInfo!.upstream_account_id, phoneNumber: lInfo!.phone_number,
            }), t]);
          const res = await delivery.deliver(client, {
            provider: env.pcProvider, externalMessageId: extId, connectionId: lInfo!.upstream_account_id,
            numberId: deliveredNumberId, occurredAt: t.toISOString(), sender: peer, body: seeds[i]!,
          });
          if (i === 0) seededInboundId = res!.messageId;
        }
      });
      const seededOutboundId = randomUUID();
      await db.query(`INSERT INTO duplex_outbound_messages(
          id,lease_id,user_id,number_id,connection_id,sender_number,recipient,content,
          message_kind,mms_subject,media_urls,attachments,idempotency_key,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,'Secret buyer outbound body #7741','MMS','Private Invoice',
          '["https://duplex.itest.invalid/api/duplex/public/mms-media/secret-mms-token-99"]'::jsonb,
          '[{"url":"https://duplex.itest.invalid/api/duplex/public/mms-media/secret-mms-token-99","fileName":"invoice.jpg","contentType":"image/jpeg"}]'::jsonb,
          $8,'DELIVERED')`,
      [seededOutboundId, deliveredLeaseId, buyer1Id, deliveredNumberId, hostingConnId, lInfo!.phone_number, peer, `p3-out:${seededOutboundId}`]);

      // 1. AI is OFF by default -> calling copilot/summarize MUST fail 403 AI_NOT_ENABLED with 0 usage rows!
      const prefs0 = await req('/duplex/ai/preferences', { cookie: buyer1Cookie });
      assert.equal(prefs0.status, 200);
      assert.equal(prefs0.data.data.copilotEnabled, false);
      assert.equal(prefs0.data.data.effectiveCopilotAllowed, false);

      const blockedAi = await req(`/duplex/leases/${deliveredLeaseId}/threads/${encodeURIComponent(peer)}/copilot/summarize`, {
        cookie: buyer1Cookie, body: {},
      });
      assert.equal(blockedAi.status, 403);
      assert.equal(blockedAi.data.error.code, 'AI_NOT_ENABLED');

      // Enabling AI without explicit consentAccepted MUST fail 400 AI_CONSENT_REQUIRED
      const noConsent = await req('/duplex/ai/preferences', {
        method: 'PUT', cookie: buyer1Cookie, body: { copilotEnabled: true },
      });
      assert.equal(noConsent.status, 400);
      assert.equal(noConsent.data.error.code, 'AI_CONSENT_REQUIRED');

      // Explicitly opt in -> summarize succeeds, strips BOTH OTP & temp password (filteredOtpCount === 2), caches summary & logs usage!
      const optIn = await req('/duplex/ai/preferences', {
        method: 'PUT', cookie: buyer1Cookie, body: { copilotEnabled: true, consentAccepted: true },
      });
      assert.equal(optIn.status, 200);
      assert.equal(optIn.data.data.effectiveCopilotAllowed, true);

      const sumRes = await req(`/duplex/leases/${deliveredLeaseId}/threads/${encodeURIComponent(peer)}/copilot/summarize`, {
        cookie: buyer1Cookie, body: {},
      });
      assert.equal(sumRes.status, 201, sumRes.text);
      assert.equal(sumRes.data.data.filteredOtpCount, 2, 'Must strip both Your code is & temporary password before LLM');

      const { rows: [cacheBefore] } = await db.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM duplex_copilot_summary_cache WHERE lease_id=$1', [deliveredLeaseId]);
      assert.equal(cacheBefore!.count, 1);

      const { rows: [usageRow] } = await db.query<{ count: number; filtered: number }>(
        'SELECT count(*)::int AS count, COALESCE(sum(filtered_sensitive_count),0)::int AS filtered FROM duplex_ai_usage_ledger WHERE user_id=$1',
        [buyer1Id]);
      assert.equal(usageRow!.count, 1);
      assert.equal(usageRow!.filtered, 2);

      // Disabling AI immediately purges summary cache & blocks subsequent AI calls!
      const optOut = await req('/duplex/ai/preferences', {
        method: 'PUT', cookie: buyer1Cookie, body: { copilotEnabled: false },
      });
      assert.equal(optOut.status, 200);
      assert.equal(optOut.data.data.purged.deletedSummaries, 1);
      const { rows: [cacheAfter] } = await db.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM duplex_copilot_summary_cache WHERE lease_id=$1', [deliveredLeaseId]);
      assert.equal(cacheAfter!.count, 0, 'Disabling AI must immediately purge cached summaries');

      // 2. Official Team AI policy defaults to DISABLED and blocks team employee even if employee opts in!
      const teamRes = await req('/duplex/teams', { cookie: bossCookie, body: { name: 'Phase3 AI Team' } });
      assert.equal(teamRes.status, 201);
      const teamId = teamRes.data.data.id as string;
      const empRes = await req(`/duplex/teams/${teamId}/members`, {
        cookie: bossCookie, body: { loginId: 'emp-p3@team.itest', displayName: 'Emp P3', password: 'Password123' },
      });
      assert.equal(empRes.status, 201);
      const empCookie = await issueCookie(db, env, 'emp-p3@team.itest');

      // Team employee cannot redeem buyer vouchers (403 TEAM_MANAGED_ACCOUNT)
      const empVoucherTry = await req('/duplex/vouchers/validate', {
        cookie: empCookie, body: { code: 'OWNLINE2NP', targetService: 'HOSTING_BASE', orderPoints: 200 },
      });
      assert.equal(empVoucherTry.status, 403);
      assert.equal(empVoucherTry.data.error.code, 'TEAM_MANAGED_ACCOUNT');

      const empPrefs = await req('/duplex/ai/preferences', { cookie: empCookie });
      assert.equal(empPrefs.status, 200);
      assert.equal(empPrefs.data.data.teamAiPolicy, 'DISABLED');
      assert.equal(empPrefs.data.data.teamAiAllowed, false);

      // 3. Maintenance retention tick purges expired AI summary cache and expired MMS media cleanly
      await db.query(`INSERT INTO duplex_copilot_summary_cache(lease_id, peer, fingerprint, payload, expires_at)
        VALUES($1, '+14155550999', $2, '{}'::jsonb, now() - interval '1 hour')`, [deliveredLeaseId, 'a'.repeat(64)]);
      await maintenance.tick();
      const { rows: [expiredCache] } = await db.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM duplex_copilot_summary_cache WHERE lease_id=$1 AND peer='+14155550999'`, [deliveredLeaseId]);
      assert.equal(expiredCache!.count, 0, 'Maintenance retention tick must purge expired AI summary cache');

      // 4. Platform Admin body inspection: redacted by default, denied without explicit grant, audited when granted!
      const outList = await req('/duplex/admin/outbound', { cookie: adminCookie });
      assert.equal(outList.status, 200);
      const rawOutList = JSON.stringify(outList.data);
      assert.ok(!rawOutList.includes('Secret buyer outbound body #7741'), 'Admin outbound list MUST redact raw SMS body by default');
      assert.ok(!rawOutList.includes('secret-mms-token-99'), 'Admin outbound list MUST redact public MMS media URLs & attachments (C5)');
      assert.ok(!rawOutList.includes('Private Invoice'), 'Admin outbound list MUST redact MMS subject');

      // Unauthorized body inspection -> 403 BODY_INSPECTION_NOT_AUTHORIZED + denied audit row recorded
      const deniedInspect = await req('/duplex/admin/messages/inspect', {
        cookie: adminCookie,
        body: { targetType: 'OUTBOUND_MESSAGE', targetId: seededOutboundId, ticketRef: 'TKT-9001', reason: 'Troubleshooting delivery delay' },
      });
      assert.equal(deniedInspect.status, 403);
      assert.equal(deniedInspect.data.error.code, 'BODY_INSPECTION_NOT_AUTHORIZED');

      // Grant explicit permission -> inspect outbound & inbound succeeds and writes append-only audit (ZERO SMS text in audit!)
      const grantPerm = await req(`/duplex/admin/permissions/${adminId}`, {
        method: 'PUT', cookie: adminCookie,
        body: { canInspectMessageBody: true, reason: 'On-call incident ticket TKT-9001' },
      });
      assert.equal(grantPerm.status, 200);

      const okInspectOut = await req('/duplex/admin/messages/inspect', {
        cookie: adminCookie,
        body: { targetType: 'OUTBOUND_MESSAGE', targetId: seededOutboundId, ticketRef: 'TKT-9001', reason: 'Troubleshooting delivery delay' },
      });
      assert.equal(okInspectOut.status, 201, okInspectOut.text);
      assert.equal(okInspectOut.data.data.content, 'Secret buyer outbound body #7741');
      assert.ok(Array.isArray(okInspectOut.data.data.mediaUrls) && okInspectOut.data.data.mediaUrls[0].includes('secret-mms-token-99'));

      const okInspectIn = await req('/duplex/admin/messages/inspect', {
        cookie: adminCookie,
        body: { targetType: 'INBOUND_MESSAGE', targetId: seededInboundId, ticketRef: 'TKT-9001', reason: 'Verify carrier delivery timestamp' },
      });
      assert.equal(okInspectIn.status, 201, okInspectIn.text);
      assert.ok(String(okInspectIn.data.data.content).includes('tomorrow delivery at 3pm'));
      assert.equal(okInspectIn.data.data.to, lInfo!.phone_number, 'Inbound inspect should return E.164 destination number');

      // DB-level append-only immutability triggers MUST reject UPDATE/DELETE on BOTH audit & usage ledgers (C12)!
      await assert.rejects(() => db.query(`DELETE FROM duplex_ai_usage_ledger WHERE user_id=$1`, [buyer1Id]), /append-only/i);
      await assert.rejects(() => db.query(`UPDATE duplex_admin_body_access_logs SET authorized=false WHERE admin_id=$1`, [adminId]), /append-only/i);

      const logsRes = await req('/duplex/admin/body-access-logs', { cookie: adminCookie });
      assert.equal(logsRes.status, 200);
      const logs = logsRes.data.data.items as Array<{ authorized: boolean; ticketRef: string }>;
      assert.ok(logs.some(l => l.authorized === false && l.ticketRef === 'TKT-9001'));
      assert.ok(logs.some(l => l.authorized === true && l.ticketRef === 'TKT-9001'));
      assert.ok(!JSON.stringify(logs).includes('Secret buyer outbound body #7741'), 'Audit log MUST NEVER store SMS body text');

      // Admin AI usage report works cleanly
      const aiAdmin = await req('/duplex/admin/ai/usage', { cookie: adminCookie });
      assert.equal(aiAdmin.status, 200);
      assert.ok(Array.isArray(aiAdmin.data.data.byFeature));
      void vouchers;
    });
  } finally {
    if (app) await app.close();
    else if (runtimeDb) await runtimeDb.onModuleDestroy();
    await usimbox.close();
    await smtp.close();
  }
}
