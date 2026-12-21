import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Coins, RefreshCw, WalletCards } from 'lucide-react';
import { calculateRechargePoints, formatRechargeAmount, type CreateRechargeOrderInput } from '@linepool/contracts';
import type { OwnlineRechargeOrder, OwnlineRechargeOverview } from '@linepool/contracts/ownline';
import { Button, ErrorBox, Notice, formatTime } from '../ui';
import { LOCALE, L } from '../i18n';
import { Empty, Panel, Pill } from '../console/kit';
import { RECHARGE_STATUS } from './status';
import { AmountPicker } from './AmountPicker';
import { usd } from '../money';
import { answerLost } from '../api';
import { CryptoPayment, hasOwnPaymentPage } from './CryptoPayment';
import { forgetRecharge, readLastRechargeId, rememberRecharge } from './recharge-session';


export type RechargePanelProps = {
  /** True only for the official OwnLine shop. Agent shops get no recharge entry or panel. */
  isOfficialStore: boolean;
  /** Optional user/scope key for React Query SWR caching across tab switches. */
  cacheKey?: string;
  /** False when kept mounted in a hidden console tab; triggers silent stale refresh when re-shown. */
  active?: boolean;
  getOverview: (signal: AbortSignal) => Promise<OwnlineRechargeOverview>;
  createOrder: (input: Pick<CreateRechargeOrderInput, 'amountMinor' | 'idempotencyKey'>) => Promise<OwnlineRechargeOrder>;
  getOrder: (orderId: string) => Promise<OwnlineRechargeOrder>;
  refreshOrder: (orderId: string) => Promise<unknown>;
  /** Reload both the buyer's current balance and points history after a return check. */
  onBalanceRefresh: () => void | Promise<void>;
};

export function RechargePanel(props: RechargePanelProps) {
  if (!props.isOfficialStore) return null;
  return <OfficialRechargePanel {...props} />;
}

function OfficialRechargePanel({ cacheKey = 'default', active = true, getOverview, createOrder, getOrder, refreshOrder, onBalanceRefresh }: RechargePanelProps) {
  const queryClient = useQueryClient();
  const getOverviewRef = useRef(getOverview);
  getOverviewRef.current = getOverview;
  const overviewQuery = useQuery({
    queryKey: ['recharge-overview', cacheKey],
    queryFn: ({ signal }) => getOverviewRef.current(signal),
    staleTime: 10_000,
    gcTime: 5 * 60 * 1000,
    retry: false,
  });
  const reloadOverview = useCallback(() => {
    void queryClient.refetchQueries({ queryKey: ['recharge-overview', cacheKey], exact: true });
  }, [queryClient, cacheKey]);
  const prevActiveRef = useRef(active);
  useEffect(() => {
    const becameActive = active && !prevActiveRef.current;
    prevActiveRef.current = active;
    if (!becameActive) return;
    const state = queryClient.getQueryState(['recharge-overview', cacheKey]);
    if (!state || state.isInvalidated || Date.now() - state.dataUpdatedAt > 10_000) {
      void queryClient.refetchQueries({ queryKey: ['recharge-overview', cacheKey], exact: true });
    }
  }, [active, queryClient, cacheKey]);
  const overview = {
    data: overviewQuery.data,
    error: overviewQuery.error,
    reload: reloadOverview,
  };
  const rules = overview.data?.rules ?? null;
  const [selectedMinor, setSelectedMinor] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<unknown>();
  const attempt = useRef<{ amountMinor: number; idempotencyKey: string } | null>(null);
  const [returnOrderId] = useState(() => {
    const queryId = new URLSearchParams(window.location.search).get('recharge');
    return queryId || readLastRechargeId();
  });
  const [returnOrder, setReturnOrder] = useState<OwnlineRechargeOrder | null>(null);
  /** Order being paid on OwnLine's own payment page, and the last one credited there. */
  const [paying, setPaying] = useState<OwnlineRechargeOrder | null>(null);
  const [credited, setCredited] = useState<OwnlineRechargeOrder | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  const [returnLoading, setReturnLoading] = useState(false);
  const [returnError, setReturnError] = useState<unknown>();
  const [balanceError, setBalanceError] = useState<unknown>();
  const returnOps = useRef({ getOrder, refreshOrder, onBalanceRefresh, reloadOverview: overview.reload });
  returnOps.current = { getOrder, refreshOrder, onBalanceRefresh, reloadOverview: overview.reload };

  useEffect(() => {
    if (!returnOrderId) return;
    let active = true;
    const check = async () => {
      setReturnLoading(true);
      setReturnError(undefined);
      setBalanceError(undefined);
      try {
        const existing = await returnOps.current.getOrder(returnOrderId);
        if (active) setReturnOrder(existing);
        await returnOps.current.refreshOrder(returnOrderId);
        const latest = await returnOps.current.getOrder(returnOrderId);
        if (!active) return;
        setReturnOrder(latest);
        if (latest.creditedAt) forgetRecharge(latest.id);
        try { await returnOps.current.onBalanceRefresh(); }
        catch (error) { if (active) setBalanceError(error); }
        finally { if (active) returnOps.current.reloadOverview(); }
      } catch (error) {
        if (active) setReturnError(error);
      } finally {
        if (active) setReturnLoading(false);
      }
    };
    void check();
    return () => { active = false; };
  }, [returnOrderId]);

  const chooseAmount = (amountMinor: number) => {
    setSelectedMinor(amountMinor);
    setCreateError(undefined);
    attempt.current = null;
  };

  const submit = async () => {
    if (!overview.data?.enabled || !rules?.enabled || selectedMinor === null) return;
    const conversion = calculateRechargePoints(selectedMinor, rules);
    if (conversion.points === null) return;
    let idempotencyKey = attempt.current?.amountMinor === selectedMinor ? attempt.current.idempotencyKey : null;
    if (!idempotencyKey) {
      if (!globalThis.crypto?.randomUUID) {
        setCreateError(new Error(L('此浏览器无法安全创建充值请求，请更新浏览器后重试。', 'This browser cannot create a secure payment request. Update it and try again.')));
        return;
      }
      idempotencyKey = crypto.randomUUID();
      attempt.current = { amountMinor: selectedMinor, idempotencyKey };
    }
    setCreating(true);
    setCreateError(undefined);
    let answered = false;
    try {
      const order = await createOrder({ amountMinor: selectedMinor, idempotencyKey });
      answered = true;
      rememberRecharge(order.id);
      if (hasOwnPaymentPage(order)) { setCredited(null); setPaying(order); return; }
      if (!order.redirectUrl) throw new Error(L('暂时无法打开支付页面，请重试。', 'The payment page is unavailable. Please try again.'));
      window.location.assign(order.redirectUrl);
    } catch (error) {
      // A lost response keeps the key, so a retry replays the order the server may already have opened.
      // When the server did answer (an error, or an order without a payment page) that order is stuck: start a fresh one.
      if (answered || !answerLost(error)) attempt.current = null;
      setCreateError(error);
    } finally {
      setCreating(false);
    }
  };

  const onManualRefresh = async () => {
    if (!returnOrderId || returnLoading) return;
    setReturnLoading(true);
    setReturnError(undefined);
    setBalanceError(undefined);
    try {
      const existing = await getOrder(returnOrderId);
      setReturnOrder(existing);
      await refreshOrder(returnOrderId);
      const latest = await getOrder(returnOrderId);
      setReturnOrder(latest);
      if (latest.creditedAt) forgetRecharge(latest.id);
      try { await onBalanceRefresh(); }
      catch (error) { setBalanceError(error); }
      finally { overview.reload(); }
    } catch (error) {
      setReturnError(error);
    } finally {
      setReturnLoading(false);
    }
  };

  if (overview.error && !overview.data) return <Panel title={L('在线订单付款', 'Online Order Payment')}><ErrorBox error={overview.error} onRetry={overview.reload} /></Panel>;
  if (!overview.data) {
    return (
      <Panel
        title={L('在线订单结算 (USD)', 'Online Order Settlement (USD)')}
        desc={L('正在读取可用支付方式…', 'Loading available payment channels…')}
      >
        <div className="ol-recharge-skel" role="status" aria-busy="true" aria-label={L('正在读取可用支付方式…', 'Loading available payment channels…')}>
          <div className="ol-recharge-skel-grid" aria-hidden="true">
            <span className="ol-recharge-skel-tile" />
            <span className="ol-recharge-skel-tile" />
            <span className="ol-recharge-skel-tile" />
            <span className="ol-recharge-skel-tile" />
          </div>
          <span className="ol-recharge-skel-bar ol-recharge-skel-bar--mid" aria-hidden="true" />
          <div className="ol-recharge-skel-foot" aria-hidden="true">
            <span className="ol-recharge-skel-bar ol-recharge-skel-bar--sm" />
            <span className="ol-recharge-skel-btn" />
          </div>
        </div>
      </Panel>
    );
  }

  const amountUnavailable = !rules || !overview.data.enabled || !rules.enabled || rules.maximumMinor < rules.minimumMinor;
  const conversion = selectedMinor !== null && overview.data.enabled && rules?.enabled ? calculateRechargePoints(selectedMinor, rules) : null;
  const canSubmit = overview.data.enabled && !!rules?.enabled && selectedMinor !== null && conversion?.points !== null && !creating;
  const returnHasCredit = !!returnOrder?.creditedAt;
  const finishOwnPayment = (order: OwnlineRechargeOrder) => {
    forgetRecharge(order.id);
    setPaying(null); setCredited(order); setReturnOrder(current => current?.id === order.id ? order : current);
    attempt.current = null; setSelectedMinor(null);
    void Promise.resolve(onBalanceRefresh()).catch(setBalanceError).finally(overview.reload);
  };
  const restartOwnPayment = () => {
    const orderId = paying?.id ?? returnOrder?.id ?? null;
    if (orderId) forgetRecharge(orderId);
    setDismissedId(orderId); setPaying(null); attempt.current = null;
  };
  // Coming back to a still-open order that OwnLine can show itself: resume its payment page.
  const resumable = !paying && returnOrder && returnOrder.id !== dismissedId && !returnOrder.creditedAt && (returnOrder.status === 'PENDING' || returnOrder.status === 'CHECKING')
    && hasOwnPaymentPage(returnOrder) ? returnOrder : null;
  const ownPayment = paying && hasOwnPaymentPage(paying) ? paying : resumable;

  if (ownPayment) return <Panel title={L('在线订单付款', 'Online Order Payment')}
    desc={L(`订单结算 ${formatRechargeAmount(ownPayment.amountMinor, ownPayment, LOCALE)}，确认入账 ${usd(ownPayment.points)} USD。请按下方指引完成付款。`, `Order settlement ${formatRechargeAmount(ownPayment.amountMinor, ownPayment, LOCALE)} (${usd(ownPayment.points)} USD). Follow the instructions below.`)}
    action={<Button size="sm" variant="ghost" onClick={restartOwnPayment}>{L('换个金额', 'Change amount')}</Button>}>
    <CryptoPayment key={ownPayment.id} order={ownPayment} onCredited={finishOwnPayment} onRestart={restartOwnPayment} />
  </Panel>;

  return <>
    {credited && <Notice tone="good">{L(`付款成功，已确认入账 ${usd(credited.points)} USD。`, `Payment complete: ${usd(credited.points)} USD confirmed.`)}</Notice>}
    {returnOrderId && !credited && <Panel title={L('付款结果', 'Payment result')} desc={L('返回后可重新核对付款状态，账单明细会同步刷新。', 'Check the payment status after returning; your billing history will refresh.')}
      action={<Button size="sm" variant="ghost" disabled={returnLoading} onClick={() => void onManualRefresh()}><RefreshCw size={14} aria-hidden="true" />{L('刷新状态', 'Refresh status')}</Button>}>
      {returnLoading && !returnOrder ? <p role="status">{L('正在核对付款订单…', 'Checking your payment order…')}</p>
        : returnError && !returnOrder ? <ErrorBox error={returnError} onRetry={() => void onManualRefresh()} />
          : returnOrder ? <>
            <div className="ol-row" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div><Pill tone={RECHARGE_STATUS[returnOrder.status].tone}>{RECHARGE_STATUS[returnOrder.status].label}</Pill><p className="ol-muted" style={{ marginTop: 8 }}>{L('订单号', 'Order no.')}: <span className="ol-mono">{returnOrder.orderNumber}</span></p></div>
              <div className="ol-num" style={{ fontSize: 20 }}>{formatRechargeAmount(returnOrder.amountMinor, returnOrder, LOCALE)} · {L('确认金额', 'confirmed')} {usd(returnOrder.points)}</div>
            </div>
            {returnHasCredit ? <Notice tone="good">{L('付款已确认入账。', 'Your payment has been settled.')}</Notice>
              : returnOrder.status === 'PAID_UNCREDITED' ? <Notice tone="warn">{L('付款已确认，订单仍在入账处理中。稍后刷新状态；如仍未入账，请联系 support@noonping.com。', 'Payment confirmed and still settling. Refresh later or email support@noonping.com.')}</Notice>
                : returnOrder.status === 'PAID' || returnOrder.status === 'SUCCEEDED' ? <Notice tone="info">{L('付款已确认，正在同步账单。稍后可以再次刷新。', 'Payment confirmed and syncing billing. Refresh again in a moment.')}</Notice>
                  : returnOrder.status === 'FAILED' || returnOrder.status === 'EXPIRED' || returnOrder.status === 'CANCELLED' ? <Notice tone="bad">{L('这笔付款没有完成。', 'This payment did not complete.')}</Notice>
                    : <Notice tone="info">{L('付款状态尚未确认，可以稍后刷新。', 'Payment is not confirmed yet. You can refresh again later.')}</Notice>}
            <p className="ol-muted" style={{ marginTop: 10 }}>{L('创建时间', 'Created')}: {formatTime(returnOrder.createdAt)}{returnOrder.paidAt ? ` · ${L('付款时间', 'Paid')}: ${formatTime(returnOrder.paidAt)}` : ''}</p>
            {balanceError && <ErrorBox error={balanceError} />}
          </> : <Empty icon={Coins} title={L('找不到这笔付款订单', 'Payment order not found')} />}
      {Boolean(returnError) && returnOrder && <div style={{ marginTop: 10 }}><ErrorBox error={returnError} onRetry={() => void onManualRefresh()} /></div>}
    </Panel>}
    <Panel title={L('在线订单结算 (USD)', 'Online Order Settlement (USD)')} desc={L('以美元（USD）结算团队订阅费用；企业或老客户人工/银行转账续费请联系 support@noonping.com。', 'Settle team subscription orders in USD; email support@noonping.com for manual/bank transfer renewals.')}
      action={<span className="ol-amt-hint"><WalletCards size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{L('可用待结款项', 'Available credit')} <b className="ol-num">{usd(overview.data.pointsBalance)} USD</b></span>}>
      {amountUnavailable ? <Notice tone="info">{L('在线支付通道维护中，请发邮件至 support@noonping.com 申请人工或银行转账续费。', 'Online checkout is temporarily unavailable. Email support@noonping.com for manual/bank transfer renewal.')}</Notice>
        : <>
          <AmountPicker rules={rules!} value={selectedMinor} disabled={creating} onChange={amount => { if (amount === null) { setSelectedMinor(null); attempt.current = null; } else chooseAmount(amount); }} />
          {selectedMinor !== null && conversion?.points === null && <Notice tone="warn">{L('所选金额暂时无法结算。', 'This amount cannot be settled right now.')}</Notice>}
          <div className="ol-amt-foot">
            {conversion?.points != null && selectedMinor !== null
              ? <dl className="ol-amt-sum">
                <div><dt>{L('需付款', 'You pay')}</dt><dd>{formatRechargeAmount(selectedMinor, rules!, LOCALE)}</dd></div>
                <div><dt>{L('确认金额', 'Confirmed')}</dt><dd>{usd(conversion.points)} USD</dd></div>
                <div><dt>{L('结算后待用', 'Available after')}</dt><dd>{usd(overview.data.pointsBalance + conversion.points)} USD</dd></div>
              </dl>
              : <span className="ol-amt-hint">{L('选一个金额，或在上面输入其他金额。', 'Pick an amount, or type another one above.')}</span>}
            <Button disabled={!canSubmit} onClick={() => void submit()}>{creating ? L('正在创建订单…', 'Creating order…') : <>{L('继续支付', 'Continue to payment')} <ArrowRight size={15} aria-hidden="true" /></>}</Button>
          </div>
          {createError && <div style={{ marginTop: 12 }}><ErrorBox error={createError} onRetry={() => void submit()} /></div>}
        </>}
    </Panel>
  </>;
}
