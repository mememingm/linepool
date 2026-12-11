/**
 * OwnLine one-time codes (migration 079). A buyer pays for one platform's code on a number; the order waits
 * 15 minutes. The code arrives → the money is captured; no code → it is released. Every order has a public pickup
 * link `/c/<token>` that shows only that order (retail buyers open it, wholesale buyers read it from a program).
 */
import { z } from 'zod';

const timestamp = z.string().datetime({ offset: true });
const uuid = z.string().uuid();

export const ownlineOtpPlatformIdSchema = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/);
export const ownlineOtpStatusSchema = z.enum(['WAITING', 'SUCCESS', 'FAILED']);
export type OwnlineOtpStatus = z.infer<typeof ownlineOtpStatusSchema>;

/** Public list: price in US cents, `available` = numbers that can be sold for this platform right now (capped). */
export const ownlineOtpPlatformSchema = z.object({
  id: ownlineOtpPlatformIdSchema, name: z.string(), points: z.number().int().positive(),
  quoteVersion: z.number().int().positive(), available: z.number().int().nonnegative(),
});
export const ownlineOtpPlatformsSchema = z.object({ items: z.array(ownlineOtpPlatformSchema), windowMinutes: z.literal(15) });
export type OwnlineOtpPlatform = z.infer<typeof ownlineOtpPlatformSchema>;

export const ownlineOtpOrderInputSchema = z.strictObject({
  platformId: ownlineOtpPlatformIdSchema,
  quoteVersion: z.number().int().positive(),
  /** Omitted = the main gateway; STRIPE = one-time card Checkout; WECHAT_PAY = one-time Stripe WeChat Pay Checkout. */
  paymentMethod: z.enum(['USDT', 'STRIPE', 'WECHAT_PAY']).optional(),
});
export type OwnlineOtpOrderInput = z.infer<typeof ownlineOtpOrderInputSchema>;

/** The buyer's own view of an order; `linkPath` is relative (`/c/<token>`) so each site host serves its own link. */
export const ownlineOtpOrderSchema = z.object({
  id: uuid, orderNo: z.string(), platformId: ownlineOtpPlatformIdSchema, platformName: z.string(),
  number: z.string(), points: z.number().int().positive(), status: ownlineOtpStatusSchema,
  startsAt: timestamp, expiresAt: timestamp, code: z.string().nullable(), codeReceivedAt: timestamp.nullable(),
  linkPath: z.string().regex(/^\/c\/[A-Za-z0-9_-]{32,64}$/), createdAt: timestamp,
});
export type OwnlineOtpOrder = z.infer<typeof ownlineOtpOrderSchema>;
export const ownlineOtpOrdersSchema = z.object({ items: z.array(ownlineOtpOrderSchema), nextCursor: z.string().nullable() });
export const ownlineOtpOrdersQuerySchema = z.object({
  cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(20),
});

/** What anyone holding the link sees. The code stays visible for 1 hour after it arrives, then the link closes. */
export const ownlineOtpLinkSchema = z.object({
  platformId: ownlineOtpPlatformIdSchema, platformName: z.string(), number: z.string(), status: ownlineOtpStatusSchema,
  startsAt: timestamp, expiresAt: timestamp, now: timestamp,
  code: z.string().nullable(), sender: z.string().nullable(), codeReceivedAt: timestamp.nullable(),
});
export type OwnlineOtpLink = z.infer<typeof ownlineOtpLinkSchema>;

/** Administrator platform settings. Changing price or rule bumps `version`, so open quotes re-confirm the price. */
export const ownlineAdminOtpPlatformSchema = z.object({
  id: ownlineOtpPlatformIdSchema, name: z.string(), points: z.number().int().positive(), enabled: z.boolean(),
  sortOrder: z.number().int(), version: z.number().int().positive(), keywords: z.array(z.string()), senders: z.array(z.string()),
  waiting: z.number().int().nonnegative(), sold: z.number().int().nonnegative(), failed: z.number().int().nonnegative(),
  updatedAt: timestamp,
});
export const ownlineAdminOtpPlatformsSchema = z.object({ items: z.array(ownlineAdminOtpPlatformSchema) });
const ruleWord = z.string().trim().min(2).max(40);
export const ownlineAdminOtpPlatformInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(40).optional(),
  points: z.number().int().min(1).max(100000).optional(),
  enabled: z.boolean().optional(),
  keywords: z.array(ruleWord).max(20).optional(),
  senders: z.array(ruleWord).max(20).optional(),
}).refine(value => Object.keys(value).length > 0, 'Nothing to change');
export type OwnlineAdminOtpPlatformInput = z.infer<typeof ownlineAdminOtpPlatformInputSchema>;

/** Administrator view of every one-time code order: who bought it, on which number, and the code that arrived. */
export const ownlineAdminOtpOrdersQuerySchema = z.object({
  status: ownlineOtpStatusSchema.optional(), platform: ownlineOtpPlatformIdSchema.optional(),
  search: z.string().trim().max(80).optional(),
  cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const ownlineAdminOtpOrderSchema = z.object({
  id: uuid, orderNo: z.string(), platformId: ownlineOtpPlatformIdSchema, platformName: z.string(), number: z.string(),
  points: z.number().int().nonnegative(), status: ownlineOtpStatusSchema, code: z.string().nullable(), sender: z.string().nullable(),
  codeReceivedAt: timestamp.nullable(), expiresAt: timestamp, createdAt: timestamp,
  buyer: z.object({ publicNo: z.string(), email: z.string(), displayName: z.string() }).nullable(),
});
export type OwnlineAdminOtpOrder = z.infer<typeof ownlineAdminOtpOrderSchema>;
export const ownlineAdminOtpOrdersSchema = z.object({
  items: z.array(ownlineAdminOtpOrderSchema), nextCursor: z.string().nullable(),
  /** Since 00:00 Beijing time, across all platforms, ignoring the filters. */
  today: z.object({ waiting: z.number().int().nonnegative(), success: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), buyers: z.number().int().nonnegative() }),
});

/** Admin: every inbound SMS and what it was for (2026-12-04). */
export const ownlineAdminSmsSchema = z.object({
  id: z.string(), receivedAt: z.string(), number: z.string(), sender: z.string().nullable(), body: z.string().nullable(), code: z.string().nullable(),
  usage: z.enum(['LEASE', 'HEROSMS', 'NONE']),
  buyer: z.object({ publicNo: z.string(), email: z.string() }).nullable(),
  herosms: z.object({ activationId: z.string(), service: z.string() }).nullable(),
  shopId: uuid.nullable().optional(),
  shopName: z.string().nullable().optional(),
  shopKind: z.enum(['OFFICIAL', 'AGENT']).nullable().optional(),
  shopStatus: z.string().nullable().optional(),
});
export type OwnlineAdminSms = z.infer<typeof ownlineAdminSmsSchema>;
export const ownlineAdminSmsPageSchema = z.object({
  items: z.array(ownlineAdminSmsSchema), nextCursor: z.string().nullable(),
  today: z.object({ total: z.number().int().nonnegative(), codes: z.number().int().nonnegative(), lease: z.number().int().nonnegative(), herosms: z.number().int().nonnegative() }),
});

const data = <T extends z.ZodTypeAny>(schema: T) => z.object({ data: schema });
export const ownlineOtpResponses = {
  platforms: data(ownlineOtpPlatformsSchema), order: data(ownlineOtpOrderSchema), orders: data(ownlineOtpOrdersSchema),
  link: data(ownlineOtpLinkSchema), adminPlatforms: data(ownlineAdminOtpPlatformsSchema), adminOrders: data(ownlineAdminOtpOrdersSchema),
  adminMessages: data(ownlineAdminSmsPageSchema),
} as const;
