import type { ReactNode } from 'react';
import { Brand, ThemeToggle } from '../ui';
import { useSession } from '../session';
import { BRAND } from '../brand';

export function PublicLayout({ children, active }: { children: ReactNode; active?: 'home' | 'buy' }) {
  const { session } = useSession();
  return <div className="ol-app">
    <header className="ol-top">
      <Brand />
      <nav aria-label="主导航">
        <a href="/" aria-current={active === 'home' ? 'page' : undefined}>首页</a>
        <a href="/buy" aria-current={active === 'buy' ? 'page' : undefined}>选号</a>
        <a href="/#faq">常见问题</a>
      </nav>
      <span className="ol-spacer" />
      <ThemeToggle />
      {session.status === 'user'
        ? <a className="ol-btn ol-btn-ghost ol-btn-sm" href={session.user.role === 'ADMIN' ? '/admin' : session.user.authKind === 'PINCLODE' ? '/agent' : '/app'}>{session.user.role === 'ADMIN' ? '管理后台' : session.user.authKind === 'PINCLODE' ? '代理工作台' : '我的号码'}</a>
        : <><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/login">登录</a><a className="ol-btn ol-btn-primary ol-btn-sm" href="/register">注册</a></>}
    </header>
    {children}
    <footer className="ol-foot"><b>{BRAND.name} · {BRAND.nameZh}</b><p style={{ marginTop: 8 }}>美国专属号码 · 只收短信，不能发送 · 积分购买</p></footer>
  </div>;
}
