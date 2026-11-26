import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { isLeaseFamily } from '../lease-family.js';

const TICK_MS = 60 * 60_000;
const BATCH = 500;
const MAX_BATCHES_PER_TICK = 20;

/**
 * Worker-only SMS retention (071, extended by 072). Clears SMS text and codes OWNLINE_SMS_RETENTION_DAYS after receipt:
 * ownline_messages.body/code, the OwnLine receipt copy (raw_payload and normalized_payload.content/code) and mock
 * forwarding renders. 072 also clears the matching inbound event and quarantined conflict evidence. A content digest is
 * kept so a provider redelivery of the same message stays a duplicate, while different content stays a conflict.
 * Records, delivery facts and metadata stay. Receipts still waiting for delivery (no delivery fact and not finally
 * FAILED) are skipped so a late redelivery never sends an empty message.
 */
@Injectable()
export class OwnlineSmsRetention implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private extended?: boolean;

  constructor(private readonly db: Database, private readonly environment: Environment) {}

  onModuleInit() {
    if (!this.environment.isWorker || !isLeaseFamily(this.environment.siteId)) return;
    const run = () => void this.tick().catch(error => console.error('OwnLine SMS retention failed', {
      type: error instanceof Error ? error.name : 'unknown',
    }));
    setTimeout(run, 30_000).unref();
    this.timer = setInterval(run, TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() { clearInterval(this.timer); }

  async tick(): Promise<{ messages: number; receipts: number; events: number; conflicts: number; mockForwards: number }> {
    const days = this.environment.values.OWNLINE_SMS_RETENTION_DAYS;
    const totals = { messages: 0, receipts: 0, events: 0, conflicts: 0, mockForwards: 0 };
    // Migration 072 is applied separately from the application deployment, so the extended paths become active
    // without a worker restart. Until then only the original 071 receipt rewrite is used.
    const extended = this.extended || await this.db.query(`SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=current_schema() AND p.proname='ownline_sms_retention_normalized'`).then(result => result.rowCount === 1);
    if (extended) this.extended = true;
    for (let i = 0; i < MAX_BATCHES_PER_TICK; i++) {
      const batch = await this.db.transaction(async client => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('ownline:sms-retention',0))`);
        await client.query(`SET LOCAL ownline.sms_retention_purge = 'on'`);
        const messages = await client.query(`UPDATE ownline_messages SET body='',code=NULL,content_purged_at=now()
          WHERE id IN (SELECT id FROM ownline_messages WHERE content_purged_at IS NULL
            AND received_at <= now() - ($1::int * interval '24 hours') ORDER BY received_at LIMIT $2 FOR UPDATE SKIP LOCKED)`,
        [days, BATCH]);
        const receipts = await client.query(`UPDATE provider_message_receipts c SET
            ${extended ? `normalized_payload=ownline_sms_retention_receipt_normalized(c,to_jsonb(now())),
            raw_payload=ownline_sms_retention_raw(c.raw_payload)` : `normalized_payload=c.normalized_payload || jsonb_build_object('content','','code',NULL,'contentPurgedAt',now()),
            raw_payload=CASE WHEN c.raw_payload IS NULL THEN NULL ELSE c.raw_payload || '{"body":""}'::jsonb END`}
          WHERE (c.provider,c.external_message_id) IN (
            SELECT r.provider,r.external_message_id FROM provider_message_receipts r
            JOIN upstream_accounts a ON a.id=r.upstream_account_id AND a.storefront_id=current_setting('app.site_id') AND a.provider=r.provider
            WHERE r.normalized_payload IS NOT NULL
              AND r.import_batch_id IS NULL
              AND NOT (r.normalized_payload ? 'contentPurgedAt')
              AND r.received_at < now() - make_interval(days => $1)
              AND ((r.connection_id IS NOT NULL AND (EXISTS(SELECT 1 FROM ownline_message_deliveries d
                    WHERE d.provider=r.provider AND d.external_message_id=r.external_message_id)
                OR EXISTS(SELECT 1 FROM ownline_delivery_attempts t WHERE t.provider=r.provider
                    AND t.external_message_id=r.external_message_id AND t.status='FAILED')))
                OR (r.processing_status='QUARANTINED'${extended ? '' : ' AND r.connection_id IS NULL'}))
            ORDER BY r.received_at LIMIT $2 FOR UPDATE OF r SKIP LOCKED)`, [days, BATCH]);
        const events = !extended ? null : await client.query(`UPDATE provider_event_receipts e SET
            payload=ownline_sms_retention_raw(e.payload),
            normalized_payload=ownline_sms_retention_normalized(e.normalized_payload,to_jsonb(now()))
          WHERE e.id IN (
            SELECT r.id FROM provider_event_receipts r
            JOIN upstream_accounts a ON a.id=r.upstream_account_id AND a.storefront_id=current_setting('app.site_id') AND a.provider=r.provider
            WHERE r.event_kind='INBOUND' AND r.upstream_account_id IS NOT NULL
              AND r.provider IN ('pingcode','pingcode-mock') AND r.import_batch_id IS NULL
              AND r.received_at < now() - make_interval(days => $1)
              AND ((r.normalized_payload IS NULL AND r.payload IS DISTINCT FROM ownline_sms_retention_raw(r.payload))
                OR (r.normalized_payload IS NOT NULL AND NOT (r.normalized_payload ? 'contentPurgedAt')
                  AND (r.status IN ('IMPORTED','IGNORED','QUARANTINED')
                    OR EXISTS(SELECT 1 FROM ownline_message_deliveries d WHERE d.provider=r.provider
                        AND d.external_message_id=r.external_message_id)
                    OR EXISTS(SELECT 1 FROM ownline_delivery_attempts t WHERE t.provider=r.provider
                        AND t.external_message_id=r.external_message_id AND t.status='FAILED'))))
            ORDER BY r.received_at LIMIT $2 FOR UPDATE OF r SKIP LOCKED)`, [days, BATCH]);
        const conflicts = !extended ? null : await client.query(`UPDATE provider_event_conflicts f SET
            payload=ownline_sms_retention_raw(f.payload),
            normalized_payload=CASE WHEN f.normalized_payload IS NULL THEN NULL
              ELSE ownline_sms_retention_normalized(f.normalized_payload,to_jsonb(now())) END
          WHERE f.id IN (
            SELECT c.id FROM provider_event_conflicts c JOIN provider_event_receipts e ON e.id=c.event_id
            JOIN upstream_accounts a ON a.id=e.upstream_account_id AND a.storefront_id=current_setting('app.site_id') AND a.provider=e.provider
            WHERE e.event_kind='INBOUND' AND e.provider IN ('pingcode','pingcode-mock')
              AND e.import_batch_id IS NULL
              AND c.created_at < now() - make_interval(days => $1)
              AND (c.payload IS DISTINCT FROM ownline_sms_retention_raw(c.payload)
                OR (c.normalized_payload IS NOT NULL AND c.normalized_payload IS DISTINCT FROM
                  ownline_sms_retention_normalized(c.normalized_payload,
                    COALESCE(c.normalized_payload->'contentPurgedAt',to_jsonb(now())))))
            ORDER BY c.created_at,c.id LIMIT $2 FOR UPDATE OF c SKIP LOCKED)`, [days, BATCH]);
        const mockForwards = await client.query(`UPDATE ownline_forward_mock_deliveries SET payload='{"contentPurged":true}'::jsonb
          WHERE id IN (SELECT id FROM ownline_forward_mock_deliveries WHERE created_at < now() - make_interval(days => $1)
            AND payload <> '{"contentPurged":true}'::jsonb ORDER BY created_at LIMIT $2)`, [days, BATCH]);
        return { messages: messages.rowCount ?? 0, receipts: receipts.rowCount ?? 0, events: events?.rowCount ?? 0,
          conflicts: conflicts?.rowCount ?? 0, mockForwards: mockForwards.rowCount ?? 0, extended };
      });
      totals.messages += batch.messages; totals.receipts += batch.receipts; totals.mockForwards += batch.mockForwards;
      totals.events += batch.events; totals.conflicts += batch.conflicts;
      if (batch.messages < BATCH && batch.receipts < BATCH && batch.mockForwards < BATCH
        && batch.events < BATCH && batch.conflicts < BATCH) break;
    }
    if (totals.messages || totals.receipts || totals.events || totals.conflicts || totals.mockForwards) {
      console.log('OwnLine SMS retention cleared', { days, ...totals });
    }
    return totals;
  }
}
