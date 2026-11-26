import { useEffect, useState } from 'react';
import { CalendarClock, Store } from 'lucide-react';
import type { OwnlineAgentPlan, OwnlineAgentPlanInput, OwnlineTermPricing } from '@linepool/contracts/ownline';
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
  const term = useLoad(signal => api.agentTermPricing(signal));
  const noShop = [rental.error, hold.error].some(error => error instanceof OwnlineApiError && error.code === 'SHOP_NOT_OPEN');
  return <>
    <PageHead eyebrow={L('店铺', 'Shop')} title={L('套餐定价', 'Plan pricing')} lead={L('为已开放的租用和保号时长设置价格（美元）。', 'Set US dollar prices for durations enabled for rentals and number holds.')} />
    {noShop ? <Panel><Empty icon={Store} title={L('还没有开店', 'No shop yet')} desc={L('开店后才能给租用和保号套餐定价。', 'Open your shop first to set rental and hold prices.')}
      action={<a className="ol-btn ol-btn-primary ol-btn-md" href="/agent/settings">{L('去开店', 'Open shop')}</a>} /></Panel> : <div className="oc-grid">
      <PlanEditor kind="rental" plans={rental.data} loading={rental.loading} error={rental.error} reload={rental.reload} />
      <PlanEditor kind="hold" plans={hold.data} loading={hold.loading} error={hold.error} reload={hold.reload} />
      {term.data && <TermPricingEditor pricing={term.data} reload={term.reload} />}
    </div>}
  </>;
}

type TierDraft = { maxDays: string; price: string };

/** PC-aligned shops: first-period tiers, the minimum remaining days to stay on sale, and the sale pool size. */
function TermPricingEditor({ pricing, reload }: { pricing: NonNullable<OwnlineTermPricing['pricing']>; reload: () => void }) {
  const initial = () => pricing.tiers.map(tier => ({ maxDays: String(tier.maxDays), price: dollarsForInput(tier.points) }));
  const [tiers, setTiers] = useState<TierDraft[]>(initial);
  const [minDays, setMinDays] = useState(String(pricing.minListDays));
  const [pool, setPool] = useState(pricing.poolSize === null ? '' : String(pricing.poolSize));
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { setTiers(initial()); setMinDays(String(pricing.minListDays)); setPool(pricing.poolSize === null ? '' : String(pricing.poolSize)); }, [pricing]); // eslint-disable-line react-hooks/exhaustive-deps
  const parsed = tiers.map(tier => ({ maxDays: Number(tier.maxDays), points: centsFromInput(tier.price) ?? 0 }));
  const min = Number(minDays);
  const poolSize = pool.trim() === '' ? null : Number(pool);
  const valid = Number.isInteger(min) && min >= 1 && min <= 30 && (poolSize === null || (Number.isInteger(poolSize) && poolSize >= 1 && poolSize <= 1000))
    && parsed.length > 0 && parsed.every(tier => Number.isInteger(tier.maxDays) && tier.maxDays >= min && tier.maxDays <= 30 && tier.points > 0)
    && new Set(parsed.map(tier => tier.maxDays)).size === parsed.length && Math.max(...parsed.map(tier => tier.maxDays)) === 30;
  const sorted = [...parsed].sort((a, b) => a.maxDays - b.maxDays);
  const save = async () => {
    setBusy(true); setSaved(false); setError(null);
    try { await api.saveAgentTermPricing({ minListDays: min, poolSize, tiers: sorted }); setSaved(true); reload(); }
    catch (failure) { setError(failure); }
    finally { setBusy(false); }
  };
  return <Panel span={12} title={L('首期分档价', 'First-period tiers')}
    desc={L('买家首次购买得到号码在号码服务中剩下的天数，按剩余天数分档定价；之后按上面的租用套餐续费，到期日和号码服务保持一致。', 'A first purchase gets the days left on the number service, priced by tier. Renewals then use the rental plans above and keep the same expiry as the number service.')}>
    <div className="ol-stack">
      <div className="ol-row" style={{ gap: 16, flexWrap: 'wrap' }}>
        <label className="ol-field"><span>{L('剩余少于几天下架', 'Delist under (days)')}</span><input className="ol-input" inputMode="numeric" value={minDays} disabled={busy} onChange={event => setMinDays(event.target.value)} style={{ width: 120 }} /></label>
        <label className="ol-field"><span>{L('在售号码数量（留空=不自动补货）', 'Numbers on sale (blank = no auto-refill)')}</span><input className="ol-input" inputMode="numeric" value={pool} disabled={busy} onChange={event => setPool(event.target.value)} style={{ width: 160 }} /></label>
        <p className="ol-muted" style={{ margin: 0, alignSelf: 'flex-end' }}>{L(`当前上架 ${pricing.listed} 个，其中可售 ${pricing.sellable} 个。卖出或天数不足时自动补到设定数量。`, `${pricing.listed} listed, ${pricing.sellable} sellable now. Refilled automatically as numbers sell or run low.`)}</p>
      </div>
      <table className="ol-table"><thead><tr><th>{L('剩余天数', 'Days left')}</th><th>{L('首期价格（美元）', 'Price (USD)')}</th><th aria-label={L('操作', 'Action')} /></tr></thead>
        <tbody>{tiers.map((tier, index) => {
          const lower = index === 0 ? min : Number(tiers[index - 1]!.maxDays) + 1;
          return <tr key={index}>
            <td><span className="ol-row" style={{ gap: 6 }}>{Number.isFinite(lower) ? lower : '—'} – <input className="ol-input" inputMode="numeric" value={tier.maxDays} disabled={busy} style={{ width: 70 }} aria-label={L('上限天数', 'Up to days')}
              onChange={event => setTiers(list => list.map((item, i) => i === index ? { ...item, maxDays: event.target.value } : item))} /> {L('天', 'days')}</span></td>
            <td><input className="ol-input" inputMode="decimal" value={tier.price} disabled={busy} style={{ width: 110 }} aria-label={L('首期价格', 'Price')}
              onChange={event => setTiers(list => list.map((item, i) => i === index ? { ...item, price: event.target.value } : item))} /></td>
            <td style={{ textAlign: 'right' }}>{tiers.length > 1 && <Button size="sm" variant="quiet" disabled={busy} onClick={() => setTiers(list => list.filter((_, i) => i !== index))}>{L('删除', 'Remove')}</Button>}</td>
          </tr>;
        })}</tbody></table>
      <div className="ol-row"><Button size="sm" variant="ghost" disabled={busy || tiers.length >= 10} onClick={() => setTiers(list => [...list, { maxDays: '', price: '' }])}>{L('加一档', 'Add tier')}</Button></div>
      {!valid && <p className="ol-muted" style={{ margin: 0 }}>{L('每档按上限天数从小到大排列，最后一档要到 30 天；上限不能低于下架天数。', 'Tiers go up by their upper bound and the last one must reach 30 days; no bound may be below the delist days.')}</p>}
      {Boolean(error) && <Notice tone="bad">{errorText(error)}</Notice>}
      {saved && <Notice tone="good">{L('已保存。未付款的买家需要按新价格重新确认。', 'Saved. Buyers who have not paid will confirm the new price.')}</Notice>}
      <div className="ol-row"><Button disabled={!valid || busy} onClick={() => void save()}>{busy ? L('正在保存…', 'Saving…') : L('保存分档', 'Save tiers')}</Button></div>
    </div>
  </Panel>;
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

