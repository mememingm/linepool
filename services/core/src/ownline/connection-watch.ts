import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { OwnlineForwardSenders } from './forward-senders.js';

const TICK_MS = 60_000;
const STALE_MINUTES = 15;
const REMIND_MS = 6 * 60 * 60_000;

type Watched = { id: string; external_account_id: string; auth_status: string; problem: string | null;
  last_synced_at: Date | null; polling_paused_at: Date | null; shop_name: string; shop_kind: string;
  missing_count: number; conflict_count: number; leased_issue_count: number };
type State = 'OK' | 'AUTH' | 'STALE';
type DriftState = 'OK' | 'DRIFT';

/**
 * Worker-only watch over the official shop's PinClode connection (2026-11-20). Syncing stops silently when PinClode
 * rejects the refresh token or polling stalls; this tells the operator by email (and Telegram when configured) on the
 * transition, every 6 hours while it lasts, and once more when it recovers. State lives in ownline_forward_worker_state.
 */
@Injectable()
export class OwnlineConnectionWatch implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private readonly senders: OwnlineForwardSenders;

  constructor(private readonly db: Database, private readonly environment: Environment) {
    this.senders = new OwnlineForwardSenders(environment);
  }

  private get targets() {
    const { OWNLINE_OPS_ALERT_EMAIL: email, OWNLINE_OPS_ALERT_TELEGRAM_CHAT: chat } = this.environment.values;
    const channels = this.senders.availableChannels('real');
    return { email: email && channels.includes('EMAIL') ? email : null, chat: chat && channels.includes('TELEGRAM') ? chat : null };
  }

  onModuleInit() {
    if (!this.environment.isWorker || this.environment.siteId !== 'ownline' || this.environment.values.PC_MODE !== 'real') return;
    const { email, chat } = this.targets;
    if (!email && !chat) return;
    const run = () => void this.tick().catch(() => console.error('OwnLine connection watch failed'));
    setTimeout(run, 90_000).unref();
    this.timer = setInterval(run, TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() { clearInterval(this.timer); }

  async tick() {
    const { rows } = await this.db.query<Watched>(`SELECT u.id,u.external_account_id,u.auth_status,u.problem,u.last_synced_at,u.polling_paused_at,
        COALESCE(NULLIF(p.name,''),g.name) AS shop_name, s.kind AS shop_kind,
        (SELECT count(*)::int FROM pc_connection_issues i WHERE i.connection_id=u.id AND i.resolved_at IS NULL AND i.kind='SOURCE_MISSING') AS missing_count,
        (SELECT count(*)::int FROM pc_connection_issues i WHERE i.connection_id=u.id AND i.resolved_at IS NULL AND i.kind='ACCOUNT_CONFLICT') AS conflict_count,
        (SELECT count(DISTINCT i.number_id)::int FROM pc_connection_issues i
          JOIN ownline_leases l ON l.number_id=i.number_id AND l.status IN ('ACTIVE','HELD')
          WHERE i.connection_id=u.id AND i.resolved_at IS NULL AND i.kind IN ('SOURCE_MISSING','ACCOUNT_CONFLICT')) AS leased_issue_count
      FROM upstream_accounts u JOIN shops s ON s.agent_id=u.agent_id AND s.site_id='ownline' AND s.status='ACTIVE'
      JOIN agents g ON g.id=s.agent_id LEFT JOIN ownline_shop_profiles p ON p.shop_id=s.id
      WHERE u.provider='pingcode' AND u.status='ACTIVE' AND NOT u.historical_only`);
    for (const row of rows) {
      if (row.shop_kind === 'OFFICIAL') {
        const state: State = row.polling_paused_at ? 'OK'
          : !['ACTIVE', 'REFRESHING'].includes(row.auth_status) ? 'AUTH'
            : !row.last_synced_at || Date.now() - row.last_synced_at.getTime() > STALE_MINUTES * 60_000 ? 'STALE' : 'OK';
        const key = `connection_alert:${row.id}`;
        const { rows: [saved] } = await this.db.query<{ value: string }>('SELECT value FROM ownline_forward_worker_state WHERE key=$1', [key]);
        const [previous = 'OK', sentText = '0'] = (saved?.value ?? 'OK|0').split('|');
        const sentAt = Number(sentText) || 0;
        const due = state !== 'OK' && (state !== previous || Date.now() - sentAt > REMIND_MS);
        const recovered = state === 'OK' && previous !== 'OK';
        if ((due || recovered) && await this.notify(row, state, recovered)) {
          await this.db.query(`INSERT INTO ownline_forward_worker_state(key,value) VALUES($1,$2)
            ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()`, [key, `${state}|${Date.now()}`]);
        }
      }
      const driftCount = row.missing_count + row.conflict_count;
      const driftState: DriftState = driftCount > 0 ? 'DRIFT' : 'OK';
      const driftKey = `connection_drift_alert:${row.id}`;
      const { rows: [savedDrift] } = await this.db.query<{ value: string }>('SELECT value FROM ownline_forward_worker_state WHERE key=$1', [driftKey]);
      const [prevDrift = 'OK', prevCountText = '0', sentDriftText = '0'] = (savedDrift?.value ?? 'OK|0|0').split('|');
      const prevCount = Number(prevCountText) || 0;
      const sentDriftAt = Number(sentDriftText) || 0;
      const driftDue = driftState === 'DRIFT' && (prevDrift !== 'DRIFT' || driftCount > prevCount || Date.now() - sentDriftAt > REMIND_MS);
      const driftRecovered = driftState === 'OK' && prevDrift !== 'OK';
      if ((driftDue || driftRecovered) && await this.notifyDrift(row, driftRecovered)) {
        await this.db.query(`INSERT INTO ownline_forward_worker_state(key,value) VALUES($1,$2)
          ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()`, [driftKey, `${driftState}|${driftCount}|${Date.now()}`]);
      }
    }
  }

  private async notifyDrift(row: Watched, recovered: boolean): Promise<boolean> {
    const site = this.environment.values.OWNLINE_PUBLIC_BASE_URL?.replace(/\/$/, '') ?? '';
    const account = `${row.shop_name}（PinClode 账号 ${row.external_account_id}）`;
    const [subject, text] = recovered
      ? [`已恢复：${row.shop_name} 上游号码漂移/冲突已清除`, `${account} 的 SOURCE_MISSING / ACCOUNT_CONFLICT 异常已全部恢复。`]
      : [`上游号码异常：${row.shop_name} 发现 ${row.missing_count} 个丢失 / ${row.conflict_count} 个跨账号冲突`,
        [
          `${account} 检测到上游号码同步异常：`,
          `- 上游已移除 (SOURCE_MISSING)：${row.missing_count} 个`,
          `- 跨账号迁移冲突 (ACCOUNT_CONFLICT)：${row.conflict_count} 个`,
          `- 影响在租/保号买家租约：${row.leased_issue_count} 个`,
          '',
          `处理：打开 ${site}/admin/connections 或 ${site}/admin/numbers?upstreamHealth=ISSUE 查看详情，并对受影响租约执行退费、换号或跨账号迁移。`,
        ].join('\n')];
    const { email, chat } = this.targets;
    let delivered = false;
    if (email) await this.senders.sendMessage('EMAIL', email, null, row.shop_name, text, subject, undefined, false)
      .then(() => { delivered = true; }, () => console.error('OwnLine drift alert email failed'));
    if (chat) await this.senders.sendMessage('TELEGRAM', chat, null, row.shop_name, `${subject}\n\n${text}`)
      .then(() => { delivered = true; }, () => console.error('OwnLine drift alert Telegram failed'));
    return delivered;
  }

  private async notify(row: Watched, state: State, recovered: boolean): Promise<boolean> {
    const site = this.environment.values.OWNLINE_PUBLIC_BASE_URL?.replace(/\/$/, '') ?? '';
    const last = row.last_synced_at
      ? row.last_synced_at.toLocaleString('zh-CN', { timeZone: this.environment.values.OWNLINE_TIME_ZONE, hour12: false }) : '从未';
    const account = `${row.shop_name}（PinClode 账号 ${row.external_account_id}）`;
    const [subject, text] = recovered
      ? [`已恢复：${row.shop_name} 号码同步正常`, `${account} 的号码和短信同步已经恢复。`]
      : state === 'AUTH'
        ? [`需要处理：${row.shop_name} 的 PinClode 授权已失效，短信停止同步`,
          [`${account} 的授权已失效（${row.problem ?? row.auth_status}），新短信不会再进入网站，买家也收不到验证码。`, '',
            `处理：打开 ${site}/agent ，点「通过 PinClode 登录」重新授权。授权后会自动补回期间的短信。`, '', `上次成功同步：${last}`].join('\n')]
        : [`注意：${row.shop_name} 已超过 ${STALE_MINUTES} 分钟没有同步`,
          [`${account} 超过 ${STALE_MINUTES} 分钟没有成功同步。可能是 PinClode 暂时不可用，或服务器 Worker 停了。`, '',
            `上次成功同步：${last}`, `可以打开 ${site}/agent 查看连接状态。`].join('\n')];
    const { email, chat } = this.targets;
    let delivered = false;
    if (email) await this.senders.sendMessage('EMAIL', email, null, row.shop_name, text, subject, undefined, false)
      .then(() => { delivered = true; }, () => console.error('OwnLine connection alert email failed'));
    if (chat) await this.senders.sendMessage('TELEGRAM', chat, null, row.shop_name, `${subject}\n\n${text}`)
      .then(() => { delivered = true; }, () => console.error('OwnLine connection alert Telegram failed'));
    return delivered;
  }
}
