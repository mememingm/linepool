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
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [regEmailRequired, setRegEmailRequired] = useState(false);
  const [regCode, setRegCode] = useState('');
  const [regCodeSent, setRegCodeSent] = useState(false);
  const [sendingRegCode, setSendingRegCode] = useState(false);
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
    let active = true;
    api.registerEmailRequirement().then(r => { if (active) setRegEmailRequired(Boolean(r.required)); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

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
  }, [turnstileSiteKey, checkingAuth, user, authMode]);

  function resetTurnstile() {
    setTurnstileToken(null);
    if (turnstileWidgetIdRef.current && window.turnstile) {
      try { window.turnstile.reset(turnstileWidgetIdRef.current); } catch { /* ignore */ }
    }
  }

  async function onSendRegCode() {
    if (!email.trim()) {
      setAuthError(L('请先填写注册邮箱。', 'Enter your email address first.'));
      return;
    }
    if (turnstileSiteKey && !turnstileToken) {
      setAuthError(L('请先完成人机验证后再发送验证码。', 'Complete human verification first.'));
      return;
    }
    setSendingRegCode(true);
    setAuthError(null);
    try {
      await api.sendRegisterEmailCode(email.trim(), turnstileToken ?? undefined);
      setRegCodeSent(true);
      resetTurnstile();
    } catch (err) {
      setAuthError(errorText(err));
      resetTurnstile();
    } finally {
      setSendingRegCode(false);
    }
  }

  async function onAuthSubmit(e: FormEvent) {
    e.preventDefault();
    if (turnstileSiteKey && !turnstileToken) {
      setAuthError(L('请先完成人机验证后再继续。', 'Please complete the human verification before continuing.'));
      return;
    }
    setSigningIn(true);
    setAuthError(null);
    try {
      const trimmedEmail = email.trim();
      if (authMode === 'register') {
        const defaultName = trimmedEmail.split('@')[0]?.slice(0, 60) || 'NoonPing User';
        setUser(await api.register({
          email: trimmedEmail,
          password,
          displayName: defaultName,
          ...(regEmailRequired && regCode.trim() ? { emailCode: regCode.trim() } : {}),
          ...(turnstileToken ? { turnstileToken } : {}),
        }));
      } else {
        setUser(await api.login(trimmedEmail, password, turnstileToken ?? undefined));
      }
      setPassword('');
      setRegCode('');
      setTurnstileToken(null);
    } catch (err) {
      setAuthError(errorText(err));
      resetTurnstile();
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
          <form className="np-host-login" onSubmit={onAuthSubmit}>
            <div className="np-host-auth-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={authMode === 'login'} onClick={() => { setAuthMode('login'); setAuthError(null); }}>
                {L('登录 NoonPing 账号', 'Sign in')}
              </button>
              <button type="button" role="tab" aria-selected={authMode === 'register'} onClick={() => { setAuthMode('register'); setAuthError(null); }}>
                {L('没有账号？立即注册', 'Create account')}
              </button>
            </div>
            <p>
              {authMode === 'register'
                ? L('USIMBox 与 NoonPing 账号相互独立。使用在 USIMBox 指定的接收邮箱在此注册后，将自动留在当前页继续完成托管认领（不会丢失链接）。', 'USIMBox and NoonPing use separate accounts. Register with the target receiving email here and you will continue claiming automatically on this page.')
                : L('请先登录要接收该托管号码的 NoonPing 账号。如果还没有 NoonPing 账号，可点击上方「立即注册」。确认前不会扣费或消耗你的 LPA 码。', 'Sign in to the NoonPing account where you want this eSIM hosted, or switch to Create Account above. Nothing is charged until you confirm.')}
            </p>
            <input type="email" autoComplete="email" required aria-label={L('NoonPing 账号邮箱', 'NoonPing email')} placeholder={L('NoonPing 账号邮箱（需与 USIMBox 指定接收邮箱一致）', 'NoonPing email (must match the target email)')} value={email} onChange={e => { setEmail(e.target.value); setRegCodeSent(false); setRegCode(''); }} />
            <input type="password" autoComplete={authMode === 'register' ? 'new-password' : 'current-password'} required minLength={authMode === 'register' ? 8 : 1} maxLength={72} aria-label={L('登录密码', 'Password')} placeholder={authMode === 'register' ? L('设置登录密码（至少 8 位）', 'Create password (at least 8 characters)') : L('登录密码', 'Password')} value={password} onChange={e => setPassword(e.target.value)} />
            {authMode === 'register' && regEmailRequired && (
              <>
                <div className="np-host-voucher-row">
                  <input inputMode="numeric" autoComplete="one-time-code" required maxLength={6} pattern="[0-9]{6}" placeholder={L('6 位注册邮箱验证码', '6-digit email code')} value={regCode} onChange={e => setRegCode(e.target.value.replace(/\D/g, ''))} />
                  <button type="button" disabled={sendingRegCode || !email.trim()} onClick={() => void onSendRegCode()}>
                    {sendingRegCode ? L('发送中…', 'Sending…') : regCodeSent ? L('重发验证码', 'Resend') : L('发送验证码', 'Send code')}
                  </button>
                </div>
              </>
            )}
            {turnstileSiteKey ? <div ref={turnstileHostRef} /> : null}
            {authError ? <div role="alert">{authError}</div> : null}
            <button type="submit" disabled={signingIn || (!!turnstileSiteKey && !turnstileToken) || (authMode === 'register' && regEmailRequired && regCode.length !== 6)}>
              {signingIn
                ? (authMode === 'register' ? L('正在注册…', 'Creating account…') : L('正在登录…', 'Signing in…'))
                : (authMode === 'register' ? L('注册并继续认领', 'Create account & continue') : L('登录并继续', 'Sign in to continue'))}
            </button>
            {authMode === 'login' && (
              <button type="button" className="np-host-login-link" onClick={() => { setAuthMode('register'); setAuthError(null); }}>
                {L('第一次用 NoonPing？点此 10 秒免费注册同邮箱账号 →', 'New to NoonPing? Create an account with this email →')}
              </button>
            )}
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
