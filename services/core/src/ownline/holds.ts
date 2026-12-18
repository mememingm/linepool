import { Injectable, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { OwnlineHold } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import {
  alternativeNumbers, availableNumber, lockCommerceResources, quotaForNumber, retailPoolSql,
} from './commerce-common.js';
import { offerPlans } from './term-pricing.js';
import { capabilityOffers } from '../duplex/capabilities.js';
import { OwnlineAnalytics } from './analytics.js';
import { businessFailureCode, track } from './commerce-analytics.js';

type HoldRow = { id: string; number_id: string; phone_number: string; provider: string; expires_at: Date };

const holdSelect = `SELECT held.id,held.number_id,n.phone_number,a.provider,held.expires_at
  FROM ownline_number_locks held JOIN phone_numbers n ON n.id=held.number_id
  JOIN upstream_accounts a ON a.id=n.upstream_account_id`;

@Injectable()
export class OwnlineHolds {
  constructor(private readonly db: Database, private readonly environment: Environment,
    @Optional() private readonly analytics?: OwnlineAnalytics) {}

  private async holdView(client: Pick<PoolClient, 'query'>, shopId: string | null, row: HoldRow): Promise<OwnlineHold> {
    const [plans, quota] = await Promise.all([
      offerPlans(client, shopId, row.number_id),
      quotaForNumber(client, row.number_id, row.provider),
    ]);
    return {
      id: row.id,
      numberId: row.number_id,
      number: row.phone_number,
      area: row.phone_number.slice(2, 5),
      expiresAt: row.expires_at.toISOString(),
      plans,
      quota,
      // Duplex sells capability tiers on top of the plan price; filter unsupported tiers per number's upstream plan.
      ...(this.environment.siteId === 'duplex' ? { capabilities: await capabilityOffers(client, shopId, row.number_id) } : {}),
    };
  }

  private async taken(client: Pick<PoolClient, 'query'>, shopId: string | null, numberId: string): Promise<never> {
    const { rows: [number] } = await client.query<{ phone_number: string }>('SELECT phone_number FROM phone_numbers WHERE id=$1', [numberId]);
    throw new ApiFailure(409, 'NUMBER_TAKEN', 'Number is no longer available',
      { alternatives: number ? await alternativeNumbers(client, shopId, number.phone_number.slice(2, 5), this.environment.siteId === 'duplex') : [] });
  }

  /** `shopId` is the selling shop of the request host; the number must be listed by that shop. */
  async create(userId: string, shopId: string | null, numberId: string): Promise<OwnlineHold> {
    try {
      const hold = await this.reserve(userId, shopId, numberId);
      // A repeat request for the same number returns the same lock id, so the event is stored once per hold.
      await track(this.analytics, 'number_hold', userId, { success: true }, { key: hold.id });
      return hold;
    } catch (error) {
      await track(this.analytics, 'number_hold', userId, { success: false, reason: businessFailureCode(error) });
      throw error;
    }
  }

  private async reserve(userId: string, shopId: string | null, numberId: string): Promise<OwnlineHold> {
    return this.db.transaction(async client => {
      // Same lock order as purchase: user row, then the user and number advisory keys.
      const { rows: [buyer] } = await client.query<{ auth_kind: string; account_status: string }>(
        'SELECT auth_kind,account_status FROM users WHERE id=$1 FOR UPDATE', [userId]);
      if (!buyer || buyer.auth_kind !== 'LOCAL') {
        throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active local self-service account is required');
      }
      if (buyer.account_status !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', 'Account is not active');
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
      await lockCommerceResources(client, userId, numberId);
      await client.query('DELETE FROM ownline_number_locks WHERE expires_at<=now() AND (number_id=$1 OR user_id=$2)', [numberId, userId]);
      const { rows: [current] } = await client.query<HoldRow>(`${holdSelect}
        WHERE held.user_id=$1 AND held.expires_at>now() FOR UPDATE OF held`, [userId]);
      const requirePricedView = async (row: HoldRow) => {
        const view = await this.holdView(client, shopId, row);
        if (!view.plans.length) throw new ApiFailure(409, 'PLAN_UNAVAILABLE', 'No purchasable plan is available for this number');
        return view;
      };
      // A repeat for the same number keeps the original expiry (P6) instead of extending the lock.
      if (current?.number_id === numberId) {
        if (!await availableNumber(client, shopId, numberId, this.environment.siteId === 'duplex', userId)) return this.taken(client, shopId, numberId);
        return requirePricedView(current);
      }
      const number = await availableNumber(client, shopId, numberId, this.environment.siteId === 'duplex', userId);
      if (!number) {
        const { rowCount } = await client.query(`SELECT 1 FROM phone_numbers n JOIN shops s ON s.connection_id=n.upstream_account_id
          JOIN upstream_accounts a ON a.id=n.upstream_account_id
          WHERE n.id=$1 AND s.id=$2::uuid AND s.site_id=$3 AND ${retailPoolSql(this.environment.siteId === 'duplex')}`, [numberId, shopId, this.environment.siteId]);
        if (!rowCount) throw new ApiFailure(404, 'NUMBER_NOT_FOUND', 'Number is not available');
        return this.taken(client, shopId, numberId);
      }
      // A new hold for this buyer replaces the previous one instead of leaving two locks.
      await client.query('DELETE FROM ownline_number_locks WHERE user_id=$1', [userId]);
      // Retain OWNLINE_LOCK_MINUTES as the established shared lease-family setting.
      const { rows: [created] } = await client.query<HoldRow>(`INSERT INTO ownline_number_locks(id,user_id,number_id,created_at,expires_at)
        VALUES(gen_random_uuid(),$1,$2,now(),now()+$3::int*interval '1 minute')
        RETURNING id,number_id,
          (SELECT phone_number FROM phone_numbers WHERE id=$2) AS phone_number,
          (SELECT a.provider FROM phone_numbers n JOIN upstream_accounts a ON a.id=n.upstream_account_id WHERE n.id=$2) AS provider,
          expires_at`, [userId, numberId, this.environment.values.OWNLINE_LOCK_MINUTES]);
      if (!created) throw new Error('OwnLine hold insert did not return a row');
      return requirePricedView(created);
    });
  }

  async current(userId: string, shopId: string | null): Promise<OwnlineHold | null> {
    return this.db.transaction(async client => {
      const { rows: [row] } = await client.query<HoldRow>(`${holdSelect}
        WHERE held.user_id=$1 AND held.expires_at>now()`, [userId]);
      if (!row) return null;
      if (this.environment.siteId === 'duplex' && !await availableNumber(client, shopId, row.number_id, true, userId)) return null;
      return this.holdView(client, shopId, row);
    });
  }

  async release(userId: string, holdId: string) {
    const { rowCount } = await this.db.query('DELETE FROM ownline_number_locks WHERE id=$1 AND user_id=$2', [holdId, userId]);
    return { released: rowCount === 1 };
  }
}
