import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, MessageSquare, RefreshCw, Search, Smartphone } from 'lucide-react';
import type { PcConnection, PcNumber, PcSession, User } from '../../../api/contracts';
import { queryClient, workspaceApi as api } from '../../../api/query-client';
import { regionName } from '../../../admin/primitives';
import { useDisplayPreferences } from '../../../preferences/useDisplayPreferences';
import { navigate } from '../../../../app/router';
import { exportCsv } from '../../legacy-shared';
import { pcCapabilityLabels } from '../../pc-components';
import { LONG_TERM_LABEL, canReceive, numberState, numberStateLabels, numberStates, usePcMessages, type NumberState } from '../../pc/shared';
import type { Tone } from '../diagnosis';
import { saleStatus } from '../SalesTable';
import { Chip, CodePill, DotLabel, Empty, Page, PageHead, Pager, Pill, PlatformLogo, formatDateTime, platformCodes, useAgo } from '../primitives';

const stateTones: Record<NumberState, Tone> = { AVAILABLE: 'ok', EXPIRED: 'warn', SOURCE_MISSING: 'bad', UNSUPPORTED: 'mute' };
type Filter = NumberState | 'SOON' | '';
const isFilter = (value: string | null): value is Filter => value === 'SOON' || numberStates.some(state => state === value);
const PER_PAGE = 15;

function ExpiryTag({ number, now }: { number: PcNumber; now: number }) {
  const p = useDisplayPreferences();
  if (!number.resourceExpiresAt) return <span className="lp-console-faint" title={p.t(LONG_TERM_LABEL)}>{p.t(LONG_TERM_LABEL)}</span>;
  const days = Math.ceil((Date.parse(number.resourceExpiresAt) - now) / 86400000);
  if (days <= 0) return <Pill tone="warn" dot={false}>{p.t('已到期')}</Pill>;
  if (days <= 7) return <Pill tone="bad" dot={false}>{p.t('剩 {count} 天', { count: days })}</Pill>;
  return <span className="lp-console-mono lp-console-faint">{p.t('剩 {count} 天', { count: days })}</span>;
}

/** Platforms the shop actually sells (active, non-held products); PC-available platforms that are not listed stay in the tooltip. */
function Platforms({ platforms, listedIds, codes }: { platforms: PcNumber['platforms']; listedIds?: Set<string>; codes: Map<string, string> }) {
  const p = useDisplayPreferences();
  if (!listedIds) return <span className="lp-console-faint" aria-hidden="true">…</span>;
  const onSale = platforms.filter(platform => listedIds.has(platform.id));
  const offSale = platforms.filter(platform => !listedIds.has(platform.id));
  const hint = offSale.length ? `${p.t('可卖但未上架：')}${offSale.map(platform => platform.name).join('、')}` : undefined;
  if (!onSale.length) return <span className="lp-console-faint" title={hint ?? p.t('店铺还没有上架任何平台商品')}>—</span>;
  const names = onSale.map(platform => platform.name).join('、');
  const label = [names, hint].filter(Boolean).join(' · ');
  return <span className="lp-console-plats" title={label} aria-label={label}>{onSale.slice(0, 4).map(platform => <PlatformLogo key={platform.id} id={platform.id} name={platform.name} code={codes.get(platform.id)} />)}{onSale.length > 4 && <span className="lp-console-faint">+{onSale.length - 4}</span>}</span>;
}

function NumberDetail({ user, number, connection, listedIds, codes, onOpenSale }: { user: User; number: PcNumber; connection: PcConnection; listedIds?: Set<string>; codes: Map<string, string>; onOpenSale: (id: string) => void }) {
  const p = useDisplayPreferences();
  const ago = useAgo();
  const now = Date.now();
  const state = numberState(number, now);
  const digits = number.phoneNumber.replace(/[^\d]/g, '');
  const orderQuery = { q: digits, pageSize: 5 };
  const orders = useQuery({ queryKey: ['pc-shop-sales', user.id, orderQuery], queryFn: ({ signal }) => api.pcShopSales(orderQuery, { signal }), staleTime: 30_000 }, queryClient);
  const activeQuery = { q: digits, status: 'ACTIVE' as const, pageSize: 5 };
  const activeOrders = useQuery({ queryKey: ['pc-shop-sales', user.id, activeQuery], queryFn: ({ signal }) => api.pcShopSales(activeQuery, { signal }), staleTime: 30_000 }, queryClient);
  const messages = usePcMessages(user.id, connection.id, { numberId: number.id, page: 1, pageSize: 3 }, 30_000);
  const receivable = canReceive(number, connection, now);
  // The q search matches number fragments; keep only allocations that really use this number.
  const serving = (activeOrders.data?.data ?? []).filter(order => order.numberId === number.id);
  const affected = state === 'EXPIRED' || state === 'SOURCE_MISSING';
  const listed = listedIds ? number.platforms.filter(platform => listedIds.has(platform.id)) : undefined;
  const unlisted = listedIds ? number.platforms.filter(platform => !listedIds.has(platform.id)) : [];
  return <>
    <header id="lp-number-detail-head" tabIndex={-1} className="lp-console-card-head" style={{ paddingBottom: 14, borderBottom: '1px dashed var(--rule)' }}><div>
      <span className="lp-console-kicker">{regionName(number.regionId)} · {p.t('号码详情')}</span>
      <div className="lp-console-mono" style={{ marginTop: 6, fontSize: 20, fontWeight: 700 }}>{number.phoneNumber}</div>
      <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}><DotLabel tone={stateTones[state]}>{p.t(numberStateLabels[state])}</DotLabel><ExpiryTag number={number} now={now} /></div>
    </div></header>
    <div className="lp-console-card-body">
      {serving.length > 0 && <div className="lp-console-verdict" data-tone={affected ? 'bad' : 'info'} style={{ marginBottom: 14 }}>
        <strong>{p.t(affected ? '可能影响 {count} 笔正在服务的订单' : '正在服务 {count} 笔订单', { count: p.n(serving.length) })}</strong>
        <p>{p.t(affected ? '这个号码已经不能继续收码，下面的买家可能收不到验证码。请尽快处理。' : '这些买家会收到这个号码上的验证码。等待新验证码时请勿转发给他人。')}</p>
        <div>{serving.map(order => <a key={order.allocationId} className="lp-console-link" href={`/agent/sales?id=${encodeURIComponent(order.allocationId)}`} onClick={event => { event.preventDefault(); onOpenSale(order.allocationId); }}>
          <span className="lp-console-mono">{order.orderNumber}</span><span className="lp-console-faint">{order.platformName}</span>
        </a>)}</div>
      </div>}
      <dl className="lp-console-facts">
        <div><dt>{p.t('号码到期时间')}</dt><dd className="lp-console-mono" style={{ fontWeight: 500 }}>{number.resourceExpiresAt ? formatDateTime(number.resourceExpiresAt) : p.t(LONG_TERM_LABEL)}</dd></div>
        <div><dt>{p.t('在售平台')}</dt><dd>{listed === undefined ? '…' : listed.map(platform => platform.name).join('、') || '—'}</dd></div>
        <div><dt>{p.t('能力')}</dt><dd>{number.capabilities.filter(item => item === 'SMS_CODE').map(item => p.t(pcCapabilityLabels[item])).join(' / ') || p.t('当前站点无可用能力')}</dd></div>
      </dl>
      {listed !== undefined && <p className="lp-console-sub" style={{ margin: '10px 0 0' }}>
        {unlisted.length ? `${p.t('可卖但未上架：')}${unlisted.map(platform => platform.name).join('、')}` : p.t('店铺已上架这个号码可卖的全部平台。')}
      </p>}
      <div className="lp-console-actions" style={{ marginTop: 14 }}>
        <button type="button" className="lp-console-btn" data-variant="signal" data-size="sm" disabled={!receivable} title={receivable ? undefined : p.t('这个号码当前不能等待新验证码')} onClick={() => navigate(`/agent/messages?numberId=${encodeURIComponent(number.id)}`)}><MessageSquare size={14} aria-hidden="true" />{p.t('去取码')}</button>
      </div>
      <div className="lp-console-section-title"><span className="lp-console-kicker">{p.t('这个号码的订单')}</span></div>
      <ul className="lp-console-minilist">{orders.isPending ? <li className="lp-console-faint">{p.t('正在加载…')}</li> : orders.data?.data.length ? orders.data.data.map(order => {
        const status = saleStatus(order);
        return <li key={order.allocationId} data-clickable onClick={() => onOpenSale(order.allocationId)}><span><PlatformLogo id={order.platformId} name={order.platformName} code={codes.get(order.platformId)} /><span className="lp-console-mono">{order.orderNumber}</span></span><Pill tone={status.tone} dot={false}>{p.t(status.label)}</Pill></li>;
      }) : <li className="lp-console-faint">{p.t('还没有卖出')}</li>}</ul>
      <div className="lp-console-section-title"><span className="lp-console-kicker">{p.t('最近短信')}</span></div>
      <ul className="lp-console-minilist">{messages.isPending ? <li className="lp-console-faint">{p.t('正在加载…')}</li> : messages.data?.data.length ? messages.data.data.map(message => <li key={message.id}>
        <span style={{ display: 'grid', gap: 2 }}><span className="lp-console-faint" style={{ fontSize: 11.5 }}>{message.sender} · {ago(message.receivedAt)}</span></span>
        {message.verificationCode ? <CodePill code={message.verificationCode} /> : <span className="lp-console-faint">{p.t('无验证码')}</span>}
      </li>) : <li className="lp-console-faint">{p.t('还没有短信')}</li>}</ul>
    </div>
  </>;
}

export default function Inventory({ user, session, connection, params, onOpenSale, onRefresh }: { user: User; session: PcSession; connection: PcConnection; params: URLSearchParams; onOpenSale: (id: string) => void; onRefresh: () => Promise<boolean> }) {
  const p = useDisplayPreferences();
  const initial = params.get('state');
  const [filter, setFilter] = useState<Filter>(isFilter(initial) ? initial : '');
  const [region, setRegion] = useState('');
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<'default' | 'expiry' | 'number'>('default');
  const [selfRefreshing, setSelfRefreshing] = useState(false);
  const [selected, setSelected] = useState<string | null>(params.get('numberId'));
  const shop = useQuery({ queryKey: ['pc-shop', user.id], queryFn: async ({ signal }) => (await api.pcShop({ signal })).data, staleTime: 30_000 }, queryClient);
  const listedIds = shop.data ? new Set(shop.data.products.filter(product => product.isActive && !product.adminHold).map(product => product.platformId)) : undefined;
  const platformIndex = new Map<string, { id: string; name: string }>();
  for (const number of session.numbers) for (const platform of number.platforms) platformIndex.set(platform.id, platform);
  for (const platform of shop.data?.platforms ?? []) platformIndex.set(platform.id, platform);
  const codes = platformCodes([...platformIndex.values()]);
  const now = Date.now();
  const numbers = session.numbers;
  const soon = (number: PcNumber) => Boolean(number.resourceExpiresAt && Date.parse(number.resourceExpiresAt) > now && Date.parse(number.resourceExpiresAt) - now <= 7 * 86400000);
  const regions = [...new Set(numbers.map(number => number.regionId))].sort();
  const query = search.replace(/[\s+]/g, '');
  const filteredRows = numbers.filter(number => (!filter || (filter === 'SOON' ? soon(number) : numberState(number, now) === filter)) && (!region || number.regionId === region) && (!query || number.phoneNumber.replace(/[\s+]/g, '').includes(query)));
  const expiryAt = (number: PcNumber) => number.resourceExpiresAt ? Date.parse(number.resourceExpiresAt) : Number.POSITIVE_INFINITY;
  const rows = sort === 'expiry' ? [...filteredRows].sort((a, b) => expiryAt(a) - expiryAt(b))
    : sort === 'number' ? [...filteredRows].sort((a, b) => a.phoneNumber.replace(/[\s+]/g, '').localeCompare(b.phoneNumber.replace(/[\s+]/g, '')))
      : filteredRows;
  const totalPages = Math.max(1, Math.ceil(rows.length / PER_PAGE));
  const current = Math.min(page, totalPages);
  const visible = rows.slice((current - 1) * PER_PAGE, current * PER_PAGE);
  const detail = numbers.find(number => number.id === selected);
  const filtered = Boolean(filter || region || query);
  const chips: Array<{ value: Filter; label: string; tone?: Tone; count: number }> = [
    { value: '', label: '全部', count: numbers.length },
    ...numberStates.map(state => ({ value: state as Filter, label: numberStateLabels[state], tone: stateTones[state], count: numbers.filter(number => numberState(number, now) === state).length })).filter(chip => chip.count),
    { value: 'SOON', label: '7 天内到期', tone: 'bad', count: numbers.filter(soon).length },
  ];
  function selectNumber(id: string) {
    setSelected(id);
    if (window.matchMedia('(max-width: 860px)').matches) window.setTimeout(() => {
      document.getElementById('lp-number-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      document.getElementById('lp-number-detail-head')?.focus();
    }, 0);
  }
  function capability(number: PcNumber) { return number.capabilities.filter(item => item === 'SMS_CODE').map(item => p.t(pcCapabilityLabels[item])).join(' / ') || p.t('当前站点无可用能力'); }
  function exportRows() {
    exportCsv('agent-numbers.csv', [[p.t('号码'), p.t('国家'), p.t('号码状态'), p.t('能力'), p.t('号码到期时间')], ...rows.map(number => [number.phoneNumber, regionName(number.regionId), p.t(numberStateLabels[numberState(number, now)]), capability(number), number.resourceExpiresAt ?? p.t(LONG_TERM_LABEL)])]);
  }

  return <Page>
    <PageHead eyebrow={p.t('资源')} title={p.t('号码库存')} lead={p.t('号码来自你自己的 PC 连接。同一个号码可以按平台分别卖给不同买家。')}
      actions={<><button type="button" className="lp-console-btn" aria-busy={selfRefreshing} disabled={selfRefreshing} onClick={() => { setSelfRefreshing(true); void onRefresh().finally(() => setSelfRefreshing(false)); }}><RefreshCw size={15} aria-hidden="true" />{p.t('刷新号码')}</button><button type="button" className="lp-console-btn" disabled={!rows.length} onClick={exportRows}><Download size={15} aria-hidden="true" />{p.t('导出')}</button></>} />
    <div className="lp-console-split">
      <section className="lp-console-card">
        <div className="lp-console-toolbar">
          <div className="lp-console-chips">{chips.map(chip => <Chip key={chip.label} tone={chip.tone} count={chip.count} active={filter === chip.value} onClick={() => { setFilter(chip.value); setPage(1); }}>{p.t(chip.label)}</Chip>)}</div>
          <span className="lp-console-grow" />
          {regions.length > 1 && <select className="lp-console-select" aria-label={p.t('国家')} value={region} onChange={event => { setRegion(event.target.value); setPage(1); }}><option value="">{p.t('全部国家')}</option>{regions.map(value => <option key={value} value={value}>{regionName(value)}</option>)}</select>}
          <select className="lp-console-select" aria-label={p.t('排序')} value={sort} onChange={event => { setSort(event.target.value as typeof sort); setPage(1); }}>
            <option value="default">{p.t('默认排序')}</option>
            <option value="expiry">{p.t('按到期时间')}</option>
            <option value="number">{p.t('按号码')}</option>
          </select>
          <label className="lp-console-search-field"><Search size={15} aria-hidden="true" /><input value={search} maxLength={64} onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder={p.t('搜索号码')} aria-label={p.t('搜索号码')} /></label>
        </div>
        {visible.length ? <div className="lp-console-table-wrap"><table className="lp-console-table">
          <thead><tr><th>{p.t('号码')}</th><th className="lp-console-hide-m">{p.t('在售平台')}</th><th>{p.t('状态')}</th><th>{p.t('号码到期时间')}</th><th className="lp-console-hide-m">{p.t('能力')}</th></tr></thead>
          <tbody>{visible.map(number => { const state = numberState(number, now); return <tr key={number.id} data-clickable tabIndex={0} aria-selected={selected === number.id} onClick={() => selectNumber(number.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectNumber(number.id); } }}>
            <td><span className="lp-console-cell-main lp-console-mono">{number.phoneNumber}</span><span className="lp-console-cell-sub">{regionName(number.regionId)}</span></td>
            <td className="lp-console-hide-m"><Platforms platforms={number.platforms} listedIds={listedIds} codes={codes} /></td>
            <td><DotLabel tone={stateTones[state]}>{p.t(numberStateLabels[state])}</DotLabel></td>
            <td><ExpiryTag number={number} now={now} /></td>
            <td className="lp-console-hide-m lp-console-faint">{capability(number)}</td>
          </tr>; })}</tbody>
        </table></div> : <Empty icon={Smartphone} title={numbers.length ? '没有匹配的号码' : '还没有号码'} description={numbers.length ? '换个筛选条件，或清空搜索。' : connection.lastSyncedAt ? '当前 PC 连接还没有可同步的号码。' : 'PC 授权已建立，正在等待首次同步。'}
          action={numbers.length && filtered ? <button type="button" className="lp-console-btn" data-size="sm" onClick={() => { setFilter(''); setRegion(''); setSearch(''); setPage(1); }}>{p.t('清除筛选')}</button> : undefined} />}
        {rows.length > 0 && <Pager page={current} totalPages={totalPages} totalItems={rows.length} unit="个号码" filtered={filtered} onPage={setPage} jump />}
      </section>
      <aside id="lp-number-detail" className="lp-console-card lp-console-sticky">{detail ? <NumberDetail key={detail.id} user={user} number={detail} connection={connection} listedIds={listedIds} codes={codes} onOpenSale={onOpenSale} /> : <Empty icon={Smartphone} title="选择一个号码" description="查看号码到期时间、这个号码的订单和最近短信。" />}</aside>
    </div>
  </Page>;
}
