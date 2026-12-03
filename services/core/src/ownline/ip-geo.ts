import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Reader } from 'mmdb-lib';

/**
 * 2026-12-03: admin-only IP lookup for the analytics drill-down. Reads the free DB-IP Lite city and ASN databases
 * (CC BY 4.0, https://db-ip.com) from OWNLINE_GEOIP_DIR (default /var/lib/ownline/geoip). The files are loaded on the
 * first lookup and reloaded when they change, so a monthly download needs no restart. A missing file only leaves the
 * place or network empty; it never fails the report.
 */
export type OwnlineIpGeo = {
  country: string | null; region: string | null; city: string | null;
  asn: number | null; org: string | null; hosting: boolean;
};

type CityRecord = {
  country?: { iso_code?: string; names?: Record<string, string> };
  subdivisions?: { names?: Record<string, string> }[];
  city?: { names?: Record<string, string> };
};
type AsnRecord = { autonomous_system_number?: number; autonomous_system_organization?: string };
type Loaded<T> = { reader: Reader<T & object> | null; mtime: number; checked: number };

const directory = () => process.env.OWNLINE_GEOIP_DIR || '/var/lib/ownline/geoip';
const cache: { city?: Loaded<CityRecord>; asn?: Loaded<AsnRecord> } = {};

function open<T>(file: string, slot: 'city' | 'asn'): Reader<T & object> | null {
  const now = Date.now();
  const current = cache[slot] as Loaded<T> | undefined;
  if (current && now - current.checked < 60_000) return current.reader;
  const path = join(directory(), file);
  try {
    const mtime = statSync(path).mtimeMs;
    if (current?.reader && current.mtime === mtime) {
      current.checked = now;
      return current.reader;
    }
    const reader = new Reader<T & object>(readFileSync(path));
    (cache as Record<string, Loaded<unknown>>)[slot] = { reader, mtime, checked: now };
    return reader;
  } catch {
    (cache as Record<string, Loaded<unknown>>)[slot] = { reader: null, mtime: 0, checked: now };
    return null;
  }
}

/** Cloud, hosting, VPN and CDN networks: a visit from one is a server, a crawler or a proxy, not a phone or home line. */
const HOSTING = /amazon|aws|google|microsoft|azure|alibaba|aliyun|tencent|huawei cloud|baidu|digitalocean|linode|akamai|vultr|choopa|ovh|hetzner|contabo|oracle|cloudflare|fastly|leaseweb|m247|datacamp|cdn77|scaleway|ionos|hostinger|godaddy|hosting|host|server|cloud|data ?cent|vps|colo|zenlayer|cogent|psychz|quadranet|g-core|gcore|kaopu|dmit|bandwagon|racknerd|it7|hurricane|packet|equinix|telegram|facebook|meta platforms|apple inc|yandex|bytedance|byteplus|mullvad|nordvpn|proton|expressvpn|private internet|surfshark|datapacket|tzulo/i;

export function lookupIp(ip: string | null | undefined): OwnlineIpGeo | null {
  if (!ip) return null;
  let city: CityRecord | null = null, asn: AsnRecord | null = null;
  try { city = open<CityRecord>('dbip-city-lite.mmdb', 'city')?.get(ip) ?? null; } catch { city = null; }
  try { asn = open<AsnRecord>('dbip-asn-lite.mmdb', 'asn')?.get(ip) ?? null; } catch { asn = null; }
  if (!city && !asn) return null;
  const pick = (names?: Record<string, string>) => names?.['zh-CN'] ?? names?.en ?? null;
  const org = asn?.autonomous_system_organization ?? null;
  return {
    country: city?.country?.iso_code ?? null,
    region: pick(city?.subdivisions?.[0]?.names),
    city: pick(city?.city?.names),
    asn: asn?.autonomous_system_number ?? null,
    org,
    hosting: Boolean(org && HOSTING.test(org)),
  };
}

/** Test hook: forget loaded readers. */
export function resetIpGeoCache() {
  delete cache.city;
  delete cache.asn;
}
