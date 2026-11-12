import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCheck, Clock3, Copy, Info, MessageSquare, RefreshCw, X } from 'lucide-react';
import type { ApiRequestOptions } from '../../../api/client';
import type { PcConnection, PcSession, User } from '../../../api/contracts';
import { queryClient, workspaceApi as api } from '../../../api/query-client';
import { useDisplayPreferences } from '../../../preferences/useDisplayPreferences';
import { navigate } from '../../../../app/router';
import { pcError } from '../../pc-components';
import { canReceive, smsEnabled, usePcMessages } from '../../pc/shared';
import { NumberPicker } from '../NumberPicker';
import { Chip, CodePill, Empty, Page, PageHead, Pager, Pill, SkeletonRows, useAgo, useCopy } from '../primitives';
import { deliveryOutcomeMeta } from '../diagnosis';

const pad = (value: number) => String(value).padStart(2, '0');

export default function Messages({ user, session, connection, numberId }: { user: User; session: PcSession; connection: PcConnection; numberId: string }) {
  const p = useDisplayPreferences();
  const ago = useAgo();
  const copy = useCopy();
  const [page, setPage] = useState(1);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [waitingUntil, setWaitingUntil] = useState<string | null>(null);
  const [, setClock] = useState(Date.now());
  const now = Date.now();
  const waiting = Boolean(waitingUntil && Date.parse(waitingUntil) > now);
  const selected = session.numbers.find(number => number.id === numberId);
  const digits = selected?.phoneNumber.replace(/[^\d]/g, '') ?? '';
  const activeQuery = { q: digits, status: 'ACTIVE' as const, pageSize: 5 };
  const activeSales = useQuery({ queryKey: ['pc-shop-sales', user.id, activeQuery], queryFn: ({ signal }) => api.pcShopSales(activeQuery, { signal }), staleTime: 30_000, enabled: Boolean(selected) }, queryClient);
  // The q search matches number fragments; keep only allocations that really use this number.
  const serving = selected ? (activeSales.data?.data ?? []).filter(order => order.numberId === selected.id) : [];
  const servingPlatforms = [...new Set(serving.map(order => order.platformName))].join('、');
  const canWait = numberId ? Boolean(selected && canReceive(selected, connection, now)) : smsEnabled(connection);
  const messages = usePcMessages(user.id, connection.id, { numberId, page, pageSize: 20 }, waiting ? 5_000 : 15_000);

  /* ---- Wait request queue and cleanup: carried over unchanged from the retired messages page ---- */
  const waitRequest = useRef<{ numberId: string | null; version: number } | null>(null);
  const version = useRef(0);
  const waitBusy = useRef(false);
  const waitQueue = useRef<Promise<void>>(Promise.resolve());
  const requestWait = useCallback((input: { numberId: string | null; waiting: boolean }, options?: ApiRequestOptions) => {
    const result = waitQueue.current.then(() => api.pcWait(input, options));
    waitQueue.current = result.then(() => {}, () => {});
    return result;
  }, []);
  // A wait belongs to one connection and number; switching either, or leaving the page, ends it.
  useEffect(() => {
    const current = ++version.current;
    setPage(1);
    setWaitingUntil(null);
    setBusy(state => state === 'wait' ? '' : state);
    return () => {
      version.current++;
      const demand = waitRequest.current;
      if (demand?.version === current) {
        waitRequest.current = null;
        void requestWait({ numberId: demand.numberId, waiting: false }, { keepalive: true }).catch(() => {});
      }
    };
  }, [connection.id, numberId, requestWait]);
  useEffect(() => {
    if (!waitingUntil) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [waitingUntil]);
  async function toggleWait() {
    if (waitBusy.current) return;
    waitBusy.current = true;
    const current = version.current;
    const target = numberId || null;
    const start = !waiting;
    setBusy('wait'); setError('');
    try {
      const result = await requestWait({ numberId: target, waiting: start });
      if (version.current !== current) {
        if (start) await requestWait({ numberId: target, waiting: false }, { keepalive: true });
        return;
      }
      waitRequest.current = start ? { numberId: target, version: current } : null;
      setWaitingUntil(result.data.waitingUntil); setClock(Date.now());
    } catch (cause) { if (version.current === current) setError(pcError(cause)); }
    finally { waitBusy.current = false; if (version.current === current) setBusy(''); }
  }
  async function markRead(ids: string[]) {
    if (busy || !ids.length) return;
    setBusy('read'); setError('');
    try { await api.pcRead(ids); await messages.refetch(); }
    catch (cause) { setError(pcError(cause)); }
    finally { setBusy(''); }
  }
  /* ---- end unchanged block ---- */

  const all = messages.data?.data ?? [];
  const rows = unreadOnly ? all.filter(message => !message.isRead) : all;
  const unread = all.filter(message => !message.isRead).map(message => message.id);
  const latest = all.find(message => message.verificationCode);
  const left = waiting && waitingUntil ? Math.max(0, Date.parse(waitingUntil) - now) : 0;
  const eligible = session.numbers.filter(number => canReceive(number, connection, now));
  // Numbers that most recently received messages, taken only from message pages already in the query cache.
  const recentIds = useMemo(() => {
    const cached = queryClient.getQueriesData<{ data?: Array<{ numberId: string; receivedAt: string }> }>({ queryKey: ['pc-messages', user.id, connection.id] });
    const seen = new Set<string>();
    return cached.flatMap(([, value]) => value?.data ?? []).sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt))
      .filter(message => !seen.has(message.numberId) && Boolean(seen.add(message.numberId))).slice(0, 5).map(message => message.numberId);
  }, [messages.data, user.id, connection.id]);

  return <Page>
    <PageHead eyebrow={p.t('工具')} title={p.t('短信取码')} lead={p.t('查看自己号码上的全部短信。店铺买家的验证码会自动投递，这里用于你自己取码或核对。')} />
    {selected && serving.length > 0 && <div className="lp-console-banner" data-tone="info" role="status"><Info size={17} aria-hidden="true" /><span>
      {p.t('这个号码正在服务 {count} 笔买家订单（{platforms}）。等待新验证码时你会看到买家收到的验证码，请勿转发给他人。', { count: p.n(serving.length), platforms: servingPlatforms })}
      <a className="lp-console-link" href={`/agent/sales?id=${encodeURIComponent(serving[0]!.allocationId)}`}>{p.t('查看订单')}</a>
    </span></div>}
    <section className="lp-console-board">
      <div className="lp-console-board-head"><span className="lp-console-live"><i />{p.t(waiting ? '等待中' : '取码台')}</span><span className="lp-console-grow" /><span>{waiting ? p.t('每 5 秒刷新') : latest ? `${p.t('最新')} · ${ago(latest.receivedAt)}` : p.t('还没有验证码')}</span></div>
      <div className="lp-console-wait">
        <div className="lp-console-wait-left">
          {latest?.verificationCode ? <div className="lp-console-wait-latest" key={latest.id}>
            <div className="lp-console-flaps" aria-label={`${p.t('最新验证码')} ${latest.verificationCode}`}>{[...latest.verificationCode].slice(0, 8).map((char, index) => <span key={index} className="lp-console-flap" style={{ ['--i' as string]: index }}>{char}</span>)}</div>
            <div className="lp-console-wait-meta"><div>{latest.sender}</div><div>{latest.phoneNumber}</div></div>
            <button type="button" className="lp-console-btn" data-variant="board" data-size="sm" onClick={() => void copy(latest.verificationCode!, '验证码已复制')}><Copy size={14} aria-hidden="true" />{p.t('复制')}</button>
          </div> : <p className="lp-console-wait-note">{p.t('收到带验证码的短信后，会以大号数字显示在这里。')}</p>}
          <NumberPicker numbers={session.numbers} connection={connection} value={numberId} disabled={waiting} recentIds={recentIds} onChange={id => navigate(id ? `/agent/messages?numberId=${encodeURIComponent(id)}` : '/agent/messages')} />
          <p className="lp-console-wait-note">{!canWait && !waiting ? p.t(smsEnabled(connection) ? '这个号码当前不能等待新验证码，仍可查看历史短信。' : '连接未启用短信验证码，仍可查看历史短信。') : waitingUntil && !waiting ? p.t('本次等待已到期，可以重新开始。') : p.t('开始等待后，新短信每 5 秒刷新一次；可随时停止。可等待的号码：{count} 个', { count: eligible.length })}</p>
        </div>
        <div className="lp-console-wait-right">
          <span className="lp-console-clock" data-idle={!waiting || undefined}>{pad(Math.floor(left / 60000))}:{pad(Math.floor(left / 1000) % 60)}</span>
          <button type="button" className="lp-console-btn" data-variant={waiting ? 'board' : 'signal'} aria-busy={busy === 'wait'} disabled={Boolean(busy) || (!waiting && !canWait)} onClick={() => void toggleWait()}>{waiting ? <X size={15} aria-hidden="true" /> : <Clock3 size={15} aria-hidden="true" />}{p.t(waiting ? '停止等待' : '等待新验证码')}</button>
        </div>
      </div>
    </section>
    {error && <div className="lp-console-banner" data-tone="bad" role="alert"><span>{error}</span></div>}
    <section className="lp-console-card">
      <div className="lp-console-toolbar">
        <div className="lp-console-chips"><Chip active={!unreadOnly} onClick={() => setUnreadOnly(false)} count={messages.data?.pagination.totalItems}>{p.t(selected ? '这个号码' : '全部')}</Chip><Chip tone="bad" active={unreadOnly} onClick={() => setUnreadOnly(true)} count={unread.length}>{p.t('本页未读')}</Chip></div>
        <span className="lp-console-grow" />
        <button type="button" className="lp-console-btn" data-size="sm" aria-busy={busy === 'read'} disabled={Boolean(busy) || !unread.length} onClick={() => void markRead(unread)}><CheckCheck size={14} aria-hidden="true" />{p.t('本页标为已读')}</button>
        <button type="button" className="lp-console-btn" data-size="sm" aria-busy={messages.isFetching} onClick={() => void messages.refetch()}><RefreshCw size={14} aria-hidden="true" />{p.t('刷新')}</button>
      </div>
      {messages.isPending ? <SkeletonRows rows={6} /> : messages.error && !messages.data ? <Empty title="短信加载失败" description={pcError(messages.error)} action={<button type="button" className="lp-console-btn" onClick={() => void messages.refetch()}>{p.t('重新加载')}</button>} />
        : rows.length ? <div className="lp-console-feed">{rows.map(message => <div className="lp-console-msg" key={message.id}>
          <span className="lp-console-unread" data-read={message.isRead || undefined} aria-label={p.t(message.isRead ? '已读' : '未读')} />
          <div style={{ minWidth: 0 }}><div className="lp-console-msg-head"><b>{message.phoneNumber}</b><span>{message.sender}</span><span title={message.receivedAt}>{ago(message.receivedAt)}</span></div><p>{message.body}</p></div>
          <div className="lp-console-msg-side">
            {message.verificationCode ? <CodePill code={message.verificationCode} /> : <span className="lp-console-faint" style={{ fontSize: 12 }}>{p.t('未提取验证码')}</span>}
            {message.deliveryOutcome && <Pill tone={deliveryOutcomeMeta[message.deliveryOutcome].tone}>{p.t(deliveryOutcomeMeta[message.deliveryOutcome].label)}</Pill>}
            {message.isRead ? <span className="lp-console-faint" style={{ fontSize: 12 }}>{p.t('已读')}</span> : <button type="button" className="lp-console-btn" data-size="sm" disabled={Boolean(busy)} onClick={() => void markRead([message.id])}>{p.t('标为已读')}</button>}
          </div>
        </div>)}</div>
          : <Empty icon={MessageSquare} title={unreadOnly ? '本页没有未读短信' : '暂无短信'} description={waiting ? '正在等待这个号码的新短信…' : selected ? '这个号码还没有收到短信。' : '同步到本连接的短信会显示在这里。'} />}
      {messages.data && messages.data.pagination.totalItems > 0 && <Pager page={page} totalPages={messages.data.pagination.totalPages} totalItems={messages.data.pagination.totalItems} unit="条" onPage={setPage} />}
    </section>
  </Page>;
}
