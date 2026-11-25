import { useEffect, useMemo } from 'react';
import { PublicLayout } from './PublicLayout';
import { BrandSymbol } from '../BrandMark';
import { Card, useTitle } from '../ui';
import { captureInvite } from '../invite';
import { L } from '../i18n';

const INVITE_RE = /^[A-Z0-9]{4,16}$/;
const PLAIN_APK = '/download/android/OwnLine-latest.apk';

type Mode = 'android' | 'inapp' | 'web';

function detect(): Mode {
  if (typeof navigator === 'undefined') return 'web';
  const { userAgent, maxTouchPoints } = navigator;
  if (/iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1)) return 'web';
  if (/MicroMessenger|QQ\//i.test(userAgent)) return 'inapp';
  return /Android/i.test(userAgent) ? 'android' : 'web';
}

/** Short invite link /d/CODE: sends Android browsers straight to the invite-carrying APK download. */
export default function DirectDownload({ code: rawCode }: { code: string }) {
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
