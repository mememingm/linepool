import { Controller, Get, Injectable, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { ownlineSmsService, type OwnlinePublicStatus } from '@linepool/contracts/ownline';
import { SessionGuard } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { ownlineScopeOf } from './scope.js';

const CACHE_TTL_MS = 15_000;

/**
 * Only consumer/social/tech/e-commerce brands are surfaced publicly on /status.
 * Financial/bank/crypto names stay masked as generic verification SMS to keep public pages compliant and neutral.
 */
const PUBLIC_SERVICE_SLUGS: Readonly<Record<string, string | null>> = {
  OpenAI: 'openai',
  'Google Gemini': 'google',
  Google: 'google',
  WhatsApp: 'whatsapp',
  Telegram: 'telegram',
  Instagram: 'instagram',
  Facebook: 'facebook',
  Messenger: 'facebook',
  TikTok: 'tiktok',
  'X (Twitter)': 'twitter',
  Discord: 'discord',
  Snapchat: 'snapchat',
  WeChat: 'wechat',
  Microsoft: 'microsoft',
  Apple: 'apple',
  Yahoo: 'yahoo',
  AOL: 'aol',
  Amazon: 'amazon',
  Shop: 'shopify',
  Shopify: 'shopify',
  Temu: 'temu',
  Walmart: 'walmart',
  Uber: 'uber',
  Lyft: 'lyft',
  Airbnb: 'airbnb',
  DoorDash: 'doordash',
  LinkedIn: 'linkedin',
  Claude: 'claude',
  Signal: null,
  Netflix: null,
  Spotify: null,
  Twitch: null,
  Reddit: null,
  GitHub: null,
  Steam: null,
  Roblox: null,
  eBay: null,
  Etsy: null,
  Instacart: null,
  Grubhub: null,
  Tinder: null,
  Bumble: null,
  Hinge: null,
  Line: null,
  Viber: null,
  KakaoTalk: null,
};

function publicServiceOf(body: string): string | null {
  const detected = ownlineSmsService(body);
  if (!detected) return null;
  return Object.prototype.hasOwnProperty.call(PUBLIC_SERVICE_SLUGS, detected) ? detected : null;
}

@Injectable()
export class OwnlineStatusService {
  private cached: { expiresAt: number; data: OwnlinePublicStatus } | null = null;
  private inflight: Promise<OwnlinePublicStatus> | null = null;

  constructor(private readonly db: Database, private readonly environment: Environment) {}

  async snapshot(): Promise<OwnlinePublicStatus> {
    const now = Date.now();
    if (this.cached && this.cached.expiresAt > now) return this.cached.data;
    if (!this.inflight) {
      this.inflight = this.compute()
        .then(data => {
          this.cached = { expiresAt: Date.now() + CACHE_TTL_MS, data };
          return data;
        })
        .finally(() => { this.inflight = null; });
    }
    return this.inflight;
  }

  private async resolveAccounts(): Promise<Array<{ id: string; lastSyncedAt: Date | null; status: string }>> {
    const key = this.environment.values.OWNLINE_STATUS_ACCOUNT?.trim();
    if (key && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)) {
      const { rows: [byId] } = await this.db.query<{ id: string; last_synced_at: Date | null; status: string }>(
        `SELECT ua.id, ua.last_synced_at, ua.status
         FROM upstream_accounts ua
         WHERE ua.id = $1::uuid AND ua.storefront_id = 'ownline' AND NOT ua.historical_only
         LIMIT 1`,
        [key],
      );
      if (byId) return [{ id: byId.id, lastSyncedAt: byId.last_synced_at, status: byId.status }];
    }
    const { rows } = await this.db.query<{ id: string; last_synced_at: Date | null; status: string }>(
      `SELECT DISTINCT ON (ua.id) ua.id, ua.last_synced_at, ua.status
       FROM shops s JOIN upstream_accounts ua ON ua.id = s.connection_id
       WHERE s.site_id = 'ownline' AND s.status = 'ACTIVE'
         AND ua.storefront_id = 'ownline' AND NOT ua.historical_only
       ORDER BY ua.id, (ua.status = 'ACTIVE') DESC, ua.last_synced_at DESC NULLS LAST`,
    );
    return rows.map(row => ({ id: row.id, lastSyncedAt: row.last_synced_at, status: row.status }));
  }

  private async compute(): Promise<OwnlinePublicStatus> {
    const tz = this.environment.values.OWNLINE_TIME_ZONE;
    const nowIso = new Date().toISOString();
    const accounts = await this.resolveAccounts();
    if (!accounts.length) {
      return {
        online: false, updatedAt: nowIso, lastSyncedAt: null, latestMessageAt: null, timeZone: tz,
        activeNumbers: 0,
        totals: { lastHour: 0, today: 0, last24h: 0, last7d: 0, last30d: 0, total: 0 },
        hourly: [], daily: [], topServices: [], recent: [],
      };
    }

    const accountIds = accounts.map(a => a.id);
    const [poolRes, totalsRes, hourlyRes, dailyRes, sampleRes] = await Promise.all([
      this.db.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM phone_numbers
         WHERE upstream_account_id = ANY($1::uuid[]) AND NOT source_missing AND resource_status IN ('ONLINE','LOCAL')`,
        [accountIds],
      ),
      this.db.query<{
        total: number; last_hour: number; today: number; last_24h: number; last_7d: number; last_30d: number; latest_at: Date | null;
      }>(
        `SELECT
          count(*)::int AS total,
          count(*) FILTER (WHERE m.received_at >= now() - interval '1 hour')::int AS last_hour,
          count(*) FILTER (WHERE m.received_at >= date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)::int AS today,
          count(*) FILTER (WHERE m.received_at >= now() - interval '24 hours')::int AS last_24h,
          count(*) FILTER (WHERE m.received_at >= now() - interval '7 days')::int AS last_7d,
          count(*) FILTER (WHERE m.received_at >= now() - interval '30 days')::int AS last_30d,
          max(m.received_at) AS latest_at
         FROM ownline_messages m
         JOIN phone_numbers pn ON pn.id = m.number_id
         WHERE pn.upstream_account_id = ANY($1::uuid[])`,
        [accountIds, tz],
      ),
      this.db.query<{ hr: Date; cnt: number }>(
        `WITH hrs AS (
           SELECT generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), interval '1 hour') AS hr
         ),
         recent AS (
           SELECT m.id, date_trunc('hour', m.received_at) AS hr
           FROM ownline_messages m
           JOIN phone_numbers pn ON pn.id = m.number_id
           WHERE pn.upstream_account_id = ANY($1::uuid[]) AND m.received_at >= date_trunc('hour', now()) - interval '23 hours'
         )
         SELECT hrs.hr, count(recent.id)::int AS cnt
         FROM hrs LEFT JOIN recent ON recent.hr = hrs.hr
         GROUP BY hrs.hr ORDER BY hrs.hr`,
        [accountIds],
      ),
      this.db.query<{ day: string; cnt: number }>(
        `WITH days AS (
           SELECT generate_series((now() AT TIME ZONE $2)::date - 13, (now() AT TIME ZONE $2)::date, interval '1 day')::date AS day
         ),
         recent AS (
           SELECT m.id, (m.received_at AT TIME ZONE $2)::date AS day
           FROM ownline_messages m
           JOIN phone_numbers pn ON pn.id = m.number_id
           WHERE pn.upstream_account_id = ANY($1::uuid[])
             AND m.received_at >= (((now() AT TIME ZONE $2)::date - 13)::timestamp AT TIME ZONE $2)
         )
         SELECT to_char(days.day, 'YYYY-MM-DD') AS day, count(recent.id)::int AS cnt
         FROM days LEFT JOIN recent ON recent.day = days.day
         GROUP BY days.day ORDER BY days.day`,
        [accountIds, tz],
      ),
      this.db.query<{ id: string; area: string | null; body: string; has_code: boolean; received_at: Date }>(
        `SELECT m.id, substring(pn.phone_number FROM 3 FOR 3) AS area, m.body,
                (m.code IS NOT NULL) AS has_code, m.received_at
         FROM ownline_messages m
         JOIN phone_numbers pn ON pn.id = m.number_id
         WHERE pn.upstream_account_id = ANY($1::uuid[]) AND m.content_purged_at IS NULL
         ORDER BY m.received_at DESC, m.id DESC
         LIMIT 400`,
        [accountIds],
      ),
    ]);

    const t = totalsRes.rows[0];
    const latestAt = t?.latest_at ?? null;
    const latestSyncedAt = accounts.reduce<Date | null>(
      (max, acc) => (acc.lastSyncedAt && (!max || acc.lastSyncedAt > max) ? acc.lastSyncedAt : max),
      null,
    );
    const syncedFresh = latestSyncedAt !== null && Date.now() - latestSyncedAt.getTime() < 10 * 60_000;
    const msgFresh = latestAt !== null && Date.now() - latestAt.getTime() < 15 * 60_000;
    const online = accounts.some(acc => acc.status === 'ACTIVE') && (syncedFresh || msgFresh);

    const serviceCounts = new Map<string, number>();
    const recent: OwnlinePublicStatus['recent'] = [];
    for (const row of sampleRes.rows) {
      const svc = publicServiceOf(row.body);
      if (svc) serviceCounts.set(svc, (serviceCounts.get(svc) ?? 0) + 1);
      if (recent.length < 18) {
        const area = row.area && /^[2-9]\d{2}$/.test(row.area) ? row.area : '213';
        recent.push({
          id: row.id.slice(0, 8),
          service: svc,
          area,
          hasCode: row.has_code,
          receivedAt: row.received_at.toISOString(),
        });
      }
    }

    const topServices = [...serviceCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name, count]) => ({ name, slug: PUBLIC_SERVICE_SLUGS[name] ?? null, count }));

    return {
      online,
      updatedAt: nowIso,
      lastSyncedAt: latestSyncedAt ? latestSyncedAt.toISOString() : null,
      latestMessageAt: latestAt ? latestAt.toISOString() : null,
      timeZone: tz,
      activeNumbers: poolRes.rows[0]?.cnt ?? 0,
      totals: {
        lastHour: t?.last_hour ?? 0,
        today: t?.today ?? 0,
        last24h: t?.last_24h ?? 0,
        last7d: t?.last_7d ?? 0,
        last30d: t?.last_30d ?? 0,
        total: t?.total ?? 0,
      },
      hourly: hourlyRes.rows.map(row => ({ hour: row.hr.toISOString(), count: row.cnt })),
      daily: dailyRes.rows.map(row => ({ day: row.day, count: row.cnt })),
      topServices,
      recent,
    };
  }
}

/** Authenticated-only line status snapshot (official site only; cached 15 s, never publicly exposed). */
@Controller('ownline/status')
@UseGuards(SessionGuard)
export class OwnlineStatusController {
  constructor(private readonly status: OwnlineStatusService) {}

  @Get()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async get(@Req() request: Request) {
    const scope = ownlineScopeOf(request);
    if (scope.kind !== 'OFFICIAL') throw new ApiFailure(404, 'NOT_FOUND', 'Status page is only available on the official store');
    return { data: await this.status.snapshot() };
  }
}
