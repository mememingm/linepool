-- NoonPing (duplex) B2B team workspace:
-- 1. Persist upstream PinClode per-number capabilities (MMS / Voice) on phone_numbers.
-- 2. Add team settings, team members, number-bound capability entitlements, and boss purchase ledger.
-- 3. Allow TEAM_ASSIGN ownline_leases / ownline_lease_periods without a buyer retail order.
-- Strictly scoped to SITE_ID=duplex; grants runtime role duplex_app automatically.
DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN
    RETURN;
  END IF;

  -- 1. Upstream per-number hardware/plan capability signals reported by PinClode.
  ALTER TABLE phone_numbers
    ADD COLUMN IF NOT EXISTS pc_mms_supported boolean,
    ADD COLUMN IF NOT EXISTS pc_voice_supported boolean;

  -- 2. Platform-governed B2B team workspace settings per PinClode agent.
  CREATE TABLE IF NOT EXISTS duplex_team_settings (
    agent_id uuid PRIMARY KEY REFERENCES agents(id),
    enabled boolean NOT NULL DEFAULT true,
    team_name text CHECK (team_name IS NULL OR char_length(trim(team_name)) BETWEEN 1 AND 60),
    max_members integer NOT NULL DEFAULT 50 CHECK (max_members BETWEEN 1 AND 1000),
    max_assigned_numbers integer NOT NULL DEFAULT 1000 CHECK (max_assigned_numbers BETWEEN 1 AND 50000),
    updated_by uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  -- 3. Team members created by a PinClode agent (boss).
  -- Members keep users.shop_id IS NULL so they sign in on the official NoonPing App / host with zero domain setup.
  CREATE TABLE IF NOT EXISTS duplex_team_members (
    user_id uuid PRIMARY KEY REFERENCES users(id),
    agent_id uuid NOT NULL REFERENCES agents(id),
    member_status text NOT NULL DEFAULT 'ACTIVE' CHECK (member_status IN ('ACTIVE','DISABLED')),
    label text CHECK (label IS NULL OR char_length(trim(label)) <= 60),
    created_by uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_team_members_agent_idx
    ON duplex_team_members(agent_id, member_status, created_at DESC);

  -- 4. Paid software capability entitlements attached to the number (not the employee).
  -- Reassigning a number between employees preserves remaining paid capability duration.
  CREATE TABLE IF NOT EXISTS duplex_number_entitlements (
    number_id uuid PRIMARY KEY REFERENCES phone_numbers(id),
    agent_id uuid NOT NULL REFERENCES agents(id),
    capability_tier text NOT NULL CHECK (capability_tier IN ('RECEIVE','SEND','MMS','MMS_VOICE','VOICE')),
    expires_at timestamptz NOT NULL,
    updated_by uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_number_entitlements_agent_idx
    ON duplex_number_entitlements(agent_id, expires_at DESC);

  -- 5. Boss batch capability purchase ledger (idempotent by agent_id + idempotency_key).
  CREATE TABLE IF NOT EXISTS duplex_number_entitlement_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_no text NOT NULL UNIQUE,
    agent_id uuid NOT NULL REFERENCES agents(id),
    user_id uuid NOT NULL REFERENCES users(id),
    capability_tier text NOT NULL CHECK (capability_tier IN ('RECEIVE','SEND','MMS','MMS_VOICE','VOICE')),
    days integer NOT NULL CHECK (days BETWEEN 1 AND 365),
    number_count integer NOT NULL CHECK (number_count BETWEEN 1 AND 1000),
    unit_points integer NOT NULL CHECK (unit_points >= 0),
    total_points integer NOT NULL CHECK (total_points >= 0),
    number_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
    idempotency_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (agent_id, idempotency_key)
  );
  CREATE INDEX IF NOT EXISTS duplex_entitlement_orders_agent_idx
    ON duplex_number_entitlement_orders(agent_id, created_at DESC);

  -- 6. Extend ownline_leases / ownline_lease_periods for zero-order team assignments & instant revoke/reassign.
  IF to_regclass('public.ownline_leases') IS NOT NULL THEN
    ALTER TABLE ownline_leases
      ADD COLUMN IF NOT EXISTS lease_source text NOT NULL DEFAULT 'PURCHASE',
      ADD COLUMN IF NOT EXISTS assigned_by_agent_id uuid REFERENCES agents(id);

    ALTER TABLE ownline_leases
      ALTER COLUMN initial_order_id DROP NOT NULL;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'ownline_leases'::regclass AND conname = 'ownline_leases_source_check'
    ) THEN
      ALTER TABLE ownline_leases
        ADD CONSTRAINT ownline_leases_source_check
        CHECK (
          (lease_source = 'PURCHASE' AND initial_order_id IS NOT NULL AND assigned_by_agent_id IS NULL)
          OR (lease_source = 'TEAM_ASSIGN' AND assigned_by_agent_id IS NOT NULL)
        );
    END IF;

    CREATE INDEX IF NOT EXISTS ownline_leases_assigned_agent_idx
      ON ownline_leases(assigned_by_agent_id, status)
      WHERE assigned_by_agent_id IS NOT NULL;
  END IF;

  IF to_regclass('public.ownline_lease_periods') IS NOT NULL THEN
    ALTER TABLE ownline_lease_periods
      ALTER COLUMN order_id DROP NOT NULL;
  END IF;

  -- 7. Runtime DB role grants.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'duplex_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      duplex_team_settings,
      duplex_team_members,
      duplex_number_entitlements,
      duplex_number_entitlement_orders
    TO duplex_app;
  END IF;
END $duplex$;
