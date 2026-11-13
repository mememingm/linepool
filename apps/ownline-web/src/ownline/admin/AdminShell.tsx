import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle, BadgeCheck, CalendarClock, Cable, CheckCircle2, Coins, Download, Gift, LayoutDashboard, PackagePlus, ReceiptText, RefreshCw, Repeat,
  RotateCcw, Send, ShieldAlert, Smartphone, Store, TimerReset, Truck, UserPlus, Users as UsersIcon, XCircle,
} from 'lucide-react';
import type { OwnlineAdminNumber, OwnlineNumberStatus } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { loginHref, logout, useSession } from '../session';
import { Button, Card, ErrorBox, Field, Loading, Modal, Notice, formatPhone, formatTime, go, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import { ConsoleLoading, ConsoleShell, type NavGroup, type PaletteHit } from '../console/Shell';
import {
  AlertList, Bars, Chips, Dot, Empty, Kpi, Legend, PageHead, Pager, Panel, Pill, Ring, SearchField, Segmented, SkeletonRows, Sparkline, StackBar, Track,
  exportCsv, greeting, todayLine, useAgo, useDaily, usePaged, useQueryParam, type AlertItem, type StackRow, type Tone,
} from '../console/kit';

const NAV: NavGroup[] = [
  { label: '经营', items: [
    { path: '/admin', label: '总览', icon: LayoutDashboard, desc: '今天的经营情况和待办' },
    { path: '/admin/orders', label: '订单', icon: ReceiptText, desc: '租号、续费和叠加包订单' },
    { path: '/admin/users', label: '用户', icon: UsersIcon, desc: '注册用户和积分发放' },
  ] },
  { label: '资源', items: [
    { path: '/admin/numbers', label: '号码', icon: Smartphone, desc: '所有号码与重新上架' },
    { path: '/admin/stock', label: '进货单', icon: Truck, desc: '代理向 PC 进货的记录' },
    { path: '/admin/shops', label: '店铺', icon: Store, desc: '官方店铺与代理店铺' },
  ] },
  { label: '运维', items: [
    { path: '/admin/connections', label: 'PC 连接', icon: Cable, desc: '每个连接的同步状态' },
    { path: '/admin/deliveries', label: '投递记录', icon: Send, desc: '短信是否投给了当时的号主' },
  ] },
];
const PAGES = NAV.flatMap(g => g.items);
export function isOwnlineAdminPath(path: string) { return PAGES.some(page => page.path === path); }

const STATUS: Record<OwnlineNumberStatus, { label: string; tone: Tone }> = {
  AVAILABLE: { label: '可售', tone: 'ok' }, LOCKED: { label: '锁定', tone: 'info' }, LEASED: { label: '已租', tone: 'seal' },
  HELD: { label: '保留期', tone: 'warn' }, PENDING: { label: '待处理', tone: 'warn' }, UNAVAILABLE: { label: '不可用', tone: 'bad' },
};
const KIND = { RENT: { label: '租号', tone: 'seal' as Tone, icon: Smartphone }, RENEW: { label: '续费', tone: 'info' as Tone, icon: Repeat }, SMS_PACK: { label: '叠加包', tone: 'ok' as Tone, icon: Gift } };
const ORDER_STATUS = { COMPLETED: { label: '已完成', tone: 'ok' as Tone }, PENDING: { label: '处理中', tone: 'info' as Tone }, FAILED: { label: '失败', tone: 'bad' as Tone } };
const STOCK = { SUBMITTED: { label: '已提交', tone: 'info' as Tone }, PROCESSING: { label: '处理中', tone: 'info' as Tone }, SUCCEEDED: { label: '成功', tone: 'ok' as Tone }, FAILED: { label: '失败', tone: 'bad' as Tone } };
const OUTCOME = { DELIVERED: { label: '已投递', tone: 'ok' as Tone }, NO_LEASE: { label: '当时无号主', tone: 'mute' as Tone }, RETRYING: { label: '重试中', tone: 'info' as Tone }, FAILED: { label: '投递失败', tone: 'bad' as Tone } };
const DAY = 86400000;
type AdminOrder = Awaited<ReturnType<typeof api.adminOrders>>['items'][number];

export default function AdminShell({ path }: { path: string }) {
  const { session, refresh } = useSession();
  useEffect(() => { if (session.status === 'anonymous') go(loginHref(), true); }, [session]);
  if (session.status === 'loading' || session.status === 'anonymous') return <ConsoleLoading />;
  if (session.status === 'error') return <div className="ol-app"><main className="ol-main"><ErrorBox error={session.error} onRetry={refresh} /></main></div>;
  if (session.user.role !== 'ADMIN') return <div className="ol-app"><main className="ol-main ol-narrow"><Card title="无访问权限"><p className="ol-muted">当前账号不能访问管理后台。</p><p style={{ marginTop: 12 }}><a href="/">返回首页</a></p></Card></main></div>;
  return <AdminConsole path={path} name={session.user.displayName} />;
}

function AdminConsole({ path, name }: { path: string; name: string }) {
  const overview = useLoad(signal => api.adminOverview(signal), [], 30000);
  const [tick, setTick] = useState(0);
  const o = overview.data;
  const alerts: AlertItem[] = [];
  if (o?.deliveryFailed) alerts.push({ key: 'delivery', tone: 'bad', icon: ShieldAlert, title: '短信投递失败', desc: '号主可能没收到短信，需要检查后重试', count: o.deliveryFailed, unit: '条', href: '/admin/deliveries?outcome=FAILED' });
  if (o?.numbers.PENDING) alerts.push({ key: 'pending', tone: 'warn', icon: TimerReset, title: '号码待处理', desc: '过了保留期，满冷却期后可以手动重新上架', count: o.numbers.PENDING, unit: '个号码', href: '/admin/numbers?status=PENDING' });
  if (o?.expiringSoon) alerts.push({ key: 'soon', tone: 'warn', icon: CalendarClock, title: '号码 3 天内到期', desc: '到期后进入 7 天保留期，号主可以续费', count: o.expiringSoon, unit: '个号码', href: '/admin/numbers?status=LEASED' });
  if (o?.stockProcessing) alerts.push({ key: 'stock', tone: 'info', icon: Truck, title: '进货单处理中', desc: '代理向 PC 进货，完成后号码自动入库', count: o.stockProcessing, unit: '张', href: '/admin/stock' });
  const search = (term: string): PaletteHit[] => {
    const t = term.trim();
    if (t.length < 2) return [];
    const d = t.replace(/\D/g, '');
    return [
      ...(d.length >= 3 ? [{ key: 'n', label: `在号码中搜索 "${d}"`, sub: '号码列表', href: `/admin/numbers?search=${encodeURIComponent(d)}`, icon: Smartphone }] : []),
      { key: 'o', label: `在订单中搜索 "${t}"`, sub: '订单号或号码', href: `/admin/orders?search=${encodeURIComponent(t)}`, icon: ReceiptText },
      { key: 'u', label: `在用户中搜索 "${t}"`, sub: '邮箱、昵称或 U 编号', href: `/admin/users?search=${encodeURIComponent(t)}`, icon: UsersIcon },
    ];
  };
  const groups = NAV.map(g => ({ ...g, items: g.items.map(item => item.path === '/admin' ? { ...item, badge: alerts.filter(a => a.tone !== 'info').length || undefined } : item) }));
  const pages: Record<string, ReactNode> = {
    '/admin': <Overview overview={overview} alerts={alerts} name={name} />, '/admin/users': <Users />, '/admin/numbers': <Numbers counts={o?.numbers} />, '/admin/orders': <Orders />,
    '/admin/stock': <Stock />, '/admin/shops': <Shops />, '/admin/connections': <Connections />, '/admin/deliveries': <Deliveries />,
  };
  return <ConsoleShell area="管理后台" brandHref="/admin" groups={groups} current={pages[path] ? path : '/admin'} alerts={alerts} search={search}
    onRefresh={() => { overview.reload(); setTick(v => v + 1); }} user={{ name, sub: '管理员' }} onLogout={() => void logout()}
    status={<div className="oc-status"><strong><i className="oc-status-dot" data-tone={alerts.some(a => a.tone === 'bad') ? 'bad' : alerts.length ? 'warn' : 'ok'} aria-hidden="true" />{alerts.some(a => a.tone === 'bad') ? '有紧急事项' : alerts.length ? `${alerts.length} 项待办` : '运行正常'}</strong>
      <span>今日订单 · {o ? o.today.rentals + o.today.renewals + o.today.packs : '—'}</span><span>今日消耗积分 · {o?.today.points ?? '—'}</span></div>}>
    <div key={tick} style={{ display: 'contents' }}>{pages[path] ?? <Empty icon={AlertTriangle} title="页面不存在" action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/admin">回到总览</a>} />}</div>
  </ConsoleShell>;
}

// ---------------------------------------------------------------- 总览
function Overview({ overview, alerts, name }: { overview: ReturnType<typeof useLoad<Awaited<ReturnType<typeof api.adminOverview>>>>; alerts: AlertItem[]; name: string }) {
  useTitle('总览');
  const recent = useLoad(signal => api.adminOrders({}, signal), [], 60000);
  const [range, setRange] = useState<7 | 14 | 30>(14);
  const [metric, setMetric] = useState<'orders' | 'points'>('orders');
  const o = overview.data;
  const orders = recent.data?.items;
  const done = orders?.filter(x => x.status === 'COMPLETED');
  const trend = useDaily(done, x => x.createdAt, range, x => metric === 'points' ? x.points : 1);
  const spark = useDaily(done, x => x.createdAt, 7);
  const sparkPts = useDaily(done, x => x.createdAt, 7, x => x.points);
  const trendTotal = trend.reduce((s, r) => s + r.value, 0);
  const best = trend.reduce((top, r) => r.value > top.value ? r : top, trend[0]!);
  const totalNumbers = o ? Object.values(o.numbers).reduce((s, v) => s + (v ?? 0), 0) : 0;
  const distribution: StackRow[] = o ? (Object.keys(STATUS) as OwnlineNumberStatus[]).map(s => ({ key: s, label: STATUS[s].label, value: o.numbers[s] ?? 0, tone: STATUS[s].tone })).filter(r => r.value) : [];
  const kinds: StackRow[] = (Object.keys(KIND) as (keyof typeof KIND)[]).map(k => ({ key: k, label: KIND[k].label, value: done?.filter(x => x.kind === k).length ?? 0, tone: KIND[k].tone }));
  const leased = o ? (o.numbers.LEASED ?? 0) + (o.numbers.HELD ?? 0) + (o.numbers.LOCKED ?? 0) : 0;
  const urgent = alerts.filter(a => a.tone === 'bad').length;
  return <>
    <PageHead eyebrow={todayLine()} title={<>{greeting()}，<em>{name}</em></>}
      lead={!o ? '正在汇总今天的经营情况…' : urgent ? <>有 <b>{urgent}</b> 项紧急事项需要处理。</> : alerts.length ? '没有紧急事项，下面有几项待办。' : '一切正常，今天还没有需要处理的事。'}
      actions={<><a className="ol-btn ol-btn-ghost ol-btn-md" href="/admin/orders"><ReceiptText size={15} aria-hidden="true" />全部订单</a><a className="ol-btn ol-btn-primary ol-btn-md" href="/admin/users"><Coins size={15} aria-hidden="true" />发放积分</a></>} />
    {overview.error && !o ? <ErrorBox error={overview.error} onRetry={overview.reload} /> : <>
      <div className="oc-kpis">
        <Kpi label="今日租号" icon={Smartphone} tone="seal" value={o?.today.rentals} href="/admin/orders?kind=RENT" side={<Sparkline values={spark.map(r => r.value)} />} foot={<span>近 7 天完成 {spark.reduce((s, r) => s + r.value, 0)} 单</span>} />
        <Kpi label="今日续费" icon={Repeat} tone="info" value={o?.today.renewals} href="/admin/orders?kind=RENEW" foot={<span>保留期内续费同一号码</span>} />
        <Kpi label="今日叠加包" icon={Gift} tone="ok" value={o?.today.packs} href="/admin/orders?kind=SMS_PACK" foot={<span>额度用完后加购</span>} />
        <Kpi label="今日消耗积分" icon={Coins} tone="warn" value={o?.today.points} side={<Sparkline values={sparkPts.map(r => r.value)} />} foot={<span>近 7 天 {sparkPts.reduce((s, r) => s + r.value, 0)} 积分</span>} />
      </div>
      <div className="oc-grid">
        <Panel span={7} title="待处理" desc="按影响程度排序，点击直接定位">{!o ? <SkeletonRows /> :
          <AlertList items={alerts} empty={<><Seal chars="安" size={52} /><b>没有待办</b><span>投递、号码和进货都正常。新的事项会第一时间出现在这里。</span></>} />}</Panel>
        <Panel span={5} title="号码状态" desc={`共 ${totalNumbers} 个号码`} action={<a href="/admin/numbers">查看</a>}>{!o ? <SkeletonRows /> : <>
          <div className="ol-row" style={{ justifyContent: 'space-between', marginBottom: 14 }}><div className="oc-big" style={{ margin: 0 }}><b>{o.numbers.AVAILABLE ?? 0}</b><span>个可售</span></div>
            {totalNumbers > 0 && <Ring value={leased / totalNumbers * 100} tone="seal" label={`租出占比 ${Math.round(leased / totalNumbers * 100)}%`} />}</div>
          <StackBar rows={distribution} /><Legend rows={distribution} /></>}</Panel>
      </div>
      <div className="oc-grid">
        <Panel span={8} title="订单趋势" desc="按最近的已完成订单统计，本机时区"
          action={<div className="ol-row"><Segmented label="指标" value={metric} onChange={setMetric} options={[{ value: 'orders', label: '订单' }, { value: 'points', label: '积分' }]} />
            <Segmented label="时间范围" value={range} onChange={setRange} options={[{ value: 7, label: '7 天' }, { value: 14, label: '14 天' }, { value: 30, label: '30 天' }]} /></div>}>
          {!orders ? <SkeletonRows rows={5} /> : <>
            <div className="oc-chart-stats"><div><b>{trendTotal}</b><span>{metric === 'points' ? '积分' : '订单数'}</span></div><div><b>{(trendTotal / range).toFixed(1)}</b><span>日均</span></div>
              <div><b>{best?.value ? best.tip : '—'}</b><span>最多的一天{best?.value ? ` · ${best.value}` : ''}</span></div></div>
            {trendTotal ? <Bars key={`${range}${metric}`} rows={trend} unit={metric === 'points' ? ' 积分' : ' 单'} /> : <Empty icon={ReceiptText} title="这段时间还没有订单" />}</>}
        </Panel>
        <Panel span={4} title="订单构成" desc="最近订单里各类型的占比">{!orders ? <SkeletonRows /> : <>
          <div className="oc-big"><b>{done?.length ?? 0}</b><span>笔已完成</span></div><StackBar rows={kinds} /><Legend rows={kinds} /></>}</Panel>
      </div>
      <Panel title="最近订单" desc="买家用积分产生的订单" action={<a href="/admin/orders">全部订单</a>} pad={false}>
        {!o ? <div className="oc-panel-body"><SkeletonRows /></div> : o.recentOrders.length ? <OrderTable rows={o.recentOrders} /> : <Empty icon={ReceiptText} title="还没有订单" />}</Panel>
    </>}
  </>;
}

function OrderTable({ rows }: { rows: AdminOrder[] }) {
  const ago = useAgo();
  return <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>订单号</th><th>买家</th><th>类型</th><th>号码</th><th>内容</th><th>积分</th><th>状态</th><th>时间</th></tr></thead>
    <tbody>{rows.map(order => { const k = KIND[order.kind]; const s = ORDER_STATUS[order.status]; return <tr key={order.id}>
      <td className="oc-mono">{order.orderNo}</td><td>{order.buyer}</td><td><Dot tone={k.tone}>{k.label}</Dot></td><td className="oc-num">{formatPhone(order.number)}</td>
      <td>{order.planDays ? `${order.planDays} 天` : order.packSize ? `${order.packSize} 条` : '—'}</td><td className="oc-num">{order.points}</td><td><Pill tone={s.tone}>{s.label}</Pill></td>
      <td title={formatTime(order.createdAt)}>{ago(order.createdAt)}</td></tr>; })}</tbody></table></div>;
}

/** Cursor pages from a list endpoint, accumulated with "加载更多". */
function useCursorList<T>(load: (cursor: string | null, signal?: AbortSignal) => Promise<{ items: T[]; nextCursor: string | null }>, deps: unknown[]) {
  const first = useLoad(signal => load(null, signal), deps);
  const [extra, setExtra] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setExtra([]); setCursor(first.data?.nextCursor ?? null); }, [first.data]);
  const more = async () => {
    if (!cursor) return;
    setBusy(true);
    try { const next = await load(cursor); setExtra(e => [...e, ...next.items]); setCursor(next.nextCursor); } finally { setBusy(false); }
  };
  return { ...first, items: first.data ? [...first.data.items, ...extra] : undefined, hasMore: !!cursor, more, busy };
}
function More({ list }: { list: { hasMore: boolean; busy: boolean; more: () => Promise<void> } }) {
  return list.hasMore ? <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={list.busy} onClick={() => void list.more()}>{list.busy ? '正在加载…' : '加载更多'}</Button></div> : null;
}

// ---------------------------------------------------------------- 用户
function Users() {
  useTitle('用户');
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
    <PageHead eyebrow="经营" title="用户" lead="注册用户和积分余额。内测期间由管理员发放积分，买家看到的说明是“官方发放积分”。" />
    <div className="oc-kpis">
      <Kpi label="已加载用户" icon={UsersIcon} value={users.items ? items.length : undefined} foot={<span>{users.hasMore ? '还有更多，可在下方加载' : '全部用户'}</span>} />
      <Kpi label="积分余额合计" icon={Coins} tone="warn" value={users.items ? balance : undefined} foot={<span>以上用户的积分余额</span>} />
      <Kpi label="有号码的用户" icon={Smartphone} tone="seal" value={users.items ? items.filter(u => u.leases > 0).length : undefined} foot={<span>至少租过一个号码</span>} />
      <Kpi label="近 7 天注册" icon={UserPlus} tone="ok" value={users.items ? items.filter(u => Date.now() - new Date(u.createdAt).getTime() < 7 * DAY).length : undefined} foot={<span>以上用户中</span>} />
    </div>
    <section className="oc-panel">
      <div className="oc-toolbar"><span className="ol-muted" style={{ fontSize: 13 }}>点击“加积分”给用户发放积分，需要二次确认</span><span className="oc-grow" /><SearchField value={term} onChange={setTerm} placeholder="搜索邮箱、昵称或 U 编号" /></div>
      {users.error ? <div className="oc-panel-body"><ErrorBox error={users.error} onRetry={users.reload} /></div> : !users.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={UsersIcon} title="没有用户" desc={search ? '换个关键词试试。' : undefined} /> :
        <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>用户</th><th>邮箱</th><th>积分</th><th>号码</th><th>注册</th><th /></tr></thead>
          <tbody>{items.map(user => <tr key={user.id}>
            <td><div className="ol-row" style={{ flexWrap: 'nowrap' }}><span className="oc-avatar" style={{ width: 30, height: 30, fontSize: 14 }} aria-hidden="true">{user.displayName.slice(0, 1)}</span>
              <span><span className="oc-cell-main">{user.displayName}</span><span className="oc-cell-sub oc-mono">U{user.publicNo.replace(/^U/, '')}</span></span></div></td>
            <td>{user.email}</td>
            <td style={{ minWidth: 130 }}><span className="oc-num">{user.balance}</span><Track value={user.balance / maxBalance * 100} tone="warn" /></td>
            <td>{user.leases ? <Pill tone="seal">{user.leases} 个</Pill> : <span className="ol-muted">—</span>}</td>
            <td title={formatTime(user.createdAt)}>{ago(user.createdAt)}</td>
            <td style={{ textAlign: 'right' }}><Button size="sm" variant="ghost" onClick={() => setGrant({ id: user.id, label: `U${user.publicNo.replace(/^U/, '')} ${user.displayName}`, balance: user.balance })}><Coins size={13} aria-hidden="true" />加积分</Button></td></tr>)}</tbody></table></div>}
      <More list={users} />
    </section>
    {grant && <GrantModal target={grant} onClose={() => setGrant(null)} onDone={() => { setGrant(null); users.reload(); }} />}
  </>;
}

function GrantModal({ target, onClose, onDone }: { target: { id: string; label: string; balance: number }; onClose: () => void; onDone: () => void }) {
  const [points, setPoints] = useState(500);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => { setState({ busy: true }); try { await api.grantPoints(target.id, points, reason.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title="加积分" desc={target.label} seal="积" onClose={onClose} footer={<><Button variant="ghost" onClick={confirm ? () => setConfirm(false) : onClose}>{confirm ? '返回修改' : '取消'}</Button>
    {confirm ? <Button disabled={state.busy} onClick={() => void submit()}>确认发放</Button> : <Button disabled={points < 1 || reason.trim().length < 3} onClick={() => setConfirm(true)}>下一步</Button>}</>}>
    {confirm ? <div className="ol-stack"><div className="ol-row" style={{ justifyContent: 'center', gap: 18 }}><Seal chars="发放" size={64} stamp /><div><p className="ol-muted">{target.label}</p>
      <p className="oc-num" style={{ fontSize: 28 }}>{target.balance} → {target.balance + points}</p></div></div>
      <Notice tone="warn">将给 {target.label} 加 {points} 积分。买家看到的说明是“官方发放积分”，原因只记入审计。</Notice></div> : <>
      <Field label="积分"><input className="ol-input" type="number" min={1} max={100000} value={points} onChange={event => setPoints(Number(event.target.value) || 0)} /></Field>
      <div className="oc-area-pick">{[100, 200, 500, 1000].map(v => <button key={v} type="button" className="oc-chip" aria-pressed={points === v} onClick={() => setPoints(v)}>{v}</button>)}</div>
      <Field label="原因（只记入审计）"><input className="ol-input" value={reason} onChange={event => setReason(event.target.value)} placeholder="例如：内测体验" /></Field></>}
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

// ---------------------------------------------------------------- 号码
function Numbers({ counts }: { counts?: Partial<Record<OwnlineNumberStatus, number>> }) {
  useTitle('号码');
  const statusParam = useQueryParam('status');
  const searchParam = useQueryParam('search');
  const [status, setStatus] = useState<OwnlineNumberStatus | ''>((statusParam as OwnlineNumberStatus) || '');
  const [term, setTerm] = useState(searchParam);
  const [search, setSearch] = useState(searchParam);
  useEffect(() => { if (statusParam) setStatus(statusParam as OwnlineNumberStatus); }, [statusParam]);
  useEffect(() => { const t = window.setTimeout(() => setSearch(term.replace(/[^\d+]/g, '')), 300); return () => window.clearTimeout(t); }, [term]);
  const numbers = useCursorList((cursor, signal) => api.adminNumbers({ status: status || undefined, search, cursor }, signal), [status, search]);
  const [relist, setRelist] = useState<OwnlineAdminNumber | null>(null);
  const total = counts ? Object.values(counts).reduce((s, v) => s + (v ?? 0), 0) : undefined;
  const chips = [{ value: '' as OwnlineNumberStatus | '', label: '全部', count: total },
    ...(Object.keys(STATUS) as OwnlineNumberStatus[]).map(s => ({ value: s as OwnlineNumberStatus | '', label: STATUS[s].label, tone: STATUS[s].tone, count: counts?.[s] ?? 0 }))];
  const items = numbers.items ?? [];
  return <>
    <PageHead eyebrow="资源" title="号码" lead="所有店铺连接上的号码。过了保留期的号码进入待处理，不会自动再卖；满冷却期后可以手动重新上架，上一任号主的短信不会给新号主看。"
      actions={<Button variant="ghost" disabled={!items.length} onClick={() => exportCsv('ownline-admin-numbers.csv', [['号码', '区号', '状态', '店铺', '号主', '到期', '释放时间', '可重新上架'], ...items.map(n => [n.number, n.area, STATUS[n.status].label, n.shop, n.owner ? `${n.owner.publicNo} ${n.owner.displayName}` : '', n.leaseExpiresAt, n.releasedAt, n.relistAvailableAt])])}><Download size={15} aria-hidden="true" />导出</Button>} />
    <section className="oc-panel">
      <div className="oc-toolbar"><Chips label="按状态筛选" items={chips} value={status} onChange={setStatus} /><span className="oc-grow" /><SearchField value={term} onChange={setTerm} placeholder="搜索号码" /></div>
      {numbers.error ? <div className="oc-panel-body"><ErrorBox error={numbers.error} onRetry={numbers.reload} /></div> : !numbers.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={Smartphone} title="没有号码" desc="换个状态或清空搜索。" /> :
        <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>号码</th><th>状态</th><th>店铺</th><th>号主</th><th>到期</th><th>冷却期</th><th /></tr></thead>
          <tbody>{items.map(item => <tr key={item.id}>
            <td><span className="oc-num">{formatPhone(item.number)}</span><span className="oc-cell-sub">区号 {item.area ?? '—'}</span></td>
            <td><Dot tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Dot></td>
            <td>{item.shop ?? '—'}</td><td>{item.owner ? <><span className="oc-cell-main" style={{ fontWeight: 500 }}>{item.owner.displayName}</span><span className="oc-cell-sub oc-mono">{item.owner.publicNo}</span></> : <span className="ol-muted">—</span>}</td>
            <td>{formatTime(item.leaseExpiresAt)}</td>
            <td style={{ minWidth: 140 }}>{item.status === 'PENDING' ? <Cooldown released={item.releasedAt} until={item.relistAvailableAt} /> : <span className="ol-muted">—</span>}</td>
            <td style={{ textAlign: 'right' }}>{item.status === 'PENDING' && <Button size="sm" variant="ghost" onClick={() => setRelist(item)}><RotateCcw size={13} aria-hidden="true" />重新上架</Button>}</td></tr>)}</tbody></table></div>}
      <More list={numbers} />
    </section>
    {relist && <RelistModal item={relist} onClose={() => setRelist(null)} onDone={() => { setRelist(null); numbers.reload(); }} />}
  </>;
}

function Cooldown({ released, until }: { released: string | null; until: string | null }) {
  if (!until) return <span className="ol-muted">—</span>;
  const end = new Date(until).getTime();
  const start = released ? new Date(released).getTime() : end - 30 * DAY;
  const ratio = Math.min(1, Math.max(0, (Date.now() - start) / Math.max(1, end - start)));
  const left = Math.ceil((end - Date.now()) / DAY);
  return <div title={`冷却期到 ${formatTime(until)}`} style={{ display: 'grid', gap: 4 }}><span style={{ fontSize: 12.5 }}>{left > 0 ? `还差 ${left} 天` : <b style={{ color: 'var(--ol-good)' }}>可以重新上架</b>}</span><Track value={ratio * 100} tone={left > 0 ? 'warn' : 'ok'} /></div>;
}

function RelistModal({ item, onClose, onDone }: { item: OwnlineAdminNumber; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const early = item.relistAvailableAt ? new Date(item.relistAvailableAt).getTime() > Date.now() : false;
  const submit = async () => { setState({ busy: true }); try { await api.relist(item.id, reason.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={`重新上架 ${formatPhone(item.number)}`} desc="号码会重新出现在可选列表里" seal="复" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>取消</Button><Button disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>重新上架</Button></>}>
    <Cooldown released={item.releasedAt} until={item.relistAvailableAt} />
    <p>上一任号主的短信不会给新号主看。</p>
    {early && <Notice tone="warn">冷却期到 {formatTime(item.relistAvailableAt)} 才结束，现在提交会被拒绝。</Notice>}
    <Field label="原因（只记入审计）"><textarea className="ol-textarea" rows={2} value={reason} placeholder="至少 3 个字" onChange={event => setReason(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

// ---------------------------------------------------------------- 订单
function Orders() {
  useTitle('订单');
  const kindParam = useQueryParam('kind');
  const searchParam = useQueryParam('search');
  const [kind, setKind] = useState<keyof typeof KIND | ''>((kindParam as keyof typeof KIND) || '');
  const [term, setTerm] = useState(searchParam);
  const [search, setSearch] = useState(searchParam);
  useEffect(() => { if (kindParam) setKind(kindParam as keyof typeof KIND); }, [kindParam]);
  useEffect(() => { const t = window.setTimeout(() => setSearch(term.trim()), 300); return () => window.clearTimeout(t); }, [term]);
  const orders = useCursorList((cursor, signal) => api.adminOrders({ search, kind: kind || undefined, cursor }, signal), [search, kind]);
  const items = (orders.items ?? []).filter(o => !kind || o.kind === kind);
  const points = items.filter(o => o.status === 'COMPLETED').reduce((s, o) => s + o.points, 0);
  return <>
    <PageHead eyebrow="经营" title="订单" lead="买家用积分产生的租号、续费和叠加包订单。"
      actions={<Button variant="ghost" disabled={!items.length} onClick={() => exportCsv('ownline-orders.csv', [['订单号', '买家', '类型', '号码', '天数', '条数', '积分', '状态', '时间'], ...items.map(o => [o.orderNo, o.buyer, KIND[o.kind].label, o.number, o.planDays, o.packSize, o.points, ORDER_STATUS[o.status].label, o.createdAt])])}><Download size={15} aria-hidden="true" />导出</Button>} />
    <section className="oc-panel">
      <div className="oc-toolbar">
        <Chips label="按类型筛选" value={kind} onChange={setKind} items={[{ value: '', label: '全部' }, ...(Object.keys(KIND) as (keyof typeof KIND)[]).map(k => ({ value: k as keyof typeof KIND | '', label: KIND[k].label, tone: KIND[k].tone }))]} />
        <span className="oc-grow" />{orders.items && <span className="ol-muted" style={{ fontSize: 13 }}>已加载 {items.length} 笔 · 完成 {points} 积分</span>}
        <SearchField value={term} onChange={setTerm} placeholder="搜索订单号或号码" />
      </div>
      {orders.error ? <div className="oc-panel-body"><ErrorBox error={orders.error} onRetry={orders.reload} /></div> : !orders.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={ReceiptText} title="没有订单" desc={search || kind ? '换个条件试试。' : undefined} /> : <OrderTable rows={items} />}
      <More list={orders} />
    </section>
  </>;
}

// ---------------------------------------------------------------- 进货单
function Stock() {
  useTitle('进货单');
  const stock = useLoad(signal => api.adminStockOrders(signal), [], 10000);
  const [filter, setFilter] = useState<keyof typeof STOCK | ''>('');
  const ago = useAgo();
  const all = stock.data ?? [];
  const rows = all.filter(o => !filter || o.status === filter);
  const paged = usePaged(rows, 15, filter);
  const byAgent = useMemo(() => {
    const map = new Map<string, number>();
    for (const o of all) if (o.status === 'SUCCEEDED') map.set(o.agent, (map.get(o.agent) ?? 0) + o.delivered);
    return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  }, [all]);
  const maxAgent = Math.max(1, ...byAgent.map(([, v]) => v));
  return <>
    <PageHead eyebrow="资源" title="进货单" lead="代理向 PC 进货的记录。进货费用由 PC 结算，本站不记录成本。" />
    <div className="oc-kpis">
      <Kpi label="进货单" icon={Truck} value={stock.data ? all.length : undefined} />
      <Kpi label="处理中" icon={PackagePlus} tone="info" value={stock.data ? all.filter(o => o.status === 'SUBMITTED' || o.status === 'PROCESSING').length : undefined} foot={<span>每 10 秒自动刷新</span>} />
      <Kpi label="累计到号" icon={CheckCircle2} tone="ok" value={stock.data ? all.filter(o => o.status === 'SUCCEEDED').reduce((s, o) => s + o.delivered, 0) : undefined} suffix="个" />
      <Kpi label="失败" icon={XCircle} tone={all.some(o => o.status === 'FAILED') ? 'bad' : undefined} value={stock.data ? all.filter(o => o.status === 'FAILED').length : undefined} href={undefined} />
    </div>
    <div className="oc-grid">
      <section className="oc-panel" style={{ gridColumn: 'span 8' }}>
        <div className="oc-toolbar"><Chips label="按状态筛选" value={filter} onChange={setFilter} items={[{ value: '', label: '全部', count: all.length }, ...(Object.keys(STOCK) as (keyof typeof STOCK)[]).map(s => ({ value: s as keyof typeof STOCK | '', label: STOCK[s].label, tone: STOCK[s].tone, count: all.filter(o => o.status === s).length })).filter(c => c.count)]} /></div>
        {stock.error ? <div className="oc-panel-body"><ErrorBox error={stock.error} onRetry={stock.reload} /></div> : !stock.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !paged.visible.length ? <Empty icon={Truck} title="还没有进货单" /> :
          <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>时间</th><th>代理</th><th>区号</th><th>数量</th><th>到号</th><th>状态</th><th>说明</th></tr></thead>
            <tbody>{paged.visible.map(o => <tr key={o.id}><td title={formatTime(o.createdAt)}>{ago(o.createdAt)}</td><td>{o.agent}</td><td className="oc-num">{o.areaCode ?? '不限'}</td><td>{o.quantity}</td>
              <td style={{ minWidth: 110 }}>{o.status === 'SUCCEEDED' ? <Track value={o.delivered / o.quantity * 100} tone="ok" /> : <span className="ol-muted">—</span>}</td>
              <td><Pill tone={STOCK[o.status].tone}>{STOCK[o.status].label}</Pill></td><td className="ol-muted" style={{ whiteSpace: 'normal', minWidth: 140 }}>{o.failureReason ?? (o.status === 'SUCCEEDED' ? `已到 ${o.delivered} 个` : '')}</td></tr>)}</tbody></table></div>}
        <Pager page={paged.page} pages={paged.pages} total={paged.total} unit="张进货单" onPage={paged.setPage} />
      </section>
      <Panel span={4} title="代理到号排行" desc="成功进货的号码数">{!stock.data ? <SkeletonRows /> : byAgent.length ? <div className="oc-rows">
        {byAgent.map(([agent, v], i) => <div key={agent} className="oc-row-bar" style={{ gridTemplateColumns: '24px minmax(0, 1fr) 40px' }}><span className="oc-num" style={{ color: i === 0 ? 'var(--ol-seal)' : undefined }}>{i + 1}</span>
          <span style={{ display: 'grid', gap: 4 }}><span style={{ fontSize: 13, color: 'var(--ol-text)' }}>{agent}</span><Track value={v / maxAgent * 100} tone={i === 0 ? 'seal' : 'ok'} /></span><b>{v}</b></div>)}</div>
        : <Empty icon={Truck} title="还没有成功的进货" />}</Panel>
    </div>
  </>;
}

// ---------------------------------------------------------------- 店铺
function Shops() {
  useTitle('店铺');
  const shops = useLoad(signal => api.adminShops(signal));
  const [opening, setOpening] = useState(false);
  const [suspend, setSuspend] = useState<{ id: string; name: string } | null>(null);
  const items = shops.data?.items ?? [];
  return <>
    <PageHead eyebrow="资源" title="店铺" lead="官方店铺卖自营号码，在官方站可以直接下单；代理店铺是白标展示页，只展示、不下单。" actions={<Button onClick={() => setOpening(true)} disabled={!shops.data}><Store size={15} aria-hidden="true" />开设店铺</Button>} />
    {shops.error ? <ErrorBox error={shops.error} onRetry={shops.reload} /> : !shops.data ? <Panel><SkeletonRows rows={5} /></Panel> : !items.length ? <Panel><Empty icon={Store} title="还没有店铺" action={<Button onClick={() => setOpening(true)}>开设第一家店铺</Button>} /></Panel> :
      <div className="oc-cards">{items.map((shop, i) => <article key={shop.id} className="oc-shopcard" data-off={shop.status !== 'ACTIVE' || undefined} style={{ animationDelay: `${i * 50}ms`, ['--shop' as string]: shop.kind === 'OFFICIAL' ? 'var(--ol-seal)' : 'var(--ol-ink)' }}>
        <div className="ol-row" style={{ justifyContent: 'space-between' }}><Pill tone={shop.kind === 'OFFICIAL' ? 'seal' : 'mute'}>{shop.kind === 'OFFICIAL' ? '官方店铺' : '代理店铺'}</Pill>{shop.status === 'ACTIVE' ? <Dot tone="ok">营业中</Dot> : <Dot tone="mute">已停用</Dot>}</div>
        <h3>{shop.name ?? '官方店铺'}</h3>
        <div className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'flex-end' }}>
          <div><span className="ol-muted" style={{ fontSize: 12 }}>代理</span><div>{shop.agent}</div></div>
          <div style={{ textAlign: 'right' }}><span className="ol-muted" style={{ fontSize: 12 }}>可售号码</span><div className="oc-num" style={{ fontSize: 30 }}>{shop.available}</div></div></div>
        <div className="ol-row" style={{ justifyContent: 'space-between', paddingTop: 10, borderTop: '1px dashed var(--ol-line)' }}>
          {shop.slug ? <a className="oc-mono" style={{ fontSize: 13 }} href={`/s/${shop.slug}`} target="_blank" rel="noreferrer">/s/{shop.slug}</a> : <span className="ol-muted" style={{ fontSize: 13 }}>在官方站销售</span>}
          {shop.status === 'ACTIVE' && <Button size="sm" variant="ghost" onClick={() => setSuspend({ id: shop.id, name: shop.name ?? '官方店铺' })}>停用</Button>}</div>
      </article>)}</div>}
    {opening && shops.data && <OpenShopModal agents={shops.data.agents} onClose={() => setOpening(false)} onDone={() => { setOpening(false); shops.reload(); }} />}
    {suspend && <SuspendModal shop={suspend} onClose={() => setSuspend(null)} onDone={() => { setSuspend(null); shops.reload(); }} />}
  </>;
}

function OpenShopModal({ agents, onClose, onDone }: { agents: { id: string; name: string; hasShop: boolean }[]; onClose: () => void; onDone: () => void }) {
  const free = agents.filter(agent => !agent.hasShop);
  const [form, setForm] = useState({ agentId: free[0]?.id ?? '', kind: 'AGENT' as 'AGENT' | 'OFFICIAL', slug: '', name: '', reason: '' });
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => {
    setState({ busy: true });
    try {
      await api.openShop({ agentId: form.agentId, kind: form.kind, reason: form.reason.trim(),
        ...(form.kind === 'AGENT' ? { slug: form.slug, profile: { name: form.name.trim(), intro: '', contact: '', footer: '', theme: 'teal' as const } } : {}) });
      onDone();
    } catch (error) { setState({ busy: false, error }); }
  };
  const slugOk = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(form.slug);
  const nameOk = form.name.trim().length >= 2;
  const reasonOk = form.reason.trim().length >= 3;
  const valid = form.agentId && reasonOk && (form.kind === 'OFFICIAL' || (slugOk && nameOk));
  const agentName = free.find(agent => agent.id === form.agentId)?.name ?? '';
  return <Modal title="开设店铺" desc="为一位还没有店铺的代理开店，开设后代理可以自己编辑资料" seal="开张" onClose={onClose}
    footer={<><span className="ol-modal-note">{valid ? '信息已填好' : '带 * 的为必填项'}</span><Button variant="ghost" onClick={onClose}>取消</Button><Button disabled={!valid || state.busy} onClick={() => void submit()}><Store size={15} aria-hidden="true" />{state.busy ? '正在开设…' : '开设店铺'}</Button></>}>
    {!free.length ? <Notice tone="warn">所有代理都已经有店铺了。新代理用 PinClode 登录一次后，会出现在这里。</Notice> : <>
      <label className="ol-field"><span>代理 *<em>共 {free.length} 位可开店</em></span>
        <select className="ol-select" value={form.agentId} onChange={event => setForm({ ...form, agentId: event.target.value })}>{free.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label>
      <div className="ol-field"><span>店铺类型 *</span>
        <div className="ol-options" role="radiogroup" aria-label="店铺类型">
          <button type="button" className="ol-option" role="radio" aria-checked={form.kind === 'AGENT'} aria-pressed={form.kind === 'AGENT'} onClick={() => setForm({ ...form, kind: 'AGENT' })}>
            <i><Store size={18} aria-hidden="true" /></i><b>代理店铺</b><small>白标展示页，只展示号码，买家联系店主在站外交易</small></button>
          <button type="button" className="ol-option" role="radio" aria-checked={form.kind === 'OFFICIAL'} aria-pressed={form.kind === 'OFFICIAL'} onClick={() => setForm({ ...form, kind: 'OFFICIAL' })}>
            <i><BadgeCheck size={18} aria-hidden="true" /></i><b>官方店铺</b><small>自营号码，直接在官方站上架，买家用积分下单</small></button>
        </div></div>
      {form.kind === 'AGENT' && <div className="ol-form-row">
        <label className="ol-field"><span>店铺地址 *<em>3–32 位</em></span>
          <div className="ol-input-group"><span>/s/</span><input className="ol-input ol-mono" value={form.slug} placeholder="lin-shop" onChange={event => setForm({ ...form, slug: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} aria-label="店铺地址" />
            {form.slug && <i data-ok={slugOk} aria-hidden="true">{slugOk ? '✓' : '!'}</i>}</div>
          <small className={form.slug && !slugOk ? '' : 'ol-muted'} style={form.slug && !slugOk ? { color: 'var(--ol-bad)' } : undefined}>小写字母、数字和连字符，不能以连字符开头或结尾</small></label>
        <label className="ol-field"><span>店铺名称 *<em>{form.name.length}/30</em></span>
          <input className="ol-input" maxLength={30} value={form.name} placeholder="例如：林记号码" onChange={event => setForm({ ...form, name: event.target.value })} /></label>
      </div>}
      <label className="ol-field"><span>开设原因 *<em>只记入审计</em></span>
        <textarea className="ol-textarea" rows={2} value={form.reason} placeholder="例如：合作代理，已完成线下签约" onChange={event => setForm({ ...form, reason: event.target.value })} /></label>
      <div className="ol-recap"><Seal chars={form.kind === 'OFFICIAL' ? '官' : '店'} size={40} tone={form.kind === 'OFFICIAL' ? 'red' : 'ink'} />
        <b>{form.kind === 'OFFICIAL' ? `${agentName} 的号码将在官方站上架` : `${form.name.trim() || '新店铺'} · ${agentName}`}</b>
        <span>{form.kind === 'OFFICIAL' ? '官方店铺只能有一家，买家在官方站用积分直接下单。' : <>店铺地址 <code>/s/{form.slug || '…'}</code>，开设后代理可在工作台编辑简介、联系方式和主题色。</>}</span></div>
    </>}
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

function SuspendModal({ shop, onClose, onDone }: { shop: { id: string; name: string }; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => { setState({ busy: true }); try { await api.suspendShop(shop.id, reason.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={`停用 ${shop.name}`} desc="停用后不能重新开启，请确认" seal="停" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>取消</Button><Button variant="danger" disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>停用</Button></>}>
    <Notice tone="warn">停用后店铺页面显示“页面不存在”，停用的店铺不能重新开启。</Notice>
    <Field label="原因（只记入审计）"><textarea className="ol-textarea" rows={2} value={reason} placeholder="至少 3 个字" onChange={event => setReason(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

// ---------------------------------------------------------------- PC 连接
function Connections() {
  useTitle('PC 连接');
  const connections = useLoad(signal => api.adminConnections(signal), [], 30000);
  const ago = useAgo();
  const list = connections.data ?? [];
  const health = (c: (typeof list)[number]): { tone: Tone; label: string } => c.pollingPausedAt ? { tone: 'warn', label: '同步已暂停' } : c.status !== 'ACTIVE' ? { tone: 'bad', label: '需要重新授权' }
    : c.lastSyncedAt && Date.now() - new Date(c.lastSyncedAt).getTime() > 10 * 60000 ? { tone: 'warn', label: '同步延迟' } : { tone: 'ok', label: '正常' };
  const ok = list.filter(c => health(c).tone === 'ok').length;
  return <>
    <PageHead eyebrow="运维" title="PC 连接" lead="每个代理的 PC 连接是否在正常同步。连接异常时，对应号主暂时收不到新短信。" />
    <div className="oc-kpis">
      <Kpi label="连接数" icon={Cable} value={connections.data ? list.length : undefined} />
      <Kpi label="正常" icon={BadgeCheck} tone="ok" value={connections.data ? ok : undefined} side={list.length ? <Ring value={ok / list.length * 100} tone={ok === list.length ? 'ok' : 'warn'} /> : undefined} />
      <Kpi label="同步异常" icon={RefreshCw} tone={list.some(c => health(c).tone === 'warn') ? 'warn' : undefined} value={connections.data ? list.filter(c => health(c).tone === 'warn').length : undefined} />
      <Kpi label="需要授权" icon={XCircle} tone={list.some(c => health(c).tone === 'bad') ? 'bad' : undefined} value={connections.data ? list.filter(c => health(c).tone === 'bad').length : undefined} />
    </div>
    <Panel pad={false}>{connections.error ? <div className="oc-panel-body"><ErrorBox error={connections.error} onRetry={connections.reload} /></div> : !connections.data ? <div className="oc-panel-body"><SkeletonRows rows={5} /></div> : !list.length ? <Empty icon={Cable} title="还没有连接" /> :
      <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>代理</th><th>账号</th><th>类型</th><th>状态</th><th>上次同步</th><th>授权有效至</th><th>问题</th></tr></thead>
        <tbody>{list.map(c => { const h = health(c); return <tr key={c.id}><td>{c.agentName ?? '自营'}</td><td className="oc-mono">{c.externalAccountId}</td><td>{c.ownerKind === 'AGENT' ? '代理' : '自营'}</td>
          <td><Dot tone={h.tone}>{h.label}</Dot></td><td title={formatTime(c.lastSyncedAt)}>{ago(c.lastSyncedAt)}</td><td>{formatTime(c.refreshExpiresAt)}</td><td className="oc-mono">{c.problem ?? '—'}</td></tr>; })}</tbody></table></div>}</Panel>
  </>;
}

// ---------------------------------------------------------------- 投递记录
function Deliveries() {
  useTitle('投递记录');
  const outcomeParam = useQueryParam('outcome');
  const [outcome, setOutcome] = useState<keyof typeof OUTCOME | ''>((outcomeParam as keyof typeof OUTCOME) || '');
  useEffect(() => { if (outcomeParam) setOutcome(outcomeParam as keyof typeof OUTCOME); }, [outcomeParam]);
  const deliveries = useCursorList((cursor, signal) => api.adminDeliveries({ outcome: outcome || undefined, cursor }, signal), [outcome]);
  const all = useLoad(signal => api.adminDeliveries({}, signal), []);
  const [error, setError] = useState<unknown>(null);
  const [retrying, setRetrying] = useState('');
  const ago = useAgo();
  const retry = async (provider: string, id: string) => { setError(null); setRetrying(id); try { await api.retryDelivery(provider, id); deliveries.reload(); all.reload(); } catch (failure) { setError(failure); } finally { setRetrying(''); } };
  const sample = all.data?.items ?? [];
  const dist: StackRow[] = (Object.keys(OUTCOME) as (keyof typeof OUTCOME)[]).map(k => ({ key: k, label: OUTCOME[k].label, value: sample.filter(d => d.outcome === k).length, tone: OUTCOME[k].tone }));
  const counted = sample.filter(d => d.outcome !== 'NO_LEASE').length;
  const rate = counted ? sample.filter(d => d.outcome === 'DELIVERED').length / counted * 100 : 100;
  const items = deliveries.items ?? [];
  return <>
    <PageHead eyebrow="运维" title="投递记录" lead="代理连接收到的短信是否投给了当时的号主。租期内的全部短信都投给号主；不在任何租期内的短信不会给任何买家。" />
    {error ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(error)}</Notice></div> : null}
    <div className="oc-grid">
      <Panel span={4} title="投递成功率" desc="最近一批记录，不含“当时无号主”">{!all.data ? <SkeletonRows /> : <div className="ol-row" style={{ gap: 18 }}>
        <Ring value={rate} size={96} tone={rate >= 95 ? 'ok' : rate >= 85 ? 'warn' : 'bad'} /><div><div className="oc-big" style={{ margin: 0 }}><b>{counted}</b><span>条需要投递</span></div><p className="ol-muted" style={{ fontSize: 13, marginTop: 6 }}>{sample.length} 条记录中</p></div></div>}</Panel>
      <Panel span={8} title="结果分布">{!all.data ? <SkeletonRows /> : <><StackBar rows={dist} /><Legend rows={dist} /></>}</Panel>
    </div>
    <section className="oc-panel">
      <div className="oc-toolbar"><Chips label="按结果筛选" value={outcome} onChange={setOutcome} items={[{ value: '', label: '全部' }, ...(Object.keys(OUTCOME) as (keyof typeof OUTCOME)[]).map(k => ({ value: k as keyof typeof OUTCOME | '', label: OUTCOME[k].label, tone: OUTCOME[k].tone }))]} /></div>
      {deliveries.error ? <div className="oc-panel-body"><ErrorBox error={deliveries.error} onRetry={deliveries.reload} /></div> : !deliveries.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={Send} title="没有记录" /> :
        <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>时间</th><th>号码</th><th>结果</th><th>号主</th><th>尝试</th><th>最后错误</th><th /></tr></thead>
          <tbody>{items.map(item => <tr key={`${item.provider}:${item.externalMessageId}`}><td title={formatTime(item.occurredAt)}>{ago(item.occurredAt)}</td><td className="oc-num">{formatPhone(item.number)}</td>
            <td><Dot tone={OUTCOME[item.outcome].tone}>{OUTCOME[item.outcome].label}</Dot></td><td>{item.buyer ?? <span className="ol-muted">—</span>}</td><td>{item.attempts}</td>
            <td className="oc-mono" style={{ fontSize: 12, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }} title={item.lastError ?? undefined}>{item.lastError ?? '—'}</td>
            <td style={{ textAlign: 'right' }}>{item.outcome === 'FAILED' && <Button size="sm" variant="ghost" disabled={retrying === item.externalMessageId} onClick={() => void retry(item.provider, item.externalMessageId)}><RotateCcw size={13} aria-hidden="true" />{retrying === item.externalMessageId ? '正在重试…' : '重试'}</Button>}</td></tr>)}</tbody></table></div>}
      <More list={deliveries} />
    </section>
  </>;
}

