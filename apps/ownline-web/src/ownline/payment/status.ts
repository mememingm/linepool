import type { RechargeStatus } from '@linepool/contracts';
import type { OwnlineRechargeOrder } from '@linepool/contracts/ownline';
import type { Tone } from '../console/kit';
import { L } from '../i18n';

export const RECHARGE_STATUS: Record<RechargeStatus, { label: string; tone: Tone }> = {
  PENDING: { label: L('等待付款', 'Awaiting payment'), tone: 'info' },
  SUCCEEDED: { label: L('已到账', 'Credited'), tone: 'ok' },
  FAILED: { label: L('支付失败', 'Payment failed'), tone: 'bad' },
  EXPIRED: { label: L('已过期', 'Expired'), tone: 'mute' },
  CANCELLED: { label: L('已取消', 'Cancelled'), tone: 'mute' },
  CHECKING: { label: L('正在核对付款', 'Verifying payment'), tone: 'info' },
  PAID_UNCREDITED: { label: L('付款成功，余额待到账', 'Payment received; balance pending'), tone: 'warn' },
  PAID: { label: L('已付款', 'Paid'), tone: 'ok' },
  REFUNDING: { label: L('退款处理中', 'Refund in progress'), tone: 'warn' },
  REFUNDED: { label: L('已退款', 'Refunded'), tone: 'info' },
};

/**
 * Never lets a slower response replace a more advanced snapshot of the same order. Credit is only ever adopted from
 * the server (`creditedAt`); payment guidance without it stays a waiting state, and a transfer the gateway has seen
 * cannot be downgraded back to "awaiting payment" by an older poll.
 */
export function freshestRechargeOrder(current: OwnlineRechargeOrder, incoming: OwnlineRechargeOrder) {
  if (current.id !== incoming.id) return incoming;
  if (incoming.creditedAt && !current.creditedAt) return incoming;
  if (current.creditedAt && !incoming.creditedAt) return current;
  const rank = (order: OwnlineRechargeOrder) => {
    if (order.creditedAt) return 100;
    if (order.status === 'REFUNDING' || order.status === 'REFUNDED') return 95;
    if (order.status === 'SUCCEEDED') return 90;
    if (order.status === 'PAID') return 85;
    if (order.status === 'PAID_UNCREDITED') return 80;
    // Stripe async methods (e.g. WeChat Pay) can fail after checkout completion (paid_awaiting_callback -> FAILED).
    if (order.paymentMethod === 'STRIPE' && order.status === 'FAILED') return 78;
    if (order.providerState === 'paid_awaiting_callback') return 75;
    if (order.status === 'FAILED' || order.status === 'EXPIRED' || order.status === 'CANCELLED') return 60;
    return 10;
  };
  return rank(incoming) >= rank(current) ? incoming : current;
}
