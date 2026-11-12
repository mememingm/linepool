import { useState, type ReactNode } from 'react';
import { AlertCircle, LogIn, RefreshCw } from 'lucide-react';
import type { PcAuthStartInput, PcCapability, PcConnection } from '../api/contracts';
import { LinepoolApiError } from '../api/client';
import { workspaceApi as api } from '../api/query-client';
import { apiErrorMessages, apiFailureMessage } from '../i18n/api-errors';
import { apiMessage } from '../workspace-reference/workspace-data';
import { useDisplayPreferences } from '../preferences/useDisplayPreferences';
import { ActionButton, DateText, Facts } from '../admin/primitives';

export const pcCapabilityLabels: Record<PcCapability, string> = { SMS_CODE: '短信验证码', NUMBER_LEASE: '号码租用', SEND_SMS: '发送短信' };
const statusLabels: Record<PcConnection['status'], string> = {
  ACTIVE: '连接正常', UNAUTHORIZED: '尚未授权', REFRESHING: '正在续期', UNKNOWN: '授权结果待核对', REAUTH_REQUIRED: '需要重新授权',
};
export function pcError(cause: unknown) {
  if (cause instanceof LinepoolApiError && !apiErrorMessages[cause.code]) return `${cause.message} (${cause.code})`;
  return apiMessage(cause);
}
/**
 * Starts PinClode authorization. Once the authorize URL is obtained the button stays busy until the
 * browser leaves the page, so a second click cannot start another authorization.
 */
export function PcLoginButton({ purpose = 'AGENT_LOGIN', label = '使用 PinClode 登录', appearance = 'admin', hint }: { purpose?: PcAuthStartInput['purpose']; label?: string; appearance?: 'admin' | 'auth'; hint?: string }) {
  const p = useDisplayPreferences();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function start() {
    if (busy) return;
    setBusy(true); setError('');
    try { window.location.assign((await api.pcAuthStart({ purpose })).data.authorizeUrl); }
    catch (cause) { setError(pcError(cause)); setBusy(false); }
  }
  const text = p.t(busy ? '正在打开授权页面…' : label);
  return <div className="lp-pc-login" data-appearance={appearance}>
    {appearance === 'auth'
      ? <button type="button" className="lp-pass-submit" disabled={busy} aria-busy={busy} onClick={() => void start()}><span>{text}</span>{busy ? <RefreshCw size={17} className="lp-pc-spin" aria-hidden="true" /> : <LogIn size={17} aria-hidden="true" />}</button>
      : <ActionButton variant="accent" busy={busy} onClick={() => void start()}>{!busy && <LogIn size={16} aria-hidden="true" />}{text}</ActionButton>}
    {hint && <p className="lp-pc-login-hint">{p.t(busy ? '正在前往 PinClode，请不要关闭页面。' : hint)}</p>}
    {error && <p className={appearance === 'auth' ? 'lp-auth-error' : 'lp-admin-error'} role="alert">{error}</p>}
  </div>;
}

/** What the agent can do about a failed authorization; the message itself still comes from apiFailureMessage. */
const failureNextStep = (code: string) => {
  if (code === 'RATE_LIMITED') return '请等待一分钟左右，再点击下方按钮重新登录。';
  if (code === 'PC_IDENTITY_MISMATCH' || code === 'PC_APPLICATION_NOT_ENABLED') return '在 PinClode 页面确认登录的是正确的 PC 账号，然后重新登录。';
  if (['PC_AGENT_NOT_ACTIVE', 'PC_CONNECTION_NOT_FOUND', 'PC_CONNECTION_MISSING', 'PC_CALLBACK_MISCONFIGURED', 'PC_MOCK_UNAVAILABLE', 'PC_SELF_SERVICE_NOT_CONFIGURED'].includes(code)) return '这个问题需要平台处理，请把下方错误码发给平台管理员。';
  return '点击下方按钮重新发起 PinClode 登录；如果多次失败，请把错误码发给平台管理员。';
};
export function PcAuthFailure({ code }: { code: string | null }) {
  const p = useDisplayPreferences();
  if (!code) return null;
  const reference = code.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  return <div className="lp-pc-failure" role="alert">
    <AlertCircle size={18} aria-hidden="true" />
    <div>
      <strong>{p.t('PinClode 授权未完成')}</strong>
      <p>{apiFailureMessage(code, 400)}</p>
      <p className="lp-pc-failure-next">{p.t(failureNextStep(code))}</p>
      {reference && <code>{reference}</code>}
    </div>
  </div>;
}

/** Full-page entry used before the agent center can be shown: signed out, checking, or the wrong kind of account. */
export function PcAgentGate({ theme, title, description, authError, children }: { theme: string; title: string; description?: string; authError: string | null; children?: ReactNode }) {
  const p = useDisplayPreferences();
  return <main className="lp-admin-access lp-admin-theme lp-pc-gate" data-theme={theme}>
    <section className="lp-pc-gate-card" aria-labelledby="lp-pc-gate-title">
      <a className="lp-pc-gate-brand" href="/"><span className="lp-admin-brand-mark" aria-hidden="true">L</span><span>LINEPOOL</span><small>AGENT</small></a>
      <h1 id="lp-pc-gate-title">{title}</h1>
      {description && <p className="lp-pc-gate-description">{description}</p>}
      <PcAuthFailure code={authError} />
      {children}
    </section>
    <p className="lp-pc-gate-foot">{p.t('PinClode 登录页由 PinClode 提供，PC 账号密码只在 PinClode 页面输入。')}</p>
  </main>;
}
export function PcAuthSteps() {
  const p = useDisplayPreferences();
  return <ol className="lp-pc-steps">{['前往 PinClode，用已开通本站应用的 PC 账号登录', '在 PinClode 确认授权', '自动回到代理中心'].map((step, index) => <li key={step}><span aria-hidden="true">{index + 1}</span>{p.t(step)}</li>)}</ol>;
}
export function PcGateChecking() {
  const p = useDisplayPreferences();
  return <p className="lp-pc-gate-checking" role="status"><RefreshCw size={16} className="lp-pc-spin" aria-hidden="true" />{p.t('正在确认登录状态…')}</p>;
}
export function PcConnectionStatus({ connection }: { connection: PcConnection }) {
  const p = useDisplayPreferences();
  return <span className="lp-admin-status lp-pc-status" data-tone={connection.status === 'ACTIVE' ? 'success' : connection.status === 'REFRESHING' ? 'info' : 'warning'}>{p.t(statusLabels[connection.status])}</span>;
}
export function PcConnectionFacts({ connection }: { connection: PcConnection }) {
  const p = useDisplayPreferences();
  return <><Facts rows={[
    [p.t('PC 账号'), connection.externalAccountId], [p.t('连接状态'), <PcConnectionStatus connection={connection} />],
    [p.t('访问授权到期'), <DateText value={connection.accessExpiresAt} />], [p.t('续期授权到期'), <DateText value={connection.refreshExpiresAt} />],
    [p.t('最近同步'), <DateText value={connection.lastSyncedAt} />], [p.t('下次轮询'), <DateText value={connection.nextPollAt} />],
  ]} />{connection.problem && <p className="lp-admin-warning" role="status">{connection.problem}</p>}</>;
}
