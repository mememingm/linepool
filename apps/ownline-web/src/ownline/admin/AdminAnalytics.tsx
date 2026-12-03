import { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Clock, Coins, Gift, RefreshCw, ShoppingBag, Ticket, UserPlus, Users, X } from 'lucide-react';
import type { OwnlineAnalyticsPeople, OwnlineAnalyticsReportData } from '@linepool/contracts/ownline';
import { api, errorText, OwnlineApiError } from '../api';
import { Button, formatTime, useLoad, useTitle } from '../ui';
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
  const [includeInternal, setIncludeInternal] = useState(false);
  const [drill, setDrill] = useState<FunnelStep | null>(null);
  const internal = includeInternal ? 'include' as const : 'exclude' as const;
  const reportKey = JSON.stringify({ from, to, interval, source: source || undefined, internal });
  const report = useLoad(async signal => {
    const query = { from, to, interval, source: source || undefined, internal };
    return { key: JSON.stringify(query), data: await api.adminAnalytics(query, signal) };
  }, [from, to, interval, source, internal]);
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
        <label className="ol-row" style={{ gap: 8, fontSize: 13, alignSelf: 'end', paddingBottom: 10, cursor: 'pointer' }}>
          <input type="checkbox" checked={includeInternal} onChange={event => setIncludeInternal(event.target.checked)} />
          {L('包含内部和测试账号', 'Include internal and test accounts')}</label>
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
            <Panel span={7} title={L('核心漏斗', 'Core funnel')} desc={L('去重人数：登录过的浏览器算到它的账号上，同一个人登录前后只算一次。转化率相对上一步。点任意一步看具体是谁。', 'Distinct people: a browser that signed in counts as its account, so one person is counted once. Conversion is against the previous step. Click a step to see who.')}>
              <FunnelTable steps={data.funnel.filter(item => FUNNEL_STEPS.includes(item.step))} selected={drill} onPick={step => setDrill(current => current === step ? null : step as FunnelStep)} />
              <div className="ol-muted" style={{ fontSize: 12, marginTop: 12, display: 'grid', gap: 4 }}>
                {data.singleView !== undefined && peopleOf(data.funnel, 'visit') ? <span>{L(`到访的 ${peopleOf(data.funnel, 'visit')} 人里，${data.singleView} 人只打开了一个页面就再没有任何动作（秒退、链接预览或爬虫），有效到访约 ${peopleOf(data.funnel, 'visit') - data.singleView} 人。`, `${data.singleView} of ${peopleOf(data.funnel, 'visit')} visitors opened one page and did nothing else (bounces, link previews, crawlers); about ${peopleOf(data.funnel, 'visit') - data.singleView} engaged.`)}</span> : null}
                {data.internalExcluded ? <span>{L(`已排除 ${data.internalExcluded} 个内部 / 测试账号（管理员、演示号和配置的测试邮箱）。`, `${data.internalExcluded} internal or test accounts left out (admins, demo and configured test emails).`)}</span> : null}
              </div>
            </Panel>
            <Panel span={5} title={L('体验号短路', 'Trial short path')} desc={L('领取体验号到后来付费；体验号下单不计入普通租号。', 'From trial claim to a later paid rental. Trial rentals never count as regular rentals.')}>
              <FunnelTable steps={data.trialFunnel.filter(item => TRIAL_STEPS.includes(item.step))} />
              <div className="ol-muted" style={{ fontSize: 12, marginTop: 10 }}>
                {L(`领取 ${data.trial.claims} 人，收到体验号短信 ${peopleOf(data.trialFunnel, 'first_sms')} 人，后来付费 ${data.trial.laterPaid} 人。`,
                  `${data.trial.claims} claims, ${peopleOf(data.trialFunnel, 'first_sms')} received an SMS, ${data.trial.laterPaid} paid later.`)}
              </div>
            </Panel>
          </div>

          {drill ? <PeoplePanel key={`${drill}|${reportKey}`} step={drill} from={from} to={to} source={source || undefined} internal={internal} onClose={() => setDrill(null)} /> : null}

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

function FunnelTable({ steps, selected, onPick }: { steps: Report['funnel']; selected?: Step | null; onPick?: (step: Step) => void }) {
  const top = Math.max(...steps.map(item => item.people), 1);
  return <div style={{ display: 'grid', gap: onPick ? 4 : 12 }}>{steps.map(item => {
    const row = { display: 'grid', gridTemplateColumns: 'minmax(0, 150px) minmax(0, 1fr) 56px 64px', gap: 12, alignItems: 'center' } as const;
    const inner = <>
    <span style={{ fontSize: 13.5 }}>{stepLabel(item.step)}</span>
    <Track value={item.people / top * 100} tone={item.step === 'rent_success' || item.step === 'later_paid' ? 'seal' : 'info'} />
    <b className="oc-mono" style={{ textAlign: 'right' }}>{item.people}</b>
    <span className="ol-muted oc-mono" style={{ textAlign: 'right', fontSize: 12 }}>{percent(item.conversion)}</span>
    </>;
    return onPick && item.people ? <button key={item.step} type="button" className="oa-step" data-on={selected === item.step || undefined}
      title={L('看看这一步的人', 'See the people at this step')} onClick={() => onPick(item.step)} style={row}>{inner}</button>
      : <div key={item.step} style={{ ...row, padding: onPick ? '4px 8px' : undefined }}>{inner}</div>;
  })}</div>;
}

type FunnelStep = Exclude<Step, 'trial_claim' | 'later_paid'>;
type Person = OwnlineAnalyticsPeople['people'][number];
type IpGeo = NonNullable<Person['geo']>;

/** "US · California · Los Angeles" from the IP lookup, falling back to the Cloudflare country code. */
const placeText = (geo: IpGeo | null | undefined, country?: string | null) => {
  const parts = [geo?.country ?? country ?? null, geo?.region ?? null, geo?.city && geo.city !== geo.region ? geo.city : null].filter(Boolean);
  return parts.join(' · ');
};
const networkText = (geo: IpGeo | null | undefined) => geo?.org ? `${geo.org}${geo.asn ? ` (AS${geo.asn})` : ''}` : '';

function IpLine({ ip, geo, country, count }: { ip?: string | null; geo?: IpGeo | null; country?: string | null; count?: number }) {
  if (!ip && !country) return null;
  const place = placeText(geo, country);
  const network = networkText(geo);
  return <span className="oc-cell-sub oc-mono" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 11 }}
    title={[ip, place, network].filter(Boolean).join('\n')}>
    {ip ? <span>{ip}</span> : null}
    {place ? <span>{place}</span> : null}
    {network ? <span style={{ opacity: 0.75 }}>{network}</span> : null}
    {geo?.hosting ? <Pill tone="warn">{L('机房/代理', 'Datacenter/proxy')}</Pill> : null}
    {count && count > 1 ? <span style={{ opacity: 0.75 }}>{L(`共 ${count} 个 IP`, `${count} IPs`)}</span> : null}
  </span>;
}

const shortId = (id: string) => id.slice(0, 8);
const ago = (iso: string) => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 60) return L(`${Math.max(minutes, 0)} 分钟前`, `${Math.max(minutes, 0)} min ago`);
  if (minutes < 1440) return L(`${Math.round(minutes / 60)} 小时前`, `${Math.round(minutes / 60)} h ago`);
  return L(`${Math.round(minutes / 1440)} 天前`, `${Math.round(minutes / 1440)} d ago`);
};
const span = (a: string, b: string) => {
  const s = Math.round((Date.parse(b) - Date.parse(a)) / 1000);
  return s < 60 ? L(`${s} 秒`, `${s}s`) : s < 3600 ? L(`${Math.round(s / 60)} 分钟`, `${Math.round(s / 60)} min`) : s < 86400 ? L(`${(s / 3600).toFixed(1)} 小时`, `${(s / 3600).toFixed(1)} h`) : L(`${Math.round(s / 86400)} 天`, `${Math.round(s / 86400)} d`);
};

/** Drill-down behind one core-funnel step: who stopped there (or reached it), each row expanding to the raw event trail. */
function PeoplePanel({ step, from, to, source, internal, onClose }: { step: FunnelStep; from: string; to: string; source?: string; internal: 'exclude' | 'include'; onClose: () => void }) {
  const last = step === 'renew';
  const [mode, setMode] = useState<'stopped' | 'reached'>(last ? 'reached' : 'stopped');
  const [open, setOpen] = useState<string | null>(null);
  const list = useLoad(signal => api.adminAnalyticsPeople({ step, mode, from, to, source, internal }, signal), [step, mode, from, to, source, internal]);
  const next = FUNNEL_STEPS[FUNNEL_STEPS.indexOf(step) + 1];
  return <Panel title={mode === 'stopped' && next ? L(`停在「${stepLabel(step)}」的人`, `Stopped at "${stepLabel(step)}"`) : L(`到达「${stepLabel(step)}」的人`, `Reached "${stepLabel(step)}"`)}
    desc={mode === 'stopped' && next ? L(`最远只走到「${stepLabel(step)}」，之后的步骤一个都没做（这就是在这里流失的人）。按最近活动排序，点一行看完整操作记录。`, `"${stepLabel(step)}" is the furthest they got; no later step at all. Latest activity first; click a row for the full trail.`)
      : L('按最近活动排序，点一行看完整操作记录。', 'Latest activity first; click a row for the full trail.')}
    action={<div className="ol-row" style={{ gap: 8 }}>
      {!last ? <Segmented label={L('停在这一步或到达这一步', 'Stopped or reached')} value={mode} onChange={value => { setMode(value); setOpen(null); }}
        options={[{ value: 'stopped', label: L('停在这一步', 'Stopped here') }, { value: 'reached', label: L('到达这一步', 'Reached') }]} /> : null}
      <Button size="sm" variant="ghost" onClick={onClose} aria-label={L('关闭', 'Close')}><X size={14} aria-hidden="true" /></Button>
    </div>} pad={false}>
    {list.error ? <div role="alert" className="ol-error" style={{ padding: 16 }}><p>{errorText(list.error)}</p><Button size="sm" variant="ghost" onClick={list.reload}>{L('重试', 'Retry')}</Button></div>
      : !list.data ? <div style={{ padding: 16 }}><SkeletonRows rows={4} /></div>
      : !list.data.people.length ? <Empty icon={Users} title={L('这一步没有人', 'Nobody here')} />
      : <div className="oc-table-wrap"><table className="ol-table oa-people"><thead><tr>
          <th>{L('访客', 'Visitor')}</th><th>{L('来源', 'Source')}</th><th>{L('设备', 'Device')}</th>
          <th>{L('落地页 → 最后一页', 'Landing → last page')}</th><th style={{ textAlign: 'right' }}>{L('页面 / 事件', 'Pages / events')}</th>
          <th>{L('停留', 'Stay')}</th><th>{L('走到', 'Furthest')}</th><th>{L('最近', 'Last seen')}</th>
        </tr></thead><tbody>{list.data.people.map(person => <PersonRows key={person.person} person={person} from={from} to={to}
          open={open === person.person} onToggle={() => setOpen(current => current === person.person ? null : person.person)} />)}</tbody></table>
        {list.data.total > list.data.people.length ? <div className="ol-muted" style={{ fontSize: 12, padding: '10px 16px' }}>{L(`共 ${list.data.total} 人，显示最近的 ${list.data.people.length} 人。`, `${list.data.total} people; showing the latest ${list.data.people.length}.`)}</div> : null}
      </div>}
  </Panel>;
}

function PersonRows({ person, from, to, open, onToggle }: { person: Person; from: string; to: string; open: boolean; onToggle: () => void }) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return <>
    <tr className="oa-person" data-open={open || undefined} onClick={onToggle} style={{ cursor: 'pointer' }}>
      <td><span className="oc-cell-main" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Chevron size={13} aria-hidden="true" style={{ flex: 'none' }} />
        <span style={{ overflowWrap: 'anywhere' }}>{person.email ?? L(`访客 ${shortId(person.person)}`, `Browser ${shortId(person.person)}`)}</span>
        {person.internal ? <Pill tone="warn">{L('内部', 'Internal')}</Pill> : null}</span>
        <span className="oc-cell-sub">{person.kind === 'account' ? L('已注册账号', 'Account') : L('未登录', 'Not signed in')}{!person.ip && person.country ? ` · ${person.country}` : ''}</span>
        <IpLine ip={person.ip} geo={person.geo} country={person.country} count={person.ipCount} /></td>
      <td><span className="oc-cell-main oc-mono">{person.source}</span>{person.referrer ? <span className="oc-cell-sub">{person.referrer}</span> : null}</td>
      <td className="oc-mono">{person.device ?? '—'}</td>
      <td className="oc-mono" style={{ fontSize: 12 }}>{person.landing ?? '—'}{person.exitPage && person.exitPage !== person.landing ? ` → ${person.exitPage}` : ''}</td>
      <td className="oc-mono" style={{ textAlign: 'right' }}>{person.pages} / {person.events}</td>
      <td className="oc-mono">{person.events > 1 ? span(person.firstSeen, person.lastSeen) : '—'}</td>
      <td><Pill tone={person.furthest === 'rent_success' || person.furthest === 'first_sms' || person.furthest === 'renew' ? 'ok' : 'mute'}>{stepLabel(person.furthest)}</Pill></td>
      <td title={formatTime(person.lastSeen)}>{ago(person.lastSeen)}</td>
    </tr>
    {open ? <tr className="oa-trail-row"><td colSpan={8}><Trail person={person.person} from={from} to={to} /></td></tr> : null}
  </>;
}

const EVENT_LABEL: Record<string, [string, string]> = {
  page_view: ['浏览', 'Viewed'], cta_click: ['点击', 'Clicked'], area_select: ['选区号', 'Picked area'], number_view: ['查看号码', 'Viewed number'],
  number_hold: ['预留号码', 'Held number'], checkout_view: ['进入结账', 'Checkout'], signup: ['注册', 'Signed up'], login: ['登录', 'Signed in'],
  auth_fail: ['登录失败', 'Sign-in failed'], recharge_create: ['发起充值', 'Top-up started'], recharge_paid: ['充值到账', 'Top-up paid'],
  recharge_cancel: ['充值取消', 'Top-up cancelled'], rent_success: ['租号成功', 'Rented'], rent_fail: ['租号失败', 'Rental failed'],
  first_sms: ['收到第一条短信', 'First SMS'], renew: ['续费', 'Renewed'], code_copy: ['复制', 'Copied'], invite_share: ['分享邀请', 'Shared invite'],
  trial_claim: ['领取体验号', 'Claimed trial'], gift_redeem: ['兑换码', 'Redeemed gift'], pack_buy: ['买叠加包', 'Bought pack'],
};
const money = new Set(['price', 'amount', 'cash_spend']);
const propsText = (props: Record<string, unknown>) => Object.entries(props)
  .filter(([key, value]) => value !== null && value !== '' && key !== 'batch_id')
  .map(([key, value]) => `${key}=${money.has(key) && typeof value === 'number' ? usd(value) : String(value)}`).join('  ');

function Trail({ person, from, to }: { person: string; from: string; to: string }) {
  const trail = useLoad(signal => api.adminAnalyticsTimeline({ person, from, to }, signal), [person, from, to]);
  if (trail.error) return <div className="ol-error" style={{ padding: 8 }}><p>{errorText(trail.error)}</p></div>;
  if (!trail.data) return <SkeletonRows rows={3} />;
  let previous: string | null = null;
  let lastIp: string | null = null;
  return <ol className="oa-trail">{trail.data.events.map((event, index) => {
    const gap = previous ? Date.parse(event.at) - Date.parse(previous) : 0;
    previous = event.at;
    const label = EVENT_LABEL[event.event];
    const ipChanged = Boolean(event.ip && event.ip !== lastIp);
    if (event.ip) lastIp = event.ip;
    const bad = event.event.endsWith('_fail') || event.event === 'recharge_cancel' || event.props.success === false;
    return <li key={index} data-gap={gap > 30 * 60000 || undefined} data-tone={bad ? 'bad' : event.kind === 'SERVER' ? 'server' : undefined}>
      <time className="oc-mono">{formatTime(event.at)}</time>
      <b>{label ? L(label[0], label[1]) : event.event}</b>
      <span className="oc-mono">{event.page ?? ''}</span>
      <small className="oc-mono">{propsText(event.props)}{event.referrer ? `  ${L('来自', 'from')} ${event.referrer}` : ''}{ipChanged ? `  IP ${event.ip}${placeText(event.geo, event.country) ? ` ${placeText(event.geo, event.country)}` : ''}${event.geo?.org ? ` ${event.geo.org}` : ''}${event.geo?.hosting ? ` [${L('机房/代理', 'datacenter/proxy')}]` : ''}` : ''}</small>
    </li>;
  })}{trail.data.truncated ? <li><small>{L('只显示前 400 条。', 'First 400 events only.')}</small></li> : null}</ol>;
}
