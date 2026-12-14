import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { OwnlineQuota } from '@westripa/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { isLeaseFamily } from '../lease-family.js';
import { ApiFailure } from '../http.js';
import { OwnlinePcProvider, type OwnlinePurchaseInput, type OwnlinePurchaseStatus, type OwnlineTopUpResult } from './pc-provider.js';

// Preserve the established OWNLINE_MOCK_* setting names for the shared OwnLine business module.
type MockSettings = Environment['values'] & {
  OWNLINE_MOCK_STOCK_SCENARIO?: 'SUCCESS' | 'FAILURE' | 'SLOW';
  OWNLINE_MOCK_QUOTA_SCENARIO?: 'normal' | 'exhausted' | 'unknown';
};
type TrustedConnection = {
  id: string;
  agent_id: string;
  external_account_id: string;
  status: string;
  auth_status: string;
  capabilities: string[];
  enabled_capabilities: string[];
};
type StockOperationPayload = {
  connectionId: string;
  externalAccountId: string;
  idempotencyKey: string;
  input: { country: 'us'; areaCode: string | null; quantity: number };
};
type TopUpOperationPayload = {
  connectionId: string;
  externalAccountId: string;
  externalNumberId: string;
  numberId: string;
  idempotencyKey: string;
  size: 100 | 300 | 500;
};
type OperationRow = { scenario: 'SUCCESS' | 'FAILURE'; ready_at: Date; payload: unknown; same?: boolean; due?: boolean };
type BoundNumber = { id: string; external_number_id: string; external_account_id: string };

const idempotencyRef = (siteId: string, kind: 'STOCK' | 'TOP_UP', connectionId: string, key: string) =>
  `${siteId}-${kind.toLowerCase()}:${createHash('sha256').update(`${connectionId}\u0000${key}`).digest('hex')}`;

/** Local, durable OwnLine provider facts. It never creates local phone_numbers rows. */
@Injectable()
export class MockOwnlinePcProvider extends OwnlinePcProvider {
  constructor(private readonly db: Database, private readonly environment: Environment) { super(); }

  requireSandbox() {
    const values = this.environment.values;
    if (!isLeaseFamily(this.environment.siteId) || values.PC_MODE !== 'mock' || values.NODE_ENV === 'production' || !values.LOCAL_SANDBOX) {
      throw new ApiFailure(503, 'PC_MOCK_UNAVAILABLE', 'OwnLine mock PC operations require the isolated local sandbox');
    }
  }

  private async trustedConnection(client: PoolClient, connectionId: string): Promise<TrustedConnection> {
    const { rows: [connection] } = await client.query<TrustedConnection>(`SELECT a.id,a.agent_id,a.external_account_id,a.status,a.auth_status,
        a.capabilities,a.enabled_capabilities
      FROM upstream_accounts a
      JOIN agents g ON g.id=a.agent_id AND g.status='ACTIVE'
      JOIN users u ON u.id=g.user_id AND u.auth_kind='PINCLODE' AND u.account_status='ACTIVE'
      JOIN pc_agent_identities i ON i.user_id=u.id AND i.agent_id=g.id AND i.site_id=a.storefront_id
        AND i.application_id=a.application_id AND i.issuer=a.issuer AND i.subject=a.subject
      WHERE a.id=$1 AND a.storefront_id=$4 AND a.provider='pingcode-mock' AND a.owner_kind='AGENT'
        AND NOT a.historical_only AND a.status='ACTIVE' AND a.application_id=$2 AND a.issuer=$3
      FOR SHARE OF a,g,u,i`, [connectionId, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, this.environment.siteId]);
    if (!connection) throw new ApiFailure(404, 'PC_CONNECTION_NOT_FOUND', 'The trusted OwnLine agent connection is unavailable');
    return connection;
  }

  private async boundNumber(client: PoolClient, connectionId: string, numberId: string): Promise<BoundNumber> {
    const { rows: [number] } = await client.query<BoundNumber>(`SELECT n.id,b.external_number_id,a.external_account_id
      FROM phone_numbers n JOIN upstream_accounts a ON a.id=n.upstream_account_id
      JOIN provider_resource_bindings b ON b.number_id=n.id AND b.provider=a.provider
      JOIN pc_mock_resources r ON r.external_number_id=b.external_number_id AND r.site_id=$3
        AND r.application_id=a.application_id AND r.issuer=a.issuer AND r.external_account_id=a.external_account_id
      WHERE n.id=$1 AND a.id=$2 AND a.storefront_id=$3 AND a.provider='pingcode-mock'
        AND a.owner_kind='AGENT' AND NOT a.historical_only`, [numberId, connectionId, this.environment.siteId]);
    if (!number) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'The number is not available on this connection');
    return number;
  }

  private async assertIdempotentOperation(client: PoolClient, kind: 'STOCK' | 'TOP_UP', ref: string,
    payload: StockOperationPayload | TopUpOperationPayload, scenario: 'SUCCESS' | 'FAILURE', delaySeconds: number) {
    await client.query(`INSERT INTO ownline_mock_operations(kind,ref,scenario,ready_at,payload)
      VALUES($1,$2,$3,now()+make_interval(secs=>$4::int),$5::jsonb) ON CONFLICT(kind,ref) DO NOTHING`,
    [kind, ref, scenario, delaySeconds, JSON.stringify(payload)]);
    const { rows: [operation] } = await client.query<OperationRow>(`SELECT scenario,ready_at,payload,payload=$3::jsonb AS same
      FROM ownline_mock_operations WHERE kind=$1 AND ref=$2 FOR UPDATE`, [kind, ref, JSON.stringify(payload)]);
    if (!operation || !operation.same) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was used for a different provider operation');
    return operation;
  }

  async purchase(connectionId: string, input: OwnlinePurchaseInput, idempotencyKey: string) {
    this.requireSandbox();
    if (typeof idempotencyKey !== 'string' || !/^[\x20-\x7e]{1,120}$/.test(idempotencyKey)) {
      throw new ApiFailure(400, 'IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key is required');
    }
    if (input.country !== 'us' || !Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 20
      || (input.areaCode !== undefined && !/^[2-9]\d{2}$/.test(input.areaCode))) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid stock request');
    }
    return this.db.transaction(async client => {
      const connection = await this.trustedConnection(client, connectionId);
      const ref = idempotencyRef(this.environment.siteId, 'STOCK', connectionId, idempotencyKey);
      const request: StockOperationPayload = { connectionId, externalAccountId: connection.external_account_id, idempotencyKey,
        input: { country: input.country, areaCode: input.areaCode ?? null, quantity: input.quantity } };
      const { rows: [prior] } = await client.query<OperationRow>(`SELECT scenario,ready_at,payload,payload=$3::jsonb AS same
        FROM ownline_mock_operations WHERE kind='STOCK' AND ref=$1 AND payload->>'connectionId'=$2 FOR UPDATE`,
      [ref, connectionId, JSON.stringify(request)]);
      if (prior) {
        if (!prior.same) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was used for a different provider operation');
        return { providerOrderId: ref, status: 'PROCESSING' as const };
      }
      if (connection.auth_status !== 'ACTIVE' || !connection.capabilities.includes('NUMBER_LEASE')
        || !connection.enabled_capabilities.includes('NUMBER_LEASE')) {
        throw new ApiFailure(409, 'PC_CONNECTION_UNAVAILABLE', 'The agent connection is not ready for whole-number operations');
      }
      const configured = (this.environment.values as MockSettings).OWNLINE_MOCK_STOCK_SCENARIO ?? 'SUCCESS';
      if (!['SUCCESS', 'FAILURE', 'SLOW'].includes(configured)) throw new ApiFailure(503, 'PC_MOCK_UNAVAILABLE', 'Invalid mock stock scenario');
      const scenario = configured === 'FAILURE' ? 'FAILURE' : 'SUCCESS';
      const delaySeconds = configured === 'SLOW' ? 120 : 30;
      await this.assertIdempotentOperation(client, 'STOCK', ref, request, scenario, delaySeconds);
      return { providerOrderId: ref, status: 'PROCESSING' as const };
    });
  }

  async purchaseStatus(connectionId: string, providerOrderId: string): Promise<OwnlinePurchaseStatus> {
    this.requireSandbox();
    return this.db.transaction(async client => {
      const connection = await this.trustedConnection(client, connectionId);
      const { rows: [operation] } = await client.query<OperationRow>(`SELECT scenario,ready_at,payload,(ready_at<=now()) AS due
        FROM ownline_mock_operations WHERE kind='STOCK' AND ref=$1 AND payload->>'connectionId'=$2 FOR UPDATE`,
      [providerOrderId, connectionId]);
      if (!operation) throw new ApiFailure(404, 'PROVIDER_ORDER_NOT_FOUND', 'The provider order is unavailable on this connection');
      const payload = operation.payload as StockOperationPayload;
      if (payload.externalAccountId !== connection.external_account_id) {
        throw new ApiFailure(404, 'PROVIDER_ORDER_NOT_FOUND', 'The provider order is unavailable on this connection');
      }
      if (!operation.due) return { status: 'PROCESSING', delivered: 0, failureReason: null };
      if (operation.scenario === 'FAILURE') return { status: 'FAILED', delivered: 0, failureReason: 'MOCK_STOCK_FAILURE' };
      await this.insertStockResources(client, connection, providerOrderId, payload);
      return { status: 'SUCCEEDED', delivered: payload.input.quantity, failureReason: null };
    });
  }

  private async insertStockResources(client: PoolClient, connection: TrustedConnection, providerOrderId: string, payload: StockOperationPayload) {
    const { rows: [region] } = await client.query<{ id: string }>("SELECT id FROM regions WHERE id='us'");
    if (!region) throw new ApiFailure(503, 'PC_MOCK_UNAVAILABLE', 'The US region is not seeded');
    const areas = ['213', '415', '646', '305', '512'];
    for (let index = 0; index < payload.input.quantity; index++) {
      const externalNumberId = `${providerOrderId}:number:${index + 1}`;
      let inserted = false;
      for (let attempt = 0; attempt < 1024 && !inserted; attempt++) {
        const bits = createHash('sha256').update(`${connection.id}:${providerOrderId}:${index}:${attempt}`).digest();
        const areaCode = payload.input.areaCode ?? areas[bits[0]! % areas.length]!;
        const exchange = String(200 + (bits.readUInt16BE(1) % 800));
        const line = String(bits.readUInt16BE(3) % 10000).padStart(4, '0');
        const phoneNumber = `+1${areaCode}${exchange}${line}`;
        const result = await client.query<{ external_number_id: string; phone_number: string; external_account_id: string }>(`INSERT INTO pc_mock_resources(
            site_id,application_id,issuer,external_account_id,external_number_id,phone_number,region_id,external_project_id,platform_id,
            capabilities,source_available,resource_expires_at)
          VALUES($7,$1,$2,$3,$4,$5,$6,NULL,NULL,ARRAY['NUMBER_LEASE']::text[],true,now()+interval '90 days')
          ON CONFLICT DO NOTHING RETURNING external_number_id,phone_number,external_account_id`,
        [this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, connection.external_account_id,
          externalNumberId, phoneNumber, region.id, this.environment.siteId]);
        if (result.rowCount) { inserted = true; continue; }
        const { rows: [existing] } = await client.query<{ external_number_id: string; phone_number: string; external_account_id: string }>(
          'SELECT external_number_id,phone_number,external_account_id FROM pc_mock_resources WHERE external_number_id=$1', [externalNumberId]);
        if (existing) {
          // A retry after a phone collision may pick a different phone; the persisted resource identity is authoritative.
          if (existing.external_account_id !== connection.external_account_id) {
            throw new ApiFailure(409, 'PC_RESOURCE_CONFLICT', 'Mock resource identity is already owned by another connection');
          }
          inserted = true;
        }
      }
      if (!inserted) throw new ApiFailure(503, 'PC_MOCK_UNAVAILABLE', 'Could not allocate a unique mock number');
    }
  }

  async quota(connectionId: string, numberId: string): Promise<OwnlineQuota> {
    this.requireSandbox();
    return this.db.transaction(async client => {
      const connection = await this.trustedConnection(client, connectionId);
      const number = await this.boundNumber(client, connectionId, numberId);
      return this.updateQuotaSnapshot(client, connection, number);
    });
  }

  async topUp(connectionId: string, numberId: string, size: 100 | 300 | 500, idempotencyKey: string): Promise<OwnlineTopUpResult> {
    this.requireSandbox();
    if (![100, 300, 500].includes(size) || typeof idempotencyKey !== 'string' || !/^[\x20-\x7e]{1,120}$/.test(idempotencyKey)) {
      throw new ApiFailure(400, 'IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key is required');
    }
    return this.db.transaction(async client => {
      const connection = await this.trustedConnection(client, connectionId);
      const number = await this.boundNumber(client, connectionId, numberId);
      const ref = idempotencyRef(this.environment.siteId, 'TOP_UP', connectionId, idempotencyKey);
      const request: TopUpOperationPayload = { connectionId, externalAccountId: connection.external_account_id,
        externalNumberId: number.external_number_id, numberId, idempotencyKey, size };
      const { rows: [prior] } = await client.query<OperationRow>(`SELECT scenario,ready_at,payload,payload=$2::jsonb AS same
        FROM ownline_mock_operations WHERE kind='TOP_UP' AND ref=$1 FOR UPDATE`, [ref, JSON.stringify(request)]);
      let operation: OperationRow;
      if (prior) {
        if (!prior.same || prior.scenario !== 'SUCCESS') throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was used for a different top-up');
        operation = prior;
      } else {
        if (connection.auth_status !== 'ACTIVE' || !connection.capabilities.includes('NUMBER_LEASE')
          || !connection.enabled_capabilities.includes('NUMBER_LEASE')) {
          throw new ApiFailure(409, 'PC_CONNECTION_UNAVAILABLE', 'The agent connection is not ready for whole-number operations');
        }
        operation = await this.assertIdempotentOperation(client, 'TOP_UP', ref, request, 'SUCCESS', 10);
      }
      const due = new Date(operation.ready_at).getTime() <= Date.now();
      if (due) await this.updateQuotaSnapshot(client, connection, number);
      return { providerRef: ref, status: due ? 'APPLIED' : 'PENDING', failureReason: null };
    });
  }

  private async updateQuotaSnapshot(client: PoolClient, connection: TrustedConnection, number: BoundNumber): Promise<OwnlineQuota> {
    const scenario = (this.environment.values as MockSettings).OWNLINE_MOCK_QUOTA_SCENARIO ?? 'normal';
    if (!['normal', 'exhausted', 'unknown'].includes(scenario)) throw new ApiFailure(503, 'PC_MOCK_UNAVAILABLE', 'Invalid mock quota scenario');
    let total: number | null = null;
    let remaining: number | null = null;
    let state: OwnlineQuota['state'];
    if (scenario === 'unknown') state = 'UNKNOWN';
    else {
      const { rows: [usage] } = await client.query<{ received: number; topped_up: number }>(`SELECT
          (SELECT count(*)::int FROM pc_mock_messages m JOIN pc_mock_resources r ON r.external_number_id=m.external_number_id
            WHERE r.site_id=$6 AND r.application_id=$1 AND r.issuer=$2 AND r.external_account_id=$3
              AND r.external_number_id=$4 AND m.occurred_at<=now()) AS received,
          (SELECT COALESCE(sum((op.payload->>'size')::int),0)::int FROM ownline_mock_operations op
            WHERE op.kind='TOP_UP' AND op.scenario='SUCCESS' AND op.ready_at<=now()
              AND op.payload->>'connectionId'=$5 AND op.payload->>'externalNumberId'=$4) AS topped_up`,
      [this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER, connection.external_account_id,
        number.external_number_id, connection.id, this.environment.siteId]);
      const additions = usage?.topped_up ?? 0;
      total = 100 + additions;
      const baseRemaining = scenario === 'exhausted' ? 0 : Math.max(0, 100 - (usage?.received ?? 0));
      remaining = baseRemaining + additions;
      state = remaining === 0 ? 'EXHAUSTED' : 'OK';
    }
    const { rows: [snapshot] } = await client.query<{ checked_at: Date }>(`INSERT INTO ownline_quota_snapshots(number_id,state,total,remaining,source,checked_at)
      VALUES($1,$2,$3,$4,'mock',now()) ON CONFLICT(number_id) DO UPDATE SET state=EXCLUDED.state,total=EXCLUDED.total,
        remaining=EXCLUDED.remaining,source='mock',checked_at=now() RETURNING checked_at`, [number.id, state, total, remaining]);
    return { state, total, remaining, updatedAt: snapshot!.checked_at.toISOString(), source: 'mock' };
  }
}
