import { useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { formatRechargeAmount } from '@linepool/contracts';
import { AmountPicker } from './AmountPicker';
import type { OwnlineRechargeOrder } from '@linepool/contracts/ownline';
import { answerLost, api, OwnlineApiError } from '../api';
import { Button, ErrorBox, Loading, Modal, Notice, useLoad } from '../ui';
import { LOCALE, L } from '../i18n';
import { usd } from '../money';
import { CryptoPayment, hasOwnPaymentPage } from './CryptoPayment';
import { forgetRecharge, readLastRechargeId, rememberRecharge } from './recharge-session';

const FINAL_FAILED: Partial<Record<OwnlineRechargeOrder['status'], true>> = {
  FAILED: true, EXPIRED: true, CANCELLED: true, REFUNDING: true, REFUNDED: true,
};

/** Checkout top-up and status tracking continue independently of the number hold. */
export function QuickTopUp({ shortfall, onClose, onCredited }: { shortfall: number; onClose: () => void; onCredited: () => void }) {
  const overview = useLoad(signal => api.rechargeOverview(signal));
  const rules = overview.data?.enabled && overview.data.rules?.enabled ? overview.data.rules : null;
  const ownPage = overview.data?.ownPaymentPage === true;
  const [selected, setSelected] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<unknown>();
  const [savedId] = useState(readLastRechargeId);
  const saved = useLoad(async signal => {
    if (!savedId) return null;
    try { return await api.rechargeOrder(savedId, signal); }
    catch (failure) {
      if (!(failure instanceof OwnlineApiError) || failure.code !== 'RECHARGE_ORDER_NOT_FOUND') throw failure;
      forgetRecharge(savedId);
      return null;
    }
  });
  const [changedOrder, setOrder] = useState<OwnlineRechargeOrder | null>();
  const order = changedOrder === undefined ? saved.data : changedOrder;
  const attempt = useRef<{ amountMinor: number; idempotencyKey: string } | null>(null);
  const creditedId = order?.creditedAt ? order.id : null;
  const creditedRef = useRef(onCredited);
  creditedRef.current = onCredited;
  useEffect(() => {
    if (!creditedId) return;
    forgetRecharge(creditedId);
    creditedRef.current();
  }, [creditedId]);

  // Preselect the smallest preset that covers the shortfall; otherwise the shortfall rounded up to whole dollars.
  const [preset, setPreset] = useState<number | null>(null);
  useEffect(() => {
    if (!rules || preset !== null) return;
    const initial = rules.presetsMinor.find(amount => amount >= shortfall)
      ?? Math.min(rules.maximumMinor, Math.max(rules.minimumMinor, Math.ceil(shortfall / 100) * 100));
    setPreset(initial); setSelected(initial);
  }, [rules, preset, shortfall]);

  const restart = () => {
    if (order) forgetRecharge(order.id);
    setOrder(null);
    attempt.current = null;
  };

  const failed = Boolean(order && FINAL_FAILED[order.status]);
  const paid = order?.status === 'PAID' || order?.status === 'PAID_UNCREDITED' || order?.status === 'SUCCEEDED'
    || order?.providerState === 'paid_awaiting_callback';
  const externalOrderId = order && !creditedId && !failed && !hasOwnPaymentPage(order) ? order.id : null;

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
        setOrder(latest);
        if (latest.creditedAt) return;
      } catch { /* keep polling */ }
      if (active) timer = window.setTimeout(() => void check(), 3000);
    };
    timer = window.setTimeout(() => void check(), 3000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [externalOrderId]);

  const pay = async () => {
    if (!rules || selected === null || creating) return;
    // Open the tab inside the click so the browser doesn't block it; fill in the address once the order exists.
    const tab = ownPage ? null : window.open('', '_blank');
    let idempotencyKey = attempt.current?.amountMinor === selected ? attempt.current.idempotencyKey : null;
    if (!idempotencyKey) { idempotencyKey = crypto.randomUUID(); attempt.current = { amountMinor: selected, idempotencyKey }; }
    setCreating(true); setError(undefined);
    let answered = false;
    try {
      const created = await api.createRecharge({ amountMinor: selected, idempotencyKey });
      answered = true;
      rememberRecharge(created.id);
      setOrder(created);
      if (created.creditedAt || hasOwnPaymentPage(created) || !created.redirectUrl) { tab?.close(); return; }
      const url = created.redirectUrl.startsWith('/') ? `${created.redirectUrl}${created.redirectUrl.includes('?') ? '&' : '?'}popup=1` : created.redirectUrl;
      if (tab) { tab.opener = null; tab.location.href = url; } else window.open(url, '_blank');
    } catch (failure) {
      tab?.close();
      // Same rule as the balance page: only a lost response keeps the key for a replay.
      if (answered || !answerLost(failure)) attempt.current = null;
      setError(failure);
    } finally { setCreating(false); }
  };

  const title = L('充值余额', 'Top up balance');
  if (order?.creditedAt) return <Modal title={title} seal={L('到账', 'OK')} onClose={onClose}
    footer={<Button onClick={onClose}>{L('返回结账', 'Back to checkout')}</Button>}>
    <Notice tone="good">{L(`充值成功，已到账 ${usd(order.points)}。`, `Top-up complete: ${usd(order.points)} added.`)}</Notice>
  </Modal>;

  if (order && hasOwnPaymentPage(order)) return <Modal title={L('USDT 付款', 'Pay with USDT')} wide
    desc={L(`这笔充值到账 ${usd(order.points)}。`, `This top-up adds ${usd(order.points)}.`)} onClose={onClose}>
    <CryptoPayment order={order} onCredited={setOrder} onRestart={restart} />
  </Modal>;

  if (changedOrder === undefined && saved.data === undefined) return <Modal title={title} onClose={onClose}>
    {saved.error ? <ErrorBox error={saved.error} onRetry={saved.reload} /> : <Loading />}
  </Modal>;

  if (order) return <Modal title={title} onClose={onClose}>
    {failed ? <><Notice tone="bad">{L('这笔充值没有完成。', 'This top-up did not complete.')}</Notice><Button variant="ghost" onClick={restart}>{L('重新选择金额', 'Choose again')}</Button></>
      : paid ? <Loading label={L('已收到付款，正在入账…', 'Payment received — crediting your balance…')} />
        : order.redirectUrl ? <><Loading label={L('请完成付款，到账后这里会自动更新…', 'Finish paying — this updates automatically once it lands…')} />
          <p className="ol-muted"><a href={order.redirectUrl} target="_blank" rel="noreferrer">{L('打开付款页', 'Open payment page')}</a></p></>
          : <Loading label={L('正在核对充值订单…', 'Checking your recharge…')} />}
    <p className="ol-muted" style={{ marginTop: 10 }}>{L('订单号', 'Order no.')}: <span className="ol-mono">{order.orderNumber}</span></p>
  </Modal>;

  return <Modal title={title} desc={ownPage
    ? L('选好金额后，在这里用 USDT 付款。', 'Pick an amount and pay in USDT here.')
    : L('付款页会在新标签页打开。', 'Payment opens in a new tab.')} onClose={creating ? () => {} : onClose}
    footer={<Button disabled={!rules || selected === null || creating} onClick={() => void pay()}>
      {creating ? L('正在创建订单…', 'Creating order…') : <>{L('去付款', 'Pay')} {selected !== null && rules ? formatRechargeAmount(selected, rules, LOCALE) : ''} <ArrowRight size={15} aria-hidden="true" /></>}
    </Button>}>
    {shortfall > 0 && <p className="ol-muted">{L(`支付这笔订单还差 ${usd(shortfall)}。`, `You're ${usd(shortfall)} short for this order.`)}</p>}
    {overview.error && !overview.data ? <ErrorBox error={overview.error} onRetry={overview.reload} />
      : !overview.data ? <Loading />
        : !rules ? <Notice tone="info">{L('充值尚未开放，请稍后再试。', 'Recharge is not available yet. Please try again later.')}</Notice>
          : preset === null ? <Loading /> : <AmountPicker key={preset} rules={rules} value={selected} shortfall={shortfall} disabled={creating}
            onChange={amount => { setSelected(amount); attempt.current = null; }} />}
    {Boolean(error) && <ErrorBox error={error} onRetry={() => void pay()} />}
  </Modal>;
}
