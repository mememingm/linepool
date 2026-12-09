import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy, Search, X, type LucideIcon } from 'lucide-react';
import { CountUp } from '../fx/effects';
import { L } from '../i18n';
import { usd } from '../money';
import { track } from '../analytics';

/** Shared building blocks for OwnLine consoles. */

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'mute' | 'seal';

export function IconBadge({ icon: Icon, tone, size = 40 }: { icon: LucideIcon; tone?: Tone; size?: number }) {
  return <span className="oc-icon-badge" data-tone={tone} style={{ width: size, height: size }}><Icon size={Math.round(size * 0.5)} aria-hidden="true" /></span>;
}

export function PageHead({ eyebrow, title, lead, actions }: { eyebrow?: ReactNode; title: ReactNode; lead?: ReactNode; actions?: ReactNode }) {
  return <header className="oc-head">
    <div>{eyebrow && <span className="oc-eyebrow">{eyebrow}</span>}<h1>{title}</h1>{lead && <p>{lead}</p>}</div>
    {actions && <div className="oc-head-actions">{actions}</div>}
  </header>;
}

export function Panel({ title, desc, action, children, span, className = '', pad = true, id }: { title?: ReactNode; desc?: ReactNode; action?: ReactNode; children: ReactNode; span?: number; className?: string; pad?: boolean; id?: string }) {
  return <section id={id} className={`oc-panel ${className}`} style={span ? { gridColumn: `span ${span}` } as CSSProperties : undefined}>
    {(title || action) && <header className="oc-panel-head"><div>{title && <h2>{title}</h2>}{desc && <p>{desc}</p>}</div>{action}</header>}
    <div className={pad ? 'oc-panel-body' : ''}>{children}</div>
  </section>;
}

/** `money`: the value is US cents and shows as $0.00. `undefined` = loading skeleton, `null` = loaded empty ('—'). */
export function Kpi({ label, value, suffix, icon: Icon, tone, foot, side, href, decimals = 0, money = false }: { label: string; value: number | string | null | undefined; suffix?: string; icon: LucideIcon; tone?: Tone; foot?: ReactNode; side?: ReactNode; href?: string; decimals?: number; money?: boolean }) {
  const body = <>
    <div className="oc-kpi-top"><span className="oc-kpi-icon" data-tone={tone}><Icon size={17} aria-hidden="true" /></span><span className="oc-kpi-label">{label}</span></div>
    <div className="oc-kpi-mid"><strong>{value === undefined ? <span className="oc-skel" style={{ width: 70, height: 34 }} /> : value === null ? '—' : typeof value === 'string' ? value : money ? usd(value) : decimals ? value.toFixed(decimals) : <CountUp value={value} duration={1100} />}{typeof value === 'number' && suffix && <small>{suffix}</small>}</strong>{side}</div>
    {foot && <div className="oc-kpi-foot">{foot}</div>}
  </>;
  return href ? <a className="oc-kpi" data-tone={tone} href={href}>{body}</a> : <div className="oc-kpi" data-tone={tone}>{body}</div>;
}

/** Trend sparkline. */
export function Sparkline({ values, width = 96, height = 34 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return null;
  const max = Math.max(1, ...values);
  const step = width / (values.length - 1);
  const points = values.map((v, i) => [i * step, height - 3 - (v / max) * (height - 8)] as const);
  const line = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  return <svg className="oc-spark" viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true">
    <path className="oc-spark-area" d={`${line} L${width} ${height} L0 ${height} Z`} />
    <path className="oc-spark-line" d={line} pathLength={1} />
    <circle cx={points[points.length - 1]![0]} cy={points[points.length - 1]![1]} r="3" />
  </svg>;
}

/** Progress ring (0–100). */
export function Ring({ value, tone = 'ok', size = 64, label }: { value: number; tone?: Tone; size?: number; label?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return <svg className="oc-ring" data-tone={tone} viewBox="0 0 64 64" width={size} height={size} role="img" aria-label={label ?? `${Math.round(v)}%`}>
    <circle cx="32" cy="32" r="25" className="oc-ring-bg" />
    <circle cx="32" cy="32" r="25" className="oc-ring-fg" pathLength={100} style={{ strokeDasharray: `${v} 100` } as CSSProperties} transform="rotate(-100 32 32)" />
    <text x="32" y="36" textAnchor="middle">{Math.round(v)}<tspan fontSize="8">%</tspan></text>
  </svg>;
}

export type BarRow = { key: string; label: string; value: number; tip?: string; highlight?: boolean; tone?: Tone };
/** Vertical bars with values and labels. */
export function Bars({ rows, unit = '', height = 170, format }: { rows: BarRow[]; unit?: string; height?: number; format?: (value: number) => string }) {
  const show = (value: number) => format ? format(value) : `${value}${unit}`;
  const max = Math.max(1, ...rows.map(r => r.value));
  const every = rows.length > 16 ? Math.ceil(rows.length / 8) : 1;
  return <div className="oc-bars" style={{ height } as CSSProperties} role="img" aria-label={rows.map(r => `${r.tip ?? r.label} ${show(r.value)}`).join('，')}>
    {[0.25, 0.5, 0.75, 1].map(g => <i key={g} className="oc-bars-grid" style={{ bottom: `calc(22px + (100% - 22px) * ${g})` }} />)}
    {rows.map((row, index) => <div key={row.key} className="oc-bar" data-hl={row.highlight || undefined} data-tone={row.tone} title={`${row.tip ?? row.label} · ${show(row.value)}`} style={{ '--h': row.value / max, '--i': index } as CSSProperties}>
      <span className="oc-bar-val">{row.value ? (format ? format(row.value) : row.value) : ''}</span><b /><small>{index % every === 0 || row.highlight ? row.label : ''}</small>
    </div>)}
  </div>;
}

export type StackRow = { key: string; label: string; value: number; tone: Tone };
export function StackBar({ rows }: { rows: StackRow[] }) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  return <div className="oc-stack" role="img" aria-label={rows.map(r => `${r.label} ${r.value}`).join('，')}>
    {total ? rows.filter(r => r.value).map(r => <i key={r.key} data-tone={r.tone} style={{ flexGrow: r.value }} title={`${r.label} ${r.value}`} />) : <i data-tone="mute" style={{ flexGrow: 1 }} />}
  </div>;
}
export function Legend({ rows }: { rows: StackRow[] }) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  return <ul className="oc-legend">{rows.map(r => <li key={r.key}><i data-tone={r.tone} /><span>{r.label}</span><b>{r.value}</b><small>{total ? `${Math.round(r.value / total * 100)}%` : '—'}</small></li>)}</ul>;
}

export function Track({ value, tone = 'ok' }: { value: number; tone?: Tone }) {
  return <span className="oc-track" data-tone={tone}><i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></span>;
}

export function Dot({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className="oc-dot" data-tone={tone}><i aria-hidden="true" />{children}</span>;
}
export function Pill({ tone = 'mute', children }: { tone?: Tone; children: ReactNode }) {
  return <span className="oc-pill" data-tone={tone}>{children}</span>;
}

export type ChipItem<T extends string> = { value: T; label: string; count?: number; tone?: Tone };
export function Chips<T extends string>({ items, value, onChange, label }: { items: ChipItem<T>[]; value: T; onChange: (value: T) => void; label: string }) {
  return <div className="oc-chips" role="group" aria-label={label}>{items.map(item =>
    <button key={item.value} type="button" className="oc-chip" data-tone={item.tone} aria-pressed={value === item.value} onClick={() => onChange(item.value)}>
      {item.tone && <i aria-hidden="true" />}{item.label}{item.count !== undefined && <b>{item.count}</b>}
    </button>)}</div>;
}

export function SearchField({ value, onChange, placeholder, inputMode }: { value: string; onChange: (value: string) => void; placeholder: string; inputMode?: 'text' | 'tel' | 'numeric' }) {
  return <label className="oc-search"><Search size={15} aria-hidden="true" /><input value={value} maxLength={64} inputMode={inputMode} onChange={event => onChange(event.target.value)} placeholder={placeholder} aria-label={placeholder} /></label>;
}

export function Segmented<T extends string | number>({ options, value, onChange, label }: { options: { value: T; label: string }[]; value: T; onChange: (value: T) => void; label: string }) {
  return <div className="oc-seg" role="group" aria-label={label}>{options.map(o => <button key={String(o.value)} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>{o.label}</button>)}</div>;
}

/** Client-side paging. */
export function usePaged<T>(rows: T[], per: number, resetKey: unknown) {
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [resetKey]);
  const pages = Math.max(1, Math.ceil(rows.length / per));
  const current = Math.min(page, pages);
  return { page: current, pages, setPage, visible: rows.slice((current - 1) * per, current * per), total: rows.length };
}
export function Pager({ page, pages, total, unit, onPage }: { page: number; pages: number; total: number; unit: string; onPage: (page: number) => void }) {
  if (total === 0) return null;
  return <div className="oc-pager"><span>{L('共', 'Total')} {total} {unit}</span>{pages > 1 && <div>
    <button type="button" className="oc-icon" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label={L('上一页', 'Previous')}><ChevronLeft size={15} /></button>
    <span className="oc-mono">{page} / {pages}</span>
    <button type="button" className="oc-icon" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label={L('下一页', 'Next')}><ChevronRight size={15} /></button>
  </div>}</div>;
}

export function exportCsv(filename: string, rows: (string | number | null | undefined)[][]) {
  const text = '﻿' + rows.map(row => row.map(cell => {
    const raw = cell === null || cell === undefined ? '' : String(cell);
    const s = /^[\t\r=+\-@]/.test(raw) ? `'${raw}` : raw;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "3 分钟前" style relative time; re-renders every 30 s. */
export function useAgo() {
  const [, setTick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => setTick(v => v + 1), 30000); return () => window.clearInterval(t); }, []);
  return (value: string | null | undefined) => {
    if (!value) return '—';
    const diff = Date.now() - new Date(value).getTime();
    const abs = Math.abs(diff), future = diff < 0;
    if (abs < 60000) return L('刚刚', 'just now');
    const text = abs < 3600000 ? L(`${Math.round(abs / 60000)} 分钟`, `${Math.round(abs / 60000)} min`) : abs < 86400000 ? L(`${Math.round(abs / 3600000)} 小时`, `${Math.round(abs / 3600000)} h`) : L(`${Math.round(abs / 86400000)} 天`, `${Math.round(abs / 86400000)} d`);
    return future ? L(`${text}后`, `in ${text}`) : L(`${text}前`, `${text} ago`);
  };
}

export function CodePill({ code }: { code: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="oc-code" onClick={() => { void navigator.clipboard?.writeText(code).catch(() => undefined); track('code_copy', { kind: 'code' }); setDone(true); window.setTimeout(() => setDone(false), 1400); }} title={L('点击复制', 'Click to copy')}>
    <span>{code}</span>{done ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}<span className="oc-sr">{done ? L('已复制', 'Copied') : L('复制', 'Copy')}</span>
  </button>;
}

export type AlertItem = { key: string; tone: Tone; title: string; desc: string; count?: number; unit?: string; href?: string; icon: LucideIcon };
export function AlertList({ items, empty, onDismiss }: { items: AlertItem[]; empty: ReactNode; onDismiss?: (item: AlertItem) => void }) {
  if (!items.length) return <div className="oc-allclear">{empty}</div>;
  return <div className="oc-alerts">{items.map(item => {
    const Icon = item.icon;
    const inner = <><span className="oc-alert-icon" data-tone={item.tone}><Icon size={18} aria-hidden="true" /></span>
      <span className="oc-alert-text"><b>{item.title}</b><small>{item.desc}</small></span>
      {item.count !== undefined && <span className="oc-alert-count">{item.count}<small>{item.unit}</small></span>}
      {item.href && <ChevronRight size={16} className="oc-chev" aria-hidden="true" />}</>;
    const row = item.href ? <a key={item.key} className="oc-alert" href={item.href}>{inner}</a> : <div key={item.key} className="oc-alert">{inner}</div>;
    if (!onDismiss) return row;
    return <div key={item.key} className="oc-alert-wrap">{row}
      <button type="button" className="oc-alert-x" onClick={() => onDismiss(item)} title={L('知道了，先不提醒', 'Got it, hide this')} aria-label={L(`关闭提醒：${item.title}`, `Dismiss: ${item.title}`)}><X size={14} aria-hidden="true" /></button></div>;
  })}</div>;
}

export function Empty({ icon: Icon, title, desc, action }: { icon: LucideIcon; title: string; desc?: ReactNode; action?: ReactNode }) {
  return <div className="oc-empty" role="status"><span className="oc-empty-icon"><Icon size={22} aria-hidden="true" /></span><b>{title}</b>{desc && <p>{desc}</p>}{action}</div>;
}
export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return <div className="oc-skel-rows" aria-hidden="true">{Array.from({ length: rows }, (_, i) => <span key={i} className="oc-skel" style={{ width: `${92 - i * 9}%` }} />)}</div>;
}

/** Days ending today as YYYY-MM-DD keys (local time). */
export function lastDays(count: number) {
  const out: { key: string; label: string; tip: string }[] = [];
  const now = new Date();
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    out.push({ key, label: `${d.getMonth() + 1}/${d.getDate()}`, tip: L(`${d.getMonth() + 1} 月 ${d.getDate()} 日`, d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })) });
  }
  return out;
}
export function dayKey(value: string) {
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function useDaily<T>(items: T[] | undefined, at: (item: T) => string, days: number, weight: (item: T) => number = () => 1) {
  return useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items ?? []) { const k = dayKey(at(item)); counts.set(k, (counts.get(k) ?? 0) + weight(item)); }
    return lastDays(days).map((d, i, all) => ({ ...d, value: counts.get(d.key) ?? 0, highlight: i === all.length - 1 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, days]);
}

export function greeting() {
  const h = new Date().getHours();
  return h < 5 ? L('夜深了', 'Up late') : h < 11 ? L('早上好', 'Good morning') : h < 13 ? L('中午好', h < 12 ? 'Good morning' : 'Good afternoon') : h < 18 ? L('下午好', 'Good afternoon') : L('晚上好', 'Good evening');
}
/** Greeting + name with the punctuation of the current language (full-width comma only in Chinese). */
export function greetingTitle(name: ReactNode) {
  return <>{greeting()}{L('，', ', ')}<em>{name}</em></>;
}
export function todayLine() {
  const d = new Date();
  return L(`${d.getMonth() + 1} 月 ${d.getDate()} 日 · 星期${'日一二三四五六'[d.getDay()]}`, d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }));
}

/** Current value of a URL query parameter; follows in-app navigation (popstate). */
export function useQueryParam(name: string) {
  const read = () => new URLSearchParams(window.location.search).get(name) ?? '';
  const [value, setValue] = useState(read);
  useEffect(() => {
    const onPop = () => setValue(read());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);
  return value;
}
