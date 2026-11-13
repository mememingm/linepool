import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle, Cable, CalendarClock, CheckCircle2, Clock3, Download, KeyRound, LayoutDashboard, MessageSquare, PackagePlus, PauseCircle, Radio,
  RefreshCw, Settings, ShieldCheck, Smartphone, Store, TimerReset, Truck, XCircle,
} from 'lucide-react';
import type { PcSession } from '@linepool/contracts';
import type { OwnlineNumberStatus, OwnlineShopProfileInput, OwnlineStockInput } from '@linepool/contracts/ownline';
import { api, errorText, OwnlineApiError } from '../api';
import { logout, useSession } from '../session';
import { Button, ErrorBox, Loading, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import { ConsoleLoading, ConsoleShell, type NavGroup, type PaletteHit } from '../console/Shell';
import {
  AlertList, Bars, Chips, CodePill, Dot, Empty, Kpi, Legend, PageHead, Pager, Panel, Pill, Ring, SearchField, Segmented, SkeletonRows, Sparkline, StackBar, Track,
  exportCsv, greeting, todayLine, useAgo, useDaily, usePaged, useQueryParam, type AlertItem, type StackRow, type Tone,
} from '../console/kit';

type AgentNumber = Awaited<ReturnType<typeof api.agentNumbers>>[number];
type StockOrder = Awaited<ReturnType<typeof api.stockOrders>>[number];
type Connection = NonNullable<PcSession['connection']>;

const NAV: NavGroup[] = [
  { label: '经营', items: [
    { path: '/agent', label: '总览', icon: LayoutDashboard, desc: '今天的号码、短信和待处理问题' },
    { path: '/agent/inventory', label: '号码库存', icon: Smartphone, desc: '自己 PC 连接里的号码' },
    { path: '/agent/stock', label: '进货', icon: PackagePlus, desc: '向 PC 下单买号' },
  ] },
  { label: '工具', items: [
    { path: '/agent/messages', label: '短信取码', icon: MessageSquare, desc: '查看号码收到的短信和验证码' },
    { path: '/agent/connection', label: 'PC 连接', icon: Cable, desc: '授权与同步状态' },
  ] },
  { label: '店铺', items: [{ path: '/agent/settings', label: '店铺与设置', icon: Store, desc: '白标店铺资料和主题' }] },
];

export const STATUS: Record<OwnlineNumberStatus, { label: string; tone: Tone }> = {
  AVAILABLE: { label: '在售', tone: 'ok' }, LOCKED: { label: '锁定中', tone: 'info' }, LEASED: { label: '已售', tone: 'seal' },
  HELD: { label: '保留期', tone: 'warn' }, PENDING: { label: '待处理', tone: 'warn' }, UNAVAILABLE: { label: '不可用', tone: 'bad' },
};
/** Why an UNAVAILABLE number cannot be sold (from the inventory API). */
const UNAVAILABLE: Record<NonNullable<AgentNumber['unavailableReason']>, { label: string; hint: string }> = {
  OFFLINE: { label: '离线', hint: 'PC 显示号码离线，请在 PC 侧恢复在线后再上架。' },
  EXPIRED: { label: 'PC 已过期', hint: '号码在 PC 上已过期，请在 PC 续期，同步后自动恢复。' },
  EXPIRY_UNKNOWN: { label: '缺少有效期', hint: 'PC 没有返回号码有效期，平台无法确认能租多久，暂不上架。' },
  MISSING: { label: 'PC 已移除', hint: '最近一次同步时 PC 上已经没有这个号码。' },
};
const statusLabel = (n: AgentNumber) => n.status === 'UNAVAILABLE' && n.unavailableReason ? `不可用 · ${UNAVAILABLE[n.unavailableReason].label}` : STATUS[n.status].label;
const STOCK: Record<StockOrder['status'], { label: string; tone: Tone; step: number }> = {
  SUBMITTED: { label: '已提交', tone: 'info', step: 1 }, PROCESSING: { label: '处理中', tone: 'info', step: 2 }, SUCCEEDED: { label: '成功', tone: 'ok', step: 3 }, FAILED: { label: '失败', tone: 'bad', step: 3 },
};
const DAY = 86400000;
const digits = (value: string) => value.replace(/\D/g, '');
const soon = (n: AgentNumber) => n.status === 'LEASED' && !!n.leaseExpiresAt && new Date(n.leaseExpiresAt).getTime() - Date.now() < 3 * DAY;

function connectionHealth(connection: Connection | null | undefined): { tone: Tone; label: string; seal: string } {
  if (!connection) return { tone: 'bad', label: '尚未连接', seal: '断' };
  if (connection.pollingPausedAt) return { tone: 'warn', label: '同步已暂停', seal: '停' };
  if (connection.status !== 'ACTIVE') return { tone: 'bad', label: '需要重新授权', seal: '断' };
  if (connection.lastSyncedAt && Date.now() - new Date(connection.lastSyncedAt).getTime() > 10 * 60000) return { tone: 'warn', label: '同步延迟', seal: '缓' };
  return { tone: 'ok', label: '连接正常', seal: '通' };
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
  // Real-PC mode does not register stock ordering until PC offers a purchase API (404); stop polling and explain instead.
  const [stockOff, setStockOff] = useState(false);
  const stock = useLoad(signal => api.stockOrders(signal), [], stockOff ? undefined : 8000);
  useEffect(() => { if (stock.error instanceof OwnlineApiError && stock.error.status === 404) setStockOff(true); }, [stock.error]);
  const shop = useLoad(signal => api.agentShop(signal), []);
  const messages = useLoad(signal => api.pcMessages(undefined, signal), [], 20000);
  const connection = pc.data?.connection;
  const health = connectionHealth(connection);
  const list = numbers.data ?? [];
  const reload = () => { pc.reload(); numbers.reload(); stock.reload(); shop.reload(); messages.reload(); };

  const alerts: AlertItem[] = [];
  if (pc.data && health.tone !== 'ok') alerts.push({ key: 'conn', tone: health.tone, icon: health.tone === 'bad' ? XCircle : PauseCircle, title: health.label, desc: health.tone === 'bad' ? '号码和短信暂时无法同步，请重新授权 PinClode' : '同步没有按时完成，号码和短信可能不是最新', href: '/agent/connection' });
  const pending = list.filter(n => n.status === 'PENDING').length;
  if (pending) alerts.push({ key: 'pending', tone: 'warn', icon: TimerReset, title: '号码待处理', desc: '过了保留期，等待管理员满冷却期后重新上架', count: pending, unit: '个号码', href: '/agent/inventory?status=PENDING' });
  const ending = list.filter(soon).length;
  if (ending) alerts.push({ key: 'soon', tone: 'warn', icon: CalendarClock, title: '已售号码 3 天内到期', desc: '到期后号主进入 7 天保留期', count: ending, unit: '个号码', href: '/agent/inventory?status=SOON' });
  const held = list.filter(n => n.status === 'HELD').length;
  if (held) alerts.push({ key: 'held', tone: 'info', icon: Clock3, title: '号码在保留期', desc: '号主仍可续费，期间不会再卖', count: held, unit: '个号码', href: '/agent/inventory?status=HELD' });
  const failed = (stock.data ?? []).filter(o => o.status === 'FAILED' && Date.now() - new Date(o.createdAt).getTime() < 7 * DAY).length;
  if (failed) alerts.push({ key: 'stock', tone: 'bad', icon: AlertTriangle, title: '进货失败', desc: '近 7 天有进货单没有完成，可以查看原因后重新进货', count: failed, unit: '张进货单', href: '/agent/stock?status=FAILED' });
  if (shop.data === null) alerts.push({ key: 'shop', tone: 'mute', icon: Store, title: '还没有店铺', desc: '店铺由管理员开设，开设后可以在这里编辑资料', href: '/agent/settings' });
  else if (shop.data?.status === 'SUSPENDED') alerts.push({ key: 'shop', tone: 'bad', icon: Store, title: '店铺已停用', desc: '店铺页面对外显示"页面不存在"', href: '/agent/settings' });
  alerts.sort((a, b) => ['bad', 'warn', 'info', 'mute', 'ok', 'seal'].indexOf(a.tone) - ['bad', 'warn', 'info', 'mute', 'ok', 'seal'].indexOf(b.tone));

  const search = (term: string): PaletteHit[] => {
    const d = digits(term);
    if (d.length < 2) return [];
    return list.filter(n => digits(n.number).includes(d)).slice(0, 6).map(n => ({ key: n.id, label: formatPhone(n.number), sub: `${statusLabel(n)}${n.leaseExpiresAt ? ` · 到期 ${formatTime(n.leaseExpiresAt)}` : ''}`, href: `/agent/inventory?numberId=${n.id}`, icon: Smartphone }));
  };
  const groups = NAV.map(g => ({ ...g, items: g.items.map(item => item.path === '/agent' ? { ...item, badge: alerts.filter(a => a.tone === 'bad' || a.tone === 'warn').length || undefined } : item) }));
  const ctx = { pc, numbers, stock, stockOff, shop, messages, name, alerts, health };
  const pages: Record<string, ReactNode> = {
    '/agent': <Overview {...ctx} />, '/agent/inventory': <Inventory {...ctx} />, '/agent/stock': <Stock {...ctx} />,
    '/agent/messages': <Messages pcSession={pc.data} />, '/agent/connection': <ConnectionPage pc={pc} />, '/agent/settings': <SettingsPage shop={shop} numbers={list} />,
  };
  return <ConsoleShell area="代理工作台" brandHref="/agent" groups={groups} current={pages[path] ? path : '/agent'} alerts={alerts} onRefresh={reload} search={search}
    user={{ name, sub: `PINCLODE${connection ? ` · ${connection.externalAccountId}` : ''}` }} onLogout={() => void logout()}
    status={<div className="oc-status"><strong><i className="oc-status-dot" data-tone={health.tone} aria-hidden="true" />{health.label}</strong>
      <span>最近同步 · {connection?.lastSyncedAt ? formatTime(connection.lastSyncedAt).slice(5) : '—'}</span><span>{pc.data ? `${pc.data.numbers.length} 个号码来自你的 PC` : '正在读取连接…'}</span></div>}>
    {pages[path] ?? <Empty icon={AlertTriangle} title="页面不存在" action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent">回到总览</a>} />}
  </ConsoleShell>;
}

type Ctx = {
  pc: ReturnType<typeof useLoad<PcSession>>; numbers: ReturnType<typeof useLoad<AgentNumber[]>>; stock: ReturnType<typeof useLoad<StockOrder[]>>;
  shop: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.agentShop>>>>; messages: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.pcMessages>>>>;
  name: string; alerts: AlertItem[]; health: ReturnType<typeof connectionHealth>; stockOff: boolean;
};

// ---------------------------------------------------------------- 总览
function Overview({ numbers, stock, stockOff, shop, messages, name, alerts, health }: Ctx) {
  useTitle('代理总览');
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
    <PageHead eyebrow={<>{todayLine()} · {shop.data ? shop.data.profile.name : shop.data === null ? '尚未开店' : '代理'}</>}
      title={<>{greeting()}，<em>{name}</em></>}
      lead={!list ? '正在汇总你的号码和短信…' : urgent ? <>有 <b>{urgent}</b> 项问题会影响收码，建议先处理。</> : alerts.length ? '没有紧急问题，下面有几项可以留意。' : '一切正常，号码和短信都在按时同步。'}
      actions={<><a className="ol-btn ol-btn-ghost ol-btn-md" href="/agent/messages"><MessageSquare size={15} aria-hidden="true" />取码</a><a className="ol-btn ol-btn-primary ol-btn-md" href="/agent/stock"><PackagePlus size={15} aria-hidden="true" />进货</a></>} />
    <div className="oc-kpis">
      <Kpi label="号码总数" icon={Smartphone} value={list ? total : undefined} href="/agent/inventory" side={list && total ? <Ring value={sold / total * 100} tone="seal" label={`已售占比 ${Math.round(sold / total * 100)}%`} /> : undefined} foot={list && <span>已售占比 · 含保留期与锁定</span>} />
      <Kpi label="在售号码" icon={CheckCircle2} tone="ok" value={list ? count('AVAILABLE') : undefined} href="/agent/inventory?status=AVAILABLE" foot={list && (count('LOCKED') ? <Pill tone="info">{count('LOCKED')} 个正被买家锁定</Pill> : <span>官方站可选号码</span>)} />
      <Kpi label="已售号码" icon={ShieldCheck} tone="seal" value={list ? count('LEASED') : undefined} href="/agent/inventory?status=LEASED" foot={list && (list.filter(soon).length ? <Pill tone="warn">{list.filter(soon).length} 个 3 天内到期</Pill> : <span>号主正在使用</span>)} />
      <Kpi label="近 7 天短信" icon={MessageSquare} tone="info" value={msgs ? week.reduce((s, r) => s + r.value, 0) : undefined} href="/agent/messages" side={<Sparkline values={week.map(r => r.value)} />} foot={msgs && <span>其中 {codes} 条带验证码</span>} />
    </div>
    <div className="oc-grid">
      <Panel span={7} title="待处理" desc="按影响程度排序，点击直接定位">{!list ? <SkeletonRows /> :
        <AlertList items={alerts} empty={<><Seal chars="安" size={52} /><b>没有需要处理的问题</b><span>号码、连接和进货都正常。新的问题会第一时间出现在这里。</span></>} />}</Panel>
      <Panel span={5} title="号码状态" desc={`共 ${total} 个号码`} action={<a href="/agent/inventory">查看</a>}>{!list ? <SkeletonRows /> : <>
        <div className="oc-big"><b>{total ? Math.round(count('AVAILABLE') / total * 100) : 0}%</b><span>在售比例</span></div>
        <StackBar rows={distribution} /><Legend rows={distribution} /></>}</Panel>
    </div>
    <div className="oc-grid">
      <Panel span={8} title="短信趋势" desc="按收到时间统计最近的短信" action={<Segmented label="时间范围" value={range} onChange={setRange} options={[{ value: 7, label: '7 天' }, { value: 14, label: '14 天' }, { value: 30, label: '30 天' }]} />}>
        {!msgs ? <SkeletonRows rows={5} /> : <>
          <div className="oc-chart-stats"><div><b>{trendTotal}</b><span>条短信</span></div><div><b>{(trendTotal / range).toFixed(1)}</b><span>日均</span></div><div><b>{health.label}</b><span>连接</span></div></div>
          {trendTotal ? <Bars key={range} rows={trend} unit=" 条" /> : <Empty icon={MessageSquare} title="这段时间没有短信" desc="号码收到短信后，趋势会显示在这里。" />}</>}
      </Panel>
      <Panel span={4} title="区号分布" desc="在售 / 全部" action={<a href="/agent/stock">补货</a>}>{!list ? <SkeletonRows /> : areas.length ? <div className="oc-rows">
        {areas.map(([area, row]) => <div key={area} className="oc-row-bar"><span className="oc-num">{area}</span><Track value={row.total ? row.available / row.total * 100 : 0} tone={row.available ? 'ok' : 'warn'} /><b>{row.available}/{row.total}</b></div>)}
      </div> : <Empty icon={Smartphone} title="还没有号码" action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent/stock">去进货</a>} />}</Panel>
    </div>
    <div className="oc-grid">
      <Panel span={7} title="最新短信" desc="自己连接下所有号码" action={<a href="/agent/messages">全部短信</a>} pad={false}>
        {!msgs ? <div className="oc-panel-body"><SkeletonRows /></div> : msgs.length ? <div className="oc-feed">{msgs.slice(0, 5).map(m => <MessageRow key={m.id} m={m} ago={ago} />)}</div>
          : <Empty icon={MessageSquare} title="还没有短信" />}</Panel>
      <Panel span={5} title="进货动态" action={<a href="/agent/stock">全部进货单</a>}>{stockOff ? <Empty icon={Truck} title="在线进货暂未开通" desc="请在 PC 后台买号，号码会自动同步到库存。" /> : !stock.data ? <SkeletonRows /> : stock.data.length ? <div className="oc-rows">
        {stock.data.slice(0, 5).map(o => <StockLine key={o.id} o={o} ago={ago} />)}</div>
        : <Empty icon={Truck} title="还没有进货单" action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent/stock">第一次进货</a>} />}</Panel>
    </div>
  </>;
}

function StockLine({ o, ago }: { o: StockOrder; ago: (v: string) => string }) {
  const s = STOCK[o.status];
  return <div style={{ display: 'grid', gap: 6 }}>
    <div className="ol-row" style={{ justifyContent: 'space-between' }}><span><b className="oc-num">{o.areaCode ?? '不限区号'}</b> · {o.quantity} 个</span><Pill tone={s.tone}>{s.label}</Pill></div>
    <div className="ol-row" style={{ justifyContent: 'space-between', fontSize: 12, color: 'var(--ol-muted)' }}>
      <span className="oc-steps" data-tone={s.tone}>{[1, 2, 3].map(i => <i key={i} data-on={i < s.step || (i === s.step && (o.status === 'SUCCEEDED' || o.status === 'FAILED')) || undefined} data-run={i === s.step && o.status !== 'SUCCEEDED' && o.status !== 'FAILED' || undefined} />)}</span>
      <span>{o.status === 'SUCCEEDED' ? `到号 ${o.delivered}/${o.quantity}` : o.status === 'FAILED' ? (o.failureReason ?? '失败') : '处理中'} · {ago(o.createdAt)}</span></div>
  </div>;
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
  useTitle('号码库存');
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
  const chips = [{ value: '' as InvFilter, label: '全部', count: list.length },
    ...(Object.keys(STATUS) as OwnlineNumberStatus[]).map(s => ({ value: s as InvFilter, label: STATUS[s].label, tone: STATUS[s].tone, count: list.filter(n => n.status === s).length })).filter(c => c.count),
    { value: 'SOON' as InvFilter, label: '3 天内到期', tone: 'bad' as Tone, count: list.filter(soon).length }];
  const detail = list.find(n => n.id === selected);
  const pcNumber = detail ? pc.data?.numbers.find(p => digits(p.phoneNumber) === digits(detail.number)) : undefined;
  const select = (id: string) => {
    setSelected(id);
    if (window.matchMedia('(max-width: 1180px)').matches) window.setTimeout(() => document.getElementById('oc-number-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };
  return <>
    <PageHead eyebrow="资源" title="号码库存" lead="号码来自你自己的 PC 连接。在售号码会出现在官方站或你的店铺；已售号码显示号主的到期时间。"
      actions={<><Button variant="ghost" onClick={numbers.reload}><RefreshCw size={15} aria-hidden="true" />刷新</Button>
        <Button variant="ghost" disabled={!rows.length} onClick={() => exportCsv('ownline-numbers.csv', [['号码', '区号', '状态', '已售到期'], ...rows.map(n => [n.number, n.area, statusLabel(n), n.leaseExpiresAt ?? ''])])}><Download size={15} aria-hidden="true" />导出</Button>
        <a className="ol-btn ol-btn-primary ol-btn-md" href="/agent/stock"><PackagePlus size={15} aria-hidden="true" />进货</a></>} />
    <div className="oc-split">
      <section className="oc-panel">
        <div className="oc-toolbar">
          <Chips label="按状态筛选" items={chips} value={filter} onChange={setFilter} />
          <span className="oc-grow" />
          {areas.length > 1 && <select className="oc-select" aria-label="区号" value={area} onChange={event => setArea(event.target.value)}><option value="">全部区号</option>{areas.map(a => <option key={a} value={a}>{a}</option>)}</select>}
          <select className="oc-select" aria-label="排序" value={sort} onChange={event => setSort(event.target.value as typeof sort)}><option value="number">按号码</option><option value="expiry">按到期时间</option></select>
          <SearchField value={term} onChange={setTerm} placeholder="搜索号码" />
        </div>
        {numbers.error ? <div className="oc-panel-body"><ErrorBox error={numbers.error} onRetry={numbers.reload} /></div> : !numbers.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> :
          paged.visible.length ? <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>号码</th><th>状态</th><th>已售到期</th><th /></tr></thead>
            <tbody>{paged.visible.map(n => <tr key={n.id} data-clickable tabIndex={0} aria-selected={selected === n.id} onClick={() => select(n.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(n.id); } }}>
              <td><span className="oc-num">{formatPhone(n.number)}</span><span className="oc-cell-sub">区号 {n.area ?? '—'}</span></td>
              <td><Dot tone={STATUS[n.status].tone}>{statusLabel(n)}</Dot></td>
              <td>{n.leaseExpiresAt ? <ExpiryTag at={n.leaseExpiresAt} /> : <span className="ol-muted">—</span>}</td>
              <td style={{ textAlign: 'right' }}><a className="ol-btn ol-btn-quiet ol-btn-sm" href={`/agent/messages?numberId=${pc.data?.numbers.find(p => digits(p.phoneNumber) === digits(n.number))?.id ?? n.id}`} onClick={event => event.stopPropagation()}>看码</a></td>
            </tr>)}</tbody></table></div>
            : <Empty icon={Smartphone} title={list.length ? '没有匹配的号码' : '还没有号码'} desc={list.length ? '换个筛选条件，或清空搜索。' : '进货成功后，号码会在下一次同步时出现在这里。'}
              action={list.length ? <Button size="sm" variant="ghost" onClick={() => { setFilter(''); setArea(''); setTerm(''); }}>清除筛选</Button> : <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent/stock">去进货</a>} />}
        <Pager page={paged.page} pages={paged.pages} total={paged.total} unit="个号码" onPage={paged.setPage} />
      </section>
      <aside id="oc-number-detail" className="oc-panel oc-sticky">{detail ? <NumberDetail key={detail.id} n={detail} pcNumberId={pcNumber?.id} pcExpires={pcNumber?.resourceExpiresAt ?? null} />
        : <Empty icon={Smartphone} title="选择一个号码" desc="查看号码状态、到期时间和最近收到的短信。" />}</aside>
    </div>
  </>;
}

function ExpiryTag({ at }: { at: string }) {
  const days = Math.ceil((new Date(at).getTime() - Date.now()) / DAY);
  return <span title={formatTime(at)}>{days <= 0 ? <Pill tone="warn">已到期</Pill> : days <= 3 ? <Pill tone="bad">剩 {days} 天</Pill> : <span className="oc-mono" style={{ fontSize: 13 }}>{formatTime(at).slice(0, 10)} · 剩 {days} 天</span>}</span>;
}

function NumberDetail({ n, pcNumberId, pcExpires }: { n: AgentNumber; pcNumberId?: string; pcExpires: string | null }) {
  const id = pcNumberId ?? n.id;
  const recent = useLoad(signal => api.pcMessages(id, signal), [id], 20000);
  const ago = useAgo();
  const s = STATUS[n.status];
  return <>
    <header className="oc-detail-head"><span className="oc-eyebrow">区号 {n.area ?? '—'} · 号码详情</span><span className="oc-num">{formatPhone(n.number)}</span>
      <div className="ol-row" style={{ marginTop: 10 }}><Dot tone={s.tone}>{s.label}</Dot>{n.leaseExpiresAt && <ExpiryTag at={n.leaseExpiresAt} />}</div></header>
    <div className="oc-panel-body">
      {n.status === 'LEASED' && <Notice tone="info">号码已售出，号主租期内收到的短信只投给号主。你仍可以在这里看到自己连接上的短信。</Notice>}
      {n.status === 'UNAVAILABLE' && n.unavailableReason && <Notice tone="bad">{UNAVAILABLE[n.unavailableReason].hint}</Notice>}
      {n.status === 'PENDING' && <Notice tone="warn">号码过了保留期，正在等待管理员满冷却期后重新上架，期间不会再卖。</Notice>}
      <dl className="oc-facts" style={{ marginTop: 14 }}>
        <dt>状态</dt><dd>{statusLabel(n)}</dd>
        <dt>号主到期</dt><dd>{n.leaseExpiresAt ? formatTime(n.leaseExpiresAt) : '—'}</dd>
        <dt>PC 有效期</dt><dd>{pcExpires ? formatTime(pcExpires) : 'PC 未提供'}</dd>
      </dl>
      <div className="ol-row" style={{ marginTop: 16 }}><a className="ol-btn ol-btn-primary ol-btn-sm" href={`/agent/messages?numberId=${id}`}><MessageSquare size={14} aria-hidden="true" />去取码</a></div>
      <p className="oc-section-label">最近短信</p>
      {!recent.data ? <SkeletonRows rows={3} /> : recent.data.length ? <div className="oc-rows">{recent.data.slice(0, 4).map(m => <div key={m.id} className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <span style={{ minWidth: 0, flex: 1 }}><span className="ol-muted" style={{ fontSize: 12 }}>{m.sender} · {ago(m.receivedAt)}</span><span style={{ display: 'block', fontSize: 13, overflowWrap: 'anywhere' }}>{m.body.slice(0, 60)}{m.body.length > 60 ? '…' : ''}</span></span>
        {m.verificationCode && <CodePill code={m.verificationCode} />}</div>)}</div> : <p className="ol-muted" style={{ fontSize: 13 }}>还没有短信</p>}
    </div>
  </>;
}

// ---------------------------------------------------------------- 进货
const QUICK_AREAS = ['213', '310', '415', '646', '212', '305', '312', '512', '702', '206'];
function Stock({ stock, numbers, stockOff }: Ctx) {
  useTitle('进货');
  const statusParam = useQueryParam('status');
  const [filter, setFilter] = useState<StockOrder['status'] | ''>((statusParam as StockOrder['status']) || '');
  const [form, setForm] = useState<{ areaCode: string; quantity: number }>({ areaCode: '', quantity: 5 });
  const [state, setState] = useState<{ busy: boolean; error?: unknown; ok?: boolean }>({ busy: false });
  const ago = useAgo();
  const areaValid = !form.areaCode || /^[2-9]\d{2}$/.test(form.areaCode);
  const orders = stock.data ?? [];
  const mine = [...new Set((numbers.data ?? []).map(n => n.area).filter(Boolean) as string[])];
  const quick = [...new Set([...mine, ...QUICK_AREAS])].slice(0, 10);
  const submit = async () => {
    const input: OwnlineStockInput = { country: 'us', quantity: form.quantity, ...(form.areaCode ? { areaCode: form.areaCode } : {}) };
    setState({ busy: true });
    try { await api.createStock(input); setState({ busy: false, ok: true }); stock.reload(); window.setTimeout(() => setState(s => ({ ...s, ok: false })), 4000); } catch (error) { setState({ busy: false, error }); }
  };
  const rows = orders.filter(o => !filter || o.status === filter);
  const paged = usePaged(rows, 10, filter);
  const delivered = orders.filter(o => o.status === 'SUCCEEDED').reduce((s, o) => s + o.delivered, 0);
  const running = orders.filter(o => o.status === 'SUBMITTED' || o.status === 'PROCESSING').length;
  const done = orders.filter(o => o.status === 'SUCCEEDED' || o.status === 'FAILED');
  const rate = done.length ? done.filter(o => o.status === 'SUCCEEDED').length / done.length * 100 : 0;
  if (stockOff) return <>
    <PageHead eyebrow="资源" title="进货" lead="在线进货需要 PC 提供买号接口，目前尚未开通。" />
    <Panel span={12} title="在线进货暂未开通"><Empty icon={PackagePlus} title="请先在 PC 后台购买号码" desc="在 PC 后台买到的号码会在下一次同步时自动进入号码库存，无需在这里操作。PC 开放买号接口后，这里会自动启用。"
      action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent/inventory">查看号码库存</a>} /></Panel>
  </>;
  return <>
    <PageHead eyebrow="资源" title="进货" lead="向 PC 下单买号，买卡、写卡由 PC 完成。成功后号码会在下一次同步时进入库存。进货费用由 PC 从你的账户扣除，本站不记录成本。" />
    <div className="oc-kpis">
      <Kpi label="进货单" icon={Truck} value={stock.data ? orders.length : undefined} foot={<span>全部进货记录</span>} />
      <Kpi label="处理中" icon={Radio} tone="info" value={stock.data ? running : undefined} foot={<span>每 8 秒自动刷新</span>} />
      <Kpi label="累计到号" icon={CheckCircle2} tone="ok" value={stock.data ? delivered : undefined} suffix="个" foot={<span>成功进货的号码数</span>} />
      <Kpi label="成功率" icon={ShieldCheck} tone={rate >= 80 || !done.length ? 'ok' : 'warn'} value={stock.data ? Math.round(rate) : undefined} suffix="%" side={done.length ? <Ring value={rate} tone={rate >= 80 ? 'ok' : 'warn'} /> : undefined} foot={<span>已结束的 {done.length} 张进货单</span>} />
    </div>
    <div className="oc-grid">
      <Panel span={4} title="新进货单" desc="美国号码，一次 1–20 个">
        <div className="ol-stack">
          <div className="ol-field"><span>区号</span>
            <div className="oc-area-pick"><button type="button" className="oc-chip" aria-pressed={!form.areaCode} onClick={() => setForm({ ...form, areaCode: '' })}>不限</button>
              {quick.map(a => <button key={a} type="button" className="oc-chip" aria-pressed={form.areaCode === a} onClick={() => setForm({ ...form, areaCode: a })}>{a}</button>)}</div>
            <input className="ol-input ol-mono" inputMode="numeric" maxLength={3} placeholder="或输入其他区号，例如 917" value={form.areaCode} onChange={event => setForm({ ...form, areaCode: event.target.value.replace(/\D/g, '') })} aria-label="区号" />
            {!areaValid && <small style={{ color: 'var(--ol-bad)' }}>区号是 3 位数字，首位 2–9</small>}</div>
          <div className="ol-field"><span>数量</span>
            <div className="oc-qty"><button type="button" className="oc-icon" aria-label="减少" disabled={form.quantity <= 1} onClick={() => setForm({ ...form, quantity: form.quantity - 1 })}>−</button>
              <input type="range" min={1} max={20} value={form.quantity} onChange={event => setForm({ ...form, quantity: Number(event.target.value) })} aria-label="数量" />
              <output>{form.quantity}</output></div></div>
          <div className="oc-summary">将向 PC 进货 <b>{form.quantity}</b> 个{form.areaCode ? <> 区号 <b>{form.areaCode}</b> 的</> : '不限区号的'}美国号码。</div>
          {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : state.ok ? <Notice tone="good">已提交，正在处理</Notice> : null}
          <Button size="lg" disabled={state.busy || !areaValid} onClick={() => void submit()}>{state.busy ? '正在提交…' : '提交进货'}</Button>
        </div>
      </Panel>
      <section className="oc-panel" style={{ gridColumn: 'span 8' }}>
        <div className="oc-toolbar"><Chips label="按状态筛选" value={filter} onChange={setFilter} items={[{ value: '', label: '全部', count: orders.length },
          ...(Object.keys(STOCK) as StockOrder['status'][]).map(s => ({ value: s, label: STOCK[s].label, tone: STOCK[s].tone, count: orders.filter(o => o.status === s).length })).filter(c => c.count)]} /></div>
        {stock.error ? <div className="oc-panel-body"><ErrorBox error={stock.error} onRetry={stock.reload} /></div> : !stock.data ? <div className="oc-panel-body"><SkeletonRows rows={5} /></div> : !paged.visible.length ? <Empty icon={Truck} title="还没有进货单" desc="在左边填好区号和数量，提交后会显示在这里。" /> :
          <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>时间</th><th>区号</th><th>数量</th><th>进度</th><th>状态</th><th>说明</th></tr></thead>
            <tbody>{paged.visible.map(o => { const s = STOCK[o.status]; return <tr key={o.id}>
              <td><span className="oc-cell-main" style={{ fontWeight: 500 }}>{ago(o.createdAt)}</span><span className="oc-cell-sub">{formatTime(o.createdAt)}</span></td>
              <td className="oc-num">{o.areaCode ?? '不限'}</td><td>{o.quantity}</td>
              <td style={{ minWidth: 120 }}>{o.status === 'SUCCEEDED' ? <Track value={o.delivered / o.quantity * 100} tone="ok" /> : <span className="oc-steps" data-tone={s.tone}>{[1, 2, 3].map(i => <i key={i} data-on={i < s.step || (o.status === 'FAILED' && i === 3) || undefined} data-run={i === s.step && o.status !== 'FAILED' || undefined} />)}</span>}</td>
              <td><Pill tone={s.tone}>{s.label}</Pill></td>
              <td className="ol-muted" style={{ whiteSpace: 'normal', minWidth: 140 }}>{o.status === 'FAILED' ? o.failureReason : o.status === 'SUCCEEDED' ? `已到 ${o.delivered} 个` : '处理中，请稍候'}</td></tr>; })}</tbody></table></div>}
        <Pager page={paged.page} pages={paged.pages} total={paged.total} unit="张进货单" onPage={paged.setPage} />
      </section>
    </div>
  </>;
}

// ---------------------------------------------------------------- 短信取码
function Messages({ pcSession }: { pcSession: PcSession | undefined }) {
  useTitle('短信取码');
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
    <PageHead eyebrow="工具" title="短信取码" lead="自己连接下的号码收到的短信。等待新验证码时页面会加快刷新；本站只收不发。"
      actions={<Button variant={waiting ? 'ghost' : 'primary'} onClick={() => void toggleWait()}><Radio size={15} aria-hidden="true" />{waiting ? `停止等待 · ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}` : '等待新验证码'}</Button>} />
    {waitError ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(waitError)}</Notice></div> : null}
    <section className="oc-panel">
      <div className="oc-toolbar">
        <select className="oc-select" aria-label="号码" value={numberId} onChange={event => { setNumberId(event.target.value); window.history.replaceState(null, '', event.target.value ? `/agent/messages?numberId=${event.target.value}` : '/agent/messages'); }}>
          <option value="">全部号码（{numbersList.length}）</option>{numbersList.map(n => <option key={n.id} value={n.id}>{formatPhone(n.phoneNumber)}</option>)}</select>
        <button type="button" className="oc-chip" aria-pressed={codesOnly} onClick={() => setCodesOnly(v => !v)}><KeyRound size={13} aria-hidden="true" />只看验证码</button>
        <span className="oc-grow" />
        {waiting && <Pill tone="info"><Radio size={12} aria-hidden="true" />正在等待新短信</Pill>}
        <SearchField value={term} onChange={setTerm} placeholder="搜索内容、发送方或号码" />
      </div>
      {messages.error ? <div className="oc-panel-body"><ErrorBox error={messages.error} onRetry={messages.reload} /></div> : !messages.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : paged.visible.length ? <div className="oc-feed">{paged.visible.map(m => <MessageRow key={m.id} m={m} ago={ago} fresh={fresh.has(m.id)} />)}</div>
          : <Empty icon={MessageSquare} title={messages.data.length ? '没有匹配的短信' : '还没有短信'} desc={messages.data.length ? '换个关键词或取消"只看验证码"。' : '号码收到短信后会出现在这里，可以点上方"等待新验证码"。'} />}
      <Pager page={paged.page} pages={paged.pages} total={paged.total} unit="条短信" onPage={paged.setPage} />
    </section>
  </>;
}

// ---------------------------------------------------------------- PC 连接
function ConnectionPage({ pc }: { pc: Ctx['pc'] }) {
  useTitle('PC 连接');
  const [error, setError] = useState<unknown>(null);
  const ago = useAgo();
  const reauthorize = async () => { try { window.location.assign((await api.pcAuthStart('REAUTHORIZE')).authorizeUrl); } catch (failure) { setError(failure); } };
  const connection = pc.data?.connection;
  const health = connectionHealth(connection);
  return <>
    <PageHead eyebrow="工具" title="PC 连接" lead="本站用你的 PinClode 授权读取号码和短信。只收不发，本站不会用你的号码发送短信。"
      actions={<Button variant="ghost" onClick={() => void reauthorize()}><KeyRound size={15} aria-hidden="true" />重新授权</Button>} />
    {error ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(error)}</Notice></div> : null}
    {pc.error ? <ErrorBox error={pc.error} onRetry={pc.reload} /> : !pc.data ? <Panel><SkeletonRows rows={5} /></Panel> : !connection ? <Panel><Empty icon={Cable} title="还没有连接" desc="授权 PinClode 后，号码和短信会自动同步到这里。" action={<Button onClick={() => void reauthorize()}>授权 PinClode</Button>} /></Panel> : <>
      <div className="oc-grid">
        <Panel span={7}><div className="oc-conn" data-tone={health.tone}>
          <div className="oc-conn-seal"><b>{health.seal}</b></div>
          <div><h2>{health.label}</h2><p>{health.tone === 'ok' ? '号码和短信正在按时同步。' : health.tone === 'warn' ? '同步没有按时完成，数据可能不是最新。' : '授权已失效，请重新授权 PinClode。'}</p>
            <div className="ol-row" style={{ marginTop: 12 }}><Pill tone="mute">账号 {connection.externalAccountId}</Pill><Pill tone={connection.enabledCapabilities.includes('NUMBER_LEASE') ? 'ok' : 'warn'}>{connection.enabledCapabilities.includes('NUMBER_LEASE') ? '整号收码已开启' : '整号收码未开启'}</Pill></div>
            {connection.problem && <div style={{ marginTop: 12 }}><Notice tone="warn">问题代码：<span className="oc-mono">{connection.problem}</span></Notice></div>}</div>
          <div className="oc-conn-stats">
            <div><b>{pc.data.numbers.length}</b><span>同步到的号码</span></div>
            <div><b>{ago(connection.lastSyncedAt)}</b><span>上次同步</span></div>
            <div><b>{connection.refreshExpiresAt ? Math.max(0, Math.ceil((new Date(connection.refreshExpiresAt).getTime() - Date.now()) / DAY)) : '—'}<small style={{ fontSize: 14, marginLeft: 4, color: 'var(--ol-muted)' }}>天</small></b><span>授权剩余</span></div>
            <div><b>{pc.data.numbers.filter(n => !n.resourceExpiresAt).length}</b><span>长期有效号码</span></div>
          </div>
        </div></Panel>
        <Panel span={5} title="同步时间线"><dl className="oc-facts">
          <dt>上次同步</dt><dd title={formatTime(connection.lastSyncedAt)}>{ago(connection.lastSyncedAt)}</dd>
          <dt>下次同步</dt><dd title={formatTime(connection.nextPollAt)}>{connection.nextPollAt ? ago(connection.nextPollAt) : '—'}</dd>
          <dt>访问令牌</dt><dd title={formatTime(connection.accessExpiresAt)}>{connection.accessExpiresAt ? `${ago(connection.accessExpiresAt)}到期` : '—'}</dd>
          <dt>授权有效至</dt><dd>{formatTime(connection.refreshExpiresAt)}</dd>
          <dt>同步暂停</dt><dd>{connection.pollingPausedAt ? formatTime(connection.pollingPausedAt) : '否'}</dd>
          <dt>号码数</dt><dd>{pc.data.numbers.length}</dd>
        </dl></Panel>
      </div>
      <Panel title="说明"><div className="oc-rows" style={{ fontSize: 14, color: 'var(--ol-ink-2)' }}>
        <span>· 授权只用于读取号码列表和收到的短信，本站没有发送短信的入口。</span>
        <span>· 号码在 PC 侧到期或被移除后，会在下一次同步时从库存里消失。</span>
        <span>· 授权失效时，已售号码的号主暂时收不到新短信，请尽快重新授权。</span>
      </div></Panel>
    </>}
  </>;
}

// ---------------------------------------------------------------- 店铺与设置
const THEMES: [OwnlineShopProfileInput['theme'], string][] = [['teal', '墨绿'], ['ink', '墨黑'], ['amber', '琥珀'], ['rose', '朱砂'], ['violet', '紫藤'], ['slate', '黛蓝']];
function SettingsPage({ shop, numbers }: { shop: Ctx['shop']; numbers: AgentNumber[] }) {
  useTitle('店铺与设置');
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
    <PageHead eyebrow="店铺" title="店铺与设置" lead="店铺只展示、不下单。买家在店铺看到号码后联系你，在站外完成交易。右侧是实时预览。"
      actions={shop.data ? <a className="ol-btn ol-btn-ghost ol-btn-md" href={`/s/${shop.data.slug}`} target="_blank" rel="noreferrer"><Store size={15} aria-hidden="true" />打开店铺</a> : undefined} />
    {shop.error ? <ErrorBox error={shop.error} onRetry={shop.reload} /> : shop.loading && !shop.data ? <Panel><SkeletonRows rows={6} /></Panel>
      : !shop.data ? <Panel><Empty icon={Store} title="还没有店铺" desc="店铺由管理员开设，开设后可以在这里编辑资料。" /></Panel> : form && <div className="oc-grid">
        <Panel span={6} title="店铺资料" action={shop.data.status === 'ACTIVE' ? <Pill tone="ok">营业中</Pill> : <Pill tone="bad">已停用</Pill>}><div className="ol-stack">
          <label className="ol-field"><span>店铺名称</span><input className="ol-input" maxLength={30} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /><small>{form.name.length}/30</small></label>
          <label className="ol-field"><span>简介</span><textarea className="ol-textarea" maxLength={200} value={form.intro} onChange={event => setForm({ ...form, intro: event.target.value })} /><small>{form.intro.length}/200</small></label>
          <label className="ol-field"><span>联系方式说明</span><textarea className="ol-textarea" maxLength={500} value={form.contact} onChange={event => setForm({ ...form, contact: event.target.value })} /><small>纯文本，网址不会变成链接 · {form.contact.length}/500</small></label>
          <label className="ol-field"><span>页脚文字</span><input className="ol-input" maxLength={100} value={form.footer} onChange={event => setForm({ ...form, footer: event.target.value })} /></label>
          <div className="ol-field"><span>主题色</span><div className="oc-swatches">{THEMES.map(([value, label]) => <button key={value} type="button" className="oc-swatch ol-shop" data-theme-preset={value} aria-pressed={form.theme === value} onClick={() => setForm({ ...form, theme: value })}><i />{label}</button>)}</div></div>
          {state.ok && <Notice tone="good">已保存</Notice>}{state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
          <div className="ol-row"><Button disabled={state.busy || form.name.trim().length < 2 || !dirty} onClick={() => void save()}>{state.busy ? '正在保存…' : '保存'}</Button>{dirty && <Button variant="ghost" onClick={() => setForm({ ...shop.data!.profile })}>撤销修改</Button>}</div>
        </div></Panel>
        <Panel span={6} title="实时预览" desc="买家打开店铺时看到的样子">
          <div className="oc-preview ol-shop" data-theme-preset={form.theme}>
            <div className="oc-preview-bar"><i /><i /><i /><span>/s/{shop.data.slug}</span></div>
            <div className="oc-preview-body">
              <h3>{form.name || '店铺名称'}</h3>
              {form.intro && <p>{form.intro}</p>}
              <p style={{ fontWeight: 600, color: 'var(--ol-text)', marginTop: 18 }}>可选号码</p>
              {areas.length ? <div className="oc-preview-areas">{areas.map(([a, c]) => <span key={a}>{a}<small>{c} 个可选</small></span>)}</div> : <p>暂时没有可选号码。</p>}
              <p style={{ fontWeight: 600, color: 'var(--ol-text)', marginTop: 18 }}>联系店主</p>
              <p>{form.contact || '店主暂未填写联系方式。'}</p>
              <p style={{ marginTop: 18, paddingTop: 12, borderTop: '1px dashed var(--ol-line)', textAlign: 'center', fontSize: 12 }}>{form.footer || form.name}</p>
            </div>
          </div>
        </Panel>
      </div>}
  </>;
}

// ---------------------------------------------------------------- 登录
function AgentLogin({ signedIn, admin }: { signedIn: boolean; admin: boolean }) {
  useTitle('代理登录');
  const [error, setError] = useState<unknown>(null);
  const start = async () => {
    setError(null);
    try { window.location.assign((await api.pcAuthStart('AGENT_LOGIN')).authorizeUrl); } catch (failure) { setError(failure); }
  };
  return <div className="ol-app"><main className="ol-main ol-narrow" style={{ paddingTop: 'clamp(40px, 10vh, 110px)' }}>
    <div className="ol-card" style={{ padding: 'clamp(24px, 5vw, 44px)' }}>
      <div className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div><span className="oc-eyebrow" style={{ fontFamily: 'var(--ol-brush-font)', letterSpacing: '0.25em', color: 'var(--ol-seal)' }}>OwnLine · 代理</span>
          <h1 style={{ fontSize: 'clamp(30px, 5vw, 44px)', marginTop: 8 }}>代理工作台</h1></div>
        <Seal chars="代理" size={64} stamp />
      </div>
      <p className="ol-muted" style={{ marginTop: 14 }}>代理使用 PinClode 账号登录，只能查看自己 PC 连接下的号码和短信。{admin ? '当前登录的是管理员账号，管理员请使用管理后台。' : signedIn ? '当前登录的不是代理账号。' : ''}</p>
      <ol style={{ margin: '22px 0 0', paddingLeft: 20, display: 'grid', gap: 6, color: 'var(--ol-ink-2)' }}><li>前往 PinClode 登录</li><li>确认授权</li><li>自动回到代理工作台</li></ol>
      {error ? <div style={{ marginTop: 14 }}><Notice tone="bad">{errorText(error)}</Notice></div> : null}
      <div className="ol-row" style={{ marginTop: 22 }}>{admin ? <a className="ol-btn ol-btn-primary ol-btn-lg" href="/admin">进入管理后台</a> : null}<Button size="lg" variant={admin ? 'ghost' : undefined} onClick={() => void start()}>{admin ? '换代理账号登录' : '使用 PinClode 登录'}</Button><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/">返回首页</a></div>
    </div>
  </main></div>;
}

