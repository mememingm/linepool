import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle, Cable, CalendarClock, CheckCircle2, Clock3, Coins, Download, KeyRound, LayoutDashboard, MessageSquare, PackagePlus, PauseCircle, Radio,
  RefreshCw, ShieldCheck, Smartphone, Store, TimerReset, XCircle,
} from 'lucide-react';
import type { PcSession } from '@linepool/contracts';
import type { OwnlineNumberStatus, OwnlineShopProfileInput } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { logout, useSession } from '../session';
import { Button, ErrorBox, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import { ConsoleLoading, ConsoleShell, type NavGroup, type PaletteHit } from '../console/Shell';
import {
  AlertList, Bars, Chips, CodePill, Dot, Empty, Kpi, Legend, PageHead, Pager, Panel, Pill, Ring, SearchField, Segmented, SkeletonRows, Sparkline, StackBar, Track,
  exportCsv, greeting, todayLine, useAgo, useDaily, usePaged, useQueryParam, type AlertItem, type StackRow, type Tone,
} from '../console/kit';
import '../buyer/buyer.css';
import { AgentPlansPage } from './AgentPlans';
import { L } from '../i18n';

type AgentNumber = Awaited<ReturnType<typeof api.agentNumbers>>[number];
/** PC back office where agents buy numbers; numbers bought there arrive here on the next sync. Override with VITE_OWNLINE_PC_URL. */
const PC_URL: string = (import.meta.env.VITE_OWNLINE_PC_URL as string | undefined)?.trim() || 'https://pinclode.net/';
type Connection = NonNullable<PcSession['connection']>;

const NAV: NavGroup[] = [
  { label: L('经营', 'Business'), items: [
    { path: '/agent', label: L('总览', 'Overview'), icon: LayoutDashboard, desc: L('今天的号码、短信和待处理问题', 'Today\'s numbers, messages and issues') },
    { path: '/agent/inventory', label: L('号码库存', 'Inventory'), icon: Smartphone, desc: L('号码服务连接中的号码', 'Numbers on your number service connection') },
    { path: '/agent/stock', label: L('获取号码', 'Get numbers'), icon: PackagePlus, desc: L('通过号码服务购买号码，自动同步进库存', 'Get numbers through the number service; they sync into your inventory') },
  ] },
  { label: L('工具', 'Tools'), items: [
    { path: '/agent/messages', label: L('短信取码', 'Messages'), icon: MessageSquare, desc: L('查看号码收到的短信和验证码', 'Messages and codes your numbers receive') },
    { path: '/agent/connection', label: L('服务连接', 'Service connection'), icon: Cable, desc: L('授权状态与数据同步', 'Authorization and data sync') },
  ] },
  { label: L('店铺', 'Shop'), items: [
    { path: '/agent/plans', label: L('套餐定价', 'Plan pricing'), icon: Coins, desc: L('设置租用套餐和保号价格', 'Set rental and number hold prices') },
    { path: '/agent/settings', label: L('店铺与设置', 'Shop & settings'), icon: Store, desc: L('白标店铺资料和主题', 'White-label shop profile and theme') },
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
const soon = (n: AgentNumber) => n.status === 'LEASED' && !!n.leaseExpiresAt && new Date(n.leaseExpiresAt).getTime() - Date.now() < 3 * DAY;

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
  return <AgentConsole path={path} name={session.user.displayName} />;
}

function AgentConsole({ path, name }: { path: string; name: string }) {
  const pc = useLoad(signal => api.pcSession(signal), [], 30000);
  const numbers = useLoad(signal => api.agentNumbers(signal), [], 30000);
  const shop = useLoad(signal => api.agentShop(signal), []);
  const messages = useLoad(signal => api.pcMessages(undefined, signal), [], 20000);
  const connection = pc.data?.connection;
  const health = connectionHealth(connection);
  const list = numbers.data ?? [];
  const reload = () => { pc.reload(); numbers.reload(); shop.reload(); messages.reload(); };

  const alerts: AlertItem[] = [];
  if (pc.data && health.tone !== 'ok') alerts.push({ key: 'conn', tone: health.tone, icon: health.tone === 'bad' ? XCircle : PauseCircle, title: health.label, desc: health.tone === 'bad' ? L('号码和短信暂时无法同步，请重新授权号码服务', 'Numbers and messages can\'t sync — please re-authorize the number service') : L('同步没有按时完成，号码和短信可能不是最新', 'Sync is late; numbers and messages may be out of date'), href: '/agent/connection' });
  const pending = list.filter(n => n.status === 'PENDING').length;
  if (pending) alerts.push({ key: 'pending', tone: 'warn', icon: TimerReset, title: L('号码待处理', 'Numbers pending'), desc: L('过了保留期，等待管理员满冷却期后重新上架', 'Past grace; waiting for an admin to relist after the cooldown'), count: pending, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=PENDING' });
  const ending = list.filter(soon).length;
  if (ending) alerts.push({ key: 'soon', tone: 'warn', icon: CalendarClock, title: L('已售号码 3 天内到期', 'Sold numbers expiring within 3 days'), desc: L('到期后号主进入默认 7 天保留期', 'After expiry the owner enters the default 7-day retention period'), count: ending, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=SOON' });
  const held = list.filter(n => n.status === 'HELD').length;
  if (held) alerts.push({ key: 'held', tone: 'info', icon: Clock3, title: L('号码在保留期', 'Numbers in grace period'), desc: L('号主仍可续费，期间不会再卖', 'The owner can still renew; not resold meanwhile'), count: held, unit: L('个号码', 'numbers'), href: '/agent/inventory?status=HELD' });
  if (shop.data === null) alerts.push({ key: 'shop', tone: 'mute', icon: Store, title: L('还没有店铺', 'No shop yet'), desc: L('在“店铺与设置”里开店后，就能定价、上架号码', 'Open your shop in Shop & settings to price plans and list numbers'), href: '/agent/settings' });
  else if (shop.data?.status === 'SUSPENDED') alerts.push({ key: 'shop', tone: 'bad', icon: Store, title: L('店铺已停用', 'Shop suspended'), desc: L('店铺页面对外显示"页面不存在"', 'The shop page shows "Page not found" to visitors'), href: '/agent/settings' });
  alerts.sort((a, b) => ['bad', 'warn', 'info', 'mute', 'ok', 'seal'].indexOf(a.tone) - ['bad', 'warn', 'info', 'mute', 'ok', 'seal'].indexOf(b.tone));

  const search = (term: string): PaletteHit[] => {
    const d = digits(term);
    if (d.length < 2) return [];
    return list.filter(n => digits(n.number).includes(d)).slice(0, 6).map(n => ({ key: n.id, label: formatPhone(n.number), sub: `${statusLabel(n)}${n.leaseExpiresAt ? L(` · 到期 ${formatTime(n.leaseExpiresAt)}`, ` · expires ${formatTime(n.leaseExpiresAt)}`) : ''}`, href: `/agent/inventory?numberId=${n.id}`, icon: Smartphone }));
  };
  const groups = NAV.map(g => ({ ...g, items: g.items.map(item => item.path === '/agent' ? { ...item, badge: alerts.filter(a => a.tone === 'bad' || a.tone === 'warn').length || undefined } : item) }));
  const ctx = { pc, numbers, shop, messages, name, alerts, health };
  const pages: Record<string, ReactNode> = {
    '/agent': <Overview {...ctx} />, '/agent/inventory': <Inventory {...ctx} />, '/agent/stock': <BuyOnPc {...ctx} />,
    '/agent/messages': <Messages pcSession={pc.data} />, '/agent/connection': <ConnectionPage pc={pc} />, '/agent/settings': <SettingsPage shop={shop} numbers={list} />, '/agent/plans': <AgentPlansPage />,
  };
  return <ConsoleShell area={L('代理工作台', 'Agent console')} brandHref="/agent" groups={groups} current={pages[path] ? path : '/agent'} alerts={alerts} onRefresh={reload} search={search}
    user={{ name, sub: connection ? L(`服务账号 · ${connection.externalAccountId}`, `Service account · ${connection.externalAccountId}`) : L('服务账号', 'Service account') }} onLogout={() => void logout()}
    status={<div className="oc-status"><strong><i className="oc-status-dot" data-tone={health.tone} aria-hidden="true" />{health.label}</strong>
      <span>{L('最近同步 ·', 'Last sync ·')} {connection?.lastSyncedAt ? formatTime(connection.lastSyncedAt).slice(5) : '—'}</span><span>{pc.data ? L(`${pc.data.numbers.length} 个号码来自号码服务`, `${pc.data.numbers.length} numbers from the number service`) : L('正在读取连接…', 'Loading connection…')}</span></div>}>
    {pages[path] ?? <Empty icon={AlertTriangle} title={L('页面不存在', 'Page not found')} action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent">{L('回到总览', 'Back to overview')}</a>} />}
  </ConsoleShell>;
}

type Ctx = {
  pc: ReturnType<typeof useLoad<PcSession>>; numbers: ReturnType<typeof useLoad<AgentNumber[]>>;
  shop: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.agentShop>>>>; messages: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.pcMessages>>>>;
  name: string; alerts: AlertItem[]; health: ReturnType<typeof connectionHealth>;
};

// ---------------------------------------------------------------- 总览
function Overview({ pc, numbers, shop, messages, name, alerts, health }: Ctx) {
  useTitle(L('代理总览', 'Agent overview'));
  const [range, setRange] = useState<7 | 14 | 30>(14);
  const list = numbers.data;
  const count = (s: OwnlineNumberStatus) => list?.filter(n => n.status === s).length ?? 0;
  const total = list?.length ?? 0;
  const sold = count('LEASED') + count('HELD') + count('LOCKED');
  const msgs = messages.data;
  const week = useDaily(msgs, m => m.receivedAt, 7);
  const trend = useDaily(msgs, m => m.receivedAt, range);
  const trendTotal = trend.reduce((s, r) => s + r.value, 0);
  const codes = msgs?.filter(m => m.verificationCode).length ?? 0;
  const distribution: StackRow[] = (Object.keys(STATUS) as OwnlineNumberStatus[]).map(s => ({ key: s, label: STATUS[s].label, value: count(s), tone: STATUS[s].tone })).filter(r => r.value);
  const areas = useMemo(() => {
    const map = new Map<string, { total: number; available: number }>();
    for (const n of list ?? []) { const a = n.area ?? '—'; const row = map.get(a) ?? { total: 0, available: 0 }; row.total++; if (n.status === 'AVAILABLE') row.available++; map.set(a, row); }
    return [...map.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, 7);
  }, [list]);
  const urgent = alerts.filter(a => a.tone === 'bad').length;
  const ago = useAgo();
  return <>
    <PageHead eyebrow={<>{todayLine()} · {shop.data ? shop.data.profile.name : shop.data === null ? L('尚未开店', 'No shop yet') : L('代理', 'Agent')}</>}
      title={<>{greeting()}，<em>{name}</em></>}
      lead={!list ? L('正在汇总你的号码和短信…', 'Summarizing your numbers and messages…') : urgent ? L(<>有 <b>{urgent}</b> 项问题会影响收码，建议先处理。</>, <><b>{urgent}</b> issues are affecting your messages — handle them first.</>) : alerts.length ? L('没有紧急问题，下面有几项可以留意。', 'Nothing urgent, a few things worth a look below.') : L('一切正常，号码和短信都在按时同步。', 'All good — numbers and messages are syncing on time.')}
      actions={<><a className="ol-btn ol-btn-ghost ol-btn-md" href="/agent/messages"><MessageSquare size={15} aria-hidden="true" />{L('取码', 'Messages')}</a><PcBuyLink className="ol-btn ol-btn-primary ol-btn-md"><PackagePlus size={15} aria-hidden="true" />{L('获取号码', 'Get numbers')}</PcBuyLink></>} />
    <div className="oc-kpis">
      <Kpi label={L('号码总数', 'Total numbers')} icon={Smartphone} value={list ? total : undefined} href="/agent/inventory" side={list && total ? <Ring value={sold / total * 100} tone="seal" label={L(`已售占比 ${Math.round(sold / total * 100)}%`, `${Math.round(sold / total * 100)}% sold`)} /> : undefined} foot={list && <span>{L('已售占比 · 含保留期与锁定', 'Sold share · incl. grace and held')}</span>} />
      <Kpi label={L('在售号码', 'Available')} icon={CheckCircle2} tone="ok" value={list ? count('AVAILABLE') : undefined} href="/agent/inventory?status=AVAILABLE" foot={list && (count('LOCKED') ? <Pill tone="info">{count('LOCKED')} {L('个正被买家锁定', 'held by buyers')}</Pill> : <span>{L('官方站可选号码', 'Listed on the official site')}</span>)} />
      <Kpi label={L('已售号码', 'Sold')} icon={ShieldCheck} tone="seal" value={list ? count('LEASED') : undefined} href="/agent/inventory?status=LEASED" foot={list && (list.filter(soon).length ? <Pill tone="warn">{list.filter(soon).length} {L('个 3 天内到期', 'expiring within 3 days')}</Pill> : <span>{L('号主正在使用', 'In use by owners')}</span>)} />
      <Kpi label={L('近 7 天短信', 'SMS, last 7 days')} icon={MessageSquare} tone="info" value={msgs ? week.reduce((s, r) => s + r.value, 0) : undefined} href="/agent/messages" side={<Sparkline values={week.map(r => r.value)} />} foot={msgs && <span>{L('其中', 'incl.')} {codes} {L('条带验证码', 'with codes')}</span>} />
    </div>
    <div className="oc-grid">
      <Panel span={7} title={L('待处理', 'Pending')} desc={L('按影响程度排序，点击直接定位', 'By impact — click to jump')}>{!list ? <SkeletonRows /> :
        <AlertList items={alerts} empty={<><Seal chars="安" size={52} /><b>{L('没有需要处理的问题', 'Nothing to handle')}</b><span>{L('号码和连接都正常。新的问题会第一时间出现在这里。', 'Numbers and connection are fine. New issues will show up here right away.')}</span></>} />}</Panel>
      <Panel span={5} title={L('号码状态', 'Number status')} desc={L(`共 ${total} 个号码`, `${total} numbers`)} action={<a href="/agent/inventory">{L('查看', 'View')}</a>}>{!list ? <SkeletonRows /> : <>
        <div className="oc-big"><b>{total ? Math.round(count('AVAILABLE') / total * 100) : 0}%</b><span>{L('在售比例', 'Available share')}</span></div>
        <StackBar rows={distribution} /><Legend rows={distribution} /></>}</Panel>
    </div>
    <div className="oc-grid">
      <Panel span={8} title={L('短信趋势', 'Message trend')} desc={L('按收到时间统计最近的短信', 'Recent messages by time received')} action={<Segmented label={L('时间范围', 'Time range')} value={range} onChange={setRange} options={[{ value: 7, label: L('7 天', '7 d') }, { value: 14, label: L('14 天', '14 d') }, { value: 30, label: L('30 天', '30 d') }]} />}>
        {!msgs ? <SkeletonRows rows={5} /> : <>
          <div className="oc-chart-stats"><div><b>{trendTotal}</b><span>{L('条短信', 'messages')}</span></div><div><b>{(trendTotal / range).toFixed(1)}</b><span>{L('日均', 'per day')}</span></div><div><b>{health.label}</b><span>{L('连接', 'Connection')}</span></div></div>
          {trendTotal ? <Bars key={range} rows={trend} unit={L(' 条', ' SMS')} /> : <Empty icon={MessageSquare} title={L('这段时间没有短信', 'No messages in this period')} desc={L('号码收到短信后，趋势会显示在这里。', 'The trend appears once your numbers receive messages.')} />}</>}
      </Panel>
      <Panel span={4} title={L('区号分布', 'By area code')} desc={L('在售 / 全部', 'Available / total')} action={<PcBuyLink>{L('补货', 'Restock')}</PcBuyLink>}>{!list ? <SkeletonRows /> : areas.length ? <div className="oc-rows">
        {areas.map(([area, row]) => <div key={area} className="oc-row-bar"><span className="oc-num">{area}</span><Track value={row.total ? row.available / row.total * 100 : 0} tone={row.available ? 'ok' : 'warn'} /><b>{row.available}/{row.total}</b></div>)}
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

function MessageRow({ m, ago, fresh }: { m: Awaited<ReturnType<typeof api.pcMessages>>[number]; ago: (v: string) => string; fresh?: boolean }) {
  return <div className={`oc-msg${fresh ? ' is-new' : ''}`}>
    <span className="oc-msg-avatar" aria-hidden="true">{(m.sender.replace(/^\+?\d+$/, '#') || '#').slice(0, 1).toUpperCase()}</span>
    <div><div className="oc-msg-meta"><b>{m.sender}</b><span className="oc-num" style={{ fontSize: 13 }}>{formatPhone(m.phoneNumber)}</span><span title={formatTime(m.receivedAt)}>{ago(m.receivedAt)}</span></div>
      <div className="oc-msg-body">{m.body}</div></div>
    {m.verificationCode ? <CodePill code={m.verificationCode} /> : <span />}
  </div>;
}

// ---------------------------------------------------------------- 号码库存
type InvFilter = OwnlineNumberStatus | 'SOON' | '';
function Inventory({ pc, numbers }: Ctx) {
  useTitle(L('号码库存', 'Inventory'));
  const statusParam = useQueryParam('status');
  const numberParam = useQueryParam('numberId');
  const [filter, setFilter] = useState<InvFilter>((statusParam as InvFilter) || '');
  const [area, setArea] = useState('');
  const [term, setTerm] = useState('');
  const [sort, setSort] = useState<'number' | 'expiry'>('number');
  const [selected, setSelected] = useState(numberParam);
  useEffect(() => { if (statusParam) setFilter(statusParam as InvFilter); }, [statusParam]);
  useEffect(() => { if (numberParam) setSelected(numberParam); }, [numberParam]);
  const list = numbers.data ?? [];
  const areas = [...new Set(list.map(n => n.area).filter(Boolean) as string[])].sort();
  const d = digits(term);
  const rows = list.filter(n => (!filter || (filter === 'SOON' ? soon(n) : n.status === filter)) && (!area || n.area === area) && (!d || digits(n.number).includes(d)))
    .sort((a, b) => sort === 'expiry' ? (a.leaseExpiresAt ? new Date(a.leaseExpiresAt).getTime() : Infinity) - (b.leaseExpiresAt ? new Date(b.leaseExpiresAt).getTime() : Infinity) : a.number.localeCompare(b.number));
  const paged = usePaged(rows, 15, `${filter}|${area}|${d}|${sort}`);
  const chips = [{ value: '' as InvFilter, label: L('全部', 'All'), count: list.length },
    ...(Object.keys(STATUS) as OwnlineNumberStatus[]).map(s => ({ value: s as InvFilter, label: STATUS[s].label, tone: STATUS[s].tone, count: list.filter(n => n.status === s).length })).filter(c => c.count),
    { value: 'SOON' as InvFilter, label: L('3 天内到期', 'Expiring in 3 days'), tone: 'bad' as Tone, count: list.filter(soon).length }];
  const pcNumbers = new Map((pc.data?.numbers ?? []).map(number => [digits(number.phoneNumber), number] as const));
  const detail = list.find(n => n.id === selected);
  const pcNumber = detail ? pcNumbers.get(digits(detail.number)) : undefined;
  const select = (id: string) => {
    setSelected(id);
    if (window.matchMedia('(max-width: 1180px)').matches) window.setTimeout(() => document.getElementById('oc-number-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };
  return <>
    <PageHead eyebrow={L('资源', 'Resources')} title={L('号码库存', 'Inventory')} lead={L('号码来自你授权的号码服务连接。在售号码会出现在官方站或你的店铺；已售号码显示号主的到期时间。', 'Numbers come from your authorized number service connection. Available ones appear on the official site or your shop; sold ones show the owner\'s expiry.')}
      actions={<><Button variant="ghost" onClick={numbers.reload}><RefreshCw size={15} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>
        <Button variant="ghost" disabled={!rows.length} onClick={() => exportCsv('ownline-numbers.csv', [[L('号码', 'Number'), L('区号', 'Area code'), L('状态', 'Status'), L('已售到期', 'Owner expiry')], ...rows.map(n => [n.number, n.area, statusLabel(n), n.leaseExpiresAt ?? ''])])}><Download size={15} aria-hidden="true" />{L('导出', 'Export')}</Button>
        <PcBuyLink className="ol-btn ol-btn-primary ol-btn-md"><PackagePlus size={15} aria-hidden="true" />{L('获取号码', 'Get numbers')}</PcBuyLink></>} />
    <div className="oc-split">
      <section className="oc-panel">
        <div className="oc-toolbar">
          <Chips label={L('按状态筛选', 'Filter by status')} items={chips} value={filter} onChange={setFilter} />
          <span className="oc-grow" />
          {areas.length > 1 && <select className="oc-select" aria-label={L('区号', 'Area code')} value={area} onChange={event => setArea(event.target.value)}><option value="">{L('全部区号', 'All area codes')}</option>{areas.map(a => <option key={a} value={a}>{a}</option>)}</select>}
          <select className="oc-select" aria-label={L('排序', 'Sort')} value={sort} onChange={event => setSort(event.target.value as typeof sort)}><option value="number">{L('按号码', 'By number')}</option><option value="expiry">{L('按到期时间', 'By expiry')}</option></select>
          <SearchField value={term} onChange={setTerm} placeholder={L('搜索号码', 'Search numbers')} />
        </div>
        {numbers.error ? <div className="oc-panel-body"><ErrorBox error={numbers.error} onRetry={numbers.reload} /></div> : !numbers.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> :
          paged.visible.length ? <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('号码', 'Number')}</th><th>{L('状态', 'Status')}</th><th>{L('已售到期', 'Owner expiry')}</th><th /></tr></thead>
            <tbody>{paged.visible.map(n => {
              const pcNumber = pcNumbers.get(digits(n.number));
              const resourceExpiry = n.pcExpiresAt;
              const leaseOutlivesNumber = !!n.leaseExpiresAt && !!resourceExpiry && new Date(n.leaseExpiresAt).getTime() > new Date(resourceExpiry).getTime();
              return <tr key={n.id} data-clickable tabIndex={0} aria-selected={selected === n.id} onClick={() => select(n.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(n.id); } }}>
                <td><span className="oc-num">{formatPhone(n.number)}</span><span className="oc-cell-sub">{L('区号', 'Area code')} {n.area ?? '—'}</span></td>
                <td><Dot tone={STATUS[n.status].tone}>{statusLabel(n)}</Dot></td>
                <td>{n.leaseExpiresAt ? <><ExpiryTag at={n.leaseExpiresAt} />{leaseOutlivesNumber && <div style={{ marginTop: 4 }}><Pill tone="bad">{L('租约晚于号码有效期', 'Lease exceeds number validity')}</Pill></div>}</> : <span className="ol-muted">—</span>}</td>
                <td style={{ textAlign: 'right' }}><a className="ol-btn ol-btn-quiet ol-btn-sm" href={`/agent/messages?numberId=${pcNumber?.id ?? n.id}`} onClick={event => event.stopPropagation()}>{L('看码', 'Messages')}</a></td>
              </tr>;
            })}</tbody></table></div>
            : <Empty icon={Smartphone} title={list.length ? L('没有匹配的号码', 'No matching numbers') : L('还没有号码', 'No numbers yet')} desc={list.length ? L('换个筛选条件，或清空搜索。', 'Try another filter or clear the search.') : L('通过号码服务购买号码后，等一次同步就会出现在这里。', 'Get numbers through the number service; they appear here after one sync.')}
              action={list.length ? <Button size="sm" variant="ghost" onClick={() => { setFilter(''); setArea(''); setTerm(''); }}>{L('清除筛选', 'Clear filters')}</Button> : <PcBuyLink className="ol-btn ol-btn-ghost ol-btn-sm">{L('获取号码', 'Get numbers')}</PcBuyLink>} />}
        <Pager page={paged.page} pages={paged.pages} total={paged.total} unit={L('个号码', 'numbers')} onPage={paged.setPage} />
      </section>
      <aside id="oc-number-detail" className="oc-panel oc-sticky">{detail ? <NumberDetail key={detail.id} n={detail} pcNumberId={pcNumber?.id} pcExpires={detail.pcExpiresAt} />
        : <Empty icon={Smartphone} title={L('选择一个号码', 'Select a number')} desc={L('查看号码状态、到期时间和最近收到的短信。', 'See its status, expiry and recent messages.')} />}</aside>
    </div>
  </>;
}

function ExpiryTag({ at }: { at: string }) {
  const days = Math.ceil((new Date(at).getTime() - Date.now()) / DAY);
  return <span title={formatTime(at)}>{days <= 0 ? <Pill tone="warn">{L('已到期', 'Expired')}</Pill> : days <= 3 ? <Pill tone="bad">{L('剩', '')} {days} {L('天', 'd left')}</Pill> : <span className="oc-mono" style={{ fontSize: 13 }}>{formatTime(at).slice(0, 10)} {L('· 剩', '·')} {days} {L('天', 'd left')}</span>}</span>;
}

function NumberDetail({ n, pcNumberId, pcExpires }: { n: AgentNumber; pcNumberId?: string; pcExpires: string | null }) {
  const id = pcNumberId ?? n.id;
  const recent = useLoad(signal => api.pcMessages(id, signal), [id], 20000);
  const ago = useAgo();
  const s = STATUS[n.status];
  return <>
    <header className="oc-detail-head"><span className="oc-eyebrow">{L('区号', 'Area code')} {n.area ?? '—'} {L('· 号码详情', '· Number details')}</span><span className="oc-num">{formatPhone(n.number)}</span>
      <div className="ol-row" style={{ marginTop: 10 }}><Dot tone={s.tone}>{s.label}</Dot>{n.leaseExpiresAt && <ExpiryTag at={n.leaseExpiresAt} />}</div></header>
    <div className="oc-panel-body">
      {n.status === 'LEASED' && <Notice tone="info">{L('号码已售出，号主租期内收到的短信只投给号主。你仍可以在这里看到自己连接上的短信。', 'This number is sold; messages during the owner\'s term go only to them. You can still see your connection\'s messages here.')}</Notice>}
      {n.status === 'UNAVAILABLE' && n.unavailableReason && <Notice tone="bad">{UNAVAILABLE[n.unavailableReason].hint}</Notice>}
      {n.status === 'PENDING' && <Notice tone="warn">{L('号码过了保留期，正在等待管理员满冷却期后重新上架，期间不会再卖。', 'Past its grace period; waiting for an admin to relist after the cooldown. Not sold meanwhile.')}</Notice>}
      {n.leaseExpiresAt && pcExpires && new Date(n.leaseExpiresAt).getTime() > new Date(pcExpires).getTime() && <Notice tone="warn">{L('租约到期晚于号码有效期，号码可能先于租约到期。', 'Lease expiry is later than the number service validity. The number may expire first.')}</Notice>}
      <dl className="oc-facts" style={{ marginTop: 14 }}>
        <dt>{L('状态', 'Status')}</dt><dd>{statusLabel(n)}</dd>
        <dt>{L('号主到期', 'Owner expiry')}</dt><dd>{n.leaseExpiresAt ? formatTime(n.leaseExpiresAt) : '—'}</dd>
        <dt>{L('号码有效期', 'Number validity')}</dt><dd>{pcExpires ? formatTime(pcExpires) : L('服务未提供', 'Not provided by the service')}</dd>
      </dl>
      <div className="ol-row" style={{ marginTop: 16 }}><a className="ol-btn ol-btn-primary ol-btn-sm" href={`/agent/messages?numberId=${id}`}><MessageSquare size={14} aria-hidden="true" />{L('去取码', 'View messages')}</a></div>
      <p className="oc-section-label">{L('最近短信', 'Recent messages')}</p>
      {!recent.data ? <SkeletonRows rows={3} /> : recent.data.length ? <div className="oc-rows">{recent.data.slice(0, 4).map(m => <div key={m.id} className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <span style={{ minWidth: 0, flex: 1 }}><span className="ol-muted" style={{ fontSize: 12 }}>{m.sender} · {ago(m.receivedAt)}</span><span style={{ display: 'block', fontSize: 13, overflowWrap: 'anywhere' }}>{m.body.slice(0, 60)}{m.body.length > 60 ? '…' : ''}</span></span>
        {m.verificationCode && <CodePill code={m.verificationCode} />}</div>)}</div> : <p className="ol-muted" style={{ fontSize: 13 }}>{L('还没有短信', 'No messages yet')}</p>}
    </div>
  </>;
}

// ---------------------------------------------------------------- 去 PC 买号
/** Opens the PC back office in a new tab. */
function PcBuyLink({ className, children }: { className?: string; children: ReactNode }) {
  return <a className={className} href={PC_URL} target="_blank" rel="noopener noreferrer">{children}</a>;
}

function BuySteps({ pc }: { pc: Ctx['pc'] }) {
  const synced = pc.data?.connection?.lastSyncedAt;
  return <ol className="ob-steps" style={{ gridTemplateColumns: '1fr' }}>
    <li><Seal chars="买" size={40} /><b>{L('在号码服务购买号码', 'Get numbers from the number service')}</b><p>{L('号码配置和托管由号码服务处理；费用直接从号码服务账户扣除，本站不代收。', 'The number service handles provisioning and hosting and charges its account directly; this site does not collect that payment.')}</p></li>
    <li><Seal chars="同" size={40} tone="hollow" /><b>{L('自动同步', 'Automatic sync')}</b><p>{L('本站定时同步你的服务连接，新号码会出现在号码库存。', 'Your service connection syncs regularly; new numbers appear in inventory.')}{synced ? L(`最近一次同步：${formatTime(synced)}。`, `Last sync: ${formatTime(synced)}.`) : ''}</p></li>
    <li><Seal chars="售" size={40} tone="hollow" /><b>{L('上架售卖', 'Listed for sale')}</b><p>{L('在线且有效期足够的号码自动进入在售，买家下单后你可以随时看码。', 'Online numbers with enough validity are listed automatically; after a buyer orders you can still view messages.')}</p></li>
  </ol>;
}

function BuyOnPc({ pc, numbers }: Ctx) {
  useTitle(L('获取号码', 'Get numbers'));
  const list = numbers.data;
  const order: OwnlineNumberStatus[] = ['AVAILABLE', 'LOCKED', 'LEASED', 'HELD', 'PENDING', 'UNAVAILABLE'];
  const fresh = list ? [...list].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status)).slice(0, 6) : undefined;
  return <>
    <PageHead eyebrow={L('资源', 'Resources')} title={L('获取号码', 'Get numbers')} lead={L('通过已授权的号码服务购买号码。号码会在下一次同步时自动加入库存，无需在本站下单。', 'Get numbers through your authorized number service. They join your inventory on the next sync; no order is placed here.')}
      actions={<PcBuyLink className="ol-btn ol-btn-primary ol-btn-md"><PackagePlus size={15} aria-hidden="true" />{L('打开号码服务', 'Open number service')}</PcBuyLink>} />
    <div className="oc-grid">
      <Panel span={7} title={L('补货流程', 'Restocking')}><BuySteps pc={pc} /></Panel>
      <Panel span={5} title={L('库存速览', 'Inventory at a glance')} desc={list ? L(`共 ${list.length} 个，在售 ${list.filter(n => n.status === 'AVAILABLE').length} 个`, `${list.length} total, ${list.filter(n => n.status === 'AVAILABLE').length} available`) : undefined} action={<a href="/agent/inventory">{L('号码库存', 'Inventory')}</a>}>{!fresh ? <SkeletonRows /> : fresh.length ? <div className="oc-rows">
        {fresh.map(n => <div key={n.id} className="ol-row" style={{ justifyContent: 'space-between' }}><b className="oc-num">{formatPhone(n.number)}</b><Pill tone={STATUS[n.status].tone}>{statusLabel(n)}</Pill></div>)}</div>
        : <Empty icon={Smartphone} title={L('还没有号码', 'No numbers yet')} desc={L('通过号码服务获取号码后，等一次同步就会出现在这里。', 'After getting numbers through the number service, they appear here after one sync.')} />}</Panel>
    </div>
  </>;
}

// ---------------------------------------------------------------- 短信取码
function Messages({ pcSession }: { pcSession: PcSession | undefined }) {
  useTitle(L('短信取码', 'Messages'));
  const numberParam = useQueryParam('numberId');
  const [numberId, setNumberId] = useState(numberParam);
  const [term, setTerm] = useState('');
  const [codesOnly, setCodesOnly] = useState(false);
  const [waitingUntil, setWaitingUntil] = useState<string | null>(null);
  const [waitError, setWaitError] = useState<unknown>(null);
  const [, setTick] = useState(0);
  useEffect(() => setNumberId(numberParam), [numberParam]);
  const waiting = !!waitingUntil && new Date(waitingUntil).getTime() > Date.now();
  const messages = useLoad(signal => api.pcMessages(numberId || undefined, signal), [numberId], waiting ? 5000 : 12000);
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const ago = useAgo();
  useEffect(() => { seen.current = null; setWaitingUntil(null); }, [numberId]);
  useEffect(() => {
    if (!messages.data) return;
    const ids = new Set(messages.data.map(m => m.id));
    if (seen.current) setFresh(new Set([...ids].filter(id => !seen.current!.has(id))));
    seen.current = ids;
  }, [messages.data]);
  useEffect(() => { if (!waitingUntil) return; const t = window.setInterval(() => setTick(v => v + 1), 1000); return () => window.clearInterval(t); }, [waitingUntil]);
  useEffect(() => () => { if (waitingUntil) void api.pcWait(numberId || null, false).catch(() => undefined); }, [waitingUntil, numberId]);
  const toggleWait = async () => {
    setWaitError(null);
    try { const r = await api.pcWait(numberId || null, !waiting); setWaitingUntil(r.waitingUntil); }
    catch (error) { setWaitError(error); }
  };
  const t = term.trim().toLowerCase();
  const list = (messages.data ?? []).filter(m => (!codesOnly || m.verificationCode) && (!t || m.body.toLowerCase().includes(t) || m.sender.toLowerCase().includes(t) || digits(m.phoneNumber).includes(digits(t) || '§')));
  const paged = usePaged(list, 20, `${numberId}|${t}|${codesOnly}`);
  const left = waitingUntil ? Math.max(0, new Date(waitingUntil).getTime() - Date.now()) : 0;
  const numbersList = pcSession?.numbers ?? [];
  return <>
    <PageHead eyebrow={L('工具', 'Tools')} title={L('短信取码', 'Messages')} lead={L('自己连接下的号码收到的短信。等待新验证码时页面会加快刷新；本站只收不发。', 'Messages received by numbers on your connection. Refresh speeds up while waiting for a code. Receive-only.')}
      actions={<Button variant={waiting ? 'ghost' : 'primary'} onClick={() => void toggleWait()}><Radio size={15} aria-hidden="true" />{waiting ? L(`停止等待 · ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`, `Stop waiting · ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`) : L('等待新验证码', 'Wait for a code')}</Button>} />
    {waitError ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(waitError)}</Notice></div> : null}
    <section className="oc-panel">
      <div className="oc-toolbar">
        <select className="oc-select" aria-label={L('号码', 'Number')} value={numberId} onChange={event => { setNumberId(event.target.value); window.history.replaceState(null, '', event.target.value ? `/agent/messages?numberId=${event.target.value}` : '/agent/messages'); }}>
          <option value="">{L(`全部号码（${numbersList.length}）`, `All numbers (${numbersList.length})`)}</option>{numbersList.map(n => <option key={n.id} value={n.id}>{formatPhone(n.phoneNumber)}</option>)}</select>
        <button type="button" className="oc-chip" aria-pressed={codesOnly} onClick={() => setCodesOnly(v => !v)}><KeyRound size={13} aria-hidden="true" />{L('只看验证码', 'Codes only')}</button>
        <span className="oc-grow" />
        {waiting && <Pill tone="info"><Radio size={12} aria-hidden="true" />{L('正在等待新短信', 'Waiting for new messages')}</Pill>}
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索内容、发送方或号码', 'Search text, sender or number')} />
      </div>
      {messages.error ? <div className="oc-panel-body"><ErrorBox error={messages.error} onRetry={messages.reload} /></div> : !messages.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : paged.visible.length ? <div className="oc-feed">{paged.visible.map(m => <MessageRow key={m.id} m={m} ago={ago} fresh={fresh.has(m.id)} />)}</div>
          : <Empty icon={MessageSquare} title={messages.data.length ? L('没有匹配的短信', 'No matching messages') : L('还没有短信', 'No messages yet')} desc={messages.data.length ? L('换个关键词或取消"只看验证码"。', 'Try another keyword or turn off "Codes only".') : L('号码收到短信后会出现在这里，可以点上方"等待新验证码"。', 'Messages appear here once received — or tap "Wait for a code" above.')} />}
      <Pager page={paged.page} pages={paged.pages} total={paged.total} unit={L('条短信', 'messages')} onPage={paged.setPage} />
    </section>
  </>;
}

// ---------------------------------------------------------------- PC 连接
function ConnectionPage({ pc }: { pc: Ctx['pc'] }) {
  useTitle(L('服务连接', 'Service connection'));
  const [error, setError] = useState<unknown>(null);
  const ago = useAgo();
  const reauthorize = async () => { try { window.location.assign((await api.pcAuthStart('REAUTHORIZE')).authorizeUrl); } catch (failure) { setError(failure); } };
  const connection = pc.data?.connection;
  const health = connectionHealth(connection);
  return <>
    <PageHead eyebrow={L('工具', 'Tools')} title={L('服务连接', 'Service connection')} lead={L('本站使用你对号码服务的授权读取号码和短信。连接只接收信息，不会使用你的号码发送短信。', 'This site uses your number service authorization to read numbers and messages. It only receives data and never sends messages from your numbers.')}
      actions={<Button variant="ghost" onClick={() => void reauthorize()}><KeyRound size={15} aria-hidden="true" />{L('重新授权', 'Re-authorize')}</Button>} />
    {error ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(error)}</Notice></div> : null}
    {pc.error ? <ErrorBox error={pc.error} onRetry={pc.reload} /> : !pc.data ? <Panel><SkeletonRows rows={5} /></Panel> : !connection ? <Panel><Empty icon={Cable} title={L('还没有连接', 'Not connected yet')} desc={L('授权号码服务后，号码和短信会自动同步到这里。', 'Authorize the number service to sync your numbers and messages here.')} action={<Button onClick={() => void reauthorize()}>{L('授权号码服务', 'Authorize number service')}</Button>} /></Panel> : <>
      <div className="oc-grid">
        <Panel span={7}><div className="oc-conn" data-tone={health.tone}>
          <div className="oc-conn-seal"><b>{health.seal}</b></div>
          <div><h2>{health.label}</h2><p>{health.tone === 'ok' ? L('号码和短信正在按时同步。', 'Numbers and messages are syncing on time.') : health.tone === 'warn' ? L('同步没有按时完成，数据可能不是最新。', 'Sync is late; data may be out of date.') : L('授权已失效，请重新授权号码服务。', 'Authorization expired — please re-authorize the number service.')}</p>
            <div className="ol-row" style={{ marginTop: 12 }}><Pill tone="mute">{L('账号', 'Account')} {connection.externalAccountId}</Pill><Pill tone={connection.enabledCapabilities.includes('NUMBER_LEASE') ? 'ok' : 'warn'}>{connection.enabledCapabilities.includes('NUMBER_LEASE') ? L('整号收码已开启', 'Whole-number receiving on') : L('整号收码未开启', 'Whole-number receiving off')}</Pill></div>
            {connection.problem && <div style={{ marginTop: 12 }}><Notice tone="warn">{L('问题代码：', 'Issue code:')}<span className="oc-mono">{connection.problem}</span></Notice></div>}</div>
          <div className="oc-conn-stats">
            <div><b>{pc.data.numbers.length}</b><span>{L('同步到的号码', 'Synced numbers')}</span></div>
            <div><b>{ago(connection.lastSyncedAt)}</b><span>{L('上次同步', 'Last sync')}</span></div>
            <div><b>{connection.refreshExpiresAt ? Math.max(0, Math.ceil((new Date(connection.refreshExpiresAt).getTime() - Date.now()) / DAY)) : '—'}<small style={{ fontSize: 14, marginLeft: 4, color: 'var(--ol-muted)' }}>{L('天', 'd left')}</small></b><span>{L('授权剩余', 'Authorization left')}</span></div>
            <div><b>{pc.data.numbers.filter(n => !n.resourceExpiresAt).length}</b><span>{L('长期有效号码', 'No-expiry numbers')}</span></div>
          </div>
        </div></Panel>
        <Panel span={5} title={L('同步时间线', 'Sync timeline')}><dl className="oc-facts">
          <dt>{L('上次同步', 'Last sync')}</dt><dd title={formatTime(connection.lastSyncedAt)}>{ago(connection.lastSyncedAt)}</dd>
          <dt>{L('下次同步', 'Next sync')}</dt><dd title={formatTime(connection.nextPollAt)}>{connection.nextPollAt ? ago(connection.nextPollAt) : '—'}</dd>
          <dt>{L('访问令牌', 'Access token')}</dt><dd title={formatTime(connection.accessExpiresAt)}>{connection.accessExpiresAt ? L(`${ago(connection.accessExpiresAt)}到期`, `expires ${ago(connection.accessExpiresAt)}`) : '—'}</dd>
          <dt>{L('授权有效至', 'Authorized until')}</dt><dd>{formatTime(connection.refreshExpiresAt)}</dd>
          <dt>{L('同步暂停', 'Sync paused')}</dt><dd>{connection.pollingPausedAt ? formatTime(connection.pollingPausedAt) : L('否', 'No')}</dd>
          <dt>{L('号码数', 'Numbers')}</dt><dd>{pc.data.numbers.length}</dd>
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

// ---------------------------------------------------------------- 店铺与设置
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;
function OpenShopPanel({ onOpened }: { onOpened: () => void }) {
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const valid = SLUG_PATTERN.test(slug) && name.trim().length >= 2 && name.trim().length <= 30;
  const open = async () => {
    setState({ busy: true });
    try {
      await api.openAgentShop({ slug, profile: { name: name.trim(), intro: '', contact: contact.trim(), footer: '', theme: 'teal', brandColor: null } });
      setState({ busy: false }); onOpened();
    } catch (error) { setState({ busy: false, error }); }
  };
  return <Panel title={L('开店', 'Open your shop')} desc={L('开店后可以给套餐定价、上架号码，并给自己店铺的买家发放积分。', 'After opening you can price plans, list numbers and grant points to your shop\'s buyers.')}><div className="ol-stack">
    <label className="ol-field"><span>{L('店铺地址', 'Shop address')}</span><input className="ol-input" maxLength={32} value={slug} placeholder="my-shop" onChange={event => setSlug(event.target.value.toLowerCase())} /><small>{L('小写字母、数字或连字符，3–32 位，开店后不能修改', '3–32 lowercase letters, digits or hyphens; cannot be changed later')}</small></label>
    <label className="ol-field"><span>{L('店铺名称', 'Shop name')}</span><input className="ol-input" maxLength={30} value={name} onChange={event => setName(event.target.value)} /><small>{name.length}/30</small></label>
    <label className="ol-field"><span>{L('联系方式说明（可选）', 'Contact details (optional)')}</span><textarea className="ol-textarea" maxLength={500} value={contact} onChange={event => setContact(event.target.value)} /></label>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
    <div className="ol-row"><Button disabled={!valid || state.busy} onClick={() => void open()}>{state.busy ? L('正在开店…', 'Opening…') : L('开店', 'Open shop')}</Button></div>
  </div></Panel>;
}
const THEMES: [OwnlineShopProfileInput['theme'], string][] = [['teal', L('墨绿', 'Ink green')], ['ink', L('墨黑', 'Ink black')], ['amber', L('琥珀', 'Amber')], ['rose', L('朱砂', 'Vermilion')], ['violet', L('紫藤', 'Wisteria')], ['slate', L('黛蓝', 'Indigo')]];
function SettingsPage({ shop, numbers }: { shop: Ctx['shop']; numbers: AgentNumber[] }) {
  useTitle(L('店铺与设置', 'Shop & settings'));
  const [form, setForm] = useState<OwnlineShopProfileInput | null>(null);
  const [state, setState] = useState<{ busy: boolean; ok?: boolean; error?: unknown }>({ busy: false });
  useEffect(() => { if (shop.data) setForm({ ...shop.data.profile }); }, [shop.data]);
  const save = async () => {
    if (!form) return;
    setState({ busy: true });
    try { await api.updateAgentShop(form); setState({ busy: false, ok: true }); shop.reload(); window.setTimeout(() => setState(s => ({ ...s, ok: false })), 3000); } catch (error) { setState({ busy: false, error }); }
  };
  const areas = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of numbers) if (n.status === 'AVAILABLE' && n.area) map.set(n.area, (map.get(n.area) ?? 0) + 1);
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 8);
  }, [numbers]);
  const dirty = !!form && !!shop.data && JSON.stringify(form) !== JSON.stringify(shop.data.profile);
  return <>
    <PageHead eyebrow={L('店铺', 'Shop')} title={L('店铺与设置', 'Shop & settings')} lead={L('买家在你的店铺注册，用你发放的积分租号；积分由你发放，你在站外收款，平台不经手。右侧是实时预览。', 'Buyers register on your shop and rent numbers with points you grant. You collect payment off-site; the platform never handles it. Live preview on the right.')}
      actions={shop.data ? <a className="ol-btn ol-btn-ghost ol-btn-md" href={`/s/${shop.data.slug}`} target="_blank" rel="noreferrer"><Store size={15} aria-hidden="true" />{L('打开店铺', 'Open shop')}</a> : undefined} />
    {shop.error ? <ErrorBox error={shop.error} onRetry={shop.reload} /> : shop.loading && !shop.data ? <Panel><SkeletonRows rows={6} /></Panel>
      : !shop.data ? <OpenShopPanel onOpened={shop.reload} /> : form && <div className="oc-grid">
        <Panel span={6} title={L('店铺资料', 'Shop profile')} action={shop.data.status === 'ACTIVE' ? <Pill tone="ok">{L('营业中', 'Open')}</Pill> : <Pill tone="bad">{L('已停用', 'Suspended')}</Pill>}><div className="ol-stack">
          <label className="ol-field"><span>{L('店铺名称', 'Shop name')}</span><input className="ol-input" maxLength={30} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /><small>{form.name.length}/30</small></label>
          <label className="ol-field"><span>{L('简介', 'Intro')}</span><textarea className="ol-textarea" maxLength={200} value={form.intro} onChange={event => setForm({ ...form, intro: event.target.value })} /><small>{form.intro.length}/200</small></label>
          <label className="ol-field"><span>{L('联系方式说明', 'Contact details')}</span><textarea className="ol-textarea" maxLength={500} value={form.contact} onChange={event => setForm({ ...form, contact: event.target.value })} /><small>{L('纯文本，网址不会变成链接 ·', 'Plain text; URLs won\'t become links ·')} {form.contact.length}/500</small></label>
          <label className="ol-field"><span>{L('页脚文字', 'Footer text')}</span><input className="ol-input" maxLength={100} value={form.footer} onChange={event => setForm({ ...form, footer: event.target.value })} /></label>
          <div className="ol-field"><span>{L('主题色', 'Theme color')}</span><div className="oc-swatches">{THEMES.map(([value, label]) => <button key={value} type="button" className="oc-swatch ol-shop" data-theme-preset={value} aria-pressed={form.theme === value} onClick={() => setForm({ ...form, theme: value })}><i />{label}</button>)}</div></div>
          {state.ok && <Notice tone="good">{L('已保存', 'Saved')}</Notice>}{state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
          <div className="ol-row"><Button disabled={state.busy || form.name.trim().length < 2 || !dirty} onClick={() => void save()}>{state.busy ? L('正在保存…', 'Saving…') : L('保存', 'Save')}</Button>{dirty && <Button variant="ghost" onClick={() => setForm({ ...shop.data!.profile })}>{L('撤销修改', 'Discard changes')}</Button>}</div>
        </div></Panel>
        <Panel span={6} title={L('实时预览', 'Live preview')} desc={L('买家打开店铺时看到的样子', 'What buyers see')}>
          <div className="oc-preview ol-shop" data-theme-preset={form.theme}>
            <div className="oc-preview-bar"><i /><i /><i /><span>/s/{shop.data.slug}</span></div>
            <div className="oc-preview-body">
              <h3>{form.name || L('店铺名称', 'Shop name')}</h3>
              {form.intro && <p>{form.intro}</p>}
              <p style={{ fontWeight: 600, color: 'var(--ol-text)', marginTop: 18 }}>{L('可选号码', 'Available numbers')}</p>
              {areas.length ? <div className="oc-preview-areas">{areas.map(([a, c]) => <span key={a}>{a}<small>{c} {L('个可选', 'available')}</small></span>)}</div> : <p>{L('暂时没有可选号码。', 'No numbers available right now.')}</p>}
              <p style={{ fontWeight: 600, color: 'var(--ol-text)', marginTop: 18 }}>{L('联系店主', 'Contact the owner')}</p>
              <p>{form.contact || L('店主暂未填写联系方式。', 'The owner hasn\'t added contact details yet.')}</p>
              <p style={{ marginTop: 18, paddingTop: 12, borderTop: '1px dashed var(--ol-line)', textAlign: 'center', fontSize: 12 }}>{form.footer || form.name}</p>
            </div>
          </div>
        </Panel>
      </div>}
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
        <div><span className="oc-eyebrow" style={{ fontFamily: 'var(--ol-brush-font)', letterSpacing: '0.25em', color: 'var(--ol-seal)' }}>{L('OwnLine · 代理', 'OwnLine · Agents')}</span>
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

