import { z } from 'zod';
import type { PoolClient } from 'pg';
import { ApiFailure } from '../http.js';

type QueryClient = Pick<PoolClient, 'query'>;

/** OwnLine buyer routes must be local self-service accounts even though the site has no legacy global guard. */
export async function requireLocalBuyer(client: QueryClient, userId: string): Promise<void> {
  const { rows: [user] } = await client.query<{ auth_kind: 'LOCAL' | 'PINCLODE'; account_status: 'ACTIVE' | 'DISABLED' }>(
    'SELECT auth_kind,account_status FROM users WHERE id=$1', [userId]);
  if (!user) throw new ApiFailure(401, 'UNAUTHENTICATED', 'Login is required');
  if (user.auth_kind !== 'LOCAL') {
    throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'OwnLine messages and point purchases require a local self-service account');
  }
  if (user.account_status !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_DISABLED', 'Account is disabled');
}

const positionSchema = z.strictObject({
  v: z.literal(1), scope: z.string(), time: z.iso.datetime(), id: z.uuid(),
});
export type OwnlineCursorPosition = { time: string; id: string };

/** Opaque descending history cursor bound to one buyer and lease. */
export function ownlineCursor(cursor: string | undefined, scope: string): OwnlineCursorPosition | null {
  if (!cursor) return null;
  try {
    const decoded = positionSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    if (decoded.scope !== scope) throw new Error('scope');
    return { time: decoded.time, id: decoded.id };
  } catch {
    throw new ApiFailure(400, 'INVALID_CURSOR', 'History cursor is invalid for this query');
  }
}

export function ownlinePage<T extends { id: string }>(rows: T[], limit: number, scope: string,
  time: (row: T) => Date): { items: T[]; nextCursor: string | null } {
  const hasMore = rows.length > limit, items = rows.slice(0, limit), last = items.at(-1);
  return {
    items,
    nextCursor: hasMore && last
      ? Buffer.from(JSON.stringify({ v: 1, scope, time: time(last).toISOString(), id: last.id })).toString('base64url')
      : null,
  };
}
