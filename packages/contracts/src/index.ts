import { z } from 'zod';
import { uuidSchema, timestampSchema, paginationQuerySchema, passwordSchema } from './primitives.js';
export * from './primitives.js';
export * from './recharge.js';
export * from './pc.js';

const timestamp = timestampSchema;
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

export type LoginInput = z.infer<typeof loginInputSchema>;
export type RegisterInput = z.infer<typeof registerInputSchema>;
export type User = z.infer<typeof userSchema>;
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;
export type Account = z.infer<typeof accountSchema>;
export type AccountProfileInput = z.infer<typeof accountProfileInputSchema>;
export type PaginatedResponse<T> = { data: T[]; pagination: z.infer<typeof paginationSchema> };
