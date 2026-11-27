import { z } from 'zod';

/**
 * Duplex-only contracts (two-way site on the OwnLine lease family). Re-exported from `@linepool/contracts/ownline`
 * so the shared lease-family schemas can carry optional Duplex fields; OwnLine never sends or receives them.
 */
const timestamp = z.string().datetime({ offset: true });
const uuid = z.string().uuid();
const usPhone = z.string().regex(/^\+1[2-9]\d{2}[2-9]\d{6}$/);

// ---------------------------------------------------------------- capability tiers (migration 077)
/** Cumulative: SEND includes RECEIVE, MMS includes SEND, VOICE includes MMS. */
export const duplexCapabilityCodeSchema = z.enum(['RECEIVE', 'SEND', 'MMS', 'VOICE']);
export type DuplexCapabilityCode = z.infer<typeof duplexCapabilityCodeSchema>;
/** A tier the shop offers. `surchargePer30d` is added to the plan price, prorated by the days sold (wallet cents). */
export const duplexCapabilityOfferSchema = z.object({
  code: duplexCapabilityCodeSchema,
  surchargePer30d: z.number().int().nonnegative(),
  /** false = shown as coming soon (MMS / VOICE until PinClode exposes the APIs). */
  purchasable: z.boolean(),
});
export type DuplexCapabilityOffer = z.infer<typeof duplexCapabilityOfferSchema>;
/** Optional fields on rent / renew input. The buyer echoes the surcharge it was shown; a mismatch is PRICE_CHANGED. */
export const duplexCapabilityChoiceShape = {
  capability: duplexCapabilityCodeSchema.optional(),
  capabilitySurcharge: z.number().int().nonnegative().optional(),
};

// ---------------------------------------------------------------- sending (session, Idempotency-Key on POST)
export const duplexOutboundStatusSchema = z.enum(['PENDING', 'SUBMITTING', 'QUEUED', 'SENDING', 'SENT', 'DELIVERED',
  'UNDELIVERABLE', 'FAILED', 'UNCERTAIN']);
export type DuplexOutboundStatus = z.infer<typeof duplexOutboundStatusSchema>;
/** POST /api/duplex/leases/:leaseId/messages */
export const duplexSendInputSchema = z.strictObject({
  to: usPhone,
  content: z.string().trim().min(1).max(1600),
});
export type DuplexSendInput = z.infer<typeof duplexSendInputSchema>;
export const duplexOutboundSchema = z.object({
  id: uuid, leaseId: uuid, to: usPhone, content: z.string(), status: duplexOutboundStatusSchema,
  errorCode: z.string().nullable(), createdAt: timestamp, updatedAt: timestamp,
});
export type DuplexOutbound = z.infer<typeof duplexOutboundSchema>;

// ---------------------------------------------------------------- conversations (one per counterpart number)
/** GET /api/duplex/leases/:leaseId/threads — newest first. `peer` is the other side (a phone number or a short code). */
export const duplexThreadSummarySchema = z.object({
  peer: z.string(), lastAt: timestamp, lastDirection: z.enum(['IN', 'OUT']), lastText: z.string(),
  unread: z.number().int().nonnegative(),
  /** Only real phone numbers can be replied to; short codes and alphanumeric senders cannot. */
  canReply: z.boolean(),
});
export type DuplexThreadSummary = z.infer<typeof duplexThreadSummarySchema>;
export const duplexThreadItemSchema = z.object({
  id: uuid, direction: z.enum(['IN', 'OUT']), text: z.string(), at: timestamp,
  /** Outbound only. */
  status: duplexOutboundStatusSchema.nullable(),
  errorCode: z.string().nullable(),
});
export type DuplexThreadItem = z.infer<typeof duplexThreadItemSchema>;
/** GET /api/duplex/leases/:leaseId/threads/:peer — oldest first, at most the latest 200 items. */
export const duplexThreadSchema = z.object({
  peer: z.string(), canReply: z.boolean(), canSend: z.boolean(), items: z.array(duplexThreadItemSchema),
});
export type DuplexThread = z.infer<typeof duplexThreadSchema>;
export const duplexThreadsSchema = z.object({
  /** false when the lease's tier has no SEND or sending is switched off site-wide. */
  canSend: z.boolean(),
  threads: z.array(duplexThreadSummarySchema),
});
export type DuplexThreads = z.infer<typeof duplexThreadsSchema>;

// ---------------------------------------------------------------- admin (session + ADMIN role)
/** GET/PUT /api/duplex/admin/settings */
export const duplexAdminSettingsSchema = z.object({
  sendEnabled: z.boolean(), updatedAt: timestamp, updatedBy: z.string().nullable(),
});
export type DuplexAdminSettings = z.infer<typeof duplexAdminSettingsSchema>;
export const duplexAdminSettingsInputSchema = z.strictObject({
  sendEnabled: z.boolean(), reason: z.string().trim().min(3).max(200),
});
export type DuplexAdminSettingsInput = z.infer<typeof duplexAdminSettingsInputSchema>;

/** Status groups shown to administrators. */
export const duplexAdminSendGroupSchema = z.enum(['IN_FLIGHT', 'DELIVERED', 'SENT', 'FAILED', 'UNCERTAIN']);
export type DuplexAdminSendGroup = z.infer<typeof duplexAdminSendGroupSchema>;
/** GET /api/duplex/admin/stats — "today" uses the site time zone. */
export const duplexAdminSendStatsSchema = z.object({
  sendEnabled: z.boolean(),
  today: z.object({ total: z.number().int(), inFlight: z.number().int(), delivered: z.number().int(), sent: z.number().int(),
    failed: z.number().int(), uncertain: z.number().int() }),
  /** Oldest first, one row per local day, the last 14 days including today. */
  daily: z.array(z.object({ day: z.string(), total: z.number().int(), failed: z.number().int() })),
  /** FAILED or UNCERTAIN in the last 24 hours. */
  problems24h: z.number().int(),
  /** Accepted but still unsettled after 10 minutes, or waiting for a usable PinClode connection. */
  stuck: z.number().int(),
});
export type DuplexAdminSendStats = z.infer<typeof duplexAdminSendStatsSchema>;

/** GET /api/duplex/admin/outbound?group=&search=&cursor= */
export const duplexAdminOutboundQuerySchema = z.strictObject({
  group: duplexAdminSendGroupSchema.optional(),
  search: z.string().trim().max(80).optional(),
  cursor: z.string().max(400).optional(),
});
export type DuplexAdminOutboundQuery = z.infer<typeof duplexAdminOutboundQuerySchema>;
export const duplexAdminOutboundSchema = z.object({
  id: uuid, createdAt: timestamp, updatedAt: timestamp, status: duplexOutboundStatusSchema, group: duplexAdminSendGroupSchema,
  errorCode: z.string().nullable(), attempts: z.number().int(), providerMessageId: z.string().nullable(),
  from: z.string(), to: z.string(), content: z.string(),
  buyer: z.object({ id: uuid, publicNo: z.string(), displayName: z.string(), email: z.string() }),
});
export type DuplexAdminOutbound = z.infer<typeof duplexAdminOutboundSchema>;
export const duplexAdminOutboundPageSchema = z.object({ items: z.array(duplexAdminOutboundSchema), nextCursor: z.string().nullable() });
export type DuplexAdminOutboundPage = z.infer<typeof duplexAdminOutboundPageSchema>;

/** GET /api/duplex/admin/tiers — every active shop with its tier prices. */
export const duplexAdminTierShopSchema = z.object({
  shopId: uuid, name: z.string(), kind: z.enum(['OFFICIAL', 'AGENT']),
  /** false = the shop has no own rows and sells at the defaults shown. */
  configured: z.boolean(),
  tiers: z.array(duplexCapabilityOfferSchema),
});
export type DuplexAdminTierShop = z.infer<typeof duplexAdminTierShopSchema>;
/** PUT /api/duplex/admin/tiers/:shopId — all four tiers at once. RECEIVE is always $0 and purchasable. */
export const duplexAdminTiersInputSchema = z.strictObject({
  tiers: z.array(z.strictObject({ code: duplexCapabilityCodeSchema, surchargePer30d: z.number().int().min(0).max(100000),
    purchasable: z.boolean() })).length(4)
    .refine(list => new Set(list.map(t => t.code)).size === 4, 'Each tier exactly once')
    .refine(list => list.every(t => t.code !== 'RECEIVE' || (t.surchargePer30d === 0 && t.purchasable)), 'RECEIVE is free and always on'),
  reason: z.string().trim().min(3).max(200),
});
export type DuplexAdminTiersInput = z.infer<typeof duplexAdminTiersInputSchema>;
