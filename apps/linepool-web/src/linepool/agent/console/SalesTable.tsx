import { ChevronRight } from 'lucide-react';
import type { AgentSale } from '../../api/contracts';
import { useDisplayPreferences } from '../../preferences/useDisplayPreferences';
import type { Tone } from './diagnosis';
import { formatDateTime, PeriodBar, Pill, PlatformLogo, useAgo } from './primitives';

/** List-level status only uses fields the sales list returns (risks + serviceStatus); the full diagnosis lives in the detail sheet. */
export function saleStatus(row: Pick<AgentSale, 'risks' | 'serviceStatus'>): { tone: Tone; label: string } {
  if (row.risks.includes('RESOURCE_UNAVAILABLE')) return { tone: 'bad', label: '号码下线' };
  if (row.risks.includes('RESOURCE_EXPIRES_BEFORE_SERVICE')) return { tone: 'warn', label: '号码先到期' };
  if (row.serviceStatus === 'ACTIVE') return { tone: 'ok', label: '服务中' };
  return { tone: 'mute', label: row.serviceStatus === 'EXPIRED' ? '已到期' : '已释放' };
}

export function SalesTable({ rows, onOpen, compact = false }: { rows: AgentSale[]; onOpen: (id: string) => void; compact?: boolean }) {
  const p = useDisplayPreferences();
  const ago = useAgo();
  return <div className="lp-console-table-wrap lp-console-sales-table"><table className="lp-console-table">
    <thead><tr>
      <th>{p.t('订单')}</th><th>{p.t('号码 · 平台')}</th><th className="lp-console-hide-m">{p.t('服务期')}</th>
      <th className="lp-console-hide-m">{p.t('投递')}</th><th>{p.t('状态')}</th>{!compact && <th className="lp-console-hide-m">{p.t('买家')}</th>}<th aria-label={p.t('打开')} />
    </tr></thead>
    <tbody>{rows.map(row => {
      const status = saleStatus(row);
      return <tr key={row.allocationId} data-allocation={row.allocationId} data-clickable tabIndex={0} onClick={() => onOpen(row.allocationId)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(row.allocationId); } }}>
        <td><span className="lp-console-cell-main lp-console-mono">{row.orderNumber}</span><span className="lp-console-cell-sub">{formatDateTime(row.orderedAt)} · {p.n(row.unitPoints)} {p.t('积分')}</span></td>
        <td><span style={{ display: 'flex', alignItems: 'center', gap: 10 }}><PlatformLogo id={row.platformId} name={row.platformName} /><span><span className="lp-console-cell-main lp-console-mono" style={{ fontWeight: 500 }}>{row.phoneNumber}</span><span className="lp-console-cell-sub">{row.productName}</span></span></span></td>
        <td className="lp-console-hide-m"><PeriodBar start={row.serviceStartsAt} end={row.serviceExpiresAt} resourceEnd={row.resourceExpiresAt} active={row.serviceStatus === 'ACTIVE'} /></td>
        <td className="lp-console-hide-m">{row.delivered ? <><span className="lp-console-cell-main lp-console-num">{p.n(row.delivered)} {p.t('条')}</span><span className="lp-console-cell-sub">{p.t('最近')} {ago(row.lastDeliveredAt)}</span></> : <span className="lp-console-faint">—</span>}</td>
        <td><Pill tone={status.tone}>{p.t(status.label)}</Pill></td>
        {!compact && <td className="lp-console-hide-m"><span className="lp-console-mono lp-console-faint" title={p.t('同一编号表示同一个买家')}>#{row.buyer.ref.slice(0, 6)}</span></td>}
        <td data-align="end"><ChevronRight size={16} className="lp-console-chev" aria-hidden="true" /></td>
      </tr>;
    })}</tbody>
  </table></div>;
}
