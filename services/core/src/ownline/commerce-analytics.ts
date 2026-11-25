import { ApiFailure } from '../http.js';
import type { OwnlineAnalytics, OwnlineAnalyticsOptions, OwnlineServerEvent } from './analytics.js';

/**
 * Helpers for the commerce-side business events. Analytics is a plain dependency: when it is absent (unit-level
 * construction) nothing is recorded, and no helper here may ever throw into a business path.
 */

const safeCode = /^[A-Z][A-Z0-9_]{1,63}$/;

/** The ApiFailure code only, never the message or provider payload. */
export function businessFailureCode(error: unknown): string {
  if (!(error instanceof ApiFailure)) return 'ERROR';
  const body = error.getResponse();
  if (!body || typeof body !== 'object' || !('error' in body)) return 'ERROR';
  const failure = body.error;
  const code = failure && typeof failure === 'object' && 'code' in failure ? failure.code : undefined;
  return typeof code === 'string' && safeCode.test(code) ? code : 'ERROR';
}

/** A stored business reason (for example an SMS pack failure_reason) trimmed to its stable code. */
export function businessReason(value: string | null | undefined): string {
  const code = (value ?? '').split(':')[0]?.trim() ?? '';
  return safeCode.test(code) ? code : 'ERROR';
}

export type OwnlinePayment = 'cash' | 'gift' | 'mixed';

/** How an order was paid from ownline_order_funding (minor currency units). */
export function paymentOf(cashPoints: number, bonusPoints: number): OwnlinePayment {
  if (cashPoints <= 0) return 'gift';
  return bonusPoints > 0 ? 'mixed' : 'cash';
}

/** Post-commit business event. OwnlineAnalytics.record already swallows its own failures; this also contains a throw. */
export async function track(analytics: OwnlineAnalytics | undefined, event: OwnlineServerEvent, userId: string,
  props: Record<string, unknown>, options?: OwnlineAnalyticsOptions) {
  try {
    await analytics?.record(event, userId, props, options);
  } catch (error) {
    console.error('OwnLine business analytics hook failed', {
      event, type: error instanceof Error ? error.name : 'unknown',
    });
  }
}
