import { useEffect, useState } from 'react';
import { ReceiptText, RefreshCw, Smartphone } from 'lucide-react';
import { api } from '../api';
import { Chips, Dot, Empty, PageHead, Pager, Panel, Pill, SearchField, SkeletonRows, useAgo, type Tone } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';
import { Button, ErrorBox, formatPhone, formatTime, useLoad, useTitle } from '../ui';

type OrderKind = '' | 'RENT' | 'RENEW' | 'HOLD_EXTEND' | 'SMS_PACK';
const KIND: Record<Exclude<OrderKind, ''>, { label: string; tone: Tone }> = {
  RENT: { label: L('租号', 'Rental'), tone: 'seal' },
  RENEW: { label: L('续费', 'Renewal'), tone: 'info' },
  HOLD_EXTEND: { label: L('保号', 'Hold'), tone: 'warn' },
  SMS_PACK: { label: L('叠加包', 'SMS pack'), tone: 'ok' },
};
const ORDER_STATUS: Record<string, { label: string; tone: Tone }> = {
  COMPLETED: { label: L('已完成', 'Completed'), tone: 'ok' },
  PENDING: { label: L('处理中', 'Processing'), tone: 'info' },
  FAILED: { label: L('失败', 'Failed'), tone: 'bad' },
};

function upstreamBadge(sourceMissing: boolean, health: string) {
  if (sourceMissing || health === 'MISSING') return <Pill tone="bad">{L('上游已丢失', 'Missing upstream')}</Pill>;
  if (health === 'OFFLINE') return <Pill tone="bad">{L('上游离线', 'Offline upstream')}</Pill>;
  if (health === 'EXPIRED') return <Pill tone="warn">{L('上游过期', 'Expired upstream')}</Pill>;
  if (health === 'CONFLICT') return <Pill tone="bad">{L('账号冲突', 'Account conflict')}</Pill>;
  return null;
}

export function AgentOrdersPage() {
  useTitle(L('店铺订单与租约', 'Shop orders & leases'));
  const [kind, setKind] = useState<OrderKind>('');
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const ago = useAgo();

  useEffect(() => {
    const t = window.setTimeout(() => { setSearch(term.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(t);
  }, [term]);

  const data = useLoad(
    signal => api.agentOrders({ page, pageSize: 50, kind: kind || undefined, search: search || undefined }, signal),
    [page, kind, search],
    30000,
  );

  const orders = data.data?.items ?? [];
  const activeLeases = data.data?.activeLeases ?? [];
  const pagination = data.data?.pagination;

  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('店铺订单与在租号码', 'Shop orders & active leases')}
      lead={L('查看本店买家的全部租号、续费、保号与叠加包订单，以及当前所有在租与保留期号码状态。', 'View your shop\'s orders and active or grace-period leases.')}
      actions={<Button size="sm" variant="ghost" disabled={data.loading} onClick={data.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>} />

    {data.error && !data.data ? <ErrorBox error={data.error} onRetry={data.reload} /> : <>
      <Panel title={L(`当前在租 / 保留期号码（${activeLeases.length}）`, `Active & grace leases (${activeLeases.length})`)}
        desc={L('买家正在使用或处于保留期的号码。若上游号码异常，请及时核查 PinClode 状态。', 'Numbers currently leased or in grace period. Watch for upstream drift badges.')}
        pad={false}>
        {!data.data ? <div className="oc-panel-body"><SkeletonRows rows={4} /></div>
          : !activeLeases.length ? <Empty icon={Smartphone} title={L('当前没有在租号码', 'No active leases right now')} />
          : <div className="oc-table-wrap"><table className="ol-table">
            <thead><tr>
              <th>{L('号码', 'Number')}</th>
              <th>{L('状态', 'Status')}</th>
              <th>{L('买家编号', 'Buyer')}</th>
              <th>{L('起租时间', 'Started')}</th>
              <th>{L('租期到期', 'Expires')}</th>
              <th>{L('保留期至', 'Grace until')}</th>
              <th />
            </tr></thead>
            <tbody>{activeLeases.map(lease => <tr key={lease.leaseId}>
              <td className="oc-num">{formatPhone(lease.number)}</td>
              <td>
                <div className="ol-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <Dot tone={lease.status === 'ACTIVE' ? 'ok' : 'warn'}>{lease.status === 'ACTIVE' ? L('在租', 'Active') : L('保留期', 'Grace')}</Dot>
                  {upstreamBadge(lease.sourceMissing, lease.upstreamHealth)}
                </div>
              </td>
              <td className="oc-mono">{lease.buyerPublicNo}</td>
              <td className="oc-mono" style={{ fontSize: 12.5 }}>{formatTime(lease.startedAt)}</td>
              <td className="oc-mono" style={{ fontSize: 12.5 }}>{formatTime(lease.expiresAt)}</td>
              <td className="oc-mono" style={{ fontSize: 12.5 }}>{formatTime(lease.holdUntil)}</td>
              <td style={{ textAlign: 'right' }}>
                <a className="ol-btn ol-btn-quiet ol-btn-sm" href={`/agent/messages?numberId=${lease.numberId}`}>{L('看码', 'Messages')}</a>
              </td>
            </tr>)}</tbody>
          </table></div>}
      </Panel>

      <section className="oc-panel" style={{ marginTop: 16 }}>
        <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
          <Chips label={L('订单类型', 'Order type')} value={kind} onChange={v => { setKind(v); setPage(1); }} items={[
            { value: '' as OrderKind, label: L('全部', 'All') },
            ...(Object.keys(KIND) as Exclude<OrderKind, ''>[]).map(k => ({ value: k as OrderKind, label: KIND[k].label, tone: KIND[k].tone })),
          ]} />
          <span className="oc-grow" />
          <SearchField value={term} onChange={setTerm} placeholder={L('搜索订单号、号码或买家编号', 'Search order no., number or buyer ID')} />
        </div>
        {!data.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
          : !orders.length ? <Empty icon={ReceiptText} title={L('没有匹配的订单', 'No orders match')} desc={kind || search ? L('换个筛选条件试试。', 'Try changing filters.') : undefined} />
          : <div className="oc-table-wrap"><table className="ol-table">
            <thead><tr>
              <th>{L('订单号', 'Order no.')}</th>
              <th>{L('买家', 'Buyer')}</th>
              <th>{L('类型', 'Type')}</th>
              <th>{L('号码', 'Number')}</th>
              <th>{L('内容', 'Details')}</th>
              <th style={{ textAlign: 'right' }}>{L('金额', 'Amount')}</th>
              <th>{L('状态', 'Status')}</th>
              <th>{L('时间', 'Time')}</th>
            </tr></thead>
            <tbody>{orders.map(o => {
              const k = (KIND as Record<string, { label: string; tone: Tone }>)[o.kind]
                ?? { label: o.kind === 'ADMIN_SWAP' ? L('后台换号', 'Admin swap') : o.kind, tone: 'info' as Tone };
              const s = ORDER_STATUS[o.status] ?? { label: o.status, tone: 'mute' as Tone };
              return <tr key={o.id}>
                <td className="oc-mono">{o.orderNo}</td>
                <td className="oc-mono">{o.buyerPublicNo}</td>
                <td><Dot tone={k.tone}>{k.label}</Dot></td>
                <td className="oc-num">{formatPhone(o.number)}</td>
                <td>{o.planDays ? L(`${o.planDays} 天`, `${o.planDays} days`) : o.packSize ? L(`${o.packSize} 条`, `${o.packSize} SMS`) : '—'}</td>
                <td className="oc-mono" style={{ textAlign: 'right' }}>{usd(o.points)}</td>
                <td><Pill tone={s.tone}>{s.label}</Pill></td>
                <td title={formatTime(o.createdAt)}>{ago(o.createdAt)}</td>
              </tr>;
            })}</tbody>
          </table></div>}
        {pagination && <Pager page={pagination.page} pages={pagination.totalPages} total={pagination.totalItems} unit={L('笔订单', 'orders')} onPage={setPage} />}
      </section>
    </>}
  </>;
}
