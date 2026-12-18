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
  const path = address.split('?')[0]!;
  if (site.kind === 'SHOP' && /^\/(agent|admin|s|claim|team)(\/|$)/.test(path)) return <SiteNotFound />;
  if (site.kind === 'SHOP' && path === '/') return <ShopHome />;
  // Duplex build: the web is the administrator console only (buyers use the app).
  if (IS_DUPLEX) return duplexRoute(path);
  // OwnLine pages: home, buy flow, buyer, agent, admin and the white-label shop preview.
  const ownline = ownlineRoute(path);
  if (ownline) return ownline;
  if (path === '/login' || path === '/register') return <Suspense fallback={null}><AuthPage key={path} register={path === '/register'} /></Suspense>;
  if (path === '/forgot-password' || path === '/reset-password') return <Suspense fallback={null}><WelcomePasswordRecovery key={path} reset={path === '/reset-password'} /></Suspense>;
  return <main className="lp-site-not-found"><h1>页面不存在</h1><p>这个页面已移除或地址不正确。</p><a href="/">返回首页</a></main>;
}
