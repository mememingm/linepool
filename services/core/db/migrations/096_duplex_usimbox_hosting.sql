-- NoonPing (duplex) USIMBox cloud hosting bridge:
-- 1. Allow USIMBOX_HOSTING as a first-class zero-retail-order lease_source on ownline_leases.
-- 2. Persist idempotent USIMBox -> NoonPing -> PinClode LPA write-in claims, one-time token replay hashes,
--    attempt nonces (for replay-safe unlock), PinClode write status / lpa_consumed state, and release lifecycle.
-- Strictly scoped to SITE_ID=duplex; grants runtime role duplex_app automatically.
DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN
    RETURN;
  END IF;

  -- 1. Extend ownline_leases_source_check to support USIMBOX_HOSTING leases without a NoonPing retail order.
  IF to_regclass('public.ownline_leases') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'ownline_leases'::regclass AND conname = 'ownline_leases_source_check'
    ) THEN
      ALTER TABLE ownline_leases DROP CONSTRAINT ownline_leases_source_check;
    END IF;

    ALTER TABLE ownline_leases
      ADD CONSTRAINT ownline_leases_source_check
      CHECK (
        (lease_source = 'PURCHASE' AND initial_order_id IS NOT NULL AND assigned_by_agent_id IS NULL)
        OR (lease_source = 'TEAM_ASSIGN' AND assigned_by_agent_id IS NOT NULL)
        OR (lease_source = 'USIMBOX_HOSTING' AND initial_order_id IS NULL AND assigned_by_agent_id IS NULL)
      );
  END IF;

  -- 2. USIMBox -> NoonPing -> PinClode hosting claim & write-in ledger.
  CREATE TABLE IF NOT EXISTS duplex_usimbox_hosting_claims (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    usimbox_order_id text NOT NULL UNIQUE CHECK (char_length(trim(usimbox_order_id)) BETWEEN 1 AND 120),
    user_id uuid NOT NULL REFERENCES users(id),
    shop_id uuid NOT NULL REFERENCES shops(id),
    connection_id uuid NOT NULL REFERENCES upstream_accounts(id),
    claim_token_hash text NOT NULL UNIQUE CHECK (char_length(claim_token_hash) = 64),
    claim_nonce text NOT NULL CHECK (char_length(trim(claim_nonce)) BETWEEN 8 AND 96),
    iccid text CHECK (iccid IS NULL OR iccid ~ '^[0-9]{18,22}$'),
    plan_label text CHECK (plan_label IS NULL OR char_length(plan_label) <= 160),
    capability_tier text NOT NULL DEFAULT 'VOICE'
      CHECK (capability_tier IN ('RECEIVE', 'SEND', 'MMS', 'MMS_VOICE', 'VOICE')),
    hosting_days integer NOT NULL DEFAULT 30 CHECK (hosting_days BETWEEN 1 AND 365),
    status text NOT NULL DEFAULT 'CONFIRMING'
      CHECK (status IN ('CONFIRMING', 'WRITING', 'DELIVERED', 'FAILED', 'RELEASE_REQUESTED', 'RELEASED')),
    pc_order_id text,
    pc_external_number_id text,
    phone_number text,
    number_id uuid REFERENCES phone_numbers(id),
    lease_id uuid REFERENCES ownline_leases(id),
    lpa_consumed boolean,
    unlock_pending boolean NOT NULL DEFAULT false,
    failure_code text,
    failure_message text,
    acknowledged_terms_at timestamptz NOT NULL DEFAULT now(),
    delivered_at timestamptz,
    released_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE INDEX IF NOT EXISTS duplex_usimbox_claims_user_idx
    ON duplex_usimbox_hosting_claims(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS duplex_usimbox_claims_active_write_idx
    ON duplex_usimbox_hosting_claims(status, updated_at)
    WHERE status IN ('CONFIRMING', 'WRITING', 'RELEASE_REQUESTED');
  CREATE INDEX IF NOT EXISTS duplex_usimbox_claims_unlock_retry_idx
    ON duplex_usimbox_hosting_claims(updated_at)
    WHERE unlock_pending = true;

  -- 3. Runtime DB role grants.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'duplex_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      duplex_usimbox_hosting_claims
    TO duplex_app;
  END IF;
END $duplex$;
