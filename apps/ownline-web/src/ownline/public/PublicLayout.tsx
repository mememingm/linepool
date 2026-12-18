import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Brand, LangToggle, ThemeToggle } from '../ui';
import { useSiteBrand } from '../site';
import { useSession } from '../session';
import { settleHash } from '../../app/router';
import { L } from '../i18n';
import { track } from '../analytics';
import { SupportLink, SUPPORT } from '../SupportLink';
import { TelegramFab, TelegramFooterLinks } from '../TelegramEntry';

type NavKey = 'home' | 'buy' | 'otp' | 'status' | 'app' | 'plans' | 'help' | 'faq';
/** Home sections that light up a nav item while they are on screen; the tail search belongs to "pick a number". */
const SPY: [string, NavKey][] = [['plans', 'plans'], ['tail', 'buy'], ['help', 'help'], ['faq', 'faq']];

export function PublicLayout({ children, active }: { children: ReactNode; active?: 'home' | 'buy' | 'otp' | 'status' | 'app' }) {
  const { session } = useSession();
  const brand = useSiteBrand();
  const items: { key: NavKey; href: string; label: string }[] = [
    { key: 'home', href: '/', label: L('首页', 'Home') },
    { key: 'buy', href: '/buy', label: brand.isShop ? L('选号', 'Pick a number') : L('套餐与号码', 'Plans & Numbers') },
    ...(!brand.isShop ? [
      { key: 'plans' as const, href: '/#plans', label: L('价格明细', 'Pricing') },
      { key: 'help' as const, href: '/#help', label: L('使用帮助', 'Help') },
    ] : []),
    { key: 'faq', href: '/#faq', label: L('常见问题', 'FAQ') },
  ];
  const current = useSpy(active, items.map(item => item.key));
  const [hover, setHover] = useState<NavKey | null>(null);
  const [menu, setMenu] = useState(false);
  const scrolled = useScrolled();
  const nav = useRef<HTMLElement>(null);
  const [ink, setInk] = useState<{ x: number; w: number } | null>(null);
  const target = hover ?? current;

  const measure = useCallback(() => {
    const link = target ? nav.current?.querySelector<HTMLAnchorElement>(`[data-nav="${target}"]`) : null;
    setInk(link && link.offsetWidth ? { x: link.offsetLeft, w: link.offsetWidth } : null);
  }, [target]);
  useLayoutEffect(measure, [measure, items.length]);
  useEffect(() => {
    window.addEventListener('resize', measure);
    void document.fonts?.ready.then(measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  // Arriving at "/#faq" from another page: scroll there once the page has laid out.
  useEffect(() => settleHash(), []);
  useEffect(() => {
    if (!menu) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menu]);

  // A one-time-code guest (password-less, migration 080) is shown the sign-in buttons like any visitor.
  const account = session.status === 'user' && !session.user.email.endsWith('@guest.ownline.invalid')
    ? brand.isShop
      ? <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/app">{L('我的号码', 'My numbers')}</a>
      : <a className="ol-btn ol-btn-ghost ol-btn-sm" href={session.user.role === 'ADMIN' ? '/admin' : session.user.authKind === 'PINCLODE' ? '/agent' : '/app'}>{session.user.role === 'ADMIN' ? L('管理后台', 'Admin') : session.user.authKind === 'PINCLODE' ? L('代理工作台', 'Agent console') : L('我的号码', 'My numbers')}</a>
    : <><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/login" onClick={() => track('cta_click', { button: 'login', position: 'navigation' })}>{L('登录', 'Sign in')}</a><a className="ol-btn ol-btn-primary ol-btn-sm" href="/register" onClick={() => track('cta_click', { button: 'register', position: 'navigation' })}>{L('注册', 'Sign up')}</a></>;

  return <div className="ol-app">
    <header className="ol-top" data-scrolled={scrolled || undefined} data-menu={menu || undefined}>
      <Brand />
      <nav ref={nav} className="ol-nav" aria-label={L('主导航', 'Main navigation')} onPointerLeave={() => setHover(null)}>
        <span className="ol-nav-ink" aria-hidden="true" data-show={ink ? '' : undefined} style={ink ? { transform: `translateX(${ink.x}px)`, width: ink.w } : undefined} />
        {items.map(item => <a key={item.key} href={item.href} data-nav={item.key} data-on={current === item.key || undefined} data-lit={target === item.key || undefined}
          aria-current={item.key === active && current === item.key ? 'page' : undefined}
          onClick={() => { if (item.key === 'buy') track('cta_click', { button: 'pick_number', position: 'navigation' }); }}
          onPointerEnter={() => setHover(item.key)} onFocus={() => setHover(item.key)} onBlur={() => setHover(null)}>{item.label}</a>)}
      </nav>
      <span className="ol-spacer" />
      <LangToggle />
      <ThemeToggle />
      <span className="ol-top-account">{account}</span>
      <button type="button" className="ol-menu-btn" aria-expanded={menu} aria-controls="ol-menu" onClick={() => setMenu(open => !open)}>
        <span aria-hidden="true"><i /><i /></span><span className="ol-sr">{menu ? L('关闭菜单', 'Close menu') : L('打开菜单', 'Open menu')}</span>
      </button>
    </header>
    {menu && <div className="ol-menu" id="ol-menu" onClick={event => { if (event.target === event.currentTarget || (event.target as HTMLElement).closest('a')) setMenu(false); }}>
      <nav aria-label={L('菜单', 'Menu')}>
        {items.map((item, index) => <a key={item.key} href={item.href} data-on={current === item.key || undefined} style={{ '--i': index } as CSSProperties}
          onClick={() => { if (item.key === 'buy') track('cta_click', { button: 'pick_number', position: 'navigation' }); }}>
          <small>{String(index + 1).padStart(2, '0')}</small><span>{item.label}</span></a>)}
        <div className="ol-menu-account" style={{ '--i': items.length } as CSSProperties}>{account}</div>
      </nav>
    </div>}
    {children}
    <footer className="ol-foot">
      <div className="ol-foot-main">
        <div className="ol-foot-brand"><b>{brand.isShop ? brand.name : 'OwnLine'}</b>
          {brand.isShop ? <p>{L('联系店主', 'Contact the shop owner')}：{brand.shop?.contact || L('店主暂未填写联系方式。', 'The owner has not added contact details yet.')}</p>
            : <>
              <p>{L('面向出海个人与企业团队的美区云端工作号码与消息收件箱 SaaS 订阅服务。', 'Cloud US business numbers and team message inbox SaaS for cross-border professionals and teams.')}</p>
              <p>{L('客服邮箱：', 'Support email: ')}<a href={`mailto:${SUPPORT.email}`}>{SUPPORT.email}</a></p>
              <p>{L(`服务时间：${SUPPORT.hoursZh}`, `Support hours: ${SUPPORT.hoursEn}`)}</p>
            </>}
          {brand.isShop && brand.shop?.footer && <p>{brand.shop.footer}</p>}
        </div>
        <nav className="ol-foot-cols" aria-label={L('页脚导航', 'Footer')}>
          <div><h4>{L('产品', 'Product')}</h4><a href="/buy">{brand.isShop ? L('选号', 'Pick a number') : L('套餐与号码', 'Plans & Numbers')}</a><a href="/#plans">{L('价格明细', 'Pricing')}</a><a href="/#help">{L('使用帮助', 'Help')}</a><a href="/#faq">{L('常见问题', 'FAQ')}</a><SupportLink /></div>
          <div><h4>{L('账户', 'Account')}</h4><a href="/login">{L('登录', 'Sign in')}</a><a href="/register">{L('注册', 'Sign up')}</a><a href="/app">{L('我的工作台', 'Console')}</a></div>
          {!brand.isShop && <div>
            <h4>{L('条款与合规', 'Legal')}</h4>
            <a href="/terms">{L('服务条款', 'Terms of Service')}</a>
            <a href="/privacy">{L('隐私政策', 'Privacy Policy')}</a>
            <a href="/refund">{L('退款政策', 'Refund Policy')}</a>
            <a href="/terms#compliance">{L('合规使用声明', 'Acceptable Use')}</a>
          </div>}
          {!brand.isShop && <div>
            <h4>{L('支持与合作', 'Support & Partners')}</h4>
            <a href={`mailto:${SUPPORT.email}`}>{SUPPORT.email}</a>
            <TelegramFooterLinks />
            <a href="/agent">{L('合作伙伴工作台', 'Partner console')}</a>
          </div>}
        </nav>
      </div>
      <div className="ol-foot-base"><span>© {new Date().getFullYear()} {brand.isShop ? brand.name : 'OwnLine (getownline.com)'}</span>
        <span>{brand.isShop ? L('本店不在线收款，结算由店主处理', 'No online payments on this storefront; billing is handled by the store owner') : L('云端工作号码 SaaS · 美元（USD）透明计价 · 仅限合法个人与企业业务通信', 'Cloud US Business Number SaaS · Priced in USD · Lawful personal & business communication only')}</span>      </div>
    </footer>
    <TelegramFab />
  </div>;
}

function useScrolled() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    // hysteresis so a page resting near the threshold doesn't flip the bar every frame
    const check = () => setScrolled((was) => (was ? window.scrollY > 4 : window.scrollY > 24));
    check();
    window.addEventListener('scroll', check, { passive: true });
    return () => window.removeEventListener('scroll', check);
  }, []);
  return scrolled;
}

/** Which nav item to mark: on the home page, the section crossing the upper third of the screen; elsewhere, the route. */
function useSpy(active: 'home' | 'buy' | 'otp' | 'status' | 'app' | undefined, keys: NavKey[]) {
  const [spied, setSpied] = useState<NavKey | null>(active ?? null);
  const signature = keys.join();
  useEffect(() => {
    if (active !== 'home') { setSpied(active ?? null); return; }
    let frame = 0;
    const check = () => {
      frame = 0;
      const line = window.innerHeight * 0.35;
      let found: NavKey = 'home';
      for (const [id, key] of SPY) {
        const section = document.getElementById(id);
        if (section && keys.includes(key) && section.getBoundingClientRect().top <= line) found = key;
      }
      setSpied(found);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(check); };
    check();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => { window.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule); if (frame) cancelAnimationFrame(frame); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, signature]);
  return spied;
}
