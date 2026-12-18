DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN RETURN; END IF;

  CREATE TABLE duplex_hosting_verifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id),
    token_hash text NOT NULL UNIQUE,
    target_email_hash text NOT NULL,
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX duplex_hosting_verifications_expiry ON duplex_hosting_verifications(expires_at);

  -- Keep the old unique order reference for older readers. New attempts have their own
  -- reference and retain the original USIMBox line reference separately.
  ALTER TABLE duplex_usimbox_hosting_claims
    ADD COLUMN line_ref text,
    ADD COLUMN target_email_hash text,
    ADD COLUMN native_expires_at timestamptz,
    ADD COLUMN paid_until timestamptz,
    ADD COLUMN hold_days integer CHECK (hold_days BETWEEN 0 AND 365),
    ADD COLUMN submit_started_at timestamptz,
    ADD COLUMN slot_released_at timestamptz,
    ADD COLUMN next_check_at timestamptz NOT NULL DEFAULT now();
  UPDATE duplex_usimbox_hosting_claims SET line_ref=usimbox_order_id, hold_days=COALESCE(hold_days,0);
  CREATE UNIQUE INDEX duplex_hosting_one_active_line ON duplex_usimbox_hosting_claims (line_ref)
    WHERE status IN ('CONFIRMING','WRITING','DELIVERED','RELEASE_REQUESTED')
       OR (status='FAILED' AND (lpa_consumed IS NULL OR unlock_pending));
  CREATE INDEX duplex_hosting_work_due ON duplex_usimbox_hosting_claims(next_check_at)
    WHERE status IN ('CONFIRMING','WRITING','RELEASE_REQUESTED') OR unlock_pending;

  CREATE TABLE number_migration_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    claim_id uuid NOT NULL REFERENCES duplex_usimbox_hosting_claims(id),
    actor_id uuid REFERENCES users(id),
    previous_status text,
    status text NOT NULL,
    reason text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE INDEX number_migration_logs_claim ON number_migration_logs(claim_id,created_at);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='duplex_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON duplex_hosting_verifications TO duplex_app;
    GRANT SELECT, INSERT ON number_migration_logs TO duplex_app;
  END IF;
END $duplex$;
