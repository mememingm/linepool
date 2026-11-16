import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Bell, ChevronRight, CornerDownLeft, LogOut, Menu, RefreshCw, Search, X, type LucideIcon } from 'lucide-react';
import { Brand, ConsoleBrandContext, LangToggle, ThemeToggle, go } from '../ui';
import { Seal } from '../ink';
import { AlertList, type AlertItem } from './kit';
import './console.css';
import { L } from '../i18n';

export type NavItem = { path: string; label: string; icon: LucideIcon; badge?: number; desc?: string };
export type NavGroup = { label: string; items: NavItem[] };
export type PaletteHit = { key: string; label: string; sub?: string; href: string; icon: LucideIcon };

/**
 * Workbench frame shared by the agent and admin consoles: ink sidebar with grouped navigation and a status block,
 * a top bar with breadcrumb, Ctrl+K command palette, alert bell and refresh.
 */
export function ConsoleShell({ area, brandHref, brand, groups, current, alerts, status, user, onLogout, onRefresh, search, children }: {
  area: string; brandHref: string; brand?: { name: string; logoUrl: string | null } | null; groups: NavGroup[]; current: string; alerts: AlertItem[]; status?: ReactNode;
  user: { name: string; sub: string }; onLogout: () => void; onRefresh?: () => void; search?: (term: string) => PaletteHit[]; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const [bell, setBell] = useState(false);
  const [spin, setSpin] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const page = groups.flatMap(g => g.items).find(item => item.path === current);
  const urgent = alerts.filter(a => a.tone === 'bad').reduce((s, a) => s + (a.count ?? 1), 0);
  useEffect(() => setOpen(false), [current]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setPalette(v => !v); }
      else if (event.key === '/' && !typing) { event.preventDefault(); setPalette(true); }
      else if (event.key === 'Escape') { setBell(false); }
    };
    const onScroll = () => setScrolled(window.scrollY > 4);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('scroll', onScroll); };
  }, []);
  const refresh = () => { if (!onRefresh) return; setSpin(true); onRefresh(); window.setTimeout(() => setSpin(false), 800); };

  return <ConsoleBrandContext.Provider value={brand === null ? L('号码服务', 'Number service') : brand?.name}><div className="ol-app oc-shell">
    <a className="oc-skip" href="#oc-content">{L('跳到正文', 'Skip to content')}</a>
    <aside className={`oc-side${open ? ' is-open' : ''}`} aria-label={L(`${area}导航`, `${area} navigation`)}>
      <div className="oc-side-brand">{brand === undefined ? <Brand href={brandHref} /> : brand === null ? <span className="ol-brand" aria-hidden="true" /> : <a href={brandHref} className="ol-brand" aria-label={brand.name}>
        {brand.logoUrl ? <img src={brand.logoUrl} alt="" style={{ width: 40, height: 40, objectFit: 'contain', borderRadius: 6 }} /> : <Seal chars={brand.name.slice(0, 2)} size={40} />}
        <span className="ol-brand-word"><b>{brand.name}</b></span></a>}<span className="oc-side-area">{area}</span></div>
      <nav className="oc-nav">{groups.map(group => <div key={group.label}>
        <p>{group.label}</p>
        <ul>{group.items.map(item => { const Icon = item.icon; return <li key={item.path}>
          <a href={item.path} aria-current={item.path === current ? 'page' : undefined} title={item.desc}>
            <Icon size={17} aria-hidden="true" /><span>{item.label}</span>{item.badge ? <b className="oc-nav-badge">{item.badge}</b> : null}
          </a></li>; })}</ul>
      </div>)}</nav>
      <div className="oc-side-foot">
        {status}
        <div className="oc-who"><span className="oc-avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span>
          <div><b>{user.name}</b><small>{user.sub}</small></div>
          <button type="button" className="oc-icon oc-icon-light" onClick={onLogout} aria-label={L('退出登录', 'Sign out')} title={L('退出', 'Sign out')}><LogOut size={15} /></button>
        </div>
      </div>
    </aside>
    {open && <div className="oc-scrim" onClick={() => setOpen(false)} aria-hidden="true" />}
    <div className="oc-main">
      <header className="oc-top" data-scrolled={scrolled || undefined}>
        <button type="button" className="oc-icon oc-menu" aria-label={L('打开导航', 'Open navigation')} aria-expanded={open} onClick={() => setOpen(v => !v)}><Menu size={17} /></button>
        <nav className="oc-crumb" aria-label={L('面包屑', 'Breadcrumb')}><span>{area}</span><ChevronRight size={13} aria-hidden="true" /><strong>{page?.label ?? L('页面', 'Page')}</strong></nav>
        <button type="button" className="oc-search-btn" onClick={() => setPalette(true)} aria-label={L('搜索页面和号码', 'Search pages and numbers')}><Search size={15} aria-hidden="true" /><span>{L('搜索页面、号码…', 'Search pages, numbers…')}</span><kbd>Ctrl K</kbd></button>
        <span className="oc-grow" />
        {onRefresh && <button type="button" className="oc-icon" data-spin={spin || undefined} onClick={refresh} aria-label={L('刷新数据', 'Refresh data')} title={L('刷新', 'Refresh')}><RefreshCw size={16} /></button>}
        <div className="oc-bell-wrap">
          <button type="button" className="oc-icon" aria-haspopup="dialog" aria-expanded={bell} onClick={() => setBell(v => !v)} aria-label={urgent ? L(`${urgent} 个紧急问题`, `${urgent} urgent issues`) : L('待处理', 'To do')}>
            <Bell size={16} />{alerts.length > 0 && <i className="oc-bell-dot" data-tone={urgent ? 'bad' : 'warn'} aria-hidden="true" />}
          </button>
          {bell && <><div className="oc-pop-scrim" onClick={() => setBell(false)} aria-hidden="true" /><div className="oc-pop" role="dialog" aria-label={L('待处理', 'To do')}>
            <div className="oc-pop-head"><b>{L('待处理', 'To do')}</b><span>{L('点击直达相关页面', 'Click to jump to the page')}</span></div>
            <div onClick={() => setBell(false)}><AlertList items={alerts.slice(0, 6)} empty={<span>{L('没有需要处理的事情', 'Nothing needs your attention')}</span>} /></div>
          </div></>}
        </div>
        <LangToggle />
        <ThemeToggle />
      </header>
      <div id="oc-content" className="oc-content" key={current}>{children}</div>
    </div>
    {palette && <Palette groups={groups} search={search} onClose={() => setPalette(false)} />}
  </div></ConsoleBrandContext.Provider>;
}

function Palette({ groups, search, onClose }: { groups: NavGroup[]; search?: (term: string) => PaletteHit[]; onClose: () => void }) {
  const [term, setTerm] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const t = term.trim().toLowerCase();
  const pages: PaletteHit[] = groups.flatMap(g => g.items).filter(item => !t || item.label.toLowerCase().includes(t) || item.path.includes(t))
    .map(item => ({ key: item.path, label: item.label, sub: item.desc, href: item.path, icon: item.icon }));
  const hits = useMemo(() => (t && search ? search(t) : []), [t, search]);
  const all = [...hits, ...pages];
  useEffect(() => setIndex(0), [term]);
  const open = (hit: PaletteHit | undefined) => { if (!hit) return; onClose(); go(hit.href); };
  return <div className="oc-palette-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="oc-palette" role="dialog" aria-modal="true" aria-label={L('搜索', 'Search')}>
      <div className="oc-palette-input"><Search size={17} aria-hidden="true" />
        <input ref={input} value={term} onChange={event => setTerm(event.target.value)} placeholder={L('输入页面名称或号码片段…', 'Type a page name or part of a number…')} aria-label={L('搜索', 'Search')}
          onKeyDown={event => {
            if (event.key === 'ArrowDown') { event.preventDefault(); setIndex(i => Math.min(all.length - 1, i + 1)); }
            if (event.key === 'ArrowUp') { event.preventDefault(); setIndex(i => Math.max(0, i - 1)); }
            if (event.key === 'Enter') { event.preventDefault(); open(all[index]); }
            if (event.key === 'Escape') onClose();
          }} />
        <button type="button" className="oc-icon" onClick={onClose} aria-label={L('关闭', 'Close')}><X size={15} /></button></div>
      <div className="oc-palette-list" role="listbox">
        {hits.length > 0 && <p>{L('号码与记录', 'Numbers & records')}</p>}
        {all.map((hit, i) => { const Icon = hit.icon; return <Fragment key={hit.key}>
          {i === hits.length && <p>{L('页面', 'Page')}</p>}
          <button type="button" role="option" aria-selected={i === index} onMouseEnter={() => setIndex(i)} onClick={() => open(hit)}>
            <Icon size={16} aria-hidden="true" /><span><b>{hit.label}</b>{hit.sub && <small>{hit.sub}</small>}</span>{i === index && <CornerDownLeft size={14} aria-hidden="true" />}
          </button></Fragment>; })}
        {!all.length && <div className="oc-palette-empty">{L('没有匹配的结果', 'No matches')}</div>}
      </div>
      <div className="oc-palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> {L('选择', 'select')}</span><span><kbd>Enter</kbd> {L('打开', 'open')}</span><span><kbd>Esc</kbd> {L('关闭', 'Close')}</span></div>
    </div>
  </div>;
}

/** Full-screen loading state shown while the session is resolved. */
export function ConsoleLoading({ label = L('正在进入工作台', 'Opening your console') }: { label?: string }) {
  return <div className="ol-app oc-shell" style={{ display: 'block' }}><div className="oc-loading" role="status" aria-live="polite"><Seal chars="专属" size={64} /><span>{label}</span></div></div>;
}
