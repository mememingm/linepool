import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AdminGuard } from '../administration.js';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';

export const VOUCHER_SOURCE_CHANNELS = ['OWNLINE_UPGRADE', 'USIMBOX_HOSTING', 'OFFICIAL_PROMO'] as const;
export type VoucherSourceChannel = (typeof VOUCHER_SOURCE_CHANNELS)[number];

export const VOUCHER_TARGET_SERVICES = ['HOSTING_BASE', 'HOSTING_ADDON', 'RETAIL_RENT', 'AI_ADDON'] as const;
export type VoucherTargetService = (typeof VOUCHER_TARGET_SERVICES)[number];

export type VoucherBusinessRefType = 'HOSTING_CLAIM' | 'HOSTING_ADDON' | 'RETAIL_ORDER' | 'AI_PASS';
export type VoucherRedemptionStatus = 'RESERVED' | 'CONSUMED' | 'RELEASED' | 'VOIDED_REFUND';

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_PATTERN = /^[A-Z0-9-]{6,32}$/;
const uuidPipe = new SchemaPipe(z.string().uuid());

export const voucherValidateSchema = z.strictObject({
  code: z.string().trim().min(6).max(32),
  targetService: z.enum(VOUCHER_TARGET_SERVICES),
  orderPoints: z.number().int().min(1).max(1_000_000),
});

export const adminCreateVoucherCampaignSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  sourceChannel: z.enum(VOUCHER_SOURCE_CHANNELS).default('OFFICIAL_PROMO'),
  targetService: z.enum(VOUCHER_TARGET_SERVICES),
  discountPoints: z.number().int().min(1).max(100_000),
  minOrderPoints: z.number().int().min(0).max(1_000_000).default(0),
  maxTotalUses: z.number().int().min(1).max(1_000_000).default(1000),
  startsAt: z.string().datetime().nullable().optional(),
  endsAt: z.string().datetime().nullable().optional(),
});

export const adminUpdateVoucherCampaignSchema = z.strictObject({
  enabled: z.boolean().optional(),
  maxTotalUses: z.number().int().min(1).max(1_000_000).optional(),
  startsAt: z.string().datetime().nullable().optional(),
  endsAt: z.string().datetime().nullable().optional(),
});

export const adminGenerateVoucherCodesSchema = z.strictObject({
  sharedCode: z.string().trim().toUpperCase().regex(CODE_PATTERN).optional(),
  maxUses: z.number().int().min(1).max(100_000).optional(),
  count: z.number().int().min(1).max(500).optional(),
  assignedUserId: z.string().uuid().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
}).refine(
  v => (Boolean(v.sharedCode) && typeof v.maxUses === 'number' && v.count === undefined)
    || (!v.sharedCode && typeof v.count === 'number' && v.maxUses === undefined),
  { message: 'Provide either (sharedCode + maxUses) or (count)' },
);

export type VoucherSignals = { ip: string | null; device: string | null };

export type VoucherQuote = {
  voucherId: string;
  campaignId: string;
  code: string;
  campaignName: string;
  sourceChannel: VoucherSourceChannel;
  targetService: VoucherTargetService;
  orderPoints: number;
  discountPoints: number;
  netPricePoints: number;
  nonCashDisclosure: string;
};

type VoucherJoinRow = {
  voucher_id: string;
  campaign_id: string;
  code: string;
  voucher_max_uses: number;
  voucher_used_count: number;
  voucher_enabled: boolean;
  voucher_expires_at: Date | null;
  assigned_user_id: string | null;
  campaign_name: string;
  source_channel: VoucherSourceChannel;
  target_service: VoucherTargetService;
  discount_points: number;
  min_order_points: number;
  campaign_max_uses: number;
  campaign_used_count: number;
  campaign_enabled: boolean;
  starts_at: Date | null;
  ends_at: Date | null;
};

const NON_CASH_DISCLOSURE = '本服务抵扣券仅由 NoonPing 官方承担营销成本，仅限抵扣指定服务单次核销，不可提现、不可转余额、不可跨站转移，退款时不折现且不重复发放。';

function normalizeCode(raw: string): string {
  const code = raw.trim().toUpperCase();
  if (!CODE_PATTERN.test(code)) {
    throw new ApiFailure(404, 'VOUCHER_INVALID', '服务抵扣券无效或不存在');
  }
  return code;
}

function hashSignal(salt: string, value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return createHash('sha256').update(`${salt}:${trimmed}`).digest('hex');
}

function mapUniqueViolation(error: unknown): ApiFailure | null {
  if (typeof error !== 'object' || error === null || !('code' in error) || (error as { code?: string }).code !== '23505') {
    return null;
  }
  const constraint = 'constraint' in error ? String((error as { constraint?: string }).constraint ?? '') : '';
  if (constraint === 'duplex_voucher_redemptions_campaign_user_uq') {
    return new ApiFailure(409, 'VOUCHER_ALREADY_REDEEMED', '该活动抵扣券每个账号仅限核销一次');
  }
  if (constraint === 'duplex_voucher_redemptions_campaign_device_uq') {
    return new ApiFailure(409, 'VOUCHER_DEVICE_ALREADY_REDEEMED', '该设备已核销过同活动抵扣券');
  }
  if (constraint === 'duplex_voucher_redemptions_business_ref_type_business_ref_i_key') {
    return new ApiFailure(409, 'VOUCHER_ALREADY_APPLIED', '该笔订单已绑定服务抵扣券');
  }
  return null;
}

/**
 * Phase 3 Target-Site Service Vouchers for NoonPing (T21).
 *
 * Hard boundaries:
 * - Strictly scoped to `SITE_ID === 'duplex'`.
 * - Vouchers discount eligible NoonPing services directly at checkout/confirm; NEVER credit wallet cash or bonus balance.
 * - Single-use per campaign per user/device enforced by DB partial unique indexes (concurrency-safe under races).
 * - Pre-delivery explicit failure releases `RESERVED -> RELEASED`; post-delivery refund marks `CONSUMED -> VOIDED_REFUND`
 *   (never refunds discount as cash and never re-enables voucher for loop redemption).
 */
@Injectable()
export class DuplexVoucherService {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  signalsFromRequest(request: Request): VoucherSignals {
    // Dedicated campaign signal salt (never reuse cross-site USIMBOX_BRIDGE_SECRET).
    const salt = this.environment.values.OWNLINE_SIGNAL_SALT || 'duplex-voucher-signal';
    const ip = request.ip || request.socket?.remoteAddress || undefined;
    const rawDevice = typeof request.headers['x-device-id'] === 'string' ? request.headers['x-device-id'].trim() : '';
    const device = rawDevice.length >= 8 && rawDevice.length <= 128 ? rawDevice : undefined;
    return {
      ip: hashSignal(`${salt}:ip`, ip),
      device: hashSignal(`${salt}:device`, device),
    };
  }

  private async assertEligibleBuyer(client: Pick<PoolClient, 'query'>, userId: string) {
    const { rows: [user] } = await client.query<{
      role: string; auth_kind: string; account_status: string; shop_id: string | null;
      is_b2b_member: boolean; is_official_member: boolean;
    }>(
      `SELECT u.role, u.auth_kind, u.account_status, u.shop_id,
              EXISTS(SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=u.id) AS is_b2b_member,
              EXISTS(SELECT 1 FROM duplex_official_team_members otm WHERE otm.user_id=u.id) AS is_official_member
         FROM users u WHERE u.id=$1`,
      [userId],
    );
    if (!user || user.role !== 'USER' || user.auth_kind !== 'LOCAL' || user.shop_id !== null) {
      throw new ApiFailure(403, 'SELF_SERVICE_REQUIRED', '仅官方自助账号可使用服务抵扣券');
    }
    if (user.account_status !== 'ACTIVE') {
      throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', '账号状态异常，无法使用服务抵扣券');
    }
    if (user.is_b2b_member || user.is_official_member) {
      throw new ApiFailure(403, 'TEAM_MANAGED_ACCOUNT', '团队成员账号不可核销个人服务抵扣券');
    }
  }

  private evaluateRow(
    row: VoucherJoinRow | undefined,
    userId: string,
    targetService: VoucherTargetService,
    orderPoints: number,
  ): VoucherQuote {
    if (!row) throw new ApiFailure(404, 'VOUCHER_INVALID', '服务抵扣券无效或不存在');
    const now = Date.now();
    if (!row.campaign_enabled || !row.voucher_enabled) {
      throw new ApiFailure(410, 'VOUCHER_DISABLED', '该服务抵扣券活动已停用');
    }
    if (row.starts_at && row.starts_at.getTime() > now) {
      throw new ApiFailure(409, 'VOUCHER_NOT_STARTED', '该服务抵扣券活动尚未开始');
    }
    if ((row.ends_at && row.ends_at.getTime() <= now) || (row.voucher_expires_at && row.voucher_expires_at.getTime() <= now)) {
      throw new ApiFailure(410, 'VOUCHER_EXPIRED', '该服务抵扣券已过期');
    }
    if (row.assigned_user_id && row.assigned_user_id !== userId) {
      throw new ApiFailure(403, 'VOUCHER_USER_MISMATCH', '该服务抵扣券仅限指定账号使用');
    }
    if (row.target_service !== targetService) {
      throw new ApiFailure(409, 'VOUCHER_SERVICE_MISMATCH', '该服务抵扣券不适用于当前服务类型');
    }
    if (orderPoints < row.min_order_points) {
      throw new ApiFailure(409, 'VOUCHER_MIN_ORDER_NOT_MET', `该抵扣券需订单满 ${(row.min_order_points / 100).toFixed(2)} USD 可用`);
    }
    if (row.voucher_used_count >= row.voucher_max_uses || row.campaign_used_count >= row.campaign_max_uses) {
      throw new ApiFailure(409, 'VOUCHER_EXHAUSTED', '该服务抵扣券已核销完毕');
    }
    const discountPoints = Math.min(row.discount_points, orderPoints);
    if (discountPoints <= 0) {
      throw new ApiFailure(409, 'VOUCHER_NOT_APPLICABLE', '当前订单金额不可使用抵扣券');
    }
    return {
      voucherId: row.voucher_id,
      campaignId: row.campaign_id,
      code: row.code,
      campaignName: row.campaign_name,
      sourceChannel: row.source_channel,
      targetService: row.target_service,
      orderPoints,
      discountPoints,
      netPricePoints: orderPoints - discountPoints,
      nonCashDisclosure: NON_CASH_DISCLOSURE,
    };
  }

  /** Read-only validation & quote preview (never mutates usage or credits wallet). */
  async validateForUser(
    userId: string,
    rawCode: string,
    targetService: VoucherTargetService,
    orderPoints: number,
    signals?: VoucherSignals,
  ): Promise<VoucherQuote> {
    this.requireSite();
    const code = normalizeCode(rawCode);
    return this.db.transaction(async client => {
      await this.assertEligibleBuyer(client, userId);
      const { rows: [row] } = await client.query<VoucherJoinRow>(
        `SELECT v.id AS voucher_id, v.campaign_id, v.code, v.max_uses AS voucher_max_uses,
                v.used_count AS voucher_used_count, v.enabled AS voucher_enabled,
                v.expires_at AS voucher_expires_at, v.assigned_user_id,
                c.name AS campaign_name, c.source_channel, c.target_service,
                c.discount_points, c.min_order_points, c.max_total_uses AS campaign_max_uses,
                c.used_count AS campaign_used_count, c.enabled AS campaign_enabled,
                c.starts_at, c.ends_at
           FROM duplex_vouchers v
           JOIN duplex_voucher_campaigns c ON c.id = v.campaign_id
          WHERE v.code = $1`,
        [code],
      );
      const quote = this.evaluateRow(row, userId, targetService, orderPoints);
      const { rows: [dup] } = await client.query<{ user_used: boolean; device_used: boolean }>(
        `SELECT COALESCE(bool_or(user_id = $2), false) AS user_used,
                COALESCE(bool_or($3::text IS NOT NULL AND device_hash = $3), false) AS device_used
           FROM duplex_voucher_redemptions
          WHERE campaign_id = $1 AND status IN ('RESERVED', 'CONSUMED', 'VOIDED_REFUND')`,
        [quote.campaignId, userId, signals?.device ?? null],
      );
      if (dup?.user_used) {
        throw new ApiFailure(409, 'VOUCHER_ALREADY_REDEEMED', '该活动抵扣券每个账号仅限核销一次');
      }
      if (dup?.device_used) {
        throw new ApiFailure(409, 'VOUCHER_DEVICE_ALREADY_REDEEMED', '该设备已核销过同活动抵扣券');
      }
      return quote;
    });
  }

  /** Atomically reserves a voucher inside the caller's checkout/confirm transaction (concurrency-safe). */
  async reserveInTx(
    client: PoolClient,
    params: {
      userId: string;
      rawCode: string;
      targetService: VoucherTargetService;
      businessRefType: VoucherBusinessRefType;
      businessRefId: string;
      orderPoints: number;
      signals?: VoucherSignals;
    },
  ): Promise<VoucherQuote & { redemptionId: string }> {
    this.requireSite();
    const code = normalizeCode(params.rawCode);
    await this.assertEligibleBuyer(client, params.userId);
    // Consistent lock order: duplex_vouchers -> duplex_voucher_campaigns -> duplex_voucher_redemptions.
    const { rows: [voucherLock] } = await client.query<{ id: string; campaign_id: string }>(
      'SELECT id, campaign_id FROM duplex_vouchers WHERE code = $1 FOR UPDATE',
      [code],
    );
    if (!voucherLock) {
      throw new ApiFailure(404, 'VOUCHER_INVALID', '服务抵扣券无效或不存在');
    }
    const { rows: [row] } = await client.query<VoucherJoinRow>(
      `SELECT v.id AS voucher_id, v.campaign_id, v.code, v.max_uses AS voucher_max_uses,
              v.used_count AS voucher_used_count, v.enabled AS voucher_enabled,
              v.expires_at AS voucher_expires_at, v.assigned_user_id,
              c.name AS campaign_name, c.source_channel, c.target_service,
              c.discount_points, c.min_order_points, c.max_total_uses AS campaign_max_uses,
              c.used_count AS campaign_used_count, c.enabled AS campaign_enabled,
              c.starts_at, c.ends_at
         FROM duplex_vouchers v
         JOIN duplex_voucher_campaigns c ON c.id = v.campaign_id
        WHERE v.id = $1 FOR UPDATE OF c`,
      [voucherLock.id],
    );
    const quote = this.evaluateRow(row, params.userId, params.targetService, params.orderPoints);
    const redemptionId = randomUUID();
    try {
      await client.query(
        `INSERT INTO duplex_voucher_redemptions(
           id, voucher_id, campaign_id, user_id, target_service,
           business_ref_type, business_ref_id, order_points, discount_points, net_paid_points,
           status, device_hash, ip_hash
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'RESERVED',$11,$12)`,
        [
          redemptionId, quote.voucherId, quote.campaignId, params.userId, params.targetService,
          params.businessRefType, params.businessRefId, quote.orderPoints, quote.discountPoints, quote.netPricePoints,
          params.signals?.device ?? null, params.signals?.ip ?? null,
        ],
      );
    } catch (error) {
      const mapped = mapUniqueViolation(error);
      if (mapped) throw mapped;
      throw error;
    }
    const vUpd = await client.query(
      'UPDATE duplex_vouchers SET used_count = used_count + 1 WHERE id = $1 AND used_count < max_uses',
      [quote.voucherId],
    );
    const cUpd = await client.query(
      'UPDATE duplex_voucher_campaigns SET used_count = used_count + 1, updated_at = now() WHERE id = $1 AND used_count < max_total_uses',
      [quote.campaignId],
    );
    if (!vUpd.rowCount || !cUpd.rowCount) {
      throw new ApiFailure(409, 'VOUCHER_EXHAUSTED', '该服务抵扣券已核销完毕');
    }
    return { ...quote, redemptionId };
  }

  /** Marks a RESERVED redemption as permanently CONSUMED upon successful service delivery. */
  async consumeInTx(client: PoolClient, redemptionId: string | null | undefined): Promise<void> {
    if (!redemptionId) return;
    await client.query(
      `UPDATE duplex_voucher_redemptions
          SET status = 'CONSUMED', settled_at = COALESCE(settled_at, now())
        WHERE id = $1 AND status = 'RESERVED'`,
      [redemptionId],
    );
  }

  /**
   * Releases a RESERVED voucher ONLY when service delivery failed prior to completion (never refunds cash).
   * Acquires locks in canonical order matching reserveInTx():
   *   duplex_vouchers -> duplex_voucher_campaigns -> duplex_voucher_redemptions
   */
  async releaseInTx(client: PoolClient, redemptionId: string | null | undefined): Promise<void> {
    if (!redemptionId) return;
    // Non-locking peek first so we always acquire row locks in canonical order and avoid AB-BA deadlocks.
    const { rows: [peek] } = await client.query<{ voucher_id: string; campaign_id: string; status: string }>(
      'SELECT voucher_id, campaign_id, status FROM duplex_voucher_redemptions WHERE id = $1',
      [redemptionId],
    );
    if (!peek || peek.status !== 'RESERVED') return;
    await client.query('SELECT id FROM duplex_vouchers WHERE id = $1 FOR UPDATE', [peek.voucher_id]);
    await client.query('SELECT id FROM duplex_voucher_campaigns WHERE id = $1 FOR UPDATE', [peek.campaign_id]);
    const { rows: [rel] } = await client.query<{ voucher_id: string; campaign_id: string }>(
      `UPDATE duplex_voucher_redemptions
          SET status = 'RELEASED', released_at = now()
        WHERE id = $1 AND status = 'RESERVED'
        RETURNING voucher_id, campaign_id`,
      [redemptionId],
    );
    if (!rel) return;
    await client.query(
      'UPDATE duplex_vouchers SET used_count = GREATEST(0, used_count - 1) WHERE id = $1',
      [rel.voucher_id],
    );
    await client.query(
      'UPDATE duplex_voucher_campaigns SET used_count = GREATEST(0, used_count - 1), updated_at = now() WHERE id = $1',
      [rel.campaign_id],
    );
  }

  /**
   * Voids a CONSUMED voucher when an already-delivered service is refunded/terminated.
   * NEVER credits voucher discount to cash/wallet AND NEVER releases the single-use slot for re-redemption (anti-loop).
   */
  async voidOnRefundInTx(client: PoolClient, redemptionId: string | null | undefined): Promise<{
    netPaidPoints: number;
    discountPoints: number;
  } | null> {
    if (!redemptionId) return null;
    // Non-locking peek first so RESERVED branch delegates to releaseInTx() with canonical vouchers -> campaigns -> redemptions lock order.
    const { rows: [peek] } = await client.query<{
      status: VoucherRedemptionStatus; net_paid_points: number; discount_points: number;
    }>(
      `SELECT status, net_paid_points, discount_points
         FROM duplex_voucher_redemptions WHERE id = $1`,
      [redemptionId],
    );
    if (!peek) return null;
    if (peek.status === 'RESERVED') {
      await this.releaseInTx(client, redemptionId);
      return { netPaidPoints: peek.net_paid_points, discountPoints: peek.discount_points };
    }
    const { rows: [row] } = await client.query<{
      status: VoucherRedemptionStatus; net_paid_points: number; discount_points: number;
    }>(
      `SELECT status, net_paid_points, discount_points
         FROM duplex_voucher_redemptions WHERE id = $1 FOR UPDATE`,
      [redemptionId],
    );
    if (!row) return null;
    if (row.status === 'CONSUMED') {
      await client.query(
        `UPDATE duplex_voucher_redemptions SET status = 'VOIDED_REFUND', released_at = now() WHERE id = $1`,
        [redemptionId],
      );
    }
    return { netPaidPoints: row.net_paid_points, discountPoints: row.discount_points };
  }

  async listMine(userId: string) {
    this.requireSite();
    const { rows } = await this.db.query<{
      id: string; code: string; campaign_name: string; source_channel: VoucherSourceChannel;
      target_service: VoucherTargetService; order_points: number; discount_points: number;
      net_paid_points: number; status: VoucherRedemptionStatus; business_ref_type: string;
      business_ref_id: string; created_at: Date; settled_at: Date | null;
    }>(
      `SELECT r.id, v.code, c.name AS campaign_name, c.source_channel, r.target_service,
              r.order_points, r.discount_points, r.net_paid_points, r.status,
              r.business_ref_type, r.business_ref_id, r.created_at, r.settled_at
         FROM duplex_voucher_redemptions r
         JOIN duplex_vouchers v ON v.id = r.voucher_id
         JOIN duplex_voucher_campaigns c ON c.id = r.campaign_id
        WHERE r.user_id = $1
        ORDER BY r.created_at DESC LIMIT 100`,
      [userId],
    );
    return rows.map(r => ({
      id: r.id,
      code: r.code,
      campaignName: r.campaign_name,
      sourceChannel: r.source_channel,
      targetService: r.target_service,
      orderPoints: r.order_points,
      discountPoints: r.discount_points,
      netPaidPoints: r.net_paid_points,
      status: r.status,
      businessRefType: r.business_ref_type,
      businessRefId: r.business_ref_id,
      createdAt: r.created_at.toISOString(),
      settledAt: r.settled_at?.toISOString() ?? null,
    }));
  }

  // ---- Admin management & marketing cost accounting ----

  async adminListCampaigns() {
    this.requireSite();
    const { rows } = await this.db.query<{
      id: string; name: string; source_channel: VoucherSourceChannel; target_service: VoucherTargetService;
      discount_points: number; min_order_points: number; max_total_uses: number; used_count: number;
      enabled: boolean; starts_at: Date | null; ends_at: Date | null; created_at: Date;
      code_count: number; consumed_count: number; subsidy_points: number;
    }>(
      `SELECT c.id, c.name, c.source_channel, c.target_service, c.discount_points, c.min_order_points,
              c.max_total_uses, c.used_count, c.enabled, c.starts_at, c.ends_at, c.created_at,
              (SELECT count(*)::int FROM duplex_vouchers v WHERE v.campaign_id = c.id) AS code_count,
              (SELECT count(*)::int FROM duplex_voucher_redemptions r WHERE r.campaign_id = c.id AND r.status = 'CONSUMED') AS consumed_count,
              (SELECT COALESCE(sum(r.discount_points), 0)::int FROM duplex_voucher_redemptions r WHERE r.campaign_id = c.id AND r.status = 'CONSUMED') AS subsidy_points
         FROM duplex_voucher_campaigns c
        ORDER BY c.created_at DESC LIMIT 200`,
    );
    return rows.map(r => ({
      id: r.id,
      name: r.name,
      sourceChannel: r.source_channel,
      targetService: r.target_service,
      discountPoints: r.discount_points,
      minOrderPoints: r.min_order_points,
      maxTotalUses: r.max_total_uses,
      usedCount: r.used_count,
      enabled: r.enabled,
      startsAt: r.starts_at?.toISOString() ?? null,
      endsAt: r.ends_at?.toISOString() ?? null,
      createdAt: r.created_at.toISOString(),
      codeCount: r.code_count,
      consumedCount: r.consumed_count,
      subsidyPoints: r.subsidy_points,
    }));
  }

  async adminCreateCampaign(adminId: string, input: z.infer<typeof adminCreateVoucherCampaignSchema>) {
    this.requireSite();
    if (input.startsAt && input.endsAt && Date.parse(input.endsAt) <= Date.parse(input.startsAt)) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'endsAt must be after startsAt');
    }
    return this.db.transaction(async client => {
      const { rows: [row] } = await client.query<{ id: string }>(
        `INSERT INTO duplex_voucher_campaigns(
           name, source_channel, target_service, discount_points, min_order_points,
           max_total_uses, starts_at, ends_at, created_by
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [
          input.name, input.sourceChannel, input.targetService, input.discountPoints,
          input.minOrderPoints, input.maxTotalUses, input.startsAt ?? null, input.endsAt ?? null, adminId,
        ],
      );
      await client.query(
        `INSERT INTO admin_audit(actor_id, action, target_id, reason, before_data, after_data)
         VALUES($1, 'DUPLEX_VOUCHER_CAMPAIGN_CREATE', $2, $3, '{}'::jsonb, $4::jsonb)`,
        [adminId, row!.id, `Create voucher campaign ${input.name}`, JSON.stringify(input)],
      );
      return { id: row!.id };
    });
  }

  async adminUpdateCampaign(adminId: string, campaignId: string, patch: z.infer<typeof adminUpdateVoucherCampaignSchema>) {
    this.requireSite();
    return this.db.transaction(async client => {
      const { rows: [before] } = await client.query<{
        id: string; enabled: boolean; max_total_uses: number; used_count: number; starts_at: Date | null; ends_at: Date | null;
      }>('SELECT id, enabled, max_total_uses, used_count, starts_at, ends_at FROM duplex_voucher_campaigns WHERE id = $1 FOR UPDATE', [campaignId]);
      if (!before) throw new ApiFailure(404, 'VOUCHER_CAMPAIGN_NOT_FOUND', '抵扣券活动不存在');
      if (patch.maxTotalUses !== undefined && patch.maxTotalUses < before.used_count) {
        throw new ApiFailure(409, 'INVALID_MAX_USES', '总上限不能小于已使用次数');
      }
      const nextStarts = patch.startsAt === undefined ? before.starts_at : (patch.startsAt ? new Date(patch.startsAt) : null);
      const nextEnds = patch.endsAt === undefined ? before.ends_at : (patch.endsAt ? new Date(patch.endsAt) : null);
      if (nextStarts && nextEnds && nextEnds.getTime() <= nextStarts.getTime()) {
        throw new ApiFailure(400, 'VALIDATION_ERROR', 'endsAt must be after startsAt');
      }
      await client.query(
        `UPDATE duplex_voucher_campaigns
            SET enabled = COALESCE($2, enabled),
                max_total_uses = COALESCE($3, max_total_uses),
                starts_at = $4, ends_at = $5, updated_at = now()
          WHERE id = $1`,
        [campaignId, patch.enabled ?? null, patch.maxTotalUses ?? null, nextStarts, nextEnds],
      );
      await client.query(
        `INSERT INTO admin_audit(actor_id, action, target_id, reason, before_data, after_data)
         VALUES($1, 'DUPLEX_VOUCHER_CAMPAIGN_UPDATE', $2, 'Update voucher campaign', $3::jsonb, $4::jsonb)`,
        [adminId, campaignId, JSON.stringify({ enabled: before.enabled, maxTotalUses: before.max_total_uses }), JSON.stringify(patch)],
      );
      return { id: campaignId, enabled: patch.enabled ?? before.enabled };
    });
  }

  async adminGenerateCodes(adminId: string, campaignId: string, input: z.infer<typeof adminGenerateVoucherCodesSchema>) {
    this.requireSite();
    return this.db.transaction(async client => {
      const { rows: [campaign] } = await client.query<{ id: string }>(
        'SELECT id FROM duplex_voucher_campaigns WHERE id = $1 FOR UPDATE',
        [campaignId],
      );
      if (!campaign) throw new ApiFailure(404, 'VOUCHER_CAMPAIGN_NOT_FOUND', '抵扣券活动不存在');
      const created: string[] = [];
      if (input.sharedCode) {
        const { rowCount } = await client.query(
          `INSERT INTO duplex_vouchers(campaign_id, code, max_uses, assigned_user_id, expires_at)
           VALUES($1, $2, $3, $4, $5) ON CONFLICT(code) DO NOTHING`,
          [campaignId, input.sharedCode, input.maxUses!, input.assignedUserId ?? null, input.expiresAt ?? null],
        );
        if (rowCount !== 1) throw new ApiFailure(409, 'VOUCHER_CODE_TAKEN', '该券码已被占用');
        created.push(input.sharedCode);
      } else {
        while (created.length < input.count!) {
          const code = `NP-${Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')}`;
          const { rowCount } = await client.query(
            `INSERT INTO duplex_vouchers(campaign_id, code, max_uses, assigned_user_id, expires_at)
             VALUES($1, $2, 1, $3, $4) ON CONFLICT(code) DO NOTHING`,
            [campaignId, code, input.assignedUserId ?? null, input.expiresAt ?? null],
          );
          if (rowCount === 1) created.push(code);
        }
      }
      await client.query(
        `INSERT INTO admin_audit(actor_id, action, target_id, reason, before_data, after_data)
         VALUES($1, 'DUPLEX_VOUCHER_CODES_GENERATE', $2, 'Generate voucher codes', '{}'::jsonb, $3::jsonb)`,
        [adminId, campaignId, JSON.stringify({ generatedCount: created.length, shared: Boolean(input.sharedCode) })],
      );
      return { campaignId, codes: created };
    });
  }

  async adminListCodes(campaignId: string) {
    this.requireSite();
    const { rows } = await this.db.query<{
      id: string; code: string; max_uses: number; used_count: number; enabled: boolean;
      assigned_user_id: string | null; expires_at: Date | null; created_at: Date;
    }>(
      `SELECT id, code, max_uses, used_count, enabled, assigned_user_id, expires_at, created_at
         FROM duplex_vouchers WHERE campaign_id = $1 ORDER BY created_at DESC, code ASC LIMIT 500`,
      [campaignId],
    );
    return rows.map(r => ({
      id: r.id,
      code: r.code,
      maxUses: r.max_uses,
      usedCount: r.used_count,
      enabled: r.enabled,
      assignedUserId: r.assigned_user_id,
      expiresAt: r.expires_at?.toISOString() ?? null,
      createdAt: r.created_at.toISOString(),
    }));
  }

  /** Independent conversion & marketing subsidy accounting by source channel and target service. */
  async adminAnalytics() {
    this.requireSite();
    const { rows } = await this.db.query<{
      source_channel: VoucherSourceChannel;
      target_service: VoucherTargetService;
      reserved_count: number;
      consumed_count: number;
      released_count: number;
      voided_refund_count: number;
      gross_order_points: number;
      subsidy_points: number;
      net_collected_points: number;
    }>(
      `SELECT c.source_channel, r.target_service,
              count(*) FILTER (WHERE r.status = 'RESERVED')::int AS reserved_count,
              count(*) FILTER (WHERE r.status = 'CONSUMED')::int AS consumed_count,
              count(*) FILTER (WHERE r.status = 'RELEASED')::int AS released_count,
              count(*) FILTER (WHERE r.status = 'VOIDED_REFUND')::int AS voided_refund_count,
              COALESCE(sum(r.order_points) FILTER (WHERE r.status = 'CONSUMED'), 0)::int AS gross_order_points,
              COALESCE(sum(r.discount_points) FILTER (WHERE r.status = 'CONSUMED'), 0)::int AS subsidy_points,
              COALESCE(sum(r.net_paid_points) FILTER (WHERE r.status = 'CONSUMED'), 0)::int AS net_collected_points
         FROM duplex_voucher_redemptions r
         JOIN duplex_voucher_campaigns c ON c.id = r.campaign_id
        GROUP BY c.source_channel, r.target_service
        ORDER BY c.source_channel, r.target_service`,
    );
    return {
      byChannelAndService: rows.map(r => ({
        sourceChannel: r.source_channel,
        targetService: r.target_service,
        reservedCount: r.reserved_count,
        consumedCount: r.consumed_count,
        releasedCount: r.released_count,
        voidedRefundCount: r.voided_refund_count,
        grossOrderPoints: r.gross_order_points,
        subsidyPoints: r.subsidy_points,
        netCollectedPoints: r.net_collected_points,
      })),
    };
  }
}

@Controller('duplex/vouchers')
@UseGuards(SessionGuard)
export class DuplexVoucherController {
  constructor(private readonly vouchers: DuplexVoucherService) {}

  @Post('validate')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async validate(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(voucherValidateSchema)) input: z.infer<typeof voucherValidateSchema>,
  ) {
    return {
      data: await this.vouchers.validateForUser(
        request.user.id,
        input.code,
        input.targetService,
        input.orderPoints,
        this.vouchers.signalsFromRequest(request),
      ),
    };
  }

  @Get('mine')
  async mine(@Req() request: SessionRequest) {
    return { data: { items: await this.vouchers.listMine(request.user.id) } };
  }
}

@Controller('duplex/admin/vouchers')
@UseGuards(SessionGuard, AdminGuard)
export class DuplexAdminVoucherController {
  constructor(private readonly vouchers: DuplexVoucherService) {}

  @Get('campaigns')
  async listCampaigns() {
    return { data: { items: await this.vouchers.adminListCampaigns() } };
  }

  @Post('campaigns')
  async createCampaign(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(adminCreateVoucherCampaignSchema)) input: z.infer<typeof adminCreateVoucherCampaignSchema>,
  ) {
    return { data: await this.vouchers.adminCreateCampaign(request.user.id, input) };
  }

  @Patch('campaigns/:id')
  async updateCampaign(
    @Req() request: SessionRequest,
    @Param('id', uuidPipe) id: string,
    @Body(new SchemaPipe(adminUpdateVoucherCampaignSchema)) patch: z.infer<typeof adminUpdateVoucherCampaignSchema>,
  ) {
    return { data: await this.vouchers.adminUpdateCampaign(request.user.id, id, patch) };
  }

  @Post('campaigns/:id/codes')
  async generateCodes(
    @Req() request: SessionRequest,
    @Param('id', uuidPipe) id: string,
    @Body(new SchemaPipe(adminGenerateVoucherCodesSchema)) input: z.infer<typeof adminGenerateVoucherCodesSchema>,
  ) {
    return { data: await this.vouchers.adminGenerateCodes(request.user.id, id, input) };
  }

  @Get('campaigns/:id/codes')
  async listCodes(@Param('id', uuidPipe) id: string) {
    return { data: { items: await this.vouchers.adminListCodes(id) } };
  }

  @Get('analytics')
  async analytics() {
    return { data: await this.vouchers.adminAnalytics() };
  }
}
