import { useState, type ReactNode } from 'react';
import { Gift, Smartphone, Ticket } from 'lucide-react';
import { OwnlineApiError, api, errorText, type CampaignStatus } from '../api';
import { Button, Notice, formatPhone, go, useLoad } from '../ui';
import { Panel } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';
import { useSiteBrand, useTurnstileSiteKey } from '../site';
import { TurnstileWidget } from '../Turnstile';
import { track } from '../analytics';

/**
 * Launch campaigns on the buyer console (official site only): the free trial number, gift-code redemption and the
 * first top-up bonus. Each part shows only while the admin console has it switched on.
 */
export function CampaignStrip({ onChanged }: { onChanged: () => void }) {
  const { isShop } = useSiteBrand();
  const state = useLoad(signal => isShop ? Promise.resolve(null) : api.campaigns(signal).catch(() => null), [isShop]);
  const c = state.data;
  if (!c) return null;
  const trial = c.trial.enabled && c.trial.eligible;
  if (!trial && !c.giftCodes.enabled && !(c.firstTopup.enabled && !c.firstTopup.used)) return null;
  return <div className="ob-campaigns">
    {trial && <TrialCard trial={c.trial} onDone={() => { state.reload(); onChanged(); }} onRefresh={state.reload} />}
    {c.giftCodes.enabled && <RedeemCard onDone={onChanged} />}
    {c.firstTopup.enabled && !c.firstTopup.used && c.firstTopup.bonusPoints > 0 && <Panel>
      <div className="ob-camp"><span className="ob-camp-icon"><Gift size={18} aria-hidden="true" /></span>
        <b>{L(`首单满 ${usd(c.firstTopup.minPoints)} 享 ${usd(c.firstTopup.bonusPoints)} 订阅抵扣`, `First order ${usd(c.firstTopup.minPoints)}+ gets ${usd(c.firstTopup.bonusPoints)} credit`)}</b>
        <p>{L('首次套餐结算达标即可获赠订阅抵扣金，可用于新购或续订美区工作号码。', 'Your first qualifying order grants promotional credit toward new plans or renewals.')}</p>
        <div className="ob-camp-act"><a className="ol-btn ol-btn-ghost ol-btn-sm" href="/app/points#recharge" onClick={event => {
          const target = document.getElementById('recharge');
          if (target) { event.preventDefault(); target.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
        }}>{L('前往账单结算', 'Go to billing')}</a></div></div>
    </Panel>}
  </div>;
}

function TrialCard({ trial, onDone, onRefresh }: { trial: CampaignStatus['trial']; onDone: () => void; onRefresh: () => void }) {
  const turnstileSiteKey = useTurnstileSiteKey();
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const resetTurnstile = () => { setTurnstileToken(null); setTurnstileReset(n => n + 1); };
  const [state, setState] = useState<{ busy: boolean; error?: unknown; number?: string }>({ busy: false });
  const claim = async () => {
    if (turnstileSiteKey && !turnstileToken) {
      setState({ busy: false, error: new OwnlineApiError(400, 'TURNSTILE_REQUIRED', 'Human verification required') });
      return;
    }
    track('cta_click', { button: 'claim_trial', position: 'buyer_home' });
    setState({ busy: true });
    try {
      const order = await api.claimTrial(turnstileToken ?? undefined);
      setState({ busy: false, number: order.number });
      onDone();
    } catch (error) {
      setState({ busy: false, error });
      if (turnstileSiteKey) resetTurnstile();
      if (error instanceof OwnlineApiError && (error.code === 'TRIAL_SOLD_OUT' || error.code === 'TRIAL_TODAY_SOLD_OUT')) onRefresh();
    }
  };
  const noneLeft = trial.leftTotal <= 0;
  const out = noneLeft || trial.leftToday <= 0;
  return <Panel>
    <div className="ob-camp"><span className="ob-camp-icon"><Smartphone size={18} aria-hidden="true" /></span>
      <b>{L('免费领一个体验号', 'Claim a free trial number')}</b>
      {trial.days && <p>{noneLeft
        ? L(`剩 ${trial.days.min}–${trial.days.max} 天的美区云端工作号，快速体验网页收件箱与转发。当前暂无可领取名额。`, `A US cloud number with ${trial.days.min}–${trial.days.max} days left to test the web inbox and forwarding. No trial slots left right now.`)
        : L(`剩 ${trial.days.min}–${trial.days.max} 天的美区云端工作号，快速体验网页收件箱与转发。今天还剩 ${trial.leftToday} 个。`, `A US cloud number with ${trial.days.min}–${trial.days.max} days left to test the web inbox and forwarding. ${trial.leftToday} left today.`)}</p>}
      {!out && !state.number && <TurnstileWidget siteKey={turnstileSiteKey} resetKey={turnstileReset} language={L('zh-cn', 'en')}
        onToken={token => {
          setTurnstileToken(token);
          if (token) setState(prev => prev.error instanceof OwnlineApiError && prev.error.code === 'TURNSTILE_REQUIRED' ? { ...prev, error: undefined } : prev);
        }} />}
      <div className="ob-camp-act">
        {state.number ? <>
          <Notice tone="good">{L(`已领取 ${formatPhone(state.number)}`, `Claimed ${formatPhone(state.number)}`)}</Notice>
          <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/app/numbers" onClick={event => { event.preventDefault(); go('/app/numbers'); }}>{L('去看号码', 'See the number')}</a>
        </> : <Button size="sm" disabled={state.busy || out} onClick={() => void claim()}>
          {noneLeft ? L('暂时领完了', 'None available right now') : out ? L('今天已领完，明天再来', 'Gone for today, come back tomorrow') : state.busy ? L('正在领取…', 'Claiming…') : L('免费领取', 'Claim for free')}</Button>}
      </div>
      {state.error ? <div className="ob-camp-act"><Notice tone="bad">{errorText(state.error)}</Notice></div> : null}
    </div>
  </Panel>;
}

/** Gift-code redemption state, shared by the campaign card and the balance page's inline "有兑换码？" row. */
function useRedeem(onDone: () => void) {
  const [code, setCode] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown; points?: number }>({ busy: false });
  const submit = async () => {
    setState({ busy: true });
    try {
      const result = await api.redeemGift(code.trim());
      setState({ busy: false, points: result.points });
      setCode('');
      onDone();
    } catch (error) { setState({ busy: false, error }); }
  };
  return { code, setCode, state, submit };
}

/** Balance page: inline gift-code redemption bar, either self-toggled or controlled by the wallet strip. */
export function RedeemInline({ onDone, aside, open: controlledOpen, onClose }: { onDone: () => void; aside?: ReactNode; open?: boolean; onClose?: () => void }) {
  const [innerOpen, setInnerOpen] = useState(false);
  const controlled = controlledOpen !== undefined;
  const open = controlled ? controlledOpen : innerOpen;
  const { code, setCode, state, submit } = useRedeem(onDone);
  if (controlled && !open && !state.points && !state.error) return null;
  return <div className="ob-redeem" data-open={open || undefined} data-controlled={controlled || undefined}>
    {!controlled && <div className="ob-redeem-row">
      <button type="button" className="ob-textlink" aria-expanded={open} aria-controls="ob-redeem-form" onClick={() => setInnerOpen(value => !value)}>
        <Ticket size={14} aria-hidden="true" />{L('有兑换码？', 'Have a gift code?')}</button>
      {aside}
    </div>}
    {open && <form id="ob-redeem-form" className="ob-redeem-form" onSubmit={event => { event.preventDefault(); if (code.trim()) void submit(); }}>
      <span className="ob-redeem-input">
        <Ticket size={15} aria-hidden="true" />
        <input value={code} maxLength={32} autoCapitalize="characters" autoFocus placeholder={L('输入礼品卡 / 兑换码', 'Enter gift code')}
          onChange={event => setCode(event.target.value)} aria-label={L('兑换码', 'Gift code')} />
      </span>
      <button type="submit" className="ob-redeem-submit" disabled={state.busy || !code.trim()}>{state.busy ? L('兑换中…', 'Redeeming…') : L('立即兑换', 'Redeem')}</button>
      {onClose && <button type="button" className="ob-redeem-cancel" onClick={onClose}>{L('取消', 'Cancel')}</button>}
    </form>}
    {open && <p className="ob-redeem-hint">{L('活动或客服发的兑换码，兑换后计入赠送金，消费时优先抵扣。', 'Codes from promotions or support are added as bonus funds and spent first.')}</p>}
    {state.points ? <Notice tone="good">{L(`已到账 ${usd(state.points)} 赠送金`, `${usd(state.points)} bonus added`)}</Notice> : null}
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </div>;
}

export function RedeemCard({ onDone }: { onDone: () => void }) {
  const { code, setCode, state, submit } = useRedeem(onDone);
  return <Panel>
    <form className="ob-camp" onSubmit={event => { event.preventDefault(); if (code.trim()) void submit(); }}>
      <span className="ob-camp-icon"><Ticket size={18} aria-hidden="true" /></span>
      <b>{L('兑换码', 'Gift code')}</b>
      <p>{L('活动或客服发的兑换码，兑换后计入赠送金。', 'Codes from promotions or support are added as bonus funds.')}</p>
      <div className="ob-camp-form">
        <input className="ol-input" value={code} maxLength={32} autoCapitalize="characters" placeholder={L('输入兑换码', 'Enter a code')}
          onChange={event => setCode(event.target.value)} aria-label={L('兑换码', 'Gift code')} />
        <Button size="sm" type="submit" disabled={state.busy || !code.trim()}>{state.busy ? L('兑换中…', 'Redeeming…') : L('兑换', 'Redeem')}</Button>
      </div>
      {state.points ? <div className="ob-camp-act"><Notice tone="good">{L(`已到账 ${usd(state.points)} 赠送金`, `${usd(state.points)} bonus added`)}</Notice></div> : null}
      {state.error ? <div className="ob-camp-act"><Notice tone="bad">{errorText(state.error)}</Notice></div> : null}
    </form>
  </Panel>;
}
