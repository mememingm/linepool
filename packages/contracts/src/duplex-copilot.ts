import { z } from 'zod';

/**
 * Duplex SMS bilingual AI Copilot contracts (Step 1: summarize + ZH->EN draft, SMS only).
 * Draft-only: the Copilot never sends SMS or writes outbound send tables.
 */
const uuid = z.string().uuid();

export const duplexCopilotCategorySchema = z.enum([
  'OTP',
  'SYSTEM_NOTICE',
  'HUMAN',
  'MARKETING',
  'RISK_SUSPECT',
]);
export type DuplexCopilotCategory = z.infer<typeof duplexCopilotCategorySchema>;

export const duplexCopilotCheckHintKindSchema = z.enum([
  'DATE_TIME',
  'AMOUNT',
  'NEGATION',
]);
export type DuplexCopilotCheckHintKind = z.infer<typeof duplexCopilotCheckHintKindSchema>;

/** High-risk semantic item (date/time, amount/number, negation/condition) highlighted for human verification. */
export const duplexCopilotCheckHintSchema = z.object({
  kind: duplexCopilotCheckHintKindSchema,
  value: z.string().trim().min(1).max(120),
  noteZh: z.string().trim().min(1).max(200),
});
export type DuplexCopilotCheckHint = z.infer<typeof duplexCopilotCheckHintSchema>;

/** Context-aware quick reply chip suggestion (draft-only; inserts into composer for human confirmation). */
export const duplexCopilotSuggestedReplySchema = z.object({
  labelZh: z.string().trim().min(1).max(36),
  draftEn: z.string().trim().min(1).max(320),
  backTranslationZh: z.string().trim().min(1).max(320),
});
export type DuplexCopilotSuggestedReply = z.infer<typeof duplexCopilotSuggestedReplySchema>;

export const duplexCopilotToneSchema = z.enum(['NATURAL', 'POLITE', 'BRIEF', 'DECLINE']);
export type DuplexCopilotTone = z.infer<typeof duplexCopilotToneSchema>;

export const duplexCopilotWarningSchema = z.enum([
  'PEER_STOPPED',
  'CANNOT_REPLY',
  'MULTI_SEGMENT_SMS',
  'SEND_DISABLED',
  'CAPABILITY_NO_SEND',
  'LEASE_NOT_ACTIVE',
  'PROMPT_INJECTION_DETECTED',
]);
export type DuplexCopilotWarning = z.infer<typeof duplexCopilotWarningSchema>;

export const duplexCopilotUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});
export type DuplexCopilotUsage = z.infer<typeof duplexCopilotUsageSchema>;

export const duplexCopilotErrorCodes = [
  'COPILOT_UNAVAILABLE',
  'COPILOT_TIMEOUT',
  'COPILOT_INVALID_OUTPUT',
] as const;
export const duplexCopilotErrorCodeSchema = z.enum(duplexCopilotErrorCodes);
export type DuplexCopilotErrorCode = z.infer<typeof duplexCopilotErrorCodeSchema>;

// ---------------------------------------------------------------- summarize
/** POST /api/duplex/leases/:leaseId/threads/:peer/copilot/summarize */
export const duplexCopilotSummarizeInputSchema = z.strictObject({
  /** Optional explicit message IDs within the thread; defaults to the latest 15 non-OTP messages. */
  messageIds: z.array(uuid).min(1).max(30).optional(),
});
export type DuplexCopilotSummarizeInput = z.infer<typeof duplexCopilotSummarizeInputSchema>;

/** Structured model output validated before building the API response. */
export const duplexCopilotModelSummaryOutputSchema = z.object({
  category: duplexCopilotCategorySchema,
  summaryZh: z.string().trim().min(1).max(400),
  needsReply: z.boolean(),
  checkHints: z.array(duplexCopilotCheckHintSchema).max(20).default([]),
  suggestedReplies: z.array(duplexCopilotSuggestedReplySchema).max(3).default([]),
});
export type DuplexCopilotModelSummaryOutput = z.infer<typeof duplexCopilotModelSummaryOutputSchema>;

export const duplexCopilotSummarizeResponseSchema = z.object({
  filteredOtpCount: z.number().int().nonnegative(),
  category: duplexCopilotCategorySchema,
  summaryZh: z.string().trim().min(1).max(400),
  needsReply: z.boolean(),
  checkHints: z.array(duplexCopilotCheckHintSchema).max(20),
  suggestedReplies: z.array(duplexCopilotSuggestedReplySchema).max(3).default([]),
  model: z.string().trim().min(1).max(120),
  latencyMs: z.number().int().nonnegative(),
  usage: duplexCopilotUsageSchema.optional(),
});
export type DuplexCopilotSummarizeResponse = z.infer<typeof duplexCopilotSummarizeResponseSchema>;

// ---------------------------------------------------------------- draft
/** POST /api/duplex/leases/:leaseId/threads/:peer/copilot/draft */
export const duplexCopilotDraftInputSchema = z.strictObject({
  intentZh: z.string().trim().min(1).max(500),
  tone: duplexCopilotToneSchema.default('NATURAL'),
});
export type DuplexCopilotDraftInput = z.infer<typeof duplexCopilotDraftInputSchema>;

/** Structured model output validated before building the API response. */
export const duplexCopilotModelDraftOutputSchema = z.object({
  draftEn: z.string().trim().min(1).max(1600),
  backTranslationZh: z.string().trim().min(1).max(1600),
  checkHints: z.array(duplexCopilotCheckHintSchema).max(20).default([]),
});
export type DuplexCopilotModelDraftOutput = z.infer<typeof duplexCopilotModelDraftOutputSchema>;

export const duplexCopilotDraftResponseSchema = z.object({
  draftId: uuid,
  draftEn: z.string().trim().min(1).max(1600),
  backTranslationZh: z.string().trim().min(1).max(1600),
  checkHints: z.array(duplexCopilotCheckHintSchema).max(20),
  warnings: z.array(duplexCopilotWarningSchema),
  filteredOtpCount: z.number().int().nonnegative(),
  model: z.string().trim().min(1).max(120),
  latencyMs: z.number().int().nonnegative(),
  usage: duplexCopilotUsageSchema,
});
export type DuplexCopilotDraftResponse = z.infer<typeof duplexCopilotDraftResponseSchema>;

// ---------------------------------------------------------------- vision (MMS image / audio analysis)
/** POST /api/duplex/leases/:leaseId/threads/:peer/copilot/vision */
export const duplexCopilotVisionInputSchema = z.strictObject({
  messageId: uuid,
  mediaId: z.string().trim().min(1).max(160).optional(),
  questionZh: z.string().trim().max(300).optional(),
});
export type DuplexCopilotVisionInput = z.infer<typeof duplexCopilotVisionInputSchema>;

export const duplexCopilotModelVisionOutputSchema = duplexCopilotModelSummaryOutputSchema.extend({
  extractedText: z.string().trim().max(600).optional(),
});
export type DuplexCopilotModelVisionOutput = z.infer<typeof duplexCopilotModelVisionOutputSchema>;

export const duplexCopilotVisionResponseSchema = duplexCopilotSummarizeResponseSchema.extend({
  extractedText: z.string().trim().max(600).optional(),
});
export type DuplexCopilotVisionResponse = z.infer<typeof duplexCopilotVisionResponseSchema>;

// ---------------------------------------------------------------- call-brief (Pre-call cheat sheet & follow-up)
/** POST /api/duplex/leases/:leaseId/threads/:peer/copilot/call-brief */
export const duplexCopilotCallBriefInputSchema = z.strictObject({
  goalZh: z.string().trim().max(300).optional(),
});
export type DuplexCopilotCallBriefInput = z.infer<typeof duplexCopilotCallBriefInputSchema>;

export const duplexCopilotCallBriefLineSchema = z.object({
  labelZh: z.string().trim().min(1).max(40),
  sayEn: z.string().trim().min(1).max(320),
  meaningZh: z.string().trim().min(1).max(320),
});
export type DuplexCopilotCallBriefLine = z.infer<typeof duplexCopilotCallBriefLineSchema>;

export const duplexCopilotModelCallBriefOutputSchema = z.object({
  scenarioZh: z.string().trim().min(1).max(120),
  openingEn: z.string().trim().min(1).max(320),
  openingZh: z.string().trim().min(1).max(320),
  keyLines: z.array(duplexCopilotCallBriefLineSchema).min(1).max(5),
  checkHints: z.array(duplexCopilotCheckHintSchema).max(20).default([]),
  followUpDraftEn: z.string().trim().max(320).default(''),
  followUpBackZh: z.string().trim().max(320).default(''),
});
export type DuplexCopilotModelCallBriefOutput = z.infer<typeof duplexCopilotModelCallBriefOutputSchema>;

export const duplexCopilotCallBriefResponseSchema = duplexCopilotModelCallBriefOutputSchema.extend({
  riskFlagged: z.boolean().default(false),
  model: z.string().trim().min(1).max(120),
  latencyMs: z.number().int().nonnegative(),
  usage: duplexCopilotUsageSchema.optional(),
});
export type DuplexCopilotCallBriefResponse = z.infer<typeof duplexCopilotCallBriefResponseSchema>;

// ---------------------------------------------------------------- Batch AI Targeted Reply (100–1,000 contacts scale)
export const duplexCopilotBatchReplyIntentBucketSchema = z.enum([
  'INTERESTED',
  'GENERAL',
  'DECLINE_OPT_OUT',
  'RISK',
  'NO_REPLY_NEEDED',
]);
export type DuplexCopilotBatchReplyIntentBucket = z.infer<typeof duplexCopilotBatchReplyIntentBucketSchema>;

export const duplexCopilotBatchReplyInputSchema = z.strictObject({
  peers: z.array(z.string().trim().min(1).max(40)).min(1).max(50),
  instructionZh: z.string().trim().max(600).default(''),
  tone: duplexCopilotToneSchema.default('NATURAL'),
});
export type DuplexCopilotBatchReplyInput = z.infer<typeof duplexCopilotBatchReplyInputSchema>;

export const duplexCopilotBatchReplyItemSchema = z.object({
  peer: z.string().trim().min(1).max(40),
  status: z.enum(['READY', 'SKIPPED', 'ERROR']),
  intentBucket: duplexCopilotBatchReplyIntentBucketSchema,
  intentLabelZh: z.string().trim().max(40),
  latestInbound: z.string().max(400),
  summaryZh: z.string().max(260),
  draftEn: z.string().max(1600),
  backTranslationZh: z.string().max(600),
  recommendedSend: z.boolean(),
  skipReason: z.string().max(160).nullable(),
});
export type DuplexCopilotBatchReplyItem = z.infer<typeof duplexCopilotBatchReplyItemSchema>;

export const duplexCopilotBatchReplyResponseSchema = z.object({
  items: z.array(duplexCopilotBatchReplyItemSchema),
  model: z.string().trim().min(1).max(120),
  latencyMs: z.number().int().nonnegative(),
});
export type DuplexCopilotBatchReplyResponse = z.infer<typeof duplexCopilotBatchReplyResponseSchema>;
