import { Users, RefreshCw, Radio } from 'lucide-react';
import { Notice, useTitle } from '../ui';
import { PageHead, Panel } from '../console/kit';
import { L } from '../i18n';

export function TeamPage() {
  useTitle(L('团队版', 'Team'));
  return <>
    <PageHead eyebrow={L('推广', 'Referral')} title={L('团队版', 'Team')} lead={L('为多人共同使用号码准备的协作工具。', 'Shared tools for teams that manage numbers together.')} />
    <Panel title={L('团队协作', 'Team collaboration')}>
      <div className="oc-grid">
        <Panel span={4} title={<><Users size={18} aria-hidden="true" /> {L('子账号', 'Subaccounts')}</>}><p className="ol-muted">{L('为团队成员分配独立账号和访问权限。', 'Give each team member a separate account and access permissions.')}</p></Panel>
        <Panel span={4} title={<><RefreshCw size={18} aria-hidden="true" /> {L('批量续费', 'Batch renewals')}</>}><p className="ol-muted">{L('集中查看到期号码，一次处理多笔续费。', 'Review expiring numbers together and handle multiple renewals at once.')}</p></Panel>
        <Panel span={4} title={<><Radio size={18} aria-hidden="true" /> {L('统一转发', 'Shared forwarding')}</>}><p className="ol-muted">{L('由团队统一管理验证码转发目标。', 'Manage verification forwarding destinations across your team.')}</p></Panel>
      </div>
      <Notice tone="info">{L('即将开放', 'Coming soon')}</Notice>
    </Panel>
  </>;
}
