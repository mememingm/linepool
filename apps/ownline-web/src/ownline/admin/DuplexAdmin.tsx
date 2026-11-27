import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCheck, Clock3, Layers, LogIn, MessageSquareX, Power, Search, Send, ShieldAlert } from 'lucide-react';
import type { AlertItem, BarRow, Tone } from '../console/kit';
import type { DuplexAdminOutbound, DuplexAdminSendGroup, DuplexAdminTierShop, DuplexCapabilityCode } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { Button, ErrorBox, Field, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Bars, Chips, Dot, Empty, Kpi, PageHead, Panel, Pill, SearchField, SkeletonRows, useAgo, useQueryParam } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';

/**
 * Duplex-only administrator pages (VITE_SITE=duplex): the send switch, the send log and tier prices.
 * Who uses them: Duplex operators. First thing they need: how many SMS went out today and whether any failed.
 */

export const GROUP: Record<DuplexAdminSendGroup, { label: string; tone: Tone }> = {
  IN_FLIGHT: { label: L('发送中', 'Sending'), tone: 'info' },
  SENT: { label: L('已发出', 'Sent'), tone: 'seal' },
  DELIVERED: { label: L('已送达', 'Delivered'), tone: 'ok' },
  FAILED: { label: L('失败', 'Failed'), tone: 'bad' },
  UNCERTAIN: { label: L('结果未知', 'Unknown'), tone: 'warn' },
};

/** What an error code means for an operator, in one line. Unknown codes are shown as-is. */
const ERROR_TEXT: Record<string, string> = {
  NOT_SENDABLE: L('提交前号码到期、档位变了或发信已关闭，没有发出', 'Lease ended, tier changed or sending was switched off before submission; nothing was sent'),
  PC_CONNECTION_UNAVAILABLE: L('PinClode 连接暂不可用，恢复后自动提交', 'PinClode connection unavailable; it is submitted once the connection recovers'),
  PC_STATUS_TIMEOUT: L('24 小时内没拿到最终状态', 'No final status within 24 hours'),
  SUBMIT_OUTCOME_UNKNOWN: L('连续 3 次提交结果不明，请到 PinClode 核对', 'Three submissions with unknown outcome; check in PinClode'),
  SUBMIT_CLAIM_EXPIRED: L('上次提交中断，已用同一编号重试', 'Previous submission was interrupted; retried with the same key'),
  PC_SEND_RESPONSE_UNKNOWN: L('PinClode 没有给出明确结果，会用同一编号重试', 'PinClode gave no clear result; retried with the same key'),
};
export const errorLabel = (code: string | null) => code ? ERROR_TEXT[code] ?? code : null;

const TIER: Record<DuplexCapabilityCode, string> = {
  RECEIVE: L('收短信', 'Receive'), SEND: L('收发短信', 'Send & receive'), MMS: L('+ 彩信', '+ MMS'), VOICE: L('+ 语音', '+ Voice'),
};

// ---------------------------------------------------------------- login (admins sign in with PinClode)
export function DuplexLogin() {
  useTitle(L('登录', 'Sign in'));
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const authError = new URLSearchParams(window.location.search).get('authError');
  const start = async () => {
    setState({ busy: true });
    try { window.location.assign((await api.pcAuthStart('AGENT_LOGIN')).authorizeUrl); } catch (error) { setState({ busy: false, error }); }
  };
  return <div className="ol-app"><main className="ol-main ol-narrow" style={{ paddingTop: '14vh' }}>
    <Panel title={L('Duplex 管理后台', 'Duplex Admin')} desc={L('使用已授权为管理员的 PinClode 账号登录', 'Sign in with a PinClode account that has administrator access')}>
      <div className="ol-stack">
        {authError && <Notice tone="bad">{L(`登录没有完成（${authError}），请重试。`, `Sign-in did not complete (${authError}). Please try again.`)}</Notice>}
        <Button disabled={state.busy} onClick={() => void start()}><LogIn size={15} aria-hidden="true" />{state.busy ? L('正在跳转…', 'Redirecting…') : L('用 PinClode 登录', 'Sign in with PinClode')}</Button>
        {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
      </div>
    </Panel>
  </main></div>;
}

// ---------------------------------------------------------------- overview: alerts + today's sending
export type DuplexStats = Awaited<ReturnType<typeof api.duplexStats>>;
export function duplexAlerts(stats: DuplexStats | undefined): AlertItem[] {
  if (!stats) return [];
  const alerts: AlertItem[] = [];
  if (!stats.sendEnabled) alerts.push({ key: 'send-off', tone: 'warn', icon: Power, title: L('发信已关闭', 'Sending is off'), desc: L('买家现在不能发短信，收短信不受影响', 'Buyers cannot send SMS; receiving is unaffected'), href: '/admin/send-settings' });
  if (stats.problems24h) alerts.push({ key: 'send-failed', tone: 'bad', icon: MessageSquareX, title: L('短信发送失败', 'SMS sending failed'), desc: L('24 小时内失败或结果未知的短信，看看原因', 'Failed or unknown in the last 24 hours — check why'), count: stats.problems24h, unit: L('条', 'SMS'), href: '/admin/sms?group=FAILED' });
  if (stats.stuck) alerts.push({ key: 'send-stuck', tone: 'warn', icon: Clock3, title: L('短信卡住了', 'SMS stuck'), desc: L('提交 10 分钟还没结果，或在等 PinClode 连接恢复', 'No result 10 minutes after submission, or waiting for the PinClode connection'), count: stats.stuck, unit: L('条', 'SMS'), href: '/admin/sms?group=IN_FLIGHT' });
  return alerts;
}

export function DuplexSendKpis({ stats }: { stats: DuplexStats | undefined }) {
  const t = stats?.today;
  return <div className="oc-kpis">
    <Kpi label={L('今日发出', 'Sent today')} icon={Send} tone="seal" value={t?.total} href="/admin/sms" foot={<span>{L(`近 14 天 ${stats ? stats.daily.reduce((s, d) => s + d.total, 0) : '—'} 条`, `${stats ? stats.daily.reduce((s, d) => s + d.total, 0) : '—'} in the last 14 days`)}</span>} />
    <Kpi label={L('今日送达', 'Delivered today')} icon={CheckCheck} tone="ok" value={t?.delivered} href="/admin/sms?group=DELIVERED" foot={<span>{L(`另有 ${t?.sent ?? '—'} 条已发出未回执`, `${t?.sent ?? '—'} more sent without receipt`)}</span>} />
    <Kpi label={L('今日失败', 'Failed today')} icon={MessageSquareX} tone="bad" value={t ? t.failed + t.uncertain : undefined} href="/admin/sms?group=FAILED" foot={<span>{L(`其中结果未知 ${t?.uncertain ?? '—'} 条`, `${t?.uncertain ?? '—'} with unknown outcome`)}</span>} />
    <Kpi label={L('发送中', 'In flight')} icon={Clock3} tone="info" value={t?.inFlight} href="/admin/sms?group=IN_FLIGHT" foot={<span>{stats?.sendEnabled === false ? L('发信已关闭', 'Sending is off') : L('等待 PinClode 回执', 'Waiting for PinClode')}</span>} />
  </div>;
}

export function DuplexSendTrend({ stats }: { stats: DuplexStats | undefined }) {
  const rows: BarRow[] = (stats?.daily ?? []).map((d, i, all) => ({ key: d.day, label: d.day.slice(5).replace('-', '/'), value: d.total,
    tip: d.failed ? L(`${d.day} · 失败 ${d.failed}`, `${d.day} · ${d.failed} failed`) : d.day, highlight: i === all.length - 1, tone: d.failed ? 'bad' : undefined }));
  return <Panel span={12} title={L('发信趋势', 'Sending trend')} desc={L('近 14 天每天发出的短信，红色表示当天有失败', 'SMS sent per day over 14 days; red means some failed that day')} action={<a href="/admin/sms">{L('发信记录', 'Send log')}</a>}>
    {!stats ? <SkeletonRows rows={4} /> : rows.some(r => r.value) ? <Bars rows={rows} unit={L(' 条', ' SMS')} /> : <Empty icon={Send} title={L('还没有人发过短信', 'No SMS sent yet')} />}
  </Panel>;
}

// ---------------------------------------------------------------- send log
export function SendLog() {
  useTitle(L('发信记录', 'Send log'));
  const groupParam = useQueryParam('group');
  const [group, setGroup] = useState<DuplexAdminSendGroup | ''>((groupParam as DuplexAdminSendGroup) || '');
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => { if (groupParam) setGroup(groupParam as DuplexAdminSendGroup); }, [groupParam]);
  useEffect(() => { const t = window.setTimeout(() => setSearch(term.trim()), 300); return () => window.clearTimeout(t); }, [term]);
  const first = useLoad(signal => api.duplexOutbound({ group: group || undefined, search: search || undefined }, signal), [group, search], 15000);
  const [extra, setExtra] = useState<DuplexAdminOutbound[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<DuplexAdminOutbound | null>(null);
  useEffect(() => { setExtra([]); setCursor(first.data?.nextCursor ?? null); }, [first.data]);
  const more = async () => {
    if (!cursor) return;
    setBusy(true);
    try { const next = await api.duplexOutbound({ group: group || undefined, search: search || undefined, cursor }); setExtra(e => [...e, ...next.items]); setCursor(next.nextCursor); }
    finally { setBusy(false); }
  };
  const items = first.data ? [...first.data.items, ...extra] : undefined;
  const ago = useAgo();
  const chips = [{ value: '' as DuplexAdminSendGroup | '', label: L('全部', 'All') },
    ...(Object.keys(GROUP) as DuplexAdminSendGroup[]).map(g => ({ value: g as DuplexAdminSendGroup | '', label: GROUP[g].label, tone: GROUP[g].tone }))];
  return <>
    <PageHead eyebrow={L('短信', 'SMS')} title={L('发信记录', 'Send log')} lead={L('买家从自己号码发出的每一条短信。状态每隔几秒向 PinClode 查询一次，失败的会写明原因。', 'Every SMS buyers sent from their numbers. Status is checked with PinClode every few seconds; failures show the reason.')} />
    <section className="oc-panel">
      <div className="oc-toolbar"><Chips label={L('按状态筛选', 'Filter by status')} items={chips} value={group} onChange={setGroup} /><span className="oc-grow" />
        <SearchField value={term} onChange={setTerm} placeholder={L('号码、邮箱、U 编号或内容', 'Number, email, U-ID or text')} /></div>
      {first.error ? <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div> : !items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : !items.length ? <Empty icon={search ? Search : Send} title={search || group ? L('没有符合条件的短信', 'No matching SMS') : L('还没有人发过短信', 'No SMS sent yet')} desc={search || group ? L('换个条件试试。', 'Try different filters.') : undefined} /> :
        <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('时间', 'Time')}</th><th>{L('买家', 'Buyer')}</th><th>{L('从', 'From')}</th><th>{L('发给', 'To')}</th><th>{L('内容', 'Text')}</th><th>{L('状态', 'Status')}</th></tr></thead>
          <tbody>{items.map(row => <tr key={row.id} onClick={() => setOpen(row)} style={{ cursor: 'pointer' }}>
            <td title={formatTime(row.createdAt)}>{ago(row.createdAt)}</td>
            <td><span className="oc-cell-main" style={{ fontWeight: 500 }}>{row.buyer.displayName}</span><span className="oc-cell-sub oc-mono">{row.buyer.publicNo}</span></td>
            <td className="oc-num">{formatPhone(row.from)}</td><td className="oc-num">{formatPhone(row.to)}</td>
            <td style={{ maxWidth: 320 }}><span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.content}</span></td>
            <td><Dot tone={GROUP[row.group].tone}>{GROUP[row.group].label}</Dot>{row.errorCode && <span className="oc-cell-sub" title={row.errorCode}>{errorLabel(row.errorCode)}</span>}</td>
          </tr>)}</tbody></table></div>}
      {cursor && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={busy} onClick={() => void more()}>{busy ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button></div>}
    </section>
    {open && <Modal title={L('短信详情', 'SMS details')} desc={`${formatPhone(open.from)} → ${formatPhone(open.to)}`} onClose={() => setOpen(null)} footer={<Button variant="ghost" onClick={() => setOpen(null)}>{L('关闭', 'Close')}</Button>}>
      <div className="ol-stack">
        <p style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{open.content}</p>
        <dl className="oc-dl" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 16px', fontSize: 13.5 }}>
          <dt className="ol-muted">{L('状态', 'Status')}</dt><dd><Pill tone={GROUP[open.group].tone}>{GROUP[open.group].label}</Pill> <span className="oc-mono ol-muted">{open.status}</span></dd>
          {open.errorCode && <><dt className="ol-muted">{L('原因', 'Reason')}</dt><dd>{errorLabel(open.errorCode)} <span className="oc-mono ol-muted">{open.errorCode}</span></dd></>}
          <dt className="ol-muted">{L('买家', 'Buyer')}</dt><dd>{open.buyer.displayName} · <span className="oc-mono">{open.buyer.publicNo}</span> · {open.buyer.email}</dd>
          <dt className="ol-muted">{L('提交', 'Created')}</dt><dd>{formatTime(open.createdAt)}</dd>
          <dt className="ol-muted">{L('最近更新', 'Updated')}</dt><dd>{formatTime(open.updatedAt)}</dd>
          <dt className="ol-muted">{L('提交次数', 'Attempts')}</dt><dd>{open.attempts}</dd>
          <dt className="ol-muted">{L('PinClode 编号', 'PinClode ID')}</dt><dd className="oc-mono">{open.providerMessageId ?? '—'}</dd>
        </dl>
      </div>
    </Modal>}
  </>;
}

// ---------------------------------------------------------------- send switch
export function SendSettings() {
  useTitle(L('发信开关', 'Sending switch'));
  const settings = useLoad(signal => api.duplexSettings(signal), []);
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const s = settings.data;
  const submit = async () => {
    if (!s) return;
    setState({ busy: true });
    try { await api.setDuplexSettings({ sendEnabled: !s.sendEnabled, reason: reason.trim() }); setConfirm(false); setReason(''); setState({ busy: false }); settings.reload(); }
    catch (error) { setState({ busy: false, error }); }
  };
  return <>
    <PageHead eyebrow={L('短信', 'SMS')} title={L('发信开关', 'Sending switch')} lead={L('全站总开关。关闭后所有买家都不能发短信，已经提交给 PinClode 的照常查询结果；收短信不受影响。', 'Site-wide switch. When off, no buyer can send; SMS already submitted to PinClode are still tracked. Receiving is unaffected.')} />
    {settings.error ? <ErrorBox error={settings.error} onRetry={settings.reload} /> : !s ? <Panel><SkeletonRows rows={3} /></Panel> :
      <Panel title={s.sendEnabled ? L('发信已开启', 'Sending is on') : L('发信已关闭', 'Sending is off')} desc={L(`最近修改：${formatTime(s.updatedAt)}${s.updatedBy ? ` · ${s.updatedBy}` : ''}`, `Last changed ${formatTime(s.updatedAt)}${s.updatedBy ? ` · ${s.updatedBy}` : ''}`)}
        action={<Dot tone={s.sendEnabled ? 'ok' : 'bad'}>{s.sendEnabled ? L('开启', 'On') : L('关闭', 'Off')}</Dot>}>
        <div className="ol-stack">
          <p className="ol-muted">{L('买家还需要满足：号码在付费期内、套餐档位包含发短信。', 'Buyers also need a lease in a paid period whose tier includes sending.')}</p>
          <div><Button variant={s.sendEnabled ? 'ghost' : 'primary'} onClick={() => setConfirm(true)}><Power size={15} aria-hidden="true" />{s.sendEnabled ? L('关闭发信', 'Turn sending off') : L('开启发信', 'Turn sending on')}</Button></div>
        </div>
      </Panel>}
    {confirm && s && <Modal title={s.sendEnabled ? L('关闭全站发信', 'Turn off sending site-wide') : L('开启全站发信', 'Turn on sending site-wide')} desc={L('需要填写原因', 'A reason is required')} onClose={() => setConfirm(false)}
      footer={<><Button variant="ghost" onClick={() => setConfirm(false)}>{L('取消', 'Cancel')}</Button><Button disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>{L('确认', 'Confirm')}</Button></>}>
      <Notice tone={s.sendEnabled ? 'warn' : 'info'}>{s.sendEnabled ? L('关闭后买家马上不能发短信，还没提交的会标为失败（没有发出）。', 'Buyers stop sending immediately; unsubmitted SMS are marked failed (not sent).') : L('开启后，买了收发档的号码马上可以发短信，每条都由 PinClode 真实发出。', 'Numbers on a sending tier can send immediately; each SMS is really sent by PinClode.')}</Notice>
      <Field label={L('原因（只记入审计）', 'Reason (audit log only)')}><input className="ol-input" value={reason} onChange={event => setReason(event.target.value)} placeholder={L('至少 3 个字', 'At least 3 characters')} /></Field>
      {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
    </Modal>}
  </>;
}

// ---------------------------------------------------------------- tier prices
export function TierPrices() {
  useTitle(L('档位价格', 'Tier prices'));
  const tiers = useLoad(signal => api.duplexTiers(signal), []);
  const [edit, setEdit] = useState<DuplexAdminTierShop | null>(null);
  const items = tiers.data?.items ?? [];
  return <>
    <PageHead eyebrow={L('短信', 'SMS')} title={L('档位价格', 'Tier prices')} lead={L('每家店铺的四个档位。加价按每 30 天计，买多少天就按天折算，加在套餐价上。彩信和语音在 PinClode 开放接口前只展示、不能买。', 'Four tiers per shop. The surcharge is per 30 days, prorated by the days bought and added to the plan price. MMS and voice are shown but not purchasable until PinClode opens the APIs.')} />
    {tiers.error ? <ErrorBox error={tiers.error} onRetry={tiers.reload} /> : !tiers.data ? <Panel><SkeletonRows rows={4} /></Panel> : !items.length ? <Panel><Empty icon={Layers} title={L('还没有店铺', 'No shops yet')} /></Panel> :
      items.map(shop => <Panel key={shop.shopId} title={shop.name} desc={shop.configured ? L('已单独设置', 'Custom prices') : L('使用默认价格', 'Using default prices')}
        action={<Button size="sm" variant="ghost" onClick={() => setEdit(shop)}>{L('修改', 'Edit')}</Button>} pad={false}>
        <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('档位', 'Tier')}</th><th>{L('每 30 天加价', 'Per 30 days')}</th><th>{L('能否购买', 'Purchasable')}</th></tr></thead>
          <tbody>{shop.tiers.map(t => <tr key={t.code}><td>{TIER[t.code]} <span className="oc-mono ol-muted">{t.code}</span></td><td className="oc-num">{t.surchargePer30d ? `+${usd(t.surchargePer30d)}` : L('不加价', 'Included')}</td>
            <td>{t.purchasable ? <Dot tone="ok">{L('可以买', 'Yes')}</Dot> : <Dot tone="mute">{L('即将推出', 'Coming soon')}</Dot>}</td></tr>)}</tbody></table></div>
      </Panel>)}
    {edit && <TierModal shop={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); tiers.reload(); }} />}
  </>;
}

function TierModal({ shop, onClose, onDone }: { shop: DuplexAdminTierShop; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState(shop.tiers.map(t => ({ ...t, input: (t.surchargePer30d / 100).toFixed(2) })));
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const cents = (value: string) => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 1000 && /^\d+(\.\d{1,2})?$/.test(value.trim()) ? Math.round(n * 100) : null; };
  const valid = rows.every(r => r.code === 'RECEIVE' || cents(r.input) !== null) && reason.trim().length >= 3;
  const submit = async () => {
    setState({ busy: true });
    try {
      await api.setDuplexTiers(shop.shopId, { reason: reason.trim(), tiers: rows.map(r => r.code === 'RECEIVE'
        ? { code: r.code, surchargePer30d: 0, purchasable: true } : { code: r.code, surchargePer30d: cents(r.input)!, purchasable: r.purchasable }) });
      onDone();
    } catch (error) { setState({ busy: false, error }); }
  };
  return <Modal title={L(`修改 ${shop.name} 的档位价格`, `Edit tier prices for ${shop.name}`)} desc={L('新价格只影响之后的报价；已经锁号的买家会被要求重新报价', 'New prices apply to new quotes; buyers holding an old quote are asked to re-quote')} onClose={onClose}
    footer={<><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button disabled={state.busy || !valid} onClick={() => void submit()}>{L('保存', 'Save')}</Button></>}>
    <div className="ol-stack">
      {rows.map((r, i) => <div key={r.code} className="ol-row" style={{ alignItems: 'flex-end', gap: 12 }}>
        <div style={{ minWidth: 110 }}><b>{TIER[r.code]}</b><div className="oc-mono ol-muted" style={{ fontSize: 12 }}>{r.code}</div></div>
        {r.code === 'RECEIVE' ? <span className="ol-muted">{L('基础档，不加价，始终可买', 'Base tier: free and always on')}</span> : <>
          <Field label={L('每 30 天加价（美元）', 'Per 30 days (USD)')}><input className="ol-input" inputMode="decimal" style={{ width: 120 }} value={r.input}
            onChange={event => setRows(list => list.map((x, j) => j === i ? { ...x, input: event.target.value } : x))} /></Field>
          <label className="ol-row" style={{ gap: 6, paddingBottom: 10 }}><input type="checkbox" checked={r.purchasable}
            onChange={event => setRows(list => list.map((x, j) => j === i ? { ...x, purchasable: event.target.checked } : x))} />{L('可以买', 'Purchasable')}</label></>}
      </div>)}
      {rows.some(r => (r.code === 'MMS' || r.code === 'VOICE') && r.purchasable) && <Notice tone="warn">{L('PinClode 还没开放彩信/语音接口，打开购买后买家付了钱也用不了。', 'PinClode has no MMS/voice API yet; buyers would pay for something that does not work.')}</Notice>}
      <Field label={L('原因（只记入审计）', 'Reason (audit log only)')}><input className="ol-input" value={reason} onChange={event => setReason(event.target.value)} placeholder={L('至少 3 个字', 'At least 3 characters')} /></Field>
      {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
    </div>
  </Modal>;
}

export const DUPLEX_ICONS = { Send, Power, Layers, AlertTriangle, ShieldAlert };
