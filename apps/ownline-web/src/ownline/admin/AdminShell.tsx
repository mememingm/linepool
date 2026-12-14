import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle, ArrowLeftRight, BadgeCheck, Ban, CalendarClock, Cable, CheckCircle2, ClipboardList, Coins, CreditCard, Download, ExternalLink, Gift,
  Layers, LayoutDashboard, Lock, Mail, MoveRight, Phone, PlayCircle, Power, ReceiptText, RefreshCw, Repeat,
  ChartNoAxesColumn, KeyRound, MessageSquareText, TabletSmartphone,
  RotateCcw, Send, Server, ShieldAlert, Smartphone, Store, Tag, TimerReset, Trash2, Unlock, UserCheck, UserX, Users as UsersIcon, Wallet, XCircle, Zap,
} from 'lucide-react';
import type { PcConnection } from '@westripa/contracts';
import type { OwnlineAdminNumber, OwnlineAdminOverviewSegment, OwnlineAdminShopFilter, OwnlineNumberStatus, OwnlineAgentPlan, OwnlineAgentPlanInput } from '@westripa/contracts/ownline';
import { api, errorText, idempotencyKey } from '../api';
import { loginHref, logout, useSession } from '../session';
import { Button, Card, CopyButton, ErrorBox, Field, Modal, Notice, formatPhone, formatTime, go, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import { ConsoleLoading, ConsoleShell, type NavGroup, type PaletteHit } from '../console/Shell';
import {
  AlertList, Bars, Chips, Dot, Empty, Kpi, Legend, PageHead, Pager, Panel, Pill, Ring, SearchField, Segmented, SkeletonRows, Sparkline, StackBar, Track,
  exportCsv, greetingTitle, todayLine, useAgo, usePaged, useQueryParam, type AlertItem, type StackRow, type Tone,
} from '../console/kit';
import { HostingContribution, ShopPayments } from './AdminShopPayments';
import { Campaigns } from './AdminCampaigns';
import { AdminAnalytics } from './AdminAnalytics';
import { AdminAppAnalytics } from './AdminAppAnalytics';
import { AdminAudit } from './AdminAudit';
import { AdminFeedback } from './AdminFeedback';
import { AdminHeroSms } from './AdminHeroSms';
import { AdminOfficialPricing } from './AdminOfficialPricing';
import { AdminOtp, AdminSmsHistory } from './AdminOtp';
import { AdminRecharges } from './AdminRecharges';
import { AdminShopDetailDrawer } from './AdminShopDetail';
import { AdminTeamsPage } from './AdminTeams';
import { AdminUserDetailDrawer } from './AdminUserDetail';
import { parseShopFilterParam, ShopBadge, ShopScopeSelect } from './ShopScopeSelect';
import { L } from '../i18n';
import { IS_DUPLEX } from '../brand';
import { DuplexLogin, DuplexSendKpis, DuplexSendTrend, SendLog, SendSettings, TierPrices, VoiceNumberModal, duplexAlerts, type DuplexStats } from './DuplexAdmin';
import { centsFromInput, dollarsForInput, usd } from '../money';

const NAV: NavGroup[] = [
  { label: L('经营', 'Business'), items: [
    { path: '/admin', label: L('总览', 'Overview'), icon: LayoutDashboard, desc: L('今天的经营情况和待办', 'Today\'s business and to-dos') },
    { path: '/admin/analytics', label: L('数据', 'Analytics'), icon: ChartNoAxesColumn, desc: L('官方网页转化、渠道和活动成效', 'Official web conversions, channels and campaigns') },
    { path: '/admin/app-analytics', label: L('App 数据', 'App analytics'), icon: TabletSmartphone, desc: L('App 新用户漏斗、卡包卡面、通知到达率和留存', 'App new-user funnel, packs and faces, notification delivery, retention') },
    { path: '/admin/orders', label: L('订单', 'Orders'), icon: ReceiptText, desc: L('租号、续费和叠加包订单', 'Rentals, renewals and SMS pack orders') },
    { path: '/admin/recharges', label: L('充值与对账', 'Recharges'), icon: Wallet, desc: L('充值订单、通道费与争议人工复核', 'Recharge orders, fees and manual dispute review') },
    { path: '/admin/otp', label: L('验证码', 'Codes'), icon: KeyRound, desc: L('平台定价开关、接码订单和入站短信', 'Platform pricing, code orders and inbound SMS') },
    { path: '/admin/sms', label: L('历史短信', 'SMS history'), icon: Mail, desc: L('全量历史收到的短信正文、验证码与归属店铺', 'All received inbound SMS text, codes and shop scope') },
    { path: '/admin/users', label: L('用户', 'Users'), icon: UsersIcon, desc: L('注册用户和余额', 'Registered users and balances') },
    { path: '/admin/campaigns', label: L('活动', 'Campaigns'), icon: Gift, desc: L('体验号、兑换码、邀请奖励和首充赠送', 'Trial numbers, gift codes, invite and first top-up bonus') },
    { path: '/admin/feedback', label: L('反馈', 'Feedback'), icon: MessageSquareText, desc: L('用户在 App 里发来的意见反馈', 'Feedback users send from the app') },
    { path: '/admin/hosting', label: L('托管贡献', 'Hosting contribution'), icon: Server, desc: L('OwnLine 卖出的号码给 PinClode 带来多少托管费', 'PinClode hosting kept alive by numbers sold on OwnLine') },
  ] },
  { label: L('资源', 'Resources'), items: [
    { path: '/admin/numbers', label: L('号码', 'Numbers'), icon: Smartphone, desc: L('所有号码与重新上架', 'All numbers and relisting') },
    { path: '/admin/shops', label: L('店铺', 'Shops'), icon: Store, desc: L('官方店铺与代理店铺', 'Official and agent shops') },
    { path: '/admin/official-pricing', label: L('官方店定价', 'Official pricing'), icon: Tag, desc: L('官方店首期分档价、自动补池、续租与延保定价', 'Official store first-period tiers, auto-refill pool, rental & hold prices') },
    { path: '/admin/shop-payments', label: L('代理收款', 'Agent payments'), icon: CreditCard, desc: L('代理申请开通自己的 USDT 收款', 'Agent applications for their own USDT merchant') },
    { path: '/admin/plan-durations', label: L('套餐时长', 'Plan durations'), icon: CalendarClock, desc: L('开放或关闭租用和保号时长', 'Enable or disable rental and retention durations') },
  ] },
  { label: L('运维', 'Operations'), items: [
    { path: '/admin/connections', label: L('服务连接', 'Service connections'), icon: Cable, desc: L('每个代理的服务连接同步状态与漂移告警', 'Sync status and drift alerts for each service connection') },
    { path: '/admin/deliveries', label: L('投递记录', 'Deliveries'), icon: Send, desc: L('短信是否投给了当时的号主', 'Whether each SMS reached the owner at the time') },
    { path: '/admin/herosms', label: 'HeroSMS', icon: Zap, desc: L('HeroSMS 协议号码池管理与服务紧急中断控制', 'HeroSMS partner pool and emergency kill-switch') },
    { path: '/admin/audit', label: L('审计日志', 'Audit log'), icon: ClipboardList, desc: L('所有管理员敏感操作的前后快照与审计追踪', 'Read-only trail of all admin operations') },
  ] },
];
/** Duplex: self-owned provider model — no agent white-label payments, web analytics, OTP, HeroSMS, or PinClode hosting report. */
const DUPLEX_HIDDEN = new Set(['/admin/analytics', '/admin/hosting', '/admin/shop-payments', '/admin/otp', '/admin/sms', '/admin/herosms', '/admin/recharges', '/admin/app-analytics']);
const DUPLEX_NAV: NavGroup[] = [
  {
    label: NAV[0]!.label,
    items: [
      ...NAV[0]!.items.filter(item => !DUPLEX_HIDDEN.has(item.path)),
      { path: '/admin/recharges', label: L('充值对账', 'Recharges'), icon: CreditCard, desc: L('Stripe 银行卡与 USDT 充值、通道费、拒付预警与人工复核', 'Stripe card & USDT top-ups, fees, dispute alerts and manual review') },
      { path: '/admin/app-analytics', label: L('App 漏斗', 'App funnel'), icon: ChartNoAxesColumn, desc: L('NoonPing 5 步双向激活漏斗、留存与设备异常', 'NoonPing 5-step two-way funnel, retention and errors') },
    ],
  },
  { label: L('短信与语音', 'SMS & Voice'), items: [
    { path: '/admin/sms', label: L('发信记录', 'Send log'), icon: Send, desc: L('每一条发出的短信/彩信、附件元数据与重试/取消', 'Every outbound SMS/MMS, attachment metadata and retry/cancel') },
    { path: '/admin/send-settings', label: L('发信 / 语音 / AI 开关', 'SMS / Voice / AI switches'), icon: Power, desc: L('全站出站发信、SIP 语音与 AI Copilot 总开关', 'Site-wide switches for outbound SMS, SIP Voice and AI Copilot') },
    { path: '/admin/tiers', label: L('五档与定价', 'Tiers & pricing'), icon: Layers, desc: L('五档加价与官方店基础/分档/保号定价', 'Five-tier surcharges and official base, first-period & hold pricing') },
    { path: '/admin/teams', label: L('团队管控', 'Team governance'), icon: UsersIcon, desc: L('监控 B 端自带号源团队、一键启停权限并配置员工与派号上限', 'Monitor B2B teams, suspend/resume access and configure quotas') },
  ] },
  ...NAV.slice(1).map(group => ({ ...group, items: group.items.filter(item => !DUPLEX_HIDDEN.has(item.path)) })),
];
const ACTIVE_NAV = IS_DUPLEX ? DUPLEX_NAV : NAV;
const PAGES = ACTIVE_NAV.flatMap(g => g.items);
export function isOwnlineAdminPath(path: string) { return PAGES.some(page => page.path === path) || path === '/admin/official-pricing'; }

const STATUS: Record<OwnlineNumberStatus, { label: string; tone: Tone }> = {
  AVAILABLE: { label: L('可售', 'Available'), tone: 'ok' }, LOCKED: { label: L('锁定', 'Held'), tone: 'info' }, LEASED: { label: L('已租', 'Leased'), tone: 'seal' },
  HELD: { label: L('保留期', 'Grace period'), tone: 'warn' }, PENDING: { label: L('待处理', 'Pending'), tone: 'warn' }, UNAVAILABLE: { label: L('不可用', 'Unavailable'), tone: 'bad' },
};
const KIND = {
  RENT: { label: L('租号', 'Rental'), tone: 'seal' as Tone, icon: Smartphone },
  RENEW: { label: L('续费', 'Renewal'), tone: 'info' as Tone, icon: Repeat },
  SMS_PACK: { label: L('叠加包', 'SMS pack'), tone: 'ok' as Tone, icon: Gift },
  HOLD_EXTEND: { label: L('保号', 'Number hold'), tone: 'warn' as Tone, icon: CalendarClock },
  ADMIN_SWAP: { label: L('免费换号', 'Admin swap'), tone: 'info' as Tone, icon: ArrowLeftRight },
};
const MIX_KIND = {
  RENT: { label: L('租号', 'Rental'), tone: 'seal' as Tone },
  RENEW: { label: L('续费', 'Renewal'), tone: 'info' as Tone },
  OTP: { label: L('一次性接码', 'One-time code'), tone: 'ok' as Tone },
  HOLD_EXTEND: { label: L('延保/保号', 'Number hold'), tone: 'warn' as Tone },
  SMS_PACK: { label: L('叠加包', 'SMS pack'), tone: 'mute' as Tone },
};
const ORDER_STATUS = { COMPLETED: { label: L('已完成', 'Completed'), tone: 'ok' as Tone }, PENDING: { label: L('处理中', 'Processing'), tone: 'info' as Tone }, FAILED: { label: L('失败', 'Failed'), tone: 'bad' as Tone } };
const OUTCOME = { DELIVERED: { label: L('已投递', 'Delivered'), tone: 'ok' as Tone }, NO_LEASE: { label: L('当时无号主', 'No owner at the time'), tone: 'mute' as Tone }, RETRYING: { label: L('重试中', 'Retrying'), tone: 'info' as Tone }, FAILED: { label: L('投递失败', 'Failed'), tone: 'bad' as Tone } };
const DAY = 86400000;
type AdminOrder = Awaited<ReturnType<typeof api.adminOrders>>['items'][number];

export default function AdminShell({ path }: { path: string }) {
  const { session, refresh } = useSession();
  useEffect(() => { if (session.status === 'anonymous' && !IS_DUPLEX) go(loginHref(), true); }, [session]);
  if (IS_DUPLEX && session.status === 'anonymous') return <DuplexLogin />;
  if (session.status === 'loading' || session.status === 'anonymous') return <ConsoleLoading />;
  if (session.status === 'error') return <div className="ol-app"><main className="ol-main"><ErrorBox error={session.error} onRetry={refresh} /></main></div>;
  if (session.user.role !== 'ADMIN') return <div className="ol-app"><main className="ol-main ol-narrow"><Card title={L('无访问权限', 'No access')}><p className="ol-muted">{L('当前账号不能访问管理后台。', 'This account can\'t access the admin console.')}</p>{IS_DUPLEX ? <><p className="ol-muted" style={{ marginTop: 8 }}>{L(`当前登录：${session.user.displayName}。代理账号请前往代理工作台；如需进入总管理后台，请退出后用管理员的 PinClode 账号登录。`, `Signed in as ${session.user.displayName}. Agents can use the agent console; sign out and use an administrator PinClode account for platform admin.`)}</p><div className="ol-row" style={{ marginTop: 12, gap: 10 }}>{session.user.authKind === 'PINCLODE' ? <a className="ol-btn ol-btn-primary" href="/agent">{L('进入代理工作台', 'Go to agent console')}</a> : null}<Button variant="ghost" onClick={() => void logout()}>{L('退出，换账号登录', 'Sign out and switch account')}</Button></div></> : <p style={{ marginTop: 12 }}><a href="/">{L('返回首页', 'Back to home')}</a></p>}</Card></main></div>;
  return <AdminConsole path={path} name={session.user.displayName} />;
}

function AdminConsole({ path, name }: { path: string; name: string }) {
  const isOverview = path === '/admin';
  const [overviewShopId, setOverviewShopId] = useState<OwnlineAdminShopFilter>('OFFICIAL');
  const [overviewSegment, setOverviewSegment] = useState<OwnlineAdminOverviewSegment>('ALL');
  const [overviewRange, setOverviewRange] = useState<7 | 14 | 30>(14);
  const shopsLoad = useLoad(signal => IS_DUPLEX ? Promise.resolve(undefined) : api.adminShops(signal), []);
  const shopItems = shopsLoad.data?.items ?? [];
  const overviewDays = IS_DUPLEX ? overviewRange : 30;
  const overview = useLoad(
    signal => api.adminOverview(signal, IS_DUPLEX
      ? { days: overviewDays, tz: 'Asia/Shanghai', segment: overviewSegment }
      : { days: 30, tz: 'Asia/Shanghai', shopId: overviewShopId }),
    [overviewShopId, overviewDays, overviewSegment],
  );
  const sending = useLoad(signal => IS_DUPLEX ? api.duplexStats(signal) : Promise.resolve(undefined), [], isOverview ? 30000 : undefined);
  useEffect(() => {
    if (!isOverview) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') overview.reload();
    }, 30000);
    return () => window.clearInterval(timer);
  }, [isOverview, overview.reload]);
  const [tick, setTick] = useState(0);
  const o = overview.data;
  const alerts: AlertItem[] = IS_DUPLEX ? duplexAlerts(sending.data) : [];
  if (o?.deliveryFailed) alerts.push({ key: 'delivery', tone: 'bad', icon: ShieldAlert, title: L('短信投递失败', 'SMS delivery failed'), desc: L('号主可能没收到短信，需要检查后重试', 'Owners may have missed messages — check and retry'), count: o.deliveryFailed, unit: L('条', 'SMS'), href: '/admin/deliveries?outcome=FAILED' });
  if (o?.numbers.PENDING) alerts.push({ key: 'pending', tone: 'warn', icon: TimerReset, title: L('号码待处理', 'Numbers pending'), desc: L('过了保留期，满冷却期后可以手动重新上架', 'Past grace; can be relisted manually after the cooldown'), count: o.numbers.PENDING, unit: L('个号码', 'numbers'), href: '/admin/numbers?status=PENDING' });
  if (o?.expiringSoon) alerts.push({ key: 'soon', tone: 'warn', icon: CalendarClock, title: L('号码 3 天内到期', 'Numbers expiring within 3 days'), desc: L('到期后进入默认 7 天保留期，号主可以续费', 'Then the owner enters the default 7-day retention period and can renew'), count: o.expiringSoon, unit: L('个号码', 'numbers'), href: '/admin/numbers?status=LEASED' });
  const search = (term: string): PaletteHit[] => {
    const t = term.trim();
    if (t.length < 2) return [];
    const d = t.replace(/\D/g, '');
    return [
      ...(d.length >= 3 ? [{ key: 'n', label: L(`在号码中搜索 "${d}"`, `Search numbers for "${d}"`), sub: L('号码列表', 'Number list'), href: `/admin/numbers?search=${encodeURIComponent(d)}`, icon: Smartphone }] : []),
      { key: 'sms', label: IS_DUPLEX ? L(`在出站发信中搜索 "${t}"`, `Search outbound SMS for "${t}"`) : L(`在历史短信中搜索 "${t}"`, `Search SMS history for "${t}"`), sub: IS_DUPLEX ? L('出站发信正文、对端号或 OUT 编号', 'Outbound SMS text, peer or OUT-ID') : L('历史短信正文、号码、发件人或验证码', 'SMS text, number, sender or code'), href: `/admin/sms?search=${encodeURIComponent(t)}`, icon: Mail },
      { key: 'o', label: L(`在订单中搜索 "${t}"`, `Search orders for "${t}"`), sub: L('订单号或号码', 'Order no. or number'), href: `/admin/orders?search=${encodeURIComponent(t)}`, icon: ReceiptText },
      { key: 'u', label: L(`在用户中搜索 "${t}"`, `Search users for "${t}"`), sub: L('邮箱、昵称或 U 编号', 'Email, name or U-ID'), href: `/admin/users?search=${encodeURIComponent(t)}`, icon: UsersIcon },
    ];
  };
  const groups = ACTIVE_NAV.map(g => ({ ...g, items: g.items.map(item => item.path === '/admin' ? { ...item, badge: alerts.filter(a => a.tone !== 'info').length || undefined } : item) }));
  const pages: Record<string, ReactNode> = {
    '/admin': <Overview overview={overview} alerts={alerts} name={name} shopId={overviewShopId} onShopIdChange={setOverviewShopId} shops={shopItems} sending={IS_DUPLEX ? sending.data : undefined} segment={overviewSegment} onSegmentChange={setOverviewSegment} range={overviewRange} onRangeChange={setOverviewRange} />,
    '/admin/users': <Users shops={shopItems} />,
    '/admin/numbers': <Numbers counts={o?.numbers} overviewShopId={overviewShopId} overviewSegment={overviewSegment} shops={shopItems} onMutate={overview.reload} />,
    '/admin/orders': <Orders shops={shopItems} />,
    '/admin/recharges': <AdminRecharges />,
    '/admin/shops': <Shops hasActiveOfficial={shopItems.some(s => s.kind === 'OFFICIAL' && s.status === 'ACTIVE')} onMutate={shopsLoad.reload} />,
    '/admin/official-pricing': <AdminOfficialPricing />,
    '/admin/connections': <Connections />,
    '/admin/deliveries': <Deliveries />,
    '/admin/audit': <AdminAudit />,
    '/admin/plan-durations': <PlanDurations />,
    '/admin/campaigns': <Campaigns />,
    '/admin/app-analytics': <AdminAppAnalytics />,
    '/admin/feedback': <AdminFeedback />,
    ...(IS_DUPLEX ? {
      '/admin/sms': <SendLog />,
      '/admin/send-settings': <SendSettings />,
      '/admin/tiers': <TierPrices />,
      '/admin/teams': <AdminTeamsPage />,
    } : {
      '/admin/herosms': <AdminHeroSms />,
      '/admin/shop-payments': <ShopPayments />,
      '/admin/hosting': <HostingContribution />,
      '/admin/analytics': <AdminAnalytics />,
      '/admin/otp': <AdminOtp shops={shopItems} />,
      '/admin/sms': <AdminSmsHistory shops={shopItems} />,
    }),
  };
  return <ConsoleShell area={L('管理后台', 'Admin')} brandHref="/admin" groups={groups} current={pages[path] ? path : ''} alerts={alerts} search={search}
    onRefresh={() => { overview.reload(); sending.reload(); setTick(v => v + 1); }} user={{ name, sub: L('管理员', 'Administrator') }} onLogout={() => void logout(IS_DUPLEX ? '/admin' : '/')}
    status={<div className="oc-status"><strong><i className="oc-status-dot" data-tone={alerts.some(a => a.tone === 'bad') ? 'bad' : alerts.length ? 'warn' : 'ok'} aria-hidden="true" />{alerts.some(a => a.tone === 'bad') ? L('有紧急事项', 'Urgent items') : alerts.length ? L(`${alerts.length} 项待办`, `${alerts.length} to-dos`) : L('运行正常', 'All systems normal')}</strong>
      {IS_DUPLEX && <span>{L('今日发信 ·', 'SMS today ·')} {sending.data ? sending.data.today.total : '—'}</span>}
      <span>{L('今日订单 ·', 'Orders today ·')} {o ? o.today.rentals + o.today.renewals + (IS_DUPLEX ? 0 : (o.today.otp ?? 0)) + (o.today.holdExtends ?? 0) + (IS_DUPLEX ? 0 : o.today.packs) : '—'}</span><span>{L('今日现金消费 ·', 'Cash spent today ·')} {usd(o?.today.cashSpent ?? o?.today.points)}</span></div>}>
    <div key={tick} style={{ display: 'contents' }}>{pages[path] ?? <Empty icon={AlertTriangle} title={L('页面不存在', 'Page not found')} action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/admin">{L('回到总览', 'Back to overview')}</a>} />}</div>
  </ConsoleShell>;
}

// ---------------------------------------------------------------- 总览
function shortDayLabel(isoDay: string) {
  const [, m, d] = isoDay.split('-');
  return `${Number(m)}/${Number(d)}`;
}
function longDayTip(isoDay: string) {
  const [, m, d] = isoDay.split('-');
  return L(`${Number(m)} 月 ${Number(d)} 日`, `${isoDay}`);
}
type AdminShopItem = Awaited<ReturnType<typeof api.adminShops>>['items'][number];
function Overview({ overview, alerts, name, shopId, onShopIdChange, shops, sending, segment, onSegmentChange, range, onRangeChange }: {
  overview: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.adminOverview>>>>;
  alerts: AlertItem[];
  name: string;
  shopId: OwnlineAdminShopFilter;
  onShopIdChange: (next: OwnlineAdminShopFilter) => void;
  shops?: AdminShopItem[];
  sending?: DuplexStats;
  segment: OwnlineAdminOverviewSegment;
  onSegmentChange: (seg: OwnlineAdminOverviewSegment) => void;
  range: 7 | 14 | 30;
  onRangeChange: (r: 7 | 14 | 30) => void;
}) {
  useTitle(L('总览', 'Overview'));
  const [metric, setMetric] = useState<'orders' | 'cashSpent' | 'cashRecharged'>('orders');
  const o = overview.data;
  const scopeLabel = shopId === 'OFFICIAL' ? L('官方店闭环账本', 'Official shop ledger')
    : shopId === 'AGENTS' ? L('全部代理店汇总', 'All agent shops')
      : shopId === 'ALL' ? L('全部店铺汇总', 'All shops combined')
        : (shops?.find(s => s.id === shopId)?.name || shops?.find(s => s.id === shopId)?.agent || L('指定代理店', 'Selected agent shop'));
  const allDaily = o?.daily ?? [];
  const rangeDaily = useMemo(() => allDaily.slice(-range), [allDaily, range]);
  const last7 = useMemo(() => allDaily.slice(-7), [allDaily]);
  const sparkOrders = useMemo(() => last7.map(d => IS_DUPLEX ? (segment === 'B2B' ? (d.entitlementOrders ?? 0) : d.orders + (segment === 'ALL' ? (d.entitlementOrders ?? 0) : 0)) : d.orders), [last7, segment]);
  const sparkCashSpent = useMemo(() => last7.map(d => IS_DUPLEX ? (segment === 'B2B' ? (d.entitlementSpent ?? 0) : d.cashSpent + (segment === 'ALL' ? (d.entitlementSpent ?? 0) : 0)) : d.cashSpent), [last7, segment]);
  const weekOrdersTotal = sparkOrders.reduce((s, v) => s + v, 0);
  const weekCashTotal = sparkCashSpent.reduce((s, v) => s + v, 0);
  const trend = useMemo(() => rangeDaily.map((d, i, all) => ({
    key: d.day,
    label: shortDayLabel(d.day),
    tip: longDayTip(d.day),
    value: metric === 'cashSpent'
      ? (IS_DUPLEX ? (segment === 'B2B' ? (d.entitlementSpent ?? 0) : d.cashSpent + (segment === 'ALL' ? (d.entitlementSpent ?? 0) : 0)) : d.cashSpent)
      : metric === 'cashRecharged'
        ? d.cashRecharged
        : (IS_DUPLEX ? (segment === 'B2B' ? (d.entitlementOrders ?? 0) : d.orders + (segment === 'ALL' ? (d.entitlementOrders ?? 0) : 0)) : d.orders),
    highlight: i === all.length - 1,
  })), [rangeDaily, metric, segment]);
  const trendTotal = trend.reduce((s, r) => s + r.value, 0);
  const best = trend.reduce((top, r) => r.value > top.value ? r : top, trend[0] ?? { key: '', label: '', tip: '', value: 0 });
  const win = useMemo(() => {
    const acc = {
      orders: 0, rentals: 0, renewals: 0, otp: 0, holdExtends: 0, packs: 0,
      cashRecharged: 0, usdtPoints: 0, stripePoints: 0, stripeFeeMinor: 0,
      cashSpent: 0, entitlementSpent: 0, entitlementOrders: 0, bonusGranted: 0, bonusSpent: 0,
      orderRefundedPoints: 0, orderRefundedCount: 0,
      disputePoints: 0, disputeCount: 0,
    };
    for (const d of rangeDaily) {
      acc.orders += d.orders; acc.rentals += d.rentals; acc.renewals += d.renewals;
      acc.otp += d.otp; acc.holdExtends += d.holdExtends; acc.packs += d.packs;
      acc.cashRecharged += d.cashRecharged; acc.usdtPoints += d.usdtPoints;
      acc.stripePoints += d.stripePoints; acc.stripeFeeMinor += d.stripeFeeMinor;
      acc.cashSpent += d.cashSpent;
      acc.entitlementSpent += d.entitlementSpent ?? 0;
      acc.entitlementOrders += d.entitlementOrders ?? 0;
      acc.bonusGranted += d.bonusGranted; acc.bonusSpent += d.bonusSpent;
      acc.orderRefundedPoints += d.orderRefundedPoints; acc.orderRefundedCount += d.orderRefundedCount;
      acc.disputePoints += d.disputePoints; acc.disputeCount += d.disputeCount;
    }
    return acc;
  }, [rangeDaily]);
  const totalNumbers = o ? Object.values(o.numbers).reduce((s, v) => s + (v ?? 0), 0) : 0;
  const distribution: StackRow[] = o ? (Object.keys(STATUS) as OwnlineNumberStatus[]).map(s => ({ key: s, label: STATUS[s].label, value: o.numbers[s] ?? 0, tone: STATUS[s].tone })).filter(r => r.value) : [];
  const kinds: StackRow[] = [
    { key: 'RENT', label: MIX_KIND.RENT.label, value: win.rentals, tone: MIX_KIND.RENT.tone },
    { key: 'RENEW', label: MIX_KIND.RENEW.label, value: win.renewals, tone: MIX_KIND.RENEW.tone },
    ...(!IS_DUPLEX ? [{ key: 'OTP', label: MIX_KIND.OTP.label, value: win.otp, tone: MIX_KIND.OTP.tone }] : []),
    { key: 'HOLD_EXTEND', label: MIX_KIND.HOLD_EXTEND.label, value: win.holdExtends, tone: MIX_KIND.HOLD_EXTEND.tone },
    ...(!IS_DUPLEX && win.packs > 0 ? [{ key: 'SMS_PACK', label: MIX_KIND.SMS_PACK.label, value: win.packs, tone: MIX_KIND.SMS_PACK.tone }] : []),
  ];
  const leased = o ? (o.numbers.LEASED ?? 0) + (o.numbers.HELD ?? 0) + (o.numbers.LOCKED ?? 0) : 0;
  const urgent = alerts.filter(a => a.tone === 'bad').length;
  const isMoneyMetric = metric !== 'orders';
  const disabledDisputeUsers = o?.finance?.disputes.disabledUsers ?? 0;
  const b2b = o?.b2bFinance;
  const todayCashCombined = o
    ? (IS_DUPLEX
      ? (segment === 'B2B' ? (o.today.entitlementSpent ?? 0) : (o.today.cashSpent ?? o.today.points) + (segment === 'ALL' ? (o.today.entitlementSpent ?? 0) : 0))
      : (o.today.cashSpent ?? o.today.points))
    : undefined;

  return <>
    <PageHead eyebrow={todayLine()} title={greetingTitle(name)}
      lead={!o ? L('正在汇总今天的经营情况…', 'Summarizing today\'s business…') : urgent ? L(<>有 <b>{urgent}</b> 项紧急事项需要处理。</>, <><b>{urgent}</b> urgent items need attention.</>) : alerts.length ? L('没有紧急事项，下面有几项待办。', 'Nothing urgent, a few to-dos below.') : L('一切正常，今天还没有需要处理的事。', 'All good — nothing to handle today.')}
      actions={<>
        {IS_DUPLEX ? (
          <Segmented label={L('业务口径', 'Business segment')} value={segment} onChange={onSegmentChange} options={[
            { value: 'ALL' as OwnlineAdminOverviewSegment, label: L('全部', 'All') },
            { value: 'RETAIL' as OwnlineAdminOverviewSegment, label: L('官店零售', 'Retail') },
            { value: 'B2B' as OwnlineAdminOverviewSegment, label: L('B2B 团队', 'B2B Teams') },
          ]} />
        ) : (
          <ShopScopeSelect value={shopId} onChange={onShopIdChange} shops={shops} />
        )}
        <a className="ol-btn ol-btn-ghost ol-btn-md" href="/admin/orders"><ReceiptText size={15} aria-hidden="true" />{L('全部订单', 'All orders')}</a>
        <a className="ol-btn ol-btn-primary ol-btn-md" href="/admin/users"><Coins size={15} aria-hidden="true" />{IS_DUPLEX ? L('用户与余额', 'Users & balance') : L('发放赠送金', 'Grant bonus')}</a>
      </>} />
    {overview.error && !o ? <ErrorBox error={overview.error} onRetry={overview.reload} /> : <>
      {IS_DUPLEX && <DuplexSendKpis stats={sending} />}
      <div className="oc-kpis">
        <Kpi label={L('今日租号', 'Rentals today')} icon={Smartphone} tone="seal" value={o?.today.rentals} href="/admin/orders?kind=RENT" side={<Sparkline values={sparkOrders} />} foot={<span>{L(`近 7 天完成 ${weekOrdersTotal} 单`, `${weekOrdersTotal} completed, last 7 days`)}</span>} />
        {IS_DUPLEX ? <>
          <Kpi label={L('今日续费', 'Renewals today')} icon={Repeat} tone="info" value={o?.today.renewals} href="/admin/orders?kind=RENEW" foot={<span>{L(`今日保号 ${o?.today.holdExtends ?? 0} 单`, `${o?.today.holdExtends ?? 0} holds today`)}</span>} />
          <Kpi label={L('今日充值实收', 'Recharged today')} icon={CreditCard} tone="ok" money value={o ? (o.today.cashRecharged ?? 0) : undefined} href={segment !== 'ALL' ? `/admin/recharges?segment=${segment}` : '/admin/recharges'} foot={<span>{L(`近 ${range} 天实收 ${usd(win.cashRecharged)}`, `Last ${range}d ${usd(win.cashRecharged)}`)}</span>} />
          <Kpi label={segment === 'B2B' ? L('今日 B2B 买档消费', 'B2B entitlement today') : L('今日余额现金消费', 'Cash spent today')} icon={Coins} tone="warn" money value={todayCashCombined} side={<Sparkline values={sparkCashSpent} />} foot={<span>{L('近 7 天现金', 'Last 7d cash')} {usd(weekCashTotal)}{(o?.today.bonusSpent ?? 0) > 0 ? L(` · 赠金抵扣 ${usd(o?.today.bonusSpent)}`, ` · bonus ${usd(o?.today.bonusSpent)}`) : ''}{segment === 'ALL' && (o?.today.entitlementSpent ?? 0) > 0 ? L(` · 含 B2B ${usd(o?.today.entitlementSpent)}`, ` · incl. B2B ${usd(o?.today.entitlementSpent)}`) : ''}</span>} />
        </> : <>
          <Kpi label={L('今日续费', 'Renewals today')} icon={Repeat} tone="info" value={o?.today.renewals} href="/admin/orders?kind=RENEW" foot={<span>{L('保留期内续费同一号码', 'Same number renewed in grace')}</span>} />
          <Kpi label={L('今日一次性接码 (OTP)', 'One-time codes today')} icon={KeyRound} tone="ok" value={o ? (o.today.otp ?? 0) : undefined} href="/admin/otp?view=orders" foot={<span>{L('今日充值实收', 'Recharged today')} {usd(o?.today.cashRecharged ?? 0)}{o?.today.packs ? L(` · 叠加包 ${o.today.packs}`, ` · ${o.today.packs} packs`) : ''}</span>} />
          <Kpi label={L('今日余额消费', 'Cash spent today')} icon={Coins} tone="warn" money value={todayCashCombined} side={<Sparkline values={sparkCashSpent} />} foot={<span>{L('近 7 天现金', 'Last 7d cash')} {usd(weekCashTotal)}{(o?.today.bonusSpent ?? 0) > 0 ? L(` · 今日赠送金抵扣 ${usd(o?.today.bonusSpent)}`, ` · bonus ${usd(o?.today.bonusSpent)}`) : ''}</span>} />
        </>}
      </div>
      <Panel title={IS_DUPLEX ? L(`财务五项对账（近 ${range} 天）`, `5-way finance reconciliation (last ${range} days)`) : L(`财务五项对账（近 ${range} 天 · ${scopeLabel}）`, `5-way finance reconciliation (${range}d · ${scopeLabel})`)}
        desc={L(`按服务端全量账本按日聚合（时区 ${o?.tz ?? 'Asia/Shanghai'}），充值通道费、赠送金、超时退回与拒付严格分列`, `Server-side daily ledger aggregation (${o?.tz ?? 'Asia/Shanghai'}): card fees, bonus, refunds and disputes separated`)}
        action={<div className="ol-row" style={{ gap: 8 }}>
          {IS_DUPLEX && <Pill tone={segment === 'B2B' ? 'seal' : segment === 'RETAIL' ? 'info' : 'mute'}>{segment === 'B2B' ? L('B2B 团队', 'B2B Teams') : segment === 'RETAIL' ? L('官店零售', 'Retail') : L('全站合并', 'Unified')}</Pill>}
          <Segmented label={L('对账周期', 'Reconciliation range')} value={range} onChange={onRangeChange} options={[{ value: 7, label: L('7 天', '7 d') }, { value: 14, label: L('14 天', '14 d') }, { value: 30, label: L('30 天', '30 d') }]} />
        </div>}>
        {!o ? <SkeletonRows rows={3} /> : <div className="oc-conn-stats" style={{ marginTop: 0, borderTop: 0 }}>
          <div>
            <b>{usd(win.cashRecharged)}</b>
            <span>{L('充值实收（本金）', 'Cash recharged (principal)')}</span>
            <span className="oc-mono" style={{ marginTop: 2 }}>USDT {usd(win.usdtPoints)} · Stripe {usd(win.stripePoints)}</span>
            <span className="oc-mono">{L('Stripe 通道费', 'Stripe fee')} {usd(win.stripeFeeMinor)}</span>
          </div>
          <div>
            <b>{usd(win.cashSpent)}</b>
            <span>{IS_DUPLEX ? L('零售余额现金消费', 'Retail cash spent') : L('余额现金消费', 'Balance cash spent')}</span>
            <span className="oc-mono" style={{ marginTop: 2 }}>{L(`共 ${win.orders} 笔已完成订单`, `${win.orders} completed orders`)}</span>
          </div>
          {IS_DUPLEX && <div>
            <b>{usd(win.entitlementSpent)}</b>
            <span>{L('B2B 买档消费', 'B2B entitlement spend')}</span>
            <span className="oc-mono" style={{ marginTop: 2 }}>{L(`${win.entitlementOrders} 笔付费买档单`, `${win.entitlementOrders} paid entitlement orders`)}</span>
            <span className="oc-mono">{L('合计现金消费', 'Total cash spend')} {usd(win.cashSpent + win.entitlementSpent)}</span>
          </div>}
          <div>
            <b>{usd(win.bonusGranted)} / {usd(win.bonusSpent)}</b>
            <span>{L('赠送金（发放 / 抵扣）', 'Bonus (granted / spent)')}</span>
            <span style={{ marginTop: 2 }}>{L('营销成本，不计入现金收入', 'Marketing cost, excluded from cash')}</span>
          </div>
          <div>
            <b>{usd(win.orderRefundedPoints)}</b>
            <span>{L('订单退回 / 预约释放', 'Order refunded / released')}</span>
            <span className="oc-mono" style={{ marginTop: 2 }}>{L(`${win.orderRefundedCount} 笔原路释放`, `${win.orderRefundedCount} released`)}</span>
          </div>
          <div>
            <b style={win.disputeCount > 0 ? { color: 'var(--ol-bad)' } : undefined}>{usd(win.disputePoints)}</b>
            <span>{L('通道拒付 / 网关退款异常', 'Disputes & gateway refunds')}</span>
            <span className="oc-mono" style={{ marginTop: 2 }}>
              <a href={`/admin/recharges?manualReview=true${IS_DUPLEX && segment !== 'ALL' ? `&segment=${segment}` : ''}`} style={{ color: 'inherit', textDecoration: 'underline' }}>
                {L(`${win.disputeCount} 笔异常`, `${win.disputeCount} exceptions`)}
              </a>
              {disabledDisputeUsers > 0 ? L(` · 禁用 ${disabledDisputeUsers} 人`, ` · ${disabledDisputeUsers} disabled`) : ''}
            </span>
          </div>
        </div>}
      </Panel>
      {!IS_DUPLEX && o?.agentEcosystem ? <div style={{ marginTop: 16 }}><Panel title={L(`代理生态概览（近 ${o.days ?? 30} 天）`, `Agent ecosystem (last ${o.days ?? 30}d)`)}
        desc={L('独立于官方店财务账本统计；代理直收 USDT 资金直达代理收款地址，平台不经手。', 'Tracked separately from the official ledger; direct USDT recharges settle directly to each agent.')}
        action={<div className="ol-row" style={{ gap: 8 }}>
          {shopId === 'OFFICIAL' ? <Button size="sm" variant="ghost" onClick={() => onShopIdChange('ALL')}>{L('切换全部店铺视图', 'View all shops')}</Button> : null}
          <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/admin/shops"><Store size={13} aria-hidden="true" />{L('店铺管理', 'Shops')}</a>
          <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/admin/shop-payments"><CreditCard size={13} aria-hidden="true" />{L('代理收款', 'Payments')}</a>
        </div>}>
        <div className="oc-conn-stats" style={{ marginTop: 0, borderTop: 0 }}>
          <div>
            <b>{o.agentEcosystem.activeShops}</b>
            <span>{L('营业中代理店铺', 'Active agent shops')}</span>
          </div>
          <div>
            <b>{o.agentEcosystem.orders}</b>
            <span>{L('代理店完成订单', 'Agent completed orders')}</span>
          </div>
          <div>
            <b>{usd(o.agentEcosystem.spendPoints)}</b>
            <span>{L('代理店余额消费', 'Agent balance spend')}</span>
          </div>
          <div>
            <b>{usd(o.agentEcosystem.rechargedPoints)}</b>
            <span>{L('代理直收 USDT 充值', 'Agent direct USDT recharges')}</span>
            <span className="oc-mono" style={{ marginTop: 2 }}>{L(`共 ${o.agentEcosystem.rechargeCount} 笔到账`, `${o.agentEcosystem.rechargeCount} credited`)}</span>
          </div>
        </div>
      </Panel></div> : null}
      {IS_DUPLEX && b2b && (
        <div style={{ marginTop: 16 }}><Panel title={L(`B2B 团队财务概览（近 ${range} 天）`, `B2B team finance summary (last ${range} days)`)}
          desc={L('按 PinClode 老板账号（users.auth_kind = PINCLODE）独立核算，与官店零售严格隔离对账', 'Isolated ledger for PinClode boss accounts (users.auth_kind = PINCLODE), cleanly separated from retail')}
          action={<div className="ol-row" style={{ gap: 10 }}>
            <a href="/admin/recharges?segment=B2B">{L('B2B 充值明细', 'B2B recharges')}</a>
            <a href="/admin/teams">{L('团队管控', 'Teams')}</a>
          </div>}>
          <div className="oc-conn-stats" style={{ marginTop: 0, borderTop: 0 }}>
            <div>
              <b>{usd(b2b.recharged)}</b>
              <span>{L('B2B 老板充值实收', 'B2B boss recharged')}</span>
            </div>
            <div>
              <b>{usd(b2b.entitlementSpent)}</b>
              <span>{L('B2B 买档消费', 'B2B entitlement spend')}</span>
              <span className="oc-mono" style={{ marginTop: 2 }}>{L(`${b2b.entitlementOrders} 笔付费买档单`, `${b2b.entitlementOrders} paid orders`)}</span>
            </div>
            <div>
              <b>{usd(b2b.walletBalance)}</b>
              <span>{L('B2B 老板钱包余额（当前）', 'B2B wallet balance (live)')}</span>
            </div>
            <div>
              <b style={b2b.disputed > 0 ? { color: 'var(--ol-bad)' } : undefined}>{usd(b2b.disputed)}</b>
              <span>{L('B2B 拒付 / 退款异常', 'B2B disputes / refunds')}</span>
            </div>
          </div>
        </Panel></div>
      )}
      <div className="oc-grid" style={{ marginTop: 16 }}>
        <Panel span={7} title={L('待处理', 'Pending')} desc={L('按影响程度排序，点击直接定位', 'By impact — click to jump')}>{!o ? <SkeletonRows /> :
          <AlertList items={alerts} empty={<><Seal chars="安" size={52} /><b>{L('没有待办', 'No to-dos')}</b><span>{L('投递和号码都正常。新的事项会第一时间出现在这里。', 'Deliveries and numbers are fine. New items will appear here right away.')}</span></>} />}</Panel>
        <Panel span={5} title={L('号码状态', 'Number status')} desc={L(`共 ${totalNumbers} 个号码`, `${totalNumbers} numbers`)} action={<a href="/admin/numbers">{L('查看', 'View')}</a>}>{!o ? <SkeletonRows /> : <>
          <div className="ol-row" style={{ justifyContent: 'space-between', marginBottom: 14 }}><div className="oc-big" style={{ margin: 0 }}><b>{o.numbers.AVAILABLE ?? 0}</b><span>{L('个可售', 'available')}</span></div>
            {totalNumbers > 0 && <Ring value={leased / totalNumbers * 100} tone="seal" label={L(`租出占比 ${Math.round(leased / totalNumbers * 100)}%`, `${Math.round(leased / totalNumbers * 100)}% leased`)} />}</div>
          <StackBar rows={distribution} /><Legend rows={distribution} /></>}</Panel>
      </div>
      {IS_DUPLEX && <div className="oc-grid"><DuplexSendTrend stats={sending} /></div>}
      <div className="oc-grid">
        <Panel span={8} title={L('经营趋势', 'Business trend')} desc={L(`服务端全量按日聚合，时区 ${o?.tz ?? 'Asia/Shanghai'}`, `Server-side daily totals, ${o?.tz ?? 'Asia/Shanghai'}`)}
          action={<div className="ol-row"><Segmented label={L('指标', 'Metric')} value={metric} onChange={setMetric} options={[
            { value: 'orders', label: L('订单数', 'Orders') },
            { value: 'cashSpent', label: L('余额现金消费', 'Cash spent') },
            { value: 'cashRecharged', label: L('充值实收', 'Cash recharged') },
          ]} />
            <Segmented label={L('时间范围', 'Time range')} value={range} onChange={onRangeChange} options={[{ value: 7, label: L('7 天', '7 d') }, { value: 14, label: L('14 天', '14 d') }, { value: 30, label: L('30 天', '30 d') }]} /></div>}>
          {!o ? <SkeletonRows rows={5} /> : <>
            <div className="oc-chart-stats"><div><b>{isMoneyMetric ? usd(trendTotal) : trendTotal}</b><span>{metric === 'cashRecharged' ? L('充值实收', 'Recharged') : metric === 'cashSpent' ? L('余额现金消费', 'Cash spent') : L('订单数', 'Orders')}</span></div><div><b>{isMoneyMetric ? usd(Math.round(trendTotal / range)) : (trendTotal / range).toFixed(1)}</b><span>{L('日均', 'per day')}</span></div>
              <div><b>{best.value ? best.tip : '—'}</b><span>{L('最多的一天', 'Busiest day')}{best.value ? ` · ${isMoneyMetric ? usd(best.value) : best.value}` : ''}</span></div></div>
            {trendTotal ? <Bars key={`${range}${metric}`} rows={trend} unit={L(' 单', ' orders')} format={isMoneyMetric ? usd : undefined} /> : <Empty icon={ReceiptText} title={L('这段时间还没有数据', 'No data in this period')} />}</>}
        </Panel>
        <Panel span={4} title={L('订单构成', 'Order mix')} desc={L(`近 ${range} 天全部已完成订单类型占比`, `Share of all completed orders in last ${range} days`)}>{!o ? <SkeletonRows /> : <>
          <div className="oc-big"><b>{win.orders}</b><span>{L('笔已完成', 'completed')}</span></div><StackBar rows={kinds} /><Legend rows={kinds} /></>}</Panel>
      </div>
      <Panel title={L('最近订单', 'Recent orders')} desc={L('买家用余额支付的订单', 'Orders buyers paid from their balance')} action={<a href="/admin/orders">{L('全部订单', 'All orders')}</a>} pad={false}>
        {!o ? <div className="oc-panel-body"><SkeletonRows /></div> : o.recentOrders.length ? <OrderTable rows={o.recentOrders} /> : <Empty icon={ReceiptText} title={L('还没有订单', 'No orders yet')} />}</Panel>
    </>}
  </>;
}

function OrderTable({ rows }: { rows: AdminOrder[] }) {
  const ago = useAgo();
  return <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('订单号', 'Order no.')}</th>{!IS_DUPLEX && <th>{L('所属店铺', 'Shop')}</th>}<th>{L('买家', 'Buyer')}</th><th>{L('类型', 'Type')}</th><th>{L('号码', 'Numbers')}</th><th>{L('内容', 'Details')}</th><th>{L('金额', 'Amount')}</th><th>{L('状态', 'Status')}</th><th>{L('时间', 'Time')}</th></tr></thead>
    <tbody>{rows.map(order => { const k = KIND[order.kind]; const s = ORDER_STATUS[order.status]; return <tr key={order.id}>
      <td className="oc-mono">{order.orderNo}</td>{!IS_DUPLEX && <td><ShopBadge shopId={order.shopId} shopName={order.shopName} shopKind={order.shopKind} /></td>}<td>{order.buyer}</td><td><Dot tone={k.tone}>{k.label}</Dot></td><td className="oc-num">{formatPhone(order.number)}</td>
      <td>{order.planDays ? L(`${order.planDays} 天`, `${order.planDays} days`) : order.packSize ? L(`${order.packSize} 条`, `${order.packSize} SMS`) : '—'}</td><td className="oc-num">{usd(order.points)}</td><td><Pill tone={s.tone}>{s.label}</Pill></td>
      <td title={formatTime(order.createdAt)}>{ago(order.createdAt)}</td></tr>; })}</tbody></table></div>;
}

/** Cursor pages from a list endpoint, accumulated with "加载更多". */
function useCursorList<T>(load: (cursor: string | null, signal?: AbortSignal) => Promise<{ items: T[]; nextCursor: string | null }>, deps: unknown[]) {
  const first = useLoad(signal => load(null, signal), deps);
  const [extra, setExtra] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const genRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    genRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setExtra([]);
    setCursor(null);
    setBusy(false);
    setMoreError(null);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    setExtra([]);
    setCursor(first.loading ? null : (first.data?.nextCursor ?? null));
    setMoreError(null);
  }, [first.data, first.loading]);
  const more = async () => {
    if (!cursor || busy || first.loading) return;
    const gen = genRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setMoreError(null);
    try {
      const next = await load(cursor, controller.signal);
      if (controller.signal.aborted || genRef.current !== gen) return;
      setExtra(e => [...e, ...next.items]);
      setCursor(next.nextCursor);
    } catch (failure) {
      if (!controller.signal.aborted && genRef.current === gen) setMoreError(failure);
    } finally {
      if (genRef.current === gen) {
        if (abortRef.current === controller) abortRef.current = null;
        setBusy(false);
      }
    }
  };
  return { ...first, items: first.data ? [...first.data.items, ...extra] : undefined, hasMore: !first.loading && !!cursor, more, busy, moreError };
}
function More({ list }: { list: { hasMore: boolean; busy: boolean; moreError?: unknown; more: () => Promise<void> } }) {
  return <>
    {list.moreError ? <div className="oc-panel-body"><ErrorBox error={list.moreError} onRetry={() => void list.more()} /></div> : null}
    {list.hasMore ? <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={list.busy} onClick={() => void list.more()}>{list.busy ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button></div> : null}
  </>;
}

// ---------------------------------------------------------------- 用户
function Users({ shops }: { shops?: AdminShopItem[] }) {
  return IS_DUPLEX ? <DuplexUsers /> : <OwnlineUsers shops={shops} />;
}

type DuplexUserSegment = 'all' | 'active_lease' | 'zero_sms_lease' | 'trial_unpaid' | 'has_balance' | 'active_7d' | 'has_app' | 'expiring_soon';
type DuplexAccountSegment = 'ALL' | 'RETAIL' | 'TEAM_MEMBER';
type DuplexUserSort = 'last_active' | 'spend' | 'joined' | 'leases' | 'sms';

function DuplexUsers() {
  useTitle(L('用户与 360° 洞察', 'Users & 360° insights'));
  const initial = useQueryParam('search');
  const [term, setTerm] = useState(initial);
  const [search, setSearch] = useState(initial);
  const [accountSegment, setAccountSegment] = useState<DuplexAccountSegment>('ALL');
  const [segment, setSegment] = useState<DuplexUserSegment>('all');
  const [sort, setSort] = useState<DuplexUserSort>('last_active');
  const [includeInternal, setIncludeInternal] = useState(true);
  const [offset, setOffset] = useState(0);
  const [grant, setGrant] = useState<{ id: string; label: string; balance: number; bonusBalance?: number } | null>(null);
  const [statusTarget, setStatusTarget] = useState<{ id: string; label: string; status: string } | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [drawerTick, setDrawerTick] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => { setTerm(initial); setSearch(initial.trim()); setOffset(0); }, [initial]);
  useEffect(() => { const t = window.setTimeout(() => { setSearch(term.trim()); setOffset(0); }, 300); return () => window.clearTimeout(t); }, [term]);
  const limit = 50;
  const users = useLoad(
    signal => api.adminInsightsUsers({
      search: search || undefined,
      segment: segment === 'all' ? (accountSegment === 'ALL' ? 'all' : accountSegment) : segment,
      accountSegment: segment !== 'all' && accountSegment !== 'ALL' ? accountSegment : undefined,
      sort,
      internal: includeInternal ? 'include' : 'exclude',
      tz: 'Asia/Shanghai',
      limit,
      offset,
    }, signal),
    [search, accountSegment, segment, sort, includeInternal, offset],
  );
  const ago = useAgo();
  const data = users.data;
  const items = data?.items ?? [];
  const summary = data?.summary;

  return <>
    <PageHead
      eyebrow={L('经营', 'Business')}
      title={L('用户', 'Users')}
      lead={L('查看用户现金/赠送余额、在租号码、入站收信与出站发信表现；点击任意行打开 360° 收发洞察抽屉。', 'Review cash/bonus balances, leased numbers, inbound and outbound SMS activity; click any row for the 360° drawer.')}
      actions={<Button size="sm" variant="ghost" disabled={users.loading} onClick={users.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>}
    />
    {notice && <div style={{ marginBottom: 14 }}><Notice tone="good">{notice}</Notice></div>}
    <div className="oc-kpis">
      <Kpi label={L('用户总数', 'Total users')} icon={UsersIcon} value={summary?.totalUsers}
        foot={<span>{L(`近 7 天活跃 ${summary?.active7dUsers ?? '—'} 人 · App ${summary?.appUsers ?? '—'} 人`, `${summary?.active7dUsers ?? '—'} active 7d · ${summary?.appUsers ?? '—'} App`)}</span>} />
      <Kpi label={L('余额合计', 'Total balance')} icon={Coins} tone="warn" money value={summary?.totalBalance}
        foot={<span>{L(`累计实充 ${usd(summary?.totalCashRecharged)} · 累计消费 ${usd(summary?.totalSpend)}`, `Recharged ${usd(summary?.totalCashRecharged)} · Spent ${usd(summary?.totalSpend)}`)}</span>} />
      <Kpi label={L('在租号用户', 'Active lease users')} icon={Smartphone} tone="seal" value={summary?.usersWithActiveLease}
        foot={<span>{L(`付费用户 ${summary?.paidUsers ?? '—'} 人`, `${summary?.paidUsers ?? '—'} paid users`)}</span>} />
      <Kpi label={L('当前页发信 / 失败', 'Outbound / Failed (page)')} icon={Send}
        tone={items.some(u => (u.outboundFailed ?? 0) > 0) ? 'warn' : 'info'}
        value={data ? items.reduce((s, u) => s + (u.outboundTotal ?? 0), 0) : undefined}
        foot={<span>{L(`失败 ${items.reduce((s, u) => s + (u.outboundFailed ?? 0), 0)} 条 · 入站 ${items.reduce((s, u) => s + u.smsTotal, 0)} 条`, `${items.reduce((s, u) => s + (u.outboundFailed ?? 0), 0)} failed · ${items.reduce((s, u) => s + u.smsTotal, 0)} inbound`)}</span>} />
    </div>
    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Segmented
          label={L('账号类型', 'Account type')}
          value={accountSegment}
          onChange={v => { setAccountSegment(v); setOffset(0); }}
          options={[
            { value: 'ALL' as DuplexAccountSegment, label: L('全部', 'All') },
            { value: 'RETAIL' as DuplexAccountSegment, label: L('零售买家', 'Retail') },
            { value: 'TEAM_MEMBER' as DuplexAccountSegment, label: L('B2B 员工', 'B2B Member') },
          ]}
        />
        <Chips
          label={L('用户分群', 'Segment')}
          value={segment}
          onChange={v => { setSegment(v); setOffset(0); }}
          items={[
            { value: 'all', label: L('全部', 'All') },
            { value: 'active_lease', label: L('在租中', 'Active lease'), tone: 'seal' },
            { value: 'zero_sms_lease', label: L('有号 0 短信', '0-SMS lease'), tone: 'warn' },
            { value: 'trial_unpaid', label: L('体验号未付费', 'Trial unpaid'), tone: 'info' },
            { value: 'active_7d', label: L('近 7 天活跃', 'Active 7d'), tone: 'ok' },
            { value: 'has_app', label: L('已装 App', 'Has App'), tone: 'info' },
            { value: 'has_balance', label: L('有余额', 'Has balance'), tone: 'warn' },
            { value: 'expiring_soon', label: L('3 天内到期', 'Expiring ≤3d'), tone: 'bad' },
          ]}
        />
        <span className="oc-grow" />
        <label className="ol-row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
          <input type="checkbox" checked={includeInternal} onChange={e => { setIncludeInternal(e.target.checked); setOffset(0); }} />
          {L('含内部/测试号', 'Incl. internal')}
        </label>
        <select className="ol-select" style={{ width: 'auto', minWidth: 128 }} value={sort} onChange={e => { setSort(e.target.value as DuplexUserSort); setOffset(0); }} aria-label={L('排序', 'Sort')}>
          <option value="last_active">{L('按最近活跃', 'Last active')}</option>
          <option value="spend">{L('按消费最高', 'Highest spend')}</option>
          <option value="leases">{L('按在租最多', 'Most leases')}</option>
          <option value="sms">{L('按收短信最多', 'Most SMS')}</option>
          <option value="joined">{L('按注册最新', 'Newest joined')}</option>
        </select>
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索邮箱、昵称或 U 编号', 'Search email, name or U-ID')} />
      </div>
      {users.error ? <div className="oc-panel-body"><ErrorBox error={users.error} onRetry={users.reload} /></div>
        : !data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
          : !items.length ? <Empty icon={UsersIcon} title={L('没有用户', 'No users')} desc={search ? L('换个关键词试试。', 'Try another keyword.') : undefined} />
            : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
              <th>{L('用户', 'User')}</th>
              <th>{L('余额（现金 / 赠送）', 'Balance (Cash / Bonus)')}</th>
              <th>{L('号码', 'Numbers')}</th>
              <th>{L('收信 / 验证码', 'Inbound / Codes')}</th>
              <th>{L('出站发信 / 失败', 'Outbound / Failed')}</th>
              <th>{L('最近活跃', 'Last active')}</th>
              <th />
            </tr></thead><tbody>{items.map(user => {
              const cash = Math.max(0, user.balance - user.bonusBalance);
              const isDisabled = user.accountStatus === 'DISABLED' || user.status === 'DISABLED';
              return <tr key={user.id} data-clickable style={{ cursor: 'pointer' }} onClick={() => setInspectId(user.id)}>
                <td>
                  <div className="ol-row" style={{ flexWrap: 'nowrap' }}>
                    <span className="oc-avatar" style={{ width: 30, height: 30, fontSize: 14 }} aria-hidden="true">{user.displayName.slice(0, 1)}</span>
                    <span>
                      <span className="oc-cell-main">
                        {user.displayName}{' '}
                        {user.isTeamMember
                          ? <Pill tone="seal">{user.teamName ? L(`B2B 员工 (${user.teamName})`, `B2B (${user.teamName})`) : L('B2B 员工', 'B2B Member')}</Pill>
                          : <Pill tone="mute">{L('零售', 'Retail')}</Pill>}{' '}
                        {isDisabled ? <Pill tone="bad">{L('已禁用', 'Disabled')}</Pill> : null}
                        {user.internal ? <Pill tone="warn">{L('内部', 'Internal')}</Pill> : null}
                      </span>
                      <span className="oc-cell-sub oc-mono">{user.publicNo} · {user.email}</span>
                    </span>
                  </div>
                </td>
                <td>
                  <span className="oc-num">{usd(user.balance)}</span>
                  <span className="oc-cell-sub oc-mono">{L(`现 ${usd(cash)} · 赠 ${usd(user.bonusBalance)}`, `Cash ${usd(cash)} · Bonus ${usd(user.bonusBalance)}`)}</span>
                </td>
                <td>
                  {user.activeLeases ? <Pill tone="seal">{user.activeLeases} {L('在租', 'active')}</Pill> : <span className="ol-muted">—</span>}
                  {user.totalLeases > user.activeLeases && <span className="oc-cell-sub">{L(`累计 ${user.totalLeases}`, `${user.totalLeases} total`)}</span>}
                </td>
                <td className="oc-mono">
                  <b>{user.smsTotal}</b> <span className="ol-muted">/ {user.codeTotal}</span>
                </td>
                <td className="oc-mono">
                  <b>{user.outboundTotal ?? 0}</b>
                  {(user.outboundFailed ?? 0) > 0 && <span className="oc-cell-sub" style={{ color: 'var(--ol-bad)' }}>{L(`失败 ${user.outboundFailed}`, `${user.outboundFailed} failed`)}</span>}
                </td>
                <td title={user.lastActiveAt ? formatTime(user.lastActiveAt) : formatTime(user.createdAt)}>
                  {user.lastActiveAt ? ago(user.lastActiveAt) : ago(user.createdAt)}
                  {user.appVersion ? <span className="oc-cell-sub oc-mono">App {user.appVersion}</span> : null}
                </td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                  <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                    <Button size="sm" variant="ghost" onClick={() => setInspectId(user.id)}>{L('360° 洞察', '360°')}</Button>
                    {user.shopId === null && (
                      <Button size="sm" variant="quiet" disabled={isDisabled} title={isDisabled ? L('已禁用账号不能操作余额', 'Cannot adjust balance on disabled user') : undefined} onClick={() => setGrant({ id: user.id, label: `${user.publicNo} ${user.displayName}`, balance: user.balance, bonusBalance: user.bonusBalance })}>
                        <Coins size={13} aria-hidden="true" />{L('余额调整', 'Balance')}
                      </Button>
                    )}
                    <Button size="sm" variant={isDisabled ? 'primary' : 'quiet'} onClick={() => setStatusTarget({ id: user.id, label: `${user.publicNo} ${user.displayName}`, status: isDisabled ? 'DISABLED' : 'ACTIVE' })}>
                      {isDisabled ? <><CheckCircle2 size={13} aria-hidden="true" />{L('解封', 'Enable')}</> : <><Ban size={13} aria-hidden="true" />{L('禁用', 'Disable')}</>}
                    </Button>
                  </div>
                </td>
              </tr>;
            })}</tbody></table></div>}
      {data && data.total > limit && (
        <div className="oc-pager">
          <span className="ol-muted" style={{ fontSize: 13 }}>{L(`第 ${Math.floor(offset / limit) + 1} / ${Math.ceil(data.total / limit)} 页 · 共 ${data.total} 人`, `Page ${Math.floor(offset / limit) + 1} / ${Math.ceil(data.total / limit)} · ${data.total} users`)}</span>
          <div className="ol-row" style={{ gap: 8 }}>
            <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>{L('上一页', 'Previous')}</Button>
            <Button size="sm" variant="ghost" disabled={offset + limit >= data.total} onClick={() => setOffset(offset + limit)}>{L('下一页', 'Next')}</Button>
          </div>
        </div>
      )}
    </section>
    {inspectId && <AdminUserDetailDrawer userId={inspectId} tz="Asia/Shanghai" refreshKey={drawerTick} onClose={() => setInspectId(null)} onGrant={target => setGrant(target)} onToggleStatus={target => setStatusTarget(target)} onChanged={() => { users.reload(); setDrawerTick(v => v + 1); }} />}
    {grant && <GrantModal target={grant} onClose={() => setGrant(null)} onDone={msg => { setGrant(null); setNotice(msg); users.reload(); setDrawerTick(v => v + 1); }} />}
    {statusTarget && <UserStatusModal target={statusTarget} onClose={() => setStatusTarget(null)} onDone={msg => { setStatusTarget(null); setNotice(msg); users.reload(); setDrawerTick(v => v + 1); }} />}
  </>;
}

// ---------------------------------------------------------------- OwnLine 用户（全库指标 + 留存与号码使用率 + 360° 洞察）
type UserSegment = 'all' | 'active_lease' | 'zero_sms_lease' | 'trial_unpaid' | 'has_balance' | 'active_7d' | 'has_app' | 'expiring_soon' | 'disabled';
type UserSort = 'last_active' | 'spend' | 'joined' | 'leases' | 'sms';

function OwnlineUsers({ shops }: { shops?: AdminShopItem[] }) {
  useTitle(L('用户', 'Users'));
  const initial = useQueryParam('search');
  const shopParam = useQueryParam('shopId');
  const [term, setTerm] = useState(initial);
  const [search, setSearch] = useState(initial.trim());
  const [shopId, setShopId] = useState<OwnlineAdminShopFilter>(() => parseShopFilterParam(shopParam, 'ALL'));
  const [segment, setSegment] = useState<UserSegment>('all');
  const [sort, setSort] = useState<UserSort>('last_active');
  const [includeInternal, setIncludeInternal] = useState(false);
  const [page, setPage] = useState(1);
  const [detailTick, setDetailTick] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const pageSize = 50;
  useEffect(() => { setTerm(initial); setSearch(initial.trim()); setPage(1); }, [initial]);
  useEffect(() => { setShopId(parseShopFilterParam(shopParam, 'ALL')); setPage(1); }, [shopParam]);
  useEffect(() => { const t = window.setTimeout(() => { setSearch(term.trim()); setPage(1); }, 300); return () => window.clearTimeout(t); }, [term]);
  const internal = includeInternal ? 'include' as const : 'exclude' as const;
  const users = useLoad(signal => api.adminInsightsUsers({
    search: search || undefined, segment, sort, internal, shopId, tz: 'Asia/Shanghai', limit: pageSize, offset: (page - 1) * pageSize,
  }, signal), [search, segment, sort, internal, shopId, page]);
  const [grant, setGrant] = useState<{ id: string; label: string; balance: number; bonusBalance?: number } | null>(null);
  const [statusTarget, setStatusTarget] = useState<{ id: string; label: string; status: string } | null>(null);
  const [inspectUserId, setInspectUserId] = useState<string | null>(null);
  const ago = useAgo();
  const s = users.data?.summary;
  const items = users.data?.items ?? [];
  const total = users.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const segChips: Array<{ value: UserSegment; label: string; tone?: Tone }> = [
    { value: 'all', label: L('全部', 'All') },
    { value: 'active_lease', label: L('在租中', 'Active lease'), tone: 'seal' },
    { value: 'zero_sms_lease', label: L('有号 0 短信', '0-SMS lease'), tone: 'warn' },
    { value: 'trial_unpaid', label: L('体验号未付费', 'Trial unpaid'), tone: 'info' },
    { value: 'active_7d', label: L('近 7 天活跃', 'Active 7d'), tone: 'ok' },
    { value: 'has_app', label: L('已装 App', 'Has App'), tone: 'info' },
    { value: 'has_balance', label: L('有余额', 'Has balance') },
    { value: 'expiring_soon', label: L('3 天内到期', 'Expiring ≤3d'), tone: 'bad' },
    { value: 'disabled', label: L('已禁用', 'Disabled'), tone: 'bad' },
  ];
  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('用户', 'Users')}
      lead={L('全库用户概览、留存活跃度与号码使用率。支持发放赠送金/扣回调减与禁用/解封账号。点击任意用户打开 360° 洞察。', 'Full-database user metrics, retention & number utilization. Supports bonus grant/clawback and account disable/enable.')}
      actions={<Button size="sm" variant="ghost" disabled={users.loading} onClick={users.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>} />
    {notice && <div style={{ marginBottom: 14 }}><Notice tone="good">{notice}</Notice></div>}
    <div className="oc-kpis">
      <Kpi label={L('总用户（全库）', 'Total users')} icon={UsersIcon} value={s?.totalUsers}
        foot={<span>{s ? L(`近 7 天活跃 ${s.active7dUsers} 人 · 已装 App ${s.appUsers} 人`, `${s.active7dUsers} active 7d · ${s.appUsers} on App`) : '—'}</span>} />
      <Kpi label={L('当前在租用户', 'Active lease users')} icon={Smartphone} tone="seal" value={s?.usersWithActiveLease}
        foot={<span>{s ? L(`历史付费用户 ${s.paidUsers} 人`, `${s.paidUsers} paid users`) : '—'}</span>} />
      <Kpi label={L('全库累计消费', 'Total spend')} icon={Coins} tone="ok" money value={s?.totalSpend}
        foot={<span>{s ? L(`全库实充 ${usd(s.totalCashRecharged)}`, `Recharged ${usd(s.totalCashRecharged)}`) : '—'}</span>} />
      <Kpi label={L('全库余额合计', 'Total balance')} icon={Coins} tone="warn" money value={s?.totalBalance}
        foot={<span>{L('所有用户可用余额（含赠送金）', 'All spendable balances, bonus included')}</span>} />
    </div>
    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips label={L('用户分层', 'Segment')} value={segment} onChange={v => { setSegment(v); setPage(1); }} items={segChips} />
        <span className="oc-grow" />
        <ShopScopeSelect value={shopId} onChange={v => { setShopId(v); setPage(1); }} shops={shops} />
        <label className="ol-row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
          <input type="checkbox" checked={includeInternal} onChange={e => { setIncludeInternal(e.target.checked); setPage(1); }} />
          {L('含内部号', 'Internal')}
        </label>
        <select className="ol-select" style={{ width: 'auto', minWidth: 128 }} value={sort} onChange={e => { setSort(e.target.value as UserSort); setPage(1); }} aria-label={L('排序', 'Sort')}>
          <option value="last_active">{L('按最近活跃', 'Last active')}</option>
          <option value="spend">{L('按消费最高', 'Highest spend')}</option>
          <option value="leases">{L('按在租最多', 'Most leases')}</option>
          <option value="sms">{L('按收短信最多', 'Most SMS')}</option>
          <option value="joined">{L('按注册最新', 'Newest joined')}</option>
        </select>
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索邮箱、昵称或 U 编号', 'Search email, name or U-ID')} />
      </div>
      {users.error ? <div className="oc-panel-body"><ErrorBox error={users.error} onRetry={users.reload} /></div> : !users.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={UsersIcon} title={L('没有符合条件的用户', 'No matching users')} desc={search || segment !== 'all' ? L('换个分层或清空搜索试试。', 'Try another filter or clear search.') : undefined} /> :
        <div className="oc-table-wrap"><table className="ol-table oa-people"><thead><tr>
          <th>{L('用户', 'User')}</th><th>{L('端别 / 来源', 'Client / Source')}</th>
          <th>{L('留存与活跃', 'Retention & activity')}</th><th>{L('号码使用率', 'Number usage')}</th>
          <th style={{ textAlign: 'right' }}>{L('实充 / 消费 / 余额', 'Top-up / Spend / Bal')}</th>
          <th />
        </tr></thead>
          <tbody>{items.map(user => {
            const utilPct = user.totalLeases ? Math.round(user.usedLeases / user.totalLeases * 100) : null;
            const isDisabled = user.accountStatus === 'DISABLED' || user.status === 'DISABLED';
            return <tr key={user.id} className="oa-person" onClick={() => setInspectUserId(user.id)} style={{ cursor: 'pointer' }}>
              <td>
                <div className="ol-row" style={{ flexWrap: 'nowrap' }}>
                  <span className="oc-avatar" style={{ width: 30, height: 30, fontSize: 14 }} aria-hidden="true">{user.displayName.slice(0, 1)}</span>
                  <span>
                    <span className="oc-cell-main">{user.displayName} <small className="ol-muted oc-mono">{user.publicNo}</small>{isDisabled ? <span style={{ marginLeft: 6 }}><Pill tone="bad">{L('已禁用', 'Disabled')}</Pill></span> : null}{user.internal ? <span style={{ marginLeft: 6 }}><Pill tone="warn">{L('内部', 'Int')}</Pill></span> : null}</span>
                    <span className="oc-cell-sub">{user.email}</span>
                  </span>
                </div>
              </td>
              <td style={{ fontSize: 12 }}>
                <div className="ol-row" style={{ gap: 4, flexWrap: 'wrap' }}>
                  <ShopBadge shopId={user.shopId} shopName={user.shopName} shopKind={user.shopId ? 'AGENT' : 'OFFICIAL'} />
                  {user.channels === 'both' ? <Pill tone="ok">Web+App</Pill>
                    : user.channels === 'app' ? <Pill tone="info">App</Pill>
                      : user.channels === 'web' ? <Pill tone="mute">Web</Pill>
                        : null}
                  {user.appVersion ? <span className="oc-mono ol-muted">{user.appVersion}</span> : null}
                  {user.notifyOn === false ? <Pill tone="warn">{L('通知关', 'No notify')}</Pill> : null}
                </div>
                <span className="oc-cell-sub oc-mono">{user.source ?? '—'}</span>
              </td>
              <td style={{ fontSize: 12 }}>
                <span className="oc-cell-main oc-mono">
                  {user.activeDays30d ? L(`30 天活跃 ${user.activeDays30d} 天`, `${user.activeDays30d}d / 30d`) : <span className="ol-muted">{L('30 天无活跃', 'Inactive 30d')}</span>}
                  {user.activeDays7d > 0 ? <span className="ol-muted"> · {L(`7 天 ${user.activeDays7d} 天`, `${user.activeDays7d}d/7d`)}</span> : null}
                </span>
                <span className="oc-cell-sub" title={user.lastActiveAt ? formatTime(user.lastActiveAt) : undefined}>
                  {user.lastActiveAt ? L(`最近 ${ago(user.lastActiveAt)}`, `Last ${ago(user.lastActiveAt)}`) : L('未记录活跃', 'No activity')} · {L('注册', 'Joined')} {user.createdAt.slice(0, 10)}
                </span>
              </td>
              <td style={{ fontSize: 12, minWidth: 150 }}>
                {user.totalLeases > 0 ? <>
                  <div className="ol-row" style={{ justifyContent: 'space-between', gap: 8 }}>
                    <span className="oc-mono"><b>{utilPct}%</b> ({user.usedLeases}/{user.totalLeases})</span>
                    <span className="ol-muted oc-mono">{L(`在租 ${user.activeLeases}`, `${user.activeLeases} act`)}</span>
                  </div>
                  <Track value={utilPct ?? 0} tone={(utilPct ?? 0) >= 60 ? 'ok' : (utilPct ?? 0) > 0 ? 'warn' : 'bad'} />
                  <span className="oc-cell-sub oc-mono">{L(`短信 ${user.smsTotal} · 验证码 ${user.codeTotal} · 续费 ${user.renewals}`, `${user.smsTotal} SMS · ${user.codeTotal} codes · ${user.renewals} ren`)}</span>
                </> : <span className="ol-muted">{user.otpOrders > 0 ? L(`仅 OTP ${user.otpOrders} 单`, `OTP only (${user.otpOrders})`) : '—'}</span>}
              </td>
              <td className="oc-mono" style={{ textAlign: 'right', fontSize: 12.5 }}>
                <div><b>{usd(user.cashRecharged)}</b> <span className="ol-muted">/ {usd(user.totalSpend)}</span></div>
                <div className="oc-cell-sub">{L('余', 'Bal')} {usd(user.balance)}</div>
              </td>
              <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                  <Button size="sm" variant="ghost" onClick={() => setInspectUserId(user.id)}>{L('360° 洞察', '360°')}</Button>
                  {user.shopId === null ? <Button size="sm" variant="ghost" disabled={isDisabled} title={isDisabled ? L('账号已禁用，不能操作赠送金', 'Disabled account') : undefined} onClick={() => setGrant({ id: user.id, label: `${user.publicNo} ${user.displayName}`, balance: user.balance, bonusBalance: user.bonusBalance })}><Coins size={13} aria-hidden="true" />{L('赠送金/调减', 'Bonus/adj')}</Button> : null}
                  <Button size="sm" variant={isDisabled ? 'primary' : 'quiet'} onClick={() => setStatusTarget({ id: user.id, label: `${user.publicNo} ${user.displayName}`, status: isDisabled ? 'DISABLED' : 'ACTIVE' })}>
                    {isDisabled ? <><UserCheck size={13} aria-hidden="true" />{L('解封', 'Enable')}</> : <><UserX size={13} aria-hidden="true" />{L('禁用', 'Disable')}</>}
                  </Button>
                </div>
              </td>
            </tr>;
          })}</tbody></table></div>}
      <Pager page={page} pages={totalPages} total={total} unit={L('位用户', 'users')} onPage={setPage} />
    </section>
    {inspectUserId ? <AdminUserDetailDrawer userId={inspectUserId} tz="Asia/Shanghai" refreshKey={detailTick} onClose={() => setInspectUserId(null)} onGrant={target => setGrant(target)} onToggleStatus={target => setStatusTarget(target)} /> : null}
    {grant && <GrantModal target={grant} onClose={() => setGrant(null)} onDone={msg => { setGrant(null); setNotice(msg); users.reload(); setDetailTick(v => v + 1); }} />}
    {statusTarget && <UserStatusModal target={statusTarget} onClose={() => setStatusTarget(null)} onDone={msg => { setStatusTarget(null); setNotice(msg); users.reload(); setDetailTick(v => v + 1); }} />}
  </>;
}

function GrantModal({ target, onClose, onDone }: { target: { id: string; label: string; balance: number; bonusBalance?: number }; onClose: () => void; onDone: (msg: string) => void }) {
  const [mode, setMode] = useState<'grant' | 'clawback'>('grant');
  const [amount, setAmount] = useState('5.00');
  const absPoints = centsFromInput(amount) ?? 0;
  const signedPoints = mode === 'clawback' ? -absPoints : absPoints;
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const grantKey = useMemo(() => idempotencyKey(), [target.id, signedPoints, reason]);
  const exceedBalance = mode === 'clawback' && absPoints > target.balance;
  const valid = absPoints >= 1 && absPoints <= 100000 && !exceedBalance && reason.trim().length >= 3;
  const submit = async () => {
    setState({ busy: true });
    try {
      const res = await api.grantPoints(target.id, signedPoints, reason.trim(), grantKey);
      onDone(mode === 'clawback'
        ? L(`已从 ${target.label} 扣回调减 ${usd(absPoints)}，新余额 ${usd(res.balance)}。`, `Clawed back ${usd(absPoints)} from ${target.label}; new balance ${usd(res.balance)}.`)
        : L(`已给 ${target.label} 发放 ${usd(absPoints)} 赠送金，新余额 ${usd(res.balance)}。`, `Granted ${usd(absPoints)} bonus to ${target.label}; new balance ${usd(res.balance)}.`));
    } catch (error) { setState({ busy: false, error }); }
  };
  return <Modal title={mode === 'clawback' ? L('扣回 / 调减余额', 'Clawback / deduct balance') : L('发放赠送金', 'Grant bonus')} desc={target.label} seal={mode === 'clawback' ? '扣' : '赠'} onClose={onClose}
    footer={<><Button variant="ghost" onClick={confirm ? () => setConfirm(false) : onClose}>{confirm ? L('返回修改', 'Back') : L('取消', 'Cancel')}</Button>
      {confirm ? <Button variant={mode === 'clawback' ? 'danger' : 'primary'} disabled={state.busy} onClick={() => void submit()}>{state.busy ? L('处理中…', 'Working…') : mode === 'clawback' ? L('确认扣回', 'Confirm clawback') : L('确认发放', 'Confirm grant')}</Button>
        : <Button variant={mode === 'clawback' ? 'danger' : 'primary'} disabled={!valid} onClick={() => setConfirm(true)}>{L('下一步', 'Next')}</Button>}</>}>
    {confirm ? <div className="ol-stack"><div className="ol-row" style={{ justifyContent: 'center', gap: 18 }}><Seal chars={mode === 'clawback' ? '扣回' : '发放'} size={64} stamp /><div><p className="ol-muted">{target.label}</p>
      <p className="oc-num" style={{ fontSize: 28 }}>{usd(target.balance)} → {usd(target.balance + signedPoints)}</p></div></div>
      {mode === 'clawback'
        ? <Notice tone="bad">{L(<>将从 {target.label} 余额中扣回 {usd(absPoints)}（通过不可篡改补偿账本分录记账，原因记入审计）。</>, <>Deduct {usd(absPoints)} from {target.label} via an immutable compensating ledger entry (reason audited).</>)}</Notice>
        : <Notice tone="warn">{L(<>将给 {target.label} 发放 {usd(absPoints)} 赠送金（只能消费，不能提现，消费时先扣）。买家看到的说明是“官方发放”，原因只记入审计。</>, <>Grant {usd(absPoints)} bonus to {target.label} (spend-only, spent first, not withdrawable). The buyer sees "Issued officially"; the reason is only kept in the audit log.</>)}</Notice>}
    </div> : <div className="ol-stack">
      <Chips label={L('操作方向', 'Mode')} value={mode} onChange={v => { setMode(v); setState({ busy: false }); }} items={[
        { value: 'grant', label: L('发放赠送金 (+)', 'Grant bonus (+)'), tone: 'ok' },
        { value: 'clawback', label: L('扣回 / 调减 (-)', 'Clawback / deduct (-)'), tone: 'bad' },
      ]} />
      <Notice>{L('当前可用余额', 'Current balance')}: <b>{usd(target.balance)}</b>{target.bonusBalance !== undefined ? L(`（其中赠送金 ${usd(target.bonusBalance)}）`, ` (bonus ${usd(target.bonusBalance)})`) : ''}</Notice>
      <Field label={mode === 'clawback' ? L('扣回金额（美元，最多 $1,000）', 'Clawback amount (USD, up to $1,000)') : L('赠送金额（美元，最多 $1,000）', 'Amount (USD, up to $1,000)')}>
        <input className="ol-input" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} />
      </Field>
      <div className="oc-area-pick">{[100, 500, 1000, 2000].map(v => <button key={v} type="button" className="oc-chip" aria-pressed={absPoints === v} onClick={() => setAmount(dollarsForInput(v))}>{usd(v)}</button>)}</div>
      {exceedBalance && <Notice tone="bad">{L('扣回金额不能超过当前可用余额。', 'Clawback amount cannot exceed the current balance.')}</Notice>}
      <Field label={L('原因 *（至少 3 个字，记入审计）', 'Reason * (min 3 chars, audited)')}><input className="ol-input" value={reason} onChange={event => setReason(event.target.value)} placeholder={mode === 'clawback' ? L('例如：误发赠送金撤销 / 争议调账', 'e.g. reverse erroneous grant / dispute adjustment') : L('例如：内测体验', 'e.g. beta trial')} /></Field>
    </div>}
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

function UserStatusModal({ target, onClose, onDone }: { target: { id: string; label: string; status: string }; onClose: () => void; onDone: (msg: string) => void }) {
  const isDisabling = target.status !== 'DISABLED';
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async () => {
    if (busy || reason.trim().length < 3) return;
    setBusy(true); setError(null);
    try {
      const nextStatus = isDisabling ? 'DISABLED' : 'ACTIVE';
      const res = await api.setAdminUserStatus(target.id, { status: nextStatus, reason: reason.trim() });
      onDone(isDisabling
        ? L(`已禁用账号 ${target.label}（吊销 ${res.sessionsRevoked} 个活跃会话）。`, `Disabled ${target.label} (${res.sessionsRevoked} active sessions revoked).`)
        : L(`已解封账号 ${target.label}。`, `Re-enabled ${target.label}.`));
    } catch (failure) { setError(failure); setBusy(false); }
  };
  return <Modal title={isDisabling ? L(`禁用账号 ${target.label}`, `Disable ${target.label}`) : L(`解封账号 ${target.label}`, `Re-enable ${target.label}`)}
    desc={isDisabling ? L('禁用后立即踢出登录会话并禁止登录/下单/赠送金', 'Revokes active sessions and blocks sign-in, ordering and bonus grants') : L('恢复正常登录与使用权限', 'Restores normal sign-in and account access')}
    seal={isDisabling ? '禁' : '启'} onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button variant={isDisabling ? 'danger' : 'primary'} disabled={busy || reason.trim().length < 3} onClick={() => void submit()}>
        {busy ? L('提交中…', 'Submitting…') : isDisabling ? L('确认禁用', 'Confirm disable') : L('确认解封', 'Confirm enable')}
      </Button></>}>
    <div className="ol-stack">
      <Notice tone={isDisabling ? 'bad' : 'info'}>{isDisabling
        ? L('禁用后该用户所有活跃 Web/App 会话将立即失效，且无法登录或操作余额。操作会写入审计日志。', 'All active Web/App sessions for this user are revoked immediately. Audited.')
        : L('解封后用户可重新登录（常用于拒付争议核销后的误伤恢复）。操作会写入审计日志。', 'Restores account access (e.g. after resolving a false-positive chargeback). Audited.')}</Notice>
      <Field label={L('原因 *（至少 3 个字，记入审计）', 'Reason * (min 3 chars, audited)')}>
        <textarea className="ol-textarea" rows={2} maxLength={500} value={reason} placeholder={isDisabling ? L('例如：涉嫌滥用 / 拒付风控', 'e.g. abuse / chargeback risk') : L('例如：拒付争议已核销，恢复账号', 'e.g. dispute cleared, restoring account')} onChange={e => setReason(e.target.value)} />
      </Field>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  </Modal>;
}

// ---------------------------------------------------------------- 号码
type AdminNumberFilter = OwnlineNumberStatus | 'ISSUE' | 'UPSTREAM_ISSUE' | '';
type AdminLeaseSourceFilter = 'ALL' | 'PURCHASE' | 'TEAM_ASSIGN';
function adminUpstreamBadges(item: OwnlineAdminNumber) {
  const badges: ReactNode[] = [];
  if (item.sourceMissing || item.upstreamHealth === 'MISSING') badges.push(<Pill key="missing" tone="bad">{L('上游已丢失', 'Missing upstream')}</Pill>);
  else if (item.upstreamHealth === 'OFFLINE' || (item.resourceStatus && item.resourceStatus !== 'ONLINE' && item.resourceStatus !== 'LOCAL')) badges.push(<Pill key="offline" tone="bad">{L('上游离线', 'Offline upstream')}</Pill>);
  else if (item.upstreamHealth === 'EXPIRED') badges.push(<Pill key="expired" tone="warn">{L('上游过期', 'Expired upstream')}</Pill>);
  if (item.upstreamHealth === 'CONFLICT' || (item.openIssueCount ?? 0) > 0) badges.push(<Pill key="conflict" tone="bad">{L('漂移/冲突', 'Drift/conflict')}{(item.openIssueCount ?? 0) > 1 ? ` ×${item.openIssueCount}` : ''}</Pill>);
  if (item.manualHold) badges.push(<Pill key="hold" tone="warn">{L('紧急锁定', 'Manual hold')}</Pill>);
  return badges;
}

function Numbers({ counts, overviewShopId, overviewSegment = 'ALL', shops, onMutate }: {
  counts?: Partial<Record<OwnlineNumberStatus, number>>;
  overviewShopId: OwnlineAdminShopFilter;
  overviewSegment?: OwnlineAdminOverviewSegment;
  shops?: AdminShopItem[];
  onMutate: () => void;
}) {
  useTitle(L('号码', 'Numbers'));
  const statusParam = useQueryParam('status');
  const upstreamParam = useQueryParam('upstreamHealth');
  const shopParam = useQueryParam('shopId');
  const searchParam = useQueryParam('search');
  const initialFilter: AdminNumberFilter = upstreamParam === 'ISSUE' ? 'ISSUE' : ((statusParam as AdminNumberFilter) || '');
  const [filter, setFilter] = useState<AdminNumberFilter>(initialFilter);
  const [shopId, setShopId] = useState<OwnlineAdminShopFilter>(() => parseShopFilterParam(shopParam, 'ALL'));
  const [leaseSource, setLeaseSource] = useState<AdminLeaseSourceFilter>('ALL');
  const [term, setTerm] = useState(searchParam);
  const [search, setSearch] = useState(searchParam.replace(/[^\d+]/g, ''));
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => { setFilter(upstreamParam === 'ISSUE' ? 'ISSUE' : ((statusParam as AdminNumberFilter) || '')); }, [statusParam, upstreamParam]);
  useEffect(() => { setShopId(parseShopFilterParam(shopParam, 'ALL')); }, [shopParam]);
  useEffect(() => { setTerm(searchParam); setSearch(searchParam.replace(/[^\d+]/g, '')); }, [searchParam]);
  useEffect(() => { const t = window.setTimeout(() => setSearch(term.replace(/[^\d+]/g, '')), 300); return () => window.clearTimeout(t); }, [term]);
  const isIssueFilter = filter === 'ISSUE' || filter === 'UPSTREAM_ISSUE';
  const numbers = useCursorList((cursor, signal) => api.adminNumbers({
    status: filter && !isIssueFilter ? filter : undefined,
    upstreamHealth: isIssueFilter ? 'ISSUE' : undefined,
    shopId: IS_DUPLEX ? undefined : shopId,
    leaseSource: IS_DUPLEX && leaseSource !== 'ALL' ? leaseSource : undefined,
    search,
    cursor,
  }, signal), [filter, shopId, leaseSource, search]);
  const [relist, setRelist] = useState<OwnlineAdminNumber | null>(null);
  const [holdTarget, setHoldTarget] = useState<OwnlineAdminNumber | null>(null);
  const [terminateTarget, setTerminateTarget] = useState<OwnlineAdminNumber | null>(null);
  const [swapTarget, setSwapTarget] = useState<OwnlineAdminNumber | null>(null);
  const [rehomeTarget, setRehomeTarget] = useState<OwnlineAdminNumber | null>(null);
  const [voiceTarget, setVoiceTarget] = useState<OwnlineAdminNumber | null>(null);
  const scopedCounts = IS_DUPLEX ? (overviewSegment === 'ALL' && leaseSource === 'ALL' ? counts : undefined) : (shopId === overviewShopId ? counts : undefined);
  const total = scopedCounts ? Object.values(scopedCounts).reduce((s, v) => s + (v ?? 0), 0) : undefined;
  const chips: Array<{ value: AdminNumberFilter; label: string; tone?: Tone; count?: number }> = [
    { value: '', label: L('全部', 'All'), count: total },
    ...(Object.keys(STATUS) as OwnlineNumberStatus[]).map(s => ({ value: s as AdminNumberFilter, label: STATUS[s].label, tone: STATUS[s].tone, count: scopedCounts ? (scopedCounts[s] ?? 0) : undefined })),
    { value: 'ISSUE', label: L('上游异常', 'Upstream issues'), tone: 'bad' },
  ];
  const items = numbers.items ?? [];
  const afterAction = (msg: string) => {
    setNotice(msg);
    numbers.reload();
    onMutate();
  };
  return <>
    <PageHead eyebrow={L('资源', 'Resources')} title={L('号码', 'Numbers')} lead={IS_DUPLEX
      ? L('管理所有号码的上游健康状态、紧急锁定、故障强退退款、免费换号、跨账号迁移（Re-Home）、SIP 语音吊销与冷却期后重新上架。', 'Manage upstream health, emergency manual hold, incident terminate & refund, $0 replacement swap, cross-account re-home, SIP revocation and post-cooldown relisting.')
      : L('所有店铺连接上的号码。支持查看上游健康状态、紧急锁定/下架、活跃租约强退退费/免费换号、跨账号迁移与冷却后重新上架。', 'Numbers across all shop connections with upstream drift visibility, manual hold, active lease termination/swap, cross-account re-home, and relisting.')}
      actions={<Button variant="ghost" disabled={!items.length} onClick={() => exportCsv(IS_DUPLEX ? 'noonping-admin-numbers.csv' : 'ownline-admin-numbers.csv', [[L('号码', 'Numbers'), L('区号', 'Area code'), L('状态', 'Status'), L('上游健康', 'Upstream health'), L('紧急锁定', 'Manual hold'), L('店铺', 'Shops'), L('号主', 'Owner'), L('到期', 'Expires'), L('释放时间', 'Released'), L('可重新上架', 'Relist from')], ...items.map(n => [n.number, n.area, STATUS[n.status].label, n.upstreamHealth ?? (n.sourceMissing ? 'MISSING' : 'HEALTHY'), n.manualHold ? 'Y' : 'N', n.shop, n.owner ? `${n.owner.publicNo} ${n.owner.displayName}` : '', n.leaseExpiresAt, n.releasedAt, n.relistAvailableAt])])}><Download size={15} aria-hidden="true" />{L('导出', 'Export')}</Button>} />
    {notice && <div style={{ marginBottom: 14 }}><Notice tone="good">{notice}</Notice></div>}
    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips label={L('按状态筛选', 'Filter by status')} items={chips} value={isIssueFilter ? 'ISSUE' : filter} onChange={setFilter} />
        {IS_DUPLEX && <Chips
          label={L('按租约来源筛选', 'Filter by lease source')}
          value={leaseSource}
          onChange={setLeaseSource}
          items={[
            { value: 'ALL' as AdminLeaseSourceFilter, label: L('全部', 'All') },
            { value: 'PURCHASE' as AdminLeaseSourceFilter, label: L('零售', 'Retail'), tone: 'info' },
            { value: 'TEAM_ASSIGN' as AdminLeaseSourceFilter, label: L('B2B 团队', 'B2B Team'), tone: 'seal' },
          ]}
        />}
        <span className="oc-grow" />
        {!IS_DUPLEX && <ShopScopeSelect value={shopId} onChange={setShopId} shops={shops} />}
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索号码', 'Search numbers')} />
      </div>
      {numbers.error ? <div className="oc-panel-body"><ErrorBox error={numbers.error} onRetry={numbers.reload} /></div> : !numbers.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={Smartphone} title={L('没有号码', 'No numbers')} desc={L('换个状态或清空搜索。', 'Try another status or clear the search.')} /> :
        <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('号码', 'Numbers')}</th><th>{IS_DUPLEX ? L('状态 / 上游 / SIP', 'Status / Upstream / SIP') : L('状态 / 上游健康', 'Status / Upstream')}</th><th>{L('店铺', 'Shops')}</th><th>{L('号主', 'Owner')}</th><th>{L('到期', 'Expires')}</th><th>{L('冷却期', 'Cooldown')}</th><th style={{ textAlign: 'right' }}>{L('操作', 'Actions')}</th></tr></thead>
          <tbody>{items.map(item => {
            const upstreamBadges = adminUpstreamBadges(item);
            const hasActiveLease = item.status === 'LEASED' || item.status === 'HELD';
            const isIdle = !hasActiveLease && item.status !== 'LOCKED';
            return <tr key={item.id}>
              <td><span className="oc-num">{formatPhone(item.number)}</span><span className="oc-cell-sub">{L('区号', 'Area code')} {item.area ?? '—'}{item.capabilityTier ? ` · ${item.capabilityTier}` : ''}{item.pcExpiresAt ? ` · PC ${item.pcExpiresAt.slice(0, 10)}` : ''}</span></td>
              <td>
                <div className="ol-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <Dot tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Dot>
                  {IS_DUPLEX && item.leaseSource && (
                    <Pill tone={item.leaseSource === 'TEAM_ASSIGN' ? 'seal' : 'mute'}>
                      {item.leaseSource === 'TEAM_ASSIGN' ? L('B2B 团队', 'B2B Team') : L('零售', 'Retail')}
                    </Pill>
                  )}
                  {upstreamBadges}
                  {IS_DUPLEX && item.sipRevokePending && <Pill tone="warn">{L('SIP 待吊销', 'SIP pending')}</Pill>}
                  {IS_DUPLEX && !item.sipRevokePending && item.sipRevokedAt && <Pill tone="mute">{L('SIP 已吊销', 'SIP revoked')}</Pill>}
                </div>
                {item.holdReason && <span className="oc-cell-sub">{L('锁定原因', 'Hold')}: {item.holdReason}</span>}
              </td>
              <td>
                {IS_DUPLEX ? (item.shop ?? '—') : item.shop ? (
                  <ShopBadge shopId={item.shopId} shopName={item.shop} shopKind={item.shopKind} shopStatus={item.shopStatus} />
                ) : <span className="ol-muted">{L('未绑店铺', 'Unassigned')}</span>}
              </td>
              <td>{item.owner ? <><span className="oc-cell-main" style={{ fontWeight: 500 }}>{item.owner.displayName}</span><span className="oc-cell-sub oc-mono">{item.owner.publicNo}</span></> : <span className="ol-muted">—</span>}</td>
              <td>{formatTime(item.leaseExpiresAt)}</td>
              <td style={{ minWidth: 130 }}>{item.status === 'PENDING' ? <Cooldown released={item.releasedAt} until={item.relistAvailableAt} /> : <span className="ol-muted">—</span>}</td>
              <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
                  {!IS_DUPLEX && <a className="ol-btn ol-btn-quiet ol-btn-sm" href={`/admin/sms?search=${encodeURIComponent(item.number.replace(/\D/g, ''))}`} title={L('查看该号码的历史短信', 'View SMS history for this number')}>
                    <Mail size={13} aria-hidden="true" />{L('短信', 'SMS')}
                  </a>}
                  <Button size="sm" variant={item.manualHold ? 'primary' : 'ghost'} onClick={() => setHoldTarget(item)}>
                    {item.manualHold ? <><Unlock size={13} aria-hidden="true" />{L('解锁', 'Unhold')}</> : <><Lock size={13} aria-hidden="true" />{L('紧急锁定', 'Hold')}</>}
                  </Button>
                  {hasActiveLease && <>
                    <Button size="sm" variant="ghost" onClick={() => setSwapTarget(item)}><ArrowLeftRight size={13} aria-hidden="true" />{L('免费换号', 'Swap')}</Button>
                    <Button size="sm" variant="danger" onClick={() => setTerminateTarget(item)}><Trash2 size={13} aria-hidden="true" />{L('强退并退费', 'Terminate & refund')}</Button>
                  </>}
                  {isIdle && <Button size="sm" variant="quiet" onClick={() => setRehomeTarget(item)}><MoveRight size={13} aria-hidden="true" />{L('跨账号迁移', 'Re-home')}</Button>}
                  {item.status === 'PENDING' && <Button size="sm" variant="ghost" onClick={() => setRelist(item)}><RotateCcw size={13} aria-hidden="true" />{L('重新上架', 'Relist')}</Button>}
                  {IS_DUPLEX && <Button size="sm" variant="quiet" onClick={() => setVoiceTarget(item)}><Phone size={12} aria-hidden="true" />SIP</Button>}
                </div>
              </td>
            </tr>;
          })}</tbody></table></div>}
      <More list={numbers} />
    </section>
    {relist && <RelistModal item={relist} onClose={() => setRelist(null)} onDone={() => { const phone = formatPhone(relist.number); setRelist(null); afterAction(L(`已重新上架 ${phone}。`, `Relisted ${phone}.`)); }} />}
    {holdTarget && <HoldNumberModal item={holdTarget} onClose={() => setHoldTarget(null)} onDone={() => { const phone = formatPhone(holdTarget.number); const wasHeld = Boolean(holdTarget.manualHold); setHoldTarget(null); afterAction(wasHeld ? L(`已解除 ${phone} 的紧急锁定。`, `Removed manual hold on ${phone}.`) : L(`已紧急锁定并下架 ${phone}。`, `Placed manual hold and delisted ${phone}.`)); }} />}
    {terminateTarget && <TerminateRefundModal item={terminateTarget} onClose={() => setTerminateTarget(null)} onDone={res => { const phone = formatPhone(terminateTarget.number); setTerminateTarget(null); afterAction(L(`已强退 ${phone} 的租约（${res.refundMode}，退费 ${usd(res.refundedPoints)}${res.sipRevoked ? ' · SIP 已吊销' : ''}）。`, `Terminated lease on ${phone} (${res.refundMode}, refunded ${usd(res.refundedPoints)}${res.sipRevoked ? ' · SIP revoked' : ''}).`)); }} />}
    {swapTarget && <SwapNumberModal item={swapTarget} onClose={() => setSwapTarget(null)} onDone={res => { const oldPhone = formatPhone(swapTarget.number); setSwapTarget(null); afterAction(L(`已将 ${oldPhone} 的租约免费换号至 ${formatPhone(res.newNumber)}${res.migratedForwardTargets ? `（迁移 ${res.migratedForwardTargets} 个转发规则）` : ''}。`, `Swapped lease from ${oldPhone} to ${formatPhone(res.newNumber)}${res.migratedForwardTargets ? ` (${res.migratedForwardTargets} forwarding target(s) migrated)` : ''}.`)); }} />}
    {rehomeTarget && <RehomeNumberModal item={rehomeTarget} onClose={() => setRehomeTarget(null)} onDone={res => { const phone = formatPhone(rehomeTarget.number); setRehomeTarget(null); afterAction(L(`已将 ${phone} 跨账号迁移至目标连接${res.resolvedConflicts ? `（清理冲突告警 ${res.resolvedConflicts} 条）` : ''}。`, `Re-homed ${phone} to target connection${res.resolvedConflicts ? ` (${res.resolvedConflicts} conflict issue(s) resolved)` : ''}.`)); }} />}
    {voiceTarget && <VoiceNumberModal numberId={voiceTarget.id} phoneNumber={voiceTarget.number} leaseId={voiceTarget.leaseId ?? undefined} onClose={() => setVoiceTarget(null)} onDone={() => { numbers.reload(); onMutate(); }} />}
  </>;
}

function Cooldown({ released, until }: { released: string | null; until: string | null }) {
  if (!until) return <span className="ol-muted">—</span>;
  const end = new Date(until).getTime();
  const start = released ? new Date(released).getTime() : end - 30 * DAY;
  const ratio = Math.min(1, Math.max(0, (Date.now() - start) / Math.max(1, end - start)));
  const left = Math.ceil((end - Date.now()) / DAY);
  return <div title={L(`冷却期到 ${formatTime(until)}`, `Cooldown ends ${formatTime(until)}`)} style={{ display: 'grid', gap: 4 }}><span style={{ fontSize: 12.5 }}>{left > 0 ? L(`还差 ${left} 天`, `${left} d to go`) : <b style={{ color: 'var(--ol-good)' }}>{L('可以重新上架', 'Ready to relist')}</b>}</span><Track value={ratio * 100} tone={left > 0 ? 'warn' : 'ok'} /></div>;
}

function RelistModal({ item, onClose, onDone }: { item: OwnlineAdminNumber; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const early = item.relistAvailableAt ? new Date(item.relistAvailableAt).getTime() > Date.now() : false;
  const upstreamBroken = Boolean(item.sourceMissing || (item.upstreamHealth && item.upstreamHealth !== 'HEALTHY'));
  const submit = async () => { setState({ busy: true }); try { await api.relist(item.id, reason.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={L(`重新上架 ${formatPhone(item.number)}`, `Relist ${formatPhone(item.number)}`)} desc={L('号码会重新出现在可选列表里', 'The number will reappear in the public list')} seal="复" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button disabled={state.busy || early || upstreamBroken || reason.trim().length < 3} onClick={() => void submit()}>{L('重新上架', 'Relist')}</Button></>}>
    <Cooldown released={item.releasedAt} until={item.relistAvailableAt} />
    <p>{L('上一任号主的短信不会给新号主看。', 'The new owner never sees the previous owner\'s messages.')}</p>
    {upstreamBroken && <Notice tone="bad">{L('该号码当前在上游异常（已丢失/离线/过期），无法重新上架。', 'This number has an upstream drift issue and cannot be relisted.')}</Notice>}
    {early && <Notice tone="warn">{L(<>冷却期到 {formatTime(item.relistAvailableAt)} 才结束，现在提交会被拒绝。</>, <>The cooldown ends {formatTime(item.relistAvailableAt)}; submitting now will be rejected.</>)}</Notice>}
    <Field label={L('原因（只记入审计）', 'Reason (audit log only)')}><textarea className="ol-textarea" rows={2} value={reason} placeholder={L('至少 3 个字', 'At least 3 characters')} onChange={event => setReason(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

function HoldNumberModal({ item, onClose, onDone }: { item: OwnlineAdminNumber; onClose: () => void; onDone: () => void }) {
  const nextHold = !item.manualHold;
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async () => {
    if (busy || reason.trim().length < 3) return;
    setBusy(true); setError(null);
    try { await api.holdNumber(item.id, nextHold, reason.trim()); onDone(); }
    catch (failure) { setError(failure); setBusy(false); }
  };
  return <Modal title={nextHold ? L(`紧急锁定 / 下架 ${formatPhone(item.number)}`, `Manual hold ${formatPhone(item.number)}`) : L(`解除锁定 ${formatPhone(item.number)}`, `Remove hold on ${formatPhone(item.number)}`)}
    desc={nextHold ? L('锁定后自动下架且禁止任何新租号 / 接码', 'Delists immediately and blocks all new leases/OTP') : L('恢复号码正常可调度状态', 'Removes the manual hold flag')}
    seal={nextHold ? '锁' : '解'} onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button variant={nextHold ? 'danger' : 'primary'} disabled={busy || reason.trim().length < 3} onClick={() => void submit()}>{busy ? L('提交中…', 'Saving…') : nextHold ? L('确认锁定下架', 'Confirm hold') : L('确认解锁', 'Confirm unhold')}</Button></>}>
    <div className="ol-stack">
      <Notice tone={nextHold ? 'warn' : 'info'}>{nextHold
        ? L('紧急锁定会将 manual_hold 置为 true 并立即下架（listed=false），防止上游异常或运营商故障号码继续售出。', 'Sets manual_hold=true and delists immediately so broken upstream numbers cannot be sold.')
        : L('解除锁定后将清除 manual_hold 标记（不会自动重新上架，如需售卖请另行上架）。', 'Clears manual_hold (does not auto-relist).')}</Notice>
      <Field label={L('原因 *（至少 3 个字，记入审计）', 'Reason * (min 3 chars, audited)')}>
        <textarea className="ol-textarea" rows={2} maxLength={500} value={reason} placeholder={L('例如：上游 SIM 卡故障隔离 / 排查恢复', 'e.g. carrier fault quarantine / issue resolved')} onChange={e => setReason(e.target.value)} />
      </Field>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  </Modal>;
}

function TerminateRefundModal({ item, onClose, onDone }: {
  item: OwnlineAdminNumber;
  onClose: () => void;
  onDone: (res: Awaited<ReturnType<typeof api.terminateRefundNumber>>) => void;
}) {
  const [refundMode, setRefundMode] = useState<'PRO_RATA' | 'FULL' | 'NONE'>('PRO_RATA');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async () => {
    if (busy || reason.trim().length < 3) return;
    setBusy(true); setError(null);
    try { onDone(await api.terminateRefundNumber(item.id, { reason: reason.trim(), refundMode })); }
    catch (failure) { setError(failure); setBusy(false); }
  };
  return <Modal title={L(`强退租约并退费 · ${formatPhone(item.number)}`, `Terminate & refund · ${formatPhone(item.number)}`)}
    desc={item.owner ? `${item.owner.publicNo} ${item.owner.displayName}` : undefined} seal="退"
    onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button variant="danger" disabled={busy || reason.trim().length < 3} onClick={() => void submit()}>{busy ? L('执行中…', 'Executing…') : L('确认强退并退费', 'Confirm terminate')}</Button></>}>
    <div className="ol-stack">
      <Notice tone="bad">{L('将立即终止当前在租/保留期租约，释放号码并按所选方式将补偿款退回买家余额。此操作不可撤销并记入审计日志。', 'Immediately terminates the active/held lease and credits the buyer according to the selected refund mode. Audited and irreversible.')}</Notice>
      <Field label={L('退费方式', 'Refund mode')}>
        <select className="ol-select" value={refundMode} onChange={e => setRefundMode(e.target.value as 'PRO_RATA' | 'FULL' | 'NONE')}>
          <option value="PRO_RATA">{L('按剩余天数比例退费 (PRO_RATA)', 'Pro-rata by remaining time (PRO_RATA)')}</option>
          <option value="FULL">{L('全额退回最近一笔租号/续费款 (FULL)', 'Full refund of last lease order (FULL)')}</option>
          <option value="NONE">{L('仅强退不退费 (NONE)', 'Terminate only, no refund (NONE)')}</option>
        </select>
      </Field>
      <Field label={L('原因 *（至少 3 个字，记入审计）', 'Reason * (min 3 chars, audited)')}>
        <textarea className="ol-textarea" rows={2} maxLength={500} value={reason} placeholder={L('例如：上游号码丢失无法收码，强退补偿买家', 'e.g. upstream number lost, terminating with refund')} onChange={e => setReason(e.target.value)} />
      </Field>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  </Modal>;
}

function SwapNumberModal({ item, onClose, onDone }: {
  item: OwnlineAdminNumber;
  onClose: () => void;
  onDone: (res: Awaited<ReturnType<typeof api.swapNumber>>) => void;
}) {
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [targetNumberId, setTargetNumberId] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setSearch(term.replace(/[^\d+]/g, '')), 250);
    return () => window.clearTimeout(t);
  }, [term]);

  const candidates = useLoad(
    signal => api.adminNumbers({
      status: 'AVAILABLE',
      upstreamHealth: 'HEALTHY',
      shopId: item.shopId ?? undefined,
      search: search || undefined,
    }, signal),
    [search, item.shopId],
  );
  const available = (candidates.data?.items ?? []).filter(n => n.id !== item.id && (!item.shopId || !n.shopId || n.shopId === item.shopId));

  const submit = async () => {
    if (busy || !targetNumberId.trim() || reason.trim().length < 3) return;
    setBusy(true); setError(null);
    try { onDone(await api.swapNumber(item.id, { targetNumberId: targetNumberId.trim(), reason: reason.trim() })); }
    catch (failure) { setError(failure); setBusy(false); }
  };

  return <Modal wide title={L(`免费换号 · ${formatPhone(item.number)}`, `Free swap · ${formatPhone(item.number)}`)}
    desc={item.owner ? `${item.owner.publicNo} ${item.owner.displayName} · ${L('到期', 'Exp')} ${formatTime(item.leaseExpiresAt)}` : undefined} seal="换"
    onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button disabled={busy || !targetNumberId.trim() || reason.trim().length < 3} onClick={() => void submit()}>{busy ? L('换号中…', 'Swapping…') : L('确认 $0 免费换号', 'Confirm $0 swap')}</Button></>}>
    <div className="ol-stack">
      <Notice tone="info">{L('将把当前租约的剩余有效期、保留期与买家转发规则原子迁移到选中的健康在售号码（$0 补偿单），原号码自动释放。', 'Atomically moves remaining lease expiry, grace period and forwarding targets to the selected healthy number at $0 and releases the broken number.')}</Notice>
      <div className="ol-row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索同店健康在售号码', 'Search healthy available numbers')} />
        <span className="ol-muted" style={{ fontSize: 12 }}>{L(`找到 ${available.length} 个候选号码`, `${available.length} candidates`)}</span>
      </div>
      {candidates.error ? <ErrorBox error={candidates.error} onRetry={candidates.reload} />
        : !candidates.data ? <SkeletonRows rows={3} />
        : <Field label={L('选择替换号码 *', 'Select replacement number *')}>
          <select className="ol-select" value={targetNumberId} onChange={e => setTargetNumberId(e.target.value)}>
            <option value="">{L('请选择健康在售号码…', 'Choose a healthy available number…')}</option>
            {available.map(n => <option key={n.id} value={n.id}>{formatPhone(n.number)} · {n.shop ?? '—'}{n.pcExpiresAt ? ` · PC ${n.pcExpiresAt.slice(0, 10)}` : ''}</option>)}
          </select>
        </Field>}
      <Field label={L('原因 *（至少 3 个字，记入审计）', 'Reason * (min 3 chars, audited)')}>
        <textarea className="ol-textarea" rows={2} maxLength={500} value={reason} placeholder={L('例如：原号上游失效，免费为用户更换同店新号', 'e.g. upstream number offline, free replacement for buyer')} onChange={e => setReason(e.target.value)} />
      </Field>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  </Modal>;
}

function RehomeNumberModal({ item, onClose, onDone }: {
  item: OwnlineAdminNumber;
  onClose: () => void;
  onDone: (res: Awaited<ReturnType<typeof api.rehomeNumber>>) => void;
}) {
  const conns = useLoad(signal => api.adminConnections(signal), []);
  const [targetConnectionId, setTargetConnectionId] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const options = (conns.data ?? []).filter(c => c.id !== item.connectionId);
  const submit = async () => {
    if (busy || !targetConnectionId || reason.trim().length < 3) return;
    setBusy(true); setError(null);
    try { onDone(await api.rehomeNumber(item.id, { targetConnectionId, reason: reason.trim() })); }
    catch (failure) { setError(failure); setBusy(false); }
  };
  return <Modal title={L(`跨账号迁移 (Re-Home) · ${formatPhone(item.number)}`, `Re-home · ${formatPhone(item.number)}`)}
    desc={L('仅限无活跃租约的闲置号码，用于处理上游 PinClode 跨账号转移冲突', 'Idle numbers only — resolves upstream PinClode cross-account move conflicts')} seal="迁"
    onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button disabled={busy || !targetConnectionId || reason.trim().length < 3} onClick={() => void submit()}>{busy ? L('迁移中…', 'Re-homing…') : L('确认跨账号迁移', 'Confirm re-home')}</Button></>}>
    <div className="ol-stack">
      <Notice tone="warn">{L('迁移会将该号码的归属连接更新为目标 PinClode 连接，并解决对应 ACCOUNT_CONFLICT 漂移告警。操作写入审计日志。', 'Updates this number\'s owning PinClode connection and clears ACCOUNT_CONFLICT drift issues. Audited.')}</Notice>
      {conns.error ? <ErrorBox error={conns.error} onRetry={conns.reload} />
        : !conns.data ? <SkeletonRows rows={3} />
        : <Field label={L('目标服务连接 *', 'Target service connection *')}>
          <select className="ol-select" value={targetConnectionId} onChange={e => setTargetConnectionId(e.target.value)}>
            <option value="">{L('请选择目标连接…', 'Choose target connection…')}</option>
            {options.map(c => <option key={c.id} value={c.id}>{c.agentName ?? L('自营', 'Own')} · {c.externalAccountId} ({c.status})</option>)}
          </select>
        </Field>}
      <Field label={L('原因 *（至少 3 个字，记入审计）', 'Reason * (min 3 chars, audited)')}>
        <textarea className="ol-textarea" rows={2} maxLength={500} value={reason} placeholder={L('例如：号码在 PinClode 已转移至新账号，同步归属', 'e.g. number moved to new PinClode account upstream')} onChange={e => setReason(e.target.value)} />
      </Field>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  </Modal>;
}

// ---------------------------------------------------------------- 订单
function Orders({ shops }: { shops?: AdminShopItem[] }) {
  const viewParam = useQueryParam('view');
  const manualReviewParam = useQueryParam('manualReview') === '1' || useQueryParam('manualReview') === 'true';
  useEffect(() => {
    if (viewParam === 'recharges' || manualReviewParam) {
      go(manualReviewParam ? '/admin/recharges?manualReview=true' : '/admin/recharges', true);
    }
  }, [viewParam, manualReviewParam]);
  if (viewParam === 'recharges' || manualReviewParam) return <AdminRecharges />;
  return <LeaseOrders shops={shops} onRecharges={() => go('/admin/recharges')} />;
}

function LeaseOrders({ shops, onRecharges }: { shops?: AdminShopItem[]; onRecharges: () => void }) {
  useTitle(L('订单', 'Orders'));
  const kindParam = useQueryParam('kind');
  const shopParam = useQueryParam('shopId');
  const searchParam = useQueryParam('search');
  const [kind, setKind] = useState<keyof typeof KIND | ''>((kindParam as keyof typeof KIND) || '');
  const [shopId, setShopId] = useState<OwnlineAdminShopFilter>(() => parseShopFilterParam(shopParam, 'ALL'));
  const [term, setTerm] = useState(searchParam);
  const [search, setSearch] = useState(searchParam.trim());
  useEffect(() => { setKind((kindParam as keyof typeof KIND) || ''); }, [kindParam]);
  useEffect(() => { setShopId(parseShopFilterParam(shopParam, 'ALL')); }, [shopParam]);
  useEffect(() => { setTerm(searchParam); setSearch(searchParam.trim()); }, [searchParam]);
  useEffect(() => { const t = window.setTimeout(() => setSearch(term.trim()), 300); return () => window.clearTimeout(t); }, [term]);
  const orders = useCursorList((cursor, signal) => api.adminOrders({ search, kind: kind || undefined, shopId, cursor }, signal), [search, kind, shopId]);
  const items = (orders.items ?? []).filter(o => !kind || o.kind === kind);
  const points = items.filter(o => o.status === 'COMPLETED').reduce((s, o) => s + o.points, 0);
  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('订单', 'Orders')} lead={L('买家用余额支付的租号、续费、保号和叠加包订单。', 'Rentals, renewals, holds and SMS packs paid from buyer balances.')}
      actions={<div className="ol-row" style={{ gap: 8 }}>
        <Button variant="ghost" disabled={!items.length} onClick={() => exportCsv(IS_DUPLEX ? 'noonping-orders.csv' : 'ownline-orders.csv', [[L('订单号', 'Order no.'), L('所属店铺', 'Shop'), L('买家', 'Buyer'), L('类型', 'Type'), L('号码', 'Numbers'), L('天数', 'Days'), L('条数', 'SMS'), L('金额 (USD)', 'Amount (USD)'), L('状态', 'Status'), L('时间', 'Time')], ...items.map(o => [o.orderNo, o.shopName ?? (o.shopKind === 'AGENT' ? L('代理店铺', 'Agent shop') : L('官方店铺', 'Official shop')), o.buyer, KIND[o.kind].label, o.number, o.planDays, o.packSize, (o.points / 100).toFixed(2), ORDER_STATUS[o.status].label, o.createdAt])])}><Download size={15} aria-hidden="true" />{L('导出', 'Export')}</Button>
        {!IS_DUPLEX && <Button variant="ghost" onClick={onRecharges}><Coins size={15} aria-hidden="true" />{L('充值记录', 'Recharge records')}</Button>}
      </div>} />
    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips label={L('按类型筛选', 'Filter by type')} value={kind} onChange={setKind} items={[{ value: '', label: L('全部', 'All') }, ...(Object.keys(KIND) as (keyof typeof KIND)[]).map(k => ({ value: k as keyof typeof KIND | '', label: KIND[k].label, tone: KIND[k].tone }))]} />
        <span className="oc-grow" />{orders.items && <span className="ol-muted" style={{ fontSize: 13 }}>{L(<>已加载 {items.length} 笔 · 完成 {usd(points)}</>, <>{items.length} loaded · {usd(points)} completed</>)}</span>}
        {!IS_DUPLEX && <ShopScopeSelect value={shopId} onChange={setShopId} shops={shops} />}
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索订单号或号码', 'Search order no. or number')} />
      </div>
      {orders.error ? <div className="oc-panel-body"><ErrorBox error={orders.error} onRetry={orders.reload} /></div> : !orders.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={ReceiptText} title={L('没有订单', 'No orders')} desc={search || kind || shopId !== 'ALL' ? L('换个条件试试。', 'Try different filters.') : undefined} /> : <OrderTable rows={items} />}
      <More list={orders} />
    </section>
  </>;
}

// ---------------------------------------------------------------- 店铺
function shopStorefrontUrl(host: string) {
  const url = new URL(window.location.href);
  url.hostname = host;
  url.port = window.location.port;
  url.pathname = '/';
  url.search = '';
  url.hash = '';
  return url.toString();
}

function Shops({ hasActiveOfficial, onMutate }: { hasActiveOfficial?: boolean; onMutate?: () => void }) {
  useTitle(L('店铺', 'Shops'));
  const [statusFilter, setStatusFilter] = useState<'' | 'ACTIVE' | 'SUSPENDED'>('');
  const [kindFilter, setKindFilter] = useState<'' | 'OFFICIAL' | 'AGENT'>('');
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [detailTick, setDetailTick] = useState(0);
  useEffect(() => {
    const t = window.setTimeout(() => setSearch(term.trim()), 250);
    return () => window.clearTimeout(t);
  }, [term]);
  const shops = useLoad(
    signal => api.adminShops(signal, {
      search: search || undefined,
      status: statusFilter || undefined,
      kind: kindFilter || undefined,
    }),
    [search, statusFilter, kindFilter],
  );
  const [opening, setOpening] = useState(false);
  const [inspectShopId, setInspectShopId] = useState<string | null>(null);
  const [suspend, setSuspend] = useState<{ id: string; name: string } | null>(null);
  const [unsuspend, setUnsuspend] = useState<{ id: string; name: string } | null>(null);
  const [official, setOfficial] = useState<{ id: string; name: string } | null>(null);
  const [holdShop, setHoldShop] = useState<{ id: string; name: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const items = shops.data?.items ?? [];
  const paged = usePaged(items, 25, `${statusFilter}|${kindFilter}|${search}`);
  const activeAgentCount = items.filter(s => s.kind === 'AGENT' && s.status === 'ACTIVE').length;
  const totalAvailable = items.reduce((sum, s) => sum + (s.availableCount ?? s.available), 0);
  const alertShopCount = items.filter(s => (s.openIssueCount ?? 0) > 0 || Boolean(s.connectionProblem) || (s.connectionStatus && s.connectionStatus !== 'ACTIVE' && s.connectionStatus !== 'PAUSED')).length;
  const afterMutate = () => {
    shops.reload();
    onMutate?.();
    setDetailTick(v => v + 1);
  };
  const connBadge = (shop: AdminShopItem): { tone: Tone; label: string } => {
    if (shop.connectionStatus === 'PAUSED') return { tone: 'warn', label: L('已暂停', 'Paused') };
    if (shop.connectionStatus && shop.connectionStatus !== 'ACTIVE') return { tone: 'bad', label: L('需授权', 'Re-auth') };
    if (shop.connectionProblem) return { tone: 'warn', label: shop.connectionProblem };
    if ((shop.openIssueCount ?? 0) > 0) return { tone: 'warn', label: L(`${shop.openIssueCount} 告警`, `${shop.openIssueCount} issues`) };
    return { tone: 'ok', label: L('正常', 'OK') };
  };
  return <>
    {IS_DUPLEX ? <>
      <PageHead eyebrow={L('资源', 'Resources')} title={L('店铺', 'Shops')}
        lead={L('NoonPing 采用自营官方店铺模式：统一在 NoonPing App 销售自营号池，可在此管理官方店保号价格或前往「五档与定价」配置基础套餐与能力档位加价。', 'NoonPing operates as a single self-owned official shop in the NoonPing App. Manage official hold prices here or go to Tiers & pricing for base plans and capability surcharges.')} />
      {shops.error ? <ErrorBox error={shops.error} onRetry={shops.reload} /> : !shops.data ? <Panel><SkeletonRows rows={5} /></Panel> : !items.length ? <Panel><Empty icon={Store} title={L('还没有店铺', 'No shops yet')} /></Panel> :
        <div className="oc-cards">{items.map((shop, i) => <article key={shop.id} className="oc-shopcard" data-off={shop.status !== 'ACTIVE' || undefined} style={{ animationDelay: `${i * 50}ms`, ['--shop' as string]: shop.kind === 'OFFICIAL' ? 'var(--ol-seal)' : 'var(--ol-ink)' }}>
          <div className="ol-row" style={{ justifyContent: 'space-between' }}><Pill tone={shop.kind === 'OFFICIAL' ? 'seal' : 'mute'}>{shop.kind === 'OFFICIAL' ? L('官方店铺', 'Official shop') : L('代理店铺', 'Agent shop')}</Pill>{shop.status === 'ACTIVE' ? <Dot tone="ok">{L('营业中', 'Open')}</Dot> : <Dot tone="mute">{L('已停用', 'Suspended')}</Dot>}</div>
          <h3>{shop.name ?? L('官方店铺', 'Official shop')}</h3>
          <div className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <div><span className="ol-muted" style={{ fontSize: 12 }}>{L('供号账号', 'Provider')}</span><div>{shop.agent}</div></div>
            <div style={{ textAlign: 'right' }}><span className="ol-muted" style={{ fontSize: 12 }}>{L('可售号码', 'Available numbers')}</span><div className="oc-num" style={{ fontSize: 30 }}>{shop.available}</div></div></div>
          <div className="ol-row" style={{ justifyContent: 'space-between', paddingTop: 10, borderTop: '1px dashed var(--ol-line)' }}>
            {shop.slug ? <span className="oc-mono ol-muted" style={{ fontSize: 13 }}>{shop.slug}</span> : <span className="ol-muted" style={{ fontSize: 13 }}>{L('NoonPing 自营官方店', 'NoonPing official store')}</span>}
            <div className="ol-row" style={{ gap: 6 }}>
              {shop.kind === 'OFFICIAL' && <Button size="sm" variant="ghost" onClick={() => setHoldShop({ id: shop.id, name: shop.name ?? L('官方店铺', 'Official shop') })}>{L('保号价格', 'Hold prices')}</Button>}
              {shop.kind === 'OFFICIAL' && <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/admin/tiers">{L('五档与定价', 'Tiers & pricing')}</a>}
            </div>
          </div>
        </article>)}</div>}
    </> : <>
      <PageHead eyebrow={L('资源', 'Resources')} title={L('店铺', 'Shops')} lead={L('官方店铺在官方站销售自营号码。代理店买家在店铺域名用余额租号；点击任意店铺打开单店 360° 抽屉查看库存、域名、连接健康与收款状态。', 'Official and agent shops with operational metrics, pagination, and a clickable 360° detail drawer.')}
        actions={<div className="ol-row" style={{ gap: 8 }}>
          <Button size="sm" variant="ghost" disabled={shops.loading} onClick={shops.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>
          <Button onClick={() => setOpening(true)} disabled={!shops.data}><Store size={15} aria-hidden="true" />{L('开设店铺', 'Open shop')}</Button>
        </div>} />
      {notice && <div style={{ marginBottom: 14 }}><Notice tone="good">{notice}</Notice></div>}
      <div className="oc-kpis">
        <Kpi label={L('当前匹配店铺', 'Matched shops')} icon={Store} value={shops.data ? items.length : undefined}
          foot={<span>{shops.data ? L(`营业中代理店 ${activeAgentCount} 家`, `${activeAgentCount} active agent shops`) : '—'}</span>} />
        <Kpi label={L('合计可售号码', 'Total available')} icon={Smartphone} tone="ok" value={shops.data ? totalAvailable : undefined}
          foot={<span>{shops.data ? L(`已租 ${items.reduce((s, r) => s + (r.leasedCount ?? 0), 0)} · 保留 ${items.reduce((s, r) => s + (r.heldCount ?? 0), 0)}`, `Leased ${items.reduce((s, r) => s + (r.leasedCount ?? 0), 0)} · Grace ${items.reduce((s, r) => s + (r.heldCount ?? 0), 0)}`) : '—'}</span>} />
        <Kpi label={L('合计注册买家', 'Total buyers')} icon={UsersIcon} tone="info" value={shops.data ? items.reduce((s, r) => s + (r.buyerCount ?? 0), 0) : undefined} />
        <Kpi label={L('连接异常 / 漂移店铺', 'Connection alerts')} icon={AlertTriangle} tone={alertShopCount > 0 ? 'warn' : undefined} value={shops.data ? alertShopCount : undefined} />
      </div>
      <section className="oc-panel">
        <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
          <Chips label={L('按状态筛选', 'Filter by status')} value={statusFilter} onChange={setStatusFilter} items={[
            { value: '', label: L('全部', 'All') },
            { value: 'ACTIVE', label: L('正常', 'Active'), tone: 'ok' },
            { value: 'SUSPENDED', label: L('已停用', 'Suspended'), tone: 'mute' },
          ]} />
          <Chips label={L('按类型筛选', 'Filter by kind')} value={kindFilter} onChange={setKindFilter} items={[
            { value: '', label: L('全部', 'All') },
            { value: 'OFFICIAL', label: L('官方店', 'Official'), tone: 'seal' },
            { value: 'AGENT', label: L('代理店', 'Agent'), tone: 'info' },
          ]} />
          <span className="oc-grow" />
          <SearchField value={term} onChange={setTerm} placeholder={L('搜索店名、代理、Slug 或域名', 'Search shop, agent, slug or host')} />
        </div>
        {shops.error ? <div className="oc-panel-body"><ErrorBox error={shops.error} onRetry={shops.reload} /></div>
          : !shops.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
          : !items.length ? <Empty icon={Store} title={L('没有符合条件的店铺', 'No matching shops')} desc={search || statusFilter || kindFilter ? L('换个筛选条件或清空搜索试试。', 'Try different filters or clear search.') : undefined} action={!search && !statusFilter && !kindFilter ? <Button onClick={() => setOpening(true)}>{L('开设第一家店铺', 'Open the first shop')}</Button> : undefined} />
          : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
              <th>{L('店铺 / 代理', 'Shop / Agent')}</th>
              <th>{L('状态', 'Status')}</th>
              <th>{L('访问域名', 'Host')}</th>
              <th style={{ textAlign: 'right' }}>{L('可售 / 已租 / 保留', 'Avail / Leased / Grace')}</th>
              <th style={{ textAlign: 'right' }}>{L('买家', 'Buyers')}</th>
              <th>{L('连接健康', 'Connection')}</th>
              <th>{L('收款', 'Payment')}</th>
              <th style={{ textAlign: 'right' }}>{L('操作', 'Actions')}</th>
            </tr></thead>
            <tbody>{paged.visible.map(shop => {
              const host = shop.shopHost ?? shop.primaryHost ?? null;
              const displayName = shop.name ?? (shop.kind === 'OFFICIAL' ? L('官方店铺', 'Official shop') : shop.agent);
              const cb = connBadge(shop);
              return <tr key={shop.id} data-clickable="" onClick={() => setInspectShopId(shop.id)} style={{ cursor: 'pointer' }}>
                <td>
                  <div className="ol-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <span className="oc-cell-main" style={{ fontWeight: 600 }}>{displayName}</span>
                    <Pill tone={shop.kind === 'OFFICIAL' ? 'seal' : 'info'}>{shop.kind === 'OFFICIAL' ? L('官方店', 'Official') : L('代理店', 'Agent')}</Pill>
                  </div>
                  <span className="oc-cell-sub">{shop.agent}{shop.slug ? <span className="oc-mono"> · {shop.slug}</span> : null}</span>
                </td>
                <td>{shop.status === 'ACTIVE' ? <Dot tone="ok">{L('营业中', 'Active')}</Dot> : <Dot tone="mute">{L('已停用', 'Suspended')}</Dot>}</td>
                <td onClick={e => e.stopPropagation()}>
                  {shop.kind === 'OFFICIAL' ? <span className="ol-muted" style={{ fontSize: 12.5 }}>{host ?? L('官方站', 'Official site')}</span>
                    : host ? <span className="ol-row" style={{ gap: 4 }}>
                      <a className="oc-mono" style={{ fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 3 }} href={shopStorefrontUrl(host)} target="_blank" rel="noreferrer">{host}<ExternalLink size={11} aria-hidden="true" /></a>
                      <CopyButton text={shopStorefrontUrl(host)} />
                      {(shop.domainCount ?? 0) > 1 ? <Pill tone="mute">+{shop.domainCount! - 1}</Pill> : null}
                    </span>
                    : <span className="ol-muted" style={{ fontSize: 12 }}>{L('未绑定域名', 'No host')}</span>}
                </td>
                <td className="oc-num" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <b>{shop.availableCount ?? shop.available}</b>
                  <span className="ol-muted"> / {shop.leasedCount ?? 0} / {shop.heldCount ?? 0}</span>
                </td>
                <td className="oc-num" style={{ textAlign: 'right' }}>{shop.buyerCount ?? 0}</td>
                <td><Dot tone={cb.tone}>{cb.label}</Dot></td>
                <td>
                  {shop.kind === 'OFFICIAL' ? <Pill tone="seal">{L('官方', 'Official')}</Pill>
                    : shop.paymentEnabled ? <Pill tone="ok">USDT</Pill>
                    : <Pill tone="mute">{L('未开通', 'Off')}</Pill>}
                </td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                  <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                    <Button size="sm" variant="ghost" onClick={() => setInspectShopId(shop.id)}>{L('360° 详情', '360°')}</Button>
                    {shop.status === 'ACTIVE' && shop.kind === 'AGENT' && !hasActiveOfficial && <Button size="sm" variant="quiet" onClick={() => setOfficial({ id: shop.id, name: displayName })}>{L('设为官方店', 'Official')}</Button>}
                    {shop.status === 'ACTIVE' && shop.kind === 'OFFICIAL' && <Button size="sm" variant="quiet" onClick={() => setHoldShop({ id: shop.id, name: displayName })}>{L('保号价格', 'Hold prices')}</Button>}
                    {shop.status === 'ACTIVE' ? <Button size="sm" variant="quiet" onClick={() => setSuspend({ id: shop.id, name: displayName })}>{L('停用', 'Suspend')}</Button>
                      : !(shop.kind === 'OFFICIAL' && hasActiveOfficial) ? <Button size="sm" variant="primary" onClick={() => setUnsuspend({ id: shop.id, name: displayName })}><PlayCircle size={13} aria-hidden="true" />{L('恢复', 'Unsuspend')}</Button> : null}
                  </div>
                </td>
              </tr>;
            })}</tbody></table></div>}
        <Pager page={paged.page} pages={paged.pages} total={paged.total} unit={L('家店铺', 'shops')} onPage={paged.setPage} />
      </section>
      {inspectShopId && <AdminShopDetailDrawer
        shopId={inspectShopId}
        refreshKey={detailTick}
        onClose={() => setInspectShopId(null)}
        onSuspend={target => setSuspend(target)}
        onUnsuspend={target => setUnsuspend(target)}
        onMakeOfficial={hasActiveOfficial ? undefined : target => setOfficial(target)}
        onHoldPrices={target => setHoldShop(target)}
      />}
      {opening && shops.data && <OpenShopModal agents={shops.data.agents} onClose={() => setOpening(false)} onDone={() => { setOpening(false); afterMutate(); }} />}
      {suspend && <SuspendModal shop={suspend} onClose={() => setSuspend(null)} onDone={() => { const n = suspend.name; setSuspend(null); setNotice(L(`已停用店铺 ${n}。`, `Suspended shop ${n}.`)); afterMutate(); }} />}
      {unsuspend && <UnsuspendShopModal shop={unsuspend} onClose={() => setUnsuspend(null)} onDone={() => { const n = unsuspend.name; setUnsuspend(null); setNotice(L(`已恢复启用店铺 ${n}。`, `Re-enabled shop ${n}.`)); afterMutate(); }} />}
    </>}
    {holdShop && <OfficialHoldPricesModal shop={holdShop} onClose={() => setHoldShop(null)} />}
    {official && <OfficialShopModal shop={official} onClose={() => setOfficial(null)} onDone={() => { setOfficial(null); afterMutate(); }} />}
  </>;
}
function OfficialShopModal({ shop, onClose, onDone }: { shop: { id: string; name: string }; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => { setState({ busy: true }); try { await api.makeShopOfficial(shop.id, reason.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={L(`设 ${shop.name} 为官方店`, `Make ${shop.name} the official shop`)} desc={L('需要填写原因并确认', 'A reason and confirmation are required')} seal="官" onClose={onClose}
    footer={<><Button variant="ghost" onClick={confirm ? () => setConfirm(false) : onClose}>{confirm ? L('返回修改', 'Back') : L('取消', 'Cancel')}</Button>{confirm ? <Button disabled={state.busy} onClick={() => void submit()}>{L('确认设为官方店', 'Confirm official shop')}</Button> : <Button disabled={reason.trim().length < 3} onClick={() => setConfirm(true)}>{L('下一步', 'Next')}</Button>}</>}>
    {confirm ? <Notice tone="warn">{L(<>设为官方店后，原官方店将转为代理店；{shop.name} 的号码将在官方域名销售。</>, <>After this change, the current official shop becomes an agent shop, and numbers from {shop.name} will be sold on the official domain.</>)}</Notice> : <Field label={L('原因（至少 3 个字）', 'Reason (at least 3 characters)')}><textarea className="ol-textarea" rows={3} value={reason} placeholder={L('填写设为官方店的原因', 'Enter why this shop should become official')} onChange={event => setReason(event.target.value)} /></Field>}
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

type DurationItem = { days: number; enabled: boolean };
type DurationUpdate = (days: number, enabled: boolean) => Promise<DurationItem[]>;

function PlanDurations() {
  useTitle(L('套餐时长', 'Plan durations'));
  const rental = useLoad(signal => api.adminPlanDurations(signal));
  const hold = useLoad(signal => api.adminHoldDurations(signal));
  return <>
    <PageHead eyebrow={L('资源', 'Resources')} title={L('套餐时长', 'Plan durations')} lead={L('控制租用和保号时长。租用 30 天是基础套餐，前端不提供关闭操作；其他时长开关都需二次确认。', 'Control rental and number hold durations. The 30-day rental is the base plan and cannot be disabled here; all other duration changes require confirmation.')} />
    <div className="oc-grid">
      <DurationSection title={L('租用时长', 'Rental durations')} items={rental.data} loading={rental.loading} error={rental.error} reload={rental.reload} update={api.setAdminPlanDuration} baseDays={30} />
      <DurationSection title={L('保号时长', 'Number hold durations')} items={hold.data} loading={hold.loading} error={hold.error} reload={hold.reload} update={api.setAdminHoldDuration} />
    </div>
  </>;
}

function DurationSection({ title, items, loading, error, reload, update, baseDays }: { title: string; items?: DurationItem[]; loading: boolean; error: unknown; reload: () => void; update: DurationUpdate; baseDays?: number }) {
  const [busyDay, setBusyDay] = useState<number | null>(null);
  const [savedDay, setSavedDay] = useState<number | null>(null);
  const [failure, setFailure] = useState<{ days: number; error: unknown } | null>(null);
  const [selected, setSelected] = useState<DurationItem | null>(null);
  const confirm = async () => {
    if (!selected) return;
    const item = selected;
    setBusyDay(item.days); setSavedDay(null); setFailure(null);
    try { await update(item.days, !item.enabled); setSavedDay(item.days); setSelected(null); reload(); }
    catch (error) { setFailure({ days: item.days, error }); }
    finally { setBusyDay(null); }
  };
  return <>
    <Panel span={6} title={title}>
      {error ? <ErrorBox error={error} onRetry={reload} /> : loading && !items ? <SkeletonRows rows={4} /> : !items?.length ? <Empty icon={CalendarClock} title={L('暂无可管理时长', 'No durations to manage')} /> : <div className="ol-stack">
        {items.map(item => <div key={item.days} className="ol-row" style={{ justifyContent: 'space-between', borderBottom: '1px solid var(--ol-line)', padding: '10px 0' }}>
          <span><b>{item.days} {L('天', 'days')}</b><small className="oc-cell-sub">{item.enabled ? L('已开放', 'Enabled') : L('已关闭', 'Disabled')}</small>
            {item.days === baseDays && <small className="oc-cell-sub">{L('基础套餐，前端不可关闭', 'Base plan; cannot be disabled here')}</small>}
            {failure?.days === item.days && <small className="oc-cell-sub" role="alert">{errorText(failure.error)}</small>}{savedDay === item.days && <small className="oc-cell-sub">{L('已保存', 'Saved')}</small>}</span>
          <Button size="sm" variant={item.enabled ? 'ghost' : 'primary'} disabled={busyDay !== null || (item.days === baseDays && item.enabled)} title={item.days === baseDays && item.enabled ? L('30 天为基础套餐，不能关闭', 'The 30-day base plan cannot be disabled') : undefined} aria-pressed={item.enabled} onClick={() => { setFailure(null); setSelected(item); }}>{busyDay === item.days ? L('正在保存…', 'Saving…') : item.days === baseDays && item.enabled ? L('基础套餐', 'Base plan') : item.enabled ? L('关闭', 'Disable') : L('开放', 'Enable')}</Button>
        </div>)}
      </div>}
    </Panel>
    {selected && <Modal title={selected.enabled ? L(`关闭 ${selected.days} 天时长`, `Disable ${selected.days}-day duration`) : L(`开放 ${selected.days} 天时长`, `Enable ${selected.days}-day duration`)} desc={L('请确认套餐时长变更', 'Confirm the duration change')} seal={selected.enabled ? '关' : '开'} onClose={() => { if (busyDay === null) setSelected(null); }}
      footer={<><Button variant="ghost" disabled={busyDay !== null} onClick={() => setSelected(null)}>{L('取消', 'Cancel')}</Button><Button variant={selected.enabled ? 'danger' : 'primary'} disabled={busyDay !== null} onClick={() => void confirm()}>{busyDay === selected.days ? L('正在保存…', 'Saving…') : selected.enabled ? L('确认关闭', 'Confirm disable') : L('确认开放', 'Confirm enable')}</Button></>}>
      <Notice tone="warn">{selected.enabled
        ? (IS_DUPLEX
          ? L(<>关闭后，官方店将停止销售 {selected.days} 天套餐。</>, <>Disabling this duration stops selling the {selected.days}-day plan in the official store.</>)
          : L(<>关闭后，代理店将不能启用 {selected.days} 天套餐。</>, <>Disabling this duration prevents agent shops from enabling the {selected.days}-day plan.</>))
        : (IS_DUPLEX
          ? L(<>开放后，可在「五档与定价」中为 {selected.days} 天套餐设置价格并启用。</>, <>After opening it, you can set a price and enable the {selected.days}-day plan under Tiers & pricing.</>)
          : L(<>开放后，代理可以为 {selected.days} 天套餐设置价格并启用。</>, <>After opening it, agents can set a price and enable the {selected.days}-day plan.</>))}</Notice>
      {failure?.days === selected.days && <Notice tone="bad">{errorText(failure.error)}</Notice>}
    </Modal>}
  </>;
}

function OfficialHoldPricesModal({ shop, onClose }: { shop: { id: string; name: string }; onClose: () => void }) {
  const plans = useLoad(signal => api.adminShopHoldPlans(shop.id, signal), [shop.id]);
  const [busyDay, setBusyDay] = useState<number | null>(null);
  const [savedDay, setSavedDay] = useState<number | null>(null);
  const [failure, setFailure] = useState<{ days: number; error: unknown } | null>(null);
  const save = async (plan: OwnlineAgentPlan, input: OwnlineAgentPlanInput) => {
    setBusyDay(plan.days); setSavedDay(null); setFailure(null);
    try { await api.updateAdminShopHoldPlan(shop.id, plan.days, input); setSavedDay(plan.days); plans.reload(); }
    catch (error) { setFailure({ days: plan.days, error }); }
    finally { setBusyDay(null); }
  };
  return <Modal title={L('官方店保号价格', 'Official shop hold prices')} desc={shop.name} seal="价" onClose={onClose} footer={<Button variant="ghost" onClick={onClose}>{L('关闭', 'Close')}</Button>}>
    {plans.error ? <ErrorBox error={plans.error} onRetry={plans.reload} /> : !plans.data ? <SkeletonRows rows={4} /> : !plans.data.length ? <Empty icon={CalendarClock} title={L('暂无保号时长', 'No hold durations')} /> : <div className="ol-stack">
      {plans.data.map(plan => <OfficialHoldPriceRow key={plan.days} plan={plan} busy={busyDay === plan.days} saved={savedDay === plan.days} error={failure?.days === plan.days ? failure.error : null} onSave={input => void save(plan, input)} />)}
    </div>}
  </Modal>;
}

function OfficialHoldPriceRow({ plan, busy, saved, error, onSave }: { plan: OwnlineAgentPlan; busy: boolean; saved: boolean; error: unknown; onSave: (input: OwnlineAgentPlanInput) => void }) {
  const [points, setPoints] = useState(dollarsForInput(plan.points));
  const [active, setActive] = useState(plan.active);
  useEffect(() => { setPoints(dollarsForInput(plan.points)); setActive(plan.active); }, [plan.points, plan.active]);
  const value = centsFromInput(points) ?? 0;
  const valid = Number.isInteger(value) && value > 0 && value <= 1000000;
  const dirty = value !== (plan.points ?? 0) || active !== plan.active;
  return <div className="oc-panel-body" style={{ padding: 14, border: '1px solid var(--ol-line)', borderRadius: 10 }}>
    <div className="ol-row" style={{ justifyContent: 'space-between' }}><b>{plan.days} {L('天', 'days')}</b><Pill tone={plan.enabledByPlatform ? 'ok' : 'mute'}>{plan.enabledByPlatform ? L('已开放', 'Enabled') : L('未开放', 'Not enabled')}</Pill></div>
    <div className="ol-row" style={{ alignItems: 'flex-end', marginTop: 12 }}>
      <label className="ol-field" style={{ flex: 1 }}><span>{L('价格（美元）', 'Price (USD)')}</span><input className="ol-input" inputMode="decimal" value={points} disabled={!plan.enabledByPlatform || busy} onChange={event => setPoints(event.target.value)} aria-label={L(`官方店 ${plan.days} 天保号价格`, `Official shop ${plan.days}-day hold price`)} /></label>
      <label className="ol-field"><span>{L('已启用', 'Active')}</span><input type="checkbox" checked={active} disabled={!plan.enabledByPlatform || !valid || busy} onChange={event => setActive(event.target.checked)} aria-label={L(`启用官方店 ${plan.days} 天保号价格`, `Enable official shop ${plan.days}-day hold price`)} /></label>
    </div>
    {!plan.enabledByPlatform && <p className="ol-muted">{L('先开放该保号时长，才能设置官方店价格。', 'Enable this hold duration before setting an official shop price.')}</p>}
    {Boolean(error) && <Notice tone="bad">{errorText(error)}</Notice>}{saved && <Notice tone="good">{L('已保存', 'Saved')}</Notice>}
    <Button size="sm" disabled={!plan.enabledByPlatform || !valid || !dirty || busy} onClick={() => onSave({ points: value, active })}>{busy ? L('正在保存…', 'Saving…') : L('保存价格', 'Save price')}</Button>
  </div>;
}

function OpenShopModal({ agents, onClose, onDone }: { agents: { id: string; name: string; hasShop: boolean }[]; onClose: () => void; onDone: () => void }) {
  const free = useMemo(() => agents.filter(agent => !agent.hasShop), [agents]);
  const [agentQuery, setAgentQuery] = useState('');
  const filteredFree = useMemo(() => {
    const q = agentQuery.trim().toLowerCase();
    if (!q) return free;
    return free.filter(agent => agent.name.toLowerCase().includes(q) || agent.id.toLowerCase().includes(q));
  }, [free, agentQuery]);
  const [form, setForm] = useState({ agentId: free[0]?.id ?? '', kind: 'AGENT' as 'AGENT' | 'OFFICIAL', slug: '', name: '', reason: '' });
  useEffect(() => {
    if (!filteredFree.some(a => a.id === form.agentId)) {
      setForm(prev => ({ ...prev, agentId: filteredFree[0]?.id ?? '' }));
    }
  }, [filteredFree, form.agentId]);
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => {
    setState({ busy: true });
    try {
      await api.openShop({ agentId: form.agentId, kind: form.kind, reason: form.reason.trim(),
        ...(form.kind === 'AGENT' ? { slug: form.slug, profile: { name: form.name.trim(), intro: '', contact: '', footer: '', theme: 'teal' as const, brandColor: null } } : {}) });
      onDone();
    } catch (error) { setState({ busy: false, error }); }
  };
  const slugOk = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(form.slug);
  const nameOk = form.name.trim().length >= 2;
  const reasonOk = form.reason.trim().length >= 3;
  const valid = form.agentId && reasonOk && (form.kind === 'OFFICIAL' || (slugOk && nameOk));
  const agentName = free.find(agent => agent.id === form.agentId)?.name ?? '';
  return <Modal title={L('开设店铺', 'Open shop')} desc={L('为一位还没有店铺的代理开店，开设后代理可以自己编辑资料', 'Open a shop for an agent without one; the agent can then edit it')} seal="开张" onClose={onClose}
    footer={<><span className="ol-modal-note">{valid ? L('信息已填好', 'All set') : L('带 * 的为必填项', 'Fields marked * are required')}</span><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button disabled={!valid || state.busy} onClick={() => void submit()}><Store size={15} aria-hidden="true" />{state.busy ? L('正在开设…', 'Opening…') : L('开设店铺', 'Open shop')}</Button></>}>
    {!free.length ? <Notice tone="warn">{L('所有代理都已经有店铺了。新代理使用号码服务登录后会出现在这里。', 'Every agent already has a shop. New agents appear here after signing in to the number service.')}</Notice> : <>
      <div className="ol-field">
        <span>{L('代理 *', 'Agent *')}<em>{agentQuery.trim() ? L(`匹配 ${filteredFree.length} / ${free.length} 位`, `${filteredFree.length} / ${free.length} matched`) : L(`共 ${free.length} 位可开店`, `${free.length} eligible`)}</em></span>
        <input className="ol-input" type="search" value={agentQuery} placeholder={L('搜索代理名称或 ID 筛选…', 'Search agent name or ID…')} onChange={event => setAgentQuery(event.target.value)} style={{ marginBottom: 6 }} />
        <select className="ol-select" value={form.agentId} onChange={event => setForm({ ...form, agentId: event.target.value })} disabled={!filteredFree.length}>
          {filteredFree.length ? filteredFree.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>) : <option value="">{L('无匹配代理', 'No matching agents')}</option>}
        </select>
      </div>
      <div className="ol-field"><span>{L('店铺类型 *', 'Shop type *')}</span>
        <div className="ol-options" role="radiogroup" aria-label={L('店铺类型', 'Shop type')}>
          <button type="button" className="ol-option" role="radio" aria-checked={form.kind === 'AGENT'} aria-pressed={form.kind === 'AGENT'} onClick={() => setForm({ ...form, kind: 'AGENT' })}>
            <i><Store size={18} aria-hidden="true" /></i><b>{L('代理店铺', 'Agent shop')}</b><small>{L('买家在店铺域名用店主充值的余额租号；代理站外收款，平台不经手销售款。', 'Buyers rent numbers on the shop domain from a balance the owner tops up; the agent collects payment off-platform, and the platform does not handle sales funds.')}</small></button>
          <button type="button" className="ol-option" role="radio" aria-checked={form.kind === 'OFFICIAL'} aria-pressed={form.kind === 'OFFICIAL'} onClick={() => setForm({ ...form, kind: 'OFFICIAL' })}>
            <i><BadgeCheck size={18} aria-hidden="true" /></i><b>{L('官方店铺', 'Official shop')}</b><small>{L('自营号码，直接在官方站上架，买家充值美元余额下单', 'Own numbers listed on the official site; buyers pay from a US dollar balance')}</small></button>
        </div></div>
      {form.kind === 'AGENT' && <div className="ol-form-row">
        <label className="ol-field"><span>{L('店铺标识 (Slug) *', 'Shop slug *')}<em>{L('3–32 位', '3–32 chars')}</em></span>
          <div className="ol-input-group"><span>slug</span><input className="ol-input ol-mono" value={form.slug} placeholder="lin-shop" onChange={event => setForm({ ...form, slug: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} aria-label={L('店铺标识', 'Shop slug')} />
            {form.slug && <i data-ok={slugOk} aria-hidden="true">{slugOk ? '✓' : '!'}</i>}</div>
          <small className={form.slug && !slugOk ? '' : 'ol-muted'} style={form.slug && !slugOk ? { color: 'var(--ol-bad)' } : undefined}>{L('小写字母、数字和连字符，不能以连字符开头或结尾；用于生成默认子域名', 'Lowercase letters, digits and hyphens; cannot start or end with a hyphen; used for the default subdomain')}</small></label>
        <label className="ol-field"><span>{L('店铺名称 *', 'Shop name *')}<em>{form.name.length}/30</em></span>
          <input className="ol-input" maxLength={30} value={form.name} placeholder={L('例如：林记号码', 'e.g. Lin\'s Numbers')} onChange={event => setForm({ ...form, name: event.target.value })} /></label>
      </div>}
      <label className="ol-field"><span>{L('开设原因 *', 'Reason *')}<em>{L('只记入审计', 'Audit log only')}</em></span>
        <textarea className="ol-textarea" rows={2} value={form.reason} placeholder={L('例如：合作代理，已完成线下签约', 'e.g. partner agent, contract signed')} onChange={event => setForm({ ...form, reason: event.target.value })} /></label>
      <div className="ol-recap"><Seal chars={form.kind === 'OFFICIAL' ? '官' : '店'} size={40} tone={form.kind === 'OFFICIAL' ? 'red' : 'ink'} />
        <b>{form.kind === 'OFFICIAL' ? L(`${agentName} 的号码将在官方站上架`, `${agentName}'s numbers will be listed on the official site`) : `${form.name.trim() || L('新店铺', 'New shop')} · ${agentName}`}</b>
        <span>{form.kind === 'OFFICIAL' ? L('官方店铺只能有一家，买家在官方站充值后直接下单。', 'There can be only one official shop; buyers top up and order directly on the official site.') : L(<>店铺标识 <code>{form.slug || '…'}</code>，开设后代理可在工作台绑定自定义域名并编辑资料。</>, <>Shop slug <code>{form.slug || '…'}</code>. Once open, the agent can bind a custom domain and edit their profile in the console.</>)}</span></div>
    </>}
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

function SuspendModal({ shop, onClose, onDone }: { shop: { id: string; name: string }; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => { setState({ busy: true }); try { await api.suspendShop(shop.id, reason.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={L(`停用 ${shop.name}`, `Suspend ${shop.name}`)} desc={L('停用后店铺将停止对外访问，管理员可随时恢复启用', 'Suspends public storefront access; an admin can re-enable later')} seal="停" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button variant="danger" disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>{L('停用', 'Suspend')}</Button></>}>
    <Notice tone="warn">{L('停用后店铺页面对外显示“页面不存在”，在租号主仍可查看短信。如需恢复，管理员可点击「恢复启用」。', 'Storefront shows "Page not found" while suspended; active owners keep access. Admins can unsuspend at any time.')}</Notice>
    <Field label={L('原因（只记入审计）', 'Reason (audit log only)')}><textarea className="ol-textarea" rows={2} value={reason} placeholder={L('至少 3 个字', 'At least 3 characters')} onChange={event => setReason(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

function UnsuspendShopModal({ shop, onClose, onDone }: { shop: { id: string; name: string }; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => { setState({ busy: true }); try { await api.unsuspendShop(shop.id, reason.trim() || undefined); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={L(`恢复启用 ${shop.name}`, `Unsuspend ${shop.name}`)} desc={L('恢复店铺正常营业与买家访问', 'Restore storefront access and operations')} seal="启" onClose={() => { if (!state.busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={state.busy} onClick={onClose}>{L('取消', 'Cancel')}</Button><Button disabled={state.busy} onClick={() => void submit()}>{state.busy ? L('恢复中…', 'Enabling…') : L('确认恢复启用', 'Confirm unsuspend')}</Button></>}>
    <Notice tone="info">{L('恢复后该店铺将重新变为「营业中」，审计日志会记录此次操作。', 'Restores the shop status to ACTIVE with an audit record.')}</Notice>
    <Field label={L('原因（可选，记入审计）', 'Reason (optional, audited)')}><textarea className="ol-textarea" rows={2} maxLength={500} value={reason} placeholder={L('例如：整改完成，恢复营业', 'e.g. review completed, reopening shop')} onChange={event => setReason(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

// ---------------------------------------------------------------- PC 连接
function Connections() {
  useTitle(L('服务连接', 'Service connections'));
  const connections = useLoad(signal => api.adminConnections(signal), [], 30000);
  const ago = useAgo();
  const list: PcConnection[] = connections.data ?? [];
  const [healthFilter, setHealthFilter] = useState<'all' | 'problem' | 'ok' | 'paused'>('all');
  const [term, setTerm] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [modal, setModal] = useState<{ kind: 'pause' | 'reset'; conn: PcConnection } | null>(null);
  const [reason, setReason] = useState('');
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<unknown>(null);

  const SEVERE_PROBLEMS = new Set(['PC_SNAPSHOT_FAILED', 'PC_REGION_NOT_CONFIGURED', 'PROVIDER_ACCESS_REJECTED', 'REFRESH_REJECTED', 'ACCOUNT_CONFLICT']);
  const health = (c: PcConnection): { tone: Tone; label: string } => {
    const issueCount = c.openIssueCount ?? c.openIssues?.length ?? 0;
    if (c.pollingPausedAt) return { tone: 'warn', label: L('同步已暂停', 'Sync paused') };
    if (c.status !== 'ACTIVE') return { tone: 'bad', label: L('需要重新授权', 'Re-authorization needed') };
    if (c.problem) {
      return SEVERE_PROBLEMS.has(c.problem)
        ? { tone: 'bad', label: L('同步异常', 'Sync error') }
        : { tone: 'warn', label: L('存在告警', 'Warning') };
    }
    if (issueCount > 0) return { tone: 'warn', label: L(`${issueCount} 项漂移告警`, `${issueCount} drift alerts`) };
    if (!c.lastSyncedAt) return { tone: 'warn', label: L('尚未同步', 'Never synced') };
    if (Date.now() - new Date(c.lastSyncedAt).getTime() > 10 * 60000) return { tone: 'warn', label: L('同步延迟', 'Sync delayed') };
    return { tone: 'ok', label: L('正常', 'Normal') };
  };
  const ok = list.filter(c => health(c).tone === 'ok').length;
  const pausedCount = list.filter(c => Boolean(c.pollingPausedAt)).length;
  const problemCount = list.filter(c => !c.pollingPausedAt && health(c).tone !== 'ok').length;
  const searchKey = term.trim().toLowerCase();
  const filtered = list.filter(c => {
    if (healthFilter === 'paused' && !c.pollingPausedAt) return false;
    if (healthFilter === 'ok' && health(c).tone !== 'ok') return false;
    if (healthFilter === 'problem' && (Boolean(c.pollingPausedAt) || health(c).tone === 'ok')) return false;
    if (!searchKey) return true;
    return (c.agentName ?? '').toLowerCase().includes(searchKey)
      || (c.shopName ?? '').toLowerCase().includes(searchKey)
      || c.externalAccountId.toLowerCase().includes(searchKey)
      || (c.problem ?? '').toLowerCase().includes(searchKey)
      || (c.openIssues ?? []).some(iss => iss.phoneNumber.includes(searchKey));
  });
  const paged = usePaged(filtered, 25, `${healthFilter}|${searchKey}`);

  const runImmediate = async (c: PcConnection, kind: 'poll' | 'resume') => {
    if (busyId) return;
    setBusyId(c.id); setActionError(null); setNotice(null);
    try {
      if (kind === 'poll') {
        await api.adminPcPoll(c.id);
        setNotice(L(`已触发 ${c.agentName ?? c.externalAccountId} 立即同步。`, `Triggered immediate sync for ${c.agentName ?? c.externalAccountId}.`));
      } else {
        await api.adminPcResume(c.id);
        setNotice(L(`已恢复 ${c.agentName ?? c.externalAccountId} 的同步。`, `Resumed sync for ${c.agentName ?? c.externalAccountId}.`));
      }
      connections.reload();
    } catch (error) { setActionError(error); }
    finally { setBusyId(null); }
  };

  const submitModal = async () => {
    if (!modal || modalBusy || reason.trim().length < 2) return;
    setModalBusy(true); setModalError(null);
    try {
      if (modal.kind === 'pause') {
        await api.adminPcPause(modal.conn.id, reason.trim());
        setNotice(L(`已暂停 ${modal.conn.agentName ?? modal.conn.externalAccountId} 的同步。`, `Paused sync for ${modal.conn.agentName ?? modal.conn.externalAccountId}.`));
      } else {
        await api.adminPcResetCheckpoint(modal.conn.id, reason.trim());
        setNotice(L(`已重置 ${modal.conn.agentName ?? modal.conn.externalAccountId} 的短信游标。`, `Reset SMS checkpoint for ${modal.conn.agentName ?? modal.conn.externalAccountId}.`));
      }
      setModal(null); setReason('');
      connections.reload();
    } catch (error) { setModalError(error); }
    finally { setModalBusy(false); }
  };

  return <>
    <PageHead eyebrow={L('运维', 'Operations')} title={L('服务连接', 'Service connections')} lead={L('每个代理的服务连接是否正常同步，支持立即同步、暂停/恢复和重置短信游标。连接异常或漂移时，对应号主可能收不到新短信。', 'Sync status and operational controls for each agent service connection (force poll, pause/resume, reset SMS checkpoint).')}
      actions={<Button size="sm" variant="ghost" disabled={connections.loading} onClick={connections.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>} />
    {actionError ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(actionError)}</Notice></div> : null}
    {notice ? <div style={{ marginBottom: 14 }}><Notice tone="good">{notice}</Notice></div> : null}
    <div className="oc-kpis">
      <Kpi label={L('连接数', 'Connections')} icon={Cable} value={connections.data ? list.length : undefined} />
      <Kpi label={L('正常', 'Normal')} icon={BadgeCheck} tone="ok" value={connections.data ? ok : undefined} side={list.length ? <Ring value={ok / list.length * 100} tone={ok === list.length ? 'ok' : 'warn'} /> : undefined} />
      <Kpi label={L('同步告警', 'Sync warnings')} icon={RefreshCw} tone={list.some(c => health(c).tone === 'warn') ? 'warn' : undefined} value={connections.data ? list.filter(c => health(c).tone === 'warn').length : undefined} />
      <Kpi label={L('异常 / 需授权', 'Errors / re-auth')} icon={XCircle} tone={list.some(c => health(c).tone === 'bad') ? 'bad' : undefined} value={connections.data ? list.filter(c => health(c).tone === 'bad').length : undefined} />
    </div>
    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips label={L('按健康状态筛选', 'Filter by health')} value={healthFilter} onChange={setHealthFilter} items={[
          { value: 'all', label: L('全部', 'All'), count: connections.data ? list.length : undefined },
          { value: 'problem', label: L('异常告警', 'Problems'), tone: 'bad', count: connections.data ? problemCount : undefined },
          { value: 'ok', label: L('正常', 'Normal'), tone: 'ok', count: connections.data ? ok : undefined },
          { value: 'paused', label: L('已暂停', 'Paused'), tone: 'warn', count: connections.data ? pausedCount : undefined },
        ]} />
        <span className="oc-grow" />
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索店铺、代理、PC 账号或异常', 'Search shop, agent, PC account or problem')} />
      </div>
      {connections.error ? <div className="oc-panel-body"><ErrorBox error={connections.error} onRetry={connections.reload} /></div> : !connections.data ? <div className="oc-panel-body"><SkeletonRows rows={5} /></div> : !filtered.length ? <Empty icon={Cable} title={list.length ? L('没有符合条件的连接', 'No matching connections') : L('还没有连接', 'No connections yet')} /> :
      <div className="oc-table-wrap"><table className="ol-table"><thead><tr>{!IS_DUPLEX && <th>{L('所属店铺', 'Shop')}</th>}<th>{IS_DUPLEX ? L('供号方', 'Provider') : L('代理', 'Agent')}</th><th>{L('账号', 'Account')}</th><th>{L('状态', 'Status')}</th><th>{L('上次同步', 'Last sync')}</th><th>{L('授权有效至', 'Authorized until')}</th><th>{L('问题 / 漂移告警', 'Problem / drift issues')}</th><th style={{ textAlign: 'right' }}>{L('操作', 'Actions')}</th></tr></thead>
        <tbody>{paged.visible.map(c => {
          const h = health(c);
          const issues = c.openIssues ?? [];
          const issueCount = c.openIssueCount ?? issues.length;
          return <tr key={c.id}>
            {!IS_DUPLEX && <td>{c.shopId ? <ShopBadge shopId={c.shopId} shopName={c.shopName} shopKind={c.shopKind} /> : <span className="ol-muted">—</span>}</td>}
            <td>{c.agentName ?? L('自营', 'Own')}</td>
            <td className="oc-mono">{c.externalAccountId}</td>
            <td><Dot tone={h.tone}>{h.label}</Dot>{c.pollingPausedAt && c.pollingPauseReason ? <span className="oc-cell-sub">{c.pollingPauseReason}</span> : null}</td>
            <td title={formatTime(c.lastSyncedAt)}>{ago(c.lastSyncedAt)}</td>
            <td>{formatTime(c.refreshExpiresAt)}</td>
            <td style={{ maxWidth: 280 }}>
              {c.problem ? <div className="oc-mono" style={{ fontSize: 12 }}><Pill tone={SEVERE_PROBLEMS.has(c.problem) ? 'bad' : 'warn'}>{c.problem}</Pill></div> : null}
              {issues.length > 0 ? <div className="ol-row" style={{ gap: 4, flexWrap: 'wrap', marginTop: c.problem ? 4 : 0 }}>
                {issues.slice(0, 5).map(iss => <a key={`${iss.numberId}:${iss.kind}`} href={`/admin/numbers?search=${encodeURIComponent(iss.phoneNumber)}`} style={{ textDecoration: 'none' }} title={`${iss.kind} · ${formatPhone(iss.phoneNumber)}${iss.leaseStatus ? ` (${iss.leaseStatus})` : ''} · ${formatTime(iss.lastSeenAt)}`}>
                  <Pill tone={iss.kind === 'ACCOUNT_CONFLICT' || iss.leaseStatus === 'ACTIVE' || iss.leaseStatus === 'HELD' ? 'bad' : 'warn'}>
                    {iss.kind} {iss.phoneNumber.slice(-4)}{iss.leaseStatus ? ` · ${iss.leaseStatus}` : ''}
                  </Pill>
                </a>)}
                {issueCount > issues.length && <a href={c.shopId && !IS_DUPLEX ? `/admin/numbers?shopId=${encodeURIComponent(c.shopKind === 'OFFICIAL' ? 'OFFICIAL' : c.shopId)}&upstreamHealth=ISSUE` : '/admin/numbers?upstreamHealth=ISSUE'} className="ol-muted" style={{ fontSize: 11.5 }}>+{issueCount - issues.length}</a>}
              </div> : !c.problem ? <span className="ol-muted">—</span> : null}
            </td>
            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
                <Button size="sm" variant="ghost" disabled={busyId !== null} onClick={() => void runImmediate(c, 'poll')}><RefreshCw size={13} aria-hidden="true" />{busyId === c.id ? L('处理中…', 'Working…') : L('立即同步', 'Sync now')}</Button>
                {c.pollingPausedAt
                  ? <Button size="sm" variant="primary" disabled={busyId !== null} onClick={() => void runImmediate(c, 'resume')}>{L('恢复', 'Resume')}</Button>
                  : <Button size="sm" variant="ghost" disabled={busyId !== null} onClick={() => { setReason(''); setModalError(null); setModal({ kind: 'pause', conn: c }); }}>{L('暂停', 'Pause')}</Button>}
                <Button size="sm" variant="quiet" disabled={busyId !== null} onClick={() => { setReason(''); setModalError(null); setModal({ kind: 'reset', conn: c }); }}>{L('重置短信游标', 'Reset cursor')}</Button>
              </div>
            </td>
          </tr>;
        })}</tbody></table></div>}
      <Pager page={paged.page} pages={paged.pages} total={paged.total} unit={L('条连接', 'connections')} onPage={paged.setPage} />
    </section>
    {filtered.some(c => (c.openIssues?.length ?? 0) > 0) && (
      <div style={{ marginTop: 16 }}>
        <Panel title={L('未解决的上游资源漂移告警 (pc_connection_issues)', 'Open upstream drift issues (pc_connection_issues)')}
          desc={L('每个连接最多展示最近 5 条告警（总条数见上表）；包含 SOURCE_MISSING、ACCOUNT_CONFLICT、RESOURCE_EXPIRED 与 SOURCE_UNAVAILABLE。点击号码前往号码列表处理。', 'Showing up to 5 most recent open issues per connection (exact totals above). Click a number to swap, terminate or re-home.')} pad={false}>
          <div className="oc-table-wrap"><table className="ol-table">
            <thead><tr><th>{L('连接账号', 'Account')}</th><th>{L('号码', 'Number')}</th><th>{L('告警类型', 'Kind')}</th><th>{L('首次发现', 'First seen')}</th><th>{L('最近发现', 'Last seen')}</th><th /></tr></thead>
            <tbody>{filtered.flatMap(c => (c.openIssues ?? []).map(issue => <tr key={`${c.id}:${issue.numberId}:${issue.kind}`}>
              <td className="oc-mono">{c.agentName ?? L('自营', 'Own')} ({c.externalAccountId})</td>
              <td className="oc-num">{formatPhone(issue.phoneNumber)}</td>
              <td><Pill tone={issue.kind === 'ACCOUNT_CONFLICT' || issue.kind === 'SOURCE_MISSING' ? 'bad' : 'warn'}><span className="oc-mono">{issue.kind}</span></Pill></td>
              <td title={formatTime(issue.firstSeenAt)}>{ago(issue.firstSeenAt)}</td>
              <td title={formatTime(issue.lastSeenAt)}>{ago(issue.lastSeenAt)}</td>
              <td style={{ textAlign: 'right' }}>
                <a className="ol-btn ol-btn-ghost ol-btn-sm" href={`/admin/numbers?search=${encodeURIComponent(issue.phoneNumber.replace(/\D/g, ''))}`}>{L('去处理', 'Inspect')}</a>
              </td>
            </tr>))}</tbody>
          </table></div>
        </Panel>
      </div>
    )}
    {modal && <Modal
      title={modal.kind === 'pause' ? L('暂停连接同步', 'Pause connection sync') : L('重置短信游标', 'Reset SMS checkpoint')}
      desc={`${modal.conn.agentName ?? L('自营', 'Own')} · ${modal.conn.externalAccountId}`}
      onClose={() => { if (!modalBusy) setModal(null); }}
      footer={<><Button variant="ghost" disabled={modalBusy} onClick={() => setModal(null)}>{L('取消', 'Cancel')}</Button>
        <Button variant={modal.kind === 'pause' ? 'danger' : 'primary'} disabled={modalBusy || reason.trim().length < 2} onClick={() => void submitModal()}>
          {modalBusy ? L('提交中…', 'Submitting…') : modal.kind === 'pause' ? L('确认暂停', 'Confirm pause') : L('确认重置', 'Confirm reset')}
        </Button></>}>
      <Notice tone="warn">{modal.kind === 'pause'
        ? L('暂停期间该连接不会拉取新短信或号码状态变更，恢复前请谨慎使用。', 'While paused this connection will not pull new SMS or number status updates.')
        : L('将清除当前短信分页扫描游标（保留已完成时间边界），用于排查卡住或漏拉的短信。', 'Clears the scan cursor while preserving the completed time boundary, to recover stalled SMS polling.')}</Notice>
      <Field label={L('原因（记入审计）', 'Reason (audited)')}>
        <textarea className="ol-textarea" rows={2} value={reason} maxLength={200} placeholder={L('填写操作原因（至少 2 个字）', 'Enter reason (at least 2 chars)')} onChange={e => setReason(e.target.value)} />
      </Field>
      {modalError ? <Notice tone="bad">{errorText(modalError)}</Notice> : null}
    </Modal>}
    <PcWebhooksPanel />
  </>;
}

// PinClode receive webhooks: PC pushes new SMS here; the Worker then pulls that connection at once (polling stays as backup).
type PcWebhookItem = Awaited<ReturnType<typeof api.adminPcWebhooks>>['items'][number];
type PcAppWebhook = Awaited<ReturnType<typeof api.adminPcWebhooks>>['app'];
function PcWebhooksPanel() {
  const hooks = useLoad(signal => api.adminPcWebhooks(signal), [], 30000);
  const ago = useAgo();
  const [editing, setEditing] = useState<PcWebhookItem | null>(null);
  const [removing, setRemoving] = useState<PcWebhookItem | null>(null);
  const [removeState, setRemoveState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const confirmRemove = async () => {
    if (!removing || removeState.busy) return;
    setRemoveState({ busy: true });
    try {
      await api.removeAdminPcWebhook(removing.connectionId);
      setRemoving(null);
      setRemoveState({ busy: false });
      hooks.reload();
    } catch (error) {
      setRemoveState({ busy: false, error });
    }
  };
  const status = (h: PcWebhookItem): { tone: Tone; label: string } => !h.configured ? { tone: 'mute', label: L('未配置', 'Not set up') }
    : !h.secretSet ? { tone: 'warn', label: L('已生成地址，等待填写密钥', 'URL issued, waiting for the secret') }
    : h.lastRejectedAt && (!h.lastEventAt || h.lastRejectedAt > h.lastEventAt) && (!h.lastTestAt || h.lastRejectedAt > h.lastTestAt)
      ? { tone: 'bad', label: L(`推送被拒：${h.lastRejectedReason ?? ''}`, `Push rejected: ${h.lastRejectedReason ?? ''}`) }
    : h.lastEventAt || h.lastTestAt ? { tone: 'ok', label: L('推送正常', 'Receiving pushes') } : { tone: 'warn', label: L('等待首次推送', 'Waiting for first push') };
  return <Panel title={L('短信推送（Webhook）', 'SMS push (webhook)')}
    desc={L('PinClode 由平台统一推送：在 PinClode「应用服务 → 应用管理 → 收信 Webhook」填写下面的地址，签名密钥写入服务端 OWNLINE_PC_APP_WEBHOOK_SECRET。代理只需在 PinClode「应用服务 → 短信和彩信」授权接收新短信。收到推送会立刻拉取对应账号，定时拉取只作备份。', 'PinClode pushes for the whole application: enter the URL below under Application services → Application management → Receive webhook, and put the signing secret in OWNLINE_PC_APP_WEBHOOK_SECRET on the server. Agents only authorize "Receive new SMS" under Application services → SMS & MMS. A push triggers an immediate pull of that account; polling remains a backup.')}>
    {hooks.error ? <ErrorBox error={hooks.error} onRetry={hooks.reload} /> : !hooks.data ? <SkeletonRows rows={3} /> : <div className="ol-stack">
      {!hooks.data.publicBaseUrl && <Notice tone="warn">{L('还没有配置公网地址（OWNLINE_PUBLIC_BASE_URL），下面只显示路径；PinClode 需要能从公网访问到它。', 'No public address (OWNLINE_PUBLIC_BASE_URL) is configured, so only the path is shown; PinClode must be able to reach it from the internet.')}</Notice>}
      <AppWebhookStatus app={hooks.data.app} ago={ago} />
      <b style={{ marginTop: 8 }}>{L('旧版账号推送', 'Legacy per-account push')}</b>
      <small className="ol-muted">{L('PinClode 以前按账号配置「接收 Webhook」。已配置的仍然可用，新代理不需要再配置；确认平台推送正常后可以逐个移除。', 'PinClode used to configure receive webhooks per account. Existing ones still work; new agents do not need one. Remove them once the platform push is confirmed working.')}</small>
      {!hooks.data.keyConfigured && <Notice tone="warn">{L('服务端未配置 OWNLINE_PC_WEBHOOK_KEY，旧版推送不能保存签名密钥。', 'OWNLINE_PC_WEBHOOK_KEY is not configured on the server, so legacy secrets cannot be saved.')}</Notice>}
      {!hooks.data.items.length ? <Empty icon={Cable} title={L('还没有代理连接', 'No agent connections yet')} /> : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
        <th>{L('代理', 'Agent')}</th><th>{L('PC 账号', 'PC account')}</th><th>{L('状态', 'Status')}</th><th>{L('回调地址', 'Callback URL')}</th><th>{L('最近推送', 'Last push')}</th><th /></tr></thead>
        <tbody>{hooks.data.items.map(h => { const s = status(h); const last = [h.lastEventAt, h.lastTestAt].filter(Boolean).sort().pop() ?? null; return <tr key={h.connectionId}>
          <td>{h.agentName ?? '—'}</td><td className="oc-mono">{h.subject}</td><td><Dot tone={s.tone}>{s.label}</Dot></td>
          <td>{h.callbackUrl ? <span className="ol-row" style={{ gap: 6 }}><code className="oc-mono" style={{ overflowWrap: 'anywhere', fontSize: 12 }}>{h.callbackUrl}</code><CopyButton text={h.callbackUrl} /></span> : <span className="ol-muted">{L('保存密钥后生成', 'Issued after saving a secret')}</span>}</td>
          <td title={formatTime(last)}>{last ? ago(last) : '—'}</td>
          <td><span className="ol-row" style={{ gap: 6 }}><Button size="sm" variant="ghost" disabled={!hooks.data!.keyConfigured} onClick={() => setEditing(h)}>{h.configured ? L('更换密钥', 'Replace secret') : L('填写密钥', 'Add secret')}</Button>
            {h.configured && <Button size="sm" variant="quiet" onClick={() => { setRemoveState({ busy: false }); setRemoving(h); }}>{L('移除', 'Remove')}</Button>}</span></td></tr>; })}</tbody></table></div>}
    </div>}
    {editing && <PcWebhookSecretModal item={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); hooks.reload(); }} />}
    {removing && <Modal title={L('移除短信推送', 'Remove SMS push')} desc={`${removing.agentName ?? ''} · ${removing.subject}`} onClose={() => { if (!removeState.busy) setRemoving(null); }}
      footer={<><Button variant="ghost" disabled={removeState.busy} onClick={() => setRemoving(null)}>{L('取消', 'Cancel')}</Button><Button variant="danger" disabled={removeState.busy} onClick={() => void confirmRemove()}>{removeState.busy ? L('正在移除…', 'Removing…') : L('移除', 'Remove')}</Button></>}>
      <Notice tone="warn">{L('移除后这个账号只靠主动拉取收短信；之后再填密钥会生成新的回调地址，需要到 PinClode 重新填写。', 'After removal this account relies on polling only; adding a secret again issues a new callback URL that must be re-entered in PinClode.')}</Notice>
      {removeState.error ? <div style={{ marginTop: 10 }}><Notice tone="bad">{errorText(removeState.error)}</Notice></div> : null}
    </Modal>}
  </Panel>;
}

function AppWebhookStatus({ app, ago }: { app: PcAppWebhook; ago: (value: string) => string }) {
  const lastOk = [app.lastEventAt, app.lastTestAt].filter(Boolean).sort().pop() ?? null;
  const tone: Tone = !app.secretConfigured ? 'warn' : app.lastRejectedAt && (!lastOk || app.lastRejectedAt > lastOk) ? 'bad' : lastOk ? 'ok' : 'warn';
  const label = !app.secretConfigured ? L('未配置签名密钥', 'Signing secret not configured')
    : tone === 'bad' ? L(`推送被拒：${app.lastRejectedReason ?? ''}`, `Push rejected: ${app.lastRejectedReason ?? ''}`)
    : lastOk ? L('推送正常', 'Receiving pushes') : L('等待首次推送', 'Waiting for first push');
  return <div className="oc-panel ol-stack" style={{ padding: 16, gap: 8 }}>
    <span className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}><b>{L('平台收信 Webhook', 'Platform receive webhook')}</b><Dot tone={tone}>{label}</Dot></span>
    <span className="ol-row" style={{ gap: 6 }}><code className="oc-mono" style={{ overflowWrap: 'anywhere', fontSize: 12 }}>{app.callbackUrl}</code><CopyButton text={app.callbackUrl} /></span>
    {!app.secretConfigured && <Notice tone="warn">{L('把 PinClode 显示的签名密钥写入服务端环境变量 OWNLINE_PC_APP_WEBHOOK_SECRET 并重启 API，地址才会开始接收。', 'Put the signing secret PinClode shows into OWNLINE_PC_APP_WEBHOOK_SECRET on the server and restart the API before this address accepts pushes.')}</Notice>}
    <small className="ol-muted">
      {L('最近推送', 'Last push')} {app.lastEventAt ? ago(app.lastEventAt) : '—'} · {L('最近测试', 'Last test')} {app.lastTestAt ? ago(app.lastTestAt) : '—'}
      {app.lastUnmatchedAt ? <> · {L(`最近一次推送找不到对应账号 ${ago(app.lastUnmatchedAt)}`, `Last unmatched push ${ago(app.lastUnmatchedAt)}`)}</> : null}
      {' · '}{L('状态从 API 启动起统计；在 PinClode 发送测试可以立即核对。', 'Status counts since the API started; send a test from PinClode to check right away.')}
    </small>
  </div>;
}

function PcWebhookSecretModal({ item, onClose, onDone }: { item: PcWebhookItem; onClose: () => void; onDone: () => void }) {
  const [secret, setSecret] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const save = async () => { setState({ busy: true }); try { await api.saveAdminPcWebhook(item.connectionId, secret.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={L('填写 Webhook 签名密钥', 'Webhook signing secret')} desc={`${item.agentName ?? ''} · PC ${item.subject}`} onClose={onClose}
    footer={<><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button disabled={state.busy || secret.trim().length < 8} onClick={() => void save()}>{state.busy ? L('正在保存…', 'Saving…') : L('保存', 'Save')}</Button></>}>
    <Notice>{L('密钥加密保存，保存后不会再显示。将这个账号的回调地址填入同一个 PinClode 账号；号码收到短信后会自动推送，本页收到有效回调后会显示“推送正常”。', 'The secret is stored encrypted and never shown again. Set this account\'s callback URL in the same PinClode account. When a number receives an SMS, PinClode pushes automatically; a verified callback changes the status here to "Receiving pushes".')}</Notice>
    <Field label={L('签名密钥', 'Signing secret')}><input className="ol-input" type="password" autoComplete="off" value={secret} onChange={event => setSecret(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

// ---------------------------------------------------------------- 投递记录
function Deliveries() {
  useTitle(L('投递记录', 'Deliveries'));
  const outcomeParam = useQueryParam('outcome');
  const searchParam = useQueryParam('search');
  const [outcome, setOutcome] = useState<keyof typeof OUTCOME | ''>((outcomeParam as keyof typeof OUTCOME) || '');
  const [term, setTerm] = useState(searchParam);
  const [search, setSearch] = useState(searchParam.trim());
  useEffect(() => { setOutcome((outcomeParam as keyof typeof OUTCOME) || ''); }, [outcomeParam]);
  useEffect(() => { setTerm(searchParam); setSearch(searchParam.trim()); }, [searchParam]);
  useEffect(() => { const t = window.setTimeout(() => setSearch(term.trim()), 300); return () => window.clearTimeout(t); }, [term]);
  const deliveries = useCursorList(
    (cursor, signal) => api.adminDeliveries({ outcome: outcome || undefined, search: search || undefined, cursor }, signal),
    [outcome, search],
  );
  // Avoid double-fetching on mount: reuse the unfiltered first page when no filter/search is active,
  // and only fetch an unfiltered batch if the user deep-linked directly into a filtered view.
  const isUnfiltered = !outcome && !search;
  const [summaryCache, setSummaryCache] = useState<Awaited<ReturnType<typeof api.adminDeliveries>> | null>(null);
  useEffect(() => {
    if (isUnfiltered && deliveries.data) setSummaryCache(deliveries.data);
  }, [isUnfiltered, deliveries.data]);
  const summaryFallback = useLoad(
    signal => (isUnfiltered || summaryCache) ? Promise.resolve(summaryCache) : api.adminDeliveries({}, signal),
    [isUnfiltered],
  );
  const effectiveSummary = (isUnfiltered ? deliveries.data : null) ?? summaryCache ?? summaryFallback.data;
  const [error, setError] = useState<unknown>(null);
  const [retrying, setRetrying] = useState('');
  const ago = useAgo();
  const retry = async (provider: string, id: string) => {
    setError(null); setRetrying(id);
    try {
      await api.retryDelivery(provider, id);
      deliveries.reload();
      if (!isUnfiltered) {
        setSummaryCache(null);
        summaryFallback.reload();
      }
    } catch (failure) { setError(failure); }
    finally { setRetrying(''); }
  };
  const sample = effectiveSummary?.items ?? [];
  const dist: StackRow[] = (Object.keys(OUTCOME) as (keyof typeof OUTCOME)[]).map(k => ({ key: k, label: OUTCOME[k].label, value: sample.filter(d => d.outcome === k).length, tone: OUTCOME[k].tone }));
  const counted = sample.filter(d => d.outcome !== 'NO_LEASE').length;
  const rate = counted ? sample.filter(d => d.outcome === 'DELIVERED').length / counted * 100 : 100;
  const items = deliveries.items ?? [];
  return <>
    <PageHead eyebrow={L('运维', 'Operations')} title={L('投递记录', 'Deliveries')} lead={L('代理连接收到的短信是否投给了当时的号主。租期内的全部短信都投给号主；不在任何租期内的短信不会给任何买家。', 'Whether messages received on agent connections reached the owner at the time. Everything within a term goes to the owner; messages outside any term go to no one.')} />
    {error ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(error)}</Notice></div> : null}
    <div className="oc-grid">
      <Panel span={4} title={L('投递成功率', 'Delivery success rate')} desc={L('最近一批记录，不含“当时无号主”', 'Latest batch, excluding "No owner at the time"')}>{!effectiveSummary ? <SkeletonRows /> : <div className="ol-row" style={{ gap: 18 }}>
        <Ring value={rate} size={96} tone={rate >= 95 ? 'ok' : rate >= 85 ? 'warn' : 'bad'} /><div><div className="oc-big" style={{ margin: 0 }}><b>{counted}</b><span>{L('条需要投递', 'to deliver')}</span></div><p className="ol-muted" style={{ fontSize: 13, marginTop: 6 }}>{sample.length} {L('条记录中', 'records')}</p></div></div>}</Panel>
      <Panel span={8} title={L('结果分布', 'Outcomes')}>{!effectiveSummary ? <SkeletonRows /> : <><StackBar rows={dist} /><Legend rows={dist} /></>}</Panel>
    </div>
    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips label={L('按结果筛选', 'Filter by outcome')} value={outcome} onChange={setOutcome} items={[{ value: '', label: L('全部', 'All') }, ...(Object.keys(OUTCOME) as (keyof typeof OUTCOME)[]).map(k => ({ value: k as keyof typeof OUTCOME | '', label: OUTCOME[k].label, tone: OUTCOME[k].tone }))]} />
        <span className="oc-grow" />
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索号码数字或外部消息 ID', 'Search phone digits or message ID')} />
      </div>
      {deliveries.error ? <div className="oc-panel-body"><ErrorBox error={deliveries.error} onRetry={deliveries.reload} /></div> : !deliveries.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={Send} title={search || outcome ? L('没有符合条件的记录', 'No matching records') : L('没有记录', 'No records')} /> :
        <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('时间', 'Time')}</th><th>{L('号码', 'Numbers')}</th><th>{L('结果', 'Outcome')}</th><th>{L('号主', 'Owner')}</th><th>{L('尝试', 'Attempts')}</th><th>{L('最后错误', 'Last error')}</th><th /></tr></thead>
          <tbody>{items.map(item => <tr key={`${item.provider}:${item.externalMessageId}`}><td title={formatTime(item.occurredAt)}>{ago(item.occurredAt)}</td><td className="oc-num">{formatPhone(item.number)}</td>
            <td><Dot tone={OUTCOME[item.outcome].tone}>{OUTCOME[item.outcome].label}</Dot></td><td>{item.buyer ?? <span className="ol-muted">—</span>}</td><td>{item.attempts}</td>
            <td className="oc-mono" style={{ fontSize: 12, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }} title={item.lastError ?? undefined}>{item.lastError ?? '—'}</td>
            <td style={{ textAlign: 'right' }}>{(item.retryable ?? item.outcome === 'FAILED') && <Button size="sm" variant="ghost" disabled={retrying === item.externalMessageId} onClick={() => void retry(item.provider, item.externalMessageId)}><RotateCcw size={13} aria-hidden="true" />{retrying === item.externalMessageId ? L('正在重试…', 'Retrying…') : item.outcome === 'DELIVERED' ? L('重试转发', 'Retry forwarding') : L('重试', 'Retry')}</Button>}</td></tr>)}</tbody></table></div>}
      <More list={deliveries} />
    </section>
  </>;
}

