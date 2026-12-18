import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { usd } from '../../lib/format';
import { L } from '../../lib/i18n';
import { loginHref, useSession } from '../../lib/session';
import { Label, LinkButton, Pulse } from '../../design/primitives';
import { TeamConsole } from '../../../../ownline-web/src/ownline/team/TeamConsole';
import { useBatchHostingLink } from '../../../../ownline-web/src/ownline/hosting/link';
import { PublicShell } from '../shell/PublicShell';

export function OfficialTeam() {
  const { link: batchLink, expired: batchLinkExpired, finish: finishBatchLink, beforeLogin } = useBatchHostingLink();
  const { session, refresh } = useSession();
  const [search] = useSearchParams();
  const queryClient = useQueryClient();
  const teamIdParam = search.get('teamId');
  const loginTarget = batchLink
    ? (batchLink.teamId ? `/team/claim?teamId=${encodeURIComponent(batchLink.teamId)}` : '/team/claim')
    : (teamIdParam ? `/team?teamId=${encodeURIComponent(teamIdParam)}` : '/team');
  const login = loginHref(loginTarget);

  if (session.status === 'loading') {
    return (
      <PublicShell>
        <div className="dx-page dx-team-page">
          <Pulse label={L('正在核对登录状态', 'Checking your session')} />
        </div>
      </PublicShell>
    );
  }

  if (session.status !== 'user') {
    return (
      <PublicShell login={{ to: login, onClick: beforeLogin }}>
        <div className="dx-page dx-team-page">
          <div>
            <Label>{L('NoonPing 官方团队工作台', 'NoonPing Official Teams')}</Label>
            <h1 className="np-host-title">{L('官方团队号池与协作台', 'Official Team Pool & Console')}</h1>
          </div>
          <p className="np-host-lead">
            {L(
              '请使用 NoonPing 老板账号登录管理团队托管号码池、USIMBox 批量入云、员工派号与换人交接。无需注册代理商。',
              'Sign in with your NoonPing owner account to manage team hosted numbers, USIMBox batch imports, staff accounts, and reassignments.',
            )}
          </p>
          <div className="np-host-actions">
            <LinkButton to={login} onClick={beforeLogin}>{L('登录 NoonPing 继续', 'Sign in to continue')}</LinkButton>
            <LinkButton to={`/register?redirect=${encodeURIComponent(loginTarget)}`} onClick={beforeLogin} variant="outline">
              {L('注册新账号', 'Create account')}
            </LinkButton>
          </div>
        </div>
      </PublicShell>
    );
  }

  return (
    <PublicShell login={{ to: login, onClick: beforeLogin }}>
      <div className="dx-page dx-team-page">
        <div>
          <Label>{L('NoonPing 官方团队工作台', 'NoonPing Official Teams')}</Label>
          <h1 className="np-host-title">{L('官方团队号池与协作台', 'Official Team Pool & Console')}</h1>
        </div>
        <TeamConsole
          user={session.user}
          api={api}
          L={L}
          usd={usd}
          batchLink={batchLink}
          batchLinkExpired={batchLinkExpired}
          finishBatchLink={finishBatchLink}
          onRefreshUser={() => {
            void refresh();
            void queryClient.invalidateQueries({ queryKey: ['points'] });
          }}
          initialTeamId={teamIdParam}
        />
      </div>
    </PublicShell>
  );
}
