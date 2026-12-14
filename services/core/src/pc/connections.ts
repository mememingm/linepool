import { Injectable } from '@nestjs/common';
import type { PcCapability, PcMessage, PcNumber, PcPlanInput, User } from '@westripa/contracts';
import { matchOwnlineCode } from '@westripa/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { connectionView, planView, digest, type ConnectionRow, type PlanRow } from './model.js';
import { siteCapabilities as siteCapabilityList } from './site.js';
import { isLeaseFamily } from '../lease-family.js';

@Injectable()
export class PcConnections {
  constructor(private readonly db: Database, private readonly environment: Environment) {}
  private requireModule() {
    if (!this.environment.isModuleEnabled(this.environment.product)) throw new ApiFailure(409, 'PC_MODULE_DISABLED', 'The site product module is disabled');
  }
  private async own(user: User, optional = false) {
    if (user.authKind !== 'PINCLODE' || !user.agentId) throw new ApiFailure(403, 'SELF_SERVICE_REQUIRED', 'Local accounts use the self-service area; PinClode agent login is required here');
    const { rows: [connection] } = await this.db.query<ConnectionRow>(`SELECT a.* FROM upstream_accounts a
      JOIN pc_agent_identities i ON i.agent_id=a.agent_id JOIN agents g ON g.id=i.agent_id JOIN users u ON u.id=i.user_id
      WHERE i.user_id=$1 AND i.agent_id=$2 AND i.site_id=$3 AND i.application_id=$4 AND i.issuer=$5
      AND a.storefront_id=i.site_id AND a.application_id=i.application_id AND a.issuer=i.issuer AND a.subject=i.subject
      AND a.owner_kind='AGENT' AND NOT a.historical_only AND a.provider=$6
      AND g.status='ACTIVE' AND u.account_status='ACTIVE'`, [user.id, user.agentId, this.environment.siteId,
      this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, this.environment.pcProvider]);
    if (!connection && !optional) throw new ApiFailure(404, 'PC_CONNECTION_NOT_FOUND', 'The original PinClode connection is unavailable');
    return connection;
  }
  private support(connection: ConnectionRow, capability: PcCapability, enable: boolean) {
    const siteCapabilities: string[] = siteCapabilityList(this.environment.siteId);
    if (!siteCapabilities.includes(capability) || !connection.capabilities.includes(capability)
      || (enable && !this.environment.isModuleEnabled(this.environment.product))) {
      throw new ApiFailure(409, 'PC_CAPABILITY_UNAVAILABLE', 'This capability is unavailable for the site or provider account');
    }
  }
  async session(user: User, options?: { includeNumbers?: 'true' | 'false' }) {
    const connection = await this.own(user, true);
    if (!connection) {
      return { connection: null, numbers: [], plans: [], numberSummary: { total: 0, withoutExpiry: 0, missing: 0 } };
    }
    const includeNumbers = options?.includeNumbers !== 'false';
    // shops exists from migration 049 and is LinePool-only; ONCE never queries it.
    const officialShop = this.environment.siteId === 'linepool' && Boolean((await this.db.query(
      `SELECT 1 FROM shops WHERE connection_id=$1 AND site_id='linepool' AND kind='OFFICIAL' AND status='ACTIVE'`, [connection.id])).rowCount);
    const [summary, numbers, plans] = await Promise.all([
      this.db.query<{ total: number; without_expiry: number; missing: number }>(
        `SELECT count(*)::int AS total,
           count(*) FILTER (WHERE resource_expires_at IS NULL)::int AS without_expiry,
           count(*) FILTER (WHERE source_missing)::int AS missing
         FROM phone_numbers WHERE upstream_account_id=$1`, [connection.id]),
      includeNumbers
        ? this.db.query<{ id: string; phone_number: string; region_id: string; resource_expires_at: Date | null;
            source_missing: boolean; pc_capabilities: PcCapability[]; platforms: Array<{ id: string; name: string }> }>(
            `SELECT n.id,n.phone_number,n.region_id,n.resource_expires_at,n.source_missing,n.pc_capabilities,
              COALESCE((SELECT json_agg(json_build_object('id',p.id,'name',p.name) ORDER BY p.name)
                FROM number_platforms np JOIN platforms p ON p.id=np.platform_id WHERE np.number_id=n.id),'[]'::json) platforms
              FROM phone_numbers n WHERE n.upstream_account_id=$1 ORDER BY n.phone_number,n.id`, [connection.id])
        : Promise.resolve({ rows: [] }),
      this.db.query<PlanRow>('SELECT * FROM pc_plans WHERE connection_id=$1 AND archived_at IS NULL ORDER BY created_at,id', [connection.id]),
    ]);
    const stats = summary.rows[0];
    return {
      connection: connectionView(connection, this.environment.isModuleEnabled(this.environment.product)),
      numbers: numbers.rows.map((row): PcNumber => ({ id: row.id,
        phoneNumber: row.phone_number, regionId: row.region_id, resourceExpiresAt: row.resource_expires_at?.toISOString() ?? null,
        sourceMissing: row.source_missing, platforms: row.platforms, capabilities: this.environment.isModuleEnabled(this.environment.product) ? row.pc_capabilities : [] })),
      plans: plans.rows.map(planView),
      officialShop,
      numberSummary: {
        total: stats?.total ?? 0,
        withoutExpiry: stats?.without_expiry ?? 0,
        missing: stats?.missing ?? 0,
      },
    };
  }
  async capabilities(user: User, enabled: PcCapability[]) {
    this.requireModule();
    const connection = (await this.own(user))!;
    for (const capability of enabled) this.support(connection, capability, true);
    const { rows: [saved] } = await this.db.query<ConnectionRow>(`UPDATE upstream_accounts SET enabled_capabilities=$2,next_poll_at=now(),
      poll_claim_id=NULL,poll_claim_deadline=NULL,poll_version=poll_version+1
      WHERE id=$1 AND owner_kind='AGENT' AND agent_id=$3 AND NOT historical_only RETURNING *`, [connection.id, enabled, user.agentId]);
    if (!saved) throw new ApiFailure(404, 'PC_CONNECTION_NOT_FOUND', 'Connection is unavailable');
    return connectionView(saved, this.environment.isModuleEnabled(this.environment.product));
  }
  async messages(user: User, input: {
    numberId?: string; soldOnly?: 'true' | 'false'; search?: string; codesOnly?: 'true' | 'false'; page: number; pageSize: number;
  }) {
    const connection = (await this.own(user))!;
    if (input.numberId) {
      const number = await this.db.query('SELECT id FROM phone_numbers WHERE id=$1 AND upstream_account_id=$2', [input.numberId, connection.id]);
      if (!number.rowCount) throw new ApiFailure(404, 'PC_NUMBER_NOT_FOUND', 'Number is unavailable');
    }
    const leaseFamily = isLeaseFamily(this.environment.siteId);
    const search = input.search?.trim() || null;
    const searchDigits = search ? (search.replace(/\D/g, '') || null) : null;
    const soldFilter = leaseFamily && input.soldOnly === 'true'
      ? ` AND EXISTS (SELECT 1 FROM ownline_leases l JOIN shops s ON s.id=l.shop_id AND s.connection_id=r.connection_id WHERE l.number_id=r.number_id AND l.status IN ('ACTIVE','HELD'))`
      : '';
    const codesFilter = input.codesOnly === 'true'
      ? (leaseFamily
        ? ` AND CASE WHEN EXISTS (SELECT 1 FROM ownline_messages om WHERE om.provider=r.provider AND om.external_message_id=r.external_message_id)
            THEN EXISTS (SELECT 1 FROM ownline_messages om WHERE om.provider=r.provider AND om.external_message_id=r.external_message_id AND om.code IS NOT NULL)
            ELSE NULLIF(r.normalized_payload->>'code','') IS NOT NULL END`
        : ` AND NULLIF(r.normalized_payload->>'code','') IS NOT NULL`)
      : '';
    const whereSql = `r.provider=$4 AND r.connection_id=$1 AND r.owner_agent_id=$2 AND r.processing_status='CONNECTION_IMPORTED'
      AND ($3::uuid IS NULL OR r.number_id=$3)
      AND ($5::text IS NULL
        OR strpos(lower(COALESCE(r.normalized_payload->>'content','')),lower($5))>0
        OR strpos(lower(COALESCE(r.normalized_payload->>'sender','')),lower($5))>0
        OR strpos(lower(COALESCE(r.normalized_payload->>'phoneNumber','')),lower($5))>0
        OR ($6::text IS NOT NULL AND length($6)>=2
          AND strpos(regexp_replace(COALESCE(r.normalized_payload->>'phoneNumber',''),'[^0-9]','','g'),$6)>0))${soldFilter}${codesFilter}`;
    const ownerColumn = leaseFamily
      ? `, (SELECT owner.public_no::text FROM ownline_leases l JOIN shops s ON s.id=l.shop_id AND s.connection_id=p.connection_id JOIN users owner ON owner.id=l.user_id
          WHERE l.number_id=p.number_id AND l.status IN ('ACTIVE','HELD') LIMIT 1) AS owner_public_no`
      : '';
    const isDuplex = this.environment.siteId === 'duplex';
    const mmsColumns = isDuplex
      ? `, om.message_kind, om.mms_subject, om.media_type, om.attachments`
      : '';
    const mmsJoin = isDuplex
      ? ` LEFT JOIN ownline_messages om ON om.provider=p.provider AND om.external_message_id=p.external_message_id`
      : '';
    const filterValues = [connection.id, user.agentId, input.numberId ?? null, connection.provider, search, searchDigits];
    const [{ rows: [count] }, { rows }] = await Promise.all([
      this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM provider_message_receipts r WHERE ${whereSql}`, filterValues),
      this.db.query<{ external_message_id: string; number_id: string; normalized_payload: {
        phoneNumber: string; sender: string; content: string; code: string | null; occurredAt: string }; connection_read_at: Date | null;
        delivery_outcome: PcMessage['deliveryOutcome']; attempt_status: PcMessage['deliveryOutcome']; owner_public_no?: string | null;
        message_kind?: 'SMS' | 'MMS' | null; mms_subject?: string | null; media_type?: string | null;
        attachments?: Array<{ mediaId: string; fileName: string; contentType: string; bytes: number }> | null }>(
        `WITH paged AS (
           SELECT r.provider,r.external_message_id,r.number_id,r.connection_id,r.normalized_payload,r.connection_read_at
           FROM provider_message_receipts r
           WHERE ${whereSql}
           ORDER BY (r.normalized_payload->>'occurredAt') DESC,r.external_message_id DESC
           LIMIT $7 OFFSET $8
         )
         SELECT p.external_message_id,p.number_id,p.normalized_payload,p.connection_read_at,
           (SELECT d.outcome FROM shop_message_deliveries d WHERE d.provider=p.provider
              AND d.external_message_id=p.external_message_id AND d.connection_id=p.connection_id LIMIT 1) delivery_outcome,
           (SELECT at.status FROM shop_delivery_attempts at WHERE at.provider=p.provider
              AND at.external_message_id=p.external_message_id AND at.connection_id=p.connection_id LIMIT 1) attempt_status${ownerColumn}${mmsColumns}
         FROM paged p${mmsJoin}
         ORDER BY (p.normalized_payload->>'occurredAt') DESC,p.external_message_id DESC`,
        [...filterValues, input.pageSize, (input.page - 1) * input.pageSize]),
    ]);
    const totalItems = count?.total ?? 0;
    return { data: rows.map((row): PcMessage => {
      const mmsKind = row.message_kind === 'MMS' ? 'MMS' : undefined;
      const attachments = Array.isArray(row.attachments)
        ? row.attachments
          .filter(a => a && typeof a === 'object' && typeof a.mediaId === 'string')
          .map(a => ({
            mediaId: a.mediaId,
            fileName: typeof a.fileName === 'string' ? a.fileName : 'attachment',
            contentType: typeof a.contentType === 'string' ? a.contentType : 'application/octet-stream',
            bytes: typeof a.bytes === 'number' && Number.isFinite(a.bytes) ? Math.max(0, Math.round(a.bytes)) : 0,
          }))
        : undefined;
      return {
        id: row.external_message_id, numberId: row.number_id,
        phoneNumber: row.normalized_payload.phoneNumber, sender: row.normalized_payload.sender, body: row.normalized_payload.content,
        verificationCode: leaseFamily ? matchOwnlineCode(row.normalized_payload.content)?.code ?? null : row.normalized_payload.code,
        receivedAt: row.normalized_payload.occurredAt, isRead: row.connection_read_at !== null,
        deliveryOutcome: row.delivery_outcome ?? row.attempt_status ?? null,
        ...(leaseFamily ? { ownerPublicNo: row.owner_public_no === null || row.owner_public_no === undefined ? null : `U${row.owner_public_no}` } : {}),
        ...(isDuplex ? {
          messageKind: mmsKind ?? 'SMS',
          ...(mmsKind === 'MMS' ? { mmsSubject: row.mms_subject ?? null, mediaType: row.media_type ?? null, attachments: attachments ?? [] } : {}),
        } : {}),
      };
    }),
      pagination: { page: input.page, pageSize: input.pageSize, totalItems, totalPages: Math.ceil(totalItems / input.pageSize) } };
  }
  /** Imported messages per calendar day in `timeZone` for the last `days` days (oldest first, zero days included). */
  async dailyCounts(user: User, days: number, timeZone: string) {
    const connection = (await this.own(user))!;
    const { rows } = await this.db.query<{ day: string; count: number }>(`WITH span AS (
        SELECT generate_series((now() AT TIME ZONE $4)::date-($3::int-1),(now() AT TIME ZONE $4)::date,interval '1 day')::date AS day)
      SELECT to_char(span.day,'YYYY-MM-DD') AS day,count(r.external_message_id)::int AS count FROM span
      LEFT JOIN provider_message_receipts r ON r.provider=$5 AND r.connection_id=$1 AND r.owner_agent_id=$2
        AND r.processing_status='CONNECTION_IMPORTED'
        AND ((r.normalized_payload->>'occurredAt')::timestamptz AT TIME ZONE $4)::date=span.day
      GROUP BY span.day ORDER BY span.day`, [connection.id, user.agentId, days, timeZone, connection.provider]);
    return rows;
  }
  async read(user: User, ids: string[]) {
    const connection = (await this.own(user))!;
    const result = await this.db.query(`UPDATE provider_message_receipts SET connection_read_at=now()
      WHERE provider=$4 AND connection_id=$1 AND owner_agent_id=$2 AND processing_status='CONNECTION_IMPORTED'
        AND external_message_id=ANY($3::text[]) AND connection_read_at IS NULL`, [connection.id, user.agentId, ids, connection.provider]);
    return { changed: result.rowCount ?? 0 };
  }
  async wait(user: User, sessionToken: string, input: { numberId: string | null; waiting: boolean; expectedWaitingUntil?: string | null }) {
    this.requireModule();
    const connection = (await this.own(user))!;
    if (!input.waiting) {
      // A newer wait may have replaced the one this stop was scheduled for; the deadline is its version.
      await this.db.query(`DELETE FROM pc_wait_demands WHERE connection_id=$1 AND session_hash=$2
        AND ($3::timestamptz IS NULL OR date_trunc('milliseconds',waiting_until)=date_trunc('milliseconds',$3::timestamptz))`,
      [connection.id, digest(sessionToken), input.expectedWaitingUntil ?? null]);
      return { waitingUntil: null };
    }
    if (!this.environment.isModuleEnabled(this.environment.product) || !connection.enabled_capabilities.includes(this.environment.product)) {
      throw new ApiFailure(409, 'PC_CAPABILITY_UNAVAILABLE', 'Receiving is disabled for this connection');
    }
    if (connection.auth_status !== 'ACTIVE' || !connection.access_expires_at || connection.access_expires_at.getTime() <= Date.now()) {
      throw new ApiFailure(409, 'PC_REAUTH_REQUIRED', 'The connection must be authorized before waiting for messages');
    }
    return this.db.transaction(async client => {
      if (input.numberId) {
        const number = await client.query(`SELECT id FROM phone_numbers WHERE id=$1 AND upstream_account_id=$2
          AND NOT source_missing AND resource_status IN ('LOCAL','ONLINE')
          AND (resource_expires_at>now() OR ($3='pingcode' AND resource_expires_at IS NULL))`, [input.numberId, connection.id, connection.provider]);
        if (!number.rowCount) throw new ApiFailure(404, 'PC_NUMBER_UNAVAILABLE', 'Number is missing, unavailable, or its finite provider resource has expired');
      }
      const { rows: [saved] } = await client.query<{ waiting_until: Date }>(`INSERT INTO pc_wait_demands(connection_id,session_hash,number_id,waiting_until)
        VALUES($1,$2,$3,date_trunc('milliseconds',now()+$4*interval '1 second')) ON CONFLICT(connection_id,session_hash) DO UPDATE
          SET number_id=EXCLUDED.number_id,waiting_until=EXCLUDED.waiting_until RETURNING waiting_until`,
      [connection.id, digest(sessionToken), input.numberId, this.environment.values.PC_WAIT_SECONDS]);
      await client.query('UPDATE upstream_accounts SET next_poll_at=LEAST(COALESCE(next_poll_at,now()),now()) WHERE id=$1', [connection.id]);
      return { waitingUntil: saved!.waiting_until.toISOString() };
    });
  }
  async savePlan(user: User, input: PcPlanInput, id?: string) {
    this.requireModule();
    const connection = (await this.own(user))!;
    this.support(connection, input.capability, input.enabled);
    if (input.enabled && !connection.enabled_capabilities.includes(input.capability)) throw new ApiFailure(409, 'PC_CAPABILITY_DISABLED', 'Enable the connection capability before enabling its plan');
    const values = [connection.id, input.name, input.durationDays, input.amountMinor, input.currency, input.capability, input.enabled];
    const { rows: [row] } = id ? await this.db.query<PlanRow>(`UPDATE pc_plans SET name=$2,duration_days=$3,amount_minor=$4,currency=$5,
      capability=$6,enabled=$7,updated_at=now() WHERE connection_id=$1 AND id=$8 AND archived_at IS NULL RETURNING *`, [...values, id])
      : await this.db.query<PlanRow>(`INSERT INTO pc_plans(connection_id,name,duration_days,amount_minor,currency,capability,enabled)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`, values);
    if (!row) throw new ApiFailure(404, 'PC_PLAN_NOT_FOUND', 'Plan is unavailable');
    return planView(row);
  }
  async archivePlan(user: User, id: string) {
    this.requireModule();
    const connection = (await this.own(user))!;
    const result = await this.db.query(`UPDATE pc_plans SET enabled=false,archived_at=now(),updated_at=now()
      WHERE id=$1 AND connection_id=$2 AND archived_at IS NULL`, [id, connection.id]);
    return { changed: Boolean(result.rowCount) };
  }
  async adminConnections() {
    const leaseFamily = isLeaseFamily(this.environment.siteId);
    const shopJoin = leaseFamily
      ? `LEFT JOIN LATERAL (
           SELECT sh.id, sh.kind,
             CASE WHEN sh.kind='OFFICIAL' THEN COALESCE(NULLIF(p.name,''), '官方店铺')
               ELSE COALESCE(NULLIF(p.name,''), g2.name) END AS shop_name
           FROM shops sh
           LEFT JOIN ownline_shop_profiles p ON p.shop_id=sh.id
           LEFT JOIN agents g2 ON g2.id=sh.agent_id
           WHERE sh.connection_id=ua.id AND sh.site_id=ua.storefront_id
           ORDER BY (sh.status='ACTIVE') DESC, sh.created_at DESC, sh.id
           LIMIT 1
         ) shop ON true`
      : '';
    const shopCols = leaseFamily
      ? 'shop.id AS shop_id, shop.shop_name, shop.kind AS shop_kind'
      : 'NULL::uuid AS shop_id, NULL::text AS shop_name, NULL::text AS shop_kind';
    const { rows } = await this.db.query<ConnectionRow & {
      agent_name: string | null; shop_id: string | null; shop_name: string | null; shop_kind: 'OFFICIAL' | 'AGENT' | null;
    }>(`SELECT ua.*, u.display_name AS agent_name, ${shopCols}
      FROM upstream_accounts ua
      LEFT JOIN agents g ON g.id=ua.agent_id
      LEFT JOIN users u ON u.id=g.user_id
      ${shopJoin}
      WHERE ua.storefront_id=$1 AND NOT ua.historical_only
      ORDER BY ua.owner_kind DESC, ua.created_at, ua.id`, [this.environment.siteId]);
    const ids = rows.map(row => row.id);
    type IssueRow = {
      connection_id: string; number_id: string; phone_number: string; kind: string;
      first_seen_at: Date; last_seen_at: Date; details: unknown | null; lease_status: string | null;
      total_count: number;
    };
    let issueRows: IssueRow[] = [];
    if (ids.length > 0) {
      const leaseJoin = leaseFamily
        ? `LEFT JOIN ownline_leases l ON l.number_id=i.number_id AND l.status IN ('ACTIVE','HELD')`
        : '';
      const leaseCol = leaseJoin ? 'l.status AS lease_status' : 'NULL::text AS lease_status';
      const issueSql = (detailsExpr: string) => `WITH ranked AS (
          SELECT i.connection_id, i.number_id, n.phone_number, i.kind, i.first_seen_at, i.last_seen_at,
            ${detailsExpr} AS details, ${leaseCol},
            count(*) OVER (PARTITION BY i.connection_id)::int AS total_count,
            row_number() OVER (PARTITION BY i.connection_id ORDER BY i.last_seen_at DESC, i.number_id) AS rn
          FROM pc_connection_issues i
          JOIN phone_numbers n ON n.id=i.number_id
          ${leaseJoin}
          WHERE i.connection_id=ANY($1::uuid[]) AND i.resolved_at IS NULL
        )
        SELECT connection_id, number_id, phone_number, kind, first_seen_at, last_seen_at, details, lease_status, total_count
        FROM ranked
        WHERE rn <= 5
        ORDER BY connection_id, rn`;
      try {
        const res = await this.db.query<IssueRow>(issueSql('i.details'), [ids]);
        issueRows = res.rows;
      } catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : '';
        if (code === '42703') {
          const res = await this.db.query<IssueRow>(issueSql('NULL::jsonb'), [ids]);
          issueRows = res.rows;
        } else {
          throw error;
        }
      }
    }
    const issuesByConn = new Map<string, {
      total: number;
      items: Array<{
        connectionId: string; numberId: string; phoneNumber: string; kind: string; firstSeenAt: string; lastSeenAt: string;
        details: unknown | null; leaseStatus: string | null;
      }>;
    }>();
    for (const issue of issueRows) {
      let entry = issuesByConn.get(issue.connection_id);
      if (!entry) { entry = { total: issue.total_count, items: [] }; issuesByConn.set(issue.connection_id, entry); }
      entry.items.push({
        connectionId: issue.connection_id,
        numberId: issue.number_id,
        phoneNumber: issue.phone_number,
        kind: issue.kind,
        firstSeenAt: issue.first_seen_at.toISOString(),
        lastSeenAt: issue.last_seen_at.toISOString(),
        details: issue.details ?? null,
        leaseStatus: issue.lease_status,
      });
    }
    const severeProblems = new Set(['PC_SNAPSHOT_FAILED', 'PC_REGION_NOT_CONFIGURED', 'PROVIDER_ACCESS_REJECTED', 'REFRESH_REJECTED', 'ACCOUNT_CONFLICT']);
    const now = Date.now();
    const mapped = rows.map(row => {
      const entry = issuesByConn.get(row.id);
      const openIssues = entry?.items ?? [];
      const openIssueCount = entry?.total ?? 0;
      const stale = !row.last_synced_at || now - row.last_synced_at.getTime() > 10 * 60_000;
      const rank = row.polling_paused_at ? 2
        : (row.auth_status !== 'ACTIVE' || (row.problem !== null && severeProblems.has(row.problem))) ? 0
          : (row.problem !== null || openIssueCount > 0 || stale) ? 1
            : 3;
      return {
        rank,
        createdAtMs: row.created_at?.getTime() ?? 0,
        item: {
          ...connectionView(row, this.environment.isModuleEnabled(this.environment.product)),
          pollingPauseReason: row.polling_pause_reason,
          agentName: row.agent_name,
          shopId: row.shop_id,
          shopName: row.shop_name,
          shopKind: row.shop_kind,
          openIssueCount,
          openIssues,
        },
      };
    });
    mapped.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if ((a.item.shopKind === 'OFFICIAL') !== (b.item.shopKind === 'OFFICIAL')) {
        return a.item.shopKind === 'OFFICIAL' ? -1 : 1;
      }
      if (a.item.openIssueCount !== b.item.openIssueCount) return b.item.openIssueCount - a.item.openIssueCount;
      if (a.createdAtMs !== b.createdAtMs) return a.createdAtMs - b.createdAtMs;
      return a.item.id.localeCompare(b.item.id);
    });
    return mapped.map(entry => entry.item);
  }
  async requestPoll(id: string) {
    this.requireModule();
    return this.db.transaction(async client => {
      const { rows: [conn] } = await client.query<{ id: string; provider: string }>(
        `UPDATE upstream_accounts SET next_poll_at=now()
          WHERE id=$1 AND storefront_id=$2 AND provider=$3 AND NOT historical_only
          RETURNING id,provider`, [id, this.environment.siteId, this.environment.pcProvider]);
      if (!conn) throw new ApiFailure(404, 'PC_CONNECTION_NOT_FOUND', 'Connection is unavailable');
      let snapshotQueued = false;
      if (this.environment.product === 'NUMBER_LEASE') {
        const { rowCount: pending } = await client.query(
          `SELECT 1 FROM provider_sync_tasks WHERE provider=$1 AND scope_kind='ACCOUNT'
            AND upstream_account_id=$2 AND external_project_id IS NULL AND status IN ('PENDING','RUNNING')`,
          [conn.provider, conn.id]);
        if (!pending) {
          await client.query(
            `INSERT INTO provider_sync_tasks(provider,scope_kind,upstream_account_id,external_project_id,mode,status)
              VALUES($1,'ACCOUNT',$2,NULL,'MANUAL','PENDING')`,
            [conn.provider, conn.id]);
          snapshotQueued = true;
        }
      }
      return { requested: true, snapshotQueued, queuedSnapshot: snapshotQueued };
    });
  }
  /** Clears only the resumable scan cursor; completedThrough stays so old messages are not re-evaluated. */
  async resetMessageCheckpoint(actorId: string, id: string, reason: string) {
    this.requireModule();
    return this.db.transaction(async client => {
      const { rows: [row] } = await client.query<ConnectionRow>(`SELECT * FROM upstream_accounts
        WHERE id=$1 AND storefront_id=$2 AND provider=$3 AND NOT historical_only FOR UPDATE`,
      [id, this.environment.siteId, this.environment.pcProvider]);
      if (!row) throw new ApiFailure(404, 'PC_CONNECTION_NOT_FOUND', 'Connection is unavailable');
      const { rows: [after] } = await client.query<ConnectionRow>(`UPDATE upstream_accounts SET
        message_checkpoint=jsonb_build_object('version',1,
          'completedThrough',CASE WHEN jsonb_typeof(message_checkpoint->'completedThrough')='string'
            THEN message_checkpoint->'completedThrough' ELSE 'null'::jsonb END,
          'scan',NULL),
        problem=CASE WHEN problem IN ('MESSAGE_CURSOR_RESET','MESSAGE_CREATED_AT_MISSING','MESSAGE_CHECKPOINT_INVALID')
          THEN NULL ELSE problem END,
        next_poll_at=now() WHERE id=$1 RETURNING *`, [id]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'PC_MESSAGE_CHECKPOINT_RESET',$2,$3,$4::jsonb,$5::jsonb)`,
      [actorId, id, reason, JSON.stringify({ messageCheckpoint: row?.message_checkpoint ?? null, problem: row?.problem ?? null }),
        JSON.stringify({ messageCheckpoint: after?.message_checkpoint ?? null, problem: after?.problem ?? null })]);
      return { reset: true };
    });
  }

  /** Pausing stops message polling only; refresh keeps running so the agent never has to re-authorize. */
  async pause(actorId: string, id: string, reason: string) {
    return this.db.transaction(async client => {
      const { rows: [row] } = await client.query<ConnectionRow>(`SELECT * FROM upstream_accounts
        WHERE id=$1 AND storefront_id=$2 AND provider=$3 AND NOT historical_only FOR UPDATE`,
      [id, this.environment.siteId, this.environment.pcProvider]);
      if (!row) throw new ApiFailure(404, 'PC_CONNECTION_NOT_FOUND', 'Connection is unavailable');
      if (row.owner_kind !== 'AGENT') throw new ApiFailure(400, 'PC_PAUSE_NOT_AGENT', 'Only agent connections can be paused');
      if (row.polling_paused_at) throw new ApiFailure(409, 'PC_POLLING_ALREADY_PAUSED', 'Polling is already paused');
      await client.query(`UPDATE upstream_accounts SET polling_paused_at=now(),polling_paused_by=$2,polling_pause_reason=$3,
        poll_claim_id=NULL,poll_claim_deadline=NULL,poll_version=poll_version+1 WHERE id=$1`,
        [id, actorId, reason]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'PC_POLLING_PAUSE',$2,$3,'{}'::jsonb,$4::jsonb)`,
      [actorId, id, reason, JSON.stringify({ pollingPausedAt: new Date().toISOString() })]);
      return { paused: true };
    });
  }
  async resume(actorId: string, id: string) {
    return this.db.transaction(async client => {
      const { rows: [row] } = await client.query<ConnectionRow>(`SELECT * FROM upstream_accounts
        WHERE id=$1 AND storefront_id=$2 AND provider=$3 AND NOT historical_only FOR UPDATE`,
      [id, this.environment.siteId, this.environment.pcProvider]);
      if (!row) throw new ApiFailure(404, 'PC_CONNECTION_NOT_FOUND', 'Connection is unavailable');
      if (row.owner_kind !== 'AGENT') throw new ApiFailure(400, 'PC_PAUSE_NOT_AGENT', 'Only agent connections can be paused');
      if (!row.polling_paused_at) throw new ApiFailure(409, 'PC_POLLING_NOT_PAUSED', 'Polling is not paused');
      await client.query(`UPDATE upstream_accounts SET polling_paused_at=NULL,polling_paused_by=NULL,polling_pause_reason=NULL,
        next_poll_at=now() WHERE id=$1`, [id]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'PC_POLLING_RESUME',$2,$3,$4::jsonb,'{}'::jsonb)`,
      [actorId, id, 'Resume polling', JSON.stringify({ pollingPausedAt: row.polling_paused_at.toISOString(), reason: row.polling_pause_reason })]);
      return { resumed: true };
    });
  }
  async fixtureAction(actorId: string, id: string, externalNumberId: string, action: 'MISSING' | 'RESTORE' | 'EXPIRE') {
    this.requireModule();
    if (this.environment.values.PC_MODE !== 'mock' || this.environment.values.NODE_ENV === 'production' || !this.environment.values.LOCAL_SANDBOX) throw new ApiFailure(403, 'PC_MOCK_UNAVAILABLE', 'Fixture actions require the isolated local sandbox');
    return this.db.transaction(async client => {
      const { rows: [account] } = await client.query<ConnectionRow>(`SELECT * FROM upstream_accounts WHERE id=$1 AND storefront_id=$2
        AND NOT historical_only AND provider='pingcode-mock' AND application_id=$3 AND issuer=$4 FOR UPDATE`,
      [id, this.environment.siteId, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER]);
      if (!account) throw new ApiFailure(404, 'PC_CONNECTION_NOT_FOUND', 'Connection is unavailable');
      const result = await client.query(`UPDATE pc_mock_resources SET source_present=CASE WHEN $6='MISSING' THEN false WHEN $6='RESTORE' THEN true ELSE source_present END,
        resource_expires_at=CASE WHEN $6='EXPIRE' THEN LEAST(resource_expires_at,now()) ELSE resource_expires_at END
        WHERE site_id=$1 AND application_id=$2 AND issuer=$3 AND external_account_id=$4 AND external_number_id=$5`,
      [this.environment.siteId, account.application_id, account.issuer, account.external_account_id, externalNumberId, action]);
      if (!result.rowCount) throw new ApiFailure(404, 'PC_FIXTURE_NOT_FOUND', 'Mock resource is unavailable');
      await client.query('UPDATE upstream_accounts SET next_poll_at=now() WHERE id=$1', [id]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'PC_MOCK_FIXTURE',$2,$3,'{}'::jsonb,$4::jsonb)`, [actorId, id, action, JSON.stringify({ externalNumberId, action })]);
      return { changed: true };
    });
  }
}
