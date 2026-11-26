import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { api, errorText } from '../../lib/api';
import { L } from '../../lib/i18n';
import { safeRedirect, useSession } from '../../lib/session';
import { Button, Field, Label, Notice, Rule } from '../../design/primitives';
import { PublicShell } from '../shell/PublicShell';
import { PcLogin } from './PcLogin';

type Mode = 'login' | 'register' | 'forgot';

export function Auth({ mode }: { mode: Mode }) {
  const [search] = useSearchParams();
  const redirect = safeRedirect(search.get('redirect'));
  const query = search.get('redirect') ? `?redirect=${encodeURIComponent(redirect)}` : '';
  return (
    <PublicShell>
      <div className="dx-auth">
        <section className="dx-auth__art" aria-hidden="true">
          <span className="dx-label">US +1 — {mode === 'register' ? 'NEW LINE' : 'SIGN IN'}</span>
          <span style={{ fontFamily: 'var(--dx-font-numeral)', fontStretch: '125%', fontWeight: 900, fontSize: 'clamp(120px, 22vw, 340px)', lineHeight: 0.8, letterSpacing: '-0.04em' }}>
            +<span style={{ color: 'var(--dx-signal)' }}>1</span>
          </span>
          <span className="dx-body-l" style={{ maxWidth: 420 }}>
            {L('一个账号管理你所有的号码：收到的验证码、来往的短信、租期和余额，都在这里。', 'One account for all your numbers: codes, conversations, terms and points.')}
          </span>
        </section>
        <section className="dx-auth__form">
          {mode !== 'forgot' ? (
            <nav className="dx-tabs" aria-label={L('登录或注册', 'Sign in or register')}>
              <Link to={`/login${query}`} aria-current={mode === 'login' ? 'page' : undefined}>{L('登录', 'Sign in')}</Link>
              <Link to={`/register${query}`} aria-current={mode === 'register' ? 'page' : undefined}>{L('注册', 'Register')}</Link>
            </nav>
          ) : null}
          {mode === 'login' ? <LoginForm redirect={redirect} /> : mode === 'register' ? <RegisterForm redirect={redirect} /> : <ForgotForm />}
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

function LoginForm({ redirect }: { redirect: string }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const done = useAfterSignIn(redirect);
  const login = useMutation({ mutationFn: () => api.login(email.trim(), password), onSuccess: done });
  const submit = (event: FormEvent) => { event.preventDefault(); login.mutate(); };
  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <h1 className="dx-h2">{L('登录', 'Sign in')}</h1>
      <Field label={L('邮箱', 'Email')} type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} />
      <Field label={L('密码', 'Password')} type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} />
      {login.isError ? <Notice role="alert">{errorText(login.error)}</Notice> : null}
      <Button type="submit" size="lg" block disabled={login.isPending}>{login.isPending ? L('登录中', 'Signing in') : L('登录', 'Sign in')}</Button>
      <Link to="/forgot" style={{ alignSelf: 'flex-start' }}>{L('忘记密码', 'Forgot password')}</Link>
    </form>
  );
}

function RegisterForm({ redirect }: { redirect: string }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const done = useAfterSignIn(redirect);
  const register = useMutation({ mutationFn: () => api.register(email.trim(), password, name.trim()), onSuccess: done });
  const submit = (event: FormEvent) => { event.preventDefault(); register.mutate(); };
  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <h1 className="dx-h2">{L('创建账号', 'Create an account')}</h1>
      <Field label={L('称呼', 'Name')} autoComplete="nickname" required maxLength={80} value={name} onChange={event => setName(event.target.value)} />
      <Field label={L('邮箱', 'Email')} type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} />
      <Field label={L('密码', 'Password')} type="password" autoComplete="new-password" required minLength={8} value={password}
        hint={L('至少 8 位', 'At least 8 characters')} onChange={event => setPassword(event.target.value)} />
      {register.isError ? <Notice role="alert">{errorText(register.error)}</Notice> : null}
      <Button type="submit" size="lg" block disabled={register.isPending}>{register.isPending ? L('创建中', 'Creating') : L('创建账号', 'Create account')}</Button>
    </form>
  );
}

function ForgotForm() {
  const [email, setEmail] = useState('');
  const location = useLocation();
  const forgot = useMutation({ mutationFn: () => api.forgotPassword(email.trim()) });
  const submit = (event: FormEvent) => { event.preventDefault(); forgot.mutate(); };
  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <Label>{L('找回密码', 'Reset password')}</Label>
      <h1 className="dx-h2">{L('我们会给你的邮箱发一个重置链接', 'We’ll email you a reset link')}</h1>
      <Field label={L('邮箱', 'Email')} type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} />
      {forgot.isSuccess ? <Notice tone="signal" role="status">{L('如果这个邮箱注册过，几分钟内会收到邮件。', 'If this email is registered, a message is on its way.')}</Notice> : null}
      {forgot.isError ? <Notice role="alert">{errorText(forgot.error)}</Notice> : null}
      <Button type="submit" size="lg" block disabled={forgot.isPending}>{L('发送重置链接', 'Send reset link')}</Button>
      <Link to={`/login${location.search}`} style={{ alignSelf: 'flex-start' }}>{L('返回登录', 'Back to sign in')}</Link>
    </form>
  );
}
