import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle, BellRing, Cable, CalendarClock, CheckCircle2, Clock3, Coins, CreditCard, Download, Globe2, KeyRound, LayoutDashboard, MessageSquare, PackagePlus, PauseCircle, Radio,
  ReceiptText, RefreshCw, ShieldCheck, Smartphone, Store, TimerReset, Users, Wallet, XCircle,
} from 'lucide-react';
import type { PcMessage, PcSession } from '@linepool/contracts';
import type { OwnlineNumberStatus } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { logout, useSession } from '../session';
import { Button, ErrorBox, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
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
import { L } from '../i18n';
import { MessageLine, emptyBodyText, senderText } from '../buyer/parts';
type AgentNumber = Awaited<ReturnType<typeof api.agentNumbers>>['items'][number];
type AgentNumbersSummary = Awaited<ReturnType<typeof api.agentNumbersSummary>>['summary'];
type Connection = NonNullable<PcSession['connection']>;

const NAV: NavGroup[] = [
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

export const STATUS: Record<OwnlineNumberStatus, { label: string; tone: Tone }> = {
  AVAILABLE: { label: L('在售', 'Available'), tone: 'ok' }, LOCKED: { label: L('锁定中', 'Held'), tone: 'info' }, LEASED: { label: L('已售', 'Sold'), tone: 'seal' },
  HELD: { label: L('保留期', 'Grace period'), tone: 'warn' }, PENDING: { label: L('待处理', 'Pending'), tone: 'warn' }, UNAVAILABLE: { label: L('不可用', 'Unavailable'), tone: 'bad' },
};
/** Why an UNAVAILABLE number cannot be sold (from the inventory API). */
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

/** Plain-language explanations of connection problem codes; unknown codes fall back to a generic retry message. */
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

/** OwnLine agent console. Agents sign in with PinClode and see only their own connection. */
export default function AgentShell({ path }: { path: string }) {
  const { session, refresh } = useSession();
  if (session.status === 'loading') return <ConsoleLoading />;
  if (session.status === 'error') return <div className="ol-app"><main className="ol-main"><ErrorBox error={session.error} onRetry={refresh} /></main></div>;
  if (session.status === 'anonymous' || session.user.authKind !== 'PINCLODE' || session.user.role === 'ADMIN') return <AgentLogin signedIn={session.status === 'user'} admin={session.status === 'user' && session.user.role === 'ADMIN'} />;
  return <AgentConsole path={path} name={session.user.displayName} accountId={session.user.id} />;
}

function AgentConsole({ path, name, accountId }: { path: string; name: string; accountId: string }) {
  const pc = useLoad(signal => api.pcSession(signal, { includeNumbers: false }), [], 30000);
  const invSummary = useLoad(signal => api.agentNumbersSummary(signal), [], 30000);
  const shop = useLoad(signal => api.agentShop(signal), []);
  const push = useLoad(signal => api.agentPcWebhook(signal), [], 60000);
  const [tick, setTick] = useState(0);
  const connection = pc.data?.connection;
  const health = connectionHealth(connection);
  const summary = invSummary.data?.summary;
  const reload = () => { pc.reload(); invSummary.reload(); shop.reload(); push.reload(); setTick(v => v + 1); };

  const alerts: AlertItem[] = [];
  if (pc.data && health.tone !== 'ok') alerts.push({ key: 'conn', tone: health.tone, icon: health.tone === 'bad' ? XCircle : PauseCircle, title: health.label, desc: health.tone === 'bad' ? L('号码和短信暂时无法同步，请重新授权号码服务', 'Numbers and messages can\'t sync — please re-authorize the number service') : L('同步没有按时完成，号码和短信可能不是最新', 'Sync is late; numbers and messages may be out of date'), href: '/agent/connection' });
  const pushStatus = push.data ? pushState(push.data) : null;
  if (pushStatus && pushStatus !== 'OK' && pushStatus !== 'NO_CONNECTION' && pushStatus !== 'SITE_OFF') alerts.push({ key: 'push', tone: 'warn', icon: BellRing, title: PUSH_LABEL[pushStatus].label, desc: L('在 PinClode 授权本站接收新短信后，买家几秒内就能收到验证码；不授权只能靠定时拉取，会慢不少', 'Once you let this site receive new SMS in PinClode, buyers get codes within seconds; otherwise messages arrive by slower polling'), href: '/agent/push' });
  const pending = summary?.counts.PENDING ?? 0;
  if (pending) alerts.push({ key: 'pending', tone: 'warn', icon: TimerReset, title: L('号码待处理', 'Numbers pending'), desc: L('过了保留期，等待管理员满冷却期后重新上架', 'Past grace; waiting for an admin to relist after the cooldown'), count: pending, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=PENDING' });
  const ending = summary?.expiringSoon ?? 0;
  if (ending) alerts.push({ key: 'soon', tone: 'warn', icon: CalendarClock, title: L('已售号码 3 天内到期', 'Sold numbers expiring within 3 days'), desc: L('到期后号主进入默认 7 天保留期', 'After expiry the owner enters the default 7-day retention period'), count: ending, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=SOON' });
  const held = summary?.counts.HELD ?? 0;
  if (held) alerts.push({ key: 'held', tone: 'info', icon: Clock3, title: L('号码在保留期', 'Numbers in grace period'), desc: L('号主仍可续费，期间不会再卖', 'The owner can still renew; not resold meanwhile'), count: held, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=HELD' });
  if (shop.data === null) alerts.push({ key: 'shop', tone: 'mute', icon: Store, title: L('还没有店铺', 'No shop yet'), desc: L('在“店铺与设置”里开店后，就能定价、上架号码', 'Open your shop in Shop & settings to price plans and list numbers'), href: '/agent/settings' });
  else if (shop.data?.status === 'SUSPENDED') alerts.push({ key: 'shop', tone: 'bad', icon: Store, title: L('店铺已停用', 'Shop suspended'), desc: L('店铺页面对外显示"页面不存在"', 'The shop page shows "Page not found" to visitors'), href: '/agent/settings' });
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
        sub: L('服务端全量匹配号码或号主编号', 'Server-side search across all numbers and owners'),
        href: `/agent/inventory?search=${encodeURIComponent(trimmed)}`,
        icon: Smartphone,
      });
    }
    hits.push({
      key: `msg:${trimmed}`,
      label: L(`在全部短信中检索 "${trimmed}"`, `Search all messages for "${trimmed}"`),
      sub: L('匹配短信正文、发送方、号码或验证码', 'Matches message text, sender, number or code'),
      href: `/agent/messages?search=${encodeURIComponent(trimmed)}`,
      icon: MessageSquare,
    });
    return hits;
  };
  const groups = NAV.map(g => ({ ...g, items: g.items.map(item => item.path === '/agent' ? { ...item, badge: alerts.filter(a => a.tone === 'bad' || a.tone === 'warn').length || undefined } : item) }));
  const ctx = { pc, invSummary, shop, push, name, alerts, health };
  const plansPage = shop.error ? <ErrorBox error={shop.error} onRetry={shop.reload} />
    : shop.data === undefined ? <Panel><SkeletonRows rows={3} /></Panel>
      : shop.data === null ? <Panel title={L('先开设店铺', 'Open your shop first')}><Notice>{L('开店后即可为本店套餐定价。', 'Open your shop before setting its plan prices.')} <a href="/agent/settings">{L('前往开店', 'Open shop settings')}</a></Notice></Panel>
        : <AgentPlansPage />;
  const pages: Record<string, ReactNode> = {
    '/agent': <Overview {...ctx} />, '/agent/inventory': <Inventory {...ctx} />, '/agent/stock': <NumberPurchasePage key={accountId} accountId={accountId} onDelivered={invSummary.reload} />,
    '/agent/messages': <Messages pcSession={pc.data} summary={summary} />, '/agent/connection': <ConnectionPage pc={pc} />, '/agent/push': <PushSetupPage />, '/agent/settings': <SettingsPage shop={shop} areas={summary?.areas ?? []} />, '/agent/plans': plansPage,
    '/agent/revenue': <RevenuePage />, '/agent/orders': <AgentOrdersPage />, '/agent/buyers': <BuyersPage shop={shop} />,
    '/agent/domains': <DomainsPage shop={shop} />, '/agent/payment': <ShopPaymentPage />,
  };
  const pcTotal = pc.data?.numberSummary?.total ?? pc.data?.numbers.length ?? 0;
  return <ConsoleShell area={L('代理工作台', 'Agent console')} brandHref="/agent" groups={groups} current={pages[path] ? path : ''} alerts={alerts} onRefresh={reload} search={search}
    user={{ name, sub: connection ? L(`服务账号 · ${connection.externalAccountId}`, `Service account · ${connection.externalAccountId}`) : L('服务账号', 'Service account') }} onLogout={() => void logout()}
    status={<div className="oc-status"><strong><i className="oc-status-dot" data-tone={health.tone} aria-hidden="true" />{health.label}</strong>
      <span>{L('最近同步 ·', 'Last sync ·')} {connection?.lastSyncedAt ? formatTime(connection.lastSyncedAt).slice(5) : '—'}</span><span>{pc.data ? L(`${pcTotal} 个号码来自号码服务`, `${pcTotal} numbers from the number service`) : L('正在读取连接…', 'Loading connection…')}</span></div>}>
    <div key={tick} style={{ display: 'contents' }}>{pages[path] ?? <Empty icon={AlertTriangle} title={L('页面不存在', 'Page not found')} action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent">{L('回到总览', 'Back to overview')}</a>} />}</div>
  </ConsoleShell>;
}

type Ctx = {
  pc: ReturnType<typeof useLoad<PcSession>>; invSummary: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.agentNumbersSummary>>>>;
  shop: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.agentShop>>>>;
  push: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.agentPcWebhook>>>>;
  name: string; alerts: AlertItem[]; health: ReturnType<typeof connectionHealth>;
};

// ---------------------------------------------------------------- 总览
function Overview({ pc, invSummary, shop, push, name, alerts, health }: Ctx) {
  useTitle(L('代理总览', 'Agent overview'));
  const hasShop = Boolean(shop.data);
  const plans = useLoad(signal => hasShop ? api.agentPlans(signal) : Promise.resolve(null), [hasShop]);
  const messages = useLoad(signal => api.pcMessages({ pageSize: 20 }, signal), []);
  const summary = invSummary.data?.summary;
  // Shown until every step is done; each row links to the page that completes it.
  const checklist = pc.data && push.data && shop.data !== undefined && summary ? [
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
  return <>
    <PageHead eyebrow={<>{todayLine()} · {shop.data ? shop.data.profile.name : shop.data === null ? L('尚未开店', 'No shop yet') : L('代理', 'Agent')}</>}
      title={greetingTitle(name)}
      lead={!summary ? L('正在汇总你的号码和短信…', 'Summarizing your numbers and messages…') : urgent ? L(<>有 <b>{urgent}</b> 项问题会影响收码，建议先处理。</>, <><b>{urgent}</b> issues are affecting your messages — handle them first.</>) : alerts.length ? L('没有紧急问题，下面有几项可以留意。', 'Nothing urgent, a few things worth a look below.') : L('一切正常，号码和短信都在按时同步。', 'All good — numbers and messages are syncing on time.')}
      actions={<><a className="ol-btn ol-btn-ghost ol-btn-md" href="/agent/messages"><MessageSquare size={15} aria-hidden="true" />{L('取码', 'Messages')}</a><PcBuyLink className="ol-btn ol-btn-primary ol-btn-md"><PackagePlus size={15} aria-hidden="true" />{L('获取号码', 'Get numbers')}</PcBuyLink></>} />
    {checklist && <SetupChecklist items={checklist} />}
    <div className="oc-kpis">
      <Kpi label={L('号码总数', 'Total numbers')} icon={Smartphone} value={summary ? total : undefined} href="/agent/inventory" side={summary && total ? <Ring value={sold / total * 100} tone="seal" label={L(`已售占比 ${Math.round(sold / total * 100)}%`, `${Math.round(sold / total * 100)}% sold`)} /> : undefined} foot={summary && <span>{L('已售占比 · 含保留期与锁定', 'Sold share · incl. grace and held')}</span>} />
      <Kpi label={L('在售号码', 'Available')} icon={CheckCircle2} tone="ok" value={summary ? count('AVAILABLE') : undefined} href="/agent/inventory?status=AVAILABLE" foot={summary && (count('LOCKED') ? <Pill tone="info">{count('LOCKED')} {L('个正被买家锁定', 'held by buyers')}</Pill> : <span>{L('官方站可选号码', 'Listed on the official site')}</span>)} />
      <Kpi label={L('已售号码', 'Sold')} icon={ShieldCheck} tone="seal" value={summary ? count('LEASED') : undefined} href="/agent/inventory?status=LEASED" foot={summary && (expiringSoon ? <Pill tone="warn">{expiringSoon} {L('个 3 天内到期', 'expiring within 3 days')}</Pill> : <span>{L('号主正在使用', 'In use by owners')}</span>)} />
      <Kpi label={L('近 7 天短信', 'SMS, last 7 days')} icon={MessageSquare} tone="info" value={daily.data ? week.reduce((s, r) => s + r.value, 0) : undefined} href="/agent/messages" side={<Sparkline values={week.map(r => r.value)} />} foot={msgs && <span>{L(`最近 ${msgs.length} 条里 ${codes} 条带验证码`, `${codes} of the latest ${msgs.length} have codes`)}</span>} />
    </div>
    <div className="oc-grid">
      <Panel span={7} title={L('待处理', 'Pending')} desc={L('按影响程度排序，点击直接定位', 'By impact — click to jump')}>{!summary ? <SkeletonRows /> :
        <AlertList items={alerts} empty={<><Seal chars="安" size={52} /><b>{L('没有需要处理的问题', 'Nothing to handle')}</b><span>{L('号码和连接都正常。新的问题会第一时间出现在这里。', 'Numbers and connection are fine. New issues will show up here right away.')}</span></>} />}</Panel>
      <Panel span={5} title={L('号码状态', 'Number status')} desc={L(`共 ${total} 个号码`, `${total} numbers`)} action={<a href="/agent/inventory">{L('查看', 'View')}</a>}>{!summary ? <SkeletonRows /> : <>
        <div className="oc-big"><b>{total ? Math.round(count('AVAILABLE') / total * 100) : 0}%</b><span>{L('在售比例', 'Available share')}</span></div>
        <StackBar rows={distribution} /><Legend rows={distribution} /></>}</Panel>
    </div>
    <div className="oc-grid">
      <Panel span={8} title={L('短信趋势', 'Message trend')} desc={L('按收到时间统计最近的短信', 'Recent messages by time received')} action={<Segmented label={L('时间范围', 'Time range')} value={range} onChange={setRange} options={[{ value: 7, label: L('7 天', '7 d') }, { value: 14, label: L('14 天', '14 d') }, { value: 30, label: L('30 天', '30 d') }]} />}>
        {daily.error && !daily.data ? <ErrorBox error={daily.error} onRetry={daily.reload} /> : !daily.data ? <SkeletonRows rows={5} /> : <>
          <div className="oc-chart-stats"><div><b>{trendTotal}</b><span>{L('条短信', 'messages')}</span></div><div><b>{(trendTotal / range).toFixed(1)}</b><span>{L('日均', 'per day')}</span></div><div><b>{health.label}</b><span>{L('连接', 'Connection')}</span></div></div>
          {trendTotal ? <Bars key={range} rows={trend} unit={L(' 条', ' SMS')} /> : <Empty icon={MessageSquare} title={L('这段时间没有短信', 'No messages in this period')} desc={L('号码收到短信后，趋势会显示在这里。', 'The trend appears once your numbers receive messages.')} />}</>}
      </Panel>
      <Panel span={4} title={L('区号分布', 'By area code')} desc={L('在售 / 全部', 'Available / total')} action={<PcBuyLink>{L('补货', 'Restock')}</PcBuyLink>}>{!summary ? <SkeletonRows /> : areas.length ? <div className="oc-rows">
        {areas.map(row => <div key={row.area} className="oc-row-bar"><span className="oc-num">{row.area}</span><Track value={row.total ? row.available / row.total * 100 : 0} tone={row.available ? 'ok' : 'warn'} /><b>{row.available}/{row.total}</b></div>)}
      </div> : <Empty icon={Smartphone} title={L('还没有号码', 'No numbers yet')} action={<PcBuyLink className="ol-btn ol-btn-ghost ol-btn-sm">{L('获取号码', 'Get numbers')}</PcBuyLink>} />}</Panel>
    </div>
    <div className="oc-grid">
      <Panel span={7} title={L('最新短信', 'Latest messages')} desc={L('自己连接下所有号码', 'All numbers on your connection')} action={<a href="/agent/messages">{L('全部短信', 'All messages')}</a>} pad={false}>
        {!msgs ? <div className="oc-panel-body"><SkeletonRows /></div> : msgs.length ? <div className="oc-feed">{msgs.slice(0, 5).map(m => <MessageRow key={m.id} m={m} ago={ago} />)}</div>
          : <Empty icon={MessageSquare} title={L('还没有短信', 'No messages yet')} />}</Panel>
      <Panel span={5} title={L('怎么补货', 'How to restock')} desc={L('通过号码服务购买号码，本站负责同步和售卖', 'Get numbers through the number service; this site syncs and sells them')}><BuySteps pc={pc} /></Panel>
    </div>
  </>;
}

function MessageRow({ m, ago, fresh }: { m: PcMessage; ago: (v: string) => string; fresh?: boolean }) {
  const numberSub = m.ownerPublicNo === undefined ? null : m.ownerPublicNo ? L(`号主 ${m.ownerPublicNo}`, `Owner ${m.ownerPublicNo}`) : L('未出租', 'Not rented');
  return <MessageLine sender={m.sender} body={m.body} code={m.verificationCode ?? null} receivedAt={m.receivedAt} ago={ago} fresh={fresh} labeled
    numberLabel={formatPhone(m.phoneNumber)} numberHref={`/agent/inventory?numberId=${m.numberId}`}
    numberSub={numberSub} />;
}

// ---------------------------------------------------------------- 号码库存
type InvFilter = OwnlineNumberStatus | 'SOON' | 'ISSUE' | '';
type InvSort = 'number' | 'expiry' | 'pc_expiry';
function agentUpstreamBadge(n: AgentNumber) {
  if (n.sourceMissing || n.upstreamHealth === 'MISSING') return <Pill tone="bad">{L('上游已丢失', 'Missing upstream')}</Pill>;
  if (n.upstreamHealth === 'CONFLICT') return <Pill tone="bad">{L('账号冲突', 'Account conflict')}</Pill>;
  if (n.upstreamHealth === 'OFFLINE' || (n.resourceStatus && n.resourceStatus !== 'ONLINE' && n.resourceStatus !== 'LOCAL')) return <Pill tone="bad">{L('上游离线', 'Offline upstream')}</Pill>;
  if (n.upstreamHealth === 'EXPIRED') return <Pill tone="warn">{L('上游过期', 'Expired upstream')}</Pill>;
  if (n.manualHold) return <Pill tone="warn">{L('平台锁定', 'Admin hold')}</Pill>;
  return null;
}
function Inventory({ invSummary, shop }: Ctx) {
  useTitle(L('号码库存', 'Inventory'));
  const statusParam = useQueryParam('status');
  const numberParam = useQueryParam('numberId');
  const searchParam = useQueryParam('search');
  const sortParam = useQueryParam('sort');
  const [filter, setFilter] = useState<InvFilter>((statusParam as InvFilter) || '');
  const [area, setArea] = useState('');
  const [term, setTerm] = useState(searchParam || '');
  const debouncedSearch = useDebounced(term.trim(), 300);
  const [sort, setSort] = useState<InvSort>(sortParam === 'expiry' || sortParam === 'pc_expiry' ? sortParam : 'number');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(numberParam);
  const [selectedCache, setSelectedCache] = useState<AgentNumber | null>(null);
  const [selectedMap, setSelectedMap] = useState<Map<string, AgentNumber>>(() => new Map());
  const [selectionLimitHit, setSelectionLimitHit] = useState(false);
  const [listingBusy, setListingBusy] = useState(false);
  const [listingError, setListingError] = useState<unknown>(null);
  const [listingNotice, setListingNotice] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => { setFilter((statusParam as InvFilter) || ''); }, [statusParam]);
  useEffect(() => { setSelected(numberParam); }, [numberParam]);
  useEffect(() => { setTerm(searchParam || ''); }, [searchParam]);
  useEffect(() => { setSort(sortParam === 'expiry' || sortParam === 'pc_expiry' ? sortParam : 'number'); }, [sortParam]);
  useEffect(() => { setPage(1); }, [filter, area, debouncedSearch, sort]);

  const syncTimersRef = useRef<number[]>([]);
  useEffect(() => () => { syncTimersRef.current.forEach(t => window.clearTimeout(t)); syncTimersRef.current = []; }, []);

  const invPage = useLoad(
    signal => api.agentNumbers({
      page,
      pageSize: 50,
      status: filter && filter !== 'ISSUE' ? filter : undefined,
      upstreamHealth: filter === 'ISSUE' ? 'ISSUE' : undefined,
      area: area || undefined,
      search: debouncedSearch || undefined,
      sort,
      numberId: numberParam || undefined,
    }, signal),
    [page, filter, area, debouncedSearch, sort, numberParam],
    30000,
  );

  const reloadInventory = () => { invPage.reload(); invSummary.reload(); };
  // The number list is refreshed from PC every few minutes; this asks the Worker to do it now and re-reads twice.
  const syncNow = async () => {
    setSyncing(true); setListingError(null); setListingNotice(null);
    syncTimersRef.current.forEach(t => window.clearTimeout(t));
    syncTimersRef.current = [];
    try {
      await api.agentSyncNumbers();
      setListingNotice(L('已请求同步，新号码会在几秒内出现。', 'Sync requested — new numbers will appear within a few seconds.'));
      syncTimersRef.current.push(window.setTimeout(reloadInventory, 5000), window.setTimeout(reloadInventory, 15000));
    } catch (error) { setListingError(error); }
    finally { syncTimersRef.current.push(window.setTimeout(() => setSyncing(false), 5000)); }
  };

  const items = invPage.data?.items ?? [];
  const summary = invPage.data?.summary ?? invSummary.data?.summary;
  const pagination = invPage.data?.pagination ?? { page, pageSize: 50, totalItems: items.length, totalPages: 1 };
  const pages = Math.max(1, pagination.totalPages);
  const current = Math.min(page, pages);
  useEffect(() => { if (invPage.data?.pagination && page > pages) setPage(pages); }, [invPage.data, page, pages]);

  const areas = (summary?.areas ?? []).filter(a => /^[2-9]\d{2}$/.test(a.area));
  const totalAll = summary?.total ?? pagination.totalItems;
  const chips = [
    { value: '' as InvFilter, label: L('全部', 'All'), count: totalAll },
    ...(Object.keys(STATUS) as OwnlineNumberStatus[])
      .map(s => ({ value: s as InvFilter, label: STATUS[s].label, tone: STATUS[s].tone, count: summary?.counts[s] ?? 0 }))
      .filter(c => c.count > 0 || filter === c.value),
    { value: 'SOON' as InvFilter, label: L('3 天内到期', 'Expiring in 3 days'), tone: 'bad' as Tone, count: summary?.expiringSoon ?? 0 },
    { value: 'ISSUE' as InvFilter, label: L('上游异常', 'Upstream issues'), tone: 'bad' as Tone },
  ];
  const detail = items.find(n => n.id === selected)
    ?? (invPage.data?.selectedNumber?.id === selected ? invPage.data.selectedNumber : undefined)
    ?? (selectedCache?.id === selected ? selectedCache : undefined);
  const select = (n: AgentNumber) => {
    setSelected(n.id);
    setSelectedCache(n);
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
    const additions = items.filter(number => !selectedMap.has(number.id));
    if (checked && selectedMap.size + additions.length > 500) setSelectionLimitHit(true);
    setSelectedMap(currentMap => {
      const next = new Map(currentMap);
      if (!checked) for (const number of items) next.delete(number.id);
      else for (const number of items) { if (next.size >= 500) break; next.set(number.id, number); }
      return next;
    });
  };
  const selectedNumbers = [...selectedMap.values()];
  const listable = selectedNumbers.filter(number => number.status === 'AVAILABLE' && !number.listed);
  const unlistable = selectedNumbers.filter(number => number.listed);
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
    finally { reloadInventory(); setListingBusy(false); }
  };
  // One click for the whole inventory: the server lists every sellable number, so nothing needs selecting.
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
    finally { reloadInventory(); setListingBusy(false); }
  };
  return <>
    {confirmAll && <Modal title={L('上架全部可售号码', 'List all sellable numbers')} onClose={() => setConfirmAll(false)}
      footer={<><Button variant="ghost" onClick={() => setConfirmAll(false)}>{L('取消', 'Cancel')}</Button><Button disabled={listingBusy} onClick={() => void listAll()}>{L('确认全部上架', 'List all')}</Button></>}>
      <p>{L(`会把库存里所有能卖、还没上架的号码一次上架（目前约 ${unlistedAvailable} 个）。已售、卖过、过期、离线或冷却中的号码不会上架。之后可以随时勾选下架。`, `Every sellable number not yet listed (about ${unlistedAvailable} now) will be listed at once. Sold, previously sold, expired, offline or cooling-down numbers are skipped. You can unlist any of them later.`)}</p>
    </Modal>}
    <PageHead eyebrow={L('资源', 'Resources')} title={L('号码库存', 'Inventory')} lead={L('号码来自你授权的号码服务连接。只有可用号码可以上架，资源状态和上架状态分别显示；已售号码显示号主的到期时间。', 'Numbers come from your authorized number service connection. Only available numbers can be listed; resource and listing status are separate, and sold numbers show the owner\'s expiry.')}
      actions={<><Button variant="ghost" disabled={syncing} title={L('马上从号码服务拉取号码列表，适合刚在 PC 上买完号时使用', 'Pull the number list from the number service now — handy right after buying numbers on PC')} onClick={() => void syncNow()}><RefreshCw size={15} aria-hidden="true" />{syncing ? L('同步中…', 'Syncing…') : L('从号码服务同步', 'Sync from number service')}</Button>
        <Button variant="ghost" disabled={!items.length} onClick={() => exportCsv(`ownline-numbers-p${current}.csv`, [[L('号码', 'Number'), L('区号', 'Area code'), L('资源状态', 'Resource status'), L('上架状态', 'Listing'), L('号主', 'Owner'), L('已售到期', 'Owner expiry')], ...items.map(n => [n.number, n.area, statusLabel(n), n.listed ? L('在售', 'Listed') : L('已下架', 'Unlisted'), n.ownerPublicNo ?? '', n.leaseExpiresAt ?? ''])])}><Download size={15} aria-hidden="true" />{L('导出本页', 'Export page')}</Button>
        <Button variant="ghost" disabled={shop.data?.status !== 'ACTIVE' || listingBusy || !unlistedAvailable} title={L('不用勾选，一次上架全部可售号码', 'List every sellable number at once, no selection needed')} onClick={() => setConfirmAll(true)}><Store size={15} aria-hidden="true" />{L(`一键上架全部（${unlistedAvailable}）`, `List all (${unlistedAvailable})`)}</Button>
        <PcBuyLink className="ol-btn ol-btn-primary ol-btn-md"><PackagePlus size={15} aria-hidden="true" />{L('获取号码', 'Get numbers')}</PcBuyLink></>} />
    <div className="oc-split">
      <section className="oc-panel">
        <div className="oc-toolbar">
          <Chips label={L('按状态筛选', 'Filter by status')} items={chips} value={filter} onChange={setFilter} />
          <span className="oc-grow" />
          {(areas.length > 1 || area) && <select className="oc-select" aria-label={L('区号', 'Area code')} value={area} onChange={event => setArea(event.target.value)}><option value="">{L('全部区号', 'All area codes')}</option>{areas.map(a => <option key={a.area} value={a.area}>{a.area} ({a.total})</option>)}</select>}
          <select className="oc-select" aria-label={L('排序', 'Sort')} value={sort} onChange={event => setSort(event.target.value as InvSort)}><option value="number">{L('按号码', 'By number')}</option><option value="expiry">{L('按到期时间', 'By expiry')}</option><option value="pc_expiry">{L('按 PinClode 到期', 'By PinClode expiry')}</option></select>
          <SearchField value={term} onChange={setTerm} placeholder={L('搜索号码或号主', 'Search numbers or owner')} />
        </div>
        <div className="ol-row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap', padding: '0 14px 12px' }}>
          <span className="ol-muted">{L(`${selectedMap.size} 个已选（最多 500）`, `${selectedMap.size} selected (max 500)`)}{selectedNumbers.some(number => number.status !== 'AVAILABLE') ? L(' · 只有后端标记为可用的号码可以上架。', ' · Only numbers the server marks available can be listed.') : ''}</span>
          <Button size="sm" disabled={shop.data?.status !== 'ACTIVE' || listingBusy || !listable.length} onClick={() => void changeListing(true)}>{L('上架选中', 'List selected')}</Button>
          <Button size="sm" variant="ghost" disabled={shop.data?.status !== 'ACTIVE' || listingBusy || !unlistable.length} onClick={() => void changeListing(false)}>{L('下架选中', 'Unlist selected')}</Button>
          <Button size="sm" variant="quiet" disabled={listingBusy || !selectedMap.size} onClick={() => { setSelectedMap(new Map()); setSelectionLimitHit(false); }}>{L('清除选择', 'Clear selection')}</Button>
        </div>
        {shop.error ? <div className="oc-panel-body"><ErrorBox error={shop.error} onRetry={shop.reload} /></div> : shop.data === null ? <div className="oc-panel-body"><Notice>{L('先开店后即可上架号码。', 'Open your shop before listing numbers.')} <a href="/agent/settings">{L('前往开店', 'Open shop settings')}</a></Notice></div> : null}
        {selectionLimitHit && <div className="oc-panel-body"><Notice tone="warn">{L('每次最多选择 500 个号码。', 'You can select up to 500 numbers at a time.')}</Notice></div>}
        {Boolean(listingError) && <div className="oc-panel-body"><ErrorBox error={listingError} /></div>}{listingNotice && <div className="oc-panel-body"><Notice tone="good">{listingNotice}</Notice></div>}
        {invPage.error ? <div className="oc-panel-body"><ErrorBox error={invPage.error} onRetry={invPage.reload} /></div> : !invPage.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> :
          items.length ? <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th><input type="checkbox" aria-label={L('全选当前页', 'Select current page')} checked={items.length > 0 && items.every(number => selectedMap.has(number.id))} onClick={event => event.stopPropagation()} onChange={event => togglePage(event.target.checked)} /></th><th>{L('号码', 'Number')}</th><th>{L('资源状态', 'Resource status')}</th><th>{L('上架状态', 'Listing')}</th><th>{L('已售到期', 'Owner expiry')}</th><th /></tr></thead>
            <tbody>{items.map(n => {
              const renewBy = pcRenewDue(n);
              return <tr key={n.id} data-clickable tabIndex={0} aria-selected={selected === n.id} onClick={() => select(n)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(n); } }}>
                <td onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}><input type="checkbox" aria-label={L(`选择号码 ${formatPhone(n.number)}`, `Select number ${formatPhone(n.number)}`)} checked={selectedMap.has(n.id)} onChange={event => toggleNumber(n, event.target.checked)} /></td>
                <td><span className="oc-num">{formatPhone(n.number)}</span><span className="oc-cell-sub">{L('区号', 'Area code')} {n.area ?? '—'}</span></td>
                <td><div className="ol-row" style={{ gap: 6, flexWrap: 'wrap' }}><Dot tone={STATUS[n.status].tone}>{statusLabel(n)}</Dot>{agentUpstreamBadge(n)}</div></td>
                <td><Pill tone={n.listed ? 'ok' : 'mute'}>{n.listed ? L('在售', 'Listed') : L('已下架', 'Unlisted')}</Pill></td>
                <td>{n.leaseExpiresAt ? <>{n.ownerPublicNo && <span className="oc-cell-sub" style={{ marginTop: 0, marginBottom: 4 }}>{n.ownerPublicNo}</span>}<ExpiryTag at={n.leaseExpiresAt} />{renewBy && <div style={{ marginTop: 4 }} title={L(`号主租到 ${formatTime(n.leaseExpiresAt)}，号码在 PinClode 付费到 ${formatTime(renewBy.at)}`, `Owner rents until ${formatTime(n.leaseExpiresAt)}; PinClode is paid until ${formatTime(renewBy.at)}`)}><Pill tone={renewBy.days <= 3 ? 'bad' : 'warn'}>{renewBy.days <= 0 ? L('PinClode 已到期，请尽快续费', 'PinClode expired — renew now') : L(`${renewBy.days} 天内去 PinClode 续费`, `Renew on PinClode within ${renewBy.days} d`)}</Pill></div>}</> : <span className="ol-muted">—</span>}</td>
                <td style={{ textAlign: 'right' }}><a className="ol-btn ol-btn-quiet ol-btn-sm" href={`/agent/messages?numberId=${n.id}`} onClick={event => event.stopPropagation()}>{L('看码', 'Messages')}</a></td>
              </tr>;
            })}</tbody></table></div>
            : <Empty icon={Smartphone} title={totalAll ? L('没有匹配的号码', 'No matching numbers') : L('还没有号码', 'No numbers yet')} desc={totalAll ? L('换个筛选条件，或清空搜索。', 'Try another filter or clear the search.') : L('通过号码服务购买号码后，等一次同步就会出现在这里。', 'Get numbers through the number service; they appear here after one sync.')}
              action={totalAll ? <Button size="sm" variant="ghost" onClick={() => { setFilter(''); setArea(''); setTerm(''); }}>{L('清除筛选', 'Clear filters')}</Button> : <PcBuyLink className="ol-btn ol-btn-ghost ol-btn-sm">{L('获取号码', 'Get numbers')}</PcBuyLink>} />}
        <Pager page={current} pages={pages} total={pagination.totalItems} unit={L('个号码', 'numbers')} onPage={setPage} />
      </section>
      <aside id="oc-number-detail" className="oc-panel oc-sticky">{detail ? <NumberDetail key={detail.id} n={detail} pcExpires={detail.pcExpiresAt} />
        : <Empty icon={Smartphone} title={L('选择一个号码', 'Select a number')} desc={L('查看号码状态、到期时间和最近收到的短信。', 'See its status, expiry and recent messages.')} />}</aside>
    </div>
  </>;
}

function ExpiryTag({ at }: { at: string }) {
  const days = Math.ceil((new Date(at).getTime() - Date.now()) / DAY);
  return <span title={formatTime(at)}>{days <= 0 ? <Pill tone="warn">{L('已到期', 'Expired')}</Pill> : days <= 3 ? <Pill tone="bad">{L('剩', '')} {days} {L('天', 'd left')}</Pill> : <span className="oc-mono" style={{ fontSize: 13 }}>{formatTime(at).slice(0, 10)} {L('· 剩', '·')} {days} {L('天', 'd left')}</span>}</span>;
}

/**
 * A sold number whose owner's lease runs past the PinClode paid-until date. Under PC-aligned terms this is expected
 * whenever a buyer adds a regular plan or renews; the shop renews on PinClode before that date.
 */
function pcRenewDue(n: AgentNumber): { at: string; days: number } | null {
  if (n.status !== 'LEASED' || !n.leaseExpiresAt || !n.pcExpiresAt) return null;
  const lease = new Date(n.leaseExpiresAt).getTime(), pc = new Date(n.pcExpiresAt).getTime();
  if (lease <= Date.now() || lease <= pc) return null;
  return { at: n.pcExpiresAt, days: Math.ceil((pc - Date.now()) / DAY) };
}

function NumberDetail({ n, pcExpires }: { n: AgentNumber; pcExpires: string | null }) {
  const renewBy = pcRenewDue(n);
  const id = n.id;
  const recent = useLoad(signal => api.pcMessages({ numberId: id }, signal), [id], 20000);
  const recentMessages = recent.data?.items ?? [];
  const ago = useAgo();
  const s = STATUS[n.status];
  return <>
    <header className="oc-detail-head"><span className="oc-eyebrow">{L('区号', 'Area code')} {n.area ?? '—'} {L('· 号码详情', '· Number details')}</span><span className="oc-num">{formatPhone(n.number)}</span>
      <div className="ol-row" style={{ marginTop: 10, flexWrap: 'wrap', gap: 6 }}><Dot tone={s.tone}>{s.label}</Dot>{agentUpstreamBadge(n)}{n.leaseExpiresAt && <ExpiryTag at={n.leaseExpiresAt} />}</div></header>
    <div className="oc-panel-body">
      {(n.sourceMissing || (n.upstreamHealth && n.upstreamHealth !== 'HEALTHY')) && <Notice tone="bad">{L('上游号码服务报告此号码异常（已丢失、离线、过期或存在跨账号冲突）。续费与重新上架已被拦截，请尽快在 PinClode 核查或联系平台管理员处理。', 'Upstream service reports a drift issue (missing, offline, expired, or account conflict). Renewals and relisting are blocked — inspect on PinClode or contact platform admin.')}</Notice>}
      {n.manualHold && <Notice tone="warn">{L('平台管理员已对该号码启用紧急锁定，暂不可售。', 'Platform admin placed a manual hold on this number.')}</Notice>}
      {n.status === 'LEASED' && <Notice tone="info">{L('号码已售出，号主租期内收到的短信只投给号主。你仍可以在这里看到自己连接上的短信。', 'This number is sold; messages during the owner\'s term go only to them. You can still see your connection\'s messages here.')}</Notice>}
      {n.status === 'UNAVAILABLE' && n.unavailableReason && <Notice tone="bad">{UNAVAILABLE[n.unavailableReason].hint}</Notice>}
      {n.status === 'PENDING' && <Notice tone="warn">{L('号码过了保留期，正在等待管理员满冷却期后重新上架，期间不会再卖。', 'Past its grace period; waiting for an admin to relist after the cooldown. Not sold meanwhile.')}</Notice>}
      {renewBy && <Notice tone={renewBy.days <= 3 ? 'bad' : 'warn'}>{L(`号主租到 ${formatTime(n.leaseExpiresAt!).slice(0, 10)}，号码在 PinClode 只付费到 ${formatTime(renewBy.at).slice(0, 10)}。请在这之前到 PinClode 续费，否则号主会提前收不到短信。`, `The owner rents until ${formatTime(n.leaseExpiresAt!).slice(0, 10)}, but PinClode is only paid until ${formatTime(renewBy.at).slice(0, 10)}. Renew on PinClode before then, or the owner stops receiving SMS early.`)} <a href="/agent/revenue">{L('查看待续费清单', 'See renewal list')}</a></Notice>}
      <dl className="oc-facts" style={{ marginTop: 14 }}>
        <dt>{L('状态', 'Status')}</dt><dd>{statusLabel(n)}</dd>
        <dt>{L('号主', 'Owner')}</dt><dd>{n.ownerPublicNo ?? '—'}</dd>
        <dt>{L('号主到期', 'Owner expiry')}</dt><dd>{n.leaseExpiresAt ? formatTime(n.leaseExpiresAt) : '—'}</dd>
        <dt>{L('PinClode 付费到', 'PinClode paid until')}</dt><dd>{pcExpires ? formatTime(pcExpires) : L('服务未提供', 'Not provided by the service')}</dd>
      </dl>
      <div className="ol-row" style={{ marginTop: 16 }}><a className="ol-btn ol-btn-primary ol-btn-sm" href={`/agent/messages?numberId=${id}`}><MessageSquare size={14} aria-hidden="true" />{L('去取码', 'View messages')}</a></div>
      <p className="oc-section-label">{L('最近短信', 'Recent messages')}</p>
      {!recent.data ? <SkeletonRows rows={3} /> : recentMessages.length ? <div className="oc-rows">{recentMessages.slice(0, 4).map(m => <div key={m.id} className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <span style={{ minWidth: 0, flex: 1 }}><span className="ol-muted" style={{ fontSize: 12 }} title={m.sender}>{senderText(m.sender, m.body)} · {ago(m.receivedAt)}</span><span style={{ display: 'block', fontSize: 13, overflowWrap: 'anywhere' }}>{m.body ? <>{m.body.slice(0, 60)}{m.body.length > 60 ? '…' : ''}</> : emptyBodyText(m.receivedAt)}</span></span>
        {m.verificationCode && <CodePill code={m.verificationCode} />}</div>)}</div> : <p className="ol-muted" style={{ fontSize: 13 }}>{L('还没有短信', 'No messages yet')}</p>}
    </div>
  </>;
}

// ---------------------------------------------------------------- 获取号码
/** Goes to 获取号码, where numbers are bought from the number service without leaving the workbench. */
function PcBuyLink({ className, children }: { className?: string; children: ReactNode }) {
  return <a className={className} href="/agent/stock">{children}</a>;
}

function BuySteps({ pc }: { pc: Ctx['pc'] }) {
  const synced = pc.data?.connection?.lastSyncedAt;
  return <ol className="ob-steps" style={{ gridTemplateColumns: '1fr' }}>
    <li><Seal chars="买" size={40} /><b>{L('在「获取号码」一键下单', 'Order under Get numbers')}</b><p>{L('号码服务负责写卡和托管，费用直接从你的号码服务账户扣，本站不代收。', 'The number service writes the cards and hosts them, charging your number service account directly; this site collects nothing.')}</p></li>
    <li><Seal chars="同" size={40} tone="hollow" /><b>{L('自动同步', 'Automatic sync')}</b><p>{L('号码交付后自动同步进号码库存；在号码服务里另外买的号码也会定时同步进来。', 'Delivered numbers sync into your inventory automatically; numbers bought on the number service directly also sync regularly.')}{synced ? L(`最近一次同步：${formatTime(synced)}。`, `Last sync: ${formatTime(synced)}.`) : ''}</p></li>
    <li><Seal chars="售" size={40} tone="hollow" /><b>{L('上架售卖', 'Listed for sale')}</b><p>{L('在线且有效期足够的号码同步进库存后，可在「号码库存」手动上架售卖（开启自动补池时由系统自动补上架）；买家下单后你可以随时看码。', 'Once online numbers with enough validity sync into inventory, list them from Inventory (or let auto-refill manage stock); after a buyer orders you can still view messages.')}</p></li>
  </ol>;
}

// ---------------------------------------------------------------- 短信取码
function Messages({ pcSession, summary }: { pcSession: PcSession | undefined; summary: AgentNumbersSummary | undefined }) {
  useTitle(L('短信取码', 'Messages'));
  const numberParam = useQueryParam('numberId');
  const searchParam = useQueryParam('search');
  const [numberId, setNumberId] = useState(numberParam);
  const [selectedNumberMeta, setSelectedNumberMeta] = useState<AgentNumber | null>(null);
  const [page, setPage] = useState(1);
  const [term, setTerm] = useState(searchParam || '');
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

  useEffect(() => { setNumberId(numberParam); }, [numberParam]);
  useEffect(() => { setTerm(searchParam || ''); }, [searchParam]);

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
    <PageHead eyebrow={L('工具', 'Tools')} title={L('短信取码', 'Messages')} lead={L('自己连接下的号码收到的短信。等待新验证码时页面会加快刷新；本站只收不发。', 'Messages received by numbers on your connection. Refresh speeds up while waiting for a code. Receive-only.')}
      actions={<Button variant={waiting ? 'ghost' : 'primary'} onClick={() => void toggleWait()}><Radio size={15} aria-hidden="true" />{waiting ? L(`停止等待 · ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`, `Stop waiting · ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`) : L('等待新验证码', 'Wait for a code')}</Button>} />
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
          : <Empty icon={MessageSquare} title={hasFilter ? L('没有匹配的短信', 'No matching messages') : soldOnly ? L('已售号码还没有短信', 'No messages on sold numbers') : L('还没有短信', 'No messages yet')} desc={hasFilter ? L('换个关键词、取消“只看验证码”或清除号码筛选。', 'Try another keyword, turn off "Codes only", or clear the number filter.') : soldOnly ? L('当前已售出的号码还没有收到短信，或可以取消"只看已售号码"查看全部短信。', 'Sold numbers have not received messages yet — or turn off "Sold numbers only" to see all messages.') : L('号码收到短信后会出现在这里，可以点上方"等待新验证码"。', 'Messages appear here once received — or tap "Wait for a code" above.')} />}
      <Pager page={current} pages={pages} total={totalItems} unit={L('条短信', 'messages')} onPage={setPage} />
    </section>
  </>;
}

// ---------------------------------------------------------------- PC 连接
function ConnectionPage({ pc }: { pc: Ctx['pc'] }) {
  useTitle(L('服务连接', 'Service connection'));
  const [error, setError] = useState<unknown>(null);
  const [capBusy, setCapBusy] = useState(false);
  const [capNotice, setCapNotice] = useState<string | null>(null);
  const ago = useAgo();
  const reauthorize = async () => { try { window.location.assign((await api.pcAuthStart('REAUTHORIZE')).authorizeUrl); } catch (failure) { setError(failure); } };
  const connection = pc.data?.connection;
  const health = connectionHealth(connection);
  const syncedTotal = pc.data?.numberSummary?.total ?? pc.data?.numbers.length ?? 0;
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
    <PageHead eyebrow={L('工具', 'Tools')} title={L('服务连接', 'Service connection')} lead={L('本站使用你对号码服务的授权读取号码和短信。连接只接收信息，不会使用你的号码发送短信。', 'This site uses your number service authorization to read numbers and messages. It only receives data and never sends messages from your numbers.')}
      actions={<Button variant="ghost" onClick={() => void reauthorize()}><KeyRound size={15} aria-hidden="true" />{L('重新授权', 'Re-authorize')}</Button>} />
    {error ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(error)}</Notice></div> : null}
    {capNotice ? <div style={{ marginBottom: 14 }}><Notice tone="good">{capNotice}</Notice></div> : null}
    {pc.error ? <ErrorBox error={pc.error} onRetry={pc.reload} /> : !pc.data ? <Panel><SkeletonRows rows={5} /></Panel> : !connection ? <Panel><Empty icon={Cable} title={L('还没有连接', 'Not connected yet')} desc={L('授权号码服务后，号码和短信会自动同步到这里。', 'Authorize the number service to sync your numbers and messages here.')} action={<Button onClick={() => void reauthorize()}>{L('授权号码服务', 'Authorize number service')}</Button>} /></Panel> : <>
      <div className="oc-grid">
        <Panel span={7}><div className="oc-conn" data-tone={health.tone}>
          <div className="oc-conn-seal"><b>{health.seal}</b></div>
          <div><h2>{health.label}</h2><p>{health.tone === 'ok' ? L('号码和短信正在按时同步。', 'Numbers and messages are syncing on time.') : health.tone === 'warn' ? L('同步没有按时完成，数据可能不是最新。', 'Sync is late; data may be out of date.') : L('授权已失效，请重新授权号码服务。', 'Authorization expired — please re-authorize the number service.')}</p>
            <div className="ol-row" style={{ marginTop: 12, flexWrap: 'wrap', gap: 8 }}>
              <Pill tone="mute">{L('账号', 'Account')} {connection.externalAccountId}</Pill>
              <Pill tone={leaseEnabled ? 'ok' : 'warn'}>{leaseEnabled ? L('整号收码已开启', 'Whole-number receiving on') : L('整号收码未开启', 'Whole-number receiving off')}</Pill>
              <Button size="sm" variant={leaseEnabled ? 'ghost' : 'primary'} disabled={capBusy || (!leaseEnabled && !leaseGranted)}
                title={!leaseEnabled && !leaseGranted ? L('当前授权未包含整号收码权限，请先重新授权', 'Current authorization does not include NUMBER_LEASE; re-authorize first') : undefined}
                onClick={() => void toggleLeaseCapability()}>
                {capBusy ? L('保存中…', 'Saving…') : leaseEnabled ? L('关闭整号收码', 'Disable receiving') : L('开启整号收码', 'Enable receiving')}
              </Button>
            </div>
            {connection.problem && <div style={{ marginTop: 12 }}><Notice tone={PROBLEM_TEXT[connection.problem]?.tone ?? 'warn'}>{PROBLEM_TEXT[connection.problem]?.text ?? L('同步时遇到问题，系统会自动重试。', 'Sync hit a problem; it will retry automatically.')}
              {PROBLEM_TEXT[connection.problem]?.href && <> <a href={PROBLEM_TEXT[connection.problem]!.href}>{PROBLEM_TEXT[connection.problem]!.link}</a></>}
              <small className="oc-mono ol-muted" style={{ marginLeft: 8 }}>{connection.problem}</small></Notice></div>}</div>
          <div className="oc-conn-stats">
            <div><b>{syncedTotal}</b><span>{L('同步到的号码', 'Synced numbers')}</span></div>
            <div><b>{ago(connection.lastSyncedAt)}</b><span>{L('上次同步', 'Last sync')}</span></div>
            <div><b>{connection.refreshExpiresAt ? Math.max(0, Math.ceil((new Date(connection.refreshExpiresAt).getTime() - Date.now()) / DAY)) : '—'}<small style={{ fontSize: 14, marginLeft: 4, color: 'var(--ol-muted)' }}>{L('天', 'd left')}</small></b><span>{L('授权剩余', 'Authorization left')}</span></div>
            <div><b>{withoutExpiry}</b><span>{L('缺少有效期', 'Missing expiry')}</span></div>
          </div>
        </div></Panel>
        <Panel span={5} title={L('同步时间线', 'Sync timeline')}><dl className="oc-facts">
          <dt>{L('上次同步', 'Last sync')}</dt><dd title={formatTime(connection.lastSyncedAt)}>{ago(connection.lastSyncedAt)}</dd>
          <dt>{L('下次同步', 'Next sync')}</dt><dd title={formatTime(connection.nextPollAt)}>{connection.nextPollAt ? ago(connection.nextPollAt) : '—'}</dd>
          <dt>{L('访问令牌', 'Access token')}</dt><dd title={formatTime(connection.accessExpiresAt)}>{connection.accessExpiresAt ? L(`${ago(connection.accessExpiresAt)}到期`, `expires ${ago(connection.accessExpiresAt)}`) : '—'}</dd>
          <dt>{L('授权有效至', 'Authorized until')}</dt><dd>{formatTime(connection.refreshExpiresAt)}</dd>
          <dt>{L('同步暂停', 'Sync paused')}</dt><dd>{connection.pollingPausedAt ? formatTime(connection.pollingPausedAt) : L('否', 'No')}</dd>
          <dt>{L('号码数', 'Numbers')}</dt><dd>{syncedTotal}</dd>
        </dl></Panel>
      </div>
      <Panel title={L('说明', 'Notes')}><div className="oc-rows" style={{ fontSize: 14, color: 'var(--ol-ink-2)' }}>
        <span>{L('· 授权只用于读取号码列表和收到的短信，本站没有发送短信的入口。', '· Authorization is only used to read your numbers and received messages; there\'s no way to send SMS here.')}</span>
        <span>{L('· 号码服务中的号码到期或被移除后，会在下一次同步时从库存里消失。', '· Numbers that expire or are removed from the number service disappear from inventory on the next sync.')}</span>
        <span>{L('· 授权失效时，已售号码的号主暂时收不到新短信，请尽快重新授权。', '· If authorization lapses, owners of sold numbers stop receiving messages — re-authorize quickly.')}</span>
      </div></Panel>
    </>}
  </>;
}


// ---------------------------------------------------------------- 登录
function AgentLogin({ signedIn, admin }: { signedIn: boolean; admin: boolean }) {
  useTitle(L('代理登录', 'Agent sign-in'));
  const [error, setError] = useState<unknown>(null);
  const start = async () => {
    setError(null);
    try { window.location.assign((await api.pcAuthStart('AGENT_LOGIN')).authorizeUrl); } catch (failure) { setError(failure); }
  };
  return <div className="ol-app"><main className="ol-main ol-narrow" style={{ paddingTop: 'clamp(40px, 10vh, 110px)' }}>
    <div className="ol-card" style={{ padding: 'clamp(24px, 5vw, 44px)' }}>
      <div className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div><span className="oc-eyebrow">{L('OwnLine · 代理', 'OwnLine · Agents')}</span>
          <h1 style={{ fontSize: 'clamp(30px, 5vw, 44px)', marginTop: 8 }}>{L('代理工作台', 'Agent console')}</h1></div>
        <Seal chars={L('代理', 'Agent')} size={64} stamp />
      </div>
      <p className="ol-muted" style={{ marginTop: 14 }}>{L('代理使用号码服务账号登录，只能查看自己授权连接下的号码和短信。', 'Agents sign in with a number service account and only see numbers and messages from their own connection.')}{admin ? L('当前登录的是管理员账号，管理员请使用管理后台。', 'You\'re signed in as an admin — please use the admin console.') : signedIn ? L('当前登录的不是代理账号。', 'The current account isn\'t an agent account.') : ''}</p>
      <ol style={{ margin: '22px 0 0', paddingLeft: 20, display: 'grid', gap: 6, color: 'var(--ol-ink-2)' }}><li>{L('前往号码服务登录', 'Sign in to the number service')}</li><li>{L('确认授权', 'Approve access')}</li><li>{L('自动回到代理工作台', 'Return to the agent console automatically')}</li></ol>
      {error ? <div style={{ marginTop: 14 }}><Notice tone="bad">{errorText(error)}</Notice></div> : null}
      <div className="ol-row" style={{ marginTop: 22 }}>{admin ? <a className="ol-btn ol-btn-primary ol-btn-lg" href="/admin">{L('进入管理后台', 'Go to admin')}</a> : null}<Button size="lg" variant={admin ? 'ghost' : undefined} onClick={() => void start()}>{admin ? L('换代理账号登录', 'Sign in as an agent') : L('使用号码服务登录', 'Sign in to number service')}</Button><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/">{L('返回首页', 'Back to home')}</a></div>
    </div>
  </main></div>;
}

