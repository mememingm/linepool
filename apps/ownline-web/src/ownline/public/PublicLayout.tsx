import type { ReactNode } from 'react';
import { Brand, LangToggle, ThemeToggle } from '../ui';
import { useSiteBrand } from '../site';
import { useSession } from '../session';
import { L } from '../i18n';

export function PublicLayout({ children, active }: { children: ReactNode; active?: 'home' | 'buy' }) {
  const { session } = useSession();
  const brand = useSiteBrand();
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
        ? brand.isShop
          ? <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/app">{L('我的号码', 'My numbers')}</a>
          : <a className="ol-btn ol-btn-ghost ol-btn-sm" href={session.user.role === 'ADMIN' ? '/admin' : session.user.authKind === 'PINCLODE' ? '/agent' : '/app'}>{session.user.role === 'ADMIN' ? L('管理后台', 'Admin') : session.user.authKind === 'PINCLODE' ? L('代理工作台', 'Agent console') : L('我的号码', 'My numbers')}</a>
        : <><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/login">{L('登录', 'Sign in')}</a><a className="ol-btn ol-btn-primary ol-btn-sm" href="/register">{L('注册', 'Sign up')}</a></>}
    </header>
    {children}
    <footer className="ol-foot">{brand.isShop ? <>
      <b>{brand.name}</b>
      <p style={{ marginTop: 8 }}>{L('联系店主', 'Contact the shop owner')}：{brand.shop?.contact || L('店主暂未填写联系方式。', 'The owner has not added contact details yet.')}</p>
      {brand.shop?.footer && <p style={{ marginTop: 8 }}>{brand.shop.footer}</p>}
      <p style={{ marginTop: 8 }}>{L('积分由店主发放。请联系店主完成站外付款并领取积分；平台不经手交易款项。', 'Points are issued by the shop owner. Contact the owner to pay off-platform and receive points; the platform does not process these payments.')}</p>
    </> : <>
      <b>{brand.title}</b>
      <p style={{ marginTop: 8 }}>{L('美国专属号码 · 只收短信，不能发送 · 积分购买', 'Private US numbers · Receive-only SMS · Pay with points')}</p>
    </>}</footer>
  </div>;
}
