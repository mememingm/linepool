import {
  Body, Controller, Get, Injectable, Param, Post, Req, UseGuards,
  type OnApplicationBootstrap, type OnModuleDestroy,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  duplexBatchJobCreateInputSchema,
  type DuplexBatchJob,
  type DuplexBatchJobCreateInput,
  type DuplexBatchJobKind,
  type DuplexBatchJobs,
  type DuplexBatchJobStatus,
  type DuplexMessageKind,
  type DuplexMmsMediaType,
} from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { safeErrorDetails } from '../error-summary.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { includesCapability } from './capabilities.js';
import { DuplexOutboundService } from './outbound.js';

type JobRow = {
  id: string;
  user_id: string;
  lease_id: string;
  kind: DuplexBatchJobKind;
  title: string;
  status: DuplexBatchJobStatus;
  interval_sec: number;
  total_count: number;
  sent_count: number;
  failed_count: number;
  skipped_count: number;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
};

type JobItemRow = {
  id: string;
  job_id: string;
  seq: number;
  recipient: string;
  content: string;
  message_kind: DuplexMessageKind;
  media_type: DuplexMmsMediaType | null;
  media_urls: string[] | null;
};

const FATAL_PAUSE_CODES = new Set([
  'LEASE_NOT_ACTIVE',
  'NUMBER_UPSTREAM_UNAVAILABLE',
  'CAPABILITY_REQUIRED',
  'SEND_DISABLED',
  'ACCOUNT_RESTRICTED',
  'SELF_SERVICE_ACCOUNT_REQUIRED',
  'TEAM_SUSPENDED',
  'MEMBER_DISABLED',
  'HOSTING_NOT_ACTIVE',
  'NATIVE_DATA_PLAN_REQUIRED_FOR_MMS',
  'NATIVE_PLAN_MMS_UNSUPPORTED',
  'NATIVE_CAPABILITY_UNKNOWN',
  'UPSTREAM_SLOT_MMS_UNSUPPORTED',
  'HOSTING_MMS_UNAVAILABLE',
]);

function failureCode(error: unknown): string {
  if (error instanceof ApiFailure) {
    const body = error.getResponse();
    if (body && typeof body === 'object' && 'error' in body) {
      const inner = (body as { error?: { code?: unknown } }).error;
      if (typeof inner?.code === 'string') return inner.code;
    }
  }
  return 'DISPATCH_FAILED';
}

function jobView(row: JobRow): DuplexBatchJob {
  const done = row.sent_count + row.failed_count + row.skipped_count;
  return {
    id: row.id,
    leaseId: row.lease_id,
    kind: row.kind,
    title: row.title,
    status: row.status,
    intervalSec: row.interval_sec,
    totalCount: row.total_count,
    sentCount: row.sent_count,
    failedCount: row.failed_count,
    skippedCount: row.skipped_count,
    pendingCount: row.status === 'CANCELLED' ? 0 : Math.max(0, row.total_count - done),
    lastError: row.last_error,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
  };
}

@Injectable()
export class DuplexBatchJobService {
  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    private readonly outbound: DuplexOutboundService,
  ) {}

  private requireSite() {
    if (this.environment.siteId !== 'duplex') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  async create(userId: string, leaseId: string, input: DuplexBatchJobCreateInput): Promise<DuplexBatchJob> {
    this.requireSite();
    const hasMms = input.items.some(it => it.messageKind === 'MMS' || (it.mediaUrls && it.mediaUrls.length > 0));
    const hasAudio = input.items.some(it => it.mediaType === 'audio');
    const requiredCap = hasMms ? (hasAudio ? 'MMS_VOICE' : 'MMS') : 'SEND';

    return this.db.transaction(async client => {
      const { rows: [user] } = await client.query<{ auth_kind: string; account_status: string }>(
        'SELECT auth_kind,account_status FROM users WHERE id=$1', [userId]);
      if (!user || user.auth_kind !== 'LOCAL') {
        throw new ApiFailure(403, 'SELF_SERVICE_ACCOUNT_REQUIRED', 'An active local account is required');
      }
      if (user.account_status !== 'ACTIVE') {
        throw new ApiFailure(403, 'ACCOUNT_RESTRICTED', 'Account is not active');
      }
      const { rows: [lease] } = await client.query<{
        id: string; phone_number: string; capability_tier: string; lease_source: string;
        is_hosted_claim: boolean;
        active: boolean; source_missing: boolean; resource_status: string;
        team_suspended: boolean; member_disabled: boolean;
        pc_mms_supported: boolean | null;
        hosting_active: boolean;
        hosting_mms_purchased: boolean;
        hosting_mms_status: string | null;
        hosting_mms_reason: string | null;
        hosting_snapshot_stale: boolean;
        hosting_mms_active: boolean;
      }>(
        `SELECT l.id,n.phone_number,l.capability_tier,l.lease_source,
           (l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AS is_hosted_claim,
           (l.status='ACTIVE' AND l.expires_at>now()) AS active,
           n.source_missing,n.resource_status,n.pc_mms_supported,
           (l.lease_source='TEAM_ASSIGN' AND (
             (l.assigned_by_agent_id IS NOT NULL AND COALESCE(ts.enabled,true)=false)
             OR (l.official_team_id IS NOT NULL AND COALESCE(ot.status,'SUSPENDED')<>'ACTIVE')
           )) AS team_suspended,
           (l.lease_source='TEAM_ASSIGN' AND (
             (l.assigned_by_agent_id IS NOT NULL AND COALESCE(tm.member_status,'DISABLED')<>'ACTIVE')
             OR (l.official_team_id IS NOT NULL AND COALESCE(otm.member_status,'DISABLED')<>'ACTIVE')
           )) AS member_disabled,
           ((l.lease_source<>'USIMBOX_HOSTING' AND l.hosting_claim_id IS NULL) OR (
             h.id IS NOT NULL AND h.status='DELIVERED'
             AND ((l.lease_source='USIMBOX_HOSTING' AND h.user_id=l.user_id AND h.team_id IS NULL)
               OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.team_id=l.official_team_id))
             AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
           )) AS hosting_active,
           COALESCE(h.mms_purchased AND COALESCE(h.mms_paid_until, h.paid_until) > now(), false) AS hosting_mms_purchased,
           h.native_mms_status AS hosting_mms_status,
           h.native_mms_reason AS hosting_mms_reason,
           ((l.lease_source='USIMBOX_HOSTING' OR l.hosting_claim_id IS NOT NULL) AND h.id IS NOT NULL AND h.native_valid_until IS NOT NULL AND h.native_valid_until<=now()) AS hosting_snapshot_stale,
           ((l.lease_source<>'USIMBOX_HOSTING' AND l.hosting_claim_id IS NULL) OR (
             h.id IS NOT NULL AND h.status='DELIVERED'
             AND ((l.lease_source='USIMBOX_HOSTING' AND h.user_id=l.user_id AND h.team_id IS NULL)
               OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.team_id=l.official_team_id))
             AND h.native_line_status='active' AND h.native_expires_at>now() AND h.paid_until>now()
             AND h.mms_purchased AND COALESCE(h.mms_paid_until, h.paid_until)>now()
             AND h.native_mms_status='SUPPORTED' AND n.pc_mms_supported=true
             AND (h.native_valid_until IS NULL OR h.native_valid_until>now())
           )) AS hosting_mms_active
         FROM ownline_leases l
         JOIN phone_numbers n ON n.id=l.number_id
         LEFT JOIN duplex_team_settings ts ON ts.agent_id=l.assigned_by_agent_id
         LEFT JOIN duplex_team_members tm ON tm.user_id=l.user_id AND tm.agent_id=l.assigned_by_agent_id
         LEFT JOIN duplex_official_teams ot ON ot.id=l.official_team_id
         LEFT JOIN duplex_official_team_members otm ON otm.user_id=l.user_id AND otm.team_id=l.official_team_id
         LEFT JOIN duplex_usimbox_hosting_claims h ON (l.lease_source='USIMBOX_HOSTING' AND h.lease_id=l.id) OR (l.lease_source='TEAM_ASSIGN' AND l.hosting_claim_id IS NOT NULL AND h.id=l.hosting_claim_id)
         WHERE l.id=$1 AND l.user_id=$2 FOR UPDATE OF l`,
        [leaseId, userId],
      );
      if (!lease) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
      if (lease.team_suspended) throw new ApiFailure(403, 'TEAM_SUSPENDED', 'Your team workspace is currently suspended');
      if (lease.member_disabled) throw new ApiFailure(403, 'MEMBER_DISABLED', 'Your team member access is not active');
      if (!lease.active) throw new ApiFailure(409, 'LEASE_NOT_ACTIVE', 'This number is not in a paid period');
      if (lease.is_hosted_claim && !lease.hosting_active) {
        throw new ApiFailure(409, 'HOSTING_NOT_ACTIVE', 'This hosted line is currently inactive or its USIMBox native plan has expired');
      }
      if (lease.source_missing || lease.resource_status !== 'ONLINE') {
        throw new ApiFailure(409, 'NUMBER_UPSTREAM_UNAVAILABLE', 'This number is currently offline or unavailable');
      }
      if (lease.is_hosted_claim) {
        if (hasMms) {
          if (!lease.hosting_mms_purchased) {
            throw new ApiFailure(403, 'CAPABILITY_REQUIRED', 'Hosted line does not include the MMS add-on');
          }
          if (lease.pc_mms_supported !== true) {
            throw new ApiFailure(409, 'UPSTREAM_SLOT_MMS_UNSUPPORTED', 'This cloud hosting slot does not support MMS');
          }
          if (lease.hosting_snapshot_stale || lease.hosting_mms_status === 'UNKNOWN') {
            throw new ApiFailure(409, 'NATIVE_CAPABILITY_UNKNOWN', 'Unable to verify native MMS eligibility right now; please refresh status');
          }
          if (lease.hosting_mms_status !== 'SUPPORTED') {
            if (lease.hosting_mms_reason === 'US_DATA_EXHAUSTED') {
              throw new ApiFailure(409, 'NATIVE_DATA_PLAN_REQUIRED_FOR_MMS', 'US local data is exhausted; renew your US data plan on USIMBox to resume MMS');
            }
            throw new ApiFailure(409, 'NATIVE_PLAN_MMS_UNSUPPORTED', 'Current USIMBox native plan does not support MMS');
          }
          if (!lease.hosting_mms_active) {
            throw new ApiFailure(409, 'HOSTING_MMS_UNAVAILABLE', 'Hosted MMS is currently unavailable');
          }
        }
      } else if (!includesCapability(lease.capability_tier, requiredCap)) {
        throw new ApiFailure(403, 'CAPABILITY_REQUIRED', 'This number plan does not support this batch send type');
      }
      if (!await this.outbound.sendEnabled(client)) {
        throw new ApiFailure(503, 'SEND_DISABLED', 'Sending is temporarily unavailable');
      }

      // Limit concurrent active/paused jobs per lease (serialized by FOR UPDATE OF l) to prevent runaway queues.
      const { rows: [activeCount] } = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM duplex_batch_jobs
         WHERE user_id=$1 AND lease_id=$2 AND status IN ('RUNNING','PAUSED')`,
        [userId, leaseId],
      );
      if ((activeCount?.count ?? 0) >= 2) {
        throw new ApiFailure(409, 'BATCH_JOB_LIMIT', 'At most 2 active/paused batch jobs per line');
      }

      // Deduplicate self-send targets gracefully.
      const cleanItems = input.items.filter(it => it.to !== lease.phone_number);
      if (!cleanItems.length) {
        throw new ApiFailure(400, 'VALIDATION_ERROR', 'No valid external recipients in batch');
      }

      const defaultTitle = input.kind === 'BULK_REPLY'
        ? `AI 群回复 (${cleanItems.length})`
        : `批量触达 (${cleanItems.length})`;
      const title = (input.title?.trim() || defaultTitle).slice(0, 120);

      const { rows: [job] } = await client.query<JobRow>(
        `INSERT INTO duplex_batch_jobs(user_id,lease_id,kind,title,status,interval_sec,total_count,next_dispatch_at)
         VALUES($1,$2,$3,$4,'RUNNING',$5,$6,now()) RETURNING *`,
        [userId, leaseId, input.kind, title, input.intervalSec, cleanItems.length],
      );

      const seqs = cleanItems.map((_, i) => i);
      const recipients = cleanItems.map(it => it.to);
      const contents = cleanItems.map(it => it.content);
      const kinds = cleanItems.map(it => (it.messageKind === 'MMS' || (it.mediaUrls && it.mediaUrls.length > 0)) ? 'MMS' : 'SMS');
      const mediaTypes = cleanItems.map(it => (it.messageKind === 'MMS' || (it.mediaUrls && it.mediaUrls.length > 0)) ? (it.mediaType ?? 'image_text') : null);
      const mediaUrls = cleanItems.map(it => JSON.stringify(it.mediaUrls ?? []));

      await client.query(
        `INSERT INTO duplex_batch_job_items(job_id,seq,recipient,content,message_kind,media_type,media_urls)
         SELECT $1,t.seq,t.recipient,t.content,t.message_kind,t.media_type,t.media_urls::jsonb
         FROM unnest($2::int[],$3::text[],$4::text[],$5::text[],$6::text[],$7::text[])
           AS t(seq,recipient,content,message_kind,media_type,media_urls)`,
        [job!.id, seqs, recipients, contents, kinds, mediaTypes, mediaUrls],
      );

      return jobView(job!);
    });
  }

  async list(userId: string, leaseId: string): Promise<DuplexBatchJobs> {
    this.requireSite();
    const { rows } = await this.db.query<JobRow>(
      `SELECT * FROM duplex_batch_jobs
       WHERE user_id=$1 AND lease_id=$2
       ORDER BY (status IN ('RUNNING','PAUSED')) DESC, created_at DESC
       LIMIT 20`,
      [userId, leaseId],
    );
    return { items: rows.map(jobView) };
  }

  async pause(userId: string, leaseId: string, jobId: string): Promise<DuplexBatchJob> {
    this.requireSite();
    const { rows: [row] } = await this.db.query<JobRow>(
      `UPDATE duplex_batch_jobs SET status='PAUSED',updated_at=now()
       WHERE id=$1 AND user_id=$2 AND lease_id=$3 AND status='RUNNING' RETURNING *`,
      [jobId, userId, leaseId],
    );
    if (!row) {
      const { rows: [existing] } = await this.db.query<JobRow>(
        'SELECT * FROM duplex_batch_jobs WHERE id=$1 AND user_id=$2 AND lease_id=$3',
        [jobId, userId, leaseId],
      );
      if (!existing) throw new ApiFailure(404, 'BATCH_JOB_NOT_FOUND', 'Batch job not found');
      return jobView(existing);
    }
    return jobView(row);
  }

  async resume(userId: string, leaseId: string, jobId: string): Promise<DuplexBatchJob> {
    this.requireSite();
    const { rows: [row] } = await this.db.query<JobRow>(
      `UPDATE duplex_batch_jobs SET status='RUNNING',last_error=NULL,next_dispatch_at=now(),updated_at=now()
       WHERE id=$1 AND user_id=$2 AND lease_id=$3 AND status='PAUSED' RETURNING *`,
      [jobId, userId, leaseId],
    );
    if (!row) {
      const { rows: [existing] } = await this.db.query<JobRow>(
        'SELECT * FROM duplex_batch_jobs WHERE id=$1 AND user_id=$2 AND lease_id=$3',
        [jobId, userId, leaseId],
      );
      if (!existing) throw new ApiFailure(404, 'BATCH_JOB_NOT_FOUND', 'Batch job not found');
      return jobView(existing);
    }
    return jobView(row);
  }

  async cancel(userId: string, leaseId: string, jobId: string): Promise<DuplexBatchJob> {
    this.requireSite();
    return this.db.transaction(async client => {
      const { rows: [row] } = await client.query<JobRow>(
        `UPDATE duplex_batch_jobs SET status='CANCELLED',completed_at=COALESCE(completed_at,now()),updated_at=now()
         WHERE id=$1 AND user_id=$2 AND lease_id=$3 AND status IN ('RUNNING','PAUSED') RETURNING *`,
        [jobId, userId, leaseId],
      );
      if (!row) {
        const { rows: [existing] } = await client.query<JobRow>(
          'SELECT * FROM duplex_batch_jobs WHERE id=$1 AND user_id=$2 AND lease_id=$3',
          [jobId, userId, leaseId],
        );
        if (!existing) throw new ApiFailure(404, 'BATCH_JOB_NOT_FOUND', 'Batch job not found');
        return jobView(existing);
      }
      await client.query(
        `UPDATE duplex_batch_job_items SET status='CANCELLED',updated_at=now()
         WHERE job_id=$1 AND status='QUEUED'`,
        [jobId],
      );
      return jobView(row);
    });
  }
}

/**
 * Background worker running inside `duplex-worker`: dispatches due items from RUNNING batch jobs
 * at carrier-safe pacing (default 3s per message) via DuplexOutboundService.send(), so buyers can
 * lock or close the app while hundreds of messages send reliably.
 */
@Injectable()
export class DuplexBatchJobWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly db: Database,
    private readonly environment: Environment,
    private readonly outbound: DuplexOutboundService,
  ) {}

  onApplicationBootstrap() {
    if (this.environment.siteId !== 'duplex' || !this.environment.isWorker) return;
    const tick = () => {
      if (this.running) return;
      this.running = this.sweep()
        .catch(error => console.error('Duplex batch job sweep failed', safeErrorDetails(error)))
        .finally(() => { this.running = undefined; });
    };
    this.timer = setInterval(tick, 1000);
    this.timer.unref();
    tick();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  async sweep() {
    let jobs: JobRow[];
    try {
      // Pick at most one due RUNNING job per lease per tick so stacked jobs cannot multiply per-lease send rate.
      const res = await this.db.query<JobRow>(
        `SELECT * FROM (
           SELECT DISTINCT ON (lease_id) *
             FROM duplex_batch_jobs
            WHERE status='RUNNING' AND next_dispatch_at<=now()
            ORDER BY lease_id, next_dispatch_at ASC, id ASC
         ) due
         ORDER BY next_dispatch_at ASC, id ASC
         LIMIT 10`,
      );
      jobs = res.rows;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === '42P01') return; // Migration 092 not yet applied.
      throw error;
    }

    for (const job of jobs) {
      try {
        await this.dispatchOne(job);
      } catch (error) {
        console.error('Duplex batch job dispatch error', { jobId: job.id, ...safeErrorDetails(error) });
      }
    }
  }

  private async dispatchOne(job: JobRow) {
    const paceSec = Math.max(3, job.interval_sec);
    // Atomically lock job + next QUEUED item, enforce the 20/min per-lease throttle, and advance next_dispatch_at
    // before leaving the transaction so concurrent cancels/pauses/workers cannot dispatch a cancelled or duplicate item.
    const claimed = await this.db.transaction(async client => {
      const { rows: [liveJob] } = await client.query<{ status: DuplexBatchJobStatus }>(
        `SELECT status FROM duplex_batch_jobs WHERE id=$1 FOR UPDATE SKIP LOCKED`,
        [job.id],
      );
      if (!liveJob || liveJob.status !== 'RUNNING') return null;

      const { rows: [item] } = await client.query<JobItemRow>(
        `SELECT id,job_id,seq,recipient,content,message_kind,media_type,media_urls
         FROM duplex_batch_job_items
         WHERE job_id=$1 AND status='QUEUED'
         ORDER BY seq ASC LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [job.id],
      );
      if (!item) {
        await client.query(
          `UPDATE duplex_batch_jobs SET status='COMPLETED',completed_at=COALESCE(completed_at,now()),updated_at=now()
           WHERE id=$1 AND status='RUNNING'`,
          [job.id],
        );
        return null;
      }

      // Keep combined single + batch outbound throughput within the 20 SMS/min per-lease carrier limit.
      const { rows: [recent] } = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM duplex_outbound_messages
         WHERE lease_id=$1 AND created_at>now()-interval '60 seconds'`,
        [job.lease_id],
      );
      if ((recent?.count ?? 0) >= 20) {
        await client.query(
          `UPDATE duplex_batch_jobs SET next_dispatch_at=now()+interval '5 seconds',updated_at=now()
           WHERE id=$1 AND status='RUNNING'`,
          [job.id],
        );
        return null;
      }

      await client.query(
        `UPDATE duplex_batch_jobs
         SET next_dispatch_at=now()+$2::int*interval '1 second',updated_at=now()
         WHERE id=$1 AND status='RUNNING'`,
        [job.id, paceSec],
      );
      return item;
    });
    if (!claimed) return;

    const mediaUrls = Array.isArray(claimed.media_urls)
      ? claimed.media_urls.filter((v): v is string => typeof v === 'string' && v.length > 0)
      : [];

    try {
      const out = await this.outbound.send(
        job.user_id,
        job.lease_id,
        {
          to: claimed.recipient,
          content: claimed.content,
          ...(claimed.message_kind === 'MMS' || mediaUrls.length > 0 ? {
            messageKind: 'MMS' as const,
            mediaType: claimed.media_type ?? 'image_text',
            mediaUrls,
          } : {}),
        },
        `batch:${claimed.id}`,
      );
      await this.db.transaction(async client => {
        await client.query('SELECT 1 FROM duplex_batch_jobs WHERE id=$1 FOR UPDATE', [job.id]);
        const upd = await client.query(
          `UPDATE duplex_batch_job_items SET status='DISPATCHED',outbound_id=$2,error_code=NULL,updated_at=now()
           WHERE id=$1 AND status IN ('QUEUED','CANCELLED') AND outbound_id IS NULL`,
          [claimed.id, out.id],
        );
        const sentInc = upd.rowCount === 1 ? 1 : 0;
        const { rows: [rem] } = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM duplex_batch_job_items WHERE job_id=$1 AND status='QUEUED'`,
          [job.id],
        );
        const done = (rem?.count ?? 0) === 0;
        await client.query(
          `UPDATE duplex_batch_jobs
           SET sent_count=sent_count+$2::int,
               status=CASE WHEN $3::boolean AND status='RUNNING' THEN 'COMPLETED' ELSE status END,
               completed_at=CASE WHEN $3::boolean AND status='RUNNING' THEN COALESCE(completed_at,now()) ELSE completed_at END,
               next_dispatch_at=GREATEST(next_dispatch_at,now()+$4::int*interval '1 second'),
               updated_at=now()
           WHERE id=$1`,
          [job.id, sentInc, done, paceSec],
        );
      });
    } catch (error) {
      const code = failureCode(error);
      if (FATAL_PAUSE_CODES.has(code)) {
        // Keep the item QUEUED and pause the whole job so the user can fix/resume without losing items.
        await this.db.query(
          `UPDATE duplex_batch_jobs SET status='PAUSED',last_error=$2,updated_at=now()
           WHERE id=$1 AND status='RUNNING'`,
          [job.id, code],
        );
        return;
      }
      const skipped = code === 'RECIPIENT_OPTED_OUT';
      await this.db.transaction(async client => {
        await client.query('SELECT 1 FROM duplex_batch_jobs WHERE id=$1 FOR UPDATE', [job.id]);
        const upd = await client.query(
          `UPDATE duplex_batch_job_items SET status=$2,error_code=$3,updated_at=now()
           WHERE id=$1 AND status='QUEUED'`,
          [claimed.id, skipped ? 'SKIPPED' : 'FAILED', code],
        );
        const delta = upd.rowCount === 1 ? 1 : 0;
        const { rows: [rem] } = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM duplex_batch_job_items WHERE job_id=$1 AND status='QUEUED'`,
          [job.id],
        );
        const done = (rem?.count ?? 0) === 0;
        await client.query(
          `UPDATE duplex_batch_jobs
           SET skipped_count=skipped_count+$2::int,
               failed_count=failed_count+$3::int,
               status=CASE WHEN $4::boolean AND status='RUNNING' THEN 'COMPLETED' ELSE status END,
               completed_at=CASE WHEN $4::boolean AND status='RUNNING' THEN COALESCE(completed_at,now()) ELSE completed_at END,
               next_dispatch_at=GREATEST(next_dispatch_at,now()+$5::int*interval '1 second'),
               updated_at=now()
           WHERE id=$1`,
          [job.id, skipped ? delta : 0, skipped ? 0 : delta, done, paceSec],
        );
      });
    }
  }
}

const uuid = z.string().uuid();

@Controller('duplex/leases')
@UseGuards(SessionGuard)
export class DuplexBatchJobController {
  constructor(private readonly jobs: DuplexBatchJobService) {}

  @Post(':id/batch-jobs')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async create(
    @Req() request: SessionRequest,
    @Param('id', new SchemaPipe(uuid)) id: string,
    @Body(new SchemaPipe(duplexBatchJobCreateInputSchema)) input: DuplexBatchJobCreateInput,
  ) {
    return { data: await this.jobs.create(request.user.id, id, input) };
  }

  @Get(':id/batch-jobs')
  async list(
    @Req() request: SessionRequest,
    @Param('id', new SchemaPipe(uuid)) id: string,
  ) {
    return { data: await this.jobs.list(request.user.id, id) };
  }

  @Post(':id/batch-jobs/:jobId/pause')
  async pause(
    @Req() request: SessionRequest,
    @Param('id', new SchemaPipe(uuid)) id: string,
    @Param('jobId', new SchemaPipe(uuid)) jobId: string,
  ) {
    return { data: await this.jobs.pause(request.user.id, id, jobId) };
  }

  @Post(':id/batch-jobs/:jobId/resume')
  async resume(
    @Req() request: SessionRequest,
    @Param('id', new SchemaPipe(uuid)) id: string,
    @Param('jobId', new SchemaPipe(uuid)) jobId: string,
  ) {
    return { data: await this.jobs.resume(request.user.id, id, jobId) };
  }

  @Post(':id/batch-jobs/:jobId/cancel')
  async cancel(
    @Req() request: SessionRequest,
    @Param('id', new SchemaPipe(uuid)) id: string,
    @Param('jobId', new SchemaPipe(uuid)) jobId: string,
  ) {
    return { data: await this.jobs.cancel(request.user.id, id, jobId) };
  }
}
