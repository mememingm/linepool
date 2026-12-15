import { createContext, useContext, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { StorefrontUser as User } from '@westripa/storefront-sdk';
import { api, isUnauthenticated } from './api';

export type Session =
  | { status: 'loading' }
  | { status: 'anonymous' }
  | { status: 'user'; user: User }
  | { status: 'error'; error: unknown };

const SessionContext = createContext<{ session: Session; refresh: () => Promise<void> } | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async ({ signal }) => {
      try { return await api.me(signal); } catch (error) { if (isUnauthenticated(error)) return null; throw error; }
    },
    staleTime: 30_000,
    retry: false,
  });
  const session: Session = me.isPending
    ? { status: 'loading' }
    : me.isError ? { status: 'error', error: me.error }
    : me.data ? { status: 'user', user: me.data } : { status: 'anonymous' };
  const refresh = () => client.invalidateQueries({ queryKey: ['me'] });
  return <SessionContext.Provider value={{ session, refresh }}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

export function loginHref(returnTo = window.location.pathname + window.location.search) {
  return `/login?redirect=${encodeURIComponent(returnTo)}`;
}

/** Only same-site paths are accepted as a post-login destination. */
export function safeRedirect(value: string | null, fallback = '/app') {
  return value && value.startsWith('/') && !value.startsWith('//') ? value : fallback;
}
