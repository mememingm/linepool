import type { ReactNode } from 'react';
import { Brand, LangToggle, ThemeToggle } from '../ui';
import { useSession } from '../session';
import { BRAND } from '../brand';
import { L } from '../i18n';

export function PublicLayout({ children, active }: { children: ReactNode; active?: 'home' | 'buy' }) {
  const { session } = useSession();
  return <div className="ol-app">
    <header className="ol-top">
      <Brand />
      <nav aria-label={L('主导航', 'Main navigation')}>
        <a href="/" aria-current={active === 'home' ? 'page' : undefined}>{L('首页', 'Home')}</a>
        <a href="/buy" aria-current={active === 'buy' ? 'page' : undefined}>{L('选号', 'Pick a number')}</a>
        <a href="/#faq">{L('常见问题', 'FAQ')}</a>
      </nav>
      <span className="ol-spacer" />
      <LangToggle />
      <ThemeToggle />
      {session.status === 'user'
        ? <a className="ol-btn ol-btn-ghost ol-btn-sm" href={session.user.role === 'ADMIN' ? '/admin' : session.user.authKind === 'PINCLODE' ? '/agent' : '/app'}>{session.user.role === 'ADMIN' ? L('管理后台', 'Admin') : session.user.authKind === 'PINCLODE' ? L('代理工作台', 'Agent console') : L('我的号码', 'My numbers')}</a>
        : <><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/login">{L('登录', 'Sign in')}</a><a className="ol-btn ol-btn-primary ol-btn-sm" href="/register">{L('注册', 'Sign up')}</a></>}
    </header>
    {children}
    <footer className="ol-foot"><b>{BRAND.name} · {BRAND.nameZh}</b><p style={{ marginTop: 8 }}>{L('美国专属号码 · 只收短信，不能发送 · 积分购买', 'Private US numbers · Receive-only SMS · Pay with points')}</p></footer>
  </div>;
}
