import { useEffect, useRef, useState } from 'react';
import { useLoad } from '../ui';

type Page<T> = { items: T[]; nextCursor: string | null };

/** Rebuild the loaded window from fresh cursors, then replace it atomically. */
export function useOutboundPages<T extends { id: string; createdAt: string }>(
  scope: string,
  load: (cursor: string | null, signal: AbortSignal) => Promise<Page<T>>,
) {
  const [request, setRequest] = useState({ scope, pages: 1 });
  const pages = request.scope === scope ? request.pages : 1;
  const tail = useRef<{ scope: string; pages: number; row: T } | null>(null);
  useEffect(() => {
    tail.current = null;
    setRequest(prev => (prev.scope === scope && prev.pages === 1 ? prev : { scope, pages: 1 }));
  }, [scope]);
  const result = useLoad(async signal => {
    const rows = new Map<string, T>();
    let cursor: string | null = null;
    let loaded = 0;
    const previousTail = pages > 1 && tail.current?.scope === scope ? tail.current.row : null;
    let oldest: T | undefined;
    do {
      const next = await load(cursor, signal);
      loaded++;
      for (const row of next.items) rows.set(row.id, row);
      oldest = next.items.at(-1) ?? oldest;
      cursor = next.nextCursor;
    } while (cursor && (loaded < pages || (previousTail && oldest &&
      (oldest.createdAt > previousTail.createdAt ||
        (oldest.createdAt === previousTail.createdAt && oldest.id < previousTail.id)))));
    if (!signal.aborted && oldest && pages > 1 && (tail.current?.scope !== scope || tail.current.pages !== pages)) {
      tail.current = { scope, pages, row: oldest };
    }
    return { scope, items: [...rows.values()], nextCursor: cursor, loaded };
  }, [scope, pages], 15000);
  const data = result.data?.scope === scope ? result.data : undefined;
  return {
    items: data?.items,
    cursor: data?.nextCursor,
    busy: result.loading,
    error: result.error,
    reload: result.reload,
    more: () => {
      if (!result.loading && data?.nextCursor) setRequest({ scope, pages: data.loaded + 1 });
    },
  };
}
