import type { PcCapability } from '@linepool/contracts';
import type { SiteId } from '../environment.js';

/**
 * PinClode capabilities a site may hold. LinePool and ONCE values are unchanged; OwnLine is receive-only, so it never
 * carries SEND_SMS even when PC_NUMBER_CAPABILITIES is configured.
 */
export function siteCapabilities(siteId: SiteId, configured: readonly PcCapability[] = ['SEND_SMS']): PcCapability[] {
  if (siteId === 'linepool') return ['SMS_CODE'];
  if (siteId === 'ownline') return ['NUMBER_LEASE'];
  return ['NUMBER_LEASE', ...configured];
}
