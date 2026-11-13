import type { QueryResult, QueryResultRow } from 'pg';

export type SqlClient = { query<T extends QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<T>> };
import type { OwnlineArea, OwnlinePlan, OwnlineQuota } from '@linepool/contracts/ownline';
import { ApiFailure } from '../http.js';

export type OwnlinePlanRow = {
  id: string;
  days: 7 | 30;
  points_price: number;
  version: number;
  price_minor: string;
  currency: string;
  label: string;
};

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

/** SQL relation for currently sellable official-shop numbers. `ignoreOwnerLock` hides that buyer's own hold. */
export function availableNumbersSql(ignoreOwnerLock = false) {
  const ownLock = ignoreOwnerLock ? 'AND held.user_id<>$2::uuid' : '';
  return `SELECT n.id,n.phone_number,n.region_id,n.resource_expires_at,a.provider,n.created_at,n.display_metadata
    FROM phone_numbers n
    JOIN upstream_accounts a ON a.id=n.upstream_account_id
    WHERE n.region_id='us' AND n.resource_status='ONLINE' AND NOT n.source_missing AND NOT n.manual_hold AND n.sale_enabled
      AND a.storefront_id='ownline' AND a.owner_kind='AGENT' AND NOT a.historical_only
      AND a.provider IN ('pingcode','pingcode-mock') AND a.status='ACTIVE' AND a.auth_status='ACTIVE'
      AND a.enabled_capabilities @> ARRAY['NUMBER_LEASE']::text[]
      AND EXISTS (SELECT 1 FROM shops s WHERE s.site_id='ownline' AND s.kind='OFFICIAL' AND s.status='ACTIVE' AND s.connection_id=a.id)
      AND EXISTS (SELECT 1 FROM provider_resource_bindings b WHERE b.provider=a.provider AND b.number_id=n.id AND b.external_project_id IS NULL)
      AND EXISTS (SELECT 1 FROM lease_plans p WHERE p.storefront_id='ownline' AND p.active AND p.days IN (7,30)
        AND (n.resource_expires_at IS NULL OR n.resource_expires_at>clock_timestamp()))
      AND NOT EXISTS (SELECT 1 FROM ownline_leases l WHERE l.number_id=n.id AND l.status IN ('ACTIVE','HELD'))
      AND NOT EXISTS (SELECT 1 FROM ownline_number_releases r WHERE r.number_id=n.id AND r.relisted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM ownline_number_locks held WHERE held.number_id=n.id AND held.expires_at>clock_timestamp() ${ownLock})`;
}

export async function availableNumber(client: SqlClient, numberId: string, ignoreLockOwnerId?: string) {
  const sql = availableNumbersSql(Boolean(ignoreLockOwnerId));
  const { rows: [row] } = ignoreLockOwnerId
    ? await client.query<OwnlineNumberRow>(`SELECT * FROM (${sql}) available WHERE id=$1`, [numberId, ignoreLockOwnerId])
    : await client.query<OwnlineNumberRow>(`SELECT * FROM (${sql}) available WHERE id=$1`, [numberId]);
  return row ?? null;
}

export async function alternativeNumbers(client: SqlClient, area: string, limit = 5) {
  const { rows } = await client.query<{ id: string; phone_number: string }>(
    `SELECT id,phone_number FROM (${availableNumbersSql()}) available
      WHERE substring(phone_number FROM 3 FOR 3)=$1 ORDER BY phone_number,id LIMIT $2`, [area, limit]);
  return rows.map(row => ({ id: row.id, number: row.phone_number }));
}

/**
 * PC keeps a number usable for as long as OwnLine asks (renewal requests), so the PC expiry no longer has to cover
 * the whole term. A new rental only needs a number that is not already expired (unknown expiry is accepted);
 * a renewal (startsAt given) never depends on the PC expiry.
 */
export async function plansForNumber(client: SqlClient, numberId: string, startsAt?: Date) {
  const { rows } = await client.query<OwnlinePlanRow>(`SELECT p.id,p.days,p.points_price,p.version,p.price_minor,p.currency,p.label
    FROM lease_plans p JOIN phone_numbers n ON n.id=$1
    WHERE p.storefront_id='ownline' AND p.active AND p.days IN (7,30)
      AND ($2::timestamptz IS NOT NULL OR n.resource_expires_at IS NULL OR n.resource_expires_at>clock_timestamp())
    ORDER BY p.days FOR SHARE OF p`, [numberId, startsAt ?? null]);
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

export async function lockCommerceResources(client: SqlClient, userId: string, numberId: string) {
  const keys = [`ownline:number:${numberId}`, `ownline:user:${userId}`].sort();
  for (const key of keys) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key]);
}

export function formatArea(code: string, count: number, state: string | null, city: string | null): OwnlineArea {
  return ownlineArea(code, count, state || city ? { state: state ?? undefined, city: city ?? undefined } : undefined);
}
