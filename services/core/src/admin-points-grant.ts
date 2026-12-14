import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AdminPointsGrantInput } from '@linepool/contracts/admin';
import { Database } from './database.js';
import { Environment } from './environment.js';
import { isLeaseFamily } from './lease-family.js';
import { ApiFailure } from './http.js';
import { compensatePoints, lockPointAccount } from './points-wallet.js';
import { adminPointReplay, pointAudit, pointKey, pointReason, requirePointUser, saveAdminPointResult } from './once/point-support.js';

/** Buyer-facing ledger text; the administrator's reason stays in the audit and idempotency records only. */
export const POINTS_GRANT_DESCRIPTION = '平台发放积分';

/**
 * LinePool and lease-family beta-only manual point grant (ADMIN_POINTS_GRANT_ENABLED, default off) until real payment opens.
 * Reuses the shared wallet and ONCE admin idempotency/audit helpers; ONCE's own adjust() stays untouched.
 */
@Injectable()
export class AdminPointsGrant {
  constructor(private readonly db: Database, private readonly environment: Environment) {}
  get enabled() { return (this.environment.siteId === 'linepool' || isLeaseFamily(this.environment.siteId)) && this.environment.values.ADMIN_POINTS_GRANT_ENABLED; }
  async grant(actorId: string, userId: string, input: AdminPointsGrantInput) {
    if (this.environment.siteId !== 'linepool' && !isLeaseFamily(this.environment.siteId)) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    if (!this.enabled) throw new ApiFailure(403, 'ADMIN_POINTS_GRANT_DISABLED', 'Manual point grants are disabled on this deployment');
    const points = input.points;
    if (!Number.isInteger(points) || points < 1 || points > 10000) throw new ApiFailure(400, 'INVALID_POINTS', 'Points must be an integer from 1 to 10000');
    const reason = pointReason(input.reason);
    if (reason.length > 200) throw new ApiFailure(400, 'REASON_REQUIRED', 'A reason of 2–200 characters is required');
    const key = pointKey(input.idempotencyKey);
    const action = 'USER_POINTS_GRANT', payload = { action, targetId: userId, points, reason, actorId };
    return this.db.transaction(async client => {
      const prior = await adminPointReplay(client, actorId, action, key, payload); if (prior) return prior.result;
      await requirePointUser(client, userId);
      // Restricted (disabled) accounts never receive grants: a disabled buyer cannot spend them, and enabling
      // the account again is a separate, audited decision.
      const account = await lockPointAccount(client, userId, false);
      const entry = await compensatePoints(client, account, { points, actorId, reason: POINTS_GRANT_DESCRIPTION, businessId: randomUUID() });
      const result = { userId, points, availablePoints: entry.balance_after, frozenPoints: entry.frozen_after };
      await saveAdminPointResult(client, actorId, action, key, userId, payload, result);
      await pointAudit(client, actorId, action, userId, reason, { ...result, reason });
      return result;
    });
  }
}
