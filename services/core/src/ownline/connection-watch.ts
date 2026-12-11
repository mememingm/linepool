import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { OwnlineForwardSenders } from './forward-senders.js';

const TICK_MS = 60_000;
const STALE_MINUTES = 15;
const REMIND_MS = 6 * 60 * 60_000;
const MAX_DIGEST_LINES = 30;

type Watched = {
  id: string;
  external_account_id: string;
  auth_status: string;
  problem: string | null;
  last_synced_at: Date | null;
  polling_paused_at: Date | null;
  shop_name: string;
  shop_kind: string;
  missing_count: number;
  conflict_count: number;
  leased_issue_count: number;
};
type State = 'OK' | 'AUTH' | 'STALE';
type DriftState = 'OK' | 'DRIFT';
type DigestEvent = {
  shopKind: string;
  shopName: string;
  externalAccountId: string;
  severity: 'PROBLEM' | 'RECOVERED';
  category: 'AUTH' | 'STALE' | 'DRIFT' | 'CONN_RECOVERED' | 'DRIFT_RECOVERED';
  detail: string;
};
type StateUpdate = { key: string; value: string };

/**
 * Worker-only watch over official and agent PinClode connections. Syncing stops silently when PinClode rejects the
 * refresh token, polling stalls, or upstream numbers drift/conflict; this aggregates all due transitions and
 * recoveries across shops into a single batched summary digest per cycle (preventing 100-agent alert storms) and
 * updates ownline_forward_worker_state atomically only after delivery succeeds.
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
      FROM upstream_accounts u JOIN shops s ON s.connection_id=u.id AND s.site_id='ownline' AND s.status='ACTIVE'
      JOIN agents g ON g.id=s.agent_id LEFT JOIN ownline_shop_profiles p ON p.shop_id=s.id
      WHERE u.provider='pingcode' AND u.status='ACTIVE' AND NOT u.historical_only`);
    if (!rows.length) return;

    const allKeys = rows.flatMap(row => [`connection_alert:${row.id}`, `connection_drift_alert:${row.id}`]);
    const { rows: stateRows } = await this.db.query<{ key: string; value: string }>(
      'SELECT key,value FROM ownline_forward_worker_state WHERE key=ANY($1::text[])', [allKeys]);
    const savedMap = new Map(stateRows.map(r => [r.key, r.value]));

    const now = Date.now();
    const events: DigestEvent[] = [];
    const pendingUpdates: StateUpdate[] = [];

    for (const row of rows) {
      const last = row.last_synced_at
        ? row.last_synced_at.toLocaleString('zh-CN', { timeZone: this.environment.values.OWNLINE_TIME_ZONE, hour12: false })
        : '从未';

      const state: State = row.polling_paused_at ? 'OK'
        : !['ACTIVE', 'REFRESHING'].includes(row.auth_status) ? 'AUTH'
          : !row.last_synced_at || now - row.last_synced_at.getTime() > STALE_MINUTES * 60_000 ? 'STALE' : 'OK';
      const connKey = `connection_alert:${row.id}`;
      const [previous = 'OK', sentText = '0'] = (savedMap.get(connKey) ?? 'OK|0').split('|');
      const sentAt = Number(sentText) || 0;
      const due = state !== 'OK' && (state !== previous || now - sentAt > REMIND_MS);
      const recovered = state === 'OK' && previous !== 'OK';
      if (due || recovered) {
        events.push({
          shopKind: row.shop_kind,
          shopName: row.shop_name,
          externalAccountId: row.external_account_id,
          severity: recovered ? 'RECOVERED' : 'PROBLEM',
          category: recovered ? 'CONN_RECOVERED' : state === 'AUTH' ? 'AUTH' : 'STALE',
          detail: recovered
            ? '号码与短信同步已恢复正常'
            : state === 'AUTH'
              ? `授权失效（${row.problem ?? row.auth_status}），上次同步 ${last}`
              : `已超过 ${STALE_MINUTES} 分钟未同步，上次同步 ${last}`,
        });
        pendingUpdates.push({ key: connKey, value: `${state}|${now}` });
      }

      const driftCount = row.missing_count + row.conflict_count;
      const driftState: DriftState = driftCount > 0 ? 'DRIFT' : 'OK';
      const driftKey = `connection_drift_alert:${row.id}`;
      const [prevDrift = 'OK', prevCountText = '0', sentDriftText = '0'] = (savedMap.get(driftKey) ?? 'OK|0|0').split('|');
      const prevCount = Number(prevCountText) || 0;
      const sentDriftAt = Number(sentDriftText) || 0;
      const driftDue = driftState === 'DRIFT' && (prevDrift !== 'DRIFT' || driftCount > prevCount || now - sentDriftAt > REMIND_MS);
      const driftRecovered = driftState === 'OK' && prevDrift !== 'OK';
      if (driftDue || driftRecovered) {
        events.push({
          shopKind: row.shop_kind,
          shopName: row.shop_name,
          externalAccountId: row.external_account_id,
          severity: driftRecovered ? 'RECOVERED' : 'PROBLEM',
          category: driftRecovered ? 'DRIFT_RECOVERED' : 'DRIFT',
          detail: driftRecovered
            ? '上游号码丢失 / 跨账号冲突已全部清除'
            : `SOURCE_MISSING ${row.missing_count} / ACCOUNT_CONFLICT ${row.conflict_count}（影响在租/保号 ${row.leased_issue_count}）`,
        });
        pendingUpdates.push({ key: driftKey, value: `${driftState}|${driftCount}|${now}` });
      }
    }

    if (!events.length) return;
    if (!await this.notifyDigest(events)) return;

    await this.db.transaction(async client => {
      await client.query(
        `INSERT INTO ownline_forward_worker_state(key,value)
         SELECT * FROM unnest($1::text[],$2::text[])
         ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()`,
        [pendingUpdates.map(u => u.key), pendingUpdates.map(u => u.value)],
      );
    });
  }

  private async notifyDigest(events: DigestEvent[]): Promise<boolean> {
    const site = this.environment.values.OWNLINE_PUBLIC_BASE_URL?.replace(/\/$/, '') ?? '';
    const sorted = [...events].sort((a, b) => {
      if (a.shopKind !== b.shopKind) return a.shopKind === 'OFFICIAL' ? -1 : 1;
      if (a.severity !== b.severity) return a.severity === 'PROBLEM' ? -1 : 1;
      return a.shopName.localeCompare(b.shopName);
    });
    const problems = sorted.filter(e => e.severity === 'PROBLEM');
    const recoveries = sorted.filter(e => e.severity === 'RECOVERED');
    const authCount = problems.filter(e => e.category === 'AUTH').length;
    const staleCount = problems.filter(e => e.category === 'STALE').length;
    const driftCount = problems.filter(e => e.category === 'DRIFT').length;

    const subject = problems.length > 0
      ? `OwnLine 连接巡检告警：${problems.length} 项异常${recoveries.length ? ` / ${recoveries.length} 项恢复` : ''}`
      : `已恢复：OwnLine 连接巡检（${recoveries.length} 项恢复）`;

    const summaryParts: string[] = [];
    if (authCount) summaryParts.push(`授权失效 ${authCount}`);
    if (staleCount) summaryParts.push(`同步超时 ${staleCount}`);
    if (driftCount) summaryParts.push(`漂移/冲突 ${driftCount}`);
    if (recoveries.length) summaryParts.push(`已恢复 ${recoveries.length}`);

    const lines: string[] = [
      `本轮巡检汇总（${summaryParts.join(' · ')}）：`,
      '',
    ];
    const shown = sorted.slice(0, MAX_DIGEST_LINES);
    for (const item of shown) {
      const tag = item.shopKind === 'OFFICIAL' ? '[官方店]' : '[代理店]';
      const badge = item.severity === 'RECOVERED' ? '已恢复' : item.category;
      lines.push(`- ${tag} ${item.shopName}（${item.externalAccountId}）[${badge}]：${item.detail}`);
    }
    if (sorted.length > MAX_DIGEST_LINES) {
      lines.push(`… 另有 ${sorted.length - MAX_DIGEST_LINES} 项，请登录后台查看完整列表。`);
    }
    lines.push('', `处理入口：${site}/admin/connections | ${site}/admin/numbers?upstreamHealth=ISSUE`);
    const text = lines.join('\n');

    const { email, chat } = this.targets;
    let delivered = false;
    if (email) {
      await this.senders.sendMessage('EMAIL', email, null, 'OwnLine 运维巡检', text, subject, undefined, false)
        .then(() => { delivered = true; }, () => console.error('OwnLine connection watch digest email failed'));
    }
    if (chat) {
      await this.senders.sendMessage('TELEGRAM', chat, null, 'OwnLine 运维巡检', `${subject}\n\n${text}`)
        .then(() => { delivered = true; }, () => console.error('OwnLine connection watch digest Telegram failed'));
    }
    return delivered;
  }
}
