import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ApiError, api, errorText } from '../../lib/api';
import { L } from '../../lib/i18n';
import { safeRedirect, useSession } from '../../lib/session';
import { Button, Field, Label, Notice, Rule } from '../../design/primitives';
import { PublicShell } from '../shell/PublicShell';
import { PcLogin } from './PcLogin';
import { TurnstileWidget } from './Turnstile';

type Mode = 'login' | 'register' | 'forgot' | 'reset';

export function Auth({ mode }: { mode: Mode }) {
  const [search] = useSearchParams();
  const redirect = safeRedirect(search.get('redirect'));
  const query = search.get('redirect') ? `?redirect=${encodeURIComponent(redirect)}` : '';
  const siteQuery = useQuery({ queryKey: ['site'], queryFn: ({ signal }) => api.site(signal), staleTime: 60_000 });
  const turnstileSiteKey = siteQuery.data && (siteQuery.data.kind === 'OFFICIAL' || siteQuery.data.kind === 'SHOP')
    ? (siteQuery.data.turnstileSiteKey ?? null)
    : null;

  return (
    <PublicShell>
      <div className="dx-auth">
        <section className="dx-auth__art" aria-hidden="true">
          <span className="dx-label">US +1 — {mode === 'register' ? 'NEW LINE' : mode === 'reset' ? 'NEW KEY' : 'SIGN IN'}</span>
          <span style={{ fontFamily: 'var(--dx-font-numeral)', fontStretch: '125%', fontWeight: 900, fontSize: 'clamp(120px, 22vw, 340px)', lineHeight: 0.8, letterSpacing: '-0.04em' }}>
            +<span style={{ color: 'var(--dx-signal)' }}>1</span>
          </span>
          <span className="dx-body-l" style={{ maxWidth: 420 }}>
            {L('一个账号管理你所有的号码：收到的验证码、来往的短信、租期和余额，都在这里。', 'One account for all your numbers: codes, conversations, terms and points.')}
          </span>
        </section>
        <section className="dx-auth__form">
          {mode === 'login' || mode === 'register' ? (
            <nav className="dx-tabs" aria-label={L('登录或注册', 'Sign in or register')}>
              <Link to={`/login${query}`} aria-current={mode === 'login' ? 'page' : undefined}>{L('登录', 'Sign in')}</Link>
              <Link to={`/register${query}`} aria-current={mode === 'register' ? 'page' : undefined}>{L('注册', 'Register')}</Link>
            </nav>
          ) : null}
          {mode === 'login'
            ? <LoginForm redirect={redirect} turnstileSiteKey={turnstileSiteKey} />
            : mode === 'register'
              ? <RegisterForm redirect={redirect} turnstileSiteKey={turnstileSiteKey} />
              : mode === 'forgot'
                ? <ForgotForm turnstileSiteKey={turnstileSiteKey} />
                : <ResetForm />}
          {mode === 'login' ? <div style={{ marginTop: 28, display: 'grid', gap: 16 }}>
            <Rule />
            <p className="dx-muted">{L('提供号码？使用号码服务账号授权登录。', 'Providing numbers? Authorize with your number service account.')}</p>
            <PcLogin />
          </div> : null}
        </section>
      </div>
    </PublicShell>
  );
}

function useAfterSignIn(redirect: string) {
  const { refresh } = useSession();
  const navigate = useNavigate();
  return async () => { await refresh(); navigate(redirect, { replace: true }); };
}

function LoginForm({ redirect, turnstileSiteKey }: { redirect: string; turnstileSiteKey: string | null }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [localError, setLocalError] = useState('');
  const done = useAfterSignIn(redirect);
  const login = useMutation({
    mutationFn: () => api.login(email.trim(), password, turnstileToken ?? undefined),
    onSuccess: done,
    onSettled: () => { if (turnstileSiteKey) setTurnstileReset(n => n + 1); },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setLocalError('');
    if (turnstileSiteKey && !turnstileToken) {
      setLocalError(L('请先完成人机验证', 'Please complete the human verification first.'));
      return;
    }
    login.mutate();
  };
  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <h1 className="dx-h2">{L('登录', 'Sign in')}</h1>
      <Field label={L('邮箱', 'Email')} type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} />
      <Field label={L('密码', 'Password')} type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} />
      <TurnstileWidget siteKey={turnstileSiteKey} onToken={setTurnstileToken} resetKey={turnstileReset} />
      {localError ? <Notice role="alert">{localError}</Notice> : null}
      {login.isError ? <Notice role="alert">{errorText(login.error)}</Notice> : null}
      <Button type="submit" size="lg" block disabled={login.isPending}>{login.isPending ? L('登录中', 'Signing in') : L('登录', 'Sign in')}</Button>
      <Link to="/forgot-password" style={{ alignSelf: 'flex-start' }}>{L('忘记密码', 'Forgot password')}</Link>
    </form>
  );
}

function RegisterForm({ redirect, turnstileSiteKey }: { redirect: string; turnstileSiteKey: string | null }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [codeSent, setCodeSent] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [localError, setLocalError] = useState('');
  const done = useAfterSignIn(redirect);

  const reqQuery = useQuery({
    queryKey: ['register-email-code-req'],
    queryFn: ({ signal }) => api.registerEmailCodeRequirement(signal),
    staleTime: 60_000,
  });
  const codeRequired = reqQuery.data?.required === true;

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => setCooldown(v => Math.max(0, v - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [cooldown > 0]);

  const sendCode = useMutation({
    mutationFn: () => api.sendRegisterEmailCode(email.trim(), turnstileToken ?? undefined),
    onSuccess: res => {
      setCodeSent(true);
      setCooldown(Math.max(30, res.resendAfterSeconds || 60));
    },
    onSettled: () => { if (turnstileSiteKey) setTurnstileReset(n => n + 1); },
  });

  const register = useMutation({
    mutationFn: () => api.register(email.trim(), password, name.trim(), {
      ...(codeRequired ? { emailCode: emailCode.trim() } : {}),
      ...(turnstileToken ? { turnstileToken } : {}),
    }),
    onSuccess: done,
    onSettled: () => { if (turnstileSiteKey) setTurnstileReset(n => n + 1); },
  });

  const handleSendCode = () => {
    setLocalError('');
    if (!email.trim()) {
      setLocalError(L('请先填写邮箱地址', 'Enter your email address first.'));
      return;
    }
    if (turnstileSiteKey && !turnstileToken) {
      setLocalError(L('请先完成人机验证再发送验证码', 'Complete human verification before requesting a code.'));
      return;
    }
    sendCode.mutate();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setLocalError('');
    if (codeRequired && !/^\d{6}$/.test(emailCode.trim())) {
      setLocalError(L('请输入 6 位邮箱验证码', 'Enter the 6-digit email verification code.'));
      return;
    }
    if (turnstileSiteKey && !turnstileToken) {
      setLocalError(L('请先完成人机验证', 'Please complete the human verification first.'));
      return;
    }
    register.mutate();
  };

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <h1 className="dx-h2">{L('创建账号', 'Create an account')}</h1>
      <Field label={L('称呼', 'Name')} autoComplete="nickname" required maxLength={80} value={name} onChange={event => setName(event.target.value)} />
      <Field label={L('邮箱', 'Email')} type="email" autoComplete="email" required value={email} onChange={event => { setEmail(event.target.value); setCodeSent(false); }} />
      {codeRequired ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <Field
            label={L('邮箱验证码', 'Email verification code')}
            inputMode="numeric"
            maxLength={6}
            required
            placeholder="000000"
            value={emailCode}
            onChange={event => setEmailCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
          />
          <Button type="button" variant="outline" disabled={sendCode.isPending || register.isPending || cooldown > 0} onClick={handleSendCode}>
            {sendCode.isPending
              ? L('发送中…', 'Sending...')
              : cooldown > 0
                ? L(`重新发送 (${cooldown}s)`, `Resend (${cooldown}s)`)
                : codeSent
                  ? L('重新发送验证码', 'Resend code')
                  : L('发送邮箱验证码', 'Send email code')}
          </Button>
          {codeSent ? <Notice tone="signal" role="status">{L('验证码已发送，请检查收件箱或垃圾邮件箱。', 'Verification code sent. Check your inbox or spam folder.')}</Notice> : null}
          {sendCode.isError ? <Notice role="alert">{errorText(sendCode.error)}</Notice> : null}
        </div>
      ) : null}
      <Field label={L('密码', 'Password')} type="password" autoComplete="new-password" required minLength={8} value={password}
        hint={L('至少 8 位', 'At least 8 characters')} onChange={event => setPassword(event.target.value)} />
      <TurnstileWidget siteKey={turnstileSiteKey} onToken={setTurnstileToken} resetKey={turnstileReset} />
      {localError ? <Notice role="alert">{localError}</Notice> : null}
      {register.isError ? <Notice role="alert">{errorText(register.error)}</Notice> : null}
      <Button type="submit" size="lg" block disabled={register.isPending || sendCode.isPending}>{register.isPending ? L('创建中', 'Creating') : L('创建账号', 'Create account')}</Button>
    </form>
  );
}

function ForgotForm({ turnstileSiteKey }: { turnstileSiteKey: string | null }) {
  const [email, setEmail] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [localError, setLocalError] = useState('');
  const location = useLocation();
  const forgot = useMutation({
    mutationFn: () => api.forgotPassword(email.trim(), turnstileToken ?? undefined),
    onSettled: () => { if (turnstileSiteKey) setTurnstileReset(n => n + 1); },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setLocalError('');
    if (turnstileSiteKey && !turnstileToken) {
      setLocalError(L('请先完成人机验证', 'Please complete the human verification first.'));
      return;
    }
    forgot.mutate();
  };
  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <Label>{L('找回密码', 'Reset password')}</Label>
      <h1 className="dx-h2">{L('我们会给你的邮箱发一个重置链接', 'We’ll email you a reset link')}</h1>
      <Field label={L('邮箱', 'Email')} type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} />
      <TurnstileWidget siteKey={turnstileSiteKey} onToken={setTurnstileToken} resetKey={turnstileReset} />
      {localError ? <Notice role="alert">{localError}</Notice> : null}
      {forgot.isSuccess ? <Notice tone="signal" role="status">{L('如果这个邮箱注册过，几分钟内会收到邮件。', 'If this email is registered, a message is on its way.')}</Notice> : null}
      {forgot.isError ? <Notice role="alert">{errorText(forgot.error)}</Notice> : null}
      <Button type="submit" size="lg" block disabled={forgot.isPending}>{L('发送重置链接', 'Send reset link')}</Button>
      <Link to={`/login${location.search}`} style={{ alignSelf: 'flex-start' }}>{L('返回登录', 'Back to sign in')}</Link>
    </form>
  );
}

function ResetForm() {
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [localError, setLocalError] = useState('');
  const [invalidToken, setInvalidToken] = useState(!/^[a-f0-9]{64}$/.test(token));
  const [changed, setChanged] = useState(false);

  const reset = useMutation({
    mutationFn: () => api.resetPassword(token, password),
    onSuccess: () => {
      setChanged(true);
      setPassword('');
      setConfirm('');
      window.history.replaceState(null, '', '/reset-password');
    },
    onError: err => {
      if (err instanceof ApiError && err.code === 'INVALID_RESET_TOKEN') setInvalidToken(true);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setLocalError('');
    if (password !== confirm) {
      setLocalError(L('两次输入的新密码不一致', 'Passwords do not match.'));
      return;
    }
    reset.mutate();
  };

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <Label>{L('重置密码', 'Set new password')}</Label>
      <h1 className="dx-h2">{changed ? L('密码已重置', 'Password updated') : L('设置你的新密码', 'Choose a new password')}</h1>
      {invalidToken ? (
        <Notice role="alert">{L('重置链接无效或已过期，请重新申请。', 'This reset link is invalid or expired. Request a new one.')}</Notice>
      ) : changed ? (
        <Notice tone="signal" role="status">{L('请使用新密码重新登录，其他设备上的会话已失效。', 'Sign in with your new password. Sessions on other devices have been revoked.')}</Notice>
      ) : (
        <>
          <Field label={L('新密码', 'New password')} type="password" autoComplete="new-password" required minLength={8} maxLength={72} value={password} onChange={e => setPassword(e.target.value)} />
          <Field label={L('确认新密码', 'Confirm new password')} type="password" autoComplete="new-password" required minLength={8} maxLength={72} value={confirm} onChange={e => setConfirm(e.target.value)} />
          {localError ? <Notice role="alert">{localError}</Notice> : null}
          {reset.isError ? <Notice role="alert">{errorText(reset.error)}</Notice> : null}
          <Button type="submit" size="lg" block disabled={reset.isPending}>{reset.isPending ? L('提交中…', 'Updating...') : L('确认重置密码', 'Reset password')}</Button>
        </>
      )}
      <div style={{ display: 'flex', gap: 16 }}>
        {invalidToken ? <Link to="/forgot-password">{L('重新申请重置链接', 'Request a new link')}</Link> : null}
        <Link to="/login">{L('返回登录', 'Back to sign in')}</Link>
      </div>
    </form>
  );
}
