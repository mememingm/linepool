import { useEffect, useState } from 'react';

const path = '/claim/usimbox';
const key = 'noonping.usimbox.login';
const lifetime = 10 * 60_000;
const credential = /^[0-9a-f]{64}$/;
export type HostingLink = { token: string; expiresAt: number };
let incoming: HostingLink | null = null;
let expiryTimer: number | undefined;

function clearHandoff() {
  window.clearTimeout(expiryTimer);
  incoming = null;
  try { sessionStorage.removeItem(key); } catch { /* Tab storage may be disabled. */ }
}

function hold(link: HostingLink) {
  window.clearTimeout(expiryTimer);
  incoming = link;
  expiryTimer = window.setTimeout(clearHandoff, link.expiresAt - Date.now());
}

/** Run before the site gate, routing and analytics. Never pass the fragment to a redirect. */
export function captureHostingLink() {
  const { pathname, search, hash } = window.location;
  if (pathname.replace(/\/+$/, '') === path && (hash || new URLSearchParams(search).has('token'))) {
    window.history.replaceState(window.history.state, '', path);
    clearHandoff();
    const token = hash.slice('#token='.length);
    if (hash.startsWith('#token=') && credential.test(token)) hold({ token, expiresAt: Date.now() + lifetime });
    return;
  }
  // Restore only a handoff created by the sign-in buttons in this tab.
  if (pathname !== path && !['/login', '/register', '/forgot'].includes(pathname)) {
    clearHandoff();
    return;
  }
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (typeof saved?.token === 'string' && credential.test(saved.token) && Number.isFinite(saved.expiresAt) && saved.expiresAt > Date.now()) {
      hold(saved);
      return;
    }
  } catch { /* Missing or invalid tab storage cannot authorize a claim. */ }
  clearHandoff();
}

export function useHostingLink() {
  const [link, setLink] = useState(() => incoming);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    function onHashChange() {
      if (!window.location.hash) return;
      captureHostingLink();
      setLink(incoming);
      setExpired(false);
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  useEffect(() => {
    if (!link) return;
    const timer = window.setTimeout(() => {
      clearHandoff();
      setLink(null);
      setExpired(true);
    }, link.expiresAt - Date.now());
    return () => window.clearTimeout(timer);
  }, [link]);
  function beforeLogin() {
    if (!link || link.expiresAt <= Date.now()) return;
    hold(link);
    try { sessionStorage.setItem(key, JSON.stringify(link)); } catch { /* SPA navigation still has the in-memory link. */ }
  }
  function finish(isExpired = false) {
    clearHandoff();
    setLink(null);
    setExpired(isExpired);
  }
  return { link, expired, beforeLogin, finish };
}
