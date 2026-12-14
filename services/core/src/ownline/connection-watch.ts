import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { OwnlineForwardSenders } from './forward-senders.js';
import { isLeaseFamily } from '../lease-family.js';

const TICK_MS = 60_000;
const STALE_MINUTES = 15;
const REMIND_MS = 6 * 60 * 60_000;
const MAX_LINES_PER_SECTION = 15;

type Watched = {
  id: string;
  external_account_id: string;
  auth_status: string;
  problem: string | null;
  last_synced_at: Date | null;
  polling_paused_at: Date | null;
  created_at: Date;
  is_official: boolean;
  shop_name: string;
  missing_count: number;
  missing_leased_count: number;
  conflict_count: number;
  leased_issue_count: number;
};
type ConnState = 'OK' | 'AUTH' | 'STALE';
type DriftState = 'OK' | 'DRIFT';
type DigestEvent = {
  row: Watched;
  category: 'AUTH' | 'STALE' | 'DRIFT' | 'CONN_RECOVERED' | 'DRIFT_RECOVERED';
};
type StateUpdate = { key: string; value: string };

/**
 * Worker-only watch over all active PinClode agent connections (official shop + non-official/B2B agents) on both
 * OwnLine and NoonPing. Tracks connection health (AUTH/STALE) and upstream drift (SOURCE_MISSING/ACCOUNT_CONFLICT)
 * independently so drift is never masked by staleness and escalating drift counts re-alert immediately. Aggregates all
 * transitions, 6-hour reminders and recoveries into a single batched summary digest per cycle (at most 1 email + 1
 * Telegram message per tick) and updates ownline_forward_worker_state atomically only after delivery succeeds.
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
    if (!this.environment.isWorker || !isLeaseFamily(this.environment.siteId) || this.environment.values.PC_MODE !== 'real') return;
    const { email, chat } = this.targets;
    if (!email && !chat) return;
    const run = () => void this.tick().catch(() => console.error('OwnLine connection watch failed'));
    setTimeout(run, 90_000).unref();
    this.timer = setInterval(run, TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() { clearInterval(this.timer); }

  async tick() {
    const { rows } = await this.db.query<Watched>(`WITH issue_stats AS (
        SELECT i.connection_id,
          count(*) FILTER (WHERE i.kind='SOURCE_MISSING')::int AS missing_count,
          count(*) FILTER (WHERE i.kind='SOURCE_MISSING' AND EXISTS(
            SELECT 1 FROM ownline_leases l
            WHERE l.number_id=i.number_id AND l.status IN ('ACTIVE','HELD') AND l.hold_until>now()
          ))::int AS missing_leased_count,
          count(*) FILTER (WHERE i.kind='ACCOUNT_CONFLICT')::int AS conflict_count,
          count(DISTINCT i.number_id) FILTER (WHERE i.kind IN ('SOURCE_MISSING','ACCOUNT_CONFLICT') AND EXISTS(
            SELECT 1 FROM ownline_leases l
            WHERE l.number_id=i.number_id AND l.status IN ('ACTIVE','HELD') AND l.hold_until>now()
          ))::int AS leased_issue_count
        FROM pc_connection_issues i
        WHERE i.resolved_at IS NULL
        GROUP BY i.connection_id
      )
      SELECT u.id, u.external_account_id, u.auth_status, u.problem, u.last_synced_at, u.polling_paused_at, u.created_at,
        COALESCE(s.kind='OFFICIAL', false) AS is_official,
        COALESCE(NULLIF(p.name,''), g.name, gu.display_name, u.external_account_id) AS shop_name,
        COALESCE(ist.missing_count, 0)::int AS missing_count,
        COALESCE(ist.missing_leased_count, 0)::int AS missing_leased_count,
        COALESCE(ist.conflict_count, 0)::int AS conflict_count,
        COALESCE(ist.leased_issue_count, 0)::int AS leased_issue_count
      FROM upstream_accounts u
      LEFT JOIN shops s ON s.connection_id=u.id AND s.site_id=$1 AND s.status='ACTIVE'
      LEFT JOIN agents g ON g.id=u.agent_id
      LEFT JOIN users gu ON gu.id=g.user_id
      LEFT JOIN ownline_shop_profiles p ON p.shop_id=s.id
      LEFT JOIN issue_stats ist ON ist.connection_id=u.id
      WHERE u.storefront_id=$1 AND u.provider='pingcode' AND u.owner_kind='AGENT'
        AND u.status='ACTIVE' AND NOT u.historical_only
      ORDER BY COALESCE(s.kind='OFFICIAL', false) DESC, u.created_at ASC, u.id ASC`, [this.environment.siteId]);
    if (!rows.length) return;

    const allKeys = rows.flatMap(row => [`connection_alert:${row.id}`, `connection_drift_alert:${row.id}`]);
    const { rows: savedRows } = await this.db.query<{ key: string; value: string }>(
      'SELECT key,value FROM ownline_forward_worker_state WHERE key=ANY($1::text[])', [allKeys]);
    const savedMap = new Map(savedRows.map(r => [r.key, r.value]));

    const now = Date.now();
    const events: DigestEvent[] = [];
    const pendingUpdates: StateUpdate[] = [];
    for (const row of rows) {
      const stale = row.last_synced_at
        ? now - row.last_synced_at.getTime() > STALE_MINUTES * 60_000
        : now - row.created_at.getTime() > STALE_MINUTES * 60_000;
      const connState: ConnState = row.polling_paused_at ? 'OK'
        : !['ACTIVE', 'REFRESHING'].includes(row.auth_status) ? 'AUTH'
          : stale ? 'STALE' : 'OK';
      const connKey = `connection_alert:${row.id}`;
      const [previousRaw = 'OK', sentText = '0'] = (savedMap.get(connKey) ?? 'OK|0').split('|');
      const previous = previousRaw === 'DRIFT' ? 'OK' : previousRaw;
      const sentAt = Number(sentText) || 0;
      const due = connState !== 'OK' && (connState !== previous || now - sentAt > REMIND_MS);
      const recovered = connState === 'OK' && previous !== 'OK';
      if (due || recovered) {
        events.push({ row, category: connState === 'OK' ? 'CONN_RECOVERED' : connState });
        pendingUpdates.push({ key: connKey, value: `${connState}|${now}` });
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
        events.push({ row, category: driftRecovered ? 'DRIFT_RECOVERED' : 'DRIFT' });
        pendingUpdates.push({ key: driftKey, value: `${driftState}|${driftCount}|${now}` });
      }
    }
    if (!events.length) return;

    // Remember the state only once the batched digest was actually delivered; a failed send retries on the next tick.
    if (!await this.notifyDigest(events)) return;

    await this.db.transaction(async client => {
      await client.query(`INSERT INTO ownline_forward_worker_state(key,value)
        SELECT k, v FROM unnest($1::text[], $2::text[]) AS t(k, v)
        ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()`,
      [pendingUpdates.map(u => u.key), pendingUpdates.map(u => u.value)]);
    });
  }

  private formatSyncTime(date: Date | null): string {
    return date ? date.toLocaleString('zh-CN', { timeZone: this.environment.values.OWNLINE_TIME_ZONE, hour12: false }) : '从未';
  }

  private labelOf(row: Watched): string {
    const tag = row.is_official ? '[官方]' : '[代理/B2B]';
    return `${tag} ${row.shop_name} (${row.external_account_id})`;
  }

  private appendSection(lines: string[], header: string, items: string[]) {
    if (!items.length) return;
    lines.push(header);
    for (const line of items.slice(0, MAX_LINES_PER_SECTION)) lines.push(`- ${line}`);
    if (items.length > MAX_LINES_PER_SECTION) {
      lines.push(`- …及另外 ${items.length - MAX_LINES_PER_SECTION} 个连接`);
    }
    lines.push('');
  }

  private async notifyDigest(events: DigestEvent[]): Promise<boolean> {
    const site = this.environment.values.OWNLINE_PUBLIC_BASE_URL?.replace(/\/$/, '') ?? '';
    const authEvents = events.filter(e => e.category === 'AUTH');
    const staleEvents = events.filter(e => e.category === 'STALE');
    const missingEvents = events.filter(e => e.category === 'DRIFT' && e.row.missing_count > 0);
    const conflictEvents = events.filter(e => e.category === 'DRIFT' && e.row.conflict_count > 0);
    const recoveredEvents = events.filter(e => e.category === 'CONN_RECOVERED' || e.category === 'DRIFT_RECOVERED');

    const summaryParts: string[] = [];
    if (authEvents.length) summaryParts.push(`授权失效 ${authEvents.length}`);
    if (staleEvents.length) summaryParts.push(`同步超时 ${staleEvents.length}`);
    if (missingEvents.length) summaryParts.push(`上游失联 ${missingEvents.length}`);
    if (conflictEvents.length) summaryParts.push(`账号冲突 ${conflictEvents.length}`);
    if (recoveredEvents.length) summaryParts.push(`已恢复 ${recoveredEvents.length}`);

    const alertCount = events.length - recoveredEvents.length;
    const prefix = alertCount > 0 ? 'PinClode 连接巡检告警' : 'PinClode 连接巡检恢复';
    const subject = `${prefix}（${summaryParts.join(' · ')}）`;

    const lines: string[] = [];
    this.appendSection(
      lines,
      `【授权失效 AUTH · ${authEvents.length} 个】`,
      authEvents.map(({ row }) => `${this.labelOf(row)}：${row.problem ?? row.auth_status}，上次同步 ${this.formatSyncTime(row.last_synced_at)}`),
    );
    this.appendSection(
      lines,
      `【同步超时 STALE (>${STALE_MINUTES}m) · ${staleEvents.length} 个】`,
      staleEvents.map(({ row }) => `${this.labelOf(row)}：上次同步 ${this.formatSyncTime(row.last_synced_at)}${row.problem ? `（${row.problem}）` : ''}`),
    );
    this.appendSection(
      lines,
      `【上游失联 SOURCE_MISSING · ${missingEvents.length} 个】`,
      missingEvents.map(({ row }) => `${this.labelOf(row)}：失联 ${row.missing_count} 个（在租/保号 ${row.missing_leased_count} 个），上次同步 ${this.formatSyncTime(row.last_synced_at)}`),
    );
    this.appendSection(
      lines,
      `【跨账号冲突 ACCOUNT_CONFLICT · ${conflictEvents.length} 个】`,
      conflictEvents.map(({ row }) => `${this.labelOf(row)}：冲突 ${row.conflict_count} 个（总受影响在租/保号 ${row.leased_issue_count} 个），上次同步 ${this.formatSyncTime(row.last_synced_at)}`),
    );
    this.appendSection(
      lines,
      `【已恢复 OK · ${recoveredEvents.length} 个】`,
      recoveredEvents.map(({ row, category }) => `${this.labelOf(row)}：${category === 'DRIFT_RECOVERED' ? '上游号码丢失 / 跨账号冲突已全部清除' : '同步已恢复正常'}`),
    );
    if (alertCount > 0) {
      lines.push(`处理：请打开 ${site}/admin/connections 与 ${site}/admin/numbers?upstreamHealth=ISSUE 核查；授权失效请引导对应账号在 ${site}/agent 重新通过 PinClode 登录。`);
    }
    const text = lines.join('\n').trim();
    const senderLabel = this.environment.siteName;
    const { email, chat } = this.targets;
    let delivered = false;
    if (email) await this.senders.sendMessage('EMAIL', email, null, senderLabel, text, subject, undefined, false)
      .then(() => { delivered = true; }, () => console.error('OwnLine connection digest email failed'));
    if (chat) {
      const tgText = `${subject}\n\n${text}`;
      const truncated = tgText.length > 3900 ? `${tgText.slice(0, 3850)}\n…（内容过长已截断，请查看后台 ${site}/admin/connections）` : tgText;
      await this.senders.sendMessage('TELEGRAM', chat, null, senderLabel, truncated)
        .then(() => { delivered = true; }, () => console.error('OwnLine connection digest Telegram failed'));
    }
    return delivered;
  }
}
