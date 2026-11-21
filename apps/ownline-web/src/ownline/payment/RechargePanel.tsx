import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowRight, Coins, RefreshCw, WalletCards } from 'lucide-react';
import { calculateRechargePoints, formatRechargeAmount, type CreateRechargeOrderInput } from '@linepool/contracts';
import type { OwnlineRechargeOrder, OwnlineRechargeOverview } from '@linepool/contracts/ownline';
import { Button, ErrorBox, Notice, formatTime, useLoad } from '../ui';
import { LOCALE, L } from '../i18n';
import { Empty, Panel, Pill } from '../console/kit';
import { RECHARGE_STATUS } from './status';
import { AmountPicker } from './AmountPicker';
import { usd } from '../money';
import { OwnlineApiError } from '../api';
import { CryptoPayment, hasOwnPaymentPage } from './CryptoPayment';


export type RechargePanelProps = {
  /** True only for the official OwnLine shop. Agent shops get no recharge entry or panel. */
  isOfficialStore: boolean;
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

function OfficialRechargePanel({ getOverview, createOrder, getOrder, refreshOrder, onBalanceRefresh }: RechargePanelProps) {
  const overview = useLoad(getOverview);
  const rules = overview.data?.rules ?? null;
  const [selectedMinor, setSelectedMinor] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<unknown>();
  const attempt = useRef<{ amountMinor: number; idempotencyKey: string } | null>(null);
  const [returnOrderId] = useState(() => {
    const queryId = new URLSearchParams(window.location.search).get('recharge');
    if (queryId) return queryId;
    try { return window.sessionStorage.getItem('ownline:last-recharge-id'); }
    catch { return null; }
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
        if (latest.creditedAt) {
          try { window.sessionStorage.removeItem('ownline:last-recharge-id'); } catch { /* session storage may be unavailable */ }
        }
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
      try { window.sessionStorage.setItem('ownline:last-recharge-id', order.id); } catch { /* a configured return URL may still include the order id */ }
      if (hasOwnPaymentPage(order)) { setCredited(null); setPaying(order); return; }
      if (!order.redirectUrl) throw new Error(L('暂时无法打开支付页面，请重试。', 'The payment page is unavailable. Please try again.'));
      window.location.assign(order.redirectUrl);
    } catch (error) {
      // A lost response keeps the key, so a retry replays the order the server may already have opened.
      // When the server did answer (an error, or an order without a payment page) that order is stuck: start a fresh one.
      if (answered || error instanceof OwnlineApiError) attempt.current = null;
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
      if (latest.creditedAt) {
        try { window.sessionStorage.removeItem('ownline:last-recharge-id'); } catch { /* session storage may be unavailable */ }
      }
      try { await onBalanceRefresh(); }
      catch (error) { setBalanceError(error); }
      finally { overview.reload(); }
    } catch (error) {
      setReturnError(error);
    } finally {
      setReturnLoading(false);
    }
  };

  if (overview.error && !overview.data) return <Panel title={L('余额充值', 'Top up')}><ErrorBox error={overview.error} onRetry={overview.reload} /></Panel>;
  if (!overview.data) return <Panel title={L('余额充值', 'Top up')}><div role="status" className="oc-panel-body">{L('正在读取充值规则…', 'Loading recharge options…')}</div></Panel>;

  const amountUnavailable = !rules || !overview.data.enabled || !rules.enabled || rules.maximumMinor < rules.minimumMinor;
  const conversion = selectedMinor !== null && overview.data.enabled && rules?.enabled ? calculateRechargePoints(selectedMinor, rules) : null;
  const canSubmit = overview.data.enabled && !!rules?.enabled && selectedMinor !== null && conversion?.points !== null && !creating;
  const returnHasCredit = !!returnOrder?.creditedAt;
  const finishOwnPayment = (order: OwnlineRechargeOrder) => {
    try { window.sessionStorage.removeItem('ownline:last-recharge-id'); } catch { /* session storage may be unavailable */ }
    setPaying(null); setCredited(order); setReturnOrder(current => current?.id === order.id ? order : current);
    attempt.current = null; setSelectedMinor(null);
    void Promise.resolve(onBalanceRefresh()).catch(setBalanceError).finally(overview.reload);
  };
  const restartOwnPayment = () => {
    try { window.sessionStorage.removeItem('ownline:last-recharge-id'); } catch { /* session storage may be unavailable */ }
    setDismissedId(paying?.id ?? returnOrder?.id ?? null); setPaying(null); attempt.current = null;
  };
  // Coming back to a still-open order that OwnLine can show itself: resume its payment page.
  const resumable = !paying && returnOrder && returnOrder.id !== dismissedId && !returnOrder.creditedAt && (returnOrder.status === 'PENDING' || returnOrder.status === 'CHECKING')
    && hasOwnPaymentPage(returnOrder) ? returnOrder : null;
  const ownPayment = paying && hasOwnPaymentPage(paying) ? paying : resumable;

  if (ownPayment) return <Panel title={L('USDT 付款', 'Pay with USDT')}
    desc={L(`充值 ${formatRechargeAmount(ownPayment.amountMinor, ownPayment, LOCALE)}，到账 ${usd(ownPayment.points)}。请用钱包按下面的信息转账。`, `Top up ${formatRechargeAmount(ownPayment.amountMinor, ownPayment, LOCALE)}; ${usd(ownPayment.points)} will be credited. Send the transfer below from your wallet.`)}
    action={<Button size="sm" variant="ghost" onClick={restartOwnPayment}>{L('换个金额', 'Change amount')}</Button>}>
    <CryptoPayment key={ownPayment.id} order={ownPayment} onCredited={finishOwnPayment} onRestart={restartOwnPayment} />
  </Panel>;

  return <>
    {credited && <Notice tone="good">{L(`充值成功，已到账 ${usd(credited.points)}。`, `Top-up complete: ${usd(credited.points)} added.`)}</Notice>}
    {returnOrderId && !credited && <Panel title={L('充值结果', 'Recharge result')} desc={L('返回后可重新核对付款状态，余额和明细会同步刷新。', 'Check the payment status after returning; your balance and history will refresh.')}
      action={<Button size="sm" variant="ghost" disabled={returnLoading} onClick={() => void onManualRefresh()}><RefreshCw size={14} aria-hidden="true" />{L('刷新状态', 'Refresh status')}</Button>}>
      {returnLoading && !returnOrder ? <p role="status">{L('正在核对充值订单…', 'Checking your recharge…')}</p>
        : returnError && !returnOrder ? <ErrorBox error={returnError} onRetry={() => void onManualRefresh()} />
          : returnOrder ? <>
            <div className="ol-row" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div><Pill tone={RECHARGE_STATUS[returnOrder.status].tone}>{RECHARGE_STATUS[returnOrder.status].label}</Pill><p className="ol-muted" style={{ marginTop: 8 }}>{L('订单号', 'Order no.')}: <span className="ol-mono">{returnOrder.orderNumber}</span></p></div>
              <div className="ol-num" style={{ fontSize: 20 }}>{formatRechargeAmount(returnOrder.amountMinor, returnOrder, LOCALE)} · {L('到账', 'credited')} {usd(returnOrder.points)}</div>
            </div>
            {returnHasCredit ? <Notice tone="good">{L('余额已到账。', 'Your balance has been topped up.')}</Notice>
              : returnOrder.status === 'PAID_UNCREDITED' ? <Notice tone="warn">{L('付款已确认，余额仍在处理中。稍后刷新状态；如仍未到账，请联系支持。', 'Payment is confirmed and your balance is still processing. Refresh later; contact support if it remains missing.')}</Notice>
                : returnOrder.status === 'PAID' || returnOrder.status === 'SUCCEEDED' ? <Notice tone="info">{L('付款已确认，正在同步余额。稍后可以再次刷新。', 'Payment is confirmed and your balance is syncing. Refresh again in a moment.')}</Notice>
                  : returnOrder.status === 'FAILED' || returnOrder.status === 'EXPIRED' || returnOrder.status === 'CANCELLED' ? <Notice tone="bad">{L('这笔充值没有完成。', 'This recharge did not complete.')}</Notice>
                    : <Notice tone="info">{L('付款状态尚未确认，可以稍后刷新。', 'Payment is not confirmed yet. You can refresh again later.')}</Notice>}
            <p className="ol-muted" style={{ marginTop: 10 }}>{L('创建时间', 'Created')}: {formatTime(returnOrder.createdAt)}{returnOrder.paidAt ? ` · ${L('付款时间', 'Paid')}: ${formatTime(returnOrder.paidAt)}` : ''}</p>
            {balanceError && <ErrorBox error={balanceError} />}
          </> : <Empty icon={Coins} title={L('找不到这笔充值订单', 'Recharge order not found')} />}
      {Boolean(returnError) && returnOrder && <div style={{ marginTop: 10 }}><ErrorBox error={returnError} onRetry={() => void onManualRefresh()} /></div>}
    </Panel>}
    <Panel title={L('充值', 'Top up')} desc={L('USDT 付款，按 1:1 计入美元余额，余额长期有效。', 'Pay in USDT; credited 1:1 to your US dollar balance, which never expires.')}
      action={<span className="ol-amt-hint"><WalletCards size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{L('当前余额', 'Balance')} <b className="ol-num">{usd(overview.data.pointsBalance)}</b></span>}>
      {amountUnavailable ? <Notice tone="info">{L('充值尚未开放，请稍后再试。', 'Recharge is not available yet. Please try again later.')}</Notice>
        : <>
          <AmountPicker rules={rules!} value={selectedMinor} disabled={creating} onChange={amount => { if (amount === null) { setSelectedMinor(null); attempt.current = null; } else chooseAmount(amount); }} />
          {selectedMinor !== null && conversion?.points === null && <Notice tone="warn">{L('所选金额暂时无法充值。', 'This amount cannot be topped up right now.')}</Notice>}
          <div className="ol-amt-foot">
            {conversion?.points != null && selectedMinor !== null
              ? <dl className="ol-amt-sum">
                <div><dt>{L('需付款', 'You pay')}</dt><dd>{formatRechargeAmount(selectedMinor, rules!, LOCALE)}</dd></div>
                <div><dt>{L('到账', 'Credited')}</dt><dd>{usd(conversion.points)}</dd></div>
                <div><dt>{L('充值后余额', 'Balance after')}</dt><dd>{usd(overview.data.pointsBalance + conversion.points)}</dd></div>
              </dl>
              : <span className="ol-amt-hint">{L('选一个金额，或在上面输入其他金额。', 'Pick an amount, or type another one above.')}</span>}
            <Button disabled={!canSubmit} onClick={() => void submit()}>{creating ? L('正在创建订单…', 'Creating order…') : <>{L('继续支付', 'Continue to payment')} <ArrowRight size={15} aria-hidden="true" /></>}</Button>
          </div>
          {createError && <div style={{ marginTop: 12 }}><ErrorBox error={createError} onRetry={() => void submit()} /></div>}
        </>}
    </Panel>
  </>;
}
