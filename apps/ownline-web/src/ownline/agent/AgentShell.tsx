import { useEffect, useState, type ReactNode } from 'react';
import type { PcSession } from '@linepool/contracts';
import type { OwnlineStockInput } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { logout, useSession } from '../session';
import { Badge, Brand, Button, Card, CopyButton, Empty, ErrorBox, Field, Loading, Notice, ThemeToggle, formatPhone, formatTime, useLoad, useTitle } from '../ui';

const NAV = [
  { path: '/agent', label: '号码库存' },
  { path: '/agent/stock', label: '进货' },
  { path: '/agent/messages', label: '短信取码' },
  { path: '/agent/connection', label: 'PC 连接' },
  { path: '/agent/settings', label: '店铺与设置' },
];

/** OwnLine agent console. Agents sign in with PinClode and see only their own connection. */
export default function AgentShell({ path }: { path: string }) {
  const { session, refresh } = useSession();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  if (session.status === 'loading') return <div className="ol-app"><Loading /></div>;
  if (session.status === 'error') return <div className="ol-app"><main className="ol-main"><ErrorBox error={session.error} onRetry={refresh} /></main></div>;
  if (session.status === 'anonymous' || session.user.authKind !== 'PINCLODE' || session.user.role === 'ADMIN') return <AgentLogin signedIn={session.status === 'user'} />;
  const user = session.user;
  const page: Record<string, ReactNode> = {
    '/agent': <InventoryPage />, '/agent/stock': <StockPage />, '/agent/messages': <MessagesPage />,
    '/agent/connection': <ConnectionPage />, '/agent/settings': <SettingsPage />,
  };
  return <div className="ol-app ol-shell">
    <aside className={`ol-side${open ? ' is-open' : ''}`}>
      <Brand href="/agent" />
      <nav aria-label="代理导航"><p>代理工作台</p>{NAV.map(item => <a key={item.path} href={item.path} aria-current={path === item.path ? 'page' : undefined}>{item.label}</a>)}</nav>
      <div className="ol-side-foot"><span>{user.displayName}</span><span className="ol-muted">PinClode 代理</span>
        <div className="ol-row"><ThemeToggle /><button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" onClick={() => void logout()}>退出</button></div></div>
    </aside>
    <div className="ol-shell-main">
      <header className="ol-shell-top"><Brand href="/agent" /><button type="button" className="ol-icon-btn" aria-label="打开导航" aria-expanded={open} onClick={() => setOpen(value => !value)}>☰</button></header>
      {page[path] ?? <main className="ol-main"><h1>页面不存在</h1><p><a href="/agent">回到号码库存</a></p></main>}
    </div>
  </div>;
}

function AgentLogin({ signedIn }: { signedIn: boolean }) {
  useTitle('代理登录');
  const [error, setError] = useState<unknown>(null);
  const start = async () => {
    setError(null);
    try { window.location.assign((await api.pcAuthStart('AGENT_LOGIN')).authorizeUrl); } catch (failure) { setError(failure); }
  };
  return <div className="ol-app"><main className="ol-main ol-narrow"><Card title="代理工作台">
    <p className="ol-muted">代理使用 PinClode 账号登录，只能查看自己 PC 连接下的号码和短信。{signedIn ? '当前登录的不是代理账号。' : ''}</p>
    {error ? <div style={{ marginTop: 12 }}><Notice tone="bad">{errorText(error)}</Notice></div> : null}
    <div className="ol-row" style={{ marginTop: 16 }}><Button onClick={() => void start()}>使用 PinClode 登录</Button><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/">返回首页</a></div>
  </Card></main></div>;
}

const numberStatus = { AVAILABLE: ['在售', 'good'], LOCKED: ['锁定中', 'info'], LEASED: ['已售', 'neutral'], HELD: ['保留期', 'warn'], PENDING: ['待处理', 'warn'], UNAVAILABLE: ['不可用', 'bad'] } as const;

function InventoryPage() {
  useTitle('号码库存');
  const numbers = useLoad(signal => api.agentNumbers(signal), [], 30000);
  const list = numbers.data ?? [];
  const counts = list.reduce<Record<string, number>>((all, item) => ({ ...all, [item.status]: (all[item.status] ?? 0) + 1 }), {});
  return <main className="ol-main">
    <div className="ol-page-head"><div><h1>号码库存</h1><p>自己 PC 连接里的号码。已售号码显示到期时间。</p></div><a className="ol-btn ol-btn-primary ol-btn-md" href="/agent/stock">进货</a></div>
    <div className="ol-grid ol-grid-3" style={{ marginBottom: 16 }}>{(['AVAILABLE', 'LEASED', 'PENDING'] as const).map(status => <Card key={status}><div className="ol-stat"><span>{numberStatus[status][0]}</span><strong>{counts[status] ?? 0}</strong></div></Card>)}</div>
    <Card>{numbers.error ? <ErrorBox error={numbers.error} onRetry={numbers.reload} /> : numbers.loading && !numbers.data ? <Loading /> : !list.length ? <Empty title="还没有号码"><a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent/stock">去进货</a></Empty> :
      <div className="ol-table-wrap"><table className="ol-table"><thead><tr><th>号码</th><th>区号</th><th>状态</th><th>已售到期</th><th /></tr></thead>
        <tbody>{list.map(item => <tr key={item.id}><td className="ol-mono">{formatPhone(item.number)}</td><td className="ol-mono">{item.area ?? '—'}</td>
          <td><Badge tone={numberStatus[item.status][1]}>{numberStatus[item.status][0]}</Badge></td><td>{formatTime(item.leaseExpiresAt)}</td>
          <td><a className="ol-btn ol-btn-quiet ol-btn-sm" href={`/agent/messages?numberId=${item.id}`}>看码</a></td></tr>)}</tbody></table></div>}</Card>
  </main>;
}

const stockStatus = { SUBMITTED: ['已提交', 'info'], PROCESSING: ['处理中', 'info'], SUCCEEDED: ['成功', 'good'], FAILED: ['失败', 'bad'] } as const;

function StockPage() {
  useTitle('进货');
  const orders = useLoad(signal => api.stockOrders(signal), [], 5000);
  const [form, setForm] = useState<{ areaCode: string; quantity: number }>({ areaCode: '', quantity: 5 });
  const [state, setState] = useState<{ busy: boolean; error?: unknown; ok?: boolean }>({ busy: false });
  const submit = async () => {
    const input: OwnlineStockInput = { country: 'us', quantity: form.quantity, ...(form.areaCode ? { areaCode: form.areaCode } : {}) };
    setState({ busy: true });
    try { await api.createStock(input); setState({ busy: false, ok: true }); orders.reload(); } catch (error) { setState({ busy: false, error }); }
  };
  const areaValid = !form.areaCode || /^[2-9]\d{2}$/.test(form.areaCode);
  const list = orders.data ?? [];
  return <main className="ol-main">
    <div className="ol-page-head"><div><h1>进货</h1><p>向 PC 下单买号；买卡、写卡由 PC 完成。成功后号码会在下一次同步时进入库存。</p></div></div>
    <div className="ol-grid" style={{ gridTemplateColumns: 'minmax(260px, 1fr) minmax(0, 2fr)', alignItems: 'start' }}>
      <Card title="新进货单"><div className="ol-stack">
        <Field label="国家"><select className="ol-select" value="us" disabled><option value="us">美国</option></select></Field>
        <Field label="区号（可选）" hint={areaValid ? '留空表示不限区号' : '区号是 3 位数字，首位 2–9'}><input className="ol-input ol-mono" inputMode="numeric" maxLength={3} placeholder="例如 213" value={form.areaCode} onChange={event => setForm({ ...form, areaCode: event.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="数量"><input className="ol-input" type="number" min={1} max={20} value={form.quantity} onChange={event => setForm({ ...form, quantity: Math.max(1, Math.min(20, Number(event.target.value) || 1)) })} /></Field>
        {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : state.ok ? <Notice tone="good">已提交，正在处理</Notice> : null}
        <Button disabled={state.busy || !areaValid} onClick={() => void submit()}>{state.busy ? '正在提交…' : '进货'}</Button>
        <p className="ol-muted" style={{ fontSize: 13 }}>进货费用由 PC 从你的账户扣除，本站不记录成本。</p>
      </div></Card>
      <Card title="进货单" action={<span className="ol-muted" style={{ fontSize: 12 }}>每 5 秒自动刷新</span>}>
        {orders.error ? <ErrorBox error={orders.error} onRetry={orders.reload} /> : orders.loading && !orders.data ? <Loading /> : !list.length ? <Empty title="还没有进货单" /> :
          <div className="ol-table-wrap"><table className="ol-table"><thead><tr><th>时间</th><th>区号</th><th>数量</th><th>状态</th><th>说明</th></tr></thead>
            <tbody>{list.map(order => <tr key={order.id}><td>{formatTime(order.createdAt)}</td><td className="ol-mono">{order.areaCode ?? '不限'}</td><td>{order.quantity}</td>
              <td><Badge tone={stockStatus[order.status][1]}>{stockStatus[order.status][0]}</Badge></td>
              <td className="ol-muted">{order.status === 'FAILED' ? order.failureReason : order.status === 'SUCCEEDED' ? `已到 ${order.delivered} 个` : '处理中，请稍候'}</td></tr>)}</tbody></table></div>}
      </Card>
    </div>
  </main>;
}

function MessagesPage() {
  useTitle('短信取码');
  const numberId = new URLSearchParams(window.location.search).get('numberId') ?? undefined;
  const messages = useLoad(signal => api.pcMessages(numberId, signal), [numberId], 10000);
  const list = messages.data ?? [];
  return <main className="ol-main">
    <div className="ol-page-head"><div><h1>短信取码</h1><p>自己连接下所有号码收到的短信。{numberId ? '当前只看一个号码。' : ''}</p></div>
      <div className="ol-row">{numberId && <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent/messages">看全部号码</a>}<Button size="sm" variant="ghost" onClick={messages.reload}>刷新</Button></div></div>
    <Card>{messages.error ? <ErrorBox error={messages.error} onRetry={messages.reload} /> : messages.loading && !messages.data ? <Loading /> : !list.length ? <Empty title="还没有短信" /> :
      list.map(message => <div key={message.id} className="ol-msg"><div><div className="ol-msg-meta"><span className="ol-mono">{formatPhone(message.phoneNumber)}</span> · {message.sender} · {formatTime(message.receivedAt)}</div>
        <div className="ol-msg-body" style={{ marginTop: 4, overflowWrap: 'anywhere' }}>{message.body}</div></div>
        {message.verificationCode ? <div className="ol-row" style={{ alignSelf: 'center' }}><span className="ol-code">{message.verificationCode}</span><CopyButton text={message.verificationCode} /></div> : <span />}</div>)}</Card>
  </main>;
}

function connectionTone(connection: NonNullable<PcSession['connection']>) {
  if (connection.pollingPausedAt) return <Badge tone="warn">同步已被暂停</Badge>;
  return connection.status === 'ACTIVE' ? <Badge tone="good">正常</Badge> : <Badge tone="bad">需要重新授权</Badge>;
}

function ConnectionPage() {
  useTitle('PC 连接');
  const session = useLoad(signal => api.pcSession(signal), [], 30000);
  const [error, setError] = useState<unknown>(null);
  const reauthorize = async () => { try { window.location.assign((await api.pcAuthStart('REAUTHORIZE')).authorizeUrl); } catch (failure) { setError(failure); } };
  const connection = session.data?.connection;
  return <main className="ol-main ol-narrow">
    <div className="ol-page-head"><div><h1>PC 连接</h1><p>本站用你的 PC 授权读取号码和短信。只收不发，本站不会用你的号码发送短信。</p></div></div>
    <Card>{session.error ? <ErrorBox error={session.error} onRetry={session.reload} /> : !session.data ? <Loading /> : !connection ? <Empty title="还没有连接"><Button onClick={() => void reauthorize()}>授权 PinClode</Button></Empty> : <div className="ol-stack">
      <div className="ol-row" style={{ justifyContent: 'space-between' }}><strong>连接状态</strong>{connectionTone(connection)}</div>
      <dl className="ol-kv"><dt>能力</dt><dd>{connection.enabledCapabilities.includes('NUMBER_LEASE') ? '整号收码' : '—'}</dd>
        <dt>号码数</dt><dd>{session.data.numbers.length}</dd><dt>上次同步</dt><dd>{formatTime(connection.lastSyncedAt)}</dd>
        <dt>授权有效至</dt><dd>{formatTime(connection.refreshExpiresAt)}</dd>{connection.problem && <><dt>问题</dt><dd className="ol-mono">{connection.problem}</dd></>}</dl>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
      <div><Button variant="ghost" onClick={() => void reauthorize()}>重新授权</Button></div>
    </div>}</Card>
  </main>;
}

function SettingsPage() {
  useTitle('店铺与设置');
  const shop = useLoad(signal => api.agentShop(signal));
  const [form, setForm] = useState<{ name: string; intro: string; contact: string; footer: string; theme: 'teal' | 'ink' | 'amber' | 'rose' | 'violet' | 'slate' } | null>(null);
  const [state, setState] = useState<{ busy: boolean; ok?: boolean; error?: unknown }>({ busy: false });
  useEffect(() => { if (shop.data) setForm({ ...shop.data.profile }); }, [shop.data]);
  const save = async () => {
    if (!form) return;
    setState({ busy: true });
    try { await api.updateAgentShop(form); setState({ busy: false, ok: true }); shop.reload(); } catch (error) { setState({ busy: false, error }); }
  };
  return <main className="ol-main ol-narrow">
    <div className="ol-page-head"><div><h1>店铺与设置</h1><p>店铺只展示、不下单。买家看到号码后联系你，在站外完成交易。</p></div><ThemeToggle /></div>
    <Card title="店铺资料">{shop.error ? <ErrorBox error={shop.error} onRetry={shop.reload} /> : shop.loading && !shop.data ? <Loading /> : !shop.data ? <Empty title="还没有店铺">店铺由管理员开设，开设后可以在这里编辑资料。</Empty> : form && <div className="ol-stack">
      <div className="ol-row" style={{ justifyContent: 'space-between' }}><span>预览地址 <a className="ol-mono" href={`/s/${shop.data.slug}`} target="_blank" rel="noreferrer">/s/{shop.data.slug}</a></span>{shop.data.status === 'ACTIVE' ? <Badge tone="good">营业中</Badge> : <Badge tone="bad">已停用</Badge>}</div>
      <Field label="店铺名称"><input className="ol-input" maxLength={30} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></Field>
      <Field label="简介" hint="最多 200 字"><textarea className="ol-textarea" maxLength={200} value={form.intro} onChange={event => setForm({ ...form, intro: event.target.value })} /></Field>
      <Field label="联系方式说明" hint="纯文本，最多 500 字；网址不会变成链接"><textarea className="ol-textarea" maxLength={500} value={form.contact} onChange={event => setForm({ ...form, contact: event.target.value })} /></Field>
      <Field label="页脚文字"><input className="ol-input" maxLength={100} value={form.footer} onChange={event => setForm({ ...form, footer: event.target.value })} /></Field>
      <Field label="主题色"><select className="ol-select" value={form.theme} onChange={event => setForm({ ...form, theme: event.target.value as typeof form.theme })}>
        {(['teal', 'ink', 'amber', 'rose', 'violet', 'slate'] as const).map(theme => <option key={theme} value={theme}>{({ teal: '青绿', ink: '墨黑', amber: '琥珀', rose: '玫红', violet: '紫罗兰', slate: '石板灰' })[theme]}</option>)}</select></Field>
      {state.ok && <Notice tone="good">已保存</Notice>}{state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
      <div><Button disabled={state.busy || form.name.trim().length < 2} onClick={() => void save()}>保存</Button></div>
    </div>}</Card>
  </main>;
}
