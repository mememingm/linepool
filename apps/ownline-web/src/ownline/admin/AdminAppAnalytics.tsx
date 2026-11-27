import { useState } from 'react';
import { AlertTriangle, Bell, Clock, Download, Layers, RefreshCw, Repeat, Smartphone, UserPlus, Users } from 'lucide-react';
import type { OwnlineAppAnalyticsReportData } from '@linepool/contracts/ownline';
import { api, errorText, OwnlineApiError } from '../api';
import { Button, useLoad, useTitle } from '../ui';
import { Empty, Kpi, PageHead, Panel, Pill, Segmented, SkeletonRows, Track } from '../console/kit';
import { L } from '../i18n';

type Report = OwnlineAppAnalyticsReportData;
type Step = Report['funnel'][number]['step'];
type Interval = 'day' | 'week';

const STEP_LABEL: Record<Step, [string, string]> = {
  install: ['安装并打开', 'Installed & opened'],
  signed_in: ['注册 / 登录', 'Signed up / in'],
  shop_view: ['进入开卡或选号', 'Opened packs or picker'],
  got_number: ['拿到号码', 'Got a number'],
  wait_start: ['复制号码去用', 'Copied the number'],
  first_code: ['收到第一个验证码', 'First code arrived'],
  code_copy: ['复制验证码', 'Copied a code'],
};
const SCREEN_LABEL: Record<string, [string, string]> = {
  login: ['登录页', 'Sign-in'], inbox: ['收件箱', 'Inbox'], numbers: ['号码', 'Numbers'], packs: ['开卡', 'Packs'],
  me: ['我的', 'Me'], pick: ['自选号码', 'Picker'], topup: ['充值', 'Top-up'], wallet: ['钱包', 'Wallet'],
  orders: ['订单', 'Orders'], invite: ['邀请', 'Invite'], gallery: ['图鉴', 'Gallery'], skin: ['换卡面', 'Faces'],
  renew: ['续费', 'Renew'], messages: ['短信列表', 'Messages'], trial: ['体验号', 'Trial'], gift: ['兑换码', 'Gift code'],
  feedback: ['反馈', 'Feedback'], update: ['更新', 'Update'],
};
const EVENT_LABEL: Record<string, [string, string]> = {
  pack_fail: ['开卡失败', 'Pack failed'], auth_fail: ['登录注册失败', 'Sign-in failed'], update_fail: ['更新失败', 'Update failed'],
  rent_fail: ['租号失败', 'Rental failed'], number_hold: ['预留号码失败', 'Hold failed'],
};
const label = (map: Record<string, [string, string]>, key: string) => map[key] ? L(map[key][0], map[key][1]) : key;

const percent = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(value >= 0.1 || value === 0 ? 0 : 1)}%`;
const ratio = (part: number, whole: number) => whole ? part / whole : null;
const seconds = (value: number | null) => value === null ? '—' : value >= 120 ? L(`${Math.round(value / 60)} 分钟`, `${Math.round(value / 60)} min`)
  : `${value.toFixed(value >= 10 ? 0 : 1)} ${L('秒', 's')}`;
const right = { textAlign: 'right' } as const;

/** /admin/app-analytics — the OwnLine Android app: new-user funnel, retention, packs and faces, background notification acceptance. */
export function AdminAppAnalytics() {
  useTitle(L('App 数据', 'App analytics'));
  const [from, setFrom] = useState(() => new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [interval, setBucket] = useState<Interval>('day');
  const reportKey = JSON.stringify({ from, to, interval });
  const report = useLoad(async signal => {
    const query = { from, to, interval };
    return { key: JSON.stringify(query), data: await api.adminAppAnalytics(query, signal) };
  }, [from, to, interval]);
  const data = report.data?.key === reportKey ? report.data.data : undefined;
  const error = report.loading ? undefined : report.error;

  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('App 数据', 'App analytics')}
      lead={L('OwnLine 安卓 App 的使用情况。只记录事件名和简单参数，不记录号码、验证码和短信内容。', 'How the OwnLine Android app is used. Only event names and simple values are recorded — never numbers, codes or message text.')}
      actions={<Button size="sm" variant="ghost" disabled={report.loading} onClick={report.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>} />

    <Panel title={L('范围', 'Range')} desc={L('日期按 UTC 计算，含首尾两天；周从周一开始。最多 90 天。', 'Dates are UTC calendar days, both ends included; weeks start on Monday. Up to 90 days.')}>
      <div className="oc-toolbar" style={{ marginTop: 0, marginBottom: 0, padding: 0, border: 0 }}>
        <label className="ol-field" style={{ minWidth: 160, margin: 0 }}><span>{L('开始日期', 'From')}</span>
          <input className="ol-input" type="date" value={from} max={to} onChange={event => setFrom(event.target.value)} /></label>
        <label className="ol-field" style={{ minWidth: 160, margin: 0 }}><span>{L('结束日期', 'To')}</span>
          <input className="ol-input" type="date" value={to} min={from} onChange={event => setTo(event.target.value)} /></label>
        <Segmented label={L('按天或按周', 'By day or week')} value={interval} onChange={setBucket}
          options={[{ value: 'day', label: L('按天', 'Daily') }, { value: 'week', label: L('按周', 'Weekly') }]} />
      </div>
    </Panel>

    {error ? <div style={{ marginTop: 16 }}><Panel><div role="alert" className="ol-error"><p>{error instanceof OwnlineApiError && error.code === 'VALIDATION_ERROR' ? L('请选择不超过 90 天、且开始日期不晚于结束日期的范围。', 'Choose a range of up to 90 days with the start date on or before the end date.') : errorText(error)}</p><Button size="sm" variant="ghost" onClick={report.reload}>{L('重试', 'Retry')}</Button></div></Panel></div> : null}
    {data ? <Body data={data} interval={interval} />
      : error ? null : <div style={{ marginTop: 16 }}><Panel><SkeletonRows rows={6} /></Panel></div>}
  </>;
}

function Body({ data, interval }: { data: Report; interval: Interval }) {
  const o = data.overview;
  const n = data.notifications;
  const r = data.retention;
  const topScreen = Math.max(...data.screens.map(row => row.views), 1);
  return <>
    <div className="oc-kpis" style={{ marginTop: 16 }}>
      <Kpi label={L('新安装', 'New installs')} value={o.installs} icon={Download} tone="info" />
      <Kpi label={L('活跃设备', 'Active installs')} value={o.activeInstalls} icon={Smartphone}
        foot={L(`其中登录账号 ${o.activeUsers} 个`, `${o.activeUsers} signed-in accounts`)} />
      <Kpi label={L('App 内注册', 'Signups in app')} value={o.signups} icon={UserPlus} tone="ok" />
      <Kpi label={L('打开次数', 'Sessions')} value={o.sessions} icon={Users}
        foot={L(`单次使用中位数 ${seconds(o.medianSessionSeconds)}`, `Median session ${seconds(o.medianSessionSeconds)}`)} />
      <Kpi label={L('次日留存', 'Day-1 retention')} value={r.d1Eligible ? r.d1 / r.d1Eligible * 100 : undefined} suffix="%" decimals={0} icon={Repeat}
        foot={L(`7 日留存 ${percent(ratio(r.d7, r.d7Eligible))}（${r.d7}/${r.d7Eligible}）`, `Day-7 ${percent(ratio(r.d7, r.d7Eligible))} (${r.d7}/${r.d7Eligible})`)} />
      <Kpi label={L('后台通知受理率', 'Background notifications accepted')} value={n.rate === null ? undefined : n.rate * 100} suffix="%" decimals={0} icon={Bell}
        tone={n.rate === null ? undefined : n.rate >= 0.9 ? 'ok' : n.rate >= 0.6 ? 'warn' : 'bad'}
        foot={L(`已受理 ${n.shown} · 未受理 ${n.missed}`, `${n.shown} accepted · ${n.missed} without an accepted post`)} />
    </div>

    <div className="oc-grid">
      <Panel span={7} title={L('新用户漏斗', 'New-user funnel')} desc={L('这段时间内新安装的设备，从打开 App 一直跟到范围结束。转化率相对上一步。', 'Installs first opened in the range, followed to the end of the range. Conversion is against the previous step.')}>
        <Funnel steps={data.funnel} />
      </Panel>
      <Panel span={5} title={L('留存', 'Retention')} desc={L('新安装设备在第 1 天 / 第 7 天（UTC）又打开 App 的比例；还没到那一天的不计入。', 'Share of new installs that opened the app again on day 1 / day 7 (UTC); installs not yet that old are left out.')}>
        <div className="oc-chart-stats">
          <div><b>{percent(ratio(r.d1, r.d1Eligible))}</b><span>{L(`次日 · ${r.d1}/${r.d1Eligible}`, `Day 1 · ${r.d1}/${r.d1Eligible}`)}</span></div>
          <div><b>{percent(ratio(r.d7, r.d7Eligible))}</b><span>{L(`7 日 · ${r.d7}/${r.d7Eligible}`, `Day 7 · ${r.d7}/${r.d7Eligible}`)}</span></div>
        </div>
      </Panel>
    </div>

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

    <div className="oc-grid">
      <Panel span={6} title={L('后台验证码通知受理', 'Background code notification acceptance')}
        desc={L('只统计匹配等待号码、在等待时段内且有受理结果标记的验证码。已受理 = Android 校验通知权限和渠道后接受了通知提交，不代表用户看到了通知横幅；未受理 = 有效等待码没有对应的受理记录。旧版埋点无法区分真实漏报与误报，已排除。', 'Only codes matching the waited lease, inside its wait window, and carrying a recorded outcome are counted. Accepted = Android accepted the notification post after checking permission and channel — not proof the user saw a heads-up. Not accepted = a qualifying code had no accepted post. Legacy events that cannot separate true misses from false posts are excluded.')}>
        <div className="oc-chart-stats">
          <div><b>{percent(n.rate)}</b><span>{L('受理率', 'accepted')}</span></div>
          <div><b>{seconds(n.p50DelaySeconds)}</b><span>{L('延迟 P50', 'delay P50')}</span></div>
          <div><b>{seconds(n.p90DelaySeconds)}</b><span>{L('延迟 P90', 'delay P90')}</span></div>
          <div><b>{n.notifyOffInstalls}</b><span>{L('台关了通知权限', 'installs with notifications off')}</span></div>
        </div>
        <div style={{ display: 'grid', gap: 10 }}>
          {([[L('已允许后台运行', 'Battery exemption on'), n.batteryExempt], [L('未允许后台运行', 'Battery exemption off'), n.notExempt]] as const).map(([name, row]) =>
            <div key={name}><div className="ol-row" style={{ justifyContent: 'space-between', fontSize: 13 }}><span>{name}</span>
              <b className="oc-mono">{percent(row.rate)} <span className="ol-muted">({row.shown}/{row.shown + row.missed})</span></b></div>
            <Track value={(row.rate ?? 0) * 100} tone={row.rate === null ? 'mute' : row.rate >= 0.9 ? 'ok' : row.rate >= 0.6 ? 'warn' : 'bad'} /></div>)}
        </div>
      </Panel>
      <Panel span={6} title={L('按手机品牌', 'By phone maker')} desc={L('按手机品牌查看后台通知受理情况。', 'Notification acceptance by phone maker.')} pad={false}>
        {!n.byMaker.length ? <Empty icon={Bell} title={L('这段时间没有后台通知记录', 'No background notifications in this period')} />
          : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('品牌', 'Maker')}</th>
            <th style={right}>{L('已受理', 'Accepted')}</th><th style={right}>{L('未受理', 'Not accepted')}</th><th style={right}>{L('受理率', 'Rate')}</th></tr></thead>
            <tbody>{n.byMaker.map(row => <tr key={row.maker}><td className="oc-mono">{row.maker}</td>
              <td className="oc-mono" style={right}>{row.shown}</td><td className="oc-mono" style={right}>{row.missed}</td>
              <td style={right}><Pill tone={row.rate === null ? 'mute' : row.rate >= 0.9 ? 'ok' : row.rate >= 0.6 ? 'warn' : 'bad'}>{percent(row.rate)}</Pill></td></tr>)}</tbody></table></div>}
      </Panel>
    </div>

    <div className="oc-grid">
      <Panel span={5} title={L('卡包', 'Packs')} desc={L('按档位（剩余天数）：滑动开包、成功开出、失败。', 'By tier (days left): swipes, opened, failed.')} pad={false}>
        {!data.packs.length ? <Empty icon={Layers} title={L('这段时间没有开卡', 'No packs opened in this period')} />
          : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('档位', 'Tier')}</th>
            <th style={right}>{L('滑动', 'Swipes')}</th><th style={right}>{L('开出', 'Opened')}</th><th style={right}>{L('失败', 'Failed')}</th><th style={right}>{L('成功率', 'Success')}</th></tr></thead>
            <tbody>{data.packs.map(row => <tr key={row.tier}><td className="oc-mono">{row.tier === 'unknown' ? '—' : L(`${row.tier} 天`, `${row.tier} days`)}</td>
              <td className="oc-mono" style={right}>{row.swipes}</td><td className="oc-mono" style={right}>{row.opens}</td>
              <td className="oc-mono" style={right}>{row.fails}</td><td style={right}>{percent(ratio(row.opens, row.swipes))}</td></tr>)}</tbody></table></div>}
      </Panel>
      <Panel span={7} title={L('卡面', 'Card faces')} desc={L('开卡开出的卡面（其中第一次获得的）和用户主动换上的卡面。', 'Faces revealed by packs (first-time ones), and faces users switched to.')} pad={false}>
        {!data.faces.length ? <Empty icon={Layers} title={L('这段时间没有卡面记录', 'No face activity in this period')} />
          : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('卡面', 'Face')}</th>
            <th style={right}>{L('开出', 'Revealed')}</th><th style={right}>{L('首次获得', 'First time')}</th><th style={right}>{L('主动换上', 'Chosen')}</th></tr></thead>
            <tbody>{data.faces.map(row => <tr key={row.face}><td className="oc-mono">{row.face}</td>
              <td className="oc-mono" style={right}>{row.opened}</td><td className="oc-mono" style={right}>{row.firstTime}</td>
              <td className="oc-mono" style={right}>{row.chosen}</td></tr>)}</tbody></table></div>}
      </Panel>
    </div>

    <div className="oc-grid">
      <Panel span={7} title={L('页面访问', 'Screens')} desc={L('每个页面被打开的次数和设备数。', 'How often each screen was opened, and by how many installs.')}>
        {!data.screens.length ? <Empty icon={Smartphone} title={L('这段时间没有页面记录', 'No screen views in this period')} />
          : <div style={{ display: 'grid', gap: 10 }}>{data.screens.map(row => <div key={row.screen} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 110px) minmax(0, 1fr) 56px 72px', gap: 12, alignItems: 'center' }}>
            <span style={{ fontSize: 13.5 }}>{label(SCREEN_LABEL, row.screen)}</span>
            <Track value={row.views / topScreen * 100} tone="info" />
            <b className="oc-mono" style={right}>{row.views}</b>
            <span className="ol-muted oc-mono" style={{ ...right, fontSize: 12 }}>{L(`${row.installs} 台`, `${row.installs} dev`)}</span>
          </div>)}</div>}
      </Panel>
      <Panel span={5} title={L('设备与偏好', 'Devices and preferences')} desc={L('按每台活跃设备最后一次打开时的状态。', 'Each active install as last opened.')}>
        <div className="oc-chart-stats">
          <div><b>{data.preferences.dark}</b><span>{L('深色', 'dark')}</span></div><div><b>{data.preferences.light}</b><span>{L('浅色', 'light')}</span></div>
          <div><b>{data.preferences.zh}</b><span>{L('中文', 'Chinese')}</span></div><div><b>{data.preferences.en}</b><span>{L('英文', 'English')}</span></div>
        </div>
        <Mini title={L('版本', 'Versions')} rows={data.versions.map(row => [row.version, row.installs])} />
        <Mini title={L('品牌', 'Makers')} rows={data.makers.map(row => [row.maker, row.installs])} />
      </Panel>
    </div>

    <div className="oc-grid">
      <Panel span={7} title={L('失败原因', 'Failure reasons')} pad={false}>
        {!data.failures.length ? <Empty icon={AlertTriangle} title={L('这段时间没有失败记录', 'No failures in this period')} />
          : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('环节', 'Stage')}</th><th>{L('原因', 'Reason')}</th><th style={right}>{L('次数', 'Count')}</th></tr></thead>
            <tbody>{data.failures.map(row => <tr key={`${row.event}|${row.reason}`}><td>{label(EVENT_LABEL, row.event)}</td>
              <td className="oc-mono">{row.reason}</td><td className="oc-mono" style={right}>{row.count}</td></tr>)}</tbody></table></div>}
      </Panel>
      <Panel span={5} title={L('App 异常', 'App errors')} desc={L('App 捕获到的未处理异常类型。', 'Unhandled error types the app caught.')} pad={false}>
        {!data.errors.length ? <Empty icon={Clock} title={L('这段时间没有异常', 'No errors in this period')} />
          : <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('类型', 'Kind')}</th><th style={right}>{L('次数', 'Count')}</th><th style={right}>{L('设备', 'Installs')}</th></tr></thead>
            <tbody>{data.errors.map(row => <tr key={row.kind}><td className="oc-mono">{row.kind}</td>
              <td className="oc-mono" style={right}>{row.count}</td><td className="oc-mono" style={right}>{row.installs}</td></tr>)}</tbody></table></div>}
      </Panel>
    </div>
  </>;
}

function Funnel({ steps }: { steps: Report['funnel'] }) {
  const top = Math.max(...steps.map(item => item.people), 1);
  return <div style={{ display: 'grid', gap: 12 }}>{steps.map(item => <div key={item.step} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 150px) minmax(0, 1fr) 56px 64px', gap: 12, alignItems: 'center' }}>
    <span style={{ fontSize: 13.5 }}>{label(STEP_LABEL, item.step)}</span>
    <Track value={item.people / top * 100} tone={item.step === 'got_number' || item.step === 'first_code' ? 'seal' : 'info'} />
    <b className="oc-mono" style={right}>{item.people}</b>
    <span className="ol-muted oc-mono" style={{ ...right, fontSize: 12 }}>{percent(item.conversion)}</span>
  </div>)}</div>;
}

function Mini({ title, rows }: { title: string; rows: [string, number][] }) {
  if (!rows.length) return null;
  return <div style={{ marginTop: 14 }}>
    <div className="ol-muted" style={{ fontSize: 12, marginBottom: 6 }}>{title}</div>
    <div style={{ display: 'grid', gap: 4 }}>{rows.slice(0, 8).map(([name, count]) =>
      <div key={name} className="ol-row" style={{ justifyContent: 'space-between', fontSize: 13 }}><span className="oc-mono">{name}</span><b className="oc-mono">{count}</b></div>)}</div>
  </div>;
}
