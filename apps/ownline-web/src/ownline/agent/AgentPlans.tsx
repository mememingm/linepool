import { useEffect, useState } from 'react';
import { CalendarClock, Store } from 'lucide-react';
import type { OwnlineAgentPlan, OwnlineAgentPlanInput } from '@linepool/contracts/ownline';
import { api, errorText, OwnlineApiError } from '../api';
import { Button, ErrorBox, Modal, Notice, useLoad, useTitle } from '../ui';
import { Empty, PageHead, Panel, Pill, SkeletonRows } from '../console/kit';
import { exceedsMonthlyTotal, monthlyEquivalent } from '../plan-pricing';
import { L } from '../i18n';
import { centsFromInput, dollarsForInput, usd } from '../money';

type PlanKind = 'rental' | 'hold';

export function AgentPlansPage() {
  useTitle(L('套餐定价', 'Plan pricing'));
  const rental = useLoad(signal => api.agentPlans(signal));
  const hold = useLoad(signal => api.agentHoldPlans(signal));
  const noShop = [rental.error, hold.error].some(error => error instanceof OwnlineApiError && error.code === 'SHOP_NOT_OPEN');
  return <>
    <PageHead eyebrow={L('店铺', 'Shop')} title={L('套餐定价', 'Plan pricing')} lead={L('为已开放的租用和保号时长设置价格（美元）。', 'Set US dollar prices for durations enabled for rentals and number holds.')} />
    {noShop ? <Panel><Empty icon={Store} title={L('还没有开店', 'No shop yet')} desc={L('开店后才能给租用和保号套餐定价。', 'Open your shop first to set rental and hold prices.')}
      action={<a className="ol-btn ol-btn-primary ol-btn-md" href="/agent/settings">{L('去开店', 'Open shop')}</a>} /></Panel> : <div className="oc-grid">
      <PlanEditor kind="rental" plans={rental.data} loading={rental.loading} error={rental.error} reload={rental.reload} />
      <PlanEditor kind="hold" plans={hold.data} loading={hold.loading} error={hold.error} reload={hold.reload} />
    </div>}
  </>;
}

function PlanEditor({ kind, plans, loading, error, reload }: { kind: PlanKind; plans?: OwnlineAgentPlan[]; loading: boolean; error: unknown; reload: () => void }) {
  const [busyDays, setBusyDays] = useState<number | null>(null);
  const [savedDays, setSavedDays] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [errorDays, setErrorDays] = useState<number | null>(null);
  const [pending, setPending] = useState<{ days: number; input: OwnlineAgentPlanInput } | null>(null);
  const isHold = kind === 'hold';
  const baseline = plans?.find(plan => plan.days === 30 && plan.points !== null)?.points ?? null;
  const save = async (days: number, input: OwnlineAgentPlanInput) => {
    const current = plans?.find(plan => plan.days === days);
    if (!current?.enabledByPlatform) return;
    setBusyDays(days); setSavedDays(null); setSaveError(null); setErrorDays(null);
    try {
      if (isHold) await api.updateAgentHoldPlan(days, input);
      else await api.updateAgentPlan(days, input);
      setSavedDays(days); reload();
    } catch (failure) { setSaveError(failure); setErrorDays(days); }
    finally { setBusyDays(null); setPending(null); }
  };
  const requestSave = (days: number, input: OwnlineAgentPlanInput) => {
    const current = plans?.find(plan => plan.days === days);
    if (current && current.points !== null && current.points !== input.points) setPending({ days, input });
    else void save(days, input);
  };
  return <Panel span={6} title={isHold ? L('保号定价', 'Number hold pricing') : L('租用套餐定价', 'Rental plan pricing')}
    desc={isHold ? L('只可为管理员已开放的保号天数定价。保号不增加收码时间。', 'Prices can be set only for durations enabled by an administrator. Holds do not add receiving time.') : L('每个已开放时长均可单独定价。长周期价格会折算为 30 天，并与按月累计价格比较。', 'Set each enabled duration independently. Long plans show their 30-day equivalent and a comparison with buying monthly.')}> 
    {error ? <ErrorBox error={error} onRetry={reload} /> : loading && !plans ? <SkeletonRows rows={4} /> : !plans?.length ? <Empty icon={CalendarClock} title={isHold ? L('暂无保号时长', 'No hold durations') : L('暂无租用时长', 'No rental durations')} /> : <div className="ol-stack">
      {plans.map(plan => <PlanPriceRow key={plan.days} plan={plan} kind={kind} monthlyPoints={baseline} busy={busyDays === plan.days} saved={savedDays === plan.days} saveError={errorDays === plan.days ? saveError : null} onSave={input => requestSave(plan.days, input)} />)}
    </div>}
    {pending && <Modal title={L('确认修改套餐价格', 'Confirm plan price change')} desc={L('未付款买家需要重新确认新价格。', 'Buyers who have not paid need to confirm the new price.')}
      onClose={() => busyDays === null && setPending(null)} footer={<><Button variant="ghost" disabled={busyDays !== null} onClick={() => setPending(null)}>{L('返回修改', 'Back')}</Button><Button disabled={busyDays !== null} onClick={() => void save(pending.days, pending.input)}>{L('确认并保存', 'Confirm and save')}</Button></>}>
      <Notice tone="warn">{L('改价后，未付款买家需要重新确认新价格。', 'After a price change, buyers who have not paid need to confirm the new price.')}</Notice>
    </Modal>}
  </Panel>;
}

function PlanPriceRow({ plan, kind, monthlyPoints, busy, saved, saveError, onSave }: {
  plan: OwnlineAgentPlan; kind: PlanKind; monthlyPoints: number | null; busy: boolean; saved: boolean; saveError: unknown; onSave: (input: OwnlineAgentPlanInput) => void;
}) {
  const [points, setPoints] = useState(dollarsForInput(plan.points));
  const [active, setActive] = useState(plan.active);
  useEffect(() => { setPoints(dollarsForInput(plan.points)); setActive(plan.active); }, [plan.points, plan.active]);
  const value = centsFromInput(points) ?? 0;
  const valid = Number.isInteger(value) && value > 0 && value <= 1000000;
  const warning = kind === 'rental' && valid && exceedsMonthlyTotal({ days: plan.days, points: value }, monthlyPoints);
  const dirty = value !== (plan.points ?? 0) || active !== plan.active;
  return <div className="oc-panel-body" style={{ padding: 14, border: '1px solid var(--ol-line)', borderRadius: 10 }}>
    <div className="ol-row" style={{ justifyContent: 'space-between' }}><b>{plan.days} {L('天', 'days')}</b>{plan.enabledByPlatform ? <Pill tone="ok">{L('已开放', 'Enabled')}</Pill> : <Pill tone="mute">{L('平台暂未开放', 'Not enabled by the platform')}</Pill>}</div>
    <div className="ol-row" style={{ alignItems: 'flex-end', marginTop: 12 }}>
      <label className="ol-field" style={{ flex: 1 }}><span>{L('价格（美元）', 'Price (USD)')}</span><input className="ol-input" inputMode="decimal" value={points} disabled={!plan.enabledByPlatform || busy} onChange={event => setPoints(event.target.value)} aria-label={L(`${plan.days} 天价格`, `${plan.days}-day price`)} /></label>
      <label className="ol-field"><span>{L('在店铺销售', 'Sell in shop')}</span><input type="checkbox" checked={active} disabled={!plan.enabledByPlatform || !valid || busy} onChange={event => setActive(event.target.checked)} aria-label={L(`启用 ${plan.days} 天套餐`, `Enable ${plan.days}-day plan`)} /></label>
    </div>
    {kind === 'rental' && valid && <p className="ol-muted" style={{ margin: '8px 0 0' }}>{L('折合每 30 天', 'Per 30 days')} {usd(monthlyEquivalent(value, plan.days))}</p>}
    {warning && <Notice tone="warn">{L('这档价格高于按 30 天套餐累计的总价。', 'This price is higher than buying 30-day plans for the same total duration.')}</Notice>}
    {!plan.enabledByPlatform && <p className="ol-muted">{L('管理员开放时长后才能设置价格。', 'Pricing is available after an administrator enables this duration.')}</p>}
    {Boolean(saveError) && <Notice tone="bad">{errorText(saveError)}</Notice>}
    {saved && <Notice tone="good">{L('已保存', 'Saved')}</Notice>}
    <div className="ol-row" style={{ marginTop: 10 }}><Button size="sm" disabled={!plan.enabledByPlatform || !valid || !dirty || busy} onClick={() => onSave({ points: value, active })}>{busy ? L('正在保存…', 'Saving…') : L('保存价格', 'Save price')}</Button></div>
  </div>;
}

