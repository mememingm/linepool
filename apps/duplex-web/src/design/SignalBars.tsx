import { L } from '../lib/i18n';

export type Signal = { id: string; direction: 'in' | 'out'; length: number };

/**
 * One bar per message: ink for received, signal blue for sent; height follows the body length.
 * New bars (ids not seen on first paint) grow from the baseline.
 */
export function SignalBars({ signals, height = 190, legend = true, max = 48 }: { signals: Signal[]; height?: number; legend?: boolean; max?: number }) {
  const shown = signals.slice(-max);
  const longest = Math.max(40, ...shown.map(signal => signal.length));
  const empty = Math.max(0, max - shown.length);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="dx-bars" style={{ height }} aria-hidden="true">
        {Array.from({ length: empty }, (_, index) => <span key={`empty-${index}`} className="dx-bars__bar dx-bars__bar--empty" />)}
        {shown.map(signal => {
          const barHeight = Math.max(10, Math.round((Math.min(signal.length, longest) / longest) * (height - 8)));
          return (
            <span key={signal.id} className={signal.direction === 'out' ? 'dx-bars__bar dx-bars__bar--out' : 'dx-bars__bar'} style={{ height: barHeight }} />
          );
        })}
      </div>
      {legend ? (
        <div className="dx-bars__legend">
          <span className="dx-bars__key"><span className="dx-bars__swatch" aria-hidden="true" />{L('收到', 'Received')}</span>
          <span className="dx-bars__key"><span className="dx-bars__swatch dx-bars__swatch--out" aria-hidden="true" />{L('发出', 'Sent')}</span>
        </div>
      ) : null}
    </div>
  );
}
