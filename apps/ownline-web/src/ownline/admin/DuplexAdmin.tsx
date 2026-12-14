import { useOutboundPages } from '../console/outbound-pages';
import { useEffect, useState } from 'react';
import {
  AlertTriangle, Bot, CheckCheck, Clock3, Layers, LogIn, MessageSquareX, Paperclip, Phone, Power, RefreshCw, RotateCcw,
  Search, Send, ShieldAlert, XCircle,
} from 'lucide-react';
import type { AlertItem, BarRow, Tone } from '../console/kit';
import type {
  DuplexAdminOutbound, DuplexAdminSendGroup, DuplexAdminTierShop, DuplexCapabilityCode,
} from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { Button, ErrorBox, Field, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Bars, Chips, Dot, Empty, Kpi, PageHead, Panel, Pill, SearchField, Segmented, SkeletonRows, useAgo, useQueryParam } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';
import { AdminOfficialPricing } from './AdminOfficialPricing';

/**
 * Duplex-only administrator pages (VITE_SITE=duplex): switches (send/voice/copilot), send log + MMS/retry/cancel,
 * unified tier + official pricing, and SIP/Voice ops modal.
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
  SUBMIT_OUTCOME_UNKNOWN: L('已尝试提交，结果未确认。请到 PinClode 核对', 'Submission was attempted. Confirm the outcome in PinClode'),
  RECIPIENT_OPTED_OUT: L('对端发送 STOP，已在提交前阻止发信', 'The recipient opted out with STOP before submission'),
  SUBMIT_CLAIM_EXPIRED: L('上次提交中断，已用同一编号重试', 'Previous submission was interrupted; retried with the same key'),
  PC_SEND_RESPONSE_UNKNOWN: L('PinClode 没有给出明确结果，会用同一编号重试', 'PinClode gave no clear result; retried with the same key'),
  ADMIN_CANCELLED: L('已被管理员手动取消', 'Cancelled by administrator'),
  NUMBER_UPSTREAM_UNAVAILABLE: L('上游号码已离线或被移除', 'Upstream number is offline or missing'),
  TEAM_SUSPENDED: L('所属团队工作台已暂停，未提交发送', 'Team workspace suspended; not submitted'),
  MEMBER_DISABLED: L('团队成员权限已停用，未提交发送', 'Team member disabled; not submitted'),
};
export const errorLabel = (code: string | null) => code ? ERROR_TEXT[code] ?? code : null;

const MEDIA_TYPE_LABEL: Record<string, string> = {
  image_text: L('图文', 'Image'),
  audio: L('语音', 'Audio'),
  video: L('视频', 'Video'),
};

export function mmsMediaLabel(mediaType: string | null | undefined) {
  if (!mediaType) return null;
  return MEDIA_TYPE_LABEL[mediaType] ?? mediaType;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function messagePreviewText(row: {
  content: string;
  messageKind?: 'SMS' | 'MMS';
  mediaType?: string | null;
  mmsSubject?: string | null;
  attachments?: Array<{ fileName: string; contentType: string; bytes: number }>;
  mediaUrls?: string[];
}) {
  const parts: string[] = [];
  if (row.mmsSubject) parts.push(`[${row.mmsSubject}]`);
  if (row.content.trim()) parts.push(row.content.trim());
  const attCount = row.attachments?.length || row.mediaUrls?.length || 0;
  if (!parts.length && (row.messageKind === 'MMS' || attCount > 0)) {
    const media = mmsMediaLabel(row.mediaType);
    parts.push(attCount > 0
      ? L(`[彩信附件 ×${attCount}${media ? ` · ${media}` : ''}]`, `[MMS ×${attCount}${media ? ` · ${media}` : ''}]`)
      : L('[彩信无正文]', '[MMS without text]'));
  }
  return parts.join(' ') || '—';
}

const TIER: Record<DuplexCapabilityCode, string> = {
  RECEIVE: L('只收短信', 'Receive'),
  SEND: L('收发短信', 'Send & receive'),
  MMS: L('+ 彩信图文', '+ MMS'),
  MMS_VOICE: L('+ 彩信语音', '+ MMS Voice'),
  VOICE: L('+ 语音通话', '+ Voice Call'),
};

// ---------------------------------------------------------------- login (admins sign in with PinClode)
export function DuplexLogin() {
  useTitle(L('登录', 'Sign in'));
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const authError = new URLSearchParams(window.location.search).get('authError');
  const start = async () => {
    setState({ busy: true });
    try { window.location.assign((await api.pcAuthStart('ADMIN_LOGIN', '/admin')).authorizeUrl); } catch (error) { setState({ busy: false, error }); }
  };
  return <div className="ol-app"><main className="ol-main ol-narrow" style={{ paddingTop: '14vh' }}>
    <Panel title={L('NoonPing 管理后台', 'NoonPing Admin')} desc={L('使用已授权为管理员的 PinClode 账号登录', 'Sign in with a PinClode account that has administrator access')}>
      <div className="ol-stack">
        {authError && <Notice tone="bad">{L(`登录没有完成（${authError}），请重试。`, `Sign-in did not complete (${authError}). Please try again.`)}</Notice>}
        <Button disabled={state.busy} onClick={() => void start()}><LogIn size={15} aria-hidden="true" />{state.busy ? L('正在跳转…', 'Redirecting…') : L('用 PinClode 登录', 'Sign in with PinClode')}</Button>
        {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
        <p className="ol-muted" style={{ fontSize: 13, marginTop: 4 }}><a href="/get">{L('下载 NoonPing Android App', 'Download NoonPing Android App')}</a></p>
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
  if (stats.voiceEnabled === false) alerts.push({ key: 'voice-off', tone: 'warn', icon: Phone, title: L('全站语音已关闭', 'Voice calling is off'), desc: L('已暂停新签发 SIP 语音凭证', 'New SIP voice credential issuance is paused'), href: '/admin/send-settings' });
  if (stats.copilotEnabled === false) alerts.push({ key: 'copilot-off', tone: 'info', icon: Bot, title: L('AI Copilot 已关闭', 'AI Copilot is off'), desc: L('已全站暂停 AI 助手接口与预热', 'AI Copilot endpoints and prewarm are paused site-wide'), href: '/admin/send-settings' });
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
  return <Panel span={12} title={L('发信趋势', 'Sending trend')} desc={L('近 14 天每天发出的短信/彩信，红色表示当天有失败', 'Outbound SMS/MMS per day over 14 days; red means some failed that day')} action={<a href="/admin/sms">{L('发信记录', 'Send log')}</a>}>
    {!stats ? <SkeletonRows rows={4} /> : rows.some(r => r.value) ? <Bars rows={rows} unit={L(' 条', ' SMS')} /> : <Empty icon={Send} title={L('还没有人发过短信', 'No SMS sent yet')} />}
  </Panel>;
}

// ---------------------------------------------------------------- send log (with MMS metadata + Admin Retry/Cancel)
const CAN_RETRY_STATUSES = new Set(['FAILED', 'UNCERTAIN', 'UNDELIVERABLE', 'CANCELLED']);
const CAN_CANCEL_STATUSES = new Set(['PENDING']);

export function SendLog() {
  useTitle(L('发信记录', 'Send log'));
  const groupParam = useQueryParam('group');
  const searchParam = useQueryParam('search');
  const [group, setGroup] = useState<DuplexAdminSendGroup | ''>((groupParam as DuplexAdminSendGroup) || '');
  const [leaseSource, setLeaseSource] = useState<'ALL' | 'PURCHASE' | 'TEAM_ASSIGN'>('ALL');
  const [term, setTerm] = useState(searchParam);
  const [search, setSearch] = useState(searchParam.trim());
  useEffect(() => { setGroup((groupParam as DuplexAdminSendGroup) || ''); }, [groupParam]);
  useEffect(() => { setTerm(searchParam); setSearch(searchParam.trim()); }, [searchParam]);
  useEffect(() => { const t = window.setTimeout(() => setSearch(term.trim()), 300); return () => window.clearTimeout(t); }, [term]);
  const scope = JSON.stringify([group, leaseSource, search]);
  const { items, cursor, busy, error, reload, more } = useOutboundPages(scope,
    (cursor, signal) => api.duplexOutbound({
      group: group || undefined,
      leaseSource: leaseSource !== 'ALL' ? leaseSource : undefined,
      search: search || undefined,
      cursor,
    }, signal));
  const [open, setOpen] = useState<DuplexAdminOutbound | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [actionBusy, setActionBusy] = useState<'retry' | 'cancel' | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  useEffect(() => { setOpen(null); }, [scope]);
  const ago = useAgo();
  const chips = [{ value: '' as DuplexAdminSendGroup | '', label: L('全部', 'All') },
    ...(Object.keys(GROUP) as DuplexAdminSendGroup[]).map(g => ({ value: g as DuplexAdminSendGroup | '', label: GROUP[g].label, tone: GROUP[g].tone }))];

  const runSmsAction = async (row: DuplexAdminOutbound, kind: 'retry' | 'cancel') => {
    if (actionBusy) return;
    setActionBusy(kind); setActionError(null); setActionNotice(null);
    const trimmed = actionReason.trim();
    const payload = trimmed.length >= 2 ? { reason: trimmed } : {};
    try {
      const res = kind === 'retry'
        ? await api.retryDuplexSms(row.id, payload)
        : await api.cancelDuplexSms(row.id, payload);
      setActionNotice(kind === 'retry'
        ? L(`已重新入队重试（状态：${res.status}）`, `Re-queued for retry (status: ${res.status})`)
        : L(`已取消发送（状态：${res.status}）`, `Cancelled outbound message (status: ${res.status})`));
      setActionReason('');
      setOpen(null);
      reload();
    } catch (err) { setActionError(err); }
    finally { setActionBusy(null); }
  };

  return <>
    <PageHead eyebrow={L('短信', 'SMS')} title={L('发信记录', 'Send log')} lead={L('买家从自己号码发出的每一条短信与彩信。支持查看彩信附件元数据，并对失败/卡住记录执行重试或取消。', 'Every outbound SMS and MMS sent by buyers. View MMS attachment metadata and retry failed or cancel stuck messages.')} />
    {actionNotice && <div style={{ marginBottom: 14 }}><Notice tone="good">{actionNotice}</Notice></div>}
    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips label={L('按状态筛选', 'Filter by status')} items={chips} value={group} onChange={setGroup} />
        <Chips
          label={L('按来源筛选', 'Filter by source')}
          value={leaseSource}
          onChange={setLeaseSource}
          items={[
            { value: 'ALL' as const, label: L('全部', 'All') },
            { value: 'PURCHASE' as const, label: L('零售', 'Retail'), tone: 'info' },
            { value: 'TEAM_ASSIGN' as const, label: L('B2B 团队', 'B2B Team'), tone: 'seal' },
          ]}
        />
        <span className="oc-grow" />
        <SearchField value={term} onChange={setTerm} placeholder={L('号码、邮箱、U 编号或内容', 'Number, email, U-ID or text')} />
      </div>
      {error ? <div className="oc-panel-body"><ErrorBox error={error} onRetry={reload} /></div> : !items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : !items.length ? <Empty icon={search ? Search : Send} title={search || group || leaseSource !== 'ALL' ? L('没有符合条件的短信', 'No matching SMS') : L('还没有人发过短信', 'No SMS sent yet')} desc={search || group || leaseSource !== 'ALL' ? L('换个条件试试。', 'Try different filters.') : undefined} /> :
        <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('时间', 'Time')}</th><th>{L('类型', 'Kind')}</th><th>{L('买家', 'Buyer')}</th><th>{L('从', 'From')}</th><th>{L('发给', 'To')}</th><th>{L('内容 / 附件', 'Text / Media')}</th><th>{L('状态', 'Status')}</th><th /></tr></thead>
          <tbody>{items.map(row => {
            const isMms = row.messageKind === 'MMS' || Boolean(row.attachments?.length || row.mediaUrls?.length);
            const attCount = row.attachments?.length || row.mediaUrls?.length || 0;
            const media = mmsMediaLabel(row.mediaType);
            const canRetry = CAN_RETRY_STATUSES.has(row.status);
            const canCancel = CAN_CANCEL_STATUSES.has(row.status);
            return <tr key={row.id} onClick={() => { setOpen(row); setActionError(null); setActionReason(''); }} style={{ cursor: 'pointer' }}>
              <td title={formatTime(row.createdAt)} style={{ whiteSpace: 'nowrap' }}>{ago(row.createdAt)}</td>
              <td>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  <Pill tone={isMms ? 'info' : 'mute'}>{isMms ? 'MMS' : 'SMS'}</Pill>
                  {row.leaseSource && (
                    <Pill tone={row.leaseSource === 'TEAM_ASSIGN' ? 'seal' : 'mute'}>
                      {row.leaseSource === 'TEAM_ASSIGN' ? L('B2B 团队', 'B2B Team') : L('零售', 'Retail')}
                    </Pill>
                  )}
                  {media && <Pill tone="seal">{media}</Pill>}
                  {attCount > 0 && <Pill tone="mute"><Paperclip size={11} aria-hidden="true" /> {attCount}</Pill>}
                  {row.stopped && <Pill tone="bad">STOP</Pill>}
                </div>
              </td>
              <td><span className="oc-cell-main" style={{ fontWeight: 500 }}>{row.buyer.displayName}</span><span className="oc-cell-sub oc-mono">{row.buyer.publicNo}</span></td>
              <td className="oc-num">{formatPhone(row.from)}</td><td className="oc-num">{formatPhone(row.to)}</td>
              <td style={{ maxWidth: 320 }}><span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{messagePreviewText(row)}</span></td>
              <td><Dot tone={GROUP[row.group].tone}>{GROUP[row.group].label}</Dot>{row.errorCode && <span className="oc-cell-sub" title={row.errorCode}>{errorLabel(row.errorCode)}</span>}</td>
              <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                {canRetry && <Button size="sm" variant="ghost" onClick={() => { setOpen(row); setActionError(null); setActionReason(''); }}><RotateCcw size={12} aria-hidden="true" />{L('重试', 'Retry')}</Button>}
                {canCancel && <Button size="sm" variant="quiet" onClick={() => { setOpen(row); setActionError(null); setActionReason(''); }}><XCircle size={12} aria-hidden="true" />{L('取消', 'Cancel')}</Button>}
              </td>
            </tr>;
          })}</tbody></table></div>}
      {cursor && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={busy} onClick={() => void more()}>{busy ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button></div>}
    </section>
    {open && <Modal wide title={open.messageKind === 'MMS' ? L('彩信详情', 'MMS details') : L('短信详情', 'SMS details')} desc={`${formatPhone(open.from)} → ${formatPhone(open.to)}`} onClose={() => { if (!actionBusy) setOpen(null); }}
      footer={<>
        <Button variant="ghost" disabled={Boolean(actionBusy)} onClick={() => setOpen(null)}>{L('关闭', 'Close')}</Button>
        {CAN_CANCEL_STATUSES.has(open.status) && <Button variant="danger" disabled={Boolean(actionBusy)} onClick={() => void runSmsAction(open, 'cancel')}>
          {actionBusy === 'cancel' ? L('取消中…', 'Cancelling…') : L('取消发送', 'Cancel send')}
        </Button>}
        {CAN_RETRY_STATUSES.has(open.status) && <Button disabled={Boolean(actionBusy)} onClick={() => void runSmsAction(open, 'retry')}>
          {actionBusy === 'retry' ? L('重试中…', 'Retrying…') : L('重新入队重试', 'Retry send')}
        </Button>}
      </>}>
      <div className="ol-stack">
        <div className="ol-row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <Pill tone={open.messageKind === 'MMS' ? 'info' : 'mute'}>{open.messageKind ?? 'SMS'}</Pill>
          {open.leaseSource && (
            <Pill tone={open.leaseSource === 'TEAM_ASSIGN' ? 'seal' : 'mute'}>
              {open.leaseSource === 'TEAM_ASSIGN' ? L('B2B 团队', 'B2B Team') : L('零售', 'Retail')}
            </Pill>
          )}
          {open.mediaType && <Pill tone="seal">{mmsMediaLabel(open.mediaType)}</Pill>}
          {open.stopped && <Pill tone="bad">{L('对端已退订 (STOP)', 'Recipient opted out (STOP)')}</Pill>}
        </div>
        {open.mmsSubject && <p style={{ margin: 0 }}><strong>{L('主题', 'Subject')}:</strong> {open.mmsSubject}</p>}
        <p style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', padding: 12, borderRadius: 8, border: '1px solid var(--ol-line)' }}>{open.content || L('（无正文，纯附件彩信）', '(No text — attachment-only MMS)')}</p>
        {((open.attachments && open.attachments.length > 0) || (open.mediaUrls && open.mediaUrls.length > 0)) && (
          <div style={{ padding: 10, borderRadius: 8, background: 'var(--ol-surface-2, rgba(0,0,0,0.03))' }}>
            <b style={{ fontSize: 12.5 }}>{L(`附件元数据 (${open.attachments?.length || open.mediaUrls?.length || 0})`, `Attachments (${open.attachments?.length || open.mediaUrls?.length || 0})`)}</b>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5 }}>
              {open.attachments?.length
                ? open.attachments.map((att, i) => <li key={`${att.mediaId}-${i}`} className="oc-mono">{att.fileName} · {att.contentType} · {formatBytes(att.bytes)}</li>)
                : open.mediaUrls?.map((url, i) => <li key={i} className="oc-mono" style={{ overflowWrap: 'anywhere' }}>{url}</li>)}
            </ul>
          </div>
        )}
        <dl className="oc-dl" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 16px', fontSize: 13.5 }}>
          <dt className="ol-muted">{L('状态', 'Status')}</dt><dd><Pill tone={GROUP[open.group].tone}>{GROUP[open.group].label}</Pill> <span className="oc-mono ol-muted">{open.status}</span></dd>
          {open.errorCode && <><dt className="ol-muted">{L('原因', 'Reason')}</dt><dd>{errorLabel(open.errorCode)} <span className="oc-mono ol-muted">{open.errorCode}</span></dd></>}
          <dt className="ol-muted">{L('买家', 'Buyer')}</dt><dd>{open.buyer.displayName} · <span className="oc-mono">{open.buyer.publicNo}</span> · {open.buyer.email}</dd>
          <dt className="ol-muted">{L('提交', 'Created')}</dt><dd>{formatTime(open.createdAt)}</dd>
          <dt className="ol-muted">{L('最近更新', 'Updated')}</dt><dd>{formatTime(open.updatedAt)}</dd>
          <dt className="ol-muted">{L('提交次数', 'Attempts')}</dt><dd>{open.attempts}</dd>
          <dt className="ol-muted">{L('PinClode 编号', 'PinClode ID')}</dt><dd className="oc-mono">{open.providerMessageId ?? '—'}</dd>
        </dl>
        {(CAN_RETRY_STATUSES.has(open.status) || CAN_CANCEL_STATUSES.has(open.status)) && (
          <Field label={L('运维备注（可选，记入审计）', 'Ops note (optional, audited)')}>
            <input className="ol-input" value={actionReason} onChange={e => setActionReason(e.target.value)} placeholder={L('例如：上游恢复后手动重试', 'e.g. manual retry after carrier recovery')} />
          </Field>
        )}
        {Boolean(actionError) && <Notice tone="bad">{errorText(actionError)}</Notice>}
      </div>
    </Modal>}
  </>;
}

// ---------------------------------------------------------------- site switches (SMS + Voice + AI Copilot)
type SwitchKey = 'sendEnabled' | 'voiceEnabled' | 'copilotEnabled';

export function SendSettings() {
  useTitle(L('发信 / 语音 / AI 开关', 'SMS / Voice / AI switches'));
  const settings = useLoad(signal => api.duplexSettings(signal), []);
  const [confirmKey, setConfirmKey] = useState<SwitchKey | null>(null);
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const s = settings.data;

  const SWITCH_META: Record<SwitchKey, {
    title: string; onLabel: string; offLabel: string; desc: string;
    warnOff: string; infoOn: string; icon: typeof Power;
  }> = {
    sendEnabled: {
      title: L('出站发信总开关 (SMS / MMS)', 'Outbound SMS / MMS switch'),
      onLabel: L('发信已开启', 'Sending is on'),
      offLabel: L('发信已关闭', 'Sending is off'),
      desc: L('控制全站买家能否发送出站短信与彩信；关闭后已提交给 PinClode 的照常查询回执，入站收短信不受影响。', 'Controls site-wide outbound SMS/MMS. Submitted items still track receipts; inbound receiving is unaffected.'),
      warnOff: L('关闭后买家马上不能发短信/彩信，还没提交的会标为失败（没有发出）。', 'Buyers stop sending immediately; unsubmitted messages are marked failed.'),
      infoOn: L('开启后，买了收发/彩信档的号码马上可以发短信和彩信，每条由 PinClode 真实发出。', 'Numbers on sending/MMS tiers can send immediately via PinClode.'),
      icon: Send,
    },
    voiceEnabled: {
      title: L('全站语音通话总开关 (SIP Voice)', 'Site-wide SIP Voice switch'),
      onLabel: L('语音通话已开启', 'Voice calling is on'),
      offLabel: L('语音通话已关闭', 'Voice calling is off'),
      desc: L('控制全站 SIP 语音凭证签发与绑定（VOICE 档位）；关闭后新签发/续签凭证立即返回 503 VOICE_DISABLED。', 'Controls site-wide SIP credential issuance for VOICE tier leases. When off, credential binding returns 503 VOICE_DISABLED.'),
      warnOff: L('关闭后所有买家无法获取或续签 SIP 语音凭证；若需强制踢断已在线客户端，请到号码列表中执行「强制吊销 SIP」。', 'Buyers cannot bind or refresh SIP credentials. To disconnect live clients immediately, force-revoke SIP on the number.'),
      infoOn: L('开启后，已购买 VOICE 全能档的买家可以正常绑定 SIP 语音凭证并拨打/接听通话。', 'VOICE-tier leases can immediately bind SIP credentials and place/receive calls.'),
      icon: Phone,
    },
    copilotEnabled: {
      title: L('AI Copilot 助手总开关', 'AI Copilot kill-switch'),
      onLabel: L('AI Copilot 已开启', 'AI Copilot is on'),
      offLabel: L('AI Copilot 已关闭', 'AI Copilot is off'),
      desc: L('控制全站 NoonPing AI Copilot 建议回复、翻译与预热接口；关闭后立即止损 LLM 调用（返回 503 COPILOT_DISABLED）。', 'Controls site-wide AI Copilot endpoints and background prewarm. Turn off to halt LLM spend immediately (503 COPILOT_DISABLED).'),
      warnOff: L('关闭后 App 端所有 AI Copilot 建议与预热请求将立即停止，不再消耗模型额度。', 'All AI Copilot suggestions and prewarm calls stop immediately, halting model token usage.'),
      infoOn: L('开启后 App 端 AI Copilot 恢复正常响应。', 'AI Copilot suggestions and prewarm resume immediately.'),
      icon: Bot,
    },
  };

  const submit = async () => {
    if (!s || !confirmKey) return;
    setState({ busy: true });
    try {
      await api.setDuplexSettings({ [confirmKey]: !s[confirmKey], reason: reason.trim() });
      setConfirmKey(null); setReason(''); setState({ busy: false }); settings.reload();
    } catch (error) { setState({ busy: false, error }); }
  };

  const activeMeta = confirmKey ? SWITCH_META[confirmKey] : null;
  const activeCurrent = confirmKey && s ? s[confirmKey] : false;

  return <>
    <PageHead
      eyebrow={L('短信与语音', 'SMS & Voice')}
      title={L('发信 / 语音 / AI 开关', 'SMS / Voice / AI switches')}
      lead={L('NoonPing 全站能力总开关。所有切换均记入管理员审计日志并实时生效。', 'Site-wide kill-switches for NoonPing outbound SMS/MMS, SIP Voice calling, and AI Copilot. All changes take effect immediately and are audited.')}
    />
    {settings.error ? <ErrorBox error={settings.error} onRetry={settings.reload} /> : !s ? <Panel><SkeletonRows rows={4} /></Panel> : (
      <div className="ol-stack">
        <p className="ol-muted" style={{ fontSize: 13 }}>
          {L(`最近修改：${formatTime(s.updatedAt)}${s.updatedBy ? ` · ${s.updatedBy}` : ''}`, `Last updated: ${formatTime(s.updatedAt)}${s.updatedBy ? ` · ${s.updatedBy}` : ''}`)}
        </p>
        {(['sendEnabled', 'voiceEnabled', 'copilotEnabled'] as SwitchKey[]).map(key => {
          const meta = SWITCH_META[key];
          const enabled = s[key];
          const Icon = meta.icon;
          return <Panel key={key} title={meta.title} desc={enabled ? meta.onLabel : meta.offLabel}
            action={<Dot tone={enabled ? 'ok' : 'bad'}>{enabled ? L('开启', 'On') : L('关闭', 'Off')}</Dot>}>
            <div className="ol-stack">
              <p className="ol-muted">{meta.desc}</p>
              <div>
                <Button variant={enabled ? 'ghost' : 'primary'} onClick={() => { setReason(''); setState({ busy: false }); setConfirmKey(key); }}>
                  <Icon size={15} aria-hidden="true" />
                  {enabled ? L('关闭开关', 'Turn off') : L('开启开关', 'Turn on')}
                </Button>
              </div>
            </div>
          </Panel>;
        })}
      </div>
    )}
    {confirmKey && activeMeta && s && <Modal
      title={activeCurrent ? L(`关闭：${activeMeta.title}`, `Turn off: ${activeMeta.title}`) : L(`开启：${activeMeta.title}`, `Turn on: ${activeMeta.title}`)}
      desc={L('需要填写审计原因', 'An audit reason is required')}
      onClose={() => { if (!state.busy) setConfirmKey(null); }}
      footer={<><Button variant="ghost" disabled={state.busy} onClick={() => setConfirmKey(null)}>{L('取消', 'Cancel')}</Button>
        <Button variant={activeCurrent ? 'danger' : 'primary'} disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>
          {state.busy ? L('正在保存…', 'Saving…') : L('确认切换', 'Confirm')}
        </Button></>}>
      <Notice tone={activeCurrent ? 'warn' : 'info'}>{activeCurrent ? activeMeta.warnOff : activeMeta.infoOn}</Notice>
      <Field label={L('原因（只记入审计）', 'Reason (audit log only)')}><input className="ol-input" value={reason} onChange={event => setReason(event.target.value)} placeholder={L('至少 3 个字', 'At least 3 characters')} /></Field>
      {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
    </Modal>}
  </>;
}

// ---------------------------------------------------------------- unified tier + official pricing (/admin/tiers)
export function TierPrices() {
  useTitle(L('五档与官方定价', 'Tiers & official pricing'));
  const tabParam = useQueryParam('tab');
  const [tab, setTab] = useState<'tiers' | 'official'>(tabParam === 'official' ? 'official' : 'tiers');
  useEffect(() => { if (tabParam === 'official' || tabParam === 'tiers') setTab(tabParam); }, [tabParam]);
  const tiers = useLoad(signal => api.duplexTiers(signal), []);
  const [edit, setEdit] = useState<DuplexAdminTierShop | null>(null);
  const items = tiers.data?.items ?? [];

  return <>
    <PageHead
      eyebrow={L('定价管理', 'Pricing')}
      title={L('五档与官方定价', 'Tiers & official pricing')}
      lead={L('统一管理 NoonPing 五档能力加价（只收码 → 双向收发 → 彩信图文 → 彩信语音 → 全能含通话），以及官方店基础租期价、首期按天分档价、自动补池容量与保号延保价。', 'Manage NoonPing 5-tier capability surcharges alongside official base rental plans, first-period day tiers, poolSize and hold extension prices.')}
      actions={
        <Segmented
          label={L('定价视图', 'Pricing tab')}
          value={tab}
          onChange={v => setTab(v as 'tiers' | 'official')}
          options={[
            { value: 'tiers', label: L('五档能力加价', '5-tier surcharges') },
            { value: 'official', label: L('官方基础 / 分档 / 保号价', 'Base / Term / Hold pricing') },
          ]}
        />
      }
    />
    {tab === 'official' ? <AdminOfficialPricing embedded /> : <>
      {tiers.error ? <ErrorBox error={tiers.error} onRetry={tiers.reload} /> : !tiers.data ? <Panel><SkeletonRows rows={4} /></Panel> : !items.length ? <Panel><Empty icon={Layers} title={L('还没有店铺', 'No shops yet')} /></Panel> :
        items.map(shop => <Panel key={shop.shopId} title={shop.name} desc={shop.configured ? L('已单独设置', 'Custom prices') : L('使用默认价格', 'Using default prices')}
          action={<Button size="sm" variant="ghost" onClick={() => setEdit(shop)}>{L('修改五档加价', 'Edit tiers')}</Button>} pad={false}>
          <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('档位', 'Tier')}</th><th>{L('每 30 天加价', 'Per 30 days')}</th><th>{L('能否购买', 'Purchasable')}</th></tr></thead>
            <tbody>{shop.tiers.map(t => <tr key={t.code}><td>{TIER[t.code]} <span className="oc-mono ol-muted">{t.code}</span></td><td className="oc-num">{t.surchargePer30d ? `+${usd(t.surchargePer30d)}` : L('不加价', 'Included')}</td>
              <td>{t.purchasable ? <Dot tone="ok">{L('可以买', 'Yes')}</Dot> : <Dot tone="mute">{L('即将推出', 'Coming soon')}</Dot>}</td></tr>)}</tbody></table></div>
        </Panel>)}
      {edit && <TierModal shop={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); tiers.reload(); }} />}
    </>}
  </>;
}

function TierModal({ shop, onClose, onDone }: { shop: DuplexAdminTierShop; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState(shop.tiers.map(t => ({ ...t, input: (t.surchargePer30d / 100).toFixed(2) })));
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const cents = (value: string) => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 1000 && /^\d+(\.\d{1,2})?$/.test(value.trim()) ? Math.round(n * 100) : null; };
  const valid = rows.every(r => r.code === 'RECEIVE' || cents(r.input) !== null) && reason.trim().length >= 3;
  const nonMonotonic = rows.some((r, i) => {
    if (i === 0) return false;
    const prev = rows[i - 1]!.code === 'RECEIVE' ? 0 : cents(rows[i - 1]!.input);
    const curr = r.code === 'RECEIVE' ? 0 : cents(r.input);
    return prev !== null && curr !== null && curr < prev;
  });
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
      {nonMonotonic && <Notice tone="warn">{L('提示：高档位加价低于低档位（价格倒挂），请确认是否符合预期。', 'Warning: a higher tier has a lower surcharge than a lower tier (non-monotonic pricing).')}</Notice>}
      <Field label={L('原因（只记入审计）', 'Reason (audit log only)')}><input className="ol-input" value={reason} onChange={event => setReason(event.target.value)} placeholder={L('至少 3 个字', 'At least 3 characters')} /></Field>
      {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
    </div>
  </Modal>;
}

// ---------------------------------------------------------------- SIP / Voice Ops modal (shared by /admin/numbers & 360° drawer)
export function VoiceNumberModal({ numberId, phoneNumber, leaseId, onClose, onDone }: {
  numberId: string;
  phoneNumber: string;
  leaseId?: string;
  onClose: () => void;
  onDone?: () => void;
}) {
  const voice = useLoad(signal => api.duplexVoiceNumber(numberId, signal), [numberId]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<{ kind: 'force-revoke' | 'suspend' | 'resume'; leaseId?: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const d = voice.data;
  const reasonReady = reason.trim().length >= 3;
  const activeLease = d?.leases.find(l => !(l.revocable ?? false) && l.leaseStatus === 'ACTIVE' && new Date(l.expiresAt).getTime() > Date.now() && l.userStatus === 'ACTIVE') ?? null;

  const runAction = async (kind: 'force-revoke' | 'suspend' | 'resume', targetLeaseId?: string) => {
    if (busy || !reasonReady) return;
    setBusy({ kind, leaseId: targetLeaseId }); setError(null); setNotice(null);
    const payload = { reason: reason.trim(), ...(targetLeaseId ? { leaseId: targetLeaseId } : {}) };
    try {
      if (kind === 'force-revoke') {
        const res = await api.duplexVoiceForceRevoke(numberId, payload);
        setNotice(L(`已执行强制吊销（影响 ${res.leaseIds.length} 条租约 · 结果：${res.outcome}${res.carrierError ? ` · 上游：${res.carrierError}` : ''}）`, `Force-revoke complete (${res.leaseIds.length} lease(s) · ${res.outcome}${res.carrierError ? ` · carrier: ${res.carrierError}` : ''})`));
      } else if (kind === 'suspend') {
        await api.duplexVoiceSuspend(numberId, payload);
        setNotice(L('已暂停该租约的 SIP 语音客户端。', 'Suspended SIP voice client for this lease.'));
      } else {
        await api.duplexVoiceResume(numberId, payload);
        setNotice(L('已恢复该租约的 SIP 语音客户端。', 'Resumed SIP voice client for this lease.'));
      }
      setReason('');
      voice.reload();
      onDone?.();
    } catch (err) { setError(err); }
    finally { setBusy(null); }
  };

  return <Modal wide title={L(`SIP / 语音运维 · ${formatPhone(phoneNumber)}`, `SIP / Voice Ops · ${formatPhone(phoneNumber)}`)}
    desc={L('查看该号码在 PinClode 上的实时 SIP 客户端状态与历史租约吊销记录；可逐条定向强制吊销历史/待吊销租约，避免误伤当前活跃买家。', 'Inspect live PinClode SIP clients and lease revocation history; force-revoke individual historical/pending leases safely without affecting an active buyer.')}
    onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={Boolean(busy)} onClick={onClose}>{L('关闭', 'Close')}</Button>
      <Button size="sm" variant="ghost" disabled={voice.loading || Boolean(busy)} onClick={voice.reload}><RefreshCw size={13} aria-hidden="true" />{L('刷新状态', 'Refresh')}</Button></>}>
    <div className="ol-stack">
      {voice.error ? <ErrorBox error={voice.error} onRetry={voice.reload} /> : !d ? <SkeletonRows rows={4} /> : <>
        <div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Pill tone={d.voiceEnabled ? 'ok' : 'bad'}>{d.voiceEnabled ? L('全站语音开启', 'Site Voice ON') : L('全站语音关闭', 'Site Voice OFF')}</Pill>
          <Pill tone={d.sourceMissing ? 'bad' : d.resourceStatus === 'ONLINE' ? 'ok' : 'warn'}>{d.sourceMissing ? L('上游已移除', 'Source missing') : d.resourceStatus}</Pill>
          <Pill tone="info">{L(`上游活跃 SIP 客户端 ${d.liveClients.length} 个`, `${d.liveClients.length} live carrier clients`)}</Pill>
        </div>
        {d.carrierError && <Notice tone="warn">{L(`查询上游 SIP 客户端返回：${d.carrierError}（如上游号码已移除或 404，可对历史/待吊销租约执行「强制吊销」标记结案以解除重新上架阻塞）。`, `Carrier SIP query returned: ${d.carrierError}. You can still force-revoke historical/pending leases to unblock relisting.`)}</Notice>}
        {notice && <Notice tone="good">{notice}</Notice>}
        {Boolean(error) && <Notice tone="bad">{errorText(error)}</Notice>}

        <Field label={L('运维原因（必填，至少 3 个字，记入审计；填写后可点击下方行内或批量操作）', 'Audit reason (required, min 3 chars; enables row and bulk actions)')}>
          <input className="ol-input" value={reason} onChange={e => setReason(e.target.value)} placeholder={L('例如：解除重新上架阻塞 / 清理旧租约 SIP / 风控暂停语音', 'e.g. unblock relist / revoke historical SIP / abuse suspension')} />
        </Field>

        {d.leases.length > 0 && (
          <div className="oc-table-wrap"><table className="ol-table">
            <thead><tr><th>{L('租约 / 用户', 'Lease / User')}</th><th>{L('状态 / 档位', 'Status / Tier')}</th><th>{L('SIP 吊销状态', 'SIP revocation')}</th><th>{L('上游客户端', 'Live client')}</th><th style={{ textAlign: 'right' }}>{L('定向操作', 'Target action')}</th></tr></thead>
            <tbody>{d.leases.map(l => {
              const isLiveHealthyVoice = l.leaseStatus === 'ACTIVE'
                && new Date(l.expiresAt).getTime() > Date.now()
                && l.userStatus === 'ACTIVE'
                && l.capabilityTier === 'VOICE';
              const isRevocable = l.revocable ?? !isLiveHealthyVoice;
              const isPendingRevoke = isRevocable && (!l.sipRevokedAt || Boolean(l.liveClient?.enabled));
              const rowBusy = busy?.leaseId === l.leaseId;
              return <tr key={l.leaseId} style={leaseId && l.leaseId === leaseId ? { background: 'var(--ol-surface-2, rgba(0,0,0,0.03))' } : undefined}>
                <td>
                  <span className="oc-cell-main oc-mono">{l.userPublicNo}</span>
                  <span className="oc-cell-sub">{l.userEmail}</span>
                </td>
                <td>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    <Pill tone={l.leaseStatus === 'ACTIVE' ? 'ok' : l.leaseStatus === 'HELD' ? 'warn' : 'mute'}>{l.leaseStatus}</Pill>
                    <Pill tone={l.capabilityTier === 'VOICE' ? 'seal' : 'mute'}>{l.capabilityTier}</Pill>
                    {l.userStatus !== 'ACTIVE' && <Pill tone="bad">{l.userStatus}</Pill>}
                  </div>
                </td>
                <td style={{ fontSize: 12 }}>
                  {l.sipRevokedAt
                    ? <><Pill tone="ok">{L('已吊销', 'Revoked')}</Pill><div className="oc-cell-sub">{formatTime(l.sipRevokedAt)}{l.sipRevokeOutcome ? ` · ${l.sipRevokeOutcome}` : ''}</div></>
                    : l.sipRevokeRetryAt
                      ? <><Pill tone="warn">{L(`待重试 (${l.sipRevokeAttempts}次)`, `Pending (${l.sipRevokeAttempts})`)}</Pill><div className="oc-cell-sub">{formatTime(l.sipRevokeRetryAt)}</div></>
                      : <Pill tone="info">{L('未吊销', 'Active / Not revoked')}</Pill>}
                </td>
                <td style={{ fontSize: 12 }}>
                  {l.liveClient ? <>
                    <Pill tone={l.liveClient.effectiveSuspended ? 'warn' : l.liveClient.enabled ? 'ok' : 'mute'}>
                      {l.liveClient.effectiveSuspended ? L('已暂停', 'Suspended') : l.liveClient.enabled ? L('在线启用', 'Enabled') : L('停用', 'Disabled')}
                    </Pill>
                    <div className="oc-cell-sub oc-mono">{l.liveClient.sipUsername} · calls:{l.liveClient.activeCalls}</div>
                  </> : <span className="ol-muted">—</span>}
                </td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {isRevocable ? (
                    <Button
                      size="sm"
                      variant={isPendingRevoke ? 'danger' : 'quiet'}
                      disabled={Boolean(busy) || !reasonReady}
                      title={!reasonReady ? L('请先填写至少 3 个字的运维原因', 'Enter an audit reason (min 3 chars) first') : undefined}
                      onClick={() => void runAction('force-revoke', l.leaseId)}
                    >
                      {rowBusy && busy?.kind === 'force-revoke' ? L('吊销中…', 'Revoking…') : L('强制吊销', 'Force-revoke')}
                    </Button>
                  ) : (
                    <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 4 }}>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={Boolean(busy) || !reasonReady}
                        title={!reasonReady ? L('请先填写至少 3 个字的运维原因', 'Enter an audit reason (min 3 chars) first') : undefined}
                        onClick={() => void runAction('suspend', l.leaseId)}
                      >
                        {rowBusy && busy?.kind === 'suspend' ? L('暂停中…', 'Suspending…') : L('暂停', 'Suspend')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={Boolean(busy) || !reasonReady}
                        title={!reasonReady ? L('请先填写至少 3 个字的运维原因', 'Enter an audit reason (min 3 chars) first') : undefined}
                        onClick={() => void runAction('resume', l.leaseId)}
                      >
                        {rowBusy && busy?.kind === 'resume' ? L('恢复中…', 'Resuming…') : L('恢复', 'Resume')}
                      </Button>
                    </div>
                  )}
                </td>
              </tr>;
            })}</tbody>
          </table></div>
        )}

        <div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Button size="sm" variant="danger" disabled={Boolean(busy) || !reasonReady} onClick={() => void runAction('force-revoke')}>
            {busy?.kind === 'force-revoke' && !busy.leaseId ? L('吊销中…', 'Revoking…') : L('批量强制吊销全部历史/待吊销 SIP', 'Force-revoke all historical/pending SIP')}
          </Button>
          {activeLease && <>
            <Button size="sm" variant="ghost" disabled={Boolean(busy) || !reasonReady} onClick={() => void runAction('suspend', activeLease.leaseId)}>
              {busy?.kind === 'suspend' && busy.leaseId === activeLease.leaseId ? L('暂停中…', 'Suspending…') : L('暂停当前活跃 SIP', 'Suspend active SIP')}
            </Button>
            <Button size="sm" variant="ghost" disabled={Boolean(busy) || !reasonReady} onClick={() => void runAction('resume', activeLease.leaseId)}>
              {busy?.kind === 'resume' && busy.leaseId === activeLease.leaseId ? L('恢复中…', 'Resuming…') : L('恢复当前活跃 SIP', 'Resume active SIP')}
            </Button>
          </>}
        </div>
      </>}
    </div>
  </Modal>;
}

export const DUPLEX_ICONS = { Send, Power, Layers, AlertTriangle, ShieldAlert };
