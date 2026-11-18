import { useState } from 'react';
import { api } from '../api';
import { Button, CopyButton, ErrorBox, Loading, Modal, Notice, formatTime, useLoad, useTitle } from '../ui';
import { PageHead, Panel } from '../console/kit';
import { L } from '../i18n';

export function ApiAccessPage() {
  useTitle(L('API 接入', 'API access'));
  const state = useLoad(signal => api.buyerKey(signal));
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [confirm, setConfirm] = useState(false);
  const mutate = async (revoke: boolean) => {
    setBusy(true); setError(undefined);
    try {
      if (revoke) { await api.revokeBuyerKey(); setSecret(''); setConfirm(false); }
      else setSecret((await api.createBuyerKey()).secret);
    } catch (failure) { setError(failure); }
    finally { state.reload(); setBusy(false); }
  };
  const key = state.data?.key;
  const base = `${window.location.origin}/api/ownline/v1/numbers`;
  const example = `curl -H "Authorization: Bearer $OWNLINE_API_KEY" "${base}"\n\ncurl -H "Authorization: Bearer $OWNLINE_API_KEY" "${base}/$LEASE_ID/events?limit=30"`;
  return <>
    <PageHead eyebrow={L('账户', 'Account')} title={L('API 接入', 'API access')} lead={L('通过服务端查询自己在本店的在租号码，或在收到短信时获得通知。', 'List your active rentals in this shop or get notified when a message arrives.')} />
    <Panel title={L('只读密钥', 'Read-only API key')}>
      {state.loading ? <Loading /> : state.error ? <ErrorBox error={state.error} onRetry={state.reload} /> : key ? <div className="ol-row">
        <code>•••• {key.suffix}</code><span>{L('创建于', 'Created')} {formatTime(key.createdAt)}</span>
        <Button size="sm" variant="danger" disabled={busy} onClick={() => setConfirm(true)}>{L('撤销密钥', 'Revoke key')}</Button>
      </div> : <Button disabled={busy} onClick={() => void mutate(false)}>{L('创建密钥', 'Create key')}</Button>}
      {secret && <Notice tone="warn"><b>{L('现在保存密钥。离开页面后只能查看末六位。', 'Save this key now. Only its last six characters will be visible after you leave.')}</b><p><code style={{ overflowWrap: 'anywhere' }}>{secret}</code></p><CopyButton text={secret} label={L('复制密钥', 'Copy key')} /></Notice>}
      {!!error && <ErrorBox error={error} />}
    </Panel>
    <Panel title={L('查询号码和收件事件', 'Query numbers and receipt events')}>
      <p>{L('在服务端把密钥存入 OWNLINE_API_KEY 环境变量。先查询号码，再把返回的 leaseId 赋给 LEASE_ID。', 'Set OWNLINE_API_KEY on your server. List your numbers first, then set LEASE_ID to a returned leaseId.')}</p>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><code>{example}</code></pre>
      <p>{L('事件按接收时间从新到旧排列，包含 messageId、leaseId 和 receivedAt。翻页时将 data.nextCursor 作为 cursor 参数传入，直到其值为 null。', 'Events are newest first and contain messageId, leaseId and receivedAt. Pass data.nextCursor as cursor on the next request until it is null.')}</p>
    </Panel>
    <Panel title={L('Webhook 收件通知', 'Webhook receipt notifications')}><p>{L('添加 Webhook，选择「仅收件事件」并验证地址。每条通知带有 sms.received 类型和上述三个字段。用 Webhook 密钥对原始请求体计算 HMAC-SHA256，核对 X-Signature 后按 messageId 去重。', 'Add a Webhook, choose Receipt event only and verify the destination. Each notification has type sms.received and the three event fields above. Verify X-Signature against the HMAC-SHA256 of the raw body using the Webhook secret, then deduplicate by messageId.')}</p>
      <a href="/app/forwarding">{L('配置收件通知', 'Configure receipt notifications')}</a></Panel>
    {confirm && <Modal title={L('撤销密钥？', 'Revoke this key?')} onClose={() => setConfirm(false)} footer={<><Button variant="ghost" onClick={() => setConfirm(false)}>{L('取消', 'Cancel')}</Button><Button variant="danger" disabled={busy} onClick={() => void mutate(true)}>{L('确认撤销', 'Confirm revocation')}</Button></>}><p>{L('使用此密钥的程序将立即无法查询。', 'Applications using this key will immediately lose API access.')}</p></Modal>}
  </>;
}
