import { useEffect, useState } from 'react';
import { CreditCard, RefreshCw, Search } from 'lucide-react';
import { formatRechargeAmount } from '@linepool/contracts';
import type { OwnlineAdminRechargeQuery, OwnlineAdminRechargeRecord } from '@linepool/contracts/ownline';
import { api } from '../api';
import { Chips, Empty, PageHead, Pager, Pill, SkeletonRows, useQueryParam, type ChipItem } from '../console/kit';
import { L, LOCALE } from '../i18n';
import { usd } from '../money';
import { RECHARGE_STATUS } from '../payment/status';
import { Button, CopyButton, ErrorBox, Modal, formatTime, go, useLoad, useTitle } from '../ui';

type RechargeFilter = '' | 'review' | 'SUCCEEDED' | 'PENDING' | 'STRIPE' | 'USDT';
const FILTERS: ChipItem<RechargeFilter>[] = [
  { value: '', label: L('全部', 'All') },
  { value: 'review', label: L('待人工复核 / 争议', 'Manual review / disputes'), tone: 'warn' },
  { value: 'SUCCEEDED', label: L('已到账', 'Credited'), tone: 'ok' },
  { value: 'PENDING', label: L('待支付', 'Awaiting payment'), tone: 'info' },
  { value: 'STRIPE', label: L('Stripe 银行卡', 'Stripe card') },
  { value: 'USDT', label: 'USDT' },
];

function paymentChannel(method: string | null) {
  return method === 'EPUSDT' ? 'USDT' : method ?? '—';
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

export function AdminRecharges() {
  const title = L('充值与对账', 'Recharges');
  useTitle(title);
  const reviewParam = useQueryParam('manualReview');
  const filterParam = useQueryParam('filter');
  const initialSearch = useQueryParam('search');
  const filter = reviewParam === 'true' ? 'review' : FILTERS.find(item => item.value === filterParam)?.value ?? '';
  return <>
    <PageHead title={title} />
    <RechargeResults key={initialSearch} filter={filter} initialSearch={initialSearch} />
  </>;
}

function RechargeResults({ filter, initialSearch }: { filter: RechargeFilter; initialSearch: string }) {
  const [term, setTerm] = useState(initialSearch);
  const [search, setSearch] = useState(initialSearch.trim());
  const [selection, setSelection] = useState({ filter, search, page: 1 });
  const [selected, setSelected] = useState<OwnlineAdminRechargeRecord | null>(null);
  const page = selection.filter === filter && selection.search === search ? selection.page : 1;
  const queryKey = JSON.stringify([filter, search, page]);
  const placeholder = L('搜索订单号、邮箱或 U 编号', 'Search order no., email or U-ID');

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = term.trim();
      if (next !== search) {
        setSearch(next);
        setSelection({ filter, search: next, page: 1 });
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [filter, search, term]);

  const changeFilter = (next: RechargeFilter) => {
    if (next === filter) return;
    setSelection({ filter: next, search, page: 1 });
    const params = new URLSearchParams(window.location.search);
    params.delete('filter');
    params.delete('manualReview');
    if (next === 'review') params.set('manualReview', 'true');
    else if (next) params.set('filter', next);
    go(params.size ? `/admin/recharges?${params}` : '/admin/recharges', true);
  };

  const records = useLoad(async signal => {
    const query: OwnlineAdminRechargeQuery = {
      page, pageSize: 20, search,
      status: filter === 'SUCCEEDED' || filter === 'PENDING' ? filter : '',
      ...(filter === 'review' ? { manualReview: true } : {}),
      ...(filter === 'STRIPE' || filter === 'USDT' ? { paymentMethod: filter } : {}),
    };
    return { queryKey, result: await api.adminRecharges(query, signal) };
  }, [queryKey]);
  const result = records.data?.queryKey === queryKey ? records.data.result : undefined;

  return <section className="oc-panel">
    <div className="oc-toolbar">
      <Chips label={L('筛选充值', 'Filter recharges')} items={FILTERS} value={filter} onChange={changeFilter} />
      <span className="oc-grow" />
      <label className="oc-search">
        <Search size={15} aria-hidden="true" />
        <input type="search" value={term} maxLength={200} onChange={event => setTerm(event.target.value)} placeholder={placeholder} aria-label={placeholder} />
      </label>
      <Button size="sm" variant="ghost" disabled={records.loading} onClick={records.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>
    </div>
    {Boolean(records.error) && <div className="oc-panel-body"><ErrorBox error={records.error} onRetry={records.reload} /></div>}
    {!result ? (!records.error && <div className="oc-panel-body"><SkeletonRows rows={6} /></div>) : result.data.length ?
      <div className="oc-table-wrap">
        <table className="ol-table">
          <thead><tr>
            <th>{L('订单号', 'Order no.')}</th>
            <th>{L('买家', 'Buyer')}</th>
            <th>{L('通道', 'Channel')}</th>
            <th>{L('入账本金', 'Principal')}</th>
            <th>{L('卡通道附加费', 'Card surcharge')}</th>
            <th>{L('实收总额', 'Total received')}</th>
            <th>{L('网关状态 / 异常', 'Gateway status / exceptions')}</th>
            <th>{L('创建 / 到账时间', 'Created / credited')}</th>
          </tr></thead>
          <tbody>{result.data.map(row => <tr key={row.id} data-clickable="" onClick={() => setSelected(row)}>
            <td><Button size="sm" variant="quiet" className="oc-mono" aria-haspopup="dialog" onClick={event => { event.stopPropagation(); setSelected(row); }}>{row.orderNumber}</Button></td>
            <td><span className="oc-cell-main oc-mono">{row.publicNo ?? '—'}</span><span className="oc-cell-sub">{row.email}</span></td>
            <td>{paymentChannel(row.paymentMethod)}</td>
            <td className="oc-mono">{usd(row.points)}</td>
            <td className="oc-mono">{usd(row.cardFee?.feeMinor)}</td>
            <td className="oc-mono">{receivedTotal(row)}</td>
            <td><RechargeStatus row={row} /></td>
            <td className="oc-mono"><span className="oc-cell-main">{formatTime(row.createdAt)}</span><span className="oc-cell-sub">{formatTime(row.creditedAt)}</span></td>
          </tr>)}</tbody>
        </table>
      </div> : <Empty icon={CreditCard} title={L('没有符合条件的充值记录', 'No recharge records match')} desc={filter || search ? L('请调整筛选条件。', 'Try changing the filters.') : undefined} />}
    {result && <Pager page={result.pagination.page} pages={result.pagination.totalPages} total={result.pagination.totalItems} unit={L('笔充值', 'recharges')} onPage={next => setSelection({ filter, search, page: next })} />}
    {selected && <RechargeDetail row={selected} onClose={() => setSelected(null)} />}
  </section>;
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
      {row.lastError && !kinds.has(row.lastError) && <Pill tone="warn">{row.lastError}</Pill>}
    </div>}
  </>;
}

function RechargeDetail({ row, onClose }: { row: OwnlineAdminRechargeRecord; onClose: () => void }) {
  const close = L('关闭', 'Close');
  return <Modal wide title={row.orderNumber} desc={L('充值详情', 'Recharge details')} onClose={onClose} footer={<Button variant="ghost" autoFocus onClick={onClose}>{close}</Button>}>
    <dl className="ol-kv">
      <dt>{L('买家', 'Buyer')}</dt><dd>{[row.publicNo, row.ownerName, row.email].filter(Boolean).join(' · ')}</dd>
      <dt>{L('通道', 'Channel')}</dt><dd>{paymentChannel(row.paymentMethod)}</dd>
      <dt>{L('网关流水号', 'Gateway transaction ID')}</dt><dd className="oc-mono">{row.providerTransactionId ?? '—'} {row.providerTransactionId && <CopyButton text={row.providerTransactionId} />}</dd>
      <dt>{L('网关状态', 'Gateway status')}</dt><dd className="oc-mono">{row.providerState ?? '—'}</dd>
      <dt>{L('订单状态', 'Order status')}</dt><dd><Pill tone={RECHARGE_STATUS[row.status].tone}>{RECHARGE_STATUS[row.status].label}</Pill></dd>
      <dt>{L('入账本金', 'Principal')}</dt><dd className="oc-mono">{usd(row.points)}</dd>
      <dt>{L('卡通道附加费', 'Card surcharge')}</dt><dd className="oc-mono">{usd(row.cardFee?.feeMinor)}</dd>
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
