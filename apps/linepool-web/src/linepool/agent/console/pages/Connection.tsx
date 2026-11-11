import { useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { toast } from 'sonner';
import type { PcConnection, PcSession, User } from '../../../api/contracts';
import { queryClient, workspaceApi as api } from '../../../api/query-client';
import { useDisplayPreferences } from '../../../preferences/useDisplayPreferences';
import { PcLoginButton, pcCapabilityLabels, pcError } from '../../pc-components';
import { canReceive, connectionHealth, connectionHealthLabel, connectionHealthTone, connectionProblem, pcSessionKey } from '../../pc/shared';
import { Card, formatDateTime, Page, PageHead, useAgo } from '../primitives';

export default function Connection({ user, session, connection }: { user: User; session: PcSession; connection: PcConnection }) {
  const p = useDisplayPreferences();
  const ago = useAgo();
  const [busy, setBusy] = useState(false);
  const now = Date.now();
  const smsSupported = connection.capabilities.includes('SMS_CODE');
  const smsOn = connection.enabledCapabilities.includes('SMS_CODE');
  const health = connectionHealth(connection, now);
  const problem = connectionProblem(connection.problem);
  const reauth = health === 'REAUTH' || health === 'UNAUTHORIZED' || Boolean(problem?.reauth);
  async function changeCapabilities(enabled: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api.pcConnection(enabled ? ['SMS_CODE'] : []);
      queryClient.setQueryData<PcSession>(pcSessionKey(user.id), previous => previous ? { ...previous, connection: result.data } : previous);
      toast.success(p.t('能力设置已保存'));
    } catch (cause) { toast.error(pcError(cause)); }
    finally { setBusy(false); }
  }
  const facts: Array<[string, string]> = [
    ['访问授权到期', health === 'UNAUTHORIZED' ? '—' : reauth ? p.t('已失效') : formatDateTime(connection.accessExpiresAt)], ['续期授权到期', formatDateTime(connection.refreshExpiresAt)],
    ['最近同步', connection.lastSyncedAt ? `${formatDateTime(connection.lastSyncedAt)} · ${ago(connection.lastSyncedAt)}` : '—'], ['下次轮询', formatDateTime(connection.nextPollAt)],
    ['已同步号码', `${p.n(session.numbers.length)} ${p.t('个')}`], ['可取码号码', `${p.n(session.numbers.filter(number => canReceive(number, connection, now)).length)} ${p.t('个')}`],
  ];
  return <Page>
    <PageHead eyebrow={p.t('工具')} title={p.t('PC 连接')} lead={p.t('号码和短信从你自己的 PC 连接同步。代理名称和密码由 PinClode 管理。')}
      actions={<PcLoginButton purpose="REAUTHORIZE" label="重新授权 PinClode" />} />
    {connection.pollingPausedAt && <div className="lp-console-banner" data-tone="warn" role="status"><Info size={17} aria-hidden="true" /><span>{p.t('平台已暂停同步，如有疑问请联系平台')}</span></div>}
    {problem && <div className="lp-console-banner" data-tone={problem.reauth ? 'bad' : 'warn'} role="alert"><AlertTriangle size={17} aria-hidden="true" /><span>{p.t(problem.title)}。{p.t(problem.next)}
      <span className="lp-console-faint" style={{ display: 'block', marginTop: 4, fontSize: 11.5 }}>{p.t('错误码：')}<code>{connection.problem}</code></span></span></div>}
    <div className="lp-console-grid">
      <Card span={7} title="授权与同步" description={<>{p.t('PC 账号')} <span className="lp-console-mono">{connection.externalAccountId}</span> · PinClode</>} action={<span className="lp-admin-status lp-pc-status" data-tone={connectionHealthTone(health)}>{p.t(connectionHealthLabel(connection, health))}</span>}>
        <div className="lp-console-card-body"><dl className="lp-console-facts">{facts.map(([label, value]) => <div key={label}><dt>{p.t(label)}</dt><dd className="lp-console-mono" style={{ fontWeight: 500 }}>{value}</dd></div>)}</dl></div>
      </Card>
      <Card span={5} title="连接能力" description="关闭后停止新增取码操作，保留历史记录">
        <div className="lp-console-card-body" style={{ display: 'grid', gap: 16 }}>
          <button type="button" className="lp-console-switch" role="switch" aria-checked={smsOn} aria-busy={busy} disabled={busy || !smsSupported} onClick={() => void changeCapabilities(!smsOn)}><i aria-hidden="true" />{p.t('启用短信验证码')}</button>
          <dl className="lp-console-facts">
            <div><dt>{p.t('PC 授权的能力')}</dt><dd>{connection.capabilities.map(capability => p.t(pcCapabilityLabels[capability])).join(' / ') || p.t('无')}</dd></div>
            <div><dt>{p.t('本站已启用')}</dt><dd>{connection.enabledCapabilities.filter(capability => capability === 'SMS_CODE').map(capability => p.t(pcCapabilityLabels[capability])).join(' / ') || p.t('未启用')}</dd></div>
          </dl>
          <div className="lp-console-note"><Info size={15} aria-hidden="true" /><span>{p.t(smsSupported ? '关闭短信验证码后，买家已购买的服务也会收不到新验证码，请谨慎操作。' : '当前 PC 连接不支持短信验证码。')}</span></div>
        </div>
      </Card>
    </div>
  </Page>;
}
