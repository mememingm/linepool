import { useEffect, useMemo, useRef, useState } from 'react';
import { BellRing, Coins, Inbox, KeyRound, MailOpen, MessageSquare, ShoppingBag, Smartphone, Sparkles } from 'lucide-react';
import { api } from '../api';
import { useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import {
  AlertList, Bars, CodePill, Chips, Empty, Kpi, PageHead, Pager, Panel, Pill, Ring, SearchField, Segmented, SkeletonRows, Sparkline,
  greeting, todayLine, useAgo, useDaily, usePaged, type ChipItem,
} from '../console/kit';
import type { BuyerCtx } from './BuyerShell';
import { CodeHero, LeaseCard, MessageItem, NotifyCard, last4, senderMark, time, type InboxMessage } from './parts';

const POINT_KIND = { GRANT: '官方发放积分', SPEND: '消费', REFUND: '退回', OTHER: '其他' } as const;

/** Top senders — which apps/services this buyer uses their numbers for. */
function useSenders(messages: InboxMessage[] | null | undefined, limit = 6) {
  return useMemo(() => {
    const map = new Map<string, { count: number; codes: number; last: string }>();
    for (const m of messages ?? []) {
      const row = map.get(m.sender) ?? { count: 0, codes: 0, last: m.receivedAt };
      row.count++; if (m.code) row.codes++; if (time(m.receivedAt) > time(row.last)) row.last = m.receivedAt;
      map.set(m.sender, row);
    }
    return [...map.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, limit);
  }, [messages, limit]);
}

export function Senders({ messages, empty = '收到短信后，这里会列出最常给你发码的应用。' }: { messages: InboxMessage[] | null | undefined; empty?: string }) {
  const senders = useSenders(messages);
  const ago = useAgo();
  if (!messages) return <SkeletonRows />;
  if (!senders.length) return <Empty icon={MessageSquare} title="还没有发件方" desc={empty} />;
  const max = senders[0]![1].count;
  return <div className="ob-senders">{senders.map(([name, row], i) => <div key={name} className="ob-sender-row" style={{ animationDelay: `${i * 50}ms` }}>
    <span className="oc-msg-avatar" aria-hidden="true">{senderMark(name)}</span>
    <div><b>{name}</b><span className="oc-track" data-tone={i ? 'info' : 'seal'}><i style={{ width: `${row.count / max * 100}%` }} /></span></div>
    <div className="ob-sender-n"><b>{row.count}</b><small>{row.codes ? `${row.codes} 个码 · ` : ''}{ago(row.last)}</small></div>
  </div>)}</div>;
}

// ---------------------------------------------------------------- 总览
export function Overview({ user, leases, inbox, points, alerts }: BuyerCtx) {
  useTitle('我的工作台');
  const [range, setRange] = useState<7 | 14 | 30>(14);
  const ago = useAgo();
  const list = leases.data;
  const msgs = inbox.data;
  const latestCode = msgs === null || msgs === undefined ? undefined : msgs.find(m => m.code) ?? null;
  const active = list?.filter(l => l.status === 'ACTIVE') ?? [];
  const unread = list?.reduce((s, l) => s + l.unread, 0) ?? 0;
  const week = useDaily(msgs ?? undefined, m => m.receivedAt, 7);
  const trend = useDaily(msgs ?? undefined, m => m.receivedAt, range);
  const codesWeek = (msgs ?? []).filter(m => m.code && Date.now() - time(m.receivedAt) < 7 * 86400000).length;
  const trendTotal = trend.reduce((s, r) => s + r.value, 0);
  const quotaLeft = active.reduce((s, l) => s + (l.quota.remaining ?? 0), 0);
  const quotaTotal = active.reduce((s, l) => s + (l.quota.total ?? 0), 0);
  const balances = useMemo(() => [...(points.data?.items ?? [])].reverse().map(p => p.balanceAfter), [points.data]);
  const latestByLease = useMemo(() => { const map = new Map<string, InboxMessage>(); for (const m of msgs ?? []) if (!map.has(m.leaseId)) map.set(m.leaseId, m); return map; }, [msgs]);
  const urgent = alerts.filter(a => a.tone === 'bad').length;
  const shown = (list ?? []).filter(l => l.status !== 'RELEASED');

  const lead = !list ? '正在读取你的号码和短信…'
    : !list.length ? '欢迎来到专属号。挑一个号码，它在租期内只属于你。'
    : urgent ? <>有 <b>{urgent}</b> 件事会影响收码，建议先处理。</>
    : unread ? `${active.length} 个号码在线，${unread} 条短信还没看。`
    : `${active.length} 个号码在线，一切正常。`;

  return <>
    <PageHead eyebrow={<>{todayLine()}{user.publicNo ? ` · U${user.publicNo}` : ''}</>} title={<>{greeting()}，<em>{user.displayName}</em></>} lead={lead}
      actions={<><a className="ol-btn ol-btn-ghost ol-btn-md" href="/app/inbox"><Inbox size={15} aria-hidden="true" />收件箱{unread ? ` · ${unread}` : ''}</a><a className="ol-btn ol-btn-primary ol-btn-md" href="/buy"><ShoppingBag size={15} aria-hidden="true" />挑新号码</a></>} />

    {list && !list.length ? <Welcome balance={user.pointsBalance} /> : <>
      <div className="oc-kpis">
        <Kpi label="在用号码" icon={Smartphone} tone="seal" value={list ? active.length : undefined} href="/app/numbers"
          side={list && list.length ? <Ring value={active.length / list.length * 100} tone="seal" label={`在用 ${active.length} / ${list.length}`} /> : undefined}
          foot={list && <span>{list.length - active.length ? `另有 ${list.length - active.length} 个已到期或回收` : '全部号码都在租期内'}</span>} />
        <Kpi label="未读短信" icon={MailOpen} tone={unread ? 'info' : undefined} value={list ? unread : undefined} href="/app/inbox" foot={list && <span>{unread ? '打开收件箱查看' : '全部已读'}</span>} />
        <Kpi label="近 7 天验证码" icon={KeyRound} tone="ok" value={msgs ? codesWeek : undefined} href="/app/inbox?only=code"
          side={msgs ? <Sparkline values={week.map(r => r.value)} /> : undefined} foot={msgs && <span>共 {week.reduce((s, r) => s + r.value, 0)} 条短信</span>} />
        <Kpi label="积分余额" icon={Coins} value={user.pointsBalance} href="/app/points" side={balances.length > 1 ? <Sparkline values={balances} /> : undefined}
          foot={<span>{quotaTotal ? `在用号码剩余额度 ${quotaLeft}/${quotaTotal} 条` : '内测期间由官方发放'}</span>} />
      </div>

      <div className="oc-grid">
        <Panel span={7} title="验证码" desc="所有号码里最新的一条，点数字即可复制" action={<a href="/app/inbox?only=code">全部验证码</a>}>
          <CodeHero message={latestCode} ago={ago} />
          {msgs && msgs.filter(m => m.code).length > 1 && <div className="ob-recent">
            <p>更早的验证码</p>
            {msgs.filter(m => m.code).slice(1, 5).map(m => <div key={m.id} className="ob-recent-row">
              <span className="oc-msg-avatar" aria-hidden="true">{senderMark(m.sender)}</span>
              <span><b>{m.sender}</b><small>尾号 {last4(m.number)} · {ago(m.receivedAt)}</small></span>
              <CodePill code={m.code!} /></div>)}
          </div>}
        </Panel>
        <Panel span={5} title="需要留意" desc="到期、额度和未读，按紧急程度排序">{!list ? <SkeletonRows /> :
          <AlertList items={alerts} empty={<><Seal chars="安" size={52} /><b>一切安好</b><span>号码在租期内、额度充足，新的提醒会出现在这里。</span></>} />}</Panel>
      </div>

      <div className="oc-grid">
        <Panel span={12} title="我的号码" desc={list ? `${shown.length} 个号码 · 点开查看短信、续费或买叠加包` : undefined} action={<a href="/app/numbers">管理号码</a>}>
          {!list ? <SkeletonRows /> : shown.length ? <div className="ob-leases">{shown.map((l, i) => <LeaseCard key={l.id} lease={l} index={i} latest={latestByLease.get(l.id)} />)}
            <a href="/buy" className="ob-lease ob-lease-add"><Sparkles size={22} aria-hidden="true" /><b>再挑一个号码</b><span>不同业务用不同号码，互不干扰</span></a></div>
            : <Empty icon={Smartphone} title="号码都已回收" desc="历史短信仍然可以在“我的号码”里查看。" action={<a className="ol-btn ol-btn-primary ol-btn-sm" href="/buy">挑新号码</a>} />}
        </Panel>
      </div>

      <div className="oc-grid">
        <Panel span={8} title="收码趋势" desc="按收到时间统计" action={<Segmented label="时间范围" value={range} onChange={setRange} options={[{ value: 7, label: '7 天' }, { value: 14, label: '14 天' }, { value: 30, label: '30 天' }]} />}>
          {!msgs ? <SkeletonRows rows={5} /> : <>
            <div className="oc-chart-stats"><div><b>{trendTotal}</b><span>条短信</span></div><div><b>{(trendTotal / range).toFixed(1)}</b><span>日均</span></div>
              <div><b>{msgs.filter(m => m.code && Date.now() - time(m.receivedAt) < range * 86400000).length}</b><span>个验证码</span></div></div>
            {trendTotal ? <Bars key={range} rows={trend} unit=" 条" /> : <Empty icon={MessageSquare} title="这段时间没有短信" desc="号码收到短信后，趋势会显示在这里。" />}</>}
        </Panel>
        <Panel span={4} title="常用于" desc="最常给你发短信的应用"><Senders messages={msgs} /></Panel>
      </div>

      <div className="oc-grid">
        <Panel span={7} title="最新短信" desc="全部号码，最新的在最上面" action={<a href="/app/inbox">收件箱</a>} pad={false}>
          {!msgs ? <div className="oc-panel-body"><SkeletonRows /></div> : msgs.length ? <div className="oc-feed">{msgs.slice(0, 6).map(m => <MessageItem key={m.id} m={m} ago={ago} fresh={!m.readAt} />)}</div>
            : <Empty icon={MessageSquare} title="还没有短信" desc="新短信一般 1 分钟内出现，页面会自动刷新。" />}
        </Panel>
        <Panel span={5} title="账户动态" desc="积分的每一笔进出" action={<a href="/app/points">积分明细</a>}>
          {!points.data ? <SkeletonRows /> : points.data.items.length ? <ol className="ob-timeline">{points.data.items.slice(0, 6).map(p => <li key={p.id} data-tone={p.points >= 0 ? 'ok' : 'seal'}>
            <span><b>{POINT_KIND[p.kind]}</b><small>{p.description}</small></span>
            <span className="ob-tl-amt"><b>{p.points > 0 ? `+${p.points}` : p.points}</b><small>{ago(p.createdAt)}</small></span></li>)}</ol>
            : <Empty icon={Coins} title="还没有积分记录" />}
        </Panel>
      </div>
    </>}
  </>;
}

/** First visit: no numbers yet. Explain the three steps and show plan prices. */
function Welcome({ balance }: { balance: number }) {
  const summary = useLoad(signal => api.summary(signal));
  const steps = [
    { n: '一', t: '挑号码', d: '按区号挑一个美国号码，号码锁定 10 分钟等你付款。' },
    { n: '二', t: '用积分付款', d: '按天数选套餐，积分立即扣除，号码马上归你。' },
    { n: '三', t: '收验证码', d: '在任何 App 填这个号码，验证码会出现在工作台。' },
  ];
  return <div className="oc-grid">
    <Panel span={8} title="三步拥有专属号码" desc="号码在租期内只属于你，不会再卖给别人">
      <ol className="ob-steps">{steps.map((s, i) => <li key={s.n} style={{ animationDelay: `${i * 90}ms` }}><Seal chars={s.n} size={44} tone={i ? 'hollow' : 'red'} /><b>{s.t}</b><p>{s.d}</p></li>)}</ol>
      <div className="ob-welcome-cta"><a className="ol-btn ol-btn-primary ol-btn-lg" href="/buy"><ShoppingBag size={16} aria-hidden="true" />现在去挑号码</a>
        <span>当前积分 <b className="oc-num">{balance}</b></span></div>
    </Panel>
    <Panel span={4} title="套餐价格" desc="积分由官方发放">{!summary.data ? <SkeletonRows /> : <div className="ob-plans">
      {summary.data.plans.map(p => <div key={p.days} data-ok={balance >= p.points || undefined}><b>{p.days}<small> 天</small></b><span className="oc-num">{p.points} 积分</span>
        {balance >= p.points ? <Pill tone="ok">余额够用</Pill> : <Pill>还差 {p.points - balance}</Pill>}</div>)}
      <p>{summary.data.countries.map(c => `${c.name} · ${c.available} 个号码可选`).join('，')}</p></div>}</Panel>
  </div>;
}

// ---------------------------------------------------------------- 收件箱
type Only = 'all' | 'code' | 'unread';
export function InboxPage({ leases, inbox }: BuyerCtx) {
  useTitle('收件箱');
  const ago = useAgo();
  const initial = new URLSearchParams(window.location.search);
  const [lease, setLease] = useState(initial.get('lease') ?? 'all');
  const [only, setOnly] = useState<Only>(initial.get('only') === 'code' ? 'code' : initial.get('only') === 'unread' ? 'unread' : 'all');
  const [term, setTerm] = useState('');
  const list = leases.data ?? [];
  const msgs = inbox.data;
  // Messages unread when this page opened keep their highlight for the visit, even after they are marked read.
  const unreadAtOpen = useRef<Set<string> | null>(null);
  if (msgs && !unreadAtOpen.current) unreadAtOpen.current = new Set(msgs.filter(m => !m.readAt).map(m => m.id));
  useEffect(() => {
    if (!msgs) return;
    const byLease = new Map<string, string[]>();
    for (const m of msgs) if (!m.readAt) byLease.set(m.leaseId, [...(byLease.get(m.leaseId) ?? []), m.id]);
    if (!byLease.size) return;
    void Promise.all([...byLease].map(([id, ids]) => api.markRead(id, ids).catch(() => undefined))).then(() => leases.reload());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgs]);
  const t = term.trim().toLowerCase();
  const rows = (msgs ?? []).filter(m => (lease === 'all' || m.leaseId === lease) && (only !== 'code' || m.code) && (only !== 'unread' || unreadAtOpen.current?.has(m.id))
    && (!t || m.sender.toLowerCase().includes(t) || m.body.toLowerCase().includes(t) || (m.code ?? '').includes(t)));
  const paged = usePaged(rows, 20, `${lease}|${only}|${t}`);
  const chips: ChipItem<string>[] = [{ value: 'all', label: '全部号码', count: msgs?.length }, ...list.map(l => ({ value: l.id, label: `尾号 ${last4(l.number)}`, count: (msgs ?? []).filter(m => m.leaseId === l.id).length, tone: l.status === 'ACTIVE' ? 'ok' as const : 'mute' as const }))];
  const scoped = lease === 'all' ? msgs : msgs?.filter(m => m.leaseId === lease);
  const latestCode = !scoped ? undefined : scoped.find(m => m.code) ?? null;

  return <>
    <PageHead eyebrow="收件箱" title="所有号码的短信" lead="每 12 秒自动检查一次新短信；打开这个页面即视为已读。只显示你租期内收到的短信。" />
    <div className="oc-split">
      <Panel pad={false}>
        <div className="oc-toolbar"><Chips label="按号码筛选" items={chips} value={lease} onChange={setLease} /></div>
        <div className="oc-toolbar">
          <Segmented label="类型" value={only} onChange={setOnly} options={[{ value: 'all', label: '全部' }, { value: 'code', label: '只看验证码' }, { value: 'unread', label: '本次新到' }]} />
          <span className="oc-grow" /><SearchField value={term} onChange={setTerm} placeholder="搜索发件方、内容或验证码" />
        </div>
        {!msgs ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !rows.length
          ? <Empty icon={Inbox} title={msgs.length ? '没有符合条件的短信' : '收件箱是空的'} desc={msgs.length ? '换个筛选条件试试。' : '在 App 里填入你的号码请求验证码，短信会出现在这里。'} />
          : <div className="oc-feed">{paged.visible.map(m => <MessageItem key={m.id} m={m} ago={ago} fresh={unreadAtOpen.current?.has(m.id)} showNumber={lease === 'all'} />)}</div>}
        <Pager page={paged.page} pages={paged.pages} total={paged.total} unit="条短信" onPage={paged.setPage} />
      </Panel>
      <div className="oc-sticky ob-side">
        <Panel title="最新验证码" desc={lease === 'all' ? '全部号码' : `尾号 ${last4(list.find(l => l.id === lease)?.number ?? '')}`}><CodeHero message={latestCode} ago={ago} showNumber={lease === 'all'} /></Panel>
        <Panel title="发件方" desc="谁在给这些号码发短信"><Senders messages={scoped} /></Panel>
        <NotifyCard />
        <p className="ob-side-note"><BellRing size={13} aria-hidden="true" />每页只读取每个号码最近的短信；更早的记录在 <a href="/app/numbers">号码详情</a> 里翻看。</p>
      </div>
    </div>
  </>;
}

