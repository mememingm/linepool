import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  ownlinePurchaseOrderSchema, ownlinePurchasePlanSchema, ownlinePurchaseQuoteSchema,
  type OwnlinePurchaseOrder, type OwnlinePurchaseOrderInput, type OwnlinePurchaseQuoteInput,
} from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { PcHttpFailure, PcHttpProvider } from '../pc/http-provider.js';
import { OwnlineAgentInventory } from './agent-inventory.js';
import { isLeaseFamily } from '../lease-family.js';

type AgentIdentity = { id: string; authKind: 'LOCAL' | 'PINCLODE'; agentId: string | null };
type Connection = { id: string; provider: string; access_token: string | null; access_expires_at: Date | null; auth_status: string };

const pageSchema = z.object({ nextCursor: z.string().nullable().optional(), hasMore: z.boolean().optional() });
const listItemSchema = ownlinePurchaseOrderSchema.pick({ orderId: true, planId: true, status: true, quantity: true, deliveredCount: true, createdAt: true });

/**
 * PinClode「一键买号托管」for an agent (the official shop is an agent too), using that agent's own PinClode connection.
 * PinClode decides price, stock and balance, charges the agent's PinClode account and writes the cards; OwnLine keeps
 * no copy of orders or money. Once numbers are delivered the connection is re-synced so they reach the shop's stock.
 * Auto-renewal is the account owner's business on PinClode and is not exposed here.
 */
@Injectable()
export class OwnlineNumberPurchases {
  constructor(private readonly db: Database, private readonly environment: Environment, private readonly http: PcHttpProvider,
    private readonly inventory: OwnlineAgentInventory) {}

  private async connection(user: AgentIdentity): Promise<Connection> {
    if (user.authKind !== 'PINCLODE' || !user.agentId) {
      throw new ApiFailure(403, 'PC_AGENT_REQUIRED', 'A trusted PinClode agent login is required');
    }
    const { rows: [connection] } = await this.db.query<Connection>(`SELECT a.id,a.provider,a.access_token,a.access_expires_at,a.auth_status
      FROM upstream_accounts a
      JOIN agents g ON g.id=a.agent_id AND g.user_id=$1 AND g.status='ACTIVE'
      JOIN users u ON u.id=g.user_id AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
      JOIN pc_agent_identities i ON i.user_id=u.id AND i.agent_id=g.id AND i.site_id=a.storefront_id
        AND i.application_id=a.application_id AND i.issuer=a.issuer AND i.subject=a.subject
      WHERE a.storefront_id=current_setting('app.site_id') AND a.agent_id=$2 AND a.owner_kind='AGENT' AND a.provider=$3 AND a.status='ACTIVE'
        AND NOT a.historical_only${this.environment.siteId === 'duplex'
          ? " AND a.connection_purpose IS DISTINCT FROM 'USIMBOX_HOSTING' AND NOT EXISTS (SELECT 1 FROM duplex_usimbox_hosting_claims hc WHERE hc.connection_id=a.id)"
          : ''}
      ORDER BY a.created_at DESC,a.id LIMIT 1`, [user.id, user.agentId, this.environment.pcProvider]);
    if (!connection) throw new ApiFailure(409, 'PC_CONNECTION_REQUIRED', 'Connect a trusted OwnLine PinClode agent account first');
    if (connection.provider !== 'pingcode') throw new ApiFailure(409, 'PURCHASE_UNAVAILABLE', 'One-click purchase needs the real PinClode connection');
    if (connection.auth_status === 'REAUTH_REQUIRED') throw new ApiFailure(409, 'PC_REAUTH_REQUIRED', 'Sign in with PinClode again');
    // The Worker renews tokens ahead of expiry; a token about to lapse is left to it rather than raced here.
    if (connection.auth_status !== 'ACTIVE' || !connection.access_token || !connection.access_expires_at
      || connection.access_expires_at.getTime() < Date.now() + 15000) {
      throw new ApiFailure(409, 'PC_CONNECTION_REFRESHING', 'The PinClode connection is renewing, try again in a moment');
    }
    return connection;
  }

  /** PinClode errors keep their codes; a lost or 5xx answer is reported as unknown so the caller retries with the same key. */
  private async call<T>(connection: Connection, path: string, schema: z.ZodType<T>, options: Parameters<PcHttpProvider['numberPurchase']>[2] = {}): Promise<T> {
    let body: unknown;
    try {
      body = await this.http.numberPurchase(connection.access_token!, path, options);
    } catch (failure) {
      if (!(failure instanceof PcHttpFailure)) throw failure;
      if (failure.status === 401) {
        // Ask the Worker to renew now; the agent retries in a moment.
        await this.db.query(`UPDATE upstream_accounts SET access_expires_at=LEAST(access_expires_at,now()) WHERE id=$1`, [connection.id]);
        throw new ApiFailure(409, 'PC_CONNECTION_REFRESHING', 'The PinClode connection is renewing, try again in a moment');
      }
      if (failure.status === 429) throw new ApiFailure(429, 'RATE_LIMITED', 'Too many requests, wait a moment');
      if (failure.outcome === 'REJECTED' && failure.status) {
        const status = failure.status === 403 || failure.status === 404 || failure.status === 409 || failure.status === 400 ? failure.status : 409;
        throw new ApiFailure(status, failure.reason, 'PinClode refused the purchase request');
      }
      throw new ApiFailure(502, 'PURCHASE_RESULT_UNKNOWN', 'PinClode did not answer; retry with the same key');
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new ApiFailure(502, 'PC_RESPONSE_INVALID', 'PinClode returned an unexpected response');
    return parsed.data;
  }

  async plans(user: AgentIdentity) {
    const connection = await this.connection(user);
    const plans = await this.call(connection, '/plans', z.object({ data: z.array(ownlinePurchasePlanSchema) }));
    return { plans: plans.data };
  }

  async quote(user: AgentIdentity, input: OwnlinePurchaseQuoteInput) {
    const connection = await this.connection(user);
    return this.call(connection, '/quotes', ownlinePurchaseQuoteSchema, { body: { planId: input.planId, quantity: input.quantity } });
  }

  async order(user: AgentIdentity, input: OwnlinePurchaseOrderInput, key: string) {
    if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(key)) throw new ApiFailure(400, 'IDEMPOTENCY_KEY_INVALID', 'Idempotency-Key is required');
    const connection = await this.connection(user);
    // PinClode isolates keys per application and user; prefix so a key can never collide with another OwnLine caller.
    return this.call(connection, '/orders', ownlinePurchaseOrderSchema, { body: { quoteId: input.quoteId }, idempotencyKey: `ol-${key}`.slice(0, 120), accepted: [200, 201, 202] });
  }

  async orders(user: AgentIdentity, cursor: string | undefined) {
    const connection = await this.connection(user);
    const query: Record<string, string> = { limit: '25' };
    if (cursor) query.cursor = cursor;
    const page = await this.call(connection, '/orders', z.object({ data: z.array(listItemSchema), page: pageSchema }), { query });
    return { items: page.data, nextCursor: page.page.hasMore === false ? null : page.page.nextCursor ?? null };
  }

  async detail(user: AgentIdentity, orderId: string): Promise<OwnlinePurchaseOrder> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) throw new ApiFailure(404, 'PURCHASE_ORDER_NOT_FOUND', 'Order not found');
    const connection = await this.connection(user);
    const order = await this.call(connection, `/orders/${orderId}`, ownlinePurchaseOrderSchema);
    // Delivered numbers live in the agent's PinClode account now: pull them into the shop's stock without waiting
    // for the periodic snapshot (a repeat just reports the sync already queued).
    if (order.deliveredCount > 0) await this.inventory.syncNow(user).catch(() => undefined);
    return order;
  }
}
