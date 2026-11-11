import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Search, ShoppingCart, Store } from 'lucide-react';
import type { AgentSaleRisk, AgentSaleStatus, User } from '../../../api/contracts';
import { queryClient, workspaceApi as api } from '../../../api/query-client';
import { useDisplayPreferences } from '../../../preferences/useDisplayPreferences';
import { pcError } from '../../pc-components';
import { SalesTable } from '../SalesTable';
import { Chip, Empty, LinkButton, Page, PageHead, Pager, SkeletonRows } from '../primitives';

const statuses: Array<[AgentSaleStatus | '', string]> = [['', '全部'], ['ACTIVE', '服务中'], ['EXPIRED', '已到期'], ['RELEASED', '已释放']];
const isStatus = (value: string | null): value is AgentSaleStatus => value === 'ACTIVE' || value === 'EXPIRED' || value === 'RELEASED';
const risks: AgentSaleRisk[] = ['RESOURCE_EXPIRES_BEFORE_SERVICE', 'RESOURCE_UNAVAILABLE', 'RECEIVING_EXCEPTION'];
const isRisk = (value: string | null): value is AgentSaleRisk => risks.some(item => item === value);

export default function Sales({ user, params, onOpenSale }: { user: User; params: URLSearchParams; onOpenSale: (id: string) => void }) {
  const p = useDisplayPreferences();
  const initialStatus = params.get('status'), initialRisk = params.get('risk');
  const [status, setStatus] = useState<AgentSaleStatus | ''>(isStatus(initialStatus) ? initialStatus : '');
  const [risk, setRisk] = useState<AgentSaleRisk | ''>(isRisk(initialRisk) ? initialRisk : '');
  const [platformId, setPlatform] = useState('');
  const [q, setQ] = useState(params.get('q') ?? '');
  const [debounced, setDebounced] = useState(q.trim());
  const [page, setPage] = useState(1);
  useEffect(() => { const timer = window.setTimeout(() => { setDebounced(q.trim()); setPage(1); }, 200); return () => window.clearTimeout(timer); }, [q]);
  const query = { page, pageSize: 15, status: status || undefined, platformId: platformId || undefined, q: debounced || undefined, risk: risk || undefined };
  const sales = useQuery({ queryKey: ['pc-shop-sales', user.id, query], queryFn: ({ signal }) => api.pcShopSales(query, { signal }), placeholderData: previous => previous }, queryClient);
  const overview = useQuery({ queryKey: ['pc-shop-overview', user.id], queryFn: async ({ signal }) => (await api.pcShopOverview({ signal })).data, refetchInterval: 30_000 }, queryClient);
  const shop = useQuery({ queryKey: ['pc-shop', user.id], queryFn: async ({ signal }) => (await api.pcShop({ signal })).data, staleTime: 30_000 }, queryClient);
  const riskCount = (kind: AgentSaleRisk) => overview.data?.alerts.find(alert => alert.kind === kind)?.count;
  const filtered = Boolean(status || risk || platformId || debounced);
  const rows = sales.data?.data ?? [];
  function pickStatus(value: AgentSaleStatus | '') { setStatus(value); setRisk(''); setPage(1); }
  function pickRisk(value: AgentSaleRisk) { setRisk(current => current === value ? '' : value); setStatus(''); setPage(1); }

  return <Page>
    <PageHead eyebrow={p.t('经营')} title={p.t('订单与售后')} lead={p.t('每一行是一笔订单分配到的“号码 × 平台”。点开可以看到投递时间线、问题诊断，以及可直接发给买家的回复。')} />
    <section className="lp-console-card">
      <div className="lp-console-toolbar">
        <div className="lp-console-chips">
          {statuses.map(([value, label]) => <Chip key={label} active={status === value && !risk} onClick={() => pickStatus(value)}>{p.t(label)}</Chip>)}
          <Chip tone="warn" active={risk === 'RESOURCE_EXPIRES_BEFORE_SERVICE'} count={riskCount('RESOURCE_EXPIRES_BEFORE_SERVICE')} onClick={() => pickRisk('RESOURCE_EXPIRES_BEFORE_SERVICE')}>{p.t('号码先到期')}</Chip>
          <Chip tone="bad" active={risk === 'RESOURCE_UNAVAILABLE'} count={riskCount('RESOURCE_UNAVAILABLE')} onClick={() => pickRisk('RESOURCE_UNAVAILABLE')}>{p.t('号码下线')}</Chip>
          <Chip tone="bad" active={risk === 'RECEIVING_EXCEPTION'} onClick={() => pickRisk('RECEIVING_EXCEPTION')}>{p.t('收码异常')}</Chip>
        </div>
        <span className="lp-console-grow" />
        <select className="lp-console-select" aria-label={p.t('平台')} value={platformId} onChange={event => { setPlatform(event.target.value); setPage(1); }}>
          <option value="">{p.t('全部平台')}</option>{shop.data?.platforms.map(platform => <option key={platform.id} value={platform.id}>{platform.name}</option>)}
        </select>
        <label className="lp-console-search-field"><Search size={15} aria-hidden="true" /><input value={q} onChange={event => setQ(event.target.value)} placeholder={p.t('订单号或号码')} aria-label={p.t('搜索订单号或号码')} maxLength={200} /></label>
      </div>
      {sales.isPending && !sales.data ? <SkeletonRows rows={6} />
        : sales.error && !sales.data ? <Empty icon={AlertTriangle} title="订单加载失败" description={pcError(sales.error)} action={<button type="button" className="lp-console-btn" onClick={() => void sales.refetch()}>{p.t('重新加载')}</button>} />
          : rows.length ? <SalesTable rows={rows} onOpen={onOpenSale} />
            : filtered ? <Empty icon={Search} title="没有符合条件的订单" description="换个筛选条件，或清空搜索。" action={<button type="button" className="lp-console-btn" data-size="sm" onClick={() => { pickStatus(''); setPlatform(''); setQ(''); }}>{p.t('清除筛选')}</button>} />
              : <Empty icon={ShoppingCart} title="还没有订单" description="买家在你的店铺下单后，订单会出现在这里。" action={<LinkButton href="/agent/products" size="sm"><Store size={14} aria-hidden="true" />{p.t('查看店铺商品')}</LinkButton>} />}
      {sales.data && sales.data.pagination.totalItems > 0 && <Pager page={sales.data.pagination.page} totalPages={sales.data.pagination.totalPages} totalItems={sales.data.pagination.totalItems} unit="笔" filtered={filtered} onPage={setPage} />}
    </section>
  </Page>;
}
