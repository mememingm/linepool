import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import { RefreshCw } from 'lucide-react';
import type { OwnlineRechargeOrder } from '@linepool/contracts/ownline';
import { api } from '../api';
import { Button, CopyButton, Countdown, ErrorBox, Loading, Notice } from '../ui';
import { L } from '../i18n';
import { usd } from '../money';
import { freshestRechargeOrder } from './status';
import { SupportLink } from '../SupportLink';
import './payment.css';

type Payment = NonNullable<OwnlineRechargeOrder['payment']>;
const FINAL_FAILED = new Set(['FAILED', 'EXPIRED', 'CANCELLED', 'REFUNDING', 'REFUNDED']);
const NETWORK_LABEL: Record<string, string> = { tron: 'TRON (TRC20)' };

/** True when OwnLine can show this order's payment itself instead of sending the buyer to the gateway page. */
export function hasOwnPaymentPage(order: OwnlineRechargeOrder): order is OwnlineRechargeOrder & { payment: Payment } {
  return Boolean(order.payment);
}

/** Address as a QR code drawn from the module grid (no injected markup). Wallet apps scan it to fill the address. */
function AddressQr({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) if (qr.isDark(row, col)) d += `M${col + 2} ${row + 2}h1v1h-1z`;
    }
    return { size: count + 4, path: d };
  }, [text]);
  return <svg className="ol-pay-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={L('收款地址二维码', 'Payment address QR code')} shapeRendering="crispEdges">
    <rect width={size} height={size} fill="#fff" /><path d={path} fill="#000" />
  </svg>;
}

/**
 * OwnLine's own USDT payment page for one recharge order: exact amount, address and QR, time left, and a live
 * status. It polls the order (and asks the server to re-check the gateway) until it is credited or fails.
 */
export function CryptoPayment({ order: initial, onCredited, onRestart }: {
  order: OwnlineRechargeOrder & { payment: Payment };
  onCredited: (order: OwnlineRechargeOrder) => void;
  onRestart: () => void;
}) {
  const [order, setOrder] = useState<OwnlineRechargeOrder>(initial);
  const orderRef = useRef<OwnlineRechargeOrder>(initial);
  const [expired, setExpired] = useState(() => Boolean(initial.payment.expiresAt && Date.parse(initial.payment.expiresAt) <= Date.now()));
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<unknown>(null);
  const [querying, setQuerying] = useState(false);
  const [queryError, setQueryError] = useState<unknown>(null);
  const queryingRef = useRef(false);
  const mounted = useRef(true);
  const callbacks = useRef(onCredited);
  callbacks.current = onCredited;
  const creditedKey = useRef<string | null>(null);
  const payment = order.payment ?? null;
  const credited = Boolean(order.creditedAt);
  const failed = FINAL_FAILED.has(order.status);
  // The gateway already saw the transfer (Epusdt reports it before the signed callback credits it): stop asking for it.
  const paid = order.status === 'PAID' || order.status === 'PAID_UNCREDITED' || order.status === 'SUCCEEDED'
    || Boolean(order.paidAt) || order.providerState === 'paid_awaiting_callback';

  useEffect(() => () => { mounted.current = false; }, []);

  /** Adopt a server snapshot without letting a slower poll overwrite a newer one. Credit always comes from the server. */
  const applyLatest = useCallback((latest: OwnlineRechargeOrder) => {
    const next = freshestRechargeOrder(orderRef.current, latest);
    if (next !== orderRef.current) {
      orderRef.current = next;
      setOrder(next);
    }
    if (next.creditedAt) {
      const key = `${next.id}:${next.creditedAt}`;
      if (creditedKey.current !== key) {
        creditedKey.current = key;
        callbacks.current(next);
      }
    }
    return next;
  }, []);

  // The balance page may fetch a newer snapshot while this cashier is open (return from the gateway, paid state).
  useEffect(() => {
    if (initial.id !== orderRef.current.id) {
      orderRef.current = initial;
      setOrder(initial);
      setQueryError(null);
      setExpired(Boolean(initial.payment.expiresAt && Date.parse(initial.payment.expiresAt) <= Date.now()));
      return;
    }
    applyLatest(initial);
  }, [initial, applyLatest]);

  // A refreshed snapshot may extend the payment window; expiry is re-read from each adopted order.
  useEffect(() => {
    const until = payment?.expiresAt;
    setExpired(Boolean(until && Date.parse(until) <= Date.now()));
  }, [payment?.expiresAt]);

  // One check at a time, 4 s apart; keep checking a little after expiry so a last-second transfer still shows.
  useEffect(() => {
    // A seen payment keeps checking even when the order is still expired/cancelled; only a plain terminal state stops.
    if (credited || (failed && !paid)) return;
    let active = true, timer: number | undefined;
    const check = async () => {
      try {
        await api.refreshRechargeOrder(orderRef.current.id).catch(() => undefined);
        const latest = await api.rechargeOrder(orderRef.current.id);
        if (!active) return;
        const next = applyLatest(latest);
        if (next.creditedAt) return;
      } catch { /* keep checking */ }
      if (active) timer = window.setTimeout(() => void check(), 4000);
    };
    timer = window.setTimeout(() => void check(), 4000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [order.id, credited, failed, paid, applyLatest]);

  /** A closed order may still be credited by a verified payment that arrives late, so keep a status path open. */
  const queryStatus = async () => {
    if (queryingRef.current) return;
    queryingRef.current = true;
    setQuerying(true); setQueryError(null);
    try {
      await api.refreshRechargeOrder(orderRef.current.id);
      const latest = await api.rechargeOrder(orderRef.current.id);
      if (mounted.current) applyLatest(latest);
    } catch (error) {
      if (mounted.current) setQueryError(error);
    } finally {
      queryingRef.current = false;
      if (mounted.current) setQuerying(false);
    }
  };

  /** Give up this top-up. A transfer that still arrives is credited by the server, so say so before confirming. */
  async function cancel() {
    if (cancelling || !window.confirm(L('取消这笔订单付款？取消后请不要再向这个地址转账；万一已经转了，系统确认后仍会自动入账。',
      'Cancel this payment order? Do not send to this address afterwards; if you already sent funds, they are still processed once confirmed.'))) return;
    setCancelling(true); setCancelError(null);
    try {
      const latest = await api.cancelRechargeOrder(orderRef.current.id);
      if (mounted.current) applyLatest(latest);
    } catch (error) { setCancelError(error); }
    finally { setCancelling(false); }
  }

  if (credited) return <Notice tone="good">{L(`付款已确认，${usd(order.points)} USD 已入账。`, `Payment confirmed: ${usd(order.points)} USD settled.`)}</Notice>;

  // A payment the gateway has already seen is not a failure, even while the order still says expired or cancelled.
  if (paid) return <div className="ol-pay">
    <Notice tone="good">{L('已收到付款，无需重复操作。确认完成后订单状态会自动更新。', 'Payment received; do not pay again. This page updates automatically once settled.')}</Notice>
    <div className="ol-pay-status">
      <Loading label={L('已收到付款，正在确认入账…', 'Payment received — confirming settlement…')} />
      <span className="ol-muted">{L('订单号', 'Order no.')} <span className="ol-mono">{order.orderNumber}</span></span>
    </div>
  </div>;

  if (failed || expired) return <div className="ol-pay">
    <Notice tone="bad">{order.status === 'CANCELLED'
      ? L('这笔订单已取消。如已付款，系统确认后仍会自动处理。', 'This payment order was cancelled. If funds were already sent, they will still be settled once confirmed.')
      : failed
      ? L('这笔付款没有完成。如已付款，请联系客服 support@getownline.com 并提供订单号。', 'This payment did not complete. If you already paid, email support@getownline.com with your order number.')
      : L('付款时限已到，请不要再向原地址转账；如需继续请重新发起订单。', 'Payment window expired. Do not transfer to the expired address; start a new order instead.')}</Notice>
    <p className="ol-muted">{L('晚到的付款仍可能确认并入账，可以随时查询最新状态。', 'A late payment can still be confirmed; check the latest status any time.')}</p>
    <p className="ol-muted">{L('订单号', 'Order no.')}: <span className="ol-mono">{order.orderNumber}</span></p>
    {Boolean(queryError) && <div style={{ marginTop: 10 }}><ErrorBox error={queryError} /></div>}
    <div className="ol-row" style={{ flexWrap: 'wrap', marginTop: 12 }}>
      <Button variant="ghost" disabled={querying} onClick={() => void queryStatus()}>
        {querying ? L('正在查询…', 'Checking…') : <><RefreshCw size={14} aria-hidden="true" />{L('查询状态', 'Check status')}</>}
      </Button>
      <Button onClick={onRestart}>{L('重新下单付款', 'Start a new payment')}</Button>
      <SupportLink className="ol-btn ol-btn-quiet ol-btn-sm" />
    </div>
  </div>;

  // The gateway may still be preparing the instruction; never leave the buyer with an empty spinner or a QR from an old snapshot.
  if (!payment) return <div className="ol-pay">
    <Notice tone="warn">{L('订单已创建，但支付指引还没有生成。可以查询状态；如果一直没有生成，请返回或联系支持。', 'This top-up was created, but its payment instructions are not available yet. Check the status; if they still do not appear, go back or contact support.')}</Notice>
    {order.redirectUrl && <p className="ol-muted"><a href={order.redirectUrl} target="_blank" rel="noreferrer">{L('打开付款页', 'Open payment page')}</a></p>}
    <p className="ol-muted">{L('订单号', 'Order no.')}: <span className="ol-mono">{order.orderNumber}</span></p>
    {Boolean(queryError) && <div style={{ marginTop: 10 }}><ErrorBox error={queryError} /></div>}
    <div className="ol-row" style={{ flexWrap: 'wrap', marginTop: 12 }}>
      <Button variant="ghost" disabled={querying} onClick={() => void queryStatus()}>
        {querying ? L('正在查询…', 'Checking…') : <><RefreshCw size={14} aria-hidden="true" />{L('查询状态', 'Check status')}</>}
      </Button>
      <Button onClick={onRestart}>{L('重新选择金额', 'Choose again')}</Button>
      <SupportLink className="ol-btn ol-btn-quiet ol-btn-sm" />
    </div>
  </div>;

  const network = NETWORK_LABEL[payment.network] ?? payment.network.toUpperCase();
  return <div className="ol-pay">
    <div className="ol-pay-grid">
      <div className="ol-pay-qrbox"><AddressQr text={payment.address} /><small>{L('用钱包扫码填入地址', 'Scan with your wallet to fill the address')}</small></div>
      <dl className="ol-pay-fields">
        <div>
          <dt>{L('转账金额（必须一分不差）', 'Amount to send (exactly)')}</dt>
          <dd className="ol-pay-amount"><strong className="ol-mono">{payment.amount}</strong> <span>USDT</span><CopyButton text={payment.amount} label={L('复制金额', 'Copy amount')} /></dd>
        </div>
        <div>
          <dt>{L('收款地址', 'Address')}</dt>
          <dd className="ol-pay-address"><code className="ol-mono">{payment.address}</code><CopyButton text={payment.address} label={L('复制地址', 'Copy address')} /></dd>
        </div>
        <div><dt>{L('网络', 'Network')}</dt><dd><b>{network}</b> · USDT</dd></div>
        {payment.expiresAt && <div><dt>{L('剩余时间', 'Time left')}</dt><dd><Countdown until={payment.expiresAt} onExpire={() => setExpired(true)} /></dd></div>}
      </dl>
    </div>
    <ul className="ol-pay-rules">
      <li>{L(`只能用 ${network} 网络转 USDT。转错网络或币种，钱无法找回。`, `Send USDT on ${network} only. Funds sent on another network or in another coin cannot be recovered.`)}</li>
      <li>{L('到账数量必须正好等于上面的金额。从交易所提币时，请确认扣完手续费后的到账数量仍是这个数。', 'The amount received must equal the figure above. When withdrawing from an exchange, make sure the amount after fees is still exactly this.')}</li>
      <li>{L(`付款后通常 1–3 分钟到账，到账 ${usd(order.points)}，这个页面会自动更新，不用刷新。`, `Usually credited within 1–3 minutes (${usd(order.points)}). This page updates by itself.`)}</li>
    </ul>
    <div className="ol-pay-status">
      <Loading label={L('等待付款…', 'Waiting for your payment…')} />
      <span className="ol-muted">{L('订单号', 'Order no.')} <span className="ol-mono">{order.orderNumber}</span></span>
    </div>
    {Boolean(cancelError) && <div style={{ marginTop: 10 }}><ErrorBox error={cancelError} /></div>}
    <div className="ol-row" style={{ marginTop: 12 }}><Button variant="quiet" size="sm" disabled={cancelling} onClick={() => void cancel()}>{cancelling ? L('正在取消…', 'Cancelling…') : L('取消订单', 'Cancel order')}</Button></div>
  </div>;
}
