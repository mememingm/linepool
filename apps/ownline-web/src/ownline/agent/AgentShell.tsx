import { useOutboundPages } from '../console/outbound-pages';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle, ArrowLeftRight, BellRing, Cable, CalendarClock, CheckCheck, CheckCircle2, Clock3, Coins, CreditCard, Download, Globe2, KeyRound,
  Layers, LayoutDashboard, MessageSquare, MessageSquareX, PackagePlus, Paperclip, PauseCircle, Radio, RefreshCw, Search, Send, ShieldCheck, Shuffle, Smartphone,
  Store, TimerReset, Undo2, Users, Wallet, XCircle,
} from 'lucide-react';
import type { PcSession } from '@linepool/contracts';
import type {
  DuplexAdminSendGroup, DuplexAgentOutbound, DuplexAgentSendStats, DuplexCapabilityCode,
  OwnlineAgentNumber, OwnlineAgentNumbersSummary, OwnlineNumberStatus,
} from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { logout, useSession } from '../session';
import { Button, ErrorBox, Modal, Notice, formatPhone, formatTime, go, useLoad, useTitle } from '../ui';
import { BRAND, IS_DUPLEX } from '../brand';
import { Seal } from '../ink';
import { ConsoleLoading, ConsoleShell, type NavGroup, type PaletteHit } from '../console/Shell';
import {
  AlertList, Bars, Chips, CodePill, Dot, Empty, Kpi, Legend, PageHead, Pager, Panel, Pill, Ring, SearchField, Segmented, SkeletonRows, Sparkline, StackBar, Track,
  exportCsv, greeting, lastDays, todayLine, useAgo, useQueryParam, type AlertItem, type StackRow, type Tone,
} from '../console/kit';
import '../buyer/buyer.css';
import '../buyer/receipt.css';
import { AgentPlansPage } from './AgentPlans';
import { RevenuePage } from './Revenue';
import { BuyersPage, DomainsPage, SettingsPage } from './SelfservePages';
import { ShopPaymentPage } from './ShopPayment';
import { NumberPurchasePage } from './NumberPurchase';
import { PUSH_LABEL, PushSetupPage, SetupChecklist, pushState } from './PushSetup';
import { AgentTeamMembersPage, AgentTeamWalletPage, BatchAssignModal, BatchEntitlementModal, RandomAssignModal } from './AgentTeamPages';
import { GROUP as OUTBOUND_GROUP, errorLabel as outboundErrorLabel, formatBytes, messagePreviewText, mmsMediaLabel } from '../admin/DuplexAdmin';
import { L } from '../i18n';
import { MessageLine, PURGED_TEXT, senderText } from '../buyer/parts';

type AgentNumber = OwnlineAgentNumber;
type Connection = NonNullable<PcSession['connection']>;

const OWNLINE_NAV: NavGroup[] = [
  { label: L('经营', 'Business'), items: [
    { path: '/agent', label: L('总览', 'Overview'), icon: LayoutDashboard, desc: L('今天的号码、短信和待处理问题', 'Today\'s numbers, messages and issues') },
    { path: '/agent/revenue', label: L('收益统计', 'Revenue'), icon: Wallet, desc: L('现金收入、订单构成和需要在 PinClode 续费的号码', 'Cash revenue, order mix and numbers to renew on PinClode') },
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
  { label: L('团队工作台', 'Team workspace'), items: [
    { path: '/agent', label: L('工作台总览', 'Overview'), icon: LayoutDashboard, desc: L('团队号池、启用员工、今日发信与待办提醒', 'Team lines, active staff, outbound activity and alerts') },
    { path: '/agent/team', label: L('员工与工号', 'Staff accounts'), icon: Users, desc: L('创建员工 App 工号、管理状态并快捷批量派号', 'Create staff App logins and quick-assign numbers') },
    { path: '/agent/inventory', label: L('号码池与派号', 'Numbers & dispatch'), icon: Smartphone, desc: L('查看号码彩信/语音硬件支持、批量开通功能档与派号/改派/收回', 'Inspect carrier MMS/Voice support, buy capability tiers and assign/revoke lines') },
    { path: '/agent/messages', label: L('团队收发记录', 'Team SMS logs'), icon: MessageSquare, desc: L('查看团队号池的入站客户回复与员工出站发信记录', 'Review inbound replies and staff outbound SMS/MMS records') },
    { path: '/agent/wallet', label: L('账单与功能档', 'Billing & tiers'), icon: Wallet, desc: L('团队订阅结算、查看 5 档单价与购档消费记录', 'Team billing, 5-tier rates and capability order history') },
  ] },
  { label: L('号源与连接', 'Numbers & connection'), items: [
    { path: '/agent/stock', label: L('补充号码', 'Get numbers'), icon: PackagePlus, desc: L('一键向 PinClode 购入新号码，交付后自动同步进团队号池', 'Order new numbers from PinClode; delivered lines sync into your team pool') },
    { path: '/agent/connection', label: L('PinClode 连接', 'PinClode connection'), icon: Cable, desc: L('号源授权状态、同步时间线与连接健康度', 'Authorization status, sync timeline and connection health') },
    { path: '/agent/push', label: L('实时推送', 'Real-time push'), icon: BellRing, desc: L('开启 PinClode 实时 Webhook 推送，让员工秒收客户回复', 'Enable real-time PinClode push so staff receive replies within seconds') },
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
  return <AgentConsole path={path} name={session.user.displayName} />;
}

function AgentConsole({ path, name }: { path: string; name: string }) {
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
  if (pc.data && health.tone !== 'ok') alerts.push({ key: 'conn', tone: health.tone, icon: health.tone === 'bad' ? XCircle : PauseCircle, title: health.label, desc: health.tone === 'bad' ? L('号码和短信暂时无法同步，请重新授权 PinClode 连接', 'Numbers and messages can\'t sync — please re-authorize PinClode') : L('同步没有按时完成，号码和短信可能不是最新', 'Sync is late; numbers and messages may be out of date'), href: '/agent/connection' });
  const pushStatus = push.data ? pushState(push.data) : null;
  if (pushStatus && pushStatus !== 'OK' && pushStatus !== 'NO_CONNECTION' && pushStatus !== 'SITE_OFF') alerts.push({ key: 'push', tone: 'warn', icon: BellRing, title: PUSH_LABEL[pushStatus].label, desc: IS_DUPLEX ? L('在 PinClode 开启实时推送后，员工在 NoonPing App 几秒内即可收到客户回复；未开启时仅靠定时拉取', 'Enable real-time push in PinClode so staff get customer replies within seconds in the NoonPing App') : L('在 PinClode 授权本站接收新短信后，买家几秒内就能收到短信；不授权只能靠定时拉取，会慢不少', 'Once you let this site receive new SMS in PinClode, buyers get SMS within seconds; otherwise messages arrive by slower polling'), href: '/agent/push' });
  if (IS_DUPLEX && outboundStats.data) {
    if (!outboundStats.data.sendEnabled) alerts.push({ key: 'send-off', tone: 'warn', icon: AlertTriangle, title: L('平台发信开关已关闭', 'Site-wide sending is off'), desc: L('当前由平台管理员暂停全站发信，入站收信不受影响', 'Sending is currently paused site-wide by platform admin; receiving works normally'), href: '/agent/messages?tab=outbound' });
    if (outboundStats.data.problems24h) alerts.push({ key: 'send-problems', tone: 'bad', icon: MessageSquareX, title: L('近 24h 有团队发信异常', 'Team outbound SMS issues (24h)'), desc: L('存在发送失败或结果待确认（UNCERTAIN）的出站短信，点击立即查看', 'Failed or UNCERTAIN team outbound SMS — click to review'), count: outboundStats.data.problems24h, unit: L('条', 'SMS'), href: '/agent/messages?tab=outbound&group=FAILED' });
    if (outboundStats.data.stuck) alerts.push({ key: 'send-stuck', tone: 'warn', icon: Clock3, title: L('有团队出站短信卡住', 'Team outbound SMS stuck'), desc: L('提交 10 分钟仍未收到回执或在等待连接恢复', 'No receipt after 10 minutes or waiting for connection'), count: outboundStats.data.stuck, unit: L('条', 'SMS'), href: '/agent/messages?tab=outbound&group=IN_FLIGHT' });
  }
  if (!IS_DUPLEX) {
    if (summary?.counts.PENDING) alerts.push({ key: 'pending', tone: 'warn', icon: TimerReset, title: L('号码待处理', 'Numbers pending'), desc: L('过了保留期，等待管理员满冷却期后重新上架', 'Past grace; waiting for an admin to relist after the cooldown'), count: summary.counts.PENDING, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=PENDING' });
    if (summary?.expiringSoon) alerts.push({ key: 'soon', tone: 'warn', icon: CalendarClock, title: L('已售号码 3 天内到期', 'Sold numbers expiring within 3 days'), desc: L('到期后号主进入默认 7 天保留期', 'After expiry the owner enters the default 7-day retention period'), count: summary.expiringSoon, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=SOON' });
    if (summary?.counts.HELD) alerts.push({ key: 'held', tone: 'info', icon: Clock3, title: L('号码在保留期', 'Numbers in grace period'), desc: L('号主仍可续费，期间不会再卖', 'The owner can still renew; not resold meanwhile'), count: summary.counts.HELD, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=HELD' });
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
      hits.push({ key: 'inv', label: L(`在号码库存中搜索 "${trimmed}"`, `Search inventory for "${trimmed}"`), sub: IS_DUPLEX ? L('号码库存与额度', 'Inventory & quota') : L('号码库存', 'Inventory'), href: `/agent/inventory?search=${encodeURIComponent(trimmed)}`, icon: Smartphone });
    }
    hits.push({ key: 'msg', label: L(`在入站短信中搜索 "${trimmed}"`, `Search inbound messages for "${trimmed}"`), sub: IS_DUPLEX ? L('入站收信流水（正文、发送方、号码）', 'Inbound logs (text, sender, number)') : L('短信取码（正文、发送方、号码）', 'Messages (text, sender, number)'), href: `/agent/messages?search=${encodeURIComponent(trimmed)}`, icon: MessageSquare });
    if (IS_DUPLEX) {
      hits.push({ key: 'out', label: L(`在出站发信中搜索 "${trimmed}"`, `Search outbound SMS for "${trimmed}"`), sub: L('出站发信排障（正文、对端号、OUT 编号）', 'Outbound diagnostics (text, peer, OUT-ID)'), href: `/agent/messages?tab=outbound&search=${encodeURIComponent(trimmed)}`, icon: Send });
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
        '/agent/wallet': <AgentTeamWalletPage />,
        '/agent/inventory': <Inventory {...ctx} />,
        '/agent/messages': <Messages />,
        '/agent/stock': <NumberPurchasePage onDelivered={summaryLoad.reload} />,
        '/agent/connection': <ConnectionPage pc={pc} summary={summary} />,
        '/agent/push': <PushSetupPage />,
      }
    : {
        '/agent': <Overview {...ctx} />,
        '/agent/inventory': <Inventory {...ctx} />,
        '/agent/stock': <NumberPurchasePage onDelivered={summaryLoad.reload} />,
        '/agent/messages': <Messages />,
        '/agent/connection': <ConnectionPage pc={pc} summary={summary} />,
        '/agent/push': <PushSetupPage />,
        '/agent/settings': <SettingsPage shop={shop} numbers={[]} />,
        '/agent/plans': plansPage,
        '/agent/revenue': <RevenuePage />,
        '/agent/buyers': <BuyersPage shop={shop} />,
        '/agent/domains': <DomainsPage shop={shop} />,
        '/agent/payment': <ShopPaymentPage />,
      };

  return <ConsoleShell
    area={IS_DUPLEX ? L('团队工作台', 'Team workspace') : L('代理工作台', 'Agent console')}
    brandHref="/agent"
    groups={groups}
    current={pages[path] ? path : '/agent'}
    alerts={alerts}
    onRefresh={reload}
    search={search}
    user={{ name, sub: connection ? L(`PinClode 账号 · ${connection.externalAccountId}`, `PinClode · ${connection.externalAccountId}`) : L('PinClode 账号', 'PinClode account') }}
    onLogout={() => void logout(IS_DUPLEX ? '/agent' : '/')}
    status={<div className="oc-status">
      <strong><i className="oc-status-dot" data-tone={health.tone} aria-hidden="true" />{health.label}</strong>
      <span>{L('最近同步 ·', 'Last sync ·')} {connection?.lastSyncedAt ? formatTime(connection.lastSyncedAt).slice(5) : '—'}</span>
      <span>{pc.data ? L(`${totalSynced} 个号码来自 PinClode`, `${totalSynced} numbers from PinClode`) : L('正在读取连接…', 'Loading connection…')}</span>
    </div>}>
    {authError && <Notice tone="bad">{providerAuthError(authError)}</Notice>}
    {pages[path] ?? <Empty icon={AlertTriangle} title={L('页面不存在', 'Page not found')} action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent">{L('回到总览', 'Back to overview')}</a>} />}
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
  useTitle(IS_DUPLEX ? L('团队工作台总览', 'Team workspace overview') : L('代理总览', 'Agent overview'));
  const messages = useLoad(signal => api.pcMessages(undefined, signal), [refreshTick], 60000);
  const teamOverviewLoad = useLoad(signal => IS_DUPLEX ? api.duplexTeamOverview(signal) : Promise.resolve(null), [refreshTick], 30000);
  const teamMembersLoad = useLoad(signal => IS_DUPLEX ? api.duplexTeamMembers(signal) : Promise.resolve([]), [refreshTick], 30000);
  const hasShop = Boolean(shop.data);
  const plans = useLoad(signal => !IS_DUPLEX && hasShop ? api.agentPlans(signal) : Promise.resolve(null), [hasShop]);
  const summary = summaryLoad.data?.summary;
  const team = teamOverviewLoad.data;
  const members = teamMembersLoad.data ?? [];
  const checklist = IS_DUPLEX
    ? (pc.data && push.data && team ? [
        { key: 'connection', done: Boolean(pc.data.connection) && health.tone !== 'bad', href: '/agent/connection',
          title: L('连接 PinClode 号源', 'Connect PinClode numbers'), desc: L('授权 PinClode 账号，号码池自动同步进入团队工作台。', 'Authorize PinClode so your number pool syncs into the workspace.') },
        ...(pushState(push.data) === 'SITE_OFF' ? [] : [{ key: 'push', done: pushState(push.data) === 'OK', href: '/agent/push',
          title: L('开启实时推送', 'Enable real-time push'), desc: L('在 PinClode 授权一次，员工在 App 秒收客户回复。', 'One-time setup so staff receive replies within seconds.') }]),
        { key: 'staff', done: team.memberCount > 0, href: '/agent/team',
          title: L('创建员工账号', 'Create staff account'), desc: L('新建员工工号（或老板自用 App 号），发给成员直接登录 NoonPing App。', 'Create login IDs for staff (or your own App account) to sign in.') },
        { key: 'dispatch', done: team.assignedNumbers > 0, href: '/agent/inventory',
          title: L('开通功能档并派号', 'Activate tiers & assign lines'), desc: L('在号码池为号码开通发信/彩信/语音档位并分配给员工。', 'Buy capability tiers and assign numbers to staff.') },
      ] : null)
    : (pc.data && push.data && shop.data !== undefined && summary ? [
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
      ] : null);
  const [range, setRange] = useState<7 | 14 | 30>(14);
  const count = (s: OwnlineNumberStatus) => summary?.counts[s] ?? 0;
  const total = summary?.total ?? 0;
  const sold = count('LEASED') + count('HELD') + count('LOCKED');
  const msgs = messages.data;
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
  const teamTotal = team?.totalNumbers ?? total;
  const teamAssigned = team?.assignedNumbers ?? 0;
  const teamUnassigned = team?.unassignedNumbers ?? Math.max(0, teamTotal - teamAssigned);

  return <>
    <PageHead
      eyebrow={<>{todayLine()} · {IS_DUPLEX ? (team?.teamName ? `${team.teamName} · ${L('NoonPing 团队工作台', 'NoonPing Team Workspace')}` : L('NoonPing 团队工作台', 'NoonPing Team Workspace')) : (shop.data ? shop.data.profile.name : shop.data === null ? L('尚未开店', 'No shop yet') : L('代理', 'Agent'))}</>}
      title={<>{greeting()}，<em>{name}</em></>}
      lead={IS_DUPLEX
        ? (!team ? L('正在汇总团队号池、员工分配与今日收发数据…', 'Loading team pool, staff assignments and messaging activity…')
          : !team.enabled ? L('当前团队工作台已被平台暂停，请联系平台管理员恢复。', 'Your team workspace is suspended by platform administration.')
            : urgent ? L(<>有 <b>{urgent}</b> 项异常需要优先处理。</>, <><b>{urgent}</b> urgent issue(s) need attention.</>)
              : alerts.length ? L('整体运行正常，下面有几项提醒可顺手处理。', 'Running smoothly — a few items worth checking below.')
                : L('号池、员工发信与实时推送均运行平稳。', 'Number pool, staff messaging and real-time push are all healthy.'))
        : (!summary ? L('正在汇总连接下的号码与收发流水…', 'Summarizing numbers and SMS diagnostics…') : urgent ? L(<>有 <b>{urgent}</b> 项问题需要优先排查。</>, <><b>{urgent}</b> urgent issue(s) need attention.</>) : alerts.length ? L('没有紧急问题，下面有几项可以留意。', 'Nothing urgent, a few items worth checking below.') : L('一切正常，号池、入站收码与出站通道均运行平稳。', 'All good — inventory, inbound and outbound channels are healthy.'))}
      actions={IS_DUPLEX ? <>
        <a className="ol-btn ol-btn-ghost ol-btn-md" href="/agent/team">
          <Users size={15} aria-hidden="true" />{L('管理员工', 'Staff')}
        </a>
        <a className="ol-btn ol-btn-primary ol-btn-md" href="/agent/inventory">
          <Smartphone size={15} aria-hidden="true" />{L('号池购档与派号', 'Assign & tiers')}
        </a>
      </> : <>
        <a className="ol-btn ol-btn-ghost ol-btn-md" href="/agent/messages">
          <MessageSquare size={15} aria-hidden="true" />{L('取码', 'Messages')}
        </a>
        <PcBuyLink className="ol-btn ol-btn-primary ol-btn-md"><PackagePlus size={15} aria-hidden="true" />{L('获取号码', 'Get numbers')}</PcBuyLink>
      </>}
    />
    {IS_DUPLEX && team && !team.enabled && (
      <Notice tone="bad">{L('当前团队工作区已被平台暂停，所有员工账号暂时无法登录或群发，请联系平台管理员恢复。', 'Your team workspace is currently suspended by platform administration.')}</Notice>
    )}
    {checklist && <SetupChecklist items={checklist} />}
    {IS_DUPLEX ? <>
      <div className="oc-kpis">
        <Kpi label={L('团队号池', 'Team pool')} icon={Smartphone} value={team ? teamTotal : undefined} href="/agent/inventory"
          side={team && teamTotal ? <Ring value={teamAssigned / teamTotal * 100} tone="seal" label={L(`已派 ${Math.round(teamAssigned / teamTotal * 100)}%`, `${Math.round(teamAssigned / teamTotal * 100)}% assigned`)} /> : undefined}
          foot={team && <span>{L(`已派 ${teamAssigned} · 待分配 ${teamUnassigned}`, `${teamAssigned} assigned · ${teamUnassigned} free`)}</span>} />
        <Kpi label={L('启用中员工', 'Active staff')} icon={Users} tone="seal" value={team?.activeMemberCount} href="/agent/team"
          foot={team && <span>{L(`共 ${team.memberCount} 人 · 上限 ${team.maxMembers}`, `${team.memberCount} total · limit ${team.maxMembers}`)}</span>} />
        <Kpi label={L('已购功能档号码', 'Numbers with tier')} icon={Layers} tone="ok" value={team?.entitledNumbers} href="/agent/inventory"
          foot={<span>{L('权限跟号走，换员工不浪费', 'Paid tiers follow the number')}</span>} />
        <Kpi label={L('团队结算余额', 'Team credit')} icon={Wallet} tone="warn" money value={team?.walletPoints} href="/agent/wallet"
          foot={<span>{L('用于给号池批量开通发信/彩信/语音档', 'Used for batch tier activations')}</span>} />
      </div>
      {ob && (
        <div className="oc-kpis">
          <Kpi label={L('今日团队发信', 'Team SMS today')} icon={Send} tone="seal" value={ob.today.total} href="/agent/messages?tab=outbound"
            foot={<span>{ob.sendEnabled ? L('发信通道正常', 'Sending active') : L('平台发信已暂停', 'Sending paused')}</span>} />
          <Kpi label={L('今日已送达', 'Delivered today')} icon={CheckCheck} tone="ok" value={ob.today.delivered} href="/agent/messages?tab=outbound&group=DELIVERED"
            foot={<span>{L(`另有 ${ob.today.sent} 条已发出待回执`, `${ob.today.sent} sent pending receipt`)}</span>} />
          <Kpi label={L('今日失败 / 未知', 'Failed / Unknown')} icon={MessageSquareX} tone={ob.today.failed + ob.today.uncertain ? 'bad' : undefined}
            value={ob.today.failed + ob.today.uncertain} href="/agent/messages?tab=outbound&group=FAILED"
            foot={<span>{L(`24h 异常 ${ob.problems24h} 条 · 卡住 ${ob.stuck} 条`, `${ob.problems24h} issues (24h) · ${ob.stuck} stuck`)}</span>} />
          <Kpi label={L('近 7 天客户回复', 'Inbound SMS (7d)')} icon={MessageSquare} tone="info" value={daily.data ? week.reduce((s, r) => s + r.value, 0) : undefined} href="/agent/messages"
            side={<Sparkline values={week.map(r => r.value)} />}
            foot={<span>{L('点击查看全部入站消息', 'Click to view inbound messages')}</span>} />
        </div>
      )}
    </> : (
      <div className="oc-kpis">
        <Kpi label={L('号码总数', 'Total numbers')} icon={Smartphone} value={summary ? total : undefined} href="/agent/inventory" side={summary && total ? <Ring value={sold / total * 100} tone="seal" label={L(`已售占比 ${Math.round(sold / total * 100)}%`, `${Math.round(sold / total * 100)}% sold`)} /> : undefined} foot={summary && <span>{L('已售占比 · 含保留期与锁定', 'Sold share · incl. grace and held')}</span>} />
        <Kpi label={L('在售号码', 'Available')} icon={CheckCircle2} tone="ok" value={summary ? count('AVAILABLE') : undefined} href="/agent/inventory?status=AVAILABLE" foot={summary && (count('LOCKED') ? <Pill tone="info">{count('LOCKED')} {L('个正被买家锁定', 'held by buyers')}</Pill> : <span>{L(`已上架 ${summary.listedCount} 个`, `${summary.listedCount} listed`)}</span>)} />
        <Kpi label={L('已售号码', 'Sold')} icon={ShieldCheck} tone="seal" value={summary ? count('LEASED') : undefined} href="/agent/inventory?status=LEASED" foot={summary && (summary.expiringSoon ? <Pill tone="warn">{summary.expiringSoon} {L('个 3 天内到期', 'expiring within 3 days')}</Pill> : <span>{L('号主正在使用', 'In use by owners')}</span>)} />
        <Kpi label={L('近 7 天入站短信', 'Inbound SMS (7d)')} icon={MessageSquare} tone="info" value={daily.data ? week.reduce((s, r) => s + r.value, 0) : undefined} href="/agent/messages" side={<Sparkline values={week.map(r => r.value)} />} foot={msgs && <span>{L(`最近 ${msgs.length} 条里 ${codes} 条带验证码`, `${codes} of the latest ${msgs.length} have codes`)}</span>} />
      </div>
    )}
    <div className="oc-grid">
      <Panel span={7} title={IS_DUPLEX ? L('待处理提醒', 'Alerts & reminders') : L('待处理与排障告警', 'Alerts & diagnostics')} desc={L('按影响程度排序，点击直接定位', 'By impact — click to jump')}>{!summary ? <SkeletonRows /> :
        <AlertList items={alerts} empty={<><Seal chars="安" size={52} /><b>{L('没有需要处理的问题', 'Nothing to handle')}</b><span>{L('号码、连接与通道均正常。新的异常会第一时间出现在这里。', 'Numbers, connection and channels are fine. New issues appear here right away.')}</span></>} />}</Panel>
      {IS_DUPLEX ? (
        <Panel span={5} title={L('员工号池与发信', 'Staff overview')} desc={L(`共 ${members.length} 名成员`, `${members.length} members`)} action={<a href="/agent/team">{L('管理员工', 'Manage')}</a>}>
          {!teamMembersLoad.data ? <SkeletonRows rows={4} /> : members.length ? (
            <div className="oc-rows">
              {members.slice(0, 6).map(m => (
                <div key={m.userId} className="ol-row" style={{ justifyContent: 'space-between', padding: '4px 0', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <a href={`/agent/inventory?memberUserId=${m.userId}`} style={{ fontWeight: 600 }}>{m.displayName}</a>
                    <span className="oc-cell-sub oc-mono">{m.email}{m.status !== 'ACTIVE' ? ` · ${L('已停用', 'Disabled')}` : ''}</span>
                  </div>
                  <div className="ol-row oc-mono" style={{ gap: 8, fontSize: 12.5, flexShrink: 0 }}>
                    <Pill tone={m.assignedCount ? 'seal' : 'mute'}>{m.assignedCount} {L('号', 'lines')}</Pill>
                    <a href={`/agent/messages?tab=outbound&memberUserId=${m.userId}`} className="ol-muted">{L(`今日 ${m.outboundToday} 条`, `${m.outboundToday} today`)}</a>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <Empty icon={Users} title={L('还没有团队员工', 'No staff yet')} desc={L('先创建第一个员工账号，再从号池分配号码即可开始使用。', 'Create your first staff account and assign lines from your pool.')}
              action={<a className="ol-btn ol-btn-primary ol-btn-sm" href="/agent/team">{L('去创建员工', 'Create staff')}</a>} />
          )}
        </Panel>
      ) : (
        <Panel span={5} title={L('号码状态', 'Number status')} desc={L(`共 ${total} 个号码`, `${total} numbers`)} action={<a href="/agent/inventory">{L('查看', 'View')}</a>}>{!summary ? <SkeletonRows /> : <>
          <div className="oc-big"><b>{total ? Math.round(count('AVAILABLE') / total * 100) : 0}%</b><span>{L('在售比例', 'Available share')}</span></div>
          <StackBar rows={distribution} /><Legend rows={distribution} /></>}</Panel>
      )}
    </div>
    <div className="oc-grid">
      <Panel span={8} title={IS_DUPLEX ? L('入站回复趋势', 'Inbound SMS trend') : L('入站短信趋势', 'Inbound SMS trend')} desc={L('按收到时间统计最近入站短信', 'Recent inbound messages by time received')} action={<Segmented label={L('时间范围', 'Time range')} value={range} onChange={setRange} options={[{ value: 7, label: L('7 天', '7 d') }, { value: 14, label: L('14 天', '14 d') }, { value: 30, label: L('30 天', '30 d') }]} />}>
        {daily.error && !daily.data ? <ErrorBox error={daily.error} onRetry={daily.reload} /> : !daily.data ? <SkeletonRows rows={5} /> : <>
          <div className="oc-chart-stats"><div><b>{trendTotal}</b><span>{L('条短信', 'messages')}</span></div><div><b>{(trendTotal / range).toFixed(1)}</b><span>{L('日均', 'per day')}</span></div><div><b>{health.label}</b><span>{L('连接', 'Connection')}</span></div></div>
          {trendTotal ? <Bars key={range} rows={trend} unit={L(' 条', ' SMS')} /> : <Empty icon={MessageSquare} title={L('这段时间没有短信', 'No messages in this period')} desc={L('号码收到短信后，趋势会显示在这里。', 'The trend appears once your numbers receive messages.')} />}</>}
      </Panel>
      <Panel span={4} title={L('区号分布', 'By area code')} desc={IS_DUPLEX ? L('可用 / 全部', 'Online / total') : L('在售 / 全部', 'Available / total')} action={<PcBuyLink>{L('补号', 'Restock')}</PcBuyLink>}>{!summary ? <SkeletonRows /> : areas.length ? <div className="oc-rows">
        {areas.map(row => <div key={row.area} className="oc-row-bar"><span className="oc-num">{row.area}</span><Track value={row.total ? row.available / row.total * 100 : 0} tone={row.available ? 'ok' : 'warn'} /><b>{row.available}/{row.total}</b></div>)}
      </div> : <Empty icon={Smartphone} title={L('还没有号码', 'No numbers yet')} action={<PcBuyLink className="ol-btn ol-btn-ghost ol-btn-sm">{L('补充号码', 'Get numbers')}</PcBuyLink>} />}</Panel>
    </div>
    <div className="oc-grid">
      <Panel span={7} title={L('最新入站短信', 'Latest inbound SMS')} desc={L('本号池最新收到的短信', 'Latest inbound messages on your pool')} action={<a href="/agent/messages">{L('全部记录', 'All logs')}</a>} pad={false}>
        {!msgs ? <div className="oc-panel-body"><SkeletonRows /></div> : msgs.length ? <div className="oc-feed">{msgs.slice(0, 5).map(m => <MessageRow key={m.id} m={m} ago={ago} />)}</div>
          : <Empty icon={MessageSquare} title={L('还没有短信', 'No messages yet')} />}</Panel>
      <Panel span={5} title={L('补号与同步流程', 'How to add numbers')} desc={L('通过 PinClode 购入新号，自动同步进团队号池', 'Order via PinClode; synced automatically')}><BuySteps pc={pc} /></Panel>
    </div>
  </>;
}

function MessageRow({ m, ago, fresh }: { m: Awaited<ReturnType<typeof api.pcMessages>>[number]; ago: (v: string) => string; fresh?: boolean }) {
  const tail = m.phoneNumber.replace(/\D/g, '').slice(-4);
  const isMms = m.messageKind === 'MMS' || Boolean(m.attachments?.length);
  const mmsTag = isMms
    ? ` · MMS${m.mediaType ? ` (${mmsMediaLabel(m.mediaType)})` : ''}${m.attachments?.length ? ` · ${L(`${m.attachments.length} 附件`, `${m.attachments.length} att`)}` : ''}`
    : '';
  const label = `${L(`尾号 ${tail}`, `Ending ${tail}`)}${m.ownerPublicNo ? ` · ${m.ownerPublicNo}` : ''}${mmsTag}`;
  const displayBody = m.body
    ? (m.mmsSubject ? `[${m.mmsSubject}] ${m.body}` : m.body)
    : isMms
      ? messagePreviewText({ content: '', messageKind: 'MMS', mediaType: m.mediaType, mmsSubject: m.mmsSubject, attachments: m.attachments })
      : '';
  return <MessageLine sender={m.sender} body={displayBody} code={m.verificationCode ?? null} receivedAt={m.receivedAt} ago={ago} fresh={fresh}
    numberLabel={label} />;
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
type InvFilter = OwnlineNumberStatus | 'SOON' | 'UPSTREAM_ISSUE' | '';
type DuplexPoolFilter = 'ALL' | 'UNASSIGNED' | 'ASSIGNED' | 'UPSTREAM_ISSUE';
function Inventory({ summaryLoad, shop }: Ctx) {
  useTitle(IS_DUPLEX ? L('号码池与派号', 'Number pool & dispatch') : L('号码库存', 'Inventory'));
  const statusParam = useQueryParam('status');
  const numberParam = useQueryParam('numberId');
  const searchParam = useQueryParam('search');
  const memberParam = useQueryParam('memberUserId');
  const [filter, setFilter] = useState<InvFilter>((statusParam as InvFilter) || '');
  const [assignmentFilter, setAssignmentFilter] = useState<'ALL' | 'ASSIGNED' | 'UNASSIGNED'>('ALL');
  const [memberUserId, setMemberUserId] = useState(memberParam);
  const [area, setArea] = useState('');
  const [term, setTerm] = useState(searchParam);
  const [search, setSearch] = useState(searchParam);
  const [sort, setSort] = useState<'number' | 'expiry' | 'pc_expiry'>('number');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(numberParam);
  const [selectedItem, setSelectedItem] = useState<AgentNumber | null>(null);
  const [selectedMap, setSelectedMap] = useState<Map<string, AgentNumber>>(() => new Map());
  const [selectionLimitHit, setSelectionLimitHit] = useState(false);
  const [listingBusy, setListingBusy] = useState(false);
  const [listingError, setListingError] = useState<unknown>(null);
  const [listingNotice, setListingNotice] = useState<string | null>(null);
  const [lastPurchasedIds, setLastPurchasedIds] = useState<string[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [buyTierIds, setBuyTierIds] = useState<string[] | null>(null);
  const [assignModal, setAssignModal] = useState<{ mode: 'assign' | 'reassign'; numberIds: string[] } | null>(null);
  const [randomAssignOpen, setRandomAssignOpen] = useState(false);
  const teamMembersLoad = useLoad(signal => IS_DUPLEX ? api.duplexTeamMembers(signal) : Promise.resolve([]), [], 30000);
  const teamMembers = teamMembersLoad.data ?? [];

  useEffect(() => { setFilter((statusParam as InvFilter) || ''); setPage(1); }, [statusParam]);
  useEffect(() => { setMemberUserId(memberParam); setPage(1); }, [memberParam]);
  useEffect(() => { if (numberParam) setSelected(numberParam); }, [numberParam]);
  useEffect(() => { setTerm(searchParam); setSearch(searchParam.trim()); setPage(1); }, [searchParam]);
  useEffect(() => { const t = window.setTimeout(() => { setSearch(term.trim()); setPage(1); }, 300); return () => window.clearTimeout(t); }, [term]);

  const duplexPoolFilter: DuplexPoolFilter = filter === 'UPSTREAM_ISSUE'
    ? 'UPSTREAM_ISSUE'
    : assignmentFilter;
  const setDuplexPoolFilter = (next: DuplexPoolFilter) => {
    if (next === 'UPSTREAM_ISSUE') {
      setFilter('UPSTREAM_ISSUE');
      setAssignmentFilter('ALL');
    } else {
      setFilter('');
      setAssignmentFilter(next);
    }
    setPage(1);
  };

  const pageData = useLoad(
    signal => api.agentNumbersPage({
      page,
      pageSize: 25,
      status: filter && filter !== 'UPSTREAM_ISSUE' ? filter : undefined,
      upstreamHealth: filter === 'UPSTREAM_ISSUE' ? 'ISSUE' : undefined,
      area: area || undefined,
      assignment: IS_DUPLEX && assignmentFilter !== 'ALL' ? assignmentFilter : undefined,
      memberUserId: IS_DUPLEX && memberUserId ? memberUserId : undefined,
      search: search || undefined,
      sort,
      numberId: numberParam || undefined,
    }, signal),
    [page, filter, assignmentFilter, memberUserId, area, search, sort, numberParam],
    30000,
  );

  const reloadAll = () => { pageData.reload(); summaryLoad.reload(); if (IS_DUPLEX) teamMembersLoad.reload(); };
  const syncNow = async () => {
    setSyncing(true); setListingError(null); setListingNotice(null);
    try {
      await api.agentSyncNumbers();
      setListingNotice(L('已请求同步，新号码会在几秒内出现。', 'Sync requested — new numbers will appear within a few seconds.'));
      window.setTimeout(reloadAll, 5000); window.setTimeout(reloadAll, 15000);
    } catch (error) { setListingError(error); }
    finally { window.setTimeout(() => setSyncing(false), 5000); }
  };

  const rows = pageData.data?.items ?? [];
  const pagination = pageData.data?.pagination ?? { page: 1, pageSize: 25, totalItems: rows.length, totalPages: 1 };
  const summary = pageData.data?.summary ?? summaryLoad.data?.summary;
  const areas = (summary?.areas ?? []).map(a => a.area).filter(a => a && a !== '—');
  const chips = [
    { value: '' as InvFilter, label: L('全部', 'All'), count: summary?.total },
    ...(Object.keys(STATUS) as OwnlineNumberStatus[]).map(s => ({ value: s as InvFilter, label: STATUS[s].label, tone: STATUS[s].tone, count: summary?.counts[s] ?? 0 })).filter(c => c.count),
    { value: 'SOON' as InvFilter, label: L('3 天内到期', 'Expiring in 3 days'), tone: 'bad' as Tone, count: summary?.expiringSoon ?? 0 },
    { value: 'UPSTREAM_ISSUE' as InvFilter, label: L('上游异常', 'Upstream issue'), tone: 'bad' as Tone },
  ];
  const detail = rows.find(n => n.id === selected)
    ?? (selectedItem?.id === selected ? selectedItem : undefined)
    ?? (pageData.data?.selectedNumber?.id === selected ? pageData.data.selectedNumber : undefined);

  const select = (n: AgentNumber) => {
    setSelected(n.id);
    setSelectedItem(n);
    if (window.matchMedia('(max-width: 1180px)').matches) window.setTimeout(() => document.getElementById('oc-number-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };
  const toggleNumber = (n: AgentNumber, checked: boolean) => {
    if (checked && selectedMap.size >= 500 && !selectedMap.has(n.id)) { setSelectionLimitHit(true); return; }
    setSelectedMap(current => {
      const next = new Map(current);
      if (checked) next.set(n.id, n); else next.delete(n.id);
      return next;
    });
  };
  const togglePage = (checked: boolean) => {
    const additions = rows.filter(number => !selectedMap.has(number.id));
    if (checked && selectedMap.size + additions.length > 500) setSelectionLimitHit(true);
    setSelectedMap(current => {
      const next = new Map(current);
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
      setListingNotice(L(`${result.updated} 个号码已${result.listed ? '上架' : '下架'}。`, `${result.updated} numbers ${result.listed ? 'listed' : 'unlisted'}.`));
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
  const revokeNumbers = async (ids: string[]) => {
    if (listingBusy || !ids.length) return;
    setListingBusy(true); setListingError(null); setListingNotice(null); setLastPurchasedIds([]);
    try {
      const res = await api.duplexRevokeNumbers({ numberIds: ids });
      setListingNotice(L(`已收回 ${res.processed} 个号码（已购功能档位保留在号码上，随时可改派）。`, `Revoked ${res.processed} numbers (paid tiers stay on the numbers).`));
      setSelectedMap(new Map()); setSelectionLimitHit(false);
    } catch (error) { setListingError(error); }
    finally { reloadAll(); setListingBusy(false); }
  };

  return <>
    {IS_DUPLEX && buyTierIds && buyTierIds.length > 0 && (
      <BatchEntitlementModal
        numberIds={buyTierIds}
        onClose={() => setBuyTierIds(null)}
        onPurchased={msg => {
          const bought = [...buyTierIds];
          setBuyTierIds(null);
          setListingNotice(msg);
          setLastPurchasedIds(bought);
          reloadAll();
        }}
      />
    )}
    {IS_DUPLEX && assignModal && assignModal.numberIds.length > 0 && (
      <BatchAssignModal
        mode={assignModal.mode}
        numberIds={assignModal.numberIds}
        members={teamMembers}
        onClose={() => setAssignModal(null)}
        onDone={msg => { setAssignModal(null); setListingNotice(msg); setLastPurchasedIds([]); setSelectedMap(new Map()); reloadAll(); }}
      />
    )}
    {IS_DUPLEX && randomAssignOpen && (
      <RandomAssignModal
        members={teamMembers}
        onClose={() => setRandomAssignOpen(false)}
        onDone={msg => { setRandomAssignOpen(false); setListingNotice(msg); setLastPurchasedIds([]); reloadAll(); }}
      />
    )}
    {confirmAll && <Modal title={L('上架全部可售号码', 'List all sellable numbers')} onClose={() => setConfirmAll(false)}
      footer={<><Button variant="ghost" onClick={() => setConfirmAll(false)}>{L('取消', 'Cancel')}</Button><Button disabled={listingBusy} onClick={() => void listAll()}>{L('确认全部上架', 'List all')}</Button></>}>
      <p>{L(`会把库存里所有能卖、还没上架的号码一次上架（目前约 ${unlistedAvailable} 个）。已售、过期、离线或冷却中的号码不受影响。`, `Every sellable number not yet listed (about ${unlistedAvailable} now) will be listed at once. Sold, expired, offline or cooling-down numbers are not affected.`)}</p>
    </Modal>}
    <PageHead
      eyebrow={IS_DUPLEX ? L('团队工作台', 'Team workspace') : L('资源', 'Resources')}
      title={IS_DUPLEX ? L('号码池与派号', 'Number pool & dispatch') : L('号码库存', 'Inventory')}
      lead={IS_DUPLEX
        ? L('统一查看团队号池的彩信/语音硬件支持、已购功能档与归属员工；勾选号码即可批量开通档位并一键派发给员工。', 'Inspect carrier MMS/Voice support, paid capability tiers and staff assignments across your team pool. Select lines to activate tiers and dispatch to staff.')
        : L('号码来自你授权的号码服务连接。只有可用号码可以上架，资源状态和上架状态分别显示；已售号码显示号主的到期时间。', 'Numbers come from your authorized number service connection.')}
      actions={<>
        <Button variant="ghost" disabled={syncing} onClick={() => void syncNow()}><RefreshCw size={15} aria-hidden="true" />{syncing ? L('同步中…', 'Syncing…') : L('同步号池', 'Sync pool')}</Button>
        {IS_DUPLEX && <Button variant="ghost" disabled={!teamMembers.some(m => m.status === 'ACTIVE')} onClick={() => setRandomAssignOpen(true)}><Shuffle size={15} aria-hidden="true" />{L('随机批量派号', 'Quick-assign')}</Button>}
        <Button variant="ghost" disabled={!rows.length} onClick={() => exportCsv(IS_DUPLEX ? `noonping-numbers-p${pagination.page}.csv` : `ownline-numbers-p${pagination.page}.csv`, [[L('号码', 'Number'), L('区号', 'Area'), L('状态', 'Status'), L('上架', 'Listed'), L('档位', 'Tier'), L('归属员工', 'Staff'), L('剩余额度', 'Quota'), L('出站发信/失败', 'Outbound/Failed'), L('到期', 'Expiry')], ...rows.map(n => [n.number, n.area, statusLabel(n), n.listed ? 'Y' : 'N', n.entitlementTier ?? n.leaseCapability ?? '', n.assignedMember ? `${n.assignedMember.displayName} (${n.assignedMember.email})` : '', n.smsQuota ? `${n.smsQuota.remaining ?? ''}/${n.smsQuota.total ?? ''}` : '', n.outbound ? `${n.outbound.total}/${n.outbound.failed}` : '', n.entitlementExpiresAt ?? n.leaseExpiresAt ?? ''])])}><Download size={15} aria-hidden="true" />{L('导出本页', 'Export page')}</Button>
        {!IS_DUPLEX && <Button variant="ghost" disabled={listingBusy || !unlistedAvailable} onClick={() => setConfirmAll(true)}><Store size={15} aria-hidden="true" />{L(`一键上架全部（${unlistedAvailable}）`, `List all (${unlistedAvailable})`)}</Button>}
        <PcBuyLink className="ol-btn ol-btn-primary ol-btn-md"><PackagePlus size={15} aria-hidden="true" />{IS_DUPLEX ? L('补充号码', 'Get numbers') : L('获取号码', 'Get numbers')}</PcBuyLink>
      </>}
    />
    <div className="oc-split">
      <section className="oc-panel">
        <div className="oc-toolbar">
          {IS_DUPLEX ? (
            <Chips
              label={L('按派号状态筛选', 'Filter pool')}
              value={duplexPoolFilter}
              onChange={setDuplexPoolFilter}
              items={[
                { value: 'ALL' as DuplexPoolFilter, label: L('全部号码', 'All'), count: summary?.total },
                { value: 'UNASSIGNED' as DuplexPoolFilter, label: L('待分配', 'Unassigned'), tone: 'ok' },
                { value: 'ASSIGNED' as DuplexPoolFilter, label: L('已派给员工', 'Assigned'), tone: 'seal' },
                { value: 'UPSTREAM_ISSUE' as DuplexPoolFilter, label: L('上游异常', 'Carrier issue'), tone: 'bad' },
              ]}
            />
          ) : (
            <Chips label={L('按状态筛选', 'Filter by status')} items={chips} value={filter} onChange={v => { setFilter(v); setPage(1); }} />
          )}
          <span className="oc-grow" />
          {IS_DUPLEX && teamMembers.length > 0 && (
            <select className="oc-select" aria-label={L('按员工筛选', 'Filter by staff')} value={memberUserId} onChange={event => { setMemberUserId(event.target.value); setPage(1); }}>
              <option value="">{L('全部员工', 'All staff')}</option>
              {teamMembers.map(m => <option key={m.userId} value={m.userId}>{m.displayName} ({m.assignedCount})</option>)}
            </select>
          )}
          {areas.length > 1 && <select className="oc-select" aria-label={L('区号', 'Area code')} value={area} onChange={event => { setArea(event.target.value); setPage(1); }}><option value="">{L('全部区号', 'All area codes')}</option>{areas.map(a => <option key={a} value={a}>{a}</option>)}</select>}
          <select className="oc-select" aria-label={L('排序', 'Sort')} value={sort} onChange={event => { setSort(event.target.value as typeof sort); setPage(1); }}>
            <option value="number">{L('按号码', 'By number')}</option>
            {!IS_DUPLEX && <option value="expiry">{L('按号主到期', 'By owner expiry')}</option>}
            <option value="pc_expiry">{L('按 PC 有效期', 'By PC expiry')}</option>
          </select>
          <SearchField value={term} onChange={setTerm} placeholder={IS_DUPLEX ? L('搜索号码、员工名或工号', 'Search number or staff') : L('搜索号码或 U 编号', 'Search number or U-ID')} />
        </div>
        <div className="ol-row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap', gap: 6, padding: '0 14px 12px' }}>
          <span className="ol-muted">{L(`${selectedMap.size} 个已选（最多 500）`, `${selectedMap.size} selected (max 500)`)}</span>
          {IS_DUPLEX && <>
            <Button size="sm" disabled={listingBusy || !selectedIds.length} onClick={() => setBuyTierIds(selectedIds)}><Layers size={13} aria-hidden="true" />{L('批量开通功能档', 'Buy tier')}</Button>
            <Button size="sm" variant="ghost" disabled={listingBusy || !selectedIds.length} onClick={() => setAssignModal({ mode: 'assign', numberIds: selectedIds })}><Users size={13} aria-hidden="true" />{L('派给员工', 'Assign')}</Button>
            <Button size="sm" variant="ghost" disabled={listingBusy || !revocableIds.length} onClick={() => setAssignModal({ mode: 'reassign', numberIds: revocableIds })}><ArrowLeftRight size={13} aria-hidden="true" />{L('改派员工', 'Reassign')}</Button>
            <Button size="sm" variant="ghost" disabled={listingBusy || !revocableIds.length} onClick={() => void revokeNumbers(revocableIds)}><Undo2 size={13} aria-hidden="true" />{L('收回号码', 'Revoke')}</Button>
          </>}
          {!IS_DUPLEX && <>
            <Button size="sm" disabled={shop.data?.status !== 'ACTIVE' || listingBusy || !listable.length} onClick={() => void changeListing(true)}>{L('上架选中', 'List selected')}</Button>
            <Button size="sm" variant="ghost" disabled={shop.data?.status !== 'ACTIVE' || listingBusy || !unlistable.length} onClick={() => void changeListing(false)}>{L('下架选中', 'Unlist selected')}</Button>
          </>}
          <Button size="sm" variant="quiet" disabled={listingBusy || !selectedMap.size} onClick={() => { setSelectedMap(new Map()); setSelectionLimitHit(false); }}>{L('清除选择', 'Clear')}</Button>
        </div>
        {!IS_DUPLEX && (shop.error ? <div className="oc-panel-body"><ErrorBox error={shop.error} onRetry={shop.reload} /></div> : shop.data === null ? <div className="oc-panel-body"><Notice>{L('先开店后即可上架号码。', 'Open your shop before listing numbers.')} <a href="/agent/settings">{L('前往开店', 'Open shop settings')}</a></Notice></div> : null)}
        {selectionLimitHit && <div className="oc-panel-body"><Notice tone="warn">{L('每次最多选择 500 个号码。', 'You can select up to 500 numbers at a time.')}</Notice></div>}
        {Boolean(listingError) && <div className="oc-panel-body"><ErrorBox error={listingError} /></div>}
        {listingNotice && (
          <div className="oc-panel-body">
            <Notice tone="good">
              <div className="ol-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span>{listingNotice}</span>
                {IS_DUPLEX && lastPurchasedIds.length > 0 && teamMembers.some(m => m.status === 'ACTIVE') && (
                  <Button size="sm" onClick={() => setAssignModal({ mode: 'assign', numberIds: lastPurchasedIds })}>
                    <Users size={13} aria-hidden="true" />{L(`立即将这 ${lastPurchasedIds.length} 个号派给员工 →`, `Assign these ${lastPurchasedIds.length} lines now →`)}
                  </Button>
                )}
              </div>
            </Notice>
          </div>
        )}
        {pageData.error ? <div className="oc-panel-body"><ErrorBox error={pageData.error} onRetry={pageData.reload} /></div> : !pageData.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> :
          rows.length ? <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
            <th><input type="checkbox" aria-label={L('全选当前页', 'Select current page')} checked={rows.length > 0 && rows.every(number => selectedMap.has(number.id))} onClick={event => event.stopPropagation()} onChange={event => togglePage(event.target.checked)} /></th>
            <th>{IS_DUPLEX ? L('号码 / 归属员工', 'Number / Staff') : L('号码 / 买家', 'Number / Owner')}</th>
            <th>{IS_DUPLEX ? L('分配与硬件能力', 'Assignment & Carrier') : L('状态 / 上架', 'Status / Listed')}</th>
            {IS_DUPLEX && <th>{L('功能档 / 额度', 'Tier / Quota')}</th>}
            {IS_DUPLEX && <th>{L('发信（24h / 累计）', 'Outbound (24h / Total)')}</th>}
            <th>{IS_DUPLEX ? L('档位 / PC 到期', 'Tier / PC expiry') : L('已售到期', 'Owner expiry')}</th>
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
                    {IS_DUPLEX
                      ? (n.assignedMember ? <> · <b style={{ color: 'var(--ol-ink)' }}>{n.assignedMember.displayName}</b></> : <> · {L('未分配', 'Unassigned')}</>)
                      : (n.ownerPublicNo ? ` · ${n.ownerPublicNo}` : '')}
                  </span>
                </td>
                <td>
                  {IS_DUPLEX ? (
                    <>
                      <Dot tone={badge ? badge.tone : n.assignedMember ? 'seal' : 'ok'}>
                        {badge ? badge.label : n.assignedMember ? L('已派给员工', 'Assigned') : L('待分配', 'Ready to assign')}
                      </Dot>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                        {n.pcMmsSupported === true && <Pill tone="info">{L('支持彩信', 'MMS')}</Pill>}
                        {n.pcMmsSupported === false && <Pill tone="mute">{L('仅短信', 'SMS only')}</Pill>}
                        {n.pcVoiceSupported === true && <Pill tone="ok">{L('支持语音', 'Voice')}</Pill>}
                        {n.sipRevokePending && <Pill tone="warn">{L('SIP 释放中', 'SIP revoking')}</Pill>}
                      </div>
                    </>
                  ) : (
                    <>
                      <Dot tone={STATUS[n.status].tone}>{statusLabel(n)}</Dot>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                        <Pill tone={n.listed ? 'ok' : 'mute'}>{n.listed ? L('在售', 'Listed') : L('未上架', 'Unlisted')}</Pill>
                        {badge && <Pill tone={badge.tone}>{badge.label}</Pill>}
                      </div>
                    </>
                  )}
                </td>
                {IS_DUPLEX && (
                  <td>
                    {(n.entitlementTier ?? n.leaseCapability)
                      ? <Pill tone={TIER_LABEL[(n.entitlementTier ?? n.leaseCapability)!].tone}>{TIER_LABEL[(n.entitlementTier ?? n.leaseCapability)!].label}</Pill>
                      : <span className="ol-muted">{L('未开通档位', 'Receive only')}</span>}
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
                <td>
                  {IS_DUPLEX ? (
                    <>
                      {n.entitlementExpiresAt ? <ExpiryTag at={n.entitlementExpiresAt} /> : n.pcExpiresAt ? <ExpiryTag at={n.pcExpiresAt} /> : <span className="ol-muted">—</span>}
                      {n.entitlementExpiresAt && n.pcExpiresAt && <div className="oc-cell-sub oc-mono" style={{ marginTop: 2 }}>{L('PC 到', 'PC')} {formatTime(n.pcExpiresAt).slice(0, 10)}</div>}
                    </>
                  ) : (
                    n.leaseExpiresAt ? <><ExpiryTag at={n.leaseExpiresAt} />{renewBy && <div style={{ marginTop: 4 }}><Pill tone={renewBy.days <= 3 ? 'bad' : 'warn'}>{renewBy.days <= 0 ? L('PinClode 已到期', 'PC expired') : L(`${renewBy.days} 天内 PC 续费`, `PC renew ${renewBy.days}d`)}</Pill></div>}</> : <span className="ol-muted">—</span>
                  )}
                </td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <a className="ol-btn ol-btn-quiet ol-btn-sm" href={`/agent/messages?numberId=${n.id}`} onClick={event => event.stopPropagation()}>{IS_DUPLEX ? L('消息', 'Logs') : L('看码', 'Messages')}</a>
                </td>
              </tr>;
            })}</tbody></table></div>
            : <Empty icon={Smartphone} title={summary?.total ? L('没有匹配的号码', 'No matching numbers') : L('还没有号码', 'No numbers yet')} desc={summary?.total ? L('换个筛选条件，或清空搜索。', 'Try another filter or clear the search.') : L('通过 PinClode 买号后，同步完成会出现在这里。', 'Numbers appear here after syncing from PinClode.')}
              action={summary?.total ? <Button size="sm" variant="ghost" onClick={() => { setFilter(''); setAssignmentFilter('ALL'); setMemberUserId(''); setArea(''); setTerm(''); setSearch(''); setPage(1); }}>{L('清除筛选', 'Clear filters')}</Button> : <PcBuyLink className="ol-btn ol-btn-ghost ol-btn-sm">{L('补充号码', 'Get numbers')}</PcBuyLink>} />}
        <Pager page={pagination.page} pages={pagination.totalPages} total={pagination.totalItems} unit={L('个号码', 'numbers')} onPage={setPage} />
      </section>
      <aside id="oc-number-detail" className="oc-panel oc-sticky">{detail ? (
        <NumberDetail
          key={detail.id}
          n={detail}
          onBuyTier={IS_DUPLEX ? () => setBuyTierIds([detail.id]) : undefined}
          onAssign={IS_DUPLEX ? () => setAssignModal({ mode: 'assign', numberIds: [detail.id] }) : undefined}
          onReassign={IS_DUPLEX ? () => setAssignModal({ mode: 'reassign', numberIds: [detail.id] }) : undefined}
          onRevoke={IS_DUPLEX ? () => void revokeNumbers([detail.id]) : undefined}
        />
      ) : <Empty icon={Smartphone} title={L('选择一个号码', 'Select a number')} desc={IS_DUPLEX ? L('查看硬件支持、归属员工、功能档，或直接进行单号购档/派号。', 'Inspect hardware support, assigned staff and tier, or run quick single-line actions.') : L('查看号码状态、额度、到期时间与最近收发流水。', 'See status, quota, expiry and recent SMS logs.')} />}</aside>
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

function NumberDetail({ n, onBuyTier, onAssign, onReassign, onRevoke }: {
  n: AgentNumber;
  onBuyTier?: () => void;
  onAssign?: () => void;
  onReassign?: () => void;
  onRevoke?: () => void;
}) {
  const renewBy = pcRenewDue(n);
  const recent = useLoad(signal => api.pcMessages(n.id, signal), [n.id], 20000);
  const recentOut = useLoad(signal => IS_DUPLEX ? api.duplexAgentOutbound({ numberId: n.id }, signal) : Promise.resolve(undefined), [n.id], 20000);
  const ago = useAgo();
  const s = STATUS[n.status];
  const badge = upstreamBadge(n);
  const isTeamAssigned = Boolean(n.leaseSource === 'TEAM_ASSIGN' && n.assignedMember);
  return <>
    <header className="oc-detail-head">
      <span className="oc-eyebrow">{L('区号', 'Area code')} {n.area ?? '—'} {L('· 号码详情', '· Number details')}</span>
      <span className="oc-num">{formatPhone(n.number)}</span>
      <div className="ol-row" style={{ marginTop: 10, flexWrap: 'wrap', gap: 6 }}>
        {IS_DUPLEX ? (
          <Dot tone={badge ? badge.tone : isTeamAssigned ? 'seal' : 'ok'}>
            {badge ? badge.label : isTeamAssigned ? L('已派给员工', 'Assigned') : L('待分配', 'Unassigned')}
          </Dot>
        ) : (
          <Dot tone={s.tone}>{s.label}</Dot>
        )}
        {!IS_DUPLEX && badge && <Pill tone={badge.tone}>{badge.label}</Pill>}
        {IS_DUPLEX && n.pcMmsSupported === true && <Pill tone="info">{L('支持彩信', 'MMS')}</Pill>}
        {IS_DUPLEX && n.pcMmsSupported === false && <Pill tone="mute">{L('仅短信', 'SMS only')}</Pill>}
        {IS_DUPLEX && n.pcVoiceSupported === true && <Pill tone="ok">{L('支持语音', 'Voice')}</Pill>}
        {IS_DUPLEX && n.sipRevokePending && <Pill tone="warn">{L('SIP 释放中', 'SIP revoking')}</Pill>}
        {IS_DUPLEX && (n.entitlementTier ?? n.leaseCapability) && <Pill tone={TIER_LABEL[(n.entitlementTier ?? n.leaseCapability)!].tone}>{TIER_LABEL[(n.entitlementTier ?? n.leaseCapability)!].label}</Pill>}
        {!IS_DUPLEX && n.leaseExpiresAt && <ExpiryTag at={n.leaseExpiresAt} />}
      </div>
      {IS_DUPLEX && (onBuyTier || onAssign || onReassign || onRevoke) && (
        <div className="ol-row" style={{ marginTop: 12, gap: 6, flexWrap: 'wrap' }}>
          {onBuyTier && <Button size="sm" onClick={onBuyTier}><Layers size={13} aria-hidden="true" />{n.entitlementTier ? L('续期/升档', 'Upgrade tier') : L('开通功能档', 'Buy tier')}</Button>}
          {isTeamAssigned ? (
            <>
              {onReassign && <Button size="sm" variant="ghost" onClick={onReassign}><ArrowLeftRight size={13} aria-hidden="true" />{L('改派员工', 'Reassign')}</Button>}
              {onRevoke && <Button size="sm" variant="quiet" onClick={onRevoke}><Undo2 size={13} aria-hidden="true" />{L('收回', 'Revoke')}</Button>}
            </>
          ) : (
            onAssign && <Button size="sm" variant="ghost" onClick={onAssign}><Users size={13} aria-hidden="true" />{L('派给员工', 'Assign')}</Button>
          )}
        </div>
      )}
    </header>
    <div className="oc-panel-body">
      {(n.sourceMissing || (n.upstreamHealth && n.upstreamHealth !== 'HEALTHY')) && (
        <Notice tone="bad">{L('警告：该号码在 PinClode 上游已丢失、离线或存在账号冲突，发信与续期已自动拦截。请前往 PinClode 核查卡状态。', 'Warning: this number is missing, offline or in conflict on PinClode upstream. Outbound SMS and renewals are blocked until restored.')}</Notice>
      )}
      {n.manualHold && <Notice tone="warn">{L('管理员已对该号码启用人工锁定（manual_hold）。', 'Admin manual_hold is active on this number.')}</Notice>}
      {n.status === 'UNAVAILABLE' && n.unavailableReason && <Notice tone="bad">{UNAVAILABLE[n.unavailableReason].hint}</Notice>}
      {!IS_DUPLEX && n.status === 'PENDING' && <Notice tone="warn">{L('号码过了保留期，正在等待管理员满冷却期后重新上架，期间不会再卖。', 'Past its grace period; waiting for an admin to relist after cooldown.')}</Notice>}
      {!IS_DUPLEX && renewBy && <Notice tone={renewBy.days <= 3 ? 'bad' : 'warn'}>{L(`号主租到 ${formatTime(n.leaseExpiresAt!).slice(0, 10)}，号码在 PinClode 只付费到 ${formatTime(renewBy.at).slice(0, 10)}，请及时在 PinClode 续费。`, `Owner rents until ${formatTime(n.leaseExpiresAt!).slice(0, 10)}, but PinClode is paid until ${formatTime(renewBy.at).slice(0, 10)}. Renew on PinClode soon.`)}</Notice>}
      <dl className="oc-facts" style={{ marginTop: 14 }}>
        {!IS_DUPLEX && <><dt>{L('状态', 'Status')}</dt><dd>{statusLabel(n)}</dd></>}
        {IS_DUPLEX && <><dt>{L('归属员工', 'Assigned staff')}</dt><dd>{n.assignedMember ? <><b>{n.assignedMember.displayName}</b> <span className="oc-mono ol-muted">({n.assignedMember.email})</span></> : L('未分配', 'Unassigned')}</dd></>}
        {IS_DUPLEX && <><dt>{L('已购功能档', 'Paid capability')}</dt><dd>{n.entitlementTier ? <>{TIER_LABEL[n.entitlementTier].label}{n.entitlementExpiresAt ? ` · ${L('至', 'until')} ${formatTime(n.entitlementExpiresAt).slice(0, 10)}` : ''}</> : L('未开通（仅收短信）', 'None (receive only)')}</dd></>}
        {IS_DUPLEX && <><dt>{L('上游硬件支持', 'Carrier support')}</dt><dd>{n.pcMmsSupported === true ? L('支持短信 + 彩信', 'SMS + MMS') : n.pcMmsSupported === false ? L('仅支持短信（不支持彩信）', 'SMS only (no MMS)') : L('待同步检测', 'Pending sync')}{n.pcVoiceSupported === true ? L(' · 支持语音', ' · Voice') : ''}</dd></>}
        {!IS_DUPLEX && n.ownerPublicNo && <><dt>{L('当前买家', 'Current buyer')}</dt><dd className="oc-mono">{n.ownerPublicNo}</dd></>}
        {!IS_DUPLEX && <><dt>{L('号主到期', 'Owner expiry')}</dt><dd>{n.leaseExpiresAt ? formatTime(n.leaseExpiresAt) : '—'}</dd></>}
        <dt>{L('PinClode 付费到', 'PinClode paid until')}</dt><dd>{n.pcExpiresAt ? formatTime(n.pcExpiresAt) : L('未提供', 'Not provided')}</dd>
        {IS_DUPLEX && <>
          <dt>{L('运营商额度', 'Carrier quota')}</dt>
          <dd className="oc-mono">{n.smsQuota ? (n.smsQuota.remaining !== null && n.smsQuota.total !== null ? `${n.smsQuota.remaining} / ${n.smsQuota.total} (${n.smsQuota.state})` : n.smsQuota.state) : '—'}</dd>
          <dt>{L('团队发信', 'Outbound SMS')}</dt>
          <dd className="oc-mono">{n.outbound ? L(`近 24h ${n.outbound.last24h} · 累计 ${n.outbound.total} · 失败 ${n.outbound.failed}`, `24h ${n.outbound.last24h} · total ${n.outbound.total} · failed ${n.outbound.failed}`) : '—'}</dd>
        </>}
      </dl>
      <div className="ol-row" style={{ marginTop: 16, gap: 8, flexWrap: 'wrap' }}>
        <a className="ol-btn ol-btn-primary ol-btn-sm" href={`/agent/messages?numberId=${n.id}`}><MessageSquare size={14} aria-hidden="true" />{L('入站记录', 'Inbound logs')}</a>
        {IS_DUPLEX && <a className="ol-btn ol-btn-ghost ol-btn-sm" href={`/agent/messages?tab=outbound&numberId=${n.id}`}><Send size={14} aria-hidden="true" />{L('出站记录', 'Outbound logs')}</a>}
      </div>
      <p className="oc-section-label">{L('最近入站短信', 'Recent inbound SMS')}</p>
      {!recent.data ? <SkeletonRows rows={3} /> : recent.data.length ? <div className="oc-rows">{recent.data.slice(0, 4).map(m => <div key={m.id} className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <span style={{ minWidth: 0, flex: 1 }}><span className="ol-muted" style={{ fontSize: 12 }} title={m.sender}>{senderText(m.sender, m.body)} · {ago(m.receivedAt)}</span><span style={{ display: 'block', fontSize: 13, overflowWrap: 'anywhere' }}>{m.body ? <>{m.body.slice(0, 60)}{m.body.length > 60 ? '…' : ''}</> : PURGED_TEXT()}</span></span>
        {m.verificationCode && <CodePill code={m.verificationCode} />}</div>)}</div> : <p className="ol-muted" style={{ fontSize: 13 }}>{L('还没有入站短信', 'No inbound messages yet')}</p>}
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
    <li><Seal chars="买" size={40} /><b>{IS_DUPLEX ? L('在「补充号码」一键购入', 'Order under Get numbers') : L('在「获取号码」一键下单', 'Order under Get numbers')}</b><p>{L('PinClode 负责写卡和托管，费用直接从你的 PinClode 账户扣。', 'PinClode writes and hosts the cards directly on your PinClode account.')}</p></li>
    <li><Seal chars="同" size={40} tone="hollow" /><b>{L('自动同步入池', 'Automatic sync')}</b><p>{L('号码交付后自动同步进号池；在 PinClode 后台直接买的号码也会定时同步进来。', 'Delivered numbers sync into your pool automatically.')}{synced ? L(`最近一次同步：${formatTime(synced)}。`, `Last sync: ${formatTime(synced)}.`) : ''}</p></li>
    <li><Seal chars={IS_DUPLEX ? '派' : '排'} size={40} tone="hollow" /><b>{IS_DUPLEX ? L('开通档位并派给员工', 'Activate tiers & assign') : L('收发监控与排障', 'Monitor & troubleshoot')}</b><p>{IS_DUPLEX ? L('在「号码池与派号」为新号开通发信/彩信/语音档并派给员工，员工在 App 立即可用。', 'Activate SMS/MMS/Voice tiers and assign to staff for immediate App use.') : L('在线号码上架后，可随时在本控制台查看入站收码、出站发信回执与剩余额度。', 'Monitor inbound SMS, outbound receipts and carrier quota right here.')}</p></li>
  </ol>;
}

// ---------------------------------------------------------------- 团队收发记录（入站 + 出站双流）
function Messages() {
  const tabParam = useQueryParam('tab');
  const numberParam = useQueryParam('numberId');
  const memberParam = useQueryParam('memberUserId');
  const searchParam = useQueryParam('search');
  const groupParam = useQueryParam('group');
  const [tab, setTab] = useState<'inbound' | 'outbound'>(IS_DUPLEX && tabParam === 'outbound' ? 'outbound' : 'inbound');
  useTitle(IS_DUPLEX ? L('团队收发记录', 'Team SMS logs') : L('短信取码', 'Messages'));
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
    : <InboundMessages initialNumberId={numberParam} initialSearch={searchParam} onSwitchTab={IS_DUPLEX ? switchTab : undefined} />;
}

function InboundMessages({ initialNumberId, initialSearch, onSwitchTab }: {
  initialNumberId: string;
  initialSearch: string;
  onSwitchTab?: (tab: 'inbound' | 'outbound') => void;
}) {
  const [numberId, setNumberId] = useState(initialNumberId);
  const [term, setTerm] = useState(initialSearch);
  const [search, setSearch] = useState(initialSearch);
  const [codesOnly, setCodesOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [waitingUntil, setWaitingUntil] = useState<string | null>(null);
  const [waitError, setWaitError] = useState<unknown>(null);
  const [, setTick] = useState(0);

  useEffect(() => { setNumberId(initialNumberId); setPage(1); }, [initialNumberId]);
  useEffect(() => { setTerm(initialSearch); setSearch(initialSearch.trim()); setPage(1); }, [initialSearch]);
  useEffect(() => { const t = window.setTimeout(() => { setSearch(term.trim()); setPage(1); }, 300); return () => window.clearTimeout(t); }, [term]);

  const waiting = !!waitingUntil && new Date(waitingUntil).getTime() > Date.now();
  const messages = useLoad(
    signal => api.pcMessagesPage({ numberId: numberId || undefined, search: search || undefined, codesOnly, page, pageSize: 25 }, signal),
    [numberId, search, codesOnly, page],
    waiting ? 5000 : 12000,
  );
  const seen = useRef<Set<string> | null>(null);
  const waitingRef = useRef<{ active: boolean; numberId: string }>({ active: false, numberId: '' });
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const ago = useAgo();
  useEffect(() => {
    seen.current = null;
    if (waitingRef.current.active && waitingRef.current.numberId !== numberId) {
      const prevId = waitingRef.current.numberId;
      waitingRef.current = { active: false, numberId };
      void api.pcWait(prevId || null, false).catch(() => undefined);
    }
    setWaitingUntil(null);
  }, [numberId]);
  useEffect(() => {
    if (!messages.data) return;
    const ids = new Set(messages.data.data.map(m => m.id));
    if (seen.current) setFresh(new Set([...ids].filter(id => !seen.current!.has(id))));
    seen.current = ids;
  }, [messages.data]);
  useEffect(() => { if (!waitingUntil) return; const t = window.setInterval(() => setTick(v => v + 1), 1000); return () => window.clearInterval(t); }, [waitingUntil]);
  useEffect(() => () => {
    if (waitingRef.current.active) {
      waitingRef.current.active = false;
      void api.pcWait(waitingRef.current.numberId || null, false).catch(() => undefined);
    }
  }, []);

  const toggleWait = async () => {
    setWaitError(null);
    const nextWaiting = !waiting;
    try {
      const r = await api.pcWait(numberId || null, nextWaiting);
      waitingRef.current = { active: Boolean(r.waitingUntil), numberId };
      setWaitingUntil(r.waitingUntil);
    } catch (error) { setWaitError(error); }
  };
  const left = waitingUntil ? Math.max(0, new Date(waitingUntil).getTime() - Date.now()) : 0;
  const rows = messages.data?.data ?? [];
  const pagination = messages.data?.pagination ?? { page: 1, pageSize: 25, totalItems: 0, totalPages: 1 };

  return <>
    <PageHead
      eyebrow={IS_DUPLEX ? L('团队工作台', 'Team workspace') : L('工具', 'Tools')}
      title={IS_DUPLEX ? L('团队收发记录', 'Team SMS logs') : L('短信取码', 'Messages')}
      lead={IS_DUPLEX
        ? L('统一查看团队号池收到的客户入站回复，以及每位员工发出的短信/彩信送达状态。', 'Review inbound customer replies and every staff member\'s outbound SMS/MMS delivery status across your team pool.')
        : L('自己连接下的号码收到的入站短信。等待新消息时页面会加快刷新。', 'Inbound messages received by numbers on your connection. Refresh speeds up while waiting for new messages.')}
      actions={<div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {onSwitchTab && (
          <Segmented
            label={L('收发流切换', 'Stream')}
            value="inbound"
            onChange={v => onSwitchTab(v as 'inbound' | 'outbound')}
            options={[
              { value: 'inbound', label: L('入站回复', 'Inbound SMS') },
              { value: 'outbound', label: L('员工发信记录', 'Staff outbound') },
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
        {numberId && (
          <Button size="sm" variant="ghost" onClick={() => { setNumberId(''); setPage(1); window.history.replaceState(null, '', '/agent/messages'); }}>
            {L('清除单号筛选', 'All numbers')}
          </Button>
        )}
        <button type="button" className="oc-chip" aria-pressed={codesOnly} onClick={() => { setCodesOnly(v => !v); setPage(1); }}>
          <KeyRound size={13} aria-hidden="true" />{L('只看验证码', 'Codes only')}
        </button>
        <span className="oc-grow" />
        {waiting && <Pill tone="info"><Radio size={12} aria-hidden="true" />{L('正在高频拉取新短信', 'Polling faster')}</Pill>}
        <SearchField value={term} onChange={setTerm} placeholder={L('服务端全文搜正文、发送方或号码', 'Search text, sender or number')} />
      </div>
      {messages.error ? <div className="oc-panel-body"><ErrorBox error={messages.error} onRetry={messages.reload} /></div>
        : !messages.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
          : rows.length ? <div className="oc-feed">{rows.map(m => <MessageRow key={m.id} m={m} ago={ago} fresh={fresh.has(m.id)} />)}</div>
            : <Empty icon={MessageSquare} title={search || codesOnly || numberId ? L('没有匹配的入站短信', 'No matching inbound SMS') : L('还没有入站短信', 'No inbound SMS yet')} desc={search || codesOnly ? L('换个关键词或取消「只看验证码」。', 'Try another keyword or turn off "Codes only".') : undefined} />}
      <Pager page={pagination.page} pages={pagination.totalPages} total={pagination.totalItems} unit={L('条入站短信', 'inbound SMS')} onPage={setPage} />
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
      eyebrow={L('团队工作台', 'Team workspace')}
      title={L('团队收发记录', 'Team SMS logs')}
      lead={L('按员工或号码筛选查看所有出站短信/彩信送达回执；点击任意记录查看完整正文、附件与失败原因。', 'Filter outbound SMS/MMS receipts by staff or number. Click any row for full message text, media and failure reasons.')}
      actions={<div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Segmented
          label={L('收发流切换', 'Stream')}
          value="outbound"
          onChange={v => onSwitchTab(v as 'inbound' | 'outbound')}
          options={[
            { value: 'inbound', label: L('入站回复', 'Inbound SMS') },
            { value: 'outbound', label: L('员工发信记录', 'Staff outbound') },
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
              <th>{L('发送员工', 'Staff')}</th>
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
          <dt className="ol-muted">{L('发送员工', 'Staff')}</dt><dd>{open.buyer.displayName} · <span className="oc-mono">{open.buyer.publicNo}</span></dd>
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
  const ago = useAgo();
  const reauthorize = async () => { try { window.location.assign((await api.pcAuthStart('REAUTHORIZE')).authorizeUrl); } catch (failure) { setError(failure); } };
  const connection = pc.data?.connection;
  const health = connectionHealth(connection);
  const totalNumbers = pc.data?.numberSummary?.total ?? summary?.total ?? pc.data?.numbers.length ?? 0;
  const withoutExpiry = pc.data?.numberSummary?.withoutExpiry ?? 0;
  return <>
    <PageHead
      eyebrow={IS_DUPLEX ? L('号源与连接', 'Numbers & connection') : L('工具', 'Tools')}
      title={IS_DUPLEX ? L('PinClode 连接', 'PinClode connection') : L('服务连接', 'Service connection')}
      lead={IS_DUPLEX
        ? L('管理团队号源的 PinClode 授权连接，用于自动同步号池、接收客户入站回复并发送团队双向短信/彩信。', 'Manage your team\'s PinClode authorization to sync your number pool, receive customer replies and send outbound SMS/MMS.')
        : L('本站使用你对号码服务的授权读取号码和短信。连接只接收信息，不会使用你的号码发送短信。', 'This site uses your number service authorization to read numbers and messages. It only receives data and never sends messages from your numbers.')}
      actions={<Button variant="ghost" onClick={() => void reauthorize()}><KeyRound size={15} aria-hidden="true" />{L('重新授权', 'Re-authorize')}</Button>}
    />
    {error ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(error)}</Notice></div> : null}
    {pc.error ? <ErrorBox error={pc.error} onRetry={pc.reload} /> : !pc.data ? <Panel><SkeletonRows rows={5} /></Panel> : !connection ? <Panel><Empty icon={Cable} title={L('还没有连接', 'Not connected yet')} desc={L('授权号码服务后，号码和短信会自动同步到这里。', 'Authorize the number service to sync your numbers and messages here.')} action={<Button onClick={() => void reauthorize()}>{L('授权号码服务', 'Authorize number service')}</Button>} /></Panel> : <>
      <div className="oc-grid">
        <Panel span={7}><div className="oc-conn" data-tone={health.tone}>
          <div className="oc-conn-seal"><b>{health.seal}</b></div>
          <div><h2>{health.label}</h2><p>{health.tone === 'ok' ? L('号码和短信正在按时同步。', 'Numbers and messages are syncing on time.') : health.tone === 'warn' ? L('同步没有按时完成，数据可能不是最新。', 'Sync is late; data may be out of date.') : L('授权已失效，请重新授权号码服务。', 'Authorization expired — please re-authorize the number service.')}</p>
            <div className="ol-row" style={{ marginTop: 12, flexWrap: 'wrap', gap: 6 }}>
              <Pill tone="mute">{L('账号', 'Account')} {connection.externalAccountId}</Pill>
              <Pill tone={connection.enabledCapabilities.includes('NUMBER_LEASE') ? 'ok' : 'warn'}>{connection.enabledCapabilities.includes('NUMBER_LEASE') ? L('整号收发同步已开启', 'Whole-number sync on') : L('整号同步未开启', 'Whole-number sync off')}</Pill>
            </div>
            {connection.problem && <div style={{ marginTop: 12 }}><Notice tone={PROBLEM_TEXT[connection.problem]?.tone ?? 'warn'}>{PROBLEM_TEXT[connection.problem]?.text ?? L('同步时遇到问题，系统会自动重试。', 'Sync hit a problem; it will retry automatically.')}
              {PROBLEM_TEXT[connection.problem]?.href && <> <a href={PROBLEM_TEXT[connection.problem]!.href}>{PROBLEM_TEXT[connection.problem]!.link}</a></>}
              <small className="oc-mono ol-muted" style={{ marginLeft: 8 }}>{connection.problem}</small></Notice></div>}</div>
          <div className="oc-conn-stats">
            <div><b>{totalNumbers}</b><span>{L('同步到的号码', 'Synced numbers')}</span></div>
            <div><b>{ago(connection.lastSyncedAt)}</b><span>{L('上次同步', 'Last sync')}</span></div>
            <div><b>{connection.refreshExpiresAt ? Math.max(0, Math.ceil((new Date(connection.refreshExpiresAt).getTime() - Date.now()) / DAY)) : '—'}<small style={{ fontSize: 14, marginLeft: 4, color: 'var(--ol-muted)' }}>{L('天', 'd left')}</small></b><span>{L('授权剩余', 'Authorization left')}</span></div>
            <div><b>{withoutExpiry}</b><span>{L('长期有效号码', 'No-expiry numbers')}</span></div>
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
          ? L('· 授权用于同步团队号池、实时投递入站短信，并执行员工在已购功能档下的双向短信/彩信发送与回执追踪。', '· Authorization syncs your team number pool, delivers inbound SMS, and executes staff two-way SMS/MMS sending and receipt tracking.')
          : L('· 授权只用于读取号码列表和收到的短信，本站没有发送短信的入口。', '· Authorization is only used to read your numbers and received messages; there\'s no way to send SMS here.')}</span>
        <span>{IS_DUPLEX ? L('· 号码在 PinClode 到期或离线后，会在下一次同步时自动标记状态并保护性暂停发信。', '· Numbers that expire or go offline on PinClode are flagged on the next sync and sending is safely paused.') : L('· 号码服务中的号码到期或被移除后，会在下一次同步时自动下架并标记原因。', '· Numbers that expire or are removed from the number service are automatically unlisted on the next sync.')}</span>
        <span>{IS_DUPLEX ? L('· 授权失效时，团队员工将暂时无法在 App 收发短信，请尽快重新授权。', '· If authorization lapses, staff temporarily cannot send or receive SMS in the App — re-authorize quickly.') : L('· 授权失效时，已售号码的号主将暂时无法收发短信，请尽快重新授权。', '· If authorization lapses, owners of leased numbers cannot send or receive SMS — re-authorize quickly.')}</span>
      </div></Panel>
    </>}
  </>;
}

// ---------------------------------------------------------------- 登录
function providerAuthError(code: string) {
  return L(`PinClode 登录或授权未完成（${code}）`, `PinClode sign-in or authorization failed (${code})`);
}

function AgentLogin({ signedIn, admin }: { signedIn: boolean; admin: boolean }) {
  useTitle(IS_DUPLEX ? L('团队工作台登录', 'Team workspace sign-in') : L('代理登录', 'Agent sign-in'));
  const authError = useQueryParam('authError');
  const [error, setError] = useState<unknown>(null);
  const start = async () => {
    setError(null);
    try { window.location.assign((await api.pcAuthStart('AGENT_LOGIN')).authorizeUrl); } catch (failure) { setError(failure); }
  };
  return <div className="ol-app"><main className="ol-main ol-narrow" style={{ paddingTop: 'clamp(40px, 10vh, 110px)' }}>
    <div className="ol-card" style={{ padding: 'clamp(24px, 5vw, 44px)' }}>
      <div className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div><span className="oc-eyebrow">{IS_DUPLEX ? L(`${BRAND.name} · 团队管理`, `${BRAND.name} · Teams`) : L(`${BRAND.name} · 代理`, `${BRAND.name} · Agents`)}</span>
          <h1 style={{ fontSize: 'clamp(30px, 5vw, 44px)', marginTop: 8 }}>{IS_DUPLEX ? L('NoonPing 团队工作台', 'NoonPing Team Workspace') : L('代理工作台', 'Agent console')}</h1></div>
        <Seal chars={IS_DUPLEX ? L('团队', 'Team') : L('代理', 'Agent')} size={64} stamp />
      </div>
      <p className="ol-muted" style={{ marginTop: 14 }}>{IS_DUPLEX
        ? L('使用您的 PinClode 账号授权登录，统一管理团队号池、批量开通双向短信/彩信/语音档位、创建员工工号并分派号码。', 'Sign in with your PinClode account to manage your team number pool, activate SMS/MMS/Voice capability tiers, create staff accounts and dispatch lines.')
        : L('代理使用号码服务账号登录，只能查看自己授权连接下的号码和短信。', 'Agents sign in with a number service account and only see numbers and messages from their own connection.')}
        {admin ? L('当前登录的是平台管理员账号，请前往管理后台或切换团队 PinClode 账号。', 'You\'re signed in as a platform admin — go to Admin or switch to a team PinClode account.') : signedIn ? L('当前登录的不是 PinClode 团队账号。', 'The current account isn\'t a PinClode team account.') : ''}</p>
      <ol style={{ margin: '22px 0 0', paddingLeft: 20, display: 'grid', gap: 6, color: 'var(--ol-ink-2)' }}>
        <li>{L('前往 PinClode 登录您的号源账号', 'Sign in to your PinClode account')}</li>
        <li>{L('确认团队号池连接授权', 'Approve number pool access')}</li>
        <li>{IS_DUPLEX ? L('自动进入 NoonPing 团队工作台', 'Enter NoonPing Team Workspace automatically') : L('自动回到代理工作台', 'Return to the agent console automatically')}</li>
      </ol>
      {(error || authError) ? <div style={{ marginTop: 14 }}><Notice tone="bad">{error ? errorText(error) : providerAuthError(authError)}</Notice></div> : null}
      <div className="ol-row" style={{ marginTop: 22 }}>
        {admin ? <a className="ol-btn ol-btn-primary ol-btn-lg" href="/admin">{L('进入管理后台', 'Go to admin')}</a> : null}
        <Button size="lg" variant={admin ? 'ghost' : undefined} onClick={() => void start()}>{admin ? L('换团队账号登录', 'Sign in as team') : L('使用 PinClode 登录', 'Sign in with PinClode')}</Button>
        <a className="ol-btn ol-btn-quiet ol-btn-sm" href="/">{L('返回首页', 'Back to home')}</a>
      </div>
    </div>
  </main></div>;
}
