import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { useTheme } from 'next-themes';
import type { LoginInput, RegisterInput, User } from '@westripa/contracts';
import { navigate } from '../../app/router';
import { api, OwnlineApiError, setExpectedUser } from '../api';
import { authFailReason, trackAuthFail } from '../analytics';
import { BrandWord } from '../BrandMark';
import { L, LOCALE, isEn } from '../i18n';
import { useSiteBrand, useTurnstileSiteKey } from '../site';
import { TurnstileWidget } from '../Turnstile';
import { useTitle } from '../ui';
import { authApi, authErrorText, isAgentPath, loginDestination } from './auth-api';
import { ArrivalsBoard, AuthToolbar, onBoardDim, onBoardSpotlight, PcLoginButton, useClock } from './auth-shared';
import './auth.css';

export const AUTH_PATHS = { login: '/login', register: '/register' } as const;

function isAgentRedirect() {
  try {
    const redirect = new URL(new URLSearchParams(window.location.search).get('redirect') ?? '/', window.location.origin);
    return redirect.origin === window.location.origin && !redirect.hash && isAgentPath(redirect.pathname);
  } catch { return false; }
}

function strength(password: string) {
  return [
    password.length >= 8,
    password.length >= 12,
    /[a-z]/.test(password) && /[A-Z]/.test(password),
    /\d/.test(password) && /[^A-Za-z0-9]/.test(password),
  ].filter(Boolean).length;
}

const STRENGTH_LABELS = [
  ['太短', 'Too short'],
  ['一般', 'Fair'],
  ['良好', 'Good'],
  ['强', 'Strong'],
  ['很强', 'Very strong'],
] as const;

export default function AuthPage({ register }: { register: boolean }) {
  const { resolvedTheme } = useTheme();
  const dark = resolvedTheme === 'dark';
  const brand = useSiteBrand();
  const clock = useClock();
  const agentLogin = !brand.isShop && !register && isAgentRedirect();
  const switchingAccount = !brand.isShop && new URLSearchParams(window.location.search).get('switchAccount') === 'local';
  useTitle(register ? L('注册', 'Sign up') : agentLogin ? L('代理登录', 'Agent sign in') : L('登录', 'Sign in'));

  const [checking, setChecking] = useState(true);
  const [connection, setConnection] = useState('');
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  // OwnLine asks for an emailed 6-digit code before creating the account (only when the server says so).
  const [codeRequired, setCodeRequired] = useState(false);
  const [emailCode, setEmailCode] = useState('');
  const [codeSentTo, setCodeSentTo] = useState('');
  const [codeBusy, setCodeBusy] = useState(false);
  const [codeNotice, setCodeNotice] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const [codeConfigFailed, setCodeConfigFailed] = useState(false);
  const [codeConfigAttempt, setCodeConfigAttempt] = useState(0);
  const emailCodeRef = useRef<HTMLInputElement>(null);
  const sendCodeRef = useRef<HTMLButtonElement>(null);
  const codeMissing = register && codeRequired && !/^\d{6}$/.test(emailCode);

  const turnstileSiteKey = useTurnstileSiteKey();
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const resetTurnstile = () => { setTurnstileToken(null); setTurnstileReset(n => n + 1); };

  useEffect(() => {
    if (!register) return;
    const controller = new AbortController();
    setCodeConfigFailed(false);
    authApi.registerEmailRequired(controller.signal)
      .then(result => setCodeRequired(result.required))
      .catch(() => { if (!controller.signal.aborted) setCodeConfigFailed(true); });
    return () => controller.abort();
  }, [register, codeConfigAttempt]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setTimeout(() => setResendIn(value => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  async function sendCode() {
    if (codeBusy || resendIn > 0) return;
    const target = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      setFailure(L('请先填写正确的邮箱地址', 'Enter a valid email address first.'));
      trackAuthFail('INVALID_EMAIL');
      return;
    }
    if (turnstileSiteKey && !turnstileToken) {
      setFailure(L('请先完成人机验证', 'Please complete the human verification first.'));
      return;
    }
    setFailure('');
    setCodeNotice('');
    setCodeBusy(true);
    try {
      const result = await authApi.sendRegisterEmailCode(target, turnstileToken ?? undefined);
      setCodeSentTo(target.toLowerCase());
      setResendIn(result.resendAfterSeconds);
      setCodeNotice(L(
        `验证码已发送到 ${target}，10 分钟内有效。没收到请看看垃圾箱。`,
        `Code sent to ${target}. It is valid for 10 minutes; check your spam folder if it does not arrive.`,
      ));
    } catch (cause) {
      trackAuthFail(authFailReason(cause));
      setFailure(authErrorText(cause));
    } finally {
      setCodeBusy(false);
      if (turnstileSiteKey) resetTurnstile();
    }
  }

  // Agent entry (/login?redirect=/agent): PinClode first; the local password form stays one click away.
  const agentEntry = agentLogin && !switchingAccount;
  const [showLocal, setShowLocal] = useState(false);
  const showForm = !agentEntry || showLocal;

  const checkSession = useCallback(async (signal?: AbortSignal) => {
    setConnection('');
    setChecking(true);
    try {
      const user = await api.me(signal);
      if (!signal?.aborted) {
        setCurrentUser(user);
        if (!switchingAccount) {
          setExpectedUser(user.id);
          navigate(loginDestination(user, brand.isShop), true);
        }
      }
    } catch (cause) {
      if (signal?.aborted) return;
      if (cause instanceof OwnlineApiError && cause.status === 401) setCurrentUser(null);
      else setConnection(authErrorText(cause));
    } finally {
      if (!signal?.aborted) setChecking(false);
    }
  }, [switchingAccount, brand.isShop]);

  useEffect(() => {
    const controller = new AbortController();
    void checkSession(controller.signal);
    return () => controller.abort();
  }, [checkSession]);

  async function submit() {
    if (busy) return;
    setFailure('');
    if (register && password !== confirmation) {
      setFailure(L('两次输入的密码不一致', 'The passwords do not match.'));
      trackAuthFail('PASSWORD_MISMATCH');
      return;
    }
    if (register && codeRequired && !/^\d{6}$/.test(emailCode)) {
      setFailure(codeSentTo
        ? L('请填写邮件里的 6 位验证码', 'Enter the 6-digit code from the email.')
        : L('请先点击「获取验证码」，验证你的邮箱', 'Click “Send code” to verify your email first.'));
      const target = codeSentTo ? emailCodeRef.current : sendCodeRef.current;
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target?.focus();
      trackAuthFail('EMAIL_CODE_REQUIRED');
      return;
    }
    if (turnstileSiteKey && !turnstileToken) {
      setFailure(L('请先完成人机验证', 'Please complete the human verification first.'));
      return;
    }
    setBusy(true);
    try {
      const captcha = turnstileToken ? { turnstileToken } : {};
      const input: LoginInput | RegisterInput = register
        ? { email, password, displayName, ...(codeRequired ? { emailCode } : {}), ...captcha }
        : { email, password, ...captcha };
      const user = 'displayName' in input ? await authApi.register(input) : await authApi.login(input);
      setPassword('');
      setConfirmation('');
      setExpectedUser(user.id);
      navigate(loginDestination(user, brand.isShop), true);
    } catch (cause) {
      // The config request may have failed even though the server still requires a code: reveal the form and let the buyer retry.
      if (cause instanceof OwnlineApiError && cause.code === 'EMAIL_CODE_REQUIRED') setCodeRequired(true);
      if (turnstileSiteKey) resetTurnstile();
      trackAuthFail(authFailReason(cause));
      setFailure(authErrorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const switchTo = (next: 'login' | 'register') => navigate(AUTH_PATHS[next] + window.location.search);
  const trackCaps = (event: KeyboardEvent<HTMLInputElement>) => setCapsLock(event.getModifierState('CapsLock'));
  const score = strength(password);
  const [scoreZh, scoreEn] = STRENGTH_LABELS[score]!;
  const scoreLabel = L(scoreZh, scoreEn);
  const error = failure || connection;
  const cancelDestination = currentUser ? loginDestination(currentUser, brand.isShop) : '/';
  const cancelLabel = currentUser?.role === 'ADMIN'
    ? L('返回管理后台', 'Back to admin console')
    : currentUser?.authKind === 'PINCLODE'
      ? L('取消切换，返回代理中心', 'Cancel and return to the agent center')
      : currentUser
        ? L('返回工作台', 'Back to workspace')
        : L('返回首页', 'Back to home');

  const agentSteps = [
    L('前往 PinClode 登录', 'Sign in at PinClode'),
    L('确认授权', 'Authorize'),
    L('回到代理中心', 'Back to the agent center'),
  ];

  return <div className="lp-home lp-auth" lang={LOCALE}>
    <aside className="lp-auth-board" aria-label={isEn ? `${brand.name} account` : `${brand.name}账户`} onPointerMove={onBoardSpotlight} onPointerLeave={onBoardDim}>
      <div className="lp-auth-board-top">
        <a href="/" className="lp-auth-brand"><BrandWord /></a>
        <span className="lp-auth-clock"><i className="lp-dot" />UTC {clock}</span>
      </div>
      <div className="lp-auth-board-title">
        <p>{L('收码看板', 'Arrivals')} · {L('示例', 'Sample')}</p>
        <h2>
          {register ? L('一个账户，', 'One account,') : agentLogin ? L('连接与验证码，', 'Connections and codes,') : L('每一条验证码，', 'Every code,')}
          <br />
          <em>{register ? L('从这里出发。', 'starts here.') : agentLogin ? L('在这里查看。', 'view them here.') : L('准时到站。', 'right on time.')}</em>
        </h2>
      </div>
      <ArrivalsBoard />
      <p className="lp-auth-board-foot">
        <span>{L('号码', 'Numbers')} · {L('短信', 'Messages')} · {L('余额', 'Balance')}</span>
        <span>{L('仅接收短信', 'Receive-only SMS')}</span>
      </p>
    </aside>

    <main className="lp-auth-main">
      <header className="lp-auth-top">
        <a href="/" className="lp-auth-brand lp-auth-brand-mobile"><BrandWord /></a>
        <AuthToolbar />
        <a href="/" className="lp-home-text-link lp-auth-back"><ArrowLeft size={15} />{L('返回首页', 'Back to home')}</a>
      </header>

      <section className="lp-pass" aria-labelledby="lp-auth-title">
        <div className="lp-pass-head">
          <span>{brand.name} · {register ? 'NEW PASS' : agentLogin ? 'AGENT PASS' : 'BOARDING PASS'}</span>
          <span>GATE {register ? 'R-02' : 'L-01'}</span>
        </div>
        <div className="lp-pass-tabs" role="tablist" aria-label={L('账户入口', 'Account access')} data-active={register ? 'register' : 'login'}>
          <button type="button" role="tab" aria-selected={!register} onClick={() => register && switchTo('login')}>{L('登录', 'Sign in')}</button>
          <button type="button" role="tab" aria-selected={register} onClick={() => !register && switchTo('register')}>{L('注册', 'Sign up')}</button>
        </div>
        <div className="lp-pass-body">
          <h1 id="lp-auth-title">
            {checking ? L('正在加载账户', 'Loading account')
              : register ? (isEn ? `Create your ${brand.name} account` : `创建你的${brand.name}账户`)
                : switchingAccount ? L('切换本站账号', 'Switch local account')
                  : agentEntry ? L('代理登录', 'Agent sign in')
                    : L('欢迎回来', 'Welcome back')}
          </h1>
          <p className="lp-pass-sub">
            {switchingAccount
              ? L('登录后进入该账号的工作台或管理后台，PC 连接授权会保留。', 'Sign in to this account’s workspace or admin console. Your PC connection authorization will remain active.')
              : register
                ? L('从一个账户开始，选择适合你的号码。', 'Start with one account and choose a number that suits you.')
                : agentEntry
                  ? L('代理账号由 PinClode 管理。点击下方按钮前往 PinClode 授权，完成后自动回到代理中心。', 'Agent accounts are managed by PinClode. Continue to PinClode to authorize; you will return to the agent center automatically.')
                  : L('登录后继续查看你的号码、短信与余额。', 'Sign in to pick up your numbers, messages and balance.')}
          </p>

          {agentEntry && <div className="lp-auth-agent">
            <ol className="lp-auth-agent-steps">
              {agentSteps.map((step, index) => <li key={index}><span aria-hidden="true">0{index + 1}</span>{step}</li>)}
            </ol>
            <PcLoginButton hint={L('点击后将跳转到 PinClode 授权页面。', 'You will be taken to the PinClode authorization page.')} />
            {!showLocal && <p className="lp-auth-agent-alt">
              {L('不是代理？', 'Not an agent?')}
              <button type="button" className="lp-auth-link" onClick={() => setShowLocal(true)}>{L('使用本站账号登录', 'Sign in with a site account')}</button>
            </p>}
          </div>}

          {showForm && <form className={agentEntry ? 'lp-auth-agent-local' : undefined} onSubmit={event => { event.preventDefault(); void submit(); }} aria-busy={busy}>
            <fieldset disabled={busy || checking}>
              {register && <label className="lp-line-field">
                <span>{L('昵称', 'Display name')}</span>
                <input name="displayName" autoComplete="nickname" required maxLength={80} placeholder={L('怎么称呼你', 'Your display name')} value={displayName} onChange={event => setDisplayName(event.target.value)} />
              </label>}
              <label className="lp-line-field">
                <span>{register ? L('邮箱', 'Email') : L('邮箱或用户名', 'Email or username')}</span>
                <input
                  name="email"
                  type={register ? 'email' : 'text'}
                  autoComplete="username"
                  inputMode={register ? 'email' : 'text'}
                  required
                  maxLength={254}
                  placeholder={register ? L('输入你的邮箱地址', 'Enter your email address') : L('输入邮箱或用户名', 'Enter your email or username')}
                  value={email}
                  onChange={event => {
                    setEmail(event.target.value);
                    if (codeSentTo && event.target.value.trim().toLowerCase() !== codeSentTo) {
                      setCodeNotice('');
                      setEmailCode('');
                    }
                  }}
                  aria-describedby={error ? 'lp-auth-error' : undefined}
                />
              </label>
              {register && codeRequired && <div className="lp-line-field">
                <label htmlFor="lp-auth-email-code">{L('邮箱验证码', 'Email code')}</label>
                <span className="lp-line-code">
                  <input
                    ref={emailCodeRef}
                    id="lp-auth-email-code"
                    name="emailCode"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    required
                    maxLength={6}
                    placeholder={L('6 位数字', '6 digits')}
                    value={emailCode}
                    onChange={event => setEmailCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  />
                  <button ref={sendCodeRef} type="button" className="lp-auth-link" disabled={codeBusy || resendIn > 0} onClick={() => void sendCode()}>
                    {codeBusy ? L('正在发送…', 'Sending…') : resendIn > 0 ? `${resendIn}s` : codeSentTo ? L('重新获取', 'Resend') : L('获取验证码', 'Send code')}
                  </button>
                </span>
                {codeNotice ? <small className="lp-line-hint" role="status">{codeNotice}</small>
                  : !codeSentTo ? <small className="lp-line-hint">{L('请先点击右侧「获取验证码」，将 6 位数字填入此处。', 'Click “Send code” on the right and enter the 6-digit code here.')}</small> : null}
              </div>}
              <div className="lp-line-field">
                <span className="lp-line-field-row">
                  <label htmlFor="lp-auth-password">{L('密码', 'Password')}</label>
                  {!register && <button type="button" className="lp-auth-link" onClick={() => navigate(`/forgot-password${email && email !== 'admin' ? `?email=${encodeURIComponent(email)}` : ''}`)}>{L('忘记密码？', 'Forgot password?')}</button>}
                </span>
                <span className="lp-line-password">
                  <input
                    id="lp-auth-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={register ? 'new-password' : 'current-password'}
                    required
                    minLength={8}
                    maxLength={72}
                    placeholder={register ? L('至少 8 个字符', 'At least 8 characters') : L('输入密码', 'Enter your password')}
                    value={password}
                    onChange={event => setPassword(event.target.value)}
                    onKeyUp={trackCaps}
                    onKeyDown={trackCaps}
                    onBlur={() => setCapsLock(false)}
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
                {capsLock && <small className="lp-line-hint" role="status">{L('大写锁定已开启', 'Caps Lock is on')}</small>}
                {register && password && <span className="lp-strength" data-score={score} aria-label={`${L('密码强度', 'Password strength')}${isEn ? ': ' : '：'}${scoreLabel}`}>
                  {[0, 1, 2, 3].map(index => <i key={index} data-on={index < score || undefined} />)}
                  <small>{scoreLabel}</small>
                </span>}
              </div>
              {register && <label className="lp-line-field">
                <span className="lp-line-field-row">
                  {L('确认密码', 'Confirm password')}
                  {confirmation && confirmation === password && <Check size={15} className="lp-line-ok" aria-label={L('密码一致', 'Passwords match')} />}
                </span>
                <input name="confirmPassword" type="password" autoComplete="new-password" required maxLength={72} placeholder={L('再次输入密码', 'Enter your password again')} value={confirmation} onChange={event => setConfirmation(event.target.value)} />
              </label>}
              {register && codeConfigFailed && !codeRequired && <p className="lp-line-hint" role="status">
                {L('邮箱验证码配置读取失败。', 'Could not load the email-code settings.')}{' '}
                <button type="button" className="lp-auth-link" onClick={() => setCodeConfigAttempt(value => value + 1)}>{L('重试', 'Retry')}</button>
              </p>}
              <TurnstileWidget siteKey={turnstileSiteKey} onToken={setTurnstileToken} resetKey={turnstileReset} theme={dark ? 'dark' : 'light'} language={isEn ? 'en' : 'zh-cn'} />
              {error && <p id="lp-auth-error" className="lp-auth-error" role="alert">{error}</p>}
              {codeMissing && !error && <small className="lp-line-hint">
                {codeSentTo
                  ? L('填写 6 位邮箱验证码后即可创建账户', 'Enter the 6-digit email code to create your account.')
                  : L('请先获取并填写邮箱验证码', 'Get and enter the email verification code first.')}
              </small>}
              {connection
                ? <button type="button" className="lp-pass-submit" onClick={() => void checkSession()}><span>{L('重新连接', 'Reconnect')}</span><RefreshCw size={17} /></button>
                : <button type="submit" className="lp-pass-submit" disabled={codeMissing}><span>{busy ? L('正在提交…', 'Submitting...') : register ? L('创建账户', 'Create account') : L('登录', 'Sign in')}</span><ArrowRight size={18} /></button>}
              {register && !brand.isShop && <p className="lp-line-hint" style={{ marginTop: 10, textAlign: 'center' }}>
                {isEn
                  ? <>By creating an account, you agree to our <a href="/terms" className="lp-auth-link">Terms of Service</a> and <a href="/privacy" className="lp-auth-link">Privacy Policy</a>.</>
                  : <>创建账户即表示同意 <a href="/terms" className="lp-auth-link">服务条款与合规声明</a> 及 <a href="/privacy" className="lp-auth-link">隐私政策</a>。</>}
              </p>}
            </fieldset>
          </form>}
          {agentEntry && !showForm && error && <p id="lp-auth-error" className="lp-auth-error" role="alert">{error}</p>}
          {switchingAccount && <p className="lp-auth-switch"><button type="button" className="lp-auth-link" disabled={busy || checking} onClick={() => navigate(cancelDestination)}>{cancelLabel}</button></p>}
          {showForm && <p className="lp-auth-switch">
            {register ? L('已有账户？', 'Already have an account?') : L('没有账户？', 'No account yet?')}
            <button type="button" className="lp-auth-link" disabled={busy} onClick={() => switchTo(register ? 'login' : 'register')}>
              {register ? L('登录', 'Sign in') : L('注册', 'Sign up')}
            </button>
          </p>}
          {/* PinClode sign-in is only offered on the agent entry (/agent -> /login?redirect=/agent), not to ordinary buyers. */}
        </div>
        <div className="lp-pass-stub">
          <p>
            {register
              ? (brand.isShop
                ? L('注册后自动进入工作台。', 'You are signed in to your console right after sign-up.')
                : L('注册后自动进入控制台。活动期间，新账户可在总览免费领一个体验号。', 'You are signed in to your console right after sign-up. While the launch offer runs, new accounts can claim a free trial number on the Overview.'))
              : brand.isShop
                ? L('本店买家账号使用注册邮箱与密码登录。', 'Shop buyers sign in with their registered email and password.')
                : L('使用注册的账号或邮箱与密码登录。', 'Sign in with your account or email and password.')}
          </p>
          <span className="lp-barcode" aria-hidden />
          <span className="lp-pass-stub-code" aria-hidden>ADMIT ONE · RECEIVE ONLY</span>
        </div>
      </section>
    </main>
  </div>;
}
