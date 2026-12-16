import { useEffect, useState } from 'react';
import { Check, Compass, Copy, Download, ExternalLink, X } from 'lucide-react';
import { L } from '../i18n';
import { pendingInvite } from '../invite';

export const NOONPING_APK_URL = '/download/android/NoonPing-latest.apk';
const INVITE_RE = /^[A-Z0-9]{4,16}$/;

export function normalizeInviteCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const code = raw.trim().toUpperCase();
  return INVITE_RE.test(code) ? code : null;
}

export function readNoonPingInvite(): string | null {
  if (typeof window !== 'undefined') {
    const fromUrl = normalizeInviteCode(new URLSearchParams(window.location.search).get('invite'));
    if (fromUrl) return fromUrl;
  }
  return normalizeInviteCode(pendingInvite());
}

/** Carry valid invite code into the APK signing block endpoint; falls back cleanly to plain APK. */
export function noonpingApkHref(inviteCode?: string | null): string {
  const code = normalizeInviteCode(inviteCode);
  return code ? `/api/ownline/app/android.apk?invite=${encodeURIComponent(code)}` : NOONPING_APK_URL;
}

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const { userAgent, maxTouchPoints } = navigator;
  return /iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);
}

/** Detect Chinese super-app in-app webviews (WeChat / QQ / Weibo / DingTalk) that block direct APK downloads. */
export function detectInAppBrowser(): 'wechat' | 'qq' | 'other' | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent;
  if (/MicroMessenger/i.test(ua)) return 'wechat';
  if (/QQ\/|MQQBrowser.*QQ/i.test(ua)) return 'qq';
  if (/Weibo|DingTalk/i.test(ua)) return 'other';
  return null;
}

function inAppName(kind: 'wechat' | 'qq' | 'other' | null) {
  if (kind === 'wechat') return L('微信内置浏览器', 'WeChat in-app browser');
  if (kind === 'qq') return L('QQ 内置浏览器', 'QQ in-app browser');
  return L('当前内置浏览器', 'this in-app browser');
}

export function InAppBrowserNotice({
  kind,
  onOpenGuide,
}: {
  kind: 'wechat' | 'qq' | 'other';
  onOpenGuide: () => void;
}) {
  return (
    <div className="np-inapp-notice" role="status">
      <Compass size={17} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
      <div className="np-inapp-notice-body">
        <strong>
          {L(
            `检测到${inAppName(kind)}，直接下载会被拦截`,
            `${inAppName(kind)} blocks direct APK downloads`
          )}
        </strong>
        <span>
          {L(
            '请点击右上角 ··· 选择「在浏览器打开」，即可正常下载安装 NoonPing。',
            'Tap ··· at the top right and choose "Open in Browser" to download NoonPing.'
          )}
        </span>
      </div>
      <button type="button" className="np-inapp-notice-btn" onClick={onOpenGuide}>
        {L('查看步骤', 'How')}
      </button>
    </div>
  );
}

export function InAppBrowserGuide({
  open,
  kind,
  inviteCode,
  onClose,
}: {
  open: boolean;
  kind: 'wechat' | 'qq' | 'other' | null;
  inviteCode?: string | null;
  onClose: () => void;
}) {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const pageUrl = typeof window !== 'undefined' ? window.location.href : 'https://noonping.com/get';
  const code = normalizeInviteCode(inviteCode);

  const copyText = async (text: string, onDone: (v: boolean) => void) => {
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        onDone(true);
        window.setTimeout(() => onDone(false), 1800);
        return;
      }
    } catch { /* fall through */ }
    onDone(false);
  };

  return (
    <div
      className="np-inapp-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={L('在系统浏览器打开下载指引', 'Open in system browser guide')}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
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

      <div className="np-glass np-inapp-modal">
        <div className="np-inapp-modal-head">
          <div className="np-inapp-modal-title">
            <ExternalLink size={18} aria-hidden="true" />
            <span>{L('请在系统浏览器中打开下载', 'Open in Your System Browser')}</span>
          </div>
          <button
            type="button"
            className="np-inapp-close"
            aria-label={L('关闭', 'Close')}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <p className="np-inapp-modal-desc">
          {L(
            `${inAppName(kind)}会拦截 Android 安装包（APK）下载，按以下两步即可正常安装：`,
            `${inAppName(kind)} blocks Android APK downloads. Follow these two steps:`
          )}
        </p>

        <ol className="np-inapp-steps">
          <li>
            <span className="np-step-num np-mono">1</span>
            <span>
              {L(
                <>点击屏幕右上角 <strong>···</strong> 菜单按钮</>,
                <>Tap the <strong>···</strong> menu at the top right corner</>
              )}
            </span>
          </li>
          <li>
            <span className="np-step-num np-mono">2</span>
            <span>
              {L(
                <>选择「<strong>在默认浏览器中打开</strong>」（Chrome 或系统浏览器）即可自动下载</>,
                <>Choose <strong>Open in Browser</strong> (Chrome or system browser) to download</>
              )}
            </span>
          </li>
        </ol>

        {code && (
          <div className="np-invite-box" style={{ maxWidth: 'none' }}>
            <div className="np-invite-row">
              <div>
                <div style={{ fontSize: 12, color: '#bfdbfe' }}>{L('已携带邀请码', 'Invite code included')}</div>
                <div className="np-invite-code np-mono">{code}</div>
              </div>
              <button
                type="button"
                className="np-otp-copy"
                onClick={() => void copyText(code, setCopiedInvite)}
              >
                {copiedInvite ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                {copiedInvite ? L('已复制', 'Copied') : L('复制邀请码', 'Copy')}
              </button>
            </div>
          </div>
        )}

        <div className="np-inapp-modal-actions">
          <button
            type="button"
            className="np-btn np-btn-primary"
            onClick={() => void copyText(pageUrl, setCopiedUrl)}
          >
            {copiedUrl ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            {copiedUrl ? L('下载链接已复制，去浏览器粘贴', 'Link copied — paste in browser') : L('复制当前下载链接', 'Copy Download Link')}
          </button>
          <button type="button" className="np-btn np-btn-ghost" onClick={onClose}>
            {L('我知道了', 'Got it')}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DownloadRetryLink({
  href,
  onClick,
}: {
  href: string;
  onClick?: () => void;
}) {
  return (
    <div className="np-download-retry" role="status">
      <Download size={14} aria-hidden="true" />
      <span>{L('没有自动开始下载？', 'Download did not start?')}</span>
      <a href={href} download onClick={onClick}>
        {L('点此直接重试下载 APK', 'Tap here to retry APK download')}
      </a>
    </div>
  );
}
