import { useMemo, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { StorefrontOrder as OwnlineOrder } from '@westripa/storefront-sdk';
import { api, errorText } from '../../lib/api';
import { L } from '../../lib/i18n';
import { dateText, dateTimeText, phoneText, usd } from '../../lib/format';
import { EmptyState, Segmented, SkeletonRows } from '../../design/feedback';
import { IconDownload, IconSearch } from '../../design/icons';
import { Button, Notice } from '../../design/primitives';
import { ConsoleShell } from './ConsoleShell';
import { PageHead } from './PageHead';

type Kind = 'ALL' | OwnlineOrder['kind'] | 'FAILED';

function kindText(order: OwnlineOrder) {
  if (order.kind === 'RENT') return L(`租号 ${order.planDays ?? ''} 天`, `Rent ${order.planDays ?? ''} days`);
  if (order.kind === 'RENEW') return L(`续租 ${order.planDays ?? ''} 天`, `Renew ${order.planDays ?? ''} days`);
  return L(`短信包 ${order.packSize ?? ''} 条`, `${order.packSize ?? ''}-message pack`);
}

function statusText(order: OwnlineOrder) {
  if (order.status === 'COMPLETED') return L('已完成', 'Completed');
  if (order.status === 'PENDING') return L('处理中', 'Processing');
  return L('失败，已退款', 'Failed, refunded');
}

function csvCell(value: string | number | null) {
  const text = value === null ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function Orders() {
  const [search, setSearch] = useSearchParams();
  const [kind, setKind] = useState<Kind>((search.get('kind') as Kind) ?? 'ALL');
  const [query, setQuery] = useState(search.get('q') ?? '');
  const orders = useInfiniteQuery({
    queryKey: ['orders'],
    queryFn: ({ pageParam, signal }) => api.orders(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor ?? undefined,
  });
  const all = useMemo(() => orders.data?.pages.flatMap(page => page.items) ?? [], [orders.data]);
  const visible = all.filter(order => (kind === 'ALL' || (kind === 'FAILED' ? order.status === 'FAILED' : order.kind === kind))
    && (!query.trim() || order.orderNo.toUpperCase().includes(query.trim().toUpperCase()) || order.number.includes(query.replace(/\D/g, '') || '\u0000')));

  function exportCsv() {
    const header = ['order', 'type', 'number', 'amount_usd', 'status', 'created', 'expires'];
    const rows = visible.map(order => [order.orderNo, order.kind, order.number, (order.points / 100).toFixed(2), order.status, order.createdAt, order.expiresAt].map(csvCell).join(','));
    const blob = new Blob([`﻿${header.join(',')}\n${rows.join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `duplex-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  return (
    <ConsoleShell>
      {() => (
        <div className="dx-page dx-console__main">
          <PageHead label={L('订单', 'Orders')} title={L('全部订单', 'All orders')}
            description={L('租号、续租和短信包。失败的订单会自动退款到余额。', 'Rentals, renewals and message packs. Failed orders are refunded automatically.')}
            actions={<Button variant="outline" onClick={exportCsv} disabled={!visible.length}><IconDownload size={18} />{L('导出 CSV', 'Export CSV')}</Button>} />
          <div className="dx-toolbar">
            <Segmented<Kind> label={L('订单类型', 'Order type')} value={kind} onChange={value => { setKind(value); setSearch(value === 'ALL' ? {} : { kind: value }, { replace: true }); }} options={[
              { value: 'ALL', label: L('全部', 'All') }, { value: 'RENT', label: L('租号', 'Rent') }, { value: 'RENEW', label: L('续租', 'Renew') },
              { value: 'SMS_PACK', label: L('短信包', 'Packs') }, { value: 'FAILED', label: L('失败', 'Failed') },
            ]} />
            <label className="dx-search" style={{ flex: '1 1 260px', maxWidth: 360 }}>
              <IconSearch size={18} />
              <span className="dx-visually-hidden">{L('搜索订单号或号码', 'Search order or number')}</span>
              <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={L('订单号或号码', 'Order no. or number')} />
            </label>
          </div>
          {orders.isPending ? <SkeletonRows rows={5} height={52} /> : null}
          {orders.isError ? <Notice role="alert">{errorText(orders.error)}</Notice> : null}
          {orders.isSuccess && visible.length === 0 ? (
            <EmptyState title={all.length ? L('没有符合条件的订单', 'No matching orders') : L('还没有订单', 'No orders yet')}>
              {all.length ? L('换个筛选条件试试。', 'Try another filter.') : L('租号、续租和买短信包后，订单会出现在这里。', 'Rentals, renewals and packs will show up here.')}
            </EmptyState>
          ) : null}
          {visible.length ? (
            <div className="dx-table-wrap">
              <table className="dx-table dx-table--stack">
                <thead><tr><th>{L('订单号', 'Order')}</th><th>{L('类型', 'Type')}</th><th>{L('号码', 'Number')}</th><th>{L('金额', 'Amount')}</th><th>{L('状态', 'Status')}</th><th>{L('时间', 'Time')}</th></tr></thead>
                <tbody>
                  {visible.map(order => (
                    <tr key={order.id}>
                      <td className="dx-mono">{order.orderNo}</td>
                      <td data-label={L('类型', 'Type')}>{kindText(order)}</td>
                      <td data-label={L('号码', 'Number')}>{phoneText(order.number)}</td>
                      <td data-label={L('金额', 'Amount')} className="dx-mono">-{usd(order.points)}</td>
                      <td data-label={L('状态', 'Status')}><span className={`dx-state dx-state--${order.status.toLowerCase()}`}>{statusText(order)}</span>{order.expiresAt ? <span className="dx-muted" style={{ display: 'block', fontSize: 12 }}>{L(`到期 ${dateText(order.expiresAt)}`, `Ends ${dateText(order.expiresAt)}`)}</span> : null}</td>
                      <td data-label={L('时间', 'Time')}>{dateTimeText(order.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {orders.hasNextPage ? <Button variant="outline" onClick={() => orders.fetchNextPage()} disabled={orders.isFetchingNextPage} style={{ alignSelf: 'flex-start' }}>{L('加载更多', 'Load more')}</Button> : null}
        </div>
      )}
    </ConsoleShell>
  );
}
