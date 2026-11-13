import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, BatteryLow, CalendarClock, Clock3, Coins, Gift, Inbox, LayoutDashboard, MailOpen, ReceiptText, Settings, ShoppingBag, Smartphone, X,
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
import { OrdersPage, PointsPage, AccountPage } from './Records';
import { digits, formatSender, readNotify, time, type InboxMessage } from './parts';

const NAV: NavGroup[] = [
  { label: '我的', items: [
    { path: '/app', label: '总览', icon: LayoutDashboard, desc: '最新验证码、号码状态和提醒' },
    { path: '/app/inbox', label: '收件箱', icon: Inbox, desc: '所有号码收到的短信' },
    { path: '/app/numbers', label: '我的号码', icon: Smartphone, desc: '租期、额度、续费和叠加包' },
  ] },
  { label: '账户', items: [
    { path: '/app/orders', label: '订单', icon: ReceiptText, desc: '租号、续费和叠加包订单' },
    { path: '/app/points', label: '积分', icon: Coins, desc: '余额与收支明细' },
    { path: '/app/account', label: '账号设置', icon: Settings, desc: '资料、通知与安全' },
  ] },
  { label: '推广', items: [{ path: '/app/invite', label: '邀请好友', icon: Gift, desc: '好友消费，你拿积分返利' }] },
  { label: '选号', items: [{ path: '/buy', label: '挑新号码', icon: ShoppingBag, desc: '去选一个新的专属号码' }] },
];

/** /app, /app/inbox, /app/numbers, /app/numbers/:leaseId, /app/orders, /app/points, /app/account */
export default function BuyerShell({ path }: { path: string }) {
  const { session, refresh } = useSession();
  useEffect(() => {
    if (session.status === 'anonymous') go(loginHref(), true);
    if (session.status === 'user' && session.user.authKind === 'PINCLODE' && session.user.role !== 'ADMIN') go('/agent', true);
  }, [session]);
  if (session.status === 'loading' || session.status === 'anonymous') return <ConsoleLoading label="正在打开你的号码" />;
  if (session.status === 'error') return <div className="ol-app"><main className="ol-main"><ErrorBox error={session.error} onRetry={refresh} /></main></div>;
  return <BuyerConsole path={path} user={session.user} refresh={refresh} />;
}

export type BuyerCtx = {
  user: User; refreshUser: () => void;
  leases: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.leases>>>>;
  inbox: ReturnType<typeof useLoad<InboxMessage[] | null>>;
  orders: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.orders>>>>;
  points: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.points>>>>;
  alerts: AlertItem[];
  reloadAll: () => void;
};

function BuyerConsole({ path, user, refresh }: { path: string; user: User; refresh: () => void }) {
  const leases = useLoad(signal => api.leases(signal), [], 30000);
  const list = leases.data ?? [];
  const ids = list.map(l => l.id).join(',');
  // First page of every number's messages, merged newest first. null = numbers not loaded yet.
  const inbox = useLoad<InboxMessage[] | null>(async signal => {
    if (!leases.data) return null;
    const pages = await Promise.all(leases.data.map(lease => api.messages(lease.id, null, signal)
      .then(page => page.items.map(m => ({ ...m, leaseId: lease.id, number: lease.number })))
      .catch(error => { if (signal.aborted) throw error; return [] as InboxMessage[]; })));
    return pages.flat().sort((a, b) => time(b.receivedAt) - time(a.receivedAt));
  }, [ids, leases.data ? 1 : 0], 12000);
  const orders = useLoad(signal => api.orders(null, signal), [], 60000);
  const points = useLoad(signal => api.points(null, signal), [], 60000);
  const reloadAll = () => { leases.reload(); inbox.reload(); orders.reload(); points.reload(); refresh(); };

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
      try { new Notification(top.code ? `验证码 ${top.code}` : '收到新短信', { body: `${top.sender} → 尾号 ${digits(top.number).slice(-4)}`, tag: top.id }); } catch { /* some browsers only allow service-worker notifications */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inbox.data]);
  useEffect(() => { if (!toast) return; const t = window.setTimeout(() => setToast(null), 12000); return () => window.clearTimeout(t); }, [toast]);

  const alerts: AlertItem[] = [];
  for (const lease of list) {
    const href = `/app/numbers/${lease.id}`, tail = `尾号 ${digits(lease.number).slice(-4)}`;
    const q = lease.quota;
    if (lease.status !== 'RELEASED' && (q.state === 'EXHAUSTED' || q.remaining === 0)) alerts.push({ key: `q0-${lease.id}`, tone: 'bad', icon: BatteryLow, title: `${tail} 短信额度用完了`, desc: '号码暂时收不到新短信，买叠加包后立即恢复', href });
    else if (lease.status !== 'RELEASED' && q.total && q.remaining !== null && q.remaining / q.total < 0.2) alerts.push({ key: `q-${lease.id}`, tone: 'info', icon: BatteryLow, title: `${tail} 额度不多了`, desc: `还剩 ${q.remaining} 条，可以提前买叠加包`, href });
    if (lease.status === 'HELD') alerts.push({ key: `h-${lease.id}`, tone: 'warn', icon: Clock3, title: `${tail} 已到期，正在保留`, desc: `${formatTime(lease.holdUntil)} 前续费可以保住这个号码`, href });
    else if (lease.status === 'ACTIVE' && daysLeft(lease.expiresAt) <= 3) alerts.push({ key: `s-${lease.id}`, tone: 'warn', icon: CalendarClock, title: `${tail} 快到期了`, desc: `${formatTime(lease.expiresAt)} 到期，到期后进入保留期`, count: Math.max(0, daysLeft(lease.expiresAt)), unit: '天', href });
  }
  const unread = list.reduce((s, l) => s + l.unread, 0);
  if (unread) alerts.push({ key: 'unread', tone: 'info', icon: MailOpen, title: '有未读短信', desc: '打开收件箱查看全部号码的新短信', count: unread, unit: '条', href: '/app/inbox' });
  if ((orders.data?.items ?? []).some(o => o.status === 'FAILED' && Date.now() - time(o.createdAt) < 7 * 86400000)) alerts.push({ key: 'failed', tone: 'bad', icon: AlertTriangle, title: '有订单没有完成', desc: '近 7 天有订单失败，积分已按规则退回', href: '/app/orders?kind=FAILED' });
  alerts.sort((a, b) => ['bad', 'warn', 'info', 'mute', 'ok', 'seal'].indexOf(a.tone) - ['bad', 'warn', 'info', 'mute', 'ok', 'seal'].indexOf(b.tone));

  const search = (term: string): PaletteHit[] => {
    const hits: PaletteHit[] = [];
    const d = digits(term);
    if (d.length >= 2) list.filter(l => digits(l.number).includes(d)).slice(0, 5).forEach(l => hits.push({ key: l.id, label: formatPhone(l.number), sub: `到期 ${formatTime(l.expiresAt)}`, href: `/app/numbers/${l.id}`, icon: Smartphone }));
    if (d.length >= 4) (inbox.data ?? []).filter(m => m.code?.includes(d)).slice(0, 3).forEach(m => hits.push({ key: m.id, label: `验证码 ${m.code}`, sub: `${m.sender} · ${formatTime(m.receivedAt)}`, href: `/app/numbers/${m.leaseId}`, icon: MailOpen }));
    const up = term.trim().toUpperCase();
    if (up.length >= 3) (orders.data?.items ?? []).filter(o => o.orderNo.includes(up)).slice(0, 3).forEach(o => hits.push({ key: o.id, label: o.orderNo, sub: formatPhone(o.number), href: `/app/orders?q=${encodeURIComponent(o.orderNo)}`, icon: ReceiptText }));
    return hits;
  };

  const ctx: BuyerCtx = { user, refreshUser: refresh, leases, inbox, orders, points, alerts, reloadAll };
  const segments = path.split('/').filter(Boolean);
  let current = '/app', page: ReactNode;
  if (segments.length === 1) page = <Overview {...ctx} />;
  else if (segments[1] === 'inbox') { current = '/app/inbox'; page = <InboxPage {...ctx} />; }
  else if (segments[1] === 'numbers' && segments[2]) { current = '/app/numbers'; page = <NumberDetailPage key={segments[2]} leaseId={segments[2]} balance={user.pointsBalance} onChanged={reloadAll} />; }
  else if (segments[1] === 'numbers') { current = '/app/numbers'; page = <NumbersPage {...ctx} />; }
  else if (segments[1] === 'orders') { current = '/app/orders'; page = <OrdersPage {...ctx} />; }
  else if (segments[1] === 'points') { current = '/app/points'; page = <PointsPage {...ctx} />; }
  else if (segments[1] === 'invite') { current = '/app/invite'; page = <InvitePage {...ctx} />; }
  else if (segments[1] === 'account') { current = '/app/account'; page = <AccountPage {...ctx} />; }
  else page = <Empty icon={AlertTriangle} title="页面不存在" action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/app">回到总览</a>} />;

  const active = list.filter(l => l.status === 'ACTIVE');
  const next = [...active].sort((a, b) => time(a.expiresAt) - time(b.expiresAt))[0];
  const tone = alerts.some(a => a.tone === 'bad') ? 'bad' : alerts.some(a => a.tone === 'warn') ? 'warn' : 'ok';
  const groups = NAV.map(g => ({ ...g, items: g.items.map(item => item.path === '/app/inbox' ? { ...item, badge: unread || undefined } : item.path === '/app' ? { ...item, badge: alerts.filter(a => a.tone === 'bad' || a.tone === 'warn').length || undefined } : item) }));

  return <ConsoleShell area="我的工作台" brandHref="/app" groups={groups} current={current} alerts={alerts} onRefresh={reloadAll} search={search}
    user={{ name: user.displayName, sub: user.publicNo ? `U${user.publicNo} · 本站账号` : '本站账号' }} onLogout={() => void logout()}
    status={<a href="/app/points" className="oc-status ob-status">
      <strong><i className="oc-status-dot" data-tone={tone} aria-hidden="true" />积分 <b className="ob-status-pts">{user.pointsBalance}</b></strong>
      <span>{leases.data ? `${active.length} 个号码使用中` : '正在读取号码…'}</span>
      <span>{next ? `最近到期 · ${formatTime(next.expiresAt).slice(5)}` : '暂无即将到期的号码'}</span></a>}>
    {page}
    {toast && createPortal(<div className="ol-portal"><div className="ob-toast" role="status" aria-live="polite">
      <span className="ob-toast-seal" aria-hidden="true">{toast.code ? '码' : '信'}</span>
      <div><b>{toast.code ? '收到新验证码' : '收到新短信'}</b><small>{formatSender(toast)}</small></div>
      {toast.code && <CodePill code={toast.code} />}
      <button type="button" className="oc-icon" onClick={() => setToast(null)} aria-label="关闭提示"><X size={14} /></button>
    </div></div>, document.body)}
  </ConsoleShell>;
}
