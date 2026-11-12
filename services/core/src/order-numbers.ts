import type { PoolClient } from 'pg';

/**
 * Reserves the next LinePool order number for the Asia/Shanghai calendar day of `at`.
 * The counter row is updated inside the caller's transaction, so a failed order releases its
 * increment and numbers never repeat. `at` is an absolute instant converted by PostgreSQL, not
 * by the Node process timezone, and can be passed explicitly to exercise a different day.
 */
export async function reserveOrderNumber(client: PoolClient, siteId: string, at: Date | string = new Date(), prefix = 'LP'): Promise<string> {
  const { rows: [row] } = await client.query<{ day: string; seq: number }>(
    `INSERT INTO order_number_counters(site_id,day,last_value) VALUES($1,($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::date,1)
     ON CONFLICT (site_id,day) DO UPDATE SET last_value=order_number_counters.last_value+1
     RETURNING to_char(day,'YYMMDD') AS day,last_value AS seq`,
    [siteId, at],
  );
  if (!row) throw new Error('Order number counter did not return a value');
  return `${prefix}${row.day}${String(row.seq).padStart(4, '0')}`;
}
