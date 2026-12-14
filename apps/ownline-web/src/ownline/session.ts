import { useEffect, useState } from 'react';
import type { User } from '@linepool/contracts';
import { api, OwnlineApiError, setExpectedUser } from './api';

export type SessionState = { status: 'loading' } | { status: 'anonymous' } | { status: 'user'; user: User } | { status: 'error'; error: unknown };

/** Current session; 401 means anonymous. `refresh` re-reads it (after login, points grant, logout). */
export function useSession() {
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.me(controller.signal).then(user => { setExpectedUser(user.id); setState({ status: 'user', user }); }, error => {
      if (controller.signal.aborted) return;
      if (error instanceof OwnlineApiError && error.status === 401) { setExpectedUser(null); setState({ status: 'anonymous' }); }
      else setState({ status: 'error', error });
    });
    return () => controller.abort();
  }, [tick]);
  return { session: state, refresh: () => setTick(value => value + 1) };
}

export function loginHref(returnTo = window.location.pathname + window.location.search) {
  return `/login?redirect=${encodeURIComponent(returnTo)}`;
}

export async function logout(returnTo = '/') {
  try { await api.logout(); } catch { /* already signed out */ }
  window.location.assign(returnTo);
}
