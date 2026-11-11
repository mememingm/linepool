import type { PcConnection, User } from '../../../api/contracts';
import { useDisplayPreferences } from '../../../preferences/useDisplayPreferences';
import { PcConnectionStatus } from '../../pc-components';
import { Card, formatDateTime, Page, PageHead, TextLink } from '../primitives';

/** Agent identity is owned by PinClode; this page only shows it and the local display preferences. */
export default function Settings({ user, connection }: { user: User; connection: PcConnection }) {
  const p = useDisplayPreferences();
  return <Page>
    <PageHead eyebrow={p.t('设置')} title={p.t('代理设置')} lead={p.t('代理名称和登录密码由 PinClode 管理，请在 PinClode 中修改。重新授权后，本站会使用新的名称。')} />
    <div className="lp-console-grid">
      <Card span={7} title="代理身份" action={<TextLink href="/agent/connection">{p.t('管理 PC 连接')}</TextLink>}>
        <div className="lp-console-card-body"><dl className="lp-console-facts">
          <div><dt>{p.t('代理名称')}</dt><dd>{user.displayName}</dd></div>
          <div><dt>{p.t('登录方式')}</dt><dd>PinClode</dd></div>
          <div><dt>{p.t('PC 账号')}</dt><dd className="lp-console-mono">{connection.externalAccountId}</dd></div>
          <div><dt>{p.t('连接状态')}</dt><dd><PcConnectionStatus connection={connection} /></dd></div>
          <div><dt>{p.t('本站账号创建时间')}</dt><dd className="lp-console-mono" style={{ fontWeight: 500 }}>{formatDateTime(user.createdAt)}</dd></div>
        </dl></div>
      </Card>
      <Card span={5} title="显示偏好" description="只对当前浏览器生效">
        <div className="lp-console-card-body lp-console-settings">
          <div className="lp-console-field-inline">{p.t('界面主题')}<div className="lp-console-seg" data-full role="group" aria-label={p.t('界面主题')}>{([['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={p.selectedTheme === value} onClick={() => p.setTheme(value)}>{p.t(label)}</button>)}</div></div>
          <div className="lp-console-field-inline">{p.t('界面语言')}<div className="lp-console-seg" data-full role="group" aria-label={p.t('界面语言')}>{([['zh-CN', '中文'], ['en-US', 'English']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={p.locale === value} onClick={() => p.setLocale(value)}>{label}</button>)}</div></div>
        </div>
      </Card>
    </div>
  </Page>;
}
