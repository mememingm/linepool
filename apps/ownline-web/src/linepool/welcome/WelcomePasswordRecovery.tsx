import { useEffect, useState, type PointerEvent } from 'react';
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff } from 'lucide-react';
import { createLinepoolApi, LinepoolApiError } from '../api/client';
import { apiMessage } from '../workspace-reference/workspace-data';
import { queryClient } from '../api/query-client';
import { ArrivalsBoard } from '../auth/AuthPage';
import { DisplayToolbar } from '../preferences/DisplayControls';
import { useDisplayPreferences } from '../preferences/useDisplayPreferences';
import { useClock } from '../home/Flaps';
import '../home/home.css';
import '../auth/auth.css';
import { BrandWord } from '../../ownline/BrandMark';
import { useSiteBrand, useTurnstileSiteKey } from '../../ownline/site';
import { TurnstileWidget } from '../../ownline/Turnstile';
import { useTitle } from '../../ownline/ui';

const api = createLinepoolApi();

/**
 * Forgot / reset password, on the same boarding-pass layout as the sign-in page.
 * (It used to sit on LinePool's animated scene, loaded in an iframe; the site's `X-Frame-Options: DENY` blocks that
 * frame, which left a broken-page icon and light text on grey. 2026-11-23.)
 */
export default function WelcomePasswordRecovery({ reset }: { reset: boolean }) {
  const p = useDisplayPreferences();
  const { t } = p;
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
  const title = reset ? '重置密码' : '找回密码';
  useTitle(t(title));

  useEffect(() => {
    if (!retryAfter) return;
    const timer = window.setInterval(() => setRetryAfter(value => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [retryAfter > 0]);

  async function submit() {
    if (busy || (!reset && retryAfter > 0)) return;
    setFailure('');
    if (reset && password !== confirmation) { setFailure('两次输入的新密码不一致'); return; }
    if (reset && new TextEncoder().encode(password).length > 72) { setFailure('密码不能超过 72 个 UTF-8 字节'); return; }
    if (!reset && turnstileSiteKey && !turnstileToken) { setFailure('请先完成人机验证'); return; }
    setBusy(true);
    try {
      if (reset) {
        await api.resetPassword({ token, newPassword: password });
        queryClient.clear();
        setChanged(true); setPassword(''); setConfirmation('');
        window.history.replaceState(null, '', '/reset-password');
      } else {
        await api.forgotPassword({ email, ...(turnstileToken ? { turnstileToken } : {}) });
        setSent(true); setRetryAfter(60);
      }
    } catch (cause) {
      if (cause instanceof LinepoolApiError && cause.code === 'INVALID_RESET_TOKEN') setInvalidToken(true);
      setFailure(apiMessage(cause));
    } finally { setBusy(false); if (!reset && turnstileSiteKey) resetTurnstile(); }
  }

  const spotlight = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty('--spot-x', `${event.clientX - box.left}px`);
    event.currentTarget.style.setProperty('--spot-y', `${event.clientY - box.top}px`);
    event.currentTarget.dataset.lit = '';
  };
  const dim = (event: PointerEvent<HTMLElement>) => { delete event.currentTarget.dataset.lit; };

  return <div className="lp-home lp-auth" lang={p.locale}>
    <aside className="lp-auth-board" aria-label={p.locale === 'en-US' ? `${brand.name} account` : `${brand.name}账户`} onPointerMove={spotlight} onPointerLeave={dim}>
      <div className="lp-auth-board-top">
        <a href="/" className="lp-auth-brand"><BrandWord /></a>
        <span className="lp-auth-clock"><i className="lp-dot" />UTC {clock}</span>
      </div>
      <div className="lp-auth-board-title">
        <p>{t('收码看板')} · {t('示例')}</p>
        <h2>{t('换一把钥匙，')}<br /><em>{t('号码和短信都还在。')}</em></h2>
      </div>
      <ArrivalsBoard t={t} />
      <p className="lp-auth-board-foot"><span>{t('号码')} · {t('短信')} · {t('积分')}</span><span>{t('仅接收短信')}</span></p>
    </aside>

    <main className="lp-auth-main">
      <header className="lp-auth-top">
        <a href="/" className="lp-auth-brand lp-auth-brand-mobile"><BrandWord /></a>
        <DisplayToolbar />
        <a href="/login" className="lp-home-text-link lp-auth-back"><ArrowLeft size={15} />{t('返回登录')}</a>
      </header>

      <section className="lp-pass" aria-labelledby="lp-recovery-title">
        <div className="lp-pass-head">
          <span>{brand.name} · {reset ? 'NEW KEY' : 'LOST PASS'}</span>
          <span>GATE {reset ? 'K-04' : 'K-03'}</span>
        </div>
        <div className="lp-pass-body">
          <h1 id="lp-recovery-title">{t(changed ? '密码已重置' : title)}</h1>
          <p className="lp-pass-sub">{t(changed ? '请使用新密码重新登录，其他设备上的登录已失效。' : reset ? '设置新密码，重新访问你的账户。' : '输入注册邮箱，我们会向该邮箱发送重置链接。')}</p>

          {invalidToken && <p className="lp-auth-error" role="alert">{t('重置链接无效或已过期，请重新申请。')}</p>}
          {sent && <p className="lp-line-hint" role="status">{t('如果该邮箱已注册且账号可用，你会收到重置邮件。请检查收件箱和垃圾邮件。')}</p>}

          {!changed && !invalidToken && <form onSubmit={event => { event.preventDefault(); void submit(); }} aria-busy={busy}>
            <fieldset disabled={busy}>
              {reset ? <>
                <div className="lp-line-field">
                  <label htmlFor="lp-reset-password">{t('新密码')}</label>
                  <span className="lp-line-password"><input id="lp-reset-password" name="newPassword" type={showPassword ? 'text' : 'password'} autoComplete="new-password" required minLength={8} maxLength={72} placeholder={t('至少 8 个字符')} value={password} onChange={event => setPassword(event.target.value)} /><button type="button" onClick={() => setShowPassword(value => !value)} aria-label={t(showPassword ? '隐藏密码' : '显示密码')} title={t(showPassword ? '隐藏密码' : '显示密码')}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></span>
                </div>
                <label className="lp-line-field"><span className="lp-line-field-row">{t('确认新密码')}{confirmation && confirmation === password && <Check size={15} className="lp-line-ok" aria-label={t('密码一致')} />}</span><input name="confirmPassword" type="password" autoComplete="new-password" required minLength={8} maxLength={72} placeholder={t('再次输入密码')} value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>
              </> : <label className="lp-line-field"><span>{t('注册邮箱')}</span><input name="email" type="email" autoComplete="email" required maxLength={254} placeholder={t('输入你的邮箱地址')} value={email} onChange={event => { setEmail(event.target.value); setSent(false); }} /></label>}
              {!reset && <TurnstileWidget siteKey={turnstileSiteKey} onToken={setTurnstileToken} resetKey={turnstileReset} theme={p.theme === 'dark' ? 'dark' : 'light'} language={p.locale === 'en-US' ? 'en' : 'zh-cn'} />}
              {failure && !invalidToken && <p className="lp-auth-error" role="alert">{t(failure)}</p>}
              <button type="submit" className="lp-pass-submit" disabled={!reset && retryAfter > 0}><span>{t(busy ? '正在提交…' : reset ? '确认重置密码' : sent || retryAfter > 0 ? '重新发送' : '发送重置链接')}{!reset && retryAfter > 0 ? ` (${retryAfter}s)` : ''}</span><ArrowRight size={18} /></button>
            </fieldset>
          </form>}

          {changed
            ? <a className="lp-pass-submit" href="/login"><span>{t('返回登录')}</span><ArrowRight size={18} /></a>
            : <p className="lp-auth-switch">{reset && <><a className="lp-auth-link" href="/forgot-password">{t('重新申请重置链接')}</a>{' · '}</>}<a className="lp-auth-link" href="/login">{t('返回登录')}</a></p>}
        </div>
        <div className="lp-pass-stub">
          <p>{brand.isShop
            ? p.locale === 'en-US' ? 'For buyer accounts at this shop. Contact the shop owner if you cannot access your registered email.' : '仅适用于本店买家账号。无法使用注册邮箱时，请联系店主。'
            : t('无法使用注册邮箱时，请联系管理员协助重置密码。')} {t('重置链接 30 分钟内有效，且只能使用一次。')}</p>
          <span className="lp-barcode" aria-hidden />
          <span className="lp-pass-stub-code" aria-hidden>ADMIT ONE · RECEIVE ONLY</span>
        </div>
      </section>
    </main>
  </div>;
}
