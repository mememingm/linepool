import { z } from 'zod';
import { userSchema, type User } from '@linepool/contracts';
import { pcSessionSchema, pcMessageSchema, pcWaitSchema, pcAuthStartSchema, pcConnectionSchema, paginationSchema } from '@linepool/contracts';
import {
  ownlineResponses as R, ownlineNumberTakenDetailsSchema,
  ownlineAnalyticsReportSchema, type OwnlineAnalyticsQuery,
  ownlineAppAnalyticsReportSchema, ownlineAppAnalyticsPeopleSchema, ownlineAnalyticsTimelineSchema,
  ownlineAdminInsightsUsersSchema, ownlineAdminUserDetailSchema,
  ownlineBuyerKeyStateSchema, ownlineBuyerKeyCreatedSchema, ownlineBuyerKeyRevokedSchema,
  ownlineAdminOfficialPricingSchema, ownlineAdminOverviewSeriesSchema,
  ownlineAdminTerminateRefundResultSchema, ownlineAdminSwapNumberResultSchema,
  ownlineAdminRehomeNumberResultSchema, ownlineAdminUserStatusResultSchema, ownlineAdminAuditPageSchema,
  type AnalyticsTz, type OwnlineAgentNumbersQuery, type OwnlineAppAnalyticsPeopleQuery, type OwnlineAdminInsightsUsersQuery,
  type OwnlineAdminOverviewSegment,
  type OwnlineHoldInput, type OwnlineHoldExtendInput, type OwnlineRentInput, type OwnlineRenewInput, type OwnlinePackInput,
  type OwnlineShopProfileInput, type OwnlineOpenShopInput, type OwnlineAgentPlanInput, type OwnlineAgentOpenShopInput,
  type OwnlineAgentPointsInput, type OwnlineListingInput, type OwnlineTermPricingInput,
  type OwnlineForwardTargetInput, type OwnlineForwardTargetUpdateInput, type OwnlineForwardVerifyInput,
  type OwnlineRechargeCreateInput, type OwnlineRechargeQuery, type OwnlineAdminRechargeQuery, type OwnlinePointsQuery,
  type OwnlinePurchaseQuoteInput, type OwnlinePurchaseOrderInput,
  type OwnlineAdminNumberHoldInput, type OwnlineAdminTerminateRefundInput, type OwnlineAdminSwapNumberInput,
  type OwnlineAdminRehomeNumberInput, type OwnlineAdminUserStatusInput, type OwnlineAdminAuditQuery,
} from '@linepool/contracts/ownline';
import { ownlineQuotaSchema } from '@linepool/contracts/ownline';
import {
  duplexAdminSettingsSchema, duplexAdminSendStatsSchema, duplexAdminOutboundPageSchema, duplexAdminTierShopSchema,
  duplexAgentOutboundPageSchema, duplexAgentSendStatsSchema,
  duplexAdminSmsActionResultSchema, duplexAdminVoiceNumberStatusSchema, duplexAdminVoiceLeaseStateSchema,
  duplexTeamOverviewSchema, duplexTeamMemberSchema, duplexTeamMemberBatchCreateResultSchema, duplexTeamEntitlementQuoteSchema,
  duplexTeamEntitlementOrderSchema, duplexTeamAssignResultSchema, duplexAdminTeamSchema,
  duplexAutopilotOverviewSchema, duplexAutopilotPlaybookSchema, duplexAutopilotLineConfigSchema,
  duplexAutopilotCampaignSchema, duplexAutopilotLeadsImportResultSchema, duplexAutopilotThreadSchema,
  duplexAutopilotDncItemSchema, duplexAutopilotAuditLogSchema,
  duplexThreadsSchema, duplexThreadSchema, duplexOutboundSchema,
  type DuplexSendInput,
  type DuplexAdminSettingsInput, type DuplexAdminSendGroup, type DuplexAdminTiersInput,
  type DuplexAdminSmsActionInput, type DuplexAdminVoiceActionInput,
  type DuplexTeamMemberCreateInput, type DuplexTeamMemberBatchCreateInput, type DuplexTeamMemberUpdateInput,
  type DuplexTeamEntitlementQuoteInput, type DuplexTeamEntitlementPurchaseInput,
  type DuplexTeamAssignInput, type DuplexTeamRevokeInput, type DuplexTeamReassignInput,
  type DuplexAdminTeamUpdateInput,
  type DuplexAutopilotSettingsUpdateInput, type DuplexAutopilotPlaybookInput,
  type DuplexAutopilotLineBatchConfigureInput, type DuplexAutopilotCampaignCreateInput,
  type DuplexAutopilotLeadsImportInput,
} from '@linepool/contracts/ownline';
import { visitorHeaders } from './analytics';
import { hostingApi } from './hosting/api';
import { officialTeamApi } from './team/api';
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
type Options = { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT'; body?: unknown; idempotent?: boolean | string; signal?: AbortSignal; smsRead?: SmsRead };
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
  const headers: Record<string, string> = { Accept: 'application/json', ...visitorHeaders() };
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
const q = (params: Record<string, string | number | undefined | null>) => {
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

const feedbackItemSchema = z.object({ id: z.string(), body: z.string(), contact: z.string().nullable(), source: z.string(), appVersion: z.string().nullable(),
  device: z.string().nullable(), lang: z.string().nullable(), status: z.enum(['NEW', 'READ', 'DONE']), createdAt: z.string(), email: z.string(), displayName: z.string().nullable() });
export type FeedbackItem = z.infer<typeof feedbackItemSchema>;
export type FeedbackStatus = FeedbackItem['status'];
const feedbackListSchema = z.object({ counts: z.object({ new: z.number(), total: z.number() }), items: z.array(feedbackItemSchema), nextCursor: z.string().nullable() });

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

export const api = {
  // shared auth / account (same routes as every site)
  me: (signal?: AbortSignal) => request('/auth/me', data(userSchema), { signal }).then(r => r.data as User),
  login: (email: string, password: string, turnstileToken?: string) => request('/auth/login', data(userSchema), {
    method: 'POST',
    body: { email, password, ...(turnstileToken ? { turnstileToken } : {}) },
  }).then(r => r.data),
  registerEmailRequirement: (signal?: AbortSignal) => request('/auth/register/email-code', data(z.object({ required: z.boolean() })), { signal }).then(r => r.data),
  sendRegisterEmailCode: (email: string, turnstileToken?: string) => request('/auth/register/email-code', data(z.object({ sent: z.boolean() })), {
    method: 'POST',
    body: { email, ...(turnstileToken ? { turnstileToken } : {}) },
  }).then(r => r.data),
  register: (input: { email: string; password: string; displayName: string; emailCode?: string; turnstileToken?: string }) =>
    request('/auth/register', data(userSchema), {
      method: 'POST',
      body: {
        email: input.email,
        password: input.password,
        displayName: input.displayName,
        ...(input.emailCode ? { emailCode: input.emailCode } : {}),
        ...(input.turnstileToken ? { turnstileToken: input.turnstileToken } : {}),
      },
    }).then(r => r.data),
  ...hostingApi(request),
  ...officialTeamApi(request),
  logout: () => request('/auth/logout', data(z.object({ loggedOut: z.boolean() })), { method: 'POST' }),
  adminSession: (signal?: AbortSignal) => request('/admin/session', data(z.unknown()), { signal }),
  updateProfile: (displayName: string) => request('/account/profile', data(z.unknown()), { method: 'PATCH', body: { displayName } }),

  // public catalog
  site: (signal?: AbortSignal) => request('/ownline/site', R.site, { signal }).then(r => r.data),
  summary: (signal?: AbortSignal) => request('/ownline/catalog/summary', R.catalogSummary, { signal }).then(r => r.data),
  areas: (signal?: AbortSignal) => request(`/ownline/catalog/areas${q({ country: 'us' })}`, R.areas, { signal }).then(r => r.data),
  tierStock: (area: string | null, signal?: AbortSignal) => request(`/ownline/catalog/tiers${q({ area: area ?? undefined })}`, R.tierStock, { signal }).then(r => r.data),
  pick: (input: { minDays: number; maxDays: number; area?: string }) => request('/ownline/catalog/pick', R.pick, { method: 'POST', body: input }).then(r => r.data),
  numbers: (input: { area: string | null; digits: string; cursor?: string | null }, signal?: AbortSignal) =>
    request(`/ownline/catalog/numbers${q({ country: 'us', area: input.area ?? undefined, digits: input.digits || undefined, cursor: input.cursor, limit: 30 })}`, R.numbers, { signal }).then(r => r.data),
  numberOffer: (id: string, signal?: AbortSignal) => request(`/ownline/catalog/numbers/${encodeURIComponent(id)}`, R.numberOffer, { signal }).then(r => r.data),

  // holds and orders
  hold: (input: OwnlineHoldInput) => request('/ownline/holds', R.hold, { method: 'POST', body: input }).then(r => r.data),
  currentHold: (signal?: AbortSignal) => request('/ownline/holds/current', R.currentHold, { signal }).then(r => r.data),
  releaseHold: (id: string) => request(`/ownline/holds/${encodeURIComponent(id)}`, R.holdRelease, { method: 'DELETE' }).then(r => r.data),
  /** Money-moving calls take a caller-held key so a retry after a lost response replays instead of charging again. */
  campaigns: (signal?: AbortSignal) => request('/ownline/campaigns', data(campaignStatusSchema), { signal }).then(r => r.data),
  claimTrial: () => request('/ownline/campaigns/trial', R.order, { method: 'POST', body: {} }).then(r => r.data),
  redeemGift: (code: string) => request('/ownline/campaigns/redeem', data(z.object({ points: z.number() })), { method: 'POST', body: { code } }).then(r => r.data),
  adminFeedback: (status: FeedbackStatus | 'ALL', cursor: string | null, signal?: AbortSignal) => {
    const params = new URLSearchParams({ status });
    if (cursor) params.set('cursor', cursor);
    return request(`/ownline/admin/feedback?${params}`, data(feedbackListSchema), { signal }).then(r => r.data);
  },
  setFeedbackStatus: (id: string, status: FeedbackStatus, expectedStatus: FeedbackStatus) =>
    request(`/ownline/admin/feedback/${id}`, data(feedbackItemSchema.pick({ id: true, status: true })), { method: 'PATCH', body: { status, expectedStatus } }).then(r => r.data),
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
  inboxDaily: (tz: string, signal?: AbortSignal) => request(`/ownline/inbox/daily${q({ tz })}`, R.inboxDaily, { signal }).then(r => r.data),
  messages: (id: string, cursor?: string | null, signal?: AbortSignal) =>
    request(`/ownline/leases/${encodeURIComponent(id)}/messages${q({ cursor })}`, R.messages, { signal, smsRead: 'number' }).then(r => r.data),
  duplexThreads: (leaseId: string, signal?: AbortSignal) =>
    request(`/duplex/leases/${encodeURIComponent(leaseId)}/threads`, data(duplexThreadsSchema), { signal }).then(r => r.data),
  duplexThread: (leaseId: string, peer: string, signal?: AbortSignal) =>
    request(`/duplex/leases/${encodeURIComponent(leaseId)}/threads/${encodeURIComponent(peer)}`, data(duplexThreadSchema), { signal }).then(r => r.data),
  duplexSendMessage: (leaseId: string, input: DuplexSendInput, key: string) =>
    request(`/duplex/leases/${encodeURIComponent(leaseId)}/messages`, data(duplexOutboundSchema), { method: 'POST', body: input, idempotent: key }).then(r => r.data),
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
    request(`/pc/session${q({ includeNumbers: options?.includeNumbers === false ? 'false' : undefined })}`, data(pcSessionSchema), { signal }).then(r => r.data),
  /** Imported messages per day in the browser's time zone, for the console trend chart. */
  pcMessagesDaily: (days: number, signal?: AbortSignal) => request(`/pc/messages/daily${q({ days, tz: Intl.DateTimeFormat().resolvedOptions().timeZone })}`, z.object({ data: z.array(z.object({ day: z.string(), count: z.number() })) }), { signal }).then(r => r.data),
  pcMessages: (numberId?: string, signal?: AbortSignal) => request(`/pc/messages${q({ numberId, pageSize: 50 })}`, z.object({ data: z.array(pcMessageSchema) }).passthrough(), { signal }).then(r => r.data),
  pcMessagesPage: (params: { numberId?: string; soldOnly?: boolean; search?: string; codesOnly?: boolean; page?: number; pageSize?: number }, signal?: AbortSignal) =>
    request(`/pc/messages${q({
      numberId: params.numberId || undefined,
      soldOnly: params.soldOnly ? 'true' : undefined,
      search: params.search?.trim() || undefined,
      codesOnly: params.codesOnly ? 'true' : undefined,
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 25,
    })}`, z.object({ data: z.array(pcMessageSchema), pagination: paginationSchema }), { signal }),
  pcWait: (numberId: string | null, waiting: boolean) => request('/pc/wait', data(pcWaitSchema), { method: 'POST', body: { numberId, waiting } }).then(r => r.data),
  pcAuthStart: (purpose: 'AGENT_LOGIN' | 'ADMIN_LOGIN' | 'REAUTHORIZE', returnTo?: '/admin' | '/agent') =>
    request('/pc/auth/start', data(pcAuthStartSchema), { method: 'POST', body: returnTo ? { purpose, returnTo } : { purpose } }).then(r => r.data),
  agentNumbers: (signal?: AbortSignal) => request('/ownline/agent/numbers', R.agentNumbers, { signal }).then(r => r.data.items),
  agentNumbersPage: (params: OwnlineAgentNumbersQuery, signal?: AbortSignal) =>
    request(`/ownline/agent/numbers${q(params as Record<string, string | number | undefined | null>)}`, R.agentNumbers, { signal }).then(r => r.data),
  agentNumbersSummary: (signal?: AbortSignal) => request('/ownline/agent/numbers/summary', R.agentNumbersSummary, { signal }).then(r => r.data),
  duplexAgentStats: (signal?: AbortSignal) => request('/duplex/agent/stats', data(duplexAgentSendStatsSchema), { signal }).then(r => r.data),
  duplexAgentOutbound: (params: { numberId?: string; memberUserId?: string; group?: DuplexAdminSendGroup; search?: string; cursor?: string | null }, signal?: AbortSignal) =>
    request(`/duplex/agent/outbound${q(params)}`, data(duplexAgentOutboundPageSchema), { signal }).then(r => r.data),
  // Duplex B2B team workspace (PinClode agent boss)
  duplexTeamOverview: (signal?: AbortSignal) => request('/duplex/agent/team/overview', data(duplexTeamOverviewSchema), { signal }).then(r => r.data),
  duplexTeamMembers: (signal?: AbortSignal) => request('/duplex/agent/team/members', data(z.object({ items: z.array(duplexTeamMemberSchema) })), { signal }).then(r => r.data.items),
  duplexCreateTeamMember: (input: DuplexTeamMemberCreateInput) => request('/duplex/agent/team/members', data(duplexTeamMemberSchema), { method: 'POST', body: input }).then(r => r.data),
  duplexBatchCreateTeamMembers: (input: DuplexTeamMemberBatchCreateInput) =>
    request('/duplex/agent/team/members/batch', data(duplexTeamMemberBatchCreateResultSchema), { method: 'POST', body: input }).then(r => r.data),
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
  // Duplex B2B 7x24 Cloud AI Autopilot
  duplexAutopilotOverview: (signal?: AbortSignal) =>
    request('/duplex/agent/autopilot/overview', data(duplexAutopilotOverviewSchema), { signal }).then(r => r.data),
  duplexAutopilotUpdateSettings: (input: DuplexAutopilotSettingsUpdateInput) =>
    request('/duplex/agent/autopilot/settings', data(duplexAutopilotOverviewSchema), { method: 'PATCH', body: input }).then(r => r.data),
  duplexAutopilotTestTelegram: () =>
    request('/duplex/agent/autopilot/settings/test-telegram', data(z.object({ ok: z.literal(true) })), { method: 'POST', body: {} }).then(r => r.data),
  duplexAutopilotPlaybooks: (signal?: AbortSignal) =>
    request('/duplex/agent/autopilot/playbooks', data(z.object({ items: z.array(duplexAutopilotPlaybookSchema) })), { signal }).then(r => r.data.items),
  duplexAutopilotCreatePlaybook: (input: DuplexAutopilotPlaybookInput) =>
    request('/duplex/agent/autopilot/playbooks', data(duplexAutopilotPlaybookSchema), { method: 'POST', body: input }).then(r => r.data),
  duplexAutopilotUpdatePlaybook: (id: string, input: DuplexAutopilotPlaybookInput) =>
    request(`/duplex/agent/autopilot/playbooks/${encodeURIComponent(id)}`, data(duplexAutopilotPlaybookSchema), { method: 'PATCH', body: input }).then(r => r.data),
  duplexAutopilotDeletePlaybook: (id: string) =>
    request(`/duplex/agent/autopilot/playbooks/${encodeURIComponent(id)}`, data(z.object({ ok: z.literal(true) })), { method: 'DELETE' }).then(r => r.data),
  duplexAutopilotLines: (signal?: AbortSignal) =>
    request('/duplex/agent/autopilot/lines', data(z.object({ items: z.array(duplexAutopilotLineConfigSchema) })), { signal }).then(r => r.data.items),
  duplexAutopilotConfigureLines: (input: DuplexAutopilotLineBatchConfigureInput) =>
    request('/duplex/agent/autopilot/lines/configure', data(z.object({ updated: z.number().int().nonnegative() })), { method: 'POST', body: input }).then(r => r.data),
  duplexAutopilotResetCircuit: (leaseId: string) =>
    request(`/duplex/agent/autopilot/lines/${encodeURIComponent(leaseId)}/reset-circuit`, data(z.object({ ok: z.literal(true) })), { method: 'POST', body: {} }).then(r => r.data),
  duplexAutopilotCampaigns: (signal?: AbortSignal) =>
    request('/duplex/agent/autopilot/campaigns', data(z.object({ items: z.array(duplexAutopilotCampaignSchema) })), { signal }).then(r => r.data.items),
  duplexAutopilotCreateCampaign: (input: DuplexAutopilotCampaignCreateInput) =>
    request('/duplex/agent/autopilot/campaigns', data(duplexAutopilotCampaignSchema), { method: 'POST', body: input }).then(r => r.data),
  duplexAutopilotImportLeads: (campaignId: string, input: DuplexAutopilotLeadsImportInput) =>
    request(`/duplex/agent/autopilot/campaigns/${encodeURIComponent(campaignId)}/leads`, data(duplexAutopilotLeadsImportResultSchema), { method: 'POST', body: input }).then(r => r.data),
  duplexAutopilotCampaignAction: (campaignId: string, action: 'start' | 'pause' | 'stop') =>
    request(`/duplex/agent/autopilot/campaigns/${encodeURIComponent(campaignId)}/${action}`, data(z.object({ ok: z.literal(true) })), { method: 'POST', body: {} }).then(r => r.data),
  duplexAutopilotThreads: (params?: { stage?: string; handoffOnly?: boolean }, signal?: AbortSignal) => {
    const qs = new URLSearchParams();
    if (params?.stage && params.stage !== 'ALL') qs.set('stage', params.stage);
    if (params?.handoffOnly) qs.set('handoffOnly', 'true');
    const q = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/duplex/agent/autopilot/threads${q}`, data(z.object({ items: z.array(duplexAutopilotThreadSchema) })), { signal }).then(r => r.data.items);
  },
  duplexAutopilotThreadAction: (leaseId: string, peer: string, action: 'takeover' | 'resume') =>
    request(`/duplex/agent/autopilot/threads/${encodeURIComponent(leaseId)}/${encodeURIComponent(peer)}/${action}`, data(z.object({ ok: z.literal(true) })), { method: 'POST', body: {} }).then(r => r.data),
  duplexAutopilotDnc: (signal?: AbortSignal) =>
    request('/duplex/agent/autopilot/dnc', data(z.object({ items: z.array(duplexAutopilotDncItemSchema) })), { signal }).then(r => r.data.items),
  duplexAutopilotAddDnc: (peers: string[], reason?: string) =>
    request('/duplex/agent/autopilot/dnc', data(z.object({ added: z.number().int().nonnegative() })), { method: 'POST', body: { peers, ...(reason ? { reason } : {}) } }).then(r => r.data),
  duplexAutopilotRemoveDnc: (peer: string) =>
    request(`/duplex/agent/autopilot/dnc/${encodeURIComponent(peer)}`, data(z.object({ ok: z.literal(true) })), { method: 'DELETE' }).then(r => r.data),
  duplexAutopilotAuditLogs: (signal?: AbortSignal) =>
    request('/duplex/agent/autopilot/audit-logs', data(z.object({ items: z.array(duplexAutopilotAuditLogSchema) })), { signal }).then(r => r.data.items),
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
  agentBuyers: (search: string, signal?: AbortSignal) => request(`/ownline/agent/buyers${q({ search })}`, R.agentBuyers, { signal }).then(r => r.data),
  adjustAgentBuyerPoints: (id: string, input: OwnlineAgentPointsInput, key: string) => request(`/ownline/agent/buyers/${encodeURIComponent(id)}/points`, R.agentPoints, { method: 'POST', body: input, idempotent: key }).then(r => r.data),
  agentDomains: (signal?: AbortSignal) => request('/ownline/agent/domains', R.agentDomains, { signal }).then(r => r.data),
  addAgentDomain: (hostname: string) => request('/ownline/agent/domains', R.agentDomains, { method: 'POST', body: { hostname } }).then(r => r.data),
  verifyAgentDomain: (id: string) => request(`/ownline/agent/domains/${encodeURIComponent(id)}/verify`, R.agentDomains, { method: 'POST' }).then(r => r.data),
  activateAgentDomain: (id: string) => request(`/ownline/agent/domains/${encodeURIComponent(id)}/activate`, R.agentDomains, { method: 'POST' }).then(r => r.data),
  disableAgentDomain: (id: string) => request(`/ownline/agent/domains/${encodeURIComponent(id)}/disable`, R.agentDomains, { method: 'POST' }).then(r => r.data),

  // shop showcase (public)
  shop: (slug: string, signal?: AbortSignal) => request(`/ownline/shops/${encodeURIComponent(slug)}`, R.shopShowcase, { signal }).then(r => r.data),

  // admin
  adminAnalytics: (query: OwnlineAnalyticsQuery, signal?: AbortSignal) =>
    request(`/ownline/admin/analytics${q(query)}`, data(ownlineAnalyticsReportSchema), { signal }).then(r => r.data),
  adminAppAnalytics: (query: OwnlineAnalyticsQuery, signal?: AbortSignal) =>
    request(`/ownline/admin/app-analytics${q(query)}`, data(ownlineAppAnalyticsReportSchema), { signal }).then(r => r.data),
  adminAppAnalyticsPeople: (query: OwnlineAppAnalyticsPeopleQuery, signal?: AbortSignal) =>
    request(`/ownline/admin/app-analytics/people${q(query)}`, data(ownlineAppAnalyticsPeopleSchema), { signal }).then(r => r.data),
  adminAppAnalyticsTimeline: (query: { installId: string; from: string; to: string; tz?: AnalyticsTz }, signal?: AbortSignal) =>
    request(`/ownline/admin/app-analytics/people/timeline${q(query)}`, data(ownlineAnalyticsTimelineSchema), { signal }).then(r => r.data),
  adminInsightsUsers: (query: OwnlineAdminInsightsUsersQuery, signal?: AbortSignal) =>
    request(`/ownline/admin/insights/users${q(query as Record<string, string | number | undefined | null>)}`, data(ownlineAdminInsightsUsersSchema), { signal }).then(r => r.data),
  adminUserDetail: (id: string, tz: AnalyticsTz = 'Asia/Shanghai', signal?: AbortSignal) =>
    request(`/ownline/admin/insights/users/${encodeURIComponent(id)}${q({ tz })}`, data(ownlineAdminUserDetailSchema), { signal }).then(r => r.data),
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
  duplexOutbound: (params: { group?: DuplexAdminSendGroup; leaseSource?: 'ALL' | 'PURCHASE' | 'TEAM_ASSIGN'; search?: string; cursor?: string | null }, signal?: AbortSignal) => request(`/duplex/admin/outbound${q(params)}`, data(duplexAdminOutboundPageSchema), { signal }).then(r => r.data),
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
  adminOverview: (signal?: AbortSignal, days?: number, segment?: OwnlineAdminOverviewSegment) =>
    request(`/ownline/admin/overview${q({ days, segment })}`, R.adminOverview, { signal }).then(r => r.data),
  adminOverviewSeries: (days: number, signal?: AbortSignal, segment?: OwnlineAdminOverviewSegment) =>
    request(`/ownline/admin/overview/series${q({ days, segment })}`, data(ownlineAdminOverviewSeriesSchema), { signal }).then(r => r.data),
  adminNumbers: (params: { status?: string; upstreamHealth?: 'ALL' | 'HEALTHY' | 'ISSUE'; shopId?: string; leaseSource?: 'ALL' | 'PURCHASE' | 'TEAM_ASSIGN'; search?: string; cursor?: string | null }, signal?: AbortSignal) =>
    request(`/ownline/admin/numbers${q(params)}`, R.adminNumbers, { signal }).then(r => r.data),
  relist: (id: string, reason: string) => request(`/ownline/admin/numbers/${encodeURIComponent(id)}/relist`, R.adminNumber, { method: 'POST', body: { reason } }).then(r => r.data),
  setAdminNumberHold: (id: string, input: OwnlineAdminNumberHoldInput) =>
    request(`/ownline/admin/numbers/${encodeURIComponent(id)}/hold`, R.adminNumber, { method: 'POST', body: input }).then(r => r.data),
  terminateRefundNumber: (id: string, input: OwnlineAdminTerminateRefundInput) =>
    request(`/ownline/admin/numbers/${encodeURIComponent(id)}/terminate-refund`, data(ownlineAdminTerminateRefundResultSchema), { method: 'POST', body: input }).then(r => r.data),
  swapAdminNumber: (id: string, input: OwnlineAdminSwapNumberInput) =>
    request(`/ownline/admin/numbers/${encodeURIComponent(id)}/swap`, data(ownlineAdminSwapNumberResultSchema), { method: 'POST', body: input }).then(r => r.data),
  rehomeAdminNumber: (id: string, input: OwnlineAdminRehomeNumberInput) =>
    request(`/ownline/admin/numbers/${encodeURIComponent(id)}/rehome`, data(ownlineAdminRehomeNumberResultSchema), { method: 'POST', body: input }).then(r => r.data),
  adminOrders: (params: { search?: string; kind?: string; cursor?: string | null }, signal?: AbortSignal) => request(`/ownline/admin/orders${q(params)}`, R.adminOrders, { signal }).then(r => r.data),
  adminRecharges: (query: OwnlineAdminRechargeQuery, signal?: AbortSignal) => request(`/ownline/admin/recharges${q({ ...query })}`, R.adminRecharges, { signal }),
  resolveAdminRecharge: (id: string, note: string) =>
    request(`/ownline/admin/recharges/${encodeURIComponent(id)}/resolve`, data(z.object({
      orderId: z.string(), resolvedCount: z.number().int().nonnegative(), manualReview: z.boolean(),
    })), { method: 'POST', body: { note } }).then(r => r.data),
  adminUsers: (params: { search?: string; cursor?: string | null }, signal?: AbortSignal) => request(`/ownline/admin/users${q(params)}`, R.adminUsers, { signal }).then(r => r.data),
  setAdminUserStatus: (id: string, input: OwnlineAdminUserStatusInput) =>
    request(`/ownline/admin/users/${encodeURIComponent(id)}/status`, data(ownlineAdminUserStatusResultSchema), { method: 'POST', body: input }).then(r => r.data),
  adminAudit: (params: OwnlineAdminAuditQuery, signal?: AbortSignal) =>
    request(`/ownline/admin/audit${q(params as Record<string, string | number | undefined | null>)}`, data(ownlineAdminAuditPageSchema), { signal }).then(r => r.data),
  grantPoints: (id: string, points: number, reason: string, key: string) =>
    request(`/ownline/admin/users/${encodeURIComponent(id)}/points-grant`, R.pointsGrant, { method: 'POST', body: { points, reason }, idempotent: key }).then(r => r.data),
  adminShops: (signal?: AbortSignal) => request('/ownline/admin/shops', R.adminShops, { signal }).then(r => r.data),
  openShop: (input: OwnlineOpenShopInput) => request('/ownline/admin/shops', R.adminShop, { method: 'POST', body: input }).then(r => r.data),
  suspendShop: (id: string, reason: string) => request(`/ownline/admin/shops/${encodeURIComponent(id)}/suspend`, R.adminShop, { method: 'POST', body: { reason } }).then(r => r.data),
  makeShopOfficial: (id: string, reason: string) => request(`/ownline/admin/shops/${encodeURIComponent(id)}/official`, R.adminShop, { method: 'POST', body: { reason } }).then(r => r.data),
  adminDeliveries: (params: { outcome?: string; search?: string; cursor?: string | null }, signal?: AbortSignal) => request(`/ownline/admin/deliveries${q(params)}`, R.adminDeliveries, { signal }).then(r => r.data),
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
  pollAdminConnection: (id: string) => request(`/admin/pc/connections/${encodeURIComponent(id)}/poll`, data(z.object({ requested: z.boolean() })), { method: 'POST', body: {} }).then(r => r.data),
  pauseAdminConnection: (id: string, reason: string) => request(`/admin/pc/connections/${encodeURIComponent(id)}/pause`, data(z.object({ paused: z.boolean() })), { method: 'POST', body: { reason } }).then(r => r.data),
  resumeAdminConnection: (id: string) => request(`/admin/pc/connections/${encodeURIComponent(id)}/resume`, data(z.object({ resumed: z.boolean() })), { method: 'POST', body: {} }).then(r => r.data),
  resetAdminConnectionCheckpoint: (id: string, reason: string) => request(`/admin/pc/connections/${encodeURIComponent(id)}/reset-message-checkpoint`, data(z.object({ reset: z.boolean() })), { method: 'POST', body: { reason } }).then(r => r.data),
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
    INSUFFICIENT_POINTS: L('余额不足', 'Not enough balance'), LEASE_NOT_RENEWABLE: L('这个号码已过保留期，不能再续费', 'This number is past its grace period and can\'t be renewed'), LEASE_NOT_FOUND: L('找不到这个号码', 'Number not found'),
    FORWARD_TARGET_LIMIT: L('最多添加 5 个转发目标', 'You can add up to 5 forwarding targets'), FORWARD_NOT_VERIFIED: L('请先验证这个转发目标', 'Verify this forwarding target first'), FORWARD_DESTINATION_REJECTED: L('这个地址不受支持，请检查后重试', 'This destination is not supported; check it and try again'), FORWARD_VERIFY_EXPIRED: L('验证已过期，请重新发送', 'Verification expired; send it again'), HOLD_LIMIT_EXCEEDED: L('超过可保留的最长天数', 'This would exceed the maximum retention period'),
    LEASE_NOT_HOLDABLE: L('这个号码已不能继续保号', 'This number can no longer be held'),
    FORWARD_TARGET_SCOPE_INVALID: L('这个号码目前不能用于转发', 'This number cannot be used for forwarding right now'), FORWARD_VERIFY_INVALID: L('验证码不正确，请重试', 'The verification code is incorrect; try again'),
    FORWARD_DISABLED: L('验证码转发当前未开放', 'Code forwarding is currently unavailable'), FORWARD_EMAIL_TOO_SOON: L('刚给这个邮箱发过验证码，请 1 分钟后再试', 'A code was just sent to this address; try again in a minute'), FORWARD_EMAIL_LIMIT: L('这个邮箱收到的验证码太多了，请 1 小时后再试', 'Too many codes for this address; try again in an hour'), FORWARD_CHANNEL_UNAVAILABLE: L('这个转发渠道暂未开放，请换一个渠道', 'This channel is not available yet; choose another'), FORWARD_DELIVERY_FAILED: L('投递没有完成，请检查目标地址后重试', 'Delivery did not complete; check the destination and try again'),
    PACK_UNAVAILABLE: L('叠加包暂时不可购买', 'SMS packs aren\'t available right now'), AGENT_CONNECTION_REQUIRED: L('请先完成号码服务授权', 'Please authorize the number service first'), SHOP_NOT_FOUND: L('页面不存在', 'Page not found'),
    RELIST_TOO_EARLY: L('冷却期还没到，暂时不能重新上架', 'The cooldown hasn\'t ended yet, can\'t relist'), NUMBER_NOT_PENDING: L('这个号码不在待处理状态', 'This number isn\'t pending'),
    NUMBER_UPSTREAM_UNAVAILABLE: L('该号码在上游已移除或离线，无法执行此操作', 'This number is missing or offline upstream'),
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
    GIFT_CODE_INVALID: L('兑换码不存在，请检查后重试', "This code does not exist; check it and try again"),
    GIFT_CODE_EXPIRED: L('兑换码已过期', "This code has expired"),
    GIFT_CODE_USED: L('兑换码已被用完', "This code has been used up"),
    GIFT_CODE_ALREADY_REDEEMED: L('这一批兑换码你已经用过了', "You have already used a code from this batch"),
    GIFT_CODE_DEVICE_USED: L('这台手机已经用过这一批兑换码了', "This phone has already used a code from this batch"),
    GIFT_CODE_LOCKED: L('输错太多次，请 1 小时后再试', "Too many wrong codes; try again in an hour"),
    GIFT_CODE_TAKEN: L('这个兑换码已被使用，换一个', "This code is already taken; choose another"),
    RECHARGE_ALREADY_PAID: L('这笔已经付过款，不能取消；到账后余额会自动增加', 'This top-up has already been paid and cannot be cancelled; your balance updates once it is credited.'),
    VALIDATION_ERROR: L('填写的内容不完整或格式不对', 'Some fields are missing or invalid'), IDEMPOTENCY_CONFLICT: L('请求重复，请刷新后再试', 'Duplicate request, please refresh and try again'), REASON_REQUIRED: L('请填写原因', 'Please enter a reason'),
    PLAN_DURATION_DISABLED: L('平台暂未开放这个天数，请刷新套餐', 'This duration is not enabled by the platform; refresh the plans'), SHOP_SUSPENDED: L('店铺已停用，请联系平台管理员', 'This shop is suspended; contact the administrator'),
    DOMAIN_UNAVAILABLE: L('这个域名已被使用或不允许绑定，请换一个域名', 'This domain is unavailable; choose another domain'), DOMAIN_LIMIT: L('最多可以同时使用五个域名，请先停用不再使用的域名', 'You can use up to five domains; disable an unused domain first'),
    DOMAIN_NOT_FOUND: L('域名不存在，请刷新列表', 'Domain not found; refresh the list'), DOMAIN_STATE: L('域名状态已变化，请刷新后操作', 'The domain status changed; refresh before continuing'), DOMAIN_NOT_VERIFIED: L('尚未查到匹配的 TXT 记录，请核对名称和值并等待 DNS 生效后重试', 'The matching TXT record was not found; check its name and value, allow DNS to update, then retry'),
    UNSUPPORTED_IMAGE: L('请选择 PNG、JPEG、WebP 或 ICO 图片', 'Choose a PNG, JPEG, WebP or ICO image'), IMAGE_TOO_LARGE: L('图片不能超过 512 KB', 'The image must be no larger than 512 KB'), BUYER_NOT_FOUND: L('找不到本店买家，请刷新列表', 'Buyer not found in this shop; refresh the list'),
    AGENT_REQUIRED: L('请先使用代理账号登录', 'Sign in with your agent account first'), SHOP_PROFILE_REQUIRED: L('请先保存店铺资料，再上传品牌图片', 'Save your shop profile before uploading brand images'),
  };
  return messages[error.code] ?? (error.status >= 500 ? L('服务暂不可用，请稍后重试', 'Service unavailable, please try again later') : L(`操作没有完成（${error.code}）`, `Something went wrong (${error.code})`));
}
