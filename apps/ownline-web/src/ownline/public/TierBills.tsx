import type { CSSProperties, ReactNode } from 'react';
import { Seal } from '../ink';
import { L, plural } from '../i18n';
import { usd } from '../money';

export type Tier = { minDays: number; maxDays: number; points: number; available?: number };

export function Line({ k, v, no = false }: { k: string; v: string; no?: boolean }) {
  return <div className={`ol-li${no ? ' is-no' : ''}`}><span>{k}</span><i /><b>{v}</b></div>;
}

/** Index of the cheapest tier that actually has stock (falls back to 0 when stock counts aren't attached). */
export function cheapestAvailableIndex(tiers: Tier[]) {
  if (!tiers.length) return -1;
  const hasCounts = tiers.some(tier => tier.available !== undefined);
  if (!hasCounts) return 0;
  let best = -1;
  tiers.forEach((tier, index) => {
    if (!tier.available) return;
    if (best === -1 || tier.points < tiers[best]!.points) best = index;
  });
  return best;
}

/**
 * Receipts for a PC-aligned shop: one per first-period tier, with the monthly renewal price spelled out.
 * `action` renders each receipt's button (a link on the home page, the random pick on /buy).
 */
export function TierBills({ tiers, monthly, action }: { tiers: Tier[]; monthly: number | null; action: (tier: Tier, index: number, isBest: boolean) => ReactNode }) {
  const bestIndex = cheapestAvailableIndex(tiers);
  return <>
    <div className="ol-bills" data-count={tiers.length}>{tiers.map((tier, index) => {
      const isBest = index === bestIndex && tiers.length > 1;
      const soldOut = tier.available === 0;
      return <div key={tier.maxDays} className={`ol-bill${soldOut ? ' is-soldout' : ''}`} style={{ '--i': index } as CSSProperties}>
        <p className="ol-bill-top"><span>OWNLINE</span><span>{L(`${tier.minDays}–${tier.maxDays} 天档`, `${tier.minDays}–${tier.maxDays}D TIER`)}</span></p>
        <h3>{L(`${tier.minDays}–${tier.maxDays} 天`, `${tier.minDays}–${tier.maxDays} DAYS`)}</h3>
        {isBest && <Seal chars={L('最便宜', 'CHEAPEST')} size={52} className="ol-bill-stamp" />}
        <p className="ol-bill-sub">{L(`美区云端工作号码订阅，首期 ${tier.minDays}–${tier.maxDays} 天`, `Dedicated US cloud number, initial term ${tier.minDays}–${tier.maxDays} days`)}</p>
        <Line k={L('美区云端工作号 ×1', 'US cloud work number ×1')} v={L('订阅期内独享', 'Workspace exclusive')} />
        <Line k={L('云端收件箱与转发', 'Inbox & forwarding')} v={L('网页 + 邮件 / Webhook', 'Web + Email / Webhook')} />
        <Line k={L('消息配额', 'Message quota')} v={L('含月度标准配额', 'Standard monthly quota')} />
        <Line k={L('下单锁号', 'Checkout hold')} v={L('10 分钟免费', '10 min · Free')} />
        <Line k={L('到期宽限期', 'Grace period')} v={L('7 天免费', '7 days · Free')} />
        <Line k={L('按月续订', 'Monthly renewal')} v={monthly ? L(`手动 ${usd(monthly)} USD / 30 天`, `Manual ${usd(monthly)} USD / 30 d`) : L('支持手动续订', 'Manual renewal')} />
        {tier.available !== undefined && <Line k={L('本档余量', 'Left in this tier')} v={tier.available ? L(`${tier.available} 个号码`, plural(tier.available, 'number')) : L('已售完', 'Sold out')} no={!tier.available} />}
        <span className="ol-bill-gap" aria-hidden />
        <div className="ol-total"><span>{L('首期套餐价', 'First period')}</span><b>{usd(tier.points)} USD</b></div>
        {action(tier, index, isBest)}
      </div>;
    })}</div>
  </>;
}
