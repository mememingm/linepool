import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { ArrowLeft, Check, Copy, Download, ShieldCheck, Smartphone } from 'lucide-react';
import { PublicLayout } from './PublicLayout';
import { BrandSymbol, BrandWord } from '../BrandMark';
import { IS_DUPLEX } from '../brand';
import { Button, Card, CopyButton, LinkButton, useTitle } from '../ui';
import { captureInvite, pendingInvite } from '../invite';
import { track } from '../analytics';
import { L, LANG, setLang } from '../i18n';
import { navigate } from '../../app/router';
import './noonping-public.css';

const INVITE_RE = /^[A-Z0-9]{4,16}$/;
const APK_URL = '/download/android/OwnLine-latest.apk';
const SUPPORT_EMAIL = 'support@noonping.com';

function readInviteCode() {
  const fromUrl = new URLSearchParams(window.location.search).get('invite')?.trim().toUpperCase();
  if (fromUrl && INVITE_RE.test(fromUrl)) return fromUrl;
  return pendingInvite();
}

function onSpaNav(event: MouseEvent<HTMLAnchorElement>, href: string) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(href, false, true);
}

function NoonPingGetApp() {
  useTitle(L('云端工作台与客户端说明', 'Workspace & Mobile Access'));
  useEffect(() => { captureInvite(); }, []);

  const code = useMemo(() => readInviteCode(), []);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const handleCopyInvite = async () => {
    if (!code) return;
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(code);
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      setCopiedInvite(false);
    }
  };

  return (
    <div className="np-page">
      <div className="np-sky-clouds" aria-hidden="true" />

      <header className="np-header" data-scrolled="true">
        <div className="np-container">
          <div className="np-header-inner">
            <a href="/" className="np-brand" onClick={e => onSpaNav(e, '/')}>
              <span className="np-brand-mark" aria-hidden="true">
                <BrandSymbol size={20} small />
              </span>
              <span><BrandWord /></span>
            </a>

            <div className="np-header-actions">
              <a href="/" className="np-btn np-btn-ghost np-btn-sm" onClick={e => onSpaNav(e, '/')}>
                <ArrowLeft size={14} aria-hidden="true" />
                {L('返回官网首页', 'Back to Home')}
              </a>

              <button
                type="button"
                className="np-lang-btn"
                onClick={() => setLang(LANG === 'zh' ? 'en' : 'zh')}
                aria-label={LANG === 'zh' ? 'Switch to English' : '切换到中文'}
              >
                {LANG === 'zh' ? 'EN' : '中文'}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="np-get-main">
        <div className="np-container-narrow">
          <section className="np-glass np-get-card">
            <div className="np-eyebrow" style={{ marginBottom: 0 }}>
              <ShieldCheck size={14} aria-hidden="true" />
              <span>{L('NoonPing 移动端官方应用商店上架筹备中 · 全程 TLS 加密传输', 'NoonPing Mobile App Store Release in Preparation · TLS Encrypted')}</span>
            </div>

            <div style={{ display: 'grid', gap: 10, maxWidth: 540 }}>
              <h1 className="np-section-title">
                {L('NoonPing 云端工作台与客户端说明', 'NoonPing Workspace & Mobile Access')}
              </h1>
              <p className="np-section-desc" style={{ marginTop: 0 }}>
                {L(
                  '美区云端工作号码与双向商务消息工作台 SaaS。移动端正在按官方应用商店审核规范准备上架，审核期间暂不提供网页侧载安装包下载，请浏览公开套餐或通过官方邮件客服开通。',
                  'Cloud US business numbers and two-way messaging SaaS. Our mobile client is being prepared for official app store release; direct APK sideloading is paused during review. Browse transparent plans or contact email support to get started.'
                )}
              </p>
            </div>

            {code && (
              <div className="np-invite-box">
                <div className="np-invite-row">
                  <div>
                    <div style={{ fontSize: 12, color: '#bfdbfe' }}>
                      {L('已识别好友邀请码', 'Invite code detected')}
                    </div>
                    <div className="np-invite-code np-mono">{code}</div>
                  </div>
                  <button type="button" className="np-otp-copy" onClick={handleCopyInvite}>
                    {copiedInvite ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                    {copiedInvite ? L('已复制', 'Copied') : L('复制邀请码', 'Copy code')}
                  </button>
                </div>
                <div style={{ fontSize: 12.5, color: '#cbd5e1' }}>
                  {L(
                    '请保留上方邀请码，开通工作台或联系客服时提供即可绑定。',
                    'Keep the invite code above and include it when setting up your workspace.'
                  )}
                </div>
              </div>
            )}

            <div className="np-get-actions">
              <a href="/#pricing" className="np-btn np-btn-primary np-btn-lg">
                {L('查看公开 USD 套餐定价', 'View Transparent USD Pricing')}
              </a>
              <a href={`mailto:${SUPPORT_EMAIL}`} className="np-btn np-btn-ghost np-btn-lg">
                {L(`联系客服开通 (${SUPPORT_EMAIL})`, `Contact Support (${SUPPORT_EMAIL})`)}
              </a>
              <p style={{ fontSize: 13, color: '#94a3b8', margin: 0 }}>
                {L('服务时间：周一至周日 09:00–21:00 (UTC+8)，工作日 24 小时内响应。', 'Support hours: Mon–Sun 09:00–21:00 (UTC+8), response within 24 hours on business days.')}
              </p>
            </div>
          </section>

          <section className="np-steps-grid" aria-label={L('开通与使用流程', 'Onboarding steps')}>
            <article className="np-glass np-step-card">
              <span className="np-step-num np-mono">1</span>
              <h3>{L('选择公开 USD 订阅方案', 'Choose a Transparent USD Plan')}</h3>
              <p>
                {L(
                  '在首页对比 5 档云端商务通信方案（30–365 天透明美元标价，无隐藏自动续费）。',
                  'Compare all 5 cloud business communication tiers on our homepage (30–365 days in USD, no hidden auto-renewal).'
                )}
              </p>
            </article>

            <article className="np-glass np-step-card">
              <span className="np-step-num np-mono">2</span>
              <h3>{L('在线安全支付或人工银行转账', 'Secure Payment or Bank Transfer')}</h3>
              <p>
                {L(
                  '通过页面展示的在线安全支付通道完成结算，或联系 support@noonping.com 获取企业/老客户银行转账续费协助。',
                  'Settle via available secure online payment channels, or email support@noonping.com for returning/business bank transfer assistance.'
                )}
              </p>
            </article>

            <article className="np-glass np-step-card">
              <span className="np-step-num np-mono">3</span>
              <h3>{L('开通美区工作号码并开始协作', 'Activate Your US Cloud Number')}</h3>
              <p>
                {L(
                  '挑选 55+ 美国商业城市区号，立即开启云端消息收件箱、双向美语沟通与团队协作。',
                  'Pick from 55+ US business area codes and begin using your cloud inbox, two-way SMS, and team workspace.'
                )}
              </p>
            </article>
          </section>
        </div>
      </main>

      <footer className="np-footer">
        <div className="np-container">
          <div className="np-footer-top">
            <div className="np-footer-brand">
              <a href="/" className="np-brand" onClick={e => onSpaNav(e, '/')}>
                <span className="np-brand-mark" aria-hidden="true">
                  <BrandSymbol size={18} small />
                </span>
                <span><BrandWord /></span>
              </a>
              <p>
                {L(
                  '面向出海个人与跨境企业团队的美区云端工作号码与双向商务消息 SaaS 订阅平台（透明美元定价，无隐藏自动续费）。',
                  'Cloud US business number hosting and two-way messaging SaaS for cross-border professionals and teams (transparent USD pricing, no hidden auto-billing).'
                )}
              </p>
            </div>

            <nav className="np-footer-links" aria-label={L('页脚链接', 'Footer links')}>
              <a href="/" onClick={e => onSpaNav(e, '/')}>{L('官网首页', 'Home')}</a>
              <a href="/terms" onClick={e => onSpaNav(e, '/terms')}>{L('服务条款', 'Terms of Service')}</a>
              <a href="/privacy" onClick={e => onSpaNav(e, '/privacy')}>{L('隐私政策', 'Privacy Policy')}</a>
              <a href="/refund" onClick={e => onSpaNav(e, '/refund')}>{L('退款政策', 'Refund Policy')}</a>
            </nav>
          </div>

          <div className="np-footer-bottom">
            <span>© {new Date().getFullYear()} NoonPing. {L('保留所有权利。', 'All rights reserved.')}</span>
            <span>
              {L('客服邮箱：', 'Support: ')}
              <a className="np-footer-mail" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}

/** Public Android download landing page: /get?invite=CODE */
export default function GetApp() {
  if (IS_DUPLEX) return <NoonPingGetApp />;
  return <OwnLineGetApp />;
}

function OwnLineGetApp() {
  useTitle(L('下载 App', 'Download App'));
  useEffect(() => { captureInvite(); }, []);

  const code = useMemo(() => readInviteCode(), []);
  const isIOS = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const [downloading, setDownloading] = useState(false);

  const webHref = code ? `/?invite=${encodeURIComponent(code)}` : '/';

  const handleDownload = () => {
    setDownloading(true);
    window.location.assign(code ? `/api/ownline/app/android.apk?invite=${encodeURIComponent(code)}` : APK_URL);
    window.setTimeout(() => setDownloading(false), 2000);
  };

  return <PublicLayout>
    <main className="ol-main ol-narrow">
      <Card>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 18, paddingBlock: 16 }}>
          <BrandSymbol size={52} />
          <div style={{ display: 'grid', gap: 6 }}>
            <h1 style={{ fontSize: 'clamp(22px, 5vw, 30px)', lineHeight: 1.2 }}>
              {L('OwnLine · 美区云端工作号码与消息收件箱', 'OwnLine · US cloud business numbers & inbox')}
            </h1>
            <p className="ol-muted">
              {L('专属美区云端工作号码，实时接收业务通知与短信', 'Dedicated US cloud numbers with real-time business SMS')}
            </p>
          </div>

          <div style={{ width: '100%', maxWidth: 340, display: 'grid', gap: 12, marginTop: 6 }}>
            {isIOS ? (
              <LinkButton href={webHref} size="lg">
                <Smartphone size={18} aria-hidden="true" />
                {L('iPhone 暂不支持，请在网页上注册', 'iPhone not supported yet — sign up on the web')}
              </LinkButton>
            ) : (
              <Button size="lg" onClick={handleDownload} disabled={downloading}>
                <Download size={18} aria-hidden="true" />
                {downloading ? L('正在开始下载…', 'Starting download…') : L('下载 Android App', 'Download Android App')}
              </Button>
            )}

            {code && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontSize: 13 }}>
                <span className="ol-muted">
                  {L('邀请码', 'Invite code')}{' '}
                  <strong className="ol-mono" style={{ color: 'var(--ol-text)', letterSpacing: '0.06em' }}>{code}</strong>
                </span>
                <CopyButton text={code} />
              </div>
            )}
          </div>

          {!isIOS && (
            <p style={{ marginTop: 4, fontSize: 14 }}>
              <a href={webHref}>{L('在网页上注册', 'Sign up on the web')}</a>
            </p>
          )}
        </div>
      </Card>
    </main>
  </PublicLayout>;
}
