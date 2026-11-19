import { Injectable } from '@nestjs/common';
import type { OwnlineQuota } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { ApiFailure } from '../http.js';
import { PcHttpFailure, PcHttpProvider } from '../pc/http-provider.js';
import type { PingCodeSmsQuota } from '../providers/pingcode-adapter.js';
import { quotaForNumber, type SqlClient } from './commerce-common.js';

/** Save a PinClode SMS quota reading; an older reading never replaces a newer one. Shared by the Worker and the API. */
export async function saveSmsQuota(client: SqlClient, numberId: string, quota: PingCodeSmsQuota) {
  await client.query(`INSERT INTO ownline_quota_snapshots(number_id,state,total,remaining,source,checked_at)
    VALUES($1,$2,$3,$4,'pc',$5) ON CONFLICT(number_id) DO UPDATE SET state=EXCLUDED.state,total=EXCLUDED.total,
      remaining=EXCLUDED.remaining,source='pc',checked_at=EXCLUDED.checked_at
    WHERE ownline_quota_snapshots.checked_at<=EXCLUDED.checked_at`,
  [numberId, quota.state, quota.total, quota.remaining, quota.queriedAt]);
}

const MIN_INTERVAL_MS = 30_000;

/**
 * Buyer-initiated quota check for one rented number: reads PinClode's number detail (its cached usage) with the
 * owning connection's application token. At most one upstream call per number every 30 seconds.
 */
@Injectable()
export class OwnlineQuotaRefresh {
  private readonly lastCall = new Map<string, number>();

  constructor(private readonly db: Database, private readonly http: PcHttpProvider) {}

  async refresh(userId: string, leaseId: string): Promise<{ quota: OwnlineQuota; result: 'UPDATED' | 'NO_DATA' | 'TOO_SOON' }> {
    const { rows: [row] } = await this.db.query<{ number_id: string; provider: string; access_token: string | null;
      external_number_id: string | null; auth_status: string }>(`SELECT n.id AS number_id,a.provider,a.access_token,a.auth_status,
        b.external_number_id FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
        JOIN upstream_accounts a ON a.id=n.upstream_account_id
        LEFT JOIN provider_resource_bindings b ON b.number_id=n.id AND b.provider=a.provider
        WHERE l.id=$1 AND l.user_id=$2 AND l.status<>'RELEASED'`, [leaseId, userId]);
    if (!row) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    const current = () => quotaForNumber(this.db, row.number_id, row.provider);
    if (row.provider !== 'pingcode') return { quota: await current(), result: 'NO_DATA' };

    const now = Date.now();
    if (now - (this.lastCall.get(row.number_id) ?? 0) < MIN_INTERVAL_MS) return { quota: await current(), result: 'TOO_SOON' };
    this.lastCall.set(row.number_id, now);
    if (this.lastCall.size > 5000) for (const [key, at] of this.lastCall) if (now - at > MIN_INTERVAL_MS) this.lastCall.delete(key);

    if (row.auth_status !== 'ACTIVE' || !row.access_token || !row.external_number_id) {
      throw new ApiFailure(503, 'QUOTA_UNAVAILABLE', 'Quota cannot be checked right now');
    }
    let reading: PingCodeSmsQuota | null;
    try {
      reading = await this.http.numberSmsQuota(row.access_token, row.external_number_id);
    } catch (error) {
      // 401: the Worker refreshes the token on its next cycle; anything else is a transient upstream problem.
      if (error instanceof PcHttpFailure) throw new ApiFailure(503, 'QUOTA_UNAVAILABLE', 'Quota cannot be checked right now');
      throw error;
    }
    if (!reading) return { quota: await current(), result: 'NO_DATA' };
    await saveSmsQuota(this.db, row.number_id, reading);
    return { quota: await current(), result: 'UPDATED' };
  }
}
