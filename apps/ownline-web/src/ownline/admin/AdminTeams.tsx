import { useEffect, useState } from 'react';
import { Ban, CheckCircle2, RefreshCw, Settings2, ShieldAlert, ShieldCheck, Users } from 'lucide-react';
import type { DuplexAdminTeam } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { L } from '../i18n';
import { usd } from '../money';
import { Button, ErrorBox, Field, Modal, Notice, formatTime, useLoad, useTitle } from '../ui';
import { Chips, Dot, Empty, Kpi, PageHead, Panel, Pill, SearchField, SkeletonRows } from '../console/kit';

type TeamEnabledFilter = 'ALL' | 'true' | 'false';

export function AdminTeamsPage() {
  useTitle(L('团队管控', 'Team governance'));
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [enabledFilter, setEnabledFilter] = useState<TeamEnabledFilter>('ALL');
  const [tabVisible, setTabVisible] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');
  useEffect(() => {
    const t = window.setTimeout(() => setSearch(term.trim()), 300);
    return () => window.clearTimeout(t);
  }, [term]);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => setTabVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  const teamsLoad = useLoad(
    signal => api.duplexAdminTeams({
      search: search || undefined,
      enabled: enabledFilter !== 'ALL' ? enabledFilter : undefined,
    }, signal),
    [search, enabledFilter],
    tabVisible ? 30000 : undefined,
  );
  const [editing, setEditing] = useState<DuplexAdminTeam | null>(null);
  const [bossTarget, setBossTarget] = useState<DuplexAdminTeam | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const items = teamsLoad.data ?? [];
  const totalNumbers = items.reduce((s, t) => s + t.totalNumbers, 0);
  const totalAssigned = items.reduce((s, t) => s + t.assignedNumbers, 0);
  const totalMembers = items.reduce((s, t) => s + t.memberCount, 0);
  const totalOutbound = items.reduce((s, t) => s + t.outboundToday, 0);

  return <>
    <PageHead
      eyebrow={L('B 端自带号源', 'B2B team workspaces')}
      title={L('团队管控', 'Team governance')}
      lead={L('统一监控所有接入 PinClode 号池的小 B 团队，支持一键暂停/恢复团队派号与发信权限、调整员额与派号上限（变更全部写入审计日志）。', 'Monitor all B2B PinClode teams, freeze or resume team access in one click, and manage member/number quotas with full audit trails.')}
      actions={<Button variant="ghost" onClick={teamsLoad.reload}><RefreshCw size={15} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>}
    />

    {notice && <Notice tone="good">{notice}</Notice>}

    <div className="oc-kpis">
      <Kpi label={L('已接入团队', 'Connected teams')} icon={Users} tone="seal" value={items.length}
        foot={<span>{L(`启用中 ${items.filter(t => t.enabled).length} 个`, `${items.filter(t => t.enabled).length} active`)}</span>} />
      <Kpi label={L('团队员工总数', 'Total staff')} icon={Users} tone="info" value={totalMembers} />
      <Kpi label={L('已派发号码', 'Assigned numbers')} icon={CheckCircle2} tone="ok" value={totalAssigned}
        foot={<span>{L(`总 PC 号池 ${totalNumbers} 个`, `${totalNumbers} total PC lines`)}</span>} />
      <Kpi label={L('团队今日发信', 'Team SMS today')} icon={Ban} tone="warn" value={totalOutbound} />
    </div>

    <Panel title={L('小 B 团队列表', 'Team list')} desc={L('暂停某个团队后会立即踢下线该团队所有员工并暂停运行中的云端群发任务。', 'Suspending a team immediately signs out all its staff and pauses their running batch jobs.')} pad={false}>
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips
          label={L('团队状态', 'Team status')}
          value={enabledFilter}
          onChange={setEnabledFilter}
          items={[
            { value: 'ALL' as TeamEnabledFilter, label: L('全部', 'All') },
            { value: 'true' as TeamEnabledFilter, label: L('启用中', 'Active'), tone: 'ok' },
            { value: 'false' as TeamEnabledFilter, label: L('已暂停', 'Suspended'), tone: 'bad' },
          ]}
        />
        <span className="oc-grow" />
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索团队名、代理名或 Agent ID', 'Search team, agent or agent ID')} />
      </div>
      {teamsLoad.error ? <div className="oc-panel-body"><ErrorBox error={teamsLoad.error} onRetry={teamsLoad.reload} /></div>
        : !teamsLoad.data ? <div className="oc-panel-body"><SkeletonRows rows={5} /></div>
          : !items.length ? <Empty icon={Users} title={search || enabledFilter !== 'ALL' ? L('没有符合条件的团队', 'No matching teams') : L('还没有接入的 PinClode 团队', 'No PinClode teams connected yet')} desc={search || enabledFilter !== 'ALL' ? L('换个筛选条件或关键词试试。', 'Try different filters or keywords.') : L('客户用 PinClode 账号授权登录 /agent 后会自动出现在这里。', 'Teams appear here once an agent signs in to /agent with PinClode.')} />
            : <div className="oc-table-wrap"><table className="ol-table">
              <thead><tr>
                <th>{L('团队 / PinClode 代理', 'Team / Agent')}</th>
                <th>{L('状态 / 连接', 'Status / Connection')}</th>
                <th>{L('员工（现有 / 上限）', 'Staff (now / limit)')}</th>
                <th>{L('号码（已派 / 总池 / 上限）', 'Numbers (assigned / pool / limit)')}</th>
                <th>{L('已购高阶档', 'Paid tier lines')}</th>
                <th>{L('今日发信', 'SMS today')}</th>
                <th>{L('老板钱包', 'Boss wallet')}</th>
                <th />
              </tr></thead>
              <tbody>{items.map(t => (
                <tr key={t.agentId}>
                  <td>
                    <span className="oc-cell-main">{t.teamName}</span>
                    <span className="oc-cell-sub">{t.agentName}{t.updatedAt ? ` · ${formatTime(t.updatedAt).slice(5, 16)}` : ''}</span>
                  </td>
                  <td>
                    <div className="ol-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <Dot tone={t.enabled ? 'ok' : 'bad'}>{t.enabled ? L('正常', 'Active') : L('已暂停', 'Suspended')}</Dot>
                      <Pill tone={t.connectionStatus === 'ACTIVE' ? 'ok' : 'warn'}>{t.connectionStatus ?? '—'}</Pill>
                      {t.bossAccountStatus === 'DISABLED' && (
                        <Pill tone="bad">{L('老板账号已封禁', 'Boss disabled')}</Pill>
                      )}
                    </div>
                  </td>
                  <td className="oc-mono"><b>{t.memberCount}</b> / {t.maxMembers}</td>
                  <td className="oc-mono"><b>{t.assignedNumbers}</b> / {t.totalNumbers} <span className="ol-muted">({L('限', 'max')} {t.maxAssignedNumbers})</span></td>
                  <td className="oc-mono">{t.entitledNumbers}</td>
                  <td className="oc-mono">{t.outboundToday}</td>
                  <td className="oc-mono">{usd(t.walletPoints)}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                      {!t.isOfficialShopOwner && (
                        <Button
                          size="sm"
                          variant={t.bossAccountStatus === 'DISABLED' ? 'primary' : 'quiet'}
                          onClick={() => setBossTarget(t)}
                        >
                          {t.bossAccountStatus === 'DISABLED'
                            ? <><ShieldCheck size={13} aria-hidden="true" />{L('解封老板账号', 'Unban boss')}</>
                            : <><ShieldAlert size={13} aria-hidden="true" />{L('禁用老板账号', 'Disable boss')}</>}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => setEditing(t)}>
                        <Settings2 size={13} aria-hidden="true" />{L('管控', 'Configure')}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}</tbody>
            </table></div>}
    </Panel>

    {editing && (
      <AdminEditTeamModal
        team={editing}
        onClose={() => setEditing(null)}
        onSaved={msg => { setEditing(null); setNotice(msg); teamsLoad.reload(); }}
      />
    )}
    {bossTarget && (
      <AdminBossStatusModal
        team={bossTarget}
        onClose={() => setBossTarget(null)}
        onDone={msg => { setBossTarget(null); setNotice(msg); teamsLoad.reload(); }}
      />
    )}
  </>;
}

function AdminBossStatusModal({ team, onClose, onDone }: {
  team: DuplexAdminTeam;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const nextStatus: 'ACTIVE' | 'DISABLED' = team.bossAccountStatus === 'DISABLED' ? 'ACTIVE' : 'DISABLED';
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const res = await api.setAdminUserStatus(team.bossUserId, { status: nextStatus, reason: reason.trim() });
      onDone(nextStatus === 'DISABLED'
        ? L(`已禁用老板账号「${team.agentName}」并冻结全队（踢下线 ${res.revokedSessions} 个会话）。`, `Disabled boss ${team.agentName} and froze team (${res.revokedSessions} session(s) revoked).`)
        : L(`已解封老板账号「${team.agentName}」。如需恢复员工发信与派号，请在「管控」中重新启用团队状态。`, `Re-enabled boss account ${team.agentName}. Re-enable team status in Configure when ready.`));
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={nextStatus === 'DISABLED'
        ? L(`禁用老板账号 · ${team.teamName}`, `Disable boss account · ${team.teamName}`)
        : L(`解封老板账号 · ${team.teamName}`, `Unban boss account · ${team.teamName}`)}
      desc={`${team.agentName} · ${L('操作写入管理员审计日志', 'Recorded in admin audit log')}`}
      onClose={() => { if (!busy) onClose(); }}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button
          variant={nextStatus === 'DISABLED' ? 'danger' : 'primary'}
          disabled={busy || reason.trim().length < 3}
          onClick={() => void submit()}
        >
          {busy ? L('提交中…', 'Working…') : nextStatus === 'DISABLED' ? L('确认禁用并冻结团队', 'Confirm disable & freeze') : L('确认解封老板账号', 'Confirm unban')}
        </Button>
      </>}
    >
      <div className="ol-stack">
        <Notice tone={nextStatus === 'DISABLED' ? 'bad' : 'info'}>
          {nextStatus === 'DISABLED'
            ? L('禁用老板账号会可逆地暂停其团队工作台、踢下线老板与全部员工、暂停群发任务、中止待发短信并安排吊销团队 SIP 语音凭证（保留已购能力档位记录以便申诉胜诉后恢复）。', 'Disabling the boss reversibly suspends the team workspace, signs out boss and staff, pauses batch jobs, fails pending outbound SMS, and schedules team SIP revocation while preserving purchased entitlements.')
            : L('解封后老板可重新登录工作台；此前保留的号码能力档位权益完好无损。若团队仍处于暂停状态，可在「管控」中手动重新启用。', 'Unbanning restores boss login with purchased entitlements intact. If the team workspace is still suspended, re-enable it via Configure.')}
        </Notice>
        <Field label={L('原因（必填，至少 3 个字，记入审计日志）', 'Reason (required, min 3 chars, audited)')}>
          <textarea
            className="ol-textarea"
            rows={2}
            value={reason}
            onChange={e => setReason(e.target.value)}
            placeholder={nextStatus === 'DISABLED'
              ? L('例如：拒付风控冻结 / 违规外呼止损', 'e.g. chargeback freeze / abuse mitigation')
              : L('例如：Stripe 拒付申诉胜诉解封', 'e.g. Stripe dispute won — restoring boss access')}
          />
        </Field>
        {Boolean(error) && <Notice tone="bad">{errorText(error)}</Notice>}
      </div>
    </Modal>
  );
}

function AdminEditTeamModal({ team, onClose, onSaved }: {
  team: DuplexAdminTeam;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [teamName, setTeamName] = useState(team.teamName);
  const [enabled, setEnabled] = useState(team.enabled);
  const [maxMembers, setMaxMembers] = useState(team.maxMembers);
  const [maxAssignedNumbers, setMaxAssignedNumbers] = useState(team.maxAssignedNumbers);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      await api.duplexAdminUpdateTeam(team.agentId, {
        teamName: teamName.trim() || undefined,
        enabled,
        maxMembers,
        maxAssignedNumbers,
        reason: reason.trim(),
      });
      onSaved(enabled
        ? L(`已更新团队「${teamName}」的配置。`, `Updated team ${teamName}.`)
        : L(`已暂停团队「${teamName}」并踢下线其全部员工。`, `Suspended team ${teamName} and signed out its staff.`));
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={L(`团队管控 · ${team.teamName}`, `Configure team · ${team.teamName}`)}
      desc={L('所有变更会写入管理员审计日志。暂停团队会立即终止该团队员工的登录会话与群发任务。', 'Recorded in admin audit log. Suspending immediately ends staff sessions and pauses batch jobs.')}
      onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={busy || reason.trim().length < 2} onClick={() => void submit()}>
          {busy ? L('保存中…', 'Saving…') : L('保存变更', 'Save changes')}
        </Button>
      </>}
    >
      <div className="ol-stack">
        {Boolean(error) && <ErrorBox error={error} />}
        <Field label={L('团队名称', 'Team name')}>
          <input className="ol-input" value={teamName} onChange={e => setTeamName(e.target.value)} />
        </Field>
        <Field label={L('团队状态', 'Team status')}>
          <select className="ol-input" value={enabled ? 'ON' : 'OFF'} onChange={e => setEnabled(e.target.value === 'ON')}>
            <option value="ON">{L('启用（允许派号、购档与员工群发）', 'Enabled (normal operation)')}</option>
            <option value="OFF">{L('暂停（冻结全队登录与群发任务）', 'Suspended (freeze staff & batch jobs)')}</option>
          </select>
        </Field>
        <div className="ol-row" style={{ gap: 12 }}>
          <Field label={L('员工人数上限', 'Max staff')}><input className="ol-input oc-mono" type="number" min={1} max={1000} value={maxMembers} onChange={e => setMaxMembers(Number(e.target.value) || 1)} /></Field>
          <Field label={L('派发号码上限', 'Max assigned numbers')}><input className="ol-input oc-mono" type="number" min={1} max={50000} value={maxAssignedNumbers} onChange={e => setMaxAssignedNumbers(Number(e.target.value) || 1)} /></Field>
        </div>
        <Field label={L('操作原因（必填，记入审计日志）', 'Audit reason (required)')}>
          <input className="ol-input" value={reason} onChange={e => setReason(e.target.value)} placeholder={L('例如：大客户扩容到 2000 号 / 风控临时暂停', 'e.g. Expand quota to 2000 lines / Risk freeze')} />
        </Field>
      </div>
    </Modal>
  );
}
