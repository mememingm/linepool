import { api } from '../api';
import { Card, ErrorBox, LinkButton, Loading, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';
import { Seal } from '../ink';

/** /buy/result?order=<id> */
export default function Result() {
  useTitle('支付结果');
  const id = new URLSearchParams(window.location.search).get('order') ?? '';
  const order = useLoad(signal => api.order(id, signal), [id]);
  const o = order.data;
  return <PublicLayout active="buy"><main className="ol-main ol-narrow">
    {order.error ? <ErrorBox error={order.error} onRetry={order.reload} /> : order.loading && !o ? <Loading /> : o && <Card>
      <div className="ol-result-head">
        <Seal chars={o.status === 'COMPLETED' ? '归你' : o.status === 'FAILED' ? '未成' : '候'} size={o.status === 'COMPLETED' || o.status === 'FAILED' ? 76 : 54} tone={o.status === 'FAILED' ? 'ink' : o.status === 'COMPLETED' ? 'red' : 'hollow'} stamp />
        <div><h2>{o.status === 'COMPLETED' ? '购买成功' : o.status === 'FAILED' ? '购买失败' : '正在处理'}</h2>
          {o.status === 'COMPLETED' && <span className="ol-hero-number" style={{ marginTop: 6, fontSize: 'clamp(22px, 4vw, 32px)' }}>{formatPhone(o.number)}</span>}</div>
      </div>
      {o.status === 'COMPLETED' ? <Notice tone="good">号码已归你使用，从现在起收到的短信都会出现在"我的号码"里。</Notice>
        : o.status === 'FAILED' ? <Notice tone="bad">{o.failureReason ?? '没有完成购买'}，积分已退回。</Notice>
        : <Notice tone="info">正在处理，请稍后刷新。</Notice>}
      <dl className="ol-kv" style={{ marginTop: 16 }}>
        <dt>订单号</dt><dd className="ol-mono">{o.orderNo}</dd>
        <dt>号码</dt><dd className="ol-mono">{formatPhone(o.number)}</dd>
        {o.planDays && <><dt>时长</dt><dd>{o.planDays} 天</dd></>}
        <dt>积分</dt><dd className="ol-mono">{o.points}</dd>
        {o.expiresAt && <><dt>到期时间</dt><dd>{formatTime(o.expiresAt)}</dd></>}
      </dl>
      <div className="ol-row" style={{ marginTop: 18 }}>
        {o.leaseId && o.status === 'COMPLETED' && <LinkButton href={`/app/numbers/${o.leaseId}`}>去看短信</LinkButton>}
        <LinkButton href="/app/orders" variant="ghost">我的订单</LinkButton>
      </div>
    </Card>}
  </main></PublicLayout>;
}
