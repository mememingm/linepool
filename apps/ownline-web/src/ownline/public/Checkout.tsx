import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { OwnlineHold, OwnlineNumberOffer, OwnlinePlan } from '@linepool/contracts/ownline';
import { api, errorText, expectedUserHeaders, idempotencyKey, OwnlineApiError, setExpectedUser, takenAlternatives } from '../api';
import { loginHref, useSession } from '../session';
import { Button, Card, Countdown, ErrorBox, Loading, Notice, formatPhone, go, useLoad, useTitle } from '../ui';
import { Pill } from '../console/kit';
import { NumberSummary, Steps } from './Buy';
import { PublicLayout } from './PublicLayout';
import { QuotaLine } from '../buyer/Quota';
import { Incense, Seal, useInitialSpan } from '../ink';
import { monthlyEquivalent, savingsPercent } from '../plan-pricing';
import { L } from '../i18n';
import { useSiteBrand } from '../site';
import { usd } from '../money';
import { QuickTopUp } from '../payment/QuickTopUp';
import { EmailSignInForm } from './EmailSignIn';
import { track } from '../analytics';

type HoldState = { status: 'idle' } | { status: 'locking' } | { status: 'held'; hold: OwnlineHold } | { status: 'expired' }
  | { status: 'taken'; alternatives: { id: string; number: string }[] } | { status: 'error'; error: unknown };

/** A held number is still this buyer's even though the public offer excludes every active lock. */
function offerFromHold(hold: OwnlineHold): OwnlineNumberOffer {
  return {
    number: { id: hold.numberId, number: hold.number, area: hold.area, planDays: hold.plans.map(plan => plan.days) },
    plans: hold.plans,
    quota: hold.quota,
  };
}

function releaseOnExit(id: string) {
  // Best effort while the page unloads; the server releases it after ten minutes anyway (P6).
  try { void fetch(`/api/ownline/holds/${encodeURIComponent(id)}`, { method: 'DELETE', keepalive: true, credentials: 'same-origin', headers: expectedUserHeaders() }); } catch { /* ignore */ }
}

/** /buy/checkout?number=<id>&plan=<days> — plan choice, lock countdown after login, and payment with points. */
export default function Checkout() {
  useTitle(L('确认订单', 'Confirm order'));
  const numberId = new URLSearchParams(window.location.search).get('number') ?? '';
  // W01: every number gets fresh checkout state, so a taken result for the previous number cannot stick.
  return <CheckoutForNumber key={numberId} numberId={numberId} />;
}

function CheckoutForNumber({ numberId }: { numberId: string }) {
  const { isShop } = useSiteBrand();
  const params = new URLSearchParams(window.location.search);
  const { session, refresh } = useSession();
  const [planDays, setPlanDays] = useState<number>(Number(params.get('plan')) || 30);
  const [hold, setHold] = useState<HoldState>({ status: 'idle' });
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<unknown>(null);
  const [topUp, setTopUp] = useState(false);
  const paid = useRef(false);
  const [repickFailed, setRepickFailed] = useState(false);
  const holdId = hold.status === 'held' ? hold.hold.id : null;
  const buyer = session.status === 'user' && session.user.authKind === 'LOCAL' && session.user.role !== 'ADMIN';
  // W02: a signed-in buyer's own unexpired lock is enough to show this number; the public offer excludes it.
  const offer = useLoad(async signal => {
    const [current, listed] = await Promise.allSettled([
      buyer ? api.currentHold(signal) : Promise.resolve(null),
      api.numberOffer(numberId, signal),
    ] as const);
    const held = current.status === 'fulfilled' ? current.value : null;
    if (held?.numberId === numberId) return { offer: offerFromHold(held), hold: held };
    if (listed.status === 'fulfilled') return { offer: listed.value, hold: null };
    throw listed.reason;
  }, [numberId, buyer]);
  const closeTopUp = useCallback(() => setTopUp(false), []);

  const lock = useCallback(async () => {
    setHold({ status: 'locking' }); setPayError(null);
    try { setHold({ status: 'held', hold: await api.hold({ numberId }) }); }
    catch (error) {
      if (error instanceof OwnlineApiError && error.code === 'NUMBER_TAKEN') setHold({ status: 'taken', alternatives: takenAlternatives(error) });
      else setHold({ status: 'error', error });
    }
  }, [numberId]);

  // P6: the number is locked when a signed-in buyer reaches this page; an existing matching lock is reused.
  useEffect(() => {
    if (!buyer || !offer.data || hold.status !== 'idle') return;
    if (offer.data.hold) { setHold({ status: 'held', hold: offer.data.hold }); return; }
    void lock();
  }, [buyer, offer.data, hold.status, lock]);
  // Release the lock when the buyer leaves without paying.
  useEffect(() => {
    if (!holdId) return;
    const onHide = () => { if (!paid.current) releaseOnExit(holdId); };
    window.addEventListener('pagehide', onHide);
    return () => { window.removeEventListener('pagehide', onHide); if (!paid.current) void api.releaseHold(holdId).catch(() => undefined); };
  }, [holdId]);

  const offerView = offer.data?.offer;
  const plans: OwnlinePlan[] = hold.status === 'held' ? hold.hold.plans : offerView?.plans ?? [];
  const selected = plans.find(plan => plan.days === planDays) ?? plans[0];
  // One key per held number and chosen plan: a retry after a lost response replays the same order instead of charging twice.
  const rentKey = useMemo(() => idempotencyKey(), [hold.status === 'held' ? hold.hold.id : null, selected?.days, selected?.quoteVersion]);
  const monthlyPoints = plans.find(plan => plan.days === 30)?.points ?? null;
  const aligned = Boolean(plans[0]?.firstDays);
  useEffect(() => { if (selected && selected.days !== planDays) setPlanDays(selected.days); }, [selected, planDays]);
  const viewed = useRef<string | null>(null);
  useEffect(() => {
    if (!numberId || offer.loading || session.status === 'loading' || viewed.current === numberId) return;
    viewed.current = numberId;
    const price = selected?.points ?? null;
    const balanceEnough = session.status === 'user' && price !== null ? session.user.pointsBalance >= price : null;
    track('checkout_view', { price, balance_enough: balanceEnough });
  }, [numberId, offer.loading, selected?.points, session]);
  const setPlan = (days: number) => {
    setPlanDays(days);
    const next = new URLSearchParams(window.location.search); next.set('plan', String(days));
    window.history.replaceState(null, '', `${window.location.pathname}?${next}`);
  };

  const pay = async () => {
    if (session.status !== 'user') { go(loginHref(`/buy/checkout?number=${numberId}&plan=${planDays}`)); return; }
    if (hold.status !== 'held' || !selected) return;
    setPaying(true); setPayError(null);
    try {
      const order = await api.rent({ holdId: hold.hold.id, planDays: selected.days, quoteVersion: selected.quoteVersion }, rentKey);
      paid.current = true;
      go(`/buy/result?order=${order.id}`);
    } catch (error) {
      setPayError(error);
      if (error instanceof OwnlineApiError) {
        if (error.code === 'NUMBER_TAKEN') setHold({ status: 'taken', alternatives: takenAlternatives(error) });
        if (error.code === 'HOLD_EXPIRED' || error.code === 'HOLD_NOT_FOUND') setHold({ status: 'expired' });
        if (error.code === 'PRICE_CHANGED') void lock();
        if (error.code === 'INSUFFICIENT_POINTS') { refresh(); if (!isShop) setTopUp(true); }
      }
    } finally { setPaying(false); }
  };

  // A randomly assigned number can be gone before checkout loads; draw another from the same tier (twice at most) instead of a dead end.
  const repick = /^(\d+)-(\d+)$/.exec(params.get('pick') ?? '');
  const repickTries = Number(params.get('try')) || 0;
  const notFound = offer.error instanceof OwnlineApiError && offer.error.code === 'NUMBER_NOT_FOUND';
  const repicking = notFound && Boolean(repick) && repickTries < 2 && !repickFailed;
  useEffect(() => {
    if (!repicking || !repick) return;
    const area = params.get('area');
    api.pick({ minDays: Number(repick[1]), maxDays: Number(repick[2]), ...(area ? { area } : {}) }).then(({ numberId: next }) => {
      if (next === numberId) { setRepickFailed(true); return; }
      go(`/buy/checkout?number=${next}&pick=${repick[0]}${area ? `&area=${encodeURIComponent(area)}` : ''}&try=${repickTries + 1}`);
    }, () => setRepickFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repicking]);

  const shortfall = session.status === 'user' && selected ? Math.max(0, selected.points - session.user.pointsBalance) : 0;
  const lockSpan = useInitialSpan(hold.status === 'held' ? hold.hold.expiresAt : null);
  return <PublicLayout active="buy"><main className="ol-main ol-narrow">
    <Steps current={hold.status === 'held' ? 2 : 1} />
    <div className="ol-page-head"><div><h1>{L('确认订阅订单', 'Confirm subscription order')}</h1><p>{L('选择订阅周期，完成后立即开通您的美区云端工作号码与消息收件箱。', 'Choose a subscription term to activate your dedicated US cloud number and inbox right away.')}</p></div><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/buy">{L('← 换个号码', '← Pick another number')}</a></div>
    {repicking ? <Loading /> : offer.error && !offer.loading && session.status !== 'loading' && offer.error instanceof OwnlineApiError && offer.error.code === 'NUMBER_NOT_FOUND' ? <Card title={L('这个号码已经被买走或下架了', 'This number has been taken or removed')}>
      <p className="ol-muted">{L('号码列表每次打开都会刷新，回去挑一个还能选的号码吧。', 'The list refreshes every time you open it — go back and pick one that\'s still available.')}</p>
      <div className="ol-row" style={{ marginTop: 14 }}><a className="ol-btn ol-btn-primary ol-btn-sm" href="/buy">{L('重新选号', 'Pick again')}</a><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/">{L('返回首页', 'Back to home')}</a></div>
    </Card> : offer.error && !offer.loading && session.status !== 'loading' ? <ErrorBox error={offer.error} onRetry={offer.reload} /> : !offerView ? <Loading /> : <div className="ol-stack">
      {hold.status === 'taken' ? <Card title={L('这个号码刚刚被别人买走了', 'Someone just took this number')}>
        <p className="ol-muted">{L('换一个号码试试：', 'Try another number:')}</p>
        <div className="ol-choice-grid" style={{ marginTop: 12 }}>{hold.alternatives.map(item =>
          <a key={item.id} className="ol-choice" href={`/buy/checkout?number=${item.id}&plan=${planDays}`}><span className="ol-number">{formatPhone(item.number)}</span></a>)}</div>
        {!hold.alternatives.length && <p className="ol-muted">{L('暂时没有其他号码了。', 'No other numbers right now.')}</p>}
        <div className="ol-row" style={{ marginTop: 14 }}><a className="ol-btn ol-btn-ghost ol-btn-sm" href="/buy">{L('回到号码列表', 'Back to the list')}</a></div>
      </Card> : <>
        <NumberSummary number={offerView.number.number} />
        <Card title={L('选择时长', 'Choose a duration')}>
          {aligned && <p className="ol-muted" style={{ marginBottom: 12 }}>{L(`这个号码本期还剩 ${plans[0]!.firstDays} 天，可以只买剩下的天数，也可以顺便加购。到期后按月续费。`, `This number has ${plans[0]!.firstDays} days left in its current period. Buy just those days or add more now; renew monthly afterwards.`)}</p>}
          <div className="ol-choice-grid">{plans.map(plan => {
            if (plan.firstDays) return <button key={plan.days} type="button" className="ol-choice" aria-pressed={selected?.days === plan.days} onClick={() => setPlan(plan.days)}>
              <strong>{plan.addDays ? L(`${plan.firstDays} + ${plan.addDays} 天`, `${plan.firstDays} + ${plan.addDays} days`) : L(`剩余 ${plan.firstDays} 天`, `${plan.firstDays} days left`)}</strong>
              <small className="ol-mono">{usd(plan.points)}</small>
              <small>{plan.addDays ? L(`共 ${plan.days} 天`, `${plan.days} days in total`) : L('只买本期剩下的天数', 'Just the days left')}</small>
            </button>;
            const discount = savingsPercent(plan, monthlyPoints);
            return <button key={plan.days} type="button" className="ol-choice" aria-pressed={selected?.days === plan.days} onClick={() => setPlan(plan.days)}>
              <strong>{plan.days} {L('天', 'days')}</strong><small className="ol-mono">{usd(plan.points)}</small>
              <small>{L('折合 30 天', 'Per 30 days')} {usd(monthlyEquivalent(plan.points, plan.days))}</small>
              {plan.days > 30 && discount !== null && discount > 0 && <Pill tone="ok">{L(`省 ${discount}%`, `Save ${discount}%`)}</Pill>}
            </button>;
          })}</div>
          {!plans.length && <Notice tone="warn">{L('这个号码剩余有效期不足，暂时不能购买。', 'This number doesn\'t have enough validity left to buy right now.')}</Notice>}
          <div style={{ marginTop: 14 }}><QuotaLine quota={offerView.quota} /></div>
        </Card>
        <Card title={L('支付', 'Payment')}>
          {session.status === 'loading' ? <Loading /> : session.status !== 'user' ? (
            isShop ? <>
              <p className="ol-muted">{L('支付前需要登录或注册，完成后会回到这一页继续。', 'Sign in or sign up to pay — you\'ll come right back to this page.')}</p>
              <div className="ol-row" style={{ marginTop: 14 }}><Button size="lg" disabled={!selected} onClick={pay}>{L('去支付', 'Continue to pay')}</Button></div>
            </> : <>
              <p className="ol-muted" style={{ marginBottom: 14 }}>{L('输入邮箱收一个 6 位验证码即可锁定号码并继续付款，新邮箱会自动开通账号，无需离开本页。', 'Enter your email for a 6-digit code to hold this number and pay — new emails open an account automatically without leaving this page.')}</p>
              <EmailSignInForm
                redirectTo={`/buy/checkout?number=${numberId}&plan=${planDays}`}
                showPasswordLink
                onSignedIn={signedIn => {
                  setExpectedUser(signedIn.id);
                  refresh();
                }}
              />
            </>
          ) : !buyer ? <Notice tone="warn">{L('请使用本站买家账号购买。代理和管理员账号不能下单。', 'Please use a buyer account. Agent and admin accounts can\'t place orders.')}</Notice> : <>
            {hold.status === 'locking' && <Loading label={L('正在为你锁定号码', 'Holding the number for you')} />}
            {hold.status === 'error' && <ErrorBox error={hold.error} onRetry={() => void lock()} />}
            {hold.status === 'expired' && <>
              <Notice tone="warn">{L('锁定已超时，号码已释放。', 'Your hold expired and the number was released.')}<Button size="sm" variant="ghost" onClick={() => void lock()} style={{ marginLeft: 8 }}>{L('重新锁定', 'Hold again')}</Button></Notice>
              {!isShop && <Button size="sm" variant="ghost" onClick={() => setTopUp(true)}>{L('前往在线付款或查询订单', 'Pay online or check order status')}</Button>}
            </>}
            {hold.status === 'held' && <>
              <div className="ol-lock-panel" role="status">
                <Seal chars={L("已保留", "HELD")} size={52} stamp />
                <p>{L('这个号码已为你保留', 'This number is reserved for you for')} <Countdown until={hold.hold.expiresAt} onExpire={() => setHold({ status: 'expired' })} />{L('。倒计时结束前付款即可，这段时间别人买不走；超时后号码会重新开放。', '. Pay before the timer runs out — no one else can take it meanwhile. After that it goes back on sale.')}</p>
                <Incense until={hold.hold.expiresAt} total={lockSpan} />
              </div>
              <dl className="ol-kv" style={{ marginTop: 14 }}>
                <dt>{L('号码', 'Number')}</dt><dd className="ol-mono">{formatPhone(hold.hold.number)}</dd>
                <dt>{L('时长', 'Duration')}</dt><dd>{selected?.days} {L('天', 'days')}{selected?.addDays ? L(`（剩余 ${selected.firstDays} + 加购 ${selected.addDays}）`, ` (${selected.firstDays} left + ${selected.addDays} added)`) : ''}</dd>
                <dt>{L('锁号 10 分钟', '10-minute hold')}</dt><dd>{L('免费', 'Free')}</dd>
                <dt>{L('待结算金额', 'Available plan credit')}</dt><dd className="ol-mono">{usd(session.user.pointsBalance)}</dd>
                {selected && session.user.pointsBalance >= selected.points && <><dt>{L('扣减后剩余', 'Remaining after order')}</dt><dd className="ol-mono">{usd(session.user.pointsBalance - selected.points)}</dd></>}
              </dl>
              <div className="ol-total"><span>{L('应付套餐总额', 'Plan total')}</span><b>{selected ? usd(selected.points) : '—'}<small className="ol-total-unit">USD</small></b></div>
              {shortfall > 0 ? <div style={{ marginTop: 12 }}><Notice tone="bad">{L('尚需在线支付', 'Amount due')}: {usd(shortfall)} USD{L('。', '. ')}{isShop ? L('本店不在线收款，请联系店主处理结算。', 'Payment for this storefront is handled off-site by the store owner.') : L('支持在线安全支付，企业或老客户亦可发送邮件至 support@getownline.com 申请人工/银行转账续费。', 'Pay via secure online checkout, or email support@getownline.com for manual invoice/bank transfer renewal.')}</Notice></div>
                : payError && !(payError instanceof OwnlineApiError && payError.code === 'INSUFFICIENT_POINTS') ? <div style={{ marginTop: 12 }}><Notice tone="bad">{errorText(payError)}</Notice></div> : null}
              <div className="ol-row" style={{ marginTop: 16 }}>{shortfall > 0 && !isShop
                ? <Button size="lg" disabled={!selected} onClick={() => setTopUp(true)}>{L(`在线支付 ${usd(shortfall)} USD`, `Pay ${usd(shortfall)} USD online`)}</Button>
                : <Button size="lg" disabled={paying || !selected || shortfall > 0} onClick={pay}>{paying ? L('正在支付…', 'Paying…') : L(`确认开通 ${selected ? usd(selected.points) : ''} USD`, `Confirm & pay ${selected ? usd(selected.points) : ''} USD`)}</Button>}</div>
            </>}
          </>}
        </Card>
      </>}
    </div>}
    {topUp && session.status === 'user' && buyer && !isShop && <QuickTopUp userId={session.user.id} shortfall={hold.status === 'held' ? shortfall : 0} onClose={closeTopUp} onCredited={refresh} />}
  </main></PublicLayout>;
}
