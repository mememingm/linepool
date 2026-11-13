import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { ArrowLeft, CalendarClock, Check, Copy, MessageSquare, PackagePlus, RefreshCw, RotateCcw, ShoppingBag, Smartphone } from 'lucide-react';
import type { OwnlineLease, OwnlineMessage } from '@linepool/contracts/ownline';
import { api, errorText, OwnlineApiError } from '../api';
import { Button, ErrorBox, Loading, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import { Chips, Empty, PageHead, Panel, Pill, Ring, SearchField, Segmented, SkeletonRows, useAgo, type ChipItem } from '../console/kit';
import type { BuyerCtx } from './BuyerShell';
import { Senders } from './Overview';
import { CodeHero, LEASE, LeaseCard, LeasePill, MessageItem, digits, last4, leaseClock, leaseKey, quotaShare, time, useCopy, type InboxMessage, type LeaseKey } from './parts';

const DAY = 86400000;

// ---------------------------------------------------------------- 我的号码
export function NumbersPage({ leases, inbox }: BuyerCtx) {
  useTitle('我的号码');
  const [filter, setFilter] = useState<'all' | LeaseKey>('all');
  const [term, setTerm] = useState('');
  const list = leases.data;
  const latest = useMemo(() => { const map = new Map<string, InboxMessage>(); for (const m of inbox.data ?? []) if (!map.has(m.leaseId)) map.set(m.leaseId, m); return map; }, [inbox.data]);
  const count = (k: LeaseKey) => list?.filter(l => leaseKey(l) === k).length ?? 0;
  const chips: ChipItem<'all' | LeaseKey>[] = [{ value: 'all', label: '全部', count: list?.length },
    ...(['active', 'soon', 'held', 'released'] as LeaseKey[]).map(k => ({ value: k, label: LEASE[k].label, count: count(k), tone: LEASE[k].tone }))];
  const d = digits(term);
  const rows = (list ?? []).filter(l => (filter === 'all' || leaseKey(l) === filter) && (!d || digits(l.number).includes(d)));
  const upcoming = (list ?? []).filter(l => l.status !== 'RELEASED').sort((a, b) => time(a.status === 'HELD' ? a.holdUntil : a.expiresAt) - time(b.status === 'HELD' ? b.holdUntil : b.expiresAt));
  const holdDays = list?.[0] ? Math.round((time(list[0].holdUntil) - time(list[0].expiresAt)) / DAY) : 7;

  return <>
    <PageHead eyebrow="号码" title="我的号码" lead="租期内号码只属于你。到期后进入保留期，保留期内续费还能继续用同一个号码。"
      actions={<a className="ol-btn ol-btn-primary ol-btn-md" href="/buy"><ShoppingBag size={15} aria-hidden="true" />挑新号码</a>} />
    <div className="oc-split">
      <Panel pad={false}>
        <div className="oc-toolbar"><Chips label="按状态筛选" items={chips} value={filter} onChange={setFilter} /><span className="oc-grow" /><SearchField value={term} onChange={setTerm} placeholder="搜索号码" /></div>
        <div className="oc-panel-body">
          {leases.error && !list ? <ErrorBox error={leases.error} onRetry={leases.reload} /> : !list ? <SkeletonRows rows={5} />
            : !list.length ? <Empty icon={Smartphone} title="你还没有号码" desc="挑一个号码，在任何 App 里用它接收验证码。" action={<a className="ol-btn ol-btn-primary ol-btn-sm" href="/buy">去挑号码</a>} />
            : !rows.length ? <Empty icon={Smartphone} title="没有符合条件的号码" />
            : <div className="ob-leases">{rows.map((l, i) => <LeaseCard key={l.id} lease={l} index={i} latest={latest.get(l.id)} />)}</div>}
        </div>
      </Panel>
      <div className="oc-sticky ob-side">
        <Panel title="到期时间线" desc="按到期先后排列">{!list ? <SkeletonRows /> : upcoming.length ? <ol className="ob-expiry">{upcoming.map(l => {
          const at = l.status === 'HELD' ? l.holdUntil : l.expiresAt;
          const left = Math.ceil((time(at) - Date.now()) / DAY);
          return <li key={l.id} data-tone={l.status === 'HELD' || left <= 3 ? 'warn' : 'ok'}><a href={`/app/numbers/${l.id}`}>
            <span className="ob-expiry-date"><b>{new Date(at).getDate()}</b><small>{new Date(at).getMonth() + 1} 月</small></span>
            <span><b className="oc-num">尾号 {last4(l.number)}</b><small>{l.status === 'HELD' ? '保留期截止，过后号码回收' : '租期结束，进入保留期'}</small></span>
            <span className="ob-expiry-left">{left <= 0 ? '今天' : `${left} 天`}</span></a></li>;
        })}</ol> : <Empty icon={CalendarClock} title="没有在用的号码" />}</Panel>
        <Panel title="号码的一生" desc="了解到期以后会发生什么">
          <ol className="ob-rules">
            <li><Seal chars="租" size={30} /><span><b>租期内</b>号码只属于你，收到的短信都在这里，可随时续费延长。</span></li>
            <li><Seal chars="留" size={30} tone="hollow" /><span><b>保留 {holdDays} 天</b>到期后号码先替你保留，期间续费可保住号码；保留期间收到的短信不会显示。</span></li>
            <li><Seal chars="收" size={30} tone="ink" /><span><b>回收</b>过了保留期号码被回收，你租用期间的短信记录仍然保留可查。</span></li>
          </ol>
        </Panel>
      </div>
    </div>
  </>;
}

// ---------------------------------------------------------------- 号码详情
export function NumberDetailPage({ leaseId, balance, onChanged }: { leaseId: string; balance: number; onChanged: () => void }) {
  const detail = useLoad(signal => api.lease(leaseId, signal), [leaseId], 30000);
  const [messages, setMessages] = useState<OwnlineMessage[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [older, setOlder] = useState(false);
  const first = useLoad(signal => api.messages(leaseId, null, signal), [leaseId], 10000);
  const [modal, setModal] = useState<'renew' | 'pack' | null>(null);
  const [toast, setToast] = useState('');
  const [only, setOnly] = useState<'all' | 'code'>('all');
  const [term, setTerm] = useState('');
  const ago = useAgo();
  const { done, copy } = useCopy();
  useTitle(detail.data ? formatPhone(detail.data.lease.number) : '号码详情');
  useEffect(() => {
    if (!first.data) return;
    setMessages(current => {
      const fresh = first.data!.items;
      const kept = current.filter(item => !fresh.some(row => row.id === item.id) && fresh.length && time(item.receivedAt) < time(fresh[fresh.length - 1]!.receivedAt));
      return [...fresh, ...kept];
    });
    setCursor(current => current ?? first.data!.nextCursor);
  }, [first.data]);
  useEffect(() => {
    const unread = (first.data?.items ?? []).filter(item => !item.readAt).map(item => item.id);
    if (unread.length) void api.markRead(leaseId, unread).catch(() => undefined);
  }, [first.data, leaseId]);
  const loadOlder = async () => {
    if (!cursor) return;
    setOlder(true);
    try {
      const next = await api.messages(leaseId, cursor);
      setMessages(current => [...current, ...next.items.filter(item => !current.some(row => row.id === item.id))]);
      setCursor(next.nextCursor);
    } finally { setOlder(false); }
  };
  if (detail.error && !detail.data) return <><ErrorBox error={detail.error} onRetry={detail.reload} /><p style={{ marginTop: 12 }}><a href="/app/numbers">回到我的号码</a></p></>;
  if (!detail.data) return <><PageHead eyebrow="号码详情" title={<span className="oc-skel" style={{ width: 280, height: 40 }} />} /><SkeletonRows rows={6} /></>;
  const { lease, periods, packs } = detail.data;
  const done2 = (text: string) => { setModal(null); setToast(text); detail.reload(); first.reload(); onChanged(); window.setTimeout(() => setToast(''), 5000); };
  const tagged: InboxMessage[] = messages.map(m => ({ ...m, leaseId: lease.id, number: lease.number }));
  const latestCode = first.data ? tagged.find(m => m.code) ?? null : undefined;
  const t = term.trim().toLowerCase();
  const rows = tagged.filter(m => (only === 'all' || m.code) && (!t || m.sender.toLowerCase().includes(t) || m.body.toLowerCase().includes(t) || (m.code ?? '').includes(t)));
  const clock = leaseClock(lease);
  const quota = quotaShare(lease);
  const exhausted = quota?.tone === 'bad';
  const totalDays = periods.reduce((s, p) => s + p.days, 0);

  return <>
    <PageHead eyebrow={<a href="/app/numbers" className="ob-back"><ArrowLeft size={13} aria-hidden="true" />我的号码</a>}
      title={<span className="ob-title-num">{formatPhone(lease.number)}</span>}
      lead={<span className="ob-lead-row"><LeasePill lease={lease} /><span>区号 {lease.area}</span><span>{clock.text}</span>{totalDays ? <span>累计租用 {totalDays} 天</span> : null}</span>}
      actions={<>
        <button type="button" className="ol-btn ol-btn-ghost ol-btn-md" onClick={() => copy(lease.number)}>{done === lease.number ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}{done === lease.number ? '已复制号码' : '复制号码'}</button>
        {lease.status !== 'RELEASED' && <Button variant="ghost" onClick={() => setModal('pack')}><PackagePlus size={15} aria-hidden="true" />买叠加包</Button>}
        {lease.renewable && <Button onClick={() => setModal('renew')}><RotateCcw size={15} aria-hidden="true" />续费</Button>}
      </>} />
    <div className="ob-notices">
      {toast && <Notice tone="good">{toast}</Notice>}
      {lease.status === 'HELD' && <Notice tone="warn">号码已到期，保留到 {formatTime(lease.holdUntil)}。保留期内续费可以继续使用这个号码，到期期间收到的短信不会显示。</Notice>}
      {lease.status === 'RELEASED' && <Notice tone="info">号码已过保留期并被回收，下面只保留你租用期间的短信。</Notice>}
      {exhausted && lease.status !== 'RELEASED' && <Notice tone="bad">额度已用完，号码收不到新短信，只会收到运营商的提示。 <Button size="sm" variant="ghost" onClick={() => setModal('pack')}>买叠加包</Button></Notice>}
    </div>
    <div className="oc-split">
      <div className="ob-main-col">
        <Panel title="验证码" desc="这个号码最新的一条" action={<span className="ob-hero-auto"><RefreshCw size={12} aria-hidden="true" />每 10 秒刷新</span>}>
          <CodeHero message={latestCode} ago={ago} showNumber={false} live={false} empty={lease.status === 'ACTIVE' ? `在 App 里填入 ${formatPhone(lease.number)} 并请求验证码，收到后会出现在这里。` : '这个号码不在租期内，不会再收到新短信。'} />
        </Panel>
        <Panel pad={false} title="收到的短信" desc={`${messages.length} 条${cursor ? '，还有更早的' : ''}`} action={<button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" onClick={first.reload}><RefreshCw size={13} aria-hidden="true" />刷新</button>}>
          <div className="oc-toolbar" style={{ marginTop: 12 }}>
            <Segmented label="类型" value={only} onChange={setOnly} options={[{ value: 'all', label: '全部' }, { value: 'code', label: '只看验证码' }]} />
            <span className="oc-grow" /><SearchField value={term} onChange={setTerm} placeholder="搜索发件方、内容或验证码" />
          </div>
          {first.error && !messages.length ? <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div>
            : first.loading && !first.data ? <div className="oc-panel-body"><SkeletonRows rows={5} /></div>
            : !rows.length ? <Empty icon={MessageSquare} title={messages.length ? '没有符合条件的短信' : '还没有收到短信'} desc={messages.length ? '换个筛选条件试试。' : '新短信一般 1 分钟内出现，页面每 10 秒自动刷新。'} />
            : <div className="oc-feed">{rows.map(m => <MessageItem key={m.id} m={m} ago={ago} fresh={!m.readAt} showNumber={false} />)}</div>}
          {cursor && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={older} onClick={() => void loadOlder()}>{older ? '正在读取…' : '更早的短信'}</Button></div>}
        </Panel>
      </div>
      <div className="oc-sticky ob-side">
        <Panel title="租期" desc={lease.status === 'ACTIVE' ? `${formatTime(lease.expiresAt)} 到期` : lease.status === 'HELD' ? `保留到 ${formatTime(lease.holdUntil)}` : '已回收'}>
          <Lifecycle lease={lease} />
          {lease.renewable && <Button size="sm" className="ob-full" onClick={() => setModal('renew')}><RotateCcw size={14} aria-hidden="true" />续费延长</Button>}
        </Panel>
        <Panel title="短信额度" desc={quota ? (quota.tone === 'bad' ? '已用完' : quota.tone === 'warn' ? '不多了，建议补充' : '充足') : '暂时查不到'}>
          <div className="ob-quota">
            <Ring value={quota?.pct ?? 0} tone={quota?.tone ?? 'mute'} size={88} label={quota ? `剩余 ${quota.remaining} / ${quota.total} 条` : '额度未知'} />
            <dl className="oc-facts"><dt>剩余</dt><dd className="oc-num">{quota ? `${quota.remaining} 条` : '—'}</dd><dt>总额</dt><dd className="oc-num">{quota ? `${quota.total} 条` : '—'}</dd>
              <dt>更新</dt><dd>{lease.quota.updatedAt ? ago(lease.quota.updatedAt) : '—'}</dd></dl>
          </div>
          <p className="ob-small">额度由运营商计数，叠加包到账后自动累加。</p>
          {lease.status !== 'RELEASED' && <Button size="sm" variant="ghost" className="ob-full" onClick={() => setModal('pack')}><PackagePlus size={14} aria-hidden="true" />买叠加包</Button>}
        </Panel>
        <Panel title="租期记录" desc={`${periods.length} 段 · 共 ${totalDays} 天`}>{periods.length ? <ol className="ob-timeline">{periods.map(p => <li key={p.orderNo} data-tone="seal">
          <span><b>{p.days} 天</b><small className="oc-mono">{p.orderNo}</small></span>
          <span className="ob-tl-amt"><small>{formatTime(p.startsAt).slice(0, 10)}</small><small>→ {formatTime(p.endsAt).slice(0, 10)}</small></span></li>)}</ol> : <p className="ob-small">暂无记录</p>}</Panel>
        {packs.length > 0 && <Panel title="叠加包" desc={`${packs.length} 次`}><ol className="ob-timeline">{packs.map(p => <li key={p.id} data-tone={p.status === 'APPLIED' ? 'ok' : p.status === 'FAILED' ? 'bad' : 'info'}>
          <span><b>{p.size} 条</b><small>{formatTime(p.createdAt)}</small></span>
          <Pill tone={p.status === 'APPLIED' ? 'ok' : p.status === 'FAILED' ? 'bad' : 'info'}>{p.status === 'APPLIED' ? '已到账' : p.status === 'FAILED' ? '失败，已退积分' : '充值中'}</Pill></li>)}</ol></Panel>}
        <Panel title="发件方" desc="谁在给这个号码发短信"><Senders messages={first.data ? tagged : undefined} /></Panel>
      </div>
    </div>
    {modal === 'renew' && <RenewModal lease={lease} balance={balance} onClose={() => setModal(null)} onDone={at => done2(`续费成功，新的到期时间 ${formatTime(at)}`)} />}
    {modal === 'pack' && <PackModal leaseId={lease.id} balance={balance} onClose={() => setModal(null)} onDone={() => done2('叠加包已提交，到账后额度会自动增加')} />}
  </>;
}

/** Start → expiry → end of hold, with a "now" marker. */
function Lifecycle({ lease }: { lease: OwnlineLease }) {
  const a = time(lease.startedAt), b = time(lease.expiresAt), c = Math.max(time(lease.holdUntil), b + 1);
  const span = c - a;
  const now = Math.min(c, Math.max(a, Date.now()));
  const activeW = (b - a) / span * 100;
  const left = lease.status === 'ACTIVE' ? Math.max(0, Math.ceil((b - Date.now()) / DAY)) : lease.status === 'HELD' ? Math.max(0, Math.ceil((c - Date.now()) / DAY)) : 0;
  return <div className="ob-life" data-state={lease.status}>
    <div className="ob-life-big"><b>{left}</b><span>天<small>{lease.status === 'ACTIVE' ? '租期剩余' : lease.status === 'HELD' ? '保留期剩余' : '已回收'}</small></span></div>
    <div className="ob-life-bar" style={{ '--a': `${activeW}%`, '--n': `${(now - a) / span * 100}%` } as CSSProperties}>
      <i className="ob-life-active" /><i className="ob-life-hold" />{lease.status !== 'RELEASED' && <span className="ob-life-now"><em>现在</em></span>}
    </div>
    <div className="ob-life-marks"><span><small>开始</small>{formatTime(lease.startedAt).slice(5, 10)}</span><span style={{ textAlign: 'center' }}><small>到期</small>{formatTime(lease.expiresAt).slice(5, 10)}</span><span style={{ textAlign: 'right' }}><small>保留截止</small>{formatTime(lease.holdUntil).slice(5, 10)}</span></div>
  </div>;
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
