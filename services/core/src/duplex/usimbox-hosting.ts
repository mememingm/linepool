import { createHash, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { RegistrationEmail } from '../registration-email.js';
import { AdminGuard } from '../administration.js';
import { prorate } from './capabilities.js';
import {
  UsimboxBridge,
  normalizeNativeSnapshot,
  type HostingClaimMode,
  type NativeCapabilitySnapshot,
  type NativeCapabilityStatus,
  type NativeDataSource,
} from './usimbox-bridge.js';
import { reserveHosting, captureHosting, voidHosting, chargeRenewal, chargeHostingAddon } from './hosting-billing.js';
import { Body, Controller, Get, Headers, Injectable, type OnModuleDestroy, type OnModuleInit, Param, Post, Req, UseGuards } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import type { DuplexCapabilityCode } from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe, SignedWebhook } from '../http.js';
import { lockOwnlineNumber } from '../ownline/commerce-common.js';
import { PcHttpFailure, PcHttpProvider } from '../pc/http-provider.js';
import { normalizePhone } from '../providers/pingcode-adapter.js';

const uuidPipe = new SchemaPipe(z.string().uuid());
const PERIOD_MS = 30 * 86_400_000;
const MIN_INITIAL_NATIVE_TERM_MS = 7 * 86_400_000;
const MAX_HOSTING_PREPAID_MS = 90 * 86_400_000;
const tokenBodySchema = z.strictObject({ token: z.string().regex(/^[a-f0-9]{64}$/) });
const previewBodySchema = tokenBodySchema.extend({ emailCode: z.string().regex(/^\d{6}$/) });
const confirmBodySchema = tokenBodySchema.extend({
  verificationId: z.string().uuid(),
  pricePoints: z.number().int().positive(),
  acknowledgedHostingTerms: z.literal(true),
  acknowledgedDelegationTerms: z.boolean().optional(),
});
const renewBodySchema = z.strictObject({
  pricePoints: z.number().int().positive(),
  paidUntil: z.string().datetime(),
  includeMms: z.boolean().optional(),
  includeVoice: z.boolean().optional(),
});
const buyAddonBodySchema = z.strictObject({
  addon: z.enum(['MMS', 'VOICE']),
  pricePoints: z.number().int().positive(),
  paidUntil: z.string().datetime(),
});
const toggleAddonRenewalSchema = z.strictObject({
  addon: z.enum(['MMS', 'VOICE']),
  enabled: z.boolean(),
});
const reconcileSchema = z.strictObject({ orderId: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/), reason: z.string().trim().min(1).max(200) });
const resolveSchema = z.strictObject({
  outcome: z.enum(['UNUSED_UNLOCK', 'CONSUMED_REISSUE']),
  reason: z.string().trim().min(3).max(200),
});
const disputeFreezeSchema = z.strictObject({
  frozen: z.boolean(),
  reason: z.string().trim().min(3).max(200),
});
const pcCapacitySchema = z.object({
  availableSlots: z.number().int().nonnegative(),
  writable: z.boolean().optional(),
}).passthrough();

const pcWriteOrderSchema = z.object({
  orderId: z.union([z.string(), z.number()]).transform(v => String(v)).pipe(reconcileSchema.shape.orderId),
  externalOrderId: z.string().optional(),
  status: z.enum(['QUEUED', 'WRITING', 'ACTIVATING', 'DELIVERED', 'FAILED', 'RELEASED']),
  numberId: z.union([z.string(), z.number()]).transform(v => String(v)).nullish(),
  phoneNumber: z.string().nullish(),
  iccid: z.string().nullish(),
  expiresAt: z.string().nullish(),
  mmsSupported: z.boolean().nullish(),
  voiceSupported: z.boolean().nullish(),
  lpaConsumed: z.boolean().nullish(),
  errorCode: z.string().nullish(),
  errorMessage: z.string().nullish(),
}).passthrough();

function requireInitialNativeTerm(expiry: number, start = Date.now()) {
  if (expiry < start + MIN_INITIAL_NATIVE_TERM_MS) {
    throw new ApiFailure(409, 'NATIVE_TERM_TOO_SHORT', '原生套餐剩余有效期不足 7 天，请先在 USIMBox 续费后再发起托管');
  }
}

function remainingHostingDays(paidUntil: Date, nowMs = Date.now()): number {
  const diff = paidUntil.getTime() - nowMs;
  if (diff <= 0) return 0;
  return Math.max(1, Math.ceil(diff / 86_400_000));
}

type HostingConnection = {
  shopId: string;
  connectionId: string;
  provider: string;
  accessToken: string | null;
  accessExpiresAt: Date | null;
  authStatus: string;
};

type ClaimRow = {
  id: string;
  usimbox_order_id: string;
  line_ref: string;
  target_email_hash: string | null;
  paid_until: Date | null;
  native_expires_at: Date | null;
  submit_started_at: Date | null;
  slot_released_at: Date | null;
  hold_days: number | null;
  user_id: string;
  shop_id: string;
  connection_id: string;
  claim_nonce: string;
  iccid: string | null;
  plan_label: string | null;
  capability_tier: DuplexCapabilityCode;
  hosting_days: number;
  status: 'CONFIRMING' | 'WRITING' | 'DELIVERED' | 'FAILED' | 'RELEASE_REQUESTED' | 'RELEASED';
  pc_order_id: string | null;
  pc_external_number_id: string | null;
  phone_number: string | null;
  number_id: string | null;
  lease_id: string | null;
  lpa_consumed: boolean | null;
  unlock_pending: boolean;
  failure_code: string | null;
  failure_message: string | null;
  delivered_at: Date | null;
  released_at: Date | null;
  created_at: Date;
  updated_at: Date;
  // Phase 1B columns
  mms_purchased: boolean;
  voice_purchased: boolean;
  mms_paid_until: Date | null;
  voice_paid_until: Date | null;
  mms_renew_enabled: boolean;
  voice_renew_enabled: boolean;
  native_line_status: string;
  native_plan_code: string | null;
  has_us_data_plan: boolean;
  has_active_us_data_addon: boolean;
  native_data_remaining_mb: number | null;
  native_data_source: NativeDataSource;
  native_mms_status: NativeCapabilityStatus;
  native_mms_reason: string | null;
  native_voice_status: NativeCapabilityStatus;
  native_voice_reason: string | null;
  native_sync_version: string | number;
  native_observed_at: Date | null;
  native_valid_until: Date | null;
  // Phase 1C columns
  claim_mode: HostingClaimMode;
  owner_email_masked: string | null;
  delegation_notice_hours: number;
  delegation_acknowledged_at: Date | null;
  revocation_status: 'NONE' | 'PENDING_NOTICE' | 'COMPLETED';
  revocation_requested_at: Date | null;
  revocation_effective_at: Date | null;
  revocation_reason: string | null;
  revocation_version: string | number;
  dispute_frozen: boolean;
  dispute_reason: string | null;
  dispute_frozen_at: Date | null;
  // Joined from phone_numbers
  pc_mms_supported?: boolean | null;
  pc_voice_supported?: boolean | null;
};

const CLAIM_SELECT = `SELECT c.*, pn.pc_mms_supported, pn.pc_voice_supported
  FROM duplex_usimbox_hosting_claims c
  LEFT JOIN phone_numbers pn ON pn.id = c.number_id`;

export type UsimboxClaimView = {
  holdDays: number | null;
  paidUntil: string | null;
  pricePoints: number | null;
  id: string;
  usimboxOrderId: string;
  iccidMasked: string | null;
  planLabel: string | null;
  capabilityTier: DuplexCapabilityCode;
  hostingDays: number;
  status: ClaimRow['status'];
  phoneNumber: string | null;
  leaseId: string | null;
  lpaConsumed: boolean | null;
  failureCode: string | null;
  failureMessage: string | null;
  deliveredAt: string | null;
  releasedAt: string | null;
  createdAt: string;
  updatedAt: string;
  // Phase 1B independent capabilities & add-on quotes
  nativeLineStatus: string;
  nativePlanCode: string | null;
  nativePlanExpiresAt: string | null;
  hasUsDataPlan: boolean;
  nativeDataRemainingMb: number | null;
  nativeMmsStatus: NativeCapabilityStatus;
  nativeMmsReason: string | null;
  nativeVoiceStatus: NativeCapabilityStatus;
  nativeVoiceReason: string | null;
  pcMmsSupported: boolean | null;
  pcVoiceSupported: boolean | null;
  mmsPurchased: boolean;
  voicePurchased: boolean;
  mmsPaidUntil: string | null;
  voicePaidUntil: string | null;
  mmsRenewEnabled: boolean;
  voiceRenewEnabled: boolean;
  mmsActive: boolean;
  voiceActive: boolean;
  mmsPricePoints: number | null;
  voicePricePoints: number | null;
  mmsAddonQuotePoints: number | null;
  voiceAddonQuotePoints: number | null;
  mmsBlockReason: string | null;
  voiceBlockReason: string | null;
  remainingDays: number | null;
  renewalMmsCatchupPoints: number;
  renewalVoiceCatchupPoints: number;
  maxPrepaidReached: boolean;
  // Phase 1C delegation, revocation & dispute status
  claimMode: HostingClaimMode;
  ownerEmailMasked: string | null;
  delegationNoticeHours: number;
  revocationStatus: 'NONE' | 'PENDING_NOTICE' | 'COMPLETED';
  revocationRequestedAt: string | null;
  revocationEffectiveAt: string | null;
  revocationReason: string | null;
  disputeFrozen: boolean;
  disputeReason: string | null;
};

export type UsimboxClaimPreview = {
  holdDays: number;
  verificationId: string;
  pricePoints: number;
  ownerEmailMasked: string;
  claimMode: HostingClaimMode;
  delegationNoticeHours: number;
  nativePlanExpiresAt: string;
  usimboxOrderId: string;
  iccidMasked: string | null;
  planLabel: string | null;
  hostingDays: number;
  capabilityTier: DuplexCapabilityCode;
  expiresAt: string;
  alreadyClaimed: boolean;
  existingClaimId: string | null;
  existingClaimStatus: ClaimRow['status'] | null;
  slotAvailable: boolean;
  mode: 'mock' | 'real';
  hasUsDataPlan: boolean;
  nativeMmsStatus: NativeCapabilityStatus;
  nativeMmsReason: string | null;
  nativeVoiceStatus: NativeCapabilityStatus;
  nativeVoiceReason: string | null;
  mmsPricePoints: number | null;
  voicePricePoints: number | null;
};

type HostingPricing = {
  base: number | null;
  mms: number | null;
  voice: number | null;
};

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function maskIccid(iccid: string | null | undefined): string | null {
  if (!iccid) return null;
  if (iccid.length <= 8) return iccid;
  return `${iccid.slice(0, 4)}****${iccid.slice(-4)}`;
}

function sanitizeIccid(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return /^[0-9]{18,22}$/.test(trimmed) ? trimmed : null;
}

async function recordTransition(client: PoolClient, id: string, previous: ClaimRow['status'] | null,
  status: ClaimRow['status'], actor: string | null = null, reason: string | null = null) {
  await client.query(`INSERT INTO number_migration_logs(claim_id,actor_id,previous_status,status,reason)
    VALUES($1,$2,$3,$4,$5)`, [id, actor, previous, status, reason]);
}

function evaluateAddonGate(
  row: ClaimRow,
  addon: 'MMS' | 'VOICE',
  monthlyPrice: number | null,
  nowMs: number,
): { eligible: boolean; blockReason: string | null } {
  if (monthlyPrice === null) return { eligible: false, blockReason: 'ADDON_SALES_DISABLED' };
  if (row.status !== 'DELIVERED') return { eligible: false, blockReason: 'HOSTING_NOT_DELIVERED' };
  if (row.dispute_frozen) return { eligible: false, blockReason: 'HOSTING_DISPUTE_FROZEN' };
  if (row.revocation_status === 'PENDING_NOTICE') return { eligible: false, blockReason: 'HOSTING_REVOCATION_PENDING' };
  if (!row.paid_until || row.paid_until.getTime() <= nowMs) return { eligible: false, blockReason: 'HOSTING_EXPIRED' };
  if (row.native_line_status !== 'active' || !row.native_expires_at || row.native_expires_at.getTime() <= nowMs) {
    return { eligible: false, blockReason: 'NATIVE_LINE_INACTIVE' };
  }
  if (row.native_valid_until && row.native_valid_until.getTime() <= nowMs) {
    return { eligible: false, blockReason: 'SNAPSHOT_STALE' };
  }
  if (addon === 'MMS') {
    if (row.native_mms_status === 'UNSUPPORTED') {
      return { eligible: false, blockReason: row.native_mms_reason ?? 'PLAN_NO_US_LOCAL_DATA' };
    }
    if (row.native_mms_status !== 'SUPPORTED') {
      return { eligible: false, blockReason: row.native_mms_reason ?? 'NATIVE_CAPABILITY_UNKNOWN' };
    }
    if (row.pc_mms_supported !== true) {
      return { eligible: false, blockReason: 'UPSTREAM_SLOT_MMS_UNSUPPORTED' };
    }
    return { eligible: true, blockReason: null };
  }
  if (row.native_voice_status === 'UNSUPPORTED') {
    return { eligible: false, blockReason: row.native_voice_reason ?? 'NATIVE_VOICE_UNSUPPORTED' };
  }
  if (row.native_voice_status !== 'SUPPORTED') {
    return { eligible: false, blockReason: row.native_voice_reason ?? 'NATIVE_CAPABILITY_UNKNOWN' };
  }
  if (row.pc_voice_supported !== true) {
    return { eligible: false, blockReason: 'UPSTREAM_SLOT_VOICE_UNSUPPORTED' };
  }
  return { eligible: true, blockReason: null };
}

function toView(row: ClaimRow, pricing: HostingPricing): UsimboxClaimView {
  const nowMs = Date.now();
  const remDays = row.status === 'DELIVERED' && row.paid_until ? remainingHostingDays(row.paid_until, nowMs) : null;
  const rawMmsPaidUntil = row.mms_purchased ? (row.mms_paid_until ?? row.paid_until) : null;
  const rawVoicePaidUntil = row.voice_purchased ? (row.voice_paid_until ?? row.paid_until) : null;
  const mmsCoverageEnd = rawMmsPaidUntil && rawMmsPaidUntil.getTime() > nowMs ? rawMmsPaidUntil : null;
  const voiceCoverageEnd = rawVoicePaidUntil && rawVoicePaidUntil.getTime() > nowMs ? rawVoicePaidUntil : null;
  const mmsCurrentlyPaid = mmsCoverageEnd !== null;
  const voiceCurrentlyPaid = voiceCoverageEnd !== null;

  const mmsGapStartMs = mmsCoverageEnd && row.paid_until ? Math.min(mmsCoverageEnd.getTime(), row.paid_until.getTime()) : nowMs;
  const voiceGapStartMs = voiceCoverageEnd && row.paid_until ? Math.min(voiceCoverageEnd.getTime(), row.paid_until.getTime()) : nowMs;
  const mmsGapDays = (row.status === 'DELIVERED' && row.paid_until && row.paid_until.getTime() > mmsGapStartMs)
    ? Math.max(1, Math.ceil((row.paid_until.getTime() - mmsGapStartMs) / 86_400_000)) : 0;
  const voiceGapDays = (row.status === 'DELIVERED' && row.paid_until && row.paid_until.getTime() > voiceGapStartMs)
    ? Math.max(1, Math.ceil((row.paid_until.getTime() - voiceGapStartMs) / 86_400_000)) : 0;

  const commonActive = row.status === 'DELIVERED'
    && !!row.paid_until && row.paid_until.getTime() > nowMs
    && !!row.native_expires_at && row.native_expires_at.getTime() > nowMs
    && row.native_line_status === 'active'
    && (!row.native_valid_until || row.native_valid_until.getTime() > nowMs);

  const mmsGate = evaluateAddonGate(row, 'MMS', pricing.mms, nowMs);
  const voiceGate = evaluateAddonGate(row, 'VOICE', pricing.voice, nowMs);

  const mmsActive = commonActive && mmsCurrentlyPaid && row.native_mms_status === 'SUPPORTED' && row.pc_mms_supported === true;
  const voiceActive = commonActive && voiceCurrentlyPaid && row.native_voice_status === 'SUPPORTED' && row.pc_voice_supported === true;

  const mmsAddonQuotePoints = (mmsGapDays > 0 && mmsGate.eligible && pricing.mms !== null)
    ? prorate(pricing.mms, mmsGapDays) : null;
  const voiceAddonQuotePoints = (voiceGapDays > 0 && voiceGate.eligible && pricing.voice !== null)
    ? prorate(pricing.voice, voiceGapDays) : null;
  const renewalMmsCatchupPoints = (mmsGapDays > 0 && pricing.mms !== null)
    ? prorate(pricing.mms, mmsGapDays) : 0;
  const renewalVoiceCatchupPoints = (voiceGapDays > 0 && pricing.voice !== null)
    ? prorate(pricing.voice, voiceGapDays) : 0;
  const maxPrepaidReached = row.status === 'DELIVERED' && !!row.paid_until
    && (Math.max(row.paid_until.getTime(), nowMs) + PERIOD_MS > nowMs + MAX_HOSTING_PREPAID_MS);

  return {
    id: row.id,
    paidUntil: row.paid_until?.toISOString() ?? null,
    holdDays: row.hold_days,
    pricePoints: row.paid_until && row.status === 'DELIVERED' ? pricing.base : null,
    usimboxOrderId: row.line_ref ?? row.usimbox_order_id,
    iccidMasked: maskIccid(row.iccid),
    planLabel: row.plan_label,
    capabilityTier: row.capability_tier,
    hostingDays: row.hosting_days,
    status: row.status,
    phoneNumber: row.phone_number,
    leaseId: row.lease_id,
    lpaConsumed: row.lpa_consumed,
    failureCode: row.failure_code,
    failureMessage: row.failure_message,
    deliveredAt: row.delivered_at?.toISOString() ?? null,
    releasedAt: row.released_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    nativeLineStatus: row.native_line_status ?? 'active',
    nativePlanCode: row.native_plan_code ?? null,
    nativePlanExpiresAt: row.native_expires_at?.toISOString() ?? null,
    hasUsDataPlan: Boolean(row.has_us_data_plan),
    nativeDataRemainingMb: row.native_data_remaining_mb ?? null,
    nativeMmsStatus: row.native_mms_status ?? 'UNKNOWN',
    nativeMmsReason: row.native_mms_reason ?? null,
    nativeVoiceStatus: row.native_voice_status ?? 'UNKNOWN',
    nativeVoiceReason: row.native_voice_reason ?? null,
    pcMmsSupported: row.pc_mms_supported ?? null,
    pcVoiceSupported: row.pc_voice_supported ?? null,
    mmsPurchased: mmsCurrentlyPaid,
    voicePurchased: voiceCurrentlyPaid,
    mmsPaidUntil: mmsCoverageEnd?.toISOString() ?? null,
    voicePaidUntil: voiceCoverageEnd?.toISOString() ?? null,
    mmsRenewEnabled: Boolean(row.mms_renew_enabled),
    voiceRenewEnabled: Boolean(row.voice_renew_enabled),
    mmsActive,
    voiceActive,
    mmsPricePoints: pricing.mms,
    voicePricePoints: pricing.voice,
    mmsAddonQuotePoints,
    voiceAddonQuotePoints,
    mmsBlockReason: mmsGate.blockReason,
    voiceBlockReason: voiceGate.blockReason,
    remainingDays: remDays && remDays > 0 ? remDays : null,
    renewalMmsCatchupPoints,
    renewalVoiceCatchupPoints,
    maxPrepaidReached,
    claimMode: row.claim_mode ?? 'SELF_SAME_EMAIL',
    ownerEmailMasked: row.owner_email_masked ?? null,
    delegationNoticeHours: row.delegation_notice_hours ?? 24,
    revocationStatus: row.revocation_status ?? 'NONE',
    revocationRequestedAt: row.revocation_requested_at?.toISOString() ?? null,
    revocationEffectiveAt: row.revocation_effective_at?.toISOString() ?? null,
    revocationReason: row.revocation_reason ?? null,
    disputeFrozen: Boolean(row.dispute_frozen),
    disputeReason: row.dispute_reason ?? null,
  };
}

/** The API reserves a single attempt. Only the existing site worker may submit a write. */
@Injectable()
export class DuplexUsimboxHostingService {
  private readonly bridge: UsimboxBridge;
  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    private readonly pcHttp: PcHttpProvider,
    private readonly email: RegistrationEmail,
  ) { this.bridge = new UsimboxBridge(environment); }

  private assertEnabled(): void {
    if (this.environment.siteId !== 'duplex' || !this.environment.values.USIMBOX_HOSTING_ENABLED) {
      throw new ApiFailure(404, 'USIMBOX_HOSTING_DISABLED', 'USIMBox hosting is not enabled on this site');
    }
  }

  private get mode(): 'mock' | 'real' {
    return this.environment.values.USIMBOX_HOSTING_MODE;
  }

  private get pricing(): HostingPricing {
    const config = this.environment.values;
    const base = config.USIMBOX_HOSTING_HOLD_DAYS === undefined ? null : config.USIMBOX_HOSTING_PRICE_POINTS ?? null;
    return {
      base,
      mms: base === null ? null : config.USIMBOX_HOSTING_MMS_PRICE_POINTS ?? null,
      voice: base === null ? null : config.USIMBOX_HOSTING_VOICE_PRICE_POINTS ?? null,
    };
  }

  private quote(expected?: number) {
    const price = this.pricing.base;
    if (price === null) throw new ApiFailure(503, 'HOSTING_SALES_DISABLED', '托管暂未开放购买');
    if (expected !== undefined && expected !== price) throw new ApiFailure(409, 'HOSTING_PRICE_CHANGED', '报价已更新，请刷新后重新确认');
    return price;
  }

  private async owner(userId: string, client?: PoolClient) {
    const sql = `SELECT u.email FROM users u
      WHERE u.id=$1 AND u.auth_kind='LOCAL' AND u.account_status='ACTIVE' AND u.shop_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM duplex_team_members m WHERE m.user_id=u.id)
      FOR SHARE OF u`;
    const { rows: [user] } = client ? await client.query<{ email: string }>(sql, [userId])
      : await this.db.query<{ email: string }>(sql, [userId]);
    if (!user) throw new ApiFailure(403, 'LOCAL_ACCOUNT_REQUIRED', '请使用官方站个人账号认领');
    return { email: user.email, hash: this.bridge.emailHash(user.email) };
  }

  private async resolveHostingConnection(savedId?: string): Promise<HostingConnection> {
    const explicitId = savedId ?? this.environment.values.USIMBOX_HOSTING_CONNECTION_ID?.trim();
    if (!explicitId) {
      throw new ApiFailure(503, 'HOSTING_CONNECTION_UNAVAILABLE', '未配置独立的云托管专用通道，请联系管理员');
    }
    const { rows: [row] } = await this.db.query<{
      shop_id: string;
      retail_connection_id: string | null;
      connection_id: string;
      provider: string;
      access_token: string | null;
      access_expires_at: Date | null;
      auth_status: string;
    }>(
      `SELECT s.id AS shop_id, s.connection_id AS retail_connection_id,
              a.id AS connection_id, a.provider, a.access_token, a.access_expires_at, a.auth_status
       FROM shops s
       JOIN upstream_accounts a ON a.id = $1::uuid AND a.connection_purpose='USIMBOX_HOSTING'
       WHERE s.site_id = 'duplex' AND s.kind = 'OFFICIAL' AND s.status = 'ACTIVE'
         AND a.storefront_id = 'duplex' AND a.status = 'ACTIVE' AND NOT a.historical_only
       ORDER BY s.created_at ASC LIMIT 1`,
      [explicitId],
    );
    if (!row) {
      throw new ApiFailure(503, 'HOSTING_CONNECTION_UNAVAILABLE', 'NoonPing 官方云托管通道暂未就绪，请联系客服');
    }
    if (this.mode === 'real' && row.retail_connection_id && row.retail_connection_id === row.connection_id) {
      throw new ApiFailure(503, 'HOSTING_CONNECTION_NOT_ISOLATED', '云托管通道必须与公共零售池账号隔离，请联系管理员检查配置');
    }
    return {
      shopId: row.shop_id,
      connectionId: row.connection_id,
      provider: row.provider,
      accessToken: row.access_token,
      accessExpiresAt: row.access_expires_at,
      authStatus: row.auth_status,
    };
  }

  private assertUsableRealToken(conn: HostingConnection): string {
    if (conn.provider !== 'pingcode') {
      throw new ApiFailure(503, 'HOSTING_CONNECTION_UNAVAILABLE', '当前环境未接入正式云托管通道');
    }
    if (conn.authStatus === 'REAUTH_REQUIRED') {
      throw new ApiFailure(503, 'HOSTING_CHANNEL_REAUTH_REQUIRED', '官方云托管凭证已失效，请联系客服处理');
    }
    if (conn.authStatus !== 'ACTIVE' || !conn.accessToken || !conn.accessExpiresAt || conn.accessExpiresAt.getTime() < Date.now() + 30000) {
      throw new ApiFailure(503, 'HOSTING_CHANNEL_REFRESHING', '云托管通道正在刷新凭证，请 10 秒后重试');
    }
    return conn.accessToken;
  }

  private async checkSlotAvailability(conn: HostingConnection): Promise<boolean> {
    if (this.mode === 'mock') return true;
    const token = this.assertUsableRealToken(conn);
    try {
      const raw = await this.pcHttp.portWriteCapacity(token);
      const parsed = pcCapacitySchema.safeParse(raw);
      if (!parsed.success) return false;
      return parsed.data.availableSlots > 0 && parsed.data.writable !== false;
    } catch (error) {
      if (error instanceof PcHttpFailure && error.status === 401) {
        await this.db.query('UPDATE upstream_accounts SET access_expires_at = LEAST(access_expires_at, now()) WHERE id = $1', [conn.connectionId]);
      }
      return false;
    }
  }

  /** Persists a newer native snapshot onto a claim, pausing renewal/SIP if carrier capability dropped. */
  private async applyNativeSnapshot(
    client: PoolClient,
    claimId: string,
    snap: NativeCapabilitySnapshot,
    enforceMonotonic: boolean,
  ): Promise<boolean> {
    const { rows: [locked] } = await client.query<{
      id: string; lease_id: string | null; native_sync_version: string | number;
      voice_purchased: boolean; voice_paid_until: Date | null; paid_until: Date | null;
      native_voice_status: NativeCapabilityStatus; native_line_status: string;
    }>(`SELECT id,lease_id,native_sync_version,voice_purchased,voice_paid_until,paid_until,native_voice_status,native_line_status
      FROM duplex_usimbox_hosting_claims WHERE id=$1 FOR UPDATE`, [claimId]);
    if (!locked) return false;
    const currentVersion = Number(locked.native_sync_version ?? 0);
    if (enforceMonotonic && snap.version < currentVersion) return false;

    const nextVersion = Math.max(currentVersion, snap.version);
    const mmsLost = snap.nativeMmsStatus !== 'SUPPORTED';
    const voiceLost = snap.nativeVoiceStatus !== 'SUPPORTED' || snap.lineStatus !== 'active';

    await client.query(`UPDATE duplex_usimbox_hosting_claims
      SET native_line_status=$2,
          native_plan_code=COALESCE($3, native_plan_code),
          plan_label=COALESCE($4, plan_label),
          native_expires_at=CASE WHEN $5::timestamptz > '1970-01-02'::timestamptz THEN $5 ELSE native_expires_at END,
          has_us_data_plan=$6,
          has_active_us_data_addon=$7,
          native_data_remaining_mb=$8,
          native_data_source=$9,
          native_mms_status=$10,
          native_mms_reason=$11,
          native_voice_status=$12,
          native_voice_reason=$13,
          native_sync_version=$14,
          native_observed_at=$15,
          native_valid_until=$16,
          mms_renew_enabled=CASE WHEN $17::boolean THEN false ELSE mms_renew_enabled END,
          voice_renew_enabled=CASE WHEN $18::boolean THEN false ELSE voice_renew_enabled END,
          updated_at=now()
      WHERE id=$1`, [
      claimId,
      snap.lineStatus,
      snap.nativePlanCode,
      snap.nativePlanLabel,
      new Date(snap.nativePlanExpiresAt),
      snap.hasUsDataPlan,
      snap.hasActiveUsDataAddon,
      snap.dataRemainingMb,
      snap.dataSource,
      snap.nativeMmsStatus,
      snap.nativeMmsReason,
      snap.nativeVoiceStatus,
      snap.nativeVoiceReason,
      nextVersion,
      new Date(snap.observedAt),
      new Date(snap.validUntil),
      mmsLost,
      voiceLost,
    ]);

    const voiceStillPaid = locked.voice_purchased && ((locked.voice_paid_until ?? locked.paid_until)?.getTime() ?? 0) > Date.now();
    const wasVoiceSupported = locked.native_voice_status === 'SUPPORTED' && locked.native_line_status === 'active';
    if (voiceLost && wasVoiceSupported && locked.lease_id && voiceStillPaid) {
      await client.query(`UPDATE ownline_leases
        SET sip_revoked_at=NULL, sip_revoke_retry_at=now(), updated_at=now()
        WHERE id=$1 AND lease_source='USIMBOX_HOSTING' AND status='ACTIVE'`, [locked.lease_id]);
    }
    return true;
  }

  /** Pulls a fresh native capability snapshot from USIMBox `/status` when needed. */
  async refreshNativeStatus(row: ClaimRow): Promise<NativeCapabilitySnapshot> {
    const snap = await this.bridge.status(row);
    await this.db.transaction(async client => {
      await this.applyNativeSnapshot(client, row.id, snap, true);
    });
    return snap;
  }

  /** Best-effort on-demand snapshot refresh before send/voice execution when a hosted snapshot is stale or UNKNOWN. */
  async refreshClaimById(claimId: string): Promise<boolean> {
    if (this.environment.siteId !== 'duplex' || !this.environment.values.USIMBOX_HOSTING_ENABLED) return false;
    try {
      const { rows: [row] } = await this.db.query<ClaimRow>(`${CLAIM_SELECT} WHERE c.id=$1`, [claimId]);
      if (!row || row.status !== 'DELIVERED') return false;
      await this.refreshNativeStatus(row);
      return true;
    } catch {
      console.warn('USIMBox on-demand native capability refresh failed', { claimId });
      return false;
    }
  }

  async sendCode(userId: string, token: string, ip?: string) {
    this.assertEnabled();
    this.quote();
    const owner = await this.owner(userId);
    await this.bridge.preview(token, owner.hash);
    return this.email.send(owner.email, undefined, 'hosting', ip);
  }

  async preview(userId: string, body: z.infer<typeof previewBodySchema>): Promise<UsimboxClaimPreview> {
    this.assertEnabled();
    const pricePoints = this.quote();
    const owner = await this.owner(userId);
    const payload = await this.bridge.preview(body.token, owner.hash);
    const snap = normalizeNativeSnapshot(payload);
    requireInitialNativeTerm(payload.nativePlanExpiresAt);
    const conn = await this.resolveHostingConnection();
    const slotAvailable = await this.checkSlotAvailability(conn);
    this.email.check(owner.email, body.emailCode, undefined, 'hosting');
    this.email.consume(owner.email, undefined, 'hosting');
    const { rows: [proof] } = await this.db.query<{ id: string }>(`INSERT INTO duplex_hosting_verifications
      (user_id,token_hash,target_email_hash,expires_at) VALUES($1,$2,$3,$4)
      ON CONFLICT(token_hash) DO UPDATE SET id=gen_random_uuid(), user_id=excluded.user_id,
        target_email_hash=excluded.target_email_hash, expires_at=excluded.expires_at RETURNING id`,
    [userId, sha256Hex(body.token), owner.hash, new Date(payload.expiresAt)]);
    return {
      verificationId: proof!.id, pricePoints, ownerEmailMasked: payload.ownerEmailMasked,
      claimMode: payload.claimMode,
      delegationNoticeHours: payload.delegationNoticeHours,
      holdDays: this.environment.values.USIMBOX_HOSTING_HOLD_DAYS!,
      nativePlanExpiresAt: new Date(payload.nativePlanExpiresAt).toISOString(),
      usimboxOrderId: payload.usimboxOrderId, iccidMasked: maskIccid(payload.iccid), planLabel: payload.planLabel ?? null,
      hostingDays: 30, capabilityTier: 'SEND', expiresAt: new Date(payload.expiresAt).toISOString(),
      alreadyClaimed: false, existingClaimId: null, existingClaimStatus: null, slotAvailable, mode: this.mode,
      hasUsDataPlan: snap.hasUsDataPlan,
      nativeMmsStatus: snap.nativeMmsStatus,
      nativeMmsReason: snap.nativeMmsReason,
      nativeVoiceStatus: snap.nativeVoiceStatus,
      nativeVoiceReason: snap.nativeVoiceReason,
      mmsPricePoints: this.pricing.mms,
      voicePricePoints: this.pricing.voice,
    };
  }

  async confirm(userId: string, body: z.infer<typeof confirmBodySchema>): Promise<UsimboxClaimView> {
    this.assertEnabled();
    const tokenHash = sha256Hex(body.token);
    const { rows: [prior] } = await this.db.query<ClaimRow>(
      `${CLAIM_SELECT} WHERE c.claim_token_hash=$1 AND c.user_id=$2`, [tokenHash, userId]);
    if (prior) return toView(prior, this.pricing);
    const price = this.quote(body.pricePoints);
    const owner = await this.owner(userId);
    const payload = await this.bridge.preview(body.token, owner.hash);
    if (payload.claimMode === 'THIRD_PARTY_DELEGATED' && body.acknowledgedDelegationTerms !== true) {
      throw new ApiFailure(400, 'DELEGATION_TERMS_REQUIRED', '第三方代买托管须明确同意权责、撤回通知期与号码连续性风险条款');
    }
    const snap = normalizeNativeSnapshot(payload);
    requireInitialNativeTerm(payload.nativePlanExpiresAt);
    const conn = await this.resolveHostingConnection();
    if (!await this.checkSlotAvailability(conn)) throw new ApiFailure(409, 'HOSTING_POOL_FULL', '暂无可用托管槽位');
    const result = await this.db.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`usimbox:${payload.usimboxOrderId}`]);
      const { rows: [existing] } = await client.query<ClaimRow>(
        `${CLAIM_SELECT} WHERE c.claim_token_hash=$1 AND c.user_id=$2`, [tokenHash, userId]);
      if (existing) return existing;
      const current = await this.owner(userId, client);
      const proof = await client.query(`DELETE FROM duplex_hosting_verifications
        WHERE id=$1 AND user_id=$2 AND token_hash=$3 AND target_email_hash=$4 AND expires_at>clock_timestamp()`,
      [body.verificationId, userId, tokenHash, current.hash]);
      if (!proof.rowCount || current.hash !== owner.hash) throw new ApiFailure(403, 'HOSTING_VERIFICATION_REQUIRED', '请重新验证认领邮箱');
      const id = randomUUID();
      const delegatedAckAt = payload.claimMode === 'THIRD_PARTY_DELEGATED' ? new Date() : null;
      const { rows: [created] } = await client.query<ClaimRow>(`INSERT INTO duplex_usimbox_hosting_claims(
        id,usimbox_order_id,line_ref,user_id,shop_id,connection_id,claim_token_hash,claim_nonce,iccid,plan_label,
        capability_tier,hosting_days,status,target_email_hash,native_expires_at,hold_days,
        native_line_status,native_plan_code,has_us_data_plan,has_active_us_data_addon,native_data_remaining_mb,
        native_data_source,native_mms_status,native_mms_reason,native_voice_status,native_voice_reason,
        native_sync_version,native_observed_at,native_valid_until,
        claim_mode,owner_email_masked,delegation_notice_hours,delegation_acknowledged_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'SEND',30,'CONFIRMING',$11,$12,$13,
               $14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,
               $27,$28,$29,$30)
        ON CONFLICT DO NOTHING RETURNING *`, [
        id, `NP-${id}`, payload.usimboxOrderId, userId, conn.shopId,
        conn.connectionId, tokenHash, payload.nonce, payload.iccid ?? null, payload.planLabel ?? null, current.hash,
        new Date(payload.nativePlanExpiresAt), this.environment.values.USIMBOX_HOSTING_HOLD_DAYS,
        snap.lineStatus, snap.nativePlanCode, snap.hasUsDataPlan, snap.hasActiveUsDataAddon, snap.dataRemainingMb,
        snap.dataSource, snap.nativeMmsStatus, snap.nativeMmsReason, snap.nativeVoiceStatus, snap.nativeVoiceReason,
        snap.version, new Date(snap.observedAt), new Date(snap.validUntil),
        payload.claimMode, payload.ownerEmailMasked, payload.delegationNoticeHours, delegatedAckAt,
      ]);
      if (!created) throw new ApiFailure(409, 'HOSTING_IN_PROGRESS', '线路已在托管或核对中');
      await reserveHosting(client, id, userId, price);
      await recordTransition(client, id, null, 'CONFIRMING', userId, `CLAIM_MODE:${payload.claimMode}`);
      return created;
    });
    return toView(result, this.pricing);
  }

  private async failWrite(row: ClaimRow, consumed: boolean, code: string, needsCallback = true) {
    await this.db.transaction(async client => {
      const result = await client.query(`UPDATE duplex_usimbox_hosting_claims SET status='FAILED',
        lpa_consumed=$2, unlock_pending=$3, failure_code=$4, failure_message=$5, updated_at=now(),next_check_at=now()
        WHERE id=$1 AND status=$6`, [row.id, consumed, needsCallback, code,
        consumed ? '写卡未交付，需换发激活码' : '托管未完成，已撤销费用预留', row.status]);
      if (!result.rowCount) return;
      await voidHosting(client, row.id);
      await recordTransition(client, row.id, row.status, 'FAILED', null, code);
    });
  }

  private async submit(row: ClaimRow) {
    if (!row.target_email_hash) return;
    const conn = await this.resolveHostingConnection(row.connection_id);
    const access = this.mode === 'real' ? this.assertUsableRealToken(conn) : null;
    // A lost redeem response is recoverable with this same nonce, even after the preview expired.
    const redeemed = await this.bridge.redeem({ ...row, target_email_hash: row.target_email_hash }).catch(error => {
      if (error instanceof ApiFailure && [409,410].includes(error.getStatus())) return null;
      throw error;
    });
    if (!redeemed) return this.failWrite(row, false, 'USIMBOX_REDEEM_REJECTED', false);
    if (redeemed.nativePlanExpiresAt < Date.now() + MIN_INITIAL_NATIVE_TERM_MS || (row.iccid && row.iccid !== redeemed.iccid)) {
      return this.failWrite(row, false, 'USIMBOX_LINE_CHANGED');
    }
    const snap = normalizeNativeSnapshot(redeemed);
    // Persist the point of no return before sending LPA. A transport timeout cannot prove non-consumption.
    const started = await this.db.query(`UPDATE duplex_usimbox_hosting_claims SET submit_started_at=now(),
      native_expires_at=$2,iccid=COALESCE($3,iccid),
      native_line_status=$4,native_plan_code=COALESCE($5,native_plan_code),
      has_us_data_plan=$6,has_active_us_data_addon=$7,native_data_remaining_mb=$8,native_data_source=$9,
      native_mms_status=$10,native_mms_reason=$11,native_voice_status=$12,native_voice_reason=$13,
      native_sync_version=GREATEST(native_sync_version,$14),native_observed_at=$15,native_valid_until=$16
      WHERE id=$1 AND status='CONFIRMING' AND submit_started_at IS NULL`,
    [
      row.id, new Date(redeemed.nativePlanExpiresAt), redeemed.iccid ?? null,
      snap.lineStatus, snap.nativePlanCode, snap.hasUsDataPlan, snap.hasActiveUsDataAddon, snap.dataRemainingMb,
      snap.dataSource, snap.nativeMmsStatus, snap.nativeMmsReason, snap.nativeVoiceStatus, snap.nativeVoiceReason,
      snap.version, new Date(snap.observedAt), new Date(snap.validUntil),
    ]);
    if (!started.rowCount) return;
    let orderId: string;
    if (access) {
      const response = await this.pcHttp.portWriteSubmit(access, {
        lpaCode: redeemed.lpaCode, iccid: redeemed.iccid ?? undefined, externalOrderId: row.usimbox_order_id,
      }, `usimbox-${row.id}`);
      orderId = pcWriteOrderSchema.parse(response).orderId;
    } else orderId = `MOCK-PW-${row.id}`;
    await this.rememberOrder(row.id, orderId);
  }

  private async rememberOrder(id: string, orderId: string, actor?: string, reason?: string) {
    await this.db.transaction(async client => {
      const saved = await client.query(`UPDATE duplex_usimbox_hosting_claims SET status='WRITING',pc_order_id=$2,
        updated_at=now(),next_check_at=now(),failure_code=NULL,failure_message=NULL
        WHERE id=$1 AND status='CONFIRMING' AND submit_started_at IS NOT NULL`, [id, orderId]);
      if (!saved.rowCount) throw new ApiFailure(409, 'HOSTING_STATE_CHANGED', '托管状态已更新');
      await recordTransition(client, id, 'CONFIRMING', 'WRITING', actor, reason);
    });
  }

  async list(userId: string): Promise<UsimboxClaimView[]> {
    this.assertEnabled();
    const { rows } = await this.db.query<ClaimRow>(
      `${CLAIM_SELECT} WHERE c.user_id = $1 ORDER BY c.created_at DESC LIMIT 100`,
      [userId],
    );
    return rows.map(row => toView(row, this.pricing));
  }

  async detail(userId: string, claimId: string): Promise<UsimboxClaimView> {
    this.assertEnabled();
    const { rows: [row] } = await this.db.query<ClaimRow>(
      `${CLAIM_SELECT} WHERE c.id = $1 AND c.user_id = $2`,
      [claimId, userId],
    );
    if (!row) throw new ApiFailure(404, 'CLAIM_NOT_FOUND', '托管记录不存在');
    return toView(row, this.pricing);
  }

  /** User-triggered live status pull from USIMBox so stale or UNKNOWN snapshots can recover on demand. */
  async refreshClaimForUser(userId: string, claimId: string): Promise<UsimboxClaimView> {
    this.assertEnabled();
    const row = await this.owned(userId, claimId);
    if (row.status === 'DELIVERED') {
      await this.refreshNativeStatus(row);
      return toView(await this.owned(userId, claimId), this.pricing);
    }
    return toView(row, this.pricing);
  }

  private async owned(userId: string, id: string, client?: PoolClient) {
    const sql = `${CLAIM_SELECT} WHERE c.id=$1 AND c.user_id=$2 ${client ? 'FOR UPDATE OF c' : ''}`;
    const { rows: [row] } = client ? await client.query<ClaimRow>(sql, [id, userId])
      : await this.db.query<ClaimRow>(sql, [id, userId]);
    if (!row) throw new ApiFailure(404, 'CLAIM_NOT_FOUND', '托管记录不存在');
    return row;
  }

  /** Mid-period independent MMS (+0.5U) or SIP Voice (+1.5U) add-on purchase, prorated to current paidUntil. */
  async buyAddon(userId: string, id: string, body: z.infer<typeof buyAddonBodySchema>): Promise<UsimboxClaimView> {
    this.assertEnabled();
    const monthlyPrice = body.addon === 'MMS' ? this.pricing.mms : this.pricing.voice;
    if (monthlyPrice === null) {
      throw new ApiFailure(503, 'ADDON_SALES_DISABLED', body.addon === 'MMS' ? '彩信附加包暂未开放购买' : '语音附加包暂未开放购买');
    }
    const before = await this.owned(userId, id);
    if (before.status !== 'DELIVERED' || !before.paid_until) {
      throw new ApiFailure(409, 'NOT_RENEWABLE', '当前托管状态不可加购附加包');
    }
    if (!before.native_valid_until || before.native_valid_until.getTime() <= Date.now()) {
      await this.refreshNativeStatus(before);
    }
    const chargeKind = body.addon === 'MMS' ? 'ADDON_MMS' : 'ADDON_VOICE';
    const expectedPaidUntil = new Date(body.paidUntil);

    const updated = await this.db.transaction(async client => {
      const locked = await this.owned(userId, id, client);
      if (locked.status !== 'DELIVERED' || !locked.paid_until || !locked.lease_id || !locked.number_id) {
        throw new ApiFailure(409, 'NOT_RENEWABLE', '当前托管状态不可加购附加包');
      }
      if (locked.dispute_frozen) {
        throw new ApiFailure(409, 'HOSTING_DISPUTE_FROZEN', '当前托管记录处于争议冻结中，暂不可加购附加包');
      }
      if (locked.revocation_status === 'PENDING_NOTICE') {
        throw new ApiFailure(409, 'HOSTING_REVOCATION_PENDING', '原购买者已发起托管撤回通知，通知期内不可加购附加包');
      }
      if (locked.paid_until.getTime() !== expectedPaidUntil.getTime()) {
        throw new ApiFailure(409, 'HOSTING_TERM_CHANGED', '托管周期已变更，请刷新后重试');
      }
      await this.owner(userId, client);
      const nowMs = Date.now();
      const rawAddonPaidUntil = body.addon === 'MMS'
        ? (locked.mms_purchased ? (locked.mms_paid_until ?? locked.paid_until) : null)
        : (locked.voice_purchased ? (locked.voice_paid_until ?? locked.paid_until) : null);
      const addonCoverageEnd = rawAddonPaidUntil && rawAddonPaidUntil.getTime() > nowMs ? rawAddonPaidUntil : null;
      const alreadyCoversCurrentPeriod = addonCoverageEnd !== null && addonCoverageEnd.getTime() >= locked.paid_until.getTime();
      if (alreadyCoversCurrentPeriod) {
        const replay = await client.query(`SELECT 1 FROM point_ledger WHERE hosting_claim_id=$1
          AND hosting_charge_kind=$2 AND hosting_previous_paid_until=$3 AND type='ORDER_CAPTURE' AND frozen_delta=-$4::int`,
        [id, chargeKind, locked.paid_until, body.pricePoints]);
        if (replay.rowCount) return locked;
        throw new ApiFailure(409, 'ADDON_ALREADY_PURCHASED', '本期已开通该附加能力');
      }

      const { rows: [lease] } = await client.query<{ active: boolean }>(
        `SELECT (l.status='ACTIVE' AND l.expires_at>clock_timestamp() AND n.resource_status='ONLINE' AND NOT n.source_missing) AS active
         FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
         WHERE l.id=$1 AND l.user_id=$2 AND l.lease_source='USIMBOX_HOSTING' FOR UPDATE OF l,n`,
        [locked.lease_id, userId]);
      if (!lease?.active) throw new ApiFailure(409, 'NOT_RENEWABLE', '当前线路未处于有效托管期');

      const gate = evaluateAddonGate(locked, body.addon, monthlyPrice, Date.now());
      if (!gate.eligible) {
        if (body.addon === 'MMS') {
          if (gate.blockReason === 'US_DATA_EXHAUSTED') {
            throw new ApiFailure(409, 'NATIVE_DATA_PLAN_REQUIRED_FOR_MMS', '当前美国本土流量已用尽，请续费或恢复美国流量后再开通彩信');
          }
          if (gate.blockReason === 'PLAN_NO_US_LOCAL_DATA') {
            throw new ApiFailure(409, 'NATIVE_PLAN_MMS_UNSUPPORTED', '当前原生套餐不含美国本土流量（仅 100MB/300MB/1GB 美国流量套餐支持彩信）');
          }
          if (gate.blockReason === 'UPSTREAM_SLOT_MMS_UNSUPPORTED') {
            throw new ApiFailure(409, 'UPSTREAM_SLOT_MMS_UNSUPPORTED', '当前云端卡槽不支持彩信能力');
          }
          throw new ApiFailure(409, 'NATIVE_CAPABILITY_UNKNOWN', '原生套餐彩信能力待核实，请先同步 USIMBox 状态');
        }
        if (gate.blockReason === 'UPSTREAM_SLOT_VOICE_UNSUPPORTED') {
          throw new ApiFailure(409, 'UPSTREAM_SLOT_VOICE_UNSUPPORTED', '当前云端卡槽不支持 SIP 语音能力');
        }
        if (gate.blockReason === 'NATIVE_CAPABILITY_UNKNOWN' || gate.blockReason === 'SNAPSHOT_STALE') {
          throw new ApiFailure(409, 'NATIVE_CAPABILITY_UNKNOWN', '原生套餐语音能力待核实，请先同步 USIMBox 状态');
        }
        throw new ApiFailure(409, 'NATIVE_VOICE_UNSUPPORTED', '当前原生线路语音额度不可用或已失效');
      }

      const gapStartMs = addonCoverageEnd ? Math.min(addonCoverageEnd.getTime(), locked.paid_until.getTime()) : nowMs;
      const days = locked.paid_until.getTime() > gapStartMs
        ? Math.max(1, Math.ceil((locked.paid_until.getTime() - gapStartMs) / 86_400_000))
        : 0;
      if (days <= 0) throw new ApiFailure(409, 'HOSTING_EXPIRED', '当前托管周期已到期，请先续费基础托管');
      const expectedPrice = prorate(monthlyPrice, days);
      if (body.pricePoints !== expectedPrice) {
        throw new ApiFailure(409, 'HOSTING_PRICE_CHANGED', '折算价格已更新，请刷新后重新确认');
      }

      await chargeHostingAddon(client, id, userId, chargeKind, expectedPrice, locked.paid_until, `剩余 ${days} 天折算`);
      if (body.addon === 'MMS') {
        await client.query(`UPDATE duplex_usimbox_hosting_claims
          SET mms_purchased=true, mms_paid_until=$2, mms_renew_enabled=true, updated_at=now() WHERE id=$1`, [id, locked.paid_until]);
      } else {
        await client.query(`UPDATE duplex_usimbox_hosting_claims
          SET voice_purchased=true, voice_paid_until=$2, voice_renew_enabled=true, updated_at=now() WHERE id=$1`, [id, locked.paid_until]);
      }
      await recordTransition(client, id, 'DELIVERED', 'DELIVERED', userId, `ADDON_${body.addon}_PURCHASED:${days}d:${expectedPrice}`);
      return this.owned(userId, id, client);
    });
    return toView(updated, this.pricing);
  }

  /** Cancels or re-enables an add-on for the next renewal cycle without cutting current paid period short. */
  async setAddonRenewal(userId: string, id: string, body: z.infer<typeof toggleAddonRenewalSchema>): Promise<UsimboxClaimView> {
    this.assertEnabled();
    const updated = await this.db.transaction(async client => {
      const locked = await this.owned(userId, id, client);
      if (locked.status !== 'DELIVERED') throw new ApiFailure(409, 'NOT_RENEWABLE', '当前托管状态不可调整下期附加包');
      if (body.enabled) {
        if (locked.dispute_frozen) throw new ApiFailure(409, 'HOSTING_DISPUTE_FROZEN', '当前托管记录处于争议冻结中，暂不可恢复下期续订');
        if (locked.revocation_status === 'PENDING_NOTICE') throw new ApiFailure(409, 'HOSTING_REVOCATION_PENDING', '原购买者已发起托管撤回通知，不可开启下期续订');
        const monthlyPrice = body.addon === 'MMS' ? this.pricing.mms : this.pricing.voice;
        const gate = evaluateAddonGate(locked, body.addon, monthlyPrice, Date.now());
        if (!gate.eligible) {
          throw new ApiFailure(409, gate.blockReason ?? 'CAPABILITY_UNAVAILABLE', '当前线路暂不具备下期续订该附加包的资格');
        }
      }
      if (body.addon === 'MMS') {
        await client.query(`UPDATE duplex_usimbox_hosting_claims SET mms_renew_enabled=$2, updated_at=now() WHERE id=$1`, [id, body.enabled]);
      } else {
        await client.query(`UPDATE duplex_usimbox_hosting_claims SET voice_renew_enabled=$2, updated_at=now() WHERE id=$1`, [id, body.enabled]);
      }
      await recordTransition(client, id, 'DELIVERED', 'DELIVERED', userId, `ADDON_${body.addon}_RENEW:${body.enabled ? 'ON' : 'OFF'}`);
      return this.owned(userId, id, client);
    });
    return toView(updated, this.pricing);
  }

  async renew(userId: string, id: string, body: z.infer<typeof renewBodySchema>) {
    this.assertEnabled();
    const basePrice = this.quote();
    const before = await this.owned(userId, id);
    if (!before.paid_until || before.status !== 'DELIVERED') throw new ApiFailure(409, 'NOT_RENEWABLE', '当前不能续费');
    if (before.dispute_frozen) throw new ApiFailure(409, 'HOSTING_DISPUTE_FROZEN', '当前托管记录处于争议冻结中，暂不可续费');
    if (before.revocation_status === 'PENDING_NOTICE') throw new ApiFailure(409, 'HOSTING_REVOCATION_PENDING', '原购买者已发起托管撤回通知，通知期内不可续费');
    const previous = new Date(body.paidUntil);
    if (previous.getTime() !== before.paid_until.getTime()) return this.renewalReplay(before, previous, body.pricePoints);

    const snap = await this.refreshNativeStatus(before);
    const nativeExpiry = snap.nativePlanExpiresAt;
    if (snap.lineStatus !== 'active') {
      throw new ApiFailure(409, 'USIMBOX_NOT_ELIGIBLE', '原生线路当前非有效状态，请先在 USIMBox 处理');
    }

    const row = await this.db.transaction(async client => {
      const locked = await this.owned(userId, id, client);
      if (!locked.paid_until || locked.status !== 'DELIVERED' || !locked.number_id || !locked.lease_id) {
        throw new ApiFailure(409, 'NOT_RENEWABLE', '当前不能续费');
      }
      if (locked.dispute_frozen) throw new ApiFailure(409, 'HOSTING_DISPUTE_FROZEN', '当前托管记录处于争议冻结中，暂不可续费');
      if (locked.revocation_status === 'PENDING_NOTICE') throw new ApiFailure(409, 'HOSTING_REVOCATION_PENDING', '原购买者已发起托管撤回通知，通知期内不可续费');
      if (locked.paid_until.getTime() !== previous.getTime()) return null;
      await this.owner(userId, client);
      await lockOwnlineNumber(client, locked.number_id);
      const { rows: [lease] } = await client.query<{ starts_at: Date; resource_expires_at: Date | null }>(
        `SELECT GREATEST(l.expires_at,date_trunc('milliseconds',clock_timestamp())) AS starts_at,n.resource_expires_at
         FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
         WHERE l.id=$1 AND l.user_id=$2 AND l.lease_source='USIMBOX_HOSTING' AND l.status IN ('ACTIVE','HELD')
           AND l.hold_until>clock_timestamp() AND n.resource_status='ONLINE' AND NOT n.source_missing
           AND n.upstream_account_id=$3 AND l.expires_at=$4 FOR UPDATE OF l,n`,
      [locked.lease_id, userId, locked.connection_id, previous]);
      if (!lease) throw new ApiFailure(409, 'NOT_RENEWABLE', '线路已离线或保留期已结束');
      // Upstream USIMBox renewal overwrites from the renewal date (30d), so only require the native line to be active now;
      // runtime gates pause and auto-resume if native expires mid-cycle.
      if (nativeExpiry <= Date.now()) {
        throw new ApiFailure(409, 'NATIVE_LINE_INACTIVE', '原生套餐已过期，请先在 USIMBox 续费后再续订托管');
      }

      const end = new Date(lease.starts_at.getTime() + PERIOD_MS);
      if (end.getTime() > Date.now() + MAX_HOSTING_PREPAID_MS) {
        throw new ApiFailure(409, 'HOSTING_PREPAID_LIMIT_REACHED', '单卡托管预付有效期最长不超过 90 天');
      }

      const mmsEligible = this.pricing.mms !== null && snap.nativeMmsStatus === 'SUPPORTED' && locked.pc_mms_supported === true;
      const voiceEligible = this.pricing.voice !== null && snap.nativeVoiceStatus === 'SUPPORTED' && locked.pc_voice_supported === true;
      const wantMms = body.includeMms ?? (locked.mms_renew_enabled && mmsEligible);
      const wantVoice = body.includeVoice ?? (locked.voice_renew_enabled && voiceEligible);

      if (wantMms && !mmsEligible) {
        if (snap.nativeMmsStatus === 'UNSUPPORTED' && snap.nativeMmsReason === 'US_DATA_EXHAUSTED') {
          throw new ApiFailure(409, 'NATIVE_DATA_PLAN_REQUIRED_FOR_MMS', '当前美国本土流量已用尽，暂不可续订彩信');
        }
        if (snap.nativeMmsStatus === 'UNSUPPORTED') {
          throw new ApiFailure(409, 'NATIVE_PLAN_MMS_UNSUPPORTED', '当前原生套餐不含美国本土流量，不可续订彩信');
        }
        if (locked.pc_mms_supported !== true) {
          throw new ApiFailure(409, 'UPSTREAM_SLOT_MMS_UNSUPPORTED', '当前云端卡槽不支持彩信');
        }
        throw new ApiFailure(409, 'NATIVE_CAPABILITY_UNKNOWN', '原生套餐彩信能力待核实，不可续订彩信');
      }
      if (wantVoice && !voiceEligible) {
        if (locked.pc_voice_supported !== true) {
          throw new ApiFailure(409, 'UPSTREAM_SLOT_VOICE_UNSUPPORTED', '当前云端卡槽不支持语音');
        }
        throw new ApiFailure(409, 'NATIVE_VOICE_UNSUPPORTED', '当前原生线路语音能力不可用');
      }

      // If enabling an add-on early while unpaid days remain before `paid_until`, charge prorated catch-up so immediate
      // activation cannot grant free days; when dropping an add-on early, preserve its already-paid `*_paid_until` window!
      const nowMs = Date.now();
      const rawMmsPaidUntil = locked.mms_purchased ? (locked.mms_paid_until ?? locked.paid_until) : null;
      const rawVoicePaidUntil = locked.voice_purchased ? (locked.voice_paid_until ?? locked.paid_until) : null;
      const mmsCoverageEnd = rawMmsPaidUntil && rawMmsPaidUntil.getTime() > nowMs ? rawMmsPaidUntil : null;
      const voiceCoverageEnd = rawVoicePaidUntil && rawVoicePaidUntil.getTime() > nowMs ? rawVoicePaidUntil : null;

      const mmsGapStartMs = mmsCoverageEnd ? Math.min(mmsCoverageEnd.getTime(), locked.paid_until.getTime()) : nowMs;
      const voiceGapStartMs = voiceCoverageEnd ? Math.min(voiceCoverageEnd.getTime(), locked.paid_until.getTime()) : nowMs;
      const mmsGapDays = locked.paid_until.getTime() > mmsGapStartMs
        ? Math.max(1, Math.ceil((locked.paid_until.getTime() - mmsGapStartMs) / 86_400_000)) : 0;
      const voiceGapDays = locked.paid_until.getTime() > voiceGapStartMs
        ? Math.max(1, Math.ceil((locked.paid_until.getTime() - voiceGapStartMs) / 86_400_000)) : 0;

      const mmsCatchupPoints = wantMms && mmsGapDays > 0 ? prorate(this.pricing.mms!, mmsGapDays) : 0;
      const voiceCatchupPoints = wantVoice && voiceGapDays > 0 ? prorate(this.pricing.voice!, voiceGapDays) : 0;
      const totalPrice = basePrice
        + (wantMms ? this.pricing.mms! : 0)
        + (wantVoice ? this.pricing.voice! : 0)
        + mmsCatchupPoints
        + voiceCatchupPoints;
      if (body.pricePoints !== totalPrice) {
        throw new ApiFailure(409, 'HOSTING_PRICE_CHANGED', '续费金额已变化，请刷新确认最新报价');
      }

      if (lease.resource_expires_at && lease.resource_expires_at < end) {
        throw new ApiFailure(409, 'SLOT_TERM_TOO_SHORT', '云槽有效期不足，请联系客服');
      }
      const bundleNote = [
        'SMS',
        ...(wantMms ? ['MMS'] : []),
        ...(wantVoice ? ['VOICE'] : []),
      ].join('+');
      await chargeRenewal(client, id, userId, totalPrice, previous, bundleNote);
      await client.query(`INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,days,starts_at,ends_at)
        VALUES($1,$2,$3,30,$4,$5)`, [locked.lease_id, locked.number_id, userId, lease.starts_at, end]);

      const nextMmsPurchased = wantMms || mmsCoverageEnd !== null;
      const nextMmsPaidUntil = wantMms ? end : mmsCoverageEnd;
      const nextVoicePurchased = wantVoice || voiceCoverageEnd !== null;
      const nextVoicePaidUntil = wantVoice ? end : voiceCoverageEnd;
      // Only trigger immediate SIP revocation when dropping voice whose already-paid window has ended;
      // if voice_paid_until is still in the future, sweepExpiredLeaseClients revokes SIP once voice_paid_until elapses.
      const revokeSipNow = locked.voice_purchased && !wantVoice && voiceCoverageEnd === null;
      await client.query(`UPDATE ownline_leases SET status='ACTIVE',expires_at=$2,
        hold_until=$2::timestamptz+$3::int*interval '24 hours',
        sip_revoked_at=CASE WHEN $4::boolean THEN NULL ELSE sip_revoked_at END,
        sip_revoke_retry_at=CASE WHEN $4::boolean THEN now() ELSE sip_revoke_retry_at END,
        updated_at=now() WHERE id=$1`, [locked.lease_id, end, locked.hold_days, revokeSipNow]);
      await client.query(`UPDATE duplex_usimbox_hosting_claims
        SET paid_until=$2,native_expires_at=$3,
            mms_purchased=$4,mms_paid_until=$5,mms_renew_enabled=$6,
            voice_purchased=$7,voice_paid_until=$8,voice_renew_enabled=$9,
            updated_at=now() WHERE id=$1`,
      [id, end, new Date(nativeExpiry), nextMmsPurchased, nextMmsPaidUntil, wantMms, nextVoicePurchased, nextVoicePaidUntil, wantVoice]);
      await recordTransition(client, id, 'DELIVERED', 'DELIVERED', userId, `RENEW:${bundleNote}:${totalPrice}`);
      return this.owned(userId, id, client);
    });
    if (!row) return this.renewalReplay(await this.owned(userId, id), previous, body.pricePoints);
    return toView(row, this.pricing);
  }

  private async renewalReplay(row: ClaimRow, previous: Date, price: number) {
    const paid = await this.db.query(`SELECT 1 FROM point_ledger WHERE hosting_claim_id=$1
      AND COALESCE(hosting_charge_kind, CASE WHEN hosting_previous_paid_until IS NULL THEN 'INITIAL' ELSE 'RENEWAL' END)='RENEWAL'
      AND hosting_previous_paid_until=$2 AND type='ORDER_CAPTURE' AND frozen_delta=-$3::int`, [row.id, previous, price]);
    if (!paid.rowCount) throw new ApiFailure(409, 'HOSTING_TERM_CHANGED', '续费周期已变更，请刷新');
    return toView(row, this.pricing);
  }

  /** Inbound signed sync-plan push from USIMBox when native usage/renewal/status changes. */
  async receiveSyncPlan(rawBody: Buffer, timestamp: string | undefined, signature: string | undefined, path: string) {
    this.assertEnabled();
    const payload = this.bridge.verifyInbound(timestamp, signature, path, rawBody);
    const snap = normalizeNativeSnapshot(payload);
    return this.db.transaction(async client => {
      const dup = await client.query(`INSERT INTO duplex_hosting_bridge_requests(request_id, expires_at)
        VALUES($1, now() + interval '11 minutes') ON CONFLICT DO NOTHING`, [payload.requestId]);
      if (!dup.rowCount) throw new ApiFailure(409, 'REPLAYED_BRIDGE_REQUEST', 'Replayed sync request');

      const { rows: [claim] } = await client.query<{ id: string }>(
        `SELECT id FROM duplex_usimbox_hosting_claims
         WHERE line_ref=$1 AND claim_nonce=$2 AND user_id=$3 AND status IN ('CONFIRMING','WRITING','DELIVERED')
         FOR UPDATE`,
        [payload.usimboxOrderId, payload.claimNonce, payload.noonpingUserId]);
      if (!claim) return { ok: true, applied: false, reason: 'NO_ACTIVE_CLAIM' };
      const applied = await this.applyNativeSnapshot(client, claim.id, snap, true);
      return { ok: true, applied };
    });
  }

  /** Inbound signed buyer-initiated revocation notice from USIMBox (Phase 1C). */
  async receiveRevokeRequest(rawBody: Buffer, timestamp: string | undefined, signature: string | undefined, path: string) {
    this.assertEnabled();
    const payload = this.bridge.verifyRevokeRequest(timestamp, signature, path, rawBody);
    const effectiveMs = Math.max(payload.effectiveAt, payload.requestedAt);
    const outcome = await this.db.transaction(async client => {
      const dup = await client.query(`INSERT INTO duplex_hosting_bridge_requests(request_id, expires_at)
        VALUES($1, now() + interval '11 minutes') ON CONFLICT DO NOTHING`, [payload.requestId]);
      if (!dup.rowCount) throw new ApiFailure(409, 'REPLAYED_BRIDGE_REQUEST', 'Replayed revoke request');

      const { rows: [claim] } = await client.query<{
        id: string; status: ClaimRow['status']; user_id: string; phone_number: string | null;
        revocation_version: string | number; revocation_status: string;
      }>(
        `SELECT id, status, user_id, phone_number, revocation_version, revocation_status
         FROM duplex_usimbox_hosting_claims
         WHERE line_ref=$1 AND claim_nonce=$2 AND user_id=$3 FOR UPDATE`,
        [payload.usimboxOrderId, payload.claimNonce, payload.noonpingUserId]);
      if (!claim) return { ok: true, applied: false, reason: 'NO_ACTIVE_CLAIM', notifyEmail: null as string | null, phone: null as string | null };
      if (claim.status === 'RELEASE_REQUESTED' || claim.status === 'RELEASED') {
        return { ok: true, applied: false, reason: 'ALREADY_RELEASING', notifyEmail: null as string | null, phone: claim.phone_number };
      }
      if (claim.status === 'CONFIRMING' || claim.status === 'WRITING') {
        throw new ApiFailure(409, 'HOSTING_NOT_DELIVERED', 'Hosting claim is still delivering; retry shortly');
      }
      if (claim.status !== 'DELIVERED') {
        return { ok: true, applied: false, reason: 'NOT_DELIVERED', notifyEmail: null as string | null, phone: claim.phone_number };
      }
      const currentVer = Number(claim.revocation_version ?? 0);
      if (payload.revocationVersion < currentVer) {
        return { ok: true, applied: false, reason: 'STALE_VERSION', notifyEmail: null as string | null, phone: claim.phone_number };
      }
      if (payload.revocationVersion === currentVer) {
        return {
          ok: true,
          applied: false,
          reason: claim.revocation_status === 'PENDING_NOTICE' ? 'ALREADY_APPLIED' : 'STALE_VERSION',
          notifyEmail: null as string | null,
          phone: claim.phone_number,
        };
      }
      const requestedAt = new Date(payload.requestedAt);
      const effectiveAt = new Date(effectiveMs);
      await client.query(`UPDATE duplex_usimbox_hosting_claims
        SET revocation_status='PENDING_NOTICE',
            revocation_requested_at=$2,
            revocation_effective_at=$3,
            revocation_reason=$4,
            revocation_version=$5,
            mms_renew_enabled=false,
            voice_renew_enabled=false,
            next_check_at=LEAST(next_check_at, $3::timestamptz),
            updated_at=now()
        WHERE id=$1`, [claim.id, requestedAt, effectiveAt, payload.reason, payload.revocationVersion]);
      await recordTransition(client, claim.id, 'DELIVERED', 'DELIVERED', null,
        `BUYER_REVOCATION_REQUESTED:v${payload.revocationVersion}:${payload.reason}`);
      const { rows: [recipient] } = await client.query<{ email: string }>('SELECT email FROM users WHERE id=$1', [claim.user_id]);
      return { ok: true, applied: true, reason: null, notifyEmail: recipient?.email ?? null, phone: claim.phone_number };
    });
    if (outcome.applied && outcome.notifyEmail) {
      const label = outcome.phone ?? payload.usimboxOrderId;
      void this.email.sendHostingNotification(
        outcome.notifyEmail,
        `云托管号码 ${label} 收到原购买者撤回通知`,
        `USIMBox 原购买者已对云托管号码 ${label} 发起撤回授权，预计将于 ${new Date(effectiveMs).toISOString()} 自动停止云端通信并释放云槽（原因：${payload.reason}）。通知期内不可续费或加购，请尽快备份所需消息，您也可在 NoonPing 托管页随时提前主动退出。`,
      );
    }
    return { ok: outcome.ok, applied: outcome.applied, ...(outcome.reason ? { reason: outcome.reason } : {}) };
  }

  /** Inbound signed buyer-initiated revocation cancellation from USIMBox (Phase 1C). */
  async receiveRevokeCancel(rawBody: Buffer, timestamp: string | undefined, signature: string | undefined, path: string) {
    this.assertEnabled();
    const payload = this.bridge.verifyRevokeCancel(timestamp, signature, path, rawBody);
    const outcome = await this.db.transaction(async client => {
      const dup = await client.query(`INSERT INTO duplex_hosting_bridge_requests(request_id, expires_at)
        VALUES($1, now() + interval '11 minutes') ON CONFLICT DO NOTHING`, [payload.requestId]);
      if (!dup.rowCount) throw new ApiFailure(409, 'REPLAYED_BRIDGE_REQUEST', 'Replayed revoke-cancel request');

      const { rows: [claim] } = await client.query<{
        id: string; status: ClaimRow['status']; user_id: string; phone_number: string | null;
        revocation_status: string; revocation_effective_at: Date | null; revocation_version: string | number; dispute_frozen: boolean;
      }>(
        `SELECT id, status, user_id, phone_number, revocation_status, revocation_effective_at, revocation_version, dispute_frozen
         FROM duplex_usimbox_hosting_claims
         WHERE line_ref=$1 AND claim_nonce=$2 AND user_id=$3 FOR UPDATE`,
        [payload.usimboxOrderId, payload.claimNonce, payload.noonpingUserId]);
      if (!claim) throw new ApiFailure(404, 'CLAIM_NOT_FOUND', 'Hosting claim not found');
      if (claim.status !== 'DELIVERED' && claim.status !== 'CONFIRMING' && claim.status !== 'WRITING') {
        throw new ApiFailure(409, 'ALREADY_RELEASING', 'Claim is already releasing or released');
      }
      if (claim.dispute_frozen) {
        throw new ApiFailure(409, 'DISPUTE_FROZEN', 'Claim is frozen under dispute review');
      }
      if (claim.revocation_status === 'PENDING_NOTICE' && claim.revocation_effective_at && claim.revocation_effective_at.getTime() <= Date.now()) {
        throw new ApiFailure(409, 'REVOCATION_ALREADY_DUE', 'Notice window already elapsed');
      }
      const currentVer = Number(claim.revocation_version ?? 0);
      const targetVer = payload.revocationVersion + 1;
      if (claim.revocation_status === 'NONE' && currentVer >= targetVer) {
        return { ok: true, cancelled: true, notifyEmail: null as string | null, phone: claim.phone_number };
      }
      if (claim.revocation_status === 'PENDING_NOTICE' && currentVer > payload.revocationVersion) {
        throw new ApiFailure(409, 'STALE_REVOCATION_VERSION', 'Revocation version has moved ahead');
      }
      const wasPending = claim.revocation_status === 'PENDING_NOTICE';
      const nextVer = Math.max(currentVer, targetVer);
      await client.query(`UPDATE duplex_usimbox_hosting_claims
        SET revocation_status='NONE',
            revocation_requested_at=NULL,
            revocation_effective_at=NULL,
            revocation_reason=NULL,
            revocation_version=$2,
            updated_at=now()
        WHERE id=$1`, [claim.id, nextVer]);
      await recordTransition(client, claim.id, claim.status, claim.status, null, `BUYER_REVOCATION_CANCELLED:v${nextVer}`);
      let notifyEmail: string | null = null;
      if (wasPending) {
        const { rows: [recipient] } = await client.query<{ email: string }>('SELECT email FROM users WHERE id=$1', [claim.user_id]);
        notifyEmail = recipient?.email ?? null;
      }
      return { ok: true, cancelled: true, notifyEmail, phone: claim.phone_number };
    });
    if (outcome.notifyEmail) {
      const label = outcome.phone ?? payload.usimboxOrderId;
      void this.email.sendHostingNotification(
        outcome.notifyEmail,
        `云托管号码 ${label} 撤回通知已取消`,
        `USIMBox 原购买者已取消对云托管号码 ${label} 的撤回授权通知，当前托管服务将继续正常运行。`,
      );
    }
    return { ok: true, cancelled: true };
  }

  /** Admin dispute freeze toggle: pauses automated revocation/expiry release and billing mutations while investigating. */
  async setDisputeFreeze(actor: string, id: string, input: z.infer<typeof disputeFreezeSchema>): Promise<UsimboxClaimView> {
    this.assertEnabled();
    const updated = await this.db.transaction(async client => {
      const { rows: [locked] } = await client.query<ClaimRow>(
        `${CLAIM_SELECT} WHERE c.id=$1 FOR UPDATE OF c`, [id]);
      if (!locked) throw new ApiFailure(404, 'CLAIM_NOT_FOUND', '托管记录不存在');
      if (locked.status !== 'DELIVERED') {
        throw new ApiFailure(409, 'HOSTING_NOT_DELIVERED', '仅已交付状态的托管记录可设置争议冻结');
      }
      await client.query(`UPDATE duplex_usimbox_hosting_claims
        SET dispute_frozen=$2,
            dispute_reason=CASE WHEN $2::boolean THEN $3 ELSE NULL END,
            dispute_frozen_at=CASE WHEN $2::boolean THEN now() ELSE NULL END,
            next_check_at=CASE WHEN NOT $2::boolean AND revocation_status='PENDING_NOTICE' THEN LEAST(next_check_at, COALESCE(revocation_effective_at, now())) ELSE next_check_at END,
            updated_at=now()
        WHERE id=$1`, [id, input.frozen, input.reason]);
      await recordTransition(client, id, 'DELIVERED', 'DELIVERED', actor,
        `${input.frozen ? 'DISPUTE_FROZEN' : 'DISPUTE_UNFROZEN'}:${input.reason}`);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'DUPLEX_HOSTING_DISPUTE_FREEZE',$2,$3,$4::jsonb,$5::jsonb)`, [
        actor, id, input.reason,
        JSON.stringify({ disputeFrozen: locked.dispute_frozen, disputeReason: locked.dispute_reason }),
        JSON.stringify({ disputeFrozen: input.frozen, disputeReason: input.frozen ? input.reason : null }),
      ]);
      const { rows: [fresh] } = await client.query<ClaimRow>(`${CLAIM_SELECT} WHERE c.id=$1`, [id]);
      return fresh!;
    });
    return toView(updated, this.pricing);
  }

  async release(userId: string, id: string, trigger: 'OWNER_REQUEST' | 'HOLD_EXPIRED' | 'BUYER_REVOKED' = 'OWNER_REQUEST') {
    this.assertEnabled();
    const result = await this.db.transaction(async client => {
      const row = await this.owned(userId, id, client);
      if (row.status === 'RELEASED' || row.status === 'RELEASE_REQUESTED') return row;
      if (row.status !== 'DELIVERED' || !row.lease_id || !row.number_id) throw new ApiFailure(409, 'CLAIM_NOT_RELEASABLE', '当前不能退托管');
      if (trigger === 'OWNER_REQUEST' && row.dispute_frozen) {
        throw new ApiFailure(409, 'HOSTING_DISPUTE_FROZEN', '当前托管记录处于争议冻结中，暂不可退托管，请联系客服核处');
      }
      if (trigger === 'BUYER_REVOKED') {
        if (row.dispute_frozen || row.revocation_status !== 'PENDING_NOTICE'
          || !row.revocation_effective_at || row.revocation_effective_at.getTime() > Date.now()) {
          return row;
        }
      }
      if (trigger === 'HOLD_EXPIRED' && row.dispute_frozen) return row;
      await lockOwnlineNumber(client, row.number_id);
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, [`duplex-send:${row.lease_id}`]);
      const requireHoldExpired = trigger === 'HOLD_EXPIRED';
      const lease = await client.query(`UPDATE ownline_leases SET status='RELEASED',released_at=COALESCE(released_at,clock_timestamp()),
        expires_at=LEAST(expires_at,GREATEST(started_at+interval '1 millisecond',clock_timestamp())),
        sip_revoked_at=NULL,sip_revoke_retry_at=now(),updated_at=now()
        WHERE id=$1 AND user_id=$2 AND number_id=$3 AND lease_source='USIMBOX_HOSTING'
          AND (NOT $4::boolean OR hold_until<=clock_timestamp())`, [row.lease_id, userId, row.number_id, requireHoldExpired]);
      if (!lease.rowCount) {
        if (trigger !== 'OWNER_REQUEST') return row;
        throw new ApiFailure(409, 'HOSTING_LEASE_CHANGED', '托管关联已变更');
      }
      await client.query('DELETE FROM ownline_lease_periods WHERE lease_id=$1 AND starts_at>=clock_timestamp()', [row.lease_id]);
      await client.query(`UPDATE ownline_lease_periods p SET ends_at=GREATEST(p.starts_at+interval '1 microsecond',l.expires_at)
        FROM ownline_leases l WHERE p.lease_id=l.id AND l.id=$1 AND p.ends_at>l.expires_at`, [row.lease_id]);
      await client.query(`UPDATE duplex_batch_jobs SET status='CANCELLED',last_error='HOSTING_RELEASED',completed_at=now(),updated_at=now()
        WHERE lease_id=$1 AND status IN ('RUNNING','PAUSED')`, [row.lease_id]);
      await client.query(`UPDATE duplex_outbound_messages SET status=CASE WHEN attempts>0 THEN 'UNCERTAIN' ELSE 'FAILED' END,
        error_code='HOSTING_RELEASED',claim_token=NULL,claim_deadline=NULL,updated_at=now() WHERE lease_id=$1 AND status='PENDING'`, [row.lease_id]);
      await client.query(`UPDATE duplex_autopilot_tasks SET status='SKIPPED' WHERE lease_id=$1 AND status IN ('PENDING','CLAIMED')`, [row.lease_id]);
      await client.query(`UPDATE duplex_usimbox_hosting_claims
        SET status='RELEASE_REQUESTED',
            revocation_status=CASE WHEN revocation_status='PENDING_NOTICE' THEN 'COMPLETED' ELSE revocation_status END,
            mms_renew_enabled=false,voice_renew_enabled=false,next_check_at=now(),updated_at=now()
        WHERE id=$1`, [id]);
      await recordTransition(client, id, 'DELIVERED', 'RELEASE_REQUESTED', trigger === 'OWNER_REQUEST' ? userId : null, trigger);
      return this.owned(userId, id, client);
    });
    return toView(result, this.pricing);
  }

  private async releaseSlot(row: ClaimRow) {
    if (row.slot_released_at) return true;
    if (this.mode === 'real') {
      if (!row.pc_order_id) {
        if (row.status !== 'FAILED') return false;
      } else {
        const token = this.assertUsableRealToken(await this.resolveHostingConnection(row.connection_id));
        const state = pcWriteOrderSchema.parse(await this.pcHttp.portWriteOrder(token, row.pc_order_id));
        if (state.orderId !== row.pc_order_id) throw new ApiFailure(502, 'PC_ORDER_MISMATCH', '云槽状态待核实');
        if (state.status !== 'RELEASED') {
          let releaseRejected = false;
          try {
            await this.pcHttp.portWriteRelease(token, row.pc_order_id);
          } catch (error) {
            if (row.status === 'FAILED' && state.status === 'FAILED' && !state.numberId
              && error instanceof PcHttpFailure && error.outcome === 'REJECTED') {
              releaseRejected = true;
            } else {
              throw error;
            }
          }
          const result = pcWriteOrderSchema.safeParse(await this.pcHttp.portWriteOrder(token, row.pc_order_id));
          if (!result.success || result.data.orderId !== row.pc_order_id) return false;
          const slotClean = result.data.status === 'RELEASED'
            || (row.status === 'FAILED' && result.data.status === 'FAILED' && !result.data.numberId && releaseRejected);
          if (!slotClean) return false;
        }
      }
    }
    await this.db.query('UPDATE duplex_usimbox_hosting_claims SET slot_released_at=now() WHERE id=$1', [row.id]);
    return true;
  }

  private async finishRelease(row: ClaimRow) {
    if (row.status === 'RELEASE_REQUESTED') {
      const gate = await this.db.query(`SELECT 1 FROM ownline_leases l WHERE l.id=$1 AND l.status='RELEASED'
        AND ($2::boolean OR l.sip_revoked_at>=LEAST(l.expires_at,l.released_at))
        AND NOT EXISTS (SELECT 1 FROM duplex_outbound_messages WHERE lease_id=l.id AND status='SUBMITTING')`,
      [row.lease_id, this.mode === 'mock']);
      if (!gate.rowCount) return;
    }
    if (row.lpa_consumed === null) return;
    if (row.lpa_consumed && !await this.releaseSlot(row)) return;
    await this.bridge.finish(row, row.lpa_consumed);
    await this.db.transaction(async client => {
      if (row.status === 'FAILED') {
        await client.query(`UPDATE duplex_usimbox_hosting_claims SET unlock_pending=false,updated_at=now() WHERE id=$1 AND status='FAILED'`, [row.id]);
      } else {
        const saved = await client.query(`UPDATE duplex_usimbox_hosting_claims SET status='RELEASED',released_at=now(),updated_at=now()
          WHERE id=$1 AND status='RELEASE_REQUESTED'`, [row.id]);
        if (saved.rowCount) await recordTransition(client, row.id, 'RELEASE_REQUESTED', 'RELEASED');
      }
    });
  }

  // Attach a provider order only after checking the immutable external reference. Never resubmit an ambiguous write.
  async reconcile(actor: string, id: string, input: z.infer<typeof reconcileSchema>) {
    this.assertEnabled();
    const { rows: [row] } = await this.db.query<ClaimRow>(`SELECT * FROM duplex_usimbox_hosting_claims
      WHERE id=$1 AND status='CONFIRMING' AND submit_started_at IS NOT NULL AND pc_order_id IS NULL`, [id]);
    if (!row) throw new ApiFailure(409, 'HOSTING_NOT_PENDING', '该写卡尝试无需核对');
    const access = this.assertUsableRealToken(await this.resolveHostingConnection(row.connection_id));
    const state = pcWriteOrderSchema.safeParse(await this.pcHttp.portWriteOrder(access, input.orderId));
    if (!state.success || state.data.orderId !== input.orderId || state.data.externalOrderId !== row.usimbox_order_id) {
      throw new ApiFailure(409, 'PC_ORDER_MISMATCH', '写卡订单与托管尝试不匹配');
    }
    await this.db.transaction(async client => {
      const saved = await client.query(`UPDATE duplex_usimbox_hosting_claims SET status='WRITING',pc_order_id=$2,
        updated_at=now(),next_check_at=now(),failure_code=NULL,failure_message=NULL
        WHERE id=$1 AND status='CONFIRMING' AND submit_started_at IS NOT NULL AND pc_order_id IS NULL`, [id, input.orderId]);
      if (!saved.rowCount) throw new ApiFailure(409, 'HOSTING_STATE_CHANGED', '托管状态已更新');
      await recordTransition(client, id, 'CONFIRMING', 'WRITING', actor, input.reason);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'DUPLEX_HOSTING_RECONCILE',$2,$3,$4::jsonb,$5::jsonb)`, [
        actor, id, input.reason,
        JSON.stringify({ status: row.status, pcOrderId: row.pc_order_id }),
        JSON.stringify({ status: 'WRITING', pcOrderId: input.orderId }),
      ]);
    });
    return { accepted: true };
  }

  // Terminal admin resolution for ambiguous writes (pre-order transport timeout or provider FAILED with unknown consumption).
  async resolveAmbiguous(actor: string, id: string, input: z.infer<typeof resolveSchema>) {
    this.assertEnabled();
    const { rows: [row] } = await this.db.query<ClaimRow>(
      `${CLAIM_SELECT} WHERE c.id=$1`, [id]);
    if (!row) throw new ApiFailure(404, 'CLAIM_NOT_FOUND', '托管记录不存在');
    const preOrderAmbiguous = row.status === 'CONFIRMING' && row.submit_started_at !== null && !row.pc_order_id;
    const failedUnknownAmbiguous = row.status === 'WRITING' && row.pc_order_id !== null;
    if (!preOrderAmbiguous && !failedUnknownAmbiguous) {
      throw new ApiFailure(409, 'HOSTING_NOT_AMBIGUOUS', '仅允许核销待核实的写卡尝试');
    }
    if (failedUnknownAmbiguous && this.mode === 'real') {
      const access = this.assertUsableRealToken(await this.resolveHostingConnection(row.connection_id));
      const state = pcWriteOrderSchema.safeParse(await this.pcHttp.portWriteOrder(access, row.pc_order_id!));
      if (!state.success || state.data.orderId !== row.pc_order_id || state.data.status !== 'FAILED') {
        throw new ApiFailure(409, 'PC_ORDER_NOT_FAILED', '上游写卡单尚未处于 FAILED 终态，禁止人工核销');
      }
      if (state.data.lpaConsumed === true && input.outcome === 'UNUSED_UNLOCK') {
        throw new ApiFailure(409, 'LPA_ALREADY_CONSUMED', '上游已确认 LPA 已消耗，禁止按未消耗解锁');
      }
    }
    const consumed = input.outcome === 'CONSUMED_REISSUE';
    const failureCode = consumed ? 'ADMIN_RESOLVED_CONSUMED' : 'ADMIN_RESOLVED_UNUSED';
    const failureMessage = consumed ? '经人工核实激活码已消耗且未交付，已退回预留并通知 USIMBox 换发' : '经人工核实未消耗激活码，已退回预留并通知 USIMBox 解锁';
    const updated = await this.db.transaction(async client => {
      const { rows: [saved] } = await client.query<ClaimRow>(`UPDATE duplex_usimbox_hosting_claims
        SET status='FAILED',lpa_consumed=$2,unlock_pending=true,failure_code=$3,failure_message=$4,
            updated_at=now(),next_check_at=now()
        WHERE id=$1 AND status=$5
          AND (($5='CONFIRMING' AND submit_started_at IS NOT NULL AND pc_order_id IS NULL)
            OR ($5='WRITING' AND pc_order_id IS NOT NULL))
        RETURNING *`, [id, consumed, failureCode, failureMessage, row.status]);
      if (!saved) throw new ApiFailure(409, 'HOSTING_STATE_CHANGED', '托管状态已更新');
      await voidHosting(client, id);
      await recordTransition(client, id, row.status, 'FAILED', actor, `${failureCode}: ${input.reason}`);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'DUPLEX_HOSTING_RESOLVE',$2,$3,$4::jsonb,$5::jsonb)`, [
        actor, id, input.reason,
        JSON.stringify({ status: row.status, pcOrderId: row.pc_order_id, lpaConsumed: row.lpa_consumed }),
        JSON.stringify({ status: 'FAILED', outcome: input.outcome, lpaConsumed: consumed, unlockPending: true }),
      ]);
      return saved;
    });
    return toView(updated, this.pricing);
  }

  async runBackgroundSweep(): Promise<void> {
    if (this.environment.siteId !== 'duplex' || !this.environment.values.USIMBOX_HOSTING_ENABLED) return;
    await this.db.query('DELETE FROM duplex_hosting_verifications WHERE expires_at<=now()');
    await this.db.query('DELETE FROM duplex_hosting_bridge_requests WHERE expires_at<=now()');
    await this.db.query(`UPDATE ownline_leases SET status='HELD',updated_at=now() WHERE lease_source='USIMBOX_HOSTING'
      AND status='ACTIVE' AND expires_at<=now()`);
    const { rows } = await this.db.query<ClaimRow>(`WITH due AS (
      SELECT c.id FROM duplex_usimbox_hosting_claims c WHERE c.next_check_at<=now() AND (
        (c.status='CONFIRMING' AND c.target_email_hash IS NOT NULL AND (c.submit_started_at IS NULL OR c.failure_code IS NULL))
        OR (c.status='WRITING' AND c.pc_order_id IS NOT NULL) OR c.status='RELEASE_REQUESTED' OR c.unlock_pending
        OR (c.status='DELIVERED' AND NOT c.dispute_frozen AND (
          (c.revocation_status='PENDING_NOTICE' AND c.revocation_effective_at<=now())
          OR (c.paid_until IS NOT NULL AND EXISTS (
            SELECT 1 FROM ownline_leases l WHERE l.id=c.lease_id AND l.hold_until<=now()))
        )))
      ORDER BY c.next_check_at,c.id LIMIT 25 FOR UPDATE SKIP LOCKED)
      UPDATE duplex_usimbox_hosting_claims c SET next_check_at=now()+interval '30 seconds'
      FROM due WHERE due.id=c.id RETURNING c.*`);
    for (const row of rows) {
      try {
        if (row.status === 'DELIVERED') {
          const buyerRevDue = !row.dispute_frozen && row.revocation_status === 'PENDING_NOTICE'
            && row.revocation_effective_at !== null && row.revocation_effective_at.getTime() <= Date.now();
          await this.release(row.user_id, row.id, buyerRevDue ? 'BUYER_REVOKED' : 'HOLD_EXPIRED');
        }
        else if (row.status === 'RELEASE_REQUESTED' || row.unlock_pending) await this.finishRelease(row);
        else if (row.status === 'WRITING') await this.syncAndReturnClaim(row);
        else if (row.submit_started_at) await this.db.query(`UPDATE duplex_usimbox_hosting_claims
          SET failure_code='PC_WRITE_UNCONFIRMED',failure_message='写卡结果待核实，请联系客服，切勿重复提交',updated_at=now()
          WHERE id=$1 AND status='CONFIRMING'`, [row.id]);
        else await this.submit(row);
      } catch {
        console.warn('USIMBox hosting reconciliation pending', { claimId: row.id, status: row.status });
      }
    }
    // Pull-refresh stale or UNKNOWN delivered native snapshots as a safety net when outbound sync-plan pushes are delayed.
    const { rows: stale } = await this.db.query<ClaimRow>(`WITH picked AS (
      SELECT id FROM duplex_usimbox_hosting_claims
      WHERE status='DELIVERED' AND next_check_at<=now()
        AND (
          native_valid_until IS NULL OR native_valid_until<=now()
          OR native_mms_status='UNKNOWN' OR native_voice_status='UNKNOWN'
        )
      ORDER BY native_valid_until NULLS FIRST, id LIMIT 10 FOR UPDATE SKIP LOCKED)
      UPDATE duplex_usimbox_hosting_claims c SET next_check_at=now()+interval '5 minutes'
      FROM picked WHERE picked.id=c.id RETURNING c.*`);
    for (const row of stale) {
      try { await this.refreshNativeStatus(row); }
      catch { console.warn('USIMBox hosting stale snapshot refresh deferred', { claimId: row.id }); }
    }
  }

  private async syncAndReturnClaim(row: ClaimRow) {
    if (!row.pc_order_id) return;
    if (this.mode === 'mock') {
      const digits = sha256Hex(row.line_ref).replace(/[^0-9]/g, '').padEnd(10, '5');
      const phone = `+1${(Number(digits[0]) % 8) + 2}${digits.slice(1, 3)}${(Number(digits[3]) % 8) + 2}${digits.slice(4, 10)}`;
      return this.applyPcWriteState(row, {
        orderId: row.pc_order_id, status: 'DELIVERED', numberId: String(900000 + (parseInt(digits.slice(0, 5), 10) % 90000)),
        phoneNumber: phone, iccid: row.iccid, lpaConsumed: true, expiresAt: new Date(Date.now() + 365 * 86_400_000).toISOString(),
        mmsSupported: true, voiceSupported: true,
      });
    }
    const token = this.assertUsableRealToken(await this.resolveHostingConnection(row.connection_id));
    const state = pcWriteOrderSchema.parse(await this.pcHttp.portWriteOrder(token, row.pc_order_id));
    if (state.orderId !== row.pc_order_id || (state.externalOrderId && state.externalOrderId !== row.usimbox_order_id)) {
      throw new ApiFailure(502, 'PC_ORDER_MISMATCH', '写卡订单待核实');
    }
    await this.applyPcWriteState(row, state);
  }

  /** Atomically materializes the user's private hosted number + lease with strict ownership and constraint guards. */
  private async applyPcWriteState(row: ClaimRow, state: z.infer<typeof pcWriteOrderSchema>) {
    if (state.status === 'FAILED') {
      if (state.lpaConsumed === undefined || state.lpaConsumed === null) return;
      return this.failWrite(row, state.lpaConsumed, 'PC_WRITE_FAILED');
    }
    if (state.status !== 'DELIVERED' || !state.numberId || !state.phoneNumber) return;
    if (state.iccid && row.iccid && state.iccid !== row.iccid) throw new ApiFailure(409, 'ICCID_MISMATCH', '卡片信息待核实');
    const normalizedPhone = normalizePhone(state.phoneNumber);
    const parsedExpiryMs = state.expiresAt ? Date.parse(state.expiresAt) : Number.NaN;
    const externalNumberId = state.numberId;
    const validIccid = sanitizeIccid(state.iccid);

    await this.db.transaction(async client => {
      const { rows: [locked] } = await client.query<ClaimRow>(
        'SELECT * FROM duplex_usimbox_hosting_claims WHERE id = $1 FOR UPDATE',
        [row.id],
      );
      if (!locked || locked.status !== 'WRITING') return locked ?? row;

      const { rows: [account] } = await client.query<{ id: string; provider: string }>(
        `SELECT id, provider FROM upstream_accounts WHERE id=$1 AND connection_purpose='USIMBOX_HOSTING' FOR SHARE`,
        [locked.connection_id],
      );
      if (!account) throw new ApiFailure(503, 'HOSTING_CONNECTION_UNAVAILABLE', '官方托管账号不存在');

      // Check existing phone_numbers row first so we NEVER hijack another account's or active retail buyer's number.
      const { rows: [existingPhone] } = await client.query<{ id: string; upstream_account_id: string }>(
        'SELECT id, upstream_account_id FROM phone_numbers WHERE phone_number = $1 FOR UPDATE',
        [normalizedPhone],
      );
      let numberId: string;
      const start = new Date();
      const paidUntil = new Date(start.getTime() + PERIOD_MS);
      // PinClode has already consumed the LPA and returned DELIVERED; never reject delivery over native/slot term skew.
      // Only persist explicit PinClode slot expiry; do not copy USIMBox native 30d expiry onto cloud slot resource_expires_at.
      const targetExpiry = (state.expiresAt && Number.isFinite(parsedExpiryMs))
        ? new Date(parsedExpiryMs)
        : null;

      if (existingPhone) {
        if (existingPhone.upstream_account_id !== account.id) {
          throw new ApiFailure(409, 'HOSTED_NUMBER_ACCOUNT_CONFLICT', '该号码已归属其他通道账号，无法绑定');
        }
        await lockOwnlineNumber(client, existingPhone.id);
        const { rowCount: occupied } = await client.query(
          `SELECT 1 FROM ownline_leases WHERE number_id = $1 AND status IN ('ACTIVE', 'HELD')
           UNION ALL
           SELECT 1 FROM ownline_lease_periods WHERE number_id = $1 AND ends_at > clock_timestamp()
           UNION ALL
           SELECT 1 FROM ownline_number_locks WHERE number_id = $1 AND expires_at > clock_timestamp()
           UNION ALL
           SELECT 1 FROM duplex_number_entitlements WHERE number_id = $1 AND expires_at > clock_timestamp()
           LIMIT 1`,
          [existingPhone.id],
        );
        if (occupied) {
          throw new ApiFailure(409, 'HOSTED_NUMBER_OCCUPIED', '该号码当前处于占用状态，无法重复绑定');
        }
        await client.query(
          `UPDATE phone_numbers
           SET source_missing = false, resource_status = 'ONLINE', resource_expires_at = $2,
               sale_enabled = false, manual_hold = true,
               pc_mms_supported = COALESCE($3, pc_mms_supported),
               pc_voice_supported = COALESCE($4, pc_voice_supported)
           WHERE id = $1`,
          [existingPhone.id, targetExpiry, state.mmsSupported ?? null, state.voiceSupported ?? null],
        );
        numberId = existingPhone.id;
      } else {
        const { rows: [createdNumber] } = await client.query<{ id: string }>(
          `INSERT INTO phone_numbers(
             upstream_account_id, region_id, phone_number, resource_status, resource_expires_at,
             pc_capabilities, capability, sale_enabled, manual_hold, pc_mms_supported, pc_voice_supported
           )
           VALUES($1, 'us', $2, 'ONLINE', $3, $4, 'RECEIVE', false, true, $5, $6)
           RETURNING id`,
          [account.id, normalizedPhone, targetExpiry, ['NUMBER_LEASE'], state.mmsSupported ?? null, state.voiceSupported ?? null],
        );
        numberId = createdNumber!.id;
        await lockOwnlineNumber(client, numberId);
      }

      // Ensure the number can never remain listed in any retail shop catalog.
      await client.query(
        'UPDATE ownline_number_listings SET listed = false, updated_at = now() WHERE number_id = $1 AND listed = true',
        [numberId],
      );

      // Verify or insert provider_resource_bindings explicitly (never silently drop a mismatched external_number_id).
      const { rows: [existingBinding] } = await client.query<{ number_id: string; external_number_id: string }>(
        `SELECT number_id, external_number_id FROM provider_resource_bindings
         WHERE provider = $1 AND (external_number_id = $2 OR number_id = $3) FOR UPDATE`,
        [account.provider, externalNumberId, numberId],
      );
      if (existingBinding) {
        if (existingBinding.number_id !== numberId || existingBinding.external_number_id !== externalNumberId) {
          throw new ApiFailure(409, 'HOSTED_NUMBER_BINDING_CONFLICT', '上游号码绑定冲突，请联系管理员核查');
        }
      } else {
        await client.query(
          `INSERT INTO provider_resource_bindings(provider, external_number_id, number_id, external_project_id)
           VALUES($1, $2, $3, NULL)`,
          [account.provider, externalNumberId, numberId],
        );
      }

      const { rows: [lease] } = await client.query<{ id: string }>(`INSERT INTO ownline_leases(
        user_id,number_id,shop_id,status,started_at,expires_at,hold_until,capability_tier,lease_source,sip_revoked_at,sip_revoke_outcome)
        VALUES($1,$2,$3,'ACTIVE',$4,$5,$5::timestamptz+$6::int*interval '24 hours','SEND','USIMBOX_HOSTING',$4,'NO_VOICE_GRANTED') RETURNING id`,
      [locked.user_id, numberId, locked.shop_id, start, paidUntil, locked.hold_days]);
      await client.query(`INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,days,starts_at,ends_at)
        VALUES($1,$2,$3,30,$4,$5)`, [lease!.id, numberId, locked.user_id, start, paidUntil]);
      await captureHosting(client, locked.id);
      await client.query(`UPDATE duplex_usimbox_hosting_claims SET status='DELIVERED',pc_external_number_id=$2,
        phone_number=$3,iccid=COALESCE($4,iccid),number_id=$5,lease_id=$6,lpa_consumed=true,delivered_at=$7,
        paid_until=$8,updated_at=now() WHERE id=$1`, [locked.id, externalNumberId, normalizedPhone, validIccid, numberId, lease!.id, start, paidUntil]);
      await recordTransition(client, locked.id, 'WRITING', 'DELIVERED');
    });
  }
}

@Injectable()
export class DuplexUsimboxHostingWorker implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly hosting: DuplexUsimboxHostingService) {}

  onModuleInit() {
    this.timer = setInterval(() => { void this.tick(); }, 15_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.hosting.runBackgroundSweep();
    } catch {
      console.warn('USIMBox hosting sweep failed');
    } finally {
      this.running = false;
    }
  }
}

@Controller('duplex/usimbox')
@UseGuards(SessionGuard)
export class DuplexUsimboxHostingController {
  constructor(private readonly hosting: DuplexUsimboxHostingService) {}

  @Post('claim/email-code')
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  async sendCode(@Req() req: SessionRequest, @Body(new SchemaPipe(tokenBodySchema)) body: z.infer<typeof tokenBodySchema>) {
    return { data: await this.hosting.sendCode(req.user.id, body.token, req.ip) };
  }

  @Post('claim/preview')
  @Throttle({ default: { ttl: 60000, limit: 30 } })
  async preview(
    @Req() req: SessionRequest,
    @Body(new SchemaPipe(previewBodySchema)) body: z.infer<typeof previewBodySchema>,
  ) {
    return { data: await this.hosting.preview(req.user.id, body) };
  }

  @Post('claim/confirm')
  @Throttle({ default: { ttl: 60000, limit: 15 } })
  async confirm(
    @Req() req: SessionRequest,
    @Body(new SchemaPipe(confirmBodySchema)) body: z.infer<typeof confirmBodySchema>,
  ) {
    return { data: await this.hosting.confirm(req.user.id, body) };
  }

  @Get('claims')
  @Throttle({ default: { ttl: 60000, limit: 60 } })
  async list(@Req() req: SessionRequest) {
    return { data: { items: await this.hosting.list(req.user.id) } };
  }

  @Get('claims/:id')
  @Throttle({ default: { ttl: 60000, limit: 60 } })
  async detail(@Req() req: SessionRequest, @Param('id', uuidPipe) id: string) {
    return { data: await this.hosting.detail(req.user.id, id) };
  }

  @Post('claims/:id/refresh')
  @Throttle({ default: { ttl: 60000, limit: 6 } })
  async refresh(@Req() req: SessionRequest, @Param('id', uuidPipe) id: string) {
    return { data: await this.hosting.refreshClaimForUser(req.user.id, id) };
  }

  @Post('claims/:id/addons')
  @Throttle({ default: { ttl: 60000, limit: 15 } })
  async buyAddon(@Req() req: SessionRequest, @Param('id', uuidPipe) id: string,
    @Body(new SchemaPipe(buyAddonBodySchema)) body: z.infer<typeof buyAddonBodySchema>) {
    return { data: await this.hosting.buyAddon(req.user.id, id, body) };
  }

  @Post('claims/:id/addons/renew')
  @Throttle({ default: { ttl: 60000, limit: 20 } })
  async setAddonRenewal(@Req() req: SessionRequest, @Param('id', uuidPipe) id: string,
    @Body(new SchemaPipe(toggleAddonRenewalSchema)) body: z.infer<typeof toggleAddonRenewalSchema>) {
    return { data: await this.hosting.setAddonRenewal(req.user.id, id, body) };
  }

  @Post('claims/:id/renew')
  @Throttle({ default: { ttl: 60000, limit: 15 } })
  async renew(@Req() req: SessionRequest, @Param('id', uuidPipe) id: string,
    @Body(new SchemaPipe(renewBodySchema)) body: z.infer<typeof renewBodySchema>) {
    return { data: await this.hosting.renew(req.user.id, id, body) };
  }

  @Post('claims/:id/reconcile')
  @UseGuards(AdminGuard)
  async reconcile(@Req() req: SessionRequest, @Param('id', uuidPipe) id: string,
    @Body(new SchemaPipe(reconcileSchema)) body: z.infer<typeof reconcileSchema>) {
    return { data: await this.hosting.reconcile(req.user.id, id, body) };
  }

  @Post('claims/:id/resolve')
  @UseGuards(AdminGuard)
  async resolve(@Req() req: SessionRequest, @Param('id', uuidPipe) id: string,
    @Body(new SchemaPipe(resolveSchema)) body: z.infer<typeof resolveSchema>) {
    return { data: await this.hosting.resolveAmbiguous(req.user.id, id, body) };
  }

  @Post('claims/:id/dispute-freeze')
  @UseGuards(AdminGuard)
  async disputeFreeze(@Req() req: SessionRequest, @Param('id', uuidPipe) id: string,
    @Body(new SchemaPipe(disputeFreezeSchema)) body: z.infer<typeof disputeFreezeSchema>) {
    return { data: await this.hosting.setDisputeFreeze(req.user.id, id, body) };
  }

  @Post('claims/:id/release')
  @Throttle({ default: { ttl: 60000, limit: 15 } })
  async release(@Req() req: SessionRequest, @Param('id', uuidPipe) id: string) {
    return { data: await this.hosting.release(req.user.id, id, 'OWNER_REQUEST') };
  }
}

type RawSyncRequest = Request & { rawBody?: Buffer };

@Controller('internal/hosting')
@SkipThrottle()
export class DuplexInternalHostingController {
  constructor(private readonly hosting: DuplexUsimboxHostingService) {}

  private rawAndPath(request: RawSyncRequest) {
    const raw = request.rawBody ?? (Buffer.isBuffer(request.body) ? request.body : undefined);
    if (!raw) throw new ApiFailure(415, 'WEBHOOK_RAW_BODY_REQUIRED', 'Bridge request requires its raw request body');
    const requestPath = (request.originalUrl ?? request.url).split('?')[0]!;
    return { raw, requestPath };
  }

  @Post('sync-plan')
  @SignedWebhook()
  async syncPlan(
    @Req() request: RawSyncRequest,
    @Headers('x-noonping-timestamp') timestamp: string | undefined,
    @Headers('x-noonping-signature') signature: string | undefined,
  ) {
    const { raw, requestPath } = this.rawAndPath(request);
    return this.hosting.receiveSyncPlan(raw, timestamp, signature, requestPath);
  }

  @Post('revoke-request')
  @SignedWebhook()
  async revokeRequest(
    @Req() request: RawSyncRequest,
    @Headers('x-noonping-timestamp') timestamp: string | undefined,
    @Headers('x-noonping-signature') signature: string | undefined,
  ) {
    const { raw, requestPath } = this.rawAndPath(request);
    return this.hosting.receiveRevokeRequest(raw, timestamp, signature, requestPath);
  }

  @Post('revoke-cancel')
  @SignedWebhook()
  async revokeCancel(
    @Req() request: RawSyncRequest,
    @Headers('x-noonping-timestamp') timestamp: string | undefined,
    @Headers('x-noonping-signature') signature: string | undefined,
  ) {
    const { raw, requestPath } = this.rawAndPath(request);
    return this.hosting.receiveRevokeCancel(raw, timestamp, signature, requestPath);
  }
}
