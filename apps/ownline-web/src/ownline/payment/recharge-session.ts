/**
 * Account-scoped recovery for a recharge creation. The attempt is written before the request leaves the browser, so a
 * lost answer (refresh, closed window, timeout) can replay the same idempotency key. Once the order ID is known it
 * replaces the attempt; the order record is what the balance and quick-top-up screens restore.
 */
export type RechargeAttempt = {
  amountMinor: number;
  idempotencyKey: string;
  /** Stripe (card or WeChat Pay) attempts replay with the same method; absent = USDT. */
  paymentMethod?: 'STRIPE' | 'WECHAT_PAY';
  /** When the request was sent. A saved order at or after this time means the attempt was already answered. */
  savedAt: number;
};

export type SavedRechargeOrder = {
  orderId: string;
  savedAt: number;
};

const ATTEMPT_PREFIX = 'ownline:recharge-attempt:';
const ORDER_PREFIX = 'ownline:recharge-order:';
/** Written by the previous single-slot session. Adopted only after the server proves it belongs to this account. */
const LEGACY_ORDER_KEY = 'ownline:last-recharge-id';
const memory = new Map<string, string>();

function stores(): Storage[] {
  if (typeof window === 'undefined') return [];
  const values: Storage[] = [];
  try { values.push(window.localStorage); } catch { /* storage unavailable */ }
  try { values.push(window.sessionStorage); } catch { /* storage unavailable */ }
  return values;
}

function readRaw(key: string) {
  for (const storage of stores()) {
    try {
      const value = storage.getItem(key);
      if (value !== null) return value;
    } catch { /* try the next store */ }
  }
  return memory.get(key) ?? null;
}

function writeRaw(key: string, value: string) {
  memory.set(key, value);
  for (const storage of stores()) {
    try { storage.setItem(key, value); return; }
    catch { /* try the next store */ }
  }
}

function removeRaw(key: string) {
  memory.delete(key);
  for (const storage of stores()) {
    try { storage.removeItem(key); } catch { /* storage unavailable */ }
  }
}

const attemptKey = (userId: string) => `${ATTEMPT_PREFIX}${encodeURIComponent(userId)}`;
const orderKey = (userId: string) => `${ORDER_PREFIX}${encodeURIComponent(userId)}`;
const timestamp = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function parseObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null;
  } catch { return null; }
}

export function readRechargeAttempt(userId: string): RechargeAttempt | null {
  const key = attemptKey(userId);
  const value = parseObject(readRaw(key));
  if (!value || value.version !== 1 || value.userId !== userId || typeof value.idempotencyKey !== 'string'
    || !value.idempotencyKey || typeof value.amountMinor !== 'number' || !Number.isSafeInteger(value.amountMinor)
    || value.amountMinor <= 0 || !timestamp(value.savedAt)) {
    if (value) removeRaw(key);
    return null;
  }
  const method = value.paymentMethod === 'STRIPE' || value.paymentMethod === 'WECHAT_PAY' ? value.paymentMethod : undefined;
  return { amountMinor: value.amountMinor, idempotencyKey: value.idempotencyKey, savedAt: value.savedAt,
    ...(method ? { paymentMethod: method } : {}) };
}

export function saveRechargeAttempt(userId: string, attempt: Pick<RechargeAttempt, 'amountMinor' | 'idempotencyKey' | 'paymentMethod'>): RechargeAttempt {
  const method = attempt.paymentMethod === 'STRIPE' || attempt.paymentMethod === 'WECHAT_PAY' ? attempt.paymentMethod : undefined;
  const saved: RechargeAttempt = { amountMinor: attempt.amountMinor, idempotencyKey: attempt.idempotencyKey, savedAt: Date.now(),
    ...(method ? { paymentMethod: method } : {}) };
  writeRaw(attemptKey(userId), JSON.stringify({ version: 1, userId, ...saved }));
  return saved;
}

export function clearRechargeAttempt(userId: string) {
  removeRaw(attemptKey(userId));
}

export function readRechargeOrder(userId: string): SavedRechargeOrder | null {
  const key = orderKey(userId);
  const value = parseObject(readRaw(key));
  if (!value || value.version !== 1 || value.userId !== userId || typeof value.orderId !== 'string'
    || !value.orderId || !timestamp(value.savedAt)) {
    if (value) removeRaw(key);
    return null;
  }
  return { orderId: value.orderId, savedAt: value.savedAt };
}

/** Records a known order; `savedAt` is preserved when an older order is migrated. */
export function rememberRecharge(userId: string, orderId: string, savedAt = Date.now()) {
  writeRaw(orderKey(userId), JSON.stringify({ version: 1, userId, orderId, savedAt }));
}

export function forgetRecharge(userId: string, orderId: string) {
  if (readRechargeOrder(userId)?.orderId === orderId) removeRaw(orderKey(userId));
}

export function readLegacyRechargeId() {
  return readRaw(LEGACY_ORDER_KEY) || null;
}

/** Only removes the legacy slot when it still holds the ID that was just validated. */
export function forgetLegacyRechargeId(id?: string) {
  if (id && readLegacyRechargeId() !== id) return;
  removeRaw(LEGACY_ORDER_KEY);
}
