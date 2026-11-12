import { useEffect, useState } from 'react';
import { useIsFetching, useQuery } from '@tanstack/react-query';
import { AlertTriangle, Bell, Cable, CalendarClock, ChevronRight, LayoutDashboard, MessageSquare, Moon, ReceiptText, RefreshCw, Search, Send, Settings, ShoppingBag, Smartphone, Sun, type LucideIcon } from 'lucide-react';
import { toast, Toaster } from 'sonner';
import type { PcConnection, PcSession, User } from '../../api/contracts';
import { queryClient, workspaceApi as api } from '../../api/query-client';
import { AdminAccountMenu } from '../../admin/Presentation';
import { useDisplayPreferences } from '../../preferences/useDisplayPreferences';
import { Sidebar, SidebarProvider, SidebarTrigger, useSidebar } from '../../ui/sidebar';
import { DropdownMenuItem } from '../../ui/dropdown-menu';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '../../ui/command';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover';
import { navigate } from '../../../app/router';
import { connectionHealth, connectionHealthLabel } from '../pc/shared';
import { pcAgentPages, visibleAgentPages, type PcAgentPage } from '../navigation';
import { alertMeta, alertUnits, badAlertKinds } from './diagnosis';
import { alertIcons } from './icons';
import { formatDateTime, useAgo } from './primitives';
import { matchNumbers, phoneKey } from './NumberPicker';
import Overview from './pages/Overview';
import Sales from './pages/Sales';
import Deliveries from './pages/Deliveries';
import Inventory from './pages/Inventory';
import Shop from './pages/Shop';
import Messages from './pages/Messages';
import Connection from './pages/Connection';
import SettingsPage from './pages/Settings';
import SaleSheet from './SaleSheet';
import '../pc.css';
import './console.css';
import { markUrl } from '../../../ownline/brand';

const pageIcons: Record<PcAgentPage, LucideIcon> = {
  overview: LayoutDashboard, sales: ReceiptText, deliveries: Send, inventory: Smartphone,
  pricing: ShoppingBag, messages: MessageSquare, connection: Cable, settings: Settings,
};
const bottomPages: PcAgentPage[] = ['inventory', 'messages', 'connection', 'settings'];
const shortTitles: Partial<Record<PcAgentPage, string>> = { sales: '订单', deliveries: '投递', pricing: '店铺', messages: '短信' };
const pathOf = (address: string) => address.split(/[?#]/)[0].replace(/\/$/, '') || '/agent';

function ConsoleSidebar({ page, badge, user, connection }: { page: PcAgentPage; badge: number; user: User; connection: PcConnection }) {
  const p = useDisplayPreferences();
  const ago = useAgo();
  const { setOpenMobile } = useSidebar();
  const health = connectionHealth(connection);
  const healthTone = health === 'OK' ? undefined : health === 'PAUSED' || health === 'STALE' ? 'warn' : 'bad';
  return <Sidebar theme={p.theme} className="lp-console lp-console-sidebar">
    <a className="lp-console-brand" href="/agent" aria-label={p.t('OwnLine 代理工作台')}><span className="lp-console-brand-word"><img src={markUrl} alt="" aria-hidden="true" width={18} height={18} style={{ verticalAlign: '-3px', marginRight: 6, borderRadius: 4 }} />Own<em>Line</em></span><small>AGENT</small></a>
    <nav className="lp-console-nav" aria-label={p.t('代理导航')}>{(['经营', '资源', '工具'] as const).filter(group => visibleAgentPages.some(item => item.group === group)).map(group => <div key={group}>
      <div className="lp-console-nav-label">{p.t(group)}</div>
      <ul>{visibleAgentPages.filter(item => item.group === group).map(item => {
        const Icon = pageIcons[item.id];
        return <li key={item.id}><a href={item.path} aria-current={item.id === page ? 'page' : undefined} title={p.t(item.title)} onClick={() => setOpenMobile(false)}>
          <Icon size={17} aria-hidden="true" /><span>{p.t(item.title)}</span>{item.id === 'overview' && badge > 0 && <span className="lp-console-nav-badge">{p.n(badge)}</span>}
        </a></li>;
      })}</ul>
    </div>)}</nav>
    <div className="lp-console-sidebar-status">
      <strong><i className="lp-console-dot" data-tone={healthTone} aria-hidden="true" />{p.t(connectionHealthLabel(connection, health))}</strong>
      <span title={formatDateTime(connection.lastSyncedAt)}>{p.t('最近同步')} · {ago(connection.lastSyncedAt)}</span>
      <div className="lp-console-who"><span className="lp-console-avatar" aria-hidden="true">{user.displayName.slice(0, 1).toUpperCase()}</span><div style={{ minWidth: 0 }}><b>{user.displayName}</b><small>PINCLODE · {connection.externalAccountId}</small></div></div>
    </div>
  </Sidebar>;
}

export default function ConsoleShell({ user, session, connection, address, onLogout, onRefresh, loggingOut }: {
  user: User; session: PcSession; connection: PcConnection; address: string; onLogout: () => void; onRefresh: () => Promise<boolean>; loggingOut: boolean;
}) {
  const p = useDisplayPreferences();
  const path = pathOf(address);
  const page = visibleAgentPages.find(item => item.path === path) ?? visibleAgentPages[0]!;
  const params = new URLSearchParams(address.split('?')[1] ?? '');
  const [saleId, setSaleId] = useState<string | null>(() => params.get('id'));
  const [palette, setPalette] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [stale, setStale] = useState('');
  const [search, setSearch] = useState('');
  const [scrolled, setScrolled] = useState(false);
  const overview = useQuery({ queryKey: ['pc-shop-overview', user.id], queryFn: async ({ signal }) => (await api.pcShopOverview({ signal })).data, refetchInterval: 30_000 }, queryClient);
  const term = search.trim();
  const recent = useQuery({ queryKey: ['pc-shop-sales', user.id, { pageSize: 3 }], queryFn: ({ signal }) => api.pcShopSales({ pageSize: 3 }, { signal }), staleTime: 30_000, enabled: palette }, queryClient);
  const results = useQuery({ queryKey: ['pc-shop-sales', user.id, { q: term, pageSize: 6 }], queryFn: ({ signal }) => api.pcShopSales({ q: term, pageSize: 6 }, { signal }), enabled: palette && term.length > 0, staleTime: 5_000 }, queryClient);
  const fetching = useIsFetching({ predicate: query => query.queryKey[1] === user.id }, queryClient) > 0;
  // Same rules as the number picker: symbols ignored, match anywhere, numbers ending with the query first.
  const numberTotal = phoneKey(term).length >= 3 ? matchNumbers(session.numbers, term).length : 0;
  const numberHits = numberTotal ? matchNumbers(session.numbers, term).slice(0, 5) : [];
  const pageTerm = term.toLowerCase();
  const pageHits = visibleAgentPages.filter(item => !pageTerm || p.t(item.title).toLowerCase().includes(pageTerm) || item.title.includes(term));
  const bad = overview.data?.alerts.filter(alert => badAlertKinds.includes(alert.kind)).reduce((sum, alert) => sum + alert.count, 0) ?? 0;
  const endingSoon = overview.data?.endingSoon ?? 0;
  // Impact-blocking alerts first; the bell lists the same items the overview card shows.
  const alertList = [...(overview.data?.alerts ?? [])].sort((a, b) => Number(badAlertKinds.includes(b.kind)) - Number(badAlertKinds.includes(a.kind)));

  useEffect(() => { setSaleId(new URLSearchParams(address.split('?')[1] ?? '').get('id')); }, [address]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setPalette(open => !open); }
      else if (event.key === '/' && !typing) { event.preventDefault(); setPalette(true); }
    };
    const onScroll = () => setScrolled(window.scrollY > 4);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('scroll', onScroll); };
  }, []);

  function openSale(id: string) {
    setSaleId(id);
    if (page.id === 'sales') navigate(`/agent/sales?id=${encodeURIComponent(id)}`, true);
  }
  function closeSale() {
    const id = saleId;
    setSaleId(null);
    if (page.id === 'sales' && params.get('id')) navigate('/agent/sales', true);
    if (id) window.setTimeout(() => document.querySelector<HTMLElement>(`[data-allocation="${id}"]`)?.focus(), 0);
  }
  function go(href: string) { setPalette(false); setSearch(''); navigate(href); }
  async function refreshAll() {
    const ok = await onRefresh();
    setStale(ok ? '' : p.t('刷新失败，数据可能不是最新。'));
    if (!ok) toast.error(p.t('刷新失败，数据可能不是最新'));
  }

  const content = page.id === 'overview' ? <Overview user={user} session={session} connection={connection} onOpenSale={openSale} onSearch={() => setPalette(true)} />
    : page.id === 'sales' ? <Sales user={user} params={params} onOpenSale={openSale} />
      : page.id === 'deliveries' ? <Deliveries user={user} params={params} onOpenSale={openSale} />
        : page.id === 'inventory' ? <Inventory key={params.get('numberId') ?? ''} user={user} session={session} connection={connection} params={params} onOpenSale={openSale} onRefresh={onRefresh} />
          : page.id === 'pricing' ? <Shop user={user} />
            : page.id === 'messages' ? <Messages user={user} session={session} connection={connection} numberId={params.get('numberId') ?? ''} />
              : page.id === 'connection' ? <Connection user={user} session={session} connection={connection} />
                : <SettingsPage user={user} connection={connection} />;

  return <SidebarProvider className={`lp-console lp-console-shell${p.theme === 'dark' ? ' lp-console-dark' : ''}`} data-theme={p.theme}>
    <a className="lp-console-skip" href="#lp-console-content">{p.t('跳到正文')}</a>
    <ConsoleSidebar page={page.id} badge={bad} user={user} connection={connection} />
    <div className="lp-console-main">
      <header className="lp-console-topbar" data-scrolled={scrolled || undefined}>
        <SidebarTrigger className="lp-console-icon-btn" aria-label={p.t('展开 / 收起导航')} />
        <nav className="lp-console-breadcrumb" aria-label={p.t('面包屑')}><span>{p.t('代理工作台')}</span><ChevronRight size={13} aria-hidden="true" /><strong>{p.t(page.title)}</strong></nav>
        <button type="button" className="lp-console-search" onClick={() => setPalette(true)} aria-label={p.t('搜索订单号或号码')}><Search size={15} aria-hidden="true" /><span>{p.t('搜索订单号、号码…')}</span><kbd>Ctrl K</kbd></button>
        <Popover open={alertsOpen} onOpenChange={setAlertsOpen}>
          <PopoverTrigger asChild>
            <button type="button" className="lp-console-icon-btn" aria-label={bad ? p.t('{count} 个问题影响收码', { count: bad }) : p.t('待处理问题')} aria-haspopup="dialog"><Bell size={16} aria-hidden="true" />{bad > 0 && <i aria-hidden="true" />}</button>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={8} className={`lp-console lp-console-alerts-pop${p.theme === 'dark' ? ' lp-console-dark' : ''}`} data-theme={p.theme}>
            <div className="lp-console-alerts-pop-head"><b>{p.t('待处理')}</b><span>{p.t('点击直达相关订单或记录')}</span></div>
            {alertList.length || endingSoon ? <div className="lp-console-alerts-pop-list">
              {alertList.slice(0, 6).map(alert => {
                const meta = alertMeta[alert.kind]; const Icon = alertIcons[alert.kind];
                return <a key={alert.kind} className="lp-console-alert-pop" href={meta.href} onClick={() => setAlertsOpen(false)}>
                  <span className="lp-console-alert-icon" data-tone={meta.tone}><Icon size={16} aria-hidden="true" /></span>
                  <span><b>{p.t(meta.title)}</b><small>{p.n(alert.count)} {p.t(alertUnits[alert.kind])}</small></span>
                </a>;
              })}
              {endingSoon > 0 && <a className="lp-console-alert-pop" href="/agent/sales?status=ACTIVE" onClick={() => setAlertsOpen(false)}>
                <span className="lp-console-alert-icon" data-tone="warn"><CalendarClock size={16} aria-hidden="true" /></span>
                <span><b>{p.t('{count} 个服务 3 天内结束', { count: p.n(endingSoon) })}</b><small>{p.n(endingSoon)} {p.t('笔服务')}</small></span>
              </a>}
            </div> : <div className="lp-console-alerts-pop-empty">{p.t('没有待处理问题')}</div>}
            <a className="lp-console-alerts-pop-all" href="/agent#lp-console-alerts" onClick={() => setAlertsOpen(false)}>{p.t('查看全部待处理')}<ChevronRight size={14} aria-hidden="true" /></a>
          </PopoverContent>
        </Popover>
        <button type="button" className="lp-console-icon-btn" aria-label={p.t('刷新数据')} aria-busy={fetching} onClick={() => void refreshAll()}><RefreshCw size={16} aria-hidden="true" /></button>
        <button type="button" className="lp-console-icon-btn" aria-label={p.t('切换深浅色')} onClick={p.toggleTheme}>{p.theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}</button>
        <AdminAccountMenu user={user} logout={onLogout} busy={loggingOut} roleLabel="PinClode 代理"
          detail={p.t('PinClode 代理 #{value1}', { value1: connection.externalAccountId })}>
          <DropdownMenuItem asChild><a href="/agent/settings"><Settings size={16} />{p.t('代理设置')}</a></DropdownMenuItem>
          <DropdownMenuItem asChild><a href="/" target="_blank" rel="noopener noreferrer"><ShoppingBag size={16} />{p.t('在前台查看店铺')}</a></DropdownMenuItem>
        </AdminAccountMenu>
      </header>
      {stale && <div className="lp-console-banner" data-tone="warn" role="alert" style={{ margin: '12px clamp(18px, 3vw, 40px) 0' }}><AlertTriangle size={17} aria-hidden="true" /><span>{stale}</span><button type="button" className="lp-console-btn" data-size="sm" onClick={() => void refreshAll()}>{p.t('重试')}</button></div>}
      <main id="lp-console-content" tabIndex={-1} className="lp-console-content" key={page.id}>{content}</main>
      <nav className="lp-console-bottomnav" aria-label={p.t('代理快捷导航')}>{bottomPages.map(id => {
        const item = pcAgentPages.find(value => value.id === id)!; const Icon = pageIcons[id];
        return <a key={id} href={item.path} aria-current={page.id === id ? 'page' : undefined}><Icon size={20} aria-hidden="true" /><span>{p.t(shortTitles[id] ?? item.title)}</span>{id === 'overview' && bad > 0 && <span className="lp-console-nav-badge">{p.n(bad)}</span>}</a>;
      })}</nav>
    </div>
    {saleId && <SaleSheet key={saleId} user={user} id={saleId} onClose={closeSale} />}
    <Dialog open={palette} onOpenChange={open => { setPalette(open); if (!open) setSearch(''); }}>
      <DialogContent className={`lp-console lp-console-command${p.theme === 'dark' ? ' lp-console-dark' : ''}`} data-theme={p.theme}>
        <DialogTitle className="sr-only">{p.t('搜索订单或页面')}</DialogTitle>
        <DialogDescription className="sr-only">{p.t('输入订单号、号码，或跳转页面')}</DialogDescription>
        <Command shouldFilter={false} label={p.t('搜索订单或页面')}>
          <CommandInput value={search} onValueChange={setSearch} placeholder={p.t('输入订单号、号码，或页面名称…')} />
          <CommandList>
            <CommandEmpty>{results.isFetching ? p.t('正在查找…') : p.t('没有找到。订单号可输入前 4 位以上；号码可输入后几位。')}</CommandEmpty>
            {term ? <>
              {(results.data?.data.length ?? 0) > 0 && <CommandGroup heading={p.t('订单')}>{results.data!.data.map(order => <CommandItem key={order.allocationId} value={`order ${order.allocationId}`} onSelect={() => { setPalette(false); setSearch(''); openSale(order.allocationId); }}>
                <ReceiptText size={15} aria-hidden="true" /><span className="lp-console-mono">{order.orderNumber}</span><span className="lp-console-sub">{order.platformName} · {order.phoneNumber}</span>
              </CommandItem>)}</CommandGroup>}
              {numberHits.length > 0 && <CommandGroup heading={`${p.t('号码')} · ${p.n(numberTotal)}`}>{numberHits.map(number => <CommandItem key={number.id} value={`number ${number.id}`} onSelect={() => go(`/agent/inventory?numberId=${encodeURIComponent(number.id)}`)}>
                <Smartphone size={15} aria-hidden="true" /><span className="lp-console-mono">{number.phoneNumber}</span><span className="lp-console-sub">{p.t('号码库存')}</span>
              </CommandItem>)}
                {numberTotal > numberHits.length && <CommandItem value="number-all" onSelect={() => go(`/agent/inventory?q=${encodeURIComponent(term)}`)}>
                  <Search size={15} aria-hidden="true" /><span>{p.t('查看全部 {count} 个号码', { count: p.n(numberTotal) })}</span>
                </CommandItem>}
              </CommandGroup>}
            </> : (recent.data?.data.length ?? 0) > 0 && <CommandGroup heading={p.t('最近订单')}>{recent.data!.data.map(order => <CommandItem key={order.allocationId} value={`recent ${order.allocationId}`} onSelect={() => { setPalette(false); openSale(order.allocationId); }}>
              <ReceiptText size={15} aria-hidden="true" /><span className="lp-console-mono">{order.orderNumber}</span><span className="lp-console-sub">{order.platformName} · {order.phoneNumber}</span>
            </CommandItem>)}</CommandGroup>}
            {pageHits.length > 0 && <><CommandSeparator /><CommandGroup heading={p.t('页面')}>{pageHits.map(item => { const Icon = pageIcons[item.id]; return <CommandItem key={item.id} value={`page ${item.id}`} onSelect={() => go(item.path)}><Icon size={15} aria-hidden="true" /><span>{p.t(item.title)}</span></CommandItem>; })}</CommandGroup></>}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
    <Toaster theme={p.theme === 'dark' ? 'dark' : 'light'} position="bottom-center" />
  </SidebarProvider>;
}
