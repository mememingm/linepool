import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle, ArrowLeftRight, BadgeCheck, Ban, CalendarClock, Cable, CheckCircle2, Coins, CreditCard, Download, FileText, Gift,
  LayoutDashboard, Lock, MoveRight, Phone, ReceiptText, RefreshCw, Repeat, Server, Unlock,
  ChartNoAxesColumn, MessageSquareText, Power, Layers,
  RotateCcw, Send, ShieldAlert, Smartphone, Store, TimerReset, Trash2, UserPlus, Users as UsersIcon, XCircle,
} from 'lucide-react';
import type { OwnlineAdminNumber, OwnlineAdminOverviewSegment, OwnlineNumberStatus, OwnlineAgentPlan, OwnlineAgentPlanInput } from '@linepool/contracts/ownline';
import { api, errorText, idempotencyKey } from '../api';
import { loginHref, logout, useSession } from '../session';
import { Button, Card, CopyButton, ErrorBox, Field, Modal, Notice, formatPhone, formatTime, go, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import { ConsoleLoading, ConsoleShell, type NavGroup, type PaletteHit } from '../console/Shell';
import {
  AlertList, Bars, Chips, Dot, Empty, Kpi, Legend, PageHead, Panel, Pill, Ring, SearchField, Segmented, SkeletonRows, Sparkline, StackBar, Track,
  exportCsv, greeting, todayLine, useAgo, useQueryParam, type AlertItem, type StackRow, type Tone,
} from '../console/kit';
import { AdminRechargeRecords } from '../payment/AdminRechargeRecords';
import { HostingContribution, ShopPayments } from './AdminShopPayments';
import { Campaigns } from './AdminCampaigns';
import { AdminAnalytics } from './AdminAnalytics';
import { AdminAppAnalytics } from './AdminAppAnalytics';
import { AdminFeedback } from './AdminFeedback';
import { AdminRecharges } from './AdminRecharges';
import { AdminUserDetailDrawer } from './AdminUserDetail';
import { AdminOfficialPricing } from './AdminOfficialPricing';
import { AdminAudit } from './AdminAudit';
import { AdminTeamsPage } from './AdminTeams';
import { L } from '../i18n';
import { IS_DUPLEX } from '../brand';
import { DuplexLogin, DuplexSendKpis, DuplexSendTrend, SendLog, SendSettings, TierPrices, VoiceNumberModal, duplexAlerts, type DuplexStats } from './DuplexAdmin';
import { centsFromInput, dollarsForInput, usd } from '../money';

const NAV: NavGroup[] = [
  { label: L('经营', 'Business'), items: [
    { path: '/admin', label: L('总览', 'Overview'), icon: LayoutDashboard, desc: L('今天的经营情况和待办', 'Today\'s business and to-dos') },
    { path: '/admin/analytics', label: L('数据', 'Analytics'), icon: ChartNoAxesColumn, desc: L('官方网页转化、渠道和活动成效', 'Official web conversions, channels and campaigns') },
    { path: '/admin/orders', label: L('订单', 'Orders'), icon: ReceiptText, desc: IS_DUPLEX ? L('租号、续费与功能档位订单', 'Rentals, renewals and tier orders') : L('租号、续费和叠加包订单', 'Rentals, renewals and SMS pack orders') },
    { path: '/admin/users', label: L('用户', 'Users'), icon: UsersIcon, desc: L('注册用户和余额', 'Registered users and balances') },
    { path: '/admin/campaigns', label: L('活动', 'Campaigns'), icon: Gift, desc: L('体验号、兑换码、邀请奖励和首充赠送', 'Trial numbers, gift codes, invite and first top-up bonus') },
    { path: '/admin/feedback', label: L('反馈', 'Feedback'), icon: MessageSquareText, desc: L('用户在 App 里发来的意见反馈', 'Feedback users send from the app') },
    { path: '/admin/hosting', label: L('托管贡献', 'Hosting contribution'), icon: Server, desc: L('OwnLine 卖出的号码给 PinClode 带来多少托管费', 'PinClode hosting kept alive by numbers sold on OwnLine') },
  ] },
  { label: L('资源', 'Resources'), items: [
    { path: '/admin/numbers', label: L('号码', 'Numbers'), icon: Smartphone, desc: L('所有号码与重新上架', 'All numbers and relisting') },
    { path: '/admin/shops', label: L('店铺', 'Shops'), icon: Store, desc: L('官方店铺与代理店铺', 'Official and agent shops') },
    { path: '/admin/shop-payments', label: L('代理收款', 'Agent payments'), icon: CreditCard, desc: L('代理申请开通自己的 USDT 收款', 'Agent applications for their own USDT merchant') },
    { path: '/admin/plan-durations', label: L('套餐时长', 'Plan durations'), icon: CalendarClock, desc: L('开放或关闭租用和保号时长', 'Enable or disable rental and retention durations') },
  ] },
  { label: L('运维', 'Operations'), items: [
    { path: '/admin/connections', label: L('服务连接', 'Service connections'), icon: Cable, desc: L('每个代理的服务连接同步状态与漂移告警', 'Sync status and drift alerts for each service connection') },
    { path: '/admin/deliveries', label: L('投递记录', 'Deliveries'), icon: Send, desc: L('短信是否投给了当时的号主', 'Whether each SMS reached the owner at the time') },
    { path: '/admin/audit', label: L('审计日志', 'Audit log'), icon: FileText, desc: L('所有高危运维操作的不可篡改审计记录', 'Immutable read-only audit trail of admin actions') },
  ] },
];
/** Duplex: self-owned provider model — no agent white-label payments, web analytics, or PinClode hosting report. */
const DUPLEX_HIDDEN = new Set(['/admin/analytics', '/admin/hosting', '/admin/shop-payments']);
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
  const [overviewSegment, setOverviewSegment] = useState<OwnlineAdminOverviewSegment>('ALL');
  const [overviewRange, setOverviewRange] = useState<7 | 14 | 30>(14);
  const overview = useLoad(
    signal => api.adminOverview(signal, IS_DUPLEX ? overviewRange : undefined, IS_DUPLEX ? overviewSegment : undefined),
    [overviewRange, overviewSegment],
    isOverview ? 30000 : undefined,
  );
  const sending = useLoad(signal => IS_DUPLEX ? api.duplexStats(signal) : Promise.resolve(undefined), [], isOverview ? 30000 : undefined);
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
      { key: 'o', label: L(`在订单中搜索 "${t}"`, `Search orders for "${t}"`), sub: L('订单号或号码', 'Order no. or number'), href: `/admin/orders?search=${encodeURIComponent(t)}`, icon: ReceiptText },
      { key: 'u', label: L(`在用户中搜索 "${t}"`, `Search users for "${t}"`), sub: L('邮箱、昵称或 U 编号', 'Email, name or U-ID'), href: `/admin/users?search=${encodeURIComponent(t)}`, icon: UsersIcon },
    ];
  };
  const groups = ACTIVE_NAV.map(g => ({ ...g, items: g.items.map(item => item.path === '/admin' ? { ...item, badge: alerts.filter(a => a.tone !== 'info').length || undefined } : item) }));
  const pages: Record<string, ReactNode> = {
    '/admin': <Overview overview={overview} alerts={alerts} name={name} sending={IS_DUPLEX ? sending.data : undefined} segment={overviewSegment} onSegmentChange={setOverviewSegment} range={overviewRange} onRangeChange={setOverviewRange} />, '/admin/users': <Users />, '/admin/numbers': <Numbers counts={o?.numbers} overviewSegment={overviewSegment} />, '/admin/orders': <Orders />,
    '/admin/shops': <Shops />, '/admin/connections': <Connections />, '/admin/deliveries': <Deliveries />, '/admin/plan-durations': <PlanDurations />,
    '/admin/shop-payments': <ShopPayments />, '/admin/campaigns': <Campaigns />, '/admin/hosting': <HostingContribution />,
    '/admin/analytics': <AdminAnalytics />, '/admin/feedback': <AdminFeedback />,
    '/admin/official-pricing': <AdminOfficialPricing />,
    '/admin/audit': <AdminAudit />,
    ...(IS_DUPLEX ? {
      '/admin/recharges': <AdminRecharges />,
      '/admin/app-analytics': <AdminAppAnalytics />,
      '/admin/sms': <SendLog />,
      '/admin/send-settings': <SendSettings />,
      '/admin/tiers': <TierPrices />,
      '/admin/teams': <AdminTeamsPage />,
    } : {}),
  };
  for (const hidden of IS_DUPLEX ? DUPLEX_HIDDEN : []) delete pages[hidden];
  return <ConsoleShell area={L('管理后台', 'Admin')} brandHref="/admin" groups={groups} current={pages[path] ? path : '/admin'} alerts={alerts} search={search}
    onRefresh={() => { overview.reload(); sending.reload(); setTick(v => v + 1); }} user={{ name, sub: L('管理员', 'Administrator') }} onLogout={() => void logout(IS_DUPLEX ? '/admin' : '/')}
    status={<div className="oc-status"><strong><i className="oc-status-dot" data-tone={alerts.some(a => a.tone === 'bad') ? 'bad' : alerts.length ? 'warn' : 'ok'} aria-hidden="true" />{alerts.some(a => a.tone === 'bad') ? L('有紧急事项', 'Urgent items') : alerts.length ? L(`${alerts.length} 项待办`, `${alerts.length} to-dos`) : L('运行正常', 'All systems normal')}</strong>
      {IS_DUPLEX && <span>{L('今日发信 ·', 'SMS today ·')} {sending.data ? sending.data.today.total : '—'}</span>}
      <span>{L('今日订单 ·', 'Orders today ·')} {o ? o.today.rentals + o.today.renewals + (o.today.holdExtends ?? 0) + (IS_DUPLEX ? 0 : o.today.packs) : '—'}</span><span>{L('今日消费 ·', 'Spent today ·')} {usd(o?.today.cashSpent ?? o?.today.points)}</span></div>}>
    <div key={tick} style={{ display: 'contents' }}>{pages[path] ?? <Empty icon={AlertTriangle} title={L('页面不存在', 'Page not found')} action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/admin">{L('回到总览', 'Back to overview')}</a>} />}</div>
  </ConsoleShell>;
}

// ---------------------------------------------------------------- 总览
function Overview({ overview, alerts, name, sending, segment, onSegmentChange, range, onRangeChange }: {
  overview: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.adminOverview>>>>;
  alerts: AlertItem[];
  name: string;
  sending?: DuplexStats;
  segment: OwnlineAdminOverviewSegment;
  onSegmentChange: (seg: OwnlineAdminOverviewSegment) => void;
  range: 7 | 14 | 30;
  onRangeChange: (r: 7 | 14 | 30) => void;
}) {
  useTitle(L('总览', 'Overview'));
  const [metric, setMetric] = useState<'orders' | 'cashSpent' | 'cashRecharged'>('orders');
  const o = overview.data;
  const daily = o?.daily ?? [];
  const rangeDaily = useMemo(() => daily.slice(-range), [daily, range]);
  const weekDaily = useMemo(() => daily.slice(-7), [daily]);
  const sparkOrders = weekDaily.map(d => IS_DUPLEX ? (segment === 'B2B' ? (d.entitlementOrders ?? 0) : d.orders + (segment === 'ALL' ? (d.entitlementOrders ?? 0) : 0)) : d.orders);
  const sparkCashSpent = weekDaily.map(d => IS_DUPLEX ? (segment === 'B2B' ? (d.entitlementSpent ?? 0) : d.cashSpent + (segment === 'ALL' ? (d.entitlementSpent ?? 0) : 0)) : d.cashSpent);
  const weekOrdersTotal = sparkOrders.reduce((s, v) => s + v, 0);
  const weekCashTotal = sparkCashSpent.reduce((s, v) => s + v, 0);
  const trend = useMemo(() => rangeDaily.map((d, i, all) => ({
    key: d.day,
    label: d.day.slice(5).replace('-', '/'),
    tip: d.day,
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
    { key: 'RENT', label: KIND.RENT.label, value: win.rentals, tone: KIND.RENT.tone },
    { key: 'RENEW', label: KIND.RENEW.label, value: win.renewals, tone: KIND.RENEW.tone },
    { key: 'HOLD_EXTEND', label: KIND.HOLD_EXTEND.label, value: win.holdExtends, tone: KIND.HOLD_EXTEND.tone },
    ...(!IS_DUPLEX && win.packs > 0 ? [{ key: 'SMS_PACK', label: KIND.SMS_PACK.label, value: win.packs, tone: KIND.SMS_PACK.tone }] : []),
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
    <PageHead eyebrow={todayLine()} title={<>{greeting()}，<em>{name}</em></>}
      lead={!o ? L('正在汇总今天的情况…', 'Summarizing today\'s business…') : urgent ? L(<>有 <b>{urgent}</b> 项紧急事项需要处理。</>, <><b>{urgent}</b> urgent items need attention.</>) : alerts.length ? L('没有紧急事项，下面有几项待办。', 'Nothing urgent, a few to-dos below.') : L('一切正常，今天还没有需要处理的事。', 'All good — nothing to handle today.')}
      actions={<>
        {IS_DUPLEX && <Segmented label={L('业务口径', 'Business segment')} value={segment} onChange={onSegmentChange} options={[
          { value: 'ALL' as OwnlineAdminOverviewSegment, label: L('全部', 'All') },
          { value: 'RETAIL' as OwnlineAdminOverviewSegment, label: L('官店零售', 'Retail') },
          { value: 'B2B' as OwnlineAdminOverviewSegment, label: L('B2B 团队', 'B2B Teams') },
        ]} />}
        <a className="ol-btn ol-btn-ghost ol-btn-md" href="/admin/orders"><ReceiptText size={15} aria-hidden="true" />{L('全部订单', 'All orders')}</a>
        <a className="ol-btn ol-btn-primary ol-btn-md" href="/admin/users"><Coins size={15} aria-hidden="true" />{L('用户与余额', 'Users & balance')}</a>
      </>} />
    {overview.error && !o ? <ErrorBox error={overview.error} onRetry={overview.reload} /> : <>
      {IS_DUPLEX && <DuplexSendKpis stats={sending} />}
      <div className="oc-kpis">
        <Kpi label={L('今日租号', 'Rentals today')} icon={Smartphone} tone="seal" value={o?.today.rentals} href="/admin/orders?kind=RENT" side={<Sparkline values={sparkOrders} />} foot={<span>{L(`近 7 天完成 ${weekOrdersTotal} 单`, `${weekOrdersTotal} completed, last 7 days`)}</span>} />
        <Kpi label={L('今日续费', 'Renewals today')} icon={Repeat} tone="info" value={o?.today.renewals} href="/admin/orders?kind=RENEW" foot={<span>{L(`今日保号 ${o?.today.holdExtends ?? 0} 单`, `${o?.today.holdExtends ?? 0} holds today`)}</span>} />
        <Kpi label={L('今日充值实收', 'Recharged today')} icon={CreditCard} tone="ok" money value={o ? (o.today.cashRecharged ?? 0) : undefined} href={IS_DUPLEX ? (segment !== 'ALL' ? `/admin/recharges?segment=${segment}` : '/admin/recharges') : '/admin/orders'} foot={<span>{L(`近 ${range} 天实收 ${usd(win.cashRecharged)}`, `Last ${range}d ${usd(win.cashRecharged)}`)}</span>} />
        <Kpi label={IS_DUPLEX && segment === 'B2B' ? L('今日 B2B 买档消费', 'B2B entitlement today') : L('今日余额现金消费', 'Cash spent today')} icon={Coins} tone="warn" money value={todayCashCombined} side={<Sparkline values={sparkCashSpent} />} foot={<span>{L('近 7 天现金', 'Last 7d cash')} {usd(weekCashTotal)}{(o?.today.bonusSpent ?? 0) > 0 ? L(` · 赠金抵扣 ${usd(o?.today.bonusSpent)}`, ` · bonus ${usd(o?.today.bonusSpent)}`) : ''}{IS_DUPLEX && segment === 'ALL' && (o?.today.entitlementSpent ?? 0) > 0 ? L(` · 含 B2B ${usd(o?.today.entitlementSpent)}`, ` · incl. B2B ${usd(o?.today.entitlementSpent)}`) : ''}</span>} />
      </div>
      <Panel title={L(`财务五项对账（近 ${range} 天）`, `5-way finance reconciliation (last ${range} days)`)}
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
              <a href={IS_DUPLEX ? `/admin/recharges?onlyReview=1${segment !== 'ALL' ? `&segment=${segment}` : ''}` : '/admin/orders'} style={{ color: 'inherit', textDecoration: 'underline' }}>
                {L(`${win.disputeCount} 笔异常`, `${win.disputeCount} exceptions`)}
              </a>
              {disabledDisputeUsers > 0 ? L(` · 禁用 ${disabledDisputeUsers} 人`, ` · ${disabledDisputeUsers} disabled`) : ''}
            </span>
          </div>
        </div>}
      </Panel>
      {IS_DUPLEX && b2b && (
        <Panel title={L(`B2B 团队财务概览（近 ${range} 天）`, `B2B team finance summary (last ${range} days)`)}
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
        </Panel>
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
  return <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('订单号', 'Order no.')}</th><th>{L('买家', 'Buyer')}</th><th>{L('类型', 'Type')}</th><th>{L('号码', 'Numbers')}</th><th>{L('内容', 'Details')}</th><th>{L('金额', 'Amount')}</th><th>{L('状态', 'Status')}</th><th>{L('时间', 'Time')}</th></tr></thead>
    <tbody>{rows.map(order => { const k = KIND[order.kind]; const s = ORDER_STATUS[order.status]; return <tr key={order.id}>
      <td className="oc-mono">{order.orderNo}</td><td>{order.buyer}</td><td><Dot tone={k.tone}>{k.label}</Dot></td><td className="oc-num">{formatPhone(order.number)}</td>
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
    setCursor(first.data?.nextCursor ?? null);
    setBusy(false);
    setMoreError(null);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first.data, ...deps]);
  const more = async () => {
    if (!cursor || busy) return;
    const gen = genRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true); setMoreError(null);
    try {
      const next = await load(cursor, controller.signal);
      if (controller.signal.aborted || genRef.current !== gen) return;
      setExtra(e => [...e, ...next.items]);
      setCursor(next.nextCursor);
    } catch (err) {
      if (!controller.signal.aborted && genRef.current === gen) setMoreError(err);
    } finally {
      if (genRef.current === gen) {
        if (abortRef.current === controller) abortRef.current = null;
        setBusy(false);
      }
    }
  };
  return { ...first, items: first.data ? [...first.data.items, ...extra] : undefined, hasMore: !!cursor, more, busy, moreError };
}
function More({ list }: { list: { hasMore: boolean; busy: boolean; moreError?: unknown; more: () => Promise<void> } }) {
  return <>
    {list.moreError ? <div className="oc-panel-body"><Notice tone="bad">{errorText(list.moreError)}</Notice></div> : null}
    {list.hasMore ? <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={list.busy} onClick={() => void list.more()}>{list.busy ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button></div> : null}
  </>;
}

// ---------------------------------------------------------------- 用户
function Users() {
  const search = useQueryParam('search');
  return IS_DUPLEX ? <DuplexUsers key={search} /> : <OwnlineUsers key={search} />;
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
  const [grant, setGrant] = useState<{ id: string; label: string; balance: number } | null>(null);
  const [statusTarget, setStatusTarget] = useState<{ id: string; label: string; status: string } | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [drawerTick, setDrawerTick] = useState(0);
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
    />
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
                        {user.status === 'DISABLED' ? <Pill tone="bad">{L('已禁用', 'Disabled')}</Pill> : null}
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
                      <Button size="sm" variant="quiet" disabled={user.status === 'DISABLED'} title={user.status === 'DISABLED' ? L('已禁用账号不能操作余额', 'Cannot adjust balance on disabled user') : undefined} onClick={() => setGrant({ id: user.id, label: `${user.publicNo} ${user.displayName}`, balance: user.balance })}>
                        <Coins size={13} aria-hidden="true" />{L('余额调整', 'Balance')}
                      </Button>
                    )}
                    <Button size="sm" variant={user.status === 'DISABLED' ? 'primary' : 'quiet'} onClick={() => setStatusTarget({ id: user.id, label: `${user.publicNo} ${user.displayName}`, status: user.status })}>
                      {user.status === 'DISABLED' ? <><CheckCircle2 size={13} aria-hidden="true" />{L('解封', 'Enable')}</> : <><Ban size={13} aria-hidden="true" />{L('禁用', 'Disable')}</>}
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
    {grant && <GrantModal target={grant} onClose={() => setGrant(null)} onDone={() => { setGrant(null); users.reload(); setDrawerTick(v => v + 1); }} />}
    {statusTarget && <UserStatusModal target={statusTarget} onClose={() => setStatusTarget(null)} onDone={() => { setStatusTarget(null); users.reload(); setDrawerTick(v => v + 1); }} />}
  </>;
}

function UserStatusModal({ target, onClose, onDone }: { target: { id: string; label: string; status: string }; onClose: () => void; onDone: () => void }) {
  const nextStatus = target.status === 'DISABLED' ? 'ACTIVE' : 'DISABLED';
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => {
    setState({ busy: true });
    try {
      await api.setAdminUserStatus(target.id, { status: nextStatus, reason: reason.trim() });
      onDone();
    } catch (error) { setState({ busy: false, error }); }
  };
  return <Modal
    title={nextStatus === 'DISABLED' ? L(`禁用账号 · ${target.label}`, `Disable account · ${target.label}`) : L(`解封账号 · ${target.label}`, `Re-enable account · ${target.label}`)}
    desc={L('操作将记入审计日志', 'This action is recorded in the audit log')}
    seal={nextStatus === 'DISABLED' ? '禁' : '启'}
    onClose={() => { if (!state.busy) onClose(); }}
    footer={<>
      <Button variant="ghost" disabled={state.busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button variant={nextStatus === 'DISABLED' ? 'danger' : 'primary'} disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>
        {state.busy ? L('提交中…', 'Working…') : nextStatus === 'DISABLED' ? L('确认禁用', 'Confirm disable') : L('确认解封', 'Confirm enable')}
      </Button>
    </>}>
    <div className="ol-stack">
      <Notice tone={nextStatus === 'DISABLED' ? 'bad' : 'info'}>
        {nextStatus === 'DISABLED'
          ? L('禁用后将立刻清除该用户所有登录会话，并触发其名下 VOICE 号码的 SIP 凭证吊销；禁用期间无法发放或调整余额。', 'Disabling immediately revokes all active sessions and triggers SIP credential revocation on VOICE leases. Balance adjustments are blocked while disabled.')
          : L('解封后该用户可重新登录并恢复正常使用（适用于误封或拒付争议胜诉后恢复）。', 'Re-enabling allows the user to sign in and resume service (e.g. after resolving a dispute).')}
      </Notice>
      <Field label={L('原因（必填，至少 3 个字，记入审计）', 'Reason (required, min 3 chars, audited)')}>
        <textarea className="ol-textarea" rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder={nextStatus === 'DISABLED' ? L('例如：拒付风控/滥用封禁', 'e.g. abuse / chargeback risk') : L('例如：Stripe 争议胜诉解封', 'e.g. Stripe dispute won')} />
      </Field>
      {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
    </div>
  </Modal>;
}

function OwnlineUsers() {
  useTitle(L('用户', 'Users'));
  const initial = useQueryParam('search');
  const [term, setTerm] = useState(initial);
  const [search, setSearch] = useState(initial);
  useEffect(() => { const t = window.setTimeout(() => setSearch(term.trim()), 300); return () => window.clearTimeout(t); }, [term]);
  const users = useCursorList((cursor, signal) => api.adminUsers({ search, cursor }, signal), [search]);
  const [grant, setGrant] = useState<{ id: string; label: string; balance: number } | null>(null);
  const ago = useAgo();
  const items = users.items ?? [];
  const balance = items.reduce((s, u) => s + u.balance, 0);
  const maxBalance = Math.max(1, ...items.map(u => u.balance));
  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('用户', 'Users')} lead={L('官方范围用户自己充值，管理员可以发放赠送金；代理店买家的余额由店主充值。', 'Official-scope users top up themselves and admins can grant bonus; agent shop owners top up their buyers.')} />
    <div className="oc-kpis">
      <Kpi label={L('已加载用户', 'Users loaded')} icon={UsersIcon} value={users.items ? items.length : undefined} foot={<span>{users.hasMore ? L('还有更多，可在下方加载', 'More available below') : L('全部用户', 'All users')}</span>} />
      <Kpi label={L('余额合计', 'Total balance')} icon={Coins} tone="warn" money value={users.items ? balance : undefined} foot={<span>{L('以上用户的余额（含赠送金）', 'Across the users above, bonus included')}</span>} />
      <Kpi label={L('有号码的用户', 'Users with numbers')} icon={Smartphone} tone="seal" value={users.items ? items.filter(u => u.leases > 0).length : undefined} foot={<span>{L('至少租过一个号码', 'Rented at least one number')}</span>} />
      <Kpi label={L('近 7 天注册', 'Joined in the last 7 days')} icon={UserPlus} tone="ok" value={users.items ? items.filter(u => Date.now() - new Date(u.createdAt).getTime() < 7 * DAY).length : undefined} foot={<span>{L('以上用户中', 'Among the users above')}</span>} />
    </div>
    <section className="oc-panel">
      <div className="oc-toolbar"><span className="ol-muted" style={{ fontSize: 13 }}>{L('仅官方范围用户可由管理员发放赠送金；代理店买家由店主充值。', 'Admins can grant bonus only to official-scope users; agent shop owners top up their buyers.')}</span><span className="oc-grow" /><SearchField value={term} onChange={setTerm} placeholder={L('搜索邮箱、昵称或 U 编号', 'Search email, name or U-ID')} /></div>
      {users.error ? <div className="oc-panel-body"><ErrorBox error={users.error} onRetry={users.reload} /></div> : !users.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={UsersIcon} title={L('没有用户', 'No users')} desc={search ? L('换个关键词试试。', 'Try another keyword.') : undefined} /> :
        <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('用户', 'Users')}</th><th>{L('邮箱', 'Email')}</th><th>{L('店铺范围', 'Shop scope')}</th><th>{L('余额', 'Balance')}</th><th>{L('号码', 'Numbers')}</th><th>{L('注册', 'Joined')}</th><th /></tr></thead>
          <tbody>{items.map(user => <tr key={user.id}>
            <td><div className="ol-row" style={{ flexWrap: 'nowrap' }}><span className="oc-avatar" style={{ width: 30, height: 30, fontSize: 14 }} aria-hidden="true">{user.displayName.slice(0, 1)}</span>
              <span><span className="oc-cell-main">{user.displayName}</span><span className="oc-cell-sub oc-mono">U{user.publicNo.replace(/^U/, '')}</span></span></div></td>
            <td>{user.email}</td>
            <td title={user.shopId ? `shopId: ${user.shopId}` : L('官方范围用户，无 shopId', 'Official-scope user with no shopId')}>{user.shopId ? <><span>{user.shopName || L('未命名店铺', 'Unnamed shop')}</span><small className="oc-cell-sub oc-mono">{user.shopId}</small></> : L('官方范围', 'Official scope')}</td>
            <td style={{ minWidth: 130 }}><span className="oc-num">{usd(user.balance)}</span><Track value={user.balance / maxBalance * 100} tone="warn" /></td>
            <td>{user.leases ? <Pill tone="seal">{user.leases} {L('个', 'numbers')}</Pill> : <span className="ol-muted">—</span>}</td>
            <td title={formatTime(user.createdAt)}>{ago(user.createdAt)}</td>
            <td style={{ textAlign: 'right' }}>{user.shopId === null ? <Button size="sm" variant="ghost" onClick={() => setGrant({ id: user.id, label: `U${user.publicNo.replace(/^U/, '')} ${user.displayName}`, balance: user.balance })}><Coins size={13} aria-hidden="true" />{L('发赠送金', 'Grant bonus')}</Button> : <span className="ol-muted">{L('店主充值', 'Topped up by shop owner')}</span>}</td></tr>)}</tbody></table></div>}
      <More list={users} />
    </section>
    {grant && <GrantModal target={grant} onClose={() => setGrant(null)} onDone={() => { setGrant(null); users.reload(); }} />}
  </>;
}

function GrantModal({ target, onClose, onDone }: { target: { id: string; label: string; balance: number }; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<'grant' | 'clawback'>('grant');
  const [amount, setAmount] = useState('5.00');
  const rawCents = centsFromInput(amount) ?? 0;
  const points = mode === 'grant' ? rawCents : -rawCents;
  const afterBalance = target.balance + points;
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const grantKey = useMemo(() => idempotencyKey(), [target.id, points, reason]);
  const validAmount = rawCents >= 1 && rawCents <= 100000 && (mode === 'grant' || afterBalance >= 0);
  const submit = async () => { setState({ busy: true }); try { await api.grantPoints(target.id, points, reason.trim(), grantKey); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={mode === 'grant' ? L('发放赠送金', 'Grant bonus') : L('回收 / 扣减余额 (Clawback)', 'Clawback / Debit balance')} desc={target.label} seal={mode === 'grant' ? '赠' : '扣'} onClose={onClose} footer={<><Button variant="ghost" onClick={confirm ? () => setConfirm(false) : onClose}>{confirm ? L('返回修改', 'Back') : L('取消', 'Cancel')}</Button>
    {confirm ? <Button variant={mode === 'clawback' ? 'danger' : 'primary'} disabled={state.busy} onClick={() => void submit()}>{mode === 'grant' ? L('确认发放', 'Confirm grant') : L('确认扣减', 'Confirm clawback')}</Button>
      : <Button disabled={!validAmount || reason.trim().length < 3} onClick={() => setConfirm(true)}>{L('下一步', 'Next')}</Button>}</>}>
    {confirm ? <div className="ol-stack"><div className="ol-row" style={{ justifyContent: 'center', gap: 18 }}><Seal chars={mode === 'grant' ? '发放' : '扣减'} size={64} stamp /><div><p className="ol-muted">{target.label}</p>
      <p className="oc-num" style={{ fontSize: 28 }}>{usd(target.balance)} → {usd(afterBalance)}</p></div></div>
      <Notice tone={mode === 'clawback' ? 'bad' : 'warn'}>
        {mode === 'grant'
          ? L(<>将给 {target.label} 发放 {usd(rawCents)} 赠送金（只能消费，不能提现，消费时先扣）。买家看到的说明是“官方发放”，原因只记入审计。</>, <>Grant {usd(rawCents)} bonus to {target.label} (spend-only, spent first, not withdrawable). The buyer sees "Issued officially"; the reason is only kept in the audit log.</>)
          : L(<>将从 {target.label} 的账户扣减 {usd(rawCents)}（记入不可变账本补偿流水，不修改历史记录）。原因必填并记入审计。</>, <>Debit {usd(rawCents)} from {target.label} via an immutable compensating ledger entry. Reason is audited.</>)}
      </Notice></div> : <div className="ol-stack">
      <div className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <span className="ol-muted" style={{ fontSize: 13 }}>{L('当前余额', 'Current balance')}: <b className="oc-num">{usd(target.balance)}</b></span>
        <Segmented label={L('操作方向', 'Direction')} value={mode} onChange={v => setMode(v as 'grant' | 'clawback')} options={[
          { value: 'grant', label: L('发放 (+)', 'Grant (+)') },
          { value: 'clawback', label: L('扣减 (-)', 'Clawback (-)') },
        ]} />
      </div>
      <Field label={L('金额（美元，最多 $1,000）', 'Amount (USD, up to $1,000)')}><input className="ol-input" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></Field>
      <div className="oc-area-pick">{[100, 500, 1000, 2000].map(v => <button key={v} type="button" className="oc-chip" aria-pressed={rawCents === v} onClick={() => setAmount(dollarsForInput(v))}>{usd(v)}</button>)}</div>
      {mode === 'clawback' && afterBalance < 0 && <Notice tone="bad">{L('扣减金额超过当前可用余额，不能扣成负数。', 'Clawback exceeds current balance.')}</Notice>}
      <Field label={L('原因（必填，至少 3 个字，只记入审计）', 'Reason (required, min 3 chars, audit log only)')}><input className="ol-input" value={reason} onChange={event => setReason(event.target.value)} placeholder={mode === 'grant' ? L('例如：内测体验 / 故障补偿', 'e.g. beta trial / compensation') : L('例如：拒付扣回 / 误发冲正', 'e.g. dispute clawback / correction')} /></Field>
    </div>}
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

// ---------------------------------------------------------------- 号码
function adminUpstreamBadge(item: OwnlineAdminNumber): { tone: Tone; label: string } | null {
  if (item.sourceMissing || item.upstreamHealth === 'MISSING') return { tone: 'bad', label: L('上游已丢失', 'Missing') };
  if (item.upstreamHealth === 'CONFLICT') return { tone: 'bad', label: L('跨号冲突', 'Conflict') };
  if (item.upstreamHealth === 'OFFLINE' || (item.resourceStatus && item.resourceStatus !== 'ONLINE' && item.resourceStatus !== 'LOCAL')) return { tone: 'bad', label: L('上游离线', 'Offline') };
  if (item.upstreamHealth === 'EXPIRED') return { tone: 'warn', label: L('上游已过期', 'PC expired') };
  return null;
}

function adminStatusBadge(item: OwnlineAdminNumber): { tone: Tone; label: string } {
  if (!IS_DUPLEX) return STATUS[item.status];
  if (item.status === 'LEASED' && item.leaseSource === 'TEAM_ASSIGN') return { tone: 'seal', label: L('团队已派', 'Team assigned') };
  if (item.status === 'AVAILABLE' && item.shopKind !== 'OFFICIAL') return { tone: 'ok', label: L('团队待分配', 'Team ready') };
  if (item.status === 'UNAVAILABLE' && item.manualHold) return { tone: 'warn', label: L('人工锁定', 'Manual hold') };
  if (item.status === 'UNAVAILABLE' && item.upstreamHealth === 'HEALTHY' && item.shopKind === 'OFFICIAL') return { tone: 'mute', label: L('官方备用', 'Reserve') };
  return STATUS[item.status];
}

type AdminNumberFilter = OwnlineNumberStatus | 'UPSTREAM_ISSUE' | '';
type AdminLeaseSourceFilter = 'ALL' | 'PURCHASE' | 'TEAM_ASSIGN';
type AdminPoolTab = 'healthy' | 'issue';

function Numbers({ counts, overviewSegment = 'ALL' }: { counts?: Partial<Record<OwnlineNumberStatus, number>>; overviewSegment?: OwnlineAdminOverviewSegment }) {
  useTitle(L('号码', 'Numbers'));
  const statusParam = useQueryParam('status');
  const tabParam = useQueryParam('tab');
  const healthParam = useQueryParam('upstreamHealth');
  const searchParam = useQueryParam('search');
  const initialIssue = IS_DUPLEX && (tabParam === 'issue' || healthParam === 'ISSUE' || statusParam === 'UPSTREAM_ISSUE');
  const [pool, setPool] = useState<AdminPoolTab>(initialIssue ? 'issue' : 'healthy');
  const [status, setStatus] = useState<AdminNumberFilter>(initialIssue ? '' : ((statusParam as AdminNumberFilter) || ''));
  const [leaseSource, setLeaseSource] = useState<AdminLeaseSourceFilter>('ALL');
  const [term, setTerm] = useState(searchParam);
  const [search, setSearch] = useState(searchParam);
  useEffect(() => {
    if (IS_DUPLEX && (tabParam === 'issue' || healthParam === 'ISSUE' || statusParam === 'UPSTREAM_ISSUE')) {
      setPool('issue');
      setStatus('');
    } else if (statusParam) {
      setPool('healthy');
      setStatus(statusParam as AdminNumberFilter);
    } else if (IS_DUPLEX && tabParam === 'healthy') {
      setPool('healthy');
      setStatus('');
    } else if (!IS_DUPLEX) {
      setStatus((statusParam as AdminNumberFilter) || '');
    }
  }, [statusParam, tabParam, healthParam]);
  useEffect(() => { setTerm(searchParam); setSearch(searchParam.replace(/[^\d+]/g, '')); }, [searchParam]);
  useEffect(() => { const t = window.setTimeout(() => setSearch(term.replace(/[^\d+]/g, '')), 300); return () => window.clearTimeout(t); }, [term]);
  const numbers = useCursorList((cursor, signal) => api.adminNumbers({
    status: IS_DUPLEX
      ? (pool === 'healthy' && status && status !== 'UPSTREAM_ISSUE' ? status : undefined)
      : (status && status !== 'UPSTREAM_ISSUE' ? status : undefined),
    upstreamHealth: IS_DUPLEX
      ? (pool === 'issue' ? 'ISSUE' : 'HEALTHY')
      : (status === 'UPSTREAM_ISSUE' ? 'ISSUE' : undefined),
    leaseSource: IS_DUPLEX && leaseSource !== 'ALL' ? leaseSource : undefined,
    search,
    cursor,
  }, signal), [pool, status, leaseSource, search]);
  const [relist, setRelist] = useState<OwnlineAdminNumber | null>(null);
  const [holdTarget, setHoldTarget] = useState<OwnlineAdminNumber | null>(null);
  const [terminateTarget, setTerminateTarget] = useState<OwnlineAdminNumber | null>(null);
  const [swapTarget, setSwapTarget] = useState<OwnlineAdminNumber | null>(null);
  const [rehomeTarget, setRehomeTarget] = useState<OwnlineAdminNumber | null>(null);
  const [voiceTarget, setVoiceTarget] = useState<OwnlineAdminNumber | null>(null);
  const [opNotice, setOpNotice] = useState<string | null>(null);

  const scopedCounts = !IS_DUPLEX || (overviewSegment === 'ALL' && leaseSource === 'ALL' && pool === 'healthy') ? counts : undefined;
  const total = !IS_DUPLEX && scopedCounts ? Object.values(scopedCounts).reduce((s, v) => s + (v ?? 0), 0) : undefined;
  const chips: Array<{ value: AdminNumberFilter; label: string; tone?: Tone; count?: number }> = IS_DUPLEX
    ? [
        { value: '', label: L('全部健康号', 'All healthy') },
        { value: 'AVAILABLE', label: L('可用 / 待分配', 'Available / Ready'), tone: 'ok' },
        { value: 'LEASED', label: L('使用中', 'In use'), tone: 'seal' },
        { value: 'LOCKED', label: STATUS.LOCKED.label, tone: STATUS.LOCKED.tone },
        { value: 'HELD', label: STATUS.HELD.label, tone: STATUS.HELD.tone },
        { value: 'PENDING', label: STATUS.PENDING.label, tone: STATUS.PENDING.tone },
        { value: 'UNAVAILABLE', label: L('备用 / 锁定', 'Reserve / Held'), tone: 'mute' },
      ]
    : [
        { value: '', label: L('全部', 'All'), count: total },
        ...(Object.keys(STATUS) as OwnlineNumberStatus[]).map(s => ({
          value: s as AdminNumberFilter,
          label: STATUS[s].label,
          tone: STATUS[s].tone,
          count: scopedCounts ? (scopedCounts[s] ?? 0) : undefined,
        })),
        { value: 'UPSTREAM_ISSUE', label: L('上游异常', 'Upstream issue'), tone: 'bad' },
      ];
  const items = numbers.items ?? [];
  return <>
    <PageHead eyebrow={L('资源', 'Resources')} title={L('号码', 'Numbers')} lead={IS_DUPLEX
      ? L('正常号池仅展示 PinClode 在线健康号码；上游离线、过期、已移除或跨账号冲突号码已隔离至「上游异常」标签页。', 'The main pool shows only healthy online PinClode lines; offline, expired, missing or conflicting numbers are isolated under Upstream issues.')
      : L('管理所有号码的上游健康状态、紧急锁定、故障强退退款、免费换号、跨账号迁移（Re-Home）、SIP 语音吊销与冷却期后重新上架。', 'Manage upstream health, emergency manual hold, incident terminate & refund, $0 replacement swap, cross-account re-home, SIP revocation and post-cooldown relisting.')}
      actions={<>
        {IS_DUPLEX && <Segmented label={L('号池视图', 'Pool view')} value={pool} onChange={next => { setPool(next); if (next === 'issue') setStatus(''); }} options={[
          { value: 'healthy' as AdminPoolTab, label: L('正常号池', 'Healthy pool') },
          { value: 'issue' as AdminPoolTab, label: L('上游异常', 'Upstream issues') },
        ]} />}
        <Button variant="ghost" disabled={!items.length} onClick={() => exportCsv(IS_DUPLEX ? 'noonping-admin-numbers.csv' : 'ownline-admin-numbers.csv', [[L('号码', 'Numbers'), L('区号', 'Area code'), L('状态', 'Status'), L('上游健康', 'Upstream'), L('人工锁定', 'Manual hold'), L('店铺', 'Shops'), L('号主', 'Owner'), L('到期', 'Expires'), L('释放时间', 'Released'), L('可重新上架', 'Relist from')], ...items.map(n => [n.number, n.area, adminStatusBadge(n).label, n.upstreamHealth ?? '', n.manualHold ? 'Y' : 'N', n.shop, n.owner ? `${n.owner.publicNo} ${n.owner.displayName}` : '', n.leaseExpiresAt, n.releasedAt, n.relistAvailableAt])])}><Download size={15} aria-hidden="true" />{L('导出', 'Export')}</Button>
      </>} />
    {opNotice && <div style={{ marginBottom: 14 }}><Notice tone="good">{opNotice}</Notice></div>}
    {IS_DUPLEX && pool === 'issue' && (
      <div style={{ marginBottom: 14 }}>
        <Notice tone="warn">{L('上游异常池仅展示 PinClode 侧离线、已过期、已移除或跨账号冲突的号码，已与正常号池彻底隔离。上游续期或恢复在线后将自动回到正常号池；跨账号漂移的空闲号码可点击右侧「迁移」调整归属。', 'This quarantine view isolates PinClode offline, expired, missing or conflicting numbers from the healthy pool. Lines return automatically when restored or renewed on PinClode; idle drifted numbers can be reassigned via Re-Home.')}</Notice>
      </div>
    )}
    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        {(!IS_DUPLEX || pool === 'healthy') && <Chips label={L('按状态筛选', 'Filter by status')} items={chips} value={status} onChange={setStatus} />}
        {IS_DUPLEX && <Chips
          label={L('按租约来源筛选', 'Filter by lease source')}
          value={leaseSource}
          onChange={setLeaseSource}
          items={[
            { value: 'ALL' as AdminLeaseSourceFilter, label: L('全部来源', 'All sources') },
            { value: 'PURCHASE' as AdminLeaseSourceFilter, label: L('官店零售', 'Retail'), tone: 'info' },
            { value: 'TEAM_ASSIGN' as AdminLeaseSourceFilter, label: L('B2B 团队', 'B2B Team'), tone: 'seal' },
          ]}
        />}
        <span className="oc-grow" /><SearchField value={term} onChange={setTerm} placeholder={L('搜索号码', 'Search numbers')} />
      </div>
      {numbers.error ? <div className="oc-panel-body"><ErrorBox error={numbers.error} onRetry={numbers.reload} /></div> : !numbers.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={Smartphone} title={IS_DUPLEX && pool === 'issue' ? L('当前没有上游异常号码', 'No upstream issues') : L('没有号码', 'No numbers')} desc={IS_DUPLEX && pool === 'issue' ? L('所有同步号码在 PinClode 侧均在线且状态健康。', 'All synced numbers are online and healthy on PinClode.') : L('换个状态或清空搜索。', 'Try another status or clear the search.')} /> :
        <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('号码', 'Numbers')}</th><th>{L('状态 / 上游 / SIP', 'Status / Upstream / SIP')}</th><th>{L('店铺', 'Shops')}</th><th>{L('号主', 'Owner')}</th><th>{L('到期', 'Expires')}</th><th>{L('冷却期', 'Cooldown')}</th><th /></tr></thead>
          <tbody>{items.map(item => {
            const up = adminUpstreamBadge(item);
            const badge = adminStatusBadge(item);
            const hasActiveLease = item.status === 'LEASED' || item.status === 'HELD';
            const isIdle = !hasActiveLease && item.status !== 'LOCKED';
            const useUpstreamAsPrimary = IS_DUPLEX && item.status === 'UNAVAILABLE' && Boolean(up);
            return <tr key={item.id}>
              <td>
                <span className="oc-num">{formatPhone(item.number)}</span>
                <span className="oc-cell-sub">{L('区号', 'Area')} {item.area ?? '—'}{item.capabilityTier ? ` · ${item.capabilityTier}` : ''}</span>
              </td>
              <td>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                  {useUpstreamAsPrimary && up ? (
                    <Dot tone={up.tone}>{up.label}</Dot>
                  ) : (
                    <Dot tone={badge.tone}>{badge.label}</Dot>
                  )}
                  {IS_DUPLEX && item.leaseSource && (
                    <Pill tone={item.leaseSource === 'TEAM_ASSIGN' ? 'seal' : 'mute'}>
                      {item.leaseSource === 'TEAM_ASSIGN' ? L('B2B 团队', 'B2B Team') : L('零售', 'Retail')}
                    </Pill>
                  )}
                  {up && !useUpstreamAsPrimary && <Pill tone={up.tone}>{up.label}</Pill>}
                  {item.manualHold && !(IS_DUPLEX && item.status === 'UNAVAILABLE') && <Pill tone="warn">{L('人工锁定', 'Held')}</Pill>}
                  {IS_DUPLEX && item.sipRevokePending && <Pill tone="warn">{L('SIP 待吊销', 'SIP pending')}</Pill>}
                  {IS_DUPLEX && !item.sipRevokePending && item.sipRevokedAt && <Pill tone="mute">{L('SIP 已吊销', 'SIP revoked')}</Pill>}
                </div>
                {item.holdReason && <span className="oc-cell-sub">{item.holdReason}</span>}
              </td>
              <td>{item.shop ?? '—'}</td>
              <td>{item.owner ? <><span className="oc-cell-main" style={{ fontWeight: 500 }}>{item.owner.displayName}</span><span className="oc-cell-sub oc-mono">{item.owner.publicNo}</span></> : <span className="ol-muted">—</span>}</td>
              <td>{formatTime(item.leaseExpiresAt)}</td>
              <td style={{ minWidth: 130 }}>{item.status === 'PENDING' ? <Cooldown released={item.releasedAt} until={item.relistAvailableAt} /> : <span className="ol-muted">—</span>}</td>
              <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 4, flexWrap: 'wrap' }}>
                  {item.status === 'PENDING' && <Button size="sm" variant="ghost" onClick={() => setRelist(item)}><RotateCcw size={13} aria-hidden="true" />{L('重新上架', 'Relist')}</Button>}
                  <Button size="sm" variant="quiet" onClick={() => setHoldTarget(item)}>
                    {item.manualHold ? <><Unlock size={12} aria-hidden="true" />{L('解锁', 'Unhold')}</> : <><Lock size={12} aria-hidden="true" />{L('锁定', 'Hold')}</>}
                  </Button>
                  {hasActiveLease && <>
                    <Button size="sm" variant="quiet" onClick={() => setSwapTarget(item)}><ArrowLeftRight size={12} aria-hidden="true" />{L('免费换号', 'Swap')}</Button>
                    <Button size="sm" variant="quiet" onClick={() => setTerminateTarget(item)}><Trash2 size={12} aria-hidden="true" />{L('强退退费', 'Terminate')}</Button>
                  </>}
                  {isIdle && <Button size="sm" variant="quiet" onClick={() => setRehomeTarget(item)}><MoveRight size={12} aria-hidden="true" />{L('迁移', 'Re-Home')}</Button>}
                  {IS_DUPLEX && <Button size="sm" variant="quiet" onClick={() => setVoiceTarget(item)}><Phone size={12} aria-hidden="true" />SIP</Button>}
                </div>
              </td>
            </tr>;
          })}</tbody></table></div>}
      <More list={numbers} />
    </section>
    {relist && <RelistModal item={relist} onClose={() => setRelist(null)} onDone={() => { setRelist(null); setOpNotice(L('号码已重新上架。', 'Number relisted.')); numbers.reload(); }} />}
    {holdTarget && <NumberHoldModal item={holdTarget} onClose={() => setHoldTarget(null)} onDone={msg => { setHoldTarget(null); setOpNotice(msg); numbers.reload(); }} />}
    {terminateTarget && <TerminateRefundModal item={terminateTarget} onClose={() => setTerminateTarget(null)} onDone={msg => { setTerminateTarget(null); setOpNotice(msg); numbers.reload(); }} />}
    {swapTarget && <SwapNumberModal item={swapTarget} onClose={() => setSwapTarget(null)} onDone={msg => { setSwapTarget(null); setOpNotice(msg); numbers.reload(); }} />}
    {rehomeTarget && <RehomeNumberModal item={rehomeTarget} onClose={() => setRehomeTarget(null)} onDone={msg => { setRehomeTarget(null); setOpNotice(msg); numbers.reload(); }} />}
    {voiceTarget && <VoiceNumberModal numberId={voiceTarget.id} phoneNumber={voiceTarget.number} leaseId={voiceTarget.leaseId ?? undefined} onClose={() => setVoiceTarget(null)} onDone={() => numbers.reload()} />}
  </>;
}

function NumberHoldModal({ item, onClose, onDone }: { item: OwnlineAdminNumber; onClose: () => void; onDone: (msg: string) => void }) {
  const nextHold = !item.manualHold;
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => {
    setState({ busy: true });
    try {
      await api.setAdminNumberHold(item.id, { hold: nextHold, reason: reason.trim() });
      onDone(nextHold ? L(`已对 ${formatPhone(item.number)} 启用人工锁定并自动下架。`, `Quarantined and unlisted ${formatPhone(item.number)}.`) : L(`已解除 ${formatPhone(item.number)} 的人工锁定。`, `Released manual hold on ${formatPhone(item.number)}.`));
    } catch (error) { setState({ busy: false, error }); }
  };
  return <Modal title={nextHold ? L(`紧急锁定 / 下架 · ${formatPhone(item.number)}`, `Manual hold · ${formatPhone(item.number)}`) : L(`解除锁定 · ${formatPhone(item.number)}`, `Release hold · ${formatPhone(item.number)}`)}
    desc={L('操作将记入审计日志', 'Audited action')} seal={nextHold ? '锁' : '解'} onClose={() => { if (!state.busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={state.busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button variant={nextHold ? 'danger' : 'primary'} disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>{state.busy ? L('提交中…', 'Working…') : nextHold ? L('确认锁定下架', 'Confirm hold') : L('确认解锁', 'Confirm unhold')}</Button></>}>
    <div className="ol-stack">
      <Notice tone={nextHold ? 'warn' : 'info'}>{nextHold ? L('锁定后该号码会立即设置 manual_hold=true 并自动下架（listed=false），阻止新买家下单。', 'Sets manual_hold=true and unlists the number immediately so no new buyer can rent it.') : L('解除 manual_hold 后号码将恢复可调度状态（需在供号台重新上架后才会公开发售）。', 'Clears manual_hold; the provider can re-list it when ready.')}</Notice>
      <Field label={L('原因（必填，至少 3 个字，记入审计）', 'Reason (required, min 3 chars, audited)')}><textarea className="ol-textarea" rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder={L('例如：上游通道故障隔离 / 排查完成解锁', 'e.g. upstream fault quarantine / cleared')} /></Field>
      {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
    </div>
  </Modal>;
}

function TerminateRefundModal({ item, onClose, onDone }: { item: OwnlineAdminNumber; onClose: () => void; onDone: (msg: string) => void }) {
  const [refundMode, setRefundMode] = useState<'PRO_RATA' | 'FULL' | 'NONE'>('PRO_RATA');
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => {
    setState({ busy: true });
    try {
      const res = await api.terminateRefundNumber(item.id, { reason: reason.trim(), refundMode });
      onDone(L(`已强退 ${formatPhone(item.number)}（退费 ${usd(res.refundPoints)}${res.sipRevoked ? ' · SIP 已吊销' : ''}）。`, `Terminated ${formatPhone(item.number)} (refunded ${usd(res.refundPoints)}${res.sipRevoked ? ' · SIP revoked' : ''}).`));
    } catch (error) { setState({ busy: false, error }); }
  };
  return <Modal title={L(`强退并退费 · ${formatPhone(item.number)}`, `Terminate & refund · ${formatPhone(item.number)}`)}
    desc={item.owner ? `${item.owner.publicNo} · ${item.owner.displayName}` : undefined} seal="退" onClose={() => { if (!state.busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={state.busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button variant="danger" disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>{state.busy ? L('处理中…', 'Working…') : L('确认强退', 'Confirm terminate')}</Button></>}>
    <div className="ol-stack">
      <Notice tone="bad">{L('将立即强制释放该租约、下架号码并触发 VOICE 档位的 SIP 吊销；按所选模式原路退回钱包（幂等且记入审计）。', 'Force-releases this lease, unlists the number, revokes SIP on VOICE leases, and issues an idempotent wallet refund per selected mode.')}</Notice>
      <Field label={L('退费策略', 'Refund mode')}>
        <select className="ol-select" value={refundMode} onChange={e => setRefundMode(e.target.value as 'PRO_RATA' | 'FULL' | 'NONE')}>
          <option value="PRO_RATA">{L('按剩余租期比例退费 (PRO_RATA)', 'Pro-rata remaining period (PRO_RATA)')}</option>
          <option value="FULL">{L('退还最近一期全额 (FULL)', 'Full latest period refund (FULL)')}</option>
          <option value="NONE">{L('仅强退不退费 (NONE)', 'Terminate without refund (NONE)')}</option>
        </select>
      </Field>
      <Field label={L('故障原因（必填，至少 3 个字，记入审计）', 'Reason (required, min 3 chars, audited)')}><textarea className="ol-textarea" rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder={L('例如：上游号码被回收离线，按剩余天数退费', 'e.g. upstream number removed, pro-rata refund')} /></Field>
      {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
    </div>
  </Modal>;
}

function SwapNumberModal({ item, onClose, onDone }: { item: OwnlineAdminNumber; onClose: () => void; onDone: (msg: string) => void }) {
  const candidates = useLoad(
    signal => api.adminNumbers({ status: 'AVAILABLE', upstreamHealth: 'HEALTHY', shopId: item.shopId ?? undefined }, signal),
    [item.shopId],
  );
  const options = (candidates.data?.items ?? []).filter(n => n.id !== item.id && !n.manualHold && (!item.shopId || !n.shopId || n.shopId === item.shopId));
  const [targetNumberId, setTargetNumberId] = useState('');
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  useEffect(() => {
    if (!targetNumberId && options.length > 0) setTargetNumberId(options[0]!.id);
  }, [options, targetNumberId]);
  const submit = async () => {
    if (!targetNumberId) return;
    setState({ busy: true });
    try {
      const res = await api.swapAdminNumber(item.id, { targetNumberId, reason: reason.trim() });
      onDone(L(`已为买家免费换号：${formatPhone(item.number)} → ${formatPhone(res.newPhoneNumber)}。`, `Swapped lease: ${formatPhone(item.number)} → ${formatPhone(res.newPhoneNumber)}.`));
    } catch (error) { setState({ busy: false, error }); }
  };
  return <Modal title={L(`免费换号 · ${formatPhone(item.number)}`, `Swap replacement · ${formatPhone(item.number)}`)}
    desc={item.owner ? `${item.owner.publicNo} · ${item.owner.displayName}` : undefined} seal="换" onClose={() => { if (!state.busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={state.busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button disabled={state.busy || !targetNumberId || reason.trim().length < 3} onClick={() => void submit()}>{state.busy ? L('换号中…', 'Swapping…') : L('确认 $0 换号', 'Confirm $0 swap')}</Button></>}>
    <div className="ol-stack">
      <Notice tone="info">{L('原子释放原号码（并吊销原 SIP），以 $0 补偿单将剩余租期、能力档位及验证码转发配置完整迁移至所选健康可售号码。', 'Atomically releases the old number (revoking old SIP) and moves remaining term, capability tier and forwarding targets to the replacement number at $0.')}</Notice>
      {candidates.error ? <ErrorBox error={candidates.error} onRetry={candidates.reload} /> : !candidates.data ? <SkeletonRows rows={2} /> : !options.length
        ? <Notice tone="warn">{L('当前没有可用的健康替换号码，请先检查库存或改用「强退并退费」。', 'No healthy available replacement numbers found — check inventory or use Terminate & Refund.')}</Notice>
        : <Field label={L('选择目标健康号码', 'Target healthy number')}>
            <select className="ol-select" value={targetNumberId} onChange={e => setTargetNumberId(e.target.value)}>
              {options.map(n => <option key={n.id} value={n.id}>{formatPhone(n.number)} ({L('区号', 'Area')} {n.area ?? '—'}{n.shop ? ` · ${n.shop}` : ''})</option>)}
            </select>
          </Field>}
      <Field label={L('换号原因（必填，至少 3 个字，记入审计）', 'Reason (required, min 3 chars, audited)')}><textarea className="ol-textarea" rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder={L('例如：原号码上游离线，免费置换新号', 'e.g. upstream offline, free replacement')} /></Field>
      {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
    </div>
  </Modal>;
}

function RehomeNumberModal({ item, onClose, onDone }: { item: OwnlineAdminNumber; onClose: () => void; onDone: (msg: string) => void }) {
  const connections = useLoad(signal => api.adminConnections(signal), []);
  const options = (connections.data ?? []).filter(c => c.id !== item.connectionId);
  const [targetConnectionId, setTargetConnectionId] = useState('');
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  useEffect(() => {
    if (!targetConnectionId && options.length > 0) setTargetConnectionId(options[0]!.id);
  }, [options, targetConnectionId]);
  const submit = async () => {
    if (!targetConnectionId) return;
    setState({ busy: true });
    try {
      const res = await api.rehomeAdminNumber(item.id, { targetConnectionId, reason: reason.trim() });
      onDone(L(`已将 ${formatPhone(item.number)} 迁移至新连接（自动清理冲突告警 ${res.resolvedConflicts} 条）。`, `Re-homed ${formatPhone(item.number)} (${res.resolvedConflicts} conflict issue(s) resolved).`));
    } catch (error) { setState({ busy: false, error }); }
  };
  return <Modal title={L(`跨账号迁移 (Re-Home) · ${formatPhone(item.number)}`, `Re-Home number · ${formatPhone(item.number)}`)}
    desc={L('仅限无生效租约的空闲号码；用于修复 PinClode 跨账号过户冲突', 'Idle numbers only; resolves PinClode cross-account move conflicts')} seal="迁" onClose={() => { if (!state.busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={state.busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button disabled={state.busy || !targetConnectionId || reason.trim().length < 3} onClick={() => void submit()}>{state.busy ? L('迁移中…', 'Moving…') : L('确认迁移', 'Confirm re-home')}</Button></>}>
    <div className="ol-stack">
      <Notice tone="warn">{L('用于号码在 PinClode 从账号 A 过户到账号 B 后的归属迁移。迁移后会自动解决对应的 ACCOUNT_CONFLICT 告警并允许新账号同步。', 'Re-binds the number to the destination PinClode connection after an upstream account transfer and resolves ACCOUNT_CONFLICT issues.')}</Notice>
      {connections.error ? <ErrorBox error={connections.error} onRetry={connections.reload} /> : !connections.data ? <SkeletonRows rows={2} /> : !options.length
        ? <Notice tone="warn">{L('没有其他可迁入的服务连接。', 'No other service connections available as target.')}</Notice>
        : <Field label={L('目标服务连接', 'Target connection')}>
            <select className="ol-select" value={targetConnectionId} onChange={e => setTargetConnectionId(e.target.value)}>
              {options.map(c => <option key={c.id} value={c.id}>{c.agentName ?? L('自营', 'Own')} · {c.externalAccountId} ({c.status})</option>)}
            </select>
          </Field>}
      <Field label={L('迁移原因（必填，至少 3 个字，记入审计）', 'Reason (required, min 3 chars, audited)')}><textarea className="ol-textarea" rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder={L('例如：PinClode 号码已过户到新账号', 'e.g. number moved to destination PinClode account')} /></Field>
      {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
    </div>
  </Modal>;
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
  const submit = async () => { setState({ busy: true }); try { await api.relist(item.id, reason.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={L(`重新上架 ${formatPhone(item.number)}`, `Relist ${formatPhone(item.number)}`)} desc={L('号码会重新出现在可选列表里', 'The number will reappear in the public list')} seal="复" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>{L('重新上架', 'Relist')}</Button></>}>
    <Cooldown released={item.releasedAt} until={item.relistAvailableAt} />
    <p>{L('上一任号主的短信不会给新号主看。', 'The new owner never sees the previous owner\'s messages.')}</p>
    {early && <Notice tone="warn">{L(<>冷却期到 {formatTime(item.relistAvailableAt)} 才结束，现在提交会被拒绝。</>, <>The cooldown ends {formatTime(item.relistAvailableAt)}; submitting now will be rejected.</>)}</Notice>}
    <Field label={L('原因（只记入审计）', 'Reason (audit log only)')}><textarea className="ol-textarea" rows={2} value={reason} placeholder={L('至少 3 个字', 'At least 3 characters')} onChange={event => setReason(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

// ---------------------------------------------------------------- 订单
function Orders() {
  const [showRecharges, setShowRecharges] = useState(false);
  return showRecharges ? <>
    <div className="oc-toolbar" style={{ marginTop: 0 }}>
      <Button variant="ghost" onClick={() => setShowRecharges(false)}><ReceiptText size={15} aria-hidden="true" />{L('返回租号订单', 'Back to lease orders')}</Button>
    </div>
    <AdminRechargeRecords loadRecords={api.adminRecharges} />
  </> : <LeaseOrders onRecharges={() => setShowRecharges(true)} />;
}

function LeaseOrders({ onRecharges }: { onRecharges: () => void }) {
  useTitle(L('订单', 'Orders'));
  const kindParam = useQueryParam('kind');
  const searchParam = useQueryParam('search');
  const [kind, setKind] = useState<keyof typeof KIND | ''>((kindParam as keyof typeof KIND) || '');
  const [term, setTerm] = useState(searchParam);
  const [search, setSearch] = useState(searchParam);
  useEffect(() => { setKind((kindParam as keyof typeof KIND) || ''); }, [kindParam]);
  useEffect(() => { setTerm(searchParam); setSearch(searchParam.trim()); }, [searchParam]);
  useEffect(() => { const t = window.setTimeout(() => setSearch(term.trim()), 300); return () => window.clearTimeout(t); }, [term]);
  const orders = useCursorList((cursor, signal) => api.adminOrders({ search, kind: kind || undefined, cursor }, signal), [search, kind]);
  const items = (orders.items ?? []).filter(o => !kind || o.kind === kind);
  const points = items.filter(o => o.status === 'COMPLETED').reduce((s, o) => s + o.points, 0);
  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('订单', 'Orders')} lead={L('买家用余额支付的租号、续费、保号和叠加包订单。', 'Rentals, renewals, holds and SMS packs paid from buyer balances.')}
      actions={<div className="ol-row" style={{ gap: 8 }}>
        <Button variant="ghost" disabled={!items.length} onClick={() => exportCsv(IS_DUPLEX ? 'noonping-orders.csv' : 'ownline-orders.csv', [[L('订单号', 'Order no.'), L('买家', 'Buyer'), L('类型', 'Type'), L('号码', 'Numbers'), L('天数', 'Days'), L('条数', 'SMS'), L('金额 (USD)', 'Amount (USD)'), L('状态', 'Status'), L('时间', 'Time')], ...items.map(o => [o.orderNo, o.buyer, KIND[o.kind].label, o.number, o.planDays, o.packSize, (o.points / 100).toFixed(2), ORDER_STATUS[o.status].label, o.createdAt])])}><Download size={15} aria-hidden="true" />{L('导出', 'Export')}</Button>
        {!IS_DUPLEX && <Button variant="ghost" onClick={onRecharges}><Coins size={15} aria-hidden="true" />{L('充值记录', 'Recharge records')}</Button>}
      </div>} />
    <section className="oc-panel">
      <div className="oc-toolbar">
        <Chips label={L('按类型筛选', 'Filter by type')} value={kind} onChange={setKind} items={[{ value: '', label: L('全部', 'All') }, ...(Object.keys(KIND) as (keyof typeof KIND)[]).map(k => ({ value: k as keyof typeof KIND | '', label: KIND[k].label, tone: KIND[k].tone }))]} />
        <span className="oc-grow" />{orders.items && <span className="ol-muted" style={{ fontSize: 13 }}>{L(<>已加载 {items.length} 笔 · 完成 {usd(points)}</>, <>{items.length} loaded · {usd(points)} completed</>)}</span>}
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索订单号或号码', 'Search order no. or number')} />
      </div>
      {orders.error ? <div className="oc-panel-body"><ErrorBox error={orders.error} onRetry={orders.reload} /></div> : !orders.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={ReceiptText} title={L('没有订单', 'No orders')} desc={search || kind ? L('换个条件试试。', 'Try different filters.') : undefined} /> : <OrderTable rows={items} />}
      <More list={orders} />
    </section>
  </>;
}

// ---------------------------------------------------------------- 店铺
function Shops() {
  useTitle(L('店铺', 'Shops'));
  const shops = useLoad(signal => api.adminShops(signal));
  const [opening, setOpening] = useState(false);
  const [suspend, setSuspend] = useState<{ id: string; name: string } | null>(null);
  const [official, setOfficial] = useState<{ id: string; name: string } | null>(null);
  const [holdShop, setHoldShop] = useState<{ id: string; name: string } | null>(null);
  const items = shops.data?.items ?? [];
  return <>
    <PageHead eyebrow={L('资源', 'Resources')} title={L('店铺', 'Shops')}
      lead={IS_DUPLEX
        ? L('NoonPing 采用自营官方店铺模式：统一在 NoonPing App 销售自营号池，可在此管理官方店保号价格或前往「五档与定价」配置基础套餐与能力档位加价。', 'NoonPing operates as a single self-owned official shop in the NoonPing App. Manage official hold prices here or go to Tiers & pricing for base plans and capability surcharges.')
        : L('官方店铺在官方站销售自营号码。代理店买家在店铺域名用余额租号；开通「代理收款」后买家可自己用 USDT 充值，钱直接到代理的地址，平台不经手代理销售款。', 'The official shop sells its own numbers on the official site. Agent shop buyers rent numbers from their balance; once Agent payments is open they top up with USDT straight to an address the agent owns, and the platform never handles agent sales funds.')}
      actions={IS_DUPLEX ? undefined : <Button onClick={() => setOpening(true)} disabled={!shops.data}><Store size={15} aria-hidden="true" />{L('开设店铺', 'Open shop')}</Button>} />
    {shops.error ? <ErrorBox error={shops.error} onRetry={shops.reload} /> : !shops.data ? <Panel><SkeletonRows rows={5} /></Panel> : !items.length ? <Panel><Empty icon={Store} title={L('还没有店铺', 'No shops yet')} action={IS_DUPLEX ? undefined : <Button onClick={() => setOpening(true)}>{L('开设第一家店铺', 'Open the first shop')}</Button>} /></Panel> :
      <div className="oc-cards">{items.map((shop, i) => <article key={shop.id} className="oc-shopcard" data-off={shop.status !== 'ACTIVE' || undefined} style={{ animationDelay: `${i * 50}ms`, ['--shop' as string]: shop.kind === 'OFFICIAL' ? 'var(--ol-seal)' : 'var(--ol-ink)' }}>
        <div className="ol-row" style={{ justifyContent: 'space-between' }}><Pill tone={shop.kind === 'OFFICIAL' ? 'seal' : 'mute'}>{shop.kind === 'OFFICIAL' ? L('官方店铺', 'Official shop') : L('代理店铺', 'Agent shop')}</Pill>{shop.status === 'ACTIVE' ? <Dot tone="ok">{L('营业中', 'Open')}</Dot> : <Dot tone="mute">{L('已停用', 'Suspended')}</Dot>}</div>
        <h3>{shop.name ?? L('官方店铺', 'Official shop')}</h3>
        <div className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-end' }}>
          <div><span className="ol-muted" style={{ fontSize: 12 }}>{IS_DUPLEX ? L('供号账号', 'Provider') : L('代理', 'Agent')}</span><div>{shop.agent}</div></div>
          <div style={{ textAlign: 'right' }}><span className="ol-muted" style={{ fontSize: 12 }}>{L('可售号码', 'Available numbers')}</span><div className="oc-num" style={{ fontSize: 30 }}>{shop.available}</div></div></div>
        <div className="ol-row" style={{ justifyContent: 'space-between', paddingTop: 10, borderTop: '1px dashed var(--ol-line)' }}>
          {shop.slug
            ? IS_DUPLEX
              ? <span className="oc-mono ol-muted" style={{ fontSize: 13 }}>{shop.slug}</span>
              : <a className="oc-mono" style={{ fontSize: 13 }} href={`/s/${shop.slug}`} target="_blank" rel="noreferrer">/s/{shop.slug}</a>
            : <span className="ol-muted" style={{ fontSize: 13 }}>{IS_DUPLEX ? L('NoonPing 自营官方店', 'NoonPing official store') : L('在官方站销售', 'Sold on the official site')}</span>}
          <div className="ol-row" style={{ gap: 6 }}>
            {shop.kind === 'OFFICIAL' && <Button size="sm" variant="ghost" onClick={() => setHoldShop({ id: shop.id, name: shop.name ?? L('官方店铺', 'Official shop') })}>{L('保号价格', 'Hold prices')}</Button>}
            {IS_DUPLEX && shop.kind === 'OFFICIAL' && <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/admin/tiers">{L('五档与定价', 'Tiers & pricing')}</a>}
            {!IS_DUPLEX && <>
              {shop.status === 'ACTIVE' && shop.kind === 'AGENT' && <Button size="sm" variant="ghost" onClick={() => setOfficial({ id: shop.id, name: shop.name ?? L('代理店铺', 'Agent shop') })}>{L('设为官方店', 'Make official')}</Button>}
              {shop.status === 'ACTIVE' && <Button size="sm" variant="ghost" onClick={() => setSuspend({ id: shop.id, name: shop.name ?? L('官方店铺', 'Official shop') })}>{L('停用', 'Suspend')}</Button>}
            </>}
          </div>
        </div>
      </article>)}</div>}
    {opening && shops.data && <OpenShopModal agents={shops.data.agents} onClose={() => setOpening(false)} onDone={() => { setOpening(false); shops.reload(); }} />}
    {suspend && <SuspendModal shop={suspend} onClose={() => setSuspend(null)} onDone={() => { setSuspend(null); shops.reload(); }} />}
    {holdShop && <OfficialHoldPricesModal shop={holdShop} onClose={() => setHoldShop(null)} />}
    {official && <OfficialShopModal shop={official} onClose={() => setOfficial(null)} onDone={() => { setOfficial(null); shops.reload(); }} />}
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
  const free = agents.filter(agent => !agent.hasShop);
  const [form, setForm] = useState({ agentId: free[0]?.id ?? '', kind: 'AGENT' as 'AGENT' | 'OFFICIAL', slug: '', name: '', reason: '' });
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
      <label className="ol-field"><span>{L('代理 *', 'Agent *')}<em>{L(`共 ${free.length} 位可开店`, `${free.length} eligible`)}</em></span>
        <select className="ol-select" value={form.agentId} onChange={event => setForm({ ...form, agentId: event.target.value })}>{free.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label>
      <div className="ol-field"><span>{L('店铺类型 *', 'Shop type *')}</span>
        <div className="ol-options" role="radiogroup" aria-label={L('店铺类型', 'Shop type')}>
          <button type="button" className="ol-option" role="radio" aria-checked={form.kind === 'AGENT'} aria-pressed={form.kind === 'AGENT'} onClick={() => setForm({ ...form, kind: 'AGENT' })}>
            <i><Store size={18} aria-hidden="true" /></i><b>{L('代理店铺', 'Agent shop')}</b><small>{L('买家在店铺域名用店主充值的余额租号；代理站外收款，平台不经手销售款。', 'Buyers rent numbers on the shop domain from a balance the owner tops up; the agent collects payment off-platform, and the platform does not handle sales funds.')}</small></button>
          <button type="button" className="ol-option" role="radio" aria-checked={form.kind === 'OFFICIAL'} aria-pressed={form.kind === 'OFFICIAL'} onClick={() => setForm({ ...form, kind: 'OFFICIAL' })}>
            <i><BadgeCheck size={18} aria-hidden="true" /></i><b>{L('官方店铺', 'Official shop')}</b><small>{L('自营号码，直接在官方站上架，买家充值美元余额下单', 'Own numbers listed on the official site; buyers pay from a US dollar balance')}</small></button>
        </div></div>
      {form.kind === 'AGENT' && <div className="ol-form-row">
        <label className="ol-field"><span>{L('店铺地址 *', 'Shop address *')}<em>{L('3–32 位', '3–32 chars')}</em></span>
          <div className="ol-input-group"><span>/s/</span><input className="ol-input ol-mono" value={form.slug} placeholder="lin-shop" onChange={event => setForm({ ...form, slug: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} aria-label={L('店铺地址', 'Shop address')} />
            {form.slug && <i data-ok={slugOk} aria-hidden="true">{slugOk ? '✓' : '!'}</i>}</div>
          <small className={form.slug && !slugOk ? '' : 'ol-muted'} style={form.slug && !slugOk ? { color: 'var(--ol-bad)' } : undefined}>{L('小写字母、数字和连字符，不能以连字符开头或结尾', 'Lowercase letters, digits and hyphens; can\'t start or end with a hyphen')}</small></label>
        <label className="ol-field"><span>{L('店铺名称 *', 'Shop name *')}<em>{form.name.length}/30</em></span>
          <input className="ol-input" maxLength={30} value={form.name} placeholder={L('例如：林记号码', 'e.g. Lin\'s Numbers')} onChange={event => setForm({ ...form, name: event.target.value })} /></label>
      </div>}
      <label className="ol-field"><span>{L('开设原因 *', 'Reason *')}<em>{L('只记入审计', 'Audit log only')}</em></span>
        <textarea className="ol-textarea" rows={2} value={form.reason} placeholder={L('例如：合作代理，已完成线下签约', 'e.g. partner agent, contract signed')} onChange={event => setForm({ ...form, reason: event.target.value })} /></label>
      <div className="ol-recap"><Seal chars={form.kind === 'OFFICIAL' ? '官' : '店'} size={40} tone={form.kind === 'OFFICIAL' ? 'red' : 'ink'} />
        <b>{form.kind === 'OFFICIAL' ? L(`${agentName} 的号码将在官方站上架`, `${agentName}'s numbers will be listed on the official site`) : `${form.name.trim() || L('新店铺', 'New shop')} · ${agentName}`}</b>
        <span>{form.kind === 'OFFICIAL' ? L('官方店铺只能有一家，买家在官方站充值后直接下单。', 'There can be only one official shop; buyers top up and order directly on the official site.') : L(<>{L('店铺地址', 'Shop address')} <code>/s/{form.slug || '…'}</code>，开设后代理可在工作台编辑简介、联系方式和主题色。</>, <>Shop address <code>/s/{form.slug || '…'}</code>. Once open, the agent can edit the intro, contact details and theme in their console.</>)}</span></div>
    </>}
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

function SuspendModal({ shop, onClose, onDone }: { shop: { id: string; name: string }; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => { setState({ busy: true }); try { await api.suspendShop(shop.id, reason.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={L(`停用 ${shop.name}`, `Suspend ${shop.name}`)} desc={L('停用后不能重新开启，请确认', 'Suspended shops can\'t be reopened — please confirm')} seal="停" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button variant="danger" disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>{L('停用', 'Suspend')}</Button></>}>
    <Notice tone="warn">{L('停用后店铺页面显示“页面不存在”，停用的店铺不能重新开启。', 'Once suspended the shop page shows "Page not found" and can\'t be reopened.')}</Notice>
    <Field label={L('原因（只记入审计）', 'Reason (audit log only)')}><textarea className="ol-textarea" rows={2} value={reason} placeholder={L('至少 3 个字', 'At least 3 characters')} onChange={event => setReason(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

// ---------------------------------------------------------------- PC 连接
type ConnectionFilter = 'ALL' | 'ALERT' | 'OK' | 'PAUSED';
const CONNECTIONS_PAGE_SIZE = 25;

function Connections() {
  useTitle(L('服务连接', 'Service connections'));
  const connections = useLoad(signal => api.adminConnections(signal), [], 30000);
  const ago = useAgo();
  const list = connections.data ?? [];
  const [filter, setFilter] = useState<ConnectionFilter>('ALL');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [modalAction, setModalAction] = useState<{ kind: 'pause' | 'reset'; conn: (typeof list)[number] } | null>(null);
  const [reason, setReason] = useState('');
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<unknown>(null);

  const health = (c: (typeof list)[number]): { tone: Tone; label: string } => c.pollingPausedAt ? { tone: 'warn', label: L('同步已暂停', 'Sync paused') }
    : c.status !== 'ACTIVE' ? { tone: 'bad', label: L('需要重新授权', 'Re-authorization needed') }
      : c.problem ? { tone: 'warn', label: L('同步异常', 'Sync problem') }
        : (c.openIssueCount ?? c.openIssues?.length ?? 0) > 0 ? { tone: 'warn', label: L('资源漂移', 'Resource drift') }
          : c.lastSyncedAt && Date.now() - new Date(c.lastSyncedAt).getTime() > 10 * 60000 ? { tone: 'warn', label: L('同步延迟', 'Sync delayed') }
            : { tone: 'ok', label: L('正常', 'Normal') };

  const searchNeedle = term.trim().toLowerCase();
  const filtered = useMemo(() => list.filter(c => {
    const h = health(c);
    if (filter === 'PAUSED' && !c.pollingPausedAt) return false;
    if (filter === 'OK' && h.tone !== 'ok') return false;
    if (filter === 'ALERT' && (Boolean(c.pollingPausedAt) || h.tone === 'ok')) return false;
    if (searchNeedle) {
      const hay = `${c.agentName ?? ''} ${c.externalAccountId} ${c.problem ?? ''}`.toLowerCase();
      if (!hay.includes(searchNeedle)) return false;
    }
    return true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [list, filter, searchNeedle]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / CONNECTIONS_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * CONNECTIONS_PAGE_SIZE, safePage * CONNECTIONS_PAGE_SIZE);
  useEffect(() => { setPage(1); }, [filter, searchNeedle]);

  const pollNow = async (c: (typeof list)[number]) => {
    setBusyId(c.id); setActionError(null); setActionNotice(null);
    try {
      await api.pollAdminConnection(c.id);
      setActionNotice(L(`已为 ${c.externalAccountId} 触发立即同步。`, `Immediate sync requested for ${c.externalAccountId}.`));
      connections.reload();
    } catch (err) { setActionError(err); }
    finally { setBusyId(null); }
  };

  const resumeNow = async (c: (typeof list)[number]) => {
    setBusyId(c.id); setActionError(null); setActionNotice(null);
    try {
      await api.resumeAdminConnection(c.id);
      setActionNotice(L(`已恢复 ${c.externalAccountId} 的定时同步。`, `Resumed sync for ${c.externalAccountId}.`));
      connections.reload();
    } catch (err) { setActionError(err); }
    finally { setBusyId(null); }
  };

  const submitModal = async () => {
    if (!modalAction || modalBusy || reason.trim().length < 2) return;
    setModalBusy(true); setModalError(null);
    try {
      if (modalAction.kind === 'pause') {
        await api.pauseAdminConnection(modalAction.conn.id, reason.trim());
        setActionNotice(L(`已暂停 ${modalAction.conn.externalAccountId} 的轮询同步。`, `Paused polling for ${modalAction.conn.externalAccountId}.`));
      } else {
        await api.resetAdminConnectionCheckpoint(modalAction.conn.id, reason.trim());
        setActionNotice(L(`已重置 ${modalAction.conn.externalAccountId} 的短信扫描游标。`, `Reset message cursor for ${modalAction.conn.externalAccountId}.`));
      }
      setModalAction(null); setReason(''); connections.reload();
    } catch (err) { setModalError(err); }
    finally { setModalBusy(false); }
  };

  const ok = list.filter(c => health(c).tone === 'ok').length;
  const alertCount = list.filter(c => !c.pollingPausedAt && health(c).tone !== 'ok').length;
  const pausedCount = list.filter(c => Boolean(c.pollingPausedAt)).length;
  return <>
    <PageHead eyebrow={L('运维', 'Operations')} title={L('服务连接', 'Service connections')} lead={L('每个代理的服务连接是否正常同步，支持立即同步、暂停/恢复轮询与重置短信扫描游标。默认将异常连接排在最前。', 'Whether each service connection is syncing; supports immediate sync, pause/resume polling and message cursor reset. Problem connections appear first.')} />
    {actionNotice && <div style={{ marginBottom: 14 }}><Notice tone="good">{actionNotice}</Notice></div>}
    {Boolean(actionError) && <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(actionError)}</Notice></div>}
    <div className="oc-kpis">
      <Kpi label={L('连接数', 'Connections')} icon={Cable} value={connections.data ? list.length : undefined} />
      <Kpi label={L('正常', 'Normal')} icon={BadgeCheck} tone="ok" value={connections.data ? ok : undefined} side={list.length ? <Ring value={ok / list.length * 100} tone={ok === list.length ? 'ok' : 'warn'} /> : undefined} />
      <Kpi label={L('同步异常', 'Sync issues')} icon={RefreshCw} tone={list.some(c => health(c).tone === 'warn') ? 'warn' : undefined} value={connections.data ? list.filter(c => health(c).tone === 'warn').length : undefined} />
      <Kpi label={L('需要授权', 'Needs authorization')} icon={XCircle} tone={list.some(c => health(c).tone === 'bad') ? 'bad' : undefined} value={connections.data ? list.filter(c => health(c).tone === 'bad').length : undefined} />
    </div>
    <Panel pad={false}>
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips
          label={L('按健康状态筛选', 'Filter by health')}
          value={filter}
          onChange={setFilter}
          items={[
            { value: 'ALL' as ConnectionFilter, label: L(`全部 (${list.length})`, `All (${list.length})`) },
            { value: 'ALERT' as ConnectionFilter, label: L(`异常告警 (${alertCount})`, `Alerts (${alertCount})`), tone: alertCount > 0 ? 'bad' : 'mute' },
            { value: 'OK' as ConnectionFilter, label: L(`正常 (${ok})`, `Normal (${ok})`), tone: 'ok' },
            { value: 'PAUSED' as ConnectionFilter, label: L(`已暂停 (${pausedCount})`, `Paused (${pausedCount})`), tone: 'warn' },
          ]}
        />
        <span className="oc-grow" />
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索代理名、PC 账号或异常码', 'Search agent, PC account or issue')} />
      </div>
      {connections.error ? <div className="oc-panel-body"><ErrorBox error={connections.error} onRetry={connections.reload} /></div> : !connections.data ? <div className="oc-panel-body"><SkeletonRows rows={5} /></div> : !filtered.length ? <Empty icon={Cable} title={filter !== 'ALL' || searchNeedle ? L('没有符合条件的连接', 'No matching connections') : L('还没有连接', 'No connections yet')} /> : <>
      <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('供号方', 'Provider')}</th><th>{L('账号', 'Account')}</th><th>{L('类型', 'Type')}</th><th>{L('状态', 'Status')}</th><th>{L('上次同步', 'Last sync')}</th><th>{L('授权有效至', 'Authorized until')}</th><th>{L('问题 / 告警', 'Issues')}</th><th /></tr></thead>
        <tbody>{paged.map(c => {
          const h = health(c);
          const busy = busyId === c.id;
          return <tr key={c.id}>
            <td>{c.agentName ?? L('自营', 'Own')}</td>
            <td className="oc-mono">{c.externalAccountId}</td>
            <td>{c.ownerKind === 'AGENT' ? L('代理', 'Agent') : L('自营', 'Own')}</td>
            <td>
              <Dot tone={h.tone}>{h.label}</Dot>
              {c.pollingPauseReason && <span className="oc-cell-sub">{c.pollingPauseReason}</span>}
            </td>
            <td title={formatTime(c.lastSyncedAt)}>{ago(c.lastSyncedAt)}</td>
            <td>{formatTime(c.refreshExpiresAt)}</td>
            <td className="oc-mono">
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {c.problem ? <Pill tone="warn">{c.problem}</Pill> : null}
                {(c.openIssueCount ?? c.openIssues?.length ?? 0) > 0 ? <Pill tone="bad">{L(`${c.openIssueCount ?? c.openIssues?.length} 条资源漂移`, `${c.openIssueCount ?? c.openIssues?.length} drift issue(s)`)}</Pill> : null}
                {!c.problem && !(c.openIssueCount ?? c.openIssues?.length ?? 0) ? '—' : null}
              </div>
            </td>
            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void pollNow(c)}><RefreshCw size={13} aria-hidden="true" />{L('立即同步', 'Sync')}</Button>
                {c.ownerKind === 'AGENT' && (c.pollingPausedAt
                  ? <Button size="sm" variant="primary" disabled={busy} onClick={() => void resumeNow(c)}>{L('恢复', 'Resume')}</Button>
                  : <Button size="sm" variant="quiet" disabled={busy} onClick={() => { setReason(''); setModalError(null); setModalAction({ kind: 'pause', conn: c }); }}>{L('暂停', 'Pause')}</Button>)}
                <Button size="sm" variant="quiet" disabled={busy} onClick={() => { setReason(''); setModalError(null); setModalAction({ kind: 'reset', conn: c }); }}>{L('重置游标', 'Reset cursor')}</Button>
              </div>
            </td>
          </tr>;
        })}</tbody></table></div>
        {totalPages > 1 && (
          <div className="oc-pager" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="ol-muted" style={{ fontSize: 13 }}>
              {L(`第 ${safePage} / ${totalPages} 页 · 共 ${filtered.length} 个连接`, `Page ${safePage} of ${totalPages} · ${filtered.length} connections`)}
            </span>
            <div className="ol-row" style={{ gap: 8 }}>
              <Button size="sm" variant="ghost" disabled={safePage <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>{L('上一页', 'Prev')}</Button>
              <Button size="sm" variant="ghost" disabled={safePage >= totalPages} onClick={() => setPage(p => Math.min(totalPages, p + 1))}>{L('下一页', 'Next')}</Button>
            </div>
          </div>
        )}
      </>}
    </Panel>
    {filtered.some(c => (c.openIssues?.length ?? 0) > 0) && (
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
    )}
    {modalAction && <Modal
      title={modalAction.kind === 'pause' ? L(`暂停同步 · ${modalAction.conn.externalAccountId}`, `Pause sync · ${modalAction.conn.externalAccountId}`) : L(`重置短信游标 · ${modalAction.conn.externalAccountId}`, `Reset message cursor · ${modalAction.conn.externalAccountId}`)}
      desc={modalAction.kind === 'pause' ? L('暂停后不再轮询新短信，Token 刷新仍会保持；可随时恢复。', 'Stops message polling while keeping OAuth refresh active; can be resumed anytime.') : L('清除短信分页扫描游标并触发重拉，已完成的截断时间保持不变。', 'Clears resumable scan cursor and triggers a fresh poll while preserving completed boundary.')}
      onClose={() => { if (!modalBusy) setModalAction(null); }}
      footer={<><Button variant="ghost" disabled={modalBusy} onClick={() => setModalAction(null)}>{L('取消', 'Cancel')}</Button>
        <Button variant={modalAction.kind === 'pause' ? 'danger' : 'primary'} disabled={modalBusy || reason.trim().length < 2} onClick={() => void submitModal()}>
          {modalBusy ? L('提交中…', 'Working…') : modalAction.kind === 'pause' ? L('确认暂停', 'Confirm pause') : L('确认重置', 'Confirm reset')}
        </Button></>}>
      <Field label={L('原因（记入审计，至少 2 个字）', 'Reason (audited, at least 2 chars)')}><input className="ol-input" value={reason} onChange={e => setReason(e.target.value)} placeholder={L('例如：排查上游同步卡顿', 'e.g. investigating sync stall')} /></Field>
      {Boolean(modalError) && <div style={{ marginTop: 10 }}><Notice tone="bad">{errorText(modalError)}</Notice></div>}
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
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<unknown>(null);
  const confirmRemove = async () => {
    if (!removing || removeBusy) return;
    setRemoveBusy(true); setRemoveError(null);
    try {
      await api.removeAdminPcWebhook(removing.connectionId);
      setRemoving(null);
      hooks.reload();
    } catch (err) { setRemoveError(err); }
    finally { setRemoveBusy(false); }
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
            {h.configured && <Button size="sm" variant="quiet" onClick={() => setRemoving(h)}>{L('移除', 'Remove')}</Button>}</span></td></tr>; })}</tbody></table></div>}
    </div>}
    {editing && <PcWebhookSecretModal item={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); hooks.reload(); }} />}
    {removing && <Modal title={L('移除短信推送', 'Remove SMS push')} desc={`${removing.agentName ?? ''} · ${removing.subject}`} onClose={() => { if (!removeBusy) { setRemoving(null); setRemoveError(null); } }}
      footer={<><Button variant="ghost" disabled={removeBusy} onClick={() => { setRemoving(null); setRemoveError(null); }}>{L('取消', 'Cancel')}</Button><Button variant="danger" disabled={removeBusy} onClick={() => void confirmRemove()}>{removeBusy ? L('正在移除…', 'Removing…') : L('移除', 'Remove')}</Button></>}>
      <Notice tone="warn">{L('移除后这个账号只靠主动拉取收短信；之后再填密钥会生成新的回调地址，需要到 PinClode 重新填写。', 'After removal this account relies on polling only; adding a secret again issues a new callback URL that must be re-entered in PinClode.')}</Notice>
      {removeError ? <div style={{ marginTop: 10 }}><Notice tone="bad">{errorText(removeError)}</Notice></div> : null}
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

