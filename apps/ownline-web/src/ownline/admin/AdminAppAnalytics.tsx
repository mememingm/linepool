import { useEffect, useState } from 'react';
import { AlertTriangle, Bell, ChevronDown, ChevronRight, Clock, Download, Layers, RefreshCw, Repeat, Send, Smartphone, UserPlus, Users, X } from 'lucide-react';
import type { AnalyticsTz, DuplexFunnelItem, DuplexFunnelStep, OwnlineAppAnalyticsPeople, OwnlineAppAnalyticsReportData, OwnlineAppFunnelStep } from '@linepool/contracts/ownline';
import { api, errorText, OwnlineApiError } from '../api';
import { IS_DUPLEX } from '../brand';
import { Button, formatTime, useLoad, useTitle } from '../ui';
import { Empty, Kpi, PageHead, Panel, Pill, Segmented, SkeletonRows, Track } from '../console/kit';
import { L } from '../i18n';
import { AdminUserDetailDrawer, ANALYTICS_EVENT_LABEL, formatEventProps } from './AdminUserDetail';

type Report = OwnlineAppAnalyticsReportData;
type Step = OwnlineAppFunnelStep;
type Interval = 'day' | 'week';

const DUPLEX_STEP_LABEL: Record<DuplexFunnelStep, { label: [string, string]; hint: [string, string] }> = {
  app_active: { label: ['1. App 安装 / 活跃', '1. App active'], hint: ['时间范围内打开或安装 App 的独立设备', 'Active or new installs in range'] },
  signed_in: { label: ['2. 注册 / 登录', '2. Signed in'], hint: ['完成账号注册或登录绑定', 'Completed sign-up or login'] },
  got_number: { label: ['3. 成功拿号', '3. Got a number'], hint: ['完成专属美国号租用或持有在租号码', 'Rented or holds an active US number'] },
  outbound_sms: { label: ['4. 首次发出短信', '4. First outbound SMS'], hint: ['成功使用号码主动发送至少一条短信', 'Sent at least one outbound SMS'] },
  inbound_reply: { label: ['5. 收到对端回复', '5. Received reply'], hint: ['运营商确认发出后，同一租约收到同一联系人的回复', 'Reply from the same contact on the same lease after confirmed sending'] },
};

const STEP_LABEL: Record<Step, [string, string]> = IS_DUPLEX ? {
  install: ['安装并打开', 'Installed & opened'],
  signed_in: ['注册 / 登录', 'Signed up / in'],
  shop_view: ['浏览选号 / 档位', 'Viewed numbers / tiers'],
  got_number: ['拿到号码', 'Got a number'],
  wait_start: ['复制号码去用', 'Copied number'],
  first_code: ['收到第一条短信', 'First SMS arrived'],
  code_copy: ['复制验证码', 'Copied a code'],
} : {
  install: ['安装并打开', 'Installed & opened'],
  signed_in: ['注册 / 登录', 'Signed up / in'],
  shop_view: ['进入开卡或选号', 'Opened packs or picker'],
  got_number: ['拿到号码', 'Got a number'],
  wait_start: ['复制号码去用', 'Copied the number'],
  first_code: ['收到第一个验证码', 'First code arrived'],
  code_copy: ['复制验证码', 'Copied a code'],
};

const SCREEN_LABEL: Record<string, [string, string]> = {
  login: ['登录页', 'Sign-in'],
  inbox: IS_DUPLEX ? ['消息', 'Messages'] : ['收件箱', 'Inbox'],
  numbers: IS_DUPLEX ? ['号码', 'Lines'] : ['号码', 'Numbers'],
  packs: ['开卡', 'Packs'],
  me: IS_DUPLEX ? ['账户', 'Account'] : ['我的', 'Me'],
  pick: IS_DUPLEX ? ['选号', 'Picker'] : ['自选号码', 'Picker'],
  topup: ['充值', 'Top-up'], wallet: ['钱包', 'Wallet'], orders: ['订单', 'Orders'],
  invite: ['邀请', 'Invite'], gallery: ['图鉴', 'Gallery'], skin: ['换卡面', 'Faces'],
  renew: IS_DUPLEX ? ['续租与档位', 'Renew & tier'] : ['续费', 'Renew'],
  messages: IS_DUPLEX ? ['对话详情', 'Chat'] : ['短信列表', 'Messages'],
  trial: ['体验号', 'Trial'], gift: ['兑换码', 'Gift code'],
  feedback: ['反馈', 'Feedback'], update: ['更新', 'Update'],
};

const EVENT_LABEL: Record<string, [string, string]> = {
  pack_fail: ['开卡失败', 'Pack failed'], auth_fail: ['登录注册失败', 'Sign-in failed'], update_fail: ['更新失败', 'Update failed'],
  rent_fail: ['租号失败', 'Rental failed'], number_hold: ['预留号码失败', 'Hold failed'],
  pick_hold: ['自选锁号失败', 'Pick hold failed'], topup_fail: ['充值失败', 'Top-up failed'], renew_fail: ['续费失败', 'Renew failed'],
};

const label = (map: Record<string, [string, string]>, key: string) => map[key] ? L(map[key][0], map[key][1]) : key;
const percent = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(value >= 0.1 || value === 0 ? 0 : 1)}%`;
const ratio = (part: number, whole: number) => whole ? part / whole : null;
const seconds = (value: number | null) => value === null ? '—' : value >= 120 ? L(`${Math.round(value / 60)} 分钟`, `${Math.round(value / 60)} min`)
  : `${value.toFixed(value >= 10 ? 0 : 1)} ${L('秒', 's')}`;
const right = { textAlign: 'right' } as const;
const todayIn = (tz: AnalyticsTz, offsetDays = 0) => {
  const shift = tz === 'Asia/Shanghai' ? 8 * 3600000 : 0;
  return new Date(Date.now() + shift + offsetDays * 86400000).toISOString().slice(0, 10);
};
const ago = (iso: string) => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 60) return L(`${Math.max(minutes, 0)} 分钟前`, `${Math.max(minutes, 0)}m ago`);
  if (minutes < 1440) return L(`${Math.round(minutes / 60)} 小时前`, `${Math.round(minutes / 60)}h ago`);
  return L(`${Math.round(minutes / 1440)} 天前`, `${Math.round(minutes / 1440)}d ago`);
};

/** /admin/app-analytics — Android app funnel (OwnLine packs/notifications & NoonPing 5-step bidirectional funnel), retention & drill-down. */
export function AdminAppAnalytics() {
  useTitle(IS_DUPLEX ? L('App 双向漏斗与留存', 'App funnel & retention') : L('App 数据', 'App analytics'));
  const [tz, setTz] = useState<AnalyticsTz>('Asia/Shanghai');
  const [from, setFrom] = useState(() => todayIn('Asia/Shanghai', -6));
  const [to, setTo] = useState(() => todayIn('Asia/Shanghai', 0));
  const [interval, setBucket] = useState<Interval>('day');
  const [includeInternal, setIncludeInternal] = useState(false);
  const [drill, setDrill] = useState<Step | null>(null);
  const [inspectUserId, setInspectUserId] = useState<string | null>(null);
  const internal = includeInternal ? 'include' as const : 'exclude' as const;
  const reportKey = JSON.stringify({ from, to, interval, internal, tz });
  const report = useLoad(async signal => {
    const query = { from, to, interval, internal, tz };
    return { key: JSON.stringify(query), data: await api.adminAppAnalytics(query, signal) };
  }, [from, to, interval, internal, tz]);
  const data = report.data?.key === reportKey ? report.data.data : undefined;
  const error = report.loading ? undefined : report.error;

  return <>
    <PageHead
      eyebrow={L('经营', 'Business')}
      title={IS_DUPLEX ? L('App 双向漏斗与留存', 'App two-way funnel & retention') : L('App 数据', 'App analytics')}
      lead={IS_DUPLEX
        ? L('追踪 NoonPing 5 步双向激活漏斗（安装/活跃 → 注册登录 → 拿号 → 首次发信 → 收到回复）、留存率与设备异常。默认排除内部测试与模拟器。', 'Track NoonPing 5-step bidirectional activation funnel (Active → Signed in → Got number → First outbound SMS → Received reply), retention and errors. Internal/emulator installs excluded by default.')
        : L('OwnLine 安卓 App 转化漏斗（可点开看具体设备与轨迹）、留存、卡包卡面和后台通知受理率。默认自动排除内部测试账号与模拟器。', 'OwnLine Android app funnel (click any step to drill down), retention, packs, faces and notification acceptance. Internal/emulator installs excluded by default.')}
      actions={<Button size="sm" variant="ghost" disabled={report.loading} onClick={report.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>}
    />

    <Panel title={L('筛选范围', 'Range')} desc={L(`日期按 ${tz === 'Asia/Shanghai' ? '北京时间 (UTC+8)' : 'UTC'} 计算，含首尾两天；最多 90 天。`, `Dates use ${tz}; both ends included. Up to 90 days.`)}>
      <div className="oc-toolbar" style={{ marginTop: 0, marginBottom: 0, padding: 0, border: 0 }}>
        <label className="ol-field" style={{ minWidth: 150, margin: 0 }}><span>{L('开始日期', 'From')}</span>
          <input className="ol-input" type="date" value={from} max={to} onChange={event => setFrom(event.target.value)} /></label>
        <label className="ol-field" style={{ minWidth: 150, margin: 0 }}><span>{L('结束日期', 'To')}</span>
          <input className="ol-input" type="date" value={to} min={from} onChange={event => setTo(event.target.value)} /></label>
        <Segmented label={L('按天或按周', 'By day or week')} value={interval} onChange={setBucket}
          options={[{ value: 'day', label: L('按天', 'Daily') }, { value: 'week', label: L('按周', 'Weekly') }]} />
        <Segmented label={L('时区', 'Timezone')} value={tz} onChange={setTz}
          options={[{ value: 'Asia/Shanghai', label: L('北京时间', 'UTC+8') }, { value: 'UTC', label: 'UTC' }]} />
        <label className="ol-row" style={{ gap: 8, fontSize: 13, alignSelf: 'end', paddingBottom: 10, cursor: 'pointer' }}>
          <input type="checkbox" checked={includeInternal} onChange={event => setIncludeInternal(event.target.checked)} />
          {L('包含内部与模拟器设备', 'Include internal & emulators')}
        </label>
      </div>
    </Panel>

    {error ? <div style={{ marginTop: 16 }}><Panel><div role="alert" className="ol-error"><p>{error instanceof OwnlineApiError && error.code === 'VALIDATION_ERROR' ? L('请选择不超过 90 天、且开始日期不晚于结束日期的范围。', 'Choose up to 90 days.') : errorText(error)}</p><Button size="sm" variant="ghost" onClick={report.reload}>{L('重试', 'Retry')}</Button></div></Panel></div> : null}
    {data ? <Body data={data} interval={interval} drill={drill} onPickDrill={step => setDrill(cur => cur === step ? null : step)}
      from={from} to={to} internal={internal} tz={tz} reportKey={reportKey} onCloseDrill={() => setDrill(null)} onInspectUser={setInspectUserId} />
      : error ? null : <div style={{ marginTop: 16 }}><Panel><SkeletonRows rows={6} /></Panel></div>}
    {inspectUserId ? <AdminUserDetailDrawer userId={inspectUserId} tz={tz} onClose={() => setInspectUserId(null)} /> : null}
  </>;
}

function DuplexFunnelPanel({ steps }: { steps: DuplexFunnelItem[] }) {
  const top = Math.max(...steps.map(item => item.people), 1);
  const first = steps[0]?.people ?? 0;
  const last = steps[steps.length - 1]?.people ?? 0;
  return <Panel span={12} title={L('NoonPing 5 步双向激活漏斗', 'NoonPing 5-step bidirectional activation funnel')}
    desc={L('从 App 安装/活跃到收到对端回复的完整双向转化与各环节流失率。', 'Full-funnel two-way activation from App active to receiving a counterpart reply, with step drop-off.')}
    action={<Pill tone="seal">{L(`全链路转化 ${percent(ratio(last, first))}`, `Full-funnel ${percent(ratio(last, first))}`)}</Pill>}>
    <div style={{ display: 'grid', gap: 12 }}>
      {steps.map((item, idx) => {
        const meta = DUPLEX_STEP_LABEL[item.step];
        const prev = idx > 0 ? steps[idx - 1]!.people : null;
        const dropRate = prev && item.conversion !== null ? 1 - item.conversion : null;
        const tone = item.step === 'inbound_reply' ? 'ok' : item.step === 'outbound_sms' || item.step === 'got_number' ? 'seal' : 'info';
        return <div key={item.step} style={{ display: 'grid', gap: 5 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 190px) minmax(0, 1fr) 76px 96px 96px', gap: 12, alignItems: 'center' }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>{L(meta.label[0], meta.label[1])}</div>
              <div className="ol-muted" style={{ fontSize: 11.5 }}>{L(meta.hint[0], meta.hint[1])}</div>
            </div>
            <Track value={item.people / top * 100} tone={tone} />
            <b className="oc-mono" style={right}>{item.people} {L('人', '')}</b>
            <span className="oc-mono" style={{ ...right, fontSize: 12.5 }}>
              {idx === 0 ? L('基准 100%', 'Base 100%') : L(`步转 ${percent(item.conversion)}`, `Conv ${percent(item.conversion)}`)}
            </span>
            <span className="ol-muted oc-mono" style={{ ...right, fontSize: 12 }}>
              {dropRate !== null ? L(`流失 ${percent(dropRate)}`, `Drop ${percent(dropRate)}`) : '—'}
            </span>
          </div>
        </div>;
      })}
    </div>
  </Panel>;
}
function Body({ data, interval, drill, onPickDrill, from, to, internal, tz, reportKey, onCloseDrill, onInspectUser }: {
  data: Report; interval: Interval; drill: Step | null; onPickDrill: (step: Step) => void;
  from: string; to: string; internal: 'exclude' | 'include'; tz: AnalyticsTz; reportKey: string;
  onCloseDrill: () => void; onInspectUser: (userId: string) => void;
}) {
  const o = data.overview;
  const n = data.notifications;
  const r = data.retention;
  const topScreen = Math.max(...data.screens.map(row => row.views), 1);
  const duplexSteps = data.duplexFunnel ?? [];
  const outboundStep = duplexSteps.find(s => s.step === 'outbound_sms');
  const replyStep = duplexSteps.find(s => s.step === 'inbound_reply');
  return <>
    <div className="oc-kpis" style={{ marginTop: 16 }}>
      <Kpi label={L('新安装', 'New installs')} value={o.installs} icon={Download} tone="info" />
      <Kpi label={L('活跃设备', 'Active installs')} value={o.activeInstalls} icon={Smartphone}
        foot={L(`其中登录账号 ${o.activeUsers} 个`, `${o.activeUsers} signed-in accounts`)} />
      <Kpi label={L('App 内注册', 'Signups in app')} value={o.signups} icon={UserPlus} tone="ok" />
      <Kpi label={L('打开次数', 'Sessions')} value={o.sessions} icon={Users}
        foot={L(`单次使用中位数 ${seconds(o.medianSessionSeconds)}`, `Median session ${seconds(o.medianSessionSeconds)}`)} />
      <Kpi label={L('次日留存', 'Day-1 retention')} value={r.d1Eligible ? Math.round(r.d1 / r.d1Eligible * 100) : '—'} suffix={r.d1Eligible ? '%' : undefined} icon={Repeat}
        foot={L(`7 日留存 ${percent(ratio(r.d7, r.d7Eligible))}（${r.d7}/${r.d7Eligible}）`, `Day-7 ${percent(ratio(r.d7, r.d7Eligible))} (${r.d7}/${r.d7Eligible})`)} />
      {IS_DUPLEX && outboundStep ? (
        <Kpi label={L('首次发信 / 获回复', 'Sent / Replied')} value={outboundStep.people} icon={Send} tone="seal"
          foot={L(`收到回复 ${replyStep?.people ?? 0} 人（${percent(replyStep?.conversion ?? null)}）`, `Replies ${replyStep?.people ?? 0} (${percent(replyStep?.conversion ?? null)})`)} />
      ) : n ? (
        <Kpi label={L('后台通知受理率', 'Background notifications')} value={n.rate === null ? '—' : Math.round(n.rate * 100)} suffix={n.rate === null ? undefined : '%'} icon={Bell}
          tone={n.rate === null ? undefined : n.rate >= 0.9 ? 'ok' : n.rate >= 0.6 ? 'warn' : 'bad'}
          foot={L(`已受理 ${n.shown} · 未受理 ${n.missed} · ${n.notifyOffInstalls} 台关权限`, `${n.shown} ok · ${n.missed} missed · ${n.notifyOffInstalls} off`)} />
      ) : null}
    </div>

    {duplexSteps.length > 0 && (
      <div className="oc-grid">
        <DuplexFunnelPanel steps={duplexSteps} />
      </div>
    )}

    <div className="oc-grid">
      <Panel span={7} title={IS_DUPLEX ? L('设备事件漏斗（点击钻取设备）', 'Install funnel (click to drill down)') : L('新用户漏斗（点任意一步钻取）', 'New-user funnel (click to drill down)')}
        desc={IS_DUPLEX
          ? L('按客户端埋点统计设备转化，点击任意一步查看具体设备、账号、版本与操作轨迹。', 'Click any step to inspect devices, accounts and event trails.')
          : L('这段时间内新安装的设备，从打开 App 一直跟到范围结束。点击任意一步查看具体设备、账号、版本与操作轨迹。', 'New installs followed through range end. Click any step to inspect devices, accounts and trails.')}>
        <Funnel steps={data.funnel} selected={drill} onPick={onPickDrill} />
        {data.internalExcluded ? <div className="ol-muted" style={{ fontSize: 12, marginTop: 10 }}>
          {L(`已自动排除 ${data.internalExcluded} 台内部测试 / 模拟器 / 1.0.0 开发包设备。`, `${data.internalExcluded} internal, emulator or dev-build installs excluded.`)}
        </div> : null}
      </Panel>
      <Panel span={5} title={IS_DUPLEX ? L('新装留存', 'Install retention') : L('新装留存（更多见「数据 → 留存矩阵」）', 'Install retention')}
        desc={IS_DUPLEX
          ? L('新安装设备在次日 / 第 7 天再次打开 App 的比例。', 'Day-1 / Day-7 return rate of new installs.')
          : L('新安装设备在次日 / 第 7 天再次打开的比例；完整周群留存与可钻取名单在「数据 → 留存与号码利用率」。', 'Day-1 / Day-7 return rate of new installs. Full cohort matrix is under Analytics → Retention.')}>
        <div className="oc-chart-stats">
          <div><b>{percent(ratio(r.d1, r.d1Eligible))}</b><span>{L(`次日 · ${r.d1}/${r.d1Eligible}`, `Day 1 · ${r.d1}/${r.d1Eligible}`)}</span></div>
          <div><b>{percent(ratio(r.d7, r.d7Eligible))}</b><span>{L(`7 日 · ${r.d7}/${r.d7Eligible}`, `Day 7 · ${r.d7}/${r.d7Eligible}`)}</span></div>
        </div>
        {IS_DUPLEX && (
          <div className="oc-chart-stats" style={{ marginTop: 12 }}>
            <div><b>{data.preferences.zh}</b><span>{L('中文', 'Chinese')}</span></div>
            <div><b>{data.preferences.en}</b><span>{L('英文', 'English')}</span></div>
            <div><b>{data.preferences.dark}</b><span>{L('深色', 'Dark')}</span></div>
            <div><b>{data.preferences.light}</b><span>{L('浅色', 'Light')}</span></div>
          </div>
        )}
      </Panel>
    </div>

    {drill ? <AppPeoplePanel key={`${drill}|${reportKey}`} step={drill} from={from} to={to} internal={internal} tz={tz}
      onInspectUser={onInspectUser} onClose={onCloseDrill} /> : null}

    <Panel title={interval === 'day' ? L('逐日活跃', 'Daily activity') : L('逐周活跃', 'Weekly activity')} pad={false}>
      <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
        <th>{L('日期', 'Start')}</th><th style={right}>{L('新安装', 'Installs')}</th><th style={right}>{L('活跃设备', 'Active installs')}</th>
        <th style={right}>{L('登录账号', 'Accounts')}</th><th style={right}>{L('打开次数', 'Sessions')}</th>
      </tr></thead><tbody>{data.periods.map(row => <tr key={row.start}>
        <td className="oc-mono">{row.start}</td>
        <td className="oc-mono" style={right}>{row.installs}</td><td className="oc-mono" style={right}>{row.activeInstalls}</td>
        <td className="oc-mono" style={right}>{row.activeUsers}</td><td className="oc-mono" style={right}>{row.sessions}</td>
      </tr>)}</tbody></table></div>
    </Panel>

    {!IS_DUPLEX && n && (
      <div className="oc-grid">
        <Panel span={6} title={L('后台验证码通知受理', 'Background code notification acceptance')}
          desc={L('统计等待期内后台验证码是否被 Android 受理，同时监控关闭系统通知权限的设备数。', 'Background code notification post acceptance & devices with notifications disabled.')}>
          <div className="oc-chart-stats">
            <div><b>{percent(n.rate)}</b><span>{L('受理率', 'accepted')}</span></div>
            <div><b>{seconds(n.p50DelaySeconds)}</b><span>{L('延迟 P50', 'delay P50')}</span></div>
            <div><b>{seconds(n.p90DelaySeconds)}</b><span>{L('延迟 P90', 'delay P90')}</span></div>
            <div><b>{n.notifyOffInstalls}</b><span>{L('台关了通知权限', 'notify off')}</span></div>
          </div>
          <div style={{ display: 'grid', gap: 10 }}>
            {([[L('已允许后台运行', 'Battery exemption on'), n.batteryExempt], [L('未允许后台运行', 'Battery exemption off'), n.notExempt]] as const).map(([name, row]) =>
              <div key={name}><div className="ol-row" style={{ justifyContent: 'space-between', fontSize: 13 }}><span>{name}</span>
                <b className="oc-mono">{percent(row.rate)} <span className="ol-muted">({row.shown}/{row.shown + row.missed})</span></b></div>
              <Track value={(row.rate ?? 0) * 100} tone={row.rate === null ? 'mute' : row.rate >= 0.9 ? 'ok' : row.rate >= 0.6 ? 'warn' : 'bad'} /></div>)}
          </div>
        </Panel>
        <Panel span={6} title={L('按手机品牌', 'By phone maker')} pad={false}>
          {!n.byMaker.length ? <Empty icon={Bell} title={L('这段时间没有后台通知记录', 'No background notifications')} />
            : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('品牌', 'Maker')}</th>
              <th style={right}>{L('已受理', 'Accepted')}</th><th style={right}>{L('未受理', 'Not accepted')}</th><th style={right}>{L('受理率', 'Rate')}</th></tr></thead>
              <tbody>{n.byMaker.map(row => <tr key={row.maker}><td className="oc-mono">{row.maker}</td>
                <td className="oc-mono" style={right}>{row.shown}</td><td className="oc-mono" style={right}>{row.missed}</td>
                <td style={right}><Pill tone={row.rate === null ? 'mute' : row.rate >= 0.9 ? 'ok' : row.rate >= 0.6 ? 'warn' : 'bad'}>{percent(row.rate)}</Pill></td></tr>)}</tbody></table></div>}
        </Panel>
      </div>
    )}

    {!IS_DUPLEX && (
      <div className="oc-grid">
        <Panel span={5} title={L('卡包', 'Packs')} pad={false}>
          {!data.packs.length ? <Empty icon={Layers} title={L('这段时间没有开卡', 'No packs opened')} />
            : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('档位', 'Tier')}</th>
              <th style={right}>{L('滑动', 'Swipes')}</th><th style={right}>{L('开出', 'Opened')}</th><th style={right}>{L('失败', 'Failed')}</th><th style={right}>{L('成功率', 'Success')}</th></tr></thead>
              <tbody>{data.packs.map(row => <tr key={row.tier}><td className="oc-mono">{row.tier === 'unknown' ? '—' : L(`${row.tier} 天`, `${row.tier} days`)}</td>
                <td className="oc-mono" style={right}>{row.swipes}</td><td className="oc-mono" style={right}>{row.opens}</td>
                <td className="oc-mono" style={right}>{row.fails}</td><td style={right}>{percent(ratio(row.opens, row.swipes))}</td></tr>)}</tbody></table></div>}
        </Panel>
        <Panel span={7} title={L('卡面', 'Card faces')} pad={false}>
          {!data.faces.length ? <Empty icon={Layers} title={L('这段时间没有卡面记录', 'No face activity')} />
            : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('卡面', 'Face')}</th>
              <th style={right}>{L('开出', 'Revealed')}</th><th style={right}>{L('首次获得', 'First time')}</th><th style={right}>{L('主动换上', 'Chosen')}</th></tr></thead>
              <tbody>{data.faces.map(row => <tr key={row.face}><td className="oc-mono">{row.face}</td>
                <td className="oc-mono" style={right}>{row.opened}</td><td className="oc-mono" style={right}>{row.firstTime}</td>
                <td className="oc-mono" style={right}>{row.chosen}</td></tr>)}</tbody></table></div>}
        </Panel>
      </div>
    )}

    <div className="oc-grid">
      <Panel span={7} title={L('页面访问', 'Screens')}>
        {!data.screens.length ? <Empty icon={Smartphone} title={L('这段时间没有页面记录', 'No screen views')} />
          : <div style={{ display: 'grid', gap: 10 }}>{data.screens.map(row => <div key={row.screen} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 120px) minmax(0, 1fr) 56px 72px', gap: 12, alignItems: 'center' }}>
            <span style={{ fontSize: 13.5 }}>{label(SCREEN_LABEL, row.screen)}</span>
            <Track value={row.views / topScreen * 100} tone="info" />
            <b className="oc-mono" style={right}>{row.views}</b>
            <span className="ol-muted oc-mono" style={{ ...right, fontSize: 12 }}>{L(`${row.installs} 台`, `${row.installs} dev`)}</span>
          </div>)}</div>}
      </Panel>
      <Panel span={5} title={IS_DUPLEX ? L('版本与机型分布', 'Versions & makers') : L('设备与偏好', 'Devices and preferences')}>
        {!IS_DUPLEX && (
          <div className="oc-chart-stats">
            <div><b>{data.preferences.dark}</b><span>{L('深色', 'dark')}</span></div><div><b>{data.preferences.light}</b><span>{L('浅色', 'light')}</span></div>
            <div><b>{data.preferences.zh}</b><span>{L('中文', 'Chinese')}</span></div><div><b>{data.preferences.en}</b><span>{L('英文', 'English')}</span></div>
          </div>
        )}
        <Mini title={L('App 版本', 'App versions')} rows={data.versions.map(row => [row.version, row.installs])} />
        <Mini title={L('手机品牌', 'Makers')} rows={data.makers.map(row => [row.maker, row.installs])} />
      </Panel>
    </div>

    <div className="oc-grid">
      <Panel span={7} title={L('失败原因', 'Failure reasons')} pad={false}>
        {!data.failures.length ? <Empty icon={AlertTriangle} title={L('这段时间没有失败记录', 'No failures')} />
          : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('环节', 'Stage')}</th><th>{L('原因', 'Reason')}</th><th style={right}>{L('次数', 'Count')}</th></tr></thead>
            <tbody>{data.failures.map(row => <tr key={`${row.event}|${row.reason}`}><td>{label(EVENT_LABEL, row.event)}</td>
              <td className="oc-mono">{row.reason}</td><td className="oc-mono" style={right}>{row.count}</td></tr>)}</tbody></table></div>}
      </Panel>
      <Panel span={5} title={L('App 异常', 'App errors')} pad={false}>
        {!data.errors.length ? <Empty icon={Clock} title={L('这段时间没有异常', 'No errors')} />
          : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('类型', 'Kind')}</th><th style={right}>{L('次数', 'Count')}</th><th style={right}>{L('设备', 'Installs')}</th></tr></thead>
            <tbody>{data.errors.map(row => <tr key={row.kind}><td className="oc-mono">{row.kind}</td>
              <td className="oc-mono" style={right}>{row.count}</td><td className="oc-mono" style={right}>{row.installs}</td></tr>)}</tbody></table></div>}
      </Panel>
    </div>
  </>;
}

function Funnel({ steps, selected, onPick }: { steps: Report['funnel']; selected: Step | null; onPick: (step: Step) => void }) {
  const top = Math.max(...steps.map(item => item.people), 1);
  return <div style={{ display: 'grid', gap: 4 }}>{steps.map(item => {
    const row = { display: 'grid', gridTemplateColumns: 'minmax(0, 150px) minmax(0, 1fr) 56px 64px', gap: 12, alignItems: 'center' } as const;
    const inner = <>
      <span style={{ fontSize: 13.5 }}>{label(STEP_LABEL, item.step)}</span>
      <Track value={item.people / top * 100} tone={item.step === 'got_number' || item.step === 'first_code' ? 'seal' : 'info'} />
      <b className="oc-mono" style={right}>{item.people}</b>
      <span className="ol-muted oc-mono" style={{ ...right, fontSize: 12 }}>{percent(item.conversion)}</span>
    </>;
    return item.people ? <button key={item.step} type="button" className="oa-step" data-on={selected === item.step || undefined}
      onClick={() => onPick(item.step)} style={row}>{inner}</button>
      : <div key={item.step} style={{ ...row, padding: '4px 8px' }}>{inner}</div>;
  })}</div>;
}

type AppPerson = OwnlineAppAnalyticsPeople['people'][number];

function AppPeoplePanel({ step, from, to, internal, tz, onInspectUser, onClose }: {
  step: Step; from: string; to: string; internal: 'exclude' | 'include'; tz: AnalyticsTz;
  onInspectUser: (userId: string) => void; onClose: () => void;
}) {
  const last = step === 'code_copy';
  const [mode, setMode] = useState<'stopped' | 'reached'>(last ? 'reached' : 'stopped');
  const [autoSwitched, setAutoSwitched] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const list = useLoad(signal => api.adminAppAnalyticsPeople({ step, mode, from, to, internal, tz }, signal), [step, mode, from, to, internal, tz]);
  useEffect(() => {
    if (!autoSwitched && mode === 'stopped' && list.data && list.data.total === 0) {
      setAutoSwitched(true);
      setMode('reached');
    }
  }, [autoSwitched, mode, list.data]);

  return <Panel title={mode === 'stopped' && !last ? L(`停在「${label(STEP_LABEL, step)}」的设备`, `Stopped at "${label(STEP_LABEL, step)}"`) : L(`到达「${label(STEP_LABEL, step)}」的设备`, `Reached "${label(STEP_LABEL, step)}"`)}
    desc={L('点一行展开该台设备的完整 App 操作轨迹（最新优先）；已登录账号可直接点开 360° 洞察。', 'Click any row for this install\'s newest-first trail, or open 360° insights for signed-in accounts.')}
    action={<div className="ol-row" style={{ gap: 8 }}>
      {!last ? <Segmented label={L('停在或到达', 'Mode')} value={mode} onChange={v => { setAutoSwitched(true); setMode(v); setOpen(null); }}
        options={[{ value: 'stopped', label: L('停在这一步', 'Stopped here') }, { value: 'reached', label: L('到达这一步', 'Reached') }]} /> : null}
      <Button size="sm" variant="ghost" onClick={onClose}><X size={14} aria-hidden="true" /></Button>
    </div>} pad={false}>
    {list.error ? <div className="ol-error" style={{ padding: 16 }}><p>{errorText(list.error)}</p></div>
      : !list.data ? <div style={{ padding: 16 }}><SkeletonRows rows={4} /></div>
        : !list.data.people.length ? <Empty icon={Smartphone} title={L('这一步没有设备', 'No installs here')} />
          : <div className="oc-table-wrap"><table className="ol-table oa-people"><thead><tr>
            <th>{L('账号 / 设备', 'Account / Install')}</th><th>{IS_DUPLEX ? L('版本 / 品牌', 'Version / Maker') : L('版本 / 品牌 / 权限', 'Version / Maker / Perms')}</th>
            <th>{L('访问过的页面', 'Screens visited')}</th><th style={right}>{L('打开 / 事件', 'Sessions / Events')}</th>
            <th>{L('走到', 'Furthest')}</th><th>{L('最近', 'Last seen')}</th>
          </tr></thead><tbody>{list.data.people.map(p => <AppPersonRow key={p.installId} person={p} from={from} to={to} tz={tz}
            open={open === p.installId} onToggle={() => setOpen(cur => cur === p.installId ? null : p.installId)} onInspectUser={onInspectUser} />)}</tbody></table></div>}
  </Panel>;
}

function AppPersonRow({ person, from, to, tz, open, onToggle, onInspectUser }: {
  person: AppPerson; from: string; to: string; tz: AnalyticsTz; open: boolean; onToggle: () => void; onInspectUser: (userId: string) => void;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return <>
    <tr className="oa-person" data-open={open || undefined} onClick={onToggle} style={{ cursor: 'pointer' }}>
      <td>
        <span className="oc-cell-main" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <Chevron size={13} aria-hidden="true" style={{ flex: 'none' }} />
          <span>{person.email ?? L(`未登录设备 ${person.installId.slice(0, 8)}`, `Install ${person.installId.slice(0, 8)}`)}</span>
          {person.publicNo ? <span className="ol-muted oc-mono" style={{ fontSize: 11 }}>{person.publicNo}</span> : null}
          {person.internal ? <Pill tone="warn">{L('内部/测试', 'Internal')}</Pill> : null}
          {person.userId ? <button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" style={{ padding: '1px 7px', fontSize: 11 }}
            onClick={e => { e.stopPropagation(); onInspectUser(person.userId!); }}>{L('360° 洞察', '360°')}</button> : null}
        </span>
        <span className="oc-cell-sub oc-mono">{person.ip ? `${person.ip}${person.geo?.city || person.country ? ` · ${[person.geo?.country ?? person.country, person.geo?.city].filter(Boolean).join(' ')}` : ''}` : person.installId.slice(0, 13)}</span>
      </td>
      <td className="oc-mono" style={{ fontSize: 12 }}>
        <div>{[person.version, person.maker].filter(Boolean).join(' · ') || '—'}</div>
        {!IS_DUPLEX && (person.notifyOn !== undefined || person.batteryExempt !== undefined) && (
          <div className="ol-muted" style={{ fontSize: 11 }}>
            {person.notifyOn === false ? L('通知关', 'Notify off') : person.notifyOn === true ? L('通知开', 'Notify on') : '—'}
            {person.batteryExempt != null ? (person.batteryExempt ? L(' · 已豁免后台', ' · Bg ok') : L(' · 未豁免', ' · Bg off')) : ''}
          </div>
        )}
      </td>
      <td style={{ fontSize: 12, maxWidth: 220 }}>{person.screens.length ? person.screens.map(s => label(SCREEN_LABEL, s)).join('、') : '—'}</td>
      <td className="oc-mono" style={right}>{person.sessions} / {person.events}</td>
      <td><Pill tone={person.furthest === 'got_number' || person.furthest === 'first_code' || person.furthest === 'code_copy' ? 'ok' : 'mute'}>{label(STEP_LABEL, person.furthest)}</Pill></td>
      <td title={formatTime(person.lastSeen)} style={{ whiteSpace: 'nowrap' }}>{ago(person.lastSeen)}</td>
    </tr>
    {open ? <tr className="oa-trail-row"><td colSpan={6}><AppTrail installId={person.installId} from={from} to={to} tz={tz} /></td></tr> : null}
  </>;
}

function AppTrail({ installId, from, to, tz }: { installId: string; from: string; to: string; tz: AnalyticsTz }) {
  const trail = useLoad(signal => api.adminAppAnalyticsTimeline({ installId, from, to, tz }, signal), [installId, from, to, tz]);
  if (trail.error) return <div className="ol-error" style={{ padding: 8 }}><p>{errorText(trail.error)}</p></div>;
  if (!trail.data) return <SkeletonRows rows={3} />;
  return <ol className="oa-trail">{trail.data.events.map((event, index) => {
    const lbl = ANALYTICS_EVENT_LABEL[event.event];
    const bad = event.event.endsWith('_fail') || event.event === 'notify_missed' || event.event === 'topup_min_blocked' || event.props.success === false;
    return <li key={index} data-tone={bad ? 'bad' : event.kind === 'SERVER' ? 'server' : 'app'}>
      <time className="oc-mono">{formatTime(event.at)}</time>
      <b>{lbl ? L(lbl[0], lbl[1]) : event.event}</b>
      <span className="oc-mono">{event.page ? label(SCREEN_LABEL, event.page) : ''}</span>
      <small className="oc-mono">{formatEventProps(event.props)}</small>
    </li>;
  })}{trail.data.truncated ? <li><small>{L('只显示最新 400 条。', 'Latest 400 events only.')}</small></li> : null}</ol>;
}

function Mini({ title, rows }: { title: string; rows: [string, number][] }) {
  if (!rows.length) return null;
  return <div style={{ marginTop: 14 }}>
    <div className="ol-muted" style={{ fontSize: 12, marginBottom: 6 }}>{title}</div>
    <div style={{ display: 'grid', gap: 4 }}>{rows.slice(0, 8).map(([name, count]) =>
      <div key={name} className="ol-row" style={{ justifyContent: 'space-between', fontSize: 13 }}><span className="oc-mono">{name}</span><b className="oc-mono">{count}</b></div>)}</div>
  </div>;
}
