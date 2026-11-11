import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { toast } from 'sonner';
import { type PlatformCodeRule, type ReceivingReviewView } from '../api/contracts';
import { LinepoolApiError } from '../api/client';
import { queryClient, workspaceApi as api } from '../api/query-client';
import { apiFailureMessage } from '../i18n/api-errors';
import { useDisplayPreferences } from '../preferences/useDisplayPreferences';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { Checkbox } from '../ui/checkbox';
import { ActionButton, Badge, DateText, Facts, Modal, State } from './primitives';

function failureMessage(cause: unknown) {
  if (cause instanceof LinepoolApiError) return apiFailureMessage(cause.code, cause.status);
  return cause instanceof z.ZodError ? '请检查发送方、验证码前后的文字、验证码位数和操作原因。' : '操作失败，请重试。';
}

/**
 * One platform's recognition rule, edited in a dialog opened from that platform's row.
 * Wording is for operators: which messages count as this platform, and where the code sits in the text.
 */
function CodeRuleForm({ platformId, platformName, initial, onSaved, onCancel, busy, setBusy }: { platformId: string; platformName: string; initial: PlatformCodeRule | null; onSaved: () => void; onCancel: () => void; busy: boolean; setBusy: (value: boolean) => void }) {
  const p = useDisplayPreferences();
  const [enabled, setEnabled] = useState(initial?.enabled ?? false);
  const [senders, setSenders] = useState(initial?.rule.senderAllowlist.join('\n') ?? '');
  const [keywords, setKeywords] = useState(initial?.rule.bodyKeywords?.join('\n') ?? '');
  const [prefix, setPrefix] = useState(initial?.rule.bodyPrefix ?? '');
  const [suffix, setSuffix] = useState(initial?.rule.bodySuffix ?? '');
  const [length, setLength] = useState(initial?.rule.codeLength ?? 6);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  async function save() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await api.adminSavePlatformCodeRule(platformId, {
        enabled, rule: { senderAllowlist: senders.split(/\r?\n/).map(value => value.trim()).filter(Boolean), bodyKeywords: keywords.split(/\r?\n/).map(value => value.trim()).filter(Boolean), bodyPrefix: prefix, bodySuffix: suffix, codeLength: length }, reason,
      });
      toast.success(p.t('识别规则已保存。'));
      onSaved();
    } catch (cause) { setError(p.t(failureMessage(cause))); }
    finally { setBusy(false); }
  }
  const example = `${prefix}${'1'.repeat(Math.min(Math.max(length || 0, 0), 8))}${suffix}`;
  return <form onSubmit={event => { event.preventDefault(); void save(); }}><div className="lp-admin-dialog-body">
    <fieldset className="lp-admin-form-grid" disabled={busy}>
      <p className="lp-admin-context lp-admin-span">{p.t('收到短信后，系统先判断它属于哪个平台，再从里面取出验证码。下面两项满足任意一项，就认为是 {value1} 的短信。', { value1: platformName })}</p>
      <label className="lp-admin-span">{p.t('短信发送方（每行一个）')}<Textarea required rows={3} maxLength={4200} value={senders} onChange={event => setSenders(event.target.value)} /><small>{p.t('短信来自这些号码或名称时，算作这个平台。不区分大小写，例如 85474。')}</small></label>
      <label className="lp-admin-span">{p.t('短信内容关键词（每行一个，可留空）')}<Textarea rows={3} maxLength={1200} value={keywords} onChange={event => setKeywords(event.target.value)} /><small>{p.t('发送方对不上时，短信内容里出现这些词也算这个平台，例如 Telegram code。')}</small></label>
      <p className="lp-admin-context lp-admin-span">{p.t('下面三项用来从短信里准确取出验证码。')}</p>
      <label className="lp-admin-span">{p.t('验证码前面的文字（空格也算）')}<Textarea rows={2} maxLength={4000} value={prefix} onChange={event => setPrefix(event.target.value)} /></label>
      <label className="lp-admin-span">{p.t('验证码后面的文字（空格也算，可留空）')}<Textarea rows={2} maxLength={4000} value={suffix} onChange={event => setSuffix(event.target.value)} /></label>
      <label>{p.t('验证码位数')}<Input type="number" inputMode="numeric" required min={4} max={8} step={1} value={length} onChange={event => setLength(Number(event.target.value))} /></label>
      <div className="lp-admin-span lp-admin-field-note"><span>{p.t('按上面的设置，短信应该长这样（1 代表验证码）')}</span><code className="lp-admin-rule-example">{example || '—'}</code></div>
      <p className="lp-admin-context lp-admin-span">{p.t('15 分钟一次性接码的商品要求更严：发送方必须对上，而且整条短信必须正好是“前面的文字 + 验证码 + 后面的文字”。没有启用规则的平台不能卖一次性接码。')}</p>
      <label className="lp-admin-checkbox lp-admin-span"><Checkbox checked={enabled} onCheckedChange={value => setEnabled(value === true)} />{p.t('启用这条识别规则')}</label>
      <label className="lp-admin-span">{p.t('操作原因')}<Textarea required minLength={3} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /><small>{p.t('会写入操作记录（至少 3 个字）。')}</small></label>
      {error && <p className="lp-admin-error lp-admin-span" role="alert">{error}</p>}
      <p className="lp-admin-context lp-admin-span" role="note">{p.t('修改只对之后收到的短信生效，已经判为“未识别”的短信不会重新处理。')}</p>
    </fieldset>
  </div><footer><ActionButton onClick={onCancel} disabled={busy}>{p.t('取消')}</ActionButton><ActionButton type="submit" variant="accent" busy={busy} disabled={reason.trim().length < 3 || !senders.trim()}>{p.t('保存识别规则')}</ActionButton></footer></form>;
}

/** Opened from a platform row; replaces the old page-level rule panel that pushed the platform table down. */
export function CodeRuleModal({ platformId, platformName, onClose, onSaved }: { platformId: string; platformName: string; onClose: () => void; onSaved: () => void }) {
  const p = useDisplayPreferences();
  const [busy, setBusy] = useState(false);
  const rule = useQuery({ queryKey: ['admin-platform-code-rule', platformId], queryFn: ({ signal }) => api.adminPlatformCodeRule(platformId, { signal }), staleTime: 0 }, queryClient);
  return <Modal title={p.t('{value1} 的识别规则', { value1: platformName })} onClose={onClose} busy={busy}>
    {rule.isPending || rule.error ? <div className="lp-admin-dialog-body"><State loading={rule.isPending} error={rule.error ? p.t(failureMessage(rule.error)) : ''} retry={() => void rule.refetch()} /></div>
      : <CodeRuleForm key={rule.data.data?.version ?? 0} platformId={platformId} platformName={platformName} initial={rule.data.data} busy={busy} setBusy={setBusy} onCancel={onClose} onSaved={onSaved} />}
  </Modal>;
}

function ReviewForm({ view, onReviewed, busy, setBusy }: { view: ReceivingReviewView; onReviewed: () => void; busy: boolean; setBusy: (value: boolean) => void }) {
  const p = useDisplayPreferences();
  const [reference, setReference] = useState('');
  const [reviewedAt, setReviewedAt] = useState('');
  const [reason, setReason] = useState('');
  const [complete, setComplete] = useState(false);
  const [noCode, setNoCode] = useState(false);
  const [error, setError] = useState('');
  const scope = view.scope;
  const canConfirm = view.receivingStatus === 'WAITING' && !view.blockers.length && Date.parse(scope.windowEnd) <= Date.now();
  async function confirm() {
    if (busy || !canConfirm || !complete || !noCode || !reviewedAt) return;
    setBusy(true); setError('');
    try {
      await api.adminConfirmReceivingReview(scope.allocationId, {
        localEvidenceDigest: view.localEvidenceDigest,
        source: scope.provider === 'pingcode' ? 'EXTERNAL_PC_REVIEW' : 'MOCK_SOURCE_REVIEW', sourceReference: reference,
        reviewedAt: new Date(reviewedAt).toISOString(), scope, completeWindowReviewed: true, noValidCodeConfirmed: true, reason,
      });
      toast.success(p.t('窗口核对结果已保存。'));
      onReviewed();
    } catch (cause) { setError(p.t(failureMessage(cause))); }
    finally { setBusy(false); }
  }
  return <><Facts rows={[
    [p.t('号码'), scope.phoneNumber], [p.t('平台'), scope.platformId], [p.t('来源'), scope.provider === 'pingcode' ? 'PC' : p.t('模拟来源')],
    [p.t('连接 ID'), scope.connectionId], [p.t('上游号码 ID'), scope.externalNumberId], [p.t('PC 项目 ID'), scope.externalProjectId],
    [p.t('订单编号'), scope.orderId], [p.t('窗口开始'), <DateText value={scope.windowStart} />], [p.t('窗口截止'), <DateText value={scope.windowEnd} />],
    [p.t('接码结果'), <Badge value={view.receivingStatus === 'WAITING' && Date.parse(scope.windowEnd) <= Date.now() ? 'RECEIVING_REVIEWING' : `RECEIVING_${view.receivingStatus}`} />], [p.t('首码记录'), view.firstMessageId ?? '—'],
  ]} />
    <p className="lp-admin-context">{p.t('此处只展示本地候选记录。必须另行核对来源中的完整接收时间窗口；本地无记录不能证明上游没有验证码。')}</p>
    <details className="lp-admin-tech"><summary>{p.t('本地候选与归属证据')}</summary><pre className="lp-admin-json">{JSON.stringify({ events: view.localEvents, receipts: view.localReceipts, conflicts: view.localConflicts }, null, 2)}</pre></details>
    {view.blockers.length > 0 && <div role="alert" className="lp-admin-warning"><p>{p.t('请先处理以下未决记录，再重新读取窗口证据。')}</p><ul>{view.blockers.map(blocker => <li key={blocker}>{blocker}</li>)}</ul></div>}
    {view.receivingStatus === 'WAITING' && <form onSubmit={event => { event.preventDefault(); void confirm(); }}>
      <fieldset className="lp-admin-form-grid" disabled={busy || !canConfirm}>
        <label className="lp-admin-span">{p.t('来源核对引用')}<Textarea required minLength={3} maxLength={1000} value={reference} onChange={event => setReference(event.target.value)} /></label>
        <label>{p.t('实际核对时间')}<Input required type="datetime-local" value={reviewedAt} onChange={event => setReviewedAt(event.target.value)} /></label>
        <label className="lp-admin-span">{p.t('操作原因')}<Textarea required minLength={3} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label>
        <label className="lp-admin-checkbox lp-admin-span"><Checkbox checked={complete} onCheckedChange={value => setComplete(value === true)} />{p.t('我已核对上述连接、号码和平台的完整接收时间窗口。')}</label>
        <label className="lp-admin-checkbox lp-admin-span"><Checkbox checked={noCode} onCheckedChange={value => setNoCode(value === true)} />{p.t('完整窗口内确认没有符合本订单规则的有效验证码。')}</label>
        <p className="lp-admin-warning lp-admin-span">{p.t('确认后将判定失败、全额释放冻结积分并恢复该组合销售资格。不能确认完整时应继续等待。')}</p>
        {error && <p className="lp-admin-error lp-admin-span" role="alert">{error}</p>}
        <div className="lp-admin-actions lp-admin-span"><ActionButton type="submit" variant="accent" busy={busy} disabled={!complete || !noCode || !reference.trim() || !reason.trim() || !reviewedAt}>{p.t('确认完整核对无有效码')}</ActionButton></div>
      </fieldset>
      {!canConfirm && !view.blockers.length && <p className="lp-admin-context">{p.t('原15分钟窗口尚未结束，暂不能确认失败。')}</p>}
    </form>}
  </>;
}

export function ReceivingReviewModal({ allocationId, onClose, onReviewed }: { allocationId: string; onClose: () => void; onReviewed: () => void }) {
  const p = useDisplayPreferences();
  const [busy, setBusy] = useState(false);
  const view = useQuery({ queryKey: ['admin-receiving-review', allocationId], queryFn: ({ signal }) => api.adminReceivingReview(allocationId, { signal }), staleTime: 0, refetchOnWindowFocus: !busy }, queryClient);
  return <Modal title={p.t('一次性接码窗口核对')} variant="drawer" busy={busy} onClose={onClose}><div className="lp-admin-dialog-body">
    <State loading={view.isFetching} error={view.error ? p.t(failureMessage(view.error)) : ''} retry={() => void view.refetch()} />
    {view.data && !view.error && !view.isFetching && <ReviewForm key={view.data.data.localEvidenceDigest} view={view.data.data} onReviewed={onReviewed} busy={busy} setBusy={setBusy} />}
    <ActionButton onClick={() => void view.refetch()} disabled={busy || view.isFetching}>{p.t('重新读取窗口证据')}</ActionButton>
  </div></Modal>;
}
