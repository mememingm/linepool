import type { PcCapability } from '@westripa/contracts';
import type { SiteId } from '../environment.js';
import { isLeaseFamily } from '../lease-family.js';

/**
 * PinClode capabilities a site may hold. LinePool and ONCE values are unchanged; lease-family sites are receive-only, so they never
 * carry SEND_SMS even when PC_NUMBER_CAPABILITIES is configured.
 */
export function siteCapabilities(siteId: SiteId, configured: readonly PcCapability[] = ['SEND_SMS']): PcCapability[] {
  if (siteId === 'linepool') return ['SMS_CODE'];
  if (isLeaseFamily(siteId)) return ['NUMBER_LEASE'];
  return ['NUMBER_LEASE', ...configured];
}
