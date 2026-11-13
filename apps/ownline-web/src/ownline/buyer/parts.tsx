import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { BellRing, Check, Copy, RefreshCw } from 'lucide-react';
import type { OwnlineLease, OwnlineMessage } from '@linepool/contracts/ownline';
import { daysLeft, formatPhone, formatTime } from '../ui';
import { Seal } from '../ink';
import { CodePill, Pill, Track, type Tone } from '../console/kit';
import './buyer.css';

/** A message from any of the buyer's numbers, tagged with the lease it belongs to. */
export type InboxMessage = OwnlineMessage & { leaseId: string; number: string };
export type LeaseKey = 'active' | 'soon' | 'held' | 'released';

const DAY = 86400000;
export const time = (value: string) => new Date(value).getTime();
export const digits = (value: string) => value.replace(/\D/g, '');
export const last4 = (value: string) => digits(value).slice(-4);

export function leaseKey(lease: Pick<OwnlineLease, 'status' | 'expiresAt'>): LeaseKey {
  if (lease.status === 'HELD') return 'held';
  if (lease.status === 'RELEASED') return 'released';
  return daysLeft(lease.expiresAt) <= 3 ? 'soon' : 'active';
}
export const LEASE: Record<LeaseKey, { label: string; tone: Tone }> = {
  active: { label: '使用中', tone: 'ok' }, soon: { label: '即将到期', tone: 'warn' }, held: { label: '保留中', tone: 'warn' }, released: { label: '已回收', tone: 'mute' },
};
export function LeasePill({ lease }: { lease: OwnlineLease }) {
  const key = leaseKey(lease);
  if (key === 'soon') { const left = daysLeft(lease.expiresAt); return <Pill tone="warn">{left <= 0 ? '今天到期' : `${left} 天后到期`}</Pill>; }
  return <Pill tone={LEASE[key].tone}>{LEASE[key].label}</Pill>;
}

/** Share of the current paid stretch already used (0–100), and what to say about the rest. */
export function leaseClock(lease: OwnlineLease) {
  const now = Date.now();
  if (lease.status === 'ACTIVE') {
    const span = Math.max(1, time(lease.expiresAt) - time(lease.startedAt));
    const left = Math.max(0, time(lease.expiresAt) - now);
    const days = Math.floor(left / DAY), hours = Math.floor((left % DAY) / 3600000);
    return { used: 100 - left / span * 100, left: 100 * left / span, text: days ? `剩 ${days} 天 ${hours} 小时` : `剩 ${hours} 小时`, tone: (days < 3 ? 'warn' : 'ok') as Tone };
  }
  if (lease.status === 'HELD') {
    const span = Math.max(1, time(lease.holdUntil) - time(lease.expiresAt));
    const left = Math.max(0, time(lease.holdUntil) - now);
    return { used: 100 - left / span * 100, left: 100 * left / span, text: `保留期还剩 ${Math.ceil(left / DAY)} 天`, tone: 'warn' as Tone };
  }
  return { used: 100, left: 0, text: '已回收', tone: 'mute' as Tone };
}

export function quotaShare(lease: OwnlineLease) {
  const q = lease.quota;
  if (q.state === 'UNKNOWN' || q.total === null || q.remaining === null) return null;
  return { remaining: q.remaining, total: q.total, pct: q.total ? q.remaining / q.total * 100 : 0, tone: (q.state === 'EXHAUSTED' || q.remaining === 0 ? 'bad' : q.total && q.remaining / q.total < 0.2 ? 'warn' : 'ok') as Tone };
}

export function senderMark(sender: string) {
  return (sender.replace(/^\+?\d+$/, '#') || '#').slice(0, 1).toUpperCase();
}

/** Copies a value and flips to a check mark for a moment. */
export function useCopy() {
  const [done, setDone] = useState<string | null>(null);
  const copy = (text: string) => { void navigator.clipboard?.writeText(text).catch(() => undefined); setDone(text); window.setTimeout(() => setDone(current => (current === text ? null : current)), 1500); };
  return { done, copy };
}

/** The newest verification code, shown large with one-click copy. */
export function CodeHero({ message, ago, showNumber = true, live = true, empty }: { message: InboxMessage | null | undefined; ago: (value: string) => string; showNumber?: boolean; live?: boolean; empty?: ReactNode }) {
  const { done, copy } = useCopy();
  const [, tick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => tick(v => v + 1), 15000); return () => window.clearInterval(t); }, []);
  if (message === undefined) return <div className="ob-hero is-loading"><span className="oc-skel" style={{ width: 120, height: 14 }} /><span className="oc-skel" style={{ width: '70%', height: 58 }} /><span className="oc-skel" style={{ width: '50%', height: 14 }} /></div>;
  if (!message?.code) return <div className="ob-hero is-empty">
    <Seal chars="候" size={58} tone="hollow" />
    <div><b>还没有验证码</b><p>{empty ?? '在 App 或网站里填入你的号码并请求验证码，收到后会第一时间显示在这里。'}</p></div>
  </div>;
  const fresh = Date.now() - time(message.receivedAt) < 10 * 60000;
  const code = message.code;
  return <div className="ob-hero" data-fresh={fresh || undefined}>
    <div className="ob-hero-top">
      <span className="ob-hero-label">{fresh ? <><i className="ob-live" aria-hidden="true" />刚收到的验证码</> : '最近一次验证码'}</span>
      {live && <span className="ob-hero-auto"><RefreshCw size={12} aria-hidden="true" />自动刷新</span>}
    </div>
    <button type="button" className="ob-code" onClick={() => copy(code)} aria-label={`复制验证码 ${code}`} title="点击复制">
      {[...code].map((ch, i) => <span key={i} style={{ '--i': i } as CSSProperties}>{ch}</span>)}
      <em>{done === code ? <><Check size={16} aria-hidden="true" />已复制</> : <><Copy size={16} aria-hidden="true" />复制</>}</em>
    </button>
    <div className="ob-hero-meta">
      <span className="ob-sender"><i aria-hidden="true">{senderMark(message.sender)}</i>{message.sender}</span>
      {showNumber && <a href={`/app/numbers/${message.leaseId}`} className="oc-num">{formatPhone(message.number)}</a>}
      <span title={formatTime(message.receivedAt)}>{ago(message.receivedAt)}</span>
    </div>
    <p className="ob-hero-body">{message.body}</p>
  </div>;
}

/** One message row in a feed. */
export function MessageItem({ m, ago, fresh, showNumber = true }: { m: InboxMessage; ago: (value: string) => string; fresh?: boolean; showNumber?: boolean }) {
  return <div className={`oc-msg${fresh ? ' is-new' : ''}`}>
    <span className="oc-msg-avatar" aria-hidden="true">{senderMark(m.sender)}</span>
    <div><div className="oc-msg-meta"><b>{m.sender}</b>
      {showNumber && <a className="oc-num ob-msg-num" href={`/app/numbers/${m.leaseId}`}>尾号 {last4(m.number)}</a>}
      <span title={formatTime(m.receivedAt)}>{ago(m.receivedAt)}</span>{!m.readAt && <Pill tone="seal">未读</Pill>}</div>
      <div className="oc-msg-body">{m.body}</div></div>
    {m.code ? <CodePill code={m.code} /> : <span />}
  </div>;
}

/** Number card used on the overview and the number list. */
export function LeaseCard({ lease, index = 0, latest }: { lease: OwnlineLease; index?: number; latest?: InboxMessage }) {
  const clock = leaseClock(lease);
  const quota = quotaShare(lease);
  const key = leaseKey(lease);
  return <a href={`/app/numbers/${lease.id}`} className="ob-lease" data-state={key} style={{ '--i': index } as CSSProperties}>
    <div className="ob-lease-head">
      <span className="ob-lease-area">{lease.area}</span>
      <LeasePill lease={lease} />
      {lease.unread > 0 && <span className="ob-unread"><BellRing size={12} aria-hidden="true" />{lease.unread}</span>}
    </div>
    <strong className="ob-lease-num">{formatPhone(lease.number)}</strong>
    <div className="ob-lease-meter">
      <span><em>租期</em><b>{clock.text}</b></span><Track value={clock.left} tone={clock.tone} />
    </div>
    <div className="ob-lease-meter">
      <span><em>短信额度</em><b>{quota ? `${quota.remaining} / ${quota.total} 条` : '暂时查不到'}</b></span><Track value={quota?.pct ?? 0} tone={quota?.tone ?? 'mute'} />
    </div>
    <div className="ob-lease-foot">
      {latest ? <span>最近 · <b>{latest.sender}</b>{latest.code ? <> · <code>{latest.code}</code></> : null}</span> : <span>还没有收到短信</span>}
      <span>{key === 'held' ? `保留到 ${formatTime(lease.holdUntil).slice(5)}` : key === 'released' ? `${formatTime(lease.expiresAt).slice(0, 10)} 到期` : `${formatTime(lease.expiresAt).slice(5)} 到期`}</span>
    </div>
  </a>;
}

/** Browser-notification preference for new verification codes (per device). */
const NOTIFY_KEY = 'ownline.buyer.notify';
export function readNotify() { try { return localStorage.getItem(NOTIFY_KEY) === '1'; } catch { return false; } }
export function writeNotify(on: boolean) { try { localStorage.setItem(NOTIFY_KEY, on ? '1' : '0'); } catch { /* storage may be unavailable */ } }
export function notifySupported() { return typeof window !== 'undefined' && 'Notification' in window; }
export function formatSender(m: InboxMessage) { return `${m.sender} → 尾号 ${last4(m.number)}`; }

/** Toggle for desktop notifications when a new code arrives while the console is in a background tab. */
export function NotifyCard() {
  const supported = notifySupported();
  const [on, setOn] = useState(() => supported && readNotify() && Notification.permission === 'granted');
  const [denied, setDenied] = useState(() => supported && Notification.permission === 'denied');
  const toggle = async () => {
    if (!supported) return;
    if (on) { writeNotify(false); setOn(false); return; }
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (permission !== 'granted') { setDenied(true); return; }
    writeNotify(true); setOn(true); setDenied(false);
  };
  return <section className="oc-panel ob-notify">
    <div className="oc-panel-body">
      <div className="ob-notify-row">
        <span className="ob-notify-icon" data-on={on || undefined}><BellRing size={18} aria-hidden="true" /></span>
        <div><b>新验证码桌面提醒</b><small>{!supported ? '当前浏览器不支持桌面提醒' : denied ? '浏览器已拒绝通知，请在地址栏左侧的网站设置里允许' : on ? '已开启 · 切到别的标签页也能收到提醒' : '工作台开着时，新验证码会弹出系统通知'}</small></div>
        <button type="button" className="ob-switch" role="switch" aria-checked={on} disabled={!supported} onClick={() => void toggle()} aria-label="新验证码桌面提醒"><i /></button>
      </div>
    </div>
  </section>;
}
