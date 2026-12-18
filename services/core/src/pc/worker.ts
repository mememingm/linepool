import { saveSmsQuota } from '../ownline/quota-refresh.js';
import { randomUUID } from 'node:crypto';
import { Injectable, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { WebhookInbox } from '../providers/webhook-inbox.js';
import { MockPcFailure, MockPcProvider, MockPcSnapshotFailure } from './mock-provider.js';
import { PcHttpFailure, PcHttpProvider, PcHttpSnapshotFailure } from './http-provider.js';
import type { ProviderInbound } from '../providers/pingcode-adapter.js';
import type { ConnectionRow, PcResource, MockSnapshotProgress, PcMessageCheckpoint } from './model.js';
import { ApiFailure } from '../http.js';
import { claimSnapshotTasks, completeSnapshotTasks, failSnapshotTasks, recoverSnapshotTasks, releaseSnapshotTasks, type ExistingSnapshotResource, type SnapshotTask } from './snapshot-tasks.js';
import { claimPollCandidate, claimRefreshCandidate, workerScopeClause, workerScopeValues, type WorkerScope } from './worker-scope.js';
import { linePoolWaitServiceScope } from './connections.js';
import { advanceMessageCheckpoint, parseMessageCheckpoint } from './message-checkpoint.js';
import { LocalPlatformInventory } from './local-inventory.js';
import { isLeaseFamily } from '../lease-family.js';
import { availableNumbersSql } from '../ownline/commerce-common.js';
import { loadTermPricing, refillPool } from '../ownline/term-pricing.js';

class PcResourceAccountConflictError extends Error {
  constructor(
    readonly code: 'PC_RESOURCE_ACCOUNT_CONFLICT' | 'PC_PHONE_ACCOUNT_CONFLICT',
    readonly numberId: string,
    readonly existingConnectionId: string,
    readonly externalNumberId: string,
    readonly phoneNumber: string | null,
  ) {
    super(code);
  }
}

/** Database claims fence independent workers; only this explicit worker lifecycle calls the ongoing provider. */
@Injectable()
export class PcWorker implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(private readonly db: Database, private readonly environment: Environment,
    private readonly provider: MockPcProvider, private readonly inbox: WebhookInbox,
    private readonly http: PcHttpProvider, @Optional() private readonly localInventory: LocalPlatformInventory) {}
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopping = false;
  /** Next real-provider snapshot deadline; no entry after restart snapshots immediately, and live offline OwnLine resources shorten it to at most 60s. */
  private readonly nextSnapshotAt = new Map<string, number>();
  private readonly snapshotProblems = new Map<string, string>();
  /** Unclear refresh results: when each connection may try again, and how many tries in a row failed. */
  private readonly refreshRetry = new Map<string, { at: number; tries: number }>();
  private get messageSeconds() { return this.environment.values.PC_POLL_MESSAGE_SECONDS ?? this.environment.values.PC_POLL_IDLE_SECONDS; }
  onApplicationBootstrap() {
    if (!this.environment.isWorker || !this.environment.isModuleEnabled(this.environment.product)) return;
    const sweepSince = this.environment.values.SHOP_DELIVERY_SWEEP_SINCE;
    console.log(`site=${this.environment.siteId} role=${this.environment.processRole} mode=${this.environment.values.PC_MODE} `
      + `scope=${this.workerScope.mode} exclude=${this.workerScope.exclude.length} sweep=${sweepSince ? `on(${sweepSince})` : 'off'}`);
    if (this.workerScope.mode === 'list' && !this.workerScope.ids.length) {
      console.warn('PC_WORKER_SCOPE=list with an empty PC_WORKER_CONNECTION_IDS; no connection will be polled');
    }
    this.timer = setInterval(() => this.schedule(), 1000);
    this.schedule();
  }
  private schedule() {
    if (this.stopping || this.running) return;
    this.running = this.cycle().catch(() => { console.error('PC worker cycle failed; durable claims retained for recovery'); })
      .finally(() => { this.running = undefined; });
  }
  async onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    await this.running;
  }
  private get scope() { return [this.environment.siteId, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER]; }
  private get workerScope(): WorkerScope {
    return { mode: this.environment.values.PC_WORKER_SCOPE,
      ids: this.environment.values.PC_WORKER_CONNECTION_IDS, exclude: this.environment.values.PC_WORKER_EXCLUDE_CONNECTION_IDS };
  }
  private async cycle() {
    const scope = this.workerScope;
    await recoverSnapshotTasks(this.db, this.scope, this.environment.pcProvider, scope);
    // An abandoned refresh (the Worker stopped mid-call) keeps its refresh token: if PinClode never rotated it, the next
    // try succeeds; if it did, PinClode answers 401 and the connection asks for a new sign-in, exactly as before.
    // Throwing the token away turned every interrupted refresh into a forced re-login.
    await this.db.query(`UPDATE upstream_accounts SET auth_status='ACTIVE',problem='REFRESH_RESULT_UNKNOWN',
      refresh_claim_id=NULL,refresh_claim_deadline=NULL,token_version = (1 + token_version)
      WHERE storefront_id=$1 AND application_id=$2 AND issuer=$3 AND NOT historical_only
        AND provider=$4 AND auth_status='REFRESHING' AND refresh_claim_deadline<=now()
        AND ${workerScopeClause('upstream_accounts', 5, 6, 7)}`, [...this.scope, this.environment.pcProvider, ...workerScopeValues(scope)]);
    await this.db.query(`UPDATE upstream_accounts SET auth_status='REAUTH_REQUIRED',problem='REFRESH_DEADLINE_EXPIRED',refresh_token=NULL,
      token_version = (1 + token_version),poll_claim_id=NULL,poll_claim_deadline=NULL,poll_version=poll_version+1
      WHERE storefront_id=$1 AND application_id=$2 AND issuer=$3 AND NOT historical_only AND auth_status='ACTIVE'
        AND provider=$4 AND (refresh_expires_at IS NULL OR refresh_expires_at<=now() OR refresh_token IS NULL)
        AND ${workerScopeClause('upstream_accounts', 5, 6, 7)}`, [...this.scope, this.environment.pcProvider, ...workerScopeValues(scope)]);
    // Read-only source calls and inbox writes are idempotent; a lost poll resumes from its last committed cursor.
    await this.db.query(`UPDATE upstream_accounts SET poll_claim_id=NULL,poll_claim_deadline=NULL,poll_version=poll_version+1,next_poll_at=now()
      WHERE storefront_id=$1 AND application_id=$2 AND issuer=$3 AND provider=$4 AND NOT historical_only AND poll_claim_deadline<=now()
        AND ${workerScopeClause('upstream_accounts', 5, 6, 7)}`, [...this.scope, this.environment.pcProvider, ...workerScopeValues(scope)]);
    await this.db.query('DELETE FROM pc_wait_demands WHERE waiting_until<=now()');
    const claimBase = { storefrontId: this.scope[0]!, applicationId: this.scope[1]!, issuer: this.scope[2]!,
      provider: this.environment.pcProvider, scope };
    const concurrency = this.environment.values.PC_WORKER_CONCURRENCY;
    const batchLimit = Math.max(20, concurrency * 10);
    await this.runBounded(
      concurrency,
      batchLimit,
      async () => {
        const now = Date.now();
        const skipIds = [...this.refreshRetry].filter(([, r]) => r.at > now).map(([id]) => id);
        return claimRefreshCandidate(this.db, { ...claimBase, claimId: randomUUID(),
          earlySeconds: this.environment.values.PC_REFRESH_EARLY_SECONDS, skipIds });
      },
      claimed => this.refresh(claimed),
    );
    await this.runBounded(
      concurrency,
      batchLimit,
      () => claimPollCandidate(this.db, { ...claimBase, claimId: randomUUID() }),
      claimed => this.poll(claimed),
    );
  }
  private async runBounded<T>(
    concurrency: number,
    maxItems: number,
    claim: () => Promise<T | null>,
    work: (item: T) => Promise<void>,
  ) {
    let claimedCount = 0;
    let exhausted = false;
    const lane = async () => {
      try {
        while (!this.stopping && !exhausted) {
          if (claimedCount >= maxItems) return;
          claimedCount += 1;
          const item = await claim();
          if (!item) {
            exhausted = true;
            return;
          }
          await work(item);
        }
      } catch (error) {
        exhausted = true;
        throw error;
      }
    };
    const lanes = Math.max(1, Math.min(concurrency, maxItems));
    const results = await Promise.allSettled(Array.from({ length: lanes }, () => lane()));
    const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (rejected) throw rejected.reason;
  }
  private async refresh(connection: ConnectionRow) {
    try {
      if (!connection.refresh_token) throw new MockPcFailure('REJECTED', 'REFRESH_TOKEN_MISSING');
      const tokens = await (connection.provider === 'pingcode' ? this.http : this.provider).refresh(connection.refresh_token);
      // The old refresh token is already spent, so the new pair must be kept even if the claim's deadline passed while
      // waiting: the claim id + token_version still prove nobody else took this refresh over.
      const saved = await this.db.query(`UPDATE upstream_accounts SET access_token=$4,refresh_token=$5,access_expires_at=$6,
        refresh_expires_at=$7::timestamptz,auth_status='ACTIVE',problem=NULL,
        refresh_claim_id=NULL,refresh_claim_deadline=NULL,token_version = (1 + token_version),next_poll_at=now()
        WHERE id=$1 AND refresh_claim_id=$2 AND token_version=$3 AND auth_status='REFRESHING'`,
      [connection.id, connection.refresh_claim_id, connection.token_version, tokens.accessToken, tokens.refreshToken,
        tokens.accessExpiresAt, tokens.refreshExpiresAt]);
      if (!saved.rowCount) console.error('PC token refresh succeeded but the claim was lost; the connection will need re-authorization', { connectionId: connection.id });
      this.refreshRetry.delete(connection.id);
    } catch (failure) {
      const rejected = (failure instanceof MockPcFailure || failure instanceof PcHttpFailure) && failure.outcome === 'REJECTED';
      if (!rejected && connection.refresh_token) {
        // Timeout, network error, 5xx or rate limit: the answer is unknown. Keep the refresh token and try again with a
        // growing pause (15 s … 5 min). If PinClode had already rotated it, the retry gets a 401 and only then does the
        // connection ask for a new sign-in. Until the refresh token itself expires this never costs the agent a login.
        const previous = this.refreshRetry.get(connection.id)?.tries ?? 0;
        const wait = failure instanceof PcHttpFailure && failure.status === 429 && failure.retryAfterSeconds
          ? failure.retryAfterSeconds : Math.min(15 * 2 ** previous, 300);
        this.refreshRetry.set(connection.id, { at: Date.now() + wait * 1000, tries: previous + 1 });
        await this.db.query(`UPDATE upstream_accounts SET auth_status='ACTIVE',problem='REFRESH_RETRYING',
          refresh_claim_id=NULL,refresh_claim_deadline=NULL,token_version = (1 + token_version)
          WHERE id=$1 AND refresh_claim_id=$2 AND token_version=$3 AND auth_status='REFRESHING'`,
        [connection.id, connection.refresh_claim_id, connection.token_version]);
        return;
      }
      this.refreshRetry.delete(connection.id);
      await this.db.query(`UPDATE upstream_accounts SET auth_status=$4,problem=$5,refresh_token=NULL,
        refresh_claim_id=NULL,refresh_claim_deadline=NULL,token_version = (1 + token_version)
        WHERE id=$1 AND refresh_claim_id=$2 AND token_version=$3 AND auth_status='REFRESHING'`,
      [connection.id, connection.refresh_claim_id, connection.token_version, rejected ? 'REAUTH_REQUIRED' : 'UNKNOWN',
        rejected ? 'REFRESH_REJECTED' : 'REFRESH_RESULT_UNKNOWN']);
    }
  }
  private async liveClaim(client: PoolClient, connection: ConnectionRow) {
    const { rows: [current] } = await client.query<ConnectionRow>(`SELECT * FROM upstream_accounts WHERE id=$1 AND poll_claim_id=$2
      AND poll_version=$3 AND token_version=$4 AND auth_status='ACTIVE' AND status='ACTIVE' AND NOT historical_only
      AND poll_claim_deadline>now() FOR UPDATE`, [connection.id, connection.poll_claim_id, connection.poll_version, connection.token_version]);
    return current;
  }
  private async poll(connection: ConnectionRow) {
    let snapshotProgress: MockSnapshotProgress | null = null;
    let checkpointProblem: string | null = null;
    let snapshotPending = false;
    let retrySnapshotSoon = false;
    const ownLine = isLeaseFamily(this.environment.siteId);
    const ownLineReal = ownLine && connection.provider === 'pingcode';
    try {
      const tasks = await this.db.transaction(async client => {
        if (!await this.liveClaim(client, connection)) return null;
        return claimSnapshotTasks(client, connection);
      });
      if (!tasks) return;
      if (!connection.access_token) throw new MockPcFailure('REJECTED', 'ACCESS_TOKEN_MISSING');
      // Real LinePool: PC returns numbers only; a shop connection's platform slots come from LinePool-local projects.
      const realLinePool = connection.provider === 'pingcode' && this.environment.siteId === 'linepool';
      const localSelfService = realLinePool && connection.owner_kind === 'SELF_SERVICE';
      let nextSnapshot = this.nextSnapshotAt.get(connection.id);
      // Startup snapshot jitter: after a worker restart, spread previously-synced non-official connections
      // over 0..PC_POLL_IDLE_SECONDS so restarting never thundering-herds PinClode, while keeping official
      // shop connections, wait-demanded connections, manual tasks and brand-new connections immediate.
      if (connection.provider === 'pingcode' && nextSnapshot === undefined && tasks.length === 0 && connection.last_synced_at !== null) {
        const idleMs = this.environment.values.PC_POLL_IDLE_SECONDS * 1000;
        if (idleMs > 1000) {
          const hasShops = isLeaseFamily(this.environment.siteId) || this.environment.siteId === 'linepool';
          const { rows: [priority] } = await this.db.query<{ immediate: boolean }>(
            hasShops
              ? `SELECT (
                  EXISTS(SELECT 1 FROM shops WHERE connection_id=$1 AND site_id=$2 AND kind='OFFICIAL' AND status='ACTIVE')
                  OR EXISTS(SELECT 1 FROM pc_wait_demands WHERE connection_id=$1 AND waiting_until>now())
                ) AS immediate`
              : `SELECT EXISTS(SELECT 1 FROM pc_wait_demands WHERE connection_id=$1 AND waiting_until>now()) AS immediate`,
            hasShops ? [connection.id, this.environment.siteId] : [connection.id],
          );
          if (!priority?.immediate) {
            const hashPrefix = parseInt(connection.id.replace(/-/g, '').slice(0, 8), 16);
            const jitterMs = Number.isFinite(hashPrefix) ? hashPrefix % idleMs : Math.floor(Math.random() * idleMs);
            if (jitterMs > 1000) {
              nextSnapshot = Date.now() + jitterMs;
              this.nextSnapshotAt.set(connection.id, nextSnapshot);
            }
          }
        }
      }
      const snapshotDue = connection.provider !== 'pingcode' || tasks.length > 0 || nextSnapshot === undefined
        || Date.now() >= nextSnapshot;
      if (snapshotDue) {
        snapshotPending = true;
        try {
          const snapshot = connection.provider === 'pingcode'
            ? await this.http.snapshot(connection.access_token, connection.external_account_id, () => this.extendClaim(connection))
            : await this.provider.snapshot(connection.access_token, connection.external_account_id);
          snapshotProgress = snapshot.progress;
          if (!snapshot.progress.complete) throw new Error('PC_SNAPSHOT_INCOMPLETE');
          if (!await this.persistSnapshot(connection, tasks, snapshot.resources, snapshot.progress, realLinePool)) return;
          const offlineUnexpired = ownLine && snapshot.resources.some(source => source.phone_number !== null
            && !source.source_available && (source.resource_expires_at === null || source.resource_expires_at.getTime() > Date.now()));
          const intervalSeconds = offlineUnexpired ? Math.min(this.environment.values.PC_POLL_IDLE_SECONDS, 60) : this.environment.values.PC_POLL_IDLE_SECONDS;
          this.nextSnapshotAt.set(connection.id, Date.now() + intervalSeconds * 1000);
          this.snapshotProblems.delete(connection.id);
        } catch (failure) {
          if (!ownLine || this.pollAccessRejected(failure, true)) throw failure;
          const reason = this.pollFailureReason(failure, false);
          this.logPollFailure(connection.id, failure, reason);
          const canContinue = await this.db.transaction(async client => {
            if (!await this.liveClaim(client, connection)) {
              if (tasks.length) await releaseSnapshotTasks(client, connection, 'PC_POLL_SUPERSEDED');
              return false;
            }
            if (tasks.length) await failSnapshotTasks(client, connection, reason,
              failure instanceof MockPcSnapshotFailure || failure instanceof PcHttpSnapshotFailure ? failure.snapshot : snapshotProgress);
            await client.query('UPDATE upstream_accounts SET problem=$2 WHERE id=$1', [connection.id, reason]);
            return true;
          });
          if (!canContinue) return;
          this.snapshotProblems.set(connection.id, reason);
          const now = Date.now();
          retrySnapshotSoon = failure instanceof PcHttpSnapshotFailure
            && (failure.reason === 'PC_TRANSPORT_UNKNOWN' || (failure.status !== undefined && failure.status >= 500));
          if (retrySnapshotSoon) {
            this.nextSnapshotAt.delete(connection.id);
          } else {
            const retryAt = now + this.environment.values.PC_POLL_IDLE_SECONDS * 1000;
            this.nextSnapshotAt.set(connection.id, nextSnapshot !== undefined && nextSnapshot > now ? Math.min(nextSnapshot, retryAt) : retryAt);
          }
        }
        snapshotPending = false;
      }
      // Self-service code receiving through PC messages is not enabled yet; only agent connections import messages.
      if (connection.provider === 'pingcode') {
        if (!localSelfService) checkpointProblem = await this.pollRealMessages(connection);
      } else {
        const deferUnboundMock = this.snapshotProblems.has(connection.id);
        let cursor = connection.message_cursor;
        let cursorBlocked = false;
        // A bounded batch preserves its durable cursor and continues next cadence without dropping later pages.
        for (let page = 0; page < 10 && !this.stopping; page++) {
          const valid = await this.db.query(`SELECT id FROM upstream_accounts WHERE id=$1 AND poll_claim_id=$2 AND poll_version=$3
            AND token_version=$4 AND auth_status='ACTIVE' AND poll_claim_deadline>now()`,
          [connection.id, connection.poll_claim_id, connection.poll_version, connection.token_version]);
          if (!valid.rowCount) return;
          const messages = await this.provider.messages(connection.access_token, connection.external_account_id, cursor);
          for (const item of messages) {
            if (deferUnboundMock) await this.extendClaim(connection);
            // Mock messages have no unmapped inbox. Keep reading known numbers without committing past the first gap.
            if (!await this.routeMessage(connection, item.message, deferUnboundMock)) cursorBlocked = true;
            cursor = item.cursor;
            if (cursorBlocked) continue;
            const saved = await this.db.query(`UPDATE upstream_accounts SET message_cursor=$5,poll_claim_deadline=now()+interval '60 seconds'
              WHERE id=$1 AND poll_claim_id=$2 AND poll_version=$3 AND token_version=$4 AND auth_status='ACTIVE'
                ${deferUnboundMock ? 'AND poll_claim_deadline>now()' : ''}`,
            [connection.id, connection.poll_claim_id, connection.poll_version, connection.token_version, cursor]);
            if (!saved.rowCount) return;
          }
          if (messages.length < 100) break;
        }
      }
      // Polling is only a backup while PinClode pushes are actually arriving for this connection. One old push (or a
      // test) must not slow polling: PinClode cancels pushes once a subscription goes inactive (SUBSCRIPTION_INACTIVE),
      // so only a real push in the last 10 minutes counts; otherwise keep the normal message cadence.
      let pullSeconds = connection.provider === 'pingcode' ? this.messageSeconds : this.environment.values.PC_POLL_IDLE_SECONDS;
      if (ownLineReal) {
        const { rows: [hook] } = await this.db.query<{ pushed: boolean }>(`SELECT (EXISTS(SELECT 1 FROM ownline_pc_webhooks
          WHERE connection_id=$1 AND enabled AND last_event_at>now()-interval '10 minutes')
          OR EXISTS(SELECT 1 FROM ownline_pc_webhook_events WHERE connection_id=$1 AND NOT test
            AND received_at>now()-interval '10 minutes')) AS pushed`, [connection.id]);
        // Backup pull for pushed connections: at most once a minute, even when number snapshots are rarer.
        if (hook?.pushed) pullSeconds = Math.max(pullSeconds, Math.min(60, this.environment.values.PC_POLL_IDLE_SECONDS));
      }
      if (retrySnapshotSoon) pullSeconds = Math.min(pullSeconds, this.messageSeconds);
      // The in-memory snapshot deadline must also constrain durable poll wakeups.
      await this.db.query(`UPDATE upstream_accounts c SET poll_claim_id=NULL,poll_claim_deadline=NULL,
        next_poll_at=LEAST(COALESCE(next_poll_at,CASE WHEN EXISTS(SELECT 1 FROM provider_sync_tasks WHERE upstream_account_id=$1 AND status='PENDING') THEN now()
          ELSE now()+(CASE WHEN EXISTS(SELECT 1 FROM pc_wait_demands d JOIN sessions s ON s.token_hash=d.session_hash
          JOIN users u ON u.id=s.user_id WHERE d.connection_id=$1 AND d.waiting_until>now() AND s.expires_at>now()
          AND (c.owner_kind='AGENT' OR (c.external_account_id=$7 AND ${this.environment.siteId === 'linepool'
            ? `EXISTS(SELECT 1 FROM number_allocations a JOIN phone_numbers n ON n.id=a.number_id
              WHERE a.id=d.allocation_id AND n.id=d.number_id AND ${linePoolWaitServiceScope(this.environment.pcProvider)})` : 'false'})))
          THEN $5::integer ELSE $6::integer END)*interval '1 second' END),to_timestamp($9::double precision/1000)),
        problem=CASE WHEN $8::text IS NOT NULL THEN $8 WHEN EXISTS(SELECT 1 FROM pc_connection_issues WHERE connection_id=$1 AND resolved_at IS NULL) THEN 'SOURCE_RESOURCE_ISSUE'
          WHEN EXISTS(SELECT 1 FROM provider_event_receipts WHERE upstream_account_id=$1 AND status='QUARANTINED') THEN 'INBOX_QUARANTINED'
          WHEN EXISTS(SELECT 1 FROM provider_event_receipts WHERE upstream_account_id=$1 AND status='FAILED') THEN 'INBOX_RETRY_PENDING' ELSE NULL END
        WHERE id=$1 AND poll_claim_id=$2 AND poll_version=$3 AND token_version=$4 AND auth_status='ACTIVE'`,
      [connection.id, connection.poll_claim_id, connection.poll_version, connection.token_version,
        this.environment.values.PC_POLL_WAIT_SECONDS, pullSeconds, this.environment.selfServiceExternalAccountId,
        this.snapshotProblems.get(connection.id) ?? checkpointProblem,
        ownLineReal ? this.nextSnapshotAt.get(connection.id) ?? null : null]);
    } catch (failure) {
      const rejected = this.pollAccessRejected(failure, ownLine && snapshotPending);
      const refreshAccess = connection.provider === 'pingcode' && failure instanceof PcHttpFailure && failure.status === 401;
      const reason = this.pollFailureReason(failure, rejected);
      const snapshotProblem = this.snapshotProblems.get(connection.id);
      this.logPollFailure(connection.id, failure, reason, snapshotProblem !== undefined && !snapshotPending);
      const { rows: [current] } = await this.db.query<{ superseded: boolean }>(`SELECT (polling_paused_at IS NOT NULL
        OR poll_claim_id IS DISTINCT FROM $2 OR poll_version IS DISTINCT FROM $3) AS superseded
        FROM upstream_accounts WHERE id=$1`, [connection.id, connection.poll_claim_id, connection.poll_version]);
      if (current?.superseded) {
        await this.db.transaction(client => releaseSnapshotTasks(client, connection, 'PC_POLL_SUPERSEDED'));
      } else {
        await this.db.transaction(client => failSnapshotTasks(client, connection, reason,
          failure instanceof MockPcSnapshotFailure || failure instanceof PcHttpSnapshotFailure ? failure.snapshot : snapshotProgress));
      }
      // Message failures keep a completed snapshot deadline; failed snapshots retain their retry policy.
      await this.db.query(`UPDATE upstream_accounts SET poll_claim_id=NULL,poll_claim_deadline=NULL,
        next_poll_at=LEAST(CASE WHEN $7 THEN now() ELSE COALESCE(next_poll_at,now()+$5*interval '1 second') END,to_timestamp($9::double precision/1000)),
        auth_status=CASE WHEN $6 AND NOT $7 THEN 'REAUTH_REQUIRED' ELSE auth_status END,
        access_expires_at=CASE WHEN $7 THEN now() ELSE access_expires_at END,
        problem=CASE WHEN $7 THEN 'ACCESS_REFRESH_REQUIRED' WHEN $6 THEN 'PROVIDER_ACCESS_REJECTED' ELSE $8 END
        WHERE id=$1 AND poll_claim_id=$2 AND poll_version=$3 AND token_version=$4 AND auth_status='ACTIVE'`,
      [connection.id, connection.poll_claim_id, connection.poll_version, connection.token_version,
        // Rate limited: come back when PinClode allows (at least 30 s), not after the full idle interval.
        failure instanceof PcHttpFailure && failure.status === 429 ? Math.max(failure.retryAfterSeconds ?? 30, 30)
          : retrySnapshotSoon ? this.messageSeconds : this.environment.values.PC_POLL_IDLE_SECONDS,
        rejected, refreshAccess, snapshotPending ? reason : snapshotProblem ?? reason,
        !snapshotPending && ownLineReal ? this.nextSnapshotAt.get(connection.id) ?? null : null]);
    }
  }
  private pollAccessRejected(failure: unknown, _ownLineSnapshot: boolean) {
    // The HTTP client labels every 4xx as rejected, but only 401/403 say the account's access is gone. A 400/404/409
    // or a 429 rate limit on one request must not mark the whole connection for re-authorization (it used to, which
    // left the agent offline until they signed in again).
    if (failure instanceof PcHttpFailure && failure.status !== undefined) {
      return failure.status === 401 || failure.status === 403;
    }
    return (failure instanceof MockPcFailure || failure instanceof PcHttpFailure) && failure.outcome === 'REJECTED';
  }
  private pollFailureReason(failure: unknown, rejected: boolean) {
    const database = failure as { code?: string; constraint?: string };
    // A configured PC_NUMBER_REGION missing from regions makes every snapshot fail; name it so operators can act.
    const regionMissing = database?.code === '23503' && database.constraint === 'phone_numbers_region_id_fkey';
    return failure instanceof MockPcSnapshotFailure || failure instanceof PcHttpSnapshotFailure ? failure.reason
      : failure instanceof PcHttpFailure ? failure.reason : rejected ? 'PC_ACCESS_REJECTED'
        : regionMissing ? 'PC_REGION_NOT_CONFIGURED' : 'PC_SNAPSHOT_FAILED';
  }
  private logPollFailure(connectionId: string, failure: unknown, reason: string, shadowedBySnapshot = false) {
    if (!shadowedBySnapshot && reason !== 'PC_SNAPSHOT_FAILED' && reason !== 'PC_REGION_NOT_CONFIGURED') return;
    const detail = failure as { name?: string; message?: string; code?: string; constraint?: string; table?: string; column?: string };
    console.error('PC poll failed', JSON.stringify({ connection: connectionId, reason, name: detail?.name, message: detail?.message?.slice(0, 300),
      code: detail?.code, constraint: detail?.constraint, table: detail?.table, column: detail?.column }));
  }
  private async persistSnapshot(connection: ConnectionRow, tasks: SnapshotTask[], resources: PcResource[], progress: MockSnapshotProgress,
    realLinePool: boolean) {
    return this.db.transaction(async client => {
      if (!await this.liveClaim(client, connection)) return false;
      const { rows: before } = await client.query<ExistingSnapshotResource>(`SELECT n.id AS number_id,b.external_number_id,b.external_project_id
        FROM phone_numbers n LEFT JOIN provider_resource_bindings b ON b.number_id=n.id AND b.provider=$2
        WHERE n.upstream_account_id=$1`, [connection.id, connection.provider]);
      const seen: string[] = [];
      const conflictNumberIds: string[] = [];
      // Canonical lock order by phone_number prevents PostgreSQL 40P01 deadlocks when concurrent snapshots touch overlapping numbers.
      const sortedResources = [...resources].sort((a, b) => {
        const pa = a.phone_number ?? '';
        const pb = b.phone_number ?? '';
        if (pa !== pb) return pa < pb ? -1 : 1;
        return a.external_number_id < b.external_number_id ? -1 : a.external_number_id > b.external_number_id ? 1 : 0;
      });
      for (const source of sortedResources) {
        await client.query('SAVEPOINT pc_persist_resource');
        try {
          const numberId = await this.persistResource(client, connection, source);
          if (numberId !== null) seen.push(numberId);
          // OwnLine/Duplex shows each number's carrier SMS quota from PinClode's usage cache; never overwrite with an older reading.
          const smsQuota = 'sms_quota' in source ? source.sms_quota : null;
          if (numberId !== null && smsQuota && isLeaseFamily(this.environment.siteId)) {
            await saveSmsQuota(client, numberId, smsQuota);
          }
          await client.query('RELEASE SAVEPOINT pc_persist_resource');
        } catch (failure) {
          if (failure instanceof PcResourceAccountConflictError) {
            await client.query('ROLLBACK TO SAVEPOINT pc_persist_resource');
            await client.query('RELEASE SAVEPOINT pc_persist_resource');
            const autoRehomed = await this.tryAutoRehomeIdleDriftedNumber(client, connection, source, failure);
            if (autoRehomed) {
              await client.query('SAVEPOINT pc_persist_resource_rehomed');
              try {
                const numberId = await this.persistResource(client, connection, source);
                if (numberId !== null) seen.push(numberId);
                const smsQuota = 'sms_quota' in source ? source.sms_quota : null;
                if (numberId !== null && smsQuota && isLeaseFamily(this.environment.siteId)) {
                  await saveSmsQuota(client, numberId, smsQuota);
                }
                await client.query('RELEASE SAVEPOINT pc_persist_resource_rehomed');
                continue;
              } catch (retryFailure) {
                await client.query('ROLLBACK TO SAVEPOINT pc_persist_resource_rehomed');
                await client.query('RELEASE SAVEPOINT pc_persist_resource_rehomed');
                if (!(retryFailure instanceof PcResourceAccountConflictError)) throw retryFailure;
              }
            }
            conflictNumberIds.push(failure.numberId);
            console.warn('PC snapshot resource skipped due to cross-account conflict', JSON.stringify({
              connectionId: connection.id,
              code: failure.code,
              numberId: failure.numberId,
              existingConnectionId: failure.existingConnectionId,
              externalNumberId: failure.externalNumberId,
              phoneNumber: failure.phoneNumber,
            }));
            await client.query('SAVEPOINT pc_record_conflict');
            try {
              const details = JSON.stringify({
                code: failure.code,
                existingConnectionId: failure.existingConnectionId,
                conflictingConnectionId: connection.id,
                externalNumberId: failure.externalNumberId,
                phoneNumber: failure.phoneNumber,
              });
              // Record ACCOUNT_CONFLICT on the number's owning connection so DB connection/number consistency trigger is satisfied.
              await client.query(`INSERT INTO pc_connection_issues(connection_id,number_id,kind,details)
                VALUES($1,$2,'ACCOUNT_CONFLICT',$3::jsonb)
                ON CONFLICT(connection_id,number_id,kind) DO UPDATE SET last_seen_at=now(),resolved_at=NULL,details=EXCLUDED.details`,
              [failure.existingConnectionId, failure.numberId, details]);
              await client.query('RELEASE SAVEPOINT pc_record_conflict');
            } catch (issueErr) {
              await client.query('ROLLBACK TO SAVEPOINT pc_record_conflict');
              await client.query('RELEASE SAVEPOINT pc_record_conflict');
              const pgCode = (issueErr as { code?: string })?.code;
              if (pgCode !== '42703' && pgCode !== '23514' && pgCode !== '42P01' && pgCode !== 'P0001') throw issueErr;
            }
            continue;
          }
          await client.query('ROLLBACK TO SAVEPOINT pc_persist_resource');
          await client.query('RELEASE SAVEPOINT pc_persist_resource');
          throw failure;
        }
      }
      // Resolve stale ACCOUNT_CONFLICT issues reported by this connection that are no longer colliding.
      await client.query(`UPDATE pc_connection_issues SET resolved_at=now()
        WHERE kind='ACCOUNT_CONFLICT' AND resolved_at IS NULL
          AND (connection_id=$1 OR details->>'conflictingConnectionId'=$1::text)
          AND NOT(number_id=ANY($2::uuid[]))`,
      [connection.id, conflictNumberIds]);
      // Disappearance is applied only after the entire successful snapshot has committed its resources.
      await client.query(`UPDATE phone_numbers SET source_missing=true,resource_status='OFFLINE'
        WHERE upstream_account_id=$1 AND NOT(id=ANY($2::uuid[]))`, [connection.id, seen]);
      if (isLeaseFamily(this.environment.siteId)) {
        // Auto-delist vanished numbers so they never silently resume public sale without review if returned later.
        await client.query(`UPDATE ownline_number_listings SET listed=false,updated_at=now()
          WHERE listed AND number_id IN (SELECT id FROM phone_numbers WHERE upstream_account_id=$1 AND source_missing)`,
        [connection.id]);
      }
      await client.query(`UPDATE number_platforms SET is_available=false,synced_at=now()
        WHERE number_id IN (SELECT id FROM phone_numbers WHERE upstream_account_id=$1 AND source_missing)`, [connection.id]);
      await client.query(`INSERT INTO pc_connection_issues(connection_id,number_id,kind)
        SELECT $1,id,'SOURCE_MISSING' FROM phone_numbers WHERE upstream_account_id=$1 AND source_missing
        ON CONFLICT(connection_id,number_id,kind) DO UPDATE SET last_seen_at=now(),resolved_at=NULL`, [connection.id]);
      if (realLinePool) await this.localInventory.reconcile(client, connection.id);
      if (isLeaseFamily(this.environment.siteId)) {
        // Immediately refill OFFICIAL shop auto-list pool right after sync so new retail numbers go live within seconds.
        const isDuplex = this.environment.siteId === 'duplex';
        const retailConnection = !isDuplex || connection.connection_purpose === 'RETAIL_OFFICIAL';
        const { rows: [officialShop] } = retailConnection
          ? await client.query<{ id: string }>(
            `SELECT id FROM shops WHERE connection_id=$1 AND site_id=$2 AND kind='OFFICIAL' AND status='ACTIVE' LIMIT 1`,
            [connection.id, this.environment.siteId],
          )
          : { rows: [] as { id: string }[] };
        if (officialShop) {
          const pricing = await loadTermPricing(client, officialShop.id);
          if (pricing && pricing.poolSize !== null) {
            const { rows: [sellable] } = await client.query<{ count: number }>(
              `SELECT count(*)::int AS count FROM (${availableNumbersSql(isDuplex)}) available`, [officialShop.id]);
            await refillPool(client, pricing, sellable?.count ?? 0, isDuplex);
          }
        }
      }
      await completeSnapshotTasks(client, connection, tasks, resources, before, seen, progress);
      await client.query(`UPDATE upstream_accounts SET last_synced_at=now(),poll_claim_deadline=now()+interval '60 seconds'
        WHERE id=$1 AND poll_claim_id=$2 AND poll_version=$3`, [connection.id, connection.poll_claim_id, connection.poll_version]);
      return true;
    });
  }
  private async extendClaim(connection: ConnectionRow) {
    const changed = await this.db.query(`UPDATE upstream_accounts SET poll_claim_deadline=now()+interval '60 seconds'
      WHERE id=$1 AND poll_claim_id=$2 AND poll_version=$3 AND token_version=$4 AND auth_status='ACTIVE'
        AND status='ACTIVE' AND NOT historical_only AND poll_claim_deadline>now()`,
    [connection.id, connection.poll_claim_id, connection.poll_version, connection.token_version]);
    if (!changed.rowCount) throw new Error('PC_POLL_CLAIM_LOST');
  }
  private async routeMessage(connection: ConnectionRow, message: ProviderInbound, deferUnboundMock = false) {
    if (connection.provider === 'pingcode') await this.extendClaim(connection);
    const { rows: [binding] } = await this.db.query<{ number_id: string; external_project_id: string | null }>(`SELECT b.number_id,b.external_project_id
      FROM provider_resource_bindings b JOIN phone_numbers n ON n.id=b.number_id
      WHERE b.provider=$1 AND b.external_number_id=$2 AND n.upstream_account_id=$3`,
    [connection.provider, message.externalNumberId, connection.id]);
    if (!binding && connection.provider !== 'pingcode') {
      if (deferUnboundMock) return false;
      throw new Error('PC_MESSAGE_RESOURCE_UNCONFIRMED');
    }
    const apiErrorCode = (failure: unknown) => {
      const payload = failure instanceof ApiFailure ? failure.getResponse() : null;
      return typeof payload === 'object' && payload !== null && 'error' in payload
        && typeof payload.error === 'object' && payload.error !== null && 'code' in payload.error ? payload.error.code : null;
    };
    try {
      if (!binding) {
        const quarantined = await this.inbox.quarantineUnmappedInbound(connection.id, message);
        if (!['IMPORTED', 'IGNORED', 'QUARANTINED'].includes(quarantined.status)) throw new Error('PC_MESSAGE_NOT_DURABLY_ROUTED');
        return true;
      }
      const ingested = await this.inbox.ingestTrusted({ connectionId: connection.id, upstreamAccountId: connection.id,
        numberId: binding.number_id, ...(connection.agent_id ? { ownerAgentId: connection.agent_id } : {}),
        ...(binding.external_project_id ? { externalProjectId: binding.external_project_id } : {}) }, message);
      if (!['IMPORTED', 'UNMATCHED', 'IGNORED', 'FAILED', 'QUARANTINED'].includes(ingested.status)) throw new Error('PC_MESSAGE_NOT_DURABLY_ROUTED');
    } catch (failure) {
      const code = apiErrorCode(failure);
      if (connection.provider === 'pingcode' && code === 'WEBHOOK_TIME_INVALID') {
        try {
          const quarantined = await this.inbox.quarantineTimeSkewInbound(connection.id, message);
          if (!['IMPORTED', 'IGNORED', 'QUARANTINED'].includes(quarantined.status)) throw new Error('PC_MESSAGE_NOT_DURABLY_ROUTED');
        } catch (quarantineFailure) {
          const qCode = apiErrorCode(quarantineFailure);
          if (qCode !== 'PROVIDER_EVENT_CONFLICT' && qCode !== 'PROVIDER_MESSAGE_CONFLICT') throw quarantineFailure;
        }
        return true;
      }
      if (code !== 'PROVIDER_EVENT_CONFLICT' && code !== 'PROVIDER_MESSAGE_CONFLICT') throw failure;
    }
    return true;
  }
  /** Returns a checkpoint problem that the caller must persist after the poll finishes, or null. */
  private async pollRealMessages(connection: ConnectionRow): Promise<string | null> {
    const parsed = parseMessageCheckpoint(connection.message_checkpoint);
    if (parsed.corrupt) {
      await this.persistCheckpoint(connection, parsed.checkpoint, 'MESSAGE_CHECKPOINT_INVALID');
      return 'MESSAGE_CHECKPOINT_INVALID';
    }
    let checkpoint = parsed.checkpoint;
    const cursors = new Set<string>();
    if (checkpoint.scan) cursors.add(checkpoint.scan.cursor);
    let missingCreatedAt = 0;
    // OwnLine buyers only see messages inside their paid periods, so a newly connected agent account must not first
    // replay days of upstream history (which delays live codes behind thousands of old rows). The first scan starts at
    // the later of OWNLINE_DELIVERY_SINCE and ten minutes before the connection was created. LinePool is unchanged.
    let initialFloor: string | null = null;
    if (isLeaseFamily(this.environment.siteId) && !checkpoint.scan && !checkpoint.completedThrough) {
      const since = this.environment.values.OWNLINE_DELIVERY_SINCE ? Date.parse(this.environment.values.OWNLINE_DELIVERY_SINCE) : 0;
      const connected = connection.created_at ? connection.created_at.getTime() - 10 * 60_000 : Date.now() - 10 * 60_000;
      initialFloor = new Date(Math.max(Number.isFinite(since) ? since : 0, connected)).toISOString();
    }
    for (let page = 0; page < 10 && !this.stopping; page++) {
      await this.extendClaim(connection);
      // Freeze the lower bound for the entire descending scan. The next scan starts at its head,
      // with a one-millisecond overlap so strict createdAfter filtering cannot drop timestamp ties.
      const createdAfter = checkpoint.scan?.createdAfter ?? (checkpoint.completedThrough
        ? new Date(Date.parse(checkpoint.completedThrough) - 1).toISOString() : initialFloor);
      const result = await this.http.messages(connection.access_token!, {
        ...(checkpoint.scan ? { cursor: checkpoint.scan.cursor } : {}), ...(createdAfter ? { createdAfter } : {}) });
      // A message without upstreamCreatedAt is still routed; the helper only keeps it out of the next time boundary.
      for (const message of result.messages) await this.routeMessage(connection, message);
      const advanced = advanceMessageCheckpoint(checkpoint, result.messages, result.page, cursors, createdAfter);
      missingCreatedAt += advanced.missingCreatedAt;
      if (advanced.repeatedCursor) {
        await this.persistCheckpoint(connection, { ...checkpoint, scan: null }, 'MESSAGE_CURSOR_RESET');
        return 'MESSAGE_CURSOR_RESET';
      }
      await this.persistCheckpoint(connection, advanced.checkpoint, null);
      checkpoint = advanced.checkpoint;
      if (!checkpoint.scan) break;
      cursors.add(checkpoint.scan.cursor);
    }
    if (missingCreatedAt) {
      await this.db.query(`UPDATE upstream_accounts SET problem='MESSAGE_CREATED_AT_MISSING'
        WHERE id=$1 AND poll_claim_id=$2 AND poll_version=$3 AND token_version=$4`,
      [connection.id, connection.poll_claim_id, connection.poll_version, connection.token_version]);
      console.warn('PC messages without upstreamCreatedAt were routed outside the checkpoint boundary',
        { connectionId: connection.id, missing: missingCreatedAt });
      return 'MESSAGE_CREATED_AT_MISSING';
    }
    return null;
  }
  private async persistCheckpoint(connection: ConnectionRow, checkpoint: PcMessageCheckpoint, problem: string | null) {
    const saved = await this.db.query(`UPDATE upstream_accounts SET message_checkpoint=$5::jsonb,
      problem=COALESCE($6::text,problem),
      next_poll_at=CASE WHEN $6::text IS NULL THEN next_poll_at ELSE now() END,
      poll_claim_deadline=now()+interval '60 seconds'
      WHERE id=$1 AND poll_claim_id=$2 AND poll_version=$3 AND token_version=$4 AND auth_status='ACTIVE' AND poll_claim_deadline>now()`,
    [connection.id, connection.poll_claim_id, connection.poll_version, connection.token_version, JSON.stringify(checkpoint), problem]);
    if (!saved.rowCount) throw new Error('PC_POLL_CLAIM_LOST');
  }
  /**
   * Automatically re-homes an idle NoonPing number that drifted between PinClode accounts,
   * ONLY when the previous connection already observed it missing (`source_missing = true`)
   * and there is zero active/held lease, open lease period, checkout lock, manual hold, or active entitlement.
   */
  private async tryAutoRehomeIdleDriftedNumber(
    client: PoolClient,
    account: ConnectionRow,
    source: PcResource,
    failure: PcResourceAccountConflictError,
  ): Promise<boolean> {
    if (account.storefront_id !== 'duplex' || account.owner_kind !== 'AGENT') return false;
    if (account.connection_purpose === 'USIMBOX_HOSTING') return false;
    if (source.external_project_id !== null || !source.phone_number) return false;

    const { rows: [num] } = await client.query<{
      id: string;
      phone_number: string;
      region_id: string;
      upstream_account_id: string;
      source_missing: boolean;
      manual_hold: boolean;
      storefront_id: string;
      provider: string;
      purpose: string | null;
    }>(
      `SELECT n.id, n.phone_number, n.region_id, n.upstream_account_id, n.source_missing, n.manual_hold,
              a.storefront_id, a.provider, a.connection_purpose AS purpose
         FROM phone_numbers n
         JOIN upstream_accounts a ON a.id = n.upstream_account_id
        WHERE n.id = $1
          FOR UPDATE OF n`,
      [failure.numberId],
    );
    if (!num) return false;
    if (num.upstream_account_id === account.id) return false;
    if (num.storefront_id !== 'duplex' || num.provider !== account.provider) return false;
    if (num.purpose === 'USIMBOX_HOSTING' || (account.connection_purpose ?? null) !== (num.purpose ?? null)) return false;
    const { rowCount: hostingClaim } = await client.query(
      `SELECT 1 FROM duplex_usimbox_hosting_claims WHERE connection_id IN ($1,$2) LIMIT 1`,
      [num.upstream_account_id, account.id]);
    if (hostingClaim) return false;
    if (num.phone_number !== source.phone_number || num.region_id !== source.region_id) return false;
    if (!num.source_missing || num.manual_hold) return false;

    const { rows: [blockers] } = await client.query<{ blocked: boolean }>(
      `SELECT (
         EXISTS(SELECT 1 FROM ownline_leases WHERE number_id = $1 AND status IN ('ACTIVE', 'HELD'))
         OR EXISTS(SELECT 1 FROM ownline_lease_periods WHERE number_id = $1 AND ends_at > clock_timestamp())
         OR EXISTS(SELECT 1 FROM ownline_number_locks WHERE number_id = $1 AND expires_at > clock_timestamp())
         OR EXISTS(SELECT 1 FROM duplex_number_entitlements WHERE number_id = $1 AND expires_at > clock_timestamp())
       ) AS blocked`,
      [num.id],
    );
    if (blockers?.blocked) return false;

    const { rows: [targetShop] } = await client.query<{ id: string }>(
      `SELECT id FROM shops WHERE connection_id = $1 AND site_id = $2 AND status = 'ACTIVE' LIMIT 1`,
      [account.id, account.storefront_id],
    );

    await client.query('SAVEPOINT pc_auto_rehome');
    try {
      await client.query(
        `UPDATE pc_connection_issues SET resolved_at = now()
          WHERE number_id = $1 AND kind IN ('ACCOUNT_CONFLICT', 'SOURCE_MISSING') AND resolved_at IS NULL`,
        [num.id],
      );
      await client.query(`SELECT set_config('ownline.admin_number_rehome', 'on', true)`);
      await client.query(
        `UPDATE phone_numbers SET upstream_account_id = $2, source_missing = false WHERE id = $1`,
        [num.id, account.id],
      );
      await client.query(
        `UPDATE provider_resource_bindings SET external_number_id = $3
          WHERE provider = $1 AND number_id = $2 AND external_number_id IS DISTINCT FROM $3`,
        [account.provider, num.id, source.external_number_id],
      );
      if (targetShop) {
        await client.query(
          `UPDATE ownline_number_listings SET shop_id = $2, listed = false, updated_at = now() WHERE number_id = $1`,
          [num.id, targetShop.id],
        );
      } else {
        await client.query(`DELETE FROM ownline_number_listings WHERE number_id = $1`, [num.id]);
      }
      await client.query(`SELECT set_config('ownline.admin_number_rehome', '', true)`);
      await client.query('RELEASE SAVEPOINT pc_auto_rehome');
      console.info('PC snapshot auto-rehomed idle drifted number', JSON.stringify({
        numberId: num.id,
        phoneNumber: num.phone_number,
        fromConnectionId: num.upstream_account_id,
        toConnectionId: account.id,
        externalNumberId: source.external_number_id,
      }));
      return true;
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT pc_auto_rehome');
      await client.query('RELEASE SAVEPOINT pc_auto_rehome');
      await client.query(`SELECT set_config('ownline.admin_number_rehome', '', true)`);
      console.warn('PC snapshot auto-rehome skipped due to DB guard', JSON.stringify({
        numberId: num.id,
        phoneNumber: num.phone_number,
        toConnectionId: account.id,
        code: (error as { code?: string })?.code,
        message: (error as { message?: string })?.message?.slice(0, 200),
      }));
      return false;
    }
  }

  private async persistResource(client: PoolClient, account: ConnectionRow, source: PcResource) {
    if (source.resource_expires_at !== null && !Number.isFinite(source.resource_expires_at.getTime())) throw new Error('PC_RESOURCE_EXPIRY_UNCONFIRMED');
    if (this.environment.siteId === 'linepool' && account.provider === 'pingcode-mock') {
      if (!source.external_project_id || !source.platform_id) throw new Error('PC_PLATFORM_PROJECT_UNCONFIRMED');
      await client.query(`INSERT INTO provider_projects(provider,external_project_id,platform_id,project_name,upstream_account_id)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(provider,external_project_id) DO NOTHING`,
      [account.provider, source.external_project_id, source.platform_id, `Mock ${source.platform_id}`, account.id]);
      const project = await client.query(`SELECT external_project_id FROM provider_projects WHERE provider=$1 AND external_project_id=$2
        AND platform_id=$3 AND upstream_account_id=$4`, [account.provider, source.external_project_id, source.platform_id, account.id]);
      if (!project.rowCount) throw new Error('PC_PROJECT_ACCOUNT_CONFLICT');
    } else if (source.external_project_id !== null || source.platform_id !== null) throw new Error('PC_WHOLE_PROJECT_INVALID');
    const { rows: [bound] } = await client.query<{ number_id: string; upstream_account_id: string; phone_number: string; region_id: string;
      external_project_id: string | null }>(`SELECT b.number_id,b.external_project_id,n.upstream_account_id,n.phone_number,n.region_id
      FROM provider_resource_bindings b JOIN phone_numbers n ON n.id=b.number_id WHERE b.provider=$1 AND b.external_number_id=$2 FOR UPDATE OF n`,
    [account.provider, source.external_number_id]);
    let numberId = bound?.number_id;
    if (bound && (bound.upstream_account_id !== account.id || (source.phone_number !== null && bound.phone_number !== source.phone_number)
      || bound.region_id !== source.region_id || bound.external_project_id !== source.external_project_id)) {
      throw new PcResourceAccountConflictError('PC_RESOURCE_ACCOUNT_CONFLICT', bound.number_id, bound.upstream_account_id, source.external_number_id, source.phone_number ?? bound.phone_number);
    }
    const available = source.phone_number !== null && source.source_available && (source.resource_expires_at === null || source.resource_expires_at.getTime() > Date.now());
    if (!numberId) {
      // Inactive upstream records can omit a phone; retain existing bindings without inventing a new number.
      if (source.phone_number === null) return null;
      const { rows: [created] } = await client.query<{ id: string; upstream_account_id: string; region_id: string }>(`INSERT INTO phone_numbers
        (upstream_account_id,region_id,phone_number,resource_status,resource_expires_at,pc_capabilities,capability)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(phone_number) DO NOTHING RETURNING id,upstream_account_id,region_id`,
      [account.id, source.region_id, source.phone_number, available ? 'ONLINE' : 'OFFLINE', source.resource_expires_at,
        source.capabilities, source.capabilities.includes('SEND_SMS') ? 'SEND_RECEIVE' : 'RECEIVE']);
      const existing = created ?? (await client.query<{ id: string; upstream_account_id: string; region_id: string }>(
        'SELECT id,upstream_account_id,region_id FROM phone_numbers WHERE phone_number=$1 FOR UPDATE', [source.phone_number])).rows[0];
      if (!existing || existing.upstream_account_id !== account.id || existing.region_id !== source.region_id) {
        if (existing) {
          throw new PcResourceAccountConflictError('PC_PHONE_ACCOUNT_CONFLICT', existing.id, existing.upstream_account_id, source.external_number_id, source.phone_number);
        }
        throw new Error('PC_PHONE_ACCOUNT_CONFLICT');
      }
      numberId = existing.id;
      await client.query(`INSERT INTO provider_resource_bindings(provider,external_number_id,number_id,external_project_id)
        VALUES($1,$2,$3,$4)`, [account.provider, source.external_number_id, numberId, source.external_project_id]);
    }
    // Most snapshots change nothing; skip the write (and its row version / WAL) unless a synced field differs.
    const mmsSupported = 'mms_supported' in source && typeof source.mms_supported === 'boolean' ? source.mms_supported : null;
    const voiceSupported = 'voice_supported' in source && typeof source.voice_supported === 'boolean' ? source.voice_supported : null;
    if (account.storefront_id === 'duplex') {
      await client.query(`UPDATE phone_numbers SET source_missing=false,resource_status=$2,resource_expires_at=$3,pc_capabilities=$4,
        capability=$5,pc_mms_supported=COALESCE($7, pc_mms_supported),pc_voice_supported=COALESCE($8, pc_voice_supported)
        WHERE id=$1 AND upstream_account_id=$6
          AND (source_missing OR resource_status IS DISTINCT FROM $2 OR resource_expires_at IS DISTINCT FROM $3
            OR pc_capabilities IS DISTINCT FROM $4::text[] OR capability IS DISTINCT FROM $5
            OR ($7::boolean IS NOT NULL AND pc_mms_supported IS DISTINCT FROM $7::boolean)
            OR ($8::boolean IS NOT NULL AND pc_voice_supported IS DISTINCT FROM $8::boolean))`, [numberId, available ? 'ONLINE' : 'OFFLINE', source.resource_expires_at,
        source.capabilities, source.capabilities.includes('SEND_SMS') ? 'SEND_RECEIVE' : 'RECEIVE', account.id, mmsSupported, voiceSupported]);
      // Keep active B2B TEAM_ASSIGN leases aligned with the number's live upstream PinClode capabilities (no per-number NoonPing tier paywall).
      await client.query(`UPDATE ownline_leases l
        SET capability_tier = CASE
            WHEN n.pc_mms_supported IS FALSE THEN 'SEND'
            WHEN n.pc_voice_supported IS FALSE THEN 'MMS_VOICE'
            ELSE 'VOICE'
          END,
          updated_at = now()
        FROM phone_numbers n
        WHERE l.number_id = n.id
          AND l.number_id = $1
          AND l.lease_source = 'TEAM_ASSIGN'
          AND l.assigned_by_agent_id IS NOT NULL
          AND l.hosting_claim_id IS NULL
          AND l.status IN ('ACTIVE', 'HELD')
          AND l.capability_tier IS DISTINCT FROM (CASE
            WHEN n.pc_mms_supported IS FALSE THEN 'SEND'
            WHEN n.pc_voice_supported IS FALSE THEN 'MMS_VOICE'
            ELSE 'VOICE'
          END)`, [numberId]);
    } else {
      await client.query(`UPDATE phone_numbers SET source_missing=false,resource_status=$2,resource_expires_at=$3,pc_capabilities=$4,
        capability=$5 WHERE id=$1 AND upstream_account_id=$6
          AND (source_missing OR resource_status IS DISTINCT FROM $2 OR resource_expires_at IS DISTINCT FROM $3
            OR pc_capabilities IS DISTINCT FROM $4::text[] OR capability IS DISTINCT FROM $5)`, [numberId, available ? 'ONLINE' : 'OFFLINE', source.resource_expires_at,
        source.capabilities, source.capabilities.includes('SEND_SMS') ? 'SEND_RECEIVE' : 'RECEIVE', account.id]);
    }
    if (source.platform_id && source.external_project_id) {
      await client.query(`INSERT INTO number_platforms(number_id,platform_id,provider,external_project_id,is_available)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(number_id,platform_id) DO UPDATE SET is_available=EXCLUDED.is_available,synced_at=now()`,
      [numberId, source.platform_id, account.provider, source.external_project_id, available]);
    }
    await client.query(`UPDATE pc_connection_issues SET resolved_at=now() WHERE connection_id=$1 AND number_id=$2 AND resolved_at IS NULL`, [account.id, numberId]);
    if (!available) {
      await client.query(`INSERT INTO pc_connection_issues(connection_id,number_id,kind) VALUES($1,$2,$3)
        ON CONFLICT(connection_id,number_id,kind) DO UPDATE SET last_seen_at=now(),resolved_at=NULL`,
      [account.id, numberId, source.resource_expires_at !== null && source.resource_expires_at.getTime() <= Date.now() ? 'RESOURCE_EXPIRED' : 'SOURCE_UNAVAILABLE']);
    }
    return numberId;
  }
}
