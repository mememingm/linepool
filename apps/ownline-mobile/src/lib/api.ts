import { z } from 'zod';
import { userSchema, type User } from '@linepool/contracts';
import { ownlineResponses as R } from '@linepool/contracts/ownline';
import { L } from './i18n';

/** API origin from EXPO_PUBLIC_API_BASE (inlined at bundle time). Never hard-coded: dev, LAN and production differ. */
export const apiBase = (process.env.EXPO_PUBLIC_API_BASE ?? '').replace(/\/+$/, '');
const origin = (() => { try { return apiBase ? new URL(apiBase).origin : ''; } catch { return ''; } })();
export const apiConfigured = origin !== '';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const data = <T extends z.ZodTypeAny>(schema: T) => z.object({ data: schema });

/**
 * The app reuses the website's session cookie: React Native keeps cookies in the platform cookie store, so the
 * server's existing login/session code serves the app unchanged. Mutations carry the site Origin, which the
 * server's origin guard requires (it binds accounts and writes to the host).
 */
async function request<T extends z.ZodTypeAny>(path: string, schema: T, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<z.infer<T>> {
  if (!apiConfigured) throw new ApiError(0, 'NOT_CONFIGURED', L('未配置服务地址', 'The service address is not configured'));
  const headers: Record<string, string> = { Accept: 'application/json', Origin: origin };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  let response: Response;
  try {
    response = await fetch(`${apiBase}/api${path}`, {
      method: init.method ?? 'GET', headers, credentials: 'include',
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', L('网络连接失败，请稍后重试', 'Network error, please try again'));
  }
  const text = await response.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* handled below */ }
  if (!response.ok) {
    const parsed = errorSchema.safeParse(json);
    if (parsed.success) throw new ApiError(response.status, parsed.data.error.code, parsed.data.error.message);
    throw new ApiError(response.status, response.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'REQUEST_FAILED', L('服务暂不可用', 'Service unavailable'));
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new ApiError(response.status, 'RESPONSE_INVALID', L('服务返回了无法识别的数据', 'The service returned unexpected data'));
  return parsed.data;
}

export const api = {
  /** null = signed out. */
  me: async (): Promise<User | null> => {
    try { return (await request('/auth/me', data(userSchema))).data as User; }
    catch (error) { if (error instanceof ApiError && error.status === 401) return null; throw error; }
  },
  login: (email: string, password: string) => request('/auth/login', data(userSchema), { method: 'POST', body: { email, password } }).then(r => r.data as User),
  logout: () => request('/auth/logout', data(z.object({ loggedOut: z.boolean() })), { method: 'POST' }),
  leases: () => request('/ownline/leases', R.leases).then(r => r.data.items),
  messages: (leaseId: string, cursor?: string | null) =>
    request(`/ownline/leases/${encodeURIComponent(leaseId)}/messages${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, R.messages).then(r => r.data),
  markRead: (leaseId: string) => request(`/ownline/leases/${encodeURIComponent(leaseId)}/messages/read`, R.markRead, { method: 'POST', body: {} }).then(r => r.data),
  forwardTargets: () => request('/ownline/forwarding/targets', R.forwardTargets).then(r => r.data),
};

/** Server error codes → readable text; falls back to the server message. */
export function errorText(error: unknown) {
  if (!(error instanceof ApiError)) return L('出了点问题，请重试', 'Something went wrong, please retry');
  const known: Record<string, string> = {
    INVALID_CREDENTIALS: L('邮箱或密码不正确', 'Wrong email or password'),
    RATE_LIMITED: L('尝试太频繁，请稍后再试', 'Too many attempts, try again later'),
    ACCOUNT_DISABLED: L('账号已停用', 'This account is disabled'),
    ORIGIN_REJECTED: L('服务地址与站点不匹配', 'The service address does not match the site'),
    VALIDATION_ERROR: L('请检查填写的内容', 'Please check what you entered'),
  };
  return known[error.code] ?? error.message;
}
