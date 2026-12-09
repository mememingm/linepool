import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { OwnlineAppAnalyticsBatch, OwnlineWebAnalyticsEvent } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { Authentication } from '../authentication.js';
import { OwnlineScopes, normalizeHost, type OwnlineScopedRequest } from './scope.js';

export const SERVER_EVENTS = ['number_hold', 'signup', 'login', 'recharge_create', 'recharge_paid',
  'recharge_cancel', 'rent_success', 'rent_fail', 'trial_claim', 'gift_redeem', 'first_sms', 'renew', 'pack_buy',
  'forward_setup'] as const;
export type OwnlineServerEvent = typeof SERVER_EVENTS[number];

export type OwnlineAnalyticsProps = Record<string, unknown>;
/** A committed business transition that makes a later async event eligible as official-web buyer traffic. */
export type OwnlineAnalyticsOrigin = { event: OwnlineServerEvent | readonly OwnlineServerEvent[]; key: string };
export type OwnlineAnalyticsOptions = {
  /** Persisted from an official-web event (never a client header on a non-web request). */
  visitorId?: string;
  /** Immutable business transition id; the same transition observed twice is stored once. */
  key?: string;
  /** Async settlement/callback: inherit the buyer web attribution of the originating transition. */
  origin?: OwnlineAnalyticsOrigin;
};

type WebContext = {
  channel: 'web'; visitorId: string; sessionId?: string; page?: string; referrerHost?: string | null;
  firstSource?: Record<string, string> | null; device?: string | null; lang?: string | null;
};
/** A request from the OwnLine app (076): identified by its random install id, never by a browser visitor. */
type AppContext = {
  channel: 'app'; installId: string; appVersion: string | null; platform: string | null; device: string | null;
  lang: string | null;
};
type RequestContext = WebContext | AppContext;

const uuid = z.string().uuid();
const appVersion = z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}(\+\d{1,6})?$/);
const appPlatform = z.enum(['android', 'ios']);
const appDevice = z.string().regex(/^[a-z0-9_-]{1,20}$/);
const appLang = z.enum(['zh', 'en']);
function parsedOr<T>(schema: z.ZodType<T>, value: unknown): T | null {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
const firstSourceSchema = z.record(z.string(), z.string().max(200)).nullable().optional();

function safeFirstSource(value: unknown) {
  const parsed = firstSourceSchema.safeParse(value);
  return parsed.success ? parsed.data ?? null : null;
}

/**
 * First-party OwnLine analytics (074). Buyer web events arrive through the controller; business events are recorded
 * after the business commit. Nothing here may fail a business operation: every write catches and logs.
 *
 * Attribution is official-host only: the official buyer web (X-Visitor-Id, channel 'web') or the OwnLine app
 * (X-Install-Id, channel 'app', 076). A request handler has an AsyncLocalStorage context created by
 * `OwnlineAnalyticsContextInterceptor`; anything else (worker jobs, payment callbacks) must either present a visitor id
 * persisted from an official-web event, or name the committed transition that made it eligible.
 */
@Injectable()
export class OwnlineAnalytics {
  private readonly context = new AsyncLocalStorage<RequestContext>();

  constructor(private readonly db: Database, private readonly environment: Environment,
    private readonly authentication: Authentication, private readonly scopes: OwnlineScopes) {}

  /** Runs the remaining request inside the web attribution context. Only official host requests are eligible. */
  runRequest<T>(request: OwnlineScopedRequest, work: () => T): T {
    const context = this.webContext(request);
    return context ? this.context.run(context, work) : work();
  }

  private webContext(request: OwnlineScopedRequest): RequestContext | null {
    if (this.environment.siteId !== 'ownline' || request.ownlineScope?.kind !== 'OFFICIAL') return null;
    const visitor = uuid.safeParse(request.get('X-Visitor-Id'));
    if (visitor.success) return { channel: 'web', visitorId: visitor.data };
    const install = uuid.safeParse(request.get('X-Install-Id'));
    if (!install.success) return null;
    return {
      channel: 'app', installId: install.data, appVersion: parsedOr(appVersion, request.get('X-App-Version')),
      platform: parsedOr(appPlatform, request.get('X-App-Platform')), device: parsedOr(appDevice, request.get('X-App-Device')),
      lang: parsedOr(appLang, request.get('X-App-Lang')),
    };
  }

  currentVisitorId(): string | undefined {
    const store = this.context.getStore();
    return store?.channel === 'web' ? store.visitorId : undefined;
  }

  /** The app install of the current request, when it came from the OwnLine app. */
  currentInstallId(): string | undefined {
    const store = this.context.getStore();
    return store?.channel === 'app' ? store.installId : undefined;
  }

  /**
   * Anonymous web batch. The server derives the account from the session; the body cannot choose it. Returns the number
   * of events stored; a database failure propagates so the caller can log it (the browser ignores the response).
   */
  async ingest(request: OwnlineScopedRequest, events: readonly OwnlineWebAnalyticsEvent[]) {
    const session = await this.authentication.getSession(request).catch(() => null);
    const hostChecks = new Map<string, Promise<boolean>>();
    const verifiedHost = (host: string) => {
      let check = hostChecks.get(host);
      if (!check) {
        check = this.scopes.resolve(normalizeHost(host)).then(scope => scope.kind === 'SHOP').catch(() => false);
        hostChecks.set(host, check);
      }
      return check;
    };
    const rows = await Promise.all(events.map(async event => {
      const firstSource = event.first_source ? { ...event.first_source } : null;
      if (firstSource?.shop_host && !await verifiedHost(firstSource.shop_host)) {
        if (!firstSource.ref_host) firstSource.ref_host = firstSource.shop_host;
        delete firstSource.shop_host;
      }
      return {
        event: event.event, page: event.page, user_id: session?.user.id ?? null, visitor_id: event.visitor_id,
        session_id: event.session_id, referrer_host: event.referrer_host ?? null, first_source: firstSource,
        device: event.device ?? null, lang: event.lang ?? null, props: event.props,
      };
    }));
    if (!rows.length) return 0;
    const origin = requestOrigin(request);
    const result = await this.db.query(`INSERT INTO ownline_analytics_events
      (event,source_kind,visitor_id,session_id,user_id,page,referrer_host,first_source,device,lang,props,ip,country)
      SELECT event,'WEB',visitor_id,session_id,user_id,page,referrer_host,first_source,device,lang,props,$2::inet,$3
      FROM jsonb_to_recordset($1::jsonb) AS x(event text,visitor_id uuid,session_id uuid,user_id uuid,page text,
        referrer_host text,first_source jsonb,device text,lang text,props jsonb)`, [JSON.stringify(rows), origin.ip, origin.country]);
    return result.rowCount ?? 0;
  }

  /** Links earlier anonymous events of this browser to the account, at most 500 rows in the last 30 days. */
  async linkVisitor(userId: string, visitorId: string) {
    if (!uuid.safeParse(visitorId).success) return 0;
    try {
      const result = await this.db.query(`UPDATE ownline_analytics_events SET user_id=$1
        WHERE id IN (SELECT id FROM ownline_analytics_events WHERE visitor_id=$2 AND user_id IS NULL
          AND created_at > now() - interval '30 days' ORDER BY created_at DESC LIMIT 500)`, [userId, visitorId]);
      return result.rowCount ?? 0;
    } catch (error) {
      console.error('OwnLine analytics link failed', { type: error instanceof Error ? error.name : 'unknown' });
      return 0;
    }
  }

  /**
   * App batch (076). Like the web batch, the account comes from the session only. Each event is dated by the server
   * from its `ago_ms`, so a wrong phone clock cannot move it. Returns the number of events stored.
   */
  async ingestApp(request: OwnlineScopedRequest, batch: OwnlineAppAnalyticsBatch) {
    const session = await this.authentication.getSession(request).catch(() => null);
    const now = Date.now();
    const rows = batch.events.map(event => ({
      event: event.event, session_id: event.session_id, props: event.props,
      created_at: new Date(now - event.ago_ms).toISOString(),
    }));
    const origin = requestOrigin(request);
    const result = await this.db.query(`INSERT INTO ownline_analytics_events
      (event,source_kind,channel,install_id,app_version,platform,device,lang,session_id,user_id,props,created_at,ip,country)
      SELECT x.event,'APP','app',$2::uuid,$3,$4,$5,$6,x.session_id,$7::uuid,x.props,x.created_at,$8::inet,$9
      FROM jsonb_to_recordset($1::jsonb) AS x(event text,session_id uuid,props jsonb,created_at timestamptz)`,
    [JSON.stringify(rows), batch.install_id, batch.app_version, batch.platform, batch.device ?? null, batch.lang ?? null,
      session?.user.id ?? null, origin.ip, origin.country]);
    return result.rowCount ?? 0;
  }

  /** Links this install's earlier signed-out app events to the account, at most 500 rows in the last 30 days. */
  async linkInstall(userId: string, installId: string) {
    if (!uuid.safeParse(installId).success) return 0;
    try {
      const result = await this.db.query(`UPDATE ownline_analytics_events SET user_id=$1
        WHERE id IN (SELECT id FROM ownline_analytics_events WHERE install_id=$2 AND user_id IS NULL
          AND created_at > now() - interval '30 days' ORDER BY created_at DESC LIMIT 500)`, [userId, installId]);
      return result.rowCount ?? 0;
    } catch (error) {
      console.error('OwnLine analytics link failed', { type: error instanceof Error ? error.name : 'unknown' });
      return 0;
    }
  }

  /**
   * Records a server-side business event after its own commit. Never throws: a lost analytics row must not fail or roll
   * back a rental, payment, or message.
   */
  async record(event: OwnlineServerEvent, userId: string, props: OwnlineAnalyticsProps,
    options: OwnlineAnalyticsOptions = {}) {
    try {
      const attribution = await this.attribution(userId, options);
      if (!attribution) return;
      if (attribution.channel === 'app') {
        await this.db.query(`INSERT INTO ownline_analytics_events
          (event,source_kind,channel,install_id,app_version,platform,device,lang,user_id,props,event_key)
          VALUES ($1,'SERVER','app',$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
          ON CONFLICT (event,event_key) WHERE event_key IS NOT NULL DO NOTHING`,
        [event, attribution.installId, attribution.appVersion, attribution.platform, attribution.device, attribution.lang,
          userId, JSON.stringify(props), options.key ?? null]);
        return;
      }
      await this.db.query(`INSERT INTO ownline_analytics_events
        (event,source_kind,visitor_id,session_id,user_id,page,referrer_host,first_source,device,lang,props,event_key)
        VALUES ($1,'SERVER',$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10::jsonb,$11)
        ON CONFLICT (event,event_key) WHERE event_key IS NOT NULL DO NOTHING`,
      [event, attribution.visitorId, attribution.sessionId ?? null, userId, attribution.page ?? null,
        attribution.referrerHost ?? null, attribution.firstSource ? JSON.stringify(attribution.firstSource) : null,
        attribution.device ?? null, attribution.lang ?? null, JSON.stringify(props), options.key ?? null]);
    } catch (error) {
      console.error('OwnLine analytics record failed', { type: error instanceof Error ? error.name : 'unknown' });
    }
  }

  private async attribution(userId: string, options: OwnlineAnalyticsOptions): Promise<RequestContext | null> {
    const store = this.context.getStore();
    if (store?.channel === 'app') return store;
    const visitorId = store?.visitorId
      ?? (options.visitorId && uuid.safeParse(options.visitorId).success ? options.visitorId : undefined);
    if (visitorId) {
      const { rows: [row] } = await this.db.query<Record<string, unknown>>(`SELECT session_id,page,referrer_host,
        first_source,device,lang FROM ownline_analytics_events
        WHERE visitor_id=$1 AND source_kind='WEB' ORDER BY created_at DESC LIMIT 1`, [visitorId]);
      return {
        channel: 'web', visitorId, sessionId: row?.session_id ? String(row.session_id) : undefined,
        page: row?.page ? String(row.page) : undefined, referrerHost: row?.referrer_host ? String(row.referrer_host) : null,
        firstSource: safeFirstSource(row?.first_source), device: row?.device ? String(row.device) : null,
        lang: row?.lang ? String(row.lang) : null,
      };
    }
    const origin = options.origin;
    if (origin) {
      const events = Array.isArray(origin.event) ? origin.event : [origin.event];
      const { rows: [row] } = await this.db.query<Record<string, unknown>>(`SELECT channel,install_id,app_version,platform,
        visitor_id,session_id,page,referrer_host,first_source,device,lang FROM ownline_analytics_events
        WHERE event=ANY($1::text[]) AND event_key=$2 AND user_id=$3 ORDER BY created_at DESC LIMIT 1`,
      [events, origin.key, userId]);
      const text = (value: unknown) => value ? String(value) : null;
      if (row?.channel === 'app' && row.install_id) {
        return {
          channel: 'app', installId: String(row.install_id), appVersion: text(row.app_version), platform: text(row.platform),
          device: text(row.device), lang: text(row.lang),
        };
      }
      if (row?.visitor_id) {
        return {
          channel: 'web', visitorId: String(row.visitor_id), sessionId: row.session_id ? String(row.session_id) : undefined,
          page: row.page ? String(row.page) : undefined, referrerHost: row.referrer_host ? String(row.referrer_host) : null,
          firstSource: safeFirstSource(row.first_source), device: row.device ? String(row.device) : null,
          lang: row.lang ? String(row.lang) : null,
        };
      }
    }
    return null;
  }
}

/**
 * 2026-12-03: where a browser/app batch came from. `request.ip` is the visitor address because nginx restores it from
 * Cloudflare (set_real_ip_from) and Express trusts only the local proxy (TRUSTED_PROXY_IPS). Country is Cloudflare's
 * CF-IPCountry header; XX (unknown) and T1 (Tor) are dropped. Admin-only data, never shown to buyers.
 */
function requestOrigin(request: OwnlineScopedRequest): { ip: string | null; country: string | null } {
  const raw = typeof request.ip === 'string' ? request.ip.replace(/^::ffff:/, '') : '';
  const ip = z.union([z.ipv4(), z.ipv6()]).safeParse(raw).success ? raw : null;
  const header = String(request.get('CF-IPCountry') ?? '').trim().toUpperCase();
  const country = /^[A-Z]{2}$/.test(header) && header !== 'XX' && header !== 'T1' ? header : null;
  return { ip, country };
}
