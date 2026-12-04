import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Coins, CreditCard, RefreshCw, WalletCards } from 'lucide-react';
import { calculateRechargePoints, formatRechargeAmount, type CreateRechargeOrderInput } from '@linepool/contracts';
import { ownlineCardCharge, type OwnlineCardFeeRate, type OwnlineRechargeOrder, type OwnlineRechargeOverview } from '@linepool/contracts/ownline';
import { Button, ErrorBox, Notice, formatTime, useLoad } from '../ui';
import { LOCALE, L } from '../i18n';
import { Empty, Panel, Pill, Segmented } from '../console/kit';
import { freshestRechargeOrder, RECHARGE_STATUS } from './status';
import { AmountPicker } from './AmountPicker';
import { usd } from '../money';
import { answerLost, OwnlineApiError } from '../api';
import { CryptoPayment, hasOwnPaymentPage } from './CryptoPayment';
import {
  clearRechargeAttempt, forgetLegacyRechargeId, forgetRecharge, readLegacyRechargeId, readRechargeAttempt, readRechargeOrder,
  rememberRecharge, saveRechargeAttempt, type RechargeAttempt,
} from './recharge-session';


/** Stripe's smallest USD charge (applies to the charged total, surcharge included). */
const STRIPE_MIN_MINOR = 50;

/** "4.4% + $0.30" for the card surcharge note. */
function feeRateText(rate: OwnlineCardFeeRate) {
  const percent = `${(rate.percentBps / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
  return rate.fixedMinor > 0 ? `${percent} + ${usd(rate.fixedMinor)}` : percent;
}

export type RechargePanelProps = {
  /** Whether this buyer has a recharge area at all. New-order availability stays in the overview. */
  visible: boolean;
  /** The official store keeps a disabled notice; an agent shop hides the area when there is nothing to restore. */
  showUnavailable: boolean;
  userId: string;
  getOverview: (signal: AbortSignal) => Promise<OwnlineRechargeOverview>;
  createOrder: (input: Pick<CreateRechargeOrderInput, 'amountMinor' | 'idempotencyKey'> & { paymentMethod?: 'USDT' | 'STRIPE' }) => Promise<OwnlineRechargeOrder>;
  getOrder: (orderId: string) => Promise<OwnlineRechargeOrder>;
  refreshOrder: (orderId: string) => Promise<unknown>;
  /** Reload both the buyer's current balance and points history after a return check. */
  onBalanceRefresh: () => void | Promise<void>;
};

export function RechargePanel(props: RechargePanelProps) {
  if (!props.visible) return null;
  return <OfficialRechargePanel {...props} />;
}

/** A lost answer, or a rate limit whose handler may already have started, keeps the same idempotency key. */
function keepsAttempt(error: unknown) {
  return answerLost(error) || (error instanceof OwnlineApiError && error.status === 429);
}

function OfficialRechargePanel({ showUnavailable, userId, getOverview, createOrder, getOrder, refreshOrder, onBalanceRefresh }: RechargePanelProps) {
  const overview = useLoad(getOverview);
  const rules = overview.data?.rules ?? null;
  const [selectedMinor, setSelectedMinor] = useState<number | null>(null);
  /** USDT stays the default; card (Stripe) only when the overview offers it. */
  const [method, setMethod] = useState<'USDT' | 'STRIPE'>('USDT');
  const stripeAvailable = overview.data?.stripeAvailable === true;
  const payWith: 'USDT' | 'STRIPE' = stripeAvailable ? method : 'USDT';
  /** Card surcharge rate from the overview; the server computes the same charge authoritatively. */
  const cardRate = stripeAvailable ? overview.data?.stripeFee ?? null : null;
  const cardQuote = (amountMinor: number | null) => payWith === 'STRIPE' && cardRate && amountMinor !== null && amountMinor > 0
    ? ownlineCardCharge(amountMinor, cardRate) : null;
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<unknown>();
  const [attempt, setAttempt] = useState<RechargeAttempt | null>(() => {
    const pending = readRechargeAttempt(userId);
    const current = readRechargeOrder(userId);
    return pending && (!current || pending.savedAt > current.savedAt) ? pending : null;
  });
  const [restore] = useState(() => {
    const queryId = new URLSearchParams(window.location.search).get('recharge');
    if (queryId) return { id: queryId, legacy: false };
    const current = readRechargeOrder(userId);
    if (current) return { id: current.orderId, legacy: false };
    const legacy = readLegacyRechargeId();
    return legacy ? { id: legacy, legacy: true } : null;
  });
  const legacyRef = useRef(restore?.legacy ?? false);
  const [returnOrderId, setReturnOrderId] = useState<string | null>(restore?.id ?? null);
  const [returnOrder, setReturnOrder] = useState<OwnlineRechargeOrder | null>(null);
  /** Order being paid on OwnLine's own payment page, and the last one credited there. */
  const [paying, setPaying] = useState<OwnlineRechargeOrder | null>(null);
  const [credited, setCredited] = useState<OwnlineRechargeOrder | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  const [returnLoading, setReturnLoading] = useState(() => Boolean(restore?.id));
  /** True only after this page verified the latest order snapshot. A cashier is never mounted from an unchecked one. */
  const [returnVerified, setReturnVerified] = useState(false);
  const [returnError, setReturnError] = useState<unknown>();
  const [balanceError, setBalanceError] = useState<unknown>();
  const refreshing = useRef(false);
  const returnOps = useRef({ getOrder, refreshOrder, onBalanceRefresh, reloadOverview: overview.reload });
  returnOps.current = { getOrder, refreshOrder, onBalanceRefresh, reloadOverview: overview.reload };

  // A saved order at or after an attempt's timestamp means that request was already answered.
  useEffect(() => {
    if (attempt) return;
    if (readRechargeAttempt(userId)) clearRechargeAttempt(userId);
  }, [attempt, userId]);

  useEffect(() => {
    if (!returnOrderId || attempt) return;
    const orderId = returnOrderId;
    let active = true;
    const check = async () => {
      setReturnLoading(true);
      setReturnError(undefined);
      setBalanceError(undefined);
      setReturnOrder(current => current?.id === orderId ? current : null);
      setReturnVerified(false);
      let existing: OwnlineRechargeOrder | null = null;
      try {
        // Read first: the server scopes this to the signed-in buyer, proving a legacy ID belongs to this account.
        existing = await returnOps.current.getOrder(orderId);
      } catch (error) {
        if (!active) return;
        if (error instanceof OwnlineApiError && error.code === 'RECHARGE_ORDER_NOT_FOUND') {
          if (legacyRef.current) forgetLegacyRechargeId(orderId);
          else forgetRecharge(userId, orderId);
          setReturnOrder(null);
          setReturnLoading(false);
          return;
        }
        setReturnError(error);
        setReturnLoading(false);
        return;
      }
      if (!active || !existing) return;
      if (legacyRef.current) {
        rememberRecharge(userId, existing.id, 0);
        forgetLegacyRechargeId(orderId);
        legacyRef.current = false;
      }
      try {
        // Verify the payment state before a cashier can be shown from the first, possibly stale, snapshot.
        await returnOps.current.refreshOrder(orderId);
        const latest = await returnOps.current.getOrder(orderId);
        if (!active) return;
        setReturnOrder(latest);
        setReturnVerified(true);
        if (latest.creditedAt) forgetRecharge(userId, latest.id);
        try { await returnOps.current.onBalanceRefresh(); }
        catch (error) { if (active) setBalanceError(error); }
        finally { if (active) returnOps.current.reloadOverview(); }
      } catch (error) {
        if (!active) return;
        // Keep the last known status visible, but do not mount a payment page that this check could not verify.
        setReturnOrder(existing);
        setReturnError(error);
      } finally {
        if (active) setReturnLoading(false);
      }
    };
    void check();
    return () => { active = false; };
  }, [returnOrderId, attempt, userId]);

  const discardAttempt = () => {
    if (creating) return;
    clearRechargeAttempt(userId);
    setAttempt(null);
    setCreateError(undefined);
  };

  const chooseAmount = (amountMinor: number) => {
    setSelectedMinor(amountMinor);
    setCreateError(undefined);
  };

  const startAttempt = (amountMinor: number, paymentMethod: 'USDT' | 'STRIPE') => {
    if (!globalThis.crypto?.randomUUID) {
      setCreateError(new Error(L('此浏览器无法安全创建充值请求，请更新浏览器后重试。', 'This browser cannot create a secure payment request. Update it and try again.')));
      return null;
    }
    const idempotencyKey = crypto.randomUUID();
    const pending = saveRechargeAttempt(userId, { amountMinor, idempotencyKey, ...(paymentMethod === 'STRIPE' ? { paymentMethod } : {}) });
    setAttempt(pending);
    setCreateError(undefined);
    return pending;
  };

  const adoptCreated = (order: OwnlineRechargeOrder) => {
    legacyRef.current = false;
    rememberRecharge(userId, order.id);
    clearRechargeAttempt(userId);
    setAttempt(null);
    setReturnOrderId(order.id);
    setReturnOrder(order);
    if (hasOwnPaymentPage(order)) { setCredited(null); setPaying(order); return; }
    if (!order.redirectUrl) return;
    window.location.assign(order.redirectUrl);
  };

  const submit = async () => {
    if (!overview.data?.enabled || !rules?.enabled || selectedMinor === null || creating || attempt) return;
    const conversion = calculateRechargePoints(selectedMinor, rules);
    if (conversion.points === null) return;
    if (payWith === 'STRIPE' && (cardQuote(selectedMinor)?.chargedMinor ?? selectedMinor) < STRIPE_MIN_MINOR) return;
    const pending = startAttempt(selectedMinor, payWith);
    if (!pending) return;
    setCreating(true);
    let answered = false;
    try {
      const order = await createOrder({ amountMinor: selectedMinor, idempotencyKey: pending.idempotencyKey,
        ...(pending.paymentMethod === 'STRIPE' ? { paymentMethod: 'STRIPE' as const } : {}) });
      answered = true;
      adoptCreated(order);
    } catch (error) {
      // A lost or rate-limited answer keeps the key, so a retry replays the order the server may already have opened.
      if (answered || !keepsAttempt(error)) { clearRechargeAttempt(userId); setAttempt(null); }
      setCreateError(error);
    } finally {
      setCreating(false);
    }
  };

  const retryAttempt = async () => {
    if (!attempt || creating) return;
    setCreating(true);
    setCreateError(undefined);
    try {
      const order = await createOrder({ amountMinor: attempt.amountMinor, idempotencyKey: attempt.idempotencyKey,
        ...(attempt.paymentMethod === 'STRIPE' ? { paymentMethod: 'STRIPE' as const } : {}) });
      adoptCreated(order);
    } catch (error) {
      if (!keepsAttempt(error)) { clearRechargeAttempt(userId); setAttempt(null); }
      setCreateError(error);
    } finally {
      setCreating(false);
    }
  };

  const onManualRefresh = async () => {
    if (!returnOrderId || refreshing.current) return;
    refreshing.current = true;
    const orderId = returnOrderId;
    setReturnLoading(true);
    setReturnError(undefined);
    setBalanceError(undefined);
    let existing: OwnlineRechargeOrder | null = null;
    try {
      // Prove ownership before asking the gateway to re-check a legacy or remembered order.
      existing = await getOrder(orderId);
      if (legacyRef.current) {
        rememberRecharge(userId, existing.id, 0);
        forgetLegacyRechargeId(orderId);
        legacyRef.current = false;
      }
      await refreshOrder(orderId);
      const latest = await getOrder(orderId);
      setReturnOrder(current => current && current.id === latest.id ? freshestRechargeOrder(current, latest) : latest);
      setReturnVerified(true);
      if (latest.creditedAt) forgetRecharge(userId, latest.id);
      try { await onBalanceRefresh(); }
      catch (error) { setBalanceError(error); }
      finally { overview.reload(); }
    } catch (error) {
      if (error instanceof OwnlineApiError && error.code === 'RECHARGE_ORDER_NOT_FOUND') {
        if (legacyRef.current) forgetLegacyRechargeId(orderId);
        else forgetRecharge(userId, orderId);
        setReturnOrder(null);
      } else if (existing) {
        setReturnOrder(existing);
      }
      setReturnError(error);
      setReturnVerified(false);
    } finally {
      refreshing.current = false;
      setReturnLoading(false);
    }
  };

  const amountUnavailable = !rules || !overview.data?.enabled || !rules.enabled || rules.maximumMinor < rules.minimumMinor;
  const conversion = selectedMinor !== null && overview.data?.enabled && rules?.enabled ? calculateRechargePoints(selectedMinor, rules) : null;
  const quote = cardQuote(selectedMinor);
  const belowCardMinimum = payWith === 'STRIPE' && selectedMinor !== null && (quote?.chargedMinor ?? selectedMinor) < STRIPE_MIN_MINOR;
  const canSubmit = Boolean(overview.data?.enabled) && Boolean(rules?.enabled) && selectedMinor !== null
    && conversion?.points !== null && !creating && !attempt && !belowCardMinimum;
  const balancePoints = overview.data?.pointsBalance ?? 0;
  const returnHasCredit = !!returnOrder?.creditedAt;
  const finishOwnPayment = (order: OwnlineRechargeOrder) => {
    forgetRecharge(userId, order.id);
    setPaying(null); setCredited(order);
    setReturnOrderId(order.id);
    setReturnOrder(current => current?.id === order.id ? freshestRechargeOrder(current, order) : order);
    setReturnVerified(true);
    setAttempt(null); setSelectedMinor(null);
    void Promise.resolve(onBalanceRefresh()).catch(setBalanceError).finally(overview.reload);
  };
  const restartOwnPayment = () => {
    const orderId = paying?.id ?? returnOrder?.id ?? null;
    if (orderId) forgetRecharge(userId, orderId);
    setDismissedId(orderId); setPaying(null); setAttempt(null); setReturnVerified(false);
  };
  // Coming back to a still-open order that OwnLine can show itself: resume only after this page verified it.
  const resumable = !paying && returnVerified && returnOrder && returnOrder.id !== dismissedId && !returnOrder.creditedAt
    && (returnOrder.status === 'PENDING' || returnOrder.status === 'CHECKING') && hasOwnPaymentPage(returnOrder)
    ? returnOrder : null;
  const paymentOrder = paying && returnOrder && returnOrder.id === paying.id ? freshestRechargeOrder(paying, returnOrder) : paying;
  const ownPayment = paymentOrder && hasOwnPaymentPage(paymentOrder) ? paymentOrder : resumable;

  // Back from Stripe Checkout: the webhook may land a few seconds after the redirect, so re-check a few times.
  const pollable = returnOrder && returnOrder.paymentMethod === 'STRIPE' && !returnOrder.creditedAt && !returnLoading
    && ['PENDING', 'CHECKING', 'PAID_UNCREDITED', 'PAID', 'SUCCEEDED'].includes(returnOrder.status) ? returnOrder.id : null;
  const polls = useRef(0);
  useEffect(() => { polls.current = 0; }, [returnOrderId]);
  useEffect(() => {
    if (!pollable || polls.current >= 8) return;
    const timer = window.setTimeout(() => { polls.current += 1; void onManualRefresh(); }, 4000);
    return () => window.clearTimeout(timer);
    // onManualRefresh reads the latest state through refs/setters; re-run only when the order snapshot changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollable, returnOrder]);

  // An agent shop with recharge disabled only keeps this area for an order that can still be checked.
  if (!showUnavailable && !attempt && !returnOrderId && !overview.data?.enabled) return null;

  if (attempt) return <Panel title={L('充值结果待确认', 'Recharge result pending')}
    desc={L('上次创建订单的请求没有收到结果。重试同一请求是安全的；放弃可能留下一笔未完成的订单。', 'The last create request did not return a result. Retrying the same request is safe; discarding it may leave an unfinished order behind.')}>
    <Notice tone="warn">{L(`上次创建 ${usd(attempt.amountMinor)} 的充值请求没有收到结果。`, `The last ${usd(attempt.amountMinor)} top-up request did not return a result.`)}</Notice>
    {Boolean(createError) && <div style={{ marginTop: 12 }}><ErrorBox error={createError} /></div>}
    <div className="ol-row" style={{ flexWrap: 'wrap', marginTop: 12 }}>
      <Button variant="ghost" disabled={creating} onClick={discardAttempt}>{L('放弃这次请求', 'Discard this request')}</Button>
      <Button disabled={creating} onClick={() => void retryAttempt()}>{creating ? L('正在查询…', 'Checking…') : L('查询上次请求', 'Check previous request')}</Button>
    </div>
  </Panel>;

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
              <div className="ol-num" style={{ fontSize: 18 }}>{returnOrder.cardFee
                ? <>{L('实付', 'Paid')} {usd(returnOrder.cardFee.chargedMinor)} · {L('到账', 'credited')} {usd(returnOrder.points)}</>
                : <>{formatRechargeAmount(returnOrder.amountMinor, returnOrder, LOCALE)} · {L('到账', 'credited')} {usd(returnOrder.points)}</>}</div>
            </div>
            {returnHasCredit ? <Notice tone="good">{L('余额已到账。', 'Your balance has been topped up.')}</Notice>
              : returnOrder.status === 'PAID_UNCREDITED' ? <Notice tone="warn">{L('付款已确认，余额仍在处理中。稍后刷新状态；如仍未到账，请联系支持。', 'Payment is confirmed and your balance is still processing. Refresh later; contact support if it remains missing.')}</Notice>
                : returnOrder.status === 'PAID' || returnOrder.status === 'SUCCEEDED' ? <Notice tone="info">{L('付款已确认，正在同步余额。稍后可以再次刷新。', 'Payment is confirmed and your balance is syncing. Refresh again in a moment.')}</Notice>
                  : returnOrder.paidAt || returnOrder.providerState === 'paid_awaiting_callback' ? <Notice tone="warn">{L('付款已收到，正在等待入账。稍后刷新状态。', 'Payment received and waiting to be credited. Refresh again in a moment.')}</Notice>
                    : returnOrder.status === 'FAILED' || returnOrder.status === 'EXPIRED' || returnOrder.status === 'CANCELLED' ? <Notice tone="bad">{L('这笔充值没有完成。', 'This recharge did not complete.')}</Notice>
                    : returnOrder.paymentMethod === 'STRIPE' && returnOrder.redirectUrl && returnOrder.status === 'PENDING' && returnVerified
                      ? <div className="ol-row" style={{ flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
                        <Notice tone="info">{L('银行卡付款尚未完成。如果已经付款，几秒后会自动刷新；还没付可以继续付款（30 分钟内有效）。', 'Card payment is not complete yet. If you just paid, this refreshes automatically in a few seconds; otherwise continue paying (valid for 30 minutes).')}</Notice>
                        <Button size="sm" onClick={() => window.location.assign(returnOrder.redirectUrl!)}><CreditCard size={14} aria-hidden="true" />{L('继续付款', 'Continue to payment')}</Button>
                      </div>
                    : <Notice tone="info">{L('付款状态尚未确认，可以稍后刷新。', 'Payment is not confirmed yet. You can refresh again later.')}</Notice>}
            <p className="ol-muted" style={{ marginTop: 10 }}>{L('创建时间', 'Created')}: {formatTime(returnOrder.createdAt)}{returnOrder.paidAt ? ` · ${L('付款时间', 'Paid')}: ${formatTime(returnOrder.paidAt)}` : ''}</p>
            {balanceError && <ErrorBox error={balanceError} />}
          </> : <Empty icon={Coins} title={L('找不到这笔充值订单', 'Recharge order not found')} />}
      {Boolean(returnError) && returnOrder && <div style={{ marginTop: 10 }}><ErrorBox error={returnError} onRetry={() => void onManualRefresh()} /></div>}
    </Panel>}
    <Panel title={L('充值', 'Top up')} desc={stripeAvailable
      ? L('USDT 或银行卡付款，按所选金额计入美元余额，余额长期有效。银行卡另付通道费。', 'Pay in USDT or by card; the amount you pick is credited to your US dollar balance, which never expires. Card payments add a processing fee.')
      : L('USDT 付款，按 1:1 计入美元余额，余额长期有效。', 'Pay in USDT; credited 1:1 to your US dollar balance, which never expires.')}
      action={overview.data ? <span className="ol-amt-hint"><WalletCards size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{L('当前余额', 'Balance')} <b className="ol-num">{usd(balancePoints)}</b></span> : undefined}>
      {overview.error && !overview.data ? <ErrorBox error={overview.error} onRetry={overview.reload} />
        : !overview.data ? <div role="status" className="oc-panel-body">{L('正在读取充值规则…', 'Loading recharge options…')}</div>
          : amountUnavailable ? <Notice tone="info">{L('充值尚未开放，请稍后再试。', 'Recharge is not available yet. Please try again later.')}</Notice>
            : <>
              {stripeAvailable && <div className="ol-row" style={{ flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 12 }}>
                <span className="ol-amt-hint">{L('付款方式', 'Pay with')}</span>
                <Segmented label={L('付款方式', 'Payment method')} value={payWith} onChange={value => { if (!creating) { setMethod(value); setCreateError(undefined); } }}
                  options={[{ value: 'USDT', label: 'USDT' }, { value: 'STRIPE', label: L('银行卡 (Stripe)', 'Card (Stripe)') }]} />
              </div>}
              <AmountPicker rules={rules!} value={selectedMinor} disabled={creating} onChange={amount => { if (amount === null) setSelectedMinor(null); else chooseAmount(amount); }} />
              {belowCardMinimum && <Notice tone="warn">{L(`银行卡实付金额最低 ${usd(STRIPE_MIN_MINOR)}。`, `Card payments must charge at least ${usd(STRIPE_MIN_MINOR)}.`)}</Notice>}
              {payWith === 'STRIPE' && <p className="ol-muted" style={{ marginTop: 8 }}>{cardRate
                ? L(`银行卡付款需另付通道费（${feeRateText(cardRate)}，用于支付银行卡网络与 Stripe 的手续费），到账金额不变；USDT 付款无通道费。将跳转到 Stripe 安全收银台付款，付款后自动返回本页。`,
                  `Card payments add a processing fee (${feeRateText(cardRate)}, covering card network and Stripe fees); the credited amount is unchanged. USDT has no fee. You will pay on Stripe's secure checkout and return here afterwards.`)
                : L('将跳转到 Stripe 安全收银台用银行卡付款，付款后自动返回本页。', 'You will pay by card on Stripe\'s secure checkout and return here afterwards.')}</p>}
              {selectedMinor !== null && conversion?.points === null && <Notice tone="warn">{L('所选金额暂时无法充值。', 'This amount cannot be topped up right now.')}</Notice>}
              <div className="ol-amt-foot">
                {conversion?.points != null && selectedMinor !== null
                  ? quote
                    ? <dl className="ol-amt-sum" aria-label={L(`到账 ${usd(conversion.points)} · 通道费 ${usd(quote.feeMinor)} · 实付 ${usd(quote.chargedMinor)}`, `Credited ${usd(conversion.points)} · Card fee ${usd(quote.feeMinor)} · You pay ${usd(quote.chargedMinor)}`)}>
                      <div><dt>{L('到账', 'Credited')}</dt><dd>{usd(conversion.points)}</dd></div>
                      <div><dt>{L('通道费', 'Card fee')}</dt><dd>{usd(quote.feeMinor)}</dd></div>
                      <div><dt>{L('实付', 'You pay')}</dt><dd>{usd(quote.chargedMinor)}</dd></div>
                      <div><dt>{L('充值后余额', 'Balance after')}</dt><dd>{usd(balancePoints + conversion.points)}</dd></div>
                    </dl>
                    : <dl className="ol-amt-sum">
                      <div><dt>{L('需付款', 'You pay')}</dt><dd>{formatRechargeAmount(selectedMinor, rules!, LOCALE)}</dd></div>
                      <div><dt>{L('到账', 'Credited')}</dt><dd>{usd(conversion.points)}</dd></div>
                      <div><dt>{L('充值后余额', 'Balance after')}</dt><dd>{usd(balancePoints + conversion.points)}</dd></div>
                    </dl>
                  : <span className="ol-amt-hint">{L('选一个金额，或在上面输入其他金额。', 'Pick an amount, or type another one above.')}</span>}
                <Button disabled={!canSubmit} onClick={() => void submit()}>{creating ? L('正在创建订单…', 'Creating order…') : <>{L('继续支付', 'Continue to payment')} <ArrowRight size={15} aria-hidden="true" /></>}</Button>
              </div>
              {createError && <div style={{ marginTop: 12 }}><ErrorBox error={createError} onRetry={() => void submit()} /></div>}
            </>}
    </Panel>
  </>;
}
