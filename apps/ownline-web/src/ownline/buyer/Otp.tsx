import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import type { OwnlineOtpOrder } from '@linepool/contracts/ownline';
import { api, errorText, idempotencyKey } from '../api';
import { Button, CopyButton, LinkButton, Notice, formatPhone, formatTime, go, useLoad, useTitle } from '../ui';
import { Empty, PageHead, Panel } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';
import { PlatformLogo } from '../public/PlatformLogo';

/**
 * /app/otp — one-time codes. Pick a platform, pay, get a pickup link that shows the code within 15 minutes (or a full
 * refund). Wholesale and retail buyers get the same link; this page also lists past orders with their links.
 */
export function OtpPage({ balance, onChanged }: { balance: number; onChanged: () => void }) {
  useTitle(L('单次通知订单', 'Single-use orders'));
  const platforms = useLoad(signal => api.otpPlatforms(signal), []);
  const orders = useLoad(signal => api.otpOrders(null, signal), [], 10000);
  const [chosen, setChosen] = useState<string | null>(() => new URLSearchParams(window.location.search).get('platform'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // One key per chosen platform and price: a retry after a lost answer replays the same purchase instead of a second one.
  const [attempt, setAttempt] = useState<{ platform: string; version: number; key: string } | null>(null);
  const platform = platforms.data?.items.find(item => item.id === chosen) ?? null;

  const buy = async () => {
    if (!platform || busy) return;
    const key = attempt && attempt.platform === platform.id && attempt.version === platform.quoteVersion ? attempt.key : idempotencyKey();
    setAttempt({ platform: platform.id, version: platform.quoteVersion, key });
    setBusy(true); setError(null);
    try {
      const order = await api.otpBuy({ platformId: platform.id, quoteVersion: platform.quoteVersion }, key);
      setAttempt(null);
      onChanged();
      go(order.linkPath);
    } catch (failure) {
      setError(failure);
      platforms.reload();
    } finally { setBusy(false); }
  };

  return <>
    <PageHead eyebrow={L('我的', 'Mine')} title={L('单次通知订单', 'Single-use orders')}
      lead={L('按单次业务通知需求直付下单；15 分钟未收到自动退回。', 'Pay per single-use business notification request; automatic refund if nothing arrives within 15 minutes.')} />
    <div style={{ display: 'grid', gap: 18 }}>
    <Panel title={L('选择平台', 'Choose a platform')}>
      {platforms.error ? <Notice tone="bad">{errorText(platforms.error)}</Notice>
        : !platforms.data ? <p className="ol-muted">{L('正在读取…', 'Loading…')}</p>
        : !platforms.data.items.length ? <p className="ol-muted">{L('暂未开售', 'Not on sale yet')}</p>
        : <div className="ol-choice-grid">{platforms.data.items.map(item => <button key={item.id} type="button" className="ol-choice"
          disabled={item.available === 0} aria-pressed={chosen === item.id} onClick={() => { setChosen(item.id); setError(null); }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}><PlatformLogo id={item.id} name={item.name} size={30} /><strong>{item.name}</strong></span>
          <span className="ol-mono">{usd(item.points)}</span>
          {item.available === 0 && <small>{L('暂时没有号码', 'No numbers right now')}</small>}
        </button>)}</div>}
      {error !== null && <Notice tone="bad">{errorText(error)}</Notice>}
      <div className="ol-row" style={{ marginTop: 14, alignItems: 'center' }}>
        <Button disabled={!platform || busy || platform.available === 0} onClick={() => void buy()}>
          {busy ? L('正在下单…', 'Placing order…') : platform ? L(`支付 ${usd(platform.points)}`, `Pay ${usd(platform.points)}`) : L('先选一个平台', 'Choose a platform')}</Button>
        <span className="ol-muted" style={{ fontSize: 13 }}>{L(`可用额度 ${usd(balance)}`, `Available ${usd(balance)}`)}</span>
        {platform && balance < platform.points && <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/app/points">{L('去结算', 'Billing')}</a>}
      </div>
    </Panel>

    <Panel title={L('我的一次性订单', 'My one-time orders')}>
      {orders.error ? <Notice tone="bad">{errorText(orders.error)}</Notice>
        : !orders.data ? <p className="ol-muted">{L('正在读取…', 'Loading…')}</p>
        : !orders.data.items.length ? <Empty icon={KeyRound} title={L('还没有订单', 'No orders yet')} desc={L('选择套餐后即可开始接收美区云端业务通知。', 'Select a plan above to start receiving business notifications.')} />
        : <div style={{ display: 'grid', gap: 10 }}>{orders.data.items.map(order => <OrderRow key={order.id} order={order} />)}</div>}
    </Panel>
  </div></>;
}

function OrderRow({ order }: { order: OwnlineOtpOrder }) {
  const link = `${window.location.origin}${order.linkPath}`;
  const state = order.code ? L('已收到', 'Received') : order.status === 'FAILED' ? L('未收到 · 已退款', 'No code · refunded')
    : Date.parse(order.expiresAt) > Date.now() ? L('等待中', 'Waiting') : L('确认中', 'Checking');
  return <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between',
    padding: '10px 0', borderTop: '1px solid var(--ol-line, rgba(0,0,0,.1))' }}>
    <div>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><PlatformLogo id={order.platformId} name={order.platformName} size={24} /><b>{order.platformName}</b></span> <span className="ol-mono">{formatPhone(order.number)}</span>
      <div className="ol-muted" style={{ fontSize: 13 }}>{formatTime(order.createdAt)} · {usd(order.points)} · {state}</div>
    </div>
    <div className="ol-row" style={{ alignItems: 'center' }}>
      {order.code && <span className="ol-mono" style={{ fontSize: 22, letterSpacing: '0.06em' }}>{order.code}</span>}
      <CopyButton text={link} label={L('复制链接', 'Copy link')} />
      <LinkButton href={order.linkPath} variant="ghost" size="sm">{L('打开', 'Open')}</LinkButton>
    </div>
  </div>;
}
