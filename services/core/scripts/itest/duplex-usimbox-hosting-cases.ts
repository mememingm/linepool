import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { test } from 'node:test';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { json } from 'express';
import { RuntimeModule } from '../../src/application.js';
import { Database } from '../../src/database.js';
import { Environment, SITE_DEFAULTS } from '../../src/environment.js';
import { ApiErrorFilter } from '../../src/http.js';
import { configureOwnlineHttp } from '../../src/ownline/http-configuration.js';
import { creditPoints, lockPointAccount } from '../../src/points-wallet.js';
import { DuplexUsimboxHostingService } from '../../src/duplex/usimbox-hosting.js';
import { familyContext } from './family-context.js';
import { ownlineHostFetch } from './ownline-test-server.js';

const DAY = 86_400_000;
const BRIDGE_SECRET = 'itest-usimbox-hosting-bridge-secret-32chars-min';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function signBridge(secret: string, timestamp: string, path: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.POST.${path}.${rawBody}`, 'utf8').digest('hex')}`;
}

function makeHostingEnv(base: Environment, overrides: Record<string, string | undefined>): Environment {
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
      USIMBOX_HOSTING_ENABLED: 'true',
      USIMBOX_HOSTING_MODE: 'mock',
      USIMBOX_BRIDGE_SECRET: BRIDGE_SECRET,
      USIMBOX_CLAIM_TOKEN_TTL_SECONDS: '600',
      USIMBOX_HOSTING_PRICE_POINTS: '200',
      USIMBOX_HOSTING_MMS_PRICE_POINTS: '50',
      USIMBOX_HOSTING_VOICE_PRICE_POINTS: '150',
      USIMBOX_HOSTING_HOLD_DAYS: '3',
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
    let buffer = '';
    let readingData = false;
    let bodyLines: string[] = [];
    socket.write('220 mock-smtp.local ESMTP\r\n');
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const idx = buffer.indexOf('\r\n');
        const lfIdx = buffer.indexOf('\n');
        const cut = idx >= 0 ? idx : lfIdx;
        if (cut < 0) break;
        const step = idx >= 0 ? 2 : 1;
        const line = buffer.slice(0, cut);
        buffer = buffer.slice(cut + step);
        if (readingData) {
          if (line === '.') {
            readingData = false;
            messages.push(bodyLines.join('\n'));
            bodyLines = [];
            socket.write('250 2.0.0 OK queued\r\n');
          } else {
            bodyLines.push(line.startsWith('..') ? line.slice(1) : line);
          }
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) socket.write('250-mock-smtp.local\r\n250 OK\r\n');
        else if (upper.startsWith('MAIL FROM') || upper.startsWith('RCPT TO') || upper.startsWith('RSET') || upper.startsWith('NOOP')) {
          socket.write('250 2.1.0 OK\r\n');
        } else if (upper === 'DATA') {
          readingData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 OK\r\n');
        }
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
    messages,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

type MockUsimboxLine = {
  token: string;
  usimboxOrderId: string;
  nonce: string;
  targetEmail: string;
  claimMode: 'SELF_SAME_EMAIL' | 'SELF_OTHER_EMAIL' | 'THIRD_PARTY_DELEGATED';
  delegationNoticeHours: number;
  iccid: string;
  planLabel: string;
  lpaCode: string;
  expiresAt: number;
  nativePlanExpiresAt: number;
  ownerEmailMasked: string;
  version: number;
  lineStatus: string;
  nativePlanCode: string;
  hasUsDataPlan: boolean;
  hasActiveUsDataAddon: boolean;
  dataRemainingMb: number | null;
  dataSource: 'PLAN' | 'ADDON' | 'NONE';
  nativeMmsStatus: 'SUPPORTED' | 'UNSUPPORTED' | 'UNKNOWN';
  nativeMmsReason: string | null;
  nativeVoiceStatus: 'SUPPORTED' | 'UNSUPPORTED' | 'UNKNOWN';
  nativeVoiceReason: string | null;
};

async function openMockUsimboxServer() {
  const byToken = new Map<string, MockUsimboxLine>();
  const byOrderNonce = new Map<string, MockUsimboxLine>();
  const releasedCalls: Array<{ usimboxOrderId: string; claimNonce: string; noonpingUserId: string }> = [];
  const unlockCalls: Array<{ usimboxOrderId: string; claimNonce: string; noonpingUserId: string }> = [];

  const registerLine = (line: MockUsimboxLine) => {
    byToken.set(line.token, line);
    byOrderNonce.set(`${line.usimboxOrderId}:${line.nonce}`, line);
  };

  const readBody = (req: IncomingMessage) => new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

  const server = createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '').split('?')[0]!;
    const raw = await readBody(req);
    const ts = String(req.headers['x-noonping-timestamp'] ?? '');
    const sig = String(req.headers['x-noonping-signature'] ?? '');
    const expected = signBridge(BRIDGE_SECRET, ts, path, raw);
    if (sig !== expected) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'BAD_SIGNATURE' }));
      return;
    }
    const payload = JSON.parse(raw) as Record<string, unknown>;
    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const now = Date.now();
    const snapshot = (line: MockUsimboxLine, includeLpa: boolean) => ({
      usimboxOrderId: line.usimboxOrderId,
      nonce: line.nonce,
      claimMode: line.claimMode,
      delegationNoticeHours: line.delegationNoticeHours,
      iccid: line.iccid,
      planLabel: line.planLabel,
      expiresAt: line.expiresAt,
      nativePlanExpiresAt: line.nativePlanExpiresAt,
      ownerEmailMasked: line.ownerEmailMasked,
      version: line.version,
      lineStatus: line.lineStatus,
      nativePlanCode: line.nativePlanCode,
      nativePlanLabel: line.planLabel,
      hasUsDataPlan: line.hasUsDataPlan,
      hasActiveUsDataAddon: line.hasActiveUsDataAddon,
      dataRemainingMb: line.dataRemainingMb,
      dataSource: line.dataSource,
      nativeMmsStatus: line.nativeMmsStatus,
      nativeMmsReason: line.nativeMmsReason,
      nativeVoiceStatus: line.nativeVoiceStatus,
      nativeVoiceReason: line.nativeVoiceReason,
      observedAt: now,
      validUntil: now + 6 * 3600_000,
      ...(includeLpa ? { lpaCode: line.lpaCode } : {}),
    });

    if (path === '/api/internal/hosting/preview') {
      const line = byToken.get(String(payload.token ?? ''));
      if (!line) return sendJson(404, { error: 'NOT_FOUND' });
      const expectedEmailHash = createHmac('sha256', BRIDGE_SECRET).update(`email:${line.targetEmail.trim().toLowerCase()}`).digest('hex');
      if (payload.targetEmailHash !== expectedEmailHash) return sendJson(403, { error: 'EMAIL_MISMATCH' });
      return sendJson(200, { data: snapshot(line, false) });
    }
    if (path === '/api/internal/hosting/redeem') {
      const key = `${String(payload.usimboxOrderId ?? '')}:${String(payload.claimNonce ?? '')}`;
      const line = byOrderNonce.get(key);
      if (!line) return sendJson(409, { error: 'NOT_ELIGIBLE' });
      return sendJson(200, { data: snapshot(line, true) });
    }
    if (path === '/api/internal/hosting/status') {
      const key = `${String(payload.usimboxOrderId ?? '')}:${String(payload.claimNonce ?? '')}`;
      const line = byOrderNonce.get(key);
      if (!line) return sendJson(409, { error: 'NOT_FOUND' });
      return sendJson(200, { data: snapshot(line, false) });
    }
    if (path === '/api/internal/hosting/released') {
      releasedCalls.push({
        usimboxOrderId: String(payload.usimboxOrderId ?? ''),
        claimNonce: String(payload.claimNonce ?? ''),
        noonpingUserId: String(payload.noonpingUserId ?? ''),
      });
      return sendJson(200, { released: true });
    }
    if (path === '/api/internal/hosting/unlock') {
      unlockCalls.push({
        usimboxOrderId: String(payload.usimboxOrderId ?? ''),
        claimNonce: String(payload.claimNonce ?? ''),
        noonpingUserId: String(payload.noonpingUserId ?? ''),
      });
      return sendJson(200, { unlocked: true });
    }
    sendJson(404, { error: 'UNKNOWN_PATH' });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    registerLine,
    releasedCalls,
    unlockCalls,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

async function createHostingConnection(db: Database, environment: Environment): Promise<string> {
  const family = familyContext(environment);
  const userId = randomUUID();
  const agentId = randomUUID();
  const connectionId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind)
      VALUES($1,$2,'!PINCLODE:itest','USIMBox Hosting Pool','USER','ACTIVE','PINCLODE')`,
    [userId, `hosting-pool-${suffix}@pinclode.invalid`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING', [userId]);
    await client.query('INSERT INTO agents(id,user_id,name,level) VALUES($1,$2,$3,1)', [agentId, userId, `Hosting Pool ${suffix}`]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES($1,$2,$3,$4,$5,$6)`,
    [family.site, family.applicationId, family.issuer, `mock:hosting-${suffix}`, userId, agentId]);
    await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,status,owner_kind,historical_only,
        agent_id,application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_token,refresh_token,
        access_expires_at,refresh_expires_at,connection_purpose)
      VALUES($1,$2,$3,$4,'ACTIVE','AGENT',false,$5,$6,$7,$8,'ACTIVE',ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],
        'itest-hosting-access','itest-hosting-refresh',now()+interval '1 hour',now()+interval '7 days','USIMBOX_HOSTING')`,
    [connectionId, environment.pcProvider, `mock-hosting-${suffix}`, family.storefrontId, agentId, family.applicationId, family.issuer, `mock:hosting-${suffix}`]);
  });
  return connectionId;
}

async function createLocalUserWithPoints(db: Database, email: string, points: number): Promise<string> {
  const userId = randomUUID();
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind,shop_id)
      VALUES($1,$2,'itest-no-login',$3,'USER','ACTIVE','LOCAL',NULL)`, [userId, email, email.split('@')[0]]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [userId]);
    if (points > 0) {
      const account = await lockPointAccount(client, userId);
      await creditPoints(client, account, {
        points,
        type: 'SEED_CREDIT',
        businessId: `hosting-itest-credit:${userId}`,
        description: 'Hosting itest points',
      });
    }
  });
  return userId;
}

async function openHostingTestServer(db: Database, environment: Environment, emails: Record<string, string>) {
  const runtimeDatabase = new Database(environment);
  const app = await NestFactory.create<NestExpressApplication>(RuntimeModule.forRoot(environment, runtimeDatabase), {
    logger: false, bodyParser: false, abortOnError: false,
  });
  app.setGlobalPrefix('api');
  configureOwnlineHttp(app);
  app.use(json({ limit: '16kb' }));
  app.use(cookieParser());
  app.useGlobalFilters(new ApiErrorFilter());
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  assert.ok(address && typeof address === 'object');
  const cookies: Record<string, string> = {};
  for (const [key, email] of Object.entries(emails)) {
    const token = randomBytes(32).toString('hex');
    const result = await db.query(`INSERT INTO sessions(token_hash,user_id,expires_at)
      SELECT $1,id,now()+interval '1 hour' FROM users WHERE email=$2`, [sha256Hex(token), email]);
    assert.equal(result.rowCount, 1, `User ${email} must exist`);
    cookies[key] = `${environment.cookieName}=${token}`;
  }
  return {
    base: `http://127.0.0.1:${address.port}/api`,
    cookies,
    hosting: app.get(DuplexUsimboxHostingService),
    close: () => app.close(),
  };
}

async function apiJson(
  base: string,
  path: string,
  options: { method?: string; cookie?: string; origin?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.origin) headers.Origin = options.origin;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await ownlineHostFetch(`${base}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  let jsonBody: any = null;
  try { jsonBody = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  return { status: res.status, text, body: jsonBody };
}

async function sendSignedInternal(base: string, path: string, payload: Record<string, unknown>, sigOverride?: string) {
  const fullPath = `/api/internal/hosting/${path}`;
  const raw = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = sigOverride ?? signBridge(BRIDGE_SECRET, ts, fullPath, raw);
  const res = await ownlineHostFetch(`${base}/internal/hosting/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-NoonPing-Timestamp': ts,
      'X-NoonPing-Signature': sig,
    },
    body: raw,
  });
  const text = await res.text();
  let jsonBody: any = null;
  try { jsonBody = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  return { status: res.status, text, body: jsonBody };
}

function extractSixDigitCode(rawMime: string): string {
  // Handle plain or base64/quoted-printable bodies safely; nodemailer plain text puts 6 digits directly.
  const direct = rawMime.match(/\b(\d{6})\b/);
  if (direct) return direct[1]!;
  // Try base64-decoding lines after blank line if nodemailer encoded UTF-8 as base64.
  const parts = rawMime.split(/\r?\n\r?\n/);
  for (let i = 1; i < parts.length; i++) {
    const decoded = Buffer.from(parts[i]!.replace(/\s+/g, ''), 'base64').toString('utf8');
    const m = decoded.match(/\b(\d{6})\b/);
    if (m) return m[1]!;
  }
  throw new Error(`Could not extract 6-digit verification code from SMTP payload: ${rawMime.slice(0, 300)}`);
}

export async function runDuplexUsimboxHostingTests(db: Database, baseEnv: Environment) {
  if (baseEnv.siteId !== 'duplex') return;
  const family = familyContext(baseEnv);

  await test('Phase 1A: USIMBOX_HOSTING pool isolation DB triggers block retail listing, holds & purchase leases', async () => {
    const hostingConnId = await createHostingConnection(db, baseEnv);
    const numId = randomUUID();
    const phone = `+1213555${String(Math.floor(Math.random() * 9000) + 1000)}`;
    const { rows: [inserted] } = await db.query<{ sale_enabled: boolean }>(
      `INSERT INTO phone_numbers(id,upstream_account_id,region_id,phone_number,resource_status,pc_capabilities,capability,sale_enabled)
       VALUES($1,$2,'us',$3,'ONLINE',ARRAY['NUMBER_LEASE'],'RECEIVE',true) RETURNING sale_enabled`,
      [numId, hostingConnId, phone],
    );
    assert.equal(inserted!.sale_enabled, false, 'INSERT with sale_enabled=true on USIMBOX_HOSTING must clamp to false');

    await assert.rejects(
      () => db.query('UPDATE phone_numbers SET sale_enabled=true WHERE id=$1', [numId]),
      /Only explicitly retail official connections can enable sale/,
    );

    const { rows: [officialShop] } = await db.query<{ id: string; created_by: string }>(
      `SELECT id, created_by FROM shops WHERE site_id='duplex' AND kind='OFFICIAL' LIMIT 1`,
    );
    assert.ok(officialShop);
    await assert.rejects(
      () => db.query(
        'INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by) VALUES($1,$2,true,$3)',
        [numId, officialShop.id, officialShop.created_by],
      ),
      /must use the shop connection|Only explicitly retail official numbers can be listed/,
    );

    const buyerId = await createLocalUserWithPoints(db, `hosting-1a-lock-${randomUUID().slice(0, 6)}@example.com`, 500);
    await assert.rejects(
      () => db.query(
        `INSERT INTO ownline_number_locks(number_id,user_id,expires_at) VALUES($1,$2,now()+interval '5 minutes')`,
        [numId, buyerId],
      ),
      /Retail holds require an explicitly retail connection/,
    );
  });

  await test('Phase 1A+1B: 7d native gate, write-in, independent MMS/Voice add-ons, sync-plan gating & overwrite renewal', async () => {
    const hostingConnId = await createHostingConnection(db, baseEnv);
    const smtp = await openMockSmtpServer();
    const usimbox = await openMockUsimboxServer();
    const userEmail = `hosting-1b-${randomUUID().slice(0, 6)}@example.com`;
    const userId = await createLocalUserWithPoints(db, userEmail, 2000);
    const env = makeHostingEnv(baseEnv, {
      USIMBOX_BRIDGE_BASE_URL: usimbox.baseUrl,
      USIMBOX_HOSTING_CONNECTION_ID: hostingConnId,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(smtp.port),
      SMTP_SECURE: 'false',
      SMTP_FROM: 'no-reply@duplex.test',
    });
    const server = await openHostingTestServer(db, env, { user: userEmail });
    const origin = env.values.WEB_ORIGIN;

    try {
      // 1) Native term < 7 days must be rejected at preview
      const shortToken = randomBytes(32).toString('hex');
      const shortLine: MockUsimboxLine = {
        token: shortToken,
        usimboxOrderId: `USIM-SHORT-${randomUUID().slice(0, 8)}`,
        nonce: `nonce-${randomUUID().slice(0, 12)}`,
        targetEmail: userEmail,
        claimMode: 'SELF_SAME_EMAIL',
        delegationNoticeHours: 24,
        iccid: '89012401999900000001',
        planLabel: '30分钟语音 + 100条短信',
        lpaCode: 'LPA:1$smdp.itest.invalid$SHORT-MATCHING-ID',
        expiresAt: Date.now() + 300_000,
        nativePlanExpiresAt: Date.now() + 5 * DAY,
        ownerEmailMasked: 'h***@example.com',
        version: 1,
        lineStatus: 'active',
        nativePlanCode: 'hkzzm001',
        hasUsDataPlan: false,
        hasActiveUsDataAddon: false,
        dataRemainingMb: null,
        dataSource: 'NONE',
        nativeMmsStatus: 'UNSUPPORTED',
        nativeMmsReason: 'PLAN_NO_US_LOCAL_DATA',
        nativeVoiceStatus: 'SUPPORTED',
        nativeVoiceReason: 'NATIVE_VOICE_ACTIVE',
      };
      usimbox.registerLine(shortLine);

      const codeRes1 = await apiJson(server.base, '/duplex/usimbox/claim/email-code', {
        cookie: server.cookies.user, origin, body: { token: shortToken },
      });
      assert.equal(codeRes1.status, 201, codeRes1.text);
      assert.equal(smtp.messages.length, 1);
      const code1 = extractSixDigitCode(smtp.messages[0]!);

      const shortPreview = await apiJson(server.base, '/duplex/usimbox/claim/preview', {
        cookie: server.cookies.user, origin, body: { token: shortToken, emailCode: code1 },
      });
      assert.equal(shortPreview.status, 409, shortPreview.text);
      assert.equal(shortPreview.body?.error?.code, 'NATIVE_TERM_TOO_SHORT');

      // 2) Native term = 10 days (>= 7d, < 30d) with non-US plan (Voice SUPPORTED, MMS UNSUPPORTED) succeeds
      const token = randomBytes(32).toString('hex');
      const line: MockUsimboxLine = {
        ...shortLine,
        token,
        usimboxOrderId: `USIM-1B-${randomUUID().slice(0, 8)}`,
        nonce: `nonce-${randomUUID().slice(0, 12)}`,
        iccid: '89012401999900000002',
        lpaCode: 'LPA:1$smdp.itest.invalid$MAIN-1B-MATCHING-ID',
        nativePlanExpiresAt: Date.now() + 10 * DAY,
      };
      usimbox.registerLine(line);

      // Re-use a fresh local user for email cooldown cleanliness? Wait — code1 was NOT consumed because preview threw before consume!
      // Verify preview succeeds with code1!
      const previewRes = await apiJson(server.base, '/duplex/usimbox/claim/preview', {
        cookie: server.cookies.user, origin, body: { token, emailCode: code1 },
      });
      assert.equal(previewRes.status, 201, previewRes.text);
      const verificationId = previewRes.body.data.verificationId as string;
      assert.equal(previewRes.body.data.pricePoints, 200);
      assert.equal(previewRes.body.data.mmsPricePoints, 50);
      assert.equal(previewRes.body.data.voicePricePoints, 150);
      assert.equal(previewRes.body.data.nativeMmsStatus, 'UNSUPPORTED');
      assert.equal(previewRes.body.data.nativeVoiceStatus, 'SUPPORTED');

      const confirmRes = await apiJson(server.base, '/duplex/usimbox/claim/confirm', {
        cookie: server.cookies.user, origin,
        body: { token, verificationId, pricePoints: 200, acknowledgedHostingTerms: true },
      });
      assert.equal(confirmRes.status, 201, confirmRes.text);
      const claimId = confirmRes.body.data.id as string;
      assert.equal(confirmRes.body.data.status, 'CONFIRMING');

      // Run background sweep: CONFIRMING -> WRITING -> DELIVERED
      await server.hosting.runBackgroundSweep();
      await server.hosting.runBackgroundSweep();

      const deliveredRes = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}`, { cookie: server.cookies.user });
      assert.equal(deliveredRes.status, 200, deliveredRes.text);
      const claim = deliveredRes.body.data;
      assert.equal(claim.status, 'DELIVERED');
      assert.ok(claim.leaseId, 'DELIVERED claim must materialize leaseId');
      assert.equal(claim.mmsActive, false);
      assert.equal(claim.voiceActive, false);
      assert.equal(claim.mmsBlockReason, 'PLAN_NO_US_LOCAL_DATA');
      assert.equal(claim.voiceBlockReason, null);
      assert.equal(claim.voiceAddonQuotePoints, 150);

      // 3) Independent add-on gating: MMS rejected (no US local data), Voice succeeds independently
      const mmsBlocked = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/addons`, {
        cookie: server.cookies.user, origin,
        body: { addon: 'MMS', pricePoints: 50, paidUntil: claim.paidUntil },
      });
      assert.equal(mmsBlocked.status, 409, mmsBlocked.text);

      const voiceBuy = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/addons`, {
        cookie: server.cookies.user, origin,
        body: { addon: 'VOICE', pricePoints: 150, paidUntil: claim.paidUntil },
      });
      assert.equal(voiceBuy.status, 201, voiceBuy.text);
      assert.equal(voiceBuy.body.data.voicePurchased, true);
      assert.equal(voiceBuy.body.data.voiceActive, true);
      assert.equal(voiceBuy.body.data.mmsPurchased, false);
      assert.equal(voiceBuy.body.data.voicePaidUntil, claim.paidUntil);

      // Verify /ownline/leases/:id reflects voiceEnabled=true and mmsEnabled=false independently
      const leaseDetail1 = await apiJson(server.base, `/ownline/leases/${claim.leaseId}`, { cookie: server.cookies.user });
      assert.equal(leaseDetail1.status, 200, leaseDetail1.text);
      assert.equal(leaseDetail1.body.data.lease.voiceEnabled, true);
      assert.equal(leaseDetail1.body.data.lease.mmsEnabled, false);

      // 4) Signed inbound sync-plan webhook: bad signature -> 401, valid upgrade -> 200, replay -> 409, stale version -> ignored
      const upgradeReqId = randomUUID();
      const upgradePayload = {
        requestId: upgradeReqId,
        usimboxOrderId: line.usimboxOrderId,
        claimNonce: line.nonce,
        noonpingUserId: userId,
        version: 2,
        lineStatus: 'active',
        nativePlanCode: 'hkzzmms002',
        nativePlanLabel: '30分钟语音 + 100条短信 + 300MB美国流量',
        nativePlanExpiresAt: Date.now() + 25 * DAY,
        hasUsDataPlan: true,
        hasActiveUsDataAddon: false,
        dataRemainingMb: 300,
        dataSource: 'PLAN',
        nativeMmsStatus: 'SUPPORTED',
        nativeMmsReason: 'US_LOCAL_DATA_ACTIVE',
        nativeVoiceStatus: 'SUPPORTED',
        nativeVoiceReason: 'NATIVE_VOICE_ACTIVE',
        observedAt: Date.now(),
        validUntil: Date.now() + 6 * 3600_000,
      };
      const badSigRes = await sendSignedInternal(server.base, 'sync-plan', upgradePayload, `sha256=${'0'.repeat(64)}`);
      assert.equal(badSigRes.status, 401);

      const syncOk = await sendSignedInternal(server.base, 'sync-plan', upgradePayload);
      assert.equal(syncOk.status, 201, syncOk.text);
      assert.equal(syncOk.body.applied, true);

      const syncReplay = await sendSignedInternal(server.base, 'sync-plan', upgradePayload);
      assert.equal(syncReplay.status, 409);
      assert.equal(syncReplay.body?.error?.code, 'REPLAYED_BRIDGE_REQUEST');

      const syncStale = await sendSignedInternal(server.base, 'sync-plan', {
        ...upgradePayload, requestId: randomUUID(), version: 1, nativeMmsStatus: 'UNSUPPORTED',
      });
      assert.equal(syncStale.status, 201, syncStale.text);
      assert.equal(syncStale.body.applied, false);

      // 5) Now MMS add-on purchase succeeds + toggle auto-renewal & user-triggered /refresh work
      const mmsBuy = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/addons`, {
        cookie: server.cookies.user, origin,
        body: { addon: 'MMS', pricePoints: 50, paidUntil: claim.paidUntil },
      });
      assert.equal(mmsBuy.status, 201, mmsBuy.text);
      assert.equal(mmsBuy.body.data.mmsPurchased, true);
      assert.equal(mmsBuy.body.data.mmsActive, true);
      assert.equal(mmsBuy.body.data.mmsRenewEnabled, true);
      assert.equal(mmsBuy.body.data.mmsPaidUntil, claim.paidUntil);

      const toggleOff = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/addons/renew`, {
        cookie: server.cookies.user, origin,
        body: { addon: 'MMS', enabled: false },
      });
      assert.equal(toggleOff.status, 201, toggleOff.text);
      assert.equal(toggleOff.body.data.mmsRenewEnabled, false);
      const toggleOn = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/addons/renew`, {
        cookie: server.cookies.user, origin,
        body: { addon: 'MMS', enabled: true },
      });
      assert.equal(toggleOn.status, 201, toggleOn.text);
      assert.equal(toggleOn.body.data.mmsRenewEnabled, true);

      // User-triggered /refresh pulls fresh snapshot from USIMBox /status
      line.version = 3;
      line.hasUsDataPlan = true;
      line.dataRemainingMb = 250;
      line.dataSource = 'PLAN';
      line.nativeMmsStatus = 'SUPPORTED';
      line.nativeMmsReason = 'US_LOCAL_DATA_ACTIVE';
      const refreshRes = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/refresh`, {
        cookie: server.cookies.user, origin, method: 'POST',
      });
      assert.equal(refreshRes.status, 201, refreshRes.text);
      assert.equal(refreshRes.body.data.nativeDataRemainingMb, 250);

      // 6) US local data exhausted pauses MMS & disables auto-renewal while preserving mmsPaidUntil; restoring plan resumes without repaying
      const exhaustSync = await sendSignedInternal(server.base, 'sync-plan', {
        ...upgradePayload,
        requestId: randomUUID(),
        version: 4,
        dataRemainingMb: 0,
        nativeMmsStatus: 'UNSUPPORTED',
        nativeMmsReason: 'US_DATA_EXHAUSTED',
      });
      assert.equal(exhaustSync.status, 201, exhaustSync.text);
      const afterExhaust = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}`, { cookie: server.cookies.user });
      assert.equal(afterExhaust.body.data.mmsActive, false);
      assert.equal(afterExhaust.body.data.mmsRenewEnabled, false);
      assert.equal(afterExhaust.body.data.mmsPaidUntil, claim.paidUntil, 'mmsPaidUntil must be preserved while paused');

      const leaseExhaust = await apiJson(server.base, `/ownline/leases/${claim.leaseId}`, { cookie: server.cookies.user });
      assert.equal(leaseExhaust.body.data.lease.mmsEnabled, false);
      assert.equal(leaseExhaust.body.data.lease.voiceEnabled, true);

      const restoreSync = await sendSignedInternal(server.base, 'sync-plan', {
        ...upgradePayload,
        requestId: randomUUID(),
        version: 5,
        dataRemainingMb: 300,
        nativeMmsStatus: 'SUPPORTED',
        nativeMmsReason: 'US_LOCAL_DATA_ACTIVE',
      });
      assert.equal(restoreSync.status, 201, restoreSync.text);
      const afterRestore = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}`, { cookie: server.cookies.user });
      assert.equal(afterRestore.body.data.mmsActive, true, 'MMS must auto-resume before mmsPaidUntil once US data is restored');

      // 7) Overwrite-from-today renewal semantics: nativePlanExpiresAt = now + 15d (< paidUntil + 30d) MUST succeed!
      line.version = 6;
      line.nativePlanExpiresAt = Date.now() + 15 * DAY;
      line.hasUsDataPlan = true;
      line.nativeMmsStatus = 'SUPPORTED';
      line.nativeMmsReason = 'US_LOCAL_DATA_ACTIVE';
      line.dataRemainingMb = 300;
      line.dataSource = 'PLAN';

      const renew1 = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/renew`, {
        cookie: server.cookies.user, origin,
        body: { pricePoints: 200, paidUntil: claim.paidUntil, includeMms: false, includeVoice: false },
      });
      assert.equal(renew1.status, 201, renew1.text);
      assert.notEqual(renew1.body.data.paidUntil, claim.paidUntil);
      assert.equal(renew1.body.data.mmsPaidUntil, claim.paidUntil, 'Unrenewed MMS must keep existing paid coverage until old paidUntil');
      assert.equal(renew1.body.data.voicePaidUntil, claim.paidUntil, 'Unrenewed Voice must keep existing paid coverage until old paidUntil');
      assert.equal(renew1.body.data.mmsActive, true);
      assert.equal(renew1.body.data.voiceActive, true);
      assert.equal(renew1.body.data.mmsAddonQuotePoints, 50, 'Catch-up quote should cover the newly extended 30-day gap');

      // 8) Prepaid cap (90 days): 2nd renew reaches ~90d, 3rd renew exceeds 90d and must be rejected
      const renew2 = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/renew`, {
        cookie: server.cookies.user, origin,
        body: { pricePoints: 200, paidUntil: renew1.body.data.paidUntil, includeMms: false, includeVoice: false },
      });
      assert.equal(renew2.status, 201, renew2.text);
      assert.equal(renew2.body.data.maxPrepaidReached, true);

      const renew3 = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/renew`, {
        cookie: server.cookies.user, origin,
        body: { pricePoints: 200, paidUntil: renew2.body.data.paidUntil, includeMms: false, includeVoice: false },
      });
      assert.equal(renew3.status, 409, renew3.text);
    } finally {
      await server.close();
      await usimbox.close();
      await smtp.close();
    }
  });

  await test('Phase 1C: THIRD_PARTY_DELEGATED consent, early revoke 409, cancel idempotency, dispute freeze & auto-release', async () => {
    const hostingConnId = await createHostingConnection(db, baseEnv);
    const smtp = await openMockSmtpServer();
    const usimbox = await openMockUsimboxServer();
    const recipientEmail = `hosting-1c-${randomUUID().slice(0, 6)}@example.com`;
    const recipientId = await createLocalUserWithPoints(db, recipientEmail, 1500);
    const adminEmail = family.accountEmail('admin');
    const env = makeHostingEnv(baseEnv, {
      USIMBOX_BRIDGE_BASE_URL: usimbox.baseUrl,
      USIMBOX_HOSTING_CONNECTION_ID: hostingConnId,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(smtp.port),
      SMTP_SECURE: 'false',
      SMTP_FROM: 'no-reply@duplex.test',
    });
    const server = await openHostingTestServer(db, env, { recipient: recipientEmail, admin: adminEmail });
    const origin = env.values.WEB_ORIGIN;

    try {
      const token = randomBytes(32).toString('hex');
      const line: MockUsimboxLine = {
        token,
        usimboxOrderId: `USIM-1C-${randomUUID().slice(0, 8)}`,
        nonce: `nonce-${randomUUID().slice(0, 12)}`,
        targetEmail: recipientEmail,
        claimMode: 'THIRD_PARTY_DELEGATED',
        delegationNoticeHours: 24,
        iccid: '89012401999900000003',
        planLabel: '30分钟语音 + 100条短信 + 1GB美国流量',
        lpaCode: 'LPA:1$smdp.itest.invalid$1C-DELEGATED-MATCHING-ID',
        expiresAt: Date.now() + 300_000,
        nativePlanExpiresAt: Date.now() + 28 * DAY,
        ownerEmailMasked: 'b***@buyer.test',
        version: 1,
        lineStatus: 'active',
        nativePlanCode: 'hkzzmms003',
        hasUsDataPlan: true,
        hasActiveUsDataAddon: false,
        dataRemainingMb: 1024,
        dataSource: 'PLAN',
        nativeMmsStatus: 'SUPPORTED',
        nativeMmsReason: 'US_LOCAL_DATA_ACTIVE',
        nativeVoiceStatus: 'SUPPORTED',
        nativeVoiceReason: 'NATIVE_VOICE_ACTIVE',
      };
      usimbox.registerLine(line);

      const codeRes = await apiJson(server.base, '/duplex/usimbox/claim/email-code', {
        cookie: server.cookies.recipient, origin, body: { token },
      });
      assert.equal(codeRes.status, 201, codeRes.text);
      const otp = extractSixDigitCode(smtp.messages[0]!);

      const previewRes = await apiJson(server.base, '/duplex/usimbox/claim/preview', {
        cookie: server.cookies.recipient, origin, body: { token, emailCode: otp },
      });
      assert.equal(previewRes.status, 201, previewRes.text);
      assert.equal(previewRes.body.data.claimMode, 'THIRD_PARTY_DELEGATED');
      assert.equal(previewRes.body.data.delegationNoticeHours, 24);
      const verificationId = previewRes.body.data.verificationId as string;

      // Missing acknowledgedDelegationTerms must fail with 400 DELEGATION_TERMS_REQUIRED
      const confirmMissingAck = await apiJson(server.base, '/duplex/usimbox/claim/confirm', {
        cookie: server.cookies.recipient, origin,
        body: { token, verificationId, pricePoints: 200, acknowledgedHostingTerms: true },
      });
      assert.equal(confirmMissingAck.status, 400, confirmMissingAck.text);
      assert.equal(confirmMissingAck.body?.error?.code, 'DELEGATION_TERMS_REQUIRED');

      const confirmOk = await apiJson(server.base, '/duplex/usimbox/claim/confirm', {
        cookie: server.cookies.recipient, origin,
        body: { token, verificationId, pricePoints: 200, acknowledgedHostingTerms: true, acknowledgedDelegationTerms: true },
      });
      assert.equal(confirmOk.status, 201, confirmOk.text);
      const claimId = confirmOk.body.data.id as string;
      assert.equal(confirmOk.body.data.status, 'CONFIRMING');
      assert.equal(confirmOk.body.data.claimMode, 'THIRD_PARTY_DELEGATED');

      // Early revoke-request during CONFIRMING must return 409 HOSTING_NOT_DELIVERED (so USIMBox retries)
      const emailsBeforeEarly = smtp.messages.length;
      const earlyRevoke = await sendSignedInternal(server.base, 'revoke-request', {
        requestId: randomUUID(),
        usimboxOrderId: line.usimboxOrderId,
        claimNonce: line.nonce,
        noonpingUserId: recipientId,
        revocationVersion: 1,
        requestedAt: Date.now(),
        effectiveAt: Date.now() + 24 * 3600_000,
        reason: 'Buyer changed mind early',
      });
      assert.equal(earlyRevoke.status, 409, earlyRevoke.text);
      assert.equal(earlyRevoke.body?.error?.code, 'HOSTING_NOT_DELIVERED');
      assert.equal(smtp.messages.length, emailsBeforeEarly, 'No email on rejected early revoke');

      // Early revoke-cancel during CONFIRMING succeeds and advances version without sending email
      const earlyCancel = await sendSignedInternal(server.base, 'revoke-cancel', {
        requestId: randomUUID(),
        usimboxOrderId: line.usimboxOrderId,
        claimNonce: line.nonce,
        noonpingUserId: recipientId,
        revocationVersion: 1,
      });
      assert.equal(earlyCancel.status, 201, earlyCancel.text);
      assert.equal(earlyCancel.body.cancelled, true);
      assert.equal(smtp.messages.length, emailsBeforeEarly, 'No email on early cancel before PENDING_NOTICE');

      // Deliver the claim
      await server.hosting.runBackgroundSweep();
      await server.hosting.runBackgroundSweep();
      const delivered = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}`, { cookie: server.cookies.recipient });
      assert.equal(delivered.body.data.status, 'DELIVERED');
      const paidUntil = delivered.body.data.paidUntil as string;

      // Apply revocation v3 after DELIVERED
      const emailsBeforeRevoke = smtp.messages.length;
      const revReq = await sendSignedInternal(server.base, 'revoke-request', {
        requestId: randomUUID(),
        usimboxOrderId: line.usimboxOrderId,
        claimNonce: line.nonce,
        noonpingUserId: recipientId,
        revocationVersion: 3,
        requestedAt: Date.now(),
        effectiveAt: Date.now() + 24 * 3600_000,
        reason: 'Buyer requested return',
      });
      assert.equal(revReq.status, 201, revReq.text);
      assert.equal(revReq.body.applied, true);
      // Allow fire-and-forget SMTP notification to settle briefly
      await new Promise(r => setTimeout(r, 150));
      assert.equal(smtp.messages.length, emailsBeforeRevoke + 1, 'Recipient should receive 1 revocation notice email');

      // Duplicate retry of v3 (new requestId) must return ALREADY_APPLIED and NOT send another email
      const revReqDup = await sendSignedInternal(server.base, 'revoke-request', {
        requestId: randomUUID(),
        usimboxOrderId: line.usimboxOrderId,
        claimNonce: line.nonce,
        noonpingUserId: recipientId,
        revocationVersion: 3,
        requestedAt: Date.now(),
        effectiveAt: Date.now() + 24 * 3600_000,
        reason: 'Buyer requested return',
      });
      assert.equal(revReqDup.status, 201, revReqDup.text);
      assert.equal(revReqDup.body.applied, false);
      assert.equal(revReqDup.body.reason, 'ALREADY_APPLIED');
      await new Promise(r => setTimeout(r, 100));
      assert.equal(smtp.messages.length, emailsBeforeRevoke + 1, 'Duplicate revocation retry must not resend email');

      // Revocation locks add-ons & renewals
      const addonDuringRevoke = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/addons`, {
        cookie: server.cookies.recipient, origin,
        body: { addon: 'MMS', pricePoints: 50, paidUntil },
      });
      assert.equal(addonDuringRevoke.status, 409, addonDuringRevoke.text);

      const renewDuringRevoke = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/renew`, {
        cookie: server.cookies.recipient, origin,
        body: { pricePoints: 200, paidUntil },
      });
      assert.equal(renewDuringRevoke.status, 409, renewDuringRevoke.text);

      // Stale cancel (v2 < current v3) must fail with 409 STALE_REVOCATION_VERSION
      const staleCancel = await sendSignedInternal(server.base, 'revoke-cancel', {
        requestId: randomUUID(),
        usimboxOrderId: line.usimboxOrderId,
        claimNonce: line.nonce,
        noonpingUserId: recipientId,
        revocationVersion: 2,
      });
      assert.equal(staleCancel.status, 409, staleCancel.text);
      assert.equal(staleCancel.body?.error?.code, 'STALE_REVOCATION_VERSION');

      // Valid cancel (v3) clears revocation and sends 1 cancel email; duplicate retry is idempotent with no 2nd email
      const emailsBeforeCancel = smtp.messages.length;
      const cancelOk = await sendSignedInternal(server.base, 'revoke-cancel', {
        requestId: randomUUID(),
        usimboxOrderId: line.usimboxOrderId,
        claimNonce: line.nonce,
        noonpingUserId: recipientId,
        revocationVersion: 3,
      });
      assert.equal(cancelOk.status, 201, cancelOk.text);
      assert.equal(cancelOk.body.cancelled, true);
      await new Promise(r => setTimeout(r, 150));
      assert.equal(smtp.messages.length, emailsBeforeCancel + 1, 'Recipient should receive 1 cancel email');

      const cancelDup = await sendSignedInternal(server.base, 'revoke-cancel', {
        requestId: randomUUID(),
        usimboxOrderId: line.usimboxOrderId,
        claimNonce: line.nonce,
        noonpingUserId: recipientId,
        revocationVersion: 3,
      });
      assert.equal(cancelDup.status, 201, cancelDup.text);
      assert.equal(cancelDup.body.cancelled, true);
      await new Promise(r => setTimeout(r, 100));
      assert.equal(smtp.messages.length, emailsBeforeCancel + 1, 'Duplicate cancel retry must not resend email');

      // New revocation v5 + Admin dispute freeze blocks BOTH auto-release AND recipient OWNER_REQUEST release
      const rev5 = await sendSignedInternal(server.base, 'revoke-request', {
        requestId: randomUUID(),
        usimboxOrderId: line.usimboxOrderId,
        claimNonce: line.nonce,
        noonpingUserId: recipientId,
        revocationVersion: 5,
        requestedAt: Date.now(),
        effectiveAt: Date.now() + 24 * 3600_000,
        reason: 'Final revocation test',
      });
      assert.equal(rev5.status, 201, rev5.text);
      assert.equal(rev5.body.applied, true);

      // Non-admin must receive 403 on dispute-freeze
      const nonAdminFreeze = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/dispute-freeze`, {
        cookie: server.cookies.recipient, origin,
        body: { frozen: true, reason: 'Unauthorized attempt' },
      });
      assert.equal(nonAdminFreeze.status, 403, nonAdminFreeze.text);

      const freezeRes = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/dispute-freeze`, {
        cookie: server.cookies.admin, origin,
        body: { frozen: true, reason: 'Ownership dispute under investigation' },
      });
      assert.equal(freezeRes.status, 201, freezeRes.text);
      assert.equal(freezeRes.body.data.disputeFrozen, true);

      // Fast-forward revocation_effective_at to past and sweep: frozen claim MUST NOT auto-release
      await db.query(
        `UPDATE duplex_usimbox_hosting_claims SET revocation_effective_at = now() - interval '5 minutes', next_check_at = now() - interval '1 minute' WHERE id = $1`,
        [claimId],
      );
      await server.hosting.runBackgroundSweep();
      const stillFrozen = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}`, { cookie: server.cookies.recipient });
      assert.equal(stillFrozen.body.data.status, 'DELIVERED', 'Dispute-frozen claim must not auto-release');

      // Recipient manual release while dispute-frozen MUST return 409 HOSTING_DISPUTE_FROZEN
      const recipientReleaseBlocked = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/release`, {
        cookie: server.cookies.recipient, origin, method: 'POST',
      });
      assert.equal(recipientReleaseBlocked.status, 409, recipientReleaseBlocked.text);
      assert.equal(recipientReleaseBlocked.body?.error?.code, 'HOSTING_DISPUTE_FROZEN');

      // Admin unfreezes -> background sweep auto-releases due revocation & notifies USIMBox /released
      const unfreezeRes = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}/dispute-freeze`, {
        cookie: server.cookies.admin, origin,
        body: { frozen: false, reason: 'Dispute resolved in buyer favor' },
      });
      assert.equal(unfreezeRes.status, 201, unfreezeRes.text);
      assert.equal(unfreezeRes.body.data.disputeFrozen, false);

      await server.hosting.runBackgroundSweep();
      await server.hosting.runBackgroundSweep();
      const finalClaim = await apiJson(server.base, `/duplex/usimbox/claims/${claimId}`, { cookie: server.cookies.recipient });
      assert.equal(finalClaim.body.data.status, 'RELEASED');
      assert.equal(finalClaim.body.data.revocationStatus, 'COMPLETED');
      assert.equal(usimbox.releasedCalls.some(c => c.usimboxOrderId === line.usimboxOrderId && c.claimNonce === line.nonce), true,
        'USIMBox /api/internal/hosting/released must be called after auto-release');
    } finally {
      await server.close();
      await usimbox.close();
      await smtp.close();
    }
  });
}
