import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  AgentDelivery, AgentDeliveriesQuery, AgentDiagnosisCode, AgentSale, AgentSaleDetail, AgentSaleRisk,
  AgentSaleStatus, AgentShopAlert, AgentShopAlertKind, AgentShopAlertSample, AgentShopOverview,
  AgentTimelineEntry, User,
} from '@linepool/contracts';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { shopProductSelect } from './shop-products.js';

type ShopRow = {
  id: string; kind: 'OFFICIAL' | 'AGENT'; status: 'ACTIVE' | 'SUSPENDED';
  connection_id: string; created_at: Date; suspended_at: Date | null;
};
type SaleRow = {
  allocation_id: string; order_id: string; shop_id: string; order_number: string;
  ordered_at: Date; completed_at: Date | null; product_name: string; platform_id: string; platform_name: string;
  region_id: string; duration_days: number | null; unit_points: number; number_id: string; phone_number: string;
  service_starts_at: Date; service_expires_at: Date; released_at: Date | null; release_reason: string | null;
  resource_expires_at: Date | null; resource_status: string; source_missing: boolean;
  delivered: number; last_delivered_at: Date | null; buyer_user_id: string;
};
type ConnectionRow = { id: string; status: string; last_synced_at: Date | null };
type MessageRow = {
  received_at: Date; normalized_payload: { sender?: string; content?: string; code?: string | null; occurredAt?: string } | null;
  delivery_outcome: 'DELIVERED' | 'UNMATCHED' | 'AMBIGUOUS' | 'NO_BUYER' | null;
  delivery_allocation_id: string | null; delivery_platform_id: string | null;
  attempt_status: 'RETRYING' | 'FAILED' | null; attempts: number | null; next_attempt_at: Date | null;
};
type DeliveryRow = {
  occurred_at: Date; number_id: string; phone_number: string;
  normalized_payload: { sender?: string; content?: string; code?: string | null } | null;
  outcome: 'DELIVERED' | 'UNMATCHED' | 'AMBIGUOUS' | 'NO_BUYER' | 'RETRYING' | 'FAILED';
  platform_id: string | null; platform_name: string | null; order_number: string | null;
  allocation_id: string | null; attempts: number | null; next_attempt_at: Date | null;
};

const alertOrder: readonly AgentShopAlertKind[] = [
  'RESOURCE_EXPIRES_BEFORE_SERVICE', 'RESOURCE_UNAVAILABLE', 'DELIVERY_FAILED', 'DELIVERY_RETRYING',
  'UNMATCHED_RECENT', 'LOW_STOCK', 'PRODUCT_HELD', 'CONNECTION_ATTENTION',
  'SHOP_SUSPENDED_WITH_ACTIVE_SERVICES', 'CONNECTION_STALE', 'POLLING_PAUSED',
];
const serviceStatus = (row: Pick<SaleRow, 'released_at' | 'service_expires_at'>, now: Date): AgentSaleStatus =>
  row.released_at ? 'RELEASED' : row.service_expires_at.getTime() <= now.getTime() ? 'EXPIRED' : 'ACTIVE';
const iso = (value: Date | null) => value?.toISOString() ?? null;
/** Filter-only RECEIVING_EXCEPTION is never derived from the sale row, so it stays out of this list. */
type ResourceRisk = Exclude<AgentSaleRisk, 'RECEIVING_EXCEPTION'>;
const serviceRisks = (row: Pick<SaleRow, 'resource_expires_at' | 'source_missing' | 'resource_status' | 'service_expires_at'>): ResourceRisk[] => {
  const risks: ResourceRisk[] = [];
  if (row.resource_expires_at && row.resource_expires_at.getTime() < row.service_expires_at.getTime()) risks.push('RESOURCE_EXPIRES_BEFORE_SERVICE');
  if (row.source_missing || !['LOCAL', 'ONLINE'].includes(row.resource_status)) risks.push('RESOURCE_UNAVAILABLE');
  return risks;
};

/** Read-only agent views over the shops the caller's agent owns. Every query is scoped by shop_id or connection_id. */
@Injectable()
export class AgentAftersales {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private requireAgent(user: User) {
    if (this.environment.siteId !== 'linepool') throw new ApiFailure(404, 'NOT_FOUND', 'Agent sales are unavailable on this site');
    if (user.authKind !== 'PINCLODE' || !user.agentId) throw new ApiFailure(403, 'PC_AGENT_REQUIRED', 'PinClode agent login is required');
    return user.agentId;
  }

  private async shops(agentId: string): Promise<ShopRow[]> {
    const { rows } = await this.db.query<ShopRow>(`SELECT id,kind,status,connection_id,created_at,suspended_at
      FROM shops WHERE site_id='linepool' AND agent_id=$1 ORDER BY (status='ACTIVE') DESC,created_at DESC`, [agentId]);
    return rows;
  }

  private buyerRef(userId: string) {
    const salt = this.environment.values.PC_CLIENT_SECRET || this.environment.values.PINGCODE_WEBHOOK_SECRET
      || this.environment.values.PC_APPLICATION_ID || 'linepool';
    return createHash('sha256').update(`${salt}:${userId}`).digest('hex').slice(0, 8);
  }

  private mapSale(row: SaleRow, now: Date): AgentSale {
    return {
      allocationId: row.allocation_id, orderNumber: row.order_number, orderedAt: row.ordered_at.toISOString(),
      completedAt: iso(row.completed_at), productName: row.product_name, platformId: row.platform_id,
      platformName: row.platform_name, regionId: row.region_id as AgentSale['regionId'], durationDays: row.duration_days,
      unitPoints: row.unit_points, numberId: row.number_id, phoneNumber: row.phone_number,
      serviceStartsAt: row.service_starts_at.toISOString(), serviceExpiresAt: row.service_expires_at.toISOString(),
      releasedAt: iso(row.released_at), releaseReason: row.release_reason,
      serviceStatus: serviceStatus(row, now), resourceExpiresAt: iso(row.resource_expires_at),
      resourceStatus: row.resource_status, sourceMissing: row.source_missing,
      delivered: row.delivered, lastDeliveredAt: iso(row.last_delivered_at), risks: serviceRisks(row),
      buyer: { ref: this.buyerRef(row.buyer_user_id) },
    };
  }

  private saleSelect = `SELECT a.id allocation_id,a.order_id,o.shop_id,o.order_number,o.created_at ordered_at,o.completed_at,
    COALESCE(o.product_snapshot->>'name',o.plan_name) product_name,a.platform_id,f.name platform_name,o.region_id,
    o.duration_days,o.unit_points,a.number_id,n.phone_number,a.assigned_at service_starts_at,a.expires_at service_expires_at,
    a.released_at,a.release_reason,n.resource_expires_at,n.resource_status,n.source_missing,o.user_id buyer_user_id,
    (SELECT count(*)::int FROM shop_message_deliveries d WHERE d.allocation_id=a.id AND d.outcome='DELIVERED') delivered,
    (SELECT max(d.occurred_at) FROM shop_message_deliveries d WHERE d.allocation_id=a.id AND d.outcome='DELIVERED') last_delivered_at
    FROM number_allocations a JOIN orders o ON o.id=a.order_id JOIN phone_numbers n ON n.id=a.number_id
    JOIN platforms f ON f.id=a.platform_id`;

  private salesWhere = `o.shop_id=ANY($1::uuid[]) AND o.fulfillment_status='COMPLETED'
    AND a.allocation_type='PLATFORM' AND a.receiving_mode='HOSTED'
    AND ($2::text IS NULL OR
      ($2='ACTIVE' AND a.released_at IS NULL AND a.expires_at>now()) OR
      ($2='EXPIRED' AND a.released_at IS NULL AND a.expires_at<=now()) OR
      ($2='RELEASED' AND a.released_at IS NOT NULL))
    AND ($3::text IS NULL OR a.platform_id=$3)
    AND ($4::text IS NULL OR
      (char_length(btrim($4))>=4 AND starts_with(upper(o.order_number),upper(btrim($4))))
      OR replace(replace(n.phone_number,'+',''),' ','') ILIKE '%' || replace(replace($4,'+',''),' ','') || '%')
    AND ($5::text IS NULL OR
      ($5='RESOURCE_EXPIRES_BEFORE_SERVICE' AND n.resource_expires_at IS NOT NULL AND n.resource_expires_at<a.expires_at) OR
      ($5='RESOURCE_UNAVAILABLE' AND (n.source_missing OR n.resource_status NOT IN ('LOCAL','ONLINE'))) OR
      ($5='RECEIVING_EXCEPTION' AND EXISTS(
        SELECT 1 FROM provider_message_receipts mr
        LEFT JOIN shop_message_deliveries md ON md.provider=mr.provider AND md.external_message_id=mr.external_message_id AND md.connection_id=mr.connection_id
        LEFT JOIN shop_delivery_attempts ma ON ma.provider=mr.provider AND ma.external_message_id=mr.external_message_id AND ma.connection_id=mr.connection_id
        WHERE mr.number_id=a.number_id AND mr.received_at>=a.assigned_at
          AND mr.received_at<=COALESCE(a.released_at,a.expires_at,now())
          AND (md.outcome IN ('UNMATCHED','AMBIGUOUS') OR ma.status='FAILED'))))`;

  async overview(user: User): Promise<AgentShopOverview> {
    const agentId = this.requireAgent(user);
    const shops = await this.shops(agentId);
    const shopIds = shops.map(shop => shop.id);
    const connectionIds = [...new Set(shops.map(shop => shop.connection_id))];
    const display = shops.find(shop => shop.status === 'ACTIVE') ?? shops[0] ?? null;
    const empty: AgentShopOverview = {
      shop: display ? { id: display.id, kind: display.kind, status: display.status } : null,
      sales: { ordersToday: 0, orders7d: 0, activeServices: 0 }, endingSoon: 0, ordersByDay: [],
      delivery7d: { delivered: 0, unmatched: 0, ambiguous: 0, noBuyer: 0, retrying: 0, failed: 0 }, alerts: [],
    };
    if (!shops.length) return empty;
    // Shop days follow the storefront's timezone, not the database session default.
    const dayStart = (offset: number) => `(date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')${offset ? ` - interval '${offset} days'` : ''}`;
    const [orderCounts, activeServices, deliveryCounts, attemptCounts, dailyOrders, endingSoon] = await Promise.all([
      this.db.query<{ today: number; seven: number }>(`SELECT
        count(*) FILTER (WHERE completed_at>=${dayStart(0)})::int today,
        count(*) FILTER (WHERE completed_at>=now()-interval '7 days')::int seven
        FROM orders WHERE shop_id=ANY($1::uuid[]) AND fulfillment_status='COMPLETED'`, [shopIds]),
      this.db.query<{ count: number }>(`SELECT count(*)::int count FROM number_allocations a JOIN orders o ON o.id=a.order_id
        WHERE o.shop_id=ANY($1::uuid[]) AND o.fulfillment_status='COMPLETED' AND a.allocation_type='PLATFORM'
          AND a.receiving_mode='HOSTED' AND a.released_at IS NULL AND a.expires_at>now()`, [shopIds]),
      this.db.query<{ delivered: number; unmatched: number; ambiguous: number; no_buyer: number }>(`SELECT
        count(*) FILTER (WHERE outcome='DELIVERED')::int delivered, count(*) FILTER (WHERE outcome='UNMATCHED')::int unmatched,
        count(*) FILTER (WHERE outcome='AMBIGUOUS')::int ambiguous, count(*) FILTER (WHERE outcome='NO_BUYER')::int no_buyer
        FROM shop_message_deliveries WHERE shop_id=ANY($1::uuid[]) AND occurred_at>=now()-interval '7 days'`, [shopIds]),
      this.db.query<{ retrying: number; failed: number }>(`SELECT
        count(*) FILTER (WHERE status='RETRYING')::int retrying, count(*) FILTER (WHERE status='FAILED')::int failed
        FROM shop_delivery_attempts WHERE connection_id=ANY($1::uuid[])`, [connectionIds]),
      this.db.query<{ day_key: string; orders: number }>(`SELECT to_char(d.day,'YYYY-MM-DD') day_key,count(o.id)::int orders
        FROM generate_series(${dayStart(29)},${dayStart(0)},interval '1 day') AS d(day)
        LEFT JOIN orders o ON o.shop_id=ANY($1::uuid[]) AND o.fulfillment_status='COMPLETED'
          AND o.completed_at>=d.day AND o.completed_at<d.day+interval '1 day'
        GROUP BY d.day ORDER BY d.day`, [shopIds]),
      this.db.query<{ count: number }>(`SELECT count(*)::int count FROM number_allocations a JOIN orders o ON o.id=a.order_id
        WHERE o.shop_id=ANY($1::uuid[]) AND o.fulfillment_status='COMPLETED' AND a.allocation_type='PLATFORM'
          AND a.receiving_mode='HOSTED' AND a.released_at IS NULL AND a.expires_at>now()
          AND a.expires_at<=now()+interval '3 days'`, [shopIds]),
    ]);
    // generate_series already returns every day, including empty ones.
    const ordersByDay = dailyOrders.rows.map(row => ({ date: row.day_key, orders: row.orders }));
    const result: AgentShopOverview = {
      ...empty,
      sales: { ordersToday: orderCounts.rows[0]?.today ?? 0, orders7d: orderCounts.rows[0]?.seven ?? 0,
        activeServices: activeServices.rows[0]?.count ?? 0 },
      ordersByDay,
      endingSoon: endingSoon.rows[0]?.count ?? 0,
      delivery7d: { delivered: deliveryCounts.rows[0]?.delivered ?? 0, unmatched: deliveryCounts.rows[0]?.unmatched ?? 0,
        ambiguous: deliveryCounts.rows[0]?.ambiguous ?? 0, noBuyer: deliveryCounts.rows[0]?.no_buyer ?? 0,
        retrying: attemptCounts.rows[0]?.retrying ?? 0, failed: attemptCounts.rows[0]?.failed ?? 0 },
    };
    const alerts = await this.alerts(shopIds, connectionIds);
    return { ...result, alerts };
  }

  private async alerts(shopIds: string[], connectionIds: string[]): Promise<AgentShopAlert[]> {
    const result: AgentShopAlert[] = [];
    const add = (kind: AgentShopAlertKind, count: number, samples: AgentShopAlertSample[]) => {
      if (count > 0) result.push({ kind, count, samples: samples.slice(0, 5) });
    };
    const [expiry, unavailable, failed, retrying, unmatched, lowStock, held, attention, suspended, stale, paused] = await Promise.all([
      this.resourceAlert(shopIds, 'RESOURCE_EXPIRES_BEFORE_SERVICE'),
      this.resourceAlert(shopIds, 'RESOURCE_UNAVAILABLE'),
      this.attemptAlert(connectionIds, 'FAILED'),
      this.attemptAlert(connectionIds, 'RETRYING'),
      this.db.query<{ count: number; samples: AgentShopAlertSample[] }>(`SELECT
        count(*)::int count,
        COALESCE(jsonb_agg(jsonb_build_object('allocationId',x.allocation_id,'orderNumber',x.order_number,
          'phoneNumber',x.phone_number,'platformId',x.platform_id,'at',x.occurred_at) ORDER BY x.occurred_at DESC)
          FILTER (WHERE x.rank<=5),'[]'::jsonb) samples
        FROM (SELECT d.allocation_id,o.order_number,n.phone_number,d.platform_id,d.occurred_at,
          row_number() OVER (ORDER BY d.occurred_at DESC) rank
          FROM shop_message_deliveries d JOIN phone_numbers n ON n.id=d.number_id
          LEFT JOIN number_allocations a ON a.id=d.allocation_id LEFT JOIN orders o ON o.id=a.order_id
          WHERE d.shop_id=ANY($1::uuid[]) AND d.outcome IN ('UNMATCHED','AMBIGUOUS') AND d.occurred_at>=now()-interval '7 days') x`, [shopIds]),
      this.productAlert(shopIds, false),
      this.productAlert(shopIds, true),
      this.db.query<{ count: number; samples: AgentShopAlertSample[] }>(`SELECT count(*)::int count,
        COALESCE(jsonb_agg(jsonb_build_object('at',x.last_synced_at) ORDER BY x.last_synced_at DESC)
          FILTER (WHERE x.rank<=5),'[]'::jsonb) samples
        FROM (SELECT last_synced_at,row_number() OVER (ORDER BY last_synced_at DESC NULLS LAST) rank
          FROM upstream_accounts WHERE id=ANY($1::uuid[]) AND status<>'ACTIVE') x`, [connectionIds]),
      this.db.query<{ count: number; samples: AgentShopAlertSample[] }>(`SELECT count(*)::int count,
        COALESCE(jsonb_agg(jsonb_build_object('allocationId',x.allocation_id,'orderNumber',x.order_number,
          'phoneNumber',x.phone_number,'platformId',x.platform_id,'at',x.expires_at) ORDER BY x.expires_at)
          FILTER (WHERE x.rank<=5),'[]'::jsonb) samples
        FROM (SELECT a.id allocation_id,o.order_number,n.phone_number,a.platform_id,a.expires_at,
          row_number() OVER (ORDER BY a.expires_at) rank
          FROM number_allocations a JOIN orders o ON o.id=a.order_id JOIN shops s ON s.id=o.shop_id
          JOIN phone_numbers n ON n.id=a.number_id
          WHERE o.shop_id=ANY($1::uuid[]) AND s.status='SUSPENDED' AND o.fulfillment_status='COMPLETED'
            AND a.released_at IS NULL AND a.expires_at>now()) x`, [shopIds]),
      this.db.query<{ count: number; samples: AgentShopAlertSample[] }>(`SELECT count(*)::int count,
        COALESCE(jsonb_agg(jsonb_build_object('at',x.last_synced_at) ORDER BY x.last_synced_at DESC NULLS LAST)
          FILTER (WHERE x.rank<=5),'[]'::jsonb) samples
        FROM (SELECT last_synced_at,row_number() OVER (ORDER BY last_synced_at DESC NULLS LAST) rank
          FROM upstream_accounts WHERE id=ANY($1::uuid[]) AND polling_paused_at IS NULL
            AND (status<>'ACTIVE' OR last_synced_at IS NULL OR last_synced_at<now()-interval '10 minutes')) x`, [connectionIds]),
      this.db.query<{ count: number; samples: AgentShopAlertSample[] }>(`SELECT count(*)::int count,
        COALESCE(jsonb_agg(jsonb_build_object('at',x.polling_paused_at) ORDER BY x.polling_paused_at DESC)
          FILTER (WHERE x.rank<=5),'[]'::jsonb) samples
        FROM (SELECT polling_paused_at,row_number() OVER (ORDER BY polling_paused_at DESC) rank
          FROM upstream_accounts WHERE id=ANY($1::uuid[]) AND polling_paused_at IS NOT NULL) x`, [connectionIds]),
    ]);
    const values: Record<AgentShopAlertKind, { count: number; samples: AgentShopAlertSample[] }> = {
      RESOURCE_EXPIRES_BEFORE_SERVICE: expiry, RESOURCE_UNAVAILABLE: unavailable, DELIVERY_FAILED: failed,
      DELIVERY_RETRYING: retrying, UNMATCHED_RECENT: unmatched.rows[0]!, LOW_STOCK: lowStock,
      PRODUCT_HELD: held, CONNECTION_ATTENTION: attention.rows[0]!, SHOP_SUSPENDED_WITH_ACTIVE_SERVICES: suspended.rows[0]!,
      CONNECTION_STALE: stale.rows[0]!, POLLING_PAUSED: paused.rows[0]!,
    };
    for (const kind of alertOrder) add(kind, values[kind].count, values[kind].samples);
    return result;
  }

  private async resourceAlert(shopIds: string[], kind: 'RESOURCE_EXPIRES_BEFORE_SERVICE' | 'RESOURCE_UNAVAILABLE') {
    const condition = kind === 'RESOURCE_EXPIRES_BEFORE_SERVICE'
      ? 'n.resource_expires_at IS NOT NULL AND n.resource_expires_at<a.expires_at'
      : '(n.source_missing OR n.resource_status NOT IN (\'LOCAL\',\'ONLINE\'))';
    const { rows } = await this.db.query<{ count: number; samples: AgentShopAlertSample[] }>(`SELECT count(*)::int count,
      COALESCE(jsonb_agg(jsonb_build_object('allocationId',x.id,'orderNumber',x.order_number,'phoneNumber',x.phone_number,
        'platformId',x.platform_id,'at',x.at) ORDER BY x.at) FILTER (WHERE x.rank<=5),'[]'::jsonb) samples
      FROM (SELECT a.id,o.order_number,n.phone_number,a.platform_id,
        ${kind === 'RESOURCE_EXPIRES_BEFORE_SERVICE' ? 'n.resource_expires_at' : 'a.expires_at'} at,
        row_number() OVER (ORDER BY ${kind === 'RESOURCE_EXPIRES_BEFORE_SERVICE' ? 'n.resource_expires_at' : 'a.expires_at'}) rank
        FROM number_allocations a JOIN orders o ON o.id=a.order_id JOIN phone_numbers n ON n.id=a.number_id
        WHERE o.shop_id=ANY($1::uuid[]) AND o.fulfillment_status='COMPLETED' AND a.allocation_type='PLATFORM'
          AND a.released_at IS NULL AND a.expires_at>now() AND ${condition}) x`, [shopIds]);
    return rows[0] ?? { count: 0, samples: [] };
  }

  private async attemptAlert(connectionIds: string[], status: 'RETRYING' | 'FAILED') {
    const { rows } = await this.db.query<{ count: number; samples: AgentShopAlertSample[] }>(`SELECT count(*)::int count,
      COALESCE(jsonb_agg(jsonb_build_object('phoneNumber',x.phone_number,'at',x.updated_at) ORDER BY x.updated_at DESC)
        FILTER (WHERE x.rank<=5),'[]'::jsonb) samples
      FROM (SELECT n.phone_number,a.updated_at,row_number() OVER (ORDER BY a.updated_at DESC) rank
        FROM shop_delivery_attempts a JOIN phone_numbers n ON n.id=a.number_id
        WHERE a.connection_id=ANY($1::uuid[]) AND a.status=$2) x`, [connectionIds, status]);
    return rows[0] ?? { count: 0, samples: [] };
  }

  private async productAlert(shopIds: string[], held: boolean) {
    const condition = held ? 'sp.admin_hold' : 'sp.is_active AND NOT sp.admin_hold';
    const { rows } = await this.db.query<{ count: number; samples: AgentShopAlertSample[] }>(`SELECT count(*)::int count,
      COALESCE(jsonb_agg(jsonb_build_object('platformId',x.platform_id,'at',x.updated_at) ORDER BY x.updated_at DESC)
        FILTER (WHERE x.rank<=5),'[]'::jsonb) samples
      FROM (SELECT p.platform_id,p.updated_at,row_number() OVER (ORDER BY p.updated_at DESC) rank
        FROM (${shopProductSelect} WHERE sp.shop_id=ANY($1::uuid[]) AND ${condition}) p
        ${held ? '' : 'WHERE p.available_count<=3'}) x`, [shopIds]);
    return rows[0] ?? { count: 0, samples: [] };
  }

  async sales(user: User, input: { page: number; pageSize: number; status?: string; platformId?: string; q?: string; risk?: string }) {
    const agentId = this.requireAgent(user);
    const shops = await this.shops(agentId);
    if (!shops.length) return { data: [], pagination: { page: input.page, pageSize: input.pageSize, totalItems: 0, totalPages: 0 } };
    const shopIds = shops.map(shop => shop.id);
    const args = [shopIds, input.status ?? null, input.platformId ?? null, input.q ?? null, input.risk ?? null];
    const { rows: [count] } = await this.db.query<{ total: number }>(
      `SELECT count(*)::int total FROM number_allocations a JOIN orders o ON o.id=a.order_id JOIN phone_numbers n ON n.id=a.number_id
       JOIN platforms f ON f.id=a.platform_id WHERE ${this.salesWhere}`, args);
    const { rows } = await this.db.query<SaleRow>(`${this.saleSelect} WHERE ${this.salesWhere}
      ORDER BY a.assigned_at DESC,a.id DESC LIMIT $6 OFFSET $7`, [...args, input.pageSize, (input.page - 1) * input.pageSize]);
    const now = new Date();
    const totalItems = count?.total ?? 0;
    return { data: rows.map(row => this.mapSale(row, now)),
      pagination: { page: input.page, pageSize: input.pageSize, totalItems, totalPages: Math.ceil(totalItems / input.pageSize) } };
  }

  async sale(user: User, allocationId: string): Promise<AgentSaleDetail> {
    const agentId = this.requireAgent(user);
    const shops = await this.shops(agentId);
    const shopIds = shops.map(shop => shop.id);
    const { rows: [row] } = await this.db.query<SaleRow>(`${this.saleSelect}
      WHERE ${this.salesWhere} AND a.id=$6`, [shopIds, null, null, null, null, allocationId]);
    if (!row) throw new ApiFailure(404, 'NOT_FOUND', 'Allocation not found');
    const shop = shops.find(value => value.id === row.shop_id)!;
    const connection = (await this.db.query<ConnectionRow>('SELECT id,status,last_synced_at FROM upstream_accounts WHERE id=$1', [shop.connection_id])).rows[0];
    const now = new Date();
    const serviceEnd = row.released_at ?? (row.service_expires_at.getTime() <= now.getTime() ? row.service_expires_at : now);
    const timelineStart = new Date(row.service_starts_at.getTime() - 3600000);
    const timelineEnd = new Date(Math.min(now.getTime(), serviceEnd.getTime()) + 3600000);
    const connectionIds = [...new Set(shops.map(value => value.connection_id))];
    const { rows: messages } = await this.db.query<MessageRow>(`SELECT r.received_at,r.normalized_payload,
      d.outcome delivery_outcome,d.allocation_id delivery_allocation_id,d.platform_id delivery_platform_id,
      at.status attempt_status,at.attempts,at.next_attempt_at
      FROM provider_message_receipts r
      LEFT JOIN shop_message_deliveries d ON d.provider=r.provider AND d.external_message_id=r.external_message_id AND d.connection_id=r.connection_id
      LEFT JOIN shop_delivery_attempts at ON at.provider=r.provider AND at.external_message_id=r.external_message_id AND at.connection_id=r.connection_id
      WHERE r.connection_id=ANY($1::uuid[]) AND r.number_id=$2 AND r.received_at>=$3 AND r.received_at<=$4
      ORDER BY r.received_at,r.external_message_id`, [connectionIds, row.number_id, timelineStart, timelineEnd]);
    const stale = !connection || connection.status !== 'ACTIVE' || !connection.last_synced_at
      || connection.last_synced_at.getTime() < now.getTime() - 600000;
    const suspendedActive = shop.status !== 'ACTIVE' && serviceStatus(row, now) === 'ACTIVE';
    const activeAtReceipt = (receivedAt: Date) => receivedAt.getTime() >= shop.created_at.getTime()
      && (!shop.suspended_at || receivedAt.getTime() < shop.suspended_at.getTime());
    const since = this.environment.values.SHOP_DELIVERY_SWEEP_SINCE ? new Date(this.environment.values.SHOP_DELIVERY_SWEEP_SINCE) : null;
    const messageEntries: AgentTimelineEntry[] = [];
    const inService: Array<{ at: Date; outcome: AgentTimelineEntry['outcome']; delivered: boolean; platformId: string | null; attempt: boolean }> = [];
    for (const message of messages) {
      const payload = message.normalized_payload ?? {};
      const at = new Date(payload.occurredAt ?? message.received_at);
      const delivered = message.delivery_outcome === 'DELIVERED' && message.delivery_allocation_id === allocationId;
      const hasAttempt = Boolean(message.attempt_status);
      const pending = !message.delivery_outcome && !hasAttempt && message.received_at.getTime() >= now.getTime() - 120000
        && (!since || message.received_at.getTime() >= since.getTime()) && activeAtReceipt(message.received_at);
      const outcome = message.delivery_outcome ?? (hasAttempt ? undefined : pending ? 'PENDING' : 'NOT_PROCESSED');
      const entry: AgentTimelineEntry = {
        at: at.toISOString(), kind: 'MESSAGE', phoneNumber: row.phone_number, sender: payload.sender ?? '',
        body: payload.content ?? '', verificationCode: payload.code ?? null,
        ...(outcome ? { outcome } : {}), deliveredToThisOrder: delivered,
        ...(message.attempt_status ? { attempt: { status: message.attempt_status, attempts: message.attempts!,
          nextAttemptAt: message.next_attempt_at!.toISOString() } } : {}),
      };
      messageEntries.push(entry);
      if (at.getTime() >= row.service_starts_at.getTime() && at.getTime() <= serviceEnd.getTime()) {
        inService.push({ at, outcome, delivered, platformId: message.delivery_platform_id, attempt: hasAttempt });
      }
    }
    const timeline: AgentTimelineEntry[] = [];
    if (row.completed_at) timeline.push({ at: row.completed_at.toISOString(), kind: 'ORDER_COMPLETED' });
    timeline.push({ at: row.service_starts_at.toISOString(), kind: 'ALLOCATED' });
    timeline.push(...messageEntries);
    if (row.released_at) timeline.push({ at: row.released_at.toISOString(), kind: 'RELEASED' });
    else if (row.service_expires_at.getTime() <= now.getTime()) timeline.push({ at: row.service_expires_at.toISOString(), kind: 'SERVICE_EXPIRED' });
    timeline.sort((left, right) => left.at.localeCompare(right.at));
    const diagnosis: AgentDiagnosisCode[] = [];
    if (stale) diagnosis.push('CONNECTION_STALE');
    if (suspendedActive) diagnosis.push('SHOP_SUSPENDED_WITH_ACTIVE_SERVICES');
    if (inService.some(message => message.delivered)) diagnosis.push('DELIVERED_OK');
    if (!inService.length && !stale && !suspendedActive) diagnosis.push('NO_MESSAGE_RECEIVED');
    if (inService.some(message => message.outcome === 'UNMATCHED' || message.outcome === 'AMBIGUOUS')) diagnosis.push('MESSAGE_UNRECOGNIZED');
    if (inService.some(message => (message.outcome === 'DELIVERED' || message.outcome === 'NO_BUYER') && message.platformId !== row.platform_id)) diagnosis.push('MESSAGE_FOR_OTHER_PLATFORM');
    if (inService.some(message => message.attempt)) diagnosis.push('DELIVERY_FAILING');
    diagnosis.push(...serviceRisks(row));
    if (serviceStatus(row, now) !== 'ACTIVE') diagnosis.push('SERVICE_ENDED');
    return { ...this.mapSale(row, now), timeline, diagnosis };
  }

  async deliveries(user: User, input: AgentDeliveriesQuery) {
    const agentId = this.requireAgent(user);
    const shops = await this.shops(agentId);
    const shopIds = shops.map(shop => shop.id);
    const connectionIds = [...new Set(shops.map(shop => shop.connection_id))];
    const now = new Date();
    const to = input.to ? new Date(input.to) : now;
    const from = input.from ? new Date(input.from) : new Date(to.getTime() - 7 * 86400000);
    if (from.getTime() > to.getTime() || to.getTime() - from.getTime() > 31 * 86400000) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'The delivery range must be at most 31 days and must not be reversed');
    }
    if (!shops.length) return { data: [], pagination: { page: input.page, pageSize: input.pageSize, totalItems: 0, totalPages: 0 } };
    const cte = `WITH rows AS (
      SELECT d.provider,d.external_message_id,d.connection_id,d.number_id,d.occurred_at,d.outcome,d.platform_id,d.allocation_id,
        NULL::integer attempts,NULL::timestamptz next_attempt_at
      FROM shop_message_deliveries d WHERE d.shop_id=ANY($1::uuid[])
      UNION ALL
      SELECT a.provider,a.external_message_id,a.connection_id,a.number_id,a.updated_at,a.status,NULL::text,NULL::uuid,
        a.attempts,a.next_attempt_at
      FROM shop_delivery_attempts a WHERE a.connection_id=ANY($2::uuid[])
        AND NOT EXISTS(SELECT 1 FROM shop_message_deliveries d WHERE d.provider=a.provider AND d.external_message_id=a.external_message_id)
    )`;
    const select = `${cte} SELECT r.occurred_at,r.number_id,n.phone_number,p.normalized_payload,r.outcome,r.platform_id,f.name platform_name,
      o.order_number,r.allocation_id,r.attempts,r.next_attempt_at
      FROM rows r JOIN phone_numbers n ON n.id=r.number_id
      JOIN provider_message_receipts p ON p.provider=r.provider AND p.external_message_id=r.external_message_id AND p.connection_id=r.connection_id
      LEFT JOIN platforms f ON f.id=r.platform_id LEFT JOIN number_allocations a ON a.id=r.allocation_id LEFT JOIN orders o ON o.id=a.order_id
      WHERE ($3::text IS NULL OR r.outcome=$3 OR ($3='UNRECOGNIZED' AND r.outcome IN ('UNMATCHED','AMBIGUOUS'))) AND r.occurred_at>=$4 AND r.occurred_at<=$5`;
    const { rows: [count] } = await this.db.query<{ total: number }>(`${cte}
      SELECT count(*)::int total FROM rows r
      WHERE ($3::text IS NULL OR r.outcome=$3 OR ($3='UNRECOGNIZED' AND r.outcome IN ('UNMATCHED','AMBIGUOUS'))) AND r.occurred_at>=$4 AND r.occurred_at<=$5`,
      [shopIds, connectionIds, input.outcome ?? null, from, to]);
    const { rows } = await this.db.query<DeliveryRow>(`${select} ORDER BY r.occurred_at DESC,r.external_message_id DESC LIMIT $6 OFFSET $7`,
      [shopIds, connectionIds, input.outcome ?? null, from, to, input.pageSize, (input.page - 1) * input.pageSize]);
    const totalItems = count?.total ?? 0;
    return { data: rows.map((row): AgentDelivery => ({ occurredAt: row.occurred_at.toISOString(), phoneNumber: row.phone_number,
      numberId: row.number_id, sender: row.normalized_payload?.sender ?? '', body: row.normalized_payload?.content ?? '',
      verificationCode: row.normalized_payload?.code ?? null, outcome: row.outcome, platformId: row.platform_id,
      platformName: row.platform_name, orderNumber: row.order_number, allocationId: row.allocation_id,
      ...(row.attempts ? { attempt: { status: row.outcome as 'RETRYING' | 'FAILED', attempts: row.attempts, nextAttemptAt: row.next_attempt_at!.toISOString() } } : {}) })),
      pagination: { page: input.page, pageSize: input.pageSize, totalItems, totalPages: Math.ceil(totalItems / input.pageSize) } };
  }
}
