import { StorefrontApiError } from './errors.js';
import type {
  BuyerKeyCreated,
  BuyerKeyState,
  CatalogAreas,
  CatalogSummary,
  CatalogTierStock,
  EmailCodeSentResult,
  ForwardCreateResponse,
  ForwardJob,
  ForwardTarget,
  ForwardTargetsResponse,
  ForwardTestResponse,
  HoldOptions,
  InboxMessage,
  LeaseDetail,
  MessagesPage,
  NumberHold,
  NumberOffer,
  NumbersPage,
  OrdersPage,
  PasswordResetResult,
  PointsLedger,
  RechargeOrder,
  RechargeOverview,
  RechargeRecordsPage,
  ReferralFriendsPage,
  ReferralOverview,
  RenewalOptions,
  RequestCallOptions,
  SmsPack,
  StorefrontClient,
  StorefrontLease,
  StorefrontOrder,
  StorefrontSite,
  StorefrontUser,
} from './types.js';

export interface StorefrontClientConfig {
  /**
   * Base origin or prefix. Defaults to `''` (relative `/api/storefront/v1/...`).
   * Browser storefronts MUST use same-origin reverse proxy (`baseUrl: ''`) so `SameSite=Lax` cookies,
   * CORS, and `OriginGuard` work with the registered domain's `Host` header.
   * Non-empty `baseUrl` is intended for server-side / BFF / native clients.
   */
  baseUrl?: string;
  /** API path prefix. Defaults to `/api/storefront/v1`. */
  apiPrefix?: string;
  /** Fetch credentials policy. Defaults to `'same-origin'`. */
  credentials?: RequestCredentials;
  /** Extra headers attached to every request (e.g. visitor/install telemetry or custom gateway headers). */
  headers?: Record<string, string> | (() => Record<string, string>);
  /** Custom fetch implementation (useful for Node/SSR or instrumentation). */
  fetch?: typeof globalThis.fetch;
}

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

interface RawRequestOptions extends RequestCallOptions {
  method?: HttpMethod;
  body?: unknown;
  requireIdempotencyKey?: boolean;
}

function encodeQuery(params?: Record<string, string | number | undefined | null>): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  return search.size ? `?${search.toString()}` : '';
}

function extractApiError(payload: unknown): { code: string; message: string; details?: unknown } | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const err = (payload as { error?: unknown }).error;
  if (!err || typeof err !== 'object') return null;
  const code = (err as { code?: unknown }).code;
  const message = (err as { message?: unknown }).message;
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  return { code, message, details: (err as { details?: unknown }).details };
}

function unwrapData<T>(payload: unknown, status: number): T {
  if (!payload || typeof payload !== 'object' || !('data' in payload)) {
    throw new StorefrontApiError(status, 'RESPONSE_INVALID', 'The service returned unexpected data');
  }
  return (payload as { data: T }).data;
}

const enc = encodeURIComponent;

/**
 * Create a zero-dependency typed HTTP client for Westripa Storefront API v1.
 * Works in browsers, React/Vite, Next.js, Astro, and Node 22+.
 */
export function createStorefrontClient(config: StorefrontClientConfig = {}): StorefrontClient {
  const baseUrl = (config.baseUrl ?? '').replace(/\/+$/, '');
  const prefix = (config.apiPrefix ?? '/api/storefront/v1').replace(/\/+$/, '');
  const credentials = config.credentials ?? 'same-origin';
  const fetchImpl = config.fetch ?? globalThis.fetch.bind(globalThis);

  async function requestRaw<T>(path: string, options: RawRequestOptions = {}): Promise<T> {
    const extraHeaders = typeof config.headers === 'function' ? config.headers() : (config.headers ?? {});
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...extraHeaders,
    };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    const idempotency = options.idempotencyKey?.trim();
    if (options.requireIdempotencyKey && !idempotency) {
      throw new StorefrontApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Pass an explicit idempotencyKey bound to this operation so retries cannot double-charge',
      );
    }
    if (idempotency) headers['Idempotency-Key'] = idempotency;

    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${prefix}${path}`, {
        method: options.method ?? 'GET',
        headers,
        credentials,
        signal: options.signal,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      throw new StorefrontApiError(0, 'NETWORK', 'Network error, please try again');
    }

    const text = await response.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* handled below */
    }

    if (!response.ok) {
      const apiErr = extractApiError(json);
      if (apiErr) throw new StorefrontApiError(response.status, apiErr.code, apiErr.message, apiErr.details);
      throw new StorefrontApiError(
        response.status,
        response.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'REQUEST_FAILED',
        response.status >= 500 ? 'Service unavailable' : 'Request failed',
      );
    }

    return json as T;
  }

  async function requestData<T>(path: string, options?: RawRequestOptions): Promise<T> {
    const raw = await requestRaw<unknown>(path, options);
    return unwrapData<T>(raw, 200);
  }

  return {
    site: {
      get: options => requestData<StorefrontSite>('/site', options),
      openapi: options => requestRaw<Record<string, unknown>>('/openapi.json', options),
    },
    auth: {
      me: options => requestData<StorefrontUser>('/auth/me', options),
      login: (input, options) => requestData<StorefrontUser>('/auth/login', { ...options, method: 'POST', body: input }),
      register: (input, options) => requestData<StorefrontUser>('/auth/register', { ...options, method: 'POST', body: input }),
      registerEmailCodeRequirement: options => requestData<{ required: boolean }>('/auth/register/email-code', options),
      sendRegisterEmailCode: (input, options) =>
        requestData<EmailCodeSentResult>('/auth/register/email-code', { ...options, method: 'POST', body: input }),
      sendEmailSignInCode: (input, options) =>
        requestData<EmailCodeSentResult>('/auth/email-signin/code', { ...options, method: 'POST', body: input }),
      emailSignIn: (input, options) =>
        requestData<StorefrontUser>('/auth/email-signin', { ...options, method: 'POST', body: input }),
      forgotPassword: (input, options) =>
        requestData<{ accepted: boolean }>('/auth/forgot-password', { ...options, method: 'POST', body: input }),
      resetPassword: (input, options) =>
        requestData<PasswordResetResult>('/auth/reset-password', { ...options, method: 'POST', body: input }),
      logout: options => requestData<{ loggedOut: boolean }>('/auth/logout', { ...options, method: 'POST', body: {} }),
      updateProfile: (input, options) =>
        requestData<StorefrontUser>('/auth/profile', { ...options, method: 'PATCH', body: input }),
    },
    catalog: {
      summary: options => requestData<CatalogSummary>('/catalog/summary', options),
      areas: (params, options) =>
        requestData<CatalogAreas>(`/catalog/areas${encodeQuery({ country: params?.country ?? 'us' })}`, options),
      tiers: (params, options) =>
        requestData<CatalogTierStock>(`/catalog/tiers${encodeQuery({ area: params?.area })}`, options),
      pick: (input, options) =>
        requestData<{ numberId: string }>('/catalog/pick', { ...options, method: 'POST', body: input }),
      numbers: (params, options) =>
        requestData<NumbersPage>(
          `/catalog/numbers${encodeQuery({
            country: params?.country ?? 'us',
            area: params?.area,
            digits: params?.digits,
            cursor: params?.cursor,
            limit: params?.limit,
          })}`,
          options,
        ),
      numberOffer: (numberId, options) => requestData<NumberOffer>(`/catalog/numbers/${enc(numberId)}`, options),
    },
    holds: {
      create: (input, options) => requestData<NumberHold>('/holds', { ...options, method: 'POST', body: input }),
      current: options => requestData<NumberHold | null>('/holds/current', options),
      release: (holdId, options) =>
        requestData<{ released: boolean }>(`/holds/${enc(holdId)}`, { ...options, method: 'DELETE' }),
    },
    orders: {
      list: (params, options) =>
        requestData<OrdersPage>(`/orders${encodeQuery({ cursor: params?.cursor, limit: params?.limit })}`, options),
      detail: (orderId, options) => requestData<StorefrontOrder>(`/orders/${enc(orderId)}`, options),
      rent: (input, options) =>
        requestData<StorefrontOrder>('/orders', {
          ...options,
          method: 'POST',
          body: input,
          requireIdempotencyKey: true,
        }),
    },
    leases: {
      list: options => requestData<{ items: StorefrontLease[] }>('/leases', options).then(res => res.items),
      detail: (leaseId, options) => requestData<LeaseDetail>(`/leases/${enc(leaseId)}`, options),
      renewalOptions: (leaseId, options) =>
        requestData<RenewalOptions>(`/leases/${enc(leaseId)}/renewal-options`, options),
      renew: (leaseId, input, options) =>
        requestData<StorefrontOrder>(`/leases/${enc(leaseId)}/renewals`, {
          ...options,
          method: 'POST',
          body: input,
          requireIdempotencyKey: true,
        }),
      holdOptions: (leaseId, options) => requestData<HoldOptions>(`/leases/${enc(leaseId)}/hold-options`, options),
      extendHold: (leaseId, input, options) =>
        requestData<StorefrontOrder>(`/leases/${enc(leaseId)}/hold-extensions`, {
          ...options,
          method: 'POST',
          body: input,
          requireIdempotencyKey: true,
        }),
      refreshQuota: (leaseId, options) =>
        requestData<unknown>(`/leases/${enc(leaseId)}/quota/refresh`, { ...options, method: 'POST', body: {} }),
    },
    messages: {
      inbox: options => requestData<InboxMessage[]>('/inbox', options),
      list: (leaseId, params, options) =>
        requestData<MessagesPage>(
          `/leases/${enc(leaseId)}/messages${encodeQuery({ cursor: params?.cursor, limit: params?.limit })}`,
          options,
        ),
      markRead: (leaseId, ids, options) =>
        requestData<{ updated: number }>(`/leases/${enc(leaseId)}/messages/read`, {
          ...options,
          method: 'POST',
          body: ids ? { ids } : {},
        }),
    },
    packs: {
      list: options => requestData<{ packs: SmsPack[] }>('/sms-packs', options).then(res => res.packs),
      purchase: (leaseId, input, options) =>
        requestData<StorefrontOrder>(`/leases/${enc(leaseId)}/sms-packs`, {
          ...options,
          method: 'POST',
          body: input,
          requireIdempotencyKey: true,
        }),
    },
    wallet: {
      points: (params, options) =>
        requestData<PointsLedger>(
          `/points${encodeQuery({
            cursor: params?.cursor,
            limit: params?.limit,
            kind: params?.kind,
            tz: params?.tz,
          })}`,
          options,
        ),
      rechargeOverview: options => requestData<RechargeOverview>('/recharge', options),
      createRecharge: (input, options) =>
        requestData<RechargeOrder>('/recharge/orders', { ...options, method: 'POST', body: input }),
      rechargeOrder: (orderId, options) => requestData<RechargeOrder>(`/recharge/orders/${enc(orderId)}`, options),
      refreshRecharge: (orderId, options) =>
        requestData<RechargeOrder>(`/recharge/orders/${enc(orderId)}/refresh`, { ...options, method: 'POST', body: {} }),
      cancelRecharge: (orderId, options) =>
        requestData<RechargeOrder>(`/recharge/orders/${enc(orderId)}/cancel`, { ...options, method: 'POST', body: {} }),
      rechargeRecords: (params, options) =>
        requestRaw<RechargeRecordsPage>(
          `/recharge/records${encodeQuery({
            page: params?.page,
            pageSize: params?.pageSize,
            status: params?.status,
          })}`,
          options,
        ),
      mockRechargePay: (orderId, input, options) =>
        requestData<RechargeOrder>(`/recharge/orders/${enc(orderId)}/mock-pay`, {
          ...options,
          method: 'POST',
          body: input,
        }),
    },
    forwarding: {
      targets: options => requestData<ForwardTargetsResponse>('/forwarding/targets', options),
      createTarget: (input, options) =>
        requestData<ForwardCreateResponse>('/forwarding/targets', { ...options, method: 'POST', body: input }),
      updateTarget: (targetId, input, options) =>
        requestData<ForwardTarget>(`/forwarding/targets/${enc(targetId)}`, { ...options, method: 'PATCH', body: input }),
      deleteTarget: (targetId, options) =>
        requestData<{ disabled: boolean }>(`/forwarding/targets/${enc(targetId)}`, { ...options, method: 'DELETE' }),
      verifyTarget: (targetId, input, options) =>
        requestData<ForwardTarget>(`/forwarding/targets/${enc(targetId)}/verify`, { ...options, method: 'POST', body: input }),
      testTarget: (targetId, options) =>
        requestData<ForwardTestResponse>(`/forwarding/targets/${enc(targetId)}/test`, { ...options, method: 'POST', body: {} }),
      jobs: options => requestData<{ items: ForwardJob[] }>('/forwarding/jobs', options).then(res => res.items),
    },
    developerKey: {
      get: options => requestData<BuyerKeyState>('/developer/key', options),
      create: options => requestData<BuyerKeyCreated>('/developer/key', { ...options, method: 'POST' }),
      revoke: options => requestData<{ revoked: boolean }>('/developer/key', { ...options, method: 'DELETE' }),
    },
    referral: {
      overview: options => requestData<ReferralOverview>('/referral', options),
      friends: (params, options) =>
        requestData<ReferralFriendsPage>(
          `/referral/friends${encodeQuery({ cursor: params?.cursor, limit: params?.limit })}`,
          options,
        ),
    },
  };
}
