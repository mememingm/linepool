/**
 * Official buyer web analytics (first-party, no third-party script).
 *
 * Only the eight browser events in the event list are sent; the server records every other event from business code.
 * Nothing here may block or break a page: every read/write is guarded and every send is best effort.
 * The tracker stays off for agent shops and only runs on the official site, so shared buyer components used by the
 * agent console or admin pages never report (their page path is not a buyer page either).
 */
import { LANG } from './i18n';
import {
  ownlineAnalyticsAuthReasons,
  ownlineAnalyticsFirstSourceSchema,
  type OwnlineWebAnalyticsEvent,
} from '@linepool/contracts/ownline';

type WebEvent = OwnlineWebAnalyticsEvent['event'];
type PropsOf<E extends WebEvent> = Extract<OwnlineWebAnalyticsEvent, { event: E }>['props'];
export type AuthFailReason = (typeof ownlineAnalyticsAuthReasons)[number];

const VISITOR_KEY = 'ownline.analytics.visitor';
const SESSION_KEY = 'ownline.analytics.session';
const SOURCE_KEY = 'ownline.analytics.first-source';
const SESSION_IDLE_MS = 30 * 60 * 1000;
const FLUSH_DELAY_MS = 2000;
const FLUSH_SIZE = 10;
const MAX_BATCH = 20;

const CAMPAIGN_TAG = /^[\p{L}\d ._-]{1,64}$/u;
const INVITE_TAG = /^[A-Z0-9]{4,16}$/;
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/;

type FirstSource = NonNullable<OwnlineWebAnalyticsEvent['first_source']>;

let enabled = false;
let queue: OwnlineWebAnalyticsEvent[] = [];
let timer: number | null = null;
let lastPage = '';
let lastPageAt = 0;
let session: { id: string; at: number } | null = null;
let source: FirstSource | null = null;
let sourceLoaded = false;
let activityBound = false;

function uuid(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  } catch { /* fall through */ }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const value = Math.floor(Math.random() * 16);
    return (char === 'x' ? value : (value & 0x3) | 0x8).toString(16);
  });
}

function read(storage: Storage, key: string): string | null {
  try { return storage.getItem(key); } catch { return null; }
}
function write(storage: Storage, key: string, value: string) {
  try { storage.setItem(key, value); } catch { /* storage blocked */ }
}
function remove(storage: Storage, key: string) {
  try { storage.removeItem(key); } catch { /* ignore */ }
}

function campaignTag(value: string): string | null {
  if (!CAMPAIGN_TAG.test(value) || /^\d+$/.test(value)) return null;
  if (/\d{7}|(?:\d{1,3}\.){3}\d{1,3}|(?:0x[\da-f]{40}|[a-z\d]{32,})/i.test(value)) return null;
  return value;
}
function inviteTag(value: string): string | null {
  const code = value.trim().toUpperCase();
  return INVITE_TAG.test(code) && !/^\d{7,}$/.test(code) ? code : null;
}
function host(value: string): string | null {
  const clean = value.trim().toLowerCase();
  return HOST.test(clean) ? clean : null;
}

/** Buyer routes only, with identifiers folded into templates so no number, lease or order id is stored. */
export function normalizePage(pathname = window.location.pathname, search = window.location.search): string | null {
  try {
    const route = pathname.replace(/\/+$/, '') || '/';
    let page: string | null = null;
    if (/^\/buy\/us\/[2-9]\d{2}$/.test(route)) page = '/buy/us/:area';
    else if (/^\/app\/numbers\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(route)) page = '/app/numbers/:leaseId';
    else if (/^\/d\/[A-Z0-9]{4,16}$/i.test(route)) page = '/d/:code';
    else if (/^(?:\/|\/get|\/terms|\/privacy|\/refund|\/buy(?:\/(?:areas|pick|us|checkout|result))?|\/app(?:\/(?:inbox|numbers|orders|points|invite|forwarding|api|account))?|\/(?:login|register))$/.test(route)) page = route;
    if (!page) return null;
    const params = new URLSearchParams(search);
    const clean = new URLSearchParams();
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'invite']) {
      const value = params.get(key);
      const safe = key === 'invite' ? inviteTag(value ?? '') : campaignTag(value ?? '');
      if (safe) clean.set(key, safe);
    }
    if (!clean.has('invite') && page === '/d/:code') {
      const shortInvite = inviteTag(route.slice(3));
      if (shortInvite) clean.set('invite', shortInvite);
    }
    const suffix = clean.toString();
    return suffix && page.length + suffix.length + 1 <= 200 ? `${page}?${suffix}` : page;
  } catch { return null; }
}

function referrerHost(): string | null {
  try {
    if (!document.referrer) return null;
    const url = new URL(document.referrer);
    if (url.origin === window.location.origin) return null;
    return host(url.hostname);
  } catch { return null; }
}

function firstSource(): FirstSource {
  if (sourceLoaded) return source ?? {};
  sourceLoaded = true;
  const stored = read(localStorage, SOURCE_KEY);
  if (stored !== null) {
    try {
      const parsed = ownlineAnalyticsFirstSourceSchema.safeParse(JSON.parse(stored));
      if (parsed.success) { source = parsed.data; return parsed.data; }
      remove(localStorage, SOURCE_KEY);
    } catch { remove(localStorage, SOURCE_KEY); }
  }
  // First visit: keep campaign tags, an invite code and the referring shop host once, then never overwrite them.
  const result: FirstSource = {};
  const params = new URLSearchParams(window.location.search);
  const utm = { utm_source: params.get('utm_source'), utm_medium: params.get('utm_medium'), utm_campaign: params.get('utm_campaign') };
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign'] as const) {
    const safe = utm[key] ? campaignTag(utm[key]!) : null;
    if (safe) result[key] = safe;
  }
  const shortMatch = /^\/d\/([A-Z0-9]{4,16})\/?$/i.exec(window.location.pathname);
  const rawInvite = params.get('invite') ?? shortMatch?.[1] ?? '';
  const invite = rawInvite ? inviteTag(rawInvite) : null;
  if (invite) result.invite = invite;
  const shop = referrerHost();
  if (shop) result.shop_host = shop;
  source = result;
  write(localStorage, SOURCE_KEY, JSON.stringify(result));
  return result;
}

function visitorId(): string | null {
  if (!enabled) return null;
  const stored = read(localStorage, VISITOR_KEY);
  if (stored) return stored;
  const id = uuid();
  write(localStorage, VISITOR_KEY, id);
  return id;
}

/** X-Visitor-Id header for official buyer and auth API calls; empty on shops, agent console, and admin pages. */
export function visitorHeaders(): Record<string, string> {
  try {
    if (!enabled || !normalizePage()) return {};
    const id = visitorId();
    return id ? { 'X-Visitor-Id': id } : {};
  } catch { return {}; }
}

function currentSession(): string | null {
  if (!enabled) return null;
  const now = Date.now();
  if (!session) {
    const stored = read(sessionStorage, SESSION_KEY);
    if (stored) {
      try {
        const parsed = JSON.parse(stored) as { id?: unknown; at?: unknown };
        if (typeof parsed.id === 'string' && typeof parsed.at === 'number' && now - parsed.at < SESSION_IDLE_MS) session = { id: parsed.id, at: parsed.at };
      } catch { /* start a new session */ }
    }
  }
  if (!session) session = { id: uuid(), at: now };
  if (now - session.at >= SESSION_IDLE_MS) session = { id: uuid(), at: now };
  session.at = now;
  write(sessionStorage, SESSION_KEY, JSON.stringify(session));
  return session.id;
}

function device(): string {
  try {
    const ua = navigator.userAgent;
    const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (window.matchMedia?.('(pointer: coarse)').matches ?? false);
    const browser = /Edg\//.test(ua) ? 'edge'
      : /Firefox|FxiOS/.test(ua) ? 'firefox'
        : /Chrome|CriOS/.test(ua) ? 'chrome'
          : /Safari/.test(ua) ? 'safari' : 'other';
    return `${mobile ? 'mobile' : 'desktop'}/${browser}`;
  } catch { return 'desktop/other'; }
}

function send(events: OwnlineWebAnalyticsEvent[], beacon = false) {
  if (!events.length) return;
  const body = JSON.stringify({ events });
  try {
    if (beacon && navigator.sendBeacon) {
      navigator.sendBeacon('/api/ownline/events', new Blob([body], { type: 'application/json' }));
      return;
    }
    void fetch('/api/ownline/events', {
      method: 'POST', credentials: 'same-origin', keepalive: beacon,
      headers: { 'Content-Type': 'application/json' }, body,
    }).catch(() => undefined);
  } catch { /* analytics is best effort */ }
}

function flush(beacon = false) {
  if (!enabled || !queue.length) return;
  const batch = queue.slice(0, MAX_BATCH);
  queue = queue.slice(batch.length);
  send(batch, beacon);
  if (queue.length) schedule();
}

function schedule() {
  if (timer !== null || !enabled) return;
  timer = window.setTimeout(() => { timer = null; flush(); }, FLUSH_DELAY_MS);
}

function hide() {
  if (document.visibilityState !== 'hidden') return;
  if (timer !== null) { window.clearTimeout(timer); timer = null; }
  flush(true);
}

/** Official site only; set from SiteProvider before any buyer page effect runs. */
export function setAnalyticsSite(kind: 'OFFICIAL' | 'SHOP') {
  const next = kind === 'OFFICIAL';
  if (next === enabled) return;
  enabled = next;
  if (!next) {
    queue = [];
    if (timer !== null) { window.clearTimeout(timer); timer = null; }
    return;
  }
  if (!activityBound) {
    activityBound = true;
    window.addEventListener('pointerdown', currentSession, { passive: true });
    window.addEventListener('keydown', currentSession);
    window.addEventListener('pagehide', () => { if (timer !== null) { window.clearTimeout(timer); timer = null; } flush(true); });
    document.addEventListener('visibilitychange', hide);
  }
}

/** Queue one browser event; silent when tracking is off, the page is not a buyer page, or anything goes wrong. */
export function track<E extends WebEvent>(event: E, props: PropsOf<E>) {
  try {
    if (!enabled) return;
    const page = normalizePage();
    if (!page) return;
    const now = Date.now();
    if (event === 'page_view') {
      if (page === lastPage && now - lastPageAt < 1000) return;
      lastPage = page; lastPageAt = now;
    }
    const id = visitorId();
    const sessionId = currentSession();
    if (!id || !sessionId) return;
    const record = {
      event, props, visitor_id: id, session_id: sessionId, page,
      referrer_host: referrerHost(), first_source: firstSource(), device: device(), lang: LANG,
    } as OwnlineWebAnalyticsEvent;
    if (import.meta.env.DEV) { console.info('[ownline analytics]', record); return; }
    queue.push(record);
    if (queue.length >= FLUSH_SIZE) {
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
      flush();
    } else schedule();
  } catch { /* never break the page */ }
}

/** Days-left tier used by number_view, matching the sellable first-period tiers. */
export function daysTier(days: number | null | undefined): '1-10' | '11-20' | '21-30' | '31+' {
  const value = days ?? 30;
  if (value <= 10) return '1-10';
  if (value <= 20) return '11-20';
  if (value <= 30) return '21-30';
  return '31+';
}

const AUTH_REASONS: readonly string[] = ownlineAnalyticsAuthReasons;
function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') return error.code;
  return '';
}
/** Map an API failure (or a client-side validation code) onto the allowed auth_fail reasons. */
export function authFailReason(error: unknown): AuthFailReason {
  const code = errorCode(error);
  if (AUTH_REASONS.includes(code)) return code as AuthFailReason;
  if (code === 'VALIDATION_ERROR' || code === 'HTTP_ERROR') return 'INVALID_INPUT';
  if (code === 'REQUEST_TIMEOUT') return 'REQUEST_TIMEOUT';
  if (code === 'NETWORK_ERROR' || code === 'NETWORK') return 'NETWORK_ERROR';
  return 'REQUEST_FAILED';
}

export function trackAuthFail(reason: AuthFailReason) {
  track('auth_fail', { reason });
}

/** Immediately flush queued analytics via sendBeacon before full-page navigation or APK download. */
export function flushAnalytics() {
  try {
    if (timer !== null) { window.clearTimeout(timer); timer = null; }
    flush(true);
  } catch { /* never break navigation */ }
}
