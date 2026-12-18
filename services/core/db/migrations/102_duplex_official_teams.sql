-- NoonPing (duplex) Phase 2A + 2B: Official C-End Teams, Team Hosting Pool, Batch Import,
-- Employee A->B Reassignment with SIP Revocation Gate, Read-Only Handover Grants & Append-Only Audit.
-- Strictly scoped to SITE_ID=duplex; grants runtime role duplex_app automatically.
DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN
    RETURN;
  END IF;

  -- 1. Official C-end teams owned by verified NoonPing local accounts (no PinClode agent required).
  CREATE TABLE IF NOT EXISTS duplex_official_teams (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id uuid NOT NULL REFERENCES users(id),
    name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 60),
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
    max_members integer NOT NULL DEFAULT 50 CHECK (max_members BETWEEN 1 AND 1000),
    max_numbers integer NOT NULL DEFAULT 500 CHECK (max_numbers BETWEEN 1 AND 50000),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_official_teams_owner_idx
    ON duplex_official_teams(owner_user_id, created_at DESC);

  -- 2. Official team staff members (local login accounts scoped to exactly one official team).
  CREATE TABLE IF NOT EXISTS duplex_official_team_members (
    user_id uuid PRIMARY KEY REFERENCES users(id),
    team_id uuid NOT NULL REFERENCES duplex_official_teams(id),
    member_status text NOT NULL DEFAULT 'ACTIVE' CHECK (member_status IN ('ACTIVE', 'DISABLED')),
    label text CHECK (label IS NULL OR char_length(trim(label)) <= 60),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_official_team_members_team_idx
    ON duplex_official_team_members(team_id, member_status, created_at DESC);

  -- 3. Batch USIMBox -> NoonPing team cloud import batches (up to 50 cards per batch).
  CREATE TABLE IF NOT EXISTS duplex_hosting_batches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES duplex_official_teams(id),
    owner_user_id uuid NOT NULL REFERENCES users(id),
    usimbox_batch_id text NOT NULL CHECK (char_length(trim(usimbox_batch_id)) BETWEEN 1 AND 120),
    batch_token_hash text NOT NULL UNIQUE CHECK (char_length(batch_token_hash) = 64),
    owner_email_masked text,
    unit_price_points integer NOT NULL CHECK (unit_price_points > 0),
    total_requested integer NOT NULL CHECK (total_requested BETWEEN 1 AND 50),
    status text NOT NULL DEFAULT 'PROCESSING' CHECK (status IN ('PROCESSING', 'COMPLETED', 'PARTIAL', 'FAILED')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_hosting_batches_team_idx
    ON duplex_hosting_batches(team_id, created_at DESC);

  -- 4. Bind hosting claims optionally to an official team and/or batch import.
  ALTER TABLE duplex_usimbox_hosting_claims
    ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES duplex_official_teams(id),
    ADD COLUMN IF NOT EXISTS batch_id uuid REFERENCES duplex_hosting_batches(id);

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'duplex_usimbox_hosting_claims'::regclass AND conname = 'duplex_hosting_claim_mode_check'
  ) THEN
    ALTER TABLE duplex_usimbox_hosting_claims DROP CONSTRAINT duplex_hosting_claim_mode_check;
  END IF;
  ALTER TABLE duplex_usimbox_hosting_claims
    ADD CONSTRAINT duplex_hosting_claim_mode_check
    CHECK (claim_mode IN ('SELF_SAME_EMAIL', 'SELF_OTHER_EMAIL', 'THIRD_PARTY_DELEGATED', 'OFFICIAL_TEAM'));

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'duplex_usimbox_hosting_claims'::regclass AND conname = 'duplex_hosting_team_mode_check'
  ) THEN
    ALTER TABLE duplex_usimbox_hosting_claims
      ADD CONSTRAINT duplex_hosting_team_mode_check
      CHECK (
        (claim_mode = 'OFFICIAL_TEAM' AND team_id IS NOT NULL)
        OR (claim_mode <> 'OFFICIAL_TEAM' AND team_id IS NULL)
      );
  END IF;

  CREATE INDEX IF NOT EXISTS duplex_usimbox_claims_team_idx
    ON duplex_usimbox_hosting_claims(team_id, status, created_at DESC)
    WHERE team_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS duplex_usimbox_claims_batch_idx
    ON duplex_usimbox_hosting_claims(batch_id, created_at ASC)
    WHERE batch_id IS NOT NULL;

  -- 5. Extend ownline_leases for Official Team assignments backed by a team-owned hosting claim.
  IF to_regclass('public.ownline_leases') IS NOT NULL THEN
    ALTER TABLE ownline_leases
      ADD COLUMN IF NOT EXISTS official_team_id uuid REFERENCES duplex_official_teams(id),
      ADD COLUMN IF NOT EXISTS hosting_claim_id uuid REFERENCES duplex_usimbox_hosting_claims(id);

    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'ownline_leases'::regclass AND conname = 'ownline_leases_source_check'
    ) THEN
      ALTER TABLE ownline_leases DROP CONSTRAINT ownline_leases_source_check;
    END IF;
    ALTER TABLE ownline_leases
      ADD CONSTRAINT ownline_leases_source_check
      CHECK (
        (lease_source = 'PURCHASE' AND initial_order_id IS NOT NULL AND assigned_by_agent_id IS NULL AND official_team_id IS NULL AND hosting_claim_id IS NULL)
        OR (lease_source = 'TEAM_ASSIGN' AND (
             (assigned_by_agent_id IS NOT NULL AND official_team_id IS NULL AND hosting_claim_id IS NULL)
          OR (assigned_by_agent_id IS NULL AND official_team_id IS NOT NULL)
        ))
        OR (lease_source = 'USIMBOX_HOSTING' AND initial_order_id IS NULL AND assigned_by_agent_id IS NULL AND official_team_id IS NULL AND hosting_claim_id IS NULL)
      );

    CREATE INDEX IF NOT EXISTS ownline_leases_official_team_idx
      ON ownline_leases(official_team_id, status)
      WHERE official_team_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS ownline_leases_hosting_claim_idx
      ON ownline_leases(hosting_claim_id, status)
      WHERE hosting_claim_id IS NOT NULL;

    -- Update duplex pool-isolation triggers (from 097) to permit Official Team TEAM_ASSIGN leases backed
    -- by a team-owned USIMBOX_HOSTING claim while strictly preserving cross-team and retail isolation.
    CREATE OR REPLACE FUNCTION guard_duplex_connection_purpose() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      number_connection uuid;
      v_purpose text;
      shop_connection uuid;
      shop_site text;
      shop_kind text;
    BEGIN
      IF TG_OP = 'UPDATE' THEN
        IF NEW.lease_source IS DISTINCT FROM OLD.lease_source
          OR NEW.number_id IS DISTINCT FROM OLD.number_id
          OR NEW.user_id IS DISTINCT FROM OLD.user_id
          OR NEW.initial_order_id IS DISTINCT FROM OLD.initial_order_id
          OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
          OR NEW.assigned_by_agent_id IS DISTINCT FROM OLD.assigned_by_agent_id
          OR NEW.official_team_id IS DISTINCT FROM OLD.official_team_id
          OR NEW.hosting_claim_id IS DISTINCT FROM OLD.hosting_claim_id THEN
          RAISE EXCEPTION 'Lease ownership and source are immutable';
        END IF;
        IF OLD.lease_source = 'USIMBOX_HOSTING' OR OLD.hosting_claim_id IS NOT NULL THEN
          IF NEW.capability_tier IS DISTINCT FROM OLD.capability_tier THEN
            RAISE EXCEPTION 'Hosted lease capability cannot change through retail upgrades';
          END IF;
          IF OLD.status = 'RELEASED' AND NEW.status <> 'RELEASED' THEN
            RAISE EXCEPTION 'Released hosted leases cannot be reactivated';
          END IF;
        END IF;
        RETURN NEW;
      END IF;

      SELECT n.upstream_account_id, a.connection_purpose INTO number_connection, v_purpose
        FROM phone_numbers n JOIN upstream_accounts a ON a.id = n.upstream_account_id
        WHERE n.id = NEW.number_id;
      SELECT s.connection_id, s.site_id, s.kind INTO shop_connection, shop_site, shop_kind
        FROM shops s WHERE s.id = NEW.shop_id;

      IF NEW.lease_source = 'USIMBOX_HOSTING' THEN
        IF v_purpose IS DISTINCT FROM 'USIMBOX_HOSTING' THEN
          RAISE EXCEPTION 'Hosted lease requires a USIMBOX_HOSTING connection';
        END IF;
      ELSIF NEW.lease_source = 'PURCHASE' THEN
        IF v_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL'
          OR shop_kind IS DISTINCT FROM 'OFFICIAL'
          OR shop_site IS DISTINCT FROM 'duplex'
          OR shop_connection IS DISTINCT FROM number_connection THEN
          RAISE EXCEPTION 'Retail lease requires an official shop on an explicitly retail connection';
        END IF;
      ELSIF NEW.lease_source = 'TEAM_ASSIGN' THEN
        IF NEW.official_team_id IS NOT NULL THEN
          IF NEW.hosting_claim_id IS NULL THEN
            RAISE EXCEPTION 'Official team assignment requires a team hosting claim';
          END IF;
          IF v_purpose IS DISTINCT FROM 'USIMBOX_HOSTING' THEN
            RAISE EXCEPTION 'Official team hosted assignment requires a USIMBOX_HOSTING connection';
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM duplex_usimbox_hosting_claims c
            WHERE c.id = NEW.hosting_claim_id
              AND c.team_id = NEW.official_team_id
              AND c.number_id = NEW.number_id
              AND c.claim_mode = 'OFFICIAL_TEAM'
          ) THEN
            RAISE EXCEPTION 'Official team assignment claim, team, and number must match';
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM duplex_official_team_members m
            WHERE m.user_id = NEW.user_id AND m.team_id = NEW.official_team_id
          ) THEN
            RAISE EXCEPTION 'Official team assignment target user must belong to the team';
          END IF;
        ELSE
          IF v_purpose IS NOT NULL AND v_purpose <> 'B2B_TEAM' THEN
            RAISE EXCEPTION 'Team assignment requires a team connection';
          END IF;
          IF shop_connection IS DISTINCT FROM number_connection THEN
            RAISE EXCEPTION 'Team assignment must use the number connection shop';
          END IF;
          IF EXISTS (SELECT 1 FROM duplex_usimbox_hosting_claims c WHERE c.connection_id = number_connection) THEN
            RAISE EXCEPTION 'Hosting connections cannot receive team assignments';
          END IF;
        END IF;
      END IF;
      RETURN NEW;
    END $$;

    CREATE OR REPLACE FUNCTION guard_duplex_lease_period_purpose() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      v_source text;
      v_official_team uuid;
      v_hosting_claim uuid;
      v_purpose text;
    BEGIN
      IF TG_OP = 'UPDATE' AND NEW.lease_id IS NOT DISTINCT FROM OLD.lease_id
        AND NEW.number_id IS NOT DISTINCT FROM OLD.number_id
        AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
        AND NEW.order_id IS NOT DISTINCT FROM OLD.order_id THEN
        RETURN NEW;
      END IF;
      SELECT l.lease_source, l.official_team_id, l.hosting_claim_id
        INTO v_source, v_official_team, v_hosting_claim
        FROM ownline_leases l WHERE l.id = NEW.lease_id;
      SELECT a.connection_purpose INTO v_purpose
        FROM phone_numbers n JOIN upstream_accounts a ON a.id = n.upstream_account_id
        WHERE n.id = NEW.number_id;
      IF NEW.order_id IS NOT NULL THEN
        IF v_source IS DISTINCT FROM 'PURCHASE' OR v_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL' THEN
          RAISE EXCEPTION 'Retail lease periods require a retail purchase lease';
        END IF;
      ELSE
        IF v_source = 'PURCHASE' THEN
          RAISE EXCEPTION 'Retail purchase lease periods require a retail order';
        ELSIF v_source = 'USIMBOX_HOSTING' AND v_purpose IS DISTINCT FROM 'USIMBOX_HOSTING' THEN
          RAISE EXCEPTION 'Hosted lease periods require a hosting connection';
        ELSIF v_source = 'TEAM_ASSIGN' THEN
          IF v_official_team IS NOT NULL AND v_hosting_claim IS NOT NULL THEN
            IF v_purpose IS DISTINCT FROM 'USIMBOX_HOSTING' THEN
              RAISE EXCEPTION 'Official team hosted lease periods require a USIMBOX_HOSTING connection';
            END IF;
          ELSIF v_purpose IN ('USIMBOX_HOSTING', 'RETAIL_OFFICIAL') THEN
            RAISE EXCEPTION 'Team lease periods require a team connection';
          END IF;
        END IF;
      END IF;
      RETURN NEW;
    END $$;
  END IF;

  -- 6. A->B reassignment ledger with explicit SIP revocation gate before opening B's new lease.
  CREATE TABLE IF NOT EXISTS duplex_team_reassignments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES duplex_official_teams(id),
    claim_id uuid NOT NULL REFERENCES duplex_usimbox_hosting_claims(id),
    number_id uuid NOT NULL REFERENCES phone_numbers(id),
    from_lease_id uuid NOT NULL REFERENCES ownline_leases(id),
    from_user_id uuid NOT NULL REFERENCES users(id),
    to_user_id uuid NOT NULL REFERENCES users(id),
    to_lease_id uuid REFERENCES ownline_leases(id),
    status text NOT NULL CHECK (status IN ('PENDING_SIP_REVOKE', 'COMPLETED', 'CANCELLED')),
    requested_by uuid NOT NULL REFERENCES users(id),
    reason text CHECK (reason IS NULL OR char_length(trim(reason)) <= 200),
    handover_requested boolean NOT NULL DEFAULT false,
    handover_from_at timestamptz,
    handover_to_at timestamptz,
    handover_expires_at timestamptz,
    handover_peers jsonb,
    handover_reason text CHECK (handover_reason IS NULL OR char_length(trim(handover_reason)) <= 200),
    handover_grant_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (from_user_id <> to_user_id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS duplex_team_reassignments_one_pending
    ON duplex_team_reassignments(number_id) WHERE status = 'PENDING_SIP_REVOKE';
  CREATE INDEX IF NOT EXISTS duplex_team_reassignments_team_idx
    ON duplex_team_reassignments(team_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS duplex_team_reassignments_pending_idx
    ON duplex_team_reassignments(updated_at ASC) WHERE status = 'PENDING_SIP_REVOKE';

  -- 7. Boss-authorized read-only historical business chat handover grants (strictly scoped & revocable).
  CREATE TABLE IF NOT EXISTS duplex_team_handover_grants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES duplex_official_teams(id),
    claim_id uuid NOT NULL REFERENCES duplex_usimbox_hosting_claims(id),
    number_id uuid NOT NULL REFERENCES phone_numbers(id),
    source_lease_id uuid NOT NULL REFERENCES ownline_leases(id),
    source_user_id uuid NOT NULL REFERENCES users(id),
    target_lease_id uuid NOT NULL REFERENCES ownline_leases(id),
    target_user_id uuid NOT NULL REFERENCES users(id),
    granted_by uuid NOT NULL REFERENCES users(id),
    scope_from timestamptz NOT NULL,
    scope_to timestamptz NOT NULL,
    allowed_peers jsonb,
    reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 3 AND 200),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    revoked_by uuid REFERENCES users(id),
    revoke_reason text CHECK (revoke_reason IS NULL OR char_length(trim(revoke_reason)) <= 200),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (scope_to >= scope_from),
    CHECK (source_lease_id <> target_lease_id),
    CHECK (source_user_id <> target_user_id)
  );
  CREATE INDEX IF NOT EXISTS duplex_team_handover_target_idx
    ON duplex_team_handover_grants(target_lease_id, target_user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS duplex_team_handover_team_idx
    ON duplex_team_handover_grants(team_id, created_at DESC);

  -- 8. Append-only official team audit log (NO UPDATE/DELETE granted to duplex_app).
  CREATE TABLE IF NOT EXISTS duplex_official_team_audit (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES duplex_official_teams(id),
    actor_id uuid REFERENCES users(id),
    action text NOT NULL CHECK (char_length(trim(action)) BETWEEN 1 AND 80),
    target_type text NOT NULL CHECK (char_length(trim(target_type)) BETWEEN 1 AND 40),
    target_id text,
    reason text,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE INDEX IF NOT EXISTS duplex_official_team_audit_team_idx
    ON duplex_official_team_audit(team_id, created_at DESC);

  -- 9. Enrich append-only number_migration_logs for team assignments, revocations & A->B reassignments.
  ALTER TABLE number_migration_logs
    ADD COLUMN IF NOT EXISTS migration_type text NOT NULL DEFAULT 'HOSTING_LIFECYCLE',
    ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES duplex_official_teams(id),
    ADD COLUMN IF NOT EXISTS number_id uuid REFERENCES phone_numbers(id),
    ADD COLUMN IF NOT EXISTS from_lease_id uuid REFERENCES ownline_leases(id),
    ADD COLUMN IF NOT EXISTS to_lease_id uuid REFERENCES ownline_leases(id),
    ADD COLUMN IF NOT EXISTS from_user_id uuid REFERENCES users(id),
    ADD COLUMN IF NOT EXISTS to_user_id uuid REFERENCES users(id),
    ADD COLUMN IF NOT EXISTS metadata jsonb;

  CREATE INDEX IF NOT EXISTS number_migration_logs_team_idx
    ON number_migration_logs(team_id, created_at DESC)
    WHERE team_id IS NOT NULL;

  -- 10. Runtime DB role grants.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'duplex_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      duplex_official_teams,
      duplex_official_team_members,
      duplex_hosting_batches,
      duplex_team_reassignments,
      duplex_team_handover_grants
    TO duplex_app;
    GRANT SELECT, INSERT ON TABLE duplex_official_team_audit TO duplex_app;
  END IF;
END $duplex$;
