import { z } from 'zod';

/**
 * Duplex-only contracts (two-way site on the OwnLine lease family). Re-exported from `@linepool/contracts/ownline`
 * so the shared lease-family schemas can carry optional Duplex fields; OwnLine never sends or receives them.
 */
const timestamp = z.string().datetime({ offset: true });
const uuid = z.string().uuid();
const usPhone = z.string().regex(/^\+1[2-9]\d{2}[2-9]\d{6}$/);

// ---------------------------------------------------------------- capability tiers (migration 077, 087)
/** Cumulative: SEND includes RECEIVE, MMS includes SEND, MMS_VOICE includes MMS (+ audio MMS), VOICE includes MMS_VOICE (+ SIP calling). */
export const duplexCapabilityCodeSchema = z.enum(['RECEIVE', 'SEND', 'MMS', 'MMS_VOICE', 'VOICE']);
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
  'UNDELIVERABLE', 'FAILED', 'UNCERTAIN', 'CANCELLED']);
export type DuplexOutboundStatus = z.infer<typeof duplexOutboundStatusSchema>;
export const duplexMessageKindSchema = z.enum(['SMS', 'MMS']);
export type DuplexMessageKind = z.infer<typeof duplexMessageKindSchema>;
export const duplexMmsMediaTypeSchema = z.enum(['image_text', 'audio', 'video']);
export type DuplexMmsMediaType = z.infer<typeof duplexMmsMediaTypeSchema>;
export const duplexMmsAttachmentSchema = z.object({
  mediaId: z.string(),
  fileName: z.string(),
  contentType: z.string(),
  bytes: z.number().int().nonnegative(),
  url: z.string().optional(),
});
export type DuplexMmsAttachment = z.infer<typeof duplexMmsAttachmentSchema>;
/** POST /api/duplex/leases/:leaseId/messages (supports SMS and MMS) */
export const duplexSendInputSchema = z.strictObject({
  to: usPhone,
  content: z.string().trim().max(4000).default(''),
  messageKind: duplexMessageKindSchema.optional(),
  subject: z.string().trim().max(255).optional(),
  mediaType: duplexMmsMediaTypeSchema.optional(),
  mediaUrls: z.array(z.string().url().refine(v => /^https?:\/\//i.test(v), 'HTTP(S) URL required')).max(5).optional(),
}).superRefine((val, ctx) => {
  const isMms = val.messageKind === 'MMS' || (val.mediaUrls && val.mediaUrls.length > 0);
  if (!isMms) {
    if (val.content.length < 1 || val.content.length > 1600) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['content'], message: 'SMS content must be 1–1600 characters' });
    }
  } else if (val.content.length === 0 && (!val.mediaUrls || val.mediaUrls.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['content'], message: 'MMS requires content or at least one mediaUrl' });
  }
});
export type DuplexSendInput = z.infer<typeof duplexSendInputSchema>;
/** POST /api/duplex/leases/:leaseId/mms-media */
export const duplexMmsUploadInputSchema = z.strictObject({
  fileName: z.string().trim().min(1).max(180),
  contentType: z.enum([
    'image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp',
    'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav',
    'video/mp4',
  ]),
  dataBase64: z.string().min(4).max(7_200_000),
});
export type DuplexMmsUploadInput = z.infer<typeof duplexMmsUploadInputSchema>;
export const duplexMmsUploadSchema = z.object({
  id: uuid, token: z.string(), url: z.string().url(), fileName: z.string(), contentType: z.string(), bytes: z.number().int().positive(),
});
export type DuplexMmsUpload = z.infer<typeof duplexMmsUploadSchema>;
export const duplexOutboundSchema = z.object({
  id: uuid, leaseId: uuid, to: usPhone, content: z.string(), status: duplexOutboundStatusSchema,
  messageKind: duplexMessageKindSchema.optional(),
  subject: z.string().nullable().optional(),
  mediaType: duplexMmsMediaTypeSchema.nullable().optional(),
  mediaUrls: z.array(z.string()).optional(),
  attachments: z.array(duplexMmsAttachmentSchema).optional(),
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
  /** Outbound status when lastDirection is OUT (null for inbound). */
  lastStatus: duplexOutboundStatusSchema.nullable().optional(),
  /** Outbound error code when lastDirection is OUT and failed/uncertain. */
  lastErrorCode: z.string().nullable().optional(),
  /** True when the recipient's latest opt-out/opt-in keyword is a STOP keyword. */
  stopped: z.boolean().optional(),
});
export type DuplexThreadSummary = z.infer<typeof duplexThreadSummarySchema>;
export const duplexThreadItemSchema = z.object({
  id: uuid, direction: z.enum(['IN', 'OUT']), text: z.string(), at: timestamp,
  messageKind: duplexMessageKindSchema.optional(),
  subject: z.string().nullable().optional(),
  mediaType: duplexMmsMediaTypeSchema.nullable().optional(),
  mediaUrls: z.array(z.string()).optional(),
  attachments: z.array(duplexMmsAttachmentSchema).optional(),
  /** Inbound only: ISO timestamp when the buyer read this message (null = unread). */
  readAt: timestamp.nullable().optional(),
  /** Outbound only. */
  status: duplexOutboundStatusSchema.nullable(),
  errorCode: z.string().nullable(),
});
export type DuplexThreadItem = z.infer<typeof duplexThreadItemSchema>;
/** GET /api/duplex/leases/:leaseId/threads/:peer — oldest first, at most the latest 200 items. */
export const duplexThreadSchema = z.object({
  peer: z.string(), canReply: z.boolean(), canSend: z.boolean(), stopped: z.boolean().optional(), items: z.array(duplexThreadItemSchema),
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
  sendEnabled: z.boolean(),
  voiceEnabled: z.boolean(),
  copilotEnabled: z.boolean(),
  updatedAt: timestamp,
  updatedBy: z.string().nullable(),
});
export type DuplexAdminSettings = z.infer<typeof duplexAdminSettingsSchema>;
export const duplexAdminSettingsInputSchema = z.strictObject({
  sendEnabled: z.boolean().optional(),
  voiceEnabled: z.boolean().optional(),
  copilotEnabled: z.boolean().optional(),
  reason: z.string().trim().min(3).max(200),
}).refine(
  value => value.sendEnabled !== undefined || value.voiceEnabled !== undefined || value.copilotEnabled !== undefined,
  { message: 'At least one switch must be provided' },
);
export type DuplexAdminSettingsInput = z.infer<typeof duplexAdminSettingsInputSchema>;

/** Status groups shown to administrators. */
export const duplexAdminSendGroupSchema = z.enum(['IN_FLIGHT', 'DELIVERED', 'SENT', 'FAILED', 'UNCERTAIN']);
export type DuplexAdminSendGroup = z.infer<typeof duplexAdminSendGroupSchema>;
/** GET /api/duplex/admin/stats — "today" uses the site time zone. */
export const duplexAdminSendStatsSchema = z.object({
  sendEnabled: z.boolean(),
  voiceEnabled: z.boolean().optional(),
  copilotEnabled: z.boolean().optional(),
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

/** GET /api/duplex/admin/outbound?group=&leaseSource=&search=&cursor= */
export const duplexAdminOutboundQuerySchema = z.strictObject({
  group: duplexAdminSendGroupSchema.optional(),
  leaseSource: z.enum(['ALL', 'PURCHASE', 'TEAM_ASSIGN', 'USIMBOX_HOSTING']).optional(),
  search: z.string().trim().max(80).optional(),
  cursor: z.string().max(400).optional(),
});
export type DuplexAdminOutboundQuery = z.infer<typeof duplexAdminOutboundQuerySchema>;
export const duplexAdminOutboundSchema = z.object({
  id: uuid, createdAt: timestamp, updatedAt: timestamp, status: duplexOutboundStatusSchema, group: duplexAdminSendGroupSchema,
  errorCode: z.string().nullable(), attempts: z.number().int(), providerMessageId: z.string().nullable(),
  from: z.string(), to: z.string(), content: z.string(),
  messageKind: duplexMessageKindSchema.optional(),
  mediaType: duplexMmsMediaTypeSchema.nullable().optional(),
  mmsSubject: z.string().nullable().optional(),
  attachments: z.array(duplexMmsAttachmentSchema).optional(),
  mediaUrls: z.array(z.string()).optional(),
  stopped: z.boolean().optional(),
  leaseSource: z.enum(['PURCHASE', 'TEAM_ASSIGN', 'USIMBOX_HOSTING']).nullable().optional(),
  buyer: z.object({ id: uuid, publicNo: z.string(), displayName: z.string(), email: z.string() }),
});
export type DuplexAdminOutbound = z.infer<typeof duplexAdminOutboundSchema>;
export const duplexAdminOutboundPageSchema = z.object({ items: z.array(duplexAdminOutboundSchema), nextCursor: z.string().nullable() });
export type DuplexAdminOutboundPage = z.infer<typeof duplexAdminOutboundPageSchema>;

/** POST /api/duplex/admin/sms/:id/retry ; POST /api/duplex/admin/sms/:id/cancel */
export const duplexAdminSmsActionInputSchema = z.strictObject({
  reason: z.string().trim().min(2).max(300).optional(),
});
export type DuplexAdminSmsActionInput = z.infer<typeof duplexAdminSmsActionInputSchema>;
export const duplexAdminSmsActionResultSchema = z.object({
  id: uuid,
  status: duplexOutboundStatusSchema,
  errorCode: z.string().nullable(),
});
export type DuplexAdminSmsActionResult = z.infer<typeof duplexAdminSmsActionResultSchema>;

/** Admin SIP / Voice Ops: GET /api/duplex/admin/voice/numbers/:id ; POST .../force-revoke|suspend|resume */
export const duplexAdminVoiceClientSchema = z.object({
  clientId: z.string(),
  label: z.string().optional(),
  sipUsername: z.string(),
  enabled: z.boolean(),
  inbound: z.boolean(),
  outbound: z.boolean(),
  suspended: z.boolean(),
  effectiveSuspended: z.boolean(),
  activeCalls: z.number().int().nonnegative(),
  createdAt: z.string().nullable().optional(),
});
export type DuplexAdminVoiceClient = z.infer<typeof duplexAdminVoiceClientSchema>;
export const duplexAdminVoiceLeaseStateSchema = z.object({
  leaseId: uuid,
  userId: uuid,
  userPublicNo: z.string(),
  userEmail: z.string(),
  userStatus: z.string(),
  numberId: uuid,
  phoneNumber: z.string(),
  leaseStatus: z.enum(['ACTIVE', 'HELD', 'RELEASED']),
  capabilityTier: duplexCapabilityCodeSchema,
  expiresAt: timestamp,
  holdUntil: timestamp,
  sipRevokedAt: timestamp.nullable(),
  sipRevokeRetryAt: timestamp.nullable(),
  sipRevokeAttempts: z.number().int().nonnegative(),
  sipRevokeOutcome: z.string().nullable(),
  clientId: z.string(),
  revocable: z.boolean().optional(),
  liveClient: duplexAdminVoiceClientSchema.nullable().optional(),
});
export type DuplexAdminVoiceLeaseState = z.infer<typeof duplexAdminVoiceLeaseStateSchema>;
export const duplexAdminVoiceNumberStatusSchema = z.object({
  numberId: uuid,
  phoneNumber: z.string(),
  sourceMissing: z.boolean(),
  resourceStatus: z.string(),
  voiceEnabled: z.boolean(),
  leases: z.array(duplexAdminVoiceLeaseStateSchema),
  liveClients: z.array(duplexAdminVoiceClientSchema),
  carrierError: z.string().nullable(),
});
export type DuplexAdminVoiceNumberStatus = z.infer<typeof duplexAdminVoiceNumberStatusSchema>;
export const duplexAdminVoiceActionInputSchema = z.strictObject({
  reason: z.string().trim().min(3).max(300),
  leaseId: uuid.optional(),
});
export type DuplexAdminVoiceActionInput = z.infer<typeof duplexAdminVoiceActionInputSchema>;

/** GET /api/duplex/admin/tiers — every active shop with its tier prices. */
export const duplexAdminTierShopSchema = z.object({
  shopId: uuid, name: z.string(), kind: z.enum(['OFFICIAL', 'AGENT']),
  /** false = the shop has no own rows and sells at the defaults shown. */
  configured: z.boolean(),
  tiers: z.array(duplexCapabilityOfferSchema),
});
export type DuplexAdminTierShop = z.infer<typeof duplexAdminTierShopSchema>;
/** PUT /api/duplex/admin/tiers/:shopId — all five tiers at once. RECEIVE is always $0 and purchasable. */
export const duplexAdminTiersInputSchema = z.strictObject({
  tiers: z.array(z.strictObject({ code: duplexCapabilityCodeSchema, surchargePer30d: z.number().int().min(0).max(100000),
    purchasable: z.boolean() })).length(5)
    .refine(list => new Set(list.map(t => t.code)).size === 5, 'Each tier exactly once')
    .refine(list => list.every(t => t.code !== 'RECEIVE' || (t.surchargePer30d === 0 && t.purchasable)), 'RECEIVE is free and always on'),
  reason: z.string().trim().min(3).max(200),
});
export type DuplexAdminTiersInput = z.infer<typeof duplexAdminTiersInputSchema>;

// ---------------------------------------------------------------- agent troubleshooting (PinClode agent session)
/** GET /api/duplex/agent/outbound?numberId=&group=&search=&cursor= — scoped strictly to the agent's own connection. */
export const duplexAgentOutboundQuerySchema = z.strictObject({
  numberId: uuid.optional(),
  memberUserId: uuid.optional(),
  group: duplexAdminSendGroupSchema.optional(),
  search: z.string().trim().max(80).optional(),
  cursor: z.string().max(400).optional(),
});
export type DuplexAgentOutboundQuery = z.infer<typeof duplexAgentOutboundQuerySchema>;
export const duplexAgentOutboundSchema = z.object({
  id: uuid, numberId: uuid, createdAt: timestamp, updatedAt: timestamp,
  status: duplexOutboundStatusSchema, group: duplexAdminSendGroupSchema,
  errorCode: z.string().nullable(), attempts: z.number().int(), providerMessageId: z.string().nullable(),
  from: z.string(), to: z.string(), content: z.string(),
  messageKind: duplexMessageKindSchema.optional(),
  mediaType: duplexMmsMediaTypeSchema.nullable().optional(),
  mmsSubject: z.string().nullable().optional(),
  attachments: z.array(duplexMmsAttachmentSchema).optional(),
  mediaUrls: z.array(z.string()).optional(),
  buyer: z.object({ id: uuid, publicNo: z.string(), displayName: z.string() }),
});
export type DuplexAgentOutbound = z.infer<typeof duplexAgentOutboundSchema>;
export const duplexAgentOutboundPageSchema = z.object({
  items: z.array(duplexAgentOutboundSchema),
  nextCursor: z.string().nullable(),
});
export type DuplexAgentOutboundPage = z.infer<typeof duplexAgentOutboundPageSchema>;

/** GET /api/duplex/agent/stats — today's outbound counters scoped to the agent's own connection. */
export const duplexAgentSendStatsSchema = z.object({
  sendEnabled: z.boolean(),
  today: z.object({
    total: z.number().int(), inFlight: z.number().int(), delivered: z.number().int(),
    sent: z.number().int(), failed: z.number().int(), uncertain: z.number().int(),
  }),
  problems24h: z.number().int(),
  stuck: z.number().int(),
});
export type DuplexAgentSendStats = z.infer<typeof duplexAgentSendStatsSchema>;

// ---------------------------------------------------------------- analytics (NoonPing bidirectional activation funnel)
export const duplexFunnelStepSchema = z.enum([
  'app_active',
  'signed_in',
  'got_number',
  'outbound_sms',
  'inbound_reply',
]);
export type DuplexFunnelStep = z.infer<typeof duplexFunnelStepSchema>;
export const duplexFunnelItemSchema = z.object({
  step: duplexFunnelStepSchema,
  people: z.number().int().nonnegative(),
  conversion: z.number().min(0).max(1).nullable(),
});
export type DuplexFunnelItem = z.infer<typeof duplexFunnelItemSchema>;

// ---------------------------------------------------------------- server-side batch jobs (migration 092, lock-screen safe)
export const duplexBatchJobKindSchema = z.enum(['BROADCAST', 'BULK_REPLY']);
export type DuplexBatchJobKind = z.infer<typeof duplexBatchJobKindSchema>;
export const duplexBatchJobStatusSchema = z.enum(['RUNNING', 'PAUSED', 'COMPLETED', 'CANCELLED']);
export type DuplexBatchJobStatus = z.infer<typeof duplexBatchJobStatusSchema>;

export const duplexBatchJobItemInputSchema = z.strictObject({
  to: usPhone,
  content: z.string().trim().max(1600).default(''),
  messageKind: duplexMessageKindSchema.optional(),
  mediaType: duplexMmsMediaTypeSchema.optional(),
  mediaUrls: z.array(z.string().url().refine(v => /^https?:\/\//i.test(v), 'HTTP(S) URL required')).max(1).optional(),
}).superRefine((val, ctx) => {
  const isMms = val.messageKind === 'MMS' || (val.mediaUrls && val.mediaUrls.length > 0);
  if (!isMms && val.content.length < 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['content'], message: 'SMS content is required' });
  } else if (isMms && val.content.length === 0 && (!val.mediaUrls || val.mediaUrls.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['content'], message: 'MMS requires content or mediaUrl' });
  }
});
export type DuplexBatchJobItemInput = z.infer<typeof duplexBatchJobItemInputSchema>;

export const duplexBatchJobCreateInputSchema = z.strictObject({
  kind: duplexBatchJobKindSchema,
  title: z.string().trim().max(120).optional(),
  intervalSec: z.number().int().min(3).max(30).default(3),
  items: z.array(duplexBatchJobItemInputSchema).min(1).max(1000),
});
export type DuplexBatchJobCreateInput = z.infer<typeof duplexBatchJobCreateInputSchema>;

export const duplexBatchJobSchema = z.object({
  id: uuid,
  leaseId: uuid,
  kind: duplexBatchJobKindSchema,
  title: z.string(),
  status: duplexBatchJobStatusSchema,
  intervalSec: z.number().int().positive(),
  totalCount: z.number().int().nonnegative(),
  sentCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  pendingCount: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  completedAt: timestamp.nullable(),
});
export type DuplexBatchJob = z.infer<typeof duplexBatchJobSchema>;

export const duplexBatchJobsSchema = z.object({
  items: z.array(duplexBatchJobSchema),
});
export type DuplexBatchJobs = z.infer<typeof duplexBatchJobsSchema>;

// ---------------------------------------------------------------- B2B team workspace (migration 094)
export const duplexWorkspaceModeSchema = z.enum(['RETAIL', 'TEAM_OWNER', 'TEAM_MEMBER']);
export type DuplexWorkspaceMode = z.infer<typeof duplexWorkspaceModeSchema>;

const teamLoginIdSchema = z.string().trim().toLowerCase().refine(
  v => /^[a-z0-9][a-z0-9._+-]{1,62}[a-z0-9]$/.test(v) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
  'Use a valid email or 3–64 char username (a-z, 0-9, ., _, +, -)',
);

export const duplexTeamMemberSchema = z.object({
  userId: uuid,
  email: z.string(),
  displayName: z.string(),
  publicNo: z.string(),
  label: z.string().nullable(),
  status: z.enum(['ACTIVE', 'DISABLED']),
  assignedCount: z.number().int().nonnegative(),
  outboundToday: z.number().int().nonnegative(),
  createdAt: timestamp,
});
export type DuplexTeamMember = z.infer<typeof duplexTeamMemberSchema>;

export const duplexTeamMemberCreateInputSchema = z.strictObject({
  loginId: teamLoginIdSchema,
  displayName: z.string().trim().min(1).max(60),
  password: z.string().min(8).max(72),
  label: z.string().trim().max(60).optional(),
});
export type DuplexTeamMemberCreateInput = z.infer<typeof duplexTeamMemberCreateInputSchema>;

export const duplexTeamMemberBatchCreateItemSchema = z.strictObject({
  loginId: teamLoginIdSchema,
  displayName: z.string().trim().min(1).max(60),
  password: z.string().min(8).max(72).optional(),
  label: z.string().trim().max(60).optional(),
});

export const duplexTeamMemberBatchCreateInputSchema = z.strictObject({
  items: z.array(duplexTeamMemberBatchCreateItemSchema).min(1).max(300),
});
export type DuplexTeamMemberBatchCreateInput = z.infer<typeof duplexTeamMemberBatchCreateInputSchema>;

export const duplexTeamMemberBatchCreateResultSchema = z.object({
  created: z.array(z.object({
    userId: uuid,
    email: z.string(),
    displayName: z.string(),
    publicNo: z.string(),
    label: z.string().nullable(),
    password: z.string(),
  })),
  skipped: z.array(z.object({
    loginId: z.string(),
    reason: z.string(),
  })),
});
export type DuplexTeamMemberBatchCreateResult = z.infer<typeof duplexTeamMemberBatchCreateResultSchema>;

export const duplexTeamMemberUpdateInputSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(60).optional(),
  label: z.string().trim().max(60).nullable().optional(),
  password: z.string().min(8).max(72).optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  revokeNumbers: z.boolean().optional(),
}).refine(
  v => v.displayName !== undefined || v.label !== undefined || v.password !== undefined || v.status !== undefined,
  { message: 'At least one field must be provided' },
);
export type DuplexTeamMemberUpdateInput = z.infer<typeof duplexTeamMemberUpdateInputSchema>;

export const duplexTeamOverviewSchema = z.object({
  agentId: uuid,
  teamName: z.string(),
  enabled: z.boolean(),
  maxMembers: z.number().int().positive(),
  maxAssignedNumbers: z.number().int().positive(),
  walletPoints: z.number().int().nonnegative(),
  totalNumbers: z.number().int().nonnegative(),
  assignedNumbers: z.number().int().nonnegative(),
  unassignedNumbers: z.number().int().nonnegative(),
  entitledNumbers: z.number().int().nonnegative(),
  memberCount: z.number().int().nonnegative(),
  activeMemberCount: z.number().int().nonnegative(),
  tiers: z.array(duplexCapabilityOfferSchema),
});
export type DuplexTeamOverview = z.infer<typeof duplexTeamOverviewSchema>;

export const duplexTeamEntitlementQuoteInputSchema = z.strictObject({
  numberIds: z.array(uuid).min(1).max(1000),
  capability: duplexCapabilityCodeSchema,
  days: z.number().int().min(1).max(365).default(30),
});
export type DuplexTeamEntitlementQuoteInput = z.infer<typeof duplexTeamEntitlementQuoteInputSchema>;

export const duplexTeamEntitlementQuoteSchema = z.object({
  capability: duplexCapabilityCodeSchema,
  days: z.number().int().positive(),
  unitPoints: z.number().int().nonnegative(),
  eligibleCount: z.number().int().nonnegative(),
  totalPoints: z.number().int().nonnegative(),
  walletPoints: z.number().int().nonnegative(),
  canAfford: z.boolean(),
  ineligible: z.array(z.object({
    numberId: uuid,
    phoneNumber: z.string(),
    reason: z.string(),
  })),
});
export type DuplexTeamEntitlementQuote = z.infer<typeof duplexTeamEntitlementQuoteSchema>;

export const duplexTeamEntitlementPurchaseInputSchema = z.strictObject({
  numberIds: z.array(uuid).min(1).max(1000),
  capability: duplexCapabilityCodeSchema,
  days: z.number().int().min(1).max(365).default(30),
  expectedTotalPoints: z.number().int().nonnegative().optional(),
  skipIneligible: z.boolean().default(false),
});
export type DuplexTeamEntitlementPurchaseInput = z.infer<typeof duplexTeamEntitlementPurchaseInputSchema>;

export const duplexTeamEntitlementOrderSchema = z.object({
  id: uuid,
  orderNo: z.string(),
  capability: duplexCapabilityCodeSchema,
  days: z.number().int().positive(),
  numberCount: z.number().int().positive(),
  unitPoints: z.number().int().nonnegative(),
  totalPoints: z.number().int().nonnegative(),
  walletPointsAfter: z.number().int().nonnegative().optional(),
  createdAt: timestamp,
});
export type DuplexTeamEntitlementOrder = z.infer<typeof duplexTeamEntitlementOrderSchema>;

export const duplexTeamAssignInputSchema = z.strictObject({
  memberUserId: uuid,
  numberIds: z.array(uuid).min(1).max(1000).optional(),
  randomCount: z.number().int().min(1).max(1000).optional(),
  area: z.string().regex(/^[2-9]\d{2}$/).optional(),
  minCapability: duplexCapabilityCodeSchema.optional(),
}).refine(
  v => (v.numberIds && v.numberIds.length > 0) !== (v.randomCount !== undefined),
  { message: 'Provide either numberIds or randomCount' },
);
export type DuplexTeamAssignInput = z.infer<typeof duplexTeamAssignInputSchema>;

export const duplexTeamRevokeInputSchema = z.strictObject({
  numberIds: z.array(uuid).min(1).max(1000),
});
export type DuplexTeamRevokeInput = z.infer<typeof duplexTeamRevokeInputSchema>;

export const duplexTeamReassignInputSchema = z.strictObject({
  numberIds: z.array(uuid).min(1).max(1000),
  toMemberUserId: uuid,
});
export type DuplexTeamReassignInput = z.infer<typeof duplexTeamReassignInputSchema>;

export const duplexTeamAssignResultSchema = z.object({
  processed: z.number().int().nonnegative(),
  skipped: z.array(z.object({ numberId: uuid, phoneNumber: z.string(), reason: z.string() })),
});
export type DuplexTeamAssignResult = z.infer<typeof duplexTeamAssignResultSchema>;

export const duplexAdminTeamsQuerySchema = z.strictObject({
  search: z.string().trim().max(120).optional(),
  enabled: z.enum(['ALL', 'true', 'false']).optional(),
});
export type DuplexAdminTeamsQuery = z.infer<typeof duplexAdminTeamsQuerySchema>;

export const duplexAdminTeamSchema = z.object({
  agentId: uuid,
  agentName: z.string(),
  bossUserId: uuid,
  bossAccountStatus: z.enum(['ACTIVE', 'DISABLED']),
  isOfficialShopOwner: z.boolean().optional(),
  teamName: z.string(),
  enabled: z.boolean(),
  maxMembers: z.number().int().positive(),
  maxAssignedNumbers: z.number().int().positive(),
  connectionStatus: z.string().nullable(),
  walletPoints: z.number().int().nonnegative(),
  totalNumbers: z.number().int().nonnegative(),
  assignedNumbers: z.number().int().nonnegative(),
  entitledNumbers: z.number().int().nonnegative(),
  memberCount: z.number().int().nonnegative(),
  outboundToday: z.number().int().nonnegative(),
  updatedAt: timestamp.nullable(),
});
export type DuplexAdminTeam = z.infer<typeof duplexAdminTeamSchema>;

export const duplexAdminTeamUpdateInputSchema = z.strictObject({
  enabled: z.boolean().optional(),
  teamName: z.string().trim().min(1).max(60).optional(),
  maxMembers: z.number().int().min(1).max(1000).optional(),
  maxAssignedNumbers: z.number().int().min(1).max(50000).optional(),
  reason: z.string().trim().min(2).max(200),
}).refine(
  v => v.enabled !== undefined || v.teamName !== undefined || v.maxMembers !== undefined || v.maxAssignedNumbers !== undefined,
  { message: 'At least one setting must be provided' },
);
export type DuplexAdminTeamUpdateInput = z.infer<typeof duplexAdminTeamUpdateInputSchema>;

export * from './duplex-copilot.js';
export * from './duplex-autopilot.js';
