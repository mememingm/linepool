import type { Request } from 'express';

/**
 * Which buyer accounts a request may see. Only OwnLine sets it (per shop domain); on LinePool and ONCE it stays
 * undefined and shared authentication behaves exactly as before.
 * shopId null = the official scope (official domain buyers, administrators and PinClode agents).
 */
export type UserShopScope = { shopId: string | null; origin: string };

export type ScopedRequest = Request & { userScope?: UserShopScope };

export function userScopeOf(request: Request): UserShopScope | undefined {
  return (request as ScopedRequest).userScope;
}
