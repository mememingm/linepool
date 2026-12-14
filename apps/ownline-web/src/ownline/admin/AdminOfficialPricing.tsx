import { useState } from 'react';
import { CalendarClock } from 'lucide-react';
import {
  ownlineAdminOfficialTermPricingInputSchema, ownlineAgentPlanInputSchema,
  type OwnlineAdminOfficialPricing, type OwnlineAgentPlan,
} from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { IS_DUPLEX } from '../brand';
import { Empty, PageHead, Panel, Pill, SkeletonRows } from '../console/kit';
import { L } from '../i18n';
import { centsFromInput, dollarsForInput, usd } from '../money';
import { Button, ErrorBox, Modal, Notice, useLoad, useTitle } from '../ui';

const rentalDays = [7, 30, 90, 180, 365];

type TermPricing = OwnlineAdminOfficialPricing['termPricing'];
type TierDraft = { maxDays: string; price: string };
type PlanAction = { kind: 'price' | 'duration'; plan: OwnlineAgentPlan };

export function AdminOfficialPricing({ embedded = false }: { embedded?: boolean }) {
  const title = L('官方店定价', 'Official shop pricing');
  useTitle(embedded ? null : title);
  const pricing = useLoad(signal => api.adminOfficialPricing(signal), []);
  const data = pricing.data;
  const blocked = pricing.loading || Boolean(pricing.error);
  const days = data ? [...new Set([...rentalDays, ...data.durations.map(duration => duration.days)])].sort((a, b) => a - b) : [];
  const rentals = data ? days.map(day => {
    const plan = data.plans.find(item => item.days === day);
    return {
      days: day, points: plan?.points ?? null, active: plan?.active ?? false, version: plan?.version ?? null,
      enabledByPlatform: data.durations.find(duration => duration.days === day)?.enabled ?? false,
    };
  }) : [];

  return <>
    {!embedded && (
      <PageHead
        eyebrow={L('资源', 'Resources')}
        title={title}
        lead={IS_DUPLEX
          ? L('配置 NoonPing 官方自营店的首期按剩余天数分档价、自动补池容量、基础租用套餐（30/90/180 天等）及保留期延保价格。', 'Configure NoonPing official store first-period day tiers, auto-refill pool size, base rental plans and hold extension prices.')
          : L('配置官方店铺的首期分档价、续租套餐和保号延保价格。', 'Configure official store first-period tiers, renewal plans and hold extension prices.')}
        actions={IS_DUPLEX ? <a className="ol-btn ol-btn-ghost ol-btn-md" href="/admin/tiers">{L('五档加价', '5-tier surcharges')}</a> : undefined}
      />
    )}
    <div className="oc-grid" aria-busy={pricing.loading}>
      {Boolean(pricing.error) && <Panel span={12}><ErrorBox error={pricing.error} onRetry={pricing.reload} /></Panel>}
      {!data && pricing.loading && <Panel span={12}><SkeletonRows /></Panel>}
      {data && <OfficialPricingEditors key={data.shopId} data={data} rentals={rentals} blocked={blocked} reload={pricing.reload} />}
    </div>
  </>;
}

function OfficialPricingEditors({ data, rentals, blocked, reload }: {
  data: OwnlineAdminOfficialPricing; rentals: OwnlineAgentPlan[]; blocked: boolean; reload: () => void;
}) {
  const [termVersion, setTermVersion] = useState<number | null>(null);
  return <>
    <Panel span={12} title={L('首期分档价与补池容量', 'First-period tiers & pool size')}
      desc={L('首次购买按号码在 PinClode 的剩余天数定价，并可设置自动补池容量（poolSize）。', 'First purchases are priced by remaining PinClode days, with optional auto-refill pool size.')}>
      <TermPricingForm key={data.termPricing?.version ?? 'new'} pricing={data.termPricing} shopId={data.shopId} blocked={blocked}
        onSaved={version => { setTermVersion(version); reload(); }} />
      {termVersion !== null && <div style={{ marginTop: 12 }}><Notice tone="good">{savedVersion(termVersion)}</Notice></div>}
    </Panel>
    <PlanPrices shopId={data.shopId} plans={rentals} rental blocked={blocked} reload={reload} />
    <PlanPrices shopId={data.shopId} plans={data.holdPlans} blocked={blocked} reload={reload} />
  </>;
}

function savedVersion(version: number) {
  return L(`已保存 · 版本 ${version}`, `Saved · version ${version}`);
}

function TermPricingForm({ pricing, shopId, blocked, onSaved }: {
  pricing: TermPricing; shopId: string; blocked: boolean; onSaved: (version: number) => void;
}) {
  const [minDays, setMinDays] = useState(pricing ? String(pricing.minListDays) : '1');
  const [pool, setPool] = useState(pricing?.poolSize == null ? '' : String(pricing.poolSize));
  const [tiers, setTiers] = useState<TierDraft[]>(() => pricing
    ? pricing.tiers.map(tier => ({ maxDays: String(tier.maxDays), price: dollarsForInput(tier.points) }))
    : [{ maxDays: '30', price: '' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const disabled = busy || blocked;
  const input = ownlineAdminOfficialTermPricingInputSchema.safeParse({
    minListDays: Number(minDays), poolSize: pool.trim() === '' ? null : Number(pool),
    tiers: tiers.map(tier => ({ maxDays: Number(tier.maxDays), points: centsFromInput(tier.price) })),
  });
  const dirty = input.success && (!pricing || input.data.minListDays !== pricing.minListDays || input.data.poolSize !== pricing.poolSize ||
    input.data.tiers.length !== pricing.tiers.length || input.data.tiers.some((tier, index) =>
      tier.maxDays !== pricing.tiers[index]?.maxDays || tier.points !== pricing.tiers[index]?.points));

  const save = async () => {
    if (!input.success || !dirty || disabled) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.saveAdminOfficialTermPricing(shopId, input.data);
      if (result.termPricing) onSaved(result.termPricing.version);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  const updateTier = (index: number, field: keyof TierDraft, value: string) => {
    setTiers(current => current.map((tier, i) => i === index ? { ...tier, [field]: value } : tier));
  };

  return <form className="ol-stack" onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className="ol-form-row">
      <label className="ol-field">
        <span>{L('最低上架天数', 'Minimum days to list')}</span>
        <input className="ol-input" type="number" min={1} max={30} value={minDays} disabled={disabled} onChange={event => setMinDays(event.target.value)} />
        <small className="ol-muted">{L('1–30 天', '1–30 days')}</small>
      </label>
      <label className="ol-field">
        <span>{L('自动补池容量 (poolSize)', 'Auto-refill pool size')}</span>
        <input className="ol-input" type="number" min={1} max={1000} value={pool} disabled={disabled} onChange={event => setPool(event.target.value)} />
        <small className="ol-muted">{L('1–1000 个号码，留空停用自动补池。', '1–1,000 numbers. Leave blank to turn off auto-refill.')}</small>
      </label>
    </div>
    <div className="oc-table-wrap"><table className="ol-table">
      <thead><tr><th>{L('最低天数', 'From day')}</th><th>{L('最高天数', 'Through day')}</th><th>{L('价格（美元）', 'Price (USD)')}</th><th aria-label={L('操作', 'Actions')} /></tr></thead>
      <tbody>{tiers.map((tier, index) => {
        const previous = tiers[index - 1]?.maxDays;
        const lower = index === 0 ? minDays : previous && String(Number(previous) + 1);
        return <tr key={index}>
          <td>{lower || '—'}</td>
          <td><input className="ol-input" type="number" min={1} max={30} value={tier.maxDays} disabled={disabled} style={{ width: 90 }}
            aria-label={L(`第 ${index + 1} 档最高天数`, `Tier ${index + 1} upper day`)} onChange={event => updateTier(index, 'maxDays', event.target.value)} /></td>
          <td><input className="ol-input" inputMode="decimal" value={tier.price} disabled={disabled} style={{ width: 125 }}
            aria-label={L(`第 ${index + 1} 档价格（美元）`, `Tier ${index + 1} price (USD)`)} onChange={event => updateTier(index, 'price', event.target.value)} /></td>
          <td><Button size="sm" variant="quiet" disabled={disabled || tiers.length === 1}
            aria-label={L(`删除第 ${index + 1} 档`, `Remove tier ${index + 1}`)} onClick={() => setTiers(current => current.filter((_, i) => i !== index))}>{L('删除', 'Remove')}</Button></td>
        </tr>;
      })}</tbody>
    </table></div>
    <div className="ol-row" style={{ flexWrap: 'wrap' }}>
      <Button size="sm" variant="ghost" disabled={disabled || tiers.length >= 10} onClick={() => setTiers(current => [
        ...current.slice(0, -1), { maxDays: '', price: '' }, current[current.length - 1]!,
      ])}>{L('添加分档', 'Add tier')}</Button>
      <small className="ol-muted">{L('最多 10 档。各档最高天数须递增并覆盖到 30 天。每档价格为 $0.01–$10,000.00。', 'Use up to 10 tiers with increasing upper bounds through day 30. Each price must be $0.01–$10,000.00.')}</small>
    </div>
    {Boolean(error) && <Notice tone="bad">{errorText(error)}</Notice>}
    <div className="ol-row">
      <Button type="submit" disabled={disabled || !dirty}>{busy ? L('正在保存…', 'Saving…') : pricing ? L('保存分档', 'Save tiers') : L('启用首期分档价', 'Enable first-period pricing')}</Button>
      {pricing && <small className="ol-muted">{L(`当前版本 ${pricing.version}`, `Current version ${pricing.version}`)}</small>}
    </div>
  </form>;
}

function PlanPrices({ shopId, plans, rental = false, blocked, reload }: {
  shopId: string; plans: OwnlineAgentPlan[]; rental?: boolean; blocked: boolean; reload: () => void;
}) {
  const [action, setAction] = useState<PlanAction | null>(null);
  const [receipt, setReceipt] = useState<{ days: number; text: string } | null>(null);
  const begin = (kind: PlanAction['kind'], plan: OwnlineAgentPlan) => { setReceipt(null); setAction({ kind, plan }); };

  return <Panel span={6} title={rental ? (IS_DUPLEX ? L('基础租用与续租套餐', 'Base rental & renewal plans') : L('续租与叠加套餐', 'Renewals and add-on terms')) : L('保留期延保价格', 'Hold extension prices')}
    desc={rental ? (IS_DUPLEX ? L('全站开关与官方店基础租期价格。', 'Site-wide durations and official base rental plan prices.') : L('全站开关同时影响官方店和代理店。', 'Site-wide duration switches affect the official store and agent shops.'))
      : L('延长号码的到期保留期。', 'Extend the grace period after a number expires.')}
    action={rental ? undefined : <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/admin/plan-durations">{L('管理保号时长', 'Manage hold durations')}</a>}>
    {plans.length ? <div className="oc-table-wrap"><table className="ol-table">
      <thead><tr><th>{L('时长', 'Duration')}</th><th>{L('价格（美元）', 'Price (USD)')}</th><th>{L('全站时长', 'Site-wide')}</th>
        <th>{L('销售', 'Sale')}</th><th>{L('版本', 'Ver')}</th><th aria-label={L('操作', 'Actions')} /></tr></thead>
      <tbody>{plans.map(plan => {
        const base = plan.days === 30 && plan.enabledByPlatform;
        return <tr key={plan.days}>
          <th scope="row">{L(`${plan.days} 天`, `${plan.days} days`)}</th>
          <td className="oc-num">{usd(plan.points)}</td>
          <td>
            <Pill tone={plan.enabledByPlatform ? 'ok' : 'mute'}>{plan.enabledByPlatform ? L('已开放', 'Enabled') : L('已关闭', 'Disabled')}</Pill>
            {rental && (base ? <small className="oc-cell-sub">{L('基础套餐', 'Base plan')}</small> : <Button size="sm" variant="quiet" disabled={blocked}
              aria-label={plan.enabledByPlatform ? L(`全站关闭 ${plan.days} 天租期`, `Disable ${plan.days}-day rentals site-wide`) : L(`全站开放 ${plan.days} 天租期`, `Enable ${plan.days}-day rentals site-wide`)}
              onClick={() => begin('duration', plan)}>{plan.enabledByPlatform ? L('关闭', 'Disable') : L('开放', 'Enable')}</Button>)}
          </td>
          <td><Pill tone={plan.active ? 'ok' : 'mute'}>{plan.active ? L('已启用', 'Active') : L('未启用', 'Inactive')}</Pill></td>
          <td>{plan.version ?? '—'}</td>
          <td><Button size="sm" variant="ghost" disabled={blocked || !plan.enabledByPlatform}
            aria-label={L(`编辑 ${plan.days} 天套餐价格`, `Edit ${plan.days}-day plan price`)} onClick={() => begin('price', plan)}>{L('编辑价格', 'Edit pricing')}</Button>
            {receipt?.days === plan.days && <small className="oc-cell-sub" role="status">{receipt.text}</small>}
          </td>
        </tr>;
      })}</tbody>
    </table></div> : <Empty icon={CalendarClock} title={L('暂无保号时长', 'No hold durations')} />}
    {action && <PlanDialog shopId={shopId} action={action} rental={rental} blocked={blocked} onClose={() => setAction(null)}
      onSaved={text => { setReceipt({ days: action.plan.days, text }); setAction(null); reload(); }} />}
  </Panel>;
}

function PlanDialog({ shopId, action, rental, blocked, onClose, onSaved }: {
  shopId: string; action: PlanAction; rental: boolean; blocked: boolean; onClose: () => void; onSaved: (text: string) => void;
}) {
  const { plan } = action;
  const [price, setPrice] = useState(dollarsForInput(plan.points));
  const [active, setActive] = useState(plan.active);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const changingDuration = action.kind === 'duration';
  const disableDuration = changingDuration && plan.enabledByPlatform;
  const input = ownlineAgentPlanInputSchema.safeParse({ points: centsFromInput(price), active });
  const dirty = input.success && (input.data.points !== plan.points || active !== plan.active);
  const submit = async () => {
    if (busy || blocked || (!changingDuration && !dirty)) return;
    setBusy(true);
    setError(null);
    try {
      if (changingDuration) {
        await api.setAdminPlanDuration(plan.days, !plan.enabledByPlatform);
        onSaved(L('全站时长已保存', 'Site-wide duration saved'));
      } else if (input.success) {
        const plans = rental ? (await api.saveAdminOfficialPlan(shopId, plan.days, input.data)).plans
          : await api.updateAdminShopHoldPlan(shopId, plan.days, input.data);
        const version = plans.find(item => item.days === plan.days)?.version;
        onSaved(version == null ? L('已保存', 'Saved') : savedVersion(version));
      }
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  const title = changingDuration
    ? disableDuration ? L(`全站关闭 ${plan.days} 天租期`, `Disable ${plan.days}-day rentals site-wide`) : L(`全站开放 ${plan.days} 天租期`, `Enable ${plan.days}-day rentals site-wide`)
    : rental ? L(`编辑 ${plan.days} 天续租套餐`, `Edit ${plan.days}-day rental plan`) : L(`编辑 ${plan.days} 天延保套餐`, `Edit ${plan.days}-day hold extension`);

  return <Modal title={title} onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button variant={disableDuration ? 'danger' : 'primary'} disabled={busy || blocked || (!changingDuration && !dirty)} onClick={() => void submit()}>
        {busy ? L('正在保存…', 'Saving…') : changingDuration ? L('确认变更', 'Confirm change') : L('保存套餐', 'Save plan')}
      </Button></>}>
    <div className="ol-stack">
      {changingDuration ? <Notice tone={disableDuration ? 'warn' : 'info'}>{disableDuration
        ? (IS_DUPLEX ? L('关闭后，官方店将停止销售该租期。', 'The official store will stop selling this rental duration.') : L('关闭后，官方店与代理店均停止销售该租期。', 'The official store and agent shops will stop selling this rental duration.'))
        : L('开放后，已启用该套餐的店铺可恢复销售。', 'Shops with this plan active can resume selling it.')}</Notice> : <>
        <label className="ol-field">
          <span>{L('价格（美元）', 'Price (USD)')}</span>
          <input className="ol-input" inputMode="decimal" value={price} disabled={busy} onChange={event => setPrice(event.target.value)} />
          <small className="ol-muted">{L('$0.01–$10,000.00，最多两位小数。', '$0.01–$10,000.00 with up to two decimal places.')}</small>
        </label>
        <label className="ol-row"><input type="checkbox" checked={active} disabled={busy} onChange={event => setActive(event.target.checked)} />{L('在官方店销售', 'Sell in the official store')}</label>
        {plan.points !== null && input.success && input.data.points !== plan.points && <Notice tone="warn">{L('改价后，未付款买家需要重新确认报价。', 'Buyers who have yet to pay will need to confirm the new price.')}</Notice>}
      </>}
      {Boolean(error) && <Notice tone="bad">{errorText(error)}</Notice>}
    </div>
  </Modal>;
}
