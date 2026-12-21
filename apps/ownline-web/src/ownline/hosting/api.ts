import { z } from 'zod';

const status = z.enum(['CONFIRMING', 'WRITING', 'DELIVERED', 'FAILED', 'RELEASE_REQUESTED', 'RELEASED']);
const nativeStatus = z.enum(['SUPPORTED', 'UNSUPPORTED', 'UNKNOWN']);
const claimMode = z.enum(['SELF_SAME_EMAIL', 'SELF_OTHER_EMAIL', 'THIRD_PARTY_DELEGATED', 'OFFICIAL_TEAM']);
const revocationStatus = z.enum(['NONE', 'PENDING_NOTICE', 'COMPLETED']);
const date = z.iso.datetime({ offset: true });
const price = z.number().int().nonnegative();
const line = z.object({
  usimboxOrderId: z.string(), iccidMasked: z.string().nullable(), planLabel: z.string().nullable(),
  hostingDays: z.number().int(), capabilityTier: z.enum(['RECEIVE', 'SEND', 'MMS', 'MMS_VOICE', 'VOICE']),
});
const preview = line.extend({
  expiresAt: date, alreadyClaimed: z.boolean(), existingClaimId: z.string().nullable(), existingClaimStatus: status.nullable(),
  slotAvailable: z.boolean(), mode: z.enum(['mock', 'real']), pricePoints: price, nativePlanExpiresAt: date,
  ownerEmailMasked: z.string(), verificationId: z.uuid(), holdDays: z.number().int().nonnegative(),
  claimMode: claimMode.default('SELF_SAME_EMAIL'),
  teamId: z.string().nullable().default(null),
  teamName: z.string().nullable().default(null),
  delegationNoticeHours: z.number().int().min(1).max(168).default(24),
  hasUsDataPlan: z.boolean().default(false),
  nativeMmsStatus: nativeStatus.default('UNKNOWN'),
  nativeMmsReason: z.string().nullable().default(null),
  nativeVoiceStatus: nativeStatus.default('UNKNOWN'),
  nativeVoiceReason: z.string().nullable().default(null),
  mmsPricePoints: price.nullable().default(null),
  voicePricePoints: price.nullable().default(null),
  basePricePoints: price.optional(),
  voucherCode: z.string().nullable().default(null),
  voucherDiscountPoints: price.default(0),
  usimboxPrepaidPoints: price.default(0),
  usimboxPrepayRef: z.string().nullable().default(null),
  netPricePoints: price.optional(),
});
const claim = line.extend({
  id: z.string(), status, phoneNumber: z.string().nullable(), leaseId: z.string().nullable(),
  lpaConsumed: z.boolean().nullable(), failureCode: z.string().nullable(), failureMessage: z.string().nullable(),
  deliveredAt: date.nullable(), releasedAt: date.nullable(), createdAt: date, updatedAt: date,
  paidUntil: date.nullable(), pricePoints: price.nullable(), holdDays: z.number().int().nonnegative().nullable(),
  nativeLineStatus: z.string().default('active'),
  nativePlanCode: z.string().nullable().default(null),
  nativePlanExpiresAt: date.nullable().default(null),
  hasUsDataPlan: z.boolean().default(false),
  nativeDataRemainingMb: z.number().int().nullable().default(null),
  nativeMmsStatus: nativeStatus.default('UNKNOWN'),
  nativeMmsReason: z.string().nullable().default(null),
  nativeVoiceStatus: nativeStatus.default('UNKNOWN'),
  nativeVoiceReason: z.string().nullable().default(null),
  pcMmsSupported: z.boolean().nullable().default(null),
  pcVoiceSupported: z.boolean().nullable().default(null),
  mmsPurchased: z.boolean().default(false),
  voicePurchased: z.boolean().default(false),
  mmsPaidUntil: date.nullable().default(null),
  voicePaidUntil: date.nullable().default(null),
  mmsRenewEnabled: z.boolean().default(false),
  voiceRenewEnabled: z.boolean().default(false),
  mmsActive: z.boolean().default(false),
  voiceActive: z.boolean().default(false),
  mmsPricePoints: price.nullable().default(null),
  voicePricePoints: price.nullable().default(null),
  mmsAddonQuotePoints: price.nullable().default(null),
  voiceAddonQuotePoints: price.nullable().default(null),
  mmsBlockReason: z.string().nullable().default(null),
  voiceBlockReason: z.string().nullable().default(null),
  remainingDays: z.number().int().positive().nullable().default(null),
  renewalMmsCatchupPoints: price.default(0),
  renewalVoiceCatchupPoints: price.default(0),
  maxPrepaidReached: z.boolean().default(false),
  claimMode: claimMode.default('SELF_SAME_EMAIL'),
  ownerEmailMasked: z.string().nullable().default(null),
  delegationNoticeHours: z.number().int().min(1).max(168).default(24),
  revocationStatus: revocationStatus.default('NONE'),
  revocationRequestedAt: date.nullable().default(null),
  revocationEffectiveAt: date.nullable().default(null),
  revocationReason: z.string().nullable().default(null),
  disputeFrozen: z.boolean().default(false),
  disputeReason: z.string().nullable().default(null),
  teamId: z.string().nullable().default(null),
  teamName: z.string().nullable().default(null),
  batchId: z.string().nullable().default(null),
  voucherDiscountPoints: price.default(0),
  netPaidPoints: price.nullable().default(null),
  pcOrderId: z.string().nullable().default(null),
  pcWriteStage: z.enum(['QUEUED', 'WRITING', 'ACTIVATING', 'DELIVERED', 'FAILED', 'RELEASED']).nullable().default(null),
  pcStageUpdatedAt: date.nullable().default(null),
  submitStartedAt: date.nullable().default(null),
  usimboxPrepaidPoints: price.default(0),
  usimboxPrepayRef: z.string().nullable().default(null),
});
export const hostingClaimSchema = claim;
export type ClaimPreview = z.infer<typeof preview>;
export type ClaimView = z.infer<typeof claim>;
export type HostingAddonKind = 'MMS' | 'VOICE';

type Request = <T extends z.ZodTypeAny>(path: string, schema: T, options: {
  method?: 'POST'; body?: unknown; signal?: AbortSignal;
}) => Promise<z.infer<T>>;

export interface HostingApi {
  usimboxClaimEmailCode(token: string): Promise<{ sent: true; skipped?: boolean }>;
  usimboxClaimPreview(token: string, emailCode?: string, voucherCode?: string): Promise<ClaimPreview>;
  usimboxClaimConfirm(token: string, quote: ClaimPreview, acknowledgedDelegationTerms?: boolean): Promise<ClaimView>;
  usimboxClaims(signal?: AbortSignal): Promise<ClaimView[]>;
  usimboxClaimDetail(id: string, signal?: AbortSignal): Promise<ClaimView>;
  usimboxClaimRefresh(id: string): Promise<ClaimView>;
  usimboxClaimBuyAddon(id: string, addon: HostingAddonKind, pricePoints: number, paidUntil: string): Promise<ClaimView>;
  usimboxClaimSetAddonRenewal(id: string, addon: HostingAddonKind, enabled: boolean): Promise<ClaimView>;
  usimboxClaimRenew(
    id: string,
    pricePoints: number,
    paidUntil: string,
    options?: { includeMms?: boolean; includeVoice?: boolean },
  ): Promise<ClaimView>;
  usimboxClaimRelease(id: string): Promise<ClaimView>;
}

/** The public site and the console retain their own session and error handling. */
export function hostingApi(request: Request): HostingApi {
  const base = '/duplex/usimbox';
  const data = <T extends z.ZodTypeAny>(schema: T) => z.object({ data: schema });
  const detail = (id: string) => `${base}/claims/${encodeURIComponent(id)}`;
  return {
    usimboxClaimEmailCode: (token: string) => request(`${base}/claim/email-code`, data(z.object({ sent: z.literal(true), skipped: z.boolean().optional() })), {
      method: 'POST', body: { token },
    }).then(r => r.data),
    usimboxClaimPreview: (token: string, emailCode?: string, voucherCode?: string) => request(`${base}/claim/preview`, data(preview), {
      method: 'POST',
      body: {
        token,
        ...(emailCode?.trim() ? { emailCode: emailCode.trim() } : {}),
        ...(voucherCode?.trim() ? { voucherCode: voucherCode.trim().toUpperCase() } : {}),
      },
    }).then(r => r.data),
    usimboxClaimConfirm: (token: string, { verificationId, pricePoints, voucherCode }: ClaimPreview, acknowledgedDelegationTerms?: boolean) =>
      request(`${base}/claim/confirm`, data(claim), {
        method: 'POST',
        body: {
          token,
          verificationId,
          acknowledgedHostingTerms: true,
          pricePoints,
          ...(voucherCode ? { voucherCode } : {}),
          ...(acknowledgedDelegationTerms ? { acknowledgedDelegationTerms: true } : {}),
        },
      }).then(r => r.data),
    usimboxClaims: (signal?: AbortSignal) => request(`${base}/claims`, data(z.object({ items: z.array(claim) })), { signal }).then(r => r.data.items),
    usimboxClaimDetail: (id: string, signal?: AbortSignal) => request(detail(id), data(claim), { signal }).then(r => r.data),
    usimboxClaimRefresh: (id: string) => request(`${detail(id)}/refresh`, data(claim), { method: 'POST', body: {} }).then(r => r.data),
    usimboxClaimBuyAddon: (id: string, addon: HostingAddonKind, pricePoints: number, paidUntil: string) => request(`${detail(id)}/addons`, data(claim), {
      method: 'POST', body: { addon, pricePoints, paidUntil },
    }).then(r => r.data),
    usimboxClaimSetAddonRenewal: (id: string, addon: HostingAddonKind, enabled: boolean) => request(`${detail(id)}/addons/renew`, data(claim), {
      method: 'POST', body: { addon, enabled },
    }).then(r => r.data),
    usimboxClaimRenew: (id: string, pricePoints: number, paidUntil: string, options?: { includeMms?: boolean; includeVoice?: boolean }) =>
      request(`${detail(id)}/renew`, data(claim), {
        method: 'POST',
        body: {
          pricePoints,
          paidUntil,
          ...(options?.includeMms !== undefined ? { includeMms: options.includeMms } : {}),
          ...(options?.includeVoice !== undefined ? { includeVoice: options.includeVoice } : {}),
        },
      }).then(r => r.data),
    usimboxClaimRelease: (id: string) => request(`${detail(id)}/release`, data(claim), {
      method: 'POST', body: {},
    }).then(r => r.data),
  };
}
