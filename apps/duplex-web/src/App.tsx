import { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { L } from './lib/i18n';
import { isUnauthenticated } from './lib/api';
import { SessionProvider } from './lib/session';
import { ToastProvider } from './design/feedback';
import { LinkButton, Pulse } from './design/primitives';
import { Home } from './features/public/Home';
import { PublicShell } from './features/shell/PublicShell';
import { FlowField } from './design/FlowField';
import { readVariant } from './design/flow';

const Buy = lazy(() => import('./features/buy/Buy').then(module => ({ default: module.Buy })));
const Auth = lazy(() => import('./features/auth/Auth').then(module => ({ default: module.Auth })));
const Agent = lazy(() => import('./features/agent/Agent').then(module => ({ default: module.Agent })));
const Overview = lazy(() => import('./features/console/Overview').then(module => ({ default: module.Overview })));
const Numbers = lazy(() => import('./features/console/Numbers').then(module => ({ default: module.Numbers })));
const NumberDetail = lazy(() => import('./features/console/NumberDetail').then(module => ({ default: module.NumberDetail })));
const Orders = lazy(() => import('./features/console/Orders').then(module => ({ default: module.Orders })));
const Account = lazy(() => import('./features/console/Account').then(module => ({ default: module.Account })));
const Invite = lazy(() => import('./features/console/Invite').then(module => ({ default: module.Invite })));
const Forwarding = lazy(() => import('./features/console/Forwarding').then(module => ({ default: module.Forwarding })));
const Contacts = lazy(() => import('./features/console/Upcoming').then(module => ({ default: module.Contacts })));
const OfficialTeam = lazy(() => import('./features/console/OfficialTeam').then(module => ({ default: module.OfficialTeam })));
const ApiAccess = lazy(() => import('./features/console/ApiAccess').then(module => ({ default: module.ApiAccess })));
const InboxRedirect = lazy(() => import('./features/console/InboxRedirect').then(module => ({ default: module.InboxRedirect })));
const BuyDone = lazy(() => import('./features/buy/Buy').then(module => ({ default: module.BuyDone })));
const ThreadPage = lazy(() => import('./features/console/Thread').then(module => ({ default: module.ThreadPage })));
const Codes = lazy(() => import('./features/console/Codes').then(module => ({ default: module.Codes })));
const Points = lazy(() => import('./features/console/Points').then(module => ({ default: module.Points })));
const UsimboxClaim = lazy(() => import('./features/console/UsimboxClaim').then(module => ({ default: module.UsimboxClaim })));
const DesignGallery = import.meta.env.DEV
  ? lazy(() => import('./features/design/DesignGallery').then(module => ({ default: module.DesignGallery })))
  : null;

const client = new QueryClient({
  defaultOptions: {
    queries: { retry: (count, error) => !isUnauthenticated(error) && count < 2, refetchOnWindowFocus: true, staleTime: 10_000 },
  },
});

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return null;
}

function PageTitle() {
  const { pathname } = useLocation();
  useEffect(() => {
    const titles: [RegExp, string][] = [
      [/^\/$/, L('Duplex · 美国专属号码', 'Duplex · Your US number')],
      [/^\/buy/, L('选号 · Duplex', 'Numbers · Duplex')],
      [/^\/claim\/usimbox/, L('USIMBox 云托管 · NoonPing', 'USIMBox Hosting · NoonPing')],
      [/^\/(team|app\/team)/, L('官方团队 · NoonPing', 'Official Teams · NoonPing')],
      [/^\/(login|register|forgot)/, L('账号 · Duplex', 'Account · Duplex')],
      [/^\/agent/, L('号码连接 · Duplex', 'Number connection · Duplex')],
      [/^\/app\/n\//, L('对话 · Duplex', 'Messages · Duplex')],
      [/^\/app\/codes/, L('验证码 · Duplex', 'Codes · Duplex')],
      [/^\/app\/points/, L('余额 · Duplex', 'Balance · Duplex')],
      [/^\/app\/numbers/, L('我的号码 · Duplex', 'My numbers · Duplex')],
      [/^\/app\/orders/, L('订单 · Duplex', 'Orders · Duplex')],
      [/^\/app\/forwarding/, L('验证码转发 · Duplex', 'Forwarding · Duplex')],
      [/^\/app\/account/, L('设置 · Duplex', 'Settings · Duplex')],
      [/^\/app\/invite/, L('邀请好友 · Duplex', 'Invite · Duplex')],
      [/^\/app$/, L('总览 · Duplex', 'Overview · Duplex')],
    ];
    document.title = titles.find(([pattern]) => pattern.test(pathname))?.[1] ?? 'Duplex';
  }, [pathname]);
  return null;
}

/** One flow field for the whole site: full strength on public pages, quieter inside the workspace people use all day. */
function GlobalFlow() {
  const { pathname } = useLocation();
  const [variant] = useState(readVariant);
  const workspace = /^\/(app|agent)(\/|$)/.test(pathname);
  return <FlowField variant={variant} intensity={workspace ? 0.45 : 1} />;
}

function NotFound() {
  return (
    <PublicShell>
      <div className="dx-page">
        <span className="dx-numeral-l">404</span>
        <p className="dx-body-l" style={{ margin: 0 }}>{L('这个页面不存在。', 'This page doesn’t exist.')}</p>
        <LinkButton to="/" variant="outline">{L('回到首页', 'Back home')}</LinkButton>
      </div>
    </PublicShell>
  );
}

/** Administrator console destination; agent authorization completes in this application. */
const OPERATOR_CONSOLE = (import.meta.env.VITE_DUPLEX_OPERATOR_CONSOLE as string | undefined) ?? 'http://127.0.0.1:5229';
function OperatorBridge() {
  const { pathname, search } = useLocation();
  useEffect(() => { window.location.replace(`${OPERATOR_CONSOLE}${pathname}${search}`); }, [pathname, search]);
  return <div style={{ padding: 40 }}><Pulse label={L('正在打开运营后台', 'Opening the operator console')} /></div>;
}

export function App() {
  return (
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <SessionProvider>
          <ToastProvider>
          <GlobalFlow />
          <ScrollToTop />
          <PageTitle />
          <Suspense fallback={<div style={{ padding: 40 }}><Pulse label={L('加载中', 'Loading')} /></div>}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/buy" element={<Buy />} />
              <Route path="/buy/:area" element={<Buy />} />
              <Route path="/login" element={<Auth mode="login" />} />
              <Route path="/register" element={<Auth mode="register" />} />
              <Route path="/forgot" element={<Auth mode="forgot" />} />
              <Route path="/buy/done" element={<BuyDone />} />
              <Route path="/claim/usimbox" element={<UsimboxClaim />} />
              <Route path="/team" element={<OfficialTeam />} />
              <Route path="/team/claim" element={<OfficialTeam />} />
              <Route path="/app" element={<Overview />} />
              <Route path="/app/inbox" element={<InboxRedirect />} />
              <Route path="/app/numbers" element={<Numbers />} />
              <Route path="/app/numbers/:leaseId" element={<NumberDetail />} />
              <Route path="/app/orders" element={<Orders />} />
              <Route path="/app/account" element={<Account />} />
              <Route path="/app/invite" element={<Invite />} />
              <Route path="/app/forwarding" element={<Forwarding />} />
              <Route path="/app/contacts" element={<Contacts />} />
              <Route path="/app/team" element={<OfficialTeam />} />
              <Route path="/app/api" element={<ApiAccess />} />
              <Route path="/app/n/:leaseId" element={<ThreadPage />} />
              <Route path="/app/codes" element={<Codes />} />
              <Route path="/app/points" element={<Points />} />
              <Route path="/agent" element={<Agent />} />
              <Route path="/admin/*" element={<OperatorBridge />} />
              {DesignGallery ? <Route path="/_design" element={<DesignGallery />} /> : null}
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
          </ToastProvider>
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
