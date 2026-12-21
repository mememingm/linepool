import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { User } from '@linepool/contracts';
import { api, errorText } from '../api';
import { useBatchHostingLink } from '../hosting/link';
import { TeamConsole } from '../team/TeamConsole';
import { L } from '../i18n';
import { usd } from '../money';
import { useSite } from '../site';
import { NoonPingTopBar } from './NoonPingTopBar';
import './noonping-public.css';

export default function NoonPingTeam() {
  const site = useSite();
  const turnstileSiteKey = site.turnstileSiteKey ?? null;
  const { link: batchLink, expired: batchLinkExpired, beforeLogin: beforeBatchLogin, finish: finishBatchLink } = useBatchHostingLink();
  const [user, setUser] = useState<User | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const turnstileHostRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);
  const initialTeamId = new URLSearchParams(window.location.search).get('teamId');
  const formId = useId();

  const loadSession = useCallback(async () => {
    setCheckingAuth(true);
    try { setUser(await api.me()); } catch { setUser(null); } finally { setCheckingAuth(false); }
  }, []);

  const refreshUser = useCallback(async () => {
    try { setUser(await api.me()); } catch { /* Keep current user; next write reports 401. */ }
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
      setAuthError(L('请先完成人机验证后再登录。', 'Please complete human verification before signing in.'));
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
    <div className="np-page np-team-page">
      <NoonPingTopBar current="team" user={user} onLoggedOut={() => setUser(null)} onBeforeAuthNav={beforeBatchLogin} />
      <main style={{ padding: '0 16px' }}>
        <section className={`np-team-page__shell${!user ? ' np-team-page__shell--auth' : ''}`}>
          <div>
            <div className="np-host-kicker">NoonPing Official Teams</div>
            <h1 className="np-host-title">{L('NoonPing 官方团队工作台', 'NoonPing Official Team Console')}</h1>
            <p className="np-host-lead">
              {L(
                '统一管理团队云托管号码池、单卡/批量 USIMBox 入云、员工子账号派号、A→B 换人隔离交接与只读业务聊天授权。',
                'Manage team cloud-hosted number pools, USIMBox single/batch imports, staff accounts, A→B SIP-gated reassignments, and read-only business chat handovers.',
              )}
            </p>
          </div>

          {checkingAuth ? (
            <p className="np-host-lead" role="status">{L('正在核对登录状态…', 'Checking your session…')}</p>
          ) : !user ? (
            <form className="np-host-login" onSubmit={onLogin}>
              <p>{L('请登录 NoonPing 官方老板账号（普通本站账号即可，无需注册代理商）。', 'Sign in with your NoonPing owner account (no agent registration required).')}</p>

              <div className="np-host-field-group">
                <label htmlFor={`${formId}-email`}>{L('账号邮箱', 'Account email')}</label>
                <input
                  id={`${formId}-email`}
                  type="email"
                  autoComplete="email"
                  required
                  placeholder={L('NoonPing 账号邮箱', 'NoonPing email')}
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                />
              </div>

              <div className="np-host-field-group">
                <label htmlFor={`${formId}-password`}>{L('登录密码', 'Password')}</label>
                <div className="np-host-password-wrap">
                  <input
                    id={`${formId}-password`}
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    placeholder={L('登录密码', 'Password')}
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

              {turnstileSiteKey ? <div ref={turnstileHostRef} /> : null}
              {authError ? <div role="alert">{authError}</div> : null}

              <button type="submit" disabled={signingIn || (!!turnstileSiteKey && !turnstileToken)}>
                {signingIn ? L('正在登录…', 'Signing in…') : L('登录并进入团队工作台', 'Sign in to Team Console')}
              </button>
            </form>
          ) : (
            <TeamConsole
              user={user}
              api={api}
              L={L}
              usd={usd}
              batchLink={batchLink}
              batchLinkExpired={batchLinkExpired}
              finishBatchLink={finishBatchLink}
              onRefreshUser={() => { void refreshUser(); }}
              initialTeamId={initialTeamId}
            />
          )}
        </section>
      </main>
    </div>
  );
}
