import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { OwnlineLease, OwnlineMessage } from '@linepool/contracts/ownline';
import { api, errorText } from '../../lib/api';
import { L } from '../../lib/i18n';
import { dayHeading, isShortCode, listTime, phoneText, senderText, serviceName, timeText } from '../../lib/format';
import { Bubble, DayDivider } from '../../design/Bubble';
import { CodeCard, CopyButton } from '../../design/CodeCard';
import { SkeletonRows } from '../../design/feedback';
import { IconArrowLeft, IconCheck, IconSearch } from '../../design/icons';
import { Composer } from '../../design/Composer';
import { ThreadList, type ThreadSummary } from '../../design/ThreadList';
import { Arrow, Button, Label, LinkButton, Notice } from '../../design/primitives';
import { ConsoleShell } from './ConsoleShell';
import { leaseStatusText } from './Numbers';
import { groupConversations, latestCode } from './threads';

export function ThreadPage() {
  const { leaseId = '' } = useParams();
  return (
    <ConsoleShell fill leaseId={leaseId} lineHref={id => `/app/n/${id}`}>
      {leases => {
        const lease = leases.find(item => item.id === leaseId);
        if (!lease) {
          return (
            <div className="dx-page">
              <Notice role="alert">{L('找不到这条线路，可能已经释放。', 'This line was not found; it may have been released.')}</Notice>
              <LinkButton to="/app" variant="outline">{L('回到我的号码', 'Back to my numbers')}</LinkButton>
            </div>
          );
        }
        return <Conversations key={lease.id} lease={lease} />;
      }}
    </ConsoleShell>
  );
}

function counterpartyTitle(counterparty: string) {
  return senderText(counterparty);
}

/** The recognisable name for a conversation: the sender if it is a name, else a service signed in the latest text. */
function conversationName(counterparty: string, messages: OwnlineMessage[]) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const name = serviceName(counterparty, messages[index]!.body);
    if (name) return name;
  }
  return null;
}

function Conversations({ lease }: { lease: OwnlineLease }) {
  const [search, setSearch] = useSearchParams();
  const [asideOpen, setAsideOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [activeHandoverId, setActiveHandoverId] = useState<string | null>(null);
  const [aiConsentChecked, setAiConsentChecked] = useState(false);
  const client = useQueryClient();
  const aiPrefs = useQuery({
    queryKey: ['duplex-ai-preferences'],
    queryFn: ({ signal }) => api.aiPreferences(signal),
    retry: false,
  });
  const toggleAi = useMutation({
    mutationFn: (enable: boolean) => api.updateAiPreferences({ copilotEnabled: enable, consentAccepted: enable }),
    onSuccess: () => {
      setAiConsentChecked(false);
      void client.invalidateQueries({ queryKey: ['duplex-ai-preferences'] });
    },
  });
  const clearAiCtx = useMutation({
    mutationFn: () => api.clearAiContext(),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['duplex-ai-preferences'] }),
  });
  const handovers = useQuery({
    queryKey: ['lease-handovers', lease.id],
    queryFn: ({ signal }) => api.leaseHandovers(lease.id, signal),
    retry: false,
  });
  const handoverMsgs = useQuery({
    queryKey: ['lease-handover-messages', lease.id, activeHandoverId],
    queryFn: ({ signal }) => api.handoverMessages(lease.id, activeHandoverId!, undefined, signal),
    enabled: !!activeHandoverId,
    retry: false,
  });
  const messages = useInfiniteQuery({
    queryKey: ['messages', lease.id],
    queryFn: ({ pageParam, signal }) => api.messages(lease.id, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor ?? undefined,
    refetchInterval: 10_000,
  });
  const all = useMemo(() => messages.data?.pages.flatMap(page => page.items) ?? [], [messages.data]);
  const conversations = useMemo(() => groupConversations(all), [all]);
  const requested = search.get('with');
  const active = conversations.find(item => item.counterparty === requested) ?? null;
  const desktopActive = active ?? conversations[0] ?? null;
  const code = latestCode(all);

  const markRead = useMutation({
    mutationFn: (ids: string[]) => api.markRead(lease.id, ids),
    onSuccess: () => { for (const key of [['messages', lease.id], ['inbox-page', lease.id], ['leases']]) client.invalidateQueries({ queryKey: key }); },
  });
  // On a phone the list is shown alone until a conversation is opened; only an opened conversation counts as read.
  const wide = useWide();
  const viewing = wide ? desktopActive : active;
  const unreadIds = viewing?.messages.filter(item => !item.readAt).map(item => item.id) ?? [];
  const unreadKey = unreadIds.join(',');
  useEffect(() => {
    if (unreadIds.length && !markRead.isPending) markRead.mutate(unreadIds.slice(0, 200));
  }, [unreadKey]);

  const needle = filter.trim().toLowerCase();
  const threads: ThreadSummary[] = conversations.filter(item => !needle || item.counterparty.toLowerCase().includes(needle)
    || item.messages.some(message => message.body.toLowerCase().includes(needle))).map(item => ({
    key: item.counterparty,
    counterparty: item.counterparty,
    title: counterpartyTitle(item.counterparty),
    name: conversationName(item.counterparty, item.messages),
    code: item.latest.code,
    time: listTime(item.latest.receivedAt),
    last: item.latest.body,
    unread: item.unread > 0,
    to: `/app/n/${lease.id}?with=${encodeURIComponent(item.counterparty)}`,
  }));

  const layout = ['dx-thread-layout', active ? 'dx-thread-layout--has-thread' : '', asideOpen ? 'dx-thread-layout--aside-open' : ''].join(' ');
  const held = lease.status !== 'ACTIVE';

  return (
    <div className={layout}>
      <section className="dx-thread-layout__list" aria-label={L('会话', 'Conversations')}>
        <div className="dx-thread-tools">
          <label className="dx-search">
            <IconSearch size={16} />
            <span className="dx-visually-hidden">{L('搜索会话', 'Search conversations')}</span>
            <input type="search" value={filter} onChange={event => setFilter(event.target.value)} placeholder={L('搜索号码或内容', 'Search number or text')} />
          </label>
          <button type="button" className="dx-icon-btn dx-icon-btn--line" title={L('全部标为已读', 'Mark all read')} aria-label={L('全部标为已读', 'Mark all read')}
            disabled={!all.some(item => !item.readAt) || markRead.isPending}
            onClick={() => markRead.mutate(all.filter(item => !item.readAt).map(item => item.id).slice(0, 200))}><IconCheck size={18} /></button>
        </div>
        {messages.isPending ? <div style={{ padding: 14 }}><SkeletonRows rows={5} height={64} /></div> : null}
        {messages.isError ? <div style={{ padding: 22 }}><Notice role="alert">{errorText(messages.error)}</Notice></div> : null}
        {messages.isSuccess && conversations.length === 0 ? (
          <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Label>{L('还没有短信', 'No messages yet')}</Label>
            <p className="dx-muted" style={{ margin: 0 }}>{L(`把 ${phoneText(lease.number)} 填到需要验证的地方，短信到了会自动出现在这里。`, `Use ${phoneText(lease.number)} wherever you need a code; texts appear here automatically.`)}</p>
          </div>
        ) : null}
        <ThreadList threads={threads} activeKey={desktopActive?.counterparty ?? null} label={L('会话列表', 'Conversation list')} />
        {messages.hasNextPage ? (
          <div style={{ padding: 16 }}>
            <Button variant="outline" block onClick={() => messages.fetchNextPage()} disabled={messages.isFetchingNextPage}>
              {messages.isFetchingNextPage ? L('读取中', 'Loading') : L('更早的短信', 'Older messages')}
            </Button>
          </div>
        ) : null}
      </section>

      <section className="dx-thread-layout__conv" aria-label={desktopActive ? L(`与 ${counterpartyTitle(desktopActive.counterparty)} 的会话`, `Conversation with ${counterpartyTitle(desktopActive.counterparty)}`) : L('会话', 'Conversation')}>
        <div className="dx-conv-head">
          <Link to={`/app/n/${lease.id}`} className="dx-icon-btn dx-conv-head__back" onClick={() => setSearch({})} aria-label={L('返回会话列表', 'Back to conversations')}><IconArrowLeft /></Link>
          <span className="dx-conv-head__title">
            <strong>{desktopActive ? (conversationName(desktopActive.counterparty, desktopActive.messages) ?? counterpartyTitle(desktopActive.counterparty)) : L('会话', 'Conversation')}</strong>
            <span>{desktopActive && conversationName(desktopActive.counterparty, desktopActive.messages) && !/[A-Za-z]/.test(desktopActive.counterparty) ? `${counterpartyTitle(desktopActive.counterparty)} · ` : ''}{L(`收件号码 ${phoneText(lease.number)}`, `to ${phoneText(lease.number)}`)}{desktopActive ? ` · ${L(`${desktopActive.messages.length} 条`, `${desktopActive.messages.length} messages`)}` : ''}</span>
          </span>
          {desktopActive && !isShortCode(desktopActive.counterparty) ? <CopyButton text={desktopActive.counterparty} className="dx-btn--ghost" label={L('复制号码', 'Copy number')} /> : null}
          <Button variant="outline" className="dx-conv-head__details" onClick={() => setAsideOpen(open => !open)} aria-expanded={asideOpen}>{L('详情', 'Details')}</Button>
        </div>
        <ConversationScroll key={desktopActive?.counterparty ?? 'none'} messages={desktopActive?.messages ?? []} />
        {held ? (
          <div style={{ padding: '14px 24px', borderTop: '1px solid var(--dx-line)', display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>{leaseStatusText(lease)}</span>
            {lease.renewable ? <LinkButton to={`/app/numbers/${lease.id}?renew=1`}>{L('续租恢复收码', 'Renew to resume')} <Arrow /></LinkButton> : null}
          </div>
        ) : null}
        <Composer
          from={phoneText(lease.number).replace('+1 ', '')}
          enabled={false}
          disabledReason={L('发送功能即将开放，现在可以正常收短信', 'Sending is coming soon; receiving works now')}
        />
      </section>

      <aside className="dx-thread-layout__aside" aria-label={L('详情', 'Details')}>
        {asideOpen ? (
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--dx-line)' }}>
            <Button variant="ghost" onClick={() => setAsideOpen(false)}>{L('关闭', 'Close')}</Button>
          </div>
        ) : null}
        {desktopActive ? (
          <div className="dx-aside-block">
            <Label>{L('对方', 'Contact')}</Label>
            <strong className="dx-aside-name">{conversationName(desktopActive.counterparty, desktopActive.messages) ?? counterpartyTitle(desktopActive.counterparty)}</strong>
            {(conversationName(desktopActive.counterparty, desktopActive.messages) ?? counterpartyTitle(desktopActive.counterparty)) !== counterpartyTitle(desktopActive.counterparty)
              ? <span style={{ fontSize: 15 }}>{counterpartyTitle(desktopActive.counterparty)}</span> : null}
            <span className="dx-muted" style={{ fontSize: 13 }}>{L(`共 ${desktopActive.messages.length} 条`, `${desktopActive.messages.length} messages`)}</span>
          </div>
        ) : null}
        <CodeCard code={code?.code ?? null} source={code ? (serviceName(code.sender, code.body) ?? counterpartyTitle(code.sender)) : undefined} time={code ? listTime(code.receivedAt) : undefined} />
        <div className="dx-aside-block">
          <Label>{L('线路', 'Line')}</Label>
          <span style={{ fontSize: 15 }}>{leaseStatusText(lease)}</span>
          {lease.renewable ? <LinkButton to={`/app/numbers/${lease.id}?renew=1`} variant="outline">{L('续租', 'Renew')}</LinkButton> : null}
          <LinkButton to={`/app/forwarding?lease=${lease.id}`} variant="ghost" style={{ paddingLeft: 0, justifyContent: 'flex-start' }}>{L('设置验证码转发', 'Set up forwarding')} <Arrow /></LinkButton>
        </div>
        {(handovers.data?.length ?? 0) > 0 ? (
          <div className="dx-aside-block">
            <Label>{L('已授权交接历史（只读）', 'Authorized Handover History')}</Label>
            {handovers.data!.map(g => (
              <div key={g.id} style={{ display: 'grid', gap: 6, padding: '8px 0', borderBottom: '1px solid var(--dx-line)' }}>
                <span style={{ fontSize: 13 }}>{g.reason}</span>
                <span className="dx-muted" style={{ fontSize: 12 }}>
                  {L('有效期至', 'Expires')}: {new Date(g.expiresAt).toLocaleDateString()}
                </span>
                <Button variant="outline" onClick={() => setActiveHandoverId(g.id)}>
                  {L('查看交接业务记录', 'View handover thread')}
                </Button>
              </div>
            ))}
          </div>
        ) : null}
        {aiPrefs.data ? (
          <div className="dx-aside-block">
            <Label>{L('AI 助手授权与数据边界', 'AI Assistant Consent')}</Label>
            <span style={{ fontSize: 13 }}>
              {aiPrefs.data.effectiveCopilotAllowed
                ? L(`已启用（本月已用 ${aiPrefs.data.monthlyUsage.calls} / ${aiPrefs.data.monthlyAiCreditsCap} 次）`, `Enabled (${aiPrefs.data.monthlyUsage.calls} / ${aiPrefs.data.monthlyAiCreditsCap} this month)`)
                : !aiPrefs.data.siteCopilotEnabled
                  ? L('平台当前已暂停 AI 助手服务', 'AI assistant is currently paused platform-wide')
                  : !aiPrefs.data.teamAiAllowed
                    ? L('团队未开启 AI 策略（已强制关闭）', 'Disabled by team AI policy')
                    : L('默认关闭（未开启前不向模型发送任何短信）', 'Off by default (nothing is sent to AI)')}
            </span>
            <span className="dx-muted" style={{ fontSize: 12 }}>
              {L('启用后仅按需处理非验证码业务短信；验证码、密码重置与敏感鉴权由规则层本地过滤，关闭立即清理 AI 缓存与上下文。', 'Only non-auth business messages are sent on demand; OTPs and auth alerts are stripped locally. Turning off purges AI context immediately.')}
            </span>
            {toggleAi.isError ? <Notice role="alert">{errorText(toggleAi.error)}</Notice> : null}
            {clearAiCtx.isError ? <Notice role="alert">{errorText(clearAiCtx.error)}</Notice> : null}
            {aiPrefs.data.copilotEnabled ? (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button variant="outline" disabled={toggleAi.isPending} onClick={() => toggleAi.mutate(false)}>
                  {L('关闭 AI 并清理上下文', 'Disable & Purge AI')}
                </Button>
                <Button variant="ghost" disabled={clearAiCtx.isPending} onClick={() => clearAiCtx.mutate()}>
                  {L('立即清理缓存', 'Clear AI cache')}
                </Button>
              </div>
            ) : (aiPrefs.data.siteCopilotEnabled && aiPrefs.data.teamAiAllowed) ? (
              <div style={{ display: 'grid', gap: 8 }}>
                <label style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 12 }}>
                  <input type="checkbox" checked={aiConsentChecked} onChange={e => setAiConsentChecked(e.target.checked)} />
                  <span>{L('我同意按需将非敏感业务短信发送至 AI 辅助处理（可随时关闭并清除上下文）', 'I consent to on-demand AI processing of non-auth messages (revocable anytime)')}</span>
                </label>
                <Button variant="outline" disabled={!aiConsentChecked || toggleAi.isPending} onClick={() => toggleAi.mutate(true)}>
                  {L('启用 AI 助手', 'Enable AI Assistant')}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </aside>
      {activeHandoverId ? (
        <div className="np-team-modal-backdrop" role="dialog" aria-modal="true" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'grid', placeItems: 'center', padding: 16, zIndex: 60 }}>
          <div style={{ width: '100%', maxWidth: 640, maxHeight: '85vh', overflowY: 'auto', background: 'var(--dx-paper, #fff)', color: 'var(--dx-ink, #111)', border: '1px solid var(--dx-ink, #111)', padding: 20, display: 'grid', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <strong>{L('已授权业务交接记录（只读）', 'Authorized Business Handover (Read-Only)')}</strong>
              <Button variant="ghost" onClick={() => setActiveHandoverId(null)}>{L('关闭', 'Close')}</Button>
            </div>
            {handoverMsgs.isPending ? <p className="dx-muted">{L('正在读取授权记录…', 'Loading handover messages…')}</p> : null}
            {handoverMsgs.isError ? <Notice role="alert">{errorText(handoverMsgs.error)}</Notice> : null}
            {handoverMsgs.data ? (
              <>
                <p className="dx-muted" style={{ margin: 0, fontSize: 13 }}>
                  {L(
                    `授权原因：${handoverMsgs.data.grant.reason} · 系统已自动排除 ${handoverMsgs.data.excludedSensitiveCount} 条验证码/敏感鉴权及短码消息，本次只读访问已写入团队审计日志。`,
                    `Reason: ${handoverMsgs.data.grant.reason} · Automatically excluded ${handoverMsgs.data.excludedSensitiveCount} OTP/sensitive auth messages; this read-only access is audited.`,
                  )}
                </p>
                {handoverMsgs.data.items.length === 0 ? (
                  <p className="dx-muted">{L('授权范围内暂无非敏感业务对话记录。', 'No non-sensitive business messages in the authorized window.')}</p>
                ) : (
                  <div style={{ display: 'grid', gap: 8 }}>
                    {handoverMsgs.data.items.map(item => (
                      <div key={item.id} style={{ padding: '10px 12px', border: '1px solid var(--dx-line, #ddd)', display: 'grid', gap: 4 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, opacity: 0.75 }}>
                          <span>{item.direction === 'IN' ? L(`收到 · ${phoneText(item.peer)}`, `From · ${phoneText(item.peer)}`) : L(`发出 · ${phoneText(item.peer)}`, `To · ${phoneText(item.peer)}`)}</span>
                          <span>{new Date(item.at).toLocaleString()}</span>
                        </div>
                        <div style={{ whiteSpace: 'pre-wrap', fontSize: 14 }}>{item.text}</div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function useWide() {
  const query = '(min-width: 720px)';
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setWide(list.matches);
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, []);
  return wide;
}

function ConversationScroll({ messages }: { messages: OwnlineMessage[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useRef<Set<string> | null>(null);
  const last = messages[messages.length - 1]?.id;
  useEffect(() => {
    const element = ref.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [last]);
  // Messages present when the conversation first has data are not "new"; only later arrivals animate in.
  const firstPaint = seen.current === null && messages.length > 0;
  if (firstPaint) seen.current = new Set(messages.map(item => item.id));
  useEffect(() => { if (seen.current) messages.forEach(item => seen.current!.add(item.id)); });

  if (messages.length === 0) {
    return <div ref={ref} className="dx-conv-scroll"><p className="dx-muted" style={{ margin: 'auto', textAlign: 'center' }}>{L('选择左侧的会话', 'Pick a conversation')}</p></div>;
  }
  let previousDay = '';
  return (
    <div ref={ref} className="dx-conv-scroll" aria-live="polite" aria-relevant="additions">
      {messages.map(message => {
        const day = dayHeading(message.receivedAt);
        const divider = day !== previousDay;
        previousDay = day;
        return (
          <Fragment key={message.id}>
            {divider ? <DayDivider>{day}</DayDivider> : null}
            <Bubble direction="in" body={message.body} code={message.code} time={timeText(message.receivedAt)} fresh={Boolean(seen.current) && !seen.current!.has(message.id)} />
          </Fragment>
        );
      })}
    </div>
  );
}
