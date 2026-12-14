import { readFileSync, statSync } from 'node:fs';
import { Body, Controller, Get, Injectable, Logger, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { EpusdtProvider } from '../payment/epusdt.js';
import { OwnlineScopes } from './scope.js';
import { OwnlineShops } from './shops.js';
import { isLeaseFamily } from '../lease-family.js';

/**
 * Agent-shop payment (scheme A, 2026-11-20): every agent shop collects with its own Epusdt merchant, so buyer money
 * goes straight to the agent's address and the platform never settles anything. An agent applies in its console; an
 * admin opens a PID for it on the gateway and writes it to the server file `OWNLINE_SHOP_PAYMENTS_FILE`:
 *
 *   { "<shop uuid>": { "pid": "...", "secretKey": "...", "network": "tron", "token": "usdt", "enabled": true } }
 *
 * Secrets never enter the database. The file is re-read when its modification time changes, so no restart is needed.
 * Base URL, notify URL, currency and payment hosts are shared with the official site's Epusdt settings.
 * Applications and reviews are `admin_audit` rows (no schema change).
 */
const fileEntrySchema = z.object({
  pid: z.string().trim().min(1),
  secretKey: z.string().trim().min(1),
  network: z.string().trim().min(1).optional(),
  token: z.string().trim().min(1).optional(),
  enabled: z.boolean().default(true),
});
const fileSchema = z.record(z.uuid(), fileEntrySchema);
type FileEntry = z.infer<typeof fileEntrySchema>;

const APPLY = 'OWNLINE_PAYMENT_APPLY';
const REVIEW = 'OWNLINE_PAYMENT_REVIEW';

export type OwnlineShopPaymentStatus = 'NONE' | 'PENDING' | 'ACTIVE' | 'REJECTED' | 'DISABLED';
export type OwnlineShopPaymentView = {
  status: OwnlineShopPaymentStatus; appliedAt: string | null; contact: string | null; note: string | null;
  reviewedAt: string | null; reviewReason: string | null;
};

const applyInputSchema = z.strictObject({
  contact: z.string().trim().min(1).max(200),
  note: z.string().trim().max(500).default(''),
});
const reviewInputSchema = z.strictObject({
  decision: z.enum(['DONE', 'REJECTED']),
  reason: z.string().trim().min(1).max(500),
});

type AuditRow = { action: string; after_data: Record<string, unknown> | null; reason: string; created_at: Date };

@Injectable()
export class OwnlineShopPayments {
  private readonly logger = new Logger(OwnlineShopPayments.name);
  private loaded: { mtimeMs: number; entries: Map<string, FileEntry> } | null = null;
  private readonly providers = new Map<string, { key: string; provider: EpusdtProvider }>();

  constructor(private readonly db: Database, private readonly environment: Environment,
    private readonly scopes: OwnlineScopes, private readonly shops: OwnlineShops) {}

  private entries(): Map<string, FileEntry> {
    const path = this.environment.values.OWNLINE_SHOP_PAYMENTS_FILE;
    if (!path) return new Map();
    let mtimeMs: number;
    try { mtimeMs = statSync(path).mtimeMs; } catch { return new Map(); }
    if (this.loaded?.mtimeMs === mtimeMs) return this.loaded.entries;
    try {
      const parsed = fileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
      this.loaded = { mtimeMs, entries: new Map(Object.entries(parsed)) };
      this.providers.clear();
    } catch (error) {
      // Keep serving the last good copy; never log the file content (it holds secrets).
      this.logger.error(`Shop payment file is invalid: ${error instanceof z.ZodError ? 'schema mismatch' : 'unreadable JSON'}`);
      if (!this.loaded) this.loaded = { mtimeMs, entries: new Map() };
    }
    return this.loaded.entries;
  }

  /** Existing orders use their shop's configured merchant even after checkout is disabled. */
  async provider(shopId: string, purpose: 'checkout' | 'existing-order' = 'checkout'): Promise<EpusdtProvider | null> {
    const config = this.environment.values;
    if (config.PAYMENT_MODE !== 'real' || config.PAYMENT_PROVIDER !== 'epusdt') return null;
    const existingOrder = purpose === 'existing-order';
    const entry = this.entries().get(shopId);
    if (!entry || (!existingOrder && !entry.enabled)) return null;
    const { rows: [shop] } = await this.db.query<{ slug: string | null; primary_host: string | null }>(`SELECT p.slug,
        (SELECT d.hostname FROM ownline_shop_domains d WHERE d.shop_id=s.id AND d.status='ACTIVE' AND d.is_primary) AS primary_host
      FROM shops s LEFT JOIN ownline_shop_profiles p ON p.shop_id=s.id
      WHERE s.id=$1 AND s.site_id=current_setting('app.site_id') AND ($2::boolean OR (s.kind='AGENT' AND s.status='ACTIVE'))`, [shopId, existingOrder]);
    if (!shop) return null;
    // After paying, send the buyer back to the same path on the shop's own domain or default address.
    let redirectUrl: string | undefined;
    const shopHost = this.scopes.shopHost(shop.slug, shop.primary_host);
    if (config.EPUSDT_REDIRECT_URL && shopHost) {
      const official = new URL(config.EPUSDT_REDIRECT_URL);
      redirectUrl = `${this.scopes.originFor(shopHost)}${official.pathname}${official.search}`;
    }
    const key = JSON.stringify([entry.pid, entry.secretKey, entry.network, entry.token, redirectUrl]);
    const cached = this.providers.get(shopId);
    if (cached?.key === key) return cached.provider;
    try {
      const provider = new EpusdtProvider({
        baseUrl: config.EPUSDT_BASE_URL ?? '', pid: entry.pid, secretKey: entry.secretKey,
        notifyUrl: config.EPUSDT_NOTIFY_URL ?? '', redirectUrl,
        network: entry.network ?? config.EPUSDT_NETWORK, token: entry.token ?? config.EPUSDT_TOKEN,
        currency: config.EPUSDT_CURRENCY, paymentHosts: config.EPUSDT_PAYMENT_HOSTS ?? [],
      });
      this.providers.set(shopId, { key, provider });
      return provider;
    } catch {
      this.logger.error(`Shop payment config for ${shopId} is unusable`);
      return null;
    }
  }

  private viewFromRows(shopId: string, apply: AuditRow | null, latestReview: AuditRow | null, entries = this.entries()): OwnlineShopPaymentView {
    const review = latestReview && (!apply || latestReview.created_at >= apply.created_at) ? latestReview : null;
    const entry = entries.get(shopId);
    let status: OwnlineShopPaymentStatus = 'NONE';
    if (entry?.enabled) status = 'ACTIVE';
    else if (entry && !entry.enabled) status = 'DISABLED';
    else if (review?.after_data?.decision === 'REJECTED') status = 'REJECTED';
    else if (apply) status = 'PENDING';
    return {
      status, appliedAt: apply?.created_at.toISOString() ?? null,
      contact: typeof apply?.after_data?.contact === 'string' ? apply.after_data.contact : null,
      note: typeof apply?.after_data?.note === 'string' ? apply.after_data.note : null,
      reviewedAt: review?.created_at.toISOString() ?? null, reviewReason: review?.reason ?? null,
    };
  }

  private async view(shopId: string): Promise<OwnlineShopPaymentView> {
    const { rows } = await this.db.query<AuditRow>(`SELECT action,after_data,reason,created_at FROM admin_audit
      WHERE target_id=$1 AND action IN ('${APPLY}','${REVIEW}') ORDER BY created_at DESC,id DESC LIMIT 20`, [`shop/${shopId}`]);
    const apply = rows.find(row => row.action === APPLY) ?? null;
    const review = rows.find(row => row.action === REVIEW) ?? null;
    return this.viewFromRows(shopId, apply, review);
  }

  async agentStatus(request: SessionRequest) {
    const shop = await this.shops.requireAgentShop(request.user);
    if (shop.kind !== 'AGENT') throw new ApiFailure(409, 'OFFICIAL_SHOP_PAYMENT', 'The official shop uses the site payment');
    return this.view(shop.shopId);
  }

  async apply(request: SessionRequest, input: z.infer<typeof applyInputSchema>) {
    const shop = await this.shops.requireActiveAgentShop(request.user);
    if (shop.kind !== 'AGENT') throw new ApiFailure(409, 'OFFICIAL_SHOP_PAYMENT', 'The official shop uses the site payment');
    const current = await this.view(shop.shopId);
    if (current.status === 'PENDING' || current.status === 'ACTIVE') {
      throw new ApiFailure(409, 'PAYMENT_APPLICATION_OPEN', 'An application is already pending or payment is already open');
    }
    await this.db.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,after_data) VALUES($1,$2,$3,$4,$5::jsonb)`,
      [request.user.id, APPLY, `shop/${shop.shopId}`, 'agent applied for shop payment',
        JSON.stringify({ contact: input.contact, note: input.note })]);
    return this.view(shop.shopId);
  }

  async adminList() {
    const { rows } = await this.db.query<{ id: string; name: string | null; agent_name: string; slug: string | null; primary_host: string | null }>(`SELECT s.id,
        NULLIF(p.name,'') AS name,g.name AS agent_name,p.slug,
        (SELECT d.hostname FROM ownline_shop_domains d WHERE d.shop_id=s.id AND d.status='ACTIVE' AND d.is_primary) AS primary_host
      FROM shops s JOIN agents g ON g.id=s.agent_id LEFT JOIN ownline_shop_profiles p ON p.shop_id=s.id
      WHERE s.site_id=current_setting('app.site_id') AND s.kind='AGENT' AND s.status='ACTIVE' ORDER BY s.created_at DESC,s.id`);
    const targetIds = rows.map(row => `shop/${row.id}`);
    const latestByTarget = new Map<string, { apply: AuditRow | null; review: AuditRow | null }>();
    if (targetIds.length > 0) {
      const { rows: audits } = await this.db.query<AuditRow & { target_id: string }>(
        `SELECT DISTINCT ON (target_id, action) target_id, action, after_data, reason, created_at
          FROM admin_audit
          WHERE target_id=ANY($1::text[]) AND action IN ('${APPLY}','${REVIEW}')
          ORDER BY target_id, action, created_at DESC, id DESC`, [targetIds]);
      for (const audit of audits) {
        let pair = latestByTarget.get(audit.target_id);
        if (!pair) { pair = { apply: null, review: null }; latestByTarget.set(audit.target_id, pair); }
        if (audit.action === APPLY) pair.apply = audit;
        else if (audit.action === REVIEW) pair.review = audit;
      }
    }
    const entries = this.entries();
    const items = rows.map(row => {
      const pair = latestByTarget.get(`shop/${row.id}`);
      return {
        shopId: row.id, shopName: row.name ?? row.agent_name, agentName: row.agent_name, primaryHost: row.primary_host,
        shopHost: this.scopes.shopHost(row.slug, row.primary_host),
        ...this.viewFromRows(row.id, pair?.apply ?? null, pair?.review ?? null, entries),
      };
    });
    const order: Record<OwnlineShopPaymentStatus, number> = { PENDING: 0, ACTIVE: 1, DISABLED: 2, REJECTED: 3, NONE: 4 };
    return items.sort((a, b) => order[a.status] - order[b.status]);
  }

  async review(request: SessionRequest, shopId: string, input: z.infer<typeof reviewInputSchema>) {
    const before = await this.view(shopId);
    if (before.status !== 'PENDING') throw new ApiFailure(409, 'PAYMENT_APPLICATION_STATE', 'Only a pending application can be reviewed');
    await this.db.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)`,
      [request.user.id, REVIEW, `shop/${shopId}`, input.reason, JSON.stringify({ status: before.status }),
        JSON.stringify({ decision: input.decision })]);
    return this.view(shopId);
  }
}

/** The signed-in agent's own shop only; no endpoint accepts a shop id. */
@Controller('ownline/agent')
@UseGuards(SessionGuard)
export class OwnlineAgentShopPaymentController {
  constructor(private readonly payments: OwnlineShopPayments) {}

  @Get('payment')
  async status(@Req() request: SessionRequest) { return { data: await this.payments.agentStatus(request) }; }

  @Post('payment/apply')
  async apply(@Req() request: SessionRequest, @Body(new SchemaPipe(applyInputSchema)) input: z.infer<typeof applyInputSchema>) {
    return { data: await this.payments.apply(request, input) };
  }
}

@Controller('ownline/admin')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminShopPaymentController {
  constructor(private readonly payments: OwnlineShopPayments) {}

  @Get('shop-payments')
  async list() { return { data: await this.payments.adminList() }; }

  @Post('shop-payments/:shopId/review')
  async review(@Req() request: SessionRequest, @Param('shopId', new SchemaPipe(z.uuid())) shopId: string,
    @Body(new SchemaPipe(reviewInputSchema)) input: z.infer<typeof reviewInputSchema>) {
    return { data: await this.payments.review(request, shopId, input) };
  }
}
