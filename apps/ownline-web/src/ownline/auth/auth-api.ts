import { z } from 'zod';
import {
  apiErrorSchema, dataResponseSchema,
  forgotPasswordInputSchema, loginInputSchema, registerEmailCodeInputSchema, registerInputSchema, resetPasswordInputSchema, userSchema,
  type ForgotPasswordInput, type LoginInput, type RegisterInput, type ResetPasswordInput, type User,
} from '@westripa/contracts';
import { OwnlineApiError, errorText } from '../api';
import { visitorHeaders } from '../analytics';
import { L } from '../i18n';
import { isAdminReturnPath, isBuyerReturnPath } from '../routes';

const AUTH_TIMEOUT_MS = 15_000;

async function authRequest<T extends z.ZodTypeAny>(
  path: string,
  schema: T,
  options: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal } = {},
): Promise<z.infer<T>> {
  const controller = new AbortController();
  const relayAbort = () => controller.abort(options.signal?.reason);
  const timeout = window.setTimeout(() => controller.abort(new DOMException('Request timeout', 'TimeoutError')), AUTH_TIMEOUT_MS);
  if (options.signal?.aborted) relayAbort();
  options.signal?.addEventListener('abort', relayAbort, { once: true });
  try {
    const response = await fetch(`/api${path}`, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...visitorHeaders(),
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const parsed = apiErrorSchema.safeParse(payload);
      if (parsed.success) {
        const err = parsed.data.error;
        throw new OwnlineApiError(response.status, err.code, err.message, 'details' in err ? err.details : undefined);
      }
      const fallbackCode = response.status === 429 ? 'RATE_LIMITED' : response.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'HTTP_ERROR';
      throw new OwnlineApiError(response.status, fallbackCode, `HTTP ${response.status}`);
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new OwnlineApiError(response.status, 'INVALID_RESPONSE', L('服务返回的数据有误，请稍后重试', 'The service returned an invalid response. Please try again later.'));
    }
    return parsed.data;
  } catch (error) {
    if (error instanceof OwnlineApiError || options.signal?.aborted) throw error;
    if (controller.signal.aborted) {
      throw new OwnlineApiError(0, 'REQUEST_TIMEOUT', L('请求超时，请稍后重试', 'Request timed out. Please try again.'));
    }
    throw new OwnlineApiError(0, 'NETWORK_ERROR', L('无法连接服务，请检查网络后重试', 'Unable to connect. Please check your connection and try again.'));
  } finally {
    window.clearTimeout(timeout);
    options.signal?.removeEventListener('abort', relayAbort);
  }
}

export const authApi = {
  login: (input: LoginInput, signal?: AbortSignal) =>
    authRequest('/auth/login', dataResponseSchema(userSchema), { method: 'POST', body: loginInputSchema.parse(input), signal }).then(r => r.data),
  register: (input: RegisterInput, signal?: AbortSignal) =>
    authRequest('/auth/register', dataResponseSchema(userSchema), { method: 'POST', body: registerInputSchema.parse(input), signal }).then(r => r.data),
  registerEmailRequired: (signal?: AbortSignal) =>
    authRequest('/auth/register/email-code', dataResponseSchema(z.object({ required: z.boolean() })), { signal }).then(r => r.data),
  sendRegisterEmailCode: (email: string, turnstileToken?: string) =>
    authRequest(
      '/auth/register/email-code',
      dataResponseSchema(z.object({ sent: z.literal(true), expiresAt: z.string(), resendAfterSeconds: z.number() })),
      { method: 'POST', body: registerEmailCodeInputSchema.parse({ email, ...(turnstileToken ? { turnstileToken } : {}) }) },
    ).then(r => r.data),
  forgotPassword: (input: ForgotPasswordInput) =>
    authRequest('/auth/forgot-password', dataResponseSchema(z.object({ accepted: z.literal(true) })), { method: 'POST', body: forgotPasswordInputSchema.parse(input) }).then(r => r.data),
  resetPassword: (input: ResetPasswordInput) =>
    authRequest('/auth/reset-password', dataResponseSchema(z.object({ changed: z.literal(true) })), { method: 'POST', body: resetPasswordInputSchema.parse(input) }).then(r => r.data),
};

export function isAgentPath(path: string) {
  return path === '/agent' || path.startsWith('/agent/');
}

/** Trusted site administrators enter management; other PinClode identities enter their own connection viewer; shop hosts stay on buyer pages. */
export function loginDestination(user: User, shopSite = false) {
  const role = user.role;
  if (!shopSite && user.authKind === 'PINCLODE' && role !== 'ADMIN') return '/agent';
  const redirect = new URLSearchParams(window.location.search).get('redirect');
  if (redirect) {
    try {
      const url = new URL(redirect, window.location.origin);
      const localRoute = url.pathname + url.search;
      // A shop host has no agent/admin console, so only the same-origin buyer return paths are usable there.
      const allowed = shopSite ? isBuyerReturnPath(url.pathname) : role === 'ADMIN'
        ? isAdminReturnPath(url.pathname)
        : isBuyerReturnPath(url.pathname);
      if (url.origin === window.location.origin && !url.hash && allowed) return localRoute;
    } catch { /* Invalid return addresses fall back to the role's home page. */ }
  }
  return shopSite ? '/app' : role === 'ADMIN' ? '/admin' : '/app';
}

const AUTH_ERRORS: Record<string, readonly [string, string]> = {
  ACCOUNT_DISABLED: ['账号已被停用，如有疑问请联系客服', 'Your account has been disabled. Please contact support.'],
  INVALID_CREDENTIALS: ['账号或密码不正确', 'Incorrect email or password.'],
  EMAIL_EXISTS: ['该邮箱已注册，可以直接登录', 'This email is already registered. Sign in instead.'],
  EMAIL_INVALID: ['邮箱地址格式有误或暂不支持该邮箱，请检查拼写或换用常用邮箱', 'This email address is invalid or unsupported. Check for typos or use a regular email.'],
  EMAIL_CODE_REQUIRED: ['请先获取并填写邮箱验证码', 'Get and enter the email verification code first.'],
  EMAIL_CODE_INVALID: ['验证码不正确，请检查后重新输入', 'The code is incorrect. Please check and try again.'],
  EMAIL_CODE_EXPIRED: ['验证码已失效，请重新获取', 'The code has expired. Please request a new one.'],
  EMAIL_CODE_TOO_SOON: ['验证码刚发过，请稍等一会儿再获取', 'A code was just sent. Please wait a moment before requesting another.'],
  EMAIL_CODE_LIMIT: ['这个邮箱获取验证码次数太多，请一小时后再试', 'Too many codes for this email. Please try again in an hour.'],
  EMAIL_DISPOSABLE_BLOCKED: ['不支持临时邮箱，请使用常用邮箱', 'Temporary email addresses are not supported. Please use a regular email.'],
  EMAIL_DELIVERY_FAILED: ['验证码邮件发送失败，请检查邮箱地址或稍后再试', 'The verification email could not be sent. Check the address or try again later.'],
  TURNSTILE_REQUIRED: ['请先完成人机验证', 'Please complete the human verification first.'],
  TURNSTILE_FAILED: ['人机验证未通过或已过期，请重试', 'Human verification failed or expired. Please try again.'],
  TURNSTILE_UNAVAILABLE: ['人机验证服务暂时不可用，请稍后重试', 'Verification service is temporarily unavailable. Please retry shortly.'],
  PASSWORD_RECOVERY_UNAVAILABLE: ['邮件找回暂未配置，请联系管理员重置密码', 'Email recovery is unavailable. Please contact an administrator.'],
  INVALID_RESET_TOKEN: ['重置链接无效或已过期，请重新申请', 'The reset link is invalid or expired. Please request a new one.'],
  UNAUTHENTICATED: ['登录已过期，请重新登录', 'Your session has expired. Please sign in again.'],
  AUTH_REQUIRED: ['请先登录后再操作', 'Please sign in to continue.'],
  FORBIDDEN: ['你没有权限进行此操作', 'You do not have permission to perform this action.'],
  RATE_LIMITED: ['操作太频繁，请稍后再试', 'Too many requests. Please try again later.'],
  NETWORK: ['无法连接服务，请检查网络后重试', 'Unable to connect. Please check your connection and try again.'],
  NETWORK_ERROR: ['无法连接服务，请检查网络后重试', 'Unable to connect. Please check your connection and try again.'],
  REQUEST_TIMEOUT: ['请求超时，结果尚未确认，请保留表单并重试', 'The request timed out and the result is unconfirmed. Keep this form and retry.'],
  INVALID_RESPONSE: ['服务返回的数据有误，请稍后重试', 'The service returned an invalid response. Please try again later.'],
  RESPONSE_INVALID: ['服务返回的数据有误，请稍后重试', 'The service returned an invalid response. Please try again later.'],
  INVALID_INPUT: ['输入不符合要求，请检查后重试', 'Please check the information and try again.'],
  VALIDATION_ERROR: ['提交内容不符合要求，请检查后重试', 'Please check the submitted information and try again.'],
  ORIGIN_REJECTED: ['当前访问地址未获服务授权', 'This site is not authorized to access the service.'],
  HTTP_ERROR: ['操作未完成，请稍后重试', 'The action could not be completed. Please try again later.'],
  INTERNAL_ERROR: ['服务暂时不可用，请稍后重试', 'The service is temporarily unavailable. Please try again later.'],
  SERVICE_UNAVAILABLE: ['服务暂时不可用，请稍后重试', 'The service is temporarily unavailable. Please try again later.'],
  DATABASE_UNAVAILABLE: ['服务暂时不可用，请稍后重试', 'The service is temporarily unavailable. Please try again later.'],
  PC_APPLICATION_NOT_ENABLED: ['此 PC 账号尚未开通本站应用，请先在 PC 开通后重新登录', 'This PC account has not enabled this site’s application. Enable it in PC and sign in again.'],
  PC_STATE_INVALID: ['授权请求已过期、已使用或浏览器不匹配，请重新发起登录', 'The authorization request expired, was used, or belongs to another browser. Start sign-in again.'],
  PC_CODE_INVALID: ['授权码已失效，请重新发起 PinClode 登录', 'The authorization code is invalid. Start PinClode sign-in again.'],
  PC_IDENTITY_MISMATCH: ['重新授权必须使用原来的 PC 账号和身份，请重新选择', 'Reauthorization must use the original PC account and identity. Choose that account.'],
  PC_SESSION_CHANGED: ['发起授权的本站登录已变化，请重新发起授权', 'The site session that started authorization has changed. Start authorization again.'],
  PC_AGENT_NOT_ACTIVE: ['此代理身份已暂停或终止，请联系平台', 'This agent identity is suspended or terminated. Contact the platform.'],
  PC_AGENT_REQUIRED: ['请先通过 PinClode 登录代理连接', 'Sign in to your agent connection with PinClode first.'],
  SELF_SERVICE_REQUIRED: ['本站普通账号请使用自营工作台，代理请通过 PinClode 登录', 'Local accounts use the self-service workspace. Agents sign in with PinClode.'],
  PC_AUTH_FAILED: ['PinClode 授权失败，请重新发起登录', 'PinClode authorization failed. Start sign-in again.'],
  PC_CONNECTION_NOT_FOUND: ['原 PC 连接不可用，请联系平台核对', 'The original PC connection is unavailable. Contact the platform.'],
  PC_CONNECTION_MISSING: ['原 PC 连接不存在，请联系平台核对', 'The original PC connection was not found. Contact the platform.'],
  PC_MOCK_UNAVAILABLE: ['当前部署未启用本地模拟授权，请联系管理员核对配置', 'Local simulated authorization is unavailable in this deployment. Contact an administrator.'],
  PC_CALLBACK_MISCONFIGURED: ['本站 PinClode 回调配置不正确，请联系管理员', 'The site’s PinClode callback is misconfigured. Contact an administrator.'],
  PC_SELF_SERVICE_NOT_CONFIGURED: ['本站自营连接尚未配置，请联系管理员完成配置', 'The site’s self-service connection is not configured. Contact an administrator.'],
};

export function authErrorText(cause: unknown): string {
  if (cause instanceof z.ZodError) {
    return L('请检查账号、密码及提交内容', 'Check your account, password and submitted values');
  }
  if (cause instanceof OwnlineApiError) {
    const pair = AUTH_ERRORS[cause.code];
    if (pair) return L(pair[0], pair[1]);
    return errorText(cause);
  }
  return L('操作失败，请重试', 'Operation failed. Please retry.');
}
