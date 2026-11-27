import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { OwnlineOtpCheckout, OwnlineOtpPlatform } from '@linepool/contracts/ownline';
import { api, errorText, idempotencyKey } from '../api';
import { Button, Loading, Modal, Notice, go, useLoad, useTitle } from '../ui';
import { useSession } from '../session';
import { CryptoPayment, hasOwnPaymentPage } from '../payment/CryptoPayment';
import { PublicLayout } from './PublicLayout';
import { PlatformLogo } from './PlatformLogo';
import { L } from '../i18n';
import { usd } from '../money';
import './otp.css';

const PENDING_KEY = 'ownline-otp-checkout';
/** Stock is only worth showing when it is running out. */
const LOW_STOCK = 20;
const isGuest = (email: string) => email.endsWith('@guest.ownline.invalid');

/**
 * /otp — one-time codes. No sign-in needed: pick a platform and pay; the pickup link opens once the money lands.
 * Signed-in buyers (and guests holding a refund) pay from their balance at once. A pending payment survives reloads.
 */
export default function OtpLanding() {
  useTitle(L('一次性接码', 'One-time codes'));
  const { session, refresh } = useSession();
  const platforms = useLoad(signal => api.otpPlatforms(signal), []);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string | null>(() => new URLSearchParams(window.location.search).get('platform'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [checkout, setCheckout] = useState<OwnlineOtpCheckout | null>(null);
  const [attempt, setAttempt] = useState<{ platform: string; version: number; key: string } | null>(null);

  const user = session.status === 'user' ? session.user : null;
  const balance = user?.pointsBalance ?? 0;
  const items = platforms.data?.items ?? [];
  const shown = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? items.filter(item => item.name.toLowerCase().includes(term) || item.id.includes(term)) : items;
  }, [items, query]);
  const platform = items.find(item => item.id === chosen) ?? null;
  const fromBalance = Boolean(platform && user && balance >= platform.points);

  // Resume a payment that was open when the page was closed or reloaded.
  useEffect(() => {
    const saved = sessionStorage.getItem(PENDING_KEY);
    if (!saved) return;
    api.otpCheckoutStatus(saved).then(setCheckout, () => sessionStorage.removeItem(PENDING_KEY));
  }, []);

  // While paying, poll until the order exists, then open its pickup link.
  useEffect(() => {
    if (!checkout) return;
    if (checkout.order) { sessionStorage.removeItem(PENDING_KEY); go(checkout.order.linkPath); return; }
    if (checkout.status !== 'PENDING' || !checkout.intentId) { sessionStorage.removeItem(PENDING_KEY); return; }
    sessionStorage.setItem(PENDING_KEY, checkout.intentId);
    const id = checkout.intentId;
    const timer = window.setTimeout(() => { api.otpCheckoutStatus(id).then(setCheckout, () => setCheckout({ ...checkout })); }, 3000);
    return () => window.clearTimeout(timer);
  }, [checkout]);

  const pay = async (target: OwnlineOtpPlatform) => {
    if (busy) return;
    const key = attempt && attempt.platform === target.id && attempt.version === target.quoteVersion ? attempt.key : idempotencyKey();
    setAttempt({ platform: target.id, version: target.quoteVersion, key });
    setBusy(true); setError(null);
    try {
      const next = await api.otpCheckout({ platformId: target.id, quoteVersion: target.quoteVersion }, key);
      setAttempt(null);
      refresh();
      setCheckout(next);
    } catch (failure) {
      setError(failure);
      platforms.reload();
    } finally { setBusy(false); }
  };

  const failed = checkout?.status === 'FAILED';
  return <PublicLayout active="otp"><main className="ol-main ol-otp">
    <header className="ol-otp-head">
      <div>
        <h1>{L('一次性接码', 'One-time codes')}</h1>
        <p>{L('不用注册 · 15 分钟没收到全额退回', 'No sign-up · full refund if no code in 15 minutes')}</p>
      </div>
      {(!user || isGuest(user.email)) && <a className="ol-otp-login" href={`/login?redirect=${encodeURIComponent('/otp')}`}>{L('有账号？登录用余额买', 'Have an account? Sign in to pay from balance')}</a>}
      <label className="ol-otp-search"><Search size={16} aria-hidden="true" />
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder={L('搜索平台', 'Search platforms')} aria-label={L('搜索平台', 'Search platforms')} /></label>
    </header>

    {platforms.error ? <Notice tone="bad">{errorText(platforms.error)}</Notice> : !platforms.data ? <Loading />
      : <div className="ol-otp-grid">{shown.map(item => <button key={item.id} type="button" className="ol-otp-card"
          aria-pressed={chosen === item.id} disabled={item.available === 0} onClick={() => { setChosen(item.id); setError(null); }}>
          <PlatformLogo id={item.id} name={item.name} />
          <span className="ol-otp-card-name">{item.name}</span>
          <span className="ol-otp-card-price">{usd(item.points)}</span>
          {item.available < LOW_STOCK && <span className="ol-otp-card-stock">{item.available === 0 ? L('暂时没号', 'Sold out') : L(`剩 ${item.available}`, `${item.available} left`)}</span>}
        </button>)}
        {!shown.length && <p className="ol-muted">{L('没有找到这个平台。', 'No platform matches.')}</p>}
      </div>}

    {platform && <div className="ol-otp-bar" role="region" aria-label={L('付款', 'Payment')}>
      <PlatformLogo id={platform.id} name={platform.name} size={36} />
      <div className="ol-otp-bar-text"><b>{platform.name}</b><small>{fromBalance
        ? L(`余额支付 · 余额 ${usd(balance)}`, `From balance · ${usd(balance)}`)
        : L('USDT 付款', 'Pay with USDT')}</small></div>
      <Button size="lg" disabled={busy || platform.available === 0} onClick={() => void pay(platform)}>
        {busy ? L('请稍候…', 'Please wait…') : L(`支付 ${usd(platform.points)}`, `Pay ${usd(platform.points)}`)}</Button>
    </div>}
    {error !== null && <div style={{ marginTop: 12 }}><Notice tone="bad">{errorText(error)}</Notice></div>}

    {checkout && !checkout.order && <Modal title={failed ? L('没能下单', 'Could not place the order') : L('USDT 付款', 'Pay with USDT')} wide
      desc={failed ? undefined : L('付款到账后会自动下单并打开取码链接。', 'Once the payment lands the order is placed and the pickup link opens.')}
      onClose={() => { sessionStorage.removeItem(PENDING_KEY); setCheckout(null); }}>
      {failed ? <Notice tone="warn">{checkout.failureCode === 'PAYMENT_NOT_COMPLETED'
        ? L('这笔付款没有完成。', 'This payment did not complete.')
        : L('付款已到账，但这个平台刚好没号或改了价。钱在你的余额里，换个平台或稍后再买，会直接用余额支付。', 'The payment landed, but this platform just sold out or changed price. The money is in your balance; pick again and it pays from the balance.')}</Notice>
        : checkout.recharge && hasOwnPaymentPage(checkout.recharge)
          ? <CryptoPayment order={checkout.recharge} onCredited={() => { if (checkout.intentId) api.otpCheckoutStatus(checkout.intentId).then(setCheckout, () => undefined); }}
              onRestart={() => { sessionStorage.removeItem(PENDING_KEY); setCheckout(null); }} />
          : checkout.recharge?.redirectUrl
            ? <><Loading label={L('请在付款页完成付款，到账后这里会自动跳转…', 'Finish paying on the payment page — this page moves on by itself…')} />
              <p><a href={checkout.recharge.redirectUrl} target="_blank" rel="noreferrer">{L('打开付款页', 'Open payment page')}</a></p></>
            : <Loading label={L('正在准备付款信息…', 'Preparing payment details…')} />}
    </Modal>}
  </main></PublicLayout>;
}
