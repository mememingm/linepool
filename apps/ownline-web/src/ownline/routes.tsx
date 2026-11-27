import { lazy, Suspense, type ReactNode } from 'react';
import Home from './public/Home';
import './invite';
import { L } from './i18n';
import { ScrollInk } from './scroll-ink';

const Buy = lazy(() => import('./public/Buy'));
const Checkout = lazy(() => import('./public/Checkout'));
const Result = lazy(() => import('./public/Result'));
const GetApp = lazy(() => import('./public/GetApp'));
const DirectDownload = lazy(() => import('./public/DirectDownload'));
const BuyerShell = lazy(() => import('./buyer/BuyerShell'));
const AgentShell = lazy(() => import('./agent/AgentShell'));
const AdminShell = lazy(() => import('./admin/AdminShell'));

/** OwnLine-owned routes. Login, register and password recovery stay on the copied LinePool pages. */
export function isOwnlinePath(path: string) {
  return path === '/' || path === '/get' || /^\/d\/[^/]+$/i.test(path) || /^\/(buy|app|agent|admin)(\/|$)/.test(path);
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
  else if (/^\/d\/[^/]+$/i.test(clean)) element = <DirectDownload code={safeDecode(clean.slice(3))} />;
  else if (/^\/buy(\/areas|\/pick|\/us(\/[2-9]\d{2})?)?$/.test(clean)) element = <Buy path={clean} />;
  else if (/^\/app(\/|$)/.test(clean)) element = <BuyerShell path={clean} />;
  else if (/^\/agent(\/|$)/.test(clean)) element = <AgentShell path={clean} />;
  else if (/^\/admin(\/|$)/.test(clean)) element = <AdminShell path={clean} />;
  return element ? <><Suspense fallback={fallback()}>{element}</Suspense><ScrollInk /></> : null;
}

/** Duplex build: only /admin exists. The PinClode login returns to /agent, so every other path lands on /admin. */
export function duplexRoute(path: string): ReactNode {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (!/^\/admin(\/|$)/.test(clean)) {
    const error = new URLSearchParams(window.location.search).get('authError');
    window.history.replaceState(null, '', error ? `/admin?authError=${encodeURIComponent(error)}` : '/admin');
    return <Suspense fallback={fallback()}><AdminShell path="/admin" /></Suspense>;
  }
  return <Suspense fallback={fallback()}><AdminShell path={clean} /></Suspense>;
}
