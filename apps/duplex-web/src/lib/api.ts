import { z } from 'zod';
import { userSchema, pcAuthStartSchema, pcSessionSchema, type PcAuthStartInput, type User } from '@linepool/contracts';
import {
  ownlineResponses as R, ownlineNumberTakenDetailsSchema, ownlineSiteSchema,
  ownlineBuyerKeyStateSchema, ownlineBuyerKeyCreatedSchema, ownlineBuyerKeyRevokedSchema,
  type OwnlineForwardTargetInput, type OwnlineForwardTargetUpdateInput, type OwnlineForwardVerifyInput, type OwnlineHoldExtendInput,
  type OwnlineHoldInput, type OwnlineRentInput, type OwnlineRenewInput, type OwnlinePackInput,
  type OwnlineRechargeCreateInput, type OwnlineRechargeMockPayInput,
} from '@linepool/contracts/ownline';
import { L } from './i18n';
import { hostingApi } from '../../../ownline-web/src/ownline/hosting/api';
import { officialTeamApi } from '../../../ownline-web/src/ownline/team/api';

/**
 * Duplex talks to the lease-family API. Routes keep the `/api/ownline/*` prefix on purpose: the backend modules are shared
 * (DUPLEX-SITE-PLAN.md §2), and the deployed site decides which database and shop answer.
 */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) { super(message); }
}

const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }) });

type Options = { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown; idempotencyKey?: string; signal?: AbortSignal };

export function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

async function request<T extends z.ZodTypeAny>(path: string, schema: T, options: Options = {}): Promise<z.infer<T>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: options.method ?? 'GET', headers, credentials: 'same-origin', signal: options.signal,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(0, 'NETWORK', L('网络连接失败，请稍后重试', 'Network error, please try again'));
  }
  const text = await response.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* handled below */ }
  if (!response.ok) {
    const parsed = errorSchema.safeParse(json);
    if (parsed.success) throw new ApiError(response.status, parsed.data.error.code, parsed.data.error.message, parsed.data.error.details);
    throw new ApiError(response.status, response.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'REQUEST_FAILED', L('服务暂不可用', 'Service unavailable'));
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new ApiError(response.status, 'RESPONSE_INVALID', L('服务返回了无法识别的数据', 'The service returned unexpected data'));
  return parsed.data;
}

const query = (params: Record<string, string | number | undefined | null>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  return search.size ? `?${search}` : '';
};
const data = <T extends z.ZodTypeAny>(schema: T) => z.object({ data: schema });

export const referralSchema = z.object({
  enabled: z.boolean(), code: z.string().nullable(),
  rule: z.object({ ratePercent: z.number().positive(), rewardDays: z.number().int().positive().nullable(), capPerFriend: z.number().int().positive().nullable(), settleDays: z.number().int().nonnegative() }),
  stats: z.object({ invited: z.number().int().nonnegative(), ordered: z.number().int().nonnegative(), earned: z.number().int().nonnegative(), pending: z.number().int().nonnegative() }),
});
export const referralFriendSchema = z.object({
  id: z.string(), name: z.string(), joinedAt: z.string(), firstOrderAt: z.string().nullable(),
  spentPoints: z.number().int().nonnegative(), earnedPoints: z.number().int().nonnegative(), rewardUntil: z.string().nullable(),
});
export type Referral = z.infer<typeof referralSchema>;

const id = encodeURIComponent;

export const api = {
  // account
  me: (signal?: AbortSignal) => request('/auth/me', data(userSchema), { signal }).then(r => r.data as User),
  login: (email: string, password: string) => request('/auth/login', data(userSchema), { method: 'POST', body: { email, password } }).then(r => r.data as User),
  register: (email: string, password: string, displayName: string) =>
    request('/auth/register', data(userSchema), { method: 'POST', body: { email, password, displayName } }).then(r => r.data as User),
  forgotPassword: (email: string) => request('/auth/forgot-password', data(z.object({ accepted: z.literal(true) })), { method: 'POST', body: { email } }),
  logout: () => request('/auth/logout', data(z.object({ loggedOut: z.boolean() })), { method: 'POST', body: {} }),
  pcStart: (purpose: PcAuthStartInput['purpose'] = 'AGENT_LOGIN') =>
    request('/pc/auth/start', data(pcAuthStartSchema), { method: 'POST', body: { purpose } }).then(r => r.data),
  pcSession: (signal?: AbortSignal) => request('/pc/session', data(pcSessionSchema), { signal }).then(r => r.data),

  // public catalog
  site: (signal?: AbortSignal) => request('/ownline/site', data(ownlineSiteSchema), { signal }).then(r => r.data),
  summary: (signal?: AbortSignal) => request('/ownline/catalog/summary', R.catalogSummary, { signal }).then(r => r.data),
  areas: (signal?: AbortSignal) => request(`/ownline/catalog/areas${query({ country: 'us' })}`, R.areas, { signal }).then(r => r.data),
  numbers: (area: string, cursor?: string | null, signal?: AbortSignal) =>
    request(`/ownline/catalog/numbers${query({ country: 'us', area, cursor, limit: 24 })}`, R.numbers, { signal }).then(r => r.data),
  numberOffer: (numberId: string, signal?: AbortSignal) => request(`/ownline/catalog/numbers/${id(numberId)}`, R.numberOffer, { signal }).then(r => r.data),

  // holds and orders
  hold: (input: OwnlineHoldInput) => request('/ownline/holds', R.hold, { method: 'POST', body: input }).then(r => r.data),
  currentHold: (signal?: AbortSignal) => request('/ownline/holds/current', R.currentHold, { signal }).then(r => r.data),
  releaseHold: (holdId: string) => request(`/ownline/holds/${id(holdId)}`, R.holdRelease, { method: 'DELETE' }).then(r => r.data),
  rent: (input: OwnlineRentInput, key: string) => request('/ownline/orders', R.order, { method: 'POST', body: input, idempotencyKey: key }).then(r => r.data),

  // leases and received messages
  leases: (signal?: AbortSignal) => request('/ownline/leases', R.leases, { signal }).then(r => r.data.items),
  lease: (leaseId: string, signal?: AbortSignal) => request(`/ownline/leases/${id(leaseId)}`, R.leaseDetail, { signal }).then(r => r.data),
  messages: (leaseId: string, cursor?: string | null, signal?: AbortSignal) =>
    request(`/ownline/leases/${id(leaseId)}/messages${query({ cursor })}`, R.messages, { signal }).then(r => r.data),
  markRead: (leaseId: string, ids?: string[]) =>
    request(`/ownline/leases/${id(leaseId)}/messages/read`, R.markRead, { method: 'POST', body: ids ? { ids } : {} }).then(r => r.data),
  renewalOptions: (leaseId: string, signal?: AbortSignal) => request(`/ownline/leases/${id(leaseId)}/renewal-options`, R.renewalOptions, { signal }).then(r => r.data),
  renew: (leaseId: string, input: OwnlineRenewInput, key: string) =>
    request(`/ownline/leases/${id(leaseId)}/renewals`, R.order, { method: 'POST', body: input, idempotencyKey: key }).then(r => r.data),

  // orders, SMS packs, profile
  orders: (cursor?: string | null, signal?: AbortSignal) => request(`/ownline/orders${query({ cursor })}`, R.orders, { signal }).then(r => r.data),
  packs: (signal?: AbortSignal) => request('/ownline/sms-packs', R.packs, { signal }).then(r => r.data.packs),
  buyPack: (leaseId: string, input: OwnlinePackInput, key: string) =>
    request(`/ownline/leases/${id(leaseId)}/sms-packs`, R.order, { method: 'POST', body: input, idempotencyKey: key }).then(r => r.data),
  updateProfile: (displayName: string) => request('/account/profile', data(z.unknown()), { method: 'PATCH', body: { displayName } }),

  // paid number hold (retention only; no receiving period is added)
  holdOptions: (leaseId: string, signal?: AbortSignal) => request(`/ownline/leases/${id(leaseId)}/hold-options`, R.holdOptions, { signal }).then(r => r.data),
  extendHold: (leaseId: string, input: OwnlineHoldExtendInput, key: string) =>
    request(`/ownline/leases/${id(leaseId)}/hold-extensions`, R.order, { method: 'POST', body: input, idempotencyKey: key }).then(r => r.data),

  // code forwarding (verified targets; free). Mock-only bind/challenge controls are deliberately not exposed in Duplex.
  forwardTargets: (signal?: AbortSignal) => request('/ownline/forwarding/targets', R.forwardTargets, { signal }).then(r => r.data),
  createForwardTarget: (input: OwnlineForwardTargetInput) => request('/ownline/forwarding/targets', R.forwardCreate, { method: 'POST', body: input }).then(r => r.data),
  updateForwardTarget: (targetId: string, input: OwnlineForwardTargetUpdateInput) =>
    request(`/ownline/forwarding/targets/${id(targetId)}`, R.forwardTarget, { method: 'PATCH', body: input }).then(r => r.data),
  deleteForwardTarget: (targetId: string) => request(`/ownline/forwarding/targets/${id(targetId)}`, data(z.object({ disabled: z.boolean() })), { method: 'DELETE' }).then(r => r.data),
  verifyForwardTarget: (targetId: string, input: OwnlineForwardVerifyInput) =>
    request(`/ownline/forwarding/targets/${id(targetId)}/verify`, R.forwardTarget, { method: 'POST', body: input }).then(r => r.data),
  testForwardTarget: (targetId: string) => request(`/ownline/forwarding/targets/${id(targetId)}/test`, R.forwardTest, { method: 'POST', body: {} }).then(r => r.data),
  forwardJobs: (signal?: AbortSignal) => request('/ownline/forwarding/jobs', R.forwardJobs, { signal }).then(r => r.data.items),

  // buyer API key (one per account; the secret is shown once)
  buyerKey: (signal?: AbortSignal) => request('/ownline/developer/key', data(ownlineBuyerKeyStateSchema), { signal }).then(r => r.data),
  createBuyerKey: () => request('/ownline/developer/key', data(ownlineBuyerKeyCreatedSchema), { method: 'POST' }).then(r => r.data),
  revokeBuyerKey: () => request('/ownline/developer/key', data(ownlineBuyerKeyRevokedSchema), { method: 'DELETE' }).then(r => r.data),

  // referral (front-end contract: docs/handoff/OWNLINE-REFERRAL-SPEC.md; 404 or REFERRAL_DISABLED means not open yet)
  referral: (signal?: AbortSignal) => request('/ownline/referral', data(referralSchema), { signal }).then(r => r.data),
  referralFriends: (cursor?: string | null, signal?: AbortSignal) =>
    request(`/ownline/referral/friends${query({ cursor })}`, data(z.object({ items: z.array(referralFriendSchema), nextCursor: z.string().nullable() })), { signal }).then(r => r.data),

  // points and recharge
  points: (cursor?: string | null, signal?: AbortSignal) => request(`/ownline/points${query({ cursor })}`, R.points, { signal }).then(r => r.data),
  rechargeOverview: (signal?: AbortSignal) => request('/ownline/recharge', R.rechargeOverview, { signal }).then(r => r.data),
  createRecharge: (input: OwnlineRechargeCreateInput) => request('/ownline/recharge/orders', R.rechargeOrder, { method: 'POST', body: input }).then(r => r.data),
  rechargeOrder: (orderId: string, signal?: AbortSignal) => request(`/ownline/recharge/orders/${id(orderId)}`, R.rechargeOrder, { signal }).then(r => r.data),
  mockRechargePay: (orderId: string, input: OwnlineRechargeMockPayInput) =>
    request(`/ownline/recharge/orders/${id(orderId)}/mock-pay`, R.rechargeOrder, { method: 'POST', body: input }).then(r => r.data),

  ...hostingApi(request),
  ...officialTeamApi(request),

  // Phase 3 AI preferences & context purge (default OFF)
  aiPreferences: (signal?: AbortSignal) => request('/duplex/ai/preferences', data(z.object({
    siteCopilotEnabled: z.boolean(),
    copilotEnabled: z.boolean(),
    inboundPrewarmEnabled: z.boolean(),
    monthlyAiCreditsCap: z.number().int().nonnegative(),
    monthlyUsage: z.object({
      calls: z.number().int().nonnegative(),
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      estimatedCostMicros: z.number().int().nonnegative(),
      filteredSensitiveCount: z.number().int().nonnegative(),
    }),
    teamAiPolicy: z.string().nullable(),
    teamAiAllowed: z.boolean(),
    effectiveCopilotAllowed: z.boolean(),
  })), { signal }).then(r => r.data),
  updateAiPreferences: (input: { copilotEnabled: boolean; inboundPrewarmEnabled?: boolean; consentAccepted?: boolean }) =>
    request('/duplex/ai/preferences', data(z.unknown()), { method: 'PUT', body: input }).then(r => r.data),
  clearAiContext: () => request('/duplex/ai/clear-context', data(z.unknown()), { method: 'POST', body: {} }).then(r => r.data),
};

/** Up to five same-area alternatives carried by NUMBER_TAKEN. */
export function takenAlternatives(error: unknown) {
  if (!(error instanceof ApiError) || error.code !== 'NUMBER_TAKEN') return [];
  const parsed = ownlineNumberTakenDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data.alternatives : [];
}

/** The service answered "this feature is not open" (route absent or explicitly disabled). */
export function isNotOpen(error: unknown) {
  return error instanceof ApiError && (error.status === 404 || /_(DISABLED|NOT_CONFIGURED)$/.test(error.code) || error.code === 'NOT_FOUND');
}

export function isUnauthenticated(error: unknown) {
  return error instanceof ApiError && error.status === 401;
}

/** Buyer-facing wording for a failure; never shows backend text for 5xx. */
export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return L('操作没有完成，请稍后重试', 'That didn’t go through, please try again');
  const messages: Record<string, string> = {
    NETWORK: L('网络连接失败，请稍后重试', 'Network error, please try again'),
    SERVICE_UNAVAILABLE: L('服务暂不可用，请稍后重试', 'Service unavailable, please try again later'),
    UNAUTHENTICATED: L('请先登录', 'Please sign in first'),
    INVALID_CREDENTIALS: L('邮箱或密码不对', 'Wrong email or password'),
    PC_APPLICATION_NOT_ENABLED: L('这个号码服务账号尚未开通本应用，请先开通后重试', 'Enable this application in your number service account, then try again'),
    PC_STATE_INVALID: L('授权已过期或不属于当前浏览器，请重新登录', 'Authorization expired or belongs to another browser. Please sign in again'),
    PC_SESSION_CHANGED: L('登录状态已变化，请重新发起授权', 'Your session changed. Please start authorization again'),
    PC_AGENT_NOT_ACTIVE: L('这个号码提供方账号已停用，请联系管理员', 'This number provider account is disabled. Please contact the administrator'),
    PC_IDENTITY_MISMATCH: L('授权账号与原连接不一致，请使用原账号重试', 'This account differs from the original connection. Please use the original account'),
    PC_REAL_UNAVAILABLE: L('授权登录暂不可用，请稍后重试', 'Authorization is unavailable. Please try again later'),
    PC_AUTH_FAILED: L('授权未完成，请重新登录', 'Authorization did not complete. Please sign in again'),
    PC_TRANSPORT_UNKNOWN: L('授权服务暂时无法连接，请重新登录', 'The authorization service could not be reached. Please sign in again'),
    EMAIL_EXISTS: L('这个邮箱已经注册过了', 'This email is already registered'),
    RATE_LIMITED: L('操作太频繁了，请稍等一会儿', 'Too many attempts, please wait a moment'),
    NUMBER_TAKEN: L('这个号码刚刚被别人租走了', 'Someone just took this number'),
    NUMBER_NOT_FOUND: L('这个号码已经下架', 'This number is no longer available'),
    PLAN_UNAVAILABLE: L('这个号码暂时不能选这个时长', 'This duration isn’t available for this number'),
    PRICE_CHANGED: L('价格刚刚更新了，请确认新价格', 'The price just changed, please confirm it'),
    HOLD_EXPIRED: L('锁定超时，号码已经放回去了', 'Your hold expired and the number was released'),
    HOLD_NOT_FOUND: L('锁定已失效，请重新选号', 'Your hold is no longer valid, please pick again'),
    INSUFFICIENT_POINTS: L('余额不足', 'Not enough balance'),
    LEASE_NOT_RENEWABLE: L('这个号码已过保留期，不能再续租', 'This number is past its hold period'),
    LEASE_NOT_FOUND: L('找不到这个号码', 'Number not found'),
    OFFICIAL_SHOP_NOT_CONFIGURED: L('暂未开售', 'Not on sale yet'),
    SELF_SERVICE_ACCOUNT_REQUIRED: L('请用本站账号购买', 'Please use a site account to buy'),
    VALIDATION_ERROR: L('填写的内容不完整或格式不对', 'Some fields are missing or invalid'),
    IDEMPOTENCY_CONFLICT: L('请求重复了，请刷新后再试', 'Duplicate request, please refresh and retry'),
    RECHARGE_DISABLED: L('充值暂未开放', 'Top-up isn’t open yet'),
    PACK_UNAVAILABLE: L('短信包暂时不能购买', 'Message packs aren’t available right now'),
    AUTH_REQUIRED: L('请先登录', 'Please sign in first'),
    SELF_SERVICE_REQUIRED: L('请用本站账号操作', 'Please use a site account'),
    PINCLODE_LOGIN_REQUIRED: L('请用本站账号操作', 'Please use a site account'),
    ACCOUNT_DISABLED: L('账号已停用，请联系客服', 'This account is disabled, please contact support'),
    ACCOUNT_RESTRICTED: L('账号暂时受限，请联系客服', 'This account is restricted, please contact support'),
    BUYER_INACTIVE: L('账号暂时不能下单，请联系客服', 'This account can’t place orders right now'),
    INVALID_RESET_TOKEN: L('重置链接已失效，请重新申请', 'This reset link has expired, please request a new one'),
    INVALID_CURRENT_PASSWORD: L('当前密码不对', 'Current password is incorrect'),
    PASSWORD_RECOVERY_UNAVAILABLE: L('找回密码暂时不可用，请稍后再试', 'Password recovery is unavailable right now'),
    LEASE_NOT_ACTIVE: L('这个号码不在使用中', 'This number isn’t active'),
    ORDER_NOT_FOUND: L('找不到这笔订单', 'Order not found'),
    RECHARGE_ORDER_NOT_FOUND: L('找不到这笔充值', 'Top-up not found'),
    RECHARGE_AMOUNT_INVALID: L('充值金额不在可选范围内', 'That top-up amount isn’t allowed'),
    RECHARGE_NOT_CONFIGURED: L('充值暂未开放', 'Top-up isn’t open yet'),
    PAYMENT_NOT_CONFIGURED: L('支付暂未开放', 'Payment isn’t open yet'),
    OWNLINE_RECHARGE_UNAVAILABLE: L('充值暂时不可用，请稍后再试', 'Top-up is unavailable right now'),
    PAYMENT_PROVIDER_UNAVAILABLE: L('支付通道暂时不可用，请稍后再试', 'Payment is unavailable right now'),
    PAYMENT_PROVIDER_REJECTED: L('支付没有成功，请换一种方式再试', 'The payment was declined, please try another way'),
    POINT_BALANCE_LIMIT: L('余额已达上限', 'Your balance is at its limit'),
    IDEMPOTENCY_KEY_REQUIRED: L('请求不完整，请刷新后再试', 'Incomplete request, please refresh and retry'),
    LEASE_NOT_HOLDABLE: L('这个号码现在不能保号', 'This number can’t be kept right now'),
    HOLD_LIMIT_EXCEEDED: L('超过可保留的最长天数', 'This would exceed the maximum retention period'),
    FORWARD_DISABLED: L('验证码转发暂未开放', 'Code forwarding isn’t open yet'),
    FORWARD_TARGET_LIMIT: L('最多添加 5 个转发目标', 'You can add up to 5 destinations'),
    FORWARD_NOT_VERIFIED: L('请先验证这个转发目标', 'Verify this destination first'),
    FORWARD_DESTINATION_REJECTED: L('这个地址不受支持，请检查后重试', 'This destination isn’t supported; check it and try again'),
    FORWARD_VERIFY_EXPIRED: L('验证已过期，请重新发送', 'Verification expired; send it again'),
    FORWARD_VERIFY_INVALID: L('验证码不正确，请重试', 'That code is incorrect; try again'),
    FORWARD_TARGET_SCOPE_INVALID: L('这个号码目前不能用于转发', 'This number can’t be used for forwarding right now'),
    FORWARD_DELIVERY_FAILED: L('投递没有完成，请检查目标地址后重试', 'Delivery didn’t complete; check the destination and try again'),
    CLAIM_TOKEN_INVALID: L('托管链接无效，请返回 USIMBox 重新点击一键云托管', 'Invalid hosting link. Please retry from USIMBox'),
    CLAIM_TOKEN_SIGNATURE_INVALID: L('托管链接签名校验失败，请返回 USIMBox 重新发起', 'Hosting link signature failed. Please retry from USIMBox'),
    CLAIM_TOKEN_EXPIRED: L('托管链接已过期（超时已自动解锁），请回到 USIMBox 重新点击云托管', 'Hosting link expired (auto-unlocked). Please restart from USIMBox'),
    CLAIM_OWNED_BY_OTHER_ACCOUNT: L('该 USIMBox 订单已被其他 NoonPing 账号认领', 'This USIMBox order was already claimed by another NoonPing account'),
    CLAIM_TOKEN_REPLAYED: L('该托管链接已被使用', 'This hosting link has already been used'),
    HOSTING_POOL_FULL: L('当前云托管槽位暂满，未消耗您的 LPA 码，请稍后再试', 'Cloud hosting slots are temporarily full. Your LPA was not consumed'),
    TEAM_MANAGED_ACCOUNT: L('团队子员工账号不可认领个人托管卡，请切换个人账号', 'Team member accounts cannot claim personal hosted SIMs'),
    AI_NOT_ENABLED: L('AI 助手默认关闭，请先在侧栏开启并同意数据处理说明', 'AI assistant is off by default; opt in first'),
    TEAM_AI_DISABLED: L('当前团队未开启 AI 助手权限，请联系团队管理员', 'Team AI policy is disabled by your team owner'),
    AI_MONTHLY_QUOTA_EXCEEDED: L('本月 AI 调用额度已用完', 'Monthly AI credit quota reached'),
  };
  return messages[error.code]
    ?? (error.status >= 500 ? messages.SERVICE_UNAVAILABLE! : L(`操作没有完成，请稍后重试（${error.status}）`, `That didn’t go through, please try again (${error.status})`));
}
