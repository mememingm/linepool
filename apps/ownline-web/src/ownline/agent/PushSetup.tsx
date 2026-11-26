import { useState } from 'react';
import { BellRing, CheckCircle2, Circle, CircleDot } from 'lucide-react';
import type { OwnlineAgentPcWebhook, OwnlinePcWebhook } from '@linepool/contracts/ownline';
import { ownlinePcWebhookCallbackInputSchema } from '@linepool/contracts/ownline';
import { api } from '../api';
import { Button, CopyButton, ErrorBox, Modal, Notice, formatTime, useLoad, useTitle } from '../ui';
import { PageHead, Panel, Pill, SkeletonRows, type Tone } from '../console/kit';
import { L } from '../i18n';

export type PushState = 'NO_CONNECTION' | 'NO_URL' | 'NO_SECRET' | 'WAITING_PUSH' | 'REJECTED' | 'OK';

/** Where the agent is in the four-step PinClode receive-webhook setup. */
export function pushState(item: OwnlinePcWebhook | null | undefined): PushState {
  if (!item) return 'NO_CONNECTION';
  if (!item.configured) return 'NO_URL';
  if (!item.secretSet) return 'NO_SECRET';
  const lastOk = [item.lastEventAt, item.lastTestAt].filter(Boolean).sort().pop() ?? null;
  if (item.lastRejectedAt && (!lastOk || item.lastRejectedAt > lastOk)) return 'REJECTED';
  return lastOk ? 'OK' : 'WAITING_PUSH';
}

export const PUSH_LABEL: Record<PushState, { tone: Tone; label: string }> = {
  NO_CONNECTION: { tone: 'mute', label: L('先授权号码服务', 'Authorize the number service first') },
  NO_URL: { tone: 'warn', label: L('未配置短信推送', 'SMS push not set up') },
  NO_SECRET: { tone: 'warn', label: L('等待填写签名密钥', 'Waiting for the signing secret') },
  WAITING_PUSH: { tone: 'warn', label: L('等待首条短信推送', 'Waiting for the first SMS push') },
  REJECTED: { tone: 'bad', label: L('推送被拒绝', 'Push rejected') },
  OK: { tone: 'ok', label: L('推送正常', 'Receiving pushes') },
};

const REJECT_HINT: Record<string, string> = {
  WEBHOOK_SIGNATURE_INVALID: L('签名对不上：OwnLine 里保存的密钥和 PinClode 显示的不一致，请重新复制密钥保存。', 'Signature mismatch: the saved secret differs from the one PinClode shows. Copy it again and save.'),
  WEBHOOK_SECRET_MISSING: L('还没有填写签名密钥，请完成第 3 步。', 'No signing secret saved yet — finish step 3.'),
  WEBHOOK_TIMESTAMP_INVALID: L('推送时间和服务器时间相差太大，请联系管理员核对时间，下一次短信推送会重新校验。', 'The push timestamp is too far off. Ask the administrator to check the clock; the next SMS push will be checked again.'),
};

type StepStatus = 'done' | 'current' | 'todo';
function Step({ n, status, title, children }: { n: number; status: StepStatus; title: string; children?: React.ReactNode }) {
  const Icon = status === 'done' ? CheckCircle2 : status === 'current' ? CircleDot : Circle;
  return <div className="oc-panel" data-step={status} style={{ padding: 16, display: 'grid', gridTemplateColumns: '28px 1fr', gap: 12, opacity: status === 'todo' ? 0.6 : 1,
    borderColor: status === 'current' ? 'var(--ol-seal)' : undefined }}>
    <Icon size={22} aria-hidden="true" style={{ color: status === 'done' ? 'var(--ol-good, #2f6b5e)' : status === 'current' ? 'var(--ol-seal)' : 'var(--ol-muted)' }} />
    <div className="ol-stack" style={{ gap: 8 }}><b>{L(`第 ${n} 步 · `, `Step ${n} · `)}{title}</b>{children}</div>
  </div>;
}

/** Agent console page: guide the agent through PinClode's receive-webhook setup, one step at a time. */
export function PushSetupPage() {
  useTitle(L('短信推送', 'SMS push'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [secret, setSecret] = useState('');
  const [removing, setRemoving] = useState(false);
  const [callbackDraft, setCallbackDraft] = useState<string | null>(null);
  const [callbackSaved, setCallbackSaved] = useState(false);
  const hook = useLoad(signal => api.agentPcWebhook(signal), [], 5000);
  const run = async (action: () => Promise<OwnlineAgentPcWebhook>) => {
    setBusy(true); setError(null);
    try { await action(); hook.reload(); } catch (failure) { setError(failure); } finally { setBusy(false); }
  };
  const item = hook.data?.item;
  const callbackValue = callbackDraft ?? item?.callbackUrl ?? '';
  const callbackInput = callbackValue.trim() || null;
  const callbackValid = ownlinePcWebhookCallbackInputSchema.safeParse({ callbackUrl: callbackInput }).success;
  const callbackDirty = callbackDraft !== null && callbackValue.trim() !== (item?.callbackUrl ?? '');
  const state = pushState(item);
  const order: PushState[] = ['NO_URL', 'NO_SECRET', 'WAITING_PUSH', 'OK'];
  const at = state === 'REJECTED' ? 2 : order.indexOf(state);
  const status = (step: number): StepStatus => at > step || state === 'OK' ? 'done' : at === step ? 'current' : 'todo';

  return <>
    <PageHead eyebrow={L('工具', 'Tools')} title={L('短信推送', 'SMS push')}
      lead={L('配置后，你的号码一收到短信，PinClode 就会马上通知本站，买家几秒内就能看到验证码。不配置也能用，但只能靠定时拉取，会慢不少。', 'Once set up, PinClode notifies this site the moment one of your numbers receives an SMS, so buyers see codes within seconds. Without it, messages still arrive via periodic polling, just more slowly.')}
      actions={item ? <Pill tone={PUSH_LABEL[state].tone}>{PUSH_LABEL[state].label}</Pill> : undefined} />
    {hook.error ? <ErrorBox error={hook.error} onRetry={hook.reload} /> : !hook.data ? <Panel><SkeletonRows rows={5} /></Panel>
      : !item ? <Panel><Notice tone="warn">{L('请先在「服务连接」授权你的 PinClode 账号，再回来配置短信推送。', 'Authorize your PinClode account under Service connection first, then come back here.')} <a href="/agent/connection">{L('去授权', 'Authorize')}</a></Notice></Panel>
      : <div className="ol-stack" style={{ gap: 12 }}>
        {!hook.data.keyConfigured && <Notice tone="bad">{L('站点还没开启短信推送功能，请联系平台管理员。', 'SMS push is not enabled on this site yet; contact the platform administrator.')}</Notice>}
        {!hook.data.publicBaseUrl && !item.callbackUrl?.startsWith('http') && <Notice tone="warn">{L('站点还没有配置公网地址，请在第 1 步填写完整的 Webhook 地址。', 'This site has no public address yet. Enter a complete webhook URL in step 1.')}</Notice>}
        {Boolean(error) && <ErrorBox error={error} />}

        <Step n={1} status={status(0)} title={L('设置你的回调地址', 'Set your callback URL')}>
          <label className="ol-field"><span>{L('Webhook 地址', 'Webhook URL')}</span>
            <input className="ol-input" type="url" value={callbackValue} placeholder="https://your-server.example/webhook" disabled={busy}
              onChange={event => { setCallbackDraft(event.target.value); setCallbackSaved(false); }} />
          </label>
          <div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button disabled={busy || !hook.data.keyConfigured || !callbackDirty || !callbackValid} onClick={() => void run(async () => {
              const result = await api.agentSavePcWebhookCallback(callbackInput);
              setCallbackDraft(result.item?.callbackUrl ?? ''); setCallbackSaved(true); return result;
            })}>{L('保存回调地址', 'Save callback URL')}</Button>
            {!item.configured && <Button variant="ghost" disabled={busy || !hook.data.keyConfigured} onClick={() => void run(api.agentIssuePcWebhookRoute)}>{L('生成默认地址', 'Generate default URL')}</Button>}
            {item.callbackUrl && !callbackDirty && <CopyButton text={item.callbackUrl} label={L('复制已保存地址', 'Copy saved URL')} />}
          </div>
          {callbackDirty && !callbackValid && <Notice tone="bad">{L('请输入完整的 http:// 或 https:// 地址，不能包含账号密码或 # 片段。', 'Enter a complete http:// or https:// URL without credentials or a # fragment.')}</Notice>}
          {callbackSaved && <Notice tone="good">{L('回调地址已保存，请在 PinClode 中同步更新。', 'Callback URL saved. Update it in PinClode too.')}</Notice>}
          <small className="ol-muted">{L('可以填写自己的接收地址；留空保存可恢复当前账号的默认地址。要在本站处理推送，填写的接收服务需要将请求转到本站。', 'Use your own receiving URL, or save an empty field to restore this account\'s default. To process pushes here, your receiving service must forward them to this site.')}</small>
        </Step>

        <Step n={2} status={status(1)} title={L('在 PinClode 里新建「接收 Webhook」', 'Create a receive webhook in PinClode')}>
          <ol style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
            <li>{L(`登录与本站相同的 PinClode 账号（${item.subject}），打开「API」页面。`, `Sign in to the same PinClode account used here (${item.subject}) and open the API page.`)}</li>
            <li>{L('找到「接收 Webhook」，把第 1 步的回调地址粘贴进去并保存。', 'Find "Receive webhook", paste the callback URL from step 1 and save.')}</li>
            <li>{L('保存后 PinClode 会显示一串「签名密钥」，复制它，只显示这一次。', 'PinClode then shows a signing secret once — copy it.')}</li>
          </ol>
          <small className="ol-muted">{L('不需要创建 API Key，也不需要配置「发送 Webhook」。', 'No API key or "send webhook" is needed.')}</small>
        </Step>

        <Step n={3} status={item.secretSet ? 'done' : item.configured ? 'current' : 'todo'} title={L('把签名密钥填到这里', 'Paste the signing secret here')}>
          {item.secretSet
            ? <span className="ol-muted">{L('密钥已加密保存。如果在 PinClode 重新生成了密钥，在这里重新填写即可。', 'Saved (encrypted). If you regenerate it in PinClode, paste the new one here.')}</span>
            : null}
          {item.configured && <div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input className="ol-input" type="password" autoComplete="off" placeholder={L('粘贴 PinClode 显示的签名密钥', 'Paste the signing secret from PinClode')} value={secret} onChange={event => setSecret(event.target.value)} style={{ minWidth: 280, flex: 1 }} />
            <Button disabled={busy || secret.trim().length < 8} onClick={() => void run(async () => { const result = await api.agentSavePcWebhookSecret(secret.trim()); setSecret(''); return result; })}>{item.secretSet ? L('更换密钥', 'Replace secret') : L('保存密钥', 'Save secret')}</Button>
          </div>}
        </Step>

        <Step n={4} status={state === 'OK' ? 'done' : item.secretSet ? 'current' : 'todo'} title={L('等待首条短信推送', 'Wait for the first SMS push')}>
          {state === 'OK'
            ? <Notice tone="good">{L('已收到有效推送，配置完成。', 'Verified push received — setup complete.')} {item.lastEventAt ? L(`最近一次推送 ${formatTime(item.lastEventAt)}。`, `Last push ${formatTime(item.lastEventAt)}.`) : L(`最近一次验证回调 ${formatTime(item.lastTestAt)}。`, `Last verified callback ${formatTime(item.lastTestAt)}.`)}</Notice>
            : state === 'REJECTED'
              ? <Notice tone="bad">{REJECT_HINT[item.lastRejectedReason ?? ''] ?? L(`推送被拒绝（${item.lastRejectedReason ?? ''}），请核对同一账号的回调地址和密钥，下一条短信推送时会重新校验。`, `Push rejected (${item.lastRejectedReason ?? ''}). Check that the callback URL and secret belong to the same account; the next SMS push will be checked again.`)}</Notice>
              : <span className="ol-muted">{L('让此账号的一个号码收到短信，PinClode 会自动通知本站。收到有效推送后，这里会自动更新为“推送正常”。', 'When a number on this account receives an SMS, PinClode automatically notifies this site. This page updates to "Receiving pushes" after a verified push arrives.')}</span>}
        </Step>

        {item.configured && <div><Button size="sm" variant="quiet" onClick={() => setRemoving(true)}>{L('停用短信推送', 'Turn off SMS push')}</Button></div>}
      </div>}
    {removing && <Modal title={L('停用短信推送', 'Turn off SMS push')} onClose={() => setRemoving(false)}
      footer={<><Button variant="ghost" onClick={() => setRemoving(false)}>{L('取消', 'Cancel')}</Button><Button variant="danger" disabled={busy} onClick={() => void run(api.agentRemovePcWebhook).then(() => setRemoving(false))}>{L('停用', 'Turn off')}</Button></>}>
      <Notice tone="warn">{L('停用后只能靠定时拉取收短信，会变慢。以后重新开启会生成新的回调地址，需要到 PinClode 重新填写。', 'Messages will then arrive by polling only (slower). Turning it back on issues a new callback URL that must be entered in PinClode again.')}</Notice>
    </Modal>}
  </>;
}

export type ChecklistItem = { key: string; done: boolean; title: string; desc: string; href: string };

/** First-run checklist on the agent overview; disappears once every step is done. */
export function SetupChecklist({ items }: { items: ChecklistItem[] }) {
  const left = items.filter(item => !item.done);
  if (!left.length) return null;
  const next = left[0]!;
  return <Panel title={L(`开店清单 · 还差 ${left.length} 步`, `Setup checklist · ${left.length} left`)} desc={L('按顺序完成，买家就能在你的店里租号并几秒收到验证码。', 'Finish these in order so buyers can rent from your shop and get codes within seconds.')}
    action={<a className="ol-btn ol-btn-primary ol-btn-sm" href={next.href}>{L('继续：', 'Next: ')}{next.title}</a>}>
    <ol className="ol-stack" style={{ listStyle: 'none', margin: 0, padding: 0, gap: 8 }}>
      {items.map((item, index) => { const Icon = item.done ? CheckCircle2 : item === next ? (item.key === 'push' ? BellRing : CircleDot) : Circle; return <li key={item.key}>
        <a href={item.href} className="ol-row" style={{ gap: 10, alignItems: 'flex-start', textDecoration: 'none', color: 'inherit', opacity: item.done ? 0.55 : 1 }}>
          <Icon size={18} aria-hidden="true" style={{ marginTop: 2, flex: 'none', color: item.done ? 'var(--ol-good, #2f6b5e)' : item === next ? 'var(--ol-seal)' : 'var(--ol-muted)' }} />
          <span><b style={{ textDecoration: item.done ? 'line-through' : undefined }}>{index + 1}. {item.title}</b><br /><small className="ol-muted">{item.desc}</small></span>
        </a></li>; })}
    </ol>
  </Panel>;
}

