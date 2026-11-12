import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { AdminShopProduct } from '@linepool/contracts/admin';
import { queryClient, workspaceApi as api } from '../api/query-client';
import { Input } from '../ui/input';
import { useDisplayPreferences } from '../preferences/useDisplayPreferences';
import { apiMessage } from '../workspace-reference/workspace-data';
import RecordPagination from '../workspace-reference/RecordPagination';
import type { RecordPageSize } from '../workspace-reference/useRecordPagination';
import AppSearchInput from '../AppSearchInput';
import SelectField from '../SelectField';
import { ActionButton, Modal, State, Table, regionName } from './primitives';
import { useAdminQueryActivity } from './Presentation';

type ProductState = 'ON_SALE' | 'SHOP_OFF' | 'HELD';
const stateOf = (product: AdminShopProduct): ProductState => product.adminHold ? 'HELD' : product.isActive ? 'ON_SALE' : 'SHOP_OFF';
const stateLabels: Record<ProductState, string> = { ON_SALE: '在售', SHOP_OFF: '店铺未上架', HELD: '平台已下架' };
const stateTones: Record<ProductState, string> = { ON_SALE: 'success', SHOP_OFF: 'neutral', HELD: 'danger' };

/**
 * Shops set their own prices. Administrators only review them and can hold a product off sale, with a reason.
 * The endpoint returns every shop product at once, so search, filters and paging run here.
 */
export default function ShopProducts({ revision }: { revision: number }) {
  const p = useDisplayPreferences();
  const products = useQuery({ queryKey: ['admin-shop-products', revision], queryFn: async ({ signal }) => (await api.adminShopProducts({ signal })).data, staleTime: 0, placeholderData: keepPreviousData }, queryClient);
  useAdminQueryActivity(products.isFetching);
  const [target, setTarget] = useState<AdminShopProduct | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [shop, setShop] = useState('');
  const [platform, setPlatform] = useState('');
  const [state, setState] = useState<ProductState | ''>('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<RecordPageSize>(20);
  const all = products.data ?? [];
  const shops = useMemo(() => [...new Set(all.map(product => product.agentName))].sort(), [all]);
  const platforms = useMemo(() => [...new Set(all.map(product => product.platformName))].sort(), [all]);
  const filtered = useMemo(() => {
    const needle = term.trim().toLowerCase();
    return all.filter(product => (!shop || product.agentName === shop) && (!platform || product.platformName === platform) && (!state || stateOf(product) === state)
      && (!needle || [product.name, product.agentName, product.platformName, regionName(product.region)].some(value => value.toLowerCase().includes(needle))));
  }, [all, term, shop, platform, state]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, totalPages);
  const rows = filtered.slice((current - 1) * pageSize, current * pageSize);
  const counts = useMemo(() => ({ HELD: all.filter(product => stateOf(product) === 'HELD').length }), [all]);
  const reset = <T,>(setter: (value: T) => void) => (value: T) => { setter(value); setPage(1); };

  async function confirm() {
    if (!target || busy) return;
    setBusy(true); setError('');
    try { await api.adminHoldShopProduct(target.id, { hold: !target.adminHold, reason }); setTarget(null); setReason(''); await products.refetch(); }
    catch (cause) { setError(apiMessage(cause)); }
    finally { setBusy(false); }
  }
  return <>
    <div className="lp-admin-section-heading"><div><h2>{p.t('店铺商品')}</h2><p className="lp-admin-context">{p.t('价格由店铺自己设置，管理员不能改价。发现违规商品时可以下架，下架原因会显示给店铺。')}</p></div></div>
    {all.length > 0 && <form className="lp-admin-toolbar" onSubmit={event => { event.preventDefault(); setTerm(search); setPage(1); }}>
      <AppSearchInput className="lp-admin-search" aria-label={p.t('搜索店铺商品')} placeholder={p.t('搜索商品名、店铺、平台或国家')} maxLength={100} value={search} onValueChange={value => { setSearch(value); if (!value) { setTerm(''); setPage(1); } }}><ActionButton size="sm" type="submit">{p.t('搜索')}</ActionButton></AppSearchInput>
      <SelectField aria-label={p.t('按店铺筛选')} value={shop} onValueChange={reset(setShop)} options={[{ value: '', label: p.t('全部店铺') }, ...shops.map(name => ({ value: name, label: name }))]} />
      <SelectField aria-label={p.t('按平台筛选')} value={platform} onValueChange={reset(setPlatform)} options={[{ value: '', label: p.t('全部平台') }, ...platforms.map(name => ({ value: name, label: name }))]} />
      <SelectField aria-label={p.t('按状态筛选')} value={state} onValueChange={value => reset(setState)(value as ProductState | '')} options={[{ value: '', label: p.t('全部状态') }, ...(Object.keys(stateLabels) as ProductState[]).map(value => ({ value, label: p.t(stateLabels[value]) + (value === 'HELD' && counts.HELD ? ` (${counts.HELD})` : '') }))]} />
    </form>}
    <State loading={products.isPending} error={products.error ? apiMessage(products.error) : ''} data={products.data} retry={() => void products.refetch()} empty={products.data?.length === 0} columns={7} />
    {all.length > 0 && !filtered.length && <div className="lp-admin-state"><p>{p.t('没有符合条件的商品。')}</p></div>}
    {rows.length > 0 && <Table label={p.t('店铺商品')} columns={[p.t('店铺'), p.t('商品'), p.t('国家 / 平台'), p.t('时长'), p.t('价格（积分）'), p.t('可售号码'), p.t('状态'), '']}>{rows.map(product => <tr key={product.id}>
      <td><strong>{product.agentName}</strong><small>{p.t(product.shopKind === 'OFFICIAL' ? '官方店铺' : '代理店铺')}</small></td>
      <td>{product.name}</td><td>{regionName(product.region)}<small>{product.platformName}</small></td>
      <td className="lp-admin-numeric">{product.durationDays} {p.t('天')}</td><td className="lp-admin-numeric">{p.n(product.unitPoints)}</td><td className="lp-admin-numeric">{p.n(product.availableCount)}</td>
      <td><span className="lp-admin-status" data-tone={stateTones[stateOf(product)]}>{p.t(stateLabels[stateOf(product)])}</span>{product.adminHoldReason && <small>{product.adminHoldReason}</small>}</td>
      <td><ActionButton size="sm" onClick={() => { setError(''); setReason(''); setTarget(product); }}>{p.t(product.adminHold ? '恢复' : '下架')}</ActionButton></td>
    </tr>)}</Table>}
    {filtered.length > 0 && <RecordPagination busy={products.isFetching} page={current} pageSize={pageSize} totalPages={totalPages} totalItems={filtered.length} controls="lp-admin-records" onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1); }} />}
    {target && <Modal title={p.t(target.adminHold ? '恢复店铺商品' : '下架店铺商品')} variant="confirmation" busy={busy} onClose={() => setTarget(null)}><form onSubmit={event => { event.preventDefault(); void confirm(); }}><div className="lp-admin-dialog-body">
      <p className="lp-admin-confirm-target">{target.agentName} · {target.name}</p>
      <label>{p.t('操作原因')}<Input required minLength={3} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <p className="lp-admin-context">{p.t(target.adminHold ? '恢复后是否在售由店铺自己的上架状态决定。' : '下架后买家无法购买该商品，已售服务不受影响。原因会显示给店铺。')}</p>
      {error && <p className="lp-admin-error" role="alert">{error}</p>}
    </div><footer><ActionButton disabled={busy} onClick={() => setTarget(null)}>{p.t('取消')}</ActionButton><ActionButton type="submit" variant="accent" busy={busy} disabled={reason.trim().length < 3}>{p.t(target.adminHold ? '确认恢复' : '确认下架')}</ActionButton></footer></form></Modal>}
  </>;
}
