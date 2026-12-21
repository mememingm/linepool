import { lazy, Suspense, type ReactNode } from 'react';
import Home from './public/Home';
import './invite';
import { L } from './i18n';
import { ScrollInk } from './scroll-ink';
import { NoonPingLoading } from './public/NoonPingLoading';

const Buy = lazy(() => import('./public/Buy'));
const Checkout = lazy(() => import('./public/Checkout'));
const Result = lazy(() => import('./public/Result'));
const GetApp = lazy(() => import('./public/GetApp'));
const DirectDownload = lazy(() => import('./public/DirectDownload'));
const NoonPingHome = lazy(() => import('./public/NoonPingHome'));
const NoonPingLegal = lazy(() => import('./public/NoonPingLegal'));
const NoonPingUsimboxClaim = lazy(() => import('./public/NoonPingUsimboxClaim'));
const NoonPingTeam = lazy(() => import('./public/NoonPingTeam'));
const NoonPingAuth = lazy(() => import('./public/NoonPingAuth'));
const NoonPingConsole = lazy(() => import('./public/NoonPingConsole'));
const BuyerShell = lazy(() => import('./buyer/BuyerShell'));
const AgentShell = lazy(() => import('./agent/AgentShell'));
const AdminShell = lazy(() => import('./admin/AdminShell'));

/** OwnLine-owned routes. Login, register and password recovery stay on the copied LinePool pages. */
export function isOwnlinePath(path: string) {
  return path === '/' || path === '/get' || path === '/terms' || path === '/privacy' || path === '/refund' || /^\/d\/[^/]+$/i.test(path) || /^\/(buy|app|agent|admin)(\/|$)/.test(path);
}
/** Where a signed-in buyer may be sent back to after login (P5). */
export function isBuyerReturnPath(path: string) { return /^\/(buy|app)(\/|$)/.test(path); }
export function isAdminReturnPath(path: string) { return /^\/admin(\/|$)/.test(path); }

function safeDecode(value: string) { try { return decodeURIComponent(value); } catch { return ''; } }
function fallback() { return <div className="ol-app"><div className="ol-loading" role="status"><span className="ol-spinner" />{L('正在加载', 'Loading')}</div></div>; }
function noonpingFallback() { return <NoonPingLoading />; }

export function ownlineRoute(path: string): ReactNode | null {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  let element: ReactNode = null;
  if (clean === '/') return <><Home /><ScrollInk /></>;
  if (clean === '/buy/checkout') element = <Checkout />;
  else if (clean === '/buy/result') element = <Result />;
  else if (clean === '/get') element = <GetApp />;
  else if (/^\/d\/[^/]+$/i.test(clean)) element = <DirectDownload code={safeDecode(clean.slice(3))} />;
  else if (/^\/buy(\/areas|\/pick|\/us(\/[2-9]\d{2})?)?$/.test(clean)) element = <Buy path={clean} />;
  else if (/^\/app(\/|$)/.test(clean)) element = <BuyerShell path={clean} />;
  else if (/^\/agent(\/|$)/.test(clean)) element = <AgentShell path={clean} />;
  else if (/^\/admin(\/|$)/.test(clean)) element = <AdminShell path={clean} />;
  return element ? <><Suspense fallback={fallback()}>{element}</Suspense><ScrollInk /></> : null;
}

/** Duplex/NoonPing build: public homepage (/), App download (/get, /d/:code), legal pages (/terms, /privacy, /refund), and consoles (/agent, /admin). */
export function duplexRoute(path: string, search = ''): ReactNode {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (clean === '/') {
    const params = new URLSearchParams(window.location.search);
    if (params.has('authError')) {
      const error = params.get('authError') ?? '';
      window.history.replaceState(null, '', error ? `/admin?authError=${encodeURIComponent(error)}` : '/admin');
      return <Suspense fallback={noonpingFallback()}><AdminShell path="/admin" /></Suspense>;
    }
    return <Suspense fallback={noonpingFallback()}><NoonPingHome /></Suspense>;
  }
  if (clean === '/get') return <Suspense fallback={noonpingFallback()}><GetApp /></Suspense>;
  if (clean === '/login') return <Suspense fallback={noonpingFallback()}><NoonPingAuth initialMode="login" /></Suspense>;
  if (clean === '/register') return <Suspense fallback={noonpingFallback()}><NoonPingAuth initialMode="register" /></Suspense>;
  if (clean === '/app' || /^\/app(\/|$)/.test(clean)) return <Suspense fallback={noonpingFallback()}><NoonPingConsole path={clean} search={search} /></Suspense>;
  if (clean === '/claim/usimbox') return <Suspense fallback={noonpingFallback()}><NoonPingUsimboxClaim /></Suspense>;
  if (clean === '/team' || clean === '/team/claim') return <Suspense fallback={noonpingFallback()}><NoonPingTeam /></Suspense>;
  if (/^\/d\/[^/]+$/i.test(clean)) return <Suspense fallback={noonpingFallback()}><DirectDownload code={safeDecode(clean.slice(3))} /></Suspense>;
  if (clean === '/terms') return <Suspense fallback={noonpingFallback()}><NoonPingLegal page="terms" /></Suspense>;
  if (clean === '/privacy') return <Suspense fallback={noonpingFallback()}><NoonPingLegal page="privacy" /></Suspense>;
  if (clean === '/refund') return <Suspense fallback={noonpingFallback()}><NoonPingLegal page="refund" /></Suspense>;
  if (/^\/agent(\/|$)/.test(clean)) return <Suspense fallback={noonpingFallback()}><AgentShell path={clean} /></Suspense>;
  if (/^\/admin(\/|$)/.test(clean)) return <Suspense fallback={noonpingFallback()}><AdminShell path={clean} /></Suspense>;
  window.history.replaceState(null, '', '/');
  return <Suspense fallback={noonpingFallback()}><NoonPingHome /></Suspense>;
}
