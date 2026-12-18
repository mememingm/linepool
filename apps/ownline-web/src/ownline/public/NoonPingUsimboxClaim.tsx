import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from '@linepool/contracts';
import { api, errorText } from '../api';
import { HostingPanel } from '../hosting/HostingPanel';
import { useHostingLink } from '../hosting/link';
import { L } from '../i18n';
import { usd } from '../money';
import { useSite } from '../site';

type TurnstileApi = {
  render: (el: HTMLElement, options: {
    sitekey: string;
    callback: (token: string) => void;
    'expired-callback'?: () => void;
    'error-callback'?: () => void;
  }) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export default function NoonPingUsimboxClaim() {
  const site = useSite();
  const turnstileSiteKey = site.turnstileSiteKey ?? null;
  const { link, expired, finish } = useHostingLink();
  const [user, setUser] = useState<User | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const turnstileHostRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  const loadSession = useCallback(async () => {
    setCheckingAuth(true);
    try { setUser(await api.me()); } catch { setUser(null); } finally { setCheckingAuth(false); }
  }, []);

  const refreshUser = useCallback(async () => {
    try { setUser(await api.me()); } catch { /* Keep the current account; the next action reports an expired session. */ }
  }, []);

  useEffect(() => { void loadSession(); }, [loadSession]);

  useEffect(() => {
    if (!turnstileSiteKey || checkingAuth || user) return;
    let cancelled = false;
    const mount = () => {
      if (cancelled || !turnstileHostRef.current || !window.turnstile || turnstileWidgetIdRef.current) return;
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileHostRef.current, {
        sitekey: turnstileSiteKey,
        callback: token => setTurnstileToken(token),
        'expired-callback': () => setTurnstileToken(null),
        'error-callback': () => setTurnstileToken(null),
      });
    };
    if (window.turnstile) {
      mount();
    } else {
      const existing = document.querySelector<HTMLScriptElement>('script[data-np-turnstile]');
      if (existing) {
        existing.addEventListener('load', mount, { once: true });
      } else {
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.dataset.npTurnstile = '1';
        script.addEventListener('load', mount, { once: true });
        document.head.appendChild(script);
      }
    }
    return () => {
      cancelled = true;
      if (turnstileWidgetIdRef.current && window.turnstile) {
        try { window.turnstile.remove(turnstileWidgetIdRef.current); } catch { /* ignore */ }
      }
      turnstileWidgetIdRef.current = null;
      setTurnstileToken(null);
    };
  }, [turnstileSiteKey, checkingAuth, user]);

  async function onLogin(e: FormEvent) {
    e.preventDefault();
    if (turnstileSiteKey && !turnstileToken) {
      setAuthError(L('请先完成人机验证后再登录。', 'Please complete the human verification before signing in.'));
      return;
    }
    setSigningIn(true);
    setAuthError(null);
    try {
      setUser(await api.login(email.trim(), password, turnstileToken ?? undefined));
      setPassword('');
      setTurnstileToken(null);
    } catch (err) {
      setAuthError(errorText(err));
      setTurnstileToken(null);
      if (turnstileWidgetIdRef.current && window.turnstile) {
        try { window.turnstile.reset(turnstileWidgetIdRef.current); } catch { /* ignore */ }
      }
    } finally {
      setSigningIn(false);
    }
  }

  return (
    <main className="np-host-page">
      <section className="np-host-page__card">
        <div>
          <div className="np-host-kicker">NoonPing × USIMBox</div>
          <h1 className="np-host-title">{L('USIMBox eSIM 云托管', 'USIMBox eSIM Cloud Hosting')}</h1>
          <p className="np-host-lead">
            {L('认领 USIMBox eSIM、核对费用与托管期限，或管理已经托管的号码。', 'Claim a USIMBox eSIM, review pricing and terms, or manage numbers already hosted here.')}
          </p>
        </div>

        {checkingAuth ? (
          <p className="np-host-lead" role="status">{L('正在核对登录状态…', 'Checking your session…')}</p>
        ) : !user ? (
          <form className="np-host-login" onSubmit={onLogin}>
            <p>{L('请先登录要接收该托管号码的 NoonPing 账号。登录前不会锁定或消耗你的 LPA 码。', 'Sign in to the NoonPing account where you want this eSIM hosted. Your LPA is not locked until you confirm.')}</p>
            <input type="email" autoComplete="email" required aria-label={L('NoonPing 账号邮箱', 'NoonPing email')} placeholder={L('NoonPing 账号邮箱', 'NoonPing email')} value={email} onChange={e => setEmail(e.target.value)} />
            <input type="password" autoComplete="current-password" required aria-label={L('登录密码', 'Password')} placeholder={L('登录密码', 'Password')} value={password} onChange={e => setPassword(e.target.value)} />
            {turnstileSiteKey ? <div ref={turnstileHostRef} /> : null}
            {authError ? <div role="alert">{authError}</div> : null}
            <button type="submit" disabled={signingIn || (!!turnstileSiteKey && !turnstileToken)}>{signingIn ? L('正在登录…', 'Signing in…') : L('登录并继续', 'Sign in to continue')}</button>
          </form>
        ) : (
          <>
            {expired ? <div className="np-host"><p role="alert">{L('托管凭证已过期或无效，请从 USIMBox 重新发起。仍可在下方管理已有托管。', 'The hosting credential expired or is invalid. Start again from USIMBox. You can still manage existing hosting below.')}</p></div> : null}
            {!link && !expired ? <div className="np-host"><p role="status">{L('没有新的托管凭证。你可以在下方查看、续费或退托管已有号码；新增托管请从 USIMBox 订单页发起。', 'No new hosting credential. You can review, renew, or release existing hosting below. Start new hosting from your USIMBox order page.')}</p></div> : null}
            <HostingPanel
              user={user} api={api} L={L} usd={usd} link={link} finish={finish}
              onChange={() => { void refreshUser(); }}
              openLine={claim => claim.teamId
                ? <a href={`/team?teamId=${encodeURIComponent(claim.teamId)}`}>{L('前往团队号池分配', 'Open Team Pool')}</a>
                : claim.leaseId
                  ? <a href="/get">{L('打开 NoonPing App 使用', 'Open NoonPing App')}</a>
                  : null}
            />
          </>
        )}
      </section>
    </main>
  );
}
