import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { api, errorText } from '../api';
import { L } from '../i18n';
import { useSite } from '../site';
import { useTitle } from '../ui';
import { navigate } from '../../app/router';
import { NoonPingTopBar } from './NoonPingTopBar';
import '../hosting/hosting.css';
import './noonping-public.css';

function safeReturnPath(raw: string | null): string {
  if (!raw) return '/app';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '/app';
  if (/^\/(app|claim|team)(\/|$|\?)/.test(trimmed)) return trimmed;
  return '/app';
}

export default function NoonPingAuth({ initialMode }: { initialMode: 'login' | 'register' }) {
  const site = useSite();
  const turnstileSiteKey = site.turnstileSiteKey ?? null;
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [regEmailRequired, setRegEmailRequired] = useState(false);
  const [regCode, setRegCode] = useState('');
  const [regCodeSent, setRegCodeSent] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const turnstileHostRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);
  const loginTabRef = useRef<HTMLButtonElement | null>(null);
  const regTabRef = useRef<HTMLButtonElement | null>(null);
  const formId = useId();

  const destination = safeReturnPath(new URLSearchParams(window.location.search).get('redirect'));

  useTitle(mode === 'register' ? L('注册 NoonPing 账号', 'Create NoonPing account') : L('登录 NoonPing', 'Sign in to NoonPing'));

  useEffect(() => { setMode(initialMode); setError(null); }, [initialMode]);

  useEffect(() => {
    let active = true;
    api.me()
      .then(() => { if (active) navigate(destination, true, true); })
      .catch(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [destination]);

  useEffect(() => {
    let active = true;
    api.registerEmailRequirement().then(r => { if (active) setRegEmailRequired(Boolean(r.required)); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!turnstileSiteKey || checking) return;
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
  }, [turnstileSiteKey, checking, mode]);

  function resetTurnstile() {
    setTurnstileToken(null);
    if (turnstileWidgetIdRef.current && window.turnstile) {
      try { window.turnstile.reset(turnstileWidgetIdRef.current); } catch { /* ignore */ }
    }
  }

  function onTabKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const next = mode === 'login' ? 'register' : 'login';
      setMode(next);
      setError(null);
      (next === 'login' ? loginTabRef : regTabRef).current?.focus();
    }
  }

  async function onSendRegCode() {
    if (!email.trim()) {
      setError(L('请先填写注册邮箱。', 'Enter your email address first.'));
      return;
    }
    if (turnstileSiteKey && !turnstileToken) {
      setError(L('请先完成人机验证后再发送验证码。', 'Complete human verification first.'));
      return;
    }
    setSendingCode(true);
    setError(null);
    try {
      await api.sendRegisterEmailCode(email.trim(), turnstileToken ?? undefined);
      setRegCodeSent(true);
      resetTurnstile();
    } catch (err) {
      setError(errorText(err));
      resetTurnstile();
    } finally {
      setSendingCode(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (turnstileSiteKey && !turnstileToken) {
      setError(L('请先完成人机验证后再继续。', 'Please complete human verification before continuing.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const trimmedEmail = email.trim();
      if (mode === 'register') {
        const fallbackName = trimmedEmail.split('@')[0]?.slice(0, 60) || 'NoonPing User';
        await api.register({
          email: trimmedEmail,
          password,
          displayName: displayName.trim() || fallbackName,
          ...(regEmailRequired && regCode.trim() ? { emailCode: regCode.trim() } : {}),
          ...(turnstileToken ? { turnstileToken } : {}),
        });
      } else {
        await api.login(trimmedEmail, password, turnstileToken ?? undefined);
      }
      navigate(destination, true, true);
    } catch (err) {
      setError(errorText(err));
      resetTurnstile();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="np-page np-host-page">
      <NoonPingTopBar current="auth" user={null} />
      <main className="np-auth-main">
        <section className="np-auth-card">
          <div>
            <span className="np-host-kicker">NoonPing Web</span>
            <h1 className="np-host-title">
              {mode === 'register' ? L('创建 NoonPing 账号', 'Create your NoonPing account') : L('登录 NoonPing 工作台', 'Sign in to NoonPing')}
            </h1>
            <p className="np-host-lead">
              {mode === 'register'
                ? L('USIMBox 老用户建议使用相同邮箱注册，发起云托管时自动免密匹配。', 'USIMBox users: register with the same email for one-click cloud hosting.')
                : L('登录后可在网页端管理托管号码、收发双向短信及充值余额。', 'Manage hosted numbers, send two-way SMS, and top up your wallet on the web.')}
            </p>
          </div>

          {checking ? (
            <p className="np-host-lead" role="status">{L('正在核对登录状态…', 'Checking session…')}</p>
          ) : (
            <form className="np-host-login" onSubmit={onSubmit}>
              <div className="np-host-auth-tabs" role="tablist" aria-label={L('登录或注册', 'Sign in or register')}>
                <button
                  ref={loginTabRef}
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  tabIndex={mode === 'login' ? 0 : -1}
                  onClick={() => { setMode('login'); setError(null); }}
                  onKeyDown={onTabKeyDown}
                >
                  {L('登录', 'Sign in')}
                </button>
                <button
                  ref={regTabRef}
                  type="button"
                  role="tab"
                  aria-selected={mode === 'register'}
                  tabIndex={mode === 'register' ? 0 : -1}
                  onClick={() => { setMode('register'); setError(null); }}
                  onKeyDown={onTabKeyDown}
                >
                  {L('免费注册', 'Create account')}
                </button>
              </div>

              <div className="np-host-field-group">
                <label htmlFor={`${formId}-email`}>{L('邮箱地址', 'Email address')}</label>
                <input
                  id={`${formId}-email`}
                  type="email"
                  autoComplete="email"
                  required
                  placeholder={L('name@example.com', 'name@example.com')}
                  value={email}
                  onChange={e => { setEmail(e.target.value); setRegCodeSent(false); setRegCode(''); }}
                />
              </div>

              {mode === 'register' && (
                <div className="np-host-field-group">
                  <label htmlFor={`${formId}-name`}>{L('显示名称（选填）', 'Display name (optional)')}</label>
                  <input
                    id={`${formId}-name`}
                    type="text"
                    autoComplete="nickname"
                    maxLength={60}
                    placeholder={L('留空默认使用邮箱前缀', 'Defaults to your email prefix')}
                    value={displayName}
                    onChange={e => setDisplayName(e.target.value)}
                  />
                </div>
              )}

              <div className="np-host-field-group">
                <label htmlFor={`${formId}-password`}>{L('登录密码', 'Password')}</label>
                <div className="np-host-password-wrap">
                  <input
                    id={`${formId}-password`}
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                    required
                    minLength={mode === 'register' ? 8 : 1}
                    maxLength={72}
                    placeholder={mode === 'register' ? L('设置密码（至少 8 位）', 'Create password (min 8 chars)') : L('输入登录密码', 'Enter password')}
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

              {mode === 'register' && regEmailRequired && (
                <div className="np-host-field-group">
                  <label htmlFor={`${formId}-code`}>{L('6 位邮箱验证码', '6-digit email code')}</label>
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
                    <button type="button" disabled={sendingCode || !email.trim()} onClick={() => void onSendRegCode()}>
                      {sendingCode ? L('发送中…', 'Sending…') : regCodeSent ? L('重发', 'Resend') : L('发送验证码', 'Send code')}
                    </button>
                  </div>
                </div>
              )}

              {turnstileSiteKey ? <div ref={turnstileHostRef} /> : null}
              {error ? <div role="alert">{error}</div> : null}

              <button
                type="submit"
                disabled={busy || (!!turnstileSiteKey && !turnstileToken) || (mode === 'register' && regEmailRequired && regCode.length !== 6)}
              >
                {busy
                  ? (mode === 'register' ? L('正在注册…', 'Creating account…') : L('正在登录…', 'Signing in…'))
                  : (mode === 'register' ? L('注册并进入工作台', 'Create account & continue') : L('登录并进入工作台', 'Sign in to console'))}
              </button>
            </form>
          )}
        </section>
      </main>
    </div>
  );
}
