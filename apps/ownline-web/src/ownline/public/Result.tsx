import { api } from '../api';
import { Card, ErrorBox, LinkButton, Loading, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';
import { Seal } from '../ink';
import { L } from '../i18n';
import { usd } from '../money';
import { useTelegramLinks } from '../TelegramEntry';
import { track } from '../analytics';

/** /buy/result?order=<id> */
export default function Result() {
  useTitle(L('支付结果', 'Payment result'));
  const id = new URLSearchParams(window.location.search).get('order') ?? '';
  const order = useLoad(signal => api.order(id, signal), [id]);
  const tg = useTelegramLinks();
  const o = order.data;
  return <PublicLayout active="buy"><main className="ol-main ol-narrow">
    {order.error ? <ErrorBox error={order.error} onRetry={order.reload} /> : order.loading && !o ? <Loading /> : o && <Card>
      <div className="ol-result-head">
        <Seal chars={o.status === 'COMPLETED' ? '归你' : o.status === 'FAILED' ? '未成' : '候'} size={o.status === 'COMPLETED' || o.status === 'FAILED' ? 76 : 54} tone={o.status === 'FAILED' ? 'ink' : o.status === 'COMPLETED' ? 'red' : 'hollow'} stamp />
        <div><h2>{o.status === 'COMPLETED' ? L('购买成功', 'Purchase complete') : o.status === 'FAILED' ? L('购买失败', 'Purchase failed') : L('正在处理', 'Processing')}</h2>
          {o.status === 'COMPLETED' && <span className="ol-hero-number" style={{ marginTop: 6, fontSize: 'clamp(22px, 4vw, 32px)' }}>{formatPhone(o.number)}</span>}</div>
      </div>
      {o.status === 'COMPLETED' ? <>
          <Notice tone="good">{L('号码已归你使用，从现在起收到的短信都会出现在"我的号码"里。', 'The number is yours. From now on every SMS it receives shows up in "My numbers".')}</Notice>
          {tg.channelUrl && <Notice tone="info"><a href={tg.channelUrl} target="_blank" rel="noreferrer" onClick={() => track('cta_click', { button: 'telegram', position: 'result' })}>{L('加入 @ownline_official 官方频道，获取上新与 72h 续费提醒 →', 'Join @ownline_official on Telegram for restock and renewal reminders →')}</a></Notice>}
        </>
        : o.status === 'FAILED' ? <Notice tone="bad">{o.failureReason ?? L('没有完成订阅', 'The subscription order did not complete')}{L('，对应款项已自动退回账户（如需原路退款请联系 support@getownline.com，审核通过后 3–7 个工作日到账）。', ' — the amount has been returned automatically (for an original-method refund, email support@getownline.com; processed within 3–7 business days).')}</Notice>
        : <Notice tone="info">{L('正在处理，请稍后刷新。', 'Processing, please refresh in a moment.')}</Notice>}
      <dl className="ol-kv" style={{ marginTop: 16 }}>
        <dt>{L('订单号', 'Order no.')}</dt><dd className="ol-mono">{o.orderNo}</dd>
        <dt>{L('号码', 'Number')}</dt><dd className="ol-mono">{formatPhone(o.number)}</dd>
        {o.planDays && <><dt>{L('时长', 'Duration')}</dt><dd>{o.planDays} {L('天', 'days')}</dd></>}
        <dt>{L('金额', 'Amount')}</dt><dd className="ol-mono">{usd(o.points)}</dd>
        {o.expiresAt && <><dt>{L('到期时间', 'Expires')}</dt><dd>{formatTime(o.expiresAt)}</dd></>}
      </dl>
      <p className="ol-receipt-end" aria-hidden="true">*** {L('谢谢惠顾', 'THANK YOU')} ***</p>
      <div className="ol-row" style={{ marginTop: 18 }}>
        {o.leaseId && o.status === 'COMPLETED' && <LinkButton href={`/app/numbers/${o.leaseId}`}>{L('去看短信', 'View messages')}</LinkButton>}
        <LinkButton href="/app/orders" variant="ghost">{L('我的订单', 'My orders')}</LinkButton>
      </div>
    </Card>}
  </main></PublicLayout>;
}
