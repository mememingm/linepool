import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';

const expiry = z.number().int().nonnegative().max(8640000000000000);
const positiveExpiry = z.number().int().positive().max(8640000000000000);
export const nativeCapabilityStatusSchema = z.enum(['SUPPORTED', 'UNSUPPORTED', 'UNKNOWN']);
export type NativeCapabilityStatus = z.infer<typeof nativeCapabilityStatusSchema>;
export const nativeDataSourceSchema = z.enum(['PLAN', 'ADDON', 'NONE']);
export type NativeDataSource = z.infer<typeof nativeDataSourceSchema>;
export const hostingClaimModeSchema = z.enum(['SELF_SAME_EMAIL', 'SELF_OTHER_EMAIL', 'THIRD_PARTY_DELEGATED', 'OFFICIAL_TEAM']);
export type HostingClaimMode = z.infer<typeof hostingClaimModeSchema>;

const claimModeInputSchema = z.string().trim().transform(raw => {
  switch (raw.toUpperCase()) {
    case 'OFFICIAL_TEAM':
    case 'TEAM':
      return 'OFFICIAL_TEAM' as const;
    case 'THIRD_PARTY_DELEGATED':
    case 'THIRD_PARTY':
      return 'THIRD_PARTY_DELEGATED' as const;
    case 'SELF_OTHER_EMAIL':
    case 'OWN_OTHER_EMAIL':
      return 'SELF_OTHER_EMAIL' as const;
    default:
      return 'SELF_SAME_EMAIL' as const;
  }
}).pipe(hostingClaimModeSchema);

export const nativeCapabilityFields = {
  version: z.number().int().nonnegative().optional(),
  lineStatus: z.string().trim().min(1).max(40).optional(),
  nativePlanCode: z.string().trim().max(80).nullish(),
  nativePlanLabel: z.string().max(160).nullish(),
  hasUsDataPlan: z.boolean().optional(),
  hasActiveUsDataAddon: z.boolean().optional(),
  dataRemainingMb: z.number().int().nonnegative().nullish(),
  dataSource: nativeDataSourceSchema.optional(),
  nativeMmsStatus: nativeCapabilityStatusSchema.optional(),
  nativeMmsReason: z.string().trim().max(80).nullish(),
  nativeVoiceStatus: nativeCapabilityStatusSchema.optional(),
  nativeVoiceReason: z.string().trim().max(80).nullish(),
  observedAt: expiry.optional(),
  validUntil: expiry.optional(),
};

const preview = z.object({
  usimboxOrderId: z.string().trim().min(1).max(120),
  nonce: z.string().min(8).max(96),
  claimMode: claimModeInputSchema.optional().default('SELF_SAME_EMAIL'),
  teamId: z.string().uuid().nullish(),
  delegationNoticeHours: z.number().int().min(1).max(168).optional().default(24),
  iccid: z.string().regex(/^[0-9]{18,22}$/).nullish(),
  planLabel: z.string().max(160).nullish(),
  expiresAt: positiveExpiry,
  nativePlanExpiresAt: positiveExpiry,
  ownerEmailMasked: z.string().min(1).max(320),
  prepaidBaseCents: z.number().int().nonnegative().max(100000).optional().default(0),
  prepayRefId: z.string().trim().min(1).max(96).nullish(),
  ...nativeCapabilityFields,
});

const redeemed = z.object({
  usimboxOrderId: preview.shape.usimboxOrderId,
  claimMode: claimModeInputSchema.optional().default('SELF_SAME_EMAIL'),
  teamId: z.string().uuid().nullish(),
  delegationNoticeHours: z.number().int().min(1).max(168).optional().default(24),
  lpaCode: z.string().trim().min(10).max(4000),
  nativePlanExpiresAt: positiveExpiry,
  iccid: preview.shape.iccid,
  prepaidBaseCents: z.number().int().nonnegative().max(100000).optional().default(0),
  prepayRefId: z.string().trim().min(1).max(96).nullish(),
  ...nativeCapabilityFields,
});

const batchPreviewSchema = z.object({
  batchId: z.string().trim().min(1).max(120),
  teamId: z.string().uuid(),
  ownerEmailMasked: z.string().min(1).max(320),
  expiresAt: positiveExpiry,
  items: z.array(preview).min(1).max(50),
});
export type UsimboxBatchPreviewPayload = z.infer<typeof batchPreviewSchema>;

const batchRedeemItemResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    usimboxOrderId: preview.shape.usimboxOrderId,
    claimNonce: z.string().min(8).max(96),
    snapshot: redeemed,
  }),
  z.object({
    ok: z.literal(false),
    usimboxOrderId: preview.shape.usimboxOrderId,
    claimNonce: z.string().min(8).max(96),
    errorCode: z.string().trim().min(1).max(80),
    errorMessage: z.string().max(240).optional(),
    retryable: z.boolean().optional().default(false),
  }),
]);
const batchRedeemResponseSchema = z.object({
  batchId: z.string().trim().min(1).max(120),
  results: z.array(batchRedeemItemResultSchema).min(1).max(50),
});
export type UsimboxBatchRedeemResult = z.infer<typeof batchRedeemResponseSchema>;

const statusPayload = z.object({
  nativePlanExpiresAt: expiry,
  ...nativeCapabilityFields,
});

export const syncPlanPayloadSchema = z.object({
  ...nativeCapabilityFields,
  requestId: z.string().uuid(),
  usimboxOrderId: preview.shape.usimboxOrderId,
  claimNonce: z.string().min(8).max(96),
  noonpingUserId: z.string().uuid(),
  version: z.number().int().nonnegative(),
  lineStatus: z.string().trim().min(1).max(40),
  nativePlanExpiresAt: expiry,
});
export type UsimboxSyncPlanPayload = z.infer<typeof syncPlanPayloadSchema>;

export const revokeRequestPayloadSchema = z.object({
  requestId: z.string().uuid(),
  usimboxOrderId: preview.shape.usimboxOrderId,
  claimNonce: z.string().min(8).max(96),
  noonpingUserId: z.string().uuid(),
  revocationVersion: z.number().int().positive(),
  requestedAt: positiveExpiry,
  effectiveAt: positiveExpiry,
  reason: z.string().trim().min(1).max(200),
});
export type UsimboxRevokeRequestPayload = z.infer<typeof revokeRequestPayloadSchema>;

export const revokeCancelPayloadSchema = z.object({
  requestId: z.string().uuid(),
  usimboxOrderId: preview.shape.usimboxOrderId,
  claimNonce: z.string().min(8).max(96),
  noonpingUserId: z.string().uuid(),
  revocationVersion: z.number().int().nonnegative(),
});
export type UsimboxRevokeCancelPayload = z.infer<typeof revokeCancelPayloadSchema>;

export type NativeCapabilitySnapshot = {
  version: number;
  lineStatus: string;
  nativePlanCode: string | null;
  nativePlanLabel: string | null;
  nativePlanExpiresAt: number;
  hasUsDataPlan: boolean;
  hasActiveUsDataAddon: boolean;
  dataRemainingMb: number | null;
  dataSource: NativeDataSource;
  nativeMmsStatus: NativeCapabilityStatus;
  nativeMmsReason: string | null;
  nativeVoiceStatus: NativeCapabilityStatus;
  nativeVoiceReason: string | null;
  observedAt: number;
  validUntil: number;
};

export function normalizeNativeSnapshot(raw: z.infer<typeof statusPayload>): NativeCapabilitySnapshot {
  const now = Date.now();
  const observedAt = raw.observedAt && raw.observedAt > 0 ? raw.observedAt : now;
  const validUntil = raw.validUntil && raw.validUntil > 0
    ? raw.validUntil
    : Math.min(raw.nativePlanExpiresAt > 0 ? raw.nativePlanExpiresAt : now + 6 * 3600_000, now + 6 * 3600_000);
  return {
    version: raw.version ?? 0,
    lineStatus: raw.lineStatus ?? 'active',
    nativePlanCode: raw.nativePlanCode ?? null,
    nativePlanLabel: raw.nativePlanLabel ?? null,
    nativePlanExpiresAt: raw.nativePlanExpiresAt,
    hasUsDataPlan: raw.hasUsDataPlan ?? false,
    hasActiveUsDataAddon: raw.hasActiveUsDataAddon ?? false,
    dataRemainingMb: raw.dataRemainingMb ?? null,
    dataSource: raw.dataSource ?? (raw.hasUsDataPlan ? 'PLAN' : raw.hasActiveUsDataAddon ? 'ADDON' : 'NONE'),
    nativeMmsStatus: raw.nativeMmsStatus ?? 'UNKNOWN',
    nativeMmsReason: raw.nativeMmsReason ?? null,
    nativeVoiceStatus: raw.nativeVoiceStatus ?? 'UNKNOWN',
    nativeVoiceReason: raw.nativeVoiceReason ?? null,
    observedAt,
    validUntil,
  };
}

type Attempt = { line_ref: string; claim_nonce: string; user_id: string };
function identity(row: Attempt) {
  return { usimboxOrderId: row.line_ref, claimNonce: row.claim_nonce, noonpingUserId: row.user_id };
}

/** Only the server-to-server exchange can return LPA. Never include raw bridge responses in errors. */
export class UsimboxBridge {
  constructor(private readonly env: Environment) {}

  private sign(message: string | Buffer) {
    const secret = this.env.values.USIMBOX_BRIDGE_SECRET.trim();
    if (secret.length < 32) throw new ApiFailure(503, 'USIMBOX_BRIDGE_NOT_CONFIGURED', '托管服务尚未配置');
    return createHmac('sha256', secret).update(message).digest('hex');
  }

  emailHash(email: string) { return this.sign(`email:${email.trim().toLowerCase()}`); }

  private verifySignedPayload<T>(
    timestamp: string | undefined,
    signature: string | undefined,
    path: string,
    rawBody: Buffer,
    schema: z.ZodType<T>,
  ): T {
    const now = Math.floor(Date.now() / 1000);
    if (!timestamp || !/^\d{9,12}$/.test(timestamp) || Math.abs(now - Number(timestamp)) > 300) {
      throw new ApiFailure(401, 'INVALID_BRIDGE_TIMESTAMP', 'Invalid timestamp');
    }
    if (!signature || !/^sha256=[a-f0-9]{64}$/i.test(signature)) {
      throw new ApiFailure(401, 'INVALID_BRIDGE_SIGNATURE', 'Invalid signature');
    }
    const secret = this.env.values.USIMBOX_BRIDGE_SECRET.trim();
    if (secret.length < 32) throw new ApiFailure(503, 'USIMBOX_BRIDGE_NOT_CONFIGURED', '托管服务尚未配置');
    const expected = createHmac('sha256', secret)
      .update(`${timestamp}.POST.${path}.`, 'utf8')
      .update(rawBody)
      .digest();
    const provided = Buffer.from(signature.slice('sha256='.length), 'hex');
    if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
      throw new ApiFailure(401, 'INVALID_BRIDGE_SIGNATURE', 'Invalid signature');
    }
    let decoded: unknown;
    try { decoded = JSON.parse(rawBody.toString('utf8')); }
    catch { throw new ApiFailure(400, 'INVALID_JSON', 'Invalid JSON'); }
    const parsed = schema.safeParse(decoded);
    if (!parsed.success) throw new ApiFailure(400, 'INVALID_SYNC_PAYLOAD', 'Invalid bridge payload');
    return parsed.data;
  }

  verifyInbound(timestamp: string | undefined, signature: string | undefined, path: string, rawBody: Buffer): UsimboxSyncPlanPayload {
    return this.verifySignedPayload(timestamp, signature, path, rawBody, syncPlanPayloadSchema);
  }

  verifyRevokeRequest(timestamp: string | undefined, signature: string | undefined, path: string, rawBody: Buffer): UsimboxRevokeRequestPayload {
    return this.verifySignedPayload(timestamp, signature, path, rawBody, revokeRequestPayloadSchema);
  }

  verifyRevokeCancel(timestamp: string | undefined, signature: string | undefined, path: string, rawBody: Buffer): UsimboxRevokeCancelPayload {
    return this.verifySignedPayload(timestamp, signature, path, rawBody, revokeCancelPayloadSchema);
  }

  private async request<T>(action: string, body: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
    const base = this.env.values.USIMBOX_BRIDGE_BASE_URL;
    if (!base || (this.env.values.USIMBOX_HOSTING_MODE === 'mock' && !['localhost','127.0.0.1'].includes(new URL(base).hostname))) {
      throw new ApiFailure(503, 'USIMBOX_BRIDGE_NOT_CONFIGURED', '托管桥接地址尚未配置');
    }
    const path = `/api/internal/hosting/${action}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const json = JSON.stringify({ requestId: randomUUID(), ...body });
    const signature = this.sign(`${timestamp}.POST.${path}.${json}`);
    const response = await fetch(new URL(path, base), {
      method: 'POST', body: json, redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { 'Content-Type': 'application/json', 'X-NoonPing-Timestamp': timestamp, 'X-NoonPing-Signature': `sha256=${signature}` },
    }).catch(() => { throw new ApiFailure(502, 'USIMBOX_UNAVAILABLE', '暂时无法联系 USIMBox，请稍后重试'); });
    if ((action === 'preview' || action === 'batch-preview' || action === 'redeem' || action === 'batch-redeem') && response.status === 403) {
      throw new ApiFailure(403, 'CLAIM_TARGET_EMAIL_MISMATCH', '请使用指定的 NoonPing 邮箱账号与团队认领');
    }
    if (response.status === 409 || response.status === 410) {
      throw new ApiFailure(response.status, 'USIMBOX_NOT_ELIGIBLE', '线路或托管授权已失效，请返回 USIMBox 检查');
    }
    if (response.ok) {
      const parsed = schema.safeParse(await response.json().catch(() => null));
      if (parsed.success) return parsed.data;
    }
    throw new ApiFailure(502, 'USIMBOX_UNCONFIRMED', 'USIMBox 尚未确认本次操作');
  }

  async preview(token: string, targetEmailHash: string) {
    const { data } = await this.request('preview', { token, targetEmailHash }, z.object({ data: preview }));
    const remaining = data.expiresAt - Date.now();
    if (remaining <= 0 || remaining > this.env.values.USIMBOX_CLAIM_TOKEN_TTL_SECONDS * 1000 + 60000) {
      throw new ApiFailure(410, 'CLAIM_TOKEN_EXPIRED', '请返回 USIMBox 重新发起托管');
    }
    return data;
  }

  async batchPreview(batchToken: string, targetEmailHash: string, teamId: string): Promise<UsimboxBatchPreviewPayload> {
    const { data } = await this.request('batch-preview', { batchToken, targetEmailHash, teamId }, z.object({ data: batchPreviewSchema }));
    const maxBatchTtlMs = Math.max(900_000, this.env.values.USIMBOX_CLAIM_TOKEN_TTL_SECONDS * 1000) + 60_000;
    const remaining = data.expiresAt - Date.now();
    if (remaining <= 0 || remaining > maxBatchTtlMs) {
      throw new ApiFailure(410, 'CLAIM_TOKEN_EXPIRED', '批量认领链接已过期（15 分钟），请返回 USIMBox 重新发起');
    }
    if (data.teamId !== teamId) {
      throw new ApiFailure(403, 'TEAM_MISMATCH', '该批量认领凭证未绑定至当前团队');
    }
    return data;
  }

  async batchRedeem(
    batchId: string,
    teamId: string,
    targetEmailHash: string,
    noonpingUserId: string,
    items: Array<{ usimboxOrderId: string; claimNonce: string }>,
  ): Promise<UsimboxBatchRedeemResult> {
    const { data } = await this.request(
      'batch-redeem',
      { batchId, teamId, targetEmailHash, noonpingUserId, items },
      z.object({ data: batchRedeemResponseSchema }),
    );
    return data;
  }

  async redeem(row: Attempt & { target_email_hash: string }) {
    const { data } = await this.request('redeem', { ...identity(row), targetEmailHash: row.target_email_hash }, z.object({ data: redeemed }));
    if (data.usimboxOrderId !== row.line_ref) throw new ApiFailure(502, 'USIMBOX_ORDER_MISMATCH', '线路状态待核实');
    return data;
  }

  async status(row: Attempt): Promise<NativeCapabilitySnapshot> {
    const { data } = await this.request('status', identity(row), z.object({ data: statusPayload }));
    return normalizeNativeSnapshot(data);
  }

  async nativeExpiry(row: Attempt) {
    const snap = await this.status(row);
    return snap.nativePlanExpiresAt;
  }

  async finish(row: Attempt, consumed: boolean, hostingFailed = false) {
    if (consumed) {
      await this.request('released', { ...identity(row), hostingFailed }, z.object({ released: z.literal(true) }));
    } else {
      await this.request('unlock', { ...identity(row), lpaConsumed: false, hostingFailed: true }, z.object({ unlocked: z.literal(true) }));
    }
  }
}
