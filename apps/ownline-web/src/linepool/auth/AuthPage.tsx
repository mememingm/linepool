import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff, RefreshCw } from 'lucide-react';
import type { LoginInput, RegisterInput, User } from '../api/contracts';
import { createLinepoolApi, LinepoolApiError } from '../api/client';
import { primeWorkspace, queryClient } from '../api/query-client';
import { apiMessage } from '../workspace-reference/workspace-data';
import { isAgentPath } from '../agent/navigation';
import { loginDestination } from '../welcome/WelcomeLogin';
import { PcLoginButton } from '../agent/pc-components';
import { navigate } from '../../app/router';
import { DisplayToolbar } from '../preferences/DisplayControls';
import { useDisplayPreferences } from '../preferences/useDisplayPreferences';
import { Flaps, reducedMotion, useClock } from '../home/Flaps';
import '../home/home.css';
import './auth.css';
import { BrandWord } from '../../ownline/BrandMark';
import { useSiteBrand, useTurnstileSiteKey } from '../../ownline/site';
import { TurnstileWidget } from '../../ownline/Turnstile';
import { useTitle } from '../../ownline/ui';
import { authFailReason, trackAuthFail } from '../../ownline/analytics';

const api = createLinepoolApi();
export const AUTH_PATHS = { login: '/login', register: '/register' } as const;

// Illustrative US board traffic only; the board header labels it as a sample.
const senders = [
  { from: 'TELEGRAM', to: '+1 (415) •••-0142' }, { from: 'OPENAI', to: '+1 (212) •••-0198' },
  { from: 'GOOGLE', to: '+1 (310) •••-0164' }, { from: 'WHATSAPP', to: '+1 (716) •••-0129' },
  { from: 'X', to: '+1 (646) •••-0183' }, { from: 'DISCORD', to: '+1 (908) •••-0155' },
] as const;
type Arrival = { id: number; time: string; from: string; to: string; code: string };
const sampleCode = () => String(Math.floor(100000 + Math.random() * 900000));
const utcMinute = () => new Date().toISOString().slice(11, 16);

function isAgentRedirect() {
  try {
    const redirect = new URL(new URLSearchParams(window.location.search).get('redirect') ?? '/', window.location.origin);
    return redirect.origin === window.location.origin && !redirect.hash && isAgentPath(redirect.pathname);
  } catch { return false; }
}

export function ArrivalsBoard({ t }: { t: (source: string) => string }) {
  const [rows, setRows] = useState<Arrival[]>(() => senders.slice(0, 5).map((sender, index) => ({ id: index, time: utcMinute(), ...sender, code: sampleCode() })));
  useEffect(() => {
    if (reducedMotion()) return;
    let id = rows.length;
    const timer = window.setInterval(() => {
      const sender = senders[id % senders.length]!;
      setRows(current => [{ id: id++, time: utcMinute(), ...sender, code: sampleCode() }, ...current].slice(0, 5));
    }, 3200);
    return () => window.clearInterval(timer);
  }, []);
  return <div className="lp-arrivals" role="img" aria-label={t('示例收码看板')}>
    <div className="lp-arrivals-head"><span>{t('时间')}</span><span>{t('来自')}</span><span>{t('号码')}</span><span>{t('验证码')}</span></div>
    {rows.map((row, index) => <div key={row.id} className="lp-arrivals-row" data-latest={index === 0 || undefined}>
      <span>{row.time}</span><span>{row.from}</span><span>{row.to}</span>
      <span>{index === 0 ? <Flaps text={row.code} className="lp-flaps-row" /> : row.code}</span>
    </div>)}
  </div>;
}

function strength(password: string) {
  return [password.length >= 8, password.length >= 12, /[a-z]/.test(password) && /[A-Z]/.test(password), /\d/.test(password) && /[^A-Za-z0-9]/.test(password)].filter(Boolean).length;
}

export default function AuthPage({ register }: { register: boolean }) {
  const p = useDisplayPreferences();
  const { t } = p;
  const brand = useSiteBrand();
  const clock = useClock();
  const agentLogin = !brand.isShop && !register && isAgentRedirect();
  const switchingAccount = !brand.isShop && new URLSearchParams(window.location.search).get('switchAccount') === 'local';
  useTitle(t(register ? '注册' : agentLogin ? '代理登录' : '登录'));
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
  // Agent entry (/login?redirect=/agent): PinClode first; the local password form stays one click away.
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
    api.registerEmailRequired({ signal: controller.signal }).then(result => setCodeRequired(result.data.required))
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
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) { setFailure('请先填写正确的邮箱地址'); trackAuthFail('INVALID_EMAIL'); return; }
    if (turnstileSiteKey && !turnstileToken) { setFailure('请先完成人机验证'); return; }
    setFailure(''); setCodeNotice(''); setCodeBusy(true);
    try {
      const result = await api.sendRegisterEmailCode(target, turnstileToken ?? undefined);
      setCodeSentTo(target.toLowerCase()); setResendIn(result.data.resendAfterSeconds);
      setCodeNotice(t('验证码已发送到 {email}，10 分钟内有效。没收到请看看垃圾箱。', { email: target }));
    } catch (cause) { trackAuthFail(authFailReason(cause)); setFailure(apiMessage(cause)); }
    finally { setCodeBusy(false); if (turnstileSiteKey) resetTurnstile(); }
  }
  const agentEntry = agentLogin && !switchingAccount;
  const [showLocal, setShowLocal] = useState(false);
  const showForm = !agentEntry || showLocal;

  const checkSession = useCallback(async (signal?: AbortSignal) => {
    setConnection(''); setChecking(true);
    try {
      const result = await api.me({ signal });
      if (!signal?.aborted) {
        setCurrentUser(result.data);
        if (!switchingAccount) navigate(loginDestination(result.data, brand.isShop), true);
      }
    } catch (cause) {
      if (signal?.aborted) return;
      if (cause instanceof LinepoolApiError && cause.status === 401) setCurrentUser(null);
      else setConnection(apiMessage(cause));
    } finally { if (!signal?.aborted) setChecking(false); }
  }, [switchingAccount, brand.isShop]);
  useEffect(() => {
    const controller = new AbortController();
    void checkSession(controller.signal);
    return () => controller.abort();
  }, [checkSession]);

  async function submit() {
    if (busy) return;
    setFailure('');
    if (register && password !== confirmation) { setFailure('两次输入的密码不一致'); trackAuthFail('PASSWORD_MISMATCH'); return; }
    if (register && codeRequired && !/^\d{6}$/.test(emailCode)) {
      setFailure(codeSentTo ? '请填写邮件里的 6 位验证码' : '请先点击「获取验证码」，验证你的邮箱');
      const target = codeSentTo ? emailCodeRef.current : sendCodeRef.current;
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target?.focus();
      trackAuthFail('EMAIL_CODE_REQUIRED');
      return;
    }
    if (turnstileSiteKey && !turnstileToken) { setFailure('请先完成人机验证'); return; }
    setBusy(true);
    try {
      const captcha = turnstileToken ? { turnstileToken } : {};
      const input: LoginInput | RegisterInput = register ? { email, password, displayName, ...(codeRequired ? { emailCode } : {}), ...captcha } : { email, password, ...captcha };
      const result = 'displayName' in input ? await api.register(input) : await api.login(input);
      setPassword(''); setConfirmation('');
      queryClient.clear();
      await primeWorkspace(result.data);
      navigate(loginDestination(result.data, brand.isShop), true);
    } catch (cause) {
      // The config request may have failed even though the server still requires a code: reveal the form and let the buyer retry.
      if (cause instanceof LinepoolApiError && cause.code === 'EMAIL_CODE_REQUIRED') setCodeRequired(true);
      if (turnstileSiteKey) resetTurnstile();
      trackAuthFail(authFailReason(cause)); setFailure(apiMessage(cause));
    } finally { setBusy(false); }
  }
  const switchTo = (next: 'login' | 'register') => navigate(AUTH_PATHS[next] + window.location.search);
  const trackCaps = (event: KeyboardEvent<HTMLInputElement>) => setCapsLock(event.getModifierState('CapsLock'));
  const spotlight = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty('--spot-x', `${event.clientX - box.left}px`);
    event.currentTarget.style.setProperty('--spot-y', `${event.clientY - box.top}px`);
    event.currentTarget.dataset.lit = '';
  };
  const dim = (event: PointerEvent<HTMLElement>) => { delete event.currentTarget.dataset.lit; };
  const score = strength(password);
  const scoreLabel = ['太短', '一般', '良好', '强', '很强'][score]!;
  const error = failure || connection;
  const cancelDestination = currentUser ? loginDestination(currentUser, brand.isShop) : '/';
  const cancelLabel = currentUser?.role === 'ADMIN' ? '返回管理后台' : currentUser?.authKind === 'PINCLODE' ? '取消切换，返回代理中心' : currentUser ? '返回工作台' : '返回首页';

  return <div className="lp-home lp-auth" lang={p.locale}>
    <aside className="lp-auth-board" aria-label={p.locale === 'en-US' ? `${brand.name} account` : `${brand.name}账户`} onPointerMove={spotlight} onPointerLeave={dim}>
      <div className="lp-auth-board-top">
        <a href="/" className="lp-auth-brand"><BrandWord /></a>
        <span className="lp-auth-clock"><i className="lp-dot" />UTC {clock}</span>
      </div>
      <div className="lp-auth-board-title">
        <p>{t('收码看板')} · {t('示例')}</p>
        <h2>{t(register ? '一个账户，' : agentLogin ? '连接与验证码，' : '每一条验证码，')}<br /><em>{t(register ? '从这里出发。' : agentLogin ? '在这里查看。' : '准时到站。')}</em></h2>
      </div>
      <ArrivalsBoard t={t} />
      <p className="lp-auth-board-foot"><span>{t('号码')} · {t('短信')} · {t('余额')}</span><span>{t('仅接收短信')}</span></p>
    </aside>

    <main className="lp-auth-main">
      <header className="lp-auth-top">
        <a href="/" className="lp-auth-brand lp-auth-brand-mobile"><BrandWord /></a>
        <DisplayToolbar />
        <a href="/" className="lp-home-text-link lp-auth-back"><ArrowLeft size={15} />{t('返回首页')}</a>
      </header>

      <section className="lp-pass" aria-labelledby="lp-auth-title">
        <div className="lp-pass-head">
          <span>{brand.name} · {register ? 'NEW PASS' : agentLogin ? 'AGENT PASS' : 'BOARDING PASS'}</span>
          <span>GATE {register ? 'R-02' : 'L-01'}</span>
        </div>
        <div className="lp-pass-tabs" role="tablist" aria-label={t('账户入口')} data-active={register ? 'register' : 'login'}>
          <button type="button" role="tab" aria-selected={!register} onClick={() => register && switchTo('login')}>{t('登录')}</button>
          <button type="button" role="tab" aria-selected={register} onClick={() => !register && switchTo('register')}>{t('注册')}</button>
        </div>
        <div className="lp-pass-body">
          <h1 id="lp-auth-title">{checking ? t('正在加载账户') : register ? p.locale === 'en-US' ? `Create your ${brand.name} account` : `创建你的${brand.name}账户` : switchingAccount ? t('切换本站账号') : agentEntry ? t('代理登录') : t('欢迎回来')}</h1>
          <p className="lp-pass-sub">{switchingAccount ? t('登录后进入该账号的工作台或管理后台，PC 连接授权会保留。') : register ? t('从一个账户开始，选择适合你的号码。') : t(agentEntry ? '代理账号由 PinClode 管理。点击下方按钮前往 PinClode 授权，完成后自动回到代理中心。' : '登录后继续查看你的号码、短信与余额。')}</p>

          {agentEntry && <div className="lp-auth-agent">
            <ol className="lp-auth-agent-steps">{['前往 PinClode 登录', '确认授权', '回到代理中心'].map((step, index) => <li key={step}><span aria-hidden="true">0{index + 1}</span>{t(step)}</li>)}</ol>
            <PcLoginButton appearance="auth" hint="点击后将跳转到 PinClode 授权页面。" />
            {!showLocal && <p className="lp-auth-agent-alt">{t('不是代理？')}<button type="button" className="lp-auth-link" onClick={() => setShowLocal(true)}>{t('使用本站账号登录')}</button></p>}
          </div>}

          {showForm && <form className={agentEntry ? 'lp-auth-agent-local' : undefined} onSubmit={event => { event.preventDefault(); void submit(); }} aria-busy={busy}>
            <fieldset disabled={busy || checking}>
              {register && <label className="lp-line-field"><span>{t('昵称')}</span><input name="displayName" autoComplete="nickname" required maxLength={80} placeholder={t('怎么称呼你')} value={displayName} onChange={event => setDisplayName(event.target.value)} /></label>}
              <label className="lp-line-field"><span>{t(register ? '邮箱' : '邮箱或用户名')}</span><input name="email" type={register ? 'email' : 'text'} autoComplete="username" inputMode={register ? 'email' : 'text'} required maxLength={254} placeholder={t(register ? '输入你的邮箱地址' : '输入邮箱或用户名')} value={email} onChange={event => { setEmail(event.target.value); if (codeSentTo && event.target.value.trim().toLowerCase() !== codeSentTo) { setCodeNotice(''); setEmailCode(''); } }} aria-describedby={error ? 'lp-auth-error' : undefined} /></label>
              {register && codeRequired && <div className="lp-line-field">
                <label htmlFor="lp-auth-email-code">{t('邮箱验证码')}</label>
                <span className="lp-line-code"><input ref={emailCodeRef} id="lp-auth-email-code" name="emailCode" inputMode="numeric" autoComplete="one-time-code" required maxLength={6} placeholder={t('6 位数字')} value={emailCode} onChange={event => setEmailCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />
                  <button ref={sendCodeRef} type="button" className="lp-auth-link" disabled={codeBusy || resendIn > 0} onClick={() => void sendCode()}>{codeBusy ? t('正在发送…') : resendIn > 0 ? `${resendIn}s` : codeSentTo ? t('重新获取') : t('获取验证码')}</button></span>
                {codeNotice ? <small className="lp-line-hint" role="status">{codeNotice}</small>
                  : !codeSentTo ? <small className="lp-line-hint">{t('请先点击右侧「获取验证码」，将 6 位数字填入此处。')}</small> : null}
              </div>}
              <div className="lp-line-field">
                <span className="lp-line-field-row"><label htmlFor="lp-auth-password">{t('密码')}</label>{!register && <button type="button" className="lp-auth-link" onClick={() => navigate(`/forgot-password${email && email !== 'admin' ? `?email=${encodeURIComponent(email)}` : ''}`)}>{t('忘记密码？')}</button>}</span>
                <span className="lp-line-password"><input id="lp-auth-password" name="password" type={showPassword ? 'text' : 'password'} autoComplete={register ? 'new-password' : 'current-password'} required minLength={8} maxLength={72} placeholder={register ? t('至少 8 个字符') : t('输入密码')} value={password} onChange={event => setPassword(event.target.value)} onKeyUp={trackCaps} onKeyDown={trackCaps} onBlur={() => setCapsLock(false)} /><button type="button" onClick={() => setShowPassword(value => !value)} aria-label={t(showPassword ? '隐藏密码' : '显示密码')} title={t(showPassword ? '隐藏密码' : '显示密码')}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></span>
                {capsLock && <small className="lp-line-hint" role="status">{t('大写锁定已开启')}</small>}
                {register && password && <span className="lp-strength" data-score={score} aria-label={`${t('密码强度')}${p.locale === 'en-US' ? ': ' : '：'}${t(scoreLabel)}`}>{[0, 1, 2, 3].map(index => <i key={index} data-on={index < score || undefined} />)}<small>{t(scoreLabel)}</small></span>}
              </div>
              {register && <label className="lp-line-field"><span className="lp-line-field-row">{t('确认密码')}{confirmation && confirmation === password && <Check size={15} className="lp-line-ok" aria-label={t('密码一致')} />}</span><input name="confirmPassword" type="password" autoComplete="new-password" required maxLength={72} placeholder={t('再次输入密码')} value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>}
              {register && codeConfigFailed && !codeRequired && <p className="lp-line-hint" role="status">{p.locale === 'en-US' ? 'Could not load the email-code settings.' : '邮箱验证码配置读取失败。'}{' '}<button type="button" className="lp-auth-link" onClick={() => setCodeConfigAttempt(value => value + 1)}>{t('重试')}</button></p>}
              <TurnstileWidget siteKey={turnstileSiteKey} onToken={setTurnstileToken} resetKey={turnstileReset} theme={p.theme === 'dark' ? 'dark' : 'light'} language={p.locale === 'en-US' ? 'en' : 'zh-cn'} />
              {error && <p id="lp-auth-error" className="lp-auth-error" role="alert">{t(error)}</p>}
              {codeMissing && !error && <small className="lp-line-hint">{t(codeSentTo ? '填写 6 位邮箱验证码后即可创建账户' : '请先获取并填写邮箱验证码')}</small>}
              {connection
                ? <button type="button" className="lp-pass-submit" onClick={() => void checkSession()}><span>{t('重新连接')}</span><RefreshCw size={17} /></button>
                : <button type="submit" className="lp-pass-submit" disabled={codeMissing}><span>{busy ? t('正在提交…') : register ? t('创建账户') : t('登录')}</span><ArrowRight size={18} /></button>}
              {register && !brand.isShop && <p className="lp-line-hint" style={{ marginTop: 10, textAlign: 'center' }}>
                {p.locale === 'en-US'
                  ? <>By creating an account, you agree to our <a href="/terms" className="lp-auth-link">Terms of Service</a> and <a href="/privacy" className="lp-auth-link">Privacy Policy</a>.</>
                  : <>创建账户即表示同意 <a href="/terms" className="lp-auth-link">服务条款与合规声明</a> 及 <a href="/privacy" className="lp-auth-link">隐私政策</a>。</>}
              </p>}
            </fieldset>
          </form>}
          {agentEntry && !showForm && error && <p id="lp-auth-error" className="lp-auth-error" role="alert">{t(error)}</p>}
          {switchingAccount && <p className="lp-auth-switch"><button type="button" className="lp-auth-link" disabled={busy || checking} onClick={() => navigate(cancelDestination)}>{t(cancelLabel)}</button></p>}
          {showForm && <p className="lp-auth-switch">{register ? t('已有账户？') : t('没有账户？')}<button type="button" className="lp-auth-link" disabled={busy} onClick={() => switchTo(register ? 'login' : 'register')}>{register ? t('登录') : t('注册')}</button></p>}
          {/* PinClode sign-in is only offered on the agent entry (/agent -> /login?redirect=/agent), not to ordinary buyers. */}
        </div>
        <div className="lp-pass-stub">
          <p>{register ? t(brand.isShop ? '注册后自动进入工作台。' : '注册后自动进入控制台。活动期间，新账户可在总览免费领一个体验号。') : brand.isShop ? p.locale === 'en-US' ? 'Shop buyers sign in with their registered email and password.' : '本店买家账号使用注册邮箱与密码登录。' : t('使用注册的账号或邮箱与密码登录。')}</p>
          <span className="lp-barcode" aria-hidden />
          <span className="lp-pass-stub-code" aria-hidden>ADMIT ONE · RECEIVE ONLY</span>
        </div>
      </section>
    </main>
  </div>;
}
