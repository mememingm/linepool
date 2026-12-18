import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  ownlineAgentNumbersQuerySchema,
  type DuplexCapabilityCode,
  type OwnlineAgentNumbersResponse,
  type OwnlineAgentNumbersSummary,
  type OwnlineAgentNumbersSummaryResponse,
  type OwnlineNumberStatus,
  type OwnlineUnavailableReason,
  type OwnlineUpstreamHealth,
} from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';

type AgentIdentity = { id: string; authKind: 'LOCAL' | 'PINCLODE'; agentId: string | null };
type ConnectionInfo = { id: string; problem: string | null; last_synced_at: Date | null };
type QuotaState = 'OK' | 'EXHAUSTED' | 'UNKNOWN';
type NumberRow = {
  id: string; phone_number: string; area: string | null; status: OwnlineNumberStatus;
  lease_expires_at: Date | null; resource_status: string | null; source_missing: boolean; manual_hold: boolean;
  resource_expires_at: Date | null; listed: boolean; owner_public_no: string | null;
  quota_state: QuotaState | null; quota_remaining: number | null; quota_total: number | null;
  lease_capability: DuplexCapabilityCode | null;
  outbound_total: number | null; outbound_24h: number | null; outbound_failed: number | null;
  open_issue_count: number; has_conflict: boolean; sip_revoke_pending: boolean;
  pc_mms_supported: boolean | null; pc_voice_supported: boolean | null;
  entitlement_tier: DuplexCapabilityCode | null; entitlement_expires_at: Date | null;
  lease_source: 'PURCHASE' | 'TEAM_ASSIGN' | 'USIMBOX_HOSTING' | null;
  assigned_user_id: string | null; assigned_email: string | null;
  assigned_display_name: string | null; assigned_label: string | null;
};
type SummaryRow = {
  total: number; available: number; locked: number; leased: number; held: number; pending: number; unavailable: number;
  listed_count: number; unlisted_available_count: number; expiring_soon: number; pc_expiring_soon: number;
  healthy_count: number; upstream_issue_count: number;
};

function agentNumbersCte(isDuplex: boolean) {
  const capabilityColumn = isDuplex
    ? `CASE WHEN lease.status IN ('ACTIVE','HELD') THEN lease.capability_tier ELSE NULL END AS lease_capability,`
    : `NULL::text AS lease_capability,`;
  const outboundColumns = isDuplex
    ? `COALESCE(ob.total, 0)::int AS outbound_total,
       COALESCE(ob.last_24h, 0)::int AS outbound_24h,
       COALESCE(ob.failed, 0)::int AS outbound_failed`
    : `NULL::int AS outbound_total,
       NULL::int AS outbound_24h,
       NULL::int AS outbound_failed`;
  const outboundJoin = isDuplex
    ? `LEFT JOIN LATERAL (
         SELECT count(*)::int AS total,
           count(*) FILTER (WHERE o.created_at > now() - interval '24 hours')::int AS last_24h,
           count(*) FILTER (WHERE o.status IN ('FAILED','UNDELIVERABLE','UNCERTAIN'))::int AS failed
         FROM duplex_outbound_messages o
         WHERE o.connection_id = $1 AND o.number_id = n.id
       ) ob ON true`
    : '';
  const sipColumn = isDuplex
    ? `EXISTS(SELECT 1 FROM ownline_leases sl WHERE sl.number_id=n.id AND (
        (sl.status='RELEASED' AND (sl.sip_revoked_at IS NULL OR sl.sip_revoked_at<LEAST(sl.expires_at,COALESCE(sl.released_at,sl.expires_at))))
        OR (sl.status='HELD' AND sl.expires_at<=now() AND (sl.sip_revoked_at IS NULL OR sl.sip_revoked_at<sl.expires_at))
      )) AS sip_revoke_pending,
      n.pc_mms_supported,
      n.pc_voice_supported,
      CASE WHEN ent.expires_at > now() THEN ent.capability_tier ELSE NULL END AS entitlement_tier,
      CASE WHEN ent.expires_at > now() THEN ent.expires_at ELSE NULL END AS entitlement_expires_at,
      CASE WHEN lease.status IN ('ACTIVE','HELD') THEN lease.lease_source ELSE NULL END AS lease_source,
      CASE WHEN lease.status IN ('ACTIVE','HELD') AND tm.user_id IS NOT NULL THEN owner.id ELSE NULL END AS assigned_user_id,
      CASE WHEN lease.status IN ('ACTIVE','HELD') AND tm.user_id IS NOT NULL THEN owner.email ELSE NULL END AS assigned_email,
      CASE WHEN lease.status IN ('ACTIVE','HELD') AND tm.user_id IS NOT NULL THEN owner.display_name ELSE NULL END AS assigned_display_name,
      CASE WHEN lease.status IN ('ACTIVE','HELD') AND tm.user_id IS NOT NULL THEN tm.label ELSE NULL END AS assigned_label`
    : `false AS sip_revoke_pending,
      NULL::boolean AS pc_mms_supported,
      NULL::boolean AS pc_voice_supported,
      NULL::text AS entitlement_tier,
      NULL::timestamptz AS entitlement_expires_at,
      NULL::text AS lease_source,
      NULL::uuid AS assigned_user_id,
      NULL::text AS assigned_email,
      NULL::text AS assigned_display_name,
      NULL::text AS assigned_label`;
  const teamJoins = isDuplex
    ? `LEFT JOIN duplex_number_entitlements ent ON ent.number_id=n.id AND ent.agent_id=a.agent_id
       LEFT JOIN duplex_team_members tm ON tm.user_id=lease.user_id AND tm.agent_id=a.agent_id`
    : '';
  return `WITH agent_numbers AS (
    SELECT n.id, n.phone_number,
      CASE WHEN n.phone_number ~ '^\\+1[2-9]\\d{2}' THEN substring(n.phone_number FROM 3 FOR 3) ELSE NULL END AS area,
      n.resource_status, n.source_missing, n.manual_hold, n.resource_expires_at, n.created_at,
      CASE WHEN lease.status='ACTIVE' THEN 'LEASED'
        WHEN lease.status='HELD' THEN 'HELD'
        WHEN release.id IS NOT NULL THEN 'PENDING'
        WHEN lock.number_id IS NOT NULL THEN 'LOCKED'
        WHEN n.resource_status='ONLINE' AND NOT n.source_missing AND NOT n.manual_hold AND n.sale_enabled AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now()) THEN 'AVAILABLE'
        ELSE 'UNAVAILABLE' END AS status,
      CASE WHEN lease.status IN ('ACTIVE','HELD') THEN lease.expires_at ELSE NULL END AS lease_expires_at,
      CASE WHEN lease.status IN ('ACTIVE','HELD') THEN owner.public_no::text ELSE NULL END AS owner_public_no,
      EXISTS(SELECT 1 FROM ownline_number_listings listing JOIN shops sh ON sh.id=listing.shop_id AND sh.status='ACTIVE'
        WHERE listing.number_id=n.id AND listing.listed) AS listed,
      qs.state AS quota_state, qs.remaining AS quota_remaining, qs.total AS quota_total,
      ${capabilityColumn}
      ${outboundColumns},
      COALESCE((SELECT count(*)::int FROM pc_connection_issues ci WHERE ci.number_id=n.id AND ci.resolved_at IS NULL), 0) AS open_issue_count,
      EXISTS(SELECT 1 FROM pc_connection_issues ci WHERE ci.number_id=n.id AND ci.kind='ACCOUNT_CONFLICT' AND ci.resolved_at IS NULL) AS has_conflict,
      ${sipColumn}
    FROM phone_numbers n
    JOIN upstream_accounts a ON a.id=n.upstream_account_id
    LEFT JOIN ownline_leases lease ON lease.number_id=n.id AND lease.status IN ('ACTIVE','HELD')
    LEFT JOIN users owner ON owner.id=lease.user_id
    LEFT JOIN ownline_number_releases release ON release.number_id=n.id AND release.relisted_at IS NULL
    LEFT JOIN ownline_number_locks lock ON lock.number_id=n.id AND lock.expires_at>now()
    LEFT JOIN ownline_quota_snapshots qs ON qs.number_id=n.id
    ${teamJoins}
    ${outboundJoin}
    WHERE n.upstream_account_id=$1
  )`;
}

const summaryCte = `WITH agent_numbers AS (
  SELECT n.id, n.phone_number,
    CASE WHEN n.phone_number ~ '^\\+1[2-9]\\d{2}' THEN substring(n.phone_number FROM 3 FOR 3) ELSE NULL END AS area,
    n.resource_status, n.source_missing, n.resource_expires_at,
    CASE WHEN lease.status='ACTIVE' THEN 'LEASED'
      WHEN lease.status='HELD' THEN 'HELD'
      WHEN release.id IS NOT NULL THEN 'PENDING'
      WHEN lock.number_id IS NOT NULL THEN 'LOCKED'
      WHEN n.resource_status='ONLINE' AND NOT n.source_missing AND NOT n.manual_hold AND n.sale_enabled AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now()) THEN 'AVAILABLE'
      ELSE 'UNAVAILABLE' END AS status,
    CASE WHEN lease.status IN ('ACTIVE','HELD') THEN lease.expires_at ELSE NULL END AS lease_expires_at,
    EXISTS(SELECT 1 FROM ownline_number_listings listing JOIN shops sh ON sh.id=listing.shop_id AND sh.status='ACTIVE'
      WHERE listing.number_id=n.id AND listing.listed) AS listed,
    EXISTS(SELECT 1 FROM pc_connection_issues ci WHERE ci.number_id=n.id AND ci.kind='ACCOUNT_CONFLICT' AND ci.resolved_at IS NULL) AS has_conflict
  FROM phone_numbers n
  LEFT JOIN ownline_leases lease ON lease.number_id=n.id AND lease.status IN ('ACTIVE','HELD')
  LEFT JOIN ownline_number_releases release ON release.number_id=n.id AND release.relisted_at IS NULL
  LEFT JOIN ownline_number_locks lock ON lock.number_id=n.id AND lock.expires_at>now()
  WHERE n.upstream_account_id=$1
)`;

const soonPredicate = `status='LEASED' AND lease_expires_at IS NOT NULL AND lease_expires_at>now() AND lease_expires_at<=now()+interval '3 days'`;
const pcExpiringPredicate = `resource_expires_at IS NOT NULL AND resource_expires_at<=now()+interval '3 days' AND (status='LEASED' OR (status='AVAILABLE' AND listed))`;

function upstreamHealthOf(row: NumberRow): OwnlineUpstreamHealth {
  if (row.has_conflict) return 'CONFLICT';
  if (row.source_missing) return 'MISSING';
  if (row.resource_status !== 'ONLINE') return 'OFFLINE';
  if (row.resource_expires_at !== null && row.resource_expires_at.getTime() <= Date.now()) return 'EXPIRED';
  return 'HEALTHY';
}

function mapNumber(row: NumberRow, isDuplex: boolean) {
  return {
    id: row.id,
    number: row.phone_number,
    area: row.area,
    status: row.status,
    leaseExpiresAt: row.lease_expires_at?.toISOString() ?? null,
    unavailableReason: row.status === 'UNAVAILABLE' ? unavailableReason(row) : null,
    pcExpiresAt: row.resource_expires_at?.toISOString() ?? null,
    listed: row.listed,
    ownerPublicNo: row.owner_public_no === null ? null : `U${row.owner_public_no}`,
    smsQuota: row.quota_state ? { remaining: row.quota_remaining, total: row.quota_total, state: row.quota_state } : null,
    sourceMissing: row.source_missing,
    resourceStatus: row.resource_status ?? 'OFFLINE',
    manualHold: row.manual_hold,
    upstreamHealth: upstreamHealthOf(row),
    openIssueCount: row.open_issue_count,
    ...(isDuplex ? {
      leaseCapability: row.lease_capability,
      sipRevokePending: row.sip_revoke_pending,
      pcMmsSupported: row.pc_mms_supported,
      pcVoiceSupported: row.pc_voice_supported,
      entitlementTier: row.entitlement_tier,
      entitlementExpiresAt: row.entitlement_expires_at?.toISOString() ?? null,
      leaseSource: row.lease_source,
      assignedMember: row.assigned_user_id
        ? {
          userId: row.assigned_user_id,
          email: row.assigned_email ?? '',
          displayName: row.assigned_display_name ?? '',
          label: row.assigned_label ?? null,
        }
        : null,
      outbound: {
        total: row.outbound_total ?? 0,
        last24h: row.outbound_24h ?? 0,
        failed: row.outbound_failed ?? 0,
      },
    } : {}),
  };
}

/**
 * Read-only inventory for a trusted agent connection. Purchase/quota stay behind the mock-only provider, so this
 * service must not depend on it: a real-PC agent still needs to see which numbers the snapshot imported.
 */
@Injectable()
export class OwnlineAgentInventory {
  constructor(private readonly db: Database, private readonly environment: Environment) {}


  private async lockConnection(client: Pick<PoolClient, 'query'>, user: AgentIdentity): Promise<ConnectionInfo> {
    if (user.authKind !== 'PINCLODE' || !user.agentId) {
      throw new ApiFailure(403, 'PC_AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    }
    const { rows: [connection] } = await client.query<ConnectionInfo>(`SELECT a.id,a.problem,a.last_synced_at FROM upstream_accounts a
      JOIN agents g ON g.id=a.agent_id AND g.user_id=$1 AND g.status='ACTIVE'
      JOIN users u ON u.id=g.user_id AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
      JOIN pc_agent_identities i ON i.user_id=u.id AND i.agent_id=g.id AND i.site_id=a.storefront_id
        AND i.application_id=a.application_id AND i.issuer=a.issuer AND i.subject=a.subject
      WHERE a.storefront_id=$4 AND a.agent_id=$2 AND a.owner_kind='AGENT' AND a.provider=$3
        AND NOT a.historical_only${this.environment.siteId === 'duplex' ? " AND a.connection_purpose IS DISTINCT FROM 'USIMBOX_HOSTING' AND NOT EXISTS (SELECT 1 FROM duplex_usimbox_hosting_claims hc WHERE hc.connection_id=a.id)" : ''}
        ORDER BY a.created_at DESC,a.id LIMIT 1
      FOR SHARE OF a,g,u,i`, [user.id, user.agentId, this.environment.pcProvider, this.environment.siteId]);
    if (!connection) throw new ApiFailure(409, 'PC_CONNECTION_REQUIRED', 'Connect a trusted PinClode agent account first');
    return connection;
  }

  private async loadSummary(client: Pick<PoolClient, 'query'>, connectionId: string): Promise<OwnlineAgentNumbersSummary> {
    const { rows: [agg] } = await client.query<SummaryRow>(`${summaryCte}
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE status='AVAILABLE')::int AS available,
        count(*) FILTER (WHERE status='LOCKED')::int AS locked,
        count(*) FILTER (WHERE status='LEASED')::int AS leased,
        count(*) FILTER (WHERE status='HELD')::int AS held,
        count(*) FILTER (WHERE status='PENDING')::int AS pending,
        count(*) FILTER (WHERE status='UNAVAILABLE')::int AS unavailable,
        count(*) FILTER (WHERE listed)::int AS listed_count,
        count(*) FILTER (WHERE status='AVAILABLE' AND NOT listed)::int AS unlisted_available_count,
        count(*) FILTER (WHERE ${soonPredicate})::int AS expiring_soon,
        count(*) FILTER (WHERE ${pcExpiringPredicate})::int AS pc_expiring_soon,
        count(*) FILTER (WHERE NOT source_missing AND resource_status='ONLINE' AND NOT has_conflict AND (resource_expires_at IS NULL OR resource_expires_at>now()))::int AS healthy_count,
        count(*) FILTER (WHERE source_missing OR resource_status<>'ONLINE' OR has_conflict OR (resource_expires_at IS NOT NULL AND resource_expires_at<=now()))::int AS upstream_issue_count
      FROM agent_numbers`, [connectionId]);
    const { rows: areaRows } = await client.query<{ area: string; total: number; available: number }>(`${summaryCte}
      SELECT COALESCE(area, '—') AS area,
        count(*)::int AS total,
        count(*) FILTER (WHERE status='AVAILABLE')::int AS available
      FROM agent_numbers
      GROUP BY 1
      ORDER BY count(*) DESC, 1 ASC
      LIMIT 12`, [connectionId]);
    return {
      total: agg?.total ?? 0,
      counts: {
        AVAILABLE: agg?.available ?? 0,
        LOCKED: agg?.locked ?? 0,
        LEASED: agg?.leased ?? 0,
        HELD: agg?.held ?? 0,
        PENDING: agg?.pending ?? 0,
        UNAVAILABLE: agg?.unavailable ?? 0,
      },
      listedCount: agg?.listed_count ?? 0,
      unlistedAvailableCount: agg?.unlisted_available_count ?? 0,
      expiringSoon: agg?.expiring_soon ?? 0,
      pcExpiringSoon: agg?.pc_expiring_soon ?? 0,
      healthyCount: agg?.healthy_count ?? 0,
      upstreamIssueCount: agg?.upstream_issue_count ?? 0,
      areas: areaRows,
    };
  }

  async summary(user: AgentIdentity): Promise<OwnlineAgentNumbersSummaryResponse> {
    if (user.authKind !== 'PINCLODE' || !user.agentId) {
      throw new ApiFailure(403, 'PC_AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    }
    return this.db.transaction(async client => {
      const connection = await this.lockConnection(client, user);
      const summary = await this.loadSummary(client, connection.id);
      return {
        summary,
        syncProblem: connection.problem,
        lastSyncedAt: connection.last_synced_at?.toISOString() ?? null,
      };
    });
  }

  async numbers(user: AgentIdentity, rawQuery: unknown = {}): Promise<OwnlineAgentNumbersResponse> {
    if (user.authKind !== 'PINCLODE' || !user.agentId) {
      throw new ApiFailure(403, 'PC_AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    }
    const query = ownlineAgentNumbersQuerySchema.parse(rawQuery ?? {});
    const isDuplex = this.environment.siteId === 'duplex';
    const cte = agentNumbersCte(isDuplex);
    const rawSearch = query.search?.trim() || null;
    const searchDigits = rawSearch ? (rawSearch.replace(/\D/g, '') || null) : null;
    const orderBy = query.sort === 'expiry'
      ? 'lease_expires_at ASC NULLS LAST, phone_number ASC, id ASC'
      : query.sort === 'pc_expiry'
        ? 'resource_expires_at ASC NULLS LAST, phone_number ASC, id ASC'
        : 'phone_number ASC, id ASC';

    return this.db.transaction(async client => {
      const connection = await this.lockConnection(client, user);
      const values: unknown[] = [connection.id];
      const clauses: string[] = [];
      const add = (clause: string, value: unknown) => {
        values.push(value);
        clauses.push(clause.replaceAll('?', `$${values.length}`));
      };
      if (query.status === 'SOON') clauses.push(`(${soonPredicate})`);
      else if (query.status) add('status=?', query.status);
      if (query.upstreamHealth === 'ISSUE') {
        clauses.push(`(source_missing OR resource_status<>'ONLINE' OR has_conflict OR (resource_expires_at IS NOT NULL AND resource_expires_at<=now()))`);
      } else if (query.upstreamHealth === 'HEALTHY') {
        clauses.push(`(NOT source_missing AND resource_status='ONLINE' AND NOT has_conflict AND (resource_expires_at IS NULL OR resource_expires_at>now()))`);
      }
      if (query.area) add('area=?', query.area);
      if (query.listed === 'true') clauses.push('listed');
      else if (query.listed === 'false') clauses.push('NOT listed');
      if (query.soldOnly === 'true') clauses.push(`status IN ('LEASED','HELD')`);
      if (isDuplex && query.assignment === 'ASSIGNED') clauses.push('assigned_user_id IS NOT NULL');
      else if (isDuplex && query.assignment === 'UNASSIGNED') clauses.push('assigned_user_id IS NULL');
      if (isDuplex && query.memberUserId) add('assigned_user_id=?', query.memberUserId);
      if (rawSearch !== null) {
        const searchParts: string[] = [];
        if (searchDigits !== null) {
          values.push(searchDigits);
          const p = `$${values.length}`;
          searchParts.push(`strpos(regexp_replace(phone_number,'[^0-9]','','g'),${p})>0`);
          searchParts.push(`(owner_public_no IS NOT NULL AND strpos(owner_public_no,${p})>0)`);
        }
        if (isDuplex) {
          values.push(rawSearch);
          const p = `$${values.length}`;
          searchParts.push(`(assigned_display_name IS NOT NULL AND strpos(lower(assigned_display_name),lower(${p}))>0)`);
          searchParts.push(`(assigned_email IS NOT NULL AND strpos(lower(assigned_email),lower(${p}))>0)`);
        }
        clauses.push(searchParts.length ? `(${searchParts.join(' OR ')})` : 'false');
      }
      const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const limitParam = `$${values.length + 1}`;
      const offsetParam = `$${values.length + 2}`;
      const selectCols = `id,phone_number,area,resource_status,source_missing,manual_hold,resource_expires_at,status,lease_expires_at,owner_public_no,listed,quota_state,quota_remaining,quota_total,lease_capability,outbound_total,outbound_24h,outbound_failed,open_issue_count,has_conflict,sip_revoke_pending,pc_mms_supported,pc_voice_supported,entitlement_tier,entitlement_expires_at,lease_source,assigned_user_id,assigned_email,assigned_display_name,assigned_label`;

      const summary = await this.loadSummary(client, connection.id);
      const countRes = await client.query<{ total: number }>(`${cte} SELECT count(*)::int AS total FROM agent_numbers ${whereSql}`, values);
      const pageRes = await client.query<NumberRow>(`${cte}
        SELECT ${selectCols}
        FROM agent_numbers ${whereSql}
        ORDER BY ${orderBy}
        LIMIT ${limitParam} OFFSET ${offsetParam}`,
      [...values, query.pageSize, (query.page - 1) * query.pageSize]);
      const selectedRes = query.numberId
        ? await client.query<NumberRow>(`${cte}
            SELECT ${selectCols}
            FROM agent_numbers WHERE id=$2 LIMIT 1`, [connection.id, query.numberId])
        : { rows: [] as NumberRow[] };
      const totalItems = countRes.rows[0]?.total ?? 0;
      const selected = selectedRes.rows[0];
      return {
        items: pageRes.rows.map(row => mapNumber(row, isDuplex)),
        pagination: {
          page: query.page,
          pageSize: query.pageSize,
          totalItems,
          totalPages: Math.ceil(totalItems / query.pageSize),
        },
        summary,
        ...(query.numberId ? { selectedNumber: selected ? mapNumber(selected, isDuplex) : null } : {}),
        syncProblem: connection.problem,
        lastSyncedAt: connection.last_synced_at?.toISOString() ?? null,
      };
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
        WHERE a.storefront_id=current_setting('app.site_id') AND a.agent_id=$2 AND a.owner_kind='AGENT' AND a.provider=$3 AND a.status='ACTIVE'
          AND NOT a.historical_only${this.environment.siteId === 'duplex'
            ? " AND a.connection_purpose IS DISTINCT FROM 'USIMBOX_HOSTING' AND NOT EXISTS (SELECT 1 FROM duplex_usimbox_hosting_claims hc WHERE hc.connection_id=a.id)"
            : ''}
          ORDER BY a.created_at DESC,a.id LIMIT 1 FOR UPDATE OF a`,
      [user.id, user.agentId, this.environment.pcProvider]);
      if (!connection) throw new ApiFailure(409, 'PC_CONNECTION_REQUIRED', 'Connect a trusted PinClode agent account first');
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
