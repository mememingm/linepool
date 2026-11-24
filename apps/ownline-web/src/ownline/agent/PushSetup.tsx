import { BellRing, CheckCircle2, Circle, CircleDot } from 'lucide-react';
import type { OwnlineAgentPcWebhook } from '@linepool/contracts/ownline';
import { api } from '../api';
import { ErrorBox, Notice, formatTime, useLoad, useTitle } from '../ui';
import { PageHead, Panel, Pill, SkeletonRows, type Tone } from '../console/kit';
import { L } from '../i18n';

export type PushState = 'NO_CONNECTION' | 'SITE_OFF' | 'WAITING_PUSH' | 'OK';

/**
 * PinClode now pushes through one application-level webhook that the platform administrator configures; an agent only
 * authorizes the app to receive new SMS in PinClode. Pushes on a legacy per-account route also count as received.
 */
export function pushState(data: OwnlineAgentPcWebhook | null | undefined): PushState {
  const item = data?.item;
  if (!data || !item) return 'NO_CONNECTION';
  if (item.lastEventAt) return 'OK';
  if (!data.app.secretConfigured) return 'SITE_OFF';
  return 'WAITING_PUSH';
}

export const PUSH_LABEL: Record<PushState, { tone: Tone; label: string }> = {
  NO_CONNECTION: { tone: 'mute', label: L('先授权号码服务', 'Authorize the number service first') },
  SITE_OFF: { tone: 'mute', label: L('站点未开启短信推送', 'SMS push is off on this site') },
  WAITING_PUSH: { tone: 'warn', label: L('等待首条短信推送', 'Waiting for the first SMS push') },
  OK: { tone: 'ok', label: L('推送正常', 'Receiving pushes') },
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

/** Agent console page: authorize PinClode to push this account's new SMS to the site, then wait for the first push. */
export function PushSetupPage() {
  useTitle(L('短信推送', 'SMS push'));
  const hook = useLoad(signal => api.agentPcWebhook(signal), [], 5000);
  const item = hook.data?.item;
  const state = pushState(hook.data);
  const done = state === 'OK';

  return <>
    <PageHead eyebrow={L('工具', 'Tools')} title={L('短信推送', 'SMS push')}
      lead={L('开启后，你的号码一收到短信，PinClode 就会马上通知本站，买家几秒内就能看到验证码。不开启也能用，但只能靠定时拉取，会慢不少。', 'Once on, PinClode notifies this site the moment one of your numbers receives an SMS, so buyers see codes within seconds. Without it, messages still arrive via periodic polling, just more slowly.')}
      actions={item ? <Pill tone={PUSH_LABEL[state].tone}>{PUSH_LABEL[state].label}</Pill> : undefined} />
    {hook.error ? <ErrorBox error={hook.error} onRetry={hook.reload} /> : !hook.data ? <Panel><SkeletonRows rows={4} /></Panel>
      : !item ? <Panel><Notice tone="warn">{L('请先在「服务连接」授权你的 PinClode 账号，再回来开启短信推送。', 'Authorize your PinClode account under Service connection first, then come back here.')} <a href="/agent/connection">{L('去授权', 'Authorize')}</a></Notice></Panel>
      : <div className="ol-stack" style={{ gap: 12 }}>
        {state === 'SITE_OFF' && <Notice tone="warn">{L('平台还没有开启短信推送，暂时只能靠定时拉取收短信。开启后这里会提示你去 PinClode 授权。', 'The platform has not turned on SMS push yet, so messages arrive by polling for now. Once it is on, this page will ask you to authorize in PinClode.')}</Notice>}

        <Step n={1} status={done ? 'done' : state === 'SITE_OFF' ? 'todo' : 'current'} title={L('在 PinClode 授权接收新短信', 'Allow new SMS in PinClode')}>
          <ol style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
            <li>{L(`登录与本站相同的 PinClode 账号（${item.subject}），打开「应用服务 → 短信和彩信」。`, `Sign in to the same PinClode account used here (${item.subject}) and open Application services → SMS & MMS.`)}</li>
            <li>{L('确认接收方是本站，打开「接收新短信」授权。', 'Confirm this site is the receiver and turn on "Receive new SMS".')}</li>
          </ol>
          <small className="ol-muted">{L('不需要填写回调地址、签名密钥或创建 API Key。如果平台更换过推送地址，需要到 PinClode 重新授权一次。', 'No callback URL, signing secret or API key is needed. If the platform changes its push address, authorize again in PinClode.')}</small>
        </Step>

        <Step n={2} status={done ? 'done' : 'todo'} title={L('等待首条短信推送', 'Wait for the first SMS push')}>
          {done
            ? <Notice tone="good">{L(`已收到有效推送，配置完成。最近一次推送 ${formatTime(item.lastEventAt)}。`, `Verified push received — setup complete. Last push ${formatTime(item.lastEventAt)}.`)}</Notice>
            : <span className="ol-muted">{L('让此账号的一个号码收到短信，PinClode 会自动通知本站。收到有效推送后，这里会自动更新为“推送正常”。', 'When a number on this account receives an SMS, PinClode notifies this site automatically. This page updates to "Receiving pushes" after a verified push arrives.')}</span>}
        </Step>
      </div>}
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

