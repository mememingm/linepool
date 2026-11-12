import type { Provider, Type } from '@nestjs/common';
import type { Environment } from '../environment.js';
import { MockOwnlinePcProvider } from './pc-mock.js';
import { OwnlinePcProvider } from './pc-provider.js';
import { OwnlineAgentShopController, OwnlineAdminShopController, OwnlinePublicShopController } from './shop-controller.js';
import { OwnlineShops } from './shops.js';
import { OwnlineAccountController, OwnlinePcController } from './site-controller.js';
import { OwnlineStock } from './stock.js';
import { OwnlineAdminStockController, OwnlineStockController } from './stock-controller.js';

/**
 * OwnLine (专属号) module set. RuntimeModule registers these only when SITE_ID=ownline; LinePool and ONCE never load them.
 * OwnLine is receive-only: no outbound SMS provider or controller may be added here.
 */
function mockSandbox(environment: Environment) {
  return environment.siteId === 'ownline' && environment.values.PC_MODE === 'mock'
    && environment.values.LOCAL_SANDBOX && environment.values.NODE_ENV !== 'production';
}

export function ownlineProviders(environment: Environment): Provider[] {
  const shops = [OwnlineShops];
  if (!mockSandbox(environment)) return shops;
  return [...shops, { provide: OwnlinePcProvider, useClass: MockOwnlinePcProvider }, OwnlineStock];
}

export function ownlineControllers(environment: Environment): Type<unknown>[] {
  const controllers: Type<unknown>[] = [OwnlineAccountController, OwnlinePcController,
    OwnlineAdminShopController, OwnlineAgentShopController, OwnlinePublicShopController];
  return mockSandbox(environment) ? [...controllers, OwnlineStockController, OwnlineAdminStockController] : controllers;
}
