import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { OwnlineSite } from '@linepool/contracts/ownline';
import { api, errorText } from './api';
import { BRAND, faviconUrl } from './brand';
import { setAnalyticsSite } from './analytics';
import { L } from './i18n';
import './ownline.css';

type ActiveSite = Extract<OwnlineSite, { kind: 'OFFICIAL' | 'SHOP' }>;
const SiteContext = createContext<ActiveSite>({ kind: 'OFFICIAL', shop: null });
const shopColors = { teal: '#2f6b5e', ink: '#1f2937', amber: '#a8661a', rose: '#b8321f', violet: '#5b3f8c', slate: '#33507a' };

export function useSite() { return useContext(SiteContext); }
/** SMS packs are offered only where the server can top up quota (local mock); real PinClode has no top-up API. */
export function usePacks() { const site = useContext(SiteContext); return 'packs' in site && site.packs === true; }
/** Cloudflare Turnstile public site key for the current host, or null when disabled on this host. */
export function useTurnstileSiteKey() { const site = useContext(SiteContext); return 'turnstileSiteKey' in site ? (site.turnstileSiteKey ?? null) : null; }
export function useSiteBrand() {
  const site = useSite();
  const shop = site.kind === 'SHOP' ? site.shop : null;
  return { isShop: site.kind === 'SHOP', name: shop?.name ?? BRAND.name, title: shop?.name ?? BRAND.title, shop };
}

function SiteAppearance() {
  const { shop, title } = useSiteBrand();
  useEffect(() => {
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const previousIcon = icon?.href;
    const previousTitle = document.title;
    const style = document.documentElement.style;
    const previous = new Map<string, string>();
    document.title = title;
    if (icon) icon.href = shop ? shop.faviconUrl ?? 'data:,' : faviconUrl;
    if (shop) {
      const color = shop.brandColor ?? shopColors[shop.theme];
      const rgb = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16) / 255);
      const linear = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      const luminance = linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
      const colors: Record<string, string> = {
        '--ol-seal': color, '--ol-brand': color, '--ol-brand-strong': color, '--ol-accent': color,
        '--ol-seal-text': luminance > 0.179 ? '#141a2e' : '#ffffff',
        '--ol-seal-soft': `color-mix(in srgb, ${color} 14%, var(--ol-bg))`,
        '--ol-brand-soft': `color-mix(in srgb, ${color} 14%, var(--ol-bg))`,
        // the highlighter takes a light tint of the shop colour; text on it stays dark
        '--ol-mark': `color-mix(in srgb, ${color} 34%, #ffffff)`, '--ol-mark-soft': `color-mix(in srgb, ${color} 12%, var(--ol-bg))`, '--ol-on-mark': '#0b0b0b',
      };
      for (const [key, value] of Object.entries(colors)) { previous.set(key, style.getPropertyValue(key)); style.setProperty(key, value); }
    }
    return () => {
      document.title = previousTitle;
      if (icon && previousIcon !== undefined) icon.href = previousIcon;
      for (const [key, value] of previous) { if (value) style.setProperty(key, value); else style.removeProperty(key); }
    };
  }, [shop, title]);
  return null;
}

export function SiteProvider({ site, children }: { site: ActiveSite; children: ReactNode }) {
  // Official buyer analytics only; agent shops render through the same provider with kind SHOP.
  setAnalyticsSite(site.kind);
  return <SiteContext.Provider value={site}><SiteAppearance />{children}</SiteContext.Provider>;
}

export function SiteNotFound() {
  useEffect(() => { document.title = L('页面不存在', 'Page not found'); }, []);
  return <div className="ol-app"><main className="ol-main ol-narrow" style={{ paddingTop: 96, textAlign: 'center' }}>
    <h1>{L('页面不存在', 'Page not found')}</h1><p className="ol-muted" style={{ marginTop: 12 }}>{L('这个地址没有对应的页面。', 'There is no page at this address.')}</p>
  </main></div>;
}

const OFFICIAL_HOSTS = new Set(['getownline.com', 'www.getownline.com']);
const OFFICIAL_FALLBACK: ActiveSite = { kind: 'OFFICIAL', shop: null };

function isKnownOfficialHost() {
  return typeof window !== 'undefined' && OFFICIAL_HOSTS.has(window.location.hostname.toLowerCase());
}

/** Resolve the host before mounting any branded page or account request. */
export function SiteGate({ children }: { children: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ site?: OwnlineSite; error?: unknown }>({});
  useEffect(() => {
    const controller = new AbortController();
    setState({});
    api.site(controller.signal).then(
      site => { if (!controller.signal.aborted) setState({ site }); },
      error => {
        if (controller.signal.aborted) return;
        // On the known official domain, fall back to the official shell rather than blocking the entire landing page.
        if (isKnownOfficialHost()) { setState({ site: OFFICIAL_FALLBACK }); return; }
        setState({ error });
      },
    );
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => {
    if (state.site?.kind !== 'REDIRECT') return;
    const target = new URL(state.site.location);
    target.port = window.location.port;
    target.pathname = window.location.pathname;
    target.search = window.location.search;
    target.hash = window.location.hash;
    window.location.replace(target.href);
  }, [state.site]);
  if (state.error) return <div className="ol-app"><main className="ol-main ol-narrow" style={{ paddingTop: 96, textAlign: 'center' }}>
    <h1>{L('暂时无法打开', 'Unable to open this page')}</h1><p role="alert" className="ol-muted" style={{ marginTop: 12 }}>{errorText(state.error)}</p>
    <button type="button" className="ol-btn ol-btn-ghost" style={{ marginTop: 20 }} onClick={() => setAttempt(value => value + 1)}>{L('重试', 'Retry')}</button>
  </main></div>;
  if (!state.site || state.site.kind === 'REDIRECT') return <div className="ol-app"><div className="ol-loading" role="status"><span className="ol-spinner" />{L('正在加载', 'Loading')}</div></div>;
  if (state.site.kind === 'UNKNOWN') return <SiteNotFound />;
  return <SiteProvider site={state.site}>{children}</SiteProvider>;
}
