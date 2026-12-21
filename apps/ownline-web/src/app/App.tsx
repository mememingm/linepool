import { lazy, Suspense, useEffect, useState } from 'react';
const AuthPage = lazy(() => import('../linepool/auth/AuthPage'));
const WelcomePasswordRecovery = lazy(() => import('../linepool/welcome/WelcomePasswordRecovery'));
import { duplexRoute, ownlineRoute } from '../ownline/routes';
import { IS_DUPLEX } from '../ownline/brand';
import { handleSiteLink, normalizeAddress } from './router';
import { SiteGate, SiteNotFound, useSite } from '../ownline/site';
import { track } from '../ownline/analytics';
import { ShopHome } from '../ownline/shop/Showcase';

export default function App() {
  return <SiteGate><SiteRoutes /></SiteGate>;
}

function SiteRoutes() {
  const site = useSite();
  const [address, setAddress] = useState(() => window.location.pathname + window.location.search);
  useEffect(() => {
    const sync = () => {
      normalizeAddress();
      setAddress(window.location.pathname + window.location.search);
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    document.addEventListener('click', handleSiteLink);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
      document.removeEventListener('click', handleSiteLink);
    };
  }, []);
  // One page_view per buyer route change; the tracker folds identifiers into templates and drops non-buyer pages.
  useEffect(() => { track('page_view', {}); }, [address, site.kind]);
  const qIndex = address.indexOf('?');
  const path = qIndex >= 0 ? address.slice(0, qIndex) : address;
  const search = qIndex >= 0 ? address.slice(qIndex) : '';
  const shopBlocked = IS_DUPLEX ? /^\/(agent|admin|s|claim|team|app|login|register)(\/|$)/ : /^\/(agent|admin|s|claim|team)(\/|$)/;
  if (site.kind === 'SHOP' && shopBlocked.test(path)) return <SiteNotFound />;
  if (site.kind === 'SHOP' && path === '/') return <ShopHome />;
  // Duplex build: public storefront, web console (/app), hosting claim, teams, and admin console.
  if (IS_DUPLEX) return duplexRoute(path, search);
  // OwnLine pages: home, buy flow, buyer, agent, admin and the white-label shop preview.
  const ownline = ownlineRoute(path);
  if (ownline) return ownline;
  if (path === '/login' || path === '/register') return <Suspense fallback={null}><AuthPage key={path} register={path === '/register'} /></Suspense>;
  if (path === '/forgot-password' || path === '/reset-password') return <Suspense fallback={null}><WelcomePasswordRecovery key={path} reset={path === '/reset-password'} /></Suspense>;
  return <main className="lp-site-not-found"><h1>页面不存在</h1><p>这个页面已移除或地址不正确。</p><a href="/">返回首页</a></main>;
}
