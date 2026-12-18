import { Injectable, Optional } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  OwnlineForwardChannel, OwnlineForwardCreate, OwnlineForwardJob, OwnlineForwardTarget,
  OwnlineForwardTargetInput, OwnlineForwardTargetUpdateInput, OwnlineForwardTest, OwnlineReceiptNotification,
} from '@linepool/contracts/ownline';
import { matchOwnlineCode } from '@linepool/contracts/ownline';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure } from '../http.js';
import {
  ForwardSendError, OwnlineForwardSenders, validateForwardDestination,
  type ForwardDestination, type ForwardMessage,
} from './forward-senders.js';
import { isLeaseFamily } from '../lease-family.js';
import { OwnlineAnalytics } from './analytics.js';
import { track } from './commerce-analytics.js';
import { formatForwardMessage, formatPhone, forwardEmailHtml, forwardEmailSubject } from './forward-format.js';

const BACKOFF_MINUTES = [1, 5, 15, 60, 240] as const;
const MAX_ATTEMPTS = 5;
const MAX_TARGETS = 5;
const MAX_CONSECUTIVE_FAILURES = 20;
const EMAIL_CHALLENGE_MS = 10 * 60_000;
const TELEGRAM_CHALLENGE_MS = 15 * 60_000;
const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

type TargetRow = {
  id: string; channel: OwnlineForwardChannel; destination: string; scope: 'ALL' | 'LEASE'; lease_id: string | null;
  content_mode: OwnlineForwardTarget['contentMode']; status: OwnlineForwardTarget['status']; verified_at: Date | null;
  consecutive_failures: number; created_at: Date;
};

type TargetPrivateRow = TargetRow & {
  user_id: string; shop_id: string; webhook_secret_encrypted: Buffer | null;
};

type VerificationRow = {
  target_id: string; kind: 'EMAIL' | 'TELEGRAM'; token_hash: string; expires_at: Date; attempts: number; consumed_at: Date | null;
};

type JobRow = {
  id: string; target_id: string; message_id: string; status: OwnlineForwardJob['status']; attempts: number;
  aggregate_count: number; is_aggregate: boolean; last_error: string | null; created_at: Date; sent_at: Date | null;
};

type ClaimedJob = { id: string; target_id: string };

function asTarget(row: TargetRow): OwnlineForwardTarget {
  return {
    id: row.id, channel: row.channel, destination: row.destination, scope: row.scope, leaseId: row.lease_id,
    contentMode: row.content_mode, status: row.status, verifiedAt: row.verified_at?.toISOString() ?? null,
    consecutiveFailures: row.consecutive_failures, createdAt: row.created_at.toISOString(),
  };
}

function failure(code: string, status = 409, message = 'Forwarding request could not be completed') {
  return new ApiFailure(status, code, message);
}

function safeHashMatches(expectedHex: string, suppliedHex: string) {
  const expected = Buffer.from(expectedHex, 'hex');
  const supplied = Buffer.from(suppliedHex, 'hex');
  return expected.length === 32 && supplied.length === 32 && timingSafeEqual(expected, supplied);
}

function errorCode(error: unknown) {
  return error instanceof ForwardSendError ? error.code.slice(0, 300) : 'send_failed';
}

function keyFromEnvironment(environment: Environment) {
  const configured = environment.values.OWNLINE_FORWARD_SECRET_KEY;
  if (configured) {
    const key = /^[a-f0-9]{64}$/i.test(configured) ? Buffer.from(configured, 'hex') : Buffer.from(configured, 'base64');
    if (key.byteLength === 32) return key;
  }
  if (environment.values.OWNLINE_FORWARD_MODE === 'mock') {
    return createHash('sha256').update('ownline-forwarding-local-mock-key-v1').digest();
  }
  return Buffer.alloc(0);
}

function encryptSecret(key: Buffer, secret: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

function decryptSecret(key: Buffer, encrypted: Buffer) {
  if (encrypted.byteLength < 29) throw new ForwardSendError('stored_secret_invalid');
  const iv = encrypted.subarray(0, 12);
  const tag = encrypted.subarray(12, 28);
  const ciphertext = encrypted.subarray(28);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new ForwardSendError('stored_secret_invalid');
  }
}

const targetColumns = 'id,channel,destination,scope,lease_id,content_mode,status,verified_at,consecutive_failures,created_at';

@Injectable()
export class OwnlineForwarding {
  private readonly mode: 'mock' | 'real';
  private readonly enabled: boolean;
  private readonly secretKey: Buffer;
  private readonly senders: OwnlineForwardSenders;

  constructor(private readonly db: Database, private readonly environment: Environment,
    @Optional() private readonly analytics?: OwnlineAnalytics) {
    this.mode = environment.values.OWNLINE_FORWARD_MODE;
    this.enabled = environment.values.OWNLINE_FORWARD_ENABLED;
    this.secretKey = keyFromEnvironment(environment);
    this.senders = new OwnlineForwardSenders(environment);
  }

  /**
   * Per-recipient limit on verification emails (60 s apart, 5 per hour), so the site can't be used to flood an inbox
   * that isn't the buyer's. In API memory: one API process; a restart only resets the window.
   */
  private readonly emailChallengeSends = new Map<string, number[]>();
  private reserveEmailChallenge(address: string) {
    if (this.mode !== 'real') return;
    const now = Date.now(), key = address.trim().toLowerCase();
    const recent = (this.emailChallengeSends.get(key) ?? []).filter(at => at > now - 3_600_000);
    const last = recent.at(-1);
    if (last && now - last < 60_000) throw failure('FORWARD_EMAIL_TOO_SOON', 429, 'Wait a minute before sending another code to this address');
    if (recent.length >= 5) throw failure('FORWARD_EMAIL_LIMIT', 429, 'Too many codes sent to this address; try again later');
    this.emailChallengeSends.set(key, [...recent, now]);
    if (this.emailChallengeSends.size > 5_000) {
      for (const [k, times] of this.emailChallengeSends) if (times.every(at => at <= now - 3_600_000)) this.emailChallengeSends.delete(k);
    }
  }

  private requireSite() {
    if (!isLeaseFamily(this.environment.siteId)) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  private requireEnabled() {
    this.requireSite();
    if (!this.enabled) throw failure('FORWARD_DISABLED', 503, 'Message forwarding is currently unavailable');
  }

  private async buyer(client: Pick<PoolClient, 'query'>, userId: string, shopId: string, lock = false) {
    const { rows: [user] } = await client.query<{
      id: string; auth_kind: string; role: string; account_status: string; shop_id: string | null;
    }>(`SELECT id,auth_kind,role,account_status,shop_id FROM users WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [userId]);
    if (!user) throw new ApiFailure(401, 'UNAUTHENTICATED', 'Login is required');
    if (user.auth_kind !== 'LOCAL' || user.role !== 'USER') {
      throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'A local OwnLine buyer account is required');
    }
    if (user.account_status !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_DISABLED', 'Account is disabled');
    if (this.environment.siteId === 'duplex') {
      const { rowCount: managed } = await client.query(
        `SELECT 1 FROM duplex_team_members WHERE user_id=$1
         UNION ALL
         SELECT 1 FROM duplex_official_team_members WHERE user_id=$1
         LIMIT 1`,
        [userId],
      );
      if (managed) {
        throw new ApiFailure(403, 'TEAM_MANAGED_ACCOUNT', 'Team accounts are managed by your workspace owner and cannot configure personal forwarding');
      }
    }
    const { rowCount } = await client.query(`SELECT 1 FROM shops WHERE id=$1 AND site_id=current_setting('app.site_id') AND status='ACTIVE'
      AND ((kind='OFFICIAL' AND $2::uuid IS NULL) OR (kind='AGENT' AND $2::uuid=id))`, [shopId, user.shop_id]);
    if (!rowCount) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  private async ownedTarget(client: Pick<PoolClient, 'query'>, userId: string, shopId: string, id: string, lock = false) {
    const { rows: [row] } = await client.query<TargetPrivateRow>(`SELECT id,user_id,shop_id,channel,destination,
      webhook_secret_encrypted,scope,lease_id,content_mode,status,verified_at,consecutive_failures,created_at
      FROM ownline_forward_targets WHERE id=$1 AND user_id=$2 AND shop_id=$3${lock ? ' FOR UPDATE' : ''}`,
    [id, userId, shopId]);
    if (!row) throw new ApiFailure(404, 'NOT_FOUND', 'Forwarding target not found');
    return row;
  }

  private async targetView(client: Pick<PoolClient, 'query'>, userId: string, shopId: string, id: string) {
    const { rows: [row] } = await client.query<TargetRow>(`SELECT ${targetColumns} FROM ownline_forward_targets
      WHERE id=$1 AND user_id=$2 AND shop_id=$3`, [id, userId, shopId]);
    if (!row) throw new ApiFailure(404, 'NOT_FOUND', 'Forwarding target not found');
    return asTarget(row);
  }

  private async shopNameFor(client: Pick<PoolClient, 'query'>, shopId: string) {
    // Agent-chosen shop names never become an email sender name (anyone could call a shop "Apple ID"); only the
    // official shop's own name is used, everything else sends as OwnLine.
    const { rows: [row] } = await client.query<{ shop_name: string | null }>(`SELECT CASE WHEN shop.kind='OFFICIAL'
        THEN COALESCE(NULLIF(profile.name,''),agent.name) END AS shop_name
      FROM shops shop LEFT JOIN ownline_shop_profiles profile ON profile.shop_id=shop.id
      JOIN agents agent ON agent.id=shop.agent_id WHERE shop.id=$1 AND shop.site_id=current_setting('app.site_id')`, [shopId]);
    return row?.shop_name?.trim() || 'Shop';
  }

  async list(userId: string, shopId: string) {
    this.requireSite();
    const items = await this.db.transaction(async client => {
      await this.buyer(client, userId, shopId);
      const { rows } = await client.query<TargetRow>(`SELECT ${targetColumns} FROM ownline_forward_targets
        WHERE user_id=$1 AND shop_id=$2 AND status<>'DISABLED' ORDER BY created_at DESC,id`, [userId, shopId]);
      return rows.map(asTarget);
    });
    return { items, mode: this.mode, channels: this.senders.availableChannels(this.mode) };
  }

  async create(userId: string, shopId: string, input: OwnlineForwardTargetInput): Promise<OwnlineForwardCreate> {
    this.requireEnabled();
    if (!this.senders.availableChannels(this.mode).includes(input.channel)) {
      throw failure('FORWARD_CHANNEL_UNAVAILABLE', 503, 'This forwarding channel is not available yet');
    }
    let destination: ForwardDestination;
    try { destination = validateForwardDestination(input.channel, input.destination, this.environment.values.NODE_ENV); }
    catch { throw failure('FORWARD_DESTINATION_REJECTED', 400, 'Forwarding destination is not allowed'); }
    if (input.channel === 'EMAIL') this.reserveEmailChallenge(destination.storedDestination);

    const webhookSecret = input.channel === 'WEBHOOK' ? randomBytes(32).toString('hex') : null;
    const encryptedEndpoint = destination.encryptedEndpoint;
    const encrypted = input.channel === 'WEBHOOK'
      ? encryptSecret(this.secretKey, webhookSecret!)
      : encryptedEndpoint ? encryptSecret(this.secretKey, encryptedEndpoint) : null;
    const emailCode = input.channel === 'EMAIL' ? randomInt(0, 1_000_000).toString().padStart(6, '0') : null;
    const telegramToken = input.channel === 'TELEGRAM' ? randomBytes(32).toString('base64url') : null;
    const expiresAt = new Date(Date.now() + (input.channel === 'EMAIL' ? EMAIL_CHALLENGE_MS : TELEGRAM_CHALLENGE_MS));
    const challenge = emailCode ?? telegramToken;
    const target = await this.db.transaction(async client => {
      await this.buyer(client, userId, shopId, true);
      const { rows: [count] } = await client.query<{ count: string }>(`SELECT count(*)::text AS count FROM ownline_forward_targets
        WHERE user_id=$1 AND status<>'DISABLED'`, [userId]);
      if (Number(count?.count ?? 0) >= MAX_TARGETS) throw failure('FORWARD_TARGET_LIMIT', 409, 'A buyer can have at most five active forwarding targets');
      if (input.scope === 'LEASE') {
        const { rowCount } = await client.query(`SELECT 1 FROM ownline_leases WHERE id=$1 AND user_id=$2 AND shop_id=$3
          AND status<>'RELEASED' AND hold_until>now()`, [input.leaseId, userId, shopId]);
        if (!rowCount) throw failure('FORWARD_TARGET_SCOPE_INVALID', 404, 'Lease is unavailable for forwarding');
      }
      const { rows: [inserted] } = await client.query<{ id: string }>(`INSERT INTO ownline_forward_targets
        (user_id,shop_id,channel,destination,webhook_secret_encrypted,scope,lease_id,content_mode,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'PENDING_VERIFY') RETURNING id`,
      [userId, shopId, input.channel, destination.storedDestination, encrypted, input.scope, input.leaseId ?? null, input.contentMode]);
      if (challenge) {
        await client.query(`INSERT INTO ownline_forward_verifications(target_id,kind,token_hash,expires_at)
          VALUES($1,$2,$3,$4)`, [inserted!.id, input.channel, hashToken(challenge), expiresAt]);
      }
      const targetRow = await this.targetView(client, userId, shopId, inserted!.id);
      return { target: targetRow, shopName: await this.shopNameFor(client, shopId) };
    });

    if (emailCode && this.mode === 'real') {
      try { await this.senders.sendEmailChallenge(destination.storedDestination, target.shopName, emailCode); }
      catch { throw failure('FORWARD_DELIVERY_FAILED', 503, 'Verification email could not be sent'); }
    }
    await track(this.analytics, 'forward_setup', userId, { channel: target.target.channel.toLowerCase() }, { key: target.target.id });
    return {
      target: target.target,
      secret: webhookSecret,
      verification: {
        expiresAt: expiresAt.toISOString(),
        telegramUrl: telegramToken ? this.senders.telegramStartUrl(telegramToken) : null,
        mockCode: this.mode === 'mock' ? emailCode : null,
        mockToken: this.mode === 'mock' ? telegramToken : null,
      },
    };
  }

  async update(userId: string, shopId: string, id: string, input: OwnlineForwardTargetUpdateInput) {
    this.requireEnabled();
    return this.db.transaction(async client => {
      await this.buyer(client, userId, shopId);
      const target = await this.ownedTarget(client, userId, shopId, id, true);
      if (target.status === 'DISABLED') throw new ApiFailure(404, 'NOT_FOUND', 'Forwarding target not found');
      if (input.contentMode === 'EVENT' && target.channel !== 'WEBHOOK') throw new ApiFailure(400, 'VALIDATION_ERROR', 'Receipt events require a Webhook');
      if (input.status && !target.verified_at) throw failure('FORWARD_NOT_VERIFIED', 409, 'Verify the forwarding target before changing its status');
      await client.query(`UPDATE ownline_forward_targets SET content_mode=COALESCE($4,content_mode),
        status=COALESCE($5,status),consecutive_failures=CASE WHEN $5='ACTIVE' THEN 0 ELSE consecutive_failures END
        WHERE id=$1 AND user_id=$2 AND shop_id=$3`, [id, userId, shopId, input.contentMode ?? null, input.status ?? null]);
      if (input.status === 'PAUSED') {
        await client.query(`UPDATE ownline_forward_jobs SET status='SKIPPED',locked_until=NULL,last_error='target_paused'
          WHERE target_id=$1 AND status IN ('PENDING','RETRYING')`, [id]);
      }
      return this.targetView(client, userId, shopId, id);
    });
  }

  async remove(userId: string, shopId: string, id: string) {
    this.requireSite();
    return this.db.transaction(async client => {
      await this.buyer(client, userId, shopId);
      await this.ownedTarget(client, userId, shopId, id, true);
      await client.query(`UPDATE ownline_forward_targets SET status='DISABLED' WHERE id=$1 AND user_id=$2 AND shop_id=$3`, [id, userId, shopId]);
      await client.query(`UPDATE ownline_forward_jobs SET status='SKIPPED',locked_until=NULL,last_error='target_disabled'
        WHERE target_id=$1 AND status IN ('PENDING','RETRYING')`, [id]);
      return { disabled: true as const };
    });
  }

  async verify(userId: string, shopId: string, id: string, code: string) {
    this.requireEnabled();
    const outcome = await this.db.transaction(async client => {
      await this.buyer(client, userId, shopId);
      const target = await this.ownedTarget(client, userId, shopId, id, true);
      if (target.channel !== 'EMAIL' || target.status !== 'PENDING_VERIFY') return { outcome: 'INVALID' as const };
      const { rows: [challenge] } = await client.query<VerificationRow>(`SELECT target_id,kind,token_hash,expires_at,attempts,consumed_at
        FROM ownline_forward_verifications WHERE target_id=$1 FOR UPDATE`, [id]);
      if (!challenge || challenge.kind !== 'EMAIL' || challenge.consumed_at || challenge.attempts >= 5
        || challenge.expires_at <= new Date()) {
        if (challenge && !challenge.consumed_at) await client.query(`UPDATE ownline_forward_verifications SET consumed_at=now() WHERE target_id=$1`, [id]);
        return { outcome: 'EXPIRED' as const };
      }
      if (!safeHashMatches(challenge.token_hash, hashToken(code))) {
        const attempts = challenge.attempts + 1;
        await client.query(`UPDATE ownline_forward_verifications SET attempts=$2,
          consumed_at=CASE WHEN $2>=5 THEN now() ELSE consumed_at END WHERE target_id=$1`, [id, attempts]);
        return { outcome: attempts >= 5 ? 'EXPIRED' as const : 'WRONG' as const };
      }
      await client.query(`UPDATE ownline_forward_verifications SET consumed_at=now() WHERE target_id=$1`, [id]);
      await client.query(`UPDATE ownline_forward_targets SET status='ACTIVE',verified_at=now(),consecutive_failures=0 WHERE id=$1`, [id]);
      return { outcome: 'VERIFIED' as const };
    });
    if (outcome.outcome === 'EXPIRED') throw failure('FORWARD_VERIFY_EXPIRED', 409, 'Verification code expired or attempts were exhausted');
    if (outcome.outcome === 'WRONG') throw failure('FORWARD_VERIFY_INVALID', 400, 'Verification code is incorrect');
    if (outcome.outcome === 'INVALID') throw failure('FORWARD_NOT_VERIFIED', 409, 'This target does not accept an email verification code');
    const verified = await this.db.transaction(async client => {
      await this.buyer(client, userId, shopId);
      return this.targetView(client, userId, shopId, id);
    });
    await track(this.analytics, 'forward_setup', userId, { channel: verified.channel.toLowerCase() }, { key: verified.id });
    return verified;
  }

  async test(userId: string, shopId: string, id: string): Promise<OwnlineForwardTest> {
    this.requireEnabled();
    const initial = await this.db.transaction(async client => {
      await this.buyer(client, userId, shopId);
      const target = await this.ownedTarget(client, userId, shopId, id, true);
      if (target.status === 'DISABLED') throw new ApiFailure(404, 'NOT_FOUND', 'Forwarding target not found');
      if (target.channel === 'TELEGRAM' && !target.verified_at) {
        if (target.status !== 'PENDING_VERIFY') throw failure('FORWARD_NOT_VERIFIED', 409, 'Bind the Telegram target before testing it');
        // An unbound Telegram target gets a fresh one-time bind link (the old one stops working).
        const token = randomBytes(32).toString('base64url');
        const expiresAt = new Date(Date.now() + TELEGRAM_CHALLENGE_MS);
        await client.query(`INSERT INTO ownline_forward_verifications(target_id,kind,token_hash,expires_at,attempts,consumed_at,created_at)
          VALUES($1,'TELEGRAM',$2,$3,0,NULL,now()) ON CONFLICT(target_id) DO UPDATE SET kind='TELEGRAM',token_hash=EXCLUDED.token_hash,
            expires_at=EXCLUDED.expires_at,attempts=0,consumed_at=NULL,created_at=now()`, [id, hashToken(token), expiresAt]);
        return { target: asTarget(target), method: 'TELEGRAM_LINK' as const, token, expiresAt };
      }
      if (target.channel === 'EMAIL' && target.status === 'PENDING_VERIFY') {
        this.reserveEmailChallenge(target.destination);
        const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
        const expiresAt = new Date(Date.now() + EMAIL_CHALLENGE_MS);
        await client.query(`INSERT INTO ownline_forward_verifications(target_id,kind,token_hash,expires_at,attempts,consumed_at,created_at)
          VALUES($1,'EMAIL',$2,$3,0,NULL,now()) ON CONFLICT(target_id) DO UPDATE SET kind='EMAIL',token_hash=EXCLUDED.token_hash,
            expires_at=EXCLUDED.expires_at,attempts=0,consumed_at=NULL,created_at=now()`, [id, hashToken(code), expiresAt]);
        return { target: asTarget(target), method: 'EMAIL_CHALLENGE' as const, email: target.destination, code,
          expiresAt, shopName: await this.shopNameFor(client, shopId) };
      }
      return { target: asTarget(target), method: 'MESSAGE' as const, channel: target.channel, destination: target.destination,
        encrypted: target.webhook_secret_encrypted, shopName: await this.shopNameFor(client, shopId) };
    });

    if (initial.method === 'TELEGRAM_LINK') {
      return {
        target: initial.target,
        verification: { expiresAt: initial.expiresAt.toISOString(), mockCode: this.mode === 'mock' ? initial.token : null,
          telegramUrl: this.senders.telegramStartUrl(initial.token) },
      };
    }

    if (initial.method === 'EMAIL_CHALLENGE') {
      if (this.mode === 'real') {
        try { await this.senders.sendEmailChallenge(initial.email, initial.shopName, initial.code); }
        catch { throw failure('FORWARD_DELIVERY_FAILED', 503, 'Verification email could not be sent'); }
      }
      return {
        target: initial.target,
        verification: { expiresAt: initial.expiresAt.toISOString(), mockCode: this.mode === 'mock' ? initial.code : null },
      };
    }

    const message = '转发测试：能看到这条消息，说明转发已经接通。\nForwarding test: if you can read this, forwarding works.';
    try {
      if (this.mode === 'mock') {
        await this.db.transaction(client => this.senders.mock.send(client, null, id, initial.channel, {
          destination: initial.destination, message,
        }, 'TEST'));
      } else {
        const secret = initial.encrypted ? decryptSecret(this.secretKey, initial.encrypted) : null;
        await this.senders.sendMessage(initial.channel, initial.destination, secret, initial.shopName, message, `转发测试 / Forwarding test · ${initial.shopName}`);
      }
    } catch (error) {
      if (error instanceof ForwardSendError && error.code === 'destination_rejected') {
        throw failure('FORWARD_DESTINATION_REJECTED', 400, 'Forwarding destination is not allowed');
      }
      throw failure('FORWARD_DELIVERY_FAILED', 502, 'Forwarding test could not be delivered');
    }

    const target = await this.db.transaction(async client => {
      await this.buyer(client, userId, shopId);
      await client.query(`UPDATE ownline_forward_targets SET status=CASE WHEN status='PENDING_VERIFY' THEN 'ACTIVE' ELSE status END,
        verified_at=COALESCE(verified_at,now()),consecutive_failures=0 WHERE id=$1 AND user_id=$2 AND shop_id=$3 AND status<>'DISABLED'`,
      [id, userId, shopId]);
      return this.targetView(client, userId, shopId, id);
    });
    await track(this.analytics, 'forward_setup', userId, { channel: target.channel.toLowerCase() }, { key: target.id });
    return { target, verification: null };
  }

  async mockBind(userId: string, shopId: string, id: string, token: string, chatId: string) {
    this.requireEnabled();
    if (this.mode !== 'mock' || this.environment.values.NODE_ENV === 'production') {
      throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    }
    const outcome = await this.db.transaction(async client => {
      await this.buyer(client, userId, shopId);
      const target = await this.ownedTarget(client, userId, shopId, id, true);
      if (target.channel !== 'TELEGRAM' || target.status !== 'PENDING_VERIFY') return 'INVALID' as const;
      return this.acceptTelegramToken(client, target, token, chatId);
    });
    if (outcome === 'EXPIRED') throw failure('FORWARD_VERIFY_EXPIRED', 409, 'Telegram binding token expired');
    if (outcome !== 'VERIFIED') throw failure('FORWARD_VERIFY_INVALID', 400, 'Telegram binding token is invalid');
    const verified = await this.db.transaction(async client => {
      await this.buyer(client, userId, shopId);
      return this.targetView(client, userId, shopId, id);
    });
    await track(this.analytics, 'forward_setup', userId, { channel: verified.channel.toLowerCase() }, { key: verified.id });
    return verified;
  }

  private async acceptTelegramToken(client: Pick<PoolClient, 'query'>, target: TargetPrivateRow, token: string, chatId: string) {
    const { rows: [challenge] } = await client.query<VerificationRow>(`SELECT target_id,kind,token_hash,expires_at,attempts,consumed_at
      FROM ownline_forward_verifications WHERE target_id=$1 FOR UPDATE`, [target.id]);
    if (!challenge || challenge.kind !== 'TELEGRAM' || challenge.consumed_at || challenge.attempts >= 5) return 'INVALID' as const;
    if (challenge.expires_at <= new Date()) {
      await client.query(`UPDATE ownline_forward_verifications SET consumed_at=now() WHERE target_id=$1`, [target.id]);
      return 'EXPIRED' as const;
    }
    if (!safeHashMatches(challenge.token_hash, hashToken(token))) {
      const attempts = challenge.attempts + 1;
      await client.query(`UPDATE ownline_forward_verifications SET attempts=$2,
        consumed_at=CASE WHEN $2>=5 THEN now() ELSE consumed_at END WHERE target_id=$1`, [target.id, attempts]);
      return 'INVALID' as const;
    }
    await client.query(`UPDATE ownline_forward_verifications SET consumed_at=now() WHERE target_id=$1`, [target.id]);
    await client.query(`UPDATE ownline_forward_targets SET destination=$2,status='ACTIVE',verified_at=now(),consecutive_failures=0
      WHERE id=$1 AND status='PENDING_VERIFY'`, [target.id, chatId]);
    return 'VERIFIED' as const;
  }

  async jobs(userId: string, shopId: string) {
    this.requireSite();
    const items = await this.db.transaction(async client => {
      await this.buyer(client, userId, shopId);
      const { rows } = await client.query<{ id: string; target_id: string; message_id: string; channel: OwnlineForwardChannel;
        destination: string; status: OwnlineForwardJob['status']; attempts: number; last_error: string | null;
        created_at: Date; sent_at: Date | null; }>(`SELECT job.id,job.target_id,job.message_id,target.channel,target.destination,job.status,
          job.attempts,job.last_error,job.created_at,job.sent_at FROM ownline_forward_jobs job
          JOIN ownline_forward_targets target ON target.id=job.target_id
          WHERE target.user_id=$1 AND target.shop_id=$2 ORDER BY job.created_at DESC,job.id DESC LIMIT 20`, [userId, shopId]);
      return rows.map(row => ({ id: row.id, targetId: row.target_id, messageId: row.message_id, channel: row.channel,
        destination: row.destination, status: row.status, attempts: row.attempts, lastError: row.last_error,
        createdAt: row.created_at.toISOString(), sentAt: row.sent_at?.toISOString() ?? null }));
    });
    return { items };
  }

  async enqueueDue(limit = 50): Promise<ClaimedJob[]> {
    this.requireSite();
    return this.db.transaction(async client => {
      // Keep active event targets available until their queued paid receipts have been processed.
      await client.query(`UPDATE ownline_forward_targets target SET status='DISABLED'
        WHERE target.scope='LEASE' AND target.status<>'DISABLED' AND NOT EXISTS (
          SELECT 1 FROM ownline_leases lease WHERE lease.id=target.lease_id AND lease.status<>'RELEASED' AND lease.hold_until>now())
          AND NOT (target.content_mode='EVENT' AND target.status='ACTIVE' AND EXISTS (
            SELECT 1 FROM ownline_forward_jobs pending WHERE pending.target_id=target.id AND pending.status IN ('PENDING','RETRYING')))`);
      await client.query(`UPDATE ownline_forward_jobs job SET status='SKIPPED',locked_until=NULL,last_error='target_unavailable'
        FROM ownline_forward_targets target WHERE target.id=job.target_id AND target.status<>'ACTIVE'
          AND job.status IN ('PENDING','RETRYING')`);
      const { rows } = await client.query<ClaimedJob>(`WITH ready AS (
          SELECT job.id FROM ownline_forward_jobs job JOIN ownline_forward_targets target ON target.id=job.target_id
          WHERE job.status IN ('PENDING','RETRYING') AND job.next_attempt_at<=now()
            AND (job.locked_until IS NULL OR job.locked_until<=now()) AND target.status='ACTIVE'
          ORDER BY job.next_attempt_at,job.created_at,job.id LIMIT $1 FOR UPDATE OF job SKIP LOCKED
        )
        UPDATE ownline_forward_jobs job SET locked_until=now()+interval '2 minutes'
        FROM ready WHERE job.id=ready.id RETURNING job.id,job.target_id`, [limit]);
      return rows;
    });
  }

  async processClaimed(jobId: string, targetId: string) {
    await this.db.transaction(async client => {
      const { rows: [target] } = await client.query<TargetPrivateRow>(`SELECT id,user_id,shop_id,channel,destination,
        webhook_secret_encrypted,scope,lease_id,content_mode,status,verified_at,consecutive_failures,created_at
        FROM ownline_forward_targets WHERE id=$1 FOR UPDATE`, [targetId]);
      const { rows: [job] } = await client.query<JobRow>(`SELECT id,target_id,message_id,status,attempts,aggregate_count,is_aggregate,last_error,created_at,sent_at
        FROM ownline_forward_jobs WHERE id=$1 AND target_id=$2 FOR UPDATE`, [jobId, targetId]);
      if (!target || !job || !['PENDING','RETRYING'].includes(job.status)) return;
      if (target.scope === 'LEASE' && target.content_mode !== 'EVENT') {
        const { rowCount } = await client.query(`SELECT 1 FROM ownline_leases WHERE id=$1 AND user_id=$2 AND shop_id=$3
          AND status<>'RELEASED' AND hold_until>now()`, [target.lease_id, target.user_id, target.shop_id]);
        if (!rowCount) {
          await client.query(`UPDATE ownline_forward_targets SET status='DISABLED' WHERE id=$1`, [target.id]);
          await client.query(`UPDATE ownline_forward_jobs SET status='SKIPPED',locked_until=NULL,last_error='lease_expired'
            WHERE id=$1`, [job.id]);
          return;
        }
      }
      const teamExclusion = this.environment.siteId === 'duplex'
        ? ` AND NOT EXISTS (SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=buyer.id)
            AND NOT EXISTS (SELECT 1 FROM duplex_official_team_members otm WHERE otm.user_id=buyer.id)`
        : '';
      const { rows: [check] } = await client.query<{ buyer_ok: boolean; shop_status: string | null }>(`SELECT
          (buyer.auth_kind='LOCAL' AND buyer.role='USER' AND buyer.account_status='ACTIVE'
            AND buyer.shop_id IS NOT DISTINCT FROM CASE WHEN shop.kind='OFFICIAL' THEN NULL::uuid ELSE shop.id END${teamExclusion}) AS buyer_ok,
          shop.status AS shop_status
        FROM users buyer
        LEFT JOIN shops shop ON shop.id=$2 AND shop.site_id=current_setting('app.site_id')
        WHERE buyer.id=$1`,
      [target.user_id, target.shop_id]);
      const eligible = Boolean(check?.buyer_ok && check?.shop_status === 'ACTIVE');
      const onlyShopSuspended = Boolean(check?.buyer_ok && check?.shop_status === 'SUSPENDED');
      if (!eligible || target.status !== 'ACTIVE') {
        if (!eligible && !onlyShopSuspended) {
          await client.query(`UPDATE ownline_forward_targets SET status='DISABLED'
            WHERE id=$1 AND status<>'DISABLED'`, [target.id]);
        }
        await client.query(`UPDATE ownline_forward_jobs SET status='SKIPPED',locked_until=NULL,last_error=$2
          WHERE target_id=$1 AND status IN ('PENDING','RETRYING')`,
        [target.id, onlyShopSuspended ? 'shop_suspended' : 'target_unavailable']);
        return;
      }

      const { rows: [rate] } = await client.query<{ sent: number; next_slot: Date | null }>(`SELECT count(*)::int AS sent,min(sent_at)+interval '1 hour' AS next_slot
        FROM ownline_forward_jobs WHERE target_id=$1 AND status='SENT' AND sent_at>now()-interval '1 hour'`, [target.id]);
      const sent = rate?.sent ?? 0;
      let aggregateCount = job.aggregate_count;
      let aggregate = job.is_aggregate;
      if (target.content_mode !== 'EVENT' && (sent >= 59 || aggregate)) {
        const { rows: overflow } = await client.query<{ id: string; aggregate_count: number }>(`SELECT id,aggregate_count FROM ownline_forward_jobs
          WHERE target_id=$1 AND id<>$2 AND status IN ('PENDING','RETRYING')
            AND (next_attempt_at<=now() OR (status='PENDING' AND is_aggregate))
          ORDER BY created_at,id`, [target.id, job.id]);
        aggregate = aggregate || sent >= 60 || overflow.length > 0;
        if (overflow.length) {
          const ids: string[] = [];
          for (const queued of overflow) { ids.push(queued.id); aggregateCount += queued.aggregate_count; }
          await client.query(`UPDATE ownline_forward_jobs SET status='SKIPPED',locked_until=NULL,last_error='merged_into_rate_notice'
            WHERE target_id=$1 AND id=ANY($2::uuid[])`, [target.id, ids]);
        }
        if (aggregate && (!job.is_aggregate || overflow.length)) {
          await client.query(`UPDATE ownline_forward_jobs SET aggregate_count=$2,is_aggregate=true WHERE id=$1`, [job.id, aggregateCount]);
        }
      }
      if (sent >= 60) {
        await client.query(`UPDATE ownline_forward_jobs SET locked_until=NULL,next_attempt_at=GREATEST($2::timestamptz,now()+interval '1 minute') WHERE id=$1`,
          [job.id, rate?.next_slot ?? new Date(Date.now() + 60_000)]);
        return;
      }

      const secret = () => target.webhook_secret_encrypted ? decryptSecret(this.secretKey, target.webhook_secret_encrypted) : null;
      try {
        if (target.content_mode === 'EVENT') {
          const { rows: [receipt] } = await client.query<{ lease_id: string; occurred_at: string; sender: string; body: string }>(`SELECT d.lease_id,
              to_char(d.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,m.sender,m.body
            FROM ownline_message_deliveries d JOIN ownline_leases l ON l.id=d.lease_id AND l.number_id=d.number_id
            JOIN ownline_messages m ON m.id=d.message_id
            WHERE d.message_id=$1 AND d.outcome='DELIVERED' AND l.user_id=$2 AND l.shop_id=$3
              AND ($4::uuid IS NULL OR l.id=$4) AND EXISTS (
                SELECT 1 FROM ownline_lease_periods p WHERE p.lease_id=d.lease_id AND p.number_id=d.number_id
                  AND p.user_id=l.user_id AND p.starts_at<=d.occurred_at AND d.occurred_at<p.ends_at)`,
          [job.message_id, target.user_id, target.shop_id, target.lease_id]);
          if (!receipt || job.is_aggregate) {
            await client.query(`UPDATE ownline_forward_jobs SET status='SKIPPED',locked_until=NULL,last_error='event_unavailable' WHERE id=$1`, [job.id]);
            return;
          }
          const event: OwnlineReceiptNotification = { type: 'sms.received', messageId: job.message_id,
            leaseId: receipt.lease_id, receivedAt: receipt.occurred_at.replace(/(\.\d{3}\d*?)0+Z$/, '$1Z'),
            sender: receipt.sender, body: receipt.body, code: matchOwnlineCode(receipt.body)?.code ?? null };
          if (this.mode === 'mock') await this.senders.mock.send(client, job.id, target.id, 'WEBHOOK', event);
          else await this.senders.sendWebhook(target.destination, secret(), event);
        } else {
          const { rows: [message] } = await client.query<{ phone_number: string; sender: string; body: string;
            shop_name: string | null }>(`SELECT number.phone_number,message.sender,message.body,
              CASE WHEN shop.kind='OFFICIAL' THEN COALESCE(NULLIF(profile.name,''),agent.name) END AS shop_name
            FROM ownline_forward_jobs job JOIN ownline_messages message ON message.id=job.message_id
            JOIN phone_numbers number ON number.id=message.number_id
            JOIN ownline_forward_targets target ON target.id=job.target_id
            JOIN shops shop ON shop.id=target.shop_id
            LEFT JOIN ownline_shop_profiles profile ON profile.shop_id=shop.id
            JOIN agents agent ON agent.id=shop.agent_id WHERE job.id=$1`, [job.id]);
          if (!message) {
            await client.query(`UPDATE ownline_forward_jobs SET status='SKIPPED',locked_until=NULL,last_error='message_missing' WHERE id=$1`, [job.id]);
            return;
          }
          const forward = { phone: message.phone_number, sender: message.sender, body: message.body,
            code: matchOwnlineCode(message.body)?.code ?? null, contentMode: target.content_mode } satisfies ForwardMessage;
          const content = aggregate ? `${formatPhone(message.phone_number)} 还有 ${aggregateCount} 条新短信，请登录网站查看。` : formatForwardMessage(forward);
          const subject = aggregate ? `还有 ${aggregateCount} 条新短信 · ${formatPhone(message.phone_number)}` : forwardEmailSubject(forward);
          const shopName = message.shop_name?.trim() || this.environment.brandName;
          const html = aggregate ? undefined : forwardEmailHtml(forward, shopName, this.environment.values.OWNLINE_PUBLIC_BASE_URL?.replace(/\/$/, '') ?? null);
          if (this.mode === 'mock') await this.senders.mock.send(client, job.id, target.id, target.channel, {
            destination: target.destination, message: content, aggregateCount,
          });
          else await this.senders.sendMessage(target.channel, target.destination, secret(), shopName, content, subject, html);
        }
        await client.query(`UPDATE ownline_forward_jobs SET status='SENT',attempts=attempts+1,aggregate_count=$2,
          sent_at=now(),last_error=NULL,locked_until=NULL WHERE id=$1`, [job.id, aggregateCount]);
        await client.query(`UPDATE ownline_forward_targets SET consecutive_failures=0 WHERE id=$1`, [target.id]);
      } catch (error) {
        const attempts = job.attempts + 1;
        const errorText = errorCode(error);
        const targetFailures = target.consecutive_failures + 1;
        const terminal = attempts >= MAX_ATTEMPTS;
        const pause = targetFailures >= MAX_CONSECUTIVE_FAILURES;
        await client.query(`UPDATE ownline_forward_jobs SET status=$2,attempts=$3,
          next_attempt_at=CASE WHEN $2='RETRYING' THEN now()+($4::int*interval '1 minute') ELSE now() END,
          last_error=$5,locked_until=NULL WHERE id=$1`,
        [job.id, terminal ? 'FAILED' : 'RETRYING', attempts, BACKOFF_MINUTES[attempts - 1] ?? 240, errorText]);
        await client.query(`UPDATE ownline_forward_targets SET consecutive_failures=$2,
          status=CASE WHEN $3 THEN 'PAUSED' ELSE status END WHERE id=$1`, [target.id, targetFailures, pause]);
        if (pause) await client.query(`UPDATE ownline_forward_jobs SET status='SKIPPED',locked_until=NULL,last_error='target_auto_paused'
          WHERE target_id=$1 AND id<>$2 AND status IN ('PENDING','RETRYING')`, [target.id, job.id]);
      }
    });
  }

  async pollTelegramBindings() {
    if (!isLeaseFamily(this.environment.siteId) || !this.enabled || this.mode !== 'real') return;
    if (!this.senders.availableChannels(this.mode).includes('TELEGRAM')) return;
    await this.db.query(`INSERT INTO ownline_forward_worker_state(key,value) VALUES('telegram_offset','0') ON CONFLICT(key) DO NOTHING`);
    const { rows: [state] } = await this.db.query<{ value: string }>(`SELECT value FROM ownline_forward_worker_state WHERE key='telegram_offset'`);
    const offset = Number(state?.value ?? 0);
    const updates = await this.senders.telegramUpdates(offset);
    if (!updates.length) return;
    const bound: string[] = [];
    await this.db.transaction(async client => {
      const { rows: [lock] } = await client.query<{ locked: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtextextended('ownline-forward-telegram',0)) AS locked`);
      if (!lock?.locked) return;
      const { rows: [current] } = await client.query<{ value: string }>(`SELECT value FROM ownline_forward_worker_state
        WHERE key='telegram_offset' FOR UPDATE`);
      let nextOffset = Number(current?.value ?? 0);
      for (const update of updates) {
        if (update.update_id < nextOffset) continue;
        const chatId = update.message?.chat?.id;
        const start = update.message?.text?.match(/^\/start(?:@[A-Za-z0-9_]+)?\s+([A-Za-z0-9_-]{16,128})$/);
        if (start && chatId !== undefined && chatId !== null) {
          const token = start[1]!;
          const { rows: [candidate] } = await client.query<TargetPrivateRow>(`SELECT target.id,target.user_id,target.shop_id,target.channel,
            target.destination,target.webhook_secret_encrypted,target.scope,target.lease_id,target.content_mode,target.status,
            target.verified_at,target.consecutive_failures,target.created_at FROM ownline_forward_verifications verification
            JOIN ownline_forward_targets target ON target.id=verification.target_id
            WHERE verification.token_hash=$1 AND verification.kind='TELEGRAM' AND verification.consumed_at IS NULL
              AND verification.expires_at>now() AND verification.attempts<5 AND target.status='PENDING_VERIFY'
            FOR UPDATE OF verification,target`, [hashToken(token)]);
          if (candidate?.channel === 'TELEGRAM' && await this.acceptTelegramToken(client, candidate, token, String(chatId)) === 'VERIFIED') {
            bound.push(String(chatId));
          }
        }
        nextOffset = Math.max(nextOffset, update.update_id + 1);
      }
      await client.query(`UPDATE ownline_forward_worker_state SET value=$1,updated_at=now() WHERE key='telegram_offset'`, [String(nextOffset)]);
    });
    // Best effort, after commit: tell the chat it is bound so the buyer is not left guessing.
    for (const chatId of bound) {
      await this.senders.sendMessage('TELEGRAM', chatId, null, '',
        '绑定成功，之后收到的验证码会转发到这里。\nBound. Codes you receive will be forwarded here.').catch(() => undefined);
    }
  }

}

/** Called only after the delivery fact says DELIVERED; the caller owns its rollback savepoint. */
export async function enqueueOwnlineForwardJobs(client: Pick<PoolClient, 'query'>, messageId: string) {
  const { rows: [site] } = await client.query<{ s: string | null }>(`SELECT current_setting('app.site_id', true) AS s`);
  const teamExclusion = site?.s === 'duplex'
    ? ` AND NOT EXISTS (SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=period.user_id)
        AND NOT EXISTS (SELECT 1 FROM duplex_official_team_members otm WHERE otm.user_id=period.user_id)`
    : '';
  await client.query(`INSERT INTO ownline_forward_jobs(target_id,message_id)
    SELECT target.id,$1 FROM ownline_message_deliveries delivery
    JOIN ownline_lease_periods period ON period.lease_id=delivery.lease_id AND period.number_id=delivery.number_id
      AND period.user_id=(SELECT lease.user_id FROM ownline_leases lease WHERE lease.id=delivery.lease_id)
      AND period.starts_at<=delivery.occurred_at AND delivery.occurred_at<period.ends_at
    JOIN ownline_leases lease ON lease.id=period.lease_id AND lease.user_id=period.user_id AND lease.shop_id IS NOT NULL
    JOIN ownline_forward_targets target ON target.user_id=period.user_id AND target.shop_id=lease.shop_id
      AND target.status='ACTIVE' AND target.created_at<=delivery.occurred_at
      AND (target.scope='ALL' OR target.lease_id=period.lease_id)
    WHERE delivery.message_id=$1 AND delivery.outcome='DELIVERED'
      AND (target.scope='ALL' OR (lease.status<>'RELEASED' AND lease.hold_until>now()))${teamExclusion}
    ON CONFLICT(message_id,target_id) DO NOTHING`, [messageId]);
}
