import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { Injectable, Logger } from '@nestjs/common';
import type {
  OwnlineAgentBuyer, OwnlineAgentBuyerLedgerEntry, OwnlineAgentBuyerLedgerQuery, OwnlineAgentBuyersQuery,
  OwnlineAgentDomain, OwnlineAgentOrdersQuery, OwnlineAgentOrdersResponse,
  OwnlineAgentPlan, OwnlineAgentPlanInput, OwnlineAgentPointsInput, OwnlineListingInput,
  OwnlineAdminOfficialPricing, OwnlineTermPricingInput, OwnlineUpstreamHealth,
} from '@westripa/contracts/ownline';
import type { User } from '@westripa/contracts';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { adjustPoints, lockPointAccount } from '../points-wallet.js';
import { OwnlineScopes, normalizeHost } from './scope.js';
import { OwnlineShops } from './shops.js';
import { herosmsReservedSql, type SqlClient } from './commerce-common.js';
import type { OwnlineHoldPlans } from './hold-plans.js';
import { loadTermPricing, saveOfficialTermPricing } from './term-pricing.js';

const iso = (value: Date | null) => value?.toISOString() ?? null;

/** Platform-enabled durations (administrator) and each shop's own price per duration (agent). */
@Injectable()
export class OwnlineShopPlans {
  constructor(
    private readonly db: Database,
    private readonly shops: OwnlineShops,
    private readonly environment: Environment,
  ) {}

  async agentPlans(user: User): Promise<{ items: OwnlineAgentPlan[] }> {
    const { shopId } = await this.shops.requireAgentShop(user);
    return { items: await this.plansForShop(shopId) };
  }

  private async plansForShop(shopId: string): Promise<OwnlineAgentPlan[]> {
    const { rows } = await this.db.query<{ days: number; enabled: boolean; points_price: number | null; active: boolean | null; version: number | null }>(
      `SELECT d.days,d.enabled,p.points_price,p.active,p.version FROM ownline_plan_durations d
        LEFT JOIN ownline_shop_plans p ON p.days=d.days AND p.shop_id=$1
        WHERE d.enabled OR p.id IS NOT NULL ORDER BY d.sort_order,d.days`, [shopId]);
    return rows.map(row => ({ days: row.days, enabledByPlatform: row.enabled, points: row.points_price,
      active: row.active ?? false, version: row.version }));
  }

  async savePlan(user: User, days: number, input: OwnlineAgentPlanInput) {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    await this.db.transaction(async client => {
      const shop = await this.shops.requireActiveAgentShop(user, client, true);
      await this.writePlan(client, user.id, shop.shopId, days, input, false);
    });
    return this.agentPlans(user);
  }

  async officialPricing(holdPlans: OwnlineHoldPlans, expectedShopId?: string): Promise<OwnlineAdminOfficialPricing> {
    const shopId = await this.shops.requireOfficialShop(expectedShopId);
    const [plans, pricing, holds, durations] = await Promise.all([
      this.plansForShop(shopId), loadTermPricing(this.db, shopId), holdPlans.adminPlans(shopId), this.durations(),
    ]);
    const termPricing = pricing && { minListDays: pricing.minListDays, poolSize: pricing.poolSize,
      version: pricing.version, tiers: pricing.tiers };
    return { shopId, plans, termPricing, holdPlans: holds.items, durations: durations.items };
  }

  async setOfficialPlan(actorId: string, expectedShopId: string | undefined, days: number, input: OwnlineAgentPlanInput) {
    return this.db.transaction(async client => {
      const shopId = await this.shops.requireOfficialShop(expectedShopId, client);
      await this.writePlan(client, actorId, shopId, days, input, true);
      return shopId;
    });
  }

  async setOfficialTermPricing(actorId: string, expectedShopId: string | undefined, input: OwnlineTermPricingInput) {
    return this.db.transaction(async client => {
      const shopId = await this.shops.requireOfficialShop(expectedShopId, client);
      await saveOfficialTermPricing(client, actorId, shopId, input, this.environment.siteId === 'ownline');
      return shopId;
    });
  }

  private async writePlan(client: SqlClient, actorId: string, shopId: string, days: number, input: OwnlineAgentPlanInput, official: boolean) {
    const { rows: [duration] } = await client.query<{ enabled: boolean }>('SELECT enabled FROM ownline_plan_durations WHERE days=$1', [days]);
    if (!duration?.enabled) throw new ApiFailure(409, 'PLAN_DURATION_DISABLED', 'This duration is not open for sale');
    const { rows: [current] } = await client.query<{ id: string; points_price: number; active: boolean; version: number }>(
      'SELECT id,points_price,active,version FROM ownline_shop_plans WHERE shop_id=$1 AND days=$2 FOR UPDATE', [shopId, days]);
    let version = current?.version ?? 1;
    if (!current) {
      await client.query(`INSERT INTO ownline_shop_plans(id,shop_id,days,points_price,active) VALUES($1,$2,$3,$4,$5)`,
        [randomUUID(), shopId, days, input.points, input.active]);
    } else if (current.points_price !== input.points || current.active !== input.active) {
      if (official || current.points_price !== input.points) version++;
      await client.query(`UPDATE ownline_shop_plans SET points_price=$2,active=$3,version=$4,updated_at=now() WHERE id=$1`,
        [current.id, input.points, input.active, version]);
    }
    const before = current && { days, points: current.points_price, active: current.active, ...(official && { version: current.version }) };
    const after = { days, points: input.points, active: input.active, ...(official && { version }) };
    await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
      VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)`, [actorId, official ? 'OWNLINE_OFFICIAL_SHOP_PLAN' : 'OWNLINE_SHOP_PLAN', shopId,
      official ? 'Administrator set official shop plan' : 'Agent set shop plan',
      JSON.stringify(before ?? null), JSON.stringify(after)]);
  }

  async durations() {
    const { rows } = await this.db.query<{ days: number; enabled: boolean }>('SELECT days,enabled FROM ownline_plan_durations ORDER BY sort_order,days');
    return { items: rows };
  }

  async setDuration(actorId: string, days: number, enabled: boolean) {
    await this.db.transaction(async client => {
      const { rows: [before] } = await client.query<{ enabled: boolean }>('SELECT enabled FROM ownline_plan_durations WHERE days=$1 FOR UPDATE', [days]);
      if (!before) {
        await client.query('INSERT INTO ownline_plan_durations(days,enabled,sort_order) VALUES($1,$2,$1)', [days, enabled]);
      } else {
        await client.query('UPDATE ownline_plan_durations SET enabled=$2,updated_at=now() WHERE days=$1', [days, enabled]);
      }
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_PLAN_DURATION',$4,'Administrator changed sellable duration',$2::jsonb,$3::jsonb)`,
      [actorId, JSON.stringify(before ? { days, enabled: before.enabled } : null), JSON.stringify({ days, enabled }), `plan-duration/${days}`]);
    });
    return this.durations();
  }
}

/**
 * A number an agent may (re)list: nobody holds it now, it is not waiting out a release cooldown, and every past lease
 * on it went through an administrator relist. A number that was sold once never goes back on sale by an agent click.
 * HeroSMS pool numbers (083) and the 60 days after they leave the pool are skipped too.
 */
const neverResoldSql = (n: string) => `NOT EXISTS (SELECT 1 FROM ownline_leases l WHERE l.number_id=${n}.id
    AND (l.status IN ('ACTIVE','HELD') OR NOT EXISTS (SELECT 1 FROM ownline_number_releases r WHERE r.lease_id=l.id AND r.relisted_at IS NOT NULL)))
  AND NOT EXISTS (SELECT 1 FROM ownline_number_releases r WHERE r.number_id=${n}.id AND r.relisted_at IS NULL)
  AND NOT ${herosmsReservedSql(`${n}.id`)}`;

/** Agents decide which of their own numbers their shop sells. */
@Injectable()
export class OwnlineListings {
  constructor(
    private readonly db: Database,
    private readonly shops: OwnlineShops,
    private readonly environment: Environment,
  ) {}

  private requireWhiteLabelListing() {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  async set(user: User, input: OwnlineListingInput) {
    this.requireWhiteLabelListing();
    return this.db.transaction(async client => {
      const shop = await this.shops.requireActiveAgentShop(user, client, true);
      const ids = [...new Set(input.numberIds)];
      const { rows: owned } = await client.query<{ id: string }>(
        'SELECT id FROM phone_numbers WHERE id=ANY($1::uuid[]) AND upstream_account_id=$2', [ids, shop.connectionId]);
      if (owned.length !== ids.length) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'Some numbers do not belong to your shop');
      // Listing skips sold, held, cooling-down and previously sold numbers even when a stale page still selected them;
      // unlisting always applies. `updated` counts the rows actually changed so the agent sees what was skipped.
      const { rowCount } = await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
          SELECT n.id,$2,$3,$4 FROM phone_numbers n WHERE n.id=ANY($1::uuid[]) AND (NOT $3::boolean OR (${neverResoldSql('n')}))
        ON CONFLICT(number_id) DO UPDATE SET listed=EXCLUDED.listed,updated_by=EXCLUDED.updated_by,updated_at=now()
          WHERE ownline_number_listings.shop_id=EXCLUDED.shop_id`, [ids, shop.shopId, input.listed, user.id]);
      return { updated: rowCount ?? 0, listed: input.listed };
    });
  }

  /**
   * One click: list every sellable, unlisted number of the agent's connection (no selection, no 500 cap).
   * Same eligibility as the term-pricing pool refill; a PC-aligned shop also keeps its minimum days left.
   */
  async listAll(user: User) {
    this.requireWhiteLabelListing();
    return this.db.transaction(async client => {
      const shop = await this.shops.requireActiveAgentShop(user, client, true);
      const { rows: [pricing] } = await client.query<{ min_list_days: number }>(
        'SELECT min_list_days FROM ownline_shop_term_pricing WHERE shop_id=$1', [shop.shopId]);
      const { rowCount } = await client.query(`INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
        SELECT n.id,$1,true,$3 FROM phone_numbers n
        JOIN upstream_accounts a ON a.id=n.upstream_account_id
        LEFT JOIN ownline_number_listings li ON li.number_id=n.id
        WHERE n.upstream_account_id=$2 AND (li.number_id IS NULL OR (NOT li.listed AND li.shop_id=$1))
          AND n.resource_status IN ('LOCAL','ONLINE') AND NOT n.source_missing AND NOT n.manual_hold AND n.sale_enabled
          AND a.status='ACTIVE' AND a.auth_status='ACTIVE' AND NOT a.historical_only
          AND ($4::int IS NULL AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now())
            OR n.resource_expires_at>=now()+$4::int*interval '24 hours')
          AND ${neverResoldSql('n')}
        ON CONFLICT (number_id) DO UPDATE SET listed=true,updated_by=EXCLUDED.updated_by,updated_at=now()
          WHERE ownline_number_listings.shop_id=EXCLUDED.shop_id`,
      [shop.shopId, shop.connectionId, user.id, pricing?.min_list_days ?? null]);
      return { updated: rowCount ?? 0, listed: true };
    });
  }
}

/** Agents see registered shop buyers and official-site customers with a lease from their shop. */
@Injectable()
export class OwnlineAgentBuyers {
  constructor(private readonly db: Database, private readonly shops: OwnlineShops) {}

  /** Shop buyers; the official shop also sees every official-site account (shop_id IS NULL), read-only. */
  async list(user: User, rawQuery: Partial<OwnlineAgentBuyersQuery> | string = {}): Promise<{
    items: OwnlineAgentBuyer[];
    pagination: { page: number; pageSize: number; totalItems: number; totalPages: number };
  }> {
    const query: OwnlineAgentBuyersQuery = typeof rawQuery === 'string'
      ? { search: rawQuery, page: 1, pageSize: 50 }
      : { search: rawQuery.search, page: rawQuery.page ?? 1, pageSize: rawQuery.pageSize ?? 50 };
    const shop = await this.shops.requireAgentShop(user);
    const term = query.search?.trim().toLowerCase() || null;
    const publicNo = term && /^u?\d+$/.test(term) ? term.replace(/^u/, '') : null;
    const offset = (query.page - 1) * query.pageSize;
    const whereSql = `(u.shop_id=$1 OR (u.shop_id IS NULL AND ($3::boolean OR EXISTS(
        SELECT 1 FROM ownline_leases lease WHERE lease.shop_id=$1 AND lease.user_id=u.id))))
      AND u.auth_kind='LOCAL' AND u.role='USER'
      AND ($2::text IS NULL OR strpos(lower(u.email),$2)>0 OR strpos(lower(u.display_name),$2)>0
        OR ($4::text IS NOT NULL AND strpos(u.public_no::text,$4)>0))`;
    const [countRes, rowsRes] = await Promise.all([
      this.db.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM users u WHERE ${whereSql}`,
        [shop.shopId, term, shop.kind === 'OFFICIAL', publicNo]),
      this.db.query<{
        id: string; public_no: string | number; email: string; display_name: string; balance: number;
        created_at: Date; can_adjust_points: boolean; active_leases: number;
      }>(
        `SELECT u.id,u.public_no,u.email,u.display_name,COALESCE(a.available_points,0) AS balance,u.created_at,
            (u.shop_id=$1 AND $5::boolean) IS TRUE AS can_adjust_points,
            (SELECT count(*)::int FROM ownline_leases l WHERE l.shop_id=$1 AND l.user_id=u.id
              AND l.status IN ('ACTIVE','HELD') AND l.hold_until>now()) AS active_leases
          FROM users u LEFT JOIN point_accounts a ON a.user_id=u.id
          WHERE ${whereSql}
          ORDER BY u.created_at DESC,u.id LIMIT $6 OFFSET $7`,
        [shop.shopId, term, shop.kind === 'OFFICIAL', publicNo, shop.status === 'ACTIVE', query.pageSize, offset]),
    ]);
    const totalItems = countRes.rows[0]?.total ?? 0;
    return {
      items: rowsRes.rows.map(row => ({
        id: row.id,
        publicNo: `U${row.public_no}`,
        email: row.email,
        displayName: row.display_name,
        balance: row.balance,
        createdAt: row.created_at.toISOString(),
        canAdjustPoints: row.can_adjust_points,
        activeLeases: row.active_leases,
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  /** Paginated ledger history for a buyer visible to this agent's shop. */
  async ledger(user: User, buyerId: string, query: OwnlineAgentBuyerLedgerQuery): Promise<{
    items: OwnlineAgentBuyerLedgerEntry[];
    pagination: { page: number; pageSize: number; totalItems: number; totalPages: number };
  }> {
    const shop = await this.shops.requireAgentShop(user);
    const { rows: [buyer] } = await this.db.query<{ id: string; shop_id: string | null }>(
      `SELECT u.id,u.shop_id FROM users u
        WHERE u.id=$1 AND u.auth_kind='LOCAL' AND u.role='USER'
          AND (u.shop_id=$2 OR (u.shop_id IS NULL AND ($3::boolean OR EXISTS(
            SELECT 1 FROM ownline_leases l WHERE l.shop_id=$2 AND l.user_id=u.id))))`,
      [buyerId, shop.shopId, shop.kind === 'OFFICIAL']);
    if (!buyer) throw new ApiFailure(404, 'BUYER_NOT_FOUND', 'Buyer not found in your shop');
    const offset = (query.page - 1) * query.pageSize;
    // Shop-scoped buyers expose their full shop wallet ledger; official-scope buyers on an agent shop expose only adjustments/orders for this shop.
    const scopeClause = buyer.shop_id === shop.shopId || shop.kind === 'OFFICIAL'
      ? 'true'
      : `(g.id IS NOT NULL OR EXISTS(SELECT 1 FROM ownline_leases l WHERE l.shop_id=$2 AND l.user_id=$1 AND l.initial_order_id::text=lgr.reference_id))`;
    const [countRes, rowsRes] = await Promise.all([
      this.db.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM point_ledger lgr
          LEFT JOIN ownline_agent_point_grants g ON g.ledger_id=lgr.id AND g.shop_id=$2
          WHERE lgr.user_id=$1 AND ${scopeClause}`, [buyerId, shop.shopId]),
      this.db.query<{
        id: string; type: string; delta: number; balance_after: number; description: string;
        grant_reason: string | null; payload_reason: string | null; created_at: Date;
      }>(
        `SELECT lgr.id,lgr.type,lgr.delta,lgr.balance_after,lgr.description,
            g.reason AS grant_reason,lgr.request_payload->>'reason' AS payload_reason,lgr.created_at
          FROM point_ledger lgr
          LEFT JOIN ownline_agent_point_grants g ON g.ledger_id=lgr.id AND g.shop_id=$2
          WHERE lgr.user_id=$1 AND ${scopeClause}
          ORDER BY lgr.created_at DESC,lgr.sequence DESC
          LIMIT $3 OFFSET $4`, [buyerId, shop.shopId, query.pageSize, offset]),
    ]);
    const totalItems = countRes.rows[0]?.total ?? 0;
    return {
      items: rowsRes.rows.map(row => ({
        id: row.id,
        type: row.type,
        delta: row.delta,
        balanceAfter: row.balance_after,
        description: row.description,
        reason: row.grant_reason ?? row.payload_reason ?? null,
        createdAt: row.created_at.toISOString(),
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  /** Read-only list of the agent's shop orders + active/held leases (using buyer publicNo, never leaking PII). */
  async orders(user: User, query: OwnlineAgentOrdersQuery): Promise<OwnlineAgentOrdersResponse> {
    const shop = await this.shops.requireAgentShop(user);
    const search = query.search?.trim().toLowerCase() || null;
    const digits = search?.replace(/\D/g, '') || null;
    const publicNo = search && /^u?\d+$/.test(search) ? search.replace(/^u/, '') : null;
    const offset = (query.page - 1) * query.pageSize;

    const values: unknown[] = [shop.shopId];
    const clauses = [
      `o.product_type='OWNLINE'`,
      `o.sales_storefront_id='ownline'`,
      `o.operation_kind IN ('RENT','RENEW','HOLD_EXTEND','SMS_PACK')`,
      `(op.shop_id=$1 OR hp.shop_id=$1 OR l.shop_id=$1)`,
    ];
    const add = (sql: string, value: unknown) => {
      values.push(value);
      clauses.push(sql.replaceAll('?', `$${values.length}`));
    };
    if (query.kind) add('o.operation_kind=?', query.kind);
    if (search) {
      values.push(search, digits, publicNo);
      const pTerm = `$${values.length - 2}`;
      const pDigits = `$${values.length - 1}`;
      const pPub = `$${values.length}`;
      clauses.push(`(strpos(lower(o.order_number),${pTerm})>0
        OR (${pDigits}::text IS NOT NULL AND length(${pDigits})>=3 AND strpos(regexp_replace(COALESCE(n.phone_number,o.number_snapshot,''),'[^0-9]','','g'),${pDigits})>0)
        OR (${pPub}::text IS NOT NULL AND strpos(u.public_no::text,${pPub})>0))`);
    }
    const whereSql = `WHERE ${clauses.join(' AND ')}`;
    const fromSql = `FROM orders o
      JOIN users u ON u.id=o.user_id
      LEFT JOIN phone_numbers n ON n.id=o.target_number_id
      LEFT JOIN ownline_order_plans op ON op.order_id=o.id
      LEFT JOIN ownline_order_hold_plans hp ON hp.order_id=o.id
      LEFT JOIN ownline_lease_periods period ON period.order_id=o.id
      LEFT JOIN ownline_sms_packs pack ON pack.order_id=o.id
      LEFT JOIN ownline_leases l ON l.id=COALESCE(period.lease_id,hp.lease_id,pack.lease_id)`;

    const [countRes, orderRes, leaseRes] = await Promise.all([
      this.db.query<{ total: number }>(`SELECT count(*)::int AS total ${fromSql} ${whereSql}`, values),
      this.db.query<{
        id: string; order_number: string; kind: 'RENT' | 'RENEW' | 'HOLD_EXTEND' | 'SMS_PACK'; fulfillment_status: string;
        number: string; lease_id: string | null; plan_days: number | null; pack_size: 100 | 300 | 500 | null;
        points: number; buyer_public_no: string | number; created_at: Date; expires_at: Date | null;
      }>(`SELECT o.id,o.order_number,o.operation_kind AS kind,o.fulfillment_status,
          COALESCE(n.phone_number,o.number_snapshot) AS number,
          COALESCE(period.lease_id,pack.lease_id,hp.lease_id) AS lease_id,
          CASE WHEN o.operation_kind IN ('RENT','RENEW','HOLD_EXTEND') THEN o.duration_days END AS plan_days,
          pack.size AS pack_size,o.total_points AS points,u.public_no AS buyer_public_no,
          o.created_at,COALESCE(period.ends_at,hp.hold_until) AS expires_at
        ${fromSql} ${whereSql}
        ORDER BY o.created_at DESC,o.id DESC
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, query.pageSize, offset]),
      this.db.query<{
        lease_id: string; number_id: string; phone_number: string; status: 'ACTIVE' | 'HELD';
        buyer_public_no: string | number; started_at: Date; expires_at: Date; hold_until: Date;
        source_missing: boolean; upstream_health: OwnlineUpstreamHealth;
      }>(`SELECT l.id AS lease_id,l.number_id,n.phone_number,
          CASE WHEN l.expires_at>now() THEN 'ACTIVE' ELSE 'HELD' END AS status,
          u.public_no AS buyer_public_no,l.started_at,l.expires_at,l.hold_until,n.source_missing,
          CASE
            WHEN EXISTS (SELECT 1 FROM pc_connection_issues pci WHERE pci.number_id=n.id AND pci.resolved_at IS NULL AND pci.kind='ACCOUNT_CONFLICT') THEN 'CONFLICT'
            WHEN n.source_missing THEN 'MISSING'
            WHEN n.resource_status NOT IN ('ONLINE','LOCAL') THEN 'OFFLINE'
            WHEN n.resource_expires_at IS NOT NULL AND n.resource_expires_at<=now() THEN 'EXPIRED'
            ELSE 'HEALTHY'
          END AS upstream_health
        FROM ownline_leases l
        JOIN phone_numbers n ON n.id=l.number_id
        JOIN users u ON u.id=l.user_id
        WHERE l.shop_id=$1 AND l.status IN ('ACTIVE','HELD') AND l.hold_until>now()
        ORDER BY l.expires_at ASC,l.id ASC LIMIT 200`, [shop.shopId]),
    ]);
    const totalItems = countRes.rows[0]?.total ?? 0;
    return {
      items: orderRes.rows.map(row => ({
        id: row.id,
        orderNo: row.order_number,
        kind: row.kind,
        status: row.fulfillment_status === 'COMPLETED' ? 'COMPLETED'
          : row.fulfillment_status === 'FAILED' || row.fulfillment_status === 'CANCELLED' ? 'FAILED' : 'PENDING',
        number: row.number,
        leaseId: row.lease_id,
        planDays: row.plan_days,
        packSize: row.pack_size,
        points: row.points,
        buyerPublicNo: `U${row.buyer_public_no}`,
        createdAt: row.created_at.toISOString(),
        expiresAt: row.expires_at?.toISOString() ?? null,
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
      activeLeases: leaseRes.rows.map(row => ({
        leaseId: row.lease_id,
        numberId: row.number_id,
        number: row.phone_number,
        status: row.status,
        buyerPublicNo: `U${row.buyer_public_no}`,
        startedAt: row.started_at.toISOString(),
        expiresAt: row.expires_at.toISOString(),
        holdUntil: row.hold_until.toISOString(),
        sourceMissing: row.source_missing,
        upstreamHealth: row.upstream_health,
      })),
    };
  }

  async adjust(user: User, buyerId: string, input: OwnlineAgentPointsInput, key: string) {
    return this.db.transaction(async client => {
      const shop = await this.shops.requireActiveAgentShop(user, client);
      const { rows: [buyer] } = await client.query<{ id: string }>(
        'SELECT id FROM users WHERE id=$1 AND shop_id=$2 FOR UPDATE', [buyerId, shop.shopId]);
      if (!buyer) throw new ApiFailure(404, 'BUYER_NOT_FOUND', 'Buyer not found in your shop');
      const { rows: [prior] } = await client.query<{ delta: number; buyer_user_id: string; reason: string; ledger_id: string }>(
        'SELECT delta,buyer_user_id,reason,ledger_id FROM ownline_agent_point_grants WHERE actor_user_id=$1 AND idempotency_key=$2', [user.id, key]);
      if (prior) {
        if (prior.buyer_user_id !== buyerId || prior.delta !== input.delta || prior.reason !== input.reason) {
          throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used with a different request');
        }
        const { rows: [ledger] } = await client.query<{ balance_after: number }>('SELECT balance_after FROM point_ledger WHERE id=$1', [prior.ledger_id]);
        return { balance: ledger!.balance_after, delta: prior.delta };
      }
      const account = await lockPointAccount(client, buyerId);
      if (input.delta < 0 && account.available_points + input.delta < 0) {
        throw new ApiFailure(409, 'INSUFFICIENT_POINTS', 'The buyer does not have that many points');
      }
      const payload = { shopId: shop.shopId, actorId: user.id, delta: input.delta, reason: input.reason };
      const entry = await adjustPoints(client, account, { delta: input.delta, businessId: `ownline-agent-points:${user.id}:${key}`,
        description: input.delta > 0 ? `店铺发放积分：${input.reason}` : `店铺扣减积分：${input.reason}`, payload });
      await client.query(`INSERT INTO ownline_agent_point_grants(id,shop_id,actor_user_id,buyer_user_id,ledger_id,delta,reason,idempotency_key)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), shop.shopId, user.id, buyerId, entry.id, input.delta, input.reason, key]);
      return { balance: entry.balance_after, delta: input.delta };
    });
  }
}

type DomainRow = {
  id: string; hostname: string; status: OwnlineAgentDomain['status']; is_primary: boolean; verification_token_hash: string;
  redirect_until: Date | null; created_at: Date;
};

/** Agent-owned domains (DNS TXT verification, primary switch with timed redirect). Hostnames are never deleted or reused. */
@Injectable()
export class OwnlineShopDomains {
  private readonly logger = new Logger(OwnlineShopDomains.name);
  constructor(private readonly db: Database, private readonly environment: Environment, private readonly shops: OwnlineShops,
    private readonly scopes: OwnlineScopes) {}

  /** TXT value is derived from the stored hash so the plain token never needs to be kept. */
  private recordValue(row: Pick<DomainRow, 'verification_token_hash'>) { return `ownline-verify=${row.verification_token_hash.slice(0, 32)}`; }
  private recordName(hostname: string) { return `_ownline-verify.${hostname}`; }

  private view(row: DomainRow): OwnlineAgentDomain {
    return { id: row.id, hostname: row.hostname, status: row.status, isPrimary: row.is_primary,
      verification: row.status === 'PENDING' ? { recordName: this.recordName(row.hostname), recordValue: this.recordValue(row) } : null,
      redirectUntil: iso(row.redirect_until), createdAt: row.created_at.toISOString() };
  }

  async list(user: User) {
    const shop = await this.shops.requireAgentShop(user);
    const { rows } = await this.db.query<DomainRow>(`SELECT id,hostname,status,is_primary,verification_token_hash,redirect_until,created_at
      FROM ownline_shop_domains WHERE shop_id=$1 ORDER BY (status='DISABLED'),created_at DESC`, [shop.shopId]);
    return { items: rows.map(row => this.view(row)), dnsTarget: this.environment.values.OWNLINE_DNS_TARGET ?? null };
  }

  async add(user: User, rawHostname: string) {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const hostname = normalizeHost(rawHostname);
    if (!hostname || this.scopes.officialHosts.has(hostname) || this.scopes.isUnderShopBase(hostname)) throw new ApiFailure(409, 'DOMAIN_UNAVAILABLE', 'This domain cannot be used');
    try {
      await this.db.transaction(async client => {
        const shop = await this.shops.requireActiveAgentShop(user, client, true);
        if (shop.kind !== 'AGENT') throw new ApiFailure(409, 'AGENT_SHOP_REQUIRED', 'Custom domains are only available for agent shops');
        const { rowCount: open } = await client.query(
          `SELECT 1 FROM ownline_shop_domains WHERE shop_id=$1 AND status<>'DISABLED'`, [shop.shopId]);
        if ((open ?? 0) >= 5) throw new ApiFailure(409, 'DOMAIN_LIMIT', 'A shop can have at most five domains in use');
        const token = randomBytes(32).toString('hex');
        await client.query(`INSERT INTO ownline_shop_domains(id,shop_id,hostname,status,verification_token_hash,created_by)
          VALUES($1,$2,$3,'PENDING',$4,$5)`, [randomUUID(), shop.shopId, hostname, createHash('sha256').update(token).digest('hex'), user.id]);
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
        throw new ApiFailure(409, 'DOMAIN_UNAVAILABLE', 'This domain is already registered');
      }
      throw error;
    }
    return this.list(user);
  }

  private async lockedDomain(user: User, id: string, client: Parameters<Parameters<Database['transaction']>[0]>[0]) {
    const shop = await this.shops.requireActiveAgentShop(user, client, true);
    if (shop.kind !== 'AGENT') throw new ApiFailure(409, 'AGENT_SHOP_REQUIRED', 'Custom domains are only available for agent shops');
    const { rows: [row] } = await client.query<DomainRow>(`SELECT id,hostname,status,is_primary,verification_token_hash,redirect_until,created_at
      FROM ownline_shop_domains WHERE id=$1 AND shop_id=$2 FOR UPDATE`, [id, shop.shopId]);
    if (!row) throw new ApiFailure(404, 'DOMAIN_NOT_FOUND', 'Domain not found');
    return { shop, row };
  }

  private async txtMatches(row: DomainRow) {
    if (this.environment.values.OWNLINE_DOMAIN_VERIFY === 'mock' && this.environment.values.NODE_ENV !== 'production') return true;
    try {
      const records = await resolveTxt(this.recordName(row.hostname));
      return records.some(parts => parts.join('') === this.recordValue(row));
    } catch (error) {
      this.logger.warn(`TXT lookup failed for a shop domain: ${error instanceof Error && 'code' in error ? String(error.code) : 'unknown'}`);
      return false;
    }
  }

  async verify(user: User, id: string) {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const { row: pending } = await this.db.transaction(client => this.lockedDomain(user, id, client));
    if (pending.status !== 'PENDING') throw new ApiFailure(409, 'DOMAIN_STATE', 'Only a pending domain can be verified');
    // DNS is looked up outside the transaction; the state is re-checked under lock before it changes.
    if (!await this.txtMatches(pending)) throw new ApiFailure(409, 'DOMAIN_NOT_VERIFIED', 'The TXT record was not found yet');
    await this.db.transaction(async client => {
      const { row } = await this.lockedDomain(user, id, client);
      if (row.status !== 'PENDING') return;
      await client.query(`UPDATE ownline_shop_domains SET status='VERIFIED',verified_at=now() WHERE id=$1`, [id]);
    });
    return this.list(user);
  }

  /** Make a verified domain the primary one; the old primary redirects for OWNLINE_DOMAIN_REDIRECT_DAYS. */
  async activate(user: User, id: string) {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    await this.db.transaction(async client => {
      const { shop, row } = await this.lockedDomain(user, id, client);
      // Domains only move forward (PENDING→VERIFIED→ACTIVE→REDIRECTING→DISABLED); an old domain cannot become primary again.
      if (!['VERIFIED', 'ACTIVE'].includes(row.status)) throw new ApiFailure(409, 'DOMAIN_STATE', 'Only a verified domain can become primary');
      if (row.status === 'ACTIVE' && row.is_primary) return;
      await client.query(`UPDATE ownline_shop_domains SET status='REDIRECTING',is_primary=false,
          redirect_until=now()+$2::int*interval '1 day' WHERE shop_id=$1 AND status='ACTIVE' AND id<>$3`,
      [shop.shopId, this.environment.values.OWNLINE_DOMAIN_REDIRECT_DAYS, id]);
      await client.query(`UPDATE ownline_shop_domains SET status='ACTIVE',is_primary=true,activated_at=COALESCE(activated_at,now()),
          redirect_until=NULL WHERE id=$1`, [id]);
    });
    this.scopes.invalidate();
    return this.list(user);
  }

  async disable(user: User, id: string) {
    if (this.environment.siteId === 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    await this.db.transaction(async client => {
      const { row } = await this.lockedDomain(user, id, client);
      if (row.status === 'DISABLED') return;
      await client.query(`UPDATE ownline_shop_domains SET status='DISABLED',is_primary=false,disabled_at=now() WHERE id=$1`, [id]);
    });
    this.scopes.invalidate();
    return this.list(user);
  }

  /** Reverse-proxy on-demand TLS pre-check: only official hosts and verified/active/redirecting shop domains get certificates. */
  async tlsAllowed(rawHost: string) {
    const host = normalizeHost(rawHost);
    if (!host) return false;
    if (this.scopes.officialHosts.has(host)) return true;
    const { rowCount } = await this.db.query(`SELECT 1 FROM ownline_shop_domains d JOIN shops s ON s.id=d.shop_id AND s.status='ACTIVE'
      WHERE d.hostname=$1 AND d.status IN ('VERIFIED','ACTIVE','REDIRECTING')`, [host]);
    return (rowCount ?? 0) > 0;
  }
}
