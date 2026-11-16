export const LEASE_FAMILY = ['ownline', 'duplex'] as const;
export type LeaseFamilySite = typeof LEASE_FAMILY[number];

export function isLeaseFamily(site: string): site is LeaseFamilySite {
  return site === 'ownline' || site === 'duplex';
}

export const LEASE_FAMILY_DEFAULTS = {
  ownline: { orderPrefix: 'OL', salesStorefrontId: 'ownline' },
  duplex: { orderPrefix: 'DX', salesStorefrontId: 'duplex' },
} as const;
