import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { OwnlineOtpCheckout, OwnlineOtpPlatform, OwnlineRechargePaymentMethod } from '@linepool/contracts/ownline';
import { ownlineCardCharge } from '@linepool/contracts/ownline';
import { api, errorText, idempotencyKey, OwnlineApiError, setExpectedUser } from '../api';
import { Button, Loading, Modal, Notice, go, useLoad, useTitle } from '../ui';
import { Segmented } from '../console/kit';
import { useSession } from '../session';
import { CryptoPayment, hasOwnPaymentPage } from '../payment/CryptoPayment';
import { PublicLayout } from './PublicLayout';
import { SupportLink } from '../SupportLink';
import { PlatformLogo } from './PlatformLogo';
import { EmailSignInModal } from './EmailSignIn';
import { L } from '../i18n';
import { usd } from '../money';
import './otp.css';

const PENDING_KEY = 'ownline-otp-checkout';
/** Stripe rejects card/WeChat charges below this amount; the API enforces the same floor. */
const STRIPE_MIN_MINOR = 50;
/** Smallest card credit when the API does not say (OWNLINE_STRIPE_MIN_CREDIT_USD default $10). */
const CARD_MIN_CREDIT_MINOR = 1000;
/** Smallest WeChat Pay credit when the API does not say (OWNLINE_STRIPE_WECHAT_MIN_CREDIT_USD default $5). */
const WECHAT_MIN_CREDIT_MINOR = 500;

/**
 * /otp — one-time codes. Pick a platform and pay; the pickup link opens once the money lands. A visitor who is not
 * signed in confirms an email code first (a new email opens an account), so refunds and orders stay with a real account.
 * Buyers with enough balance pay from it at once. A pending payment survives reloads.
 */
export default function OtpLanding() {
  useTitle(L('一次性接码', 'One-time codes'));
  const { session, refresh } = useSession();
  const platforms = useLoad(signal => api.otpPlatforms(signal), []);
  const legacy = useLoad(signal => api.otpLegacyCheckout(signal));
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string | null>(() => new URLSearchParams(window.location.search).get('platform'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [resumeError, setResumeError] = useState<unknown>(null);
  const [checkout, setCheckout] = useState<OwnlineOtpCheckout | null>(null);
  const [attempt, setAttempt] = useState<{ platform: string; version: number; key: string; method: OwnlineRechargePaymentMethod } | null>(null);
  const [signIn, setSignIn] = useState<{ platform?: OwnlineOtpPlatform; claimGuest: boolean } | null>(null);
  const [method, setMethod] = useState<OwnlineRechargePaymentMethod>('USDT');

  const user = session.status === 'user' ? session.user : null;
  const oldCheckout = user ? null : legacy.data;
  const balance = user?.pointsBalance ?? 0;
  const overview = useLoad(signal => user ? api.rechargeOverview(signal) : Promise.resolve(null), [user?.id]);
  const stripeAvailable = Boolean(user && overview.data?.stripeAvailable);
  const wechatPayAvailable = Boolean(user && overview.data?.wechatPayAvailable);
  const payWith: OwnlineRechargePaymentMethod =
    method === 'WECHAT_PAY' && wechatPayAvailable ? 'WECHAT_PAY'
      : method === 'STRIPE' && stripeAvailable ? 'STRIPE'
        : 'USDT';
  const isStripeMethod = payWith === 'STRIPE' || payWith === 'WECHAT_PAY';
  const activeFee = payWith === 'WECHAT_PAY'
    ? (overview.data?.wechatPayFee ?? overview.data?.stripeFee ?? null)
    : payWith === 'STRIPE' ? (overview.data?.stripeFee ?? null) : null;
  const cardMinMinor = Math.max(overview.data?.stripeMinMinor ?? CARD_MIN_CREDIT_MINOR, STRIPE_MIN_MINOR);
  const wechatMinMinor = Math.max(overview.data?.wechatPayMinMinor ?? WECHAT_MIN_CREDIT_MINOR, 1);
  const activeMinMinor = payWith === 'WECHAT_PAY' ? wechatMinMinor : cardMinMinor;
  const items = platforms.data?.items ?? [];
  const shown = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? items.filter(item => item.name.toLowerCase().includes(term) || item.id.includes(term)) : items;
  }, [items, query]);
  const platform = items.find(item => item.id === chosen) ?? null;
  const fromBalance = Boolean(platform && user && payWith === 'USDT' && balance >= platform.points);
  const stripeQuote = platform && isStripeMethod && activeFee ? ownlineCardCharge(platform.points, activeFee) : null;
  // Cheap codes are never Stripe-charged one by one: the buyer tops up first, then pays from balance.
  const stripeBelowMinimum = isStripeMethod && platform !== null
    && (platform.points < activeMinMinor || (stripeQuote?.chargedMinor ?? platform.points) < STRIPE_MIN_MINOR);

  // Resume a payment that was open when the page was closed or reloaded (including ?recharge=<id> return from Stripe).
  useEffect(() => {
    if (legacy.loading || legacy.error || legacy.data) return;
    const urlRecharge = new URLSearchParams(window.location.search).get('recharge');
    const saved = sessionStorage.getItem(PENDING_KEY) ?? (urlRecharge && /^[0-9a-f-]{36}$/i.test(urlRecharge) ? urlRecharge : null);
    if (!saved) return;
    const controller = new AbortController();
    api.otpCheckoutStatus(saved, controller.signal).then(result => {
      if (!controller.signal.aborted) { setResumeError(null); setCheckout(result); }
    }, failure => {
      if (controller.signal.aborted) return;
      setResumeError(failure);
      if (failure instanceof OwnlineApiError && (failure.status === 401 || failure.status === 404)) sessionStorage.removeItem(PENDING_KEY);
    });
    return () => controller.abort();
  }, [legacy.loading, legacy.error, legacy.data]);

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
    if (!user) { setSignIn({ platform: target, claimGuest: Boolean(oldCheckout) }); return; }
    await payAs(target);
  };
  const payAs = async (target: OwnlineOtpPlatform) => {
    if (busy) return;
    const key = attempt && attempt.platform === target.id && attempt.version === target.quoteVersion && attempt.method === payWith
      ? attempt.key : idempotencyKey();
    setAttempt({ platform: target.id, version: target.quoteVersion, key, method: payWith });
    setBusy(true); setError(null);
    try {
      const next = await api.otpCheckout({ platformId: target.id, quoteVersion: target.quoteVersion,
        ...(payWith !== 'USDT' ? { paymentMethod: payWith } : {}) }, key);
      setAttempt(null);
      refresh();
      setCheckout(next);
      if (next.intentId) sessionStorage.setItem(PENDING_KEY, next.intentId);
      if (next.recharge?.paymentMethod === 'STRIPE' && next.recharge.redirectUrl) window.location.assign(next.recharge.redirectUrl);
    } catch (failure) {
      setError(failure);
      platforms.reload();
    } finally { setBusy(false); }
  };

  const failed = checkout?.status === 'FAILED';
  const livePlatforms = (platforms.data?.items ?? []).filter(item => item.available > 0);
  const floorPrice = livePlatforms.length ? Math.min(...livePlatforms.map(item => item.points)) : null;
  return <PublicLayout active="otp"><main className="ol-main ol-otp">
    <header className="ol-otp-head">
      <div>
        <h1>{L('一次性接码', 'One-time codes')}</h1>
        <p>{L('真实美国实体卡手机号 · 实测 1–2 分钟到码 · 15 分钟未收到自动全额退回余额。', 'Real US carrier SIM numbers · codes typically arrive in 1–2 min · automatic full refund after 15 min.')}</p>
        <p className="ol-muted" style={{ marginTop: 6, fontSize: 13 }}>
          {floorPrice !== null && <>{L(`当前 ${livePlatforms.length} 个平台有号 · ${usd(floorPrice)} 起`, `${livePlatforms.length} platforms in stock · from ${usd(floorPrice)}`)} · </>}
          {L('需要反复登录或长期找回？', 'Need repeated logins or recovery?')}{' '}
          <a href="/buy">{L('查看长期专属号 →', 'See long-term dedicated numbers →')}</a>
        </p>
      </div>
      {!user && !legacy.loading && !oldCheckout && !legacy.error && <a className="ol-otp-login" href={`/login?redirect=${encodeURIComponent('/otp')}`}>{L('登录', 'Sign in')}</a>}
      <label className="ol-otp-search"><Search size={16} aria-hidden="true" />
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder={L('搜索平台', 'Search platforms')} aria-label={L('搜索平台', 'Search platforms')} /></label>
    </header>
    {oldCheckout && <Notice tone="warn">
      <p>{L('用邮箱验证保存这台设备上的访客订单和余额。', 'Verify your email to keep the guest orders and balance from this browser.')}</p>
      <Button size="sm" onClick={() => setSignIn({ claimGuest: true })}>{L('保存访客订单和余额', 'Keep guest orders and balance')}</Button>
    </Notice>}
    {!user && legacy.error != null && <Notice tone="warn">
      {L('暂时无法检查旧访客订单。', 'Guest orders could not be checked.')} <Button size="sm" variant="ghost" onClick={legacy.reload}>{L('重试', 'Retry')}</Button>
    </Notice>}
    {resumeError != null && <Notice tone="warn">
      {resumeError instanceof OwnlineApiError && (resumeError.status === 401 || resumeError.status === 404)
        ? <>{L('原结账已无法在此会话打开。若已付款，请保留付款记录并联系', 'This session can no longer open the original checkout. If you paid, keep your payment record and contact')} <SupportLink /></>
        : <>{L('暂时无法读取原结账。', 'The original checkout could not be loaded.')} <Button size="sm" variant="ghost" onClick={legacy.reload}>{L('重试', 'Retry')}</Button></>}
    </Notice>}

    {platforms.error ? <Notice tone="bad">{errorText(platforms.error)}</Notice> : !platforms.data ? <div className="ol-otp-grid ol-otp-skel" role="status" aria-label={L('正在加载平台列表', 'Loading platforms')}>
        {Array.from({ length: 12 }).map((_, i) => <div key={i} className="ol-otp-card is-skel" aria-hidden="true"><span className="ol-otp-skel-dot" /><span className="ol-otp-skel-line" /><span className="ol-otp-skel-price" /></div>)}
      </div>
      : <div className="ol-otp-grid">{shown.map(item => <button key={item.id} type="button" className="ol-otp-card"
          aria-pressed={chosen === item.id} disabled={item.available === 0} onClick={() => { setChosen(item.id); setError(null); }}>
          <PlatformLogo id={item.id} name={item.name} />
          <span className="ol-otp-card-name">{item.name}</span>
          <span className="ol-otp-card-price">{usd(item.points)}</span>
          {item.available === 0 && <span className="ol-otp-card-stock">{L('暂时没号', 'Sold out')}</span>}
        </button>)}
        {!shown.length && <p className="ol-muted">{L('没有找到这个平台。', 'No platform matches.')}</p>}
      </div>}

    {platform && (stripeAvailable || wechatPayAvailable) && <div className="ol-row" style={{ marginTop: 18, flexWrap: 'wrap' }}>
      <span className="ol-amt-hint">{L('付款方式', 'Pay with')}</span>
      <Segmented label={L('付款方式', 'Payment method')} value={payWith}
        onChange={value => { setMethod(value); setError(null); }}
        options={[
          { value: 'USDT' as const, label: 'USDT' },
          ...(stripeAvailable ? [{ value: 'STRIPE' as const, label: L('银行卡 (Visa/Master)', 'Card (Visa/Master)') }] : []),
          ...(wechatPayAvailable ? [{ value: 'WECHAT_PAY' as const, label: L('微信支付', 'WeChat Pay') }] : []),
        ]} />
    </div>}
    {platform && isStripeMethod && stripeBelowMinimum && <Notice tone="warn"><div className="ol-row" style={{ flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
      <span>{payWith === 'WECHAT_PAY'
        ? L(`低于 ${usd(wechatMinMinor)} 的不能直接微信支付。先充值 ${usd(wechatMinMinor)} 起，再回来用余额购买。`,
          `Items under ${usd(wechatMinMinor)} can't be paid with WeChat Pay directly. Top up ${usd(wechatMinMinor)} or more first, then pay from your balance.`)
        : L(`低于 ${usd(cardMinMinor)} 的不能直接刷卡。先充值 ${usd(cardMinMinor)} 起，再回来用余额购买。`,
          `Items under ${usd(cardMinMinor)} can't be paid by card directly. Top up ${usd(cardMinMinor)} or more by card, then pay from your balance.`)}</span>
      <Button size="sm" onClick={() => go('/app/points#recharge')}>{L('去充值', 'Top up')}</Button></div></Notice>}
    {platform && <div className="ol-otp-bar" role="region" aria-label={L('付款', 'Payment')}>
      <PlatformLogo id={platform.id} name={platform.name} size={36} />
      <div className="ol-otp-bar-text"><b>{platform.name}</b><small>{fromBalance
        ? L(`从余额扣款 · 余额 ${usd(balance)}，支付后 ${usd(balance - platform.points)}`, `Paid from balance · ${usd(balance)} now, ${usd(balance - platform.points)} after`)
        : payWith === 'WECHAT_PAY'
          ? L(`微信支付 · ${usd(platform.points)}`, `WeChat Pay · ${usd(platform.points)}`)
          : payWith === 'STRIPE'
            ? L(`银行卡付款 · ${usd(platform.points)}`, `Pay by card · ${usd(platform.points)}`)
            : <>{L('单次直付仅支持 USDT；如需微信或银行卡支付，请先', 'Single-order checkout uses USDT; for WeChat Pay or card,')}{' '}<a href="/app/points#recharge">{L('充值余额', 'top up balance')}</a></>}</small></div>
      <Button size="lg" disabled={busy || platform.available === 0 || stripeBelowMinimum || (!user && (session.status === 'loading' || legacy.loading || legacy.error != null))} onClick={() => void pay(platform)}>
        {busy ? L('请稍候…', 'Please wait…') : payWith === 'WECHAT_PAY'
          ? L(`微信支付 ${usd(platform.points)}`, `Pay ${usd(platform.points)} with WeChat Pay`)
          : payWith === 'STRIPE'
            ? L(`银行卡支付 ${usd(platform.points)}`, `Pay ${usd(platform.points)} by card`)
            : fromBalance ? L(`用余额支付 ${usd(platform.points)}`, `Pay ${usd(platform.points)} from balance`) : L(`USDT 支付 ${usd(platform.points)}`, `Pay ${usd(platform.points)} with USDT`)}</Button>
    </div>}
    {error !== null && <div style={{ marginTop: 12 }}><Notice tone="bad">{errorText(error)}</Notice></div>}

    {checkout && !checkout.order && <Modal title={failed ? L('没能下单', 'Could not place the order')
      : checkout.recharge?.paymentMethod === 'STRIPE'
        ? (checkout.recharge.stripeMethod === 'wechat_pay' ? L('微信支付', 'WeChat Pay') : L('银行卡付款', 'Card payment'))
        : L('USDT 付款', 'Pay with USDT')} wide
      desc={failed ? undefined : L('付款到账后会自动下单并打开取码链接。', 'Once the payment lands the order is placed and the pickup link opens.')}
      onClose={() => { sessionStorage.removeItem(PENDING_KEY); setCheckout(null); }}>
      {failed ? <Notice tone="warn">{checkout.failureCode === 'PAYMENT_NOT_COMPLETED'
        ? L('这笔付款没有完成。', 'This payment did not complete.')
        : checkout.recharge?.paymentMethod === 'STRIPE'
          ? L('付款已到账，但下单失败。退款需要人工处理，请联系客服。', 'The payment landed but the order failed. Refunds are handled manually; please contact support.')
          : L('付款已到账，但这个平台刚好没号或改了价。钱在你的余额里，换个平台或稍后再买，会直接用余额支付。', 'The payment landed, but this platform just sold out or changed price. The money is in your balance; pick again and it pays from the balance.')}</Notice>
        : checkout.recharge && hasOwnPaymentPage(checkout.recharge)
          ? <>
              <CryptoPayment order={checkout.recharge} onCredited={() => { if (checkout.intentId) api.otpCheckoutStatus(checkout.intentId).then(setCheckout, () => undefined); }}
                onRestart={() => { sessionStorage.removeItem(PENDING_KEY); setCheckout(null); }} />
              <p className="ol-muted" style={{ marginTop: 12, fontSize: 13 }}>{L('没有 USDT？可前往', 'No USDT? Go to')}{' '}<a href="/app/points#recharge">{L('账户充值', 'Balance top-up')}</a>{' '}{L('使用微信支付或银行卡（Visa / Mastercard）充值余额，到账后回到本页直接用余额扣款。', 'to pay with WeChat Pay or card (Visa / Mastercard), then return here to pay from balance.')}</p>
            </>
          : checkout.recharge?.redirectUrl
            ? <><Loading label={L('请在付款页完成付款，到账后这里会自动跳转…', 'Finish paying on the payment page — this page moves on by itself…')} />
              <p><a href={checkout.recharge.redirectUrl} target="_blank" rel="noreferrer">{L('打开付款页', 'Open payment page')}</a></p></>
            : <Loading label={L('正在准备付款信息…', 'Preparing payment details…')} />}
    </Modal>}
    {signIn && <EmailSignInModal claimGuest={signIn.claimGuest} redirectTo="/otp" onClose={() => setSignIn(null)} onSignedIn={signedIn => {
      const recoveryId = signIn.claimGuest ? oldCheckout?.intentId : null;
      if (recoveryId) sessionStorage.setItem(PENDING_KEY, recoveryId);
      const resuming = signIn.claimGuest && Boolean(sessionStorage.getItem(PENDING_KEY));
      setExpectedUser(signedIn.id);
      setSignIn(null);
      if (signIn.claimGuest) legacy.reload();
      if (!resuming && signIn.platform) void payAs(signIn.platform);
      else refresh();
    }} />}
  </main></PublicLayout>;
}
