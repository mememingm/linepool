import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, errorText } from '../../lib/api';
import { L } from '../../lib/i18n';
import { dateText } from '../../lib/format';
import { CopyButton } from '../../design/CodeCard';
import { Dialog, Segmented, SkeletonRows } from '../../design/feedback';
import { Button, Label, Notice } from '../../design/primitives';
import { ConsoleShell } from './ConsoleShell';
import { PageHead } from './PageHead';

/** Buyer API (backend 068/070): one revocable key per account, read-only access to the buyer's own paid rentals. */
type Lang = 'curl' | 'python' | 'node';

export function ApiAccess() {
  return <ConsoleShell>{() => <ApiBody />}</ConsoleShell>;
}

function ApiBody() {
  const client = useQueryClient();
  const state = useQuery({ queryKey: ['buyer-key'], queryFn: ({ signal }) => api.buyerKey(signal), retry: false });
  const [secret, setSecret] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [lang, setLang] = useState<Lang>('curl');
  const create = useMutation({ mutationFn: api.createBuyerKey, onSuccess: value => { setSecret(value.secret); client.setQueryData(['buyer-key'], { key: value.key }); } });
  const revoke = useMutation({ mutationFn: api.revokeBuyerKey, onSuccess: () => { setSecret(null); client.setQueryData(['buyer-key'], { key: null }); } });
  const key = state.data?.key ?? null;
  const base = `${window.location.origin}/api/ownline/v1`;

  return (
    <div className="dx-page dx-console__main" style={{ maxWidth: 1040 }}>
      <PageHead label={L('API 接入', 'API')} title={L('用程序取验证码', 'Fetch codes from code')}
        description={L('给开发者：用你自己的密钥读取在租号码和收到的短信，只读、只看你自己的号码。', 'For developers: read your rented numbers and their texts with your own key. Read-only, your numbers only.')} />

      <section className="dx-panel">
        <header className="dx-panel__head"><span className="dx-label">{L('API 密钥', 'API key')}</span></header>
        <div className="dx-panel__body">
          {state.isPending ? <SkeletonRows rows={1} height={48} /> : null}
          {state.isError ? <Notice role="alert">{errorText(state.error)}</Notice> : null}
          {state.isSuccess && !key ? (
            <>
              <p style={{ margin: 0 }}>{L('还没有密钥。创建后完整密钥只显示一次，请马上存到你的服务器环境变量里。', 'No key yet. The full key is shown once after creation; store it on your server right away.')}</p>
              <Button onClick={() => create.mutate()} disabled={create.isPending} style={{ alignSelf: 'flex-start' }}>{create.isPending ? L('正在创建', 'Creating') : L('创建密钥', 'Create key')}</Button>
            </>
          ) : null}
          {key ? (
            <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="dx-numeral-m dx-mono">ol_…{key.suffix}</span>
              <span className="dx-muted">{L(`${dateText(key.createdAt)} 创建`, `Created ${dateText(key.createdAt)}`)}</span>
              <Button variant="outline" onClick={() => setConfirm(true)} disabled={revoke.isPending}>{L('作废', 'Revoke')}</Button>
            </div>
          ) : null}
          {secret ? (
            <Notice tone="signal" role="status">
              <span style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <strong>{L('完整密钥 · 只显示这一次', 'Full key · shown once')}</strong>
                <span className="dx-mono" style={{ overflowWrap: 'anywhere' }}>{secret}</span>
                <CopyButton text={secret} className="dx-btn--outline" label={L('复制密钥', 'Copy key')} />
              </span>
            </Notice>
          ) : null}
          {create.isError ? <Notice role="alert">{errorText(create.error)}</Notice> : null}
          {revoke.isError ? <Notice role="alert">{errorText(revoke.error)}</Notice> : null}
        </div>
      </section>

      <section className="dx-panel">
        <header className="dx-panel__head">
          <span className="dx-label">{L('三步取到验证码', 'Three steps to a code')}</span>
          <Segmented label={L('语言', 'Language')} value={lang} onChange={setLang} options={[{ value: 'curl', label: 'curl' }, { value: 'python', label: 'Python' }, { value: 'node', label: 'Node.js' }]} />
        </header>
        <div className="dx-panel__body">
          <ol className="dx-checklist">
            <li>{L('把密钥存为服务器环境变量 DUPLEX_API_KEY，每次请求带上 Authorization: Bearer 密钥。', 'Store the key as DUPLEX_API_KEY and send it as Authorization: Bearer <key>.')}</li>
            <li>{L('查询在租号码，记下 leaseId。', 'List your rentals and note a leaseId.')}</li>
            <li>{L('读取这个号码最新的短信，code 字段是识别出的验证码。', 'Read its latest texts; the code field is the recognized code.')}</li>
          </ol>
          <pre className="dx-code dx-mono" style={{ margin: 0, overflowX: "auto", whiteSpace: "pre" }}><code>{sample(lang, base)}</code></pre>
          <CopyButton text={sample(lang, base)} className="dx-btn--outline" label={L('复制代码', 'Copy code')} />
        </div>
      </section>

      <section className="dx-panel">
        <header className="dx-panel__head"><span className="dx-label">{L('接口', 'Endpoints')}</span></header>
        <div className="dx-panel__body">
          <Endpoint path="GET /api/ownline/v1/numbers" text={L('你正在租期内的号码：leaseId、number、expiresAt。保号中和已到期的号码不返回。', 'Numbers in a paid term: leaseId, number, expiresAt. Kept or ended numbers are not listed.')} />
          <Endpoint path="GET /api/ownline/v1/numbers/{leaseId}/events" text={L('这个号码收到的短信，新的在前：messageId、receivedAt、sender、body、code。', 'Texts for that number, newest first: messageId, receivedAt, sender, body, code.')} />
          <p className="dx-muted" style={{ margin: 0, fontSize: 14 }}>{L('两个接口都支持 limit（默认 20）和 cursor 翻页，返回 nextCursor。', 'Both accept limit (default 20) and cursor, and return nextCursor.')}</p>
          <Label>{L('错误', 'Errors')}</Label>
          <ul className="dx-checklist">
            <li><span className="dx-mono">401 UNAUTHENTICATED</span> — {L('密钥不对或已作废', 'Missing, wrong or revoked key')}</li>
            <li><span className="dx-mono">404 LEASE_NOT_FOUND</span> — {L('不是你的号码，或已不在租期内', 'Not your number, or not in a paid term')}</li>
            <li><span className="dx-mono">400 VALIDATION_ERROR</span> — {L('参数或 cursor 格式不对', 'Bad parameter or cursor')}</li>
          </ul>
          <p className="dx-muted" style={{ margin: 0, fontSize: 14 }}>{L('想要实时推送？在', 'Want pushes instead?')} <Link to="/app/forwarding">{L('验证码转发', 'Forwarding')}</Link> {L('里添加 Webhook，选"JSON 事件"。', 'add a webhook and choose “JSON event”.')}</p>
        </div>
      </section>

      <Dialog open={confirm} onClose={() => setConfirm(false)} title={L('作废这个密钥？', 'Revoke this key?')}
        footer={<><Button variant="outline" onClick={() => setConfirm(false)}>{L('取消', 'Cancel')}</Button><Button onClick={() => { setConfirm(false); revoke.mutate(); }}>{L('作废', 'Revoke')}</Button></>}>
        <p style={{ margin: 0 }}>{L('作废后用它的程序会立刻收到 401，可以再创建新的密钥。', 'Programs using it get 401 immediately. You can create a new key afterwards.')}</p>
      </Dialog>
    </div>
  );
}

function Endpoint({ path, text }: { path: string; text: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span className="dx-mono" style={{ overflowWrap: 'anywhere' }}>{path}</span>
      <span className="dx-muted" style={{ fontSize: 14 }}>{text}</span>
    </div>
  );
}

function sample(lang: Lang, base: string) {
  if (lang === 'python') return `import os, requests

BASE = "${base}"
HEAD = {"Authorization": f"Bearer {os.environ['DUPLEX_API_KEY']}"}

numbers = requests.get(f"{BASE}/numbers", headers=HEAD).json()["data"]["items"]
lease_id = numbers[0]["leaseId"]
events = requests.get(f"{BASE}/numbers/{lease_id}/events", params={"limit": 1}, headers=HEAD).json()["data"]["items"]
print(events[0]["code"] if events else "no messages yet")`;
  if (lang === 'node') return `const BASE = '${base}';
const headers = { Authorization: \`Bearer \${process.env.DUPLEX_API_KEY}\` };

const numbers = (await (await fetch(\`\${BASE}/numbers\`, { headers })).json()).data.items;
const leaseId = numbers[0].leaseId;
const events = (await (await fetch(\`\${BASE}/numbers/\${leaseId}/events?limit=1\`, { headers })).json()).data.items;
console.log(events[0]?.code ?? 'no messages yet');`;
  return `# 1. ${L('查询在租号码，记下 leaseId', 'List your rentals and note a leaseId')}
curl -s "${base}/numbers" \\
  -H "Authorization: Bearer $DUPLEX_API_KEY"

# 2. ${L('读取最新一条短信', 'Read the latest text')}
curl -s "${base}/numbers/$LEASE_ID/events?limit=1" \\
  -H "Authorization: Bearer $DUPLEX_API_KEY"`;
}
