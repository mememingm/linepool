import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { lockPointAccount, creditPoints } from '../src/points-wallet.js';
import type { LeaseFamilySite } from '../src/lease-family.js';

const id = (key: string, siteId: LeaseFamilySite = 'ownline') => {
  const hex = createHash('sha256').update(`${siteId}-sandbox:${key}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/** Explicit local seed; the caller owns the transaction. Credentials never leave the caller's ignored file. */
export async function seedOwnline(client: Pick<PoolClient, 'query'>, passwordHash: string, siteId: LeaseFamilySite = 'ownline') {
  const { rows: [site] } = await client.query<{ site: string; database: string }>(
    "SELECT current_setting('app.site_id',true) AS site,current_database() AS database");
  if (site?.site !== siteId || !((siteId === 'ownline' && /^(ownline_sandbox|ownline_itest_[a-f0-9]{16}_itest)$/.test(site.database))
    || (siteId === 'duplex' && /^(duplex_sandbox|duplex_itest_[a-f0-9]{16}_itest)$/.test(site.database)))) {
    throw new Error('Lease-family seed requires its named local sandbox or disposable integration database');
  }
  const brand = siteId === 'ownline' ? 'OwnLine' : 'Duplex';
  const applicationId = `mock-${siteId}`;
  await client.query('SELECT pg_advisory_xact_lock(734102611)');
  await client.query(`INSERT INTO regions(id,name,english,prefix,area) VALUES('us','美国','United States','+1','北美') ON CONFLICT(id) DO NOTHING`);
  for (const [key, email, name, kind] of [
    ['admin', `admin@${siteId}.local`, `${brand} 管理员`, 'LOCAL'],
    ['buyer', `buyer@${siteId}.local`, '示例买家', 'LOCAL'],
    ['official', `official@${siteId}.local`, '官方店铺代理', 'PINCLODE'],
    ['agent', `agent@${siteId}.local`, '林记号码', 'PINCLODE'],
  ]) {
    const userId = id(key!, siteId);
    const { rows: [sameScopeEmail] } = await client.query<{ id: string }>(
      'SELECT id FROM users WHERE email=$1 AND shop_id IS NOT DISTINCT FROM NULL::uuid FOR UPDATE', [email]);
    if (sameScopeEmail && sameScopeEmail.id !== userId) {
      throw new Error(`OwnLine seed email ${email} is already used by another account in the official scope`);
    }
    try {
      await client.query(`INSERT INTO users(id,email,password_hash,display_name,auth_kind,is_demo,shop_id)
        VALUES($1,$2,$3,$4,$5,true,NULL) ON CONFLICT(id) DO NOTHING`, [userId, email, passwordHash, name, kind]);
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505'
        && 'constraint' in error && ['users_email_key','users_email_official','users_email_per_shop'].includes(String(error.constraint))) {
        throw new Error(`OwnLine seed email ${email} is already assigned to a different shop scope`);
      }
      throw error;
    }
    const { rowCount: exactIdentity } = await client.query(`SELECT id FROM users
      WHERE id=$1 AND email=$2 AND auth_kind=$3 AND shop_id IS NOT DISTINCT FROM NULL::uuid`, [userId, email, kind]);
    if (exactIdentity !== 1) throw new Error(`OwnLine seed identity for ${email} does not match its official scope`);
    await client.query('INSERT INTO point_accounts(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING', [userId]);
  }
  const adminId = id('admin', siteId);
  const { rows: [admin] } = await client.query<{ role: string }>('SELECT role FROM users WHERE id=$1 FOR UPDATE', [adminId]);
  if (admin?.role !== 'ADMIN') {
    const { rowCount } = await client.query("SELECT id FROM users WHERE role='ADMIN'");
    if (rowCount) throw new Error('An administrator already exists; seed cannot grant another administrator');
    await client.query("UPDATE users SET role='ADMIN' WHERE id=$1 AND auth_kind='LOCAL' AND account_status='ACTIVE'", [adminId]);
    await client.query('DELETE FROM sessions WHERE user_id=$1', [adminId]);
    await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
      VALUES($1::uuid,'ADMIN_BOOTSTRAP',$1::text,$2,'{"role":"USER"}',$3::jsonb)`,
    [adminId, `Explicit ${brand} local operator bootstrap`, JSON.stringify({ role: 'ADMIN', site: siteId })]);
  }
  // Only 30-day leases are sold (2026-11-13): carrier renewal is monthly and 7-day resale would hand a number to a
  // new owner while third-party accounts are still bound to it.
  await client.query(`INSERT INTO lease_plans(storefront_id,days,price_minor,points_price,currency,label)
    VALUES($1,30,0,200,'CNY','30 天') ON CONFLICT(storefront_id,days) DO NOTHING`, [siteId]);
  for (const [size, points] of [[100, 50], [300, 120], [500, 180]]) {
    await client.query('INSERT INTO ownline_pack_prices(size,points) VALUES($1,$2) ON CONFLICT(size) DO NOTHING', [size, points]);
  }
  const buyer = await lockPointAccount(client, id('buyer', siteId));
  await creditPoints(client, buyer, { points: 1000, type: 'SEED_CREDIT', businessId: id('seed-points', siteId), description: '官方发放积分' });

  for (const key of ['official', 'agent'] as const) {
    const userId = id(key, siteId), agentId = id(`${key}:agent`, siteId), connectionId = id(`${key}:connection`, siteId);
    const shopId = id(`${key}:shop`, siteId), external = `mock-${siteId}-${key}`;
    const name = key === 'official' ? '官方店铺代理' : '林记号码';
    const fixture = key === 'official' ? 'agent-a' : 'agent-b';
    await client.query('INSERT INTO agents(id,user_id,name) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING', [agentId, userId, name]);
    await client.query(`INSERT INTO pc_agent_identities(site_id,application_id,issuer,subject,user_id,agent_id)
      VALUES($4,$5,'mock-pinclode',$1,$2,$3) ON CONFLICT(user_id) DO NOTHING`, [`mock:${fixture}`, userId, agentId, siteId, applicationId]);
    await client.query(`INSERT INTO pc_mock_fixtures(site_id,application_id,issuer,fixture_key,subject,external_account_id,
      display_name,application_enabled,owner_kind,capabilities)
      VALUES($5,$6,'mock-pinclode',$1,$2,$3,$4,true,'AGENT','{NUMBER_LEASE}')
      ON CONFLICT(site_id,application_id,issuer,fixture_key) DO NOTHING`, [fixture, `mock:${fixture}`, external, name, siteId, applicationId]);
    const inserted = siteId === 'duplex'
      ? await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,owner_kind,agent_id,
          application_id,issuer,subject,auth_status,capabilities,enabled_capabilities,connection_purpose)
          VALUES($1,'pingcode-mock',$2,$5,'AGENT',$3,$6,'mock-pinclode',$4,'UNAUTHORIZED','{NUMBER_LEASE}','{NUMBER_LEASE}',$7)
          ON CONFLICT(id) DO NOTHING`, [connectionId, external, agentId, `mock:${fixture}`, siteId, applicationId,
          key === 'official' ? 'RETAIL_OFFICIAL' : 'B2B_TEAM'])
      : await client.query(`INSERT INTO upstream_accounts(id,provider,external_account_id,storefront_id,owner_kind,agent_id,
          application_id,issuer,subject,auth_status,capabilities,enabled_capabilities)
          VALUES($1,'pingcode-mock',$2,$5,'AGENT',$3,$6,'mock-pinclode',$4,'UNAUTHORIZED','{NUMBER_LEASE}','{NUMBER_LEASE}')
          ON CONFLICT(id) DO NOTHING`, [connectionId, external, agentId, `mock:${fixture}`, siteId, applicationId]);
    if (inserted.rowCount) {
      const access = randomBytes(32).toString('hex'), refresh = randomBytes(32).toString('hex');
      await client.query(`INSERT INTO pc_mock_grants(site_id,application_id,issuer,subject,external_account_id,
        access_hash,refresh_hash,access_expires_at,refresh_expires_at)
        VALUES($5,$6,'mock-pinclode',$1,$2,$3,$4,now()+interval '1 hour',now()+interval '7 days')`,
      [`mock:${fixture}`, external, digest(access), digest(refresh), siteId, applicationId]);
      await client.query(`UPDATE upstream_accounts SET auth_status='ACTIVE',access_token=$2,refresh_token=$3,
        access_expires_at=now()+interval '1 hour',refresh_expires_at=now()+interval '7 days',next_poll_at=now() WHERE id=$1`, [connectionId, access, refresh]);
    }
    await client.query(`INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by)
      VALUES($1,$6,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING`, [shopId, key === 'official' ? 'OFFICIAL' : 'AGENT', agentId, connectionId, adminId, siteId]);
    if (key === 'agent') {
      await client.query(`INSERT INTO ownline_shop_profiles(shop_id,slug,name,intro,contact,footer,theme,updated_by)
        VALUES($1,'lin-shop','林记号码','美国本地号码，整号独占。','请联系店主咨询','林记号码','amber',$2)
        ON CONFLICT(shop_id) DO NOTHING`, [shopId, adminId]);
    }
    // Shop plans and listings are per shop (057): both seed shops sell the 30-day plan and list every seeded number.
    await client.query(`INSERT INTO ownline_shop_plans(id,shop_id,days,points_price) VALUES($1,$2,30,200)
      ON CONFLICT(shop_id,days) DO NOTHING`, [id(`${key}:plan:30`, siteId), shopId]);
    for (const area of key === 'official' ? ['213', '415', '646', '305', '512'] : ['213', '702']) {
      for (let i = 0; i < 6; i++) {
        const externalNumberId = `${siteId}-seed:${key}:${area}:${i}`;
        const phone = `+1${area}555${String((key === 'official' ? 100 : 300) + i).padStart(4, '0')}`;
        const numberId = id(externalNumberId, siteId);
        await client.query(`INSERT INTO pc_mock_resources(site_id,application_id,issuer,external_account_id,external_number_id,
          phone_number,region_id,capabilities,resource_expires_at)
          VALUES($4,$5,'mock-pinclode',$1,$2,$3,'us','{NUMBER_LEASE}',now()+interval '90 days')
          ON CONFLICT(external_number_id) DO NOTHING`, [external, externalNumberId, phone, siteId, applicationId]);
        await client.query(`INSERT INTO phone_numbers(id,region_id,phone_number,upstream_account_id,resource_status,resource_expires_at,pc_capabilities)
          SELECT $1,'us',phone_number,$2,'ONLINE',resource_expires_at,'{NUMBER_LEASE}' FROM pc_mock_resources WHERE external_number_id=$3
          ON CONFLICT(id) DO NOTHING`, [numberId, connectionId, externalNumberId]);
        await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id)
          VALUES('pingcode-mock',$1,$2) ON CONFLICT(provider,number_id) DO NOTHING`, [externalNumberId, numberId]);
        await client.query(`INSERT INTO ownline_quota_snapshots(number_id,state,total,remaining,source)
          VALUES($1,'OK',100,100,'mock') ON CONFLICT(number_id) DO NOTHING`, [numberId]);
        const listed = siteId !== 'duplex' || key === 'official';
        await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by) VALUES($1,$2,$3,$4)
          ON CONFLICT(number_id) DO NOTHING`, [numberId, shopId, listed, adminId]);
      }
    }
  }
  return { adminId, buyerId: id('buyer', siteId), officialConnectionId: id('official:connection', siteId), agentConnectionId: id('agent:connection', siteId),
    officialShopId: id('official:shop', siteId), agentShopId: id('agent:shop', siteId) };
}
