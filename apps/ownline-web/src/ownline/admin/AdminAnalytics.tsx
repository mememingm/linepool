import { useEffect, useState } from 'react';
import { AlertTriangle, Clock, Coins, Gift, RefreshCw, ShoppingBag, Ticket, UserPlus, Users } from 'lucide-react';
import type { OwnlineAnalyticsReportData } from '@linepool/contracts/ownline';
import { api, errorText, OwnlineApiError } from '../api';
import { Button, useLoad, useTitle } from '../ui';
import { Empty, Kpi, PageHead, Panel, Pill, Segmented, SkeletonRows, Track } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';

type Report = OwnlineAnalyticsReportData;
type Step = Report['funnel'][number]['step'];
type Interval = 'day' | 'week';

const STEP_LABEL: Record<Step, { zh: string; en: string }> = {
  visit: { zh: '到访', en: 'Visited' },
  pick: { zh: '进入选号', en: 'Entered picker' },
  number_view: { zh: '查看号码', en: 'Viewed a number' },
  number_hold: { zh: '预留号码', en: 'Held a number' },
  auth: { zh: '注册 / 登录', en: 'Signup / login' },
  recharge_paid: { zh: '充值到账', en: 'Top-up credited' },
  rent_success: { zh: '租号成功', en: 'Rental' },
  first_sms: { zh: '收到第一条短信', en: 'First SMS' },
  renew: { zh: '续费', en: 'Renewed' },
  trial_claim: { zh: '领取体验号', en: 'Trial claimed' },
  later_paid: { zh: '后来付费', en: 'Paid later' },
};
const stepLabel = (step: Step) => L(STEP_LABEL[step].zh, STEP_LABEL[step].en);

const FUNNEL_STEPS: Step[] = ['visit', 'pick', 'number_view', 'number_hold', 'auth', 'recharge_paid', 'rent_success', 'first_sms', 'renew'];
const TRIAL_STEPS: Step[] = ['visit', 'trial_claim', 'first_sms', 'later_paid'];

const percent = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(value >= 0.1 ? 0 : 1)}%`;
const seconds = (value: number | null) => value === null ? '—' : value >= 120 ? L(`${Math.round(value / 60)} 分钟`, `${Math.round(value / 60)} min`)
  : value >= 10 ? `${value.toFixed(0)} ${L('秒', 's')}` : `${value.toFixed(1)} ${L('秒', 's')}`;
const peopleOf = (funnel: Report['funnel'], step: Step) => funnel.find(item => item.step === step)?.people ?? 0;

/** /admin/analytics — official buyer web funnel, channels and campaign payoff. Read-only presentation of 074 events. */
export function AdminAnalytics() {
  useTitle(L('数据', 'Analytics'));
  const [from, setFrom] = useState(() => new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [interval, setBucket] = useState<Interval>('day');
  const [source, setSource] = useState('');
  const reportKey = JSON.stringify({ from, to, interval, source: source || undefined });
  const report = useLoad(async signal => {
    const query = { from, to, interval, source: source || undefined };
    return { key: JSON.stringify(query), data: await api.adminAnalytics(query, signal) };
  }, [from, to, interval, source]);
  const data = report.data?.key === reportKey ? report.data.data : undefined;
  const error = report.loading ? undefined : report.error;
  const [channelOptions, setChannelOptions] = useState<string[]>([]);
  useEffect(() => {
    if (data && !source) setChannelOptions(data.availableSources);
  }, [data, source]);
  const channels = source ? channelOptions : (data?.availableSources ?? channelOptions);
  const signups = data?.sources.reduce((sum, row) => sum + row.signups, 0) ?? 0;
  const firstOrders = data?.sources.reduce((sum, row) => sum + row.firstOrders, 0) ?? 0;
  const recharged = data?.sources.reduce((sum, row) => sum + row.rechargeAmount, 0) ?? 0;
  const trialPaidRate = data && data.trial.claims ? data.trial.laterPaid / data.trial.claims : null;

  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('数据', 'Analytics')}
      lead={L('官方店买家网页的转化、渠道和活动成效。只统计官方店，不包含代理店、App 和管理后台。', 'Official-store buyer web only: conversion, channels and campaign payoff. Agent shops, the app and this console are excluded.')}
      actions={<Button size="sm" variant="ghost" disabled={report.loading} onClick={report.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>} />

    <Panel title={L('范围', 'Range')} desc={L('日期按 UTC 计算，含首尾两天；周从周一开始。最多 90 天。', 'Dates are UTC calendar days, both ends included; weeks start on Monday. Up to 90 days.')}>
      <div className="oc-toolbar" style={{ marginTop: 0, marginBottom: 0, padding: 0, border: 0 }}>
        <label className="ol-field" style={{ minWidth: 160, margin: 0 }}><span>{L('开始日期', 'From')}</span>
          <input className="ol-input" type="date" value={from} max={to} onChange={event => setFrom(event.target.value)} /></label>
        <label className="ol-field" style={{ minWidth: 160, margin: 0 }}><span>{L('结束日期', 'To')}</span>
          <input className="ol-input" type="date" value={to} min={from} onChange={event => setTo(event.target.value)} /></label>
        <Segmented label={L('按天或按周', 'By day or week')} value={interval} onChange={setBucket}
          options={[{ value: 'day', label: L('按天', 'Daily') }, { value: 'week', label: L('按周', 'Weekly') }]} />
        <label className="ol-field" style={{ minWidth: 220, margin: 0 }}><span>{L('渠道', 'Channel')}</span>
          <select className="ol-select" value={source} onChange={event => setSource(event.target.value)}>
            <option value="">{L('全部渠道', 'All channels')}</option>
            {(channels).map(item => <option key={item} value={item}>{item}</option>)}
          </select></label>
      </div>
    </Panel>

    {error ? <div style={{ marginTop: 16 }}><Panel><div role="alert" className="ol-error"><p>{error instanceof OwnlineApiError && error.code === 'VALIDATION_ERROR' ? L('请选择不超过 90 天、且开始日期不晚于结束日期的范围。', 'Choose a range of up to 90 days with the start date on or before the end date.') : errorText(error)}</p><Button size="sm" variant="ghost" onClick={report.reload}>{L('重试', 'Retry')}</Button></div></Panel></div> : null}
    {data ? <>
          <div className="oc-kpis" style={{ marginTop: 16 }}>
            <Kpi label={L('到访人数', 'Visitors')} value={peopleOf(data.funnel, 'visit')} icon={Users} tone="info" />
            <Kpi label={L('注册人数', 'Signups')} value={signups} icon={UserPlus} />
            <Kpi label={L('首单人数', 'First orders')} value={firstOrders} icon={ShoppingBag} tone="ok" />
            <Kpi label={L('充值金额', 'Top-ups')} value={recharged} money icon={Coins} />
            <Kpi label={L('体验号领取', 'Trial claims')} value={data.trial.claims} icon={Ticket}
              foot={L(`后来付费 ${data.trial.laterPaid} 人（${percent(trialPaidRate)}）`, `${data.trial.laterPaid} paid later (${percent(trialPaidRate)})`)} />
            <Kpi label={L('首条短信 P50', 'First SMS P50')} value={data.firstSms.p50Seconds ?? undefined} suffix={data.firstSms.p50Seconds === null ? undefined : L(' 秒', ' s')} icon={Clock} decimals={1} />
          </div>

          <div className="oc-grid">
            <Panel span={7} title={L('核心漏斗', 'Core funnel')} desc={L('去重人数；已登录按账号计，未登录按浏览器计。转化率相对上一步。', 'Distinct people — account when signed in, browser otherwise. Conversion is against the previous step.')}>
              <FunnelTable steps={data.funnel.filter(item => FUNNEL_STEPS.includes(item.step))} />
            </Panel>
            <Panel span={5} title={L('体验号短路', 'Trial short path')} desc={L('领取体验号到后来付费；体验号下单不计入普通租号。', 'From trial claim to a later paid rental. Trial rentals never count as regular rentals.')}>
              <FunnelTable steps={data.trialFunnel.filter(item => TRIAL_STEPS.includes(item.step))} />
              <div className="ol-muted" style={{ fontSize: 12, marginTop: 10 }}>
                {L(`领取 ${data.trial.claims} 人，收到体验号短信 ${peopleOf(data.trialFunnel, 'first_sms')} 人，后来付费 ${data.trial.laterPaid} 人。`,
                  `${data.trial.claims} claims, ${peopleOf(data.trialFunnel, 'first_sms')} received an SMS, ${data.trial.laterPaid} paid later.`)}
              </div>
            </Panel>
          </div>

          <Panel title={interval === 'day' ? L('逐日漏斗', 'Daily funnel') : L('逐周漏斗', 'Weekly funnel')}
            desc={L('每一行是该日 / 周内发生的事件，不向前带入；转化率仍相对同期上一步。', 'Each row counts events inside that day/week; conversion is still against the previous step in the same row.')} pad={false}>
            <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
              <th>{L('日期', 'Start')}</th>{FUNNEL_STEPS.map(step => <th key={step} style={{ textAlign: 'right' }}>{stepLabel(step)}</th>)}
              <th style={{ textAlign: 'right' }}>{L('到访→租号', 'Visit→rental')}</th>
            </tr></thead><tbody>{data.periods.map(period => {
              const visit = peopleOf(period.funnel, 'visit');
              // Only visitors of this period who also rented inside it, never all renters (that ratio could exceed 1).
              const rentals = period.visitorsWhoRented ?? peopleOf(period.funnel, 'rent_success');
              return <tr key={period.start}>
                <td className="oc-mono">{period.start}</td>
                {FUNNEL_STEPS.map(step => <td key={step} className="oc-mono" style={{ textAlign: 'right' }}>{peopleOf(period.funnel, step)}</td>)}
                <td style={{ textAlign: 'right' }}><Pill tone={visit && rentals ? 'ok' : 'mute'}>{percent(visit ? rentals / visit : null)}</Pill></td>
              </tr>;
            })}</tbody></table></div>
          </Panel>

          <div className="oc-grid">
            <Panel span={7} title={L('渠道来源', 'Channels')} desc={L('按首次到访归因（历史首触，可能早于所选范围）。direct 为无参数直达，utm:/invite:/shop: 为来源类型。', 'Attributed to the historical first touch, which may predate the range. direct = no tags; utm:/invite:/shop: = channel type.')} pad={false}>
              {!data.sources.length ? <Empty icon={AlertTriangle} title={L('这段时间还没有来源数据', 'No channel data in this period')} />
                : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
                  <th>{L('来源', 'Source')}</th><th style={{ textAlign: 'right' }}>{L('到访', 'Visitors')}</th>
                  <th style={{ textAlign: 'right' }}>{L('注册', 'Signups')}</th><th style={{ textAlign: 'right' }}>{L('首单', 'First orders')}</th>
                  <th style={{ textAlign: 'right' }}>{L('充值金额', 'Top-ups')}</th>
                </tr></thead><tbody>{data.sources.map(row => <tr key={`${row.source}|${row.medium}|${row.campaign}|${row.invite}|${row.shopHost}`}>
                  <td><span className="oc-cell-main oc-mono">{row.source}</span>
                    <span className="oc-cell-sub">{[row.medium && `${L('媒介', 'medium')} ${row.medium}`, row.campaign && `${L('活动', 'campaign')} ${row.campaign}`].filter(Boolean).join(' · ') || '—'}</span></td>
                  <td className="oc-mono" style={{ textAlign: 'right' }}>{row.visitors}</td>
                  <td className="oc-mono" style={{ textAlign: 'right' }}>{row.signups}</td>
                  <td className="oc-mono" style={{ textAlign: 'right' }}>{row.firstOrders}</td>
                  <td className="oc-mono" style={{ textAlign: 'right' }}>{usd(row.rechargeAmount)}</td>
                </tr>)}</tbody></table></div>}
            </Panel>
            <Panel span={5} title={L('第一条短信', 'First SMS')} desc={L('从拿到号码到收到第一条短信的时长，含体验号。', 'Time from getting a number to the first SMS, trials included.')}>
              <div className="oc-chart-stats"><div><b>{seconds(data.firstSms.p50Seconds)}</b><span>P50</span></div><div><b>{seconds(data.firstSms.p90Seconds)}</b><span>P90</span></div></div>
              <div style={{ display: 'grid', gap: 10 }}>
                {([
                  [L('1 分钟内', 'Under 1 min'), data.firstSms.underMinute, 'ok'],
                  [L('1–10 分钟', '1–10 min'), data.firstSms.oneToTenMinutes, 'warn'],
                  [L('超过 10 分钟', 'Over 10 min'), data.firstSms.overTenMinutes, 'bad'],
                ] as const).map(([label, count, tone]) => {
                  const total = data.firstSms.underMinute + data.firstSms.oneToTenMinutes + data.firstSms.overTenMinutes;
                  return <div key={label}><div className="ol-row" style={{ justifyContent: 'space-between', fontSize: 13 }}><span>{label}</span><b className="oc-mono">{count}</b></div>
                    <Track value={total ? count / total * 100 : 0} tone={tone} /></div>;
                })}
              </div>
            </Panel>
          </div>

          <div className="oc-grid">
            <Panel span={6} title={L('兑换码批次', 'Gift code batches')} desc={L('成功兑换人数，以及兑换后在本范围内的租号 / 续费 / 额度包消费。', 'Successful redemptions, then spend on rentals, renewals and packs inside the range.')} pad={false}>
              {!data.gifts.length ? <Empty icon={Gift} title={L('这段时间还没有兑换', 'No redemptions in this period')} />
                : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('批次', 'Batch')}</th>
                  <th style={{ textAlign: 'right' }}>{L('兑换人数', 'Redeemers')}</th><th style={{ textAlign: 'right' }}>{L('后续消费', 'Spend')}</th>
                  <th style={{ textAlign: 'right' }}>{L('其中现金', 'Cash')}</th></tr></thead>
                  <tbody>{data.gifts.map(row => <tr key={row.batchId}>
                    <td><span className="oc-cell-main">{row.batchName ?? row.batchId}</span><span className="oc-cell-sub oc-mono">{row.batchId.slice(0, 8)}</span></td>
                    <td className="oc-mono" style={{ textAlign: 'right' }}>{row.redemptions}</td>
                    <td className="oc-mono" style={{ textAlign: 'right' }}>{usd(row.spend)}</td>
                    <td className="oc-mono" style={{ textAlign: 'right' }}>{usd(row.cashSpend)}</td>
                  </tr>)}</tbody></table></div>}
            </Panel>
            <Panel span={6} title={L('邀请', 'Invitations')} desc={L('分享次数、被邀请注册人数，以及他们注册后的消费。', 'Shares, invited signups, and what those signups spent afterwards.')}>
              <div className="oc-chart-stats">
                <div><b>{data.invitations.shares}</b><span>{L('次分享', 'shares')}</span></div>
                <div><b>{data.invitations.signups}</b><span>{L('人注册', 'signups')}</span></div>
                <div><b>{usd(data.invitations.spend)}</b><span>{L('后续消费', 'spend')}</span></div>
                <div><b>{usd(data.invitations.cashSpend)}</b><span>{L('其中现金', 'cash')}</span></div>
              </div>
              <div className="ol-muted" style={{ fontSize: 12 }}>{L('分享到注册转化 ', 'Share → signup ')}
                <Pill tone={data.invitations.shares ? 'info' : 'mute'}>{percent(data.invitations.shares ? data.invitations.signups / data.invitations.shares : null)}</Pill></div>
            </Panel>
          </div>

          <Panel title={L('失败原因', 'Failure reasons')} desc={L('号码预留失败和下单失败，按原因排序。', 'Failed number holds and failed rentals, ranked by reason.')} pad={false}>
            {!data.failures.length ? <Empty icon={AlertTriangle} title={L('这段时间没有失败记录', 'No failures in this period')} />
              : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('环节', 'Stage')}</th><th>{L('原因', 'Reason')}</th>
                <th style={{ textAlign: 'right' }}>{L('次数', 'Count')}</th></tr></thead>
                <tbody>{data.failures.map(row => <tr key={`${row.event}|${row.reason}`}>
                  <td>{row.event === 'number_hold' ? L('预留号码', 'Number hold') : L('租号下单', 'Rental')}</td>
                  <td className="oc-mono">{row.reason}</td><td className="oc-mono" style={{ textAlign: 'right' }}>{row.count}</td>
                </tr>)}</tbody></table></div>}
          </Panel>

        </> : error ? null : <div style={{ marginTop: 16 }}><Panel><SkeletonRows rows={6} /></Panel></div>}
  </>;
}

function FunnelTable({ steps }: { steps: Report['funnel'] }) {
  const top = Math.max(...steps.map(item => item.people), 1);
  return <div style={{ display: 'grid', gap: 12 }}>{steps.map(item => <div key={item.step} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 150px) minmax(0, 1fr) 56px 64px', gap: 12, alignItems: 'center' }}>
    <span style={{ fontSize: 13.5 }}>{stepLabel(item.step)}</span>
    <Track value={item.people / top * 100} tone={item.step === 'rent_success' || item.step === 'later_paid' ? 'seal' : 'info'} />
    <b className="oc-mono" style={{ textAlign: 'right' }}>{item.people}</b>
    <span className="ol-muted oc-mono" style={{ textAlign: 'right', fontSize: 12 }}>{percent(item.conversion)}</span>
  </div>)}</div>;
}
