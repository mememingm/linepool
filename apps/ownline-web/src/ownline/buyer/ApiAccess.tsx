import { useState, type ReactNode } from 'react';
import { KeyRound, PlayCircle, ShieldCheck, Webhook } from 'lucide-react';
import { OwnlineApiError, api } from '../api';
import { Button, CopyButton, ErrorBox, LinkButton, Loading, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { PageHead, Panel, Pill, Segmented } from '../console/kit';
import { L } from '../i18n';
import './api.css';

type Lang = 'curl' | 'python' | 'node';

/** Key-panel failures that need a page-specific explanation instead of the generic error code. */
function keyProblem(error: unknown) {
  if (!(error instanceof OwnlineApiError)) return null;
  if (error.status === 403) return L('只有本店的买家账号可以使用 API。代理或管理员账号请改用买家账号登录本店。', 'Only buyer accounts of this shop can use the API. Sign in to this shop with a buyer account.');
  if (error.status === 404 && error.code === 'NOT_FOUND') return L('API 接入暂未在本站开放，请稍后再试或联系客服。', 'API access is not enabled on this site yet. Try again later or contact support.');
  if (error.code === 'API_KEY_EXISTS') return L('已有一把密钥。请先撤销它，再创建新的。', 'A key already exists. Revoke it before creating a new one.');
  return null;
}

function KeyError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const text = keyProblem(error);
  return text ? <Notice tone="bad">{text}</Notice> : <ErrorBox error={error} onRetry={onRetry} />;
}

/** Code block with a copy action; lines containing `mark` get the verification-code highlight. */
function CodeBlock({ code, mark, head }: { code: string; mark?: string; head?: ReactNode }) {
  return <div className="oa-code">
    <div className="oa-code-head">{head ?? <span />}<CopyButton text={code} /></div>
    <pre><code>{code.split('\n').map((line, index) => <span key={index} className={mark && line.includes(mark) ? 'oa-hl' : undefined}>{line}{'\n'}</span>)}</code></pre>
  </div>;
}

function snippets(base: string): Record<Lang, string> {
  return {
    curl: `# 1. ${L('查询在租号码，记下 leaseId', 'List your rentals and note a leaseId')}
curl -s "${base}/numbers" \\
  -H "Authorization: Bearer $OWNLINE_API_KEY"

# 2. ${L('读取最新一条短信（含验证码）', 'Read the latest message (with its code)')}
curl -s "${base}/numbers/$LEASE_ID/events?limit=1" \\
  -H "Authorization: Bearer $OWNLINE_API_KEY"`,
    python: `import os, time, requests

BASE = "${base}"
HEAD = {"Authorization": f"Bearer {os.environ['OWNLINE_API_KEY']}"}

def get(path, **params):
    return requests.get(BASE + path, headers=HEAD, params=params, timeout=10).json()["data"]

lease = get("/numbers")["items"][0]
latest = get(f"/numbers/{lease['leaseId']}/events", limit=1)["items"]
seen = latest[0]["messageId"] if latest else None

# ${L('在这里让对方网站向 lease["number"] 发送验证码', 'Trigger the code to lease["number"] here')}

for _ in range(24):  # ${L('每 5 秒查一次，最多 2 分钟', 'poll every 5 s, up to 2 minutes')}
    items = get(f"/numbers/{lease['leaseId']}/events", limit=1)["items"]
    if items and items[0]["messageId"] != seen:
        print(items[0]["code"] or items[0]["body"])
        break
    time.sleep(5)`,
    node: `const BASE = "${base}";
const headers = { Authorization: \`Bearer \${process.env.OWNLINE_API_KEY}\` };
const get = async path => (await (await fetch(BASE + path, { headers })).json()).data;

const [lease] = (await get("/numbers")).items;
const events = \`/numbers/\${lease.leaseId}/events?limit=1\`;
const seen = (await get(events)).items[0]?.messageId;

// ${L('在这里让对方网站向 lease.number 发送验证码', 'Trigger the code to lease.number here')}

for (let i = 0; i < 24; i++) { // ${L('每 5 秒查一次，最多 2 分钟', 'poll every 5 s, up to 2 minutes')}
  const [latest] = (await get(events)).items;
  if (latest && latest.messageId !== seen) { console.log(latest.code ?? latest.body); break; }
  await new Promise(resolve => setTimeout(resolve, 5000));
}`,
  };
}

const eventsSample = `{
  "data": {
    "items": [
      {
        "messageId": "a83d5c1e-…",
        "leaseId": "6f1c2b90-…",
        "receivedAt": "2026-11-18T09:12:44.512Z",
        "sender": "22395",
        "body": "Your verification code is 482913",
        "code": "482913"
      }
    ],
    "nextCursor": "eyJhdCI6…"
  }
}`;

const webhookSample = `{
  "type": "sms.received",
  "messageId": "a83d5c1e-…",
  "leaseId": "6f1c2b90-…",
  "receivedAt": "2026-11-18T09:12:44.512Z",
  "sender": "22395",
  "body": "Your verification code is 482913",
  "code": "482913"
}`;

const verifySample = `import express from "express";
import { createHmac, timingSafeEqual } from "node:crypto";

const app = express();
app.post("/ownline", express.raw({ type: "application/json" }), (req, res) => {
  const timestamp = req.get("X-Timestamp") ?? "";
  // ${L('拒绝 5 分钟以前的请求，防止重放', 'reject requests older than 5 minutes to stop replays')}
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return res.sendStatus(401);
  const expected = "sha256=" + createHmac("sha256", process.env.OWNLINE_WEBHOOK_SECRET)
    .update(timestamp + "." + req.body).digest("hex");
  const got = req.get("X-Signature") ?? "";
  if (got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
    return res.sendStatus(401);
  }
  const event = JSON.parse(req.body);   // ${L('按 event.messageId 去重', 'deduplicate by event.messageId')}
  console.log(event.code ?? event.body);
  res.sendStatus(204);
});`;

type TryResult = { status: number; json: unknown; ms: number };
type TryNumber = { leaseId: string; number: string };

/** Calls the public API with the pasted key, exactly as a customer's server would. */
async function callWithKey(path: string, secret: string): Promise<TryResult> {
  const started = performance.now();
  const response = await fetch(`/api/ownline/v1${path}`, { headers: { Accept: 'application/json', Authorization: `Bearer ${secret.trim()}` }, credentials: 'omit' });
  const text = await response.text();
  let json: unknown = text;
  try { json = JSON.parse(text); } catch { /* keep raw text */ }
  return { status: response.status, json, ms: Math.round(performance.now() - started) };
}

function Tester({ initial }: { initial: string }) {
  const [secret, setSecret] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TryResult>();
  const [numbers, setNumbers] = useState<TryNumber[]>();
  const [failed, setFailed] = useState(false);
  const run = async (path: string, list = false) => {
    setBusy(true); setFailed(false);
    try {
      const next = await callWithKey(path, secret);
      setResult(next);
      if (list) {
        const items = (next.json as { data?: { items?: TryNumber[] } })?.data?.items;
        setNumbers(next.status === 200 && Array.isArray(items) ? items : undefined);
      }
    } catch { setFailed(true); }
    finally { setBusy(false); }
  };
  const latest = (result?.json as { data?: { items?: { code?: string | null }[] } })?.data?.items?.[0];
  const ready = /^ol_[A-Za-z0-9_-]{43}$/.test(secret.trim());
  return <div className="oa-try">
    <label className="oa-try-key">
      <span>{L('密钥', 'API key')}</span>
      <input value={secret} onChange={event => setSecret(event.target.value)} placeholder="ol_…" spellCheck={false} autoComplete="off" aria-label={L('粘贴密钥', 'Paste your key')} />
      <Button disabled={busy || !ready} onClick={() => void run('/numbers', true)}>{L('查询我的号码', 'List my numbers')}</Button>
    </label>
    {!ready && <p className="oa-note">{L('粘贴完整密钥（ol_ 开头）后即可在这里实际调用一次，请求直接发到上面的接口地址。', 'Paste the full key (starting with ol_) to make a real call to the endpoint above.')}</p>}
    {numbers && (numbers.length ? <div className="oa-try-numbers">
      <span>{L('选一个号码，读取它的最新短信：', 'Pick a number to read its latest messages:')}</span>
      {numbers.map(item => <Button key={item.leaseId} size="sm" variant="ghost" disabled={busy} onClick={() => void run(`/numbers/${item.leaseId}/events?limit=3`)}>{formatPhone(item.number)}</Button>)}
    </div> : <p className="oa-note">{L('密钥有效，但当前没有在租号码。租用号码后即可读取短信。', 'The key works, but you have no active rentals yet.')}</p>)}
    {failed && <Notice tone="bad">{L('请求没有发出去，请检查网络后重试。', 'The request could not be sent; check your connection and retry.')}</Notice>}
    {result && <>
      {latest?.code && <div className="oa-try-code"><span>{L('最新验证码', 'Latest code')}</span><strong>{latest.code}</strong><CopyButton text={latest.code} label={L('复制验证码', 'Copy code')} /></div>}
      <CodeBlock code={typeof result.json === 'string' ? result.json : JSON.stringify(result.json, null, 2)} mark='"code": "'
        head={<span className="oa-try-status" data-ok={result.status < 300 || undefined}>HTTP {result.status} · {result.ms} ms</span>} />
    </>}
  </div>;
}

export function ApiAccessPage() {
  useTitle(L('API 接入', 'API access'));
  const state = useLoad(signal => api.buyerKey(signal));
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [confirm, setConfirm] = useState(false);
  const [lang, setLang] = useState<Lang>('curl');
  const mutate = async (revoke: boolean) => {
    setBusy(true); setError(undefined);
    try {
      if (revoke) { await api.revokeBuyerKey(); setSecret(''); setConfirm(false); }
      else setSecret((await api.createBuyerKey()).secret);
    } catch (failure) { setError(failure); }
    finally { state.reload(); setBusy(false); }
  };
  const key = state.data?.key;
  const base = `${window.location.origin}/api/ownline/v1`;

  return <div className="oa-page">
    <PageHead eyebrow={L('账户', 'Account')} title={L('API 接入', 'API access')}
      lead={L('让你的程序直接读取号码收到的短信和验证码，不用再打开网页复制。', 'Let your own program read the messages and codes your numbers receive, without opening this site.')} />

    <section className="oa-key-card" aria-label={L('只读密钥', 'Read-only API key')}>
      <div className="oa-key-icon"><KeyRound size={20} aria-hidden="true" /></div>
      <div className="oa-key-main">
        <h2>{L('只读密钥', 'Read-only API key')}</h2>
        {state.loading ? <Loading /> : state.error ? <KeyError error={state.error} onRetry={state.reload} /> : key ? <>
          <p className="oa-key-value"><code>ol_••••••••••{key.suffix}</code><Pill tone="ok">{L('有效', 'Active')}</Pill></p>
          <p className="oa-note">{L('创建于', 'Created')} {formatTime(key.createdAt)}{L('。完整密钥只在创建时显示一次。', '. The full key was shown only once, when it was created.')}</p>
        </> : <p className="oa-note">{L('还没有密钥。创建后把它放在你服务器的环境变量里，不要写进网页或手机 App。', 'No key yet. After creating one, keep it in an environment variable on your server, never in a web page or mobile app.')}</p>}
        <ul className="oa-scope">
          <li><ShieldCheck size={14} aria-hidden="true" />{L('只读，不能购买、续费或改动账户', 'Read only; cannot buy, renew or change your account')}</li>
          <li><ShieldCheck size={14} aria-hidden="true" />{L('只能看你在本店的在租号码', 'Only your active rentals in this shop')}</li>
          <li><ShieldCheck size={14} aria-hidden="true" />{L('能读取短信正文和验证码', 'Can read message text and codes')}</li>
        </ul>
      </div>
      <div className="oa-key-actions">
        {!state.loading && !state.error && (key
          ? <Button variant="danger" size="sm" disabled={busy} onClick={() => setConfirm(true)}>{L('撤销密钥', 'Revoke key')}</Button>
          : <Button disabled={busy} onClick={() => void mutate(false)}>{busy ? L('正在创建…', 'Creating…') : L('创建密钥', 'Create key')}</Button>)}
      </div>
      {secret && <div className="oa-secret" role="status">
        <b>{L('现在复制并保存这把密钥，离开页面后只能看到末六位。', 'Copy and store this key now. Only its last six characters stay visible.')}</b>
        <div className="oa-secret-row"><code>{secret}</code><CopyButton text={secret} label={L('复制密钥', 'Copy key')} /></div>
      </div>}
      {!!error && <div className="oa-key-error"><KeyError error={error} /></div>}
    </section>

    <div className="oa-grid">
      <Panel title={L('三步读到验证码', 'Get a code in three steps')} desc={`${L('接口地址', 'Base URL')} ${base}`}>
        <ol className="oa-steps">
          <li><b>{L('保存密钥', 'Store the key')}</b><p>{L('把密钥设为服务器环境变量 OWNLINE_API_KEY，每次请求带上 Authorization: Bearer 密钥。', 'Set it as OWNLINE_API_KEY on your server and send it as Authorization: Bearer <key>.')}</p></li>
          <li><b>{L('查询号码', 'List numbers')}</b><p>{L('GET /numbers 返回你的在租号码，每个号码带一个 leaseId。', 'GET /numbers returns your active rentals, each with a leaseId.')}</p></li>
          <li><b>{L('读取短信', 'Read messages')}</b><p>{L('GET /numbers/{leaseId}/events 按时间从新到旧返回短信。code 是识别出的验证码，没识别到时为 null，可改读 body。', 'GET /numbers/{leaseId}/events returns messages newest first. code is the recognized code, or null — then read body.')}</p></li>
        </ol>
        <CodeBlock code={snippets(base)[lang]} head={<Segmented label={L('代码语言', 'Language')} value={lang} onChange={setLang}
          options={[{ value: 'curl', label: 'curl' }, { value: 'python', label: 'Python' }, { value: 'node', label: 'Node.js' }]} />} />
      </Panel>

      <Panel title={L('返回示例', 'Sample response')} desc="GET /numbers/{leaseId}/events">
        <CodeBlock code={eventsSample} mark='"code"' />
        <p className="oa-note" style={{ marginTop: 10 }}>{L('高亮的 code 就是验证码。以上为示例数据。', 'The highlighted code is the verification code. Sample data only.')}</p>
      </Panel>
    </div>

    <Panel title={<span className="oa-title"><PlayCircle size={17} aria-hidden="true" />{L('试一下', 'Try it')}</span>}
      desc={L('用你的密钥实际调用一次，确认能读到号码和验证码。', 'Make a real call with your key to confirm you can read numbers and codes.')}>
      <Tester key={secret} initial={secret} />
    </Panel>

    <div className="oa-grid">
      <Panel title={L('参数与限制', 'Parameters and limits')}>
        <table className="oa-table"><tbody>
          <tr><th>limit</th><td>{L('每页条数，1–100，默认 30', 'Page size, 1–100, default 30')}</td></tr>
          <tr><th>cursor</th><td>{L('翻页时传上一页的 data.nextCursor，为 null 表示没有更多', 'Pass the previous data.nextCursor; null means no more pages')}</td></tr>
          <tr><th>{L('可读范围', 'Scope')}</th><td>{L('已付费且仍在租期内的号码。到期或进入保留期后不能再读取', 'Paid rentals that are still active. Expired or held numbers cannot be read')}</td></tr>
          <tr><th>{L('轮询', 'Polling')}</th><td>{L('建议每 5 秒查一次 limit=1；要实时收到请用下方 Webhook', 'Poll limit=1 every 5 seconds; use the Webhook below for instant delivery')}</td></tr>
        </tbody></table>
      </Panel>
      <Panel title={L('错误码', 'Errors')} desc={L('错误时返回 {"error":{"code":"…"}}', 'Errors return {"error":{"code":"…"}}')}>
        <table className="oa-table"><tbody>
          <tr><th>401 UNAUTHENTICATED</th><td>{L('密钥缺失、写错或已撤销；或在别的店铺域名下使用', 'Missing, wrong or revoked key, or used on another shop\'s domain')}</td></tr>
          <tr><th>404 LEASE_NOT_FOUND</th><td>{L('leaseId 不是你的，或号码已到期', 'The leaseId is not yours, or the rental has ended')}</td></tr>
          <tr><th>400 VALIDATION_ERROR</th><td>{L('limit 超出范围或 cursor 无效', 'limit out of range or invalid cursor')}</td></tr>
        </tbody></table>
      </Panel>
    </div>

    <Panel title={<span className="oa-title"><Webhook size={17} aria-hidden="true" />{L('实时推送（Webhook）', 'Instant push (Webhook)')}</span>}
      desc={L('不想轮询时，可以让我们在收到短信的同时把 JSON 推送到你的服务器。', 'Instead of polling, we can POST JSON to your server as soon as a message arrives.')}
      action={<LinkButton href="/app/forwarding" variant="ghost" size="sm">{L('去添加 Webhook', 'Add a Webhook')}</LinkButton>}>
      <ol className="oa-steps oa-steps-row">
        <li><b>{L('添加地址', 'Add a URL')}</b><p>{L('在「转发」里添加 Webhook，内容选「JSON 事件」，完成地址验证。', 'In Forwarding, add a Webhook, choose JSON event and verify the URL.')}</p></li>
        <li><b>{L('核对签名', 'Check the signature')}</b><p>{L('用 Webhook 密钥对「X-Timestamp + . + 原始请求体」计算 HMAC-SHA256，与 X-Signature 比较；超过 5 分钟的时间戳直接拒绝。', 'Compute HMAC-SHA256 of “X-Timestamp + . + raw body” with the Webhook secret and compare with X-Signature; reject timestamps older than 5 minutes.')}</p></li>
        <li><b>{L('返回 2xx', 'Reply 2xx')}</b><p>{L('非 2xx 会稍后重发，同一条短信可能收到多次，请按 messageId 去重。', 'Non-2xx responses are retried, so deduplicate by messageId.')}</p></li>
      </ol>
      <div className="oa-grid oa-grid-tight">
        <CodeBlock code={webhookSample} mark='"code"' head={<span className="oa-code-label">{L('推送内容', 'Payload')}</span>} />
        <CodeBlock code={verifySample} head={<span className="oa-code-label">{L('Node.js 校验示例', 'Node.js verification')}</span>} />
      </div>
    </Panel>

    {confirm && <Modal title={L('撤销密钥？', 'Revoke this key?')} onClose={() => setConfirm(false)} footer={<><Button variant="ghost" onClick={() => setConfirm(false)}>{L('取消', 'Cancel')}</Button><Button variant="danger" disabled={busy} onClick={() => void mutate(true)}>{L('确认撤销', 'Confirm revocation')}</Button></>}><p>{L('使用此密钥的程序将立即无法读取。之后可以再创建一把新密钥。', 'Programs using this key lose access immediately. You can create a new key afterwards.')}</p></Modal>}
  </div>;
}
