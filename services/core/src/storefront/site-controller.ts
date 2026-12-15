import { Controller, Get, Header, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { OwnlineScopes, ownlineScopeOf } from '../ownline/scope.js';
import { OwnlineShops } from '../ownline/shops.js';
import { RegistrationEmail } from '../registration-email.js';
import { TurnstileVerifier } from '../turnstile.js';
import { buildTenantCapabilities, readDuplexRuntimeSwitches } from './capabilities.js';
import { buildStorefrontOpenApiDocument } from './openapi.js';

/**
 * Storefront discovery & contract metadata (`/api/storefront/v1/site` & `/api/storefront/v1/openapi.json`).
 * Exposes `capabilities: TenantCapabilities` (product scope + live runtime switches)
 * so standalone storefronts adapt dynamically without build flags.
 */
@Controller('storefront/v1')
export class StorefrontSiteController {
  private cachedOpenApi: Record<string, unknown> | null = null;

  constructor(
    private readonly db: Database,
    private readonly shops: OwnlineShops,
    private readonly environment: Environment,
    private readonly scopes: OwnlineScopes,
    private readonly turnstile: TurnstileVerifier,
    private readonly registrationEmail: RegistrationEmail,
  ) {}

  @Get('site')
  async site(@Req() request: Request) {
    const [site, runtime] = await Promise.all([
      this.shops.site(ownlineScopeOf(request)),
      readDuplexRuntimeSwitches(this.db, this.environment),
    ]);
    const capabilities = buildTenantCapabilities(
      this.environment,
      this.registrationEmail.required,
      site.kind === 'OFFICIAL',
      runtime,
    );
    const turnstileSiteKey = this.turnstile.siteKeyFor(request);
    if (site.kind === 'OFFICIAL') {
      return {
        data: {
          ...site,
          packs: capabilities.smsPacks,
          shopBaseDomain: this.scopes.shopBaseDomains[0] ?? null,
          turnstileSiteKey,
          capabilities,
        },
      };
    }
    if (site.kind === 'SHOP') {
      return {
        data: {
          ...site,
          packs: capabilities.smsPacks,
          turnstileSiteKey,
          capabilities,
        },
      };
    }
    return { data: { ...site, capabilities } };
  }

  @Get('openapi.json')
  @Header('Cache-Control', 'public, max-age=300')
  openApi() {
    this.cachedOpenApi ??= buildStorefrontOpenApiDocument('/api/storefront/v1', this.environment.cookieName);
    return this.cachedOpenApi;
  }
}
