import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { ForwardChannel as OwnlineForwardChannel, ForwardCreateResponse as OwnlineForwardCreate, ForwardJob as OwnlineForwardJob, ForwardTarget as OwnlineForwardTarget, StorefrontLease as OwnlineLease } from '@westripa/storefront-sdk';
import { api, errorText, isNotOpen } from '../../lib/api';
import { L } from '../../lib/i18n';
import { dateTimeText, phoneText } from '../../lib/format';
import { CopyButton } from '../../design/CodeCard';
import { Badge, ComingSoon, Dialog, EmptyState, Segmented, SkeletonRows } from '../../design/feedback';
import { IconForward } from '../../design/icons';
import { Button, Field, Label, Notice, SelectField } from '../../design/primitives';
import { ConsoleShell } from './ConsoleShell';
import { PageHead } from './PageHead';

/**
 * Code forwarding (task T1, backend 061). Duplex shows real delivery only: mock challenge codes and mock Telegram binding
 * stay out of this site. While the backend has forwarding disabled the page explains it is not open yet.
 */
type ContentMode = OwnlineForwardTarget['contentMode'];

const CHANNELS = (): { value: OwnlineForwardChannel; label: string; field: string; placeholder: string; hint: string }[] => [
  { value: 'TELEGRAM', label: 'Telegram', field: '', placeholder: '', hint: L('创建后会生成一次性绑定链接，在 Telegram 里打开并点"开始"即可。', 'We create a one-time link; open it in Telegram and press Start.') },
  { value: 'EMAIL', label: L('邮箱', 'Email'), field: L('邮箱地址', 'Email address'), placeholder: 'you@example.com', hint: L('会先给这个邮箱发 6 位验证码，验证后生效。', 'We email a 6-digit code to confirm the address first.') },
  { value: 'WEBHOOK', label: 'Webhook', field: L('HTTPS 地址', 'HTTPS URL'), placeholder: 'https://example.com/hooks/sms', hint: L('请求带 HMAC-SHA256 签名，密钥只在创建时显示一次。', 'Requests are HMAC-SHA256 signed. The secret is shown once.') },
  { value: 'FEISHU', label: L('飞书', 'Feishu'), field: L('飞书群机器人地址', 'Feishu bot URL'), placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/…', hint: L('发送一条测试消息验证。', 'Verified with a test message.') },
  { value: 'WECOM', label: L('企业微信', 'WeCom'), field: L('企业微信群机器人地址', 'WeCom bot URL'), placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…', hint: L('发送一条测试消息验证。', 'Verified with a test message.') },
];
const channelLabel = (channel: OwnlineForwardChannel) => CHANNELS().find(item => item.value === channel)?.label ?? channel;
const modeLabel = (mode: ContentMode) => mode === 'CODE_ONLY' ? L('只推验证码', 'Code only') : mode === 'FULL' ? L('短信全文', 'Full text') : L('JSON 事件', 'JSON event');
const modesFor = (channel: OwnlineForwardChannel): ContentMode[] => channel === 'WEBHOOK' ? ['EVENT', 'CODE_ONLY', 'FULL'] : ['CODE_ONLY', 'FULL'];
const STATUS: Record<OwnlineForwardTarget['status'], string> = {
  PENDING_VERIFY: L('待验证', 'Needs verification'), ACTIVE: L('已启用', 'Active'), PAUSED: L('已暂停', 'Paused'), DISABLED: L('已删除', 'Deleted'),
};
const JOB_STATUS: Record<OwnlineForwardJob['status'], string> = {
  PENDING: L('等待发送', 'Pending'), SENT: L('已发送', 'Sent'), RETRYING: L('重试中', 'Retrying'), FAILED: L('失败', 'Failed'), SKIPPED: L('已跳过', 'Skipped'),
};

export function Forwarding() {
  const [search] = useSearchParams();
  return <ConsoleShell>{leases => <ForwardingBody leases={leases.filter(lease => lease.status !== 'RELEASED')} initialLease={search.get('lease')} />}</ConsoleShell>;
}

function ForwardingBody({ leases, initialLease }: { leases: OwnlineLease[]; initialLease: string | null }) {
  const client = useQueryClient();
  const targets = useQuery({ queryKey: ['forward-targets'], queryFn: ({ signal }) => api.forwardTargets(signal), retry: false, refetchInterval: 30_000 });
  const open = targets.isSuccess && targets.data.mode === 'real';
  const jobs = useQuery({ queryKey: ['forward-jobs'], queryFn: ({ signal }) => api.forwardJobs(signal), enabled: open, refetchInterval: 30_000 });
  const refresh = () => { void client.invalidateQueries({ queryKey: ['forward-targets'] }); void client.invalidateQueries({ queryKey: ['forward-jobs'] }); };
  const notOpen = (targets.isError && isNotOpen(targets.error)) || (targets.isSuccess && targets.data.mode !== 'real');
  const live = targets.data?.items.filter(target => target.status !== 'DISABLED') ?? [];

  return (
    <div className="dx-page dx-console__main">
      <PageHead label={L('验证码转发', 'Forwarding')} title={L('验证码到了，直接推给你', 'Codes, pushed to you')}
        description={L('不用一直开着网页。只转发你付费时段里收到的短信，和页面上看到的一致；保号期间不转发。', 'No need to keep this page open. Only texts from your paid periods are forwarded — exactly what you see here. Nothing is forwarded while a number is only kept.')} />
      {targets.isPending ? <SkeletonRows rows={2} height={80} /> : null}
      {notOpen ? <ComingSoon>{L('转发功能正在接入，开放后可以在这里添加 Telegram、邮箱、Webhook、飞书和企业微信。第一版免费。', 'Forwarding is being connected. Once open you can add Telegram, email, webhooks, Feishu and WeCom here. Free in the first version.')}</ComingSoon> : null}
      {targets.isError && !notOpen ? <Notice role="alert">{errorText(targets.error)}</Notice> : null}

      {open ? (
        <div className="dx-forward">
          <AddTarget leases={leases} initialLease={initialLease} full={live.length >= 5} onCreated={refresh} />
          <section className="dx-panel">
            <header className="dx-panel__head"><span className="dx-label">{L('已添加的目标', 'Destinations')}</span><span className="dx-muted" style={{ fontSize: 13 }}>{live.length}/5</span></header>
            {live.length ? (
              <ul className="dx-rows">{live.map(target => <TargetRow key={target.id} target={target} leases={leases} onChanged={refresh} />)}</ul>
            ) : (
              <div className="dx-panel__body"><EmptyState title={L('还没有转发目标', 'No destinations yet')} mark={<IconForward size={28} />}>{L('添加并验证后，这里会显示每个目标的状态。', 'Verified destinations appear here with their status.')}</EmptyState></div>
            )}
          </section>
          <section className="dx-panel">
            <header className="dx-panel__head"><span className="dx-label">{L('最近 20 条转发', 'Latest 20 deliveries')}</span></header>
            {jobs.data?.length ? (
              <ul className="dx-rows">
                {jobs.data.slice(0, 20).map(job => (
                  <li key={job.id} className="dx-row">
                    <span className="dx-row__main"><span className="dx-row__title">{channelLabel(job.channel)} · {job.destination}</span>
                      <span className="dx-row__sub">{dateTimeText(job.sentAt ?? job.createdAt)}{job.lastError ? ` · ${job.lastError}` : ''}</span></span>
                    <span className="dx-row__end"><Badge tone={job.status === 'SENT' ? 'signal' : 'line'}>{JOB_STATUS[job.status]}</Badge></span>
                  </li>
                ))}
              </ul>
            ) : <div className="dx-panel__body"><span className="dx-muted">{L('暂无转发记录。这里只显示投递状态，不展示短信正文。', 'No deliveries yet. Only delivery status is shown here, never message text.')}</span></div>}
          </section>
        </div>
      ) : null}
    </div>
  );
}

function AddTarget({ leases, initialLease, full, onCreated }: { leases: OwnlineLease[]; initialLease: string | null; full: boolean; onCreated: () => void }) {
  const [channel, setChannel] = useState<OwnlineForwardChannel>('TELEGRAM');
  const [destination, setDestination] = useState('');
  const [scope, setScope] = useState(initialLease && leases.some(lease => lease.id === initialLease) ? initialLease : 'ALL');
  const [mode, setMode] = useState<ContentMode>('CODE_ONLY');
  const [created, setCreated] = useState<OwnlineForwardCreate | null>(null);
  const spec = CHANNELS().find(item => item.value === channel)!;
  const create = useMutation({
    mutationFn: () => api.createForwardTarget({
      channel, destination: channel === 'TELEGRAM' ? '' : destination.trim(),
      scope: scope === 'ALL' ? 'ALL' : 'LEASE', ...(scope === 'ALL' ? {} : { leaseId: scope }), contentMode: mode,
    }),
    onSuccess: value => { setCreated(value); setDestination(''); onCreated(); },
  });
  const pick = (value: OwnlineForwardChannel) => { setChannel(value); setDestination(''); setMode(value === 'WEBHOOK' ? 'EVENT' : 'CODE_ONLY'); };
  const ready = !full && (channel === 'TELEGRAM' || destination.trim().length > 0);
  return (
    <section className="dx-panel">
      <header className="dx-panel__head"><span className="dx-label">{L('添加转发目标', 'Add a destination')}</span><span className="dx-muted" style={{ fontSize: 13 }}>{L('最多 5 个', 'Up to 5')}</span></header>
      <div className="dx-panel__body">
        <div className="dx-channel-grid" role="radiogroup" aria-label={L('渠道', 'Channel')}>
          {CHANNELS().map(item => (
            <button key={item.value} type="button" role="radio" aria-checked={channel === item.value} className="dx-channel" onClick={() => pick(item.value)}>
              <span className="dx-channel__name">{item.label}</span>
            </button>
          ))}
        </div>
        {channel === 'TELEGRAM' ? <p style={{ margin: 0 }}>{spec.hint}</p>
          : <Field label={spec.field} placeholder={spec.placeholder} hint={spec.hint} value={destination} type={channel === 'EMAIL' ? 'email' : 'url'} onChange={event => setDestination(event.target.value)} />}
        <SelectField label={L('转发哪些号码', 'Which numbers')} value={scope} onChange={event => setScope(event.target.value)}>
          <option value="ALL">{L('我的全部号码', 'All my numbers')}</option>
          {leases.map(lease => <option key={lease.id} value={lease.id}>{phoneText(lease.number)}{lease.status === 'HELD' ? L('（保号中不转发）', ' (kept, not forwarded)') : ''}</option>)}
        </SelectField>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Label>{L('推送内容', 'Content')}</Label>
          <Segmented label={L('推送内容', 'Content')} value={mode} onChange={setMode} options={modesFor(channel).map(value => ({ value, label: modeLabel(value) }))} />
          <span className="dx-muted" style={{ fontSize: 13 }}>{mode === 'EVENT' ? L('推送带签名的 JSON，含发件方、全文和识别出的验证码，适合程序接收。', 'Signed JSON with sender, full text and recognized code, for programs.')
            : mode === 'CODE_ONLY' ? L('没识别出验证码时只提示有新短信，不发全文。', 'Without a recognized code, only a new-message notice is sent.')
              : L('会包含短信全文，请确认目标可信。', 'Includes the full text; make sure you trust the destination.')}</span>
        </div>
        {create.isError ? <Notice role="alert">{errorText(create.error)}</Notice> : null}
        <Button disabled={!ready || create.isPending} onClick={() => create.mutate()} style={{ alignSelf: 'flex-start' }}>
          {create.isPending ? L('正在添加', 'Adding') : channel === 'TELEGRAM' ? L('生成绑定链接', 'Create link') : channel === 'EMAIL' ? L('发送验证码', 'Send code') : L('添加', 'Add')}
        </Button>
        {full ? <span className="dx-muted" style={{ fontSize: 13 }}>{L('已经有 5 个目标了，删掉一个再添加。', 'You already have 5; delete one to add another.')}</span> : null}
      </div>
      <Dialog open={Boolean(created)} onClose={() => setCreated(null)} title={L('完成验证', 'Finish verification')}
        footer={<Button variant="outline" onClick={() => setCreated(null)}>{L('好的', 'Done')}</Button>}>
        {created?.secret ? (
          <Notice tone="signal">
            <span style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong>{L('签名密钥 · 只显示这一次', 'Signing secret · shown once')}</strong>
              <span className="dx-mono" style={{ overflowWrap: 'anywhere' }}>{created.secret}</span>
              <CopyButton text={created.secret} className="dx-btn--outline" label={L('复制密钥', 'Copy secret')} />
            </span>
          </Notice>
        ) : null}
        {created?.verification.telegramUrl ? (
          <p style={{ margin: 0 }}><a href={created.verification.telegramUrl} target="_blank" rel="noreferrer">{L('打开 Telegram 完成绑定', 'Open Telegram to link')}</a>
            <span className="dx-muted"> · {L(`${dateTimeText(created.verification.expiresAt)} 前有效`, `valid until ${dateTimeText(created.verification.expiresAt)}`)}</span></p>
        ) : null}
        <p className="dx-muted" style={{ margin: 0 }}>{created?.target.channel === 'EMAIL' ? L('验证码已发到邮箱，在目标列表里输入即可。', 'We emailed a code; enter it in the destination list.')
          : created?.target.channel === 'TELEGRAM' ? L('绑定后回到这里，目标会变成"已启用"。', 'Come back after linking; the destination turns Active.')
            : L('在目标列表里点"发送测试"，对方返回成功后启用。', 'Press “Send test” in the list; it activates on a successful response.')}</p>
      </Dialog>
    </section>
  );
}

function TargetRow({ target, leases, onChanged }: { target: OwnlineForwardTarget; leases: OwnlineLease[]; onChanged: () => void }) {
  const [code, setCode] = useState('');
  const [confirm, setConfirm] = useState(false);
  const act = useMutation({
    mutationFn: async (action: 'pause' | 'resume' | 'delete' | 'test' | 'verify' | ContentMode) => {
      if (action === 'pause') return api.updateForwardTarget(target.id, { status: 'PAUSED' });
      if (action === 'resume') return api.updateForwardTarget(target.id, { status: 'ACTIVE' });
      if (action === 'delete') return api.deleteForwardTarget(target.id);
      if (action === 'test') return api.testForwardTarget(target.id);
      if (action === 'verify') return api.verifyForwardTarget(target.id, { code });
      return api.updateForwardTarget(target.id, { contentMode: action });
    },
    onSuccess: () => { setCode(''); onChanged(); },
  });
  const lease = target.leaseId ? leases.find(item => item.id === target.leaseId) : undefined;
  const scope = target.scope === 'ALL' ? L('全部号码', 'All numbers') : lease ? phoneText(lease.number) : L('号码已不可用', 'Number unavailable');
  return (
    <li className="dx-row" style={{ flexWrap: 'wrap', gap: 12 }}>
      <span className="dx-row__main">
        <span className="dx-row__title">{channelLabel(target.channel)} · <span className="dx-mono" style={{ overflowWrap: 'anywhere' }}>{target.destination || L('等待绑定', 'Waiting to link')}</span></span>
        <span className="dx-row__sub">{scope} · {modeLabel(target.contentMode)}{target.consecutiveFailures ? L(` · 连续失败 ${target.consecutiveFailures} 次`, ` · ${target.consecutiveFailures} failures in a row`) : ''}</span>
      </span>
      <span className="dx-row__end" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Badge tone={target.status === 'ACTIVE' ? 'signal' : 'line'}>{STATUS[target.status]}</Badge>
        {target.status === 'PENDING_VERIFY' && target.channel === 'EMAIL' ? (
          <>
            <input className="dx-field__input" style={{ width: 110 }} inputMode="numeric" autoComplete="one-time-code" maxLength={6} aria-label={L('邮箱验证码', 'Email code')}
              value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="000000" />
            <Button disabled={code.length !== 6 || act.isPending} onClick={() => act.mutate('verify')}>{L('验证', 'Verify')}</Button>
            <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate('test')}>{L('重发', 'Resend')}</Button>
          </>
        ) : null}
        {target.status === 'PENDING_VERIFY' && target.channel !== 'EMAIL' && target.channel !== 'TELEGRAM'
          ? <Button disabled={act.isPending} onClick={() => act.mutate('test')}>{L('发送测试', 'Send test')}</Button> : null}
        {target.status === 'ACTIVE' ? <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate('pause')}>{L('暂停', 'Pause')}</Button> : null}
        {target.status === 'PAUSED' ? <Button disabled={act.isPending} onClick={() => act.mutate('resume')}>{L('恢复', 'Resume')}</Button> : null}
        {target.status !== 'PENDING_VERIFY' ? (
          <select className="dx-select" style={{ width: "auto" }} aria-label={L('推送内容', 'Content')} value={target.contentMode} disabled={act.isPending}
            onChange={event => act.mutate(event.target.value as ContentMode)}>
            {modesFor(target.channel).map(value => <option key={value} value={value}>{modeLabel(value)}</option>)}
          </select>
        ) : null}
        <Button variant="outline" disabled={act.isPending} onClick={() => setConfirm(true)}>{L('删除', 'Delete')}</Button>
      </span>
      {act.isError ? <span style={{ width: '100%' }}><Notice role="alert">{errorText(act.error)}</Notice></span> : null}
      <Dialog open={confirm} onClose={() => setConfirm(false)} title={L('删除这个转发目标？', 'Delete this destination?')}
        footer={<><Button variant="outline" onClick={() => setConfirm(false)}>{L('取消', 'Cancel')}</Button><Button onClick={() => { setConfirm(false); act.mutate('delete'); }}>{L('删除', 'Delete')}</Button></>}>
        <p style={{ margin: 0 }}>{L('删除后不再向它转发。', 'Forwarding to it stops.')} <span className="dx-mono">{target.destination}</span></p>
      </Dialog>
    </li>
  );
}
