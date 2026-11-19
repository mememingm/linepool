import { lazy, Suspense, type ReactNode } from 'react';
import Home from './public/Home';
import './invite';
import { L } from './i18n';
import { ScrollInk } from './scroll-ink';

const Buy = lazy(() => import('./public/Buy'));
const Checkout = lazy(() => import('./public/Checkout'));
const Result = lazy(() => import('./public/Result'));
const BuyerShell = lazy(() => import('./buyer/BuyerShell'));
const AgentShell = lazy(() => import('./agent/AgentShell'));
const AdminShell = lazy(() => import('./admin/AdminShell'));
const Showcase = lazy(() => import('./shop/Showcase'));

/** OwnLine-owned routes. Login, register and password recovery stay on the copied LinePool pages. */
export function isOwnlinePath(path: string) {
  return path === '/' || /^\/(buy|app|agent|admin)(\/|$)/.test(path) || /^\/s\/[a-z0-9-]+$/.test(path);
}
/** Where a signed-in buyer may be sent back to after login (P5). */
export function isBuyerReturnPath(path: string) { return /^\/(buy|app)(\/|$)/.test(path); }
export function isAdminReturnPath(path: string) { return /^\/admin(\/|$)/.test(path); }

function fallback() { return <div className="ol-app"><div className="ol-loading" role="status"><span className="ol-spinner" />{L('正在加载', 'Loading')}</div></div>; }

export function ownlineRoute(path: string): ReactNode | null {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  let element: ReactNode = null;
  if (clean === '/') return <><Home /><ScrollInk /></>;
  if (clean === '/buy/checkout') element = <Checkout />;
  else if (clean === '/buy/result') element = <Result />;
  else if (/^\/buy(\/areas|\/us(\/[2-9]\d{2})?)?$/.test(clean)) element = <Buy path={clean} />;
  else if (/^\/app(\/|$)/.test(clean)) element = <BuyerShell path={clean} />;
  else if (/^\/agent(\/|$)/.test(clean)) element = <AgentShell path={clean} />;
  else if (/^\/admin(\/|$)/.test(clean)) element = <AdminShell path={clean} />;
  else if (/^\/s\/[a-z0-9-]+$/.test(clean)) element = <Showcase slug={clean.slice(3)} />;
  return element ? <><Suspense fallback={fallback()}>{element}</Suspense><ScrollInk /></> : null;
}
