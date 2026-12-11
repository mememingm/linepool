import { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Clock, Coins, Gift, KeyRound, RefreshCw, Repeat, ShoppingBag, Smartphone, Ticket, UserPlus, Users, X } from 'lucide-react';
import type { AnalyticsTz, OwnlineAdminShopFilter, OwnlineAnalyticsPeople, OwnlineAnalyticsReportData } from '@linepool/contracts/ownline';
import { api, errorText, OwnlineApiError } from '../api';
import { Button, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Empty, Kpi, PageHead, Panel, Pill, Segmented, SkeletonRows, Track } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';
import { AdminUserDetailDrawer, ANALYTICS_EVENT_LABEL, foldDuplicateEvents, formatEventProps } from './AdminUserDetail';
import { ShopScopeSelect } from './ShopScopeSelect';

type Report = OwnlineAnalyticsReportData;
type Step = Report['funnel'][number]['step'];
type Interval = 'day' | 'week';
type Tab = 'insights' | 'web';
type CohortBy = 'signup' | 'first_order' | 'app_install';
type RetentionMetric = 'visit' | 'business';

const STEP_LABEL: Record<Step, { zh: string; en: string }> = {
  visit: { zh: '到访', en: 'Visited' },
  pick: { zh: '进入选号', en: 'Entered picker' },
  number_view: { zh: '查看号码', en: 'Viewed a number' },
  number_hold: { zh: '预留号码', en: 'Held a number' },
  auth: { zh: '注册 / 登录', en: 'Signup / login' },
  recharge_paid: { zh: '充值到账', en: 'Top-up credited' },
  rent_success: { zh: '租号成功', en: 'Rental' },
  first_sms: { zh: '付费首条短信', en: 'Paid first SMS' },
  renew: { zh: '续费', en: 'Renewed' },
  trial_claim: { zh: '领取体验号', en: 'Trial claimed' },
  later_paid: { zh: '后来付费', en: 'Paid later' },
};
const stepLabel = (step: Step) => L(STEP_LABEL[step].zh, STEP_LABEL[step].en);

const FUNNEL_STEPS: Step[] = ['visit', 'pick', 'number_view', 'number_hold', 'auth', 'recharge_paid', 'rent_success', 'first_sms', 'renew'];
const TRIAL_STEPS: Step[] = ['visit', 'trial_claim', 'first_sms', 'later_paid'];

const percent = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(value >= 0.1 || value === 0 ? 0 : 1)}%`;
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
const seconds = (value: number | null) => value === null ? '—' : value >= 120 ? L(`${Math.round(value / 60)} 分钟`, `${Math.round(value / 60)} min`)
  : value >= 10 ? `${value.toFixed(0)} ${L('秒', 's')}` : `${value.toFixed(1)} ${L('秒', 's')}`;
const peopleOf = (funnel: Report['funnel'], step: Step) => funnel.find(item => item.step === step)?.people ?? 0;
const todayIn = (tz: AnalyticsTz, offsetDays = 0) => {
  const shift = tz === 'Asia/Shanghai' ? 8 * 3600000 : 0;
  return new Date(Date.now() + shift + offsetDays * 86400000).toISOString().slice(0, 10);
};

/** /admin/analytics — Retention & number utilization insights + Official buyer web funnel & channels. */
export function AdminAnalytics() {
  useTitle(L('数据', 'Analytics'));
  const [tab, setTab] = useState<Tab>('insights');
  const [tz, setTz] = useState<AnalyticsTz>('Asia/Shanghai');
  const [includeInternal, setIncludeInternal] = useState(false);
  const [inspectUserId, setInspectUserId] = useState<string | null>(null);
  const internal = includeInternal ? 'include' as const : 'exclude' as const;

  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('数据', 'Analytics')}
      lead={L('全端留存矩阵、续费与号码利用率，以及官方网页转化漏斗与渠道归因。', 'Cross-channel cohort retention, lease renewals, number utilization, and official buyer web funnel.')}
      actions={<Segmented label={L('视图', 'View')} value={tab} onChange={setTab}
        options={[
          { value: 'insights', label: L('留存与号码利用率', 'Retention & utilization') },
          { value: 'web', label: L('网页漏斗与渠道', 'Web funnel & channels') },
        ]} />} />

    {tab === 'insights'
      ? <InsightsView tz={tz} setTz={setTz} internal={internal} includeInternal={includeInternal} setIncludeInternal={setIncludeInternal} onInspectUser={setInspectUserId} />
      : <WebFunnelView tz={tz} setTz={setTz} internal={internal} includeInternal={includeInternal} setIncludeInternal={setIncludeInternal} onInspectUser={setInspectUserId} />}

    {inspectUserId ? <AdminUserDetailDrawer userId={inspectUserId} tz={tz} onClose={() => setInspectUserId(null)} /> : null}
  </>;
}

// ---------------------------------------------------------------- Tab 1: Retention, Renewals, Number Utilization & OTP
function InsightsView({ tz, setTz, internal, includeInternal, setIncludeInternal, onInspectUser }: {
  tz: AnalyticsTz; setTz: (tz: AnalyticsTz) => void;
  internal: 'exclude' | 'include'; includeInternal: boolean; setIncludeInternal: (v: boolean) => void;
  onInspectUser: (userId: string) => void;
}) {
  const [days, setDays] = useState<30 | 60 | 90>(30);
  const [cohortBy, setCohortBy] = useState<CohortBy>('signup');
  const [metric, setMetric] = useState<RetentionMetric>('visit');
  const [shopId, setShopId] = useState<OwnlineAdminShopFilter>('OFFICIAL');
  const [cell, setCell] = useState<{ start: string; dayOffset: 1 | 3 | 7 | 14 | 30 } | null>(null);
  const key = JSON.stringify({ days, cohortBy, metric, internal, shopId, tz });
  const res = useLoad(async signal => ({
    key,
    data: await api.adminAnalyticsInsights({ days, cohortBy, metric, internal, shopId, tz }, signal),
  }), [days, cohortBy, metric, internal, shopId, tz]);
  const data = res.data?.key === key ? res.data.data : undefined;
  const error = res.loading ? undefined : res.error;

  const u = data?.numberUtilization;
  const ren = data?.renewals;
  const otp = data?.otp;

  return <>
    <Panel title={L('分析口径', 'Filters')} desc={L('留存矩阵按周群统计「第 N 天及之后仍有活跃」；点击任意有数据的格子可查看具体留存 / 流失用户名单。', 'Weekly cohorts showing N-day unbounded retention (active on day ≥ N). Click any cell to inspect retained or churned users.')}
      action={<Button size="sm" variant="ghost" disabled={res.loading} onClick={res.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>}>
      <div className="oc-toolbar" style={{ marginTop: 0, marginBottom: 0, padding: 0, border: 0, flexWrap: 'wrap', gap: 10 }}>
        <ShopScopeSelect value={shopId} onChange={v => { setShopId(v); setCell(null); }} />
        <Segmented label={L('时间窗口', 'Window')} value={days} onChange={v => { setDays(v); setCell(null); }}
          options={[{ value: 30, label: L('近 30 天', '30d') }, { value: 60, label: L('近 60 天', '60d') }, { value: 90, label: L('近 90 天', '90d') }]} />
        <Segmented label={L('分群方式', 'Cohort')} value={cohortBy} onChange={v => { setCohortBy(v); setCell(null); }}
          options={[
            { value: 'signup', label: L('按注册', 'By signup') },
            { value: 'first_order', label: L('按首单', 'By first order') },
            { value: 'app_install', label: L('按 App 安装', 'By app install') },
          ]} />
        <Segmented label={L('留存定义', 'Metric')} value={metric} onChange={v => { setMetric(v); setCell(null); }}
          options={[
            { value: 'visit', label: L('访问 / 收码留存', 'Visit or SMS') },
            { value: 'business', label: L('业务留存（收码/下单）', 'Business (SMS/order)') },
          ]} />
        <Segmented label={L('时区', 'Timezone')} value={tz} onChange={setTz}
          options={[{ value: 'Asia/Shanghai', label: L('北京时间', 'UTC+8') }, { value: 'UTC', label: 'UTC' }]} />
        <label className="ol-row" style={{ gap: 8, fontSize: 13, cursor: 'pointer' }}>
          <input type="checkbox" checked={includeInternal} onChange={e => setIncludeInternal(e.target.checked)} />
          {L('包含内部和测试账号', 'Include internal & test')}
        </label>
      </div>
    </Panel>

    {error ? <div style={{ marginTop: 16 }}><Panel><div role="alert" className="ol-error"><p>{errorText(error)}</p><Button size="sm" variant="ghost" onClick={res.reload}>{L('重试', 'Retry')}</Button></div></Panel></div> : null}
    {data && u && ren && otp ? <>
      <div className="oc-kpis" style={{ marginTop: 16 }}>
        <Kpi label={L('在租号码有短信占比', 'Active leased w/ SMS')} value={u.totalLeased ? Math.round(u.withSms / u.totalLeased * 100) : null} suffix="%" icon={Smartphone} tone="seal"
          foot={L(`${u.withSms} / ${u.totalLeased} 个在租号收到过短信 · 均 ${u.avgSmsPerActive} 条`, `${u.withSms}/${u.totalLeased} leased got SMS · avg ${u.avgSmsPerActive}`)} />
        <Kpi label={L('近 7 天活跃号占比', '7d active numbers')} value={u.totalLeased ? Math.round(u.active7d / u.totalLeased * 100) : null} suffix="%" icon={Clock} tone="info"
          foot={L(`${u.active7d} 个号近 7 天收过码 · ${u.zeroSmsOver24h} 个租满 24h 仍 0 短信`, `${u.active7d} active in 7d · ${u.zeroSmsOver24h} idle >24h`)} />
        <Kpi label={L('到期租约续费率', 'Lease renewal rate')} value={ren.rate !== null ? Math.round(ren.rate * 100) : null} suffix="%" icon={Repeat} tone="ok"
          foot={L(`续费 ${ren.renewedLeases} / 到期 ${ren.expiredLeases}（保号 ${ren.heldOnlyLeases}）`, `${ren.renewedLeases}/${ren.expiredLeases} renewed (${ren.heldOnlyLeases} held)`)} />
        <Kpi label={L('一次性接码成功率', 'OTP success rate')} value={otp.successRate !== null ? Math.round(otp.successRate * 100) : null} suffix="%" icon={KeyRound}
          foot={L(`成功 ${otp.received} / 总计 ${otp.totalOrders} · 复购 ${otp.repeatBuyers}/${otp.totalBuyers} 人`, `${otp.received}/${otp.totalOrders} · repeat ${otp.repeatBuyers}/${otp.totalBuyers}`)} />
      </div>

      <Panel title={L('周群留存矩阵（Cohort Retention）', 'Weekly cohort retention matrix')}
        desc={L('点击任意有数据的百分比格子，查看当批具体的留存 / 流失用户名单，并可点进单用户 360° 详情。', 'Click any populated cell to inspect retained vs churned people and open their 360° profile.')} pad={false}>
        {!data.cohorts.length ? <Empty icon={Users} title={L('该时间窗口内还没有样本', 'No cohorts in this window')} />
          : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
            <th>{L('周起始日', 'Week')}</th>
            <th style={{ textAlign: 'right' }}>{L('人数', 'Size')}</th>
            <th style={{ textAlign: 'right' }}>D1+</th>
            <th style={{ textAlign: 'right' }}>D3+</th>
            <th style={{ textAlign: 'right' }}>D7+</th>
            <th style={{ textAlign: 'right' }}>D14+</th>
            <th style={{ textAlign: 'right' }}>D30+</th>
          </tr></thead><tbody>{data.cohorts.map(row => <tr key={row.start}>
            <td className="oc-mono">{row.start}</td>
            <td className="oc-mono" style={{ textAlign: 'right' }}><b>{row.size}</b></td>
            {([
              [1, row.d1, row.d1Eligible],
              [3, row.d3, row.d3Eligible],
              [7, row.d7, row.d7Eligible],
              [14, row.d14, row.d14Eligible],
              [30, row.d30, row.d30Eligible],
            ] as const).map(([offset, hit, elig]) => {
              const r = ratio(hit, elig);
              const level = r === null ? 0 : r >= 0.5 ? 4 : r >= 0.3 ? 3 : r >= 0.15 ? 2 : r > 0 ? 1 : 0;
              const active = cell?.start === row.start && cell?.dayOffset === offset;
              return <td key={offset} style={{ padding: '4px 6px' }}>
                {elig ? <button type="button" className="oa-cohort-cell" data-level={level} data-on={active || undefined}
                  onClick={() => setCell(cur => cur?.start === row.start && cur?.dayOffset === offset ? null : { start: row.start, dayOffset: offset })}>
                  <span>{percent(r)}</span>
                  <small>{hit}/{elig}</small>
                </button> : <span className="ol-muted oc-mono" style={{ display: 'block', textAlign: 'right', padding: '6px 8px' }}>—</span>}
              </td>;
            })}
          </tr>)}</tbody></table></div>}
      </Panel>

      {cell ? <CohortPeoplePanel cohortBy={cohortBy} metric={metric} cohortStart={cell.start} dayOffset={cell.dayOffset} internal={internal} shopId={shopId} tz={tz}
        onInspectUser={onInspectUser} onClose={() => setCell(null)} /> : null}

      <div className="oc-grid">
        <Panel span={6} title={L('在租号码额度消耗分布', 'Active number quota usage')}
          desc={L('当前所有在租号码的运营商短信额度已用比例（衡量真实使用强度）。', 'Carrier SMS quota burned across currently active leases.')}>
          <div style={{ display: 'grid', gap: 10 }}>
            {u.quotaBuckets.map(b => {
              const label = b.bucket === 'unknown' ? L('暂无额度快照', 'No snapshot') : b.bucket;
              const tone = b.bucket === '>80%' ? 'bad' : b.bucket === '51-80%' ? 'warn' : b.bucket === '0%' ? 'mute' : 'ok';
              return <div key={b.bucket}>
                <div className="ol-row" style={{ justifyContent: 'space-between', fontSize: 13 }}><span>{label}</span><b className="oc-mono">{b.count}</b></div>
                <Track value={u.totalLeased ? b.count / u.totalLeased * 100 : 0} tone={tone} />
              </div>;
            })}
          </div>
        </Panel>
        <Panel span={6} title={L('到期租约续费拆解', 'Lease renewal breakdown')}
          desc={L('统计所有首期已到期的付费租约：对比收过短信 vs 0 短信的续费率差异。', 'Paid leases past their initial term: renewal rate with SMS vs 0 SMS.')}>
          <div className="oc-chart-stats">
            <div><b>{percent(ratio(ren.withSmsRenewed, ren.withSmsExpired))}</b><span>{L(`有短信 (${ren.withSmsRenewed}/${ren.withSmsExpired})`, `With SMS (${ren.withSmsRenewed}/${ren.withSmsExpired})`)}</span></div>
            <div><b>{percent(ratio(ren.zeroSmsRenewed, ren.zeroSmsExpired))}</b><span>{L(`0 短信 (${ren.zeroSmsRenewed}/${ren.zeroSmsExpired})`, `0 SMS (${ren.zeroSmsRenewed}/${ren.zeroSmsExpired})`)}</span></div>
          </div>
          {ren.byTier.length ? <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
            <th>{L('首期档位', 'Initial tier')}</th><th style={{ textAlign: 'right' }}>{L('已到期', 'Expired')}</th>
            <th style={{ textAlign: 'right' }}>{L('已续费', 'Renewed')}</th><th style={{ textAlign: 'right' }}>{L('续费率', 'Rate')}</th>
          </tr></thead><tbody>{ren.byTier.map(t => <tr key={t.tier}>
            <td className="oc-mono">{L(`${t.tier} 天`, `${t.tier} d`)}</td>
            <td className="oc-mono" style={{ textAlign: 'right' }}>{t.expired}</td>
            <td className="oc-mono" style={{ textAlign: 'right' }}>{t.renewed}</td>
            <td className="oc-mono" style={{ textAlign: 'right' }}>{percent(t.rate)}</td>
          </tr>)}</tbody></table></div> : <Empty icon={Repeat} title={L('暂无已到期的付费租约', 'No expired paid leases yet')} />}
        </Panel>
      </div>

      <div className="oc-grid">
        <Panel span={7} title={L(`租出满 24h 仍 0 短信的在租号（${u.idleLeases.length}）`, `Active leases with 0 SMS after 24h (${u.idleLeases.length})`)}
          desc={L('用来排查“买了吃灰”还是“线路收不到码”。点击用户打开 360° 洞察。', 'Check whether buyers are idle or numbers cannot receive SMS. Click a user for 360° insights.')} pad={false}>
          {!u.idleLeases.length ? <Empty icon={Smartphone} title={L('所有在租满 24h 的号码都已收到短信', 'Every lease >24h has received SMS')} />
            : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
              <th>{L('号码', 'Number')}</th><th>{L('号主', 'Owner')}</th><th style={{ textAlign: 'right' }}>{L('已租时长', 'Age')}</th><th>{L('到期', 'Expires')}</th>
            </tr></thead><tbody>{u.idleLeases.map(item => <tr key={item.leaseId}>
              <td className="oc-num">{formatPhone(item.number)}{item.isTrial ? <span style={{ marginLeft: 6 }}><Pill tone="info">{L('体验号', 'Trial')}</Pill></span> : null}</td>
              <td><button type="button" className="oa-link-btn" onClick={() => onInspectUser(item.userId)}>
                <span className="oc-cell-main">{item.userEmail}</span><span className="oc-cell-sub oc-mono">{item.userPublicNo}</span>
              </button></td>
              <td className="oc-mono" style={{ textAlign: 'right' }}>{item.hoursSinceStart >= 48 ? L(`${Math.floor(item.hoursSinceStart / 24)} 天`, `${Math.floor(item.hoursSinceStart / 24)}d`) : L(`${item.hoursSinceStart} 小时`, `${item.hoursSinceStart}h`)}</td>
              <td className="oc-mono">{item.expiresAt.slice(0, 10)}</td>
            </tr>)}</tbody></table></div>}
        </Panel>
        <Panel span={5} title={L(`一次性接码平台表现（近 ${days} 天）`, `OTP performance (${days}d)`)}
          desc={L('直接统计 ownline_otp_orders，包含各平台成功率与出码耗时。', 'Directly from ownline_otp_orders: success rate and latency by platform.')} pad={false}>
          <div className="oc-panel-body" style={{ paddingBottom: 8 }}>
            <div className="oc-chart-stats">
              <div><b>{otp.totalOrders}</b><span>{L('订单', 'orders')}</span></div>
              <div><b>{percent(otp.successRate)}</b><span>{L('出码率', 'success')}</span></div>
              <div><b>{seconds(otp.p50Seconds)}</b><span>P50</span></div>
              <div><b>{seconds(otp.p90Seconds)}</b><span>P90</span></div>
            </div>
          </div>
          {!otp.byPlatform.length ? <Empty icon={KeyRound} title={L('这段时间没有一次性接码订单', 'No OTP orders in this window')} />
            : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
              <th>{L('平台', 'Platform')}</th><th style={{ textAlign: 'right' }}>{L('总单', 'Total')}</th>
              <th style={{ textAlign: 'right' }}>{L('成功/失败', 'OK/Fail')}</th><th style={{ textAlign: 'right' }}>{L('成功率', 'Rate')}</th>
              <th style={{ textAlign: 'right' }}>P50</th>
            </tr></thead><tbody>{otp.byPlatform.map(p => <tr key={p.platformId}>
              <td>{p.platformName}</td>
              <td className="oc-mono" style={{ textAlign: 'right' }}>{p.total}</td>
              <td className="oc-mono" style={{ textAlign: 'right' }}>{p.received}/{p.failed}</td>
              <td className="oc-mono" style={{ textAlign: 'right' }}>{percent(p.successRate)}</td>
              <td className="oc-mono" style={{ textAlign: 'right' }}>{seconds(p.p50Seconds)}</td>
            </tr>)}</tbody></table></div>}
        </Panel>
      </div>
    </> : error ? null : <div style={{ marginTop: 16 }}><Panel><SkeletonRows rows={6} /></Panel></div>}
  </>;
}

function CohortPeoplePanel({ cohortBy, metric, cohortStart, dayOffset, internal, shopId, tz, onInspectUser, onClose }: {
  cohortBy: CohortBy; metric: RetentionMetric; cohortStart: string; dayOffset: 1 | 3 | 7 | 14 | 30;
  internal: 'exclude' | 'include'; shopId: OwnlineAdminShopFilter; tz: AnalyticsTz; onInspectUser: (userId: string) => void; onClose: () => void;
}) {
  const [state, setState] = useState<'retained' | 'churned'>('retained');
  const list = useLoad(signal => api.adminCohortPeople({ cohortBy, metric, cohortStart, dayOffset, state, internal, shopId, tz }, signal),
    [cohortBy, metric, cohortStart, dayOffset, state, internal, shopId, tz]);

  return <Panel title={L(`${cohortStart} 周群 · D${dayOffset}+ ${state === 'retained' ? '留存名单' : '流失名单'}`, `${cohortStart} cohort · D${dayOffset}+ ${state}`)}
    action={<div className="ol-row" style={{ gap: 8 }}>
      <Segmented label={L('留存或流失', 'State')} value={state} onChange={setState}
        options={[{ value: 'retained', label: L('留存用户', 'Retained') }, { value: 'churned', label: L('流失用户', 'Churned') }]} />
      <Button size="sm" variant="ghost" onClick={onClose}><X size={14} aria-hidden="true" /></Button>
    </div>} pad={false}>
    {list.error ? <div className="ol-error" style={{ padding: 16 }}><p>{errorText(list.error)}</p></div>
      : !list.data ? <div style={{ padding: 16 }}><SkeletonRows rows={4} /></div>
        : !list.data.people.length ? <Empty icon={Users} title={L('这一格没有人', 'Nobody here')} />
          : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
            <th>{L('用户 / 设备', 'User / Install')}</th><th>{L('加入时间', 'Joined')}</th><th>{L('最后活跃', 'Last active')}</th>
            <th style={{ textAlign: 'right' }}>{L('在租号', 'Active leases')}</th><th style={{ textAlign: 'right' }}>{L('收短信', 'SMS')}</th>
            <th style={{ textAlign: 'right' }}>{L('累计消费', 'Spend')}</th>
          </tr></thead><tbody>{list.data.people.map(p => <tr key={p.id}>
            <td>{p.kind === 'user' ? <button type="button" className="oa-link-btn" onClick={() => onInspectUser(p.id)}>
              <span className="oc-cell-main">{p.email ?? p.id.slice(0, 8)}</span><span className="oc-cell-sub oc-mono">{p.publicNo ?? ''}</span>
            </button> : <><span className="oc-cell-main">{p.email ?? L(`设备 ${p.id.slice(0, 8)}`, `Install ${p.id.slice(0, 8)}`)}</span><span className="oc-cell-sub oc-mono">{p.publicNo ?? p.id.slice(0, 8)}</span></>}</td>
            <td className="oc-mono">{formatTime(p.joinedAt)}</td>
            <td className="oc-mono">{p.lastActiveAt ? formatTime(p.lastActiveAt) : '—'}</td>
            <td className="oc-mono" style={{ textAlign: 'right' }}>{p.activeLeases}</td>
            <td className="oc-mono" style={{ textAlign: 'right' }}>{p.smsTotal}</td>
            <td className="oc-mono" style={{ textAlign: 'right' }}>{usd(p.totalSpend)}</td>
          </tr>)}</tbody></table></div>}
  </Panel>;
}

// ---------------------------------------------------------------- Tab 2: Official Buyer Web Funnel & Channels
function WebFunnelView({ tz, setTz, internal, includeInternal, setIncludeInternal, onInspectUser }: {
  tz: AnalyticsTz; setTz: (tz: AnalyticsTz) => void;
  internal: 'exclude' | 'include'; includeInternal: boolean; setIncludeInternal: (v: boolean) => void;
  onInspectUser: (userId: string) => void;
}) {
  const [from, setFrom] = useState(() => todayIn(tz, -6));
  const [to, setTo] = useState(() => todayIn(tz, 0));
  const [interval, setBucket] = useState<Interval>('day');
  const [source, setSource] = useState('');
  const [drill, setDrill] = useState<FunnelStep | null>(null);
  const reportKey = JSON.stringify({ from, to, interval, source: source || undefined, internal, tz });
  const report = useLoad(async signal => {
    const query = { from, to, interval, source: source || undefined, internal, tz };
    return { key: JSON.stringify(query), data: await api.adminAnalytics(query, signal) };
  }, [from, to, interval, source, internal, tz]);
  const data = report.data?.key === reportKey ? report.data.data : undefined;
  const error = report.loading ? undefined : report.error;
  const [channelOptions, setChannelOptions] = useState<string[]>([]);
  useEffect(() => { if (data && !source) setChannelOptions(data.availableSources); }, [data, source]);
  const channels = source ? channelOptions : (data?.availableSources ?? channelOptions);
  const signups = data?.sources.reduce((sum, row) => sum + row.signups, 0) ?? 0;
  const firstOrders = data?.sources.reduce((sum, row) => sum + row.firstOrders, 0) ?? 0;
  const recharged = data?.sources.reduce((sum, row) => sum + row.rechargeAmount, 0) ?? 0;
  const trialPaidRate = data && data.trial.claims ? data.trial.laterPaid / data.trial.claims : null;

  return <>
    <Panel title={L('范围', 'Range')} desc={L(`日期按 ${tz === 'Asia/Shanghai' ? '北京时间 (UTC+8)' : 'UTC'} 计算，含首尾两天；最多 90 天。`, `Dates use ${tz}; both ends included. Up to 90 days.`)}
      action={<Button size="sm" variant="ghost" disabled={report.loading} onClick={report.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>}>
      <div className="oc-toolbar" style={{ marginTop: 0, marginBottom: 0, padding: 0, border: 0 }}>
        <label className="ol-field" style={{ minWidth: 150, margin: 0 }}><span>{L('开始日期', 'From')}</span>
          <input className="ol-input" type="date" value={from} max={to} onChange={event => setFrom(event.target.value)} /></label>
        <label className="ol-field" style={{ minWidth: 150, margin: 0 }}><span>{L('结束日期', 'To')}</span>
          <input className="ol-input" type="date" value={to} min={from} onChange={event => setTo(event.target.value)} /></label>
        <Segmented label={L('按天或按周', 'By day or week')} value={interval} onChange={setBucket}
          options={[{ value: 'day', label: L('按天', 'Daily') }, { value: 'week', label: L('按周', 'Weekly') }]} />
        <Segmented label={L('时区', 'Timezone')} value={tz} onChange={setTz}
          options={[{ value: 'Asia/Shanghai', label: L('北京时间', 'UTC+8') }, { value: 'UTC', label: 'UTC' }]} />
        <label className="ol-field" style={{ minWidth: 200, margin: 0 }}><span>{L('渠道', 'Channel')}</span>
          <select className="ol-select" value={source} onChange={event => setSource(event.target.value)}>
            <option value="">{L('全部渠道', 'All channels')}</option>
            {channels.map(item => <option key={item} value={item}>{item}</option>)}
          </select></label>
        <label className="ol-row" style={{ gap: 8, fontSize: 13, alignSelf: 'end', paddingBottom: 10, cursor: 'pointer' }}>
          <input type="checkbox" checked={includeInternal} onChange={event => setIncludeInternal(event.target.checked)} />
          {L('包含内部和测试账号', 'Include internal & test')}</label>
      </div>
    </Panel>

    {error ? <div style={{ marginTop: 16 }}><Panel><div role="alert" className="ol-error"><p>{error instanceof OwnlineApiError && error.code === 'VALIDATION_ERROR' ? L('请选择不超过 90 天、且开始日期不晚于结束日期的范围。', 'Choose up to 90 days.') : errorText(error)}</p><Button size="sm" variant="ghost" onClick={report.reload}>{L('重试', 'Retry')}</Button></div></Panel></div> : null}
    {data ? <>
      <div className="oc-kpis" style={{ marginTop: 16 }}>
        <Kpi label={L('到访人数', 'Visitors')} value={peopleOf(data.funnel, 'visit')} icon={Users} tone="info" />
        <Kpi label={L('注册人数', 'Signups')} value={signups} icon={UserPlus} />
        <Kpi label={L('首单人数', 'First orders')} value={firstOrders} icon={ShoppingBag} tone="ok" />
        <Kpi label={L('充值金额', 'Top-ups')} value={recharged} money icon={Coins} />
        <Kpi label={L('体验号领取', 'Trial claims')} value={data.trial.claims} icon={Ticket}
          foot={L(`后来付费 ${data.trial.laterPaid} 人（${percent(trialPaidRate)}）`, `${data.trial.laterPaid} paid later (${percent(trialPaidRate)})`)} />
        <Kpi label={L('首条短信 P50', 'First SMS P50')} value={data.firstSms.p50Seconds} suffix={L(' 秒', ' s')} icon={Clock} decimals={1} />
      </div>

      <div className="oc-grid">
        <Panel span={7} title={L('核心漏斗', 'Core funnel')} desc={L('已将体验号首条短信从主漏斗拆出；点任意一步看具体是谁（支持直接打开 360° 用户洞察）。', 'Paid rental funnel (trial SMS separated). Click any step to inspect people.')}>
          <FunnelTable steps={data.funnel.filter(item => FUNNEL_STEPS.includes(item.step))} selected={drill} onPick={step => setDrill(current => current === step ? null : step as FunnelStep)} />
          <div className="ol-muted" style={{ fontSize: 12, marginTop: 12, display: 'grid', gap: 4 }}>
            {data.singleView !== undefined && peopleOf(data.funnel, 'visit') ? <span>{L(`到访 ${peopleOf(data.funnel, 'visit')} 人中，${data.singleView} 人仅浏览一页即离开，有效到访约 ${peopleOf(data.funnel, 'visit') - data.singleView} 人。`, `${data.singleView} single-page bounces; ~${peopleOf(data.funnel, 'visit') - data.singleView} engaged.`)}</span> : null}
            {data.internalExcluded ? <span>{L(`已排除 ${data.internalExcluded} 个内部 / 测试账号。`, `${data.internalExcluded} internal/test accounts excluded.`)}</span> : null}
          </div>
        </Panel>
        <Panel span={5} title={L('体验号短路', 'Trial short path')} desc={L('领取体验号到后来付费；体验号短信不混入付费主漏斗。', 'From trial claim to later paid rental.')}>
          <FunnelTable steps={data.trialFunnel.filter(item => TRIAL_STEPS.includes(item.step))} />
          <div className="ol-muted" style={{ fontSize: 12, marginTop: 10 }}>
            {L(`领取 ${data.trial.claims} 人，收到体验号短信 ${peopleOf(data.trialFunnel, 'first_sms')} 人，后来付费 ${data.trial.laterPaid} 人。`,
              `${data.trial.claims} claims, ${peopleOf(data.trialFunnel, 'first_sms')} got SMS, ${data.trial.laterPaid} paid later.`)}
          </div>
        </Panel>
      </div>

      {drill ? <PeoplePanel key={`${drill}|${reportKey}`} step={drill} from={from} to={to} source={source || undefined} internal={internal} tz={tz} onInspectUser={onInspectUser} onClose={() => setDrill(null)} /> : null}

      <Panel title={interval === 'day' ? L('逐日漏斗', 'Daily funnel') : L('逐周漏斗', 'Weekly funnel')} pad={false}>
        <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
          <th>{L('日期', 'Start')}</th>{FUNNEL_STEPS.map(step => <th key={step} style={{ textAlign: 'right' }}>{stepLabel(step)}</th>)}
          <th style={{ textAlign: 'right' }}>{L('到访→租号', 'Visit→rental')}</th>
        </tr></thead><tbody>{data.periods.map(period => {
          const visit = peopleOf(period.funnel, 'visit');
          const rentals = period.visitorsWhoRented ?? peopleOf(period.funnel, 'rent_success');
          return <tr key={period.start}>
            <td className="oc-mono">{period.start}</td>
            {FUNNEL_STEPS.map(step => <td key={step} className="oc-mono" style={{ textAlign: 'right' }}>{peopleOf(period.funnel, step)}</td>)}
            <td style={{ textAlign: 'right' }}><Pill tone={visit && rentals ? 'ok' : 'mute'}>{percent(visit ? rentals / visit : null)}</Pill></td>
          </tr>;
        })}</tbody></table></div>
      </Panel>

      <div className="oc-grid">
        <Panel span={7} title={L('渠道来源', 'Channels')} desc={L('已保留搜索引擎和外部来路（ref:google.com / ref:cn.bing.com），不再误归为 direct。', 'External referrers (ref:*) are preserved alongside utm:/invite:/shop:/direct.')} pad={false}>
          {!data.sources.length ? <Empty icon={AlertTriangle} title={L('这段时间还没有来源数据', 'No channel data')} />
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
        <Panel span={5} title={L('第一条短信', 'First SMS')} desc={L('从拿到号码到收到第一条短信的时长，含体验号。', 'Time from getting a number to the first SMS.')}>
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
        <Panel span={6} title={L('兑换码批次', 'Gift code batches')} pad={false}>
          {!data.gifts.length ? <Empty icon={Gift} title={L('这段时间还没有兑换', 'No redemptions')} />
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
        <Panel span={6} title={L('邀请', 'Invitations')}>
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

      <Panel title={L('失败原因', 'Failure reasons')} pad={false}>
        {!data.failures.length ? <Empty icon={AlertTriangle} title={L('这段时间没有失败记录', 'No failures')} />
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
    {geo?.hosting ? <Pill tone="warn">{L('机房/代理', 'DC/Proxy')}</Pill> : null}
    {count && count > 1 ? <span style={{ opacity: 0.75 }}>{L(`${count} IP`, `${count} IPs`)}</span> : null}
  </span>;
}

const shortId = (id: string) => id.slice(0, 8);
const ago = (iso: string) => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 60) return L(`${Math.max(minutes, 0)} 分钟前`, `${Math.max(minutes, 0)}m ago`);
  if (minutes < 1440) return L(`${Math.round(minutes / 60)} 小时前`, `${Math.round(minutes / 60)}h ago`);
  return L(`${Math.round(minutes / 1440)} 天前`, `${Math.round(minutes / 1440)}d ago`);
};
const span = (a: string, b: string) => {
  const s = Math.round((Date.parse(b) - Date.parse(a)) / 1000);
  return s < 60 ? L(`${s} 秒`, `${s}s`) : s < 3600 ? L(`${Math.round(s / 60)} 分钟`, `${Math.round(s / 60)}m`) : s < 86400 ? L(`${(s / 3600).toFixed(1)} 小时`, `${(s / 3600).toFixed(1)}h`) : L(`${Math.round(s / 86400)} 天`, `${Math.round(s / 86400)}d`);
};

function PeoplePanel({ step, from, to, source, internal, tz, onInspectUser, onClose }: {
  step: FunnelStep; from: string; to: string; source?: string; internal: 'exclude' | 'include'; tz: AnalyticsTz;
  onInspectUser: (userId: string) => void; onClose: () => void;
}) {
  const last = step === 'renew';
  const [mode, setMode] = useState<'stopped' | 'reached'>(last ? 'reached' : 'stopped');
  const [autoSwitched, setAutoSwitched] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const list = useLoad(signal => api.adminAnalyticsPeople({ step, mode, from, to, source, internal, tz }, signal), [step, mode, from, to, source, internal, tz]);
  useEffect(() => {
    if (!autoSwitched && mode === 'stopped' && list.data && list.data.total === 0) {
      setAutoSwitched(true);
      setMode('reached');
    }
  }, [autoSwitched, mode, list.data]);

  const next = FUNNEL_STEPS[FUNNEL_STEPS.indexOf(step) + 1];
  return <Panel title={mode === 'stopped' && next ? L(`停在「${stepLabel(step)}」的人`, `Stopped at "${stepLabel(step)}"`) : L(`到达「${stepLabel(step)}」的人`, `Reached "${stepLabel(step)}"`)}
    desc={L('按最近活动排序，点一行展开最新操作轨迹（已折叠重复刷新）；已注册账号可直接打开 360° 洞察。', 'Latest activity first; click a row for the newest-first trail, or open 360° insights for accounts.')}
    action={<div className="ol-row" style={{ gap: 8 }}>
      {!last ? <Segmented label={L('停在这一步或到达这一步', 'Stopped or reached')} value={mode} onChange={value => { setAutoSwitched(true); setMode(value); setOpen(null); }}
        options={[{ value: 'stopped', label: L('停在这一步', 'Stopped here') }, { value: 'reached', label: L('到达这一步', 'Reached') }]} /> : null}
      <Button size="sm" variant="ghost" onClick={onClose} aria-label={L('关闭', 'Close')}><X size={14} aria-hidden="true" /></Button>
    </div>} pad={false}>
    {list.error ? <div role="alert" className="ol-error" style={{ padding: 16 }}><p>{errorText(list.error)}</p><Button size="sm" variant="ghost" onClick={list.reload}>{L('重试', 'Retry')}</Button></div>
      : !list.data ? <div style={{ padding: 16 }}><SkeletonRows rows={4} /></div>
        : !list.data.people.length ? <Empty icon={Users} title={L('这一步没有人', 'Nobody here')} />
          : <div className="oc-table-wrap"><table className="ol-table oa-people"><thead><tr>
            <th>{L('访客 / 账号', 'Visitor / Account')}</th><th>{L('来源 / 设备', 'Source / Device')}</th>
            <th>{L('落地 → 离开', 'Landing → exit')}</th><th style={{ textAlign: 'right' }}>{L('页 / 事件 / 停留', 'Pages / Events / Stay')}</th>
            <th>{L('走到', 'Furthest')}</th><th>{L('最近', 'Last seen')}</th>
          </tr></thead><tbody>{list.data.people.map(person => <PersonRows key={person.person} person={person} from={from} to={to} tz={tz}
            open={open === person.person} onToggle={() => setOpen(current => current === person.person ? null : person.person)} onInspectUser={onInspectUser} />)}</tbody></table>
            {list.data.total > list.data.people.length ? <div className="ol-muted" style={{ fontSize: 12, padding: '10px 16px' }}>{L(`共 ${list.data.total} 人，显示最近 ${list.data.people.length} 人。`, `${list.data.total} people; showing latest ${list.data.people.length}.`)}</div> : null}
          </div>}
  </Panel>;
}

function PersonRows({ person, from, to, tz, open, onToggle, onInspectUser }: {
  person: Person; from: string; to: string; tz: AnalyticsTz; open: boolean; onToggle: () => void; onInspectUser: (userId: string) => void;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return <>
    <tr className="oa-person" data-open={open || undefined} onClick={onToggle} style={{ cursor: 'pointer' }}>
      <td>
        <span className="oc-cell-main" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <Chevron size={13} aria-hidden="true" style={{ flex: 'none' }} />
          <span style={{ overflowWrap: 'anywhere' }}>{person.email ?? L(`访客 ${shortId(person.person)}`, `Browser ${shortId(person.person)}`)}</span>
          {person.internal ? <Pill tone="warn">{L('内部', 'Internal')}</Pill> : null}
          {person.kind === 'account' ? <button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" style={{ padding: '1px 7px', fontSize: 11 }}
            onClick={e => { e.stopPropagation(); onInspectUser(person.person); }}>{L('360° 洞察', '360°')}</button> : null}
        </span>
        <IpLine ip={person.ip} geo={person.geo} country={person.country} count={person.ipCount} />
      </td>
      <td>
        <span className="oc-cell-main oc-mono" style={{ fontSize: 12 }}>{person.source}</span>
        <span className="oc-cell-sub oc-mono">{[person.device, person.referrer].filter(Boolean).join(' · ') || '—'}</span>
      </td>
      <td className="oc-mono" style={{ fontSize: 12, maxWidth: 220, overflowWrap: 'anywhere' }}>{person.landing ?? '—'}{person.exitPage && person.exitPage !== person.landing ? ` → ${person.exitPage}` : ''}</td>
      <td className="oc-mono" style={{ textAlign: 'right', fontSize: 12 }}>
        {person.pages} / {person.events}
        <span className="oc-cell-sub">{person.events > 1 ? span(person.firstSeen, person.lastSeen) : '—'}</span>
      </td>
      <td><Pill tone={person.furthest === 'rent_success' || person.furthest === 'first_sms' || person.furthest === 'renew' ? 'ok' : 'mute'}>{stepLabel(person.furthest)}</Pill></td>
      <td title={formatTime(person.lastSeen)} style={{ whiteSpace: 'nowrap' }}>{ago(person.lastSeen)}</td>
    </tr>
    {open ? <tr className="oa-trail-row"><td colSpan={6}><Trail person={person.person} from={from} to={to} tz={tz} /></td></tr> : null}
  </>;
}

function Trail({ person, from, to, tz }: { person: string; from: string; to: string; tz: AnalyticsTz }) {
  const trail = useLoad(signal => api.adminAnalyticsTimeline({ person, from, to, tz }, signal), [person, from, to, tz]);
  if (trail.error) return <div className="ol-error" style={{ padding: 8 }}><p>{errorText(trail.error)}</p></div>;
  if (!trail.data) return <SkeletonRows rows={3} />;
  const folded = foldDuplicateEvents(trail.data.events);
  let lastIp: string | null = null;
  return <ol className="oa-trail">{folded.map((event, index) => {
    const label = ANALYTICS_EVENT_LABEL[event.event];
    const ipChanged = Boolean(event.ip && event.ip !== lastIp);
    if (event.ip) lastIp = event.ip;
    const bad = event.event.endsWith('_fail') || event.event === 'recharge_cancel' || event.props.success === false;
    return <li key={index} data-tone={bad ? 'bad' : event.kind === 'SERVER' ? 'server' : undefined}>
      <time className="oc-mono">{formatTime(event.at)}</time>
      <b>{label ? L(label[0], label[1]) : event.event}{event.repeat > 1 ? ` ×${event.repeat}` : ''}</b>
      <span className="oc-mono">{event.page ?? ''}</span>
      <small className="oc-mono">{formatEventProps(event.props)}{event.referrer ? `  ${L('来自', 'from')} ${event.referrer}` : ''}{ipChanged ? `  IP ${event.ip}${placeText(event.geo, event.country) ? ` ${placeText(event.geo, event.country)}` : ''}` : ''}</small>
    </li>;
  })}{trail.data.truncated ? <li><small>{L('只显示最新 400 条。', 'Latest 400 events only.')}</small></li> : null}</ol>;
}
