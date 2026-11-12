import { useEffect, useState, type ReactNode } from 'react';
import type { OwnlineAdminNumber, OwnlineNumberStatus } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { loginHref, logout, useSession } from '../session';
import { Badge, Brand, Button, Card, Empty, ErrorBox, Field, Loading, Modal, Notice, ThemeToggle, formatPhone, formatTime, go, useLoad, useTitle } from '../ui';
import { orderKind, orderStatus } from '../buyer/Records';

const PAGES = [
  { path: '/admin', label: '总览' }, { path: '/admin/users', label: '用户' }, { path: '/admin/numbers', label: '号码' },
  { path: '/admin/orders', label: '订单' }, { path: '/admin/stock', label: '进货单' }, { path: '/admin/shops', label: '店铺' },
  { path: '/admin/connections', label: 'PC 连接' }, { path: '/admin/deliveries', label: '投递记录' },
];
export function isOwnlineAdminPath(path: string) { return PAGES.some(page => page.path === path); }

export default function AdminShell({ path }: { path: string }) {
  const { session, refresh } = useSession();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (session.status === 'anonymous') go(loginHref(), true); }, [session]);
  useEffect(() => setOpen(false), [path]);
  if (session.status === 'loading' || session.status === 'anonymous') return <div className="ol-app"><Loading /></div>;
  if (session.status === 'error') return <div className="ol-app"><main className="ol-main"><ErrorBox error={session.error} onRetry={refresh} /></main></div>;
  if (session.user.role !== 'ADMIN') return <div className="ol-app"><main className="ol-main ol-narrow"><Card title="无访问权限"><p className="ol-muted">当前账号不能访问管理后台。</p><p style={{ marginTop: 12 }}><a href="/">返回首页</a></p></Card></main></div>;
  const pages: Record<string, ReactNode> = {
    '/admin': <Overview />, '/admin/users': <Users />, '/admin/numbers': <Numbers />, '/admin/orders': <Orders />,
    '/admin/stock': <Stock />, '/admin/shops': <Shops />, '/admin/connections': <Connections />, '/admin/deliveries': <Deliveries />,
  };
  return <div className="ol-app ol-shell">
    <aside className={`ol-side${open ? ' is-open' : ''}`}><Brand href="/admin" />
      <nav aria-label="管理导航"><p>管理后台</p>{PAGES.map(page => <a key={page.path} href={page.path} aria-current={path === page.path ? 'page' : undefined}>{page.label}</a>)}</nav>
      <div className="ol-side-foot"><span>{session.user.displayName}</span><div className="ol-row"><ThemeToggle /><button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" onClick={() => void logout()}>退出</button></div></div>
    </aside>
    <div className="ol-shell-main"><header className="ol-shell-top"><Brand href="/admin" /><button type="button" className="ol-icon-btn" aria-label="打开导航" aria-expanded={open} onClick={() => setOpen(value => !value)}>☰</button></header>
      {pages[path] ?? <main className="ol-main"><h1>页面不存在</h1></main>}</div>
  </div>;
}

function Head({ title, desc, action }: { title: string; desc: string; action?: ReactNode }) {
  useTitle(title);
  return <div className="ol-page-head"><div><h1>{title}</h1><p>{desc}</p></div>{action}</div>;
}

const numberStatus: Record<OwnlineNumberStatus, [string, 'good' | 'info' | 'neutral' | 'warn' | 'bad']> = {
  AVAILABLE: ['可售', 'good'], LOCKED: ['锁定', 'info'], LEASED: ['已租', 'neutral'], HELD: ['保留期', 'warn'], PENDING: ['待处理', 'warn'], UNAVAILABLE: ['不可用', 'bad'],
};

function Overview() {
  const overview = useLoad(signal => api.adminOverview(signal), [], 30000);
  const o = overview.data;
  return <main className="ol-main"><Head title="总览" desc="今天的经营情况和需要处理的事情。" />
    {overview.error ? <ErrorBox error={overview.error} onRetry={overview.reload} /> : !o ? <Loading /> : <div className="ol-stack">
      <div className="ol-grid ol-grid-3">
        <Card><div className="ol-stat"><span>今日租号</span><strong>{o.today.rentals}</strong></div></Card>
        <Card><div className="ol-stat"><span>今日续费</span><strong>{o.today.renewals}</strong></div></Card>
        <Card><div className="ol-stat"><span>今日叠加包</span><strong>{o.today.packs}</strong></div></Card>
        <Card><div className="ol-stat"><span>今日消耗积分</span><strong className="ol-mono">{o.today.points}</strong></div></Card>
      </div>
      <Card title="号码状态"><div className="ol-row">{(Object.keys(numberStatus) as OwnlineNumberStatus[]).map(status =>
        <a key={status} href={`/admin/numbers?status=${status}`} style={{ textDecoration: 'none' }}><Badge tone={numberStatus[status][1]}>{numberStatus[status][0]} {o.numbers[status] ?? 0}</Badge></a>)}</div></Card>
      <Card title="需要处理"><div className="ol-stack">
        {o.numbers.PENDING ? <a href="/admin/numbers?status=PENDING">有 {o.numbers.PENDING} 个号码过了保留期、待处理（满冷却期后可重新上架）</a> : null}
        {o.expiringSoon ? <span>{o.expiringSoon} 个号码 3 天内到期</span> : null}
        {o.stockProcessing ? <a href="/admin/stock">{o.stockProcessing} 个进货单处理中</a> : null}
        {o.deliveryFailed ? <a href="/admin/deliveries?outcome=FAILED">{o.deliveryFailed} 条短信投递失败，需要处理</a> : null}
        {!o.numbers.PENDING && !o.expiringSoon && !o.stockProcessing && !o.deliveryFailed && <span className="ol-muted">暂无待办</span>}
      </div></Card>
      <Card title="最近订单" action={<a href="/admin/orders">全部订单</a>}>{o.recentOrders.length ? <OrderTable rows={o.recentOrders} /> : <Empty title="还没有订单" />}</Card>
    </div>}</main>;
}

function OrderTable({ rows }: { rows: { id: string; orderNo: string; kind: 'RENT' | 'RENEW' | 'SMS_PACK'; number: string; planDays: number | null; packSize: number | null; points: number; status: 'COMPLETED' | 'PENDING' | 'FAILED'; createdAt: string; buyer: string }[] }) {
  return <div className="ol-table-wrap"><table className="ol-table"><thead><tr><th>订单号</th><th>买家</th><th>类型</th><th>号码</th><th>内容</th><th>积分</th><th>状态</th><th>时间</th></tr></thead>
    <tbody>{rows.map(order => <tr key={order.id}><td className="ol-mono">{order.orderNo}</td><td>{order.buyer}</td><td>{orderKind[order.kind]}</td><td className="ol-mono">{formatPhone(order.number)}</td>
      <td>{order.planDays ? `${order.planDays} 天` : order.packSize ? `${order.packSize} 条` : '—'}</td><td className="ol-mono">{order.points}</td><td>{orderStatus(order.status)}</td><td>{formatTime(order.createdAt)}</td></tr>)}</tbody></table></div>;
}

function Users() {
  const [search, setSearch] = useState('');
  const users = useLoad(signal => api.adminUsers({ search }, signal), [search]);
  const [grant, setGrant] = useState<{ id: string; label: string } | null>(null);
  return <main className="ol-main"><Head title="用户" desc="注册用户和积分余额。内测期间由管理员发放积分。" action={<input className="ol-input" style={{ maxWidth: 260 }} placeholder="搜索邮箱、昵称或 U 编号" onChange={event => setSearch(event.target.value.trim())} />} />
    <Card>{users.error ? <ErrorBox error={users.error} onRetry={users.reload} /> : !users.data ? <Loading /> : !users.data.items.length ? <Empty title="没有用户" /> :
      <div className="ol-table-wrap"><table className="ol-table"><thead><tr><th>编号</th><th>昵称</th><th>邮箱</th><th>积分</th><th>号码</th><th>注册</th><th /></tr></thead>
        <tbody>{users.data.items.map(user => <tr key={user.id}><td className="ol-mono">{user.publicNo}</td><td>{user.displayName}</td><td>{user.email}</td><td className="ol-mono">{user.balance}</td><td>{user.leases}</td><td>{formatTime(user.createdAt)}</td>
          <td><Button size="sm" variant="ghost" onClick={() => setGrant({ id: user.id, label: `${user.publicNo} ${user.displayName}` })}>加积分</Button></td></tr>)}</tbody></table></div>}</Card>
    {grant && <GrantModal target={grant} onClose={() => setGrant(null)} onDone={() => { setGrant(null); users.reload(); }} />}
  </main>;
}

function GrantModal({ target, onClose, onDone }: { target: { id: string; label: string }; onClose: () => void; onDone: () => void }) {
  const [points, setPoints] = useState(500);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => { setState({ busy: true }); try { await api.grantPoints(target.id, points, reason.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title="加积分" onClose={onClose} footer={<><Button variant="ghost" onClick={confirm ? () => setConfirm(false) : onClose}>{confirm ? '返回修改' : '取消'}</Button>
    {confirm ? <Button disabled={state.busy} onClick={() => void submit()}>确认发放</Button> : <Button disabled={points < 1 || reason.trim().length < 3} onClick={() => setConfirm(true)}>下一步</Button>}</>}>
    {confirm ? <Notice tone="warn">将给 {target.label} 加 {points} 积分。买家看到的说明是"官方发放积分"。</Notice> : <>
      <Field label="积分"><input className="ol-input" type="number" min={1} max={100000} value={points} onChange={event => setPoints(Number(event.target.value) || 0)} /></Field>
      <Field label="原因（只记入审计）"><input className="ol-input" value={reason} onChange={event => setReason(event.target.value)} placeholder="例如：内测体验" /></Field></>}
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

function Numbers() {
  const params = new URLSearchParams(window.location.search);
  const [status, setStatus] = useState(params.get('status') ?? '');
  const [search, setSearch] = useState('');
  const numbers = useLoad(signal => api.adminNumbers({ status: status || undefined, search }, signal), [status, search]);
  const [relist, setRelist] = useState<OwnlineAdminNumber | null>(null);
  return <main className="ol-main"><Head title="号码" desc="所有店铺连接上的号码。过了保留期的号码进入待处理，满冷却期后可以手动重新上架。" />
    <div className="ol-row" style={{ marginBottom: 14 }}>
      <select className="ol-select" style={{ maxWidth: 180 }} value={status} onChange={event => setStatus(event.target.value)} aria-label="状态"><option value="">全部状态</option>
        {(Object.keys(numberStatus) as OwnlineNumberStatus[]).map(key => <option key={key} value={key}>{numberStatus[key][0]}</option>)}</select>
      <input className="ol-input" style={{ maxWidth: 220 }} placeholder="搜索号码" onChange={event => setSearch(event.target.value.replace(/[^\d+]/g, ''))} /></div>
    <Card>{numbers.error ? <ErrorBox error={numbers.error} onRetry={numbers.reload} /> : !numbers.data ? <Loading /> : !numbers.data.items.length ? <Empty title="没有号码" /> :
      <div className="ol-table-wrap"><table className="ol-table"><thead><tr><th>号码</th><th>状态</th><th>店铺</th><th>号主</th><th>到期</th><th>可重新上架</th><th /></tr></thead>
        <tbody>{numbers.data.items.map(item => <tr key={item.id}><td className="ol-mono">{formatPhone(item.number)}</td><td><Badge tone={numberStatus[item.status][1]}>{numberStatus[item.status][0]}</Badge></td>
          <td>{item.shop ?? '—'}</td><td>{item.owner ? `${item.owner.publicNo} ${item.owner.displayName}` : '—'}</td><td>{formatTime(item.leaseExpiresAt)}</td><td>{item.status === 'PENDING' ? formatTime(item.relistAvailableAt) : '—'}</td>
          <td>{item.status === 'PENDING' && <Button size="sm" variant="ghost" onClick={() => setRelist(item)}>重新上架</Button>}</td></tr>)}</tbody></table></div>}</Card>
    {relist && <RelistModal item={relist} onClose={() => setRelist(null)} onDone={() => { setRelist(null); numbers.reload(); }} />}
  </main>;
}

function RelistModal({ item, onClose, onDone }: { item: OwnlineAdminNumber; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const early = item.relistAvailableAt ? new Date(item.relistAvailableAt).getTime() > Date.now() : false;
  const submit = async () => { setState({ busy: true }); try { await api.relist(item.id, reason.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={`重新上架 ${formatPhone(item.number)}`} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>取消</Button><Button disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>重新上架</Button></>}>
    <p>上一任号主的短信不会给新号主看。</p>
    {early && <Notice tone="warn">冷却期到 {formatTime(item.relistAvailableAt)} 才结束，现在提交会被拒绝。</Notice>}
    <Field label="原因"><input className="ol-input" value={reason} onChange={event => setReason(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

function Orders() {
  const [search, setSearch] = useState('');
  const orders = useLoad(signal => api.adminOrders({ search }, signal), [search]);
  return <main className="ol-main"><Head title="订单" desc="买家用积分产生的租号、续费和叠加包订单。" action={<input className="ol-input" style={{ maxWidth: 240 }} placeholder="搜索订单号或号码" onChange={event => setSearch(event.target.value.trim())} />} />
    <Card>{orders.error ? <ErrorBox error={orders.error} onRetry={orders.reload} /> : !orders.data ? <Loading /> : !orders.data.items.length ? <Empty title="没有订单" /> : <OrderTable rows={orders.data.items} />}</Card></main>;
}

function Stock() {
  const stock = useLoad(signal => api.adminStockOrders(signal), [], 10000);
  return <main className="ol-main"><Head title="进货单" desc="代理向 PC 进货的记录。本站不记录进货成本。" />
    <Card>{stock.error ? <ErrorBox error={stock.error} onRetry={stock.reload} /> : !stock.data ? <Loading /> : !stock.data.length ? <Empty title="还没有进货单" /> :
      <div className="ol-table-wrap"><table className="ol-table"><thead><tr><th>时间</th><th>代理</th><th>区号</th><th>数量</th><th>状态</th><th>说明</th></tr></thead>
        <tbody>{stock.data.map(order => <tr key={order.id}><td>{formatTime(order.createdAt)}</td><td>{order.agent}</td><td className="ol-mono">{order.areaCode ?? '不限'}</td><td>{order.quantity}</td>
          <td><Badge tone={order.status === 'SUCCEEDED' ? 'good' : order.status === 'FAILED' ? 'bad' : 'info'}>{({ SUBMITTED: '已提交', PROCESSING: '处理中', SUCCEEDED: '成功', FAILED: '失败' })[order.status]}</Badge></td>
          <td className="ol-muted">{order.failureReason ?? (order.status === 'SUCCEEDED' ? `已到 ${order.delivered} 个` : '')}</td></tr>)}</tbody></table></div>}</Card></main>;
}

function Shops() {
  const shops = useLoad(signal => api.adminShops(signal));
  const [opening, setOpening] = useState(false);
  const [suspend, setSuspend] = useState<{ id: string; name: string } | null>(null);
  return <main className="ol-main"><Head title="店铺" desc="官方店铺卖自营号码；代理店铺只展示、不下单。" action={<Button onClick={() => setOpening(true)}>开设店铺</Button>} />
    <Card>{shops.error ? <ErrorBox error={shops.error} onRetry={shops.reload} /> : !shops.data ? <Loading /> : !shops.data.items.length ? <Empty title="还没有店铺" /> :
      <div className="ol-table-wrap"><table className="ol-table"><thead><tr><th>店铺</th><th>类型</th><th>代理</th><th>可售号码</th><th>状态</th><th>预览</th><th /></tr></thead>
        <tbody>{shops.data.items.map(shop => <tr key={shop.id}><td>{shop.name ?? '官方店铺'}</td><td>{shop.kind === 'OFFICIAL' ? '官方' : '代理'}</td><td>{shop.agent}</td><td>{shop.available}</td>
          <td>{shop.status === 'ACTIVE' ? <Badge tone="good">营业中</Badge> : <Badge>已停用</Badge>}</td><td>{shop.slug ? <a className="ol-mono" href={`/s/${shop.slug}`} target="_blank" rel="noreferrer">/s/{shop.slug}</a> : '—'}</td>
          <td>{shop.status === 'ACTIVE' && <Button size="sm" variant="ghost" onClick={() => setSuspend({ id: shop.id, name: shop.name ?? '官方店铺' })}>停用</Button>}</td></tr>)}</tbody></table></div>}</Card>
    {opening && shops.data && <OpenShopModal agents={shops.data.agents} onClose={() => setOpening(false)} onDone={() => { setOpening(false); shops.reload(); }} />}
    {suspend && <SuspendModal shop={suspend} onClose={() => setSuspend(null)} onDone={() => { setSuspend(null); shops.reload(); }} />}
  </main>;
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
  const valid = form.agentId && form.reason.trim().length >= 3 && (form.kind === 'OFFICIAL' || (/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(form.slug) && form.name.trim().length >= 2));
  return <Modal title="开设店铺" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>取消</Button><Button disabled={!valid || state.busy} onClick={() => void submit()}>开设</Button></>}>
    {!free.length ? <Notice tone="warn">所有代理都已经有店铺了。</Notice> : <>
      <Field label="代理"><select className="ol-select" value={form.agentId} onChange={event => setForm({ ...form, agentId: event.target.value })}>{free.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></Field>
      <Field label="类型"><select className="ol-select" value={form.kind} onChange={event => setForm({ ...form, kind: event.target.value as 'AGENT' | 'OFFICIAL' })}><option value="AGENT">代理店铺（只展示）</option><option value="OFFICIAL">官方店铺（自营，官方站在售）</option></select></Field>
      {form.kind === 'AGENT' && <><Field label="店铺地址" hint="小写字母、数字和连字符，3–32 位"><input className="ol-input ol-mono" value={form.slug} onChange={event => setForm({ ...form, slug: event.target.value.toLowerCase() })} /></Field>
        <Field label="店铺名称"><input className="ol-input" maxLength={30} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></Field></>}
      <Field label="原因"><input className="ol-input" value={form.reason} onChange={event => setForm({ ...form, reason: event.target.value })} /></Field></>}
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

function SuspendModal({ shop, onClose, onDone }: { shop: { id: string; name: string }; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => { setState({ busy: true }); try { await api.suspendShop(shop.id, reason.trim()); onDone(); } catch (error) { setState({ busy: false, error }); } };
  return <Modal title={`停用 ${shop.name}`} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>取消</Button><Button variant="danger" disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>停用</Button></>}>
    <Notice tone="warn">停用后店铺页面显示"页面不存在"，停用的店铺不能重新开启。</Notice>
    <Field label="原因"><input className="ol-input" value={reason} onChange={event => setReason(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

function Connections() {
  const connections = useLoad(signal => api.adminConnections(signal), [], 30000);
  return <main className="ol-main"><Head title="PC 连接" desc="每个代理的 PC 连接是否在正常同步。" />
    <Card>{connections.error ? <ErrorBox error={connections.error} onRetry={connections.reload} /> : !connections.data ? <Loading /> : !connections.data.length ? <Empty title="还没有连接" /> :
      <div className="ol-table-wrap"><table className="ol-table"><thead><tr><th>代理</th><th>类型</th><th>状态</th><th>上次同步</th><th>问题</th></tr></thead>
        <tbody>{connections.data.map(connection => <tr key={connection.id}><td>{connection.agentName ?? '自营'}</td><td>{connection.ownerKind === 'AGENT' ? '代理' : '自营'}</td>
          <td>{connection.pollingPausedAt ? <Badge tone="warn">已暂停</Badge> : connection.status === 'ACTIVE' ? <Badge tone="good">正常</Badge> : <Badge tone="bad">{connection.status}</Badge>}</td>
          <td>{formatTime(connection.lastSyncedAt)}</td><td className="ol-mono">{connection.problem ?? '—'}</td></tr>)}</tbody></table></div>}</Card></main>;
}

function Deliveries() {
  const params = new URLSearchParams(window.location.search);
  const [outcome, setOutcome] = useState(params.get('outcome') ?? '');
  const deliveries = useLoad(signal => api.adminDeliveries({ outcome: outcome || undefined }, signal), [outcome]);
  const [error, setError] = useState<unknown>(null);
  const retry = async (provider: string, id: string) => { setError(null); try { await api.retryDelivery(provider, id); deliveries.reload(); } catch (failure) { setError(failure); } };
  const labels = { DELIVERED: ['已投递', 'good'], NO_LEASE: ['当时无号主', 'neutral'], RETRYING: ['重试中', 'info'], FAILED: ['投递失败', 'bad'] } as const;
  return <main className="ol-main"><Head title="投递记录" desc="代理连接收到的短信是否投给了当时的号主。租期内的全部短信都投给号主。" action={
    <select className="ol-select" style={{ maxWidth: 180 }} value={outcome} onChange={event => setOutcome(event.target.value)} aria-label="结果"><option value="">全部结果</option>{Object.entries(labels).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}</select>} />
    {error ? <div style={{ marginBottom: 12 }}><Notice tone="bad">{errorText(error)}</Notice></div> : null}
    <Card>{deliveries.error ? <ErrorBox error={deliveries.error} onRetry={deliveries.reload} /> : !deliveries.data ? <Loading /> : !deliveries.data.items.length ? <Empty title="没有记录" /> :
      <div className="ol-table-wrap"><table className="ol-table"><thead><tr><th>时间</th><th>号码</th><th>结果</th><th>号主</th><th>尝试</th><th /></tr></thead>
        <tbody>{deliveries.data.items.map(item => <tr key={`${item.provider}:${item.externalMessageId}`}><td>{formatTime(item.occurredAt)}</td><td className="ol-mono">{formatPhone(item.number)}</td>
          <td><Badge tone={labels[item.outcome][1]}>{labels[item.outcome][0]}</Badge></td><td>{item.buyer ?? '—'}</td><td>{item.attempts}</td>
          <td>{item.outcome === 'FAILED' && <Button size="sm" variant="ghost" onClick={() => void retry(item.provider, item.externalMessageId)}>重试</Button>}</td></tr>)}</tbody></table></div>}</Card></main>;
}
