import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { LogOut, Menu, X } from 'lucide-react';
import type { User } from '@linepool/contracts';
import { BrandSymbol, BrandWord } from '../BrandMark';
import { api } from '../api';
import { L, LANG, setLang } from '../i18n';
import { usd } from '../money';
import { navigate } from '../../app/router';
import './noonping-public.css';

function onSpaNav(event: MouseEvent<HTMLAnchorElement>, href: string) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(href, false, true);
}

export function NoonPingTopBar({
  current,
  user: providedUser,
  onLoggedOut,
  onBeforeAuthNav,
}: {
  current?: 'home' | 'app' | 'claim' | 'team' | 'get' | 'auth' | 'legal';
  user?: User | null;
  onLoggedOut?: () => void;
  onBeforeAuthNav?: () => void;
}) {
  const [probedUser, setProbedUser] = useState<User | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const drawerId = useId();
  const user = providedUser !== undefined ? providedUser : probedUser;
  const authReturn = (current === 'claim' || current === 'team' || current === 'app')
    ? `?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`
    : '';
  const loginHref = `/login${authReturn}`;
  const registerHref = `/register${authReturn}`;

  function onAuthNav(event: MouseEvent<HTMLAnchorElement>, href: string) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    onBeforeAuthNav?.();
    onSpaNav(event, href);
  }

  useEffect(() => {
    if (providedUser !== undefined) return;
    let active = true;
    api.me().then(u => { if (active) setProbedUser(u); }).catch(() => { if (active) setProbedUser(null); });
    return () => { active = false; };
  }, [providedUser]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        menuBtnRef.current?.focus();
      }
    };
    const onPointerDown = (e: globalThis.MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [menuOpen]);

  async function handleLogout() {
    try { await api.logout(); } catch { /* ignore */ }
    setProbedUser(null);
    if (onLoggedOut) onLoggedOut();
    else navigate('/', false, true);
  }

  const navItems: Array<{ key: string; href: string; label: string }> = [
    { key: 'home', href: '/', label: L('官网首页', 'Home') },
    { key: 'app', href: '/app', label: L('Web 工作台', 'Workspace') },
    { key: 'claim', href: '/claim/usimbox', label: L('USIMBox 云托管', 'USIMBox Hosting') },
    { key: 'team', href: '/team', label: L('团队号池', 'Teams') },
  ];

  return (
    <header ref={headerRef} className="np-header" data-scrolled="true">
      <div className="np-container">
        <div className="np-header-inner">
          <a href="/" className="np-brand" onClick={e => onSpaNav(e, '/')}>
            <span className="np-brand-mark" aria-hidden="true">
              <BrandSymbol size={18} small />
            </span>
            <span><BrandWord /></span>
          </a>

          <nav className="np-nav" aria-label={L('主导航', 'Primary navigation')}>
            {navItems.map(item => (
              <a
                key={item.key}
                href={item.href}
                aria-current={current === item.key ? 'page' : undefined}
                onClick={e => onSpaNav(e, item.href)}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="np-header-actions">
            <button
              type="button"
              className="np-lang-btn"
              onClick={() => setLang(LANG === 'zh' ? 'en' : 'zh')}
              aria-label={LANG === 'zh' ? 'Switch to English' : '切换到中文'}
            >
              {LANG === 'zh' ? 'EN' : '中文'}
            </button>

            <div className="np-header-auth">
              {user ? (
                <>
                  <a href="/app/points" className="np-btn np-btn-sky np-btn-sm np-mono" onClick={e => onSpaNav(e, '/app/points')}>
                    {usd(user.pointsBalance ?? 0)}
                  </a>
                  {current !== 'app' && (
                    <a href="/app" className="np-btn np-btn-primary np-btn-sm" onClick={e => onSpaNav(e, '/app')}>
                      <span>{L('进入工作台', 'Console')}</span>
                    </a>
                  )}
                  <button
                    type="button"
                    className="np-btn np-btn-ghost np-btn-sm"
                    onClick={() => void handleLogout()}
                    title={user.email}
                  >
                    <LogOut size={14} aria-hidden="true" />
                    <span>{L('退出', 'Sign out')}</span>
                  </button>
                </>
              ) : (
                <>
                  <a href={loginHref} className="np-btn np-btn-ghost np-btn-sm" onClick={e => onAuthNav(e, loginHref)}>
                    <span>{L('登录', 'Sign in')}</span>
                  </a>
                  <a href={registerHref} className="np-btn np-btn-primary np-btn-sm" onClick={e => onAuthNav(e, registerHref)}>
                    <span>{L('免费注册', 'Sign up')}</span>
                  </a>
                </>
              )}
            </div>

            <button
              ref={menuBtnRef}
              type="button"
              className="np-menu-toggle"
              aria-expanded={menuOpen}
              aria-controls={drawerId}
              aria-label={menuOpen ? L('关闭菜单', 'Close menu') : L('打开菜单', 'Open menu')}
              onClick={() => setMenuOpen(open => !open)}
            >
              {menuOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
            </button>
          </div>
        </div>

        <div id={drawerId} className="np-mobile-drawer-wrap" data-open={menuOpen ? 'true' : 'false'}>
          <nav
            className="np-mobile-drawer"
            aria-label={L('移动端导航', 'Mobile navigation')}
            aria-hidden={!menuOpen}
            inert={!menuOpen ? true : undefined}
          >
            {navItems.map(item => (
              <a
                key={item.key}
                href={item.href}
                aria-current={current === item.key ? 'page' : undefined}
                onClick={e => { setMenuOpen(false); onSpaNav(e, item.href); }}
              >
                {item.label}
              </a>
            ))}
            <div className="np-mobile-drawer-auth">
              {!user ? (
                <>
                  <a href={loginHref} className="np-btn np-btn-ghost np-btn-sm" onClick={e => { setMenuOpen(false); onAuthNav(e, loginHref); }}>
                    {L('登录账号', 'Sign in')}
                  </a>
                  <a href={registerHref} className="np-btn np-btn-primary np-btn-sm" onClick={e => { setMenuOpen(false); onAuthNav(e, registerHref); }}>
                    {L('免费注册', 'Sign up')}
                  </a>
                </>
              ) : (
                <>
                  <a href="/app/points" className="np-btn np-btn-sky np-btn-sm np-mono" onClick={e => { setMenuOpen(false); onSpaNav(e, '/app/points'); }}>
                    {L('钱包', 'Wallet')} · {usd(user.pointsBalance ?? 0)}
                  </a>
                  <button type="button" className="np-btn np-btn-ghost np-btn-sm" onClick={() => { setMenuOpen(false); void handleLogout(); }}>
                    <LogOut size={14} aria-hidden="true" />
                    <span>{L('退出登录', 'Sign out')}</span>
                  </button>
                </>
              )}
            </div>
          </nav>
        </div>
      </div>
    </header>
  );
}
