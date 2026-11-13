import { useEffect, useId, useRef, useState } from 'react';

/**
 * Ink-wash decorations for OwnLine (水墨 × 信号). Pure SVG/CSS, no external fonts or images.
 * Everything here is aria-hidden decoration; meaning stays in the surrounding text.
 */

/** Vermilion seal (朱印). `chars` are laid out right-to-left in columns like a real seal. */
export function Seal({ chars = '专属', size = 44, tone = 'red', stamp = false, className = '' }: { chars?: string; size?: number; tone?: 'red' | 'ink' | 'hollow'; stamp?: boolean; className?: string }) {
  const id = useId().replace(/:/g, '');
  const list = [...chars];
  const cols = list.length <= 2 ? 1 : 2;
  const rows = Math.ceil(list.length / cols);
  const cell = 100 / Math.max(cols, rows);
  const width = cols * cell, height = rows * cell;
  const fill = tone === 'ink' ? 'var(--ol-ink)' : 'var(--ol-seal)';
  return <svg className={`ol-seal${stamp ? ' is-stamp' : ''} ${className}`} viewBox={`0 0 ${width + 12} ${height + 12}`} width={size * (width + 12) / (height + 12)} height={size} aria-hidden="true" focusable="false">
    <defs>
      <filter id={`r${id}`} x="-5%" y="-5%" width="110%" height="110%">
        <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" result="n" />
        <feDisplacementMap in="SourceGraphic" in2="n" scale="3.2" />
      </filter>
      <mask id={`m${id}`}>
        <rect width="100%" height="100%" fill="#fff" />
        <rect width="100%" height="100%" fill="#000" filter={`url(#g${id})`} opacity="0.35" />
      </mask>
      <filter id={`g${id}`}><feTurbulence type="fractalNoise" baseFrequency="1.6" numOctaves="1" seed="3" /><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.4 1.1" /></filter>
    </defs>
    <g filter={`url(#r${id})`} mask={`url(#m${id})`}>
      {tone === 'hollow'
        ? <rect x="6" y="6" width={width} height={height} rx="7" fill="none" stroke="var(--ol-seal)" strokeWidth="6" />
        : <rect x="4" y="4" width={width + 4} height={height + 4} rx="8" fill={fill} />}
      {list.map((char, index) => {
        const col = cols - 1 - Math.floor(index / rows), row = index % rows;
        return <text key={index} x={6 + col * cell + cell / 2} y={6 + row * cell + cell * 0.8} textAnchor="middle" fontSize={cell * 0.86}
          fontFamily="STKaiti, KaiTi, 'Kaiti SC', 楷体, serif" fontWeight="700" fill={tone === 'hollow' ? 'var(--ol-seal)' : 'var(--ol-seal-text)'}>{char}</text>;
      })}
    </g>
  </svg>;
}

/** Layered ink mountains with drifting mist. Used as a page backdrop. */
export function Mountains({ className = '' }: { className?: string }) {
  const id = useId().replace(/:/g, '');
  return <svg className={`ol-mountains ${className}`} viewBox="0 0 1440 360" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">
    <defs>
      <filter id={`b${id}`}><feTurbulence type="fractalNoise" baseFrequency="0.012 0.04" numOctaves="3" seed="4" result="n" /><feDisplacementMap in="SourceGraphic" in2="n" scale="26" /><feGaussianBlur stdDeviation="1.4" /></filter>
      <linearGradient id={`f${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--ol-ink)" stopOpacity="0.55" /><stop offset="1" stopColor="var(--ol-ink)" stopOpacity="0" /></linearGradient>
      <linearGradient id={`n${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--ol-ink)" stopOpacity="0.9" /><stop offset="0.7" stopColor="var(--ol-ink)" stopOpacity="0.25" /><stop offset="1" stopColor="var(--ol-ink)" stopOpacity="0" /></linearGradient>
    </defs>
    <g filter={`url(#b${id})`}>
      <path className="ol-mt-far" fill={`url(#f${id})`} d="M0 250 C 120 200 180 120 260 150 S 380 230 450 190 S 560 70 640 110 S 760 220 840 180 S 960 90 1040 130 S 1180 230 1260 170 S 1380 120 1440 160 L 1440 360 L 0 360 Z" opacity="0.35" />
      <path className="ol-mt-mid" fill={`url(#f${id})`} d="M0 290 C 90 240 150 200 230 230 S 330 290 420 250 S 520 160 600 200 S 700 290 800 260 S 930 170 1010 210 S 1120 300 1210 260 S 1340 220 1440 250 L 1440 360 L 0 360 Z" opacity="0.55" />
      <path className="ol-mt-near" fill={`url(#n${id})`} d="M0 330 C 70 300 120 260 190 280 S 300 330 360 310 S 430 260 520 290 S 640 340 720 320 L 1440 360 L 0 360 Z" opacity="0.9" />
      <path className="ol-mt-near" fill={`url(#n${id})`} d="M900 360 C 980 300 1040 250 1120 270 S 1230 320 1300 290 S 1400 250 1440 270 L 1440 360 Z" opacity="0.8" />
    </g>
    <g className="ol-mist"><ellipse cx="300" cy="250" rx="320" ry="26" /><ellipse cx="1100" cy="215" rx="380" ry="22" /><ellipse cx="760" cy="300" rx="420" ry="20" /></g>
  </svg>;
}

/** A single brush stroke (used under headings). */
export function Brush({ className = '' }: { className?: string }) {
  return <svg className={`ol-brush ${className}`} viewBox="0 0 400 24" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <path d="M4 15 C 60 6 130 8 200 11 S 330 16 396 8" pathLength="1" />
  </svg>;
}

/** Ensō ring that draws itself; used for signal / loading. */
export function Enso({ size = 120, className = '' }: { size?: number; className?: string }) {
  return <svg className={`ol-enso ${className}`} viewBox="0 0 120 120" width={size} height={size} aria-hidden="true" focusable="false">
    <path d="M86 22 C 62 4 22 14 14 50 C 6 88 44 112 76 102 C 104 92 112 60 98 38" pathLength="1" />
  </svg>;
}

/** Incense stick that burns down with the remaining time (lock countdown, P6). */
export function Incense({ until, total }: { until: string; total: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  const left = Math.max(0, new Date(until).getTime() - now);
  const ratio = total > 0 ? Math.min(1, left / total) : 0;
  return <div className={`ol-incense${left < 60000 ? ' is-urgent' : ''}`} aria-hidden="true">
    <span className="ol-incense-ash" />
    <span className="ol-incense-stick" style={{ width: `${ratio * 100}%` }}><i className="ol-incense-ember" /><i className="ol-smoke" /><i className="ol-smoke" /><i className="ol-smoke" /></span>
  </div>;
}

/** Remembers the largest remaining time seen, so the incense length starts full. */
export function useInitialSpan(until: string | null, floor = 600000) {
  const span = useRef(floor);
  const last = useRef<string | null>(null);
  if (until && until !== last.current) {
    last.current = until;
    span.current = Math.max(floor, new Date(until).getTime() - Date.now());
  }
  return span.current;
}

/** Chinese ordinal numerals for steps. */
export const NUMERALS = ['壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'];
