/**
 * OwnLine (专属号) API contract. Imported only through the `@linepool/contracts/ownline` subpath so LinePool and ONCE
 * bundles never include it. Every endpoint lives under `/api/ownline` except the shared auth/account routes and the
 * admin session probe (`GET /api/admin/session`) that the page middleware calls.
 *
 * Envelope: success `{ data }`; failure `{ error: { code, message, details? } }` (see services/core/src/http.ts).
 * OwnLine is receive-only: this contract defines no outbound-SMS operation.
 */
import { z } from 'zod';

const timestamp = z.string().datetime({ offset: true });
const uuid = z.string().uuid();
/** E.164 US number, shown in full on public pages (P5). */
export const ownlinePhoneSchema = z.string().regex(/^\+1[2-9]\d{2}[2-9]\d{6}$/);
export const ownlineAreaCodeSchema = z.string().regex(/^[2-9]\d{2}$/);
export const ownlineCountrySchema = z.enum(['us']);
export const ownlinePlanDaysSchema = z.union([z.literal(7), z.literal(30)]);
export const ownlinePackSizeSchema = z.union([z.literal(100), z.literal(300), z.literal(500)]);
/** Display number: `OL` + YYMMDD + 4-digit daily sequence (P15). */
export const ownlineOrderNoSchema = z.string().regex(/^OL\d{10}$/);
const cursorSchema = z.string().min(1).max(512);
export const ownlinePageQuerySchema = z.object({ cursor: cursorSchema.optional(), limit: z.coerce.number().int().min(1).max(100).default(30) });
const page = <T extends z.ZodTypeAny>(item: T) => z.object({ items: z.array(item), nextCursor: cursorSchema.nullable() });
const data = <T extends z.ZodTypeAny>(schema: T) => z.object({ data: schema });

// ---------------------------------------------------------------- errors
export const ownlineErrorCodes = [
  'VALIDATION_ERROR', 'UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'IDEMPOTENCY_KEY_REQUIRED', 'IDEMPOTENCY_CONFLICT',
  'NUMBER_NOT_FOUND', 'NUMBER_TAKEN', 'PLAN_UNAVAILABLE', 'PRICE_CHANGED',
  'HOLD_NOT_FOUND', 'HOLD_EXPIRED', 'INSUFFICIENT_POINTS', 'SELF_SERVICE_ACCOUNT_REQUIRED', 'OFFICIAL_SHOP_NOT_CONFIGURED',
  'LEASE_NOT_FOUND', 'LEASE_NOT_RENEWABLE', 'PACK_UNAVAILABLE',
  'AGENT_REQUIRED', 'AGENT_CONNECTION_REQUIRED', 'STOCK_ORDER_NOT_FOUND',
  'SHOP_NOT_FOUND', 'SHOP_SLUG_TAKEN', 'SHOP_ALREADY_OPEN', 'OFFICIAL_SHOP_EXISTS',
  'NUMBER_NOT_PENDING', 'RELIST_TOO_EARLY', 'DELIVERY_NOT_RETRYABLE', 'REASON_REQUIRED',
] as const;
export const ownlineErrorCodeSchema = z.enum(ownlineErrorCodes);
export type OwnlineErrorCode = z.infer<typeof ownlineErrorCodeSchema>;
/** `NUMBER_TAKEN` carries up to five same-area alternatives (P6). */
export const ownlineNumberTakenDetailsSchema = z.object({ alternatives: z.array(z.object({ id: uuid, number: ownlinePhoneSchema })).max(5) });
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
export const ownlinePlanSchema = z.object({ days: ownlinePlanDaysSchema, points: z.number().int().positive(), quoteVersion: z.number().int().positive() });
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
});
export type OwnlineCatalogSummary = z.infer<typeof ownlineCatalogSummarySchema>;
/** GET /api/ownline/catalog/areas?country=us */
export const ownlineAreasQuerySchema = z.object({ country: ownlineCountrySchema.default('us') });
export const ownlineAreasSchema = z.object({ country: ownlineCountrySchema, areas: z.array(ownlineAreaSchema) });
export type OwnlineAreas = z.infer<typeof ownlineAreasSchema>;
/** GET /api/ownline/catalog/numbers?country=us&area=213&cursor= — only id, number, area and sellable plan lengths. */
export const ownlineNumbersQuerySchema = ownlinePageQuerySchema.extend({ country: ownlineCountrySchema.default('us'), area: ownlineAreaCodeSchema });
export const ownlinePublicNumberSchema = z.object({ id: uuid, number: ownlinePhoneSchema, area: ownlineAreaCodeSchema, planDays: z.array(ownlinePlanDaysSchema).min(1) }).strict();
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
  id: uuid, numberId: uuid, number: ownlinePhoneSchema, area: ownlineAreaCodeSchema,
  expiresAt: timestamp, plans: z.array(ownlinePlanSchema), quota: ownlineQuotaSchema,
});
export type OwnlineHold = z.infer<typeof ownlineHoldSchema>;
/** GET /api/ownline/holds/current → hold or null; DELETE /api/ownline/holds/:id → { released } */
export const ownlineHoldReleaseSchema = z.object({ released: z.boolean() });

// ---------------------------------------------------------------- orders (session, Idempotency-Key on POST)
export const ownlineOrderKindSchema = z.enum(['RENT', 'RENEW', 'SMS_PACK']);
export const ownlineOrderStatusSchema = z.enum(['COMPLETED', 'PENDING', 'FAILED']);
export const ownlineOrderSchema = z.object({
  id: uuid, orderNo: ownlineOrderNoSchema, kind: ownlineOrderKindSchema, status: ownlineOrderStatusSchema,
  number: ownlinePhoneSchema, leaseId: uuid.nullable(),
  planDays: ownlinePlanDaysSchema.nullable(), packSize: ownlinePackSizeSchema.nullable(),
  points: z.number().int().nonnegative(), createdAt: timestamp,
  /** Lease expiry after this order (RENT/RENEW). */
  expiresAt: timestamp.nullable(),
  failureReason: z.string().nullable(),
});
export type OwnlineOrder = z.infer<typeof ownlineOrderSchema>;
/** POST /api/ownline/orders */
export const ownlineRentInputSchema = z.strictObject({ holdId: uuid, planDays: ownlinePlanDaysSchema, quoteVersion: z.number().int().positive() });
export type OwnlineRentInput = z.infer<typeof ownlineRentInputSchema>;
/** GET /api/ownline/orders?cursor= ; GET /api/ownline/orders/:id */
export const ownlineOrdersPageSchema = page(ownlineOrderSchema);
export type OwnlineOrdersPage = z.infer<typeof ownlineOrdersPageSchema>;

// ---------------------------------------------------------------- leases (session)
/** ACTIVE: in a paid period. HELD: expired, renewable for OWNLINE_HOLD_DAYS (P7). RELEASED: past the hold; history only (P8). */
export const ownlineLeaseStatusSchema = z.enum(['ACTIVE', 'HELD', 'RELEASED']);
export const ownlineLeaseSchema = z.object({
  id: uuid, number: ownlinePhoneSchema, area: ownlineAreaCodeSchema, status: ownlineLeaseStatusSchema,
  startedAt: timestamp, expiresAt: timestamp, holdUntil: timestamp, renewable: z.boolean(),
  quota: ownlineQuotaSchema, unread: z.number().int().nonnegative(),
});
export type OwnlineLease = z.infer<typeof ownlineLeaseSchema>;
/** GET /api/ownline/leases */
export const ownlineLeasesSchema = z.object({ items: z.array(ownlineLeaseSchema) });
export const ownlinePeriodSchema = z.object({ orderNo: ownlineOrderNoSchema, days: ownlinePlanDaysSchema, startsAt: timestamp, endsAt: timestamp });
export const ownlinePackPurchaseSchema = z.object({ id: uuid, orderNo: ownlineOrderNoSchema, size: ownlinePackSizeSchema, status: z.enum(['PENDING', 'APPLIED', 'FAILED']), createdAt: timestamp });
/** GET /api/ownline/leases/:id */
export const ownlineLeaseDetailSchema = z.object({ lease: ownlineLeaseSchema, periods: z.array(ownlinePeriodSchema), packs: z.array(ownlinePackPurchaseSchema) });
export type OwnlineLeaseDetail = z.infer<typeof ownlineLeaseDetailSchema>;
/** GET /api/ownline/leases/:id/messages?cursor= — only messages received inside this buyer's own paid periods (P2). */
export const ownlineMessageSchema = z.object({
  id: uuid, sender: z.string(), body: z.string(), code: z.string().nullable(), receivedAt: timestamp, readAt: timestamp.nullable(),
});
export type OwnlineMessage = z.infer<typeof ownlineMessageSchema>;
export const ownlineMessagesPageSchema = page(ownlineMessageSchema);
/** POST /api/ownline/leases/:id/messages/read — omit ids to mark everything read. */
export const ownlineMarkReadInputSchema = z.strictObject({ ids: z.array(uuid).max(200).optional() });
export const ownlineMarkReadResultSchema = z.object({ updated: z.number().int().nonnegative() });
/** GET /api/ownline/leases/:id/renewal-options — new expiry = max(now, current expiry) + days (P7). */
export const ownlineRenewalOptionsSchema = z.object({
  renewable: z.boolean(),
  options: z.array(ownlinePlanSchema.extend({ newExpiresAt: timestamp })),
});
export type OwnlineRenewalOptions = z.infer<typeof ownlineRenewalOptionsSchema>;
/** POST /api/ownline/leases/:id/renewals → order */
export const ownlineRenewInputSchema = z.strictObject({ planDays: ownlinePlanDaysSchema, quoteVersion: z.number().int().positive() });
export type OwnlineRenewInput = z.infer<typeof ownlineRenewInputSchema>;
/** GET /api/ownline/sms-packs ; POST /api/ownline/leases/:id/sms-packs → order (PENDING until applied, P10) */
export const ownlinePacksSchema = z.object({ packs: z.array(ownlinePackSchema) });
export const ownlinePackInputSchema = z.strictObject({ size: ownlinePackSizeSchema });
export type OwnlinePackInput = z.infer<typeof ownlinePackInputSchema>;

// ---------------------------------------------------------------- points (session)
/** GET /api/ownline/points?cursor= */
export const ownlinePointEntrySchema = z.object({
  id: z.string(), kind: z.enum(['GRANT', 'SPEND', 'REFUND', 'OTHER']), points: z.number().int(), balanceAfter: z.number().int(),
  description: z.string(), orderNo: ownlineOrderNoSchema.nullable(), createdAt: timestamp,
});
export const ownlinePointsSchema = z.object({ balance: z.number().int(), items: z.array(ownlinePointEntrySchema), nextCursor: cursorSchema.nullable() });
export type OwnlinePoints = z.infer<typeof ownlinePointsSchema>;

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
export const ownlineAgentNumberSchema = z.object({ id: uuid, number: ownlinePhoneSchema, area: ownlineAreaCodeSchema.nullable(), status: ownlineNumberStatusSchema, leaseExpiresAt: timestamp.nullable(),
  unavailableReason: ownlineUnavailableReasonSchema.nullable(), pcExpiresAt: timestamp.nullable() });
export const ownlineAgentNumbersSchema = z.object({ items: z.array(ownlineAgentNumberSchema) });
/** GET /api/ownline/agent/shop ; PATCH /api/ownline/agent/shop */
export const ownlineShopThemeSchema = z.enum(['teal', 'ink', 'amber', 'rose', 'violet', 'slate']);
export const ownlineShopProfileInputSchema = z.strictObject({
  name: z.string().trim().min(2).max(30), intro: z.string().trim().max(200).default(''),
  contact: z.string().trim().max(500).default(''), footer: z.string().trim().max(100).default(''), theme: ownlineShopThemeSchema.default('teal'),
});
export type OwnlineShopProfileInput = z.infer<typeof ownlineShopProfileInputSchema>;
export const ownlineAgentShopSchema = z.object({ slug: z.string(), status: z.enum(['ACTIVE', 'SUSPENDED']), profile: ownlineShopProfileInputSchema }).nullable();

// ---------------------------------------------------------------- shop showcase (public, white label)
export const ownlineShopSlugSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/);
/** GET /api/ownline/shops/:slug — no brand, no internal ids; unknown or suspended → neutral 404 SHOP_NOT_FOUND. */
export const ownlineShopShowcaseSchema = z.object({
  name: z.string(), intro: z.string(), contact: z.string(), footer: z.string(), theme: ownlineShopThemeSchema,
  areas: z.array(ownlineAreaSchema), totalAvailable: z.number().int().nonnegative(),
}).strict();
export type OwnlineShopShowcase = z.infer<typeof ownlineShopShowcaseSchema>;

// ---------------------------------------------------------------- admin (admin session)
/** GET /api/ownline/admin/overview */
export const ownlineAdminOverviewSchema = z.object({
  today: z.object({ rentals: z.number().int(), renewals: z.number().int(), packs: z.number().int(), points: z.number().int() }),
  numbers: z.record(ownlineNumberStatusSchema, z.number().int()),
  expiringSoon: z.number().int(), stockProcessing: z.number().int(), deliveryFailed: z.number().int(),
  recentOrders: z.array(ownlineOrderSchema.extend({ buyer: z.string() })),
});
export type OwnlineAdminOverview = z.infer<typeof ownlineAdminOverviewSchema>;
export const ownlineAdminNumbersQuerySchema = ownlinePageQuerySchema.extend({ status: ownlineNumberStatusSchema.optional(), search: z.string().trim().max(40).optional() });
export const ownlineAdminNumberSchema = z.object({
  id: uuid, number: ownlinePhoneSchema, area: ownlineAreaCodeSchema.nullable(), status: ownlineNumberStatusSchema,
  shop: z.string().nullable(), owner: z.object({ publicNo: z.string(), displayName: z.string() }).nullable(),
  leaseExpiresAt: timestamp.nullable(), releasedAt: timestamp.nullable(), relistAvailableAt: timestamp.nullable(),
});
export type OwnlineAdminNumber = z.infer<typeof ownlineAdminNumberSchema>;
export const ownlineAdminNumbersPageSchema = page(ownlineAdminNumberSchema);
/** POST /api/ownline/admin/numbers/:id/relist — only PENDING, only after OWNLINE_RESALE_COOLDOWN_DAYS (P8). */
export const ownlineReasonInputSchema = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export const ownlineAdminOrdersQuerySchema = ownlinePageQuerySchema.extend({ search: z.string().trim().max(40).optional(), kind: ownlineOrderKindSchema.optional() });
export const ownlineAdminOrdersPageSchema = page(ownlineOrderSchema.extend({ buyer: z.string() }));
export const ownlineAdminStockOrdersSchema = z.object({ items: z.array(ownlineStockOrderSchema.extend({ agent: z.string() })) });
export const ownlineAdminUserSchema = z.object({
  id: uuid, publicNo: z.string(), email: z.string(), displayName: z.string(), status: z.string(), balance: z.number().int(), leases: z.number().int(), createdAt: timestamp,
});
export const ownlineAdminUsersQuerySchema = ownlinePageQuerySchema.extend({ search: z.string().trim().max(120).optional() });
export const ownlineAdminUsersPageSchema = page(ownlineAdminUserSchema);
/** POST /api/ownline/admin/users/:id/points-grant (Idempotency-Key) — beta only, ADMIN_POINTS_GRANT_ENABLED. */
export const ownlinePointsGrantInputSchema = z.strictObject({ points: z.number().int().min(1).max(100000), reason: z.string().trim().min(3).max(500) });
export const ownlinePointsGrantResultSchema = z.object({ balance: z.number().int(), points: z.number().int() });
export const ownlineAdminShopSchema = z.object({
  id: uuid, slug: z.string().nullable(), kind: z.enum(['OFFICIAL', 'AGENT']), status: z.enum(['ACTIVE', 'SUSPENDED']),
  agent: z.string(), name: z.string().nullable(), available: z.number().int(), createdAt: timestamp,
});
export const ownlineAdminShopsSchema = z.object({ items: z.array(ownlineAdminShopSchema), agents: z.array(z.object({ id: uuid, name: z.string(), hasShop: z.boolean() })) });
/** POST /api/ownline/admin/shops ; POST /api/ownline/admin/shops/:id/suspend { reason } */
export const ownlineOpenShopInputSchema = z.strictObject({
  agentId: uuid, kind: z.enum(['OFFICIAL', 'AGENT']), slug: ownlineShopSlugSchema.optional(), profile: ownlineShopProfileInputSchema.optional(), reason: z.string().trim().min(3).max(500),
});
export type OwnlineOpenShopInput = z.infer<typeof ownlineOpenShopInputSchema>;
export const ownlineDeliveryOutcomeSchema = z.enum(['DELIVERED', 'NO_LEASE', 'RETRYING', 'FAILED']);
export const ownlineAdminDeliverySchema = z.object({
  provider: z.string(), externalMessageId: z.string(), number: ownlinePhoneSchema, outcome: ownlineDeliveryOutcomeSchema,
  buyer: z.string().nullable(), occurredAt: timestamp, attempts: z.number().int(), lastError: z.string().nullable(),
});
export const ownlineAdminDeliveriesQuerySchema = ownlinePageQuerySchema.extend({ outcome: ownlineDeliveryOutcomeSchema.optional() });
export const ownlineAdminDeliveriesPageSchema = page(ownlineAdminDeliverySchema);

// ---------------------------------------------------------------- response envelopes
export const ownlineResponses = {
  catalogSummary: data(ownlineCatalogSummarySchema), areas: data(ownlineAreasSchema), numbers: data(ownlineNumbersPageSchema),
  numberOffer: data(ownlineNumberOfferSchema), hold: data(ownlineHoldSchema), currentHold: data(ownlineHoldSchema.nullable()),
  holdRelease: data(ownlineHoldReleaseSchema), order: data(ownlineOrderSchema), orders: data(ownlineOrdersPageSchema),
  leases: data(ownlineLeasesSchema), leaseDetail: data(ownlineLeaseDetailSchema), messages: data(ownlineMessagesPageSchema),
  markRead: data(ownlineMarkReadResultSchema), renewalOptions: data(ownlineRenewalOptionsSchema), packs: data(ownlinePacksSchema),
  points: data(ownlinePointsSchema), stockOrder: data(ownlineStockOrderSchema), stockOrders: data(ownlineStockOrdersSchema),
  agentNumbers: data(ownlineAgentNumbersSchema), agentShop: data(ownlineAgentShopSchema), shopShowcase: data(ownlineShopShowcaseSchema),
  adminOverview: data(ownlineAdminOverviewSchema), adminNumbers: data(ownlineAdminNumbersPageSchema), adminNumber: data(ownlineAdminNumberSchema),
  adminOrders: data(ownlineAdminOrdersPageSchema), adminStockOrders: data(ownlineAdminStockOrdersSchema), adminUsers: data(ownlineAdminUsersPageSchema),
  pointsGrant: data(ownlinePointsGrantResultSchema), adminShops: data(ownlineAdminShopsSchema), adminShop: data(ownlineAdminShopSchema),
  adminDeliveries: data(ownlineAdminDeliveriesPageSchema),
} as const;
