import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { ownlineAdminShopFilterSchema, ownlineSmsService } from '@westripa/contracts/ownline';
import type {
  OwnlineAdminOtpPlatformInput, OwnlineAdminShopKind, OwnlineOtpLink, OwnlineOtpOrder, OwnlineOtpOrderInput, OwnlineOtpPlatform, OwnlineOtpStatus,
} from '@westripa/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { safeErrorDetails } from '../error-summary.js';
import { lockPointAccount, settleOrderPoints, type PointAccount } from '../points-wallet.js';
import { reserveOrderNumber } from '../order-numbers.js';
import { decodeCursor, encodeCursor, herosmsReservedSql, isCursorTime, isCursorUuid, lockOwnlineNumber, type SqlClient } from './commerce-common.js';
import { releaseFunding, reserveWithBonus } from './funding.js';

/**
 * One-time codes (migration 079, user decisions 2026-11-27): one number is sold separately per platform. A purchase
 * reserves the price and starts a 15-minute window on a number nobody else holds for that platform. A code from that
 * platform inside the window (by PinClode's receive time) completes the order; no code releases the money and frees the
 * number × platform for sale again. Numbers in the whole-number lease pool (listed, leased, locked) are never used.
 */
export const OTP_WINDOW_MINUTES = 15;
/** After the window, wait this long for late-synced SMS before releasing the money (the delivery sweep runs every minute). */
const SETTLE_GRACE_MINUTES = 3;
/** The pickup link stays readable this long after the code arrived (or the window ended). */
const LINK_TTL_HOURS = 1;
/** A number must have at least this many SMS left on its carrier quota; unknown quota is accepted. */
const MIN_QUOTA = 3;

// These services can be recognized in the inbox. A brand mentioned elsewhere in the SMS does not make it a saleable code.
const INBOX_ONLY_SERVICES: Record<string, true> = {
  Affirm: true, 'Bank of America': true, Binance: true, 'Cash App': true, Chase: true, Chime: true, Citi: true,
  Coinbase: true, GO2bank: true, OnePay: true, PayPal: true, Shop: true, Stripe: true, 'U.S. Bank': true,
  Varo: true, Venmo: true, 'Wells Fargo': true, Zelle: true,
};

type PlatformRow = { id: string; name: string; points_price: number; enabled: boolean; sort_order: number; version: number;
  keywords: string[]; senders: string[]; updated_at: Date };
type OrderRow = { order_id: string; order_number: string; platform_id: string; platform_name: string; number: string;
  total_points: number; status: OwnlineOtpStatus; starts_at: Date; expires_at: Date; code: string | null;
  code_received_at: Date | null; link_token: string; created_at: Date; cursor_time: string };

/**
 * SQL relation of numbers that can be sold for platform `$1`: the official shop's connection, online, unexpired for at
 * least an hour, outside the whole-number pool (not listed, leased, locked or pending release), quota not exhausted,
 * not reserved for HeroSMS (083), and not already waiting for or sold to that platform.
 */
export function otpPoolSql(platformRef = '$1') {
  return `SELECT n.id,n.phone_number FROM phone_numbers n
    JOIN upstream_accounts a ON a.id=n.upstream_account_id
    JOIN shops s ON s.connection_id=a.id AND s.site_id='ownline' AND s.kind='OFFICIAL' AND s.status='ACTIVE'
    WHERE n.region_id='us' AND n.resource_status='ONLINE' AND NOT n.source_missing AND NOT n.manual_hold AND n.sale_enabled
      AND a.storefront_id='ownline' AND a.owner_kind='AGENT' AND NOT a.historical_only
      AND a.provider IN ('pingcode','pingcode-mock') AND a.status='ACTIVE' AND a.auth_status='ACTIVE'
      AND (n.resource_expires_at IS NULL OR n.resource_expires_at>now()+interval '1 hour')
      AND NOT EXISTS (SELECT 1 FROM ownline_number_listings li WHERE li.number_id=n.id AND li.listed)
      AND NOT EXISTS (SELECT 1 FROM ownline_leases l WHERE l.number_id=n.id AND l.status IN ('ACTIVE','HELD'))
      -- A paid period still running (even on a released lease) would deliver the SMS to that buyer instead.
      AND NOT EXISTS (SELECT 1 FROM ownline_lease_periods period WHERE period.number_id=n.id AND period.ends_at>now())
      AND NOT EXISTS (SELECT 1 FROM ownline_number_locks held WHERE held.number_id=n.id AND held.expires_at>clock_timestamp())
      AND NOT EXISTS (SELECT 1 FROM ownline_number_releases r WHERE r.number_id=n.id AND r.relisted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM ownline_quota_snapshots q WHERE q.number_id=n.id
        AND (q.state='EXHAUSTED' OR (q.remaining IS NOT NULL AND q.remaining<${MIN_QUOTA})))
      -- HeroSMS exclusivity (083): never sell a HeroSMS pool number (or one within 60 days of leaving it) as a code.
      AND NOT ${herosmsReservedSql('n.id')}
      AND NOT EXISTS (SELECT 1 FROM ownline_otp_orders o WHERE o.number_id=n.id AND o.platform_id=${platformRef}
        AND o.status IN ('WAITING','SUCCESS'))`;
}

const lower = (value: string) => value.toLowerCase();
const senderKey = (value: string) => lower(value).replace(/[\s()+-]/g, '');

/** Platforms whose rule matches the message: sender equal to a listed sender, or body containing a keyword. */
export function otpPlatformsFor(platforms: Pick<PlatformRow, 'id' | 'keywords' | 'senders'>[], sender: string, body: string) {
  const text = lower(body);
  const from = senderKey(sender);
  return platforms.filter(platform => platform.senders.some(item => senderKey(item) === from)
    || platform.keywords.some(word => text.includes(lower(word)))).map(platform => platform.id);
}

const orderFields = `o.order_id,ord.order_number,o.platform_id,p.name AS platform_name,ord.number_snapshot AS number,
  ord.total_points,o.status,o.starts_at,o.expires_at,o.code,o.code_received_at,o.link_token,o.created_at,
  to_char(o.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
  FROM ownline_otp_orders o JOIN orders ord ON ord.id=o.order_id JOIN ownline_otp_platforms p ON p.id=o.platform_id`;

function orderView(row: OrderRow): OwnlineOtpOrder {
  return {
    id: row.order_id, orderNo: row.order_number, platformId: row.platform_id, platformName: row.platform_name,
    number: row.number, points: row.total_points, status: row.status, startsAt: row.starts_at.toISOString(),
    expiresAt: row.expires_at.toISOString(), code: row.code, codeReceivedAt: row.code_received_at?.toISOString() ?? null,
    linkPath: `/c/${row.link_token}`, createdAt: row.created_at.toISOString(),
  };
}

async function readOrder(client: SqlClient, orderId: string, userId: string) {
  const { rows: [row] } = await client.query<OrderRow>(`SELECT ${orderFields} WHERE o.order_id=$1 AND o.user_id=$2`, [orderId, userId]);
  if (!row) throw new ApiFailure(404, 'OTP_ORDER_NOT_FOUND', 'Order not found');
  return orderView(row);
}

/**
 * Called by OwnlineDelivery for a stored message on a number without a paid lease, inside its transaction and under the
 * number lock. Stores the code on the one waiting order whose platform the message belongs to; the worker captures the
 * money. A code that fits no platform, or several, is recorded for review and given to nobody.
 */
export async function matchOtpMessage(client: PoolClient, input: {
  numberId: string; messageId: string; sender: string; body: string; code: string | null; occurredAt: string | Date;
}): Promise<string | null> {
  if (!input.code) return null;
  const occurredAtMs = typeof input.occurredAt === 'string' ? Date.parse(input.occurredAt) : input.occurredAt.getTime();
  if (!Number.isFinite(occurredAtMs)) throw new Error('OwnLine OTP occurrence time is invalid');
  const wholeSecond = ((occurredAtMs % 1000) + 1000) % 1000 === 0;
  const { rows: waiting } = await client.query<{
    order_id: string; platform_id: string; same_second_aligned: boolean; effective_received_at: string;
  }>(
    `SELECT o.order_id,o.platform_id,(o.starts_at>$2::timestamptz) AS same_second_aligned,
        to_char(GREATEST($2::timestamptz,o.starts_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_received_at
      FROM ownline_otp_orders o
      WHERE o.number_id=$1 AND o.status='WAITING' AND o.code IS NULL
        AND (
          (o.starts_at<=$2::timestamptz AND $2::timestamptz<o.expires_at)
          OR (
            $3::boolean
            AND $2::timestamptz=date_trunc('second',$2::timestamptz)
            AND o.starts_at>$2::timestamptz
            AND date_trunc('second',o.starts_at)=$2::timestamptz
            AND o.starts_at<o.expires_at
            AND NOT EXISTS(
              SELECT 1 FROM ownline_lease_periods lp
              WHERE lp.number_id=o.number_id AND lp.ends_at>=$2::timestamptz AND lp.starts_at<=o.starts_at
            )
            AND NOT EXISTS(
              SELECT 1 FROM ownline_number_releases rel
              WHERE rel.number_id=o.number_id
                AND ((rel.released_at>=$2::timestamptz AND rel.released_at<=o.starts_at)
                  OR rel.relisted_at IS NULL
                  OR (rel.relisted_at>=$2::timestamptz AND rel.relisted_at<=o.starts_at))
            )
            AND NOT EXISTS(
              SELECT 1 FROM ownline_otp_orders prev
              WHERE prev.number_id=o.number_id AND prev.platform_id=o.platform_id AND prev.order_id<>o.order_id
                AND prev.expires_at>=$2::timestamptz AND prev.starts_at<=o.starts_at
            )
          )
        )
      ORDER BY o.starts_at FOR UPDATE`, [input.numberId, input.occurredAt, wholeSecond]);
  if (!waiting.length) return null;
  const service = ownlineSmsService(input.body);
  if (service && Object.hasOwn(INBOX_ONLY_SERVICES, service)) return null;
  const { rows: platforms } = await client.query<Pick<PlatformRow, 'id' | 'keywords' | 'senders'>>(
    'SELECT id,keywords,senders FROM ownline_otp_platforms');
  const matched = otpPlatformsFor(platforms, input.sender, input.body);
  const order = matched.length === 1 ? waiting.find(item => item.platform_id === matched[0]) : undefined;
  if (!order) {
    if (matched.length !== 1) {
      await client.query(`INSERT INTO ownline_otp_unmatched(message_id,number_id,reason,platforms,waiting_orders)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(message_id) DO NOTHING`,
      [input.messageId, input.numberId, matched.length ? 'AMBIGUOUS' : 'UNKNOWN', matched, waiting.map(item => item.order_id)]);
    }
    return null;
  }
  const codeReceivedAt = order.same_second_aligned ? order.effective_received_at : input.occurredAt;
  await client.query(`UPDATE ownline_otp_orders SET message_id=$2,code=$3,sender=$4,code_received_at=$5::timestamptz
    WHERE order_id=$1 AND status='WAITING' AND code IS NULL`,
  [order.order_id, input.messageId, input.code, input.sender, codeReceivedAt]);
  return order.order_id;
}

@Injectable()
export class OwnlineOtp {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private requireOwnline() {
    if (this.environment.siteId !== 'ownline') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  async platforms(): Promise<{ items: OwnlineOtpPlatform[]; windowMinutes: 15 }> {
    this.requireOwnline();
    // One query; the per-platform count is capped: buyers only need "enough", not an exact stock figure.
    const { rows } = await this.db.query<PlatformRow & { available: number }>(`SELECT p.*,
        (SELECT count(*)::int FROM (${otpPoolSql('p.id')} LIMIT 999) pool) AS available
      FROM ownline_otp_platforms p WHERE p.enabled ORDER BY p.sort_order,p.id`);
    const items: OwnlineOtpPlatform[] = rows.map(row => ({ id: row.id, name: row.name, points: row.points_price,
      quoteVersion: row.version, available: row.available }));
    return { items, windowMinutes: OTP_WINDOW_MINUTES };
  }

  async create(userId: string, input: OwnlineOtpOrderInput, key: string): Promise<OwnlineOtpOrder> {
    this.requireOwnline();
    return this.db.transaction(async client => {
      const { rows: [buyer] } = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE id=$1 AND role='USER' AND auth_kind='LOCAL' AND shop_id IS NULL AND account_status='ACTIVE' FOR UPDATE`,
        [userId]);
      if (!buyer) throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active official buyer account is required');
      const account = await lockPointAccount(client, userId);
      const payload = { kind: 'OTP', platformId: input.platformId, quoteVersion: input.quoteVersion };
      const { rows: [prior] } = await client.query<{ id: string; same: boolean; kind: string }>(
        `SELECT id,operation_kind AS kind,request_payload=$3::jsonb AS same FROM orders
          WHERE user_id=$1 AND idempotency_key=$2 FOR UPDATE`, [userId, key, JSON.stringify(payload)]);
      if (prior) {
        if (prior.kind !== 'OTP' || !prior.same) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used with a different request');
        return readOrder(client, prior.id, userId);
      }
      const { rows: [platform] } = await client.query<PlatformRow>(
        'SELECT * FROM ownline_otp_platforms WHERE id=$1 AND enabled FOR SHARE', [input.platformId]);
      if (!platform) throw new ApiFailure(409, 'OTP_PLATFORM_UNAVAILABLE', 'This platform is not on sale');
      if (platform.version !== input.quoteVersion) throw new ApiFailure(409, 'PRICE_CHANGED', 'Price changed; request a current quote');
      if (account.available_points < platform.points_price) throw new ApiFailure(409, 'INSUFFICIENT_POINTS', 'Not enough balance for this purchase');
      const number = await this.pickNumber(client, platform.id);
      const orderId = randomUUID();
      const orderNo = await reserveOrderNumber(client, 'ownline', new Date(), 'OL');
      await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
          duration_days,window_minutes,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,
          target_number_id,number_snapshot,quote_version,request_payload,fulfillment_status,source_channel,receiving_mode,product_snapshot)
        VALUES($1,$2,$3,'us',NULL,NULL,$4,1,$5,$5,NULL,$6,$7,'OWNLINE','OTP','POINTS','ownline',NULL,$8,$9,$10,$11::jsonb,
          'PROCESSING','DIRECT','HOSTED',$12::jsonb)`,
      [orderId, orderNo, userId, `${platform.name} 一次性接码`, platform.points_price, OTP_WINDOW_MINUTES, key,
        number.id, number.phone_number, platform.version, JSON.stringify(payload),
        JSON.stringify({ number: number.phone_number, platformId: platform.id, platformName: platform.name, quoteVersion: platform.version })]);
      await this.reserve(client, account, orderId, platform.points_price, `${platform.name} code ${number.phone_number}`);
      const token = randomBytes(24).toString('base64url');
      await client.query(`WITH instant AS (SELECT clock_timestamp() AS at)
        INSERT INTO ownline_otp_orders(order_id,user_id,number_id,platform_id,link_token,starts_at,expires_at)
        SELECT $1,$2,$3,$4,$5,instant.at,instant.at+$6::int*interval '1 minute' FROM instant`,
      [orderId, userId, number.id, platform.id, token, OTP_WINDOW_MINUTES]);
      return readOrder(client, orderId, userId);
    });
  }

  /** Random pool member, re-checked under the number lock so a concurrent sale or rental of the same number loses. */
  private async pickNumber(client: PoolClient, platformId: string) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { rows: [candidate] } = await client.query<{ id: string; phone_number: string }>(
        `SELECT * FROM (${otpPoolSql()}) pool ORDER BY random() LIMIT 1`, [platformId]);
      if (!candidate) break;
      await lockOwnlineNumber(client, candidate.id);
      const { rows: [still] } = await client.query<{ id: string; phone_number: string }>(
        `SELECT * FROM (${otpPoolSql()}) pool WHERE id=$2`, [platformId, candidate.id]);
      if (still) return still;
    }
    throw new ApiFailure(409, 'OTP_SOLD_OUT', 'No number is available for this platform right now');
  }

  private async reserve(client: PoolClient, account: PointAccount, orderId: string, points: number, description: string) {
    try {
      const reservation = await reserveWithBonus(client, account, { orderId, points, description });
      await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, reservation.id]);
    } catch (error) {
      const body = error instanceof ApiFailure ? error.getResponse() as { error?: { code?: string } } : undefined;
      if (body?.error?.code === 'POINT_BALANCE_LIMIT') throw new ApiFailure(409, 'INSUFFICIENT_POINTS', 'Not enough balance for this purchase');
      throw error;
    }
  }

  async list(userId: string, input: { cursor?: string; limit: number }) {
    this.requireOwnline();
    const cursor = decodeCursor(input.cursor);
    if (cursor && (!isCursorTime(cursor.createdAt) || !isCursorUuid(cursor.id))) throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    const { rows } = await this.db.query<OrderRow>(`SELECT ${orderFields}
      WHERE o.user_id=$1 AND ($2::timestamptz IS NULL OR (o.created_at,o.order_id)<($2::timestamptz,$3::uuid))
      ORDER BY o.created_at DESC,o.order_id DESC LIMIT $4`,
    [userId, cursor?.createdAt ?? null, cursor?.id ?? null, input.limit + 1]);
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page.at(-1);
    return { items: page.map(orderView), nextCursor: hasMore && last ? encodeCursor({ createdAt: last.cursor_time, id: last.order_id }) : null };
  }

  detail(userId: string, orderId: string) { this.requireOwnline(); return readOrder(this.db, orderId, userId); }

  /** Public pickup link: anyone with the token sees this one order; it closes 1 hour after the code (or the window). */
  async link(token: string): Promise<OwnlineOtpLink> {
    this.requireOwnline();
    const { rows: [row] } = await this.db.query<{ platform_id: string; platform_name: string; number: string; status: OwnlineOtpStatus; starts_at: Date;
      expires_at: Date; code: string | null; sender: string | null; code_received_at: Date | null; now: Date }>(
      `SELECT o.platform_id,p.name AS platform_name,ord.number_snapshot AS number,o.status,o.starts_at,o.expires_at,o.code,o.sender,o.code_received_at,
          clock_timestamp() AS now
        FROM ownline_otp_orders o JOIN orders ord ON ord.id=o.order_id JOIN ownline_otp_platforms p ON p.id=o.platform_id
        WHERE o.link_token=$1 AND COALESCE(o.code_received_at,o.expires_at)+$2::int*interval '1 hour'>clock_timestamp()`,
      [token, LINK_TTL_HOURS]);
    if (!row) throw new ApiFailure(404, 'OTP_LINK_NOT_FOUND', 'This link does not exist or has expired');
    return {
      platformId: row.platform_id, platformName: row.platform_name, number: row.number, status: row.status, startsAt: row.starts_at.toISOString(),
      expiresAt: row.expires_at.toISOString(), now: row.now.toISOString(), code: row.code, sender: row.sender,
      codeReceivedAt: row.code_received_at?.toISOString() ?? null,
    };
  }

  /**
   * Settles due orders: a stored code captures the money (SUCCESS); a window that ended SETTLE_GRACE_MINUTES ago
   * without one releases it (FAILED) and frees the number × platform. Lock order: user wallet, then the order row
   * (delivery takes the number lock then the order row and never a wallet), so the two cannot deadlock.
   */
  async settleDue(limit = 50): Promise<{ captured: number; released: number }> {
    const { rows } = await this.db.query<{ order_id: string; user_id: string }>(
      `SELECT order_id,user_id FROM ownline_otp_orders WHERE status='WAITING'
        AND (code IS NOT NULL OR expires_at<now()-$1::int*interval '1 minute') ORDER BY expires_at LIMIT $2`,
      [SETTLE_GRACE_MINUTES, limit]);
    let captured = 0, released = 0;
    for (const due of rows) {
      try {
        const outcome = await this.db.transaction(client => this.settle(client, due.order_id, due.user_id));
        if (outcome === 'SUCCESS') captured += 1;
        if (outcome === 'FAILED') released += 1;
      } catch (error) {
        console.error('OwnLine one-time settlement failed', { orderId: due.order_id, ...safeErrorDetails(error) });
      }
    }
    return { captured, released };
  }

  async settle(client: PoolClient, orderId: string, userId: string): Promise<OwnlineOtpStatus | null> {
    const account = await lockPointAccount(client, userId, true);
    const { rows: [order] } = await client.query<{ status: OwnlineOtpStatus; code: string | null; overdue: boolean; reservation: string }>(
      `SELECT o.status,o.code,o.expires_at<now()-$2::int*interval '1 minute' AS overdue,ord.point_reservation_id AS reservation
        FROM ownline_otp_orders o JOIN orders ord ON ord.id=o.order_id WHERE o.order_id=$1 FOR UPDATE OF o`,
    [orderId, SETTLE_GRACE_MINUTES]);
    if (!order || order.status !== 'WAITING') return null;
    if (order.code) {
      await settleOrderPoints(client, account, order.reservation, 'CAPTURED');
      await client.query("UPDATE ownline_otp_orders SET status='SUCCESS',settled_at=now() WHERE order_id=$1", [orderId]);
      await client.query("UPDATE orders SET fulfillment_status='COMPLETED',completed_at=now() WHERE id=$1", [orderId]);
      return 'SUCCESS';
    }
    if (!order.overdue) return null;
    await settleOrderPoints(client, account, order.reservation, 'RELEASED');
    await releaseFunding(client, account, orderId);
    await client.query("UPDATE ownline_otp_orders SET status='FAILED',settled_at=now() WHERE order_id=$1", [orderId]);
    // Orders are immutable apart from their status; the reason (no code in the window) is the FAILED one-time row.
    await client.query("UPDATE orders SET fulfillment_status='FAILED' WHERE id=$1", [orderId]);
    return 'FAILED';
  }

  /** Admin: force-cancel a stuck WAITING OTP order (with no received code), refunding its reserved points. */
  async adminCancelOrder(actorId: string, orderId: string, reason: string) {
    this.requireOwnline();
    return this.db.transaction(async client => {
      const { rows: [lookup] } = await client.query<{ user_id: string }>(
        'SELECT user_id FROM ownline_otp_orders WHERE order_id=$1', [orderId]);
      if (!lookup) throw new ApiFailure(404, 'OTP_ORDER_NOT_FOUND', 'OTP order not found');
      const account = await lockPointAccount(client, lookup.user_id, true);
      const { rows: [order] } = await client.query<{
        order_id: string; user_id: string; number_id: string; platform_id: string; status: OwnlineOtpStatus;
        code: string | null; reservation: string; total_points: number;
      }>(`SELECT o.order_id,o.user_id,o.number_id,o.platform_id,o.status,o.code,
          ord.point_reservation_id AS reservation,ord.total_points
        FROM ownline_otp_orders o JOIN orders ord ON ord.id=o.order_id
        WHERE o.order_id=$1 FOR UPDATE OF o`, [orderId]);
      if (!order) throw new ApiFailure(404, 'OTP_ORDER_NOT_FOUND', 'OTP order not found');
      if (order.status !== 'WAITING' || order.code !== null) {
        throw new ApiFailure(409, 'OTP_ORDER_NOT_CANCELLABLE', 'Only waiting OTP orders without a received code can be force-cancelled');
      }
      await settleOrderPoints(client, account, order.reservation, 'RELEASED');
      await releaseFunding(client, account, orderId);
      await client.query("UPDATE ownline_otp_orders SET status='FAILED',settled_at=now() WHERE order_id=$1", [orderId]);
      await client.query("UPDATE orders SET fulfillment_status='FAILED' WHERE id=$1", [orderId]);
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_OTP_ORDER_CANCEL',$2,$3,$4::jsonb,$5::jsonb)`,
      [actorId, orderId, reason,
        JSON.stringify({ status: order.status, numberId: order.number_id, platformId: order.platform_id, points: order.total_points }),
        JSON.stringify({ status: 'FAILED', refundedPoints: order.total_points, balance: account.available_points })]);
      return { orderId, status: 'FAILED' as const, refundedPoints: order.total_points, balance: account.available_points };
    });
  }

  /** Every code order, newest first; search matches the number's digits, the order number, a U number or an email. */
  async adminOrders(input: { status?: OwnlineOtpStatus; platform?: string; search?: string; cursor?: string; limit: number }) {
    this.requireOwnline();
    const cursor = decodeCursor(input.cursor);
    if (cursor && (!isCursorTime(cursor.createdAt) || !isCursorUuid(cursor.id))) throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    const term = input.search?.trim().toLowerCase() || null;
    const digits = term?.replace(/\D/g, '') || null;
    const publicNo = term && /^u?\d{3,}$/.test(term) ? Number(term.replace(/^u/, '')) : null;
    const { rows } = await this.db.query<OrderRow & { sender: string | null; buyer_public_no: string | null; buyer_email: string | null; buyer_name: string | null }>(
      `SELECT ${orderFields.replace(' FROM ownline_otp_orders o', ',o.sender,u.public_no::text AS buyer_public_no,u.email AS buyer_email,u.display_name AS buyer_name FROM ownline_otp_orders o')}
        LEFT JOIN users u ON u.id=o.user_id
      WHERE ($1::text IS NULL OR o.status=$1) AND ($2::text IS NULL OR o.platform_id=$2)
        AND ($3::text IS NULL OR lower(ord.order_number)=$3 OR strpos(lower(u.email),$3)>0
          OR ($4::text IS NOT NULL AND length($4)>=4 AND strpos(regexp_replace(ord.number_snapshot,'[^0-9]','','g'),$4)>0)
          OR ($5::bigint IS NOT NULL AND u.public_no=$5))
        AND ($6::timestamptz IS NULL OR (o.created_at,o.order_id)<($6::timestamptz,$7::uuid))
      ORDER BY o.created_at DESC,o.order_id DESC LIMIT $8`,
    [input.status ?? null, input.platform ?? null, term, digits, publicNo, cursor?.createdAt ?? null, cursor?.id ?? null, input.limit + 1]);
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page.at(-1);
    const { rows: [today] } = await this.db.query<{ waiting: number; success: number; failed: number; buyers: number }>(
      `SELECT count(*) FILTER (WHERE status='WAITING')::int AS waiting,count(*) FILTER (WHERE status='SUCCESS')::int AS success,
          count(*) FILTER (WHERE status='FAILED')::int AS failed,count(DISTINCT user_id)::int AS buyers
        FROM ownline_otp_orders WHERE created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'`);
    return {
      items: page.map(row => ({
        id: row.order_id, orderNo: row.order_number, platformId: row.platform_id, platformName: row.platform_name, number: row.number,
        points: row.total_points, status: row.status, code: row.code, sender: row.sender,
        codeReceivedAt: row.code_received_at?.toISOString() ?? null, expiresAt: row.expires_at.toISOString(), createdAt: row.created_at.toISOString(),
        buyer: row.buyer_public_no === null ? null : { publicNo: `U${row.buyer_public_no}`, email: row.buyer_email ?? '', displayName: row.buyer_name ?? '' },
      })),
      nextCursor: hasMore && last ? encodeCursor({ createdAt: last.cursor_time, id: last.order_id }) : null,
      today: today ?? { waiting: 0, success: 0, failed: 0, buyers: 0 },
    };
  }

  /** Admin: every inbound SMS with what it was for (lease buyer, HeroSMS activation, or nobody). 2026-12-04, Quek. */
  async adminMessages(input: { usage?: string; code?: string; search?: string; shopId?: string; cursor?: string; limit?: number | string }) {
    this.requireOwnline();
    const cursor = decodeCursor(input.cursor);
    if (cursor && (!isCursorTime(cursor.createdAt) || !isCursorUuid(cursor.id))) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
    }
    const usage = input.usage === 'LEASE' || input.usage === 'HEROSMS' || input.usage === 'NONE' ? input.usage : null;
    const withCode = input.code === '1';
    const term = typeof input.search === 'string' && input.search.trim() ? input.search.trim().toLowerCase().slice(0, 80) : null;
    const digits = term?.replace(/\D/g, '') || null;
    const publicNo = term && /^u?\d{3,}$/.test(term) ? Number(term.replace(/^u/, '')) : null;
    const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 100);
    let shopMode: 'ALL' | 'OFFICIAL' | 'AGENTS' | 'SHOP' = 'ALL';
    let shopUuid: string | null = null;
    if (input.shopId !== undefined && input.shopId !== '') {
      const parsedShop = ownlineAdminShopFilterSchema.safeParse(input.shopId);
      if (!parsedShop.success) throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid shopId');
      if (parsedShop.data === 'OFFICIAL') shopMode = 'OFFICIAL';
      else if (parsedShop.data === 'AGENTS') shopMode = 'AGENTS';
      else if (parsedShop.data === 'ALL') shopMode = 'ALL';
      else {
        const { rows: [shop] } = await this.db.query<{ kind: string }>(
          'SELECT kind FROM shops WHERE id=$1 AND site_id=$2', [parsedShop.data, this.environment.siteId]);
        if (!shop) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
        if (shop.kind === 'OFFICIAL') shopMode = 'OFFICIAL';
        else { shopMode = 'SHOP'; shopUuid = parsedShop.data; }
      }
    }
    const { rows } = await this.db.query<{
      id: string; received_at: Date; number: string; sender: string | null; body: string | null; code: string | null;
      usage: 'LEASE' | 'HEROSMS' | 'NONE'; buyer_public_no: string | null; buyer_email: string | null;
      hs_service: string | null; hs_activation: string | null;
      shop_id: string | null; shop_kind: OwnlineAdminShopKind | null; shop_status: string | null; shop_name: string | null; cursor_time: string;
    }>(`SELECT * FROM (SELECT m.id,m.received_at,n.phone_number AS number,m.sender,m.body,m.code,
        CASE WHEN hs.id IS NOT NULL OR hn.number_id IS NOT NULL THEN 'HEROSMS' WHEN d.lease_id IS NOT NULL THEN 'LEASE' ELSE 'NONE' END AS usage,
        u.public_no::text AS buyer_public_no,u.email AS buyer_email,act.service AS hs_service,act.id::text AS hs_activation,
        eff_shop.id AS shop_id,eff_shop.kind AS shop_kind,eff_shop.status AS shop_status,
        CASE WHEN eff_shop.id IS NULL THEN NULL
          WHEN eff_shop.kind='OFFICIAL' AND eff_shop.status='ACTIVE' THEN '官方店铺'
          WHEN eff_shop.kind='OFFICIAL' THEN COALESCE(NULLIF(eff_agent.name,''),'旧官方店')
          ELSE COALESCE(NULLIF(eff_profile.name,''),eff_agent.name,'代理店铺') END AS shop_name,
        to_char(m.received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
      FROM ownline_messages m
      JOIN phone_numbers n ON n.id=m.number_id
      LEFT JOIN ownline_message_deliveries d ON d.provider=m.provider AND d.external_message_id=m.external_message_id
      LEFT JOIN ownline_leases l ON l.id=d.lease_id
      LEFT JOIN users u ON u.id=l.user_id
      LEFT JOIN LATERAL (
        SELECT s.id FROM shops s
        WHERE s.connection_id=n.upstream_account_id AND s.site_id='ownline'
        ORDER BY (s.status='ACTIVE') DESC,COALESCE(s.suspended_at,s.created_at) DESC,s.created_at DESC,s.id DESC
        LIMIT 1
      ) num_shop ON true
      LEFT JOIN shops eff_shop ON eff_shop.id=COALESCE(l.shop_id,num_shop.id) AND eff_shop.site_id='ownline'
      LEFT JOIN ownline_shop_profiles eff_profile ON eff_profile.shop_id=eff_shop.id
      LEFT JOIN agents eff_agent ON eff_agent.id=eff_shop.agent_id
      LEFT JOIN LATERAL (SELECT o.id,o.activation_id FROM ownline_herosms_sms_outbox o WHERE o.message_id=m.id ORDER BY o.id LIMIT 1) hs ON true
      LEFT JOIN ownline_herosms_activations act ON act.id=hs.activation_id
      LEFT JOIN ownline_herosms_numbers hn ON hn.number_id=m.number_id AND hn.added_at<=m.received_at
        AND (hn.disabled_at IS NULL OR hn.disabled_at>m.received_at)
      WHERE ($3::timestamptz IS NULL OR (m.received_at,m.id)<($3::timestamptz,$4::uuid))
        AND (NOT $6::boolean OR m.code IS NOT NULL)
        AND ($9::text = 'ALL'
          OR ($9::text = 'OFFICIAL' AND eff_shop.kind = 'OFFICIAL' AND (eff_shop.status = 'ACTIVE' OR l.shop_id IS NOT NULL))
          OR ($9::text = 'AGENTS' AND eff_shop.kind = 'AGENT')
          OR ($9::text = 'SHOP' AND eff_shop.id = $10::uuid))
        AND ($2::text IS NULL OR strpos(lower(COALESCE(m.sender,'')),$2)>0 OR lower(m.code)=$2
          OR strpos(lower(COALESCE(m.body,'')),$2)>0 OR strpos(lower(COALESCE(u.email,'')),$2)>0
          OR ($7::text IS NOT NULL AND length($7)>=4 AND strpos(regexp_replace(n.phone_number,'[^0-9]','','g'),$7)>0)
          OR ($8::bigint IS NOT NULL AND u.public_no=$8))
      ) x WHERE ($1::text IS NULL OR x.usage=$1)
      ORDER BY x.received_at DESC,x.id DESC LIMIT $5`,
    [usage, term, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1, withCode, digits, publicNo, shopMode, shopUuid]);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.at(-1);
    const { rows: [today] } = await this.db.query<{ total: number; codes: number; lease: number; herosms: number }>(
      `SELECT count(*)::int AS total,count(m.code)::int AS codes,
        count(*) FILTER (WHERE d.lease_id IS NOT NULL)::int AS lease,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ownline_herosms_sms_outbox o WHERE o.message_id=m.id))::int AS herosms
      FROM ownline_messages m
      JOIN phone_numbers n ON n.id=m.number_id
      LEFT JOIN ownline_message_deliveries d ON d.provider=m.provider AND d.external_message_id=m.external_message_id
      LEFT JOIN ownline_leases l ON l.id=d.lease_id
      LEFT JOIN LATERAL (
        SELECT s.id FROM shops s
        WHERE s.connection_id=n.upstream_account_id AND s.site_id='ownline'
        ORDER BY (s.status='ACTIVE') DESC,COALESCE(s.suspended_at,s.created_at) DESC,s.created_at DESC,s.id DESC
        LIMIT 1
      ) num_shop ON true
      LEFT JOIN shops eff_shop ON eff_shop.id=COALESCE(l.shop_id,num_shop.id) AND eff_shop.site_id='ownline'
      WHERE m.received_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'
        AND ($1::text = 'ALL'
          OR ($1::text = 'OFFICIAL' AND eff_shop.kind = 'OFFICIAL' AND (eff_shop.status = 'ACTIVE' OR l.shop_id IS NOT NULL))
          OR ($1::text = 'AGENTS' AND eff_shop.kind = 'AGENT')
          OR ($1::text = 'SHOP' AND eff_shop.id = $2::uuid))`,
      [shopMode, shopUuid]);
    return {
      items: page.map(row => ({
        id: row.id, receivedAt: row.received_at.toISOString(), number: row.number, sender: row.sender ?? null,
        body: row.body ?? null, code: row.code ?? null, usage: row.usage,
        buyer: row.buyer_public_no === null ? null : { publicNo: `U${row.buyer_public_no}`, email: row.buyer_email ?? '' },
        herosms: row.hs_activation === null ? null : { activationId: row.hs_activation, service: row.hs_service ?? '' },
        shopId: row.shop_id, shopName: row.shop_name, shopKind: row.shop_kind, shopStatus: row.shop_status,
      })),
      nextCursor: hasMore && last ? encodeCursor({ createdAt: last.cursor_time, id: last.id }) : null,
      today: today ?? { total: 0, codes: 0, lease: 0, herosms: 0 },
    };
  }

  async adminPlatforms() {
    this.requireOwnline();
    const { rows } = await this.db.query<PlatformRow & { waiting: number; sold: number; failed: number }>(
      `SELECT p.*,
        (SELECT count(*)::int FROM ownline_otp_orders o WHERE o.platform_id=p.id AND o.status='WAITING') AS waiting,
        (SELECT count(*)::int FROM ownline_otp_orders o WHERE o.platform_id=p.id AND o.status='SUCCESS') AS sold,
        (SELECT count(*)::int FROM ownline_otp_orders o WHERE o.platform_id=p.id AND o.status='FAILED') AS failed
        FROM ownline_otp_platforms p ORDER BY p.sort_order,p.id`);
    return { items: rows.map(row => ({ id: row.id, name: row.name, points: row.points_price, enabled: row.enabled,
      sortOrder: row.sort_order, version: row.version, keywords: row.keywords, senders: row.senders,
      waiting: row.waiting, sold: row.sold, failed: row.failed, updatedAt: row.updated_at.toISOString() })) };
  }

  /** Changing a platform invalidates earlier quotes, including after a disable and re-enable. */
  async updatePlatform(actorId: string, id: string, input: OwnlineAdminOtpPlatformInput) {
    this.requireOwnline();
    const keywords = input.keywords?.map(lower), senders = input.senders;
    if (keywords && senders && keywords.length + senders.length === 0) throw new ApiFailure(400, 'VALIDATION_ERROR', 'A platform needs at least one keyword or sender');
    await this.db.transaction(async client => {
      const { rows: [before] } = await client.query<PlatformRow>('SELECT * FROM ownline_otp_platforms WHERE id=$1 FOR UPDATE', [id]);
      if (!before) throw new ApiFailure(404, 'OTP_PLATFORM_UNAVAILABLE', 'Platform not found');
      const { rows: [after] } = await client.query<PlatformRow>(`UPDATE ownline_otp_platforms SET
          name=COALESCE($2,name),points_price=COALESCE($3,points_price),enabled=COALESCE($4,enabled),
          keywords=COALESCE($5,keywords),senders=COALESCE($6,senders),
          version=version+1,updated_by=$7,updated_at=now()
        WHERE id=$1 AND cardinality(COALESCE($5,keywords))+cardinality(COALESCE($6,senders))>0
        RETURNING *`, [id, input.name ?? null, input.points ?? null, input.enabled ?? null, keywords ?? null, senders ?? null, actorId]);
      if (!after) throw new ApiFailure(404, 'OTP_PLATFORM_UNAVAILABLE', 'Platform rule would be empty');
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_OTP_PLATFORM',$2,'Administrator updated OTP platform',$3::jsonb,$4::jsonb)`,
      [actorId, id, JSON.stringify(before), JSON.stringify(after)]);
    });
    return this.adminPlatforms();
  }
}

/** Worker loop: settles one-time orders every 20 seconds. */
@Injectable()
export class OwnlineOtpSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;
  constructor(private readonly environment: Environment, private readonly otp: OwnlineOtp) {}
  onApplicationBootstrap() {
    if (!this.environment.isWorker || this.environment.siteId !== 'ownline') return;
    this.timer = setInterval(() => this.tick(), 20000);
    this.timer.unref();
    this.tick();
  }
  private tick() {
    if (this.running) return;
    this.running = this.otp.settleDue().catch(error => console.error('OwnLine one-time sweep failed', safeErrorDetails(error)))
      .finally(() => { this.running = undefined; });
  }
  async onModuleDestroy() { clearInterval(this.timer); await this.running; }
}
