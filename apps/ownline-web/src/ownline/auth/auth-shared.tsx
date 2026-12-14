import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Languages, LogIn, Moon, RefreshCw, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { api } from '../api';
import { L, isEn, setLang } from '../i18n';
import { authErrorText } from './auth-api';

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

// Illustrative US board traffic only; the board header labels it as a sample.
const SAMPLE_SENDERS = [
  { from: 'TELEGRAM', to: '+1 (415) •••-0142' },
  { from: 'OPENAI', to: '+1 (212) •••-0198' },
  { from: 'GOOGLE', to: '+1 (310) •••-0164' },
  { from: 'WHATSAPP', to: '+1 (716) •••-0129' },
  { from: 'X', to: '+1 (646) •••-0183' },
  { from: 'DISCORD', to: '+1 (908) •••-0155' },
] as const;

type Arrival = { id: number; time: string; from: string; to: string; code: string };

const sampleCode = () => String(Math.floor(100000 + Math.random() * 900000));
const utcMinute = () => new Date().toISOString().slice(11, 16);

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Split-flap characters: each tile shuffles briefly, then lands left to right. */
export function Flaps({ text, className = '' }: { text: string; className?: string }) {
  const [shown, setShown] = useState(text);
  const element = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (reducedMotion()) { setShown(text); return; }
    let tick = 0;
    const timer = window.setInterval(() => {
      tick += 1;
      setShown([...text].map((char, index) => (char === ' ' || tick > 5 + index * 2 ? char : GLYPHS[Math.floor(Math.random() * GLYPHS.length)])).join(''));
      if (tick > 5 + text.length * 2) window.clearInterval(timer);
    }, 55);
    return () => window.clearInterval(timer);
  }, [text]);
  return <span ref={element} className={`lp-flaps ${className}`} aria-label={text} role="img">
    {[...shown].map((char, index) => <span key={index} className="lp-flap" data-blank={char === ' ' || undefined} data-settled={char === text[index] || undefined} aria-hidden>{char}</span>)}
  </span>;
}

export function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now.toISOString().slice(11, 19);
}

export function ArrivalsBoard() {
  const [rows, setRows] = useState<Arrival[]>(() => SAMPLE_SENDERS.slice(0, 5).map((sender, index) => ({ id: index, time: utcMinute(), ...sender, code: sampleCode() })));
  useEffect(() => {
    if (reducedMotion()) return;
    let id = rows.length;
    const timer = window.setInterval(() => {
      const sender = SAMPLE_SENDERS[id % SAMPLE_SENDERS.length]!;
      setRows(current => [{ id: id++, time: utcMinute(), ...sender, code: sampleCode() }, ...current].slice(0, 5));
    }, 3200);
    return () => window.clearInterval(timer);
  }, []);
  return <div className="lp-arrivals" role="img" aria-label={L('示例收码看板', 'Sample arrivals board')}>
    <div className="lp-arrivals-head">
      <span>{L('时间', 'Time')}</span>
      <span>{L('来自', 'From')}</span>
      <span>{L('号码', 'Numbers')}</span>
      <span>{L('验证码', 'Code')}</span>
    </div>
    {rows.map((row, index) => <div key={row.id} className="lp-arrivals-row" data-latest={index === 0 || undefined}>
      <span>{row.time}</span><span>{row.from}</span><span>{row.to}</span>
      <span>{index === 0 ? <Flaps text={row.code} className="lp-flaps-row" /> : row.code}</span>
    </div>)}
  </div>;
}

export function AuthToolbar() {
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === 'dark';
  const languageLabel = isEn ? '简体中文' : 'English';
  const themeLabel = dark ? L('浅色模式', 'Light mode') : L('深色模式', 'Dark mode');
  return <div className="lp-display-toolbar" role="group" aria-label={L('本机显示偏好', 'Local display preferences')}>
    <button type="button" title={languageLabel} aria-label={languageLabel} onClick={() => setLang(isEn ? 'zh' : 'en')}>
      <Languages size={17} /><span>{isEn ? 'EN' : '中文'}</span>
    </button>
    <button type="button" title={themeLabel} aria-label={themeLabel} onClick={() => setTheme(dark ? 'light' : 'dark')}>
      {dark ? <Sun size={17} /> : <Moon size={17} />}
    </button>
  </div>;
}

/**
 * Starts PinClode authorization for agents. Once the authorize URL is obtained the button stays busy
 * until the browser leaves the page, so a second click cannot start another authorization.
 */
export function PcLoginButton({ purpose = 'AGENT_LOGIN', hint }: { purpose?: 'AGENT_LOGIN' | 'ADMIN_LOGIN' | 'REAUTHORIZE'; hint?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function start() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.pcAuthStart(purpose);
      window.location.assign(result.authorizeUrl);
    } catch (cause) {
      setError(authErrorText(cause));
      setBusy(false);
    }
  }
  const text = busy ? L('正在打开授权页面…', 'Opening authorization...') : L('使用 PinClode 登录', 'Sign in with PinClode');
  return <div className="lp-pc-login" data-appearance="auth">
    <button type="button" className="lp-pass-submit" disabled={busy} aria-busy={busy} onClick={() => void start()}>
      <span>{text}</span>
      {busy ? <RefreshCw size={17} className="lp-pc-spin" aria-hidden="true" /> : <LogIn size={17} aria-hidden="true" />}
    </button>
    {hint && <p className="lp-pc-login-hint">{busy ? L('正在前往 PinClode，请不要关闭页面。', 'Opening PinClode. Please keep this page open.') : hint}</p>}
    {error && <p className="lp-auth-error" role="alert">{error}</p>}
  </div>;
}

export function onBoardSpotlight(event: PointerEvent<HTMLElement>) {
  const box = event.currentTarget.getBoundingClientRect();
  event.currentTarget.style.setProperty('--spot-x', `${event.clientX - box.left}px`);
  event.currentTarget.style.setProperty('--spot-y', `${event.clientY - box.top}px`);
  event.currentTarget.dataset.lit = '';
}

export function onBoardDim(event: PointerEvent<HTMLElement>) {
  delete event.currentTarget.dataset.lit;
}
