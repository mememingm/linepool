import assert from 'node:assert/strict';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { test } from 'node:test';
import { ownlineAdminShopSchema, ownlineAdminShopsSchema, ownlineAgentShopSchema, ownlineShopShowcaseSchema } from '@westripa/contracts/ownline';
import { Authentication, SessionGuard } from '../../src/authentication.js';
import { AdminGuard } from '../../src/administration.js';
import { Database } from '../../src/database.js';
import { Environment } from '../../src/environment.js';
import { ApiErrorFilter } from '../../src/http.js';
import { OwnlineAgentShopController, OwnlineAdminShopController, OwnlinePublicShopController } from '../../src/ownline/shop-controller.js';
import { OwnlineShops } from '../../src/ownline/shops.js';
import { OwnlineHostGuard, OwnlineScopes } from '../../src/ownline/scope.js';
import { configureOwnlineHttp } from '../../src/ownline/http-configuration.js';
import { ownlineHostFetch } from './ownline-test-server.js';
import { familyContext, type FamilyContext } from './family-context.js';

type AgentFixture = { userId: string; agentId: string; connectionId: string; sessionToken: string };
type ApiBody = { data?: unknown; error?: { code?: string; message?: string } };
type NumberFixture = { id: string; phone: string };
const DAY = 24 * 60 * 60 * 1000;

async function createSession(db: Database, userId: string) {
  const token = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  await db.query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval \'1 hour\')', [tokenHash, userId]);
  return token;
}

async function createAgent(db: Database, environment: Environment, label: string): Promise<AgentFixture> {
  const family = familyContext(environment);
  const userId = randomUUID(), agentId = randomUUID(), connectionId = randomUUID();
  const suffix = randomUUID();
  const applicationId = family.applicationId;
  const issuer = family.issuer;
  await db.transaction(async client => {
    await client.query(`INSERT INTO users(id,email,password_hash,display_name,role,account_status,auth_kind)
      VALUES($1,$2,'itest-no-login',$3,'USER','ACTIVE','PINCLODE')`, [userId, `${family.site}-shop-${suffix}@example.invalid`, `${label} Agent`]);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING', [userId]);
    await client.query('INSERT INTO agents(id,user_id,name,level) VALUES($1,$2,$3,1)', [agentId, userId, `${label} Agent`]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES($1,$2,$3,$4,$5,$6)`, [family.site, applicationId, issuer, `itest-${suffix}`, userId, agentId]);
    await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,status,owner_kind,historical_only,
        agent_id,application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,access_token,refresh_token,access_expires_at,refresh_expires_at)
      VALUES($1,$2,$3,$4,'ACTIVE','AGENT',false,$5,$6,$7,$8,'ACTIVE',ARRAY['NUMBER_LEASE'],ARRAY['NUMBER_LEASE'],
        'itest-access','itest-refresh',now()+interval '1 hour',now()+interval '7 days')`,
    [connectionId, environment.pcProvider, `itest-${family.site}-${suffix}`, family.storefrontId, agentId, applicationId, issuer, `itest-${suffix}`]);
  });
  return { userId, agentId, connectionId, sessionToken: await createSession(db, userId) };
}

async function addNumber(db: Database, environment: Environment, connectionId: string, area: string, lastFour: string,
  options: { status?: 'ONLINE' | 'OFFLINE'; expiresAt?: Date | null; bind?: boolean } = {}): Promise<NumberFixture> {
  const family = familyContext(environment);
  const id = randomUUID();
  const phone = `+1${area}555${lastFour}`;
  await db.query(`INSERT INTO phone_numbers(id,upstream_account_id,region_id,phone_number,resource_status,resource_expires_at,pc_capabilities,capability)
    VALUES($1,$2,'us',$3,$4,$5,ARRAY['NUMBER_LEASE'],'RECEIVE')`,
  [id, connectionId, phone, options.status ?? 'ONLINE', options.expiresAt ?? null]);
  if (options.bind !== false) {
    await db.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
      VALUES($1,$2,$3,NULL)`, [environment.pcProvider, `itest-${family.site}-number:${randomUUID()}`, id]);
  }
  const { rows: [shop] } = await db.query<{ id: string }>(`SELECT id FROM shops
    WHERE site_id=$1 AND status='ACTIVE' AND connection_id=$2`, [family.site, connectionId]);
  assert.ok(shop, 'number fixture must belong to an active lease-family shop');
  const { rowCount } = await db.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
    SELECT $1,$2,true,created_by FROM shops WHERE id=$2`, [id, shop.id]);
  assert.equal(rowCount, 1);
  return { id, phone };
}

async function addLease(db: Database, buyerId: string, number: NumberFixture, shopId: string,
  status: 'ACTIVE' | 'HELD', plan: { id: string; days: number; points_price: number }, family: FamilyContext) {
  const orderId = randomUUID(), reservationId = randomUUID(), leaseId = randomUUID();
  await db.transaction(async client => {
    const { rows: [account] } = await client.query<{ id: string }>('SELECT id FROM point_accounts WHERE user_id=$1', [buyerId]);
    assert.ok(account, 'seeded buyer has a points account');
    await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
        duration_days,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,target_number_id,
        number_snapshot,quote_version,request_payload,fulfillment_status,completed_at,receiving_mode)
      VALUES($1,$2,$3,'us',NULL,NULL,'Lease-family integration fixture',1,$4,$4,$5,$6,'OWNLINE','RENT','POINTS',$10,$7,$8,$9,1,
        '{"source":"itest"}'::jsonb,'COMPLETED',now(),'HOSTED')`,
    [orderId, `${family.orderPrefix}${randomInt(0, 10_000_000_000).toString().padStart(10, '0')}`, buyerId, plan.points_price, plan.days, randomUUID(), plan.id, number.id, number.phone, family.storefrontId]);
    await client.query(`INSERT INTO point_reservations(id,account_id,kind,business_id,points,request_payload)
      VALUES($1,$2,'ORDER',$3,$4,'{"source":"itest"}'::jsonb)`, [reservationId, account.id, orderId, plan.points_price]);
    await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, reservationId]);
    const held = status === 'HELD';
    await client.query(`INSERT INTO ownline_leases(id,user_id,number_id,shop_id,initial_order_id,status,started_at,expires_at,hold_until)
      VALUES($1,$2,$3,$4,$5,$6,now()-interval '8 days',
        CASE WHEN $6='HELD' THEN now()-interval '1 day' ELSE now()+interval '7 days' END,
        CASE WHEN $6='HELD' THEN now()+interval '6 days' ELSE now()+interval '14 days' END)`,
    [leaseId, buyerId, number.id, shopId, orderId, held ? 'HELD' : 'ACTIVE']);
  });
}

async function send(origin: string, cookieName: string, path: string, token?: string,
  method: 'GET' | 'POST' | 'PATCH' = 'GET', body?: unknown, host?: string) {
  const headers: Record<string, string> = {};
  if (token) headers.cookie = `${cookieName}=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (host) headers.host = host;
  const response = await ownlineHostFetch(`${origin}/api${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as ApiBody };
}

export async function runOwnlineShopTests(db: Database, environment: Environment): Promise<void> {
  await test('OW8 admin, agent and public shop routes preserve shop ownership and inventory scope', async () => {
    const family = familyContext(environment);
    const admin = await db.query<{ id: string }>('SELECT id FROM users WHERE email=$1 AND role=\'ADMIN\' AND account_status=\'ACTIVE\'', [family.accountEmail('admin')]);
    const buyer = await db.query<{ id: string }>('SELECT id FROM users WHERE email=$1 AND account_status=\'ACTIVE\'', [family.accountEmail('buyer')]);
    const adminUser = admin.rows[0];
    const buyerUser = buyer.rows[0];
    assert.ok(adminUser, `seeded ${family.fixtureName} administrator exists`);
    assert.ok(buyerUser, `seeded ${family.fixtureName} buyer exists`);
    const adminToken = await createSession(db, adminUser.id);
    const buyerToken = await createSession(db, buyerUser.id);
    const alpha = await createAgent(db, environment, 'Alpha');
    const beta = await createAgent(db, environment, 'Beta');
    const officialCandidate = await createAgent(db, environment, 'Official candidate');

    class ShopItestModule {}
    const runtimeDatabase = new Database(environment);
    Module({
      controllers: [OwnlineAdminShopController, OwnlineAgentShopController, OwnlinePublicShopController],
      providers: [
        { provide: Database, useValue: runtimeDatabase }, { provide: Environment, useValue: environment },
        OwnlineShops, OwnlineScopes, Authentication, SessionGuard, AdminGuard,
        { provide: APP_GUARD, useClass: OwnlineHostGuard },
      ],
    })(ShopItestModule);
    const app = await NestFactory.create<NestExpressApplication>(ShopItestModule, { logger: false });
    app.setGlobalPrefix('api');
    configureOwnlineHttp(app);
    app.use(cookieParser());
    app.useGlobalFilters(new ApiErrorFilter());
    try {
      const server = await app.listen(0, '127.0.0.1');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const origin = `http://127.0.0.1:${(address as AddressInfo).port}`;

      const unauthenticated = await send(origin, environment.cookieName, '/ownline/admin/shops');
      assert.equal(unauthenticated.status, 401);
      assert.equal(unauthenticated.body.error?.code, 'UNAUTHENTICATED');
      const buyerDenied = await send(origin, environment.cookieName, '/ownline/admin/shops', buyerToken);
      assert.equal(buyerDenied.status, 403);
      assert.equal(buyerDenied.body.error?.code, 'ADMIN_REQUIRED');

      const invalidAgent = await send(origin, environment.cookieName, '/ownline/admin/shops', adminToken, 'POST', {
        agentId: randomUUID(), kind: 'AGENT', slug: 'bad slug', profile: { name: 'Bad', intro: '', contact: '', footer: '', theme: 'teal' }, reason: 'Invalid test',
      });
      assert.equal(invalidAgent.status, 400);
      assert.equal(invalidAgent.body.error?.code, 'VALIDATION_ERROR');
      const missingConnection = await send(origin, environment.cookieName, '/ownline/admin/shops', adminToken, 'POST', {
        agentId: randomUUID(), kind: 'AGENT', slug: 'missing-agent-shop', profile: { name: 'Missing', intro: '', contact: '', footer: '', theme: 'teal' }, reason: 'Missing connection test',
      });
      assert.equal(missingConnection.status, 409);
      assert.equal(missingConnection.body.error?.code, 'AGENT_CONNECTION_REQUIRED');

      const openAlpha = await send(origin, environment.cookieName, '/ownline/admin/shops', adminToken, 'POST', {
        agentId: alpha.agentId, kind: 'AGENT', slug: 'alpha-itest-shop',
        profile: { name: 'Alpha Shop', intro: 'Alpha intro', contact: 'alpha contact', footer: 'Alpha footer', theme: 'teal' },
        reason: 'Open Alpha test shop',
      });
      assert.equal(openAlpha.status, 201);
      const alphaShop = ownlineAdminShopSchema.parse(openAlpha.body.data);
      assert.equal(alphaShop.status, 'ACTIVE');
      assert.equal(alphaShop.kind, 'AGENT');
      assert.equal(alphaShop.slug, 'alpha-itest-shop');
      assert.equal(alphaShop.available, 0);

      const openBeta = await send(origin, environment.cookieName, '/ownline/admin/shops', adminToken, 'POST', {
        agentId: beta.agentId, kind: 'AGENT', slug: 'beta-itest-shop',
        profile: { name: 'Beta Shop', intro: 'Beta intro', contact: 'beta contact', footer: 'Beta footer', theme: 'amber' },
        reason: 'Open Beta test shop',
      });
      assert.equal(openBeta.status, 201);
      const betaShop = ownlineAdminShopSchema.parse(openBeta.body.data);

      const invalidProfile = await send(origin, environment.cookieName, '/ownline/agent/shop', alpha.sessionToken, 'PATCH', {
        name: 'A', intro: '', contact: '', footer: '', theme: 'teal',
      });
      assert.equal(invalidProfile.status, 400);
      assert.equal(invalidProfile.body.error?.code, 'VALIDATION_ERROR');
      const crossShopEdit = await send(origin, environment.cookieName, '/ownline/agent/shop', alpha.sessionToken, 'PATCH', {
        shopId: betaShop.id, name: 'Injected target', intro: '', contact: '', footer: '', theme: 'teal',
      });
      assert.equal(crossShopEdit.status, 400);
      assert.equal(crossShopEdit.body.error?.code, 'VALIDATION_ERROR');

      const minimumPlan = await db.query<{ id: string; days: number; points_price: number }>(`SELECT id,days,points_price FROM lease_plans
        WHERE storefront_id=$1 AND active AND EXISTS(
          SELECT 1 FROM ownline_plan_durations duration WHERE duration.days=lease_plans.days AND duration.enabled)
        ORDER BY days,id LIMIT 1`, [family.storefrontId]);
      const plan = minimumPlan.rows[0];
      assert.ok(plan, 'an active OwnLine plan for an enabled duration is seeded');
      await db.query(`INSERT INTO ownline_shop_plans(shop_id,days,points_price)
        VALUES($1,$3,$4),($2,$3,$4) ON CONFLICT(shop_id,days) DO NOTHING`, [alphaShop.id, betaShop.id, plan.days, plan.points_price]);
      // A dated resource must cover the enabled rental plan; an unknown expiry remains eligible.
      const validExpiry = new Date(Date.now() + (plan.days + 1) * DAY);
      const expiredAtPc = new Date(Date.now() - 60_000);
      await addNumber(db, environment, alpha.connectionId, '702', '7001');
      await addNumber(db, environment, alpha.connectionId, '702', '7002', { expiresAt: validExpiry });
      const locked = await addNumber(db, environment, alpha.connectionId, '213', '7003');
      await db.query(`INSERT INTO ownline_number_locks(number_id,user_id,created_at,expires_at)
        VALUES($1,$2,now(),now()+interval '10 minutes')`, [locked.id, alpha.userId]);
      const activeLease = await addNumber(db, environment, alpha.connectionId, '415', '7004');
      await addLease(db, buyerUser.id, activeLease, alphaShop.id, 'ACTIVE', plan, family);
      const heldLease = await addNumber(db, environment, alpha.connectionId, '305', '7005');
      await addLease(db, buyerUser.id, heldLease, alphaShop.id, 'HELD', plan, family);
      const pendingRelease = await addNumber(db, environment, alpha.connectionId, '512', '7006');
      await db.query(`INSERT INTO ownline_number_releases(number_id,released_at,relist_available_at)
        VALUES($1,now()-interval '1 day',now()+interval '29 days')`, [pendingRelease.id]);
      await addNumber(db, environment, alpha.connectionId, '213', '7007', { status: 'OFFLINE' });
      await addNumber(db, environment, alpha.connectionId, '646', '7008', { expiresAt: expiredAtPc });
      const unresolved = await addNumber(db, environment, alpha.connectionId, '415', '7009');
      await db.query(`INSERT INTO pc_connection_issues(connection_id,number_id,kind) VALUES($1,$2,'SOURCE_UNAVAILABLE')`, [alpha.connectionId, unresolved.id]);
      await addNumber(db, environment, alpha.connectionId, '305', '7010', { bind: false });
      await addNumber(db, environment, beta.connectionId, '646', '7101');
      const alphaHost = `alpha-itest-${randomUUID()}.test`;
      const betaHost = `beta-itest-${randomUUID()}.test`;
      await db.query(`INSERT INTO ownline_shop_domains(id,shop_id,hostname,status,is_primary,verification_token_hash,created_by,verified_at,activated_at)
        VALUES($1,$2,$3,'ACTIVE',true,$4,$5,now(),now()),($6,$7,$8,'ACTIVE',true,$9,$10,now(),now())`, [
        randomUUID(), alphaShop.id, alphaHost, createHash('sha256').update(randomBytes(32)).digest('hex'), alpha.userId,
        randomUUID(), betaShop.id, betaHost, createHash('sha256').update(randomBytes(32)).digest('hex'), beta.userId,
      ]);

      const alphaShowcaseResponse = await send(origin, environment.cookieName, '/ownline/shops/alpha-itest-shop', undefined, 'GET', undefined, alphaHost);
      const betaShowcaseResponse = await send(origin, environment.cookieName, '/ownline/shops/beta-itest-shop', undefined, 'GET', undefined, betaHost);
      const crossShopShowcase = await send(origin, environment.cookieName, '/ownline/shops/beta-itest-shop', undefined, 'GET', undefined, alphaHost);
      assert.equal(crossShopShowcase.status, 404);
      assert.equal(crossShopShowcase.body.error?.code, 'SHOP_NOT_FOUND');
      assert.equal(alphaShowcaseResponse.status, 200);
      const alphaShowcase = ownlineShopShowcaseSchema.parse(alphaShowcaseResponse.body.data);
      assert.deepEqual(Object.keys(alphaShowcase).sort(), ['areas', 'brandColor', 'contact', 'faviconUrl', 'footer', 'intro', 'logoUrl', 'name', 'theme', 'totalAvailable']);
      assert.equal(alphaShowcase.totalAvailable, 2);
      assert.deepEqual(alphaShowcase.areas, [{ code: '702', state: 'NV', city: 'Las Vegas', available: 2 }]);
      assert.equal(betaShowcaseResponse.status, 200);
      const betaShowcase = ownlineShopShowcaseSchema.parse(betaShowcaseResponse.body.data);
      assert.deepEqual(betaShowcase.areas, [{ code: '646', state: 'NY', city: 'New York', available: 1 }]);
      assert.equal(betaShowcase.areas.some(area => area.code === '702'), false);
      assert.equal(JSON.stringify(alphaShowcase).includes(alphaShop.id), false);
      assert.equal(JSON.stringify(alphaShowcase).includes(alpha.connectionId), false);
      assert.equal(JSON.stringify(alphaShowcase).includes(alpha.agentId), false);

      const alphaAgentShop = ownlineAgentShopSchema.parse((await send(origin, environment.cookieName,
        '/ownline/agent/shop', alpha.sessionToken)).body.data);
      assert.equal(alphaAgentShop?.slug, 'alpha-itest-shop');
      const patchAlpha = await send(origin, environment.cookieName, '/ownline/agent/shop', alpha.sessionToken, 'PATCH', {
        name: 'Alpha Updated', intro: 'Updated intro', contact: 'Updated contact', footer: 'Updated footer', theme: 'violet',
      });
      assert.equal(patchAlpha.status, 200);
      const alphaAfterPatch = ownlineAgentShopSchema.parse(patchAlpha.body.data);
      assert.equal(alphaAfterPatch?.profile.name, 'Alpha Updated');
      const betaAfterAlphaPatch = ownlineAgentShopSchema.parse((await send(origin, environment.cookieName,
        '/ownline/agent/shop', beta.sessionToken)).body.data);
      assert.equal(betaAfterAlphaPatch?.profile.name, 'Beta Shop');

      const existingOfficial = await send(origin, environment.cookieName, '/ownline/admin/shops', adminToken, 'POST', {
        agentId: officialCandidate.agentId, kind: 'OFFICIAL', reason: 'Check unique official shop',
      });
      assert.equal(existingOfficial.status, 409);
      assert.equal(existingOfficial.body.error?.code, 'OFFICIAL_SHOP_EXISTS');
      const activeOfficialCount = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM shops
        WHERE site_id=$1 AND kind='OFFICIAL' AND status='ACTIVE'`, [family.site]);
      assert.equal(activeOfficialCount.rows[0]?.count, 1);
      const officialIndex = await db.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes
        WHERE schemaname='public' AND tablename='shops' AND indexname='shops_one_active_official'`);
      assert.match(officialIndex.rows[0]?.indexdef ?? '', /CREATE UNIQUE INDEX.*WHERE.*kind = 'OFFICIAL'.*status = 'ACTIVE'/i);

      const listResponse = await send(origin, environment.cookieName, '/ownline/admin/shops', adminToken);
      assert.equal(listResponse.status, 200);
      const shopList = ownlineAdminShopsSchema.parse(listResponse.body.data);
      const alphaListed = shopList.items.find(shop => shop.id === alphaShop.id);
      const betaListed = shopList.items.find(shop => shop.id === betaShop.id);
      assert.equal(alphaListed?.available, 2);
      assert.equal(betaListed?.available, 1);
      assert.equal(shopList.agents.find(agent => agent.id === alpha.agentId)?.hasShop, true);
      assert.equal(shopList.agents.find(agent => agent.id === beta.agentId)?.hasShop, true);
      assert.equal(shopList.agents.find(agent => agent.id === officialCandidate.agentId)?.hasShop, false);

      const suspendBeta = await send(origin, environment.cookieName, `/ownline/admin/shops/${betaShop.id}/suspend`, adminToken,
        'POST', { reason: 'Suspend Beta test shop' });
      assert.equal(suspendBeta.status, 201);
      const suspendedShop = ownlineAdminShopSchema.parse(suspendBeta.body.data);
      assert.equal(suspendedShop.status, 'SUSPENDED');
      assert.equal(suspendedShop.available, 0);
      const suspendedAgentProfile = ownlineAgentShopSchema.parse((await send(origin, environment.cookieName,
        '/ownline/agent/shop', beta.sessionToken)).body.data);
      assert.equal(suspendedAgentProfile?.status, 'SUSPENDED');
      const patchSuspended = await send(origin, environment.cookieName, '/ownline/agent/shop', beta.sessionToken, 'PATCH', {
        name: 'Beta Reopened', intro: '', contact: '', footer: '', theme: 'amber',
      });
      assert.equal(patchSuspended.status, 409);
      assert.equal(patchSuspended.body.error?.code, 'SHOP_SUSPENDED');

      const unknownShop = await send(origin, environment.cookieName, '/ownline/shops/no-such-itest-shop');
      const suspendedShowcase = await send(origin, environment.cookieName, '/ownline/shops/beta-itest-shop');
      assert.equal(unknownShop.status, 404);
      assert.equal(suspendedShowcase.status, 404);
      assert.equal(unknownShop.body.error?.code, 'SHOP_NOT_FOUND');
      assert.equal(suspendedShowcase.body.error?.code, 'SHOP_NOT_FOUND');
      assert.equal(unknownShop.body.error?.message, suspendedShowcase.body.error?.message);

      const audits = await db.query<{ action: string; target_id: string; reason: string; before_data: unknown; after_data: unknown }>(`SELECT action,target_id,reason,before_data,after_data
        FROM admin_audit WHERE target_id=ANY($1::text[]) AND action IN ('OWNLINE_SHOP_OPEN','OWNLINE_SHOP_SUSPEND')
        ORDER BY created_at,id`, [[alphaShop.id, betaShop.id]]);
      assert.ok(audits.rows.some(row => row.action === 'OWNLINE_SHOP_OPEN' && row.target_id === alphaShop.id && row.reason === 'Open Alpha test shop'));
      assert.ok(audits.rows.some(row => row.action === 'OWNLINE_SHOP_OPEN' && row.target_id === betaShop.id && row.reason === 'Open Beta test shop'));
      assert.ok(audits.rows.some(row => row.action === 'OWNLINE_SHOP_SUSPEND' && row.target_id === betaShop.id && row.reason === 'Suspend Beta test shop'));
      assert.ok(audits.rows.every(row => row.before_data !== null || row.action === 'OWNLINE_SHOP_OPEN'));
    } finally {
      await app.close();
    }
  });

  await test('OW8b default shop addresses {slug}.{base} resolve, redirect and stay isolated', async () => {
    const admin = await db.query<{ id: string }>(`SELECT id FROM users WHERE email='admin@ownline.local' AND role='ADMIN' AND account_status='ACTIVE'`);
    assert.ok(admin.rows[0], 'seeded OwnLine administrator exists');
    const adminToken = await createSession(db, admin.rows[0].id);
    const gamma = await createAgent(db, environment, 'Gamma');
    const delta = await createAgent(db, environment, 'Delta');
    const base = 'shops.itest', former = 'old-shops.itest';
    const scoped: Environment = Object.create(environment, {
      values: { value: { ...environment.values, OWNLINE_SHOP_BASE_DOMAINS: [base, former] } },
    });

    class DefaultAddressModule {}
    const runtimeDatabase = new Database(scoped);
    Module({
      controllers: [OwnlineAdminShopController, OwnlineAgentShopController, OwnlinePublicShopController],
      providers: [
        { provide: Database, useValue: runtimeDatabase }, { provide: Environment, useValue: scoped },
        OwnlineShops, OwnlineScopes, Authentication, SessionGuard, AdminGuard,
        { provide: APP_GUARD, useClass: OwnlineHostGuard },
      ],
    })(DefaultAddressModule);
    const app = await NestFactory.create<NestExpressApplication>(DefaultAddressModule, { logger: false });
    app.setGlobalPrefix('api');
    configureOwnlineHttp(app);
    app.use(cookieParser());
    app.useGlobalFilters(new ApiErrorFilter());
    try {
      const server = await app.listen(0, '127.0.0.1');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const origin = `http://127.0.0.1:${(address as AddressInfo).port}`;
      const raw = async (host: string, path: string, token?: string) => {
        const headers: Record<string, string> = { host };
        if (token) headers.cookie = `${scoped.cookieName}=${token}`;
        return ownlineHostFetch(`${origin}/api${path}`, { headers, redirect: 'manual' });
      };
      const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const tag = randomInt(100_000, 999_999);
      const gammaSlug = `g${tag}-itest`, deltaSlug = `d${tag}-itest`;
      const profile = (name: string) => ({ name, intro: '', contact: '', footer: '', theme: 'teal' });

      const reserved = await send(origin, scoped.cookieName, '/ownline/admin/shops', adminToken, 'POST', {
        agentId: gamma.agentId, kind: 'AGENT', slug: 'admin', profile: profile('Reserved'), reason: 'Reserved slug test',
      });
      assert.equal(reserved.status, 409);
      assert.equal(reserved.body.error?.code, 'SHOP_SLUG_TAKEN');
      for (const [agent, slug] of [[gamma, gammaSlug], [delta, deltaSlug]] as const) {
        const opened = await send(origin, scoped.cookieName, '/ownline/admin/shops', adminToken, 'POST', {
          agentId: agent.agentId, kind: 'AGENT', slug, profile: profile(`Shop ${slug}`), reason: 'Default address test',
        });
        assert.equal(opened.status, 201);
      }
      const gammaShop = ownlineAgentShopSchema.parse((await send(origin, scoped.cookieName, '/ownline/agent/shop', gamma.sessionToken)).body.data);
      assert.equal(gammaShop?.shopHost, `${gammaSlug}.${base}`);
      assert.equal(gammaShop?.primaryHost, null);
      const shopIdOf = async (slug: string) => (await db.query<{ shop_id: string }>('SELECT shop_id FROM ownline_shop_profiles WHERE slug=$1', [slug])).rows[0]!.shop_id;
      const gammaShopId = await shopIdOf(gammaSlug), deltaShopId = await shopIdOf(deltaSlug);

      // The default address serves its own shop only.
      const own = await send(origin, scoped.cookieName, `/ownline/shops/${gammaSlug}`, undefined, 'GET', undefined, `${gammaSlug}.${base}`);
      assert.equal(own.status, 200);
      const cross = await send(origin, scoped.cookieName, `/ownline/shops/${deltaSlug}`, undefined, 'GET', undefined, `${gammaSlug}.${base}`);
      assert.equal(cross.status, 404);
      // Back-office routes do not exist on a shop address.
      assert.equal((await raw(`${gammaSlug}.${base}`, '/ownline/admin/shops', adminToken)).status, 404);
      assert.equal((await raw(`${gammaSlug}.${base}`, '/ownline/agent/shop', gamma.sessionToken)).status, 404);
      // Reserved, unknown, nested and bare-base hosts are not shops.
      for (const host of [`www.${base}`, `admin.${base}`, `nobody-${tag}.${base}`, `x.${gammaSlug}.${base}`, base]) {
        assert.equal((await raw(host, `/ownline/shops/${gammaSlug}`)).status, 404, host);
      }
      // A former base forwards to the current one, keeping the path.
      const moved = await raw(`${gammaSlug}.${former}`, `/ownline/shops/${gammaSlug}`);
      assert.equal(moved.status, 301);
      assert.match(moved.headers.get('location') ?? '', new RegExp(`^http://${escape(`${gammaSlug}.${base}`)}(:\\d+)?/api/ownline/shops/${gammaSlug}$`));
      // Hosts under our base domains are ours; agents cannot bind them as their own domains.
      const scopes = app.get(OwnlineScopes);
      assert.equal(scopes.isUnderShopBase(`${deltaSlug}.${base}`), true);
      assert.equal(scopes.isUnderShopBase(`deep.${former}`), true);
      assert.equal(scopes.isUnderShopBase('shop.example.com'), false);

      // An active primary custom domain takes over: the default address forwards there.
      const custom = `gamma-${tag}.itest-custom.test`;
      await db.query(`INSERT INTO ownline_shop_domains(id,shop_id,hostname,status,is_primary,verification_token_hash,created_by,verified_at,activated_at)
        VALUES($1,$2,$3,'ACTIVE',true,$4,$5,now(),now())`, [randomUUID(), gammaShopId, custom, createHash('sha256').update(randomBytes(32)).digest('hex'), gamma.userId]);
      scopes.invalidate();
      const takenOver = await raw(`${gammaSlug}.${base}`, '/ownline/site');
      assert.equal(takenOver.status, 301);
      assert.match(takenOver.headers.get('location') ?? '', new RegExp(`^http://${escape(custom)}(:\\d+)?/api/ownline/site$`));
      const gammaAfter = ownlineAgentShopSchema.parse((await send(origin, scoped.cookieName, '/ownline/agent/shop', gamma.sessionToken)).body.data);
      assert.equal(gammaAfter?.shopHost, custom);

      // A suspended shop's default address goes dark.
      assert.equal((await send(origin, scoped.cookieName, `/ownline/shops/${deltaSlug}`, undefined, 'GET', undefined, `${deltaSlug}.${base}`)).status, 200);
      const suspended = await send(origin, scoped.cookieName, `/ownline/admin/shops/${deltaShopId}/suspend`, adminToken, 'POST', { reason: 'Suspend default address test' });
      assert.equal(suspended.status, 201);
      assert.equal((await raw(`${deltaSlug}.${base}`, `/ownline/shops/${deltaSlug}`)).status, 404);
    } finally {
      await app.close();
    }
  });
}
