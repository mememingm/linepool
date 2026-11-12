import { useEffect, useState, type ReactNode } from 'react';
import { Brand, ErrorBox, Loading, ThemeToggle, go } from '../ui';
import { loginHref, logout, useSession } from '../session';
import { NumbersPage, NumberDetailPage } from './Numbers';
import { OrdersPage, PointsPage, AccountPage } from './Records';

const NAV = [
  { href: '/app', label: '我的号码' },
  { href: '/app/orders', label: '订单' },
  { href: '/app/points', label: '积分' },
  { href: '/app/account', label: '账号设置' },
];

/** /app, /app/numbers/:leaseId, /app/orders, /app/points, /app/account */
export default function BuyerShell({ path }: { path: string }) {
  const { session, refresh } = useSession();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (session.status === 'anonymous') go(loginHref(), true);
    if (session.status === 'user' && session.user.authKind === 'PINCLODE' && session.user.role !== 'ADMIN') go('/agent', true);
  }, [session]);
  useEffect(() => setOpen(false), [path]);
  if (session.status === 'loading' || session.status === 'anonymous') return <div className="ol-app"><Loading /></div>;
  if (session.status === 'error') return <div className="ol-app"><main className="ol-main"><ErrorBox error={session.error} onRetry={refresh} /></main></div>;
  const user = session.user;
  const segments = path.split('/').filter(Boolean);
  let page: ReactNode;
  if (segments.length === 1) page = <NumbersPage />;
  else if (segments[1] === 'numbers' && segments[2]) page = <NumberDetailPage leaseId={segments[2]} balance={user.pointsBalance} onPointsChanged={refresh} />;
  else if (segments[1] === 'orders') page = <OrdersPage />;
  else if (segments[1] === 'points') page = <PointsPage />;
  else if (segments[1] === 'account') page = <AccountPage user={user} onSaved={refresh} />;
  else page = <main className="ol-main"><h1>页面不存在</h1><p><a href="/app">回到我的号码</a></p></main>;
  const active = segments[1] === 'numbers' || segments.length === 1 ? '/app' : `/app/${segments[1]}`;
  return <div className="ol-app ol-shell">
    <aside className={`ol-side${open ? ' is-open' : ''}`}>
      <Brand />
      <nav aria-label="买家导航">{NAV.map(item => <a key={item.href} href={item.href} aria-current={active === item.href ? 'page' : undefined}>{item.label}</a>)}
        <p>选号</p><a href="/buy">挑新号码</a></nav>
      <div className="ol-side-foot">
        <span>{user.displayName}{user.publicNo ? <span className="ol-muted"> · U{user.publicNo}</span> : null}</span>
        <span className="ol-muted">积分余额 <b className="ol-mono">{user.pointsBalance}</b></span>
        <div className="ol-row"><ThemeToggle /><button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" onClick={() => void logout()}>退出</button></div>
      </div>
    </aside>
    <div className="ol-shell-main">
      <header className="ol-shell-top"><Brand /><button type="button" className="ol-icon-btn" aria-label="打开导航" aria-expanded={open} onClick={() => setOpen(value => !value)}>☰</button></header>
      {page}
    </div>
  </div>;
}
