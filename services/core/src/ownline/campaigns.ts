import { Injectable, Optional } from '@nestjs/common';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import { LEASE_FAMILY_DEFAULTS } from '../lease-family.js';
import { reserveOrderNumber } from '../order-numbers.js';
import { lockPointAccount, settleOrderPoints, type PointAccount, type WalletClient } from '../points-wallet.js';
import { availableNumbersSql, lockCommerceResources, type SqlClient } from './commerce-common.js';
import { creditBonus, reserveWithBonus } from './funding.js';
import { readOwnlineOrder } from './ordering.js';
import { loadTermPricing, refillPool, remainingDays } from './term-pricing.js';
import { OwnlineAnalytics } from './analytics.js';
import { businessFailureCode, track } from './commerce-analytics.js';

/**
 * Launch campaigns (migration 073, user decisions 2026-11-23). USDT is a high bar for first-time buyers, so:
 *  - trial_number: a new buyer claims one free number with 1-10 days left (numbers that would expire unsold anyway);
 *    N a day, M in all.
 *  - gift_codes: admin batches of codes worth bonus (single-use codes to hand out or resell, or one shared code).
 *  - invite_bonus: when an invited friend's first paid order completes, both sides get bonus.
 *  - first_topup: the first top-up of at least $X earns $Y bonus.
 * All rewards are bonus (spent before cash, never withdrawable). Each campaign is switched, dated and tuned in
 * ownline_campaigns from the admin console; nothing here is fixed. Abuse limits: one claim per account and device,
 * per-IP daily limits, failed-code lockout, and no invite reward between accounts that share a device or network.
 */

export type CampaignKey = 'trial_number' | 'gift_codes' | 'invite_bonus' | 'first_topup';
export const CAMPAIGN_KEYS: CampaignKey[] = ['trial_number', 'gift_codes', 'invite_bonus', 'first_topup'];

const cents = z.number().int().min(0).max(100000);
export const campaignConfigSchemas = {
  trial_number: z.strictObject({
    dailyLimit: z.number().int().min(0).max(10000), totalLimit: z.number().int().min(0).max(100000),
    minDays: z.number().int().min(1).max(30), maxDays: z.number().int().min(1).max(30), perIpPerDay: z.number().int().min(1).max(100),
  }).refine(value => value.minDays <= value.maxDays, 'minDays must not exceed maxDays'),
  gift_codes: z.strictObject({ maxAttemptsPerHour: z.number().int().min(1).max(100) }),
  invite_bonus: z.strictObject({ inviterPoints: cents, inviteePoints: cents, minCashPoints: cents }),
  first_topup: z.strictObject({ minPoints: cents.min(1), bonusPoints: cents }),
} satisfies Record<CampaignKey, z.ZodType>;
type Configs = { [K in CampaignKey]: z.infer<(typeof campaignConfigSchemas)[K]> };

export const campaignPatchSchema = z.strictObject({
  enabled: z.boolean().optional(),
  startsAt: z.iso.datetime().nullable().optional(),
  endsAt: z.iso.datetime().nullable().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type CampaignPatch = z.infer<typeof campaignPatchSchema>;

export const giftBatchInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  points: z.number().int().min(1).max(100000),
  /** Single-use codes to generate; or a shared code with `sharedCode` + `maxUses`. */
  count: z.number().int().min(1).max(5000).optional(),
  sharedCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,24}$/).optional(),
  maxUses: z.number().int().min(1).max(100000).optional(),
  expiresAt: z.iso.datetime().nullable().optional(),
}).refine(value => Boolean(value.count) !== Boolean(value.sharedCode), 'Give either count or sharedCode')
  .refine(value => !value.sharedCode || value.maxUses, 'A shared code needs maxUses');
export type GiftBatchInput = z.infer<typeof giftBatchInputSchema>;

export const redeemInputSchema = z.strictObject({ code: z.string().max(64).transform(value => value.toUpperCase().replace(/[\s-]/g, '')).pipe(z.string().min(4).max(32)) });

type CampaignRow = { key: CampaignKey; enabled: boolean; starts_at: Date | null; ends_at: Date | null; config: Record<string, unknown>; updated_at: Date };
export type Campaign<K extends CampaignKey> = { key: K; enabled: boolean; active: boolean; startsAt: string | null; endsAt: string | null; config: Configs[K]; updatedAt: string };

function view<K extends CampaignKey>(row: CampaignRow & { key: K }): Campaign<K> {
  const parsed = campaignConfigSchemas[row.key].safeParse(row.config);
  const now = Date.now();
  const inWindow = (!row.starts_at || row.starts_at.getTime() <= now) && (!row.ends_at || row.ends_at.getTime() > now);
  return { key: row.key, enabled: row.enabled, active: row.enabled && inWindow && parsed.success,
    startsAt: row.starts_at?.toISOString() ?? null, endsAt: row.ends_at?.toISOString() ?? null,
    config: (parsed.success ? parsed.data : row.config) as Configs[K], updatedAt: row.updated_at.toISOString() };
}

export async function loadCampaign<K extends CampaignKey>(client: SqlClient, key: K): Promise<Campaign<K> | null> {
  const { rows: [row] } = await client.query<CampaignRow & { key: K }>(
    'SELECT key,enabled,starts_at,ends_at,config,updated_at FROM ownline_campaigns WHERE key=$1', [key]);
  return row ? view(row) : null;
}

// ---------------------------------------------------------------- abuse signals

/** Where a request came from, as salted hashes: the network (/24 for IPv4, /64 for IPv6) and the app's device ID. */
export type Signals = { ip: string | null; device: string | null; hosting?: boolean };

export function signalsOf(request: Request, salt: string): Signals {
  const raw = (request.ip ?? '').replace(/^::ffff:/, '');
  const network = raw.includes(':') ? raw.split(':').slice(0, 4).join(':') : raw.split('.').slice(0, 3).join('.');
  const header = request.headers['x-device-id'];
  const device = typeof header === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(header) ? header : null;
  const hash = (kind: string, value: string) => createHash('sha256').update(`${salt}:${kind}:${value}`).digest('hex');
  return { ip: network ? hash('ip', network) : null, device: device ? hash('device', device) : null };
}

export async function recordSignals(client: SqlClient, userId: string, signals: Signals) {
  for (const [kind, value] of [['IP', signals.ip], ['DEVICE', signals.device]] as const) {
    if (!value) continue;
    await client.query(`INSERT INTO ownline_user_signals(user_id,kind,value_hash) VALUES($1,$2,$3)
      ON CONFLICT(user_id,kind,value_hash) DO UPDATE SET last_seen=now()`, [userId, kind, value]);
  }
}

async function shareSignals(client: SqlClient, a: string, b: string) {
  const { rows: [row] } = await client.query<{ shared: boolean }>(`SELECT EXISTS (SELECT 1 FROM ownline_user_signals x
    JOIN ownline_user_signals y ON y.kind=x.kind AND y.value_hash=x.value_hash AND y.user_id=$2 WHERE x.user_id=$1) AS shared`, [a, b]);
  return row?.shared ?? false;
}

async function officialBuyer(client: SqlClient, userId: string, lockRow = false, isDuplex = false) {
  const teamClause = isDuplex
    ? ' AND NOT EXISTS (SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=users.id)'
    : '';
  const { rows: [user] } = await client.query<{ ok: boolean }>(`SELECT (auth_kind='LOCAL' AND role='USER' AND shop_id IS NULL
    AND account_status='ACTIVE'${teamClause}) AS ok FROM users WHERE id=$1 ${lockRow ? 'FOR UPDATE' : ''}`, [userId]);
  return user?.ok ?? false;
}

// ---------------------------------------------------------------- hooks inside purchase / top-up transactions

async function inSavepoint(client: WalletClient, name: string, work: () => Promise<void>) {
  await client.query(`SAVEPOINT ${name}`);
  try {
    await work();
    await client.query(`RELEASE SAVEPOINT ${name}`);
  } catch (error) {
    // A reward must never fail the purchase or top-up it rides on.
    await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
    console.error(`OwnLine campaign step ${name} failed`, { type: error instanceof Error ? error.name : 'unknown' });
  }
}

/**
 * Inside a purchase transaction, after the order completed (called from recordReferralReward, which runs with the
 * buyer and inviter user rows locked): the invited friend's first paid order earns both sides a one-off bonus.
 */
export async function grantInviteBonus(client: WalletClient, orderId: string, inviterId: string | null, isDuplex = false) {
  if (!inviterId) return;
  await inSavepoint(client, 'ownline_invite_bonus', async () => {
    const campaign = await loadCampaign(client, 'invite_bonus');
    if (!campaign?.active) return;
    const { inviterPoints, inviteePoints, minCashPoints } = campaign.config;
    // The caller has just completed this order under the buyer lock. Any other completed cash order came first,
    // even if this transaction began earlier and therefore stored an earlier now() in completed_at.
    const { rows: [order] } = await client.query<{ invitee_id: string; cash_points: number }>(`SELECT f.user_id AS invitee_id,f.cash_points
      FROM ownline_order_funding f JOIN orders o ON o.id=f.order_id AND o.fulfillment_status='COMPLETED'
      JOIN ownline_referrals r ON r.invitee_id=f.user_id AND r.inviter_id=$2
      WHERE f.order_id=$1 AND f.released_at IS NULL AND f.cash_points>0
        AND NOT EXISTS (
          SELECT 1 FROM orders previous JOIN ownline_order_funding funding ON funding.order_id=previous.id
          WHERE previous.user_id=f.user_id AND previous.id<>o.id AND previous.fulfillment_status='COMPLETED'
            AND funding.cash_points>0 AND funding.released_at IS NULL
        )`, [orderId, inviterId]);
    if (!order || order.cash_points < minCashPoints) return;
    if (!(await officialBuyer(client, inviterId, false, isDuplex)) || !(await officialBuyer(client, order.invitee_id, false, isDuplex))) return;
    // Two accounts of one person (same phone or network) earn nothing.
    if (await shareSignals(client, inviterId, order.invitee_id)) return;
    for (const [kind, userId, points] of [
      ['INVITE_INVITEE', order.invitee_id, inviteePoints], ['INVITE_INVITER', inviterId, inviterPoints],
    ] as const) {
      if (points <= 0) continue;
      const { rows: [grant] } = await client.query<{ id: string }>(`INSERT INTO ownline_campaign_grants(kind,user_id,subject_id,points,source_id)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(kind,subject_id) DO NOTHING RETURNING id`, [kind, userId, order.invitee_id, points, orderId]);
      if (!grant) continue;
      const account = await lockPointAccount(client, userId, true);
      const entry = await creditBonus(client, account, { points, businessId: `ownline-campaign:${grant.id}`,
        description: kind === 'INVITE_INVITEE' ? '受邀首单奖励' : '邀请好友首单奖励', payload: { grantId: grant.id, orderId } });
      await client.query('UPDATE ownline_campaign_grants SET ledger_id=$2 WHERE id=$1', [grant.id, entry.id]);
    }
  });
}

/** Inside the top-up credit transaction, after the order is SUCCEEDED: the first top-up of at least minPoints earns bonus. */
export async function grantFirstTopup(client: WalletClient, rechargeOrderId: string, isDuplex = false) {
  await inSavepoint(client, 'ownline_first_topup', async () => {
    const campaign = await loadCampaign(client, 'first_topup');
    if (!campaign?.active || campaign.config.bonusPoints <= 0) return;
    const { rows: [order] } = await client.query<{ user_id: string; points: number }>(
      `SELECT user_id,points FROM recharge_orders WHERE id=$1 AND status='SUCCEEDED'`, [rechargeOrderId]);
    if (!order || order.points < campaign.config.minPoints || !(await officialBuyer(client, order.user_id, false, isDuplex))) return;
    const points = campaign.config.bonusPoints;
    const { rows: [grant] } = await client.query<{ id: string }>(`INSERT INTO ownline_campaign_grants(kind,user_id,subject_id,points,source_id)
      VALUES('FIRST_TOPUP',$1,$1,$2,$3) ON CONFLICT(kind,subject_id) DO NOTHING RETURNING id`, [order.user_id, points, rechargeOrderId]);
    if (!grant) return;
    const account = await lockPointAccount(client, order.user_id, true);
    const entry = await creditBonus(client, account, { points, businessId: `ownline-campaign:${grant.id}`,
      description: '首充赠送', payload: { grantId: grant.id, rechargeOrderId } });
    await client.query('UPDATE ownline_campaign_grants SET ledger_id=$2 WHERE id=$1', [grant.id, entry.id]);
  });
}

// ---------------------------------------------------------------- service

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// ---------------------------------------------------------------- trial anti-abuse (2026-12-03)
let disposableCache: { at: number; set: Set<string> } | null = null;
function disposableDomains(): Set<string> {
  if (disposableCache && Date.now() - disposableCache.at < 600_000) return disposableCache.set;
  let set = new Set<string>([
    'guerrillamailblock.com', 'guerrillamail.com', 'euploading.com', 'mailinator.com',
    'tempmail.com', 'temp-mail.org', '10minutemail.com', 'yopmail.com', 'trashmail.com',
  ]);
  try {
    const path = process.env.OWNLINE_DISPOSABLE_DOMAINS_FILE || '/var/lib/ownline/disposable-domains.txt';
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const domain = line.trim().toLowerCase();
      if (domain && !domain.startsWith('#')) set.add(domain);
    }
  } catch { /* no list: built-in set still applies */ }
  disposableCache = { at: Date.now(), set };
  return set;
}
const GMAIL = new Set(['gmail.com', 'googlemail.com']);
/** Returns a reason when this account's email may not claim a trial: alias, disposable domain or a Gmail dot-variant of a claimant. */
async function trialEmailProblem(client: SqlClient, userId: string): Promise<string | null> {
  const { rows: [user] } = await client.query<{ email: string }>('SELECT lower(email) AS email FROM users WHERE id=$1', [userId]);
  const email = user?.email ?? '';
  const at = email.lastIndexOf('@');
  if (at < 1) return 'This account has no usable email';
  const local = email.slice(0, at), domain = email.slice(at + 1);
  if (local.includes('+')) return 'Email aliases (with +) cannot claim a trial number';
  const disposable = disposableDomains();
  const parts = domain.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    if (disposable.has(parts.slice(i).join('.'))) return 'Temporary email addresses cannot claim a trial number';
  }
  if (GMAIL.has(domain)) {
    const { rows: [dup] } = await client.query(`SELECT 1 FROM ownline_trial_claims t JOIN users u ON u.id=t.user_id
      WHERE t.user_id<>$1 AND lower(split_part(u.email,'@',2)) IN ('gmail.com','googlemail.com')
        AND replace(split_part(split_part(lower(u.email),'@',1),'+',1),'.','')=$2 LIMIT 1`, [userId, local.replace(/\./g, '')]);
    if (dup) return 'This email has already claimed a trial number';
  }
  return null;
}

const shanghaiToday = `(date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')`;

@Injectable()
export class OwnlineCampaigns {
  constructor(private readonly db: Database, private readonly environment: Environment,
    @Optional() private readonly analytics?: OwnlineAnalytics) {}

  private get isDuplex() { return this.environment.siteId === 'duplex'; }

  signals(request: Request) { return signalsOf(request, this.environment.values.OWNLINE_SIGNAL_SALT); }

  async noteSignals(userId: string, signals: Signals) { await recordSignals(this.db, userId, signals); }

  /** Count of sellable numbers in `shopId` that match the trial remaining-day window. */
  private async trialStock(shopId: string | null, minDays: number, maxDays: number): Promise<number> {
    if (!shopId) return 0;
    const pricing = await loadTermPricing(this.db, shopId);
    if (!pricing?.tiers[0]?.points) return 0;
    const pool = availableNumbersSql(false, true, !this.isDuplex);
    const { rows: [row] } = await this.db.query<{ count: number }>(`SELECT count(*)::int AS count FROM (${pool}) available
      WHERE available.resource_expires_at IS NOT NULL
        AND floor(extract(epoch FROM available.resource_expires_at-now())/86400) BETWEEN $2 AND $3`,
    [shopId, minDays, maxDays]);
    return row?.count ?? 0;
  }

  /** What a buyer sees: which campaigns are on, what they give, and whether this account can still use them. */
  async status(userId: string | null, shopId?: string | null) {
    const [trial, gift, invite, topup] = await Promise.all([loadCampaign(this.db, 'trial_number'), loadCampaign(this.db, 'gift_codes'),
      loadCampaign(this.db, 'invite_bonus'), loadCampaign(this.db, 'first_topup')]);
    const out = {
      trial: { enabled: false, days: null as null | { min: number; max: number }, leftToday: 0, leftTotal: 0, claimed: false, eligible: false },
      giftCodes: { enabled: Boolean(gift?.active) },
      invite: { enabled: Boolean(invite?.active), inviterPoints: invite?.active ? invite.config.inviterPoints : 0,
        inviteePoints: invite?.active ? invite.config.inviteePoints : 0 },
      firstTopup: { enabled: Boolean(topup?.active), minPoints: topup?.active ? topup.config.minPoints : 0,
        bonusPoints: topup?.active ? topup.config.bonusPoints : 0, used: false },
    };
    if (trial?.active) {
      const { rows: [count] } = await this.db.query<{ today: number; total: number }>(`SELECT
        count(*) FILTER (WHERE claimed_at>=${shanghaiToday})::int AS today,count(*)::int AS total FROM ownline_trial_claims`);
      const quotaLeftTotal = Math.max(0, trial.config.totalLimit - (count?.total ?? 0));
      const quotaLeftToday = Math.min(quotaLeftTotal, Math.max(0, trial.config.dailyLimit - (count?.today ?? 0)));
      const stock = quotaLeftToday > 0 && shopId !== undefined
        ? await this.trialStock(shopId, trial.config.minDays, trial.config.maxDays)
        : quotaLeftTotal;
      out.trial.enabled = true;
      out.trial.days = { min: trial.config.minDays, max: trial.config.maxDays };
      out.trial.leftTotal = Math.min(quotaLeftTotal, stock);
      out.trial.leftToday = Math.min(quotaLeftToday, stock);
    }
    if (userId) {
      const teamClause = this.isDuplex
        ? ' AND NOT EXISTS (SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=users.id)'
        : '';
      const { rows: [me] } = await this.db.query<{ claimed: boolean; leased: boolean; topped: boolean; ok: boolean }>(`SELECT
        EXISTS (SELECT 1 FROM ownline_trial_claims WHERE user_id=$1) AS claimed,
        EXISTS (SELECT 1 FROM ownline_leases WHERE user_id=$1) AS leased,
        EXISTS (SELECT 1 FROM ownline_campaign_grants WHERE kind='FIRST_TOPUP' AND subject_id=$1) AS topped,
        (SELECT auth_kind='LOCAL' AND role='USER' AND shop_id IS NULL AND account_status='ACTIVE'${teamClause} FROM users WHERE id=$1) AS ok`, [userId]);
      out.trial.claimed = Boolean(me?.claimed);
      out.trial.eligible = out.trial.enabled && Boolean(me?.ok) && !me?.claimed && !me?.leased;
      out.firstTopup.used = Boolean(me?.topped);
      if (!me?.ok) { out.giftCodes.enabled = false; out.firstTopup.enabled = false; out.trial.enabled = false; }
    }
    return out;
  }

  /**
   * One free number for a new buyer: the longest-lived sellable number with minDays..maxDays left in its PC period
   * (also below the shop's usual listing minimum). The claim credits the tier price as bonus and buys the number with
   * it in one transaction, so the order, lease, ledger and stock are exactly those of a normal purchase.
   */
  async claimTrial(userId: string, shopId: string | null, signals: Signals) {
    try {
      const order = await this.claimTrialOrder(userId, shopId, signals);
      await track(this.analytics, 'trial_claim', userId, {
        success: true, days: order.planDays ?? 0,
      }, { key: order.id });
      return order;
    } catch (error) {
      await track(this.analytics, 'trial_claim', userId, {
        success: false, reason: businessFailureCode(error),
      });
      throw error;
    }
  }

  private async claimTrialOrder(userId: string, shopId: string | null, signals: Signals) {
    return this.db.transaction(async client => {
      // Serialises claims, so the daily and total counts below cannot be overshot.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('ownline:campaign:trial',0))");
      const campaign = await loadCampaign(client, 'trial_number');
      if (!campaign?.active) throw new ApiFailure(404, 'CAMPAIGN_CLOSED', 'The free trial number is not available now');
      const prior = await client.query<{ order_id: string }>('SELECT order_id FROM ownline_trial_claims WHERE user_id=$1', [userId]);
      if (prior.rows[0]) return readOwnlineOrder(client, this.environment.siteId, prior.rows[0].order_id, userId);
      // Paid purchases lock this buyer before creating a lease. Check eligibility after acquiring the same row lock.
      if (!(await officialBuyer(client, userId, true, this.isDuplex))) throw new ApiFailure(403, 'TRIAL_NOT_ELIGIBLE', 'Only official buyer accounts can claim a trial number');
      // Do not hard-block hosting/VPN IPs: most overseas/CN users access via proxy, and Turnstile + verified email +
      // disposable/alias checks + per-IP/day + device + daily/total caps already bound trial abuse.
      const emailProblem = await trialEmailProblem(client, userId);
      if (emailProblem) throw new ApiFailure(403, 'TRIAL_EMAIL_NOT_ELIGIBLE', emailProblem);
      const { rows: [history] } = await client.query<{ leased: boolean }>('SELECT EXISTS (SELECT 1 FROM ownline_leases WHERE user_id=$1) AS leased', [userId]);
      if (history?.leased) throw new ApiFailure(409, 'TRIAL_NOT_ELIGIBLE', 'The trial number is for accounts that have not had a number yet');
      const { config } = campaign;
      const { rows: [count] } = await client.query<{ today: number; total: number; ip_today: number; device: number }>(`SELECT
          count(*) FILTER (WHERE claimed_at>=${shanghaiToday})::int AS today,count(*)::int AS total,
          count(*) FILTER (WHERE $1::text IS NOT NULL AND ip_hash=$1 AND claimed_at>=${shanghaiToday})::int AS ip_today,
          count(*) FILTER (WHERE $2::text IS NOT NULL AND device_hash=$2)::int AS device
        FROM ownline_trial_claims`, [signals.ip, signals.device]);
      if ((count?.total ?? 0) >= config.totalLimit) throw new ApiFailure(409, 'TRIAL_SOLD_OUT', 'All trial numbers have been claimed');
      if ((count?.today ?? 0) >= config.dailyLimit) throw new ApiFailure(409, 'TRIAL_TODAY_SOLD_OUT', 'Today\'s trial numbers are gone; try again tomorrow');
      if ((count?.device ?? 0) > 0) throw new ApiFailure(409, 'TRIAL_DEVICE_USED', 'This phone has already claimed a trial number');
      if ((count?.ip_today ?? 0) >= config.perIpPerDay) throw new ApiFailure(429, 'TRIAL_NETWORK_LIMIT', 'Too many trial numbers from this network today');

      const pricing = await loadTermPricing(client, shopId);
      const price = pricing?.tiers[0]?.points;
      if (!shopId || !pricing || !price) throw new ApiFailure(409, 'TRIAL_SOLD_OUT', 'No trial number is available');
      const pool = availableNumbersSql(false, true, !this.isDuplex);
      const { rows: candidates } = await client.query<{ id: string }>(`SELECT available.id FROM (${pool}) available
        WHERE available.resource_expires_at IS NOT NULL
          AND floor(extract(epoch FROM available.resource_expires_at-now())/86400) BETWEEN $2 AND $3
        ORDER BY available.resource_expires_at ASC LIMIT 6`, [shopId, config.minDays, config.maxDays]);
      const account = await lockPointAccount(client, userId);
      for (const candidate of candidates) {
        await lockCommerceResources(client, userId, candidate.id);
        const { rows: [number] } = await client.query<{ id: string; phone_number: string; resource_expires_at: Date }>(
          `SELECT * FROM (${pool}) available WHERE id=$2`, [shopId, candidate.id]);
        const days = number ? remainingDays(number.resource_expires_at) : null;
        if (!number || days === null || days < config.minDays || days > config.maxDays) continue;
        const orderId = await this.buyTrial(client, account, { shopId, number, days, price, signals, pricingVersion: pricing.version });
        const { rows: [sellable] } = await client.query<{ count: number }>(`SELECT count(*)::int AS count FROM (${availableNumbersSql(false, false, !this.isDuplex)}) available`, [shopId]);
        await refillPool(client, pricing, sellable?.count ?? 0, !this.isDuplex);
        return readOwnlineOrder(client, this.environment.siteId, orderId, userId);
      }
      throw new ApiFailure(409, 'TRIAL_SOLD_OUT', 'No trial number is available right now');
    });
  }

  private async buyTrial(client: PoolClient, account: PointAccount, input: { shopId: string; number: { id: string; phone_number: string; resource_expires_at: Date };
    days: number; price: number; signals: Signals; pricingVersion: number }) {
    const { shopId, number, days, price } = input;
    const userId = account.user_id;
    // orders.quote_version must be positive: quote it at the shop's current term pricing version, as a sale would.
    const quoteVersion = Math.max(1, input.pricingVersion);
    const claimId = randomUUID();
    await creditBonus(client, account, { points: price, businessId: `ownline-trial:${claimId}`, description: '新人体验号',
      payload: { claimId, numberId: number.id } });
    const siteId = this.environment.siteId as 'ownline' | 'duplex';
    const orderPrefix = LEASE_FAMILY_DEFAULTS[siteId].orderPrefix;
    const orderNo = await reserveOrderNumber(client, siteId, new Date(), orderPrefix);
    const orderId = randomUUID();
    const payload = { kind: 'TRIAL', claimId };
    await client.query(`INSERT INTO orders(id,order_number,user_id,region_id,service,plan,plan_name,quantity,unit_points,total_points,
        duration_days,idempotency_key,product_type,operation_kind,settlement_type,sales_storefront_id,lease_plan_id,target_number_id,
        number_snapshot,quote_version,request_payload,fulfillment_status,source_channel,receiving_mode,product_snapshot)
      VALUES($1,$2,$3,'us',NULL,NULL,$4,1,$5,$5,$6,$7,'OWNLINE','RENT','POINTS',$13,NULL,$8,$9,$10,$11::jsonb,
        'PROCESSING','DIRECT','HOSTED',$12::jsonb)`,
    [orderId, orderNo, userId, `${days} 天 · 体验`, price, days, `trial:${claimId}`, number.id, number.phone_number, quoteVersion, JSON.stringify(payload),
      JSON.stringify({ number: number.phone_number, planDays: days, firstDays: days, addDays: 0, quoteVersion, campaign: 'trial_number', shopId,
        termPricingVersion: input.pricingVersion, pcExpiresAt: number.resource_expires_at.toISOString() }), siteId]);
    const reservation = await reserveWithBonus(client, account, { orderId, points: price, description: `OwnLine trial ${number.phone_number}` });
    await client.query('UPDATE orders SET point_reservation_id=$2 WHERE id=$1', [orderId, reservation.id]);
    const { rows: [lease] } = await client.query<{ id: string; started_at: string }>(
      `WITH instant AS (SELECT clock_timestamp() AS at)
       INSERT INTO ownline_leases(user_id,number_id,shop_id,initial_order_id,status,started_at,expires_at,hold_until)
       SELECT $1,$2,$3,$4,'ACTIVE',instant.at,instant.at+$5::int*interval '24 hours',
         instant.at+($5::int+$6::int)*interval '24 hours' FROM instant
       WHERE instant.at+$5::int*interval '24 hours' <= $7::timestamptz
       RETURNING id,started_at::text AS started_at`,
      [userId, number.id, shopId, orderId, days, this.environment.values.OWNLINE_HOLD_DAYS, number.resource_expires_at]);
    if (!lease) throw new ApiFailure(409, 'TRIAL_SOLD_OUT', 'No trial number is available right now');
    await client.query(`INSERT INTO ownline_lease_periods(lease_id,number_id,user_id,order_id,days,starts_at,ends_at)
      VALUES($1,$2,$3,$4,$5,$6::timestamptz,$6::timestamptz+$5::int*interval '24 hours')`,
    [lease.id, number.id, userId, orderId, days, lease.started_at]);
    await client.query(`INSERT INTO ownline_order_terms(order_id,shop_id,lease_id,first_days,first_points,add_days,add_points,pricing_version,pc_expires_at)
      VALUES($1,$2,$3,$4,$5,0,0,$6,$7)`, [orderId, shopId, lease.id, days, price, input.pricingVersion, number.resource_expires_at]);
    await settleOrderPoints(client, account, reservation.id, 'CAPTURED');
    await client.query('DELETE FROM ownline_number_locks WHERE number_id=$1', [number.id]);
    await client.query("UPDATE orders SET fulfillment_status='COMPLETED',completed_at=now() WHERE id=$1", [orderId]);
    await client.query(`INSERT INTO ownline_trial_claims(id,user_id,order_id,number_id,days,points,device_hash,ip_hash)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [claimId, userId, orderId, number.id, days, price, input.signals.device, input.signals.ip]);
    return orderId;
  }

  /** Redeems a gift code for bonus. Failed attempts count toward an hourly lockout per account and per network. */
  async redeem(userId: string, rawCode: string, signals: Signals) {
    let batchId: string | undefined;
    try {
      const campaign = await loadCampaign(this.db, 'gift_codes');
      if (!campaign?.active) throw new ApiFailure(404, 'CAMPAIGN_CLOSED', 'Gift codes are not open now');
      const limit = campaign.config.maxAttemptsPerHour;
      const { rows: [tries] } = await this.db.query<{ mine: number; network: number }>(`SELECT
          count(*) FILTER (WHERE user_id=$1)::int AS mine,
          count(*) FILTER (WHERE $2::text IS NOT NULL AND ip_hash=$2)::int AS network
        FROM ownline_gift_attempts WHERE attempted_at>now()-interval '1 hour' AND (user_id=$1 OR ip_hash=$2)`, [userId, signals.ip]);
      if ((tries?.mine ?? 0) >= limit || (tries?.network ?? 0) >= limit * 3) {
        throw new ApiFailure(429, 'GIFT_CODE_LOCKED', 'Too many wrong codes; try again in an hour');
      }
      const code = rawCode.toUpperCase();
      const miss = async (status: number, errorCode: string, message: string) => {
        await this.db.query('INSERT INTO ownline_gift_attempts(user_id,ip_hash) VALUES($1,$2)', [userId, signals.ip]);
        return new ApiFailure(status, errorCode, message);
      };
      if (!/^[A-Z0-9]{6,24}$/.test(code)) throw await miss(404, 'GIFT_CODE_INVALID', 'This code does not exist');
      const result = await this.db.transaction(async client => {
        if (!(await officialBuyer(client, userId, true, this.isDuplex))) {
          return { fail: new ApiFailure(403, 'SELF_SERVICE_REQUIRED', 'Gift codes are for official buyer accounts') };
        }
        const { rows: [row] } = await client.query<{ id: string; batch_id: string; used: number; max_uses: number; points: number;
          enabled: boolean; expired: boolean }>(`SELECT c.id,c.batch_id,c.used,c.max_uses,b.points,b.enabled,
            (b.expires_at IS NOT NULL AND b.expires_at<=now()) AS expired
          FROM ownline_gift_codes c JOIN ownline_gift_batches b ON b.id=c.batch_id WHERE c.code=$1 FOR UPDATE OF c`, [code]);
        if (!row) return { miss: ['GIFT_CODE_INVALID', 'This code does not exist'] as const };
        batchId = row.batch_id;
        if (!row.enabled || row.expired) return { fail: new ApiFailure(410, 'GIFT_CODE_EXPIRED', 'This code has expired') };
        if (row.used >= row.max_uses) return { fail: new ApiFailure(409, 'GIFT_CODE_USED', 'This code has already been used') };
        const { rows: [dup] } = await client.query<{ mine: boolean; device: boolean }>(`SELECT
            bool_or(user_id=$2) AS mine,bool_or($3::text IS NOT NULL AND device_hash=$3) AS device
          FROM ownline_gift_redemptions WHERE batch_id=$1`, [row.batch_id, userId, signals.device]);
        if (dup?.mine) return { fail: new ApiFailure(409, 'GIFT_CODE_ALREADY_REDEEMED', 'You have already used a code from this batch') };
        if (dup?.device) return { fail: new ApiFailure(409, 'GIFT_CODE_DEVICE_USED', 'This phone has already used a code from this batch') };
        const account = await lockPointAccount(client, userId);
        const redemptionId = randomUUID();
        const entry = await creditBonus(client, account, { points: row.points, businessId: `ownline-gift:${redemptionId}`,
          description: '兑换码', payload: { redemptionId, batchId: row.batch_id } });
        await client.query('UPDATE ownline_gift_codes SET used=used+1 WHERE id=$1', [row.id]);
        await client.query(`INSERT INTO ownline_gift_redemptions(id,code_id,batch_id,user_id,points,ledger_id,device_hash,ip_hash)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [redemptionId, row.id, row.batch_id, userId, row.points, entry.id, signals.device, signals.ip]);
        return { points: row.points, batchId: row.batch_id, redemptionId };
      });
      if ('miss' in result && result.miss) throw await miss(404, result.miss[0], result.miss[1]);
      if ('fail' in result && result.fail) throw result.fail;
      const ok = result as { points: number; batchId: string; redemptionId: string };
      await track(this.analytics, 'gift_redeem', userId, {
        success: true, batch_id: ok.batchId, points: ok.points,
      }, { key: ok.redemptionId });
      return { points: ok.points };
    } catch (error) {
      // The transaction has already rolled back the wallet credit and code use on a redemption conflict.
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505' && 'constraint' in error) {
        if (error.constraint === 'ownline_gift_redemptions_batch_id_user_id_key') {
          error = new ApiFailure(409, 'GIFT_CODE_ALREADY_REDEEMED', 'You have already used a code from this batch');
        } else if (error.constraint === 'ownline_gift_redemptions_device') {
          error = new ApiFailure(409, 'GIFT_CODE_DEVICE_USED', 'This phone has already used a code from this batch');
        }
      }
      await track(this.analytics, 'gift_redeem', userId, {
        success: false, reason: businessFailureCode(error), ...(batchId ? { batch_id: batchId } : {}),
      });
      throw error;
    }
  }

  // -------------------------------------------------------------- admin

  async adminList() {
    const { rows } = await this.db.query<CampaignRow>('SELECT key,enabled,starts_at,ends_at,config,updated_at FROM ownline_campaigns ORDER BY key');
    const { rows: [stats] } = await this.db.query<{ trial_today: number; trial_total: number; trial_points: number; gift_count: number;
      gift_points: number; invite_count: number; invite_points: number; topup_count: number; topup_points: number }>(`SELECT
        (SELECT count(*)::int FROM ownline_trial_claims WHERE claimed_at>=${shanghaiToday}) AS trial_today,
        (SELECT count(*)::int FROM ownline_trial_claims) AS trial_total,
        (SELECT COALESCE(sum(points),0)::int FROM ownline_trial_claims) AS trial_points,
        (SELECT count(*)::int FROM ownline_gift_redemptions) AS gift_count,
        (SELECT COALESCE(sum(points),0)::int FROM ownline_gift_redemptions) AS gift_points,
        (SELECT count(*)::int FROM ownline_campaign_grants WHERE kind LIKE 'INVITE_%') AS invite_count,
        (SELECT COALESCE(sum(points),0)::int FROM ownline_campaign_grants WHERE kind LIKE 'INVITE_%') AS invite_points,
        (SELECT count(*)::int FROM ownline_campaign_grants WHERE kind='FIRST_TOPUP') AS topup_count,
        (SELECT COALESCE(sum(points),0)::int FROM ownline_campaign_grants WHERE kind='FIRST_TOPUP') AS topup_points`);
    const s = stats!;
    const usage: Record<CampaignKey, { count: number; points: number; today?: number }> = {
      trial_number: { count: s.trial_total, points: s.trial_points, today: s.trial_today },
      gift_codes: { count: s.gift_count, points: s.gift_points },
      invite_bonus: { count: s.invite_count, points: s.invite_points },
      first_topup: { count: s.topup_count, points: s.topup_points },
    };
    return rows.map(row => ({ ...view(row), usage: usage[row.key] }));
  }

  async adminUpdate(adminId: string, key: CampaignKey, patch: CampaignPatch) {
    const current = await loadCampaign(this.db, key);
    if (!current) throw new ApiFailure(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
    let config: Record<string, unknown> | undefined;
    if (patch.config) {
      const merged = campaignConfigSchemas[key].safeParse({ ...(current.config as Record<string, unknown>), ...patch.config });
      if (!merged.success) throw new ApiFailure(400, 'VALIDATION_ERROR', merged.error.issues[0]?.message ?? 'Invalid settings');
      config = merged.data as Record<string, unknown>;
    }
    const startsAt = patch.startsAt === undefined ? current.startsAt : patch.startsAt;
    const endsAt = patch.endsAt === undefined ? current.endsAt : patch.endsAt;
    if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) throw new ApiFailure(400, 'VALIDATION_ERROR', 'The end must be after the start');
    await this.db.query(`UPDATE ownline_campaigns SET enabled=COALESCE($2,enabled),starts_at=$3,ends_at=$4,
        config=COALESCE($5::jsonb,config),updated_by=$6,updated_at=now() WHERE key=$1`,
    [key, patch.enabled ?? null, startsAt, endsAt, config ? JSON.stringify(config) : null, adminId]);
    return (await this.adminList()).find(item => item.key === key)!;
  }

  async adminBatches() {
    const { rows } = await this.db.query<{ id: string; name: string; points: number; enabled: boolean; expires_at: Date | null; created_at: Date;
      codes: number; capacity: number; used: number; shared_code: string | null }>(`SELECT b.id,b.name,b.points,b.enabled,b.expires_at,b.created_at,
        count(c.id)::int AS codes,COALESCE(sum(c.max_uses),0)::int AS capacity,COALESCE(sum(c.used),0)::int AS used,
        CASE WHEN count(c.id)=1 AND max(c.max_uses)>1 THEN max(c.code) END AS shared_code
      FROM ownline_gift_batches b LEFT JOIN ownline_gift_codes c ON c.batch_id=b.id
      GROUP BY b.id ORDER BY b.created_at DESC LIMIT 200`);
    return rows.map(row => ({ id: row.id, name: row.name, points: row.points, enabled: row.enabled, expiresAt: row.expires_at?.toISOString() ?? null,
      createdAt: row.created_at.toISOString(), codes: row.codes, capacity: row.capacity, used: row.used, sharedCode: row.shared_code }));
  }

  async adminCreateBatch(adminId: string, input: GiftBatchInput) {
    return this.db.transaction(async client => {
      const { rows: [batch] } = await client.query<{ id: string }>(`INSERT INTO ownline_gift_batches(name,points,expires_at,created_by)
        VALUES($1,$2,$3,$4) RETURNING id`, [input.name, input.points, input.expiresAt ?? null, adminId]);
      if (input.sharedCode) {
        const { rowCount } = await client.query(`INSERT INTO ownline_gift_codes(batch_id,code,max_uses) VALUES($1,$2,$3)
          ON CONFLICT(code) DO NOTHING`, [batch!.id, input.sharedCode, input.maxUses]);
        if (rowCount !== 1) throw new ApiFailure(409, 'GIFT_CODE_TAKEN', 'This code is already in use');
      } else {
        let made = 0;
        while (made < input.count!) {
          const code = Array.from({ length: 12 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
          const { rowCount } = await client.query(`INSERT INTO ownline_gift_codes(batch_id,code) VALUES($1,$2) ON CONFLICT(code) DO NOTHING`, [batch!.id, code]);
          made += rowCount ?? 0;
        }
      }
      return { id: batch!.id };
    });
  }

  async adminBatchCodes(batchId: string) {
    const { rows } = await this.db.query<{ code: string; max_uses: number; used: number }>(
      'SELECT code,max_uses,used FROM ownline_gift_codes WHERE batch_id=$1 ORDER BY created_at,code', [batchId]);
    return rows.map(row => ({ code: row.code, maxUses: row.max_uses, used: row.used }));
  }

  async adminSetBatch(batchId: string, enabled: boolean) {
    const { rowCount } = await this.db.query('UPDATE ownline_gift_batches SET enabled=$2 WHERE id=$1', [batchId, enabled]);
    if (rowCount !== 1) throw new ApiFailure(404, 'GIFT_BATCH_NOT_FOUND', 'Batch not found');
    return { id: batchId, enabled };
  }

  async adminTrialClaims() {
    const { rows } = await this.db.query<{ id: string; email: string; display_name: string | null; phone_number: string; days: number; points: number;
      claimed_at: Date; device_hash: string | null; ip_hash: string | null }>(`SELECT t.id,u.email,u.display_name,n.phone_number,t.days,t.points,
        t.claimed_at,t.device_hash,t.ip_hash FROM ownline_trial_claims t JOIN users u ON u.id=t.user_id JOIN phone_numbers n ON n.id=t.number_id
      ORDER BY t.claimed_at DESC LIMIT 200`);
    return rows.map(row => ({ id: row.id, email: row.email, name: row.display_name, number: row.phone_number, days: row.days, points: row.points,
      claimedAt: row.claimed_at.toISOString(), device: row.device_hash?.slice(0, 8) ?? null, network: row.ip_hash?.slice(0, 8) ?? null }));
  }
}
