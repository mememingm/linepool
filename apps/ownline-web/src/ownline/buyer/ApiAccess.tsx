import { Code2, Webhook } from 'lucide-react';
import { Notice, useTitle } from '../ui';
import { PageHead, Panel } from '../console/kit';
import { L } from '../i18n';

export function ApiAccessPage() {
  useTitle(L('API 接入', 'API access'));
  return <>
    <PageHead eyebrow={L('推广', 'Referral')} title={L('API 接入', 'API access')} lead={L('为需要程序化读取验证码的服务准备的接入方式。', 'Integration options for services that need programmatic access to verification codes.')} />
    <Panel title={L('接入能力', 'Integration features')}>
      <div className="oc-grid">
        <Panel span={6} title={<><Code2 size={18} aria-hidden="true" /> {L('读取验证码', 'Retrieve codes')}</>}><p className="ol-muted">{L('通过认证 API 按需读取你有权查看的验证码。', 'Retrieve codes you are allowed to see through an authenticated API.')}</p></Panel>
        <Panel span={6} title={<><Webhook size={18} aria-hidden="true" /> {L('Webhook 推送', 'Webhook delivery')}</>}><p className="ol-muted">{L('收到新验证码时，将事件推送到你配置的地址。', 'Receive an event at your configured endpoint when a new code arrives.')}</p></Panel>
      </div>
      <Notice tone="info">{L('即将开放', 'Coming soon')}</Notice>
    </Panel>
  </>;
}
