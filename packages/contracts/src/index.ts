import { z } from 'zod';
import { uuidSchema, timestampSchema, regionIdSchema, serviceSchema, planIdSchema, paginationQuerySchema, passwordSchema } from './primitives.js';
import { receivingModeSchema, receivingStatusSchema } from './receiving.js';
export * from './primitives.js';
export * from './number-services.js';
export * from './platform-catalog.js';
export * from './recharge.js';
export * from './agent-inventory.js';
export * from './storefront.js';
export * from './once.js';
export * from './pc.js';
export * from './receiving.js';

const timestamp = timestampSchema;
export const listQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(200).default(''),
  region: regionIdSchema.optional(),
});
export const numbersQuerySchema = listQuerySchema.extend({
  status: z.enum(['ACTIVE', 'EXPIRED', 'expiring']).optional(),
  numberId: uuidSchema.optional(),
  allocationId: uuidSchema.optional(),
});
export const inboxQuerySchema = listQuerySchema.extend({
  numberId: uuidSchema.optional(),
  allocationId: uuidSchema.optional(),
  messageId: uuidSchema.optional(),
  unread: z.enum(['true', 'false']).optional(),
});
export const inboxWaitInputSchema = z.strictObject({ allocationId: uuidSchema, waiting: z.boolean() });
export const inboxWaitSchema = z.object({ waitingUntil: timestampSchema.nullable() });
export const pointsQuerySchema = paginationQuerySchema.extend({
  kind: z.enum(['income', 'expense']).optional(),
});
export const paginationSchema = z.object({
  page: z.number().int().positive(), pageSize: z.number().int().positive(),
  totalItems: z.number().int().nonnegative(), totalPages: z.number().int().nonnegative(),
});
export function dataResponseSchema<T extends z.ZodType>(schema: T) {
  return z.object({ data: schema });
}
export function paginatedResponseSchema<T extends z.ZodType>(schema: T) {
  return z.object({ data: z.array(schema), pagination: paginationSchema });
}
export const apiErrorSchema = z.object({ error: z.object({
  code: z.string(), message: z.string(), details: z.unknown().optional(),
}) });
const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const teamUsernameSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._+-]{1,62}[a-z0-9]$/);
const turnstileTokenSchema = z.string().trim().min(1).max(2048).optional();
export const loginInputSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.union([emailSchema, teamUsernameSchema, z.literal('admin')])),
  password: passwordSchema,
  turnstileToken: turnstileTokenSchema,
});
export const registerInputSchema = loginInputSchema.extend({
  email: emailSchema,
  displayName: z.string().trim().min(1).max(80),
  /** 6-digit code from POST /auth/register/email-code; required only where the site enables email verification (OwnLine). */
  emailCode: z.string().regex(/^\d{6}$/).optional(),
});
export const registerEmailCodeInputSchema = z.strictObject({ email: emailSchema, turnstileToken: turnstileTokenSchema });
export type RegisterEmailCodeInput = z.infer<typeof registerEmailCodeInputSchema>;
/** OwnLine email-code sign-in (replaces password-less guests, 2026-12-01): an existing buyer signs in, a new email gets an account. */
export const emailSignInCodeInputSchema = z.strictObject({ email: emailSchema, turnstileToken: turnstileTokenSchema });
export const emailSignInInputSchema = z.strictObject({ email: emailSchema, emailCode: z.string().regex(/^\d{6}$/), claimGuest: z.literal(true).optional() });
export type EmailSignInInput = z.infer<typeof emailSignInInputSchema>;
export const forgotPasswordInputSchema = z.strictObject({ email: emailSchema, turnstileToken: turnstileTokenSchema });
export const resetPasswordInputSchema = z.strictObject({
  token: z.string().regex(/^[a-f0-9]{64}$/), newPassword: passwordSchema,
});
export type ForgotPasswordInput = z.infer<typeof forgotPasswordInputSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordInputSchema>;
export const userSchema = z.object({
  id: uuidSchema, email: z.string(), displayName: z.string(),
  isDemo: z.boolean(), pointsBalance: z.number().int().nonnegative(), createdAt: timestamp,
  role: z.enum(['USER', 'ADMIN']).default('USER'),
  authKind: z.enum(['LOCAL', 'PINCLODE']).default('LOCAL'),
  /** Display-only site user number (U100023). Omitted for PinClode accounts; users.id stays internal. */
  publicNo: z.number().int().positive().optional(),
  agentId: uuidSchema.nullable().default(null),
  /** NoonPing B2B/C2C routing mode: RETAIL (official buyer), TEAM_OWNER (PC agent boss), TEAM_MEMBER (assigned staff). */
  workspaceMode: z.enum(['RETAIL', 'TEAM_OWNER', 'TEAM_MEMBER']).optional(),
  teamName: z.string().nullable().optional(),
  teamAgentId: uuidSchema.nullable().optional(),
});
export const preferencesSchema = z.object({
  expiryNotice: z.boolean(), language: z.literal('zh-CN'),
});
export const preferencesInputSchema = z.strictObject({ expiryNotice: z.boolean() });
export const contactPhoneSchema = z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Use an international phone number, such as +8613812345678');
export const accountProfileInputSchema = z.discriminatedUnion('field', [
  z.strictObject({ field: z.literal('displayName'), displayName: registerInputSchema.shape.displayName }),
  z.strictObject({ field: z.literal('email'), email: emailSchema, currentPassword: loginInputSchema.shape.password }),
  z.strictObject({ field: z.literal('phoneNumber'), phoneNumber: contactPhoneSchema, currentPassword: loginInputSchema.shape.password }),
  z.strictObject({ field: z.literal('password'), newPassword: loginInputSchema.shape.password, currentPassword: loginInputSchema.shape.password }),
]);
export const accountSchema = userSchema.extend({ preferences: preferencesSchema, sandboxEnabled: z.boolean().optional(), phoneNumber: contactPhoneSchema.nullable().default(null) });
export const offerSchema = z.object({
  region: regionIdSchema, service: serviceSchema, plan: planIdSchema,
  name: z.string(), receivingMode: receivingModeSchema.default('HOSTED'),
  durationDays: z.number().int().positive().nullable(), windowMinutes: z.literal(15).nullable().default(null),
  unitPoints: z.number().int().positive(), availableCount: z.number().int().nonnegative(),
  areaCodes: z.array(z.object({ code: z.string().regex(/^[2-9]\d{2}$/), availableCount: z.number().int().nonnegative() })).optional(),
});
export const regionSchema = z.object({
  id: regionIdSchema, name: z.string(), english: z.string(), prefix: z.string(),
  area: z.string(), availableCount: z.number().int().nonnegative(),
});
export const catalogSchema = z.object({
  regions: z.array(regionSchema), services: z.array(serviceSchema), offers: z.array(offerSchema), isDemo: z.literal(true),
  platforms: z.array(z.object({ name: z.string(), slug: z.string(), popular: z.boolean(), available: z.boolean() })).optional(),
});
/** Public home-page summary of what is on sale now; no stock counts (live stock stays behind sign-in). */
export const catalogSummarySchema = z.object({
  platforms: z.array(z.string()), durationsDays: z.array(z.number().int().positive()), minUnitPoints: z.number().int().nonnegative().nullable(),
  regions: z.array(z.object({ id: regionIdSchema, name: z.string(), english: z.string(), prefix: z.string(), area: z.string() })), oneTime: z.boolean(),
});
export const createOrderInputSchema = z.strictObject({
  region: regionIdSchema, service: serviceSchema, plan: planIdSchema,
  receivingMode: receivingModeSchema.default('HOSTED'),
  quantity: z.number().int().min(1).max(10), idempotencyKey: uuidSchema,
  areaCode: z.string().regex(/^[2-9]\d{2}$/).optional(),
}).refine(input => !input.areaCode || input.region === 'us', { message: 'Area code selection is only available for US numbers', path: ['areaCode'] })
  .refine(input => input.receivingMode !== 'ONE_TIME' || input.quantity === 1, { message: 'One-time receiving requires exactly one number per order', path: ['quantity'] });
export const numberSchema = z.object({
  id: uuidSchema, phoneNumber: z.string(), region: regionIdSchema, country: z.string(),
  service: serviceSchema, orderId: uuidSchema.nullable(), status: z.enum(['ACTIVE', 'EXPIRED']),
  allocationId: uuidSchema.optional(),
  source: z.enum(['DIRECT', 'AGENT']).optional(), providedBy: z.string().nullable().optional(),
  assignedAt: timestamp, expiresAt: timestamp, remainingDays: z.number().int().nonnegative(),
  messageCount: z.number().int().nonnegative(), unreadCount: z.number().int().nonnegative(),
  receivingMode: receivingModeSchema.default('HOSTED'), receivingStatus: receivingStatusSchema.nullable().default(null),
  firstMessageId: uuidSchema.nullable().default(null), receivingStartedAt: timestamp.nullable().default(null), receivingEndsAt: timestamp.nullable().default(null),
  isDemo: z.literal(true),
});
export const fulfillmentStatusSchema = z.enum(['PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED']);
export const orderSchema = z.object({
  id: uuidSchema, orderNumber: z.string(), region: regionIdSchema, country: z.string(),
  service: serviceSchema, plan: planIdSchema, planName: z.string(),
  quantity: z.number().int().positive(), unitPoints: z.number().int().positive(),
  totalPoints: z.number().int().positive(), durationDays: z.number().int().positive().nullable(),
  receivingMode: receivingModeSchema.default('HOSTED'), windowMinutes: z.literal(15).nullable().default(null),
  receivingStatus: receivingStatusSchema.nullable().default(null), firstMessageId: uuidSchema.nullable().default(null),
  status: fulfillmentStatusSchema, createdAt: timestamp, completedAt: timestamp.nullable().optional(), isDemo: z.literal(true),
  areaCode: z.string().nullable().optional(),
});
export const orderDetailSchema = orderSchema.extend({ numbers: z.array(numberSchema) });
export const smsSchema = z.object({
  id: uuidSchema, numberId: uuidSchema, phoneNumber: z.string(), sender: z.string(),
  allocationId: uuidSchema.nullable().optional(), platformId: serviceSchema.optional(),
  body: z.string(), verificationCode: z.string().nullable(), receivedAt: timestamp, isRead: z.boolean(),
});
export const markReadInputSchema = z.strictObject({ ids: z.array(uuidSchema).min(1).max(100) });
export const ledgerSchema = z.object({
  id: uuidSchema, type: z.enum(['SEED_CREDIT', 'ORDER_DEBIT', 'ADJUSTMENT', 'RECHARGE', 'ORDER_RESERVE', 'ORDER_CAPTURE', 'ORDER_RELEASE', 'ORDER_REFUND', 'COMPENSATION', 'COMPENSATION_REVOKE', 'REFUND_RESERVE', 'REFUND_CAPTURE', 'REFUND_RELEASE', 'LEGACY_ZERO']),
  delta: z.number().int(), balanceAfter: z.number().int().nonnegative(),
  frozenDelta: z.number().int(), frozenAfter: z.number().int().nonnegative(),
  description: z.string(), referenceId: uuidSchema.nullable(), createdAt: timestamp,
});
export const pointsResponseSchema = z.object({
  data: z.object({ balance: z.number().int().nonnegative(), frozenBalance: z.number().int().nonnegative(), income: z.number().int().nonnegative().optional(), expense: z.number().int().nonnegative().optional(), entries: z.array(ledgerSchema) }),
  pagination: paginationSchema,
});
export const dashboardSchema = z.object({
  pointsBalance: z.number().int().nonnegative(), activeNumbers: z.number().int().nonnegative(),
  expiringNumbers: z.number().int().nonnegative(), unreadMessages: z.number().int().nonnegative(),
  recentOrders: z.array(orderSchema),
  overview: z.object({
    totalNumbers: z.number().int().nonnegative(), totalMessages: z.number().int().nonnegative(), totalOrders: z.number().int().nonnegative(),
    receivedThisMonth: z.number().int().nonnegative(),
    recentNumbers: z.array(numberSchema), recentMessages: z.array(smsSchema),
    daily: z.array(z.object({ date: timestamp, messages: z.number().int().nonnegative(), numbers: z.number().int().nonnegative() })),
  }).optional(),
});
export type LoginInput = z.infer<typeof loginInputSchema>;
export type RegisterInput = z.infer<typeof registerInputSchema>;
export type User = z.infer<typeof userSchema>;
export type CreateOrderInput = z.infer<typeof createOrderInputSchema>;
export type AssignedNumber = z.infer<typeof numberSchema>;
export type Order = z.infer<typeof orderSchema>;
export type OrderDetail = z.infer<typeof orderDetailSchema>;
export type SmsMessage = z.infer<typeof smsSchema>;
export type LedgerEntry = z.infer<typeof ledgerSchema>;
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;
export type ListQuery = z.infer<typeof listQuerySchema>;
export type NumbersQuery = z.infer<typeof numbersQuerySchema>;
export type InboxQuery = z.infer<typeof inboxQuerySchema>;
export type InboxWaitInput = z.infer<typeof inboxWaitInputSchema>;
export type InboxWait = z.infer<typeof inboxWaitSchema>;
export type PointsQuery = z.infer<typeof pointsQuerySchema>;
export type PointsResponse = z.infer<typeof pointsResponseSchema>;
export type Account = z.infer<typeof accountSchema>;
export type AccountProfileInput = z.infer<typeof accountProfileInputSchema>;
export type Catalog = z.infer<typeof catalogSchema>;
export type CatalogSummary = z.infer<typeof catalogSummarySchema>;
export type Dashboard = z.infer<typeof dashboardSchema>;
export type PaginatedResponse<T> = { data: T[]; pagination: z.infer<typeof paginationSchema> };
