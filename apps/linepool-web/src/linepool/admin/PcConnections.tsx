import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { PcConnection } from '../api/contracts';
import { workspaceApi as api } from '../api/query-client';
import { useDisplayPreferences } from '../preferences/useDisplayPreferences';
import { useAdminActivity } from './Presentation';
import { ActionButton, DateText, Modal, State, Table } from './primitives';
import { Textarea } from '../ui/textarea';
import { PcConnectionStatus, PcLoginButton, pcCapabilityLabels, pcError } from '../agent/pc-components';
import '../agent/pc.css';
import OfficialShop from './OfficialShop';

export default function PcConnections({ revision }: { revision: number }) {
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
      setNotice(p.t(result.data.requested ? '轮询请求已登记，等待后台同步。' : '本次未登记轮询请求，请刷新连接状态。'));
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
  // Unified agent model: PC accounts join as agents; the legacy self-service button stays only where such a connection exists (Mock).
  const legacySelfService = connections?.some(connection => connection.ownerKind === 'SELF_SERVICE');
  return <><OfficialShop revision={revision + refresh} /><div className="lp-admin-section-heading"><p className="lp-admin-context">{p.t('查看本站代理连接。号码和短信由后台轮询同步。')}</p>{legacySelfService && <PcLoginButton purpose="SELF_SERVICE" label="授权 / 更新自营连接" />}</div>
    {actionError && <p className="lp-admin-error lp-pc-inline" role="alert">{actionError}</p>}{notice && <p className="lp-pc-notice lp-pc-inline" role="status">{notice}</p>}
    <State loading={loading} error={error} data={connections} retry={() => setRefresh(value => value + 1)} empty={connections?.length === 0} />
    {Boolean(connections?.length) && <Table label="本站 PC 连接" columns={[p.t('所属主体'), p.t('PC 账号 / 连接'), p.t('授权状态'), p.t('启用能力'), p.t('授权期限'), p.t('同步状态'), '']}>{connections!.map(connection => <tr key={connection.id}><td><strong>{p.t(connection.ownerKind === 'SELF_SERVICE' ? '本站自营' : '代理')}</strong>{connection.agentId && <small>{connection.agentId}</small>}</td><td><strong>{connection.externalAccountId}</strong><small>{connection.id}</small></td><td><PcConnectionStatus connection={connection} />{connection.problem && <small role="status">{connection.problem}</small>}</td><td>{connection.enabledCapabilities.map(capability => p.t(pcCapabilityLabels[capability])).join(' / ') || p.t('未启用')}</td><td><small>{p.t('访问授权')}</small><DateText value={connection.accessExpiresAt} /><small>{p.t('续期授权')}</small><DateText value={connection.refreshExpiresAt} /></td><td><small>{p.t('最近同步')}</small><DateText value={connection.lastSyncedAt} /><small>{p.t('下次轮询')}</small><DateText value={connection.nextPollAt} /></td><td><div className="lp-pc-inline" style={{ gap: 6 }}><ActionButton size="sm" disabled={Boolean(polling || pauseBusy)} busy={polling === connection.id} onClick={() => void poll(connection.id)}><RefreshCw size={15} />{p.t('请求同步')}</ActionButton>{connection.ownerKind === 'AGENT' && (connection.pollingPausedAt
      ? <ActionButton size="sm" busy={pauseBusy === `resume:${connection.id}`} disabled={Boolean(pauseBusy)} onClick={() => void resume(connection.id)}>{p.t('恢复同步')}</ActionButton>
      : <ActionButton size="sm" disabled={Boolean(pauseBusy)} onClick={() => { setPausing(connection); setReason(''); setPauseError(''); }}>{p.t('暂停同步')}</ActionButton>)}</div>{connection.pollingPausedAt && <small role="status">{p.t('已暂停：{value1}', { value1: connection.pollingPauseReason ?? '' })}</small>}</td></tr>)}</Table>}
    {pausing && <Modal title={p.t('暂停同步')} onClose={() => { if (!pauseBusy) setPausing(null); }} busy={Boolean(pauseBusy)}>
      <div className="lp-admin-dialog-body">
        <p className="lp-admin-context">{p.t('暂停后不再拉取这个连接的短信和号码；令牌仍会续期。原因只给平台内部看，代理端只显示“平台已暂停同步”。')}</p>
        <label className="lp-admin-reason-field"><span>{p.t('暂停原因（1–200 字）')}</span>
          <Textarea required minLength={1} maxLength={200} rows={2} value={reason} onChange={event => setReason(event.target.value)} disabled={Boolean(pauseBusy)} /></label>
        {pauseError && <p className="lp-admin-error" role="alert">{pauseError}</p>}
        <div className="lp-admin-actions"><ActionButton onClick={() => setPausing(null)} disabled={Boolean(pauseBusy)}>{p.t('取消')}</ActionButton>
          <ActionButton variant="accent" busy={pauseBusy === 'pause'} disabled={!reason.trim() || Boolean(pauseBusy)} onClick={() => void pause()}>{p.t('确认暂停')}</ActionButton></div>
      </div>
    </Modal>}
  </>;
}
