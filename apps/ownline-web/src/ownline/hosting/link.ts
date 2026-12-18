import { useEffect, useState } from 'react';

const path = '/claim/usimbox';
const key = 'noonping.usimbox.login';
const lifetime = 10 * 60_000;
const batchPath = '/team/claim';
const batchKey = 'noonping.usimbox.batch.login';
const batchLifetime = 15 * 60_000;
const credential = /^[0-9a-f]{64}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type HostingLink = { token: string; expiresAt: number };
export type BatchHostingLink = { batchToken: string; teamId: string | null; expiresAt: number };
let incoming: HostingLink | null = null;
let expiryTimer: number | undefined;
let incomingBatch: BatchHostingLink | null = null;
let batchExpiryTimer: number | undefined;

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

function clearBatchHandoff() {
  window.clearTimeout(batchExpiryTimer);
  incomingBatch = null;
  try { sessionStorage.removeItem(batchKey); } catch { /* Tab storage may be disabled. */ }
}

function holdBatch(link: BatchHostingLink) {
  window.clearTimeout(batchExpiryTimer);
  incomingBatch = link;
  batchExpiryTimer = window.setTimeout(clearBatchHandoff, link.expiresAt - Date.now());
}

/** Run before the site gate, routing and analytics. Never pass the fragment to a redirect. */
export function captureBatchHostingLink() {
  const { pathname, search, hash } = window.location;
  const cleanPath = pathname.replace(/\/+$/, '');
  const params = new URLSearchParams(search);
  const rawTeamId = params.get('teamId')?.trim() ?? '';
  const teamId = uuidPattern.test(rawTeamId) ? rawTeamId : null;
  if (cleanPath === batchPath && (hash || params.has('batchToken'))) {
    const cleanUrl = teamId ? `${batchPath}?teamId=${encodeURIComponent(teamId)}` : batchPath;
    window.history.replaceState(window.history.state, '', cleanUrl);
    clearBatchHandoff();
    const token = hash.slice('#batchToken='.length);
    if (hash.startsWith('#batchToken=') && credential.test(token)) {
      holdBatch({ batchToken: token, teamId, expiresAt: Date.now() + batchLifetime });
    }
    return;
  }
  if (cleanPath !== batchPath && cleanPath !== '/team' && !['/login', '/register', '/forgot'].includes(cleanPath)) {
    clearBatchHandoff();
    return;
  }
  try {
    const raw = sessionStorage.getItem(batchKey);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (
      typeof saved?.batchToken === 'string' && credential.test(saved.batchToken)
      && (saved.teamId === null || (typeof saved.teamId === 'string' && uuidPattern.test(saved.teamId)))
      && Number.isFinite(saved.expiresAt) && saved.expiresAt > Date.now()
    ) {
      holdBatch({ batchToken: saved.batchToken, teamId: saved.teamId ?? teamId, expiresAt: saved.expiresAt });
      return;
    }
  } catch { /* Missing or invalid tab storage cannot authorize a batch claim. */ }
  clearBatchHandoff();
}

/** Run before the site gate, routing and analytics. Never pass the fragment to a redirect. */
export function captureHostingLink() {
  captureBatchHostingLink();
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

export function useBatchHostingLink() {
  const [link, setLink] = useState(() => incomingBatch);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    function onHashChange() {
      if (!window.location.hash) return;
      captureBatchHostingLink();
      setLink(incomingBatch);
      setExpired(false);
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  useEffect(() => {
    if (!link) return;
    const timer = window.setTimeout(() => {
      clearBatchHandoff();
      setLink(null);
      setExpired(true);
    }, Math.max(0, link.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [link]);
  function beforeLogin() {
    if (!link || link.expiresAt <= Date.now()) return;
    holdBatch(link);
    try { sessionStorage.setItem(batchKey, JSON.stringify(link)); } catch { /* SPA navigation still has the in-memory link. */ }
  }
  function finish(isExpired = false) {
    clearBatchHandoff();
    setLink(null);
    setExpired(isExpired);
  }
  return { link, expired, beforeLogin, finish };
}
