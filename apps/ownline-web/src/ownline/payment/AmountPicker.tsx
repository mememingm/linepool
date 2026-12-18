import { useState, type CSSProperties } from 'react';
import type { RechargeRules } from '@linepool/contracts';
import { L } from '../i18n';
import { usd } from '../money';

/** Whole-dollar top-up amount: quick-pick presets or a typed whole number within the configured range. */
export function AmountPicker({ rules, value, onChange, disabled, shortfall }: {
  rules: RechargeRules; value: number | null; onChange: (amountMinor: number | null) => void; disabled?: boolean;
  /** Marks presets that would not cover a checkout shortfall (in cents). */ shortfall?: number;
}) {
  const min = Math.ceil(rules.minimumMinor / 100), max = Math.floor(rules.maximumMinor / 100);
  const [custom, setCustom] = useState(() => value !== null && !rules.presetsMinor.includes(value) ? String(value / 100) : '');
  const typed = custom ? Number(custom) : null;
  const outOfRange = typed !== null && (typed < min || typed > max);

  const type = (raw: string) => {
    const digits = raw.replace(/\D/g, '').replace(/^0+/, '').slice(0, String(max).length);
    setCustom(digits);
    const dollars = digits ? Number(digits) : null;
    onChange(dollars !== null && dollars >= min && dollars <= max ? dollars * 100 : null);
  };

  return <div className="ol-amt">
    <div className="ol-choice-grid ol-amt-grid" role="group" aria-label={L('结算金额', 'Payment amount')}>
      {rules.presetsMinor.map((amount, index) => <button key={amount} type="button" className="ol-choice" style={{ '--i': index } as CSSProperties}
        aria-pressed={!custom && value === amount} disabled={disabled} onClick={() => { setCustom(''); onChange(amount); }}>
        <strong>{usd(amount)}</strong>
        {shortfall ? <small>{amount < shortfall ? L('不够这单', 'Not enough') : L('够付这单', 'Covers this order')}</small> : null}
      </button>)}
    </div>
    <div className="ol-amt-custom" data-active={custom ? true : undefined} data-bad={outOfRange || undefined}>
      <label htmlFor="ol-amt-input">{L('其他金额', 'Other amount')}</label>
      <span className="ol-amt-box"><b aria-hidden="true">$</b>
        <input id="ol-amt-input" inputMode="numeric" pattern="[0-9]*" autoComplete="off" disabled={disabled} value={custom}
          placeholder={L(`${min}–${max.toLocaleString()} 的整数`, `${min}–${max.toLocaleString()}, whole dollars`)} onChange={event => type(event.target.value)}
          aria-invalid={outOfRange || undefined} aria-describedby={outOfRange ? 'ol-amt-err' : undefined} />
      </span>
      {outOfRange && <small id="ol-amt-err" role="alert">{L(`请输入 ${min} 到 ${max.toLocaleString()} 之间的整数`, `Enter a whole amount between ${min} and ${max.toLocaleString()}`)}</small>}
    </div>
  </div>;
}
