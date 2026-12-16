import { z } from 'zod';

const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });

export const duplexAutopilotBusinessModeSchema = z.enum(['LEAD_GEN', 'PRODUCT_SALES', 'FOLLOWUP_NURTURE']);
export type DuplexAutopilotBusinessMode = z.infer<typeof duplexAutopilotBusinessModeSchema>;

export const duplexAutopilotLineModeSchema = z.enum(['OFF', 'DRAFT', 'AUTOPILOT']);
export type DuplexAutopilotLineMode = z.infer<typeof duplexAutopilotLineModeSchema>;

export const duplexAutopilotToneSchema = z.enum(['NATURAL', 'POLITE', 'BRIEF']);
export type DuplexAutopilotTone = z.infer<typeof duplexAutopilotToneSchema>;

export const duplexAutopilotRiskProfileSchema = z.enum(['CONSERVATIVE', 'BALANCED', 'CUSTOM']);
export type DuplexAutopilotRiskProfile = z.infer<typeof duplexAutopilotRiskProfileSchema>;

export const duplexAutopilotStageSchema = z.enum([
  'NEW', 'ICEBREAK', 'FOLLOWUP_1', 'FOLLOWUP_2',
  'ENGAGED', 'PITCH', 'CLOSING', 'CONVERTED', 'HANDOFF', 'OPT_OUT', 'EXHAUSTED',
]);
export type DuplexAutopilotStage = z.infer<typeof duplexAutopilotStageSchema>;

export const duplexAutopilotCampaignStatusSchema = z.enum(['DRAFT', 'RUNNING', 'PAUSED', 'COMPLETED', 'STOPPED']);
export type DuplexAutopilotCampaignStatus = z.infer<typeof duplexAutopilotCampaignStatusSchema>;

export const duplexAutopilotFaqItemSchema = z.strictObject({
  q: z.string().trim().min(1).max(200),
  a: z.string().trim().min(1).max(500),
});
export type DuplexAutopilotFaqItem = z.infer<typeof duplexAutopilotFaqItemSchema>;

export const duplexAutopilotCtaItemSchema = z.strictObject({
  label: z.string().trim().min(1).max(60),
  value: z.string().trim().min(1).max(200),
  weight: z.number().int().min(1).max(100).default(1),
});
export type DuplexAutopilotCtaItem = z.infer<typeof duplexAutopilotCtaItemSchema>;

export const duplexAutopilotAntiRiskConfigSchema = z.object({
  minProactiveIntervalSec: z.number().int().min(15).max(1800).optional(),
  maxProactiveIntervalSec: z.number().int().min(30).max(3600).optional(),
  minReplyDelaySec: z.number().int().min(10).max(600).optional(),
  maxReplyDelaySec: z.number().int().min(20).max(900).optional(),
  burstBeforeBreak: z.number().int().min(5).max(50).optional(),
  teaBreakMinSec: z.number().int().min(120).max(1800).optional(),
  teaBreakMaxSec: z.number().int().min(180).max(3600).optional(),
  similarityThreshold: z.number().min(0.3).max(0.85).optional(),
  maxDailyProactiveMature: z.number().int().min(10).max(300).optional(),
  zeroReplyPauseThreshold: z.number().int().min(15).max(150).optional(),
  maxOptOutRatePct: z.number().min(1).max(25).optional(),
  allowLinkInPitch: z.boolean().optional(),
}).default({});
export type DuplexAutopilotAntiRiskConfig = z.infer<typeof duplexAutopilotAntiRiskConfigSchema>;

export const duplexAutopilotPlaybookSchema = z.object({
  id: uuid,
  name: z.string(),
  businessMode: duplexAutopilotBusinessModeSchema,
  personaName: z.string(),
  personaRole: z.string(),
  tone: duplexAutopilotToneSchema,
  productSummary: z.string(),
  offerHighlights: z.array(z.string()),
  faqItems: z.array(duplexAutopilotFaqItemSchema),
  forbiddenClaims: z.array(z.string()),
  conversionGoal: z.string(),
  ctaPool: z.array(duplexAutopilotCtaItemSchema),
  icebreakIntentZh: z.string(),
  followupScheduleHours: z.array(z.number().int().positive()),
  followupIntentZh: z.string(),
  handoffIntentThreshold: z.number().int(),
  handoffKeywords: z.array(z.string()),
  sendWindowStartHour: z.number().int(),
  sendWindowEndHour: z.number().int(),
  antiRiskProfile: duplexAutopilotRiskProfileSchema,
  antiRiskConfig: duplexAutopilotAntiRiskConfigSchema,
  enabled: z.boolean(),
  boundLineCount: z.number().int().nonnegative().default(0),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type DuplexAutopilotPlaybook = z.infer<typeof duplexAutopilotPlaybookSchema>;

export const duplexAutopilotPlaybookInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  businessMode: duplexAutopilotBusinessModeSchema.default('LEAD_GEN'),
  personaName: z.string().trim().min(1).max(40).default('Alex'),
  personaRole: z.string().trim().min(1).max(80).default('Account Specialist'),
  tone: duplexAutopilotToneSchema.default('NATURAL'),
  productSummary: z.string().trim().max(2000).default(''),
  offerHighlights: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
  faqItems: z.array(duplexAutopilotFaqItemSchema).max(15).default([]),
  forbiddenClaims: z.array(z.string().trim().min(1).max(160)).max(15).default([]),
  conversionGoal: z.string().trim().max(500).default(''),
  ctaPool: z.array(duplexAutopilotCtaItemSchema).max(30).default([]),
  icebreakIntentZh: z.string().trim().max(800).default(''),
  followupScheduleHours: z.array(z.number().int().min(4).max(336)).max(4).default([24, 72]),
  followupIntentZh: z.string().trim().max(800).default(''),
  handoffIntentThreshold: z.number().int().min(30).max(100).default(80),
  handoffKeywords: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  sendWindowStartHour: z.number().int().min(0).max(23).default(9),
  sendWindowEndHour: z.number().int().min(1).max(24).default(20),
  antiRiskProfile: duplexAutopilotRiskProfileSchema.default('BALANCED'),
  antiRiskConfig: duplexAutopilotAntiRiskConfigSchema.optional(),
  enabled: z.boolean().default(true),
});
export type DuplexAutopilotPlaybookInput = z.infer<typeof duplexAutopilotPlaybookInputSchema>;

export const duplexAutopilotLineConfigSchema = z.object({
  leaseId: uuid,
  numberId: uuid,
  phoneNumber: z.string(),
  memberUserId: uuid,
  memberName: z.string(),
  memberLoginId: z.string(),
  mode: duplexAutopilotLineModeSchema,
  playbookId: uuid.nullable(),
  playbookName: z.string().nullable(),
  warmupStartedAt: timestamp,
  warmupDay: z.number().int().positive(),
  dailyProactiveCap: z.number().int().nonnegative(),
  dailyProactiveCapOverride: z.number().int().nullable(),
  healthScore: z.number().int(),
  consecutiveCarrierErrors: z.number().int().nonnegative(),
  sentToday: z.number().int().nonnegative(),
  proactiveSentToday: z.number().int().nonnegative(),
  repliesToday: z.number().int().nonnegative(),
  optOutsToday: z.number().int().nonnegative(),
  circuitOpenUntil: timestamp.nullable(),
  circuitReason: z.string().nullable(),
  upstreamOnline: z.boolean(),
});
export type DuplexAutopilotLineConfig = z.infer<typeof duplexAutopilotLineConfigSchema>;

export const duplexAutopilotLineBatchConfigureInputSchema = z.strictObject({
  leaseIds: z.array(uuid).min(1).max(500),
  mode: duplexAutopilotLineModeSchema,
  playbookId: uuid.nullable().optional(),
  dailyProactiveCapOverride: z.number().int().min(1).max(500).nullable().optional(),
});
export type DuplexAutopilotLineBatchConfigureInput = z.infer<typeof duplexAutopilotLineBatchConfigureInputSchema>;

export const duplexAutopilotCampaignSchema = z.object({
  id: uuid,
  playbookId: uuid,
  playbookName: z.string(),
  name: z.string(),
  status: duplexAutopilotCampaignStatusSchema,
  leaseIds: z.array(uuid),
  totalLeads: z.number().int().nonnegative(),
  pendingLeads: z.number().int().nonnegative(),
  sentCount: z.number().int().nonnegative(),
  repliedCount: z.number().int().nonnegative(),
  handoffCount: z.number().int().nonnegative(),
  convertedCount: z.number().int().nonnegative(),
  optOutCount: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type DuplexAutopilotCampaign = z.infer<typeof duplexAutopilotCampaignSchema>;

export const duplexAutopilotCampaignCreateInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  playbookId: uuid,
  leaseIds: z.array(uuid).min(1).max(500),
  startImmediately: z.boolean().default(false),
});
export type DuplexAutopilotCampaignCreateInput = z.infer<typeof duplexAutopilotCampaignCreateInputSchema>;

export const duplexAutopilotLeadsImportInputSchema = z.strictObject({
  leads: z.array(z.strictObject({
    peer: z.string().trim().min(7).max(32),
    leadName: z.string().trim().max(80).optional(),
    leadNote: z.string().trim().max(300).optional(),
  })).min(1).max(10000),
});
export type DuplexAutopilotLeadsImportInput = z.infer<typeof duplexAutopilotLeadsImportInputSchema>;

export const duplexAutopilotLeadsImportResultSchema = z.object({
  imported: z.number().int().nonnegative(),
  skippedInvalid: z.number().int().nonnegative(),
  skippedDuplicate: z.number().int().nonnegative(),
  skippedDnc: z.number().int().nonnegative(),
});
export type DuplexAutopilotLeadsImportResult = z.infer<typeof duplexAutopilotLeadsImportResultSchema>;

export const duplexAutopilotThreadSchema = z.object({
  leaseId: uuid,
  phoneNumber: z.string(),
  memberName: z.string(),
  peer: z.string(),
  playbookId: uuid.nullable(),
  playbookName: z.string().nullable(),
  campaignId: uuid.nullable(),
  stage: duplexAutopilotStageSchema,
  intentScore: z.number().int(),
  extractedFacts: z.record(z.string(), z.unknown()),
  deliveredCta: z.string().nullable(),
  aiTurns: z.number().int().nonnegative(),
  humanTakeover: z.boolean(),
  humanTakeoverAt: timestamp.nullable(),
  handoffReason: z.string().nullable(),
  lastAiReasonZh: z.string().nullable(),
  lastReplyZh: z.string().nullable(),
  lastInboundAt: timestamp.nullable(),
  lastAiSentAt: timestamp.nullable(),
  updatedAt: timestamp,
});
export type DuplexAutopilotThread = z.infer<typeof duplexAutopilotThreadSchema>;

export const duplexAutopilotDncItemSchema = z.object({
  peer: z.string(),
  reason: z.string(),
  sourceText: z.string().nullable(),
  createdAt: timestamp,
});
export type DuplexAutopilotDncItem = z.infer<typeof duplexAutopilotDncItemSchema>;

export const duplexAutopilotAuditLogSchema = z.object({
  id: uuid,
  leaseId: uuid.nullable(),
  phoneNumber: z.string().nullable(),
  peer: z.string().nullable(),
  eventType: z.string(),
  stageBefore: z.string().nullable(),
  stageAfter: z.string().nullable(),
  intentScore: z.number().int().nullable(),
  modelUsed: z.string().nullable(),
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  decisionSummaryZh: z.string().nullable(),
  replyPreview: z.string().nullable(),
  riskFlags: z.array(z.string()),
  createdAt: timestamp,
});
export type DuplexAutopilotAuditLog = z.infer<typeof duplexAutopilotAuditLogSchema>;

export const duplexAutopilotOverviewSchema = z.object({
  killSwitch: z.boolean(),
  dailyAiBudgetCalls: z.number().int().positive(),
  aiCallsToday: z.number().int().nonnegative(),
  tokensToday: z.number().int().nonnegative(),
  alertTelegramChatId: z.string().nullable(),
  telegramBotConfigured: z.boolean(),
  autopilotLineCount: z.number().int().nonnegative(),
  circuitOpenLineCount: z.number().int().nonnegative(),
  runningCampaignCount: z.number().int().nonnegative(),
  pendingTaskCount: z.number().int().nonnegative(),
  sentToday: z.number().int().nonnegative(),
  repliesToday: z.number().int().nonnegative(),
  handoffWaitingCount: z.number().int().nonnegative(),
  dncCount: z.number().int().nonnegative(),
});
export type DuplexAutopilotOverview = z.infer<typeof duplexAutopilotOverviewSchema>;

export const duplexAutopilotSettingsUpdateInputSchema = z.strictObject({
  killSwitch: z.boolean().optional(),
  dailyAiBudgetCalls: z.number().int().min(10).max(100000).optional(),
  alertTelegramChatId: z.string().trim().regex(/^-?[0-9]{1,20}$/).nullable().optional(),
}).refine(
  v => v.killSwitch !== undefined || v.dailyAiBudgetCalls !== undefined || v.alertTelegramChatId !== undefined,
  { message: 'Provide at least one setting to update' },
);
export type DuplexAutopilotSettingsUpdateInput = z.infer<typeof duplexAutopilotSettingsUpdateInputSchema>;

/** Lightweight status payload returned to the Flutter employee App for a single assigned lease. */
export const duplexEmployeeAutopilotStatusSchema = z.object({
  lineMode: duplexAutopilotLineModeSchema,
  killSwitch: z.boolean(),
  playbookName: z.string().nullable(),
  circuitReason: z.string().nullable(),
  threads: z.array(z.object({
    peer: z.string(),
    stage: duplexAutopilotStageSchema,
    intentScore: z.number().int(),
    humanTakeover: z.boolean(),
    handoffReason: z.string().nullable(),
    lastAiReasonZh: z.string().nullable(),
    aiTurns: z.number().int().nonnegative(),
  })),
});
export type DuplexEmployeeAutopilotStatus = z.infer<typeof duplexEmployeeAutopilotStatusSchema>;
