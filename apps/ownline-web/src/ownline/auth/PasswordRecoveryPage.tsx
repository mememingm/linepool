import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff } from 'lucide-react';
import { useTheme } from 'next-themes';
import { OwnlineApiError, setExpectedUser } from '../api';
import { IS_DUPLEX } from '../brand';
import { BrandWord } from '../BrandMark';
import { L, LOCALE, isEn } from '../i18n';
import { useSiteBrand, useTurnstileSiteKey } from '../site';
import { TurnstileWidget } from '../Turnstile';
import { useTitle } from '../ui';
import { authApi, authErrorText } from './auth-api';
import { ArrivalsBoard, AuthToolbar, onBoardDim, onBoardSpotlight, useClock } from './auth-shared';
import './auth.css';

/** Forgot / reset password, on the same boarding-pass layout as the sign-in page. */
export default function PasswordRecoveryPage({ reset }: { reset: boolean }) {
  const { resolvedTheme } = useTheme();
  const dark = resolvedTheme === 'dark';
  const brand = useSiteBrand();
  const clock = useClock();

  const [email, setEmail] = useState(() => new URLSearchParams(window.location.search).get('email') ?? '');
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [invalidToken, setInvalidToken] = useState(reset && !/^[a-f0-9]{64}$/.test(token));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [sent, setSent] = useState(false);
  const [changed, setChanged] = useState(false);
  const [retryAfter, setRetryAfter] = useState(0);

  const turnstileSiteKey = useTurnstileSiteKey();
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const resetTurnstile = () => { setTurnstileToken(null); setTurnstileReset(n => n + 1); };

  const title = reset ? L('重置密码', 'Reset password') : L('找回密码', 'Recover password');
  useTitle(title);

  useEffect(() => {
    if (!retryAfter) return;
    const timer = window.setInterval(() => setRetryAfter(value => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [retryAfter > 0]);

  async function submit() {
    if (busy || (!reset && retryAfter > 0)) return;
    setFailure('');
    if (reset && password !== confirmation) {
      setFailure(L('两次输入的新密码不一致', 'The new passwords do not match'));
      return;
    }
    if (reset && new TextEncoder().encode(password).length > 72) {
      setFailure(L('密码不能超过 72 个 UTF-8 字节', 'The password must not exceed 72 UTF-8 bytes'));
      return;
    }
    if (!reset && turnstileSiteKey && !turnstileToken) {
      setFailure(L('请先完成人机验证', 'Please complete the human verification first.'));
      return;
    }
    setBusy(true);
    try {
      if (reset) {
        await authApi.resetPassword({ token, newPassword: password });
        setExpectedUser(null);
        setChanged(true);
        setPassword('');
        setConfirmation('');
        window.history.replaceState(null, '', '/reset-password');
      } else {
        await authApi.forgotPassword({ email, ...(turnstileToken ? { turnstileToken } : {}) });
        setSent(true);
        setRetryAfter(60);
      }
    } catch (cause) {
      if (cause instanceof OwnlineApiError && cause.code === 'INVALID_RESET_TOKEN') setInvalidToken(true);
      setFailure(authErrorText(cause));
    } finally {
      setBusy(false);
      if (!reset && turnstileSiteKey) resetTurnstile();
    }
  }

  return <div className="lp-home lp-auth" lang={LOCALE}>
    <aside className="lp-auth-board" aria-label={isEn ? `${brand.name} account` : `${brand.name}账户`} onPointerMove={onBoardSpotlight} onPointerLeave={onBoardDim}>
      <div className="lp-auth-board-top">
        <a href="/" className="lp-auth-brand"><BrandWord /></a>
        <span className="lp-auth-clock"><i className="lp-dot" />UTC {clock}</span>
      </div>
      <div className="lp-auth-board-title">
        <p>{L('收码看板', 'Arrivals')} · {L('示例', 'Sample')}</p>
        <h2>{L('换一把钥匙，', 'A new key,')}<br /><em>{L('号码和短信都还在。', 'your numbers and messages stay.')}</em></h2>
      </div>
      <ArrivalsBoard />
      <p className="lp-auth-board-foot">
        <span>{L('号码', 'Numbers')} · {L('短信', 'Messages')} · {L('余额', 'Balance')}</span>
        <span>{IS_DUPLEX ? L('双向短信 · 语音通话', 'Two-way SMS · Voice') : L('仅接收短信', 'Receive-only SMS')}</span>
      </p>
    </aside>

    <main className="lp-auth-main">
      <header className="lp-auth-top">
        <a href="/" className="lp-auth-brand lp-auth-brand-mobile"><BrandWord /></a>
        <AuthToolbar />
        <a href={IS_DUPLEX ? '/' : '/login'} className="lp-home-text-link lp-auth-back">
          <ArrowLeft size={15} />
          {IS_DUPLEX ? L('返回首页', 'Back to home') : L('返回登录', 'Back to sign in')}
        </a>
      </header>

      <section className="lp-pass" aria-labelledby="lp-recovery-title">
        <div className="lp-pass-head">
          <span>{brand.name} · {reset ? 'NEW KEY' : 'LOST PASS'}</span>
          <span>GATE {reset ? 'K-04' : 'K-03'}</span>
        </div>
        <div className="lp-pass-body">
          <h1 id="lp-recovery-title">{changed ? L('密码已重置', 'Password reset') : title}</h1>
          <p className="lp-pass-sub">
            {changed
              ? (IS_DUPLEX
                  ? L('请返回 NoonPing App 使用新密码重新登录，其他设备上的登录已失效。', 'Return to the NoonPing app and sign in with your new password. Sessions on other devices have been revoked.')
                  : L('请使用新密码重新登录，其他设备上的登录已失效。', 'Sign in with your new password. Sessions on other devices have been revoked.'))
              : reset
                ? L('设置新密码，重新访问你的账户。', 'Set a new password to access your account again.')
                : L('输入注册邮箱，我们会向该邮箱发送重置链接。', 'Enter your registered email to receive a password reset link.')}
          </p>

          {invalidToken && <p className="lp-auth-error" role="alert">{L('重置链接无效或已过期，请重新申请。', 'This reset link is invalid or expired. Request a new one.')}</p>}
          {sent && <p className="lp-line-hint" role="status">{L('如果该邮箱已注册且账号可用，你会收到重置邮件。请检查收件箱和垃圾邮件。', 'If this email belongs to an active account, you will receive a reset email. Check your inbox and spam folder.')}</p>}

          {!changed && !invalidToken && <form onSubmit={event => { event.preventDefault(); void submit(); }} aria-busy={busy}>
            <fieldset disabled={busy}>
              {reset ? <>
                <div className="lp-line-field">
                  <label htmlFor="lp-reset-password">{L('新密码', 'New password')}</label>
                  <span className="lp-line-password">
                    <input
                      id="lp-reset-password"
                      name="newPassword"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      minLength={8}
                      maxLength={72}
                      placeholder={L('至少 8 个字符', 'At least 8 characters')}
                      value={password}
                      onChange={event => setPassword(event.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(value => !value)}
                      aria-label={showPassword ? L('隐藏密码', 'Hide password') : L('显示密码', 'Show password')}
                      title={showPassword ? L('隐藏密码', 'Hide password') : L('显示密码', 'Show password')}
                    >
                      {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </span>
                </div>
                <label className="lp-line-field">
                  <span className="lp-line-field-row">
                    {L('确认新密码', 'Confirm new password')}
                    {confirmation && confirmation === password && <Check size={15} className="lp-line-ok" aria-label={L('密码一致', 'Passwords match')} />}
                  </span>
                  <input name="confirmPassword" type="password" autoComplete="new-password" required minLength={8} maxLength={72} placeholder={L('再次输入密码', 'Enter your password again')} value={confirmation} onChange={event => setConfirmation(event.target.value)} />
                </label>
              </> : <label className="lp-line-field">
                <span>{L('注册邮箱', 'Registered email')}</span>
                <input name="email" type="email" autoComplete="email" required maxLength={254} placeholder={L('输入你的邮箱地址', 'Enter your email address')} value={email} onChange={event => { setEmail(event.target.value); setSent(false); }} />
              </label>}
              {!reset && <TurnstileWidget siteKey={turnstileSiteKey} onToken={setTurnstileToken} resetKey={turnstileReset} theme={dark ? 'dark' : 'light'} language={isEn ? 'en' : 'zh-cn'} />}
              {failure && !invalidToken && <p className="lp-auth-error" role="alert">{failure}</p>}
              <button type="submit" className="lp-pass-submit" disabled={!reset && retryAfter > 0}>
                <span>
                  {busy
                    ? L('正在提交…', 'Submitting...')
                    : reset
                      ? L('确认重置密码', 'Reset password')
                      : sent || retryAfter > 0
                        ? L('重新发送', 'Send again')
                        : L('发送重置链接', 'Send reset link')}
                  {!reset && retryAfter > 0 ? ` (${retryAfter}s)` : ''}
                </span>
                <ArrowRight size={18} />
              </button>
            </fieldset>
          </form>}

          {changed
            ? (IS_DUPLEX
                ? <a className="lp-pass-submit" href="/get"><span>{L('获取 NoonPing App', 'Get the NoonPing app')}</span><ArrowRight size={18} /></a>
                : <a className="lp-pass-submit" href="/login"><span>{L('返回登录', 'Back to sign in')}</span><ArrowRight size={18} /></a>)
            : <p className="lp-auth-switch">
                {reset && <><a className="lp-auth-link" href="/forgot-password">{L('重新申请重置链接', 'Request a new reset link')}</a>{' · '}</>}
                <a className="lp-auth-link" href={IS_DUPLEX ? '/' : '/login'}>{IS_DUPLEX ? L('返回首页', 'Back to home') : L('返回登录', 'Back to sign in')}</a>
              </p>}
        </div>
        <div className="lp-pass-stub">
          <p>
            {brand.isShop
              ? L('仅适用于本店买家账号。无法使用注册邮箱时，请联系店主。', 'For buyer accounts at this shop. Contact the shop owner if you cannot access your registered email.')
              : L('无法使用注册邮箱时，请联系管理员协助重置密码。', 'If you cannot access your registered email, contact an administrator to reset your password.')}
            {' '}
            {L('重置链接 30 分钟内有效，且只能使用一次。', 'Reset links expire in 30 minutes and can be used only once.')}
          </p>
          <span className="lp-barcode" aria-hidden />
          <span className="lp-pass-stub-code" aria-hidden>{IS_DUPLEX ? 'ADMIT ONE · NOONPING' : 'ADMIT ONE · RECEIVE ONLY'}</span>
        </div>
      </section>
    </main>
  </div>;
}
