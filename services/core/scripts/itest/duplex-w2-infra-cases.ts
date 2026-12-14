import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { test } from 'node:test';
import {
  ownlineAdminInsightsUsersSchema,
  ownlineAdminUserDetailSchema,
  ownlineAppAnalyticsReportSchema,
  ownlineCardCharge,
  type OwnlineCardFee,
} from '@westripa/contracts/ownline';
import { Database } from '../../src/database.js';
import { Environment, SITE_DEFAULTS, validateDeployment, type DeploymentValidationValues } from '../../src/environment.js';
import { ApiFailure } from '../../src/http.js';
import { reserveOrderNumber } from '../../src/order-numbers.js';
import { signStripePayload, StripeProvider } from '../../src/payment/stripe.js';
import { creditPoints, lockPointAccount, reserveOrderPoints, settleOrderPoints } from '../../src/points-wallet.js';
import { RegistrationEmail } from '../../src/registration-email.js';
import { signTc3Request, TencentSesSender } from '../../src/tencent-ses.js';
import { DUPLEX_STRIPE_SERVICE_NAME, OWNLINE_STRIPE_SERVICE_NAME } from '../../src/ownline/recharge.js';
import { OwnlineDelivery } from '../../src/ownline/delivery.js';
import { DuplexOutboundService } from '../../src/duplex/outbound.js';
import { familyContext } from './family-context.js';
import { openOwnlineTestServer, ownlineHostFetch } from './ownline-test-server.js';

const DAY = 86_400_000;
const STRIPE_SECRET = 'sk_test_w2ItestOnlyNotARealKey000000';
const STRIPE_WEBHOOK_SECRET = 'whsec_w2ItestOnlyNotARealSecret000000';
const TURNSTILE_SITE_KEY = '1x00000000000000000000AA';
const TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';
const RECHARGE_RULES = {
  enabled: true,
  dailyMinor: null,
  currency: 'USD',
  fractionDigits: 2,
  minimumMinor: 100,
  maximumMinor: 100_000,
  presetsMinor: [1000, 2000, 3000],
  exchangeAmountMinor: 100,
  exchangePoints: 100,
};

function makeDuplexEnv(base: Environment, overrides: Record<string, string | undefined> = {}): Environment {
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
  const server = createServer(socket => {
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

function extractSixDigitCode(rawMime: string): string {
  for (const match of rawMime.matchAll(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/gi)) {
    const decoded = Buffer.from(match[1]!, 'base64').toString('utf8');
    const code = decoded.match(/\b(\d{6})\b/);
    if (code) return code[1]!;
  }
  const normalized = rawMime.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const direct = normalized.match(/\b(\d{6})\b/);
  if (direct) return direct[1]!;
  for (const part of rawMime.split(/\r?\n\r?\n/)) {
    const compact = part.replace(/\s+/g, '');
    if (compact.length >= 16 && /^[A-Za-z0-9+/=]+$/.test(compact)) {
      const decoded = Buffer.from(compact, 'base64').toString('utf8');
      const code = decoded.match(/\b(\d{6})\b/);
      if (code) return code[1]!;
    }
  }
  throw new Error(`Could not extract 6-digit code from MIME message:\n${rawMime.slice(0, 400)}`);
}

async function apiJson(
  base: string,
  path: string,
  options: { method?: string; cookie?: string; origin?: string; headers?: Record<string, string>; body?: unknown; idempotencyKey?: string } = {},
) {
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.origin) headers.Origin = options.origin;
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await ownlineHostFetch(`${base}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  let body: Record<string, unknown> | null = null;
  if (text) {
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* plain text */ }
  }
  return { status: response.status, headers: response.headers, body, text };
}

function cookiePair(headers: Headers, cookieName: string): string {
  for (const raw of headers.getSetCookie()) {
    const pair = raw.split(';', 1)[0]!;
    if (pair.startsWith(`${cookieName}=`) && pair.slice(cookieName.length + 1).length >= 16) return pair;
  }
  throw new Error(`Expected ${cookieName} Set-Cookie header`);
}

type StripeSessionStub = {
  id: string;
  object: 'checkout.session';
  status: 'open' | 'complete' | 'expired';
  payment_status: 'paid' | 'unpaid';
  amount_total: number;
  currency: string;
  client_reference_id: string;
  metadata: Record<string, string>;
  payment_intent: string | null;
  url: string;
  expires_at: number;
  mode: 'payment';
  livemode: false;
};

function installExternalFetchStubs() {
  const originalFetch = globalThis.fetch;
  const sesRequests: Array<{ url: string; headers: Headers; payload: Record<string, unknown> }> = [];
  const turnstileRequests: Array<{ secret: string; response: string }> = [];
  const stripeCalls: Array<{ method: string; path: string; body: URLSearchParams | null; idempotencyKey: string | null }> = [];
  const stripeSessions = new Map<string, StripeSessionStub>();
  let turnstileAccept = true;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

    if (url.hostname === 'ses.ap-hongkong.tencentcloudapi.com') {
      const headers = new Headers(init?.headers);
      const rawBody = typeof init?.body === 'string' ? init.body : '';
      const payload = rawBody ? JSON.parse(rawBody) as Record<string, unknown> : {};
      sesRequests.push({ url: url.href, headers, payload });
      const dest = (payload.Destination as string[] | undefined)?.[0] ?? '';
      if (dest.startsWith('ses-err@')) {
        return new Response(JSON.stringify({
          Response: { RequestId: 'req-err-1', Error: { Code: 'FailedOperation.FrequencyLimit', Message: 'rate limit' } },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        Response: { MessageId: `ses-msg-${randomUUID()}`, RequestId: `ses-req-${randomUUID()}` },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    if (url.hostname === 'challenges.cloudflare.com' && url.pathname === '/turnstile/v0/siteverify') {
      const params = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init?.body ?? ''));
      turnstileRequests.push({ secret: params.get('secret') ?? '', response: params.get('response') ?? '' });
      return new Response(JSON.stringify({
        success: turnstileAccept && params.get('response') === 'valid-turnstile-token',
        'error-codes': turnstileAccept ? [] : ['invalid-input-response'],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    if (url.hostname === 'api.stripe.com') {
      const headers = new Headers(init?.headers);
      const body = init?.body instanceof URLSearchParams ? init.body : null;
      const method = init?.method ?? 'GET';
      stripeCalls.push({ method, path: url.pathname, body, idempotencyKey: headers.get('idempotency-key') });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

      if (method === 'POST' && url.pathname === '/v1/checkout/sessions') {
        const id = `cs_test_${randomUUID().replaceAll('-', '')}`;
        let total = 0;
        for (let i = 0; body!.has(`line_items[${i}][quantity]`); i++) {
          total += Number(body!.get(`line_items[${i}][price_data][unit_amount]`)) * Number(body!.get(`line_items[${i}][quantity]`));
        }
        const session: StripeSessionStub = {
          id,
          object: 'checkout.session',
          status: 'open',
          payment_status: 'unpaid',
          amount_total: total,
          currency: body!.get('line_items[0][price_data][currency]')!,
          client_reference_id: body!.get('client_reference_id')!,
          metadata: {
            ownline_order_number: body!.get('metadata[ownline_order_number]')!,
            ownline_order_id: body!.get('metadata[ownline_order_id]')!,
          },
          payment_intent: null,
          url: `https://checkout.stripe.com/c/pay/${id}`,
          expires_at: Number(body!.get('expires_at')),
          mode: 'payment',
          livemode: false,
        };
        stripeSessions.set(id, session);
        return json(session);
      }
      const expireMatch = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(url.pathname);
      if (expireMatch && method === 'POST') {
        const session = stripeSessions.get(expireMatch[1]!);
        if (!session) return json({ error: { code: 'resource_missing' } }, 404);
        session.status = 'expired';
        return json(session);
      }
      const oneMatch = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(url.pathname);
      if (oneMatch) {
        const session = stripeSessions.get(oneMatch[1]!);
        return session ? json(session) : json({ error: { code: 'resource_missing' } }, 404);
      }
      if (url.pathname === '/v1/checkout/sessions') {
        const pi = url.searchParams.get('payment_intent');
        return json({ object: 'list', data: [...stripeSessions.values()].filter(s => s.payment_intent === pi).slice(0, 1) });
      }
      return json({ error: { type: 'invalid_request_error' } }, 404);
    }

    return originalFetch(input, init);
  }) as typeof fetch;

  const paySession = (sessionId: string) => {
    const session = stripeSessions.get(sessionId)!;
    session.status = 'complete';
    session.payment_status = 'paid';
    session.payment_intent = `pi_${randomUUID().replaceAll('-', '')}`;
    return { ...session };
  };

  return {
    sesRequests,
    turnstileRequests,
    stripeCalls,
    stripeSessions,
    paySession,
    setTurnstileAccept: (ok: boolean) => { turnstileAccept = ok; },
    restore: () => { globalThis.fetch = originalFetch; },
  };
}

function stripeEventBody(type: string, object: unknown) {
  return JSON.stringify({
    id: `evt_${randomUUID().replaceAll('-', '')}`,
    object: 'event',
    type,
    livemode: false,
    created: Math.floor(Date.now() / 1000),
    api_version: '2026-11-18.endive',
    data: { object },
  });
}

async function createFundedBuyer(db: Database, label: string, points = 5000) {
  const id = randomUUID();
  const email = `w2-${label}-${id.slice(0, 8)}@duplex.test`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name) VALUES($1,$2,'itest-no-login',$3)`, [id, email, `W2 ${label}`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [id]);
    if (points > 0) {
      await creditPoints(client, await lockPointAccount(client, id), {
        points,
        type: 'SEED_CREDIT',
        businessId: `w2-funding:${id}`,
        description: 'W2 integration funding',
      });
    }
  });
  return { id, email };
}

export async function runDuplexW2InfraTests(db: Database, base: Environment): Promise<void> {
  if (base.siteId !== 'duplex') return;
  const family = familyContext(base);
  const stubs = installExternalFetchStubs();

  try {
    // ------------------------------------------------------------------ W2-1: SMTP fallback, Tencent SES TC3, Anti-abuse, Turnstile
    await test('W2-1 (SMTP fallback): SMTP transport sends 6-digit verification code and /auth/register validates it', async () => {
      const smtp = await openMockSmtpServer();
      const env = makeDuplexEnv(base, {
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(smtp.port),
        SMTP_SECURE: 'false',
        SMTP_FROM: 'noreply@duplex.test',
      });
      const server = await openOwnlineTestServer(db, env, {});
      try {
        const origin = env.values.WEB_ORIGIN;
        const reqRes = await apiJson(server.base, '/auth/register/email-code', { origin });
        assert.equal(reqRes.status, 200);
        assert.deepEqual(reqRes.body?.data, { required: true });

        const email = `w2-smtp-${randomUUID().slice(0, 8)}@duplex.test`;
        const missingCode = await apiJson(server.base, '/auth/register', {
          method: 'POST', origin, body: { email, password: 'W2-Test-Password1!', displayName: 'SMTP Buyer' },
        });
        assert.equal(missingCode.status, 400);
        assert.equal((missingCode.body?.error as { code?: string })?.code, 'EMAIL_CODE_REQUIRED');

        const sendCode = await apiJson(server.base, '/auth/register/email-code', {
          method: 'POST', origin, body: { email },
        });
        assert.equal(sendCode.status, 201, sendCode.text);
        assert.equal(smtp.messages.length, 1);
        const code = extractSixDigitCode(smtp.messages[0]!);

        const reg = await apiJson(server.base, '/auth/register', {
          method: 'POST', origin, body: { email, password: 'W2-Test-Password1!', displayName: 'SMTP Buyer', emailCode: code },
        });
        assert.equal(reg.status, 201, reg.text);
        assert.equal((reg.body?.data as { email?: string })?.email, email);
      } finally {
        await server.close();
        await smtp.close();
      }
    });

    await test('W2-1 (Tencent SES TC3-HMAC-SHA256 & precedence): SES overrides SMTP and signs requests accurately', async () => {
      const beforeSesCount = stubs.sesRequests.length;
      const sesEnv = makeDuplexEnv(base, {
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: '1',
        SMTP_FROM: 'smtp-fallback@duplex.test',
        TENCENT_SES_SECRET_ID: 'AKID_ITEST_SECRET_ID',
        TENCENT_SES_SECRET_KEY: 'ITEST_SECRET_KEY_VALUE',
        TENCENT_SES_FROM: 'verify@duplex.test',
        TENCENT_SES_TEMPLATE_ID: '99001',
        TENCENT_SES_REGION: 'ap-hongkong',
      });
      const regEmail = new RegistrationEmail(db, sesEnv);
      assert.equal(regEmail.required, true);
      const target = `w2-ses-${randomUUID().slice(0, 8)}@duplex.test`;
      const result = await regEmail.send(target);
      assert.equal(result.sent, true);
      assert.equal(stubs.sesRequests.length, beforeSesCount + 1);

      const req = stubs.sesRequests.at(-1)!;
      assert.equal(req.url, 'https://ses.ap-hongkong.tencentcloudapi.com/');
      assert.equal(req.headers.get('x-tc-action'), 'SendEmail');
      assert.equal(req.headers.get('x-tc-version'), '2020-10-02');
      assert.equal(req.headers.get('x-tc-region'), 'ap-hongkong');
      const timestamp = Number(req.headers.get('x-tc-timestamp'));
      assert.ok(Number.isSafeInteger(timestamp) && timestamp > 0);

      const expectedSig = signTc3Request({
        secretId: 'AKID_ITEST_SECRET_ID',
        secretKey: 'ITEST_SECRET_KEY_VALUE',
        service: 'ses',
        host: 'ses.ap-hongkong.tencentcloudapi.com',
        payload: JSON.stringify(req.payload),
        timestamp,
      });
      assert.equal(req.headers.get('authorization'), expectedSig.authorization);

      const tpl = req.payload.Template as { TemplateID: number; TemplateData: string };
      assert.equal(tpl.TemplateID, 99001);
      const tplData = JSON.parse(tpl.TemplateData) as { code: string };
      assert.match(tplData.code, /^\d{6}$/);
      regEmail.check(target, tplData.code);

      const directSender = new TencentSesSender({
        secretId: 'AKID_ITEST_SECRET_ID',
        secretKey: 'ITEST_SECRET_KEY_VALUE',
        region: 'ap-hongkong',
        endpoint: 'ses.ap-hongkong.tencentcloudapi.com',
        from: 'verify@duplex.test',
        templateId: 99001,
      });
      await assert.rejects(
        () => directSender.sendVerificationCode({ to: 'ses-err@duplex.test', siteName: 'NoonPing', subject: 'Test', code: '123456' }),
        err => (err as { name?: string; code?: string }).name === 'TencentSesError'
          && (err as { code?: string }).code === 'FAILEDOPERATION_FREQUENCYLIMIT',
      );
    });

    await test('W2-1 (Anti-abuse): disposable domains blocked and per-email/network rate limits enforced', async () => {
      const guardedEnv = makeDuplexEnv(base, {
        LOCAL_SANDBOX: 'false',
        PC_BASE_URL: 'https://pc.itest.invalid',
        TENCENT_SES_SECRET_ID: 'AKID_ITEST_SECRET_ID',
        TENCENT_SES_SECRET_KEY: 'ITEST_SECRET_KEY_VALUE',
        TENCENT_SES_FROM: 'verify@duplex.test',
        TENCENT_SES_TEMPLATE_ID: '99001',
      });
      const regEmail = new RegistrationEmail(db, guardedEnv);

      await assert.rejects(
        () => regEmail.send(`temp-${randomUUID().slice(0, 6)}@mailinator.com`, undefined, 'register', '198.51.100.1'),
        err => err instanceof ApiFailure && (err.getResponse() as { error?: { code?: string } }).error?.code === 'EMAIL_DISPOSABLE_BLOCKED',
      );

      const repeatAddr = `repeat-${randomUUID().slice(0, 6)}@duplex.test`;
      await regEmail.send(repeatAddr, undefined, 'register', '198.51.100.2');
      await assert.rejects(
        () => regEmail.send(repeatAddr, undefined, 'register', '198.51.100.3'),
        err => err instanceof ApiFailure && err.getStatus() === 429
          && (err.getResponse() as { error?: { code?: string } }).error?.code === 'EMAIL_CODE_TOO_SOON',
      );

      // Same /24 prefix currently has 1 successful send (198.51.100.2; .3 rejected at per-email cooldown); 9 more reach 10, 11th rejects.
      for (let i = 0; i < 9; i++) {
        await regEmail.send(`net-${i}-${randomUUID().slice(0, 6)}@duplex.test`, undefined, 'register', `198.51.100.${10 + i}`);
      }
      await assert.rejects(
        () => regEmail.send(`net-over-${randomUUID().slice(0, 6)}@duplex.test`, undefined, 'register', '198.51.100.99'),
        err => err instanceof ApiFailure && err.getStatus() === 429
          && (err.getResponse() as { error?: { code?: string } }).error?.code === 'EMAIL_CODE_LIMIT',
      );
    });

    await test('W2-1 (Turnstile): Web requests require Turnstile token while Native Android App bypasses', async () => {
      const turnstileEnv = makeDuplexEnv(base, {
        TURNSTILE_SITE_KEY,
        TURNSTILE_SECRET_KEY,
      });
      const server = await openOwnlineTestServer(db, turnstileEnv, {});
      try {
        const origin = turnstileEnv.values.WEB_ORIGIN;
        const email = `w2-turnstile-${randomUUID().slice(0, 8)}@duplex.test`;
        const password = 'W2-Turnstile-Password1!';

        const siteRes = await apiJson(server.base, '/ownline/site', { origin });
        assert.equal(siteRes.status, 200);
        assert.equal((siteRes.body?.data as { turnstileSiteKey?: string })?.turnstileSiteKey, TURNSTILE_SITE_KEY);

        const webReg = await apiJson(server.base, '/auth/register', {
          method: 'POST', origin, body: { email, password, displayName: 'Turnstile Buyer', turnstileToken: 'valid-turnstile-token' },
        });
        assert.equal(webReg.status, 201, webReg.text);

        const webBlocked = await apiJson(server.base, '/auth/login', {
          method: 'POST', origin, body: { email, password },
        });
        assert.equal(webBlocked.status, 400);
        assert.equal((webBlocked.body?.error as { code?: string })?.code, 'TURNSTILE_REQUIRED');

        const webBadToken = await apiJson(server.base, '/auth/login', {
          method: 'POST', origin, body: { email, password, turnstileToken: 'forged-token' },
        });
        assert.equal(webBadToken.status, 400);
        assert.equal((webBadToken.body?.error as { code?: string })?.code, 'TURNSTILE_FAILED');

        const nativeByDevice = await apiJson(server.base, '/auth/login', {
          method: 'POST', origin,
          headers: { 'X-Device-Id': 'android-device-078' },
          body: { email, password },
        });
        assert.equal(nativeByDevice.status, 201, nativeByDevice.text);

        const nativeByPlatform = await apiJson(server.base, '/auth/login', {
          method: 'POST', origin,
          headers: { 'X-App-Platform': 'android' },
          body: { email, password },
        });
        assert.equal(nativeByPlatform.status, 201, nativeByPlatform.text);

        const webOk = await apiJson(server.base, '/auth/login', {
          method: 'POST', origin, body: { email, password, turnstileToken: 'valid-turnstile-token' },
        });
        assert.equal(webOk.status, 201, webOk.text);
      } finally {
        await server.close();
      }
    });

    // ------------------------------------------------------------------ W2-2 & W2-3: Stripe Checkout, Fee Surcharge, Mismatch, Dispute Ban
    const prevSettings = await db.query<{ rules: unknown }>(`SELECT rules FROM recharge_settings WHERE storefront_id=$1`, [family.storefrontId]);
    const prevFirstTopup = await db.query<{ enabled: boolean }>(`SELECT enabled FROM ownline_campaigns WHERE key='first_topup'`);
    const { rows: [adminRow] } = await db.query<{ id: string }>(`SELECT id FROM users WHERE email=$1`, [family.accountEmail('admin')]);
    assert.ok(adminRow, 'seeded admin must exist');

    await db.query(
      `INSERT INTO recharge_settings(storefront_id,rules,version,updated_by) VALUES($1,$2::jsonb,1,$3)
       ON CONFLICT(storefront_id) DO UPDATE SET rules=excluded.rules,version=recharge_settings.version+1,
         updated_by=excluded.updated_by,updated_at=now()`,
      [family.storefrontId, JSON.stringify(RECHARGE_RULES), adminRow.id],
    );
    await db.query(`UPDATE ownline_campaigns SET enabled=false WHERE key='first_topup'`);

    const buyer = await createFundedBuyer(db, 'stripe-main', 0);
    const disputeBuyer = await createFundedBuyer(db, 'stripe-dispute', 0);
    const stripeEnv = makeDuplexEnv(base, {
      PAYMENT_MODE: 'real',
      PAYMENT_PROVIDER: 'epusdt',
      EPUSDT_BASE_URL: 'https://epusdt.itest.invalid',
      EPUSDT_PID: 'itest',
      EPUSDT_SECRET_KEY: 'itest-secret',
      EPUSDT_NOTIFY_URL: 'https://duplex.itest.invalid/api/ownline/recharge/epusdt/notify',
      OWNLINE_STRIPE_ENABLED: 'true',
      STRIPE_SECRET_KEY: STRIPE_SECRET,
      STRIPE_WEBHOOK_SECRET: STRIPE_WEBHOOK_SECRET,
    });
    const server = await openOwnlineTestServer(db, stripeEnv, {
      buyer: buyer.email,
      dispute: disputeBuyer.email,
      admin: family.accountEmail('admin'),
    });

    try {
      const origin = stripeEnv.values.WEB_ORIGIN;
      const buyerCookie = server.cookies.buyer!;
      const disputeCookie = server.cookies.dispute!;
      const adminCookie = server.cookies.admin!;

      const postStripeWebhook = (rawBody: string, sig?: string) => apiJson(server.base, '/ownline/recharge/stripe/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Stripe-Signature': sig ?? signStripePayload(rawBody, STRIPE_WEBHOOK_SECRET, Math.floor(Date.now() / 1000)),
        },
        body: undefined,
      }).catch(() => null);

      const sendRawWebhook = async (rawBody: string, sig?: string) => {
        const res = await ownlineHostFetch(`${server.base}/ownline/recharge/stripe/webhook`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json; charset=utf-8',
            accept: 'application/json',
            'stripe-signature': sig ?? signStripePayload(rawBody, STRIPE_WEBHOOK_SECRET, Math.floor(Date.now() / 1000)),
          },
          body: rawBody,
        });
        const text = await res.text();
        return { status: res.status, body: text ? JSON.parse(text) as Record<string, unknown> : null };
      };
      void postStripeWebhook;

      const balanceOf = async (userId: string) =>
        (await db.query<{ p: number }>('SELECT available_points AS p FROM point_accounts WHERE user_id=$1', [userId])).rows[0]!.p;

      await test('W2-2: Stripe Checkout naming, $10 minimum, cardFee surcharge, pending limit, idempotent credit & mismatch protection', async () => {
        assert.equal(DUPLEX_STRIPE_SERVICE_NAME, 'NoonPing one-time service order');
        assert.equal(OWNLINE_STRIPE_SERVICE_NAME, 'OwnLine one-time service order');
        const values = {
          NODE_ENV: 'production', SITE_ID: 'duplex', PC_MODE: 'real', LOCAL_SANDBOX: false, PROCESS_ROLE: 'api',
          PC_WORKER_SCOPE: 'agents', PC_WORKER_CONNECTION_IDS: [], PAYMENT_MODE: 'real', PAYMENT_PROVIDER: 'epusdt',
        } as unknown as DeploymentValidationValues;
        const liveCheck = validateDeployment(values, {
          EPUSDT_PID: 'p', EPUSDT_SECRET_KEY: 's', EPUSDT_BASE_URL: 'https://e.test', EPUSDT_NOTIFY_URL: 'https://e.test/n',
          OWNLINE_STRIPE_ENABLED: 'true', STRIPE_SECRET_KEY: STRIPE_SECRET,
        });
        assert.ok(liveCheck.some(m => m.includes('STRIPE_SECRET_KEY')) && liveCheck.some(m => m.includes('STRIPE_WEBHOOK_SECRET')));
        assert.throws(() => new StripeProvider({ secretKey: STRIPE_SECRET, webhookSecret: STRIPE_WEBHOOK_SECRET, siteOrigin: 'http://duplex.itest.invalid' }));

        const overview = await apiJson(server.base, '/ownline/recharge', { cookie: buyerCookie, origin });
        assert.equal(overview.status, 200);
        const ovData = overview.body?.data as { stripeAvailable?: boolean; stripeMinMinor?: number; stripeFee?: { percentBps: number; fixedMinor: number } };
        assert.equal(ovData.stripeAvailable, true);
        assert.equal(ovData.stripeMinMinor, 1000);

        const underMin = await apiJson(server.base, '/ownline/recharge/orders', {
          method: 'POST', cookie: buyerCookie, origin, body: { amountMinor: 900, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' },
        });
        assert.equal(underMin.status, 400);
        assert.equal((underMin.body?.error as { code?: string })?.code, 'CARD_MINIMUM');

        const callStart = stubs.stripeCalls.length;
        const orderRes = await apiJson(server.base, '/ownline/recharge/orders', {
          method: 'POST', cookie: buyerCookie, origin, body: { amountMinor: 2000, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' },
        });
        assert.equal(orderRes.status, 201, orderRes.text);
        const order = orderRes.body?.data as { id: string; orderNumber: string; amountMinor: number; points: number; cardFee: OwnlineCardFee };
        assert.ok(order.orderNumber.startsWith('DXR'), `Expected DXR orderNumber, got ${order.orderNumber}`);
        const expectedFee = ownlineCardCharge(2000, ovData.stripeFee!);
        assert.deepEqual(order.cardFee, expectedFee);
        assert.equal(expectedFee.creditMinor, 2000);
        assert.equal(expectedFee.chargedMinor, expectedFee.creditMinor + expectedFee.feeMinor);

        const stripeCreateCall = stubs.stripeCalls.slice(callStart).find(c => c.method === 'POST' && c.path === '/v1/checkout/sessions');
        assert.ok(stripeCreateCall?.body);
        assert.equal(stripeCreateCall.body.get('line_items[0][price_data][product_data][name]'), 'NoonPing one-time service order');
        assert.equal(stripeCreateCall.body.get('line_items[0][price_data][unit_amount]'), '2000');
        assert.equal(stripeCreateCall.body.get('line_items[1][price_data][unit_amount]'), String(expectedFee.feeMinor));
        assert.doesNotMatch(stripeCreateCall.body.get('line_items[0][price_data][product_data][name]') ?? '', /credit|balance|top-up/i);

        // Concurrent pending Stripe limit (3 max in 35 min): create 2 more -> 3 open total, 4th rejects with 429 RECHARGE_PENDING_LIMIT
        const o2 = await apiJson(server.base, '/ownline/recharge/orders', {
          method: 'POST', cookie: buyerCookie, origin, body: { amountMinor: 1000, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' },
        });
        assert.equal(o2.status, 201);
        const o3 = await apiJson(server.base, '/ownline/recharge/orders', {
          method: 'POST', cookie: buyerCookie, origin, body: { amountMinor: 1000, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' },
        });
        assert.equal(o3.status, 201);
        const o4 = await apiJson(server.base, '/ownline/recharge/orders', {
          method: 'POST', cookie: buyerCookie, origin, body: { amountMinor: 1000, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' },
        });
        assert.equal(o4.status, 429);
        assert.equal((o4.body?.error as { code?: string })?.code, 'RECHARGE_PENDING_LIMIT');

        const { rows: [orderRow] } = await db.query<{ provider_transaction_id: string }>('SELECT provider_transaction_id FROM recharge_orders WHERE id=$1', [order.id]);
        const paidSession = stubs.paySession(orderRow!.provider_transaction_id);
        const validEvent = stripeEventBody('checkout.session.completed', paidSession);

        const forged = await sendRawWebhook(validEvent, signStripePayload(validEvent, 'whsec_attacker', Math.floor(Date.now() / 1000)));
        assert.equal(forged.status, 400);
        assert.equal(await balanceOf(buyer.id), 0);

        // Mismatch amount_total: equals creditMinor (2000) instead of chargedMinor (2124) -> PAYMENT_EVIDENCE_MISMATCH
        const mismatchEvent = stripeEventBody('checkout.session.completed', { ...paidSession, amount_total: 2000 });
        const mismatchRes = await sendRawWebhook(mismatchEvent);
        assert.equal(mismatchRes.status, 200);
        assert.equal(await balanceOf(buyer.id), 0);
        const { rows: [mismatchExc] } = await db.query<{ kind: string }>(
          `SELECT kind FROM point_exceptions WHERE recharge_order_id=$1 AND kind='PAYMENT_EVIDENCE_MISMATCH'`, [order.id]);
        assert.ok(mismatchExc, 'PAYMENT_EVIDENCE_MISMATCH must be recorded');

        // Valid webhook + concurrent duplicate deliveries credit exact 2000 cents once
        const replays = await Promise.all([
          sendRawWebhook(validEvent),
          sendRawWebhook(validEvent),
          sendRawWebhook(stripeEventBody('checkout.session.completed', paidSession)),
        ]);
        assert.ok(replays.every(r => r.status === 200), JSON.stringify(replays));
        assert.equal(await balanceOf(buyer.id), 2000);
        const { rows: [afterOrder] } = await db.query<{ status: string }>(
          'SELECT status FROM recharge_orders WHERE id=$1', [order.id]);
        assert.equal(afterOrder!.status, 'SUCCEEDED');
        const { rows: [ledgerCount] } = await db.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM point_ledger WHERE recharge_order_id=$1 AND type='RECHARGE'`, [order.id]);
        assert.equal(ledgerCount!.n, 1);
      });

      await test('W2-3: charge.refunded -> PAYMENT_REFUNDED; charge.dispute.created -> PAYMENT_CHARGEBACK + DISABLED + sessions cleared', async () => {
        const orderRes = await apiJson(server.base, '/ownline/recharge/orders', {
          method: 'POST', cookie: disputeCookie, origin, body: { amountMinor: 3000, idempotencyKey: randomUUID(), paymentMethod: 'STRIPE' },
        });
        assert.equal(orderRes.status, 201, orderRes.text);
        const order = orderRes.body?.data as { id: string; orderNumber: string };
        const { rows: [orderRow] } = await db.query<{ provider_transaction_id: string }>('SELECT provider_transaction_id FROM recharge_orders WHERE id=$1', [order.id]);
        const paidSession = stubs.paySession(orderRow!.provider_transaction_id);

        assert.equal((await sendRawWebhook(stripeEventBody('checkout.session.completed', paidSession))).status, 200);
        assert.equal(await balanceOf(disputeBuyer.id), 3000);

        const meBefore = await apiJson(server.base, '/auth/me', { cookie: disputeCookie, origin });
        assert.equal(meBefore.status, 200);

        const refundRes = await sendRawWebhook(stripeEventBody('charge.refunded', {
          id: 'ch_w2_refund', object: 'charge', payment_intent: paidSession.payment_intent, amount: 3170, amount_refunded: 3170, refunded: true,
        }));
        assert.equal(refundRes.status, 200);
        const { rows: refundExcs } = await db.query<{ kind: string }>(
          `SELECT kind FROM point_exceptions WHERE recharge_order_id=$1 AND status='OPEN'`, [order.id]);
        assert.ok(refundExcs.some(e => e.kind === 'PAYMENT_REFUNDED'), `Expected PAYMENT_REFUNDED, got ${JSON.stringify(refundExcs)}`);

        const disputeRes = await sendRawWebhook(stripeEventBody('charge.dispute.created', {
          id: 'dp_w2_dispute', object: 'dispute', charge: 'ch_w2_refund', payment_intent: paidSession.payment_intent, amount: 3000, reason: 'fraudulent',
        }));
        assert.equal(disputeRes.status, 200);

        const { rows: allExcs } = await db.query<{ kind: string }>(
          `SELECT kind FROM point_exceptions WHERE recharge_order_id=$1 AND status='OPEN'`, [order.id]);
        assert.ok(allExcs.some(e => e.kind === 'PAYMENT_CHARGEBACK'), `Expected PAYMENT_CHARGEBACK, got ${JSON.stringify(allExcs)}`);

        const { rows: [userAfter] } = await db.query<{ account_status: string }>('SELECT account_status FROM users WHERE id=$1', [disputeBuyer.id]);
        assert.equal(userAfter!.account_status, 'DISABLED');
        const { rows: [sessionCount] } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM sessions WHERE user_id=$1', [disputeBuyer.id]);
        assert.equal(sessionCount!.n, 0);

        const meAfter = await apiJson(server.base, '/auth/me', { cookie: disputeCookie, origin });
        assert.equal(meAfter.status, 401);

        const adminRecharges = await apiJson(server.base, `/ownline/admin/recharges?search=${order.orderNumber}`, { cookie: adminCookie, origin });
        assert.equal(adminRecharges.status, 200);
        const list = adminRecharges.body?.data as Array<{ manualReview: boolean; exceptions: Array<{ kind: string }> }>;
        assert.equal(list[0]!.manualReview, true);
      });
    } finally {
      await server.close();
    }

    // Restore recharge_settings and FIRST_TOPUP campaign
    if (prevSettings.rows[0]) {
      await db.query(`UPDATE recharge_settings SET rules=$1::jsonb WHERE storefront_id=$2`, [JSON.stringify(prevSettings.rows[0].rules), family.storefrontId]);
    } else {
      await db.query(`DELETE FROM recharge_settings WHERE storefront_id=$1`, [family.storefrontId]);
    }
    if (prevFirstTopup.rows[0]) {
      await db.query(`UPDATE ownline_campaigns SET enabled=$1 WHERE key='first_topup'`, [prevFirstTopup.rows[0].enabled]);
    }

    // ------------------------------------------------------------------ W2-4: 084 Migration, App Analytics, Two-Way Funnel & User 360 Insights
    const w24Server = await openOwnlineTestServer(db, base, { admin: family.accountEmail('admin') });
    const prevSend = await db.query<{ send_enabled: boolean }>('SELECT send_enabled FROM duplex_site_settings WHERE id=1');
    try {
      const origin = base.values.WEB_ORIGIN;
      const adminCookie = w24Server.cookies.admin!;

      await test('W2-4 (084 isolation & App ingest): migration 084 is a no-op on linepool and anonymous app events backfill on login', async () => {
        const sql084 = readFileSync(new URL('../../../../db/migrations/084_duplex_app_analytics_catchup.sql', import.meta.url), 'utf8');
        await db.transaction(async client => {
          await client.query('CREATE SCHEMA itest_lp_084_check');
          await client.query('SET LOCAL search_path TO itest_lp_084_check');
          await client.query("SET LOCAL app.site_id = 'linepool'");
          await client.query(sql084);
          const { rowCount } = await client.query(`SELECT 1 FROM information_schema.tables
            WHERE table_schema='itest_lp_084_check' AND table_name='ownline_analytics_events'`);
          assert.equal(rowCount, 0);
          await client.query('DROP SCHEMA itest_lp_084_check CASCADE');
        });

        const installId = randomUUID();
        const sessionId = randomUUID();
        const batchRes = await apiJson(w24Server.base, '/ownline/app-events', {
          method: 'POST', origin,
          headers: { 'CF-IPCountry': 'US' },
          body: {
            install_id: installId,
            app_version: '0.7.8+24',
            platform: 'android',
            device: 'xiaomi',
            lang: 'zh',
            events: [
              { event: 'app_install', session_id: sessionId, ago_ms: 5000, props: { upgrade: false } },
              { event: 'app_open', session_id: sessionId, ago_ms: 4000, props: { cold: true, notify: true, battery: true, dark: false } },
              { event: 'screen_view', session_id: sessionId, ago_ms: 3000, props: { screen: 'numbers' } },
            ],
          },
        });
        assert.equal(batchRes.status, 200, batchRes.text);
        assert.equal((batchRes.body?.data as { accepted?: number })?.accepted, 3);

        const { rows: anonRows } = await db.query<{ user_id: string | null; channel: string; country: string | null }>(
          `SELECT user_id,channel,country FROM ownline_analytics_events WHERE install_id=$1 ORDER BY id`, [installId]);
        assert.equal(anonRows.length, 3);
        assert.ok(anonRows.every(r => r.user_id === null && r.channel === 'app' && r.country === 'US'));

        const buyerEmail = `w2-app-${randomUUID().slice(0, 8)}@duplex.test`;
        const buyerPassword = 'W2-App-Password1!';
        const regRes = await apiJson(w24Server.base, '/auth/register', {
          method: 'POST', origin,
          headers: {
            'X-Install-Id': installId,
            'X-App-Version': '0.7.8+24',
            'X-App-Platform': 'android',
            'X-App-Device': 'xiaomi',
            'X-App-Lang': 'zh',
            'X-Device-Id': 'w24-device-1',
          },
          body: { email: buyerEmail, password: buyerPassword, displayName: 'W2 App Buyer' },
        });
        assert.equal(regRes.status, 201, regRes.text);
        const buyerId = (regRes.body?.data as { id: string }).id;
        const buyerCookie = cookiePair(regRes.headers, base.cookieName);

        const { rows: unlinked } = await db.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM ownline_analytics_events WHERE install_id=$1 AND user_id IS NULL`, [installId]);
        assert.equal(unlinked[0]!.n, 0, 'anonymous app events must backfill user_id on signup/login');

        // Fund buyer and provision an active SEND-capable lease + 1 outbound SMS + 1 inbound delivery
        await db.transaction(async client => {
          await creditPoints(client, await lockPointAccount(client, buyerId), {
            points: 5000, type: 'SEED_CREDIT', businessId: `w24-fund:${buyerId}`, description: 'W24 test funding',
          });
        });
        await db.query('UPDATE duplex_site_settings SET send_enabled=true WHERE id=1');

        const { rows: [conn] } = await db.query<{ id: string; agent_id: string; provider: string }>(
          `SELECT id,agent_id,provider FROM upstream_accounts WHERE storefront_id=$1 AND external_account_id=$2
             AND owner_kind='AGENT' AND NOT historical_only LIMIT 1`,
          [family.storefrontId, family.externalAccountId('official')]);
        const { rows: [shop] } = await db.query<{ id: string }>(
          `SELECT id FROM shops WHERE site_id=$1 AND kind='OFFICIAL' AND status='ACTIVE' LIMIT 1`, [family.site]);
        const { rows: [plan] } = await db.query<{ id: string; version: number; points: number }>(
          `SELECT id,version,points_price AS points FROM lease_plans WHERE storefront_id=$1 AND days=7 AND active ORDER BY version DESC,id LIMIT 1`,
          [family.storefrontId]);
        const { rows: [num] } = await db.query<{ id: string; phone_number: string; region_id: string; external_number_id: string | null; external_project_id: string | null }>(
          `SELECT n.id,n.phone_number,n.region_id,b.external_number_id,b.external_project_id
             FROM phone_numbers n LEFT JOIN provider_resource_bindings b ON b.number_id=n.id AND b.provider=$2
             WHERE n.upstream_account_id=$1
               AND NOT EXISTS(SELECT 1 FROM ownline_lease_periods p WHERE p.number_id=n.id)
               AND NOT EXISTS(SELECT 1 FROM ownline_leases l WHERE l.number_id=n.id AND l.status IN ('ACTIVE','HELD'))
             ORDER BY n.phone_number LIMIT 1`,
          [conn!.id, conn!.provider]);
        assert.ok(conn && shop && plan && num, 'official duplex stock fixture required');
        const extNumId = num.external_number_id ?? `w24-ext:${num.id}`;
        if (!num.external_number_id) {
          await db.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
            VALUES($1,$2,$3,NULL) ON CONFLICT(provider,number_id) DO NOTHING`, [conn.provider, extNumId, num.id]);
        }

        const leaseId = randomUUID();
        const orderId = randomUUID();
        const now = Date.now();
        const delivery = new OwnlineDelivery(base);
        await db.transaction(async client => {
          const orderNumber = await reserveOrderNumber(client, family.storefrontId, new Date(), family.orderPrefix);
          await client.query(
            `INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,
               unit_points,total_points,duration_days,idempotency_key,product_snapshot,source_channel,fulfillment_status,
               completed_at,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,target_number_id,
               number_snapshot,quote_version,amount_minor,currency,request_payload,receiving_mode)
             VALUES($1,$2,$3,$4,NULL,NULL,'W24 7-day lease',1,$5,$5,7,$6,'{}'::jsonb,'DIRECT','COMPLETED',
               now(),'OWNLINE','RENT','POINTS',$11,$7,$8,$9,$10,0,'USD','{}'::jsonb,'HOSTED')`,
            [orderId, orderNumber, buyerId, num.region_id, plan.points, randomUUID(), plan.id, num.id, num.phone_number, plan.version, family.storefrontId]);
          const acc = await lockPointAccount(client, buyerId);
          const resv = await reserveOrderPoints(client, acc, { orderId, points: plan.points });
          await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, resv.id]);
          await settleOrderPoints(client, acc, resv.id, 'CAPTURED');
          const leaseStart = new Date(now - 60_000);
          const leaseEnd = new Date(leaseStart.getTime() + 7 * DAY);
          const holdUntil = new Date(leaseEnd.getTime() + 7 * DAY);
          await client.query(
            `INSERT INTO ownline_leases(id,user_id,number_id,shop_id,initial_order_id,status,started_at,expires_at,hold_until,capability_tier)
             VALUES($1,$2,$3,$4,$5,'ACTIVE',$6,$7,$8,'SEND')`,
            [leaseId, buyerId, num.id, shop.id, orderId, leaseStart, leaseEnd, holdUntil]);
          await client.query(
            `INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,order_id,days,starts_at,ends_at) VALUES($1,$2,$3,$4,7,$5,$6)`,
            [leaseId, num.id, buyerId, orderId, leaseStart, leaseEnd]);

          const extMsgId = `w24-in-${randomUUID()}`;
          await client.query(
            `INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,external_number_id,
               external_project_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at,ingested_at)
             VALUES($1,$2,$3,$4,$5,$3,$6,$7,'CONNECTION_IMPORTED',$8::jsonb,now(),now())`,
            [conn.provider, extMsgId, conn.id, extNumId, num.external_project_id, conn.agent_id, num.id, JSON.stringify({
              sender: '+14155550199',
              content: 'Your reply code is 884210',
              occurredAt: new Date(now - 10_000).toISOString(),
              connectionId: conn.id,
              ownerAgentId: conn.agent_id,
              upstreamAccountId: conn.id,
              phoneNumber: num.phone_number,
            })]);
          const delivered = await delivery.deliver(client, {
            provider: conn.provider, externalMessageId: extMsgId, connectionId: conn.id,
            numberId: num.id, occurredAt: new Date(now - 10_000).toISOString(),
            sender: '+14155550199', body: 'Your reply code is 884210',
          });
          assert.equal(delivered?.outcome, 'DELIVERED');
        });

        const sendRes = await apiJson(w24Server.base, `/duplex/leases/${leaseId}/messages`, {
          method: 'POST', cookie: buyerCookie, origin, idempotencyKey: randomUUID(),
          headers: { 'X-Install-Id': installId, 'X-App-Platform': 'android', 'X-App-Version': '0.7.8+24' },
          body: { to: '+14155550199', content: 'Hello from NoonPing W24' },
        });
        assert.equal(sendRes.status, 201, sendRes.text);

        const { rows: outboundEvents } = await db.query<{ event: string; source_kind: string; install_id: string | null }>(
          `SELECT event,source_kind,install_id FROM ownline_analytics_events WHERE user_id=$1 AND event='outbound_sms'`, [buyerId]);
        assert.equal(outboundEvents.length, 1);
        assert.equal(outboundEvents[0]!.source_kind, 'SERVER');
        assert.equal(outboundEvents[0]!.install_id, installId);

        // Verify outbound SMS never rolls back if analytics fails
        const resilientOutbound = new DuplexOutboundService(db, base, {
          record: async () => { throw new Error('simulated analytics outage'); },
        } as never);
        const resilientRow = await resilientOutbound.send(buyerId, leaseId, { to: '+14155550198', content: 'Resilient outbound test' }, randomUUID());
        assert.equal(resilientRow.content, 'Resilient outbound test');

        // Non-admin must receive 403 on admin analytics / insights
        const nonAdminApp = await apiJson(w24Server.base, '/ownline/admin/app-analytics', { cookie: buyerCookie, origin });
        assert.equal(nonAdminApp.status, 403);
        const nonAdminInsights = await apiJson(w24Server.base, '/ownline/admin/insights/users', { cookie: buyerCookie, origin });
        assert.equal(nonAdminInsights.status, 403);

        // Admin verifies NoonPing bidirectional funnel & 360° user insights
        const appReportRes = await apiJson(w24Server.base, '/ownline/admin/app-analytics?tz=Asia/Shanghai&internal=exclude', {
          cookie: adminCookie, origin,
        });
        assert.equal(appReportRes.status, 200, appReportRes.text);
        const appReport = ownlineAppAnalyticsReportSchema.parse(appReportRes.body?.data);
        assert.ok(appReport.duplexFunnel && appReport.duplexFunnel.length === 5, 'duplexFunnel must be present with 5 steps');
        const byStep = Object.fromEntries(appReport.duplexFunnel.map(s => [s.step, s.people]));
        assert.ok(byStep.app_active! >= 1, JSON.stringify(byStep));
        assert.ok(byStep.signed_in! >= 1, JSON.stringify(byStep));
        assert.ok(byStep.got_number! >= 1, JSON.stringify(byStep));
        assert.ok(byStep.outbound_sms! >= 1, JSON.stringify(byStep));
        assert.ok(byStep.inbound_reply! >= 1, JSON.stringify(byStep));

        const usersRes = await apiJson(w24Server.base, `/ownline/admin/insights/users?internal=exclude&search=${encodeURIComponent(buyerEmail)}`, {
          cookie: adminCookie, origin,
        });
        assert.equal(usersRes.status, 200, usersRes.text);
        const usersData = ownlineAdminInsightsUsersSchema.parse(usersRes.body?.data);
        assert.equal(usersData.items.length, 1);
        const item = usersData.items[0]!;
        assert.equal(item.email, buyerEmail);
        assert.equal(item.outboundTotal, 2);
        assert.equal(item.outboundFailed, 0);
        assert.equal(item.smsTotal, 1);
        assert.equal(item.channels, 'app');

        const detailRes = await apiJson(w24Server.base, `/ownline/admin/insights/users/${buyerId}`, { cookie: adminCookie, origin });
        assert.equal(detailRes.status, 200, detailRes.text);
        const detail = ownlineAdminUserDetailSchema.parse(detailRes.body?.data);
        assert.equal(detail.user.outboundTotal, 2);
        assert.equal(detail.outboundSummary?.total, 2);
        assert.equal(detail.leases.length, 1);
        assert.equal(detail.leases[0]!.smsCount, 1);
      });
    } finally {
      await w24Server.close();
      if (prevSend.rows[0]) {
        await db.query('UPDATE duplex_site_settings SET send_enabled=$1 WHERE id=1', [prevSend.rows[0].send_enabled]);
      }
    }
  } finally {
    stubs.restore();
  }
}
