import type { RechargeStatus } from '@linepool/contracts';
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
