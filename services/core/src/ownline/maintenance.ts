import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { isLeaseFamily } from '../lease-family.js';
import { DuplexVoiceService } from '../duplex/voice.js';
import { availableNumbersSql } from './commerce-common.js';
import { loadTermPricing, refillPool } from './term-pricing.js';

const TICK_MS = 60_000;

/**
 * Worker-only lock/lease lifecycle (P7, P8). Expiry moves ACTIVE -> HELD, then HELD -> RELEASED once `hold_until` passes.
 * Release history records the hold end as the release moment and the cooldown for a manual relist. Nothing re-lists a
 * number automatically; the administrator relist route is the only path back to sale.
 */
@Injectable()
export class OwnlineMaintenance implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    @Optional() private readonly duplexVoice?: DuplexVoiceService,
  ) {}

  onModuleInit() {
    if (!this.environment.isWorker || !isLeaseFamily(this.environment.siteId)) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.tick().catch(error => console.error('OwnLine lifecycle tick failed', {
        type: error instanceof Error ? error.name : 'unknown',
      })).finally(() => { this.running = undefined; });
    }, TICK_MS);
    this.timer.unref();
  }

  async onModuleDestroy() { clearInterval(this.timer); await this.running; }

  async tick(): Promise<void> {
    if (!isLeaseFamily(this.environment.siteId)) return;
    await this.db.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${this.environment.siteId}:maintenance`]);
      await client.query('DELETE FROM ownline_number_locks WHERE expires_at<=now()');
      // Old shop domains stop redirecting once their window ends (the API resolver already ignores expired redirects).
      await client.query(`UPDATE ownline_shop_domains SET status='DISABLED',disabled_at=now()
        WHERE status='REDIRECTING' AND redirect_until<=now()`);
      // The hosting worker owns suspension, cloud-slot teardown and the USIMBox release acknowledgement.
      const isDuplex = this.environment.siteId === 'duplex';
      const managedHere = isDuplex ? `AND lease_source<>'USIMBOX_HOSTING' AND hosting_claim_id IS NULL` : '';
      await client.query(`UPDATE ownline_leases SET status='HELD',updated_at=now()
        WHERE status='ACTIVE' AND expires_at<=now() ${managedHere}`);
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM ownline_leases
          WHERE status='HELD' AND hold_until<=now() ${managedHere} ORDER BY hold_until,id FOR UPDATE SKIP LOCKED`);
      for (const lease of rows) {
        await client.query(`UPDATE ownline_leases SET status='RELEASED',released_at=hold_until,updated_at=now()
          WHERE id=$1 AND status='HELD'`, [lease.id]);
        // Keep the existing OWNLINE_RESALE_COOLDOWN_DAYS setting for both lease-family sites.
        await client.query(`INSERT INTO ownline_number_releases(number_id,lease_id,released_at,relist_available_at)
          SELECT number_id,id,hold_until,hold_until+$2::int*interval '24 hours'
          FROM ownline_leases WHERE id=$1
          ON CONFLICT (number_id) WHERE relisted_at IS NULL DO NOTHING`,
        [lease.id, this.environment.values.OWNLINE_RESALE_COOLDOWN_DAYS]);
      }
      // PC-aligned shops keep their sale pool topped up as numbers sell or fall under the minimum remaining days.
      const { rows: pools } = await client.query<{ shop_id: string }>(
        'SELECT shop_id FROM ownline_shop_term_pricing WHERE pool_size IS NOT NULL ORDER BY shop_id');
      for (const pool of pools) {
        const pricing = await loadTermPricing(client, pool.shop_id);
        if (!pricing) continue;
        const { rows: [sellable] } = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM (${availableNumbersSql(isDuplex)}) available`, [pool.shop_id]);
        await refillPool(client, pricing, sellable?.count ?? 0, isDuplex);
      }
      if (this.environment.siteId === 'duplex') {
        await client.query(`DELETE FROM duplex_mms_media
          WHERE id IN (SELECT id FROM duplex_mms_media WHERE expires_at<=now() LIMIT 200)`);
        await client.query('SAVEPOINT duplex_purge_summary_cache');
        try {
          await client.query(`DELETE FROM duplex_copilot_summary_cache
            WHERE ctid IN (
              SELECT c.ctid FROM duplex_copilot_summary_cache c
              LEFT JOIN ownline_leases l ON l.id = c.lease_id
              WHERE c.expires_at <= now() OR l.status = 'RELEASED'
              LIMIT 200
            )`);
          await client.query('RELEASE SAVEPOINT duplex_purge_summary_cache');
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT duplex_purge_summary_cache');
          await client.query('RELEASE SAVEPOINT duplex_purge_summary_cache');
          if ((error as { code?: string })?.code !== '42P01') throw error;
        }
        await client.query('SAVEPOINT duplex_purge_ai_threads');
        try {
          await client.query(`UPDATE duplex_autopilot_threads th
            SET extracted_facts = '{}'::jsonb,
                last_reply_zh = NULL,
                last_ai_reason_zh = NULL,
                recent_sent_shingles = '[]'::jsonb,
                updated_at = now()
            WHERE (th.lease_id IN (SELECT id FROM ownline_leases WHERE status = 'RELEASED')
                   OR th.updated_at < now() - interval '30 days')
              AND (th.extracted_facts <> '{}'::jsonb OR th.last_reply_zh IS NOT NULL
                   OR th.last_ai_reason_zh IS NOT NULL OR th.recent_sent_shingles <> '[]'::jsonb)`);
          await client.query('RELEASE SAVEPOINT duplex_purge_ai_threads');
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT duplex_purge_ai_threads');
          await client.query('RELEASE SAVEPOINT duplex_purge_ai_threads');
          if ((error as { code?: string })?.code !== '42P01') throw error;
        }
      }
    });
    await this.duplexVoice?.sweepExpiredLeaseClients();
  }
}
