import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { BellRing, Check, Copy, RefreshCw } from 'lucide-react';
import { matchOwnlineCode, type OwnlineLease, type OwnlineMessage } from '@linepool/contracts/ownline';
import { daysLeft, formatPhone, formatTime } from '../ui';
import { Seal } from '../ink';
import { CodePill, Pill, Track, type Tone } from '../console/kit';
import './buyer.css';
import './receipt.css';
import { L } from '../i18n';
import { ownlineSenderLabel, ownlineSmsService } from '@linepool/contracts/ownline';
import { track } from '../analytics';

/** A message from any of the buyer's numbers, tagged with the lease it belongs to. */
export type InboxMessage = OwnlineMessage & { leaseId: string; number: string };
export type LeaseKey = 'active' | 'soon' | 'held' | 'released';

const DAY = 86400000;
export const time = (value: string) => new Date(value).getTime();
export const digits = (value: string) => value.replace(/\D/g, '');
export const last4 = (value: string) => digits(value).slice(-4);

/** Keeps cached metadata visible while removing content at the server's cutoff. */
export function useRetainedMessages<T extends OwnlineMessage>(messages: T[] | null | undefined) {
  const [tick, setTick] = useState(0);
  const { visible, nextExpiry } = useMemo(() => {
    if (!messages) return { visible: messages, nextExpiry: Infinity };
    const now = Date.now();
    let nextExpiry = Infinity;
    let redacted: T[] | undefined;
    messages.forEach((message, index) => {
      if (!message.contentExpiresAt || (!message.body && !message.code)) return;
      const expiry = time(message.contentExpiresAt);
      if (expiry <= now) {
        redacted ??= messages.slice();
        redacted[index] = { ...message, body: '', code: null };
      } else {
        nextExpiry = Math.min(nextExpiry, expiry);
      }
    });
    return { visible: redacted ?? messages, nextExpiry };
  }, [messages, tick]);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const refresh = () => setTick(value => value + 1);
    const timer = window.setTimeout(refresh, Math.min(2147483647, Math.max(0, nextExpiry - Date.now())));
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [nextExpiry, tick]);
  return visible;
}

export function pointsDescription(description: string) {
  const hold = /^Number hold extension (\d+) days for ending (\S+)$/.exec(description);
  if (hold) return L(`保号 ${hold[1]} 天 · 尾号 ${hold[2]}`, `Hold ${hold[1]} days · ending ${hold[2]}`);
  // Ledger rows written before the USD wallet (2026-11-18) still say 积分; official grants carry the reason as-is.
  if (description === '官方发放' || description === '官方发放积分') return L('官方发放', 'Gift from OwnLine');
  if (description === '余额充值' || description === '充值') return L('订阅支付', 'Subscription payment');
  if (description === '兑换码' || description.startsWith('兑换码')) return L(description, description.replace(/^兑换码/, 'Gift code'));
  if (description === '首充赠送' || description.startsWith('首充赠送')) return L(description, description.replace(/^首充赠送/, 'First top-up bonus'));
  if (description === '邀请返利' || description.startsWith('邀请返利')) return L(description, description.replace(/^邀请返利/, 'Referral reward'));
  // Campaign names are stored in Chinese; the trial is the one buyers see in their ledger.
  if (description === '新人体验号') return L('新人体验号', 'Free trial number');
  // Feedback rewards are written as 反馈奖励 #<first 8 of the feedback id> (gift balance, 2026-12-04).
  if (/^反馈奖励 #[0-9a-f]{8}$/.test(description)) return L('反馈奖励', 'Feedback reward');
  return description;
}

type CursorPage<T> = { items: T[]; nextCursor: string | null };

/** Accumulates cursor pages with one request in flight; a filter change or unmount aborts the pending page. */
export function useCursorPages<T>(first: CursorPage<T> | undefined, load: (cursor: string, signal: AbortSignal) => Promise<CursorPage<T>>) {
  const [state, setState] = useState<{ first: CursorPage<T>; page: CursorPage<T>; loading: boolean; error?: unknown }>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, [first]);

  const current = state?.first === first ? state : undefined;
  const page = current?.page ?? first;
  const loadMore = async () => {
    if (!first || !page?.nextCursor || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setState({ first, page, loading: true });
    try {
      const next = await load(page.nextCursor, controller.signal);
      if (!controller.signal.aborted) setState({ first, page: { items: [...page.items, ...next.items], nextCursor: next.nextCursor }, loading: false });
    } catch (error) {
      if (!controller.signal.aborted) setState({ first, page, loading: false, error });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
  return { items: page?.items ?? [], hasMore: Boolean(page?.nextCursor), loadingMore: Boolean(current?.loading), moreError: current?.error, loadMore };
}

export function leaseKey(lease: Pick<OwnlineLease, 'status' | 'expiresAt'>): LeaseKey {
  if (lease.status === 'HELD') return 'held';
  if (lease.status === 'RELEASED') return 'released';
  return daysLeft(lease.expiresAt) <= 3 ? 'soon' : 'active';
}
export const LEASE: Record<LeaseKey, { label: string; tone: Tone }> = {
  active: { label: L('使用中', 'Active'), tone: 'ok' }, soon: { label: L('即将到期', 'Expiring'), tone: 'warn' }, held: { label: L('保留中', 'Grace period'), tone: 'warn' }, released: { label: L('已回收', 'Released'), tone: 'mute' },
};
export function LeasePill({ lease }: { lease: OwnlineLease }) {
  const key = leaseKey(lease);
  if (key === 'soon') { const left = daysLeft(lease.expiresAt); return <Pill tone="warn">{left <= 0 ? L('今天到期', 'Expires today') : L(`${left} 天后到期`, `Expires in ${left} d`)}</Pill>; }
  return <Pill tone={LEASE[key].tone}>{LEASE[key].label}</Pill>;
}

/** Share of the current paid stretch already used (0–100), and what to say about the rest. */
export function leaseClock(lease: OwnlineLease) {
  const now = Date.now();
  if (lease.status === 'ACTIVE') {
    const span = Math.max(1, time(lease.expiresAt) - time(lease.startedAt));
    const left = Math.max(0, time(lease.expiresAt) - now);
    const days = Math.floor(left / DAY), hours = Math.floor((left % DAY) / 3600000);
    return { used: 100 - left / span * 100, left: 100 * left / span, text: days ? L(`剩 ${days} 天 ${hours} 小时`, `${days} d ${hours} h left`) : L(`剩 ${hours} 小时`, `${hours} h left`), tone: (days < 3 ? 'warn' : 'ok') as Tone };
  }
  if (lease.status === 'HELD') {
    const span = Math.max(1, time(lease.holdUntil) - time(lease.expiresAt));
    const left = Math.max(0, time(lease.holdUntil) - now);
    return { used: 100 - left / span * 100, left: 100 * left / span, text: L(`保留期还剩 ${Math.ceil(left / DAY)} 天`, `${Math.ceil(left / DAY)} d of grace left`), tone: 'warn' as Tone };
  }
  return { used: 100, left: 0, text: L('已回收', 'Released'), tone: 'mute' as Tone };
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
  const [torn, setTorn] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => tick(v => v + 1), 15000); return () => window.clearInterval(t); }, []);
  if (message === undefined) return <div className="ob-hero is-loading"><span className="oc-skel" style={{ width: 120, height: 14 }} /><span className="oc-skel" style={{ width: '70%', height: 58 }} /><span className="oc-skel" style={{ width: '50%', height: 14 }} /></div>;
  if (!message?.code) return <div className="ob-hero is-empty">
    <Seal chars="候" size={58} tone="hollow" />
    <div><b>{L('还没有验证码', 'No codes yet')}</b><p>{empty ?? L('在 App 或网站里填入你的号码并请求验证码，收到后会第一时间显示在这里。', 'Enter your number in an app or website and request a code — it shows up here the moment it arrives.')}</p></div>
  </div>;
  const fresh = Date.now() - time(message.receivedAt) < 10 * 60000;
  const code = message.code;
  return <div className="ob-hero" data-fresh={fresh || undefined}>
    <div className="ob-hero-top">
      <span className="ob-hero-label">{fresh ? <><i className="ob-live" aria-hidden="true" />{L('刚收到的验证码', 'Just received')}</> : L('最近一次验证码', 'Latest code')}</span>
      {live && <span className="ob-hero-auto"><RefreshCw size={12} aria-hidden="true" />{L('自动刷新', 'Auto-refresh')}</span>}
    </div>
    <button type="button" className="ob-code" data-torn={torn || undefined} onClick={() => { copy(code); track('code_copy', { kind: 'code' }); setTorn(true); window.setTimeout(() => setTorn(false), 900); }} aria-label={L(`复制验证码 ${code}`, `Copy code ${code}`)} title={L('点击复制', 'Click to copy')}>
      {[...code].map((ch, i) => <span key={i} style={{ '--i': i } as CSSProperties}>{ch}</span>)}
      <em>{done === code ? <><Check size={16} aria-hidden="true" />{L('已复制', 'Copied')}</> : <><Copy size={16} aria-hidden="true" />{L('复制', 'Copy')}</>}</em>
    </button>
    <div className="ob-hero-meta">
      <span className="ob-sender" title={message.sender}><b>{senderText(message.sender, message.body)}</b></span>
      {showNumber && <a href={`/app/numbers/${message.leaseId}`} className="oc-num">{formatPhone(message.number)}</a>}
      <span title={formatTime(message.receivedAt)}>{ago(message.receivedAt)}</span>
    </div>
    <p className="ob-hero-body">{message.body}</p>
  </div>;
}

/** The service named in the SMS text (same rules as forwarding emails), or null. */
export function serviceName(body: string) { return ownlineSmsService(body); }
/** What to show as the sender: the service ("OpenAI"), or "短号码 28440" when the text doesn't name one. */
export function senderText(sender: string, body: string) { return ownlineSenderLabel(sender, body).label; }
/** Clock time for the log column: HH:mm today, MM-DD otherwise. */
export function clockOf(value: string) {
  const d = new Date(value), today = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === today.toDateString() ? hm : `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** Message text with the code highlighted where it appears. */
export function BodyWithCode({ body, code }: { body: string; code: string | null }) {
  if (!body.trim()) return <span className="ol-muted">{L('（空短信）', '(empty message)')}</span>;
  if (!code) return <>{body}</>;
  const match = matchOwnlineCode(body);
  if (match?.code !== code) return <>{body}</>;
  return <>{body.slice(0, match.start)}<mark>{body.slice(match.start, match.end)}</mark>{body.slice(match.end)}</>;
}

/** One message as a log line: time · service · sender · number tail, body with the code marked, copy on the right. */
/** Shown when retention (default 30 days) has cleared an SMS's text; the record itself remains. */
export const PURGED_TEXT = () => L('内容已超过保留期，已清除', 'Content cleared after the retention period');
/** Shown for a message that arrived with no text, usually an MMS picture; this site only shows text SMS. */
export const NO_TEXT = () => L('这条没有文字内容，可能是彩信或图片，本站只显示文字短信', 'No text in this message — likely an MMS or picture. Only text SMS are shown here.');
const RETENTION_MS = 30 * 86400000;
/** What to show for an empty body: cleared by retention, or it never had text. */
export function emptyBodyText(receivedAt: string, contentExpiresAt?: string | null) {
  const purged = contentExpiresAt ? Date.now() >= new Date(contentExpiresAt).getTime() : Date.now() - new Date(receivedAt).getTime() >= RETENTION_MS;
  return purged ? PURGED_TEXT() : NO_TEXT();
}
export function MessageLine({ sender, body, code, receivedAt, contentExpiresAt, unread, numberLabel, numberHref, numberSub, labeled, ago, fresh }: {
  sender: string; body: string; code: string | null; receivedAt: string; contentExpiresAt?: string | null; unread?: boolean; numberLabel?: string | null; numberHref?: string;
  /** Extra line after the number tag, e.g. who holds the number. */ numberSub?: string | null;
  /** Spell out 发件人 / 收件号码 for consoles that read many numbers at once. */ labeled?: boolean;
  ago: (value: string) => string; fresh?: boolean;
}) {
  const info = ownlineSenderLabel(sender, body);
  const senderDigits = digits(sender);
  return <div className={`oc-msg ob-line${fresh ? ' is-new' : ''}`}>
    <span className="ob-line-time" title={formatTime(receivedAt)}><b>{clockOf(receivedAt)}</b><small>{ago(receivedAt)}</small></span>
    <div className="ob-line-main">
      <div className="ob-line-head">
        {labeled && <small className="ob-line-tag">{L('发件人', 'From')}</small>}
        {info.service
          ? <b className="ob-line-svc" title={sender}>{info.service}</b>
          : info.isShortCode
            ? <span className="ob-line-sender-muted" title={sender}>{L(`发件短号 ${senderDigits}`, `Short code ${senderDigits}`)}</span>
            : <span className="ob-line-sender" title={sender}>{info.detail}</span>}
        {labeled && info.service && <small className="ob-line-raw oc-mono">{sender}</small>}
        {labeled && numberLabel && <small className="ob-line-tag">{L('收件号码', 'To')}</small>}
        {numberLabel && (numberHref ? <a className="ob-line-num" href={numberHref}>{numberLabel}</a> : <span className="ob-line-num">{numberLabel}</span>)}
        {numberSub && <small className="ob-line-raw">{numberSub}</small>}
        {unread && <span className="ob-line-unread">{L('未读', 'Unread')}</span>}
      </div>
      <p className="ob-line-body" title={body}>{body ? <BodyWithCode body={body} code={code} /> : <span className="ol-muted">{emptyBodyText(receivedAt, contentExpiresAt)}</span>}</p>
    </div>
    {code ? <CodePill code={code} /> : <span />}
  </div>;
}

/** One message row in a feed. */
export function MessageItem({ m, ago, fresh, showNumber = true }: { m: InboxMessage; ago: (value: string) => string; fresh?: boolean; showNumber?: boolean }) {
  return <MessageLine sender={m.sender} body={m.body} code={m.code} receivedAt={m.receivedAt} contentExpiresAt={m.contentExpiresAt} unread={!m.readAt} ago={ago} fresh={fresh}
    numberLabel={showNumber ? L(`尾号 ${last4(m.number)}`, `Ending ${last4(m.number)}`) : null} numberHref={`/app/numbers/${m.leaseId}`} />;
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
      <span><em>{L('租期', 'Term')}</em><b>{clock.text}</b></span><Track value={clock.left} tone={clock.tone} />
    </div>
    <div className="ob-lease-meter">
      <span><em>{L('短信额度', 'SMS quota')}</em><b>{quota ? L(`${quota.remaining} / ${quota.total} 条`, `${quota.remaining} / ${quota.total} SMS`) : L('暂时查不到', 'Unavailable')}</b></span><Track value={quota?.pct ?? 0} tone={quota?.tone ?? 'mute'} />
    </div>
    <div className="ob-lease-foot">
      {latest ? <span>{L('最近 ·', 'Latest ·')} <b>{senderText(latest.sender, latest.body)}</b>{latest.code ? <> · <code>{latest.code}</code></> : null}</span> : <span>{L('还没有收到短信', 'No messages yet')}</span>}
      <span title={key === 'held' || lease.status === 'ACTIVE' ? L('到期后保留期截止时间，期间续费可保住原号码', 'Grace period deadline after expiry; renew before this to keep the number') : undefined}>{key === 'held' || lease.status === 'ACTIVE' ? L(`保留到 ${formatTime(lease.holdUntil).slice(5)}`, `Grace until ${formatTime(lease.holdUntil).slice(5)}`) : L(`${formatTime(lease.expiresAt).slice(0, 10)} 已到期`, `Expired ${formatTime(lease.expiresAt).slice(0, 10)}`)}</span>
    </div>
  </a>;
}

/** Browser-notification preference for new verification codes (per device). */
const NOTIFY_KEY = 'ownline.buyer.notify';
export function readNotify() { try { return localStorage.getItem(NOTIFY_KEY) === '1'; } catch { return false; } }
export function writeNotify(on: boolean) { try { localStorage.setItem(NOTIFY_KEY, on ? '1' : '0'); } catch { /* storage may be unavailable */ } }
export function notifySupported() { return typeof window !== 'undefined' && 'Notification' in window; }
export function formatSender(m: InboxMessage) { const who = senderText(m.sender, m.body); return L(`${who} → 尾号 ${last4(m.number)}`, `${who} → ending ${last4(m.number)}`); }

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
    <header className="oc-panel-head"><div><h2>{L('桌面通知', 'Desktop alerts')}</h2></div></header>
    <div className="oc-panel-body">
      <div className="ob-notify-row">
        <span className="ob-notify-icon" data-on={on || undefined}><BellRing size={18} aria-hidden="true" /></span>
        <div><b>{L('新验证码桌面提醒', 'New code alerts')}</b><small>{!supported ? L('当前浏览器不支持桌面提醒', 'This browser doesn\'t support desktop notifications') : denied ? L('浏览器已拦截通知，请在地址栏左侧的网站设置里重新允许后刷新页面', 'Blocked by your browser — enable notifications in site settings next to the address bar, then refresh') : on ? L('已开启 · 切到别的标签页也能收到提醒', 'On · you\'ll be alerted even in other tabs') : L('工作台开着时，新验证码会弹出系统通知', 'While the console is open, new codes pop up as system notifications')}</small></div>
        {!denied && <button type="button" className="ob-switch" role="switch" aria-checked={on} disabled={!supported} onClick={() => void toggle()} aria-label={L('新验证码桌面提醒', 'Desktop alerts for new codes')}><i /></button>}
      </div>
    </div>
  </section>;
}
