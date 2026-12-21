import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquare, RefreshCw, Send, Smartphone, Wallet } from 'lucide-react';
import type { User } from '@linepool/contracts';
import type { DuplexThread, DuplexThreadSummary, OwnlineLease, OwnlinePoints } from '@linepool/contracts/ownline';
import { OwnlineApiError, answerLost, api, errorText, idempotencyKey } from '../api';
import { HostingPanel } from '../hosting/HostingPanel';
import { RechargePanel } from '../payment/RechargePanel';
import { L } from '../i18n';
import { usd } from '../money';
import { formatPhone, formatTime, useTitle } from '../ui';
import { navigate } from '../../app/router';
import { NoonPingTopBar } from './NoonPingTopBar';
import '../hosting/hosting.css';
import './noonping-public.css';

type ConsoleTab = 'hosting' | 'inbox' | 'points';

function resolveTab(path: string): ConsoleTab {
  if (path.startsWith('/app/inbox')) return 'inbox';
  if (path.startsWith('/app/points')) return 'points';
  return 'hosting';
}

function normalizeUsRecipient(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10 && /^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1') && /^1[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return `+${digits}`;
  return null;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export default function NoonPingConsole({ path, search = '' }: { path: string; search?: string }) {
  const queryClient = useQueryClient();
  const requestedTab = resolveTab(path);
  const [user, setUser] = useState<User | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [leases, setLeases] = useState<OwnlineLease[]>([]);
  const [leasesLoading, setLeasesLoading] = useState(false);
  const [leasesLoaded, setLeasesLoaded] = useState(false);
  const [leasesError, setLeasesError] = useState<string | null>(null);

  const isTeamMember = user?.workspaceMode === 'TEAM_MEMBER';
  const tab: ConsoleTab = isTeamMember ? 'inbox' : requestedTab;
  const tabOrder: ConsoleTab[] = isTeamMember ? ['inbox'] : ['hosting', 'inbox', 'points'];
  const tabListRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Partial<Record<ConsoleTab, HTMLButtonElement | null>>>({});
  const prevMeasuredTabRef = useRef<ConsoleTab | null>(null);
  const [tabPill, setTabPill] = useState<{ x: number; y: number; w: number; h: number; animate: boolean } | null>(null);
  const [visitedTabs, setVisitedTabs] = useState<ConsoleTab[]>([requestedTab]);
  const prevUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    const uid = user?.id ?? null;
    if (uid !== prevUserIdRef.current) {
      prevUserIdRef.current = uid;
      setVisitedTabs([tab]);
      if (!uid) {
        prevMeasuredTabRef.current = null;
        setTabPill(null);
      }
      return;
    }
    setVisitedTabs(prev => (prev.includes(tab) ? prev : [...prev, tab]));
  }, [tab, user?.id]);

  const measureTabPill = useCallback((allowAnimate: boolean) => {
    const activeBtn = tabRefs.current[tab];
    if (!activeBtn || activeBtn.offsetWidth === 0 || activeBtn.offsetHeight === 0) return;
    const shouldAnimate = allowAnimate && prevMeasuredTabRef.current !== null && prevMeasuredTabRef.current !== tab;
    prevMeasuredTabRef.current = tab;
    const next = {
      x: activeBtn.offsetLeft,
      y: activeBtn.offsetTop,
      w: activeBtn.offsetWidth,
      h: activeBtn.offsetHeight,
      animate: shouldAnimate,
    };
    setTabPill(prev => (
      prev
      && prev.x === next.x
      && prev.y === next.y
      && prev.w === next.w
      && prev.h === next.h
      && prev.animate === next.animate
        ? prev
        : next
    ));
  }, [tab]);

  useLayoutEffect(() => {
    if (!user) return;
    measureTabPill(true);
  }, [measureTabPill, isTeamMember, user, loadingAuth]);

  useEffect(() => {
    const navEl = tabListRef.current;
    if (!user || !navEl) return;
    const onResize = () => measureTabPill(false);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onResize);
      ro.observe(navEl);
    }
    window.addEventListener('resize', onResize);
    let cancelled = false;
    void document.fonts?.ready.then(() => {
      if (!cancelled) measureTabPill(false);
    });
    return () => {
      cancelled = true;
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, [user, measureTabPill]);

  function onTabKeyDown(e: KeyboardEvent<HTMLButtonElement>, currentTab: ConsoleTab) {
    const idx = tabOrder.indexOf(currentTab);
    if (idx < 0) return;
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabOrder.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabOrder.length) % tabOrder.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabOrder.length - 1;
    else return;
    e.preventDefault();
    const target = tabOrder[next];
    if (target) {
      switchTab(target);
      tabRefs.current[target]?.focus();
    }
  }

  useTitle(
    tab === 'inbox'
      ? L('云端收件箱 · NoonPing', 'Cloud Inbox · NoonPing')
      : tab === 'points'
        ? L('钱包与充值 · NoonPing', 'Wallet & Top-up · NoonPing')
        : L('我的工作台 · NoonPing', 'Workspace · NoonPing'),
  );

  const refreshUser = useCallback(async () => {
    setAuthError(null);
    try {
      const me = await api.me();
      setUser(me);
    } catch (err) {
      if (err instanceof OwnlineApiError && err.status === 401) {
        navigate(`/login?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`, true, false);
        return;
      }
      setAuthError(errorText(err));
    } finally {
      setLoadingAuth(false);
    }
  }, []);

  const refreshLeases = useCallback(async () => {
    setLeasesLoading(true);
    setLeasesError(null);
    try {
      setLeases(await api.leases());
    } catch (err) {
      if (err instanceof OwnlineApiError && err.status === 401) {
        navigate(`/login?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`, true, false);
        return;
      }
      setLeasesError(errorText(err));
    } finally {
      setLeasesLoading(false);
      setLeasesLoaded(true);
    }
  }, []);

  useEffect(() => { void refreshUser(); }, [refreshUser]);
  useEffect(() => {
    if (!user) return;
    void refreshLeases();
  }, [user, refreshLeases]);

  const activeLeases = useMemo(() => leases.filter(l => l.status === 'ACTIVE' || l.status === 'HELD'), [leases]);
  const shouldMountTab = (target: ConsoleTab) => tab === target || visitedTabs.includes(target);

  function switchTab(next: ConsoleTab) {
    if (isTeamMember && next !== 'inbox') return;
    const href = next === 'inbox' ? '/app/inbox' : next === 'points' ? '/app/points' : '/app';
    navigate(href, false, false, true);
  }

  return (
    <div className="np-page">
      <NoonPingTopBar
        current="app"
        user={user}
        onLoggedOut={() => {
          queryClient.removeQueries();
          setUser(null);
          setLeases([]);
          setLeasesLoaded(false);
          navigate('/', false, false);
        }}
      />

      <main className="np-console-main">
        {loadingAuth ? (
          <div className="np-console-boot-skel" role="status" aria-busy="true" aria-label={L('正在打开 NoonPing 工作台…', 'Opening your NoonPing workspace…')}>
            <div className="np-console-kpis" aria-hidden="true">
              <div className="np-kpi-card np-skel-card">
                <span className="np-skel-bar np-skel-bar--sm" />
                <span className="np-skel-bar np-skel-bar--lg" />
              </div>
              <div className="np-kpi-card np-skel-card">
                <span className="np-skel-bar np-skel-bar--sm" />
                <span className="np-skel-bar np-skel-bar--lg" />
              </div>
              <div className="np-kpi-card np-kpi-card--account np-skel-card">
                <span className="np-skel-bar np-skel-bar--sm" />
                <span className="np-skel-bar np-skel-bar--md" />
              </div>
            </div>
            <div className="np-skel-tabbar" aria-hidden="true" />
            <section className="np-glass np-skel-stage" aria-hidden="true">
              <span className="np-skel-bar np-skel-bar--lg" />
              <span className="np-skel-bar np-skel-bar--md" />
              <span className="np-skel-bar np-skel-bar--sm" />
            </section>
          </div>
        ) : !user ? (
          <section className="np-glass" style={{ padding: 28, display: 'grid', gap: 12 }}>
            <p role="alert" className="np-text-danger">
              {authError || L('暂时无法连接 NoonPing 服务，请稍后重试。', 'Unable to reach NoonPing right now. Please try again.')}
            </p>
            <div>
              <button type="button" className="np-btn np-btn-primary np-btn-sm" onClick={() => void refreshUser()}>
                <RefreshCw size={13} aria-hidden="true" />
                {L('重新加载', 'Retry')}
              </button>
            </div>
          </section>
        ) : (
          <>
            {authError && (
              <div className="np-glass np-text-danger" role="alert" style={{ padding: '10px 16px' }}>
                {authError}
              </div>
            )}

            <section className="np-console-kpis">
              {!isTeamMember && (
                <div className="np-kpi-card np-kpi-card--highlight">
                  <span className="np-kpi-label">{L('钱包余额', 'Wallet')}</span>
                  <div className="np-kpi-row">
                    <div className="np-kpi-val np-mono">{usd(user.pointsBalance ?? 0)}</div>
                    {tab !== 'points' && (
                      <button type="button" className="np-btn np-btn-primary np-btn-sm" onClick={() => switchTab('points')}>
                        {L('充值', 'Top up')}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="np-kpi-card">
                <span className="np-kpi-label">{isTeamMember ? L('分配号码', 'Assigned Lines') : L('在线号码', 'Active Lines')}</span>
                <div className="np-kpi-row">
                  <div className="np-kpi-val np-mono">{activeLeases.length}</div>
                  {activeLeases.length === 0 && (
                    <span className="np-host-note">
                      {isTeamMember
                        ? L('等待管理员分配', 'Pending assignment')
                        : L('待托管或开通', 'None active')}
                    </span>
                  )}
                </div>
              </div>

              <div className="np-kpi-card np-kpi-card--account">
                <span className="np-kpi-label">{isTeamMember ? L('团队成员', 'Team Member') : L('当前账号', 'Account')}</span>
                <div className="np-kpi-account">{user.email}</div>
              </div>
            </section>

            <nav
              ref={tabListRef}
              className="np-console-tabs"
              role="tablist"
              aria-label={L('工作台分区', 'Workspace tabs')}
              data-has-pill={tabPill ? 'true' : 'false'}
            >
              {tabPill && (
                <span
                  className="np-console-tab-pill"
                  aria-hidden="true"
                  data-animate={tabPill.animate ? 'true' : 'false'}
                  style={{
                    width: tabPill.w,
                    height: tabPill.h,
                    transform: `translate3d(${tabPill.x}px, ${tabPill.y}px, 0)`,
                  }}
                />
              )}
              {!isTeamMember && (
                <button
                  ref={el => { tabRefs.current.hosting = el; }}
                  id="np-tab-hosting"
                  type="button"
                  role="tab"
                  aria-selected={tab === 'hosting'}
                  aria-controls="np-panel-hosting"
                  tabIndex={tab === 'hosting' ? 0 : -1}
                  className="np-console-tab"
                  data-active={tab === 'hosting'}
                  onClick={() => switchTab('hosting')}
                  onKeyDown={e => onTabKeyDown(e, 'hosting')}
                >
                  <Smartphone size={15} aria-hidden="true" />
                  <span>{L('云托管与号码', 'Hosting & Numbers')}</span>
                </button>
              )}
              <button
                ref={el => { tabRefs.current.inbox = el; }}
                id="np-tab-inbox"
                type="button"
                role="tab"
                aria-selected={tab === 'inbox'}
                aria-controls="np-panel-inbox"
                tabIndex={tab === 'inbox' ? 0 : -1}
                className="np-console-tab"
                data-active={tab === 'inbox'}
                onClick={() => switchTab('inbox')}
                onKeyDown={e => onTabKeyDown(e, 'inbox')}
              >
                <MessageSquare size={15} aria-hidden="true" />
                <span>{L('云端收件箱', 'Cloud Inbox')}</span>
              </button>
              {!isTeamMember && (
                <button
                  ref={el => { tabRefs.current.points = el; }}
                  id="np-tab-points"
                  type="button"
                  role="tab"
                  aria-selected={tab === 'points'}
                  aria-controls="np-panel-points"
                  tabIndex={tab === 'points' ? 0 : -1}
                  className="np-console-tab"
                  data-active={tab === 'points'}
                  onClick={() => switchTab('points')}
                  onKeyDown={e => onTabKeyDown(e, 'points')}
                >
                  <Wallet size={15} aria-hidden="true" />
                  <span>{L('钱包与充值', 'Wallet & Top-up')}</span>
                </button>
              )}
            </nav>

            <div className="np-console-stage" key={user.id}>
              {!isTeamMember && shouldMountTab('hosting') && (
                <section
                  id="np-panel-hosting"
                  role="tabpanel"
                  aria-labelledby="np-tab-hosting"
                  className="np-console-panel np-console-host"
                  hidden={tab !== 'hosting'}
                >
                  <HostingPanel
                    active={tab === 'hosting'}
                    user={user}
                    api={api}
                    L={L}
                    usd={usd}
                    link={null}
                    hideAccountHeader
                    finish={() => undefined}
                    onChange={() => {
                      void refreshUser();
                      void refreshLeases();
                      void queryClient.invalidateQueries({ queryKey: ['np-wallet-history', user.id], exact: true, refetchType: 'none' });
                      void queryClient.invalidateQueries({ queryKey: ['recharge-overview', user.id], exact: true, refetchType: 'none' });
                    }}
                    openLine={claim => claim.teamId
                      ? <a href={`/team?teamId=${encodeURIComponent(claim.teamId)}`} onClick={e => { e.preventDefault(); navigate(`/team?teamId=${encodeURIComponent(claim.teamId!)}`, false, false); }}>{L('前往团队号池', 'Open Team Pool')}</a>
                      : claim.leaseId
                        ? <a href={`/app/inbox?leaseId=${encodeURIComponent(claim.leaseId)}`} onClick={e => { e.preventDefault(); navigate(`/app/inbox?leaseId=${encodeURIComponent(claim.leaseId!)}`, false, false); }}>{L('打开收件箱', 'Open Inbox')}</a>
                        : null}
                  />
                </section>
              )}

              {shouldMountTab('inbox') && (
                <section
                  id="np-panel-inbox"
                  role="tabpanel"
                  aria-labelledby="np-tab-inbox"
                  className="np-console-panel"
                  hidden={tab !== 'inbox'}
                >
                  <WebInboxTab
                    active={tab === 'inbox'}
                    leases={activeLeases}
                    loadingLeases={leasesLoading || !leasesLoaded}
                    leasesError={leasesError}
                    requestedLeaseId={new URLSearchParams(search || window.location.search).get('leaseId')}
                    onReloadLeases={refreshLeases}
                  />
                </section>
              )}

              {!isTeamMember && shouldMountTab('points') && (
                <section
                  id="np-panel-points"
                  role="tabpanel"
                  aria-labelledby="np-tab-points"
                  className="np-console-panel"
                  hidden={tab !== 'points'}
                >
                  <WebWalletTab active={tab === 'points'} user={user} onRefreshUser={refreshUser} />
                </section>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function WebInboxTab({
  active,
  leases,
  loadingLeases,
  leasesError,
  requestedLeaseId,
  onReloadLeases,
}: {
  active: boolean;
  leases: OwnlineLease[];
  loadingLeases: boolean;
  leasesError: string | null;
  requestedLeaseId: string | null;
  onReloadLeases: () => Promise<void>;
}) {
  const [selectedLeaseId, setSelectedLeaseId] = useState<string>(requestedLeaseId ?? '');
  const [threads, setThreads] = useState<DuplexThreadSummary[]>([]);
  const [loadedLeaseId, setLoadedLeaseId] = useState<string | null>(null);
  const [leaseCanSend, setLeaseCanSend] = useState(true);
  const [selectedPeer, setSelectedPeer] = useState<string>('');
  const [activeThread, setActiveThread] = useState<DuplexThread | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [newRecipient, setNewRecipient] = useState('');
  const [draft, setDraft] = useState('');
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [threadsError, setThreadsError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendNotice, setSendNotice] = useState<string | null>(null);

  const activeLeaseRef = useRef(selectedLeaseId);
  const activePeerRef = useRef(selectedPeer);
  const threadsReqRef = useRef(0);
  const detailReqRef = useRef(0);
  const threadCacheRef = useRef<Map<string, DuplexThread>>(new Map());
  const sendAttemptRef = useRef<{ leaseId: string; recipient: string; content: string; key: string } | null>(null);
  const lastAppliedRequestedLeaseRef = useRef<string | null>(null);

  const validSelectedLeaseId = useMemo(
    () => (leases.some(l => l.id === selectedLeaseId) ? selectedLeaseId : ''),
    [leases, selectedLeaseId],
  );
  activeLeaseRef.current = validSelectedLeaseId;
  activePeerRef.current = selectedPeer;

  useEffect(() => {
    if (!requestedLeaseId) {
      lastAppliedRequestedLeaseRef.current = null;
    } else if (requestedLeaseId !== lastAppliedRequestedLeaseRef.current && leases.some(l => l.id === requestedLeaseId)) {
      lastAppliedRequestedLeaseRef.current = requestedLeaseId;
      if (requestedLeaseId !== selectedLeaseId) {
        setSelectedLeaseId(requestedLeaseId);
        setLoadedLeaseId(null);
        setThreads([]);
        setSelectedPeer('');
        setActiveThread(null);
        setSendError(null);
        setSendNotice(null);
        sendAttemptRef.current = null;
      }
      return;
    }
    if (!leases.length) {
      setSelectedLeaseId('');
      setLoadedLeaseId(null);
      setThreads([]);
      setSelectedPeer('');
      setActiveThread(null);
      return;
    }
    if (!selectedLeaseId || !leases.some(l => l.id === selectedLeaseId)) {
      setSelectedLeaseId(leases[0]!.id);
      setLoadedLeaseId(null);
      setThreads([]);
      setSelectedPeer('');
      setActiveThread(null);
    }
  }, [leases, requestedLeaseId, selectedLeaseId]);

  const loadThreads = useCallback(async (leaseId: string, signal?: AbortSignal) => {
    if (!leaseId) return;
    const reqId = ++threadsReqRef.current;
    setLoadingThreads(true);
    try {
      const res = await api.duplexThreads(leaseId, signal);
      if (signal?.aborted || reqId !== threadsReqRef.current || activeLeaseRef.current !== leaseId) return;
      setThreadsError(null);
      setLeaseCanSend(res.canSend);
      setThreads(res.threads);
      setLoadedLeaseId(leaseId);
      if (res.threads.length > 0) {
        setSelectedPeer(prev => (prev && res.threads.some(t => t.peer === prev)) ? prev : res.threads[0]!.peer);
      } else {
        setSelectedPeer('');
        setActiveThread(null);
      }
    } catch (err) {
      if (signal?.aborted || isAbortError(err) || reqId !== threadsReqRef.current || activeLeaseRef.current !== leaseId) return;
      setThreadsError(errorText(err));
    } finally {
      if (reqId === threadsReqRef.current) setLoadingThreads(false);
    }
  }, []);

  const loadThreadDetail = useCallback(async (leaseId: string, peer: string, signal?: AbortSignal) => {
    if (!leaseId || !peer) {
      setActiveThread(null);
      setLoadingDetail(false);
      return;
    }
    const reqId = ++detailReqRef.current;
    const cacheKey = `${leaseId}:${peer}`;
    const cached = threadCacheRef.current.get(cacheKey);
    if (cached) {
      setActiveThread(cached);
    } else {
      setLoadingDetail(true);
    }
    try {
      const detail = await api.duplexThread(leaseId, peer, signal);
      if (signal?.aborted || reqId !== detailReqRef.current || activeLeaseRef.current !== leaseId || activePeerRef.current !== peer) return;
      threadCacheRef.current.set(cacheKey, detail);
      setActiveThread(detail);
    } catch (err) {
      if (signal?.aborted || isAbortError(err) || reqId !== detailReqRef.current || activeLeaseRef.current !== leaseId || activePeerRef.current !== peer) return;
      setThreadsError(errorText(err));
    } finally {
      if (reqId === detailReqRef.current) setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (!active || !validSelectedLeaseId) return;
    const ac = new AbortController();
    void loadThreads(validSelectedLeaseId, ac.signal);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadThreads(validSelectedLeaseId, ac.signal);
      }
    }, 8000);
    return () => {
      ac.abort();
      window.clearInterval(id);
    };
  }, [active, validSelectedLeaseId, loadThreads]);

  useEffect(() => {
    if (!active || !validSelectedLeaseId || !selectedPeer) return;
    const ac = new AbortController();
    void loadThreadDetail(validSelectedLeaseId, selectedPeer, ac.signal);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadThreadDetail(validSelectedLeaseId, selectedPeer, ac.signal);
      }
    }, 6000);
    return () => {
      ac.abort();
      window.clearInterval(id);
    };
  }, [active, validSelectedLeaseId, selectedPeer, loadThreadDetail]);

  const replyingToCurrent = !newRecipient.trim() && Boolean(selectedPeer);
  const canSendCurrent = leaseCanSend
    && (!replyingToCurrent || (activeThread ? activeThread.canSend && activeThread.canReply && !activeThread.stopped : true));

  async function onSend(e: FormEvent) {
    e.preventDefault();
    const leaseId = validSelectedLeaseId;
    if (!leaseId || sending || !canSendCurrent) return;
    const rawTarget = newRecipient.trim() || selectedPeer;
    const recipient = normalizeUsRecipient(rawTarget);
    if (!recipient) {
      setSendError(L('请输入有效的美国 10 位号码（例如 +1 310 555 0199）。', 'Enter a valid 10-digit US number (e.g. +1 310 555 0199).'));
      return;
    }
    const content = draft.trim();
    if (!content) return;

    let key = (sendAttemptRef.current
      && sendAttemptRef.current.leaseId === leaseId
      && sendAttemptRef.current.recipient === recipient
      && sendAttemptRef.current.content === content)
      ? sendAttemptRef.current.key
      : idempotencyKey();
    sendAttemptRef.current = { leaseId, recipient, content, key };

    setSending(true);
    setSendError(null);
    setSendNotice(null);
    let answered = false;
    try {
      await api.duplexSendMessage(leaseId, { to: recipient, content }, key);
      answered = true;
      sendAttemptRef.current = null;
      if (activeLeaseRef.current !== leaseId) return;
      setDraft('');
      setNewRecipient('');
      setSelectedPeer(recipient);
      setSendNotice(L('短信已提交发送队列，几秒内显示送达状态。', 'SMS queued for delivery.'));
      await loadThreads(leaseId);
      if (activeLeaseRef.current === leaseId) {
        await loadThreadDetail(leaseId, recipient);
      }
    } catch (err) {
      if (answered || !answerLost(err)) sendAttemptRef.current = null;
      if (activeLeaseRef.current === leaseId) setSendError(errorText(err));
    } finally {
      setSending(false);
    }
  }

  if (loadingLeases && !leases.length && !leasesError) {
    return (
      <div className="np-inbox-layout" role="status" aria-busy="true" aria-label={L('正在加载你的号码…', 'Loading your numbers…')}>
        <aside className="np-inbox-rail np-skel-rail" aria-hidden="true">
          <span className="np-skel-bar np-skel-bar--sm" />
          <div className="np-skel-lease" />
          <div className="np-skel-lease" />
        </aside>
        <section className="np-inbox-pane np-skel-inbox-pane" aria-hidden="true">
          <span className="np-skel-bar np-skel-bar--lg" />
          <span className="np-skel-bar np-skel-bar--md" />
          <div className="np-skel-msg-area">
            <span className="np-skel-bar np-skel-bar--md" />
            <span className="np-skel-bar np-skel-bar--sm" />
          </div>
        </section>
      </div>
    );
  }

  if (leasesError && !leases.length) {
    return (
      <section className="np-glass" style={{ padding: 28, display: 'grid', gap: 12 }}>
        <p role="alert" className="np-text-danger">{leasesError}</p>
        <div>
          <button type="button" className="np-btn np-btn-primary np-btn-sm" onClick={() => void onReloadLeases()}>
            <RefreshCw size={13} aria-hidden="true" />
            {L('重新加载号码', 'Retry')}
          </button>
        </div>
      </section>
    );
  }

  if (!leases.length) {
    return (
      <section className="np-glass" style={{ padding: 28, display: 'grid', gap: 12 }}>
        <h2 style={{ fontSize: 18 }}>{L('暂无已交付的云端号码', 'No active cloud numbers yet')}</h2>
        <p className="np-host-lead">
          {L('你可以从 USIMBox 订单页一键将 eSIM 托管至 NoonPing，写卡交付后即可在此实时收发短信。', 'Host a USIMBox eSIM to NoonPing to start receiving and sending US SMS right here.')}
        </p>
        <div>
          <a href="/claim/usimbox" className="np-btn np-btn-primary np-btn-sm" onClick={e => { e.preventDefault(); navigate('/claim/usimbox', false, false); }}>
            {L('查看托管状态', 'View hosting status')}
          </a>
        </div>
      </section>
    );
  }

  const currentLease = leases.find(l => l.id === validSelectedLeaseId) ?? leases[0]!;
  const isInitialThreadsLoad = (loadingThreads && loadedLeaseId !== validSelectedLeaseId && !activeThread)
    || (loadingDetail && !activeThread);

  return (
    <div className="np-inbox-layout">
      <aside className="np-inbox-rail">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
          <strong style={{ fontSize: 13.5 }}>{L('我的号码', 'My numbers')}</strong>
          <button type="button" className="np-btn np-btn-ghost np-btn-sm" style={{ padding: '5px 10px' }} aria-label={L('刷新我的号码列表', 'Refresh numbers')} onClick={() => void onReloadLeases()}>
            <RefreshCw size={13} aria-hidden="true" />
          </button>
        </div>
        {leases.map(l => (
          <button
            key={l.id}
            type="button"
            className="np-lease-btn"
            data-active={l.id === validSelectedLeaseId}
            onClick={() => {
              if (l.id === validSelectedLeaseId) return;
              lastAppliedRequestedLeaseRef.current = l.id;
              setSelectedLeaseId(l.id);
              setLoadedLeaseId(null);
              setThreads([]);
              setSelectedPeer('');
              setActiveThread(null);
              setThreadsError(null);
              setSendError(null);
              setSendNotice(null);
              sendAttemptRef.current = null;
              navigate(`/app/inbox?leaseId=${encodeURIComponent(l.id)}`, true, false, true);
            }}
          >
            <strong className="np-mono" style={{ fontSize: 14.5 }}>{formatPhone(l.number)}</strong>
            <span className="np-host-note">
              {L('到期', 'Ends')} {formatTime(l.expiresAt).slice(0, 10)}
              {l.unread > 0 ? ` · ${l.unread} ${L('未读', 'unread')}` : ''}
            </span>
          </button>
        ))}

        {threads.length > 0 && (
          <div style={{ borderTop: '1px solid var(--np-border)', paddingTop: 10, marginTop: 6, display: 'grid', gap: 6 }}>
            <strong style={{ fontSize: 12.5, color: 'var(--np-muted)' }}>{L('最近会话', 'Recent threads')}</strong>
            {threads.map(t => (
              <button
                key={t.peer}
                type="button"
                className="np-lease-btn"
                data-active={t.peer === selectedPeer}
                onClick={() => {
                  setSelectedPeer(t.peer);
                  const cached = threadCacheRef.current.get(`${validSelectedLeaseId}:${t.peer}`) ?? null;
                  setActiveThread(cached);
                  setNewRecipient('');
                  setSendError(null);
                  setSendNotice(null);
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                  <strong className="np-mono" style={{ fontSize: 13 }}>{t.peer}</strong>
                  {t.unread > 0 && <span className="np-host-badge np-host-badge--ok">{t.unread}</span>}
                </div>
                <span className="np-host-note" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {t.lastText || L('（媒体/空消息）', '(Media / empty)')}
                </span>
              </button>
            ))}
          </div>
        )}
      </aside>

      <section className="np-inbox-pane">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingBottom: 12, borderBottom: '1px solid var(--np-border)' }}>
          <div>
            <div className="np-mono" style={{ fontSize: 18, fontWeight: 700 }}>{formatPhone(currentLease.number)}</div>
            <div className="np-host-note">
              {selectedPeer
                ? L(`正在与 ${selectedPeer} 对话`, `Conversation with ${selectedPeer}`)
                : L('选择左侧会话，或在下方输入对方美国号码发起新短信', 'Pick a thread or enter a US number below to send SMS')}
            </div>
          </div>
          <button type="button" className="np-btn np-btn-ghost np-btn-sm" onClick={() => { if (validSelectedLeaseId) void loadThreads(validSelectedLeaseId); if (validSelectedLeaseId && selectedPeer) void loadThreadDetail(validSelectedLeaseId, selectedPeer); }}>
            <RefreshCw size={13} aria-hidden="true" />
            {L('刷新消息', 'Refresh')}
          </button>
        </div>

        {threadsError && (
          <div role="alert" className="np-text-danger">{threadsError}</div>
        )}

        <div className="np-msg-list">
          {isInitialThreadsLoad ? (
            <div className="np-skel-msg-list" role="status" aria-busy="true" aria-label={L('正在同步会话…', 'Loading threads…')}>
              <span className="np-skel-bar np-skel-bar--md" aria-hidden="true" />
              <span className="np-skel-bar np-skel-bar--sm" aria-hidden="true" />
            </div>
          ) : activeThread && activeThread.items.length > 0 ? (
            activeThread.items.map(msg => (
              <div key={msg.id} className={msg.direction === 'OUT' ? 'np-bubble-out' : 'np-bubble-in'}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, opacity: 0.78, marginBottom: 4 }}>
                  <span>{msg.direction === 'OUT' ? L('我发出', 'Sent') : selectedPeer}</span>
                  <span className="np-mono">
                    {formatTime(msg.at)}
                    {msg.status ? ` · ${msg.status}` : ''}
                  </span>
                </div>
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{msg.text}</div>
              </div>
            ))
          ) : (
            <p className="np-host-note">
              {L('暂无短信记录。收到外部验证码或好友回复后将自动出现在这里，你也可以直接从下方发第一条短信。', 'No messages yet. Incoming alerts or replies appear automatically, or send your first SMS below.')}
            </p>
          )}
        </div>

        <form className="np-composer" onSubmit={onSend}>
          {!leaseCanSend && (
            <div className="np-text-warn">
              {L('当前号码暂未开通外发短信功能（仅支持接收短信）。', 'Outbound SMS is not enabled for this number (receive only).')}
            </div>
          )}
          {leaseCanSend && replyingToCurrent && activeThread && (!activeThread.canReply || activeThread.stopped) && (
            <div className="np-text-warn">
              {activeThread.stopped
                ? L('对方已退订（STOP），无法继续回复此号码。', 'This recipient opted out (STOP) and cannot receive replies.')
                : L('短码或字母发件人不支持直接回复，可在左侧输入 10 位美区号码发起新短信。', 'Short codes or alphanumeric senders cannot be replied to; enter a 10-digit US number to start a new message.')}
            </div>
          )}
          <div className="np-composer-row">
            <input
              className="np-field np-mono"
              style={{ maxWidth: 240 }}
              aria-label={L('收件美国号码', 'Recipient US number')}
              placeholder={selectedPeer ? L(`回复 ${selectedPeer}`, `Reply to ${selectedPeer}`) : L('收件号码 (+1...)', 'US number (+1...)')}
              value={newRecipient}
              onChange={e => setNewRecipient(e.target.value)}
              disabled={!leaseCanSend}
            />
            <input
              className="np-field"
              style={{ flex: 1, minWidth: 220 }}
              aria-label={L('短信正文', 'SMS message body')}
              placeholder={L('输入短信内容…', 'Type your SMS message…')}
              maxLength={1000}
              value={draft}
              onChange={e => setDraft(e.target.value)}
              disabled={!canSendCurrent}
            />
            <button type="submit" className="np-btn np-btn-primary" disabled={sending || !canSendCurrent || !draft.trim()}>
              <Send size={14} aria-hidden="true" />
              <span>{sending ? L('发送中…', 'Sending…') : L('发送短信', 'Send')}</span>
            </button>
          </div>
          {sendError && <div role="alert" className="np-text-danger">{sendError}</div>}
          {sendNotice && <div role="status" className="np-text-ok">{sendNotice}</div>}
        </form>
      </section>
    </div>
  );
}

function WebWalletTab({ active, user, onRefreshUser }: { active: boolean; user: User; onRefreshUser: () => Promise<void> }) {
  const queryClient = useQueryClient();
  const [extraItems, setExtraItems] = useState<OwnlinePoints['items']>([]);
  const [extraCursor, setExtraCursor] = useState<string | null | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const prevActiveRef = useRef(active);

  const historyQuery = useQuery({
    queryKey: ['np-wallet-history', user.id],
    queryFn: () => api.points(null),
    staleTime: 10_000,
    gcTime: 5 * 60 * 1000,
    retry: false,
  });

  useEffect(() => {
    const becameActive = active && !prevActiveRef.current;
    prevActiveRef.current = active;
    if (!becameActive) return;
    const state = queryClient.getQueryState(['np-wallet-history', user.id]);
    if (!state || state.isInvalidated || Date.now() - state.dataUpdatedAt > 10_000) {
      void queryClient.refetchQueries({ queryKey: ['np-wallet-history', user.id], exact: true });
    }
  }, [active, queryClient, user.id]);

  const items = useMemo(() => {
    const base = historyQuery.data?.items ?? [];
    if (!extraItems.length) return base;
    const seen = new Set(base.map(x => x.id));
    return [...base, ...extraItems.filter(x => !seen.has(x.id))];
  }, [historyQuery.data, extraItems]);

  const nextCursor = extraCursor !== undefined ? extraCursor : (historyQuery.data?.nextCursor ?? null);
  const historyError = loadMoreError ?? (historyQuery.error ? errorText(historyQuery.error) : null);

  const loadHistory = useCallback(async () => {
    setLoadMoreError(null);
    setExtraItems([]);
    setExtraCursor(undefined);
    await historyQuery.refetch();
  }, [historyQuery]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const res = await api.points(nextCursor);
      setExtraItems(prev => {
        const seen = new Set(prev.map(x => x.id));
        return [...prev, ...res.items.filter(x => !seen.has(x.id))];
      });
      setExtraCursor(res.nextCursor ?? null);
    } catch (err) {
      setLoadMoreError(errorText(err));
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore]);

  const loadingHistory = historyQuery.isPending && !items.length;

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <div className="np-moebius-recharge">
        <RechargePanel
          active={active}
          cacheKey={user.id}
          isOfficialStore={user.authKind === 'LOCAL' && user.workspaceMode !== 'TEAM_MEMBER'}
          getOverview={api.rechargeOverview}
          createOrder={api.createRecharge}
          getOrder={api.rechargeOrder}
          refreshOrder={api.refreshRechargeOrder}
          onBalanceRefresh={() => { void onRefreshUser(); void loadHistory(); }}
        />
      </div>

      <section className="np-glass" style={{ padding: 22, display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ fontSize: 17 }}>{L('最近账单明细', 'Recent wallet activity')}</h2>
          <button type="button" className="np-btn np-btn-ghost np-btn-sm" onClick={() => void loadHistory()}>
            <RefreshCw size={13} aria-hidden="true" />
            {L('刷新', 'Refresh')}
          </button>
        </div>
        {historyError && (
          <p role="alert" className="np-text-danger">{historyError}</p>
        )}
        {loadingHistory && !items.length ? (
          <div className="np-skel-ledger" role="status" aria-busy="true" aria-label={L('正在读取明细…', 'Loading activity…')}>
            <span className="np-skel-bar np-skel-bar--md" aria-hidden="true" />
            <span className="np-skel-bar np-skel-bar--lg" aria-hidden="true" />
            <span className="np-skel-bar np-skel-bar--sm" aria-hidden="true" />
          </div>
        ) : !items.length ? (
          <p className="np-host-note">{L('暂无收支明细。', 'No balance activity yet.')}</p>
        ) : (
          <>
            <div style={{ overflowX: 'auto' }}>
              <table className="np-ledger-table">
                <thead>
                  <tr>
                    <th>{L('时间', 'Time')}</th>
                    <th>{L('说明', 'Description')}</th>
                    <th style={{ textAlign: 'right' }}>{L('变动', 'Amount')}</th>
                    <th style={{ textAlign: 'right' }}>{L('余额', 'Balance')}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map(row => (
                    <tr key={row.id}>
                      <td className="np-mono" style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>{formatTime(row.createdAt)}</td>
                      <td>{row.description}</td>
                      <td className={`np-mono ${row.points >= 0 ? 'np-text-ok' : 'np-text-danger'}`} style={{ textAlign: 'right', fontWeight: 700 }}>
                        {usd(row.points, { sign: true })}
                      </td>
                      <td className="np-mono" style={{ textAlign: 'right' }}>{usd(row.balanceAfter)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {nextCursor && (
              <div>
                <button type="button" className="np-btn np-btn-ghost np-btn-sm" disabled={loadingMore} onClick={() => void loadMore()}>
                  {loadingMore ? L('加载中…', 'Loading…') : L('加载更多明细', 'Load more activity')}
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
