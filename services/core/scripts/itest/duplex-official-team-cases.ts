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
import { DuplexOfficialTeamService } from '../../src/duplex/official-team.js';
import { OwnlineDelivery } from '../../src/ownline/delivery.js';
import { familyContext } from './family-context.js';
import { ownlineHostFetch } from './ownline-test-server.js';

const DAY = 86_400_000;
const BRIDGE_SECRET = 'itest-usimbox-team-bridge-secret-32chars-minimum';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function signBridge(secret: string, timestamp: string, path: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.POST.${path}.${rawBody}`, 'utf8').digest('hex')}`;
}

function makeTeamEnv(base: Environment, overrides: Record<string, string | undefined>): Environment {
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
    latestOtp: () => {
      const last = messages[messages.length - 1] ?? '';
      const m = last.match(/\b(\d{6})\b/);
      assert.ok(m, `Expected 6-digit OTP in SMTP message: ${last}`);
      return m[1]!;
    },
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

type MockTeamLine = {
  token: string;
  usimboxOrderId: string;
  nonce: string;
  targetEmail: string;
  claimMode: 'SELF_SAME_EMAIL' | 'OFFICIAL_TEAM';
  teamId: string | null;
  iccid: string;
  planLabel: string;
  lpaCode: string;
  expiresAt: number;
  nativePlanExpiresAt: number;
  ownerEmailMasked: string;
  failRedeemCode?: string;
  failRedeemOnceRetryable?: string;
};

type MockTeamBatch = {
  batchToken: string;
  batchId: string;
  teamId: string;
  targetEmail: string;
  ownerEmailMasked: string;
  expiresAt: number;
  items: MockTeamLine[];
};

async function openMockUsimboxTeamServer() {
  const byToken = new Map<string, MockTeamLine>();
  const byOrderNonce = new Map<string, MockTeamLine>();
  const byBatchToken = new Map<string, MockTeamBatch>();
  const byBatchId = new Map<string, MockTeamBatch>();
  const unlockCalls: Array<{ usimboxOrderId: string; claimNonce: string }> = [];
  const releasedCalls: Array<{ usimboxOrderId: string; claimNonce: string }> = [];

  const registerLine = (line: MockTeamLine) => {
    byToken.set(line.token, line);
    byOrderNonce.set(`${line.usimboxOrderId}:${line.nonce}`, line);
  };

  const registerBatch = (batch: MockTeamBatch) => {
    byBatchToken.set(batch.batchToken, batch);
    byBatchId.set(batch.batchId, batch);
    for (const item of batch.items) {
      byOrderNonce.set(`${item.usimboxOrderId}:${item.nonce}`, item);
    }
  };

  const readBody = (req: IncomingMessage) => new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

  const snapshot = (line: MockTeamLine, includeLpa: boolean) => {
    const now = Date.now();
    return {
      usimboxOrderId: line.usimboxOrderId,
      nonce: line.nonce,
      claimMode: line.claimMode,
      teamId: line.teamId,
      delegationNoticeHours: 24,
      iccid: line.iccid,
      planLabel: line.planLabel,
      expiresAt: line.expiresAt,
      nativePlanExpiresAt: line.nativePlanExpiresAt,
      ownerEmailMasked: line.ownerEmailMasked,
      version: 1,
      lineStatus: 'active',
      nativePlanCode: 'USIM_300MB',
      nativePlanLabel: line.planLabel,
      hasUsDataPlan: true,
      hasActiveUsDataAddon: false,
      dataRemainingMb: 250,
      dataSource: 'PLAN',
      nativeMmsStatus: 'SUPPORTED',
      nativeMmsReason: null,
      nativeVoiceStatus: 'SUPPORTED',
      nativeVoiceReason: null,
      observedAt: now,
      validUntil: now + 6 * 3600_000,
      ...(includeLpa ? { lpaCode: line.lpaCode } : {}),
    };
  };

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
    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (path === '/api/internal/hosting/preview') {
      const line = byToken.get(String(payload.token ?? ''));
      if (!line) return sendJson(404, { error: 'NOT_FOUND' });
      const expectedHash = createHmac('sha256', BRIDGE_SECRET).update(`email:${line.targetEmail.trim().toLowerCase()}`).digest('hex');
      if (payload.targetEmailHash !== expectedHash) return sendJson(403, { error: 'EMAIL_MISMATCH' });
      return sendJson(200, { data: snapshot(line, false) });
    }
    if (path === '/api/internal/hosting/redeem') {
      const line = byOrderNonce.get(`${String(payload.usimboxOrderId ?? '')}:${String(payload.claimNonce ?? '')}`);
      if (!line) return sendJson(409, { error: 'NOT_ELIGIBLE' });
      return sendJson(200, { data: snapshot(line, true) });
    }
    if (path === '/api/internal/hosting/status') {
      const line = byOrderNonce.get(`${String(payload.usimboxOrderId ?? '')}:${String(payload.claimNonce ?? '')}`);
      if (!line) return sendJson(409, { error: 'NOT_FOUND' });
      return sendJson(200, { data: snapshot(line, false) });
    }
    if (path === '/api/internal/hosting/batch-preview') {
      const batch = byBatchToken.get(String(payload.batchToken ?? ''));
      if (!batch) return sendJson(404, { error: 'BATCH_NOT_FOUND' });
      const expectedHash = createHmac('sha256', BRIDGE_SECRET).update(`email:${batch.targetEmail.trim().toLowerCase()}`).digest('hex');
      if (payload.targetEmailHash !== expectedHash) return sendJson(403, { error: 'EMAIL_MISMATCH' });
      if (payload.teamId && payload.teamId !== batch.teamId) return sendJson(403, { error: 'TEAM_MISMATCH' });
      return sendJson(200, {
        data: {
          batchId: batch.batchId,
          teamId: batch.teamId,
          ownerEmailMasked: batch.ownerEmailMasked,
          expiresAt: batch.expiresAt,
          items: batch.items.map(it => snapshot(it, false)),
        },
      });
    }
    if (path === '/api/internal/hosting/batch-redeem') {
      const batch = byBatchId.get(String(payload.batchId ?? ''));
      if (!batch) return sendJson(404, { error: 'BATCH_NOT_FOUND' });
      const reqItems = Array.isArray(payload.items) ? payload.items as Array<{ usimboxOrderId: string; claimNonce: string }> : [];
      const results = reqItems.map(reqItem => {
        const line = byOrderNonce.get(`${reqItem.usimboxOrderId}:${reqItem.claimNonce}`);
        if (!line) {
          return {
            ok: false,
            usimboxOrderId: reqItem.usimboxOrderId,
            claimNonce: reqItem.claimNonce,
            errorCode: 'LINE_NOT_FOUND',
            errorMessage: 'Line not found in batch',
          };
        }
        if (line.failRedeemOnceRetryable) {
          const code = line.failRedeemOnceRetryable;
          line.failRedeemOnceRetryable = undefined;
          return {
            ok: false,
            usimboxOrderId: reqItem.usimboxOrderId,
            claimNonce: reqItem.claimNonce,
            errorCode: code,
            errorMessage: `Simulated transient failure ${code}`,
            retryable: true,
          };
        }
        if (line.failRedeemCode) {
          return {
            ok: false,
            usimboxOrderId: reqItem.usimboxOrderId,
            claimNonce: reqItem.claimNonce,
            errorCode: line.failRedeemCode,
            errorMessage: `Simulated failure ${line.failRedeemCode}`,
            retryable: false,
          };
        }
        return {
          ok: true,
          usimboxOrderId: reqItem.usimboxOrderId,
          claimNonce: reqItem.claimNonce,
          snapshot: snapshot(line, true),
        };
      });
      return sendJson(200, { data: { batchId: batch.batchId, results } });
    }
    if (path === '/api/internal/hosting/unlock') {
      unlockCalls.push({ usimboxOrderId: String(payload.usimboxOrderId ?? ''), claimNonce: String(payload.claimNonce ?? '') });
      return sendJson(200, { unlocked: true });
    }
    if (path === '/api/internal/hosting/released') {
      releasedCalls.push({ usimboxOrderId: String(payload.usimboxOrderId ?? ''), claimNonce: String(payload.claimNonce ?? '') });
      return sendJson(200, { released: true });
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
    registerBatch,
    unlockCalls,
    releasedCalls,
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
      VALUES($1,$2,'!PINCLODE:itest','USIMBox Team Pool','USER','ACTIVE','PINCLODE')`,
    [userId, `hosting-team-pool-${suffix}@pinclode.invalid`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING', [userId]);
    await client.query('INSERT INTO agents(id,user_id,name,level) VALUES($1,$2,$3,1)', [agentId, userId, `Team Pool ${suffix}`]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES($1,$2,$3,$4,$5,$6)`,
    [family.site, family.applicationId, family.issuer, `mock:team-hosting-${suffix}`, userId, agentId]);
    await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,status,owner_kind,historical_only,
        agent_id,application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_token,refresh_token,
        access_expires_at,refresh_expires_at,connection_purpose)
      VALUES($1,$2,$3,$4,'ACTIVE','AGENT',false,$5,$6,$7,$8,'ACTIVE',ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],
        'itest-hosting-access','itest-hosting-refresh',now()+interval '1 hour',now()+interval '7 days','USIMBOX_HOSTING')`,
    [connectionId, environment.pcProvider, `mock-team-hosting-${suffix}`, family.storefrontId, agentId, family.applicationId, family.issuer, `mock:team-hosting-${suffix}`]);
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
        businessId: `team-itest-credit:${userId}`,
        description: 'Official Team itest credit',
      });
    }
  });
  return userId;
}

async function issueSessionCookie(db: Database, env: Environment, email: string): Promise<string> {
  const token = randomBytes(32).toString('hex');
  const result = await db.query(`INSERT INTO sessions(token_hash,user_id,expires_at)
    SELECT $1,id,now()+interval '1 hour' FROM users WHERE email=$2`, [sha256Hex(token), email]);
  assert.equal(result.rowCount, 1, `User ${email} must exist`);
  return `${env.cookieName}=${token}`;
}

async function apiJson(
  base: string,
  path: string,
  options: { method?: string; cookie?: string; origin?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.origin) headers.Origin = options.origin;
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await ownlineHostFetch(`${base}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  return { status: res.status, text, data };
}

export async function runDuplexOfficialTeamTests(db: Database, baseEnv: Environment) {
  if (baseEnv.siteId !== 'duplex') return;

  const hostingConnId = await createHostingConnection(db, baseEnv);
  const smtp = await openMockSmtpServer();
  const usimbox = await openMockUsimboxTeamServer();
  const env = makeTeamEnv(baseEnv, {
    USIMBOX_BRIDGE_BASE_URL: usimbox.baseUrl,
    USIMBOX_HOSTING_CONNECTION_ID: hostingConnId,
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_SECURE: 'false',
    SMTP_FROM: 'noreply@duplex.itest.invalid',
  });
  const bossAEmail = 'boss-a@team.itest';
  const bossBEmail = 'boss-b@team.itest';
  const bossAId = await createLocalUserWithPoints(db, bossAEmail, 12_000);
  const bossBId = await createLocalUserWithPoints(db, bossBEmail, 10_000);

  const runtimeDatabase = new Database(env);
  const app = await NestFactory.create<NestExpressApplication>(RuntimeModule.forRoot(env, runtimeDatabase), {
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
  const req = (path: string, options: { method?: string; cookie?: string; body?: unknown } = {}) =>
    apiJson(base, path, { ...options, origin });
  const hosting = app.get(DuplexUsimboxHostingService);
  const teamService = app.get(DuplexOfficialTeamService);
  const delivery = app.get(OwnlineDelivery);

  const bossACookie = await issueSessionCookie(db, env, bossAEmail);
  const bossBCookie = await issueSessionCookie(db, env, bossBEmail);

  // Enable Duplex Voice feature flag so SIP credentials/revocation flow runs end-to-end.
  await db.query(`UPDATE duplex_site_settings SET voice_enabled = true, send_enabled = true, updated_at = now()`);

  try {
    let teamAId = '';
    let teamBId = '';
    let staffA1UserId = '';
    let staffA2UserId = '';
    let staffA1Cookie = '';
    let staffA2Cookie = '';
    let singleClaimId = '';
    let singleNumberId = '';
    let staffA1LeaseId = '';
    let staffA2LeaseId = '';

    await test('T18: Official team creation without PinClode agent, cross-team isolation, single-card OFFICIAL_TEAM pool delivery, add-ons, renewal & freeze', async () => {
      const createA = await req('/duplex/teams', { cookie: bossACookie, body: { name: 'Alpha US Ops' } });
      assert.equal(createA.status, 201);
      teamAId = createA.data.data.id;

      const createB = await req('/duplex/teams', { cookie: bossBCookie, body: { name: 'Beta US Ops' } });
      assert.equal(createB.status, 201);
      teamBId = createB.data.data.id;
      assert.notEqual(teamAId, teamBId);

      // Cross-team isolation on shared USIMBOX_HOSTING pool -> strict 404
      for (const path of [
        `/duplex/teams/${teamAId}/overview`,
        `/duplex/teams/${teamAId}/numbers`,
        `/duplex/teams/${teamAId}/members`,
        `/duplex/teams/${teamAId}/audit`,
        `/duplex/teams/${teamAId}/handovers`,
      ]) {
        const res = await req(path, { cookie: bossBCookie });
        assert.equal(res.status, 404, `Boss B must get 404 on ${path}`);
      }
      const crossCreateMember = await req(`/duplex/teams/${teamAId}/members`, {
        cookie: bossBCookie,
        body: { loginId: 'intruder@beta.local', displayName: 'Intruder', password: 'Password123' },
      });
      assert.equal(crossCreateMember.status, 404);

      // Boss A creates Staff A1 & Staff A2 (single + batch)
      const m1 = await req(`/duplex/teams/${teamAId}/members`, {
        cookie: bossACookie,
        body: { loginId: 'staff-a1@alpha.local', displayName: 'Alice A1', password: 'Password123', label: 'West' },
      });
      assert.equal(m1.status, 201);
      staffA1UserId = m1.data.data.userId;

      const mBatch = await req(`/duplex/teams/${teamAId}/members/batch`, {
        cookie: bossACookie,
        body: { items: [{ loginId: 'staff-a2@alpha.local', displayName: 'Bob A2', password: 'Password456', label: 'East' }] },
      });
      assert.equal(mBatch.status, 201);
      assert.equal(mBatch.data.data.created.length, 1);
      staffA2UserId = mBatch.data.data.created[0].userId;

      staffA1Cookie = await issueSessionCookie(db, env, 'staff-a1@alpha.local');
      staffA2Cookie = await issueSessionCookie(db, env, 'staff-a2@alpha.local');

      // Staff A1 session reports TEAM_MEMBER + officialTeamId/officialTeamName
      const staffMe = await req('/auth/me', { cookie: staffA1Cookie });
      assert.equal(staffMe.status, 200);
      assert.equal(staffMe.data.data.workspaceMode, 'TEAM_MEMBER');
      assert.equal(staffMe.data.data.officialTeamId, teamAId);
      assert.equal(staffMe.data.data.officialTeamName, 'Alpha US Ops');

      // Staff A1 cannot create an official team, claim hosting, use buyer API keys, personal forwarding, or retail holds
      const staffCreateTeam = await req('/duplex/teams', { cookie: staffA1Cookie, body: { name: 'Rogue Team' } });
      assert.equal(staffCreateTeam.status, 403);
      const staffApiKeyTry = await req('/ownline/developer/key', { cookie: staffA1Cookie });
      assert.equal(staffApiKeyTry.status, 403);
      assert.equal(staffApiKeyTry.data.error.code, 'TEAM_MANAGED_ACCOUNT');
      const staffForwardTry = await req('/ownline/forwarding/targets', { cookie: staffA1Cookie });
      assert.equal(staffForwardTry.status, 403);
      assert.equal(staffForwardTry.data.error.code, 'TEAM_MANAGED_ACCOUNT');
      const staffHoldTry = await req('/ownline/holds', { cookie: staffA1Cookie, body: { numberId: randomUUID() } });
      assert.equal(staffHoldTry.status, 403);
      assert.equal(staffHoldTry.data.error.code, 'TEAM_MANAGED_ACCOUNT');

      // Register single-card OFFICIAL_TEAM line in mock USIMBox targeting Boss A + Team A
      const singleToken = randomBytes(32).toString('hex');
      usimbox.registerLine({
        token: singleToken,
        usimboxOrderId: 'USIM-TEAM-SINGLE-01',
        nonce: 'nonce-team-single-01',
        targetEmail: bossAEmail,
        claimMode: 'OFFICIAL_TEAM',
        teamId: teamAId,
        iccid: '8901260999111100001',
        planLabel: '30分钟语音 + 100条短信 + 300MB美国流量',
        lpaCode: 'LPA:1$rsp.itest$TEAM-SINGLE-01',
        expiresAt: Date.now() + 600_000,
        nativePlanExpiresAt: Date.now() + 28 * DAY,
        ownerEmailMasked: 'b***@team.itest',
      });

      const staffClaimTry = await req('/duplex/usimbox/claim/email-code', {
        cookie: staffA1Cookie, body: { token: singleToken },
      });
      assert.equal(staffClaimTry.status, 403);

      // Boss A claims single card into Team A
      const codeRes = await req('/duplex/usimbox/claim/email-code', {
        cookie: bossACookie, body: { token: singleToken },
      });
      assert.equal(codeRes.status, 201);
      const otp = smtp.latestOtp();

      const previewRes = await req('/duplex/usimbox/claim/preview', {
        cookie: bossACookie, body: { token: singleToken, emailCode: otp },
      });
      assert.equal(previewRes.status, 201);
      assert.equal(previewRes.data.data.claimMode, 'OFFICIAL_TEAM');
      assert.equal(previewRes.data.data.teamId, teamAId);
      assert.equal(previewRes.data.data.pricePoints, 200);

      const confirmRes = await req('/duplex/usimbox/claim/confirm', {
        cookie: bossACookie,
        body: {
          token: singleToken,
          verificationId: previewRes.data.data.verificationId,
          acknowledgedHostingTerms: true,
          pricePoints: 200,
        },
      });
      assert.equal(confirmRes.status, 201);
      singleClaimId = confirmRes.data.data.id;

      // Deliver via background sweep (2 ticks: CONFIRMING -> WRITING -> DELIVERED)
      await db.query('UPDATE duplex_usimbox_hosting_claims SET next_check_at=now()-interval \'1 second\' WHERE id=$1', [singleClaimId]);
      await hosting.runBackgroundSweep();
      await db.query('UPDATE duplex_usimbox_hosting_claims SET next_check_at=now()-interval \'1 second\' WHERE id=$1', [singleClaimId]);
      await hosting.runBackgroundSweep();

      const { rows: [deliveredClaim] } = await db.query<{
        status: string; team_id: string | null; lease_id: string | null; number_id: string | null; paid_until: Date | null;
      }>('SELECT status, team_id, lease_id, number_id, paid_until FROM duplex_usimbox_hosting_claims WHERE id=$1', [singleClaimId]);
      assert.equal(deliveredClaim?.status, 'DELIVERED');
      assert.equal(deliveredClaim?.team_id, teamAId);
      assert.equal(deliveredClaim?.lease_id, null, 'OFFICIAL_TEAM claim must deliver into unassigned pool with lease_id = NULL');
      assert.ok(deliveredClaim?.number_id);
      singleNumberId = deliveredClaim!.number_id!;

      // Boss A has NO personal lease on this line; line shows as UNASSIGNED in Team A pool
      const bossLeases = await req('/ownline/leases', { cookie: bossACookie });
      assert.equal(bossLeases.status, 200);
      assert.equal(bossLeases.data.data.items.length, 0);

      const poolBefore = await req(`/duplex/teams/${teamAId}/numbers`, { cookie: bossACookie });
      assert.equal(poolBefore.status, 200);
      assert.equal(poolBefore.data.data.items.length, 1);
      assert.equal(poolBefore.data.data.items[0].poolState, 'UNASSIGNED');

      // Assign line from Team A pool to Staff A1 -> 0 extra wallet deduction, inherits paid_until
      const { rows: [walletBeforeAssign] } = await db.query<{ available_points: number }>(
        'SELECT available_points FROM point_accounts WHERE user_id=$1', [bossAId]);
      const assignRes = await req(`/duplex/teams/${teamAId}/assignments/assign`, {
        cookie: bossACookie, body: { memberUserId: staffA1UserId, claimIds: [singleClaimId] },
      });
      assert.equal(assignRes.status, 201);
      assert.equal(assignRes.data.data.processed, 1);
      staffA1LeaseId = assignRes.data.data.assigned[0].leaseId;

      const { rows: [walletAfterAssign] } = await db.query<{ available_points: number }>(
        'SELECT available_points FROM point_accounts WHERE user_id=$1', [bossAId]);
      assert.equal(walletAfterAssign!.available_points, walletBeforeAssign!.available_points, 'Assigning team line costs 0 extra points');

      // Base 2U hosted team line: MMS=false, Voice=false; MMS outbound blocked!
      const staffLeases1 = await req('/ownline/leases', { cookie: staffA1Cookie });
      assert.equal(staffLeases1.status, 200);
      assert.equal(staffLeases1.data.data.items.length, 1);
      assert.equal(staffLeases1.data.data.items[0].mmsEnabled, false);
      assert.equal(staffLeases1.data.data.items[0].voiceEnabled, false);

      // Boss A buys +1.5U SIP Voice add-on independently (without MMS)
      const detail1 = await req(`/duplex/usimbox/claims/${singleClaimId}`, { cookie: bossACookie });
      assert.equal(detail1.status, 200);
      const voiceQuote = detail1.data.data.voiceAddonQuotePoints;
      const paidUntilIso = detail1.data.data.paidUntil;
      assert.ok(typeof voiceQuote === 'number' && voiceQuote > 0);

      const buyVoice = await req(`/duplex/usimbox/claims/${singleClaimId}/addons`, {
        cookie: bossACookie, body: { addon: 'VOICE', pricePoints: voiceQuote, paidUntil: paidUntilIso },
      });
      assert.equal(buyVoice.status, 201, buyVoice.text);
      assert.equal(buyVoice.data.data.voiceActive, true);
      assert.equal(buyVoice.data.data.mmsActive, false);

      const staffLeases2 = await req('/ownline/leases', { cookie: staffA1Cookie });
      assert.equal(staffLeases2.data.data.items[0].voiceEnabled, true);
      assert.equal(staffLeases2.data.data.items[0].mmsEnabled, false);

      // Boss A also buys +0.5U MMS add-on -> both active on employee's lease
      const mmsQuote = buyVoice.data.data.mmsAddonQuotePoints;
      assert.ok(typeof mmsQuote === 'number' && mmsQuote > 0);
      const buyMms = await req(`/duplex/usimbox/claims/${singleClaimId}/addons`, {
        cookie: bossACookie, body: { addon: 'MMS', pricePoints: mmsQuote, paidUntil: paidUntilIso },
      });
      assert.equal(buyMms.status, 201, buyMms.text);
      const staffLeases3 = await req('/ownline/leases', { cookie: staffA1Cookie });
      assert.equal(staffLeases3.data.data.items[0].voiceEnabled, true);
      assert.equal(staffLeases3.data.data.items[0].mmsEnabled, true);

      // Boss A renews team claim (+30d with base 200 + mms 50 + voice 150 = 400) -> automatically extends Staff A1's active TEAM_ASSIGN lease!
      const renewRes = await req(`/duplex/usimbox/claims/${singleClaimId}/renew`, {
        cookie: bossACookie, body: { pricePoints: 400, paidUntil: paidUntilIso, includeMms: true, includeVoice: true },
      });
      assert.equal(renewRes.status, 201);
      const newPaidUntil = Date.parse(renewRes.data.data.paidUntil);
      const { rows: [extendedLease] } = await db.query<{ expires_at: Date }>('SELECT expires_at FROM ownline_leases WHERE id=$1', [staffA1LeaseId]);
      assert.equal(extendedLease!.expires_at.getTime(), newPaidUntil, 'Team claim renewal must extend active employee lease');

      // Team Freeze kills Staff A1 session, fails pending outbound, pauses batch job, preserves paid claim!
      const batchJobId = randomUUID();
      await db.query(`INSERT INTO duplex_batch_jobs(id,lease_id,user_id,kind,status,interval_sec,total_count)
        VALUES($1,$2,$3,'BROADCAST','RUNNING',3,1)`, [batchJobId, staffA1LeaseId, staffA1UserId]);
      const { rows: [singleNumRow] } = await db.query<{ phone_number: string }>('SELECT phone_number FROM phone_numbers WHERE id=$1', [singleNumberId]);
      const pendingOutId = randomUUID();
      await db.query(`INSERT INTO duplex_outbound_messages(id,lease_id,user_id,number_id,connection_id,sender_number,recipient,content,idempotency_key,status)
        VALUES($1,$2,$3,$4,$5,$6,'+14155550199','Pending before freeze',$7,'PENDING')`,
      [pendingOutId, staffA1LeaseId, staffA1UserId, singleNumberId, hostingConnId, singleNumRow!.phone_number, `itest-freeze-${pendingOutId}`]);

      const freezeRes = await req(`/duplex/teams/${teamAId}/freeze`, {
        cookie: bossACookie, body: { reason: 'Security review' },
      });
      assert.equal(freezeRes.status, 201);
      assert.equal(freezeRes.data.data.status, 'SUSPENDED');

      const staffMeAfterFreeze = await req('/auth/me', { cookie: staffA1Cookie });
      assert.equal(staffMeAfterFreeze.status, 401, 'Freezing team must immediately invalidate employee sessions');

      const staffLoginFrozen = await req('/auth/login', {
        body: { email: 'staff-a1@alpha.local', password: 'Password123' },
      });
      assert.equal(staffLoginFrozen.status, 403);
      assert.equal(staffLoginFrozen.data.error.code, 'TEAM_SUSPENDED');

      const { rows: [jobAfterFreeze] } = await db.query<{ status: string }>('SELECT status FROM duplex_batch_jobs WHERE id=$1', [batchJobId]);
      const { rows: [outAfterFreeze] } = await db.query<{ status: string; error_code: string }>(
        'SELECT status, error_code FROM duplex_outbound_messages WHERE id=$1', [pendingOutId]);
      const { rows: [claimAfterFreeze] } = await db.query<{ status: string }>(
        'SELECT status FROM duplex_usimbox_hosting_claims WHERE id=$1', [singleClaimId]);
      assert.equal(jobAfterFreeze?.status, 'PAUSED');
      assert.equal(outAfterFreeze?.status, 'FAILED');
      assert.equal(outAfterFreeze?.error_code, 'TEAM_SUSPENDED');
      assert.equal(claimAfterFreeze?.status, 'DELIVERED', 'Freezing team must NOT delete paid hosting claims');

      // Unfreeze Team A and re-issue Staff A1 & A2 sessions (freeze killed ALL team members' sessions)
      const staff2MeAfterFreeze = await req('/auth/me', { cookie: staffA2Cookie });
      assert.equal(staff2MeAfterFreeze.status, 401, 'Freezing team must invalidate Staff A2 session too');
      const unfreezeRes = await req(`/duplex/teams/${teamAId}/unfreeze`, {
        cookie: bossACookie, body: { reason: 'Review cleared' },
      });
      assert.equal(unfreezeRes.status, 201);
      staffA1Cookie = await issueSessionCookie(db, env, 'staff-a1@alpha.local');
      staffA2Cookie = await issueSessionCookie(db, env, 'staff-a2@alpha.local');
    });

    await test('T14 + T13 + T19 + T20: A->B SIP gate PENDING_SIP_REVOKE (anti-bypass), zero default history leakage, boss metadata-only privacy, scoped handover + OTP exclusion & immediate revocation', async () => {
      // Seed messages on Staff A1's lease BEFORE reassignment:
      // 1) Business IN from +14155550191
      // 2) Business OUT to +14155550191
      // 3) Unselected business IN from +14155550192
      // 4) English OTP IN from +14155550191
      // 5) Chinese OTP IN from +14155550191
      // 6) Password reset link IN from +14155550191
      // 7) Short-code 22000 alert IN
      // Backdate Staff A1's lease start by 2 minutes so seeded messages at (now - 60s) sit strictly inside [starts_at, clock_timestamp()) even after lockDownLease truncates ends_at!
      await db.query(`UPDATE ownline_leases SET started_at = started_at - interval '2 minutes' WHERE id=$1`, [staffA1LeaseId]);
      await db.query(`UPDATE ownline_lease_periods SET starts_at = starts_at - interval '2 minutes', days = LEAST(365, days + 1)
        WHERE id = (SELECT id FROM ownline_lease_periods WHERE lease_id=$1 ORDER BY starts_at ASC LIMIT 1)`, [staffA1LeaseId]);
      const { rows: [leaseRow] } = await db.query<{ started_at: Date; phone_number: string; agent_id: string; external_number_id: string }>(
        `SELECT l.started_at, n.phone_number, a.agent_id, b.external_number_id
           FROM ownline_leases l
           JOIN phone_numbers n ON n.id=l.number_id
           JOIN upstream_accounts a ON a.id=n.upstream_account_id
           JOIN provider_resource_bindings b ON b.number_id=n.id AND b.provider=a.provider
           WHERE l.id=$1`, [staffA1LeaseId]);
      const msgTime = new Date(Date.now() - 60_000);
      const inboundSeeds = [
        { sender: '+14155550191', body: 'Hi, invoice #9921 for $450 is ready for pickup tomorrow.' },
        { sender: '+14155550192', body: 'Unselected vendor message about warehouse B.' },
        { sender: '+14155550191', body: 'Your verification code is 849201. Do not share this code.' },
        { sender: '+14155550191', body: '【测试平台】您的登录验证码是 654321，5分钟内有效。' },
        { sender: '+14155550191', body: 'Click here to reset your password: https://example.test/reset?t=secret' },
        { sender: '+14155550191', body: 'Your code is 482910' },
        { sender: '+14155550191', body: 'Your PIN is 773311' },
        { sender: '+14155550191', body: 'Your temporary password is Xk9#mP2q' },
        { sender: '+14155550191', body: 'New device signed in from Seattle' },
        { sender: '+18005551234', body: 'Automated account notice from toll-free support' },
        { sender: '22000', body: '22000 Security Alert: Sign-in code 112233' },
      ];
      await db.transaction(async client => {
        for (let i = 0; i < inboundSeeds.length; i++) {
          const s = inboundSeeds[i]!;
          const at = new Date(msgTime.getTime() + i * 1000);
          const extMsgId = `team-itest-msg:${staffA1LeaseId}:${i}`;
          await client.query(
            `INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,
                external_number_id,external_project_id,connection_id,owner_agent_id,number_id,processing_status,
                normalized_payload,received_at,ingested_at)
              VALUES($1,$2,$3,$4,NULL,$5,$6,$7,'CONNECTION_IMPORTED',$8::jsonb,$9,$9)`,
            [env.pcProvider, extMsgId, hostingConnId, leaseRow!.external_number_id, hostingConnId, leaseRow!.agent_id, singleNumberId,
              JSON.stringify({
                sender: s.sender, content: s.body, occurredAt: at.toISOString(),
                connectionId: hostingConnId, ownerAgentId: leaseRow!.agent_id,
                upstreamAccountId: hostingConnId, phoneNumber: leaseRow!.phone_number,
              }), at],
          );
          const delivered = await delivery.deliver(client, {
            provider: env.pcProvider,
            externalMessageId: extMsgId,
            connectionId: hostingConnId,
            numberId: singleNumberId,
            occurredAt: at.toISOString(),
            sender: s.sender,
            body: s.body,
          });
          assert.equal(delivered?.outcome, 'DELIVERED', `Seed message #${i} must deliver to Staff A1 lease`);
        }
      });
      await db.query(`INSERT INTO duplex_outbound_messages(lease_id,user_id,number_id,connection_id,sender_number,recipient,content,idempotency_key,status,created_at)
        VALUES($1,$2,$3,$4,$5,'+14155550191','Confirmed, we will pick up at 2 PM.',$6,'DELIVERED',$7)`,
      [staffA1LeaseId, staffA1UserId, singleNumberId, hostingConnId, leaseRow!.phone_number, `itest-out-1-${randomUUID()}`, new Date(msgTime.getTime() + 10_000)]);

      // Simulate an in-flight SUBMITTING outbound message + unrevoked SIP on Staff A1's lease so reassignment MUST enter PENDING_SIP_REVOKE!
      const inFlightId = randomUUID();
      await db.query(`INSERT INTO duplex_outbound_messages(id,lease_id,user_id,number_id,connection_id,sender_number,recipient,content,idempotency_key,status)
        VALUES($1,$2,$3,$4,$5,$6,'+14155550191','In-flight carrier submit',$7,'SUBMITTING')`,
      [inFlightId, staffA1LeaseId, staffA1UserId, singleNumberId, hostingConnId, leaseRow!.phone_number, `itest-sub-${inFlightId}`]);
      await db.query(`UPDATE ownline_leases SET sip_revoked_at=NULL, sip_revoke_outcome=NULL WHERE id=$1`, [staffA1LeaseId]);

      const reassignRes = await req(`/duplex/teams/${teamAId}/assignments/reassign`, {
        cookie: bossACookie,
        body: { claimId: singleClaimId, toMemberUserId: staffA2UserId, reason: 'Employee A offboarded' },
      });
      assert.equal(reassignRes.status, 201);
      assert.equal(reassignRes.data.data.status, 'PENDING_SIP_REVOKE', 'In-flight outbound/SIP must block immediate handoff into PENDING_SIP_REVOKE');
      assert.equal(reassignRes.data.data.toLeaseId, null);
      const reassignmentId = reassignRes.data.data.reassignmentId as string;

      // Anti-bypass: Boss A cannot bypass PENDING_SIP_REVOKE via /assignments/assign!
      const bypassTry = await req(`/duplex/teams/${teamAId}/assignments/assign`, {
        cookie: bossACookie, body: { memberUserId: staffA2UserId, claimIds: [singleClaimId] },
      });
      assert.equal(bypassTry.status, 201);
      assert.equal(bypassTry.data.data.processed, 0, 'Assign must NOT bypass PENDING_SIP_REVOKE');
      assert.equal(bypassTry.data.data.skipped.length, 1);

      // Staff A2 still has ZERO leases while PENDING_SIP_REVOKE
      const staff2DuringGate = await req('/ownline/leases', { cookie: staffA2Cookie });
      assert.equal(staff2DuringGate.data.data.items.length, 0);

      // Complete in-flight outbound + confirm SIP revocation -> complete reassignment cleanly
      await db.query(`UPDATE duplex_outbound_messages SET status='SENT' WHERE id=$1`, [inFlightId]);
      await db.query(`UPDATE ownline_leases SET sip_revoked_at=clock_timestamp() WHERE id=$1`, [staffA1LeaseId]);

      const completeRes = await req(`/duplex/teams/${teamAId}/reassignments/${reassignmentId}/complete`, {
        cookie: bossACookie, body: {},
      });
      assert.equal(completeRes.status, 201);
      assert.equal(completeRes.data.data.status, 'COMPLETED');
      staffA2LeaseId = completeRes.data.data.toLeaseId;
      assert.ok(staffA2LeaseId && staffA2LeaseId !== staffA1LeaseId, 'Reassignment must create a brand-new lease ID for Staff A2');

      // Staff A1's historical lease MUST retain user_id = staffA1UserId (never mutated in place!)
      const { rows: [oldLeaseCheck] } = await db.query<{ user_id: string; status: string }>(
        'SELECT user_id, status FROM ownline_leases WHERE id=$1', [staffA1LeaseId]);
      assert.equal(oldLeaseCheck?.user_id, staffA1UserId);
      assert.equal(oldLeaseCheck?.status, 'RELEASED');

      // T13: Default history isolation — Staff A2 sees ZERO messages from Staff A1 & ZERO handovers
      const staff2Msgs = await req(`/ownline/leases/${staffA2LeaseId}/messages`, { cookie: staffA2Cookie });
      assert.equal(staff2Msgs.status, 200);
      assert.equal(staff2Msgs.data.data.items.length, 0, 'Staff A2 must see zero prior history by default');

      const staff2Handovers0 = await req(`/duplex/leases/${staffA2LeaseId}/handovers`, { cookie: staffA2Cookie });
      assert.equal(staff2Handovers0.status, 200);
      assert.equal(staff2Handovers0.data.data.items.length, 0);

      // T20: Boss metadata-only selector exposes ONLY regular US E.164 peers + counts, ZERO bodies & ZERO short codes
      const bossClaimLeases = await req(`/duplex/teams/${teamAId}/claims/${singleClaimId}/leases`, { cookie: bossACookie });
      assert.equal(bossClaimLeases.status, 200);
      const rawBossLeasesJson = JSON.stringify(bossClaimLeases.data);
      assert.ok(rawBossLeasesJson.includes('+14155550191'));
      assert.ok(rawBossLeasesJson.includes('+14155550192'));
      for (const secretText of ['invoice #9921', '849201', '654321', '482910', 'Xk9#mP2q', 'reset your password', '22000', '+18005551234', 'warehouse B']) {
        assert.ok(!rawBossLeasesJson.includes(secretText), `Boss lease selector MUST NOT leak "${secretText}"`);
      }

      // T19: Boss creates scoped read-only handover grant for +14155550191 only
      const grantRes = await req(`/duplex/teams/${teamAId}/handovers`, {
        cookie: bossACookie,
        body: {
          claimId: singleClaimId,
          sourceLeaseId: staffA1LeaseId,
          targetLeaseId: staffA2LeaseId,
          scopeFrom: new Date(msgTime.getTime() - 5000).toISOString(),
          scopeTo: new Date(msgTime.getTime() + 60_000).toISOString(),
          allowedPeers: ['+14155550191'],
          expiresInDays: 14,
          reason: 'Customer account handover to Bob',
        },
      });
      assert.equal(grantRes.status, 201);
      const grantId = grantRes.data.data.id as string;

      // Staff A2 reads authorized handover messages
      const staff2Handovers1 = await req(`/duplex/leases/${staffA2LeaseId}/handovers`, { cookie: staffA2Cookie });
      assert.equal(staff2Handovers1.status, 200);
      assert.equal(staff2Handovers1.data.data.items.length, 1);

      const handoverMsgs = await req(`/duplex/leases/${staffA2LeaseId}/handovers/${grantId}/messages`, { cookie: staffA2Cookie });
      assert.equal(handoverMsgs.status, 200);
      const returnedItems = handoverMsgs.data.data.items as Array<{ peer: string; direction: string; text: string }>;
      // Only the 2 regular business messages with +14155550191 (excludes +14155550192, excludes OTPs, excludes reset link, excludes 22000!)
      assert.equal(returnedItems.length, 2, `Expected exactly 2 business messages, got ${JSON.stringify(returnedItems)}`);
      assert.ok(returnedItems.some(m => m.direction === 'IN' && m.text.includes('invoice #9921')));
      assert.ok(returnedItems.some(m => m.direction === 'OUT' && m.text.includes('pick up at 2 PM')));
      assert.ok(handoverMsgs.data.data.excludedSensitiveCount >= 7, 'Must report all excluded OTP/PIN/temp-password/login-alert messages');

      const rawReturned = JSON.stringify(returnedItems);
      for (const forbidden of ['849201', '654321', '482910', '773311', 'Xk9#mP2q', 'New device', 'toll-free support', 'reset your password', '22000', 'warehouse B']) {
        assert.ok(!rawReturned.includes(forbidden), `Handover messages MUST exclude "${forbidden}"`);
      }

      // Requesting unauthorized peer returns 404
      const badPeer = await req(`/duplex/leases/${staffA2LeaseId}/handovers/${grantId}/messages?peer=%2B14155550192`, { cookie: staffA2Cookie });
      assert.equal(badPeer.status, 404);

      // Boss A & Boss B cannot read employee's handover message endpoint directly (only target employee owns lease)
      const bossReadTry = await req(`/duplex/leases/${staffA2LeaseId}/handovers/${grantId}/messages`, { cookie: bossACookie });
      assert.equal(bossReadTry.status, 404);

      // Audit log recorded HANDOVER_READ with counts and ZERO message text
      const auditRes = await req(`/duplex/teams/${teamAId}/audit`, { cookie: bossACookie });
      assert.equal(auditRes.status, 200);
      const readAudit = (auditRes.data.data.items as Array<{ action: string; metadata: Record<string, unknown> }>)
        .find(a => a.action === 'HANDOVER_READ');
      assert.ok(readAudit, 'HANDOVER_READ audit entry must exist');
      assert.equal(readAudit.metadata.returnedCount, 2);
      assert.ok(!JSON.stringify(readAudit).includes('invoice #9921'), 'Audit log must NEVER store SMS body text');

      // Revoking handover immediately blocks Staff A2
      const revokeGrant = await req(`/duplex/teams/${teamAId}/handovers/${grantId}/revoke`, {
        cookie: bossACookie, body: { reason: 'Handover completed' },
      });
      assert.equal(revokeGrant.status, 201);
      const afterRevoke = await req(`/duplex/leases/${staffA2LeaseId}/handovers/${grantId}/messages`, { cookie: staffA2Cookie });
      assert.equal(afterRevoke.status, 404, 'Revoked handover must immediately fail with 404');

      // Sanity check background worker sweep helper runs cleanly
      await teamService.completeDueReassignments();
    });

    await test('T12: Phase 2B batch cloud import (20 cards: 17 delivered + 3 explicit fail -> exact 34U settled, 6U refunded, batch assign to staff)', async () => {
      // Create a staff member in Team B so Boss B runs the 20-card batch on the same shared USIMBOX_HOSTING pool
      const staffBRes = await req(`/duplex/teams/${teamBId}/members`, {
        cookie: bossBCookie,
        body: { loginId: 'staff-b1@beta.local', displayName: 'Carol B1', password: 'Password789', label: 'BatchOps' },
      });
      assert.equal(staffBRes.status, 201);
      const staffB1UserId = staffBRes.data.data.userId as string;

      const batchToken = randomBytes(32).toString('hex');
      const usimboxBatchId = 'USIM-BATCH-2026-01';
      const batchItems: MockTeamLine[] = [];
      for (let i = 1; i <= 20; i++) {
        const pad = String(i).padStart(2, '0');
        batchItems.push({
          token: randomBytes(32).toString('hex'),
          usimboxOrderId: `USIM-B20-CARD-${pad}`,
          nonce: `nonce-b20-card-${pad}`,
          targetEmail: bossBEmail,
          claimMode: 'OFFICIAL_TEAM',
          teamId: teamBId,
          iccid: `89012609992222000${pad}`,
          planLabel: '30分钟语音 + 100条短信 + 100MB美国流量',
          lpaCode: `LPA:1$rsp.itest$BATCH20-CARD-${pad}`,
          expiresAt: Date.now() + 900_000,
          nativePlanExpiresAt: Date.now() + 28 * DAY,
          ownerEmailMasked: 'b***@team.itest',
          ...(i === 17 ? { failRedeemOnceRetryable: 'SIMFLOW_UPSTREAM_503' } : {}),
          ...(i > 17 ? { failRedeemCode: 'LINE_LOCK_EXPIRED' } : {}),
        });
      }
      usimbox.registerBatch({
        batchToken,
        batchId: usimboxBatchId,
        teamId: teamBId,
        targetEmail: bossBEmail,
        ownerEmailMasked: 'b***@team.itest',
        expiresAt: Date.now() + 900_000,
        items: batchItems,
      });

      const { rows: [walletBefore] } = await db.query<{ available_points: number; frozen_points: number }>(
        'SELECT available_points, frozen_points FROM point_accounts WHERE user_id=$1', [bossBId]);
      assert.equal(walletBefore!.frozen_points, 0);

      // Step 1: Send 6-digit email verification code
      const sendCodeRes = await req(`/duplex/teams/${teamBId}/hosting/batch/email-code`, {
        cookie: bossBCookie, body: { batchToken },
      });
      assert.equal(sendCodeRes.status, 201, sendCodeRes.text);
      const otp = smtp.latestOtp();

      // Step 2: Preview batch -> 20 eligible, 4000 pts total
      const previewRes = await req(`/duplex/teams/${teamBId}/hosting/batch/preview`, {
        cookie: bossBCookie, body: { batchToken, emailCode: otp },
      });
      assert.equal(previewRes.status, 201, previewRes.text);
      assert.equal(previewRes.data.data.eligibleCount, 20);
      assert.equal(previewRes.data.data.unitPricePoints, 200);
      assert.equal(previewRes.data.data.totalPricePoints, 4000);
      assert.equal(previewRes.data.data.canAfford, true);

      // Step 3: Confirm batch -> reserves 4000 points across 20 independent claims
      const confirmRes = await req(`/duplex/teams/${teamBId}/hosting/batch/confirm`, {
        cookie: bossBCookie,
        body: {
          batchToken,
          verificationId: previewRes.data.data.verificationId,
          unitPricePoints: 200,
          expectedEligibleCount: 20,
          acknowledgedHostingTerms: true,
          acknowledgedPartialSuccess: true,
        },
      });
      assert.equal(confirmRes.status, 201, confirmRes.text);
      const batchId = confirmRes.data.data.id as string;
      assert.equal(confirmRes.data.data.totalRequested, 20);
      assert.equal(confirmRes.data.data.status, 'PROCESSING');

      const { rows: [walletReserved] } = await db.query<{ available_points: number; frozen_points: number }>(
        'SELECT available_points, frozen_points FROM point_accounts WHERE user_id=$1', [bossBId]);
      assert.equal(walletReserved!.available_points, walletBefore!.available_points - 4000);
      assert.equal(walletReserved!.frozen_points, 4000);

      // Sweep 1: submitBatch() redeems 16 OK -> WRITING, card #17 retryable 503 -> STAYS CONFIRMING, 3 terminal -> FAILED & voided!
      await db.query('UPDATE duplex_usimbox_hosting_claims SET next_check_at=now()-interval \'1 second\' WHERE batch_id=$1', [batchId]);
      await hosting.runBackgroundSweep();
      const { rows: [card17AfterSweep1] } = await db.query<{ status: string }>(
        `SELECT status FROM duplex_usimbox_hosting_claims WHERE batch_id=$1 AND line_ref='USIM-B20-CARD-17'`,
        [batchId],
      );
      assert.equal(card17AfterSweep1?.status, 'CONFIRMING', 'Transient retryable batch-redeem failure MUST stay CONFIRMING, not failWrite');
      // Sweep 2: delivers cards #1-#16 AND retries card #17 -> WRITING!
      await db.query('UPDATE duplex_usimbox_hosting_claims SET next_check_at=now()-interval \'1 second\' WHERE batch_id=$1', [batchId]);
      await hosting.runBackgroundSweep();
      // Sweep 3: delivers card #17 -> DELIVERED!
      await db.query('UPDATE duplex_usimbox_hosting_claims SET next_check_at=now()-interval \'1 second\' WHERE batch_id=$1', [batchId]);
      await hosting.runBackgroundSweep();

      const detailRes = await req(`/duplex/teams/${teamBId}/hosting/batches/${batchId}`, { cookie: bossBCookie });
      assert.equal(detailRes.status, 200, detailRes.text);
      const detail = detailRes.data.data;
      assert.equal(detail.status, 'PARTIAL');
      assert.equal(detail.counts.delivered, 17);
      assert.equal(detail.counts.failed, 3);
      assert.equal(detail.counts.processing, 0);
      assert.equal(detail.counts.reconciling, 0);
      assert.equal(detail.settledPoints, 3400, '17 delivered cards * 200 points = 3400 (34U)');

      // Exact money-safety assertion: 3400 captured, 600 refunded, 0 frozen!
      const { rows: [walletFinal] } = await db.query<{ available_points: number; frozen_points: number }>(
        'SELECT available_points, frozen_points FROM point_accounts WHERE user_id=$1', [bossBId]);
      assert.equal(walletFinal!.available_points, walletBefore!.available_points - 3400, '3 failed cards (600 pts) must be refunded');
      assert.equal(walletFinal!.frozen_points, 0, 'Zero frozen points may remain after batch settlement');

      // All 17 delivered claims sit in Team B's unassigned pool (lease_id IS NULL) and can be batch-assigned to Staff B1 at 0 cost
      const deliveredClaimIds = (detail.items as Array<{ id: string; status: string; leaseId: string | null }>)
        .filter(it => it.status === 'DELIVERED')
        .map(it => {
          assert.equal(it.leaseId, null);
          return it.id;
        });
      assert.equal(deliveredClaimIds.length, 17);

      const bulkAssign = await req(`/duplex/teams/${teamBId}/assignments/assign`, {
        cookie: bossBCookie, body: { memberUserId: staffB1UserId, claimIds: deliveredClaimIds },
      });
      assert.equal(bulkAssign.status, 201, bulkAssign.text);
      assert.equal(bulkAssign.data.data.processed, 17);

      // Cross-team isolation verification: Boss A cannot inspect Boss B's batch or numbers
      const crossBatch = await req(`/duplex/teams/${teamBId}/hosting/batches/${batchId}`, { cookie: bossACookie });
      assert.equal(crossBatch.status, 404);

      const { rows: [walletAfterBulkAssign] } = await db.query<{ available_points: number }>(
        'SELECT available_points FROM point_accounts WHERE user_id=$1', [bossBId]);
      assert.equal(walletAfterBulkAssign!.available_points, walletFinal!.available_points);
    });
  } finally {
    await app.close();
    await usimbox.close();
    await smtp.close();
  }
}
