import { Injectable } from '@nestjs/common';
import type { OwnlineArea, OwnlineCatalogSummary, OwnlineNumberOffer, OwnlineNumbersPage } from '@linepool/contracts/ownline';
import { ownlinePhoneSchema } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { ApiFailure } from '../http.js';
import {
  availableNumbersSql, decodeCursor, encodeCursor, formatArea, plansForNumber, planView, quotaForNumber,
  type OwnlineNumberRow,
} from './commerce-common.js';

type CountRow = { available: number };
type AreaRow = { code: string; available: number; state: string | null; city: string | null };

@Injectable()
export class OwnlineCatalog {
  constructor(private readonly db: Database) {}

  async summary(): Promise<OwnlineCatalogSummary> {
    const [stock, planRows] = await Promise.all([
      this.db.query<CountRow>(`SELECT count(*)::int AS available FROM (${availableNumbersSql()}) available`),
      this.db.query<{ days: 7 | 30; points_price: number }>(`SELECT days,points_price FROM lease_plans
        WHERE storefront_id='ownline' AND active AND days IN (7,30) ORDER BY days`),
    ]);
    const available = stock.rows[0]?.available ?? 0;
    const plans = planRows.rows.map(row => ({ days: row.days, points: row.points_price }));
    return {
      countries: [{ id: 'us', name: 'United States', available }],
      plans,
      minPoints: plans.length ? Math.min(...plans.map(plan => plan.points)) : null,
    };
  }

  async areas(): Promise<{ country: 'us'; areas: OwnlineArea[] }> {
    const { rows } = await this.db.query<AreaRow>(`SELECT substring(phone_number FROM 3 FOR 3) AS code,count(*)::int AS available,
        min(NULLIF(display_metadata->>'state','')) AS state,min(NULLIF(display_metadata->>'city','')) AS city
      FROM (${availableNumbersSql()}) available GROUP BY substring(phone_number FROM 3 FOR 3)
      ORDER BY code`);
    return { country: 'us', areas: rows.map(row => formatArea(row.code, row.available, row.state, row.city)) };
  }

  async numbers(input: { area: string; cursor?: string; limit: number }): Promise<OwnlineNumbersPage> {
    const cursor = decodeCursor(input.cursor);
    if (cursor && (typeof cursor.number !== 'string' || !ownlinePhoneSchema.safeParse(cursor.number).success
      || typeof cursor.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(cursor.id))) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    }
    const { rows } = await this.db.query<OwnlineNumberRow>(`SELECT * FROM (${availableNumbersSql()}) available
      WHERE substring(phone_number FROM 3 FOR 3)=$1
        AND ($2::text IS NULL OR (phone_number,id)>($2::text,$3::uuid))
      ORDER BY phone_number,id LIMIT $4`, [input.area, cursor?.number ?? null, cursor?.id ?? null, input.limit + 1]);
    const hasMore = rows.length > input.limit;
    const pageRows = hasMore ? rows.slice(0, input.limit) : rows;
    const planRows = pageRows.length
      ? await this.db.query<{ number_id: string; days: 7 | 30 }>(`SELECT n.id AS number_id,plan.days FROM phone_numbers n
          JOIN lease_plans plan ON plan.storefront_id='ownline' AND plan.active AND plan.days IN (7,30)
          WHERE n.id=ANY($1::uuid[])
            AND (n.resource_expires_at IS NULL OR n.resource_expires_at>=now()+plan.days*interval '24 hours')
          ORDER BY plan.days`, [pageRows.map(row => row.id)])
      : { rows: [] as Array<{ number_id: string; days: 7 | 30 }> };
    const byNumber = new Map<string, Array<7 | 30>>();
    for (const plan of planRows.rows) {
      const days = byNumber.get(plan.number_id) ?? [];
      days.push(plan.days);
      byNumber.set(plan.number_id, days);
    }
    const items = pageRows.flatMap(row => {
      const planDays = byNumber.get(row.id) ?? [];
      return planDays.length ? [{
        id: row.id,
        number: row.phone_number,
        area: row.phone_number.slice(2, 5),
        planDays,
      }] : [];
    });
    const last = pageRows.at(-1);
    return { items, nextCursor: hasMore && last ? encodeCursor({ number: last.phone_number, id: last.id }) : null };
  }

  async numberOffer(numberId: string): Promise<OwnlineNumberOffer> {
    const { rows: [row] } = await this.db.query<OwnlineNumberRow>(
      `SELECT * FROM (${availableNumbersSql()}) available WHERE id=$1`, [numberId]);
    if (!row) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'Number is not available');
    const [planRows, quota] = await Promise.all([
      plansForNumber(this.db, row.id),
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
