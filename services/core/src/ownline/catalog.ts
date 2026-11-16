import { Injectable } from '@nestjs/common';
import type { OwnlineArea, OwnlineCatalogSummary, OwnlineNumberOffer, OwnlineNumbersPage } from '@linepool/contracts/ownline';
import { ownlinePhoneSchema } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import {
  availableNumbersSql, decodeCursor, encodeCursor, formatArea, plansForNumber, planView, quotaForNumber,
  type OwnlineNumberRow,
} from './commerce-common.js';

type CountRow = { available: number };
type AreaRow = { code: string; available: number; state: string | null; city: string | null };

@Injectable()
export class OwnlineCatalog {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  /** Every read takes the selling shop resolved from the request host; null (no official shop yet) sells nothing. */
  async summary(shopId: string | null): Promise<OwnlineCatalogSummary> {
    if (!shopId) return { countries: [{ id: 'us', name: 'United States', available: 0 }], plans: [], minPoints: null };
    const [stock, planRows] = await Promise.all([
      this.db.query<CountRow>(`SELECT count(*)::int AS available FROM (${availableNumbersSql()}) available`, [shopId, this.environment.siteId]),
      this.db.query<{ days: number; points_price: number }>(`SELECT p.days,p.points_price FROM ownline_shop_plans p
        JOIN ownline_plan_durations d ON d.days=p.days AND d.enabled WHERE p.shop_id=$1 AND p.active ORDER BY d.sort_order,p.days`, [shopId]),
    ]);
    const available = stock.rows[0]?.available ?? 0;
    const plans = planRows.rows.map(row => ({ days: row.days, points: row.points_price }));
    return {
      countries: [{ id: 'us', name: 'United States', available }],
      plans,
      minPoints: plans.length ? Math.min(...plans.map(plan => plan.points)) : null,
    };
  }

  async areas(shopId: string | null): Promise<{ country: 'us'; areas: OwnlineArea[] }> {
    if (!shopId) return { country: 'us', areas: [] };
    const { rows } = await this.db.query<AreaRow>(`SELECT substring(phone_number FROM 3 FOR 3) AS code,count(*)::int AS available,
        min(NULLIF(display_metadata->>'state','')) AS state,min(NULLIF(display_metadata->>'city','')) AS city
      FROM (${availableNumbersSql()}) available GROUP BY substring(phone_number FROM 3 FOR 3)
      ORDER BY code`, [shopId, this.environment.siteId]);
    return { country: 'us', areas: rows.map(row => formatArea(row.code, row.available, row.state, row.city)) };
  }

  async numbers(shopId: string | null, input: { area: string; cursor?: string; limit: number }): Promise<OwnlineNumbersPage> {
    const cursor = decodeCursor(input.cursor);
    if (cursor && (typeof cursor.number !== 'string' || !ownlinePhoneSchema.safeParse(cursor.number).success
      || typeof cursor.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(cursor.id))) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    }
    if (!shopId) return { items: [], nextCursor: null };
    const { rows } = await this.db.query<OwnlineNumberRow>(`SELECT * FROM (${availableNumbersSql()}) available
      WHERE substring(phone_number FROM 3 FOR 3)=$3
        AND ($4::text IS NULL OR (phone_number,id)>($4::text,$5::uuid))
      ORDER BY phone_number,id LIMIT $6`, [shopId, this.environment.siteId, input.area, cursor?.number ?? null, cursor?.id ?? null, input.limit + 1]);
    const hasMore = rows.length > input.limit;
    const pageRows = hasMore ? rows.slice(0, input.limit) : rows;
    // Every listed row already passed the shop-has-plan and not-expired checks, so it sells every active shop plan.
    const { rows: planRows } = pageRows.length
      ? await this.db.query<{ days: number }>(`SELECT p.days FROM ownline_shop_plans p
          JOIN ownline_plan_durations d ON d.days=p.days AND d.enabled WHERE p.shop_id=$1 AND p.active ORDER BY d.sort_order,p.days`, [shopId])
      : { rows: [] as Array<{ days: number }> };
    const planDays = planRows.map(plan => plan.days);
    const items = planDays.length ? pageRows.map(row => ({
      id: row.id,
      number: row.phone_number,
      area: row.phone_number.slice(2, 5),
      planDays,
    })) : [];
    const last = pageRows.at(-1);
    return { items, nextCursor: hasMore && last ? encodeCursor({ number: last.phone_number, id: last.id }) : null };
  }

  async numberOffer(shopId: string | null, numberId: string): Promise<OwnlineNumberOffer> {
    if (!shopId) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'Number is not available');
    const { rows: [row] } = await this.db.query<OwnlineNumberRow>(
      `SELECT * FROM (${availableNumbersSql()}) available WHERE id=$3`, [shopId, this.environment.siteId, numberId]);
    if (!row) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'Number is not available');
    const [planRows, quota] = await Promise.all([
      plansForNumber(this.db, shopId, row.id),
      quotaForNumber(this.db, row.id, row.provider),
    ]);
    if (!planRows.length) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'Number is not available');
    const planDays = planRows.map(plan => plan.days);
    return {
      number: { id: row.id, number: row.phone_number, area: row.phone_number.slice(2, 5), planDays },
      plans: planRows.map(planView),
      quota,
    };
  }
}
