import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, NavLink, useLocation, useNavigate } from 'react-router-dom';
import type { StorefrontLease as OwnlineLease } from '@westripa/storefront-sdk';
import { api, errorText } from '../../lib/api';
import { L } from '../../lib/i18n';
import { phoneText, tailDigits, usd } from '../../lib/format';
import { loginHref, useSession } from '../../lib/session';
import { LogoMark } from '../../design/Logo';
import { pulse } from '../../design/flow';
import { QuotaTicks } from '../../design/QuotaTicks';
import { Notice, SelectField } from '../../design/primitives';
import { Badge, Drawer, SkeletonRows, useToast } from '../../design/feedback';
import {
  IconApi, IconChat, IconCode, IconCoins, IconContacts, IconForward, IconGear, IconGift, IconLogout, IconMenu, IconOverview,
  IconPhone, IconReceipt, IconSearch, IconShop, IconTeam,
} from '../../design/icons';
import { CommandPalette } from './CommandPalette';
import { leaseAlerts, useCodeNotifications, useInbox, useLeases } from './data';

export { useLeases } from './data';

type Props = {
  children: (leases: OwnlineLease[]) => ReactNode;
  /** Lease shown in the line switcher; switching calls `lineHref`. */
  leaseId?: string | null;
  lineHref?: (leaseId: string) => string;
  /** Full-height app layout (conversation) instead of a scrolling page. */
  fill?: boolean;
};

type NavItem = { to: string; label: string; icon: ComponentType<{ size?: number }>; badge?: number; end?: boolean; soon?: boolean; match?: RegExp };

export function ConsoleShell({ children, leaseId, lineHref, fill }: Props) {
  const { session } = useSession();
  const leases = useLeases();
  const navigate = useNavigate();
  const location = useLocation();
  const client = useQueryClient();
  const toast = useToast();
  const [menu, setMenu] = useState(false);
  const [palette, setPalette] = useState(false);
  const list = leases.data ?? [];
  const inbox = useInbox(leases.data);
  const alerts = useMemo(() => leaseAlerts(list), [list]);

  useCodeNotifications(inbox.messages, message => {
    toast(message.code ? L(`新验证码 ${message.code} · 尾号 ${tailDigits(message.line)}`, `New code ${message.code} · ending ${tailDigits(message.line)}`)
      : L(`新短信 · 尾号 ${tailDigits(message.line)}`, `New message · ending ${tailDigits(message.line)}`), 'signal');
    pulse({ x: window.innerWidth / 2, y: window.innerHeight - 40, strength: 1.4 });
    client.invalidateQueries({ queryKey: ['leases'] });
  });

  useEffect(() => { setMenu(false); }, [location.pathname]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setPalette(open => !open); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (session.status === 'loading') return <div style={{ padding: 40 }}><SkeletonRows rows={3} /></div>;
  if (session.status === 'anonymous') return <Navigate to={loginHref()} replace />;
  if (session.status === 'error') return <div style={{ padding: 40 }}><Notice role="alert">{errorText(session.error)}</Notice></div>;
  if (session.user.authKind === 'PINCLODE') return <Navigate to="/agent" replace />;

  const current = list.find(lease => lease.id === leaseId)
    ?? (lineHref ? list.find(lease => lease.status !== 'RELEASED') ?? null : null);
  const unread = list.reduce((sum, lease) => sum + lease.unread, 0);
  const urgent = alerts.filter(alert => alert.tone !== 'info').length;
  const firstLive = list.find(lease => lease.status !== 'RELEASED');

  const groups: { label: string; items: NavItem[] }[] = [
    { label: L('工作台', 'Workspace'), items: [
      { to: '/app', label: L('总览', 'Overview'), icon: IconOverview, badge: urgent || undefined, end: true },
      { to: firstLive ? `/app/n/${firstLive.id}` : '/app/inbox', label: L('对话', 'Messages'), icon: IconChat, badge: unread || undefined, match: /^\/app\/(n\/|inbox)/ },
      { to: '/app/codes', label: L('验证码', 'Codes'), icon: IconCode },
      { to: '/app/numbers', label: L('我的号码', 'Numbers'), icon: IconPhone },
    ] },
    { label: L('工具', 'Tools'), items: [
      { to: '/app/forwarding', label: L('验证码转发', 'Forwarding'), icon: IconForward },
      { to: '/app/contacts', label: L('通讯录', 'Contacts'), icon: IconContacts, soon: true },
    ] },
    { label: L('账户', 'Account'), items: [
      { to: '/app/orders', label: L('订单', 'Orders'), icon: IconReceipt },
      { to: '/app/points', label: L('余额', 'Balance'), icon: IconCoins },
      { to: '/app/account', label: L('设置', 'Settings'), icon: IconGear },
    ] },
    { label: L('更多', 'More'), items: [
      { to: '/app/invite', label: L('邀请好友', 'Invite'), icon: IconGift },
      { to: '/app/team', label: L('团队版', 'Teams'), icon: IconTeam, soon: true },
      { to: '/app/api', label: L('API 接入', 'API'), icon: IconApi },
    ] },
  ];

  async function signOut() {
    try { await api.logout(); } catch { /* already signed out */ }
    client.clear();
    window.location.assign('/');
  }

  const nav = (
    <nav className="dx-side__nav" aria-label={L('工作台导航', 'Workspace')}>
      {groups.map(group => (
        <div key={group.label} className="dx-side__group">
          <span className="dx-label dx-side__grouplabel">{group.label}</span>
          {group.items.map(item => (
            <NavLink key={item.label} to={item.to} end={item.end}
              className={({ isActive }) => ((isActive || item.match?.test(location.pathname)) ? 'dx-side__link active' : 'dx-side__link')}>
              <item.icon size={18} />
              <span className="dx-side__text">{item.label}</span>
              {item.badge ? <Badge>{item.badge > 99 ? '99+' : item.badge}</Badge> : null}
              {item.soon ? <span className="dx-side__soon">{L('预告', 'Soon')}</span> : null}
            </NavLink>
          ))}
        </div>
      ))}
      <Link to="/buy" className="dx-btn dx-btn--primary dx-side__cta"><IconShop size={18} />{L('租新号码', 'Get a number')}</Link>
    </nav>
  );

  const account = (
    <div className="dx-side__account">
      <Link to="/app/points" className="dx-side__points">
        <span className="dx-label">{L('余额', 'Balance')}</span>
        <span className="dx-side__balance">{usd(session.user.pointsBalance)}</span>
      </Link>
      <div className="dx-side__me">
        <span style={{ minWidth: 0 }}>
          <span className="dx-side__name">{session.user.displayName}</span>
          <span className="dx-side__email">{session.user.email}</span>
        </span>
        <button type="button" className="dx-icon-btn" onClick={signOut} aria-label={L('退出登录', 'Sign out')} title={L('退出登录', 'Sign out')}><IconLogout size={18} /></button>
      </div>
    </div>
  );

  return (
    <div className={fill ? 'dx-app dx-app--fill' : 'dx-app'}>
      <aside className="dx-side" aria-label={L('侧栏', 'Sidebar')}>
        <div className="dx-side__top">
          <Link to="/" className="dx-logo" aria-label={L('Duplex 首页', 'Duplex home')}><LogoMark size={24} /><span className="dx-logo__word" style={{ fontSize: 20 }}>DUPLEX</span></Link>
          <button type="button" className="dx-side__search" onClick={() => setPalette(true)}>
            <IconSearch size={16} /><span>{L('搜索', 'Search')}</span><span className="dx-kbd">Ctrl K</span>
          </button>
        </div>
        {nav}
        {account}
      </aside>

      <div className="dx-app__main">
        <header className="dx-mobilebar">
          <button type="button" className="dx-icon-btn" onClick={() => setMenu(true)} aria-label={L('打开菜单', 'Open menu')} aria-expanded={menu}><IconMenu /></button>
          <Link to="/app" className="dx-logo" aria-label={L('总览', 'Overview')}><LogoMark size={22} /></Link>
          <button type="button" className="dx-icon-btn" onClick={() => setPalette(true)} aria-label={L('搜索', 'Search')}><IconSearch /></button>
        </header>

        {current && lineHref ? (
          <div className="dx-linebar">
            <div className="dx-linebar__select">
              <SelectField label={L('当前线路', 'Line')} hideLabel value={current.id} onChange={event => navigate(lineHref(event.target.value))}>
                {list.filter(lease => lease.status !== 'RELEASED').map(lease => (
                  <option key={lease.id} value={lease.id}>{phoneText(lease.number).replace('+1 ', '')}{lease.unread ? ` · ${lease.unread}` : ''}</option>
                ))}
              </SelectField>
            </div>
            <div className="dx-linebar__quota"><QuotaTicks quota={current.quota} /></div>
            <Link to={`/app/numbers/${current.id}`} className="dx-btn dx-btn--ghost">{L('号码详情', 'Details')}</Link>
          </div>
        ) : null}

        <div className="dx-app__content">
          {leases.isPending ? <div className="dx-page"><SkeletonRows rows={4} height={72} /></div> : null}
          {leases.isError ? <div className="dx-page"><Notice role="alert">{errorText(leases.error)}</Notice></div> : null}
          {leases.isSuccess ? children(list) : null}
        </div>

        <nav className="dx-tabbar" aria-label={L('快捷导航', 'Quick navigation')}>
          <NavLink to="/app" end><IconOverview size={20} /><span>{L('总览', 'Home')}</span>{urgent ? <i aria-hidden="true" /> : null}</NavLink>
          <NavLink to={firstLive ? `/app/n/${firstLive.id}` : '/app/inbox'} className={() => (/^\/app\/(n\/|inbox)/.test(location.pathname) ? 'active' : '')}><IconChat size={20} /><span>{L('对话', 'Chats')}</span>{unread ? <i aria-hidden="true" /> : null}</NavLink>
          <NavLink to="/app/codes"><IconCode size={20} /><span>{L('验证码', 'Codes')}</span></NavLink>
          <NavLink to="/app/numbers"><IconPhone size={20} /><span>{L('号码', 'Numbers')}</span></NavLink>
          <button type="button" onClick={() => setMenu(true)}><IconMenu size={20} /><span>{L('更多', 'More')}</span></button>
        </nav>
      </div>

      <Drawer open={menu} onClose={() => setMenu(false)} label={L('菜单', 'Menu')}>
        <div className="dx-side dx-side--drawer">
          <div className="dx-side__top"><span className="dx-logo"><LogoMark size={22} /><span className="dx-logo__word" style={{ fontSize: 18 }}>DUPLEX</span></span></div>
          {nav}
          {account}
        </div>
      </Drawer>
      <CommandPalette open={palette} onClose={() => setPalette(false)} leases={list} messages={inbox.messages} />
    </div>
  );
}
