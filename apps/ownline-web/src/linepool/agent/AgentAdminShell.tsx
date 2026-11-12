import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { User } from '../api/contracts';
import { LinepoolApiError } from '../api/client';
import { queryClient, workspaceApi as api } from '../api/query-client';
import { TooltipProvider } from '../ui/tooltip';
import { State } from '../admin/primitives';
import { useDisplayPreferences } from '../preferences/useDisplayPreferences';
import { navigate } from '../../app/router';
import { PcAgentGate, PcAuthSteps, PcGateChecking, PcLoginButton, pcError } from './pc-components';
import { visibleAgentPages } from './navigation';
import { usePcSession } from './pc/shared';
import ConsoleShell from './console/ConsoleShell';
import '../admin/admin.css';
import './pc.css';

export default function AgentAdminShell({ address }: { address: string }) {
  const p = useDisplayPreferences();
  const session = useQuery({ queryKey: ['session'], queryFn: ({ signal }) => api.me({ signal }), staleTime: 0 }, queryClient);
  const pc = usePcSession(session.data?.data?.id ?? '');
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState('');
  const user: User | undefined = session.data?.data;
  const signedOut = session.error instanceof LinepoolApiError && session.error.status === 401;
  const params = new URLSearchParams(address.split('?')[1] ?? '');
  const authError = params.get('authError');
  const pagePath = address.split(/[?#]/)[0].replace(/\/$/, '') || '/agent';
  const page = visibleAgentPages.find(item => item.path === pagePath) ?? visibleAgentPages[0]!;
  useEffect(() => {
    const title = document.title; document.title = `${p.t(page.title)} · OwnLine`;
    if (pagePath !== page.path) navigate(page.path, true);
    return () => { document.title = title; };
  }, [page.path, page.title, pagePath, p.locale]);
  useEffect(() => {
    // Administrators never enter an agent console; the admin page explains where agent connections are instead.
    if (user?.role === 'ADMIN' && !authError) navigate('/admin?from=agent', true);
  }, [user?.id, user?.role, authError]);
  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true); setError('');
    try { await api.logout(); }
    catch (cause) { if (!(cause instanceof LinepoolApiError && cause.status === 401)) { setError(pcError(cause)); setLoggingOut(false); return; } }
    queryClient.clear(); navigate('/agent'); setLoggingOut(false);
  }
  async function refresh(): Promise<boolean> {
    if (!user) return false;
    try {
      await Promise.all(['pc-session', 'pc-messages', 'pc-shop', 'pc-shop-overview', 'pc-shop-sales', 'pc-shop-deliveries']
        .map(key => queryClient.refetchQueries({ queryKey: [key, user.id] })));
    } catch { return false; }
    const failed = queryClient.getQueryCache().findAll({ predicate: query => {
      const key = query.queryKey;
      return Array.isArray(key) && typeof key[0] === 'string' && key[0].startsWith('pc-') && key[1] === user.id;
    } }).some(query => Boolean(query.state.error));
    return !failed;
  }
  if (session.isPending || signedOut || !user || session.error) return <TooltipProvider><PcAgentGate theme={p.theme} title={p.t(signedOut ? '登录代理中心' : '代理连接与取码')} description={signedOut ? p.t('代理账号由 PinClode 管理。使用已开通本站应用的 PC 账号登录，查看自己的号码和验证码。') : undefined} authError={authError}>
    {session.isPending && <PcGateChecking />}
    {session.error && !signedOut && <State loading={false} error={pcError(session.error)} retry={() => void session.refetch()} />}
    {signedOut && <><PcAuthSteps /><PcLoginButton hint="点击后将跳转到 PinClode 授权页面。" /><p className="lp-pc-gate-alt">{p.t('不是代理？')}<a href="/login">{p.t('普通用户登录')}</a></p></>}
  </PcAgentGate></TooltipProvider>;
  if (user.role === 'ADMIN') return <TooltipProvider><PcAgentGate theme={p.theme} title={p.t('管理后台')} authError={authError}><a className="lp-pc-gate-link" href="/admin">{p.t('返回管理后台')}</a></PcAgentGate></TooltipProvider>;
  if (user.authKind !== 'PINCLODE') return <TooltipProvider><PcAgentGate theme={p.theme} title={p.t('使用 PinClode 进入代理中心')} description={p.t('当前登录的是本站普通账号。代理连接使用 PinClode 身份登录。')} authError={authError}>
    <PcAuthSteps /><PcLoginButton hint="点击后将跳转到 PinClode 授权页面。" /><p className="lp-pc-gate-alt"><a href="/app">{p.t('返回工作台')}</a></p>
  </PcAgentGate></TooltipProvider>;
  if (pc.isPending || !pc.data?.connection) return <TooltipProvider><PcAgentGate theme={p.theme} title={p.t('连接你的 PC 账号')} description={p.t('通过 PinClode 授权后查看自己的号码和验证码。')} authError={authError}>
    {pc.isPending ? <PcGateChecking /> : <><State loading={false} error={pc.error ? pcError(pc.error) : ''} retry={() => void pc.refetch()} /><PcAuthSteps /><PcLoginButton hint="点击后将跳转到 PinClode 授权页面。" /></>}
  </PcAgentGate></TooltipProvider>;
  return <TooltipProvider><ConsoleShell user={user} session={pc.data} connection={pc.data.connection} address={address} onLogout={() => void logout()} onRefresh={refresh} loggingOut={loggingOut} />{error && <p role="alert" className="lp-admin-error" style={{ position: 'fixed', bottom: 16, left: 16, zIndex: 50 }}>{error}</p>}</TooltipProvider>;
}
