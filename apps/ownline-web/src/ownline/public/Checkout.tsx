import { useCallback, useEffect, useRef, useState } from 'react';
import type { OwnlineHold, OwnlinePlan } from '@linepool/contracts/ownline';
import { api, errorText, OwnlineApiError, takenAlternatives } from '../api';
import { loginHref, useSession } from '../session';
import { Button, Card, Countdown, ErrorBox, Loading, Notice, formatPhone, go, useLoad, useTitle } from '../ui';
import { NumberSummary, Steps } from './Buy';
import { PublicLayout } from './PublicLayout';
import { QuotaLine } from '../buyer/Quota';
import { Incense, Seal, useInitialSpan } from '../ink';

type HoldState = { status: 'idle' } | { status: 'locking' } | { status: 'held'; hold: OwnlineHold } | { status: 'expired' }
  | { status: 'taken'; alternatives: { id: string; number: string }[] } | { status: 'error'; error: unknown };

function releaseOnExit(id: string) {
  // Best effort while the page unloads; the server releases it after ten minutes anyway (P6).
  try { void fetch(`/api/ownline/holds/${encodeURIComponent(id)}`, { method: 'DELETE', keepalive: true, credentials: 'same-origin' }); } catch { /* ignore */ }
}

/** /buy/checkout?number=<id>&plan=<7|30> — plan choice, lock countdown after login, and payment with points. */
export default function Checkout() {
  useTitle('确认订单');
  const params = new URLSearchParams(window.location.search);
  const numberId = params.get('number') ?? '';
  const { session, refresh } = useSession();
  const offer = useLoad(signal => api.numberOffer(numberId, signal), [numberId]);
  const [planDays, setPlanDays] = useState<number>(Number(params.get('plan')) || 30);
  const [hold, setHold] = useState<HoldState>({ status: 'idle' });
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<unknown>(null);
  const paid = useRef(false);
  const holdId = hold.status === 'held' ? hold.hold.id : null;
  const buyer = session.status === 'user' && session.user.authKind === 'LOCAL' && session.user.role !== 'ADMIN';

  const lock = useCallback(async () => {
    setHold({ status: 'locking' }); setPayError(null);
    try { setHold({ status: 'held', hold: await api.hold({ numberId }) }); }
    catch (error) {
      if (error instanceof OwnlineApiError && error.code === 'NUMBER_TAKEN') setHold({ status: 'taken', alternatives: takenAlternatives(error) });
      else setHold({ status: 'error', error });
    }
  }, [numberId]);

  // P6: the number is locked when a signed-in buyer reaches this page.
  useEffect(() => { if (buyer && offer.data && hold.status === 'idle') void lock(); }, [buyer, offer.data, hold.status, lock]);
  // Release the lock when the buyer leaves without paying.
  useEffect(() => {
    if (!holdId) return;
    const onHide = () => { if (!paid.current) releaseOnExit(holdId); };
    window.addEventListener('pagehide', onHide);
    return () => { window.removeEventListener('pagehide', onHide); if (!paid.current) void api.releaseHold(holdId).catch(() => undefined); };
  }, [holdId]);

  const plans: { days: number; points: number; quoteVersion?: number }[] = hold.status === 'held' ? hold.hold.plans : offer.data?.plans ?? [];
  const selected = plans.find(plan => plan.days === planDays) ?? plans[plans.length - 1];
  useEffect(() => { if (selected && selected.days !== planDays) setPlanDays(selected.days); }, [selected, planDays]);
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
      const order = await api.rent({ holdId: hold.hold.id, planDays: selected.days as 7 | 30, quoteVersion: (selected as OwnlinePlan).quoteVersion });
      paid.current = true;
      go(`/buy/result?order=${order.id}`);
    } catch (error) {
      setPayError(error);
      if (error instanceof OwnlineApiError) {
        if (error.code === 'NUMBER_TAKEN') setHold({ status: 'taken', alternatives: takenAlternatives(error) });
        if (error.code === 'HOLD_EXPIRED' || error.code === 'HOLD_NOT_FOUND') setHold({ status: 'expired' });
        if (error.code === 'PRICE_CHANGED') void lock();
        if (error.code === 'INSUFFICIENT_POINTS') refresh();
      }
    } finally { setPaying(false); }
  };

  const area = offer.data?.number.area;
  const lockSpan = useInitialSpan(hold.status === 'held' ? hold.hold.expiresAt : null);
  return <PublicLayout active="buy"><main className="ol-main ol-narrow">
    <Steps current={hold.status === 'held' ? 4 : 3} />
    <div className="ol-page-head"><div><h1>确认订单</h1><p>选择时长，确认后用积分支付。</p></div>{area && <a className="ol-btn ol-btn-quiet ol-btn-sm" href={`/buy/us/${area}`}>← 换个号码</a>}</div>
    {offer.error instanceof OwnlineApiError && offer.error.code === 'NUMBER_NOT_FOUND' ? <Card title="这个号码已经被买走或下架了">
      <p className="ol-muted">号码列表每次打开都会刷新，回去挑一个还能选的号码吧。</p>
      <div className="ol-row" style={{ marginTop: 14 }}><a className="ol-btn ol-btn-primary ol-btn-sm" href="/buy/us">重新选号</a><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/">返回首页</a></div>
    </Card> : offer.error ? <ErrorBox error={offer.error} onRetry={offer.reload} /> : offer.loading && !offer.data ? <Loading /> : offer.data && <div className="ol-stack">
      {hold.status === 'taken' ? <Card title="这个号码刚刚被别人买走了">
        <p className="ol-muted">换一个同区号的号码试试：</p>
        <div className="ol-choice-grid" style={{ marginTop: 12 }}>{hold.alternatives.map(item =>
          <a key={item.id} className="ol-choice" href={`/buy/checkout?number=${item.id}&plan=${planDays}`}><span className="ol-number">{formatPhone(item.number)}</span></a>)}</div>
        {!hold.alternatives.length && <p className="ol-muted">这个区号暂时没有其他号码了。</p>}
        <div className="ol-row" style={{ marginTop: 14 }}><a className="ol-btn ol-btn-ghost ol-btn-sm" href={`/buy/us/${area}`}>回到号码列表</a></div>
      </Card> : <>
        <NumberSummary number={offer.data.number.number} />
        <Card title="选择时长">
          <div className="ol-choice-grid">{plans.map(plan => <button key={plan.days} type="button" className="ol-choice" aria-pressed={selected?.days === plan.days} onClick={() => setPlan(plan.days)}>
            <strong>{plan.days} 天</strong><small className="ol-mono">{plan.points} 积分</small></button>)}</div>
          {!plans.length && <Notice tone="warn">这个号码剩余有效期不足，暂时不能购买。</Notice>}
          <div style={{ marginTop: 14 }}><QuotaLine quota={offer.data.quota} /></div>
        </Card>
        <Card title="支付">
          {session.status === 'loading' ? <Loading /> : session.status !== 'user' ? <>
            <p className="ol-muted">支付前需要登录或注册，完成后会回到这一页继续。</p>
            <div className="ol-row" style={{ marginTop: 14 }}><Button size="lg" disabled={!selected} onClick={pay}>去支付</Button></div>
          </> : !buyer ? <Notice tone="warn">请使用本站买家账号购买。代理和管理员账号不能下单。</Notice> : <>
            {hold.status === 'locking' && <Loading label="正在为你锁定号码" />}
            {hold.status === 'error' && <ErrorBox error={hold.error} onRetry={() => void lock()} />}
            {hold.status === 'expired' && <Notice tone="warn">锁定已超时，号码已释放。<Button size="sm" variant="ghost" onClick={() => void lock()} style={{ marginLeft: 8 }}>重新锁定</Button></Notice>}
            {hold.status === 'held' && <>
              <div className="ol-lock-panel" role="status">
                <Seal chars="已锁" size={52} stamp />
                <p>号码已为你锁定，剩余 <Countdown until={hold.hold.expiresAt} onExpire={() => setHold({ status: 'expired' })} />，香燃尽前完成支付，超时自动释放。</p>
                <Incense until={hold.hold.expiresAt} total={lockSpan} />
              </div>
              <dl className="ol-kv" style={{ marginTop: 14 }}>
                <dt>号码</dt><dd className="ol-mono">{formatPhone(hold.hold.number)}</dd>
                <dt>时长</dt><dd>{selected?.days} 天</dd>
                <dt>应付</dt><dd className="ol-mono">{selected?.points} 积分</dd>
                <dt>当前余额</dt><dd className="ol-mono">{session.user.pointsBalance} 积分</dd>
              </dl>
              {payError ? <div style={{ marginTop: 12 }}>{payError instanceof OwnlineApiError && payError.code === 'INSUFFICIENT_POINTS'
                ? <Notice tone="bad">积分不足：还差 {Math.max(0, (selected?.points ?? 0) - session.user.pointsBalance)} 积分。内测期间积分由官方发放，请联系客服。</Notice>
                : <Notice tone="bad">{errorText(payError)}</Notice>}</div> : null}
              <div className="ol-row" style={{ marginTop: 16 }}><Button size="lg" disabled={paying || !selected} onClick={pay}>{paying ? '正在支付…' : `支付 ${selected?.points ?? ''} 积分`}</Button></div>
            </>}
          </>}
        </Card>
      </>}
    </div>}
  </main></PublicLayout>;
}
