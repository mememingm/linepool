import type { NumberQuota as OwnlineQuota } from '@westripa/storefront-sdk';
import { L } from '../lib/i18n';

const TICKS = 50;

/** Remaining SMS as a 50-step ruler. Unknown quota says so instead of pretending it is zero. */
export function QuotaTicks({ quota, label = L('本线剩余短信', 'Messages left on this line') }: { quota: OwnlineQuota; label?: string }) {
  const known = quota.state !== 'UNKNOWN' && quota.remaining !== null && quota.total !== null && quota.total > 0;
  const lit = known ? Math.round((quota.remaining! / quota.total!) * TICKS) : 0;
  const value = known
    ? `${quota.remaining} / ${quota.total}`
    : L('暂时查不到', 'Unavailable right now');
  return (
    <div className="dx-quota">
      <span className="dx-quota__head">
        <span>{label}</span>
        <span className="dx-quota__value">{quota.state === 'EXHAUSTED' ? L('已用完', 'Used up') : value}</span>
      </span>
      <span
        className="dx-quota__ticks"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={known ? quota.total! : 1}
        aria-valuenow={known ? quota.remaining! : 0}
        aria-valuetext={value}
      >
        {Array.from({ length: TICKS }, (_, index) => (
          <span key={index} className={index < lit ? 'dx-quota__tick dx-quota__tick--on' : 'dx-quota__tick'} />
        ))}
      </span>
    </div>
  );
}
