import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { navigate } from '../app/router';
import { errorText } from './api';
import { BRAND } from './brand';
import { Seal } from './ink';
import { BrandSymbol } from './BrandMark';
import { useSiteBrand } from './site';
import { track } from './analytics';
import { L, LANG, isEn, setLang } from './i18n';
import './ownline.css';

/** +12135550123 → +1 (213) 555-0123; masked +1213******* → +1 (213) •••-••••. */
export function formatPhone(value: string) {
  const match = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(value);
  if (match) return `+1 (${match[1]}) ${match[2]}-${match[3]}`;
  const masked = /^\+1(\d{3})\*{7}$/.exec(value);
  if (masked) return `+1 (${masked[1]}) •••-••••`;
  return value;
}
export function areaOf(value: string) { return /^\+1(\d{3})/.exec(value)?.[1] ?? ''; }
export function formatTime(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
export function formatDate(value: string | null | undefined) { return value ? formatTime(value).slice(0, 10) : '—'; }
export function daysLeft(value: string) { return Math.ceil((new Date(value).getTime() - Date.now()) / 86400000); }

export function useTitle(title: string | null) {
  const brand = useSiteBrand();
  useEffect(() => {
    if (title === null) return;
    document.title = title ? `${title} · ${brand.name}` : brand.title;
  }, [title, brand.name, brand.title]);
}

/** Loads data with an abortable loader; `reload` re-runs it. */
export function useLoad<T>(loader: (signal: AbortSignal) => Promise<T>, deps: unknown[] = [], intervalMs?: number) {
  const [state, setState] = useState<{ data?: T; error?: unknown; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  useEffect(() => {
    const controller = new AbortController();
    setState(current => ({ ...current, loading: true }));
    loaderRef.current(controller.signal).then(data => { if (!controller.signal.aborted) setState({ data, loading: false }); },
      error => { if (!controller.signal.aborted) setState(current => ({ data: current.data, error, loading: false })); });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  useEffect(() => {
    if (!intervalMs) return;
    const timer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        setTick(value => value + 1);
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  const reload = useCallback(() => setTick(value => value + 1), []);
  return { ...state, reload };
}

export function Button({ children, variant = 'primary', size = 'md', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' | 'quiet'; size?: 'sm' | 'md' | 'lg' }) {
  return <button type="button" {...props} className={`ol-btn ol-btn-${variant} ol-btn-${size} ${props.className ?? ''}`}>{children}</button>;
}
export function LinkButton({ href, children, variant = 'primary', size = 'md', onClick }: { href: string; children: ReactNode; variant?: 'primary' | 'ghost' | 'quiet'; size?: 'sm' | 'md' | 'lg'; onClick?: () => void }) {
  return <a href={href} onClick={onClick} className={`ol-btn ol-btn-${variant} ol-btn-${size}`}>{children}</a>;
}
export function Card({ children, className = '', title, action }: { children: ReactNode; className?: string; title?: ReactNode; action?: ReactNode }) {
  return <section className={`ol-card ${className}`}>{(title || action) && <header className="ol-card-head">{title && <h2>{title}</h2>}{action}</header>}{children}</section>;
}
export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'info'; children: ReactNode }) {
  return <span className={`ol-badge ol-badge-${tone}`}>{children}</span>;
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="ol-empty" role="status"><p>{title}</p>{children}</div>;
}
export function Loading({ label = L('正在加载', 'Loading') }: { label?: string }) {
  return <div className="ol-loading" role="status" aria-live="polite"><span className="ol-spinner" aria-hidden="true" />{label}</div>;
}
export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return <div className="ol-error" role="alert"><p>{errorText(error)}</p>{onRetry && <Button size="sm" variant="ghost" onClick={onRetry}>{L('重试', 'Retry')}</Button>}</div>;
}
export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'bad' | 'good'; children: ReactNode }) {
  return <div className={`ol-notice ol-notice-${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>{children}</div>;
}

/**
 * Dialog rendered into document.body, so a transformed/animated ancestor can never trap the fixed backdrop.
 * `seal` adds a vermilion seal to the ink header; `desc` is a one-line explanation under the title.
 */
export function Modal({ title, desc, seal, wide = false, onClose, children, footer }: { title: string; desc?: ReactNode; seal?: string; wide?: boolean; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; };
  }, [onClose]);
  return createPortal(<div className="ol-portal">
    <div className="ol-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={`ol-modal${wide ? ' is-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <div className="ol-modal-title">{seal && <Seal chars={seal} size={42} />}<div><h2>{title}</h2>{desc && <p>{desc}</p>}</div></div>
          <button type="button" className="ol-modal-close" aria-label={L('关闭', 'Close')} onClick={onClose}>×</button>
        </header>
        <div className="ol-modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  </div>, document.body);
}

/** mm:ss until `until`; calls onExpire once. */
export function Countdown({ until, onExpire }: { until: string; onExpire?: () => void }) {
  const [now, setNow] = useState(Date.now());
  const fired = useRef(false);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  const left = Math.max(0, new Date(until).getTime() - now);
  useEffect(() => { if (left === 0 && !fired.current) { fired.current = true; onExpire?.(); } }, [left, onExpire]);
  const minutes = Math.floor(left / 60000), seconds = Math.floor((left % 60000) / 1000);
  return <span className={`ol-countdown${left < 60000 ? ' is-urgent' : ''}`} aria-live="off">{String(minutes).padStart(2, '0')}:{String(seconds).padStart(2, '0')}</span>;
}

export function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    document.documentElement.classList.toggle('light', !next);
    document.documentElement.style.colorScheme = next ? 'dark' : 'light';
    try { localStorage.setItem('theme', next ? 'dark' : 'light'); } catch { /* storage may be unavailable */ }
    setDark(next);
  };
  return <button type="button" className="ol-icon-btn" onClick={toggle} aria-label={dark ? L('切换到浅色', 'Switch to light mode') : L('切换到深色', 'Switch to dark mode')} title={dark ? L('浅色', 'Light') : L('深色', 'Dark')}><span aria-hidden="true">{dark ? '☼' : '☾'}</span></button>;
}

/** 中 / EN switch; the choice is remembered and the page reloads in that language. */
export function LangToggle({ className = 'ol-icon-btn' }: { className?: string }) {
  const next = LANG === 'zh' ? 'en' : 'zh';
  return <button type="button" className={`${className} ol-lang-btn`} onClick={() => setLang(next)} lang={next === 'en' ? 'en' : 'zh-CN'}
    aria-label={LANG === 'zh' ? 'Switch to English' : 'Switch to Chinese / 切换到中文'} title={LANG === 'zh' ? '中文 / EN' : '中文 / EN'}>{LANG === 'zh' ? 'EN' : '中文'}</button>;
}

export function Brand({ href = '/' }: { href?: string }) {
  const { isShop, name, title } = useSiteBrand();
  return <a href={href} className="ol-brand" aria-label={title}><BrandSymbol /><span className="ol-brand-word"><b>{isShop ? name : <>Own<i>Line</i></>}</b>{!isShop && !isEn && <small>{BRAND.nameZh}</small>}</span></a>;
}

/** Copies text and briefly shows "已复制". `kind` marks buyer code/number copies for analytics. */
export function CopyButton({ text, label = L('复制', 'Copy'), kind }: { text: string; label?: string; kind?: 'code' | 'number' }) {
  const [status, setStatus] = useState<'idle' | 'done' | 'failed'>('idle');
  return <Button size="sm" variant="ghost" onClick={async () => {
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      setStatus('done');
      if (kind) track('code_copy', { kind });
      window.setTimeout(() => setStatus('idle'), 1500);
    } catch { setStatus('failed'); }
  }}>{status === 'done' ? L('已复制', 'Copied') : status === 'failed' ? L('请手动复制', 'Please copy manually') : label}</Button>;
}

export function go(href: string, replace = false) { navigate(href, replace); }

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return <label className="ol-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
