import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, CalendarClock, Check, Copy, MessageSquare, PackagePlus, RefreshCw, RotateCcw, ShoppingBag, Smartphone } from 'lucide-react';
import { ownlineRenewalOptionsSchema, type OwnlineLease, type OwnlineMessage, type OwnlineRenewalOptions } from '@linepool/contracts/ownline';
import { api, errorText, idempotencyKey, OwnlineApiError } from '../api';
import { Button, ErrorBox, Loading, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import { Chips, Empty, PageHead, Panel, Pill, Ring, SearchField, Segmented, SkeletonRows, useAgo, type ChipItem } from '../console/kit';
import type { BuyerCtx } from './BuyerShell';
import { Senders } from './Overview';
import { CodeHero, LEASE, LeaseCard, LeasePill, MessageItem, digits, last4, leaseClock, leaseKey, quotaShare, time, useCopy, useRetainedMessages, type InboxMessage, type LeaseKey } from './parts';
import { monthlyEquivalent, savingsPercent } from '../plan-pricing';
import { L, plural } from '../i18n';
import { usePacks, useSiteBrand } from '../site';
import { usd } from '../money';
import { track } from '../analytics';

const DAY = 86400000;

// ---------------------------------------------------------------- 我的号码
export function NumbersPage({ leases, inbox }: BuyerCtx) {
  useTitle(L('我的号码', 'My numbers'));
  const [filter, setFilter] = useState<'all' | LeaseKey>('all');
  const [term, setTerm] = useState('');
  const list = leases.data;
  const latest = useMemo(() => { const map = new Map<string, InboxMessage>(); for (const m of inbox.data ?? []) if (!map.has(m.leaseId)) map.set(m.leaseId, m); return map; }, [inbox.data]);
  const count = (k: LeaseKey) => list?.filter(l => leaseKey(l) === k).length ?? 0;
  const chips: ChipItem<'all' | LeaseKey>[] = [{ value: 'all', label: L('全部', 'All'), count: list?.length },
    ...(['active', 'soon', 'held', 'released'] as LeaseKey[]).map(k => ({ value: k, label: LEASE[k].label, count: count(k), tone: LEASE[k].tone }))];
  const d = digits(term);
  const rows = (list ?? []).filter(l => (filter === 'all' || leaseKey(l) === filter) && (!d || digits(l.number).includes(d)));
  const upcoming = (list ?? []).filter(l => l.status !== 'RELEASED').sort((a, b) => time(a.status === 'HELD' ? a.holdUntil : a.expiresAt) - time(b.status === 'HELD' ? b.holdUntil : b.expiresAt));
  const holdDays = list?.[0] ? Math.round((time(list[0].holdUntil) - time(list[0].expiresAt)) / DAY) : 7;

  return <>
    <PageHead eyebrow={L('号码', 'Numbers')} title={L('我的号码', 'My numbers')} lead={L('租期内号码只属于你。到期后进入保留期，保留期内续费还能继续用同一个号码。', 'During the term the number is yours. After expiry it enters a grace period, and renewing then keeps the same number.')}
      actions={<a className="ol-btn ol-btn-primary ol-btn-md" href="/buy" onClick={() => track('cta_click', { button: 'pick_number', position: 'buyer_home' })}><ShoppingBag size={15} aria-hidden="true" />{L('挑新号码', 'Get a number')}</a>} />
    <div className="oc-split">
      <Panel pad={false}>
        <div className="oc-toolbar"><Chips label={L('按状态筛选', 'Filter by status')} items={chips} value={filter} onChange={setFilter} /><span className="oc-grow" /><SearchField value={term} onChange={setTerm} placeholder={L('搜索号码', 'Search numbers')} /></div>
        <div className="oc-panel-body">
          {leases.error && !list ? <ErrorBox error={leases.error} onRetry={leases.reload} /> : !list ? <SkeletonRows rows={5} />
            : !list.length ? <Empty icon={Smartphone} title={L('你还没有号码', 'You don\'t have a number yet')} desc={L('挑一个号码，在任何 App 里用它接收验证码。', 'Pick a number and use it to receive codes in any app.')} action={<a className="ol-btn ol-btn-primary ol-btn-sm" href="/buy" onClick={() => track('cta_click', { button: 'pick_number', position: 'buyer_home' })}>{L('去挑号码', 'Pick a number')}</a>} />
            : !rows.length ? <Empty icon={Smartphone} title={L('没有符合条件的号码', 'No matching numbers')} />
            : <div className="ob-leases">{rows.map((l, i) => <LeaseCard key={l.id} lease={l} index={i} latest={latest.get(l.id)} />)}</div>}
        </div>
      </Panel>
      <div className="oc-sticky ob-side">
        <Panel title={L('到期时间线', 'Expiry timeline')} desc={L('按到期先后排列', 'Soonest first')}>{!list ? <SkeletonRows /> : upcoming.length ? <ol className="ob-expiry">{upcoming.map(l => {
          const at = l.status === 'HELD' ? l.holdUntil : l.expiresAt;
          const left = Math.ceil((time(at) - Date.now()) / DAY);
          return <li key={l.id} data-tone={l.status === 'HELD' || left <= 3 ? 'warn' : 'ok'}><a href={`/app/numbers/${l.id}`}>
            <span className="ob-expiry-date"><b>{new Date(at).getDate()}</b><small>{L(`${new Date(at).getMonth() + 1} 月`, new Date(at).toLocaleDateString('en-US', { month: 'short' }))}</small></span>
            <span><b className="oc-num">{L('尾号', 'Ending')} {last4(l.number)}</b><small>{l.status === 'HELD' ? L('保留期截止，过后号码回收', 'Grace ends; the number is released after') : L('租期结束，进入保留期', 'Term ends; grace period begins')}</small></span>
            <span className="ob-expiry-left">{left <= 0 ? L('今天', 'Today') : L(`${left} 天`, `${left} d`)}</span></a></li>;
        })}</ol> : <Empty icon={CalendarClock} title={L('没有在用的号码', 'No active numbers')} />}</Panel>
        <Panel title={L('号码的一生', 'Life of a number')} desc={L('了解到期以后会发生什么', 'What happens after expiry')}>
          <ol className="ob-rules">
            <li><Seal chars="租" size={30} /><span><b>{L('租期内', 'During the term')}</b>{L('号码只属于你，收到的短信都在这里，可随时续费延长。', 'The number is yours, every message lands here, and you can renew any time.')}</span></li>
            <li><Seal chars="留" size={30} tone="hollow" /><span><b>{L(`保留 ${holdDays} 天`, `${holdDays}-day grace period`)}</b>{L('到期后号码先替你保留，期间续费可保住号码；保留期间收到的短信不会显示。', 'After expiry the number is held for you; renew to keep it. Messages received during the grace period aren\'t shown.')}</span></li>
            <li><Seal chars="收" size={30} tone="ink" /><span><b>{L('回收', 'Released')}</b>{L('过了保留期号码被回收，你租用期间的短信记录仍然保留可查。', 'After the grace period the number is released; messages from your term stay available.')}</span></li>
          </ol>
        </Panel>
      </div>
    </div>
  </>;
}

type MessageHistory = { items: OwnlineMessage[]; cursor: string | null; gap: OwnlineMessage[] | null };

function mergeMessages(head: OwnlineMessage[], tail: OwnlineMessage[]) {
  const fresh = new Set(head.map(item => item.id));
  const read = new Map(tail.filter(item => item.readAt).map(item => [item.id, item.readAt]));
  return [
    ...head.map(item => item.readAt || !read.has(item.id) ? item : { ...item, readAt: read.get(item.id)! }),
    ...tail.filter(item => !fresh.has(item.id)),
  ];
}

// ---------------------------------------------------------------- 号码详情
export function NumberDetailPage({ leaseId, userId, balance, onChanged, onRead }: { leaseId: string; userId: string; balance: number; onChanged: () => void; onRead: () => void }) {
  const detail = useLoad(signal => api.lease(leaseId, signal), [leaseId], 30000);
  const [history, setHistory] = useState<MessageHistory>({ items: [], cursor: null, gap: null });
  const { items: messages, cursor, gap } = history;
  const olderRequest = useRef<AbortController | null>(null);
  const [older, setOlder] = useState(false);
  const [olderError, setOlderError] = useState<unknown>();
  const reading = useRef(new Set<string>());
  const first = useLoad(signal => api.messages(leaseId, null, signal), [leaseId], 10000);
  const [modal, setModal] = useState<'renew' | 'pack' | 'hold' | null>(null);
  const [toast, setToast] = useState('');
  const [only, setOnly] = useState<'all' | 'code'>('all');
  const [term, setTerm] = useState('');
  const retained = useRetainedMessages(messages);
  const matches = useMemo(() => {
    const t = term.trim().toLowerCase();
    return (retained ?? []).filter(m => (only === 'all' || m.code)
      && (!t || m.sender.toLowerCase().includes(t) || m.body.toLowerCase().includes(t) || (m.code ?? '').includes(t)));
  }, [retained, only, term]);
  const ago = useAgo();
  const { done, copy } = useCopy();
  const packsOn = usePacks();
  useTitle(detail.data ? formatPhone(detail.data.lease.number) : L('号码详情', 'Number details'));
  const renewalStorageKey = `ownline:renewal:${userId}:${leaseId}`;
  const pendingRenewal = readRenewalIfAvailable(renewalStorageKey);
  useEffect(() => {
    const page = first.data;
    if (!page) return;
    setHistory(current => {
      if (!page.items.length || !current.items.length) return { items: page.items, cursor: page.nextCursor, gap: null };
      const cached = new Set(current.items.map(item => item.id));
      if (page.items.some(item => cached.has(item.id))) return { ...current, items: mergeMessages(page.items, current.items) };
      // A burst can move every cached row off the newest page. Use the new cursor to reconnect before showing older rows.
      return { items: page.items, cursor: page.nextCursor, gap: page.nextCursor ? current.items : null };
    });
  }, [first.data]);
  useEffect(() => {
    if (!detail.data) return;
    const pending = reading.current;
    const ids = matches.filter(item => !item.readAt && !pending.has(item.id)).slice(0, 200).map(item => item.id);
    if (!ids.length) return;
    ids.forEach(id => pending.add(id));
    void api.markRead(leaseId, ids).then(() => {
      const read = new Set(ids);
      const readAt = new Date().toISOString();
      setHistory(current => ({
        ...current,
        items: current.items.map(item => !item.readAt && read.has(item.id) ? { ...item, readAt } : item),
        gap: current.gap?.map(item => !item.readAt && read.has(item.id) ? { ...item, readAt } : item) ?? null,
      }));
      onRead();
    }).catch(() => undefined).finally(() => ids.forEach(id => pending.delete(id)));
  }, [detail.data, matches, leaseId, onRead]);
  useEffect(() => () => olderRequest.current?.abort(), []);
  const loadOlder = useCallback(async () => {
    if (!cursor || olderRequest.current) return;
    const request = new AbortController();
    olderRequest.current = request;
    setOlder(true);
    setOlderError(undefined);
    try {
      const next = await api.messages(leaseId, cursor, request.signal);
      if (request.signal.aborted) return;
      setHistory(current => {
        if (current.cursor !== cursor) return current;
        if (current.gap) {
          const cached = new Map(current.gap.map((item, index) => [item.id, index]));
          const overlap = next.items.findIndex(item => cached.has(item.id));
          if (overlap >= 0) {
            const tail = current.gap.slice(cached.get(next.items[overlap]!.id)!);
            const items = mergeMessages(mergeMessages(current.items, next.items.slice(0, overlap)), tail);
            // The next cursor remains usable even if the retained tail extends beyond this page.
            return { items, cursor: next.nextCursor, gap: null };
          }
          if (!next.nextCursor) {
            // No more pages: the cached rows are older than this page, so keep them after the server rows.
            return { items: mergeMessages(mergeMessages(current.items, next.items), current.gap), cursor: null, gap: null };
          }
        }
        return { items: mergeMessages(current.items, next.items), cursor: next.nextCursor, gap: current.gap };
      });
    } catch (error) {
      if (!request.signal.aborted) setOlderError(error);
    } finally {
      if (olderRequest.current === request) olderRequest.current = null;
      if (!request.signal.aborted) setOlder(false);
    }
  }, [cursor, leaseId]);
  useEffect(() => {
    if (gap && cursor && !older && !olderError) void loadOlder();
  }, [gap, cursor, older, olderError, loadOlder]);
  if (detail.error && !detail.data) return <><ErrorBox error={detail.error} onRetry={detail.reload} /><p style={{ marginTop: 12 }}><a href="/app/numbers">{L('回到我的号码', 'Back to my numbers')}</a></p></>;
  if (!detail.data) return <><PageHead eyebrow={L('号码详情', 'Number details')} title={<span className="oc-skel" style={{ width: 280, height: 40 }} />} /><SkeletonRows rows={6} /></>;
  const { lease, periods, packs } = detail.data;
  const done2 = (text: string) => { setModal(null); setToast(text); detail.reload(); first.reload(); onChanged(); window.setTimeout(() => setToast(''), 5000); };
  const tag = (m: OwnlineMessage): InboxMessage => ({ ...m, leaseId: lease.id, number: lease.number });
  const tagged = (retained ?? []).map(tag);
  const latestCode = first.data ? tagged.find(m => m.code) ?? null : undefined;
  const rows = matches.map(tag);
  const clock = leaseClock(lease);
  const quota = quotaShare(lease);
  const exhausted = quota?.tone === 'bad';
  const totalDays = periods.reduce((s, p) => s + p.days, 0);

  return <>
    <PageHead eyebrow={<a href="/app/numbers" className="ob-back"><ArrowLeft size={13} aria-hidden="true" />{L('我的号码', 'My numbers')}</a>}
      title={<span className="ob-title-num">{formatPhone(lease.number)}</span>}
      lead={<span className="ob-lead-row"><LeasePill lease={lease} /><span>{L('区号', 'Area code')} {lease.area}</span><span>{clock.text}</span>{totalDays ? <span>{L('累计租用', 'Total rented')} {totalDays} {L('天', 'days')}</span> : null}</span>}
      actions={<>
        <button type="button" className="ol-btn ol-btn-ghost ol-btn-md" onClick={() => { copy(lease.number); track('code_copy', { kind: 'number' }); }}>{done === lease.number ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}{done === lease.number ? L('已复制号码', 'Number copied') : L('复制号码', 'Copy number')}</button>
        {(lease.renewable || pendingRenewal) && <Button onClick={() => setModal('renew')}><RotateCcw size={15} aria-hidden="true" />{pendingRenewal ? L('确认上一笔续费', 'Check last renewal') : lease.status === 'HELD' ? L('续租收码', 'Renew to receive SMS') : L('续费', 'Renew')}</Button>}
        {lease.status !== 'RELEASED' && <Button variant="ghost" onClick={() => setModal('hold')}><CalendarClock size={15} aria-hidden="true" />{L('保号', 'Hold number')}</Button>}
      </>} />
    <div className="ob-notices">
      {toast && <Notice tone="good">{toast}</Notice>}
      {lease.status === 'ACTIVE' && <Notice tone="info">{L('租期内正常收码，号码保号到', 'SMS reception is active during your term; the number is held until')} {formatTime(lease.holdUntil)}{L('。', '.')}</Notice>}
      {lease.status === 'HELD' && <Notice tone="warn"><b>{L('已停止收码，号码保留到', 'SMS reception has stopped; the number is retained until')} {formatTime(lease.holdUntil)}</b><span>{L('。保号期间不能收短信，收到的短信不会显示或转发。续租可恢复收码；保号可延长保留时间。', '. Messages received during retention aren’t shown or forwarded. Renew to resume reception, or extend retention with a hold plan.')}</span></Notice>}
      {lease.status === 'RELEASED' && <Notice tone="info">{L('号码已过保留期并被回收，下面只保留你租用期间的短信。', 'The number passed its retention period and was released. Only messages from your paid term are kept below.')}</Notice>}
      {exhausted && lease.status !== 'RELEASED' && <Notice tone="bad">{L('额度已用完，号码收不到新短信，只会收到运营商的提示。', 'Quota used up — the number won\'t receive new messages except carrier notices.')}{packsOn && <> <Button size="sm" variant="ghost" onClick={() => setModal('pack')}>{L('买叠加包', 'Buy SMS pack')}</Button></>}</Notice>}
      {lease.status !== 'RELEASED' && <Notice tone="info">{L(`已转发到 ${detail.data.forwardingTargetCount} 个目标`, `Forwarded to ${detail.data.forwardingTargetCount} destinations`)} · <a href="/app/forwarding">{L('管理转发', 'Manage forwarding')}</a></Notice>}
    </div>
    <div className="oc-split">
      <div className="ob-main-col">
        <Panel title={L('验证码', 'Code')} desc={L('这个号码最新的一条', 'Latest for this number')} action={<span className="ob-hero-auto"><RefreshCw size={12} aria-hidden="true" />{L('每 10 秒刷新', 'Refreshes every 10 s')}</span>}>
          <CodeHero message={latestCode} ago={ago} showNumber={false} live={false} empty={lease.status === 'ACTIVE' ? L(`在 App 里填入 ${formatPhone(lease.number)} 并请求验证码，收到后会出现在这里。`, `Enter ${formatPhone(lease.number)} in an app and request a code — it shows up here.`) : L('这个号码不在租期内，不会再收到新短信。', 'This number isn\'t in an active term and won\'t receive new messages.')} />
        </Panel>
        <Panel pad={false} title={L('收到的短信', 'Messages')} desc={L(`${messages.length} 条${cursor ? '，还有更早的' : ''}`, `${messages.length} messages${cursor ? ', more available' : ''}`)} action={<button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" onClick={first.reload}><RefreshCw size={13} aria-hidden="true" />{L('刷新', 'Refresh')}</button>}>
          <div className="oc-toolbar" style={{ marginTop: 12 }}>
            <Segmented label={L('类型', 'Type')} value={only} onChange={setOnly} options={[{ value: 'all', label: L('全部', 'All') }, { value: 'code', label: L('只看验证码', 'Codes only') }]} />
            <span className="oc-grow" /><SearchField value={term} onChange={setTerm} placeholder={L('搜索发件方、内容或验证码', 'Search sender, text or code')} />
          </div>
          {first.error && !messages.length ? <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div>
            : first.loading && !first.data ? <div className="oc-panel-body"><SkeletonRows rows={5} /></div>
            : !rows.length ? <Empty icon={MessageSquare} title={messages.length ? L('没有符合条件的短信', 'No matching messages') : L('还没有收到短信', 'No messages yet')} desc={messages.length ? L('换个筛选条件试试。', 'Try a different filter.') : L('新短信一般 1 分钟内出现，页面每 10 秒自动刷新。', 'New messages usually arrive within a minute; this page refreshes every 10 seconds.')} />
            : <div className="oc-feed">{rows.map(m => <MessageItem key={m.id} m={m} ago={ago} fresh={!m.readAt} showNumber={false} />)}</div>}
          {olderError != null && <div className="oc-panel-body"><ErrorBox error={olderError} onRetry={() => void loadOlder()} /></div>}
          {cursor && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={older} onClick={() => void loadOlder()}>{older ? L('正在读取…', 'Loading…') : gap ? L('补齐最近短信', 'Load missing messages') : L('更早的短信', 'Older messages')}</Button></div>}
        </Panel>
      </div>
      <div className="oc-sticky ob-side">
        <Panel title={L('租期', 'Term')} desc={lease.status === 'ACTIVE' ? L(`${formatTime(lease.expiresAt)} 到期`, `Expires ${formatTime(lease.expiresAt)}`) : lease.status === 'HELD' ? L(`保留到 ${formatTime(lease.holdUntil)}`, `Held until ${formatTime(lease.holdUntil)}`) : L('已回收', 'Released')}>
          <Lifecycle lease={lease} />
          {(lease.renewable || pendingRenewal) && <Button size="sm" className="ob-full" onClick={() => setModal('renew')}><RotateCcw size={14} aria-hidden="true" />{pendingRenewal ? L('确认上一笔续费', 'Check last renewal') : lease.status === 'HELD' ? L('续租收码', 'Renew to receive SMS') : L('续费延长', 'Renew')}</Button>}
          {lease.status !== 'RELEASED' && <Button size="sm" variant="ghost" className="ob-full" onClick={() => setModal('hold')}><CalendarClock size={14} aria-hidden="true" />{L('保号', 'Hold number')}</Button>}
        </Panel>
        <Panel title={L('短信额度', 'SMS quota')} desc={quota ? (quota.tone === 'bad' ? L('已用完', 'Used up') : quota.tone === 'warn' ? L('不多了，建议补充', 'Running low — top up soon') : L('充足', 'Plenty left')) : L('暂时查不到', 'Unavailable')}>
          <div className="ob-quota">
            <Ring value={quota?.pct ?? 0} tone={quota?.tone ?? 'mute'} size={88} label={quota ? L(`剩余 ${quota.remaining} / ${quota.total} 条`, `${quota.remaining} / ${quota.total} SMS left`) : L('额度未知', 'Quota unknown')} />
            <dl className="oc-facts"><dt>{L('剩余', 'Left')}</dt><dd className="oc-num">{quota ? L(`${quota.remaining} 条`, `${quota.remaining} SMS`) : '—'}</dd><dt>{L('总额', 'Total')}</dt><dd className="oc-num">{quota ? L(`${quota.total} 条`, `${quota.total} SMS`) : '—'}</dd>
              <dt>{L('更新', 'Updated')}</dt><dd>{lease.quota.updatedAt ? ago(lease.quota.updatedAt) : '—'}</dd></dl>
          </div>
          <p className="ob-small">{packsOn ? L('额度由运营商计数，叠加包到账后自动累加。', 'The carrier counts the quota; SMS packs add to it once applied.') : L('额度由运营商计数，定期同步。', 'The carrier counts the quota; it syncs periodically.')}</p>
          {lease.status !== 'RELEASED' && <QuotaCheck leaseId={lease.id} onDone={() => { detail.reload(); onChanged(); }} />}
          {packsOn && lease.status !== 'RELEASED' && <Button size="sm" variant="ghost" className="ob-full" onClick={() => setModal('pack')}><PackagePlus size={14} aria-hidden="true" />{L('买叠加包', 'Buy SMS pack')}</Button>}
        </Panel>
        <Panel title={L('租期记录', 'Term history')} desc={L(`${periods.length} 段 · 共 ${totalDays} 天`, `${plural(periods.length, 'period')} · ${plural(totalDays, 'day')} total`)}>{periods.length ? <ol className="ob-timeline">{periods.map(p => <li key={p.orderNo} data-tone="seal">
          <span><b>{p.days} {L('天', 'days')}</b><small className="oc-mono">{p.orderNo}</small></span>
          <span className="ob-tl-amt"><small>{formatTime(p.startsAt).slice(0, 10)}</small><small>→ {formatTime(p.endsAt).slice(0, 10)}</small></span></li>)}</ol> : <p className="ob-small">{L('暂无记录', 'No records')}</p>}</Panel>
        {packs.length > 0 && <Panel title={L('叠加包', 'SMS packs')} desc={L(`${packs.length} 次`, `${packs.length} times`)}><ol className="ob-timeline">{packs.map(p => <li key={p.id} data-tone={p.status === 'APPLIED' ? 'ok' : p.status === 'FAILED' ? 'bad' : 'info'}>
          <span><b>{p.size} {L('条', 'SMS')}</b><small>{formatTime(p.createdAt)}</small></span>
          <Pill tone={p.status === 'APPLIED' ? 'ok' : p.status === 'FAILED' ? 'bad' : 'info'}>{p.status === 'APPLIED' ? L('已到账', 'Applied') : p.status === 'FAILED' ? L('失败，已退回余额', 'Failed, refunded') : L('充值中', 'Applying')}</Pill></li>)}</ol></Panel>}
        <Panel title={L('发件方', 'Senders')} desc={L('谁在给这个号码发短信', 'Who\'s texting this number')}><Senders messages={first.data ? tagged : undefined} /></Panel>
      </div>
    </div>
    {modal === 'renew' && <RenewModal lease={lease} storageKey={renewalStorageKey} balance={balance} onClose={() => setModal(null)} onDone={at => done2(L(`续费成功，新的到期时间 ${formatTime(at)}`, `Renewed — new expiry ${formatTime(at)}`))} />}
    {modal === 'hold' && <HoldModal lease={lease} onClose={() => setModal(null)} onDone={at => done2(L(`保号成功，号码保留到 ${formatTime(at)}`, `Retention extended until ${formatTime(at)}`))} />}
    {packsOn && modal === 'pack' && <PackModal leaseId={lease.id} balance={balance} onClose={() => setModal(null)} onDone={() => done2(L('叠加包已提交，到账后额度会自动增加', 'SMS pack submitted — quota increases once it\'s applied'))} />}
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
    <div className="ob-life-big"><b>{left}</b><span>{L('天', 'days')}<small>{lease.status === 'ACTIVE' ? L('租期剩余', 'Term left') : lease.status === 'HELD' ? L('保留期剩余', 'Grace left') : L('已回收', 'Released')}</small></span></div>
    <div className="ob-life-bar" style={{ '--a': `${activeW}%`, '--n': `${(now - a) / span * 100}%` } as CSSProperties}>
      <i className="ob-life-active" /><i className="ob-life-hold" />{lease.status !== 'RELEASED' && <span className="ob-life-now"><em>{L('现在', 'Now')}</em></span>}
    </div>
    <div className="ob-life-marks"><span><small>{L('开始', 'Start')}</small>{formatTime(lease.startedAt).slice(5, 10)}</span><span style={{ textAlign: 'center' }}><small>{L('到期', 'Expiry')}</small>{formatTime(lease.expiresAt).slice(5, 10)}</span><span style={{ textAlign: 'right' }}><small>{L('保留截止', 'Grace ends')}</small>{formatTime(lease.holdUntil).slice(5, 10)}</span></div>
  </div>;
}

type RenewalAttempt = { key: string; option: OwnlineRenewalOptions['options'][number] };

function readRenewal(storageKey: string): RenewalAttempt | null {
  const raw = localStorage.getItem(storageKey);
  if (raw === null) return null;
  try {
    const { key, option } = JSON.parse(raw);
    if (typeof key !== 'string' || !key) throw new Error('invalid renewal attempt');
    return { key, option: ownlineRenewalOptionsSchema.shape.options.element.parse(option) };
  } catch {
    // Only this page writes the record; anything unreadable cannot be replayed safely.
    localStorage.removeItem(storageKey);
    return null;
  }
}

function readRenewalIfAvailable(storageKey: string) {
  try { return readRenewal(storageKey); } catch { return null; }
}

function RenewModal({ lease, storageKey, balance, onClose, onDone }: { lease: OwnlineLease; storageKey: string; balance: number; onClose: () => void; onDone: (expiresAt: string) => void }) {
  const { isShop } = useSiteBrand();
  const options = useLoad(signal => api.renewalOptions(lease.id, signal), [lease.id]);
  const [days, setDays] = useState<number | null>(null);
  const [pending, setPending] = useState(() => readRenewalIfAvailable(storageKey));
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const [error, setError] = useState<unknown>(null);
  const list = options.data?.options ?? [];
  const chosen = list.find(option => option.days === days) ?? list[list.length - 1];
  const monthlyPoints = list.find(option => option.days === 30)?.points ?? null;
  const submit = async () => {
    if (submitting.current || (!pending && (!chosen || !options.data?.renewable))) return;
    submitting.current = true;
    setBusy(true); setError(null);
    let attempt: RenewalAttempt | null = null;
    try {
      const reserve = () => {
        const saved = readRenewal(storageKey);
        if (saved?.key !== pending?.key) {
          setPending(saved);
          throw new Error(L('续费记录已更新，请确认后再继续。', 'The renewal record changed. Review it before continuing.'));
        }
        if (saved) return saved;
        const created = { key: idempotencyKey(), option: chosen! };
        localStorage.setItem(storageKey, JSON.stringify(created));
        return created;
      };
      attempt = navigator.locks ? await navigator.locks.request(storageKey, reserve) : reserve();
      if (!live.current) return;
      setPending(attempt);
      const { days, quoteVersion, newExpiresAt } = attempt.option;
      const order = await api.renew(lease.id, { planDays: days, quoteVersion }, attempt.key);
      if (order.status !== 'COMPLETED') throw new Error(L('暂未确认续费结果，请查询原单。', 'Renewal result is pending. Check this order again.'));
      try {
        if (readRenewalIfAvailable(storageKey)?.key === attempt.key) localStorage.removeItem(storageKey);
      } catch { /* A retained record is harmless: it only replays the same renewal. */ }
      if (live.current) onDone(order.expiresAt ?? newExpiresAt);
    } catch (failure) {
      const definitive = failure instanceof OwnlineApiError && ['PRICE_CHANGED', 'PLAN_UNAVAILABLE', 'INSUFFICIENT_POINTS', 'LEASE_NOT_FOUND', 'LEASE_NOT_RENEWABLE'].includes(failure.code);
      if (attempt && definitive) {
        try {
          if (readRenewalIfAvailable(storageKey)?.key === attempt.key) localStorage.removeItem(storageKey);
          if (live.current) setPending(null);
        } catch { /* A retained attempt can still be replayed with its original key. */ }
      }
      if (live.current) {
        setError(failure);
        if (definitive) options.reload();
      }
    } finally { submitting.current = false; if (live.current) setBusy(false); }
  };
  const close = () => { if (!submitting.current) onClose(); };
  return <Modal title={L(`续费 ${formatPhone(lease.number)}`, `Renew ${formatPhone(lease.number)}`)} desc={L('续费后继续使用同一个号码', 'Keep using the same number after renewing')} seal="续" onClose={close} footer={<><Button variant="ghost" disabled={busy} onClick={close}>{L('关闭', 'Close')}</Button><Button disabled={busy || (!pending && (!chosen || !options.data?.renewable))} onClick={submit}>{busy ? L('正在确认…', 'Checking…') : pending ? L('确认上一笔续费', 'Check last renewal') : L(`支付 ${chosen ? usd(chosen.points) : ''}`, `Pay ${chosen ? usd(chosen.points) : ''}`)}</Button></>}>
    {pending && <Notice tone="warn">{L(`上一笔 ${pending.option.days} 天续费（${usd(pending.option.points)}）待确认。再次提交沿用原单。`, `Your ${pending.option.days}-day renewal (${usd(pending.option.points)}) is pending confirmation. Checking uses the same order.`)}</Notice>}
    {pending ? null : options.error ? <ErrorBox error={options.error} onRetry={options.reload} /> : !options.data ? <Loading /> : !options.data.renewable ? <Notice tone="warn">{L('这个号码已过保留期，不能再续费。', 'This number is past its grace period and can\'t be renewed.')}</Notice> : <>
      <div className="ol-choice-grid">{list.map(option => {
        const discount = savingsPercent(option, monthlyPoints);
        return <button key={option.days} type="button" className="ol-choice" disabled={busy} aria-pressed={chosen?.days === option.days} onClick={() => setDays(option.days)}>
          <strong>{option.days} {L('天', 'days')}</strong><small className="ol-mono">{usd(option.points)}</small>
          <small>{L('折合 30 天', 'Per 30 days')} {usd(monthlyEquivalent(option.points, option.days))}</small>
          {option.days > 30 && discount !== null && discount > 0 && <Pill tone="ok">{L(`省 ${discount}%`, `Save ${discount}%`)}</Pill>}
          <small>{L('到期', 'Expiry')} {formatTime(option.newExpiresAt)}</small>
        </button>;
      })}</div>
      <p className="ol-muted" style={{ fontSize: 13 }}>{L(<>续费从{lease.status === 'ACTIVE' ? '当前到期时间' : L('现在', 'Now')}开始计算。当前余额 {usd(balance)}。</>, <>The renewal starts from {lease.status === 'ACTIVE' ? 'the current expiry' : 'now'}. Balance: {usd(balance)}.</>)}</p>
    </>}
    {error ? <Notice tone="bad">{error instanceof OwnlineApiError && error.code === 'INSUFFICIENT_POINTS' ? isShop ? <>{L('余额不足。可以', 'Not enough balance. ')}<a href="/app/points">{L('去余额页充值', 'Top up on the Balance page')}</a>{L('（店铺开通收款后），或联系店主。', ' (once the shop accepts payments), or contact the shop owner.')}</> : <>{L('余额不足，', 'Not enough balance. ')}<a href="/app/points">{L('去充值', 'Top up')}</a></> : errorText(error)}</Notice> : null}
  </Modal>;
}
function HoldModal({ lease, onClose, onDone }: { lease: OwnlineLease; onClose: () => void; onDone: (holdUntil: string) => void }) {
  const { isShop } = useSiteBrand();
  const options = useLoad(signal => api.holdOptions(lease.id, signal), [lease.id]);
  const [purchaseKey] = useState(idempotencyKey);
  const [days, setDays] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const list = options.data?.options ?? [];
  const chosen = list.find(option => option.days === days) ?? list[list.length - 1];
  const submit = async () => {
    if (!chosen) return;
    setBusy(true); setError(null);
    try {
      const order = await api.extendHold(lease.id, { planDays: chosen.days, quoteVersion: chosen.quoteVersion }, purchaseKey);
      onDone(order.expiresAt ?? chosen.newHoldUntil);
    } catch (failure) {
      setError(failure);
      if (failure instanceof OwnlineApiError && failure.code === 'PRICE_CHANGED') options.reload();
    } finally { setBusy(false); }
  };
  return <Modal title={L(`保号 ${formatPhone(lease.number)}`, `Hold ${formatPhone(lease.number)}`)} desc={L('延长号码保留时间，不会增加收码时段。', 'Extend number retention without adding a message-receiving term.')} seal="留" onClose={onClose}
    footer={<><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button disabled={busy || !chosen || !options.data?.available} onClick={submit}>{busy ? L('正在支付…', 'Paying…') : chosen ? L(`确认保号 · ${usd(chosen.points)}`, `Confirm hold · ${usd(chosen.points)}`) : L('暂不可购买', 'Unavailable')}</Button></>}>
    <Notice tone="warn">{L('保号期间不能收短信，期间收到的短信不会显示或转发。保号费用不退，未用完的保留时间不折算退款。', 'No SMS can be received, shown, or forwarded during retention. Hold purchases are non-refundable and unused retention time is not prorated.')}</Notice>
    {options.error ? <ErrorBox error={options.error} onRetry={options.reload} /> : !options.data ? <Loading /> : !options.data.available ? <Notice tone="warn">{L('这个号码当前不能保号，或已达到最长保留时限。', 'This number cannot be held now or has reached the maximum retention period.')}</Notice> : !list.length ? <Empty icon={CalendarClock} title={L('暂无可购买的保号时长', 'No retention durations are available')} /> : <>
      <div className="ol-choice-grid" role="group" aria-label={L('选择保号时长', 'Choose retention duration')}>{list.map(option => <button key={option.days} type="button" className="ol-choice" aria-pressed={chosen?.days === option.days} onClick={() => setDays(option.days)}>
        <strong>{option.days} {L('天', 'days')}</strong><small className="ol-mono">{usd(option.points)}</small><small>{L('保留到', 'Retained until')} {formatTime(option.newHoldUntil)}</small>
      </button>)}</div>
      <p className="ol-muted">{L(`最多可保留 ${options.data.maxDays} 天；当前保留到 ${formatTime(lease.holdUntil)}。`, `Maximum retention is ${options.data.maxDays} days; current date is ${formatTime(lease.holdUntil)}.`)}</p>
    </>}
    {Boolean(error) && <Notice tone="bad">{error instanceof OwnlineApiError && error.code === 'INSUFFICIENT_POINTS' ? isShop ? <>{L('余额不足。可以', 'Not enough balance. ')}<a href="/app/points">{L('去余额页充值', 'Top up on the Balance page')}</a>{L('（店铺开通收款后），或联系店主。', ' (once the shop accepts payments), or contact the shop owner.')}</> : <>{L('余额不足，', 'Not enough balance. ')}<a href="/app/points">{L('去充值', 'Top up')}</a></> : errorText(error)}</Notice>}
  </Modal>;
}

/** Buyer-initiated quota check; the server asks PinClode at most once per number every 30 seconds. */
function QuotaCheck({ leaseId, onDone }: { leaseId: string; onDone: () => void }) {
  const [state, setState] = useState<{ busy: boolean; note?: string; error?: unknown }>({ busy: false });
  const check = async () => {
    setState({ busy: true });
    try {
      const { result } = await api.refreshQuota(leaseId);
      setState({ busy: false, note: result === 'UPDATED' ? L('已更新为最新额度', 'Quota updated')
        : result === 'TOO_SOON' ? L('刚查过，30 秒后可再查', 'Just checked — try again in 30 s')
          : L('运营商还没有返回这个号码的额度，稍后再试', 'No quota reported for this number yet — try later') });
      onDone();
    } catch (error) { setState({ busy: false, error }); }
  };
  return <>
    <Button size="sm" variant="ghost" className="ob-full" disabled={state.busy} onClick={() => void check()}>
      <RefreshCw size={14} aria-hidden="true" />{state.busy ? L('正在查询…', 'Checking…') : L('查询额度', 'Check quota')}</Button>
    {state.note && <p className="ob-small" role="status">{state.note}</p>}
    {Boolean(state.error) && <p className="ob-small" role="alert" style={{ color: 'var(--ol-bad)' }}>{errorText(state.error)}</p>}
  </>;
}

function PackModal({ leaseId, balance, onClose, onDone }: { leaseId: string; balance: number; onClose: () => void; onDone: () => void }) {
  const { isShop } = useSiteBrand();
  const packs = useLoad(signal => api.packs(signal));
  const [size, setSize] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const list = packs.data ?? [];
  const chosen = list.find(pack => pack.size === size) ?? list.find(pack => pack.points !== null);
  const packKey = useMemo(() => idempotencyKey(), [chosen?.size, chosen?.points]);
  const submit = async () => {
    if (!chosen || chosen.points === null) return;
    setBusy(true); setError(null);
    try { await api.buyPack(leaseId, { size: chosen.size }, packKey); onDone(); } catch (failure) { setError(failure); } finally { setBusy(false); }
  };
  return <Modal title={L('买叠加包', 'Buy SMS pack')} desc={L('给这个号码增加短信额度', 'Add SMS quota to this number')} seal="包" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button disabled={busy || !chosen || chosen.points === null} onClick={submit}>{busy ? L('正在支付…', 'Paying…') : chosen?.points ? L(`支付 ${usd(chosen.points)}`, `Pay ${usd(chosen.points)}`) : L('即将开放', 'Coming soon')}</Button></>}>
    {packs.error ? <ErrorBox error={packs.error} onRetry={packs.reload} /> : !packs.data ? <Loading /> : <>
      <div className="ol-choice-grid">{list.map(pack => <button key={pack.size} type="button" className="ol-choice" disabled={pack.points === null} aria-pressed={chosen?.size === pack.size} onClick={() => setSize(pack.size)}>
        <strong>{pack.size} {L('条', 'SMS')}</strong><small className="ol-mono">{pack.points === null ? L('即将开放', 'Coming soon') : usd(pack.points)}</small></button>)}</div>
      <p className="ol-muted" style={{ fontSize: 13 }}>{L('叠加包只用于这个号码，到账后额度累加，到期不退。当前余额', 'SMS packs apply to this number only, add to its quota, and aren\'t refunded at expiry. Balance:')} {usd(balance)}{L('。', '.')}</p>
    </>}
    {error ? <Notice tone="bad">{error instanceof OwnlineApiError && error.code === 'INSUFFICIENT_POINTS' ? isShop ? <>{L('余额不足。可以', 'Not enough balance. ')}<a href="/app/points">{L('去余额页充值', 'Top up on the Balance page')}</a>{L('（店铺开通收款后），或联系店主。', ' (once the shop accepts payments), or contact the shop owner.')}</> : <>{L('余额不足，', 'Not enough balance. ')}<a href="/app/points">{L('去充值', 'Top up')}</a></> : errorText(error)}</Notice> : null}
  </Modal>;
}
