import type { Provider, Type } from '@nestjs/common';
import type { Environment } from '../environment.js';

/**
 * OwnLine (专属号) module set. RuntimeModule registers these only when SITE_ID=ownline; LinePool and ONCE never load them.
 * OwnLine is receive-only: no outbound SMS provider or controller may be added here.
 */
export function ownlineProviders(_environment: Environment): Provider[] {
  return [];
}

export function ownlineControllers(_environment: Environment): Type<unknown>[] {
  return [];
}
