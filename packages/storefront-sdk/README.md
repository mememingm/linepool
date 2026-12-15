# `@westripa/storefront-sdk`

Zero-dependency TypeScript SDK & offline fake sandbox for **Westripa Storefront API v1** (`/api/storefront/v1/*`).

Build standalone C-side storefronts (React, Vite, Next.js, Astro, Vue) without importing `@westripa/contracts`, NestJS code, or hardcoding `SITE_ID` / `IS_DUPLEX` flags.

## Browser Deployment & Domain Integration (Important)

Platform sessions use `HttpOnly; SameSite=Lax` cookies (`ownline_session` on `SITE_ID=ownline`; `duplex_session` on `SITE_ID=duplex`), and the backend enforces strict host resolution, CORS, and `OriginGuard` on writes.

- **Browser storefronts (Recommended & Required for Cookies)**:
  1. Register the storefront's domain as an official host (`OWNLINE_OFFICIAL_HOSTS` / `WEB_ORIGIN`) or verified shop domain.
  2. Configure your reverse proxy (Nginx / Caddy / Cloudflare) to serve the frontend and forward `/api/*` to `@westripa/platform-core` while preserving the storefront's `Host` header.
  3. Initialize `createStorefrontClient()` with the default **relative path** (`baseUrl: ''`, `credentials: 'same-origin'`).
- **Server-side / BFF / Native clients**:
  - May set `baseUrl` directly to the registered host origin (server-to-server requests are not subject to browser `SameSite=Lax` or CORS restrictions).

## Installing in an External Repository

Inside this monorepo, add `"@westripa/storefront-sdk": "1.0.0"` to your workspace `package.json`.  
For an independent Git repository (while the package remains private), distribute a versioned build artifact via:
- `npm pack --workspace @westripa/storefront-sdk` (install the generated `.tgz`), or
- a private npm registry / GitHub Packages release.

## Quickstart

```ts
import {
  createIdempotencyKey,
  createStorefrontClient,
  createFakeStorefrontClient,
} from '@westripa/storefront-sdk';

// 1. Live mode behind same-origin reverse proxy (/api -> platform-core)
export const storefront = createStorefrontClient();

// 2. Local dev offline sandbox (zero backend / Postgres / Stripe required)
export const sandbox = createFakeStorefrontClient({ siteId: 'ownline', signedIn: true });

// 3. Discover brand, product support, and live runtime switches dynamically
const site = await storefront.site.get();
if (site.capabilities.twoWaySms) {
  // Product supports two-way SMS AND operational switch is currently enabled
}

// 4. Browse US numbers, hold, and rent with an operation-scoped Idempotency-Key
const { areas } = await storefront.catalog.areas();
const { items } = await storefront.catalog.numbers({ area: areas[0]?.code });
const hold = await storefront.holds.create({ numberId: items[0]!.id });

// Bind ONE key per checkout action and reuse it on retries to prevent double charges
const opKey = createIdempotencyKey();
const order = await storefront.orders.rent(
  {
    holdId: hold.id,
    planDays: hold.plans[0]!.days,
    quoteVersion: hold.plans[0]!.quoteVersion,
  },
  { idempotencyKey: opKey },
);
```

## OpenAPI 3.1.0 Contract

- Live endpoint (official hosts): `GET /api/storefront/v1/openapi.json`
- Checked-in snapshot: `packages/storefront-sdk/openapi/storefront-v1.openapi.json`
- Regenerate from backend Zod contracts: `npm run openapi:export`
