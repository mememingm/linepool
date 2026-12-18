import type { PoolClient } from 'pg';
import { ApiFailure } from '../http.js';
import { addBonus, bonusOf } from '../ownline/funding.js';
import { compensatePoints, lockPointAccount, type PointAccount } from '../points-wallet.js';

export type HostingChargeKind = 'INITIAL' | 'RENEWAL' | 'ADDON_MMS' | 'ADDON_VOICE';
type Settlement = 'ORDER_CAPTURE' | 'ORDER_RELEASE';
type Charge = {
  claimId: string;
  chargeKind: HostingChargeKind;
  previousPaidUntil: string | null;
  points: number;
  bonusPoints: number;
  note?: string;
};

function chargeLabel(kind: HostingChargeKind): string {
  switch (kind) {
    case 'INITIAL': return '云托管开通（30 天）';
    case 'RENEWAL': return '云托管续费（30 天）';
    case 'ADDON_MMS': return '云托管彩信附加包';
    case 'ADDON_VOICE': return '云托管 SIP 语音附加包';
  }
}

// The caller owns the transaction and holds the claim row lock across billing and delivery.
async function readCharge(client: PoolClient, claimId: string, chargeKind: HostingChargeKind, previousPaidUntil: string | null) {
  const { rows: [row] } = await client.query<{
    id: string; user_id: string; points: number | null; bonus_points: number | null; settlement: Settlement | null;
  }>(`SELECT c.id,c.user_id,r.frozen_delta AS points,r.hosting_bonus_points AS bonus_points,s.type AS settlement
    FROM duplex_usimbox_hosting_claims c
    LEFT JOIN point_ledger r ON r.hosting_claim_id=c.id AND r.type='ORDER_RESERVE'
      AND COALESCE(r.hosting_charge_kind, CASE WHEN r.hosting_previous_paid_until IS NULL THEN 'INITIAL' ELSE 'RENEWAL' END)=$2
      AND r.hosting_previous_paid_until IS NOT DISTINCT FROM $3::timestamptz
    LEFT JOIN point_ledger s ON s.account_id=r.account_id AND s.business_id=r.business_id
      AND s.hosting_claim_id=c.id AND s.type IN ('ORDER_CAPTURE','ORDER_RELEASE')
    WHERE c.id=$1`, [claimId, chargeKind, previousPaidUntil]);
  if (!row) throw new ApiFailure(404, 'CLAIM_NOT_FOUND', '托管记录不存在');
  return row;
}

async function post(client: PoolClient, account: PointAccount, charge: Charge, type: 'ORDER_RESERVE' | Settlement) {
  const { claimId, chargeKind, previousPaidUntil, points, bonusPoints, note } = charge;
  const businessId = chargeKind === 'INITIAL' || chargeKind === 'RENEWAL'
    ? `duplex-hosting:${claimId}:${previousPaidUntil ?? 'initial'}`
    : `duplex-hosting:${claimId}:${chargeKind.toLowerCase()}:${previousPaidUntil ?? 'current'}`;
  const delta = type === 'ORDER_RESERVE' ? -points : type === 'ORDER_RELEASE' ? points : 0;
  const frozenDelta = type === 'ORDER_RESERVE' ? points : -points;
  const action = type === 'ORDER_RESERVE' ? '预留' : type === 'ORDER_RELEASE' ? '退回' : '结算';
  const description = `${chargeLabel(chargeKind)}${action}${note ? ` · ${note}` : ''}`;
  // Reserve and release transfer between buckets, capture only decreases their sum.
  const { rows: [entry] } = await client.query<{ balance_after: number; frozen_after: number }>(`WITH balance AS (
      UPDATE point_accounts SET available_points=available_points+$2,frozen_points=frozen_points+$3,updated_at=now()
      WHERE id=$1 AND available_points >= -$2::integer AND frozen_points >= -$3::integer
      RETURNING id,user_id,available_points,frozen_points
    ) INSERT INTO point_ledger(account_id,user_id,type,delta,balance_after,frozen_delta,frozen_after,
        business_id,description,request_payload,hosting_claim_id,hosting_previous_paid_until,hosting_bonus_points,hosting_charge_kind)
      SELECT id,user_id,$4,$2,available_points,$3,frozen_points,$5,$6,$7::jsonb,$8,$9,$10,$11 FROM balance
      RETURNING balance_after,frozen_after`, [account.id, delta, frozenDelta, type, businessId, description,
    JSON.stringify({ ...charge, cashPoints: points - bonusPoints }), claimId, previousPaidUntil, bonusPoints, chargeKind]);
  if (!entry) throw new ApiFailure(409, 'POINT_BALANCE_LIMIT', '托管预留金额与钱包余额不一致');
  account.available_points = entry.balance_after;
  account.frozen_points = entry.frozen_after;
}

async function purchase(
  client: PoolClient,
  claimId: string,
  userId: string,
  chargeKind: HostingChargeKind,
  points: number,
  previousPaidUntil: string | null,
  immediateCapture: boolean,
  note?: string,
) {
  if (!Number.isSafeInteger(points) || points <= 0 || points > 2147483647) {
    throw new ApiFailure(400, 'INVALID_POINTS', '托管费用必须为有效的正整数');
  }
  const row = await readCharge(client, claimId, chargeKind, previousPaidUntil);
  if (row.user_id !== userId) throw new ApiFailure(404, 'CLAIM_NOT_FOUND', '托管记录不存在');
  if (row.points !== null) {
    if (row.points !== points) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', '该托管周期已有不同金额的预留记录');
    if (row.settlement === 'ORDER_RELEASE') throw new ApiFailure(409, 'RESERVATION_SETTLED', '该托管预留已退回');
    if (immediateCapture && !row.settlement) throw new ApiFailure(409, 'RESERVATION_STATE_INVALID', '该托管费用尚未结算');
    return;
  }

  const account = await lockPointAccount(client, userId);
  if (account.available_points < points) throw new ApiFailure(409, 'INSUFFICIENT_POINTS', '余额不足，请先充值');
  // Match retail funding. Debit the bonus before the account's balance clamp runs.
  const bonusPoints = Math.min(await bonusOf(client, account.id), points);
  if (bonusPoints > 0) {
    await client.query(`UPDATE ownline_bonus_balances SET bonus_points=bonus_points-$2,updated_at=now()
      WHERE account_id=$1`, [account.id, bonusPoints]);
  }
  const charge: Charge = { claimId: row.id, chargeKind, previousPaidUntil, points, bonusPoints, note };
  await post(client, account, charge, 'ORDER_RESERVE');
  if (immediateCapture) await post(client, account, charge, 'ORDER_CAPTURE');
}

async function settle(client: PoolClient, claimId: string, outcome: Settlement) {
  const row = await readCharge(client, claimId, 'INITIAL', null);
  if (row.points === null || row.bonus_points === null) throw new ApiFailure(404, 'RESERVATION_NOT_FOUND', '托管预留记录不存在');
  if (row.settlement === outcome) return;
  if (row.settlement) throw new ApiFailure(409, 'RESERVATION_SETTLED', '托管预留已按其他方式结算');
  // As with retail orders, a later account restriction must not strand an existing hold.
  const account = await lockPointAccount(client, row.user_id, true);
  await post(client, account, {
    claimId: row.id, chargeKind: 'INITIAL', previousPaidUntil: null, points: row.points, bonusPoints: row.bonus_points,
  }, outcome);
  if (outcome === 'ORDER_RELEASE') await addBonus(client, account, row.bonus_points);
}

export async function reserveHosting(client: PoolClient, claimId: string, userId: string, pricePoints: number): Promise<void> {
  await purchase(client, claimId, userId, 'INITIAL', pricePoints, null, false);
}

export async function captureHosting(client: PoolClient, claimId: string): Promise<void> {
  await settle(client, claimId, 'ORDER_CAPTURE');
}

export async function voidHosting(client: PoolClient, claimId: string): Promise<void> {
  await settle(client, claimId, 'ORDER_RELEASE');
}

export async function chargeRenewal(client: PoolClient, claimId: string, userId: string, pricePoints: number,
  previousPaidUntil: Date, note?: string): Promise<void> {
  await purchase(client, claimId, userId, 'RENEWAL', pricePoints, previousPaidUntil.toISOString(), true, note);
}

export async function chargeHostingAddon(
  client: PoolClient,
  claimId: string,
  userId: string,
  kind: 'ADDON_MMS' | 'ADDON_VOICE',
  pricePoints: number,
  currentPaidUntil: Date,
  note?: string,
): Promise<void> {
  await purchase(client, claimId, userId, kind, pricePoints, currentPaidUntil.toISOString(), true, note);
}

/**
 * Refunds ONLY the actual net captured INITIAL hosting points for a delivered claim (works even on REVIEW accounts).
 * Restores any non-cash `hosting_bonus_points` portion back into `ownline_bonus_balances` so bonus points are NEVER laundered into cash.
 */
export async function refundInitialHosting(
  client: PoolClient,
  input: { claimId: string; userId: string; actorId: string; description: string },
): Promise<{ refundedPoints: number; bonusRestoredPoints: number }> {
  const { rows: [cap] } = await client.query<{ captured: number; bonus_captured: number }>(
    `SELECT COALESCE(sum(-frozen_delta), 0)::int AS captured,
            COALESCE(sum(COALESCE(hosting_bonus_points, 0)), 0)::int AS bonus_captured
       FROM point_ledger
      WHERE hosting_claim_id = $1 AND type = 'ORDER_CAPTURE'
        AND COALESCE(hosting_charge_kind, CASE WHEN hosting_previous_paid_until IS NULL THEN 'INITIAL' ELSE 'RENEWAL' END) = 'INITIAL'`,
    [input.claimId],
  );
  const refundedPoints = Math.max(0, cap?.captured ?? 0);
  if (refundedPoints <= 0) {
    return { refundedPoints: 0, bonusRestoredPoints: 0 };
  }
  const account = await lockPointAccount(client, input.userId, true);
  const beforeAvailable = account.available_points;
  await compensatePoints(client, account, {
    points: refundedPoints,
    actorId: input.actorId,
    reason: input.description.slice(0, 500),
    businessId: `duplex-hosting-refund:${input.claimId}`,
    allowPinclodeAdmin: true,
  });
  let bonusRestoredPoints = 0;
  // Only restore bonus if compensation actually credited balance (idempotency-safe on retries).
  if (account.available_points > beforeAvailable) {
    bonusRestoredPoints = Math.min(refundedPoints, Math.max(0, cap?.bonus_captured ?? 0));
    if (bonusRestoredPoints > 0) {
      await addBonus(client, account, bonusRestoredPoints);
    }
  }
  return { refundedPoints, bonusRestoredPoints };
}
