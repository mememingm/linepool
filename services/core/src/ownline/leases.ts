import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { DuplexCapabilityCode, OwnlineHoldOptions, OwnlineLease, OwnlineLeaseDetail, OwnlineQuota, OwnlineRenewalOptions, OwnlineUpstreamHealth } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { plansForNumber, retailLeaseSql, shopHasPlanSql } from './commerce-common.js';
import { capabilityOffers, includesCapability, leaseCapability } from '../duplex/capabilities.js';

type LeaseRow = {
  id: string; user_id: string; number_id: string; phone_number: string; provider: string; status: OwnlineLease['status'];
  started_at: Date; expires_at: Date; hold_until: Date; unread: number; message_count: number; plan_available: boolean;
  source_missing: boolean; resource_status: string; resource_expires_at: Date | null;
  quota_state: OwnlineQuota['state'] | null; quota_total: number | null; quota_remaining: number | null;
  quota_checked_at: Date | null; quota_source: OwnlineQuota['source'] | null;
  capability_tier?: DuplexCapabilityCode | null;
  lease_source?: 'PURCHASE' | 'TEAM_ASSIGN' | 'USIMBOX_HOSTING' | null;
  hosting_claim_id?: string | null;
  pc_mms_supported?: boolean | null;
  pc_voice_supported?: boolean | null;
  hosting_mms_active?: boolean | null;
  hosting_voice_active?: boolean | null;
};

function leaseUpstreamHealth(row: Pick<LeaseRow, 'source_missing' | 'resource_status' | 'resource_expires_at'>): OwnlineUpstreamHealth {
  if (row.source_missing) return 'MISSING';
  if (row.resource_status !== 'ONLINE') return 'OFFLINE';
  if (row.resource_expires_at !== null && row.resource_expires_at.getTime() <= Date.now()) return 'EXPIRED';
  return 'HEALTHY';
}

function quotaFromLeaseRow(row: LeaseRow): OwnlineQuota {
  if (!row.quota_state || !row.quota_checked_at || !row.quota_source) {
    return { state: 'UNKNOWN', total: null, remaining: null, updatedAt: null, source: row.provider === 'pingcode-mock' ? 'mock' : 'pc' };
  }
  return {
    state: row.quota_state,
    total: row.quota_total,
    remaining: row.quota_remaining,
    updatedAt: row.quota_checked_at.toISOString(),
    source: row.quota_source,
  };
}

const leaseFields = (includeCapability: boolean) => `l.id,l.user_id,l.number_id,n.phone_number,a.provider,
  n.source_missing,n.resource_status,n.resource_expires_at,
  CASE WHEN l.status='RELEASED' OR (l.hold_until<=now() ${includeCapability ? "AND l.lease_source<>'USIMBOX_HOSTING' AND l.hosting_claim_id IS NULL" : ''}) THEN 'RELEASED'
    WHEN l.status='HELD' OR l.expires_at<=now() THEN 'HELD' ELSE 'ACTIVE' END AS status,
  l.started_at,l.expires_at,l.hold_until,
  ${includeCapability ? `l.capability_tier,l.lease_source,l.hosting_claim_id,n.pc_mms_supported,n.pc_voice_supported,
  ((l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND h.id IS NOT NULL AND h.status='DELIVERED'
    AND ((l.lease_source='USIMBOX_HOSTING' AND h.user_id=l.user_id AND h.team_id IS NULL)
      OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.team_id=l.official_team_id))
    AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
    AND h.mms_purchased AND COALESCE(h.mms_paid_until, h.paid_until)>now()
    AND h.native_mms_status='SUPPORTED' AND n.pc_mms_supported=true
    AND (h.native_valid_until IS NULL OR h.native_valid_until>now())) AS hosting_mms_active,
  ((l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND h.id IS NOT NULL AND h.status='DELIVERED'
    AND ((l.lease_source='USIMBOX_HOSTING' AND h.user_id=l.user_id AND h.team_id IS NULL)
      OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.team_id=l.official_team_id))
    AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
    AND h.voice_purchased AND COALESCE(h.voice_paid_until, h.paid_until)>now()
    AND h.native_voice_status='SUPPORTED' AND n.pc_voice_supported=true
    AND (h.native_valid_until IS NULL OR h.native_valid_until>now())) AS hosting_voice_active,` : ''}
  (${retailLeaseSql(includeCapability)} AND ${shopHasPlanSql('l.shop_id')}) AS plan_available,
  q.state AS quota_state,q.total AS quota_total,q.remaining AS quota_remaining,
  q.checked_at AS quota_checked_at,q.source AS quota_source,
  COALESCE(mc.unread,0) AS unread,COALESCE(mc.message_count,0) AS message_count
  FROM ownline_leases l
  JOIN phone_numbers n ON n.id=l.number_id
  JOIN upstream_accounts a ON a.id=n.upstream_account_id
  ${includeCapability ? "LEFT JOIN duplex_usimbox_hosting_claims h ON (l.lease_source='USIMBOX_HOSTING' AND h.lease_id=l.id) OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.id=l.hosting_claim_id)" : ''}
  LEFT JOIN ownline_quota_snapshots q ON q.number_id=l.number_id
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS message_count,
      count(*) FILTER (WHERE NOT EXISTS(SELECT 1 FROM ownline_message_reads r WHERE r.message_id=m.id AND r.user_id=l.user_id))::int AS unread
    FROM ownline_messages m
    WHERE m.number_id=l.number_id
      AND EXISTS(SELECT 1 FROM ownline_lease_periods p WHERE p.lease_id=l.id AND m.received_at>=p.starts_at AND m.received_at<p.ends_at)
  ) mc ON true`;

@Injectable()
export class OwnlineLeases {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private view(row: LeaseRow): OwnlineLease {
    const quota = quotaFromLeaseRow(row);
    const upstreamOnline = !row.source_missing && row.resource_status === 'ONLINE';
    return {
      id: row.id,
      number: row.phone_number,
      area: row.phone_number.slice(2, 5),
      status: row.status,
      startedAt: row.started_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
      holdUntil: row.hold_until.toISOString(),
      renewable: row.status !== 'RELEASED' && row.plan_available && row.hold_until > new Date() && upstreamOnline,
      quota,
      unread: row.unread,
      messageCount: row.message_count,
      upstreamHealth: leaseUpstreamHealth(row),
      sourceMissing: row.source_missing,
      resourceStatus: row.resource_status,
      // ownline_leases.capability_tier & pc_*_supported exist only in the Duplex database (migrations 077/094).
      ...(this.environment.siteId === 'duplex' ? {
        leaseSource: row.lease_source ?? 'PURCHASE',
        capability: row.capability_tier ?? 'RECEIVE',
        mmsSupported: row.pc_mms_supported ?? null,
        voiceSupported: row.pc_voice_supported ?? null,
        mmsEnabled: (row.lease_source === 'USIMBOX_HOSTING' || Boolean(row.hosting_claim_id))
          ? Boolean(row.hosting_mms_active)
          : includesCapability(row.capability_tier ?? 'RECEIVE', 'MMS'),
        mmsAudioEnabled: (row.lease_source === 'USIMBOX_HOSTING' || Boolean(row.hosting_claim_id))
          ? Boolean(row.hosting_mms_active)
          : includesCapability(row.capability_tier ?? 'RECEIVE', 'MMS_VOICE'),
        voiceEnabled: (row.lease_source === 'USIMBOX_HOSTING' || Boolean(row.hosting_claim_id))
          ? Boolean(row.hosting_voice_active)
          : includesCapability(row.capability_tier ?? 'RECEIVE', 'VOICE'),
      } : {}),
    };
  }

  private async owned(row: LeaseRow | undefined): Promise<LeaseRow> {
    if (!row) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    return row;
  }

  async list(userId: string) {
    const isDuplex = this.environment.siteId === 'duplex';
    const { rows } = await this.db.query<LeaseRow>(`SELECT ${leaseFields(isDuplex)} WHERE l.user_id=$1 ORDER BY l.created_at DESC,l.id`, [userId]);
    return { items: rows.map(row => this.view(row)) };
  }

  async detail(userId: string, leaseId: string): Promise<OwnlineLeaseDetail> {
    const isDuplex = this.environment.siteId === 'duplex';
    return this.db.transaction(async client => {
      const { rows: [lease] } = await client.query<LeaseRow>(`SELECT ${leaseFields(isDuplex)} WHERE l.id=$1 AND l.user_id=$2`, [leaseId, userId]);
      const { rows: periods } = await client.query<{ order_no: string; days: number; starts_at: Date; ends_at: Date }>(
        `SELECT COALESCE(o.order_number, CASE WHEN $2::text = 'USIMBOX_HOSTING' THEN 'USIMBOX-HOSTING' ELSE 'TEAM-ASSIGN' END) AS order_no,period.days,period.starts_at,period.ends_at
          FROM ownline_lease_periods period LEFT JOIN orders o ON o.id=period.order_id
          WHERE period.lease_id=$1 ORDER BY period.starts_at,period.id`, [leaseId, lease?.lease_source ?? null]);
      const { rows: packs } = await client.query<{ id: string; order_no: string; size: 100 | 300 | 500; status: 'PENDING' | 'APPLIED' | 'FAILED'; created_at: Date }>(
        `SELECT pack.id,o.order_number AS order_no,pack.size,pack.status,pack.created_at
          FROM ownline_sms_packs pack JOIN orders o ON o.id=pack.order_id
          WHERE pack.lease_id=$1 ORDER BY pack.created_at DESC,pack.id`, [leaseId]);
      const owned = await this.owned(lease);
      const { rows: [targetCount] } = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ownline_forward_targets target
          WHERE target.user_id=$1 AND target.status='ACTIVE' AND target.verified_at IS NOT NULL
            AND target.shop_id=(SELECT shop_id FROM ownline_leases WHERE id=$2)
            AND EXISTS (SELECT 1 FROM ownline_leases live WHERE live.id=$2 AND live.status IN ('ACTIVE','HELD') AND live.hold_until>now())
            AND (target.scope='ALL' OR (target.scope='LEASE' AND target.lease_id=$3))`, [userId, leaseId, leaseId]);
      return {
        lease: this.view(owned),
        periods: periods.map(row => ({ orderNo: row.order_no, days: row.days, startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString() })),
        packs: packs.map(row => ({ id: row.id, orderNo: row.order_no, size: row.size, status: row.status, createdAt: row.created_at.toISOString() })),
        forwardingTargetCount: targetCount?.count ?? 0,
      };
    });
  }

  /** Hold extensions add to hold_until and never create or lengthen a paid lease period. */
  async holdOptions(userId: string, leaseId: string): Promise<OwnlineHoldOptions> {
    const maxDays = this.environment.values.OWNLINE_HOLD_MAX_DAYS;
    const isDuplex = this.environment.siteId === 'duplex';
    const { rows: [lease] } = await this.db.query<{ id: string; status: string; hold_until: Date; source_missing: boolean; resource_status: string; retail: boolean }>(
      `SELECT l.id,l.status,l.hold_until,n.source_missing,n.resource_status,${retailLeaseSql(isDuplex)} AS retail
        FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id WHERE l.id=$1 AND l.user_id=$2`, [leaseId, userId]);
    if (!lease) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    if (!lease.retail
      || !['ACTIVE', 'HELD'].includes(lease.status) || lease.hold_until <= new Date() || lease.source_missing || lease.resource_status !== 'ONLINE') {
      return { available: false, options: [], maxDays };
    }
    const { rows } = await this.db.query<{ days: number; points_price: number; version: number; new_hold_until: Date }>(
      `SELECT p.days,p.points_price,p.version,l.hold_until+p.days*interval '24 hours' AS new_hold_until
        FROM ownline_leases l JOIN ownline_shop_hold_plans p ON p.shop_id=l.shop_id
        JOIN ownline_hold_durations d ON d.days=p.days AND d.enabled
        WHERE l.id=$1 AND l.user_id=$2 AND l.status IN ('ACTIVE','HELD') AND l.hold_until>now() AND p.active
          AND l.hold_until+p.days*interval '24 hours'<=l.expires_at+$3::int*interval '24 hours'
        ORDER BY d.sort_order,p.days`, [leaseId, userId, maxDays]);
    const options = rows.map(row => ({ days: row.days, points: row.points_price, quoteVersion: row.version,
      newHoldUntil: row.new_hold_until.toISOString() }));
    return { available: options.length > 0, options, maxDays };
  }

  /** Renewals continue to skip PC resource expiry coverage; the new rent quote filters by term coverage. */
  async renewalOptions(userId: string, leaseId: string): Promise<OwnlineRenewalOptions> {
    const isDuplex = this.environment.siteId === 'duplex';
    const { rows: [lease] } = await this.db.query<{ id: string; number_id: string; expires_at: Date; hold_until: Date; status: string; shop_id: string;
      source_missing: boolean; resource_status: string; retail: boolean }>(
      `SELECT l.id,l.number_id,l.expires_at,l.hold_until,l.status,l.shop_id,n.source_missing,n.resource_status,${retailLeaseSql(isDuplex)} AS retail
        FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id WHERE l.id=$1 AND l.user_id=$2`, [leaseId, userId]);
    if (!lease) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    if (!lease.retail
      || lease.status === 'RELEASED' || lease.hold_until <= new Date() || lease.source_missing || lease.resource_status !== 'ONLINE') {
      return { renewable: false, options: [] };
    }
    const { rows: [bounds] } = await this.db.query<{ starts_at: Date }>(
      'SELECT GREATEST(now(),$1::timestamptz) AS starts_at', [lease.expires_at]);
    const plans = await plansForNumber(this.db, lease.shop_id, lease.number_id, bounds!.starts_at);
    const duplex = this.environment.siteId === 'duplex'
      ? { capabilities: await capabilityOffers(this.db, lease.shop_id, lease.number_id), capability: await leaseCapability(this.db, lease.id) } : {};
    return {
      ...duplex,
      renewable: plans.length > 0,
      options: plans.map(plan => ({
        days: plan.days,
        points: plan.points_price,
        quoteVersion: plan.version,
        newExpiresAt: new Date(bounds!.starts_at.getTime() + plan.days * 86400000).toISOString(),
      })),
    };
  }
}
