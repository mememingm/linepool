import { adjustPoints, reserveOrderPoints, type PointAccount, type PointReservation, type WalletClient } from '../points-wallet.js';

/**
 * OwnLine USD wallet (migration 067). One wallet unit is one US cent. `point_accounts.available_points` stays the total
 * spendable amount; `ownline_bonus_balances` records how much of it is bonus (referral rewards). Orders spend bonus
 * first and record the split in `ownline_order_funding`: revenue is the cash part, the bonus part is marketing cost.
 * Callers own the transaction and have already locked the user and point account (lockPointAccount), in that order.
 */

async function lockBonus(client: WalletClient, account: PointAccount): Promise<number> {
  await client.query(`INSERT INTO ownline_bonus_balances(account_id,user_id) VALUES($1,$2)
    ON CONFLICT(account_id) DO NOTHING`, [account.id, account.user_id]);
  const { rows: [row] } = await client.query<{ bonus_points: number }>(
    'SELECT bonus_points FROM ownline_bonus_balances WHERE account_id=$1 FOR UPDATE', [account.id]);
  return Math.min(row?.bonus_points ?? 0, account.available_points);
}

/** Reserves an order's price, taking bonus before cash, and records how the order was paid. */
export async function reserveWithBonus(client: WalletClient, account: PointAccount, input: {
  orderId: string; points: number; description: string;
}): Promise<PointReservation> {
  const bonus = await lockBonus(client, account);
  const bonusUsed = Math.min(bonus, input.points);
  // Lower the bonus first: the reservation's debit would otherwise clamp it to the reduced balance.
  if (bonusUsed > 0) {
    await client.query(`UPDATE ownline_bonus_balances SET bonus_points=bonus_points-$2,updated_at=now()
      WHERE account_id=$1`, [account.id, bonusUsed]);
  }
  const reservation = await reserveOrderPoints(client, account, input);
  await client.query(`INSERT INTO ownline_order_funding(order_id,user_id,total_points,bonus_points,cash_points)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(order_id) DO NOTHING`,
  [input.orderId, account.user_id, input.points, bonusUsed, input.points - bonusUsed]);
  return reservation;
}

/** After a reservation is RELEASED: the bonus part goes back to the bonus bucket (the cash part is already back). */
export async function releaseFunding(client: WalletClient, account: PointAccount, orderId: string) {
  const { rows: [funding] } = await client.query<{ bonus_points: number }>(`UPDATE ownline_order_funding SET released_at=now()
    WHERE order_id=$1 AND user_id=$2 AND released_at IS NULL RETURNING bonus_points`, [orderId, account.user_id]);
  if (!funding || funding.bonus_points <= 0) return;
  await lockBonus(client, account);
  await client.query(`UPDATE ownline_bonus_balances SET bonus_points=LEAST(bonus_points+$2,$3),updated_at=now()
    WHERE account_id=$1`, [account.id, funding.bonus_points, account.available_points]);
}

/** Credits bonus (non-withdrawable) through an ADJUSTMENT ledger row; idempotent by business ID. */
export async function creditBonus(client: WalletClient, account: PointAccount, input: {
  points: number; businessId: string; description: string; payload: Record<string, unknown>;
}) {
  const before = account.available_points;
  const entry = await adjustPoints(client, account, { delta: input.points, businessId: input.businessId,
    description: input.description, payload: input.payload });
  // A replayed business ID returns the earlier entry without changing the balance; only a fresh credit adds bonus.
  if (account.available_points !== before) {
    await lockBonus(client, account);
    await client.query(`UPDATE ownline_bonus_balances SET bonus_points=LEAST(bonus_points+$2,$3),updated_at=now()
      WHERE account_id=$1`, [account.id, input.points, account.available_points]);
  }
  return entry;
}

/** Marks `points` of an already-credited amount as bonus (e.g. an administrator grant written as COMPENSATION). */
export async function addBonus(client: WalletClient, account: PointAccount, points: number) {
  if (points <= 0) return;
  await lockBonus(client, account);
  await client.query(`UPDATE ownline_bonus_balances SET bonus_points=LEAST(bonus_points+$2,$3),updated_at=now()
    WHERE account_id=$1`, [account.id, points, account.available_points]);
}

export async function bonusOf(client: WalletClient, accountId: string): Promise<number> {
  const { rows: [row] } = await client.query<{ bonus: number }>(`SELECT LEAST(COALESCE(b.bonus_points,0),a.available_points) AS bonus
    FROM point_accounts a LEFT JOIN ownline_bonus_balances b ON b.account_id=a.id WHERE a.id=$1`, [accountId]);
  return row?.bonus ?? 0;
}
