import { z } from 'zod';
import { paginatedResponseSchema, paginationSchema, userSchema, type User } from '@linepool/contracts';
import { pcSessionSchema, pcMessageSchema, pcWaitSchema, pcAuthStartSchema, pcConnectionSchema, type PcCapability } from '@linepool/contracts';
import {
  ownlineResponses as R, ownlineNumberTakenDetailsSchema,
  ownlineAnalyticsReportSchema, ownlineAppAnalyticsReportSchema, type OwnlineAnalyticsQuery, type AnalyticsTz,
  ownlineAnalyticsPeopleSchema, ownlineAnalyticsTimelineSchema, type OwnlineAnalyticsPeopleQuery,
  ownlineAppAnalyticsPeopleSchema, type OwnlineAppAnalyticsPeopleQuery,
  ownlineAdminInsightsUsersSchema, ownlineAdminUserDetailSchema,
  ownlineAnalyticsInsightsSchema,
  ownlineCohortPeopleSchema,
  ownlineBuyerKeyStateSchema, ownlineBuyerKeyCreatedSchema, ownlineBuyerKeyRevokedSchema,
  ownlineAdminOfficialPricingSchema, ownlineAdminOverviewSeriesSchema,
  ownlineAgentOrdersResponseSchema, ownlineAgentBuyerLedgerEntrySchema,
  type OwnlineAdminOverviewSegment,
  type OwnlineHoldInput, type OwnlineHoldExtendInput, type OwnlineRentInput, type OwnlineRenewInput, type OwnlinePackInput,
  type OwnlineShopProfileInput, type OwnlineOpenShopInput, type OwnlineAgentPlanInput, type OwnlineAgentOpenShopInput,
  type OwnlineAgentPointsInput, type OwnlineListingInput, type OwnlineTermPricingInput,
  type OwnlineForwardTargetInput, type OwnlineForwardTargetUpdateInput, type OwnlineForwardVerifyInput,
  type OwnlineRechargeCreateInput, type OwnlineRechargeQuery, type OwnlineAdminRechargeQuery, type OwnlinePointsQuery,
  type OwnlinePurchaseQuoteInput, type OwnlinePurchaseOrderInput,
  type OwnlineAdminNumberHoldInput, type OwnlineAdminTerminateRefundInput, type OwnlineAdminSwapNumberInput,
  type OwnlineAdminRehomeNumberInput, type OwnlineAdminUserStatusInput,
  type OwnlineAgentOrdersQuery, type OwnlineAdminShopFilter,
} from '@linepool/contracts/ownline';
import { ownlineOtpResponses as OTP } from '@linepool/contracts/ownline';
import type { OwnlineAdminOtpPlatformInput } from '@linepool/contracts/ownline';
import { ownlineQuotaSchema } from '@linepool/contracts/ownline';
import {
  duplexAdminSettingsSchema, duplexAdminSendStatsSchema, duplexAdminOutboundPageSchema, duplexAdminTierShopSchema,
  duplexAgentOutboundPageSchema, duplexAgentSendStatsSchema,
  duplexAdminSmsActionResultSchema, duplexAdminVoiceNumberStatusSchema, duplexAdminVoiceLeaseStateSchema,
  duplexTeamOverviewSchema, duplexTeamMemberSchema, duplexTeamEntitlementQuoteSchema,
  duplexTeamEntitlementOrderSchema, duplexTeamAssignResultSchema, duplexAdminTeamSchema,
  type DuplexAdminSettingsInput, type DuplexAdminSendGroup, type DuplexAdminTiersInput,
  type DuplexAdminSmsActionInput, type DuplexAdminVoiceActionInput,
  type DuplexTeamMemberCreateInput, type DuplexTeamMemberUpdateInput,
  type DuplexTeamEntitlementQuoteInput, type DuplexTeamEntitlementPurchaseInput,
  type DuplexTeamAssignInput, type DuplexTeamRevokeInput, type DuplexTeamReassignInput,
  type DuplexAdminTeamUpdateInput,
} from '@linepool/contracts/ownline';
import { visitorHeaders } from './analytics';
import { L } from './i18n';

/** API failure carrying the server's stable error code (and optional details such as NUMBER_TAKEN alternatives). */
export class OwnlineApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) { super(message); }
}

/**
 * True when a write may have reached the server without its answer reaching us (no connection, or a 5xx from the
 * proxy): the caller keeps its idempotency key so a retry replays instead of creating a second record.
 */
export function answerLost(error: unknown): boolean {
  if (!(error instanceof OwnlineApiError)) return !(error instanceof DOMException && error.name === 'AbortError');
  return error.status === 0 || error.status >= 500;
}

const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }) });

type SmsRead = 'inbox' | 'number';
type Options = { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT'; body?: unknown; idempotent?: boolean | string; signal?: AbortSignal; smsRead?: SmsRead; anyUser?: boolean };

/**
 * P1-04: the account this tab is showing. Every signed-in request carries it, and the server answers 409
 * SESSION_CHANGED when the browser cookie now belongs to someone else (signed in as another account in another tab),
 * so a stale tab never shows, marks read or writes another account's data. The tab then reloads as the current account.
 */
let expectedUserId: string | null = null;
let sessionChangeHandled = false;
export function setExpectedUser(id: string | null) { expectedUserId = id; }
export function expectedUserHeaders(): Record<string, string> { return expectedUserId ? { 'X-Ownline-Expect-User': expectedUserId } : {}; }
function onSessionChanged() {
  expectedUserId = null;
  if (sessionChangeHandled) return;
  sessionChangeHandled = true;
  window.location.reload();
}
// All lease IDs share the number-message limit. Pagination and manual refresh respect the same cooldown.
const smsCooldown = new Map<SmsRead, { until: number; error: OwnlineApiError }>();

export function idempotencyKey() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function request<T extends z.ZodTypeAny>(path: string, schema: T, options: Options = {}): Promise<z.infer<T>> {
  const { smsRead } = options;
  if (smsRead) {
    options.signal?.throwIfAborted();
    const cooldown = smsCooldown.get(smsRead);
    if (cooldown && Date.now() < cooldown.until) throw cooldown.error;
  }
  const headers: Record<string, string> = { Accept: 'application/json', ...visitorHeaders(), ...(options.anyUser ? {} : expectedUserHeaders()) };
  if (options.body !== undefined) headers['Content-Type'] = options.body instanceof Blob ? options.body.type : 'application/json';
  if (options.idempotent) headers['Idempotency-Key'] = typeof options.idempotent === 'string' ? options.idempotent : idempotencyKey();
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: options.method ?? 'GET', headers, credentials: 'same-origin', signal: options.signal,
      ...(options.body === undefined ? {} : { body: options.body instanceof Blob ? options.body : JSON.stringify(options.body) }),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new OwnlineApiError(0, 'NETWORK', L('网络连接失败，请稍后重试', 'Network error, please try again'));
  }
  const text = await response.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* handled below */ }
  if (!response.ok) {
    const parsed = errorSchema.safeParse(json);
    const error = parsed.success
      ? new OwnlineApiError(response.status, parsed.data.error.code, parsed.data.error.message, parsed.data.error.details)
      : new OwnlineApiError(response.status, response.status === 429 ? 'RATE_LIMITED' : response.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'REQUEST_FAILED', L('服务暂不可用', 'Service unavailable'));
    if (error.status === 409 && error.code === 'SESSION_CHANGED') onSessionChanged();
    if (smsRead && error.status === 429) {
      const retryAfter = response.headers.get('Retry-After');
      const now = Date.now();
      const until = retryAfter && /^\d+$/.test(retryAfter)
        ? now + Number(retryAfter) * 1000
        : retryAfter ? Date.parse(retryAfter) : NaN;
      const deadline = Number.isFinite(until) ? until : now + 60_000;
      if (deadline > (smsCooldown.get(smsRead)?.until ?? 0)) smsCooldown.set(smsRead, { until: deadline, error });
    }
    throw error;
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new OwnlineApiError(response.status, 'RESPONSE_INVALID', L('服务返回了无法识别的数据', 'The service returned unexpected data'));
  return parsed.data;
}
type AnalyticsQuery = Omit<OwnlineAnalyticsQuery, 'internal' | 'tz'> & { internal?: OwnlineAnalyticsQuery['internal']; tz?: AnalyticsTz };
const q = (params: Record<string, string | number | boolean | undefined | null>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  return search.size ? `?${search}` : '';
};
const data = <T extends z.ZodTypeAny>(schema: T) => z.object({ data: schema });

/** Agent-shop payment (own Epusdt merchant per shop; see services/core/src/ownline/shop-payments.ts). */
export const shopPaymentSchema = z.object({
  status: z.enum(['NONE', 'PENDING', 'ACTIVE', 'REJECTED', 'DISABLED']),
  appliedAt: z.string().nullable(), contact: z.string().nullable(), note: z.string().nullable(),
  reviewedAt: z.string().nullable(), reviewReason: z.string().nullable(),
});
export type ShopPayment = z.infer<typeof shopPaymentSchema>;
const adminShopPaymentSchema = shopPaymentSchema.extend({
  shopId: z.string(), shopName: z.string(), agentName: z.string(), primaryHost: z.string().nullable(), shopHost: z.string().nullable(),
});
const hostingContributionSchema = z.object({
  hostingUsdPerCardMonth: z.number(),
  total: z.object({ synced: z.number(), listed: z.number(), sold: z.number(), estimatedHostingUsdPerMonth: z.number() }),
  accounts: z.array(z.object({
    accountId: z.string(), externalAccountId: z.string(), shopKind: z.string().nullable(), shopName: z.string().nullable(),
    synced: z.number(), listed: z.number(), leased: z.number(), held: z.number(), sold: z.number(), estimatedHostingUsdPerMonth: z.number(),
  })),
});

/** The alternatives a NUMBER_TAKEN failure carries, or an empty list. */
export function takenAlternatives(error: unknown) {
  if (!(error instanceof OwnlineApiError) || error.code !== 'NUMBER_TAKEN') return [];
  const parsed = ownlineNumberTakenDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data.alternatives : [];
}

// ---------------------------------------------------------------- launch campaigns (services/core/src/ownline/campaigns.ts)
export const campaignStatusSchema = z.object({
  trial: z.object({ enabled: z.boolean(), days: z.object({ min: z.number(), max: z.number() }).nullable(), leftToday: z.number(), leftTotal: z.number(),
    claimed: z.boolean(), eligible: z.boolean() }),
  giftCodes: z.object({ enabled: z.boolean() }),
  invite: z.object({ enabled: z.boolean(), inviterPoints: z.number(), inviteePoints: z.number() }),
  firstTopup: z.object({ enabled: z.boolean(), minPoints: z.number(), bonusPoints: z.number(), used: z.boolean() }),
});
export type CampaignStatus = z.infer<typeof campaignStatusSchema>;
export type CampaignKey = 'trial_number' | 'gift_codes' | 'invite_bonus' | 'first_topup';
const adminCampaignSchema = z.object({
  key: z.enum(['trial_number', 'gift_codes', 'invite_bonus', 'first_topup']), enabled: z.boolean(), active: z.boolean(),
  startsAt: z.string().nullable(), endsAt: z.string().nullable(), config: z.record(z.string(), z.number()), updatedAt: z.string(),
  usage: z.object({ count: z.number(), points: z.number(), today: z.number().optional() }),
});
export type AdminCampaign = z.infer<typeof adminCampaignSchema>;
const giftBatchSchema = z.object({ id: z.string(), name: z.string(), points: z.number(), enabled: z.boolean(), expiresAt: z.string().nullable(),
  createdAt: z.string(), codes: z.number(), capacity: z.number(), used: z.number(), sharedCode: z.string().nullable() });
export type GiftBatch = z.infer<typeof giftBatchSchema>;
const trialClaimSchema = z.object({ id: z.string(), email: z.string(), name: z.string().nullable(), number: z.string(), days: z.number(),
  points: z.number(), claimedAt: z.string(), device: z.string().nullable(), network: z.string().nullable() });
export type TrialClaim = z.infer<typeof trialClaimSchema>;

const feedbackRewardSchema = z.object({ points: z.number(), rewardedAt: z.string(), rewardedBy: z.string().nullable() });
const feedbackItemSchema = z.object({ id: z.string(), body: z.string(), contact: z.string().nullable(), source: z.string(), appVersion: z.string().nullable(),
  device: z.string().nullable(), lang: z.string().nullable(), status: z.enum(['NEW', 'READ', 'DONE']), createdAt: z.string(), email: z.string(), displayName: z.string().nullable(),
  // Feedback rewards (2026-12-04); optional so the page still reads an older API.
  userId: z.string().nullable().optional(), reward: feedbackRewardSchema.nullable().optional() });
export type FeedbackReward = z.infer<typeof feedbackRewardSchema>;
export type FeedbackItem = z.infer<typeof feedbackItemSchema>;
export type FeedbackStatus = FeedbackItem['status'];
const feedbackListSchema = z.object({ counts: z.object({ new: z.number(), total: z.number() }), items: z.array(feedbackItemSchema), nextCursor: z.string().nullable(),
  rewards: z.object({ enabled: z.boolean(), points: z.array(z.number()), monthlyCapPoints: z.number() }).optional() });
const feedbackRewardResultSchema = z.object({ feedbackId: z.string(), userId: z.string(), points: z.number(), balance: z.number(),
  monthUsedPoints: z.number(), monthRemainingPoints: z.number(), reward: feedbackRewardSchema.nullable() });

// ---------------------------------------------------------------- referral (front-end contract; see docs/handoff/OWNLINE-REFERRAL-SPEC.md)
const referralFriendSchema = z.object({
  id: z.string(), name: z.string(), joinedAt: z.string(), firstOrderAt: z.string().nullable(),
  spentPoints: z.number().int().nonnegative(), earnedPoints: z.number().int().nonnegative(), rewardUntil: z.string().nullable(),
});
const referralRewardSchema = z.object({
  id: z.string(), friend: z.string(), orderNo: z.string(), orderPoints: z.number().int().nonnegative(), points: z.number().int(),
  status: z.enum(['PENDING', 'GRANTED', 'REVOKED']), createdAt: z.string(), grantedAt: z.string().nullable(),
});
export const referralSchema = z.object({
  enabled: z.boolean(), code: z.string().nullable(),
  rule: z.object({ ratePercent: z.number().positive(), rewardDays: z.number().int().positive().nullable(), capPerFriend: z.number().int().positive().nullable(), settleDays: z.number().int().nonnegative() }),
  stats: z.object({ invited: z.number().int().nonnegative(), ordered: z.number().int().nonnegative(), earned: z.number().int().nonnegative(), pending: z.number().int().nonnegative() }),
});
export type Referral = z.infer<typeof referralSchema>;
export type ReferralFriend = z.infer<typeof referralFriendSchema>;
export type ReferralReward = z.infer<typeof referralRewardSchema>;
const referralPage = <T extends z.ZodTypeAny>(item: T) => z.object({ data: z.object({ items: z.array(item), nextCursor: z.string().nullable() }) });

export const herosmsServiceModeSchema = z.enum(['ACTIVE', 'PAUSED', 'INTERRUPTED']);
export type HeroSmsServiceMode = z.infer<typeof herosmsServiceModeSchema>;
export const herosmsServiceStateSchema = z.object({
  mode: herosmsServiceModeSchema,
  reason: z.string().nullable(),
  updatedAt: z.string().nullable(),
  updatedBy: z.string().nullable(),
  effectiveEnabled: z.boolean(),
});
export type HeroSmsServiceState = z.infer<typeof herosmsServiceStateSchema>;
export const herosmsStatusSchema = z.object({
  enabled: z.boolean(),
  country: z.string(),
  services: z.array(z.string()),
  endpointPath: z.string(),
  apiBase: z.string(),
  inboundKeyConfigured: z.boolean(),
  outboundKeyConfigured: z.boolean(),
  exclusivityDays: z.number(),
  counts: z.object({
    pool: z.number(), enabled: z.number(), active: z.number(),
    pending: z.number(), delivered_24h: z.number(), sold_30d: z.number(),
  }).nullable(),
  countMap: z.record(z.string(), z.record(z.string(), z.record(z.string(), z.object({ SMS: z.number() })))).optional(),
  serviceState: herosmsServiceStateSchema.optional(),
});
export type HeroSmsStatus = z.infer<typeof herosmsStatusSchema>;
export const herosmsPoolNumberSchema = z.object({
  numberId: z.string(),
  number: z.string(),
  enabled: z.boolean(),
  note: z.string().nullable(),
  addedAt: z.string(),
  disabledAt: z.string().nullable(),
  ownlineSaleAllowedFrom: z.string().nullable(),
  activeActivation: z.object({ id: z.number(), service: z.string().nullable(), startedAt: z.string().nullable() }).nullable(),
  idleAndHealthy: z.boolean(),
  activations: z.number(),
  sold: z.number(),
  blockedServices: z.array(z.string()),
  cancelCounts: z.record(z.string(), z.number()),
});
export type HeroSmsPoolNumber = z.infer<typeof herosmsPoolNumberSchema>;
export const herosmsEligibleNumberSchema = z.object({
  numberId: z.string(),
  number: z.string(),
  listedInOwnlineShop: z.boolean(),
  resourceExpiresAt: z.string().nullable(),
});
export type HeroSmsEligibleNumber = z.infer<typeof herosmsEligibleNumberSchema>;

export const api = {
  // shared auth / account (same routes as every site)
  me: (signal?: AbortSignal) => request('/auth/me', data(userSchema), { signal, anyUser: true }).then(r => r.data as User),
  logout: () => request('/auth/logout', data(z.object({ loggedOut: z.boolean() })), { method: 'POST' }),
  adminSession: (signal?: AbortSignal) => request('/admin/session', data(z.unknown()), { signal }),
  updateProfile: (displayName: string) => request('/account/profile', data(z.unknown()), { method: 'PATCH', body: { displayName } }),

  // public catalog
  site: (signal?: AbortSignal) => request('/ownline/site', R.site, { signal }).then(r => r.data),
  status: (signal?: AbortSignal) => request('/ownline/status', R.publicStatus, { signal }).then(r => r.data),
  summary: (signal?: AbortSignal) => request('/ownline/catalog/summary', R.catalogSummary, { signal }).then(r => r.data),
  areas: (signal?: AbortSignal) => request(`/ownline/catalog/areas${q({ country: 'us' })}`, R.areas, { signal }).then(r => r.data),
  tierStock: (area: string | null, signal?: AbortSignal) => request(`/ownline/catalog/tiers${q({ area: area ?? undefined })}`, R.tierStock, { signal }).then(r => r.data),
  pick: (input: { minDays: number; maxDays: number; area?: string }) => request('/ownline/catalog/pick', R.pick, { method: 'POST', body: input }).then(r => r.data),
  numbers: (input: { area: string | null; digits?: string; cursor?: string | null }, signal?: AbortSignal) =>
    request(`/ownline/catalog/numbers${q({ country: 'us', area: input.area ?? undefined, digits: input.digits || undefined, cursor: input.cursor, limit: 30 })}`, R.numbers, { signal }).then(r => r.data),
  numberOffer: (id: string, signal?: AbortSignal) => request(`/ownline/catalog/numbers/${encodeURIComponent(id)}`, R.numberOffer, { signal }).then(r => r.data),

  // holds and orders
  hold: (input: OwnlineHoldInput) => request('/ownline/holds', R.hold, { method: 'POST', body: input }).then(r => r.data),
  currentHold: (signal?: AbortSignal) => request('/ownline/holds/current', R.currentHold, { signal }).then(r => r.data),
  releaseHold: (id: string) => request(`/ownline/holds/${encodeURIComponent(id)}`, R.holdRelease, { method: 'DELETE' }).then(r => r.data),
  /** Money-moving calls take a caller-held key so a retry after a lost response replays instead of charging again. */
  campaigns: (signal?: AbortSignal) => request('/ownline/campaigns', data(campaignStatusSchema), { signal }).then(r => r.data),
  claimTrial: (turnstileToken?: string) => request('/ownline/campaigns/trial', R.order,
    { method: 'POST', body: turnstileToken ? { turnstileToken } : {} }).then(r => r.data),
  redeemGift: (code: string) => request('/ownline/campaigns/redeem', data(z.object({ points: z.number() })), { method: 'POST', body: { code } }).then(r => r.data),
  sendFeedback: (input: { body: string; contact?: string; source: 'WEB'; lang?: string }) =>
    request('/ownline/feedback', data(z.object({ id: z.string(), createdAt: z.string() })), { method: 'POST', body: input }).then(r => r.data),
  adminFeedback: (status: FeedbackStatus | 'ALL', cursor: string | null, signal?: AbortSignal) => {
    const params = new URLSearchParams({ status });
    if (cursor) params.set('cursor', cursor);
    return request(`/ownline/admin/feedback?${params}`, data(feedbackListSchema), { signal }).then(r => r.data);
  },
  setFeedbackStatus: (id: string, status: FeedbackStatus, expectedStatus: FeedbackStatus) =>
    request(`/ownline/admin/feedback/${id}`, data(feedbackItemSchema.pick({ id: true, status: true })), { method: 'PATCH', body: { status, expectedStatus } }).then(r => r.data),
  /** Gift balance (赠送金) for useful feedback: once per feedback, capped per user per month on the server. */
  rewardFeedback: (id: string, points: number) =>
    request(`/ownline/admin/feedback/${id}/reward`, data(feedbackRewardResultSchema), { method: 'POST', body: { points } }).then(r => r.data),
  adminCampaigns: (signal?: AbortSignal) => request('/ownline/admin/campaigns', data(z.array(adminCampaignSchema)), { signal }).then(r => r.data),
  updateCampaign: (key: CampaignKey, patch: { enabled?: boolean; startsAt?: string | null; endsAt?: string | null; config?: Record<string, number> }) =>
    request(`/ownline/admin/campaigns/${key}`, data(adminCampaignSchema), { method: 'PATCH', body: patch }).then(r => r.data),
  adminTrialClaims: (signal?: AbortSignal) => request('/ownline/admin/campaigns/trial-claims', data(z.array(trialClaimSchema)), { signal }).then(r => r.data),
  adminGiftBatches: (signal?: AbortSignal) => request('/ownline/admin/campaigns/gift-batches', data(z.array(giftBatchSchema)), { signal }).then(r => r.data),
  createGiftBatch: (input: { name: string; points: number; count?: number; sharedCode?: string; maxUses?: number; expiresAt?: string | null }) =>
    request('/ownline/admin/campaigns/gift-batches', data(z.object({ id: z.string() })), { method: 'POST', body: input }).then(r => r.data),
  giftBatchCodes: (id: string) => request(`/ownline/admin/campaigns/gift-batches/${encodeURIComponent(id)}/codes`,
    data(z.array(z.object({ code: z.string(), maxUses: z.number(), used: z.number() }))), {}).then(r => r.data),
  setGiftBatch: (id: string, enabled: boolean) => request(`/ownline/admin/campaigns/gift-batches/${encodeURIComponent(id)}`,
    data(z.object({ id: z.string(), enabled: z.boolean() })), { method: 'PATCH', body: { enabled } }).then(r => r.data),
  rent: (input: OwnlineRentInput, key: string) => request('/ownline/orders', R.order, { method: 'POST', body: input, idempotent: key }).then(r => r.data),
  order: (id: string, signal?: AbortSignal) => request(`/ownline/orders/${encodeURIComponent(id)}`, R.order, { signal }).then(r => r.data),
  orders: (cursor?: string | null, signal?: AbortSignal) => request(`/ownline/orders${q({ cursor })}`, R.orders, { signal }).then(r => r.data),

  // leases
  leases: (signal?: AbortSignal) => request('/ownline/leases', R.leases, { signal }).then(r => r.data.items),
  refreshQuota: (id: string) => request(`/ownline/leases/${encodeURIComponent(id)}/quota/refresh`,
    z.object({ data: z.object({ quota: ownlineQuotaSchema, result: z.enum(['UPDATED', 'NO_DATA', 'TOO_SOON']) }) }), { method: 'POST', body: {} }).then(r => r.data),
  lease: (id: string, signal?: AbortSignal) => request(`/ownline/leases/${encodeURIComponent(id)}`, R.leaseDetail, { signal }).then(r => r.data),
  inbox: (signal?: AbortSignal) => request('/ownline/inbox', R.inbox, { signal, smsRead: 'inbox' }).then(r => r.data),
  // one-time codes (migration 079)
  otpPlatforms: (signal?: AbortSignal) => request('/ownline/otp/platforms', OTP.platforms, { signal, anyUser: true }).then(r => r.data),
  otpOrders: (cursor: string | null, signal?: AbortSignal) => request(`/ownline/otp/orders${q({ cursor, limit: 30 })}`, OTP.orders, { signal }).then(r => r.data),
  otpOrder: (id: string, signal?: AbortSignal) => request(`/ownline/otp/orders/${encodeURIComponent(id)}`, OTP.order, { signal }).then(r => r.data),
  otpBuy: (input: { platformId: string; quoteVersion: number }, key: string) => request('/ownline/otp/orders', OTP.order, { method: 'POST', body: input, idempotent: key }).then(r => r.data),
  // email-code sign-in on /otp (new email = new account)
  emailSignInCode: (email: string, turnstileToken?: string) => request('/auth/email-signin/code', data(z.object({ sent: z.literal(true), expiresAt: z.string(), resendAfterSeconds: z.number() })),
    { method: 'POST', body: { email, ...(turnstileToken ? { turnstileToken } : {}) }, anyUser: true }).then(r => r.data),
  emailSignIn: (email: string, emailCode: string, claimGuest: boolean) => request('/auth/email-signin', data(userSchema),
    { method: 'POST', body: { email, emailCode, ...(claimGuest ? { claimGuest: true } : {}) }, anyUser: true }).then(r => r.data),
  otpCheckout: (input: { platformId: string; quoteVersion: number; paymentMethod?: 'USDT' | 'STRIPE' | 'WECHAT_PAY' }, key: string) => request('/ownline/otp/checkout', R.otpCheckout, { method: 'POST', body: input, idempotent: key, anyUser: true }).then(r => r.data),
  otpLegacyCheckout: (signal: AbortSignal) => request('/ownline/otp/checkout/legacy', data(z.object({ intentId: z.string().uuid().nullable() }).nullable()),
    { signal, anyUser: true }).then(r => r.data),
  otpCheckoutStatus: (id: string, signal?: AbortSignal) => request(`/ownline/otp/checkout/${encodeURIComponent(id)}`, R.otpCheckout, { signal, anyUser: true }).then(r => r.data),
  otpLink: (token: string, signal?: AbortSignal) => request(`/ownline/otp/links/${encodeURIComponent(token)}`, OTP.link, { signal, anyUser: true }).then(r => r.data),
  inboxDaily: (tz: string, signal?: AbortSignal) => request(`/ownline/inbox/daily${q({ tz })}`, R.inboxDaily, { signal }).then(r => r.data),
  messages: (id: string, cursor?: string | null, signal?: AbortSignal) =>
    request(`/ownline/leases/${encodeURIComponent(id)}/messages${q({ cursor })}`, R.messages, { signal, smsRead: 'number' }).then(r => r.data),
  markRead: (id: string, ids?: string[]) => request(`/ownline/leases/${encodeURIComponent(id)}/messages/read`, R.markRead, { method: 'POST', body: ids ? { ids } : {} }).then(r => r.data),
  holdOptions: (id: string, signal?: AbortSignal) => request(`/ownline/leases/${encodeURIComponent(id)}/hold-options`, R.holdOptions, { signal }).then(r => r.data),
  extendHold: (id: string, input: OwnlineHoldExtendInput, key: string) => request(`/ownline/leases/${encodeURIComponent(id)}/hold-extensions`, R.order, { method: 'POST', body: input, idempotent: key }).then(r => r.data),
  renewalOptions: (id: string, signal?: AbortSignal) => request(`/ownline/leases/${encodeURIComponent(id)}/renewal-options`, R.renewalOptions, { signal }).then(r => r.data),
  renew: (id: string, input: OwnlineRenewInput, key: string) => request(`/ownline/leases/${encodeURIComponent(id)}/renewals`, R.order, { method: 'POST', body: input, idempotent: key }).then(r => r.data),
  packs: (signal?: AbortSignal) => request('/ownline/sms-packs', R.packs, { signal }).then(r => r.data.packs),
  buyPack: (id: string, input: OwnlinePackInput, key: string) => request(`/ownline/leases/${encodeURIComponent(id)}/sms-packs`, R.order, { method: 'POST', body: input, idempotent: key }).then(r => r.data),
  buyerKey: (signal?: AbortSignal) => request('/ownline/developer/key', data(ownlineBuyerKeyStateSchema), { signal }).then(r => r.data),
  createBuyerKey: () => request('/ownline/developer/key', data(ownlineBuyerKeyCreatedSchema), { method: 'POST' }).then(r => r.data),
  revokeBuyerKey: () => request('/ownline/developer/key', data(ownlineBuyerKeyRevokedSchema), { method: 'DELETE' }).then(r => r.data),
  forwardTargets: (signal?: AbortSignal) => request('/ownline/forwarding/targets', R.forwardTargets, { signal }).then(r => r.data),
  createForwardTarget: (input: OwnlineForwardTargetInput) => request('/ownline/forwarding/targets', R.forwardCreate, { method: 'POST', body: input }).then(r => r.data),
  updateForwardTarget: (id: string, input: OwnlineForwardTargetUpdateInput) => request(`/ownline/forwarding/targets/${encodeURIComponent(id)}`, R.forwardTarget, { method: 'PATCH', body: input }).then(r => r.data),
  deleteForwardTarget: (id: string) => request(`/ownline/forwarding/targets/${encodeURIComponent(id)}`, data(z.object({ disabled: z.boolean() })), { method: 'DELETE' }).then(r => r.data),
  verifyForwardTarget: (id: string, input: OwnlineForwardVerifyInput) => request(`/ownline/forwarding/targets/${encodeURIComponent(id)}/verify`, R.forwardTarget, { method: 'POST', body: input }).then(r => r.data),
  testForwardTarget: (id: string) => request(`/ownline/forwarding/targets/${encodeURIComponent(id)}/test`, R.forwardTest, { method: 'POST', body: {} }).then(r => r.data),
  forwardJobs: (signal?: AbortSignal) => request('/ownline/forwarding/jobs', R.forwardJobs, { signal }).then(r => r.data.items),
  points: (cursor?: string | null, signal?: AbortSignal, filters?: Pick<OwnlinePointsQuery, 'kind' | 'tz'>) =>
    request(`/ownline/points${q({ cursor, ...filters })}`, R.points, { signal }).then(r => r.data),
  // recharge
  rechargeOverview: (signal?: AbortSignal) => request('/ownline/recharge', R.rechargeOverview, { signal }).then(r => r.data),
  createRecharge: (input: OwnlineRechargeCreateInput) => request('/ownline/recharge/orders', R.rechargeOrder, { method: 'POST', body: input }).then(r => r.data),
  rechargeOrder: (id: string, signal?: AbortSignal) => request(`/ownline/recharge/orders/${encodeURIComponent(id)}`, R.rechargeOrder, { signal }).then(r => r.data),
  /** Give up an unpaid top-up; refused with RECHARGE_ALREADY_PAID once the gateway has seen the transfer. */
  cancelRechargeOrder: (id: string) => request(`/ownline/recharge/orders/${encodeURIComponent(id)}/cancel`, R.rechargeOrder, { method: 'POST', body: {} }).then(r => r.data),
  refreshRechargeOrder: (id: string) => request(`/ownline/recharge/orders/${encodeURIComponent(id)}/refresh`, R.rechargeOrder, { method: 'POST', body: {} }).then(r => r.data),
  rechargeRecords: (query: OwnlineRechargeQuery, signal?: AbortSignal) => request(`/ownline/recharge/records${q({ ...query })}`, R.rechargeRecords, { signal }),


  // agent
  pcSession: (signal?: AbortSignal, options?: { includeNumbers?: boolean }) =>
    request(`/pc/session${q({ includeNumbers: options?.includeNumbers === undefined ? undefined : String(options.includeNumbers) })}`, data(pcSessionSchema), { signal }).then(r => r.data),
  /** Imported messages per day in the browser's time zone, for the console trend chart. */
  pcMessagesDaily: (days: number, signal?: AbortSignal) => request(`/pc/messages/daily${q({ days, tz: Intl.DateTimeFormat().resolvedOptions().timeZone })}`, z.object({ data: z.array(z.object({ day: z.string(), count: z.number() })) }), { signal }).then(r => r.data),
  /** One server page of messages; `totalItems`/`totalPages` describe every matching message on the connection. */
  pcMessages: (input: { numberId?: string; soldOnly?: boolean; search?: string; codesOnly?: boolean; page?: number; pageSize?: number } = {}, signal?: AbortSignal) =>
    request(`/pc/messages${q({
      numberId: input.numberId || undefined,
      soldOnly: input.soldOnly ? 'true' : undefined,
      search: input.search?.trim() || undefined,
      codesOnly: input.codesOnly ? 'true' : undefined,
      page: input.page ?? 1,
      pageSize: input.pageSize ?? 50,
    })}`, paginatedResponseSchema(pcMessageSchema), { signal, smsRead: 'number' })
      .then(r => ({ items: r.data, page: r.pagination.page, pageSize: r.pagination.pageSize, totalItems: r.pagination.totalItems, totalPages: r.pagination.totalPages })),
  /** `expectedWaitingUntil` scopes a stop to the wait the caller saw, so a stale cleanup cannot end a newer wait. */
  pcWait: (numberId: string | null, waiting: boolean, expectedWaitingUntil?: string | null) =>
    request('/pc/wait', data(pcWaitSchema), { method: 'POST', body: { numberId, waiting, expectedWaitingUntil } }).then(r => r.data),
  pcAuthStart: (purpose: 'AGENT_LOGIN' | 'ADMIN_LOGIN' | 'REAUTHORIZE', returnTo?: '/admin' | '/agent') =>
    request('/pc/auth/start', data(pcAuthStartSchema), { method: 'POST', body: returnTo ? { purpose, returnTo } : { purpose } }).then(r => r.data),
  pcUpdateConnection: (enabledCapabilities: PcCapability[]) =>
    request('/pc/connection', data(pcConnectionSchema), { method: 'PATCH', body: { enabledCapabilities } }).then(r => r.data),
  agentNumbers: (params: {
    page?: number; pageSize?: number; status?: string; upstreamHealth?: 'ISSUE' | 'HEALTHY'; area?: string; listed?: boolean; soldOnly?: boolean;
    assignment?: 'ALL' | 'ASSIGNED' | 'UNASSIGNED'; memberUserId?: string;
    search?: string; sort?: 'number' | 'expiry' | 'pc_expiry'; numberId?: string;
  } = {}, signal?: AbortSignal) =>
    request(`/ownline/agent/numbers${q({
      page: params.page, pageSize: params.pageSize, status: params.status, upstreamHealth: params.upstreamHealth, area: params.area,
      listed: params.listed === undefined ? undefined : String(params.listed),
      soldOnly: params.soldOnly ? 'true' : undefined,
      assignment: params.assignment && params.assignment !== 'ALL' ? params.assignment : undefined,
      memberUserId: params.memberUserId || undefined,
      search: params.search?.trim() || undefined,
      sort: params.sort, numberId: params.numberId,
    })}`, R.agentNumbers, { signal }).then(r => r.data),
  agentOrders: (params: Partial<OwnlineAgentOrdersQuery> = {}, signal?: AbortSignal) =>
    request(`/ownline/agent/orders${q({
      page: params.page, pageSize: params.pageSize, kind: params.kind, search: params.search?.trim() || undefined,
    })}`, data(ownlineAgentOrdersResponseSchema), { signal }).then(r => r.data),
  agentNumbersSummary: (signal?: AbortSignal) =>
    request('/ownline/agent/numbers/summary', R.agentNumbersSummary, { signal }).then(r => r.data),
  duplexAgentStats: (signal?: AbortSignal) => request('/duplex/agent/stats', data(duplexAgentSendStatsSchema), { signal }).then(r => r.data),
  duplexAgentOutbound: (params: { numberId?: string; memberUserId?: string; group?: DuplexAdminSendGroup; search?: string; cursor?: string | null }, signal?: AbortSignal) =>
    request(`/duplex/agent/outbound${q(params)}`, data(duplexAgentOutboundPageSchema), { signal }).then(r => r.data),
  // Duplex B2B team workspace (PinClode agent boss)
  duplexTeamOverview: (signal?: AbortSignal) => request('/duplex/agent/team/overview', data(duplexTeamOverviewSchema), { signal }).then(r => r.data),
  duplexTeamMembers: (signal?: AbortSignal) => request('/duplex/agent/team/members', data(z.object({ items: z.array(duplexTeamMemberSchema) })), { signal }).then(r => r.data.items),
  duplexCreateTeamMember: (input: DuplexTeamMemberCreateInput) => request('/duplex/agent/team/members', data(duplexTeamMemberSchema), { method: 'POST', body: input }).then(r => r.data),
  duplexUpdateTeamMember: (userId: string, input: DuplexTeamMemberUpdateInput) =>
    request(`/duplex/agent/team/members/${encodeURIComponent(userId)}`, data(duplexTeamMemberSchema), { method: 'PATCH', body: input }).then(r => r.data),
  duplexQuoteEntitlements: (input: DuplexTeamEntitlementQuoteInput) =>
    request('/duplex/agent/team/entitlements/quote', data(duplexTeamEntitlementQuoteSchema), { method: 'POST', body: input }).then(r => r.data),
  duplexPurchaseEntitlements: (input: DuplexTeamEntitlementPurchaseInput, key: string) =>
    request('/duplex/agent/team/entitlements/purchase', data(duplexTeamEntitlementOrderSchema), { method: 'POST', body: input, idempotent: key }).then(r => r.data),
  duplexEntitlementOrders: (signal?: AbortSignal) =>
    request('/duplex/agent/team/orders', data(z.object({ items: z.array(duplexTeamEntitlementOrderSchema) })), { signal }).then(r => r.data.items),
  duplexAssignNumbers: (input: DuplexTeamAssignInput) =>
    request('/duplex/agent/team/assignments/assign', data(duplexTeamAssignResultSchema), { method: 'POST', body: input }).then(r => r.data),
  duplexRevokeNumbers: (input: DuplexTeamRevokeInput) =>
    request('/duplex/agent/team/assignments/revoke', data(duplexTeamAssignResultSchema), { method: 'POST', body: input }).then(r => r.data),
  duplexReassignNumbers: (input: DuplexTeamReassignInput) =>
    request('/duplex/agent/team/assignments/reassign', data(duplexTeamAssignResultSchema), { method: 'POST', body: input }).then(r => r.data),
  agentPcWebhook: (signal?: AbortSignal) => request('/ownline/agent/pc-webhook', R.agentPcWebhook, { signal }).then(r => r.data),
  agentIssuePcWebhookRoute: () => request('/ownline/agent/pc-webhook/route', R.agentPcWebhook, { method: 'POST', body: {} }).then(r => r.data),
  agentSavePcWebhookCallback: (callbackUrl: string | null) => request('/ownline/agent/pc-webhook/callback', R.agentPcWebhook, { method: 'PUT', body: { callbackUrl } }).then(r => r.data),
  agentSavePcWebhookSecret: (secret: string) => request('/ownline/agent/pc-webhook', R.agentPcWebhook, { method: 'PUT', body: { secret } }).then(r => r.data),
  agentRemovePcWebhook: () => request('/ownline/agent/pc-webhook', R.agentPcWebhook, { method: 'DELETE' }).then(r => r.data),
  agentSyncNumbers: () => request('/ownline/agent/numbers/sync', data(z.object({ queued: z.boolean() })), { method: 'POST', body: {} }).then(r => r.data),
  // one-click number purchase on the agent's own PinClode account (PinClode charges and delivers; we only sync)
  purchasePlans: (signal?: AbortSignal) => request('/ownline/agent/number-purchases/plans', R.purchasePlans, { signal }).then(r => r.data.plans),
  purchaseQuote: (input: OwnlinePurchaseQuoteInput) => request('/ownline/agent/number-purchases/quotes', R.purchaseQuote, { method: 'POST', body: input }).then(r => r.data),
  /** `key` is held by the caller: a retry after a lost answer must reuse it so PinClode replays instead of buying twice. */
  purchaseOrder: (input: OwnlinePurchaseOrderInput, key: string) => request('/ownline/agent/number-purchases/orders', R.purchaseOrder, { method: 'POST', body: input, idempotent: key }).then(r => r.data),
  purchaseOrders: (cursor?: string | null, signal?: AbortSignal) => request(`/ownline/agent/number-purchases/orders${q({ cursor })}`, R.purchaseOrders, { signal }).then(r => r.data),
  purchaseOrderDetail: (id: string, signal?: AbortSignal) => request(`/ownline/agent/number-purchases/orders/${encodeURIComponent(id)}`, R.purchaseOrder, { signal }).then(r => r.data),
  agentShop: (signal?: AbortSignal) => request('/ownline/agent/shop', R.agentShop, { signal }).then(r => r.data),
  agentRevenue: (days: number, signal?: AbortSignal) => request(`/ownline/agent/revenue?days=${days}`, R.agentRevenue, { signal }).then(r => r.data),
  agentPayment: (signal?: AbortSignal) => request('/ownline/agent/payment', data(shopPaymentSchema), { signal }).then(r => r.data),
  applyAgentPayment: (input: { contact: string; note: string }) => request('/ownline/agent/payment/apply', data(shopPaymentSchema), { method: 'POST', body: input }).then(r => r.data),
  adminShopPayments: (signal?: AbortSignal) => request('/ownline/admin/shop-payments', data(z.array(adminShopPaymentSchema)), { signal }).then(r => r.data),
  reviewShopPayment: (shopId: string, input: { decision: 'DONE' | 'REJECTED'; reason: string }) =>
    request(`/ownline/admin/shop-payments/${encodeURIComponent(shopId)}/review`, data(shopPaymentSchema), { method: 'POST', body: input }).then(r => r.data),
  adminHostingContribution: (signal?: AbortSignal) => request('/ownline/admin/hosting-contribution', data(hostingContributionSchema), { signal }).then(r => r.data),
  agentTermPricing: (signal?: AbortSignal) => request('/ownline/agent/term-pricing', R.agentTermPricing, { signal }).then(r => r.data.pricing),
  saveAgentTermPricing: (input: OwnlineTermPricingInput) => request('/ownline/agent/term-pricing', R.agentTermPricing, { method: 'PUT', body: input }).then(r => r.data.pricing),
  agentPlans: (signal?: AbortSignal) => request('/ownline/agent/plans', R.agentPlans, { signal }).then(r => r.data.items),
  updateAgentPlan: (days: number, input: OwnlineAgentPlanInput) => request(`/ownline/agent/plans/${days}`, R.agentPlans, { method: 'PUT', body: input }).then(r => r.data.items),
  agentHoldPlans: (signal?: AbortSignal) => request('/ownline/agent/hold-plans', R.agentPlans, { signal }).then(r => r.data.items),
  updateAgentHoldPlan: (days: number, input: OwnlineAgentPlanInput) => request(`/ownline/agent/hold-plans/${days}`, R.agentPlans, { method: 'PUT', body: input }).then(r => r.data.items),
  updateAgentShop: (input: OwnlineShopProfileInput) => request('/ownline/agent/shop', R.agentShop, { method: 'PATCH', body: input }).then(r => r.data),
  openAgentShop: (input: OwnlineAgentOpenShopInput) => request('/ownline/agent/shop', R.agentShop, { method: 'POST', body: input }).then(r => r.data),
  uploadShopAsset: (kind: 'LOGO' | 'FAVICON', file: File) => request(`/ownline/agent/shop/assets/${kind}`, R.agentShop, { method: 'POST', body: file }).then(r => r.data),
  removeShopAsset: (kind: 'LOGO' | 'FAVICON') => request(`/ownline/agent/shop/assets/${kind}`, R.agentShop, { method: 'DELETE' }).then(r => r.data),
  listAllAgentNumbers: () => request('/ownline/agent/numbers/list-all', data(z.object({ updated: z.number().int().nonnegative(), listed: z.boolean() })), { method: 'POST', body: {} }).then(r => r.data),
  setAgentListing: (input: OwnlineListingInput) => request('/ownline/agent/numbers/listing', data(z.object({ updated: z.number().int().nonnegative(), listed: z.boolean() })), { method: 'PATCH', body: input }).then(r => r.data),
  agentBuyers: (params: { search?: string; page?: number; pageSize?: number } | string = '', signal?: AbortSignal) => {
    const query = typeof params === 'string' ? { search: params } : params;
    return request(`/ownline/agent/buyers${q({ search: query.search?.trim() || undefined, page: query.page, pageSize: query.pageSize })}`, R.agentBuyers, { signal }).then(r => r.data);
  },
  agentBuyerLedger: (id: string, params: { page?: number; pageSize?: number } = {}, signal?: AbortSignal) =>
    request(`/ownline/agent/buyers/${encodeURIComponent(id)}/ledger${q(params)}`,
      data(z.object({ items: z.array(ownlineAgentBuyerLedgerEntrySchema), pagination: paginationSchema })), { signal }).then(r => r.data),
  adjustAgentBuyerPoints: (id: string, input: OwnlineAgentPointsInput, key: string) => request(`/ownline/agent/buyers/${encodeURIComponent(id)}/points`, R.agentPoints, { method: 'POST', body: input, idempotent: key }).then(r => r.data),
  agentDomains: (signal?: AbortSignal) => request('/ownline/agent/domains', R.agentDomains, { signal }).then(r => r.data),
  addAgentDomain: (hostname: string) => request('/ownline/agent/domains', R.agentDomains, { method: 'POST', body: { hostname } }).then(r => r.data),
  verifyAgentDomain: (id: string) => request(`/ownline/agent/domains/${encodeURIComponent(id)}/verify`, R.agentDomains, { method: 'POST' }).then(r => r.data),
  activateAgentDomain: (id: string) => request(`/ownline/agent/domains/${encodeURIComponent(id)}/activate`, R.agentDomains, { method: 'POST' }).then(r => r.data),
  disableAgentDomain: (id: string) => request(`/ownline/agent/domains/${encodeURIComponent(id)}/disable`, R.agentDomains, { method: 'POST' }).then(r => r.data),

  // shop showcase (public)
  shop: (slug: string, signal?: AbortSignal) => request(`/ownline/shops/${encodeURIComponent(slug)}`, R.shopShowcase, { signal }).then(r => r.data),

  // admin
  adminAnalytics: (query: AnalyticsQuery, signal?: AbortSignal) =>
    request(`/ownline/admin/analytics${q(query)}`, data(ownlineAnalyticsReportSchema), { signal }).then(r => r.data),
  adminAnalyticsPeople: (query: OwnlineAnalyticsPeopleQuery, signal?: AbortSignal) =>
    request(`/ownline/admin/analytics/people${q(query)}`, data(ownlineAnalyticsPeopleSchema), { signal }).then(r => r.data),
  adminAnalyticsTimeline: (query: { person: string; from: string; to: string; tz?: AnalyticsTz }, signal?: AbortSignal) =>
    request(`/ownline/admin/analytics/people/timeline${q(query)}`, data(ownlineAnalyticsTimelineSchema), { signal }).then(r => r.data),
  adminAppAnalytics: (query: AnalyticsQuery, signal?: AbortSignal) =>
    request(`/ownline/admin/analytics/app${q(query)}`, data(ownlineAppAnalyticsReportSchema), { signal }).then(r => r.data),
  adminAppAnalyticsPeople: (query: OwnlineAppAnalyticsPeopleQuery, signal?: AbortSignal) =>
    request(`/ownline/admin/analytics/app/people${q(query)}`, data(ownlineAppAnalyticsPeopleSchema), { signal }).then(r => r.data),
  adminAppAnalyticsTimeline: (query: { installId: string; from: string; to: string; tz?: AnalyticsTz }, signal?: AbortSignal) =>
    request(`/ownline/admin/analytics/app/people/timeline${q(query)}`, data(ownlineAnalyticsTimelineSchema), { signal }).then(r => r.data),
  adminInsightsUsers: (query: {
    search?: string; segment?: string; accountSegment?: 'ALL' | 'RETAIL' | 'TEAM_MEMBER'; sort?: string;
    internal?: 'exclude' | 'include'; shopId?: OwnlineAdminShopFilter; tz?: AnalyticsTz; limit?: number; offset?: number;
  }, signal?: AbortSignal) =>
    request(`/ownline/admin/analytics/users${q(query)}`, data(ownlineAdminInsightsUsersSchema), { signal }).then(r => r.data),
  adminUserDetail: (id: string, tz: AnalyticsTz = 'Asia/Shanghai', signal?: AbortSignal) =>
    request(`/ownline/admin/analytics/users/${encodeURIComponent(id)}${q({ tz })}`, data(ownlineAdminUserDetailSchema), { signal }).then(r => r.data),
  adminAnalyticsInsights: (query: {
    days?: 30 | 60 | 90; cohortBy?: 'signup' | 'first_order' | 'app_install'; metric?: 'visit' | 'business'; internal?: 'exclude' | 'include'; shopId?: OwnlineAdminShopFilter; tz?: AnalyticsTz;
  }, signal?: AbortSignal) =>
    request(`/ownline/admin/analytics/insights${q(query)}`, data(ownlineAnalyticsInsightsSchema), { signal }).then(r => r.data),
  adminCohortPeople: (query: {
    cohortBy?: 'signup' | 'first_order' | 'app_install'; metric?: 'visit' | 'business'; cohortStart: string; dayOffset: 1 | 3 | 7 | 14 | 30; state?: 'retained' | 'churned'; internal?: 'exclude' | 'include'; shopId?: OwnlineAdminShopFilter; tz?: AnalyticsTz;
  }, signal?: AbortSignal) =>
    request(`/ownline/admin/analytics/insights/cohort-people${q(query)}`, data(ownlineCohortPeopleSchema), { signal }).then(r => r.data),
  // Duplex administrator (DUPLEX build only; the OwnLine API answers 404).
  duplexSettings: (signal?: AbortSignal) => request('/duplex/admin/settings', data(duplexAdminSettingsSchema), { signal }).then(r => r.data),
  setDuplexSettings: (input: DuplexAdminSettingsInput) => request('/duplex/admin/settings', data(duplexAdminSettingsSchema), { method: 'PUT', body: input }).then(r => r.data),
  duplexStats: (signal?: AbortSignal) => request('/duplex/admin/stats', data(duplexAdminSendStatsSchema), { signal }).then(r => r.data),
  duplexAdminTeams: (paramsOrSignal?: AbortSignal | { search?: string; enabled?: 'ALL' | 'true' | 'false' }, maybeSignal?: AbortSignal) => {
    const isSignal = paramsOrSignal instanceof AbortSignal;
    const params = isSignal ? {} : (paramsOrSignal ?? {});
    const signal = isSignal ? paramsOrSignal : maybeSignal;
    return request(`/duplex/admin/teams${q(params)}`, data(z.object({ items: z.array(duplexAdminTeamSchema) })), { signal }).then(r => r.data.items);
  },
  duplexAdminUpdateTeam: (agentId: string, input: DuplexAdminTeamUpdateInput) =>
    request(`/duplex/admin/teams/${encodeURIComponent(agentId)}`, data(duplexAdminTeamSchema), { method: 'PATCH', body: input }).then(r => r.data),
  duplexOutbound: (params: { group?: DuplexAdminSendGroup; leaseSource?: 'ALL' | 'PURCHASE' | 'TEAM_ASSIGN'; search?: string; cursor?: string | null }, signal?: AbortSignal) =>
    request(`/duplex/admin/outbound${q(params)}`, data(duplexAdminOutboundPageSchema), { signal }).then(r => r.data),
  retryDuplexSms: (id: string, input: DuplexAdminSmsActionInput = {}) =>
    request(`/duplex/admin/sms/${encodeURIComponent(id)}/retry`, data(duplexAdminSmsActionResultSchema), { method: 'POST', body: input }).then(r => r.data),
  cancelDuplexSms: (id: string, input: DuplexAdminSmsActionInput = {}) =>
    request(`/duplex/admin/sms/${encodeURIComponent(id)}/cancel`, data(duplexAdminSmsActionResultSchema), { method: 'POST', body: input }).then(r => r.data),
  duplexVoiceNumber: (numberId: string, signal?: AbortSignal) =>
    request(`/duplex/admin/voice/numbers/${encodeURIComponent(numberId)}`, data(duplexAdminVoiceNumberStatusSchema), { signal }).then(r => r.data),
  duplexVoiceUser: (userId: string, signal?: AbortSignal) =>
    request(`/duplex/admin/voice/users/${encodeURIComponent(userId)}`, data(z.object({
      userId: z.string(),
      voiceEnabled: z.boolean(),
      leases: z.array(duplexAdminVoiceLeaseStateSchema),
    })), { signal }).then(r => r.data),
  duplexVoiceForceRevoke: (numberId: string, input: DuplexAdminVoiceActionInput) =>
    request(`/duplex/admin/voice/numbers/${encodeURIComponent(numberId)}/force-revoke`, data(z.object({
      numberId: z.string(),
      action: z.string(),
      leaseIds: z.array(z.string()),
      carrierRevoked: z.boolean(),
      carrierError: z.string().nullable(),
      outcome: z.string(),
    })), { method: 'POST', body: input }).then(r => r.data),
  duplexVoiceSuspend: (numberId: string, input: DuplexAdminVoiceActionInput) =>
    request(`/duplex/admin/voice/numbers/${encodeURIComponent(numberId)}/suspend`, data(z.object({
      numberId: z.string(), leaseId: z.string(), clientId: z.string(), action: z.string(), result: z.unknown(),
    })), { method: 'POST', body: input }).then(r => r.data),
  duplexVoiceResume: (numberId: string, input: DuplexAdminVoiceActionInput) =>
    request(`/duplex/admin/voice/numbers/${encodeURIComponent(numberId)}/resume`, data(z.object({
      numberId: z.string(), leaseId: z.string(), clientId: z.string(), action: z.string(), result: z.unknown(),
    })), { method: 'POST', body: input }).then(r => r.data),
  duplexTiers: (signal?: AbortSignal) => request('/duplex/admin/tiers', data(z.object({ items: z.array(duplexAdminTierShopSchema) })), { signal }).then(r => r.data),
  setDuplexTiers: (shopId: string, input: DuplexAdminTiersInput) => request(`/duplex/admin/tiers/${encodeURIComponent(shopId)}`, data(z.object({ items: z.array(duplexAdminTierShopSchema) })), { method: 'PUT', body: input }).then(r => r.data),
  adminOfficialPricing: (signal?: AbortSignal, shopId?: string) =>
    request(`/ownline/admin/official-pricing${q({ shopId })}`, data(ownlineAdminOfficialPricingSchema), { signal }).then(r => r.data),
  saveAdminOfficialPlan: (shopId: string, days: number, input: OwnlineAgentPlanInput) =>
    request(`/ownline/admin/official-pricing/plans/${days}${q({ shopId })}`, data(ownlineAdminOfficialPricingSchema), { method: 'PUT', body: { ...input, shopId } }).then(r => r.data),
  saveAdminOfficialTermPricing: (shopId: string, input: OwnlineTermPricingInput) =>
    request(`/ownline/admin/official-pricing/term-pricing${q({ shopId })}`, data(ownlineAdminOfficialPricingSchema), { method: 'PUT', body: { ...input, shopId } }).then(r => r.data),
  adminOverview: (signal?: AbortSignal, params?: { days?: number; tz?: string; shopId?: OwnlineAdminShopFilter; segment?: OwnlineAdminOverviewSegment }) =>
    request(`/ownline/admin/overview${q({ days: params?.days, tz: params?.tz ?? 'Asia/Shanghai', shopId: params?.shopId, segment: params?.segment })}`, R.adminOverview, { signal }).then(r => r.data),
  adminOverviewSeries: (params: { days?: number; tz?: string; shopId?: OwnlineAdminShopFilter; segment?: OwnlineAdminOverviewSegment } = {}, signal?: AbortSignal) =>
    request(`/ownline/admin/overview/series${q({ days: params.days, tz: params.tz ?? 'Asia/Shanghai', shopId: params.shopId, segment: params.segment })}`, data(ownlineAdminOverviewSeriesSchema), { signal }).then(r => r.data),
  adminNumbers: (params: { status?: string; upstreamHealth?: string; shopId?: OwnlineAdminShopFilter; leaseSource?: 'ALL' | 'PURCHASE' | 'TEAM_ASSIGN'; search?: string; cursor?: string | null }, signal?: AbortSignal) =>
    request(`/ownline/admin/numbers${q(params)}`, R.adminNumbers, { signal }).then(r => r.data),
  relist: (id: string, reason: string) => request(`/ownline/admin/numbers/${encodeURIComponent(id)}/relist`, R.adminNumber, { method: 'POST', body: { reason } }).then(r => r.data),
  holdNumber: (id: string, hold: boolean, reason: string) =>
    request(`/ownline/admin/numbers/${encodeURIComponent(id)}/hold`, R.adminNumber, { method: 'POST', body: { hold, reason } }).then(r => r.data),
  setAdminNumberHold: (id: string, input: OwnlineAdminNumberHoldInput) =>
    request(`/ownline/admin/numbers/${encodeURIComponent(id)}/hold`, R.adminNumber, { method: 'POST', body: input }).then(r => r.data),
  terminateRefundNumber: (id: string, input: OwnlineAdminTerminateRefundInput) =>
    request(`/ownline/admin/numbers/${encodeURIComponent(id)}/terminate-refund`,
      data(z.object({
        leaseId: z.string(),
        numberId: z.string(),
        status: z.string().optional(),
        refundMode: z.string(),
        refundedPoints: z.number().optional(),
        refundPoints: z.number().optional(),
        balance: z.number().nullable().optional(),
        balanceAfter: z.number().nullable().optional(),
        sipRevoked: z.boolean().optional(),
      })),
      { method: 'POST', body: input }).then(r => {
        const d = r.data;
        const refunded = d.refundedPoints ?? d.refundPoints ?? 0;
        const bal = d.balance ?? d.balanceAfter ?? null;
        return {
          leaseId: d.leaseId,
          numberId: d.numberId,
          status: d.status ?? 'RELEASED',
          refundMode: d.refundMode,
          refundedPoints: refunded,
          refundPoints: refunded,
          balance: bal,
          balanceAfter: bal,
          sipRevoked: Boolean(d.sipRevoked),
        };
      }),
  swapNumber: (id: string, input: OwnlineAdminSwapNumberInput) =>
    request(`/ownline/admin/numbers/${encodeURIComponent(id)}/swap`,
      data(z.object({
        oldLeaseId: z.string(),
        newLeaseId: z.string(),
        oldNumberId: z.string(),
        newNumberId: z.string(),
        newNumber: z.string().optional(),
        newPhoneNumber: z.string().optional(),
        expiresAt: z.string(),
        holdUntil: z.string(),
        migratedForwardTargets: z.number().optional(),
        capabilityTier: z.string().optional(),
      })),
      { method: 'POST', body: input }).then(r => {
        const d = r.data;
        const phone = d.newNumber ?? d.newPhoneNumber ?? '';
        return {
          oldLeaseId: d.oldLeaseId,
          newLeaseId: d.newLeaseId,
          oldNumberId: d.oldNumberId,
          newNumberId: d.newNumberId,
          newNumber: phone,
          newPhoneNumber: phone,
          expiresAt: d.expiresAt,
          holdUntil: d.holdUntil,
          migratedForwardTargets: d.migratedForwardTargets ?? 0,
          capabilityTier: d.capabilityTier,
        };
      }),
  rehomeNumber: (id: string, input: OwnlineAdminRehomeNumberInput) =>
    request(`/ownline/admin/numbers/${encodeURIComponent(id)}/rehome`,
      data(z.object({
        numberId: z.string().optional(),
        id: z.string().optional(),
        previousConnectionId: z.string().optional(),
        targetConnectionId: z.string().optional(),
        resolvedConflicts: z.number().optional(),
      }).passthrough()),
      { method: 'POST', body: input }).then(r => ({
        ...r.data,
        resolvedConflicts: r.data.resolvedConflicts ?? 0,
      })),
  adminOrders: (params: { search?: string; kind?: string; shopId?: OwnlineAdminShopFilter; cursor?: string | null }, signal?: AbortSignal) =>
    request(`/ownline/admin/orders${q(params)}`, R.adminOrders, { signal }).then(r => r.data),
  adminRecharges: (query: OwnlineAdminRechargeQuery, signal?: AbortSignal) => request(`/ownline/admin/recharges${q({ ...query })}`, R.adminRecharges, { signal }),
  resolveAdminRecharge: (id: string, note: string) =>
    request(`/ownline/admin/recharges/${encodeURIComponent(id)}/resolve`,
      data(z.object({
        orderId: z.string(),
        resolvedCount: z.number().int().nonnegative(),
        note: z.string().optional(),
        manualReview: z.boolean().optional(),
      })),
      { method: 'POST', body: { note } }).then(r => ({
        orderId: r.data.orderId,
        resolvedCount: r.data.resolvedCount,
        note: r.data.note ?? note,
        manualReview: r.data.manualReview ?? false,
      })),
  refreshAdminRecharge: (id: string) =>
    request(`/ownline/admin/recharges/${encodeURIComponent(id)}/refresh`,
      data(z.object({ orderId: z.string(), status: z.string(), lastError: z.string().nullable() })),
      { method: 'POST', body: {} }).then(r => r.data),
  adminUsers: (params: { search?: string; shopId?: OwnlineAdminShopFilter; cursor?: string | null }, signal?: AbortSignal) =>
    request(`/ownline/admin/users${q(params)}`, R.adminUsers, { signal }).then(r => r.data),
  setAdminUserStatus: (id: string, input: OwnlineAdminUserStatusInput) =>
    request(`/ownline/admin/users/${encodeURIComponent(id)}/status`,
      data(z.object({
        id: z.string().optional(),
        userId: z.string().optional(),
        status: z.enum(['ACTIVE', 'DISABLED']),
        sessionsRevoked: z.number().optional(),
        revokedSessions: z.number().optional(),
      })),
      { method: 'POST', body: input }).then(r => {
        const d = r.data;
        const revoked = d.revokedSessions ?? d.sessionsRevoked ?? 0;
        const uid = d.userId ?? d.id ?? id;
        return { id: uid, userId: uid, status: d.status, sessionsRevoked: revoked, revokedSessions: revoked };
      }),
  grantPoints: (id: string, points: number, reason: string, key: string) =>
    request(`/ownline/admin/users/${encodeURIComponent(id)}/points-grant`, R.pointsGrant, { method: 'POST', body: { points, reason }, idempotent: key }).then(r => r.data),
  adminShops: (signal?: AbortSignal, params?: { search?: string; status?: 'ACTIVE' | 'SUSPENDED'; kind?: 'OFFICIAL' | 'AGENT' }) =>
    request(`/ownline/admin/shops${q(params ?? {})}`, R.adminShops, { signal }).then(r => r.data),
  adminShopSummary: (id: string, signal?: AbortSignal) =>
    request(`/ownline/admin/shops/${encodeURIComponent(id)}/summary`, R.adminShopSummary, { signal }).then(r => r.data),
  openShop: (input: OwnlineOpenShopInput) => request('/ownline/admin/shops', R.adminShop, { method: 'POST', body: input }).then(r => r.data),
  suspendShop: (id: string, reason: string) => request(`/ownline/admin/shops/${encodeURIComponent(id)}/suspend`, R.adminShop, { method: 'POST', body: { reason } }).then(r => r.data),
  unsuspendShop: (id: string, reason?: string) => request(`/ownline/admin/shops/${encodeURIComponent(id)}/unsuspend`, R.adminShop, { method: 'POST', body: reason ? { reason } : {} }).then(r => r.data),
  makeShopOfficial: (id: string, reason: string) => request(`/ownline/admin/shops/${encodeURIComponent(id)}/official`, R.adminShop, { method: 'POST', body: { reason } }).then(r => r.data),
  adminAudit: (params: {
    action?: string; actorId?: string; targetType?: string; targetId?: string; search?: string;
    page?: number; pageSize?: number; cursor?: string | null; limit?: number;
  } = {}, signal?: AbortSignal) =>
    request(`/ownline/admin/audit${q({
      action: params.action || undefined,
      actorId: params.actorId || undefined,
      targetType: params.targetType || undefined,
      targetId: params.targetId?.trim() || undefined,
      search: params.search?.trim() || undefined,
      page: params.page,
      pageSize: params.pageSize,
      cursor: params.cursor || undefined,
      limit: params.limit,
    })}`, data(z.object({
      items: z.array(z.object({
        id: z.string(),
        actorId: z.string(),
        actorName: z.string().nullable().optional(),
        actorEmail: z.string().nullable().optional(),
        action: z.string(),
        targetId: z.string(),
        targetType: z.string().optional(),
        reason: z.string(),
        beforeData: z.unknown().nullable().optional(),
        afterData: z.unknown().nullable().optional(),
        createdAt: z.string(),
      })),
      pagination: paginationSchema.optional(),
      actions: z.array(z.string()).optional(),
      nextCursor: z.string().nullable().optional(),
    })), { signal }).then(r => r.data),
  adminDeliveries: (params: { outcome?: string; search?: string; cursor?: string | null }, signal?: AbortSignal) =>
    request(`/ownline/admin/deliveries${q(params)}`, R.adminDeliveries, { signal }).then(r => r.data),
  adminOtpOrders: (params: { status?: string; platform?: string; search?: string; cursor?: string | null; limit?: number }, signal?: AbortSignal) => request(`/ownline/admin/otp/orders${q(params)}`, OTP.adminOrders, { signal }).then(r => r.data),
  cancelAdminOtpOrder: (id: string, reason: string) =>
    request(`/ownline/admin/otp/orders/${encodeURIComponent(id)}/cancel`,
      data(z.object({ orderId: z.string(), status: z.string(), refundedPoints: z.number(), balance: z.number() })),
      { method: 'POST', body: { reason } }).then(r => r.data),
  adminOtpMessages: (params: { usage?: string; code?: string; search?: string; shopId?: OwnlineAdminShopFilter; cursor?: string | null; limit?: number }, signal?: AbortSignal) => request(`/ownline/admin/otp/messages${q(params)}`, OTP.adminMessages, { signal }).then(r => r.data),
  adminOtpPlatforms: (signal?: AbortSignal) => request('/ownline/admin/otp/platforms', OTP.adminPlatforms, { signal }).then(r => r.data),
  updateAdminOtpPlatform: (id: string, input: OwnlineAdminOtpPlatformInput) =>
    request(`/ownline/admin/otp/platforms/${encodeURIComponent(id)}`, OTP.adminPlatforms, { method: 'PATCH', body: input }).then(r => r.data),
  retryDelivery: (provider: string, id: string) => request(`/ownline/admin/deliveries/${encodeURIComponent(provider)}/${encodeURIComponent(id)}/retry`, data(z.unknown()), { method: 'POST', body: {} }),
  adminPlanDurations: (signal?: AbortSignal) => request('/ownline/admin/plan-durations', R.planDurations, { signal }).then(r => r.data.items),
  setAdminPlanDuration: (days: number, enabled: boolean) => request(`/ownline/admin/plan-durations/${days}`, R.planDurations, { method: 'PATCH', body: { enabled } }).then(r => r.data.items),
  adminHoldDurations: (signal?: AbortSignal) => request('/ownline/admin/hold-durations', R.planDurations, { signal }).then(r => r.data.items),
  setAdminHoldDuration: (days: number, enabled: boolean) => request(`/ownline/admin/hold-durations/${days}`, R.planDurations, { method: 'PATCH', body: { enabled } }).then(r => r.data.items),
  adminShopHoldPlans: (id: string, signal?: AbortSignal) => request(`/ownline/admin/shops/${encodeURIComponent(id)}/hold-plans`, R.agentPlans, { signal }).then(r => r.data.items),
  updateAdminShopHoldPlan: (id: string, days: number, input: OwnlineAgentPlanInput) => request(`/ownline/admin/shops/${encodeURIComponent(id)}/hold-plans/${days}`, R.agentPlans, { method: 'PUT', body: input }).then(r => r.data.items),
  // referral (buyer)
  referral: (signal?: AbortSignal) => request('/ownline/referral', data(referralSchema), { signal }).then(r => r.data),
  referralFriends: (cursor?: string | null, signal?: AbortSignal) => request(`/ownline/referral/friends${q({ cursor })}`, referralPage(referralFriendSchema), { signal }).then(r => r.data),
  referralRewards: (cursor?: string | null, signal?: AbortSignal) => request(`/ownline/referral/rewards${q({ cursor })}`, referralPage(referralRewardSchema), { signal }).then(r => r.data),

  adminConnections: (signal?: AbortSignal) => request('/admin/pc/connections', data(z.array(pcConnectionSchema)), { signal }).then(r => r.data),
  adminHeroSmsStatus: (signal?: AbortSignal) => request('/ownline/admin/herosms', data(herosmsStatusSchema), { signal }).then(r => r.data),
  adminHeroSmsSetServiceState: (input: { mode: HeroSmsServiceMode; reason?: string; abortActive?: boolean }) =>
    request('/ownline/admin/herosms/service-state', data(z.object({ serviceState: herosmsServiceStateSchema, abortedActivations: z.number(), cancelledOutbox: z.number() })), { method: 'POST', body: input }).then(r => r.data),
  adminHeroSmsInterruptActivation: (id: number, reason?: string) =>
    request(`/ownline/admin/herosms/activations/${id}/interrupt`, data(z.object({ activationId: z.number(), numberId: z.string(), status: z.string(), cancelledOutbox: z.number() })), { method: 'POST', body: reason ? { reason } : {} }).then(r => r.data),
  adminHeroSmsNumbers: (signal?: AbortSignal) =>
    request('/ownline/admin/herosms/numbers', data(z.object({ items: z.array(herosmsPoolNumberSchema) })), { signal }).then(r => r.data),
  adminHeroSmsEligible: (params: { search?: string; limit?: number } = {}, signal?: AbortSignal) =>
    request(`/ownline/admin/herosms/eligible${q(params)}`, data(z.object({ items: z.array(herosmsEligibleNumberSchema) })), { signal }).then(r => r.data),
  adminHeroSmsAddNumbers: (input: { numberIds?: string[]; numbers?: string[]; note?: string }) =>
    request('/ownline/admin/herosms/numbers', data(z.object({ added: z.array(z.string()), rejected: z.array(z.object({ numberId: z.string(), reason: z.string() })) })), { method: 'POST', body: input }).then(r => r.data),
  adminHeroSmsDisableAll: (reason?: string) =>
    request('/ownline/admin/herosms/numbers/disable-all', data(z.object({ disabledCount: z.number() })), { method: 'POST', body: reason ? { reason } : {} }).then(r => r.data),
  adminHeroSmsDisableNumber: (id: string) =>
    request(`/ownline/admin/herosms/numbers/${encodeURIComponent(id)}/disable`, data(z.object({ numberId: z.string(), enabled: z.boolean() })), { method: 'POST', body: {} }).then(r => r.data),
  adminHeroSmsEnableNumber: (id: string) =>
    request(`/ownline/admin/herosms/numbers/${encodeURIComponent(id)}/enable`, data(z.object({ numberId: z.string(), enabled: z.boolean() })), { method: 'POST', body: {} }).then(r => r.data),
  adminPcPoll: (id: string) => request(`/admin/pc/connections/${encodeURIComponent(id)}/poll`, data(z.unknown()), { method: 'POST', body: {} }).then(r => r.data),
  adminPcPause: (id: string, reason: string) => request(`/admin/pc/connections/${encodeURIComponent(id)}/pause`, data(z.unknown()), { method: 'POST', body: { reason } }).then(r => r.data),
  adminPcResume: (id: string) => request(`/admin/pc/connections/${encodeURIComponent(id)}/resume`, data(z.unknown()), { method: 'POST', body: {} }).then(r => r.data),
  adminPcResetCheckpoint: (id: string, reason: string) => request(`/admin/pc/connections/${encodeURIComponent(id)}/reset-message-checkpoint`, data(z.unknown()), { method: 'POST', body: { reason } }).then(r => r.data),
  adminPcWebhooks: (signal?: AbortSignal) => request('/ownline/admin/pc-webhooks', R.pcWebhooks, { signal }).then(r => r.data),
  saveAdminPcWebhook: (connectionId: string, secret: string) => request(`/ownline/admin/pc-webhooks/${encodeURIComponent(connectionId)}`, R.pcWebhooks, { method: 'PUT', body: { secret } }).then(r => r.data),
  removeAdminPcWebhook: (connectionId: string) => request(`/ownline/admin/pc-webhooks/${encodeURIComponent(connectionId)}`, R.pcWebhooks, { method: 'DELETE' }).then(r => r.data),
};

/** Buyer-facing message for an API failure. Never shows backend wording for 5xx. */
export function errorText(error: unknown): string {
  if (!(error instanceof OwnlineApiError)) return L('操作没有完成，请稍后重试', 'That didn\'t go through, please try again');
  const messages: Record<string, string> = {
    NETWORK: L('网络连接失败，请稍后重试', 'Network error, please try again'), SERVICE_UNAVAILABLE: L('服务暂不可用，请稍后重试', 'Service unavailable, please try again later'), UNAUTHENTICATED: L('请先登录', 'Please sign in first'), RATE_LIMITED: L('尝试太频繁，请稍后再试', 'Too many attempts, please try again later'),
    NUMBER_TAKEN: L('这个号码刚刚被别人买走了', 'Someone just took this number'), HOLD_LIMIT: L('当前网络下锁号的人太多了，请几分钟后再试', 'Too many numbers are being held from this network; try again in a few minutes'), TIER_SOLD_OUT: L('这一档刚好卖完了，换一档或换个区号试试', 'This tier just sold out — try another tier or area'),NUMBER_NOT_FOUND: L('这个号码已经下架或不存在', 'This number is no longer available'), PLAN_UNAVAILABLE: L('这个号码暂时不能购买该套餐', 'This plan isn\'t available for this number right now'),
    PRICE_CHANGED: L('价格已更新，请确认新价格后再支付', 'The price has changed, please confirm the new price'), HOLD_EXPIRED: L('锁定已超时，号码已释放', 'Your hold expired and the number was released'), HOLD_NOT_FOUND: L('锁定已失效，请重新选择', 'Your hold is no longer valid, please pick again'),
    INSUFFICIENT_POINTS: L('余额不足', 'Not enough balance'), OTP_SOLD_OUT: L('这个平台暂时没有可用号码，请稍后再试', 'No number is free for this platform right now, try again soon'), OTP_PLATFORM_UNAVAILABLE: L('这个平台暂停销售了', 'This platform is paused'), OTP_LINK_NOT_FOUND: L('链接不存在或已过期', 'This link does not exist or has expired'), OTP_ORDER_NOT_FOUND: L('找不到这笔订单', 'Order not found'), LEASE_NOT_RENEWABLE: L('这个号码已过保留期，不能再续费', 'This number is past its grace period and can\'t be renewed'), LEASE_NOT_FOUND: L('找不到这个号码', 'Number not found'),
    FORWARD_TARGET_LIMIT: L('最多添加 5 个转发目标', 'You can add up to 5 forwarding targets'), FORWARD_NOT_VERIFIED: L('请先验证这个转发目标', 'Verify this forwarding target first'), FORWARD_DESTINATION_REJECTED: L('这个地址不受支持，请检查后重试', 'This destination is not supported; check it and try again'), FORWARD_VERIFY_EXPIRED: L('验证已过期，请重新发送', 'Verification expired; send it again'), HOLD_LIMIT_EXCEEDED: L('超过可保留的最长天数', 'This would exceed the maximum retention period'),
    LEASE_NOT_HOLDABLE: L('这个号码已不能继续保号', 'This number can no longer be held'),
    FORWARD_TARGET_SCOPE_INVALID: L('这个号码目前不能用于转发', 'This number cannot be used for forwarding right now'), FORWARD_VERIFY_INVALID: L('验证码不正确，请重试', 'The verification code is incorrect; try again'),
    FORWARD_DISABLED: L('验证码转发当前未开放', 'Code forwarding is currently unavailable'), FORWARD_EMAIL_TOO_SOON: L('刚给这个邮箱发过验证码，请 1 分钟后再试', 'A code was just sent to this address; try again in a minute'), FORWARD_EMAIL_LIMIT: L('这个邮箱收到的验证码太多了，请 1 小时后再试', 'Too many codes for this address; try again in an hour'), FORWARD_CHANNEL_UNAVAILABLE: L('这个转发渠道暂未开放，请换一个渠道', 'This channel is not available yet; choose another'), FORWARD_DELIVERY_FAILED: L('投递没有完成，请检查目标地址后重试', 'Delivery did not complete; check the destination and try again'),
    PACK_UNAVAILABLE: L('叠加包暂时不可购买', 'SMS packs aren\'t available right now'), AGENT_CONNECTION_REQUIRED: L('请先完成号码服务授权', 'Please authorize the number service first'), SHOP_NOT_FOUND: L('页面不存在', 'Page not found'),
    RELIST_TOO_EARLY: L('冷却期还没到，暂时不能重新上架', 'The cooldown hasn\'t ended yet, can\'t relist'), NUMBER_NOT_PENDING: L('这个号码不在待处理状态', 'This number isn\'t pending'),
    SIP_REVOCATION_PENDING: L('该号码存在未完成的 SIP 吊销，请先执行「强制吊销 SIP」后再重新上架', 'Carrier SIP revocation is still pending — force-revoke SIP first'),
    ACTIVE_LEASE_PROTECTED: L('该租约是当前活跃买家的语音租约，受保护不可直接强制吊销；请先暂停 SIP 或强退租约', 'This lease belongs to an active VOICE buyer and is protected from force-revoke; suspend SIP or terminate the lease first'),
    VOICE_DISABLED: L('全站语音通话开关当前已关闭', 'Site-wide voice calling is disabled'),
    COPILOT_DISABLED: L('全站 AI Copilot 开关当前已关闭', 'Site-wide AI Copilot is disabled'),
    LEASE_NOT_ACTIVE: L('该号码当前没有生效中或保留期内的租约', 'Number does not have an active or held lease'),
    USER_DISABLED: L('该账号已禁用，无法执行此操作', 'This user account is disabled'),
    CANNOT_MODIFY_SELF: L('不能禁用或修改当前登录的管理员账号', 'You cannot modify your own administrator account'),
    ADMIN_PROTECTED: L('管理员账号受保护，不能在此禁用或修改', 'Administrator accounts cannot be modified here'),
    OFFICIAL_SHOP_OWNER_PROTECTED: L('官方店供号主账号受保护，不能在此禁用', 'The active official shop owner account cannot be disabled here'),
    TEAM_SUSPENDED: L('所属团队工作台已被平台暂停', 'Team workspace is currently suspended'),
    MEMBER_DISABLED: L('团队成员权限未启用或已被禁用', 'Team member access is not active'),
    TEAM_ASSIGN_NOT_SWAPPABLE: L('团队派发号码不支持零售换号，请在团队工作台回收后重新派发', 'Team-assigned numbers cannot be swapped here; use Team Workspace'),
    TEAM_ASSIGN_REFUND_FORBIDDEN: L('团队派发号码没有零售订单，不能执行退费', 'Team-assigned numbers have no retail order to refund'),
    TEAM_ASSIGN_NOT_TERMINATABLE: L('团队派发号码请通过团队工作台或团队管控处理', 'Manage team-assigned numbers via Team Workspace or Team Governance'),
    NUMBER_HAS_ACTIVE_ENTITLEMENT: L('该号码存在未到期的团队能力档位权益，暂不能跨账号迁移', 'Number has an active B2B capability entitlement and cannot be re-homed'),
    SHOP_SLUG_TAKEN: L('这个店铺地址已被使用', 'This shop address is taken'),
    SHOP_ALREADY_OPEN: L('这个代理已经有店铺了', 'This agent already has a shop'), SHOP_NOT_OPEN: L('还没有开店，请先在“店铺与设置”里开店', 'Open your shop first in Shop & settings'), OFFICIAL_SHOP_EXISTS: L('已有一家官方店铺在营业，请先停用它再任命新的官方店铺', 'An official shop is already open; suspend it before appointing a new one'), OFFICIAL_SHOP_NOT_CONFIGURED: L('暂未开售', 'Not on sale yet'), SELF_SERVICE_ACCOUNT_REQUIRED: L('请使用本站账号购买', 'Please use a buyer account for this site'),
    QUOTA_UNAVAILABLE: L('暂时查不到额度，请稍后再试', 'Quota is unavailable right now, try again later'),
    CAMPAIGN_CLOSED: L('活动已结束或暂未开放', "This offer has ended or is not open now"),
    TRIAL_NOT_ELIGIBLE: L('体验号只给还没开过号码的新账号', "The trial number is for new accounts that have not had a number yet"),
    TRIAL_SOLD_OUT: L('体验号已经领完了', "All trial numbers have been claimed"),
    TRIAL_TODAY_SOLD_OUT: L('今天的体验号已领完，明天再来', "Today's trial numbers are gone; come back tomorrow"),
    TRIAL_DEVICE_USED: L('这台手机已经领过体验号了', "This phone has already claimed a trial number"),
    TRIAL_NETWORK_LIMIT: L('这个网络今天领取次数太多了，明天再试', "Too many claims from this network today; try tomorrow"),
    TRIAL_NETWORK_BLOCKED: L('请关闭 VPN、代理或数据中心网络后再领取体验号', 'Turn off VPN, proxy or data-center networks before claiming a trial number'),
    TRIAL_EMAIL_NOT_ELIGIBLE: L('当前邮箱不支持领取体验号（不支持临时邮箱或别名邮箱）', 'This email address is not eligible for a trial number (temporary or alias addresses are not accepted)'),
    EMAIL_DISPOSABLE_BLOCKED: L('不支持临时邮箱，请使用常用邮箱', 'Temporary email addresses are not supported; please use a regular email'),
    GIFT_CODE_INVALID: L('兑换码不存在，请检查后重试', "This code does not exist; check it and try again"),
    GIFT_CODE_EXPIRED: L('兑换码已过期', "This code has expired"),
    GIFT_CODE_USED: L('兑换码已被用完', "This code has been used up"),
    GIFT_CODE_ALREADY_REDEEMED: L('这一批兑换码你已经用过了', "You have already used a code from this batch"),
    GIFT_CODE_DEVICE_USED: L('这台手机已经用过这一批兑换码了', "This phone has already used a code from this batch"),
    GIFT_CODE_LOCKED: L('输错太多次，请 1 小时后再试', "Too many wrong codes; try again in an hour"),
    GIFT_CODE_TAKEN: L('这个兑换码已被使用，换一个', "This code is already taken; choose another"),
    RECHARGE_ALREADY_PAID: L('这笔已经付过款，不能取消；到账后余额会自动增加', 'This top-up has already been paid and cannot be cancelled; your balance updates once it is credited.'),
    RECHARGE_PENDING_LIMIT: L('你有太多未完成的在线充值单，请先继续付款或取消旧订单后再新建', 'You have too many unfinished Stripe top-ups. Finish or cancel an existing order first.'),
    CARD_MINIMUM: L('银行卡充值未达到最低起充金额，请调高充值金额', 'Card payments start at the minimum top-up amount; choose a larger amount.'),
    WECHAT_PAY_MINIMUM: L('微信支付未达到最低起充金额，请调高充值金额', 'WeChat Pay starts at the minimum top-up amount; choose a larger amount.'),
    PAYMENT_METHOD_UNAVAILABLE: L('当前支付方式暂不可用，请切换其他方式', 'This payment method is currently unavailable; please choose another.'),
    VALIDATION_ERROR: L('填写的内容不完整或格式不对', 'Some fields are missing or invalid'), IDEMPOTENCY_CONFLICT: L('请求重复，请刷新后再试', 'Duplicate request, please refresh and try again'), REASON_REQUIRED: L('请填写原因', 'Please enter a reason'),
    PLAN_DURATION_DISABLED: L('平台暂未开放这个天数，请刷新套餐', 'This duration is not enabled by the platform; refresh the plans'), SHOP_SUSPENDED: L('店铺已停用，请联系平台管理员', 'This shop is suspended; contact the administrator'),
    DOMAIN_UNAVAILABLE: L('这个域名已被使用或不允许绑定，请换一个域名', 'This domain is unavailable; choose another domain'), DOMAIN_LIMIT: L('最多可以同时使用五个域名，请先停用不再使用的域名', 'You can use up to five domains; disable an unused domain first'),
    DOMAIN_NOT_FOUND: L('域名不存在，请刷新列表', 'Domain not found; refresh the list'), DOMAIN_STATE: L('域名状态已变化，请刷新后操作', 'The domain status changed; refresh before continuing'), DOMAIN_NOT_VERIFIED: L('尚未查到匹配的 TXT 记录，请核对名称和值并等待 DNS 生效后重试', 'The matching TXT record was not found; check its name and value, allow DNS to update, then retry'),
    UNSUPPORTED_IMAGE: L('请选择 PNG、JPEG、WebP 或 ICO 图片', 'Choose a PNG, JPEG, WebP or ICO image'), IMAGE_TOO_LARGE: L('图片不能超过 512 KB', 'The image must be no larger than 512 KB'), BUYER_NOT_FOUND: L('找不到本店买家，请刷新列表', 'Buyer not found in this shop; refresh the list'),
    AGENT_REQUIRED: L('请先使用代理账号登录', 'Sign in with your agent account first'), SHOP_PROFILE_REQUIRED: L('请先保存店铺资料，再上传品牌图片', 'Save your shop profile before uploading brand images'),
    TURNSTILE_REQUIRED: L('请先完成人机验证', 'Please complete the human verification first'), TURNSTILE_FAILED: L('人机验证未通过或已过期，请重试', 'Human verification failed or expired; please try again'), TURNSTILE_UNAVAILABLE: L('人机验证服务暂时不可用，请稍后重试', 'Verification service is temporarily unavailable; please retry'),
    NUMBER_UPSTREAM_UNAVAILABLE: L('该号码在上游服务中离线、已过期或已丢失，无法继续此操作', 'This number is offline, expired or missing upstream and cannot complete this action'),
    ACCOUNT_RESTRICTED: L('该账号已被禁用', 'This account is disabled'),
    AGENT_SHOP_REQUIRED: L('此操作仅限白标代理店铺使用', 'This action is only available for agent shops'),
    MIGRATION_REQUIRED: L('数据库尚未执行迁移 090，请先执行迁移后再操作', 'Database migration 090 is required before performing this action'),
    HEROSMS_ACTIVATION_NOT_ACTIVE: L('该激活已经结束', 'This activation is already finished'),
    HEROSMS_ACTIVATION_NOT_FOUND: L('找不到该 HeroSMS 激活', 'HeroSMS activation not found'),
    HEROSMS_NUMBER_INELIGIBLE: L('该号码当前不符合加入 HeroSMS 号码池的条件', 'This number is not eligible to join the HeroSMS pool'),
    HEROSMS_NUMBER_NOT_ENABLED: L('该号码当前未在 HeroSMS 号码池启用', 'This number is not enabled in the HeroSMS pool'),
    ACTIVE_LEASE_EXISTS: L('该号码仍有活跃或保留期租约，无法跨账号迁移', 'Cannot re-home a number that still has an active or held lease'),
    SHOP_NOT_SUSPENDED: L('该店铺当前未处于停用状态', 'This shop is not suspended'),
    SWAP_TARGET_UNAVAILABLE: L('目标替换号码当前不可用，请另选一个健康在售号码', 'The replacement number is not available; choose another healthy available number'),
  };
  return messages[error.code] ?? (error.status >= 500 ? L('服务暂不可用，请稍后重试', 'Service unavailable, please try again later') : L(`操作没有完成（${error.code}）`, `Something went wrong (${error.code})`));
}
