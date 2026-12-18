-- NoonPing (duplex) Phase 1C:
-- 1. Explicit claim authorization mode (SELF_SAME_EMAIL / SELF_OTHER_EMAIL / THIRD_PARTY_DELEGATED) & recipient delegation acknowledgement.
-- 2. Buyer-initiated revocation notice lifecycle (NONE / PENDING_NOTICE / COMPLETED) with monotonic versioning.
-- 3. Admin dispute freeze controls halting automated revocation & billing changes while resolving disputes.
-- Strictly scoped to SITE_ID=duplex; purely additive Expand-Contract columns safe for live rollback.
DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN
    RETURN;
  END IF;

  ALTER TABLE duplex_usimbox_hosting_claims
    ADD COLUMN IF NOT EXISTS claim_mode text NOT NULL DEFAULT 'SELF_SAME_EMAIL',
    ADD COLUMN IF NOT EXISTS owner_email_masked text,
    ADD COLUMN IF NOT EXISTS delegation_notice_hours integer NOT NULL DEFAULT 24,
    ADD COLUMN IF NOT EXISTS delegation_acknowledged_at timestamptz,
    ADD COLUMN IF NOT EXISTS revocation_status text NOT NULL DEFAULT 'NONE',
    ADD COLUMN IF NOT EXISTS revocation_requested_at timestamptz,
    ADD COLUMN IF NOT EXISTS revocation_effective_at timestamptz,
    ADD COLUMN IF NOT EXISTS revocation_reason text,
    ADD COLUMN IF NOT EXISTS revocation_version bigint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS dispute_frozen boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS dispute_reason text,
    ADD COLUMN IF NOT EXISTS dispute_frozen_at timestamptz;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'duplex_usimbox_hosting_claims'::regclass AND conname = 'duplex_hosting_claim_mode_check'
  ) THEN
    ALTER TABLE duplex_usimbox_hosting_claims
      ADD CONSTRAINT duplex_hosting_claim_mode_check
      CHECK (claim_mode IN ('SELF_SAME_EMAIL', 'SELF_OTHER_EMAIL', 'THIRD_PARTY_DELEGATED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'duplex_usimbox_hosting_claims'::regclass AND conname = 'duplex_hosting_revocation_status_check'
  ) THEN
    ALTER TABLE duplex_usimbox_hosting_claims
      ADD CONSTRAINT duplex_hosting_revocation_status_check
      CHECK (revocation_status IN ('NONE', 'PENDING_NOTICE', 'COMPLETED'));
  END IF;

  CREATE INDEX IF NOT EXISTS duplex_hosting_revocation_due_idx
    ON duplex_usimbox_hosting_claims (revocation_effective_at)
    WHERE status = 'DELIVERED' AND revocation_status = 'PENDING_NOTICE' AND NOT dispute_frozen;
END $duplex$;
