import { useEffect, useRef, useState } from 'react';

/**
 * Receipt decorations for OwnLine (回执). Pure CSS; everything here is aria-hidden decoration and the meaning stays in the surrounding text.
 * The module keeps its historic name so existing imports stay stable.
 */

/** Rubber stamp. `size` is the visual height in px; `tone` red (default) / ink / hollow / mark. */
export function Seal({ chars = '专属', size = 44, tone = 'red', stamp = false, className = '' }: { chars?: string; size?: number; tone?: 'red' | 'ink' | 'hollow' | 'mark'; stamp?: boolean; className?: string }) {
  // Small marks (list bullets, step markers) are straight square tags; only large or animated ones are rotated rubber stamps.
  if (!stamp && size < 60) {
    const box = Math.round(size * 0.8);
    return <span className={`ol-tag ${className}`} data-tone={tone} style={{ width: chars.length > 1 ? undefined : box, minWidth: box, height: box, fontSize: Math.max(11, Math.round(box * (chars.length > 2 ? 0.34 : 0.46))) }} aria-hidden="true">{chars}</span>;
  }
  const fontSize = Math.max(11, Math.round(size * (chars.length > 3 ? 0.26 : 0.34)));
  return <span className={`ol-seal${stamp ? ' is-stamp' : ''} ${className}`} data-tone={tone === 'red' ? undefined : tone} style={{ fontSize, borderWidth: size >= 80 ? 4 : 3 }} aria-hidden="true">{chars}</span>;
}

/** Dotted paper strip that runs out with the remaining time (lock countdown, P6). */
export function Incense({ until, total }: { until: string; total: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  const left = Math.max(0, new Date(until).getTime() - now);
  const ratio = total > 0 ? Math.min(1, left / total) : 0;
  return <div className={`ol-incense${left < 60000 ? ' is-urgent' : ''}`} aria-hidden="true">
    <span className="ol-incense-stick" style={{ width: `${ratio * 100}%` }} />
  </div>;
}

/** Remembers the largest remaining time seen, so the strip starts full. */
export function useInitialSpan(until: string | null, floor = 600000) {
  const span = useRef(floor);
  const last = useRef<string | null>(null);
  if (until && until !== last.current) {
    last.current = until;
    span.current = Math.max(floor, new Date(until).getTime() - Date.now());
  }
  return span.current;
}

/** Line numbers for steps, printed like receipt items. */
export const NUMERALS = ['01', '02', '03', '04', '05', '06', '07', '08', '09'];
