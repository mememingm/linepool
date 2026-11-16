import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { OwnlineLease } from '@linepool/contracts/ownline';
import { L } from '../../lib/i18n';
import { phoneText } from '../../lib/format';
import { Bubble } from '../../design/Bubble';
import { ComingSoon, EmptyState, Segmented, Switch } from '../../design/feedback';
import { IconApi, IconContacts, IconForward, IconTeam } from '../../design/icons';
import { Button, Field, Label, SelectField } from '../../design/primitives';
import { ConsoleShell } from './ConsoleShell';
import { PageHead } from './PageHead';

/* ---------------------------------------------------------------- forwarding (task T1: UI complete, backend pending) */
type Channel = 'TELEGRAM' | 'EMAIL' | 'WEBHOOK' | 'FEISHU' | 'WECOM';

const CHANNELS = (): { value: Channel; label: string; field: string; placeholder: string; hint: string }[] => [
  { value: 'TELEGRAM', label: 'Telegram', field: L('绑定方式', 'How to link'), placeholder: '', hint: L('点击下一步会生成一次性绑定链接，在 Telegram 里打开并点"开始"即可，15 分钟内有效。', 'We generate a one-time link; open it in Telegram and press Start within 15 minutes.') },
  { value: 'EMAIL', label: L('邮箱', 'Email'), field: L('邮箱地址', 'Email address'), placeholder: 'you@example.com', hint: L('会先给这个邮箱发 6 位验证码，验证后生效。', 'We email a 6-digit code to confirm the address first.') },
  { value: 'WEBHOOK', label: 'Webhook', field: L('HTTPS 地址', 'HTTPS URL'), placeholder: 'https://example.com/hooks/sms', hint: L('请求带 X-Signature（HMAC-SHA256）。密钥只在创建时显示一次。', 'Requests carry X-Signature (HMAC-SHA256). The secret is shown once.') },
  { value: 'FEISHU', label: L('飞书', 'Feishu'), field: L('飞书群机器人地址', 'Feishu bot URL'), placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/…', hint: L('在飞书群设置里添加自定义机器人，复制它的地址。', 'Add a custom bot in the Feishu group settings and paste its URL.') },
  { value: 'WECOM', label: L('企业微信', 'WeCom'), field: L('企业微信群机器人地址', 'WeCom bot URL'), placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…', hint: L('在企业微信群里添加群机器人，复制它的地址。', 'Add a group bot in WeCom and paste its URL.') },
];

export function Forwarding() {
  const [search] = useSearchParams();
  return <ConsoleShell>{leases => <ForwardingBody leases={leases.filter(lease => lease.status !== 'RELEASED')} initialLease={search.get('lease')} />}</ConsoleShell>;
}

function ForwardingBody({ leases, initialLease }: { leases: OwnlineLease[]; initialLease: string | null }) {
  const [channel, setChannel] = useState<Channel>('TELEGRAM');
  const [scope, setScope] = useState(initialLease ?? 'ALL');
  const [mode, setMode] = useState<'CODE_ONLY' | 'FULL'>('CODE_ONLY');
  const [quiet, setQuiet] = useState(false);
  const spec = CHANNELS().find(item => item.value === channel)!;
  return (
    <div className="dx-page dx-console__main">
      <PageHead label={L('验证码转发', 'Forwarding')} title={L('验证码到了，直接推给你', 'Codes, pushed to you')}
        description={L('不用一直开着网页。只转发你付费时段里收到的短信，和页面上看到的一致。', 'No need to keep this page open. Only texts from your paid periods are forwarded — exactly what you see here.')} />
      <ComingSoon>{L('转发功能正在接入，下面的设置开放后即可保存。第一版免费。', 'Forwarding is being connected; settings can be saved once it opens. Free in the first version.')}</ComingSoon>

      <div className="dx-forward">
        <section className="dx-panel">
          <header className="dx-panel__head"><span className="dx-label">{L('添加转发目标', 'Add a destination')}</span><span className="dx-muted" style={{ fontSize: 13 }}>{L('最多 5 个', 'Up to 5')}</span></header>
          <div className="dx-panel__body">
            <div className="dx-channel-grid" role="radiogroup" aria-label={L('渠道', 'Channel')}>
              {CHANNELS().map(item => (
                <button key={item.value} type="button" role="radio" aria-checked={channel === item.value} className="dx-channel" onClick={() => setChannel(item.value)}>
                  <span className="dx-channel__name">{item.label}</span>
                </button>
              ))}
            </div>
            {channel === 'TELEGRAM' ? <p style={{ margin: 0 }}>{spec.hint}</p> : <Field label={spec.field} placeholder={spec.placeholder} hint={spec.hint} disabled />}
            <SelectField label={L('转发哪些号码', 'Which numbers')} value={scope} onChange={event => setScope(event.target.value)}>
              <option value="ALL">{L('我的全部号码', 'All my numbers')}</option>
              {leases.map(lease => <option key={lease.id} value={lease.id}>{phoneText(lease.number)}</option>)}
            </SelectField>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Label>{L('推送内容', 'Content')}</Label>
              <Segmented label={L('推送内容', 'Content')} value={mode} onChange={setMode} options={[{ value: 'CODE_ONLY', label: L('只推验证码', 'Code only') }, { value: 'FULL', label: L('短信全文', 'Full text') }]} />
            </div>
            <Switch checked={quiet} onChange={setQuiet} label={L('合并刷屏', 'Batch bursts')} description={L('每小时超过 60 条时合并成一条"还有 N 条新短信"。', 'Over 60 per hour are merged into one summary.')} />
            <Button disabled style={{ alignSelf: 'flex-start' }}>{channel === 'TELEGRAM' ? L('生成绑定链接', 'Create link') : L('发送验证', 'Send verification')}</Button>
          </div>
        </section>

        <section className="dx-panel">
          <header className="dx-panel__head"><span className="dx-label">{L('推送预览', 'Preview')}</span></header>
          <div className="dx-panel__body dx-forward__preview">
            <span className="dx-muted" style={{ fontSize: 13 }}>{spec.label}</span>
            <Bubble direction="in" time="14:16" body={mode === 'CODE_ONLY' ? L('尾号 0147 · 来自 22395\n验证码 482913', 'Ending 0147 · from 22395\nCode 482913') : L('尾号 0147 · 来自 22395\n你的验证码是 482913，5 分钟内有效。', 'Ending 0147 · from 22395\nYour code is 482913, valid for 5 minutes.')} code="482913" />
            <span className="dx-muted" style={{ fontSize: 13 }}>{L('预览为示意，推送里不带站点品牌。没识别出验证码时，"只推验证码"会改为提示"收到新短信"。', 'Illustrative preview; pushes carry no site branding.')}</span>
          </div>
        </section>
      </div>

      <section className="dx-panel">
        <header className="dx-panel__head"><span className="dx-label">{L('已添加的目标', 'Destinations')}</span></header>
        <div className="dx-panel__body"><EmptyState title={L('还没有转发目标', 'No destinations yet')} mark={<IconForward size={28} />}>{L('添加并验证后，这里会显示每个目标的状态和最近 20 条转发记录。', 'Verified destinations appear here with their status and last 20 deliveries.')}</EmptyState></div>
      </section>
    </div>
  );
}

/* ---------------------------------------------------------------- contacts, teams, API (placeholders only) */
function Placeholder({ label, title, description, icon, points }: { label: string; title: string; description: string; icon: ReactNode; points: string[] }) {
  return (
    <ConsoleShell>
      {() => (
        <div className="dx-page dx-console__main" style={{ maxWidth: 960 }}>
          <PageHead label={label} title={title} description={description} />
          <ComingSoon />
          <section className="dx-panel">
            <div className="dx-panel__body" style={{ flexDirection: 'row', gap: 24, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <span className="dx-action__icon" style={{ width: 64, height: 64 }}>{icon}</span>
              <ul className="dx-checklist">{points.map(point => <li key={point}>{point}</li>)}</ul>
            </div>
          </section>
        </div>
      )}
    </ConsoleShell>
  );
}

export function Contacts() {
  return <Placeholder label={L('通讯录', 'Contacts')} title={L('给常联系的人起个名字', 'Name the people you text')} icon={<IconContacts size={32} />}
    description={L('发短信功能开放后，通讯录会和对话打通。', 'Contacts connect with conversations once sending opens.')}
    points={[L('把号码存成联系人，对话里显示名字而不是号码', 'Save numbers as contacts; conversations show names'), L('从对话一键保存对方号码', 'Save a sender straight from a conversation'), L('按联系人搜索往来短信', 'Search conversations by contact'), L('导入、导出 CSV', 'Import and export CSV')]} />;
}

export function Team() {
  return <Placeholder label={L('团队版', 'Teams')} title={L('几十个号码，一个团队一起管', 'Many numbers, one team')} icon={<IconTeam size={32} />}
    description={L('适合工作室和小团队：自己用号，不转卖。', 'For studios and small teams that use their own numbers.')}
    points={[L('子账号与权限：谁能看哪些号码', 'Sub-accounts and permissions per number'), L('批量续租、批量加购短信包', 'Bulk renewals and message packs'), L('统一的转发规则', 'Shared forwarding rules'), L('团队积分账户与用量报表', 'Team points and usage reports')]} />;
}

export function ApiAccess() {
  return <Placeholder label={L('API 接入', 'API')} title={L('用程序取验证码', 'Fetch codes from code')} icon={<IconApi size={32} />}
    description={L('给开发者：在自己的系统里直接拿到验证码。', 'For developers: get codes straight into your own systems.')}
    points={[L('个人 API 密钥，可随时作废', 'Personal API keys you can revoke'), L('拉取最新验证码、按号码查询短信', 'Fetch the latest code or messages by number'), L('Webhook 实时推送，带签名', 'Signed webhooks in real time'), L('调用量与限流说明', 'Usage and rate limits')]} />;
}
