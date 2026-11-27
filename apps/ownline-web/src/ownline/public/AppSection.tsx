import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { Bell, Copy, Download, Wallet } from 'lucide-react';
import { L } from '../i18n';

const APK_URL = '/download/android/OwnLine-latest.apk';
const GET_URL = 'https://www.mime.monster/get';

type Latest = { versionName: string; versionCode: number; notes?: string };

/** QR of the download page as plain module rects (no injected markup), for desktop visitors to scan with a phone. */
function Qr({ text, size = 132 }: { text: string; size?: number }) {
  const cells = useMemo(() => {
    const code = qrcode(0, 'M'); code.addData(text); code.make();
    const count = code.getModuleCount();
    const dark: [number, number][] = [];
    for (let row = 0; row < count; row += 1) for (let col = 0; col < count; col += 1) if (code.isDark(row, col)) dark.push([col, row]);
    return { count, dark };
  }, [text]);
  return <svg viewBox={`-2 -2 ${cells.count + 4} ${cells.count + 4}`} width={size} height={size} role="img" aria-label={L('扫码下载 App', 'Scan to download the app')}
    style={{ background: '#fff', display: 'block' }}>
    {cells.dark.map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width={1.02} height={1.02} fill="#111" />)}
  </svg>;
}

/** Homepage App band: what the Android app adds, the live version from latest.json, and a direct download. */
export function AppSection({ no }: { no: string }) {
  const [latest, setLatest] = useState<Latest | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/download/android/latest.json', { signal: controller.signal, cache: 'no-cache' })
      .then(response => response.ok ? response.json() as Promise<Latest> : null)
      .then(data => { if (data && typeof data.versionName === 'string') setLatest(data); })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  const isIOS = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const features = [
    { icon: Bell, title: L('验证码到了直接弹通知', 'Codes pop up as notifications'), text: L('App 在后台也能收到，不用一直开着网页刷新。', 'Even in the background — no need to keep a web page open.') },
    { icon: Copy, title: L('一键复制', 'One-tap copy'), text: L('通知里就能复制验证码，切回去直接粘贴。', 'Copy the code straight from the notification.') },
    { icon: Wallet, title: L('号码、余额都在手上', 'Numbers and balance at hand'), text: L('开卡、续费、充值、邀请好友，和网页同一个账号。', 'Get numbers, renew, top up and invite — same account as the web.') },
  ];
  return <section className="ol-sec ol-app" id="app">
    <div className="ol-sec-head">
      <span className="ol-sec-no" aria-hidden="true">{no}</span>
      <div className="ol-sec-title"><h2>{L('手机上收码，用 App 更快。', 'Faster on your phone: get the app.')}</h2>
        <p className="ol-sec-note">{L('长期专属号用 App 收码最方便；一次性接码目前在网页上买。', 'The app suits long-term numbers best; one-time codes are bought on the web for now.')}</p></div>
    </div>
    <div className="ol-sec-body ol-app-body">
      <ul className="ol-app-features">{features.map(item => <li key={item.title}><item.icon size={22} aria-hidden="true" /><div><b>{item.title}</b><p>{item.text}</p></div></li>)}</ul>
      <div className="ol-app-get">
        <div className="ol-app-qr"><Qr text={GET_URL} /><span>{L('手机扫码下载', 'Scan with your phone')}</span></div>
        <div className="ol-app-dl">
          {isIOS
            ? <p className="ol-app-ios">{L('iPhone 版还没上架，请先用网页。', 'No iPhone app yet — please use the website.')}</p>
            : <a className="ol-btn ol-btn-primary ol-btn-lg" href={APK_URL}><Download size={18} aria-hidden="true" />{L('下载 Android App', 'Download Android app')}</a>}
          <p className="ol-app-meta">{latest ? L(`Android 版 v${latest.versionName}`, `Android v${latest.versionName}`) : L('Android 版', 'Android')}{L(' · 约 20MB · Android 7.0 及以上', ' · about 20 MB · Android 7.0+')}</p>
          <p className="ol-app-meta">{L('安装时手机提示"未知来源"，选允许即可；App 会自己提示更新。', 'If your phone warns about an unknown source, allow it; the app tells you about updates itself.')}</p>
        </div>
      </div>
    </div>
  </section>;
}
