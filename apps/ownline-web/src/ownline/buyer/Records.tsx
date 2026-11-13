import { useEffect, useMemo, useState } from 'react';
import { BellRing, Coins, Download, KeyRound, LifeBuoy, Mail, ReceiptText, RotateCcw, ShieldCheck, Smartphone, TrendingDown, TrendingUp, UserRound } from 'lucide-react';
import type { OwnlineOrder, OwnlinePoints } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { Button, ErrorBox, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import { Bars, Chips, Empty, Kpi, PageHead, Panel, Pill, SearchField, Segmented, SkeletonRows, Sparkline, exportCsv, useDaily, type ChipItem, type Tone } from '../console/kit';
import type { BuyerCtx } from './BuyerShell';
import { LeasePill, NotifyCard } from './parts';

export const orderKind = { RENT: '租号', RENEW: '续费', SMS_PACK: '叠加包' } as const;
const ORDER_STATUS: Record<OwnlineOrder['status'], { label: string; tone: Tone }> = { COMPLETED: { label: '已完成', tone: 'ok' }, PENDING: { label: '处理中', tone: 'info' }, FAILED: { label: '失败', tone: 'bad' } };
export function orderStatus(status: OwnlineOrder['status']) { return <Pill tone={ORDER_STATUS[status].tone}>{ORDER_STATUS[status].label}</Pill>; }

// ---------------------------------------------------------------- 订单
type KindFilter = 'all' | OwnlineOrder['kind'] | 'FAILED';
export function OrdersPage(_: BuyerCtx) {
  useTitle('订单');
  const params = new URLSearchParams(window.location.search);
  const [kind, setKind] = useState<KindFilter>((['RENT', 'RENEW', 'SMS_PACK', 'FAILED'] as const).find(k => k === params.get('kind')) ?? 'all');
  const [term, setTerm] = useState(params.get('q') ?? '');
  const [items, setItems] = useState<OwnlineOrder[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const first = useLoad(signal => api.orders(null, signal));
  useEffect(() => { if (first.data) { setItems(first.data.items); setCursor(first.data.nextCursor); } }, [first.data]);
  const loadMore = async () => { if (!cursor) return; setMore(true); try { const next = await api.orders(cursor); setItems(current => [...current, ...next.items]); setCursor(next.nextCursor); } finally { setMore(false); } };
  const done = items.filter(o => o.status === 'COMPLETED');
  const spent = done.reduce((s, o) => s + o.points, 0);
  const count = (k: OwnlineOrder['kind']) => items.filter(o => o.kind === k).length;
  const t = term.trim().toUpperCase(), d = term.replace(/\D/g, '');
  const rows = items.filter(o => (kind === 'all' || (kind === 'FAILED' ? o.status === 'FAILED' : o.kind === kind)) && (!t || o.orderNo.includes(t) || (d.length >= 2 && o.number.includes(d))));
  const daily = useDaily(done, o => o.createdAt, 30, o => o.points);
  const chips: ChipItem<KindFilter>[] = [{ value: 'all', label: '全部', count: items.length }, { value: 'RENT', label: '租号', count: count('RENT') }, { value: 'RENEW', label: '续费', count: count('RENEW') },
    { value: 'SMS_PACK', label: '叠加包', count: count('SMS_PACK') }, { value: 'FAILED', label: '失败', count: items.filter(o => o.status === 'FAILED').length, tone: 'bad' }];
  const loaded = first.data !== undefined;

  return <>
    <PageHead eyebrow="账户" title="订单" lead="租号、续费和叠加包都用积分支付；失败的订单积分会自动退回。"
      actions={<button type="button" className="ol-btn ol-btn-ghost ol-btn-md" disabled={!rows.length} onClick={() => exportCsv(`ownline-orders-${new Date().toISOString().slice(0, 10)}.csv`, [['订单号', '类型', '号码', '内容', '积分', '状态', '时间', '到期'], ...rows.map(o => [o.orderNo, orderKind[o.kind], o.number, o.planDays ? `${o.planDays} 天` : o.packSize ? `${o.packSize} 条` : '', o.points, ORDER_STATUS[o.status].label, formatTime(o.createdAt), o.expiresAt ? formatTime(o.expiresAt) : ''])])}><Download size={15} aria-hidden="true" />导出 CSV</button>} />
    <div className="oc-kpis">
      <Kpi label="订单" icon={ReceiptText} value={loaded ? items.length : undefined} foot={loaded && <span>{cursor ? '已加载部分，可在下方加载更多' : '全部订单'}</span>} />
      <Kpi label="累计花费积分" icon={Coins} tone="seal" value={loaded ? spent : undefined} side={<Sparkline values={daily.map(r => r.value)} />} foot={loaded && <span>近 30 天 {daily.reduce((s, r) => s + r.value, 0)} 积分</span>} />
      <Kpi label="租号" icon={Smartphone} tone="ok" value={loaded ? count('RENT') : undefined} foot={loaded && <span>续费 {count('RENEW')} 次</span>} />
      <Kpi label="叠加包" icon={KeyRound} tone="info" value={loaded ? count('SMS_PACK') : undefined} foot={loaded && <span>共 {items.filter(o => o.kind === 'SMS_PACK' && o.status === 'COMPLETED').reduce((s, o) => s + (o.packSize ?? 0), 0)} 条额度</span>} />
    </div>
    <Panel pad={false}>
      <div className="oc-toolbar"><Chips label="订单类型" items={chips} value={kind} onChange={setKind} /><span className="oc-grow" /><SearchField value={term} onChange={setTerm} placeholder="订单号或号码" /></div>
      {first.error && !loaded ? <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div> : !loaded ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : !rows.length ? <Empty icon={ReceiptText} title={items.length ? '没有符合条件的订单' : '还没有订单'} action={items.length ? undefined : <a className="ol-btn ol-btn-primary ol-btn-sm" href="/buy">去挑号码</a>} />
        : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>订单</th><th>号码</th><th>内容</th><th>积分</th><th>状态</th><th>时间</th></tr></thead>
          <tbody>{rows.map(o => <tr key={o.id}>
            <td><span className="oc-cell-main">{orderKind[o.kind]}</span><span className="oc-cell-sub oc-mono">{o.orderNo}</span></td>
            <td>{o.leaseId ? <a className="oc-num" href={`/app/numbers/${o.leaseId}`}>{formatPhone(o.number)}</a> : <span className="oc-num">{formatPhone(o.number)}</span>}</td>
            <td><span className="oc-cell-main">{o.planDays ? `${o.planDays} 天` : o.packSize ? `${o.packSize} 条` : '—'}</span>{o.expiresAt && <span className="oc-cell-sub">到期 {formatTime(o.expiresAt)}</span>}</td>
            <td className="oc-num">{o.points}</td>
            <td>{orderStatus(o.status)}{o.failureReason && <span className="oc-cell-sub">{o.failureReason}</span>}</td>
            <td>{formatTime(o.createdAt)}</td></tr>)}</tbody></table></div>}
      {cursor && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={more} onClick={() => void loadMore()}>{more ? '正在读取…' : '加载更多'}</Button></div>}
    </Panel>
  </>;
}

// ---------------------------------------------------------------- 积分
const POINT_KIND: Record<OwnlinePoints['items'][number]['kind'], { label: string; tone: Tone }> = {
  GRANT: { label: '官方发放积分', tone: 'ok' }, SPEND: { label: '消费', tone: 'seal' }, REFUND: { label: '退回', tone: 'info' }, OTHER: { label: '其他', tone: 'mute' },
};
type PointFilter = 'all' | OwnlinePoints['items'][number]['kind'];
export function PointsPage({ user }: BuyerCtx) {
  useTitle('积分');
  const [items, setItems] = useState<OwnlinePoints['items']>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [filter, setFilter] = useState<PointFilter>('all');
  const [range, setRange] = useState<14 | 30>(30);
  const first = useLoad(signal => api.points(null, signal));
  useEffect(() => { if (first.data) { setItems(first.data.items); setCursor(first.data.nextCursor); } }, [first.data]);
  const loadMore = async () => { if (!cursor) return; const next = await api.points(cursor); setItems(current => [...current, ...next.items]); setCursor(next.nextCursor); };
  const balance = first.data?.balance ?? user.pointsBalance;
  const income = items.filter(p => p.points > 0).reduce((s, p) => s + p.points, 0);
  const spend = items.filter(p => p.points < 0).reduce((s, p) => s - p.points, 0);
  const refund = items.filter(p => p.kind === 'REFUND').reduce((s, p) => s + p.points, 0);
  const curve = useMemo(() => [...items].reverse().map(p => p.balanceAfter), [items]);
  const daily = useDaily(items.filter(p => p.points < 0), p => p.createdAt, range, p => -p.points);
  const rows = items.filter(p => filter === 'all' || p.kind === filter);
  const chips: ChipItem<PointFilter>[] = [{ value: 'all', label: '全部', count: items.length }, ...(['GRANT', 'SPEND', 'REFUND'] as const).map(k => ({ value: k, label: POINT_KIND[k].label, count: items.filter(p => p.kind === k).length, tone: POINT_KIND[k].tone }))];
  const loaded = first.data !== undefined;

  return <>
    <PageHead eyebrow="账户" title="积分" lead="内测期间积分由官方发放，用于租号、续费和购买叠加包。"
      actions={<a className="ol-btn ol-btn-primary ol-btn-md" href="/buy">用积分挑号码</a>} />
    <div className="oc-kpis">
      <Kpi label="当前余额" icon={Coins} tone="seal" value={balance} side={curve.length > 1 ? <Sparkline values={curve} /> : undefined} foot={<span>余额走势</span>} />
      <Kpi label="累计获得" icon={TrendingUp} tone="ok" value={loaded ? income : undefined} foot={loaded && <span>官方发放与退回</span>} />
      <Kpi label="累计消费" icon={TrendingDown} value={loaded ? spend : undefined} foot={loaded && <span>租号、续费、叠加包</span>} />
      <Kpi label="退回" icon={RotateCcw} tone="info" value={loaded ? refund : undefined} foot={loaded && <span>失败订单自动退回</span>} />
    </div>
    <div className="oc-grid">
      <Panel span={8} title="消费节奏" desc="每天花掉的积分" action={<Segmented label="时间范围" value={range} onChange={setRange} options={[{ value: 14, label: '14 天' }, { value: 30, label: '30 天' }]} />}>
        {!loaded ? <SkeletonRows rows={5} /> : daily.some(r => r.value) ? <Bars key={range} rows={daily} unit=" 积分" /> : <Empty icon={Coins} title="这段时间没有消费" />}
      </Panel>
      <Panel span={4} title="积分怎么用" desc="内测期间的规则">
        <ol className="ob-rules">
          <li><Seal chars="发" size={30} /><span><b>官方发放</b>积分由官方直接发到你的账户，不支持自行充值。</span></li>
          <li><Seal chars="用" size={30} tone="hollow" /><span><b>即时扣除</b>下单时按套餐价格扣除，号码立刻归你。</span></li>
          <li><Seal chars="退" size={30} tone="ink" /><span><b>失败退回</b>订单或叠加包没有完成时，积分自动原路退回。</span></li>
        </ol>
      </Panel>
    </div>
    <Panel pad={false} title="积分明细">
      <div className="oc-toolbar" style={{ marginTop: 12 }}><Chips label="类型" items={chips} value={filter} onChange={setFilter} /></div>
      {first.error && !loaded ? <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div> : !loaded ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : !rows.length ? <Empty icon={Coins} title="还没有积分记录" />
        : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>时间</th><th>类型</th><th>说明</th><th>变动</th><th>余额</th></tr></thead>
          <tbody>{rows.map(p => <tr key={p.id}><td>{formatTime(p.createdAt)}</td><td><Pill tone={POINT_KIND[p.kind].tone}>{POINT_KIND[p.kind].label}</Pill></td>
            <td><span className="oc-cell-main" style={{ fontWeight: 400 }}>{p.description}</span>{p.orderNo && <span className="oc-cell-sub oc-mono">{p.orderNo}</span>}</td>
            <td className="oc-num" style={{ color: p.points >= 0 ? 'var(--ol-good)' : 'var(--ol-seal)' }}>{p.points > 0 ? `+${p.points}` : p.points}</td>
            <td className="oc-num">{p.balanceAfter}</td></tr>)}</tbody></table></div>}
      {cursor && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" onClick={() => void loadMore()}>加载更多</Button></div>}
    </Panel>
  </>;
}

// ---------------------------------------------------------------- 账号设置
export function AccountPage({ user, refreshUser, leases, orders }: BuyerCtx) {
  useTitle('账号设置');
  const [name, setName] = useState(user.displayName);
  const [state, setState] = useState<{ busy: boolean; ok?: boolean; error?: unknown }>({ busy: false });
  const save = async () => {
    setState({ busy: true });
    try { await api.updateProfile(name.trim()); setState({ busy: false, ok: true }); refreshUser(); } catch (error) { setState({ busy: false, error }); }
  };
  const days = Math.max(1, Math.ceil((Date.now() - new Date(user.createdAt).getTime()) / 86400000));
  return <>
    <PageHead eyebrow="账户" title="账号设置" lead="管理你的资料、提醒方式和登录安全。" />
    <div className="oc-grid">
      <Panel span={7} title="资料">
        <div className="ob-profile">
          <span className="ob-avatar" aria-hidden="true">{user.displayName.slice(0, 1).toUpperCase()}</span>
          <div><b>{user.displayName}</b><small>{user.publicNo ? `U${user.publicNo} · ` : ''}加入第 {days} 天</small></div>
          <div className="ob-profile-stats"><span><b className="oc-num">{leases.data?.length ?? '—'}</b><small>个号码</small></span><span><b className="oc-num">{orders.data?.items.length ?? '—'}</b><small>笔订单</small></span><span><b className="oc-num">{user.pointsBalance}</b><small>积分</small></span></div>
        </div>
        <dl className="oc-facts ob-facts"><dt>用户编号</dt><dd className="oc-mono">{user.publicNo ? `U${user.publicNo}` : '—'}</dd><dt>邮箱</dt><dd>{user.email}</dd><dt>注册时间</dt><dd>{formatTime(user.createdAt)}</dd></dl>
        <div className="ob-form">
          <label className="ol-field"><span>昵称</span>
            <div className="ob-inline"><input className="ol-input" value={name} maxLength={80} onChange={event => { setName(event.target.value); setState({ busy: false }); }} />
              <Button disabled={state.busy || !name.trim() || name.trim() === user.displayName} onClick={save}>{state.busy ? '保存中…' : '保存'}</Button></div></label>
          {state.ok && <Notice tone="good">已保存</Notice>}
          {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
        </div>
        <div className="ob-owned">
          <p>名下号码</p>
          {!leases.data ? <SkeletonRows rows={2} /> : leases.data.length ? leases.data.map(l => <a key={l.id} href={`/app/numbers/${l.id}`}>
            <span className="oc-num">{formatPhone(l.number)}</span><LeasePill lease={l} /><small>{l.status === 'HELD' ? `保留到 ${formatTime(l.holdUntil)}` : `到期 ${formatTime(l.expiresAt)}`}</small></a>)
            : <span className="ob-small">还没有号码，<a href="/buy">去挑一个</a>。</span>}
        </div>
      </Panel>
      <div className="ob-col" style={{ gridColumn: 'span 5' }}>
        <NotifyCard />
        <Panel title="登录与安全">
          <div className="ob-sec">
            <div><ShieldCheck size={18} aria-hidden="true" /><span><b>邮箱密码登录</b><small>{user.email}</small></span></div>
            <div><KeyRound size={18} aria-hidden="true" /><span><b>修改密码</b><small>忘记或想换密码时，通过邮箱找回并重新设置。</small></span><a className="ol-btn ol-btn-ghost ol-btn-sm" href="/forgot-password">找回密码</a></div>
          </div>
        </Panel>
        <Panel title="常见问题">
          <dl className="ob-faq">
            <dt><BellRing size={14} aria-hidden="true" />验证码多久能收到？</dt><dd>一般 1 分钟内出现在工作台，页面会自动刷新。</dd>
            <dt><Mail size={14} aria-hidden="true" />号码能发短信吗？</dt><dd>专属号只收不发，用于接收注册和登录验证码。</dd>
            <dt><UserRound size={14} aria-hidden="true" />号码会被别人用吗？</dt><dd>租期和保留期内只属于你，回收后才会重新出售。</dd>
            <dt><LifeBuoy size={14} aria-hidden="true" />积分不够怎么办？</dt><dd>内测期间积分由官方发放，请联系客服。</dd>
          </dl>
        </Panel>
      </div>
    </div>
  </>;
}
