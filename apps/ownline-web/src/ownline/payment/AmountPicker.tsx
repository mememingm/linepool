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

  return <div className="ol-stack" style={{ gap: 12 }}>
    <div className="ol-choice-grid" role="group" aria-label={L('充值金额', 'Top-up amount')}>
      {rules.presetsMinor.map((amount, index) => <button key={amount} type="button" className="ol-choice" style={{ '--i': index } as CSSProperties}
        aria-pressed={!custom && value === amount} disabled={disabled} onClick={() => { setCustom(''); onChange(amount); }}>
        <strong>{usd(amount)}</strong>
        <small>{shortfall && amount < shortfall ? L('不够这单', 'Not enough') : L(`到账 ${usd(amount)}`, `Get ${usd(amount)}`)}</small>
      </button>)}
    </div>
    <label className="ol-tail" style={{ margin: 0 }}>
      <span>{L('其他金额', 'Other amount')}</span>
      <span className="ol-row" style={{ alignItems: 'center', gap: 6, flex: 1 }}>
        <b aria-hidden="true">$</b>
        <input className="ol-input" inputMode="numeric" pattern="[0-9]*" autoComplete="off" disabled={disabled} value={custom}
          placeholder={L(`${min}–${max.toLocaleString()} 的整数`, `Whole number, ${min}–${max.toLocaleString()}`)} onChange={event => type(event.target.value)}
          aria-invalid={outOfRange || undefined} aria-label={L('其他金额（美元整数）', 'Other amount (whole US dollars)')} />
      </span>
    </label>
    <small className="ol-muted" style={{ color: outOfRange ? 'var(--ol-bad)' : undefined }}>
      {L(`请输入 ${min} 到 ${max.toLocaleString()} 之间的整数金额（美元，USDT 1:1）。`, `Enter a whole amount between ${min} and ${max.toLocaleString()} (USD, paid in USDT 1:1).`)}
    </small>
  </div>;
}
