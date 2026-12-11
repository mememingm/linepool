import { useEffect, useState } from 'react';
import { api, errorText, OwnlineApiError } from '../api';
import { Button, Field, Modal, Notice, go } from '../ui';
import { loginHref } from '../session';
import { SupportLink } from '../SupportLink';
import { useTurnstileSiteKey } from '../site';
import { TurnstileWidget } from '../Turnstile';
import { L } from '../i18n';

export interface EmailSignInFormProps {
  claimGuest?: boolean;
  redirectTo: string;
  onSignedIn: (user: { id: string }) => void;
  showPasswordLink?: boolean;
}

/** Email + 6-digit code form. Existing buyers are signed in; a new email gets an account (password can be set later). */
export function EmailSignInForm({ claimGuest = false, redirectTo, onSignedIn, showPasswordLink = false }: EmailSignInFormProps) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const turnstileSiteKey = useTurnstileSiteKey();
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const resetTurnstile = () => { setTurnstileToken(null); setTurnstileReset(n => n + 1); };
  const fallbackHref = loginHref(redirectTo);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait(value => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);

  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const send = async () => {
    if (busy || !validEmail || wait > 0) return;
    if (turnstileSiteKey && !turnstileToken) { setError(new OwnlineApiError(400, 'TURNSTILE_REQUIRED', 'Human verification required')); return; }
    setBusy(true); setError(null);
    try {
      const result = await api.emailSignInCode(email.trim(), turnstileToken ?? undefined);
      setSentTo(email.trim().toLowerCase()); setWait(result.resendAfterSeconds);
      setCode('');
    } catch (failure) {
      // No verification email on this site: fall back to the normal sign-in page.
      if (failure instanceof OwnlineApiError && failure.status === 404) { go(fallbackHref); return; }
      const retry = failure instanceof OwnlineApiError && (failure.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds;
      if (retry) setWait(retry);
      setError(failure);
    } finally { setBusy(false); if (turnstileSiteKey) resetTurnstile(); }
  };

  const confirm = async () => {
    if (busy || !sentTo || code.length !== 6) return;
    setBusy(true); setError(null);
    try { onSignedIn(await api.emailSignIn(sentTo, code, claimGuest)); } catch (failure) { setError(failure); } finally { setBusy(false); }
  };

  const passwordOnly = error instanceof OwnlineApiError && error.code === 'PASSWORD_LOGIN_REQUIRED';
  const emailInUse = error instanceof OwnlineApiError && error.code === 'GUEST_EMAIL_IN_USE';
  const needsNewCode = emailInUse || (error instanceof OwnlineApiError && error.code === 'EMAIL_CODE_EXPIRED');
  const guestExpired = error instanceof OwnlineApiError && error.code === 'LEGACY_GUEST_EXPIRED';

  return <form className="ol-stack" onSubmit={event => { event.preventDefault(); void (sentTo ? confirm() : send()); }}>
    <Field label={L('邮箱', 'Email')}>
      <input type="email" autoComplete="email" inputMode="email" value={email} disabled={busy}
        onChange={event => { setEmail(event.target.value); setSentTo(null); setCode(''); setWait(0); setError(null); }} placeholder="you@example.com" />
    </Field>
    {sentTo && <Field label={L('邮箱验证码', 'Email code')} hint={L(`已发到 ${sentTo}，10 分钟内有效`, `Sent to ${sentTo}, valid for 10 minutes`)}>
      <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code} disabled={busy}
        onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder={L('6 位数字', '6 digits')} />
    </Field>}
    {(!sentTo || wait === 0) && <TurnstileWidget siteKey={turnstileSiteKey} onToken={setTurnstileToken} resetKey={turnstileReset} language={L('zh-cn', 'en')} />}
    {error !== null && <Notice tone="bad">{passwordOnly
      ? <>{L('这个邮箱需要用密码登录。', 'This account signs in with its password.')} <a href={fallbackHref}>{L('去登录', 'Sign in')}</a></>
      : emailInUse ? L('这个邮箱已注册，请用另一个邮箱保存访客订单和余额。', 'This email already has an account. Use another email to keep the guest orders and balance.')
      : guestExpired ? <>{L('访客会话已过期，请提供原付款记录。', 'This guest session has expired. Please have your original payment record ready.')} <SupportLink /></>
      : errorText(error)}</Notice>}
    <div className="ol-row" style={{ flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
      <div className="ol-row" style={{ flexWrap: 'wrap', gap: 10 }}>
        {sentTo && <Button variant="ghost" disabled={busy || wait > 0} onClick={() => void send()}>
          {wait > 0 ? L(`${wait} 秒后重发`, `Resend in ${wait}s`) : L('重发验证码', 'Resend code')}</Button>}
        <Button type="submit" disabled={busy || guestExpired || (sentTo ? code.length !== 6 || needsNewCode : !validEmail || wait > 0)}>
          {busy ? L('请稍候…', 'Please wait…') : sentTo ? L('验证并继续', 'Verify and continue') : L('发送验证码', 'Send code')}</Button>
      </div>
      {showPasswordLink && <a className="ol-btn ol-btn-quiet ol-btn-sm" href={fallbackHref}>{L('已有密码？去登录', 'Have a password? Sign in')}</a>}
    </div>
  </form>;
}

/** Modal wrapper around EmailSignInForm (used by /otp). */
export function EmailSignInModal({ claimGuest, redirectTo, onClose, onSignedIn }: {
  claimGuest: boolean; redirectTo: string; onClose: () => void; onSignedIn: (user: { id: string }) => void;
}) {
  return <Modal title={claimGuest ? L('保存访客订单和余额', 'Keep guest orders and balance') : L('用邮箱继续', 'Continue with email')} onClose={onClose}
    desc={claimGuest
      ? L('验证一个尚未注册的邮箱。原有订单和余额会留在这个账号里。', 'Verify an email address that has no account yet. Your existing orders and balance will stay on this account.')
      : L('收一个验证码就能下单。新邮箱会自动开通账户，退款和订单都留在这个账户里，换设备也能找回。', 'Get a code and pay. A new email opens an account, so refunds and orders stay with you on any device.')}>
    <EmailSignInForm claimGuest={claimGuest} redirectTo={redirectTo} onSignedIn={onSignedIn} />
  </Modal>;
}
