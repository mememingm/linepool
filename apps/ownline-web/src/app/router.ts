import { flushSync } from 'react-dom';
import { IS_DUPLEX } from '../ownline/brand';
import { isOwnlinePath } from '../ownline/routes';

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const isStorefront = (path: string) => path === '/' || /^\/buy(\/|$)/.test(path);
const isConsoleRoute = (path: string) => /^\/(app|agent|admin)(\/|$)/.test(path);

/**
 * Only run full-root View Transitions on OwnLine's storefront pages where `.ol-top` is a shared
 * transition element and layouts share the receipt motif. Never cross-fade console tabs/panels or
 * NoonPing pages with structurally distinct layouts (which causes ghost panel overlap & double pills).
 */
function shouldUseViewTransition(from: string, to: string) {
  if (IS_DUPLEX) return false;
  if (isConsoleRoute(from) || isConsoleRoute(to)) return false;
  return isStorefront(from) && isStorefront(to);
}

/** Scrolls to the element named by `hash`, below the sticky header (see scroll-margin-top in CSS). */
export function scrollToHash(hash: string, smooth = true) {
  const id = decodeURIComponent(hash.replace(/^#/, ''));
  const target = id ? document.getElementById(id) : null;
  if (!target) return false;
  target.scrollIntoView({ behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'auto', block: 'start' });
  return true;
}

/** After a page change to an address with a hash: keep trying while async content settles the layout. */
export function settleHash(hash = window.location.hash) {
  if (!hash) return () => undefined;
  let userScrolled = false;
  const stop = () => { userScrolled = true; };
  window.addEventListener('wheel', stop, { passive: true, once: true });
  window.addEventListener('touchstart', stop, { passive: true, once: true });
  const timers = [0, 160, 450, 1000].map(delay => window.setTimeout(() => { if (!userScrolled) scrollToHash(hash, false); }, delay));
  return () => { timers.forEach(window.clearTimeout); window.removeEventListener('wheel', stop); window.removeEventListener('touchstart', stop); };
}

/**
 * Client-side navigation. `animate` is only passed for user clicks: it runs the page change inside a
 * View Transition (flushSync needs to run outside React rendering) when `shouldUseViewTransition`
 * approves the route pair, so redirects from effects and console tab switches stay crisp and plain.
 */
export function navigate(href: string, replace = false, animate = false, preserveScroll = false) {
  const url = new URL(href, window.location.origin);
  if (url.origin !== window.location.origin) throw new Error('Navigation must stay on this site');
  const address = url.pathname + url.search + url.hash;
  const samePage = url.pathname + url.search === window.location.pathname + window.location.search;
  if (samePage && url.hash) {
    if (address !== window.location.pathname + window.location.search + window.location.hash) window.history[replace ? 'replaceState' : 'pushState'](null, '', address);
    scrollToHash(url.hash);
    return;
  }
  if (address === window.location.pathname + window.location.search + window.location.hash) return;
  const from = window.location.pathname;
  const commit = (sync: boolean) => {
    if (replace) window.history.replaceState(null, '', address);
    else window.history.pushState(null, '', address);
    const fire = () => window.dispatchEvent(new PopStateEvent('popstate'));
    if (sync) flushSync(fire); else fire();
    if (!url.hash && !preserveScroll) window.scrollTo(0, 0);
  };
  const doc = document as Document & { startViewTransition?: (update: () => void) => unknown };
  if (animate && doc.startViewTransition && !prefersReducedMotion() && !document.hidden && shouldUseViewTransition(from, url.pathname)) {
    document.documentElement.dataset.olNav = 'page';
    doc.startViewTransition(() => commit(true));
  } else {
    delete document.documentElement.dataset.olNav;
    commit(false);
  }
}

export function normalizeAddress() {
  const { pathname, search, hash } = window.location;
  const legacyShell = '#workspace-reference-shell';
  if (hash === legacyShell || hash.startsWith(legacyShell + '/') || hash.startsWith(legacyShell + '?')) {
    window.history.replaceState(null, '', '/app' + hash.slice(legacyShell.length));
    return;
  }
  const aliases: Record<string, string> = { '/welcome': '/', '/home-v2': '/', '/sign-in': '/login', '/sign-up': '/register', '/login-v2': '/login', '/register-v2': '/register' };
  if (aliases[pathname]) window.history.replaceState(null, '', aliases[pathname] + search);
  else if (pathname.length > 1 && pathname.endsWith('/')) window.history.replaceState(null, '', pathname.replace(/\/+$/, '') + search + hash);
}

function isAppPage(path: string) {
  return path === '/login' || path === '/register' || path === '/forgot-password' || path === '/reset-password' || isOwnlinePath(path);
}

// Use composedPath so links inside the homepage's Shadow DOM work too.
// Keep native behavior for new tabs, downloads, external links and hashes that point at nothing on this page.
export function handleSiteLink(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.composedPath().find(node => node instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined;
  if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self') || link.rel.split(/\s+/).includes('external')) return;
  const url = new URL(link.href);
  if (url.origin !== window.location.origin || !isAppPage(url.pathname)) return;
  const samePage = url.pathname + url.search === window.location.pathname + window.location.search;
  if (url.hash && samePage && !document.getElementById(decodeURIComponent(url.hash.slice(1)))) return;
  event.preventDefault();
  navigate(url.pathname + url.search + url.hash, false, true);
}
