import { useEffect, useRef, useState } from 'react';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { formatRechargeAmount } from '@linepool/contracts';
import { ownlineCardCharge, type OwnlineCardFeeRate, type OwnlineRechargeOrder, type OwnlineRechargePaymentMethod } from '@linepool/contracts/ownline';
import { AmountPicker } from './AmountPicker';
import { answerLost, api, OwnlineApiError } from '../api';
import { Button, ErrorBox, Loading, Modal, Notice, useLoad } from '../ui';
import { Segmented } from '../console/kit';
import { LOCALE, L } from '../i18n';
import { usd } from '../money';
import { CryptoPayment, hasOwnPaymentPage } from './CryptoPayment';
import { freshestRechargeOrder } from './status';
import {
  clearRechargeAttempt, forgetLegacyRechargeId, forgetRecharge, readLegacyRechargeId, readRechargeAttempt, readRechargeOrder,
  rememberRecharge, saveRechargeAttempt, type RechargeAttempt,
} from './recharge-session';

const STRIPE_MIN_MINOR = 50;
const CARD_MIN_CREDIT_MINOR = 1000;
const WECHAT_MIN_CREDIT_MINOR = 500;

function feeRateText(rate: OwnlineCardFeeRate) {
  const percent = `${(rate.percentBps / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
  return rate.fixedMinor > 0 ? `${percent} + ${usd(rate.fixedMinor)}` : percent;
}

const FINAL_FAILED: Partial<Record<OwnlineRechargeOrder['status'], true>> = {
  FAILED: true, EXPIRED: true, CANCELLED: true, REFUNDING: true, REFUNDED: true,
};

/** A lost answer, or a rate limit whose handler may already have started, keeps the same idempotency key. */
function keepsAttempt(error: unknown) {
  return answerLost(error) || (error instanceof OwnlineApiError && error.status === 429);
}

/** Checkout top-up and status tracking continue independently of the number hold. */
export function QuickTopUp({ userId, shortfall, onClose, onCredited }: {
  userId: string; shortfall: number; onClose: () => void; onCredited: () => void;
}) {
  const overview = useLoad(signal => api.rechargeOverview(signal));
  const rules = overview.data?.enabled && overview.data.rules?.enabled ? overview.data.rules : null;
  const stripeAvailable = overview.data?.stripeAvailable === true;
  const wechatPayAvailable = overview.data?.wechatPayAvailable === true;
  const [method, setMethod] = useState<OwnlineRechargePaymentMethod>('USDT');
  const payWith: OwnlineRechargePaymentMethod =
    method === 'WECHAT_PAY' && wechatPayAvailable ? 'WECHAT_PAY'
      : method === 'STRIPE' && stripeAvailable ? 'STRIPE'
        : 'USDT';
  const isStripeMethod = payWith === 'STRIPE' || payWith === 'WECHAT_PAY';
  const ownPage = payWith === 'USDT' && overview.data?.ownPaymentPage === true;
  const cardRate = stripeAvailable ? overview.data?.stripeFee ?? null : null;
  const wechatRate = wechatPayAvailable ? overview.data?.wechatPayFee ?? overview.data?.stripeFee ?? null : null;
  const activeRate = payWith === 'WECHAT_PAY' ? wechatRate : payWith === 'STRIPE' ? cardRate : null;
  const cardMinMinor = Math.max(overview.data?.stripeMinMinor ?? CARD_MIN_CREDIT_MINOR, STRIPE_MIN_MINOR);
  const wechatMinMinor = Math.max(overview.data?.wechatPayMinMinor ?? WECHAT_MIN_CREDIT_MINOR, STRIPE_MIN_MINOR);
  const activeMinMinor = payWith === 'WECHAT_PAY' ? wechatMinMinor : cardMinMinor;
  const [selected, setSelected] = useState<number | null>(null);
  const quote = isStripeMethod && activeRate && selected !== null && selected > 0
    ? ownlineCardCharge(selected, activeRate) : null;
  const belowMethodMinimum = isStripeMethod && selected !== null
    && (selected < activeMinMinor || (quote?.chargedMinor ?? selected) < STRIPE_MIN_MINOR);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved] = useState(() => {
    const current = readRechargeOrder(userId);
    if (current) return { id: current.orderId, legacy: false };
    const legacy = readLegacyRechargeId();
    return legacy ? { id: legacy, legacy: true } : null;
  });
  const [attempt, setAttempt] = useState<RechargeAttempt | null>(() => {
    const pending = readRechargeAttempt(userId);
    const current = readRechargeOrder(userId);
    return pending && (!current || pending.savedAt > current.savedAt) ? pending : null;
  });
  const activeSavedId = attempt ? null : saved?.id ?? null;
  const loadedSaved = useLoad(async signal => {
    if (!activeSavedId || !saved) return null;
    try {
      const existing = await api.rechargeOrder(activeSavedId, signal);
      // The server scoped this read to the signed-in buyer; only now may the legacy slot be adopted.
      if (saved.legacy) {
        rememberRecharge(userId, existing.id, 0);
        forgetLegacyRechargeId(activeSavedId);
      }
      return existing;
    } catch (failure) {
      if (!(failure instanceof OwnlineApiError) || failure.code !== 'RECHARGE_ORDER_NOT_FOUND') throw failure;
      if (saved.legacy) forgetLegacyRechargeId(activeSavedId);
      else forgetRecharge(userId, activeSavedId);
      return null;
    }
  }, [activeSavedId, userId]);
  const [changedOrder, setOrder] = useState<OwnlineRechargeOrder | null>();
  const order = changedOrder === undefined ? (attempt ? null : loadedSaved.data) : changedOrder;
  const [querying, setQuerying] = useState(false);
  const [queryError, setQueryError] = useState<unknown>();
  const queryingRef = useRef(false);
  const queryGeneration = useRef(0);
  const mounted = useRef(true);
  const creditedId = order?.creditedAt ? order.id : null;
  const creditedRef = useRef(onCredited);
  creditedRef.current = onCredited;

  useEffect(() => () => { mounted.current = false; queryGeneration.current += 1; }, []);
  useEffect(() => {
    if (!creditedId) return;
    forgetRecharge(userId, creditedId);
    creditedRef.current();
  }, [creditedId, userId]);
  // A saved order at or after an attempt's timestamp means that request was already answered.
  useEffect(() => {
    if (attempt) return;
    if (readRechargeAttempt(userId)) clearRechargeAttempt(userId);
  }, [attempt, userId]);

  // Preselect the smallest preset that covers the shortfall; otherwise the shortfall rounded up to whole dollars.
  const [preset, setPreset] = useState<number | null>(null);
  useEffect(() => {
    if (!rules || preset !== null) return;
    const initial = rules.presetsMinor.find(amount => amount >= shortfall)
      ?? Math.min(rules.maximumMinor, Math.max(rules.minimumMinor, Math.ceil(shortfall / 100) * 100));
    setPreset(initial); setSelected(initial);
  }, [rules, preset, shortfall]);

  const switchMethod = (next: OwnlineRechargePaymentMethod) => {
    if (creating) return;
    setMethod(next);
    setError(undefined);
    const nextMin = next === 'WECHAT_PAY' ? wechatMinMinor : next === 'STRIPE' ? cardMinMinor : null;
    if (nextMin !== null && rules && (selected === null || selected < nextMin)) {
      const target = Math.max(shortfall, nextMin);
      const bumped = rules.presetsMinor.find(amount => amount >= target)
        ?? Math.min(rules.maximumMinor, Math.max(nextMin, Math.ceil(target / 100) * 100));
      setSelected(bumped);
    }
  };

  const adoptCreated = (created: OwnlineRechargeOrder, tab: Window | null) => {
    queryGeneration.current += 1;
    rememberRecharge(userId, created.id);
    clearRechargeAttempt(userId);
    setAttempt(null);
    setOrder(created);
    if (created.creditedAt || hasOwnPaymentPage(created) || !created.redirectUrl) { tab?.close(); return; }
    const url = created.redirectUrl.startsWith('/') ? `${created.redirectUrl}${created.redirectUrl.includes('?') ? '&' : '?'}popup=1` : created.redirectUrl;
    if (tab) { tab.opener = null; tab.location.href = url; } else window.open(url, '_blank');
  };

  const pay = async () => {
    if (!rules || selected === null || creating || attempt || belowMethodMinimum) return;
    if (!globalThis.crypto?.randomUUID) {
      setError(new Error(L('此浏览器无法安全创建充值请求，请更新浏览器后重试。', 'This browser cannot create a secure payment request. Update it and try again.')));
      return;
    }
    // Open the tab inside the click so the browser doesn't block it; fill in the address once the order exists.
    const tab = ownPage ? null : window.open('', '_blank');
    const idempotencyKey = crypto.randomUUID();
    const paymentMethod = payWith !== 'USDT' ? payWith : undefined;
    const pending = saveRechargeAttempt(userId, { amountMinor: selected, idempotencyKey, paymentMethod });
    queryGeneration.current += 1;
    setAttempt(pending);
    setOrder(null);
    setCreating(true); setError(undefined); setQueryError(undefined);
    let answered = false;
    try {
      const created = await api.createRecharge({ amountMinor: selected, idempotencyKey, ...(paymentMethod ? { paymentMethod } : {}) });
      answered = true;
      adoptCreated(created, tab);
    } catch (failure) {
      tab?.close();
      // A lost or rate-limited answer keeps the key so a retry replays the order the server may already have opened.
      if (answered || !keepsAttempt(failure)) { clearRechargeAttempt(userId); setAttempt(null); }
      setError(failure);
    } finally { setCreating(false); }
  };

  const retryAttempt = async () => {
    if (!attempt || creating) return;
    const retryOwnPage = !attempt.paymentMethod && overview.data?.ownPaymentPage === true;
    const tab = retryOwnPage ? null : window.open('', '_blank');
    setCreating(true); setError(undefined); setQueryError(undefined);
    try {
      const created = await api.createRecharge({
        amountMinor: attempt.amountMinor,
        idempotencyKey: attempt.idempotencyKey,
        ...(attempt.paymentMethod ? { paymentMethod: attempt.paymentMethod } : {}),
      });
      adoptCreated(created, tab);
    } catch (failure) {
      tab?.close();
      if (!keepsAttempt(failure)) { clearRechargeAttempt(userId); setAttempt(null); }
      setError(failure);
    } finally { setCreating(false); }
  };

  const discardAttempt = () => {
    if (creating) return;
    queryGeneration.current += 1;
    clearRechargeAttempt(userId);
    setAttempt(null);
    setError(undefined);
  };

  const restart = () => {
    queryGeneration.current += 1;
    if (order) forgetRecharge(userId, order.id);
    clearRechargeAttempt(userId);
    setAttempt(null);
    setOrder(null);
    setQueryError(undefined);
  };

  const cancelAndRestart = async () => {
    if (!order || cancelling) return;
    setCancelling(true); setQueryError(undefined);
    try {
      if (order.status === 'PENDING' || order.status === 'CHECKING') {
        await api.cancelRechargeOrder(order.id);
      }
      restart();
    } catch (failure) {
      if (failure instanceof OwnlineApiError && failure.code === 'RECHARGE_ALREADY_PAID') {
        await queryOrder(order.id);
        return;
      }
      setQueryError(failure);
    } finally {
      if (mounted.current) setCancelling(false);
    }
  };

  const failed = Boolean(order && FINAL_FAILED[order.status]);
  const paid = order?.status === 'PAID' || order?.status === 'PAID_UNCREDITED' || order?.status === 'SUCCEEDED'
    || Boolean(order?.paidAt) || order?.providerState === 'paid_awaiting_callback';
  const externalOrderId = order && !creditedId && (!failed || paid) && !hasOwnPaymentPage(order) ? order.id : null;

  const queryOrder = async (orderId: string) => {
    if (queryingRef.current) return;
    queryingRef.current = true;
    const generation = queryGeneration.current;
    setQuerying(true); setQueryError(undefined);
    try {
      await api.refreshRechargeOrder(orderId);
      const latest = await api.rechargeOrder(orderId);
      if (!mounted.current || generation !== queryGeneration.current) return;
      setOrder(current => current && current.id === latest.id ? freshestRechargeOrder(current, latest) : latest);
    } catch (failure) {
      if (mounted.current && generation === queryGeneration.current) setQueryError(failure);
    } finally {
      queryingRef.current = false;
      if (mounted.current) setQuerying(false);
    }
  };

  // Reopening checkout restores the same order and its polling.
  useEffect(() => {
    if (!externalOrderId) return;
    let active = true;
    let timer: number | undefined;
    // One check at a time: the next starts 3 s after the previous finished, so slow gateway checks never pile up.
    const check = async () => {
      try {
        await api.refreshRechargeOrder(externalOrderId).catch(() => undefined);
        const latest = await api.rechargeOrder(externalOrderId);
        if (!active) return;
        setOrder(current => current && current.id === latest.id ? freshestRechargeOrder(current, latest) : latest);
        if (latest.creditedAt) return;
      } catch { /* keep polling */ }
      if (active) timer = window.setTimeout(() => void check(), 3000);
    };
    timer = window.setTimeout(() => void check(), 3000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [externalOrderId]);

  const title = L('充值余额', 'Top up balance');
  const queryButton = (orderId: string, label: string) => <Button variant="ghost" disabled={querying || cancelling} onClick={() => void queryOrder(orderId)}>
    {querying ? L('正在查询…', 'Checking…') : <><RefreshCw size={14} aria-hidden="true" />{label}</>}
  </Button>;

  if (attempt) return <Modal title={title} onClose={creating ? () => {} : onClose}
    footer={<>
      <Button variant="ghost" disabled={creating} onClick={discardAttempt}>{L('放弃这次请求', 'Discard this request')}</Button>
      <Button disabled={creating} onClick={() => void retryAttempt()}>
        {creating ? L('正在查询…', 'Checking…') : L('查询上次请求', 'Check previous request')}
      </Button>
    </>}>
    <Notice tone="warn">{L(`上次创建 ${usd(attempt.amountMinor)} 的充值请求没有收到结果。重试同一请求是安全的；放弃可能留下一笔未完成的订单。`,
      `The last ${usd(attempt.amountMinor)} top-up request did not return a result. Retrying the same request is safe; discarding it may leave an unfinished order behind.`)}</Notice>
    {Boolean(error) && <ErrorBox error={error} />}
  </Modal>;

  if (order?.creditedAt) return <Modal title={title} seal={L('到账', 'OK')} onClose={onClose}
    footer={<Button onClick={onClose}>{L('返回结账', 'Back to checkout')}</Button>}>
    <Notice tone="good">{L(`充值成功，已到账 ${usd(order.points)}。`, `Top-up complete: ${usd(order.points)} added.`)}</Notice>
  </Modal>;

  if (order && hasOwnPaymentPage(order)) return <Modal title={L('USDT 付款', 'Pay with USDT')} wide
    desc={L(`这笔充值到账 ${usd(order.points)}。`, `This top-up adds ${usd(order.points)}.`)} onClose={onClose}>
    <CryptoPayment order={order} onCredited={latest => setOrder(current => current && current.id === latest.id ? freshestRechargeOrder(current, latest) : latest)} onRestart={restart} />
  </Modal>;

  if (changedOrder === undefined && loadedSaved.data === undefined) return <Modal title={title} onClose={onClose}>
    {loadedSaved.error ? <ErrorBox error={loadedSaved.error} onRetry={loadedSaved.reload} /> : <Loading />}
  </Modal>;

  if (order) return <Modal title={title} onClose={onClose}>
    {paid ? <Loading label={L('已收到付款，正在入账…', 'Payment received — crediting your balance…')} />
      : failed ? <>
        <Notice tone="bad">{L('这笔充值没有完成。', 'This top-up did not complete.')}</Notice>
        <p className="ol-muted">{L('晚到的付款仍可能确认并入账，可以随时查询最新状态。', 'A late payment can still be confirmed and credited; check the latest status any time.')}</p>
        {Boolean(queryError) && <ErrorBox error={queryError} />}
        <div className="ol-row" style={{ flexWrap: 'wrap' }}>{queryButton(order.id, L('查询状态', 'Check status'))}<Button variant="ghost" onClick={restart}>{L('重新选择金额', 'Choose again')}</Button></div>
      </>
        : !order.redirectUrl ? <>
          <Notice tone="warn">{L('订单已创建，但支付指引还没有生成。可以查询状态；如果一直没有生成，请返回结账或联系支持。', 'This top-up was created, but its payment instructions are not available yet. Check the status; if they still do not appear, go back to checkout or contact support.')}</Notice>
          {Boolean(queryError) && <ErrorBox error={queryError} />}
          <div className="ol-row" style={{ flexWrap: 'wrap' }}>{queryButton(order.id, L('查询状态', 'Check status'))}<Button variant="ghost" onClick={onClose}>{L('返回结账', 'Back to checkout')}</Button></div>
        </>
          : <>
            <Loading label={L('请在新标签页完成付款，到账后这里会自动更新…', 'Finish paying in the new tab — this updates automatically once it lands…')} />
            {order.cardFee && <p className="ol-muted" style={{ marginTop: 6 }}>
              {L(`实付 ${usd(order.cardFee.chargedMinor)}（含通道费 ${usd(order.cardFee.feeMinor)}） · 到账 ${usd(order.points)}`,
                `You pay ${usd(order.cardFee.chargedMinor)} (includes ${usd(order.cardFee.feeMinor)} processing fee) · Credited ${usd(order.points)}`)}
            </p>}
            {Boolean(queryError) && <ErrorBox error={queryError} />}
            <div className="ol-row" style={{ flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
              <a className="ol-btn ol-btn-primary" href={order.redirectUrl} target="_blank" rel="noreferrer">{L('打开付款页', 'Open payment page')}</a>
              {queryButton(order.id, L('刷新状态', 'Refresh status'))}
              <Button variant="ghost" disabled={cancelling || querying} onClick={() => void cancelAndRestart()}>
                {cancelling ? L('正在取消…', 'Cancelling…') : L('取消重选', 'Cancel & choose again')}
              </Button>
            </div>
          </>}
    <p className="ol-muted" style={{ marginTop: 10 }}>{L('订单号', 'Order no.')}: <span className="ol-mono">{order.orderNumber}</span></p>
  </Modal>;

  const payAmountLabel = quote ? usd(quote.chargedMinor)
    : selected !== null && rules ? formatRechargeAmount(selected, rules, LOCALE) : '';

  return <Modal title={title} desc={ownPage
    ? L('选好金额后，在这里用 USDT 付款。', 'Pick an amount and pay in USDT here.')
    : L('付款页会在新标签页打开，当前选号锁定保持不变。', 'Payment opens in a new tab while your held number stays locked here.')} onClose={creating ? () => {} : onClose}
    footer={<Button disabled={!rules || selected === null || creating || belowMethodMinimum} onClick={() => void pay()}>
      {creating ? L('正在创建订单…', 'Creating order…') : <>{L('去付款', 'Pay')} {payAmountLabel} <ArrowRight size={15} aria-hidden="true" /></>}
    </Button>}>
    {shortfall > 0 && <p className="ol-muted">{L(`支付这笔订单还差 ${usd(shortfall)}。`, `You're ${usd(shortfall)} short for this order.`)}</p>}
    {overview.error && !overview.data ? <ErrorBox error={overview.error} onRetry={overview.reload} />
      : !overview.data ? <Loading />
        : !rules ? <Notice tone="info">{L('充值尚未开放，请稍后再试。', 'Recharge is not available yet. Please try again later.')}</Notice>
          : preset === null ? <Loading /> : <>
            {(stripeAvailable || wechatPayAvailable) && <div className="ol-row" style={{ flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 12 }}>
              <span className="ol-amt-hint">{L('付款方式', 'Pay with')}</span>
              <Segmented label={L('付款方式', 'Payment method')} value={payWith} onChange={switchMethod}
                options={[
                  { value: 'USDT' as const, label: 'USDT' },
                  ...(stripeAvailable ? [{ value: 'STRIPE' as const, label: L('银行卡 (Visa/Master)', 'Card (Visa/Master)') }] : []),
                  ...(wechatPayAvailable ? [{ value: 'WECHAT_PAY' as const, label: L('微信支付', 'WeChat Pay') }] : []),
                ]} />
            </div>}
            <AmountPicker key={`${preset}-${payWith}`} rules={rules} value={selected} shortfall={shortfall} disabled={creating}
              onChange={amount => setSelected(amount)} />
            {belowMethodMinimum && <Notice tone="warn">{payWith === 'WECHAT_PAY'
              ? L(`微信支付最低充值 ${usd(wechatMinMinor)}。`, `WeChat Pay top-ups start at ${usd(wechatMinMinor)}.`)
              : L(`银行卡最低充值 ${usd(cardMinMinor)}。`, `Card top-ups start at ${usd(cardMinMinor)}.`)}</Notice>}
            {isStripeMethod && <p className="ol-muted" style={{ marginTop: 8 }}>
              {activeRate
                ? (payWith === 'WECHAT_PAY'
                  ? L(`微信支付需另付通道费（${feeRateText(activeRate)}），到账金额不变，剩余余额长期有效。`,
                    `WeChat Pay adds a processing fee (${feeRateText(activeRate)}); the credited amount is unchanged and unused balance never expires.`)
                  : L(`银行卡需另付通道费（${feeRateText(activeRate)}），到账金额不变，剩余余额长期有效。`,
                    `Card payments add a processing fee (${feeRateText(activeRate)}); the credited amount is unchanged and unused balance never expires.`))
                : L('将在新标签页打开 Stripe 安全收银台付款。', 'Stripe secure checkout opens in a new tab.')}
              {quote ? ` ${L(`到账 ${usd(quote.creditMinor)} · 通道费 ${usd(quote.feeMinor)} · 实付 ${usd(quote.chargedMinor)}`, `Credited ${usd(quote.creditMinor)} · Fee ${usd(quote.feeMinor)} · You pay ${usd(quote.chargedMinor)}`)}` : ''}
            </p>}
          </>}
    {Boolean(error) && <ErrorBox error={error} onRetry={() => void pay()} />}
  </Modal>;
}
