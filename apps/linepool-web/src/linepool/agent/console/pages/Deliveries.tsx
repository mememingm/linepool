import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, Send } from 'lucide-react';
import type { AgentDelivery, User } from '../../../api/contracts';
import { queryClient, workspaceApi as api } from '../../../api/query-client';
import { useDisplayPreferences } from '../../../preferences/useDisplayPreferences';
import { pcError } from '../../pc-components';
import type { Tone } from '../diagnosis';
import { Chip, CodePill, Empty, Page, PageHead, Pager, Pill, SkeletonRows, formatDateTime, useAgo } from '../primitives';

type Outcome = AgentDelivery['outcome'];
type Filter = Outcome | 'UNRECOGNIZED' | '';
const outcomeMeta: Record<Outcome, { label: string; tone: Tone }> = {
  DELIVERED: { label: '已投递', tone: 'ok' }, NO_BUYER: { label: '无对应买家', tone: 'mute' },
  UNMATCHED: { label: '未识别平台', tone: 'warn' }, AMBIGUOUS: { label: '无法判定', tone: 'warn' },
  RETRYING: { label: '重试中', tone: 'info' }, FAILED: { label: '投递失败', tone: 'bad' },
};
// UNRECOGNIZED is one filter for both unrecognized outcomes, so its count matches the overview alert.
const filters: Array<{ value: Filter; label: string; tone?: Tone }> = [
  { value: '', label: '全部' }, { value: 'DELIVERED', label: '已投递', tone: 'ok' }, { value: 'NO_BUYER', label: '无对应买家', tone: 'mute' },
  { value: 'UNRECOGNIZED', label: '未识别', tone: 'warn' }, { value: 'RETRYING', label: '重试中', tone: 'info' }, { value: 'FAILED', label: '投递失败', tone: 'bad' },
];
const isFilter = (value: string | null): value is Filter => filters.some(item => item.value && item.value === value);

export default function Deliveries({ user, params, onOpenSale }: { user: User; params: URLSearchParams; onOpenSale: (id: string) => void }) {
  const p = useDisplayPreferences();
  const ago = useAgo();
  const initial = params.get('outcome');
  const [outcome, setOutcome] = useState<Filter>(initial === 'UNMATCHED' || initial === 'AMBIGUOUS' ? 'UNRECOGNIZED' : isFilter(initial) ? initial : '');
  const [days, setDays] = useState<7 | 30>(7);
  const [page, setPage] = useState(1);
  // The window is fixed when the filter changes, so polling does not create a new cache entry every render.
  const window_ = useMemo(() => { const to = new Date(); return { from: new Date(to.getTime() - days * 86400000).toISOString(), to: to.toISOString() }; }, [days, outcome]);
  const query = { page, pageSize: 15, outcome: outcome || undefined, ...window_ };
  const deliveries = useQuery({ queryKey: ['pc-shop-deliveries', user.id, query], queryFn: ({ signal }) => api.pcShopDeliveries(query, { signal }), refetchInterval: 60_000, placeholderData: previous => previous }, queryClient);
  const rows = deliveries.data?.data ?? [];
  const reason = (row: AgentDelivery) => row.outcome === 'NO_BUYER' ? '该平台没有服务中的订单' : row.outcome === 'UNMATCHED' || row.outcome === 'AMBIGUOUS' ? '未投递 · 可反馈平台补充规则' : row.outcome === 'RETRYING' ? '系统正在自动重试' : row.outcome === 'FAILED' ? '等待平台管理员处理' : '—';

  return <Page>
    <PageHead eyebrow={p.t('经营')} title={p.t('投递记录')} lead={p.t('号码收到的每条短信，以及系统把它投递给了哪笔订单；没投出去的，这里会写明原因。')}
      actions={<div className="lp-console-seg" role="group" aria-label={p.t('时间范围')}>{([7, 30] as const).map(value => <button key={value} type="button" aria-pressed={days === value} onClick={() => { setDays(value); setPage(1); }}>{p.t('近 {count} 天', { count: value })}</button>)}</div>} />
    <section className="lp-console-card">
      <div className="lp-console-toolbar"><div className="lp-console-chips">{filters.map(item => <Chip key={item.label} tone={item.tone} active={outcome === item.value} onClick={() => { setOutcome(item.value); setPage(1); }}>{p.t(item.label)}</Chip>)}</div></div>
      {deliveries.isPending && !deliveries.data ? <SkeletonRows rows={6} />
        : deliveries.error && !deliveries.data ? <Empty icon={AlertTriangle} title="投递记录加载失败" description={pcError(deliveries.error)} action={<button type="button" className="lp-console-btn" onClick={() => void deliveries.refetch()}>{p.t('重新加载')}</button>} />
          : rows.length ? <div className="lp-console-table-wrap"><table className="lp-console-table">
            <thead><tr><th>{p.t('时间')}</th><th>{p.t('号码')}</th><th className="lp-console-hide-m">{p.t('短信')}</th><th>{p.t('验证码')}</th><th>{p.t('结果')}</th><th className="lp-console-hide-m">{p.t('去向')}</th></tr></thead>
            <tbody>{rows.map((row, index) => <tr key={`${row.occurredAt}-${row.numberId}-${index}`} data-clickable={row.allocationId ? true : undefined} tabIndex={row.allocationId ? 0 : undefined}
              onClick={() => { if (row.allocationId) onOpenSale(row.allocationId); }} onKeyDown={event => { if (event.key === 'Enter' && row.allocationId) onOpenSale(row.allocationId); }}>
              <td><span className="lp-console-cell-main lp-console-mono" style={{ fontWeight: 500 }}>{formatDateTime(row.occurredAt)}</span><span className="lp-console-cell-sub">{ago(row.occurredAt)}</span></td>
              <td><span className="lp-console-cell-main lp-console-mono" style={{ fontWeight: 500 }}>{row.phoneNumber}</span><span className="lp-console-cell-sub">{row.platformName ?? row.sender}</span></td>
              <td className="lp-console-hide-m"><span className="lp-console-clamp">{row.body}</span></td>
              <td>{row.verificationCode ? <CodePill code={row.verificationCode} /> : <span className="lp-console-faint">—</span>}</td>
              <td><Pill tone={outcomeMeta[row.outcome].tone}>{p.t(outcomeMeta[row.outcome].label)}</Pill>{row.attempt && <span className="lp-console-cell-sub">{row.attempt.status === 'FAILED' ? p.t('已尝试 {count} 次', { count: row.attempt.attempts }) : p.t('第 {count} 次 · 稍后重试', { count: row.attempt.attempts })}</span>}</td>
              <td className="lp-console-hide-m">{row.orderNumber ? <span className="lp-console-link lp-console-mono">{row.orderNumber}<ArrowRight size={12} aria-hidden="true" /></span> : <span className="lp-console-faint" style={{ fontSize: 12 }}>{p.t(reason(row))}</span>}</td>
            </tr>)}</tbody>
          </table></div>
            : <Empty icon={Send} title={outcome ? '这一类没有记录' : '还没有投递记录'} description={outcome ? '换一个结果或时间范围试试。' : '号码收到短信后，投递结果会显示在这里。'} />}
      {deliveries.data && deliveries.data.pagination.totalItems > 0 && <Pager page={deliveries.data.pagination.page} totalPages={deliveries.data.pagination.totalPages} totalItems={deliveries.data.pagination.totalItems} unit="条" filtered={Boolean(outcome)} onPage={setPage} />}
    </section>
  </Page>;
}
