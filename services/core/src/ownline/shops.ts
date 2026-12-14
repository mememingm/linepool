import { Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type { PoolClient } from 'pg';
import type {
  OwnlineAdminShopSummary, OwnlineAdminShopsQuery, OwnlineAgentOpenShopInput, OwnlineNumberStatus,
  OwnlineOpenShopInput, OwnlineShopBrand, OwnlineShopProfileInput, OwnlineSite,
} from '@linepool/contracts/ownline';
import type { User } from '@linepool/contracts';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { shopHasPlanSql, type SqlClient } from './commerce-common.js';
import { OwnlineScopes, RESERVED_SHOP_LABELS, normalizeHost, type OwnlineScope } from './scope.js';

const areaLocations: Record<string, { state: string; city: string }> = {
  '213': { state: 'CA', city: 'Los Angeles' },
  '305': { state: 'FL', city: 'Miami' },
  '415': { state: 'CA', city: 'San Francisco' },
  '512': { state: 'TX', city: 'Austin' },
  '646': { state: 'NY', city: 'New York' },
  '702': { state: 'NV', city: 'Las Vegas' },
};

function availableShopNumbers(sitePosition = 4) {
  const site = `$${sitePosition}`;
  return /* sql */ `
  WITH available_numbers AS (
    SELECT sh.id AS shop_id, substring(n.phone_number FROM 3 FOR 3) AS area_code
    FROM shops sh
    JOIN agents g ON g.id=sh.agent_id
    JOIN users u ON u.id=g.user_id
    JOIN pc_agent_identities i ON i.agent_id=g.id AND i.user_id=g.user_id AND i.site_id=${site}
    JOIN upstream_accounts a ON a.id=sh.connection_id AND a.agent_id=g.id AND a.owner_kind='AGENT'
      AND a.storefront_id=${site} AND a.application_id=i.application_id AND a.issuer=i.issuer AND a.subject=i.subject
    JOIN phone_numbers n ON n.upstream_account_id=a.id
    JOIN ownline_number_listings listing ON listing.number_id=n.id AND listing.shop_id=sh.id AND listing.listed
    WHERE sh.site_id=${site} AND sh.status='ACTIVE'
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
      AND ${shopHasPlanSql('sh.id')}
      AND (n.resource_expires_at IS NULL OR (isfinite(n.resource_expires_at) AND n.resource_expires_at>now()))
  )`;
}

type ShopStatus = 'ACTIVE' | 'SUSPENDED';
type AdminShopRow = {
  id: string; slug: string | null; kind: 'OFFICIAL' | 'AGENT'; status: ShopStatus;
  agent: string; name: string | null; available: number; created_at: Date;
  primary_host: string | null; connection_id: string;
  leased_count?: number; held_count?: number; buyer_count?: number; domain_count?: number;
  connection_status?: string | null; connection_problem?: string | null; open_issue_count?: number;
};
type ShopProfileRow = {
  id: string; status: ShopStatus; kind: 'OFFICIAL' | 'AGENT'; slug: string | null; name: string | null; intro: string | null;
  contact: string | null; footer: string | null; theme: OwnlineShopProfileInput['theme'] | null; brand_color: string | null;
  logo_asset_id: string | null; favicon_asset_id: string | null; agent_name: string; primary_host: string | null;
};
/** Agent shop identity used by every self-service endpoint. */
export type AgentShopRef = { agentId: string; shopId: string; connectionId: string; status: ShopStatus; kind: 'OFFICIAL' | 'AGENT' };

const profileSelect = `SELECT sh.id,sh.status,sh.kind,p.slug,p.name,p.intro,p.contact,p.footer,p.theme,p.brand_color,
    p.logo_asset_id,p.favicon_asset_id,g.name AS agent_name,
    (SELECT d.hostname FROM ownline_shop_domains d WHERE d.shop_id=sh.id AND d.status='ACTIVE' AND d.is_primary) AS primary_host
  FROM shops sh JOIN agents g ON g.id=sh.agent_id LEFT JOIN ownline_shop_profiles p ON p.shop_id=sh.id`;

const assetUrl = (id: string | null) => id ? `/api/ownline/shop-assets/${id}` : null;
const imageTypes: Record<string, (bytes: Buffer) => boolean> = {
  'image/png': bytes => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': bytes => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  'image/webp': bytes => bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP',
  'image/x-icon': bytes => bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0,
};
export const MAX_SHOP_ASSET_BYTES = 524288;
type PgFailure = { code?: unknown; constraint?: unknown };

function failureCode(error: unknown, constraint: string) {
  return typeof error === 'object' && error !== null && 'code' in error && 'constraint' in error
    && (error as PgFailure).code === '23505' && (error as PgFailure).constraint === constraint;
}

function hasShopPaymentFileConfig(filePath: string | undefined, shopId: string): boolean {
  if (!filePath) return false;
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) && Object.hasOwn(raw, shopId);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ENOENT') {
      return false;
    }
    return true;
  }
}

function profileView(row: ShopProfileRow): OwnlineShopProfileInput {
  return { name: row.name ?? row.agent_name, intro: row.intro ?? '', contact: row.contact ?? '', footer: row.footer ?? '',
    theme: row.theme ?? 'teal', brandColor: row.brand_color };
}

function brandView(row: ShopProfileRow): OwnlineShopBrand {
  return { ...profileView(row), logoUrl: assetUrl(row.logo_asset_id), faviconUrl: assetUrl(row.favicon_asset_id) };
}

@Injectable()
export class OwnlineShops {
  private paymentCache: { path: string; mtimeMs: number; entries: Map<string, { enabled: boolean }> } | null = null;

  constructor(private readonly db: Database, private readonly environment: Environment, private readonly scopes: OwnlineScopes) {}

  // Mock connections are a local-sandbox provider only; production OwnLine deployment validation requires real PC.
  private get shopProvider(): 'pingcode' | 'pingcode-mock' | null {
    if (this.environment.pcProvider === 'pingcode-mock' && this.environment.values.NODE_ENV === 'production') return null;
    return this.environment.pcProvider;
  }

  /** Mtime-cached map of shopId -> { enabled } from OWNLINE_SHOP_PAYMENTS_FILE; avoids circular DI and N+1 reads. */
  private paymentEntries(): Map<string, { enabled: boolean }> {
    const filePath = this.environment.values.OWNLINE_SHOP_PAYMENTS_FILE;
    if (!filePath) return new Map();
    let mtimeMs: number;
    try { mtimeMs = statSync(filePath).mtimeMs; } catch { return new Map(); }
    if (this.paymentCache && this.paymentCache.path === filePath && this.paymentCache.mtimeMs === mtimeMs) {
      return this.paymentCache.entries;
    }
    try {
      const raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
      const entries = new Map<string, { enabled: boolean }>();
      if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
        for (const [shopId, entry] of Object.entries(raw)) {
          if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
            const enabled = 'enabled' in entry ? Boolean((entry as { enabled?: unknown }).enabled) : true;
            entries.set(shopId, { enabled });
          }
        }
      }
      this.paymentCache = { path: filePath, mtimeMs, entries };
    } catch {
      if (!this.paymentCache || this.paymentCache.path !== filePath) {
        this.paymentCache = { path: filePath, mtimeMs, entries: new Map() };
      }
    }
    return this.paymentCache.entries;
  }

  private mapAdminShop(row: AdminShopRow, payments = this.paymentEntries()) {
    const shopHost = row.kind === 'OFFICIAL'
      ? (this.environment.values.WEB_ORIGIN ? normalizeHost(new URL(this.environment.values.WEB_ORIGIN).host) : null)
      : this.scopes.shopHost(row.slug, row.primary_host);
    const paymentEnabled = row.kind === 'OFFICIAL' ? true : Boolean(payments.get(row.id)?.enabled);
    return {
      id: row.id, slug: row.slug, kind: row.kind, status: row.status, agent: row.agent,
      name: row.name, available: row.available, createdAt: row.created_at.toISOString(),
      shopHost, primaryHost: row.primary_host, connectionId: row.connection_id,
      availableCount: row.available,
      leasedCount: row.leased_count ?? 0,
      heldCount: row.held_count ?? 0,
      buyerCount: row.buyer_count ?? 0,
      domainCount: row.domain_count ?? 0,
      connectionStatus: row.connection_status ?? null,
      connectionProblem: row.connection_problem ?? null,
      openIssueCount: row.open_issue_count ?? 0,
      paymentEnabled,
    };
  }

  private async adminShopById(id: string, client?: PoolClient) {
    const sql = `${availableShopNumbers(4)},
      official_owner AS (
        SELECT id FROM shops WHERE site_id=$4 AND kind='OFFICIAL'
        ORDER BY (status='ACTIVE') DESC, created_at DESC, id LIMIT 1
      )
      SELECT sh.id, profile.slug, sh.kind, sh.status, g.name AS agent, profile.name,
        COALESCE(counts.available,0)::int AS available, sh.created_at, sh.connection_id,
        (SELECT d.hostname FROM ownline_shop_domains d WHERE d.shop_id=sh.id AND d.status='ACTIVE' AND d.is_primary) AS primary_host,
        (SELECT count(*) FILTER (WHERE l.expires_at>now())::int FROM ownline_leases l WHERE l.shop_id=sh.id AND l.status IN ('ACTIVE','HELD')) AS leased_count,
        (SELECT count(*) FILTER (WHERE l.expires_at<=now() AND l.hold_until>now())::int FROM ownline_leases l WHERE l.shop_id=sh.id AND l.status IN ('ACTIVE','HELD')) AS held_count,
        CASE WHEN sh.kind='OFFICIAL'
          THEN CASE WHEN sh.id=(SELECT id FROM official_owner)
            THEN (SELECT count(*)::int FROM users u WHERE u.auth_kind='LOCAL' AND u.role='USER' AND u.shop_id IS NULL)
            ELSE 0 END
          ELSE (SELECT count(*)::int FROM users u WHERE u.auth_kind='LOCAL' AND u.role='USER' AND u.shop_id=sh.id) END AS buyer_count,
        (SELECT count(*)::int FROM ownline_shop_domains d WHERE d.shop_id=sh.id AND d.status<>'DISABLED') AS domain_count,
        CASE WHEN ua.polling_paused_at IS NOT NULL THEN 'PAUSED' ELSE ua.auth_status END AS connection_status,
        ua.problem AS connection_problem,
        (SELECT count(*)::int FROM pc_connection_issues pci WHERE pci.connection_id=sh.connection_id AND pci.resolved_at IS NULL) AS open_issue_count
      FROM shops sh JOIN agents g ON g.id=sh.agent_id
      LEFT JOIN upstream_accounts ua ON ua.id=sh.connection_id
      LEFT JOIN ownline_shop_profiles profile ON profile.shop_id=sh.id
      LEFT JOIN (SELECT shop_id,count(*)::int AS available FROM available_numbers GROUP BY shop_id) counts ON counts.shop_id=sh.id
      WHERE sh.id=$5 AND sh.site_id=$4`;
    const values = [this.shopProvider, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, this.environment.siteId, id];
    const result = client ? await client.query<AdminShopRow>(sql, values) : await this.db.query<AdminShopRow>(sql, values);
    const row = result.rows[0];
    if (!row) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
    return this.mapAdminShop(row);
  }

  async adminList(query: OwnlineAdminShopsQuery = {}) {
    const provider = this.shopProvider;
    const search = query.search?.trim() || null;
    const status = query.status ?? null;
    const kind = query.kind ?? null;
    const values = [provider, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, this.environment.siteId, status, kind, search];
    const [shops, agents] = await Promise.all([
      this.db.query<AdminShopRow>(`${availableShopNumbers(4)},
        avail_counts AS (
          SELECT shop_id, count(*)::int AS available FROM available_numbers GROUP BY shop_id
        ),
        lease_counts AS (
          SELECT shop_id,
            count(*) FILTER (WHERE expires_at>now())::int AS leased_count,
            count(*) FILTER (WHERE expires_at<=now() AND hold_until>now())::int AS held_count
          FROM ownline_leases
          WHERE status IN ('ACTIVE','HELD')
          GROUP BY shop_id
        ),
        agent_buyers AS (
          SELECT shop_id, count(*)::int AS buyer_count
          FROM users
          WHERE auth_kind='LOCAL' AND role='USER' AND shop_id IS NOT NULL
          GROUP BY shop_id
        ),
        official_owner AS (
          SELECT id FROM shops WHERE site_id=$4 AND kind='OFFICIAL'
          ORDER BY (status='ACTIVE') DESC, created_at DESC, id LIMIT 1
        ),
        official_buyers AS (
          SELECT count(*)::int AS buyer_count
          FROM users
          WHERE auth_kind='LOCAL' AND role='USER' AND shop_id IS NULL
        ),
        domain_stats AS (
          SELECT shop_id,
            count(*) FILTER (WHERE status<>'DISABLED')::int AS domain_count,
            max(hostname) FILTER (WHERE status='ACTIVE' AND is_primary) AS primary_host
          FROM ownline_shop_domains
          GROUP BY shop_id
        ),
        issue_counts AS (
          SELECT connection_id, count(*)::int AS open_issue_count
          FROM pc_connection_issues
          WHERE resolved_at IS NULL
          GROUP BY connection_id
        ),
        current_shops AS (
          SELECT DISTINCT ON (s.agent_id) s.id
          FROM shops s
          WHERE s.site_id=$4
          ORDER BY s.agent_id, (s.status='ACTIVE') DESC, COALESCE(s.suspended_at, s.created_at) DESC, s.created_at DESC, s.id DESC
        )
        SELECT sh.id, profile.slug, sh.kind, sh.status, g.name AS agent, profile.name,
          COALESCE(counts.available,0)::int AS available, sh.created_at, sh.connection_id,
          ds.primary_host,
          COALESCE(lc.leased_count,0)::int AS leased_count,
          COALESCE(lc.held_count,0)::int AS held_count,
          CASE WHEN sh.kind='OFFICIAL'
            THEN CASE WHEN sh.id=(SELECT id FROM official_owner) THEN COALESCE((SELECT buyer_count FROM official_buyers),0) ELSE 0 END
            ELSE COALESCE(ab.buyer_count,0) END::int AS buyer_count,
          COALESCE(ds.domain_count,0)::int AS domain_count,
          CASE WHEN ua.polling_paused_at IS NOT NULL THEN 'PAUSED' ELSE ua.auth_status END AS connection_status,
          ua.problem AS connection_problem,
          COALESCE(ic.open_issue_count,0)::int AS open_issue_count
        FROM shops sh
        JOIN current_shops cs ON cs.id=sh.id
        JOIN agents g ON g.id=sh.agent_id
        LEFT JOIN upstream_accounts ua ON ua.id=sh.connection_id
        LEFT JOIN ownline_shop_profiles profile ON profile.shop_id=sh.id
        LEFT JOIN avail_counts counts ON counts.shop_id=sh.id
        LEFT JOIN lease_counts lc ON lc.shop_id=sh.id
        LEFT JOIN agent_buyers ab ON ab.shop_id=sh.id
        LEFT JOIN domain_stats ds ON ds.shop_id=sh.id
        LEFT JOIN issue_counts ic ON ic.connection_id=sh.connection_id
        WHERE sh.site_id=$4
          AND ($5::text IS NULL OR sh.status=$5)
          AND ($6::text IS NULL OR sh.kind=$6)
          AND ($7::text IS NULL
            OR strpos(lower(COALESCE(profile.name,'')),lower($7))>0
            OR strpos(lower(g.name),lower($7))>0
            OR strpos(lower(COALESCE(profile.slug,'')),lower($7))>0
            OR strpos(lower(COALESCE(ds.primary_host,'')),lower($7))>0
            OR strpos(sh.id::text,lower($7))>0)
        ORDER BY (sh.kind='OFFICIAL') DESC, (sh.status='ACTIVE') DESC, sh.created_at DESC, sh.id`, values),
      this.db.query<{ id: string; name: string; has_shop: boolean }>(`SELECT g.id,g.name,
          EXISTS(SELECT 1 FROM shops sh WHERE sh.site_id=$4 AND sh.agent_id=g.id AND sh.status='ACTIVE') AS has_shop
        FROM agents g JOIN users u ON u.id=g.user_id
        WHERE g.status='ACTIVE' AND u.role='USER' AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
          AND EXISTS(SELECT 1 FROM pc_agent_identities i JOIN upstream_accounts a ON a.agent_id=g.id
            AND a.storefront_id=$4 AND a.owner_kind='AGENT'
            AND a.application_id=i.application_id AND a.issuer=i.issuer AND a.subject=i.subject
            WHERE i.agent_id=g.id AND i.user_id=g.user_id AND i.site_id=$4
              AND i.application_id=$1 AND i.issuer=$2 AND a.provider=$3 AND NOT a.historical_only
              AND a.status='ACTIVE' AND a.auth_status='ACTIVE' AND a.access_expires_at>now()
              AND 'NUMBER_LEASE'=ANY(a.capabilities) AND 'NUMBER_LEASE'=ANY(a.enabled_capabilities))
        ORDER BY g.name,g.id`, [this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, provider, this.environment.siteId]),
    ]);
    const payments = this.paymentEntries();
    return {
      items: shops.rows.map(row => this.mapAdminShop(row, payments)),
      agents: agents.rows.map(row => ({ id: row.id, name: row.name, hasShop: row.has_shop })),
    };
  }

  /** Single-shop 360° summary for the admin drawer. */
  async adminSummary(shopId: string): Promise<OwnlineAdminShopSummary> {
    const { rows: [base] } = await this.db.query<{
      id: string; kind: 'OFFICIAL' | 'AGENT'; status: ShopStatus; agent_id: string; agent: string;
      connection_id: string; created_at: Date; suspended_at: Date | null; is_official_owner: boolean;
      slug: string | null; name: string | null; intro: string | null; contact: string | null; theme: string | null;
      conn_external_account_id: string | null; conn_status: string | null; conn_auth_status: string | null;
      conn_problem: string | null; conn_last_synced_at: Date | null; conn_refresh_expires_at: Date | null;
      conn_polling_paused_at: Date | null; conn_polling_pause_reason: string | null;
    }>(`SELECT sh.id, sh.kind, sh.status, sh.agent_id, g.name AS agent, sh.connection_id,
          sh.created_at, sh.suspended_at,
          (sh.id = (SELECT id FROM shops WHERE site_id=$2 AND kind='OFFICIAL'
            ORDER BY (status='ACTIVE') DESC, created_at DESC, id LIMIT 1)) IS TRUE AS is_official_owner,
          p.slug, p.name, p.intro, p.contact, p.theme,
          ua.external_account_id AS conn_external_account_id, ua.status AS conn_status,
          ua.auth_status AS conn_auth_status, ua.problem AS conn_problem,
          ua.last_synced_at AS conn_last_synced_at, ua.refresh_expires_at AS conn_refresh_expires_at,
          ua.polling_paused_at AS conn_polling_paused_at, ua.polling_pause_reason AS conn_polling_pause_reason
        FROM shops sh
        JOIN agents g ON g.id=sh.agent_id
        LEFT JOIN ownline_shop_profiles p ON p.shop_id=sh.id
        LEFT JOIN upstream_accounts ua ON ua.id=sh.connection_id
        WHERE sh.id=$1 AND sh.site_id=$2`, [shopId, this.environment.siteId]);
    if (!base) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');

    const [domainsRes, issuesRes, numbersRes, buyersRes, ordersRes, paymentAuditRes] = await Promise.all([
      this.db.query<{
        id: string; hostname: string; status: 'PENDING' | 'VERIFIED' | 'ACTIVE' | 'REDIRECTING' | 'DISABLED';
        is_primary: boolean; redirect_until: Date | null; created_at: Date;
      }>(`SELECT id, hostname, status, is_primary, redirect_until, created_at
          FROM ownline_shop_domains
          WHERE shop_id=$1
          ORDER BY is_primary DESC, (status='DISABLED') ASC, created_at DESC`, [shopId]),
      this.db.query<{
        number_id: string; phone_number: string; kind: string; last_seen_at: Date;
        lease_status: string | null; total_count: number;
      }>(`WITH ranked AS (
            SELECT i.number_id, n.phone_number, i.kind, i.last_seen_at, l.status AS lease_status,
              count(*) OVER ()::int AS total_count,
              row_number() OVER (ORDER BY i.last_seen_at DESC, i.number_id) AS rn
            FROM pc_connection_issues i
            JOIN phone_numbers n ON n.id=i.number_id
            LEFT JOIN ownline_leases l ON l.number_id=i.number_id AND l.status IN ('ACTIVE','HELD')
            WHERE i.connection_id=$1 AND i.resolved_at IS NULL
          )
          SELECT number_id, phone_number, kind, last_seen_at, lease_status, total_count
          FROM ranked WHERE rn<=5 ORDER BY rn`, [base.connection_id]),
      this.db.query<{ status: OwnlineNumberStatus; count: number }>(`SELECT status, count(*)::int AS count FROM (
            SELECT CASE
              WHEN lease.id IS NOT NULL AND lease.expires_at>now() THEN 'LEASED'
              WHEN lease.id IS NOT NULL AND lease.hold_until>now() THEN 'HELD'
              WHEN release.id IS NOT NULL THEN 'PENDING'
              WHEN number_lock.id IS NOT NULL THEN 'LOCKED'
              WHEN sh.status='ACTIVE' AND account.status='ACTIVE' AND account.auth_status='ACTIVE'
                AND account.access_expires_at>now() AND NOT account.historical_only
                AND account.capabilities @> ARRAY['NUMBER_LEASE']::text[]
                AND account.enabled_capabilities @> ARRAY['NUMBER_LEASE']::text[]
                AND n.resource_status IN ('LOCAL','ONLINE') AND NOT n.source_missing AND n.sale_enabled AND NOT n.manual_hold
                AND n.pc_capabilities @> ARRAY['NUMBER_LEASE']::text[]
                AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now())
                AND ${shopHasPlanSql('sh.id')}
                AND COALESCE(listing.listed,false)
                THEN 'AVAILABLE'
              ELSE 'UNAVAILABLE'
            END AS status
            FROM phone_numbers n
            JOIN upstream_accounts account ON account.id=n.upstream_account_id
            JOIN shops sh ON sh.id=$1 AND sh.connection_id=account.id
            LEFT JOIN ownline_number_listings listing ON listing.number_id=n.id AND listing.shop_id=sh.id
            LEFT JOIN ownline_leases lease ON lease.number_id=n.id AND lease.status IN ('ACTIVE','HELD')
            LEFT JOIN ownline_number_locks number_lock ON number_lock.number_id=n.id AND number_lock.expires_at>now()
            LEFT JOIN ownline_number_releases release ON release.number_id=n.id AND release.relisted_at IS NULL
            WHERE n.upstream_account_id=$2
          ) t GROUP BY status`, [shopId, base.connection_id]),
      this.db.query<{ total: number; active_leases: number }>(`SELECT
          (SELECT count(*)::int FROM users u WHERE u.auth_kind='LOCAL' AND u.role='USER'
            AND (($2::text='OFFICIAL' AND $3::boolean AND u.shop_id IS NULL) OR ($2::text='AGENT' AND u.shop_id=$1))) AS total,
          (SELECT count(*)::int FROM ownline_leases l WHERE l.shop_id=$1 AND l.status IN ('ACTIVE','HELD') AND l.hold_until>now()) AS active_leases`,
      [shopId, base.kind, base.is_official_owner]),
      this.db.query<{ count_7d: number; spend_7d: string | number; count_30d: number; spend_30d: string | number }>(`SELECT
          count(*) FILTER (WHERE o.created_at>=now()-interval '7 days')::int AS count_7d,
          COALESCE(sum(CASE WHEN o.created_at>=now()-interval '7 days' THEN
            CASE WHEN COALESCE(o.request_payload->>'kind','')='TRIAL' THEN 0 ELSE COALESCE(f.cash_points,o.total_points) END
          ELSE 0 END),0)::bigint AS spend_7d,
          count(*)::int AS count_30d,
          COALESCE(sum(CASE WHEN COALESCE(o.request_payload->>'kind','')='TRIAL' THEN 0 ELSE COALESCE(f.cash_points,o.total_points) END),0)::bigint AS spend_30d
        FROM orders o
        JOIN users u ON u.id=o.user_id
        LEFT JOIN ownline_order_funding f ON f.order_id=o.id AND f.released_at IS NULL
        WHERE o.product_type='OWNLINE' AND o.sales_storefront_id=$4
          AND o.fulfillment_status='COMPLETED'
          AND o.created_at>=now()-interval '30 days'
          AND (($2::text='OFFICIAL' AND $3::boolean AND u.shop_id IS NULL) OR ($2::text='AGENT' AND u.shop_id=$1))`,
      [shopId, base.kind, base.is_official_owner, this.environment.siteId]),
      base.kind === 'AGENT'
        ? this.db.query<{ action: string; after_data: Record<string, unknown> | null; reason: string; created_at: Date }>(
          `SELECT action, after_data, reason, created_at FROM admin_audit
            WHERE target_id=$1 AND action IN ('OWNLINE_PAYMENT_APPLY','OWNLINE_PAYMENT_REVIEW')
            ORDER BY created_at DESC, id DESC LIMIT 20`, [`shop/${shopId}`])
        : Promise.resolve({ rows: [] }),
    ]);

    const numbers: OwnlineAdminShopSummary['numbers'] = {
      total: 0, AVAILABLE: 0, LOCKED: 0, LEASED: 0, HELD: 0, PENDING: 0, UNAVAILABLE: 0,
    };
    for (const row of numbersRes.rows) {
      numbers[row.status] = row.count;
      numbers.total += row.count;
    }

    const primaryHost = domainsRes.rows.find(d => d.status === 'ACTIVE' && d.is_primary)?.hostname ?? null;
    const shopHost = base.kind === 'OFFICIAL'
      ? (this.environment.values.WEB_ORIGIN ? normalizeHost(new URL(this.environment.values.WEB_ORIGIN).host) : null)
      : this.scopes.shopHost(base.slug, primaryHost);
    const payments = this.paymentEntries();
    const paymentEntry = payments.get(shopId);
    const openIssueCount = issuesRes.rows[0]?.total_count ?? 0;

    let payment: OwnlineAdminShopSummary['payment'];
    if (base.kind === 'OFFICIAL') {
      payment = { status: 'OFFICIAL', appliedAt: null, reviewedAt: null, reviewReason: null };
    } else {
      const apply = paymentAuditRes.rows.find(r => r.action === 'OWNLINE_PAYMENT_APPLY') ?? null;
      const latestReview = paymentAuditRes.rows.find(r => r.action === 'OWNLINE_PAYMENT_REVIEW') ?? null;
      const review = latestReview && (!apply || latestReview.created_at >= apply.created_at) ? latestReview : null;
      let status: OwnlineAdminShopSummary['payment']['status'] = 'NONE';
      if (paymentEntry?.enabled) status = 'ACTIVE';
      else if (paymentEntry && !paymentEntry.enabled) status = 'DISABLED';
      else if (review?.after_data?.decision === 'REJECTED') status = 'REJECTED';
      else if (apply) status = 'PENDING';
      payment = {
        status,
        appliedAt: apply?.created_at.toISOString() ?? null,
        reviewedAt: review?.created_at.toISOString() ?? null,
        reviewReason: review?.reason ?? null,
      };
    }

    const ordersRow = ordersRes.rows[0];
    const buyersRow = buyersRes.rows[0];
    const activeDomainCount = domainsRes.rows.filter(d => d.status !== 'DISABLED').length;

    return {
      shop: {
        id: base.id,
        slug: base.slug,
        kind: base.kind,
        status: base.status,
        agentId: base.agent_id,
        agent: base.agent,
        name: base.name,
        available: numbers.AVAILABLE,
        createdAt: base.created_at.toISOString(),
        suspendedAt: base.suspended_at?.toISOString() ?? null,
        intro: base.intro,
        contact: base.contact,
        theme: base.theme,
        shopHost,
        primaryHost,
        connectionId: base.connection_id,
        availableCount: numbers.AVAILABLE,
        leasedCount: numbers.LEASED,
        heldCount: numbers.HELD,
        buyerCount: buyersRow?.total ?? 0,
        domainCount: activeDomainCount,
        connectionStatus: base.conn_polling_paused_at ? 'PAUSED' : (base.conn_auth_status ?? null),
        connectionProblem: base.conn_problem ?? null,
        openIssueCount,
        paymentEnabled: base.kind === 'OFFICIAL' ? true : Boolean(paymentEntry?.enabled),
      },
      domains: domainsRes.rows.map(d => ({
        id: d.id,
        hostname: d.hostname,
        status: d.status,
        isPrimary: d.is_primary,
        redirectUntil: d.redirect_until?.toISOString() ?? null,
        createdAt: d.created_at.toISOString(),
      })),
      connection: base.conn_external_account_id ? {
        id: base.connection_id,
        externalAccountId: base.conn_external_account_id,
        status: base.conn_status ?? 'UNKNOWN',
        authStatus: base.conn_auth_status ?? 'UNKNOWN',
        problem: base.conn_problem,
        lastSyncedAt: base.conn_last_synced_at?.toISOString() ?? null,
        refreshExpiresAt: base.conn_refresh_expires_at?.toISOString() ?? null,
        pollingPausedAt: base.conn_polling_paused_at?.toISOString() ?? null,
        pollingPauseReason: base.conn_polling_pause_reason,
        openIssueCount,
        openIssues: issuesRes.rows.map(iss => ({
          numberId: iss.number_id,
          phoneNumber: iss.phone_number,
          kind: iss.kind,
          lastSeenAt: iss.last_seen_at.toISOString(),
          leaseStatus: iss.lease_status,
        })),
      } : null,
      numbers,
      buyers: {
        total: buyersRow?.total ?? 0,
        activeLeases: buyersRow?.active_leases ?? 0,
      },
      orders: {
        count7d: ordersRow?.count_7d ?? 0,
        spend7d: Number(ordersRow?.spend_7d ?? 0),
        count30d: ordersRow?.count_30d ?? 0,
        spend30d: Number(ordersRow?.spend_30d ?? 0),
      },
      payment,
    };
  }

  async openShop(actorId: string, input: OwnlineOpenShopInput) {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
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
          JOIN pc_agent_identities i ON i.agent_id=g.id AND i.user_id=g.user_id AND i.site_id=$5
          JOIN upstream_accounts a ON a.agent_id=g.id AND a.owner_kind='AGENT' AND a.storefront_id=$5
            AND a.application_id=i.application_id AND a.issuer=i.issuer AND a.subject=i.subject
          WHERE g.id=$1 AND g.status='ACTIVE' AND u.role='USER' AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
            AND i.application_id=$2 AND i.issuer=$3 AND a.provider=$4 AND NOT a.historical_only
            AND a.status='ACTIVE' AND a.auth_status='ACTIVE' AND a.access_expires_at>now()
            AND 'NUMBER_LEASE'=ANY(a.capabilities) AND 'NUMBER_LEASE'=ANY(a.enabled_capabilities)
          FOR UPDATE OF g,u,a`, [input.agentId, this.environment.values.PC_APPLICATION_ID,
          this.environment.values.PC_ISSUER, this.shopProvider, this.environment.siteId]);
        if (!connection) throw new ApiFailure(409, 'AGENT_CONNECTION_REQUIRED', 'An active trusted OwnLine agent connection is required');

        const { rows: [existingAgentShop] } = await client.query<{ id: string }>(`SELECT id FROM shops
          WHERE site_id=$2 AND agent_id=$1 AND status='ACTIVE' FOR UPDATE`, [connection.agent_id, this.environment.siteId]);
        if (existingAgentShop) throw new ApiFailure(409, 'SHOP_ALREADY_OPEN', 'This agent already has an active shop');
        if (input.kind === 'OFFICIAL') {
          const { rowCount } = await client.query(`SELECT id FROM shops WHERE site_id=$1 AND kind='OFFICIAL' AND status='ACTIVE' FOR UPDATE`, [this.environment.siteId]);
          if (rowCount) throw new ApiFailure(409, 'OFFICIAL_SHOP_EXISTS', 'An official shop is already active; suspend it first');
        }
        if (input.slug) {
          if (RESERVED_SHOP_LABELS.has(input.slug)) throw new ApiFailure(409, 'SHOP_SLUG_TAKEN', 'This shop address is already in use');
          const { rowCount } = await client.query('SELECT 1 FROM ownline_shop_profiles WHERE slug=$1', [input.slug]);
          if (rowCount) throw new ApiFailure(409, 'SHOP_SLUG_TAKEN', 'This shop address is already in use');
        }

        const id = randomUUID();
        await client.query(`INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by)
          VALUES($1,$2,$3,$4,$5,$6)`, [id, this.environment.siteId, input.kind, connection.agent_id, connection.connection_id, actorId]);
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
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const result = await this.db.transaction(async client => {
      const { rows: [before] } = await client.query<{ id: string; status: ShopStatus; kind: string; agent_id: string; connection_id: string }>(`SELECT id,status,kind,agent_id,connection_id
        FROM shops WHERE id=$1 AND site_id=$2 FOR UPDATE`, [shopId, this.environment.siteId]);
      if (!before) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
      if (before.status === 'SUSPENDED') throw new ApiFailure(409, 'SHOP_NOT_FOUND', 'A suspended shop cannot be reopened or suspended again');
      const { rows: [after] } = await client.query<{ id: string; status: ShopStatus; suspended_at: Date }>(`UPDATE shops
        SET status='SUSPENDED',suspended_at=now() WHERE id=$1 AND site_id=$2 RETURNING id,status,suspended_at`, [shopId, this.environment.siteId]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_SHOP_SUSPEND',$2,$3,$4::jsonb,$5::jsonb)`, [actorId, shopId, reason,
        JSON.stringify({ id: before.id, kind: before.kind, status: before.status, agentId: before.agent_id, connectionId: before.connection_id }),
        JSON.stringify({ id: after!.id, status: after!.status, suspendedAt: after!.suspended_at.toISOString() })]);
      return this.adminShopById(shopId, client);
    });
    this.scopes.invalidate();
    return result;
  }

  async unsuspendShop(actorId: string, shopId: string, rawReason?: string) {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const reason = rawReason?.trim() || 'Admin re-enabled suspended shop';
    const result = await this.db.transaction(async client => {
      const { rows: [before] } = await client.query<{ id: string; status: ShopStatus; kind: string; agent_id: string; connection_id: string }>(
        `SELECT id,status,kind,agent_id,connection_id FROM shops WHERE id=$1 AND site_id=$2 FOR UPDATE`, [shopId, this.environment.siteId]);
      if (!before) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
      if (before.status !== 'SUSPENDED') throw new ApiFailure(409, 'SHOP_NOT_SUSPENDED', 'Shop is already active');
      const { rowCount: agentActive } = await client.query(
        `SELECT 1 FROM shops WHERE site_id=$3 AND agent_id=$1 AND status='ACTIVE' AND id<>$2 FOR UPDATE`,
        [before.agent_id, shopId, this.environment.siteId]);
      if (agentActive) throw new ApiFailure(409, 'SHOP_ALREADY_OPEN', 'This agent already has another active shop');
      if (before.kind === 'OFFICIAL') {
        const { rowCount: officialActive } = await client.query(
          `SELECT 1 FROM shops WHERE site_id=$2 AND kind='OFFICIAL' AND status='ACTIVE' AND id<>$1 FOR UPDATE`, [shopId, this.environment.siteId]);
        if (officialActive) throw new ApiFailure(409, 'OFFICIAL_SHOP_EXISTS', 'Another official shop is currently active');
      }
      await client.query("SET LOCAL ownline.admin_shop_unsuspend='on'");
      try {
        await client.query(`UPDATE shops SET status='ACTIVE',suspended_at=NULL WHERE id=$1 AND site_id=$2`, [shopId, this.environment.siteId]);
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (message.includes('suspended shop cannot reopen')) {
          throw new ApiFailure(503, 'MIGRATION_REQUIRED', 'Database migration 090 is required to unsuspend shops');
        }
        throw error;
      }
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_SHOP_UNSUSPEND',$2,$3,$4::jsonb,$5::jsonb)`,
      [actorId, shopId, reason,
        JSON.stringify({ id: before.id, kind: before.kind, status: before.status, agentId: before.agent_id, connectionId: before.connection_id }),
        JSON.stringify({ id: before.id, status: 'ACTIVE' })]);
      return this.adminShopById(shopId, client);
    });
    this.scopes.invalidate();
    return result;
  }

  private async trustedAgentId(user: User, client: SqlClient = this.db) {
    if (user.authKind !== 'PINCLODE' || !user.agentId) throw new ApiFailure(403, 'AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    const { rows: [agent] } = await client.query<{ id: string }>(`SELECT g.id FROM agents g JOIN users u ON u.id=g.user_id
      JOIN pc_agent_identities i ON i.agent_id=g.id AND i.user_id=g.user_id
      WHERE g.id=$1 AND g.user_id=$2 AND g.status='ACTIVE' AND u.role='USER' AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
        AND i.site_id=$5 AND i.application_id=$3 AND i.issuer=$4`,
    [user.agentId, user.id, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, this.environment.siteId]);
    if (!agent) throw new ApiFailure(403, 'AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    return agent.id;
  }

  /** The site's active official shop; optionally asserts it matches `expectedShopId` and locks its row for pricing writes. */
  async requireOfficialShop(expectedShopId?: string, client?: SqlClient): Promise<string> {
    const runner: SqlClient = client ?? this.db;
    const { rows: [shop] } = await runner.query<{ id: string }>(
      `SELECT id FROM shops WHERE site_id=$1 AND kind='OFFICIAL' AND status='ACTIVE'
        ORDER BY created_at,id LIMIT 1${client ? ' FOR UPDATE' : ''}`, [this.environment.siteId]);
    if (!shop) throw new ApiFailure(409, 'OFFICIAL_SHOP_NOT_CONFIGURED', 'No active official shop is configured');
    if (expectedShopId && shop.id !== expectedShopId) {
      throw new ApiFailure(409, 'OFFICIAL_SHOP_REQUIRED', 'Pricing can only be edited on the active official shop');
    }
    return shop.id;
  }

  /** The signed-in agent's own shop (official or not). Never takes a shop id from the client. */
  async requireAgentShop(user: User, client?: SqlClient, lock = false): Promise<AgentShopRef> {
    const runner: SqlClient = client ?? this.db;
    const agentId = await this.trustedAgentId(user, runner);
    const { rows: [shop] } = await runner.query<{ id: string; connection_id: string; status: ShopStatus; kind: 'OFFICIAL' | 'AGENT' }>(
      `SELECT id,connection_id,status,kind FROM shops WHERE site_id=$2 AND agent_id=$1
        ORDER BY (status='ACTIVE') DESC,created_at DESC,id LIMIT 1 ${lock ? 'FOR UPDATE' : ''}`, [agentId, this.environment.siteId]);
    if (!shop) throw new ApiFailure(404, 'SHOP_NOT_OPEN', 'Open your shop first');
    return { agentId, shopId: shop.id, connectionId: shop.connection_id, status: shop.status, kind: shop.kind };
  }

  async requireActiveAgentShop(user: User, client?: SqlClient, lock = false) {
    const shop = await this.requireAgentShop(user, client, lock);
    if (shop.status !== 'ACTIVE') throw new ApiFailure(409, 'SHOP_SUSPENDED', 'This shop is suspended');
    return shop;
  }

  private async profileRow(shopId: string, client?: SqlClient) {
    const runner: SqlClient = client ?? this.db;
    const { rows: [row] } = await runner.query<ShopProfileRow>(`${profileSelect} WHERE sh.id=$1 AND sh.site_id=$2`, [shopId, this.environment.siteId]);
    if (!row) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
    return row;
  }

  private agentShopView(row: ShopProfileRow) {
    return { slug: row.slug ?? '', status: row.status, kind: row.kind, profile: profileView(row), brand: brandView(row), primaryHost: row.primary_host,
      shopHost: row.kind === 'OFFICIAL' ? normalizeHost(new URL(this.environment.values.WEB_ORIGIN!).host) : this.scopes.shopHost(row.slug, row.primary_host) };
  }

  async agentShop(user: User) {
    const agentId = await this.trustedAgentId(user);
    const { rows: [row] } = await this.db.query<ShopProfileRow>(`${profileSelect}
      WHERE sh.site_id=$2 AND sh.agent_id=$1 ORDER BY (sh.status='ACTIVE') DESC,sh.created_at DESC,sh.id LIMIT 1`, [agentId, this.environment.siteId]);
    return row ? this.agentShopView(row) : null;
  }

  /** Self-service: a trusted PinClode agent opens its own AGENT shop on its own connection. */
  async openAgentShop(user: User, input: OwnlineAgentOpenShopInput) {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    if (!this.shopProvider) throw new ApiFailure(409, 'AGENT_CONNECTION_REQUIRED', 'An active OwnLine agent connection is required');
    const agentId = await this.trustedAgentId(user);
    try {
      return await this.db.transaction(async client => {
        const { rows: [connection] } = await client.query<{ connection_id: string }>(`SELECT a.id AS connection_id
          FROM agents g JOIN users u ON u.id=g.user_id
          JOIN pc_agent_identities i ON i.agent_id=g.id AND i.user_id=g.user_id AND i.site_id=$6
          JOIN upstream_accounts a ON a.agent_id=g.id AND a.owner_kind='AGENT' AND a.storefront_id=$6
            AND a.application_id=i.application_id AND a.issuer=i.issuer AND a.subject=i.subject
          WHERE g.id=$1 AND u.id=$2 AND g.status='ACTIVE' AND u.role='USER' AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
            AND i.application_id=$3 AND i.issuer=$4 AND a.provider=$5 AND NOT a.historical_only
            AND a.status='ACTIVE' AND a.auth_status='ACTIVE' AND a.access_expires_at>now()
            AND 'NUMBER_LEASE'=ANY(a.capabilities) AND 'NUMBER_LEASE'=ANY(a.enabled_capabilities)
          FOR UPDATE OF g,a`, [agentId, user.id, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, this.shopProvider, this.environment.siteId]);
        if (!connection) throw new ApiFailure(409, 'AGENT_CONNECTION_REQUIRED', 'Sign in with PinClode again to refresh your connection');
        const { rowCount: existing } = await client.query(`SELECT 1 FROM shops WHERE site_id=$2 AND agent_id=$1 AND status='ACTIVE' FOR UPDATE`, [agentId, this.environment.siteId]);
        if (existing) throw new ApiFailure(409, 'SHOP_ALREADY_OPEN', 'You already have a shop');
        const { rowCount: slugTaken } = await client.query('SELECT 1 FROM ownline_shop_profiles WHERE slug=$1', [input.slug]);
        if (slugTaken || RESERVED_SHOP_LABELS.has(input.slug)) throw new ApiFailure(409, 'SHOP_SLUG_TAKEN', 'This shop address is already in use');
        const id = randomUUID();
        await client.query(`INSERT INTO shops(id,site_id,kind,agent_id,connection_id,created_by) VALUES($1,$2,'AGENT',$3,$4,$5)`,
          [id, this.environment.siteId, agentId, connection.connection_id, user.id]);
        const profile = input.profile;
        await client.query(`INSERT INTO ownline_shop_profiles(shop_id,slug,name,intro,contact,footer,theme,brand_color,updated_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, input.slug, profile.name, profile.intro, profile.contact, profile.footer, profile.theme, profile.brandColor, user.id]);
        await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
          VALUES($1,'OWNLINE_AGENT_SHOP_OPEN',$2,'Agent opened own shop',NULL,$3::jsonb)`,
        [user.id, id, JSON.stringify({ id, agentId, connectionId: connection.connection_id, slug: input.slug, profile })]);
        return this.agentShopView(await this.profileRow(id, client));
      });
    } catch (error) {
      if (failureCode(error, 'ownline_shop_profiles_slug_key')) throw new ApiFailure(409, 'SHOP_SLUG_TAKEN', 'This shop address is already in use');
      if (failureCode(error, 'shops_one_active_per_agent')) throw new ApiFailure(409, 'SHOP_ALREADY_OPEN', 'You already have a shop');
      throw error;
    }
  }

  async updateAgentShop(user: User, input: OwnlineShopProfileInput) {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return this.db.transaction(async client => {
      const shop = await this.requireActiveAgentShop(user, client, true);
      const before = await this.profileRow(shop.shopId, client);
      if (before.slug === null) {
        // Legacy shops opened by an administrator without a profile get one on their first edit.
        await client.query(`INSERT INTO ownline_shop_profiles(shop_id,slug,name,intro,contact,footer,theme,brand_color,updated_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [shop.shopId, `shop-${shop.shopId.slice(0, 8)}`, input.name, input.intro,
          input.contact, input.footer, input.theme, input.brandColor, user.id]);
      } else {
        await client.query(`UPDATE ownline_shop_profiles
          SET name=$2,intro=$3,contact=$4,footer=$5,theme=$6,brand_color=$7,updated_by=$8,updated_at=now() WHERE shop_id=$1`,
        [shop.shopId, input.name, input.intro, input.contact, input.footer, input.theme, input.brandColor, user.id]);
      }
      const after = await this.profileRow(shop.shopId, client);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_AGENT_SHOP_PROFILE',$2,'Agent updated own shop profile',$3::jsonb,$4::jsonb)`,
      [user.id, shop.shopId, JSON.stringify(profileView(before)), JSON.stringify(profileView(after))]);
      return this.agentShopView(after);
    });
  }

  /** Stores a logo or favicon (magic bytes must match the declared type; SVG is never accepted). */
  async uploadAsset(user: User, kind: 'LOGO' | 'FAVICON', contentType: string, bytes: Buffer) {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const type = contentType.split(';')[0]!.trim().toLowerCase();
    const matches = imageTypes[type];
    if (!matches) throw new ApiFailure(415, 'UNSUPPORTED_IMAGE', 'Use a PNG, JPEG, WebP or ICO image');
    if (!bytes.length || bytes.length > MAX_SHOP_ASSET_BYTES) throw new ApiFailure(413, 'IMAGE_TOO_LARGE', 'Images must be 512 KB or smaller');
    if (!matches(bytes)) throw new ApiFailure(415, 'UNSUPPORTED_IMAGE', 'The file content does not match its image type');
    return this.db.transaction(async client => {
      const shop = await this.requireActiveAgentShop(user, client, true);
      const before = await this.profileRow(shop.shopId, client);
      if (before.slug === null) throw new ApiFailure(409, 'SHOP_PROFILE_REQUIRED', 'Save the shop profile first');
      const id = randomUUID();
      await client.query(`INSERT INTO ownline_shop_assets(id,shop_id,kind,content_type,bytes,sha256,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [id, shop.shopId, kind, type, bytes, createHash('sha256').update(bytes).digest('hex'), user.id]);
      await client.query(`UPDATE ownline_shop_profiles SET ${kind === 'LOGO' ? 'logo_asset_id' : 'favicon_asset_id'}=$2,updated_by=$3,updated_at=now()
        WHERE shop_id=$1`, [shop.shopId, id, user.id]);
      return this.agentShopView(await this.profileRow(shop.shopId, client));
    });
  }

  async removeAsset(user: User, kind: 'LOGO' | 'FAVICON') {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return this.db.transaction(async client => {
      const shop = await this.requireActiveAgentShop(user, client, true);
      await client.query(`UPDATE ownline_shop_profiles SET ${kind === 'LOGO' ? 'logo_asset_id' : 'favicon_asset_id'}=NULL,updated_by=$2,updated_at=now()
        WHERE shop_id=$1`, [shop.shopId, user.id]);
      return this.agentShopView(await this.profileRow(shop.shopId, client));
    });
  }

  /** Public image bytes; only assets of active shops are served. */
  async asset(id: string) {
    const { rows: [row] } = await this.db.query<{ content_type: string; bytes: Buffer; sha256: string }>(`SELECT a.content_type,a.bytes,a.sha256
      FROM ownline_shop_assets a JOIN shops sh ON sh.id=a.shop_id AND sh.status='ACTIVE' AND sh.site_id=$2 WHERE a.id=$1`, [id, this.environment.siteId]);
    if (!row) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return row;
  }

  /** Administrator: make this active shop the official one (bootstrap-only once live activity exists). */
  async setOfficial(actorId: string, shopId: string, reason: string) {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const result = await this.db.transaction(async client => {
      const { rows: [target] } = await client.query<{ id: string; kind: string; status: ShopStatus }>(
        `SELECT id,kind,status FROM shops WHERE id=$1 AND site_id=$2 FOR UPDATE`, [shopId, this.environment.siteId]);
      if (!target) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
      if (target.status !== 'ACTIVE') throw new ApiFailure(409, 'SHOP_SUSPENDED', 'Only an active shop can become official');
      const { rows: existingOfficials } = await client.query<{ id: string; status: ShopStatus }>(
        `SELECT id,status FROM shops WHERE site_id=$1 AND kind='OFFICIAL' ORDER BY (status='ACTIVE') DESC,created_at DESC,id FOR UPDATE`, [this.environment.siteId]);
      const current = existingOfficials.find(row => row.status === 'ACTIVE') ?? null;
      if (current?.id === shopId) return this.adminShopById(shopId, client);
      const otherOfficialIds = existingOfficials.map(row => row.id).filter(id => id !== shopId);
      if (otherOfficialIds.length > 0) {
        const { rows: [officialActivity] } = await client.query<{
          has_buyers: boolean; has_leases: boolean; has_orders: boolean; has_forwarding: boolean; has_api_keys: boolean;
        }>(`SELECT
            EXISTS (SELECT 1 FROM users WHERE shop_id IS NULL AND role='USER' AND auth_kind='LOCAL') AS has_buyers,
            EXISTS (SELECT 1 FROM ownline_leases WHERE shop_id=ANY($1::uuid[])) AS has_leases,
            (
              EXISTS (SELECT 1 FROM ownline_order_plans WHERE shop_id=ANY($1::uuid[]))
              OR EXISTS (SELECT 1 FROM ownline_order_hold_plans WHERE shop_id=ANY($1::uuid[]))
              OR EXISTS (SELECT 1 FROM ownline_otp_orders)
              OR EXISTS (SELECT 1 FROM orders WHERE product_type='OWNLINE' AND sales_storefront_id=$2
                AND (shop_id=ANY($1::uuid[]) OR user_id IN (SELECT id FROM users WHERE shop_id IS NULL AND role='USER' AND auth_kind='LOCAL')))
            ) AS has_orders,
            EXISTS (SELECT 1 FROM ownline_forward_targets WHERE shop_id=ANY($1::uuid[])) AS has_forwarding,
            EXISTS (SELECT 1 FROM ownline_buyer_api_keys WHERE shop_id=ANY($1::uuid[])) AS has_api_keys`,
        [otherOfficialIds, this.environment.siteId]);
        if (officialActivity?.has_buyers || officialActivity?.has_leases || officialActivity?.has_orders
          || officialActivity?.has_forwarding || officialActivity?.has_api_keys) {
          throw new ApiFailure(409, 'OFFICIAL_SHOP_IN_USE',
            'Cannot switch the official shop once official buyers, leases, orders, forwarding targets, or API keys exist');
        }
      }
      const { rows: [targetActivity] } = await client.query<{
        has_buyers: boolean; has_leases: boolean; has_domains: boolean; has_payment_orders: boolean;
      }>(`SELECT
          EXISTS (SELECT 1 FROM users WHERE shop_id=$1) AS has_buyers,
          EXISTS (SELECT 1 FROM ownline_leases WHERE shop_id=$1) AS has_leases,
          EXISTS (SELECT 1 FROM ownline_shop_domains WHERE shop_id=$1 AND status IN ('ACTIVE','REDIRECTING')) AS has_domains,
          EXISTS (SELECT 1 FROM recharge_orders WHERE sales_storefront_id=$2
            AND source_payload->'ownlineRecharge'->>'shopId'=$1::text) AS has_payment_orders`,
      [shopId, this.environment.siteId]);
      if (targetActivity?.has_buyers || targetActivity?.has_leases || targetActivity?.has_domains
        || targetActivity?.has_payment_orders || hasShopPaymentFileConfig(this.environment.values.OWNLINE_SHOP_PAYMENTS_FILE, shopId)) {
        throw new ApiFailure(409, 'SHOP_HAS_ACTIVITY',
          'Target shop already has buyers, leases, active custom domains, or payment configuration and cannot become official');
      }
      if (current) await client.query(`UPDATE shops SET kind='AGENT' WHERE id=$1 AND site_id=$2`, [current.id, this.environment.siteId]);
      await client.query(`UPDATE shops SET kind='OFFICIAL' WHERE id=$1 AND site_id=$2`, [shopId, this.environment.siteId]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_SHOP_SET_OFFICIAL',$2,$3,$4::jsonb,$5::jsonb)`, [actorId, shopId, reason,
        JSON.stringify({ officialShopId: current?.id ?? null }), JSON.stringify({ officialShopId: shopId })]);
      return this.adminShopById(shopId, client);
    });
    this.scopes.invalidate();
    return result;
  }

  /** What the current host serves, for the web app shell (brand, redirect, or neutral not-found). */
  async site(scope: OwnlineScope): Promise<OwnlineSite> {
    if (scope.kind === 'UNKNOWN') return { kind: 'UNKNOWN' };
    if (scope.kind === 'REDIRECT') return { kind: 'REDIRECT', location: scope.location };
    const shopId = await this.scopes.sellingShopId(scope);
    if (scope.kind === 'SHOP') return { kind: 'SHOP', shop: brandView(await this.profileRow(scope.shopId)) };
    if (!shopId) return { kind: 'OFFICIAL', shop: null };
    const row = await this.profileRow(shopId);
    return { kind: 'OFFICIAL', shop: row.slug === null ? null : brandView(row) };
  }

  async publicShowcase(slug: string, shopId: string | null) {
    if (!shopId) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
    const sql = `${availableShopNumbers(6)}
      SELECT p.name,p.intro,p.contact,p.footer,p.theme,p.brand_color,p.logo_asset_id,p.favicon_asset_id,
        COALESCE(json_agg(json_build_object('code',areas.area_code,'available',areas.available) ORDER BY areas.area_code)
          FILTER (WHERE areas.area_code IS NOT NULL),'[]'::json) AS areas,
        COALESCE(sum(areas.available),0)::int AS total_available
      FROM ownline_shop_profiles p JOIN shops sh ON sh.id=p.shop_id
      LEFT JOIN (SELECT shop_id,area_code,count(*)::int AS available FROM available_numbers GROUP BY shop_id,area_code) areas
        ON areas.shop_id=sh.id
      WHERE p.slug=$4 AND sh.id=$5 AND sh.site_id=$6 AND sh.status='ACTIVE'
      GROUP BY p.shop_id,p.name,p.intro,p.contact,p.footer,p.theme,p.brand_color,p.logo_asset_id,p.favicon_asset_id`;
    const { rows: [row] } = await this.db.query<{ name: string; intro: string; contact: string; footer: string;
      theme: OwnlineShopProfileInput['theme']; brand_color: string | null; logo_asset_id: string | null; favicon_asset_id: string | null;
      areas: Array<{ code: string; available: number }>; total_available: number }>(sql,
    [this.shopProvider, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, slug, shopId, this.environment.siteId]);
    if (!row) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
    return {
      name: row.name, intro: row.intro, contact: row.contact, footer: row.footer, theme: row.theme,
      brandColor: row.brand_color, logoUrl: assetUrl(row.logo_asset_id), faviconUrl: assetUrl(row.favicon_asset_id),
      areas: row.areas.map(area => ({ code: area.code, ...(areaLocations[area.code] ?? { state: '—', city: '—' }), available: area.available })),
      totalAvailable: row.total_available,
    };
  }
}
