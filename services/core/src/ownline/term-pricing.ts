import type { OwnlinePlan, OwnlineTermPricingInput } from '@westripa/contracts/ownline';
import { availableNumbersSql, herosmsReservedSql, plansForNumber, planView, type SqlClient } from './commerce-common.js';

/**
 * PC-aligned rental terms (migration 069). A shop with a term-pricing row sells the remaining days of the number's
 * current PC period as the first period, priced by tier, optionally plus one regular plan on top. The first period is
 * whole days counted down from the PC expiry, so the lease never ends after the PC period it was sold from.
 */
export type TermPricing = { shopId: string; minListDays: number; poolSize: number | null; version: number; tiers: { maxDays: number; points: number }[] };
type ShopPlan = { id: string; shop_id: string; days: number; points_price: number; version: number };

const DAY_MS = 86_400_000;
export const MAX_TERM_DAYS = 365;

export async function loadTermPricing(client: SqlClient, shopId: string | null): Promise<TermPricing | null> {
  if (!shopId) return null;
  const { rows: [row] } = await client.query<{ min_list_days: number; pool_size: number | null; version: number; tiers: TermPricing['tiers'] }>(
    `SELECT p.min_list_days,p.pool_size,p.version,COALESCE((
        SELECT json_agg(json_build_object('maxDays',t.max_days,'points',t.points_price) ORDER BY t.max_days)
          FROM ownline_shop_term_tiers t WHERE t.shop_id=p.shop_id
      ),'[]'::json) AS tiers FROM ownline_shop_term_pricing p WHERE p.shop_id=$1`, [shopId]);
  if (!row) return null;
  return { shopId, minListDays: row.min_list_days, poolSize: row.pool_size, version: row.version, tiers: row.tiers };
}

/** The caller holds the official shop row lock, shared with agent pricing writes. */
export async function saveOfficialTermPricing(client: SqlClient, actorId: string, shopId: string, input: OwnlineTermPricingInput, includeOwnlinePools = true) {
  const { minListDays, poolSize, tiers } = input;
  const before = await loadTermPricing(client, shopId);
  const { rows: [saved] } = await client.query<{ version: number }>(`
    INSERT INTO ownline_shop_term_pricing(shop_id,min_list_days,pool_size,version)
      VALUES($1,$2,$3,(SELECT COALESCE(MAX(version),0)+1 FROM ownline_shop_plans WHERE shop_id=$1))
    ON CONFLICT(shop_id) DO UPDATE SET min_list_days=EXCLUDED.min_list_days,pool_size=EXCLUDED.pool_size,
      version=ownline_shop_term_pricing.version+1,updated_at=now()
    RETURNING version`, [shopId, minListDays, poolSize]);
  await client.query('DELETE FROM ownline_shop_term_tiers WHERE shop_id=$1', [shopId]);
  await client.query(`INSERT INTO ownline_shop_term_tiers(shop_id,max_days,points_price)
    SELECT $1,t.max_days,t.points FROM unnest($2::int[],$3::int[]) AS t(max_days,points)`,
  [shopId, tiers.map(tier => tier.maxDays), tiers.map(tier => tier.points)]);
  const after = { shopId, minListDays, poolSize, version: saved!.version, tiers };
  await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
    VALUES($1,'OWNLINE_OFFICIAL_TERM_PRICING',$2,'Administrator set official shop term pricing',$3::jsonb,$4::jsonb)`,
  [actorId, shopId, JSON.stringify(before), JSON.stringify(after)]);
  if (poolSize !== null) await refillPool(client, after, 0, includeOwnlinePools);
}

/** Whole days left in the PC period; null when PC did not report an expiry (such numbers are not sold here). */
export function remainingDays(resourceExpiresAt: Date | null, now = Date.now()) {
  if (!resourceExpiresAt) return null;
  return Math.floor((resourceExpiresAt.getTime() - now) / DAY_MS);
}

/** Rare numbers whose upstream expiry exceeds MAX_TERM_DAYS fall back to the shop's standard fixed-duration plans. */
export function exceedsMaxTermDays(resourceExpiresAt: Date | null, now = Date.now()) {
  const days = remainingDays(resourceExpiresAt, now);
  return days !== null && days > MAX_TERM_DAYS;
}

/** The tier list with each tier's lower bound, for display. */
export function tierRanges(pricing: TermPricing) {
  let floor = pricing.minListDays;
  return pricing.tiers.filter(tier => tier.maxDays >= pricing.minListDays).map(tier => {
    const range = { minDays: floor, maxDays: tier.maxDays, points: tier.points };
    floor = tier.maxDays + 1;
    return range;
  });
}

/**
 * Price of the first period. Up to 30 days uses the tier; a PC period renewed further ahead is priced as whole months
 * at the shop's 30-day plan plus the tier for the rest (a rest below the lowest tier uses the lowest tier).
 */
export function firstPeriodPrice(pricing: TermPricing, days: number, monthly: ShopPlan | undefined): { points: number; version: number } | null {
  if (days < pricing.minListDays || days > MAX_TERM_DAYS || !pricing.tiers.length) return null;
  const tierFor = (value: number) => pricing.tiers.find(tier => tier.maxDays >= value)?.points;
  if (days <= 30) {
    const points = tierFor(days);
    return points ? { points, version: pricing.version } : null;
  }
  if (!monthly) return null;
  const months = Math.floor((days - 1) / 30);
  const rest = days - months * 30;
  const points = (tierFor(rest) ?? pricing.tiers[0]!.points) + months * monthly.points_price;
  return { points, version: pricing.version + monthly.version };
}

/**
 * Options for one number: the first period alone, then first period + each active plan. The quote version adds the
 * versions it was priced from (all only increase), so any price change on either side changes it.
 */
export async function termOptions(client: SqlClient, pricing: TermPricing, resourceExpiresAt: Date | null): Promise<OwnlinePlan[]> {
  const first = remainingDays(resourceExpiresAt);
  if (first === null) return [];
  const { rows: plans } = await client.query<ShopPlan>(`SELECT p.id,p.shop_id,p.days,p.points_price,p.version
    FROM ownline_shop_plans p JOIN ownline_plan_durations d ON d.days=p.days AND d.enabled
    WHERE p.shop_id=$1 AND p.active ORDER BY d.sort_order,p.days`, [pricing.shopId]);
  const quote = firstPeriodPrice(pricing, first, plans.find(plan => plan.days === 30));
  if (!quote) return [];
  const options: OwnlinePlan[] = [{ days: first, points: quote.points, quoteVersion: quote.version, firstDays: first, addDays: 0 }];
  for (const plan of plans) {
    if (first + plan.days > MAX_TERM_DAYS) continue;
    options.push({ days: first + plan.days, points: quote.points + plan.points_price, quoteVersion: quote.version + plan.version,
      firstDays: first, addDays: plan.days });
  }
  return options;
}

export async function termPlan(client: SqlClient, shopId: string, days: number) {
  const { rows: [plan] } = await client.query<ShopPlan>(`SELECT p.id,p.shop_id,p.days,p.points_price,p.version
    FROM ownline_shop_plans p JOIN ownline_plan_durations d ON d.days=p.days AND d.enabled
    WHERE p.shop_id=$1 AND p.days=$2 AND p.active FOR SHARE OF p`, [shopId, days]);
  return plan ?? null;
}

/**
 * Keeps up to `pool_size` sellable numbers listed by adding numbers that have no listing row yet. An existing
 * `listed=false` row is an explicit agent delist and is never flipped back. `sellableCount` is only a fast-path hint:
 * the real count is read again after the lock, because a purchase or maintenance tick may have just changed it.
 *
 * Concurrent listing edits take the shop row first (agents lock their shop, this refill locks it too). Refill uses
 * SKIP LOCKED there and on the listing foreign-key parents, so a purchase or the maintenance tick skips this pool
 * for one cycle instead of waiting on, or deadlocking with, an agent edit. The worker retries on its next tick.
 */
export async function refillPool(client: SqlClient, pricing: TermPricing, sellableCount: number, includeOwnlinePools = true): Promise<number> {
  if (!pricing.poolSize || sellableCount >= pricing.poolSize) return 0;
  const { rows: [shop] } = await client.query<{ created_by: string }>(
    `SELECT created_by FROM shops WHERE id=$1 AND site_id=current_setting('app.site_id') FOR NO KEY UPDATE SKIP LOCKED`, [pricing.shopId]);
  if (!shop) return 0;
  // Pre-lock every listing foreign-key parent; a locked parent means another writer owns this cycle.
  const { rowCount: creator } = await client.query(
    'SELECT 1 FROM users WHERE id=$1 FOR KEY SHARE SKIP LOCKED', [shop.created_by]);
  if (creator !== 1) return 0;
  const { rows: [sellable] } = await client.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM (${availableNumbersSql(false, false, includeOwnlinePools)}) available`, [pricing.shopId]);
  const missing = pricing.poolSize - (sellable?.count ?? 0);
  if (missing <= 0) return 0;
  const { rowCount } = await client.query(`WITH candidates AS (
      SELECT n.id FROM phone_numbers n
      JOIN upstream_accounts a ON a.id=n.upstream_account_id
      JOIN shops s ON s.connection_id=a.id AND s.id=$1 AND s.status='ACTIVE'
      LEFT JOIN ownline_number_listings li ON li.number_id=n.id
      WHERE li.number_id IS NULL
        AND n.region_id='us' AND n.resource_status='ONLINE' AND NOT n.source_missing AND NOT n.manual_hold AND n.sale_enabled
        AND a.status='ACTIVE' AND a.auth_status='ACTIVE' AND NOT a.historical_only
        AND n.resource_expires_at>=now()+$2::int*interval '24 hours'
        AND EXISTS (SELECT 1 FROM provider_resource_bindings b WHERE b.provider=a.provider AND b.number_id=n.id AND b.external_project_id IS NULL)
        AND NOT EXISTS (SELECT 1 FROM ownline_leases l WHERE l.number_id=n.id AND l.status IN ('ACTIVE','HELD'))
        AND NOT EXISTS (SELECT 1 FROM ownline_lease_periods period WHERE period.number_id=n.id AND period.ends_at>clock_timestamp())
        AND NOT EXISTS (SELECT 1 FROM ownline_quota_snapshots q WHERE q.number_id=n.id AND q.state='EXHAUSTED')
        AND NOT EXISTS (SELECT 1 FROM ownline_number_releases r WHERE r.number_id=n.id AND r.relisted_at IS NULL)
        ${includeOwnlinePools ? `AND NOT EXISTS (SELECT 1 FROM ownline_otp_orders otp WHERE otp.number_id=n.id AND otp.status IN ('WAITING','SUCCESS'))
        AND NOT ${herosmsReservedSql('n.id')}` : ''}
      ORDER BY md5(n.id::text||current_date::text) LIMIT $3
      FOR KEY SHARE OF n SKIP LOCKED)
    INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
    SELECT candidates.id,$1,true,$4 FROM candidates
    ON CONFLICT (number_id) DO NOTHING`,
  [pricing.shopId, pricing.minListDays, missing, shop.created_by]);
  return rowCount ?? 0;
}

/** What a buyer can choose for one number in `shopId`: term options for a PC-aligned shop, fixed plans otherwise. */
export async function offerPlans(client: SqlClient, shopId: string | null, numberId: string): Promise<OwnlinePlan[]> {
  const pricing = await loadTermPricing(client, shopId);
  if (!pricing) return (await plansForNumber(client, shopId, numberId)).map(planView);
  const { rows: [number] } = await client.query<{ resource_expires_at: Date | null }>(
    'SELECT resource_expires_at FROM phone_numbers WHERE id=$1', [numberId]);
  if (!number) return [];
  if (exceedsMaxTermDays(number.resource_expires_at)) return (await plansForNumber(client, shopId, numberId)).map(planView);
  return termOptions(client, pricing, number.resource_expires_at);
}
