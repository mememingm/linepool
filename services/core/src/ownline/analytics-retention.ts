import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { isLeaseFamily } from '../lease-family.js';

const RETAIN_DAYS = 180;
const TICK_MS = 24 * 60 * 60_000;
const BATCH = 1000;

/**
 * Worker-only retention for 074: raw analytics events live 180 days. Deletes in batches under an advisory lock so a
 * long catch-up never locks the table for other writers.
 */
@Injectable()
export class OwnlineAnalyticsRetention implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: Database, private readonly environment?: Environment) {}

  onModuleInit() {
    if (!this.environment?.isWorker || !isLeaseFamily(this.environment.siteId)) return;
    const run = () => void this.tick().catch(error => console.error('OwnLine analytics retention failed', {
      type: error instanceof Error ? error.name : 'unknown',
    }));
    setTimeout(run, 60_000).unref();
    this.timer = setInterval(run, TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() { clearInterval(this.timer); }

  async tick() {
    const removed = await this.purge();
    if (removed) console.log('OwnLine analytics retention cleared', { days: RETAIN_DAYS, rows: removed });
    return removed;
  }

  /** Deletes every event older than 180 days. Returns the number of rows removed. */
  async purge(): Promise<number> {
    let total = 0;
    for (let i = 0; i < 100; i++) {
      const removed = await this.db.transaction(async client => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('ownline:analytics-retention',0))`);
        const result = await client.query(`DELETE FROM ownline_analytics_events WHERE id IN (
          SELECT id FROM ownline_analytics_events WHERE created_at < now() - make_interval(days => $1)
          ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED)`, [RETAIN_DAYS, BATCH]);
        return result.rowCount ?? 0;
      });
      total += removed;
      if (removed < BATCH) break;
    }
    return total;
  }
}
