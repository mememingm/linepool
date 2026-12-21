import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { User } from '@linepool/contracts';
import { api, errorText } from '../api';
import { HostingPanel } from '../hosting/HostingPanel';
import { useHostingLink } from '../hosting/link';
import { L } from '../i18n';
import { usd } from '../money';
import { useSite } from '../site';
import { NoonPingTopBar } from './NoonPingTopBar';
import './noonping-public.css';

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
  const { link, expired, beforeLogin, finish } = useHostingLink();
  const [user, setUser] = useState<User | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [regEmailRequired, setRegEmailRequired] = useState(false);
  const [regCode, setRegCode] = useState('');
  const [regCodeSent, setRegCodeSent] = useState(false);
  const [sendingRegCode, setSendingRegCode] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const turnstileHostRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);
  const loginTabRef = useRef<HTMLButtonElement | null>(null);
  const regTabRef = useRef<HTMLButtonElement | null>(null);
  const formId = useId();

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

  function onTabKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const next = authMode === 'login' ? 'register' : 'login';
      setAuthMode(next);
      setAuthError(null);
      (next === 'login' ? loginTabRef : regTabRef).current?.focus();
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
    <div className="np-page np-host-page">
      <NoonPingTopBar current="claim" user={user} onLoggedOut={() => setUser(null)} onBeforeAuthNav={beforeLogin} />
      <main className={`np-host-page__main${!user ? ' np-host-page__main--auth' : ''}`}>
        {checkingAuth ? (
          <section className="np-host-page__card">
            <div className="np-host-kicker">NoonPing × USIMBox</div>
            <h1 className="np-host-title">{L('USIMBox eSIM 云托管', 'USIMBox eSIM Cloud Hosting')}</h1>
            <p className="np-host-lead" role="status">{L('正在核对登录状态…', 'Checking your session…')}</p>
          </section>
        ) : !user ? (
          <section className="np-host-page__card">
            <div>
              <div className="np-host-kicker">NoonPing × USIMBox</div>
              <h1 className="np-host-title">{L('USIMBox eSIM 云托管', 'USIMBox eSIM Cloud Hosting')}</h1>
              <p className="np-host-lead">
                {L('登录或注册接收账号后，核对费用并一键完成云端写卡。', 'Sign in or register your receiving account to review pricing and install.')}
              </p>
            </div>

            <form className="np-host-login" onSubmit={onAuthSubmit}>
              <div className="np-host-auth-tabs" role="tablist" aria-label={L('登录或注册', 'Sign in or create account')}>
                <button
                  ref={loginTabRef}
                  type="button"
                  role="tab"
                  aria-selected={authMode === 'login'}
                  tabIndex={authMode === 'login' ? 0 : -1}
                  onClick={() => { setAuthMode('login'); setAuthError(null); }}
                  onKeyDown={onTabKeyDown}
                >
                  {L('登录 NoonPing 账号', 'Sign in')}
                </button>
                <button
                  ref={regTabRef}
                  type="button"
                  role="tab"
                  aria-selected={authMode === 'register'}
                  tabIndex={authMode === 'register' ? 0 : -1}
                  onClick={() => { setAuthMode('register'); setAuthError(null); }}
                  onKeyDown={onTabKeyDown}
                >
                  {L('没有账号？立即注册', 'Create account')}
                </button>
              </div>
              <p>
                {authMode === 'register'
                  ? L('使用在 USIMBox 指定的接收邮箱在此注册后，将自动留在当前页继续认领（不会丢失链接）。', 'Register with the target email selected in USIMBox to stay on this page and continue claiming.')
                  : L('登录要接收该托管号码的 NoonPing 账号；确认前不会扣费或消耗你的 LPA 码。', 'Sign in to the NoonPing account receiving this eSIM. Nothing is charged until you confirm.')}
              </p>

              <div className="np-host-field-group">
                <label htmlFor={`${formId}-email`}>{L('NoonPing 账号邮箱', 'NoonPing email')}</label>
                <input
                  id={`${formId}-email`}
                  type="email"
                  autoComplete="email"
                  required
                  placeholder={L('需与 USIMBox 指定接收邮箱一致', 'Must match the target email in USIMBox')}
                  value={email}
                  onChange={e => { setEmail(e.target.value); setRegCodeSent(false); setRegCode(''); }}
                />
              </div>

              <div className="np-host-field-group">
                <label htmlFor={`${formId}-password`}>{L('登录密码', 'Password')}</label>
                <div className="np-host-password-wrap">
                  <input
                    id={`${formId}-password`}
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
                    required
                    minLength={authMode === 'register' ? 8 : 1}
                    maxLength={72}
                    placeholder={authMode === 'register' ? L('设置登录密码（至少 8 位）', 'Create password (at least 8 characters)') : L('输入登录密码', 'Enter password')}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="np-host-pw-toggle"
                    aria-label={showPassword ? L('隐藏密码', 'Hide password') : L('显示密码', 'Show password')}
                    aria-pressed={showPassword}
                    onClick={() => setShowPassword(v => !v)}
                  >
                    {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                  </button>
                </div>
              </div>

              {authMode === 'register' && regEmailRequired && (
                <div className="np-host-field-group">
                  <label htmlFor={`${formId}-code`}>{L('6 位注册邮箱验证码', '6-digit email code')}</label>
                  <div className="np-host-voucher-row">
                    <input
                      id={`${formId}-code`}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      required
                      maxLength={6}
                      pattern="[0-9]{6}"
                      placeholder={L('输入 6 位验证码', '6-digit code')}
                      value={regCode}
                      onChange={e => setRegCode(e.target.value.replace(/\D/g, ''))}
                    />
                    <button type="button" disabled={sendingRegCode || !email.trim()} onClick={() => void onSendRegCode()}>
                      {sendingRegCode ? L('发送中…', 'Sending…') : regCodeSent ? L('重发验证码', 'Resend') : L('发送验证码', 'Send code')}
                    </button>
                  </div>
                </div>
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
          </section>
        ) : (
          <div className="np-host-signed-in">
            <div className="np-host-page-bar">
              <div>
                <div className="np-host-kicker">NoonPing × USIMBox</div>
                <h1 className="np-host-title">{L('USIMBox 云托管', 'USIMBox Cloud Hosting')}</h1>
              </div>
              {!link && (
                <a
                  href="https://usimbox.com/account"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="np-btn np-btn-ghost np-btn-sm"
                >
                  {L('去 USIMBox 发起新托管 ↗', 'Start new hosting in USIMBox ↗')}
                </a>
              )}
            </div>
            {expired ? <div className="np-host"><p role="alert">{L('托管凭证已过期或无效，请从 USIMBox 重新发起。仍可在下方管理已有托管。', 'The hosting credential expired or is invalid. Start again from USIMBox. You can still manage existing hosting below.')}</p></div> : null}
            <HostingPanel
              user={user} api={api} L={L} usd={usd} link={link} finish={finish}
              hideAccountHeader
              onChange={() => { void refreshUser(); }}
              openLine={claim => claim.teamId
                ? <a href={`/team?teamId=${encodeURIComponent(claim.teamId)}`}>{L('前往团队号池', 'Open Team Pool')}</a>
                : claim.leaseId
                  ? <a href={`/app/inbox?leaseId=${encodeURIComponent(claim.leaseId)}`}>{L('打开收件箱', 'Open Inbox')}</a>
                  : null}
            />
          </div>
        )}
      </main>
    </div>
  );
}
