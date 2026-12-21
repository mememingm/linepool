import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { User } from '@linepool/contracts';
import type { ClaimView, HostingApi } from '../hosting/api';
import type { BatchHostingLink } from '../hosting/link';
import type {
  OfficialTeamApi,
  OfficialTeamBatchDetail,
  OfficialTeamBatchPreview,
  OfficialTeamClaimLease,
  OfficialTeamNumber,
  OfficialTeamSummary,
} from './api';
import '../hosting/hosting.css';
import './team.css';

type Translate = (zh: string, en: string) => string;
type CombinedApi = HostingApi & OfficialTeamApi;

type Props = {
  user: User;
  api: CombinedApi;
  L: Translate;
  usd: (points: number) => string;
  batchLink: BatchHostingLink | null;
  batchLinkExpired?: boolean;
  finishBatchLink: (expired?: boolean) => void;
  onRefreshUser: () => void;
  initialTeamId?: string | null;
};

type TabKey = 'pool' | 'members' | 'batches' | 'governance';
type PoolFilter = 'ALL' | 'UNASSIGNED' | 'ASSIGNED' | 'PENDING_SIP_REVOKE';

function ts(value: string | null | undefined) {
  if (!value) return '—';
  return new Date(value).toLocaleString(document.documentElement.lang, { dateStyle: 'short', timeStyle: 'short' });
}

function errCode(error: unknown): { status?: number; code?: string; message?: string } {
  const e = error as { status?: number; code?: string; message?: string } | undefined;
  return { status: e?.status, code: e?.code, message: e?.message };
}

function errText(error: unknown, L: Translate) {
  const { status, code, message } = errCode(error);
  if (status === 401) return L('登录已过期，请重新登录。', 'Your session expired. Sign in again.');
  if (status === 429) return L('操作太频繁，请稍后再试。', 'Too many requests. Please wait.');
  switch (code) {
    case 'TEAM_NOT_FOUND': return L('未找到该官方团队，请刷新或切换团队。', 'Official team not found.');
    case 'TEAM_SUSPENDED': return L('团队当前已冻结，请先解冻后再执行操作。', 'Team is frozen. Unfreeze before modifying.');
    case 'TEAM_COUNT_LIMIT': return L('单个账号最多创建 5 个官方团队空间。', 'Maximum of 5 official teams per account.');
    case 'TEAM_MEMBER_LIMIT': return L('已达到该团队成员上限。', 'Team member quota reached.');
    case 'TEAM_NUMBER_LIMIT': return L('已达到该团队可托管号码配额上限。', 'Team hosted number quota reached.');
    case 'LOGIN_ID_EXISTS': return L('该登录工号/邮箱已被占用，请更换。', 'Login ID or email already exists.');
    case 'INSUFFICIENT_POINTS': return L('NoonPing 钱包余额不足，请先充值。', 'Insufficient NoonPing wallet balance.');
    case 'HOSTING_POOL_FULL': return L('云端可用托管槽位不足，请稍后再试。', 'Insufficient cloud hosting slots right now.');
    case 'HOSTING_VERIFICATION_REQUIRED': return L('邮箱验证码已失效，请重新获取验证码。', 'Email verification expired. Request a new code.');
    case 'BATCH_ELIGIBLE_CHANGED': return L('可导入线路数量已变化，请重新预览确认。', 'Eligible card count changed. Refresh preview.');
    case 'NO_ELIGIBLE_BATCH_LINES': return L('该批次没有满足条件的可导入卡。', 'No eligible cards in this batch.');
    case 'REASSIGNMENT_PENDING_SIP_REVOKE': return L('该号码已有待确认 SIP 吊销的换人交接。', 'This line already has a pending SIP revocation handoff.');
    case 'CLAIM_TOKEN_INVALID':
    case 'CLAIM_TOKEN_EXPIRED':
    case 'CLAIM_TOKEN_REPLAYED':
      return L('批量入云链接已过期或已使用，请返回 USIMBox 重新发起。', 'Batch hosting link expired or already used. Restart from USIMBox.');
    default:
      if (status && status < 500 && message) return message;
      return L('操作未能完成，请刷新后重试。', 'Operation failed. Refresh and try again.');
  }
}

function downloadCsv(filename: string, rows: string[][]) {
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const csv = `\uFEFF${rows.map(r => r.map(esc).join(',')).join('\r\n')}`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function poolBadgeLabel(state: string, L: Translate) {
  switch (state) {
    case 'UNASSIGNED': return L('未分配号池', 'Unassigned Pool');
    case 'ASSIGNED': return L('已派发员工', 'Assigned');
    case 'PENDING_SIP_REVOKE': return L('待 SIP 吊销确认', 'Pending SIP Revoke');
    case 'CONFIRMING': return L('确认中', 'Confirming');
    case 'WRITING': return L('写卡中', 'Installing');
    case 'RELEASE_REQUESTED': return L('退托管处理中', 'Releasing');
    case 'RELEASED': return L('已释放', 'Released');
    case 'FAILED': return L('导入失败', 'Failed');
    default: return state;
  }
}

function BatchImportFlow({
  api,
  teamId,
  userEmail,
  batchLink,
  usd,
  L,
  onDone,
}: {
  api: CombinedApi;
  teamId: string;
  userEmail: string;
  batchLink: BatchHostingLink;
  usd: (points: number) => string;
  L: Translate;
  onDone: (detail?: OfficialTeamBatchDetail, expired?: boolean) => void;
}) {
  const [preview, setPreview] = useState<OfficialTeamBatchPreview | null>(null);
  const [agreedTerms, setAgreedTerms] = useState(false);
  const [agreedPartial, setAgreedPartial] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'confirm' | null>(null);
  const [error, setError] = useState('');

  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const expiresMs = preview ? Math.min(batchLink.expiresAt, Date.parse(preview.expiresAt)) : batchLink.expiresAt;
  useEffect(() => {
    const t = window.setTimeout(() => onDoneRef.current(undefined, true), Math.max(0, expiresMs - Date.now()));
    return () => window.clearTimeout(t);
  }, [expiresMs]);

  async function loadPreview() {
    if (busy) return;
    setBusy('preview');
    setError('');
    try {
      const data = await api.officialTeamBatchPreview(teamId, batchLink.batchToken);
      setPreview(data);
    } catch (err) {
      const { status, code: c } = errCode(err);
      if (status === 410 || c === 'CLAIM_TOKEN_EXPIRED' || c === 'CLAIM_TOKEN_INVALID') {
        onDoneRef.current(undefined, true);
      } else {
        setError(errText(err, L));
      }
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    let active = true;
    setBusy('preview');
    setError('');
    api.officialTeamBatchPreview(teamId, batchLink.batchToken)
      .then(data => { if (active) setPreview(data); })
      .catch(err => {
        if (!active) return;
        const { status, code: c } = errCode(err);
        if (status === 410 || c === 'CLAIM_TOKEN_EXPIRED' || c === 'CLAIM_TOKEN_INVALID') {
          onDoneRef.current(undefined, true);
        } else {
          setError(errText(err, L));
        }
      })
      .finally(() => { if (active) setBusy(null); });
    return () => { active = false; };
    // Auto-preview once per batch token; onDone and L read via ref/closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, teamId, batchLink.batchToken]);

  async function confirmBatch() {
    if (busy || !preview || !agreedTerms || !agreedPartial) return;
    setBusy('confirm');
    setError('');
    try {
      const detail = await api.officialTeamBatchConfirm(teamId, {
        batchToken: batchLink.batchToken,
        verificationId: preview.verificationId,
        unitPricePoints: preview.unitPricePoints,
        expectedEligibleCount: preview.eligibleCount,
        acknowledgedHostingTerms: true,
        acknowledgedPartialSuccess: true,
      });
      onDone(detail, false);
    } catch (err) {
      const { status, code: c } = errCode(err);
      if (status === 410 || c === 'CLAIM_TOKEN_EXPIRED' || c === 'CLAIM_TOKEN_INVALID') {
        onDone(undefined, true);
      } else {
        if (c === 'HOSTING_VERIFICATION_REQUIRED' || c === 'BATCH_ELIGIBLE_CHANGED' || c === 'HOSTING_PRICE_CHANGED') {
          setPreview(null);
        }
        setError(errText(err, L));
      }
    } finally {
      setBusy(null);
    }
  }

  const enoughSlots = preview ? preview.slotCapacity >= preview.eligibleCount : false;
  const enoughQuota = preview ? preview.teamRemainingQuota >= preview.eligibleCount : false;

  return (
    <section className="np-host-block">
      <h2>{L('USIMBox 批量入云认领', 'USIMBox Batch Cloud Import')}</h2>
      {!preview ? (
        <>
          <p className="np-host-note" role="status">
            {busy === 'preview'
              ? L(`正在为老板账号 ${userEmail} 核对本次批量锁定的 USIMBox eSIM 与云槽配额…`, `Loading locked USIMBox eSIMs and slot availability for ${userEmail}…`)
              : L('未能加载批量认领明细，请核对下方提示后重试。', 'Could not load batch import details. Review the error below and retry.')}
          </p>
          <div className="np-team-row">
            {busy !== 'preview' && (
              <button type="button" onClick={() => void loadPreview()}>
                {L('重新加载批量明细', 'Retry loading batch')}
              </button>
            )}
            <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => onDone(undefined, false)}>
              {L('暂不导入', 'Dismiss')}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="np-team-kpis">
            <div className="np-team-kpi">
              <span className="np-team-kpi__label">{L('可导入 / 总锁定', 'Eligible / Locked')}</span>
              <span className="np-team-kpi__val">{preview.eligibleCount} / {preview.items.length}</span>
            </div>
            <div className="np-team-kpi">
              <span className="np-team-kpi__label">{L('预计预冻结总额', 'Total Reserve')}</span>
              <span className="np-team-kpi__val">{usd(preview.totalPricePoints)}</span>
            </div>
            <div className="np-team-kpi">
              <span className="np-team-kpi__label">{L('钱包可用余额', 'Wallet Balance')}</span>
              <span className="np-team-kpi__val">{usd(preview.walletPoints)}</span>
            </div>
            <div className="np-team-kpi">
              <span className="np-team-kpi__label">{L('云槽 / 团队余量', 'Slots / Quota')}</span>
              <span className="np-team-kpi__val">{preview.slotCapacity} / {preview.teamRemainingQuota}</span>
            </div>
          </div>

          <p className="np-host-note">
            {L(
              `目标团队：${preview.teamName} · 单卡基础托管（双向短信 30 天）：${usd(preview.unitPricePoints)} · 批次锁截止：${ts(preview.expiresAt)}`,
              `Target team: ${preview.teamName} · Unit base hosting (2-way SMS 30d): ${usd(preview.unitPricePoints)} · Lock expires: ${ts(preview.expiresAt)}`,
            )}
          </p>
          {preview.mode === 'mock' && <p role="status">{L('模拟环境，不会实际消耗上游卡槽。', 'Simulation mode active.')}</p>}

          <div className="np-team-table-wrap">
            <table className="np-team-table">
              <thead>
                <tr>
                  <th>{L('USIMBox 订单', 'Order')}</th>
                  <th>ICCID</th>
                  <th>{L('原生套餐', 'Plan')}</th>
                  <th>{L('原生到期', 'Native Expiry')}</th>
                  <th>{L('彩信 / 语音资格', 'MMS / Voice')}</th>
                  <th>{L('状态', 'Status')}</th>
                </tr>
              </thead>
              <tbody>
                {preview.items.map(it => (
                  <tr key={it.usimboxOrderId}>
                    <td><code>{it.usimboxOrderId}</code></td>
                    <td>{it.iccidMasked ?? '—'}</td>
                    <td>{it.planLabel ?? '—'}</td>
                    <td>{ts(it.nativePlanExpiresAt)}</td>
                    <td>{it.nativeMmsStatus} / {it.nativeVoiceStatus}</td>
                    <td>
                      {it.eligible
                        ? <span className="np-host-badge np-host-badge--ok">{L('可导入', 'Eligible')}</span>
                        : <span className="np-host-badge np-host-badge--warn">{it.ineligibleReason ?? L('跳过', 'Skipped')}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {!preview.canAfford && <p role="alert">{L('钱包余额不足，请先充值后再确认批量导入。', 'Insufficient wallet balance. Top up before confirming.')}</p>}
          {!enoughSlots && <p role="alert">{L('云端可用槽位不足，请减少批次张数或稍后重试。', 'Insufficient cloud hosting slots for this batch.')}</p>}
          {!enoughQuota && <p role="alert">{L('超出当前团队剩余可托管配额。', 'Exceeds remaining team number quota.')}</p>}

          {preview.eligibleCount > 0 && preview.canAfford && enoughSlots && enoughQuota && (
            <>
              <label className="np-host-consent">
                <input type="checkbox" checked={agreedTerms} disabled={!!busy} onChange={e => setAgreedTerms(e.target.checked)} />
                <span>{L(
                  `我同意从钱包预冻结 ${usd(preview.totalPricePoints)}（${preview.eligibleCount} 张 × ${usd(preview.unitPricePoints)}），交付成功的号码将直接进入团队「${preview.teamName}」未分配号池。`,
                  `I authorize reserving ${usd(preview.totalPricePoints)} (${preview.eligibleCount} × ${usd(preview.unitPricePoints)}); delivered lines enter "${preview.teamName}" Unassigned Pool.`,
                )}</span>
              </label>
              <label className="np-host-consent">
                <input type="checkbox" checked={agreedPartial} disabled={!!busy} onChange={e => setAgreedPartial(e.target.checked)} />
                <span>{L(
                  '我理解并同意“部分成功独立结算”：每张卡独立写卡，成功交付的卡按张实扣并入池，明确失败的卡自动解冻退回余额；结果不明的卡进入人工核对前不重复扣费。',
                  'I accept independent per-card settlement: delivered cards are captured individually, confirmed failed cards are refunded automatically, and uncertain writes pause for reconciliation.',
                )}</span>
              </label>
              <div className="np-team-row">
                <button type="button" disabled={!agreedTerms || !agreedPartial || !!busy} onClick={() => void confirmBatch()}>
                  {busy === 'confirm' ? L('正在提交批量入云…', 'Submitting batch…') : L(`确认批量入云（${preview.eligibleCount} 张）`, `Confirm batch import (${preview.eligibleCount})`)}
                </button>
                <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => onDone(undefined, false)}>
                  {L('取消', 'Cancel')}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function TeamConsole({
  user,
  api,
  L,
  usd,
  batchLink,
  batchLinkExpired,
  finishBatchLink,
  onRefreshUser,
  initialTeamId,
}: Props) {
  const qc = useQueryClient();
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(() => batchLink?.teamId ?? initialTeamId ?? null);
  const [tab, setTab] = useState<TabKey>(() => (batchLink ? 'batches' : 'pool'));
  const [poolFilter, setPoolFilter] = useState<PoolFilter>('ALL');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState(false);

  // Create team form
  const [newTeamName, setNewTeamName] = useState('');
  const [showCreateTeam, setShowCreateTeam] = useState(false);

  // Pool selection & bulk assign
  const [selectedClaimIds, setSelectedClaimIds] = useState<string[]>([]);
  const [assignMemberId, setAssignMemberId] = useState('');

  // Inline hosting action modals
  const [renewTarget, setRenewTarget] = useState<ClaimView | null>(null);
  const [renewMms, setRenewMms] = useState(false);
  const [renewVoice, setRenewVoice] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    body: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => void;
  } | null>(null);

  useEffect(() => {
    if (!confirmDialog && !renewTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        if (confirmDialog) setConfirmDialog(null);
        else if (renewTarget) setRenewTarget(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [confirmDialog, renewTarget, busy]);

  // Reassign A -> B modal
  const [reassignItem, setReassignItem] = useState<OfficialTeamNumber | null>(null);
  const [reassignToMemberId, setReassignToMemberId] = useState('');
  const [reassignReason, setReassignReason] = useState('');
  const [handoverEnabled, setHandoverEnabled] = useState(false);
  const [handoverFrom, setHandoverFrom] = useState('');
  const [handoverTo, setHandoverTo] = useState('');
  const [handoverDays, setHandoverDays] = useState(14);
  const [handoverReason, setHandoverReason] = useState('');
  const [handoverPeers, setHandoverPeers] = useState<string[]>([]);
  const [claimLeases, setClaimLeases] = useState<OfficialTeamClaimLease[]>([]);
  const [loadingLeases, setLoadingLeases] = useState(false);

  // Member creation forms
  const [mLogin, setMLogin] = useState('');
  const [mName, setMName] = useState('');
  const [mPwd, setMPwd] = useState('');
  const [mLabel, setMLabel] = useState('');
  const [batchMemberText, setBatchMemberText] = useState('');
  const [lastBatchCreated, setLastBatchCreated] = useState<Array<{ email: string; displayName: string; password: string; label: string | null }>>([]);
  const [resetPwdMemberId, setResetPwdMemberId] = useState<string | null>(null);
  const [resetPwdValue, setResetPwdValue] = useState('');
  const [revokeOnDisable, setRevokeOnDisable] = useState(true);

  // Batch detail view
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [batchAssignMemberId, setBatchAssignMemberId] = useState('');

  // Standalone handover grant modal
  const [standaloneClaimId, setStandaloneClaimId] = useState('');
  const [standaloneLeases, setStandaloneLeases] = useState<OfficialTeamClaimLease[]>([]);
  const [standaloneSourceLeaseId, setStandaloneSourceLeaseId] = useState('');
  const [standalonePeers, setStandalonePeers] = useState<string[]>([]);
  const [standaloneDays, setStandaloneDays] = useState(14);
  const [standaloneReason, setStandaloneReason] = useState('');

  const isTeamEmployee = user.workspaceMode === 'TEAM_MEMBER';

  const teamsQuery = useQuery({
    queryKey: ['official-teams', user.id],
    queryFn: ({ signal }) => api.officialTeams(signal),
    enabled: !isTeamEmployee,
    retry: false,
  });

  const teams = teamsQuery.data ?? [];
  useEffect(() => {
    if (!teams.length) return;
    if (batchLink?.teamId && teams.some(t => t.id === batchLink.teamId)) {
      setSelectedTeamId(batchLink.teamId);
      setTab('batches');
      return;
    }
    if (selectedTeamId && teams.some(t => t.id === selectedTeamId)) return;
    setSelectedTeamId(teams[0]!.id);
  }, [teams, selectedTeamId, batchLink?.teamId]);

  const activeTeam: OfficialTeamSummary | null = teams.find(t => t.id === selectedTeamId) ?? null;

  const overviewQuery = useQuery({
    queryKey: ['official-team-overview', selectedTeamId],
    queryFn: ({ signal }) => api.officialTeamOverview(selectedTeamId!, signal),
    enabled: !!selectedTeamId && !isTeamEmployee,
    retry: false,
  });

  const numbersQuery = useQuery({
    queryKey: ['official-team-numbers', selectedTeamId],
    queryFn: ({ signal }) => api.officialTeamNumbers(selectedTeamId!, signal),
    enabled: !!selectedTeamId && !isTeamEmployee,
    retry: false,
    refetchInterval: q => q.state.data?.some(n => ['CONFIRMING', 'WRITING', 'PENDING_SIP_REVOKE', 'RELEASE_REQUESTED'].includes(n.poolState)) ? 4000 : false,
  });

  const membersQuery = useQuery({
    queryKey: ['official-team-members', selectedTeamId],
    queryFn: ({ signal }) => api.officialTeamMembers(selectedTeamId!, signal),
    enabled: !!selectedTeamId && !isTeamEmployee,
    retry: false,
  });

  const batchesQuery = useQuery({
    queryKey: ['official-team-batches', selectedTeamId],
    queryFn: ({ signal }) => api.officialTeamBatches(selectedTeamId!, signal),
    enabled: !!selectedTeamId && !isTeamEmployee && tab === 'batches',
    retry: false,
    refetchInterval: q => q.state.data?.some(b => b.status === 'PROCESSING') ? 4000 : false,
  });

  const batchDetailQuery = useQuery({
    queryKey: ['official-team-batch-detail', selectedTeamId, selectedBatchId],
    queryFn: ({ signal }) => api.officialTeamBatchDetail(selectedTeamId!, selectedBatchId!, signal),
    enabled: !!selectedTeamId && !!selectedBatchId && !isTeamEmployee && tab === 'batches',
    retry: false,
    refetchInterval: q => q.state.data?.status === 'PROCESSING' ? 4000 : false,
  });

  const handoversQuery = useQuery({
    queryKey: ['official-team-handovers', selectedTeamId],
    queryFn: ({ signal }) => api.officialTeamHandovers(selectedTeamId!, signal),
    enabled: !!selectedTeamId && !isTeamEmployee && tab === 'governance',
    retry: false,
  });

  const auditQuery = useQuery({
    queryKey: ['official-team-audit', selectedTeamId],
    queryFn: ({ signal }) => api.officialTeamAudit(selectedTeamId!, signal),
    enabled: !!selectedTeamId && !isTeamEmployee && tab === 'governance',
    retry: false,
  });

  const numbers = numbersQuery.data ?? [];
  const members = membersQuery.data ?? [];
  const activeMembers = useMemo(() => members.filter(m => m.status === 'ACTIVE'), [members]);

  const filteredNumbers = useMemo(() => {
    if (poolFilter === 'ALL') return numbers;
    return numbers.filter(n => n.poolState === poolFilter);
  }, [numbers, poolFilter]);

  async function refreshAll() {
    onRefreshUser();
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['official-teams'] }),
      qc.invalidateQueries({ queryKey: ['official-team-overview', selectedTeamId] }),
      qc.invalidateQueries({ queryKey: ['official-team-numbers', selectedTeamId] }),
      qc.invalidateQueries({ queryKey: ['official-team-members', selectedTeamId] }),
      qc.invalidateQueries({ queryKey: ['official-team-batches', selectedTeamId] }),
      qc.invalidateQueries({ queryKey: ['official-team-batch-detail', selectedTeamId] }),
      qc.invalidateQueries({ queryKey: ['official-team-handovers', selectedTeamId] }),
      qc.invalidateQueries({ queryKey: ['official-team-audit', selectedTeamId] }),
    ]);
  }

  async function runAction(key: string, fn: () => Promise<string | void>) {
    if (busy) return;
    setBusy(key);
    setError('');
    setNotice('');
    try {
      const msg = await fn();
      if (msg) setNotice(msg);
      await refreshAll();
    } catch (e) {
      setError(errText(e, L));
    } finally {
      setBusy(null);
    }
  }

  async function handleCreateTeam(e: FormEvent) {
    e.preventDefault();
    const name = newTeamName.trim();
    if (name.length < 2) return;
    await runAction('create-team', async () => {
      const created = await api.createOfficialTeam(name);
      setNewTeamName('');
      setShowCreateTeam(false);
      setSelectedTeamId(created.id);
      return L(`已创建官方团队「${created.name}」。`, `Created official team "${created.name}".`);
    });
  }

  async function handleCopyTeamId() {
    if (!activeTeam) return;
    try {
      await navigator.clipboard.writeText(activeTeam.id);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch { /* ignore */ }
  }

  function openRenewModal(claim: ClaimView) {
    setRenewTarget(claim);
    const mmsOk = claim.mmsPricePoints !== null && claim.nativeMmsStatus === 'SUPPORTED' && claim.pcMmsSupported === true;
    const voiceOk = claim.voicePricePoints !== null && claim.nativeVoiceStatus === 'SUPPORTED' && claim.pcVoiceSupported === true;
    setRenewMms(claim.mmsRenewEnabled && mmsOk);
    setRenewVoice(claim.voiceRenewEnabled && voiceOk);
  }

  function toLocalDatetimeInput(value: Date | string): string {
    const date = typeof value === 'string' ? new Date(value) : value;
    if (Number.isNaN(date.getTime())) return '';
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }

  async function openReassignModal(item: OfficialTeamNumber) {
    setReassignItem(item);
    setReassignToMemberId('');
    setReassignReason('');
    setHandoverEnabled(false);
    setHandoverDays(14);
    setHandoverReason('');
    setHandoverPeers([]);
    setClaimLeases([]);
    const startIso = item.assignment?.startedAt ?? item.claim.deliveredAt ?? new Date().toISOString();
    setHandoverFrom(toLocalDatetimeInput(startIso));
    setHandoverTo(toLocalDatetimeInput(new Date()));
    if (selectedTeamId) {
      setLoadingLeases(true);
      try {
        setClaimLeases(await api.officialTeamClaimLeases(selectedTeamId, item.claim.id));
      } catch {
        setClaimLeases([]);
      } finally {
        setLoadingLeases(false);
      }
    }
  }

  async function submitReassign(e: FormEvent) {
    e.preventDefault();
    if (!selectedTeamId || !reassignItem || !reassignToMemberId) return;
    await runAction('reassign', async () => {
      const result = await api.reassignOfficialTeamNumber(selectedTeamId, {
        claimId: reassignItem.claim.id,
        toMemberUserId: reassignToMemberId,
        ...(reassignReason.trim() ? { reason: reassignReason.trim() } : {}),
        ...(handoverEnabled ? {
          handover: {
            enabled: true,
            ...(handoverFrom ? { scopeFrom: new Date(handoverFrom).toISOString() } : {}),
            ...(handoverTo ? { scopeTo: new Date(handoverTo).toISOString() } : {}),
            ...(handoverPeers.length > 0 ? { allowedPeers: handoverPeers } : {}),
            expiresInDays: handoverDays,
            reason: handoverReason.trim() || reassignReason.trim() || '员工换人业务交接',
          },
        } : {}),
      });
      setReassignItem(null);
      if (result.status === 'PENDING_SIP_REVOKE') {
        return L(
          '前任员工租约已回收，正在等待 SIP 吊销确认（PENDING_SIP_REVOKE）。确认隔离前新员工无法接管该号码，系统将自动重试或可手动点击重试。',
          'Previous lease revoked; waiting for SIP revocation confirmation (PENDING_SIP_REVOKE) before opening the new employee lease.',
        );
      }
      return L('换人交接已完成，已为新员工开启全新独立租约。', 'Reassignment complete with a fresh isolated lease for the new employee.');
    });
  }

  async function handleCreateMember(e: FormEvent) {
    e.preventDefault();
    if (!selectedTeamId) return;
    await runAction('create-member', async () => {
      const created = await api.createOfficialTeamMember(selectedTeamId, {
        loginId: mLogin.trim(),
        displayName: mName.trim(),
        password: mPwd,
        ...(mLabel.trim() ? { label: mLabel.trim() } : {}),
      });
      setMLogin('');
      setMName('');
      setMPwd('');
      setMLabel('');
      return L(`已创建员工账号 ${created.displayName}（${created.email}）。`, `Created employee ${created.displayName} (${created.email}).`);
    });
  }

  async function handleBatchCreateMembers(e: FormEvent) {
    e.preventDefault();
    if (!selectedTeamId) return;
    const lines = batchMemberText.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const items = lines.map(line => {
      const [loginId = '', displayName = '', label = ''] = line.split(/[,，\t]/).map(s => s.trim());
      return { loginId, displayName: displayName || loginId, ...(label ? { label } : {}) };
    }).filter(it => it.loginId.length >= 3);
    if (!items.length) {
      setError(L('请按每行「登录工号,姓名,标签(可选)」格式输入至少一条记录。', 'Enter at least one line as "loginId,displayName,label".'));
      return;
    }
    await runAction('batch-members', async () => {
      const res = await api.batchCreateOfficialTeamMembers(selectedTeamId, items);
      setLastBatchCreated(res.created);
      setBatchMemberText('');
      return L(
        `批量创建完成：成功 ${res.created.length} 人，跳过 ${res.skipped.length} 人。请立即下载初始密码 CSV。`,
        `Batch created ${res.created.length} members (${res.skipped.length} skipped). Download credentials CSV now.`,
      );
    });
  }

  async function loadStandaloneLeases(claimId: string) {
    setStandaloneClaimId(claimId);
    setStandaloneSourceLeaseId('');
    setStandalonePeers([]);
    if (!claimId || !selectedTeamId) {
      setStandaloneLeases([]);
      return;
    }
    try {
      setStandaloneLeases(await api.officialTeamClaimLeases(selectedTeamId, claimId));
    } catch {
      setStandaloneLeases([]);
    }
  }

  if (isTeamEmployee) {
    return (
      <div className="np-host">
        <div className="np-host-block">
          <h2>{L('员工工作账号', 'Team Employee Account')}</h2>
          <p>{L(
            `你当前登录的是团队成员账号（${user.officialTeamName ?? user.teamName ?? '团队成员'}）。员工账号请在 NoonPing App 或工作台中使用分配给你的号码；仅团队老板账号可访问官方团队管理控制台。`,
            `You are signed in as a team member (${user.officialTeamName ?? user.teamName ?? 'Team'}). Use NoonPing App or the Workspace for your assigned numbers; only the team owner can access the Team Admin Console.`,
          )}</p>
        </div>
      </div>
    );
  }

  const currentSourceLease = reassignItem?.assignment
    ? claimLeases.find(l => l.leaseId === reassignItem.assignment!.leaseId)
    : null;
  const standaloneTargetLease = standaloneLeases.find(l => l.status === 'ACTIVE');
  const standaloneSourceLease = standaloneLeases.find(l => l.leaseId === standaloneSourceLeaseId);

  return (
    <div className="np-host">
      {/* Top Bar */}
      <div className="np-team-topbar">
        <div className="np-team-topbar__left">
          <span>{L('老板账号', 'Owner')} <strong>{user.email}</strong></span>
          {teams.length > 0 && (
            <select
              className="np-team-select"
              aria-label={L('选择官方团队', 'Select official team')}
              value={selectedTeamId ?? ''}
              onChange={e => { setSelectedTeamId(e.target.value); setSelectedClaimIds([]); setSelectedBatchId(null); }}
            >
              {teams.map(t => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.status === 'SUSPENDED' ? L('已冻结', 'Frozen') : L('正常', 'Active')})
                </option>
              ))}
            </select>
          )}
          <button type="button" className="np-host-secondary np-host-btn-sm" onClick={() => setShowCreateTeam(v => !v)}>
            {showCreateTeam ? L('收起', 'Cancel') : L('+ 新建团队', '+ New Team')}
          </button>
        </div>

        {activeTeam && (
          <div className="np-team-row">
            <span className="np-team-id-pill" title={L('在 USIMBox 发起团队托管/批量入云时粘贴此 Team ID', 'Paste this Team ID in USIMBox single or batch hosting')}>
              Team ID: {activeTeam.id}
            </span>
            <button type="button" className="np-host-secondary np-host-btn-sm" onClick={() => void handleCopyTeamId()}>
              {copiedId ? L('已复制 ID', 'Copied') : L('复制 Team ID', 'Copy ID')}
            </button>
            <select
              className="np-team-select"
              aria-label={L('团队 AI 策略', 'Team AI policy')}
              disabled={!!busy}
              value={overviewQuery.data?.aiPolicy ?? activeTeam.aiPolicy ?? 'DISABLED'}
              onChange={e => {
                const nextPolicy = e.target.value as 'DISABLED' | 'COPILOT_ONLY' | 'COPILOT_AND_AUTOPILOT';
                void runAction('ai-policy', async () => {
                  await api.updateOfficialTeam(activeTeam.id, { aiPolicy: nextPolicy });
                  return nextPolicy === 'DISABLED'
                    ? L('已关闭团队 AI 策略并清理团队所有线路的 AI 缓存与上下文。', 'Team AI disabled and all cached AI contexts purged.')
                    : L(`团队 AI 策略已更新为 ${nextPolicy}（员工仍需个人显式同意并受额度约束）。`, `Team AI policy updated to ${nextPolicy}.`);
                });
              }}
            >
              <option value="DISABLED">{L('AI 策略：默认关闭', 'AI Policy: Disabled (Default)')}</option>
              <option value="COPILOT_ONLY">{L('AI 策略：仅允许辅助起草', 'AI Policy: Copilot Only')}</option>
              <option value="COPILOT_AND_AUTOPILOT">{L('AI 策略：允许辅助与自动跟进', 'AI Policy: Copilot + Autopilot')}</option>
            </select>
            <button
              type="button"
              className={`np-host-btn-sm ${activeTeam.status === 'ACTIVE' ? 'np-team-danger' : ''}`}
              disabled={!!busy}
              onClick={() => {
                const freezing = activeTeam.status === 'ACTIVE';
                setConfirmDialog({
                  title: freezing ? L('确认紧急冻结团队？', 'Confirm emergency team freeze?') : L('确认解冻该团队？', 'Confirm unfreezing this team?'),
                  body: freezing
                    ? L('冻结团队将立即踢出所有员工会话、暂停群发与待发消息、关闭 AI 自动跟进并触发 SIP 吊销，但不会删除已付托管周期。', 'Freezing immediately kicks all employee sessions, pauses batch jobs, fails pending outbound, disables autopilot, and triggers SIP revocation without deleting paid claims.')
                    : L('解冻后将恢复员工登录与正常通信权限。', 'Unfreezing restores employee sign-in and normal messaging access.'),
                  confirmLabel: freezing ? L('确认冻结团队', 'Freeze Team') : L('确认解冻团队', 'Unfreeze Team'),
                  danger: freezing,
                  onConfirm: () => {
                    void runAction('freeze', async () => {
                      if (freezing) {
                        await api.freezeOfficialTeam(activeTeam.id, 'Owner requested team freeze');
                        return L('团队已冻结：员工会话已踢出，外发/群发/AI 已拦截，已付托管周期完整保留。', 'Team frozen cleanly; paid hosting terms preserved.');
                      }
                      await api.unfreezeOfficialTeam(activeTeam.id, 'Owner requested unfreeze');
                      return L('团队已解冻。', 'Team unfrozen.');
                    });
                  },
                });
              }}
            >
              {activeTeam.status === 'ACTIVE' ? L('紧急冻结团队', 'Freeze Team') : L('解冻团队', 'Unfreeze Team')}
            </button>
          </div>
        )}
      </div>

      {/* Create team inline form */}
      {(showCreateTeam || (!teamsQuery.isPending && teams.length === 0)) && (
        <form className="np-host-block" onSubmit={handleCreateTeam}>
          <h3>{L('创建 NoonPing 官方团队空间', 'Create NoonPing Official Team')}</h3>
          <p className="np-host-note">
            {L('无需注册代理商账号；创建后复制 Team ID 到 USIMBox 即可单卡或批量将美卡 eSIM 托管入团队未分配号池。', 'No agent registration required. Copy your Team ID into USIMBox to host single or batch eSIMs directly into your Team Unassigned Pool.')}
          </p>
          <div className="np-team-row">
            <input
              style={{ maxWidth: 320 }}
              required
              minLength={2}
              maxLength={80}
              placeholder={L('输入团队名称（如：跨境美区客服一组）', 'Team name (e.g., US Support Ops)')}
              value={newTeamName}
              onChange={e => setNewTeamName(e.target.value)}
            />
            <button type="submit" disabled={!!busy || newTeamName.trim().length < 2}>
              {busy === 'create-team' ? L('创建中…', 'Creating…') : L('立即创建', 'Create Team')}
            </button>
          </div>
        </form>
      )}

      {batchLinkExpired && (
        <p role="alert">{L('USIMBox 批量入云链接已过期或无效，请返回 USIMBox 重新发起批量托管。', 'Batch hosting link expired or invalid. Restart from USIMBox.')}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      {activeTeam && (
        <>
          {activeTeam.status === 'SUSPENDED' && (
            <p role="alert">
              {L('该团队当前处于冻结状态（SUSPENDED）：所有员工会话与发信/语音均已阻断，已付托管权益完整保留。解冻后即可恢复分配与通信。', 'This team is currently SUSPENDED: employee sessions and communications are blocked while paid hosting remains intact.')}
            </p>
          )}

          {/* KPI Overview */}
          {overviewQuery.data && (
            <div className="np-team-kpis">
              <div className="np-team-kpi">
                <span className="np-team-kpi__label">{L('钱包可用余额', 'Wallet Balance')}</span>
                <span className="np-team-kpi__val">{usd(overviewQuery.data.walletPoints)}</span>
              </div>
              <div className="np-team-kpi">
                <span className="np-team-kpi__label">{L('团队已交付 / 配额', 'Delivered / Quota')}</span>
                <span className="np-team-kpi__val">{overviewQuery.data.deliveredNumbers} / {overviewQuery.data.maxNumbers}</span>
              </div>
              <div className="np-team-kpi">
                <span className="np-team-kpi__label">{L('未分配号池', 'Unassigned Pool')}</span>
                <span className="np-team-kpi__val">{overviewQuery.data.unassignedNumbers}</span>
              </div>
              <div className="np-team-kpi">
                <span className="np-team-kpi__label">{L('已派发员工', 'Assigned')}</span>
                <span className="np-team-kpi__val">{overviewQuery.data.assignedNumbers}</span>
              </div>
              <div className="np-team-kpi">
                <span className="np-team-kpi__label">{L('待 SIP 吊销交接', 'Pending SIP')}</span>
                <span className="np-team-kpi__val">{overviewQuery.data.pendingHandoffNumbers}</span>
              </div>
              <div className="np-team-kpi">
                <span className="np-team-kpi__label">{L('启用员工 / 上限', 'Active Staff')}</span>
                <span className="np-team-kpi__val">{overviewQuery.data.activeMemberCount} / {overviewQuery.data.maxMembers}</span>
              </div>
            </div>
          )}

          {/* Navigation Tabs */}
          <div className="np-team-tabs" role="tablist">
            <button type="button" data-active={tab === 'pool'} onClick={() => setTab('pool')}>
              {L(`号码池 & 订阅 (${numbers.length})`, `Number Pool (${numbers.length})`)}
            </button>
            <button type="button" data-active={tab === 'members'} onClick={() => setTab('members')}>
              {L(`员工账号 (${members.length})`, `Employees (${members.length})`)}
            </button>
            <button type="button" data-active={tab === 'batches'} onClick={() => setTab('batches')}>
              {L('批量入云', 'Batch Imports')}{batchLink ? ' ●' : ''}
            </button>
            <button type="button" data-active={tab === 'governance'} onClick={() => setTab('governance')}>
              {L('交接授权 & 审计', 'Handovers & Audit')}
            </button>
          </div>

          {/* TAB 1: POOL & SUBSCRIPTIONS */}
          {tab === 'pool' && (
            <div className="np-host">
              <div className="np-team-toolbar">
                <div className="np-team-row">
                  {(['ALL', 'UNASSIGNED', 'ASSIGNED', 'PENDING_SIP_REVOKE'] as PoolFilter[]).map(f => (
                    <button
                      key={f}
                      type="button"
                      className={`np-host-btn-sm ${poolFilter === f ? '' : 'np-host-secondary'}`}
                      onClick={() => setPoolFilter(f)}
                    >
                      {f === 'ALL' ? L('全部', 'All') : poolBadgeLabel(f, L)}
                    </button>
                  ))}
                </div>
                <div className="np-team-row">
                  <select
                    className="np-team-select"
                    value={assignMemberId}
                    onChange={e => setAssignMemberId(e.target.value)}
                  >
                    <option value="">{L('选择目标员工…', 'Select staff…')}</option>
                    {activeMembers.map(m => (
                      <option key={m.userId} value={m.userId}>{m.displayName} ({m.email})</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="np-host-btn-sm"
                    disabled={!!busy || !assignMemberId || selectedClaimIds.length === 0}
                    onClick={() => void runAction('bulk-assign', async () => {
                      const res = await api.assignOfficialTeamNumbers(activeTeam.id, assignMemberId, selectedClaimIds);
                      setSelectedClaimIds([]);
                      return L(`已派发 ${res.processed} 个号码（跳过 ${res.skipped.length} 个），剩余已付周期完整继承且 0 额外收费。`, `Assigned ${res.processed} numbers (${res.skipped.length} skipped) preserving remaining paid duration.`);
                    })}
                  >
                    {L(`批量派号 (${selectedClaimIds.length})`, `Assign (${selectedClaimIds.length})`)}
                  </button>
                  <button
                    type="button"
                    className="np-host-secondary np-host-btn-sm"
                    disabled={!!busy || selectedClaimIds.length === 0}
                    onClick={() => void runAction('bulk-revoke', async () => {
                      const res = await api.revokeOfficialTeamNumbers(activeTeam.id, selectedClaimIds, 'Owner revoked to pool');
                      setSelectedClaimIds([]);
                      return L(`已回收 ${res.processed} 个号码至未分配号池。`, `Revoked ${res.processed} numbers back to unassigned pool.`);
                    })}
                  >
                    {L('回收至号池', 'Revoke to Pool')}
                  </button>
                </div>
              </div>

              {numbersQuery.isPending ? (
                <p role="status">{L('正在读取团队号池…', 'Loading team number pool…')}</p>
              ) : filteredNumbers.length === 0 ? (
                <div className="np-host-block">
                  <p className="np-host-note">{L('当前筛选下暂无团队托管号码。请复制上方 Team ID，前往 USIMBox 订单页选择「官方团队号池」或发起「批量托管到 NoonPing 团队」。', 'No team hosted numbers yet. Copy the Team ID above and start single or batch team hosting from USIMBox.')}</p>
                </div>
              ) : (
                <div className="np-team-table-wrap">
                  <table className="np-team-table">
                    <thead>
                      <tr>
                        <th style={{ width: 32 }}>
                          <input
                            type="checkbox"
                            aria-label={L('全选', 'Select all')}
                            checked={filteredNumbers.length > 0 && filteredNumbers.every(n => selectedClaimIds.includes(n.claim.id))}
                            onChange={e => setSelectedClaimIds(e.target.checked ? filteredNumbers.map(n => n.claim.id) : [])}
                          />
                        </th>
                        <th>{L('号码 / 订单', 'Number / Order')}</th>
                        <th>{L('池状态 / 归属', 'Pool / Assignee')}</th>
                        <th>{L('托管周期 / 原生到期', 'Paid / Native Expiry')}</th>
                        <th>{L('彩信 / SIP 语音附加包', 'MMS / SIP Voice Add-ons')}</th>
                        <th>{L('操作', 'Actions')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredNumbers.map(item => {
                        const c = item.claim;
                        const checked = selectedClaimIds.includes(c.id);
                        return (
                          <tr key={c.id}>
                            <td>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={e => setSelectedClaimIds(prev => e.target.checked ? [...prev, c.id] : prev.filter(x => x !== c.id))}
                              />
                            </td>
                            <td>
                              <strong>{c.phoneNumber ?? L('待写卡分配', 'Pending write')}</strong>
                              <div className="np-host-note"><code>{c.usimboxOrderId}</code> {c.planLabel ? `· ${c.planLabel}` : ''}</div>
                            </td>
                            <td>
                              <span className={`np-host-badge ${item.poolState === 'ASSIGNED' ? 'np-host-badge--ok' : item.poolState === 'PENDING_SIP_REVOKE' ? 'np-host-badge--warn' : 'np-host-badge--muted'}`}>
                                {poolBadgeLabel(item.poolState, L)}
                              </span>
                              {item.assignment && (
                                <div className="np-host-note">
                                  {item.assignment.memberDisplayName} ({item.assignment.memberEmail})
                                </div>
                              )}
                              {item.pendingReassignment && (
                                <div className="np-host-note">
                                  {L(`待交接给 ${item.pendingReassignment.toMemberDisplayName}`, `Pending handoff to ${item.pendingReassignment.toMemberDisplayName}`)}
                                </div>
                              )}
                            </td>
                            <td>
                              <div>{L('云托管至', 'Hosted')}: {ts(c.paidUntil)}</div>
                              <div className="np-host-note">{L('原生至', 'Native')}: {ts(c.nativePlanExpiresAt)}</div>
                            </td>
                            <td>
                              <div className="np-team-row">
                                <span className={`np-host-badge ${c.mmsActive ? 'np-host-badge--ok' : c.mmsPurchased ? 'np-host-badge--warn' : 'np-host-badge--muted'}`}>
                                  MMS: {c.mmsActive ? L('运行中', 'Active') : c.mmsPurchased ? L('已暂停', 'Paused') : L('未开通', 'Off')}
                                </span>
                                {c.status === 'DELIVERED' && c.mmsAddonQuotePoints !== null && c.paidUntil && (
                                  <button
                                    type="button"
                                    className="np-host-secondary np-host-btn-sm"
                                    disabled={!!busy}
                                    onClick={() => void runAction(`mms-${c.id}`, async () => {
                                      await api.usimboxClaimBuyAddon(c.id, 'MMS', c.mmsAddonQuotePoints!, c.paidUntil!);
                                      return L('已为该团队号码开通彩信 MMS。', 'MMS add-on activated.');
                                    })}
                                  >
                                    {L(`+彩信 ${usd(c.mmsAddonQuotePoints)}`, `+MMS ${usd(c.mmsAddonQuotePoints)}`)}
                                  </button>
                                )}
                              </div>
                              <div className="np-team-row" style={{ marginTop: 6 }}>
                                <span className={`np-host-badge ${c.voiceActive ? 'np-host-badge--ok' : c.voicePurchased ? 'np-host-badge--warn' : 'np-host-badge--muted'}`}>
                                  SIP: {c.voiceActive ? L('运行中', 'Active') : c.voicePurchased ? L('已暂停', 'Paused') : L('未开通', 'Off')}
                                </span>
                                {c.status === 'DELIVERED' && c.voiceAddonQuotePoints !== null && c.paidUntil && (
                                  <button
                                    type="button"
                                    className="np-host-secondary np-host-btn-sm"
                                    disabled={!!busy}
                                    onClick={() => void runAction(`voice-${c.id}`, async () => {
                                      await api.usimboxClaimBuyAddon(c.id, 'VOICE', c.voiceAddonQuotePoints!, c.paidUntil!);
                                      return L('已为该团队号码独立开通 SIP 语音。', 'SIP Voice add-on activated.');
                                    })}
                                  >
                                    {L(`+语音 ${usd(c.voiceAddonQuotePoints)}`, `+Voice ${usd(c.voiceAddonQuotePoints)}`)}
                                  </button>
                                )}
                              </div>
                            </td>
                            <td>
                              <div className="np-team-row">
                                {item.poolState === 'ASSIGNED' && (
                                  <button type="button" className="np-host-btn-sm" disabled={!!busy} onClick={() => void openReassignModal(item)}>
                                    {L('A→B 换人', 'Reassign')}
                                  </button>
                                )}
                                {item.pendingReassignment && (
                                  <button
                                    type="button"
                                    className="np-host-btn-sm"
                                    disabled={!!busy}
                                    onClick={() => void runAction(`complete-${item.pendingReassignment!.id}`, async () => {
                                      const res = await api.completeOfficialTeamReassignment(activeTeam.id, item.pendingReassignment!.id);
                                      return res.status === 'COMPLETED'
                                        ? L('SIP 吊销已确认，新员工租约已生效。', 'SIP revocation confirmed and new employee lease opened.')
                                        : L('SIP 吊销尚未完成，请稍后重试。', 'SIP revocation still pending; retry shortly.');
                                    })}
                                  >
                                    {L('重试 SIP 确认', 'Retry SIP Gate')}
                                  </button>
                                )}
                                {c.status === 'DELIVERED' && c.paidUntil && c.pricePoints !== null && !c.maxPrepaidReached && !c.disputeFrozen && c.revocationStatus !== 'PENDING_NOTICE' && (
                                  <button type="button" className="np-host-secondary np-host-btn-sm" disabled={!!busy} onClick={() => openRenewModal(c)}>
                                    {L('续费 30天', 'Renew 30d')}
                                  </button>
                                )}
                                {c.status === 'DELIVERED' && (
                                  <button
                                    type="button"
                                    className="np-host-secondary np-host-btn-sm"
                                    disabled={!!busy}
                                    onClick={() => void runAction(`sync-${c.id}`, async () => {
                                      await api.usimboxClaimRefresh(c.id);
                                      return L('已同步 USIMBox 最新原生状态。', 'Synced latest status from USIMBox.');
                                    })}
                                  >
                                    {L('同步', 'Sync')}
                                  </button>
                                )}
                                {(c.status === 'DELIVERED' || c.status === 'RELEASE_REQUESTED') && !c.disputeFrozen && (
                                  <button
                                    type="button"
                                    className="np-host-secondary np-host-btn-sm np-team-danger"
                                    disabled={!!busy}
                                    onClick={() => {
                                      setConfirmDialog({
                                        title: L('确认退托管？', 'Confirm releasing hosting?'),
                                        body: L('将立即终止当前员工租约、撤销交接授权、吊销 SIP 并释放云槽。释放后原激活码无法复用，需原购买账号在 USIMBox 换发。', 'This immediately terminates any active employee lease, revokes handover grants, revokes SIP, and frees the cloud slot. The original buyer must reissue in USIMBox before reuse.'),
                                        confirmLabel: L('确认退托管', 'Release Hosting'),
                                        danger: true,
                                        onConfirm: () => {
                                          void runAction(`release-${c.id}`, async () => {
                                            await api.usimboxClaimRelease(c.id);
                                            return L('已发起退托管释放流程。', 'Release requested.');
                                          });
                                        },
                                      });
                                    }}
                                  >
                                    {L('退托管', 'Release')}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: MEMBERS */}
          {tab === 'members' && (
            <div className="np-host">
              <div className="np-team-grid-2">
                <form className="np-host-block" onSubmit={handleCreateMember}>
                  <h3>{L('新增单个员工账号', 'Create Employee Account')}</h3>
                  <label>
                    {L('登录工号 / 邮箱', 'Login ID / Email')}
                    <input required minLength={3} value={mLogin} onChange={e => setMLogin(e.target.value)} placeholder="ops-01@company.local" />
                  </label>
                  <label>
                    {L('员工姓名', 'Display Name')}
                    <input required value={mName} onChange={e => setMName(e.target.value)} placeholder={L('张三', 'Alice')} />
                  </label>
                  <label>
                    {L('初始密码（至少 8 位）', 'Initial Password (min 8 chars)')}
                    <input type="password" required minLength={8} value={mPwd} onChange={e => setMPwd(e.target.value)} />
                  </label>
                  <label>
                    {L('备注标签（可选）', 'Label (optional)')}
                    <input value={mLabel} onChange={e => setMLabel(e.target.value)} placeholder={L('客服组', 'Support')} />
                  </label>
                  <button type="submit" disabled={!!busy}>{L('创建员工', 'Create Employee')}</button>
                </form>

                <form className="np-host-block" onSubmit={handleBatchCreateMembers}>
                  <h3>{L('批量创建员工账号（最多 50 人）', 'Batch Create Employees (max 50)')}</h3>
                  <p className="np-host-note">{L('每行格式：登录工号,姓名,标签(可选)。系统自动生成高强度随机初始密码并支持一键导出 CSV。', 'One per line: loginId,displayName,label(optional). Random strong passwords are generated for one-click CSV export.')}</p>
                  <textarea
                    className="np-team-textarea"
                    value={batchMemberText}
                    onChange={e => setBatchMemberText(e.target.value)}
                    placeholder={'staff01@team.local,Alice,US-West\nstaff02@team.local,Bob,US-East'}
                  />
                  <div className="np-team-row">
                    <button type="submit" disabled={!!busy || !batchMemberText.trim()}>{L('批量生成账号', 'Batch Create')}</button>
                    {lastBatchCreated.length > 0 && (
                      <button
                        type="button"
                        className="np-host-secondary"
                        onClick={() => downloadCsv(
                          `noonping-team-staff-${activeTeam.id.slice(0, 8)}.csv`,
                          [['loginId', 'displayName', 'password', 'label'], ...lastBatchCreated.map(r => [r.email, r.displayName, r.password, r.label ?? ''])],
                        )}
                      >
                        {L(`导出刚创建的 ${lastBatchCreated.length} 份凭证 CSV`, `Export ${lastBatchCreated.length} credentials CSV`)}
                      </button>
                    )}
                  </div>
                </form>
              </div>

              <div className="np-team-toolbar">
                <label className="np-host-consent">
                  <input type="checkbox" checked={revokeOnDisable} onChange={e => setRevokeOnDisable(e.target.checked)} />
                  <span>{L('禁用员工时同时将其名下号码回收至团队未分配号池', 'Automatically revoke assigned numbers back to pool when disabling a member')}</span>
                </label>
              </div>

              <div className="np-team-table-wrap">
                <table className="np-team-table">
                  <thead>
                    <tr>
                      <th>{L('员工 / 工号', 'Member / Login')}</th>
                      <th>{L('标签', 'Label')}</th>
                      <th>{L('状态', 'Status')}</th>
                      <th>{L('在持号码 / 今日外发', 'Lines / Outbound')}</th>
                      <th>{L('操作', 'Actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {members.map(m => (
                      <tr key={m.userId}>
                        <td>
                          <strong>{m.displayName}</strong> <span className="np-host-note">{m.publicNo}</span>
                          <div className="np-host-note"><code>{m.email}</code></div>
                        </td>
                        <td>{m.label ?? '—'}</td>
                        <td>
                          <span className={`np-host-badge ${m.status === 'ACTIVE' ? 'np-host-badge--ok' : 'np-host-badge--warn'}`}>
                            {m.status === 'ACTIVE' ? L('启用中', 'Active') : L('已禁用', 'Disabled')}
                          </span>
                        </td>
                        <td>{m.assignedCount} / {m.outboundToday}</td>
                        <td>
                          <div className="np-team-row">
                            <button
                              type="button"
                              className={`np-host-secondary np-host-btn-sm ${m.status === 'ACTIVE' ? 'np-team-danger' : ''}`}
                              disabled={!!busy}
                              onClick={() => void runAction(`member-toggle-${m.userId}`, async () => {
                                const next = m.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
                                await api.updateOfficialTeamMember(activeTeam.id, m.userId, {
                                  status: next,
                                  ...(next === 'DISABLED' ? { revokeNumbers: revokeOnDisable } : {}),
                                });
                                return next === 'DISABLED'
                                  ? L(`已禁用 ${m.displayName} 并立即踢出在线会话。`, `Disabled ${m.displayName} and killed active sessions.`)
                                  : L(`已重新启用 ${m.displayName}。`, `Re-enabled ${m.displayName}.`);
                              })}
                            >
                              {m.status === 'ACTIVE' ? L('禁用', 'Disable') : L('启用', 'Enable')}
                            </button>
                            {resetPwdMemberId === m.userId ? (
                              <>
                                <input
                                  type="password"
                                  style={{ width: 140, minHeight: 34 }}
                                  placeholder={L('新密码 ≥8位', 'New pwd ≥8')}
                                  value={resetPwdValue}
                                  onChange={e => setResetPwdValue(e.target.value)}
                                />
                                <button
                                  type="button"
                                  className="np-host-btn-sm"
                                  disabled={!!busy || resetPwdValue.length < 8}
                                  onClick={() => void runAction(`pwd-${m.userId}`, async () => {
                                    await api.updateOfficialTeamMember(activeTeam.id, m.userId, { password: resetPwdValue });
                                    setResetPwdMemberId(null);
                                    setResetPwdValue('');
                                    return L('密码已重置并强制该员工重新登录。', 'Password reset and employee sessions revoked.');
                                  })}
                                >
                                  {L('保存', 'Save')}
                                </button>
                                <button type="button" className="np-host-secondary np-host-btn-sm" onClick={() => { setResetPwdMemberId(null); setResetPwdValue(''); }}>
                                  {L('取消', 'Cancel')}
                                </button>
                              </>
                            ) : (
                              <button type="button" className="np-host-secondary np-host-btn-sm" onClick={() => { setResetPwdMemberId(m.userId); setResetPwdValue(''); }}>
                                {L('重置密码', 'Reset Pwd')}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {members.length === 0 && (
                      <tr><td colSpan={5} className="np-host-note">{L('暂无员工账号，请在上方单个或批量创建。', 'No employees yet. Create one above.')}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: BATCH IMPORTS */}
          {tab === 'batches' && (
            <div className="np-host">
              {batchLink && (
                <BatchImportFlow
                  api={api}
                  teamId={activeTeam.id}
                  userEmail={user.email}
                  batchLink={batchLink}
                  usd={usd}
                  L={L}
                  onDone={(detail, isExp) => {
                    finishBatchLink(isExp);
                    if (detail) {
                      setSelectedBatchId(detail.id);
                      setNotice(L(`批量入云已提交（共 ${detail.totalRequested} 张），正在逐张写卡并独立结算。`, `Batch submitted (${detail.totalRequested} cards); cards settle independently.`));
                      void refreshAll();
                    }
                  }}
                />
              )}

              <div className="np-host-block">
                <div className="np-host-addon__head">
                  <h3>{L('批量入云批次记录', 'Batch Cloud Import History')}</h3>
                  <button type="button" className="np-host-secondary np-host-btn-sm" onClick={() => void refreshAll()}>
                    {L('刷新状态', 'Refresh')}
                  </button>
                </div>
                <div className="np-team-table-wrap">
                  <table className="np-team-table">
                    <thead>
                      <tr>
                        <th>{L('USIMBox 批次号', 'USIMBox Batch')}</th>
                        <th>{L('状态', 'Status')}</th>
                        <th>{L('已交付 / 处理中 / 核对 / 需换发 / 失败', 'Deliv / Proc / Recon / Reissue / Fail')}</th>
                        <th>{L('已实扣结算', 'Settled')}</th>
                        <th>{L('时间', 'Created')}</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {(batchesQuery.data ?? []).map(b => (
                        <tr key={b.id}>
                          <td><code>{b.usimboxBatchId}</code></td>
                          <td>
                            <span className={`np-host-badge ${b.status === 'COMPLETED' ? 'np-host-badge--ok' : b.status === 'FAILED' ? 'np-host-badge--warn' : 'np-host-badge--muted'}`}>
                              {b.status}
                            </span>
                          </td>
                          <td>
                            {b.counts.delivered} / {b.counts.processing} / {b.counts.reconciling} / {b.counts.reissueRequired} / {b.counts.failed}
                          </td>
                          <td>{usd(b.settledPoints)}</td>
                          <td>{ts(b.createdAt)}</td>
                          <td>
                            <button type="button" className="np-host-secondary np-host-btn-sm" onClick={() => setSelectedBatchId(b.id)}>
                              {L('查看明细', 'Inspect')}
                            </button>
                          </td>
                        </tr>
                      ))}
                      {(batchesQuery.data?.length ?? 0) === 0 && (
                        <tr><td colSpan={6} className="np-host-note">{L('暂无批量导入记录。复制上方 Team ID 到 USIMBox 点击「批量托管到 NoonPing 团队」即可发起。', 'No batch imports yet. Start a batch from USIMBox using your Team ID.')}</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {batchDetailQuery.data && (
                <div className="np-host-block">
                  <div className="np-host-addon__head">
                    <h3>{L(`批次明细 · ${batchDetailQuery.data.usimboxBatchId}`, `Batch Detail · ${batchDetailQuery.data.usimboxBatchId}`)}</h3>
                    <div className="np-team-row">
                      <select className="np-team-select" value={batchAssignMemberId} onChange={e => setBatchAssignMemberId(e.target.value)}>
                        <option value="">{L('一键派发给员工…', 'Assign delivered to…')}</option>
                        {activeMembers.map(m => (
                          <option key={m.userId} value={m.userId}>{m.displayName} ({m.email})</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="np-host-btn-sm"
                        disabled={!!busy || !batchAssignMemberId || !batchDetailQuery.data.items.some(it => it.status === 'DELIVERED')}
                        onClick={() => void runAction('batch-assign', async () => {
                          const deliveredIds = batchDetailQuery.data!.items.filter(it => it.status === 'DELIVERED').map(it => it.id);
                          if (!deliveredIds.length) {
                            return L('当前批次暂无已交付号码可派发。', 'No delivered numbers are available to assign.');
                          }
                          const res = await api.assignOfficialTeamNumbers(activeTeam.id, batchAssignMemberId, deliveredIds);
                          return L(`本批一键派发完成：成功 ${res.processed} 张（跳过 ${res.skipped.length} 张）。`, `Batch assigned ${res.processed} delivered numbers (${res.skipped.length} skipped).`);
                        })}
                      >
                        {L('一键派发已交付号码', 'Assign Delivered')}
                      </button>
                    </div>
                  </div>
                  <div className="np-team-table-wrap">
                    <table className="np-team-table">
                      <thead>
                        <tr>
                          <th>{L('USIMBox 订单', 'Order')}</th>
                          <th>{L('号码', 'Phone')}</th>
                          <th>{L('状态', 'Status')}</th>
                          <th>{L('说明', 'Detail')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {batchDetailQuery.data.items.map(it => (
                          <tr key={it.id}>
                            <td><code>{it.usimboxOrderId}</code></td>
                            <td>{it.phoneNumber ?? '—'}</td>
                            <td>
                              <span className={`np-host-badge ${it.status === 'DELIVERED' ? 'np-host-badge--ok' : it.status === 'FAILED' ? 'np-host-badge--warn' : 'np-host-badge--muted'}`}>
                                {it.status}
                              </span>
                            </td>
                            <td className="np-host-note">
                              {it.status === 'DELIVERED'
                                ? L('已交付入未分配号池并实扣', 'Delivered to pool & captured')
                                : it.status === 'FAILED' && it.lpaConsumed === false
                                  ? L('明确失败，LPA 未消耗且预冻结余额已退回', 'Failed cleanly; LPA unused & reserve refunded')
                                  : it.failureMessage ?? it.failureCode ?? L('处理中…', 'Processing…')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: HANDOVERS & AUDIT */}
          {tab === 'governance' && (
            <div className="np-host">
              {/* Standalone Handover Grant Creator */}
              <form
                className="np-host-block"
                onSubmit={e => {
                  e.preventDefault();
                  if (!standaloneClaimId || !standaloneSourceLeaseId || !standaloneTargetLease || standaloneReason.trim().length < 3) return;
                  void runAction('create-handover', async () => {
                    await api.createOfficialTeamHandover(activeTeam.id, {
                      claimId: standaloneClaimId,
                      sourceLeaseId: standaloneSourceLeaseId,
                      targetLeaseId: standaloneTargetLease.leaseId,
                      scopeFrom: standaloneSourceLease?.startedAt ?? new Date(Date.now() - 30 * 86_400_000).toISOString(),
                      scopeTo: standaloneSourceLease?.endedAt ?? new Date().toISOString(),
                      ...(standalonePeers.length > 0 ? { allowedPeers: standalonePeers } : {}),
                      expiresInDays: standaloneDays,
                      reason: standaloneReason.trim(),
                    });
                    setStandaloneReason('');
                    setStandalonePeers([]);
                    return L('已创建只读业务交接授权（自动排除全部验证码/敏感鉴权短信）。', 'Read-only handover grant created (OTP/auth messages excluded automatically).');
                  });
                }}
              >
                <h3>{L('按需补建只读业务交接授权', 'Grant Read-Only Business Handover')}</h3>
                <p className="np-host-note">
                  {L('隐私最小化原则：老板端仅可见普通美国业务联系人号码及统计，绝不展示员工历史消息正文；员工读取时系统强制剔除所有 OTP/验证码、密码重置与短码通知并记录只读审计。', 'Privacy-minimal: owners only see regular US E.164 business peer metadata (never message bodies). All OTP/auth/short-code messages are excluded and reads are audited.')}
                </p>
                <div className="np-team-row">
                  <select className="np-team-select" value={standaloneClaimId} onChange={e => void loadStandaloneLeases(e.target.value)}>
                    <option value="">{L('选择已有换人记录的号码…', 'Select reassigned line…')}</option>
                    {numbers.filter(n => n.assignment && n.priorLeaseCount > 0).map(n => (
                      <option key={n.claim.id} value={n.claim.id}>
                        {n.claim.phoneNumber} ({L('现任', 'Current')}: {n.assignment!.memberDisplayName})
                      </option>
                    ))}
                  </select>
                  {standaloneLeases.length > 0 && (
                    <select className="np-team-select" value={standaloneSourceLeaseId} onChange={e => { setStandaloneSourceLeaseId(e.target.value); setStandalonePeers([]); }}>
                      <option value="">{L('选择前任租期…', 'Select prior lease…')}</option>
                      {standaloneLeases.filter(l => l.leaseId !== standaloneTargetLease?.leaseId).map(l => (
                        <option key={l.leaseId} value={l.leaseId}>
                          {l.displayName} ({ts(l.startedAt)} ~ {ts(l.endedAt)})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                {standaloneSourceLease && (
                  <div className="np-team-peer-list">
                    <span className="np-host-note">{L('勾选限定业务联系人（不勾选则授权该租期全部非敏感业务对话）：', 'Select specific business peers (leave unchecked for all non-sensitive E.164 peers):')}</span>
                    {standaloneSourceLease.businessPeers.length === 0 ? (
                      <span className="np-host-note">{L('该前任租期暂无普通美国联系人往来。', 'No regular US business peers recorded in this lease.')}</span>
                    ) : standaloneSourceLease.businessPeers.map(p => (
                      <label key={p.peer} className="np-host-consent">
                        <input
                          type="checkbox"
                          checked={standalonePeers.includes(p.peer)}
                          onChange={e => setStandalonePeers(prev => e.target.checked ? [...prev, p.peer] : prev.filter(x => x !== p.peer))}
                        />
                        <span><code>{p.peer}</code> · {L(`${p.messageCount} 条`, `${p.messageCount} msgs`)} · {ts(p.lastAt)}</span>
                      </label>
                    ))}
                  </div>
                )}
                <div className="np-team-row">
                  <input
                    style={{ maxWidth: 110 }}
                    type="number"
                    min={1}
                    max={90}
                    value={standaloneDays}
                    onChange={e => setStandaloneDays(Math.max(1, Math.min(90, Number(e.target.value) || 14)))}
                  />
                  <span className="np-host-note">{L('天有效', 'days')}</span>
                  <input
                    style={{ flex: 1, minWidth: 220 }}
                    placeholder={L('填写授权原因（至少 3 字，写入审计日志）', 'Reason for audit log (min 3 chars)')}
                    value={standaloneReason}
                    onChange={e => setStandaloneReason(e.target.value)}
                  />
                  <button type="submit" disabled={!!busy || !standaloneSourceLeaseId || !standaloneTargetLease || standaloneReason.trim().length < 3}>
                    {L('创建授权', 'Grant')}
                  </button>
                </div>
              </form>

              {/* Handover Grants Table */}
              <div className="np-host-block">
                <h3>{L('业务聊天交接授权列表', 'Business Handover Grants')}</h3>
                <div className="np-team-table-wrap">
                  <table className="np-team-table">
                    <thead>
                      <tr>
                        <th>{L('号码', 'Number')}</th>
                        <th>{L('前任 → 现任', 'Source → Target')}</th>
                        <th>{L('范围 / 联系人', 'Scope / Peers')}</th>
                        <th>{L('有效期 / 状态', 'Expiry / State')}</th>
                        <th>{L('操作', 'Action')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(handoversQuery.data ?? []).map(g => (
                        <tr key={g.id}>
                          <td><strong>{g.phoneNumber ?? '—'}</strong></td>
                          <td>{g.sourceDisplayName} → {g.targetDisplayName}</td>
                          <td>
                            <div className="np-host-note">{ts(g.scopeFrom)} ~ {ts(g.scopeTo)}</div>
                            <div className="np-host-note">
                              {g.allowedPeers?.length ? g.allowedPeers.join(', ') : L('全部非敏感业务联系人', 'All non-sensitive business peers')}
                            </div>
                            <div className="np-host-note">{L('原因', 'Reason')}: {g.reason}</div>
                          </td>
                          <td>
                            <span className={`np-host-badge ${g.active ? 'np-host-badge--ok' : 'np-host-badge--muted'}`}>
                              {g.revokedAt ? L('已撤销', 'Revoked') : g.active ? L('生效中', 'Active') : L('已过期', 'Expired')}
                            </span>
                            <div className="np-host-note">{ts(g.expiresAt)}</div>
                          </td>
                          <td>
                            {g.active && (
                              <button
                                type="button"
                                className="np-host-secondary np-host-btn-sm np-team-danger"
                                disabled={!!busy}
                                onClick={() => void runAction(`revoke-h-${g.id}`, async () => {
                                  await api.revokeOfficialTeamHandover(activeTeam.id, g.id, 'Owner revoked from console');
                                  return L('交接授权已立即撤销。', 'Handover grant revoked immediately.');
                                })}
                              >
                                {L('立即撤销', 'Revoke')}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {(handoversQuery.data?.length ?? 0) === 0 && (
                        <tr><td colSpan={5} className="np-host-note">{L('暂无交接授权记录。默认换人完全隔离历史消息。', 'No handover grants. Reassigned lines stay fully isolated by default.')}</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Append-only Audit Log */}
              <div className="np-host-block">
                <h3>{L('团队治理审计日志（仅追加，绝不记录消息正文）', 'Append-Only Governance Audit Log')}</h3>
                <div className="np-team-table-wrap">
                  <table className="np-team-table">
                    <thead>
                      <tr>
                        <th>{L('时间', 'Time')}</th>
                        <th>{L('操作人', 'Actor')}</th>
                        <th>{L('事件', 'Action')}</th>
                        <th>{L('对象 / 备注', 'Target / Note')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(auditQuery.data ?? []).map(a => (
                        <tr key={a.id}>
                          <td>{ts(a.createdAt)}</td>
                          <td>{a.actorName ?? L('系统', 'System')}</td>
                          <td><code>{a.action}</code></td>
                          <td className="np-host-note">{a.targetType}{a.reason ? ` · ${a.reason}` : ''}</td>
                        </tr>
                      ))}
                      {(auditQuery.data?.length ?? 0) === 0 && (
                        <tr><td colSpan={4} className="np-host-note">{L('暂无审计记录。', 'No audit entries yet.')}</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* MODAL: Reassign A -> B */}
      {reassignItem && activeTeam && (
        <div className="np-team-modal-backdrop" role="dialog" aria-modal="true">
          <form className="np-team-modal" onSubmit={submitReassign}>
            <h3>{L(`员工换人交接 · ${reassignItem.claim.phoneNumber}`, `Reassign Line · ${reassignItem.claim.phoneNumber}`)}</h3>
            <p className="np-host-note">
              {L(
                `当前持有人：${reassignItem.assignment?.memberDisplayName}。换人时系统将先回收前任租约、终止待发/群发/AI 并确认 SIP 吊销，再为新员工开启全新独立租约；默认完全隔离历史短信。`,
                `Current holder: ${reassignItem.assignment?.memberDisplayName}. Reassignment locks down the prior lease, confirms SIP revocation, and opens a fresh isolated lease for the new employee.`,
              )}
            </p>
            <label>
              {L('接任员工', 'New Employee')}
              <select className="np-team-select" required value={reassignToMemberId} onChange={e => setReassignToMemberId(e.target.value)}>
                <option value="">{L('选择接任员工…', 'Select target employee…')}</option>
                {activeMembers.filter(m => m.userId !== reassignItem.assignment?.memberUserId).map(m => (
                  <option key={m.userId} value={m.userId}>{m.displayName} ({m.email})</option>
                ))}
              </select>
            </label>
            <label>
              {L('换人原因（可选）', 'Reason (optional)')}
              <input value={reassignReason} onChange={e => setReassignReason(e.target.value)} placeholder={L('员工岗位调动/离职交接', 'Role transition')} />
            </label>

            <label className="np-host-consent">
              <input type="checkbox" checked={handoverEnabled} onChange={e => setHandoverEnabled(e.target.checked)} />
              <span>{L('同时授权新员工只读查看指定业务聊天记录（自动剔除全部 OTP/验证码与敏感鉴权短信，绝不暴露给老板）', 'Also grant read-only business chat handover (excludes all OTP/auth messages; never visible to owner)')}</span>
            </label>

            {handoverEnabled && (
              <div className="np-host-renew-box">
                <div className="np-team-grid-2">
                  <label>
                    {L('交接起始时间', 'Scope From')}
                    <input type="datetime-local" value={handoverFrom} onChange={e => setHandoverFrom(e.target.value)} />
                  </label>
                  <label>
                    {L('交接截止时间', 'Scope To')}
                    <input type="datetime-local" value={handoverTo} onChange={e => setHandoverTo(e.target.value)} />
                  </label>
                </div>
                <div className="np-team-peer-list">
                  <span className="np-host-note">
                    {loadingLeases
                      ? L('正在加载业务联系人元数据（不含消息正文）…', 'Loading business peer metadata…')
                      : L('可选限定普通美国业务联系人（不勾选则覆盖时间窗内全部非敏感业务往来）：', 'Optional business E.164 peer filter (leave empty for all non-sensitive business peers):')}
                  </span>
                  {(currentSourceLease?.businessPeers ?? []).map(p => (
                    <label key={p.peer} className="np-host-consent">
                      <input
                        type="checkbox"
                        checked={handoverPeers.includes(p.peer)}
                        onChange={e => setHandoverPeers(prev => e.target.checked ? [...prev, p.peer] : prev.filter(x => x !== p.peer))}
                      />
                      <span><code>{p.peer}</code> · {L(`${p.messageCount} 条`, `${p.messageCount} msgs`)} · {ts(p.lastAt)}</span>
                    </label>
                  ))}
                </div>
                <div className="np-team-row">
                  <label style={{ width: 120 }}>
                    {L('授权天数 (1-90)', 'Valid days')}
                    <input type="number" min={1} max={90} value={handoverDays} onChange={e => setHandoverDays(Math.max(1, Math.min(90, Number(e.target.value) || 14)))} />
                  </label>
                  <label style={{ flex: 1 }}>
                    {L('授权原因（审计留痕）', 'Audit reason')}
                    <input required={handoverEnabled} minLength={3} value={handoverReason} onChange={e => setHandoverReason(e.target.value)} placeholder={L('老客户跟进交接', 'Client handover')} />
                  </label>
                </div>
              </div>
            )}

            <div className="np-team-row">
              <button type="submit" disabled={!!busy || !reassignToMemberId}>{L('确认执行换人', 'Confirm Reassignment')}</button>
              <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => setReassignItem(null)}>{L('取消', 'Cancel')}</button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Renew Team Hosted Line */}
      {renewTarget && renewTarget.paidUntil && renewTarget.pricePoints !== null && (() => {
        const mmsOk = renewTarget.mmsPricePoints !== null && renewTarget.nativeMmsStatus === 'SUPPORTED' && renewTarget.pcMmsSupported === true;
        const voiceOk = renewTarget.voicePricePoints !== null && renewTarget.nativeVoiceStatus === 'SUPPORTED' && renewTarget.pcVoiceSupported === true;
        const effMms = renewMms && mmsOk;
        const effVoice = renewVoice && voiceOk;
        const total = renewTarget.pricePoints
          + (effMms ? renewTarget.mmsPricePoints! + renewTarget.renewalMmsCatchupPoints : 0)
          + (effVoice ? renewTarget.voicePricePoints! + renewTarget.renewalVoiceCatchupPoints : 0);
        return (
          <div className="np-team-modal-backdrop" role="dialog" aria-modal="true">
            <div className="np-team-modal">
              <h3>{L(`续费团队号码 30 天 · ${renewTarget.phoneNumber}`, `Renew Team Line 30d · ${renewTarget.phoneNumber}`)}</h3>
              <p className="np-host-note">{L('续费成功后，若该号码当前已派发给员工，将自动延长其租期；若在号池中则延长号池有效期。', 'Renewal automatically extends any active assigned employee lease or unassigned pool validity.')}</p>
              <label className="np-host-consent">
                <input type="checkbox" checked disabled />
                <span>{L(`基础双向短信托管 · ${usd(renewTarget.pricePoints)}`, `Base Two-Way SMS · ${usd(renewTarget.pricePoints)}`)}</span>
              </label>
              {renewTarget.mmsPricePoints !== null && (
                <label className="np-host-consent">
                  <input type="checkbox" checked={effMms} disabled={!mmsOk} onChange={e => setRenewMms(e.target.checked)} />
                  <span>{L(`彩信 MMS · +${usd(renewTarget.mmsPricePoints)}`, `MMS · +${usd(renewTarget.mmsPricePoints)}`)} {!mmsOk ? L('（当前线路暂不支持）', '(Unavailable)') : ''}</span>
                </label>
              )}
              {renewTarget.voicePricePoints !== null && (
                <label className="np-host-consent">
                  <input type="checkbox" checked={effVoice} disabled={!voiceOk} onChange={e => setRenewVoice(e.target.checked)} />
                  <span>{L(`SIP 语音通话 · +${usd(renewTarget.voicePricePoints)}`, `SIP Voice · +${usd(renewTarget.voicePricePoints)}`)} {!voiceOk ? L('（当前线路暂不支持）', '(Unavailable)') : ''}</span>
                </label>
              )}
              <div className="np-team-row">
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => void runAction(`renew-${renewTarget.id}`, async () => {
                    await api.usimboxClaimRenew(renewTarget.id, total, renewTarget.paidUntil!, {
                      includeMms: effMms,
                      includeVoice: effVoice,
                    });
                    setRenewTarget(null);
                    return L(`已成功续费 30 天（实扣 ${usd(total)}）。`, `Renewed 30 days (${usd(total)}).`);
                  })}
                >
                  {L(`确认付费续费 · ${usd(total)}`, `Pay & Renew · ${usd(total)}`)}
                </button>
                <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => setRenewTarget(null)}>{L('取消', 'Cancel')}</button>
              </div>
            </div>
          </div>
        );
      })()}
      {/* MODAL: Accessible Action Confirmation */}
      {confirmDialog && (
        <div
          className="np-team-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="np-team-confirm-title"
          onClick={e => { if (e.target === e.currentTarget && !busy) setConfirmDialog(null); }}
        >
          <div className="np-team-modal">
            <h3 id="np-team-confirm-title">{confirmDialog.title}</h3>
            <p className="np-host-note">{confirmDialog.body}</p>
            <div className="np-team-row">
              <button
                type="button"
                className={confirmDialog.danger ? 'np-team-danger' : undefined}
                disabled={!!busy}
                onClick={() => {
                  const action = confirmDialog.onConfirm;
                  setConfirmDialog(null);
                  action();
                }}
              >
                {confirmDialog.confirmLabel}
              </button>
              <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => setConfirmDialog(null)}>
                {L('取消', 'Cancel')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
