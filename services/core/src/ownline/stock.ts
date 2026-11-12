import { randomUUID } from 'node:crypto';
import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { OwnlineStockInput, OwnlineStockOrder, OwnlineNumberStatus } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { OwnlinePcProvider } from './pc-provider.js';

type AgentIdentity = { id: string; authKind: 'LOCAL' | 'PINCLODE'; agentId: string | null };
type AgentConnection = {
  id: string;
  agent_id: string;
  provider: string;
  status: string;
  auth_status: string;
  capabilities: string[];
  enabled_capabilities: string[];
};
type StockRow = {
  id: string;
  agent_id: string;
  connection_id: string;
  country: 'us';
  area_code: string | null;
  quantity: number;
  status: OwnlineStockOrder['status'];
  provider_order_id: string | null;
  delivered: number;
  failure_reason: string | null;
  idempotency_key: string;
  request_payload: { country: 'us'; areaCode: string | null; quantity: number };
  created_at: Date;
  updated_at: Date;
};
type NumberRow = { id: string; phone_number: string; status: OwnlineNumberStatus; lease_expires_at: Date | null };

function stockView(row: StockRow): OwnlineStockOrder {
  return { id: row.id, country: row.country, areaCode: row.area_code, quantity: row.quantity, status: row.status,
    delivered: row.delivered, failureReason: row.failure_reason, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
}

@Injectable()
export class OwnlineStock implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopping = false;

  constructor(private readonly db: Database, private readonly environment: Environment, private readonly provider: OwnlinePcProvider) {}

  private requireSandbox() {
    const values = this.environment.values;
    if (this.environment.siteId !== 'ownline' || values.PC_MODE !== 'mock' || values.NODE_ENV === 'production' || !values.LOCAL_SANDBOX) {
      throw new ApiFailure(503, 'PC_MOCK_UNAVAILABLE', 'OwnLine stock requires the isolated local mock sandbox');
    }
  }

  private requireAgent(user: AgentIdentity) {
    if (user.authKind !== 'PINCLODE' || !user.agentId) {
      throw new ApiFailure(403, 'PC_AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    }
    return user.agentId;
  }

  private async ownConnection(client: PoolClient, user: AgentIdentity, ready: boolean): Promise<AgentConnection> {
    const agentId = this.requireAgent(user);
    const { rows: [connection] } = await client.query<AgentConnection>(`SELECT a.id,a.agent_id,a.provider,a.status,a.auth_status,
        a.capabilities,a.enabled_capabilities
      FROM upstream_accounts a
      JOIN agents g ON g.id=a.agent_id AND g.user_id=$1 AND g.status='ACTIVE'
      JOIN users u ON u.id=g.user_id AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
      JOIN pc_agent_identities i ON i.user_id=u.id AND i.agent_id=g.id AND i.site_id=a.storefront_id
        AND i.application_id=a.application_id AND i.issuer=a.issuer AND i.subject=a.subject
      WHERE a.storefront_id='ownline' AND a.agent_id=$2 AND a.owner_kind='AGENT' AND a.provider=$3
        AND NOT a.historical_only ORDER BY a.created_at DESC,a.id LIMIT 1
      FOR SHARE OF a,g,u,i`, [user.id, agentId, this.environment.pcProvider]);
    if (!connection) throw new ApiFailure(409, 'PC_CONNECTION_REQUIRED', 'Connect a trusted OwnLine PinClode agent account first');
    if (ready && (connection.status !== 'ACTIVE' || connection.auth_status !== 'ACTIVE'
      || !connection.capabilities.includes('NUMBER_LEASE') || !connection.enabled_capabilities.includes('NUMBER_LEASE'))) {
      throw new ApiFailure(409, 'PC_CONNECTION_UNAVAILABLE', 'The trusted agent connection is not ready for stock purchases');
    }
    return connection;
  }

  async submit(user: AgentIdentity, input: OwnlineStockInput, idempotencyKey: string): Promise<OwnlineStockOrder> {
    this.requireSandbox();
    const agentId = this.requireAgent(user);
    if (typeof idempotencyKey !== 'string' || !/^[\x20-\x7e]{1,120}$/.test(idempotencyKey)) {
      throw new ApiFailure(400, 'IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key is required');
    }
    const payload = { country: input.country, areaCode: input.areaCode ?? null, quantity: input.quantity };
    return this.db.transaction(async client => {
      const prior = await client.query<StockRow & { same: boolean }>(`SELECT *,request_payload=$3::jsonb AS same
        FROM ownline_stock_orders WHERE agent_id=$1 AND idempotency_key=$2 FOR UPDATE`, [agentId, idempotencyKey, JSON.stringify(payload)]);
      if (prior.rows[0]) {
        if (!prior.rows[0].same) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was used for a different stock request');
        return stockView(prior.rows[0]);
      }
      const connection = await this.ownConnection(client, user, true);
      const { rows: [created] } = await client.query<StockRow>(`INSERT INTO ownline_stock_orders(
          id,agent_id,connection_id,country,area_code,quantity,idempotency_key,request_payload)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT(agent_id,idempotency_key) DO NOTHING RETURNING *`,
      [randomUUID(), agentId, connection.id, input.country, input.areaCode ?? null, input.quantity, idempotencyKey, JSON.stringify(payload)]);
      if (created) return stockView(created);
      const replay = await client.query<StockRow & { same: boolean }>(`SELECT *,request_payload=$3::jsonb AS same
        FROM ownline_stock_orders WHERE agent_id=$1 AND idempotency_key=$2 FOR UPDATE`, [agentId, idempotencyKey, JSON.stringify(payload)]);
      if (!replay.rows[0]?.same) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was used for a different stock request');
      return stockView(replay.rows[0]);
    });
  }

  async agentOrders(user: AgentIdentity): Promise<{ items: OwnlineStockOrder[] }> {
    const agentId = this.requireAgent(user);
    const { rows } = await this.db.query<StockRow>(`SELECT * FROM ownline_stock_orders WHERE agent_id=$1
      ORDER BY created_at DESC,id DESC LIMIT 100`, [agentId]);
    return { items: rows.map(stockView) };
  }

  async agentNumbers(user: AgentIdentity): Promise<{ items: {
    id: string; number: string; area: string | null; status: OwnlineNumberStatus; leaseExpiresAt: string | null;
  }[] }> {
    return this.db.transaction(async client => {
      const connection = await this.ownConnection(client, user, false);
      const { rows } = await client.query<NumberRow>(`SELECT n.id,n.phone_number,
          CASE WHEN lease.status='ACTIVE' THEN 'LEASED'
            WHEN lease.status='HELD' THEN 'HELD'
            WHEN release.id IS NOT NULL THEN 'PENDING'
            WHEN lock.number_id IS NOT NULL THEN 'LOCKED'
            WHEN n.resource_status='ONLINE' AND NOT n.source_missing AND n.resource_expires_at>now() THEN 'AVAILABLE'
            ELSE 'UNAVAILABLE' END AS status,
          CASE WHEN lease.status IN ('ACTIVE','HELD') THEN lease.expires_at ELSE NULL END AS lease_expires_at
        FROM phone_numbers n
        LEFT JOIN ownline_leases lease ON lease.number_id=n.id AND lease.status IN ('ACTIVE','HELD')
        LEFT JOIN ownline_number_releases release ON release.number_id=n.id AND release.relisted_at IS NULL
        LEFT JOIN ownline_number_locks lock ON lock.number_id=n.id AND lock.expires_at>now()
        WHERE n.upstream_account_id=$1 ORDER BY n.created_at DESC,n.id DESC`, [connection.id]);
      return { items: rows.map(row => ({
        id: row.id,
        number: row.phone_number,
        area: /^\+1([2-9]\d{2})/.exec(row.phone_number)?.[1] ?? null,
        status: row.status,
        leaseExpiresAt: row.lease_expires_at?.toISOString() ?? null,
      })) };
    });
  }

  async adminOrders(): Promise<{ items: (OwnlineStockOrder & { agent: string })[] }> {
    const { rows } = await this.db.query<StockRow & { agent: string }>(`SELECT o.*,u.display_name AS agent
      FROM ownline_stock_orders o JOIN agents g ON g.id=o.agent_id JOIN users u ON u.id=g.user_id
      WHERE EXISTS(SELECT 1 FROM upstream_accounts a WHERE a.id=o.connection_id AND a.storefront_id='ownline' AND a.owner_kind='AGENT')
      ORDER BY o.created_at DESC,o.id DESC LIMIT 500`);
    return { items: rows.map(row => ({ ...stockView(row), agent: row.agent })) };
  }

  onApplicationBootstrap() {
    if (this.environment.isWorker && this.environment.siteId === 'ownline'
      && this.environment.values.PC_MODE === 'mock' && this.environment.values.LOCAL_SANDBOX
      && this.environment.values.NODE_ENV !== 'production') this.schedule(0);
  }

  private schedule(delay = 5000) {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.running = this.sweep();
      void this.running.catch(error => {
        console.error('OwnLine stock sweep failed', { code: error instanceof Error ? error.name : 'unknown' });
      }).finally(() => {
        this.running = undefined;
        this.schedule();
      });
    }, delay);
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearTimeout(this.timer);
    if (this.running) await this.running;
  }

  /** Called by the worker timer; integration cases may advance the same durable state directly. */
  async sweep(): Promise<void> {
    this.requireSandbox();
    const { rows } = await this.db.query<StockRow>(`SELECT * FROM ownline_stock_orders
      WHERE status IN ('SUBMITTED','PROCESSING') ORDER BY created_at,id LIMIT 50`);
    for (const order of rows) {
      if (this.stopping) break;
      try {
        await this.advance(order);
      } catch (error) {
        console.error('OwnLine stock order remains pending after provider error', {
          stockOrderId: order.id, code: error instanceof Error ? error.name : 'unknown',
        });
      }
    }
  }

  private async advance(order: StockRow) {
    let providerOrderId = order.provider_order_id;
    if (!providerOrderId) {
      const submitted = await this.provider.purchase(order.connection_id, {
        country: order.country, ...(order.area_code ? { areaCode: order.area_code } : {}), quantity: order.quantity,
      }, `ownline-stock:${order.id}`);
      providerOrderId = submitted.providerOrderId;
      await this.db.query(`UPDATE ownline_stock_orders SET status='PROCESSING',provider_order_id=$2,failure_reason=NULL,updated_at=now()
        WHERE id=$1 AND status IN ('SUBMITTED','PROCESSING') AND (provider_order_id IS NULL OR provider_order_id=$2)`, [order.id, providerOrderId]);
    }
    const result = await this.provider.purchaseStatus(order.connection_id, providerOrderId);
    if (!Number.isInteger(result.delivered) || result.delivered < 0 || result.delivered > order.quantity
      || (result.status === 'FAILED' && !(result.failureReason && result.failureReason.length <= 300))) {
      throw new Error('PC_STOCK_STATUS_INVALID');
    }
    if (result.status === 'PROCESSING') {
      await this.db.query(`UPDATE ownline_stock_orders SET status='PROCESSING',delivered=$2,failure_reason=NULL,updated_at=now()
        WHERE id=$1 AND status IN ('SUBMITTED','PROCESSING') AND provider_order_id=$3`, [order.id, result.delivered, providerOrderId]);
      return;
    }
    await this.db.transaction(async client => {
      const { rows: [current] } = await client.query<StockRow>('SELECT * FROM ownline_stock_orders WHERE id=$1 FOR UPDATE', [order.id]);
      if (!current || current.status === 'SUCCEEDED' || current.status === 'FAILED') return;
      if (result.status === 'FAILED') {
        await client.query(`UPDATE ownline_stock_orders SET status='FAILED',delivered=$2,failure_reason=$3,updated_at=now()
          WHERE id=$1`, [order.id, result.delivered, result.failureReason]);
        return;
      }
      await client.query(`UPDATE ownline_stock_orders SET status='SUCCEEDED',delivered=$2,failure_reason=NULL,updated_at=now()
        WHERE id=$1`, [order.id, result.delivered]);
      await client.query(`INSERT INTO provider_sync_tasks(provider,external_project_id,mode,status,scope_kind,upstream_account_id)
        SELECT a.provider,NULL,'FULL','PENDING','ACCOUNT',a.id FROM upstream_accounts a
        WHERE a.id=$1 AND a.storefront_id='ownline' AND a.agent_id=$2 AND a.owner_kind='AGENT' AND NOT a.historical_only
        ON CONFLICT(provider,upstream_account_id) WHERE scope_kind='ACCOUNT' AND status IN ('PENDING','RUNNING') DO NOTHING`,
      [order.connection_id, order.agent_id]);
    });
  }
}
