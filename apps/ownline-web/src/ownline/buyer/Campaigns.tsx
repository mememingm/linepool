import { useState } from 'react';
import { Gift, Smartphone, Ticket } from 'lucide-react';
import { api, errorText, type CampaignStatus } from '../api';
import { Button, Notice, formatPhone, go, useLoad } from '../ui';
import { Panel } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';
import { useSiteBrand } from '../site';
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
  return <div className="ob-campaigns" style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))', marginBottom: 16 }}>
    {trial && <TrialCard trial={c.trial} onDone={() => { state.reload(); onChanged(); }} />}
    {c.giftCodes.enabled && <RedeemCard onDone={onChanged} />}
    {c.firstTopup.enabled && !c.firstTopup.used && c.firstTopup.bonusPoints > 0 && <Panel>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}><Gift size={18} aria-hidden="true" />
        <div><b>{L(`首充满 ${usd(c.firstTopup.minPoints)} 送 ${usd(c.firstTopup.bonusPoints)}`, `Top up ${usd(c.firstTopup.minPoints)}+, get ${usd(c.firstTopup.bonusPoints)} free`)}</b>
          <div className="ol-muted" style={{ fontSize: 13, marginTop: 4 }}>{L('第一次充值达到金额即到账赠送金，可直接用来开卡。', 'Your first top-up of that amount adds bonus you can spend on a number.')}</div>
          <a className="ol-btn ol-btn-ghost ol-btn-sm" style={{ marginTop: 10 }} href="/app/points">{L('去充值', 'Top up')}</a></div></div>
    </Panel>}
  </div>;
}

function TrialCard({ trial, onDone }: { trial: CampaignStatus['trial']; onDone: () => void }) {
  const [state, setState] = useState<{ busy: boolean; error?: unknown; number?: string }>({ busy: false });
  const claim = async () => {
    track('cta_click', { button: 'claim_trial', position: 'buyer_home' });
    setState({ busy: true });
    try {
      const order = await api.claimTrial();
      setState({ busy: false, number: order.number });
      onDone();
    } catch (error) { setState({ busy: false, error }); }
  };
  const out = trial.leftToday <= 0;
  return <Panel>
    <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}><Smartphone size={18} aria-hidden="true" />
      <div style={{ flex: 1 }}>
        <b>{L('免费领一个体验号', 'Claim a free trial number')}</b>
        <div className="ol-muted" style={{ fontSize: 13, marginTop: 4 }}>{trial.days
          ? L(`剩 ${trial.days.min}–${trial.days.max} 天的美国号码，收验证码试试。今天还剩 ${trial.leftToday} 个。`, `A US number with ${trial.days.min}–${trial.days.max} days left to try receiving codes. ${trial.leftToday} left today.`)
          : null}</div>
        {state.number ? <Notice tone="good">{L(`已领取 ${formatPhone(state.number)}`, `Claimed ${formatPhone(state.number)}`)}</Notice>
          : <Button size="sm" style={{ marginTop: 10 }} disabled={state.busy || out} onClick={() => void claim()}>
            {out ? L('今天已领完，明天再来', 'Gone for today, come back tomorrow') : state.busy ? L('正在领取…', 'Claiming…') : L('免费领取', 'Claim for free')}</Button>}
        {state.number && <a className="ol-btn ol-btn-ghost ol-btn-sm" style={{ marginTop: 8 }} href="/app/numbers" onClick={event => { event.preventDefault(); go('/app/numbers'); }}>{L('去看号码', 'See the number')}</a>}
        {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
      </div></div>
  </Panel>;
}

export function RedeemCard({ onDone }: { onDone: () => void }) {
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
  return <Panel>
    <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}><Ticket size={18} aria-hidden="true" />
      <form style={{ flex: 1 }} onSubmit={event => { event.preventDefault(); if (code.trim()) void submit(); }}>
        <b>{L('兑换码', 'Gift code')}</b>
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <input className="ol-input" value={code} maxLength={32} autoCapitalize="characters" placeholder={L('输入兑换码', 'Enter a code')}
            onChange={event => setCode(event.target.value)} aria-label={L('兑换码', 'Gift code')} />
          <Button size="sm" type="submit" disabled={state.busy || !code.trim()}>{state.busy ? L('兑换中…', 'Redeeming…') : L('兑换', 'Redeem')}</Button>
        </div>
        {state.points ? <Notice tone="good">{L(`已到账 ${usd(state.points)} 赠送金`, `${usd(state.points)} bonus added`)}</Notice> : null}
        {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
      </form></div>
  </Panel>;
}
