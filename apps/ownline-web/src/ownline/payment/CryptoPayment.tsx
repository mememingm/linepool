import { useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import type { OwnlineRechargeOrder } from '@linepool/contracts/ownline';
import { api } from '../api';
import { Button, CopyButton, Countdown, ErrorBox, Loading, Notice } from '../ui';
import { L } from '../i18n';
import { usd } from '../money';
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
  const [expired, setExpired] = useState(() => Boolean(initial.payment.expiresAt && Date.parse(initial.payment.expiresAt) <= Date.now()));
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<unknown>(null);
  const callbacks = useRef(onCredited);
  callbacks.current = onCredited;
  const payment = order.payment ?? initial.payment;
  const credited = Boolean(order.creditedAt);
  const failed = FINAL_FAILED.has(order.status);
  // The gateway already saw the transfer (Epusdt reports it before the signed callback credits it): stop asking for it.
  const paid = order.status === 'PAID' || order.status === 'PAID_UNCREDITED' || order.status === 'SUCCEEDED'
    || order.providerState === 'paid_awaiting_callback';

  // One check at a time, 4 s apart; keep checking a little after expiry so a last-second transfer still shows.
  useEffect(() => {
    if (credited || failed) return;
    let active = true, timer: number | undefined;
    const check = async () => {
      try {
        await api.refreshRechargeOrder(order.id).catch(() => undefined);
        const latest = await api.rechargeOrder(order.id);
        if (!active) return;
        setOrder(latest);
        if (latest.creditedAt) { callbacks.current(latest); return; }
      } catch { /* keep checking */ }
      if (active) timer = window.setTimeout(() => void check(), 4000);
    };
    timer = window.setTimeout(() => void check(), 4000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [order.id, credited, failed]);

  /** Give up this top-up. A transfer that still arrives is credited by the server, so say so before confirming. */
  async function cancel() {
    if (cancelling || !window.confirm(L('取消这笔充值？取消后请不要再向这个地址转账；万一已经转了，系统确认后仍会自动入账。',
      'Cancel this top-up? Do not send to this address afterwards; if you already sent funds, they are still credited once confirmed.'))) return;
    setCancelling(true); setCancelError(null);
    try { setOrder(await api.cancelRechargeOrder(order.id)); }
    catch (error) { setCancelError(error); }
    finally { setCancelling(false); }
  }

  if (credited) return <Notice tone="good">{L(`已到账 ${usd(order.points)}。`, `${usd(order.points)} has been added to your balance.`)}</Notice>;
  if (failed || (expired && !paid)) return <div className="ol-pay">
    <Notice tone="bad">{order.status === 'CANCELLED'
      ? L('这笔充值已取消。万一已经转了账，系统确认后仍会自动入账。', 'This top-up was cancelled. If you already sent funds, they are still credited once confirmed.')
      : failed
      ? L('这笔付款没有完成。如果你已经转账，请联系客服并提供订单号。', 'This payment did not complete. If you already sent funds, contact support with the order number.')
      : L('付款时间已到，请不要再向这个地址转账。需要充值请重新下单。', 'Time is up. Do not send to this address any more; place a new top-up instead.')}</Notice>
    <p className="ol-muted">{L('订单号', 'Order no.')}: <span className="ol-mono">{order.orderNumber}</span></p>
    <div className="ol-row"><Button onClick={onRestart}>{L('重新充值', 'Start a new top-up')}</Button></div>
  </div>;

  // Paid, waiting to be credited: no address or amount any more, so nobody sends a second transfer.
  if (paid) return <div className="ol-pay">
    <Notice tone="good">{L('已收到你的转账，不用再转。确认完成后余额会自动增加，这个页面会自动更新。', 'Your transfer has arrived; do not send again. Your balance updates once it is confirmed, and this page refreshes by itself.')}</Notice>
    <div className="ol-pay-status">
      <Loading label={L('已收到付款，正在入账…', 'Payment received — crediting your balance…')} />
      <span className="ol-muted">{L('订单号', 'Order no.')} <span className="ol-mono">{order.orderNumber}</span></span>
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
