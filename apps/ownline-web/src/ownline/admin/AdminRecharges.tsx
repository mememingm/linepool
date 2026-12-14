import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, CreditCard, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import { formatRechargeAmount } from '@westripa/contracts';
import type { OwnlineAdminRechargeQuery, OwnlineAdminRechargeRecord, OwnlineAdminShopFilter } from '@westripa/contracts/ownline';
import { api, errorText } from '../api';
import { IS_DUPLEX } from '../brand';
import { Chips, Empty, Kpi, PageHead, Pager, Pill, SkeletonRows, useQueryParam, type ChipItem } from '../console/kit';
import { L, LOCALE } from '../i18n';
import { usd } from '../money';
import { RECHARGE_STATUS } from '../payment/status';
import { Button, CopyButton, ErrorBox, Field, Modal, Notice, formatTime, go, useLoad, useTitle } from '../ui';
import { parseShopFilterParam, ShopBadge, ShopScopeSelect } from './ShopScopeSelect';

type RechargeFilter = '' | 'review' | 'SUCCEEDED' | 'PENDING' | 'STRIPE' | 'WECHAT_PAY' | 'USDT';
type SegmentFilter = 'ALL' | 'RETAIL' | 'B2B';

const FILTERS: ChipItem<RechargeFilter>[] = [
  { value: '', label: L('全部', 'All') },
  { value: 'review', label: L('待人工复核 / 争议', 'Manual review / disputes'), tone: 'warn' },
  { value: 'SUCCEEDED', label: L('已到账', 'Credited'), tone: 'ok' },
  { value: 'PENDING', label: L('待支付', 'Awaiting payment'), tone: 'info' },
  { value: 'STRIPE', label: L('Stripe 银行卡', 'Stripe card') },
  ...(!IS_DUPLEX ? [{ value: 'WECHAT_PAY' as RechargeFilter, label: L('Stripe 微信', 'Stripe WeChat') }] : []),
  { value: 'USDT', label: 'USDT' },
];

function isChargeback(row: OwnlineAdminRechargeRecord) {
  return row.lastError === 'PAYMENT_CHARGEBACK' || row.exceptions.some(e => e.kind === 'PAYMENT_CHARGEBACK');
}

function isRefundedException(row: OwnlineAdminRechargeRecord) {
  return row.lastError === 'PAYMENT_REFUNDED' || row.status === 'REFUNDED' || row.exceptions.some(e => e.kind === 'PAYMENT_REFUNDED');
}

function methodKind(method: string | null | undefined): 'STRIPE' | 'USDT' | 'OTHER' {
  const m = (method ?? '').toUpperCase();
  if (m === 'STRIPE') return 'STRIPE';
  if (m === 'EPUSDT' || m.includes('USDT')) return 'USDT';
  return 'OTHER';
}

function paymentChannel(row: Pick<OwnlineAdminRechargeRecord, 'paymentMethod' | 'stripeMethod'>) {
  if (row.paymentMethod === 'EPUSDT') return 'USDT';
  if (row.paymentMethod === 'STRIPE') {
    return row.stripeMethod === 'wechat_pay' ? L('Stripe 微信', 'Stripe WeChat') : L('Stripe 银行卡', 'Stripe card');
  }
  return row.paymentMethod ?? '—';
}

function orderTotal(row: OwnlineAdminRechargeRecord) {
  return formatRechargeAmount(row.cardFee?.chargedMinor ?? row.amountMinor, row, LOCALE);
}

function receivedTotal(row: OwnlineAdminRechargeRecord) {
  return row.paidAt || row.creditedAt ? orderTotal(row) : '—';
}

function exceptionLabel(kind: string) {
  if (kind === 'PAYMENT_CHARGEBACK') return 'CHARGEBACK';
  if (kind === 'PAYMENT_REFUNDED') return 'REFUNDED';
  return kind;
}

/** /admin/recharges — Stripe card/WeChat & USDT reconciliation, cardFee breakdown, chargeback alerts, re-query & manual review resolution. */
export function AdminRecharges() {
  const title = IS_DUPLEX ? L('充值与拒付对账', 'Recharges & disputes') : L('充值与对账', 'Recharges');
  useTitle(title);
  const reviewParam = useQueryParam('manualReview');
  const onlyReviewParam = useQueryParam('onlyReview');
  const filterParam = useQueryParam('filter');
  const shopParam = useQueryParam('shopId');
  const segmentParam = useQueryParam('segment');
  const initialSearch = useQueryParam('search');

  const wantsReview = reviewParam === 'true' || reviewParam === '1' || onlyReviewParam === 'true' || onlyReviewParam === '1';
  const filter: RechargeFilter = wantsReview ? 'review' : FILTERS.find(item => item.value === filterParam)?.value ?? '';
  const shopId = parseShopFilterParam(shopParam, 'ALL');
  const segment: SegmentFilter = segmentParam === 'RETAIL' || segmentParam === 'B2B' ? segmentParam : 'ALL';

  return <>
    <PageHead
      eyebrow={L('经营', 'Business')}
      title={title}
      lead={IS_DUPLEX
        ? L('查看 Stripe 银行卡与 USDT 充值订单、入账本金、银行卡通道附加费、退款与拒付预警，支持向网关查单与人工复核结案。', 'Review Stripe card and USDT top-ups, credited principal, card fees, refunds and chargeback alerts, with gateway re-query and manual review resolution.')
        : L('查看 Stripe 银行卡/微信与 USDT 充值订单、入账本金、通道附加费、退款与拒付预警，支持向网关查单与人工复核结案。', 'Review Stripe card/WeChat and USDT top-ups, credited principal, processing fees, refunds and chargebacks, with gateway re-query and manual review resolution.')}
    />
    <RechargeResults key={initialSearch} filter={filter} shopId={shopId} segment={segment} initialSearch={initialSearch} />
  </>;
}

function RechargeResults({ filter, shopId, segment, initialSearch }: {
  filter: RechargeFilter; shopId: OwnlineAdminShopFilter; segment: SegmentFilter; initialSearch: string;
}) {
  const [term, setTerm] = useState(initialSearch);
  const [search, setSearch] = useState(initialSearch.trim());
  const [selection, setSelection] = useState({ filter, shopId, segment, search, page: 1 });
  const [selected, setSelected] = useState<OwnlineAdminRechargeRecord | null>(null);
  const [resolving, setResolving] = useState<OwnlineAdminRechargeRecord | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const page = selection.filter === filter && selection.shopId === shopId && selection.segment === segment && selection.search === search ? selection.page : 1;
  const queryKey = JSON.stringify([filter, shopId, segment, search, page]);
  const placeholder = L('搜索订单号、邮箱、U 编号或流水号', 'Search order no., email, U-ID or txn ID');

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = term.trim();
      if (next !== search) {
        setSearch(next);
        setSelection({ filter, shopId, segment, search: next, page: 1 });
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [filter, shopId, segment, search, term]);

  const updateUrl = (mutator: (params: URLSearchParams) => void) => {
    const params = new URLSearchParams(window.location.search);
    mutator(params);
    go(params.size ? `/admin/recharges?${params}` : '/admin/recharges', true);
  };

  const changeFilter = (next: RechargeFilter) => {
    if (next === filter) return;
    setSelection({ filter: next, shopId, segment, search, page: 1 });
    updateUrl(params => {
      params.delete('filter');
      params.delete('manualReview');
      params.delete('onlyReview');
      if (next === 'review') params.set('manualReview', 'true');
      else if (next) params.set('filter', next);
    });
  };

  const changeShop = (next: OwnlineAdminShopFilter) => {
    if (next === shopId) return;
    setSelection({ filter, shopId: next, segment, search, page: 1 });
    updateUrl(params => {
      if (next === 'ALL') params.delete('shopId');
      else params.set('shopId', next);
    });
  };

  const changeSegment = (next: SegmentFilter) => {
    if (next === segment) return;
    setSelection({ filter, shopId, segment: next, search, page: 1 });
    updateUrl(params => {
      if (next === 'ALL') params.delete('segment');
      else params.set('segment', next);
    });
  };

  const records = useLoad(async signal => {
    const query: OwnlineAdminRechargeQuery = {
      page, pageSize: 20, search,
      status: filter === 'SUCCEEDED' || filter === 'PENDING' ? filter : '',
      ...(IS_DUPLEX ? (segment !== 'ALL' ? { segment } : {}) : { shopId }),
      ...(filter === 'review' ? { manualReview: true } : {}),
      ...(filter === 'STRIPE' || filter === 'WECHAT_PAY' || filter === 'USDT' ? { paymentMethod: filter } : {}),
    };
    return { queryKey, result: await api.adminRecharges(query, signal) };
  }, [queryKey], 30000);
  const result = records.data?.queryKey === queryKey ? records.data.result : undefined;
  const rows = result?.data ?? [];

  const chargebacks = useMemo(() => rows.filter(isChargeback), [rows]);
  const refunded = useMemo(() => rows.filter(r => !isChargeback(r) && isRefundedException(r)), [rows]);
  const exceptions = useMemo(
    () => rows.filter(row => row.manualReview || row.lastError || row.status === 'PAID_UNCREDITED' || isChargeback(row) || isRefundedException(row)),
    [rows],
  );
  const creditedSum = useMemo(() => rows.filter(r => r.status === 'SUCCEEDED').reduce((sum, r) => sum + r.points, 0), [rows]);
  const feeSum = useMemo(() => rows.filter(r => r.status === 'SUCCEEDED').reduce((sum, r) => sum + (r.cardFee?.feeMinor ?? 0), 0), [rows]);

  const requery = async (row: OwnlineAdminRechargeRecord) => {
    if (refreshingId) return;
    setRefreshingId(row.id); setActionError(null); setNotice(null);
    try {
      const res = await api.refreshAdminRecharge(row.id);
      setNotice(L(`已向网关重新核对 ${row.orderNumber}，当前状态：${res.status}${res.lastError ? `（${res.lastError}）` : ''}。`,
        `Re-queried gateway for ${row.orderNumber}: status ${res.status}${res.lastError ? ` (${res.lastError})` : ''}.`));
      records.reload();
    } catch (failure) { setActionError(failure); }
    finally { setRefreshingId(null); }
  };

  return <>
    {chargebacks.length > 0 && (
      <div style={{ marginBottom: 14 }}>
        <Notice tone="bad">
          {L(
            `当前页检测到 ${chargebacks.length} 笔 Stripe 拒付（PAYMENT_CHARGEBACK）订单：系统已自动禁用对应普通账号并清除其全部登录会话，请立即核查订单与争议证据；核实无误后可在「用户」页手动解封账号并在此处复核结案。`,
            `${chargebacks.length} Stripe chargeback (PAYMENT_CHARGEBACK) order(s) on this page: the regular user account was automatically disabled and sessions cleared. Review evidence immediately; you can re-enable the user in Users and resolve the review here.`,
          )}
        </Notice>
      </div>
    )}

    <div className="oc-kpis">
      <Kpi label={L('当前页已入账本金', 'Credited (page)')} icon={CreditCard} tone="ok" money value={result ? creditedSum : undefined}
        foot={<span>{L(`共 ${rows.length} 笔匹配 · 通道费 ${usd(feeSum)}`, `${rows.length} matched · fees ${usd(feeSum)}`)}</span>} />
      <Kpi label={L('Stripe 订单', 'Stripe orders')} icon={CreditCard} tone="info"
        value={result ? rows.filter(r => methodKind(r.paymentMethod) === 'STRIPE').length : undefined}
        foot={<span>{L(`USDT ${rows.filter(r => methodKind(r.paymentMethod) === 'USDT').length} 笔`, `USDT ${rows.filter(r => methodKind(r.paymentMethod) === 'USDT').length}`)}</span>} />
      <Kpi label={L('待人工复核', 'Needs review')} icon={AlertTriangle} tone={exceptions.length ? 'warn' : undefined}
        value={result ? exceptions.length : undefined}
        foot={<span>{L('含未入账 / 异常状态', 'Uncredited or exception states')}</span>} />
      <Kpi label={L('拒付 / 退款预警', 'Chargeback / Refund')} icon={ShieldAlert} tone={chargebacks.length ? 'bad' : refunded.length ? 'warn' : undefined}
        value={result ? chargebacks.length + refunded.length : undefined}
        foot={<span>{L(`拒付 ${chargebacks.length} · 退款 ${refunded.length}`, `${chargebacks.length} chargeback · ${refunded.length} refunded`)}</span>} />
    </div>

    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        {IS_DUPLEX && (
          <Chips
            label={L('按买家类型筛选', 'Filter by buyer type')}
            value={segment}
            onChange={changeSegment}
            items={[
              { value: 'ALL' as SegmentFilter, label: L('全部身份', 'All buyers') },
              { value: 'RETAIL' as SegmentFilter, label: L('零售', 'Retail'), tone: 'info' },
              { value: 'B2B' as SegmentFilter, label: L('B2B 老板', 'B2B Boss'), tone: 'seal' },
            ]}
          />
        )}
        <Chips label={L('筛选充值', 'Filter recharges')} items={FILTERS} value={filter} onChange={changeFilter} />
        <span className="oc-grow" />
        {!IS_DUPLEX && <ShopScopeSelect value={shopId} onChange={changeShop} />}
        <label className="oc-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={term} maxLength={200} onChange={event => setTerm(event.target.value)} placeholder={placeholder} aria-label={placeholder} />
        </label>
        <Button size="sm" variant="ghost" disabled={records.loading} onClick={records.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>
      </div>
      {notice && <div className="oc-panel-body"><Notice tone="good">{notice}</Notice></div>}
      {Boolean(actionError) && <div className="oc-panel-body"><Notice tone="bad">{errorText(actionError)}</Notice></div>}
      {Boolean(records.error) && <div className="oc-panel-body"><ErrorBox error={records.error} onRetry={records.reload} /></div>}
      {!result ? (!records.error && <div className="oc-panel-body"><SkeletonRows rows={6} /></div>) : rows.length ?
        <div className="oc-table-wrap">
          <table className="ol-table">
            <thead><tr>
              <th>{L('订单号', 'Order no.')}</th>
              <th>{IS_DUPLEX ? L('身份', 'Role') : L('所属店铺', 'Shop')}</th>
              <th>{L('买家', 'Buyer')}</th>
              <th>{L('通道', 'Channel')}</th>
              <th>{L('入账本金', 'Principal')}</th>
              <th>{L('通道附加费', 'Processing fee')}</th>
              <th>{L('实收总额', 'Total received')}</th>
              <th>{L('网关状态 / 异常', 'Gateway status / exceptions')}</th>
              <th>{L('创建 / 到账时间', 'Created / credited')}</th>
              <th style={{ textAlign: 'right' }}>{L('操作', 'Actions')}</th>
            </tr></thead>
            <tbody>{rows.map(row => {
              const canResolve = row.manualReview || row.exceptions.length > 0 || Boolean(row.lastError);
              return <tr key={row.id} data-clickable="" onClick={() => setSelected(row)}>
                <td><Button size="sm" variant="quiet" className="oc-mono" aria-haspopup="dialog" onClick={event => { event.stopPropagation(); setSelected(row); }}>{row.orderNumber}</Button></td>
                <td>
                  {IS_DUPLEX ? (
                    <Pill tone={row.buyerKind === 'B2B_BOSS' ? 'seal' : 'mute'}>
                      {row.buyerKind === 'B2B_BOSS' ? L('B2B 老板', 'B2B Boss') : L('零售', 'Retail')}
                    </Pill>
                  ) : (
                    <ShopBadge shopId={row.shopId} shopName={row.shopName} shopKind={row.shopKind} />
                  )}
                </td>
                <td><span className="oc-cell-main oc-mono">{row.publicNo ?? row.ownerName ?? '—'}</span><span className="oc-cell-sub">{row.email}</span></td>
                <td>{paymentChannel(row)}</td>
                <td className="oc-mono">{usd(row.points)}</td>
                <td className="oc-mono">{usd(row.cardFee?.feeMinor)}</td>
                <td className="oc-mono">{receivedTotal(row)}</td>
                <td><RechargeStatus row={row} /></td>
                <td className="oc-mono"><span className="oc-cell-main">{formatTime(row.createdAt)}</span><span className="oc-cell-sub">{formatTime(row.creditedAt)}</span></td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                  <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                    {(row.status === 'PENDING' || row.status === 'PAID_UNCREDITED' || row.manualReview) && <Button size="sm" variant="ghost" disabled={refreshingId !== null} onClick={() => void requery(row)}>
                      <RefreshCw size={13} aria-hidden="true" />{refreshingId === row.id ? L('核对中…', 'Checking…') : L('查单', 'Re-query')}
                    </Button>}
                    {canResolve && <Button size="sm" variant={row.manualReview ? 'primary' : 'ghost'} onClick={() => setResolving(row)}>
                      <CheckCircle2 size={13} aria-hidden="true" />{L('人工复核结案', 'Resolve')}
                    </Button>}
                  </div>
                </td>
              </tr>;
            })}</tbody>
          </table>
        </div> : <Empty icon={CreditCard} title={L('没有符合条件的充值记录', 'No recharge records match')} desc={filter || search || shopId !== 'ALL' || segment !== 'ALL' ? L('请调整筛选条件。', 'Try changing the filters.') : undefined} />}
      {result && <Pager page={result.pagination.page} pages={result.pagination.totalPages} total={result.pagination.totalItems} unit={L('笔充值', 'recharges')} onPage={next => setSelection({ filter, shopId, segment, search, page: next })} />}
      {selected && <RechargeDetail row={selected} onClose={() => setSelected(null)} onResolve={row => { setSelected(null); setResolving(row); }} onRequery={row => { setSelected(null); void requery(row); }} />}
      {resolving && <ResolveRechargeModal row={resolving} onClose={() => setResolving(null)} onDone={res => {
        setResolving(null);
        setNotice(L(`充值单 ${resolving.orderNumber} 人工复核已结案（处理 ${res.resolvedCount} 条异常记录）。`, `Resolved manual review for ${resolving.orderNumber} (${res.resolvedCount} exception(s) cleared).`));
        records.reload();
      }} />}
    </section>
  </>;
}

function RechargeStatus({ row }: { row: OwnlineAdminRechargeRecord }) {
  const status = RECHARGE_STATUS[row.status];
  const kinds = new Set(row.exceptions.map(exception => exception.kind));
  return <>
    <Pill tone={status.tone}>{status.label}</Pill>
    {row.providerState && <span className="oc-cell-sub oc-mono">{row.providerState}</span>}
    {(row.manualReview || kinds.size > 0 || row.lastError) && <div className="ol-row" style={{ gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
      {row.manualReview && <Pill tone="warn">{L('待人工复核', 'Manual review')}</Pill>}
      {Array.from(kinds, kind => <Pill key={kind} tone={kind === 'PAYMENT_CHARGEBACK' ? 'bad' : 'warn'}>{exceptionLabel(kind)}</Pill>)}
      {row.lastError && !kinds.has(row.lastError) && <Pill tone={row.lastError === 'PAYMENT_CHARGEBACK' ? 'bad' : 'warn'}>{exceptionLabel(row.lastError)}</Pill>}
    </div>}
  </>;
}

function RechargeDetail({ row, onClose, onResolve, onRequery }: {
  row: OwnlineAdminRechargeRecord; onClose: () => void;
  onResolve: (row: OwnlineAdminRechargeRecord) => void;
  onRequery: (row: OwnlineAdminRechargeRecord) => void;
}) {
  const close = L('关闭', 'Close');
  const canResolve = row.manualReview || row.exceptions.length > 0 || Boolean(row.lastError);
  return <Modal wide title={row.orderNumber} desc={L('充值详情', 'Recharge details')} onClose={onClose}
    footer={<>
      {(row.status === 'PENDING' || row.status === 'PAID_UNCREDITED' || row.manualReview) && <Button variant="ghost" onClick={() => onRequery(row)}><RefreshCw size={14} aria-hidden="true" />{L('向网关重新查单', 'Re-query gateway')}</Button>}
      {canResolve && <Button variant="primary" onClick={() => onResolve(row)}><CheckCircle2 size={14} aria-hidden="true" />{L('人工复核结案', 'Resolve manual review')}</Button>}
      <Button variant="ghost" autoFocus onClick={onClose}>{close}</Button>
    </>}>
    <dl className="ol-kv">
      {IS_DUPLEX ? (
        <><dt>{L('买家身份', 'Buyer role')}</dt><dd><Pill tone={row.buyerKind === 'B2B_BOSS' ? 'seal' : 'mute'}>{row.buyerKind === 'B2B_BOSS' ? L('B2B 老板', 'B2B Boss') : L('零售', 'Retail')}</Pill></dd></>
      ) : (
        <><dt>{L('所属店铺', 'Shop')}</dt><dd><ShopBadge shopId={row.shopId} shopName={row.shopName} shopKind={row.shopKind} /></dd></>
      )}
      <dt>{L('买家', 'Buyer')}</dt><dd>{[row.publicNo, row.ownerName, row.email].filter(Boolean).join(' · ')}</dd>
      <dt>{L('通道', 'Channel')}</dt><dd>{paymentChannel(row)}</dd>
      <dt>{L('网关流水号', 'Gateway transaction ID')}</dt><dd className="oc-mono">{row.providerTransactionId ?? '—'} {row.providerTransactionId && <CopyButton text={row.providerTransactionId} />}</dd>
      <dt>{L('网关状态', 'Gateway status')}</dt><dd className="oc-mono">{row.providerState ?? '—'}</dd>
      <dt>{L('订单状态', 'Order status')}</dt><dd><Pill tone={RECHARGE_STATUS[row.status].tone}>{RECHARGE_STATUS[row.status].label}</Pill></dd>
      <dt>{L('入账本金', 'Principal')}</dt><dd className="oc-mono">{usd(row.points)}</dd>
      <dt>{L('通道附加费', 'Processing fee')}</dt><dd className="oc-mono">{usd(row.cardFee?.feeMinor)}</dd>
      <dt>{L('应收总额', 'Total due')}</dt><dd className="oc-mono">{orderTotal(row)}</dd>
      <dt>{L('实收总额', 'Total received')}</dt><dd className="oc-mono">{receivedTotal(row)}</dd>
      <dt>{L('创建时间', 'Created')}</dt><dd className="oc-mono">{formatTime(row.createdAt)}</dd>
      <dt>{L('支付时间', 'Paid')}</dt><dd className="oc-mono">{formatTime(row.paidAt)}</dd>
      <dt>{L('到账时间', 'Credited')}</dt><dd className="oc-mono">{formatTime(row.creditedAt)}</dd>
    </dl>
    <h3>{L('异常信息', 'Exceptions')}</h3>
    {row.lastError && <p className="oc-mono" style={{ overflowWrap: 'anywhere' }}>{row.lastError}</p>}
    {row.exceptions.length ? <ul>{row.exceptions.map((exception, index) => <li key={`${exception.kind}-${exception.createdAt}-${index}`}>
      <Pill tone={exception.kind === 'PAYMENT_CHARGEBACK' ? 'bad' : 'warn'}>{exception.kind}</Pill>{' '}
      <time className="oc-mono" dateTime={exception.createdAt}>{formatTime(exception.createdAt)}</time>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(exception.details, null, 2) ?? '—'}</pre>
    </li>)}</ul> : <p className="ol-muted">{row.manualReview ? L('等待人工复核。', 'Awaiting manual review.') : L('暂无异常记录。', 'No recorded exceptions.')}</p>}
  </Modal>;
}

function ResolveRechargeModal({ row, onClose, onDone }: {
  row: OwnlineAdminRechargeRecord;
  onClose: () => void;
  onDone: (res: Awaited<ReturnType<typeof api.resolveAdminRecharge>>) => void;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async () => {
    if (busy || note.trim().length < 3) return;
    setBusy(true); setError(null);
    try {
      const res = await api.resolveAdminRecharge(row.id, note.trim());
      onDone(res);
    } catch (failure) { setError(failure); setBusy(false); }
  };
  return <Modal title={L('人工复核结案', 'Resolve manual review')} desc={`${row.orderNumber} · ${row.email}`} seal="核"
    onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button disabled={busy || note.trim().length < 3} onClick={() => void submit()}>{busy ? L('提交中…', 'Resolving…') : L('确认结案', 'Confirm resolve')}</Button></>}>
    <div className="ol-stack">
      <Notice tone="warn">{L('结案将清除该充值单的「待人工复核」标记并记录审计说明，不会直接修改支付订单状态或余额。如需调整余额或解封用户，请前往「用户」页操作。', 'Clears the manualReview flag and writes an audit note without altering payment status or balance. Adjust user balance or status on the Users page if needed.')}</Notice>
      <Field label={L('复核结论 / 结案说明 *（至少 3 个字，记入审计）', 'Resolution note * (min 3 chars, audited)')}>
        <textarea className="ol-textarea" rows={3} maxLength={500} value={note} placeholder={L('例如：已在 Stripe 后台确认拒付处理完成 / 误报已核销', 'e.g. Verified in Stripe dashboard and closed dispute')} onChange={e => setNote(e.target.value)} />
      </Field>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  </Modal>;
}
