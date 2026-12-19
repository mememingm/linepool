import { z } from 'zod';
import { hostingClaimSchema } from '../hosting/api';

const date = z.iso.datetime({ offset: true });
const teamStatus = z.enum(['ACTIVE', 'SUSPENDED']);
const teamAiPolicy = z.enum(['DISABLED', 'COPILOT_ONLY', 'COPILOT_AND_AUTOPILOT']);
const memberStatus = z.enum(['ACTIVE', 'DISABLED']);
const nativeStatus = z.enum(['SUPPORTED', 'UNSUPPORTED', 'UNKNOWN']);

export const officialTeamSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  status: teamStatus,
  maxMembers: z.number().int().nonnegative(),
  maxNumbers: z.number().int().nonnegative(),
  aiPolicy: teamAiPolicy.default('DISABLED'),
  aiDailyBudget: z.number().int().nonnegative().default(500),
  memberCount: z.number().int().nonnegative().default(0),
  hostedCount: z.number().int().nonnegative().default(0),
  createdAt: date,
  updatedAt: date,
});

export const officialTeamOverviewSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: teamStatus,
  maxMembers: z.number().int().nonnegative(),
  maxNumbers: z.number().int().nonnegative(),
  aiPolicy: teamAiPolicy.default('DISABLED'),
  aiDailyBudget: z.number().int().nonnegative().default(500),
  walletPoints: z.number().int().nonnegative(),
  totalHosted: z.number().int().nonnegative(),
  deliveredNumbers: z.number().int().nonnegative(),
  assignedNumbers: z.number().int().nonnegative(),
  unassignedNumbers: z.number().int().nonnegative(),
  pendingDeliveryNumbers: z.number().int().nonnegative(),
  pendingHandoffNumbers: z.number().int().nonnegative(),
  expiringSoonNumbers: z.number().int().nonnegative(),
  memberCount: z.number().int().nonnegative(),
  activeMemberCount: z.number().int().nonnegative(),
  activeHandoverGrants: z.number().int().nonnegative(),
  createdAt: date,
  updatedAt: date,
});

export const officialTeamMemberSchema = z.object({
  userId: z.string(),
  email: z.string(),
  displayName: z.string(),
  publicNo: z.string(),
  label: z.string().nullable(),
  status: memberStatus,
  assignedCount: z.number().int().nonnegative(),
  outboundToday: z.number().int().nonnegative(),
  createdAt: date,
});

export const officialTeamBatchMemberResultSchema = z.object({
  created: z.array(z.object({
    userId: z.string(),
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

export const officialTeamNumberSchema = z.object({
  claim: hostingClaimSchema,
  poolState: z.string(),
  assignment: z.object({
    leaseId: z.string(),
    leaseStatus: z.enum(['ACTIVE', 'HELD']),
    startedAt: date,
    memberUserId: z.string(),
    memberDisplayName: z.string(),
    memberEmail: z.string(),
    memberStatus: memberStatus,
  }).nullable(),
  pendingReassignment: z.object({
    id: z.string(),
    toMemberUserId: z.string(),
    toMemberDisplayName: z.string(),
  }).nullable(),
  priorLeaseCount: z.number().int().nonnegative(),
});

export const officialTeamClaimLeaseSchema = z.object({
  leaseId: z.string(),
  userId: z.string(),
  displayName: z.string(),
  email: z.string(),
  status: z.string(),
  startedAt: date,
  endedAt: date,
  businessPeers: z.array(z.object({
    peer: z.string(),
    messageCount: z.number().int().nonnegative(),
    lastAt: date,
  })),
});

export const officialTeamAssignResultSchema = z.object({
  processed: z.number().int().nonnegative(),
  assigned: z.array(z.object({
    claimId: z.string(),
    leaseId: z.string(),
    phoneNumber: z.string(),
  })),
  skipped: z.array(z.object({
    claimId: z.string(),
    phoneNumber: z.string().nullable(),
    reason: z.string(),
  })),
});

export const officialTeamRevokeResultSchema = z.object({
  processed: z.number().int().nonnegative(),
  skipped: z.array(z.object({
    claimId: z.string(),
    reason: z.string(),
  })),
});

export const officialTeamReassignResultSchema = z.object({
  reassignmentId: z.string(),
  status: z.enum(['PENDING_SIP_REVOKE', 'COMPLETED', 'CANCELLED']),
  claimId: z.string().optional(),
  phoneNumber: z.string().optional(),
  fromLeaseId: z.string().optional(),
  toLeaseId: z.string().nullable(),
  handoverGrantId: z.string().nullable(),
});

export const officialTeamReassignmentItemSchema = z.object({
  id: z.string(),
  claimId: z.string(),
  phoneNumber: z.string().nullable(),
  fromLeaseId: z.string(),
  fromUserId: z.string(),
  fromDisplayName: z.string(),
  toUserId: z.string(),
  toDisplayName: z.string(),
  toLeaseId: z.string().nullable(),
  status: z.enum(['PENDING_SIP_REVOKE', 'COMPLETED', 'CANCELLED']),
  reason: z.string().nullable(),
  handoverRequested: z.boolean(),
  handoverGrantId: z.string().nullable(),
  createdAt: date,
  completedAt: date.nullable(),
});

export const officialTeamHandoverSchema = z.object({
  id: z.string(),
  claimId: z.string(),
  phoneNumber: z.string().nullable(),
  sourceLeaseId: z.string(),
  sourceUserId: z.string(),
  sourceDisplayName: z.string(),
  targetLeaseId: z.string(),
  targetUserId: z.string(),
  targetDisplayName: z.string(),
  scopeFrom: date,
  scopeTo: date,
  allowedPeers: z.array(z.string()).nullable(),
  reason: z.string(),
  expiresAt: date,
  revokedAt: date.nullable(),
  revokeReason: z.string().nullable(),
  active: z.boolean(),
  createdAt: date,
});

export const officialTeamAuditSchema = z.object({
  id: z.string(),
  actorId: z.string().nullable(),
  actorName: z.string().nullable(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string().nullable(),
  reason: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  createdAt: date,
});

export const officialTeamBatchPreviewItemSchema = z.object({
  usimboxOrderId: z.string(),
  iccidMasked: z.string().nullable(),
  planLabel: z.string().nullable(),
  nativePlanExpiresAt: date,
  hasUsDataPlan: z.boolean(),
  nativeMmsStatus: nativeStatus,
  nativeMmsReason: z.string().nullable(),
  nativeVoiceStatus: nativeStatus,
  nativeVoiceReason: z.string().nullable(),
  eligible: z.boolean(),
  ineligibleReason: z.string().nullable(),
});

export const officialTeamBatchPreviewSchema = z.object({
  batchId: z.string(),
  teamId: z.string(),
  teamName: z.string(),
  verificationId: z.string(),
  ownerEmailMasked: z.string(),
  expiresAt: date,
  holdDays: z.number().int().nonnegative(),
  unitPricePoints: z.number().int().nonnegative(),
  eligibleCount: z.number().int().nonnegative(),
  totalPricePoints: z.number().int().nonnegative(),
  walletPoints: z.number().int().nonnegative(),
  canAfford: z.boolean(),
  slotCapacity: z.number().int().nonnegative(),
  teamRemainingQuota: z.number().int().nonnegative(),
  mode: z.enum(['mock', 'real']),
  items: z.array(officialTeamBatchPreviewItemSchema),
});

export const officialTeamBatchSummarySchema = z.object({
  id: z.string(),
  teamId: z.string(),
  usimboxBatchId: z.string(),
  ownerEmailMasked: z.string().nullable(),
  unitPricePoints: z.number().int().nonnegative(),
  totalRequested: z.number().int().nonnegative(),
  status: z.enum(['PROCESSING', 'COMPLETED', 'PARTIAL', 'FAILED']),
  counts: z.object({
    delivered: z.number().int().nonnegative(),
    processing: z.number().int().nonnegative(),
    reconciling: z.number().int().nonnegative(),
    reissueRequired: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }),
  settledPoints: z.number().int().nonnegative(),
  createdAt: date,
  updatedAt: date,
});

export const officialTeamBatchDetailSchema = officialTeamBatchSummarySchema.extend({
  items: z.array(hostingClaimSchema),
});

export const leaseHandoverGrantSchema = z.object({
  id: z.string(),
  scopeFrom: date,
  scopeTo: date,
  allowedPeers: z.array(z.string()).nullable(),
  reason: z.string(),
  expiresAt: date,
  createdAt: date,
});

export const leaseHandoverMessagesSchema = z.object({
  grant: z.object({
    id: z.string(),
    scopeFrom: date,
    scopeTo: date,
    allowedPeers: z.array(z.string()).nullable(),
    reason: z.string(),
    expiresAt: date,
  }),
  peers: z.array(z.string()),
  excludedSensitiveCount: z.number().int().nonnegative(),
  items: z.array(z.object({
    id: z.string(),
    peer: z.string(),
    direction: z.enum(['IN', 'OUT']),
    text: z.string(),
    at: date,
    messageKind: z.string(),
  })),
});

export type OfficialTeamSummary = z.infer<typeof officialTeamSummarySchema>;
export type OfficialTeamOverview = z.infer<typeof officialTeamOverviewSchema>;
export type OfficialTeamMember = z.infer<typeof officialTeamMemberSchema>;
export type OfficialTeamBatchMemberResult = z.infer<typeof officialTeamBatchMemberResultSchema>;
export type OfficialTeamNumber = z.infer<typeof officialTeamNumberSchema>;
export type OfficialTeamClaimLease = z.infer<typeof officialTeamClaimLeaseSchema>;
export type OfficialTeamReassignmentItem = z.infer<typeof officialTeamReassignmentItemSchema>;
export type OfficialTeamHandover = z.infer<typeof officialTeamHandoverSchema>;
export type OfficialTeamAudit = z.infer<typeof officialTeamAuditSchema>;
export type OfficialTeamBatchPreview = z.infer<typeof officialTeamBatchPreviewSchema>;
export type OfficialTeamBatchSummary = z.infer<typeof officialTeamBatchSummarySchema>;
export type OfficialTeamBatchDetail = z.infer<typeof officialTeamBatchDetailSchema>;
export type LeaseHandoverGrant = z.infer<typeof leaseHandoverGrantSchema>;
export type LeaseHandoverMessages = z.infer<typeof leaseHandoverMessagesSchema>;

export type OfficialTeamReassignInput = {
  claimId: string;
  toMemberUserId: string;
  reason?: string;
  handover?: {
    enabled: boolean;
    scopeFrom?: string;
    scopeTo?: string;
    allowedPeers?: string[];
    expiresInDays?: number;
    reason?: string;
  };
};

export type OfficialTeamCreateHandoverInput = {
  claimId: string;
  sourceLeaseId: string;
  targetLeaseId: string;
  scopeFrom: string;
  scopeTo: string;
  allowedPeers?: string[];
  expiresInDays: number;
  reason: string;
};

type Request = <T extends z.ZodTypeAny>(path: string, schema: T, options: {
  method?: 'GET' | 'POST' | 'PATCH'; body?: unknown; signal?: AbortSignal;
}) => Promise<z.infer<T>>;

export interface OfficialTeamApi {
  officialTeams(signal?: AbortSignal): Promise<OfficialTeamSummary[]>;
  createOfficialTeam(name: string): Promise<OfficialTeamSummary>;
  officialTeamOverview(teamId: string, signal?: AbortSignal): Promise<OfficialTeamOverview>;
  updateOfficialTeam(teamId: string, input: string | { name?: string; aiPolicy?: 'DISABLED' | 'COPILOT_ONLY' | 'COPILOT_AND_AUTOPILOT'; aiDailyBudget?: number }): Promise<unknown>;
  freezeOfficialTeam(teamId: string, reason?: string): Promise<{ id: string; status: 'ACTIVE' | 'SUSPENDED' }>;
  unfreezeOfficialTeam(teamId: string, reason?: string): Promise<{ id: string; status: 'ACTIVE' | 'SUSPENDED' }>;
  officialTeamMembers(teamId: string, signal?: AbortSignal): Promise<OfficialTeamMember[]>;
  createOfficialTeamMember(teamId: string, input: { loginId: string; displayName: string; password: string; label?: string }): Promise<OfficialTeamMember>;
  batchCreateOfficialTeamMembers(teamId: string, items: Array<{ loginId: string; displayName: string; label?: string; password?: string }>): Promise<OfficialTeamBatchMemberResult>;
  updateOfficialTeamMember(teamId: string, memberUserId: string, input: { displayName?: string; label?: string | null; status?: 'ACTIVE' | 'DISABLED'; password?: string; revokeNumbers?: boolean }): Promise<OfficialTeamMember>;
  officialTeamNumbers(teamId: string, signal?: AbortSignal): Promise<OfficialTeamNumber[]>;
  officialTeamClaimLeases(teamId: string, claimId: string, signal?: AbortSignal): Promise<OfficialTeamClaimLease[]>;
  assignOfficialTeamNumbers(teamId: string, memberUserId: string, claimIds: string[]): Promise<z.infer<typeof officialTeamAssignResultSchema>>;
  revokeOfficialTeamNumbers(teamId: string, claimIds: string[], reason?: string): Promise<z.infer<typeof officialTeamRevokeResultSchema>>;
  reassignOfficialTeamNumber(teamId: string, input: OfficialTeamReassignInput): Promise<z.infer<typeof officialTeamReassignResultSchema>>;
  officialTeamReassignments(teamId: string, signal?: AbortSignal): Promise<OfficialTeamReassignmentItem[]>;
  completeOfficialTeamReassignment(teamId: string, reassignmentId: string): Promise<z.infer<typeof officialTeamReassignResultSchema>>;
  officialTeamHandovers(teamId: string, signal?: AbortSignal): Promise<OfficialTeamHandover[]>;
  createOfficialTeamHandover(teamId: string, input: OfficialTeamCreateHandoverInput): Promise<unknown>;
  revokeOfficialTeamHandover(teamId: string, grantId: string, reason?: string): Promise<{ id: string; revoked: boolean }>;
  officialTeamAudit(teamId: string, signal?: AbortSignal): Promise<OfficialTeamAudit[]>;
  officialTeamBatchEmailCode(teamId: string, batchToken: string): Promise<{ sent: true; skipped?: boolean }>;
  officialTeamBatchPreview(teamId: string, batchToken: string, emailCode?: string): Promise<OfficialTeamBatchPreview>;
  officialTeamBatchConfirm(teamId: string, input: {
    batchToken: string;
    verificationId: string;
    unitPricePoints: number;
    expectedEligibleCount: number;
    acknowledgedHostingTerms: true;
    acknowledgedPartialSuccess: true;
  }): Promise<OfficialTeamBatchDetail>;
  officialTeamBatches(teamId: string, signal?: AbortSignal): Promise<OfficialTeamBatchSummary[]>;
  officialTeamBatchDetail(teamId: string, batchId: string, signal?: AbortSignal): Promise<OfficialTeamBatchDetail>;
  leaseHandovers(leaseId: string, signal?: AbortSignal): Promise<LeaseHandoverGrant[]>;
  handoverMessages(leaseId: string, grantId: string, peer?: string, signal?: AbortSignal): Promise<LeaseHandoverMessages>;
}

export function officialTeamApi(request: Request): OfficialTeamApi {
  const base = '/duplex/teams';
  const enc = encodeURIComponent;
  const data = <T extends z.ZodTypeAny>(schema: T) => z.object({ data: schema });
  const t = (teamId: string) => `${base}/${enc(teamId)}`;
  return {
    officialTeams: (signal) =>
      request(base, data(z.object({ items: z.array(officialTeamSummarySchema) })), { signal }).then(r => r.data.items),
    createOfficialTeam: (name) =>
      request(base, data(officialTeamSummarySchema), { method: 'POST', body: { name } }).then(r => r.data),
    officialTeamOverview: (teamId, signal) =>
      request(`${t(teamId)}/overview`, data(officialTeamOverviewSchema), { signal }).then(r => r.data),
    updateOfficialTeam: (teamId, input) =>
      request(t(teamId), data(z.unknown()), {
        method: 'PATCH',
        body: typeof input === 'string' ? { name: input } : input,
      }).then(r => r.data),
    freezeOfficialTeam: (teamId, reason) =>
      request(`${t(teamId)}/freeze`, data(z.object({ id: z.string(), status: teamStatus })), { method: 'POST', body: reason ? { reason } : {} }).then(r => r.data),
    unfreezeOfficialTeam: (teamId, reason) =>
      request(`${t(teamId)}/unfreeze`, data(z.object({ id: z.string(), status: teamStatus })), { method: 'POST', body: reason ? { reason } : {} }).then(r => r.data),
    officialTeamMembers: (teamId, signal) =>
      request(`${t(teamId)}/members`, data(z.object({ items: z.array(officialTeamMemberSchema) })), { signal }).then(r => r.data.items),
    createOfficialTeamMember: (teamId, input) =>
      request(`${t(teamId)}/members`, data(officialTeamMemberSchema), { method: 'POST', body: input }).then(r => r.data),
    batchCreateOfficialTeamMembers: (teamId, items) =>
      request(`${t(teamId)}/members/batch`, data(officialTeamBatchMemberResultSchema), { method: 'POST', body: { items } }).then(r => r.data),
    updateOfficialTeamMember: (teamId, memberUserId, input) =>
      request(`${t(teamId)}/members/${enc(memberUserId)}`, data(officialTeamMemberSchema), { method: 'PATCH', body: input }).then(r => r.data),
    officialTeamNumbers: (teamId, signal) =>
      request(`${t(teamId)}/numbers`, data(z.object({ items: z.array(officialTeamNumberSchema) })), { signal }).then(r => r.data.items),
    officialTeamClaimLeases: (teamId, claimId, signal) =>
      request(`${t(teamId)}/claims/${enc(claimId)}/leases`, data(z.object({ items: z.array(officialTeamClaimLeaseSchema) })), { signal }).then(r => r.data.items),
    assignOfficialTeamNumbers: (teamId, memberUserId, claimIds) =>
      request(`${t(teamId)}/assignments/assign`, data(officialTeamAssignResultSchema), { method: 'POST', body: { memberUserId, claimIds } }).then(r => r.data),
    revokeOfficialTeamNumbers: (teamId, claimIds, reason) =>
      request(`${t(teamId)}/assignments/revoke`, data(officialTeamRevokeResultSchema), { method: 'POST', body: { claimIds, ...(reason ? { reason } : {}) } }).then(r => r.data),
    reassignOfficialTeamNumber: (teamId, input) =>
      request(`${t(teamId)}/assignments/reassign`, data(officialTeamReassignResultSchema), { method: 'POST', body: input }).then(r => r.data),
    officialTeamReassignments: (teamId, signal) =>
      request(`${t(teamId)}/reassignments`, data(z.object({ items: z.array(officialTeamReassignmentItemSchema) })), { signal }).then(r => r.data.items),
    completeOfficialTeamReassignment: (teamId, reassignmentId) =>
      request(`${t(teamId)}/reassignments/${enc(reassignmentId)}/complete`, data(officialTeamReassignResultSchema), { method: 'POST', body: {} }).then(r => r.data),
    officialTeamHandovers: (teamId, signal) =>
      request(`${t(teamId)}/handovers`, data(z.object({ items: z.array(officialTeamHandoverSchema) })), { signal }).then(r => r.data.items),
    createOfficialTeamHandover: (teamId, input) =>
      request(`${t(teamId)}/handovers`, data(z.unknown()), { method: 'POST', body: input }).then(r => r.data),
    revokeOfficialTeamHandover: (teamId, grantId, reason) =>
      request(`${t(teamId)}/handovers/${enc(grantId)}/revoke`, data(z.object({ id: z.string(), revoked: z.boolean() })), { method: 'POST', body: reason ? { reason } : {} }).then(r => r.data),
    officialTeamAudit: (teamId, signal) =>
      request(`${t(teamId)}/audit`, data(z.object({ items: z.array(officialTeamAuditSchema) })), { signal }).then(r => r.data.items),
    officialTeamBatchEmailCode: (teamId, batchToken) =>
      request(`${t(teamId)}/hosting/batch/email-code`, data(z.object({ sent: z.literal(true), skipped: z.boolean().optional() })), { method: 'POST', body: { batchToken } }).then(r => r.data),
    officialTeamBatchPreview: (teamId, batchToken, emailCode) =>
      request(`${t(teamId)}/hosting/batch/preview`, data(officialTeamBatchPreviewSchema), {
        method: 'POST',
        body: { batchToken, ...(emailCode?.trim() ? { emailCode: emailCode.trim() } : {}) },
      }).then(r => r.data),
    officialTeamBatchConfirm: (teamId, input) =>
      request(`${t(teamId)}/hosting/batch/confirm`, data(officialTeamBatchDetailSchema), { method: 'POST', body: input }).then(r => r.data),
    officialTeamBatches: (teamId, signal) =>
      request(`${t(teamId)}/hosting/batches`, data(z.object({ items: z.array(officialTeamBatchSummarySchema) })), { signal }).then(r => r.data.items),
    officialTeamBatchDetail: (teamId, batchId, signal) =>
      request(`${t(teamId)}/hosting/batches/${enc(batchId)}`, data(officialTeamBatchDetailSchema), { signal }).then(r => r.data),
    leaseHandovers: (leaseId, signal) =>
      request(`/duplex/leases/${enc(leaseId)}/handovers`, data(z.object({ items: z.array(leaseHandoverGrantSchema) })), { signal }).then(r => r.data.items),
    handoverMessages: (leaseId, grantId, peer, signal) => {
      const qs = peer ? `?peer=${enc(peer)}` : '';
      return request(`/duplex/leases/${enc(leaseId)}/handovers/${enc(grantId)}/messages${qs}`, data(leaseHandoverMessagesSchema), { signal }).then(r => r.data);
    },
  };
}
