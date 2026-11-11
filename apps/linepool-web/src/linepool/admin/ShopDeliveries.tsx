import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { AdminShopDeliveryAttempt } from '@linepool/contracts/admin';
import { queryClient, workspaceApi as api } from '../api/query-client';
import { useDisplayPreferences } from '../preferences/useDisplayPreferences';
import { apiMessage } from '../workspace-reference/workspace-data';
import RecordPagination from '../workspace-reference/RecordPagination';
import type { RecordPageSize } from '../workspace-reference/useRecordPagination';
import SelectField from '../SelectField';
import { ActionButton, DateText, Modal, Table } from './primitives';
import { useAdminQueryActivity } from './Presentation';

const outcomeLabels: Record<string, string> = {
  DELIVERED: '已送达用户',
  UNRECOGNIZED: '没识别出平台',
  NO_BUYER: '当时没有有效买家',
};
const outcomeRowLabels: Record<string, string> = { ...outcomeLabels, UNMATCHED: '没识别出平台', AMBIGUOUS: '匹配到多个平台' };
const outcomeTones: Record<string, string> = { DELIVERED: 'success', UNMATCHED: 'warning', AMBIGUOUS: 'warning', NO_BUYER: 'neutral' };
const attemptLabels: Record<string, string> = {
  RETRYING: '系统自动重试中',
  FAILED: '需要手动重试',
};
/** Operator wording for a stored delivery error; the original text stays available on hover. */
export function deliveryErrorLabel(raw: string) {
  const text = raw.toLowerCase();
  if (text.includes('timeout') || text.includes('timed out')) return '写入用户收件箱超时';
  if (text.includes('deadlock') || text.includes('serializ') || text.includes('could not obtain lock')) return '数据库繁忙，写入冲突';
  if (text.includes('connect') || text.includes('econn')) return '数据库连接中断';
  if (text.includes('not found') || text.includes('no unique')) return '找不到这条短信对应的号码服务';
  return '系统内部错误';
}

/** One shared query for the FAILED count: the tab badge and the failed list read the same cache entry, so it is requested once. */
export const failedDeliveryCountKey = ['admin-shop-delivery-failed-count'] as const;
export function useFailedDeliveryCount() {
  const count = useQuery({
    queryKey: failedDeliveryCountKey,
    queryFn: async ({ signal }) => (await api.adminShopDeliveryAttempts({ page: 1, pageSize: 1, status: 'FAILED' }, { signal })).pagination.totalItems,
    staleTime: 0,
  }, queryClient);
  useAdminQueryActivity(count.isFetching);
  return count;
}
/** These outcomes are never redelivered automatically; operators follow up by hand (phase-1 decision, 2026-11-11). */
const manualOutcomes = new Set(['UNRECOGNIZED', 'NO_BUYER']);

export type DeliveryTab = 'deliveries' | 'failed';
type Props = { tab: DeliveryTab; outcome: string; today: boolean; page: number; pageSize: RecordPageSize; revision: number; update: (key: string, value: string) => void };

/** Shop delivery outcomes and failed attempts; filters live in the URL so dashboard links land on the same rows they count. */
export default function ShopDeliveries({ tab, outcome, today, page, pageSize, revision, update }: Props) {
  const p = useDisplayPreferences();
  const [confirming, setConfirming] = useState<AdminShopDeliveryAttempt | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');
  const outcomeFilter = outcome === 'DELIVERED' || outcome === 'UNRECOGNIZED' || outcome === 'NO_BUYER' ? outcome : undefined;
  const attemptStatus = outcome === 'RETRYING' || outcome === 'FAILED' ? outcome : undefined;
  const deliveries = useQuery({
    queryKey: ['admin-shop-deliveries', outcomeFilter, today, page, pageSize],
    queryFn: async ({ signal }) => api.adminShopDeliveries({ page, pageSize, ...(outcomeFilter ? { outcome: outcomeFilter } : {}), ...(today ? { view: 'today' as const } : {}) }, { signal }),
    enabled: tab === 'deliveries', staleTime: 0,
  }, queryClient);
  const attempts = useQuery({
    queryKey: ['admin-shop-delivery-attempts', attemptStatus, tab === 'failed' ? page : 1, pageSize],
    queryFn: async ({ signal }) => api.adminShopDeliveryAttempts({ page: tab === 'failed' ? page : 1, pageSize, ...(attemptStatus ? { status: attemptStatus } : {}) }, { signal }),
    enabled: tab === 'failed', staleTime: 0,
  }, queryClient);
  const failedCount = useFailedDeliveryCount();
  useAdminQueryActivity(deliveries.isFetching || attempts.isFetching);
  // The header's "refresh" bumps revision; refetch in place so the rows stay visible while they reload.
  const shownRevision = useRef(revision);
  useEffect(() => {
    if (shownRevision.current === revision) return;
    shownRevision.current = revision;
    void queryClient.invalidateQueries({ queryKey: [tab === 'deliveries' ? 'admin-shop-deliveries' : 'admin-shop-delivery-attempts'] });
  }, [revision, tab]);
  const deliveryRows = deliveries.data?.data ?? [];
  const attemptRows = attempts.data?.data ?? [];
  const active = tab === 'deliveries' ? deliveries : attempts;

  async function retry() {
    if (!confirming || retrying) return;
    setRetrying(true); setRetryError('');
    try {
      await api.adminRetryShopDeliveryAttempt(confirming.provider, confirming.externalMessageId);
      setConfirming(null);
      toast.success(p.t('已加入补投队列，系统会在下一轮（约 1 分钟内）重新投递。'));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-shop-delivery-attempts'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-shop-deliveries'] }),
        queryClient.invalidateQueries({ queryKey: failedDeliveryCountKey }),
      ]);
    } catch (cause) { setRetryError(apiMessage(cause)); }
    finally { setRetrying(false); }
  }

  return <section className="lp-admin-deliveries" aria-label={p.t('店铺投递')}>
    <p className="lp-admin-context">{p.t('代理连接收到的短信，按发送方或关键词识别出平台后，投给这个号码在该平台的买家。没识别出平台或当时没有买家的短信不会投递，只在这里留档。')}</p>
    {tab === 'deliveries' ? <div className="lp-admin-toolbar">
      <SelectField aria-label={p.t('筛选投递结果')} value={outcomeFilter ?? ''} onValueChange={value => update('outcome', value)} options={[
        { value: '', label: p.t('全部结果') },
        ...Object.entries(outcomeLabels).map(([value, label]) => ({ value, label: p.t(label) })),
      ]} />
      <div className="lp-admin-status-chips" role="group" aria-label={p.t('时间范围')}>
        <button type="button" aria-pressed={!today} onClick={() => update('view', '')}>{p.t('全部时间')}</button>
        <button type="button" aria-pressed={today} onClick={() => update('view', 'today')}>{p.t('今天')}</button>
      </div>
    </div> : <div className="lp-admin-toolbar">
      <SelectField aria-label={p.t('筛选投递失败状态')} value={attemptStatus ?? ''} onValueChange={value => update('outcome', value)} options={[
        { value: '', label: p.t('全部失败记录') },
        ...Object.entries(attemptLabels).map(([value, label]) => ({ value, label: p.t(label) })),
      ]} />
      {failedCount.data ? <p className="lp-admin-context">{p.t('{value1} 条需要手动重试。系统会自动重试 5 次，仍失败的才需要你处理。', { value1: p.n(failedCount.data) })}</p> : null}
    </div>}
    {tab === 'deliveries' && outcomeFilter && manualOutcomes.has(outcomeFilter) && <p className="lp-admin-warning" role="note">{p.t('这类短信不会自动重新投递，修改识别规则也只影响之后收到的短信。代理在自己的工作台里能看到这条短信。如果确认是买家的验证码，请联系代理，让他转告买家。')}</p>}
    {active.isError && <p className="lp-admin-error" role="alert">{apiMessage(active.error)}</p>}
    {active.isPending && <p className="lp-admin-context" role="status">{p.t('正在读取…')}</p>}
    {tab === 'deliveries' && <>
      {Boolean(deliveryRows.length) && <Table label={p.t('店铺投递')} columns={[p.t('收到时间'), p.t('号码'), p.t('所属代理 / 店铺'), p.t('发送方'), p.t('识别平台'), p.t('投递结果'), p.t('买家')]}>
        {deliveryRows.map(row => <tr key={`${row.provider}/${row.externalMessageId}`}>
          <td><DateText value={row.occurredAt} /></td>
          <td><strong className="lp-admin-mono">{row.phoneNumber ?? '—'}</strong></td>
          <td>{row.agentName ?? '—'}</td>
          <td>{row.sender || '—'}</td>
          <td>{row.platformName ?? row.platformId ?? <span className="lp-admin-faint">{p.t('未识别')}</span>}</td>
          <td><span className="lp-admin-status" data-tone={outcomeTones[row.outcome]}>{p.t(outcomeRowLabels[row.outcome] ?? row.outcome)}</span></td>
          <td>{row.buyerName ?? '—'}</td>
        </tr>)}
      </Table>}
      {!deliveries.isPending && !deliveries.isError && !deliveryRows.length && <div className="lp-admin-state"><p>{p.t('没有符合条件的投递记录。')}</p></div>}
    </>}
    {tab === 'failed' && <>
      {retryError && !confirming && <p className="lp-admin-error" role="alert">{retryError}</p>}
      {Boolean(attemptRows.length) && <Table label={p.t('投递失败')} columns={[p.t('最近失败时间'), p.t('号码'), p.t('发送方'), p.t('已尝试'), p.t('失败原因'), p.t('状态'), '']}>
        {attemptRows.map(row => <tr key={`${row.provider}/${row.externalMessageId}`}>
          <td><DateText value={row.updatedAt} /></td>
          <td><strong className="lp-admin-mono">{row.phoneNumber ?? '—'}</strong></td>
          <td>{row.sender || '—'}</td>
          <td className="lp-admin-numeric">{p.t('{value1} 次', { value1: row.attempts })}</td>
          <td><span title={row.lastError}>{p.t(deliveryErrorLabel(row.lastError))}</span></td>
          <td><span className="lp-admin-status" data-tone={row.status === 'FAILED' ? 'danger' : 'warning'}>{p.t(attemptLabels[row.status] ?? row.status)}</span></td>
          <td>{row.status === 'FAILED' ? <ActionButton size="sm" onClick={() => { setRetryError(''); setConfirming(row); }}>{p.t('重试')}</ActionButton> : <small>{p.t('下次自动重试')} <DateText value={row.nextAttemptAt} /></small>}</td>
        </tr>)}
      </Table>}
      {!attempts.isPending && !attempts.isError && !attemptRows.length && <div className="lp-admin-state"><p>{p.t('没有投递失败的记录。')}</p></div>}
    </>}
    <RecordPagination busy={active.isFetching} page={page} pageSize={pageSize} totalPages={active.data?.pagination.totalPages ?? 0} totalItems={active.data?.pagination.totalItems ?? 0} controls="lp-admin-records"
      onPageChange={next => update('page', String(next))} onPageSizeChange={size => update('pageSize', String(size))} />
    {confirming && <Modal title={p.t('重新投递这条短信')} variant="confirmation" busy={retrying} onClose={() => setConfirming(null)}><div className="lp-admin-dialog-body">
      <p className="lp-admin-confirm-target">{confirming.phoneNumber ?? '—'} · {confirming.sender || '—'}</p>
      <p className="lp-admin-context">{p.t('这条短信会加入补投队列，系统在下一轮（约 1 分钟内）重新投给买家。已经送达的不会重复投递。操作会记录在操作记录里。')}</p>
      <p className="lp-admin-context">{p.t('上次失败原因：{value1}', { value1: p.t(deliveryErrorLabel(confirming.lastError)) })}</p>
      {retryError && <p className="lp-admin-error" role="alert">{retryError}</p>}
    </div><footer><ActionButton disabled={retrying} onClick={() => setConfirming(null)}>{p.t('取消')}</ActionButton><ActionButton variant="accent" busy={retrying} onClick={() => void retry()}>{p.t('确认重试')}</ActionButton></footer></Modal>}
  </section>;
}
