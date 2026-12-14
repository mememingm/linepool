import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import Home from './public/Home';
import './invite';
import { L } from './i18n';
import { ScrollInk } from './scroll-ink';
import { navigate } from '../app/router';

const Buy = lazy(() => import('./public/Buy'));
const Checkout = lazy(() => import('./public/Checkout'));
const Result = lazy(() => import('./public/Result'));
const GetApp = lazy(() => import('./public/GetApp'));
const DirectDownload = lazy(() => import('./public/DirectDownload'));
const CodeLink = lazy(() => import('./public/CodeLink'));
const LegalPage = lazy(() => import('./public/Legal'));
const StatusPage = lazy(() => import('./public/Status'));
const NoonPingHome = lazy(() => import('./public/NoonPingHome'));
const NoonPingLegal = lazy(() => import('./public/NoonPingLegal'));
const BuyerShell = lazy(() => import('./buyer/BuyerShell'));
const AgentShell = lazy(() => import('./agent/AgentShell'));
const AdminShell = lazy(() => import('./admin/AdminShell'));

function Redirect({ to }: { to: string }) {
  useEffect(() => { navigate(to, true); }, [to]);
  return null;
}

/** OwnLine-owned routes. Login, register and password recovery stay on the copied LinePool pages. */
export function isOwnlinePath(path: string) {
  return path === '/' || path === '/get' || path === '/otp' || path === '/status' || path === '/terms' || path === '/privacy' || /^\/sms(\/|$)/.test(path) || /^\/c\/[A-Za-z0-9_-]{32,64}$/.test(path) || /^\/d\/[^/]+$/i.test(path) || /^\/(buy|app|agent|admin)(\/|$)/.test(path);
}
/** Where a signed-in buyer may be sent back to after login (P5). */
export function isBuyerReturnPath(path: string) { return /^\/(buy|app)(\/|$)/.test(path); }
export function isAdminReturnPath(path: string) { return /^\/admin(\/|$)/.test(path); }

function safeDecode(value: string) { try { return decodeURIComponent(value); } catch { return ''; } }
function fallback() { return <div className="ol-app"><div className="ol-loading" role="status"><span className="ol-spinner" />{L('正在加载', 'Loading')}</div></div>; }

export function ownlineRoute(path: string): ReactNode | null {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  let element: ReactNode = null;
  if (clean === '/') return <><Home /><ScrollInk /></>;
  if (clean === '/buy/checkout') element = <Checkout />;
  else if (clean === '/buy/result') element = <Result />;
  else if (clean === '/get') element = <GetApp />;
  else if (clean === '/otp' || /^\/sms(\/|$)/.test(clean)) return <Redirect to="/buy" />;
  else if (clean === '/status') element = <StatusPage />;
  else if (clean === '/terms') element = <LegalPage kind="terms" />;
  else if (clean === '/privacy') element = <LegalPage kind="privacy" />;
  else if (/^\/c\/[A-Za-z0-9_-]{32,64}$/.test(clean)) element = <CodeLink token={clean.slice(3)} />;
  else if (/^\/d\/[^/]+$/i.test(clean)) element = <DirectDownload code={safeDecode(clean.slice(3))} />;
  else if (/^\/buy(\/areas|\/pick|\/us(\/[2-9]\d{2})?)?$/.test(clean)) element = <Buy path={clean} />;
  else if (/^\/app(\/|$)/.test(clean)) element = <BuyerShell path={clean} />;
  else if (/^\/agent(\/|$)/.test(clean)) element = <AgentShell path={clean} />;
  else if (/^\/admin(\/|$)/.test(clean)) element = <AdminShell path={clean} />;
  return element ? <><Suspense fallback={fallback()}>{element}</Suspense><ScrollInk /></> : null;
}

/** Duplex/NoonPing build: public homepage (/), App download (/get), legal pages (/terms, /privacy, /refund), and consoles (/agent, /admin). */
export function duplexRoute(path: string): ReactNode {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (clean === '/') {
    const params = new URLSearchParams(window.location.search);
    if (params.has('authError')) {
      const error = params.get('authError') ?? '';
      window.history.replaceState(null, '', error ? `/admin?authError=${encodeURIComponent(error)}` : '/admin');
      return <Suspense fallback={fallback()}><AdminShell path="/admin" /></Suspense>;
    }
    return <Suspense fallback={fallback()}><NoonPingHome /></Suspense>;
  }
  if (clean === '/get') return <Suspense fallback={fallback()}><GetApp /></Suspense>;
  if (clean === '/terms') return <Suspense fallback={fallback()}><NoonPingLegal page="terms" /></Suspense>;
  if (clean === '/privacy') return <Suspense fallback={fallback()}><NoonPingLegal page="privacy" /></Suspense>;
  if (clean === '/refund') return <Suspense fallback={fallback()}><NoonPingLegal page="refund" /></Suspense>;
  if (/^\/agent(\/|$)/.test(clean)) return <Suspense fallback={fallback()}><AgentShell path={clean} /></Suspense>;
  if (/^\/admin(\/|$)/.test(clean)) return <Suspense fallback={fallback()}><AdminShell path={clean} /></Suspense>;
  window.history.replaceState(null, '', '/');
  return <Suspense fallback={fallback()}><NoonPingHome /></Suspense>;
}
