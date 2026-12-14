import { z } from 'zod';
import { uuidSchema, timestampSchema, paginationQuerySchema, serviceSchema } from './primitives.js';

const shopDeliveryOutcomeSchema = z.enum(['DELIVERED', 'UNMATCHED', 'AMBIGUOUS', 'NO_BUYER']);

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
