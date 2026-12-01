import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export const sessionKey = ['session'] as const;

/** Current account; data === null means signed out. */
export function useSession() {
  return useQuery({ queryKey: sessionKey, queryFn: api.me, staleTime: 60_000, retry: 1 });
}

export function useSignOut() {
  const client = useQueryClient();
  return async () => {
    try { await api.logout(); } catch { /* the session is dropped locally either way */ }
    // Not client.clear(): that would drop the session query the screens are subscribed to, so the null below would
    // land in a fresh query nobody observes and the app would stay on the signed-in screens.
    await client.cancelQueries();
    client.removeQueries({ predicate: query => query.queryKey[0] !== sessionKey[0] });
    client.setQueryData(sessionKey, null);
  };
}
