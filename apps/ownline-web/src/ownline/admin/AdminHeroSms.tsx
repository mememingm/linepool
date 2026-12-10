import { useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertOctagon, BadgeCheck, Ban, CheckCircle2, PauseCircle, PlayCircle, Plus, PowerOff, RefreshCw, Send, ShieldAlert, Smartphone, Zap,
} from 'lucide-react';
import { api, errorText, type HeroSmsPoolNumber, type HeroSmsServiceMode } from '../api';
import { Chips, Dot, Empty, Kpi, PageHead, Panel, Pill, SearchField, SkeletonRows, useAgo, type Tone } from '../console/kit';
import { L } from '../i18n';
import { Button, ErrorBox, Field, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';

const MODE_META: Record<HeroSmsServiceMode, { label: string; tone: Tone; desc: string }> = {
  ACTIVE: {
    label: L('正常运行', 'Active'),
    tone: 'ok',
    desc: L('正常响应 HeroSMS 查库存、发号和短信推送请求。', 'Serving GET_COUNT, GET_NUMBER and outbound PUSH_SMS normally.'),
  },
  PAUSED: {
    label: L('已暂停接单', 'Paused'),
    tone: 'warn',
    desc: L('停止新发号（GET_COUNT 返回 0，GET_NUMBER 返回 NO_NUMBERS），已在进行中的活跃激活可继续完成并推送短信。', 'New activations stopped (GET_COUNT returns 0, GET_NUMBER returns NO_NUMBERS); active activations continue to finish and push SMS.'),
  },
  INTERRUPTED: {
    label: L('已强制中断服务', 'Interrupted'),
    tone: 'bad',
    desc: L('所有 HeroSMS 协议请求均立即返回 503 SERVICE_INTERRUPTED，所有外发短信推送立即停止。', 'All HeroSMS protocol calls immediately return 503 SERVICE_INTERRUPTED and outbound PUSH_SMS is halted.'),
  },
};

type PoolFilter = 'all' | 'enabled' | 'active' | 'disabled';

export function AdminHeroSms() {
  useTitle('HeroSMS');
  const status = useLoad(signal => api.adminHeroSmsStatus(signal), [], 15000);
  const pool = useLoad(signal => api.adminHeroSmsNumbers(signal), [], 20000);
  const ago = useAgo();

  const [filter, setFilter] = useState<PoolFilter>('all');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);

  const [stateModal, setStateModal] = useState<HeroSmsServiceMode | null>(null);
  const [interruptTarget, setInterruptTarget] = useState<HeroSmsPoolNumber | null>(null);
  const [disableAllOpen, setDisableAllOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);

  const reloadAll = () => { status.reload(); pool.reload(); };

  const st = status.data;
  const serviceState = st?.serviceState ?? {
    mode: 'ACTIVE' as HeroSmsServiceMode,
    reason: null,
    updatedAt: null,
    updatedBy: null,
    effectiveEnabled: Boolean(st?.enabled),
  };
  const modeMeta = MODE_META[serviceState.mode];

  const poolItems = pool.data?.items ?? [];
  const filteredPool = useMemo(() => {
    const q = search.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return poolItems.filter(item => {
      if (filter === 'enabled' && !item.enabled) return false;
      if (filter === 'disabled' && item.enabled) return false;
      if (filter === 'active' && !item.activeActivation) return false;
      if (!q) return true;
      const phoneDigits = item.number.replace(/\D/g, '');
      return (qDigits && phoneDigits.includes(qDigits))
        || item.number.toLowerCase().includes(q)
        || (item.note ?? '').toLowerCase().includes(q)
        || (item.activeActivation?.service ?? '').toLowerCase().includes(q)
        || String(item.activeActivation?.id ?? '').includes(q);
    });
  }, [poolItems, filter, search]);

  const serviceCounts = useMemo(() => {
    if (!st?.countMap) return [];
    const byCountry = st.countMap[st.country] ?? Object.values(st.countMap)[0] ?? {};
    const byOp = byCountry.any ?? Object.values(byCountry)[0] ?? {};
    return Object.entries(byOp).map(([service, val]) => ({ service, count: val?.SMS ?? 0 }));
  }, [st]);

  const toggleNumber = async (item: HeroSmsPoolNumber) => {
    if (busyId) return;
    setBusyId(item.numberId); setActionError(null); setNotice(null);
    try {
      if (item.enabled) {
        await api.adminHeroSmsDisableNumber(item.numberId);
        setNotice(L(`已停用 ${formatPhone(item.number)}（满 ${st?.exclusivityDays ?? 60} 天冷却后方可回流 OwnLine）。`, `Disabled ${formatPhone(item.number)} (60-day OwnLine cooldown applies).`));
      } else {
        await api.adminHeroSmsEnableNumber(item.numberId);
        setNotice(L(`已重新启用 ${formatPhone(item.number)}。`, `Re-enabled ${formatPhone(item.number)}.`));
      }
      reloadAll();
    } catch (error) { setActionError(error); }
    finally { setBusyId(null); }
  };

  return <>
    <PageHead eyebrow={L('运维', 'Operations')} title={L('HeroSMS 协议池与中断控制', 'HeroSMS pool & kill-switch')}
      lead={L('管理 HeroSMS 合作接码号码池、实时可用库存，以及紧急暂停接单 / 强制中断服务控制。', 'Manage the HeroSMS partner pool, per-service availability, and emergency pause / interrupt kill-switch.')}
      actions={<div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Button size="sm" variant="ghost" disabled={status.loading || pool.loading} onClick={reloadAll}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>
        <Button size="sm" variant="ghost" disabled={!st?.counts?.enabled} onClick={() => setDisableAllOpen(true)}><Ban size={14} aria-hidden="true" />{L('全部停用', 'Disable all')}</Button>
        <Button size="sm" onClick={() => setAddOpen(true)}><Plus size={14} aria-hidden="true" />{L('加入号码', 'Add numbers')}</Button>
      </div>} />

    {actionError ? <div style={{ marginBottom: 14 }}><Notice tone="bad">{errorText(actionError)}</Notice></div> : null}
    {notice ? <div style={{ marginBottom: 14 }}><Notice tone="good">{notice}</Notice></div> : null}

    <Panel title={L('HeroSMS 服务中断与控制面板', 'HeroSMS service control & kill-switch')}
      desc={st ? `${st.endpointPath} · ${L('国家', 'Country')} ${st.country} · ${L('冷却期', 'Cooldown')} ${st.exclusivityDays} ${L('天', 'days')}` : undefined}
      action={<div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {serviceState.mode !== 'ACTIVE' && <Button size="sm" variant="primary" onClick={() => setStateModal('ACTIVE')}><PlayCircle size={14} aria-hidden="true" />{L('恢复服务', 'Resume service')}</Button>}
        {serviceState.mode !== 'PAUSED' && <Button size="sm" variant="ghost" onClick={() => setStateModal('PAUSED')}><PauseCircle size={14} aria-hidden="true" />{L('暂停接单', 'Pause new orders')}</Button>}
        {serviceState.mode !== 'INTERRUPTED' && <Button size="sm" variant="danger" onClick={() => setStateModal('INTERRUPTED')}><PowerOff size={14} aria-hidden="true" />{L('立即中断服务', 'Interrupt service now')}</Button>}
      </div>}>
      {status.error && !st ? <ErrorBox error={status.error} onRetry={status.reload} /> : !st ? <SkeletonRows rows={3} /> : <div className="ol-stack">
        <div className="ol-row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <Pill tone={modeMeta.tone}>{modeMeta.label}</Pill>
          <Pill tone={serviceState.effectiveEnabled ? 'ok' : 'bad'}>
            {serviceState.effectiveEnabled ? L('对外接单：已生效开启', 'Effective status: Live') : L('对外接单：已停止', 'Effective status: Stopped')}
          </Pill>
          <Pill tone={st.enabled ? 'ok' : 'mute'}>{st.enabled ? 'HEROSMS_ENABLED=true' : 'HEROSMS_ENABLED=false'}</Pill>
          <Pill tone={st.inboundKeyConfigured ? 'ok' : 'warn'}>{st.inboundKeyConfigured ? L('入站密钥已配', 'Inbound key set') : L('入站密钥未配', 'Inbound key missing')}</Pill>
          <Pill tone={st.outboundKeyConfigured ? 'ok' : 'warn'}>{st.outboundKeyConfigured ? L('出站密钥已配', 'Outbound key set') : L('出站密钥未配', 'Outbound key missing')}</Pill>
        </div>
        <Notice tone={serviceState.mode === 'INTERRUPTED' ? 'bad' : serviceState.mode === 'PAUSED' ? 'warn' : 'info'}>
          <div><b>{modeMeta.label}：</b>{modeMeta.desc}</div>
          {serviceState.reason ? <div style={{ marginTop: 4 }}>{L('当前说明 / 原因', 'Reason')}: <b>{serviceState.reason}</b></div> : null}
          {(serviceState.updatedAt || serviceState.updatedBy) ? <div className="ol-muted oc-mono" style={{ fontSize: 12, marginTop: 4 }}>
            {serviceState.updatedBy ? `${L('操作人', 'Updated by')}: ${serviceState.updatedBy}` : ''}{serviceState.updatedBy && serviceState.updatedAt ? ' · ' : ''}
            {serviceState.updatedAt ? `${L('更新时间', 'Updated at')}: ${formatTime(serviceState.updatedAt)} (${ago(serviceState.updatedAt)})` : ''}
          </div> : null}
        </Notice>
        {serviceCounts.length > 0 && <div>
          <div className="ol-muted" style={{ fontSize: 12, marginBottom: 6 }}>{L('各服务实时可发库存（GET_COUNT countMap）', 'Live per-service availability (GET_COUNT countMap)')}</div>
          <div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {serviceCounts.map(sc => <Pill key={sc.service} tone={sc.count > 0 && serviceState.mode === 'ACTIVE' ? 'ok' : 'mute'}>
              <span className="oc-mono">{sc.service}: <b>{sc.count}</b></span>
            </Pill>)}
          </div>
        </div>}
      </div>}
    </Panel>

    <div className="oc-kpis" style={{ marginTop: 16 }}>
      <Kpi label={L('号码池总数', 'Pool numbers')} icon={Smartphone} value={st?.counts?.pool}
        foot={st?.counts ? <span>{L(`已启用 ${st.counts.enabled} 个`, `${st.counts.enabled} enabled`)}</span> : undefined} />
      <Kpi label={L('当前活跃激活', 'Active activations')} icon={Zap} tone={st?.counts?.active ? 'info' : undefined} value={st?.counts?.active}
        foot={<span>{L('正在接收验证码并等待推送', 'Receiving SMS and awaiting push')}</span>} />
      <Kpi label={L('待推送短信', 'Pending push SMS')} icon={Send} tone={st?.counts?.pending ? 'warn' : undefined} value={st?.counts?.pending}
        foot={st?.counts ? <span>{L(`24h 已送达 ${st.counts.delivered_24h} 条`, `${st.counts.delivered_24h} delivered (24h)`)}</span> : undefined} />
      <Kpi label={L('近 30 天成交', 'Sold (30d)')} icon={BadgeCheck} tone="ok" value={st?.counts?.sold_30d}
        foot={<span>{L('HeroSMS finish_status 3/14', 'HeroSMS finish_status 3/14')}</span>} />
    </div>

    <section className="oc-panel" style={{ marginTop: 16 }}>
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips label={L('筛选号码池', 'Filter pool')} value={filter} onChange={setFilter} items={[
          { value: 'all', label: L('全部', 'All'), count: poolItems.length },
          { value: 'enabled', label: L('已启用', 'Enabled'), tone: 'ok', count: poolItems.filter(i => i.enabled).length },
          { value: 'active', label: L('活跃激活中', 'Active now'), tone: 'info', count: poolItems.filter(i => i.activeActivation).length },
          { value: 'disabled', label: L('已停用', 'Disabled'), tone: 'mute', count: poolItems.filter(i => !i.enabled).length },
        ]} />
        <span className="oc-grow" />
        <SearchField value={search} onChange={setSearch} placeholder={L('搜索号码、服务、激活 ID 或备注', 'Search number, service, activation ID or note')} />
      </div>

      {pool.error && !pool.data ? <div className="oc-panel-body"><ErrorBox error={pool.error} onRetry={pool.reload} /></div>
        : !pool.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : !filteredPool.length ? <Empty icon={Activity} title={L('没有符合条件的号码池记录', 'No pool numbers match')}
          desc={poolItems.length === 0 ? L('点击右上角「加入号码」将官方店可用号码加入 HeroSMS 池。', 'Click "Add numbers" to enroll eligible official-shop numbers.') : L('换个筛选条件或清空搜索试试。', 'Try changing the filter or search.')} />
        : <div className="oc-table-wrap"><table className="ol-table">
          <thead><tr>
            <th>{L('号码 / 备注', 'Number / Note')}</th>
            <th>{L('池状态 / 健康度', 'Pool status / Health')}</th>
            <th>{L('活跃激活', 'Active activation')}</th>
            <th>{L('成交 / 激活', 'Sold / Total')}</th>
            <th>{L('已封禁服务 / 取消数', 'Blocked / Cancels')}</th>
            <th>{L('OwnLine 回流冷却', 'OwnLine cooldown')}</th>
            <th style={{ textAlign: 'right' }}>{L('操作', 'Actions')}</th>
          </tr></thead>
          <tbody>{filteredPool.map(item => {
            const cancels = Object.entries(item.cancelCounts ?? {});
            return <tr key={item.numberId}>
              <td>
                <span className="oc-num">{formatPhone(item.number)}</span>
                <span className="oc-cell-sub">{item.note ? item.note : `${L('加入于', 'Added')} ${formatTime(item.addedAt)}`}</span>
              </td>
              <td>
                <div className="ol-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <Dot tone={item.enabled ? 'ok' : 'mute'}>{item.enabled ? L('已启用', 'Enabled') : L('已停用', 'Disabled')}</Dot>
                  {item.enabled && <Pill tone={item.idleAndHealthy ? 'ok' : item.activeActivation ? 'info' : 'warn'}>
                    {item.idleAndHealthy ? L('可发号', 'Issuable') : item.activeActivation ? L('占用中', 'Busy') : L('暂不可发', 'Unavailable')}
                  </Pill>}
                </div>
              </td>
              <td>
                {item.activeActivation ? <div className="ol-stack" style={{ gap: 4 }}>
                  <span className="oc-mono"><b>#{item.activeActivation.id}</b> · {item.activeActivation.service ?? '—'}</span>
                  <span className="oc-cell-sub">{item.activeActivation.startedAt ? ago(item.activeActivation.startedAt) : '—'}</span>
                </div> : <span className="ol-muted">—</span>}
              </td>
              <td className="oc-mono"><b>{item.sold}</b> / {item.activations}</td>
              <td style={{ fontSize: 12, maxWidth: 220 }}>
                {item.blockedServices.length > 0 ? <div className="ol-row" style={{ gap: 4, flexWrap: 'wrap' }}>
                  {item.blockedServices.map(s => <Pill key={s} tone="bad">{s}</Pill>)}
                </div> : null}
                {cancels.length > 0 ? <div className="oc-cell-sub oc-mono">{cancels.map(([k, v]) => `${k}×${v}`).join(' · ')}</div> : !item.blockedServices.length ? <span className="ol-muted">—</span> : null}
              </td>
              <td className="oc-mono" style={{ fontSize: 12 }}>
                {item.ownlineSaleAllowedFrom ? <>
                  <span>{formatTime(item.ownlineSaleAllowedFrom).slice(0, 10)}</span>
                  <span className="oc-cell-sub">{new Date(item.ownlineSaleAllowedFrom).getTime() <= Date.now() ? L('已满冷却期', 'Cooldown passed') : L('冷却期内禁售 OwnLine', 'Locked from OwnLine')}</span>
                </> : <span className="ol-muted">{item.enabled ? L('在池中（独占）', 'In pool (exclusive)') : '—'}</span>}
              </td>
              <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
                  {item.activeActivation && <Button size="sm" variant="danger" disabled={busyId !== null} onClick={() => setInterruptTarget(item)}>
                    <ShieldAlert size={13} aria-hidden="true" />{L('强行中断此激活', 'Interrupt activation')}
                  </Button>}
                  <Button size="sm" variant="ghost" disabled={busyId !== null} onClick={() => void toggleNumber(item)}>
                    {busyId === item.numberId ? L('处理中…', 'Working…') : item.enabled ? L('停用', 'Disable') : L('启用', 'Enable')}
                  </Button>
                </div>
              </td>
            </tr>;
          })}</tbody>
        </table></div>}
    </section>

    {stateModal && <ServiceStateModal targetMode={stateModal} activeCount={st?.counts?.active ?? 0} pendingCount={st?.counts?.pending ?? 0}
      onClose={() => setStateModal(null)}
      onDone={res => {
        setStateModal(null);
        const extra = res.abortedActivations || res.cancelledOutbox
          ? L(`（已终止 ${res.abortedActivations} 个活跃激活，取消 ${res.cancelledOutbox} 条待推送短信）`, ` (aborted ${res.abortedActivations} activations, cancelled ${res.cancelledOutbox} pending SMS)`)
          : '';
        setNotice(L(`HeroSMS 服务状态已切换为「${MODE_META[res.serviceState.mode].label}」${extra}。`, `HeroSMS state switched to ${MODE_META[res.serviceState.mode].label}${extra}.`));
        reloadAll();
      }} />}

    {interruptTarget?.activeActivation && <InterruptActivationModal item={interruptTarget}
      onClose={() => setInterruptTarget(null)}
      onDone={res => {
        setInterruptTarget(null);
        setNotice(L(`已强行中断激活 #${res.activationId}，取消 ${res.cancelledOutbox} 条待推送短信。`, `Interrupted activation #${res.activationId} (${res.cancelledOutbox} pending SMS cancelled).`));
        reloadAll();
      }} />}

    {disableAllOpen && <DisableAllModal enabledCount={st?.counts?.enabled ?? 0}
      onClose={() => setDisableAllOpen(false)}
      onDone={count => {
        setDisableAllOpen(false);
        setNotice(L(`已批量停用 ${count} 个号码池号码。`, `Batch disabled ${count} pool numbers.`));
        reloadAll();
      }} />}

    {addOpen && <AddNumbersModal onClose={() => setAddOpen(false)}
      onDone={res => {
        setAddOpen(false);
        setNotice(L(`成功加入 ${res.added.length} 个号码${res.rejected.length ? `，跳过/拒绝 ${res.rejected.length} 个` : ''}。`, `Added ${res.added.length} numbers${res.rejected.length ? `, ${res.rejected.length} rejected` : ''}.`));
        reloadAll();
      }} />}
  </>;
}

function ServiceStateModal({ targetMode, activeCount, pendingCount, onClose, onDone }: {
  targetMode: HeroSmsServiceMode; activeCount: number; pendingCount: number;
  onClose: () => void;
  onDone: (res: Awaited<ReturnType<typeof api.adminHeroSmsSetServiceState>>) => void;
}) {
  const [reason, setReason] = useState('');
  const [abortActive, setAbortActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const isInterrupt = targetMode === 'INTERRUPTED';
  const needReason = isInterrupt;
  const canSubmit = !busy && (!needReason || reason.trim().length >= 2);

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true); setError(null);
    try {
      const res = await api.adminHeroSmsSetServiceState({
        mode: targetMode,
        reason: reason.trim() || undefined,
        abortActive: isInterrupt ? abortActive : false,
      });
      onDone(res);
    } catch (failure) { setError(failure); setBusy(false); }
  };

  return <Modal
    title={isInterrupt ? L('立即中断 HeroSMS 服务', 'Interrupt HeroSMS service now') : targetMode === 'PAUSED' ? L('暂停 HeroSMS 接单', 'Pause HeroSMS new orders') : L('恢复 HeroSMS 服务', 'Resume HeroSMS service')}
    desc={MODE_META[targetMode].desc}
    seal={isInterrupt ? '断' : targetMode === 'PAUSED' ? '停' : '复'}
    onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button variant={isInterrupt ? 'danger' : 'primary'} disabled={!canSubmit} onClick={() => void submit()}>
        {busy ? L('提交中…', 'Applying…') : isInterrupt ? L('确认立即中断', 'Confirm interrupt') : targetMode === 'PAUSED' ? L('确认暂停接单', 'Confirm pause') : L('确认恢复服务', 'Confirm resume')}
      </Button></>}>
    <div className="ol-stack">
      {isInterrupt && <Notice tone="bad">
        <div className="ol-row" style={{ gap: 8, alignItems: 'flex-start' }}>
          <AlertOctagon size={18} style={{ flex: 'none', marginTop: 2 }} aria-hidden="true" />
          <div>
            <b>{L('高风险中断操作', 'High-impact kill-switch')}</b>
            <p style={{ margin: '4px 0 0' }}>{L(`开启后，所有来自 HeroSMS 的协议请求都将立即返回 503 SERVICE_INTERRUPTED，所有待推送短信立刻停止发送。当前有 ${activeCount} 个活跃激活、${pendingCount} 条待推送短信。`,
              `All incoming HeroSMS protocol calls immediately fail with 503 SERVICE_INTERRUPTED and outbound SMS pushes halt. Currently ${activeCount} active activations and ${pendingCount} pending SMS.`)}</p>
          </div>
        </div>
      </Notice>}
      {targetMode === 'PAUSED' && <Notice tone="warn">{L('暂停接单后，GET_COUNT 返回 0 且 GET_NUMBER 返回 NO_NUMBERS，已有活跃激活仍会继续完成并推送短信，可平滑收尾。', 'GET_COUNT advertises 0 and GET_NUMBER returns NO_NUMBERS, while active activations finish normally.')}</Notice>}
      {targetMode === 'ACTIVE' && <Notice tone="info">{L('恢复后，系统立即按实际可用池库存恢复响应 GET_COUNT、GET_NUMBER 与短信推送。', 'Resumes serving GET_COUNT, GET_NUMBER and SMS pushes using eligible enabled pool numbers.')}</Notice>}
      <Field label={needReason ? L('中断原因 *（至少 2 个字，记入审计）', 'Interrupt reason * (min 2 chars, audited)') : L('操作备注（可选，记入审计）', 'Note (optional, audited)')}>
        <textarea className="ol-textarea" rows={2} maxLength={500} value={reason} placeholder={isInterrupt ? L('例如：上游异常 / 合作方纠纷 / 紧急停服排查', 'e.g. upstream incident / emergency shutdown') : L('可选说明', 'Optional note')} onChange={e => setReason(e.target.value)} />
      </Field>
      {isInterrupt && <label className="ol-row" style={{ gap: 8, alignItems: 'flex-start', cursor: 'pointer', padding: '10px 12px', border: '1px solid var(--ol-bad)', borderRadius: 8 }}>
        <input type="checkbox" checked={abortActive} onChange={e => setAbortActive(e.target.checked)} style={{ marginTop: 3 }} />
        <span>
          <b>{L('同时强制终止本地活跃激活并取消待推送短信', 'Also force-abort local active activations and cancel pending SMS pushes')}</b>
          <span className="oc-cell-sub">{L(`勾选后将立即结束全部 ${activeCount} 个本地 ACTIVE 激活，并把 ${pendingCount} 条待推送短信标记为 CANCELLED。`, `Immediately finishes all ${activeCount} local ACTIVE activations and cancels ${pendingCount} pending outbox rows.`)}</span>
        </span>
      </label>}
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  </Modal>;
}

function InterruptActivationModal({ item, onClose, onDone }: {
  item: HeroSmsPoolNumber;
  onClose: () => void;
  onDone: (res: Awaited<ReturnType<typeof api.adminHeroSmsInterruptActivation>>) => void;
}) {
  const act = item.activeActivation!;
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async () => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const res = await api.adminHeroSmsInterruptActivation(act.id, reason.trim() || undefined);
      onDone(res);
    } catch (failure) { setError(failure); setBusy(false); }
  };
  return <Modal title={L(`强行中断激活 #${act.id}`, `Interrupt activation #${act.id}`)} desc={`${formatPhone(item.number)} · ${act.service ?? '—'}`} seal="断"
    onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button variant="danger" disabled={busy} onClick={() => void submit()}>{busy ? L('中断中…', 'Interrupting…') : L('确认中断', 'Confirm interrupt')}</Button></>}>
    <div className="ol-stack">
      <Notice tone="warn">{L('将立即在本地结束此激活（finish_status=4），释放号码占用并取消该激活所有待推送短信。', 'Force-finishes this activation locally (finish_status=4), frees the number, and cancels pending SMS pushes for it.')}</Notice>
      <Field label={L('原因（可选，记入审计）', 'Reason (optional, audited)')}>
        <textarea className="ol-textarea" rows={2} maxLength={500} value={reason} placeholder={L('例如：异常卡死 / 手动释放', 'e.g. stuck activation / manual release')} onChange={e => setReason(e.target.value)} />
      </Field>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  </Modal>;
}

function DisableAllModal({ enabledCount, onClose, onDone }: { enabledCount: number; onClose: () => void; onDone: (disabledCount: number) => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async () => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const res = await api.adminHeroSmsDisableAll(reason.trim() || undefined);
      onDone(res.disabledCount);
    } catch (failure) { setError(failure); setBusy(false); }
  };
  return <Modal title={L('批量停用全部池号码', 'Disable all pool numbers')} desc={L(`当前共有 ${enabledCount} 个已启用号码`, `${enabledCount} enabled numbers right now`)} seal="停"
    onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button variant="danger" disabled={busy} onClick={() => void submit()}>{busy ? L('停用中…', 'Disabling…') : L('确认全部停用', 'Confirm disable all')}</Button></>}>
    <div className="ol-stack">
      <Notice tone="warn">{L('停用后所有池号码不再分配新 HeroSMS 激活，且需满 60 天独占冷却期后方可重新在 OwnLine 销售。', 'Stops issuing new activations on all pool numbers; the 60-day OwnLine cooldown still applies.')}</Notice>
      <Field label={L('原因（可选，记入审计）', 'Reason (optional, audited)')}>
        <textarea className="ol-textarea" rows={2} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
      </Field>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  </Modal>;
}

function AddNumbersModal({ onClose, onDone }: {
  onClose: () => void;
  onDone: (res: Awaited<ReturnType<typeof api.adminHeroSmsAddNumbers>>) => void;
}) {
  const [mode, setMode] = useState<'eligible' | 'paste'>('eligible');
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [pasteText, setPasteText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.adminHeroSmsAddNumbers>> | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setSearch(term.trim()), 250);
    return () => window.clearTimeout(t);
  }, [term]);

  const eligible = useLoad(signal => api.adminHeroSmsEligible({ search: search || undefined, limit: 100 }, signal), [search]);
  const eligibleItems = eligible.data?.items ?? [];

  const parsedNumbers = useMemo(() =>
    pasteText.split(/[\r\n,;]+/).map(s => s.trim()).filter(Boolean), [pasteText]);

  const toggle = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const toggleAll = (checked: boolean) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      for (const item of eligibleItems) {
        if (checked) next.add(item.numberId); else next.delete(item.numberId);
      }
      return next;
    });
  };

  const countToAdd = mode === 'eligible' ? selectedIds.size : parsedNumbers.length;

  const submit = async () => {
    if (busy || countToAdd === 0) return;
    setBusy(true); setError(null); setResult(null);
    try {
      const res = await api.adminHeroSmsAddNumbers({
        ...(mode === 'eligible' ? { numberIds: [...selectedIds] } : { numbers: parsedNumbers }),
        note: note.trim() || undefined,
      });
      if (res.rejected.length > 0 && res.added.length === 0) {
        setResult(res);
        setBusy(false);
      } else if (res.rejected.length > 0) {
        setResult(res);
        setBusy(false);
        eligible.reload();
      } else {
        onDone(res);
      }
    } catch (failure) { setError(failure); setBusy(false); }
  };

  return <Modal wide title={L('加入 HeroSMS 号码池', 'Add numbers to HeroSMS pool')}
    desc={L('加入后号码将自动从 OwnLine 官方店下架，由 HeroSMS 独占使用。', 'Enrolled numbers are delisted from the OwnLine official shop and reserved exclusively for HeroSMS.')}
    onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{result ? L('关闭', 'Close') : L('取消', 'Cancel')}</Button>
      <Button disabled={busy || countToAdd === 0} onClick={() => void submit()}>
        {busy ? L('正在加入…', 'Adding…') : L(`加入选中的 ${countToAdd} 个号码`, `Add ${countToAdd} numbers`)}
      </Button></>}>
    <div className="ol-stack">
      <div className="ol-row" style={{ gap: 8 }}>
        <Chips label={L('添加方式', 'Input mode')} value={mode} onChange={setMode} items={[
          { value: 'eligible', label: L('从官方可加入号码挑选', 'Pick eligible official numbers') },
          { value: 'paste', label: L('批量粘贴号码', 'Paste phone numbers') },
        ]} />
      </div>

      {mode === 'eligible' ? <>
        <div className="ol-row" style={{ justifyContent: 'space-between', gap: 10 }}>
          <SearchField value={term} onChange={setTerm} placeholder={L('按号码片段筛选', 'Filter by digits')} />
          <span className="ol-muted" style={{ fontSize: 12.5 }}>{L(`已选 ${selectedIds.size} 个`, `${selectedIds.size} selected`)}</span>
        </div>
        {eligible.error ? <ErrorBox error={eligible.error} onRetry={eligible.reload} />
          : !eligible.data ? <SkeletonRows rows={4} />
          : !eligibleItems.length ? <Empty icon={Smartphone} title={L('没有可加入的官方店号码', 'No eligible official numbers')} />
          : <div className="oc-table-wrap" style={{ maxHeight: 280, overflowY: 'auto' }}><table className="ol-table">
            <thead><tr>
              <th style={{ width: 36 }}><input type="checkbox" checked={eligibleItems.length > 0 && eligibleItems.every(i => selectedIds.has(i.numberId))} onChange={e => toggleAll(e.target.checked)} aria-label={L('全选', 'Select all')} /></th>
              <th>{L('号码', 'Number')}</th>
              <th>{L('官方店状态', 'OwnLine shop')}</th>
              <th>{L('PinClode 到期', 'PinClode expiry')}</th>
            </tr></thead>
            <tbody>{eligibleItems.map(item => <tr key={item.numberId} onClick={() => toggle(item.numberId)} style={{ cursor: 'pointer' }}>
              <td onClick={e => e.stopPropagation()}><input type="checkbox" checked={selectedIds.has(item.numberId)} onChange={() => toggle(item.numberId)} /></td>
              <td className="oc-num">{formatPhone(item.number)}</td>
              <td><Pill tone={item.listedInOwnlineShop ? 'warn' : 'mute'}>{item.listedInOwnlineShop ? L('在售（加入时将自动下架）', 'Listed (will delist)') : L('未上架', 'Unlisted')}</Pill></td>
              <td className="oc-mono">{item.resourceExpiresAt ? formatTime(item.resourceExpiresAt).slice(0, 10) : '—'}</td>
            </tr>)}</tbody>
          </table></div>}
      </> : <Field label={L('粘贴号码（每行或逗号分隔，最多 500 个）', 'Paste phone numbers (one per line or comma-separated, max 500)')}>
        <textarea className="ol-textarea oc-mono" rows={6} value={pasteText} placeholder="+12135550101&#10;+12135550102" onChange={e => setPasteText(e.target.value)} />
      </Field>}

      <Field label={L('备注（可选，最多 200 字）', 'Note (optional, max 200 chars)')}>
        <input className="ol-input" maxLength={200} value={note} placeholder={L('例如：首批 US 池', 'e.g. initial US pool')} onChange={e => setNote(e.target.value)} />
      </Field>

      {result && <Notice tone={result.added.length > 0 ? 'warn' : 'bad'}>
        <div className="ol-row" style={{ gap: 6, alignItems: 'center' }}><CheckCircle2 size={15} aria-hidden="true" />
          <b>{L(`已加入 ${result.added.length} 个，拒绝 ${result.rejected.length} 个`, `Added ${result.added.length}, rejected ${result.rejected.length}`)}</b>
        </div>
        {result.rejected.length > 0 && <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12 }}>
          {result.rejected.slice(0, 10).map((r, idx) => <li key={`${r.numberId}-${idx}`} className="oc-mono">{r.numberId}: {r.reason}</li>)}
          {result.rejected.length > 10 && <li>… +{result.rejected.length - 10}</li>}
        </ul>}
      </Notice>}
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  </Modal>;
}
