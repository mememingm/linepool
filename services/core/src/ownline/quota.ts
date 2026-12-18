import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Injectable, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { OwnlineOrder, OwnlinePack, OwnlineQuota } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { isLeaseFamily, LEASE_FAMILY_DEFAULTS } from '../lease-family.js';
import { ApiFailure } from '../http.js';
import { lockPointAccount, settleOrderPoints, type PointAccount } from '../points-wallet.js';
import { releaseFunding, reserveWithBonus } from './funding.js';
import { lockReferralParticipants, recordReferralReward } from './referral.js';
import { reserveOrderNumber } from '../order-numbers.js';
import { safeErrorDetails } from '../error-summary.js';
import { requireLocalBuyer } from './messaging-access.js';
import { readOwnlineOrder } from './ordering.js';
import { OwnlineAnalytics } from './analytics.js';
import { paymentOf, track } from './commerce-analytics.js';
import { OwnlinePcProvider } from './pc-provider.js';
import { retailLeaseSql } from './commerce-common.js';

const packSizes = [100, 300, 500] as const;
export type OwnlinePackSize = typeof packSizes[number];
const packKeySchema = z.string().trim().min(1).max(128).regex(/^[\x20-\x7e]+$/);

export function requireOwnlinePackSize(value: number): OwnlinePackSize {
  if (!packSizes.includes(value as OwnlinePackSize)) {
    throw new ApiFailure(400, 'VALIDATION_ERROR', 'Choose a 100, 300 or 500 message pack');
  }
  return value as OwnlinePackSize;
}

function requirePackKey(value: unknown): string {
  const parsed = packKeySchema.safeParse(value);
  if (!parsed.success) throw new ApiFailure(400, 'IDEMPOTENCY_KEY_REQUIRED', 'A 1–128 character Idempotency-Key is required');
  return parsed.data;
}

type QueryClient = Pick<PoolClient, 'query'>;
type SnapshotRow = { state: 'OK' | 'EXHAUSTED' | 'UNKNOWN'; total: number | null; remaining: number | null;
  source: 'mock' | 'pc'; checked_at: Date };

/** Reads the current quota snapshot; a missing number is UNKNOWN rather than a fabricated balance. */
export async function readQuotaSnapshot(client: QueryClient, numberId: string,
  source: 'mock' | 'pc' = 'pc'): Promise<OwnlineQuota> {
  const { rows: [row] } = await client.query<SnapshotRow>(`SELECT state,total,remaining,source,checked_at
    FROM ownline_quota_snapshots WHERE number_id=$1`, [numberId]);
  if (!row) return { state: 'UNKNOWN', total: null, remaining: null, updatedAt: null, source };
  return {
    state: row.state, total: row.total, remaining: row.remaining,
    updatedAt: row.checked_at.toISOString(), source: row.source,
  };
}

/** Keeps ownline_quota_snapshots current from the provider after stock reads, top-ups and delivery retries. */
@Injectable()
export class OwnlineQuotaService {
  constructor(private readonly db: Database, private readonly provider: OwnlinePcProvider, private readonly environment: Environment) {}

  async refresh(client: QueryClient, connectionId: string, numberId: string): Promise<OwnlineQuota> {
    const quota = await this.provider.quota(connectionId, numberId);
    await client.query(`INSERT INTO ownline_quota_snapshots(number_id,state,total,remaining,source,checked_at)
      VALUES($1,$2,$3,$4,$5,COALESCE($6::timestamptz,now()))
      ON CONFLICT(number_id) DO UPDATE SET state=EXCLUDED.state,total=EXCLUDED.total,remaining=EXCLUDED.remaining,
        source=EXCLUDED.source,checked_at=EXCLUDED.checked_at`,
    [numberId, quota.state, quota.total, quota.remaining, quota.source, quota.updatedAt]);
    return quota;
  }

  /** Rotates the least-recently checked OwnLine numbers so offer pages see a current provider snapshot. */
  async refreshActive(limit = 50): Promise<{ refreshed: number; failed: number }> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('Quota batch limit must be 1..200');
    const { rows } = await this.db.query<{ id: string; connection_id: string }>(`SELECT n.id,n.upstream_account_id AS connection_id
      FROM phone_numbers n
      JOIN upstream_accounts a ON a.id=n.upstream_account_id AND a.storefront_id=$2
      LEFT JOIN ownline_quota_snapshots q ON q.number_id=n.id
      GROUP BY n.id,n.upstream_account_id
      ORDER BY min(q.checked_at) NULLS FIRST,n.id LIMIT $1`, [limit, this.environment.siteId]);
    let refreshed = 0, failed = 0;
    for (const row of rows) {
      try {
        await this.db.transaction(client => this.refresh(client, row.connection_id, row.id));
        refreshed++;
      } catch (error) {
        failed++;
        console.error('OwnLine quota refresh failed', { numberId: row.id, ...safeErrorDetails(error) });
      }
    }
    return { refreshed, failed };
  }
}

type PackRow = {
  id: string; order_id: string; lease_id: string; number_id: string; user_id: string; size: OwnlinePackSize;
  status: 'PENDING' | 'APPLIED' | 'FAILED'; provider_ref: string | null;
  point_reservation_id: string | null; order_user_id: string; target_number_id: string | null;
  lease_status: 'ACTIVE' | 'HELD' | 'RELEASED'; lease_user_id: string; lease_number_id: string; lease_current: boolean;
  connection_id: string; source_missing: boolean; resource_status: string;
  auth_kind: 'LOCAL' | 'PINCLODE'; account_status: 'ACTIVE' | 'DISABLED';
};
type LeaseRow = { id: string; user_id: string; number_id: string; status: string; current: boolean;
  phone_number: string; region_id: string; source_missing: boolean; resource_status: string };

function failureReason(value: string | null | undefined): string {
  const reason = (value ?? 'PROVIDER_FAILED').replace(/\d{4,}/g, '####').replace(/\s+/g, ' ').trim().slice(0, 300);
  return reason || 'PROVIDER_FAILED';
}

/**
 * SMS packs (P10). Buying freezes points and records immutable lease/number/user ownership on the PENDING row.
 * Applying rechecks that same lease is still the number's current holder, so an old lease can never top up a
 * number that has since been released or leased to someone else.
 */
@Injectable()
export class OwnlineSmsPacks {
  constructor(private readonly db: Database, private readonly environment: Environment,
    private readonly provider: OwnlinePcProvider, private readonly quota: OwnlineQuotaService,
    @Optional() private readonly analytics?: OwnlineAnalytics) {}

  private requireSite() {
    const siteId = this.environment.siteId;
    if (!isLeaseFamily(siteId)) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return siteId;
  }

  async catalog(): Promise<{ packs: OwnlinePack[] }> {
    this.requireSite();
    const { rows } = await this.db.query<{ size: OwnlinePackSize; points: number }>(
      'SELECT size,points FROM ownline_pack_prices WHERE active ORDER BY size');
    return { packs: rows.map(row => ({ size: row.size, points: row.points })) };
  }

  async purchase(userId: string, leaseId: string, input: { size: number }, rawKey: string | undefined): Promise<OwnlineOrder> {
    const siteId = this.requireSite();
    const size = requireOwnlinePackSize(input.size), key = requirePackKey(rawKey);
    const order = await this.db.transaction(async client => {
      await requireLocalBuyer(client, userId);
      const account = await lockPointAccount(client, userId);
      const payload = { operation: 'SMS_PACK', leaseId, size };
      const { rows: [prior] } = await client.query<{
        id: string; same: boolean; product_type: string; operation_kind: string; sales_storefront_id: string;
      }>(`SELECT id,product_type,operation_kind,sales_storefront_id,request_payload=$3::jsonb AS same
          FROM orders WHERE user_id=$1 AND idempotency_key=$2 AND sales_storefront_id=$4 FOR UPDATE`,
      [userId, key, JSON.stringify(payload), siteId]);
      if (prior) {
        if (prior.product_type !== 'OWNLINE' || prior.operation_kind !== 'SMS_PACK'
          || prior.sales_storefront_id !== siteId || !prior.same) {
          throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was used for a different request');
        }
        return readOwnlineOrder(client, siteId, prior.id, userId);
      }

      const { rows: [lease] } = await client.query<LeaseRow>(`SELECT l.id,l.user_id,l.number_id,l.status,
          (l.hold_until>clock_timestamp() AND ${retailLeaseSql(siteId === 'duplex')}) AS current,
          n.phone_number,n.region_id,n.source_missing,n.resource_status FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
        WHERE l.id=$1 FOR UPDATE OF l`, [leaseId]);
      if (!lease || lease.user_id !== userId) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
      if (!lease.current || (lease.status !== 'ACTIVE' && lease.status !== 'HELD')) {
        throw new ApiFailure(409, 'PACK_UNAVAILABLE', 'This number is no longer under your lease');
      }
      if (lease.source_missing || lease.resource_status !== 'ONLINE') {
        throw new ApiFailure(409, 'NUMBER_UPSTREAM_UNAVAILABLE', 'This number is currently offline or removed from the carrier');
      }
      const { rows: [price] } = await client.query<{ points: number }>(
        'SELECT points FROM ownline_pack_prices WHERE size=$1 AND active', [size]);
      if (!price) throw new ApiFailure(409, 'PACK_UNAVAILABLE', 'This SMS pack is not available');

      const orderId = randomUUID();
      const orderNumber = await reserveOrderNumber(client, siteId, new Date(), LEASE_FAMILY_DEFAULTS[siteId].orderPrefix);
      await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,
          unit_points,total_points,duration_days,idempotency_key,product_snapshot,source_channel,fulfillment_status,
          product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,lease_id,target_number_id,
          number_snapshot,quote_version,amount_minor,currency,request_payload,receiving_mode,window_minutes)
        VALUES($1,$2,$3,$4,NULL,NULL,$5,1,$6,$6,NULL,$7,'{}'::jsonb,'DIRECT','PROCESSING','OWNLINE','SMS_PACK',
          'POINTS',$11,NULL,NULL,$8,$9,NULL,NULL,NULL,$10::jsonb,'HOSTED',NULL)`,
      [orderId, orderNumber, userId, lease.region_id, `SMS pack ${size}`, price.points, key, lease.number_id,
        lease.phone_number, JSON.stringify(payload), siteId]);
      const reservation = await reserveWithBonus(client, account, {
        orderId, points: price.points, description: `SMS pack ${size}`,
      });
      await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, reservation.id]);
      await client.query(`INSERT INTO ownline_sms_packs(order_id,lease_id,number_id,user_id,size,status)
        VALUES($1,$2,$3,$4,$5,'PENDING')`, [orderId, lease.id, lease.number_id, userId, size]);
      return readOwnlineOrder(client, siteId, orderId, userId);
    });
    await this.trackPackBuy(userId, size, order);
    return order;
  }

  private async trackPackBuy(userId: string, size: OwnlinePackSize, order: OwnlineOrder) {
    if (!this.analytics) return;
    try {
      const { rows: [fundingRow] } = await this.db.query<{ cash_points: number; bonus_points: number }>(
        'SELECT cash_points,bonus_points FROM ownline_order_funding WHERE order_id=$1', [order.id]);
      const cash = Math.max(0, fundingRow?.cash_points ?? 0);
      const props: Record<string, unknown> = { size, price: order.points };
      if (fundingRow) {
        props.payment = paymentOf(cash, Math.max(0, fundingRow.bonus_points));
        props.cash_spend = cash;
      }
      await track(this.analytics, 'pack_buy', userId, props, { key: order.id });
    } catch (error) {
      console.error('OwnLine pack analytics failed', { type: error instanceof Error ? error.name : 'unknown' });
    }
  }

  /** Worker retry: PENDING packs stay pending on provider PENDING/throw and settle exactly once on terminal state. */
  async processPending(limit = 20): Promise<{ applied: number; failed: number; pending: number }> {
    this.requireSite();
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Pack batch limit must be 1..100');
    const { rows } = await this.db.query<{ id: string }>(`SELECT id FROM ownline_sms_packs
      WHERE status='PENDING' ORDER BY created_at,id LIMIT $1`, [limit]);
    let applied = 0, failed = 0, pending = 0;
    for (const { id } of rows) {
      try {
        const outcome = await this.processOne(id);
        if (outcome === 'APPLIED') applied++;
        else if (outcome === 'FAILED') failed++;
        else if (outcome === 'PENDING') pending++;
      } catch (error) {
        pending++;
        console.error('OwnLine SMS pack processing failed', { packId: id, ...safeErrorDetails(error) });
      }
    }
    return { applied, failed, pending };
  }

  private async processOne(packId: string): Promise<'APPLIED' | 'FAILED' | 'PENDING' | 'SKIPPED'> {
    return this.db.transaction(async client => {
      // A purchase locks referral users, then the wallet, then its order/lease; take the same order here.
      const { rows: [identity] } = await client.query<{ user_id: string }>(
        "SELECT user_id FROM ownline_sms_packs WHERE id=$1 AND status='PENDING'", [packId]);
      if (!identity) return 'SKIPPED';
      // Same user-row order as a purchase: buyer and, when bound, inviter ascending, then the wallet.
      const inviter = await lockReferralParticipants(client, identity.user_id);
      const account = await lockPointAccount(client, identity.user_id, true);
      const { rows: [pack] } = await client.query<PackRow>(`SELECT p.id,p.order_id,p.lease_id,p.number_id,p.user_id,
          p.size,p.status,p.provider_ref,o.point_reservation_id,o.user_id AS order_user_id,o.target_number_id,
          l.status AS lease_status,l.user_id AS lease_user_id,l.number_id AS lease_number_id,
          (l.hold_until>clock_timestamp() AND ${retailLeaseSql(this.environment.siteId === 'duplex')}) AS lease_current,
          n.upstream_account_id AS connection_id,n.source_missing,n.resource_status,u.auth_kind,u.account_status
        FROM ownline_sms_packs p
        JOIN orders o ON o.id=p.order_id
        JOIN ownline_leases l ON l.id=p.lease_id
        JOIN phone_numbers n ON n.id=p.number_id
        JOIN users u ON u.id=p.user_id
        WHERE p.id=$1 AND p.status='PENDING'
        FOR UPDATE OF p,o,l`, [packId]);
      if (!pack) return 'SKIPPED';

      if (!pack.point_reservation_id) {
        await client.query(`UPDATE ownline_sms_packs SET status='FAILED',failure_reason='RESERVATION_MISSING',updated_at=now()
          WHERE id=$1 AND status='PENDING'`, [pack.id]);
        await client.query("UPDATE orders SET fulfillment_status='FAILED',completed_at=NULL WHERE id=$1", [pack.order_id]);
        return 'FAILED';
      }
      if (pack.order_user_id !== pack.user_id || pack.lease_user_id !== pack.user_id
        || pack.target_number_id !== pack.number_id || pack.lease_number_id !== pack.number_id) {
        await this.fail(client, pack, account, 'OWNERSHIP_MISMATCH');
        return 'FAILED';
      }
      if (!pack.lease_current || !['ACTIVE', 'HELD'].includes(pack.lease_status)) {
        await this.fail(client, pack, account, 'LEASE_NOT_ACTIVE');
        return 'FAILED';
      }
      if (pack.source_missing || pack.resource_status !== 'ONLINE') {
        await this.fail(client, pack, account, 'NUMBER_UPSTREAM_UNAVAILABLE');
        return 'FAILED';
      }
      if (pack.auth_kind !== 'LOCAL' || pack.account_status !== 'ACTIVE' || account.status !== 'ACTIVE') {
        await this.fail(client, pack, account, 'BUYER_INACTIVE');
        return 'FAILED';
      }

      const result = await this.provider.topUp(pack.connection_id, pack.number_id, pack.size,
        `ownline-sms-pack:${pack.id}`);
      if (result.status === 'PENDING') {
        await client.query(`UPDATE ownline_sms_packs SET provider_ref=$2,updated_at=now()
          WHERE id=$1 AND status='PENDING'`, [pack.id, result.providerRef]);
        return 'PENDING';
      }
      if (result.status === 'FAILED') {
        await this.fail(client, pack, account, result.failureReason ?? `PROVIDER_FAILED:${result.providerRef}`);
        return 'FAILED';
      }

      await client.query(`UPDATE ownline_sms_packs SET status='APPLIED',provider_ref=$2,failure_reason=NULL,
          updated_at=now() WHERE id=$1 AND status='PENDING'`, [pack.id, result.providerRef]);
      await settleOrderPoints(client, account, pack.point_reservation_id, 'CAPTURED');
      await client.query("UPDATE orders SET fulfillment_status='COMPLETED',completed_at=now() WHERE id=$1", [pack.order_id]);
      await recordReferralReward(client, this.environment, pack.order_id, inviter);
      await this.quota.refresh(client, pack.connection_id, pack.number_id);
      return 'APPLIED';
    });
  }

  private async fail(client: PoolClient, pack: PackRow, account: PointAccount, reason: string) {
    await client.query(`UPDATE ownline_sms_packs SET status='FAILED',failure_reason=$2,updated_at=now()
      WHERE id=$1 AND status='PENDING'`, [pack.id, failureReason(reason)]);
    await settleOrderPoints(client, account, pack.point_reservation_id!, 'RELEASED');
    await releaseFunding(client, account, pack.order_id);
    await client.query("UPDATE orders SET fulfillment_status='FAILED',completed_at=NULL WHERE id=$1", [pack.order_id]);
  }
}

/** Worker-only quota refresh loop; no API request waits on the provider. */
@Injectable()
export class OwnlineQuotaSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  constructor(private readonly environment: Environment, private readonly quota: OwnlineQuotaService) {}

  onApplicationBootstrap() {
    if (!this.environment.isWorker || !isLeaseFamily(this.environment.siteId)) return;
    this.timer = setInterval(() => this.tick(), 60000);
    this.timer.unref();
    this.tick();
  }

  private tick() {
    if (this.running) return;
    this.running = this.quota.refreshActive(50)
      .then(() => undefined)
      .catch(error => console.error('OwnLine quota sweep failed', safeErrorDetails(error)))
      .finally(() => { this.running = undefined; });
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }
}

/** Worker-only top-up retry loop. Provider PENDING leaves the pack PENDING for the next due cycle. */
@Injectable()
export class OwnlinePackSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  constructor(private readonly environment: Environment, private readonly packs: OwnlineSmsPacks) {}

  onApplicationBootstrap() {
    if (!this.environment.isWorker || !isLeaseFamily(this.environment.siteId)) return;
    this.timer = setInterval(() => this.tick(), 15000);
    this.timer.unref();
    this.tick();
  }

  private tick() {
    if (this.running) return;
    this.running = this.packs.processPending(20)
      .then(() => undefined)
      .catch(error => console.error('OwnLine SMS pack sweep failed', safeErrorDetails(error)))
      .finally(() => { this.running = undefined; });
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }
}
