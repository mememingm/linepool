import type { OwnlineQuota } from '@linepool/contracts/ownline';

/** Remaining carrier quota (P9). The count comes from PC; OwnLine does not meter messages itself. */
export function QuotaLine({ quota, compact = false }: { quota: OwnlineQuota; compact?: boolean }) {
  if (quota.state === 'UNKNOWN' || quota.total === null || quota.remaining === null) {
    return <p className="ol-muted" style={{ fontSize: 13 }}>短信额度：暂时查不到{compact ? '' : '，稍后会自动刷新'}</p>;
  }
  const ratio = quota.total > 0 ? quota.remaining / quota.total : 0;
  const tone = quota.state === 'EXHAUSTED' || quota.remaining === 0 ? 'is-out' : ratio < 0.2 ? 'is-low' : '';
  return <div>
    <div className="ol-row" style={{ justifyContent: 'space-between', fontSize: 13 }}>
      <span>短信额度</span><span className="ol-mono">剩余 {quota.remaining} / {quota.total} 条</span>
    </div>
    <div className={`ol-quota ${tone}`} role="meter" aria-label="短信额度" aria-valuemin={0} aria-valuemax={quota.total} aria-valuenow={quota.remaining} style={{ marginTop: 6 }}>
      <span style={{ width: `${Math.max(0, Math.min(100, ratio * 100))}%` }} />
    </div>
  </div>;
}

export function isExhausted(quota: OwnlineQuota) {
  return quota.state === 'EXHAUSTED' || quota.remaining === 0;
}
