import { lazy, Suspense, useEffect, useState } from 'react';
const AuthPage = lazy(() => import('../ownline/auth/AuthPage'));
const PasswordRecoveryPage = lazy(() => import('../ownline/auth/PasswordRecoveryPage'));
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
  // Keep the fragment in the address so a new reset token is a real route change (W16).
  const [address, setAddress] = useState(() => window.location.pathname + window.location.search + window.location.hash);
  useEffect(() => {
    const sync = () => {
      normalizeAddress();
      setAddress(window.location.pathname + window.location.search + window.location.hash);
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
  const page = address.split('#')[0]!;
  const path = page.split('?')[0]!;
  useEffect(() => { track('page_view', {}); }, [page, site.kind]);
  const cleanPath = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (site.kind === 'SHOP' && /^\/(agent|admin|s|otp|status|get|c|d)(\/|$)/.test(path)) return <SiteNotFound />;
  if (site.kind === 'SHOP' && path === '/') return <ShopHome />;
  if (cleanPath === '/forgot-password' || cleanPath === '/reset-password') return <Suspense fallback={null}><PasswordRecoveryPage key={address} reset={cleanPath === '/reset-password'} /></Suspense>;
  // Duplex build: public pages and consoles (buyers use the app; password recovery links land above).
  if (IS_DUPLEX) return duplexRoute(path);
  // OwnLine pages: home, buy flow, buyer, agent, admin and the white-label shop preview.
  const ownline = ownlineRoute(path);
  if (ownline) return ownline;
  if (cleanPath === '/login' || cleanPath === '/register') return <Suspense fallback={null}><AuthPage key={cleanPath} register={cleanPath === '/register'} /></Suspense>;
  return <main className="lp-site-not-found"><h1>页面不存在</h1><p>这个页面已移除或地址不正确。</p><a href="/">返回首页</a></main>;
}
