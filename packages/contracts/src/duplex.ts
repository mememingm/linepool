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
