import { PC_URL } from '../pc-url';
import { useState } from 'react';
import { CalendarClock, Gift, Receipt, Users, Wallet } from 'lucide-react';
import { api, OwnlineApiError } from '../api';
import { ErrorBox, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Bars, Empty, Kpi, PageHead, Panel, Pill, Segmented, SkeletonRows } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';

type Range = 7 | 30 | 90;
const KIND_LABEL = { RENT: L('新租', 'New rentals'), RENEW: L('续费', 'Renewals'), HOLD_EXTEND: L('保号', 'Number holds'), SMS_PACK: L('短信包', 'SMS packs') } as const;
const DAY_MS = 86_400_000;

function change(now: number, before: number) {
  if (!before) return now ? L('上一周期无收入', 'No revenue in the previous period') : L('与上一周期持平', 'Same as previous period');
  const percent = Math.round((now - before) / before * 100);
  return percent >= 0 ? L(`比上一周期 +${percent}%`, `+${percent}% vs previous period`) : L(`比上一周期 ${percent}%`, `${percent}% vs previous period`);
}

/** /agent/revenue — the signed-in agent's own shop: cash revenue, order mix and numbers to renew on PinClode. */
export function RevenuePage() {
  useTitle(L('收益统计', 'Revenue'));
  const [range, setRange] = useState<Range>(30);
  const state = useLoad(signal => api.agentRevenue(range, signal), [range]);
  const data = state.data;
  const noShop = state.error instanceof OwnlineApiError && state.error.code === 'SHOP_NOT_OPEN';
  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('收益统计', 'Revenue')}
      lead={L('买家在你店里实际付出的现金。赠送金（邀请返利、发放的余额）抵扣的部分单独列出，不算收入。', 'Cash buyers actually paid in your shop. Amounts covered by bonus balance (referral rewards, grants) are listed separately and are not revenue.')}
      actions={<Segmented label={L('时间范围', 'Time range')} value={range} onChange={setRange} options={[{ value: 7, label: L('7 天', '7 d') }, { value: 30, label: L('30 天', '30 d') }, { value: 90, label: L('90 天', '90 d') }]} />} />
    {noShop ? <Panel><Empty icon={Receipt} title={L('还没有开店', 'No shop yet')} desc={L('开店并卖出号码后，这里会显示收益。', 'Revenue appears here once your shop sells numbers.')}
      action={<a className="ol-btn ol-btn-primary ol-btn-md" href="/agent/settings">{L('去开店', 'Open shop')}</a>} /></Panel>
      : state.error ? <ErrorBox error={state.error} onRetry={state.reload} /> : <><div className="oc-kpis">
        <Kpi label={L('现金收入', 'Cash revenue')} value={data?.totals.cash} money icon={Wallet} tone="ok" foot={data ? change(data.totals.cash, data.previous.cash) : undefined} />
        <Kpi label={L('订单', 'Orders')} value={data?.totals.orders} icon={Receipt} foot={data ? L(`上一周期 ${data.previous.orders} 单`, `${data.previous.orders} in previous period`) : undefined} />
        <Kpi label={L('赠送金抵扣', 'Paid with bonus')} value={data?.totals.bonus} money icon={Gift} tone="warn" foot={L('营销成本，不算收入', 'Marketing cost, not revenue')} />
        <Kpi label={L('在租号码', 'Active rentals')} value={data?.activeLeases} icon={Users} foot={data ? L(`${data.buyers} 位买家`, `${data.buyers} buyers`) : undefined} />
      </div><div className="oc-grid">

        <Panel span={8} title={L('每日现金收入', 'Daily cash revenue')} desc={L('按北京时间统计已完成订单', 'Completed orders by Beijing date')}>
          {!data ? <SkeletonRows rows={4} /> : <Bars rows={data.daily.map((day, index) => ({ key: day.date, label: day.date.slice(5), value: day.cash,
            tip: `${day.date} · ${day.orders} ${L('单', 'orders')}`, highlight: index === data.daily.length - 1 }))} format={usd} />}
        </Panel>
        <Panel span={4} title={L('收入构成', 'Revenue by type')}>
          {!data ? <SkeletonRows rows={4} /> : <table className="ol-table"><thead><tr><th>{L('类型', 'Type')}</th><th style={{ textAlign: 'right' }}>{L('订单', 'Orders')}</th><th style={{ textAlign: 'right' }}>{L('现金', 'Cash')}</th></tr></thead>
            <tbody>{(Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[]).map(kind => <tr key={kind}>
              <td>{KIND_LABEL[kind]}</td><td className="ol-mono" style={{ textAlign: 'right' }}>{data.byKind[kind].orders}</td>
              <td className="ol-mono" style={{ textAlign: 'right' }}>{usd(data.byKind[kind].cash)}</td></tr>)}</tbody></table>}
        </Panel>

        <Panel span={7} title={<span className="ol-row" style={{ gap: 8 }}><CalendarClock size={17} aria-hidden="true" />{L('需要在 PinClode 续费', 'Renew on PinClode')}</span>}
          desc={L('这些号码的买家租期比号码服务的有效期长。请在号码服务到期前到 PinClode 续费，同步后会自动从这里消失。', 'These rentals run past the number service period. Renew them on PinClode before that expiry; they leave this list after the next sync.')}
          action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href={PC_URL} target="_blank" rel="noreferrer">{L('打开 PinClode', 'Open PinClode')}</a>}>
          {!data ? <SkeletonRows rows={3} /> : !data.pcRenewals.length ? <Empty icon={CalendarClock} title={L('暂时不用续费', 'Nothing to renew')} desc={L('所有在租号码都在号码服务的有效期内。', 'Every active rental is covered by the number service period.')} />
            : <table className="ol-table"><thead><tr><th>{L('号码', 'Number')}</th><th>{L('号码服务到期', 'Service expiry')}</th><th>{L('买家到期', 'Rental ends')}</th><th /></tr></thead>
              <tbody>{data.pcRenewals.map(row => {
                const left = row.pcExpiresAt ? Math.floor((new Date(row.pcExpiresAt).getTime() - Date.now()) / DAY_MS) : null;
                return <tr key={row.leaseId}><td className="ol-mono">{formatPhone(row.number)}</td>
                  <td>{row.pcExpiresAt ? formatTime(row.pcExpiresAt) : L('未知', 'Unknown')}</td><td>{formatTime(row.leaseExpiresAt)}</td>
                  <td style={{ textAlign: 'right' }}>{left === null ? <Pill tone="warn">{L('缺少有效期', 'No expiry')}</Pill> : left <= 3 ? <Pill tone="bad">{left < 0 ? L('已过期', 'Expired') : L(`${left} 天内`, `within ${left} d`)}</Pill> : <Pill tone="mute">{L(`还有 ${left} 天`, `${left} d left`)}</Pill>}</td></tr>;
              })}</tbody></table>}
        </Panel>
        <Panel span={5} title={L('收入最多的号码', 'Top numbers')}>
          {!data ? <SkeletonRows rows={4} /> : !data.topNumbers.length ? <Empty icon={Receipt} title={L('这段时间还没有订单', 'No orders in this period')} />
            : <table className="ol-table"><thead><tr><th>{L('号码', 'Number')}</th><th style={{ textAlign: 'right' }}>{L('订单', 'Orders')}</th><th style={{ textAlign: 'right' }}>{L('现金', 'Cash')}</th></tr></thead>
              <tbody>{data.topNumbers.map(row => <tr key={row.number}><td className="ol-mono">{formatPhone(row.number)}</td>
                <td className="ol-mono" style={{ textAlign: 'right' }}>{row.orders}</td><td className="ol-mono" style={{ textAlign: 'right' }}>{usd(row.cash)}</td></tr>)}</tbody></table>}
        </Panel>
        <Panel span={12}><p className="ol-muted" style={{ margin: 0 }}>{L('号码服务（PinClode）的开卡、续费和托管成本尚未接入，这里只统计收入。PinClode 提供扣费查询接口后，会在这里显示每个号码的成本和利润。', 'PinClode card, renewal and hosting costs are not connected yet, so this page shows revenue only. Per-number cost and profit will appear once PinClode provides a charges API.')}</p></Panel>
      </div></>}
  </>;
}
