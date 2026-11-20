import { domainToASCII } from 'node:url';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import type { ScopedRequest } from '../shop-scope.js';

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

@Injectable()
export class OwnlineScopes {
  private readonly cache = new Map<string, { scope: OwnlineScope; until: number }>();
  readonly officialHosts: ReadonlySet<string>;

  constructor(private readonly db: Database, private readonly environment: Environment) {
    const values = environment.values;
    const hosts = new Set(values.OWNLINE_OFFICIAL_HOSTS.map(normalizeHost).filter(Boolean));
    hosts.add(normalizeHost(new URL(values.WEB_ORIGIN).host));
    if (values.NODE_ENV !== 'production') { hosts.add('127.0.0.1'); hosts.add('localhost'); }
    this.officialHosts = hosts;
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
    const cached = this.cache.get(host);
    if (cached && cached.until > Date.now()) return cached.scope;
    const { rows: [row] } = await this.db.query<{ shop_id: string; status: string; redirect_live: boolean; primary_host: string | null }>(
      `SELECT d.shop_id,d.status,(d.status='REDIRECTING' AND d.redirect_until>now()) AS redirect_live,
          (SELECT p.hostname FROM ownline_shop_domains p WHERE p.shop_id=d.shop_id AND p.status='ACTIVE' AND p.is_primary) AS primary_host
        FROM ownline_shop_domains d JOIN shops s ON s.id=d.shop_id AND s.site_id='ownline' AND s.status='ACTIVE'
        WHERE d.hostname=$1 AND d.status IN ('ACTIVE','REDIRECTING')`, [host]);
    let scope: OwnlineScope = { kind: 'UNKNOWN', host };
    if (row?.status === 'ACTIVE') scope = { kind: 'SHOP', host, shopId: row.shop_id };
    else if (row?.redirect_live && row.primary_host) scope = { kind: 'REDIRECT', host, location: this.originFor(row.primary_host) };
    this.cache.set(host, { scope, until: Date.now() + CACHE_MS });
    return scope;
  }

  /** The shop whose numbers and prices a scope sells: the shop of the domain, or the current official shop. */
  async sellingShopId(scope: OwnlineScope): Promise<string | null> {
    if (scope.kind === 'SHOP') return scope.shopId;
    if (scope.kind !== 'OFFICIAL') return null;
    const { rows: [shop] } = await this.db.query<{ id: string }>(
      `SELECT id FROM shops WHERE site_id='ownline' AND kind='OFFICIAL' AND status='ACTIVE' ORDER BY created_at,id LIMIT 1`);
    return shop?.id ?? null;
  }
}

/** Paths that answer on every host (health, site discovery, certificate pre-check). */
const anyHostPaths = new Set(['/api/health', '/api/ownline/site', '/api/ownline/domains/tls-check']);
/** Back-office surfaces exist only on official hosts; shop domains never expose them. */
const officialOnlyPrefixes = ['/api/ownline/admin', '/api/ownline/agent', '/api/pc', '/api/admin', '/api/ownline/referral'];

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
