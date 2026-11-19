import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Database } from '../database.js';
import { Environment } from '../environment.js';

const TICK_MS = 60 * 60_000;
const BATCH = 500;
const MAX_BATCHES_PER_TICK = 20;

/**
 * Worker-only SMS retention (071). Clears SMS text and codes OWNLINE_SMS_RETENTION_DAYS after receipt:
 * ownline_messages.body/code, the OwnLine connection receipt copy (raw_payload.body, normalized_payload.content/code)
 * and mock forwarding renders. Records, delivery facts and metadata stay. Receipts still waiting for delivery
 * (no delivery fact and not finally FAILED) are skipped so a late redelivery never sends an empty message.
 */
@Injectable()
export class OwnlineSmsRetention implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: Database, private readonly environment: Environment) {}

  onModuleInit() {
    if (!this.environment.isWorker || this.environment.siteId !== 'ownline') return;
    const run = () => void this.tick().catch(error => console.error('OwnLine SMS retention failed', {
      type: error instanceof Error ? error.name : 'unknown',
    }));
    setTimeout(run, 30_000).unref();
    this.timer = setInterval(run, TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() { clearInterval(this.timer); }

  async tick(): Promise<{ messages: number; receipts: number; mockForwards: number }> {
    const days = this.environment.values.OWNLINE_SMS_RETENTION_DAYS;
    const totals = { messages: 0, receipts: 0, mockForwards: 0 };
    for (let i = 0; i < MAX_BATCHES_PER_TICK; i++) {
      const batch = await this.db.transaction(async client => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('ownline:sms-retention',0))`);
        await client.query(`SET LOCAL ownline.sms_retention_purge = 'on'`);
        const messages = await client.query(`UPDATE ownline_messages SET body='',code=NULL,content_purged_at=now()
          WHERE id IN (SELECT id FROM ownline_messages WHERE content_purged_at IS NULL
            AND received_at < now() - make_interval(days => $1) ORDER BY received_at LIMIT $2 FOR UPDATE SKIP LOCKED)`,
        [days, BATCH]);
        const receipts = await client.query(`UPDATE provider_message_receipts c SET
            normalized_payload=c.normalized_payload || jsonb_build_object('content','','code',NULL,'contentPurgedAt',now()),
            raw_payload=CASE WHEN c.raw_payload IS NULL THEN NULL ELSE c.raw_payload || '{"body":""}'::jsonb END
          WHERE (c.provider,c.external_message_id) IN (
            SELECT r.provider,r.external_message_id FROM provider_message_receipts r
            JOIN upstream_accounts a ON a.id=r.connection_id AND a.storefront_id='ownline'
            WHERE r.connection_id IS NOT NULL AND r.normalized_payload IS NOT NULL
              AND NOT (r.normalized_payload ? 'contentPurgedAt')
              AND r.received_at < now() - make_interval(days => $1)
              AND (EXISTS(SELECT 1 FROM ownline_message_deliveries d
                    WHERE d.provider=r.provider AND d.external_message_id=r.external_message_id)
                OR EXISTS(SELECT 1 FROM ownline_delivery_attempts t WHERE t.provider=r.provider
                    AND t.external_message_id=r.external_message_id AND t.status='FAILED'))
            ORDER BY r.received_at LIMIT $2 FOR UPDATE OF r SKIP LOCKED)`, [days, BATCH]);
        const mockForwards = await client.query(`UPDATE ownline_forward_mock_deliveries SET payload='{"contentPurged":true}'::jsonb
          WHERE id IN (SELECT id FROM ownline_forward_mock_deliveries WHERE created_at < now() - make_interval(days => $1)
            AND payload <> '{"contentPurged":true}'::jsonb ORDER BY created_at LIMIT $2)`, [days, BATCH]);
        return { messages: messages.rowCount ?? 0, receipts: receipts.rowCount ?? 0, mockForwards: mockForwards.rowCount ?? 0 };
      });
      totals.messages += batch.messages; totals.receipts += batch.receipts; totals.mockForwards += batch.mockForwards;
      if (batch.messages < BATCH && batch.receipts < BATCH && batch.mockForwards < BATCH) break;
    }
    if (totals.messages || totals.receipts || totals.mockForwards) console.log('OwnLine SMS retention cleared', { days, ...totals });
    return totals;
  }
}
