import { useMemo, useState } from 'react';
import { RedeemInline } from './Campaigns';
import { ArrowRight, BellRing, Coins, Download, Gift, Info, KeyRound, LifeBuoy, Mail, ReceiptText, RotateCcw, ShieldCheck, Smartphone, UserRound } from 'lucide-react';
import type { OwnlineOrder, OwnlinePoints } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { RechargePanel } from '../payment/RechargePanel';
import { Button, ErrorBox, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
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
    <PageHead eyebrow={L('账户', 'Account')} title={L('订单', 'Orders')} lead={<>{L('租号、续费和保号都从余额扣款；保号费用不退。对订单或退款有疑问？', 'Rentals, renewals and number holds are paid from your balance; hold purchases are non-refundable. Need help or a refund?')} <a href="/app/support">{L('联系客服', 'Contact support')}</a></>}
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
    GRANT: { label: site.kind === 'SHOP' ? L('店主充值', 'Topped up by the shop owner') : L('官方赠送', 'Gift from OwnLine'), tone: 'ok' },
    REFERRAL: { label: L('邀请返利', 'Referral reward'), tone: 'ok' },
    SPEND: { label: L('消费', 'Spent'), tone: 'seal' }, REFUND: { label: L('退回', 'Refunded'), tone: 'info' }, RECHARGE: { label: L('充值', 'Recharge'), tone: 'info' }, OTHER: { label: L('其他', 'Other'), tone: 'mute' },
  };
  const [filter, setFilter] = useState<PointFilter>('all');
  const [range, setRange] = useState<14 | 30>(30);
  const isOfficialStore = site.kind === 'OFFICIAL' && user.role === 'USER' && user.authKind === 'LOCAL';
  // Agent shops can top up once the shop has its own merchant (the server says so through `enabled`).
  // First top-up bonus and gift codes are launch campaigns of the official store.
  const campaigns = useLoad(signal => isOfficialStore ? api.campaigns(signal).catch(() => null) : Promise.resolve(null), [isOfficialStore]);
  const shopRecharge = useLoad(signal => site.kind === 'SHOP' && user.role === 'USER' && user.authKind === 'LOCAL' ? api.rechargeOverview(signal) : Promise.resolve(null), [site.kind]);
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
  const income = summary?.received ?? (loaded ? items.filter(p => p.points > 0 && p.kind !== 'REFUND').reduce((s, p) => s + p.points, 0) : undefined);
  const spend = summary?.spent ?? (loaded ? Math.max(0, items.filter(p => p.kind === 'SPEND' || p.kind === 'REFUND').reduce((s, p) => s - p.points, 0)) : undefined);
  const bonus = first.data?.bonus ?? 0;
  const visibleKinds: OwnlinePoints['items'][number]['kind'][] = ['RECHARGE', 'GRANT', 'REFERRAL', 'SPEND', 'REFUND', 'OTHER'];
  const chips: ChipItem<PointFilter>[] = [{ value: 'all', label: L('全部', 'All') }, ...visibleKinds.map(k => ({ value: k, label: pointKind[k].label, tone: pointKind[k].tone }))];

  const firstTopup = campaigns.data?.firstTopup.enabled && !campaigns.data.firstTopup.used && campaigns.data.firstTopup.bonusPoints > 0
    ? { minPoints: campaigns.data.firstTopup.minPoints, bonusPoints: campaigns.data.firstTopup.bonusPoints } : null;
  const refreshAfterCredit = () => { first.reload(); campaigns.reload(); reloadAll(); };
  const [rulesOpen, setRulesOpen] = useState(false);
  const [redeemOpen, setRedeemOpen] = useState(false);
  const hasGiftCodes = isOfficialStore && Boolean(campaigns.data?.giftCodes.enabled);
  const absBalParts = usd(Math.abs(balance)).slice(1).split('.');

  return <div className="ob-points">
    <header className="ob-points-top">
      <div className="ob-points-crumb">
        <span>{L('账户', 'Account')}</span>
        <span className="ob-points-sep" aria-hidden="true">/</span>
        <strong>{L('账单与付款', 'Billing & Payments')}</strong>
      </div>
      <div className="ob-points-acts">
        <button type="button" className="ob-ghost-pill" aria-expanded={rulesOpen} aria-controls="ob-points-rules" onClick={() => setRulesOpen(value => !value)}>
          <Info size={14} aria-hidden="true" />
          <span>{L('结算说明', 'Billing guide')}</span>
        </button>
        <a className="ob-ghost-pill" href="/buy">
          <span>{L('订阅新号码', 'Browse plans')}</span>
          <ArrowRight size={14} aria-hidden="true" />
        </a>
      </div>
    </header>

    {rulesOpen && <div id="ob-points-rules" className="ob-points-rules">
      <div className="ob-points-rules-head">
        <strong>{L('订阅计费与退款说明', 'Subscription billing & refund notes')}</strong>
        <button type="button" className="ob-textlink" onClick={() => setRulesOpen(false)}>{L('收起', 'Hide')}</button>
      </div>
      <p>{L('• 所有订阅与续期均以美元（USD）计价；老客户或企业客户可随时发邮件至 support@getownline.com 申请人工/银行转账续费协助。', '• All subscriptions and renewals are priced in USD. Returning and business customers may email support@getownline.com for manual invoice/bank transfer renewal.')}</p>
      <p>{L('• 未成功交付的订单自动退回；如需原路退款，请发邮件至 support@getownline.com，审核通过后 3–7 个工作日原路退回原支付方式（详见 /refund）。', '• Undelivered orders are returned automatically; for original-method refunds, email support@getownline.com (processed within 3–7 business days once approved; see /refund).')}</p>
    </div>}

    <section className="ob-bal" aria-label={L('账单汇总', 'Billing summary')}>
      <div className="ob-bal-grid">
        <div className="ob-bal-main">
          <div className="ob-bal-kicker">
            <span className="ob-bal-label"><i aria-hidden="true" />{L('待结订阅款项 · USD', 'Available plan credit · USD')}</span>
            <span className="ob-bal-tag">{L('可用于新购与续期', 'For plans & renewals')}</span>
          </div>
          <div className="ob-bal-value-row">
            <strong className="ob-bal-amt">{loaded || first.error
              ? <><span className="ob-bal-cur">{balance < 0 ? '-$' : '$'}</span><span className="ob-bal-int">{absBalParts[0]}</span>{absBalParts[1] !== undefined && <span className="ob-bal-dec">.{absBalParts[1]}</span>}</>
              : <span className="oc-skel" style={{ width: 150, height: 42 }} />}</strong>
            {bonus > 0 && <span className="ob-bal-bonus">
              <i aria-hidden="true" />
              {L(<>含赠送金 <b>{usd(bonus)}</b></>, <>Includes <b>{usd(bonus)}</b> bonus</>)}
              <span className="ob-bal-dot" aria-hidden="true">·</span>
              <span>{L('消费先扣', 'spent first')}</span>
            </span>}
          </div>
        </div>
        <div className="ob-bal-aside">
          <div className="ob-bal-metrics">
            <div className="ob-bal-metric">
              <span>{summary ? L('累计获得', 'Total received') : L('已加载获得', 'Received')}</span>
              <b>{loaded ? usd(income) : '—'}</b>
            </div>
            <span className="ob-bal-vdiv" aria-hidden="true" />
            <div className="ob-bal-metric">
              <span>{summary ? L('累计消费', 'Total spent') : L('已加载消费', 'Spent')}</span>
              <b className="is-muted">{loaded ? usd(spend) : '—'}</b>
            </div>
          </div>
          {hasGiftCodes && <button type="button" className="ob-ghost-pill" aria-expanded={redeemOpen} aria-controls="ob-redeem-form" onClick={() => setRedeemOpen(value => !value)}>
            <Gift size={14} aria-hidden="true" />
            <span>{L('兑换码', 'Gift code')}</span>
          </button>}
        </div>
      </div>
      {hasGiftCodes && <RedeemInline open={redeemOpen} onClose={() => setRedeemOpen(false)} onDone={refreshAfterCredit} />}
    </section>

    <div className="ob-points-col">
      {canSeeRecharge && <div id="recharge" style={{ scrollMarginTop: 80 }}><RechargePanel visible={canSeeRecharge} showUnavailable={isOfficialStore} userId={user.id}
        getOverview={api.rechargeOverview} createOrder={api.createRecharge} getOrder={api.rechargeOrder} refreshOrder={api.refreshRechargeOrder}
        onBalanceRefresh={refreshAfterCredit} firstTopup={firstTopup} currentBalance={balance} /></div>}
    </div>
    {anySpend && <Panel className="ob-flat" title={L('消费节奏', 'Spending')} desc={summary ? (filter === 'all' ? L('全部记录的每天消费金额', 'Daily spending across all records') : L('全部消费记录，不受明细筛选影响', 'All spending, independent of the filter below')) : L('仅已加载记录的消费金额', 'Spending in loaded rows only')} action={<Segmented label={L('时间范围', 'Time range')} value={range} onChange={setRange} options={[{ value: 14, label: L('14 天', '14 d') }, { value: 30, label: L('30 天', '30 d') }]} />}>
      {!loaded ? <SkeletonRows rows={5} /> : chart.some(r => r.value) ? <Bars key={range} rows={chart} format={usd} /> : <Empty icon={Coins} title={L('这段时间没有消费', 'No spending in this period')} />}
    </Panel>}
    <Panel className="ob-flat" pad={false} title={L('账单流水明细', 'Billing history')} desc={filter === 'all' ? undefined : L('已按类型查询全部记录', 'All records of this type')}>
      <div className="oc-toolbar" style={{ marginTop: 12 }}><Chips label={L('类型', 'Type')} items={chips} value={filter} onChange={setFilter} /></div>
      {Boolean(first.error) && loaded && <div className="oc-panel-body" style={{ paddingBottom: 0 }}><ErrorBox error={first.error} onRetry={first.reload} /></div>}
      {first.error && !loaded ? <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div> : !loaded ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : !rows.length ? <Empty icon={Coins} title={filter === 'all' ? L('还没有账单记录', 'No billing activity yet') : L('这个类型还没有记录', 'No records of this type yet')} />
        : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('时间', 'Time')}</th><th>{L('类型', 'Type')}</th><th>{L('说明', 'Description')}</th><th>{L('变动', 'Amount')}</th><th>{L('结余', 'Remaining')}</th></tr></thead>
          <tbody>{rows.map(p => <tr key={p.id}><td>{formatTime(p.createdAt)}</td><td><Pill tone={pointKind[p.kind].tone}>{pointKind[p.kind].label}</Pill></td>
            <td><span className="oc-cell-main" style={{ fontWeight: 500 }}>{pointsDescription(p.description)}</span>{p.orderNo && <span className="oc-cell-sub oc-mono">{p.orderNo}</span>}</td>
            <td className="oc-num" style={{ color: p.points >= 0 ? 'var(--ol-good)' : 'var(--ol-seal)' }}>{usd(p.points, { sign: true })}</td>
            <td className="oc-num">{usd(p.balanceAfter)}</td></tr>)}</tbody></table></div>}
      {list.moreError !== undefined && <div className="oc-panel-body"><ErrorBox error={list.moreError} onRetry={() => void list.loadMore()} /></div>}
      {list.hasMore && !first.loading && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={list.loadingMore} onClick={() => void list.loadMore()}>{list.loadingMore ? L('正在读取…', 'Loading…') : L('加载更多', 'Load more')}</Button></div>}
    </Panel>
  </div>;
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
            <span className="oc-num">{formatPhone(l.number)}</span><LeasePill lease={l} /><small>{l.status === 'HELD' ? L(`保留到 ${formatTime(l.holdUntil)}`, `Grace until ${formatTime(l.holdUntil)}`) : l.status === 'RELEASED' ? L(`已于 ${formatTime(l.expiresAt)} 到期`, `Expired ${formatTime(l.expiresAt)}`) : L(`到期 ${formatTime(l.expiresAt)}`, `Expires ${formatTime(l.expiresAt)}`)}</small></a>)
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
            <dt><BellRing size={14} aria-hidden="true" />{L('业务通知多久能收到？', 'How fast do incoming messages arrive?')}</dt><dd>{L('一般 1 分钟内出现在云端收件箱，页面会自动刷新，也可配置邮件或 Webhook 转发。', 'Usually within a minute in your cloud inbox, with optional email or webhook forwarding.')}</dd>
            <dt><Mail size={14} aria-hidden="true" />{L('号码支持哪些通信功能？', 'What messaging features are supported?')}</dt><dd>{L('专属工作号码专注入站业务消息接收与云端收件箱托管，不支持外发短信或语音通话。', 'Dedicated numbers focus on inbound business messaging and cloud inbox hosting (no outbound SMS or voice calls).')}</dd>
            <dt><UserRound size={14} aria-hidden="true" />{L('号码会被别人使用吗？', 'Is my number exclusive to my workspace?')}</dt><dd>{L('订阅有效期内及 7 天宽限期内仅归您的工作台独享，数据严格隔离。', 'It stays exclusive to your workspace during your subscription and 7-day grace period, with strict data isolation.')}</dd>
            <dt><LifeBuoy size={14} aria-hidden="true" />{L('如何付款或申请人工续费？', 'How do I pay or renew?')}</dt><dd>{isShop ? L('请联系店主处理本店订阅与续期结算。', 'Contact the store owner for billing and renewals on this storefront.') : L('支持页面展示的在线安全支付通道（美元 USD 结算）；企业与老客户亦可发邮件至 support@getownline.com 申请人工/银行转账续费。', 'Pay in USD via available secure online payment channels, or email support@getownline.com for manual invoice/bank transfer renewal.')}</dd>
          </dl>
          <SupportLink className="ol-btn ol-btn-ghost ol-btn-sm" />
        </Panel>
      </div>
    </div>
  </>;
}
