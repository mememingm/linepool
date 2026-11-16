import clsx from 'clsx';
import { phoneGroups, phoneText } from '../lib/format';

type Props = {
  number: string;
  size?: 'xl' | 'l' | 'm' | 's';
  /** Group painted in signal blue (0 = area code). */
  signal?: number | null;
  /** Group drawn in the thin weight for contrast. */
  thin?: number | null;
  /** Roll digits when the number changes. Off by default so first paint shows the final value. */
  animate?: boolean;
  className?: string;
};

/** Empty digit slots shown while no number is available; a known area code stays visible in blue. */
export function NumberSlots({ area, size = 'xl', label }: { area?: string | null; size?: 'xl' | 'l' | 'm' | 's'; label: string }) {
  const groups = [area && /^\d{3}$/.test(area) ? area : null, null, null];
  const lengths = [3, 3, 4];
  return (
    <span className="dx-number-fit">
    <span className={clsx('dx-number', `dx-number--${size}`)} role="img" aria-label={label}>
      {groups.map((group, index) => (
        <span key={index} aria-hidden="true" className={clsx('dx-number__group', group && 'dx-number__group--signal')}>
          {group
            ? group
            : Array.from({ length: lengths[index]! }, (_, slot) => <span key={slot} className="dx-number__slot">0</span>)}
        </span>
      ))}
    </span>
    </span>
  );
}

/**
 * The hero object of the design: a US number split 3-3-4. Digits are decorative to assistive tech; the whole
 * number is announced once through aria-label.
 */
export function NumberDisplay({ number, size = 'l', signal = 0, thin = null, animate = false, className }: Props) {
  const groups = phoneGroups(number);
  const roll = animate;
  return (
    <span className="dx-number-fit">
    <span className={clsx('dx-number', `dx-number--${size}`, className)} role="img" aria-label={phoneText(number)}>
      {groups.map((group, groupIndex) => (
        <span
          key={groupIndex}
          aria-hidden="true"
          className={clsx('dx-number__group', signal === groupIndex && 'dx-number__group--signal', thin === groupIndex && 'dx-number__group--thin')}
        >
          {[...group].map((digit, digitIndex) => {
            const order = groups.slice(0, groupIndex).join('').length + digitIndex;
            // Keyed by value: a changed digit remounts and replays the CSS roll (reduced motion disables it globally).
            return roll ? (
              <span key={`${digitIndex}-${digit}`} className="dx-number__digit dx-number__digit--roll" style={{ animationDelay: `${order * 30}ms` }}>{digit}</span>            ) : <span key={digitIndex} className="dx-number__digit">{digit}</span>;
          })}
        </span>
      ))}
    </span>
    </span>
  );
}
