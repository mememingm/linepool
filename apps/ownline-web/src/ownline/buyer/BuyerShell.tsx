import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, BatteryLow, KeyRound, CalendarClock, Clock3, Code2, Coins, Gift, Headset, Inbox, LayoutDashboard, MailOpen, MessageSquareText, Radio, ReceiptText, Settings, ShoppingBag, Smartphone, X,
} from 'lucide-react';
import type { User } from '@linepool/contracts';
import { api } from '../api';
import { loginHref, logout, useSession } from '../session';
import { ErrorBox, daysLeft, formatPhone, formatTime, go, useLoad } from '../ui';
import { ConsoleLoading, ConsoleShell, type NavGroup, type PaletteHit } from '../console/Shell';
import { CodePill, Empty, type AlertItem } from '../console/kit';
import { InboxPage, Overview } from './Overview';
import { InvitePage } from './Invite';
import { NumbersPage, NumberDetailPage } from './Numbers';
import { ForwardingPage } from './Forwarding';
import { ApiAccessPage } from './ApiAccess';
import { OtpPage } from './Otp';
import { SupportPage } from './Support';
import { FeedbackPage } from './Feedback';
import { OrdersPage, PointsPage, AccountPage } from './Records';
import { digits, formatSender, readNotify, senderText, time, useRetainedMessages, type InboxMessage } from './parts';
import { L } from '../i18n';
import { usePacks, useSiteBrand } from '../site';
import { usd } from '../money';

const NAV: NavGroup[] = [
  { label: L('我的', 'Mine'), items: [
    { path: '/app', label: L('总览', 'Overview'), icon: LayoutDashboard, desc: L('最新验证码、号码状态和提醒', 'Latest codes, number status and reminders') },
    { path: '/app/inbox', label: L('收件箱', 'Inbox'), icon: Inbox, desc: L('所有号码收到的短信', 'Messages across all your numbers') },
    { path: '/app/numbers', label: L('我的号码', 'My numbers'), icon: Smartphone, desc: L('租期、额度和续费', 'Term, quota and renewals') },
    { path: '/app/otp', label: L('一次性接码', 'One-time codes'), icon: KeyRound, desc: L('按平台买一次验证码，15 分钟没收到全退', 'Buy one code per platform; full refund if none arrives in 15 minutes') },
    { path: '/app/forwarding', label: L('验证码转发', 'Code forwarding'), icon: Radio, desc: L('把租期内的已投递短信转发到已验证目标', 'Forward delivered messages from paid terms to verified destinations') },
  ] },
  { label: L('账户', 'Account'), items: [
    { path: '/app/orders', label: L('订单', 'Orders'), icon: ReceiptText, desc: L('租号、续费等订单', 'Rentals, renewals and other orders') },
    { path: '/app/points', label: L('余额', 'Balance'), icon: Coins, desc: L('充值与收支明细', 'Top-ups and history') },
    { path: '/app/account', label: L('账号设置', 'Settings'), icon: Settings, desc: L('资料、通知与安全', 'Profile, notifications and security') },
    { path: '/app/api', label: L('API 接入', 'API access'), icon: Code2, desc: L('管理只读密钥，查询在租号码', 'Manage your read-only key and list active rentals') },
  ] },
  { label: L('推广', 'Referral'), items: [
    { path: '/app/invite', label: L('邀请好友', 'Invite friends'), icon: Gift, desc: L('好友消费，你拿 6% 返利', 'Earn 6% when friends spend') },
  ] },
  { label: L('帮助', 'Help'), items: [
    { path: '/app/support', label: L('客服', 'Support'), icon: Headset, desc: L('Telegram、企业微信售后群', 'Telegram and WeCom support groups') },
    { path: '/app/feedback', label: L('意见反馈', 'Feedback'), icon: MessageSquareText, desc: L('问题、建议都可以告诉我们', 'Tell us about a problem or an idea') },
  ] },
  { label: L('选号', 'Shop'), items: [{ path: '/buy', label: L('挑新号码', 'Get a number'), icon: ShoppingBag, desc: L('去选一个新的专属号码', 'Pick a new private number') }] },
];

/** /app, /app/inbox, /app/numbers, /app/numbers/:leaseId, /app/orders, /app/points, /app/account */
export default function BuyerShell({ path }: { path: string }) {
  const { session, refresh } = useSession();
  const { isShop } = useSiteBrand();
  useEffect(() => {
    if (session.status === 'anonymous') go(loginHref(), true);
    if (session.status === 'user' && session.user.authKind === 'PINCLODE' && session.user.role !== 'ADMIN') go(isShop ? '/' : '/agent', true);
  }, [session, isShop]);
  if (session.status === 'loading' || session.status === 'anonymous') return <ConsoleLoading label={L('正在打开你的号码', 'Opening your numbers')} />;
  if (session.status === 'error') return <div className="ol-app"><main className="ol-main"><ErrorBox error={session.error} onRetry={refresh} /></main></div>;
  return <BuyerConsole key={session.user.id} path={path} user={session.user} refresh={refresh} />;
}

export type BuyerCtx = {
  user: User; refreshUser: () => void;
  leases: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.leases>>>>;
  inbox: ReturnType<typeof useLoad<InboxMessage[] | null>>;
  orders: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.orders>>>>;
  points: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.points>>>>;
  alerts: AlertItem[];
  dismissAlert: (item: AlertItem) => void;
  reloadAll: () => void;
};

/** Reminders the buyer closed, keyed by alert key with the wording they closed; a change in wording brings it back. */
const alertSig = (a: AlertItem) => `${a.title}|${a.desc}|${a.count ?? ''}`;
const dismissKey = (userId: string) => `ownline.dismissedAlerts.${userId}`;
function readDismissed(userId: string): Record<string, string> {
  try { const v = JSON.parse(localStorage.getItem(dismissKey(userId)) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

function BuyerConsole({ path, user, refresh }: { path: string; user: User; refresh: () => void }) {
  const { isShop } = useSiteBrand();
  const leases = useLoad(signal => api.leases(signal), [], 30000);
  const list = leases.data ?? [];
  const inboxLoad = useLoad<InboxMessage[] | null>(signal => api.inbox(signal), [], 12000);
  const inbox = { ...inboxLoad, data: useRetainedMessages(inboxLoad.data) };
  const orders = useLoad(signal => api.orders(null, signal), [], 60000);
  const points = useLoad(signal => api.points(null, signal), [], 60000);
  const [dataTick, setDataTick] = useState(0);
  const reloadAll = () => { leases.reload(); inbox.reload(); orders.reload(); points.reload(); setDataTick(value => value + 1); refresh(); };

  // New-code toast (and optional browser notification) for messages that arrive while the console is open.
  const seen = useRef<Set<string> | null>(null);
  const [toast, setToast] = useState<InboxMessage | null>(null);
  useEffect(() => {
    if (!inbox.data) return;
    if (!seen.current) { seen.current = new Set(inbox.data.map(m => m.id)); return; }
    const fresh = inbox.data.filter(m => !seen.current!.has(m.id));
    if (!fresh.length) return;
    fresh.forEach(m => seen.current!.add(m.id));
    const top = fresh.find(m => m.code) ?? fresh[0]!;
    setToast(top);
    leases.reload();
    if (readNotify() && 'Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
      try { new Notification(top.code ? L(`验证码 ${top.code}`, `Code ${top.code}`) : L('收到新短信', 'New SMS'), { body: L(`${senderText(top.sender, top.body)} → 尾号 ${digits(top.number).slice(-4)}`, `${senderText(top.sender, top.body)} → ending ${digits(top.number).slice(-4)}`), tag: top.id }); } catch { /* some browsers only allow service-worker notifications */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inbox.data]);
  useEffect(() => {
    if (!toast) return;
    const remaining = toast.contentExpiresAt ? time(toast.contentExpiresAt) - Date.now() : Infinity;
    const timer = window.setTimeout(() => setToast(null), Math.max(0, Math.min(12000, remaining)));
    return () => window.clearTimeout(timer);
  }, [toast]);

  const packsOn = usePacks();
  const [dismissed, setDismissed] = useState<Record<string, string>>(() => readDismissed(user.id));
  const alerts: AlertItem[] = [];
  for (const lease of list) {
    const href = `/app/numbers/${lease.id}`, tail = L(`尾号 ${digits(lease.number).slice(-4)}`, `Ending ${digits(lease.number).slice(-4)}`);
    const q = lease.quota;
    // An expired number in its grace period can't receive anyway; only the renew reminder matters there.
    if (lease.status === 'ACTIVE' && (q.state === 'EXHAUSTED' || q.remaining === 0)) alerts.push({ key: `q0-${lease.id}`, tone: 'bad', icon: BatteryLow, title: L(`${tail} 短信额度用完了`, `${tail}: SMS quota used up`), desc: packsOn ? L('号码暂时收不到新短信，买叠加包后立即恢复', 'This number can\'t receive new SMS until you buy an SMS pack') : L('号码暂时收不到新短信', 'This number can\'t receive new SMS for now'), href });
    else if (lease.status === 'ACTIVE' && q.total && q.remaining !== null && q.remaining / q.total < 0.2) alerts.push({ key: `q-${lease.id}`, tone: 'info', icon: BatteryLow, title: L(`${tail} 额度不多了`, `${tail}: quota running low`), desc: packsOn ? L(`还剩 ${q.remaining} 条，可以提前买叠加包`, `${q.remaining} SMS left — consider an SMS pack`) : L(`还剩 ${q.remaining} 条`, `${q.remaining} SMS left`), href });
    if (lease.status === 'HELD') alerts.push({ key: `h-${lease.id}`, tone: 'warn', icon: Clock3, title: L(`${tail} 已到期，正在保留`, `${tail}: expired, in grace period`), desc: L(`${formatTime(lease.holdUntil)} 前续费可以保住这个号码`, `Renew before ${formatTime(lease.holdUntil)} to keep this number`), href });
    else if (lease.status === 'ACTIVE' && daysLeft(lease.expiresAt) <= 3) alerts.push({ key: `s-${lease.id}`, tone: 'warn', icon: CalendarClock, title: L(`${tail} 快到期了`, `${tail}: expiring soon`), desc: L(`${formatTime(lease.expiresAt)} 到期，到期后进入保留期`, `Expires ${formatTime(lease.expiresAt)}, then enters the grace period`), count: Math.max(0, daysLeft(lease.expiresAt)), unit: L('天', 'days'), href });
  }
  const unread = list.reduce((s, l) => s + l.unread, 0);
  if (unread) alerts.push({ key: 'unread', tone: 'info', icon: MailOpen, title: L('有未读短信', 'Unread messages'), desc: L('打开收件箱查看全部号码的新短信', 'Open the inbox to see new messages'), count: unread, unit: L('条', 'SMS'), href: '/app/inbox' });
  if ((orders.data?.items ?? []).some(o => o.status === 'FAILED' && Date.now() - time(o.createdAt) < 7 * 86400000)) alerts.push({ key: 'failed', tone: 'bad', icon: AlertTriangle, title: L('有订单没有完成', 'Some orders didn\'t complete'), desc: L('近 7 天有订单失败，金额已退回余额', 'Some orders failed in the last 7 days; the money went back to your balance'), href: '/app/orders?kind=FAILED' });
  alerts.sort((a, b) => ['bad', 'warn', 'info', 'mute', 'ok', 'seal'].indexOf(a.tone) - ['bad', 'warn', 'info', 'mute', 'ok', 'seal'].indexOf(b.tone));
  const visibleAlerts = alerts.filter(a => dismissed[a.key] !== alertSig(a));
  const dismissAlert = (item: AlertItem) => setDismissed(prev => {
    const next = Object.fromEntries([...Object.entries(prev).filter(([k]) => k !== item.key).slice(-49), [item.key, alertSig(item)]]);
    try { localStorage.setItem(dismissKey(user.id), JSON.stringify(next)); } catch { /* private mode: hide for this visit only */ }
    return next;
  });

  const search = (term: string): PaletteHit[] => {
    const hits: PaletteHit[] = [];
    const d = digits(term);
    if (d.length >= 2) list.filter(l => digits(l.number).includes(d)).slice(0, 5).forEach(l => hits.push({ key: l.id, label: formatPhone(l.number), sub: L(`到期 ${formatTime(l.expiresAt)}`, `Expires ${formatTime(l.expiresAt)}`), href: `/app/numbers/${l.id}`, icon: Smartphone }));
    if (d.length >= 4) (inbox.data ?? []).filter(m => m.code?.includes(d)).slice(0, 3).forEach(m => hits.push({ key: m.id, label: L(`验证码 ${m.code}`, `Code ${m.code}`), sub: `${m.sender} · ${formatTime(m.receivedAt)}`, href: `/app/numbers/${m.leaseId}`, icon: MailOpen }));
    const up = term.trim().toUpperCase();
    if (up.length >= 3) (orders.data?.items ?? []).filter(o => o.orderNo.includes(up)).slice(0, 3).forEach(o => hits.push({ key: o.id, label: o.orderNo, sub: formatPhone(o.number), href: `/app/orders?q=${encodeURIComponent(o.orderNo)}`, icon: ReceiptText }));
    return hits;
  };

  const ctx: BuyerCtx = { user, refreshUser: refresh, leases, inbox, orders, points, alerts: visibleAlerts, dismissAlert, reloadAll };
  const segments = path.split('/').filter(Boolean);
  let current = '/app', page: ReactNode;
  if (segments.length === 1) page = <Overview {...ctx} dataTick={dataTick} />;
  else if (segments[1] === 'inbox') { current = '/app/inbox'; page = <InboxPage {...ctx} />; }
  else if (segments[1] === 'numbers' && segments[2]) { current = '/app/numbers'; page = <NumberDetailPage key={segments[2]} leaseId={segments[2]} userId={user.id} balance={user.pointsBalance} onChanged={reloadAll} onRead={leases.reload} />; }
  else if (segments[1] === 'numbers') { current = '/app/numbers'; page = <NumbersPage {...ctx} />; }
  else if (segments[1] === 'orders') { current = '/app/orders'; page = <OrdersPage {...ctx} />; }
  else if (segments[1] === 'points') { current = '/app/points'; page = <PointsPage {...ctx} />; }
  else if (segments[1] === 'invite' && !isShop) { current = '/app/invite'; page = <InvitePage {...ctx} />; }
  else if (segments[1] === 'otp' && !isShop) { current = '/app/otp'; page = <OtpPage balance={user.pointsBalance} onChanged={reloadAll} />; }
  else if (segments[1] === 'forwarding') { current = '/app/forwarding'; page = <ForwardingPage />; }
  else if (segments[1] === 'api') { current = '/app/api'; page = <ApiAccessPage />; }
  else if (segments[1] === 'support' && !isShop) { current = '/app/support'; page = <SupportPage user={user} />; }
  else if (segments[1] === 'feedback' && !isShop) { current = '/app/feedback'; page = <FeedbackPage />; }
  else if (segments[1] === 'account') { current = '/app/account'; page = <AccountPage {...ctx} />; }
  else page = <Empty icon={AlertTriangle} title={L('页面不存在', 'Page not found')} action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/app">{L('回到总览', 'Back to overview')}</a>} />;

  const active = list.filter(l => l.status === 'ACTIVE');
  const next = [...active].sort((a, b) => time(a.expiresAt) - time(b.expiresAt))[0];
  const tone = visibleAlerts.some(a => a.tone === 'bad') ? 'bad' : visibleAlerts.some(a => a.tone === 'warn') ? 'warn' : 'ok';
  const officialOnlyNav = new Set(['/app/otp', '/app/invite', '/app/support', '/app/feedback']);
  const groups = NAV
    .map(group => ({
      ...group,
      items: group.items
        .filter(item => !isShop || !officialOnlyNav.has(item.path))
        .map(item => item.path === '/app/inbox' ? { ...item, badge: unread || undefined } : item.path === '/app' ? { ...item, badge: visibleAlerts.filter(alert => alert.tone === 'bad' || alert.tone === 'warn').length || undefined } : item),
    }))
    .filter(group => group.items.length > 0);

  return <ConsoleShell area={L('我的工作台', 'My console')} brandHref="/app" groups={groups} current={current} alerts={visibleAlerts} onRefresh={reloadAll} search={search}
    user={{ name: user.displayName, sub: isShop ? user.publicNo ? L(`U${user.publicNo} · 本店买家账号`, `U${user.publicNo} · Shop buyer account`) : L('本店买家账号', 'Shop buyer account') : user.publicNo ? L(`U${user.publicNo} · 本站账号`, `U${user.publicNo} · Local account`) : L('本站账号', 'Local account') }} onLogout={() => void logout()}
    status={<a href="/app/points" className="oc-status ob-status">
      <strong><i className="oc-status-dot" data-tone={tone} aria-hidden="true" />{L('余额', 'Balance')} <b className="ob-status-pts">{usd(user.pointsBalance)}</b></strong>
      <span>{leases.data ? L(`${active.length} 个号码使用中`, `${active.length} numbers in use`) : L('正在读取号码…', 'Loading numbers…')}</span>
      <span>{next ? L(`最近到期 · ${formatTime(next.expiresAt).slice(5)}`, `Next expiry · ${formatTime(next.expiresAt).slice(5)}`) : L('暂无即将到期的号码', 'Nothing expiring soon')}</span></a>}>
    {page}
    {toast && createPortal(<div className="ol-portal"><div className="ob-toast" role="status" aria-live="polite">
      <span className="ob-toast-seal" aria-hidden="true">{toast.code ? '码' : '信'}</span>
      <div><b>{toast.code ? L('收到新验证码', 'New code received') : L('收到新短信', 'New SMS')}</b><small>{formatSender(toast)}</small></div>
      {toast.code && <CodePill code={toast.code} />}
      <button type="button" className="oc-icon" onClick={() => setToast(null)} aria-label={L('关闭提示', 'Dismiss')}><X size={14} /></button>
    </div></div>, document.body)}
  </ConsoleShell>;
}
