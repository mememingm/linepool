import { z } from 'zod';
import type { Database } from '../database.js';
import type { Environment } from '../environment.js';

export interface DuplexRuntimeSwitches {
  sendEnabled: boolean;
  voiceEnabled: boolean;
  copilotEnabled: boolean;
}

export const tenantProductSupportSchema = z.object({
  twoWaySms: z.boolean(),
  mms: z.boolean(),
  sipVoice: z.boolean(),
  aiCopilot: z.boolean(),
  b2bTeam: z.boolean(),
});

/**
 * Single source of truth for storefront feature discovery.
 * Top-level booleans reflect **currently active** site capabilities (product support AND runtime switches);
 * `productSupport` exposes the product-level scope independently of temporary operational toggles.
 * Per-lease entitlements remain authoritative on each lease (`/leases`, `/leases/:id`).
 */
export const tenantCapabilitiesSchema = z.object({
  siteId: z.enum(['ownline', 'duplex']),
  brandName: z.enum(['OwnLine', 'NoonPing']),
  twoWaySms: z.boolean(),
  mms: z.boolean(),
  sipVoice: z.boolean(),
  aiCopilot: z.boolean(),
  b2bTeam: z.boolean(),
  whiteLabelShops: z.boolean(),
  emailSignIn: z.boolean(),
  smsPacks: z.boolean(),
  referral: z.boolean(),
  forwarding: z.boolean(),
  developerApiKey: z.boolean(),
  productSupport: tenantProductSupportSchema,
});

export type TenantCapabilities = z.infer<typeof tenantCapabilitiesSchema>;

/** Reads live Duplex operational switches; never queries Duplex tables on SITE_ID=ownline. */
export async function readDuplexRuntimeSwitches(
  db: Database,
  environment: Environment,
): Promise<DuplexRuntimeSwitches> {
  if (environment.siteId !== 'duplex') {
    return { sendEnabled: false, voiceEnabled: false, copilotEnabled: false };
  }
  try {
    const { rows: [row] } = await db.query<{
      send_enabled?: boolean;
      voice_enabled?: boolean;
      copilot_enabled?: boolean;
    }>('SELECT send_enabled, voice_enabled, copilot_enabled FROM duplex_site_settings WHERE id=1');
    return {
      sendEnabled: row?.send_enabled === true,
      voiceEnabled: row?.voice_enabled !== false,
      copilotEnabled: row?.copilot_enabled !== false,
    };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === '42703' || code === '42P01') {
      // Older schema missing one of the newer columns: fall back column-by-column safely.
      let sendEnabled = false;
      let voiceEnabled = true;
      let copilotEnabled = true;
      try {
        const { rows: [r] } = await db.query<{ send_enabled: boolean }>('SELECT send_enabled FROM duplex_site_settings WHERE id=1');
        sendEnabled = r?.send_enabled === true;
      } catch { /* ignore */ }
      try {
        const { rows: [r] } = await db.query<{ voice_enabled: boolean }>('SELECT voice_enabled FROM duplex_site_settings WHERE id=1');
        voiceEnabled = r?.voice_enabled !== false;
      } catch { /* ignore */ }
      try {
        const { rows: [r] } = await db.query<{ copilot_enabled: boolean }>('SELECT copilot_enabled FROM duplex_site_settings WHERE id=1');
        copilotEnabled = r?.copilot_enabled !== false;
      } catch { /* ignore */ }
      return { sendEnabled, voiceEnabled, copilotEnabled };
    }
    throw error;
  }
}

export function buildTenantCapabilities(
  environment: Environment,
  registrationEmailRequired: boolean,
  isOfficialHost = true,
  runtime?: DuplexRuntimeSwitches,
): TenantCapabilities {
  const isDuplex = environment.siteId === 'duplex';
  const config = environment.values;
  const smsPacks = config.PC_MODE === 'mock' && config.LOCAL_SANDBOX && config.NODE_ENV !== 'production';
  const switches: DuplexRuntimeSwitches = runtime ?? {
    sendEnabled: isDuplex,
    voiceEnabled: isDuplex,
    copilotEnabled: isDuplex,
  };
  return {
    siteId: isDuplex ? 'duplex' : 'ownline',
    brandName: isDuplex ? 'NoonPing' : 'OwnLine',
    twoWaySms: isDuplex && switches.sendEnabled,
    mms: isDuplex && switches.sendEnabled,
    sipVoice: isDuplex && switches.voiceEnabled,
    aiCopilot: isDuplex && switches.copilotEnabled,
    b2bTeam: isDuplex,
    whiteLabelShops: !isDuplex,
    emailSignIn: !isDuplex && registrationEmailRequired,
    smsPacks,
    referral: isOfficialHost && config.OWNLINE_REFERRAL_ENABLED,
    forwarding: config.OWNLINE_FORWARD_ENABLED,
    developerApiKey: true,
    productSupport: {
      twoWaySms: isDuplex,
      mms: isDuplex,
      sipVoice: isDuplex,
      aiCopilot: isDuplex,
      b2bTeam: isDuplex,
    },
  };
}
