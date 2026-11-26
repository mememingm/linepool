import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, Injectable, Param, Post, Put, Req, UseGuards,
  type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  duplexSendInputSchema, type DuplexOutbound, type DuplexOutboundStatus, type DuplexSendInput, type DuplexThread,
  type DuplexThreadItem, type DuplexThreads,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { safeErrorDetails } from '../error-summary.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { PcHttpFailure, PcHttpProvider } from '../pc/http-provider.js';
import { idempotencyKey, type SqlClient } from '../ownline/commerce-common.js';
import { includesCapability } from './capabilities.js';

/**
 * Duplex sending (DUPLEX-SEND-PLAN T4). A buyer sends from a number they lease while the lease is active, its tier
 * includes SEND and sending is switched on site-wide. The Worker submits to PinClode's application API with the row id
 * as Idempotency-Key and polls the task until it settles (the application API has no send-status webhook yet).
 * Conversations are grouped by the other party: inbound SMS by sender, outbound by recipient.
 */

type OutboundRow = {
  id: string; lease_id: string; user_id: string; number_id: string; connection_id: string; sender_number: string;
  recipient: string; content: string; idempotency_key: string; status: DuplexOutboundStatus; provider_message_id: string | null;
  attempts: number; claim_token: string | null; checks: number; error_code: string | null; created_at: Date; updated_at: Date;
};

const US_PHONE = /^\+1[2-9]\d{2}[2-9]\d{6}$/;
const POLLED: DuplexOutboundStatus[] = ['QUEUED', 'SENDING', 'SENT'];
const MAX_ATTEMPTS = 3;
/** Poll schedule after acceptance: 2 s, 5 s, 15 s, then every 60 s, for at most 24 h. */
const POLL_SECONDS = [2, 5, 15, 60];

function outboundView(row: OutboundRow): DuplexOutbound {
  return { id: row.id, leaseId: row.lease_id, to: row.recipient, content: row.content, status: row.status,
    errorCode: row.error_code, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
}

/** Same visibility rule as the OwnLine inbox: delivered to this lease, inside one of this buyer's own paid periods. */
const visibleInbound = `EXISTS(SELECT 1 FROM ownline_message_deliveries d
  JOIN ownline_lease_periods p ON p.lease_id=d.lease_id
  WHERE d.message_id=m.id AND d.outcome='DELIVERED' AND d.lease_id=l.id AND d.number_id=m.number_id
    AND p.number_id=m.number_id AND p.user_id=l.user_id AND d.occurred_at>=p.starts_at AND d.occurred_at<p.ends_at)`;

@Injectable()
export class DuplexOutboundService {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  async sendEnabled(client: SqlClient = this.db) {
    const { rows: [row] } = await client.query<{ send_enabled: boolean }>('SELECT send_enabled FROM duplex_site_settings WHERE id=1');
    return row?.send_enabled === true;
  }

  private async lease(client: SqlClient, userId: string, leaseId: string, lock = false) {
    const { rows: [lease] } = await client.query<{ id: string; number_id: string; phone_number: string; connection_id: string;
      capability_tier: string; active: boolean }>(
      `SELECT l.id,l.number_id,n.phone_number,n.upstream_account_id AS connection_id,l.capability_tier,
        (l.status='ACTIVE' AND l.expires_at>now()) AS active
        FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id WHERE l.id=$1 AND l.user_id=$2${lock ? ' FOR UPDATE OF l' : ''}`,
      [leaseId, userId]);
    if (!lease) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    return lease;
  }

  /** Whether this lease may send right now (tier + active + site switch). */
  private async canSend(client: SqlClient, lease: { capability_tier: string; active: boolean }) {
    return lease.active && includesCapability(lease.capability_tier, 'SEND') && await this.sendEnabled(client);
  }

  async send(userId: string, leaseId: string, input: DuplexSendInput, key: string): Promise<DuplexOutbound> {
    this.requireSite();
    return this.db.transaction(async client => {
      const { rows: [user] } = await client.query<{ auth_kind: string; account_status: string }>(
        'SELECT auth_kind,account_status FROM users WHERE id=$1 FOR UPDATE', [userId]);
      if (!user || user.auth_kind !== 'LOCAL') throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active local account is required');
      if (user.account_status !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', 'Account is not active');
      const { rows: [existing] } = await client.query<OutboundRow & { same: boolean }>(
        `SELECT *,(lease_id=$3 AND recipient=$4 AND content=$5) AS same FROM duplex_outbound_messages
          WHERE user_id=$1 AND idempotency_key=$2`, [userId, key, leaseId, input.to, input.content]);
      if (existing) {
        if (!existing.same) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was used for a different SMS');
        return outboundView(existing);
      }
      const lease = await this.lease(client, userId, leaseId, true);
      if (!lease.active) throw new ApiFailure(409, 'LEASE_NOT_ACTIVE', 'This number is not in a paid period');
      if (!includesCapability(lease.capability_tier, 'SEND')) {
        throw new ApiFailure(403, 'CAPABILITY_REQUIRED', 'This number\'s plan does not include sending');
      }
      if (!await this.sendEnabled(client)) throw new ApiFailure(503, 'SEND_DISABLED', 'Sending is temporarily unavailable');
      if (input.to === lease.phone_number) throw new ApiFailure(400, 'VALIDATION_ERROR', 'Cannot send to the same number');
      const { rows: [row] } = await client.query<OutboundRow>(`INSERT INTO duplex_outbound_messages(lease_id,user_id,number_id,
          connection_id,sender_number,recipient,content,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [lease.id, userId, lease.number_id, lease.connection_id, lease.phone_number, input.to, input.content, key]);
      return outboundView(row!);
    });
  }

  async threads(userId: string, leaseId: string): Promise<DuplexThreads> {
    this.requireSite();
    const lease = await this.lease(this.db, userId, leaseId);
    const { rows } = await this.db.query<{ peer: string; last_at: Date; last_direction: 'IN' | 'OUT'; last_text: string; unread: number }>(`
      WITH l AS (SELECT * FROM ownline_leases WHERE id=$1 AND user_id=$2),
      items AS (
        SELECT m.sender AS peer,m.received_at AS at,'IN' AS direction,m.body AS text,
          (r.message_id IS NULL)::int AS unread
        FROM l JOIN ownline_messages m ON m.number_id=l.number_id
        LEFT JOIN ownline_message_reads r ON r.message_id=m.id AND r.user_id=l.user_id
        WHERE ${visibleInbound}
        UNION ALL
        SELECT o.recipient,o.created_at,'OUT',o.content,0 FROM duplex_outbound_messages o JOIN l ON o.lease_id=l.id
      )
      SELECT peer,max(at) AS last_at,sum(unread)::int AS unread,
        (array_agg(direction ORDER BY at DESC))[1] AS last_direction,(array_agg(text ORDER BY at DESC))[1] AS last_text
      FROM items GROUP BY peer ORDER BY max(at) DESC LIMIT 200`, [leaseId, userId]);
    return {
      canSend: await this.canSend(this.db, lease),
      threads: rows.map(row => ({ peer: row.peer, lastAt: row.last_at.toISOString(), lastDirection: row.last_direction,
        lastText: row.last_text, unread: row.unread, canReply: US_PHONE.test(row.peer) })),
    };
  }

  async thread(userId: string, leaseId: string, peer: string): Promise<DuplexThread> {
    this.requireSite();
    const lease = await this.lease(this.db, userId, leaseId);
    const { rows } = await this.db.query<{ id: string; direction: 'IN' | 'OUT'; text: string; at: Date;
      status: DuplexOutboundStatus | null; error_code: string | null }>(`
      WITH l AS (SELECT * FROM ownline_leases WHERE id=$1 AND user_id=$2)
      SELECT * FROM (
        SELECT m.id,'IN' AS direction,m.body AS text,m.received_at AS at,NULL::text AS status,NULL::text AS error_code
        FROM l JOIN ownline_messages m ON m.number_id=l.number_id WHERE m.sender=$3 AND ${visibleInbound}
        UNION ALL
        SELECT o.id,'OUT',o.content,o.created_at,o.status,o.error_code FROM duplex_outbound_messages o JOIN l ON o.lease_id=l.id
        WHERE o.recipient=$3
      ) items ORDER BY at DESC,id LIMIT 200`, [leaseId, userId, peer]);
    const items: DuplexThreadItem[] = rows.reverse().map(row => ({ id: row.id, direction: row.direction, text: row.text,
      at: row.at.toISOString(), status: row.status, errorCode: row.error_code }));
    return { peer, canReply: US_PHONE.test(peer), canSend: await this.canSend(this.db, lease), items };
  }

  async setSendEnabled(adminId: string, enabled: boolean) {
    this.requireSite();
    await this.db.query('UPDATE duplex_site_settings SET send_enabled=$1,updated_by=$2,updated_at=now() WHERE id=1', [enabled, adminId]);
    return { sendEnabled: await this.sendEnabled() };
  }
}

/** Worker side: submit pending rows and poll accepted ones. */
@Injectable()
export class DuplexSendWorker implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(private readonly db: Database, private readonly environment: Environment, private readonly pc: PcHttpProvider) {}
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  onApplicationBootstrap() {
    if (!this.environment.isWorker || this.environment.siteId !== 'duplex') return;
    const tick = () => {
      if (this.running) return;
      this.running = this.sweep().catch(error => console.error('Duplex send sweep failed', safeErrorDetails(error)))
        .finally(() => { this.running = undefined; });
    };
    this.timer = setInterval(tick, 2000); this.timer.unref(); tick();
  }
  async onModuleDestroy() { clearInterval(this.timer); await this.running; }

  async sweep() {
    // Accepted tasks that never settled within a day stop being polled; QUEUED/SENDING become UNCERTAIN.
    await this.db.query(`UPDATE duplex_outbound_messages SET status='UNCERTAIN',error_code='PC_STATUS_TIMEOUT',updated_at=now()
      WHERE status IN ('QUEUED','SENDING') AND created_at<now()-interval '24 hours'`);
    // A claim left by a crashed worker: the submission outcome is unknown, retry with the same Idempotency-Key.
    await this.db.query(`UPDATE duplex_outbound_messages SET status='PENDING',claim_token=NULL,claim_deadline=NULL,
      error_code='SUBMIT_CLAIM_EXPIRED',updated_at=now() WHERE status='SUBMITTING' AND claim_deadline<now()`);
    const { rows } = await this.db.query<{ id: string }>(`SELECT id FROM duplex_outbound_messages
      WHERE next_check_at<=now() AND (status='PENDING' OR (status IN ('QUEUED','SENDING','SENT') AND created_at>now()-interval '24 hours'))
      ORDER BY next_check_at,id LIMIT 25`);
    for (const { id } of rows) {
      try { await this.process(id); }
      catch (error) { console.error('Duplex send failed', { outboundId: id, ...safeErrorDetails(error) }); }
    }
  }

  /** The number's PinClode connection token; null while the connection is not usable (PcWorker owns refresh). */
  private async token(connectionId: string) {
    const { rows: [row] } = await this.db.query<{ access_token: string }>(`SELECT access_token FROM upstream_accounts
      WHERE id=$1 AND storefront_id='duplex' AND provider='pingcode' AND status='ACTIVE' AND auth_status='ACTIVE'
        AND access_token IS NOT NULL AND access_token<>'' AND access_expires_at>now()+interval '30 seconds'
        AND refresh_claim_id IS NULL`, [connectionId]);
    return row?.access_token ?? null;
  }

  private async process(id: string) {
    const { rows: [row] } = await this.db.query<OutboundRow>('SELECT * FROM duplex_outbound_messages WHERE id=$1', [id]);
    if (!row) return;
    if (row.status === 'PENDING') return this.submit(row);
    if (row.provider_message_id && POLLED.includes(row.status)) return this.poll(row);
  }

  private async submit(row: OutboundRow) {
    const token = await this.token(row.connection_id);
    if (!token) {
      // Nothing was sent: wait for the connection to recover (re-authorisation or token refresh).
      await this.db.query(`UPDATE duplex_outbound_messages SET error_code='PC_CONNECTION_UNAVAILABLE',
        next_check_at=now()+interval '15 seconds',updated_at=now() WHERE id=$1 AND status='PENDING'`, [row.id]);
      return;
    }
    const claim = randomUUID();
    const { rows: [claimed] } = await this.db.query<OutboundRow>(`UPDATE duplex_outbound_messages o SET status='SUBMITTING',
        attempts=attempts+1,claim_token=$2,claim_deadline=now()+interval '60 seconds',updated_at=now()
      FROM ownline_leases l, duplex_site_settings s
      WHERE o.id=$1 AND o.status='PENDING' AND o.attempts<$3 AND l.id=o.lease_id AND l.status='ACTIVE' AND l.expires_at>now()
        AND l.capability_tier IN ('SEND','MMS','VOICE') AND s.id=1 AND s.send_enabled
      RETURNING o.*`, [row.id, claim, MAX_ATTEMPTS]);
    if (!claimed) {
      // Lease ended, tier changed or sending was switched off after the buyer pressed send: never submitted.
      await this.db.query(`UPDATE duplex_outbound_messages SET status=CASE WHEN attempts>=$2 THEN 'UNCERTAIN' ELSE 'FAILED' END,
        error_code=CASE WHEN attempts>=$2 THEN 'SUBMIT_OUTCOME_UNKNOWN' ELSE 'NOT_SENDABLE' END,updated_at=now()
        WHERE id=$1 AND status='PENDING'`, [row.id, MAX_ATTEMPTS]);
      return;
    }
    try {
      const result = await this.pc.send(token, { phoneNumber: claimed.sender_number, to: claimed.recipient, content: claimed.content }, claimed.id);
      await this.db.query(`UPDATE duplex_outbound_messages SET status=$3,provider_message_id=$4,error_code=$5,
          claim_token=NULL,claim_deadline=NULL,checks=0,next_check_at=now()+interval '2 seconds',updated_at=now()
        WHERE id=$1 AND claim_token=$2`, [claimed.id, claim, result.status, result.providerMessageId, result.errorCode]);
    } catch (error) {
      const rejected = error instanceof PcHttpFailure && error.outcome === 'REJECTED' && error.status !== undefined
        && error.status >= 400 && error.status < 500 && error.status !== 429;
      const reason = error instanceof PcHttpFailure ? error.reason : 'PC_SEND_RESPONSE_UNKNOWN';
      if (!rejected) console.error('Duplex send outcome unknown', { outboundId: claimed.id, ...safeErrorDetails(error) });
      // Rejected: PinClode refused it, nothing was sent. Unknown: retry later with the same Idempotency-Key.
      await this.db.query(`UPDATE duplex_outbound_messages SET
          status=CASE WHEN $3 THEN 'FAILED' WHEN attempts>=$5 THEN 'UNCERTAIN' ELSE 'PENDING' END,
          error_code=$4,claim_token=NULL,claim_deadline=NULL,next_check_at=now()+interval '15 seconds',updated_at=now()
        WHERE id=$1 AND claim_token=$2`, [claimed.id, claim, rejected, reason, MAX_ATTEMPTS]);
    }
  }

  private async poll(row: OutboundRow) {
    const delay = POLL_SECONDS[Math.min(row.checks, POLL_SECONDS.length - 1)]!;
    const token = await this.token(row.connection_id);
    if (!token) {
      await this.db.query(`UPDATE duplex_outbound_messages SET next_check_at=now()+interval '60 seconds',updated_at=now() WHERE id=$1`, [row.id]);
      return;
    }
    try {
      const result = await this.pc.lookup(token, row.provider_message_id!);
      await this.db.query(`UPDATE duplex_outbound_messages SET status=$2,error_code=$3,checks=checks+1,
          next_check_at=now()+$4::int*interval '1 second',updated_at=now() WHERE id=$1 AND provider_message_id=$5`,
      [row.id, result.status, result.errorCode, delay, row.provider_message_id]);
    } catch (error) {
      console.error('Duplex status lookup failed', { outboundId: row.id, ...safeErrorDetails(error) });
      await this.db.query(`UPDATE duplex_outbound_messages SET checks=checks+1,next_check_at=now()+$2::int*interval '1 second',
        updated_at=now() WHERE id=$1`, [row.id, Math.max(delay, 15)]);
    }
  }
}

const uuid = z.string().uuid();
const peerSchema = z.string().min(1).max(40);

@Controller('duplex/leases')
@UseGuards(SessionGuard)
export class DuplexMessagesController {
  constructor(private readonly outbound: DuplexOutboundService) {}

  @Get(':id/threads')
  async threads(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string) {
    return { data: await this.outbound.threads(request.user.id, id) };
  }

  @Get(':id/threads/:peer')
  async thread(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Param('peer', new SchemaPipe(peerSchema)) peer: string) {
    return { data: await this.outbound.thread(request.user.id, id, peer) };
  }

  @Post(':id/messages')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async send(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuid)) id: string,
    @Body(new SchemaPipe(duplexSendInputSchema)) input: DuplexSendInput, @Headers('idempotency-key') key: string) {
    return { data: await this.outbound.send(request.user.id, id, input, idempotencyKey(key)) };
  }
}

@Controller('duplex/admin')
@UseGuards(SessionGuard, AdminGuard)
export class DuplexAdminSendController {
  constructor(private readonly outbound: DuplexOutboundService) {}

  @Get('settings')
  async settings() { return { data: { sendEnabled: await this.outbound.sendEnabled() } }; }

  @Put('settings')
  async update(@Req() request: SessionRequest,
    @Body(new SchemaPipe(z.strictObject({ sendEnabled: z.boolean() }))) input: { sendEnabled: boolean }) {
    return { data: await this.outbound.setSendEnabled(request.user.id, input.sendEnabled) };
  }
}
