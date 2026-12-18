import { Controller, Get, Injectable, Query, Req, UseGuards } from '@nestjs/common';
import {
  duplexAgentOutboundQuerySchema,
  type DuplexAdminSendGroup,
  type DuplexAgentOutbound,
  type DuplexAgentOutboundPage,
  type DuplexAgentOutboundQuery,
  type DuplexAgentSendStats,
  type DuplexMessageKind,
  type DuplexMmsAttachment,
  type DuplexMmsMediaType,
  type DuplexOutboundStatus,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { decodeCursor, encodeCursor, isCursorTime, isCursorUuid } from '../ownline/commerce-common.js';

type AgentIdentity = { id: string; authKind: 'LOCAL' | 'PINCLODE'; agentId: string | null };

const GROUP_STATUSES: Record<DuplexAdminSendGroup, DuplexOutboundStatus[]> = {
  IN_FLIGHT: ['PENDING', 'SUBMITTING', 'QUEUED', 'SENDING'],
  SENT: ['SENT'],
  DELIVERED: ['DELIVERED'],
  FAILED: ['FAILED', 'UNDELIVERABLE', 'CANCELLED'],
  UNCERTAIN: ['UNCERTAIN'],
};

function groupOf(status: DuplexOutboundStatus): DuplexAdminSendGroup {
  return (Object.keys(GROUP_STATUSES) as DuplexAdminSendGroup[]).find(group => GROUP_STATUSES[group].includes(status)) ?? 'FAILED';
}

function normalizeAttachments(value: unknown): DuplexMmsAttachment[] {
  if (!Array.isArray(value)) return [];
  const out: DuplexMmsAttachment[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as { mediaId?: unknown; fileName?: unknown; contentType?: unknown; bytes?: unknown; url?: unknown };
    if (typeof raw.mediaId !== 'string' || !raw.mediaId) continue;
    out.push({
      mediaId: raw.mediaId,
      fileName: typeof raw.fileName === 'string' ? raw.fileName : 'attachment',
      contentType: typeof raw.contentType === 'string' ? raw.contentType : 'application/octet-stream',
      bytes: typeof raw.bytes === 'number' && Number.isFinite(raw.bytes) ? Math.max(0, Math.round(raw.bytes)) : 0,
      ...(typeof raw.url === 'string' ? { url: raw.url } : {}),
    });
  }
  return out;
}

function normalizeUrls(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
}

const PAGE = 50;

/**
 * Self-owned NoonPing provider troubleshooting console (read-only).
 * Strictly scopes every query to the signed-in PinClode agent's own active connection.
 */
@Injectable()
export class DuplexAgentConsoleService {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  private async resolveConnectionId(user: AgentIdentity): Promise<string> {
    this.requireSite();
    if (user.authKind !== 'PINCLODE' || !user.agentId) {
      throw new ApiFailure(403, 'PC_AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    }
    const { rows: [connection] } = await this.db.query<{ id: string }>(`SELECT a.id FROM upstream_accounts a
      JOIN agents g ON g.id=a.agent_id AND g.user_id=$1 AND g.status='ACTIVE'
      JOIN users u ON u.id=g.user_id AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
      JOIN pc_agent_identities i ON i.user_id=u.id AND i.agent_id=g.id AND i.site_id=a.storefront_id
        AND i.application_id=a.application_id AND i.issuer=a.issuer AND i.subject=a.subject
      WHERE a.storefront_id='duplex' AND a.agent_id=$2 AND a.owner_kind='AGENT' AND a.provider=$3
        AND NOT a.historical_only
        AND a.connection_purpose IS DISTINCT FROM 'USIMBOX_HOSTING'
        AND NOT EXISTS (SELECT 1 FROM duplex_usimbox_hosting_claims hc WHERE hc.connection_id=a.id)
      ORDER BY a.created_at DESC, a.id LIMIT 1`, [user.id, user.agentId, this.environment.pcProvider]);
    if (!connection) {
      throw new ApiFailure(409, 'PC_CONNECTION_REQUIRED', 'Connect a trusted PinClode agent account first');
    }
    return connection.id;
  }

  async stats(user: AgentIdentity): Promise<DuplexAgentSendStats> {
    const connectionId = await this.resolveConnectionId(user);
    const zone = this.environment.values.OWNLINE_TIME_ZONE;
    const [today, extra, settings] = await Promise.all([
      this.db.query<{ status: DuplexOutboundStatus; count: number }>(`SELECT status, count(*)::int AS count
        FROM duplex_outbound_messages
        WHERE connection_id=$1 AND (created_at AT TIME ZONE $2)::date=(now() AT TIME ZONE $2)::date
        GROUP BY status`, [connectionId, zone]),
      this.db.query<{ problems: number; stuck: number }>(`SELECT
          count(*) FILTER (WHERE status IN ('FAILED','UNDELIVERABLE','UNCERTAIN') AND updated_at>now()-interval '24 hours')::int AS problems,
          count(*) FILTER (WHERE (status IN ('SUBMITTING','QUEUED','SENDING') AND created_at<now()-interval '10 minutes')
            OR (status='PENDING' AND error_code='PC_CONNECTION_UNAVAILABLE'))::int AS stuck
        FROM duplex_outbound_messages
        WHERE connection_id=$1 AND created_at>now()-interval '2 days'`, [connectionId]),
      this.db.query<{ send_enabled: boolean }>('SELECT send_enabled FROM duplex_site_settings WHERE id=1'),
    ]);
    const count = (group: DuplexAdminSendGroup) => today.rows
      .filter(row => GROUP_STATUSES[group].includes(row.status))
      .reduce((sum, row) => sum + row.count, 0);
    return {
      sendEnabled: settings.rows[0]?.send_enabled === true,
      today: {
        total: today.rows.reduce((sum, row) => sum + row.count, 0),
        inFlight: count('IN_FLIGHT'),
        delivered: count('DELIVERED'),
        sent: count('SENT'),
        failed: count('FAILED'),
        uncertain: count('UNCERTAIN'),
      },
      problems24h: extra.rows[0]?.problems ?? 0,
      stuck: extra.rows[0]?.stuck ?? 0,
    };
  }

  async outbound(user: AgentIdentity, query: DuplexAgentOutboundQuery): Promise<DuplexAgentOutboundPage> {
    const connectionId = await this.resolveConnectionId(user);
    if (query.numberId) {
      const ownNumber = await this.db.query(
        'SELECT 1 FROM phone_numbers WHERE id=$1 AND upstream_account_id=$2',
        [query.numberId, connectionId],
      );
      if (!ownNumber.rowCount) {
        throw new ApiFailure(404, 'PC_NUMBER_NOT_FOUND', 'Number is unavailable on this connection');
      }
    }
    const search = query.search?.trim() || null;
    const digits = search?.replace(/\D/g, '') || null;
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && (!cursor || !isCursorTime(cursor.t) || !isCursorUuid(cursor.id))) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    }
    const statuses = query.group ? GROUP_STATUSES[query.group] : null;
    const { rows } = await this.db.query<{
      id: string; number_id: string; created_at: Date; updated_at: Date; status: DuplexOutboundStatus;
      error_code: string | null; attempts: number; provider_message_id: string | null;
      sender_number: string; recipient: string; content: string;
      message_kind: DuplexMessageKind | null; media_type: DuplexMmsMediaType | null;
      mms_subject: string | null; attachments: unknown; media_urls: unknown;
      user_id: string; public_no: string | number; display_name: string; cursor_time: string;
    }>(
      `SELECT o.id, o.number_id, o.created_at, o.updated_at, o.status, o.error_code, o.attempts,
          o.provider_message_id, o.sender_number, o.recipient, o.content,
          o.message_kind, o.media_type, o.mms_subject, o.attachments, o.media_urls,
          u.id AS user_id, u.public_no, u.display_name,
          to_char(o.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
        FROM duplex_outbound_messages o
        JOIN users u ON u.id=o.user_id
        WHERE o.connection_id=$1
          AND ($2::uuid IS NULL OR o.number_id=$2)
          AND ($3::text[] IS NULL OR o.status=ANY($3::text[]))
          AND ($4::text IS NULL OR strpos(lower(o.content),lower($4))>0
            OR strpos(lower(COALESCE(o.mms_subject,'')),lower($4))>0
            OR strpos(lower(u.display_name),lower($4))>0
            OR o.provider_message_id=$4
            OR ($5::text IS NOT NULL AND (strpos(o.sender_number,$5)>0 OR strpos(o.recipient,$5)>0 OR u.public_no::text=$5)))
          AND ($6::timestamptz IS NULL OR o.created_at<$6 OR (o.created_at=$6 AND o.id>$7::uuid))
          AND ($9::uuid IS NULL OR o.user_id=$9)
        ORDER BY o.created_at DESC, o.id ASC
        LIMIT $8`,
      [connectionId, query.numberId ?? null, statuses, search, digits && digits.length >= 2 ? digits : null,
        cursor?.t ?? null, cursor?.id ?? null, PAGE + 1, query.memberUserId ?? null],
    );
    const page = rows.slice(0, PAGE);
    const last = page[page.length - 1];
    return {
      items: page.map((row): DuplexAgentOutbound => ({
        id: row.id,
        numberId: row.number_id,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
        status: row.status,
        group: groupOf(row.status),
        errorCode: row.error_code,
        attempts: row.attempts,
        providerMessageId: row.provider_message_id,
        from: row.sender_number,
        to: row.recipient,
        content: row.content,
        messageKind: row.message_kind === 'MMS' ? 'MMS' : 'SMS',
        mediaType: row.media_type ?? null,
        mmsSubject: row.mms_subject ?? null,
        attachments: normalizeAttachments(row.attachments),
        mediaUrls: normalizeUrls(row.media_urls),
        buyer: { id: row.user_id, publicNo: `U${row.public_no}`, displayName: row.display_name },
      })),
      nextCursor: rows.length > PAGE && last ? encodeCursor({ t: last.cursor_time, id: last.id }) : null,
    };
  }
}

@Controller('duplex/agent')
@UseGuards(SessionGuard)
export class DuplexAgentConsoleController {
  constructor(private readonly agentConsole: DuplexAgentConsoleService) {}

  @Get('stats')
  async stats(@Req() request: SessionRequest) {
    return { data: await this.agentConsole.stats(request.user) };
  }

  @Get('outbound')
  async outbound(
    @Req() request: SessionRequest,
    @Query(new SchemaPipe(duplexAgentOutboundQuerySchema)) query: DuplexAgentOutboundQuery,
  ) {
    return { data: await this.agentConsole.outbound(request.user, query) };
  }
}
