import { SITE_DEFAULTS, type Environment } from '../../src/environment.js';
import { isLeaseFamily, LEASE_FAMILY_DEFAULTS, type LeaseFamilySite } from '../../src/lease-family.js';

export type FamilyContext = {
  expectedCookieName: string;
  site: LeaseFamilySite;
  storefrontId: string;
  orderPrefix: string;
  applicationId: string;
  issuer: string;
  accountEmail: (account: 'admin' | 'buyer' | 'official' | 'agent') => string;
  externalAccountId: (account: 'official' | 'agent') => string;
  fixtureName: 'OwnLine' | 'Duplex';
};

export function familyContext(environment: Environment): FamilyContext {
  const site = environment.siteId;
  if (!isLeaseFamily(site)) throw new Error(`Integration fixture requires a lease family site, received ${site}`);
  const defaults = LEASE_FAMILY_DEFAULTS[site];
  return {
    expectedCookieName: SITE_DEFAULTS[site].cookie,
    site,
    storefrontId: defaults.salesStorefrontId,
    orderPrefix: defaults.orderPrefix,
    applicationId: environment.values.PC_APPLICATION_ID,
    issuer: environment.values.PC_ISSUER,
    accountEmail: (account: 'admin' | 'buyer' | 'official' | 'agent') => `${account}@${site}.local`,
    externalAccountId: (account: 'official' | 'agent') => `mock-${site}-${account}`,
    fixtureName: site === 'ownline' ? 'OwnLine' : 'Duplex',
  };
}
