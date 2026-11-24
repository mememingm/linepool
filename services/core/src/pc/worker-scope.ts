import type { Database } from '../database.js';
import type { ConnectionRow } from './model.js';

export type WorkerScopeMode = 'list' | 'agents';
export type WorkerScope = { mode: WorkerScopeMode; ids: string[]; exclude: string[] };

/**
 * The single connection-scope predicate used by every worker statement.
 *
 * - `list` selects only the allow-list; an empty allow-list selects nothing (never "everything").
 * - `agents` selects every AGENT connection except the exclusions; SELF_SERVICE connections are never polled.
 *
 * Pausing is deliberately *not* part of this predicate: paused connections still need token refreshes.
 */
export const workerScopeClause = (alias: string, modeParam: number, idsParam: number, excludeParam: number) =>
  `(CASE $${modeParam}::text
     WHEN 'list' THEN cardinality($${idsParam}::uuid[])>0 AND ${alias}.id=ANY($${idsParam}::uuid[])
     ELSE ${alias}.owner_kind='AGENT' AND NOT (${alias}.id=ANY($${excludeParam}::uuid[]))
   END)`;

export const workerScopeValues = (scope: WorkerScope) => [scope.mode, scope.ids, scope.exclude];

export type ClaimInput = {
  storefrontId: string; applicationId: string; issuer: string; provider: 'pingcode' | 'pingcode-mock'; claimId: string;
};

/** Leases the next connection whose access token is due for refresh. Pause does not exclude a connection here. */
/** [skipIds]: connections whose last refresh had an unclear result and are waiting out their retry backoff. */
export async function claimRefreshCandidate(db: Database, input: ClaimInput & { earlySeconds: number; scope: WorkerScope; skipIds?: string[] }): Promise<ConnectionRow | null> {
  const { rows: [claimed] } = await db.query<ConnectionRow>(`WITH candidate AS (
    SELECT id FROM upstream_accounts WHERE storefront_id=$1 AND application_id=$2 AND issuer=$3
      AND provider=$6 AND status='ACTIVE' AND NOT historical_only AND auth_status='ACTIVE'
      AND refresh_claim_id IS NULL AND poll_claim_id IS NULL AND refresh_expires_at>now()
      AND (access_expires_at IS NULL OR access_expires_at<=now()+$4*interval '1 second')
      AND (access_expires_at IS NULL OR access_expires_at<refresh_expires_at)
      AND ${workerScopeClause('upstream_accounts', 7, 8, 9)}
      AND NOT (id=ANY($10::uuid[]))
    ORDER BY access_expires_at NULLS FIRST,id FOR UPDATE SKIP LOCKED LIMIT 1)
    UPDATE upstream_accounts a SET auth_status='REFRESHING',refresh_claim_id=$5,refresh_claim_deadline=now()+interval '30 seconds',
      token_version = (1 + a.token_version) FROM candidate c WHERE a.id=c.id RETURNING a.*`,
  [input.storefrontId, input.applicationId, input.issuer, input.earlySeconds, input.claimId, input.provider, ...workerScopeValues(input.scope),
    input.skipIds ?? []]);
  return claimed ?? null;
}

/** Leases the next connection due for message polling. Paused connections are skipped here only. */
export async function claimPollCandidate(db: Database, input: ClaimInput & { scope: WorkerScope }): Promise<ConnectionRow | null> {
  const { rows: [claimed] } = await db.query<ConnectionRow>(`WITH candidate AS (
    SELECT id FROM upstream_accounts WHERE storefront_id=$1 AND application_id=$2 AND issuer=$3 AND NOT historical_only
      AND provider=$5 AND status='ACTIVE' AND auth_status='ACTIVE' AND access_expires_at>now()
      AND refresh_claim_id IS NULL AND poll_claim_id IS NULL AND cardinality(enabled_capabilities)>0
      AND (next_poll_at IS NULL OR next_poll_at<=now()) AND polling_paused_at IS NULL
      AND ${workerScopeClause('upstream_accounts', 6, 7, 8)}
    ORDER BY next_poll_at NULLS FIRST,id FOR UPDATE SKIP LOCKED LIMIT 1)
    UPDATE upstream_accounts a SET poll_claim_id=$4,poll_claim_deadline=now()+interval '60 seconds',poll_version=a.poll_version+1,next_poll_at=NULL
      FROM candidate c WHERE a.id=c.id RETURNING a.*`,
  [input.storefrontId, input.applicationId, input.issuer, input.claimId, input.provider, ...workerScopeValues(input.scope)]);
  return claimed ?? null;
}
