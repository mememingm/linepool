import { useMemo, useState } from 'react';
import { CampaignStrip } from './Campaigns';
import { BellRing, Coins, Download, KeyRound, LifeBuoy, Mail, ReceiptText, RotateCcw, ShieldCheck, Smartphone, TrendingDown, TrendingUp, UserRound, Wallet } from 'lucide-react';
import type { OwnlineOrder, OwnlinePoints } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { RechargePanel } from '../payment/RechargePanel';
import { Button, ErrorBox, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import { Bars, Chips, Empty, Kpi, PageHead, Panel, Pill, SearchField, Segmented, SkeletonRows, Sparkline, dayKey, exportCsv, lastDays, useDaily, type ChipItem, type Tone } from '../console/kit';
import type { BuyerCtx } from './BuyerShell';
import { LeasePill, NotifyCard, pointsDescription, useCursorPages } from './parts';
import { L } from '../i18n';
import { usePacks, useSite } from '../site';
import { usd } from '../money';
import { SupportLink } from '../SupportLink';

export const orderKind = { RENT: L('租号', 'Rental'), RENEW: L('续费', 'Renewal'), SMS_PACK: L('叠加包', 'SMS pack'), HOLD_EXTEND: L('保号', 'Number hold') } as const;
const ORDER_STATUS: Record<OwnlineOrder['status'], { label: string; tone: Tone }> = { COMPLETED: { label: L('已完成', 'Completed'), tone: 'ok' }, PENDING: { label: L('处理中', 'Processing'), tone: 'info' }, FAILED: { label: L('失败', 'Failed'), tone: 'bad' } };
export function orderStatus(status: OwnlineOrder['status']) { return <Pill tone={ORDER_STATUS[status].tone}>{ORDER_STATUS[status].label}</Pill>; }
function orderDetails(order: OwnlineOrder) {
  if (order.kind === 'HOLD_EXTEND' && order.planDays) return L(`保号 ${order.planDays} 天`, `Hold number for ${order.planDays} days`);
  if (order.planDays) return L(`${order.planDays} 天`, `${order.planDays} days`);
  return order.packSize ? L(`${order.packSize} 条`, `${order.packSize} SMS`) : '—';
}


// ---------------------------------------------------------------- 订单
type KindFilter = 'all' | OwnlineOrder['kind'] | 'FAILED';
export function OrdersPage(_: BuyerCtx) {
  useTitle(L('订单', 'Orders'));
  const packsOn = usePacks();
  const params = new URLSearchParams(window.location.search);
  const [kind, setKind] = useState<KindFilter>((['RENT', 'RENEW', 'SMS_PACK', 'HOLD_EXTEND', 'FAILED'] as const).find(k => k === params.get('kind')) ?? 'all');
  const [term, setTerm] = useState(params.get('q') ?? '');
  const first = useLoad(signal => api.orders(null, signal));
  const list = useCursorPages(first.data, (cursor, signal) => api.orders(cursor, signal));
  const items = list.items;
  const done = items.filter(o => o.status === 'COMPLETED');
  const spent = done.reduce((s, o) => s + o.points, 0);
  const count = (k: OwnlineOrder['kind']) => items.filter(o => o.kind === k).length;
  const t = term.trim().toUpperCase(), d = term.replace(/\D/g, '');
  const rows = items.filter(o => (kind === 'all' || (kind === 'FAILED' ? o.status === 'FAILED' : o.kind === kind)) && (!t || o.orderNo.includes(t) || (d.length >= 2 && o.number.includes(d))));
  const daily = useDaily(done, o => o.createdAt, 30, o => o.points);
  const chips: ChipItem<KindFilter>[] = [{ value: 'all', label: L('全部', 'All') }, { value: 'RENT', label: L('租号', 'Rental') }, { value: 'RENEW', label: L('续费', 'Renewal') },
    ...(packsOn || count('SMS_PACK') ? [{ value: 'SMS_PACK' as const, label: L('叠加包', 'SMS pack') }] : []), { value: 'HOLD_EXTEND', label: L('保号', 'Number hold') }, { value: 'FAILED', label: L('失败', 'Failed'), tone: 'bad' }];
  const loaded = first.data !== undefined;
  const complete = loaded && !list.hasMore;

  return <>
    <PageHead eyebrow={L('账户', 'Account')} title={L('订单', 'Orders')} lead={L('租号、续费和保号都从余额扣款；保号费用不退。', 'Rentals, renewals and number holds are paid from your balance; successful hold purchases are non-refundable.')}
      actions={<button type="button" className="ol-btn ol-btn-ghost ol-btn-md" disabled={!rows.length} onClick={() => exportCsv(`ownline-orders-${new Date().toISOString().slice(0, 10)}.csv`, [[L('订单号', 'Order no.'), L('类型', 'Type'), L('号码', 'Number'), L('内容', 'Details'), L('金额 (USD)', 'Amount (USD)'), L('状态', 'Status'), L('时间', 'Time'), L('到期', 'Expires')], ...rows.map(o => [o.orderNo, orderKind[o.kind], o.number, orderDetails(o), (o.points / 100).toFixed(2), ORDER_STATUS[o.status].label, formatTime(o.createdAt), o.expiresAt ? formatTime(o.expiresAt) : ''])])}><Download size={15} aria-hidden="true" />{L('导出 CSV', 'Export CSV')}</button>} />
    <div className="oc-kpis">
      <Kpi label={complete ? L('订单', 'Orders') : L('已加载订单', 'Loaded orders')} icon={ReceiptText} value={loaded ? items.length : undefined} foot={loaded && <span>{complete ? L('全部订单', 'All orders') : L('加载更多可查看更早的订单', 'Load more to see earlier orders')}</span>} />
      <Kpi label={complete ? L('累计花费', 'Total spent') : L('已加载花费', 'Loaded spend')} icon={Coins} tone="seal" money value={loaded ? spent : undefined} side={<Sparkline values={daily.map(r => r.value)} />} foot={loaded && <span>{L(`近 30 天 ${usd(daily.reduce((s, r) => s + r.value, 0))}`, `${usd(daily.reduce((s, r) => s + r.value, 0))} in the last 30 days`)}{!complete && L('（按已加载订单）', ' (loaded orders only)')}</span>} />
      <Kpi label={L('租号', 'Rental')} icon={Smartphone} tone="ok" value={loaded ? count('RENT') : undefined} foot={loaded && <span>{L(`续费 ${count('RENEW')} 次`, `${count('RENEW')} renewals`)}{!complete && L('（已加载）', ' (loaded)')}</span>} />
      {(packsOn || count('SMS_PACK') > 0) && <Kpi label={L('叠加包', 'SMS pack')} icon={KeyRound} tone="info" value={loaded ? count('SMS_PACK') : undefined} foot={loaded && <span>{L('共', 'Total')} {items.filter(o => o.kind === 'SMS_PACK' && o.status === 'COMPLETED').reduce((s, o) => s + (o.packSize ?? 0), 0)} {L('条额度', 'SMS')}{!complete && L('（已加载）', ' (loaded)')}</span>} />}
    </div>
    <Panel pad={false}>
      <div className="oc-toolbar"><Chips label={L('订单类型', 'Order type')} items={chips} value={kind} onChange={setKind} /><span className="oc-grow" /><SearchField value={term} onChange={setTerm} placeholder={L('订单号或号码', 'Order no. or number')} /></div>
      {!complete && loaded && <p className="oc-panel-body ol-muted" style={{ paddingBottom: 0 }}>{L('类型和搜索只筛选已加载的订单。', 'Type and search filter only the orders loaded so far.')}</p>}
      {first.error && !loaded ? <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div> : !loaded ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : !rows.length ? <Empty icon={ReceiptText} title={items.length ? L('没有符合条件的订单', 'No matching orders') : L('还没有订单', 'No orders yet')} action={items.length ? undefined : <a className="ol-btn ol-btn-primary ol-btn-sm" href="/buy">{L('去挑号码', 'Pick a number')}</a>} />
        : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('订单', 'Order')}</th><th>{L('号码', 'Number')}</th><th>{L('内容', 'Details')}</th><th>{L('金额', 'Amount')}</th><th>{L('状态', 'Status')}</th><th>{L('时间', 'Time')}</th></tr></thead>
          <tbody>{rows.map(o => <tr key={o.id}>
            <td><span className="oc-cell-main">{orderKind[o.kind]}</span><span className="oc-cell-sub oc-mono">{o.orderNo}</span></td>
            <td>{o.leaseId ? <a className="oc-num" href={`/app/numbers/${o.leaseId}`}>{formatPhone(o.number)}</a> : <span className="oc-num">{formatPhone(o.number)}</span>}</td>
            <td><span className="oc-cell-main">{orderDetails(o)}</span>{o.expiresAt && <span className="oc-cell-sub">{o.kind === 'HOLD_EXTEND' ? L('保留到', 'Retained until') : L('到期', 'Expires')} {formatTime(o.expiresAt)}</span>}</td>
            <td className="oc-num">{usd(o.points)}</td>
            <td>{orderStatus(o.status)}{o.failureReason && <span className="oc-cell-sub">{o.failureReason}</span>}</td>
            <td>{formatTime(o.createdAt)}</td></tr>)}</tbody></table></div>}
      {list.moreError !== undefined && <div className="oc-panel-body"><ErrorBox error={list.moreError} onRetry={() => void list.loadMore()} /></div>}
      {list.hasMore && !first.loading && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={list.loadingMore} onClick={() => void list.loadMore()}>{list.loadingMore ? L('正在读取…', 'Loading…') : L('加载更多', 'Load more')}</Button></div>}
    </Panel>
  </>;
}

// ---------------------------------------------------------------- 余额
type PointFilter = 'all' | OwnlinePoints['items'][number]['kind'];
export function PointsPage({ user, reloadAll }: BuyerCtx) {
  useTitle(L('余额', 'Balance'));
  const site = useSite();
  const pointKind: Record<OwnlinePoints['items'][number]['kind'], { label: string; tone: Tone }> = {
    GRANT: { label: site.kind === 'SHOP' ? L('店主充值', 'Topped up by the shop owner') : L('官方发放', 'Issued officially'), tone: 'ok' },
    REFERRAL: { label: L('邀请返利', 'Referral reward'), tone: 'ok' },
    SPEND: { label: L('消费', 'Spent'), tone: 'seal' }, REFUND: { label: L('退回', 'Refunded'), tone: 'info' }, RECHARGE: { label: L('充值', 'Recharge'), tone: 'info' }, OTHER: { label: L('其他', 'Other'), tone: 'mute' },
  };
  const [filter, setFilter] = useState<PointFilter>('all');
  const [range, setRange] = useState<14 | 30>(30);
  const isOfficialStore = site.kind === 'OFFICIAL' && user.role === 'USER' && user.authKind === 'LOCAL';
  // Agent shops can top up once the shop has its own merchant (the server says so through `enabled`).
  const shopRecharge = useLoad(signal => site.kind === 'SHOP' && user.role === 'USER' && user.authKind === 'LOCAL' ? api.rechargeOverview(signal) : Promise.resolve(null), [site.kind]);
  const canTopUp = isOfficialStore || Boolean(shopRecharge.data?.enabled);
  // The area is mounted whenever the buyer may have an order to check, even after new top-ups are disabled.
  const canSeeRecharge = isOfficialStore || Boolean(shopRecharge.data);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // Filters run on the server so every page contains only the requested kind; the first page also carries
  // the account-wide summary, which stays whole-wallet when a kind is selected.
  const first = useLoad(signal => api.points(null, signal, { kind: filter === 'all' ? undefined : filter, tz: timeZone }), [filter]);
  const list = useCursorPages(first.data, (cursor, signal) => api.points(cursor, signal, { kind: filter === 'all' ? undefined : filter }));
  const items = list.items;
  const balance = first.data?.balance ?? user.pointsBalance;
  const summary = first.data?.summary;
  const loaded = first.data !== undefined;
  const income = summary?.received ?? (loaded ? items.filter(p => p.points > 0 && p.kind !== 'REFUND').reduce((s, p) => s + p.points, 0) : undefined);
  const spend = summary?.spent ?? (loaded ? Math.max(0, items.filter(p => p.kind === 'SPEND' || p.kind === 'REFUND').reduce((s, p) => s - p.points, 0)) : undefined);
  const curve = useMemo(() => [...items].reverse().map(p => p.balanceAfter), [items]);
  const daily = useMemo(() => {
    if (summary) {
      const byDay = new Map(summary.dailySpent.map(row => [row.day, row.points] as const));
      return lastDays(30).map(day => ({ ...day, value: byDay.get(day.key) ?? 0 }));
    }
    const byDay = new Map<string, number>();
    for (const p of items) if (p.kind === 'SPEND' && p.points < 0) byDay.set(dayKey(p.createdAt), (byDay.get(dayKey(p.createdAt)) ?? 0) - p.points);
    return lastDays(30).map(day => ({ ...day, value: byDay.get(day.key) ?? 0 }));
  }, [summary, items]);
  const chart = daily.slice(-range);
  const anySpend = !loaded || daily.some(r => r.value > 0);
  const rows = items;
  const bonus = first.data?.bonus ?? 0;
  const visibleKinds: OwnlinePoints['items'][number]['kind'][] = ['RECHARGE', 'GRANT', 'REFERRAL', 'SPEND', 'REFUND', 'OTHER'];
  const chips: ChipItem<PointFilter>[] = [{ value: 'all', label: L('全部', 'All') }, ...visibleKinds.map(k => ({ value: k, label: pointKind[k].label, tone: pointKind[k].tone }))];

  return <>
    <PageHead eyebrow={L('账户', 'Account')} title={L('余额', 'Balance')} lead={L('余额以美元计，用于租号、续费和保号，长期有效。保号不增加收码时间，费用不退。', 'Your balance is in US dollars and never expires. It pays for rentals, renewals and number holds. Holds do not add receiving time and are non-refundable.')}
      actions={<>{canTopUp && <a className="ol-btn ol-btn-primary ol-btn-md" href="#recharge" onClick={event => { event.preventDefault(); document.getElementById('recharge')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}><Wallet size={15} aria-hidden="true" />{L('充值', 'Top up')}</a>}
        <a className={`ol-btn ${canTopUp ? 'ol-btn-ghost' : 'ol-btn-primary'} ol-btn-md`} href="/buy">{L('去挑号码', 'Pick a number')}</a></>} />
    <div className="oc-kpis" data-count="3">
      <Kpi label={L('当前余额', 'Balance')} icon={Coins} tone="seal" money value={balance} side={filter === 'all' && curve.length > 1 ? <Sparkline values={curve} /> : undefined} foot={<span>{bonus > 0 ? L(`其中赠送金 ${usd(bonus)}，消费时先扣`, `Includes ${usd(bonus)} bonus, spent first`) : filter === 'all' ? L('余额走势', 'Balance trend') : L('当前筛选的记录', 'Filtered activity')}</span>} />
      <Kpi label={summary ? L('累计获得', 'Total received') : L('已加载获得', 'Received in loaded rows')} icon={TrendingUp} tone="ok" money value={loaded ? income : undefined} foot={loaded && <span>{summary ? L('充值、官方赠送与邀请返利；退回不计入', 'Top-ups, official grants and referral rewards; refunds excluded') : L('仅统计已加载记录，加载更多后会更新', 'Loaded rows only; updates as you load more')}</span>} />
      <Kpi label={summary ? L('累计消费', 'Total spent') : L('已加载消费', 'Spent in loaded rows')} icon={TrendingDown} money value={loaded ? spend : undefined} foot={loaded && <span>{summary ? L('已完成的租号、续费和保号', 'Completed rentals, renewals and number holds') : L('仅统计已加载记录，加载更多后会更新', 'Loaded rows only; updates as you load more')}</span>} />
    </div>
    {isOfficialStore && <CampaignStrip onChanged={() => { first.reload(); reloadAll(); }} />}
    {canSeeRecharge && <div id="recharge" style={{ scrollMarginTop: 80 }}><RechargePanel visible={canSeeRecharge} showUnavailable={isOfficialStore} userId={user.id}
      getOverview={api.rechargeOverview} createOrder={api.createRecharge} getOrder={api.rechargeOrder} refreshOrder={api.refreshRechargeOrder}
      onBalanceRefresh={() => { first.reload(); reloadAll(); }} /></div>}
    <div className="oc-grid">
      {/* An empty chart only takes room; until there is spending, the rules run as one row. */}
      {anySpend && <>
      <Panel span={8} title={L('消费节奏', 'Spending')} desc={summary ? (filter === 'all' ? L('全部记录的每天消费金额', 'Daily spending across all records') : L('全部消费记录，不受明细筛选影响', 'All spending, independent of the filter below')) : L('仅已加载记录的消费金额', 'Spending in loaded rows only')} action={<Segmented label={L('时间范围', 'Time range')} value={range} onChange={setRange} options={[{ value: 14, label: L('14 天', '14 d') }, { value: 30, label: L('30 天', '30 d') }]} />}>
        {!loaded ? <SkeletonRows rows={5} /> : chart.some(r => r.value) ? <Bars key={range} rows={chart} format={usd} /> : <Empty icon={Coins} title={L('这段时间没有消费', 'No spending in this period')} />}
      </Panel>
      </>}
      <Panel span={anySpend ? 4 : 12} title={L('余额怎么用', 'How your balance works')} desc={L('余额使用规则', 'Balance rules')}>
        <ol className="ob-rules" data-row={anySpend ? undefined : true}>
          <li><Seal chars="存" size={30} /><span><b>{L('长期有效', 'Never expires')}</b>{L('充值的余额一直保留，用不完也不会过期。邀请返利计入赠送金，消费时先扣赠送金；余额和返利都不能提现。', 'Top-ups stay in your balance and never expire. Referral rewards are bonus funds, spent before the rest; neither can be withdrawn.')}</span></li>
          <li><Seal chars="用" size={30} tone="hollow" /><span><b>{L('即时扣除', 'Deducted instantly')}</b>{L('下单时按套餐价格扣除，号码立刻归你。', 'The plan price is deducted when you order and the number is yours immediately.')}</span></li>
          <li><Seal chars="退" size={30} tone="ink" /><span><b>{L('失败退回', 'Refunded on failure')}</b>{L('订单没有完成时，金额自动原路退回余额。', 'If an order doesn\'t complete, the money goes back to your balance automatically.')}</span></li>
        </ol>
      </Panel>
    </div>
    <Panel pad={false} title={L('余额明细', 'Balance history')} desc={filter === 'all' ? undefined : L('已按类型查询全部记录', 'All records of this type')}>
      <div className="oc-toolbar" style={{ marginTop: 12 }}><Chips label={L('类型', 'Type')} items={chips} value={filter} onChange={setFilter} /></div>
      {Boolean(first.error) && loaded && <div className="oc-panel-body" style={{ paddingBottom: 0 }}><ErrorBox error={first.error} onRetry={first.reload} /></div>}
      {first.error && !loaded ? <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div> : !loaded ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : !rows.length ? <Empty icon={Coins} title={filter === 'all' ? L('还没有余额记录', 'No balance activity yet') : L('这个类型还没有记录', 'No records of this type yet')} />
        : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('时间', 'Time')}</th><th>{L('类型', 'Type')}</th><th>{L('说明', 'Description')}</th><th>{L('变动', 'Change')}</th><th>{L('余额', 'Balance')}</th></tr></thead>
          <tbody>{rows.map(p => <tr key={p.id}><td>{formatTime(p.createdAt)}</td><td><Pill tone={pointKind[p.kind].tone}>{pointKind[p.kind].label}</Pill></td>
            <td><span className="oc-cell-main" style={{ fontWeight: 500 }}>{pointsDescription(p.description)}</span>{p.orderNo && <span className="oc-cell-sub oc-mono">{p.orderNo}</span>}</td>
            <td className="oc-num" style={{ color: p.points >= 0 ? 'var(--ol-good)' : 'var(--ol-seal)' }}>{usd(p.points, { sign: true })}</td>
            <td className="oc-num">{usd(p.balanceAfter)}</td></tr>)}</tbody></table></div>}
      {list.moreError !== undefined && <div className="oc-panel-body"><ErrorBox error={list.moreError} onRetry={() => void list.loadMore()} /></div>}
      {list.hasMore && !first.loading && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={list.loadingMore} onClick={() => void list.loadMore()}>{list.loadingMore ? L('正在读取…', 'Loading…') : L('加载更多', 'Load more')}</Button></div>}
    </Panel>
  </>;
}

// ---------------------------------------------------------------- 账号设置
export function AccountPage({ user, refreshUser, leases, orders }: BuyerCtx) {
  useTitle(L('账号设置', 'Settings'));
  const isShop = useSite().kind === 'SHOP';
  const [name, setName] = useState(user.displayName);
  const [state, setState] = useState<{ busy: boolean; ok?: boolean; error?: unknown }>({ busy: false });
  const save = async () => {
    setState({ busy: true });
    try { await api.updateProfile(name.trim()); setState({ busy: false, ok: true }); refreshUser(); } catch (error) { setState({ busy: false, error }); }
  };
  const days = Math.max(1, Math.ceil((Date.now() - new Date(user.createdAt).getTime()) / 86400000));
  return <>
    <PageHead eyebrow={L('账户', 'Account')} title={L('账号设置', 'Settings')} lead={L('管理你的资料、提醒方式和登录安全。', 'Manage your profile, notifications and sign-in security.')} />
    <div className="oc-grid">
      <Panel span={7} title={L('资料', 'Profile')}>
        <div className="ob-profile">
          <span className="ob-avatar" aria-hidden="true">{user.displayName.slice(0, 1).toUpperCase()}</span>
          <div><b>{user.displayName}</b><small>{user.publicNo ? `U${user.publicNo} · ` : ''}{L(`加入第 ${days} 天`, `Day ${days} with us`)}</small></div>
          <div className="ob-profile-stats"><span><b className="oc-num">{leases.data?.length ?? '—'}</b><small>{L('个号码', 'numbers')}</small></span><span><b className="oc-num">{orders.data?.items.length ?? '—'}</b><small>{L('笔订单', 'orders')}</small></span><span><b className="oc-num">{usd(user.pointsBalance)}</b><small>{L('余额', 'Balance')}</small></span></div>
        </div>
        <dl className="oc-facts ob-facts"><dt>{L('用户编号', 'User ID')}</dt><dd className="oc-mono">{user.publicNo ? `U${user.publicNo}` : '—'}</dd><dt>{L('邮箱', 'Email')}</dt><dd>{user.email}</dd><dt>{L('注册时间', 'Joined')}</dt><dd>{formatTime(user.createdAt)}</dd></dl>
        <div className="ob-form">
          <label className="ol-field"><span>{L('昵称', 'Display name')}</span>
            <div className="ob-inline"><input className="ol-input" value={name} maxLength={80} onChange={event => { setName(event.target.value); setState({ busy: false }); }} />
              <Button disabled={state.busy || !name.trim() || name.trim() === user.displayName} onClick={save}>{state.busy ? L('保存中…', 'Saving…') : L('保存', 'Save')}</Button></div></label>
          {state.ok && <Notice tone="good">{L('已保存', 'Saved')}</Notice>}
          {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
        </div>
        <div className="ob-owned">
          <p>{L('名下号码', 'Your numbers')}</p>
          {!leases.data ? <SkeletonRows rows={2} /> : leases.data.length ? leases.data.map(l => <a key={l.id} href={`/app/numbers/${l.id}`}>
            <span className="oc-num">{formatPhone(l.number)}</span><LeasePill lease={l} /><small>{l.status === 'HELD' ? L(`保留到 ${formatTime(l.holdUntil)}`, `Held until ${formatTime(l.holdUntil)}`) : L(`到期 ${formatTime(l.expiresAt)}`, `Expires ${formatTime(l.expiresAt)}`)}</small></a>)
            : <span className="ob-small">{L(<>还没有号码，<a href="/buy">去挑一个</a>。</>, <>No numbers yet — <a href="/buy">pick one</a>.</>)}</span>}
        </div>
      </Panel>
      <div className="ob-col" style={{ gridColumn: 'span 5' }}>
        <NotifyCard />
        <Panel title={L('登录与安全', 'Sign-in & security')}>
          <div className="ob-sec">
            <div><ShieldCheck size={18} aria-hidden="true" /><span><b>{L('邮箱密码登录', 'Email and password sign-in')}</b><small>{user.email}</small></span></div>
            <div><KeyRound size={18} aria-hidden="true" /><span><b>{L('修改密码', 'Change password')}</b><small>{L('忘记或想换密码时，通过邮箱找回并重新设置。', 'Forgot it or want a new one? Reset it via email.')}</small></span><a className="ol-btn ol-btn-ghost ol-btn-sm" href="/forgot-password">{L('找回密码', 'Reset password')}</a></div>
          </div>
        </Panel>
        <Panel title={L('常见问题', 'FAQ')}>
          <dl className="ob-faq">
            <dt><BellRing size={14} aria-hidden="true" />{L('验证码多久能收到？', 'How fast do codes arrive?')}</dt><dd>{L('一般 1 分钟内出现在工作台，页面会自动刷新。', 'Usually within a minute; the console refreshes automatically.')}</dd>
            <dt><Mail size={14} aria-hidden="true" />{L('号码能发短信吗？', 'Can the number send SMS?')}</dt><dd>{L('专属号只收不发，用于接收注册和登录验证码。', 'No — numbers here are receive-only, for sign-up and sign-in codes.')}</dd>
            <dt><UserRound size={14} aria-hidden="true" />{L('号码会被别人用吗？', 'Will anyone else use my number?')}</dt><dd>{L('租期和保留期内只属于你，回收后才会重新出售。', 'It\'s yours during the term and grace period; it\'s only resold after release.')}</dd>
            <dt><LifeBuoy size={14} aria-hidden="true" />{L('余额不够怎么办？', 'Not enough balance?')}</dt><dd>{isShop ? L('店铺开通收款后可以在本页用 USDT 充值；否则请联系店主为你发放余额。', 'Once the shop accepts payments you can top up with USDT on this page; otherwise ask the shop owner to add balance.') : L('在「余额」页充值，USDT 按 1:1 计入美元余额，余额长期有效。', 'Top up on the Balance page. USDT is credited 1:1 in US dollars and never expires.')}</dd>
          </dl>
          <SupportLink className="ol-btn ol-btn-ghost ol-btn-sm" />
        </Panel>
      </div>
    </div>
  </>;
}
