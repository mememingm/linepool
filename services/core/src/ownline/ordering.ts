import { Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  OwnlineHoldExtendInput, OwnlineOrder, OwnlineOrdersPage, OwnlinePoints, OwnlineRentInput, OwnlineRenewInput,
} from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { lockPointAccount, settleOrderPoints, type PointAccount } from '../points-wallet.js';
import { reserveOrderNumber } from '../order-numbers.js';
import { isLeaseFamily, LEASE_FAMILY_DEFAULTS } from '../lease-family.js';
import { applyCapability, chooseCapability } from '../duplex/capabilities.js';
import {
  alternativeNumbers, availableNumber, availableNumbersSql, decodeCursor, encodeCursor, isCursorTime, isCursorUuid, lockCommerceResources, retailLeaseSql, type SqlClient,
} from './commerce-common.js';
import { bonusOf, reserveWithBonus } from './funding.js';
import { lockReferralParticipants, recordReferralReward } from './referral.js';
import { exceedsMaxTermDays, loadTermPricing, refillPool, termOptions, termPlan, type TermPricing } from './term-pricing.js';
import { OwnlineAnalytics } from './analytics.js';
import { businessFailureCode, paymentOf, track } from './commerce-analytics.js';

type OrderRow = {
  id: string; order_number: string; operation_kind: 'RENT' | 'RENEW' | 'HOLD_EXTEND' | 'SMS_PACK'; fulfillment_status: string;
  number_snapshot: string | null; duration_days: number | null; total_points: number; created_at: Date; cursor_time: string;
  lease_id: string | null; lease_expires_at: Date | null; pack_size: 100 | 300 | 500 | null; failure_reason: string | null;
};

type Plan = { id: string; shop_id: string; days: number; points_price: number; version: number };
type HoldPlan = { id: string; shop_id: string; days: number; points_price: number; version: number };

/** Reads the code from an ApiFailure body without trusting an unchecked shape. */
function failureCode(body: unknown): string | undefined {
  if (!body || typeof body !== 'object' || !('error' in body)) return undefined;
  const error = body.error;
  if (!error || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'string') return undefined;
  return error.code;
}

const orderFields = `o.id,o.order_number,o.operation_kind,o.fulfillment_status,o.number_snapshot,o.duration_days,o.total_points,o.created_at,
  COALESCE((SELECT pack.failure_reason FROM ownline_sms_packs pack WHERE pack.order_id=o.id),
    o.request_payload->>'failureReason') AS failure_reason,
  COALESCE((SELECT period.lease_id FROM ownline_lease_periods period WHERE period.order_id=o.id),
    (SELECT pack.lease_id FROM ownline_sms_packs pack WHERE pack.order_id=o.id),
    (SELECT hold.lease_id FROM ownline_order_hold_plans hold WHERE hold.order_id=o.id),
    (SELECT lease.id FROM ownline_leases lease WHERE lease.initial_order_id=o.id)) AS lease_id,
  COALESCE((SELECT period.ends_at FROM ownline_lease_periods period WHERE period.order_id=o.id),
    (SELECT hold.hold_until FROM ownline_order_hold_plans hold WHERE hold.order_id=o.id),
    (SELECT lease.expires_at FROM ownline_leases lease WHERE lease.initial_order_id=o.id)) AS lease_expires_at,
  (SELECT pack.size FROM ownline_sms_packs pack WHERE pack.order_id=o.id) AS pack_size,
  to_char(o.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
  FROM orders o WHERE o.product_type='OWNLINE' AND o.sales_storefront_id=$1`;

function orderView(row: OrderRow): OwnlineOrder {
  return {
    id: row.id,
    orderNo: row.order_number,
    kind: row.operation_kind,
    status: row.fulfillment_status === 'COMPLETED' ? 'COMPLETED' : row.fulfillment_status === 'FAILED' ? 'FAILED' : 'PENDING',
    number: row.number_snapshot ?? '',
    leaseId: row.lease_id,
    planDays: row.operation_kind === 'SMS_PACK' ? null : row.duration_days,
    packSize: row.pack_size,
    points: row.total_points,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.lease_expires_at?.toISOString() ?? null,
    failureReason: row.fulfillment_status === 'FAILED' ? row.failure_reason : null,
  };
}

/** Cross-slice read for O6 pack responses and the administrator order view. */
export async function readOwnlineOrder(client: SqlClient, siteId: string, orderId: string, userId?: string): Promise<OwnlineOrder> {
  const { rows: [row] } = userId
    ? await client.query<OrderRow>(`SELECT ${orderFields} AND o.id=$2 AND o.user_id=$3`, [siteId, orderId, userId])
    : await client.query<OrderRow>(`SELECT ${orderFields} AND o.id=$2`, [siteId, orderId]);
  if (!row) throw new ApiFailure(404, 'ORDER_NOT_FOUND', 'Order not found');
  return orderView(row);
}

@Injectable()
export class OwnlineOrdering {
  constructor(private readonly db: Database, private readonly environment: Environment,
    @Optional() private readonly analytics?: OwnlineAnalytics) {}
  private orderIdentity() {
    const siteId = this.environment.siteId;
    if (!isLeaseFamily(siteId)) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    return { siteId, orderPrefix: LEASE_FAMILY_DEFAULTS[siteId].orderPrefix };
  }

  private async wallet(client: PoolClient, userId: string): Promise<PointAccount> {
    const { rows: [user] } = await client.query<{ auth_kind: string; account_status: string }>(
      'SELECT auth_kind,account_status FROM users WHERE id=$1', [userId]);
    if (!user || user.auth_kind !== 'LOCAL') {
      throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active local self-service account is required');
    }
    if (this.environment.siteId === 'duplex') {
      const { rowCount } = await client.query(
        `SELECT 1 FROM duplex_team_members WHERE user_id=$1
         UNION ALL
         SELECT 1 FROM duplex_official_team_members WHERE user_id=$1
         LIMIT 1`,
        [userId],
      );
      if (rowCount) {
        throw new ApiFailure(403, 'TEAM_MANAGED_ACCOUNT', 'Team accounts are managed by your workspace owner and cannot purchase numbers');
      }
    }
    return lockPointAccount(client, userId);
  }

  private async replay(client: PoolClient, userId: string, key: string, payload: Record<string, unknown>) {
    const { rows: [prior] } = await client.query<{ id: string; same: boolean; product_type: string; sales_storefront_id: string }>(
      `SELECT id,product_type,sales_storefront_id,request_payload=$3::jsonb AS same FROM orders
        WHERE user_id=$1 AND idempotency_key=$2 AND sales_storefront_id=$4 FOR UPDATE`, [userId, key, JSON.stringify(payload), this.environment.siteId]);
    if (!prior) return null;
    if (prior.product_type !== 'OWNLINE' || prior.sales_storefront_id !== this.environment.siteId || !prior.same) {
      throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used with a different request');
    }
    return prior.id;
  }

  /**
   * New rentals only need a PC resource that is not expired: PC owns renewal of the upstream period (agents renew on
   * PC), so requiring the upstream expiry to cover the whole term left monthly-renewed numbers permanently unsellable.
   * Renewals skip this check.
   */
  private async assertCoverage(client: PoolClient, numberId: string, _days: number, leaseId?: string) {
    if (leaseId) return;
    const { rows: [fit] } = await client.query<{ ok: boolean }>(
      `SELECT (n.resource_expires_at IS NULL OR n.resource_expires_at>now()) AS ok
        FROM phone_numbers n WHERE n.id=$1`, [numberId]);
    if (!fit?.ok) throw new ApiFailure(409, 'PLAN_UNAVAILABLE', 'The number is not available for this plan');
  }

  private async quote(client: PoolClient, shopId: string | null, days: number, version: number): Promise<Plan> {
    const { rows: [plan] } = shopId ? await client.query<Plan>(
      `SELECT p.id,p.shop_id,p.days,p.points_price,p.version FROM ownline_shop_plans p
        JOIN ownline_plan_durations d ON d.days=p.days AND d.enabled
        WHERE p.shop_id=$1 AND p.days=$2 AND p.active FOR SHARE OF p`, [shopId, days]) : { rows: [] as Plan[] };
    if (!plan) throw new ApiFailure(409, 'PLAN_UNAVAILABLE', 'Plan is not available');
    if (plan.version !== version) throw new ApiFailure(409, 'PRICE_CHANGED', 'Plan price changed; request a current quote');
    return plan;
  }

  private async holdQuote(client: PoolClient, shopId: string, days: number, version: number): Promise<HoldPlan> {
    const { rows: [plan] } = await client.query<HoldPlan>(
      `SELECT p.id,p.shop_id,p.days,p.points_price,p.version FROM ownline_shop_hold_plans p
        JOIN ownline_hold_durations d ON d.days=p.days AND d.enabled
        WHERE p.shop_id=$1 AND p.days=$2 AND p.active FOR SHARE OF p`, [shopId, days]);
    if (!plan) throw new ApiFailure(409, 'PLAN_UNAVAILABLE', 'Hold plan is not available');
    if (plan.version !== version) throw new ApiFailure(409, 'PRICE_CHANGED', 'Hold price changed; request a current quote');
    return plan;
  }

  private async insertHoldOrder(client: PoolClient, input: { orderId: string; orderNo: string; userId: string;
    plan: HoldPlan; key: string; numberId: string; phone: string; payload: Record<string, unknown> }) {
    const { plan } = input;
    await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
        duration_days,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,target_number_id,
        number_snapshot,quote_version,request_payload,fulfillment_status,source_channel,receiving_mode,product_snapshot)
      VALUES($1,$2,$3,'us',NULL,NULL,$4,1,$5,$5,$6,$7,'OWNLINE','HOLD_EXTEND','POINTS',current_setting('app.site_id'),NULL,$8,$9,$10,$11::jsonb,
        'PROCESSING','DIRECT','HOSTED',$12::jsonb)`,
    [input.orderId, input.orderNo, input.userId, `${plan.days} 天保号`, plan.points_price, plan.days, input.key,
      input.numberId, input.phone, plan.version, JSON.stringify(input.payload),
      JSON.stringify({ number: input.phone, holdDays: plan.days, quoteVersion: plan.version, shopHoldPlanId: plan.id, shopId: plan.shop_id })]);
  }
  /** Orders keep the shop plan they were priced with (ownline_order_plans); orders.lease_plan_id stays NULL. */
  private async insertOrder(client: PoolClient, input: { orderId: string; orderNo: string; userId: string; kind: 'RENT' | 'RENEW';
    plan: Plan; key: string; numberId: string; phone: string; payload: Record<string, unknown>; surcharge?: number }) {
    const { plan } = input;
    // Duplex capability surcharge (0 on OwnLine) is part of what the buyer pays, not of the shop-plan snapshot.
    const total = plan.points_price + (input.surcharge ?? 0);
    await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
        duration_days,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,target_number_id,
        number_snapshot,quote_version,request_payload,fulfillment_status,source_channel,receiving_mode,product_snapshot)
      VALUES($1,$2,$3,'us',NULL,NULL,$4,1,$5,$5,$6,$7,'OWNLINE',$8,'POINTS',$14,NULL,$9,$10,$11,$12::jsonb,
        'PROCESSING','DIRECT','HOSTED',$13::jsonb)`,
    [input.orderId, input.orderNo, input.userId, `${plan.days} 天`, total, plan.days, input.key, input.kind,
      input.numberId, input.phone, plan.version, JSON.stringify(input.payload),
      JSON.stringify({ number: input.phone, planDays: plan.days, quoteVersion: plan.version, shopPlanId: plan.id, shopId: plan.shop_id }), this.environment.siteId]);
    await client.query(`INSERT INTO ownline_order_plans(order_id,shop_id,shop_plan_id,plan_version,days,points_price)
      VALUES($1,$2,$3,$4,$5,$6)`, [input.orderId, plan.shop_id, plan.id, plan.version, plan.days, plan.points_price]);
  }

  private async reserve(client: PoolClient, account: PointAccount, orderId: string, points: number, description: string) {
    if (account.available_points < points) throw new ApiFailure(409, 'INSUFFICIENT_POINTS', 'Not enough points for this purchase');
    try {
      const reservation = await reserveWithBonus(client, account, { orderId, points, description });
      await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, reservation.id]);
      return reservation;
    } catch (error) {
      if (error instanceof ApiFailure && error.getStatus() === 409 && failureCode(error.getResponse()) === 'POINT_BALANCE_LIMIT') {
        throw new ApiFailure(409, 'INSUFFICIENT_POINTS', 'Not enough points for this purchase');
      }
      throw error;
    }
  }

  /** `shopId` is the selling shop of the request host; the held number must still be listed by it. */
  async rent(userId: string, shopId: string | null, input: OwnlineRentInput, key: string): Promise<OwnlineOrder> {
    try {
      const order = await this.rentOrder(userId, shopId, input, key);
      await this.trackRentSuccess(userId, order);
      return order;
    } catch (error) {
      await track(this.analytics, 'rent_fail', userId, { success: false, reason: businessFailureCode(error) });
      throw error;
    }
  }

  private async rentOrder(userId: string, shopId: string | null, input: OwnlineRentInput, key: string): Promise<OwnlineOrder> {
    const { siteId, orderPrefix } = this.orderIdentity();
    return this.db.transaction(async client => {
      const inviter = await lockReferralParticipants(client, userId);
      const account = await this.wallet(client, userId);
      const payload = { kind: 'RENT', holdId: input.holdId, planDays: input.planDays, quoteVersion: input.quoteVersion,
        capability: input.capability, capabilitySurcharge: input.capabilitySurcharge };
      const replay = await this.replay(client, userId, key, payload);
      if (replay) return readOwnlineOrder(client, siteId, replay, userId);
      const { rows: [hold] } = await client.query<{ id: string; number_id: string; expires_at: Date }>(
        'SELECT id,number_id,expires_at FROM ownline_number_locks WHERE id=$1 AND user_id=$2 FOR UPDATE', [input.holdId, userId]);
      if (!hold) throw new ApiFailure(404, 'HOLD_NOT_FOUND', 'Number hold was not found');
      if (hold.expires_at <= new Date()) throw new ApiFailure(409, 'HOLD_EXPIRED', 'The number hold has expired');
      await lockCommerceResources(client, userId, hold.number_id);
      const number = await availableNumber(client, shopId, hold.number_id, siteId === 'duplex', userId);
      if (!number) {
        const { rows: [raw] } = await client.query<{ phone_number: string }>('SELECT phone_number FROM phone_numbers WHERE id=$1', [hold.number_id]);
        throw new ApiFailure(409, 'NUMBER_TAKEN', 'Number is no longer available',
          { alternatives: raw ? await alternativeNumbers(client, shopId, raw.phone_number.slice(2, 5), siteId === 'duplex') : [] });
      }
      const pricing = await loadTermPricing(client, shopId);
      if (pricing && !exceedsMaxTermDays(number.resource_expires_at)) {
        return this.rentTerm(client, { account, userId, key, payload, hold, number, pricing, input, inviter });
      }
      const plan = await this.quote(client, shopId, input.planDays, input.quoteVersion);
      const capability = await chooseCapability(client, siteId, plan.shop_id, input, plan.days, number.id);
      await this.assertCoverage(client, number.id, plan.days);
      const orderNo = await reserveOrderNumber(client, siteId, new Date(), orderPrefix);
      const orderId = randomUUID();
      await this.insertOrder(client, { orderId, orderNo, userId, kind: 'RENT', plan, key, numberId: number.id, phone: number.phone_number, payload,
        surcharge: capability.surcharge });
      const reservation = await this.reserve(client, account, orderId, plan.points_price + capability.surcharge, `OwnLine rent ${number.phone_number}`);
      // A paid period starts at the clock read after the number lock, never at transaction begin: an SMS that
      // arrived while this transaction ran must fall inside the new period, not become a permanent NO_LEASE.
      const { rows: [lease] } = await client.query<{ id: string; started_at: string }>(
        `WITH instant AS (SELECT clock_timestamp() AS at)
         INSERT INTO ownline_leases(user_id,number_id,shop_id,initial_order_id,status,started_at,expires_at,hold_until)
         SELECT $1,$2,$3,$4,'ACTIVE',instant.at,instant.at+$5::int*interval '24 hours',
           instant.at+($5::int+$6::int)*interval '24 hours' FROM instant
         RETURNING id,started_at::text AS started_at`,
        [userId, number.id, plan.shop_id, orderId, plan.days, this.environment.values.OWNLINE_HOLD_DAYS]);
      await client.query(`INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,order_id,days,starts_at,ends_at)
        VALUES($1,$2,$3,$4,$5,$6::timestamptz,$6::timestamptz+$5::int*interval '24 hours')`,
      [lease!.id, number.id, userId, orderId, plan.days, lease!.started_at]);
      await applyCapability(client, siteId, orderId, lease!.id, capability, plan.days);
      await settleOrderPoints(client, account, reservation.id, 'CAPTURED');
      await client.query('DELETE FROM ownline_number_locks WHERE id=$1 AND user_id=$2', [hold.id, userId]);
      await client.query("UPDATE orders SET fulfillment_status='COMPLETED',completed_at=now() WHERE id=$1", [orderId]);
      await recordReferralReward(client, this.environment, orderId, inviter);
      if (pricing) {
        const { rows: [sellable] } = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM (${availableNumbersSql(this.environment.siteId === 'duplex')}) available`, [pricing.shopId]);
        await refillPool(client, pricing, sellable?.count ?? 0, this.environment.siteId === 'duplex');
      }
      return readOwnlineOrder(client, siteId, orderId, userId);
    });
  }

  /**
   * PC-aligned rental (migration 069): the first period is the number's remaining whole PC days, optionally plus one
   * regular plan. `planDays` echoes the chosen option's total; a day boundary or price change since the quote returns
   * PRICE_CHANGED so the buyer re-quotes. One lease period covers the whole purchase.
   */
  private async rentTerm(client: PoolClient, input: { account: PointAccount; userId: string; key: string; payload: Record<string, unknown>;
    hold: { id: string }; number: { id: string; phone_number: string; resource_expires_at: Date | null };
    pricing: TermPricing; input: OwnlineRentInput; inviter: string | null }): Promise<OwnlineOrder> {
    const { account, userId, key, payload, number, pricing, inviter } = input;
    const options = await termOptions(client, pricing, number.resource_expires_at);
    const option = options.find(item => item.days === input.input.planDays);
    if (!option || option.quoteVersion !== input.input.quoteVersion) {
      throw new ApiFailure(409, options.length ? 'PRICE_CHANGED' : 'PLAN_UNAVAILABLE', 'Request a current quote');
    }
    const firstDays = option.firstDays!;
    const addDays = option.addDays ?? 0;
    const plan = addDays ? await termPlan(client, pricing.shopId, addDays) : null;
    if (addDays && !plan) throw new ApiFailure(409, 'PRICE_CHANGED', 'Request a current quote');
    const addPoints = plan?.points_price ?? 0;
    const capability = await chooseCapability(client, this.environment.siteId, pricing.shopId, input.input, option.days, number.id);
    const total = option.points + capability.surcharge;
    const orderNo = await reserveOrderNumber(client, this.orderIdentity().siteId, new Date(), this.orderIdentity().orderPrefix);
    const orderId = randomUUID();
    await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
        duration_days,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,target_number_id,
        number_snapshot,quote_version,request_payload,fulfillment_status,source_channel,receiving_mode,product_snapshot)
      VALUES($1,$2,$3,'us',NULL,NULL,$4,1,$5,$5,$6,$7,'OWNLINE','RENT','POINTS',current_setting('app.site_id'),NULL,$8,$9,$10,$11::jsonb,
        'PROCESSING','DIRECT','HOSTED',$12::jsonb)`,
    [orderId, orderNo, userId, addDays ? `${firstDays}+${addDays} 天` : `${firstDays} 天`, total, option.days, key,
      number.id, number.phone_number, option.quoteVersion, JSON.stringify(payload),
      JSON.stringify({ number: number.phone_number, planDays: option.days, firstDays, addDays, quoteVersion: option.quoteVersion,
        termPricingVersion: pricing.version, shopPlanId: plan?.id ?? null, shopId: pricing.shopId,
        pcExpiresAt: number.resource_expires_at?.toISOString() ?? null })]);
    if (plan) {
      await client.query(`INSERT INTO ownline_order_plans(order_id,shop_id,shop_plan_id,plan_version,days,points_price)
        VALUES($1,$2,$3,$4,$5,$6)`, [orderId, plan.shop_id, plan.id, plan.version, plan.days, plan.points_price]);
    }
    const reservation = await this.reserve(client, account, orderId, total, `OwnLine rent ${number.phone_number}`);
    const { rows: [lease] } = await client.query<{ id: string; started_at: string }>(
      `WITH instant AS (SELECT clock_timestamp() AS at)
       INSERT INTO ownline_leases(user_id,number_id,shop_id,initial_order_id,status,started_at,expires_at,hold_until)
       SELECT $1,$2,$3,$4,'ACTIVE',instant.at,instant.at+$5::int*interval '24 hours',
         instant.at+($5::int+$6::int)*interval '24 hours' FROM instant
       WHERE instant.at+$7::int*interval '24 hours' <= $8::timestamptz
       RETURNING id,started_at::text AS started_at`,
      [userId, number.id, pricing.shopId, orderId, option.days, this.environment.values.OWNLINE_HOLD_DAYS,
        firstDays, number.resource_expires_at]);
    // The captured start crossed the quoted day boundary: the first period would outlive the PC period it sells.
    if (!lease) throw new ApiFailure(409, 'PRICE_CHANGED', 'Request a current quote');
    await client.query(`INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,order_id,days,starts_at,ends_at)
      VALUES($1,$2,$3,$4,$5,$6::timestamptz,$6::timestamptz+$5::int*interval '24 hours')`,
    [lease.id, number.id, userId, orderId, option.days, lease.started_at]);
    await client.query(`INSERT INTO ownline_order_terms(order_id,shop_id,lease_id,first_days,first_points,add_days,add_points,pricing_version,pc_expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [orderId, pricing.shopId, lease.id, firstDays, option.points - addPoints, addDays, addPoints, pricing.version, number.resource_expires_at]);
    await applyCapability(client, this.environment.siteId, orderId, lease.id, capability, option.days);
    await settleOrderPoints(client, account, reservation.id, 'CAPTURED');
    await client.query('DELETE FROM ownline_number_locks WHERE id=$1 AND user_id=$2', [input.hold.id, userId]);
    await client.query("UPDATE orders SET fulfillment_status='COMPLETED',completed_at=now() WHERE id=$1", [orderId]);
    await recordReferralReward(client, this.environment, orderId, inviter);
    // The sold number leaves the pool; list a replacement in the same transaction.
    const { rows: [sellable] } = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM (${availableNumbersSql(this.environment.siteId === 'duplex')}) available`, [pricing.shopId]);
    await refillPool(client, pricing, sellable?.count ?? 0, this.environment.siteId === 'duplex');
    return readOwnlineOrder(client, this.environment.siteId, orderId, userId);
  }

  async renew(userId: string, leaseId: string, input: OwnlineRenewInput, key: string): Promise<OwnlineOrder> {
    const order = await this.renewOrder(userId, leaseId, input, key);
    await this.trackRenewSuccess(userId, order);
    return order;
  }

  private async renewOrder(userId: string, leaseId: string, input: OwnlineRenewInput, key: string): Promise<OwnlineOrder> {
    const { siteId, orderPrefix } = this.orderIdentity();
    return this.db.transaction(async client => {
      const inviter = await lockReferralParticipants(client, userId);
      const account = await this.wallet(client, userId);
      const payload = { kind: 'RENEW', leaseId, planDays: input.planDays, quoteVersion: input.quoteVersion,
        capability: input.capability, capabilitySurcharge: input.capabilitySurcharge };
      const replay = await this.replay(client, userId, key, payload);
      if (replay) return readOwnlineOrder(client, siteId, replay, userId);
      const { rows: [existing] } = await client.query<{ id: string; number_id: string; phone_number: string; expires_at: Date; hold_until: Date; status: string; shop_id: string }>(
        `SELECT lease.id,lease.number_id,n.phone_number,lease.expires_at,lease.hold_until,lease.status,lease.shop_id
          FROM ownline_leases lease JOIN phone_numbers n ON n.id=lease.number_id WHERE lease.id=$1 AND lease.user_id=$2`, [leaseId, userId]);
      if (!existing) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
      await lockCommerceResources(client, userId, existing.number_id);
      const { rows: [lease] } = await client.query<{ id: string; number_id: string; phone_number: string; expires_at: Date; hold_until: Date; status: string;
        source_missing: boolean; resource_status: string; retail: boolean }>(
        `SELECT lease.id,lease.number_id,n.phone_number,lease.expires_at,lease.hold_until,lease.status,n.source_missing,n.resource_status,${retailLeaseSql(siteId === 'duplex', 'lease')} AS retail
          FROM ownline_leases lease JOIN phone_numbers n ON n.id=lease.number_id
          WHERE lease.id=$1 AND lease.user_id=$2 FOR UPDATE OF lease`, [leaseId, userId]);
      if (!lease) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
      if (!lease.retail) {
        throw new ApiFailure(409, 'LEASE_NOT_RENEWABLE', 'Only retail numbers can be renewed via retail points');
      }
      if (lease.number_id !== existing.number_id) throw new ApiFailure(409, 'LEASE_NOT_RENEWABLE', 'Lease no longer holds this number');
      if (lease.status === 'RELEASED' || lease.hold_until <= new Date()) {
        throw new ApiFailure(409, 'LEASE_NOT_RENEWABLE', 'The hold period has ended');
      }
      if (lease.source_missing || lease.resource_status !== 'ONLINE') {
        throw new ApiFailure(409, 'NUMBER_UPSTREAM_UNAVAILABLE', 'This number is currently offline or removed from the carrier and cannot be renewed');
      }
      // Renewals keep the shop that sold the lease and use its current price.
      const plan = await this.quote(client, existing.shop_id, input.planDays, input.quoteVersion);
      const capability = await chooseCapability(client, siteId, existing.shop_id, input, plan.days, lease.number_id);
      await this.assertCoverage(client, lease.number_id, plan.days, lease.id);
      const orderId = randomUUID();
      const orderNo = await reserveOrderNumber(client, siteId, new Date(), orderPrefix);
      await this.insertOrder(client, { orderId, orderNo, userId, kind: 'RENEW', plan, key, numberId: lease.number_id, phone: lease.phone_number, payload,
        surcharge: capability.surcharge });
      const reservation = await this.reserve(client, account, orderId, plan.points_price + capability.surcharge, `OwnLine renewal ${lease.phone_number}`);
      // One clock read after the locks becomes the paid start when the lease already expired; an unexpired lease
      // keeps its stored expiry. The period computes the anchor once and returns it for the lease update.
      const { rows: [instant] } = await client.query<{ at: string }>('SELECT clock_timestamp()::text AS at');
      const { rows: [period] } = await client.query<{ starts_at: string }>(
        `INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,order_id,days,starts_at,ends_at)
          SELECT lease.id,lease.number_id,lease.user_id,$3::uuid,$4::int,
            GREATEST(lease.expires_at,$5::timestamptz),
            GREATEST(lease.expires_at,$5::timestamptz)+$4::int*interval '24 hours'
          FROM ownline_leases lease WHERE lease.id=$1 AND lease.user_id=$2
          RETURNING starts_at::text AS starts_at`,
        [lease.id, userId, orderId, plan.days, instant!.at]);
      await client.query(`UPDATE ownline_leases SET expires_at=$2::timestamptz+$3::int*interval '24 hours',
        hold_until=GREATEST(hold_until,$2::timestamptz+($3::int+$4::int)*interval '24 hours'),status='ACTIVE',updated_at=now() WHERE id=$1`,
      [lease.id, period!.starts_at, plan.days, this.environment.values.OWNLINE_HOLD_DAYS]);
      await applyCapability(client, siteId, orderId, lease.id, capability, plan.days);
      await settleOrderPoints(client, account, reservation.id, 'CAPTURED');
      await client.query("UPDATE orders SET fulfillment_status='COMPLETED',completed_at=now() WHERE id=$1", [orderId]);
      await recordReferralReward(client, this.environment, orderId, inviter);
      return readOwnlineOrder(client, siteId, orderId, userId);
    });
  }

  /**
   * Post-commit props for rent_success. `is_first` is judged from completed paid rentals only (a trial order is not a
   * purchase), and payment/cash_spend come from the immutable order funding split.
   */
  private async trackRentSuccess(userId: string, order: OwnlineOrder) {
    if (!this.analytics) return;
    try {
      const [funding, prior] = await Promise.all([
        this.db.query<{ cash_points: number; bonus_points: number }>(
          'SELECT cash_points,bonus_points FROM ownline_order_funding WHERE order_id=$1', [order.id]),
        this.db.query<{ prior: boolean }>(`SELECT EXISTS(SELECT 1 FROM orders WHERE user_id=$1 AND product_type='OWNLINE'
          AND sales_storefront_id=current_setting('app.site_id') AND operation_kind='RENT' AND fulfillment_status='COMPLETED'
          AND COALESCE(request_payload->>'kind','')<>'TRIAL' AND id<>$2) AS prior`, [userId, order.id]),
      ]);
      const fundingRow = funding.rows[0];
      const cash = Math.max(0, fundingRow?.cash_points ?? 0);
      const props: Record<string, unknown> = {
        success: true, days: order.planDays ?? 0, price: order.points, is_first: prior.rows[0]?.prior !== true,
      };
      if (fundingRow) {
        props.payment = paymentOf(cash, Math.max(0, fundingRow.bonus_points));
        props.cash_spend = cash;
      }
      await track(this.analytics, 'rent_success', userId, props, { key: order.id });
    } catch (error) {
      console.error('OwnLine rent analytics failed', { type: error instanceof Error ? error.name : 'unknown' });
    }
  }

  /** Renewal success: days bought, price, the funding split, and how early (period start minus order time) it was. */
  private async trackRenewSuccess(userId: string, order: OwnlineOrder) {
    if (!this.analytics) return;
    try {
      const [funding, period] = await Promise.all([
        this.db.query<{ cash_points: number; bonus_points: number }>(
          'SELECT cash_points,bonus_points FROM ownline_order_funding WHERE order_id=$1', [order.id]),
        this.db.query<{ before: number }>(`SELECT (EXTRACT(EPOCH FROM (p.starts_at-o.created_at))/86400)::float8 AS before
          FROM ownline_lease_periods p JOIN orders o ON o.id=p.order_id WHERE p.order_id=$1`, [order.id]),
      ]);
      const fundingRow = funding.rows[0];
      const cash = Math.max(0, fundingRow?.cash_points ?? 0);
      const before = Math.max(0, period.rows[0]?.before ?? 0);
      const props: Record<string, unknown> = {
        success: true, days: order.planDays ?? 0, price: order.points, before_expiry_days: Math.round(before * 10) / 10,
      };
      if (fundingRow) {
        props.payment = paymentOf(cash, Math.max(0, fundingRow.bonus_points));
        props.cash_spend = cash;
      }
      await track(this.analytics, 'renew', userId, props, { key: order.id });
    } catch (error) {
      console.error('OwnLine renew analytics failed', { type: error instanceof Error ? error.name : 'unknown' });
    }
  }

  async extendHold(userId: string, leaseId: string, input: OwnlineHoldExtendInput, key: string): Promise<OwnlineOrder> {
    return this.db.transaction(async client => {
      const inviter = await lockReferralParticipants(client, userId);
      const account = await this.wallet(client, userId);
      const payload = { kind: 'HOLD_EXTEND', leaseId, planDays: input.planDays, quoteVersion: input.quoteVersion };
      const replay = await this.replay(client, userId, key, payload);
      if (replay) return readOwnlineOrder(client, this.environment.siteId, replay, userId);
      const { rows: [existing] } = await client.query<{ id: string; number_id: string; phone_number: string; shop_id: string }>(
        `SELECT lease.id,lease.number_id,n.phone_number,lease.shop_id FROM ownline_leases lease
          JOIN phone_numbers n ON n.id=lease.number_id WHERE lease.id=$1 AND lease.user_id=$2`, [leaseId, userId]);
      if (!existing) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
      await lockCommerceResources(client, userId, existing.number_id);
      const { rows: [lease] } = await client.query<{ id: string; number_id: string; phone_number: string; expires_at: Date;
        hold_until: Date; status: string; shop_id: string; source_missing: boolean; resource_status: string; retail: boolean }>(
        `SELECT lease.id,lease.number_id,n.phone_number,lease.expires_at,lease.hold_until,lease.status,lease.shop_id,n.source_missing,n.resource_status,${retailLeaseSql(this.environment.siteId === 'duplex', 'lease')} AS retail
          FROM ownline_leases lease JOIN phone_numbers n ON n.id=lease.number_id
          WHERE lease.id=$1 AND lease.user_id=$2 FOR UPDATE OF lease`, [leaseId, userId]);
      if (!lease) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
      if (!lease.retail) {
        throw new ApiFailure(409, 'LEASE_NOT_HOLDABLE', 'Only retail numbers can extend a retail hold');
      }
      if (lease.number_id !== existing.number_id || lease.shop_id !== existing.shop_id) {
        throw new ApiFailure(409, 'LEASE_NOT_HOLDABLE', 'Lease no longer holds this number');
      }
      if (!['ACTIVE', 'HELD'].includes(lease.status) || lease.hold_until <= new Date()) {
        throw new ApiFailure(409, 'LEASE_NOT_HOLDABLE', 'The active or hold period has ended');
      }
      if (lease.source_missing || lease.resource_status !== 'ONLINE') {
        throw new ApiFailure(409, 'NUMBER_UPSTREAM_UNAVAILABLE', 'This number is currently offline or removed from the carrier and cannot be extended');
      }
      const plan = await this.holdQuote(client, lease.shop_id, input.planDays, input.quoteVersion);
      const { rows: [extension] } = await client.query<{ within_limit: boolean }>(
        `SELECT hold_until+$2::int*interval '24 hours'<=expires_at+$3::int*interval '24 hours' AS within_limit
          FROM ownline_leases WHERE id=$1`, [lease.id, plan.days, this.environment.values.OWNLINE_HOLD_MAX_DAYS]);
      if (!extension?.within_limit) throw new ApiFailure(409, 'HOLD_LIMIT_EXCEEDED', 'The maximum hold period would be exceeded');
      const orderId = randomUUID();
      const orderNo = await reserveOrderNumber(client, this.orderIdentity().siteId, new Date(), this.orderIdentity().orderPrefix);
      await this.insertHoldOrder(client, { orderId, orderNo, userId, plan, key, numberId: lease.number_id,
        phone: lease.phone_number, payload });
      const ending = lease.phone_number.slice(-4);
      const reservation = await this.reserve(client, account, orderId, plan.points_price,
        `Number hold extension ${plan.days} days for ending ${ending}`);
      const updated = await client.query(
        `UPDATE ownline_leases SET hold_until=hold_until+$2::int*interval '24 hours',updated_at=now()
          WHERE id=$1`, [lease.id, plan.days]);
      if (updated.rowCount !== 1) throw new ApiFailure(409, 'LEASE_NOT_HOLDABLE', 'Lease is no longer available for hold extension');
      await client.query(`INSERT INTO ownline_order_hold_plans(order_id,shop_id,shop_hold_plan_id,lease_id,plan_version,days,points_price,hold_until)
        SELECT $1,$2,$3,$4,$5,$6,$7,hold_until FROM ownline_leases WHERE id=$4`,
      [orderId, plan.shop_id, plan.id, lease.id, plan.version, plan.days, plan.points_price]);
      await settleOrderPoints(client, account, reservation.id, 'CAPTURED');
      await client.query("UPDATE orders SET fulfillment_status='COMPLETED',completed_at=now() WHERE id=$1", [orderId]);
      await recordReferralReward(client, this.environment, orderId, inviter);
      return readOwnlineOrder(client, this.environment.siteId, orderId, userId);
    });
  }

  async list(userId: string, input: { cursor?: string; limit: number }): Promise<OwnlineOrdersPage> {
    const cursor = decodeCursor(input.cursor);
    if (cursor && (!isCursorTime(cursor.createdAt) || !isCursorUuid(cursor.id))) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    }
    const { rows } = await this.db.query<OrderRow>(`SELECT ${orderFields}
      AND o.user_id=$2 AND ($3::timestamptz IS NULL OR (o.created_at,o.id)<($3::timestamptz,$4::uuid))
      ORDER BY o.created_at DESC,o.id DESC LIMIT $5`,
    [this.environment.siteId, userId, cursor?.createdAt ?? null, cursor?.id ?? null, input.limit + 1]);
    const hasMore = rows.length > input.limit;
    const pageRows = hasMore ? rows.slice(0, input.limit) : rows;
    const last = pageRows.at(-1);
    return { items: pageRows.map(orderView), nextCursor: hasMore && last ? encodeCursor({ createdAt: last.cursor_time, id: last.id }) : null };
  }

  detail(userId: string, orderId: string) { return readOwnlineOrder(this.db, this.environment.siteId, orderId, userId); }

  async points(userId: string, input: { cursor?: string; limit: number; kind?: string; tz?: string }): Promise<OwnlinePoints> {
    const cursor = decodeCursor(input.cursor);
    if (cursor && (cursor.seq === undefined || !/^\d{1,18}$/.test(cursor.seq))) throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    return this.db.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { rows: [account] } = await client.query<{ id: string; available_points: number }>(
        'SELECT id,available_points FROM point_accounts WHERE user_id=$1', [userId]);
      if (!account) throw new ApiFailure(401, 'UNAUTHENTICATED', 'Login is required');
      const bonus = await bonusOf(client, account.id);
      const kindSql = `CASE
        WHEN ledger.type='RECHARGE' THEN 'RECHARGE'
        WHEN ledger.type='ADJUSTMENT' AND ledger.business_id LIKE 'ownline-referral:%' THEN 'REFERRAL'
        WHEN ledger.type='COMPENSATION' OR ledger.type='SEED_CREDIT' THEN 'GRANT'
        WHEN ledger.type='ORDER_RELEASE' OR ledger.type='ORDER_REFUND' THEN 'REFUND'
        WHEN ledger.type='ORDER_RESERVE' OR ledger.type='ORDER_DEBIT' THEN 'SPEND'
        WHEN ledger.type='ADJUSTMENT' AND ledger.delta>0 THEN 'GRANT'
        ELSE 'OTHER' END`;
      const { rows } = await client.query<{
        id: string; kind: 'GRANT' | 'RECHARGE' | 'SPEND' | 'REFUND' | 'REFERRAL' | 'OTHER'; delta: number;
        balance_after: number; description: string; sequence: string; type: string;
        order_number: string | null; created_at: Date;
      }>(`SELECT ledger.id,${kindSql} AS kind,ledger.delta,ledger.balance_after,ledger.description,
          ledger.sequence,ledger.type,ledger.created_at,o.order_number
        FROM point_ledger ledger LEFT JOIN orders o ON o.id=ledger.reference_id AND o.product_type='OWNLINE'
        WHERE ledger.account_id=$1 AND ledger.type<>'ORDER_CAPTURE'
          AND ($2::bigint IS NULL OR ledger.sequence<$2::bigint)
          AND ($3::text IS NULL OR ${kindSql}=$3)
        ORDER BY ledger.sequence DESC LIMIT $4`, [account.id, cursor?.seq ?? null, input.kind ?? null, input.limit + 1]);
      const hasMore = rows.length > input.limit;
      const pageRows = hasMore ? rows.slice(0, input.limit) : rows;
      const last = pageRows.at(-1);
      let summary: OwnlinePoints['summary'];
      if (input.tz && !cursor) {
        // The buyer's browser zone is used only when PostgreSQL knows it (see the PC messages trend).
        const known = (await client.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [input.tz])).rowCount;
        const zone = known ? input.tz : this.environment.values.OWNLINE_TIME_ZONE;
        // A reservation is not a purchase until captured: failed packs/hosting release it. Refunds are neither income nor spend.
        const { rows: [totals] } = await client.query<{ received: number; spent: number }>(`SELECT
            COALESCE(sum(delta) FILTER (WHERE delta>0 AND type NOT IN ('ORDER_RELEASE','ORDER_REFUND')),0)::int AS received,
            COALESCE(sum(
              CASE
                WHEN type='ORDER_CAPTURE' THEN -frozen_delta
                WHEN delta<0 AND type<>'ORDER_RESERVE' THEN -delta
                ELSE 0
              END
            ),0)::int AS spent
          FROM point_ledger WHERE account_id=$1`, [account.id]);
        const { rows: daily } = await client.query<{ day: string; points: number }>(`WITH days AS (
            SELECT generate_series((now() AT TIME ZONE $1)::date-29,(now() AT TIME ZONE $1)::date,interval '1 day')::date AS day)
          SELECT to_char(days.day,'YYYY-MM-DD') AS day,COALESCE(sum(
            CASE
              WHEN ledger.type='ORDER_CAPTURE' THEN -ledger.frozen_delta
              WHEN ledger.delta<0 AND ledger.type<>'ORDER_RESERVE' THEN -ledger.delta
              ELSE 0
            END
          ),0)::int AS points
          FROM days LEFT JOIN point_ledger ledger ON ledger.account_id=$2
            AND (ledger.type='ORDER_CAPTURE' OR (ledger.delta<0 AND ledger.type<>'ORDER_RESERVE'))
            AND (ledger.created_at AT TIME ZONE $1)::date=days.day
          GROUP BY days.day ORDER BY days.day`, [zone, account.id]);
        summary = { received: totals?.received ?? 0, spent: totals?.spent ?? 0, dailySpent: daily };
      }
      return {
        balance: account.available_points,
        bonus,
        items: pageRows.map(row => ({
          id: row.id, kind: row.kind, points: row.delta, balanceAfter: row.balance_after,
          description: row.type === 'RECHARGE' ? '余额充值' : row.description, orderNo: row.order_number, createdAt: row.created_at.toISOString(),
        })),
        nextCursor: hasMore && last ? encodeCursor({ seq: last.sequence }) : null,
        ...(summary ? { summary } : {}),
      };
    });
  }
}
