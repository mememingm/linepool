import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, CreditCard, RefreshCw, ShieldAlert } from 'lucide-react';
import { formatRechargeAmount, type RechargeStatus } from '@linepool/contracts';
import type { OwnlineAdminRechargeRecord } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { Button, ErrorBox, Field, Modal, Notice, useLoad, useTitle } from '../ui';
import { Chips, Empty, Kpi, PageHead, Pager, Panel, Pill, SearchField, SkeletonRows, useQueryParam } from '../console/kit';
import { RECHARGE_STATUS } from '../payment/status';
import { L, LOCALE } from '../i18n';
import { usd } from '../money';

type ChannelFilter = '' | 'STRIPE' | 'USDT';
type SegmentFilter = 'ALL' | 'RETAIL' | 'B2B';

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

function methodLabel(method: string | null | undefined) {
  const kind = methodKind(method);
  if (kind === 'STRIPE') return L('Stripe 银行卡', 'Stripe card');
  if (kind === 'USDT') return 'USDT (TRC-20)';
  return method || '—';
}

/** /admin/recharges — Stripe card & USDT top-up reconciliation, cardFee breakdown, chargeback alerts & manual review resolution. */
export function AdminRecharges() {
  useTitle(L('充值对账', 'Recharges'));
  const reviewParam = useQueryParam('onlyReview');
  const manualReviewParam = useQueryParam('manualReview');
  const segmentParam = useQueryParam('segment');
  const initialReview = reviewParam === '1' || reviewParam === 'true' || manualReviewParam === '1' || manualReviewParam === 'true';
  const initialSegment: SegmentFilter = segmentParam === 'RETAIL' || segmentParam === 'B2B' ? segmentParam : 'ALL';

  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<RechargeStatus | ''>('');
  const [channel, setChannel] = useState<ChannelFilter>('');
  const [segment, setSegment] = useState<SegmentFilter>(initialSegment);
  const [onlyReview, setOnlyReview] = useState(initialReview);
  const [search, setSearch] = useState('');
  const [resolving, setResolving] = useState<OwnlineAdminRechargeRecord | null>(null);
  const [resolveNote, setResolveNote] = useState('');
  const [resolveBusy, setResolveBusy] = useState(false);
  const [resolveError, setResolveError] = useState<unknown>(null);
  const [resolveNotice, setResolveNotice] = useState<string | null>(null);

  useEffect(() => {
    setOnlyReview(initialReview);
    setPage(1);
  }, [initialReview]);

  useEffect(() => {
    setSegment(initialSegment);
    setPage(1);
  }, [initialSegment]);

  const records = useLoad(
    signal => api.adminRecharges({
      page, pageSize: 30, status, search: search.trim(),
      channel: channel || undefined,
      segment: segment !== 'ALL' ? segment : undefined,
      onlyReview: onlyReview ? 'true' : undefined,
    }, signal),
    [page, status, search, channel, segment, onlyReview],
    30000,
  );
  const result = records.data;
  const rows = result?.data ?? [];

  const chargebacks = useMemo(() => rows.filter(isChargeback), [rows]);
  const refunded = useMemo(() => rows.filter(r => !isChargeback(r) && isRefundedException(r)), [rows]);
  const exceptions = useMemo(
    () => rows.filter(row => row.manualReview || row.lastError || row.status === 'PAID_UNCREDITED' || isChargeback(row) || isRefundedException(row)),
    [rows],
  );
  const creditedSum = useMemo(() => rows.filter(r => r.status === 'SUCCEEDED').reduce((sum, r) => sum + r.points, 0), [rows]);
  const feeSum = useMemo(() => rows.filter(r => r.status === 'SUCCEEDED').reduce((sum, r) => sum + (r.cardFee?.feeMinor ?? 0), 0), [rows]);

  const submitResolve = async () => {
    if (!resolving || resolveBusy || resolveNote.trim().length < 3) return;
    setResolveBusy(true); setResolveError(null); setResolveNotice(null);
    try {
      const res = await api.resolveAdminRecharge(resolving.id, resolveNote.trim());
      setResolveNotice(L(`充值单 ${resolving.orderNumber} 已结案（处理异常 ${res.resolvedCount} 条）。`, `Resolved manual review for ${resolving.orderNumber} (${res.resolvedCount} exception(s) cleared).`));
      setResolving(null);
      setResolveNote('');
      records.reload();
    } catch (err) { setResolveError(err); }
    finally { setResolveBusy(false); }
  };

  return <>
    <PageHead
      eyebrow={L('经营', 'Business')}
      title={L('充值与拒付对账', 'Recharges & disputes')}
      lead={L('查看 Stripe 银行卡与 USDT 充值订单、入账本金、银行卡通道附加费、退款与拒付预警，并可对待复核异常订单执行人工复核结案。', 'Review Stripe card and USDT top-ups, credited principal, card fees, refunds and chargeback alerts, and resolve manual review items.')}
      actions={<Button size="sm" variant="ghost" disabled={records.loading} onClick={records.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>}
    />

    {resolveNotice && <div style={{ marginBottom: 14 }}><Notice tone="good">{resolveNotice}</Notice></div>}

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
      <Kpi label={L('Stripe 银行卡', 'Stripe card')} icon={CreditCard} tone="info"
        value={result ? rows.filter(r => methodKind(r.paymentMethod) === 'STRIPE').length : undefined}
        foot={<span>{L(`USDT ${rows.filter(r => methodKind(r.paymentMethod) === 'USDT').length} 笔`, `USDT ${rows.filter(r => methodKind(r.paymentMethod) === 'USDT').length}`)}</span>} />
      <Kpi label={L('待人工复核', 'Needs review')} icon={AlertTriangle} tone={exceptions.length ? 'warn' : undefined}
        value={result ? exceptions.length : undefined}
        foot={<span>{L(`含未入账 / 异常状态`, 'Uncredited or exception states')}</span>} />
      <Kpi label={L('拒付 / 退款预警', 'Chargeback / Refund')} icon={ShieldAlert} tone={chargebacks.length ? 'bad' : refunded.length ? 'warn' : undefined}
        value={result ? chargebacks.length + refunded.length : undefined}
        foot={<span>{L(`拒付 ${chargebacks.length} · 退款 ${refunded.length}`, `${chargebacks.length} chargeback · ${refunded.length} refunded`)}</span>} />
    </div>

    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips
          label={L('按买家类型筛选', 'Filter by buyer type')}
          value={segment}
          onChange={value => { setSegment(value); setPage(1); }}
          items={[
            { value: 'ALL' as SegmentFilter, label: L('全部', 'All') },
            { value: 'RETAIL' as SegmentFilter, label: L('零售', 'Retail'), tone: 'info' },
            { value: 'B2B' as SegmentFilter, label: L('B2B 老板', 'B2B Boss'), tone: 'seal' },
          ]}
        />
        <Chips
          label={L('按渠道筛选', 'Filter by channel')}
          value={channel}
          onChange={value => { setChannel(value); setPage(1); }}
          items={[
            { value: '' as ChannelFilter, label: L('全部渠道', 'All channels') },
            { value: 'STRIPE' as ChannelFilter, label: L('Stripe 银行卡', 'Stripe card'), tone: 'info' },
            { value: 'USDT' as ChannelFilter, label: 'USDT', tone: 'ok' },
          ]}
        />
        <button type="button" className="oc-chip" aria-pressed={onlyReview} onClick={() => { setOnlyReview(v => !v); setPage(1); }}>
          <AlertTriangle size={13} aria-hidden="true" />
          {L('仅看异常 / 待复核', 'Review only')}
        </button>
        <span className="oc-grow" />
        <select className="oc-select" aria-label={L('支付状态', 'Payment status')} value={status} onChange={event => { setStatus(event.target.value as RechargeStatus | ''); setPage(1); }}>
          <option value="">{L('全部状态', 'All statuses')}</option>
          {Object.entries(RECHARGE_STATUS).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
        </select>
        <SearchField value={search} onChange={v => { setSearch(v); setPage(1); }} placeholder={L('订单号、邮箱、流水号或错误码', 'Order no., email, txn ID or error')} />
      </div>

      {records.error && !result ? <div className="oc-panel-body"><ErrorBox error={records.error} onRetry={records.reload} /></div>
        : !result ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
          : !rows.length ? <Empty icon={CreditCard} title={L('没有符合条件的充值记录', 'No matching recharge records')} desc={search || status || channel || segment !== 'ALL' || onlyReview ? L('换个筛选条件试试。', 'Try different filters.') : L('买家充值后会显示在这里。', 'Buyer top-ups will appear here.')} />
            : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
              <th>{L('充值单 / 买家', 'Order / Buyer')}</th>
              <th>{L('身份', 'Role')}</th>
              <th>{L('渠道 / 网关流水号', 'Channel / Gateway ID')}</th>
              <th>{L('入账本金 / 通道费 / 实付', 'Credit / Fee / Charged')}</th>
              <th>{L('状态与预警', 'Status & Alerts')}</th>
              <th>{L('创建 / 到账时间', 'Created / Credited')}</th>
              <th />
            </tr></thead><tbody>{rows.map(row => {
              const cb = isChargeback(row);
              const rf = !cb && isRefundedException(row);
              const canResolve = row.manualReview || row.exceptions.length > 0 || Boolean(row.lastError);
              return <tr key={row.id}>
                <td>
                  <span className="oc-cell-main oc-mono">{row.orderNumber}</span>
                  <span className="oc-cell-sub">{row.ownerName} · {row.email}</span>
                </td>
                <td>
                  <Pill tone={row.buyerKind === 'B2B_BOSS' ? 'seal' : 'mute'}>
                    {row.buyerKind === 'B2B_BOSS' ? L('B2B 老板', 'B2B Boss') : L('零售', 'Retail')}
                  </Pill>
                </td>
                <td>
                  <span className="oc-cell-main"><Pill tone={methodKind(row.paymentMethod) === 'STRIPE' ? 'info' : 'ok'}>{methodLabel(row.paymentMethod)}</Pill></span>
                  <span className="oc-cell-sub oc-mono" style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', display: 'block' }} title={row.providerTransactionId ?? undefined}>{row.providerTransactionId ?? '—'}</span>
                </td>
                <td>
                  <span className="oc-cell-main oc-num">{usd(row.points)}</span>
                  <span className="oc-cell-sub oc-mono">
                    {row.cardFee
                      ? L(`通道费 +${usd(row.cardFee.feeMinor)} · 实付 ${usd(row.cardFee.chargedMinor)}`, `Fee +${usd(row.cardFee.feeMinor)} · Charged ${usd(row.cardFee.chargedMinor)}`)
                      : formatRechargeAmount(row.amountMinor, row, LOCALE)}
                  </span>
                </td>
                <td>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                    <Pill tone={RECHARGE_STATUS[row.status].tone}>{RECHARGE_STATUS[row.status].label}</Pill>
                    {cb && <Pill tone="bad">{L('拒付 · 已封号清会话', 'CHARGEBACK · Disabled')}</Pill>}
                    {rf && <Pill tone="bad">{L('已退款预警', 'PAYMENT_REFUNDED')}</Pill>}
                    {row.manualReview && !cb && !rf && <Pill tone="warn">{L('待人工复核', 'Manual review')}</Pill>}
                  </div>
                  {(row.lastError || row.providerState) && (
                    <span className="oc-cell-sub oc-mono">
                      {[row.providerState, row.lastError].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </td>
                <td>
                  <span className="oc-cell-main">{new Date(row.createdAt).toLocaleString(LOCALE)}</span>
                  <span className="oc-cell-sub">{row.creditedAt ? new Date(row.creditedAt).toLocaleString(LOCALE) : L('尚未到账', 'Not credited')}</span>
                </td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {canResolve && (
                    <Button size="sm" variant="ghost" onClick={() => { setResolving(row); setResolveNote(''); setResolveError(null); }}>
                      <CheckCircle2 size={13} aria-hidden="true" />{L('人工复核结案', 'Resolve review')}
                    </Button>
                  )}
                </td>
              </tr>;
            })}</tbody></table></div>}

      {result && <Pager page={result.pagination.page} pages={result.pagination.totalPages} total={result.pagination.totalItems} unit={L('笔充值', 'recharges')} onPage={setPage} />}
    </section>

    {result && exceptions.length > 0 && (
      <Panel title={L('异常与拒付明细', 'Exceptions & disputes')} desc={L('包含 PAYMENT_CHARGEBACK、PAYMENT_REFUNDED、已付款未入账及核验异常。', 'Includes chargebacks, refunds, uncredited payments and verification anomalies.')}>
        <ul style={{ display: 'grid', gap: 12, margin: 0, paddingLeft: 20 }}>
          {exceptions.map(row => <li key={row.id}>
            <b className="oc-mono">{row.orderNumber}</b> · {row.ownerName} ({row.email}) ·{' '}
            <Pill tone={isChargeback(row) ? 'bad' : RECHARGE_STATUS[row.status].tone}>
              {isChargeback(row) ? 'PAYMENT_CHARGEBACK' : RECHARGE_STATUS[row.status].label}
            </Pill>
            {row.lastError && <p className="ol-muted oc-mono" style={{ marginTop: 6, overflowWrap: 'anywhere' }}>{row.lastError}</p>}
            {row.exceptions.map((exception, index) => <p key={`${exception.kind}-${index}`} className="ol-muted" style={{ marginTop: 4 }}>
              <span className="oc-mono">{exception.kind}</span> · {new Date(exception.createdAt).toLocaleString(LOCALE)}
            </p>)}
          </li>)}
        </ul>
      </Panel>
    )}

    {resolving && <Modal
      title={L(`人工复核结案 · ${resolving.orderNumber}`, `Resolve review · ${resolving.orderNumber}`)}
      desc={`${resolving.ownerName} (${resolving.email}) · ${usd(resolving.points)}`}
      onClose={() => { if (!resolveBusy) setResolving(null); }}
      footer={<>
        <Button variant="ghost" disabled={resolveBusy} onClick={() => setResolving(null)}>{L('取消', 'Cancel')}</Button>
        <Button disabled={resolveBusy || resolveNote.trim().length < 3} onClick={() => void submitResolve()}>
          {resolveBusy ? L('提交中…', 'Resolving…') : L('确认结案', 'Confirm resolve')}
        </Button>
      </>}>
      <div className="ol-stack">
        <Notice tone="info">
          {L('结案会将该笔充值单下所有 OPEN 状态的 point_exceptions 标记为 RESOLVED，并记录审计备注。若需补扣或补偿余额，请前往「用户」页操作。', 'Marks all OPEN point_exceptions on this recharge order as RESOLVED and writes an audit entry. For balance adjustments, use the Users page.')}
        </Notice>
        <Field label={L('复核结案说明（必填，至少 3 个字）', 'Resolution note (required, min 3 chars)')}>
          <textarea className="ol-textarea" rows={3} value={resolveNote} onChange={e => setResolveNote(e.target.value)}
            placeholder={L('例如：已在 Stripe 后台核实争议胜诉，异常已结案', 'e.g. verified dispute won in Stripe dashboard')} />
        </Field>
        {Boolean(resolveError) && <Notice tone="bad">{errorText(resolveError)}</Notice>}
      </div>
    </Modal>}
  </>;
}
