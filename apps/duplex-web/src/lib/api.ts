import {
  StorefrontApiError,
  createFakeStorefrontClient,
  createIdempotencyKey,
  createStorefrontClient,
  formatStorefrontError,
  getTakenAlternatives,
  isFeatureNotOpen,
  isUnauthenticated,
  type ForwardTargetInput,
  type ForwardTargetUpdateInput,
  type HoldExtendInput,
  type RechargeCreateInput,
  type ReferralOverview,
  type RenewInput,
  type RentInput,
} from '@westripa/storefront-sdk';
import { lang } from './i18n';

/**
 * Standalone storefront client backed by `@westripa/storefront-sdk` (`/api/storefront/v1/*`).
 * In local dev (`import.meta.env.DEV`), pass `?mock=1` or set `VITE_STOREFRONT_MODE=fake` to run offline.
 */
export const ApiError = StorefrontApiError;
export const newKey = createIdempotencyKey;
export const takenAlternatives = getTakenAlternatives;
export const isNotOpen = isFeatureNotOpen;
export { isUnauthenticated };
export type Referral = ReferralOverview;

function useDevFakeMode(): boolean {
  if (!import.meta.env.DEV) return false;
  if (import.meta.env.VITE_STOREFRONT_MODE === 'fake') return true;
  if (typeof window !== 'undefined') {
    const mode = new URLSearchParams(window.location.search).get('mock');
    if (mode === '1' || mode === 'true') return true;
  }
  return false;
}

export const storefront = import.meta.env.DEV && useDevFakeMode()
  ? createFakeStorefrontClient({ siteId: 'duplex', signedIn: true })
  : createStorefrontClient({
      baseUrl: (import.meta.env.VITE_API_ORIGIN as string | undefined) ?? '',
      credentials: import.meta.env.VITE_API_ORIGIN ? 'include' : 'same-origin',
    });

/** Minimal PC provider-console types (only used by `/agent` and `PcLogin`; outside C-side Storefront API). */
export interface PcAuthStart {
  authorizeUrl: string;
}

export interface PcSession {
  connection: {
    status: string;
    lastSyncedAt: string | null;
    problem: string | null;
    pollingPausedAt: string | null;
  } | null;
  numbers: Array<{
    id: string;
    phoneNumber: string;
    regionId: string;
    resourceExpiresAt: string | null;
    sourceMissing: boolean;
  }>;
}

async function pcRequest<T>(path: string, options: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: options.method ?? 'GET',
      headers,
      credentials: 'same-origin',
      signal: options.signal,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new StorefrontApiError(0, 'NETWORK', 'Network error, please try again');
  }
  const text = await response.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* handled below */ }
  if (!response.ok) {
    const err = json && typeof json === 'object' && 'error' in json ? (json as { error?: { code?: string; message?: string; details?: unknown } }).error : null;
    if (err?.code && err?.message) throw new StorefrontApiError(response.status, err.code, err.message, err.details);
    throw new StorefrontApiError(response.status, response.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'REQUEST_FAILED', 'Request failed');
  }
  if (!json || typeof json !== 'object' || !('data' in json)) {
    throw new StorefrontApiError(response.status, 'RESPONSE_INVALID', 'The service returned unexpected data');
  }
  return (json as { data: T }).data;
}

export const api = {
  // account & auth
  me: (signal?: AbortSignal) => storefront.auth.me({ signal }),
  login: (email: string, password: string, turnstileToken?: string) =>
    storefront.auth.login({ email, password, ...(turnstileToken ? { turnstileToken } : {}) }),
  register: (email: string, password: string, displayName: string, opts?: { emailCode?: string; turnstileToken?: string }) =>
    storefront.auth.register({
      email,
      password,
      displayName,
      ...(opts?.emailCode ? { emailCode: opts.emailCode } : {}),
      ...(opts?.turnstileToken ? { turnstileToken: opts.turnstileToken } : {}),
    }),
  registerEmailCodeRequirement: (signal?: AbortSignal) => storefront.auth.registerEmailCodeRequirement({ signal }),
  sendRegisterEmailCode: (email: string, turnstileToken?: string) =>
    storefront.auth.sendRegisterEmailCode({ email, ...(turnstileToken ? { turnstileToken } : {}) }),
  forgotPassword: (email: string, turnstileToken?: string) =>
    storefront.auth.forgotPassword({ email, ...(turnstileToken ? { turnstileToken } : {}) }),
  resetPassword: (token: string, newPassword: string) => storefront.auth.resetPassword({ token, newPassword }),
  logout: () => storefront.auth.logout(),
  pcStart: (purpose: 'AGENT_LOGIN' | 'REAUTHORIZE' = 'AGENT_LOGIN') =>
    pcRequest<PcAuthStart>('/pc/auth/start', { method: 'POST', body: { purpose } }),
  pcSession: (signal?: AbortSignal) => pcRequest<PcSession>('/pc/session', { signal }),

  // public catalog & site capabilities
  site: (signal?: AbortSignal) => storefront.site.get({ signal }),
  summary: (signal?: AbortSignal) => storefront.catalog.summary({ signal }),
  areas: (signal?: AbortSignal) => storefront.catalog.areas({ country: 'us' }, { signal }),
  numbers: (area: string, cursor?: string | null, signal?: AbortSignal) =>
    storefront.catalog.numbers({ country: 'us', area, cursor, limit: 24 }, { signal }),
  numberOffer: (numberId: string, signal?: AbortSignal) => storefront.catalog.numberOffer(numberId, { signal }),

  // holds and orders
  hold: (input: { numberId: string }) => storefront.holds.create(input),
  currentHold: (signal?: AbortSignal) => storefront.holds.current({ signal }),
  releaseHold: (holdId: string) => storefront.holds.release(holdId),
  rent: (input: RentInput, key: string) => storefront.orders.rent(input, { idempotencyKey: key }),

  // leases and received messages
  leases: (signal?: AbortSignal) => storefront.leases.list({ signal }),
  lease: (leaseId: string, signal?: AbortSignal) => storefront.leases.detail(leaseId, { signal }),
  messages: (leaseId: string, cursor?: string | null, signal?: AbortSignal) =>
    storefront.messages.list(leaseId, { cursor }, { signal }),
  markRead: (leaseId: string, ids?: string[]) => storefront.messages.markRead(leaseId, ids),
  renewalOptions: (leaseId: string, signal?: AbortSignal) => storefront.leases.renewalOptions(leaseId, { signal }),
  renew: (leaseId: string, input: RenewInput, key: string) => storefront.leases.renew(leaseId, input, { idempotencyKey: key }),

  // orders, SMS packs, profile
  orders: (cursor?: string | null, signal?: AbortSignal) => storefront.orders.list({ cursor }, { signal }),
  packs: (signal?: AbortSignal) => storefront.packs.list({ signal }),
  buyPack: (leaseId: string, input: { size: 100 | 300 | 500 }, key: string) =>
    storefront.packs.purchase(leaseId, input, { idempotencyKey: key }),
  updateProfile: (displayName: string) => storefront.auth.updateProfile({ displayName }),

  // paid number hold
  holdOptions: (leaseId: string, signal?: AbortSignal) => storefront.leases.holdOptions(leaseId, { signal }),
  extendHold: (leaseId: string, input: HoldExtendInput, key: string) =>
    storefront.leases.extendHold(leaseId, input, { idempotencyKey: key }),

  // code forwarding
  forwardTargets: (signal?: AbortSignal) => storefront.forwarding.targets({ signal }),
  createForwardTarget: (input: ForwardTargetInput) => storefront.forwarding.createTarget(input),
  updateForwardTarget: (targetId: string, input: ForwardTargetUpdateInput) => storefront.forwarding.updateTarget(targetId, input),
  deleteForwardTarget: (targetId: string) => storefront.forwarding.deleteTarget(targetId),
  verifyForwardTarget: (targetId: string, input: { code: string }) => storefront.forwarding.verifyTarget(targetId, input),
  testForwardTarget: (targetId: string) => storefront.forwarding.testTarget(targetId),
  forwardJobs: (signal?: AbortSignal) => storefront.forwarding.jobs({ signal }),

  // buyer API key
  buyerKey: (signal?: AbortSignal) => storefront.developerKey.get({ signal }),
  createBuyerKey: () => storefront.developerKey.create(),
  revokeBuyerKey: () => storefront.developerKey.revoke(),

  // referral
  referral: (signal?: AbortSignal) => storefront.referral.overview({ signal }),
  referralFriends: (cursor?: string | null, signal?: AbortSignal) => storefront.referral.friends({ cursor }, { signal }),

  // points and recharge
  points: (cursor?: string | null, signal?: AbortSignal) => storefront.wallet.points({ cursor }, { signal }),
  rechargeOverview: (signal?: AbortSignal) => storefront.wallet.rechargeOverview({ signal }),
  createRecharge: (input: RechargeCreateInput) => storefront.wallet.createRecharge(input),
  rechargeOrder: (orderId: string, signal?: AbortSignal) => storefront.wallet.rechargeOrder(orderId, { signal }),
  mockRechargePay: (orderId: string, input: { state: 'completed' | 'failed' }) => storefront.wallet.mockRechargePay(orderId, input),
};

export function errorText(error: unknown): string {
  return formatStorefrontError(error, lang === 'en' ? 'en' : 'zh');
}
