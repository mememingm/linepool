import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, type LucideIcon } from 'lucide-react';
import type { PcConnection, PcNumber, PcSession, User } from '../../api/contracts';
import { queryClient, workspaceApi as api } from '../../api/query-client';
import { Card } from '../../ui/card';
import { Skeleton } from '../../ui/skeleton';
import { useDisplayPreferences } from '../../preferences/useDisplayPreferences';

export type PcPageProps = { user: User; session: PcSession; connection: PcConnection; numberId: string };

export const pcSessionKey = (userId: string) => ['pc-session', userId] as const;
export function usePcSession(userId: string) {
  return useQuery({ queryKey: pcSessionKey(userId), queryFn: async ({ signal }) => (await api.pcSession({ signal })).data, staleTime: 0, refetchInterval: 15_000, enabled: Boolean(userId) }, queryClient);
}
/** Messages for one page of the list, or the newest 100 for overview statistics. */
export function usePcMessages(userId: string, connectionId: string, input: { numberId?: string; page: number; pageSize: number }, refetchInterval = 15_000) {
  return useQuery({
    queryKey: ['pc-messages', userId, connectionId, input.numberId ?? '', input.page, input.pageSize],
    queryFn: ({ signal }) => api.pcMessages({ numberId: input.numberId || undefined, page: input.page, pageSize: input.pageSize }, { signal }),
    staleTime: 0, refetchInterval,
  }, queryClient);
}

/** Display state derived only from fields the PC session returns; no upstream status is inferred. */
export type NumberState = 'AVAILABLE' | 'EXPIRED' | 'SOURCE_MISSING' | 'UNSUPPORTED';
/** A PC number without a resource expiry is treated as long-lived (decided 2026-11-11); it is not a risk state. */
export const LONG_TERM_LABEL = '长期（PC 未设到期）';
export const numberStateLabels: Record<NumberState, string> = {
  AVAILABLE: '可取码', EXPIRED: '已到期', SOURCE_MISSING: '已从 PC 消失', UNSUPPORTED: '本站不可用',
};
const numberStateTones: Record<NumberState, 'success' | 'info' | 'warning'> = {
  AVAILABLE: 'success', EXPIRED: 'warning', SOURCE_MISSING: 'warning', UNSUPPORTED: 'warning',
};
export const numberStates: NumberState[] = ['AVAILABLE', 'EXPIRED', 'SOURCE_MISSING', 'UNSUPPORTED'];
export function numberState(number: PcNumber, now: number): NumberState {
  if (number.sourceMissing) return 'SOURCE_MISSING';
  if (!number.capabilities.includes('SMS_CODE')) return 'UNSUPPORTED';
  return number.resourceExpiresAt && Date.parse(number.resourceExpiresAt) <= now ? 'EXPIRED' : 'AVAILABLE';
}
/** Shared by the inventory page and the code-desk picker so both count the same numbers the same way. */
export function numberStateCounts(numbers: PcNumber[], now: number): Record<NumberState, number> {
  const counts: Record<NumberState, number> = { AVAILABLE: 0, EXPIRED: 0, SOURCE_MISSING: 0, UNSUPPORTED: 0 };
  for (const number of numbers) counts[numberState(number, now)] += 1;
  return counts;
}
export function smsEnabled(connection: PcConnection) {
  return connection.status === 'ACTIVE' && connection.enabledCapabilities.includes('SMS_CODE');
}
/** Same rule the wait endpoint applies: a usable SMS number on an active, SMS-enabled connection. */
export function canReceive(number: PcNumber, connection: PcConnection, now: number) {
  return smsEnabled(connection) && numberState(number, now) === 'AVAILABLE';
}

/** One display state for the connection, ordered the way an agent must act: paused → reauthorize → stale → normal. */
export type ConnectionHealth = 'PAUSED' | 'REAUTH' | 'UNAUTHORIZED' | 'STALE' | 'OK';
export const connectionHealthLabels: Record<ConnectionHealth, string> = {
  PAUSED: '已暂停同步', REAUTH: '需要重新授权', UNAUTHORIZED: '尚未授权', STALE: '同步延迟', OK: '连接正常',
};
/** Matches the backend CONNECTION_STALE threshold (10 minutes without a sync). */
export const SYNC_STALE_MS = 10 * 60 * 1000;
export function connectionHealth(connection: PcConnection, now = Date.now()): ConnectionHealth {
  if (connection.pollingPausedAt) return 'PAUSED';
  if (connection.status === 'REAUTH_REQUIRED' || (connection.problem && REAUTH_PROBLEMS[connection.problem.trim()])) return 'REAUTH';
  if (connection.status === 'UNAUTHORIZED') return 'UNAUTHORIZED';
  if (connection.status !== 'ACTIVE' || !connection.lastSyncedAt || now - Date.parse(connection.lastSyncedAt) > SYNC_STALE_MS) return 'STALE';
  return 'OK';
}
export function connectionHealthLabel(connection: PcConnection, health: ConnectionHealth) {
  return health === 'STALE' && !connection.lastSyncedAt ? '等待首次同步' : connectionHealthLabels[health];
}
export function connectionHealthTone(health: ConnectionHealth): 'success' | 'warning' | 'danger' {
  return health === 'OK' ? 'success' : health === 'PAUSED' || health === 'STALE' ? 'warning' : 'danger';
}

/** Agent-facing explanation for a raw `connection.problem` value; the raw code is never the headline. */
export type ConnectionProblem = { title: string; next: string; reauth: boolean };
const REAUTH_PROBLEMS: Record<string, string> = {
  refresh_token_expired: '授权已过期，需要重新授权',
  REFRESH_REJECTED: '授权已过期，需要重新授权',
  REFRESH_DEADLINE_EXPIRED: '自动续期已到期，需要重新授权',
  REFRESH_RESULT_UNKNOWN: '上次续期结果未知，需要重新授权',
  ACCESS_REFRESH_REQUIRED: '授权续期未完成，需要重新授权',
  PROVIDER_ACCESS_REJECTED: 'PC 拒绝了当前授权，需要重新授权',
  PC_ACCESS_REJECTED: 'PC 拒绝了当前授权，需要重新授权',
};
export function connectionProblem(problem: string | null | undefined): ConnectionProblem | null {
  const code = problem?.trim();
  if (!code) return null;
  const reauthTitle = REAUTH_PROBLEMS[code];
  if (reauthTitle) return { title: reauthTitle, next: '点「重新授权 PinClode」重新授权。', reauth: true };
  if (code === 'SOURCE_RESOURCE_ISSUE') return { title: 'PC 返回的号码数据有问题', next: '联系平台处理；号码和短信可能不完整。', reauth: false };
  if (code === 'INBOX_QUARANTINED' || code === 'INBOX_RETRY_PENDING') return { title: '部分短信被隔离或等待重试', next: '联系平台处理；新短信可能延迟。', reauth: false };
  if (code === 'PC_SNAPSHOT_FAILED') return { title: '最近一次号码同步失败', next: '系统会自动重试；持续出现请联系平台。', reauth: false };
  return { title: '连接出现异常', next: '先重新授权；如果反复出现，把下面的错误码发给平台管理员。', reauth: false };
}
export function NumberStateBadge({ state }: { state: NumberState }) {
  const p = useDisplayPreferences();
  return <span className="lp-admin-status lp-pc-status" data-tone={numberStateTones[state]}>{p.t(numberStateLabels[state])}</span>;
}

export type Metric = { label: string; value: number | undefined; href: string; icon: LucideIcon; note?: string };
/** KPI row in the original agent metric-card style. */
export function PcMetricCards({ metrics, loading }: { metrics: Metric[]; loading?: boolean }) {
  const p = useDisplayPreferences();
  if (loading) return <div className="lp-agent-metrics" aria-hidden="true">{metrics.map(metric => <Card className="lp-admin-metric-skeleton" key={metric.label}><Skeleton /><Skeleton /></Card>)}</div>;
  return <div className="lp-agent-metrics">{metrics.map(metric => <Card className="lp-admin-metric" key={metric.label}><a href={metric.href}>
    <span>{p.t(metric.label)}</span><metric.icon size={18} className="lp-admin-metric-icon" aria-hidden="true" />
    <strong data-pending={metric.value === undefined || undefined}>{metric.value === undefined ? '—' : p.n(metric.value)}</strong>
    <small>{metric.note ? p.t(metric.note) : <>{p.t('查看详情')} <ArrowRight size={13} aria-hidden="true" /></>}</small>
  </a></Card>)}</div>;
}

/** Horizontal bars with the numbers in text, so the chart reads without colour or hover. */
export function PcBars({ rows, label, empty }: { rows: { key: string; label: string; value: number; tone?: string }[]; label: string; empty: string }) {
  const p = useDisplayPreferences();
  const max = Math.max(0, ...rows.map(row => row.value));
  if (!max) return <div className="lp-admin-state lp-agent-chart-pending"><p>{p.t(empty)}</p></div>;
  return <ul className="lp-agent-bars" aria-label={p.t(label)}>{rows.map(row => <li key={row.key}>
    <span className="lp-agent-bars-label">{row.label}</span>
    <span className="lp-agent-bars-track" aria-hidden="true"><span data-tone={row.tone} style={{ width: `${row.value ? Math.max(2, (row.value / max) * 100) : 0}%` }} /></span>
    <strong>{p.n(row.value)}</strong>
  </li>)}</ul>;
}

/** Time-series columns. Values sit above short series; every column also carries its number in the accessible label and tooltip. */
export function PcColumns({ rows, label, empty }: { rows: { key: string; label: string; value: number }[]; label: string; empty: string }) {
  const p = useDisplayPreferences();
  const max = Math.max(0, ...rows.map(row => row.value));
  if (!max) return <div className="lp-admin-state lp-agent-chart-pending"><p>{p.t(empty)}</p></div>;
  const step = rows.length > 12 ? Math.ceil(rows.length / 7) : 1;
  const showValues = rows.length <= 16;
  return <div className="lp-agent-columns" role="img" aria-label={`${p.t(label)}: ${rows.map(row => `${row.label} ${p.n(row.value)}`).join(', ')}`}>
    <div className="lp-agent-columns-plot" data-dense={rows.length > 16 || undefined}>{rows.map(row => <div className="lp-agent-column" key={row.key} title={`${row.label} · ${p.n(row.value)}`}>
      {showValues && <span className="lp-agent-column-value" data-zero={!row.value || undefined}>{p.n(row.value)}</span>}
      <span className="lp-agent-column-bar" data-zero={!row.value || undefined} style={row.value ? { height: `max(4px, calc((100% - ${showValues ? 24 : 0}px) * ${row.value / max}))` } : undefined} />
    </div>)}</div>
    <div className="lp-agent-columns-axis" aria-hidden="true">{rows.map((row, index) => <span key={row.key}>{index % step === 0 || index === rows.length - 1 ? row.label : ''}</span>)}</div>
  </div>;
}

/** Share of a whole: one stacked bar plus a legend that states each count and percentage in text. */
export function PcDistribution({ rows, label, empty, totalLabel }: { rows: { key: string; label: string; value: number; tone?: string }[]; label: string; empty: string; totalLabel: string }) {
  const p = useDisplayPreferences();
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  if (!total) return <div className="lp-admin-state lp-agent-chart-pending"><p>{p.t(empty)}</p></div>;
  const percent = (value: number) => `${Math.round((value / total) * 100)}%`;
  return <div className="lp-agent-distribution">
    <p className="lp-agent-distribution-total"><strong>{p.n(total)}</strong><span>{p.t(totalLabel)}</span></p>
    <div className="lp-agent-distribution-bar" aria-hidden="true">{rows.map(row => <span key={row.key} data-tone={row.tone} style={{ flexGrow: row.value }} />)}</div>
    <ul aria-label={p.t(label)}>{rows.map(row => <li key={row.key}><i data-tone={row.tone} aria-hidden="true" /><span>{row.label}</span><strong>{p.n(row.value)}</strong><small>{percent(row.value)}</small></li>)}</ul>
  </div>;
}

export function PcEmpty({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children: ReactNode; action?: ReactNode }) {
  const p = useDisplayPreferences();
  return <div className="lp-agent-empty"><Icon size={26} aria-hidden="true" /><h3>{p.t(title)}</h3><p>{children}</p>{action}</div>;
}
export function PcTextLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="lp-agent-text-link" href={href}>{children} <ArrowRight size={15} aria-hidden="true" /></a>;
}
export function PcFeedback({ error, notice }: { error: string; notice: string }) {
  return <>{error && <p className="lp-admin-error" role="alert">{error}</p>}{notice && <p className="lp-pc-notice" role="status">{notice}</p>}</>;
}
