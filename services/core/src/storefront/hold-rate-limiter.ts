import { Injectable } from '@nestjs/common';
import { ApiFailure } from '../http.js';

/**
 * Shared in-memory per-IP hold limiter across both legacy `/api/ownline/holds`
 * and `/api/storefront/v1/holds` so callers cannot bypass the cap by splitting traffic.
 */
@Injectable()
export class StorefrontHoldRateLimiter {
  private static readonly MAX_HOLDERS_PER_IP = 5;
  private readonly holdersByIp = new Map<string, Map<string, number>>();

  assertAllowed(ip: string, userId: string): void {
    const now = Date.now();
    const holders = this.holdersByIp.get(ip);
    if (!holders) return;
    for (const [user, until] of holders) if (until <= now) holders.delete(user);
    if (!holders.has(userId) && holders.size >= StorefrontHoldRateLimiter.MAX_HOLDERS_PER_IP) {
      throw new ApiFailure(429, 'HOLD_LIMIT', 'Too many numbers are being held from this network; try again in a few minutes');
    }
  }

  record(ip: string, userId: string, expiresAtIso: string): void {
    const now = Date.now();
    const holders = this.holdersByIp.get(ip) ?? new Map<string, number>();
    for (const [user, until] of holders) if (until <= now) holders.delete(user);
    holders.set(userId, new Date(expiresAtIso).getTime());
    this.holdersByIp.set(ip, holders);
    if (this.holdersByIp.size > 10_000) {
      for (const [key, map] of this.holdersByIp) {
        if ([...map.values()].every(until => until <= now)) this.holdersByIp.delete(key);
      }
    }
  }
}
