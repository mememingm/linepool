import type { DuplexCapabilityCode, DuplexCapabilityOffer } from '@linepool/contracts/ownline';
import { ApiFailure } from '../http.js';

import type { SqlClient as Client } from '../ownline/commerce-common.js';

/** Tier order; each tier includes everything before it. */
export const CAPABILITY_ORDER: readonly DuplexCapabilityCode[] = ['RECEIVE', 'SEND', 'MMS', 'MMS_VOICE', 'VOICE'];

export function includesCapability(tier: string | null | undefined, wanted: DuplexCapabilityCode) {
  const have = CAPABILITY_ORDER.indexOf((tier ?? 'RECEIVE') as DuplexCapabilityCode);
  return have >= 0 && have >= CAPABILITY_ORDER.indexOf(wanted);
}

/** Prorated surcharge in wallet cents, rounded up so a partial period never sells below the configured rate. */
export function prorate(per30d: number, days: number) {
  return per30d <= 0 ? 0 : Math.ceil(per30d * days / 30);
}

/** Default tiers (5 cumulative tiers, initially $0 and purchasable; editable per shop in /admin/tiers). */
export const DEFAULT_CAPABILITY_OFFERS: readonly DuplexCapabilityOffer[] = [
  { code: 'RECEIVE', surchargePer30d: 0, purchasable: true },
  { code: 'SEND', surchargePer30d: 0, purchasable: true },
  { code: 'MMS', surchargePer30d: 0, purchasable: true },
  { code: 'MMS_VOICE', surchargePer30d: 0, purchasable: true },
  { code: 'VOICE', surchargePer30d: 0, purchasable: true },
];

export type NumberUpstreamSupport = {
  mmsSupported: boolean | null;
  voiceSupported: boolean | null;
};

/** Reads upstream PinClode MMS/Voice support flags for a single number (Duplex DB only, migration 094). */
export async function loadNumberUpstreamSupport(client: Client, numberId: string): Promise<NumberUpstreamSupport> {
  const { rows: [row] } = await client.query<{ pc_mms_supported: boolean | null; pc_voice_supported: boolean | null }>(
    'SELECT pc_mms_supported, pc_voice_supported FROM phone_numbers WHERE id=$1', [numberId]);
  return {
    mmsSupported: row?.pc_mms_supported ?? null,
    voiceSupported: row?.pc_voice_supported ?? null,
  };
}

/** Returns whether a capability tier is supported by the number's upstream carrier plan. */
export function isTierSupportedByNumber(code: DuplexCapabilityCode, support: NumberUpstreamSupport): boolean {
  if (includesCapability(code, 'MMS') && support.mmsSupported === false) return false;
  if (code === 'VOICE' && support.voiceSupported === false) return false;
  return true;
}

/**
 * The tiers a shop offers, in order. Shops created after migration 077 have no rows and use the defaults.
 * When `numberId` is passed (Duplex C-end checkout / renewal), tiers unsupported by that number's upstream
 * PinClode plan (e.g. `pc_mms_supported === false`) are automatically marked `purchasable: false`.
 */
export async function capabilityOffers(client: Client, shopId: string | null, numberId?: string): Promise<DuplexCapabilityOffer[]> {
  let offers: DuplexCapabilityOffer[];
  if (!shopId) {
    offers = [...DEFAULT_CAPABILITY_OFFERS];
  } else {
    const { rows } = await client.query<{ code: DuplexCapabilityCode; surcharge_per_30d: number; purchasable: boolean }>(
      'SELECT code,surcharge_per_30d,purchasable FROM duplex_capability_tiers WHERE shop_id=$1 ORDER BY sort,code', [shopId]);
    offers = rows.length
      ? rows.map(row => ({ code: row.code, surchargePer30d: row.surcharge_per_30d, purchasable: row.purchasable }))
      : [...DEFAULT_CAPABILITY_OFFERS];
  }
  if (!numberId) return offers;
  const support = await loadNumberUpstreamSupport(client, numberId);
  return offers.map(offer => ({
    ...offer,
    purchasable: offer.purchasable && isTierSupportedByNumber(offer.code, support),
  }));
}

export type CapabilityChoice = { code: DuplexCapabilityCode; surcharge: number };

/**
 * Resolves the buyer's tier for a purchase of `days`. Duplex only: OwnLine (or any non-Duplex site) must not send a
 * tier, and always gets RECEIVE with no surcharge. The buyer echoes the surcharge it was shown; any difference means
 * the shop changed its price since the quote, so the buyer re-quotes instead of paying an amount it never saw.
 */
export async function chooseCapability(client: Client, siteId: string, shopId: string,
  input: { capability?: DuplexCapabilityCode; capabilitySurcharge?: number }, days: number, numberId?: string): Promise<CapabilityChoice> {
  if (siteId !== 'duplex') {
    if (input.capability !== undefined || input.capabilitySurcharge !== undefined) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Capability tiers are not offered here');
    }
    return { code: 'RECEIVE', surcharge: 0 };
  }
  const code = input.capability ?? 'RECEIVE';
  if (numberId) {
    const support = await loadNumberUpstreamSupport(client, numberId);
    if (includesCapability(code, 'MMS') && support.mmsSupported === false) {
      throw new ApiFailure(409, 'CAPABILITY_UNAVAILABLE', 'This number does not support MMS on its upstream carrier plan');
    }
    if (code === 'VOICE' && support.voiceSupported === false) {
      throw new ApiFailure(409, 'CAPABILITY_UNAVAILABLE', 'This number does not support Voice on its upstream carrier plan');
    }
  }
  const offer = (await capabilityOffers(client, shopId, numberId)).find(item => item.code === code);
  if (!offer || !offer.purchasable) throw new ApiFailure(409, 'CAPABILITY_UNAVAILABLE', 'This plan tier is not available');
  const surcharge = prorate(offer.surchargePer30d, days);
  if ((input.capabilitySurcharge ?? 0) !== surcharge) throw new ApiFailure(409, 'PRICE_CHANGED', 'Request a current quote');
  return { code, surcharge };
}

/** Records how the order priced its tier and sets the lease's current tier (Duplex only). */
export async function applyCapability(client: Client, siteId: string, orderId: string, leaseId: string,
  choice: CapabilityChoice, days: number) {
  if (siteId !== 'duplex') return;
  await client.query(`INSERT INTO duplex_order_capabilities(order_id,lease_id,code,days,surcharge) VALUES($1,$2,$3,$4,$5)`,
    [orderId, leaseId, choice.code, days, choice.surcharge]);
  const downgradeFromVoice = choice.code !== 'VOICE';
  await client.query(`UPDATE ownline_leases
    SET capability_tier=$2,
        sip_revoked_at=CASE WHEN $3::boolean AND capability_tier='VOICE' THEN NULL ELSE sip_revoked_at END,
        sip_revoke_retry_at=CASE WHEN $3::boolean AND capability_tier='VOICE' THEN now() ELSE sip_revoke_retry_at END,
        updated_at=now()
    WHERE id=$1`, [leaseId, choice.code, downgradeFromVoice]);
}

/** The lease's current tier (Duplex database only). */
export async function leaseCapability(client: Client, leaseId: string): Promise<DuplexCapabilityCode> {
  const { rows: [row] } = await client.query<{ capability_tier: DuplexCapabilityCode }>(
    'SELECT capability_tier FROM ownline_leases WHERE id=$1', [leaseId]);
  return row?.capability_tier ?? 'RECEIVE';
}
