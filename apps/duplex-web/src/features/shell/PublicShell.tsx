import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Logo } from '../../design/Logo';
import { LinkButton } from '../../design/primitives';
import { L, lang, readTheme, setLang, setTheme, type Theme } from '../../lib/i18n';
import { readMotion, setMotion } from '../../design/flow';
import { useSession } from '../../lib/session';

export function PublicShell({ children, strap, login }: { children: ReactNode; strap?: string; login?: { to: string; onClick: () => void } }) {
  const { session } = useSession();
  const signedIn = session.status === 'user';
  const provider = session.status === 'user' && session.user.authKind === 'PINCLODE';
  const workspace = provider ? '/agent' : '/app';
  return (
    <div className="dx-site">
      <header className="dx-topbar">
        <Logo />
        <span className="dx-label dx-topbar__strap" aria-hidden="true">{strap ?? 'US — LOCAL NUMBERS — RECEIVE · SEND'}</span>
        <nav className="dx-topbar__nav" aria-label={L('主导航', 'Main')}>
          <Link to="/buy">{L('选号', 'Numbers')}</Link>
          {signedIn ? <Link to={workspace}>{provider ? L('号码连接', 'Connection') : L('我的号码', 'My numbers')}</Link> : <Link to={login?.to ?? '/login'} onClick={login?.onClick}>{L('登录', 'Sign in')}</Link>}
          <LinkButton to={signedIn ? workspace : '/buy'} variant="ink">{signedIn ? L('进入', 'Open') : L('开始', 'Start')}</LinkButton>
        </nav>
      </header>
      <main style={{ flex: '1 0 auto', display: 'flex', flexDirection: 'column' }}>{children}</main>
      <SiteFooter />
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer className="dx-footer">
      <span>{L('美国本地号码 · 收验证码 · 收发短信', 'US local numbers · Codes · Two-way texts')}</span>
      <Preferences />
    </footer>
  );
}

export function Preferences() {
  const [theme, setThemeState] = useState<Theme>(readTheme());
  const choose = (next: Theme) => { setTheme(next); setThemeState(next); };
  const [motion, setMotionState] = useState(readMotion());
  return (
    <div className="dx-footer__controls">
      <span className="dx-visually-hidden">{L('语言', 'Language')}</span>
      <button type="button" aria-pressed={lang === 'zh-CN'} onClick={() => lang !== 'zh-CN' && setLang('zh-CN')}>中文</button>
      <button type="button" aria-pressed={lang === 'en'} onClick={() => lang !== 'en' && setLang('en')}>EN</button>
      <span aria-hidden="true" style={{ width: 12 }} />
      <span className="dx-visually-hidden">{L('外观', 'Appearance')}</span>
      <button type="button" aria-pressed={theme === 'system'} onClick={() => choose('system')}>{L('跟随系统', 'System')}</button>
      <button type="button" aria-pressed={theme === 'light'} onClick={() => choose('light')}>{L('浅色', 'Light')}</button>
      <button type="button" aria-pressed={theme === 'dark'} onClick={() => choose('dark')}>{L('深色', 'Dark')}</button>
      <span aria-hidden="true" style={{ width: 12 }} />
      <button type="button" aria-pressed={motion} onClick={() => { setMotion(!motion); setMotionState(!motion); }}
        title={L('背景流动效果', 'Background motion')}>{motion ? L('动效 开', 'Motion on') : L('动效 关', 'Motion off')}</button>
    </div>
  );
}
