import { useState } from 'react';
import { Check, CircleX, CreditCard, ShieldAlert } from 'lucide-react';
import { formatRechargeAmount } from '@linepool/contracts';
import type { OwnlineRechargeOrder, OwnlineRechargeOverview } from '@linepool/contracts/ownline';
import { Button, ErrorBox, Loading, Notice, formatTime, useLoad, useTitle } from '../ui';
import { LOCALE, L } from '../i18n';
import { Empty, PageHead, Panel, Pill } from '../console/kit';
import { RECHARGE_STATUS } from './status';
import { usd } from '../money';

export type MockPaymentPageProps = {
  orderId: string | null;
  getOverview: (signal: AbortSignal) => Promise<OwnlineRechargeOverview>;
  getOrder: (orderId: string, signal: AbortSignal) => Promise<OwnlineRechargeOrder>;
  mockPay: (orderId: string, input: { state: 'completed' | 'failed' }) => Promise<unknown>;
};

export function MockPaymentPage({ orderId, getOverview, getOrder, mockPay }: MockPaymentPageProps) {
  useTitle(L('模拟支付', 'Mock payment'));
  const overview = useLoad(getOverview);
  const order = useLoad(async signal => {
    if (overview.data?.paymentMode !== 'mock' || !orderId) return null;
    return getOrder(orderId, signal);
  }, [overview.data?.paymentMode, orderId]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>();
  const [retryState, setRetryState] = useState<'completed' | 'failed'>('completed');
  const [closed, setClosed] = useState(false);

  if (overview.error && !overview.data) return <><PageHead title={L('模拟支付', 'Mock payment')} /><ErrorBox error={overview.error} onRetry={overview.reload} /></>;
  if (!overview.data) return <Loading label={L('正在确认支付模式…', 'Checking payment mode…')} />;
  if (overview.data.paymentMode !== 'mock') return <><PageHead title={L('模拟支付不可用', 'Mock payment unavailable')} /><Notice tone="warn">{L('当前服务没有启用模拟支付。', 'Mock payment is not enabled for this service.')}</Notice><p style={{ marginTop: 16 }}><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/app/points">{L('返回余额页', 'Back to balance')}</a></p></>;
  if (!orderId) return <><PageHead title={L('模拟支付', 'Mock payment')} /><Empty icon={ShieldAlert} title={L('缺少充值订单号', 'Recharge order is missing')} action={<a className="ol-btn ol-btn-quiet ol-btn-sm" href="/app/points">{L('返回余额页', 'Back to balance')}</a>} /></>;
  if (order.error && !order.data) return <><PageHead title={L('模拟支付', 'Mock payment')} /><ErrorBox error={order.error} onRetry={order.reload} /></>;
  if (!order.data) return <Loading label={L('正在读取充值订单…', 'Loading recharge order…')} />;

  const simulate = async (state: 'completed' | 'failed') => {
    setRetryState(state);
    setSubmitting(true);
    setError(undefined);
    try {
      await mockPay(orderId, { state });
      // Opened from checkout's top-up dialog: that page polls the order itself, so just close this tab.
      if (new URLSearchParams(window.location.search).get('popup') === '1') { window.close(); setClosed(true); return; }
      window.location.assign(`/app/points?recharge=${encodeURIComponent(orderId)}`);
    } catch (failure) {
      setError(failure);
    } finally {
      setSubmitting(false);
    }
  };
  const canSimulate = order.data.status === 'PENDING' || order.data.status === 'CHECKING';
  if (closed) return <><PageHead title={L('付款已提交', 'Payment submitted')} /><Notice tone="good">{L('可以关闭这个页面，回到原来的页面继续。', 'You can close this tab and continue on the original page.')}</Notice></>;

  return <>
    <PageHead eyebrow={L('仅限 mock 模式', 'Mock mode only')} title={L('模拟支付', 'Mock payment')}
      lead={L('此页面只在服务端 mock 模式下可用，不会连接真实支付渠道。', 'This page is available only in server mock mode and does not contact a real provider.')} />
    <Panel title={L('充值订单', 'Recharge order')}>
      <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', alignItems: 'center', gap: '8px 16px', margin: 0 }}>
        <dt className="ol-muted">{L('订单号', 'Order no.')}</dt><dd className="ol-mono" style={{ margin: 0 }}>{order.data.orderNumber}</dd>
        <dt className="ol-muted">{L('金额', 'Amount')}</dt><dd style={{ margin: 0 }}>{formatRechargeAmount(order.data.amountMinor, order.data, LOCALE)}</dd>
        <dt className="ol-muted">{L('到账余额', 'Credited')}</dt><dd style={{ margin: 0 }}>{usd(order.data.points)}</dd>
        <dt className="ol-muted">{L('当前状态', 'Current status')}</dt><dd style={{ margin: 0 }}><Pill tone={RECHARGE_STATUS[order.data.status].tone}>{RECHARGE_STATUS[order.data.status].label}</Pill></dd>
        <dt className="ol-muted">{L('创建时间', 'Created')}</dt><dd style={{ margin: 0 }}>{formatTime(order.data.createdAt)}</dd>
      </dl>
      {!canSimulate && <Notice tone="info">{L('该订单已离开待付款状态。返回余额页核对最新结果。', 'This order is no longer awaiting payment. Return to your balance to check its latest result.')}</Notice>}
      {Boolean(error) && <div style={{ marginTop: 12 }}><ErrorBox error={error} onRetry={() => void simulate(retryState)} /></div>}
      <div className="ol-row" style={{ gap: 10, marginTop: 18, flexWrap: 'wrap' }}>
        <Button disabled={!canSimulate || submitting} onClick={() => void simulate('completed')}><Check size={15} aria-hidden="true" />{submitting ? L('正在提交…', 'Submitting…') : L('模拟付款成功', 'Simulate completed payment')}</Button>
        <Button variant="danger" disabled={!canSimulate || submitting} onClick={() => void simulate('failed')}><CircleX size={15} aria-hidden="true" />{L('模拟付款失败', 'Simulate failed payment')}</Button>
        <a className="ol-btn ol-btn-quiet ol-btn-md" href="/app/points"><CreditCard size={15} aria-hidden="true" />{L('返回余额页', 'Back to balance')}</a>
      </div>
    </Panel>
  </>;
}
