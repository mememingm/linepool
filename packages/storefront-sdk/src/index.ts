export { createStorefrontClient, type StorefrontClientConfig } from './client.js';
export { createFakeStorefrontClient, type FakeStorefrontOptions } from './fake.js';
export {
  StorefrontApiError,
  createIdempotencyKey,
  formatStorefrontError,
  getTakenAlternatives,
  isFeatureNotOpen,
  isUnauthenticated,
  type TakenAlternative,
} from './errors.js';
export type * from './types.js';
