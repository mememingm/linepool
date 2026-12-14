import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import qrcode from 'qrcode-generator';
import { ArrowLeft, Bell, Check, Copy, Download, ShieldCheck, Smartphone, Wallet } from 'lucide-react';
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
const NOONPING_APK_URL = '/download/android/NoonPing-latest.apk';
const SUPPORT_EMAIL = 'support@noonping.com';

type Latest = { versionName: string; versionCode: number };
type AppManifest = { version?: string; size?: number; notes?: string };

function readInviteCode() {
  const fromUrl = new URLSearchParams(window.location.search).get('invite')?.trim().toUpperCase();
  if (fromUrl && INVITE_RE.test(fromUrl)) return fromUrl;
  return pendingInvite();
}

function Qr({ text, size = 148 }: { text: string; size?: number }) {
  const cells = useMemo(() => {
    const code = qrcode(0, 'M'); code.addData(text); code.make();
    const count = code.getModuleCount();
    const dark: [number, number][] = [];
    for (let row = 0; row < count; row += 1) for (let col = 0; col < count; col += 1) if (code.isDark(row, col)) dark.push([col, row]);
    return { count, dark };
  }, [text]);
  return <svg viewBox={`-2 -2 ${cells.count + 4} ${cells.count + 4}`} width={size} height={size} role="img" aria-label={L('扫码下载 Android App', 'Scan to download the Android app')}
    style={{ background: '#fff', display: 'block', border: '2px solid var(--ol-ink)' }}>
    {cells.dark.map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width={1.02} height={1.02} fill="#111" />)}
  </svg>;
}

function onSpaNav(event: MouseEvent<HTMLAnchorElement>, href: string) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(href, false, true);
}

function NoonPingGetApp() {
  useTitle(L('下载 Android 客户端', 'Download Android App'));
  useEffect(() => { captureInvite(); }, []);

  const code = useMemo(() => readInviteCode(), []);
  const isIOS = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const [downloading, setDownloading] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [manifest, setManifest] = useState<AppManifest | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/download/android/latest.json', { cache: 'no-store', signal: controller.signal })
      .then(res => (res.ok ? res.json() : null))
      .then((data: AppManifest | null) => { if (data) setManifest(data); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const handleDownload = () => {
    setDownloading(true);
    window.location.assign(NOONPING_APK_URL);
    window.setTimeout(() => setDownloading(false), 2000);
  };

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

  const meta = [
    manifest?.version ? `v${manifest.version}` : null,
    manifest?.size ? `${(manifest.size / (1024 * 1024)).toFixed(1)} MB` : null,
  ].filter(Boolean).join(' · ');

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
              <span>{L('官方 Android 安装包 · 全程 TLS 加密传输', 'Official Android APK · TLS Encryption in Transit')}</span>
            </div>

            <div style={{ display: 'grid', gap: 10, maxWidth: 540 }}>
              <h1 className="np-section-title">
                {L('下载 NoonPing Android 客户端', 'Download NoonPing for Android')}
              </h1>
              <p className="np-section-desc" style={{ marginTop: 0 }}>
                {L(
                  '专属美国实体号码，一次性预付选号、实时接收验证码与双向收发美语短信一站完成。',
                  'Pick a dedicated US physical number on a one-time prepaid term, receive verification codes, and exchange two-way SMS in one app.'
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
                    '请先复制上方邀请码，安装并打开 NoonPing App 注册登录时粘贴绑定即可。',
                    'Copy the invite code above, then paste it when registering after installing NoonPing.'
                  )}
                </div>
              </div>
            )}

            <div className="np-get-actions">
              {isIOS ? (
                <div className="np-ios-banner" style={{ textAlign: 'left' }}>
                  <Smartphone size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <strong>{L('iPhone 版本暂未开放', 'iOS is not available yet')}</strong>
                    <div>
                      {L(
                        '当前仅支持 Android 设备安装使用。你可以先返回官网查看透明定价与功能介绍，或在 Android 设备打开本页下载。',
                        'Android only for now. You can browse our transparent plans on the homepage or open this link on an Android device to download.'
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="np-btn np-btn-primary np-btn-lg"
                  onClick={handleDownload}
                  disabled={downloading}
                >
                  <Download size={18} aria-hidden="true" />
                  {downloading ? L('正在开始下载…', 'Starting download…') : L('下载 Android App (APK)', 'Download Android App (APK)')}
                </button>
              )}

              {meta && <div className="np-apk-pill np-mono" style={{ justifySelf: 'center' }}>{meta}</div>}
              {manifest?.notes && (
                <p style={{ fontSize: 13, color: '#94a3b8', margin: 0 }}>{manifest.notes}</p>
              )}
            </div>
          </section>

          <section className="np-steps-grid" aria-label={L('Android 安装指引', 'Android installation steps')}>
            <article className="np-glass np-step-card">
              <span className="np-step-num np-mono">1</span>
              <h3>{L('下载官方 APK 安装包', 'Download the Official APK')}</h3>
              <p>
                {L(
                  '点击上方按钮下载最新版 NoonPing-latest.apk 至手机本地（建议使用 Chrome 或系统自带浏览器）。',
                  'Tap the download button above to save NoonPing-latest.apk to your Android device.'
                )}
              </p>
            </article>

            <article className="np-glass np-step-card">
              <span className="np-step-num np-mono">2</span>
              <h3>{L('允许安装未知来源应用', 'Allow Browser App Installs')}</h3>
              <p>
                {L(
                  '打开已下载的 APK 文件，如系统提示安全授权，点击「设置」并开启「允许来自此来源的应用」即可继续安装。',
                  'Open the downloaded APK. If Android prompts you, tap Settings and allow installs from your browser to finish installing.'
                )}
              </p>
            </article>

            <article className="np-glass np-step-card">
              <span className="np-step-num np-mono">3</span>
              <h3>{L('登录选号 · 即刻收发', 'Sign In, Pick a Number & Go')}</h3>
              <p>
                {L(
                  '打开 NoonPing 完成邮箱登录，挑选 55+ 美国城市区号并按需选择预付时长，开通即刻实时收发短信。',
                  'Sign in with your email, choose from 55+ US area codes and your preferred prepaid duration, and start messaging immediately.'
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
                  '一次性预付时长美国专属实体号码租用与双向短信收发服务（无未经授权的自动扣款续费）。',
                  'One-time prepaid dedicated US physical number rental and two-way SMS service with no unauthorized auto-renewing charges.'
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
  useTitle(L('下载 App', 'Get the app'));
  useEffect(() => { captureInvite(); }, []);
  const [latest, setLatest] = useState<Latest | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/download/android/latest.json', { signal: controller.signal, cache: 'no-cache' })
      .then(response => response.ok ? response.json() as Promise<Latest> : null)
      .then(data => { if (data && typeof data.versionName === 'string') setLatest(data); })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const code = useMemo(() => readInviteCode(), []);
  const isIOS = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const [downloading, setDownloading] = useState(false);

  const registerHref = code ? `/register?invite=${encodeURIComponent(code)}` : '/register';
  const qrUrl = code ? `https://getownline.com/get?invite=${encodeURIComponent(code)}` : 'https://getownline.com/get';

  const handleDownload = () => {
    track('cta_click', { button: 'download_app', position: 'get_page' });
    setDownloading(true);
    window.location.assign(code ? `/api/ownline/app/android.apk?invite=${encodeURIComponent(code)}` : APK_URL);
    window.setTimeout(() => setDownloading(false), 2000);
  };

  const highlights = [
    { icon: Bell, title: L('新短信实时弹窗通知', 'Instant SMS notifications'), text: L('退到后台也能及时提醒，不用反复切回网页刷新。', 'Alerts arrive even in the background — no need to keep refreshing a tab.') },
    { icon: Copy, title: L('一键复制关键信息', 'One-tap copy'), text: L('在通知或卡片里点一下即可复制，切回应用粘贴。', 'Copy directly from the notification or card and paste where you need it.') },
    { icon: Wallet, title: L('与网页端账号及号码同步', 'Synced with your web account'), text: L('iPhone 和电脑端直接在网页使用，无需安装 App。', 'On iPhone or desktop, use the web console directly — no app needed.') },
  ];

  return <PublicLayout active="app">
    <main className="ol-main ol-narrow">
      <Card>
        <div className="ol-get-hero">
          <div className="ol-get-main">
            <div className="ol-row" style={{ gap: 12 }}>
              <BrandSymbol size={44} />
              <div>
                <h1 style={{ fontSize: 'clamp(24px, 4vw, 32px)', lineHeight: 1.15 }}>{L('下载 OwnLine Android App', 'Get the OwnLine Android app')}</h1>
                <p className="ol-muted" style={{ marginTop: 4 }}>{L('专属美国实体手机号，新短信实时弹出系统通知。', 'Dedicated US SIM numbers with real-time SMS push notifications.')}</p>
              </div>
            </div>
            <ul className="ol-get-list">
              {highlights.map(item => <li key={item.title}><item.icon size={18} aria-hidden="true" /><div><b>{item.title}</b><p>{item.text}</p></div></li>)}
            </ul>
            <div className="ol-row" style={{ flexWrap: 'wrap', gap: 12, marginTop: 4 }}>
              {isIOS ? (
                <LinkButton href={registerHref} size="lg">
                  <Smartphone size={18} aria-hidden="true" />
                  {L('iPhone 暂不支持，去网页注册使用', 'No iPhone app yet — sign up on the web')}
                </LinkButton>
              ) : <>
                <Button size="lg" onClick={handleDownload} disabled={downloading}>
                  <Download size={18} aria-hidden="true" />
                  {downloading ? L('正在开始下载…', 'Starting download…') : L('下载 Android APK', 'Download Android APK')}
                </Button>
                <a className="ol-btn ol-btn-ghost ol-btn-lg" href={registerHref}>{L('在网页上注册', 'Sign up on the web')}</a>
              </>}
            </div>
            <p className="ol-muted" style={{ fontSize: 13 }}>
              {latest ? `v${latest.versionName} · ` : ''}{L('约 20 MB · Android 7.0+ · 安装时如系统提示“未知来源”，请选择允许安装。', 'Approx. 20 MB · Android 7.0+ · If prompted about “unknown sources”, choose Allow to install.')}
            </p>
            {code && (
              <div className="ol-row" style={{ gap: 8, fontSize: 13 }}>
                <span className="ol-muted">{L('邀请码', 'Invite code')} <strong className="ol-mono" style={{ color: 'var(--ol-text)', letterSpacing: '0.06em' }}>{code}</strong></span>
                <CopyButton text={code} />
              </div>
            )}
          </div>
          {!isIOS && <div className="ol-get-qr">
            <Qr text={qrUrl} />
            <span>{L('手机扫码下载', 'Scan with your phone')}</span>
          </div>}
        </div>
      </Card>
    </main>
  </PublicLayout>;
}
