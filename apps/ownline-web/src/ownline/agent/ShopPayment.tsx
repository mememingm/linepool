import { useState } from 'react';
import { CreditCard, Store } from 'lucide-react';
import { api, OwnlineApiError, type ShopPayment } from '../api';
import { Button, ErrorBox, formatTime, Notice, useLoad, useTitle } from '../ui';
import { Empty, PageHead, Panel, Pill, SkeletonRows, type Tone } from '../console/kit';
import { L } from '../i18n';

const STATUS: Record<ShopPayment['status'], { label: string; tone: Tone }> = {
  NONE: { label: L('未开通', 'Not open'), tone: 'mute' },
  PENDING: { label: L('审核中', 'Under review'), tone: 'warn' },
  ACTIVE: { label: L('已开通', 'Open'), tone: 'ok' },
  REJECTED: { label: L('未通过', 'Declined'), tone: 'bad' },
  DISABLED: { label: L('已停用', 'Disabled'), tone: 'mute' },
};

/**
 * /agent/payment — an agent shop collects buyer top-ups with its own USDT merchant, so the money goes straight to the
 * agent. The agent applies here; the platform opens the merchant and switches it on.
 */
export function ShopPaymentPage() {
  useTitle(L('收款开通', 'Payments'));
  const state = useLoad(signal => api.agentPayment(signal), []);
  const code = state.error instanceof OwnlineApiError ? state.error.code : null;
  return <>
    <PageHead eyebrow={L('店铺', 'Shop')} title={L('收款开通', 'Payments')}
      lead={L('开通后，你店里的买家用 USDT 充值，钱直接到你自己的收款地址，平台不经手，也不需要结算。', 'Once open, buyers in your shop top up with USDT straight to your own address. The platform never holds the money, so there is nothing to settle.')} />
    {code === 'SHOP_NOT_OPEN' ? <Panel><Empty icon={Store} title={L('先开设你的店铺', 'Open your shop first')} desc={L('开店后才能申请收款。', 'You can apply for payments after opening your shop.')}
      action={<a className="ol-btn ol-btn-primary ol-btn-sm" href="/agent/settings">{L('前往开店', 'Open a shop')}</a>} /></Panel>
      : code === 'OFFICIAL_SHOP_PAYMENT' ? <Panel><Notice tone="info">{L('官方店铺使用站点自己的收款，不需要申请。', 'The official shop uses the site\'s own payment; no application is needed.')}</Notice></Panel>
      : state.error ? <ErrorBox error={state.error} onRetry={state.reload} />
      : !state.data ? <Panel><SkeletonRows rows={4} /></Panel>
      : <PaymentContent payment={state.data} onChange={state.reload} />}
  </>;
}

function PaymentContent({ payment, onChange }: { payment: ShopPayment; onChange: () => void }) {
  const [contact, setContact] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const badge = STATUS[payment.status];
  const canApply = payment.status === 'NONE' || payment.status === 'REJECTED' || payment.status === 'DISABLED';
  const submit = async () => {
    if (busy || !contact.trim()) return;
    setBusy(true); setError(null);
    try { await api.applyAgentPayment({ contact: contact.trim(), note: note.trim() }); onChange(); }
    catch (failure) { setError(failure); }
    finally { setBusy(false); }
  };
  return <div style={{ display: 'grid', gap: 16 }}>
    <Panel title={<span className="ol-row" style={{ gap: 8 }}><CreditCard size={17} aria-hidden="true" />{L('当前状态', 'Status')}</span>} action={<Pill tone={badge.tone}>{badge.label}</Pill>}>
      <div className="ol-stack" style={{ gap: 6 }}>
        {payment.status === 'ACTIVE' && <Notice tone="good">{L('买家现在可以在你的店铺充值。到账记录在「收益统计」和你的收款地址里都能看到。', 'Buyers can now top up in your shop. Payments show in Revenue and at your receiving address.')}</Notice>}
        {payment.status === 'PENDING' && <Notice tone="info">{L('我们会尽快联系你开通收款商户。开通后这里会变成「已开通」。', 'We will contact you to set up your merchant. This changes to “Open” once it is live.')}</Notice>}
        {payment.status === 'REJECTED' && <Notice tone="warn">{L('这次申请没有通过', 'This application was declined')}{payment.reviewReason ? `：${payment.reviewReason}` : ''}</Notice>}
        {payment.status === 'DISABLED' && <Notice tone="warn">{L('收款已停用，买家暂时不能充值。有疑问请联系平台。', 'Payments are disabled; buyers cannot top up for now. Contact the platform if this is unexpected.')}</Notice>}
        {payment.appliedAt && <div className="ol-muted">{L('申请时间', 'Applied')}：{formatTime(payment.appliedAt)}{payment.contact ? ` · ${L('联系方式', 'Contact')}：${payment.contact}` : ''}</div>}
      </div>
    </Panel>
    {canApply && <Panel title={L('申请开通', 'Apply')} desc={L('填一个我们能联系到你的方式（Telegram、邮箱或微信）。我们会帮你开 USDT 收款商户，并确认你的收款地址。', 'Leave a way to reach you (Telegram, email or WeChat). We will set up your USDT merchant and confirm your receiving address.')}>
      <div className="ol-stack" style={{ gap: 10 }}>
        <input className="ol-input" aria-label={L('联系方式', 'Contact')} placeholder={L('例如 Telegram @yourname', 'e.g. Telegram @yourname')} value={contact} maxLength={200} onChange={event => setContact(event.target.value)} />
        <textarea className="ol-input" aria-label={L('备注', 'Note')} placeholder={L('备注（可选）：预计月流水、收款网络等', 'Note (optional): expected monthly volume, network, etc.')} value={note} maxLength={500} rows={3} onChange={event => setNote(event.target.value)} />
        <div><Button disabled={busy || !contact.trim()} onClick={() => void submit()}>{busy ? L('提交中…', 'Submitting…') : L('提交申请', 'Submit')}</Button></div>
        {Boolean(error) && <ErrorBox error={error} />}
      </div>
    </Panel>}
  </div>;
}
