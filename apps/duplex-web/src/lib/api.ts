import { z } from 'zod';
import { userSchema, type User } from '@linepool/contracts';
import {
  ownlineResponses as R, ownlineNumberTakenDetailsSchema, ownlineSiteSchema,
  type OwnlineHoldInput, type OwnlineRentInput, type OwnlineRenewInput, type OwnlinePackInput,
  type OwnlineRechargeCreateInput, type OwnlineRechargeMockPayInput,
} from '@linepool/contracts/ownline';
import { L } from './i18n';

/**
 * Duplex talks to the lease-family API. Routes keep the `/api/ownline/*` prefix on purpose: the backend modules are shared
 * (DUPLEX-SITE-PLAN.md §2), and the deployed site decides which database and shop answer.
 */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) { super(message); }
}

const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }) });

type Options = { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown; idempotencyKey?: string; signal?: AbortSignal };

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
    EMAIL_EXISTS: L('这个邮箱已经注册过了', 'This email is already registered'),
    RATE_LIMITED: L('操作太频繁了，请稍等一会儿', 'Too many attempts, please wait a moment'),
    NUMBER_TAKEN: L('这个号码刚刚被别人租走了', 'Someone just took this number'),
    NUMBER_NOT_FOUND: L('这个号码已经下架', 'This number is no longer available'),
    PLAN_UNAVAILABLE: L('这个号码暂时不能选这个时长', 'This duration isn’t available for this number'),
    PRICE_CHANGED: L('价格刚刚更新了，请确认新价格', 'The price just changed, please confirm it'),
    HOLD_EXPIRED: L('锁定超时，号码已经放回去了', 'Your hold expired and the number was released'),
    HOLD_NOT_FOUND: L('锁定已失效，请重新选号', 'Your hold is no longer valid, please pick again'),
    INSUFFICIENT_POINTS: L('积分不够', 'Not enough points'),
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
    POINT_BALANCE_LIMIT: L('积分余额已达上限', 'Your points balance is at its limit'),
    IDEMPOTENCY_KEY_REQUIRED: L('请求不完整，请刷新后再试', 'Incomplete request, please refresh and retry'),
  };
  return messages[error.code]
    ?? (error.status >= 500 ? messages.SERVICE_UNAVAILABLE! : L(`操作没有完成，请稍后重试（${error.status}）`, `That didn’t go through, please try again (${error.status})`));
}
