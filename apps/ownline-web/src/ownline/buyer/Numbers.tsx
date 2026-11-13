import { useEffect, useState, type CSSProperties } from 'react';
import type { OwnlineLease, OwnlineMessage } from '@linepool/contracts/ownline';
import { api, errorText, OwnlineApiError } from '../api';
import { Badge, Button, Card, CopyButton, Empty, ErrorBox, LinkButton, Loading, Modal, Notice, daysLeft, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { QuotaLine, isExhausted } from './Quota';

export function leaseBadge(lease: Pick<OwnlineLease, 'status' | 'expiresAt' | 'holdUntil'>) {
  if (lease.status === 'ACTIVE') {
    const left = daysLeft(lease.expiresAt);
    return left <= 3 ? <Badge tone="warn">{left <= 0 ? '今天到期' : `${left} 天后到期`}</Badge> : <Badge tone="good">使用中</Badge>;
  }
  if (lease.status === 'HELD') return <Badge tone="warn">已到期 · 保留中</Badge>;
  return <Badge>已回收</Badge>;
}

export function NumbersPage() {
  useTitle('我的号码');
  const leases = useLoad(signal => api.leases(signal), [], 30000);
  const list = leases.data ?? [];
  return <main className="ol-main">
    <div className="ol-page-head"><div><h1>我的号码</h1><p>租期内号码收到的所有短信都在这里。</p></div><LinkButton href="/buy" variant="ghost">挑新号码</LinkButton></div>
    {leases.error ? <ErrorBox error={leases.error} onRetry={leases.reload} /> : leases.loading && !leases.data ? <Loading /> :
      !list.length ? <Card><Empty title="你还没有号码"><LinkButton href="/buy">去挑一个号码</LinkButton></Empty></Card> :
      <div className="ol-grid ol-grid-2">{list.map((lease, index) => <a key={lease.id} href={`/app/numbers/${lease.id}`} className="ol-card ol-lease" style={{ '--i': index } as CSSProperties}>
        <div className="ol-row" style={{ justifyContent: 'space-between' }}><span className="ol-number" style={{ fontSize: 24 }}>{formatPhone(lease.number)}</span>{leaseBadge(lease)}</div>
        <div className="ol-row ol-muted" style={{ fontSize: 13, justifyContent: 'space-between' }}>
          <span>{lease.status === 'HELD' ? `保留到 ${formatTime(lease.holdUntil)}` : `到期 ${formatTime(lease.expiresAt)}`}</span>
          {lease.unread > 0 && <Badge tone="info">{lease.unread} 条未读</Badge>}</div>
        <QuotaLine quota={lease.quota} compact />
        {isExhausted(lease.quota) && lease.status !== 'RELEASED' && <Notice tone="bad">额度已用完，请购买叠加包</Notice>}
      </a>)}</div>}
  </main>;
}

export function NumberDetailPage({ leaseId, balance, onPointsChanged }: { leaseId: string; balance: number; onPointsChanged: () => void }) {
  const detail = useLoad(signal => api.lease(leaseId, signal), [leaseId], 30000);
  const [messages, setMessages] = useState<OwnlineMessage[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const first = useLoad(signal => api.messages(leaseId, null, signal), [leaseId], 10000);
  const [modal, setModal] = useState<'renew' | 'pack' | null>(null);
  const [toast, setToast] = useState('');
  useTitle(detail.data ? formatPhone(detail.data.lease.number) : '号码详情');
  useEffect(() => {
    if (!first.data) return;
    setMessages(current => {
      const fresh = first.data!.items;
      const older = current.filter(item => !fresh.some(row => row.id === item.id) && fresh.length && item.receivedAt < fresh[fresh.length - 1]!.receivedAt);
      return [...fresh, ...older];
    });
    setCursor(current => current ?? first.data!.nextCursor);
  }, [first.data]);
  useEffect(() => {
    const unread = (first.data?.items ?? []).filter(item => !item.readAt).map(item => item.id);
    if (unread.length) void api.markRead(leaseId, unread).catch(() => undefined);
  }, [first.data, leaseId]);
  const loadOlder = async () => {
    if (!cursor) return;
    const next = await api.messages(leaseId, cursor);
    setMessages(current => [...current, ...next.items.filter(item => !current.some(row => row.id === item.id))]);
    setCursor(next.nextCursor);
  };
  if (detail.error) return <main className="ol-main"><ErrorBox error={detail.error} onRetry={detail.reload} /><p style={{ marginTop: 12 }}><a href="/app">回到我的号码</a></p></main>;
  if (!detail.data) return <main className="ol-main"><Loading /></main>;
  const { lease, periods, packs } = detail.data;
  const done = (text: string) => { setModal(null); setToast(text); detail.reload(); first.reload(); onPointsChanged(); window.setTimeout(() => setToast(''), 4000); };
  return <main className="ol-main">
    <div className="ol-page-head"><div><a href="/app" className="ol-muted" style={{ fontSize: 13 }}>← 我的号码</a>
      <h1 style={{ marginTop: 6, fontFamily: 'var(--ol-num)', letterSpacing: '0.03em' }}>{formatPhone(lease.number)}</h1></div>
      <div className="ol-row">{leaseBadge(lease)}
        {lease.renewable && <Button onClick={() => setModal('renew')}>续费</Button>}
        {lease.status !== 'RELEASED' && <Button variant="ghost" onClick={() => setModal('pack')}>买叠加包</Button>}</div></div>
    {toast && <div style={{ marginBottom: 14 }}><Notice tone="good">{toast}</Notice></div>}
    {lease.status === 'HELD' && <div style={{ marginBottom: 14 }}><Notice tone="warn">号码已到期，保留到 {formatTime(lease.holdUntil)}。保留期内续费可以继续使用这个号码，到期期间收到的短信不会显示。</Notice></div>}
    {lease.status === 'RELEASED' && <div style={{ marginBottom: 14 }}><Notice tone="info">号码已过保留期并被回收，下面只保留你租用期间的短信。</Notice></div>}
    {isExhausted(lease.quota) && lease.status !== 'RELEASED' && <div style={{ marginBottom: 14 }}><Notice tone="bad">额度已用完，请购买叠加包。额度用完后号码收不到新短信，只会收到运营商的提示。 <Button size="sm" variant="ghost" onClick={() => setModal('pack')}>买叠加包</Button></Notice></div>}
    <div className="ol-grid" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(260px, 1fr)', alignItems: 'start' }}>
      <Card title="收到的短信" action={<Button size="sm" variant="ghost" onClick={first.reload}>刷新</Button>}>
        {first.error ? <ErrorBox error={first.error} onRetry={first.reload} /> : first.loading && !messages.length ? <Loading /> :
          !messages.length ? <Empty title="还没有收到短信">新短信一般 1 分钟内出现，页面每 10 秒自动刷新。</Empty> :
          <div>{messages.map(message => <div key={message.id} className={`ol-msg${message.readAt ? '' : ' is-unread'}`} style={{ animationDelay: `${Math.min(messages.indexOf(message), 10) * 40}ms` }}>
            <div><div className="ol-msg-meta">{message.sender} · {formatTime(message.receivedAt)}</div><div className="ol-msg-body" style={{ marginTop: 4, overflowWrap: 'anywhere' }}>{message.body}</div></div>
            {message.code ? <div className="ol-row" style={{ alignSelf: 'center' }}><span className="ol-code">{message.code}</span><CopyButton text={message.code} /></div> : <span />}
          </div>)}
          {cursor && <div className="ol-row" style={{ justifyContent: 'center', marginTop: 12 }}><Button size="sm" variant="ghost" onClick={() => void loadOlder()}>更早的短信</Button></div>}</div>}
      </Card>
      <div className="ol-stack">
        <Card title="号码信息"><dl className="ol-kv">
          <dt>开始</dt><dd>{formatTime(lease.startedAt)}</dd>
          <dt>到期</dt><dd>{formatTime(lease.expiresAt)}</dd>
          {lease.status !== 'RELEASED' && <><dt>保留到</dt><dd>{formatTime(lease.holdUntil)}</dd></>}
        </dl><div style={{ marginTop: 14 }}><QuotaLine quota={lease.quota} /></div></Card>
        <Card title="租期记录">{periods.map(period => <div key={period.orderNo} className="ol-row" style={{ justifyContent: 'space-between', fontSize: 13, padding: '6px 0' }}>
          <span className="ol-mono">{period.orderNo}</span><span>{period.days} 天</span><span className="ol-muted">{formatTime(period.startsAt).slice(5)} → {formatTime(period.endsAt).slice(5)}</span></div>)}</Card>
        {packs.length > 0 && <Card title="叠加包">{packs.map(pack => <div key={pack.id} className="ol-row" style={{ justifyContent: 'space-between', fontSize: 13, padding: '6px 0' }}>
          <span>{pack.size} 条</span><Badge tone={pack.status === 'APPLIED' ? 'good' : pack.status === 'FAILED' ? 'bad' : 'info'}>{pack.status === 'APPLIED' ? '已到账' : pack.status === 'FAILED' ? '失败，已退积分' : '充值中'}</Badge></div>)}</Card>}
      </div>
    </div>
    {modal === 'renew' && <RenewModal lease={lease} balance={balance} onClose={() => setModal(null)} onDone={order => done(`续费成功，新的到期时间 ${formatTime(order)}`)} />}
    {modal === 'pack' && <PackModal leaseId={lease.id} balance={balance} onClose={() => setModal(null)} onDone={() => done('叠加包已提交，到账后额度会自动增加')} />}
  </main>;
}

function RenewModal({ lease, balance, onClose, onDone }: { lease: OwnlineLease; balance: number; onClose: () => void; onDone: (expiresAt: string) => void }) {
  const options = useLoad(signal => api.renewalOptions(lease.id, signal), [lease.id]);
  const [days, setDays] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const list = options.data?.options ?? [];
  const chosen = list.find(option => option.days === days) ?? list[list.length - 1];
  const submit = async () => {
    if (!chosen) return;
    setBusy(true); setError(null);
    try { const order = await api.renew(lease.id, { planDays: chosen.days, quoteVersion: chosen.quoteVersion }); onDone(order.expiresAt ?? chosen.newExpiresAt); }
    catch (failure) { setError(failure); if (failure instanceof OwnlineApiError && failure.code === 'PRICE_CHANGED') options.reload(); }
    finally { setBusy(false); }
  };
  return <Modal title={`续费 ${formatPhone(lease.number)}`} desc="续费后继续使用同一个号码" seal="续" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>取消</Button><Button disabled={busy || !chosen || !options.data?.renewable} onClick={submit}>{busy ? '正在支付…' : `支付 ${chosen?.points ?? ''} 积分`}</Button></>}>
    {options.error ? <ErrorBox error={options.error} onRetry={options.reload} /> : !options.data ? <Loading /> : !options.data.renewable ? <Notice tone="warn">这个号码已过保留期，不能再续费。</Notice> : <>
      <div className="ol-choice-grid">{list.map(option => <button key={option.days} type="button" className="ol-choice" aria-pressed={chosen?.days === option.days} onClick={() => setDays(option.days)}>
        <strong>{option.days} 天</strong><small className="ol-mono">{option.points} 积分</small><small>到期 {formatTime(option.newExpiresAt)}</small></button>)}</div>
      <p className="ol-muted" style={{ fontSize: 13 }}>续费从{lease.status === 'ACTIVE' ? '当前到期时间' : '现在'}开始计算。当前余额 {balance} 积分。</p>
    </>}
    {error ? <Notice tone="bad">{error instanceof OwnlineApiError && error.code === 'INSUFFICIENT_POINTS' ? '积分不足。内测期间积分由官方发放，请联系客服。' : errorText(error)}</Notice> : null}
  </Modal>;
}

function PackModal({ leaseId, balance, onClose, onDone }: { leaseId: string; balance: number; onClose: () => void; onDone: () => void }) {
  const packs = useLoad(signal => api.packs(signal));
  const [size, setSize] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const list = packs.data ?? [];
  const chosen = list.find(pack => pack.size === size) ?? list.find(pack => pack.points !== null);
  const submit = async () => {
    if (!chosen || chosen.points === null) return;
    setBusy(true); setError(null);
    try { await api.buyPack(leaseId, { size: chosen.size }); onDone(); } catch (failure) { setError(failure); } finally { setBusy(false); }
  };
  return <Modal title="买叠加包" desc="给这个号码增加短信额度" seal="包" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>取消</Button><Button disabled={busy || !chosen || chosen.points === null} onClick={submit}>{busy ? '正在支付…' : chosen?.points ? `支付 ${chosen.points} 积分` : '即将开放'}</Button></>}>
    {packs.error ? <ErrorBox error={packs.error} onRetry={packs.reload} /> : !packs.data ? <Loading /> : <>
      <div className="ol-choice-grid">{list.map(pack => <button key={pack.size} type="button" className="ol-choice" disabled={pack.points === null} aria-pressed={chosen?.size === pack.size} onClick={() => setSize(pack.size)}>
        <strong>{pack.size} 条</strong><small className="ol-mono">{pack.points === null ? '即将开放' : `${pack.points} 积分`}</small></button>)}</div>
      <p className="ol-muted" style={{ fontSize: 13 }}>叠加包只用于这个号码，到账后额度累加，到期不退。当前余额 {balance} 积分。</p>
    </>}
    {error ? <Notice tone="bad">{error instanceof OwnlineApiError && error.code === 'INSUFFICIENT_POINTS' ? '积分不足。内测期间积分由官方发放，请联系客服。' : errorText(error)}</Notice> : null}
  </Modal>;
}
