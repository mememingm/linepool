import { api, errorText } from '../api';
import { Card, Notice, Loading, useLoad, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';
import { L } from '../i18n';
import { usd } from '../money';

/** /otp — public entry for one-time codes: three platform cards; buying continues in the console (sign-in there). */
export default function OtpLanding() {
  useTitle(L('一次性接码', 'One-time codes'));
  const platforms = useLoad(signal => api.otpPlatforms(signal), []);
  return <PublicLayout active="otp"><main className="ol-main ol-narrow">
    <h1 style={{ margin: '8px 0 6px', font: '900 clamp(28px, 4vw, 40px)/1.15 var(--ol-head)' }}>{L('一次性接码', 'One-time codes')}</h1>
    <p className="ol-muted" style={{ margin: '0 0 22px' }}>{L('选平台，拿号码。15 分钟内收到验证码才扣钱，没收到全额退回。', 'Pick a platform, get a number. You pay only if the code arrives within 15 minutes; otherwise it is all refunded.')}</p>
    {platforms.error ? <Notice tone="bad">{errorText(platforms.error)}</Notice> : !platforms.data ? <Loading />
      : <div className="ol-choice-grid">{platforms.data.items.map(item => <a key={item.id} className="ol-choice"
          href={`/app/otp?platform=${encodeURIComponent(item.id)}`} aria-disabled={item.available === 0}
          style={{ textDecoration: 'none', color: 'inherit', ...(item.available === 0 ? { pointerEvents: 'none', opacity: 0.55 } : {}) }}>
          <strong>{item.name}</strong>
          <span className="ol-mono">{usd(item.points)}</span>
          <small>{item.available === 0 ? L('暂时没有号码', 'No numbers right now') : L('点击购买', 'Buy')}</small>
        </a>)}</div>}
    <Card className="ol-otp-steps">
      <div style={{ display: 'grid', gap: 8, lineHeight: 1.6 }}>
        {[L('选平台付款，拿到号码和取码链接', 'Pay for a platform and get a number plus a pickup link'),
          L('在该平台填号码，请求验证码', 'Enter the number on that platform and request a code'),
          L('打开链接，验证码自动出现', 'Open the link — the code appears by itself')].map((step, index) =>
          <div key={index}><b className="ol-mono" style={{ marginRight: 10 }}>{index + 1}</b>{step}</div>)}
      </div>
    </Card>
  </main></PublicLayout>;
}
