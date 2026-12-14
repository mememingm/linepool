import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, api, errorText } from '../../lib/api';
import { dateTimeText, phoneText } from '../../lib/format';
import { L } from '../../lib/i18n';
import { useSession } from '../../lib/session';
import { Button, Label, Notice, Pulse } from '../../design/primitives';
import { PcLogin } from '../auth/PcLogin';
import { PublicShell } from '../shell/PublicShell';

export function Agent() {
  const { session, refresh } = useSession();
  const [search] = useSearchParams();
  const agent = session.status === 'user' && session.user.authKind === 'PINCLODE' && Boolean(session.user.agentId);
  const account = useQuery({
    queryKey: ['pc-session', session.status === 'user' ? session.user.id : null],
    queryFn: ({ signal }) => api.pcSession(signal),
    enabled: agent,
    refetchInterval: 10_000,
  });
  const logout = useMutation({ mutationFn: api.logout, onSuccess: () => window.location.replace('/login') });
  const authError = search.get('authError');
  const connection = account.data?.connection;
  const connected = connection?.status === 'ACTIVE';

  return (
    <PublicShell>
      <section style={{ width: '100%', maxWidth: 1200, margin: '0 auto', padding: '48px clamp(20px, 4vw, 64px)', display: 'grid', gap: 28 }}>
        <div style={{ display: 'grid', gap: 12 }}>
          <Label>{L('号码提供方', 'Number provider')}</Label>
          <h1 className="dx-h2">{L('你的号码连接', 'Your number connection')}</h1>
          {authError ? <Notice role="alert">{errorText(new ApiError(401, authError, ''))}</Notice> : null}
        </div>
        {session.status === 'loading' ? <Pulse label={L('正在读取登录状态', 'Checking your session')} />
          : session.status === 'error' ? <>
            <Notice role="alert">{errorText(session.error)}</Notice>
            <Button variant="outline" onClick={() => void refresh()}>{L('重试', 'Try again')}</Button>
          </>
          : !agent ? <div style={{ display: 'grid', gap: 20, maxWidth: 520 }}>
            <p className="dx-muted">{L('使用号码服务账号授权登录，查看你持有的号码和同步状态。', 'Authorize with your number service account to see your numbers and synchronization status.')}</p>
            {session.status === 'user' ? <Notice>{L('你当前使用的是买家账号。授权登录会切换到号码提供方账号。', 'You are signed in as a buyer. Authorization will switch to your number provider account.')}</Notice> : null}
            <PcLogin />
            <Link to="/login">{L('买家邮箱登录', 'Buyer email sign-in')}</Link>
          </div> : <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 20, flexWrap: 'wrap' }}>
              <strong>{session.status === 'user' ? session.user.displayName : ''}</strong>
              <Button variant="ghost" disabled={logout.isPending} onClick={() => logout.mutate()}>{L('退出登录', 'Sign out')}</Button>
            </div>
            {logout.isError ? <Notice role="alert">{errorText(logout.error)}</Notice> : null}
            {account.isPending ? <Pulse label={L('正在读取号码连接', 'Loading your connection')} />
              : account.isError ? <>
                <Notice role="alert">{errorText(account.error)}</Notice>
                <Button variant="outline" onClick={() => void account.refetch()}>{L('重试', 'Try again')}</Button>
              </>
              : !connection ? <>
                <Notice>{L('尚未找到这个账号的号码连接，请重新授权。', 'No number connection was found for this account. Please authorize again.')}</Notice>
                <div style={{ maxWidth: 360 }}><PcLogin /></div>
              </> : <>
                <div className="dx-panel" style={{ padding: 24, display: 'grid', gap: 20 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap' }}>
                    <div><Label>{L('连接状态', 'Connection')}</Label><p>{connected ? L('已连接', 'Connected') : L('需要重新授权', 'Authorization needed')}</p></div>
                    <div><Label>{L('最近同步', 'Last synchronized')}</Label><p>{connection.lastSyncedAt ? dateTimeText(connection.lastSyncedAt) : L('等待首次同步', 'Waiting for the first sync')}</p></div>
                    <div><Label>{L('已同步号码', 'Synchronized numbers')}</Label><p>{account.data?.numbers.length ?? 0}</p></div>
                  </div>
                  {connection.problem ? <Notice>{L('号码同步尚未完成，请稍后刷新；连接失效时可重新授权。', 'Number synchronization needs attention. Refresh shortly, or authorize again if the connection has expired.')}</Notice> : null}
                  {connection.pollingPausedAt ? <Notice>{L('此连接的短信同步已暂停，请联系管理员。', 'Message synchronization is paused. Please contact the administrator.')}</Notice> : null}
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Button variant="outline" disabled={account.isFetching} onClick={() => void account.refetch()}>{L('刷新列表', 'Refresh list')}</Button>
                    <PcLogin purpose="REAUTHORIZE" />
                  </div>
                </div>
                <div>
                  <h2 className="dx-h3">{L('自有号码', 'Your numbers')}</h2>
                  {!account.data?.numbers.length ? <p className="dx-muted">{L('还没有同步到号码。请在号码服务中确认已持有号码，首次同步完成后这里会自动更新。', 'No numbers have been synchronized yet. Confirm that you hold numbers with the service; this list updates after synchronization.')}</p>
                    : <table className="dx-table dx-table--stack">
                      <thead><tr><th>{L('号码', 'Number')}</th><th>{L('地区', 'Region')}</th><th>{L('上游到期时间', 'Resource expiry')}</th><th>{L('来源', 'Source')}</th></tr></thead>
                      <tbody>{account.data.numbers.map(number => <tr key={number.id}>
                        <td data-label={L('号码', 'Number')}>{phoneText(number.phoneNumber)}</td>
                        <td data-label={L('地区', 'Region')}>{number.regionId.toUpperCase()}</td>
                        <td data-label={L('上游到期时间', 'Resource expiry')}>{number.resourceExpiresAt ? dateTimeText(number.resourceExpiresAt) : L('暂时查不到', 'Unavailable')}</td>
                        <td data-label={L('来源', 'Source')}>{number.sourceMissing ? L('上游已移除', 'Removed upstream') : L('已同步', 'Synchronized')}</td>
                      </tr>)}</tbody>
                    </table>}
                </div>
              </>}
          </>}
      </section>
    </PublicShell>
  );
}
