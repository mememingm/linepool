import type { CSSProperties, ReactNode } from 'react';
import { Seal } from '../ink';
import { L } from '../i18n';
import { usd } from '../money';

export type Tier = { minDays: number; maxDays: number; points: number; available?: number };

export function Line({ k, v, no = false }: { k: string; v: string; no?: boolean }) {
  return <div className={`ol-li${no ? ' is-no' : ''}`}><span>{k}</span><i /><b>{v}</b></div>;
}

/**
 * Receipts for a PC-aligned shop: one per first-period tier, with the monthly renewal price spelled out.
 * `action` renders each receipt's button (a link on the home page, the random pick on /buy).
 */
export function TierBills({ tiers, monthly, action }: { tiers: Tier[]; monthly: number | null; action: (tier: Tier, index: number) => ReactNode }) {
  // What every tier has in common is said once, above the receipts; each receipt only shows what differs.
  const shared = [L('整号独享', 'Yours alone'), L('短信额度已含', 'SMS quota included'), L('锁号 10 分钟', '10-minute hold'),
    monthly ? L(`续费每 30 天 ${usd(monthly)}`, `Renew ${usd(monthly)} / 30 days`) : L('可续费', 'Renewable'), L('只收不发', 'Receive-only')];
  return <>
    <ul className="ol-bills-shared" aria-label={L('每一档都包含', 'Every tier includes')}>{shared.map(item => <li key={item}>{item}</li>)}</ul>
    <div className="ol-bills" data-count={tiers.length}>{tiers.map((tier, index) => <div key={tier.maxDays} className="ol-bill" style={{ '--i': index } as CSSProperties}>
      {index === 0 && tiers.length > 1 && <Seal chars={L('最便宜', 'CHEAPEST')} size={44} className="ol-bill-stamp" />}
      <p className="ol-bill-top"><span>OWNLINE</span><span>{L('收据', 'RECEIPT')} #{String(tier.maxDays).padStart(3, '0')}</span></p>
      <h3>{tier.minDays}–{tier.maxDays} DAYS</h3>
      {tier.available !== undefined && <Line k={L('这一档还剩', 'Left in this tier')} v={tier.available ? L(`${tier.available} 个号码`, `${tier.available} numbers`) : L('已售完', 'Sold out')} no={!tier.available} />}
      <div className="ol-total"><span>{L('首期合计', 'First period')}</span><b>{usd(tier.points)}</b></div>
      {action(tier, index)}
    </div>)}</div>
  </>;
}
