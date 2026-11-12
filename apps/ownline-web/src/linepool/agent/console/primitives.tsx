import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Copy, Inbox, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useDisplayPreferences } from '../../preferences/useDisplayPreferences';
import type { Tone } from './diagnosis';

/* ---------- Formatting ---------- */
export function formatDateTime(value: string | Date | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}
export function formatDate(value: string | Date | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? `${date.getMonth() + 1}/${date.getDate()}` : '—';
}
export function daysLeft(value: string, now = Date.now()) {
  return Math.max(0, Math.ceil((Date.parse(value) - now) / 86400000));
}
export function classNames(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ');
}
/** Relative time for recent events ("3 分钟前"); falls back to the date for anything older than a week. */
export function useAgo() {
  const p = useDisplayPreferences();
  return (value: string | null | undefined) => {
    if (!value) return '—';
    const seconds = (Date.now() - Date.parse(value)) / 1000;
    if (!Number.isFinite(seconds)) return '—';
    if (seconds < 45) return p.t('刚刚');
    if (seconds < 3600) return p.t('{count} 分钟前', { count: Math.round(seconds / 60) });
    if (seconds < 86400) return p.t('{count} 小时前', { count: Math.floor(seconds / 3600) });
    if (seconds < 7 * 86400) return p.t('{count} 天前', { count: Math.floor(seconds / 86400) });
    return formatDateTime(value);
  };
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function useCountUp(value: number | undefined, decimals = 0, duration = 900) {
  const [shown, setShown] = useState(0);
  const previous = useRef(0);
  useEffect(() => {
    const target = value ?? 0;
    const from = previous.current;
    previous.current = target;
    if (!Number.isFinite(target) || target === from || reducedMotion()) { setShown(target); return; }
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 4);
      setShown(Number((from + (target - from) * eased).toFixed(decimals)));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, decimals, duration]);
  return shown;
}
export function CountUp({ value, decimals = 0 }: { value: number; decimals?: number }) {
  const p = useDisplayPreferences();
  const shown = useCountUp(value, decimals);
  return <>{decimals ? shown.toFixed(decimals) : p.n(shown)}</>;
}

/* ---------- Layout ---------- */
export function Page({ children }: { children: ReactNode }) {
  return <div className="lp-console-page">{children}</div>;
}
export function PageHead({ eyebrow, title, lead, actions }: { eyebrow: ReactNode; title: ReactNode; lead?: ReactNode; actions?: ReactNode }) {
  return <header className="lp-console-head">
    <div><span className="lp-console-eyebrow">{eyebrow}</span><h1 className="lp-console-title">{title}</h1>{lead && <p className="lp-console-lead">{lead}</p>}</div>
    {actions && <div className="lp-console-actions">{actions}</div>}
  </header>;
}
export function Card({ title, description, action, children, span = 12, className, id }: { title?: string; description?: ReactNode; action?: ReactNode; children: ReactNode; span?: 3 | 4 | 5 | 6 | 7 | 8 | 12; className?: string; id?: string }) {
  const p = useDisplayPreferences();
  return <section id={id} className={classNames('lp-console-card', `lp-console-s${span}`, className)}>
    {title && <header className="lp-console-card-head"><div><h2>{p.t(title)}</h2>{description && <p>{typeof description === 'string' ? p.t(description) : description}</p>}</div>{action}</header>}
    {children}
  </section>;
}

/* ---------- KPI ---------- */
export function Kpi({ label, icon: Icon, value, decimals = 0, suffix, foot, tone, href, side }: {
  label: string; icon: LucideIcon; value: number | undefined; decimals?: number; suffix?: string; foot?: ReactNode; tone?: 'alert'; href?: string; side?: ReactNode;
}) {
  const p = useDisplayPreferences();
  const body = <>
    <span className="lp-console-kpi-label"><Icon size={15} aria-hidden="true" />{p.t(label)}</span>
    <span className="lp-console-kpi-value">{value === undefined ? '—' : <><CountUp value={value} decimals={decimals} />{suffix && <small>{suffix}</small>}</>}</span>
    {side}
    {foot && <span className="lp-console-kpi-foot">{foot}</span>}
  </>;
  const className = 'lp-console-card lp-console-kpi lp-console-s3';
  const ariaLabel = value === undefined ? p.t(label) : `${p.t(label)} ${p.n(value, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix ?? ''}`;
  return href ? <a className={className} href={href} data-tone={tone} aria-label={ariaLabel}>{body}</a> : <article className={className} data-tone={tone}>{body}</article>;
}
export function Ring({ value, tone = 'ok' }: { value: number; tone?: Tone }) {
  const radius = 19, circumference = 2 * Math.PI * radius;
  const [shown, setShown] = useState(0);
  useEffect(() => { const frame = requestAnimationFrame(() => setShown(Math.max(0, Math.min(100, value)))); return () => cancelAnimationFrame(frame); }, [value]);
  return <svg className="lp-console-ring" viewBox="0 0 48 48" aria-hidden="true">
    <circle cx="24" cy="24" r={radius} />
    <circle cx="24" cy="24" r={radius} stroke={`var(--${tone})`} strokeDasharray={`${circumference * shown / 100} ${circumference}`} transform="rotate(-90 24 24)" />
  </svg>;
}
export function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2 || !values.some(value => value > 0)) return null;
  const max = Math.max(1, ...values), w = 88, h = 34, step = w / (values.length - 1);
  const points = values.map((value, index) => [index * step, h - 4 - (value / max) * (h - 8)] as const);
  const line = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const last = points[points.length - 1]!;
  return <svg className="lp-console-spark" viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
    <defs><linearGradient id="lp-console-spark-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="var(--signal)" stopOpacity=".25" /><stop offset="1" stopColor="var(--signal)" stopOpacity="0" /></linearGradient></defs>
    <polygon points={`0,${h} ${line} ${w},${h}`} fill="url(#lp-console-spark-fill)" />
    <polyline points={line} fill="none" stroke="var(--signal)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    <circle cx={last[0]} cy={last[1]} r="3" fill="var(--signal)" />
  </svg>;
}

/* ---------- Small pieces ---------- */
export function Pill({ tone = 'mute', dot = true, children }: { tone?: Tone | 'ink'; dot?: boolean; children: ReactNode }) {
  return <span className="lp-console-pill" data-tone={tone}>{dot && <i aria-hidden="true" />}{children}</span>;
}
export function DotLabel({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className="lp-console-dotlabel" data-tone={tone}><i aria-hidden="true" />{children}</span>;
}
const platformColors: Record<string, string> = { google: '#4285f4', telegram: '#229ed9', whatsapp: '#25a35a', openai: '#2b2a27', claude: '#c96442', instagram: '#d6336c', match: '#e3245d' };
const fallbackColors = ['#6d5bd0', '#0f8b8d', '#c2410c', '#4d7c0f', '#9333ea', '#0369a1'];
const knownCodes: Record<string, string> = { google: 'GO', telegram: 'TG', whatsapp: 'WA', openai: 'AI', claude: 'CL', instagram: 'IG', match: 'MA' };
const platformKey = (id: string, name: string) => (id || name).toLowerCase();
const platformColor = (id: string, name: string) => {
  const key = platformKey(id, name);
  return platformColors[key] ?? fallbackColors[[...key].reduce((sum, char) => sum + char.charCodeAt(0), 0) % fallbackColors.length];
};
/** Two letters from the name (word initials, else first two characters); the badge keeps its full name in the title. */
const platformBaseCode = (id: string, name: string) => {
  const label = name || id;
  const words = label.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const code = words.length > 1 ? words.slice(0, 2).map(word => word[0]).join('') : (words[0] ?? label).slice(0, 2);
  return code.toUpperCase();
};
/** Deterministic and collision-free within one page, so 60 platforms do not all share a letter. */
export function platformCodes(platforms: Array<{ id: string; name: string }>): Map<string, string> {
  const codes = new Map<string, string>();
  const used = new Set<string>();
  for (const platform of platforms) {
    if (codes.has(platform.id)) continue;
    const base = knownCodes[platformKey(platform.id, platform.name)] ?? platformBaseCode(platform.id, platform.name);
    let code = base; let suffix = 2;
    while (used.has(code)) { code = `${base.charAt(0)}${suffix}`; suffix += 1; }
    codes.set(platform.id, code);
    used.add(code);
  }
  return codes;
}
export function PlatformLogo({ id, name, size, code }: { id: string; name: string; size?: 'lg'; code?: string }) {
  const label = code ?? knownCodes[platformKey(id, name)] ?? platformBaseCode(id, name);
  return <span className="lp-console-plogo" data-size={size} data-code2={label.length > 1 || undefined} style={{ background: platformColor(id, name) }} title={name} aria-hidden="true">{label}</span>;
}
export function useCopy() {
  const p = useDisplayPreferences();
  return async (value: string, success = '已复制') => {
    try { await navigator.clipboard.writeText(value); toast.success(p.t(success)); }
    catch { toast.error(p.t('复制失败，请手动选择')); }
  };
}
export function CodePill({ code }: { code: string }) {
  const p = useDisplayPreferences();
  const copy = useCopy();
  return <span className="lp-console-code">{code}<button type="button" aria-label={p.t('复制验证码')} onClick={event => { event.stopPropagation(); void copy(code, '验证码已复制'); }}><Copy size={14} aria-hidden="true" /></button></span>;
}
export function CopyButton({ value, label = '复制', success = '已复制', variant }: { value: string; label?: string; success?: string; variant?: 'primary' }) {
  const p = useDisplayPreferences();
  const copy = useCopy();
  const [done, setDone] = useState(false);
  return <button type="button" className="lp-console-btn" data-size="sm" data-variant={variant} onClick={event => { event.stopPropagation(); void copy(value, success).then(() => { setDone(true); window.setTimeout(() => setDone(false), 1500); }); }}>
    {done ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{p.t(done ? '已复制' : label)}
  </button>;
}
export function LinkButton({ href, children, variant, arrow = false, size }: { href: string; children: ReactNode; variant?: 'primary' | 'signal' | 'ghost'; arrow?: boolean; size?: 'sm' }) {
  return <a className="lp-console-btn" data-variant={variant} data-size={size} href={href}>{children}{arrow && <ArrowRight size={14} aria-hidden="true" />}</a>;
}
export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="lp-console-link" href={href}>{children}<ArrowRight size={13} aria-hidden="true" /></a>;
}
export function Empty({ icon: Icon = Inbox, title, description, action }: { icon?: LucideIcon; title: string; description: ReactNode; action?: ReactNode }) {
  const p = useDisplayPreferences();
  return <div className="lp-console-empty"><span><Icon size={22} aria-hidden="true" /></span><b>{p.t(title)}</b><span>{typeof description === 'string' ? p.t(description) : description}</span>{action}</div>;
}
export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  const p = useDisplayPreferences();
  return <div className="lp-console-sk-rows" role="status" aria-label={p.t('正在加载')}>{Array.from({ length: rows }, (_, index) => <span className="lp-console-sk" key={index} />)}</div>;
}
export function Chip({ active, onClick, tone, count, children }: { active: boolean; onClick: () => void; tone?: Tone; count?: number; children: ReactNode }) {
  const p = useDisplayPreferences();
  return <button type="button" className="lp-console-chip" aria-pressed={active} onClick={onClick}>{tone && <i data-tone={tone} aria-hidden="true" />}{children}{count !== undefined && <b>{p.n(count)}</b>}</button>;
}
export function Pager({ page, totalPages, totalItems, unit, onPage, filtered, jump }: { page: number; totalPages: number; totalItems: number; unit: string; onPage: (page: number) => void; filtered?: boolean; jump?: boolean }) {
  const p = useDisplayPreferences();
  const pages = Math.max(1, totalPages);
  return <div className="lp-console-pager"><span>{p.t('共')} {p.n(totalItems)} {p.t(unit)}{filtered ? ` · ${p.t('已筛选')}` : ''}</span><span className="lp-console-pager-buttons">
    <button type="button" className="lp-console-btn" data-size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>{p.t('上一页')}</button>
    <span className="lp-console-mono">{page} / {pages}</span>
    <button type="button" className="lp-console-btn" data-size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>{p.t('下一页')}</button>
    {jump && pages > 1 && <label className="lp-console-pager-jump">{p.t('跳至')}<input key={page} type="number" min={1} max={pages} defaultValue={page} aria-label={p.t('跳转页码')} onKeyDown={event => {
      if (event.key !== 'Enter') return;
      const target = Number(event.currentTarget.value);
      if (Number.isInteger(target) && target >= 1 && target <= pages) onPage(target);
    }} /><span>/ {pages}</span></label>}
  </span></div>;
}

/* ---------- Charts ---------- */
export function StackBar({ rows }: { rows: Array<{ key: string; value: number; tone: Tone }> }) {
  const visible = rows.filter(row => row.value > 0);
  return <span className="lp-console-stackbar" aria-hidden="true">{visible.map(row => <i key={row.key} data-tone={row.tone} style={{ flexGrow: row.value }} />)}</span>;
}
export function Track({ value, tone }: { value: number; tone: Tone }) {
  return <span className="lp-console-track" aria-hidden="true"><i data-tone={tone} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></span>;
}
export function Bars({ rows, label, unit }: { rows: Array<{ key: string; label: string; tip: string; value: number; today?: boolean }>; label: string; unit: string }) {
  const p = useDisplayPreferences();
  const max = Math.max(1, ...rows.map(row => row.value));
  const step = rows.length > 16 ? Math.ceil(rows.length / 8) : 1;
  const gap = rows.length > 20 ? '4px' : '10px';
  return <>
    <div className="lp-console-plot" style={{ ['--gap' as string]: gap }} role="img" aria-label={`${p.t(label)}: ${rows.map(row => `${row.tip} ${row.value}`).join(', ')}`}>
      {rows.map((row, index) => <div className="lp-console-bar-col" key={row.key} data-today={row.today || undefined} style={{ ['--h' as string]: `${row.value ? Math.max(4, row.value / max * 100) : 0}%` }}>
        <span>{row.tip} · {p.n(row.value)} {p.t(unit)}</span>
        <span className="lp-console-bar" data-zero={!row.value || undefined} style={{ ['--i' as string]: index }} />
      </div>)}
    </div>
    <div className="lp-console-axis" style={{ ['--gap' as string]: gap }} aria-hidden="true">{rows.map((row, index) => <span key={row.key}>{index % step === 0 || index === rows.length - 1 ? row.label : ''}</span>)}</div>
  </>;
}
/** Service period: elapsed share, plus a red tick where the number's own resource expires first. */
export function PeriodBar({ start, end, resourceEnd, active }: { start: string; end: string; resourceEnd?: string | null; active: boolean }) {
  const p = useDisplayPreferences();
  const from = Date.parse(start), to = Date.parse(end), now = Date.now();
  const total = Math.max(1, to - from);
  const done = Math.max(0, Math.min(1, (Math.min(now, to) - from) / total));
  const cut = resourceEnd && Date.parse(resourceEnd) < to ? Math.max(0, Math.min(.99, (Date.parse(resourceEnd) - from) / total)) : null;
  return <div className="lp-console-period">
    <div className="lp-console-period-track"><span data-done={!active || undefined} style={{ width: `${done * 100}%` }} />{cut !== null && <em style={{ left: `${cut * 100}%` }} title={p.t('号码到期时间')} />}</div>
    <small><span>{active ? p.t('剩 {count} 天', { count: daysLeft(end, now) }) : p.t('已结束')}</span><span>{formatDate(end)}</span></small>
  </div>;
}
