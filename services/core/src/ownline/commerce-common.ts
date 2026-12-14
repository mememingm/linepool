import type { QueryResult, QueryResultRow } from 'pg';

export type SqlClient = { query<T extends QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<T>> };
import type { OwnlineArea, OwnlinePlan, OwnlineQuota } from '@westripa/contracts/ownline';
import { ApiFailure } from '../http.js';

/** A shop plan for a platform-enabled duration (ownline_shop_plans × ownline_plan_durations). */
export type OwnlinePlanRow = {
  id: string;
  shop_id: string;
  days: number;
  points_price: number;
  version: number;
};

/** SQL condition: shop `shopRef` has at least one active plan for a platform-enabled duration. */
export function shopHasPlanSql(shopRef: string) {
  return `EXISTS (SELECT 1 FROM ownline_shop_plans sp JOIN ownline_plan_durations pd ON pd.days=sp.days AND pd.enabled
    WHERE sp.shop_id=${shopRef} AND sp.active)`;
}

export type OwnlineNumberRow = {
  id: string;
  phone_number: string;
  region_id: string;
  resource_expires_at: Date | null;
  provider: string;
  created_at: Date;
  display_metadata: Record<string, unknown>;
};

const locations: Record<string, { state: string; city: string }> = {
  '213': { state: 'CA', city: 'Los Angeles' },
  '305': { state: 'FL', city: 'Miami' },
  '415': { state: 'CA', city: 'San Francisco' },
  '512': { state: 'TX', city: 'Austin' },
  '646': { state: 'NY', city: 'New York' },
  '702': { state: 'NV', city: 'Las Vegas' },
};

export function ownlineArea(code: string, count: number, metadata?: Record<string, unknown>): OwnlineArea {
  const fallback = locations[code];
  const state = typeof metadata?.state === 'string' ? metadata.state : fallback?.state ?? 'US';
  const city = typeof metadata?.city === 'string' ? metadata.city : fallback?.city ?? '';
  return { code, state, city, available: count };
}

/** HeroSMS exclusivity (migration 083): days a number stays out of OwnLine sales after it leaves the HeroSMS pool. */
export const HEROSMS_EXCLUSIVITY_DAYS = 60;

/**
 * SQL condition: number `numberRef` belongs to HeroSMS (in the pool, in an activation, or within 60 days of leaving the
 * pool). Every OwnLine allocation path (whole-number sales, holds, listings, trials, one-time codes) must exclude it;
 * triggers on the allocation tables refuse it as a backstop.
 */
export function herosmsReservedSql(numberRef: string) {
  return `EXISTS (SELECT 1 FROM ownline_herosms_numbers hero WHERE hero.number_id=${numberRef}
    AND (hero.enabled OR hero.active_activation_id IS NOT NULL OR hero.disabled_at>now()-interval '${HEROSMS_EXCLUSIVITY_DAYS} days'))`;
}

/**
 * SQL relation for numbers a shop currently sells: the shop's own connection, listed by the agent, online, covered by
 * at least one enabled plan through the PC resource expiry, free, and available. A PC-aligned shop (migration 069)
 * also needs a known PC expiry at least min_list_days away. `$1` is the shop id; with
 * `ignoreOwnerLock`, `$2` is a buyer whose own hold is ignored. The site comes from the database marker app.site_id.
 */
/** `belowListing`: also numbers under the shop's listing minimum (the free trial gives out the last 1-2 days too). */
export function availableNumbersSql(ignoreOwnerLock = false, belowListing = false, includeOwnlinePools = true) {
  const ownLock = ignoreOwnerLock ? 'AND held.user_id<>$2::uuid' : '';
  const listingMinimum = belowListing ? '' : `AND NOT EXISTS (SELECT 1 FROM ownline_shop_term_pricing tp WHERE tp.shop_id=s.id
        AND (n.resource_expires_at IS NULL OR n.resource_expires_at<now()+tp.min_list_days*interval '24 hours'))`;
  const ownlinePools = includeOwnlinePools ? `
      -- One-time codes (079): a number waiting for or sold to a platform never joins the whole-number pool.
      AND NOT EXISTS (SELECT 1 FROM ownline_otp_orders otp WHERE otp.number_id=n.id AND otp.status IN ('WAITING','SUCCESS'))
      -- HeroSMS exclusivity (083): pool numbers and the 60 days after they leave the pool are never sold here.
      AND NOT ${herosmsReservedSql('n.id')}` : '';
  return `SELECT n.id,n.phone_number,n.region_id,n.resource_expires_at,a.provider,n.created_at,n.display_metadata
    FROM phone_numbers n
    JOIN upstream_accounts a ON a.id=n.upstream_account_id
    JOIN shops s ON s.connection_id=a.id AND s.id=$1::uuid AND s.site_id=current_setting('app.site_id') AND s.status='ACTIVE'
    JOIN ownline_number_listings li ON li.number_id=n.id AND li.shop_id=s.id AND li.listed
    WHERE n.region_id='us' AND n.resource_status='ONLINE' AND NOT n.source_missing AND NOT n.manual_hold AND n.sale_enabled
      AND a.storefront_id=current_setting('app.site_id') AND a.owner_kind='AGENT' AND NOT a.historical_only
      AND a.provider IN ('pingcode','pingcode-mock') AND a.status='ACTIVE' AND a.auth_status='ACTIVE'
      AND a.enabled_capabilities @> ARRAY['NUMBER_LEASE']::text[]
      AND EXISTS (SELECT 1 FROM provider_resource_bindings b WHERE b.provider=a.provider AND b.number_id=n.id AND b.external_project_id IS NULL)
      AND EXISTS (SELECT 1 FROM ownline_shop_plans p JOIN ownline_plan_durations d ON d.days=p.days AND d.enabled
        WHERE p.shop_id=s.id AND p.active
          AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now()))
      ${listingMinimum}
      AND NOT EXISTS (SELECT 1 FROM ownline_leases l WHERE l.number_id=n.id AND l.status IN ('ACTIVE','HELD'))
      -- A paid period still running (e.g. on an early-released lease) would collide with the lease-period exclusion constraint.
      AND NOT EXISTS (SELECT 1 FROM ownline_lease_periods period WHERE period.number_id=n.id AND period.ends_at>clock_timestamp())
      -- PinClode reports a pre-offline line as ACTIVE (and keeps its paid-until date), so an exhausted carrier SMS
      -- quota is the reliable sign that the line can no longer receive codes: never sell or give such a number away.
      AND NOT EXISTS (SELECT 1 FROM ownline_quota_snapshots q WHERE q.number_id=n.id AND q.state='EXHAUSTED')
      AND NOT EXISTS (SELECT 1 FROM ownline_number_releases r WHERE r.number_id=n.id AND r.relisted_at IS NULL)${ownlinePools}
      AND NOT EXISTS (SELECT 1 FROM ownline_number_locks held WHERE held.number_id=n.id AND held.expires_at>clock_timestamp() ${ownLock})`;
}

export async function availableNumber(client: SqlClient, shopId: string | null, numberId: string, ignoreLockOwnerId?: string, includeOwnlinePools = true) {
   if (!shopId) return null;
   const sql = availableNumbersSql(Boolean(ignoreLockOwnerId), false, includeOwnlinePools);
   const { rows: [row] } = ignoreLockOwnerId
    ? await client.query<OwnlineNumberRow>(`SELECT * FROM (${sql}) available WHERE id=$3`, [shopId, ignoreLockOwnerId, numberId])
    : await client.query<OwnlineNumberRow>(`SELECT * FROM (${sql}) available WHERE id=$2`, [shopId, numberId]);
  return row ?? null;
}

/** Masks the 7 local digits of an unpurchased US number (+19082207424 → +1908*******) until payment completes. */
export function maskOwnlinePhone(phone: string): string {
  const match = /^\+1([2-9]\d{2})[2-9]\d{6}$/.exec(phone);
  return match ? `+1${match[1]}*******` : '+1**********';
}

export async function alternativeNumbers(client: SqlClient, shopId: string | null, area: string, limit = 5, includeOwnlinePools = true) {
  if (!shopId) return [];
  const { rows } = await client.query<{ id: string; phone_number: string }>(
    `SELECT id,phone_number FROM (${availableNumbersSql(false, false, includeOwnlinePools)}) available
      ORDER BY substring(phone_number FROM 3 FOR 3)=$2 DESC,substring(phone_number FROM 3 FOR 3),id LIMIT $3`, [shopId, area, limit]);
  return rows.map(row => ({ id: row.id, number: maskOwnlinePhone(row.phone_number) }));
}

/**
 * A new rental only needs a PC resource that has not expired yet; PC owns renewal of the upstream period, so the
 * upstream expiry is not required to cover the whole term. Unknown expiry is accepted. Renewal quotes pass `startsAt`.
 */

export async function plansForNumber(client: SqlClient, shopId: string | null, numberId: string, startsAt?: Date) {
  if (!shopId) return [];
  const { rows } = await client.query<OwnlinePlanRow>(`SELECT p.id,p.shop_id,p.days,p.points_price,p.version
    FROM ownline_shop_plans p JOIN ownline_plan_durations d ON d.days=p.days AND d.enabled
    JOIN phone_numbers n ON n.id=$2
    WHERE p.shop_id=$1 AND p.active
      AND ($3::timestamptz IS NOT NULL OR n.resource_expires_at IS NULL OR n.resource_expires_at>now())
    ORDER BY d.sort_order,p.days FOR SHARE OF p`, [shopId, numberId, startsAt ?? null]);
  return rows;
}

export function planView(plan: OwnlinePlanRow): OwnlinePlan {
  return { days: plan.days, points: plan.points_price, quoteVersion: plan.version };
}

export async function quotaForNumber(client: SqlClient, numberId: string, provider: string): Promise<OwnlineQuota> {
  const { rows: [snapshot] } = await client.query<{
    state: OwnlineQuota['state']; total: number | null; remaining: number | null; checked_at: Date; source: OwnlineQuota['source'];
  }>('SELECT state,total,remaining,checked_at,source FROM ownline_quota_snapshots WHERE number_id=$1', [numberId]);
  if (!snapshot) return { state: 'UNKNOWN', total: null, remaining: null, updatedAt: null, source: provider === 'pingcode-mock' ? 'mock' : 'pc' };
  return { state: snapshot.state, total: snapshot.total, remaining: snapshot.remaining,
    updatedAt: snapshot.checked_at.toISOString(), source: snapshot.source };
}

export function encodeCursor(value: Record<string, string>) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/** Cursor timestamps must be a full ISO instant that parses; a bare date prefix let tampered values reach a SQL cast (500). */
export function isCursorTime(value: string | undefined): value is string {
  return typeof value === 'string' && value.length <= 40
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value))
    // JS rolls 02-30 over to 03-02 but PostgreSQL rejects it, so the calendar date must survive a round trip (UTC values).
    && (!value.endsWith('Z') || new Date(value).toISOString().slice(0, 10) === value.slice(0, 10));
}
export const isCursorUuid = (value: string | undefined) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export function decodeCursor(value: string | undefined): Record<string, string> | null {
  if (value === undefined) return null;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)
      || Object.values(decoded).some(part => typeof part !== 'string')) throw new Error('invalid cursor');
    return decoded as Record<string, string>;
  } catch {
    throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
  }
}

export function idempotencyKey(value: unknown) {
  if (typeof value !== 'string' || !/^[\x21-\x7e]{1,128}$/.test(value)) {
    throw new ApiFailure(400, 'IDEMPOTENCY_KEY_REQUIRED', 'A 1–128 character Idempotency-Key is required');
  }
  return value;
}

export async function lockOwnlineNumber(client: SqlClient, numberId: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`ownline:number:${numberId}`]);
}

export async function lockCommerceResources(client: SqlClient, userId: string, numberId: string) {
  await lockOwnlineNumber(client, numberId);
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`ownline:user:${userId}`]);
}

export function formatArea(code: string, count: number, state: string | null, city: string | null): OwnlineArea {
  return ownlineArea(code, count, state || city ? { state: state ?? undefined, city: city ?? undefined } : undefined);
}
