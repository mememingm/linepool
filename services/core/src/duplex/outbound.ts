import { randomBytes, randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, Injectable, Optional, Param, Post, Query, Req, Res, UseGuards,
  type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  duplexMmsUploadInputSchema, duplexSendInputSchema, type DuplexMessageKind, type DuplexMmsAttachment,
  type DuplexMmsMediaType, type DuplexMmsUpload, type DuplexMmsUploadInput, type DuplexOutbound,
  type DuplexOutboundStatus, type DuplexSendInput, type DuplexThread, type DuplexThreadItem, type DuplexThreads,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { safeErrorDetails } from '../error-summary.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { PcHttpFailure, PcHttpProvider } from '../pc/http-provider.js';
import { idempotencyKey, type SqlClient } from '../ownline/commerce-common.js';
import { OwnlineAnalytics } from '../ownline/analytics.js';
import { includesCapability } from './capabilities.js';
import { yieldAutopilotToHumanOnManualSend } from './autopilot/worker.js';
import { DuplexUsimboxHostingService } from './usimbox-hosting.js';

/**
 * Duplex sending (DUPLEX-SEND-PLAN T4). A buyer sends from a number they lease while the lease is active, its tier
 * includes SEND and sending is switched on site-wide. The Worker submits to PinClode's application API with the row id
 * as Idempotency-Key and polls the task until it settles (the application API has no send-status webhook yet).
 * Conversations are grouped by the other party: inbound SMS by sender, outbound by recipient.
 */

type RawAttachment = {
  mediaId: string; fileName: string; contentType: string; bytes: number; downloadPath?: string; url?: string;
};

type OutboundRow = {
  id: string; lease_id: string; user_id: string; number_id: string; connection_id: string; sender_number: string;
  recipient: string; content: string; idempotency_key: string; status: DuplexOutboundStatus; provider_message_id: string | null;
  message_kind?: DuplexMessageKind; mms_subject?: string | null; media_type?: DuplexMmsMediaType | null;
  media_urls?: string[] | null; attachments?: RawAttachment[] | null;
  attempts: number; claim_token: string | null; checks: number; error_code: string | null; created_at: Date; updated_at: Date;
};

const US_PHONE = /^\+1[2-9]\d{2}[2-9]\d{6}$/;
/** CTIA standard US SMS opt-out / opt-in keywords (case-insensitive, trimmed). */
const STOP_KEYWORD = /^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT)$/i;
const START_KEYWORD = /^(START|UNSTOP|YES)$/i;
const OPT_KEYWORD_SQL = `UPPER(BTRIM(m.body)) IN ('STOP','STOPALL','UNSUBSCRIBE','CANCEL','END','QUIT','START','UNSTOP','YES')`;
const POLLED: DuplexOutboundStatus[] = ['QUEUED', 'SENDING', 'SENT'];
const MAX_ATTEMPTS = 3;
/** Poll schedule after acceptance: 2 s, 5 s, 15 s, then every 60 s, for at most 24 h. */
const POLL_SECONDS = [2, 5, 15, 60];
const MAX_ACTIVE_MMS_UPLOADS_PER_USER = 50;
const SAFE_MMS_MIME = new Set([
  'image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp',
  'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/aac', 'audio/amr',
  'video/mp4', 'video/quicktime', 'video/3gpp',
]);

function safeMediaContentType(raw: string | null | undefined): string {
  const base = (raw ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return SAFE_MMS_MIME.has(base) ? base : 'application/octet-stream';
}

function applySafeMediaHeaders(response: Response, contentType: string, cacheControl: string) {
  response.setHeader('Content-Type', safeMediaContentType(contentType));
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  response.setHeader('Content-Disposition', 'attachment');
  response.setHeader('Cache-Control', cacheControl);
}

function normalizeMediaUrls(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
}

function normalizeAttachments(value: unknown, inboundProxy?: { leaseId: string; messageId: string }): DuplexMmsAttachment[] {
  if (!Array.isArray(value)) return [];
  const out: DuplexMmsAttachment[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<RawAttachment>;
    if (typeof raw.mediaId !== 'string' || !raw.mediaId) continue;
    out.push({
      mediaId: raw.mediaId,
      fileName: typeof raw.fileName === 'string' ? raw.fileName : 'attachment',
      contentType: typeof raw.contentType === 'string' ? raw.contentType : 'application/octet-stream',
      bytes: typeof raw.bytes === 'number' && Number.isFinite(raw.bytes) ? Math.max(0, Math.round(raw.bytes)) : 0,
      ...(inboundProxy && typeof raw.downloadPath === 'string' && raw.downloadPath.startsWith('/')
        ? { url: `/api/duplex/leases/${inboundProxy.leaseId}/messages/${inboundProxy.messageId}/media/${encodeURIComponent(raw.mediaId)}` }
        : (typeof raw.url === 'string' ? { url: raw.url } : {})),
    });
  }
  return out;
}

function outboundView(row: OutboundRow): DuplexOutbound {
  const kind: DuplexMessageKind = row.message_kind === 'MMS' ? 'MMS' : 'SMS';
  const mediaUrls = normalizeMediaUrls(row.media_urls);
  const attachments = normalizeAttachments(row.attachments);
  return {
    id: row.id, leaseId: row.lease_id, to: row.recipient, content: row.content, status: row.status,
    ...(kind === 'MMS' ? {
      messageKind: kind,
      subject: row.mms_subject ?? null,
      mediaType: row.media_type ?? 'image_text',
      mediaUrls,
      attachments,
    } : {}),
    errorCode: row.error_code, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}

/** Normalizes carrier 10/11-digit US senders (e.g. `12062259703`) to E.164 (`+12062259703`) so inbound merges with outbound and stays replyable. */
const NORMALIZED_SENDER_SQL = `(CASE
  WHEN BTRIM(m.sender) ~ '^1[2-9][0-9]{2}[2-9][0-9]{6}$' THEN '+' || BTRIM(m.sender)
  WHEN BTRIM(m.sender) ~ '^[2-9][0-9]{2}[2-9][0-9]{6}$' THEN '+1' || BTRIM(m.sender)
  ELSE BTRIM(m.sender)
END)`;

/** Same visibility rule as the OwnLine inbox: delivered to this lease, inside one of this buyer's own paid periods. */
const visibleInbound = `EXISTS(SELECT 1 FROM ownline_message_deliveries d
  JOIN ownline_lease_periods p ON p.lease_id=d.lease_id
  WHERE d.message_id=m.id AND d.outcome='DELIVERED' AND d.lease_id=l.id AND d.number_id=m.number_id
    AND p.number_id=m.number_id AND p.user_id=l.user_id AND d.occurred_at>=p.starts_at AND d.occurred_at<p.ends_at)`;

@Injectable()
export class DuplexOutboundService {
  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    @Optional() private readonly analytics?: OwnlineAnalytics,
    @Optional() private readonly pc?: PcHttpProvider,
    @Optional() private readonly hosting?: DuplexUsimboxHostingService,
  ) {}

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  async sendEnabled(client: SqlClient = this.db) {
    const { rows: [row] } = await client.query<{ send_enabled: boolean }>('SELECT send_enabled FROM duplex_site_settings WHERE id=1');
    return row?.send_enabled === true;
  }

  private async lease(client: SqlClient, userId: string, leaseId: string, lock = false) {
    const { rows: [lease] } = await client.query<{
      id: string; number_id: string; phone_number: string; connection_id: string;
      capability_tier: string; lease_source: string; is_hosted_claim: boolean;
      active: boolean; source_missing: boolean; resource_status: string;
      pc_mms_supported: boolean | null;
      team_suspended: boolean; member_disabled: boolean;
      hosting_claim_id: string | null;
      hosting_active: boolean;
      hosting_mms_purchased: boolean;
      hosting_mms_status: string | null;
      hosting_mms_reason: string | null;
      hosting_snapshot_stale: boolean;
      hosting_mms_active: boolean;
    }>(
      `SELECT l.id,l.number_id,n.phone_number,n.upstream_account_id AS connection_id,l.capability_tier,l.lease_source,
        (l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AS is_hosted_claim,
        (l.status='ACTIVE' AND l.expires_at>now()) AS active, n.source_missing, n.resource_status,
        n.pc_mms_supported,
        (l.lease_source='TEAM_ASSIGN' AND (
          (l.assigned_by_agent_id IS NOT NULL AND COALESCE(ts.enabled,true)=false)
          OR (l.official_team_id IS NOT NULL AND COALESCE(ot.status,'SUSPENDED')<>'ACTIVE')
        )) AS team_suspended,
        (l.lease_source='TEAM_ASSIGN' AND (
          (l.assigned_by_agent_id IS NOT NULL AND COALESCE(tm.member_status,'DISABLED')<>'ACTIVE')
          OR (l.official_team_id IS NOT NULL AND COALESCE(otm.member_status,'DISABLED')<>'ACTIVE')
        )) AS member_disabled,
        h.id AS hosting_claim_id,
        ((l.lease_source<>'USIMBOX_HOSTING' AND l.hosting_claim_id IS NULL) OR (
          h.id IS NOT NULL AND h.status='DELIVERED'
          AND ((l.lease_source='USIMBOX_HOSTING' AND h.user_id=l.user_id AND h.team_id IS NULL)
            OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.team_id=l.official_team_id))
          AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
        )) AS hosting_active,
        COALESCE(h.mms_purchased AND COALESCE(h.mms_paid_until, h.paid_until) > now(), false) AS hosting_mms_purchased,
        h.native_mms_status AS hosting_mms_status,
        h.native_mms_reason AS hosting_mms_reason,
        ((l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND h.id IS NOT NULL AND h.native_valid_until IS NOT NULL AND h.native_valid_until<=now()) AS hosting_snapshot_stale,
        ((l.lease_source<>'USIMBOX_HOSTING' AND l.hosting_claim_id IS NULL) OR (
          h.id IS NOT NULL AND h.status='DELIVERED'
          AND ((l.lease_source='USIMBOX_HOSTING' AND h.user_id=l.user_id AND h.team_id IS NULL)
            OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.team_id=l.official_team_id))
          AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
          AND h.mms_purchased AND COALESCE(h.mms_paid_until, h.paid_until)>now()
          AND h.native_mms_status='SUPPORTED' AND n.pc_mms_supported=true
          AND (h.native_valid_until IS NULL OR h.native_valid_until>now())
        )) AS hosting_mms_active
        FROM ownline_leases l
        JOIN phone_numbers n ON n.id=l.number_id
        LEFT JOIN duplex_team_settings ts ON ts.agent_id=l.assigned_by_agent_id
        LEFT JOIN duplex_team_members tm ON tm.user_id=l.user_id AND tm.agent_id=l.assigned_by_agent_id
        LEFT JOIN duplex_official_teams ot ON ot.id=l.official_team_id
        LEFT JOIN duplex_official_team_members otm ON otm.user_id=l.user_id AND otm.team_id=l.official_team_id
        LEFT JOIN duplex_usimbox_hosting_claims h ON (l.lease_source='USIMBOX_HOSTING' AND h.lease_id=l.id) OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.id=l.hosting_claim_id)
        WHERE l.id=$1 AND l.user_id=$2${lock ? ' FOR UPDATE OF l' : ''}`,
      [leaseId, userId]);
    if (!lease) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    return lease;
  }

  private assertHostedMmsAllowed(lease: {
    hosting_mms_purchased: boolean;
    pc_mms_supported: boolean | null;
    hosting_snapshot_stale: boolean;
    hosting_mms_status: string | null;
    hosting_mms_reason: string | null;
    hosting_mms_active: boolean;
  }) {
    if (!lease.hosting_mms_purchased) {
      throw new ApiFailure(403, 'CAPABILITY_REQUIRED', 'Hosted line does not include the MMS add-on');
    }
    if (lease.pc_mms_supported !== true) {
      throw new ApiFailure(409, 'UPSTREAM_SLOT_MMS_UNSUPPORTED', 'This cloud hosting slot does not support MMS');
    }
    if (lease.hosting_snapshot_stale || lease.hosting_mms_status === 'UNKNOWN') {
      throw new ApiFailure(409, 'NATIVE_CAPABILITY_UNKNOWN', 'Unable to verify native MMS eligibility right now; please retry shortly');
    }
    if (lease.hosting_mms_status !== 'SUPPORTED') {
      if (lease.hosting_mms_reason === 'US_DATA_EXHAUSTED') {
        throw new ApiFailure(409, 'NATIVE_DATA_PLAN_REQUIRED_FOR_MMS', 'US local data is exhausted; renew your US data plan on USIMBox to resume MMS');
      }
      throw new ApiFailure(409, 'NATIVE_PLAN_MMS_UNSUPPORTED', 'Current USIMBox native plan does not support MMS');
    }
    if (!lease.hosting_mms_active) {
      throw new ApiFailure(409, 'HOSTING_MMS_UNAVAILABLE', 'Hosted MMS is currently unavailable');
    }
  }

  /** Whether this lease may send right now (tier + active + hosting/team active + upstream online + site switch). */
  private async canSend(client: SqlClient, lease: {
    capability_tier: string; lease_source: string; is_hosted_claim: boolean; active: boolean; source_missing: boolean; resource_status: string;
    team_suspended: boolean; member_disabled: boolean; hosting_active: boolean;
  }) {
    return lease.active && lease.hosting_active && !lease.team_suspended && !lease.member_disabled
      && !lease.source_missing && lease.resource_status === 'ONLINE'
      && (!lease.is_hosted_claim || lease.capability_tier === 'SEND')
      && includesCapability(lease.capability_tier, 'SEND') && await this.sendEnabled(client);
  }

  /** True when the recipient's latest opt-out/opt-in keyword on this lease is a STOP keyword. */
  private async isOptedOut(client: SqlClient, userId: string, leaseId: string, peer: string) {
    const { rows: [latest] } = await client.query<{ body: string }>(`
      SELECT m.body FROM ownline_leases l JOIN ownline_messages m ON m.number_id=l.number_id
      WHERE l.id=$1 AND l.user_id=$2 AND ${NORMALIZED_SENDER_SQL}=$3 AND ${visibleInbound} AND ${OPT_KEYWORD_SQL}
      ORDER BY m.received_at DESC,m.id DESC LIMIT 1`, [leaseId, userId, peer]);
    if (!latest) return false;
    const text = latest.body.trim();
    return STOP_KEYWORD.test(text) && !START_KEYWORD.test(text);
  }

  async send(userId: string, leaseId: string, input: DuplexSendInput, key: string): Promise<DuplexOutbound> {
    this.requireSite();
    const mediaUrls = input.mediaUrls ?? [];
    const kind: DuplexMessageKind = input.messageKind === 'MMS' || mediaUrls.length > 0 ? 'MMS' : 'SMS';
    const subject = kind === 'MMS' && input.subject ? input.subject.trim() : null;
    const mediaType: DuplexMmsMediaType | null = kind === 'MMS' ? (input.mediaType ?? 'image_text') : null;
    const mediaUrlsJson = JSON.stringify(mediaUrls);
    if (kind === 'MMS') {
      const pre = await this.lease(this.db, userId, leaseId);
      if (pre.is_hosted_claim && pre.hosting_claim_id && pre.hosting_mms_purchased
        && (pre.hosting_snapshot_stale || pre.hosting_mms_status === 'UNKNOWN')) {
        await this.hosting?.refreshClaimById(pre.hosting_claim_id);
      }
    }
    const committed = await this.db.transaction(async client => {
      const { rows: [user] } = await client.query<{ auth_kind: string; account_status: string }>(
        'SELECT auth_kind,account_status FROM users WHERE id=$1 FOR UPDATE', [userId]);
      if (!user || user.auth_kind !== 'LOCAL') throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active local account is required');
      if (user.account_status !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', 'Account is not active');
      const { rows: [existing] } = await client.query<OutboundRow & { same: boolean }>(
        `SELECT *,(lease_id=$3 AND recipient=$4 AND content=$5 AND message_kind=$6 AND media_urls=$7::jsonb
          AND mms_subject IS NOT DISTINCT FROM $8::text AND media_type IS NOT DISTINCT FROM $9::text) AS same
          FROM duplex_outbound_messages WHERE user_id=$1 AND idempotency_key=$2`,
        [userId, key, leaseId, input.to, input.content, kind, mediaUrlsJson, subject, mediaType]);
      if (existing) {
        if (!existing.same) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was used for a different message');
        return { view: outboundView(existing), created: false };
      }
      const lease = await this.lease(client, userId, leaseId, true);
      if (lease.team_suspended) throw new ApiFailure(403, 'TEAM_SUSPENDED', 'Your team workspace is currently suspended');
      if (lease.member_disabled) throw new ApiFailure(403, 'MEMBER_DISABLED', 'Your team member access is not active');
      if (!lease.active) throw new ApiFailure(409, 'LEASE_NOT_ACTIVE', 'This number is not in a paid period');
      if (!lease.hosting_active) {
        throw new ApiFailure(409, 'HOSTING_NOT_ACTIVE', 'This hosted line is expired, native plan ended, or releasing');
      }
      if (lease.source_missing || lease.resource_status !== 'ONLINE') {
        throw new ApiFailure(409, 'NUMBER_UPSTREAM_UNAVAILABLE', 'This number is currently offline or unavailable on the carrier');
      }
      if (lease.is_hosted_claim) {
        if (lease.capability_tier !== 'SEND') {
          throw new ApiFailure(403, 'CAPABILITY_REQUIRED', 'Hosted line base tier is invalid');
        }
        if (kind === 'MMS') {
          this.assertHostedMmsAllowed(lease);
        }
      } else {
        const requiredCap = kind === 'MMS' ? (mediaType === 'audio' ? 'MMS_VOICE' : 'MMS') : 'SEND';
        if (!includesCapability(lease.capability_tier, requiredCap)) {
          throw new ApiFailure(403, 'CAPABILITY_REQUIRED', requiredCap === 'MMS_VOICE'
            ? 'This number\'s plan does not include MMS voice messages'
            : requiredCap === 'MMS'
              ? 'This number\'s plan does not include MMS'
              : 'This number\'s plan does not include sending');
        }
      }
      if (!await this.sendEnabled(client)) throw new ApiFailure(503, 'SEND_DISABLED', 'Sending is temporarily unavailable');
      if (input.to === lease.phone_number) throw new ApiFailure(400, 'VALIDATION_ERROR', 'Cannot send to the same number');
      if (kind === 'MMS' && mediaUrls.length > 0) {
        const expectedOrigin = new URL((this.environment.values.OWNLINE_PUBLIC_BASE_URL ?? this.environment.values.WEB_ORIGIN).replace(/\/+$/, '')).origin;
        const tokens: string[] = [];
        for (const rawUrl of mediaUrls) {
          let parsed: URL;
          try { parsed = new URL(rawUrl); } catch { throw new ApiFailure(400, 'MMS_MEDIA_URL_INVALID', 'Invalid MMS media URL'); }
          const match = /^\/api\/duplex\/public\/mms-media\/([A-Za-z0-9_-]{24,128})$/.exec(parsed.pathname);
          if (parsed.origin !== expectedOrigin || !match) {
            throw new ApiFailure(400, 'MMS_MEDIA_URL_INVALID', 'MMS media URL must belong to an uploaded attachment');
          }
          tokens.push(match[1]!);
        }
        const uniqueTokens = [...new Set(tokens)];
        const { rows: owned } = await client.query<{ token: string }>(
          `SELECT token FROM duplex_mms_media WHERE user_id=$1 AND lease_id=$2 AND token=ANY($3::text[]) AND expires_at>now()`,
          [userId, lease.id, uniqueTokens],
        );
        if (owned.length !== uniqueTokens.length) {
          throw new ApiFailure(400, 'MMS_MEDIA_URL_INVALID', 'MMS attachment not found or expired');
        }
      }
      if (await this.isOptedOut(client, userId, lease.id, input.to)) {
        throw new ApiFailure(409, 'RECIPIENT_OPTED_OUT', 'Recipient opted out with STOP');
      }
      const { rows: [row] } = await client.query<OutboundRow>(`INSERT INTO duplex_outbound_messages(lease_id,user_id,number_id,
          connection_id,sender_number,recipient,content,idempotency_key,message_kind,mms_subject,media_type,media_urls)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) RETURNING *`,
      [lease.id, userId, lease.number_id, lease.connection_id, lease.phone_number, input.to, input.content, key,
        kind, subject, mediaType, mediaUrlsJson]);
      await yieldAutopilotToHumanOnManualSend(client, { leaseId: lease.id, peer: input.to, idempotencyKey: key });
      return { view: outboundView(row!), created: true };
    });
    if (committed.created) {
      try {
        await this.analytics?.record('outbound_sms', userId, { lease_id: leaseId, kind }, {
          key: committed.view.id,
          origin: { event: ['rent_success', 'trial_claim'], key: leaseId },
        });
      } catch {
        // Never allow analytics failures to affect outbound messaging.
      }
    }
    return committed.view;
  }

  /** Stores an outbound MMS attachment briefly and returns a public URL that PinClode can fetch asynchronously. */
  async uploadMmsMedia(userId: string, leaseId: string, input: DuplexMmsUploadInput): Promise<DuplexMmsUpload> {
    this.requireSite();
    const { rows: [user] } = await this.db.query<{ auth_kind: string; account_status: string }>(
      'SELECT auth_kind,account_status FROM users WHERE id=$1', [userId]);
    if (!user || user.auth_kind !== 'LOCAL') throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active local account is required');
    if (user.account_status !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', 'Account is not active');
    let lease = await this.lease(this.db, userId, leaseId);
    if (lease.is_hosted_claim && lease.hosting_claim_id && lease.hosting_mms_purchased
      && (lease.hosting_snapshot_stale || lease.hosting_mms_status === 'UNKNOWN')) {
      if (await this.hosting?.refreshClaimById(lease.hosting_claim_id)) {
        lease = await this.lease(this.db, userId, leaseId);
      }
    }
    if (lease.team_suspended) throw new ApiFailure(403, 'TEAM_SUSPENDED', 'Your team workspace is currently suspended');
    if (lease.member_disabled) throw new ApiFailure(403, 'MEMBER_DISABLED', 'Your team member access is not active');
    if (!lease.active) throw new ApiFailure(409, 'LEASE_NOT_ACTIVE', 'This number is not in a paid period');
    if (!lease.hosting_active) {
      throw new ApiFailure(409, 'HOSTING_NOT_ACTIVE', 'This hosted line is expired, native plan ended, or releasing');
    }
    if (lease.source_missing || lease.resource_status !== 'ONLINE') {
      throw new ApiFailure(409, 'NUMBER_UPSTREAM_UNAVAILABLE', 'This number is currently offline or unavailable on the carrier');
    }
    const safeType = safeMediaContentType(input.contentType);
    if (safeType === 'application/octet-stream') {
      throw new ApiFailure(400, 'MMS_MEDIA_TYPE_UNSUPPORTED', 'Unsupported MMS media content type');
    }
    if (lease.is_hosted_claim) {
      this.assertHostedMmsAllowed(lease);
    } else {
      const requiredCap = safeType.startsWith('audio/') ? 'MMS_VOICE' : 'MMS';
      if (!includesCapability(lease.capability_tier, requiredCap)) {
        throw new ApiFailure(403, 'CAPABILITY_REQUIRED', requiredCap === 'MMS_VOICE'
          ? 'This number\'s plan does not include MMS voice messages'
          : 'This number\'s plan does not include MMS');
      }
    }
    if (!await this.sendEnabled(this.db)) throw new ApiFailure(503, 'SEND_DISABLED', 'Sending is temporarily unavailable');
    const { rows: [quota] } = await this.db.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM duplex_mms_media WHERE user_id=$1 AND expires_at>now()', [userId]);
    if ((quota?.count ?? 0) >= MAX_ACTIVE_MMS_UPLOADS_PER_USER) {
      throw new ApiFailure(429, 'MMS_MEDIA_QUOTA_EXCEEDED', 'Too many pending MMS attachments; try again later');
    }
    const stripped = input.dataBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
    const bytes = Buffer.from(stripped, 'base64');
    if (bytes.byteLength < 1 || bytes.byteLength > 5 * 1024 * 1024) {
      throw new ApiFailure(400, 'MMS_MEDIA_SIZE_INVALID', 'MMS attachment must be between 1 byte and 5 MB');
    }
    const token = randomBytes(24).toString('base64url');
    const safeName = input.fileName.replace(/[^\w.\-\u4e00-\u9fff ]/g, '_').slice(0, 180) || 'photo.jpg';
    const { rows: [row] } = await this.db.query<{ id: string }>(
      `INSERT INTO duplex_mms_media(user_id,lease_id,token,file_name,content_type,byte_size,data)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [userId, lease.id, token, safeName, safeType, bytes.byteLength, bytes],
    );
    const origin = (this.environment.values.OWNLINE_PUBLIC_BASE_URL ?? this.environment.values.WEB_ORIGIN).replace(/\/+$/, '');
    return {
      id: row!.id,
      token,
      url: `${origin}/api/duplex/public/mms-media/${token}`,
      fileName: safeName,
      contentType: safeType,
      bytes: bytes.byteLength,
    };
  }

  /** Public read-only fetch for outbound MMS media (PinClode pulls mediaUrls asynchronously). */
  async publicMmsMedia(token: string): Promise<{ bytes: Buffer; contentType: string; fileName: string }> {
    this.requireSite();
    if (!/^[A-Za-z0-9_-]{24,128}$/.test(token)) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const { rows: [row] } = await this.db.query<{ data: Buffer; content_type: string; file_name: string }>(
      `SELECT data,content_type,file_name FROM duplex_mms_media WHERE token=$1 AND expires_at>now()`,
      [token],
    );
    if (!row) throw new ApiFailure(404, 'NOT_FOUND', 'Media not found or expired');
    return { bytes: row.data, contentType: row.content_type, fileName: row.file_name };
  }

  /** Owner-scoped read of uploaded outbound MMS media for authenticated buyer features (e.g. AI vision). */
  async ownedMmsMedia(userId: string, leaseId: string, token: string): Promise<{ bytes: Buffer; contentType: string; fileName: string }> {
    this.requireSite();
    if (!/^[A-Za-z0-9_-]{24,128}$/.test(token)) throw new ApiFailure(404, 'MMS_MEDIA_NOT_FOUND', 'Media not found or expired');
    const { rows: [row] } = await this.db.query<{ data: Buffer; content_type: string; file_name: string }>(
      `SELECT data,content_type,file_name FROM duplex_mms_media WHERE token=$1 AND user_id=$2 AND lease_id=$3 AND expires_at>now()`,
      [token, userId, leaseId],
    );
    if (!row) throw new ApiFailure(404, 'MMS_MEDIA_NOT_FOUND', 'Media not found or expired');
    return { bytes: row.data, contentType: row.content_type, fileName: row.file_name };
  }

  /** Authenticated proxy download for inbound MMS media received via PinClode webhook. */
  async downloadInboundMmsMedia(userId: string, leaseId: string, messageId: string, mediaId: string): Promise<{ bytes: Buffer; contentType: string; fileName: string }> {
    this.requireSite();
    const { rows: [row] } = await this.db.query<{ attachments: RawAttachment[] | null; access_token: string | null }>(
      `SELECT m.attachments,
          CASE WHEN a.status='ACTIVE' AND a.auth_status='ACTIVE' AND a.access_expires_at>now()+interval '30 seconds'
            THEN a.access_token ELSE NULL END AS access_token
        FROM ownline_leases l
        JOIN phone_numbers n ON n.id=l.number_id
        JOIN upstream_accounts a ON a.id=n.upstream_account_id AND a.storefront_id='duplex'
        JOIN ownline_messages m ON m.number_id=l.number_id
        WHERE l.id=$1 AND l.user_id=$2 AND m.id=$3 AND ${visibleInbound}
        LIMIT 1`,
      [leaseId, userId, messageId],
    );
    if (!row) throw new ApiFailure(404, 'MMS_MEDIA_NOT_FOUND', 'Attachment not found');
    const att = (Array.isArray(row.attachments) ? row.attachments : []).find(a => a && a.mediaId === mediaId);
    if (!att || typeof att.downloadPath !== 'string' || !att.downloadPath.startsWith('/') || att.downloadPath.startsWith('//') || att.downloadPath.includes('\\') || att.downloadPath.includes('..')) {
      throw new ApiFailure(404, 'MMS_MEDIA_NOT_FOUND', 'Attachment not found');
    }
    if (!row.access_token || !this.pc) throw new ApiFailure(503, 'PC_CONNECTION_UNAVAILABLE', 'Carrier connection temporarily unavailable');
    let downloaded: { bytes: Buffer; contentType: string };
    try {
      downloaded = await this.pc.downloadMmsMedia(row.access_token, att.downloadPath);
    } catch (error) {
      if (error instanceof PcHttpFailure) {
        if (error.status === 404) throw new ApiFailure(404, 'MMS_MEDIA_NOT_FOUND', 'Attachment no longer available');
        throw new ApiFailure(502, 'PC_MMS_DOWNLOAD_FAILED', 'Carrier attachment download failed');
      }
      throw new ApiFailure(503, 'PC_CONNECTION_UNAVAILABLE', 'Carrier connection temporarily unavailable');
    }
    return {
      bytes: downloaded.bytes,
      contentType: safeMediaContentType(att.contentType || downloaded.contentType),
      fileName: att.fileName || 'attachment',
    };
  }

  async threads(userId: string, leaseId: string, rawLimit = 200): Promise<DuplexThreads> {
    this.requireSite();
    const lease = await this.lease(this.db, userId, leaseId);
    const retentionDays = this.environment.values.OWNLINE_SMS_RETENTION_DAYS;
    const limit = Math.min(1000, Math.max(1, Math.trunc(Number.isFinite(rawLimit) ? rawLimit : 200)));
    const [{ rows }, canSend] = await Promise.all([
      this.db.query<{
        peer: string; last_at: Date; last_direction: 'IN' | 'OUT'; last_text: string; unread: number;
        last_status: DuplexOutboundStatus | null; last_error_code: string | null; stopped: boolean;
      }>(`
        WITH l AS (SELECT * FROM ownline_leases WHERE id=$1 AND user_id=$2),
        items AS MATERIALIZED (
          SELECT ${NORMALIZED_SENDER_SQL} AS peer,m.received_at AS at,'IN' AS direction,
            CASE WHEN m.received_at + ($3::int * interval '24 hours') > now()
              THEN CASE WHEN m.body = '' AND m.message_kind = 'MMS' THEN '[MMS]' ELSE m.body END
              ELSE '' END AS text,
            (r.message_id IS NULL)::int AS unread,NULL::text AS status,NULL::text AS error_code,
            CASE WHEN ${OPT_KEYWORD_SQL} THEN UPPER(BTRIM(m.body)) ELSE NULL END AS opt_kw
          FROM l JOIN ownline_messages m ON m.number_id=l.number_id
          LEFT JOIN ownline_message_reads r ON r.message_id=m.id AND r.user_id=l.user_id
          WHERE ${visibleInbound}
          UNION ALL
          SELECT o.recipient,o.created_at,'OUT',
            CASE WHEN o.content = '' AND o.message_kind = 'MMS' THEN '[MMS]' ELSE o.content END,
            0,o.status,o.error_code,NULL::text
          FROM duplex_outbound_messages o JOIN l ON o.lease_id=l.id
        ),
        latest AS (
          SELECT DISTINCT ON (peer) peer,at AS last_at,direction AS last_direction,
            text AS last_text,status AS last_status,error_code AS last_error_code
          FROM items ORDER BY peer,at DESC
        ),
        top_peers AS (
          SELECT * FROM latest ORDER BY last_at DESC LIMIT $4
        ),
        unread_counts AS (
          SELECT peer,sum(unread)::int AS unread
          FROM items WHERE unread > 0 GROUP BY peer
        ),
        latest_opt AS (
          SELECT DISTINCT ON (peer) peer,opt_kw
          FROM items WHERE opt_kw IS NOT NULL ORDER BY peer,at DESC
        )
        SELECT t.peer,t.last_at,COALESCE(u.unread,0) AS unread,
          t.last_direction,t.last_text,t.last_status,t.last_error_code,
          COALESCE(o.opt_kw IN ('STOP','STOPALL','UNSUBSCRIBE','CANCEL','END','QUIT'), false) AS stopped
        FROM top_peers t
        LEFT JOIN unread_counts u ON u.peer=t.peer
        LEFT JOIN latest_opt o ON o.peer=t.peer
        ORDER BY t.last_at DESC`, [leaseId, userId, retentionDays, limit]),
      this.canSend(this.db, lease),
    ]);
    return {
      canSend,
      threads: rows.map(row => ({
        peer: row.peer,
        lastAt: row.last_at.toISOString(),
        lastDirection: row.last_direction,
        lastText: row.last_text,
        unread: row.unread,
        canReply: US_PHONE.test(row.peer),
        lastStatus: row.last_status,
        lastErrorCode: row.last_error_code,
        stopped: row.stopped,
      })),
    };
  }

  async thread(userId: string, leaseId: string, peer: string): Promise<DuplexThread> {
    this.requireSite();
    const lease = await this.lease(this.db, userId, leaseId);
    const retentionDays = this.environment.values.OWNLINE_SMS_RETENTION_DAYS;
    const [{ rows }, stopped, canSend] = await Promise.all([
      this.db.query<{
        id: string; direction: 'IN' | 'OUT'; text: string; at: Date; read_at: Date | null;
        status: DuplexOutboundStatus | null; error_code: string | null;
        message_kind: DuplexMessageKind | null; mms_subject: string | null; media_type: DuplexMmsMediaType | null;
        media_urls: string[] | null; attachments: RawAttachment[] | null;
      }>(`
        WITH l AS (SELECT * FROM ownline_leases WHERE id=$1 AND user_id=$2)
        SELECT * FROM (
          SELECT m.id,'IN' AS direction,
            CASE WHEN m.received_at + ($4::int * interval '24 hours') > now() THEN m.body ELSE '' END AS text,
            m.received_at AS at,r.read_at,NULL::text AS status,NULL::text AS error_code,
            m.message_kind,m.mms_subject,m.media_type,'[]'::jsonb AS media_urls,m.attachments
          FROM l JOIN ownline_messages m ON m.number_id=l.number_id
          LEFT JOIN ownline_message_reads r ON r.message_id=m.id AND r.user_id=l.user_id
          WHERE ${NORMALIZED_SENDER_SQL}=$3 AND ${visibleInbound}
          UNION ALL
          SELECT o.id,'OUT',o.content,o.created_at,NULL::timestamptz,o.status,o.error_code,
            o.message_kind,o.mms_subject,o.media_type,o.media_urls,o.attachments
          FROM duplex_outbound_messages o JOIN l ON o.lease_id=l.id
          WHERE o.recipient=$3
        ) items ORDER BY at DESC,id LIMIT 200`, [leaseId, userId, peer, retentionDays]),
      this.isOptedOut(this.db, userId, leaseId, peer),
      this.canSend(this.db, lease),
    ]);
    const items: DuplexThreadItem[] = rows.reverse().map(row => {
      const kind: DuplexMessageKind = row.message_kind === 'MMS' ? 'MMS' : 'SMS';
      return {
        id: row.id,
        direction: row.direction,
        text: row.text,
        at: row.at.toISOString(),
        ...(kind === 'MMS' ? {
          messageKind: kind,
          subject: row.mms_subject ?? null,
          mediaType: row.media_type ?? 'image_text',
          mediaUrls: normalizeMediaUrls(row.media_urls),
          attachments: normalizeAttachments(row.attachments, row.direction === 'IN' ? { leaseId, messageId: row.id } : undefined),
        } : {}),
        readAt: row.read_at?.toISOString() ?? null,
        status: row.status,
        errorCode: row.error_code,
      };
    });
    return { peer, canReply: US_PHONE.test(peer), canSend, stopped, items };
  }

}

/** Worker side: submit pending rows and poll accepted ones. */
@Injectable()
export class DuplexSendWorker implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(private readonly db: Database, private readonly environment: Environment, private readonly pc: PcHttpProvider) {}
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  onApplicationBootstrap() {
    if (!this.environment.isWorker || this.environment.siteId !== 'duplex') return;
    const tick = () => {
      if (this.running) return;
      this.running = this.sweep().catch(error => console.error('Duplex send sweep failed', safeErrorDetails(error)))
        .finally(() => { this.running = undefined; });
    };
    this.timer = setInterval(tick, 2000); this.timer.unref(); tick();
  }
  async onModuleDestroy() { clearInterval(this.timer); await this.running; }

  async sweep() {
    // Accepted tasks that never settled within a day stop being polled; QUEUED/SENDING become UNCERTAIN
    // (checks >= 1 lets an admin retry on a >24h UNCERTAIN row run one fresh carrier lookup before timing out again).
    await this.db.query(`UPDATE duplex_outbound_messages SET status='UNCERTAIN',error_code='PC_STATUS_TIMEOUT',updated_at=now()
      WHERE status IN ('QUEUED','SENDING') AND checks>=1 AND created_at<now()-interval '24 hours'`);
    // A claim left by a crashed worker: the submission outcome is unknown, retry with the same Idempotency-Key.
    await this.db.query(`UPDATE duplex_outbound_messages SET status='PENDING',claim_token=NULL,claim_deadline=NULL,
      error_code='SUBMIT_CLAIM_EXPIRED',updated_at=now() WHERE status='SUBMITTING' AND claim_deadline<now()`);
    const { rows } = await this.db.query<{ id: string }>(`SELECT id FROM duplex_outbound_messages
      WHERE next_check_at<=now() AND (status='PENDING' OR (status IN ('QUEUED','SENDING','SENT') AND (checks=0 OR created_at>now()-interval '24 hours')))
      ORDER BY next_check_at,id LIMIT 25`);
    for (const { id } of rows) {
      try { await this.process(id); }
      catch (error) { console.error('Duplex send failed', { outboundId: id, ...safeErrorDetails(error) }); }
    }
  }

  /** The number's PinClode connection token; null while the connection is not usable (PcWorker owns refresh). */
  private async token(connectionId: string) {
    const { rows: [row] } = await this.db.query<{ access_token: string }>(`SELECT access_token FROM upstream_accounts
      WHERE id=$1 AND storefront_id='duplex' AND provider='pingcode' AND status='ACTIVE' AND auth_status='ACTIVE'
        AND access_token IS NOT NULL AND access_token<>'' AND access_expires_at>now()+interval '30 seconds'
        AND refresh_claim_id IS NULL`, [connectionId]);
    return row?.access_token ?? null;
  }

  private async process(id: string) {
    const { rows: [row] } = await this.db.query<OutboundRow>('SELECT * FROM duplex_outbound_messages WHERE id=$1', [id]);
    if (!row) return;
    if (row.status === 'PENDING') return this.submit(row);
    if (row.provider_message_id && POLLED.includes(row.status)) return this.poll(row);
  }

  private async submit(row: OutboundRow) {
    const claim = randomUUID();
    // Evaluate eligibility even when the carrier is offline. Claim and STOP check share one snapshot.
    const claimed = await this.db.transaction(async client => {
      // A separate statement after the lock sees any release that committed while waiting.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`duplex-send:${row.lease_id}`]);
      const { rows: [locked] } = await client.query<OutboundRow & { token: string }>(`WITH eligible AS (
      SELECT o.id, o.attempts,
        CASE WHEN l.lease_source='TEAM_ASSIGN' AND (
            (l.assigned_by_agent_id IS NOT NULL AND COALESCE(ts.enabled,true)=false)
            OR (l.official_team_id IS NOT NULL AND COALESCE(ot.status,'SUSPENDED')<>'ACTIVE')
          ) THEN 'TEAM_SUSPENDED'
          WHEN l.lease_source='TEAM_ASSIGN' AND (
            (l.assigned_by_agent_id IS NOT NULL AND COALESCE(tm.member_status,'DISABLED')<>'ACTIVE')
            OR (l.official_team_id IS NOT NULL AND COALESCE(otm.member_status,'DISABLED')<>'ACTIVE')
          ) THEN 'MEMBER_DISABLED'
          WHEN n.source_missing OR n.resource_status<>'ONLINE' THEN 'NUMBER_UPSTREAM_UNAVAILABLE'
          WHEN (l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND NOT (
            h.id IS NOT NULL AND h.status='DELIVERED'
            AND ((l.lease_source='USIMBOX_HOSTING' AND h.user_id=u.id AND h.team_id IS NULL)
              OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.team_id=l.official_team_id))
            AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
          ) THEN 'HOSTING_NOT_ACTIVE'
          WHEN (l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND o.message_kind='MMS' AND NOT (
            h.mms_purchased AND COALESCE(h.mms_paid_until, h.paid_until)>now()
            AND h.native_mms_status='SUPPORTED' AND n.pc_mms_supported=true
            AND (h.native_valid_until IS NULL OR h.native_valid_until>now())
          ) THEN CASE
            WHEN NOT COALESCE(h.mms_purchased AND COALESCE(h.mms_paid_until, h.paid_until)>now(), false) THEN 'CAPABILITY_REQUIRED'
            WHEN h.native_mms_reason='US_DATA_EXHAUSTED' THEN 'NATIVE_DATA_PLAN_REQUIRED_FOR_MMS'
            WHEN h.native_mms_status='UNKNOWN' OR (h.native_valid_until IS NOT NULL AND h.native_valid_until<=now()) THEN 'NATIVE_CAPABILITY_UNKNOWN'
            ELSE 'HOSTING_MMS_UNAVAILABLE'
          END
          WHEN NOT (l.status='ACTIVE' AND l.expires_at>now() AND u.auth_kind='LOCAL'
          AND u.account_status='ACTIVE' AND n.upstream_account_id=o.connection_id AND COALESCE(s.send_enabled,false)
          AND (
            ((l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND l.capability_tier='SEND')
            OR (l.lease_source<>'USIMBOX_HOSTING' AND l.hosting_claim_id IS NULL
              AND l.capability_tier IN ('SEND','MMS','MMS_VOICE','VOICE')
              AND (o.message_kind<>'MMS'
                OR (CASE WHEN o.media_type='audio'
                      THEN l.capability_tier IN ('MMS_VOICE','VOICE')
                      ELSE l.capability_tier IN ('MMS','MMS_VOICE','VOICE') END)))
          )) THEN 'NOT_SENDABLE'
          WHEN opt.keyword IN ('STOP','STOPALL','UNSUBSCRIBE','CANCEL','END','QUIT') THEN 'RECIPIENT_OPTED_OUT'
        END AS blocked,
        CASE WHEN a.status='ACTIVE' AND a.auth_status='ACTIVE' AND a.access_expires_at>now()+interval '30 seconds'
          AND a.refresh_claim_id IS NULL THEN NULLIF(a.access_token,'') END AS token
      FROM duplex_outbound_messages o
      JOIN ownline_leases l ON l.id=o.lease_id
      JOIN users u ON u.id=o.user_id
      JOIN phone_numbers n ON n.id=o.number_id
      LEFT JOIN duplex_team_settings ts ON ts.agent_id=l.assigned_by_agent_id
      LEFT JOIN duplex_team_members tm ON tm.user_id=l.user_id AND tm.agent_id=l.assigned_by_agent_id
      LEFT JOIN duplex_official_teams ot ON ot.id=l.official_team_id
      LEFT JOIN duplex_official_team_members otm ON otm.user_id=l.user_id AND otm.team_id=l.official_team_id
      LEFT JOIN duplex_usimbox_hosting_claims h ON (l.lease_source='USIMBOX_HOSTING' AND h.lease_id=l.id) OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.id=l.hosting_claim_id)
      LEFT JOIN duplex_site_settings s ON s.id=1
      LEFT JOIN upstream_accounts a ON a.id=o.connection_id AND a.storefront_id='duplex' AND a.provider='pingcode'
      LEFT JOIN LATERAL (
        SELECT UPPER(BTRIM(m.body)) AS keyword FROM ownline_messages m
        WHERE m.number_id=l.number_id AND ${NORMALIZED_SENDER_SQL}=o.recipient AND ${visibleInbound} AND ${OPT_KEYWORD_SQL}
        ORDER BY m.received_at DESC,m.id DESC LIMIT 1
      ) opt ON true
        WHERE o.id=$1 AND o.status='PENDING'
    ), decision AS (
      SELECT *,
        CASE WHEN blocked IS NOT NULL OR attempts >= $3
            THEN CASE WHEN attempts>0 THEN 'UNCERTAIN' ELSE 'FAILED' END
          WHEN token IS NULL THEN 'PENDING' ELSE 'SUBMITTING' END AS next_status
      FROM eligible
    )
    UPDATE duplex_outbound_messages o SET status=d.next_status,
      attempts=o.attempts+(d.next_status='SUBMITTING')::int,
      error_code=CASE d.next_status WHEN 'UNCERTAIN' THEN 'SUBMIT_OUTCOME_UNKNOWN'
        WHEN 'FAILED' THEN d.blocked WHEN 'PENDING' THEN 'PC_CONNECTION_UNAVAILABLE' END,
      claim_token=CASE WHEN d.next_status='SUBMITTING' THEN $2::uuid END,
      claim_deadline=CASE WHEN d.next_status='SUBMITTING' THEN now()+interval '60 seconds' END,
      next_check_at=CASE WHEN d.next_status='PENDING' THEN now()+interval '15 seconds' ELSE o.next_check_at END,
      updated_at=now()
    FROM decision d WHERE o.id=d.id AND o.status='PENDING' AND o.attempts=d.attempts
      RETURNING o.*, d.token`, [row.id, claim, MAX_ATTEMPTS]);
      return locked;
    });
    if (!claimed || claimed.status !== 'SUBMITTING') return;
    const token = claimed.token;
    try {
      if (claimed.message_kind === 'MMS') {
        const mediaUrls = normalizeMediaUrls(claimed.media_urls);
        const result = await this.pc.sendMms(token, {
          phoneNumber: claimed.sender_number,
          to: claimed.recipient,
          ...(claimed.mms_subject ? { subject: claimed.mms_subject } : {}),
          ...(claimed.content ? { content: claimed.content } : {}),
          mediaType: claimed.media_type ?? 'image_text',
          ...(mediaUrls.length ? { mediaUrls } : {}),
        }, claimed.id);
        await this.db.query(`UPDATE duplex_outbound_messages SET status=$3,provider_message_id=$4,error_code=$5,
            sent_confirmed_at=COALESCE(sent_confirmed_at,CASE WHEN $3 IN ('SENT','DELIVERED') THEN clock_timestamp() END),
            attachments=$6::jsonb,claim_token=NULL,claim_deadline=NULL,checks=0,next_check_at=now()+interval '2 seconds',updated_at=now()
          WHERE id=$1 AND claim_token=$2`,
          [claimed.id, claim, result.status, result.providerMessageId, result.errorCode, JSON.stringify(result.attachments)]);
      } else {
        const result = await this.pc.send(token, { phoneNumber: claimed.sender_number, to: claimed.recipient, content: claimed.content }, claimed.id);
        await this.db.query(`UPDATE duplex_outbound_messages SET status=$3,provider_message_id=$4,error_code=$5,
            sent_confirmed_at=COALESCE(sent_confirmed_at,CASE WHEN $3 IN ('SENT','DELIVERED') THEN clock_timestamp() END),
            claim_token=NULL,claim_deadline=NULL,checks=0,next_check_at=now()+interval '2 seconds',updated_at=now()
          WHERE id=$1 AND claim_token=$2`, [claimed.id, claim, result.status, result.providerMessageId, result.errorCode]);
      }
    } catch (error) {
      const rejected = error instanceof PcHttpFailure && error.outcome === 'REJECTED' && error.status !== undefined
        && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 408 && error.status !== 429;
      const reason = error instanceof PcHttpFailure ? error.reason : 'PC_SEND_RESPONSE_UNKNOWN';
      if (!rejected) console.error('Duplex send outcome unknown', { outboundId: claimed.id, ...safeErrorDetails(error) });
      // Rejected: PinClode refused it, nothing was sent. Unknown: retry later with the same Idempotency-Key.
      await this.db.query(`UPDATE duplex_outbound_messages SET
          status=CASE WHEN $3 AND attempts=1 THEN 'FAILED' WHEN $3 OR attempts>=$5 THEN 'UNCERTAIN' ELSE 'PENDING' END,
          error_code=CASE WHEN $3 AND attempts>1 THEN 'SUBMIT_OUTCOME_UNKNOWN' ELSE $4 END,claim_token=NULL,claim_deadline=NULL,next_check_at=now()+interval '15 seconds',updated_at=now()
        WHERE id=$1 AND claim_token=$2`, [claimed.id, claim, rejected, reason, MAX_ATTEMPTS]);
    }
  }

  private async poll(row: OutboundRow) {
    const delay = POLL_SECONDS[Math.min(row.checks, POLL_SECONDS.length - 1)]!;
    const token = await this.token(row.connection_id);
    if (!token) {
      await this.db.query(`UPDATE duplex_outbound_messages SET next_check_at=now()+interval '60 seconds',updated_at=now() WHERE id=$1`, [row.id]);
      return;
    }
    try {
      if (row.message_kind === 'MMS') {
        const result = await this.pc.lookupMms(token, row.provider_message_id!);
        await this.db.query(`UPDATE duplex_outbound_messages SET status=$2,error_code=$3,
            sent_confirmed_at=COALESCE(sent_confirmed_at,CASE WHEN $2 IN ('SENT','DELIVERED') THEN clock_timestamp() END),attachments=$6::jsonb,checks=checks+1,
            next_check_at=now()+$4::int*interval '1 second',updated_at=now()
          WHERE id=$1 AND provider_message_id=$5 AND status IN ('QUEUED','SENDING','SENT')`,
          [row.id, result.status, result.errorCode, delay, row.provider_message_id, JSON.stringify(result.attachments)]);
      } else {
        const result = await this.pc.lookup(token, row.provider_message_id!);
        await this.db.query(`UPDATE duplex_outbound_messages SET status=$2,error_code=$3,
            sent_confirmed_at=COALESCE(sent_confirmed_at,CASE WHEN $2 IN ('SENT','DELIVERED') THEN clock_timestamp() END),checks=checks+1,
            next_check_at=now()+$4::int*interval '1 second',updated_at=now()
          WHERE id=$1 AND provider_message_id=$5 AND status IN ('QUEUED','SENDING','SENT')`,
          [row.id, result.status, result.errorCode, delay, row.provider_message_id]);
      }
    } catch (error) {
      console.error('Duplex status lookup failed', { outboundId: row.id, ...safeErrorDetails(error) });
      await this.db.query(`UPDATE duplex_outbound_messages SET checks=checks+1,next_check_at=now()+$2::int*interval '1 second',
        updated_at=now() WHERE id=$1`, [row.id, Math.max(delay, 15)]);
    }
  }
}

const uuid = z.string().uuid();
const peerSchema = z.string().min(1).max(40);
const mediaIdSchema = z.string().min(1).max(120);
const mediaTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{24,128}$/);

@Controller('duplex/leases')
@UseGuards(SessionGuard)
export class DuplexMessagesController {
  constructor(private readonly outbound: DuplexOutboundService) {}

  @Get(':id/threads')
  async threads(
    @Req() request: SessionRequest,
    @Param('id', new SchemaPipe(uuid)) id: string,
    @Query('limit') limit?: string,
  ) {
    const parsed = limit ? Number.parseInt(limit, 10) : 200;
    return { data: await this.outbound.threads(request.user.id, id, Number.isFinite(parsed) ? parsed : 200) };
  }

  @Get(':id/threads/:peer')
  async thread(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Param('peer', new SchemaPipe(peerSchema)) peer: string) {
    return { data: await this.outbound.thread(request.user.id, id, peer) };
  }

  @Post(':id/messages')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async send(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Body(new SchemaPipe(duplexSendInputSchema)) input: DuplexSendInput, @Headers('idempotency-key') key: string) {
    return { data: await this.outbound.send(request.user.id, id, input, idempotencyKey(key)) };
  }

  @Post(':id/mms-media')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  async uploadMmsMedia(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Body(new SchemaPipe(duplexMmsUploadInputSchema)) input: DuplexMmsUploadInput) {
    return { data: await this.outbound.uploadMmsMedia(request.user.id, id, input) };
  }

  @Get(':id/messages/:messageId/media/:mediaId')
  async downloadInboundMedia(
    @Req() request: SessionRequest,
    @Param('id', new SchemaPipe(uuid)) id: string,
    @Param('messageId', new SchemaPipe(uuid)) messageId: string,
    @Param('mediaId', new SchemaPipe(mediaIdSchema)) mediaId: string,
    @Res() response: Response,
  ) {
    const file = await this.outbound.downloadInboundMmsMedia(request.user.id, id, messageId, mediaId);
    applySafeMediaHeaders(response, file.contentType, 'private, max-age=3600');
    response.send(file.bytes);
  }
}

/** Public read-only endpoint for outbound MMS media so PinClode can asynchronously pull `mediaUrls`. */
@Controller('duplex/public/mms-media')
export class DuplexPublicMmsMediaController {
  constructor(private readonly outbound: DuplexOutboundService) {}

  @Get(':token')
  async fetch(@Param('token', new SchemaPipe(mediaTokenSchema)) token: string, @Res() response: Response) {
    const file = await this.outbound.publicMmsMedia(token);
    applySafeMediaHeaders(response, file.contentType, 'public, max-age=86400');
    response.send(file.bytes);
  }
}
