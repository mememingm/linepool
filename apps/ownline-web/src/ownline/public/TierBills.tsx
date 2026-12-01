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
  // Each receipt itemises what the money buys, so a buyer can read one receipt on its own.
  return <>
    <div className="ol-bills" data-count={tiers.length}>{tiers.map((tier, index) => <div key={tier.maxDays} className="ol-bill" style={{ '--i': index } as CSSProperties}>
      <p className="ol-bill-top"><span>OWNLINE</span><span>{L('收据', 'RECEIPT')} #{String(tier.maxDays).padStart(3, '0')}</span></p>
      <h3>{L(`${tier.minDays}–${tier.maxDays} 天`, `${tier.minDays}–${tier.maxDays} DAYS`)}</h3>
      {index === 0 && tiers.length > 1 && <Seal chars={L('最便宜', 'CHEAPEST')} size={52} className="ol-bill-stamp" />}
      <p className="ol-bill-sub">{L(`随机分配一个美国号码，首期 ${tier.minDays}–${tier.maxDays} 天`, `One random US number, first term ${tier.minDays}–${tier.maxDays} days`)}</p>
      <Line k={L('美国手机号 ×1', 'US number ×1')} v={L('整号独享', 'Yours alone')} />
      <Line k={L('短信额度', 'SMS quota')} v={L('已含', 'Included')} />
      <Line k={L('锁号 10 分钟', '10-minute hold')} v={L('免费', 'Free')} />
      <Line k={L('到期保留期', 'Grace period')} v={L('免费', 'Free')} />
      <Line k={L('续费', 'Renewal')} v={monthly ? L(`${usd(monthly)} / 30 天`, `${usd(monthly)} / 30 days`) : L('可续费', 'Available')} />
      <Line k={L('发短信 / 打电话', 'Send SMS / calls')} v={L('不提供', 'Not offered')} no />
      {tier.available !== undefined && <Line k={L('这一档还剩', 'Left in this tier')} v={tier.available ? L(`${tier.available} 个号码`, `${tier.available} numbers`) : L('已售完', 'Sold out')} no={!tier.available} />}
      <span className="ol-bill-gap" aria-hidden />
      <div className="ol-total"><span>{L('首期合计', 'First period')}</span><b>{usd(tier.points)}</b></div>
      {action(tier, index)}
    </div>)}</div>
  </>;
}
