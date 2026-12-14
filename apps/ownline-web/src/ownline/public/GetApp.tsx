import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { Bell, Copy, Download, Smartphone, Wallet } from 'lucide-react';
import { PublicLayout } from './PublicLayout';
import { BrandSymbol } from '../BrandMark';
import { Button, Card, CopyButton, LinkButton, useTitle } from '../ui';
import { captureInvite, pendingInvite } from '../invite';
import { track } from '../analytics';
import { L } from '../i18n';

const INVITE_RE = /^[A-Z0-9]{4,16}$/;
const APK_URL = '/download/android/OwnLine-latest.apk';
type Latest = { versionName: string; versionCode: number };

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

/** Public Android download landing page: /get?invite=CODE */
export default function GetApp() {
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
