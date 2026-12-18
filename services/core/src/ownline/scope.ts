import { domainToASCII } from 'node:url';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import type { ScopedRequest } from '../shop-scope.js';
import { isLeaseFamily } from '../lease-family.js';

/** What the requested host serves. Only server-side resolution decides the shop; clients never pass a shop id. */
export type OwnlineScope =
  | { kind: 'OFFICIAL'; host: string }
  | { kind: 'SHOP'; host: string; shopId: string }
  | { kind: 'REDIRECT'; host: string; location: string }
  | { kind: 'UNKNOWN'; host: string };

export type OwnlineScopedRequest = ScopedRequest & { ownlineScope?: OwnlineScope };

const CACHE_MS = 30_000;

export function normalizeHost(raw: string | undefined): string {
  const host = (raw ?? '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  if (!host) return '';
  return domainToASCII(host) || '';
}

/** Labels under a shop base domain that never name a shop (infrastructure and look-alike names). */
export const RESERVED_SHOP_LABELS: ReadonlySet<string> = new Set([
  'www', 'api', 'admin', 'agent', 'mail', 'smtp', 'imap', 'pop', 'ftp', 'static', 'cdn', 'assets', 'img', 'm', 'app',
  'status', 'docs', 'help', 'support', 'blog', 'ns', 'ns1', 'ns2', 'test', 'dev', 'staging', 'official', 'ownline',
  'pay', 'payment', 'login', 'account', 'console', 'dashboard', 'webhook', 'webhooks',
]);

@Injectable()
export class OwnlineScopes {
  private readonly cache = new Map<string, { scope: OwnlineScope; until: number }>();
  readonly officialHosts: ReadonlySet<string>;
  /** Shop base domains; [0] is current, the rest are former bases that redirect. */
  readonly shopBaseDomains: readonly string[];

  constructor(private readonly db: Database, private readonly environment: Environment) {
    const values = environment.values;
    const hosts = new Set(values.OWNLINE_OFFICIAL_HOSTS.map(normalizeHost).filter(Boolean));
    // Keep the established OwnLine host alias setting; WEB_ORIGIN always adds the active site's official host.
    hosts.add(normalizeHost(new URL(values.WEB_ORIGIN).host));
    if (values.NODE_ENV !== 'production') { hosts.add('127.0.0.1'); hosts.add('localhost'); }
    this.officialHosts = hosts;
    this.shopBaseDomains = [...new Set(values.OWNLINE_SHOP_BASE_DOMAINS.map(normalizeHost).filter(Boolean))];
  }

  /** The shop base a host sits directly under, with its single label; null when it is not a default shop address. */
  private baseLabel(host: string): { label: string; base: string } | null {
    for (const base of this.shopBaseDomains) {
      if (!host.endsWith(`.${base}`)) continue;
      const label = host.slice(0, -(base.length + 1));
      return label && !label.includes('.') ? { label, base } : null;
    }
    return null;
  }

  /** True for any host at or under a shop base domain; such hosts are ours and cannot be bound as agent domains. */
  isUnderShopBase(host: string) {
    return this.shopBaseDomains.some(base => host === base || host.endsWith(`.${base}`));
  }

  /** The default address of a shop slug on the current base, or null when default addresses are off. */
  defaultShopHost(slug: string | null | undefined) {
    const base = this.shopBaseDomains[0];
    return base && slug && !RESERVED_SHOP_LABELS.has(slug) ? `${slug}.${base}` : null;
  }

  /** Where buyers reach a shop: its active primary custom domain, else its default address. */
  shopHost(slug: string | null | undefined, primaryHost: string | null | undefined) {
    return primaryHost || this.defaultShopHost(slug);
  }

  /** The scheme used when building links to a shop host (production is always https). */
  get scheme() { return new URL(this.environment.values.WEB_ORIGIN).protocol.replace(':', ''); }

  /** Official hosts use WEB_ORIGIN; other shop hosts reuse its scheme and, outside production, its port. */
  originFor(host: string) {
    const web = new URL(this.environment.values.WEB_ORIGIN);
    if (normalizeHost(web.host) === host) return web.origin;
    const port = this.environment.values.NODE_ENV !== 'production' && web.port ? `:${web.port}` : '';
    return `${web.protocol}//${host}${port}`;
  }

  invalidate() { this.cache.clear(); }

  async resolve(host: string): Promise<OwnlineScope> {
    if (!host) return { kind: 'UNKNOWN', host };
    if (this.officialHosts.has(host)) return { kind: 'OFFICIAL', host };
    if (this.environment.siteId === 'duplex') return { kind: 'UNKNOWN', host };
    const cached = this.cache.get(host);
    if (cached && cached.until > Date.now()) return cached.scope;
    const { rows: [row] } = await this.db.query<{ shop_id: string; status: string; redirect_live: boolean; primary_host: string | null }>(
      `SELECT d.shop_id,d.status,(d.status='REDIRECTING' AND d.redirect_until>now()) AS redirect_live,
          (SELECT p.hostname FROM ownline_shop_domains p WHERE p.shop_id=d.shop_id AND p.status='ACTIVE' AND p.is_primary) AS primary_host
        FROM ownline_shop_domains d JOIN shops s ON s.id=d.shop_id AND s.site_id=$2 AND s.kind='AGENT' AND s.status='ACTIVE'
        WHERE d.hostname=$1 AND d.status IN ('ACTIVE','REDIRECTING')`, [host, this.environment.siteId]);
    let scope: OwnlineScope = { kind: 'UNKNOWN', host };
    if (row?.status === 'ACTIVE') scope = { kind: 'SHOP', host, shopId: row.shop_id };
    else if (row?.redirect_live && row.primary_host) scope = { kind: 'REDIRECT', host, location: this.originFor(row.primary_host) };
    else if (!row) scope = await this.resolveDefaultAddress(host) ?? scope;
    this.cache.set(host, { scope, until: Date.now() + CACHE_MS });
    return scope;
  }

  /** `{slug}.{base}`: serves the agent shop, or redirects to its primary custom domain / the current base. */
  private async resolveDefaultAddress(host: string): Promise<OwnlineScope | null> {
    const match = this.baseLabel(host);
    if (!match || RESERVED_SHOP_LABELS.has(match.label)) return null;
    const { rows: [shop] } = await this.db.query<{ shop_id: string; primary_host: string | null }>(
      `SELECT s.id AS shop_id,
          (SELECT d.hostname FROM ownline_shop_domains d WHERE d.shop_id=s.id AND d.status='ACTIVE' AND d.is_primary) AS primary_host
        FROM ownline_shop_profiles p JOIN shops s ON s.id=p.shop_id
        WHERE p.slug=$1 AND s.site_id=current_setting('app.site_id') AND s.kind='AGENT' AND s.status='ACTIVE'`, [match.label]);
    if (!shop) return null;
    // One shop, one sign-in: a bound custom domain takes over, and former bases forward to the current one.
    if (shop.primary_host) return { kind: 'REDIRECT', host, location: this.originFor(shop.primary_host) };
    if (match.base !== this.shopBaseDomains[0]) return { kind: 'REDIRECT', host, location: this.originFor(`${match.label}.${this.shopBaseDomains[0]}`) };
    return { kind: 'SHOP', host, shopId: shop.shop_id };
  }

  /** The shop whose numbers and prices a scope sells: the shop of the domain, or the current official shop. */
  async sellingShopId(scope: OwnlineScope): Promise<string | null> {
    if (scope.kind === 'SHOP') return scope.shopId;
    if (scope.kind !== 'OFFICIAL') return null;
    const { rows: [shop] } = await this.db.query<{ id: string }>(
      `SELECT id FROM shops WHERE site_id=$1 AND kind='OFFICIAL' AND status='ACTIVE' ORDER BY created_at,id LIMIT 1`, [this.environment.siteId]);
    return shop?.id ?? null;
  }
}

/** Paths that answer on every host (health, site discovery, certificate pre-check, signed internal bridges). */
const anyHostPaths = new Set([
  '/api/health', '/api/ownline/site', '/api/ownline/domains/tls-check', '/api/duplex/telegram/webhook',
  '/api/internal/hosting/sync-plan', '/api/internal/hosting/revoke-request', '/api/internal/hosting/revoke-cancel',
]);
/** Back-office surfaces exist only on official hosts; shop domains never expose them. */
const officialOnlyPrefixes = ['/api/ownline/admin', '/api/ownline/agent', '/api/duplex/admin', '/api/duplex/agent', '/api/pc', '/api/admin', '/api/ownline/referral', '/api/ownline/campaigns', '/api/ownline/app', '/api/ownline/feedback'];

/**
 * Global OwnLine guard: resolves the host once per request and attaches both the commerce scope and the buyer
 * account scope. Unknown hosts and redirecting hosts get a neutral 404 from every API except `anyHostPaths`.
 */
@Injectable()
export class OwnlineHostGuard implements CanActivate {
  constructor(private readonly scopes: OwnlineScopes) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<OwnlineScopedRequest>();
    const scope = await this.scopes.resolve(normalizeHost(request.hostname));
    request.ownlineScope = scope;
    // Express matches routes case-insensitively and tolerates repeated slashes, so normalize the same way before the
    // official-only check; otherwise /api/OWNLINE/... slipped past it on shop domains.
    const path = (request.originalUrl ?? request.url).split('?')[0]!.toLowerCase().replace(/\/{2,}/g, '/').replace(/\/+$/, '');
    if (anyHostPaths.has(path)) return true;
    if (scope.kind === 'UNKNOWN' || scope.kind === 'REDIRECT') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    if (scope.kind === 'SHOP' && officialOnlyPrefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`))) {
      throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    }
    request.userScope = { shopId: scope.kind === 'SHOP' ? scope.shopId : null, origin: this.scopes.originFor(scope.host) };
    return true;
  }
}

export function ownlineScopeOf(request: Request): OwnlineScope {
  const scope = (request as OwnlineScopedRequest).ownlineScope;
  if (!scope) throw new ApiFailure(500, 'INTERNAL_ERROR', 'Request scope was not resolved');
  return scope;
}
