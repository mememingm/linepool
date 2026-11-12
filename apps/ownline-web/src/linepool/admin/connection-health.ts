import type { PcConnection } from '../api/contracts';
import { connectionHealth, connectionHealthLabel, connectionHealthTone, connectionProblem, type ConnectionHealth } from '../agent/pc/shared';

/**
 * Administrator view of one PC connection. Health and the problem-code mapping are shared with the agent console
 * (D02/D03) so both sides always agree; only the "what to do next" wording is written for the platform operator.
 */
export type AdminConnectionState = { health: ConnectionHealth; label: string; tone: 'success' | 'warning' | 'danger'; problem: string | null; next: string | null };

export function adminConnectionState(connection: PcConnection, now = Date.now()): AdminConnectionState {
  const health = connectionHealth(connection, now);
  const mapped = connectionProblem(connection.problem);
  const label = connectionHealthLabel(connection, health);
  const tone = connectionHealthTone(health);
  if (health === 'PAUSED') return { health, label, tone, problem: null, next: '平台已暂停拉取短信，令牌仍会续期。处理完后点「恢复同步」。' };
  if (health === 'REAUTH' || health === 'UNAUTHORIZED') return { health, label, tone, problem: mapped?.title ?? null, next: '需要代理本人登录代理工作台，重新授权 PinClode。' };
  if (mapped) {
    const code = connection.problem?.trim();
    const next = code === 'SOURCE_RESOURCE_ISSUE' ? '检查该代理在 PC 上的号码配置；在修好之前，号码和短信可能不完整。'
      : code === 'INBOX_QUARANTINED' || code === 'INBOX_RETRY_PENDING' ? '到「收信与投递」查看被隔离或等待重试的短信。'
      : code === 'PC_SNAPSHOT_FAILED' ? '系统会自动重试；持续出现可以点「立即同步」。'
      : '先让代理重新授权；反复出现请把错误码交给技术人员。';
    return { health, label: health === 'OK' ? mapped.title : label, tone: health === 'OK' ? 'warning' : tone, problem: mapped.title, next };
  }
  if (health === 'STALE') return { health, label, tone, problem: null, next: connection.lastSyncedAt ? '超过 10 分钟没有同步。可以点「立即同步」；仍不恢复再检查授权。' : '刚接入，等待第一次同步。' };
  return { health, label, tone, problem: null, next: null };
}

/** Anything the operator should look at: not syncing normally, or carrying a problem code. */
export function isConnectionAbnormal(connection: PcConnection, now = Date.now()) {
  return adminConnectionState(connection, now).tone !== 'success';
}

export function connectionOwnerLabel(connection: PcConnection, t: (text: string, values?: Record<string, string | number>) => string) {
  if (connection.ownerKind === 'SELF_SERVICE') return t('本站自营');
  return connection.agentName ?? t('代理');
}
