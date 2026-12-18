-- Phase 3 (v2.1 C-End Ecosystem): Target-Site Service Vouchers (T21), AI Governance & Usage Ledger (T20),
-- and Platform Admin Message-Body Inspection Authorization & Append-Only Audit (T20).
-- Strictly scoped to SITE_ID=duplex (zero tables/columns leaked onto ownline).
-- Next migration after 102_duplex_official_teams.sql (verified across all workspaces).
DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN
    RETURN;
  END IF;

  -- =========================================================================
  -- 1. Target-Site Service Vouchers (Non-cash, non-withdrawable, single-use)
  -- =========================================================================
  CREATE TABLE IF NOT EXISTS duplex_voucher_campaigns (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
    source_channel text NOT NULL DEFAULT 'OFFICIAL_PROMO'
      CHECK (source_channel IN ('OWNLINE_UPGRADE', 'USIMBOX_HOSTING', 'OFFICIAL_PROMO')),
    target_service text NOT NULL
      CHECK (target_service IN ('HOSTING_BASE', 'HOSTING_ADDON', 'RETAIL_RENT', 'AI_ADDON')),
    discount_points integer NOT NULL CHECK (discount_points BETWEEN 1 AND 100000),
    min_order_points integer NOT NULL DEFAULT 0 CHECK (min_order_points >= 0 AND min_order_points <= 1000000),
    max_total_uses integer NOT NULL DEFAULT 1000 CHECK (max_total_uses BETWEEN 1 AND 1000000),
    used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= max_total_uses),
    enabled boolean NOT NULL DEFAULT true,
    starts_at timestamptz,
    ends_at timestamptz,
    created_by uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
  );
  CREATE INDEX IF NOT EXISTS duplex_voucher_campaigns_channel_idx
    ON duplex_voucher_campaigns(source_channel, target_service, created_at DESC);

  CREATE TABLE IF NOT EXISTS duplex_vouchers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    campaign_id uuid NOT NULL REFERENCES duplex_voucher_campaigns(id) ON DELETE RESTRICT,
    code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9-]{6,32}$'),
    max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 100000),
    used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= max_uses),
    assigned_user_id uuid REFERENCES users(id),
    expires_at timestamptz,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_vouchers_campaign_idx
    ON duplex_vouchers(campaign_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS duplex_voucher_redemptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    voucher_id uuid NOT NULL REFERENCES duplex_vouchers(id) ON DELETE RESTRICT,
    campaign_id uuid NOT NULL REFERENCES duplex_voucher_campaigns(id) ON DELETE RESTRICT,
    user_id uuid NOT NULL REFERENCES users(id),
    target_service text NOT NULL
      CHECK (target_service IN ('HOSTING_BASE', 'HOSTING_ADDON', 'RETAIL_RENT', 'AI_ADDON')),
    business_ref_type text NOT NULL
      CHECK (business_ref_type IN ('HOSTING_CLAIM', 'HOSTING_ADDON', 'RETAIL_ORDER', 'AI_PASS')),
    business_ref_id text NOT NULL CHECK (char_length(trim(business_ref_id)) BETWEEN 1 AND 128),
    order_points integer NOT NULL CHECK (order_points >= 0),
    discount_points integer NOT NULL CHECK (discount_points > 0 AND discount_points <= order_points),
    net_paid_points integer NOT NULL CHECK (net_paid_points >= 0 AND net_paid_points = order_points - discount_points),
    status text NOT NULL DEFAULT 'RESERVED'
      CHECK (status IN ('RESERVED', 'CONSUMED', 'RELEASED', 'VOIDED_REFUND')),
    device_hash text,
    ip_hash text,
    created_at timestamptz NOT NULL DEFAULT now(),
    settled_at timestamptz,
    released_at timestamptz,
    UNIQUE (business_ref_type, business_ref_id)
  );
  -- Hard DB-level single-redemption concurrency guards: a user/device can hold at most ONE active/consumed/voided-refund
  -- redemption per campaign (only pre-delivery RELEASED allows retry; post-delivery VOIDED_REFUND NEVER loops!).
  CREATE UNIQUE INDEX IF NOT EXISTS duplex_voucher_redemptions_campaign_user_uq
    ON duplex_voucher_redemptions(campaign_id, user_id)
    WHERE status IN ('RESERVED', 'CONSUMED', 'VOIDED_REFUND');
  CREATE UNIQUE INDEX IF NOT EXISTS duplex_voucher_redemptions_campaign_device_uq
    ON duplex_voucher_redemptions(campaign_id, device_hash)
    WHERE status IN ('RESERVED', 'CONSUMED', 'VOIDED_REFUND') AND device_hash IS NOT NULL;
  CREATE INDEX IF NOT EXISTS duplex_voucher_redemptions_user_idx
    ON duplex_voucher_redemptions(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS duplex_voucher_redemptions_campaign_status_idx
    ON duplex_voucher_redemptions(campaign_id, status);

  ALTER TABLE duplex_usimbox_hosting_claims
    ADD COLUMN IF NOT EXISTS voucher_redemption_id uuid REFERENCES duplex_voucher_redemptions(id),
    ADD COLUMN IF NOT EXISTS voucher_discount_points integer NOT NULL DEFAULT 0
      CHECK (voucher_discount_points >= 0 AND voucher_discount_points <= 100000),
    ADD COLUMN IF NOT EXISTS net_paid_points integer
      CHECK (net_paid_points IS NULL OR net_paid_points >= 0);

  -- =========================================================================
  -- 2. AI Value-Add Governance (Default OFF), Team AI Policy & Cost Ledger
  -- =========================================================================
  CREATE TABLE IF NOT EXISTS duplex_ai_preferences (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    copilot_enabled boolean NOT NULL DEFAULT false,
    inbound_prewarm_enabled boolean NOT NULL DEFAULT false,
    monthly_ai_credits_cap integer NOT NULL DEFAULT 300 CHECK (monthly_ai_credits_cap BETWEEN 10 AND 100000),
    consent_version text,
    consented_at timestamptz,
    revoked_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  ALTER TABLE duplex_official_teams
    ADD COLUMN IF NOT EXISTS ai_policy text NOT NULL DEFAULT 'DISABLED'
      CHECK (ai_policy IN ('DISABLED', 'COPILOT_ONLY', 'COPILOT_AND_AUTOPILOT')),
    ADD COLUMN IF NOT EXISTS ai_daily_budget integer NOT NULL DEFAULT 500
      CHECK (ai_daily_budget BETWEEN 10 AND 100000);

  -- Append-only AI usage & cost accounting (NEVER stores raw SMS/MMS body text).
  CREATE TABLE IF NOT EXISTS duplex_ai_usage_ledger (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id),
    team_id uuid REFERENCES duplex_official_teams(id),
    lease_id uuid,
    feature text NOT NULL
      CHECK (feature IN ('SUMMARIZE', 'DRAFT', 'VISION', 'CALL_BRIEF', 'BATCH_REPLY', 'AUTOPILOT')),
    model text NOT NULL CHECK (char_length(trim(model)) BETWEEN 1 AND 80),
    input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    estimated_cost_micros integer NOT NULL DEFAULT 0 CHECK (estimated_cost_micros >= 0),
    filtered_sensitive_count integer NOT NULL DEFAULT 0 CHECK (filtered_sensitive_count >= 0),
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_ai_usage_ledger_user_time_idx
    ON duplex_ai_usage_ledger(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS duplex_ai_usage_ledger_team_time_idx
    ON duplex_ai_usage_ledger(team_id, created_at DESC)
    WHERE team_id IS NOT NULL;

  -- =========================================================================
  -- 3. Platform Admin Body-Inspection Explicit Authorization & Append-Only Audit
  -- =========================================================================
  CREATE TABLE IF NOT EXISTS duplex_admin_permissions (
    admin_user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    can_inspect_message_body boolean NOT NULL DEFAULT false,
    granted_by uuid REFERENCES users(id),
    reason text CHECK (reason IS NULL OR char_length(trim(reason)) BETWEEN 3 AND 240),
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  -- Append-only audit log for every authorized/denied admin message body inspection (NEVER stores SMS text).
  CREATE TABLE IF NOT EXISTS duplex_admin_body_access_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_id uuid NOT NULL REFERENCES users(id),
    target_type text NOT NULL CHECK (target_type IN ('OUTBOUND_MESSAGE', 'INBOUND_MESSAGE')),
    target_id uuid NOT NULL,
    lease_id uuid,
    subject_user_id uuid,
    ticket_ref text NOT NULL CHECK (char_length(trim(ticket_ref)) BETWEEN 4 AND 80),
    reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 8 AND 240),
    authorized boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_admin_body_access_logs_time_idx
    ON duplex_admin_body_access_logs(created_at DESC);
  CREATE INDEX IF NOT EXISTS duplex_admin_body_access_logs_target_idx
    ON duplex_admin_body_access_logs(target_type, target_id, created_at DESC);

  -- DB-level immutability triggers matching point_ledger / duplex_order_capabilities.
  DROP TRIGGER IF EXISTS duplex_ai_usage_ledger_append_only ON duplex_ai_usage_ledger;
  CREATE TRIGGER duplex_ai_usage_ledger_append_only
    BEFORE UPDATE OR DELETE ON duplex_ai_usage_ledger
    FOR EACH ROW EXECUTE FUNCTION reject_ownline_append_only_mutation();

  DROP TRIGGER IF EXISTS duplex_admin_body_access_logs_append_only ON duplex_admin_body_access_logs;
  CREATE TRIGGER duplex_admin_body_access_logs_append_only
    BEFORE UPDATE OR DELETE ON duplex_admin_body_access_logs
    FOR EACH ROW EXECUTE FUNCTION reject_ownline_append_only_mutation();

  -- =========================================================================
  -- 4. Runtime role grants (append-only protection on audit & usage ledgers)
  -- =========================================================================
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'duplex_app') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE
      duplex_voucher_campaigns,
      duplex_vouchers,
      duplex_voucher_redemptions,
      duplex_ai_preferences,
      duplex_admin_permissions
    TO duplex_app;
    GRANT SELECT, INSERT ON TABLE
      duplex_ai_usage_ledger,
      duplex_admin_body_access_logs
    TO duplex_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE
      duplex_ai_usage_ledger,
      duplex_admin_body_access_logs
    FROM duplex_app;
  END IF;
END
$duplex$;
