import { useEffect, useMemo, useRef, useState } from 'react';
import { BellRing, Coins, Inbox, KeyRound, MailOpen, MessageSquare, ShoppingBag, Smartphone, Sparkles } from 'lucide-react';
import { api } from '../api';
import { ErrorBox, Notice, formatPhone, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import {
  AlertList, Bars, CodePill, Chips, Empty, Kpi, PageHead, Pager, Panel, Pill, Ring, SearchField, Segmented, SkeletonRows, Sparkline,
  greetingTitle, lastDays, todayLine, useAgo, usePaged, type ChipItem,
} from '../console/kit';
import type { BuyerCtx } from './BuyerShell';
import { CodeHero, LeaseCard, MessageItem, NotifyCard, clockOf, last4, pointsDescription, senderText, time, type InboxMessage } from './parts';
import { L, plural } from '../i18n';
import { useSiteBrand } from '../site';
import { usd } from '../money';
import { CampaignStrip } from './Campaigns';
import { EcosystemGuide } from './EcosystemGuide';
import { track } from '../analytics';


/** Top senders — which apps/services this buyer uses their numbers for. */
function useSenders(messages: InboxMessage[] | null | undefined, limit = 6) {
  return useMemo(() => {
    const map = new Map<string, { count: number; codes: number; last: string }>();
    for (const m of messages ?? []) {
      // Group by service, not short code: one brand often texts from several numbers.
      const who = senderText(m.sender, m.body);
      const row = map.get(who) ?? { count: 0, codes: 0, last: m.receivedAt };
      row.count++; if (m.code) row.codes++; if (time(m.receivedAt) > time(row.last)) row.last = m.receivedAt;
      map.set(who, row);
    }
    return [...map.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, limit);
  }, [messages, limit]);
}

export function Senders({ messages, empty = L('收到短信后，这里会列出最常给你发码的应用。', 'Once messages arrive, the apps that text you most will be listed here.') }: { messages: InboxMessage[] | null | undefined; empty?: string }) {
  const senders = useSenders(messages);
  const ago = useAgo();
  if (!messages) return <SkeletonRows />;
  if (!senders.length) return <Empty icon={MessageSquare} title={L('还没有发件方', 'No senders yet')} desc={empty} />;
  const max = senders[0]![1].count;
  return <div className="ob-senders">{senders.map(([name, row], i) => <div key={name} className="ob-sender-row" style={{ animationDelay: `${i * 50}ms` }}>
    <span className="ob-rank" aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
    <div><b>{name}</b><span className="oc-track" data-tone={i ? 'info' : 'seal'}><i style={{ width: `${row.count / max * 100}%` }} /></span></div>
    <div className="ob-sender-n"><b>{row.count}</b><small>{row.codes ? L(`${row.codes} 个码 · `, `${row.codes} codes · `) : ''}{ago(row.last)}</small></div>
  </div>)}</div>;
}

// ---------------------------------------------------------------- 总览
export function Overview({ user, leases, inbox, points, alerts, dismissAlert, reloadAll, dataTick }: BuyerCtx & { dataTick?: number }) {
  useTitle(L('我的工作台', 'My console'));
  const [range, setRange] = useState<7 | 14 | 30>(14);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const daily = useLoad(signal => api.inboxDaily(tz, signal), [tz, dataTick], 60000);
  const { isShop, name } = useSiteBrand();
  const pointKind = {
    GRANT: isShop ? L('店主充值', 'Topped up by the shop owner') : L('官方赠送', 'Gift from OwnLine'),
    REFERRAL: L('邀请返利', 'Referral reward'), RECHARGE: L('订单结算', 'Order settlement'), SPEND: L('消费', 'Spent'), REFUND: L('退回', 'Refunded'), OTHER: L('其他', 'Other'),
  };
  const ago = useAgo();
  const list = leases.data;
  const msgs = inbox.data;
  const latestCode = msgs === null || msgs === undefined ? undefined : msgs.find(m => m.code) ?? null;
  const active = list?.filter(l => l.status === 'ACTIVE') ?? [];
  const unread = list?.reduce((s, l) => s + l.unread, 0) ?? 0;
  const counts = useMemo(() => new Map(daily.data?.map(row => [row.day, row])), [daily.data]);
  const days = lastDays(30).map((day, index) => ({
    ...day, value: counts.get(day.key)?.messages ?? 0, codes: counts.get(day.key)?.codes ?? 0, highlight: index === 29,
  }));
  const week = days.slice(-7);
  const trend = days.slice(-range);
  const codesWeek = week.reduce((sum, row) => sum + row.codes, 0);
  const trendTotal = trend.reduce((sum, row) => sum + row.value, 0);
  const codesTotal = trend.reduce((sum, row) => sum + row.codes, 0);
  const quotaLeft = active.reduce((s, l) => s + (l.quota.remaining ?? 0), 0);
  const quotaTotal = active.reduce((s, l) => s + (l.quota.total ?? 0), 0);
  const balances = useMemo(() => [...(points.data?.items ?? [])].reverse().map(p => p.balanceAfter), [points.data]);
  const latestByLease = useMemo(() => { const map = new Map<string, InboxMessage>(); for (const m of msgs ?? []) if (!map.has(m.leaseId)) map.set(m.leaseId, m); return map; }, [msgs]);
  const urgent = alerts.filter(a => a.tone === 'bad' || a.tone === 'warn').length;
  const shown = (list ?? []).filter(l => l.status !== 'RELEASED');
  const expiringSoon = useMemo(() => {
    const now = Date.now();
    return (list ?? [])
      .filter(l => l.status === 'HELD' || (l.status === 'ACTIVE' && l.renewable && time(l.expiresAt) - now <= 72 * 3600000))
      .sort((a, b) => time(a.status === 'HELD' ? a.holdUntil : a.expiresAt) - time(b.status === 'HELD' ? b.holdUntil : b.expiresAt));
  }, [list]);
  const soonest = expiringSoon[0] ?? null;
  const soonestHours = soonest ? Math.max(0, Math.ceil((time(soonest.status === 'HELD' ? soonest.holdUntil : soonest.expiresAt) - Date.now()) / 3600000)) : 0;

  const lead = !list ? L('正在读取你的号码和短信…', 'Loading your numbers and messages…')
    : !list.length ? L(`欢迎来到${name}。挑一个号码，它在租期内只属于你。`, `Welcome to ${name}. Pick a number — it\'s yours alone for the whole term.`)
    : urgent ? L(<>有 <b>{urgent}</b> 件事会影响收码，建议先处理。</>, <><b>{urgent}</b> issues are affecting your messages — handle them first.</>)
    : unread ? L(`${active.length} 个号码在线，${unread} 条短信还没看。`, `${plural(active.length, 'number')} online, ${plural(unread, 'unread message')}.`)
    : L(`${active.length} 个号码在线，一切正常。`, `${plural(active.length, 'number')} online, all good.`);

  return <>
    <PageHead eyebrow={<>{todayLine()}{user.publicNo ? ` · U${user.publicNo}` : ''}</>} title={greetingTitle(user.displayName)} lead={lead}
      actions={<><a className="ol-btn ol-btn-ghost ol-btn-md" href="/app/inbox"><Inbox size={15} aria-hidden="true" />{L('收件箱', 'Inbox')}{unread ? ` · ${unread}` : ''}</a><a className="ol-btn ol-btn-primary ol-btn-md" href="/buy" onClick={() => track('cta_click', { button: 'pick_number', position: 'buyer_home' })}><ShoppingBag size={15} aria-hidden="true" />{L('挑新号码', 'Get a number')}</a></>} />
    <CampaignStrip onChanged={reloadAll} />
    {soonest && <div style={{ marginBottom: 18 }}>
      <Notice tone="warn">
        <div className="ol-row" style={{ flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
          <span>
            <b>{soonest.status === 'HELD'
              ? L(`号码 ${formatPhone(soonest.number)} 已进入保留期（剩约 ${soonestHours} 小时）`, `${formatPhone(soonest.number)} is in its grace period (~${soonestHours}h left)`)
              : L(`号码 ${formatPhone(soonest.number)} 将在 ${soonestHours <= 24 ? `${Math.max(1, soonestHours)} 小时` : `${Math.ceil(soonestHours / 24)} 天`}内到期`, `${formatPhone(soonest.number)} expires in ${soonestHours <= 24 ? `${Math.max(1, soonestHours)}h` : `${Math.ceil(soonestHours / 24)}d`}`)}</b>
            {expiringSoon.length > 1 && L(`（共 ${expiringSoon.length} 个号码临期）`, ` (${expiringSoon.length} numbers expiring soon)`)}
            {' · '}
            {L('提前续费不断线，也可选择低价保号留住号码。', 'Renew early to avoid any pause, or choose low-cost hold to keep the number.')}
          </span>
          <span className="ol-row" style={{ gap: 8 }}>
            <a className="ol-btn ol-btn-primary ol-btn-sm" href={`/app/numbers/${soonest.id}`}>{L('一键续费 / 保号', 'Renew / hold')}</a>
            {expiringSoon.length > 1 && <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/app/numbers">{L('查看全部', 'View all')}</a>}
          </span>
        </div>
      </Notice>
    </div>}

    {list && !list.length ? <Welcome balance={user.pointsBalance} /> : <>
      <div className="oc-kpis">
        <Kpi label={L('在用号码', 'Active numbers')} icon={Smartphone} tone="seal" value={list ? active.length : undefined} href="/app/numbers"
          side={list && list.length ? <Ring value={active.length / list.length * 100} tone="seal" label={L(`在用 ${active.length} / ${list.length}`, `Active ${active.length} / ${list.length}`)} /> : undefined}
          foot={list && <span>{list.length - active.length ? L(`另有 ${list.length - active.length} 个已到期`, `${list.length - active.length} more expired`) : L('全部号码都在有效订阅期内', 'All numbers are within their active subscription')}</span>} />
        <Kpi label={L('未读消息', 'Unread')} icon={MailOpen} tone={unread ? 'info' : undefined} value={list ? unread : undefined} href="/app/inbox" foot={list && <span>{unread ? L('打开收件箱查看', 'Open the inbox') : L('全部已读', 'All read')}</span>} />
        <Kpi label={L('近 7 天重要通知', 'Key alerts, last 7 days')} icon={KeyRound} tone="ok" value={daily.data && !daily.error ? codesWeek : undefined} href="/app/inbox?only=code"
          side={daily.data && !daily.error ? <Sparkline values={week.map(r => r.value)} /> : undefined} foot={daily.error ? <span>{L('统计加载失败', 'Failed to load stats')}</span> : daily.data ? <span>{L('共', 'Total')} {week.reduce((s, r) => s + r.value, 0)} {L('条消息', 'messages')}</span> : undefined} />
        <Kpi label={L('账单款项', 'Billing')} icon={Coins} money value={user.pointsBalance} href="/app/points" side={balances.length > 1 ? <Sparkline values={balances} /> : undefined}
          foot={<span>{quotaTotal ? L(`在用号码剩余配额 ${quotaLeft}/${quotaTotal} 条`, `Quota left on active numbers: ${quotaLeft}/${quotaTotal}`) : isShop ? L('由店主处理结算', 'Handled by store owner') : L('美元结算，支持按月续订', 'USD billing · monthly renewals')}</span>} />
      </div>

      <div className="oc-grid">
        <Panel span={7} title={L('最新重要通知', 'Latest alerts')} desc={L('所有工作号码中最新到达的关键消息，一键复制参考号', 'Newest key alert across your numbers — click to copy')} action={<a href="/app/inbox?only=code">{L('全部通知', 'All alerts')}</a>}>
          <CodeHero message={latestCode} ago={ago} />
          {msgs && msgs.filter(m => m.code).length > 1 && <div className="ob-recent">
            <p>{L('更早的通知', 'Earlier alerts')}</p>
            {msgs.filter(m => m.code).slice(1, 5).map(m => <div key={m.id} className="ob-recent-row">
              <span className="ob-line-time"><b>{clockOf(m.receivedAt)}</b><small>{ago(m.receivedAt)}</small></span>
              <span><b title={m.sender}>{senderText(m.sender, m.body)}</b><small>{L('尾号', 'Ending')} {last4(m.number)}</small></span>
              <CodePill code={m.code!} /></div>)}
          </div>}
        </Panel>
        <Panel span={5} title={L('需要留意', 'Needs attention')} desc={L('到期、额度和未读，按紧急程度排序', 'Expiry, quota and unread, most urgent first')}>{!list ? <SkeletonRows /> :
          <AlertList items={alerts} onDismiss={dismissAlert} empty={<><Seal chars="安" size={52} /><b>{L('一切安好', 'All good')}</b><span>{L('号码在租期内、额度充足，新的提醒会出现在这里。', 'Your numbers are active with quota to spare. New reminders will appear here.')}</span></>} />}</Panel>
      </div>

      <div className="oc-grid">
        <Panel span={12} title={L('我的号码', 'My numbers')} desc={list ? L(`${shown.length} 个号码 · 点开查看短信或续费`, `${plural(shown.length, 'number')} · open one to see messages or renew`) : undefined} action={<a href="/app/numbers">{L('管理号码', 'Manage')}</a>}>
          {!list ? <SkeletonRows /> : shown.length ? <div className="ob-leases">{shown.map((l, i) => <LeaseCard key={l.id} lease={l} index={i} latest={latestByLease.get(l.id)} />)}
            <a href="/buy" className="ob-lease ob-lease-add"><Sparkles size={22} aria-hidden="true" /><b>{L('再挑一个号码', 'Get another number')}</b><span>{L('不同业务用不同号码，互不干扰', 'Use separate numbers for separate things')}</span></a></div>
            : <Empty icon={Smartphone} title={L('暂无在用订阅号码', 'No active numbers')} desc={L('历史消息仍然可以在「我的号码」里查看。', 'Past messages are still available in "My numbers".')} action={<a className="ol-btn ol-btn-primary ol-btn-sm" href="/buy">{L('订阅新号码', 'Get a number')}</a>} />}
        </Panel>
      </div>

      <div className="oc-grid">
        <Panel span={8} title={L('消息接收趋势', 'Message trend')} desc={L('按收到时间统计', 'By time received')} action={<Segmented label={L('时间范围', 'Time range')} value={range} onChange={setRange} options={[{ value: 7, label: L('7 天', '7 d') }, { value: 14, label: L('14 天', '14 d') }, { value: 30, label: L('30 天', '30 d') }]} />}>
          {Boolean(daily.error) ? <ErrorBox error={daily.error} onRetry={daily.reload} /> : !daily.data ? <SkeletonRows rows={5} /> : <>
            <div className="oc-chart-stats"><div><b>{trendTotal}</b><span>{L('条消息', 'messages')}</span></div><div><b>{(trendTotal / range).toFixed(1)}</b><span>{L('日均', 'per day')}</span></div>
              <div><b>{codesTotal}</b><span>{L('条重要通知', 'key alerts')}</span></div></div>
            {trendTotal ? <Bars key={range} rows={trend} unit={L(' 条', ' SMS')} /> : <Empty icon={MessageSquare} title={L('这段时间没有短信', 'No messages in this period')} desc={L('号码收到短信后，趋势会显示在这里。', 'The trend appears once your numbers receive messages.')} />}</>}
        </Panel>
        <Panel span={4} title={L('常用于', 'Used for')} desc={L('最常给你发短信的应用', 'Apps that text you most')}><Senders messages={msgs} /></Panel>
      </div>

      <div className="oc-grid">
        <Panel span={7} title={L('最新短信', 'Latest messages')} desc={L('全部号码，最新的在最上面', 'All numbers, newest first')} action={<a href="/app/inbox">{L('收件箱', 'Inbox')}</a>} pad={false}>
          {!msgs ? <div className="oc-panel-body"><SkeletonRows /></div> : msgs.length ? <div className="oc-feed">{msgs.slice(0, 6).map(m => <MessageItem key={m.id} m={m} ago={ago} fresh={!m.readAt} />)}</div>
            : <Empty icon={MessageSquare} title={L('还没有短信', 'No messages yet')} desc={L('新短信一般 1 分钟内出现，页面会自动刷新。', 'New messages usually appear within a minute; the page refreshes automatically.')} />}
        </Panel>
        <Panel span={5} title={L('账单动态', 'Billing activity')} desc={L('套餐订阅与账单流水', 'Subscription payments & history')} action={<a href="/app/points">{L('账单明细', 'Billing history')}</a>}>
          {!points.data ? <SkeletonRows /> : points.data.items.length ? <ol className="ob-timeline">{points.data.items.slice(0, 6).map(p => <li key={p.id} data-tone={p.points >= 0 ? 'ok' : 'seal'}>
            <span><b>{pointKind[p.kind]}</b><small>{pointsDescription(p.description)}</small></span>
            <span className="ob-tl-amt"><b>{usd(p.points, { sign: true })}</b><small>{ago(p.createdAt)}</small></span></li>)}</ol>
            : <Empty icon={Coins} title={L('还没有账单记录', 'No billing activity yet')} />}
        </Panel>
      </div>
    </>}
    <EcosystemGuide position="buyer_home" />
  </>;
}

/** First visit: no numbers yet. Explain the three steps and show plan prices. */
function Welcome({ balance }: { balance: number }) {
  const { isShop } = useSiteBrand();
  const summary = useLoad(signal => api.summary(signal));
  const steps = [
    { n: '一', t: L('选号码与套餐', 'Pick a number & plan'), d: L('按美国城市区号挑选云端工作号码，选定后锁定 10 分钟便于完成结算。', 'Choose a US business number by area code; held for 10 minutes while you check out.') },
    { n: '二', t: L('完成在线付款', 'Complete payment'), d: L('按选定周期以美元（USD）支付套餐订单，付款后立即激活工作台。', 'Pay for your selected subscription term in USD; your workspace activates right away.') },
    { n: '三', t: L('查收与转发业务消息', 'Manage & forward messages'), d: L('在网页收件箱实时查看业务通知，并可配置邮件或 Webhook 转发给团队。', 'Read incoming business alerts in your web inbox or forward via email and webhooks.') },
  ];
  return <div className="oc-grid">
    <Panel span={8} title={L('三步开通美区云端工作号码', 'Launch your US cloud number in three steps')} desc={L('订阅期内独立专属托管，数据严格隔离', 'Dedicated workspace hosting throughout your subscription with strict isolation')}>
      <ol className="ob-steps">{steps.map((s, i) => <li key={s.n} style={{ animationDelay: `${i * 90}ms` }}><Seal chars={s.n} size={44} tone={i ? 'hollow' : 'red'} /><b>{s.t}</b><p>{s.d}</p></li>)}</ol>
      <div className="ob-welcome-cta"><a className="ol-btn ol-btn-primary ol-btn-lg" href="/buy" onClick={() => track('cta_click', { button: 'pick_number', position: 'buyer_home' })}><ShoppingBag size={16} aria-hidden="true" />{L('浏览套餐与号码', 'Browse plans & numbers')}</a>
        <span>{L('可用待结款项', 'Available credit')} <b className="oc-num">{usd(balance)} USD</b></span></div>
    </Panel>
    <Panel span={4} title={L('公开套餐价格 (USD)', 'Plan pricing (USD)')} desc={isShop ? L('由店主处理本店结算', 'Store billing handled by owner') : L('美元透明标价，按期直付', 'Transparent USD term pricing')}>{!summary.data ? <SkeletonRows /> : <div className="ob-plans">
      {summary.data.plans.map(p => <div key={p.days} data-ok={balance >= p.points || undefined}><b>{p.days}<small> {L('天', 'days')}</small></b><span className="oc-num">{usd(p.points)} USD</span>
        {balance >= p.points ? <Pill tone="ok">{L('可直接开通', 'Ready to activate')}</Pill> : <Pill>{L('应付', 'Due')} {usd(p.points - balance)}</Pill>}</div>)}
      <p>{summary.data.countries.map(c => L(`${c.name} · ${c.available} 个号码可选`, `${c.id === 'us' ? 'United States' : c.name} · ${c.available} numbers available`)).join(L('，', ', '))}</p></div>}</Panel>
  </div>;
}

// ---------------------------------------------------------------- 收件箱
type Only = 'all' | 'code' | 'unread';
export function InboxPage({ leases, inbox }: BuyerCtx) {
  useTitle(L('收件箱', 'Inbox'));
  const ago = useAgo();
  const query = window.location.search;
  const initial = new URLSearchParams(query);
  const [lease, setLease] = useState(initial.get('lease') ?? 'all');
  const [only, setOnly] = useState<Only>(initial.get('only') === 'code' ? 'code' : initial.get('only') === 'unread' ? 'unread' : 'all');
  const [term, setTerm] = useState('');
  const [phone, setPhone] = useState(initial.get('number') ?? '');
  const lastQuery = useRef(query);
  useEffect(() => {
    if (lastQuery.current === query) return;
    lastQuery.current = query;
    const params = new URLSearchParams(query);
    setLease(params.get('lease') ?? 'all');
    setOnly(params.get('only') === 'code' ? 'code' : params.get('only') === 'unread' ? 'unread' : 'all');
    setPhone(params.get('number') ?? '');
  }, [query]);
  const list = leases.data ?? [];
  const msgs = inbox.data;
  // Messages unread when this page opened keep their highlight for the visit, even after they are marked read.
  const unreadAtOpen = useRef<Set<string> | null>(null);
  if (msgs && !unreadAtOpen.current) unreadAtOpen.current = new Set(msgs.filter(m => !m.readAt).map(m => m.id));
  useEffect(() => {
    if (!msgs) return;
    const visit = unreadAtOpen.current ??= new Set<string>();
    const byLease = new Map<string, string[]>();
    for (const m of msgs) if (!m.readAt) {
      // Count every arrival of this visit before marking it read, so "New this visit" keeps later codes.
      visit.add(m.id);
      byLease.set(m.leaseId, [...(byLease.get(m.leaseId) ?? []), m.id]);
    }
    if (!byLease.size) return;
    void Promise.all([...byLease].map(([id, ids]) => api.markRead(id, ids).catch(() => undefined))).then(() => leases.reload());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgs]);
  const t = term.trim().toLowerCase();
  const tDigits = t.replace(/\D/g, '');
  // Number lookup ignores formatting and a leading US country code: "(201) 208-3048", "2012083048" and "+12012083048" all match.
  const p = phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const rows = (msgs ?? []).filter(m => (lease === 'all' || m.leaseId === lease) && (only !== 'code' || m.code) && (only !== 'unread' || unreadAtOpen.current?.has(m.id))
    && (!p || m.number.replace(/\D/g, '').includes(p))
    && (!t || m.sender.toLowerCase().includes(t) || (tDigits.length >= 3 && m.sender.replace(/\D/g, '').includes(tDigits)) || m.body.toLowerCase().includes(t) || (m.code ?? '').includes(t)));
  const paged = usePaged(rows, 20, `${lease}|${only}|${t}|${p}`);
  const chips: ChipItem<string>[] = [{ value: 'all', label: L('全部号码', 'All numbers'), count: msgs?.length }, ...list.map(l => ({ value: l.id, label: L(`尾号 ${last4(l.number)}`, `Ending ${last4(l.number)}`), count: (msgs ?? []).filter(m => m.leaseId === l.id).length, tone: l.status === 'ACTIVE' ? 'ok' as const : 'mute' as const }))];
  const scoped = lease === 'all' ? msgs : msgs?.filter(m => m.leaseId === lease);
  const latestCode = !scoped ? undefined : scoped.find(m => m.code) ?? null;

  return <>
    <PageHead eyebrow={L('收件箱', 'Inbox')} title={L('所有号码的短信', 'Messages from all numbers')} lead={L('每 12 秒自动检查一次新短信；打开这个页面即视为已读。只显示你租期内收到的短信。', 'Checks for new messages every 12 seconds; opening this page marks them read. Only messages from your term are shown.')} />
    <div className="oc-split">
      <Panel pad={false}>
        <div className="oc-toolbar"><Chips label={L('按号码筛选', 'Filter by number')} items={chips} value={lease} onChange={setLease} /></div>
        <div className="oc-toolbar">
          <Segmented label={L('类型', 'Type')} value={only} onChange={setOnly} options={[{ value: 'all', label: L('全部', 'All') }, { value: 'code', label: L('只看验证码', 'Codes only') }, { value: 'unread', label: L('本次新到', 'New this visit') }]} />
          <span className="oc-grow" />{lease === 'all' && <SearchField value={phone} onChange={setPhone} inputMode="tel" placeholder={L('输入手机号码查询', 'Look up by phone number')} />}
          <SearchField value={term} onChange={setTerm} placeholder={L('搜索发件方、内容或验证码', 'Search sender, text or code')} />
        </div>
        {!msgs && inbox.error ? <div className="oc-panel-body"><ErrorBox error={inbox.error} onRetry={inbox.reload} /></div>
          : !msgs ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !rows.length
          ? <Empty icon={Inbox} title={msgs.length ? (lease !== 'all' && only === 'all' && !t && !p ? L('这个号码还没有短信', 'No messages from this number yet') : L('没有符合条件的短信', 'No matching messages')) : L('收件箱是空的', 'Your inbox is empty')} desc={msgs.length ? (lease !== 'all' && only === 'all' && !t && !p ? L('在这个号码收到验证码后会显示在这里。', 'Messages sent to this number will appear here.') : L('换个筛选条件试试。', 'Try a different filter.')) : L('在 App 里填入你的号码请求验证码，短信会出现在这里。', 'Enter your number in an app to request a code — messages will appear here.')} />
          : <div className="oc-feed">{paged.visible.map(m => <MessageItem key={m.id} m={m} ago={ago} fresh={unreadAtOpen.current?.has(m.id)} showNumber={lease === 'all'} />)}</div>}
        <Pager page={paged.page} pages={paged.pages} total={paged.total} unit={L('条短信', 'messages')} onPage={paged.setPage} />
      </Panel>
      <div className="oc-sticky ob-side">
        <Panel title={L('最新验证码', 'Latest code')} desc={lease === 'all' ? L('全部号码', 'All numbers') : L(`尾号 ${last4(list.find(l => l.id === lease)?.number ?? '')}`, `Ending ${last4(list.find(l => l.id === lease)?.number ?? '')}`)}><CodeHero message={latestCode} ago={ago} showNumber={lease === 'all'} /></Panel>
        <Panel title={L('发件方', 'Senders')} desc={L('谁在给这些号码发短信', 'Who\'s texting these numbers')}><Senders messages={scoped} /></Panel>
        <NotifyCard />
        <p className="ob-side-note"><BellRing size={13} aria-hidden="true" /><span>{L('每页只读取每个号码最近的短信；更早的记录在', 'Each page loads only recent messages per number; find older ones in')} <a href="/app/numbers">{L('号码详情', 'number details')}</a>{L('里翻看。', '.')}</span></p>
      </div>
    </div>
  </>;
}

