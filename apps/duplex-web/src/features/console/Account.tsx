import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, errorText } from '../../lib/api';
import { L, lang, readTheme, setLang, setTheme, type Theme } from '../../lib/i18n';
import { dateText } from '../../lib/format';
import { useSession } from '../../lib/session';
import { Segmented, Switch, useToast } from '../../design/feedback';
import { Button, Field, Notice } from '../../design/primitives';
import { ConsoleShell } from './ConsoleShell';
import { readNotify, writeNotify } from './data';
import { PageHead } from './PageHead';
import { readMotion, setMotion } from '../../design/flow';

export function Account() {
  return <ConsoleShell>{() => <AccountBody />}</ConsoleShell>;
}

function AccountBody() {
  const { session, refresh } = useSession();
  const toast = useToast();
  const user = session.status === 'user' ? session.user : null;
  const [name, setName] = useState(user?.displayName ?? '');
  const [notify, setNotify] = useState(readNotify() && typeof Notification !== 'undefined' && Notification.permission === 'granted');
  const [theme, setThemeState] = useState<Theme>(readTheme());
  const [motion, setMotionState] = useState(readMotion());
  const save = useMutation({ mutationFn: () => api.updateProfile(name.trim()), onSuccess: async () => { await refresh(); toast(L('已保存', 'Saved')); } });
  const submit = (event: FormEvent) => { event.preventDefault(); if (name.trim()) save.mutate(); };

  async function toggleNotify(next: boolean) {
    if (!next) { writeNotify(false); setNotify(false); return; }
    if (typeof Notification === 'undefined') { toast(L('当前浏览器不支持桌面提醒', 'This browser doesn’t support notifications')); return; }
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission === 'granted') { writeNotify(true); setNotify(true); toast(L('已开启，切到别的标签页也能收到提醒', 'On: you’ll be notified even in another tab')); }
    else toast(L('浏览器拒绝了通知权限，可以在地址栏左侧重新允许', 'Notifications were blocked; allow them from the address bar'));
  }

  if (!user) return null;
  return (
    <div className="dx-page dx-console__main" style={{ maxWidth: 920 }}>
      <PageHead label={L('设置', 'Settings')} title={L('账号设置', 'Account settings')} />

      <section className="dx-panel">
        <header className="dx-panel__head"><span className="dx-label">{L('资料', 'Profile')}</span></header>
        <form className="dx-panel__body" onSubmit={submit}>
          <div className="dx-grid-2">
            <Field label={L('称呼', 'Name')} value={name} maxLength={80} onChange={event => setName(event.target.value)} />
            <Field label={L('邮箱', 'Email')} value={user.email} readOnly hint={L('邮箱是登录账号，暂不支持修改', 'Your sign-in email can’t be changed yet')} />
          </div>
          <span className="dx-muted" style={{ fontSize: 14 }}>{user.publicNo ? `U${user.publicNo} · ` : ''}{L(`注册于 ${dateText(user.createdAt)}`, `Joined ${dateText(user.createdAt)}`)}</span>
          {save.isError ? <Notice role="alert">{errorText(save.error)}</Notice> : null}
          <Button type="submit" disabled={save.isPending || !name.trim() || name.trim() === user.displayName} style={{ alignSelf: 'flex-start' }}>
            {save.isPending ? L('保存中', 'Saving') : L('保存', 'Save')}
          </Button>
        </form>
      </section>

      <section className="dx-panel">
        <header className="dx-panel__head"><span className="dx-label">{L('提醒', 'Notifications')}</span></header>
        <div className="dx-panel__body" style={{ gap: 0 }}>
          <Switch checked={notify} onChange={toggleNotify} label={L('新验证码桌面提醒', 'Desktop alert for new codes')}
            description={L('工作台开着时，新验证码会弹出系统通知。只在这台设备的这个浏览器生效。', 'While the workspace is open, new codes pop up as system notifications. This browser only.')} />
          <Switch checked={false} onChange={() => undefined} disabled label={L('到期前邮件提醒', 'Email before a number ends')}
            description={L('到期前 3 天发邮件提醒续租（即将开放）。', 'An email 3 days before the end date (coming soon).')} />
        </div>
      </section>

      <section className="dx-panel">
        <header className="dx-panel__head"><span className="dx-label">{L('显示', 'Display')}</span></header>
        <div className="dx-panel__body">
          <span style={{ fontWeight: 600 }}>{L('语言', 'Language')}</span>
          <Segmented label={L('语言', 'Language')} value={lang} onChange={value => value !== lang && setLang(value)} options={[{ value: 'zh-CN', label: '中文' }, { value: 'en', label: 'English' }]} />
          <span style={{ fontWeight: 600, marginTop: 8 }}>{L('外观', 'Appearance')}</span>
          <Segmented<Theme> label={L('外观', 'Appearance')} value={theme} onChange={value => { setTheme(value); setThemeState(value); }}
            options={[{ value: 'system', label: L('跟随系统', 'System') }, { value: 'light', label: L('浅色', 'Light') }, { value: 'dark', label: L('深色', 'Dark') }]} />
          <Switch label={L('背景动效', 'Background motion')} checked={motion} onChange={value => { setMotion(value); setMotionState(value); }}
            description={L('关掉后背景停在一帧，更省电；系统开了“减少动态效果”时始终静止。', 'Off keeps one still frame and saves battery; always still when your system reduces motion.')} />
        </div>
      </section>

      <section className="dx-panel">
        <header className="dx-panel__head"><span className="dx-label">{L('安全', 'Security')}</span></header>
        <div className="dx-panel__body">
          <span>{L('忘记或想换密码时，通过邮箱找回并重新设置。', 'To change or recover your password, we email you a reset link.')}</span>
          <Link to="/forgot" className="dx-btn dx-btn--outline" style={{ alignSelf: 'flex-start' }}>{L('通过邮箱重设密码', 'Reset password by email')}</Link>
        </div>
      </section>
    </div>
  );
}
