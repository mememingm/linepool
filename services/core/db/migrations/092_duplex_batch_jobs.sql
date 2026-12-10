-- Duplex server-side bulk send / bulk AI reply background job queue (2026-12-10).
-- Allows a buyer to submit 1–1,000 outbound messages (broadcast or targeted bulk replies) and lock/close the app
-- while duplex-worker dispatches them steadily at carrier-safe pacing with full STOP / lease / capability guards.
DO $duplex$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN RETURN; END IF;

  CREATE TABLE IF NOT EXISTS duplex_batch_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id),
    lease_id uuid NOT NULL REFERENCES ownline_leases(id),
    kind text NOT NULL CHECK (kind IN ('BROADCAST', 'BULK_REPLY')),
    title text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'PAUSED', 'COMPLETED', 'CANCELLED')),
    interval_sec integer NOT NULL DEFAULT 3 CHECK (interval_sec BETWEEN 1 AND 60),
    total_count integer NOT NULL DEFAULT 0 CHECK (total_count >= 0),
    sent_count integer NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
    failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
    skipped_count integer NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
    next_dispatch_at timestamptz NOT NULL DEFAULT now(),
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz
  );

  CREATE TABLE IF NOT EXISTS duplex_batch_job_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id uuid NOT NULL REFERENCES duplex_batch_jobs(id) ON DELETE CASCADE,
    seq integer NOT NULL CHECK (seq >= 0),
    recipient text NOT NULL,
    content text NOT NULL,
    message_kind text NOT NULL DEFAULT 'SMS' CHECK (message_kind IN ('SMS', 'MMS')),
    media_type text,
    media_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
    status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'DISPATCHED', 'FAILED', 'SKIPPED', 'CANCELLED')),
    outbound_id uuid REFERENCES duplex_outbound_messages(id),
    error_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (job_id, seq)
  );

  CREATE INDEX IF NOT EXISTS duplex_batch_jobs_user_idx
    ON duplex_batch_jobs (user_id, lease_id, created_at DESC);

  CREATE INDEX IF NOT EXISTS duplex_batch_jobs_dispatch_idx
    ON duplex_batch_jobs (next_dispatch_at, id)
    WHERE status = 'RUNNING';

  CREATE INDEX IF NOT EXISTS duplex_batch_job_items_next_idx
    ON duplex_batch_job_items (job_id, seq)
    WHERE status = 'QUEUED';
END
$duplex$;
