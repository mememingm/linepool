import { z } from 'zod';
import { uuidSchema, timestampSchema, paginationQuerySchema, regionIdSchema, serviceSchema } from './primitives.js';
import { shopDeliveryOutcomeSchema } from './admin.js';

export const pcCapabilitySchema = z.enum(['SMS_CODE', 'NUMBER_LEASE', 'SEND_SMS']);
export const pcConnectionIssueKindSchema = z.enum(['SOURCE_MISSING', 'SOURCE_UNAVAILABLE', 'RESOURCE_EXPIRED', 'ACCOUNT_CONFLICT']);
export type PcConnectionIssueKind = z.infer<typeof pcConnectionIssueKindSchema>;
export const pcConnectionIssueSchema = z.object({
  connectionId: uuidSchema.optional(),
  numberId: uuidSchema,
  phoneNumber: z.string(),
  kind: z.union([pcConnectionIssueKindSchema, z.string()]),
  firstSeenAt: timestampSchema,
  lastSeenAt: timestampSchema,
  details: z.unknown().nullable().optional(),
  leaseStatus: z.string().nullable().optional(),
});
export type PcConnectionIssue = z.infer<typeof pcConnectionIssueSchema>;
export const pcConnectionSchema = z.object({
  id: uuidSchema, ownerKind: z.enum(['SELF_SERVICE', 'AGENT']), agentId: uuidSchema.nullable(),
  externalAccountId: z.string(), siteId: z.enum(['linepool', 'once', 'ownline', 'duplex']),
  status: z.enum(['ACTIVE', 'UNAUTHORIZED', 'REFRESHING', 'UNKNOWN', 'REAUTH_REQUIRED']),
  capabilities: z.array(pcCapabilitySchema), enabledCapabilities: z.array(pcCapabilitySchema),
  accessExpiresAt: timestampSchema.nullable(), refreshExpiresAt: timestampSchema.nullable(),
  lastSyncedAt: timestampSchema.nullable(), nextPollAt: timestampSchema.nullable(), problem: z.string().nullable(),
  /** Set while the platform has paused message polling; agents see the timestamp only, never the reason. */
  pollingPausedAt: timestampSchema.nullable(),
  /** Admin list only; omitted from agent responses. */
  pollingPauseReason: z.string().nullable().optional(),
  /** Admin list only: the agent's display name, so the operator never has to read a UUID. */
  agentName: z.string().nullable().optional(),
  /** Admin list only (lease-family): the shop backed by this connection, when one exists. */
  shopId: uuidSchema.nullable().optional(),
  shopName: z.string().nullable().optional(),
  shopKind: z.enum(['OFFICIAL', 'AGENT']).nullable().optional(),
  /** Admin list only: unresolved upstream resource/drift issues (SOURCE_MISSING, ACCOUNT_CONFLICT, etc.). */
  openIssueCount: z.number().int().nonnegative().optional(),
  openIssues: z.array(pcConnectionIssueSchema).optional(),
});
export const pcNumberSchema = z.object({
  id: uuidSchema, phoneNumber: z.string(), regionId: z.string(),
  resourceExpiresAt: timestampSchema.nullable(), sourceMissing: z.boolean(), capabilities: z.array(pcCapabilitySchema),
  /** Platforms this number is currently listed for sale on (not "in service"); the console shows this column. */
  platforms: z.array(z.object({ id: serviceSchema, name: z.string() })),
});
export const pcPlanInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(120), durationDays: z.number().int().min(1).max(3650),
  amountMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), currency: z.string().regex(/^[A-Z]{3}$/),
  capability: pcCapabilitySchema, enabled: z.boolean(),
});
export const pcPlanSchema = pcPlanInputSchema.extend({ id: uuidSchema });
export const pcNumberSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  withoutExpiry: z.number().int().nonnegative(),
  missing: z.number().int().nonnegative(),
});
export const pcSessionQuerySchema = z.object({
  includeNumbers: z.enum(['true', 'false']).optional(),
});
export const pcMessageAttachmentSchema = z.object({
  mediaId: z.string(),
  fileName: z.string(),
  contentType: z.string(),
  bytes: z.number().int().nonnegative(),
});
export const pcMessageSchema = z.object({
  id: z.string(), numberId: uuidSchema, phoneNumber: z.string(), sender: z.string(), body: z.string(),
  verificationCode: z.string().nullable(), receivedAt: timestampSchema, isRead: z.boolean(),
  /** Where the shop delivery pipeline sent this message, or null when no shop processed it. */
  deliveryOutcome: z.union([shopDeliveryOutcomeSchema, z.enum(['RETRYING', 'FAILED'])]).nullable(),
  /** Lease-family only: current owner's public user number (U100053) while leased or held; null when unrented. */
  ownerPublicNo: z.string().nullable().optional(),
  /** Optional MMS metadata (NoonPing inbound MMS). */
  messageKind: z.enum(['SMS', 'MMS']).optional(),
  mmsSubject: z.string().nullable().optional(),
  mediaType: z.string().nullable().optional(),
  attachments: z.array(pcMessageAttachmentSchema).optional(),
});
export const pcSessionSchema = z.object({
  connection: pcConnectionSchema.nullable(), numbers: z.array(pcNumberSchema), plans: z.array(pcPlanSchema),
  /** True when this agent's connection backs the site's ACTIVE official shop (its numbers are sold on the storefront). */
  officialShop: z.boolean().optional(),
  /** Aggregate counts for the connection's numbers; always present so callers can skip loading full `numbers`. */
  numberSummary: pcNumberSummarySchema.optional(),
});
export const pcAuthStartInputSchema = z.strictObject({
  purpose: z.enum(['AGENT_LOGIN', 'ADMIN_LOGIN', 'REAUTHORIZE', 'SELF_SERVICE']),
  returnTo: z.enum(['/admin', '/agent']).optional(),
});
export const pcAuthStartSchema = z.object({ authorizeUrl: z.string().url() });
/** Admin-only: clear the scan cursor while keeping the completed time boundary. */
export const pcMessageCheckpointResetInputSchema = z.strictObject({ reason: z.string().trim().min(1).max(200) });
export const pcConnectionInputSchema = z.strictObject({ enabledCapabilities: z.array(pcCapabilitySchema).max(3) })
  .refine(value => new Set(value.enabledCapabilities).size === value.enabledCapabilities.length,
    { message: 'Capabilities must be unique', path: ['enabledCapabilities'] });
export const pcMessagesQuerySchema = paginationQuerySchema.extend({
  numberId: uuidSchema.optional(),
  soldOnly: z.enum(['true', 'false']).optional(),
  search: z.string().trim().max(100).optional(),
  codesOnly: z.enum(['true', 'false']).optional(),
});
export const pcReadInputSchema = z.strictObject({ ids: z.array(z.string().min(1).max(200)).min(1).max(100) });
export const pcWaitInputSchema = z.strictObject({
  numberId: uuidSchema.nullable(),
  waiting: z.boolean(),
  /** When stopping: only end the wait whose deadline the caller saw, not a newer wait for the same session. */
  expectedWaitingUntil: timestampSchema.nullable().optional(),
});
export const pcWaitSchema = z.object({ waitingUntil: timestampSchema.nullable() });
export type PcMessageCheckpointResetInput = z.infer<typeof pcMessageCheckpointResetInputSchema>;
export type PcCapability = z.infer<typeof pcCapabilitySchema>;
export type PcConnection = z.infer<typeof pcConnectionSchema>;
export type PcNumber = z.infer<typeof pcNumberSchema>;
export type PcPlan = z.infer<typeof pcPlanSchema>;
export type PcPlanInput = z.infer<typeof pcPlanInputSchema>;
export type PcNumberSummary = z.infer<typeof pcNumberSummarySchema>;
export type PcSessionQuery = z.infer<typeof pcSessionQuerySchema>;
export type PcMessage = z.infer<typeof pcMessageSchema>;
export type PcSession = z.infer<typeof pcSessionSchema>;
export type PcAuthStartInput = z.infer<typeof pcAuthStartInputSchema>;

/** Read-only agent sales and after-sales views. No buyer identity beyond an opaque, salted reference. */
export const agentShopAlertKindSchema = z.enum([
  'RESOURCE_EXPIRES_BEFORE_SERVICE', 'RESOURCE_UNAVAILABLE', 'DELIVERY_FAILED', 'DELIVERY_RETRYING',
  'UNMATCHED_RECENT', 'LOW_STOCK', 'PRODUCT_HELD', 'CONNECTION_ATTENTION',
  'SHOP_SUSPENDED_WITH_ACTIVE_SERVICES', 'CONNECTION_STALE', 'POLLING_PAUSED',
]);
export const agentShopBuyerRefSchema = z.object({ ref: z.string().regex(/^[a-f0-9]{8}$/) });
export const agentShopAlertSampleSchema = z.object({
  allocationId: uuidSchema.optional(), orderNumber: z.string().optional(), phoneNumber: z.string().optional(),
  platformId: serviceSchema.optional(), at: timestampSchema.optional(),
});
export const agentShopAlertSchema = z.object({
  kind: agentShopAlertKindSchema, count: z.number().int().nonnegative(), samples: z.array(agentShopAlertSampleSchema).max(5),
});
export const agentShopOverviewSchema = z.object({
  shop: z.object({ id: uuidSchema, kind: z.enum(['OFFICIAL', 'AGENT']), status: z.enum(['ACTIVE', 'SUSPENDED']) }).nullable(),
  sales: z.object({ ordersToday: z.number().int().nonnegative(), orders7d: z.number().int().nonnegative(), activeServices: z.number().int().nonnegative() }),
  /** Hosted services expiring within 3 days, so the agent can renew or prepare the buyer. */
  endingSoon: z.number().int().nonnegative(),
  /** Completed orders per day for the last 30 days, oldest first; the console slices 7/14/30. */
  ordersByDay: z.array(z.object({ date: z.string(), orders: z.number().int().nonnegative() })),
  delivery7d: z.object({
    delivered: z.number().int().nonnegative(), unmatched: z.number().int().nonnegative(),
    ambiguous: z.number().int().nonnegative(), noBuyer: z.number().int().nonnegative(),
    retrying: z.number().int().nonnegative(), failed: z.number().int().nonnegative(),
  }),
  alerts: z.array(agentShopAlertSchema),
});
export const agentSaleStatusSchema = z.enum(['ACTIVE', 'EXPIRED', 'RELEASED']);
export const agentSaleRiskSchema = z.enum(['RESOURCE_EXPIRES_BEFORE_SERVICE', 'RESOURCE_UNAVAILABLE', 'RECEIVING_EXCEPTION']);
export const agentSalesQuerySchema = paginationQuerySchema.extend({
  status: agentSaleStatusSchema.optional(), platformId: serviceSchema.optional(),
  q: z.string().trim().max(200).optional(), risk: agentSaleRiskSchema.optional(),
});
export const agentSaleSchema = z.object({
  allocationId: uuidSchema, orderNumber: z.string(), orderedAt: timestampSchema, completedAt: timestampSchema.nullable(),
  productName: z.string(), platformId: serviceSchema, platformName: z.string(), regionId: regionIdSchema,
  durationDays: z.number().int().nullable(), unitPoints: z.number().int(),
  numberId: uuidSchema, phoneNumber: z.string(),
  serviceStartsAt: timestampSchema, serviceExpiresAt: timestampSchema,
  releasedAt: timestampSchema.nullable(), releaseReason: z.string().nullable(),
  serviceStatus: agentSaleStatusSchema,
  resourceExpiresAt: timestampSchema.nullable(), resourceStatus: z.string(), sourceMissing: z.boolean(),
  delivered: z.number().int().nonnegative(), lastDeliveredAt: timestampSchema.nullable(),
  risks: z.array(agentSaleRiskSchema), buyer: agentShopBuyerRefSchema,
});
export const agentDiagnosisCodeSchema = z.enum([
  'DELIVERED_OK', 'NO_MESSAGE_RECEIVED', 'MESSAGE_UNRECOGNIZED', 'MESSAGE_FOR_OTHER_PLATFORM',
  'DELIVERY_FAILING', 'RESOURCE_EXPIRES_BEFORE_SERVICE', 'RESOURCE_UNAVAILABLE',
  'SHOP_SUSPENDED_WITH_ACTIVE_SERVICES', 'CONNECTION_STALE', 'SERVICE_ENDED',
]);
export const agentTimelineOutcomeSchema = z.union([
  shopDeliveryOutcomeSchema, z.enum(['PENDING', 'NOT_PROCESSED']),
]);
export const agentTimelineAttemptSchema = z.object({
  status: z.enum(['RETRYING', 'FAILED']), attempts: z.number().int().positive(), nextAttemptAt: timestampSchema,
});
export const agentTimelineEntrySchema = z.object({
  at: timestampSchema,
  kind: z.enum(['ORDER_COMPLETED', 'ALLOCATED', 'MESSAGE', 'SERVICE_EXPIRED', 'RELEASED']),
  phoneNumber: z.string().optional(), sender: z.string().optional(), body: z.string().optional(),
  verificationCode: z.string().nullable().optional(),
  outcome: agentTimelineOutcomeSchema.optional(), deliveredToThisOrder: z.boolean().optional(),
  attempt: agentTimelineAttemptSchema.optional(),
});
export const agentSaleDetailSchema = agentSaleSchema.extend({
  timeline: z.array(agentTimelineEntrySchema), diagnosis: z.array(agentDiagnosisCodeSchema),
});
export const agentDeliveriesQuerySchema = paginationQuerySchema.extend({
  // UNRECOGNIZED is a filter-only value: it matches both UNMATCHED and AMBIGUOUS rows.
  outcome: z.union([shopDeliveryOutcomeSchema, z.enum(['RETRYING', 'FAILED', 'UNRECOGNIZED'])]).optional(),
  numberId: uuidSchema.optional(), from: timestampSchema.optional(), to: timestampSchema.optional(),
});
export const agentDeliverySchema = z.object({
  occurredAt: timestampSchema, phoneNumber: z.string(), numberId: uuidSchema,
  sender: z.string(), body: z.string(), verificationCode: z.string().nullable(),
  outcome: z.union([shopDeliveryOutcomeSchema, z.enum(['RETRYING', 'FAILED'])]),
  platformId: serviceSchema.nullable(), platformName: z.string().nullable(),
  orderNumber: z.string().nullable(), allocationId: uuidSchema.nullable(),
  attempt: agentTimelineAttemptSchema.optional(),
});
export type AgentShopAlertKind = z.infer<typeof agentShopAlertKindSchema>;
export type AgentShopAlertSample = z.infer<typeof agentShopAlertSampleSchema>;
export type AgentShopAlert = z.infer<typeof agentShopAlertSchema>;
export type AgentShopOverview = z.infer<typeof agentShopOverviewSchema>;
export type AgentSaleStatus = z.infer<typeof agentSaleStatusSchema>;
export type AgentSaleRisk = z.infer<typeof agentSaleRiskSchema>;
export type AgentSale = z.infer<typeof agentSaleSchema>;
export type AgentDiagnosisCode = z.infer<typeof agentDiagnosisCodeSchema>;
export type AgentTimelineEntry = z.infer<typeof agentTimelineEntrySchema>;
export type AgentSaleDetail = z.infer<typeof agentSaleDetailSchema>;
export type AgentDeliveriesQuery = z.infer<typeof agentDeliveriesQuerySchema>;
export type AgentDelivery = z.infer<typeof agentDeliverySchema>;
