import { useEffect, useMemo } from 'react';
import { Bell, Globe, Mail, ShieldCheck } from 'lucide-react';
import { PublicLayout } from './PublicLayout';
import { BrandSymbol } from '../BrandMark';
import { Card, CopyButton, LinkButton, useTitle } from '../ui';
import { captureInvite, pendingInvite } from '../invite';
import { L } from '../i18n';
import { SUPPORT } from '../SupportLink';

const INVITE_RE = /^[A-Z0-9]{4,16}$/;

function readInviteCode() {
  const fromUrl = new URLSearchParams(window.location.search).get('invite')?.trim().toUpperCase();
  if (fromUrl && INVITE_RE.test(fromUrl)) return fromUrl;
  return pendingInvite();
}

/** Public workspace access & mobile store status page: /get */
export default function GetApp() {
  useTitle(L('云端工作台与移动端说明', 'Web Console & Mobile Access'));
  useEffect(() => { captureInvite(); }, []);
  const code = useMemo(() => readInviteCode(), []);
  const registerHref = code ? `/register?invite=${encodeURIComponent(code)}` : '/register';

  const highlights = [
    { icon: Globe, title: L('全平台浏览器直接访问', 'Works in any modern browser'), text: L('无需安装本地包，桌面端与手机浏览器打开即可管理美区云端工作号码与消息收件箱。', 'Manage your US cloud business numbers and message inbox from desktop or mobile browsers with no local install required.') },
    { icon: Mail, title: L('支持邮件与 Webhook 实时转发', 'Email & webhook notifications'), text: L('新业务通知可自动同步至指定企业邮箱或协作工具，随时随地查收。', 'Automatically forward incoming business messages to your team email or internal collaboration tools.') },
    { icon: Bell, title: L('官方应用商店客户端筹备中', 'Official app store release coming soon'), text: L('移动客户端正按官方商店审核规范筹备上架，上架前请直接使用安全网页工作台。', 'Our mobile clients are being prepared for official app store listings. Use the secure web console in the meantime.') },
    { icon: ShieldCheck, title: L('需要协助请联系官方邮件客服', 'Dedicated email support'), text: L(`客服邮箱 ${SUPPORT.email}（${SUPPORT.hoursZh}）。`, `Email ${SUPPORT.email} (${SUPPORT.hoursEn}).`) },
  ];

  return <PublicLayout active="app">
    <main className="ol-main ol-narrow">
      <Card>
        <div className="ol-get-hero">
          <div className="ol-get-main">
            <div className="ol-row" style={{ gap: 12 }}>
              <BrandSymbol size={44} />
              <div>
                <h1 style={{ fontSize: 'clamp(24px, 4vw, 32px)', lineHeight: 1.15 }}>{L('OwnLine 云端工作台', 'OwnLine Cloud Workspace')}</h1>
                <p className="ol-muted" style={{ marginTop: 4 }}>{L('美区云端工作号码与消息收件箱 SaaS，打开网页即可使用。', 'Cloud US business numbers and message inbox SaaS — ready in your browser.')}</p>
              </div>
            </div>
            <ul className="ol-get-list">
              {highlights.map(item => <li key={item.title}><item.icon size={18} aria-hidden="true" /><div><b>{item.title}</b><p>{item.text}</p></div></li>)}
            </ul>
            <div className="ol-row" style={{ flexWrap: 'wrap', gap: 12, marginTop: 4 }}>
              <LinkButton href="/buy" size="lg">{L('查看套餐与价格', 'View plans & pricing')}</LinkButton>
              <a className="ol-btn ol-btn-ghost ol-btn-lg" href={registerHref}>{L('注册 / 登录网页工作台', 'Sign up / Open web console')}</a>
            </div>
            {code && (
              <div className="ol-row" style={{ gap: 8, fontSize: 13 }}>
                <span className="ol-muted">{L('邀请码', 'Invite code')} <strong className="ol-mono" style={{ color: 'var(--ol-text)', letterSpacing: '0.06em' }}>{code}</strong></span>
                <CopyButton text={code} />
              </div>
            )}
          </div>
        </div>
      </Card>
    </main>
  </PublicLayout>;
}
