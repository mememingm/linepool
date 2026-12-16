import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { ArrowRight, Check, Copy, Download, ExternalLink } from 'lucide-react';
import { PublicLayout } from './PublicLayout';
import { BrandSymbol, BrandWord } from '../BrandMark';
import { IS_DUPLEX } from '../brand';
import { Card, useTitle } from '../ui';
import { captureInvite } from '../invite';
import { flushAnalytics, track } from '../analytics';
import { L } from '../i18n';
import { navigate } from '../../app/router';
import {
  detectInAppBrowser,
  DownloadRetryLink,
  isIOSDevice,
  noonpingApkHref,
  normalizeInviteCode,
} from './noonping-download';
import './noonping-public.css';

const INVITE_RE = /^[A-Z0-9]{4,16}$/;
const PLAIN_APK = '/download/android/OwnLine-latest.apk';

type Mode = 'android' | 'inapp' | 'web';

function detect(): Mode {
  if (typeof navigator === 'undefined') return 'web';
  if (isIOSDevice()) return 'web';
  if (detectInAppBrowser()) return 'inapp';
  return /Android/i.test(navigator.userAgent) ? 'android' : 'web';
}

function onSpaNav(event: MouseEvent<HTMLAnchorElement>, href: string) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(href, false, true);
}

/** Short invite link /d/CODE: sends Android browsers straight to the invite-carrying APK download. */
export default function DirectDownload({ code: rawCode }: { code: string }) {
  if (IS_DUPLEX) return <NoonPingDirectDownload code={rawCode} />;
  return <OwnLineDirectDownload code={rawCode} />;
}

function NoonPingDirectDownload({ code: rawCode }: { code: string }) {
  useTitle(L('下载 NoonPing 客户端', 'Download NoonPing App'));
  const code = useMemo(() => normalizeInviteCode(rawCode), [rawCode]);
  const inAppKind = useMemo(detectInAppBrowser, []);
  const mode = useMemo(detect, []);
  const apk = useMemo(() => noonpingApkHref(code), [code]);
  const getHref = code ? `/get?invite=${encodeURIComponent(code)}` : '/get';

  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);

  useEffect(() => {
    if (code) captureInvite(`?invite=${code}`);
    if (mode === 'android') {
      track('cta_click', { button: 'download_app', position: 'get_page' });
      flushAnalytics();
      window.location.replace(apk);
    } else if (mode === 'web') {
      flushAnalytics();
      navigate(getHref, true, false);
    }
  }, [apk, code, getHref, mode]);

  const copyText = async (text: string, onDone: (v: boolean) => void) => {
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        onDone(true);
        window.setTimeout(() => onDone(false), 1800);
        return;
      }
    } catch { /* ignore */ }
    onDone(false);
  };

  if (mode === 'inapp') {
    const pageUrl = typeof window !== 'undefined' ? window.location.href : `https://noonping.com${getHref}`;
    const appLabel = inAppKind === 'wechat'
      ? L('微信内置浏览器', 'WeChat in-app browser')
      : inAppKind === 'qq'
        ? L('QQ 内置浏览器', 'QQ in-app browser')
        : L('当前内置浏览器', 'this in-app browser');

    return (
      <div className="np-page">
        <div className="np-sky-clouds" aria-hidden="true" />
        <svg className="np-inapp-arrow" width="84" height="84" viewBox="0 0 84 84" aria-hidden="true">
          <path
            d="M12 72 C 28 46, 48 28, 70 12 M70 12 L 50 14 M70 12 L 68 32"
            fill="none"
            stroke="currentColor"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>

        <main className="np-get-main" style={{ paddingTop: 92 }}>
          <div className="np-container-narrow">
            <section className="np-glass np-get-card">
              <div className="np-brand">
                <span className="np-brand-mark" aria-hidden="true">
                  <BrandSymbol size={20} small />
                </span>
                <span><BrandWord /></span>
              </div>

              <div style={{ display: 'grid', gap: 10, maxWidth: 460 }}>
                <h1 className="np-section-title" style={{ fontSize: 'clamp(22px, 5vw, 30px)' }}>
                  {L('请在系统浏览器中打开下载', 'Open in Your System Browser')}
                </h1>
                <p className="np-section-desc" style={{ marginTop: 0 }}>
                  {L(
                    `${appLabel}会拦截 Android APK 下载。请点击右上角 ··· 选择「在默认浏览器中打开」，即可自动下载 NoonPing。`,
                    `${appLabel} blocks Android APK downloads. Tap ··· at the top right and choose "Open in Browser" to download NoonPing.`
                  )}
                </p>
              </div>

              <ol className="np-inapp-steps" style={{ maxWidth: 440, width: '100%', textAlign: 'left' }}>
                <li>
                  <span className="np-step-num np-mono">1</span>
                  <span>
                    {L(
                      <>点击右上角 <strong>···</strong> 菜单按钮</>,
                      <>Tap the <strong>···</strong> menu at the top right</>
                    )}
                  </span>
                </li>
                <li>
                  <span className="np-step-num np-mono">2</span>
                  <span>
                    {L(
                      <>选择「<strong>在默认浏览器中打开</strong>」（Chrome 或系统自带浏览器）</>,
                      <>Select <strong>Open in Browser</strong> (Chrome or system browser)</>
                    )}
                  </span>
                </li>
              </ol>

              {code && (
                <div className="np-invite-box">
                  <div className="np-invite-row">
                    <div>
                      <div style={{ fontSize: 12, color: '#bfdbfe' }}>{L('好友邀请码已携带', 'Friend invite code included')}</div>
                      <div className="np-invite-code np-mono">{code}</div>
                    </div>
                    <button type="button" className="np-otp-copy" onClick={() => void copyText(code, setCopiedInvite)}>
                      {copiedInvite ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                      {copiedInvite ? L('已复制', 'Copied') : L('复制邀请码', 'Copy code')}
                    </button>
                  </div>
                </div>
              )}

              <div className="np-get-actions">
                <button type="button" className="np-btn np-btn-primary np-btn-lg" onClick={() => void copyText(pageUrl, setCopiedUrl)}>
                  {copiedUrl ? <Check size={16} aria-hidden="true" /> : <ExternalLink size={16} aria-hidden="true" />}
                  {copiedUrl ? L('链接已复制，去浏览器粘贴打开', 'Link copied — open in browser') : L('复制下载链接', 'Copy Download Link')}
                </button>
                <a href={getHref} className="np-btn np-btn-ghost" onClick={e => onSpaNav(e, getHref)}>
                  {L('查看安装指引与官网介绍', 'View Install Guide')}
                  <ArrowRight size={15} aria-hidden="true" />
                </a>
              </div>
            </section>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="np-page">
      <div className="np-sky-clouds" aria-hidden="true" />
      <main className="np-get-main" style={{ paddingTop: 96 }}>
        <div className="np-container-narrow">
          <section className="np-glass np-get-card">
            <div className="np-brand">
              <span className="np-brand-mark" aria-hidden="true">
                <BrandSymbol size={20} small />
              </span>
              <span><BrandWord /></span>
            </div>

            <h1 className="np-section-title" style={{ fontSize: 'clamp(22px, 5vw, 30px)' }} role="status">
              {mode === 'android'
                ? L('正在下载 NoonPing Android 客户端…', 'Downloading NoonPing for Android…')
                : L('正在跳转到 NoonPing 下载页…', 'Opening NoonPing Download Page…')}
            </h1>

            {code && (
              <div className="np-invite-box">
                <div className="np-invite-row">
                  <div>
                    <div style={{ fontSize: 12, color: '#bfdbfe' }}>{L('已自动绑定邀请码', 'Invite code attached')}</div>
                    <div className="np-invite-code np-mono">{code}</div>
                  </div>
                  <button type="button" className="np-otp-copy" onClick={() => void copyText(code, setCopiedInvite)}>
                    {copiedInvite ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                    {copiedInvite ? L('已复制', 'Copied') : L('复制邀请码', 'Copy code')}
                  </button>
                </div>
              </div>
            )}

            {mode === 'android' && (
              <div className="np-get-actions">
                <a
                  href={apk}
                  download
                  className="np-btn np-btn-primary np-btn-lg"
                  onClick={() => {
                    track('cta_click', { button: 'download_app', position: 'get_page' });
                    flushAnalytics();
                  }}
                >
                  <Download size={18} aria-hidden="true" />
                  {L('立即下载 NoonPing APK', 'Download NoonPing APK')}
                </a>
                <DownloadRetryLink
                  href={apk}
                  onClick={() => {
                    track('cta_click', { button: 'download_app', position: 'get_page' });
                    flushAnalytics();
                  }}
                />
                <a href={getHref} className="np-btn np-btn-ghost" onClick={e => onSpaNav(e, getHref)}>
                  {L('查看 Android 安装指引', 'View Android Install Guide')}
                  <ArrowRight size={15} aria-hidden="true" />
                </a>
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}

function OwnLineDirectDownload({ code: rawCode }: { code: string }) {
  useTitle(L('下载 App', 'Download App'));
  const code = useMemo(() => {
    const value = rawCode.trim().toUpperCase();
    return INVITE_RE.test(value) ? value : null;
  }, [rawCode]);
  const mode = useMemo(detect, []);
  const apk = code ? `/api/ownline/app/android.apk?invite=${encodeURIComponent(code)}` : PLAIN_APK;

  useEffect(() => {
    if (code) captureInvite(`?invite=${code}`);
    if (mode === 'android') window.location.replace(apk);
    else if (mode === 'web') window.location.replace(code ? `/?invite=${encodeURIComponent(code)}` : '/');
  }, [apk, code, mode]);

  if (mode === 'inapp') {
    return <div className="ol-app" style={{ minHeight: '100vh', padding: '24px 20px', textAlign: 'center' }}>
      <svg width="72" height="72" viewBox="0 0 72 72" aria-hidden="true" style={{ position: 'absolute', top: 12, right: 28 }}>
        <path d="M10 62 C 24 40, 40 24, 58 10 M58 10 L 42 12 M58 10 L 56 26" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div style={{ display: 'grid', justifyItems: 'center', gap: 16, paddingTop: 120 }}>
        <BrandSymbol size={52} />
        <p style={{ fontSize: 18, lineHeight: 1.6, maxWidth: 320 }}>
          {L('点右上角 ··· 选择「在浏览器打开」即可下载', 'Tap ··· at the top right and choose "Open in browser" to download')}
        </p>
      </div>
    </div>;
  }

  return <PublicLayout>
    <main className="ol-main ol-narrow">
      <Card>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 14, paddingBlock: 16 }}>
          <BrandSymbol size={52} />
          <p role="status">{mode === 'android' ? L('正在下载 OwnLine…', 'Downloading OwnLine…') : L('正在打开 OwnLine…', 'Opening OwnLine…')}</p>
          {mode === 'android' && <p style={{ fontSize: 14 }}><a href={apk}>{L('没有开始？点这里重新下载', 'Did not start? Tap here to download again')}</a></p>}
        </div>
      </Card>
    </main>
  </PublicLayout>;
}
