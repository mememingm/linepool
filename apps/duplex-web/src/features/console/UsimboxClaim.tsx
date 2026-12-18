import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { usd } from '../../lib/format';
import { L } from '../../lib/i18n';
import { loginHref, useSession } from '../../lib/session';
import { Label, LinkButton, Notice, Pulse } from '../../design/primitives';
import { HostingPanel } from '../../../../ownline-web/src/ownline/hosting/HostingPanel';
import { useHostingLink } from '../../../../ownline-web/src/ownline/hosting/link';
import { PublicShell } from '../shell/PublicShell';

export function UsimboxClaim() {
  const { link, expired, finish, beforeLogin } = useHostingLink();
  const { session, refresh } = useSession();
  const queryClient = useQueryClient();
  const loginTarget = '/claim/usimbox';
  const login = loginHref(loginTarget);

  if (session.status === 'loading') {
    return <PublicShell><div className="dx-page dx-host-page"><Pulse label={L('正在核对登录状态', 'Checking your session')} /></div></PublicShell>;
  }

  if (session.status !== 'user') {
    return (
      <PublicShell login={{ to: login, onClick: beforeLogin }}>
        <div className="dx-page dx-host-page">
          <div>
            <Label>{L('USIMBox × NoonPing 云托管', 'USIMBox × NoonPing Cloud Hosting')}</Label>
            <h1 className="np-host-title">{L('USIMBox eSIM 云托管', 'USIMBox eSIM Cloud Hosting')}</h1>
          </div>
          <p className="np-host-lead">
            {L('登录要接收该托管号码的 NoonPing 个人账号。登录前不会锁定或消耗 LPA 码；已托管号码需登录后管理。', 'Sign in to the personal NoonPing account receiving this eSIM. Your LPA is not locked before you confirm. Sign in to manage existing hosting.')}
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
      <div className="dx-page dx-host-page">
        <div>
          <Label>{L('USIMBox × NoonPing 云托管', 'USIMBox × NoonPing Cloud Hosting')}</Label>
          <h1 className="np-host-title">{L('USIMBox eSIM 云托管', 'USIMBox eSIM Cloud Hosting')}</h1>
          <p className="np-host-lead">
            {L('核对费用与托管期限，或管理已经托管的号码。', 'Review pricing and terms, or manage numbers already hosted here.')}
          </p>
        </div>
        {expired ? (
          <Notice tone="signal" role="alert">
            {L('托管凭证已过期或无效，请从 USIMBox 重新发起。仍可在下方管理已有托管。', 'The hosting credential expired or is invalid. Start again from USIMBox. You can still manage existing hosting below.')}
          </Notice>
        ) : null}
        {!link && !expired ? (
          <Notice role="status">
            {L('没有新的托管凭证。你可以在下方查看、续费或退托管已有号码；新增托管请从 USIMBox 订单页发起。', 'No new hosting credential. You can review, renew, or release existing hosting below. Start new hosting from your USIMBox order page.')}
          </Notice>
        ) : null}
        <HostingPanel
          user={session.user} api={api} L={L} usd={usd} link={link} finish={finish}
          onChange={() => { void refresh(); void queryClient.invalidateQueries({ queryKey: ['points'] }); }}
          openLine={claim => claim.teamId
            ? <LinkButton to={`/team?teamId=${encodeURIComponent(claim.teamId)}`} variant="outline">{L('前往团队号池分配', 'Open Team Pool')}</LinkButton>
            : claim.leaseId
              ? <LinkButton to={`/app/numbers/${encodeURIComponent(claim.leaseId)}`} variant="outline">{L('查看号码', 'Open number')}</LinkButton>
              : null}
        />
      </div>
    </PublicShell>
  );
}
