import { Injectable } from '@nestjs/common';
import type { OwnlineArea, OwnlineCatalogSummary, OwnlineNumberOffer, OwnlineNumbersPage, OwnlinePickInput, OwnlineTierStock } from '@westripa/contracts/ownline';
import { ownlineAreaCodeSchema } from '@westripa/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import {
  availableNumbersSql, decodeCursor, encodeCursor, formatArea, maskOwnlinePhone, quotaForNumber,
  type OwnlineNumberRow,
} from './commerce-common.js';
import { firstPeriodPrice, loadTermPricing, MAX_TERM_DAYS, offerPlans, remainingDays, tierRanges } from './term-pricing.js';

type CountRow = { available: number };
type AreaRow = { code: string; available: number; state: string | null; city: string | null };

@Injectable()
export class OwnlineCatalog {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private availableSql() {
    return availableNumbersSql(false, false, this.environment.siteId === 'ownline');
  }

  /** Every read takes the selling shop resolved from the request host; null (no official shop yet) sells nothing. */
  async summary(shopId: string | null): Promise<OwnlineCatalogSummary> {
    if (!shopId) return { countries: [{ id: 'us', name: 'United States', available: 0 }], plans: [], minPoints: null };
    const [stock, planRows] = await Promise.all([
      this.db.query<CountRow>(`SELECT count(*)::int AS available FROM (${this.availableSql()}) available`, [shopId]),
      this.db.query<{ days: number; points_price: number }>(`SELECT p.days,p.points_price FROM ownline_shop_plans p
        JOIN ownline_plan_durations d ON d.days=p.days AND d.enabled
        WHERE p.shop_id=$1 AND p.active AND EXISTS (
          SELECT 1 FROM (${this.availableSql()}) available
          WHERE available.resource_expires_at IS NULL OR available.resource_expires_at>now())
        ORDER BY d.sort_order,p.days`, [shopId]),
    ]);
    const available = stock.rows[0]?.available ?? 0;
    const plans = planRows.rows.map(row => ({ days: row.days, points: row.points_price }));
    const pricing = await loadTermPricing(this.db, shopId);
    if (pricing) {
      // PC-aligned shop: plans are the renewal prices; the entry price is the cheapest tier that currently has stock.
      const tiers = tierRanges(pricing);
      let minPoints: number | null = null;
      if (available && tiers.length) {
        const { rows: dayRows } = await this.db.query<{ days: number; available: number }>(`SELECT
            floor(extract(epoch FROM available.resource_expires_at-now())/86400)::int AS days,count(*)::int AS available
          FROM (${this.availableSql()}) available
          WHERE available.resource_expires_at IS NOT NULL
          GROUP BY 1`, [shopId]);
        const inStock = tiers.filter(tier => dayRows.some(row => row.available > 0 && row.days >= tier.minDays && row.days <= tier.maxDays));
        minPoints = (inStock.length ? inStock : tiers).reduce((best, tier) => Math.min(best, tier.points), Infinity);
        if (!Number.isFinite(minPoints)) minPoints = null;
      }
      return { countries: [{ id: 'us', name: 'United States', available }], plans, tiers, minPoints };
    }
    return {
      countries: [{ id: 'us', name: 'United States', available }],
      plans,
      minPoints: plans.length ? Math.min(...plans.map(plan => plan.points)) : null,
      tiers: null,
    };
  }

  /** Sellable stock per first-period tier (whole PC days left, same rounding as remainingDays), optionally in one area. */
  async tierStock(shopId: string | null, area?: string): Promise<OwnlineTierStock> {
    const pricing = await loadTermPricing(this.db, shopId);
    if (!shopId || !pricing) return { tiers: [], monthly: null };
    const { rows } = await this.db.query<{ days: number; available: number }>(`SELECT
        floor(extract(epoch FROM available.resource_expires_at-now())/86400)::int AS days,count(*)::int AS available
      FROM (${this.availableSql()}) available
      WHERE available.resource_expires_at IS NOT NULL AND ($2::text IS NULL OR substring(available.phone_number FROM 3 FOR 3)=$2)
      GROUP BY 1`, [shopId, area ?? null]);
    const { rows: [monthly] } = await this.db.query<{ points_price: number }>(`SELECT p.points_price FROM ownline_shop_plans p
      JOIN ownline_plan_durations d ON d.days=p.days AND d.enabled WHERE p.shop_id=$1 AND p.days=30 AND p.active`, [shopId]);
    return {
      tiers: tierRanges(pricing).map(tier => ({ ...tier,
        available: rows.filter(row => row.days >= tier.minDays && row.days <= tier.maxDays).reduce((sum, row) => sum + row.available, 0) })),
      monthly: monthly?.points_price ?? null,
    };
  }

  /**
   * A random sellable number whose first period falls in [minDays, maxDays] (and area). Candidates are re-checked with the
   * same offer rules checkout uses, so the buyer lands on a number that can actually be bought. Checkout locks it.
   */
  async pick(shopId: string | null, input: OwnlinePickInput): Promise<{ numberId: string }> {
    if (!shopId) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'No numbers are on sale');
    const { rows } = await this.db.query<{ id: string }>(`SELECT available.id FROM (${this.availableSql()}) available
      WHERE available.resource_expires_at IS NOT NULL
        AND floor(extract(epoch FROM available.resource_expires_at-now())/86400) BETWEEN $2 AND $3
        AND ($4::text IS NULL OR substring(available.phone_number FROM 3 FOR 3)=$4)
      ORDER BY random() LIMIT 8`, [shopId, input.minDays, input.maxDays, input.area ?? null]);
    for (const row of rows) {
      const plans = await offerPlans(this.db, shopId, row.id);
      const first = plans[0]?.firstDays ?? null;
      if (plans.length && (first === null || (first >= input.minDays && first <= input.maxDays))) return { numberId: row.id };
    }
    throw new ApiFailure(404, 'TIER_SOLD_OUT', 'No number is left in this tier');
  }

  async areas(shopId: string | null): Promise<{ country: 'us'; areas: OwnlineArea[] }> {
    if (!shopId) return { country: 'us', areas: [] };
    const { rows } = await this.db.query<AreaRow>(`SELECT substring(phone_number FROM 3 FOR 3) AS code,count(*)::int AS available,
        min(NULLIF(display_metadata->>'state','')) AS state,min(NULLIF(display_metadata->>'city','')) AS city
      FROM (${this.availableSql()}) available GROUP BY substring(phone_number FROM 3 FOR 3)
      ORDER BY code`, [shopId]);
    return { country: 'us', areas: rows.map(row => formatArea(row.code, row.available, row.state, row.city)) };
  }

  async numbers(shopId: string | null, input: { area?: string; digits?: string; cursor?: string; limit: number }): Promise<OwnlineNumbersPage> {
    const cursor = decodeCursor(input.cursor);
    if (cursor && (typeof cursor.area !== 'string' || !ownlineAreaCodeSchema.safeParse(cursor.area).success
      || typeof cursor.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(cursor.id))) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    }
    if (!shopId) return { items: [], nextCursor: null };
    // Never expose, sort by, or search hidden local digits before payment: `digits` only matches the public area code
    // so callers cannot reconstruct masked digits via substring-oracle queries, and cursors carry only (area, id).
    const { rows } = await this.db.query<OwnlineNumberRow & { plan_days: number[] }>(`SELECT available.*,eligible.days AS plan_days
      FROM (${this.availableSql()}) available
      CROSS JOIN LATERAL (
        SELECT array_agg(p.days ORDER BY d.sort_order,p.days) AS days
        FROM ownline_shop_plans p JOIN ownline_plan_durations d ON d.days=p.days AND d.enabled
        WHERE p.shop_id=$1 AND p.active
          AND (available.resource_expires_at IS NULL OR available.resource_expires_at>now())
      ) eligible
      WHERE cardinality(eligible.days)>0 AND ($2::text IS NULL OR substring(available.phone_number FROM 3 FOR 3)=$2)
        AND ($3::text IS NULL OR (substring(available.phone_number FROM 3 FOR 3),available.id)>($3::text,$4::uuid))
        AND ($6::text IS NULL OR strpos(substring(available.phone_number FROM 3 FOR 3),$6)>0)
      ORDER BY substring(available.phone_number FROM 3 FOR 3),available.id LIMIT $5`, [shopId, input.area ?? null, cursor?.area ?? null, cursor?.id ?? null, input.limit + 1,
      input.digits ?? null]);
    const hasMore = rows.length > input.limit;
    const pageRows = hasMore ? rows.slice(0, input.limit) : rows;
    const pricing = await loadTermPricing(this.db, shopId);
    const monthly = pricing ? (await this.db.query<{ id: string; shop_id: string; days: number; points_price: number; version: number }>(
      `SELECT p.id,p.shop_id,p.days,p.points_price,p.version FROM ownline_shop_plans p JOIN ownline_plan_durations d ON d.days=p.days AND d.enabled
        WHERE p.shop_id=$1 AND p.days=30 AND p.active`, [shopId])).rows[0] : undefined;
    const items = pageRows.map(row => {
      const base = { id: row.id, number: maskOwnlinePhone(row.phone_number), area: row.phone_number.slice(2, 5), planDays: row.plan_days };
      if (!pricing) return base;
      const first = remainingDays(row.resource_expires_at);
      if (first !== null && first > MAX_TERM_DAYS) return base;
      const quote = first === null ? null : firstPeriodPrice(pricing, first, monthly);
      return { ...base, planDays: first === null ? base.planDays : [first, ...row.plan_days.map(days => first + days).filter(days => days <= 365)],
        firstDays: quote ? first : null, fromPoints: quote?.points ?? null };
    });
    const last = pageRows.at(-1);
    return { items, nextCursor: hasMore && last ? encodeCursor({ area: last.phone_number.slice(2, 5), id: last.id }) : null };
  }

  async numberOffer(shopId: string | null, numberId: string): Promise<OwnlineNumberOffer> {
    if (!shopId) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'Number is not available');
    const { rows: [row] } = await this.db.query<OwnlineNumberRow>(
      `SELECT * FROM (${this.availableSql()}) available WHERE id=$2`, [shopId, numberId]);
    if (!row) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'Number is not available');
    const [plans, quota] = await Promise.all([
      offerPlans(this.db, shopId, row.id),
      quotaForNumber(this.db, row.id, row.provider),
    ]);
    if (!plans.length) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'Number is not available');
    const first = plans[0]?.firstDays ?? null;
    return {
      number: { id: row.id, number: maskOwnlinePhone(row.phone_number), area: row.phone_number.slice(2, 5), planDays: plans.map(plan => plan.days),
        ...(first === null ? {} : { firstDays: first, fromPoints: plans[0]!.points }) },
      plans,
      quota,
    };
  }
}
