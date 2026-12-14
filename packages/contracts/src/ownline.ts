/**
 * Shared OwnLine/Duplex lease-family API contract. Imported through `@linepool/contracts/ownline` so LinePool and ONCE
 * bundles never include it. Every endpoint lives under `/api/ownline` except the shared auth/account routes and the
 * admin session probe (`GET /api/admin/session`) that the page middleware calls.
 *
 * Envelope: success `{ data }`; failure `{ error: { code, message, details? } }` (see services/core/src/http.ts).
 * Both sites are receive-only in D1: this contract defines no outbound-SMS operation.
 */
import {
  accountProfileInputSchema,
  accountSchema,
  adminRechargeRecordSchema,
  createRechargeOrderInputSchema,
  paginationSchema,
  rechargeQuerySchema,
  rechargeRecordSchema,
  rechargeRulesSchema,
} from './index.js';
import { z } from 'zod';
import {
  duplexCapabilityChoiceShape,
  duplexCapabilityCodeSchema,
  duplexCapabilityOfferSchema,
  duplexFunnelItemSchema,
} from './duplex.js';

const timestamp = z.string().datetime({ offset: true });
const uuid = z.string().uuid();
/** E.164 US number for paid leases/orders and admin/agent consoles. */
export const ownlinePhoneSchema = z.string().regex(/^\+1[2-9]\d{2}[2-9]\d{6}$/);
/** Pre-purchase masked US number (+1908*******): reveals only area code until payment completes. */
export const ownlineMaskedPhoneSchema = z.string().regex(/^\+1[2-9]\d{2}\*{7}$/);
export const ownlineAreaCodeSchema = z.string().regex(/^[2-9]\d{2}$/);

export const ownlineAnalyticsAuthReasons = ['INVALID_EMAIL', 'PASSWORD_MISMATCH', 'EMAIL_CODE_REQUIRED',
  'EMAIL_CODE_INVALID', 'EMAIL_CODE_EXPIRED', 'EMAIL_CODE_TOO_SOON', 'EMAIL_CODE_LIMIT', 'EMAIL_DELIVERY_FAILED',
  'INVALID_CREDENTIALS', 'ACCOUNT_DISABLED', 'EMAIL_EXISTS', 'RATE_LIMITED', 'INVALID_INPUT', 'NETWORK_ERROR',
  'REQUEST_TIMEOUT', 'REQUEST_FAILED'] as const;
const analyticsHost = z.string().max(200).toLowerCase().regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/);
const campaignTag = z.string().min(1).max(64).regex(/^[\p{L}\d ._-]+$/u)
  .refine(tag => !/\d{7}|(?:\d{1,3}\.){3}\d{1,3}|(?:0x[\da-f]{40}|[a-z\d]{32,})/i.test(tag) && !/^[\d ().-]+$/.test(tag));
const analyticsInvite = z.string().regex(/^[A-Z0-9]{4,16}$/).refine(value => !/^\d{7,}$/.test(value));
export const ownlineAnalyticsFirstSourceSchema = z.object({
  utm_source: campaignTag.optional(), utm_medium: campaignTag.optional(), utm_campaign: campaignTag.optional(),
  invite: analyticsInvite.optional(), shop_host: analyticsHost.optional(), ref_host: analyticsHost.optional(),
});
const analyticsPage = z.string().min(1).max(200).transform((input, ctx) => {
  const [path, query = ''] = input.split('#', 1)[0]!.split('?', 2);
  const route = path!.replace(/\/+$/, '') || '/';
  let safe = route;
  if (/^\/buy\/us\/(?:[2-9]\d\d|:area)$/.test(route)) safe = '/buy/us/:area';
  else if (/^\/app\/numbers\/(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|:leaseId)$/i.test(route)) safe = '/app/numbers/:leaseId';
  else if (/^\/c\/(?:[A-Za-z0-9_-]{8,128}|:token)$/.test(route)) safe = '/c/:token';
  else if (/^\/sms\/(?:[a-z0-9_-]{1,40}|:platform)$/i.test(route)) safe = `/sms/${route.slice(5).toLowerCase()}`;
  else if (!/^(?:\/|\/buy(?:\/(?:areas|pick|us|checkout|result))?|\/otp|\/get|\/sms|\/status|\/terms|\/privacy|\/app(?:\/(?:inbox|numbers|orders|points|invite|forwarding|api|account|otp|support|feedback))?|\/(?:login|register|forgot-password|reset-password))$/.test(route)) {
    ctx.addIssue({ code: 'custom', message: 'Unknown buyer page' });
    return z.NEVER;
  }
  const params = new URLSearchParams(query);
  const clean = new URLSearchParams();
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'invite']) {
    const value = params.get(key);
    if (value && (key === 'invite' ? analyticsInvite : campaignTag).safeParse(value).success) clean.set(key, value);
  }
  const suffix = clean.toString();
  return suffix && safe.length + suffix.length + 1 <= 200 ? `${safe}?${suffix}` : safe;
});
const analyticsCommon = z.strictObject({
  visitor_id: uuid, session_id: uuid, page: analyticsPage,
  referrer_host: analyticsHost.nullish(), first_source: ownlineAnalyticsFirstSourceSchema.nullish(),
  device: z.string().regex(/^(mobile|desktop)(\/(chrome|edge|firefox|safari|other))?$/).nullish(),
  lang: z.enum(['zh','en']).nullish(),
});
const analyticsPrice = z.number().int().nonnegative().max(2_147_483_647);
export const ownlineWebAnalyticsEventSchema = z.discriminatedUnion('event', [
  analyticsCommon.extend({ event: z.literal('page_view'), props: z.object({}) }),
  analyticsCommon.extend({ event: z.literal('cta_click'), props: z.object({
    button: z.enum(['pick_number','claim_trial','login','register','otp','download_app','otp_platform']),
    position: z.enum(['hero','map','pricing','closing','navigation','buyer_home','buyer_navigation','otp_wall','app_section','get_page']),
  }) }),
  analyticsCommon.extend({ event: z.literal('area_select'), props: z.object({ area: ownlineAreaCodeSchema }) }),
  analyticsCommon.extend({ event: z.literal('number_view'), props: z.object({
    days_tier: z.enum(['1-10','11-20','21-30','31+']), price: analyticsPrice,
  }) }),
  analyticsCommon.extend({ event: z.literal('auth_fail'), props: z.object({ reason: z.enum(ownlineAnalyticsAuthReasons) }) }),
  analyticsCommon.extend({ event: z.literal('checkout_view'), props: z.object({ price: analyticsPrice.nullable(), balance_enough: z.boolean().nullable() }) }),
  analyticsCommon.extend({ event: z.literal('invite_share'), props: z.object({}) }),
  analyticsCommon.extend({ event: z.literal('code_copy'), props: z.object({ kind: z.enum(['code','number']) }) }),
]);
export type OwnlineWebAnalyticsEvent = z.infer<typeof ownlineWebAnalyticsEventSchema>;
export const ownlineWebAnalyticsBatchSchema = z.strictObject({ events: z.array(ownlineWebAnalyticsEventSchema).min(1).max(20) });
export const ownlineCountrySchema = z.enum(['us']);
/** Sellable durations are platform configuration (ownline_plan_durations), not fixed in code. */
export const ownlinePlanDaysSchema = z.number().int().min(1).max(365);

/** Shared OwnLine account profile route; retains the existing `{ displayName }` payload while exposing scoped email changes. */
export const ownlineAccountProfileInputSchema = z.union([
  z.strictObject({ displayName: z.string().trim().min(2).max(40) }), accountProfileInputSchema,
]);
export type OwnlineAccountProfileInput = z.infer<typeof ownlineAccountProfileInputSchema>;
export const ownlinePackSizeSchema = z.union([z.literal(100), z.literal(300), z.literal(500)]);
/** Display number: site prefix (`OL` or `DX`) + YYMMDD + 4-digit daily sequence. */
export const ownlineOrderNoSchema = z.string().regex(/^(OL|DX)\d{10}$/);
const cursorSchema = z.string().min(1).max(512);
export const ownlinePageQuerySchema = z.object({ cursor: cursorSchema.optional(), limit: z.coerce.number().int().min(1).max(100).default(30) });
const page = <T extends z.ZodTypeAny>(item: T) => z.object({ items: z.array(item), nextCursor: cursorSchema.nullable() });
const data = <T extends z.ZodTypeAny>(schema: T) => z.object({ data: schema });

const buyerKey = z.object({ suffix: z.string().min(1), createdAt: timestamp });
export const ownlineBuyerKeyStateSchema = z.object({ key: buyerKey.nullable() });
export const ownlineBuyerKeyCreatedSchema = z.object({ key: buyerKey, secret: z.string().min(1) });
export const ownlineBuyerKeyRevokedSchema = z.object({ revoked: z.boolean() });
export const ownlineBuyerApiNumbersSchema = page(z.strictObject({ leaseId: uuid, number: ownlinePhoneSchema, expiresAt: timestamp }));
const receiptEvent = z.strictObject({ messageId: uuid, leaseId: uuid, receivedAt: timestamp,
  sender: z.string(), body: z.string(), code: z.string().nullable() });
export const ownlineBuyerApiEventsSchema = page(receiptEvent);
export type OwnlineReceiptNotification = z.infer<typeof receiptEvent> & { type: 'sms.received' };

// ---------------------------------------------------------------- errors
export const ownlineErrorCodes = [
  'VALIDATION_ERROR', 'UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'IDEMPOTENCY_KEY_REQUIRED', 'IDEMPOTENCY_CONFLICT',
  'NUMBER_NOT_FOUND', 'NUMBER_TAKEN', 'PLAN_UNAVAILABLE', 'PRICE_CHANGED',
  'HOLD_NOT_FOUND', 'HOLD_EXPIRED', 'INSUFFICIENT_POINTS', 'SELF_SERVICE_ACCOUNT_REQUIRED', 'OFFICIAL_SHOP_NOT_CONFIGURED',
  'LEASE_NOT_FOUND', 'LEASE_NOT_RENEWABLE', 'PACK_UNAVAILABLE',
  'HOLD_LIMIT_EXCEEDED', 'FORWARD_TARGET_LIMIT', 'FORWARD_NOT_VERIFIED', 'FORWARD_DESTINATION_REJECTED', 'FORWARD_VERIFY_EXPIRED',
  'LEASE_NOT_HOLDABLE',
  'FORWARD_TARGET_SCOPE_INVALID', 'FORWARD_VERIFY_INVALID', 'FORWARD_DISABLED', 'FORWARD_DELIVERY_FAILED',
  'AGENT_REQUIRED', 'AGENT_CONNECTION_REQUIRED', 'STOCK_ORDER_NOT_FOUND',
  'SHOP_NOT_FOUND', 'SHOP_SLUG_TAKEN', 'SHOP_ALREADY_OPEN', 'OFFICIAL_SHOP_EXISTS',
  'NUMBER_NOT_PENDING', 'RELIST_TOO_EARLY', 'DELIVERY_NOT_RETRYABLE', 'REASON_REQUIRED', 'SESSION_CHANGED',
  'OTP_PLATFORM_UNAVAILABLE', 'OTP_SOLD_OUT', 'OTP_ORDER_NOT_FOUND', 'OTP_LINK_NOT_FOUND',
] as const;
export const ownlineErrorCodeSchema = z.enum(ownlineErrorCodes);
export type OwnlineErrorCode = z.infer<typeof ownlineErrorCodeSchema>;
/** `NUMBER_TAKEN` carries up to five same-area alternatives (masked until purchase). */
export const ownlineNumberTakenDetailsSchema = z.object({ alternatives: z.array(z.object({ id: uuid, number: ownlineMaskedPhoneSchema })).max(5) });
export const ownlineErrorSchema = z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }) });

// ---------------------------------------------------------------- shared views
export const ownlineQuotaSchema = z.object({
  state: z.enum(['OK', 'EXHAUSTED', 'UNKNOWN']),
  total: z.number().int().nonnegative().nullable(),
  remaining: z.number().int().nonnegative().nullable(),
  updatedAt: timestamp.nullable(),
  source: z.enum(['mock', 'pc']),
});
export type OwnlineQuota = z.infer<typeof ownlineQuotaSchema>;
/**
 * A purchasable option. Fixed-duration shops only use days/points/quoteVersion. PC-aligned shops (migration 069) also send
 * firstDays (the number's remaining PC days sold as the first period) and addDays (0, or a regular plan added on top);
 * then days = firstDays + addDays and is what the rent request echoes back.
 */
export const ownlinePlanSchema = z.object({ days: ownlinePlanDaysSchema, points: z.number().int().positive(), quoteVersion: z.number().int().positive(),
  firstDays: z.number().int().positive().nullable().optional(), addDays: z.number().int().nonnegative().nullable().optional() });
export type OwnlinePlan = z.infer<typeof ownlinePlanSchema>;
export const ownlinePackSchema = z.object({ size: ownlinePackSizeSchema, points: z.number().int().positive().nullable() });
export type OwnlinePack = z.infer<typeof ownlinePackSchema>;
export const ownlineAreaSchema = z.object({ code: ownlineAreaCodeSchema, state: z.string(), city: z.string(), available: z.number().int().nonnegative() });
export type OwnlineArea = z.infer<typeof ownlineAreaSchema>;

// ---------------------------------------------------------------- public catalog (no session)
/** GET /api/ownline/catalog/summary */
export const ownlineCatalogSummarySchema = z.object({
  countries: z.array(z.object({ id: ownlineCountrySchema, name: z.string(), available: z.number().int().nonnegative() })),
  plans: z.array(z.object({ days: ownlinePlanDaysSchema, points: z.number().int().positive() })),
  minPoints: z.number().int().positive().nullable(),
  /** PC-aligned shops: first-period price tiers by remaining days; plans are then the renewal prices. */
  tiers: z.array(z.object({ minDays: z.number().int().positive(), maxDays: z.number().int().positive(), points: z.number().int().positive() })).nullable().optional(),
});
export type OwnlineCatalogSummary = z.infer<typeof ownlineCatalogSummarySchema>;
/** GET /api/ownline/catalog/areas?country=us */
export const ownlineAreasQuerySchema = z.object({ country: ownlineCountrySchema.default('us') });
export const ownlineAreasSchema = z.object({ country: ownlineCountrySchema, areas: z.array(ownlineAreaSchema) });
export type OwnlineAreas = z.infer<typeof ownlineAreasSchema>;
/** GET /api/ownline/catalog/tiers?area=201 — how many numbers each first-period tier can still sell (2026-11-20 tier selling). */
export const ownlineTierStockQuerySchema = z.object({ area: z.string().regex(/^\d{3}$/).optional() });
export const ownlineTierStockSchema = z.object({
  tiers: z.array(z.object({ minDays: z.number().int().positive(), maxDays: z.number().int().positive(), points: z.number().int().positive(),
    available: z.number().int().nonnegative() })),
  /** The shop's 30-day renewal price, if it sells one. */ monthly: z.number().int().positive().nullable(),
});
export type OwnlineTierStock = z.infer<typeof ownlineTierStockSchema>;
/** POST /api/ownline/catalog/pick — a random sellable number in the tier (and area); the buyer never browses the list. */
export const ownlinePickInputSchema = z.strictObject({
  minDays: z.number().int().positive().max(365), maxDays: z.number().int().positive().max(365), area: z.string().regex(/^\d{3}$/).optional(),
});
export type OwnlinePickInput = z.infer<typeof ownlinePickInputSchema>;
export const ownlinePickSchema = z.object({ numberId: z.string().uuid() });
/** GET /api/ownline/catalog/numbers?country=us&area=213&cursor= — only id, number, area and sellable plan lengths. */
export const ownlineNumbersQuerySchema = ownlinePageQuerySchema.extend({ country: ownlineCountrySchema.default('us'), area: ownlineAreaCodeSchema.optional(),
  /** Digits that must appear somewhere in the 10-digit local number (lucky-number search). */
  digits: z.string().regex(/^\d{1,7}$/).optional() });
export const ownlinePublicNumberSchema = z.object({ id: uuid, number: ownlineMaskedPhoneSchema, area: ownlineAreaCodeSchema, planDays: z.array(ownlinePlanDaysSchema).min(1),
  /** PC-aligned shops: remaining days sold as the first period and its price. */
  firstDays: z.number().int().positive().nullable().optional(), fromPoints: z.number().int().positive().nullable().optional() }).strict();
export type OwnlinePublicNumber = z.infer<typeof ownlinePublicNumberSchema>;
export const ownlineNumbersPageSchema = page(ownlinePublicNumberSchema);
export type OwnlineNumbersPage = z.infer<typeof ownlineNumbersPageSchema>;
/** GET /api/ownline/catalog/numbers/:id — the confirm page before login; 404 NUMBER_NOT_FOUND once it is no longer for sale. */
export const ownlineNumberOfferSchema = z.object({ number: ownlinePublicNumberSchema, plans: z.array(ownlinePlanSchema), quota: ownlineQuotaSchema });
export type OwnlineNumberOffer = z.infer<typeof ownlineNumberOfferSchema>;

// ---------------------------------------------------------------- holds (session)
/** POST /api/ownline/holds — one hold per buyer; a new hold releases the previous one; repeat calls keep the original expiry (P6). */
export const ownlineHoldInputSchema = z.strictObject({ numberId: uuid });
export type OwnlineHoldInput = z.infer<typeof ownlineHoldInputSchema>;
export const ownlineHoldSchema = z.object({
  id: uuid, numberId: uuid, number: ownlineMaskedPhoneSchema, area: ownlineAreaCodeSchema,
  expiresAt: timestamp, plans: z.array(ownlinePlanSchema), quota: ownlineQuotaSchema,
  /** Duplex only: the tiers the selling shop offers. */
  capabilities: z.array(duplexCapabilityOfferSchema).optional(),
});
export type OwnlineHold = z.infer<typeof ownlineHoldSchema>;
/** GET /api/ownline/holds/current → hold or null; DELETE /api/ownline/holds/:id → { released } */
export const ownlineHoldReleaseSchema = z.object({ released: z.boolean() });

// ---------------------------------------------------------------- orders (session, Idempotency-Key on POST)
export const ownlineOrderKindSchema = z.enum(['RENT', 'RENEW', 'SMS_PACK', 'HOLD_EXTEND', 'ADMIN_SWAP']);
export const ownlineOrderStatusSchema = z.enum(['COMPLETED', 'PENDING', 'FAILED']);
export const ownlineOrderSchema = z.object({
  id: uuid, orderNo: ownlineOrderNoSchema, kind: ownlineOrderKindSchema, status: ownlineOrderStatusSchema,
  number: ownlinePhoneSchema, leaseId: uuid.nullable(),
  planDays: ownlinePlanDaysSchema.nullable(), packSize: ownlinePackSizeSchema.nullable(),
  points: z.number().int().nonnegative(), createdAt: timestamp,
  /** Lease expiry after RENT/RENEW; retained-until time after HOLD_EXTEND. */
  expiresAt: timestamp.nullable(),
  failureReason: z.string().nullable(),
});
export type OwnlineOrder = z.infer<typeof ownlineOrderSchema>;
/** POST /api/ownline/orders */
export const ownlineRentInputSchema = z.strictObject({ holdId: uuid, planDays: ownlinePlanDaysSchema, quoteVersion: z.number().int().positive(),
  ...duplexCapabilityChoiceShape });
export type OwnlineRentInput = z.infer<typeof ownlineRentInputSchema>;
/** GET /api/ownline/orders?cursor= ; GET /api/ownline/orders/:id */
export const ownlineOrdersPageSchema = page(ownlineOrderSchema);
export type OwnlineOrdersPage = z.infer<typeof ownlineOrdersPageSchema>;

// ---------------------------------------------------------------- leases (session)
export const ownlineUpstreamHealthSchema = z.enum(['HEALTHY', 'MISSING', 'OFFLINE', 'EXPIRED', 'CONFLICT']);
export type OwnlineUpstreamHealth = z.infer<typeof ownlineUpstreamHealthSchema>;
/** ACTIVE: in a paid period. HELD: expired, renewable for OWNLINE_HOLD_DAYS (P7). RELEASED: past the hold; history only (P8). */
export const ownlineLeaseStatusSchema = z.enum(['ACTIVE', 'HELD', 'RELEASED']);
export const ownlineLeaseSchema = z.object({
  id: uuid, number: ownlinePhoneSchema, area: ownlineAreaCodeSchema, status: ownlineLeaseStatusSchema,
  startedAt: timestamp, expiresAt: timestamp, holdUntil: timestamp, renewable: z.boolean(),
  quota: ownlineQuotaSchema, unread: z.number().int().nonnegative(),
  /** Messages received in this lease's periods, read or not: grows on every arrival (a change signal that reading elsewhere cannot hide). */
  messageCount: z.number().int().nonnegative().default(0),
  /** Duplex only: what this number may do now. */
  capability: duplexCapabilityCodeSchema.optional(),
  /** Upstream carrier line health so buyers and ops see outages clearly instead of silent broken SMS/calls. */
  upstreamHealth: ownlineUpstreamHealthSchema.optional(),
  sourceMissing: z.boolean().optional(),
  resourceStatus: z.string().optional(),
});
export type OwnlineLease = z.infer<typeof ownlineLeaseSchema>;
/** GET /api/ownline/leases */
export const ownlineLeasesSchema = z.object({ items: z.array(ownlineLeaseSchema) });
export const ownlinePeriodSchema = z.object({ orderNo: ownlineOrderNoSchema, days: ownlinePlanDaysSchema, startsAt: timestamp, endsAt: timestamp });
export const ownlinePackPurchaseSchema = z.object({ id: uuid, orderNo: ownlineOrderNoSchema, size: ownlinePackSizeSchema, status: z.enum(['PENDING', 'APPLIED', 'FAILED']), createdAt: timestamp });
/** GET /api/ownline/leases/:id */
export const ownlineLeaseDetailSchema = z.object({ lease: ownlineLeaseSchema, periods: z.array(ownlinePeriodSchema), packs: z.array(ownlinePackPurchaseSchema), forwardingTargetCount: z.number().int().nonnegative() });
export type OwnlineLeaseDetail = z.infer<typeof ownlineLeaseDetailSchema>;
export { matchOwnlineCode } from './ownline-code.js';
export * from './ownline-otp.js';
import { ownlineOtpOrderSchema } from './ownline-otp.js';
export { ownlineSenderLabel, ownlineSmsService } from './ownline-service.js';

/** GET /api/ownline/leases/:id/messages?cursor= — only messages received inside this buyer's own paid periods (P2). */
export const ownlineMessageSchema = z.object({
  id: uuid, sender: z.string(), body: z.string(), code: z.string().nullable(), receivedAt: timestamp, readAt: timestamp.nullable(),
  contentExpiresAt: timestamp.optional(),
});
export type OwnlineMessage = z.infer<typeof ownlineMessageSchema>;
export const ownlineMessagesPageSchema = page(ownlineMessageSchema);
/** GET /api/ownline/inbox — the latest page of visible messages for every lease. */
export const ownlineInboxMessageSchema = ownlineMessageSchema.extend({ leaseId: uuid, number: ownlinePhoneSchema });
export type OwnlineInboxMessage = z.infer<typeof ownlineInboxMessageSchema>;
/** GET /api/ownline/inbox/daily — visible messages grouped by the buyer's local calendar date. */
export const ownlineInboxDailyQuerySchema = z.strictObject({ tz: z.string().trim().min(1).max(100).optional() });
const ownlineInboxDailySchema = z.array(z.object({
  day: z.iso.date(), messages: z.number().int().nonnegative(), codes: z.number().int().nonnegative(),
}));
/** POST /api/ownline/leases/:id/messages/read — omit ids to mark everything read. */
export const ownlineMarkReadInputSchema = z.strictObject({ ids: z.array(uuid).max(200).optional() });
export const ownlineMarkReadResultSchema = z.object({ updated: z.number().int().nonnegative() });
/** GET /api/ownline/leases/:id/renewal-options — new expiry = max(now, current expiry) + days (P7). */
export const ownlineRenewalOptionsSchema = z.object({
  renewable: z.boolean(),
  options: z.array(ownlinePlanSchema.extend({ newExpiresAt: timestamp })),
  /** Duplex only: tiers offered for the renewal and the lease's current tier. */
  capabilities: z.array(duplexCapabilityOfferSchema).optional(),
  capability: duplexCapabilityCodeSchema.optional(),
});
export type OwnlineRenewalOptions = z.infer<typeof ownlineRenewalOptionsSchema>;
/** Retention extends ownership only; no paid receiving period is added. */
export const ownlineHoldExtendInputSchema = z.strictObject({ planDays: ownlinePlanDaysSchema, quoteVersion: z.number().int().positive() });
export type OwnlineHoldExtendInput = z.infer<typeof ownlineHoldExtendInputSchema>;
export const ownlineHoldOptionsSchema = z.object({
  available: z.boolean(), maxDays: z.number().int().positive(),
  options: z.array(ownlinePlanSchema.extend({ newHoldUntil: timestamp })),
});
export type OwnlineHoldOptions = z.infer<typeof ownlineHoldOptionsSchema>;

// ---------------------------------------------------------------- buyer forwarding (verified targets; free)
export const ownlineForwardChannelSchema = z.enum(['EMAIL', 'TELEGRAM', 'WEBHOOK', 'FEISHU', 'WECOM']);
export type OwnlineForwardChannel = z.infer<typeof ownlineForwardChannelSchema>;
const forwardContentMode = z.enum(['CODE_ONLY', 'FULL', 'EVENT']);
export const ownlineForwardTargetInputSchema = z.strictObject({
  channel: ownlineForwardChannelSchema, destination: z.string().trim().max(2048),
  scope: z.enum(['ALL', 'LEASE']), leaseId: uuid.nullable().optional(), contentMode: forwardContentMode.default('CODE_ONLY'),
}).refine(value => value.scope === 'LEASE' ? Boolean(value.leaseId) : !value.leaseId, { message: 'Lease scope requires a lease; all-number scope must omit it' })
  .refine(value => value.contentMode !== 'EVENT' || value.channel === 'WEBHOOK', { message: 'Receipt events require a Webhook' });
export type OwnlineForwardTargetInput = z.infer<typeof ownlineForwardTargetInputSchema>;
export const ownlineForwardTargetUpdateInputSchema = z.strictObject({
  contentMode: forwardContentMode.optional(), status: z.enum(['ACTIVE', 'PAUSED']).optional(),
}).refine(value => value.contentMode !== undefined || value.status !== undefined);
export type OwnlineForwardTargetUpdateInput = z.infer<typeof ownlineForwardTargetUpdateInputSchema>;
export const ownlineForwardVerifyInputSchema = z.strictObject({ code: z.string().regex(/^\d{6}$/) });
export type OwnlineForwardVerifyInput = z.infer<typeof ownlineForwardVerifyInputSchema>;
export const ownlineForwardMockBindInputSchema = z.strictObject({ token: z.string().min(1).max(256), chatId: z.string().regex(/^-?\d{1,20}$/) });
export const ownlineForwardTargetSchema = z.object({
  id: uuid, channel: ownlineForwardChannelSchema, destination: z.string(), scope: z.enum(['ALL', 'LEASE']), leaseId: uuid.nullable(),
  contentMode: forwardContentMode, status: z.enum(['PENDING_VERIFY', 'ACTIVE', 'PAUSED', 'DISABLED']),
  verifiedAt: timestamp.nullable(), consecutiveFailures: z.number().int().nonnegative(), createdAt: timestamp,
});
export type OwnlineForwardTarget = z.infer<typeof ownlineForwardTargetSchema>;
export const ownlineForwardTargetsSchema = z.object({ items: z.array(ownlineForwardTargetSchema), mode: z.enum(['mock', 'real']),
  /** Channels that can send right now; absent from older servers, where every channel is assumed available. */
  channels: z.array(ownlineForwardChannelSchema).optional() });
export const ownlineForwardCreateSchema = z.object({
  target: ownlineForwardTargetSchema, secret: z.string().nullable(),
  verification: z.object({ expiresAt: timestamp, telegramUrl: z.string().nullable(), mockCode: z.string().nullable(), mockToken: z.string().nullable() }),
});
export type OwnlineForwardCreate = z.infer<typeof ownlineForwardCreateSchema>;
export const ownlineForwardTestSchema = z.object({
  target: ownlineForwardTargetSchema, verification: z.object({ expiresAt: timestamp, mockCode: z.string().nullable(),
    /** Fresh one-time bind link when the target is an unbound Telegram chat. */ telegramUrl: z.string().url().nullable().optional() }).nullable(),
});
export type OwnlineForwardTest = z.infer<typeof ownlineForwardTestSchema>;
export const ownlineForwardJobSchema = z.object({
  id: uuid, targetId: uuid, messageId: uuid, channel: ownlineForwardChannelSchema, destination: z.string(),
  status: z.enum(['PENDING', 'SENT', 'RETRYING', 'FAILED', 'SKIPPED']), attempts: z.number().int().nonnegative(),
  lastError: z.string().max(300).nullable(), createdAt: timestamp, sentAt: timestamp.nullable(),
});
export type OwnlineForwardJob = z.infer<typeof ownlineForwardJobSchema>;
export const ownlineForwardJobsSchema = z.object({ items: z.array(ownlineForwardJobSchema) });
/** POST /api/ownline/leases/:id/renewals → order */
export const ownlineRenewInputSchema = z.strictObject({ planDays: ownlinePlanDaysSchema, quoteVersion: z.number().int().positive(),
  ...duplexCapabilityChoiceShape });
export type OwnlineRenewInput = z.infer<typeof ownlineRenewInputSchema>;
/** GET /api/ownline/sms-packs ; POST /api/ownline/leases/:id/sms-packs → order (PENDING until applied, P10) */
export const ownlinePacksSchema = z.object({ packs: z.array(ownlinePackSchema) });
export const ownlinePackInputSchema = z.strictObject({ size: ownlinePackSizeSchema });
export type OwnlinePackInput = z.infer<typeof ownlinePackInputSchema>;

// ---------------------------------------------------------------- points (session)
/** GET /api/ownline/points — filter the ledger before paging; tz requests an account-wide summary on the first page. */
export const ownlinePointKindSchema = z.enum(['GRANT', 'SPEND', 'REFUND', 'OTHER', 'RECHARGE', 'REFERRAL']);
export const ownlinePointsQuerySchema = ownlinePageQuerySchema.extend({
  kind: ownlinePointKindSchema.optional(),
  tz: z.string().trim().min(1).max(100).optional(),
});
export type OwnlinePointsQuery = z.infer<typeof ownlinePointsQuerySchema>;
export const ownlinePointEntrySchema = z.object({
  id: z.string(), kind: ownlinePointKindSchema, points: z.number().int(), balanceAfter: z.number().int(),
  description: z.string(), orderNo: ownlineOrderNoSchema.nullable(), createdAt: timestamp,
});
/** Wallet amounts are US cents (2026-11-18). `balance` is everything spendable; `bonus` is the non-withdrawable part of it. */
export const ownlinePointsSchema = z.object({ balance: z.number().int(), bonus: z.number().int().default(0), items: z.array(ownlinePointEntrySchema), nextCursor: cursorSchema.nullable(),
  summary: z.object({ received: z.number().int().nonnegative(), spent: z.number().int().nonnegative(),
    dailySpent: z.array(z.object({ day: z.iso.date(), points: z.number().int().nonnegative() })) }).optional(),
});
export type OwnlinePoints = z.infer<typeof ownlinePointsSchema>;

// ---------------------------------------------------------------- recharge (official OwnLine buyers and admin)
/** POST /api/ownline/recharge/orders */
export const ownlineRechargeOrderIdSchema = uuid;
/** `paymentMethod`: omitted or USDT = the main gateway (Epusdt); STRIPE = hosted card Checkout; WECHAT_PAY = hosted Stripe WeChat Pay Checkout (official site only). */
export const ownlineRechargePaymentMethodSchema = z.enum(['USDT', 'STRIPE', 'WECHAT_PAY']);
export const ownlineStripeMethodSchema = z.enum(['card', 'wechat_pay']);
export type OwnlineStripeMethod = z.infer<typeof ownlineStripeMethodSchema>;
export type OwnlineRechargePaymentMethod = z.infer<typeof ownlineRechargePaymentMethodSchema>;
export const ownlineRechargeCreateInputSchema = createRechargeOrderInputSchema.pick({ amountMinor: true, idempotencyKey: true })
  .extend({ paymentMethod: ownlineRechargePaymentMethodSchema.optional() });
export type OwnlineRechargeCreateInput = z.infer<typeof ownlineRechargeCreateInputSchema>;
/** POST /api/ownline/recharge/orders/:id/mock-pay */
export const ownlineRechargeMockPayInputSchema = z.strictObject({ state: z.enum(['completed', 'failed']) });
export type OwnlineRechargeMockPayInput = z.infer<typeof ownlineRechargeMockPayInputSchema>;
/** GET /api/ownline/recharge/records */
export const ownlineRechargeQuerySchema = rechargeQuerySchema;
export type OwnlineRechargeQuery = z.infer<typeof ownlineRechargeQuerySchema>;
export const ownlineAdminShopFilterSchema = z.union([z.literal('OFFICIAL'), z.literal('AGENTS'), z.literal('ALL'), uuid]);
export type OwnlineAdminShopFilter = z.infer<typeof ownlineAdminShopFilterSchema>;
export const ownlineAdminShopKindSchema = z.enum(['OFFICIAL', 'AGENT']);
export type OwnlineAdminShopKind = z.infer<typeof ownlineAdminShopKindSchema>;
export const ownlineAdminRechargeSegmentSchema = z.enum(['ALL', 'RETAIL', 'B2B']);
export type OwnlineAdminRechargeSegment = z.infer<typeof ownlineAdminRechargeSegmentSchema>;
export const ownlineAdminRechargeQuerySchema = rechargeQuerySchema.extend({
  paymentMethod: ownlineRechargePaymentMethodSchema.optional(),
  channel: ownlineRechargePaymentMethodSchema.optional(),
  onlyReview: z.enum(['true', 'false']).optional(),
  manualReview: z.union([z.boolean(), z.enum(['true', 'false'])]).transform(value => value === true || value === 'true').optional(),
  shopId: ownlineAdminShopFilterSchema.optional(),
  segment: ownlineAdminRechargeSegmentSchema.optional(),
});
export type OwnlineAdminRechargeQuery = z.infer<typeof ownlineAdminRechargeQuerySchema>;
export const ownlineAdminRechargeResolveInputSchema = z.strictObject({
  note: z.string().trim().min(2).max(500),
});
export type OwnlineAdminRechargeResolveInput = z.infer<typeof ownlineAdminRechargeResolveInputSchema>;

/**
 * Card surcharge (2026-12-04): the buyer pays the card processing fee on top, so the credit stays the amount chosen and
 * the merchant still nets it after Stripe's fee. charged = ceil((credit + fixed) / (1 - percent)), in cents.
 * `percentBps` is the percent in basis points (4.4% = 440).
 */
export const ownlineCardFeeRateSchema = z.object({
  percentBps: z.number().int().min(0).max(5000), fixedMinor: z.number().int().min(0).max(10000),
});
export type OwnlineCardFeeRate = z.infer<typeof ownlineCardFeeRateSchema>;
export const ownlineCardFeeSchema = z.object({
  creditMinor: z.number().int().nonnegative(), feeMinor: z.number().int().nonnegative(), chargedMinor: z.number().int().nonnegative(),
});
export type OwnlineCardFee = z.infer<typeof ownlineCardFeeSchema>;
/** What a card top-up of `creditMinor` charges: shared by the API (authoritative) and the recharge page (preview). */
export function ownlineCardCharge(creditMinor: number, rate: OwnlineCardFeeRate): OwnlineCardFee {
  if (!Number.isSafeInteger(creditMinor) || creditMinor < 0) throw new RangeError('creditMinor must be a non-negative integer');
  const { percentBps, fixedMinor } = ownlineCardFeeRateSchema.parse(rate);
  // Integer ceiling of (credit + fixed) * 10000 / (10000 - bps): exact for every safe input, no float rounding.
  const numerator = (creditMinor + fixedMinor) * 10000, denominator = 10000 - percentBps;
  const floor = Math.floor(numerator / denominator);
  const chargedMinor = floor * denominator >= numerator ? floor : floor + 1;
  return { creditMinor, feeMinor: chargedMinor - creditMinor, chargedMinor };
}

export const ownlineRechargeOverviewSchema = z.object({
  enabled: z.boolean(), pointsBalance: z.number().int().nonnegative(), rules: rechargeRulesSchema.nullable(),
  paymentMode: z.enum(['mock', 'real']),
  /** True when orders carry `payment` and are paid on OwnLine's own page (no gateway redirect or new tab). */
  ownPaymentPage: z.boolean().optional(),
  /** Card payment through Stripe Checkout can be chosen (`paymentMethod: 'STRIPE'`). */
  stripeAvailable: z.boolean().optional(),
  /** Card surcharge rate, present with `stripeAvailable`: preview with ownlineCardCharge(credit, stripeFee). */
  stripeFee: ownlineCardFeeRateSchema.optional(),
  /** Smallest card credit in cents (before surcharge), present with `stripeAvailable`; cheaper items pay from balance. */
  stripeMinMinor: z.number().int().positive().optional(),
  /** WeChat Pay through Stripe Checkout can be chosen (`paymentMethod: 'WECHAT_PAY'`). */
  wechatPayAvailable: z.boolean().optional(),
  /** WeChat Pay surcharge rate, present with `wechatPayAvailable`: preview with ownlineCardCharge(credit, wechatPayFee). */
  wechatPayFee: ownlineCardFeeRateSchema.optional(),
  /** Smallest WeChat Pay credit in cents (before surcharge), present with `wechatPayAvailable`. */
  wechatPayMinMinor: z.number().int().positive().optional(),
});
export type OwnlineRechargeOverview = z.infer<typeof ownlineRechargeOverviewSchema>;
export const ownlineRechargeOrderSchema = rechargeRecordSchema.extend({
  createdAt: timestamp, paidAt: timestamp.nullable(), creditedAt: timestamp.nullable(),
  pmId: z.string().nullable(), providerState: z.string().nullable(), redirectUrl: z.string().nullable(),
  /** Crypto transfer to show on OwnLine's own payment page (Epusdt); null = use `redirectUrl` instead. */
  payment: z.object({
    network: z.string(), token: z.string(), address: z.string(),
    /** Exact amount to send (the gateway matches orders by it), decimal string such as "0.1023". */
    amount: z.string(), expiresAt: timestamp.nullable(),
  }).nullable().optional(),
  /** Stripe orders: `amountMinor` is the credit; the buyer was charged `cardFee.chargedMinor` (credit + fee). */
  cardFee: ownlineCardFeeSchema.nullable().optional(),
  /** Which Stripe payment method this order opened (`card` or `wechat_pay`); null for non-Stripe orders. */
  stripeMethod: ownlineStripeMethodSchema.nullable().optional(),
});
export type OwnlineRechargeOrder = z.infer<typeof ownlineRechargeOrderSchema>;

/**
 * One-time code checkout without sign-in (migration 080): `ORDER` when the balance paid at once; otherwise `PAYMENT`
 * with the recharge to pay. Poll `/ownline/otp/checkout/:intentId` until it turns into `ORDER` (or FAILED: the money
 * stays in the wallet and `failureCode` says why).
 */
export const ownlineOtpCheckoutSchema = z.object({
  kind: z.enum(['ORDER', 'PAYMENT']), intentId: uuid.nullable(), status: z.enum(['PENDING', 'ORDERED', 'FAILED']),
  failureCode: z.string().nullable(), order: ownlineOtpOrderSchema.nullable(), recharge: ownlineRechargeOrderSchema.nullable(),
});
export type OwnlineOtpCheckout = z.infer<typeof ownlineOtpCheckoutSchema>;
export const ownlineRechargeRecordSchema = rechargeRecordSchema.extend({
  createdAt: timestamp, paidAt: timestamp.nullable(), creditedAt: timestamp.nullable(),
});
export type OwnlineRechargeRecord = z.infer<typeof ownlineRechargeRecordSchema>;
export const ownlineAdminRechargeRecordSchema = adminRechargeRecordSchema.extend({
  publicNo: z.string().optional(),
  createdAt: timestamp, paidAt: timestamp.nullable(), creditedAt: timestamp.nullable(),
  providerState: z.string().nullable(), lastError: z.string().nullable(),
  exceptions: z.array(z.object({ kind: z.string(), details: z.unknown(), createdAt: timestamp })),
  manualReview: z.boolean(),
  /** Stripe orders: credit / processing fee / amount charged; null for USDT and older orders. */
  cardFee: ownlineCardFeeSchema.nullable().optional(),
  /** Which Stripe payment method this order opened (`card` or `wechat_pay`); null for non-Stripe orders. */
  stripeMethod: ownlineStripeMethodSchema.nullable().optional(),
  shopId: uuid.nullable().optional(),
  shopName: z.string().nullable().optional(),
  shopKind: ownlineAdminShopKindSchema.nullable().optional(),
  /** Buyer identity segment: LOCAL = RETAIL buyer, PINCLODE = B2B_BOSS. */
  buyerKind: z.enum(['RETAIL', 'B2B_BOSS']).default('RETAIL'),
});
export type OwnlineAdminRechargeRecord = z.infer<typeof ownlineAdminRechargeRecordSchema>;
export const ownlineRechargeRecordsSchema = z.object({ data: z.array(ownlineRechargeRecordSchema), pagination: paginationSchema });
export const ownlineAdminRechargesSchema = z.object({ data: z.array(ownlineAdminRechargeRecordSchema), pagination: paginationSchema });

// ---------------------------------------------------------------- agent (PinClode session)
export const ownlineStockStatusSchema = z.enum(['SUBMITTED', 'PROCESSING', 'SUCCEEDED', 'FAILED']);
export const ownlineStockOrderSchema = z.object({
  id: uuid, country: ownlineCountrySchema, areaCode: ownlineAreaCodeSchema.nullable(), quantity: z.number().int().min(1).max(20),
  status: ownlineStockStatusSchema, delivered: z.number().int().nonnegative(), failureReason: z.string().nullable(),
  createdAt: timestamp, updatedAt: timestamp,
});
export type OwnlineStockOrder = z.infer<typeof ownlineStockOrderSchema>;
/** POST /api/ownline/agent/stock-orders (Idempotency-Key) ; GET /api/ownline/agent/stock-orders */
export const ownlineStockInputSchema = z.strictObject({ country: ownlineCountrySchema, areaCode: ownlineAreaCodeSchema.optional(), quantity: z.number().int().min(1).max(20) });
export type OwnlineStockInput = z.infer<typeof ownlineStockInputSchema>;
export const ownlineStockOrdersSchema = z.object({ items: z.array(ownlineStockOrderSchema) });
export const ownlineNumberStatusSchema = z.enum(['AVAILABLE', 'LOCKED', 'LEASED', 'HELD', 'PENDING', 'UNAVAILABLE']);
export type OwnlineNumberStatus = z.infer<typeof ownlineNumberStatusSchema>;
/** GET /api/ownline/agent/numbers — the agent's own connection only. */
/** Why an agent's number is UNAVAILABLE (null otherwise): MISSING = absent from the latest PC snapshot; EXPIRY_UNKNOWN = PC sent no expiry. */
export const ownlineUnavailableReasonSchema = z.enum(['OFFLINE', 'EXPIRED', 'EXPIRY_UNKNOWN', 'MISSING']);
export type OwnlineUnavailableReason = z.infer<typeof ownlineUnavailableReasonSchema>;
export const ownlineAgentNumberQuotaSchema = z.object({
  remaining: z.number().int().nonnegative().nullable(),
  total: z.number().int().nonnegative().nullable(),
  state: z.enum(['OK', 'EXHAUSTED', 'UNKNOWN']),
});
export const ownlineAgentNumberOutboundSchema = z.object({
  total: z.number().int().nonnegative(),
  last24h: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});
export const ownlineAgentNumberSchema = z.object({
  id: uuid, number: ownlinePhoneSchema, area: ownlineAreaCodeSchema.nullable(), status: ownlineNumberStatusSchema,
  leaseExpiresAt: timestamp.nullable(), unavailableReason: ownlineUnavailableReasonSchema.nullable(),
  pcExpiresAt: timestamp.nullable(), listed: z.boolean(),
  /** The current owner's public user number (U100053) while the number is leased or held; never their email or name. */
  ownerPublicNo: z.string().nullable().optional(),
  smsQuota: ownlineAgentNumberQuotaSchema.nullable().optional(),
  leaseCapability: duplexCapabilityCodeSchema.nullable().optional(),
  outbound: ownlineAgentNumberOutboundSchema.optional(),
  sourceMissing: z.boolean().optional(),
  resourceStatus: z.string().nullable().optional(),
  manualHold: z.boolean().optional(),
  upstreamHealth: ownlineUpstreamHealthSchema.optional(),
  openIssueCount: z.number().int().nonnegative().optional(),
  sipRevokePending: z.boolean().optional(),
  pcMmsSupported: z.boolean().nullable().optional(),
  pcVoiceSupported: z.boolean().nullable().optional(),
  entitlementTier: duplexCapabilityCodeSchema.nullable().optional(),
  entitlementExpiresAt: timestamp.nullable().optional(),
  leaseSource: z.enum(['PURCHASE', 'TEAM_ASSIGN']).nullable().optional(),
  assignedMember: z.object({
    userId: uuid,
    email: z.string(),
    displayName: z.string(),
    label: z.string().nullable(),
  }).nullable().optional(),
});
export type OwnlineAgentNumber = z.infer<typeof ownlineAgentNumberSchema>;
export const ownlineAgentNumberAreaSummarySchema = z.object({
  area: z.string(),
  total: z.number().int().nonnegative(),
  available: z.number().int().nonnegative(),
});
export const ownlineAgentNumbersSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  counts: z.object({
    AVAILABLE: z.number().int().nonnegative(),
    LOCKED: z.number().int().nonnegative(),
    LEASED: z.number().int().nonnegative(),
    HELD: z.number().int().nonnegative(),
    PENDING: z.number().int().nonnegative(),
    UNAVAILABLE: z.number().int().nonnegative(),
  }),
  listedCount: z.number().int().nonnegative(),
  unlistedAvailableCount: z.number().int().nonnegative(),
  expiringSoon: z.number().int().nonnegative(),
  pcExpiringSoon: z.number().int().nonnegative(),
  areas: z.array(ownlineAgentNumberAreaSummarySchema),
});
export type OwnlineAgentNumbersSummary = z.infer<typeof ownlineAgentNumbersSummarySchema>;
export const ownlineAgentNumbersSummaryResponseSchema = z.object({
  summary: ownlineAgentNumbersSummarySchema,
  syncProblem: z.string().nullable().optional(),
  lastSyncedAt: timestamp.nullable().optional(),
});
export type OwnlineAgentNumbersSummaryResponse = z.infer<typeof ownlineAgentNumbersSummaryResponseSchema>;
export const ownlineAgentNumbersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  status: z.union([ownlineNumberStatusSchema, z.literal('SOON')]).optional(),
  upstreamHealth: z.enum(['ALL', 'HEALTHY', 'ISSUE']).optional(),
  area: ownlineAreaCodeSchema.optional(),
  listed: z.enum(['true', 'false']).optional(),
  soldOnly: z.enum(['true', 'false']).optional(),
  search: z.string().trim().max(40).optional(),
  sort: z.enum(['number', 'expiry', 'pc_expiry']).default('number'),
  numberId: uuid.optional(),
  assignment: z.enum(['ALL', 'ASSIGNED', 'UNASSIGNED']).optional(),
  memberUserId: uuid.optional(),
});
export type OwnlineAgentNumbersQuery = z.input<typeof ownlineAgentNumbersQuerySchema>;
export const ownlineAgentNumbersSchema = z.object({
  items: z.array(ownlineAgentNumberSchema),
  pagination: paginationSchema.optional(),
  summary: ownlineAgentNumbersSummarySchema.optional(),
  selectedNumber: ownlineAgentNumberSchema.nullable().optional(),
  syncProblem: z.string().nullable().optional(),
  lastSyncedAt: timestamp.nullable().optional(),
});
export type OwnlineAgentNumbersResponse = z.infer<typeof ownlineAgentNumbersSchema>;
/** GET /api/ownline/agent/shop ; PATCH /api/ownline/agent/shop */
export const ownlineShopThemeSchema = z.enum(['teal', 'ink', 'amber', 'rose', 'violet', 'slate']);
export const ownlineShopProfileInputSchema = z.strictObject({
  name: z.string().trim().min(2).max(30), intro: z.string().trim().max(200).default(''),
  contact: z.string().trim().max(500).default(''), footer: z.string().trim().max(100).default(''), theme: ownlineShopThemeSchema.default('teal'),
  brandColor: z.string().regex(/^#[0-9a-f]{6}$/).nullable().default(null),
});
export type OwnlineShopProfileInput = z.infer<typeof ownlineShopProfileInputSchema>;
export const ownlineShopBrandSchema = z.object({
  name: z.string(), intro: z.string(), contact: z.string(), footer: z.string(), theme: ownlineShopThemeSchema,
  brandColor: z.string().nullable(), logoUrl: z.string().nullable(), faviconUrl: z.string().nullable(),
});
export type OwnlineShopBrand = z.infer<typeof ownlineShopBrandSchema>;
export const ownlineAgentShopSchema = z.object({
  slug: z.string(), status: z.enum(['ACTIVE', 'SUSPENDED']), kind: z.enum(['OFFICIAL', 'AGENT']), profile: ownlineShopProfileInputSchema,
  brand: ownlineShopBrandSchema, primaryHost: z.string().nullable(),
  /** Where buyers reach the shop: the primary custom domain, else the default `{slug}.{base}` address. */
  shopHost: z.string().nullable(),
}).nullable();
/** POST /api/ownline/agent/shop — the signed-in PinClode agent opens its own shop. */
export const ownlineAgentOpenShopInputSchema = z.strictObject({ slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/), profile: ownlineShopProfileInputSchema });
export type OwnlineAgentOpenShopInput = z.infer<typeof ownlineAgentOpenShopInputSchema>;
/** POST /api/ownline/agent/shop/assets?kind=LOGO|FAVICON — raw image body (png/jpeg/webp/x-icon, ≤512KB). */
export const ownlineShopAssetKindSchema = z.enum(['LOGO', 'FAVICON']);

/** GET /api/ownline/site — what the current host serves. UNKNOWN hosts render a neutral not-found page. */
export const ownlineSiteSchema = z.discriminatedUnion('kind', [
  /** `packs`: SMS packs can be bought (local mock only — real PinClode has no quota top-up API yet). */
  /** `shopBaseDomain`: agent shops get the default address `{slug}.{shopBaseDomain}`; null when that is off. */
  z.object({ kind: z.literal('OFFICIAL'), shop: ownlineShopBrandSchema.nullable(), packs: z.boolean().optional(), shopBaseDomain: z.string().nullable().optional(), turnstileSiteKey: z.string().nullable().optional() }),
  z.object({ kind: z.literal('SHOP'), shop: ownlineShopBrandSchema, packs: z.boolean().optional(), turnstileSiteKey: z.string().nullable().optional() }),
  z.object({ kind: z.literal('REDIRECT'), location: z.string() }),
  z.object({ kind: z.literal('UNKNOWN') }),
]);
export type OwnlineSite = z.infer<typeof ownlineSiteSchema>;

/** GET /api/ownline/agent/plans ; PUT /api/ownline/agent/plans/:days — prices per platform-enabled duration. */
export const ownlineAgentPlanSchema = z.object({ days: ownlinePlanDaysSchema, enabledByPlatform: z.boolean(), points: z.number().int().positive().nullable(), active: z.boolean(), version: z.number().int().nullable() });
export type OwnlineAgentPlan = z.infer<typeof ownlineAgentPlanSchema>;
export const ownlineAgentPlansSchema = z.object({ items: z.array(ownlineAgentPlanSchema) });
export const ownlineAgentPlanInputSchema = z.strictObject({ points: z.number().int().min(1).max(1000000), active: z.boolean() });

/** GET/PUT /api/ownline/agent/term-pricing — PC-aligned first-period tiers; null when the shop sells fixed durations. */
const termTier = z.strictObject({ maxDays: z.number().int().min(1).max(30), points: z.number().int().min(1).max(1000000) });
export const ownlineTermPricingInputSchema = z.strictObject({
  minListDays: z.number().int().min(1).max(30), poolSize: z.number().int().min(1).max(1000).nullable(),
  tiers: z.array(termTier).min(1).max(10),
});
export type OwnlineTermPricingInput = z.infer<typeof ownlineTermPricingInputSchema>;
export const ownlineTermPricingSchema = z.object({ pricing: z.object({
  minListDays: z.number().int(), poolSize: z.number().int().nullable(), version: z.number().int(),
  tiers: z.array(z.object({ minDays: z.number().int(), maxDays: z.number().int(), points: z.number().int() })),
  listed: z.number().int().nonnegative(), sellable: z.number().int().nonnegative(),
}).nullable() });
export type OwnlineTermPricing = z.infer<typeof ownlineTermPricingSchema>;

/** GET /api/ownline/agent/revenue?days=30 — the signed-in agent's shop: cash revenue (bonus is marketing cost). */
const revenueBucket = z.object({ orders: z.number().int().nonnegative(), cash: z.number().int(), bonus: z.number().int() });
export const ownlineAgentRevenueSchema = z.object({
  days: z.number().int(),
  totals: revenueBucket,
  previous: revenueBucket,
  byKind: z.object({ RENT: revenueBucket, RENEW: revenueBucket, HOLD_EXTEND: revenueBucket, SMS_PACK: revenueBucket }),
  daily: z.array(z.object({ date: z.string(), cash: z.number().int(), bonus: z.number().int(), orders: z.number().int() })),
  activeLeases: z.number().int().nonnegative(),
  buyers: z.number().int().nonnegative(),
  topNumbers: z.array(z.object({ number: ownlinePhoneSchema, orders: z.number().int(), cash: z.number().int() })),
  pcRenewals: z.array(z.object({ leaseId: uuid, number: ownlinePhoneSchema, leaseExpiresAt: timestamp, pcExpiresAt: timestamp.nullable() })),
});
export type OwnlineAgentRevenue = z.infer<typeof ownlineAgentRevenueSchema>;
export const ownlineAgentRevenueQuerySchema = z.object({ days: z.coerce.number().int().refine(v => [7, 30, 90].includes(v)).default(30) });
export type OwnlineAgentPlanInput = z.infer<typeof ownlineAgentPlanInputSchema>;

/** PATCH /api/ownline/agent/numbers/listing — list or unlist the agent's own numbers. */
export const ownlineListingInputSchema = z.strictObject({ numberIds: z.array(uuid).min(1).max(500), listed: z.boolean() });
export type OwnlineListingInput = z.infer<typeof ownlineListingInputSchema>;

/** GET /api/ownline/agent/buyers?search= ; POST /api/ownline/agent/buyers/:id/points (Idempotency-Key). */
export const ownlineAgentBuyerSchema = z.object({ id: uuid, publicNo: z.string().optional(), email: z.string(), displayName: z.string(), balance: z.number().int(), createdAt: timestamp,
  canAdjustPoints: z.boolean(), activeLeases: z.number().int().nonnegative().optional() });
export type OwnlineAgentBuyer = z.infer<typeof ownlineAgentBuyerSchema>;
export const ownlineAgentBuyersSchema = z.object({ items: z.array(ownlineAgentBuyerSchema), pagination: paginationSchema.optional() });
export const ownlineAgentBuyersQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type OwnlineAgentBuyersQuery = z.infer<typeof ownlineAgentBuyersQuerySchema>;
export const ownlineAgentBuyerLedgerQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type OwnlineAgentBuyerLedgerQuery = z.infer<typeof ownlineAgentBuyerLedgerQuerySchema>;
export const ownlineAgentBuyerLedgerEntrySchema = z.object({
  id: uuid,
  type: z.string(),
  delta: z.number().int(),
  balanceAfter: z.number().int(),
  description: z.string(),
  reason: z.string().nullable(),
  createdAt: timestamp,
});
export type OwnlineAgentBuyerLedgerEntry = z.infer<typeof ownlineAgentBuyerLedgerEntrySchema>;
export const ownlineAgentOrdersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  kind: ownlineOrderKindSchema.optional(),
  search: z.string().trim().max(80).optional(),
});
export type OwnlineAgentOrdersQuery = z.infer<typeof ownlineAgentOrdersQuerySchema>;
export const ownlineAgentOrderItemSchema = z.object({
  id: uuid,
  orderNo: ownlineOrderNoSchema,
  kind: ownlineOrderKindSchema,
  status: ownlineOrderStatusSchema,
  number: ownlinePhoneSchema,
  leaseId: uuid.nullable(),
  planDays: ownlinePlanDaysSchema.nullable(),
  packSize: ownlinePackSizeSchema.nullable(),
  points: z.number().int().nonnegative(),
  buyerPublicNo: z.string(),
  createdAt: timestamp,
  expiresAt: timestamp.nullable(),
});
export type OwnlineAgentOrderItem = z.infer<typeof ownlineAgentOrderItemSchema>;
export const ownlineAgentActiveLeaseItemSchema = z.object({
  leaseId: uuid,
  numberId: uuid,
  number: ownlinePhoneSchema,
  status: z.enum(['ACTIVE', 'HELD']),
  buyerPublicNo: z.string(),
  startedAt: timestamp,
  expiresAt: timestamp,
  holdUntil: timestamp,
  sourceMissing: z.boolean(),
  upstreamHealth: ownlineUpstreamHealthSchema,
});
export type OwnlineAgentActiveLeaseItem = z.infer<typeof ownlineAgentActiveLeaseItemSchema>;
export const ownlineAgentOrdersResponseSchema = z.object({
  items: z.array(ownlineAgentOrderItemSchema),
  pagination: paginationSchema,
  activeLeases: z.array(ownlineAgentActiveLeaseItemSchema),
});
export type OwnlineAgentOrdersResponse = z.infer<typeof ownlineAgentOrdersResponseSchema>;
export const ownlineAgentPointsInputSchema = z.strictObject({ delta: z.number().int().min(-100000).max(100000).refine(value => value !== 0), reason: z.string().trim().min(2).max(200) });
export type OwnlineAgentPointsInput = z.infer<typeof ownlineAgentPointsInputSchema>;
export const ownlineAgentPointsResultSchema = z.object({ balance: z.number().int(), delta: z.number().int() });

/** Agent domains: GET/POST /api/ownline/agent/domains ; POST /:id/verify | /:id/activate | /:id/disable */
export const ownlineDomainStatusSchema = z.enum(['PENDING', 'VERIFIED', 'ACTIVE', 'REDIRECTING', 'DISABLED']);
export const ownlineAgentDomainSchema = z.object({
  id: uuid, hostname: z.string(), status: ownlineDomainStatusSchema, isPrimary: z.boolean(),
  verification: z.object({ recordName: z.string(), recordValue: z.string() }).nullable(),
  redirectUntil: timestamp.nullable(), createdAt: timestamp,
});
export type OwnlineAgentDomain = z.infer<typeof ownlineAgentDomainSchema>;
export const ownlineAgentDomainsSchema = z.object({ items: z.array(ownlineAgentDomainSchema), dnsTarget: z.string().nullable() });
export const ownlineDomainInputSchema = z.strictObject({ hostname: z.string().trim().toLowerCase().min(3).max(253)
  .regex(/^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/) });

// ---------------------------------------------------------------- shop showcase (public, white label)
export const ownlineShopSlugSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/);
/** GET /api/ownline/shops/:slug — no brand, no internal ids; unknown or suspended → neutral 404 SHOP_NOT_FOUND. */
export const ownlineShopShowcaseSchema = ownlineShopBrandSchema.extend({
  areas: z.array(ownlineAreaSchema), totalAvailable: z.number().int().nonnegative(),
}).strict();
export type OwnlineShopShowcase = z.infer<typeof ownlineShopShowcaseSchema>;

// ---------------------------------------------------------------- admin (admin session)
/** GET /api/ownline/admin/overview ; GET /api/ownline/admin/overview/series */
export const ownlineAdminOverviewSegmentSchema = z.enum(['ALL', 'RETAIL', 'B2B']);
export type OwnlineAdminOverviewSegment = z.infer<typeof ownlineAdminOverviewSegmentSchema>;
export const ownlineAdminOverviewQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
  tz: z.string().trim().min(1).max(64).optional(),
  shopId: ownlineAdminShopFilterSchema.default('OFFICIAL'),
  segment: ownlineAdminOverviewSegmentSchema.default('ALL'),
});
export type OwnlineAdminOverviewQuery = z.input<typeof ownlineAdminOverviewQuerySchema>;
export const ownlineAdminAgentEcosystemSchema = z.object({
  activeShops: z.number().int().nonnegative(),
  orders: z.number().int().nonnegative(),
  spendPoints: z.number().int().nonnegative(),
  rechargedPoints: z.number().int().nonnegative(),
  rechargeCount: z.number().int().nonnegative(),
});
export type OwnlineAdminAgentEcosystem = z.infer<typeof ownlineAdminAgentEcosystemSchema>;
export const ownlineAdminOrderSchema = ownlineOrderSchema.extend({
  buyer: z.string(),
  shopId: uuid.nullable().optional(),
  shopName: z.string().nullable().optional(),
  shopKind: ownlineAdminShopKindSchema.nullable().optional(),
});
export type OwnlineAdminOrder = z.infer<typeof ownlineAdminOrderSchema>;
export const ownlineAdminOverviewDailySchema = z.object({
  day: z.iso.date(),
  orders: z.number().int().nonnegative(),
  rentals: z.number().int().nonnegative(),
  renewals: z.number().int().nonnegative(),
  otp: z.number().int().nonnegative(),
  holdExtends: z.number().int().nonnegative(),
  packs: z.number().int().nonnegative(),
  cashRecharged: z.number().int().nonnegative(),
  usdtPoints: z.number().int().nonnegative(),
  stripePoints: z.number().int().nonnegative(),
  stripeFeeMinor: z.number().int().nonnegative(),
  cashSpent: z.number().int().nonnegative(),
  entitlementSpent: z.number().int().nonnegative().default(0),
  entitlementOrders: z.number().int().nonnegative().default(0),
  bonusGranted: z.number().int().nonnegative(),
  bonusSpent: z.number().int().nonnegative(),
  orderRefundedPoints: z.number().int().nonnegative(),
  orderRefundedCount: z.number().int().nonnegative(),
  disputePoints: z.number().int().nonnegative(),
  disputeCount: z.number().int().nonnegative(),
});
export type OwnlineAdminOverviewDaily = z.infer<typeof ownlineAdminOverviewDailySchema>;
export const ownlineAdminB2bFinanceSchema = z.object({
  recharged: z.number().int().nonnegative(),
  entitlementSpent: z.number().int().nonnegative(),
  entitlementOrders: z.number().int().nonnegative(),
  disputed: z.number().int().nonnegative(),
  walletBalance: z.number().int().nonnegative(),
});
export type OwnlineAdminB2bFinance = z.infer<typeof ownlineAdminB2bFinanceSchema>;
export const ownlineAdminFinanceSummarySchema = z.object({
  cashRecharged: z.object({
    totalPoints: z.number().int().nonnegative(),
    usdtPoints: z.number().int().nonnegative(),
    stripePoints: z.number().int().nonnegative(),
    stripeFeeMinor: z.number().int().nonnegative(),
    count: z.number().int().nonnegative(),
  }),
  cashSpent: z.object({
    points: z.number().int().nonnegative(),
    orders: z.number().int().nonnegative(),
  }),
  entitlementSpent: z.number().int().nonnegative().default(0),
  entitlementOrders: z.number().int().nonnegative().default(0),
  bonus: z.object({
    grantedPoints: z.number().int().nonnegative(),
    spentPoints: z.number().int().nonnegative(),
  }),
  orderRefunded: z.object({
    points: z.number().int().nonnegative(),
    count: z.number().int().nonnegative(),
  }),
  disputes: z.object({
    points: z.number().int().nonnegative(),
    count: z.number().int().nonnegative(),
    disabledUsers: z.number().int().nonnegative(),
  }),
});
export type OwnlineAdminFinanceSummary = z.infer<typeof ownlineAdminFinanceSummarySchema>;
export const ownlineAdminOrderKindMixSchema = z.object({
  RENT: z.number().int().nonnegative(),
  RENEW: z.number().int().nonnegative(),
  OTP: z.number().int().nonnegative(),
  HOLD_EXTEND: z.number().int().nonnegative(),
  SMS_PACK: z.number().int().nonnegative(),
});
export type OwnlineAdminOrderKindMix = z.infer<typeof ownlineAdminOrderKindMixSchema>;
export const ownlineAdminOverviewSeriesSchema = z.object({
  days: z.number().int().min(1).max(90),
  tz: z.string(),
  shopId: ownlineAdminShopFilterSchema.optional(),
  segment: ownlineAdminOverviewSegmentSchema.optional(),
  daily: z.array(ownlineAdminOverviewDailySchema),
  finance: ownlineAdminFinanceSummarySchema,
  b2bFinance: ownlineAdminB2bFinanceSchema.optional(),
  kinds: ownlineAdminOrderKindMixSchema,
});
export type OwnlineAdminOverviewSeries = z.infer<typeof ownlineAdminOverviewSeriesSchema>;
export const ownlineAdminOverviewSchema = z.object({
  today: z.object({
    rentals: z.number().int(),
    renewals: z.number().int(),
    packs: z.number().int(),
    points: z.number().int(),
    otp: z.number().int().nonnegative().optional(),
    holdExtends: z.number().int().nonnegative().optional(),
    cashSpent: z.number().int().nonnegative().optional(),
    entitlementSpent: z.number().int().nonnegative().optional(),
    entitlementOrders: z.number().int().nonnegative().optional(),
    bonusSpent: z.number().int().nonnegative().optional(),
    cashRecharged: z.number().int().nonnegative().optional(),
  }),
  numbers: z.record(ownlineNumberStatusSchema, z.number().int()),
  expiringSoon: z.number().int(), stockProcessing: z.number().int(), deliveryFailed: z.number().int(),
  recentOrders: z.array(ownlineAdminOrderSchema),
  tz: z.string().optional(),
  days: z.number().int().min(1).max(90).optional(),
  shopId: ownlineAdminShopFilterSchema.optional(),
  segment: ownlineAdminOverviewSegmentSchema.optional(),
  daily: z.array(ownlineAdminOverviewDailySchema).optional(),
  finance: ownlineAdminFinanceSummarySchema.optional(),
  b2bFinance: ownlineAdminB2bFinanceSchema.optional(),
  kinds: ownlineAdminOrderKindMixSchema.optional(),
  agentEcosystem: ownlineAdminAgentEcosystemSchema.optional(),
});
export type OwnlineAdminOverview = z.infer<typeof ownlineAdminOverviewSchema>;
export const ownlineAdminNumbersQuerySchema = ownlinePageQuerySchema.extend({
  status: ownlineNumberStatusSchema.optional(),
  upstreamHealth: z.enum(['ALL', 'ISSUE', 'HEALTHY', 'MISSING', 'OFFLINE', 'EXPIRED', 'CONFLICT']).optional(),
  shopId: ownlineAdminShopFilterSchema.optional(),
  leaseSource: z.enum(['ALL', 'PURCHASE', 'TEAM_ASSIGN']).optional(),
  search: z.string().trim().max(40).optional(),
});
export const ownlineAdminNumberSchema = z.object({
  id: uuid, number: ownlinePhoneSchema, area: ownlineAreaCodeSchema.nullable(), status: ownlineNumberStatusSchema,
  shop: z.string().nullable(), owner: z.object({ publicNo: z.string(), displayName: z.string() }).nullable(),
  leaseExpiresAt: timestamp.nullable(), releasedAt: timestamp.nullable(), relistAvailableAt: timestamp.nullable(),
  sourceMissing: z.boolean().optional(),
  resourceStatus: z.string().optional(),
  manualHold: z.boolean().optional(),
  holdReason: z.string().nullable().optional(),
  pcExpiresAt: timestamp.nullable().optional(),
  upstreamHealth: ownlineUpstreamHealthSchema.optional(),
  openIssueCount: z.number().int().nonnegative().optional(),
  leaseId: uuid.nullable().optional(),
  shopId: uuid.nullable().optional(),
  shopKind: ownlineAdminShopKindSchema.nullable().optional(),
  shopStatus: z.string().nullable().optional(),
  connectionId: uuid.optional(),
  listed: z.boolean().optional(),
  leaseSource: z.enum(['PURCHASE', 'TEAM_ASSIGN']).nullable().optional(),
  capabilityTier: duplexCapabilityCodeSchema.nullable().optional(),
  sipRevokedAt: timestamp.nullable().optional(),
  sipRevokePending: z.boolean().optional(),
});
export type OwnlineAdminNumber = z.infer<typeof ownlineAdminNumberSchema>;
export const ownlineAdminNumbersPageSchema = page(ownlineAdminNumberSchema);
/** POST /api/ownline/admin/numbers/:id/relist — only PENDING, only after OWNLINE_RESALE_COOLDOWN_DAYS (P8). */
export const ownlineReasonInputSchema = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export const ownlineOptionalReasonInputSchema = z.strictObject({ reason: z.string().trim().max(500).optional() });
/** POST /api/ownline/admin/numbers/:id/hold */
export const ownlineAdminNumberHoldInputSchema = z.strictObject({
  hold: z.boolean(),
  reason: z.string().trim().min(3).max(500),
});
export type OwnlineAdminNumberHoldInput = z.infer<typeof ownlineAdminNumberHoldInputSchema>;
/** POST /api/ownline/admin/numbers/:id/terminate-refund */
export const ownlineAdminTerminateRefundInputSchema = z.strictObject({
  reason: z.string().trim().min(3).max(500),
  refundMode: z.enum(['PRO_RATA', 'FULL', 'NONE']),
});
export type OwnlineAdminTerminateRefundInput = z.infer<typeof ownlineAdminTerminateRefundInputSchema>;
export const ownlineAdminTerminateRefundResultSchema = z.object({
  leaseId: uuid,
  numberId: uuid,
  refundPoints: z.number().int().nonnegative(),
  refundMode: z.enum(['PRO_RATA', 'FULL', 'NONE']),
  balanceAfter: z.number().int().nullable(),
  sipRevoked: z.boolean(),
});
export type OwnlineAdminTerminateRefundResult = z.infer<typeof ownlineAdminTerminateRefundResultSchema>;
/** POST /api/ownline/admin/numbers/:id/swap */
export const ownlineAdminSwapNumberInputSchema = z.strictObject({
  targetNumberId: uuid,
  reason: z.string().trim().min(3).max(500),
});
export type OwnlineAdminSwapNumberInput = z.infer<typeof ownlineAdminSwapNumberInputSchema>;
export const ownlineAdminSwapNumberResultSchema = z.object({
  oldLeaseId: uuid,
  newLeaseId: uuid,
  oldNumberId: uuid,
  newNumberId: uuid,
  newPhoneNumber: ownlinePhoneSchema,
  expiresAt: timestamp,
  holdUntil: timestamp,
  capabilityTier: duplexCapabilityCodeSchema.optional(),
});
export type OwnlineAdminSwapNumberResult = z.infer<typeof ownlineAdminSwapNumberResultSchema>;
/** POST /api/ownline/admin/numbers/:id/rehome */
export const ownlineAdminRehomeNumberInputSchema = z.strictObject({
  targetConnectionId: uuid,
  reason: z.string().trim().min(3).max(500),
});
export type OwnlineAdminRehomeNumberInput = z.infer<typeof ownlineAdminRehomeNumberInputSchema>;
export const ownlineAdminRehomeNumberResultSchema = z.object({
  numberId: uuid,
  previousConnectionId: uuid,
  targetConnectionId: uuid,
  resolvedConflicts: z.number().int().nonnegative(),
});
export type OwnlineAdminRehomeNumberResult = z.infer<typeof ownlineAdminRehomeNumberResultSchema>;
/** POST /api/ownline/admin/users/:id/status */
export const ownlineAdminUserStatusInputSchema = z.strictObject({
  status: z.enum(['ACTIVE', 'DISABLED']),
  reason: z.string().trim().min(3).max(500),
});
export type OwnlineAdminUserStatusInput = z.infer<typeof ownlineAdminUserStatusInputSchema>;
export const ownlineAdminUserStatusResultSchema = z.object({
  userId: uuid,
  status: z.enum(['ACTIVE', 'DISABLED']),
  revokedSessions: z.number().int().nonnegative(),
});
export type OwnlineAdminUserStatusResult = z.infer<typeof ownlineAdminUserStatusResultSchema>;
/** GET /api/ownline/admin/audit */
export const ownlineAdminAuditQuerySchema = ownlinePageQuerySchema.extend({
  action: z.string().trim().max(120).optional(),
  actorId: uuid.optional(),
  targetId: z.string().trim().max(120).optional(),
  targetType: z.string().trim().max(64).optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type OwnlineAdminAuditQuery = z.input<typeof ownlineAdminAuditQuerySchema>;
export const ownlineAdminAuditItemSchema = z.object({
  id: uuid,
  actorId: uuid,
  actorName: z.string().nullable(),
  actorEmail: z.string().nullable(),
  action: z.string(),
  targetId: z.string(),
  targetType: z.string().optional(),
  reason: z.string(),
  beforeData: z.unknown().nullable(),
  afterData: z.unknown().nullable(),
  createdAt: timestamp,
});
export type OwnlineAdminAuditItem = z.infer<typeof ownlineAdminAuditItemSchema>;
export const ownlineAdminAuditPageSchema = z.object({
  items: z.array(ownlineAdminAuditItemSchema),
  nextCursor: cursorSchema.nullable().optional(),
  pagination: paginationSchema.optional(),
  actions: z.array(z.string()).optional(),
});
export type OwnlineAdminAuditPage = z.infer<typeof ownlineAdminAuditPageSchema>;
export const ownlineAdminOrdersQuerySchema = ownlinePageQuerySchema.extend({
  search: z.string().trim().max(40).optional(),
  kind: ownlineOrderKindSchema.optional(),
  shopId: ownlineAdminShopFilterSchema.optional(),
});
export const ownlineAdminOrdersPageSchema = page(ownlineAdminOrderSchema);
export const ownlineAdminStockOrdersSchema = z.object({ items: z.array(ownlineStockOrderSchema.extend({ agent: z.string() })) });
export const ownlineAdminUserSchema = z.object({
  id: uuid, publicNo: z.string(), email: z.string(), displayName: z.string(), shopId: uuid.nullable(), shopName: z.string(),
  status: z.string(), balance: z.number().int(), leases: z.number().int(), createdAt: timestamp,
});
export const ownlineAdminUsersQuerySchema = ownlinePageQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  shopId: ownlineAdminShopFilterSchema.optional(),
});
export const ownlineAdminUsersPageSchema = page(ownlineAdminUserSchema);
/** POST /api/ownline/admin/users/:id/points-grant (Idempotency-Key) — positive bonus grant or negative clawback adjustment. */
export const ownlinePointsGrantInputSchema = z.strictObject({
  points: z.number().int().min(-100000).max(100000).refine(value => value !== 0, 'Points must be non-zero'),
  reason: z.string().trim().min(3).max(500),
});
export const ownlinePointsGrantResultSchema = z.object({ balance: z.number().int(), points: z.number().int() });
export const ownlineAdminShopsQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  kind: z.enum(['OFFICIAL', 'AGENT']).optional(),
});
export type OwnlineAdminShopsQuery = z.infer<typeof ownlineAdminShopsQuerySchema>;
export const ownlineAdminShopSchema = z.object({
  id: uuid, slug: z.string().nullable(), kind: z.enum(['OFFICIAL', 'AGENT']), status: z.enum(['ACTIVE', 'SUSPENDED']),
  agent: z.string(), name: z.string().nullable(), available: z.number().int(), createdAt: timestamp,
  shopHost: z.string().nullable().optional(),
  primaryHost: z.string().nullable().optional(),
  connectionId: uuid.optional(),
  availableCount: z.number().int().nonnegative().optional(),
  leasedCount: z.number().int().nonnegative().optional(),
  heldCount: z.number().int().nonnegative().optional(),
  buyerCount: z.number().int().nonnegative().optional(),
  domainCount: z.number().int().nonnegative().optional(),
  connectionStatus: z.string().nullable().optional(),
  connectionProblem: z.string().nullable().optional(),
  openIssueCount: z.number().int().nonnegative().optional(),
  paymentEnabled: z.boolean().optional(),
});
export type OwnlineAdminShop = z.infer<typeof ownlineAdminShopSchema>;
export const ownlineAdminShopsSchema = z.object({ items: z.array(ownlineAdminShopSchema), agents: z.array(z.object({ id: uuid, name: z.string(), hasShop: z.boolean() })) });
export const ownlineAdminShopSummarySchema = z.object({
  shop: ownlineAdminShopSchema.extend({
    agentId: uuid,
    suspendedAt: timestamp.nullable(),
    intro: z.string().nullable(),
    contact: z.string().nullable(),
    theme: z.string().nullable(),
  }),
  domains: z.array(z.object({
    id: uuid,
    hostname: z.string(),
    status: z.enum(['PENDING', 'VERIFIED', 'ACTIVE', 'REDIRECTING', 'DISABLED']),
    isPrimary: z.boolean(),
    redirectUntil: timestamp.nullable(),
    createdAt: timestamp,
  })),
  connection: z.object({
    id: uuid,
    externalAccountId: z.string(),
    status: z.string(),
    authStatus: z.string(),
    problem: z.string().nullable(),
    lastSyncedAt: timestamp.nullable(),
    refreshExpiresAt: timestamp.nullable(),
    pollingPausedAt: timestamp.nullable(),
    pollingPauseReason: z.string().nullable(),
    openIssueCount: z.number().int().nonnegative(),
    openIssues: z.array(z.object({
      numberId: uuid,
      phoneNumber: z.string(),
      kind: z.string(),
      lastSeenAt: timestamp,
      leaseStatus: z.string().nullable(),
    })),
  }).nullable(),
  numbers: z.object({
    total: z.number().int().nonnegative(),
    AVAILABLE: z.number().int().nonnegative(),
    LOCKED: z.number().int().nonnegative(),
    LEASED: z.number().int().nonnegative(),
    HELD: z.number().int().nonnegative(),
    PENDING: z.number().int().nonnegative(),
    UNAVAILABLE: z.number().int().nonnegative(),
  }),
  buyers: z.object({
    total: z.number().int().nonnegative(),
    activeLeases: z.number().int().nonnegative(),
  }),
  orders: z.object({
    count7d: z.number().int().nonnegative(),
    spend7d: z.number().int().nonnegative(),
    count30d: z.number().int().nonnegative(),
    spend30d: z.number().int().nonnegative(),
  }),
  payment: z.object({
    status: z.enum(['NONE', 'PENDING', 'ACTIVE', 'REJECTED', 'DISABLED', 'OFFICIAL']),
    appliedAt: timestamp.nullable(),
    reviewedAt: timestamp.nullable(),
    reviewReason: z.string().nullable(),
  }),
});
export type OwnlineAdminShopSummary = z.infer<typeof ownlineAdminShopSummarySchema>;
/** POST /api/ownline/admin/shops ; POST /api/ownline/admin/shops/:id/suspend { reason } */
export const ownlineOpenShopInputSchema = z.strictObject({
  agentId: uuid, kind: z.enum(['OFFICIAL', 'AGENT']), slug: ownlineShopSlugSchema.optional(), profile: ownlineShopProfileInputSchema.optional(), reason: z.string().trim().min(3).max(500),
});
export type OwnlineOpenShopInput = z.infer<typeof ownlineOpenShopInputSchema>;
/** POST /api/ownline/admin/shops/:id/official { reason } — make this shop the official one (the previous one becomes AGENT). */
/** GET /api/ownline/admin/plan-durations ; PATCH /api/ownline/admin/plan-durations/:days { enabled } */
export const ownlinePlanDurationSchema = z.object({ days: ownlinePlanDaysSchema, enabled: z.boolean() });
export const ownlinePlanDurationsSchema = z.object({ items: z.array(ownlinePlanDurationSchema) });
export const ownlinePlanDurationInputSchema = z.strictObject({ enabled: z.boolean() });

/** GET /api/ownline/admin/official-pricing and both pricing updates. */
export const ownlineAdminOfficialPricingSchema = z.object({
  shopId: uuid,
  plans: z.array(ownlineAgentPlanSchema),
  termPricing: ownlineTermPricingInputSchema.extend({ version: z.number().int().positive() }).nullable(),
  holdPlans: z.array(ownlineAgentPlanSchema),
  durations: z.array(ownlinePlanDurationSchema),
});
export type OwnlineAdminOfficialPricing = z.infer<typeof ownlineAdminOfficialPricingSchema>;
export const ownlineAdminOfficialPlanInputSchema = ownlineAgentPlanInputSchema.extend({ shopId: uuid.optional() });
export const ownlineAdminOfficialTermPricingInputSchema = ownlineTermPricingInputSchema.extend({ shopId: uuid.optional() })
  .refine(({ minListDays, tiers }) => tiers.at(-1)?.maxDays === 30 && tiers[0]!.maxDays >= minListDays &&
    tiers.every((tier, index) => index === 0 || tier.maxDays > tiers[index - 1]!.maxDays), {
    path: ['tiers'], message: 'Tiers must increase from the minimum listing duration through 30 days',
  });

export const ownlineDeliveryOutcomeSchema = z.enum(['DELIVERED', 'NO_LEASE', 'RETRYING', 'FAILED']);
export const ownlineAdminDeliverySchema = z.object({
  provider: z.string(), externalMessageId: z.string(), number: ownlinePhoneSchema, outcome: ownlineDeliveryOutcomeSchema,
  buyer: z.string().nullable(), occurredAt: timestamp, attempts: z.number().int(), lastError: z.string().nullable(),
  retryable: z.boolean().optional(),
});
export const ownlineAdminDeliveriesQuerySchema = ownlinePageQuerySchema.extend({
  outcome: ownlineDeliveryOutcomeSchema.optional(),
  search: z.string().trim().max(120).optional(),
});
export const ownlineAdminDeliveriesPageSchema = page(ownlineAdminDeliverySchema);

// ---------------------------------------------------------------- PinClode receive webhooks (admin)
export const ownlinePcWebhookSchema = z.object({
  connectionId: uuid, agentName: z.string().nullable(), subject: z.string(), authStatus: z.string(),
  configured: z.boolean(), secretSet: z.boolean(), enabled: z.boolean(), callbackUrl: z.string().nullable(),
  lastEventAt: timestamp.nullable(), lastTestAt: timestamp.nullable(),
  lastRejectedAt: timestamp.nullable(), lastRejectedReason: z.string().nullable(),
});
export type OwnlinePcWebhook = z.infer<typeof ownlinePcWebhookSchema>;
/** PinClode application-level receive webhook (one URL + secret for the app); status is kept since the API started. */
export const ownlinePcAppWebhookSchema = z.object({
  callbackUrl: z.string(), secretConfigured: z.boolean(),
  lastEventAt: timestamp.nullable(), lastTestAt: timestamp.nullable(),
  lastRejectedAt: timestamp.nullable(), lastRejectedReason: z.string().nullable(), lastUnmatchedAt: timestamp.nullable(),
});
export type OwnlinePcAppWebhook = z.infer<typeof ownlinePcAppWebhookSchema>;
export const ownlinePcWebhooksSchema = z.object({
  items: z.array(ownlinePcWebhookSchema), publicBaseUrl: z.string().nullable(), keyConfigured: z.boolean(), app: ownlinePcAppWebhookSchema,
});
/** An agent's own connection; `item` is null until the agent has authorized PinClode. */
export const ownlineAgentPcWebhookSchema = z.object({
  item: ownlinePcWebhookSchema.nullable(), publicBaseUrl: z.string().nullable(), keyConfigured: z.boolean(), app: ownlinePcAppWebhookSchema,
});
export type OwnlineAgentPcWebhook = z.infer<typeof ownlineAgentPcWebhookSchema>;
/** The signing secret PinClode shows once when the receive webhook is created. */
export const ownlinePcWebhookSecretInputSchema = z.strictObject({ secret: z.string().trim().min(8).max(512) });
/** A manually configured receive endpoint; null restores the generated address. */
export const ownlinePcWebhookCallbackInputSchema = z.strictObject({
  callbackUrl: z.string().trim().max(2048).nullable(),
}).superRefine(({ callbackUrl }, context) => {
  if (callbackUrl === null) return;
  try {
    const url = new URL(callbackUrl);
    if (/^https?:\/\//i.test(callbackUrl) && !url.username && !url.password && !url.hash) return;
  } catch { /* Invalid absolute URL. */ }
  context.addIssue({ code: 'custom', path: ['callbackUrl'], message: 'Enter an absolute HTTP or HTTPS URL without credentials or a fragment' });
});

// ---------------------------------------------------------------- one-click number purchase (agent workbench)
/**
 * PinClode「一键买号托管」proxied for an agent (or the official shop) with its own PinClode connection. PinClode charges
 * that account's balance and delivers the numbers into it; OwnLine stores nothing and only syncs the delivered numbers
 * into the shop's stock. Amounts are PinClode micro-units (1 USDT = 1,000,000). Renewal is the account owner's choice
 * on PinClode and is not managed here.
 */
const micro = z.number().int().nonnegative();
export const ownlinePurchasePlanSchema = z.object({
  planId: z.string(), planName: z.string(), currency: z.string(),
  activationUnitMicro: micro, firstMonthHostingUnitMicro: micro,
});
export type OwnlinePurchasePlan = z.infer<typeof ownlinePurchasePlanSchema>;
/** GET /api/ownline/agent/number-purchases/plans */
export const ownlinePurchasePlansSchema = z.object({ plans: z.array(ownlinePurchasePlanSchema) });
/** POST /api/ownline/agent/number-purchases/quotes */
export const ownlinePurchaseQuoteInputSchema = z.strictObject({ planId: z.string().trim().min(1).max(64), quantity: z.number().int().min(1).max(100) });
export type OwnlinePurchaseQuoteInput = z.infer<typeof ownlinePurchaseQuoteInputSchema>;
export const ownlinePurchaseQuoteSchema = z.object({
  quoteId: z.string(), planId: z.string(), quantity: z.number().int(), currency: z.string(),
  activationMicro: micro, firstMonthHostingMicro: micro, totalMicro: micro,
  maxQuantity: z.number().int().nonnegative(), balanceSufficient: z.boolean(), checkoutAllowed: z.boolean(),
  blockingReasons: z.array(z.string()), expiresAt: z.string(),
});
export type OwnlinePurchaseQuote = z.infer<typeof ownlinePurchaseQuoteSchema>;
/** POST /api/ownline/agent/number-purchases/orders (Idempotency-Key header held by the caller across retries) */
export const ownlinePurchaseOrderInputSchema = z.strictObject({ quoteId: z.string().trim().min(1).max(120) });
export type OwnlinePurchaseOrderInput = z.infer<typeof ownlinePurchaseOrderInputSchema>;
export const ownlinePurchaseItemStatusSchema = z.string();
export const ownlinePurchaseItemSchema = z.object({
  itemId: z.string(), sequence: z.number().int(), status: ownlinePurchaseItemStatusSchema,
  numberId: z.number().int().nullable().optional(), phoneNumber: z.string().nullable().optional(),
  nextBillingOn: z.string().nullable().optional(), autoRenew: z.boolean().nullable().optional(),
});
export const ownlinePurchaseOrderSchema = z.object({
  orderId: z.string(), status: z.string(), planId: z.string(), quantity: z.number().int(), deliveredCount: z.number().int(),
  currency: z.string().optional(),
  initialFees: z.object({ totalMicro: micro, paidMicro: micro, heldMicro: micro, releasedMicro: micro }).optional(),
  items: z.array(ownlinePurchaseItemSchema).optional(),
  createdAt: z.string(),
});
export type OwnlinePurchaseOrder = z.infer<typeof ownlinePurchaseOrderSchema>;
/** GET /api/ownline/agent/number-purchases/orders?cursor= */
export const ownlinePurchaseOrdersSchema = z.object({ items: z.array(ownlinePurchaseOrderSchema), nextCursor: z.string().nullable() });
export type OwnlinePurchaseOrders = z.infer<typeof ownlinePurchaseOrdersSchema>;

export const ownlinePublicStatusSchema = z.object({
  online: z.boolean(),
  updatedAt: z.string(),
  lastSyncedAt: z.string().nullable(),
  latestMessageAt: z.string().nullable(),
  timeZone: z.string(),
  activeNumbers: z.number().int().nonnegative(),
  totals: z.object({
    lastHour: z.number().int().nonnegative(),
    today: z.number().int().nonnegative(),
    last24h: z.number().int().nonnegative(),
    last7d: z.number().int().nonnegative(),
    last30d: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }),
  hourly: z.array(z.object({ hour: z.string(), count: z.number().int().nonnegative() })),
  daily: z.array(z.object({ day: z.string(), count: z.number().int().nonnegative() })),
  topServices: z.array(z.object({ name: z.string(), slug: z.string().nullable(), count: z.number().int().positive() })),
  recent: z.array(z.object({
    id: z.string(),
    service: z.string().nullable(),
    area: z.string(),
    hasCode: z.boolean(),
    receivedAt: z.string(),
  })),
});
export type OwnlinePublicStatus = z.infer<typeof ownlinePublicStatusSchema>;

// ---------------------------------------------------------------- response envelopes
export const ownlineResponses = {
  purchasePlans: data(ownlinePurchasePlansSchema), purchaseQuote: data(ownlinePurchaseQuoteSchema),
  purchaseOrder: data(ownlinePurchaseOrderSchema), purchaseOrders: data(ownlinePurchaseOrdersSchema),
  pcWebhooks: data(ownlinePcWebhooksSchema), agentPcWebhook: data(ownlineAgentPcWebhookSchema),
  account: data(accountSchema), accountProfile: data(accountSchema),
  catalogSummary: data(ownlineCatalogSummarySchema), areas: data(ownlineAreasSchema), numbers: data(ownlineNumbersPageSchema), tierStock: data(ownlineTierStockSchema), pick: data(ownlinePickSchema),
  publicStatus: data(ownlinePublicStatusSchema),
  numberOffer: data(ownlineNumberOfferSchema), hold: data(ownlineHoldSchema), currentHold: data(ownlineHoldSchema.nullable()),
  holdRelease: data(ownlineHoldReleaseSchema), order: data(ownlineOrderSchema), orders: data(ownlineOrdersPageSchema),
  leases: data(ownlineLeasesSchema), leaseDetail: data(ownlineLeaseDetailSchema), messages: data(ownlineMessagesPageSchema),
  inbox: data(z.array(ownlineInboxMessageSchema)), inboxDaily: data(ownlineInboxDailySchema),
  markRead: data(ownlineMarkReadResultSchema), renewalOptions: data(ownlineRenewalOptionsSchema), packs: data(ownlinePacksSchema),
  rechargeOverview: data(ownlineRechargeOverviewSchema), rechargeOrder: data(ownlineRechargeOrderSchema), otpCheckout: data(ownlineOtpCheckoutSchema),
  rechargeRecords: ownlineRechargeRecordsSchema, adminRecharges: ownlineAdminRechargesSchema,
  points: data(ownlinePointsSchema), stockOrder: data(ownlineStockOrderSchema), stockOrders: data(ownlineStockOrdersSchema),
  agentNumbers: data(ownlineAgentNumbersSchema), agentNumbersSummary: data(ownlineAgentNumbersSummaryResponseSchema), agentShop: data(ownlineAgentShopSchema), shopShowcase: data(ownlineShopShowcaseSchema),
  adminOverview: data(ownlineAdminOverviewSchema), adminOverviewSeries: data(ownlineAdminOverviewSeriesSchema), adminNumbers: data(ownlineAdminNumbersPageSchema), adminNumber: data(ownlineAdminNumberSchema),
  adminOrders: data(ownlineAdminOrdersPageSchema), adminStockOrders: data(ownlineAdminStockOrdersSchema), adminUsers: data(ownlineAdminUsersPageSchema),
  pointsGrant: data(ownlinePointsGrantResultSchema), adminShops: data(ownlineAdminShopsSchema), adminShop: data(ownlineAdminShopSchema), adminShopSummary: data(ownlineAdminShopSummarySchema),
  adminDeliveries: data(ownlineAdminDeliveriesPageSchema),
  site: data(ownlineSiteSchema), agentPlans: data(ownlineAgentPlansSchema), agentTermPricing: data(ownlineTermPricingSchema), agentRevenue: data(ownlineAgentRevenueSchema), agentBuyers: data(ownlineAgentBuyersSchema),
  agentPoints: data(ownlineAgentPointsResultSchema), agentDomains: data(ownlineAgentDomainsSchema), agentDomain: data(ownlineAgentDomainSchema),
  planDurations: data(ownlinePlanDurationsSchema),
  adminOfficialPricing: data(ownlineAdminOfficialPricingSchema),
  holdOptions: data(ownlineHoldOptionsSchema), forwardTargets: data(ownlineForwardTargetsSchema),
  forwardTarget: data(ownlineForwardTargetSchema), forwardCreate: data(ownlineForwardCreateSchema), forwardJobs: data(ownlineForwardJobsSchema),
  forwardTest: data(ownlineForwardTestSchema),
} as const;

// Official buyer web & app analytics. Dates are inclusive calendar dates in the chosen timezone (default Asia/Shanghai).
const analyticsDay = z.iso.date().refine(day => !day.startsWith('0000'));
export const analyticsTzSchema = z.enum(['Asia/Shanghai', 'UTC']).default('Asia/Shanghai');
export type AnalyticsTz = z.output<typeof analyticsTzSchema>;
function todayInTz(tz: AnalyticsTz): string {
  const shift = tz === 'Asia/Shanghai' ? 8 * 3600000 : 0;
  return new Date(Date.now() + shift).toISOString().slice(0, 10);
}
export const ownlineAnalyticsQuerySchema = z.strictObject({
  from: analyticsDay.optional(), to: analyticsDay.optional(),
  interval: z.enum(['day', 'week']).default('day'), source: z.string().trim().min(1).max(255).optional(),
  /** Drop admin, demo, configured test emails (and dev/emulator installs for app). Default exclude. */
  internal: z.enum(['exclude', 'include']).default('exclude'),
  tz: analyticsTzSchema,
}).transform(query => {
  const to = query.to ?? todayInTz(query.tz);
  const from = query.from ?? new Date(Math.max(Date.parse('0001-01-01'), Date.parse(to) - 6 * 86400000)).toISOString().slice(0, 10);
  return { ...query, from, to };
}).refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < 90 * 86400000,
  { message: 'Select up to 90 consecutive calendar days', path: ['from'] });
export type OwnlineAnalyticsQuery = z.input<typeof ownlineAnalyticsQuerySchema>;

const analyticsCount = z.number().int().nonnegative();
const analyticsSeconds = z.number().nonnegative();
const analyticsFunnel = z.array(z.object({
  step: z.enum(['visit', 'pick', 'number_view', 'number_hold', 'auth', 'recharge_paid', 'rent_success', 'first_sms', 'renew', 'trial_claim', 'later_paid']),
  people: analyticsCount, conversion: z.number().min(0).max(1).nullable(),
}));
export const ownlineAnalyticsReportSchema = z.object({
  from: analyticsDay, to: analyticsDay, interval: z.enum(['day', 'week']),
  availableSources: z.array(z.string()),
  funnel: analyticsFunnel, trialFunnel: analyticsFunnel,
  periods: z.array(z.object({
    start: analyticsDay,
    /** Web only: visitors in this period who completed a rental in the same period. */
    visitorsWhoRented: analyticsCount.optional(),
    funnel: analyticsFunnel, trialFunnel: analyticsFunnel,
  })),
  sources: z.array(z.object({ source: z.string(), medium: z.string().nullable(), campaign: z.string().nullable(),
    invite: z.string().nullable(), shopHost: z.string().nullable(),
    visitors: analyticsCount, signups: analyticsCount, firstOrders: analyticsCount, rechargeAmount: analyticsCount })),
  trial: z.object({ claims: analyticsCount, laterPaid: analyticsCount }),
  gifts: z.array(z.object({ batchId: z.string(), batchName: z.string().nullable(), redemptions: analyticsCount, spend: analyticsCount, cashSpend: analyticsCount })),
  invitations: z.object({ shares: analyticsCount, signups: analyticsCount, spend: analyticsCount, cashSpend: analyticsCount }),
  firstSms: z.object({ p50Seconds: analyticsSeconds.nullable(), p90Seconds: analyticsSeconds.nullable(),
    underMinute: analyticsCount, oneToTenMinutes: analyticsCount, overTenMinutes: analyticsCount }),
  failures: z.array(z.object({ event: z.enum(['number_hold', 'rent_fail']), reason: z.string(), count: analyticsCount })),
  /** Web only: visitors whose only event in the range was one page view (bounces, link previews, crawlers). */
  singleView: analyticsCount.optional(),
  /** Web only: internal people left out of every number on the page (0 when internal=include). */
  internalExcluded: analyticsCount.optional(),
});
export type OwnlineAnalyticsReportData = z.infer<typeof ownlineAnalyticsReportSchema>;

const analyticsFunnelStep = z.enum(['visit', 'pick', 'number_view', 'number_hold', 'auth', 'recharge_paid', 'rent_success', 'first_sms', 'renew']);
/** Drill-down behind one core-funnel step: who reached it, or who reached it and went no further. */
export const ownlineAnalyticsPeopleQuerySchema = z.strictObject({
  from: analyticsDay.optional(), to: analyticsDay.optional(), source: z.string().trim().min(1).max(255).optional(),
  internal: z.enum(['exclude', 'include']).default('exclude'),
  tz: analyticsTzSchema,
  step: analyticsFunnelStep, mode: z.enum(['stopped', 'reached']).default('stopped'),
}).transform(query => {
  const to = query.to ?? todayInTz(query.tz);
  const from = query.from ?? new Date(Date.parse(to) - 6 * 86400000).toISOString().slice(0, 10);
  return { ...query, from, to };
}).refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < 90 * 86400000,
  { message: 'Select up to 90 consecutive calendar days', path: ['from'] });
export type OwnlineAnalyticsPeopleQuery = z.input<typeof ownlineAnalyticsPeopleQuerySchema>;
/** 2026-12-03: admin-only place and network of a visitor IP (DB-IP Lite); `hosting` = cloud/VPN/crawler network. */
export const ownlineIpGeoSchema = z.object({
  country: z.string().nullable(), region: z.string().nullable(), city: z.string().nullable(),
  asn: z.number().int().nullable(), org: z.string().nullable(), hosting: z.boolean(),
});
export const ownlineAnalyticsPeopleSchema = z.object({
  total: analyticsCount,
  people: z.array(z.object({
    person: z.string(), kind: z.enum(['account', 'browser']), email: z.string().nullable(), internal: z.boolean(),
    source: z.string(), device: z.string().nullable(), country: z.string().nullable(), referrer: z.string().nullable(),
    firstSeen: z.string(), lastSeen: z.string(), events: analyticsCount, pages: analyticsCount,
    furthest: analyticsFunnelStep, landing: z.string().nullable(), exitPage: z.string().nullable(),
    ip: z.string().nullable().optional(), ipCount: analyticsCount.optional(), geo: ownlineIpGeoSchema.nullable().optional(),
  })),
});
export type OwnlineAnalyticsPeople = z.infer<typeof ownlineAnalyticsPeopleSchema>;
export const ownlineAnalyticsTimelineQuerySchema = z.strictObject({
  person: z.string().trim().min(1).max(64), from: analyticsDay, to: analyticsDay, tz: analyticsTzSchema,
});
export const ownlineAnalyticsTimelineSchema = z.object({
  events: z.array(z.object({ at: z.string(), event: z.string(), page: z.string().nullable(), kind: z.string().nullable(),
    referrer: z.string().nullable(), device: z.string().nullable(), props: z.record(z.string(), z.unknown()),
    ip: z.string().nullable().optional(), country: z.string().nullable().optional(), geo: ownlineIpGeoSchema.nullable().optional() })),
  truncated: z.boolean(),
});
export type OwnlineAnalyticsTimeline = z.infer<typeof ownlineAnalyticsTimelineSchema>;

/**
 * OwnLine / NoonPing Android app events (migration 076/084, channel 'app'). The app batches events and posts them to
 * `/ownline/events/app`; the server fills the account from the session. Props carry codes and numbers only — never a
 * phone number, verification code, message text, or email (strings are short tokens). Adding an event here needs no migration.
 */
export const ownlineAppEventNames = [
  // lifecycle
  'app_install', 'app_open', 'app_background', 'screen_view', 'app_error',
  // sign-in
  'auth_submit', 'auth_fail',
  // getting a number & top-up
  'pack_swipe', 'pack_open', 'pack_fail', 'pick_hold', 'pick_area_filter', 'topup_prompt',
  'topup_method_select', 'topup_min_blocked', 'topup_submit', 'topup_external_open', 'topup_resume_check', 'topup_fail', 'topup_cancel',
  // renewing & quota
  'renew_submit', 'renew_fail', 'quota_refresh',
  // using a number
  'wait_start', 'code_arrive', 'code_copy', 'number_copy', 'number_detail_open',
  // notifications & permissions
  'notify_shown', 'notify_missed', 'permission_prompt',
  // card faces and preferences
  'face_set', 'theme_set', 'lang_set',
  // growth and support
  'invite_share', 'feedback_send', 'update_prompt', 'update_start', 'update_fail',
] as const;
export type OwnlineAppEventName = typeof ownlineAppEventNames[number];
export const ownlineAppScreens = ['login', 'inbox', 'numbers', 'packs', 'me', 'pick', 'topup', 'wallet', 'orders',
  'invite', 'gallery', 'skin', 'renew', 'messages', 'trial', 'gift', 'feedback', 'update'] as const;
const appPropKey = z.string().regex(/^[a-z][a-z0-9_]{0,23}$/);
const appPropValue = z.union([z.string().max(40).regex(/^[A-Za-z0-9_.:+\-]*$/), z.number().finite(), z.boolean(), z.null()]);
export const ownlineAppAnalyticsEventSchema = z.strictObject({
  event: z.enum(ownlineAppEventNames),
  session_id: uuid,
  /** Milliseconds between the event and the upload (the server dates it; phone clocks are not trusted). */
  ago_ms: z.number().int().min(0).max(3 * 86400000),
  props: z.record(appPropKey, appPropValue).refine(props => Object.keys(props).length <= 12, 'Too many props').default({}),
});
export type OwnlineAppAnalyticsEvent = z.infer<typeof ownlineAppAnalyticsEventSchema>;
export const ownlineAppAnalyticsBatchSchema = z.strictObject({
  install_id: uuid,
  app_version: z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}(\+\d{1,6})?$/),
  platform: z.enum(['android', 'ios']),
  /** Phone maker, lowercase (realme, xiaomi…), for per-brand notification delivery. */
  device: z.string().regex(/^[a-z0-9_-]{1,20}$/).nullish(),
  lang: z.enum(['zh', 'en']).nullish(),
  events: z.array(ownlineAppAnalyticsEventSchema).min(1).max(50),
});
export type OwnlineAppAnalyticsBatch = z.infer<typeof ownlineAppAnalyticsBatchSchema>;

export const ownlineAppFunnelStepSchema = z.enum(['install', 'signed_in', 'shop_view', 'got_number', 'wait_start', 'first_code', 'code_copy']);
export type OwnlineAppFunnelStep = z.infer<typeof ownlineAppFunnelStepSchema>;
const appFunnel = z.array(z.object({
  step: ownlineAppFunnelStepSchema,
  people: analyticsCount, conversion: z.number().min(0).max(1).nullable(),
}));
const deliveryCounts = z.object({ shown: analyticsCount, missed: analyticsCount, rate: z.number().min(0).max(1).nullable() });
export const ownlineAppAnalyticsReportSchema = z.object({
  from: analyticsDay, to: analyticsDay, interval: z.enum(['day', 'week']),
  overview: z.object({
    installs: analyticsCount, activeInstalls: analyticsCount, activeUsers: analyticsCount, sessions: analyticsCount,
    medianSessionSeconds: analyticsSeconds.nullable(), signups: analyticsCount,
  }),
  periods: z.array(z.object({ start: analyticsDay, installs: analyticsCount, activeInstalls: analyticsCount,
    activeUsers: analyticsCount, sessions: analyticsCount })),
  /** Installs first seen in the range, followed to the end of the range. */
  funnel: appFunnel,
  /** NoonPing bidirectional activation funnel (when present). */
  duplexFunnel: z.array(duplexFunnelItemSchema).optional(),
  /** Of those installs, how many opened the app again on day 1 / day 7, among those old enough to have one. */
  retention: z.object({ d1: analyticsCount, d1Eligible: analyticsCount, d7: analyticsCount, d7Eligible: analyticsCount }),
  screens: z.array(z.object({ screen: z.string(), views: analyticsCount, installs: analyticsCount })),
  packs: z.array(z.object({ tier: z.string(), swipes: analyticsCount, opens: analyticsCount, fails: analyticsCount })),
  faces: z.array(z.object({ face: z.string(), opened: analyticsCount, firstTime: analyticsCount, chosen: analyticsCount })),
  notifications: deliveryCounts.extend({
    p50DelaySeconds: analyticsSeconds.nullable(), p90DelaySeconds: analyticsSeconds.nullable(),
    batteryExempt: deliveryCounts, notExempt: deliveryCounts, notifyOffInstalls: analyticsCount,
    byMaker: z.array(deliveryCounts.extend({ maker: z.string() })),
  }),
  versions: z.array(z.object({ version: z.string(), installs: analyticsCount })),
  makers: z.array(z.object({ maker: z.string(), installs: analyticsCount })),
  preferences: z.object({ dark: analyticsCount, light: analyticsCount, zh: analyticsCount, en: analyticsCount }),
  failures: z.array(z.object({ event: z.string(), reason: z.string(), count: analyticsCount })),
  errors: z.array(z.object({ kind: z.string(), count: analyticsCount, installs: analyticsCount })),
  internalExcluded: analyticsCount.optional(),
});
export type OwnlineAppAnalyticsReportData = z.infer<typeof ownlineAppAnalyticsReportSchema>;

export const ownlineAppAnalyticsPeopleQuerySchema = z.strictObject({
  from: analyticsDay.optional(), to: analyticsDay.optional(),
  internal: z.enum(['exclude', 'include']).default('exclude'),
  tz: analyticsTzSchema,
  step: ownlineAppFunnelStepSchema, mode: z.enum(['stopped', 'reached']).default('stopped'),
}).transform(query => {
  const to = query.to ?? todayInTz(query.tz);
  const from = query.from ?? new Date(Date.parse(to) - 6 * 86400000).toISOString().slice(0, 10);
  return { ...query, from, to };
}).refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < 90 * 86400000,
  { message: 'Select up to 90 consecutive calendar days', path: ['from'] });
export type OwnlineAppAnalyticsPeopleQuery = z.input<typeof ownlineAppAnalyticsPeopleQuerySchema>;
export const ownlineAppAnalyticsPeopleSchema = z.object({
  total: analyticsCount,
  people: z.array(z.object({
    installId: z.string(), userId: z.string().nullable(), publicNo: z.string().nullable(), email: z.string().nullable(),
    internal: z.boolean(), version: z.string().nullable(), maker: z.string().nullable(), lang: z.string().nullable(),
    notifyOn: z.boolean().nullable(), batteryExempt: z.boolean().nullable(),
    firstSeen: z.string(), lastSeen: z.string(), sessions: analyticsCount, events: analyticsCount,
    furthest: ownlineAppFunnelStepSchema, screens: z.array(z.string()),
    ip: z.string().nullable().optional(), country: z.string().nullable().optional(), geo: ownlineIpGeoSchema.nullable().optional(),
  })),
});
export type OwnlineAppAnalyticsPeople = z.infer<typeof ownlineAppAnalyticsPeopleSchema>;
export const ownlineAppAnalyticsTimelineQuerySchema = z.strictObject({
  installId: uuid, from: analyticsDay, to: analyticsDay, tz: analyticsTzSchema,
});

// Admin User 360° Insights, Cohort Retention, Number Utilization & OTP Performance
export const ownlineAdminInsightsUsersQuerySchema = z.strictObject({
  search: z.string().trim().max(120).optional(),
  segment: z.enum([
    'all', 'ALL', 'RETAIL', 'TEAM_MEMBER',
    'active_lease', 'zero_sms_lease', 'trial_unpaid', 'has_balance', 'active_7d', 'has_app', 'expiring_soon', 'disabled',
  ]).default('all'),
  accountSegment: z.enum(['ALL', 'RETAIL', 'TEAM_MEMBER']).optional(),
  sort: z.enum(['last_active', 'spend', 'joined', 'leases', 'sms']).default('last_active'),
  internal: z.enum(['exclude', 'include']).default('exclude'),
  shopId: ownlineAdminShopFilterSchema.optional(),
  tz: analyticsTzSchema,
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
});
export type OwnlineAdminInsightsUsersQuery = z.input<typeof ownlineAdminInsightsUsersQuerySchema>;

export const ownlineAdminInsightsUserItemSchema = z.object({
  id: z.string(), publicNo: z.string(), email: z.string(), displayName: z.string(), status: z.string(),
  accountStatus: z.string().optional(),
  shopId: z.string().nullable(), shopName: z.string(), internal: z.boolean(), createdAt: z.string(),
  isTeamMember: z.boolean().default(false), teamName: z.string().nullable().default(null),
  balance: z.number().int(), bonusBalance: z.number().int(), cashRecharged: z.number().int(), totalSpend: z.number().int(),
  activeLeases: analyticsCount, totalLeases: analyticsCount, usedLeases: analyticsCount,
  smsTotal: analyticsCount, codeTotal: analyticsCount, renewals: analyticsCount, otpOrders: analyticsCount,
  outboundTotal: analyticsCount.optional(), outboundFailed: analyticsCount.optional(),
  trialClaimed: z.boolean(), channels: z.enum(['web', 'app', 'both', 'none']),
  appVersion: z.string().nullable(), appMaker: z.string().nullable(), notifyOn: z.boolean().nullable(),
  activeDays7d: analyticsCount, activeDays30d: analyticsCount,
  lastActiveAt: z.string().nullable(), lastActiveChannel: z.enum(['web', 'app']).nullable(),
  source: z.string().nullable(),
});
export type OwnlineAdminInsightsUserItem = z.infer<typeof ownlineAdminInsightsUserItemSchema>;

export const ownlineAdminInsightsUsersSchema = z.object({
  summary: z.object({
    totalUsers: analyticsCount, active7dUsers: analyticsCount, usersWithActiveLease: analyticsCount,
    paidUsers: analyticsCount, appUsers: analyticsCount, totalBalance: z.number().int(),
    totalCashRecharged: z.number().int(), totalSpend: z.number().int(),
  }),
  total: analyticsCount,
  items: z.array(ownlineAdminInsightsUserItemSchema),
});
export type OwnlineAdminInsightsUsers = z.infer<typeof ownlineAdminInsightsUsersSchema>;

export const ownlineAdminUserDetailSchema = z.object({
  user: ownlineAdminInsightsUserItemSchema.extend({
    batteryExempt: z.boolean().nullable(),
    lastIp: z.string().nullable(), lastCountry: z.string().nullable(), lastGeo: ownlineIpGeoSchema.nullable(),
  }),
  dailyActivity: z.array(z.object({
    day: analyticsDay, web: z.boolean(), app: z.boolean(), sms: analyticsCount, orders: analyticsCount,
  })),
  leases: z.array(z.object({
    id: z.string(), numberId: z.string().optional(), number: z.string(), area: z.string().nullable(), status: z.string(), isTrial: z.boolean(),
    startedAt: z.string(), expiresAt: z.string(), holdUntil: z.string(), renewals: analyticsCount,
    smsCount: analyticsCount, codeCount: analyticsCount, sms7d: analyticsCount, lastSmsAt: z.string().nullable(),
    quotaUsed: analyticsCount.nullable(), quotaTotal: analyticsCount.nullable(),
    appNumberCopies: analyticsCount, appCodeCopies: analyticsCount,
    topServices: z.array(z.object({ service: z.string(), count: analyticsCount })),
    health: z.enum(['active', 'low', 'zero_sms', 'quota_low', 'ended']),
    leaseSource: z.enum(['PURCHASE', 'TEAM_ASSIGN']).default('PURCHASE'),
    capabilityTier: duplexCapabilityCodeSchema.optional(),
    sipRevokedAt: z.string().nullable().optional(),
    sipRevokePending: z.boolean().optional(),
    sipRevokeOutcome: z.string().nullable().optional(),
    sourceMissing: z.boolean().optional(),
    resourceStatus: z.string().optional(),
  })),
  outboundSummary: z.object({
    total: analyticsCount, delivered: analyticsCount, sent: analyticsCount,
    failed: analyticsCount, uncertain: analyticsCount, inFlight: analyticsCount,
  }).optional(),
  otpSummary: z.object({
    total: analyticsCount, received: analyticsCount, failed: analyticsCount, waiting: analyticsCount, spent: z.number().int(),
  }),
  rechargeSummary: z.object({
    totalCount: analyticsCount, paidCount: analyticsCount, paidAmount: z.number().int(),
    stripeCount: analyticsCount, stripePaid: z.number().int(), epusdtCount: analyticsCount, epusdtPaid: z.number().int(),
  }),
  timeline: z.array(z.object({
    at: z.string(), channel: z.enum(['web', 'app']), kind: z.string().nullable(), event: z.string(),
    page: z.string().nullable(), device: z.string().nullable(), props: z.record(z.string(), z.unknown()),
    ip: z.string().nullable(), country: z.string().nullable(), geo: ownlineIpGeoSchema.nullable(),
  })),
});
export type OwnlineAdminUserDetail = z.infer<typeof ownlineAdminUserDetailSchema>;

export const ownlineAnalyticsInsightsQuerySchema = z.strictObject({
  days: z.coerce.number().int().refine(v => v === 30 || v === 60 || v === 90, 'days must be 30, 60 or 90').default(30),
  cohortBy: z.enum(['signup', 'first_order', 'app_install']).default('signup'),
  metric: z.enum(['visit', 'business']).default('visit'),
  internal: z.enum(['exclude', 'include']).default('exclude'),
  shopId: ownlineAdminShopFilterSchema.default('OFFICIAL'),
  tz: analyticsTzSchema,
});
export type OwnlineAnalyticsInsightsQuery = z.input<typeof ownlineAnalyticsInsightsQuerySchema>;

export const ownlineAnalyticsInsightsSchema = z.object({
  cohorts: z.array(z.object({
    start: analyticsDay, size: analyticsCount,
    d1: analyticsCount, d1Eligible: analyticsCount,
    d3: analyticsCount, d3Eligible: analyticsCount,
    d7: analyticsCount, d7Eligible: analyticsCount,
    d14: analyticsCount, d14Eligible: analyticsCount,
    d30: analyticsCount, d30Eligible: analyticsCount,
  })),
  renewals: z.object({
    expiredLeases: analyticsCount, renewedLeases: analyticsCount, heldOnlyLeases: analyticsCount, churnedLeases: analyticsCount,
    rate: z.number().min(0).max(1).nullable(),
    withSmsExpired: analyticsCount, withSmsRenewed: analyticsCount,
    zeroSmsExpired: analyticsCount, zeroSmsRenewed: analyticsCount,
    byTier: z.array(z.object({ tier: z.string(), expired: analyticsCount, renewed: analyticsCount, rate: z.number().min(0).max(1).nullable() })),
  }),
  numberUtilization: z.object({
    totalLeased: analyticsCount, withSms: analyticsCount, active7d: analyticsCount, zeroSmsOver24h: analyticsCount,
    avgSmsPerActive: z.number().nonnegative(),
    quotaBuckets: z.array(z.object({ bucket: z.string(), count: analyticsCount })),
    idleLeases: z.array(z.object({
      leaseId: z.string(), number: z.string(), userId: z.string(), userPublicNo: z.string(), userEmail: z.string(),
      startedAt: z.string(), expiresAt: z.string(), hoursSinceStart: analyticsCount, isTrial: z.boolean(),
    })),
  }),
  otp: z.object({
    totalOrders: analyticsCount, received: analyticsCount, failed: analyticsCount, waiting: analyticsCount,
    successRate: z.number().min(0).max(1).nullable(),
    p50Seconds: analyticsSeconds.nullable(), p90Seconds: analyticsSeconds.nullable(),
    repeatBuyers: analyticsCount, totalBuyers: analyticsCount,
    byPlatform: z.array(z.object({
      platformId: z.string(), platformName: z.string(), total: analyticsCount, received: analyticsCount, failed: analyticsCount,
      successRate: z.number().min(0).max(1).nullable(), p50Seconds: analyticsSeconds.nullable(),
    })),
  }),
});
export type OwnlineAnalyticsInsights = z.infer<typeof ownlineAnalyticsInsightsSchema>;

export const ownlineCohortPeopleQuerySchema = z.strictObject({
  cohortBy: z.enum(['signup', 'first_order', 'app_install']).default('signup'),
  metric: z.enum(['visit', 'business']).default('visit'),
  cohortStart: analyticsDay,
  dayOffset: z.coerce.number().int().refine(v => [1, 3, 7, 14, 30].includes(v), 'Invalid dayOffset'),
  state: z.enum(['retained', 'churned']).default('retained'),
  internal: z.enum(['exclude', 'include']).default('exclude'),
  shopId: ownlineAdminShopFilterSchema.default('OFFICIAL'),
  tz: analyticsTzSchema,
});
export type OwnlineCohortPeopleQuery = z.input<typeof ownlineCohortPeopleQuerySchema>;
export const ownlineCohortPeopleSchema = z.object({
  total: analyticsCount,
  people: z.array(z.object({
    id: z.string(), kind: z.enum(['user', 'install']), publicNo: z.string().nullable(), email: z.string().nullable(),
    joinedAt: z.string(), lastActiveAt: z.string().nullable(), activeLeases: analyticsCount, smsTotal: analyticsCount,
    totalSpend: z.number().int(),
  })),
});
export type OwnlineCohortPeople = z.infer<typeof ownlineCohortPeopleSchema>;

export * from './duplex.js';
