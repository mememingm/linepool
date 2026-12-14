import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { Bell, Copy, Download, Wallet } from 'lucide-react';
import { L } from '../i18n';

const APK_URL = '/download/android/OwnLine-latest.apk';
const GET_URL = 'https://getownline.com/get';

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
    { icon: Bell, title: L('新短信实时弹窗通知', 'Instant SMS notifications'), text: L('退到后台也能及时提醒。', 'Stay notified even in the background.') },
    { icon: Copy, title: L('一键复制关键信息', 'One-tap copy'), text: L('在通知里一键复制，快速切换使用。', 'Copy directly from the notification when you need it.') },
    { icon: Wallet, title: L('号码与租期随手管理', 'Numbers & renewals at hand'), text: L('和网页同一个账号，实时同步。', 'Synced with your web account.') },
  ];
  return <section className="ol-sec ol-appdl" id="app">
    <div className="ol-sec-head">
      <span className="ol-sec-no" aria-hidden="true">{no}</span>
      <div className="ol-sec-title"><h2>{L('手机端实时查收短信，用 App 更方便。', 'Read incoming SMS faster with the Android app.')}</h2></div>
    </div>
    <div className="ol-sec-body ol-app-body">
      <ul className="ol-app-features">{features.map(item => <li key={item.title}><item.icon size={22} aria-hidden="true" /><div><b>{item.title}</b><p>{item.text}</p></div></li>)}</ul>
      <div className="ol-app-get">
        <div className="ol-app-qr"><Qr text={GET_URL} /><span>{L('手机扫码下载', 'Scan with your phone')}</span></div>
        <div className="ol-app-dl">
          {isIOS
            ? <p className="ol-app-ios">{L('iPhone 版还没上架，请先用网页。', 'No iPhone app yet — please use the website.')}</p>
            : <a className="ol-btn ol-btn-primary ol-btn-lg" href={APK_URL}><Download size={18} aria-hidden="true" />{L('下载 Android App', 'Download Android app')}</a>}
          <p className="ol-app-meta">{latest ? `v${latest.versionName} · ` : ''}{L('约 20MB · Android 7.0+ · 提示"未知来源"时选允许', 'about 20 MB · Android 7.0+ · allow "unknown source" if asked')}</p>
        </div>
      </div>
    </div>
  </section>;
}
