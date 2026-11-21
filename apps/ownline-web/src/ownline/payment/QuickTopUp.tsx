import { useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { formatRechargeAmount } from '@linepool/contracts';
import { AmountPicker } from './AmountPicker';
import type { OwnlineRechargeOrder } from '@linepool/contracts/ownline';
import { api, OwnlineApiError } from '../api';
import { Button, ErrorBox, Loading, Modal, Notice, useLoad } from '../ui';
import { LOCALE, L } from '../i18n';
import { usd } from '../money';
import { CryptoPayment, hasOwnPaymentPage } from './CryptoPayment';

const FINAL_FAILED = new Set(['FAILED', 'EXPIRED', 'CANCELLED']);

/**
 * Top-up dialog opened from checkout. Payment opens in a new tab so the checkout page — and its 10-minute
 * number hold — stays put; this dialog polls the recharge order and calls onCredited once the balance lands.
 */
export function QuickTopUp({ shortfall, onClose, onCredited }: { shortfall: number; onClose: () => void; onCredited: () => void }) {
  const overview = useLoad(signal => api.rechargeOverview(signal));
  const rules = overview.data?.enabled && overview.data.rules?.enabled ? overview.data.rules : null;
  const ownPage = overview.data?.ownPaymentPage === true;
  const [selected, setSelected] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<unknown>();
  const [order, setOrder] = useState<OwnlineRechargeOrder | null>(null);
  const attempt = useRef<{ amountMinor: number; idempotencyKey: string } | null>(null);
  const credited = Boolean(order?.creditedAt);
  const creditedRef = useRef(onCredited);
  creditedRef.current = onCredited;

  // Preselect the smallest preset that covers the shortfall; otherwise the shortfall rounded up to whole dollars.
  const [preset, setPreset] = useState<number | null>(null);
  useEffect(() => {
    if (!rules || preset !== null) return;
    const initial = rules.presetsMinor.find(amount => amount >= shortfall)
      ?? Math.min(rules.maximumMinor, Math.max(rules.minimumMinor, Math.ceil(shortfall / 100) * 100));
    setPreset(initial); setSelected(initial);
  }, [rules, preset, shortfall]);

  // Poll the order while the payment tab is open.
  useEffect(() => {
    if (!order || credited || FINAL_FAILED.has(order.status) || hasOwnPaymentPage(order)) return;
    let active = true;
    let timer: number | undefined;
    // One check at a time: the next starts 3 s after the previous finished, so slow gateway checks never pile up.
    const check = async () => {
      try {
        await api.refreshRechargeOrder(order.id).catch(() => undefined);
        const latest = await api.rechargeOrder(order.id);
        if (!active) return;
        setOrder(latest);
        if (latest.creditedAt) creditedRef.current();
      } catch { /* keep polling */ }
      if (active) timer = window.setTimeout(() => void check(), 3000);
    };
    timer = window.setTimeout(() => void check(), 3000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [order, credited]);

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
      if (hasOwnPaymentPage(created)) { tab?.close(); setOrder(created); return; }
      if (!created.redirectUrl) throw new Error(L('暂时无法打开支付页面，请重试。', 'The payment page is unavailable. Please try again.'));
      const url = created.redirectUrl.startsWith('/') ? `${created.redirectUrl}${created.redirectUrl.includes('?') ? '&' : '?'}popup=1` : created.redirectUrl;
      if (tab) { tab.opener = null; tab.location.href = url; } else window.open(url, '_blank');
      setOrder(created);
    } catch (failure) {
      tab?.close();
      // Same rule as the balance page: only a lost response keeps the key for a replay.
      if (answered || failure instanceof OwnlineApiError) attempt.current = null;
      setError(failure);
    } finally { setCreating(false); }
  };

  const title = L('充值余额', 'Top up balance');
  if (credited) return <Modal title={title} seal={L('到账', 'OK')} onClose={onClose}
    footer={<Button onClick={onClose}>{L('回去支付', 'Back to payment')}</Button>}>
    <Notice tone="good">{L(`已到账 ${usd(order!.points)}，号码仍为你保留，现在可以支付了。`, `${usd(order!.points)} added. Your number is still held — you can pay now.`)}</Notice>
  </Modal>;

  if (order && hasOwnPaymentPage(order)) return <Modal title={L('USDT 付款', 'Pay with USDT')} wide
    desc={L(`还差 ${usd(shortfall)}，这笔充值到账 ${usd(order.points)}。号码继续为你保留。`, `You're short by ${usd(shortfall)}; this top-up adds ${usd(order.points)}. Your number stays held.`)} onClose={onClose}>
    <CryptoPayment order={order} onCredited={latest => { setOrder(latest); creditedRef.current(); }} onRestart={() => { setOrder(null); attempt.current = null; }} />
  </Modal>;

  return <Modal title={title} desc={ownPage
    ? L(`还差 ${usd(shortfall)}。选好金额后，在这里用 USDT 付款，号码继续为你保留。`, `You're short by ${usd(shortfall)}. Pick an amount and pay in USDT right here; your number stays held.`)
    : L(`还差 ${usd(shortfall)}。付款页会在新标签页打开，号码继续为你保留。`, `You're short by ${usd(shortfall)}. Payment opens in a new tab; your number stays held.`)} onClose={onClose}
    footer={order ? undefined : <Button disabled={!rules || selected === null || creating} onClick={() => void pay()}>
      {creating ? L('正在创建订单…', 'Creating order…') : <>{L('去付款', 'Pay')} {selected !== null && rules ? formatRechargeAmount(selected, rules, LOCALE) : ''} <ArrowRight size={15} aria-hidden="true" /></>}
    </Button>}>
    {overview.error && !overview.data ? <ErrorBox error={overview.error} onRetry={overview.reload} />
      : !overview.data ? <Loading />
        : !rules ? <Notice tone="info">{L('充值尚未开放，请稍后再试。', 'Recharge is not available yet. Please try again later.')}</Notice>
          : order ? FINAL_FAILED.has(order.status)
            ? <><Notice tone="bad">{L('这笔充值没有完成。', 'This top-up did not complete.')}</Notice><Button variant="ghost" onClick={() => { setOrder(null); attempt.current = null; }}>{L('重新选择金额', 'Choose again')}</Button></>
            : <><Loading label={L('请在新打开的页面完成付款，到账后这里会自动更新…', 'Finish paying in the new tab — this updates automatically once it lands…')} />
              <p className="ol-muted">{L('没看到付款页？', 'No payment tab?')} <a href={order.redirectUrl ?? '#'} target="_blank" rel="noreferrer">{L('点这里打开', 'Open it here')}</a></p></>
            : preset === null ? <Loading /> : <AmountPicker key={preset} rules={rules} value={selected} shortfall={shortfall} disabled={creating}
              onChange={amount => { setSelected(amount); attempt.current = null; }} />}
    {Boolean(error) && <ErrorBox error={error} onRetry={() => void pay()} />}
  </Modal>;
}
