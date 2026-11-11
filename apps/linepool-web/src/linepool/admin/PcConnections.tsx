import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { PcConnection } from '../api/contracts';
import { workspaceApi as api } from '../api/query-client';
import { useDisplayPreferences } from '../preferences/useDisplayPreferences';
import { useAdminActivity } from './Presentation';
import { ActionButton, DateText, Modal, RowMenu, State, Table } from './primitives';
import { LinepoolApiError } from '../api/client';
import { Textarea } from '../ui/textarea';
import { PcLoginButton, pcCapabilityLabels, pcError } from '../agent/pc-components';
import { adminConnectionState, connectionOwnerLabel, isConnectionAbnormal } from './connection-health';
import '../agent/pc.css';
import OfficialShop from './OfficialShop';


const RESET_PROBLEMS = new Set(['MESSAGE_CURSOR_RESET', 'MESSAGE_CREATED_AT_MISSING', 'MESSAGE_CHECKPOINT_INVALID']);

/** The admin API resets the scan cursor; direct fetch keeps this page within its allowed file scope. */
async function resetMessageCheckpoint(id: string, reason: string) {
  const response = await fetch(`/api/admin/pc/connections/${encodeURIComponent(id)}/reset-message-checkpoint`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }),
  });
  const payload = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
  if (!response.ok) throw new LinepoolApiError(response.status, payload?.error?.code ?? 'HTTP_ERROR', payload?.error?.message ?? `HTTP ${response.status}`);
}

export default function PcConnections({ revision, abnormal = false }: { revision: number; abnormal?: boolean }) {
  const p = useDisplayPreferences();
  const { begin } = useAdminActivity();
  const [connections, setConnections] = useState<PcConnection[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [polling, setPolling] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [pausing, setPausing] = useState<PcConnection | null>(null);
  const [reason, setReason] = useState('');
  const [pauseBusy, setPauseBusy] = useState('');
  const [pauseError, setPauseError] = useState('');
  const [resetting, setResetting] = useState<PcConnection | null>(null);
  const [resetReason, setResetReason] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState('');
  const [onlyAbnormal, setOnlyAbnormal] = useState(abnormal);
  useEffect(() => {
    const controller = new AbortController();
    const finish = begin();
    setLoading(true); setError('');
    void api.adminPcConnections({ signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setConnections(result.data);
    }).catch(cause => { if (!controller.signal.aborted) setError(pcError(cause)); })
      .finally(() => { finish(); if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); finish(); };
  }, [revision, refresh, begin]);
  async function poll(id: string) {
    if (polling) return;
    setPolling(id); setActionError(''); setNotice('');
    const finish = begin();
    try {
      const result = await api.adminPcPoll(id);
      setNotice(p.t(result.data.requested ? '已请求立即同步，约 1 分钟内完成；稍后点右上角「刷新数据」查看结果。' : '这次没能发起同步，请刷新后再试。'));
      setRefresh(value => value + 1);
    } catch (cause) { setActionError(pcError(cause)); }
    finally { finish(); setPolling(''); }
  }
  async function pause() {
    if (!pausing || !reason.trim() || pauseBusy) return;
    setPauseBusy('pause'); setPauseError('');
    const finish = begin();
    try {
      await api.adminPcPause(pausing.id, reason.trim());
      setPausing(null); setReason('');
      setNotice(p.t('已暂停同步，代理端会显示“平台已暂停同步”。'));
      setRefresh(value => value + 1);
    } catch (cause) { setPauseError(pcError(cause)); }
    finally { finish(); setPauseBusy(''); }
  }
  async function resume(id: string) {
    if (pauseBusy) return;
    setPauseBusy(`resume:${id}`); setPauseError(''); setActionError('');
    const finish = begin();
    try {
      await api.adminPcResume(id);
      setNotice(p.t('已恢复同步，下一轮轮询会立即开始。'));
      setRefresh(value => value + 1);
    } catch (cause) { setActionError(pcError(cause)); }
    finally { finish(); setPauseBusy(''); }
  }
  async function resetCheckpoint() {
    if (!resetting || !resetReason.trim() || resetBusy) return;
    setResetBusy(true); setResetError('');
    const finish = begin();
    try {
      await resetMessageCheckpoint(resetting.id, resetReason.trim());
      setResetting(null); setResetReason('');
      setNotice(p.t('已重置消息同步进度，下一轮会从最新消息重新扫描。'));
      setRefresh(value => value + 1);
    } catch (cause) { setResetError(pcError(cause)); }
    finally { finish(); setResetBusy(false); }
  }
  // Unified agent model: PC accounts join as agents; the legacy self-service button stays only where such a connection exists (Mock).
  const legacySelfService = connections?.some(connection => connection.ownerKind === 'SELF_SERVICE');
  const now = Date.now();
  const abnormalCount = connections?.filter(connection => isConnectionAbnormal(connection, now)).length ?? 0;
  // Problems first so the operator never has to scan for them.
  const rows = (connections ?? []).filter(connection => !onlyAbnormal || isConnectionAbnormal(connection, now))
    .map(connection => ({ connection, state: adminConnectionState(connection, now) }))
    .sort((a, b) => Number(b.state.tone !== 'success') - Number(a.state.tone !== 'success'));
  return <><div className="lp-admin-section-heading"><p className="lp-admin-context">{p.t('每个代理用自己的 PC 连接同步号码和短信。状态不正常的连接排在最前面。')}</p>{legacySelfService && <PcLoginButton purpose="SELF_SERVICE" label="授权 / 更新自营连接" />}</div>
    {connections && connections.length > 0 && <div className="lp-admin-status-chips" role="group" aria-label={p.t('连接筛选')}>
      <button type="button" aria-pressed={!onlyAbnormal} onClick={() => setOnlyAbnormal(false)}>{p.t('全部')}<span>{p.n(connections.length)}</span></button>
      <button type="button" aria-pressed={onlyAbnormal} onClick={() => setOnlyAbnormal(true)}>{p.t('只看异常')}<span>{p.n(abnormalCount)}</span></button>
    </div>}
    {actionError && <p className="lp-admin-error lp-pc-inline" role="alert">{actionError}</p>}{notice && <p className="lp-pc-notice lp-pc-inline" role="status">{notice}</p>}
    <State loading={loading} error={error} data={connections} retry={() => setRefresh(value => value + 1)} empty={connections?.length === 0} />
    {onlyAbnormal && connections && !rows.length && <div className="lp-admin-state"><p>{p.t('所有连接都正常。')}</p></div>}
    {rows.length > 0 && <Table label={p.t('本站 PC 连接')} columns={[p.t('代理'), p.t('状态'), p.t('同步与授权'), '']}>{rows.map(({ connection, state }) => <tr key={connection.id}>
      <td><strong>{connectionOwnerLabel(connection, p.t)}</strong><small>{p.t('PinClode 代理 #{value1}', { value1: connection.externalAccountId })}</small><small>{connection.enabledCapabilities.map(capability => p.t(pcCapabilityLabels[capability])).join(' / ') || p.t('未启用')}</small></td>
      <td className="lp-admin-connection-state"><span className="lp-admin-status" data-tone={state.tone} title={connection.problem ?? undefined}>{p.t(state.label)}</span>
        {state.problem && state.problem !== state.label && <small>{p.t(state.problem)}</small>}
        {state.next && <small>{p.t(state.next)}</small>}
        {connection.pollingPausedAt && <small>{p.t('暂停原因：{value1}', { value1: connection.pollingPauseReason ?? '—' })}</small>}</td>
      <td><small>{p.t('最近同步')}</small><DateText value={connection.lastSyncedAt} /><small>{p.t('下次同步')}</small><DateText value={connection.nextPollAt} /><small>{p.t('授权有效至')}</small><DateText value={connection.refreshExpiresAt} /></td>
      <td><div className="lp-admin-connection-actions"><ActionButton size="sm" disabled={Boolean(polling || pauseBusy) || Boolean(connection.pollingPausedAt)} busy={polling === connection.id} onClick={() => void poll(connection.id)}><RefreshCw size={15} />{p.t('立即同步')}</ActionButton>{connection.ownerKind === 'AGENT' && (connection.pollingPausedAt
      ? <ActionButton size="sm" busy={pauseBusy === `resume:${connection.id}`} disabled={Boolean(pauseBusy)} onClick={() => void resume(connection.id)}>{p.t('恢复同步')}</ActionButton>
      : <ActionButton size="sm" disabled={Boolean(pauseBusy)} onClick={() => { setPausing(connection); setReason(''); setPauseError(''); }}>{p.t('暂停同步')}</ActionButton>)}
      <RowMenu label={p.t('更多操作')} items={[{ label: p.t('重置消息同步进度'), danger: RESET_PROBLEMS.has(connection.problem ?? ''),
        onSelect: () => { setResetting(connection); setResetReason(''); setResetError(''); } }]} /></div></td></tr>)}</Table>}
    <details className="lp-admin-tech lp-admin-official-shop-details"><summary>{p.t('官方店铺设置（影响全站前台，一般不用改）')}</summary><OfficialShop revision={revision + refresh} /></details>
    {pausing && <Modal title={p.t('暂停同步')} onClose={() => { if (!pauseBusy) setPausing(null); }} busy={Boolean(pauseBusy)}>
      <div className="lp-admin-dialog-body">
        <p className="lp-admin-confirm-target">{connectionOwnerLabel(pausing, p.t)} · {p.t('PinClode 代理 #{value1}', { value1: pausing.externalAccountId })}</p>
        <p className="lp-admin-context">{p.t('暂停后不再拉取这个连接的短信和号码；令牌仍会续期。原因只给平台内部看，代理端只显示“平台已暂停同步”。')}</p>
        <label className="lp-admin-reason-field"><span>{p.t('暂停原因（1–200 字）')}</span>
          <Textarea required minLength={1} maxLength={200} rows={2} value={reason} onChange={event => setReason(event.target.value)} disabled={Boolean(pauseBusy)} /></label>
        {pauseError && <p className="lp-admin-error" role="alert">{pauseError}</p>}
        <div className="lp-admin-actions"><ActionButton onClick={() => setPausing(null)} disabled={Boolean(pauseBusy)}>{p.t('取消')}</ActionButton>
          <ActionButton variant="accent" busy={pauseBusy === 'pause'} disabled={!reason.trim() || Boolean(pauseBusy)} onClick={() => void pause()}>{p.t('确认暂停')}</ActionButton></div>
      </div>
    </Modal>}
    {resetting && <Modal title={p.t('重置消息同步进度')} onClose={() => { if (!resetBusy) setResetting(null); }} busy={resetBusy}>
      <div className="lp-admin-dialog-body">
        <p className="lp-admin-confirm-target">{connectionOwnerLabel(resetting, p.t)} · {p.t('PinClode 代理 #{value1}', { value1: resetting.externalAccountId })}</p>
        <p className="lp-admin-context">{p.t('消息同步卡住时使用。只清空扫描游标，保留已完成时间点；下一轮会从最新消息重新扫描，已投递的短信不会再次投递。')}</p>
        <label className="lp-admin-reason-field"><span>{p.t('重置原因（1–200 字）')}</span>
          <Textarea required minLength={1} maxLength={200} rows={2} value={resetReason} onChange={event => setResetReason(event.target.value)} disabled={resetBusy} /></label>
        {resetError && <p className="lp-admin-error" role="alert">{resetError}</p>}
        <div className="lp-admin-actions"><ActionButton onClick={() => setResetting(null)} disabled={resetBusy}>{p.t('取消')}</ActionButton>
          <ActionButton variant="accent" busy={resetBusy} disabled={!resetReason.trim() || resetBusy} onClick={() => void resetCheckpoint()}>{p.t('确认重置')}</ActionButton></div>
      </div>
    </Modal>}
  </>;
}
