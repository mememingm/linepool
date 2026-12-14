import { useOutboundPages } from '../console/outbound-pages';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle, ArrowLeftRight, BellRing, Cable, CalendarClock, CheckCheck, CheckCircle2, Clock3, Coins, CreditCard, Download, Globe2, KeyRound,
  Layers, LayoutDashboard, MessageSquare, MessageSquareX, PackagePlus, Paperclip, PauseCircle, Radio, ReceiptText, RefreshCw, Search, Send, ShieldCheck, Shuffle, Smartphone,
  Store, TimerReset, Undo2, Users, Wallet, XCircle,
} from 'lucide-react';
import type { PcMessage, PcSession } from '@westripa/contracts';
import type {
  DuplexAdminSendGroup, DuplexAgentOutbound, DuplexAgentSendStats, DuplexCapabilityCode,
  OwnlineAgentNumber, OwnlineAgentNumbersSummary, OwnlineNumberStatus,
} from '@westripa/contracts/ownline';
import { api, errorText } from '../api';
import { logout, useSession } from '../session';
import { Button, ErrorBox, Modal, Notice, formatPhone, formatTime, go, useLoad, useTitle } from '../ui';
import { BRAND, IS_DUPLEX } from '../brand';
import { Seal } from '../ink';
import { ConsoleLoading, ConsoleShell, type NavGroup, type PaletteHit } from '../console/Shell';
import {
  AlertList, Bars, Chips, CodePill, Dot, Empty, Kpi, Legend, PageHead, Pager, Panel, Pill, Ring, SearchField, Segmented, SkeletonRows, Sparkline, StackBar, Track,
  exportCsv, greetingTitle, lastDays, todayLine, useAgo, useQueryParam, type AlertItem, type StackRow, type Tone,
} from '../console/kit';
import '../buyer/buyer.css';
import '../buyer/receipt.css';
import { AgentOrdersPage } from './AgentOrders';
import { AgentPlansPage } from './AgentPlans';
import { RevenuePage } from './Revenue';
import { BuyersPage, DomainsPage, SettingsPage } from './SelfservePages';
import { ShopPaymentPage } from './ShopPayment';
import { NumberPurchasePage } from './NumberPurchase';
import { PUSH_LABEL, PushSetupPage, SetupChecklist, pushState } from './PushSetup';
import { AgentTeamMembersPage, AgentTeamWalletPage, BatchAssignModal, BatchEntitlementModal, RandomAssignModal } from './AgentTeamPages';
import { GROUP as OUTBOUND_GROUP, errorLabel as outboundErrorLabel, formatBytes, messagePreviewText, mmsMediaLabel } from '../admin/DuplexAdmin';
import { L } from '../i18n';
import { MessageLine, emptyBodyText, senderText } from '../buyer/parts';

type AgentNumber = OwnlineAgentNumber;
type AgentNumbersSummary = OwnlineAgentNumbersSummary;
type Connection = NonNullable<PcSession['connection']>;

const OWNLINE_NAV: NavGroup[] = [
  { label: L('经营', 'Business'), items: [
    { path: '/agent', label: L('总览', 'Overview'), icon: LayoutDashboard, desc: L('今天的号码、短信和待处理问题', 'Today\'s numbers, messages and issues') },
    { path: '/agent/revenue', label: L('收益统计', 'Revenue'), icon: Wallet, desc: L('现金收入、订单构成和需要在 PinClode 续费的号码', 'Cash revenue, order mix and numbers to renew on PinClode') },
    { path: '/agent/orders', label: L('订单与租约', 'Orders & leases'), icon: ReceiptText, desc: L('本店订单记录与当前在租/保留期号码', 'Shop orders and active or grace-period leases') },
    { path: '/agent/inventory', label: L('号码库存', 'Inventory'), icon: Smartphone, desc: L('号码服务连接中的号码', 'Numbers on your number service connection') },
    { path: '/agent/stock', label: L('获取号码', 'Get numbers'), icon: PackagePlus, desc: L('一键向号码服务买号写卡，交付后自动进库存', 'Buy numbers from the number service in one step; they join your inventory when delivered') },
  ] },
  { label: L('工具', 'Tools'), items: [
    { path: '/agent/messages', label: L('短信取码', 'Messages'), icon: MessageSquare, desc: L('查看号码收到的短信和验证码', 'Messages and codes your numbers receive') },
    { path: '/agent/connection', label: L('服务连接', 'Service connection'), icon: Cable, desc: L('授权状态与数据同步', 'Authorization and data sync') },
    { path: '/agent/push', label: L('短信推送', 'SMS push'), icon: BellRing, desc: L('让号码服务收到短信后马上通知本站', 'Have the number service notify this site the moment an SMS arrives') },
  ] },
  { label: L('店铺', 'Shop'), items: [
    { path: '/agent/plans', label: L('套餐定价', 'Plan pricing'), icon: Coins, desc: L('设置租用套餐和保号价格', 'Set rental and number hold prices') },
    { path: '/agent/settings', label: L('店铺与设置', 'Shop & settings'), icon: Store, desc: L('开设店铺并管理资料和品牌', 'Open your shop and manage its profile and branding') },
    { path: '/agent/buyers', label: L('我的买家', 'My buyers'), icon: Users, desc: L('搜索买家并调整余额', 'Search buyers and adjust balances') },
    { path: '/agent/domains', label: L('店铺域名', 'Shop domains'), icon: Globe2, desc: L('验证和管理店铺域名', 'Verify and manage shop domains') },
    { path: '/agent/payment', label: L('收款开通', 'Payments'), icon: CreditCard, desc: L('申请自己的 USDT 收款，买家充值直接到你的地址', 'Apply for your own USDT merchant; buyer top-ups go straight to you') },
  ] },
];

const DUPLEX_NAV: NavGroup[] = [
  { label: L('团队与派号', 'Team & Dispatch'), items: [
    { path: '/agent/team', label: L('团队员工', 'Team members'), icon: Users, desc: L('创建员工账号、管理状态并快捷批量派号', 'Create staff accounts and quick-assign numbers') },
    { path: '/agent/inventory', label: L('号码库存与派号', 'Inventory & assign'), icon: Smartphone, desc: L('查看 PC 能力、批量购买功能档位、派号/收回/改派', 'Inspect PC capabilities, buy tiers, assign/revoke/reassign') },
    { path: '/agent/wallet', label: L('老板钱包与购档', 'Boss wallet & tiers'), icon: Wallet, desc: L('团队钱包充值、查看 5 档单价与购档消费记录', 'Top up boss wallet, view tier rates and purchase orders') },
  ] },
  { label: L('供号与排障', 'Provider & Diagnostics'), items: [
    { path: '/agent', label: L('供号总览', 'Provider overview'), icon: LayoutDashboard, desc: L('连接健康度、号码库存与今日收发排障概览', 'Connection health, inventory and today\'s SMS diagnostics') },
    { path: '/agent/messages', label: L('收发排障流水', 'Inbound & outbound logs'), icon: MessageSquare, desc: L('排查本连接下号码的完整入站短信与出站发信回执（支持按员工筛选）', 'Troubleshoot inbound SMS and outbound send receipts (filterable by staff)') },
    { path: '/agent/stock', label: L('获取号码', 'Get numbers'), icon: PackagePlus, desc: L('一键向 PinClode 买号写卡，交付后自动同步进库存', 'Order numbers from PinClode; delivered numbers sync automatically') },
  ] },
  { label: L('连接与推送', 'Connection & Push'), items: [
    { path: '/agent/connection', label: L('PinClode 连接', 'PinClode connection'), icon: Cable, desc: L('授权状态、同步时间线与通道诊断', 'Authorization status, sync timeline and channel diagnostics') },
    { path: '/agent/push', label: L('Webhook 推送', 'Webhook push'), icon: BellRing, desc: L('实时接收 PinClode 新短信推送并触发即时拉取', 'Receive real-time SMS pushes from PinClode') },
  ] },
];

const ACTIVE_NAV = IS_DUPLEX ? DUPLEX_NAV : OWNLINE_NAV;

export const STATUS: Record<OwnlineNumberStatus, { label: string; tone: Tone }> = {
  AVAILABLE: { label: L('在售', 'Available'), tone: 'ok' }, LOCKED: { label: L('锁定中', 'Held'), tone: 'info' }, LEASED: { label: L('已售', 'Sold'), tone: 'seal' },
  HELD: { label: L('保留期', 'Grace period'), tone: 'warn' }, PENDING: { label: L('待处理', 'Pending'), tone: 'warn' }, UNAVAILABLE: { label: L('不可用', 'Unavailable'), tone: 'bad' },
};

const TIER_LABEL: Record<DuplexCapabilityCode, { label: string; tone: Tone }> = {
  RECEIVE: { label: L('只收码', 'Receive'), tone: 'mute' },
  SEND: { label: L('双向收发', 'Two-way'), tone: 'seal' },
  MMS: { label: L('彩信图文', 'MMS'), tone: 'info' },
  MMS_VOICE: { label: L('彩信+语音', 'MMS + Voice msg'), tone: 'info' },
  VOICE: { label: L('全能含通话', 'Full + Call'), tone: 'ok' },
};

const UNAVAILABLE: Record<NonNullable<AgentNumber['unavailableReason']>, { label: string; hint: string }> = {
  OFFLINE: { label: L('离线', 'Offline'), hint: L('号码服务显示号码离线，请在号码服务中恢复在线后再上架。', 'The number service reports this number offline. Bring it back online there before listing it.') },
  EXPIRED: { label: L('号码已过期', 'Expired number'), hint: L('号码服务报告号码已过期，请在号码服务中续期；同步后会自动恢复。', 'The number service reports that this number has expired. Renew it there; it will recover on the next sync.') },
  EXPIRY_UNKNOWN: { label: L('缺少有效期', 'No expiry date'), hint: L('号码服务未返回号码有效期，无法确认还能出租多久，暂不上架。', 'The number service did not return a validity date, so we cannot tell how long it can be rented. Not listed for now.') },
  MISSING: { label: L('号码服务已移除', 'Removed from number service'), hint: L('最近一次同步时，号码服务中已没有这个号码。', 'The number service no longer had this number at the last sync.') },
};

const statusLabel = (n: AgentNumber) => n.status === 'UNAVAILABLE' && n.unavailableReason ? L(`不可用 · ${UNAVAILABLE[n.unavailableReason].label}`, `Unavailable · ${UNAVAILABLE[n.unavailableReason].label}`) : STATUS[n.status].label;
const DAY = 86400000;
const digits = (value: string) => value.replace(/\D/g, '');
function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

const PROBLEM_TEXT: Record<string, { tone: 'info' | 'warn' | 'bad'; text: string; href?: string; link?: string }> = {
  SOURCE_RESOURCE_ISSUE: { tone: 'info', text: L('连接正常。部分号码在号码服务中已过期、离线或被移除，这些号码不会上架；在号码服务续期后，下次同步会自动恢复。', 'The connection is fine. Some numbers are expired, offline or removed on the number service and will not be listed; they recover automatically after renewal.'),
    href: '/agent/inventory?status=UNAVAILABLE', link: L('查看这些号码', 'View these numbers') },
  PC_REGION_NOT_CONFIGURED: { tone: 'bad', text: L('站点还没有配置号码所在地区，号码暂时无法同步，请联系平台管理员。', 'The site has no region configured for these numbers, so they cannot sync. Contact the platform administrator.') },
  ACCESS_REFRESH_REQUIRED: { tone: 'warn', text: L('授权正在自动刷新，稍后会恢复。', 'Authorization is refreshing automatically.') },
  REFRESH_RETRYING: { tone: 'warn', text: L('授权续期暂时没有成功（网络或号码服务繁忙），系统会自动重试，不需要重新授权。', 'Renewing the authorization did not go through yet (network or a busy number service); it retries automatically — no need to re-authorize.') },
  REFRESH_RESULT_UNKNOWN: { tone: 'warn', text: L('授权续期被中断，系统正在自动重试。', 'An authorization renewal was interrupted; it is retrying automatically.') },
  PC_RATE_LIMITED: { tone: 'info', text: L('号码服务暂时限制了请求频率，同步会稍后自动继续。', 'The number service is rate-limiting requests for now; sync resumes automatically.') },
  PROVIDER_ACCESS_REJECTED: { tone: 'bad', text: L('号码服务拒绝了访问，请重新授权。', 'The number service rejected access; please re-authorize.') },
  REFRESH_REJECTED: { tone: 'bad', text: L('授权已失效，请重新授权号码服务。', 'Authorization expired; please re-authorize the number service.') },
  PC_SNAPSHOT_FAILED: { tone: 'warn', text: L('号码同步暂时失败，系统会自动重试。', 'Number sync failed for now; it will retry automatically.') },
  INBOX_RETRY_PENDING: { tone: 'warn', text: L('有短信正在重新投递，稍后会自动完成。', 'Some messages are being re-delivered automatically.') },
};

function connectionHealth(connection: Connection | null | undefined): { tone: Tone; label: string; seal: string } {
  if (!connection) return { tone: 'bad', label: L('尚未连接', 'Not connected'), seal: '断' };
  if (connection.pollingPausedAt) return { tone: 'warn', label: L('同步已暂停', 'Sync paused'), seal: '停' };
  if (connection.status !== 'ACTIVE') return { tone: 'bad', label: L('需要重新授权', 'Re-authorization needed'), seal: '断' };
  if (connection.lastSyncedAt && Date.now() - new Date(connection.lastSyncedAt).getTime() > 10 * 60000) return { tone: 'warn', label: L('同步延迟', 'Sync delayed'), seal: '缓' };
  return { tone: 'ok', label: L('连接正常', 'Connected'), seal: '通' };
}

/** Provider / Agent console. PinClode agents see only their own connection. */
export default function AgentShell({ path }: { path: string }) {
  const { session, refresh } = useSession();
  const authError = useQueryParam('authError');
  const duplexAdmin = !authError && IS_DUPLEX && session.status === 'user' && session.user.role === 'ADMIN';
  useEffect(() => { if (duplexAdmin) go('/admin', true); }, [duplexAdmin]);
  if (session.status === 'loading' || duplexAdmin) return <ConsoleLoading />;
  if (session.status === 'error') return <div className="ol-app"><main className="ol-main"><ErrorBox error={session.error} onRetry={refresh} /></main></div>;
  if (session.status === 'anonymous' || session.user.authKind !== 'PINCLODE' || session.user.role === 'ADMIN') return <AgentLogin signedIn={session.status === 'user'} admin={session.status === 'user' && session.user.role === 'ADMIN'} />;
  return <AgentConsole path={path} name={session.user.displayName} accountId={session.user.id} />;
}

function AgentConsole({ path, name, accountId }: { path: string; name: string; accountId: string }) {
  const authError = useQueryParam('authError');
  const [refreshTick, setRefreshTick] = useState(0);
  const pc = useLoad(signal => api.pcSession(signal, { includeNumbers: false }), [], 30000);
  const summaryLoad = useLoad(signal => api.agentNumbersSummary(signal), [], 30000);
  const shop = useLoad(signal => IS_DUPLEX ? Promise.resolve(null) : api.agentShop(signal), []);
  const push = useLoad(signal => api.agentPcWebhook(signal), [], 60000);
  const outboundStats = useLoad(signal => IS_DUPLEX ? api.duplexAgentStats(signal) : Promise.resolve(undefined), [], 30000);

  const connection = pc.data?.connection;
  const health = connectionHealth(connection);
  const summary = summaryLoad.data?.summary;
  const totalSynced = pc.data?.numberSummary?.total ?? summary?.total ?? pc.data?.numbers.length ?? 0;
  const reload = () => { pc.reload(); summaryLoad.reload(); shop.reload(); push.reload(); outboundStats.reload(); setRefreshTick(v => v + 1); };

  const alerts: AlertItem[] = [];
  if (pc.data && health.tone !== 'ok') alerts.push({ key: 'conn', tone: health.tone, icon: health.tone === 'bad' ? XCircle : PauseCircle, title: health.label, desc: health.tone === 'bad' ? L('号码和短信暂时无法同步，请重新授权号码服务', 'Numbers and messages can\'t sync — please re-authorize the number service') : L('同步没有按时完成，号码和短信可能不是最新', 'Sync is late; numbers and messages may be out of date'), href: '/agent/connection' });
  const pushStatus = push.data ? pushState(push.data) : null;
  if (pushStatus && pushStatus !== 'OK' && pushStatus !== 'NO_CONNECTION' && pushStatus !== 'SITE_OFF') alerts.push({ key: 'push', tone: 'warn', icon: BellRing, title: PUSH_LABEL[pushStatus].label, desc: L('在 PinClode 授权本站接收新短信后，买家几秒内就能收到短信；不授权只能靠定时拉取，会慢不少', 'Once you let this site receive new SMS in PinClode, buyers get SMS within seconds; otherwise messages arrive by slower polling'), href: '/agent/push' });
  if (IS_DUPLEX && outboundStats.data) {
    if (!outboundStats.data.sendEnabled) alerts.push({ key: 'send-off', tone: 'warn', icon: AlertTriangle, title: L('全站发信开关已关闭', 'Site-wide sending is off'), desc: L('当前由管理员暂停全站发信，仅入站收码正常', 'Sending is currently paused site-wide by admin; receiving works normally'), href: '/agent/messages?tab=outbound' });
    if (outboundStats.data.problems24h) alerts.push({ key: 'send-problems', tone: 'bad', icon: MessageSquareX, title: L('近 24h 有出站发信异常', 'Outbound SMS issues (24h)'), desc: L('本连接下存在失败或结果待确认（UNCERTAIN）的出站短信，点击立即排查', 'Failed or UNCERTAIN outbound SMS on your connection — click to troubleshoot'), count: outboundStats.data.problems24h, unit: L('条', 'SMS'), href: '/agent/messages?tab=outbound&group=FAILED' });
    if (outboundStats.data.stuck) alerts.push({ key: 'send-stuck', tone: 'warn', icon: Clock3, title: L('有出站短信卡住', 'Outbound SMS stuck'), desc: L('提交 10 分钟仍未收到回执或在等待连接恢复', 'No receipt after 10 minutes or waiting for connection'), count: outboundStats.data.stuck, unit: L('条', 'SMS'), href: '/agent/messages?tab=outbound&group=IN_FLIGHT' });
  }
  if (summary?.counts.PENDING) alerts.push({ key: 'pending', tone: 'warn', icon: TimerReset, title: L('号码待处理', 'Numbers pending'), desc: L('过了保留期，等待管理员满冷却期后重新上架', 'Past grace; waiting for an admin to relist after the cooldown'), count: summary.counts.PENDING, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=PENDING' });
  if (summary?.expiringSoon) alerts.push({ key: 'soon', tone: 'warn', icon: CalendarClock, title: L('已售号码 3 天内到期', 'Sold numbers expiring within 3 days'), desc: L('到期后号主进入默认 7 天保留期', 'After expiry the owner enters the default 7-day retention period'), count: summary.expiringSoon, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=SOON' });
  if (summary?.counts.HELD) alerts.push({ key: 'held', tone: 'info', icon: Clock3, title: L('号码在保留期', 'Numbers in grace period'), desc: L('号主仍可续费，期间不会再卖', 'The owner can still renew; not resold meanwhile'), count: summary.counts.HELD, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=HELD' });
  if (!IS_DUPLEX) {
    if (shop.data === null) alerts.push({ key: 'shop', tone: 'mute', icon: Store, title: L('还没有店铺', 'No shop yet'), desc: L('在“店铺与设置”里开店后，就能定价、上架号码', 'Open your shop in Shop & settings to price plans and list numbers'), href: '/agent/settings' });
    else if (shop.data?.status === 'SUSPENDED') alerts.push({ key: 'shop', tone: 'bad', icon: Store, title: L('店铺已停用', 'Shop suspended'), desc: L('店铺页面对外显示"页面不存在"', 'The shop page shows "Page not found" to visitors'), href: '/agent/settings' });
  }
  alerts.sort((a, b) => ['bad', 'warn', 'info', 'mute', 'ok', 'seal'].indexOf(a.tone) - ['bad', 'warn', 'info', 'mute', 'ok', 'seal'].indexOf(b.tone));

  const search = (term: string): PaletteHit[] => {
    const trimmed = term.trim();
    if (trimmed.length < 2) return [];
    const d = digits(trimmed);
    const hits: PaletteHit[] = [];
    if (d.length >= 2) {
      hits.push({
        key: `inv:${d}`,
        label: L(`在号码库存中检索 "${trimmed}"`, `Search inventory for "${trimmed}"`),
        sub: IS_DUPLEX ? L('号码库存与额度', 'Inventory & quota') : L('服务端全量匹配号码或号主编号', 'Server-side search across all numbers and owners'),
        href: `/agent/inventory?search=${encodeURIComponent(trimmed)}`,
        icon: Smartphone,
      });
    }
    hits.push({
      key: `msg:${trimmed}`,
      label: L(`在全部短信中检索 "${trimmed}"`, `Search all messages for "${trimmed}"`),
      sub: IS_DUPLEX ? L('入站收信流水（正文、发送方、号码或验证码）', 'Inbound logs (text, sender, number or code)') : L('匹配短信正文、发送方、号码或验证码', 'Matches message text, sender, number or code'),
      href: `/agent/messages?search=${encodeURIComponent(trimmed)}`,
      icon: MessageSquare,
    });
    if (IS_DUPLEX) {
      hits.push({ key: `out:${trimmed}`, label: L(`在出站发信中搜索 "${trimmed}"`, `Search outbound SMS for "${trimmed}"`), sub: L('出站发信排障（正文、对端号、OUT 编号）', 'Outbound diagnostics (text, peer, OUT-ID)'), href: `/agent/messages?tab=outbound&search=${encodeURIComponent(trimmed)}`, icon: Send });
    }
    return hits;
  };

  const groups = ACTIVE_NAV.map(g => ({ ...g, items: g.items.map(item => item.path === '/agent' ? { ...item, badge: alerts.filter(a => a.tone === 'bad' || a.tone === 'warn').length || undefined } : item) }));
  const ctx: Ctx = { pc, summaryLoad, shop, push, outboundStats, name, alerts, health, refreshTick };
  const plansPage = shop.error ? <ErrorBox error={shop.error} onRetry={shop.reload} />
    : shop.data === undefined ? <Panel><SkeletonRows rows={3} /></Panel>
      : shop.data === null ? <Panel title={L('先开设店铺', 'Open your shop first')}><Notice>{L('开店后即可为本店套餐定价。', 'Open your shop before setting its plan prices.')} <a href="/agent/settings">{L('前往开店', 'Open shop settings')}</a></Notice></Panel>
        : <AgentPlansPage />;
  const pages: Record<string, ReactNode> = IS_DUPLEX
    ? {
        '/agent': <Overview {...ctx} />,
        '/agent/team': <AgentTeamMembersPage />,
        '/agent/wallet': <AgentTeamWalletPage userId={accountId} />,
        '/agent/inventory': <Inventory {...ctx} />,
        '/agent/messages': <Messages pcSession={pc.data} summary={summary} />,
        '/agent/stock': <NumberPurchasePage key={accountId} accountId={accountId} onDelivered={summaryLoad.reload} />,
        '/agent/connection': <ConnectionPage pc={pc} summary={summary} />,
        '/agent/push': <PushSetupPage />,
      }
    : {
        '/agent': <Overview {...ctx} />,
        '/agent/inventory': <Inventory {...ctx} />,
        '/agent/stock': <NumberPurchasePage key={accountId} accountId={accountId} onDelivered={summaryLoad.reload} />,
        '/agent/messages': <Messages pcSession={pc.data} summary={summary} />,
        '/agent/connection': <ConnectionPage pc={pc} summary={summary} />,
        '/agent/push': <PushSetupPage />,
        '/agent/settings': <SettingsPage shop={shop} areas={summary?.areas ?? []} />,
        '/agent/plans': plansPage,
        '/agent/revenue': <RevenuePage />,
        '/agent/orders': <AgentOrdersPage />,
        '/agent/buyers': <BuyersPage shop={shop} />,
        '/agent/domains': <DomainsPage shop={shop} />,
        '/agent/payment': <ShopPaymentPage />,
      };

  return <ConsoleShell
    area={IS_DUPLEX ? L('自营供号排障台', 'Provider console') : L('代理工作台', 'Agent console')}
    brandHref="/agent"
    groups={groups}
    current={pages[path] ? path : ''}
    alerts={alerts}
    onRefresh={reload}
    search={search}
    user={{ name, sub: connection ? L(`服务账号 · ${connection.externalAccountId}`, `Service account · ${connection.externalAccountId}`) : L('服务账号', 'Service account') }}
    onLogout={() => void logout(IS_DUPLEX ? '/agent' : '/')}
    status={<div className="oc-status">
      <strong><i className="oc-status-dot" data-tone={health.tone} aria-hidden="true" />{health.label}</strong>
      <span>{L('最近同步 ·', 'Last sync ·')} {connection?.lastSyncedAt ? formatTime(connection.lastSyncedAt).slice(5) : '—'}</span>
      <span>{pc.data ? L(`${totalSynced} 个号码来自号码服务`, `${totalSynced} numbers from the number service`) : L('正在读取连接…', 'Loading connection…')}</span>
    </div>}>
    {authError && <Notice tone="bad">{providerAuthError(authError)}</Notice>}
    <div key={refreshTick} style={{ display: 'contents' }}>{pages[path] ?? <Empty icon={AlertTriangle} title={L('页面不存在', 'Page not found')} action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent">{L('回到总览', 'Back to overview')}</a>} />}</div>
  </ConsoleShell>;
}

type Ctx = {
  pc: ReturnType<typeof useLoad<PcSession>>;
  summaryLoad: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.agentNumbersSummary>>>>;
  shop: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.agentShop>>>>;
  push: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.agentPcWebhook>>>>;
  outboundStats: ReturnType<typeof useLoad<DuplexAgentSendStats | undefined>>;
  name: string;
  alerts: AlertItem[];
  health: ReturnType<typeof connectionHealth>;
  refreshTick: number;
};

// ---------------------------------------------------------------- 总览
function Overview({ pc, summaryLoad, shop, push, outboundStats, name, alerts, health, refreshTick }: Ctx) {
  useTitle(IS_DUPLEX ? L('自营供号总览', 'Provider overview') : L('代理总览', 'Agent overview'));
  const hasShop = Boolean(shop.data);
  const plans = useLoad(signal => !IS_DUPLEX && hasShop ? api.agentPlans(signal) : Promise.resolve(null), [hasShop]);
  const messages = useLoad(signal => api.pcMessages({ pageSize: 20 }, signal), [refreshTick], 60000);
  const summary = summaryLoad.data?.summary;
  // Shown until every step is done; each row links to the page that completes it.
  const checklist = !IS_DUPLEX && pc.data && push.data && shop.data !== undefined && summary ? [
    { key: 'connection', done: Boolean(pc.data.connection) && health.tone !== 'bad', href: '/agent/connection',
      title: L('授权号码服务', 'Authorize the number service'), desc: L('用 PinClode 账号授权，号码会自动同步过来。', 'Authorize with your PinClode account so your numbers sync here.') },
    ...(pushState(push.data) === 'SITE_OFF' ? [] : [{ key: 'push', done: pushState(push.data) === 'OK', href: '/agent/push',
      title: L('开启短信推送', 'Turn on SMS push'), desc: L('在 PinClode 授权一次，买家几秒内就能收到验证码。', 'One authorization in PinClode; buyers then get codes within seconds.') }]),
    { key: 'shop', done: hasShop, href: '/agent/settings',
      title: L('开店', 'Open your shop'), desc: L('填写店铺地址和名称。', 'Choose a shop address and name.') },
    { key: 'plans', done: Boolean(plans.data?.some(plan => plan.active && plan.points)), href: '/agent/plans',
      title: L('给套餐定价', 'Price your plans'), desc: L('至少开启一档租用套餐。', 'Turn on at least one rental plan.') },
    { key: 'listing', done: summary.listedCount > 0, href: '/agent/inventory',
      title: L('上架号码', 'List numbers'), desc: L('在号码库存里选择号码上架。', 'Pick numbers to list in Inventory.') },
  ] : null;
  const [range, setRange] = useState<7 | 14 | 30>(14);
  const count = (s: OwnlineNumberStatus) => summary?.counts[s] ?? 0;
  const total = summary?.total ?? 0;
  const sold = count('LEASED') + count('HELD') + count('LOCKED');
  const expiringSoon = summary?.expiringSoon ?? 0;
  const msgs = messages.data?.items;
  // Counted on the server: the message list only holds the latest page, which made the trend look like "all today".
  const daily = useLoad(signal => api.pcMessagesDaily(30, signal), [], 60000);
  const perDay = useMemo(() => new Map((daily.data ?? []).map(row => [row.day, row.count])), [daily.data]);
  const series = (days: number) => lastDays(days).map((d, i, all) => ({ ...d, value: perDay.get(d.key) ?? 0, highlight: i === all.length - 1 }));
  const week = series(7);
  const trend = series(range);
  const trendTotal = trend.reduce((s, r) => s + r.value, 0);
  const codes = msgs?.filter(m => m.verificationCode).length ?? 0;
  const distribution: StackRow[] = (Object.keys(STATUS) as OwnlineNumberStatus[]).map(s => ({ key: s, label: STATUS[s].label, value: count(s), tone: STATUS[s].tone })).filter(r => r.value);
  const areas = (summary?.areas ?? []).slice(0, 7);
  const urgent = alerts.filter(a => a.tone === 'bad').length;
  const ago = useAgo();
  const ob = outboundStats.data;

  return <>
    <PageHead
      eyebrow={<>{todayLine()} · {IS_DUPLEX ? L('NoonPing 自营供号与消息排障台', 'NoonPing Self-owned Provider & Diagnostics') : (shop.data ? shop.data.profile.name : shop.data === null ? L('尚未开店', 'No shop yet') : L('代理', 'Agent'))}</>}
      title={greetingTitle(name)}
      lead={!summary ? L('正在汇总你的号码和短信…', 'Summarizing your numbers and messages…') : urgent ? L(<>有 <b>{urgent}</b> 项问题会影响收码，建议先处理。</>, <><b>{urgent}</b> issues are affecting your messages — handle them first.</>) : alerts.length ? L('没有紧急问题，下面有几项可以留意。', 'Nothing urgent, a few things worth a look below.') : L('一切正常，号池与短信都在按时同步。', 'All good — numbers and messages are syncing on time.')}
      actions={<>
        <a className="ol-btn ol-btn-ghost ol-btn-md" href={IS_DUPLEX ? '/agent/messages?tab=outbound' : '/agent/messages'}>
          <MessageSquare size={15} aria-hidden="true" />{IS_DUPLEX ? L('收发排障', 'SMS logs') : L('取码', 'Messages')}
        </a>
        <PcBuyLink className="ol-btn ol-btn-primary ol-btn-md"><PackagePlus size={15} aria-hidden="true" />{L('获取号码', 'Get numbers')}</PcBuyLink>
      </>}
    />
    {checklist && <SetupChecklist items={checklist} />}
    {IS_DUPLEX && ob && (
      <div className="oc-kpis">
        <Kpi label={L('今日出站发信', 'Outbound today')} icon={Send} tone="seal" value={ob.today.total} href="/agent/messages?tab=outbound"
          foot={<span>{ob.sendEnabled ? L('全站发信已开启', 'Site-wide sending on') : L('全站发信已关闭', 'Site-wide sending off')}</span>} />
        <Kpi label={L('今日已送达', 'Delivered today')} icon={CheckCheck} tone="ok" value={ob.today.delivered} href="/agent/messages?tab=outbound&group=DELIVERED"
          foot={<span>{L(`另有 ${ob.today.sent} 条已发出未回执`, `${ob.today.sent} sent without receipt`)}</span>} />
        <Kpi label={L('今日失败 / 未知', 'Failed / Unknown')} icon={MessageSquareX} tone={ob.today.failed + ob.today.uncertain ? 'bad' : undefined}
          value={ob.today.failed + ob.today.uncertain} href="/agent/messages?tab=outbound&group=FAILED"
          foot={<span>{L(`24h 异常 ${ob.problems24h} 条 · 卡住 ${ob.stuck} 条`, `${ob.problems24h} issues (24h) · ${ob.stuck} stuck`)}</span>} />
        <Kpi label={L('发送中', 'In flight')} icon={Clock3} tone="info" value={ob.today.inFlight} href="/agent/messages?tab=outbound&group=IN_FLIGHT"
          foot={<span>{L('等待 PinClode 最终回执', 'Waiting for PinClode receipt')}</span>} />
      </div>
    )}
    <div className="oc-kpis">
      <Kpi label={L('号码总数', 'Total numbers')} icon={Smartphone} value={summary ? total : undefined} href="/agent/inventory" side={summary && total ? <Ring value={sold / total * 100} tone="seal" label={L(`已售占比 ${Math.round(sold / total * 100)}%`, `${Math.round(sold / total * 100)}% sold`)} /> : undefined} foot={summary && <span>{L('已售占比 · 含保留期与锁定', 'Sold share · incl. grace and held')}</span>} />
      <Kpi label={L('在售号码', 'Available')} icon={CheckCircle2} tone="ok" value={summary ? count('AVAILABLE') : undefined} href="/agent/inventory?status=AVAILABLE" foot={summary && (count('LOCKED') ? <Pill tone="info">{count('LOCKED')} {L('个正被买家锁定', 'held by buyers')}</Pill> : <span>{IS_DUPLEX ? L(`已上架 ${summary.listedCount} 个`, `${summary.listedCount} listed`) : L('官方站可选号码', 'Listed on the official site')}</span>)} />
      <Kpi label={L('已售号码', 'Sold')} icon={ShieldCheck} tone="seal" value={summary ? count('LEASED') : undefined} href="/agent/inventory?status=LEASED" foot={summary && (expiringSoon ? <Pill tone="warn">{expiringSoon} {L('个 3 天内到期', 'expiring within 3 days')}</Pill> : <span>{L('号主正在使用', 'In use by owners')}</span>)} />
      <Kpi label={IS_DUPLEX ? L('近 7 天入站短信', 'Inbound SMS (7d)') : L('近 7 天短信', 'SMS, last 7 days')} icon={MessageSquare} tone="info" value={daily.data ? week.reduce((s, r) => s + r.value, 0) : undefined} href="/agent/messages" side={<Sparkline values={week.map(r => r.value)} />} foot={msgs && <span>{L(`最近 ${msgs.length} 条里 ${codes} 条带验证码`, `${codes} of the latest ${msgs.length} have codes`)}</span>} />
    </div>
    <div className="oc-grid">
      <Panel span={7} title={IS_DUPLEX ? L('待处理与排障告警', 'Alerts & diagnostics') : L('待处理', 'Pending')} desc={L('按影响程度排序，点击直接定位', 'By impact — click to jump')}>{!summary ? <SkeletonRows /> :
        <AlertList items={alerts} empty={<><Seal chars="安" size={52} /><b>{L('没有需要处理的问题', 'Nothing to handle')}</b><span>{L('号码、连接与通道均正常。新的异常会第一时间出现在这里。', 'Numbers, connection and channels are fine. New issues appear here right away.')}</span></>} />}</Panel>
      <Panel span={5} title={L('号码状态', 'Number status')} desc={L(`共 ${total} 个号码`, `${total} numbers`)} action={<a href="/agent/inventory">{L('查看', 'View')}</a>}>{!summary ? <SkeletonRows /> : <>
        <div className="oc-big"><b>{total ? Math.round(count('AVAILABLE') / total * 100) : 0}%</b><span>{L('在售比例', 'Available share')}</span></div>
        <StackBar rows={distribution} /><Legend rows={distribution} /></>}</Panel>
    </div>
    <div className="oc-grid">
      <Panel span={8} title={L('入站短信趋势', 'Inbound SMS trend')} desc={L('按收到时间统计最近入站短信', 'Recent inbound messages by time received')} action={<Segmented label={L('时间范围', 'Time range')} value={range} onChange={setRange} options={[{ value: 7, label: L('7 天', '7 d') }, { value: 14, label: L('14 天', '14 d') }, { value: 30, label: L('30 天', '30 d') }]} />}>
        {daily.error && !daily.data ? <ErrorBox error={daily.error} onRetry={daily.reload} /> : !daily.data ? <SkeletonRows rows={5} /> : <>
          <div className="oc-chart-stats"><div><b>{trendTotal}</b><span>{L('条短信', 'messages')}</span></div><div><b>{(trendTotal / range).toFixed(1)}</b><span>{L('日均', 'per day')}</span></div><div><b>{health.label}</b><span>{L('连接', 'Connection')}</span></div></div>
          {trendTotal ? <Bars key={range} rows={trend} unit={L(' 条', ' SMS')} /> : <Empty icon={MessageSquare} title={L('这段时间没有短信', 'No messages in this period')} desc={L('号码收到短信后，趋势会显示在这里。', 'The trend appears once your numbers receive messages.')} />}</>}
      </Panel>
      <Panel span={4} title={L('区号分布', 'By area code')} desc={L('在售 / 全部', 'Available / total')} action={<PcBuyLink>{L('补货', 'Restock')}</PcBuyLink>}>{!summary ? <SkeletonRows /> : areas.length ? <div className="oc-rows">
        {areas.map(row => <div key={row.area} className="oc-row-bar"><span className="oc-num">{row.area}</span><Track value={row.total ? row.available / row.total * 100 : 0} tone={row.available ? 'ok' : 'warn'} /><b>{row.available}/{row.total}</b></div>)}
      </div> : <Empty icon={Smartphone} title={L('还没有号码', 'No numbers yet')} action={<PcBuyLink className="ol-btn ol-btn-ghost ol-btn-sm">{L('获取号码', 'Get numbers')}</PcBuyLink>} />}</Panel>
    </div>
    <div className="oc-grid">
      <Panel span={7} title={L('最新入站短信', 'Latest inbound SMS')} desc={L('本连接下所有号码', 'All numbers on your connection')} action={<a href="/agent/messages">{L('全部流水', 'All logs')}</a>} pad={false}>
        {!msgs ? <div className="oc-panel-body"><SkeletonRows /></div> : msgs.length ? <div className="oc-feed">{msgs.slice(0, 5).map(m => <MessageRow key={m.id} m={m} ago={ago} />)}</div>
          : <Empty icon={MessageSquare} title={L('还没有短信', 'No messages yet')} />}</Panel>
      <Panel span={5} title={L('补号流程', 'How to restock')} desc={L('通过 PinClode 购买号码，自动同步入池', 'Order through PinClode; synced automatically')}><BuySteps pc={pc} /></Panel>
    </div>
  </>;
}

function MessageRow({ m, ago, fresh }: { m: PcMessage; ago: (v: string) => string; fresh?: boolean }) {
  const isMms = m.messageKind === 'MMS' || Boolean(m.attachments?.length);
  const mmsTag = isMms
    ? ` · MMS${m.mediaType ? ` (${mmsMediaLabel(m.mediaType)})` : ''}${m.attachments?.length ? ` · ${L(`${m.attachments.length} 附件`, `${m.attachments.length} att`)}` : ''}`
    : '';
  const ownerSub = m.ownerPublicNo === undefined ? null : m.ownerPublicNo ? L(`号主 ${m.ownerPublicNo}`, `Owner ${m.ownerPublicNo}`) : L('未出租', 'Not rented');
  const numberSub = [ownerSub, mmsTag ? mmsTag.slice(3) : null].filter(Boolean).join(' · ') || null;
  const displayBody = m.body
    ? (m.mmsSubject ? `[${m.mmsSubject}] ${m.body}` : m.body)
    : isMms
      ? messagePreviewText({ content: '', messageKind: 'MMS', mediaType: m.mediaType, mmsSubject: m.mmsSubject, attachments: m.attachments })
      : '';
  return <MessageLine sender={m.sender} body={displayBody} code={m.verificationCode ?? null} receivedAt={m.receivedAt} ago={ago} fresh={fresh} labeled
    numberLabel={formatPhone(m.phoneNumber)} numberHref={`/agent/inventory?numberId=${m.numberId}`}
    numberSub={numberSub} />;
}

function upstreamBadge(n: AgentNumber): { tone: Tone; label: string } | null {
  if (n.sourceMissing || n.upstreamHealth === 'MISSING') return { tone: 'bad', label: L('上游已丢失', 'Upstream missing') };
  if (n.upstreamHealth === 'CONFLICT') return { tone: 'bad', label: L('上游账号冲突', 'Account conflict') };
  if (n.upstreamHealth === 'OFFLINE' || (n.resourceStatus && n.resourceStatus !== 'ONLINE' && n.resourceStatus !== 'LOCAL')) return { tone: 'bad', label: L('上游离线', 'Upstream offline') };
  if (n.upstreamHealth === 'EXPIRED') return { tone: 'warn', label: L('上游已过期', 'Upstream expired') };
  if (n.manualHold) return { tone: 'warn', label: L('人工锁定', 'Manual hold') };
  return null;
}

// ---------------------------------------------------------------- 号码库存与额度（服务端分页）
type InvFilter = OwnlineNumberStatus | 'SOON' | 'UPSTREAM_ISSUE' | 'ISSUE' | '';
type InvSort = 'number' | 'expiry' | 'pc_expiry';
function Inventory({ summaryLoad, shop }: Ctx) {
  useTitle(IS_DUPLEX ? L('号码库存与派号', 'Inventory & dispatch') : L('号码库存', 'Inventory'));
  const statusParam = useQueryParam('status');
  const numberParam = useQueryParam('numberId');
  const searchParam = useQueryParam('search');
  const sortParam = useQueryParam('sort');
  const memberParam = useQueryParam('memberUserId');
  const [filter, setFilter] = useState<InvFilter>((statusParam as InvFilter) || '');
  const [assignmentFilter, setAssignmentFilter] = useState<'ALL' | 'ASSIGNED' | 'UNASSIGNED'>('ALL');
  const [memberUserId, setMemberUserId] = useState(memberParam);
  const [area, setArea] = useState('');
  const [term, setTerm] = useState(searchParam || '');
  const debouncedSearch = useDebounced(term.trim(), 300);
  const [sort, setSort] = useState<InvSort>(sortParam === 'expiry' || sortParam === 'pc_expiry' ? sortParam : 'number');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(numberParam);
  const [selectedItem, setSelectedItem] = useState<AgentNumber | null>(null);
  const [selectedMap, setSelectedMap] = useState<Map<string, AgentNumber>>(() => new Map());
  const [selectionLimitHit, setSelectionLimitHit] = useState(false);
  const [listingBusy, setListingBusy] = useState(false);
  const [listingError, setListingError] = useState<unknown>(null);
  const [listingNotice, setListingNotice] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [buyTierOpen, setBuyTierOpen] = useState(false);
  const [assignModal, setAssignModal] = useState<'assign' | 'reassign' | null>(null);
  const [randomAssignOpen, setRandomAssignOpen] = useState(false);
  const teamMembersLoad = useLoad(signal => IS_DUPLEX ? api.duplexTeamMembers(signal) : Promise.resolve([]), [], 30000);
  const teamMembers = teamMembersLoad.data ?? [];

  useEffect(() => { setFilter((statusParam as InvFilter) || ''); }, [statusParam]);
  useEffect(() => { setMemberUserId(memberParam); }, [memberParam]);
  useEffect(() => { if (numberParam) setSelected(numberParam); }, [numberParam]);
  useEffect(() => { setTerm(searchParam || ''); }, [searchParam]);
  useEffect(() => { setSort(sortParam === 'expiry' || sortParam === 'pc_expiry' ? sortParam : 'number'); }, [sortParam]);
  useEffect(() => { setPage(1); }, [filter, assignmentFilter, memberUserId, area, debouncedSearch, sort]);

  const syncTimersRef = useRef<number[]>([]);
  useEffect(() => () => { syncTimersRef.current.forEach(t => window.clearTimeout(t)); syncTimersRef.current = []; }, []);

  const isIssueFilter = filter === 'ISSUE' || filter === 'UPSTREAM_ISSUE';
  const pageData = useLoad(
    signal => api.agentNumbers({
      page,
      pageSize: IS_DUPLEX ? 25 : 50,
      status: filter && !isIssueFilter ? filter : undefined,
      upstreamHealth: isIssueFilter ? 'ISSUE' : undefined,
      area: area || undefined,
      assignment: IS_DUPLEX && assignmentFilter !== 'ALL' ? assignmentFilter : undefined,
      memberUserId: IS_DUPLEX && memberUserId ? memberUserId : undefined,
      search: debouncedSearch || undefined,
      sort,
      numberId: numberParam || undefined,
    }, signal),
    [page, filter, assignmentFilter, memberUserId, area, debouncedSearch, sort, numberParam],
    30000,
  );

  const reloadAll = () => { pageData.reload(); summaryLoad.reload(); if (IS_DUPLEX) teamMembersLoad.reload(); };
  const syncNow = async () => {
    setSyncing(true); setListingError(null); setListingNotice(null);
    syncTimersRef.current.forEach(t => window.clearTimeout(t));
    syncTimersRef.current = [];
    try {
      await api.agentSyncNumbers();
      setListingNotice(L('已请求同步，新号码会在几秒内出现。', 'Sync requested — new numbers will appear within a few seconds.'));
      syncTimersRef.current.push(window.setTimeout(reloadAll, 5000), window.setTimeout(reloadAll, 15000));
    } catch (error) { setListingError(error); }
    finally { syncTimersRef.current.push(window.setTimeout(() => setSyncing(false), 5000)); }
  };

  const rows = pageData.data?.items ?? [];
  const summary = pageData.data?.summary ?? summaryLoad.data?.summary;
  const pagination = pageData.data?.pagination ?? { page, pageSize: IS_DUPLEX ? 25 : 50, totalItems: rows.length, totalPages: 1 };
  const pages = Math.max(1, pagination.totalPages);
  const current = Math.min(page, pages);
  useEffect(() => { if (pageData.data?.pagination && page > pages) setPage(pages); }, [pageData.data, page, pages]);

  const areas = (summary?.areas ?? []).filter(a => /^[2-9]\d{2}$/.test(a.area));
  const totalAll = summary?.total ?? pagination.totalItems;
  const chips = [
    { value: '' as InvFilter, label: L('全部', 'All'), count: totalAll },
    ...(Object.keys(STATUS) as OwnlineNumberStatus[])
      .map(s => ({ value: s as InvFilter, label: STATUS[s].label, tone: STATUS[s].tone, count: summary?.counts[s] ?? 0 }))
      .filter(c => c.count > 0 || filter === c.value),
    { value: 'SOON' as InvFilter, label: L('3 天内到期', 'Expiring in 3 days'), tone: 'bad' as Tone, count: summary?.expiringSoon ?? 0 },
    { value: 'UPSTREAM_ISSUE' as InvFilter, label: L('上游异常', 'Upstream issues'), tone: 'bad' as Tone },
  ];
  const detail = rows.find(n => n.id === selected)
    ?? (pageData.data?.selectedNumber?.id === selected ? pageData.data.selectedNumber : undefined)
    ?? (selectedItem?.id === selected ? selectedItem : undefined);

  const select = (n: AgentNumber) => {
    setSelected(n.id);
    setSelectedItem(n);
    if (window.matchMedia('(max-width: 1180px)').matches) window.setTimeout(() => document.getElementById('oc-number-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };
  const toggleNumber = (n: AgentNumber, checked: boolean) => {
    if (checked && selectedMap.size >= 500 && !selectedMap.has(n.id)) { setSelectionLimitHit(true); return; }
    setSelectedMap(currentMap => {
      const next = new Map(currentMap);
      if (checked) next.set(n.id, n); else next.delete(n.id);
      return next;
    });
  };
  const togglePage = (checked: boolean) => {
    const additions = rows.filter(number => !selectedMap.has(number.id));
    if (checked && selectedMap.size + additions.length > 500) setSelectionLimitHit(true);
    setSelectedMap(currentMap => {
      const next = new Map(currentMap);
      if (!checked) for (const number of rows) next.delete(number.id);
      else for (const number of rows) { if (next.size >= 500) break; next.set(number.id, number); }
      return next;
    });
  };
  const selectedRows = [...selectedMap.values()];
  const listable = selectedRows.filter(number => number.status === 'AVAILABLE' && !number.listed);
  const unlistable = selectedRows.filter(number => number.listed);
  const changeListing = async (listed: boolean) => {
    const targets = listed ? listable : unlistable;
    if (listingBusy || !targets.length || targets.length > 500) return;
    setListingBusy(true); setListingError(null); setListingNotice(null);
    try {
      const result = await api.setAgentListing({ numberIds: targets.map(number => number.id), listed });
      const skipped = result.listed ? targets.length - result.updated : 0;
      setListingNotice(L(`${result.updated} 个号码已${result.listed ? '上架' : '下架'}。${skipped > 0 ? `跳过 ${skipped} 个已售或卖过的号码。` : ''}`, `${result.updated} numbers ${result.listed ? 'listed' : 'unlisted'}.${skipped > 0 ? ` Skipped ${skipped} sold or previously sold.` : ''}`));
      setSelectedMap(new Map()); setSelectionLimitHit(false);
    } catch (error) { setListingError(error); }
    finally { reloadAll(); setListingBusy(false); }
  };
  const unlistedAvailable = summary?.unlistedAvailableCount ?? 0;
  const [confirmAll, setConfirmAll] = useState(false);
  const listAll = async () => {
    if (listingBusy) return;
    setConfirmAll(false); setListingBusy(true); setListingError(null); setListingNotice(null);
    try {
      const result = await api.listAllAgentNumbers();
      setListingNotice(result.updated ? L(`已上架 ${result.updated} 个号码。`, `${result.updated} numbers listed.`) : L('没有可以上架的号码。', 'No numbers could be listed.'));
      setSelectedMap(new Map()); setSelectionLimitHit(false);
    } catch (error) { setListingError(error); }
    finally { reloadAll(); setListingBusy(false); }
  };

  const selectedIds = selectedRows.map(n => n.id);
  const revocableIds = selectedRows.filter(n => n.leaseSource === 'TEAM_ASSIGN' && n.assignedMember).map(n => n.id);
  const revokeSelected = async () => {
    if (listingBusy || !revocableIds.length) return;
    setListingBusy(true); setListingError(null); setListingNotice(null);
    try {
      const res = await api.duplexRevokeNumbers({ numberIds: revocableIds });
      setListingNotice(L(`已收回 ${res.processed} 个号码（已购功能档位保留在号码上）。`, `Revoked ${res.processed} numbers (paid tiers stay on the numbers).`));
      setSelectedMap(new Map()); setSelectionLimitHit(false);
    } catch (error) { setListingError(error); }
    finally { reloadAll(); setListingBusy(false); }
  };

  return <>
    {IS_DUPLEX && buyTierOpen && selectedIds.length > 0 && (
      <BatchEntitlementModal
        numberIds={selectedIds}
        onClose={() => setBuyTierOpen(false)}
        onPurchased={msg => { setBuyTierOpen(false); setListingNotice(msg); setSelectedMap(new Map()); reloadAll(); }}
      />
    )}
    {IS_DUPLEX && assignModal && selectedIds.length > 0 && (
      <BatchAssignModal
        mode={assignModal}
        numberIds={assignModal === 'reassign' ? (revocableIds.length ? revocableIds : selectedIds) : selectedIds}
        members={teamMembers}
        onClose={() => setAssignModal(null)}
        onDone={msg => { setAssignModal(null); setListingNotice(msg); setSelectedMap(new Map()); reloadAll(); }}
      />
    )}
    {IS_DUPLEX && randomAssignOpen && (
      <RandomAssignModal
        members={teamMembers}
        onClose={() => setRandomAssignOpen(false)}
        onDone={msg => { setRandomAssignOpen(false); setListingNotice(msg); reloadAll(); }}
      />
    )}
    {confirmAll && <Modal title={L('上架全部可售号码', 'List all sellable numbers')} onClose={() => setConfirmAll(false)}
      footer={<><Button variant="ghost" onClick={() => setConfirmAll(false)}>{L('取消', 'Cancel')}</Button><Button disabled={listingBusy} onClick={() => void listAll()}>{L('确认全部上架', 'List all')}</Button></>}>
      <p>{L(`会把库存里所有能卖、还没上架的号码一次上架（目前约 ${unlistedAvailable} 个）。已售、卖过、过期、离线或冷却中的号码不会上架。之后可以随时勾选下架。`, `Every sellable number not yet listed (about ${unlistedAvailable} now) will be listed at once. Sold, previously sold, expired, offline or cooling-down numbers are skipped. You can unlist any of them later.`)}</p>
    </Modal>}
    <PageHead
      eyebrow={L('资源', 'Resources')}
      title={IS_DUPLEX ? L('号码库存与派号', 'Inventory & dispatch') : L('号码库存', 'Inventory')}
      lead={IS_DUPLEX
        ? L('展示本 PinClode 连接下的全部号码、上游硬件支持能力、已购功能档与归属员工；支持勾选批量购档、派号、改派与收回。', 'Numbers on your PinClode connection with upstream support, paid capability tiers, and assigned staff. Bulk-buy tiers, assign, reassign or revoke.')
        : L('号码来自你授权的号码服务连接。只有可用号码可以上架，资源状态和上架状态分别显示；已售号码显示号主的到期时间。', 'Numbers come from your authorized number service connection. Only available numbers can be listed; resource and listing status are separate, and sold numbers show the owner\'s expiry.')}
      actions={<>
        <Button variant="ghost" disabled={syncing} onClick={() => void syncNow()}><RefreshCw size={15} aria-hidden="true" />{syncing ? L('同步中…', 'Syncing…') : IS_DUPLEX ? L('从 PinClode 同步', 'Sync from PinClode') : L('从号码服务同步', 'Sync from number service')}</Button>
        {IS_DUPLEX && <Button variant="ghost" disabled={!teamMembers.some(m => m.status === 'ACTIVE')} onClick={() => setRandomAssignOpen(true)}><Shuffle size={15} aria-hidden="true" />{L('随机批量派号', 'Quick-assign')}</Button>}
        <Button variant="ghost" disabled={!rows.length} onClick={() => exportCsv(IS_DUPLEX ? `noonping-numbers-p${current}.csv` : `ownline-numbers-p${current}.csv`, IS_DUPLEX
          ? [[L('号码', 'Number'), L('区号', 'Area'), L('状态', 'Status'), L('上架', 'Listed'), L('档位', 'Tier'), L('归属员工', 'Staff'), L('剩余额度', 'Quota'), L('出站发信/失败', 'Outbound/Failed'), L('到期', 'Expiry')], ...rows.map(n => [n.number, n.area, statusLabel(n), n.listed ? 'Y' : 'N', n.entitlementTier ?? n.leaseCapability ?? '', n.assignedMember ? `${n.assignedMember.displayName} (${n.assignedMember.email})` : '', n.smsQuota ? `${n.smsQuota.remaining ?? ''}/${n.smsQuota.total ?? ''}` : '', n.outbound ? `${n.outbound.total}/${n.outbound.failed}` : '', n.entitlementExpiresAt ?? n.leaseExpiresAt ?? ''])]
          : [[L('号码', 'Number'), L('区号', 'Area code'), L('资源状态', 'Resource status'), L('上架状态', 'Listing'), L('号主', 'Owner'), L('已售到期', 'Owner expiry')], ...rows.map(n => [n.number, n.area, statusLabel(n), n.listed ? L('在售', 'Listed') : L('已下架', 'Unlisted'), n.ownerPublicNo ?? '', n.leaseExpiresAt ?? ''])])}><Download size={15} aria-hidden="true" />{L('导出本页', 'Export page')}</Button>
        {!IS_DUPLEX && <Button variant="ghost" disabled={shop.data?.status !== 'ACTIVE' || listingBusy || !unlistedAvailable} title={L('不用勾选，一次上架全部可售号码', 'List every sellable number at once, no selection needed')} onClick={() => setConfirmAll(true)}><Store size={15} aria-hidden="true" />{L(`一键上架全部（${unlistedAvailable}）`, `List all (${unlistedAvailable})`)}</Button>}
        <PcBuyLink className="ol-btn ol-btn-primary ol-btn-md"><PackagePlus size={15} aria-hidden="true" />{L('获取号码', 'Get numbers')}</PcBuyLink>
      </>}
    />
    <div className="oc-split">
      <section className="oc-panel">
        <div className="oc-toolbar">
          <Chips label={L('按状态筛选', 'Filter by status')} items={chips} value={filter} onChange={v => { setFilter(v); setPage(1); }} />
          <span className="oc-grow" />
          {IS_DUPLEX && (
            <select className="oc-select" aria-label={L('派号状态', 'Assignment')} value={assignmentFilter} onChange={event => setAssignmentFilter(event.target.value as typeof assignmentFilter)}>
              <option value="ALL">{L('全部派号状态', 'All assignments')}</option>
              <option value="UNASSIGNED">{L('未分配号码', 'Unassigned only')}</option>
              <option value="ASSIGNED">{L('已派给员工', 'Assigned to staff')}</option>
            </select>
          )}
          {IS_DUPLEX && teamMembers.length > 0 && (
            <select className="oc-select" aria-label={L('按员工筛选', 'Filter by staff')} value={memberUserId} onChange={event => setMemberUserId(event.target.value)}>
              <option value="">{L('全部员工', 'All staff')}</option>
              {teamMembers.map(m => <option key={m.userId} value={m.userId}>{m.displayName} ({m.assignedCount})</option>)}
            </select>
          )}
          {(areas.length > 1 || area) && <select className="oc-select" aria-label={L('区号', 'Area code')} value={area} onChange={event => setArea(event.target.value)}><option value="">{L('全部区号', 'All area codes')}</option>{areas.map(a => <option key={a.area} value={a.area}>{a.area} ({a.total})</option>)}</select>}
          <select className="oc-select" aria-label={L('排序', 'Sort')} value={sort} onChange={event => setSort(event.target.value as InvSort)}>
            <option value="number">{L('按号码', 'By number')}</option>
            <option value="expiry">{L('按号主到期', 'By owner expiry')}</option>
            <option value="pc_expiry">{L('按 PinClode 到期', 'By PinClode expiry')}</option>
          </select>
          <SearchField value={term} onChange={setTerm} placeholder={IS_DUPLEX ? L('搜索号码、员工名或账号', 'Search number or staff') : L('搜索号码或号主', 'Search numbers or owner')} />
        </div>
        <div className="ol-row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap', gap: 6, padding: '0 14px 12px' }}>
          <span className="ol-muted">{L(`${selectedMap.size} 个已选（最多 500）`, `${selectedMap.size} selected (max 500)`)}{!IS_DUPLEX && selectedRows.some(number => number.status !== 'AVAILABLE') ? L(' · 只有后端标记为可用的号码可以上架。', ' · Only numbers the server marks available can be listed.') : ''}</span>
          {IS_DUPLEX && <>
            <Button size="sm" disabled={listingBusy || !selectedIds.length} onClick={() => setBuyTierOpen(true)}><Layers size={13} aria-hidden="true" />{L('批量买功能档', 'Buy tier')}</Button>
            <Button size="sm" variant="ghost" disabled={listingBusy || !selectedIds.length} onClick={() => setAssignModal('assign')}><Users size={13} aria-hidden="true" />{L('派给员工', 'Assign')}</Button>
            <Button size="sm" variant="ghost" disabled={listingBusy || !revocableIds.length} onClick={() => setAssignModal('reassign')}><ArrowLeftRight size={13} aria-hidden="true" />{L('改派员工', 'Reassign')}</Button>
            <Button size="sm" variant="ghost" disabled={listingBusy || !revocableIds.length} onClick={() => void revokeSelected()}><Undo2 size={13} aria-hidden="true" />{L('收回号码', 'Revoke')}</Button>
          </>}
          {!IS_DUPLEX && <>
            <Button size="sm" disabled={shop.data?.status !== 'ACTIVE' || listingBusy || !listable.length} onClick={() => void changeListing(true)}>{L('上架选中', 'List selected')}</Button>
            <Button size="sm" variant="ghost" disabled={shop.data?.status !== 'ACTIVE' || listingBusy || !unlistable.length} onClick={() => void changeListing(false)}>{L('下架选中', 'Unlist selected')}</Button>
          </>}
          <Button size="sm" variant="quiet" disabled={listingBusy || !selectedMap.size} onClick={() => { setSelectedMap(new Map()); setSelectionLimitHit(false); }}>{L('清除选择', 'Clear')}</Button>
        </div>
        {!IS_DUPLEX && (shop.error ? <div className="oc-panel-body"><ErrorBox error={shop.error} onRetry={shop.reload} /></div> : shop.data === null ? <div className="oc-panel-body"><Notice>{L('先开店后即可上架号码。', 'Open your shop before listing numbers.')} <a href="/agent/settings">{L('前往开店', 'Open shop settings')}</a></Notice></div> : null)}
        {selectionLimitHit && <div className="oc-panel-body"><Notice tone="warn">{L('每次最多选择 500 个号码。', 'You can select up to 500 numbers at a time.')}</Notice></div>}
        {Boolean(listingError) && <div className="oc-panel-body"><ErrorBox error={listingError} /></div>}{listingNotice && <div className="oc-panel-body"><Notice tone="good">{listingNotice}</Notice></div>}
        {pageData.error ? <div className="oc-panel-body"><ErrorBox error={pageData.error} onRetry={pageData.reload} /></div> : !pageData.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> :
          rows.length ? <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
            <th><input type="checkbox" aria-label={L('全选当前页', 'Select current page')} checked={rows.length > 0 && rows.every(number => selectedMap.has(number.id))} onClick={event => event.stopPropagation()} onChange={event => togglePage(event.target.checked)} /></th>
            <th>{IS_DUPLEX ? L('号码 / 买家', 'Number / Owner') : L('号码', 'Number')}</th>
            <th>{IS_DUPLEX ? L('状态 / 上架', 'Status / Listed') : L('资源状态', 'Resource status')}</th>
            {!IS_DUPLEX && <th>{L('上架状态', 'Listing')}</th>}
            {IS_DUPLEX && <th>{L('功能档 / 额度', 'Tier / Quota')}</th>}
            {IS_DUPLEX && <th>{L('出站发信（24h / 累计）', 'Outbound (24h / Total)')}</th>}
            <th>{L('已售到期', 'Owner expiry')}</th>
            <th />
          </tr></thead>
            <tbody>{rows.map(n => {
              const renewBy = pcRenewDue(n);
              const badge = upstreamBadge(n);
              return <tr key={n.id} data-clickable tabIndex={0} aria-selected={selected === n.id} onClick={() => select(n)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(n); } }}>
                <td onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}><input type="checkbox" aria-label={L(`选择号码 ${formatPhone(n.number)}`, `Select number ${formatPhone(n.number)}`)} checked={selectedMap.has(n.id)} onChange={event => toggleNumber(n, event.target.checked)} /></td>
                <td>
                  <span className="oc-num">{formatPhone(n.number)}</span>
                  <span className="oc-cell-sub">
                    {L('区号', 'Area')} {n.area ?? '—'}
                    {IS_DUPLEX && n.assignedMember
                      ? <> · <b style={{ color: 'var(--ol-ink)' }}>{n.assignedMember.displayName}</b></>
                      : IS_DUPLEX && n.ownerPublicNo ? ` · ${n.ownerPublicNo}` : ''}
                  </span>
                </td>
                <td>
                  <div className="ol-row" style={{ gap: 4, flexWrap: 'wrap' }}>
                    <Dot tone={STATUS[n.status].tone}>{statusLabel(n)}</Dot>
                    {IS_DUPLEX && (n.assignedMember
                      ? <Pill tone="seal">{L('团队已派', 'Assigned')}</Pill>
                      : <Pill tone={n.listed ? 'ok' : 'mute'}>{n.listed ? L('在售', 'Listed') : L('未派/未上架', 'Unassigned')}</Pill>)}
                    {IS_DUPLEX && n.pcMmsSupported === true && <Pill tone="info">PC 彩信</Pill>}
                    {IS_DUPLEX && n.pcMmsSupported === false && <Pill tone="mute">PC 仅短信</Pill>}
                    {IS_DUPLEX && n.pcVoiceSupported === true && <Pill tone="ok">PC 语音</Pill>}
                    {badge && <Pill tone={badge.tone}>{badge.label}</Pill>}
                    {IS_DUPLEX && n.sipRevokePending && <Pill tone="warn">{L('SIP 待吊销', 'SIP pending')}</Pill>}
                  </div>
                </td>
                {!IS_DUPLEX && <td><Pill tone={n.listed ? 'ok' : 'mute'}>{n.listed ? L('在售', 'Listed') : L('已下架', 'Unlisted')}</Pill></td>}
                {IS_DUPLEX && (
                  <td>
                    {(n.entitlementTier ?? n.leaseCapability)
                      ? <Pill tone={TIER_LABEL[(n.entitlementTier ?? n.leaseCapability)!].tone}>{TIER_LABEL[(n.entitlementTier ?? n.leaseCapability)!].label}</Pill>
                      : <span className="ol-muted">{L('未购档', 'None')}</span>}
                    <div className="oc-cell-sub oc-mono" style={{ marginTop: 4 }}>
                      {n.smsQuota
                        ? (n.smsQuota.state === 'EXHAUSTED' ? <span style={{ color: 'var(--ol-bad)' }}>{L('额度耗尽', 'Exhausted')}</span>
                          : n.smsQuota.remaining !== null && n.smsQuota.total !== null ? L(`余 ${n.smsQuota.remaining}/${n.smsQuota.total}`, `${n.smsQuota.remaining}/${n.smsQuota.total} left`)
                            : n.smsQuota.state)
                        : L('额度未知', 'Quota N/A')}
                    </div>
                  </td>
                )}
                {IS_DUPLEX && (
                  <td className="oc-mono">
                    {n.outbound ? <>
                      <b>{n.outbound.last24h}</b> <span className="ol-muted">/ {n.outbound.total}</span>
                      {n.outbound.failed > 0 && <span className="oc-cell-sub" style={{ color: 'var(--ol-bad)' }}>{L(`失败 ${n.outbound.failed}`, `${n.outbound.failed} failed`)}</span>}
                    </> : <span className="ol-muted">—</span>}
                  </td>
                )}
                <td>{n.leaseExpiresAt ? <>{!IS_DUPLEX && n.ownerPublicNo && <span className="oc-cell-sub" style={{ marginTop: 0, marginBottom: 4 }}>{n.ownerPublicNo}</span>}<ExpiryTag at={n.leaseExpiresAt} />{renewBy && <div style={{ marginTop: 4 }} title={L(`号主租到 ${formatTime(n.leaseExpiresAt)}，号码在 PinClode 付费到 ${formatTime(renewBy.at)}`, `Owner rents until ${formatTime(n.leaseExpiresAt)}; PinClode is paid until ${formatTime(renewBy.at)}`)}><Pill tone={renewBy.days <= 3 ? 'bad' : 'warn'}>{renewBy.days <= 0 ? L('PinClode 已到期', 'PC expired') : L(`${renewBy.days} 天内 PC 续费`, `PC renew ${renewBy.days}d`)}</Pill></div>}</> : <span className="ol-muted">—</span>}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <a className="ol-btn ol-btn-quiet ol-btn-sm" href={`/agent/messages?numberId=${n.id}`} onClick={event => event.stopPropagation()}>{IS_DUPLEX ? L('排障', 'Logs') : L('看码', 'Messages')}</a>
                </td>
              </tr>;
            })}</tbody></table></div>
            : <Empty icon={Smartphone} title={totalAll ? L('没有匹配的号码', 'No matching numbers') : L('还没有号码', 'No numbers yet')} desc={totalAll ? L('换个筛选条件，或清空搜索。', 'Try another filter or clear the search.') : L('通过号码服务购买号码后，等一次同步就会出现在这里。', 'Get numbers through the number service; they appear here after one sync.')}
              action={totalAll ? <Button size="sm" variant="ghost" onClick={() => { setFilter(''); setArea(''); setTerm(''); setAssignmentFilter('ALL'); setMemberUserId(''); setPage(1); }}>{L('清除筛选', 'Clear filters')}</Button> : <PcBuyLink className="ol-btn ol-btn-ghost ol-btn-sm">{L('获取号码', 'Get numbers')}</PcBuyLink>} />}
        <Pager page={current} pages={pages} total={pagination.totalItems} unit={L('个号码', 'numbers')} onPage={setPage} />
      </section>
      <aside id="oc-number-detail" className="oc-panel oc-sticky">{detail ? <NumberDetail key={detail.id} n={detail} />
        : <Empty icon={Smartphone} title={L('选择一个号码', 'Select a number')} desc={L('查看号码状态、到期时间和最近收到的短信。', 'See its status, expiry and recent messages.')} />}</aside>
    </div>
  </>;
}

function ExpiryTag({ at }: { at: string }) {
  const days = Math.ceil((new Date(at).getTime() - Date.now()) / DAY);
  return <span title={formatTime(at)}>{days <= 0 ? <Pill tone="warn">{L('已到期', 'Expired')}</Pill> : days <= 3 ? <Pill tone="bad">{L('剩', '')} {days} {L('天', 'd left')}</Pill> : <span className="oc-mono" style={{ fontSize: 13 }}>{formatTime(at).slice(0, 10)} {L('· 剩', '·')} {days} {L('天', 'd left')}</span>}</span>;
}

function pcRenewDue(n: AgentNumber): { at: string; days: number } | null {
  if (n.status !== 'LEASED' || !n.leaseExpiresAt || !n.pcExpiresAt) return null;
  const lease = new Date(n.leaseExpiresAt).getTime(), pc = new Date(n.pcExpiresAt).getTime();
  if (lease <= Date.now() || lease <= pc) return null;
  return { at: n.pcExpiresAt, days: Math.ceil((pc - Date.now()) / DAY) };
}

function NumberDetail({ n }: { n: AgentNumber }) {
  const renewBy = pcRenewDue(n);
  const recent = useLoad(signal => api.pcMessages({ numberId: n.id }, signal), [n.id], 20000);
  const recentMessages = recent.data?.items ?? [];
  const recentOut = useLoad(signal => IS_DUPLEX ? api.duplexAgentOutbound({ numberId: n.id }, signal) : Promise.resolve(undefined), [n.id], 20000);
  const ago = useAgo();
  const s = STATUS[n.status];
  const badge = upstreamBadge(n);
  return <>
    <header className="oc-detail-head">
      <span className="oc-eyebrow">{L('区号', 'Area code')} {n.area ?? '—'} {L('· 号码详情', '· Number details')}</span>
      <span className="oc-num">{formatPhone(n.number)}</span>
      <div className="ol-row" style={{ marginTop: 10, flexWrap: 'wrap', gap: 6 }}>
        <Dot tone={s.tone}>{s.label}</Dot>
        {badge && <Pill tone={badge.tone}>{badge.label}</Pill>}
        {IS_DUPLEX && n.sipRevokePending && <Pill tone="warn">{L('SIP 待吊销', 'SIP pending')}</Pill>}
        {IS_DUPLEX && n.leaseCapability && <Pill tone={TIER_LABEL[n.leaseCapability].tone}>{TIER_LABEL[n.leaseCapability].label}</Pill>}
        {n.leaseExpiresAt && <ExpiryTag at={n.leaseExpiresAt} />}
      </div>
    </header>
    <div className="oc-panel-body">
      {(n.sourceMissing || (n.upstreamHealth && n.upstreamHealth !== 'HEALTHY')) && (
        <Notice tone="bad">{L('警告：该号码在 PinClode 上游已丢失、离线或存在账号冲突。即使当前仍处于已售/保留期，续费、保号与发信均已被保护性拦截。', 'Warning: this number is missing, offline or in conflict on PinClode upstream. Renewals, holds and outbound SMS are blocked to protect the buyer.')}</Notice>
      )}
      {n.manualHold && <Notice tone="warn">{L('平台管理员已对该号码启用紧急锁定（manual_hold），暂不可售。', 'Platform admin placed a manual hold on this number; it will not be listed for sale.')}</Notice>}
      {!IS_DUPLEX && n.status === 'LEASED' && <Notice tone="info">{L('号码已售出，号主租期内收到的短信只投给号主。你仍可以在这里看到自己连接上的短信。', 'This number is sold; messages during the owner\'s term go only to them. You can still see your connection\'s messages here.')}</Notice>}
      {n.status === 'UNAVAILABLE' && n.unavailableReason && <Notice tone="bad">{UNAVAILABLE[n.unavailableReason].hint}</Notice>}
      {n.status === 'PENDING' && <Notice tone="warn">{L('号码过了保留期，正在等待管理员满冷却期后重新上架，期间不会再卖。', 'Past its grace period; waiting for an admin to relist after cooldown.')}</Notice>}
      {renewBy && <Notice tone={renewBy.days <= 3 ? 'bad' : 'warn'}>{L(`号主租到 ${formatTime(n.leaseExpiresAt!).slice(0, 10)}，号码在 PinClode 只付费到 ${formatTime(renewBy.at).slice(0, 10)}，请及时在 PinClode 续费。`, `Owner rents until ${formatTime(n.leaseExpiresAt!).slice(0, 10)}, but PinClode is paid until ${formatTime(renewBy.at).slice(0, 10)}. Renew on PinClode soon.`)}</Notice>}
      <dl className="oc-facts" style={{ marginTop: 14 }}>
        <dt>{L('状态', 'Status')}</dt><dd>{statusLabel(n)}</dd>
        {IS_DUPLEX && n.assignedMember && <><dt>{L('归属员工', 'Assigned staff')}</dt><dd><b>{n.assignedMember.displayName}</b> <span className="oc-mono ol-muted">({n.assignedMember.email})</span></dd></>}
        {IS_DUPLEX && <><dt>{L('已购功能档', 'Paid capability')}</dt><dd>{n.entitlementTier ? <>{TIER_LABEL[n.entitlementTier].label}{n.entitlementExpiresAt ? ` · ${formatTime(n.entitlementExpiresAt).slice(0, 10)}` : ''}</> : L('未购买（仅默认收码）', 'None (receive only)')}</dd></>}
        <dt>{L('号主', 'Owner')}</dt><dd className="oc-mono">{n.ownerPublicNo ?? '—'}</dd>
        <dt>{L('号主到期', 'Owner expiry')}</dt><dd>{n.leaseExpiresAt ? formatTime(n.leaseExpiresAt) : '—'}</dd>
        <dt>{L('PinClode 付费到', 'PinClode paid until')}</dt><dd>{n.pcExpiresAt ? formatTime(n.pcExpiresAt) : L('未提供', 'Not provided')}</dd>
        {IS_DUPLEX && <>
          <dt>{L('运营商额度', 'Carrier quota')}</dt>
          <dd className="oc-mono">{n.smsQuota ? (n.smsQuota.remaining !== null && n.smsQuota.total !== null ? `${n.smsQuota.remaining} / ${n.smsQuota.total} (${n.smsQuota.state})` : n.smsQuota.state) : '—'}</dd>
          <dt>{L('出站发信', 'Outbound SMS')}</dt>
          <dd className="oc-mono">{n.outbound ? L(`近 24h ${n.outbound.last24h} · 累计 ${n.outbound.total} · 失败 ${n.outbound.failed}`, `24h ${n.outbound.last24h} · total ${n.outbound.total} · failed ${n.outbound.failed}`) : '—'}</dd>
        </>}
      </dl>
      <div className="ol-row" style={{ marginTop: 16, gap: 8, flexWrap: 'wrap' }}>
        <a className="ol-btn ol-btn-primary ol-btn-sm" href={`/agent/messages?numberId=${n.id}`}><MessageSquare size={14} aria-hidden="true" />{IS_DUPLEX ? L('入站流水', 'Inbound logs') : L('去取码', 'View messages')}</a>
        {IS_DUPLEX && <a className="ol-btn ol-btn-ghost ol-btn-sm" href={`/agent/messages?tab=outbound&numberId=${n.id}`}><Send size={14} aria-hidden="true" />{L('出站排障', 'Outbound logs')}</a>}
      </div>
      <p className="oc-section-label">{IS_DUPLEX ? L('最近入站短信', 'Recent inbound SMS') : L('最近短信', 'Recent messages')}</p>
      {!recent.data ? <SkeletonRows rows={3} /> : recentMessages.length ? <div className="oc-rows">{recentMessages.slice(0, 4).map(m => <div key={m.id} className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <span style={{ minWidth: 0, flex: 1 }}><span className="ol-muted" style={{ fontSize: 12 }} title={m.sender}>{senderText(m.sender, m.body)} · {ago(m.receivedAt)}</span><span style={{ display: 'block', fontSize: 13, overflowWrap: 'anywhere' }}>{m.body ? <>{m.body.slice(0, 60)}{m.body.length > 60 ? '…' : ''}</> : emptyBodyText(m.receivedAt)}</span></span>
        {m.verificationCode && <CodePill code={m.verificationCode} />}</div>)}</div> : <p className="ol-muted" style={{ fontSize: 13 }}>{L('还没有短信', 'No messages yet')}</p>}
      {IS_DUPLEX && <>
        <p className="oc-section-label">{L('最近出站发信', 'Recent outbound SMS')}</p>
        {!recentOut.data ? <SkeletonRows rows={2} /> : recentOut.data.items.length ? <div className="oc-rows">{recentOut.data.items.slice(0, 4).map(o => <div key={o.id} style={{ display: 'grid', gap: 2 }}>
          <div className="ol-row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
            <span className="oc-mono">→ {formatPhone(o.to)}</span>
            <Dot tone={OUTBOUND_GROUP[o.group].tone}>{OUTBOUND_GROUP[o.group].label}</Dot>
          </div>
          <span style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{messagePreviewText(o).slice(0, 60)}{messagePreviewText(o).length > 60 ? '…' : ''}</span>
          {o.errorCode && <span className="oc-cell-sub" style={{ color: 'var(--ol-bad)' }}>{outboundErrorLabel(o.errorCode)}</span>}
        </div>)}</div> : <p className="ol-muted" style={{ fontSize: 13 }}>{L('还没有出站发信记录', 'No outbound SMS yet')}</p>}
      </>}
    </div>
  </>;
}

// ---------------------------------------------------------------- 获取号码
function PcBuyLink({ className, children }: { className?: string; children: ReactNode }) {
  return <a className={className} href="/agent/stock">{children}</a>;
}

function BuySteps({ pc }: { pc: Ctx['pc'] }) {
  const synced = pc.data?.connection?.lastSyncedAt;
  return <ol className="ob-steps" style={{ gridTemplateColumns: '1fr' }}>
    <li><Seal chars="买" size={40} /><b>{L('在「获取号码」一键下单', 'Order under Get numbers')}</b><p>{L('号码服务负责写卡和托管，费用直接从你的号码服务账户扣，本站不代收。', 'The number service writes the cards and hosts them, charging your number service account directly; this site collects nothing.')}</p></li>
    <li><Seal chars="同" size={40} tone="hollow" /><b>{L('自动同步', 'Automatic sync')}</b><p>{L('号码交付后自动同步进号码库存；在号码服务里另外买的号码也会定时同步进来。', 'Delivered numbers sync into your inventory automatically; numbers bought on the number service directly also sync regularly.')}{synced ? L(`最近一次同步：${formatTime(synced)}。`, `Last sync: ${formatTime(synced)}.`) : ''}</p></li>
    <li><Seal chars={IS_DUPLEX ? '排' : '售'} size={40} tone="hollow" /><b>{IS_DUPLEX ? L('收发监控与排障', 'Monitor & troubleshoot') : L('上架售卖', 'Listed for sale')}</b><p>{IS_DUPLEX
      ? L('在线号码同步入池后，可随时在本控制台查看入站收码、出站发信回执、运营商额度与团队派号。', 'Monitor inbound SMS, outbound receipts, carrier quota and team assignments right here.')
      : L('在线且有效期足够的号码同步进库存后，可在「号码库存」手动上架售卖（开启自动补池时由系统自动补上架）；买家下单后你可以随时看码。', 'Once online numbers with enough validity sync into inventory, list them from Inventory (or let auto-refill manage stock); after a buyer orders you can still view messages.')}</p></li>
  </ol>;
}

// ---------------------------------------------------------------- 短信取码 / 收发排障流水
function Messages({ pcSession, summary }: { pcSession: PcSession | undefined; summary: AgentNumbersSummary | undefined }) {
  const tabParam = useQueryParam('tab');
  const numberParam = useQueryParam('numberId');
  const memberParam = useQueryParam('memberUserId');
  const searchParam = useQueryParam('search');
  const groupParam = useQueryParam('group');
  const [tab, setTab] = useState<'inbound' | 'outbound'>(IS_DUPLEX && tabParam === 'outbound' ? 'outbound' : 'inbound');
  useTitle(IS_DUPLEX ? L('收发排障流水', 'Inbound & outbound logs') : L('短信取码', 'Messages'));
  useEffect(() => {
    if (IS_DUPLEX && (tabParam === 'inbound' || tabParam === 'outbound')) setTab(tabParam);
  }, [tabParam]);

  const switchTab = (next: 'inbound' | 'outbound') => {
    setTab(next);
    const params = new URLSearchParams(window.location.search);
    if (next === 'outbound') params.set('tab', 'outbound'); else params.delete('tab');
    const qs = params.toString();
    window.history.replaceState(null, '', qs ? `/agent/messages?${qs}` : '/agent/messages');
  };

  return tab === 'outbound' && IS_DUPLEX
    ? <OutboundTroubleshoot initialNumberId={numberParam} initialMemberUserId={memberParam} initialGroup={(groupParam as DuplexAdminSendGroup) || ''} initialSearch={searchParam} onSwitchTab={switchTab} />
    : <InboundMessages pcSession={pcSession} summary={summary} initialNumberId={numberParam} initialSearch={searchParam} onSwitchTab={IS_DUPLEX ? switchTab : undefined} />;
}

function InboundMessages({ pcSession, summary, initialNumberId, initialSearch, onSwitchTab }: {
  pcSession: PcSession | undefined;
  summary: AgentNumbersSummary | undefined;
  initialNumberId: string;
  initialSearch: string;
  onSwitchTab?: (tab: 'inbound' | 'outbound') => void;
}) {
  const [numberId, setNumberId] = useState(initialNumberId);
  const [selectedNumberMeta, setSelectedNumberMeta] = useState<AgentNumber | null>(null);
  const [page, setPage] = useState(1);
  const [term, setTerm] = useState(initialSearch || '');
  const debouncedSearch = useDebounced(term.trim(), 300);
  const [codesOnly, setCodesOnly] = useState(false);
  const [soldOnly, setSoldOnly] = useState(false);
  const [waitingUntil, setWaitingUntil] = useState<string | null>(null);
  const [waitError, setWaitError] = useState<unknown>(null);
  const [, setTick] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const debouncedPickerDigits = useDebounced(digits(pickerQuery), 250);
  const [pickerItems, setPickerItems] = useState<AgentNumber[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => { setNumberId(initialNumberId); }, [initialNumberId]);
  useEffect(() => { setTerm(initialSearch || ''); }, [initialSearch]);

  // Resolve deep-linked numberId to a formatted phone label without loading all numbers.
  useEffect(() => {
    if (!numberId) { setSelectedNumberMeta(null); return; }
    if (selectedNumberMeta?.id === numberId) return;
    const ctrl = new AbortController();
    api.agentNumbers({ numberId, pageSize: 1 }, ctrl.signal)
      .then(res => { if (res.selectedNumber) setSelectedNumberMeta(res.selectedNumber); })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [numberId, selectedNumberMeta?.id]);

  // Async number picker: query up to 20 matching numbers from server only when user types >=2 digits.
  useEffect(() => {
    if (!pickerOpen || debouncedPickerDigits.length < 2) {
      setPickerItems([]);
      setPickerLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setPickerLoading(true);
    api.agentNumbers({ search: debouncedPickerDigits, soldOnly, pageSize: 20 }, ctrl.signal)
      .then(res => setPickerItems(res.items))
      .catch(() => undefined)
      .finally(() => { if (!ctrl.signal.aborted) setPickerLoading(false); });
    return () => ctrl.abort();
  }, [pickerOpen, debouncedPickerDigits, soldOnly]);

  useEffect(() => {
    if (!pickerOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) setPickerOpen(false);
    };
    window.addEventListener('mousedown', onPointer);
    return () => window.removeEventListener('mousedown', onPointer);
  }, [pickerOpen]);

  const waiting = !!waitingUntil && new Date(waitingUntil).getTime() > Date.now();
  const messages = useLoad(
    signal => api.pcMessages({
      numberId: numberId || undefined,
      soldOnly,
      search: debouncedSearch || undefined,
      codesOnly,
      page,
      pageSize: 50,
    }, signal),
    [numberId, soldOnly, debouncedSearch, codesOnly, page],
    waiting ? 5000 : 12000,
  );
  const items = messages.data?.items ?? [];
  const totalItems = messages.data?.totalItems ?? 0;
  const pages = Math.max(1, messages.data?.totalPages ?? 1);
  const current = Math.min(page, pages);
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const ago = useAgo();
  // Wait transitions run one at a time, and a stop carries the deadline it belonged to.
  const waitChain = useRef<Promise<unknown>>(Promise.resolve());
  const activeWaitRef = useRef<{ until: string; numberId: string } | null>(null);
  const changeWait = (targetNumberId: string, nextWaiting: boolean, expectedWaitingUntil: string | null) => {
    const next = waitChain.current.catch(() => undefined).then(() => api.pcWait(targetNumberId || null, nextWaiting, expectedWaitingUntil));
    waitChain.current = next.catch(() => undefined);
    return next;
  };
  useEffect(() => {
    if (activeWaitRef.current && activeWaitRef.current.numberId !== numberId) {
      const prev = activeWaitRef.current;
      activeWaitRef.current = null;
      void changeWait(prev.numberId, false, prev.until).catch(() => undefined);
    }
    seen.current = null; setFresh(new Set()); setWaitingUntil(null); setPage(1);
  }, [numberId]);
  useEffect(() => () => {
    const prev = activeWaitRef.current;
    if (prev) {
      activeWaitRef.current = null;
      void changeWait(prev.numberId, false, prev.until).catch(() => undefined);
    }
  }, []);
  useEffect(() => { seen.current = null; setFresh(new Set()); setPage(1); }, [soldOnly, codesOnly, debouncedSearch]);
  useEffect(() => { seen.current = null; setFresh(new Set()); }, [page]);
  useEffect(() => {
    if (!messages.data) return;
    const ids = new Set(messages.data.items.map(m => m.id));
    if (seen.current) setFresh(new Set([...ids].filter(id => !seen.current!.has(id))));
    seen.current = ids;
  }, [messages.data]);
  useEffect(() => { if (messages.data && page > pages) setPage(pages); }, [messages.data, page, pages]);
  useEffect(() => { if (!waitingUntil) return; const t = window.setInterval(() => setTick(v => v + 1), 1000); return () => window.clearInterval(t); }, [waitingUntil]);
  const toggleWait = async () => {
    setWaitError(null);
    const stop = waiting;
    const expected = stop ? waitingUntil : null;
    if (stop) activeWaitRef.current = null;
    try {
      const r = await changeWait(numberId, !stop, expected);
      activeWaitRef.current = r.waitingUntil ? { until: r.waitingUntil, numberId } : null;
      setWaitingUntil(r.waitingUntil);
    } catch (error) {
      if (stop && expected) activeWaitRef.current = { until: expected, numberId };
      setWaitError(error);
    }
  };
  const left = waitingUntil ? Math.max(0, new Date(waitingUntil).getTime() - Date.now()) : 0;
  const totalNumbers = summary?.total ?? pcSession?.numberSummary?.total ?? pcSession?.numbers.length ?? 0;
  const soldNumbers = (summary?.counts.LEASED ?? 0) + (summary?.counts.HELD ?? 0) + (summary?.counts.LOCKED ?? 0);
  const chooseNumber = (n: AgentNumber | null) => {
    const nextId = n?.id ?? '';
    setNumberId(nextId);
    setSelectedNumberMeta(n);
    setPickerOpen(false);
    setPickerQuery('');
    window.history.replaceState(null, '', nextId ? `/agent/messages?numberId=${nextId}` : '/agent/messages');
  };
  const toggleSoldOnly = () => {
    const next = !soldOnly;
    setSoldOnly(next);
    if (next && numberId && selectedNumberMeta && !['LEASED', 'HELD', 'LOCKED'].includes(selectedNumberMeta.status)) {
      chooseNumber(null);
    }
  };
  const hasFilter = Boolean(debouncedSearch || codesOnly || numberId);
  return <>
    <PageHead
      eyebrow={IS_DUPLEX ? L('供号与排障', 'Provider & Diagnostics') : L('工具', 'Tools')}
      title={IS_DUPLEX ? L('收发排障流水', 'Inbound & outbound logs') : L('短信取码', 'Messages')}
      lead={IS_DUPLEX
        ? L('读取并同步该连接下号码的入站短信与买家出站发信回执，供通道监控与异常排障使用。', 'Reads and syncs inbound SMS and buyer outbound send receipts for numbers on this connection for channel monitoring and troubleshooting.')
        : L('自己连接下的号码收到的短信。等待新验证码时页面会加快刷新；本站只收不发。', 'Messages received by numbers on your connection. Refresh speeds up while waiting for a code. Receive-only.')}
      actions={<div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {onSwitchTab && (
          <Segmented
            label={L('收发流切换', 'Stream')}
            value="inbound"
            onChange={v => onSwitchTab(v as 'inbound' | 'outbound')}
            options={[
              { value: 'inbound', label: L('入站收信流水', 'Inbound SMS') },
              { value: 'outbound', label: L('出站发信排障', 'Outbound diagnostics') },
            ]}
          />
        )}
        <Button variant={waiting ? 'ghost' : 'primary'} onClick={() => void toggleWait()}>
          <Radio size={15} aria-hidden="true" />
          {waiting ? L(`停止等待 · ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`, `Stop waiting · ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`) : L('加速拉取新短信', 'Boost polling')}
        </Button>
      </div>}
    />
    {waitError ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(waitError)}</Notice></div> : null}
    <section className="oc-panel">
      <div className="oc-toolbar">
        <div ref={pickerRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {numberId ? (
            <button type="button" className="oc-chip" aria-pressed="true" title={L('点击清除号码筛选', 'Click to clear number filter')} onClick={() => chooseNumber(null)}>
              <Smartphone size={13} aria-hidden="true" />
              {selectedNumberMeta ? formatPhone(selectedNumberMeta.number) : L('指定号码', 'Selected number')} ×
            </button>
          ) : null}
          <input
            type="search"
            className="oc-select"
            style={{ minWidth: 190 }}
            aria-label={L('按号码筛选', 'Filter by number')}
            value={pickerQuery}
            placeholder={soldOnly ? L(`筛号码（已售 ${soldNumbers}）`, `Pick sold (${soldNumbers})`) : L(`筛号码（共 ${totalNumbers}）`, `Pick number (${totalNumbers})`)}
            onFocus={() => setPickerOpen(true)}
            onChange={event => { setPickerQuery(event.target.value); setPickerOpen(true); }}
          />
          {pickerOpen && (
            <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, minWidth: 260, maxHeight: 280, overflowY: 'auto', zIndex: 30, background: 'var(--ol-surface, #fff)', border: '1px solid var(--ol-line)', borderRadius: 10, boxShadow: '0 10px 24px rgba(0,0,0,0.14)', padding: 6 }}>
              {numberId && (
                <button type="button" className="ol-btn ol-btn-quiet ol-btn-sm" style={{ width: '100%', justifyContent: 'flex-start', marginBottom: 4 }} onClick={() => chooseNumber(null)}>
                  {soldOnly ? L(`全部已售号码（${soldNumbers}）`, `All sold numbers (${soldNumbers})`) : L(`全部号码（${totalNumbers}）`, `All numbers (${totalNumbers})`)}
                </button>
              )}
              {debouncedPickerDigits.length < 2 ? (
                <div className="ol-muted" style={{ fontSize: 12, padding: '8px 10px' }}>{L('输入至少 2 位数字搜索号码（最多显示 20 条）', 'Type at least 2 digits to search (up to 20 matches)')}</div>
              ) : pickerLoading ? (
                <div className="ol-muted" style={{ fontSize: 12, padding: '8px 10px' }}>{L('正在检索号码…', 'Searching numbers…')}</div>
              ) : pickerItems.length ? pickerItems.map(n => (
                <button key={n.id} type="button" className="ol-btn ol-btn-quiet ol-btn-sm" style={{ width: '100%', justifyContent: 'space-between', marginBottom: 2 }} onClick={() => chooseNumber(n)}>
                  <span className="oc-num">{formatPhone(n.number)}</span>
                  <span className="ol-muted" style={{ fontSize: 12 }}>{n.ownerPublicNo ?? statusLabel(n)}</span>
                </button>
              )) : (
                <div className="ol-muted" style={{ fontSize: 12, padding: '8px 10px' }}>{L('没有匹配的号码', 'No matching numbers')}</div>
              )}
            </div>
          )}
        </div>
        <button type="button" className="oc-chip" aria-pressed={codesOnly} onClick={() => setCodesOnly(v => !v)}><KeyRound size={13} aria-hidden="true" />{L('只看验证码', 'Codes only')}</button>
        <button type="button" className="oc-chip" aria-pressed={soldOnly} onClick={toggleSoldOnly}><Users size={13} aria-hidden="true" />{L('只看已售号码', 'Sold numbers only')}</button>
        <span className="oc-grow" />
        {waiting && <Pill tone="info"><Radio size={12} aria-hidden="true" />{L('正在等待新短信', 'Waiting for new messages')}</Pill>}
        <span className="ol-muted" style={{ fontSize: 12 }}>{L('搜索全部已同步短信（内容、发送方、号码或验证码）', 'Search all synced SMS (text, sender, number or code)')}</span>
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索全部已同步短信', 'Search all synced SMS')} />
      </div>
      {messages.error ? <div className="oc-panel-body"><ErrorBox error={messages.error} onRetry={messages.reload} /></div> : !messages.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : items.length ? <div className="oc-feed">{items.map(m => <MessageRow key={m.id} m={m} ago={ago} fresh={fresh.has(m.id)} />)}</div>
          : <Empty icon={MessageSquare} title={hasFilter ? L('没有匹配的短信', 'No matching messages') : soldOnly ? L('已售号码还没有短信', 'No messages on sold numbers') : L('还没有短信', 'No messages yet')} desc={hasFilter ? L('换个关键词、取消“只看验证码”或清除号码筛选。', 'Try another keyword, turn off "Codes only", or clear the number filter.') : soldOnly ? L('当前已售出的号码还没有收到短信，或可以取消"只看已售号码"查看全部短信。', 'Sold numbers have not received messages yet — or turn off "Sold numbers only" to see all messages.') : L('号码收到短信后会出现在这里，可以点上方"加速拉取新短信"。', 'Messages appear here once received — or tap "Boost polling" above.')} />}
      <Pager page={current} pages={pages} total={totalItems} unit={L('条短信', 'messages')} onPage={setPage} />
    </section>
  </>;
}

function OutboundTroubleshoot({ initialNumberId, initialMemberUserId, initialGroup, initialSearch, onSwitchTab }: {
  initialNumberId: string;
  initialMemberUserId: string;
  initialGroup: DuplexAdminSendGroup | '';
  initialSearch: string;
  onSwitchTab: (tab: 'inbound' | 'outbound') => void;
}) {
  const [numberId, setNumberId] = useState(initialNumberId);
  const [memberUserId, setMemberUserId] = useState(initialMemberUserId);
  const [group, setGroup] = useState<DuplexAdminSendGroup | ''>(initialGroup);
  const [term, setTerm] = useState(initialSearch);
  const [search, setSearch] = useState(initialSearch);
  const [open, setOpen] = useState<DuplexAgentOutbound | null>(null);
  const teamMembers = useLoad(signal => api.duplexTeamMembers(signal), [], 60000).data ?? [];
  useEffect(() => {
    setNumberId(initialNumberId);
    setMemberUserId(initialMemberUserId);
    setGroup(initialGroup);
    setTerm(initialSearch);
    setSearch(initialSearch);
  }, [initialNumberId, initialMemberUserId, initialGroup, initialSearch]);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(term.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [term]);

  const scope = JSON.stringify([numberId, memberUserId, group, search]);
  const first = useOutboundPages(scope, (cursor, signal) => api.duplexAgentOutbound({
    numberId: numberId || undefined, memberUserId: memberUserId || undefined, group: group || undefined, search: search || undefined, cursor,
  }, signal));
  const { items, cursor, busy, more } = first;
  useEffect(() => { setOpen(null); }, [scope]);
  const ago = useAgo();
  const chips = [
    { value: '' as DuplexAdminSendGroup | '', label: L('全部状态', 'All') },
    ...(Object.keys(OUTBOUND_GROUP) as DuplexAdminSendGroup[]).map(g => ({ value: g as DuplexAdminSendGroup | '', label: OUTBOUND_GROUP[g].label, tone: OUTBOUND_GROUP[g].tone })),
  ];

  return <>
    <PageHead
      eyebrow={L('供号与排障', 'Provider & Diagnostics')}
      title={L('收发排障流水', 'Inbound & outbound logs')}
      lead={L('读取并同步该连接下号码的入站短信与买家出站发信回执，供通道监控与异常排障使用。点击任意出站记录查看完整正文、PinClode OUT 编号与错误原因。', 'Reads and syncs inbound SMS and buyer outbound send receipts for numbers on this connection. Click any outbound row for full text, PinClode OUT ID and error reason.')}
      actions={<div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Segmented
          label={L('收发流切换', 'Stream')}
          value="outbound"
          onChange={v => onSwitchTab(v as 'inbound' | 'outbound')}
          options={[
            { value: 'inbound', label: L('入站收信流水', 'Inbound SMS') },
            { value: 'outbound', label: L('出站发信排障', 'Outbound diagnostics') },
          ]}
        />
        <Button size="sm" variant="ghost" onClick={first.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>
      </div>}
    />
    <section className="oc-panel">
      <div className="oc-toolbar">
        <Chips label={L('按出站状态筛选', 'Filter by outbound status')} items={chips} value={group} onChange={setGroup} />
        {numberId && (
          <Button size="sm" variant="ghost" onClick={() => {
            setNumberId('');
            const params = new URLSearchParams(window.location.search);
            params.delete('numberId');
            const qs = params.toString();
            window.history.replaceState(null, '', qs ? `/agent/messages?${qs}` : '/agent/messages');
          }}>{L('清除单号筛选', 'All numbers')}</Button>
        )}
        <span className="oc-grow" />
        {teamMembers.length > 0 && (
          <select className="oc-select" aria-label={L('按员工筛选', 'Filter by staff')} value={memberUserId} onChange={e => setMemberUserId(e.target.value)}>
            <option value="">{L('全部员工', 'All staff')}</option>
            {teamMembers.map(m => <option key={m.userId} value={m.userId}>{m.displayName} ({m.email})</option>)}
          </select>
        )}
        <SearchField value={term} onChange={setTerm} placeholder={L('号码、对端号、OUT 编号、U 编号或正文', 'Number, peer, OUT-ID, U-ID or text')} />
      </div>
      {first.error ? <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div>
        : !items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
          : !items.length ? <Empty icon={search ? Search : Send} title={search || group || numberId ? L('没有符合条件的出站短信', 'No matching outbound SMS') : L('本连接下还没有出站发信记录', 'No outbound SMS on this connection yet')} />
            : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
              <th>{L('时间', 'Time')}</th>
              <th>{L('类型', 'Kind')}</th>
              <th>{L('发信号码 → 对端号码', 'From → To')}</th>
              <th>{L('买家', 'Buyer')}</th>
              <th>{L('完整正文 / 附件', 'Message / Media')}</th>
              <th>{L('状态 / 错误原因', 'Status / Error')}</th>
              <th>{L('PinClode 编号', 'PinClode ID')}</th>
            </tr></thead><tbody>{items.map(row => {
              const isMms = row.messageKind === 'MMS' || Boolean(row.attachments?.length || row.mediaUrls?.length);
              const attCount = row.attachments?.length || row.mediaUrls?.length || 0;
              const media = mmsMediaLabel(row.mediaType);
              return <tr key={row.id} data-clickable style={{ cursor: 'pointer' }} onClick={() => setOpen(row)}>
                <td title={formatTime(row.createdAt)} style={{ whiteSpace: 'nowrap' }}>{ago(row.createdAt)}</td>
                <td>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    <Pill tone={isMms ? 'info' : 'mute'}>{isMms ? 'MMS' : 'SMS'}</Pill>
                    {media && <Pill tone="seal">{media}</Pill>}
                    {attCount > 0 && <Pill tone="mute"><Paperclip size={11} aria-hidden="true" /> {attCount}</Pill>}
                  </div>
                </td>
                <td>
                  <span className="oc-num">{formatPhone(row.from)}</span>
                  <span className="oc-cell-sub oc-mono">→ {formatPhone(row.to)}</span>
                </td>
                <td>
                  <span className="oc-cell-main">{row.buyer.displayName}</span>
                  <span className="oc-cell-sub oc-mono">{row.buyer.publicNo}</span>
                </td>
                <td style={{ maxWidth: 320 }}><span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{messagePreviewText(row)}</span></td>
                <td>
                  <Dot tone={OUTBOUND_GROUP[row.group].tone}>{OUTBOUND_GROUP[row.group].label}</Dot>
                  {row.errorCode && <span className="oc-cell-sub" title={row.errorCode}>{outboundErrorLabel(row.errorCode)}</span>}
                </td>
                <td className="oc-mono" style={{ fontSize: 12 }}>
                  {row.providerMessageId ?? '—'}
                  <span className="oc-cell-sub">{L(`尝试 ${row.attempts} 次`, `${row.attempts} try`)}</span>
                </td>
              </tr>;
            })}</tbody></table></div>}
      {cursor && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={busy} onClick={() => void more()}>{busy ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button></div>}
    </section>

    {open && <Modal title={open.messageKind === 'MMS' ? L('出站彩信排障详情', 'Outbound MMS diagnostics') : L('出站短信排障详情', 'Outbound SMS diagnostics')} desc={`${formatPhone(open.from)} → ${formatPhone(open.to)}`} onClose={() => setOpen(null)} footer={<Button variant="ghost" onClick={() => setOpen(null)}>{L('关闭', 'Close')}</Button>}>
      <div className="ol-stack">
        <div className="ol-row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <Pill tone={open.messageKind === 'MMS' ? 'info' : 'mute'}>{open.messageKind ?? 'SMS'}</Pill>
          {open.mediaType && <Pill tone="seal">{mmsMediaLabel(open.mediaType)}</Pill>}
        </div>
        {open.mmsSubject && <p style={{ margin: 0 }}><strong>{L('主题', 'Subject')}:</strong> {open.mmsSubject}</p>}
        <p style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', padding: 12, borderRadius: 8, border: '1px solid var(--ol-line)' }}>{open.content || L('（无正文，纯附件彩信）', '(No text — attachment-only MMS)')}</p>
        {((open.attachments && open.attachments.length > 0) || (open.mediaUrls && open.mediaUrls.length > 0)) && (
          <div style={{ padding: 10, borderRadius: 8, background: 'var(--ol-surface-2, rgba(0,0,0,0.03))' }}>
            <b style={{ fontSize: 12.5 }}>{L(`附件元数据 (${open.attachments?.length || open.mediaUrls?.length || 0})`, `Attachments (${open.attachments?.length || open.mediaUrls?.length || 0})`)}</b>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5 }}>
              {open.attachments?.length
                ? open.attachments.map((att, i) => <li key={`${att.mediaId}-${i}`} className="oc-mono">{att.fileName} · {att.contentType} · {formatBytes(att.bytes)}</li>)
                : open.mediaUrls?.map((url, i) => <li key={i} className="oc-mono" style={{ overflowWrap: 'anywhere' }}>{url}</li>)}
            </ul>
          </div>
        )}
        <dl className="oc-dl" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 16px', fontSize: 13.5 }}>
          <dt className="ol-muted">{L('状态', 'Status')}</dt><dd><Pill tone={OUTBOUND_GROUP[open.group].tone}>{OUTBOUND_GROUP[open.group].label}</Pill> <span className="oc-mono ol-muted">{open.status}</span></dd>
          {open.errorCode && <><dt className="ol-muted">{L('故障原因', 'Error reason')}</dt><dd>{outboundErrorLabel(open.errorCode)} <span className="oc-mono ol-muted">({open.errorCode})</span></dd></>}
          <dt className="ol-muted">{L('买家', 'Buyer')}</dt><dd>{open.buyer.displayName} · <span className="oc-mono">{open.buyer.publicNo}</span></dd>
          <dt className="ol-muted">{L('PinClode 编号', 'PinClode ID')}</dt><dd className="oc-mono">{open.providerMessageId ?? '—'}</dd>
          <dt className="ol-muted">{L('提交次数', 'Attempts')}</dt><dd>{open.attempts}</dd>
          <dt className="ol-muted">{L('提交时间', 'Created')}</dt><dd>{formatTime(open.createdAt)}</dd>
          <dt className="ol-muted">{L('最近更新', 'Updated')}</dt><dd>{formatTime(open.updatedAt)}</dd>
        </dl>
      </div>
    </Modal>}
  </>;
}

// ---------------------------------------------------------------- PC 连接
function ConnectionPage({ pc, summary }: { pc: Ctx['pc']; summary?: OwnlineAgentNumbersSummary }) {
  useTitle(IS_DUPLEX ? L('PinClode 连接', 'PinClode connection') : L('服务连接', 'Service connection'));
  const [error, setError] = useState<unknown>(null);
  const [capBusy, setCapBusy] = useState(false);
  const [capNotice, setCapNotice] = useState<string | null>(null);
  const ago = useAgo();
  const reauthorize = async () => { try { window.location.assign((await api.pcAuthStart('REAUTHORIZE')).authorizeUrl); } catch (failure) { setError(failure); } };
  const connection = pc.data?.connection;
  const health = connectionHealth(connection);
  const totalNumbers = pc.data?.numberSummary?.total ?? summary?.total ?? pc.data?.numbers.length ?? 0;
  const withoutExpiry = pc.data?.numberSummary?.withoutExpiry ?? pc.data?.numbers.filter(n => !n.resourceExpiresAt).length ?? 0;
  const leaseGranted = Boolean(connection?.capabilities.includes('NUMBER_LEASE'));
  const leaseEnabled = Boolean(connection?.enabledCapabilities.includes('NUMBER_LEASE'));
  const toggleLeaseCapability = async () => {
    if (!connection || capBusy) return;
    setCapBusy(true); setError(null); setCapNotice(null);
    const next = leaseEnabled
      ? connection.enabledCapabilities.filter(c => c !== 'NUMBER_LEASE')
      : [...new Set([...connection.enabledCapabilities, 'NUMBER_LEASE' as const])];
    try {
      await api.pcUpdateConnection(next);
      setCapNotice(leaseEnabled ? L('已关闭整号收码能力。', 'Whole-number receiving disabled.') : L('已开启整号收码能力。', 'Whole-number receiving enabled.'));
      pc.reload();
    } catch (failure) {
      setError(failure);
    } finally {
      setCapBusy(false);
    }
  };
  return <>
    <PageHead
      eyebrow={IS_DUPLEX ? L('连接与推送', 'Connection & Push') : L('工具', 'Tools')}
      title={IS_DUPLEX ? L('PinClode 连接', 'PinClode connection') : L('服务连接', 'Service connection')}
      lead={IS_DUPLEX
        ? L('读取并同步该连接下号码的入站短信与买家出站发信回执，供通道监控与异常排障使用。', 'Reads and syncs inbound SMS and buyer outbound send receipts for numbers on this connection for channel monitoring and troubleshooting.')
        : L('本站使用你对号码服务的授权读取号码和短信。连接只接收信息，不会使用你的号码发送短信。', 'This site uses your number service authorization to read numbers and messages. It only receives data and never sends messages from your numbers.')}
      actions={<Button variant="ghost" onClick={() => void reauthorize()}><KeyRound size={15} aria-hidden="true" />{L('重新授权', 'Re-authorize')}</Button>}
    />
    {error ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(error)}</Notice></div> : null}
    {capNotice ? <div style={{ marginBottom: 14 }}><Notice tone="good">{capNotice}</Notice></div> : null}
    {pc.error ? <ErrorBox error={pc.error} onRetry={pc.reload} /> : !pc.data ? <Panel><SkeletonRows rows={5} /></Panel> : !connection ? <Panel><Empty icon={Cable} title={L('还没有连接', 'Not connected yet')} desc={L('授权号码服务后，号码和短信会自动同步到这里。', 'Authorize the number service to sync your numbers and messages here.')} action={<Button onClick={() => void reauthorize()}>{L('授权号码服务', 'Authorize number service')}</Button>} /></Panel> : <>
      <div className="oc-grid">
        <Panel span={7}><div className="oc-conn" data-tone={health.tone}>
          <div className="oc-conn-seal"><b>{health.seal}</b></div>
          <div><h2>{health.label}</h2><p>{health.tone === 'ok' ? L('号码和短信正在按时同步。', 'Numbers and messages are syncing on time.') : health.tone === 'warn' ? L('同步没有按时完成，数据可能不是最新。', 'Sync is late; data may be out of date.') : L('授权已失效，请重新授权号码服务。', 'Authorization expired — please re-authorize the number service.')}</p>
            <div className="ol-row" style={{ marginTop: 12, flexWrap: 'wrap', gap: 8 }}>
              <Pill tone="mute">{L('账号', 'Account')} {connection.externalAccountId}</Pill>
              <Pill tone={leaseEnabled ? 'ok' : 'warn'}>{leaseEnabled ? (IS_DUPLEX ? L('整号收发同步已开启', 'Whole-number sync on') : L('整号收码已开启', 'Whole-number receiving on')) : (IS_DUPLEX ? L('整号同步未开启', 'Whole-number sync off') : L('整号收码未开启', 'Whole-number receiving off'))}</Pill>
              <Button size="sm" variant={leaseEnabled ? 'ghost' : 'primary'} disabled={capBusy || (!leaseEnabled && !leaseGranted)}
                title={!leaseEnabled && !leaseGranted ? L('当前授权未包含整号收码权限，请先重新授权', 'Current authorization does not include NUMBER_LEASE; re-authorize first') : undefined}
                onClick={() => void toggleLeaseCapability()}>
                {capBusy ? L('保存中…', 'Saving…') : leaseEnabled ? L('关闭整号能力', 'Disable receiving') : L('开启整号能力', 'Enable receiving')}
              </Button>
            </div>
            {connection.problem && <div style={{ marginTop: 12 }}><Notice tone={PROBLEM_TEXT[connection.problem]?.tone ?? 'warn'}>{PROBLEM_TEXT[connection.problem]?.text ?? L('同步时遇到问题，系统会自动重试。', 'Sync hit a problem; it will retry automatically.')}
              {PROBLEM_TEXT[connection.problem]?.href && <> <a href={PROBLEM_TEXT[connection.problem]!.href}>{PROBLEM_TEXT[connection.problem]!.link}</a></>}
              <small className="oc-mono ol-muted" style={{ marginLeft: 8 }}>{connection.problem}</small></Notice></div>}</div>
          <div className="oc-conn-stats">
            <div><b>{totalNumbers}</b><span>{L('同步到的号码', 'Synced numbers')}</span></div>
            <div><b>{ago(connection.lastSyncedAt)}</b><span>{L('上次同步', 'Last sync')}</span></div>
            <div><b>{connection.refreshExpiresAt ? Math.max(0, Math.ceil((new Date(connection.refreshExpiresAt).getTime() - Date.now()) / DAY)) : '—'}<small style={{ fontSize: 14, marginLeft: 4, color: 'var(--ol-muted)' }}>{L('天', 'd left')}</small></b><span>{L('授权剩余', 'Authorization left')}</span></div>
            <div><b>{withoutExpiry}</b><span>{IS_DUPLEX ? L('长期有效号码', 'No-expiry numbers') : L('缺少有效期', 'Missing expiry')}</span></div>
          </div>
        </div></Panel>
        <Panel span={5} title={L('同步时间线', 'Sync timeline')}><dl className="oc-facts">
          <dt>{L('上次同步', 'Last sync')}</dt><dd title={formatTime(connection.lastSyncedAt)}>{ago(connection.lastSyncedAt)}</dd>
          <dt>{L('下次同步', 'Next sync')}</dt><dd title={formatTime(connection.nextPollAt)}>{connection.nextPollAt ? ago(connection.nextPollAt) : '—'}</dd>
          <dt>{L('访问令牌', 'Access token')}</dt><dd title={formatTime(connection.accessExpiresAt)}>{connection.accessExpiresAt ? L(`${ago(connection.accessExpiresAt)}到期`, `expires ${ago(connection.accessExpiresAt)}`) : '—'}</dd>
          <dt>{L('授权有效至', 'Authorized until')}</dt><dd>{formatTime(connection.refreshExpiresAt)}</dd>
          <dt>{L('同步暂停', 'Sync paused')}</dt><dd>{connection.pollingPausedAt ? formatTime(connection.pollingPausedAt) : L('否', 'No')}</dd>
          <dt>{L('号码数', 'Numbers')}</dt><dd>{totalNumbers}</dd>
        </dl></Panel>
      </div>
      <Panel title={L('说明', 'Notes')}><div className="oc-rows" style={{ fontSize: 14, color: 'var(--ol-ink-2)' }}>
        <span>{IS_DUPLEX
          ? L('· 授权用于同步自营号池、入站短信投递以及执行买家已购双向收发档位的真实出站短信发送与回执追踪。', '· Authorization syncs self-owned numbers, delivers inbound SMS, and executes buyer two-way outbound SMS sending and delivery receipt tracking.')
          : L('· 授权只用于读取号码列表和收到的短信，本站没有发送短信的入口。', '· Authorization is only used to read your numbers and received messages; there\'s no way to send SMS here.')}</span>
        <span>{L('· 号码服务中的号码到期或被移除后，会在下一次同步时自动下架并标记原因。', '· Numbers that expire or are removed from the number service are automatically unlisted on the next sync.')}</span>
        <span>{L('· 授权失效时，已售号码的号主将暂时无法收发短信，请尽快重新授权。', '· If authorization lapses, owners of leased numbers cannot send or receive SMS — re-authorize quickly.')}</span>
      </div></Panel>
    </>}
  </>;
}

// ---------------------------------------------------------------- 登录
function providerAuthError(code: string) {
  return L(`PinClode 登录或授权未完成（${code}）`, `PinClode sign-in or authorization failed (${code})`);
}

function AgentLogin({ signedIn, admin }: { signedIn: boolean; admin: boolean }) {
  useTitle(IS_DUPLEX ? L('供号排障台登录', 'Provider console sign-in') : L('代理登录', 'Agent sign-in'));
  const authError = useQueryParam('authError');
  const [error, setError] = useState<unknown>(null);
  const start = async () => {
    setError(null);
    try { window.location.assign((await api.pcAuthStart('AGENT_LOGIN')).authorizeUrl); } catch (failure) { setError(failure); }
  };
  return <div className="ol-app"><main className="ol-main ol-narrow" style={{ paddingTop: 'clamp(40px, 10vh, 110px)' }}>
    <div className="ol-card" style={{ padding: 'clamp(24px, 5vw, 44px)' }}>
      <div className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div><span className="oc-eyebrow">{IS_DUPLEX ? L(`${BRAND.name} · 自营供号`, `${BRAND.name} · Provider`) : L(`${BRAND.name} · 代理`, `${BRAND.name} · Agents`)}</span>
          <h1 style={{ fontSize: 'clamp(30px, 5vw, 44px)', marginTop: 8 }}>{IS_DUPLEX ? L('自营供号与排障台', 'Provider & Diagnostics Console') : L('代理工作台', 'Agent console')}</h1></div>
        <Seal chars={IS_DUPLEX ? L('供号', 'Prov') : L('代理', 'Agent')} size={64} stamp />
      </div>
      <p className="ol-muted" style={{ marginTop: 14 }}>{IS_DUPLEX
        ? L('使用自营 PinClode 供号账号登录，管理号池库存、查看入/出站短信排障流水与运营商额度。', 'Sign in with a self-owned PinClode provider account to manage inventory, carrier quotas and inbound/outbound SMS diagnostics.')
        : L('代理使用号码服务账号登录，只能查看自己授权连接下的号码和短信。', 'Agents sign in with a number service account and only see numbers and messages from their own connection.')}
        {admin ? L('当前登录的是管理员账号，请前往管理后台。', 'You\'re signed in as an admin — please use the admin console.') : signedIn ? L('当前登录的不是供号账号。', 'The current account isn\'t a provider account.') : ''}</p>
      <ol style={{ margin: '22px 0 0', paddingLeft: 20, display: 'grid', gap: 6, color: 'var(--ol-ink-2)' }}>
        <li>{L('前往 PinClode 登录', 'Sign in to PinClode')}</li>
        <li>{L('确认供号连接授权', 'Approve connection access')}</li>
        <li>{IS_DUPLEX ? L('自动回到自营供号排障台', 'Return to the provider console automatically') : L('自动回到代理工作台', 'Return to the agent console automatically')}</li>
      </ol>
      {(error || authError) ? <div style={{ marginTop: 14 }}><Notice tone="bad">{error ? errorText(error) : providerAuthError(authError)}</Notice></div> : null}
      <div className="ol-row" style={{ marginTop: 22 }}>
        {admin ? <a className="ol-btn ol-btn-primary ol-btn-lg" href="/admin">{L('进入管理后台', 'Go to admin')}</a> : null}
        <Button size="lg" variant={admin ? 'ghost' : undefined} onClick={() => void start()}>{admin ? L('换供号账号登录', 'Sign in as provider') : L('使用 PinClode 登录', 'Sign in with PinClode')}</Button>
        <a className="ol-btn ol-btn-quiet ol-btn-sm" href="/">{L('返回首页', 'Back to home')}</a>
      </div>
    </div>
  </main></div>;
}
