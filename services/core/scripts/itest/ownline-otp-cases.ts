import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { ownlineOtpLinkSchema, ownlineOtpOrderSchema, ownlineOtpPlatformsSchema } from '@linepool/contracts/ownline';
import { Database } from '../../src/database.js';
import { Environment } from '../../src/environment.js';
import { ApiFailure } from '../../src/http.js';
import { creditPoints, lockPointAccount } from '../../src/points-wallet.js';
import { OwnlineDelivery, deliverSafely } from '../../src/ownline/delivery.js';
import { OwnlineOtp, otpPlatformsFor, otpPoolSql } from '../../src/ownline/otp.js';
import { availableNumber } from '../../src/ownline/commerce-common.js';
import { RegistrationEmail } from '../../src/registration-email.js';

/** One-time codes (migration 079) on the disposable OwnLine database; deliveries use the real delivery path. */

type Official = { shopId: string; connectionId: string; provider: string; agentId: string | null };

function code(error: unknown) {
  assert.ok(error instanceof ApiFailure, `expected ApiFailure, received ${String(error)}`);
  return (error.getResponse() as { error: { code: string } }).error.code;
}
async function rejects(promise: Promise<unknown>, expected: string) {
  await assert.rejects(promise, (error: unknown) => { assert.equal(code(error), expected); return true; });
}

async function official(db: Database): Promise<Official> {
  const { rows: [row] } = await db.query<{ shop_id: string; connection_id: string; provider: string; agent_id: string | null }>(
    `SELECT shop.id AS shop_id,shop.connection_id,account.provider,account.agent_id FROM shops shop
      JOIN upstream_accounts account ON account.id=shop.connection_id
      WHERE shop.site_id='ownline' AND shop.kind='OFFICIAL' AND shop.status='ACTIVE'`);
  assert.ok(row, 'OwnLine seed must create an active official shop');
  return { shopId: row.shop_id, connectionId: row.connection_id, provider: row.provider, agentId: row.agent_id };
}

/** An unlisted official number: outside the whole-number pool, so it can serve one-time codes. */
async function unlistedNumber(db: Database, base: Official) {
  const id = randomUUID();
  const number = `+1${randomInt(2, 10)}${randomInt(10, 100)}${randomInt(2, 10)}${randomInt(0, 1_000_000).toString().padStart(6, '0')}`;
  await db.transaction(async client => {
    await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities)
      VALUES($1,'us',$2,$3,'ONLINE',now()+interval '20 days',ARRAY['NUMBER_LEASE'])`, [id, number, base.connectionId]);
    await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
      VALUES($1,$2,$3,NULL)`, [base.provider, `itest-otp:${id}`, id]);
  });
  return id;
}

async function buyer(db: Database, points: number) {
  const userId = randomUUID();
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name) VALUES($1,$2,'itest-no-login','OTP buyer')`,
      [userId, `itest-otp-${userId}@example.invalid`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [userId]);
    if (points > 0) await creditPoints(client, await lockPointAccount(client, userId), {
      points, type: 'SEED_CREDIT', businessId: `itest-otp-funding:${userId}`, description: 'OTP integration funding',
    });
  });
  return userId;
}

async function balance(db: Database, userId: string) {
  const { rows: [row] } = await db.query<{ available_points: number; frozen_points: number }>(
    'SELECT available_points,frozen_points FROM point_accounts WHERE user_id=$1', [userId]);
  return row!;
}

/** Stores a PinClode receipt and runs the real delivery path for it. */
async function sms(db: Database, environment: Environment, base: Official, numberId: string, sender: string, body: string, occurredAt = new Date()) {
  const externalMessageId = `itest-otp:${randomUUID()}`;
  const { rows: [binding] } = await db.query<{ external_number_id: string; phone_number: string }>(
    `SELECT b.external_number_id,n.phone_number FROM provider_resource_bindings b JOIN phone_numbers n ON n.id=b.number_id
      WHERE b.number_id=$1`, [numberId]);
  await db.query(`INSERT INTO provider_message_receipts(provider,external_message_id,upstream_account_id,external_number_id,
      external_project_id,connection_id,owner_agent_id,number_id,processing_status,normalized_payload,received_at,ingested_at)
    VALUES($1,$2,$3,$4,NULL,$3,$5,$6,'CONNECTION_IMPORTED',$7::jsonb,now(),now())`,
  [base.provider, externalMessageId, base.connectionId, binding!.external_number_id, base.agentId, numberId,
    JSON.stringify({ sender, content: body, occurredAt: occurredAt.toISOString(), connectionId: base.connectionId,
      ownerAgentId: base.agentId, upstreamAccountId: base.connectionId, phoneNumber: binding!.phone_number })]);
  const delivery = new OwnlineDelivery(environment);
  await db.transaction(client => deliverSafely(client, delivery, {
    provider: base.provider, externalMessageId, connectionId: base.connectionId, numberId,
    occurredAt: occurredAt.toISOString(), sender, body,
  }));
}

const token = (linkPath: string) => linkPath.slice(3);

async function orderNumberId(db: Database, orderId: string) {
  const { rows: [row] } = await db.query<{ number_id: string }>('SELECT number_id FROM ownline_otp_orders WHERE order_id=$1', [orderId]);
  return row!.number_id;
}

async function inPool(db: Database, platformId: string, numberId: string) {
  const { rowCount } = await db.query(`SELECT 1 FROM (${otpPoolSql()}) pool WHERE id=$2`, [platformId, numberId]);
  return Boolean(rowCount);
}

export async function runOwnlineOtpTests(db: Database, environment: Environment) {
  const otp = new OwnlineOtp(db, environment);
  const base = await official(db);
  for (let index = 0; index < 4; index += 1) await unlistedNumber(db, base);
  const quote = async (id: string) => {
    const platforms = ownlineOtpPlatformsSchema.parse(await otp.platforms());
    const platform = platforms.items.find(item => item.id === id);
    assert.ok(platform, `${id} must be on sale`);
    return platform;
  };

  await test('OTP1 platforms list the seeded consumer services with stock', async () => {
    const platforms = ownlineOtpPlatformsSchema.parse(await otp.platforms());
    for (const id of ['telegram', 'whatsapp', 'google', 'openai', 'twitter', 'aol', 'temu', 'walmart', 'shopify', 'doordash', 'lyft', 'airbnb']) {
      assert.ok(platforms.items.some(item => item.id === id), id);
    }
    for (const id of ['shop_pay', 'paypal', 'cash_app', 'wells_fargo', 'onepay', 'venmo', 'chime', 'citi']) {
      assert.ok(!platforms.items.some(item => item.id === id), id);
    }
    assert.ok(platforms.items.every(item => item.available >= 4));
    assert.deepEqual(otpPlatformsFor([{ id: 'telegram', keywords: ['telegram'], senders: [] },
      { id: 'google', keywords: ['google'], senders: ['22000'] }], '+2 2000', 'Your code is 1234'), ['google']);
  });

  await test('OTP2 a purchase reserves the price, opens a 15-minute window and replays idempotently', async () => {
    const user = await buyer(db, 500);
    const telegram = await quote('telegram');
    const key = `otp-${randomUUID()}`;
    const order = ownlineOtpOrderSchema.parse(await otp.create(user, { platformId: 'telegram', quoteVersion: telegram.quoteVersion }, key));
    assert.equal(order.status, 'WAITING');
    assert.equal(Date.parse(order.expiresAt) - Date.parse(order.startsAt), 15 * 60_000);
    assert.deepEqual(await balance(db, user), { available_points: 500 - telegram.points, frozen_points: telegram.points });
    const replay = await otp.create(user, { platformId: 'telegram', quoteVersion: telegram.quoteVersion }, key);
    assert.equal(replay.id, order.id);
    await rejects(otp.create(user, { platformId: 'google', quoteVersion: (await quote('google')).quoteVersion }, key), 'IDEMPOTENCY_CONFLICT');
    // The buyer's whole-number order list is unchanged by one-time orders.
    const { rows } = await db.query("SELECT 1 FROM orders WHERE id=$1 AND operation_kind='OTP' AND window_minutes=15", [order.id]);
    assert.equal(rows.length, 1);
  });

  await test('OTP3 the platform code shows on the link at once and the worker captures the money', async () => {
    const user = await buyer(db, 500);
    const telegram = await quote('telegram');
    const order = await otp.create(user, { platformId: 'telegram', quoteVersion: telegram.quoteVersion }, `otp-${randomUUID()}`);
    const numberId = await orderNumberId(db, order.id);
    await sms(db, environment, base, numberId, 'Google', 'G-882211 is your Google verification code.');
    let link = ownlineOtpLinkSchema.parse(await otp.link(token(order.linkPath)));
    assert.equal(link.code, null, 'another platform\'s code never reaches this order');
    await sms(db, environment, base, numberId, '+1 (234) 555-0100', 'Telegram code: 58213. Do not give this code to anyone.');
    link = ownlineOtpLinkSchema.parse(await otp.link(token(order.linkPath)));
    assert.equal(link.code, '58213');
    assert.equal(link.status, 'WAITING');
    await otp.settleDue();
    const done = await otp.detail(user, order.id);
    assert.equal(done.status, 'SUCCESS');
    assert.deepEqual(await balance(db, user), { available_points: 500 - telegram.points, frozen_points: 0 });
    const { rows: [row] } = await db.query<{ fulfillment_status: string }>('SELECT fulfillment_status FROM orders WHERE id=$1', [order.id]);
    assert.equal(row!.fulfillment_status, 'COMPLETED');
    // Sold once: this number never serves Telegram again, other platforms still can.
    assert.equal(await inPool(db, 'telegram', numberId), false);
    assert.equal(await inPool(db, 'google', numberId), true);
  });

  await test('OTP4 a code naming two platforms goes to nobody and is recorded', async () => {
    const user = await buyer(db, 500);
    const order = await otp.create(user, { platformId: 'whatsapp', quoteVersion: (await quote('whatsapp')).quoteVersion }, `otp-${randomUUID()}`);
    const numberId = await orderNumberId(db, order.id);
    await sms(db, environment, base, numberId, '12345', 'WhatsApp or Telegram code: 441122');
    assert.equal((await otp.link(token(order.linkPath))).code, null);
    const { rows: [unmatched] } = await db.query<{ reason: string }>(
      'SELECT reason FROM ownline_otp_unmatched WHERE number_id=$1', [numberId]);
    assert.equal(unmatched?.reason, 'AMBIGUOUS');
  });

  await test('OTP5 no code by the end of the window releases the money and frees the number for that platform', async () => {
    const user = await buyer(db, 500);
    const google = await quote('google');
    const order = await otp.create(user, { platformId: 'google', quoteVersion: google.quoteVersion }, `otp-${randomUUID()}`);
    const numberId = await orderNumberId(db, order.id);
    assert.equal(await inPool(db, 'google', numberId), false);
    await db.query(`UPDATE ownline_otp_orders SET starts_at=now()-interval '20 minutes',expires_at=now()-interval '5 minutes'
      WHERE order_id=$1`, [order.id]);
    await otp.settleDue();
    assert.equal((await otp.detail(user, order.id)).status, 'FAILED');
    assert.deepEqual(await balance(db, user), { available_points: 500, frozen_points: 0 });
    assert.equal(await inPool(db, 'google', numberId), true);
    const link = await otp.link(token(order.linkPath));
    assert.equal(link.status, 'FAILED');
  });

  await test('OTP6 a code received inside the window but synced after it still completes the order', async () => {
    const user = await buyer(db, 500);
    const order = await otp.create(user, { platformId: 'google', quoteVersion: (await quote('google')).quoteVersion }, `otp-${randomUUID()}`);
    const numberId = await orderNumberId(db, order.id);
    await db.query(`UPDATE ownline_otp_orders SET starts_at=now()-interval '17 minutes',expires_at=now()-interval '2 minutes'
      WHERE order_id=$1`, [order.id]);
    await sms(db, environment, base, numberId, 'Google', 'G-104422 is your Google verification code.', new Date(Date.now() - 3 * 60_000));
    await otp.settleDue();
    assert.equal((await otp.detail(user, order.id)).status, 'SUCCESS');
  });

  await test('OTP7 low balance, price changes and unknown links are refused without side effects', async () => {
    const poor = await buyer(db, 10);
    await rejects(otp.create(poor, { platformId: 'telegram', quoteVersion: (await quote('telegram')).quoteVersion }, `otp-${randomUUID()}`), 'INSUFFICIENT_POINTS');
    const { rows } = await db.query('SELECT 1 FROM orders WHERE user_id=$1', [poor]);
    assert.equal(rows.length, 0);
    const admin = (await db.query<{ id: string }>("SELECT id FROM users WHERE email='admin@ownline.local'")).rows[0]!;
    const before = await quote('whatsapp');
    await otp.updatePlatform(admin.id, 'whatsapp', { points: before.points + 5 });
    const user = await buyer(db, 500);
    await rejects(otp.create(user, { platformId: 'whatsapp', quoteVersion: before.quoteVersion }, `otp-${randomUUID()}`), 'PRICE_CHANGED');
    await otp.updatePlatform(admin.id, 'whatsapp', { points: before.points });
    await rejects(otp.link('A'.repeat(32)), 'OTP_LINK_NOT_FOUND');
  });

  await test('OTP8 a number waiting for a code is never rented as a whole number', async () => {
    const user = await buyer(db, 500);
    const order = await otp.create(user, { platformId: 'telegram', quoteVersion: (await quote('telegram')).quoteVersion }, `otp-${randomUUID()}`);
    const numberId = await orderNumberId(db, order.id);
    await db.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
      SELECT $1,$2,true,created_by FROM shops WHERE id=$2`, [numberId, base.shopId]);
    assert.equal(await availableNumber(db, base.shopId, numberId), null);
    await db.query('UPDATE ownline_number_listings SET listed=false WHERE number_id=$1', [numberId]);
  });

  await test('OTP10 routes new platform templates and preserves leading zeros in pickup codes', async () => {
    const user = await buyer(db, 500);
    const cases = [
      ['shopify', '[Shopify] Shopify 验证码：001297'],
      ['wechat', '[WeChat] WeChat verification code (001297)'],
      ['facebook', 'FB-01297 is your Facebook confirmation code.'],
      ['whatsapp', 'Do not share this code with anyone. Your WhatsApp code: 001-297'],
    ] as const;
    for (const [id, body] of cases) {
      const platform = await quote(id);
      const order = await otp.create(user, { platformId: id, quoteVersion: platform.quoteVersion }, `otp-${randomUUID()}`);
      const numberId = await orderNumberId(db, order.id);
      await sms(db, environment, base, numberId, '12345', body);
      const link = (await otp.link(token(order.linkPath))).code;
      assert.equal(link, id === 'facebook' ? '01297' : '001297', id);
    }

    const walmart = await quote('walmart');
    const order = await otp.create(user, { platformId: walmart.id, quoteVersion: walmart.quoteVersion }, `otp-${randomUUID()}`);
    const numberId = await orderNumberId(db, order.id);
    await sms(db, environment, base, numberId, '12345', 'Citi ID Code: 998877 for a transaction at [Walmart].');
    assert.equal((await otp.link(token(order.linkPath))).code, null);
    const { rows: [saved] } = await db.query<{ code: string }>(
      "SELECT code FROM ownline_messages WHERE number_id=$1 AND body LIKE 'Citi ID Code:%'", [numberId]);
    assert.equal(saved?.code, '998877');
    await sms(db, environment, base, numberId, '12345', '[Walmart] 001297 is your Walmart verification code.');
    assert.equal((await otp.link(token(order.linkPath))).code, '001297');
  });
}

/** /otp checkout over real HTTP with the mock payment gateway: email-code sign-in first (guests retired 2026-12-01). */
export async function runOwnlineOtpCheckoutTests(db: Database, environment: Environment) {
  const { openOwnlineTestServer } = await import('./ownline-test-server.js');
  const base = await official(db);
  for (let index = 0; index < 3; index += 1) await unlistedNumber(db, base);
  const previous = await db.query<{ rules: unknown; version: number }>(`SELECT rules,version FROM recharge_settings WHERE storefront_id='ownline'`);
  const admin = (await db.query<{ id: string }>("SELECT id FROM users WHERE email='admin@ownline.local'")).rows[0]!;
  await db.query(`INSERT INTO recharge_settings(storefront_id,rules,version,updated_by) VALUES('ownline',$1::jsonb,1,$2)
    ON CONFLICT(storefront_id) DO UPDATE SET rules=excluded.rules,version=recharge_settings.version+1,updated_at=now()`,
  [JSON.stringify({ enabled: true, dailyMinor: null, currency: 'USD', fractionDigits: 2, minimumMinor: 100, maximumMinor: 100000,
    presetsMinor: [500, 1000], exchangeAmountMinor: 100, exchangePoints: 100 }), admin.id]);
  const server = await openOwnlineTestServer(db, environment, {});
  const origin = environment.values.WEB_ORIGIN;
  const call = async (path: string, init: { method?: string; cookie?: string; body?: unknown; key?: string } = {}) => {
    const headers: Record<string, string> = { Accept: 'application/json', Origin: origin };
    if (init.cookie) headers.Cookie = init.cookie;
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    if (init.key) headers['Idempotency-Key'] = init.key;
    const response = await fetch(`${server.base}${path}`, { method: init.method ?? 'GET', headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body) });
    return { response, body: await response.json() as { data?: Record<string, any>; error?: { code: string } } };
  };
  // Verification email is captured in memory instead of SMTP, so the suite reads the code it was sent.
  const mail: { to: string; text: string }[] = [];
  const registrationEmail = server.app.get(RegistrationEmail);
  const original = (registrationEmail as unknown as { transporter?: unknown }).transporter;
  (registrationEmail as unknown as { transporter: unknown }).transporter = {
    sendMail: async (message: { to: string; text: string }) => { mail.push(message); return { accepted: [message.to] }; },
  };
  const cookieOf = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]!)
    .filter(item => item.startsWith(`${environment.cookieName}=`) && item.length > environment.cookieName.length + 1).at(-1);
  const codeFor = (email: string) => /验证码：(\d{6})/.exec(mail.filter(item => item.to === email).at(-1)?.text ?? '')?.[1];
  const signIn = async (email: string, tryWrongCode = false) => {
    const sent = await call('/auth/email-signin/code', { method: 'POST', body: { email } });
    assert.equal(sent.response.status, 201, JSON.stringify(sent.body));
    const code = codeFor(email);
    assert.ok(code, 'a 6-digit code was mailed');
    if (tryWrongCode) {
      const wrong = await call('/auth/email-signin', { method: 'POST', body: { email, emailCode: code === '000000' ? '111111' : '000000' } });
      assert.equal(wrong.body.error?.code, 'EMAIL_CODE_INVALID');
      assert.equal(cookieOf(wrong.response), undefined);
    }
    const done = await call('/auth/email-signin', { method: 'POST', body: { email, emailCode: code } });
    assert.equal(done.response.status, 201, JSON.stringify(done.body));
    const cookie = cookieOf(done.response);
    assert.ok(cookie, 'a session cookie is set');
    return { cookie, user: done.body.data! };
  };
  try {
    await test('OTP11 guest sessions only recover the original account after email verification', async () => {
      const platforms = (await call('/ownline/otp/platforms')).body.data!.items as { id: string; quoteVersion: number }[];
      const google = platforms.find(item => item.id === 'google')!;
      const anonymous = await call('/ownline/otp/checkout', { method: 'POST', body: { platformId: 'google', quoteVersion: google.quoteVersion }, key: `otp-anon-${randomUUID()}` });
      assert.equal(anonymous.response.status, 401);
      assert.equal(anonymous.response.headers.getSetCookie().length, 0, 'no guest account or cookie is created');
      const guestId = randomUUID();
      const token = randomBytes(32).toString('hex');
      await db.transaction(async client => {
        await client.query(`INSERT INTO users(id,email,password_hash,display_name,shop_id) VALUES($1,$2,'!guest-no-password','免登录用户',NULL)`,
          [guestId, `guest-${guestId}@guest.ownline.invalid`]);
        await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [guestId]);
        await client.query(`INSERT INTO ownline_otp_guests(user_id,ip_hash) VALUES($1,repeat('0',64))`, [guestId]);
        await creditPoints(client, await lockPointAccount(client, guestId), {
          points: 35, type: 'SEED_CREDIT', businessId: `itest-otp-guest:${guestId}`, description: 'Legacy guest balance',
        });
        await client.query(`INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')`,
          [createHash('sha256').update(token).digest('hex'), guestId]);
      });
      const guestCookie = `${environment.cookieName}=${token}`;
      assert.equal((await call('/auth/me', { cookie: guestCookie })).response.status, 401);
      assert.equal((await call('/ownline/campaigns/trial', { method: 'POST', cookie: guestCookie })).response.status, 401, 'a guest cannot claim the free trial');
      assert.equal((await call('/ownline/otp/checkout/legacy')).body.data, null);
      assert.deepEqual((await call('/ownline/otp/checkout/legacy', { cookie: guestCookie })).body.data, { intentId: null });
      const email = `otp-claim-${guestId}@example.com`;
      const sent = await call('/auth/email-signin/code', { method: 'POST', body: { email } });
      assert.equal(sent.response.status, 201);
      const claim = await call('/auth/email-signin', { method: 'POST', cookie: guestCookie,
        body: { email, emailCode: codeFor(email), claimGuest: true } });
      assert.equal(claim.response.status, 201, JSON.stringify(claim.body));
      const recovered = cookieOf(claim.response);
      assert.ok(recovered && recovered !== guestCookie);
      assert.equal(claim.body.data!.id, guestId);
      assert.equal(claim.body.data!.pointsBalance, 35);
      assert.equal((await call('/auth/me', { cookie: guestCookie })).response.status, 401);
      assert.equal((await call('/auth/me', { cookie: recovered })).body.data!.email, email);
    });

    await test('OTP12 email-code sign-in opens a real account, pays for one order and keeps the refund', async () => {
      const fresh = `otp-${randomUUID()}@example.com`;
      const { cookie, user } = await signIn(fresh, true);
      assert.equal(user.email, fresh);
      const { rows: [row] } = await db.query<{ guest: boolean }>(
        'SELECT EXISTS(SELECT 1 FROM ownline_otp_guests WHERE user_id=$1) AS guest', [user.id]);
      assert.equal(row!.guest, false);
      const login = await call('/auth/login', { method: 'POST', body: { email: fresh, password: 'not-the-random-one' } });
      assert.equal(login.response.ok, false, 'the generated password is never known');

      const platforms = (await call('/ownline/otp/platforms')).body.data!.items as { id: string; points: number; quoteVersion: number }[];
      const google = platforms.find(item => item.id === 'google')!;
      const key = `otp-email-${randomUUID()}`;
      const start = await call('/ownline/otp/checkout', { method: 'POST', cookie, body: { platformId: 'google', quoteVersion: google.quoteVersion }, key });
      assert.equal(start.response.status, 201, JSON.stringify(start.body));
      const checkout = start.body.data!;
      assert.equal(checkout.kind, 'PAYMENT');
      assert.equal(checkout.recharge.amountMinor, google.points, 'the payment is exactly this order\'s price');
      const replay = await call('/ownline/otp/checkout', { method: 'POST', cookie, body: { platformId: 'google', quoteVersion: google.quoteVersion }, key });
      assert.equal(replay.body.data!.intentId, checkout.intentId);
      const paid = await call(`/ownline/recharge/orders/${checkout.recharge.id}/mock-pay`, { method: 'POST', cookie, body: { state: 'completed' } });
      assert.ok(paid.response.ok, JSON.stringify(paid.body));
      const done = (await call(`/ownline/otp/checkout/${checkout.intentId}`, { cookie })).body.data!;
      assert.equal(done.kind, 'ORDER');
      assert.match(done.order.linkPath, /^\/c\//);

      // Refund on timeout, then sign in again on a "new device": same account, balance still there, buys from it.
      await db.query(`UPDATE ownline_otp_orders SET starts_at=now()-interval '20 minutes',expires_at=now()-interval '5 minutes' WHERE order_id=$1`, [done.order.id]);
      await new OwnlineOtp(db, environment).settleDue();
      const registration = server.app.get(RegistrationEmail) as unknown as { pending: Map<string, { sentAt: number[] }> };
      for (const entry of registration.pending.values()) entry.sentAt = [];
      const again = await signIn(fresh);
      assert.equal(again.user.id, user.id, 'the same email signs back into the same account');
      assert.equal(again.user.pointsBalance, google.points, 'the refund is in the account');
      const second = await call('/ownline/otp/checkout', { method: 'POST', cookie: again.cookie, body: { platformId: 'google', quoteVersion: google.quoteVersion }, key: `otp-email-${randomUUID()}` });
      assert.equal(second.body.data!.kind, 'ORDER', JSON.stringify(second.body));
    });

    await test('OTP13 email-code sign-in refuses admin accounts and guest addresses', async () => {
      const adminMail = await call('/auth/email-signin/code', { method: 'POST', body: { email: 'admin@ownline.local' } });
      assert.equal(adminMail.response.status, 201);
      const adminTry = await call('/auth/email-signin', { method: 'POST', body: { email: 'admin@ownline.local', emailCode: codeFor('admin@ownline.local')! } });
      assert.equal(adminTry.body.error?.code, 'PASSWORD_LOGIN_REQUIRED');
      const guest = await call('/auth/email-signin/code', { method: 'POST', body: { email: `guest-${randomUUID()}@guest.ownline.invalid` } });
      assert.equal(guest.body.error?.code, 'EMAIL_INVALID');
    });
  } finally {
    (registrationEmail as unknown as { transporter: unknown }).transporter = original;
    await server.close();
    if (previous.rows[0]) await db.query(`UPDATE recharge_settings SET rules=$1::jsonb,version=$2 WHERE storefront_id='ownline'`,
      [JSON.stringify(previous.rows[0].rules), previous.rows[0].version]);
    else await db.query(`DELETE FROM recharge_settings WHERE storefront_id='ownline'`);
  }
}
