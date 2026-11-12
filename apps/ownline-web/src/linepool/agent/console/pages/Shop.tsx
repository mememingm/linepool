import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, PackageOpen, Plus, Search, ShoppingBag, Store } from 'lucide-react';
import { toast } from 'sonner';
import type { AgentShop, ShopProduct, ShopProductInput } from '@linepool/contracts/admin';
import type { User } from '../../../api/contracts';
import { queryClient, workspaceApi as api } from '../../../api/query-client';
import { regionName } from '../../../admin/primitives';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../../ui/dialog';
import { useDisplayPreferences } from '../../../preferences/useDisplayPreferences';
import { pcError } from '../../pc-components';
import { Card, Chip, CountUp, Empty, Page, PageHead, Pill, PlatformLogo, SkeletonRows, platformCodes } from '../primitives';
import { PlatformPicker } from '../Picker';

type Draft = { region: ShopProductInput['region']; platformId: string; durationDays: 7 | 30; name: string; unitPoints: string; isActive: boolean };
const LOW = 3;

function ProductCard({ product, preview, busy, onToggle, onEdit, code }: { product: Pick<ShopProduct, 'name' | 'region' | 'platformId' | 'platformName' | 'durationDays' | 'unitPoints' | 'isActive' | 'adminHold' | 'adminHoldReason' | 'availableCount'> & { sales30d?: number }; preview?: boolean; busy?: boolean; onToggle?: () => void; onEdit?: () => void; code?: string }) {
  const p = useDisplayPreferences();
  const stockTone = product.availableCount === 0 ? 'bad' : product.availableCount <= LOW ? 'warn' : undefined;
  return <article className="lp-console-product" data-held={product.adminHold || undefined} data-off={!product.isActive && !product.adminHold ? true : undefined}>
    <div className="lp-console-product-top"><PlatformLogo id={product.platformId} name={product.platformName} size="lg" code={code} /><div><b>{product.name}</b><span>{regionName(product.region)} · {product.platformName} · {product.durationDays} {p.t('天')}</span></div>
      {!preview && (product.adminHold ? <Pill tone="bad">{p.t('平台已下架')}</Pill> : product.isActive ? <Pill tone="ok">{p.t('在售')}</Pill> : <Pill>{p.t('未上架')}</Pill>)}</div>
    <div className="lp-console-price"><b>{p.n(product.unitPoints)}</b><span>{p.t('积分 / 个')}</span></div>
    <div className="lp-console-stock" data-tone={stockTone}><span>{p.t('可售号码')} <b>{p.n(product.availableCount)}</b>{product.availableCount === 0 ? ` · ${p.t('没有可分配的号码')}` : product.availableCount <= LOW ? ` · ${p.t('库存偏低')}` : ''}</span></div>
    {!preview && product.sales30d !== undefined && <div className="lp-console-stock"><span>{p.t('近 30 天售出')} <b>{p.n(product.sales30d)}</b></span></div>}
    {product.adminHold && <div className="lp-console-hold"><AlertTriangle size={14} aria-hidden="true" /><span>{p.t('下架原因：')}{product.adminHoldReason ?? p.t('平台未填写原因')}</span></div>}
    {preview ? <span className="lp-console-btn" data-variant="primary" aria-hidden="true">{p.t('立即购买')}</span> : <div className="lp-console-product-foot">
      <button type="button" className="lp-console-switch" role="switch" aria-checked={product.isActive} disabled={product.adminHold || busy} title={product.adminHold ? p.t('被平台下架时不能上架') : undefined} onClick={onToggle}><i aria-hidden="true" />{p.t(product.isActive ? '已上架' : '未上架')}</button>
      <button type="button" className="lp-console-btn" data-variant="ghost" data-size="sm" onClick={onEdit}>{p.t('编辑')}</button>
    </div>}
  </article>;
}

function Editor({ shop, product, codes, onClose, onSaved }: { shop: AgentShop; product: ShopProduct | null; codes: Map<string, string>; onClose: () => void; onSaved: () => void }) {
  const p = useDisplayPreferences();
  const [draft, setDraft] = useState<Draft>(() => ({
    region: product?.region ?? shop.regions[0] ?? 'us', platformId: product?.platformId ?? shop.platforms[0]?.id ?? '',
    durationDays: product?.durationDays === 30 ? 30 : 7, name: product?.name ?? '', unitPoints: String(product?.unitPoints ?? ''), isActive: product?.isActive ?? true,
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const initialDraft = useRef(draft).current;
  const dirty = JSON.stringify(draft) !== JSON.stringify(initialDraft);
  const locked = Boolean(product);
  const fallbackName = `${draft.durationDays} ${p.t('天托管接码')}`;
  const platformName = shop.platforms.find(platform => platform.id === draft.platformId)?.name ?? draft.platformId;
  const set = (change: Partial<Draft>) => setDraft(current => ({ ...current, ...change }));
  const priceValid = /^\d+$/.test(draft.unitPoints) && Number(draft.unitPoints) >= 1 && Number(draft.unitPoints) <= 1000000;
  async function save() {
    if (busy || !priceValid) return;
    setBusy(true); setError('');
    try {
      await api.pcSaveShopProduct({ region: draft.region, platformId: draft.platformId, durationDays: draft.durationDays, name: draft.name.trim() || fallbackName, unitPoints: Number(draft.unitPoints), isActive: draft.isActive }, product?.id);
      onSaved();
    } catch (cause) { setError(pcError(cause)); }
    finally { setBusy(false); }
  }
  function requestClose() {
    if (busy) return;
    if (dirty) { setConfirmDiscard(true); return; }
    onClose();
  }
  return <>
    <Dialog open onOpenChange={open => { if (!open) requestClose(); }}>
    <DialogContent className={`lp-console lp-console-dialog${p.theme === 'dark' ? ' lp-console-dark' : ''}`} data-theme={p.theme}>
      <form className="lp-console-form" onSubmit={event => { event.preventDefault(); void save(); }}>
        <div><span className="lp-console-kicker">{p.t(locked ? '编辑商品' : '新增商品')}</span><DialogTitle asChild><h3>{locked ? product!.name : p.t('新增店铺商品')}</h3></DialogTitle><DialogDescription className="lp-console-hint" style={{ margin: '4px 0 0' }}>{p.t('买家在前台用站点积分购买，系统从你的号码中自动分配。')}</DialogDescription></div>
        <fieldset disabled={busy} style={{ display: 'grid', gap: 16, margin: 0, padding: 0, border: 0, minWidth: 0 }}>
          {locked && <p className="lp-console-locknote">{p.t('国家、平台和服务时长不能修改；需要其他组合请新增商品。')}</p>}
          <div className="lp-console-row2">
            <label>{p.t('国家')}<select className="lp-console-field" value={draft.region} disabled={locked} onChange={event => set({ region: event.target.value as Draft['region'] })}>{shop.regions.map(id => <option key={id} value={id}>{regionName(id)}</option>)}</select></label>
            <div className="lp-console-label">{p.t('平台')}<PlatformPicker label="平台" variant="field" platforms={shop.platforms} value={draft.platformId} disabled={locked || busy} onChange={id => set({ platformId: id })} /></div>
          </div>
          <div className="lp-console-label">{p.t('服务时长')}<div className="lp-console-seg" data-full role="group" aria-label={p.t('服务时长')}>{([7, 30] as const).map(days => <button key={days} type="button" aria-pressed={draft.durationDays === days} disabled={locked} onClick={() => set({ durationDays: days })}>{days} {p.t('天')}</button>)}</div></div>
          <label>{p.t('价格（积分）')}<input className="lp-console-field" type="text" inputMode="numeric" pattern="[0-9]*" maxLength={7} required value={draft.unitPoints} aria-invalid={!priceValid && Boolean(draft.unitPoints) || undefined} onChange={event => set({ unitPoints: event.target.value })} />{!priceValid && draft.unitPoints && <span className="lp-console-error">{p.t('价格必须是整数（1–1000000 积分）')}</span>}<span className="lp-console-hint">{p.t('买家下单时按此价格扣除站点积分；只能填整数。')}</span></label>
          <label>{p.t('商品名称')}<input className="lp-console-field" maxLength={120} placeholder={fallbackName} value={draft.name} onChange={event => set({ name: event.target.value })} /></label>
          <button type="button" className="lp-console-switch" role="switch" aria-checked={draft.isActive} disabled={product?.adminHold} onClick={() => set({ isActive: !draft.isActive })}><i aria-hidden="true" />{p.t('上架（买家可以在前台看到并购买）')}</button>
        </fieldset>
        {error && <p className="lp-console-error" role="alert">{error}</p>}
        <div className="lp-console-form-actions"><button type="button" className="lp-console-btn" disabled={busy} onClick={requestClose}>{p.t('取消')}</button><button type="submit" className="lp-console-btn" data-variant="primary" aria-busy={busy} disabled={busy || !draft.platformId || !priceValid}>{p.t(busy ? '正在保存…' : '保存商品')}</button></div>
      </form>
      <div className="lp-console-preview"><span className="lp-console-kicker">{p.t('前台预览')}</span>
        <ProductCard preview code={codes.get(draft.platformId)} product={{ name: draft.name.trim() || fallbackName, region: draft.region, platformId: draft.platformId, platformName, durationDays: draft.durationDays, unitPoints: Math.max(0, Number(draft.unitPoints) || 0), isActive: draft.isActive, adminHold: false, adminHoldReason: null, availableCount: product?.availableCount ?? 0 }} />
        <span className="lp-console-hint">{p.t('买家看到的样子。可售数量来自你的号码库存。')}</span></div>
    </DialogContent>
  </Dialog>
    <Dialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
      <DialogContent className={`lp-console lp-console-dialog${p.theme === 'dark' ? ' lp-console-dark' : ''}`} data-theme={p.theme}>
        <div className="lp-console-form">
          <div><span className="lp-console-kicker">{p.t('放弃修改')}</span><DialogTitle asChild><h3>{p.t('放弃未保存的修改？')}</h3></DialogTitle><DialogDescription className="lp-console-hint" style={{ margin: '4px 0 0' }}>{p.t('关闭后这次修改不会保存。')}</DialogDescription></div>
          <div className="lp-console-form-actions"><button type="button" className="lp-console-btn" onClick={() => setConfirmDiscard(false)}>{p.t('继续编辑')}</button><button type="button" className="lp-console-btn" data-variant="primary" onClick={() => { setConfirmDiscard(false); onClose(); }}>{p.t('放弃修改')}</button></div>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}

export default function Shop({ user }: { user: User }) {
  const p = useDisplayPreferences();
  const shop = useQuery({ queryKey: ['pc-shop', user.id], queryFn: async ({ signal }) => (await api.pcShop({ signal })).data, staleTime: 0 }, queryClient);
  const [editor, setEditor] = useState<ShopProduct | null | undefined>();
  const [toggling, setToggling] = useState('');
  const [confirming, setConfirming] = useState<ShopProduct | null>(null);
  const [query, setQuery] = useState('');
  const [platform, setPlatform] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [sort, setSort] = useState<'default' | 'priceAsc' | 'priceDesc' | 'stockAsc'>('default');
  const data = shop.data;
  async function applyToggle(product: ShopProduct) {
    if (toggling || product.adminHold) return;
    setToggling(product.id);
    const next = !product.isActive;
    queryClient.setQueryData<AgentShop>(['pc-shop', user.id], current => current && { ...current, products: current.products.map(item => item.id === product.id ? { ...item, isActive: next } : item) });
    try {
      await api.pcSaveShopProduct({ region: product.region, platformId: product.platformId, durationDays: product.durationDays === 30 ? 30 : 7, name: product.name, unitPoints: product.unitPoints, isActive: next }, product.id);
      toast.success(p.t(next ? '商品已上架' : '商品已下架'));
    } catch (cause) {
      queryClient.setQueryData<AgentShop>(['pc-shop', user.id], current => current && { ...current, products: current.products.map(item => item.id === product.id ? { ...item, isActive: product.isActive } : item) });
      toast.error(pcError(cause));
    } finally { setToggling(''); void shop.refetch(); }
  }
  // Unlisting hides the product from the storefront immediately, so ask before doing it.
  function requestToggle(product: ShopProduct) {
    if (toggling || product.adminHold) return;
    if (product.isActive) { setConfirming(product); return; }
    void applyToggle(product);
  }
  const head = <PageHead eyebrow={<>{p.t('资源')}{data?.shop ? ` · ${p.t(data.shop.kind === 'OFFICIAL' ? '官方店铺' : '代理店铺')}` : ''}</>} title={p.t('店铺商品')} lead={p.t('买家在前台用站点积分购买，系统从你的号码中自动分配。价格由你自己决定。')}
    actions={data?.shop && <button type="button" className="lp-console-btn" data-variant="primary" disabled={!data.platforms.length} onClick={() => setEditor(null)}><Plus size={15} aria-hidden="true" />{p.t('新增商品')}</button>} />;
  if (!data) return <Page>{head}<section className="lp-console-card">{shop.error ? <Empty icon={AlertTriangle} title="商品加载失败" description={pcError(shop.error)} action={<button type="button" className="lp-console-btn" onClick={() => void shop.refetch()}>{p.t('重新加载')}</button>} /> : <SkeletonRows rows={5} />}</section></Page>;
  if (!data.shop) return <Page>{head}<section className="lp-console-card"><Empty icon={Store} title="尚未开店" description="你的账号还没有店铺，暂时不能在前台出售号码。开店由平台管理员操作；号码和短信仍可在工作台查看。" /></section></Page>;
  const codes = platformCodes([...data.products.map(product => ({ id: product.platformId, name: product.platformName })), ...data.platforms]);
  const listed = data.products.filter(product => product.isActive && !product.adminHold);
  const held = data.products.filter(product => product.adminHold);
  const low = listed.filter(product => product.availableCount <= LOW);
  const term = query.trim().toLowerCase();
  const issueCount = data.products.filter(product => product.adminHold || !product.isActive || product.availableCount <= LOW).length;
  const matching = data.products.filter(product => (!platform || product.platformId === platform)
    && (!onlyIssues || product.adminHold || !product.isActive || product.availableCount <= LOW)
    && (!term || [product.name, product.platformName, regionName(product.region), String(product.unitPoints)].some(value => value.toLowerCase().includes(term))));
  const sorted = sort === 'default' ? matching : [...matching].sort((a, b) => sort === 'priceAsc' ? a.unitPoints - b.unitPoints : sort === 'priceDesc' ? b.unitPoints - a.unitPoints : a.availableCount - b.availableCount);
  const filteredProducts = Boolean(term || platform || onlyIssues || sort !== 'default');
  const clearFilters = () => { setQuery(''); setPlatform(''); setOnlyIssues(false); setSort('default'); };
  return <Page>
    {head}
    {!data.platforms.length && <div className="lp-console-banner"><AlertTriangle size={17} aria-hidden="true" /><span>{p.t('暂无可选的平台，暂时不能新增商品，请联系平台管理员。')}</span></div>}
    <div className="lp-console-grid">
      <article className="lp-console-card lp-console-kpi lp-console-s3"><span className="lp-console-kpi-label"><ShoppingBag size={15} aria-hidden="true" />{p.t('在售商品')}</span><span className="lp-console-kpi-value"><CountUp value={listed.length} /></span><span className="lp-console-kpi-foot">{p.t('共 {count} 个商品', { count: data.products.length })}</span></article>
      <article className="lp-console-card lp-console-kpi lp-console-s3"><span className="lp-console-kpi-label"><PackageOpen size={15} aria-hidden="true" />{p.t('在售商品的可售号码')}</span><span className="lp-console-kpi-value"><CountUp value={listed.reduce((sum, product) => sum + product.availableCount, 0)} /></span><span className="lp-console-kpi-foot">{low.length ? <Pill tone="warn">{p.t('{count} 个商品库存偏低', { count: low.length })}</Pill> : p.t('库存充足')}</span></article>
      <article className="lp-console-card lp-console-kpi lp-console-s3"><span className="lp-console-kpi-label"><Store size={15} aria-hidden="true" />{p.t('店铺类型')}</span><span className="lp-console-kpi-value" style={{ fontSize: 24 }}>{p.t(data.shop.kind === 'OFFICIAL' ? '官方店铺' : '代理店铺')}</span><span className="lp-console-kpi-foot">{p.t('商品价格单位为站点积分')}</span></article>
      <article className="lp-console-card lp-console-kpi lp-console-s3" data-tone={held.length ? 'alert' : undefined}><span className="lp-console-kpi-label"><AlertTriangle size={15} aria-hidden="true" />{p.t('未上架 / 被下架')}</span><span className="lp-console-kpi-value"><CountUp value={data.products.length - listed.length} /></span><span className="lp-console-kpi-foot">{held.length ? <Pill tone="bad">{p.t('{count} 个被平台下架', { count: held.length })}</Pill> : '—'}</span></article>
    </div>
    <Card title="我的商品" description="卡片上的开关可以直接上架或下架；被平台下架的商品需要平台恢复。">
      <div className="lp-console-card-body">
        <div className="lp-console-toolbar" style={{ padding: '0 0 14px' }}>
          <label className="lp-console-search-field"><Search size={15} aria-hidden="true" /><input value={query} maxLength={80} onChange={event => setQuery(event.target.value)} placeholder={p.t('搜索商品、平台或国家')} aria-label={p.t('搜索商品、平台或国家')} /></label>
          <PlatformPicker label="平台" variant="toolbar" allLabel="全部平台" platforms={data.platforms} value={platform} onChange={setPlatform} />
          <Chip tone="warn" active={onlyIssues} count={issueCount} onClick={() => setOnlyIssues(value => !value)}>{p.t('只看异常')}</Chip>
          <select className="lp-console-select" aria-label={p.t('排序')} value={sort} onChange={event => setSort(event.target.value as typeof sort)}>
            <option value="default">{p.t('默认排序')}</option>
            <option value="priceAsc">{p.t('价格从低到高')}</option>
            <option value="priceDesc">{p.t('价格从高到低')}</option>
            <option value="stockAsc">{p.t('库存从少到多')}</option>
          </select>
          <span className="lp-console-grow" />
          <span className="lp-console-sub">{p.t('显示 {shown} / {total} 个商品', { shown: p.n(sorted.length), total: p.n(data.products.length) })}</span>
          {filteredProducts && <button type="button" className="lp-console-btn" data-size="sm" onClick={clearFilters}>{p.t('清除筛选')}</button>}
        </div>
        <div className="lp-console-products">
          {sorted.map(product => <ProductCard key={product.id} product={product} code={codes.get(product.platformId)} busy={toggling === product.id} onToggle={() => requestToggle(product)} onEdit={() => setEditor(product)} />)}
          {!sorted.length && <div style={{ gridColumn: '1 / -1' }}><Empty icon={Search} title="没有符合条件的商品" description="换个关键词或清除筛选。" action={<button type="button" className="lp-console-btn" onClick={clearFilters}>{p.t('清除筛选')}</button>} /></div>}
          {data.platforms.length > 0 && <button type="button" className="lp-console-add" onClick={() => setEditor(null)}><span><Plus size={20} aria-hidden="true" /></span><b>{p.t('新增商品')}</b><span className="lp-console-hint">{p.t('选择国家、平台、时长并定价')}</span></button>}
        </div>
      </div>
    </Card>
    {editor !== undefined && <Editor key={editor?.id ?? 'new'} shop={data} product={editor} codes={codes} onClose={() => setEditor(undefined)} onSaved={() => { setEditor(undefined); toast.success(p.t('商品已保存')); void shop.refetch(); }} />}
    <Dialog open={Boolean(confirming)} onOpenChange={open => { if (!open) setConfirming(null); }}>
      <DialogContent className={`lp-console lp-console-dialog${p.theme === 'dark' ? ' lp-console-dark' : ''}`} data-theme={p.theme}>
        <div className="lp-console-form">
          <div><span className="lp-console-kicker">{p.t('下架商品')}</span><DialogTitle asChild><h3>{confirming?.name}</h3></DialogTitle><DialogDescription className="lp-console-hint" style={{ margin: '4px 0 0' }}>{p.t('下架后前台立即不可购买；已售出的服务不受影响。')}</DialogDescription></div>
          <div className="lp-console-form-actions"><button type="button" className="lp-console-btn" onClick={() => setConfirming(null)}>{p.t('取消')}</button><button type="button" className="lp-console-btn" data-variant="primary" onClick={() => { const target = confirming; setConfirming(null); if (target) void applyToggle(target); }}>{p.t('确认下架')}</button></div>
        </div>
      </DialogContent>
    </Dialog>
  </Page>;
}
