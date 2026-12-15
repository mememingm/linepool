import type { NumberPlan as OwnlinePlan } from '@westripa/storefront-sdk';
import { L } from '../../lib/i18n';
import { pointsText } from '../../lib/format';
import { perMonth, savingPercent } from './plans';

export function PlanPicker({ plans, value, onChange, name }: { plans: OwnlinePlan[]; value: number | null; onChange: (days: number) => void; name: string }) {
  const sorted = plans.slice().sort((a, b) => a.days - b.days);
  return (
    <fieldset className="dx-plans" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="dx-label" style={{ marginBottom: 8 }}>{L('租期', 'Term')}</legend>
      {sorted.map(plan => {
        const aligned = Boolean(plan.firstDays);
        const saving = aligned ? 0 : savingPercent(plan, sorted);
        return (
          <label key={plan.days} className="dx-plan">
            <input type="radio" name={name} value={plan.days} checked={value === plan.days} onChange={() => onChange(plan.days)} />
            <span>
              <span className="dx-plan__days">{aligned
                ? plan.addDays ? L(`剩余 ${plan.firstDays} + 加购 ${plan.addDays} 天`, `${plan.firstDays} left + ${plan.addDays} days`) : L(`本期剩余 ${plan.firstDays} 天`, `${plan.firstDays} days left`)
                : L(`${plan.days} 天`, `${plan.days} days`)}</span>
              {saving > 0 ? <span className="dx-plan__save">{L(`省 ${saving}%`, `Save ${saving}%`)}</span> : null}
              {!aligned && plan.days > 30 ? <span className="dx-muted" style={{ display: 'block', fontSize: 12 }}>{L(`折合每 30 天 ${pointsText(perMonth(plan))}`, `${pointsText(perMonth(plan))} per 30 days`)}</span> : null}
            </span>
            <strong style={{ fontFamily: 'var(--dx-font-numeral)', fontStretch: '110%', fontWeight: 800 }}>{pointsText(plan.points)}</strong>
          </label>
        );
      })}
    </fieldset>
  );
}
