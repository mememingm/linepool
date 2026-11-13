import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { OwnlineOpenShopInput, OwnlineShopProfileInput } from '@linepool/contracts/ownline';
import type { User } from '@linepool/contracts';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';

const areaLocations: Record<string, { state: string; city: string }> = {
  '213': { state: 'CA', city: 'Los Angeles' },
  '305': { state: 'FL', city: 'Miami' },
  '415': { state: 'CA', city: 'San Francisco' },
  '512': { state: 'TX', city: 'Austin' },
  '646': { state: 'NY', city: 'New York' },
  '702': { state: 'NV', city: 'Las Vegas' },
};

const availableShopNumbers = `
  WITH shortest_active_plan AS (
    SELECT min(days)::int AS days FROM lease_plans WHERE storefront_id='ownline' AND active
  ), available_numbers AS (
    SELECT sh.id AS shop_id, substring(n.phone_number FROM 3 FOR 3) AS area_code
    FROM shops sh
    JOIN agents g ON g.id=sh.agent_id
    JOIN users u ON u.id=g.user_id
    JOIN pc_agent_identities i ON i.agent_id=g.id AND i.user_id=g.user_id AND i.site_id='ownline'
    JOIN upstream_accounts a ON a.id=sh.connection_id AND a.agent_id=g.id AND a.owner_kind='AGENT'
      AND a.storefront_id='ownline' AND a.application_id=i.application_id AND a.issuer=i.issuer AND a.subject=i.subject
    CROSS JOIN shortest_active_plan plan
    JOIN phone_numbers n ON n.upstream_account_id=a.id
    WHERE sh.site_id='ownline' AND sh.status='ACTIVE'
      AND i.application_id=$2 AND i.issuer=$3
      AND g.status='ACTIVE' AND u.role='USER' AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
      AND a.provider=$1 AND NOT a.historical_only AND a.status='ACTIVE' AND a.auth_status='ACTIVE'
      AND a.access_expires_at>now() AND 'NUMBER_LEASE'=ANY(a.capabilities) AND 'NUMBER_LEASE'=ANY(a.enabled_capabilities)
      AND n.region_id='us' AND n.phone_number ~ '^\\+1[2-9][0-9]{2}[2-9][0-9]{6}$'
      AND n.resource_status IN ('LOCAL','ONLINE') AND NOT n.source_missing AND NOT n.manual_hold AND n.sale_enabled
      AND 'NUMBER_LEASE'=ANY(n.pc_capabilities)
      AND EXISTS(SELECT 1 FROM provider_resource_bindings b WHERE b.number_id=n.id AND b.provider=a.provider
        AND b.external_project_id IS NULL AND length(trim(b.external_number_id))>0)
      AND NOT EXISTS(SELECT 1 FROM pc_connection_issues connection_issue WHERE connection_issue.connection_id=a.id AND connection_issue.number_id=n.id AND connection_issue.resolved_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM ownline_number_locks number_lock WHERE number_lock.number_id=n.id AND number_lock.expires_at>now())
      AND NOT EXISTS(SELECT 1 FROM ownline_leases active_lease WHERE active_lease.number_id=n.id AND active_lease.status IN ('ACTIVE','HELD'))
      AND NOT EXISTS(SELECT 1 FROM ownline_number_releases pending_release WHERE pending_release.number_id=n.id AND pending_release.relisted_at IS NULL)
      AND plan.days IS NOT NULL
      AND (n.resource_expires_at IS NULL OR (isfinite(n.resource_expires_at)
        AND n.resource_expires_at>=now()+plan.days*interval '1 day'))
  )`;

type ShopStatus = 'ACTIVE' | 'SUSPENDED';
type AdminShopRow = {
  id: string; slug: string | null; kind: 'OFFICIAL' | 'AGENT'; status: ShopStatus;
  agent: string; name: string | null; available: number; created_at: Date;
};
type ShopProfileRow = {
  id: string; status: ShopStatus; slug: string; name: string; intro: string; contact: string; footer: string; theme: OwnlineShopProfileInput['theme'];
};
type PgFailure = { code?: unknown; constraint?: unknown };

function failureCode(error: unknown, constraint: string) {
  return typeof error === 'object' && error !== null && 'code' in error && 'constraint' in error
    && (error as PgFailure).code === '23505' && (error as PgFailure).constraint === constraint;
}

function profileView(row: ShopProfileRow) {
  return { name: row.name, intro: row.intro, contact: row.contact, footer: row.footer, theme: row.theme };
}

@Injectable()
export class OwnlineShops {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  // Mock connections are a local-sandbox provider only; production OwnLine deployment validation requires real PC.
  private get shopProvider(): 'pingcode' | 'pingcode-mock' | null {
    if (this.environment.pcProvider === 'pingcode-mock' && this.environment.values.NODE_ENV === 'production') return null;
    return this.environment.pcProvider;
  }

  private mapAdminShop(row: AdminShopRow) {
    return {
      id: row.id, slug: row.slug, kind: row.kind, status: row.status, agent: row.agent,
      name: row.name, available: row.available, createdAt: row.created_at.toISOString(),
    };
  }

  private async adminShopById(id: string, client?: PoolClient) {
    const sql = `${availableShopNumbers}
      SELECT sh.id, profile.slug, sh.kind, sh.status, g.name AS agent, profile.name,
        COALESCE(counts.available,0)::int AS available, sh.created_at
      FROM shops sh JOIN agents g ON g.id=sh.agent_id
      LEFT JOIN ownline_shop_profiles profile ON profile.shop_id=sh.id
      LEFT JOIN (SELECT shop_id,count(*)::int AS available FROM available_numbers GROUP BY shop_id) counts ON counts.shop_id=sh.id
      WHERE sh.id=$4 AND sh.site_id='ownline'`;
    const values = [this.shopProvider, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, id];
    const result = client ? await client.query<AdminShopRow>(sql, values) : await this.db.query<AdminShopRow>(sql, values);
    const row = result.rows[0];
    if (!row) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
    return this.mapAdminShop(row);
  }

  async adminList() {
    const provider = this.shopProvider;
    const values = [provider, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER];
    const [shops, agents] = await Promise.all([
      this.db.query<AdminShopRow>(`${availableShopNumbers}
        SELECT sh.id, profile.slug, sh.kind, sh.status, g.name AS agent, profile.name,
          COALESCE(counts.available,0)::int AS available, sh.created_at
        FROM shops sh JOIN agents g ON g.id=sh.agent_id
        LEFT JOIN ownline_shop_profiles profile ON profile.shop_id=sh.id
        LEFT JOIN (SELECT shop_id,count(*)::int AS available FROM available_numbers GROUP BY shop_id) counts ON counts.shop_id=sh.id
        WHERE sh.site_id='ownline' ORDER BY sh.created_at DESC,sh.id`, values),
      this.db.query<{ id: string; name: string; has_shop: boolean }>(`SELECT g.id,g.name,
          EXISTS(SELECT 1 FROM shops sh WHERE sh.site_id='ownline' AND sh.agent_id=g.id AND sh.status='ACTIVE') AS has_shop
        FROM agents g JOIN users u ON u.id=g.user_id
        WHERE g.status='ACTIVE' AND u.role='USER' AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
          AND EXISTS(SELECT 1 FROM pc_agent_identities i JOIN upstream_accounts a ON a.agent_id=g.id
            AND a.storefront_id='ownline' AND a.owner_kind='AGENT'
            AND a.application_id=i.application_id AND a.issuer=i.issuer AND a.subject=i.subject
            WHERE i.agent_id=g.id AND i.user_id=g.user_id AND i.site_id='ownline'
              AND i.application_id=$1 AND i.issuer=$2 AND a.provider=$3 AND NOT a.historical_only
              AND a.status='ACTIVE' AND a.auth_status='ACTIVE' AND a.access_expires_at>now()
              AND 'NUMBER_LEASE'=ANY(a.capabilities) AND 'NUMBER_LEASE'=ANY(a.enabled_capabilities))
        ORDER BY g.name,g.id`, [this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, provider]),
    ]);
    return {
      items: shops.rows.map(row => this.mapAdminShop(row)),
      agents: agents.rows.map(row => ({ id: row.id, name: row.name, hasShop: row.has_shop })),
    };
  }

  async openShop(actorId: string, input: OwnlineOpenShopInput) {
    if (!this.shopProvider) throw new ApiFailure(409, 'AGENT_CONNECTION_REQUIRED', 'An active OwnLine agent connection is required');
    if (input.kind === 'AGENT' && (!input.slug || !input.profile)) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Agent shops require a slug and profile');
    }
    if (input.kind === 'OFFICIAL' && (input.slug !== undefined || input.profile !== undefined)) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Official shops do not use a white-label profile');
    }

    try {
      return await this.db.transaction(async client => {
        const { rows: [connection] } = await client.query<{ agent_id: string; connection_id: string }>(`SELECT g.id AS agent_id,a.id AS connection_id
          FROM agents g JOIN users u ON u.id=g.user_id
          JOIN pc_agent_identities i ON i.agent_id=g.id AND i.user_id=g.user_id AND i.site_id='ownline'
          JOIN upstream_accounts a ON a.agent_id=g.id AND a.owner_kind='AGENT' AND a.storefront_id='ownline'
            AND a.application_id=i.application_id AND a.issuer=i.issuer AND a.subject=i.subject
          WHERE g.id=$1 AND g.status='ACTIVE' AND u.role='USER' AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
            AND i.application_id=$2 AND i.issuer=$3 AND a.provider=$4 AND NOT a.historical_only
            AND a.status='ACTIVE' AND a.auth_status='ACTIVE' AND a.access_expires_at>now()
            AND 'NUMBER_LEASE'=ANY(a.capabilities) AND 'NUMBER_LEASE'=ANY(a.enabled_capabilities)
          FOR UPDATE OF g,u,a`, [input.agentId, this.environment.values.PC_APPLICATION_ID,
          this.environment.values.PC_ISSUER, this.shopProvider]);
        if (!connection) throw new ApiFailure(409, 'AGENT_CONNECTION_REQUIRED', 'An active trusted OwnLine agent connection is required');

        const { rows: [existingAgentShop] } = await client.query<{ id: string }>(`SELECT id FROM shops
          WHERE site_id='ownline' AND agent_id=$1 AND status='ACTIVE' FOR UPDATE`, [connection.agent_id]);
        if (existingAgentShop) throw new ApiFailure(409, 'SHOP_ALREADY_OPEN', 'This agent already has an active shop');
        if (input.kind === 'OFFICIAL') {
          const { rowCount } = await client.query(`SELECT id FROM shops WHERE site_id='ownline' AND kind='OFFICIAL' AND status='ACTIVE' FOR UPDATE`);
          if (rowCount) throw new ApiFailure(409, 'OFFICIAL_SHOP_EXISTS', 'An official shop is already active; suspend it first');
        }
        if (input.slug) {
          const { rowCount } = await client.query('SELECT 1 FROM ownline_shop_profiles WHERE slug=$1', [input.slug]);
          if (rowCount) throw new ApiFailure(409, 'SHOP_SLUG_TAKEN', 'This shop address is already in use');
        }

        const id = randomUUID();
        await client.query(`INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by)
          VALUES($1,'ownline',$2,$3,$4,$5)`, [id, input.kind, connection.agent_id, connection.connection_id, actorId]);
        if (input.kind === 'AGENT') {
          const profile = input.profile!;
          await client.query(`INSERT INTO ownline_shop_profiles(shop_id,slug,name,intro,contact,footer,theme,updated_by)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id, input.slug, profile.name, profile.intro, profile.contact, profile.footer, profile.theme, actorId]);
        }
        const after = { id, kind: input.kind, status: 'ACTIVE', agentId: connection.agent_id,
          connectionId: connection.connection_id, slug: input.slug ?? null, profile: input.profile ?? null };
        await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
          VALUES($1,'OWNLINE_SHOP_OPEN',$2,$3,NULL,$4::jsonb)`, [actorId, id, input.reason, JSON.stringify(after)]);
        return this.adminShopById(id, client);
      });
    } catch (error) {
      if (failureCode(error, 'ownline_shop_profiles_slug_key')) throw new ApiFailure(409, 'SHOP_SLUG_TAKEN', 'This shop address is already in use');
      if (failureCode(error, 'shops_one_active_official')) {
        throw new ApiFailure(409, 'OFFICIAL_SHOP_EXISTS', 'An official shop is already active; suspend it first');
      }
      if (failureCode(error, 'shops_one_active_per_agent')) {
        throw new ApiFailure(409, 'SHOP_ALREADY_OPEN', 'This agent already has an active shop');
      }
      throw error;
    }
  }

  async suspendShop(actorId: string, shopId: string, reason: string) {
    return this.db.transaction(async client => {
      const { rows: [before] } = await client.query<{ id: string; status: ShopStatus; kind: string; agent_id: string; connection_id: string }>(`SELECT id,status,kind,agent_id,connection_id
        FROM shops WHERE id=$1 AND site_id='ownline' FOR UPDATE`, [shopId]);
      if (!before) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
      if (before.status === 'SUSPENDED') throw new ApiFailure(409, 'SHOP_NOT_FOUND', 'A suspended shop cannot be reopened or suspended again');
      const { rows: [after] } = await client.query<{ id: string; status: ShopStatus; suspended_at: Date }>(`UPDATE shops
        SET status='SUSPENDED',suspended_at=now() WHERE id=$1 AND site_id='ownline' RETURNING id,status,suspended_at`, [shopId]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_SHOP_SUSPEND',$2,$3,$4::jsonb,$5::jsonb)`, [actorId, shopId, reason,
        JSON.stringify({ id: before.id, kind: before.kind, status: before.status, agentId: before.agent_id, connectionId: before.connection_id }),
        JSON.stringify({ id: after!.id, status: after!.status, suspendedAt: after!.suspended_at.toISOString() })]);
      return this.adminShopById(shopId, client);
    });
  }

  private async trustedAgentId(user: User) {
    if (user.authKind !== 'PINCLODE' || !user.agentId) throw new ApiFailure(403, 'AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    const { rows: [agent] } = await this.db.query<{ id: string }>(`SELECT g.id FROM agents g JOIN users u ON u.id=g.user_id
      JOIN pc_agent_identities i ON i.agent_id=g.id AND i.user_id=g.user_id
      WHERE g.id=$1 AND g.user_id=$2 AND g.status='ACTIVE' AND u.role='USER' AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
        AND i.site_id='ownline' AND i.application_id=$3 AND i.issuer=$4`,
    [user.agentId, user.id, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER]);
    if (!agent) throw new ApiFailure(403, 'AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    return agent.id;
  }

  async agentShop(user: User) {
    const agentId = await this.trustedAgentId(user);
    const { rows: [row] } = await this.db.query<ShopProfileRow>(`SELECT sh.id,sh.status,p.slug,p.name,p.intro,p.contact,p.footer,p.theme
      FROM shops sh JOIN ownline_shop_profiles p ON p.shop_id=sh.id
      WHERE sh.site_id='ownline' AND sh.kind='AGENT' AND sh.agent_id=$1
      ORDER BY (sh.status='ACTIVE') DESC,sh.created_at DESC,sh.id LIMIT 1`, [agentId]);
    return row ? { slug: row.slug, status: row.status, profile: profileView(row) } : null;
  }

  async updateAgentShop(user: User, input: OwnlineShopProfileInput) {
    const agentId = await this.trustedAgentId(user);
    return this.db.transaction(async client => {
      const { rows: [shop] } = await client.query<ShopProfileRow>(`SELECT sh.id,sh.status,p.slug,p.name,p.intro,p.contact,p.footer,p.theme
        FROM shops sh JOIN ownline_shop_profiles p ON p.shop_id=sh.id
        WHERE sh.site_id='ownline' AND sh.kind='AGENT' AND sh.agent_id=$1
        ORDER BY (sh.status='ACTIVE') DESC,sh.created_at DESC,sh.id LIMIT 1 FOR UPDATE OF sh,p`, [agentId]);
      if (!shop) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
      if (shop.status !== 'ACTIVE') throw new ApiFailure(409, 'SHOP_NOT_FOUND', 'A suspended shop profile cannot be changed');
      const next = { ...input };
      const { rows: [updated] } = await client.query<ShopProfileRow>(`UPDATE ownline_shop_profiles
        SET name=$2,intro=$3,contact=$4,footer=$5,theme=$6,updated_by=$7,updated_at=now()
        WHERE shop_id=$1 RETURNING shop_id AS id,$8::text AS status,slug,name,intro,contact,footer,theme`,
      [shop.id, next.name, next.intro, next.contact, next.footer, next.theme, user.id, shop.status]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_AGENT_SHOP_PROFILE',$2,'Agent updated own shop profile',$3::jsonb,$4::jsonb)`,
      [user.id, shop.id, JSON.stringify(profileView(shop)), JSON.stringify(profileView(updated!))]);
      return { slug: updated!.slug, status: updated!.status, profile: profileView(updated!) };
    });
  }

  async publicShowcase(slug: string) {
    const sql = `${availableShopNumbers}
      SELECT p.name,p.intro,p.contact,p.footer,p.theme,
        COALESCE(json_agg(json_build_object('code',areas.area_code,'available',areas.available) ORDER BY areas.area_code)
          FILTER (WHERE areas.area_code IS NOT NULL),'[]'::json) AS areas,
        COALESCE(sum(areas.available),0)::int AS total_available
      FROM ownline_shop_profiles p JOIN shops sh ON sh.id=p.shop_id
      LEFT JOIN (SELECT shop_id,area_code,count(*)::int AS available FROM available_numbers GROUP BY shop_id,area_code) areas
        ON areas.shop_id=sh.id
      WHERE p.slug=$4 AND sh.site_id='ownline' AND sh.kind='AGENT' AND sh.status='ACTIVE'
      GROUP BY p.shop_id,p.name,p.intro,p.contact,p.footer,p.theme`;
    const { rows: [row] } = await this.db.query<{ name: string; intro: string; contact: string; footer: string;
      theme: OwnlineShopProfileInput['theme']; areas: Array<{ code: string; available: number }>; total_available: number }>(sql,
    [this.shopProvider, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, slug]);
    if (!row) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
    return {
      name: row.name, intro: row.intro, contact: row.contact, footer: row.footer, theme: row.theme,
      areas: row.areas.map(area => ({ code: area.code, ...(areaLocations[area.code] ?? { state: '—', city: '—' }), available: area.available })),
      totalAvailable: row.total_available,
    };
  }
}
