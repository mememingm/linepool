import { Body, Controller, Get, Injectable, Put, Query, Req, UseGuards } from '@nestjs/common';
import {
  ownlineAgentRevenueQuerySchema, ownlineTermPricingInputSchema,
  type OwnlineAgentRevenue, type OwnlineTermPricing, type OwnlineTermPricingInput,
} from '@westripa/contracts/ownline';
import type { User } from '@westripa/contracts';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { SHOP_TIME_ZONE } from '../day-boundary.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { availableNumbersSql } from './commerce-common.js';
import { OwnlineShops } from './shops.js';
import { loadTermPricing, refillPool, tierRanges } from './term-pricing.js';

type Kind = 'RENT' | 'RENEW' | 'HOLD_EXTEND' | 'SMS_PACK';
const KINDS: Kind[] = ['RENT', 'RENEW', 'HOLD_EXTEND', 'SMS_PACK'];

/**
 * Completed OwnLine orders of shop `$1` with their funding split. The shop is found through the lease each order belongs
 * to. Revenue is the cash part; the bonus part (referral rewards, grants) is marketing cost. Orders from before the USD
 * wallet have no funding row and count as cash.
 */
const shopOrdersSql = `SELECT o.id,o.operation_kind AS kind,o.created_at,o.number_snapshot,o.user_id,
    COALESCE(f.cash_points,o.total_points)::int AS cash,COALESCE(f.bonus_points,0)::int AS bonus
  FROM orders o LEFT JOIN ownline_order_funding f ON f.order_id=o.id AND f.released_at IS NULL
  WHERE o.product_type='OWNLINE' AND o.sales_storefront_id=current_setting('app.site_id') AND o.fulfillment_status='COMPLETED'
    AND COALESCE(
      (SELECT l.shop_id FROM ownline_leases l WHERE l.initial_order_id=o.id),
      (SELECT l.shop_id FROM ownline_lease_periods p JOIN ownline_leases l ON l.id=p.lease_id WHERE p.order_id=o.id),
      (SELECT h.shop_id FROM ownline_order_hold_plans h WHERE h.order_id=o.id),
      (SELECT l.shop_id FROM ownline_sms_packs k JOIN ownline_leases l ON l.id=k.lease_id WHERE k.order_id=o.id))=$1`;

@Injectable()
export class OwnlineAgentRevenueService {
  constructor(private readonly db: Database, private readonly environment: Environment, private readonly shops: OwnlineShops) {}

  async revenue(user: User, days: number): Promise<OwnlineAgentRevenue> {
    const shop = await this.shops.requireAgentShop(user);
    return this.db.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { rows: buckets } = await client.query<{ period: 'now' | 'prev'; kind: Kind; orders: number; cash: number; bonus: number }>(
        `SELECT CASE WHEN created_at>=now()-$2::int*interval '1 day' THEN 'now' ELSE 'prev' END AS period,kind,
            count(*)::int AS orders,sum(cash)::int AS cash,sum(bonus)::int AS bonus
          FROM (${shopOrdersSql}) so WHERE created_at>=now()-2*$2::int*interval '1 day' GROUP BY 1,2`, [shop.shopId, days]);
      const empty = () => ({ orders: 0, cash: 0, bonus: 0 });
      const totals = empty();
      const previous = empty();
      const byKind = Object.fromEntries(KINDS.map(kind => [kind, empty()])) as Record<Kind, ReturnType<typeof empty>>;
      for (const row of buckets) {
        const target = row.period === 'now' ? totals : previous;
        target.orders += row.orders; target.cash += row.cash; target.bonus += row.bonus;
        if (row.period === 'now' && byKind[row.kind]) {
          byKind[row.kind].orders += row.orders; byKind[row.kind].cash += row.cash; byKind[row.kind].bonus += row.bonus;
        }
      }
      const { rows: daily } = await client.query<{ date: string; cash: number; bonus: number; orders: number }>(
        `SELECT to_char(d,'YYYY-MM-DD') AS date,COALESCE(sum(so.cash),0)::int AS cash,COALESCE(sum(so.bonus),0)::int AS bonus,
            count(so.id)::int AS orders
          FROM generate_series((now() AT TIME ZONE '${SHOP_TIME_ZONE}')::date-($2::int-1),(now() AT TIME ZONE '${SHOP_TIME_ZONE}')::date,interval '1 day') d
          LEFT JOIN (${shopOrdersSql}) so ON (so.created_at AT TIME ZONE '${SHOP_TIME_ZONE}')::date=d::date
          GROUP BY d ORDER BY d`, [shop.shopId, days]);
      const { rows: [counts] } = await client.query<{ leases: number; buyers: number }>(
        `SELECT count(*) FILTER (WHERE status='ACTIVE')::int AS leases,count(DISTINCT user_id)::int AS buyers
          FROM ownline_leases WHERE shop_id=$1 AND status IN ('ACTIVE','HELD')`, [shop.shopId]);
      const { rows: top } = await client.query<{ number: string; orders: number; cash: number }>(
        `SELECT number_snapshot AS number,count(*)::int AS orders,sum(cash)::int AS cash FROM (${shopOrdersSql}) so
          WHERE created_at>=now()-$2::int*interval '1 day' AND number_snapshot IS NOT NULL
          GROUP BY number_snapshot ORDER BY sum(cash) DESC,number_snapshot LIMIT 10`, [shop.shopId, days]);
      // Leases that run past the number's PC period: the shop must renew these on PinClode before the PC expiry.
      const { rows: renewals } = await client.query<{ id: string; number: string; expires_at: Date; resource_expires_at: Date | null }>(
        `SELECT l.id,n.phone_number AS number,l.expires_at,n.resource_expires_at FROM ownline_leases l
          JOIN phone_numbers n ON n.id=l.number_id
          WHERE l.shop_id=$1 AND l.status='ACTIVE' AND (n.resource_expires_at IS NULL OR n.resource_expires_at<l.expires_at)
          ORDER BY n.resource_expires_at NULLS FIRST,l.id LIMIT 200`, [shop.shopId]);
      return {
        days, totals, previous, byKind, daily,
        activeLeases: counts?.leases ?? 0, buyers: counts?.buyers ?? 0,
        topNumbers: top,
        pcRenewals: renewals.map(row => ({ leaseId: row.id, number: row.number, leaseExpiresAt: row.expires_at.toISOString(),
          pcExpiresAt: row.resource_expires_at?.toISOString() ?? null })),
      };
    });
  }

  async termPricing(user: User): Promise<OwnlineTermPricing> {
    const shop = await this.shops.requireAgentShop(user);
    const pricing = await loadTermPricing(this.db, shop.shopId);
    if (!pricing) return { pricing: null };
    const includeOwnlinePools = this.environment.siteId === 'ownline';
    const { rows: [counts] } = await this.db.query<{ listed: number; sellable: number }>(
      `SELECT (SELECT count(*)::int FROM ownline_number_listings WHERE shop_id=$1 AND listed) AS listed,
        (SELECT count(*)::int FROM (${availableNumbersSql(false, false, includeOwnlinePools)}) available) AS sellable`, [shop.shopId]);
    return { pricing: { minListDays: pricing.minListDays, poolSize: pricing.poolSize, version: pricing.version,
      tiers: tierRanges(pricing), listed: counts?.listed ?? 0, sellable: counts?.sellable ?? 0 } };
  }

  /** Only shops already on PC-aligned terms can change them; switching a shop over is an administrator decision. */
  async saveTermPricing(user: User, input: OwnlineTermPricingInput): Promise<OwnlineTermPricing> {
    const maxes = input.tiers.map(tier => tier.maxDays);
    if (new Set(maxes).size !== maxes.length || Math.max(...maxes) < 30 || maxes.some(max => max < input.minListDays)) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Tiers must be distinct, reach 30 days and start at or above the minimum days');
    }
    await this.db.transaction(async client => {
      const shop = await this.shops.requireActiveAgentShop(user, client, true);
      const before = await loadTermPricing(client, shop.shopId);
      if (!before) throw new ApiFailure(409, 'TERM_PRICING_DISABLED', 'This shop sells fixed durations');
      const tiers = [...input.tiers].sort((a, b) => a.maxDays - b.maxDays);
      const priceChanged = before.minListDays !== input.minListDays || JSON.stringify(before.tiers) !== JSON.stringify(tiers);
      await client.query(`UPDATE ownline_shop_term_pricing SET min_list_days=$2,pool_size=$3,
          version=version+CASE WHEN $4 THEN 1 ELSE 0 END,updated_at=now() WHERE shop_id=$1`,
      [shop.shopId, input.minListDays, input.poolSize, priceChanged]);
      await client.query('DELETE FROM ownline_shop_term_tiers WHERE shop_id=$1', [shop.shopId]);
      for (const tier of tiers) {
        await client.query('INSERT INTO ownline_shop_term_tiers(shop_id,max_days,points_price) VALUES($1,$2,$3)',
          [shop.shopId, tier.maxDays, tier.points]);
      }
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_TERM_PRICING',$2,'Agent set term pricing',$3::jsonb,$4::jsonb)`, [user.id, shop.shopId,
        JSON.stringify({ minListDays: before.minListDays, poolSize: before.poolSize, tiers: before.tiers }),
        JSON.stringify({ minListDays: input.minListDays, poolSize: input.poolSize, tiers })]);
      const after = await loadTermPricing(client, shop.shopId);
      const includeOwnlinePools = this.environment.siteId === 'ownline';
      const { rows: [sellable] } = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM (${availableNumbersSql(false, false, includeOwnlinePools)}) available`, [shop.shopId]);
      if (after) await refillPool(client, after, sellable?.count ?? 0, includeOwnlinePools);
    });
    return this.termPricing(user);
  }
}

/** The signed-in agent's own shop only; no endpoint accepts a shop id. */
@Controller('ownline/agent')
@UseGuards(SessionGuard)
export class OwnlineAgentRevenueController {
  constructor(private readonly service: OwnlineAgentRevenueService) {}

  @Get('revenue')
  async revenue(@Req() request: SessionRequest, @Query(new SchemaPipe(ownlineAgentRevenueQuerySchema)) query: { days: number }) {
    return { data: await this.service.revenue(request.user, query.days) };
  }

  @Get('term-pricing')
  async termPricing(@Req() request: SessionRequest) { return { data: await this.service.termPricing(request.user) }; }

  @Put('term-pricing')
  async saveTermPricing(@Req() request: SessionRequest, @Body(new SchemaPipe(ownlineTermPricingInputSchema)) input: OwnlineTermPricingInput) {
    return { data: await this.service.saveTermPricing(request.user, input) };
  }
}
