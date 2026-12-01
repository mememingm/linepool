import { Injectable } from '@nestjs/common';
import type { OwnlineNumberStatus, OwnlineUnavailableReason } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';

type AgentIdentity = { id: string; authKind: 'LOCAL' | 'PINCLODE'; agentId: string | null };
type NumberRow = { id: string; phone_number: string; status: OwnlineNumberStatus; lease_expires_at: Date | null;
  resource_status: string | null; source_missing: boolean; resource_expires_at: Date | null; listed: boolean; owner_public_no: string | null };

/**
 * Read-only inventory for a trusted agent connection. Purchase/quota stay behind the mock-only provider, so this
 * service must not depend on it: a real-PC agent still needs to see which numbers the snapshot imported.
 */
@Injectable()
export class OwnlineAgentInventory {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  async numbers(user: AgentIdentity): Promise<{ items: {
    id: string; number: string; area: string | null; status: OwnlineNumberStatus; leaseExpiresAt: string | null;
    unavailableReason: OwnlineUnavailableReason | null; pcExpiresAt: string | null; listed: boolean; ownerPublicNo: string | null;
  }[]; syncProblem: string | null; lastSyncedAt: string | null }> {
    if (user.authKind !== 'PINCLODE' || !user.agentId) {
      throw new ApiFailure(403, 'PC_AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    }
    return this.db.transaction(async client => {
      const { rows: [connection] } = await client.query<{ id: string; problem: string | null; last_synced_at: Date | null }>(`SELECT a.id,a.problem,a.last_synced_at FROM upstream_accounts a
        JOIN agents g ON g.id=a.agent_id AND g.user_id=$1 AND g.status='ACTIVE'
        JOIN users u ON u.id=g.user_id AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
        JOIN pc_agent_identities i ON i.user_id=u.id AND i.agent_id=g.id AND i.site_id=a.storefront_id
          AND i.application_id=a.application_id AND i.issuer=a.issuer AND i.subject=a.subject
        WHERE a.storefront_id='ownline' AND a.agent_id=$2 AND a.owner_kind='AGENT' AND a.provider=$3
          AND NOT a.historical_only ORDER BY a.created_at DESC,a.id LIMIT 1
        FOR SHARE OF a,g,u,i`, [user.id, user.agentId, this.environment.pcProvider]);
      if (!connection) throw new ApiFailure(409, 'PC_CONNECTION_REQUIRED', 'Connect a trusted OwnLine PinClode agent account first');
      const { rows } = await client.query<NumberRow>(`SELECT n.id,n.phone_number,n.resource_status,n.source_missing,n.resource_expires_at,
          CASE WHEN lease.status='ACTIVE' THEN 'LEASED'
            WHEN lease.status='HELD' THEN 'HELD'
            WHEN release.id IS NOT NULL THEN 'PENDING'
            WHEN lock.number_id IS NOT NULL THEN 'LOCKED'
            WHEN n.resource_status='ONLINE' AND NOT n.source_missing AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now()) THEN 'AVAILABLE'
            ELSE 'UNAVAILABLE' END AS status,
          CASE WHEN lease.status IN ('ACTIVE','HELD') THEN lease.expires_at ELSE NULL END AS lease_expires_at,
          CASE WHEN lease.status IN ('ACTIVE','HELD') THEN owner.public_no::text ELSE NULL END AS owner_public_no,
          EXISTS(SELECT 1 FROM ownline_number_listings listing JOIN shops sh ON sh.id=listing.shop_id AND sh.status='ACTIVE'
            WHERE listing.number_id=n.id AND listing.listed) AS listed
        FROM phone_numbers n
        LEFT JOIN ownline_leases lease ON lease.number_id=n.id AND lease.status IN ('ACTIVE','HELD')
        LEFT JOIN users owner ON owner.id=lease.user_id
        LEFT JOIN ownline_number_releases release ON release.number_id=n.id AND release.relisted_at IS NULL
        LEFT JOIN ownline_number_locks lock ON lock.number_id=n.id AND lock.expires_at>now()
        WHERE n.upstream_account_id=$1 ORDER BY n.created_at DESC,n.id DESC`, [connection.id]);
      return { items: rows.map(row => ({
        id: row.id,
        number: row.phone_number,
        area: /^\+1([2-9]\d{2})/.exec(row.phone_number)?.[1] ?? null,
        status: row.status,
        leaseExpiresAt: row.lease_expires_at?.toISOString() ?? null,
        unavailableReason: row.status === 'UNAVAILABLE' ? unavailableReason(row) : null,
        pcExpiresAt: row.resource_expires_at?.toISOString() ?? null,
        listed: row.listed,
        ownerPublicNo: row.owner_public_no === null ? null : `U${row.owner_public_no}`,
      })), syncProblem: connection.problem, lastSyncedAt: connection.last_synced_at?.toISOString() ?? null };
    });
  }

  /**
   * Agent-requested refresh of the number list (e.g. right after buying numbers on PC). Queues one account-scope sync
   * task; the Worker snapshots that connection on its next tick instead of waiting for PC_POLL_IDLE_SECONDS.
   */
  async syncNow(user: AgentIdentity): Promise<{ queued: boolean }> {
    if (user.authKind !== 'PINCLODE' || !user.agentId) {
      throw new ApiFailure(403, 'PC_AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    }
    return this.db.transaction(async client => {
      const { rows: [connection] } = await client.query<{ id: string; provider: string }>(`SELECT a.id,a.provider FROM upstream_accounts a
        JOIN agents g ON g.id=a.agent_id AND g.user_id=$1 AND g.status='ACTIVE'
        WHERE a.storefront_id='ownline' AND a.agent_id=$2 AND a.owner_kind='AGENT' AND a.provider=$3 AND a.status='ACTIVE'
          AND NOT a.historical_only ORDER BY a.created_at DESC,a.id LIMIT 1 FOR UPDATE OF a`,
      [user.id, user.agentId, this.environment.pcProvider]);
      if (!connection) throw new ApiFailure(409, 'PC_CONNECTION_REQUIRED', 'Connect a trusted OwnLine PinClode agent account first');
      // One queued sync per connection is enough; a repeat click just reports that it is already on its way.
      const { rowCount: pending } = await client.query(`SELECT 1 FROM provider_sync_tasks WHERE provider=$1 AND scope_kind='ACCOUNT'
        AND upstream_account_id=$2 AND external_project_id IS NULL AND status IN ('PENDING','RUNNING')`, [connection.provider, connection.id]);
      if (!pending) {
        await client.query(`INSERT INTO provider_sync_tasks(provider,scope_kind,upstream_account_id,external_project_id,mode,status)
          VALUES($1,'ACCOUNT',$2,NULL,'MANUAL','PENDING')`, [connection.provider, connection.id]);
      }
      await client.query('UPDATE upstream_accounts SET next_poll_at=now() WHERE id=$1', [connection.id]);
      return { queued: !pending };
    });
  }
}

/** Mirrors the AVAILABLE predicate above (an unknown PC expiry is sellable); order: missing, offline, expired. */
function unavailableReason(row: NumberRow): OwnlineUnavailableReason {
  if (row.source_missing) return 'MISSING';
  if (row.resource_status !== 'ONLINE') return 'OFFLINE';
  return 'EXPIRED';
}
