import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Coins, CreditCard, RefreshCw, ShieldCheck, Sparkles, X } from 'lucide-react';
import { calculateRechargePoints, formatRechargeAmount, type CreateRechargeOrderInput } from '@linepool/contracts';
import { ownlineCardCharge, type OwnlineRechargeOrder, type OwnlineRechargeOverview, type OwnlineRechargePaymentMethod } from '@linepool/contracts/ownline';
import { Button, ErrorBox, Notice, formatTime, useLoad } from '../ui';
import { LOCALE, L } from '../i18n';
import { Empty, Panel, Pill } from '../console/kit';
import { freshestRechargeOrder, RECHARGE_STATUS } from './status';
import { usd } from '../money';
import { answerLost, OwnlineApiError } from '../api';
import { CryptoPayment, hasOwnPaymentPage } from './CryptoPayment';
import {
  clearRechargeAttempt, forgetLegacyRechargeId, forgetRecharge, readLegacyRechargeId, readRechargeAttempt, readRechargeOrder,
  rememberRecharge, saveRechargeAttempt, type RechargeAttempt,
} from './recharge-session';


/** Stripe's smallest USD charge (applies to the charged total, surcharge included). */
const STRIPE_MIN_MINOR = 50;
/** Smallest card credit when the API does not say (OWNLINE_STRIPE_MIN_CREDIT_USD default $10). */
const CARD_MIN_CREDIT_MINOR = 1000;
/** Smallest WeChat Pay credit when the API does not say (OWNLINE_STRIPE_WECHAT_MIN_CREDIT_USD default $5). */
const WECHAT_MIN_CREDIT_MINOR = 500;

export type RechargePanelProps = {
  /** Whether this buyer has a recharge area at all. New-order availability stays in the overview. */
  visible: boolean;
  /** The official store keeps a disabled notice; an agent shop hides the area when there is nothing to restore. */
  showUnavailable: boolean;
  userId: string;
  getOverview: (signal: AbortSignal) => Promise<OwnlineRechargeOverview>;
  createOrder: (input: Pick<CreateRechargeOrderInput, 'amountMinor' | 'idempotencyKey'> & { paymentMethod?: OwnlineRechargePaymentMethod }) => Promise<OwnlineRechargeOrder>;
  getOrder: (orderId: string) => Promise<OwnlineRechargeOrder>;
  refreshOrder: (orderId: string) => Promise<unknown>;
  /** Reload both the buyer's current balance and points history after a return check. */
  onBalanceRefresh: () => void | Promise<void>;
  /** Open first top-up bonus (launch campaign), shown on the qualifying amount and in the summary; the server grants it. */
  firstTopup?: { minPoints: number; bonusPoints: number } | null;
  /** Current buyer balance (in cents/points) so the confirmation receipt can preview the post-top-up balance. */
  currentBalance?: number;
};

/** Preferred starting amount on the recharge card; falls back to the first preset the rules offer. */
const DEFAULT_AMOUNT_MINOR = 3000;

/** "$30" for whole-dollar chips, "$12.50" otherwise. */
function chipLabel(amountMinor: number) {
  return amountMinor % 100 === 0 ? `$${(amountMinor / 100).toLocaleString('en-US')}` : usd(amountMinor);
}

/** Crisp Tether / USDT emblem for the USDT method tile. */
function UsdtMark() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 2L3 7v10l9 5 9-5V7l-9-5zm4.6 7.4h-3.3v1.6c2.2.1 3.8.6 3.8 1.2s-1.6 1.1-3.8 1.2v3.6h-2.6v-3.6c-2.2-.1-3.8-.6-3.8-1.2s1.6-1.1 3.8-1.2V9.4H7.4V7.6h9.2v1.8z" />
  </svg>;
}

/** Crisp WeChat Pay emblem for the WeChat Pay method tile. */
function WechatMark() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M9.5 3C5.36 3 2 5.8 2 9.25c0 1.97 1.1 3.73 2.82 4.88L4.1 16.4a.4.4 0 0 0 .56.48l2.58-1.3c.72.2 1.48.32 2.26.32.25 0 .5-.01.74-.04a5.54 5.54 0 0 1-.24-1.61c0-3.18 2.91-5.75 6.5-5.75.17 0 .34.01.51.02C16.58 5.38 13.38 3 9.5 3zm-2.3 5a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm4.6 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm4.7 1.75c-3.04 0-5.5 2.07-5.5 4.62 0 2.56 2.46 4.63 5.5 4.63.62 0 1.22-.09 1.78-.25l2.06 1.04a.35.35 0 0 0 .48-.41l-.56-1.82C21.14 16.72 22 15.61 22 14.37c0-2.55-2.46-4.62-5.5-4.62zm-1.85 3.85a.85.85 0 1 1 0-1.7.85.85 0 0 1 0 1.7zm3.7 0a.85.85 0 1 1 0-1.7.85.85 0 0 1 0 1.7z" />
  </svg>;
}

/** One payment-method tile (radio semantics). */
function MethodTile({ selected, disabled, onSelect, icon, iconKind, title, badge, badgeTone, sub }: {
  selected: boolean; disabled?: boolean; onSelect: () => void; icon: ReactNode; iconKind: 'usdt' | 'card' | 'wechat';
  title: string; badge?: string; badgeTone?: 'good' | 'mute'; sub: string;
}) {
  return <button type="button" role="radio" aria-checked={selected} className="ol-topup-method" disabled={disabled} onClick={onSelect}>
    <div className="ol-topup-method-head">
      <div className="ol-topup-method-id">
        <span className="ol-topup-icon" data-kind={iconKind} aria-hidden="true">{icon}</span>
        <strong>{title}</strong>
        {badge && <span className="ol-topup-badge" data-tone={badgeTone ?? 'mute'}>{badge}</span>}
      </div>
      {selected && <span className="ol-topup-check" aria-hidden="true"><Check size={12} strokeWidth={3.2} /></span>}
    </div>
    <small>{sub.split(' · ').map((part, index) => <Fragment key={part}>{index > 0 && ' · '}<span>{part}</span></Fragment>)}</small>
  </button>;
}

export function RechargePanel(props: RechargePanelProps) {
  if (!props.visible) return null;
  return <OfficialRechargePanel {...props} />;
}

/** A lost answer, or a rate limit whose handler may already have started, keeps the same idempotency key. */
function keepsAttempt(error: unknown) {
  return answerLost(error) || (error instanceof OwnlineApiError && error.status === 429);
}

function isTerminalUnpaid(order: OwnlineRechargeOrder) {
  return !order.creditedAt && !order.paidAt && order.providerState !== 'paid_awaiting_callback'
    && (order.status === 'FAILED' || order.status === 'EXPIRED' || order.status === 'CANCELLED');
}

function shouldForgetRechargeOrder(order: OwnlineRechargeOrder) {
  return Boolean(order.creditedAt) || order.status === 'REFUNDED' || isTerminalUnpaid(order);
}

function clearRechargeQueryParam() {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has('recharge')) return;
  url.searchParams.delete('recharge');
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

function OfficialRechargePanel({ showUnavailable, userId, getOverview, createOrder, getOrder, refreshOrder, onBalanceRefresh, firstTopup = null, currentBalance }: RechargePanelProps) {
  const overview = useLoad(getOverview);
  const rules = overview.data?.rules ?? null;
  const [selectedMinor, setSelectedMinor] = useState<number | null>(null);
  /** Null until the buyer picks: card (Stripe) is the default whenever offered, then WeChat Pay, otherwise USDT. */
  const [method, setMethod] = useState<OwnlineRechargePaymentMethod | null>(null);
  // Legacy Stripe card / WeChat Pay channels are permanently retired on OwnLine.
  const stripeAvailable = false;
  const wechatPayAvailable = false;
  const methodCount = 1 + (stripeAvailable ? 1 : 0) + (wechatPayAvailable ? 1 : 0);
  const payWith: OwnlineRechargePaymentMethod =
    method === 'WECHAT_PAY' && wechatPayAvailable ? 'WECHAT_PAY'
      : method === 'STRIPE' && stripeAvailable ? 'STRIPE'
        : method === 'USDT' ? 'USDT'
          : stripeAvailable ? 'STRIPE' : wechatPayAvailable ? 'WECHAT_PAY' : 'USDT';
  const isStripeMethod = payWith === 'STRIPE' || payWith === 'WECHAT_PAY';
  /** "其他" chip: a typed whole-dollar amount instead of a preset. */
  const [customMode, setCustomMode] = useState(false);
  const [customText, setCustomText] = useState('');
  /** Surcharge rate and minimum credit for the selected Stripe channel; the server computes authoritatively. */
  const cardRate = stripeAvailable ? overview.data?.stripeFee ?? null : null;
  const wechatRate = wechatPayAvailable ? overview.data?.wechatPayFee ?? overview.data?.stripeFee ?? null : null;
  const activeRate = payWith === 'WECHAT_PAY' ? wechatRate : payWith === 'STRIPE' ? cardRate : null;
  const cardMinMinor = Math.max(overview.data?.stripeMinMinor ?? CARD_MIN_CREDIT_MINOR, STRIPE_MIN_MINOR);
  const wechatMinMinor = Math.max(overview.data?.wechatPayMinMinor ?? WECHAT_MIN_CREDIT_MINOR, 1);
  const activeMinMinor = payWith === 'WECHAT_PAY' ? wechatMinMinor : cardMinMinor;
  const stripeQuote = (amountMinor: number | null) => isStripeMethod && activeRate && amountMinor !== null && amountMinor > 0
    ? ownlineCardCharge(amountMinor, activeRate) : null;
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<unknown>();
  const [attempt, setAttempt] = useState<RechargeAttempt | null>(() => {
    const pending = readRechargeAttempt(userId);
    const current = readRechargeOrder(userId);
    return pending && (!current || pending.savedAt > current.savedAt) ? pending : null;
  });
  const [restore] = useState(() => {
    const queryId = new URLSearchParams(window.location.search).get('recharge');
    if (queryId) return { id: queryId, legacy: false, fromQuery: true };
    const current = readRechargeOrder(userId);
    if (current) return { id: current.orderId, legacy: false, fromQuery: false };
    const legacy = readLegacyRechargeId();
    return legacy ? { id: legacy, legacy: true, fromQuery: false } : null;
  });
  const legacyRef = useRef(restore?.legacy ?? false);
  const fromQueryRef = useRef(restore?.fromQuery ?? false);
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
        if (shouldForgetRechargeOrder(latest)) {
          forgetRecharge(userId, latest.id);
          clearRechargeQueryParam();
        }
        // A cancelled/expired/failed order left over in localStorage from a prior visit should quietly clear instead of haunting the wallet page.
        if (!fromQueryRef.current && isTerminalUnpaid(latest)) {
          setReturnOrderId(null);
          setReturnOrder(null);
          setReturnVerified(false);
        } else {
          setReturnOrder(latest);
          setReturnVerified(true);
        }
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

  // Start on $30 (or the first preset) until the buyer picks something else; also after a finished top-up.
  useEffect(() => {
    if (!rules || selectedMinor !== null || customMode) return;
    setSelectedMinor(rules.presetsMinor.includes(DEFAULT_AMOUNT_MINOR) ? DEFAULT_AMOUNT_MINOR : rules.presetsMinor[0] ?? null);
  }, [rules, selectedMinor, customMode]);
  const customMin = rules ? Math.ceil(rules.minimumMinor / 100) : 1, customMax = rules ? Math.floor(rules.maximumMinor / 100) : 0;
  const customTyped = customText ? Number(customText) : null;
  const customOutOfRange = customMode && customTyped !== null && (customTyped < customMin || customTyped > customMax);
  const pickPreset = (amountMinor: number) => {
    setCustomMode(false); setCustomText('');
    setSelectedMinor(amountMinor);
    setCreateError(undefined);
  };
  const pickCustom = () => {
    setCustomMode(true);
    const dollars = customText ? Number(customText) : null;
    setSelectedMinor(dollars !== null && dollars >= customMin && dollars <= customMax ? dollars * 100 : null);
    setCreateError(undefined);
  };
  const typeCustom = (raw: string) => {
    const digits = raw.replace(/\D/g, '').replace(/^0+/, '').slice(0, String(customMax).length);
    setCustomText(digits);
    const dollars = digits ? Number(digits) : null;
    setSelectedMinor(dollars !== null && dollars >= customMin && dollars <= customMax ? dollars * 100 : null);
    setCreateError(undefined);
  };
  const pickMethod = (value: OwnlineRechargePaymentMethod) => { if (!creating) { setMethod(value); setCreateError(undefined); } };
  /** USDT due for a credit, in the rules' own currency digits ("30.00"). */
  const usdtAmount = (amountMinor: number) => rules ? (amountMinor / 10 ** rules.fractionDigits).toFixed(rules.fractionDigits) : String(amountMinor);

  const startAttempt = (amountMinor: number, paymentMethod: OwnlineRechargePaymentMethod) => {
    if (!globalThis.crypto?.randomUUID) {
      setCreateError(new Error(L('此浏览器无法安全创建充值请求，请更新浏览器后重试。', 'This browser cannot create a secure payment request. Update it and try again.')));
      return null;
    }
    const idempotencyKey = crypto.randomUUID();
    const pending = saveRechargeAttempt(userId, { amountMinor, idempotencyKey, ...(paymentMethod !== 'USDT' ? { paymentMethod } : {}) });
    setAttempt(pending);
    setCreateError(undefined);
    return pending;
  };

  const adoptCreated = (order: OwnlineRechargeOrder) => {
    legacyRef.current = false;
    fromQueryRef.current = true;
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
    if (isStripeMethod && (selectedMinor < activeMinMinor || (stripeQuote(selectedMinor)?.chargedMinor ?? selectedMinor) < STRIPE_MIN_MINOR)) return;
    const pending = startAttempt(selectedMinor, payWith);
    if (!pending) return;
    setCreating(true);
    let answered = false;
    try {
      const order = await createOrder({ amountMinor: selectedMinor, idempotencyKey: pending.idempotencyKey,
        ...(pending.paymentMethod ? { paymentMethod: pending.paymentMethod } : {}) });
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
        ...(attempt.paymentMethod ? { paymentMethod: attempt.paymentMethod } : {}) });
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
      if (shouldForgetRechargeOrder(latest)) {
        forgetRecharge(userId, latest.id);
        clearRechargeQueryParam();
      }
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
  const quote = stripeQuote(selectedMinor);
  const belowMethodMinimum = isStripeMethod && selectedMinor !== null
    && (selectedMinor < activeMinMinor || (quote?.chargedMinor ?? selectedMinor) < STRIPE_MIN_MINOR);
  const canSubmit = Boolean(overview.data?.enabled) && Boolean(rules?.enabled) && selectedMinor !== null
    && conversion?.points !== null && !creating && !attempt && !belowMethodMinimum;
  const bonusEligible = Boolean(firstTopup && firstTopup.bonusPoints > 0 && conversion?.points != null && conversion.points >= firstTopup.minPoints);
  /** The first-top-up tag sits on the smallest preset that qualifies for it. */
  const bonusTagMinor = firstTopup && firstTopup.bonusPoints > 0 && rules
    ? rules.presetsMinor.find(amount => { const points = calculateRechargePoints(amount, rules).points; return points !== null && points >= firstTopup.minPoints; }) ?? null
    : null;
  const returnHasCredit = !!returnOrder?.creditedAt;
  const returnUnpaidClosed = Boolean(returnOrder && isTerminalUnpaid(returnOrder));
  const returnPaid = Boolean(returnOrder && (returnHasCredit || returnOrder.paidAt || returnOrder.status === 'PAID'
    || returnOrder.status === 'PAID_UNCREDITED' || returnOrder.status === 'SUCCEEDED'
    || returnOrder.providerState === 'paid_awaiting_callback'));
  const returnRefunded = returnOrder?.status === 'REFUNDED' || returnOrder?.status === 'REFUNDING';
  const returnTerminal = Boolean(returnHasCredit || returnUnpaidClosed || returnOrder?.status === 'REFUNDED');
  const dismissReturn = () => {
    if (returnOrderId) forgetRecharge(userId, returnOrderId);
    if (returnOrder) forgetRecharge(userId, returnOrder.id);
    clearRechargeQueryParam();
    setReturnOrderId(null);
    setReturnOrder(null);
    setReturnError(undefined);
    setBalanceError(undefined);
    setReturnVerified(false);
  };
  const renderReturnAmount = (order: OwnlineRechargeOrder) => {
    const payAmt = order.cardFee ? usd(order.cardFee.chargedMinor) : formatRechargeAmount(order.amountMinor, order, LOCALE);
    const creditAmt = usd(order.points);
    if (returnHasCredit) return <>{L('实付', 'Paid')} {payAmt} · {L('已到账', 'Credited')} {creditAmt}</>;
    if (returnPaid) return <>{L('实付', 'Paid')} {payAmt} · {L('待到账', 'Pending credit')} {creditAmt}</>;
    if (returnUnpaidClosed) return <>{L('原应付', 'Was')} {payAmt} · {L('原计划到账', 'planned credit')} {creditAmt}</>;
    if (returnRefunded) return <>{L('原实付', 'Paid')} {payAmt} · {L('订单金额', 'Credit')} {creditAmt}</>;
    return <>{L('应付', 'Due')} {payAmt} · {L('预计到账', 'Est. credit')} {creditAmt}</>;
  };
  const returnDesc = returnUnpaidClosed
    ? L('这笔充值未完成，不会扣款；如需充值可在下方重新发起。', 'This top-up did not complete and you were not charged. You can start a new one below.')
    : returnHasCredit
      ? L('款项已入账，余额和明细已同步更新。', 'Funds have been added and your balance and history are up to date.')
      : returnOrder?.status === 'REFUNDED'
        ? L('这笔充值已退款，余额和明细会同步更新。', 'This top-up has been refunded.')
        : L('返回后可重新核对付款状态，余额和明细会同步刷新。', 'Check the payment status after returning; your balance and history will refresh.');
  const canDismissOnly = returnTerminal || (!returnLoading && !returnError && !returnOrder);
  const finishOwnPayment = (order: OwnlineRechargeOrder) => {
    forgetRecharge(userId, order.id);
    setPaying(null); setCredited(order);
    setReturnOrderId(order.id);
    setReturnOrder(current => current?.id === order.id ? freshestRechargeOrder(current, order) : order);
    setReturnVerified(true);
    setAttempt(null); setSelectedMinor(null); setCustomMode(false); setCustomText('');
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

  if (attempt) return <Panel className="ol-topup-panel" title={L('付款结果待确认', 'Payment result pending')}
    desc={L('上次创建订单的请求没有收到结果。重试同一请求是安全的；放弃可能留下一笔未完成的订单。', 'The last create request did not return a result. Retrying the same request is safe; discarding it may leave an unfinished order behind.')}>
    <Notice tone="warn">{L(`上次创建 ${usd(attempt.amountMinor)} USD 的付款请求没有收到结果。`, `The last ${usd(attempt.amountMinor)} USD payment request did not return a result.`)}</Notice>
    {Boolean(createError) && <div style={{ marginTop: 12 }}><ErrorBox error={createError} /></div>}
    <div className="ol-row" style={{ flexWrap: 'wrap', marginTop: 12 }}>
      <Button variant="ghost" disabled={creating} onClick={discardAttempt}>{L('放弃这次请求', 'Discard this request')}</Button>
      <Button disabled={creating} onClick={() => void retryAttempt()}>{creating ? L('正在查询…', 'Checking…') : L('查询上次请求', 'Check previous request')}</Button>
    </div>
  </Panel>;

  if (ownPayment) return <Panel className="ol-topup-panel" title={L('在线订单付款', 'Online Order Payment')}
    desc={L(`订单结算 ${formatRechargeAmount(ownPayment.amountMinor, ownPayment, LOCALE)}，确认入账 ${usd(ownPayment.points)} USD。请按下方指引完成付款。`, `Order settlement ${formatRechargeAmount(ownPayment.amountMinor, ownPayment, LOCALE)} (${usd(ownPayment.points)} USD). Follow the instructions below to complete payment.`)}
    action={<Button size="sm" variant="ghost" onClick={restartOwnPayment}>{L('换个金额', 'Change amount')}</Button>}>
    <CryptoPayment key={ownPayment.id} order={ownPayment} onCredited={finishOwnPayment} onRestart={restartOwnPayment} />
  </Panel>;

  return <>
    {credited && <Notice tone="good">{L(`付款成功，已确认入账 ${usd(credited.points)} USD。`, `Payment complete: ${usd(credited.points)} USD confirmed.`)}</Notice>}
    {returnOrderId && !credited && <Panel className="ol-topup-panel ol-result-panel" title={L('付款结果', 'Payment result')} desc={returnDesc}
      action={<div className="ol-result-acts">
        {!canDismissOnly && <button type="button" className="ob-ghost-pill" disabled={returnLoading} onClick={() => void onManualRefresh()}>
          <RefreshCw size={14} aria-hidden="true" /><span>{L('刷新状态', 'Refresh status')}</span>
        </button>}
        {(canDismissOnly || Boolean(returnError)) && <button type="button" className="ob-ghost-pill" onClick={dismissReturn}>
          <X size={14} aria-hidden="true" /><span>{L('关闭', 'Dismiss')}</span>
        </button>}
      </div>}>
      {returnLoading && !returnOrder ? <p role="status" className="ol-muted">{L('正在核对付款订单…', 'Checking your payment order…')}</p>
        : returnError && !returnOrder ? <ErrorBox error={returnError} onRetry={() => void onManualRefresh()} />
          : returnOrder ? <div className="ol-result">
            <div className="ol-result-top">
              <div className="ol-result-id">
                <Pill tone={RECHARGE_STATUS[returnOrder.status].tone}>{RECHARGE_STATUS[returnOrder.status].label}</Pill>
                <span className="ol-muted">{L('订单号', 'Order no.')}: <span className="ol-mono">{returnOrder.orderNumber}</span></span>
              </div>
              <div className={`ol-num ol-result-amt${returnUnpaidClosed ? ' is-muted' : ''}`}>{renderReturnAmount(returnOrder)}</div>
            </div>
            {returnHasCredit ? <Notice tone="good">{L('付款已确认入账。', 'Your payment has been settled.')}</Notice>
              : returnOrder.status === 'PAID_UNCREDITED' ? <Notice tone="warn">{L('付款已确认，订单仍在入账处理中。稍后刷新状态；如仍未入账，请联系支持 support@getownline.com。', 'Payment is confirmed and still settling. Refresh later or email support@getownline.com.')}</Notice>
                : returnOrder.status === 'PAID' || returnOrder.status === 'SUCCEEDED' ? <Notice tone="info">{L('付款已确认，正在同步账单。稍后可以再次刷新。', 'Payment confirmed and syncing billing. Refresh again in a moment.')}</Notice>
                  : returnOrder.paidAt || returnOrder.providerState === 'paid_awaiting_callback' ? <Notice tone="warn">{L('付款已收到，正在等待入账。稍后刷新状态。', 'Payment received and waiting to settle. Refresh again in a moment.')}</Notice>
                    : returnOrder.status === 'CANCELLED' ? <div className="ol-result-note" role="status">{L('这笔付款订单已取消，未发生扣款。', 'This payment order was cancelled and you were not charged.')}</div>
                      : returnOrder.status === 'EXPIRED' ? <div className="ol-result-note" role="status">{L('这笔付款订单已超时过期，未发生扣款。', 'This payment order expired and you were not charged.')}</div>
                        : returnOrder.status === 'FAILED' ? <Notice tone="bad">{L('这笔付款失败，未发生扣款。', 'This payment failed and you were not charged.')}</Notice>
                          : returnOrder.status === 'REFUNDING' ? <Notice tone="warn">{L('这笔订单正在退款处理中（通常 3–7 个工作日原路退回）。', 'A refund is in progress (typically 3–7 business days to original method).')}</Notice>
                            : returnOrder.status === 'REFUNDED' ? <Notice tone="info">{L('这笔订单已退款。', 'This order has been refunded.')}</Notice>
                    : <Notice tone="info">{L('付款状态尚未确认，可以稍后刷新。', 'Payment is not confirmed yet. You can refresh again later.')}</Notice>}
            <p className="ol-muted ol-result-meta">{L('创建时间', 'Created')}: {formatTime(returnOrder.createdAt)}{returnOrder.paidAt ? ` · ${L('付款时间', 'Paid')}: ${formatTime(returnOrder.paidAt)}` : ''}</p>
            {Boolean(balanceError) && <ErrorBox error={balanceError} />}
          </div> : <Empty icon={Coins} title={L('找不到这笔付款订单', 'Payment order not found')} />}
      {Boolean(returnError) && returnOrder && <div style={{ marginTop: 10 }}><ErrorBox error={returnError} onRetry={() => void onManualRefresh()} /></div>}
    </Panel>}
    <section className="ol-topup" aria-label={L('订阅与订单结算', 'Subscription payment & settlement')}>
      {overview.error && !overview.data ? <div className="ol-topup-card"><ErrorBox error={overview.error} onRetry={overview.reload} /></div>
        : !overview.data ? <div role="status" className="ol-topup-card ol-topup-loading">{L('正在读取可用支付方式…', 'Loading available payment channels…')}</div>
          : amountUnavailable ? <div className="ol-topup-card"><Notice tone="info">{L('在线支付通道正在维护；老客户与企业客户请发邮件至 support@getownline.com 申请人工 / 银行转账续费（周一至周日 09:00–21:00 UTC+8）。', 'Online checkout is temporarily under maintenance. Email support@getownline.com for manual / bank transfer renewal (Mon–Sun 09:00–21:00 UTC+8).')}</Notice></div>
            : <div className="ol-topup-grid">
              <div className="ol-topup-card ol-topup-config">
                <div className="ol-topup-step">
                  <div className="ol-topup-step-head">
                    <h3><span aria-hidden="true">01</span>{L('选择在线支付方式', 'Payment channel')}</h3>
                    <span className="ol-topup-cap">{L('美元（USD）结算 · 支持人工/银行转账续费', 'Settled in USD · Bank transfer renewal supported')}</span>
                  </div>
                  <div className="ol-topup-methods" data-single={methodCount === 1 || undefined} data-count={methodCount} role="radiogroup" aria-label={L('付款方式', 'Payment method')}>
                    <MethodTile selected={payWith === 'USDT'} disabled={creating} onSelect={() => pickMethod('USDT')}
                      icon={<UsdtMark />} iconKind="usdt" title={L('在线数字结算 (USDT TRC-20)', 'Digital Settlement (USDT TRC-20)')} badge={L('实时确认', 'Auto-confirm')} badgeTone="good"
                      sub={L('TRC20 通道 · 如需人工/银行转账续费请联系 support@getownline.com', 'TRC20 channel · Email support@getownline.com for manual bank transfer renewal')} />
                  </div>
                </div>

                <div className="ol-topup-sep" aria-hidden="true" />

                <div className="ol-topup-step">
                  <div className="ol-topup-step-head">
                    <h3><span aria-hidden="true">02</span>{L('套餐结算金额 (USD)', 'Plan settlement amount (USD)')}</h3>
                    {firstTopup && firstTopup.bonusPoints > 0 && <span className="ol-topup-promo">
                      <Sparkles size={12} aria-hidden="true" />
                      {L(`首单满 ${chipLabel(firstTopup.minPoints)} 赠 ${usd(firstTopup.bonusPoints)} 订阅抵扣`, `First order ${chipLabel(firstTopup.minPoints)}+ gets ${usd(firstTopup.bonusPoints)} credit`)}
                    </span>}
                  </div>
                  <div className="ol-topup-chips" role="group" aria-label={L('套餐结算金额', 'Settlement amount')}>
                    {rules!.presetsMinor.map(amount => <button key={amount} type="button" className="ol-topup-chip" aria-pressed={!customMode && selectedMinor === amount}
                      disabled={creating} onClick={() => pickPreset(amount)}>
                      {bonusTagMinor === amount && firstTopup && <small className="ol-topup-tag">{L(`+送 ${chipLabel(firstTopup.bonusPoints)}`, `+${chipLabel(firstTopup.bonusPoints)}`)}</small>}
                      <span>{chipLabel(amount)}</span>
                    </button>)}
                    <button type="button" className="ol-topup-chip ol-topup-chip-other" aria-pressed={customMode} aria-controls="ol-topup-custom" disabled={creating} onClick={pickCustom}>
                      <span>{L('自定义', 'Custom')}</span>
                    </button>
                  </div>
                  {customMode && <div className="ol-topup-custom" data-bad={customOutOfRange || undefined}>
                    <span className="ol-amt-box"><b aria-hidden="true">$</b>
                      <input id="ol-topup-custom" inputMode="numeric" pattern="[0-9]*" autoComplete="off" autoFocus disabled={creating} value={customText}
                        placeholder={L(`输入整数美元金额（${customMin}–${customMax.toLocaleString()}）`, `Whole dollars (${customMin}–${customMax.toLocaleString()})`)}
                        aria-label={L('其他金额', 'Other amount')} aria-invalid={customOutOfRange || undefined} aria-describedby={customOutOfRange ? 'ol-topup-custom-err' : undefined}
                        onChange={event => typeCustom(event.target.value)} />
                      <em aria-hidden="true">USD</em>
                    </span>
                    {customOutOfRange && <small id="ol-topup-custom-err" role="alert">{L(`请输入 ${customMin} 到 ${customMax.toLocaleString()} 之间的整数`, `Enter a whole amount between ${customMin} and ${customMax.toLocaleString()}`)}</small>}
                  </div>}
                  {selectedMinor !== null && conversion?.points === null && <p className="ol-topup-hint" role="status">{L('所选金额暂时无法发起结算。', 'This amount cannot be settled right now.')}</p>}
                </div>
              </div>

              <div className="ol-topup-card ol-topup-receipt">
                <div className="ol-topup-step-head">
                  <h3><span aria-hidden="true">03</span>{L('确认明细', 'Summary')}</h3>
                  <span className="ol-topup-pill">{L('在线安全支付 · USD', 'Secure Online Payment · USD')}</span>
                </div>

                <dl className="ol-topup-sum" aria-live="polite">
                  <div>
                    <dt>{L('本次结算金额', 'Order settlement')}</dt>
                    <dd>{conversion?.points != null ? `${usd(conversion.points)} USD` : '—'}</dd>
                  </div>
                  {bonusEligible && firstTopup && <div className="ol-topup-bonus-row">
                    <dt>{L('首单订阅抵扣', 'First-order credit')} <span className="ol-topup-badge" data-tone="good">{L('活动', 'Promo')}</span></dt>
                    <dd className="is-good">+ {usd(firstTopup.bonusPoints)}</dd>
                  </div>}
                </dl>

                <div className="ol-topup-perf">
                  <div className="ol-topup-total">
                    <span>{L('应付总额', 'Total due')}</span>
                    <strong>{selectedMinor === null || conversion?.points == null ? '—'
                      : <>{usdtAmount(selectedMinor)} <small>USD</small></>}</strong>
                  </div>
                  {currentBalance !== undefined && <div className="ol-topup-after">
                    <span>{L('结算后待用款项', 'Available after payment')}</span>
                    <b>{usd(currentBalance + (conversion?.points ?? 0) + (bonusEligible && firstTopup ? firstTopup.bonusPoints : 0))} USD</b>
                  </div>}
                </div>

                <div className="ol-topup-actions">
                  <button type="button" className="ol-topup-pay" disabled={!canSubmit} onClick={() => void submit()}>
                    <span>{creating ? L('正在创建订单…', 'Creating order…')
                      : selectedMinor === null ? L('选择金额', 'Pick an amount')
                        : L(`确认在线支付 ${usd(selectedMinor)} USD`, `Proceed to pay ${usd(selectedMinor)} USD`)}</span>
                    {canSubmit && !creating && <ArrowRight size={16} aria-hidden="true" />}
                  </button>
                  <p className="ol-topup-trust">
                    <ShieldCheck size={14} aria-hidden="true" />
                    <span>{L('在线安全支付处理 · 老客户或企业人工/银行转账续费请发邮件至 support@getownline.com（每日 09:00–21:00 UTC+8）', 'Secure online payment · For manual/bank transfer renewals email support@getownline.com (daily 09:00–21:00 UTC+8)')}</span>
                  </p>
                  {Boolean(createError) && <div className="ol-topup-err"><ErrorBox error={createError} onRetry={() => void submit()} /></div>}
                </div>
              </div>
            </div>}
    </section>
  </>;
}
