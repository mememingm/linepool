import { useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { formatRechargeAmount, type RechargeStatus } from '@linepool/contracts';
import type { OwnlineAdminRechargeQuery, OwnlineAdminRechargeRecord } from '@linepool/contracts/ownline';
import { Button, ErrorBox, useLoad, useTitle } from '../ui';
import { LOCALE, L } from '../i18n';
import { Empty, PageHead, Pager, Panel, Pill, SkeletonRows } from '../console/kit';
import { RECHARGE_STATUS } from './status';
import { usd } from '../money';

export type AdminRechargeRecordsProps = {
  initialManualReview?: boolean;
  loadRecords: (query: OwnlineAdminRechargeQuery, signal: AbortSignal) => Promise<{
    data: OwnlineAdminRechargeRecord[];
    pagination: { page: number; pageSize: number; totalItems: number; totalPages: number };
  }>;
};

/** Stored codes → what the operator recognises; unknown codes are shown as stored. */
function paymentMethodLabel(row: Pick<OwnlineAdminRechargeRecord, 'paymentMethod' | 'stripeMethod'>) {
  if (row.paymentMethod === 'EPUSDT') return 'USDT (Epusdt)';
  if (row.paymentMethod === 'STRIPE') {
    return row.stripeMethod === 'wechat_pay' ? L('微信支付 (Stripe)', 'WeChat Pay (Stripe)') : L('银行卡 (Stripe)', 'Card (Stripe)');
  }
  return row.paymentMethod ?? '—';
}

export function AdminRechargeRecords({ loadRecords, initialManualReview = false }: AdminRechargeRecordsProps) {
  useTitle(L('充值记录', 'Recharge records'));
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<RechargeStatus | ''>('');
  const [paymentMethod, setPaymentMethod] = useState<'STRIPE' | 'WECHAT_PAY' | 'USDT' | ''>('');
  const [manualReview, setManualReview] = useState(initialManualReview);
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => { setSearch(term.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(t);
  }, [term]);
  useEffect(() => {
    setManualReview(initialManualReview);
    setPage(1);
  }, [initialManualReview]);
  const records = useLoad(
    signal => loadRecords({
      page, pageSize: 20, status, search,
      ...(manualReview ? { manualReview: true } : {}),
      ...(paymentMethod ? { paymentMethod } : {}),
    }, signal),
    [page, status, paymentMethod, manualReview, search],
  );
  const result = records.data;
  const exceptions = (result?.data ?? []).filter(row => row.manualReview || row.lastError || row.status === 'PAID_UNCREDITED');

  return <>
    <PageHead eyebrow={L('运维', 'Operations')} title={L('充值记录', 'Recharge records')} lead={L('查看支付状态、余额入账与服务端跨页争议/异常记录。此页面只读。', 'Review payment status, balance crediting, and server-side dispute/exception records across all pages. Read-only.')} />
    <Panel title={L('充值与异常记录', 'Recharge and exception records')} desc={L('列表展示服务端记录，不提供人工更改支付状态的操作。', 'Records are read from the service; payment status cannot be changed here.')}
      action={<Button size="sm" variant="ghost" disabled={records.loading} onClick={records.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>}>
      <div className="oc-toolbar" style={{ marginTop: 0, marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
        <label className="ol-field" style={{ minWidth: 165, margin: 0 }}><span>{L('支付状态', 'Payment status')}</span><select className="ol-select" value={status} onChange={event => { setStatus(event.target.value as RechargeStatus | ''); setPage(1); }}>
          <option value="">{L('全部状态', 'All statuses')}</option>{Object.entries(RECHARGE_STATUS).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
        </select></label>
        <label className="ol-field" style={{ minWidth: 155, margin: 0 }}><span>{L('支付通道', 'Channel')}</span><select className="ol-select" value={paymentMethod} onChange={event => { setPaymentMethod(event.target.value as 'STRIPE' | 'WECHAT_PAY' | 'USDT' | ''); setPage(1); }}>
          <option value="">{L('全部通道', 'All channels')}</option>
          <option value="STRIPE">{L('Stripe 银行卡', 'Card (Stripe)')}</option>
          <option value="WECHAT_PAY">{L('Stripe 微信支付', 'WeChat Pay (Stripe)')}</option>
          <option value="USDT">USDT (Epusdt)</option>
        </select></label>
        <label className="ol-field" style={{ minWidth: 220, margin: 0 }}><span>{L('查找订单或用户', 'Find order or user')}</span><input className="ol-input" value={term} maxLength={120} onChange={event => setTerm(event.target.value)} placeholder={L('订单号、邮箱或姓名', 'Order no., email, or name')} /></label>
        <label className="ol-row" style={{ gap: 6, fontSize: 13, cursor: 'pointer', alignSelf: 'flex-end', paddingBottom: 8 }}>
          <input type="checkbox" checked={manualReview} onChange={event => { setManualReview(event.target.checked); setPage(1); }} />
          <span>{L('仅看待复核 / 拒付异常（全库服务端筛选）', 'Manual review / disputes only (server-side)')}</span>
        </label>
      </div>
      {records.error && !result ? <ErrorBox error={records.error} onRetry={records.reload} />
        : !result ? <SkeletonRows rows={6} />
          : !result.data.length ? <Empty icon={AlertTriangle} title={L('没有符合条件的充值记录', 'No recharge records match')} desc={search || status || paymentMethod || manualReview ? L('请调整筛选条件。', 'Try changing the filters.') : L('有充值记录后会显示在这里。', 'Recharge records will appear here.')} />
            : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
              <th>{L('充值单 / 用户', 'Recharge / buyer')}</th><th>{L('金额 / 到账', 'Amount / credited')}</th><th>{L('状态', 'Status')}</th><th>{L('支付信息', 'Payment')}</th><th>{L('创建 / 到账', 'Created / credited')}</th>
            </tr></thead><tbody>{result.data.map(row => <tr key={row.id}>
              <td><span className="oc-cell-main oc-mono">{row.orderNumber}</span><span className="oc-cell-sub">{row.ownerName} · {row.email}</span></td>
              <td><span className="oc-cell-main">{formatRechargeAmount(row.amountMinor, row, LOCALE)}</span><span className="oc-cell-sub">{usd(row.points)}</span>
                {row.cardFee && <span className="oc-cell-sub">{L('到账', 'Credit')} {usd(row.cardFee.creditMinor)} · {L('通道费', 'Fee')} {usd(row.cardFee.feeMinor)} · {L('实付', 'Charged')} {usd(row.cardFee.chargedMinor)}</span>}</td>
              <td><Pill tone={RECHARGE_STATUS[row.status].tone}>{RECHARGE_STATUS[row.status].label}</Pill>{row.providerState && <span className="oc-cell-sub oc-mono">{row.providerState}</span>}</td>
              <td><span className="oc-cell-main">{paymentMethodLabel(row)}</span><span className="oc-cell-sub oc-mono">{row.providerTransactionId ?? '—'}</span></td>
              <td><span className="oc-cell-main">{new Date(row.createdAt).toLocaleString(LOCALE)}</span><span className="oc-cell-sub">{row.creditedAt ? new Date(row.creditedAt).toLocaleString(LOCALE) : L('尚未到账', 'Not credited')}</span></td>
            </tr>)}</tbody></table></div>}
      {Boolean(records.error) && result && <div style={{ marginTop: 12 }}><ErrorBox error={records.error} onRetry={records.reload} /></div>}
      {result && <Pager page={result.pagination.page} pages={result.pagination.totalPages} total={result.pagination.totalItems} unit={L('笔充值', 'recharges')} onPage={setPage} />}
    </Panel>
    {result && <Panel title={L('异常信息', 'Exceptions')} desc={manualReview ? L('已开启全库服务端异常筛选，展示全部待核验/拒付/未入账订单。', 'Server-side exception filter active across all pages.') : L('当前仅展示本页异常；勾选上方「仅看待复核 / 拒付异常」可全库跨页排查历史拒付。', 'Showing current page only; check "Manual review / disputes only" above to search all pages.')}>
      {!exceptions.length ? <Empty icon={AlertTriangle} title={manualReview ? L('全库没有待复核或拒付异常', 'No exceptions found across all records') : L('当前页没有异常记录', 'No exceptions on this page')} />
        : <ul style={{ display: 'grid', gap: 12, margin: 0, paddingLeft: 20 }}>{exceptions.map(row => <li key={row.id}>
          <b className="oc-mono">{row.orderNumber}</b> · {row.ownerName} · {row.email} · <Pill tone={RECHARGE_STATUS[row.status].tone}>{RECHARGE_STATUS[row.status].label}</Pill>
          {row.lastError && <p className="ol-muted" style={{ marginTop: 6, overflowWrap: 'anywhere' }}>{row.lastError}</p>}
          {row.exceptions.map((exception, index) => <p key={`${exception.kind}-${index}`} className="ol-muted" style={{ marginTop: 6 }}>
            <span className="oc-mono">{exception.kind}</span> · {new Date(exception.createdAt).toLocaleString(LOCALE)}
          </p>)}
        </li>)}</ul>}
    </Panel>}
  </>;
}
