import { useEffect, useRef, useState } from 'react';
import type { OwnlineOtpLink } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { Card, CopyButton, Countdown, Loading, Notice, formatPhone, formatTime, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';
import { PlatformLogo } from './PlatformLogo';
import { L } from '../i18n';
import { SupportLink } from '../SupportLink';

/**
 * /c/<token> — the one-time code pickup link. No sign-in: whoever holds the link sees this one order. While it waits
 * it polls every 4 seconds; the code shows the moment it arrives. Three looks: waiting (countdown), code, refunded.
 */
export default function CodeLink({ token }: { token: string }) {
  useTitle(L('云端消息查询', 'Message status'));
  const [link, setLink] = useState<OwnlineOtpLink | null>(null);
  const [error, setError] = useState<unknown>(null);
  // Server minus browser clock, so the countdown follows the server's window even on a wrong phone clock.
  const skew = useRef(0);
  const done = link !== null && (link.code !== null || link.status === 'FAILED');

  useEffect(() => {
    let stopped = false, timer = 0;
    const controller = new AbortController();
    const load = async () => {
      try {
        const next = await api.otpLink(token, controller.signal);
        if (stopped) return;
        skew.current = Date.parse(next.now) - Date.now();
        setLink(next); setError(null);
        if (next.code !== null || next.status === 'FAILED') return;
      } catch (failure) {
        if (stopped || controller.signal.aborted) return;
        setError(failure);
      }
      timer = window.setTimeout(load, 4000);
    };
    void load();
    return () => { stopped = true; controller.abort(); window.clearTimeout(timer); };
  }, [token]);

  const localUntil = link ? new Date(Date.parse(link.expiresAt) - skew.current).toISOString() : '';
  const windowOver = link ? Date.parse(link.expiresAt) <= Date.now() + skew.current : false;

  return <PublicLayout><main className="ol-main ol-narrow">
    {!link && error ? <Notice tone="bad">{errorText(error)}</Notice> : !link ? <Loading /> : <Card>
      <div className="ol-result-head">
        <PlatformLogo id={link.platformId} name={link.platformName} size={64} />
        <div>
          <p className="ol-muted" style={{ margin: 0 }}>{link.platformName} · {L('云端业务消息', 'Cloud message delivery')}</p>
          <span className="ol-hero-number" style={{ marginTop: 6, fontSize: 'clamp(22px, 4vw, 32px)' }}>{formatPhone(link.number)}</span>
          <div style={{ marginTop: 8 }}><CopyButton text={link.number} label={L('复制号码', 'Copy number')} kind="number" /></div>
        </div>
      </div>

      {link.code ? <div style={{ marginTop: 22 }}>
        <p className="ol-muted" style={{ margin: '0 0 8px' }}>{L('消息参考编号', 'Message reference')}</p>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <span className="ol-mono" style={{ font: '400 clamp(44px, 9vw, 72px)/1 var(--ol-display)', letterSpacing: '0.08em' }}>{link.code}</span>
          <CopyButton text={link.code} label={L('复制编号', 'Copy reference')} kind="code" />
        </div>
        <Notice tone="good">{L(`已送达 · ${formatTime(link.codeReceivedAt)}`, `Delivered · ${formatTime(link.codeReceivedAt)}`)}</Notice>
      </div>
      : link.status === 'FAILED' ? <div style={{ marginTop: 22 }}>
        <Notice tone="bad">{L('15 分钟内未收到消息，订单费用已全额退回账户（如需原路退回请联系 support@getownline.com，3–7 个工作日到账）。', 'No message arrived within 15 minutes; the order amount has been returned automatically (email support@getownline.com for an original-method refund within 3–7 business days).')}</Notice>
        <a className="ol-btn ol-btn-primary" style={{ marginTop: 12 }} href="/buy">{L('查看长期订阅套餐', 'View subscription plans')}</a>
      </div>
      : <div style={{ marginTop: 22 }}>
        {windowOver
          ? <Notice tone="info">{L('查询窗口已结束，正在确认是否有延迟到达的消息…', 'Window ended — checking for any delayed message…')}</Notice>
          : <>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
              <span style={{ fontSize: 'clamp(36px, 7vw, 54px)' }}><Countdown until={localUntil} /></span>
              <span className="ol-muted">{L('等待业务消息到达…', 'Waiting for incoming message…')}</span>
            </div>
            <Notice tone="info">{L(`来自 ${link.platformName} 的通知送达后将自动显示在此页面。`, `Incoming notifications from ${link.platformName} will appear here automatically.`)}</Notice>
          </>}
      </div>}

      <p className="ol-muted" style={{ fontSize: 13, marginTop: 18 }}>
        {done ? L('这个链接 1 小时内可以再次打开。', 'This link can be opened again for 1 hour.')
          : L('页面会自动刷新，不用手动刷新。', 'This page refreshes by itself.')}
      </p>
    </Card>}
    <SupportLink className="ol-btn ol-btn-quiet ol-btn-sm" />
  </main></PublicLayout>;
}
