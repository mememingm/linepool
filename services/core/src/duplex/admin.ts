import { Body, Controller, Get, Injectable, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import {
  duplexAdminOutboundQuerySchema, duplexAdminSettingsInputSchema, duplexAdminSmsActionInputSchema,
  duplexAdminTiersInputSchema, duplexAdminVoiceActionInputSchema,
  type DuplexAdminOutbound, type DuplexAdminOutboundPage, type DuplexAdminOutboundQuery, type DuplexAdminSendGroup,
  type DuplexAdminSendStats, type DuplexAdminSettings, type DuplexAdminSettingsInput, type DuplexAdminSmsActionInput,
  type DuplexAdminSmsActionResult, type DuplexAdminTierShop, type DuplexAdminTiersInput, type DuplexAdminVoiceActionInput,
  type DuplexCapabilityCode, type DuplexMessageKind, type DuplexMmsAttachment, type DuplexMmsMediaType, type DuplexOutboundStatus,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { decodeCursor, encodeCursor, isCursorTime, isCursorUuid } from '../ownline/commerce-common.js';
import { CAPABILITY_ORDER, capabilityOffers } from './capabilities.js';
import { DuplexVoiceService } from './voice.js';

/** Duplex administrator views: site switches, today's sending, send log + retry/cancel, Voice/SIP ops, and tier prices. */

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
const PAGE = 50;

function isPgMissingColumn(error: unknown): boolean {
  const code = (error as { code?: string })?.code;
  return code === '42703' || code === '42P01';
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

const connectionPurposeInputSchema = z.strictObject({
  purpose: z.enum(['RETAIL_OFFICIAL', 'USIMBOX_HOSTING', 'B2B_TEAM']).nullable(),
  reason: z.string().trim().min(3).max(200),
});

const adminPermissionInputSchema = z.strictObject({
  canInspectMessageBody: z.boolean(),
  reason: z.string().trim().min(3).max(240),
});

const adminInspectMessageSchema = z.strictObject({
  targetType: z.enum(['OUTBOUND_MESSAGE', 'INBOUND_MESSAGE']),
  targetId: z.string().uuid(),
  ticketRef: z.string().trim().min(4).max(80),
  reason: z.string().trim().min(8).max(240),
});

const REDACTED_BODY_NOTICE = '[REDACTED — 需要工单授权查看正文]';

export type DuplexAdminConnection = {
  id: string;
  provider: string;
  ownerKind: 'SELF_SERVICE' | 'AGENT';
  externalAccountId: string;
  agentId: string | null;
  agentName: string | null;
  subject: string | null;
  status: string;
  authStatus: string;
  connectionPurpose: 'RETAIL_OFFICIAL' | 'USIMBOX_HOSTING' | 'B2B_TEAM' | null;
  shopId: string | null;
  shopKind: 'OFFICIAL' | 'AGENT' | null;
  shopName: string | null;
  numberCount: number;
  activeLeaseCount: number;
  hostingClaimCount: number;
  createdAt: string;
};

@Injectable()
export class DuplexAdminService {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  async settings(): Promise<DuplexAdminSettings> {
    this.requireSite();
    try {
      const { rows: [row] } = await this.db.query<{
        send_enabled: boolean; voice_enabled: boolean; copilot_enabled: boolean; updated_at: Date; name: string | null;
      }>(`SELECT s.send_enabled,s.voice_enabled,s.copilot_enabled,s.updated_at,u.display_name AS name
        FROM duplex_site_settings s LEFT JOIN users u ON u.id=s.updated_by WHERE s.id=1`);
      if (!row) throw new ApiFailure(500, 'SETTINGS_MISSING', 'Site settings are missing');
      return {
        sendEnabled: row.send_enabled,
        voiceEnabled: row.voice_enabled,
        copilotEnabled: row.copilot_enabled,
        updatedAt: row.updated_at.toISOString(),
        updatedBy: row.name,
      };
    } catch (error) {
      if (!isPgMissingColumn(error)) throw error;
      const { rows: [row] } = await this.db.query<{ send_enabled: boolean; updated_at: Date; name: string | null }>(
        `SELECT s.send_enabled,s.updated_at,u.display_name AS name FROM duplex_site_settings s
          LEFT JOIN users u ON u.id=s.updated_by WHERE s.id=1`);
      if (!row) throw new ApiFailure(500, 'SETTINGS_MISSING', 'Site settings are missing');
      return {
        sendEnabled: row.send_enabled,
        voiceEnabled: true,
        copilotEnabled: true,
        updatedAt: row.updated_at.toISOString(),
        updatedBy: row.name,
      };
    }
  }

  async setSettings(adminId: string, input: DuplexAdminSettingsInput) {
    this.requireSite();
    await this.db.transaction(async client => {
      let hasExtended = true;
      let before: { send_enabled: boolean; voice_enabled: boolean; copilot_enabled: boolean };
      await client.query('SAVEPOINT duplex_settings_read');
      try {
        const { rows: [row] } = await client.query<{ send_enabled: boolean; voice_enabled: boolean; copilot_enabled: boolean }>(
          'SELECT send_enabled,voice_enabled,copilot_enabled FROM duplex_site_settings WHERE id=1 FOR UPDATE');
        await client.query('RELEASE SAVEPOINT duplex_settings_read');
        if (!row) throw new ApiFailure(500, 'SETTINGS_MISSING', 'Site settings are missing');
        before = row;
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT duplex_settings_read');
        await client.query('RELEASE SAVEPOINT duplex_settings_read');
        if (!isPgMissingColumn(error)) throw error;
        hasExtended = false;
        const { rows: [row] } = await client.query<{ send_enabled: boolean }>(
          'SELECT send_enabled FROM duplex_site_settings WHERE id=1 FOR UPDATE');
        if (!row) throw new ApiFailure(500, 'SETTINGS_MISSING', 'Site settings are missing');
        before = { send_enabled: row.send_enabled, voice_enabled: true, copilot_enabled: true };
      }

      if (!hasExtended && (input.voiceEnabled !== undefined || input.copilotEnabled !== undefined)) {
        throw new ApiFailure(503, 'MIGRATION_REQUIRED', 'Apply migration 091 to persist voice/copilot switches');
      }
      const next = {
        sendEnabled: input.sendEnabled ?? before.send_enabled,
        voiceEnabled: input.voiceEnabled ?? before.voice_enabled,
        copilotEnabled: input.copilotEnabled ?? before.copilot_enabled,
      };
      if (next.sendEnabled === before.send_enabled
        && next.voiceEnabled === before.voice_enabled
        && next.copilotEnabled === before.copilot_enabled) return;

      if (hasExtended) {
        await client.query(
          `UPDATE duplex_site_settings SET send_enabled=$1,voice_enabled=$2,copilot_enabled=$3,updated_by=$4,updated_at=now() WHERE id=1`,
          [next.sendEnabled, next.voiceEnabled, next.copilotEnabled, adminId]);
      } else {
        await client.query('UPDATE duplex_site_settings SET send_enabled=$1,updated_by=$2,updated_at=now() WHERE id=1',
          [next.sendEnabled, adminId]);
      }
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'DUPLEX_SITE_SWITCHES','duplex_site_settings/1',$2,$3::jsonb,$4::jsonb)`, [
        adminId, input.reason,
        JSON.stringify({ sendEnabled: before.send_enabled, voiceEnabled: before.voice_enabled, copilotEnabled: before.copilot_enabled }),
        JSON.stringify(next),
      ]);
    });
    return this.settings();
  }

  async stats(): Promise<DuplexAdminSendStats> {
    this.requireSite();
    const zone = this.environment.values.OWNLINE_TIME_ZONE;
    const [today, daily, extra, currentSettings] = await Promise.all([
      this.db.query<{ status: DuplexOutboundStatus; count: number }>(`SELECT status,count(*)::int AS count FROM duplex_outbound_messages
        WHERE (created_at AT TIME ZONE $1)::date=(now() AT TIME ZONE $1)::date GROUP BY status`, [zone]),
      this.db.query<{ day: string; total: number; failed: number }>(`SELECT to_char(d.day,'YYYY-MM-DD') AS day,
          count(o.id)::int AS total,count(o.id) FILTER (WHERE o.status IN ('FAILED','UNDELIVERABLE','UNCERTAIN'))::int AS failed
        FROM generate_series((now() AT TIME ZONE $1)::date-13,(now() AT TIME ZONE $1)::date,interval '1 day') AS d(day)
        LEFT JOIN duplex_outbound_messages o ON (o.created_at AT TIME ZONE $1)::date=d.day::date
        GROUP BY d.day ORDER BY d.day`, [zone]),
      this.db.query<{ problems: number; stuck: number }>(`SELECT
          count(*) FILTER (WHERE status IN ('FAILED','UNDELIVERABLE','UNCERTAIN') AND updated_at>now()-interval '24 hours')::int AS problems,
          count(*) FILTER (WHERE (status IN ('SUBMITTING','QUEUED','SENDING') AND created_at<now()-interval '10 minutes')
            OR (status='PENDING' AND error_code='PC_CONNECTION_UNAVAILABLE'))::int AS stuck
        FROM duplex_outbound_messages WHERE created_at>now()-interval '2 days'`),
      this.settings(),
    ]);
    const count = (group: DuplexAdminSendGroup) => today.rows.filter(row => GROUP_STATUSES[group].includes(row.status))
      .reduce((sum, row) => sum + row.count, 0);
    return {
      sendEnabled: currentSettings.sendEnabled,
      voiceEnabled: currentSettings.voiceEnabled,
      copilotEnabled: currentSettings.copilotEnabled,
      today: { total: today.rows.reduce((sum, row) => sum + row.count, 0), inFlight: count('IN_FLIGHT'),
        delivered: count('DELIVERED'), sent: count('SENT'), failed: count('FAILED'), uncertain: count('UNCERTAIN') },
      daily: daily.rows,
      problems24h: extra.rows[0]?.problems ?? 0,
      stuck: extra.rows[0]?.stuck ?? 0,
    };
  }

  async outbound(query: DuplexAdminOutboundQuery): Promise<DuplexAdminOutboundPage> {
    this.requireSite();
    const search = query.search?.trim() || null;
    const digits = search?.replace(/\D/g, '') || null;
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && (!cursor || !isCursorTime(cursor.t) || !isCursorUuid(cursor.id))) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    }
    const statuses = query.group ? GROUP_STATUSES[query.group] : null;
    const leaseSource = query.leaseSource && query.leaseSource !== 'ALL' ? query.leaseSource : null;
    const { rows } = await this.db.query<{
      id: string; created_at: Date; updated_at: Date; status: DuplexOutboundStatus;
      error_code: string | null; attempts: number; provider_message_id: string | null; sender_number: string; recipient: string;
      content: string; message_kind: DuplexMessageKind | null; media_type: DuplexMmsMediaType | null;
      mms_subject: string | null; attachments: unknown; media_urls: unknown;
      lease_source: 'PURCHASE' | 'TEAM_ASSIGN' | 'USIMBOX_HOSTING' | null;
      user_id: string; public_no: string | number; display_name: string; email: string; cursor_time: string;
    }>(
      `SELECT o.id,o.created_at,o.updated_at,o.status,o.error_code,o.attempts,o.provider_message_id,o.sender_number,o.recipient,
          o.content,o.message_kind,o.media_type,o.mms_subject,o.attachments,o.media_urls,
          l.lease_source,
          u.id AS user_id,u.public_no,u.display_name,u.email,
          to_char(o.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
        FROM duplex_outbound_messages o
        JOIN users u ON u.id=o.user_id
        LEFT JOIN ownline_leases l ON l.id=o.lease_id
        WHERE ($1::text[] IS NULL OR o.status=ANY($1::text[]))
          AND ($2::text IS NULL OR strpos(lower(u.email),lower($2))>0 OR strpos(lower(u.display_name),lower($2))>0
            OR o.provider_message_id=$2
            OR ($3::text IS NOT NULL AND (strpos(o.sender_number,$3)>0 OR strpos(o.recipient,$3)>0 OR u.public_no::text=$3)))
          AND ($4::timestamptz IS NULL OR o.created_at<$4 OR (o.created_at=$4 AND o.id>$5::uuid))
          AND ($6::text IS NULL OR COALESCE(l.lease_source,'PURCHASE')=$6)
        ORDER BY o.created_at DESC,o.id ASC LIMIT $7`,
      [statuses, search, digits && digits.length >= 2 ? digits : null, cursor?.t ?? null, cursor?.id ?? null, leaseSource, PAGE + 1]);
    const page = rows.slice(0, PAGE);
    const last = page[page.length - 1];
    return {
      items: page.map((row): DuplexAdminOutbound => {
        const messageKind: DuplexMessageKind = row.message_kind === 'MMS' ? 'MMS' : 'SMS';
        return {
          id: row.id, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), status: row.status,
          group: groupOf(row.status), errorCode: row.error_code, attempts: row.attempts, providerMessageId: row.provider_message_id,
          from: row.sender_number, to: row.recipient, content: REDACTED_BODY_NOTICE,
          messageKind,
          mediaType: row.media_type ?? null,
          mmsSubject: row.mms_subject ? '[REDACTED]' : null,
          // Never expose unauthenticated public MMS media URLs or attachment filenames in default metadata list;
          // admins must use POST /duplex/admin/messages/inspect with explicit permission + ticket + audit log.
          attachments: [],
          mediaUrls: [],
          stopped: row.error_code === 'RECIPIENT_OPTED_OUT',
          leaseSource: row.lease_source === 'TEAM_ASSIGN'
            ? 'TEAM_ASSIGN'
            : row.lease_source === 'USIMBOX_HOSTING'
              ? 'USIMBOX_HOSTING'
              : row.lease_source === 'PURCHASE'
                ? 'PURCHASE'
                : null,
          buyer: { id: row.user_id, publicNo: `U${row.public_no}`, displayName: row.display_name, email: row.email },
        };
      }),
      nextCursor: rows.length > PAGE && last ? encodeCursor({ t: last.cursor_time, id: last.id }) : null,
    };
  }

  async retryOutbound(adminId: string, id: string, input: DuplexAdminSmsActionInput): Promise<DuplexAdminSmsActionResult> {
    this.requireSite();
    return this.db.transaction(async client => {
      const { rows: [row] } = await client.query<{
        id: string; status: DuplexOutboundStatus; provider_message_id: string | null; attempts: number; error_code: string | null;
      }>('SELECT id,status,provider_message_id,attempts,error_code FROM duplex_outbound_messages WHERE id=$1 FOR UPDATE', [id]);
      if (!row) throw new ApiFailure(404, 'OUTBOUND_NOT_FOUND', 'Outbound message not found');
      if (['DELIVERED', 'SENT', 'SUBMITTING', 'QUEUED', 'SENDING'].includes(row.status)) {
        throw new ApiFailure(409, 'OUTBOUND_NOT_RETRYABLE', 'An in-flight, sent, or delivered message cannot be retried');
      }
      // If carrier already accepted it (provider_message_id present), re-poll status (checks=0 triggers 1 fresh lookup even >24h).
      const nextStatus: DuplexOutboundStatus = row.provider_message_id ? 'QUEUED' : 'PENDING';
      const { rows: [updated] } = await client.query<{ id: string; status: DuplexOutboundStatus; error_code: string | null }>(
        `UPDATE duplex_outbound_messages
          SET status=$2,
              attempts=CASE WHEN $2='PENDING' THEN 0 ELSE attempts END,
              checks=CASE WHEN $2='QUEUED' THEN 0 ELSE checks END,
              error_code=NULL, claim_token=NULL, claim_deadline=NULL, next_check_at=now(), updated_at=now()
          WHERE id=$1 RETURNING id,status,error_code`,
        [id, nextStatus]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'DUPLEX_OUTBOUND_RETRY',$2,$3,$4::jsonb,$5::jsonb)`, [
        adminId, id, input.reason ?? 'Administrator retried outbound message',
        JSON.stringify({ status: row.status, attempts: row.attempts, errorCode: row.error_code, providerMessageId: row.provider_message_id }),
        JSON.stringify({ status: updated!.status }),
      ]);
      return { id: updated!.id, status: updated!.status, errorCode: updated!.error_code };
    });
  }

  async cancelOutbound(adminId: string, id: string, input: DuplexAdminSmsActionInput): Promise<DuplexAdminSmsActionResult> {
    this.requireSite();
    return this.db.transaction(async client => {
      const { rows: [row] } = await client.query<{
        id: string; status: DuplexOutboundStatus; error_code: string | null;
      }>('SELECT id,status,error_code FROM duplex_outbound_messages WHERE id=$1 FOR UPDATE', [id]);
      if (!row) throw new ApiFailure(404, 'OUTBOUND_NOT_FOUND', 'Outbound message not found');
      if (['SUBMITTING', 'QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'CANCELLED'].includes(row.status)) {
        throw new ApiFailure(409, 'OUTBOUND_NOT_CANCELLABLE', 'In-flight, carrier-accepted, or terminal messages cannot be cancelled');
      }
      let updated: { id: string; status: DuplexOutboundStatus; error_code: string | null } | undefined;
      await client.query('SAVEPOINT duplex_cancel_sms');
      try {
        const res = await client.query<{ id: string; status: DuplexOutboundStatus; error_code: string | null }>(
          `UPDATE duplex_outbound_messages
            SET status='CANCELLED', error_code='ADMIN_CANCELLED', claim_token=NULL, claim_deadline=NULL, updated_at=now()
            WHERE id=$1 RETURNING id,status,error_code`, [id]);
        await client.query('RELEASE SAVEPOINT duplex_cancel_sms');
        updated = res.rows[0];
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT duplex_cancel_sms');
        await client.query('RELEASE SAVEPOINT duplex_cancel_sms');
        if ((error as { code?: string })?.code !== '23514') throw error;
        const res = await client.query<{ id: string; status: DuplexOutboundStatus; error_code: string | null }>(
          `UPDATE duplex_outbound_messages
            SET status='FAILED', error_code='ADMIN_CANCELLED', claim_token=NULL, claim_deadline=NULL, updated_at=now()
            WHERE id=$1 RETURNING id,status,error_code`, [id]);
        updated = res.rows[0];
      }
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'DUPLEX_OUTBOUND_CANCEL',$2,$3,$4::jsonb,$5::jsonb)`, [
        adminId, id, input.reason ?? 'Administrator cancelled outbound message',
        JSON.stringify({ status: row.status, errorCode: row.error_code }),
        JSON.stringify({ status: updated!.status, errorCode: updated!.error_code }),
      ]);
      return { id: updated!.id, status: updated!.status, errorCode: updated!.error_code };
    });
  }

  async tiers(): Promise<{ items: DuplexAdminTierShop[] }> {
    this.requireSite();
    const { rows } = await this.db.query<{ id: string; kind: 'OFFICIAL' | 'AGENT'; name: string; configured: boolean }>(
      `SELECT s.id,s.kind,CASE WHEN s.kind='OFFICIAL' THEN '官方店铺' ELSE COALESCE(NULLIF(p.name,''),g.name,'店铺') END AS name,
          EXISTS(SELECT 1 FROM duplex_capability_tiers t WHERE t.shop_id=s.id) AS configured
        FROM shops s JOIN agents g ON g.id=s.agent_id LEFT JOIN ownline_shop_profiles p ON p.shop_id=s.id
        WHERE s.site_id='duplex' AND s.kind='OFFICIAL' AND s.status='ACTIVE' ORDER BY s.created_at`);
    return { items: await Promise.all(rows.map(async row => ({ shopId: row.id, name: row.name, kind: row.kind,
      configured: row.configured, tiers: await capabilityOffers(this.db, row.id) }))) };
  }

  async setTiers(adminId: string, shopId: string, input: DuplexAdminTiersInput) {
    this.requireSite();
    await this.db.transaction(async client => {
      const { rows: [shop] } = await client.query(`SELECT id FROM shops WHERE id=$1 AND site_id=$2 AND kind='OFFICIAL' AND status=$3 FOR UPDATE`,
        [shopId, 'duplex', 'ACTIVE']);
      if (!shop) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
      const before = await capabilityOffers(client, shopId);
      const ordered = [...input.tiers].sort((a, b) => CAPABILITY_ORDER.indexOf(a.code as DuplexCapabilityCode)
        - CAPABILITY_ORDER.indexOf(b.code as DuplexCapabilityCode));
      for (const [index, tier] of ordered.entries()) {
        await client.query(`INSERT INTO duplex_capability_tiers(shop_id,code,surcharge_per_30d,purchasable,sort,updated_at)
            VALUES($1,$2,$3,$4,$5,now())
          ON CONFLICT (shop_id,code) DO UPDATE SET surcharge_per_30d=EXCLUDED.surcharge_per_30d,purchasable=EXCLUDED.purchasable,
            sort=EXCLUDED.sort,updated_at=now()`, [shopId, tier.code, tier.surchargePer30d, tier.purchasable, index]);
      }
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'DUPLEX_TIER_PRICES',$2,$3,$4::jsonb,$5::jsonb)`,
      [adminId, shopId, input.reason, JSON.stringify({ tiers: before }), JSON.stringify({ tiers: ordered })]);
    });
    return this.tiers();
  }

  async connections(): Promise<DuplexAdminConnection[]> {
    this.requireSite();
    const { rows } = await this.db.query<{
      id: string; provider: string; owner_kind: 'SELF_SERVICE' | 'AGENT'; external_account_id: string;
      agent_id: string | null; agent_name: string | null; subject: string | null; status: string; auth_status: string;
      connection_purpose: 'RETAIL_OFFICIAL' | 'USIMBOX_HOSTING' | 'B2B_TEAM' | null;
      shop_id: string | null; shop_kind: 'OFFICIAL' | 'AGENT' | null; shop_name: string | null;
      number_count: number; active_lease_count: number; hosting_claim_count: number; created_at: Date;
    }>(`SELECT a.id,a.provider,a.owner_kind,a.external_account_id,a.agent_id,g.name AS agent_name,
        a.subject,a.status,a.auth_status,a.connection_purpose,
        s.id AS shop_id,s.kind AS shop_kind,s.name AS shop_name,
        (SELECT count(*)::int FROM phone_numbers n WHERE n.upstream_account_id=a.id) AS number_count,
        (SELECT count(*)::int FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
          WHERE n.upstream_account_id=a.id AND l.status IN ('ACTIVE','HELD')) AS active_lease_count,
        (SELECT count(*)::int FROM duplex_usimbox_hosting_claims c WHERE c.connection_id=a.id) AS hosting_claim_count,
        a.created_at
      FROM upstream_accounts a
      LEFT JOIN agents g ON g.id=a.agent_id
      LEFT JOIN LATERAL (
        SELECT sh.id,sh.kind,
          CASE WHEN sh.kind='OFFICIAL' THEN '官方店铺' ELSE COALESCE(NULLIF(p.name,''),g.name,'店铺') END AS name
        FROM shops sh
        LEFT JOIN ownline_shop_profiles p ON p.shop_id=sh.id
        WHERE sh.connection_id=a.id AND sh.site_id='duplex'
        ORDER BY sh.created_at ASC LIMIT 1
      ) s ON true
      WHERE a.storefront_id='duplex' AND NOT a.historical_only
      ORDER BY a.created_at ASC`);
    return rows.map(r => ({
      id: r.id,
      provider: r.provider,
      ownerKind: r.owner_kind,
      externalAccountId: r.external_account_id,
      agentId: r.agent_id,
      agentName: r.agent_name,
      subject: r.subject,
      status: r.status,
      authStatus: r.auth_status,
      connectionPurpose: r.connection_purpose,
      shopId: r.shop_id,
      shopKind: r.shop_kind,
      shopName: r.shop_name,
      numberCount: r.number_count,
      activeLeaseCount: r.active_lease_count,
      hostingClaimCount: r.hosting_claim_count,
      createdAt: r.created_at.toISOString(),
    }));
  }

  async setConnectionPurpose(adminId: string, connectionId: string, input: z.infer<typeof connectionPurposeInputSchema>) {
    this.requireSite();
    await this.db.transaction(async client => {
      const { rows: [conn] } = await client.query<{
        id: string; agent_id: string | null; owner_kind: string; provider: string;
        connection_purpose: 'RETAIL_OFFICIAL' | 'USIMBOX_HOSTING' | 'B2B_TEAM' | null;
      }>(`SELECT id,agent_id,owner_kind,provider,connection_purpose FROM upstream_accounts
        WHERE id=$1 AND storefront_id='duplex' AND NOT historical_only FOR UPDATE`, [connectionId]);
      if (!conn) throw new ApiFailure(404, 'CONNECTION_NOT_FOUND', 'Upstream connection not found');
      if (conn.connection_purpose === input.purpose) return;

      const { rows: [usage] } = await client.query<{
        has_hosting_claims: boolean; has_active_hosting: boolean; has_hosting_leases: boolean;
        has_active_purchase: boolean; has_any_team_leases: boolean; has_active_team: boolean;
        has_official_shop: boolean; has_any_shop: boolean; has_team_records: boolean;
      }>(`SELECT
        EXISTS(SELECT 1 FROM duplex_usimbox_hosting_claims WHERE connection_id=$1) AS has_hosting_claims,
        EXISTS(SELECT 1 FROM duplex_usimbox_hosting_claims WHERE connection_id=$1
          AND (status IN ('CONFIRMING','WRITING','DELIVERED','RELEASE_REQUESTED') OR unlock_pending)) AS has_active_hosting,
        EXISTS(SELECT 1 FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
          WHERE n.upstream_account_id=$1 AND l.lease_source='USIMBOX_HOSTING') AS has_hosting_leases,
        EXISTS(SELECT 1 FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
          WHERE n.upstream_account_id=$1 AND l.lease_source='PURCHASE' AND l.status IN ('ACTIVE','HELD')) AS has_active_purchase,
        EXISTS(SELECT 1 FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
          WHERE n.upstream_account_id=$1 AND l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NULL) AS has_any_team_leases,
        EXISTS(SELECT 1 FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
          WHERE n.upstream_account_id=$1 AND l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NULL AND l.status IN ('ACTIVE','HELD')) AS has_active_team,
        EXISTS(SELECT 1 FROM shops WHERE connection_id=$1 AND site_id='duplex' AND kind='OFFICIAL' AND status IN ('ACTIVE','SUSPENDED')) AS has_official_shop,
        EXISTS(SELECT 1 FROM shops WHERE connection_id=$1 AND site_id='duplex' AND status IN ('ACTIVE','SUSPENDED')) AS has_any_shop,
        ($2::uuid IS NOT NULL AND EXISTS(
          SELECT 1 FROM duplex_team_members WHERE agent_id=$2 AND member_status='ACTIVE'
        )) AS has_team_records`, [connectionId, conn.agent_id]);

      if (conn.connection_purpose === 'USIMBOX_HOSTING' && input.purpose !== 'USIMBOX_HOSTING' && usage?.has_active_hosting) {
        throw new ApiFailure(409, 'CONNECTION_HOSTING_ACTIVE', 'Cannot change purpose while active USIMBox hosting claims exist');
      }
      if (conn.connection_purpose === 'RETAIL_OFFICIAL' && input.purpose !== 'RETAIL_OFFICIAL' && usage?.has_active_purchase) {
        throw new ApiFailure(409, 'CONNECTION_RETAIL_ACTIVE', 'Cannot leave RETAIL_OFFICIAL while active retail leases exist');
      }
      if (conn.connection_purpose === 'B2B_TEAM' && input.purpose !== 'B2B_TEAM' && usage?.has_active_team) {
        throw new ApiFailure(409, 'CONNECTION_TEAM_ACTIVE', 'Cannot leave B2B_TEAM while active team leases exist');
      }

      if (input.purpose === 'RETAIL_OFFICIAL') {
        if (conn.owner_kind !== 'AGENT' || !usage?.has_official_shop) {
          throw new ApiFailure(409, 'OFFICIAL_SHOP_REQUIRED', 'RETAIL_OFFICIAL requires an active/suspended official shop connection');
        }
        if (usage.has_hosting_claims || usage.has_hosting_leases || usage.has_any_team_leases || usage.has_team_records) {
          throw new ApiFailure(409, 'CONNECTION_POOL_CONTAMINATED', 'Connection has hosting or team history and cannot be marked RETAIL_OFFICIAL');
        }
      } else if (input.purpose === 'USIMBOX_HOSTING') {
        if (conn.owner_kind !== 'AGENT') {
          throw new ApiFailure(409, 'AGENT_CONNECTION_REQUIRED', 'USIMBOX_HOSTING requires a dedicated AGENT connection so inbound SMS/MMS and polling work');
        }
        if (usage?.has_any_shop || usage?.has_active_purchase || usage?.has_any_team_leases || usage?.has_team_records) {
          throw new ApiFailure(409, 'CONNECTION_POOL_CONTAMINATED', 'USIMBOX_HOSTING must be a dedicated connection isolated from shops and teams');
        }
      } else if (input.purpose === 'B2B_TEAM') {
        if (usage?.has_hosting_claims || usage?.has_hosting_leases || usage?.has_official_shop || usage?.has_active_purchase) {
          throw new ApiFailure(409, 'CONNECTION_POOL_CONTAMINATED', 'B2B_TEAM cannot share an official retail or hosting connection');
        }
      }

      if (input.purpose !== 'RETAIL_OFFICIAL') {
        await client.query(`UPDATE phone_numbers SET sale_enabled=false WHERE upstream_account_id=$1 AND sale_enabled`, [connectionId]);
        await client.query(`UPDATE ownline_number_listings li SET listed=false,updated_at=now()
          WHERE li.listed AND EXISTS (SELECT 1 FROM phone_numbers n WHERE n.id=li.number_id AND n.upstream_account_id=$1)`, [connectionId]);
      }

      await client.query(`UPDATE upstream_accounts SET connection_purpose=$2 WHERE id=$1`, [connectionId, input.purpose]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'DUPLEX_CONNECTION_PURPOSE',$2,$3,$4::jsonb,$5::jsonb)`, [
        adminId, connectionId, input.reason,
        JSON.stringify({ connectionPurpose: conn.connection_purpose }),
        JSON.stringify({ connectionPurpose: input.purpose }),
      ]);
    });
    const list = await this.connections();
    return list.find(c => c.id === connectionId) ?? null;
  }

  // ---- Phase 3 (T20): Explicit Admin Message-Body Inspection Authorization & Append-Only Audit ----

  async getAdminPermission(adminUserId: string) {
    this.requireSite();
    const { rows: [row] } = await this.db.query<{
      admin_user_id: string; can_inspect_message_body: boolean; granted_by: string | null; reason: string | null; updated_at: Date;
    }>(
      `SELECT admin_user_id, can_inspect_message_body, granted_by, reason, updated_at
         FROM duplex_admin_permissions WHERE admin_user_id = $1`,
      [adminUserId],
    );
    return {
      adminUserId,
      canInspectMessageBody: Boolean(row?.can_inspect_message_body),
      grantedBy: row?.granted_by ?? null,
      reason: row?.reason ?? null,
      updatedAt: row?.updated_at?.toISOString() ?? null,
    };
  }

  async setAdminPermission(actorAdminId: string, targetAdminId: string, input: z.infer<typeof adminPermissionInputSchema>) {
    this.requireSite();
    return this.db.transaction(async client => {
      const { rows: [target] } = await client.query<{ id: string; role: string }>(
        'SELECT id, role FROM users WHERE id = $1 FOR SHARE',
        [targetAdminId],
      );
      if (!target || target.role !== 'ADMIN') {
        throw new ApiFailure(404, 'ADMIN_USER_NOT_FOUND', '目标管理员账号不存在');
      }
      const { rows: [before] } = await client.query<{ can_inspect_message_body: boolean }>(
        'SELECT can_inspect_message_body FROM duplex_admin_permissions WHERE admin_user_id = $1 FOR UPDATE',
        [targetAdminId],
      );
      await client.query(
        `INSERT INTO duplex_admin_permissions(admin_user_id, can_inspect_message_body, granted_by, reason, updated_at)
         VALUES($1, $2, $3, $4, now())
         ON CONFLICT(admin_user_id) DO UPDATE SET
           can_inspect_message_body = EXCLUDED.can_inspect_message_body,
           granted_by = EXCLUDED.granted_by,
           reason = EXCLUDED.reason,
           updated_at = now()`,
        [targetAdminId, input.canInspectMessageBody, actorAdminId, input.reason],
      );
      await client.query(
        `INSERT INTO admin_audit(actor_id, action, target_id, reason, before_data, after_data)
         VALUES($1, 'DUPLEX_ADMIN_BODY_PERMISSION', $2, $3, $4::jsonb, $5::jsonb)`,
        [
          actorAdminId, targetAdminId, input.reason,
          JSON.stringify({ canInspectMessageBody: Boolean(before?.can_inspect_message_body) }),
          JSON.stringify({ canInspectMessageBody: input.canInspectMessageBody }),
        ],
      );
      return { adminUserId: targetAdminId, canInspectMessageBody: input.canInspectMessageBody };
    });
  }

  async inspectMessageBody(adminId: string, input: z.infer<typeof adminInspectMessageSchema>) {
    this.requireSite();
    return this.db.transaction(async client => {
      const { rows: [perm] } = await client.query<{ can_inspect_message_body: boolean }>(
        'SELECT can_inspect_message_body FROM duplex_admin_permissions WHERE admin_user_id = $1 FOR SHARE',
        [adminId],
      );
      const authorized = Boolean(perm?.can_inspect_message_body);
      if (!authorized) {
        // Persist denied attempt OUTSIDE rolled-back tx so append-only audit log never loses failed access records.
        await this.db.query(
          `INSERT INTO duplex_admin_body_access_logs(admin_id, target_type, target_id, ticket_ref, reason, authorized)
           VALUES($1, $2, $3, $4, $5, false)`,
          [adminId, input.targetType, input.targetId, input.ticketRef, input.reason],
        );
        throw new ApiFailure(403, 'BODY_INSPECTION_NOT_AUTHORIZED', '当前管理员无短信正文排障查看权限，请先申请显式授权');
      }

      if (input.targetType === 'OUTBOUND_MESSAGE') {
        const { rows: [msg] } = await client.query<{
          id: string; lease_id: string | null; user_id: string; sender_number: string; recipient: string;
          content: string; mms_subject: string | null; attachments: unknown; media_urls: unknown; status: string; created_at: Date;
        }>(
          `SELECT id, lease_id, user_id, sender_number, recipient, content, mms_subject, attachments, media_urls, status, created_at
             FROM duplex_outbound_messages WHERE id = $1`,
          [input.targetId],
        );
        if (!msg) throw new ApiFailure(404, 'MESSAGE_NOT_FOUND', '目标出站消息不存在');
        await client.query(
          `INSERT INTO duplex_admin_body_access_logs(admin_id, target_type, target_id, lease_id, subject_user_id, ticket_ref, reason, authorized)
           VALUES($1, 'OUTBOUND_MESSAGE', $2, $3, $4, $5, $6, true)`,
          [adminId, msg.id, msg.lease_id, msg.user_id, input.ticketRef, input.reason],
        );
        await client.query(
          `INSERT INTO admin_audit(actor_id, action, target_id, reason, before_data, after_data)
           VALUES($1, 'DUPLEX_ADMIN_INSPECT_BODY', $2, $3, '{}'::jsonb, $4::jsonb)`,
          [adminId, msg.id, input.reason, JSON.stringify({ targetType: 'OUTBOUND_MESSAGE', ticketRef: input.ticketRef, leaseId: msg.lease_id, subjectUserId: msg.user_id })],
        );
        return {
          targetType: 'OUTBOUND_MESSAGE' as const,
          targetId: msg.id,
          leaseId: msg.lease_id,
          from: msg.sender_number,
          to: msg.recipient,
          content: msg.content,
          mmsSubject: msg.mms_subject,
          attachments: normalizeAttachments(msg.attachments),
          mediaUrls: normalizeUrls(msg.media_urls),
          status: msg.status,
          at: msg.created_at.toISOString(),
          ticketRef: input.ticketRef,
        };
      }

      const { rows: [inMsg] } = await client.query<{
        id: string; number_id: string; phone_number: string | null; sender: string; body: string; received_at: Date; lease_id: string | null; user_id: string | null;
      }>(
        `SELECT m.id, m.number_id, n.phone_number, m.sender, m.body, m.received_at, d.lease_id, l.user_id
           FROM ownline_messages m
           LEFT JOIN phone_numbers n ON n.id = m.number_id
           LEFT JOIN ownline_message_deliveries d ON d.message_id = m.id AND d.outcome = 'DELIVERED'
           LEFT JOIN ownline_leases l ON l.id = d.lease_id
          WHERE m.id = $1 LIMIT 1`,
        [input.targetId],
      );
      if (!inMsg) throw new ApiFailure(404, 'MESSAGE_NOT_FOUND', '目标入站消息不存在');
      await client.query(
        `INSERT INTO duplex_admin_body_access_logs(admin_id, target_type, target_id, lease_id, subject_user_id, ticket_ref, reason, authorized)
         VALUES($1, 'INBOUND_MESSAGE', $2, $3, $4, $5, $6, true)`,
        [adminId, inMsg.id, inMsg.lease_id, inMsg.user_id, input.ticketRef, input.reason],
      );
      await client.query(
        `INSERT INTO admin_audit(actor_id, action, target_id, reason, before_data, after_data)
         VALUES($1, 'DUPLEX_ADMIN_INSPECT_BODY', $2, $3, '{}'::jsonb, $4::jsonb)`,
        [adminId, inMsg.id, input.reason, JSON.stringify({ targetType: 'INBOUND_MESSAGE', ticketRef: input.ticketRef, leaseId: inMsg.lease_id, subjectUserId: inMsg.user_id })],
      );
      return {
        targetType: 'INBOUND_MESSAGE' as const,
        targetId: inMsg.id,
        leaseId: inMsg.lease_id,
        from: inMsg.sender,
        to: inMsg.phone_number ?? inMsg.number_id,
        content: inMsg.body,
        mmsSubject: null,
        attachments: [],
        mediaUrls: [],
        status: 'DELIVERED',
        at: inMsg.received_at.toISOString(),
        ticketRef: input.ticketRef,
      };
    });
  }

  async listBodyAccessLogs() {
    this.requireSite();
    const { rows } = await this.db.query<{
      id: string; admin_id: string; admin_email: string; target_type: string; target_id: string;
      lease_id: string | null; subject_user_id: string | null; ticket_ref: string; reason: string;
      authorized: boolean; created_at: Date;
    }>(
      `SELECT l.id, l.admin_id, u.email AS admin_email, l.target_type, l.target_id,
              l.lease_id, l.subject_user_id, l.ticket_ref, l.reason, l.authorized, l.created_at
         FROM duplex_admin_body_access_logs l
         JOIN users u ON u.id = l.admin_id
        ORDER BY l.created_at DESC LIMIT 200`,
    );
    return rows.map(r => ({
      id: r.id,
      adminId: r.admin_id,
      adminEmail: r.admin_email,
      targetType: r.target_type,
      targetId: r.target_id,
      leaseId: r.lease_id,
      subjectUserId: r.subject_user_id,
      ticketRef: r.ticket_ref,
      reason: r.reason,
      authorized: r.authorized,
      createdAt: r.created_at.toISOString(),
    }));
  }
}

const uuid = z.string().uuid();

@Controller('duplex/admin')
@UseGuards(SessionGuard, AdminGuard)
export class DuplexAdminController {
  constructor(private readonly admin: DuplexAdminService, private readonly voice: DuplexVoiceService) {}

  @Get('settings')
  async settings() { return { data: await this.admin.settings() }; }

  @Put('settings')
  async update(@Req() request: SessionRequest,
    @Body(new SchemaPipe(duplexAdminSettingsInputSchema)) input: DuplexAdminSettingsInput) {
    return { data: await this.admin.setSettings(request.user.id, input) };
  }

  @Get('stats')
  async stats() { return { data: await this.admin.stats() }; }

  @Get('outbound')
  async outbound(@Query(new SchemaPipe(duplexAdminOutboundQuerySchema)) query: DuplexAdminOutboundQuery) {
    return { data: await this.admin.outbound(query) };
  }

  @Post('sms/:id/retry')
  async retrySms(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Body(new SchemaPipe(duplexAdminSmsActionInputSchema)) input: DuplexAdminSmsActionInput) {
    return { data: await this.admin.retryOutbound(request.user.id, id, input) };
  }

  @Post('sms/:id/cancel')
  async cancelSms(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Body(new SchemaPipe(duplexAdminSmsActionInputSchema)) input: DuplexAdminSmsActionInput) {
    return { data: await this.admin.cancelOutbound(request.user.id, id, input) };
  }

  @Get('voice/numbers/:id')
  async voiceNumber(@Param('id', new SchemaPipe(uuid)) id: string) {
    return { data: await this.voice.adminNumberStatus(id) };
  }

  @Get('voice/users/:id')
  async voiceUser(@Param('id', new SchemaPipe(uuid)) id: string) {
    return { data: await this.voice.adminUserStatus(id) };
  }

  /** Force-revoke historical/pending SIP lease(s). Passing `leaseId` targets that exact lease while protecting live active VOICE buyers. */
  @Post('voice/numbers/:id/force-revoke')
  async forceRevokeVoice(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Body(new SchemaPipe(duplexAdminVoiceActionInputSchema)) input: DuplexAdminVoiceActionInput) {
    return { data: await this.voice.adminNumberAction(request.user.id, id, 'force-revoke', input) };
  }

  @Post('voice/numbers/:id/suspend')
  async suspendVoice(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Body(new SchemaPipe(duplexAdminVoiceActionInputSchema)) input: DuplexAdminVoiceActionInput) {
    return { data: await this.voice.adminNumberAction(request.user.id, id, 'suspend', input) };
  }

  @Post('voice/numbers/:id/resume')
  async resumeVoice(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Body(new SchemaPipe(duplexAdminVoiceActionInputSchema)) input: DuplexAdminVoiceActionInput) {
    return { data: await this.voice.adminNumberAction(request.user.id, id, 'resume', input) };
  }

  @Get('tiers')
  async tiers() { return { data: await this.admin.tiers() }; }

  @Put('tiers/:shopId')
  async setTiers(@Req() request: SessionRequest, @Param('shopId', new SchemaPipe(uuid)) shopId: string,
    @Body(new SchemaPipe(duplexAdminTiersInputSchema)) input: DuplexAdminTiersInput) {
    return { data: await this.admin.setTiers(request.user.id, shopId, input) };
  }

  @Get('connections')
  async connections() { return { data: { items: await this.admin.connections() } }; }

  @Put('connections/:id/purpose')
  async setConnectionPurpose(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Body(new SchemaPipe(connectionPurposeInputSchema)) input: z.infer<typeof connectionPurposeInputSchema>) {
    return { data: await this.admin.setConnectionPurpose(request.user.id, id, input) };
  }

  @Get('permissions/:adminId')
  async getPermission(@Param('adminId', new SchemaPipe(uuid)) adminId: string) {
    return { data: await this.admin.getAdminPermission(adminId) };
  }

  @Put('permissions/:adminId')
  async setPermission(
    @Req() request: SessionRequest,
    @Param('adminId', new SchemaPipe(uuid)) adminId: string,
    @Body(new SchemaPipe(adminPermissionInputSchema)) input: z.infer<typeof adminPermissionInputSchema>,
  ) {
    return { data: await this.admin.setAdminPermission(request.user.id, adminId, input) };
  }

  @Post('messages/inspect')
  async inspectMessage(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(adminInspectMessageSchema)) input: z.infer<typeof adminInspectMessageSchema>,
  ) {
    return { data: await this.admin.inspectMessageBody(request.user.id, input) };
  }

  @Get('body-access-logs')
  async bodyAccessLogs() {
    return { data: { items: await this.admin.listBodyAccessLogs() } };
  }
}
