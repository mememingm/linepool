import { useState } from 'react';
import { Download, Gift, Plus, Smartphone, Ticket } from 'lucide-react';
import { api, errorText, type AdminCampaign, type CampaignKey, type GiftBatch } from '../api';
import { IS_DUPLEX } from '../brand';
import { Button, ErrorBox, Field, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Empty, Kpi, PageHead, Panel, Pill, SkeletonRows, exportCsv } from '../console/kit';
import { L } from '../i18n';
import { centsFromInput, dollarsForInput, usd } from '../money';

type FieldSpec = { key: string; label: string; kind: 'count' | 'days' | 'money' };
const META: Record<CampaignKey, { title: string; desc: string; fields: FieldSpec[] }> = {
  trial_number: {
    title: L('新人体验号', 'Free trial number'),
    desc: L('没开过号码的新账号免费领一个快到期的号码。每个账号、每台手机只能领一次。', 'New accounts that never had a number get one near-expiry number free. Once per account and per phone.'),
    fields: [
      { key: 'dailyLimit', label: L('每天名额', 'Per day'), kind: 'count' }, { key: 'totalLimit', label: L('总名额', 'In total'), kind: 'count' },
      { key: 'minDays', label: L('号码最少剩余天数', 'Min days left'), kind: 'days' }, { key: 'maxDays', label: L('号码最多剩余天数', 'Max days left'), kind: 'days' },
      { key: 'perIpPerDay', label: L('同一网络每天最多', 'Per network per day'), kind: 'count' },
    ],
  },
  gift_codes: {
    title: L('兑换码', 'Gift codes'),
    desc: L('买家输入兑换码得到赠送金。关掉后所有批次都不能兑换。', 'Buyers enter a code to get bonus. Switched off, no batch can be redeemed.'),
    fields: [{ key: 'maxAttemptsPerHour', label: L('每小时最多输错', 'Wrong tries per hour'), kind: 'count' }],
  },
  invite_bonus: {
    title: L('邀请奖励', 'Invite bonus'),
    desc: L('被邀请的好友第一次花现金买号后，双方各得一次赠送金。同一台手机或同一网络注册的账号互相邀请不发。另有 6% 返利照常。', 'When an invited friend first pays cash for a number, both sides get a one-off bonus. Accounts sharing a phone or network get nothing. The 6% rebate continues as usual.'),
    fields: [
      { key: 'inviterPoints', label: L('邀请人得', 'Inviter gets'), kind: 'money' }, { key: 'inviteePoints', label: L('好友得', 'Friend gets'), kind: 'money' },
      { key: 'minCashPoints', label: L('好友首单现金至少', 'Friend\'s first cash order at least'), kind: 'money' },
    ],
  },
  first_topup: {
    title: L('首充赠送', 'First top-up bonus'),
    desc: L('每个账号第一次充值达到门槛时送一次赠送金。', 'Each account\'s first top-up that reaches the threshold earns bonus once.'),
    fields: [{ key: 'minPoints', label: L('充值满', 'Top-up of at least'), kind: 'money' }, { key: 'bonusPoints', label: L('送', 'Bonus'), kind: 'money' }],
  },
};

/** /admin/campaigns — launch campaigns: switches, amounts and limits, gift-code batches and trial claims. */
export function Campaigns() {
  useTitle(L('活动', 'Campaigns'));
  const list = useLoad(signal => api.adminCampaigns(signal), []);
  const [editing, setEditing] = useState<AdminCampaign | null>(null);
  const [busy, setBusy] = useState<CampaignKey | null>(null);
  const [error, setError] = useState<unknown>(null);
  const toggle = async (item: AdminCampaign) => {
    setBusy(item.key); setError(null);
    try { await api.updateCampaign(item.key, { enabled: !item.enabled }); list.reload(); } catch (cause) { setError(cause); } finally { setBusy(null); }
  };
  const total = (list.data ?? []).reduce((sum, item) => sum + item.usage.points, 0);
  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('活动', 'Campaigns')}
      lead={L('项目初期降低付款门槛的活动。全部发赠送金（先于现金扣、不能提现），随时开关、改额度，不用发版。', 'Launch offers that lower the bar to a first purchase. All rewards are bonus (spent before cash, never withdrawable); switch or retune any time without a release.')} />
    {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !list.data ? <Panel><SkeletonRows rows={4} /></Panel> : <>
      <div className="oc-kpis">
        {list.data.map(item => <Kpi key={item.key} label={META[item.key].title} icon={Gift} tone={item.active ? 'ok' : undefined}
          value={item.usage.count} suffix={L(' 次', '')} />)}
        <Kpi label={L('赠送金合计', 'Bonus given')} value={total} money icon={Gift} />
      </div>
      <div style={{ display: 'grid', gap: 12, marginTop: 16 }}>{list.data.map(item => <Panel key={item.key}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><b>{META[item.key].title}</b>
              <Pill tone={item.active ? 'ok' : item.enabled ? 'warn' : 'mute'}>{item.active ? L('进行中', 'Live') : item.enabled ? L('未在时间内', 'Outside dates') : L('已关闭', 'Off')}</Pill></div>
            <div className="ol-muted" style={{ fontSize: 13, marginTop: 4 }}>{META[item.key].desc}</div>
            <div style={{ fontSize: 13, marginTop: 8 }}>{META[item.key].fields.map(f => <span key={f.key} style={{ marginRight: 14 }}>
              {f.label} <b className="ol-mono">{f.kind === 'money' ? usd(item.config[f.key] ?? 0) : item.config[f.key]}{f.kind === 'days' ? L(' 天', ' d') : ''}</b></span>)}</div>
            <div className="ol-muted" style={{ fontSize: 12, marginTop: 6 }}>
              {item.startsAt || item.endsAt ? L(`时间：${item.startsAt ? formatTime(item.startsAt) : '不限'} 至 ${item.endsAt ? formatTime(item.endsAt) : '不限'}`, `Dates: ${item.startsAt ? formatTime(item.startsAt) : 'any'} to ${item.endsAt ? formatTime(item.endsAt) : 'any'}`) : L('时间不限', 'No date limit')}
              {' · '}{L(`已发 ${item.usage.count} 次，共 ${usd(item.usage.points)}`, `${item.usage.count} given, ${usd(item.usage.points)} in all`)}{item.usage.today !== undefined ? L(`（今天 ${item.usage.today}）`, ` (today ${item.usage.today})`) : ''}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="sm" variant="ghost" onClick={() => setEditing(item)}>{L('修改', 'Edit')}</Button>
            <Button size="sm" variant={item.enabled ? 'quiet' : 'primary'} disabled={busy === item.key} onClick={() => void toggle(item)}>{item.enabled ? L('关闭', 'Switch off') : L('开启', 'Switch on')}</Button>
          </div>
        </div>
      </Panel>)}</div>
      <GiftBatches />
      {(!IS_DUPLEX || list.data.some(c => c.key === 'trial_number' && (c.enabled || c.usage.count > 0))) && <TrialClaims />}
    </>}
    {editing && <EditModal item={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); list.reload(); }} />}
  </>;
}

function localInput(iso: string | null) {
  if (!iso) return '';
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function EditModal({ item, onClose, onDone }: { item: AdminCampaign; onClose: () => void; onDone: () => void }) {
  const meta = META[item.key];
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(meta.fields.map(f =>
    [f.key, f.kind === 'money' ? dollarsForInput(item.config[f.key] ?? 0) : String(item.config[f.key] ?? '')])));
  const [startsAt, setStartsAt] = useState(localInput(item.startsAt));
  const [endsAt, setEndsAt] = useState(localInput(item.endsAt));
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => {
    const config: Record<string, number> = {};
    for (const f of meta.fields) {
      const raw = values[f.key] ?? '';
      const n = f.kind === 'money' ? centsFromInput(raw) : Number.parseInt(raw, 10);
      if (n === null || !Number.isFinite(n)) { setState({ busy: false, error: new Error(f.label) }); return; }
      config[f.key] = n;
    }
    setState({ busy: true });
    try {
      await api.updateCampaign(item.key, { config, startsAt: startsAt ? new Date(startsAt).toISOString() : null, endsAt: endsAt ? new Date(endsAt).toISOString() : null });
      onDone();
    } catch (error) { setState({ busy: false, error }); }
  };
  return <Modal title={L(`修改：${meta.title}`, `Edit: ${meta.title}`)} desc={meta.desc} onClose={onClose}
    footer={<><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button disabled={state.busy} onClick={() => void submit()}>{L('保存', 'Save')}</Button></>}>
    {meta.fields.map(f => <Field key={f.key} label={f.kind === 'money' ? `${f.label}（$）` : f.label}>
      <input className="ol-input" inputMode="decimal" value={values[f.key] ?? ''} onChange={event => setValues(v => ({ ...v, [f.key]: event.target.value }))} /></Field>)}
    <Field label={L('开始时间（可空）', 'Starts (optional)')}><input className="ol-input" type="datetime-local" value={startsAt} onChange={event => setStartsAt(event.target.value)} /></Field>
    <Field label={L('结束时间（可空）', 'Ends (optional)')}><input className="ol-input" type="datetime-local" value={endsAt} onChange={event => setEndsAt(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{state.error instanceof Error && !('code' in state.error) ? L(`请检查「${state.error.message}」`, `Check "${state.error.message}"`) : errorText(state.error)}</Notice> : null}
  </Modal>;
}

function GiftBatches() {
  const list = useLoad(signal => api.adminGiftBatches(signal), []);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const download = async (batch: GiftBatch) => {
    if (busyId) return;
    setBusyId(batch.id); setError(null);
    try {
      const codes = await api.giftBatchCodes(batch.id);
      const safeName = batch.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-|-$/g, '') || batch.id.slice(0, 8);
      exportCsv(`gift-codes-${safeName}.csv`, [[L('兑换码', 'Code'), L('可用次数', 'Uses'), L('已用', 'Used')], ...codes.map(c => [c.code, String(c.maxUses), String(c.used)])]);
    } catch (cause) { setError(cause); }
    finally { setBusyId(null); }
  };
  const toggle = async (batch: GiftBatch) => {
    if (busyId) return;
    setBusyId(batch.id); setError(null);
    try { await api.setGiftBatch(batch.id, !batch.enabled); list.reload(); }
    catch (cause) { setError(cause); }
    finally { setBusyId(null); }
  };
  return <div style={{ marginTop: 16 }}><Panel pad={false} title={L('兑换码批次', 'Gift code batches')}
    action={<Button size="sm" onClick={() => setCreating(true)}><Plus size={13} aria-hidden="true" />{L('新建批次', 'New batch')}</Button>}>
    {error ? <div className="oc-panel-body"><Notice tone="bad">{errorText(error)}</Notice></div> : null}
    {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !list.data ? <SkeletonRows rows={3} />
      : !list.data.length ? <Empty icon={Ticket} title={L('还没有兑换码', 'No gift codes yet')} desc={L('新建一批：一码一用（适合代理代收微信/支付宝后发码），或一个共用码限次数（适合发群）。', 'Create a batch: single-use codes (e.g. for agents who take local payment and hand out codes), or one shared code with a use limit (for a channel).')} />
      : <table className="ol-table"><thead><tr><th>{L('批次', 'Batch')}</th><th>{L('面额', 'Value')}</th><th>{L('类型', 'Type')}</th><th style={{ textAlign: 'right' }}>{L('已用 / 总数', 'Used / total')}</th><th>{L('有效期', 'Expires')}</th><th>{L('状态', 'Status')}</th><th /></tr></thead>
        <tbody>{list.data.map(batch => <tr key={batch.id}>
          <td>{batch.name}<div className="ol-muted" style={{ fontSize: 12 }}>{formatTime(batch.createdAt)}</div></td>
          <td className="ol-mono">{usd(batch.points)}</td>
          <td>{batch.sharedCode ? <>{L('共用码', 'Shared')} <b className="ol-mono">{batch.sharedCode}</b></> : L(`一码一用 × ${batch.codes}`, `Single-use × ${batch.codes}`)}</td>
          <td className="ol-mono" style={{ textAlign: 'right' }}>{batch.used} / {batch.capacity}</td>
          <td>{batch.expiresAt ? formatTime(batch.expiresAt) : L('长期', 'None')}</td>
          <td><Pill tone={batch.enabled ? 'ok' : 'mute'}>{batch.enabled ? L('可兑换', 'Open') : L('已停用', 'Disabled')}</Pill></td>
          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
            <Button size="sm" variant="ghost" disabled={busyId !== null} onClick={() => void download(batch)}><Download size={13} aria-hidden="true" />{busyId === batch.id ? L('处理中…', 'Working…') : L('导出', 'Export')}</Button>
            <Button size="sm" variant="quiet" disabled={busyId !== null} onClick={() => void toggle(batch)}>{batch.enabled ? L('停用', 'Disable') : L('启用', 'Enable')}</Button>
          </td></tr>)}</tbody></table>}
  </Panel>
  {creating && <CreateBatch onClose={() => setCreating(false)} onDone={() => { setCreating(false); list.reload(); }} />}</div>;
}

function CreateBatch({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [shared, setShared] = useState(false);
  const [name, setName] = useState('');
  const [value, setValue] = useState('5');
  const [count, setCount] = useState('50');
  const [code, setCode] = useState('');
  const [uses, setUses] = useState('100');
  const [expires, setExpires] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const points = centsFromInput(value);
  const parsedCount = Number.parseInt(count, 10);
  const parsedUses = Number.parseInt(uses, 10);
  const trimmedCode = code.trim().toUpperCase();
  const modeValid = shared
    ? /^[A-Z0-9]{6,24}$/.test(trimmedCode) && Number.isInteger(parsedUses) && parsedUses >= 1 && parsedUses <= 100000
    : Number.isInteger(parsedCount) && parsedCount >= 1 && parsedCount <= 5000;
  const canSubmit = !state.busy && Boolean(name.trim()) && Boolean(points && points > 0) && modeValid;
  const submit = async () => {
    if (!canSubmit || !points) return;
    setState({ busy: true });
    try {
      await api.createGiftBatch({ name: name.trim(), points, expiresAt: expires ? new Date(expires).toISOString() : null,
        ...(shared ? { sharedCode: trimmedCode, maxUses: parsedUses } : { count: parsedCount }) });
      onDone();
    } catch (error) { setState({ busy: false, error }); }
  };
  return <Modal title={L('新建兑换码批次', 'New gift code batch')} desc={L('每个账号、每台手机对同一批次只能兑换一次。', 'Each account and phone can redeem a batch once.')} onClose={onClose}
    footer={<><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button disabled={!canSubmit} onClick={() => void submit()}>{state.busy ? L('生成中…', 'Creating…') : L('生成', 'Create')}</Button></>}>
    <Field label={L('批次名称（如：TG 群 11 月、代理张三）', 'Batch name (e.g. TG group Nov, agent Zhang)')}><input className="ol-input" value={name} maxLength={80} onChange={event => setName(event.target.value)} /></Field>
    <Field label={L('每个码面额（$）', 'Value per code ($)')} hint={L('$5 足够买一个 11–20 天的号码', '$5 buys an 11–20 day number')}><input className="ol-input" inputMode="decimal" value={value} onChange={event => setValue(event.target.value)} /></Field>
    <Field label={L('类型', 'Type')}><select className="ol-select" value={shared ? 'shared' : 'single'} onChange={event => setShared(event.target.value === 'shared')}>
      <option value="single">{L('一码一用（随机生成）', 'Single-use codes (random)')}</option><option value="shared">{L('一个共用码，限次数', 'One shared code with a use limit')}</option></select></Field>
    {shared ? <>
      <Field label={L('共用码（6–24 位字母数字）', 'Shared code (6–24 letters/digits)')}><input className="ol-input" value={code} maxLength={24} onChange={event => setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} /></Field>
      <Field label={L('最多兑换次数', 'Maximum redemptions')}><input className="ol-input" inputMode="numeric" value={uses} onChange={event => setUses(event.target.value)} /></Field>
    </> : <Field label={L('生成数量（最多 5000）', 'How many (up to 5000)')}><input className="ol-input" inputMode="numeric" value={count} onChange={event => setCount(event.target.value)} /></Field>}
    <Field label={L('过期时间（可空）', 'Expires (optional)')}><input className="ol-input" type="datetime-local" value={expires} onChange={event => setExpires(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

function TrialClaims() {
  const list = useLoad(signal => api.adminTrialClaims(signal), []);
  return <div style={{ marginTop: 16 }}><Panel pad={false} title={L('体验号领取记录', 'Trial number claims')}>
    {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !list.data ? <SkeletonRows rows={3} />
      : !list.data.length ? <Empty icon={Smartphone} title={L('还没有人领取', 'No claims yet')} />
      : <table className="ol-table"><thead><tr><th>{L('时间', 'Time')}</th><th>{L('账号', 'Account')}</th><th>{L('号码', 'Number')}</th><th>{L('天数', 'Days')}</th>
        <th>{L('设备', 'Device')}</th><th>{L('网络', 'Network')}</th></tr></thead>
        <tbody>{list.data.map(row => <tr key={row.id}><td>{formatTime(row.claimedAt)}</td><td>{row.name ?? '—'}<div className="ol-muted" style={{ fontSize: 12 }}>{row.email}</div></td>
          <td className="ol-mono">{formatPhone(row.number)}</td><td className="ol-mono">{row.days}</td>
          <td className="ol-mono" title={L('设备指纹（哈希前 8 位）', 'Device fingerprint (first 8 of hash)')}>{row.device ?? '—'}</td>
          <td className="ol-mono" title={L('网络（哈希前 8 位）', 'Network (first 8 of hash)')}>{row.network ?? '—'}</td></tr>)}</tbody></table>}
  </Panel></div>;
}
