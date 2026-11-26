import { useEffect, useMemo, useState } from 'react';
import { Download, Smartphone } from 'lucide-react';
import { PublicLayout } from './PublicLayout';
import { BrandSymbol } from '../BrandMark';
import { Button, Card, CopyButton, LinkButton, useTitle } from '../ui';
import { captureInvite, pendingInvite } from '../invite';
import { L } from '../i18n';

const INVITE_RE = /^[A-Z0-9]{4,16}$/;
const APK_URL = '/download/android/OwnLine-latest.apk';

function readInviteCode() {
  const fromUrl = new URLSearchParams(window.location.search).get('invite')?.trim().toUpperCase();
  if (fromUrl && INVITE_RE.test(fromUrl)) return fromUrl;
  return pendingInvite();
}

/** Public Android download landing page: /get?invite=CODE */
export default function GetApp() {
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
              {L('OwnLine · 美国号码收验证码', 'OwnLine · US numbers for verification codes')}
            </h1>
            <p className="ol-muted">
              {L('专属美国号码，实时接收短信验证码', 'Private US numbers with real-time SMS verification codes')}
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
