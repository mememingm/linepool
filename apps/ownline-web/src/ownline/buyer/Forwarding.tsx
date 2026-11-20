import { useEffect, useState } from 'react';
import { Radio } from 'lucide-react';
import type { OwnlineForwardChannel, OwnlineForwardCreate, OwnlineForwardJob, OwnlineForwardTarget, OwnlineForwardTest, OwnlineLease } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { Button, CopyButton, ErrorBox, Field, Loading, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Empty, PageHead, Panel, Pill, SkeletonRows, type Tone } from '../console/kit';
import { L } from '../i18n';

const CHANNELS: { value: OwnlineForwardChannel; label: string; hint: string }[] = [
  { value: 'EMAIL', label: L('邮箱', 'Email'), hint: L('发送 6 位验证码验证', 'Verify with a 6-digit code') },
  { value: 'TELEGRAM', label: 'Telegram', hint: L('通过一次性链接绑定聊天', 'Bind a chat with a one-time link') },
  { value: 'WEBHOOK', label: 'Webhook', hint: L('HTTPS 地址，创建时显示密钥', 'HTTPS endpoint; a secret is shown once') },
  { value: 'FEISHU', label: L('飞书群机器人', 'Feishu bot'), hint: L('发送测试消息验证', 'Verify with a test message') },
  { value: 'WECOM', label: L('企业微信群机器人', 'WeCom bot'), hint: L('发送测试消息验证', 'Verify with a test message') },
];
const STATUS: Record<OwnlineForwardTarget['status'], { label: string; tone: Tone }> = {
  PENDING_VERIFY: { label: L('待验证', 'Needs verification'), tone: 'warn' }, ACTIVE: { label: L('已启用', 'Active'), tone: 'ok' },
  PAUSED: { label: L('已暂停', 'Paused'), tone: 'mute' }, DISABLED: { label: L('已删除', 'Deleted'), tone: 'mute' },
};
const JOB_STATUS: Record<OwnlineForwardJob['status'], { label: string; tone: Tone }> = {
  PENDING: { label: L('等待发送', 'Pending'), tone: 'info' }, SENT: { label: L('已发送', 'Sent'), tone: 'ok' },
  RETRYING: { label: L('重试中', 'Retrying'), tone: 'warn' }, FAILED: { label: L('失败', 'Failed'), tone: 'bad' }, SKIPPED: { label: L('已跳过', 'Skipped'), tone: 'mute' },
};

type ContentMode = OwnlineForwardTarget['contentMode'];
const contentLabels: Record<ContentMode, string> = { CODE_ONLY: L('仅验证码', 'Code only'), FULL: L('短信全文', 'Full message'), EVENT: L('JSON 事件', 'JSON event') };

function ContentOptions({ channel, value, disabled, onChange }: { channel: OwnlineForwardChannel; value: ContentMode; disabled?: boolean; onChange: (mode: ContentMode) => void }) {
  const modes: ContentMode[] = channel === 'WEBHOOK' ? ['EVENT', 'CODE_ONLY', 'FULL'] : ['CODE_ONLY', 'FULL'];
  return <div className="ol-options" role="group" aria-label={L('转发内容模式', 'Forward content mode')}>{modes.map(mode =>
    <button type="button" key={mode} className="ol-option" aria-pressed={value === mode} disabled={disabled || value === mode} onClick={() => onChange(mode)}>{contentLabels[mode]}</button>)}</div>;
}
type Challenge = { expiresAt: string; mockCode: string | null; telegramUrl?: string | null };

/** The one-time Telegram bind link as an obvious button, with copy for opening it on another device. */
function TelegramBindLink({ url, expiresAt }: { url: string; expiresAt: string }) {
  return <div className="ol-stack" style={{ gap: 10 }}>
    <ol className="ol-muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
      <li>{L('点下面的按钮，打开 Telegram 机器人', 'Tap the button below to open the Telegram bot')}</li>
      <li>{L('在机器人对话里点「Start / 开始」', 'Tap “Start” in the bot chat')}</li>
      <li>{L('回到这里，约 15 秒内自动显示「已启用」', 'Come back here; it shows “Active” within about 15 seconds')}</li>
    </ol>
    <div className="ol-row" style={{ flexWrap: 'wrap', gap: 10 }}>
      <a className="ol-btn ol-btn-primary ol-btn-md" href={url} target="_blank" rel="noreferrer">{L('打开 Telegram 完成绑定', 'Open Telegram to bind')}</a>
      <CopyButton text={url} label={L('复制链接', 'Copy link')} />
    </div>
    <small className="ol-muted">{L('链接只能用一次，有效至', 'One-time link, valid until')} {formatTime(expiresAt)}{L('。过期了可以重新获取。', '. Get a new one if it expires.')}</small>
  </div>;
}

export function ForwardingPage() {
  useTitle(L('验证码转发', 'Code forwarding'));
  const targets = useLoad(signal => api.forwardTargets(signal), [], 30000);
  const jobs = useLoad(signal => api.forwardJobs(signal), [], 30000);
  const leases = useLoad(signal => api.leases(signal), [], 30000);
  const [adding, setAdding] = useState(false);
  const [operationError, setOperationError] = useState<unknown>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [challengeById, setChallengeById] = useState<Record<string, Challenge>>({});
  const leaseById = new Map((leases.data ?? []).map(lease => [lease.id, lease]));
  const targetCount = targets.data?.items.filter(target => target.status !== 'DISABLED').length ?? 0;
  const refreshTargets = () => { targets.reload(); jobs.reload(); };

  const update = async (id: string, input: { contentMode?: ContentMode; status?: 'ACTIVE' | 'PAUSED' }) => {
    setBusyId(id); setOperationError(null);
    try { await api.updateForwardTarget(id, input); refreshTargets(); }
    catch (error) { setOperationError(error); }
    finally { setBusyId(null); }
  };
  const remove = async (id: string) => {
    setBusyId(id); setOperationError(null);
    try { await api.deleteForwardTarget(id); refreshTargets(); }
    catch (error) { setOperationError(error); }
    finally { setBusyId(null); }
  };
  const test = async (id: string) => {
    setBusyId(id); setOperationError(null);
    try {
      const result = await api.testForwardTarget(id);
      if (result.verification) setChallengeById(current => ({ ...current, [id]: result.verification! }));
      else setChallengeById(current => { const next = { ...current }; delete next[id]; return next; });
      refreshTargets();
    } catch (error) { setOperationError(error); }
    finally { setBusyId(null); }
  };
  const verify = async (id: string, code: string) => {
    setBusyId(id); setOperationError(null);
    try { await api.verifyForwardTarget(id, { code }); setChallengeById(current => { const next = { ...current }; delete next[id]; return next; }); refreshTargets(); }
    catch (error) { setOperationError(error); }
    finally { setBusyId(null); }
  };
  const bind = async (id: string, input: { token: string; chatId: string }) => {
    setBusyId(id); setOperationError(null);
    try { await api.mockBindForwardTarget(id, input); refreshTargets(); }
    catch (error) { setOperationError(error); }
    finally { setBusyId(null); }
  };

  return <>
    <PageHead eyebrow={L('我的', 'Mine')} title={L('验证码转发', 'Code forwarding')} lead={L('把租期内已投递的短信转发到你验证过的目标。保号期间和租期外的短信不会转发。', 'Forward delivered messages from your paid terms to verified destinations. Messages outside your paid term, including retention time, are not forwarded.')}
      actions={<Button disabled={!targets.data || targetCount >= 5} onClick={() => setAdding(true)}>{L('添加目标', 'Add destination')} <span className="ol-mono">{targetCount}/5</span></Button>} />
    {targets.data && <Notice tone={targets.data.mode === 'mock' ? 'warn' : 'info'}>{targets.data.mode === 'mock' ? L('当前为模拟模式。挑战码和 Telegram 绑定控件只在此模式下可用，不会连接真实外部服务。', 'Mock mode is active. Challenge codes and Telegram bind controls are available only in this mode; no real external service is contacted.') : L('当前为真实投递模式。创建密钥只显示一次，请妥善保存。', 'Real delivery mode is active. Creation secrets are shown once; store them safely.')}</Notice>}
    {operationError && <Notice tone="bad">{errorText(operationError)}</Notice>}
    <div className="oc-grid">
      <Panel span={7} title={L('转发目标', 'Destinations')} desc={L('每个账号最多 5 个目标。验证码模式默认只发送号码尾号、发件方和识别出的验证码。', 'Up to 5 destinations per account. Code-only mode sends the number ending, sender and recognized code by default.')}
        action={<div className="ol-row">{targets.data && <Pill tone={targets.data.mode === 'mock' ? 'warn' : 'info'}>{targets.data.mode === 'mock' ? L('模拟', 'Mock') : L('真实', 'Real')}</Pill>}<Button size="sm" variant="ghost" onClick={refreshTargets}>{L('刷新', 'Refresh')}</Button></div>}>
        {targets.error ? <ErrorBox error={targets.error} onRetry={targets.reload} /> : !targets.data ? <SkeletonRows rows={4} /> : !targets.data.items.length ? <Empty icon={Radio} title={L('还没有转发目标', 'No forwarding destinations yet')} desc={L('添加并验证一个目标后，租期内的已投递短信会转发到这里。', 'Add and verify a destination to forward delivered messages from your paid terms.')} action={<Button size="sm" disabled={targetCount >= 5} onClick={() => setAdding(true)}>{L('添加第一个目标', 'Add the first destination')}</Button>} /> : <div className="ol-stack">
          {targets.data.items.map(target => <ForwardTargetCard key={target.id} target={target} leases={leaseById} mode={targets.data!.mode} busy={busyId === target.id}
            challenge={challengeById[target.id] ?? null} onUpdate={input => void update(target.id, input)} onDelete={() => void remove(target.id)} onTest={() => void test(target.id)} onVerify={code => void verify(target.id, code)} onBind={input => void bind(target.id, input)} />)}
        </div>}
      </Panel>
      <Panel span={5} title={L('最近 20 条转发', 'Latest 20 forwarding jobs')} desc={L('这里只显示投递状态，不展示短信正文。', 'Delivery status only; message bodies are not shown.')}
        action={<Button size="sm" variant="ghost" onClick={jobs.reload}>{L('刷新', 'Refresh')}</Button>}>
        {jobs.error ? <ErrorBox error={jobs.error} onRetry={jobs.reload} /> : !jobs.data ? <SkeletonRows rows={4} /> : !jobs.data.length ? <Empty icon={Radio} title={L('暂无转发记录', 'No forwarding jobs yet')} /> : <ol className="ob-timeline">
          {jobs.data.slice(0, 20).map(job => <li key={job.id} data-tone={JOB_STATUS[job.status].tone}>
            <span><b>{CHANNELS.find(channel => channel.value === job.channel)?.label ?? job.channel}</b><small>{formatTime(job.sentAt ?? job.createdAt)}</small><small>{job.destination}</small></span>
            <span className="ob-tl-amt"><Pill tone={JOB_STATUS[job.status].tone}>{JOB_STATUS[job.status].label}</Pill><small>{L(`尝试 ${job.attempts} 次`, `${job.attempts} attempts`)}</small></span>
            {job.lastError && <small className="ol-muted" style={{ gridColumn: '1 / -1', overflowWrap: 'anywhere' }}>{job.lastError}</small>}
          </li>)}
        </ol>}
      </Panel>
    </div>
    {adding && <CreateTargetWizard mode={targets.data?.mode ?? 'mock'} channels={targets.data?.channels} leases={leases.data ?? []} leasesLoading={leases.loading && !leases.data} leasesError={leases.error}
      onClose={() => setAdding(false)} onCreated={(created, challenge) => {
        targets.reload(); jobs.reload();
        setChallengeById(current => {
          const next = { ...current };
          if (challenge) next[created.id] = challenge;
          else delete next[created.id];
          return next;
        });
      }} />}
  </>;
}

function ForwardTargetCard({ target, leases, mode, busy, challenge, onUpdate, onDelete, onTest, onVerify, onBind }: {
  target: OwnlineForwardTarget; leases: Map<string, OwnlineLease>; mode: 'mock' | 'real'; busy: boolean; challenge: Challenge | null;
  onUpdate: (input: { contentMode?: ContentMode; status?: 'ACTIVE' | 'PAUSED' }) => void; onDelete: () => void; onTest: () => void; onVerify: (code: string) => void; onBind: (input: { token: string; chatId: string }) => void;
}) {
  const [code, setCode] = useState('');
  const [token, setToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const status = STATUS[target.status];
  const channel = CHANNELS.find(item => item.value === target.channel);
  const lease = target.leaseId ? leases.get(target.leaseId) : undefined;
  const scope = target.scope === 'ALL' ? L('我的全部号码', 'All my numbers') : lease ? formatPhone(lease.number) : L('指定租约已不可用', 'Selected lease is unavailable');
  return <section className="oc-panel" aria-label={channel?.label ?? target.channel}>
    <div className="oc-detail-head"><div className="ol-row" style={{ justifyContent: 'space-between' }}><b>{channel?.label ?? target.channel}</b><Pill tone={status.tone}>{status.label}</Pill></div>
      <div className="ol-row" style={{ marginTop: 8, justifyContent: 'space-between', overflowWrap: 'anywhere' }}><span className="oc-mono">{target.destination || L('等待绑定', 'Waiting for binding')}</span><span className="ol-muted">{scope}</span></div>
      <p className="ol-muted" style={{ margin: '8px 0 0' }}>{contentLabels[target.contentMode]}</p>
    </div>
    {target.consecutiveFailures > 0 && <div className="oc-panel-body"><Notice tone={target.status === 'PAUSED' ? 'bad' : 'warn'}>{L(`连续失败 ${target.consecutiveFailures} 次`, `${target.consecutiveFailures} consecutive failures`)}{target.status === 'PAUSED' ? L('，目标当前已暂停。', '; the destination is currently paused.') : ''}</Notice></div>}
    {target.status === 'PENDING_VERIFY' && <div className="oc-panel-body ol-stack">
      {target.channel === 'EMAIL' && <>
        {challenge && <p className="ol-muted">{L('验证码有效至', 'Code expires')} {formatTime(challenge.expiresAt)}</p>}
        {mode === 'mock' && challenge?.mockCode && <Notice tone="warn">{L('仅模拟模式：邮箱挑战码', 'Mock-only email challenge code')} <code>{challenge.mockCode}</code></Notice>}
        <Field label={L('6 位验证码', '6-digit code')}><input className="ol-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} aria-label={L('邮箱验证码', 'Email verification code')} /></Field>
        <div className="ol-row"><Button size="sm" disabled={busy || code.length !== 6} onClick={() => onVerify(code)}>{busy ? L('正在验证…', 'Verifying…') : L('验证邮箱', 'Verify email')}</Button><Button size="sm" variant="ghost" disabled={busy} onClick={onTest}>{L('重新发送验证码', 'Resend code')}</Button></div>
      </>}
      {target.channel === 'TELEGRAM' && <>
        {mode === 'mock' ? <>
          <Notice tone="warn">{L('仅模拟模式：将聊天 ID 与一次性绑定令牌提交给本地模拟接口。', 'Mock-only: submit the chat ID and one-time token to the local bind control.')}</Notice>
          <Field label={L('一次性令牌', 'One-time token')}><input className="ol-input" value={token} onChange={event => setToken(event.target.value)} aria-label={L('Telegram 一次性令牌', 'Telegram one-time token')} /></Field>
          <Field label={L('聊天 ID', 'Chat ID')}><input className="ol-input" inputMode="numeric" value={chatId} onChange={event => setChatId(event.target.value.trim())} aria-label={L('Telegram 聊天 ID', 'Telegram chat ID')} /></Field>
          {challenge?.mockCode && <p className="ol-muted">{L('模拟绑定校验码', 'Mock bind check')} <code>{challenge.mockCode}</code></p>}
          <Button size="sm" disabled={busy || !token || !/^-?\d{1,20}$/.test(chatId)} onClick={() => onBind({ token, chatId })}>{busy ? L('正在绑定…', 'Binding…') : L('模拟绑定', 'Mock bind')}</Button>
        </> : challenge?.telegramUrl ? <TelegramBindLink url={challenge.telegramUrl} expiresAt={challenge.expiresAt} />
          : <div className="ol-row"><Button size="sm" disabled={busy} onClick={onTest}>{busy ? L('正在生成…', 'Generating…') : L('获取绑定链接', 'Get bind link')}</Button></div>}
      </>}
      {target.channel !== 'EMAIL' && target.channel !== 'TELEGRAM' && <div className="ol-row"><Button size="sm" disabled={busy} onClick={onTest}>{busy ? L('正在发送测试…', 'Sending test…') : L('发送测试并验证', 'Send test and verify')}</Button></div>}
    </div>}
    <div className="oc-panel-body ol-stack">
      {target.status !== 'DISABLED' && <div className="ol-field"><span>{L('转发内容', 'Forwarded content')}</span>
        <ContentOptions channel={target.channel} value={target.contentMode} disabled={busy} onChange={contentMode => onUpdate({ contentMode })} /></div>}
      {target.status === 'ACTIVE' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onUpdate({ status: 'PAUSED' })}>{L('暂停', 'Pause')}</Button>}
      {target.status === 'PAUSED' && <Button size="sm" disabled={busy} onClick={() => onUpdate({ status: 'ACTIVE' })}>{L('恢复', 'Resume')}</Button>}
      {target.status !== 'DISABLED' && <Button size="sm" variant="danger" disabled={busy} onClick={() => setDeleteOpen(true)}>{L('删除目标', 'Delete destination')}</Button>}
    </div>
    {deleteOpen && <Modal title={L('删除转发目标', 'Delete forwarding destination')} desc={L('删除后将停止向此目标转发。', 'Forwarding to this destination will stop after deletion.')} onClose={() => setDeleteOpen(false)} footer={<><Button variant="ghost" onClick={() => setDeleteOpen(false)}>{L('取消', 'Cancel')}</Button><Button variant="danger" disabled={busy} onClick={() => { setDeleteOpen(false); onDelete(); }}>{L('确认删除', 'Delete destination')}</Button></>}>
      <p>{channel?.label ?? target.channel} · <span className="oc-mono">{target.destination}</span></p>
    </Modal>}
  </section>;
}

function CreateTargetWizard({ mode, channels, leases, leasesLoading, leasesError, onClose, onCreated }: {
  mode: 'mock' | 'real'; channels?: OwnlineForwardChannel[]; leases: OwnlineLease[]; leasesLoading: boolean; leasesError: unknown; onClose: () => void; onCreated: (target: OwnlineForwardTarget, challenge: Challenge | null) => void;
}) {
  const [channel, setChannel] = useState<OwnlineForwardChannel | null>(null);
  const [destination, setDestination] = useState('');
  const [scope, setScope] = useState<'ALL' | 'LEASE'>('ALL');
  const [leaseId, setLeaseId] = useState('');
  const [contentMode, setContentMode] = useState<ContentMode>('CODE_ONLY');
  const [created, setCreated] = useState<OwnlineForwardCreate | null>(null);
  const [resendChallenge, setResendChallenge] = useState<Challenge | null>(null);
  const [code, setCode] = useState('');
  const [token, setToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const selectedChannel = CHANNELS.find(item => item.value === channel);
  const challenge = resendChallenge ?? (created ? { expiresAt: created.verification.expiresAt, mockCode: created.verification.mockCode } : null);
  const addressRequired = channel !== 'TELEGRAM';
  const valid = !!channel && (!addressRequired || destination.trim().length > 0) && (scope !== 'LEASE' || (!!leaseId && !leasesLoading && !leasesError));

  const create = async () => {
    if (!valid || !channel) return;
    setBusy(true); setError(null);
    try {
      const result = await api.createForwardTarget({ channel, destination: destination.trim(), scope, ...(scope === 'LEASE' ? { leaseId } : {}), contentMode });
      setCreated(result); setResendChallenge(null); onCreated(result.target, { expiresAt: result.verification.expiresAt, mockCode: result.verification.mockCode });
    } catch (failure) { setError(failure); }
    finally { setBusy(false); }
  };
  const verify = async () => {
    if (!created || code.length !== 6) return;
    setBusy(true); setError(null);
    try { const target = await api.verifyForwardTarget(created.target.id, { code }); setCreated(current => current ? { ...current, target } : current); onCreated(target, null); }
    catch (failure) { setError(failure); }
    finally { setBusy(false); }
  };
  const runTest = async () => {
    if (!created) return;
    setBusy(true); setError(null);
    try {
      const result: OwnlineForwardTest = await api.testForwardTarget(created.target.id);
      setCreated(current => current ? { ...current, target: result.target } : current);
      const nextChallenge = result.verification ? { expiresAt: result.verification.expiresAt, mockCode: result.verification.mockCode, telegramUrl: result.verification.telegramUrl ?? null } : null;
      setResendChallenge(nextChallenge); onCreated(result.target, nextChallenge);
    } catch (failure) { setError(failure); }
    finally { setBusy(false); }
  };
  // While an unbound Telegram target is open here, watch for the bot binding it.
  const waitingTelegram = mode === 'real' && created?.target.channel === 'TELEGRAM' && created.target.status === 'PENDING_VERIFY';
  const createdId = created?.target.id;
  useEffect(() => {
    if (!waitingTelegram || !createdId) return;
    const timer = window.setInterval(() => {
      void api.forwardTargets().then(list => {
        const target = list.items.find(item => item.id === createdId);
        if (target && target.status !== 'PENDING_VERIFY') { setCreated(current => current ? { ...current, target } : current); onCreated(target, null); }
      }).catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingTelegram, createdId]);
  const telegramUrl = resendChallenge?.telegramUrl ?? created?.verification.telegramUrl ?? null;
  const telegramExpires = resendChallenge?.telegramUrl ? resendChallenge.expiresAt : created?.verification.expiresAt ?? '';
  const bindToken = token || created?.verification.mockToken || '';
  const bindMock = async () => {
    if (!created || !bindToken || !/^-?\d{1,20}$/.test(chatId)) return;
    setBusy(true); setError(null);
    try { const target = await api.mockBindForwardTarget(created.target.id, { token: bindToken, chatId }); setCreated(current => current ? { ...current, target } : current); onCreated(target, null); }
    catch (failure) { setError(failure); }
    finally { setBusy(false); }
  };

  const footer = created ? <><Button variant="ghost" onClick={onClose}>{L('关闭', 'Close')}</Button>{created.target.status === 'ACTIVE' && <Pill tone="ok">{L('已验证', 'Verified')}</Pill>}</>
    : <><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button>{channel && <Button variant="ghost" onClick={() => setChannel(null)}>{L('上一步', 'Back')}</Button>}<Button disabled={!valid || busy} onClick={() => void create()}>{busy ? L('正在添加…', 'Adding…') : L('创建并验证', 'Create and verify')}</Button></>;
  return <Modal title={created ? L('验证转发目标', 'Verify destination') : L('添加转发目标', 'Add forwarding destination')} desc={created ? L('完成验证后才会开始转发。', 'Forwarding starts after verification.') : L('选择渠道，填写地址并选择适用号码。', 'Choose a channel, enter its destination and select which numbers it applies to.')}
    seal="转" onClose={onClose} footer={footer}>
    {!created ? !channel ? <>
      <p className="ol-muted">{L('第一步：选择一个转发渠道。', 'Step 1: Choose a forwarding channel.')}</p>
      <div className="ol-choice-grid">{CHANNELS.map(item => <button key={item.value} type="button" className="ol-choice" aria-pressed={channel === item.value} disabled={!!channels && !channels.includes(item.value)} onClick={() => { setChannel(item.value); setDestination(''); setContentMode(item.value === 'WEBHOOK' ? 'EVENT' : 'CODE_ONLY'); }}>
        <strong>{item.label}</strong><small>{channels && !channels.includes(item.value) ? L('暂未开放', 'Not available yet') : item.hint}</small></button>)}</div>
    </> : <div className="ol-stack">
      <p className="ol-muted">{L('第二步：填写转发地址和范围。', 'Step 2: Enter the destination and scope.')}</p>
      <Field label={channel === 'EMAIL' ? L('邮箱地址', 'Email address') : channel === 'TELEGRAM' ? L('绑定前可留空', 'Optional before binding') : channel === 'WEBHOOK' ? L('HTTPS 地址', 'HTTPS endpoint') : L('机器人 Webhook 地址', 'Bot webhook URL')} hint={channel === 'WEBHOOK' ? L('仅接受安全的 HTTPS 地址。密钥创建后只显示一次。', 'HTTPS only. The secret is shown once after creation.') : selectedChannel?.hint}>
        <input className="ol-input" type={channel === 'EMAIL' ? 'email' : channel === 'TELEGRAM' ? 'text' : 'url'} required={addressRequired} disabled={channel === 'TELEGRAM'} value={destination} onChange={event => setDestination(event.target.value)} placeholder={channel === 'TELEGRAM' ? L('创建后通过绑定链接关联聊天', 'Bind a chat using the link after creation') : ''} aria-label={channel === 'EMAIL' ? L('转发邮箱地址', 'Forwarding email') : L('转发目标地址', 'Forwarding destination')} />
      </Field>
      <label className="ol-field"><span>{L('适用范围', 'Apply to')}</span><select className="ol-select" value={scope} onChange={event => { setScope(event.target.value as 'ALL' | 'LEASE'); setLeaseId(''); }} aria-label={L('转发适用范围', 'Forwarding scope')}>
        <option value="ALL">{L('我的全部号码', 'All my numbers')}</option><option value="LEASE">{L('指定租约', 'One selected lease')}</option></select></label>
      {scope === 'LEASE' && <Field label={L('选择租约', 'Select lease')}>
        {leasesLoading ? <Loading label={L('正在读取号码…', 'Loading numbers…')} /> : leasesError ? <ErrorBox error={leasesError} /> : !leases.length ? <p className="ol-muted">{L('目前没有可选择的号码。', 'No numbers are available to select.')}</p> : <select className="ol-select" value={leaseId} onChange={event => setLeaseId(event.target.value)} aria-label={L('选择转发租约', 'Choose forwarding lease')}><option value="">{L('请选择', 'Select a number')}</option>{leases.filter(lease => lease.status !== 'RELEASED').map(lease => <option key={lease.id} value={lease.id}>{formatPhone(lease.number)} · {lease.status === 'HELD' ? L('保留期内不转发', 'No forwarding during retention') : L('租期内转发', 'Forward during paid term')}</option>)}</select>}
      </Field>}
      <div className="ol-field"><span>{L('转发内容', 'Forwarded content')}</span><ContentOptions channel={channel} value={contentMode} onChange={setContentMode} />
        <small>{contentMode === 'EVENT' ? L('推送带签名的 JSON，包含发件方、短信全文和识别出的验证码，适合程序接收。', 'Posts signed JSON with the sender, full text and recognized code, for programs to consume.') : contentMode === 'CODE_ONLY' ? L('没有识别出验证码时，只会提示有新短信，不发送全文。', 'If no code is recognized, only a new-message notice is sent; the full text is not included.') : L('会包含短信全文，请确认转发目标可信。', 'Includes the full SMS text; make sure you trust the destination.')}</small></div>
    </div> : <div className="ol-stack">
      <Pill tone={STATUS[created.target.status].tone}>{STATUS[created.target.status].label}</Pill>
      {created.target.status === 'ACTIVE' && <Notice tone="good">{L('目标已验证，可以接收租期内的转发。', 'Destination verified; it can receive forwarding during paid terms.')}</Notice>}
      {created.secret && <Notice tone="warn"><b>{L('创建密钥 · 仅显示一次', 'Creation secret · shown once')}</b><p className="oc-mono" style={{ overflowWrap: 'anywhere' }}>{created.secret}</p><CopyButton text={created.secret} label={L('复制密钥', 'Copy secret')} /></Notice>}
      {created.target.status === 'PENDING_VERIFY' && created.target.channel === 'EMAIL' && <>
        {challenge && <p className="ol-muted">{L('验证码有效至', 'Code expires')} {formatTime(challenge.expiresAt)}</p>}
        {mode === 'mock' && challenge?.mockCode && <Notice tone="warn">{L('仅模拟模式：邮箱挑战码', 'Mock-only email challenge code')} <code>{challenge.mockCode}</code></Notice>}
        <Field label={L('6 位验证码', '6-digit code')}><input className="ol-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} aria-label={L('邮箱验证码', 'Email verification code')} /></Field>
        <div className="ol-row"><Button disabled={busy || code.length !== 6} onClick={() => void verify()}>{busy ? L('正在验证…', 'Verifying…') : L('验证邮箱', 'Verify email')}</Button><Button variant="ghost" disabled={busy} onClick={() => void runTest()}>{L('重新发送验证码', 'Resend code')}</Button></div>
      </>}
      {created.target.status === 'PENDING_VERIFY' && created.target.channel === 'TELEGRAM' && <>
        {telegramUrl && <TelegramBindLink url={telegramUrl} expiresAt={telegramExpires} />}
        {mode === 'mock' && <div className="ol-stack"><Notice tone="warn">{L('仅模拟模式：以下控件调用本地模拟绑定接口，不连接 Telegram。', 'Mock-only: the following controls call the local bind endpoint and do not connect to Telegram.')}</Notice>
          {created.verification.mockToken && <Notice tone="info">{L('模拟绑定令牌', 'Mock bind token')} <code>{created.verification.mockToken}</code></Notice>}
          <Field label={L('一次性令牌', 'One-time token')}><input className="ol-input" value={token || created.verification.mockToken || ''} onChange={event => setToken(event.target.value)} aria-label={L('Telegram 一次性令牌', 'Telegram one-time token')} /></Field>
          <Field label={L('聊天 ID', 'Chat ID')}><input className="ol-input" inputMode="numeric" value={chatId} onChange={event => setChatId(event.target.value.trim())} aria-label={L('Telegram 聊天 ID', 'Telegram chat ID')} /></Field>
          <Button disabled={busy || !(token || created.verification.mockToken) || !/^-?\d{1,20}$/.test(chatId)} onClick={() => void bindMock()}>{busy ? L('正在绑定…', 'Binding…') : L('模拟绑定', 'Mock bind')}</Button>
        </div>}
        {mode === 'real' && <div className="ol-row"><Button size="sm" variant="ghost" disabled={busy} onClick={() => void runTest()}>{busy ? L('正在生成…', 'Generating…') : L('重新获取链接', 'Get a new link')}</Button><span className="ol-muted">{L('正在等待绑定…', 'Waiting for binding…')}</span></div>}
      </>}
      {created.target.status === 'PENDING_VERIFY' && ['WEBHOOK', 'FEISHU', 'WECOM'].includes(created.target.channel) && <>
        <p className="ol-muted">{L('发送测试消息并确认响应成功后，目标才会启用。', 'The destination activates after a successful test response.')}</p>
        <Button disabled={busy} onClick={() => void runTest()}>{busy ? L('正在发送测试…', 'Sending test…') : L('发送测试并验证', 'Send test and verify')}</Button>
      </>}
      {Boolean(error) && <Notice tone="bad">{errorText(error)}</Notice>}
    </div>}
    {Boolean(error) && !created && <Notice tone="bad">{errorText(error)}</Notice>}
  </Modal>;
}
