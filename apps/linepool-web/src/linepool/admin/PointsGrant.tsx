import { useRef, useState } from 'react';
import { Check, Coins } from 'lucide-react';
import type { AdminUser } from '@linepool/contracts/admin';
import { createLinepoolApi, LinepoolApiError } from '../api/client';
import { apiFailureMessage } from '../i18n/api-errors';
import { useDisplayPreferences } from '../preferences/useDisplayPreferences';
import { publicUserNo } from '../public-id';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { ActionButton, Modal } from './primitives';

const api = createLinepoolApi();

/** LinePool beta only: manual point grants until real payment opens. Rendered only when the server switch is on. */
export function PointsGrantAction({ user, onGranted }: { user: AdminUser; onGranted: () => void }) {
  const p = useDisplayPreferences();
  const [open, setOpen] = useState(false);
  return <div className="lp-admin-points-grant">
    <ActionButton onClick={() => setOpen(true)} disabled={user.account_status !== 'ACTIVE' || user.auth_kind !== 'LOCAL'}><Coins size={15} />{p.t('加积分')}</ActionButton>
    <small>{p.t('内测期间使用，正式开通支付后关闭')}</small>
    {open && <PointsGrantDialog user={user} onClose={() => setOpen(false)} onGranted={() => { setOpen(false); onGranted(); }} />}
  </div>;
}

function PointsGrantDialog({ user, onClose, onGranted }: { user: AdminUser; onClose: () => void; onGranted: () => void }) {
  const p = useDisplayPreferences();
  // One key per dialog; a request that was never sent may get a fresh key when the values change.
  const key = useRef(crypto.randomUUID());
  const sent = useRef(false);
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [step, setStep] = useState<'form' | 'confirm'>('form');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const amount = Number(points);
  const pointsValid = /^\d+$/.test(points.trim()) && Number.isInteger(amount) && amount >= 1 && amount <= 10000;
  const reasonValid = reason.trim().length >= 2 && reason.trim().length <= 200;
  const target = publicUserNo(user.public_no);
  function edit() {
    if (!sent.current) key.current = crypto.randomUUID();
    setStep('form'); setError('');
  }
  async function submit() {
    if (busy || !pointsValid || !reasonValid) return;
    setBusy(true); setError('');
    try {
      sent.current = true;
      await api.adminGrantPoints(user.id, { points: amount, reason: reason.trim(), idempotencyKey: key.current });
      onGranted();
    } catch (cause) {
      setError(cause instanceof LinepoolApiError ? apiFailureMessage(cause.code, cause.status, p.locale) : p.t('操作失败，请重试'));
    } finally { setBusy(false); }
  }
  return <Modal title={p.t('加积分')} onClose={onClose} busy={busy} variant="confirmation"><form onSubmit={event => { event.preventDefault(); if (step === 'form') { if (pointsValid && reasonValid) setStep('confirm'); } else void submit(); }}>
    <div className="lp-admin-dialog-body">
      <p className="lp-admin-confirm-target">{user.display_name} · {target}</p>
      {step === 'form' ? <>
        <p className="lp-admin-context">{p.t('内测期间使用，正式开通支付后关闭')}</p>
        <label>{p.t('积分数')}<Input name="points" inputMode="numeric" required placeholder={p.t('1–10000 的整数')} value={points} onChange={event => setPoints(event.target.value)} disabled={busy} aria-invalid={Boolean(points) && !pointsValid} /></label>
        {points && !pointsValid && <p className="lp-admin-error" role="alert">{p.t('积分数需为 1～10000 的整数')}</p>}
        <label>{p.t('原因')}<Textarea name="reason" required maxLength={200} placeholder={p.t('2–200 字，仅后台可见')} value={reason} onChange={event => setReason(event.target.value)} disabled={busy} /></label>
        <p className="lp-admin-context">{p.t('买家在积分明细中只会看到“平台发放积分”。')}</p>
      </> : <p className="lp-admin-warning" role="status">{p.t('将给 {user} 加 {points} 积分', { user: target, points: amount.toLocaleString() })}</p>}
      {error && <p className="lp-admin-error" role="alert">{error}</p>}
    </div>
    <footer>
      {step === 'form' ? <><ActionButton disabled={busy} onClick={onClose}>{p.t('取消')}</ActionButton><ActionButton variant="accent" type="submit" disabled={!pointsValid || !reasonValid}>{p.t('下一步')}</ActionButton></>
        : <><ActionButton disabled={busy} onClick={edit}>{p.t('返回修改')}</ActionButton><ActionButton disabled={busy} onClick={onClose}>{p.t('取消')}</ActionButton><ActionButton variant="accent" type="submit" busy={busy}><Check size={15} />{p.t('确认加积分')}</ActionButton></>}
    </footer>
  </form></Modal>;
}
