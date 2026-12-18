-- NoonPing (duplex) Phase 1B:
-- 1. Independent MMS (+0.5U) and SIP Voice (+1.5U) hosting add-on entitlements decoupled from retail 5 tiers.
-- 2. Authoritative native carrier capability snapshot (US local data / MMS / Voice) with monotonic sync versioning.
-- 3. Multi-action hosting billing ledger support (INITIAL, RENEWAL, ADDON_MMS, ADDON_VOICE) without collisions.
-- 4. Inbound sync-plan bridge request replay protection.
-- Strictly scoped to SITE_ID=duplex; grants runtime role duplex_app automatically.
DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN
    RETURN;
  END IF;

  -- 1. Hosting add-on entitlements & native capability snapshot columns.
  ALTER TABLE duplex_usimbox_hosting_claims
    ADD COLUMN IF NOT EXISTS mms_purchased boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS voice_purchased boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS mms_paid_until timestamptz,
    ADD COLUMN IF NOT EXISTS voice_paid_until timestamptz,
    ADD COLUMN IF NOT EXISTS mms_renew_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS voice_renew_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS native_line_status text NOT NULL DEFAULT 'active',
    ADD COLUMN IF NOT EXISTS native_plan_code text,
    ADD COLUMN IF NOT EXISTS has_us_data_plan boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS has_active_us_data_addon boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS native_data_remaining_mb integer,
    ADD COLUMN IF NOT EXISTS native_data_source text NOT NULL DEFAULT 'NONE',
    ADD COLUMN IF NOT EXISTS native_mms_status text NOT NULL DEFAULT 'UNKNOWN',
    ADD COLUMN IF NOT EXISTS native_mms_reason text,
    ADD COLUMN IF NOT EXISTS native_voice_status text NOT NULL DEFAULT 'UNKNOWN',
    ADD COLUMN IF NOT EXISTS native_voice_reason text,
    ADD COLUMN IF NOT EXISTS native_sync_version bigint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS native_observed_at timestamptz,
    ADD COLUMN IF NOT EXISTS native_valid_until timestamptz;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'duplex_usimbox_hosting_claims'::regclass AND conname = 'duplex_hosting_native_data_source_check'
  ) THEN
    ALTER TABLE duplex_usimbox_hosting_claims
      ADD CONSTRAINT duplex_hosting_native_data_source_check
      CHECK (native_data_source IN ('PLAN', 'ADDON', 'NONE'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'duplex_usimbox_hosting_claims'::regclass AND conname = 'duplex_hosting_native_mms_status_check'
  ) THEN
    ALTER TABLE duplex_usimbox_hosting_claims
      ADD CONSTRAINT duplex_hosting_native_mms_status_check
      CHECK (native_mms_status IN ('SUPPORTED', 'UNSUPPORTED', 'UNKNOWN'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'duplex_usimbox_hosting_claims'::regclass AND conname = 'duplex_hosting_native_voice_status_check'
  ) THEN
    ALTER TABLE duplex_usimbox_hosting_claims
      ADD CONSTRAINT duplex_hosting_native_voice_status_check
      CHECK (native_voice_status IN ('SUPPORTED', 'UNSUPPORTED', 'UNKNOWN'));
  END IF;

  CREATE INDEX IF NOT EXISTS duplex_hosting_stale_snapshot_idx
    ON duplex_usimbox_hosting_claims (native_valid_until)
    WHERE status = 'DELIVERED';

  -- 2. Extend point_ledger so INITIAL, RENEWAL, ADDON_MMS, and ADDON_VOICE charges are independently idempotent per period.
  -- point_ledger is append-only (032 trigger forbids UPDATE), so historical rows stay NULL and constraints/indexes coalesce NULL.
  ALTER TABLE point_ledger
    ADD COLUMN IF NOT EXISTS hosting_charge_kind text;

  ALTER TABLE point_ledger
    DROP CONSTRAINT IF EXISTS point_ledger_order_reservation_shape,
    ADD CONSTRAINT point_ledger_order_reservation_shape CHECK (
      (hosting_claim_id IS NULL AND hosting_previous_paid_until IS NULL AND hosting_bonus_points IS NULL
        AND hosting_charge_kind IS NULL
        AND (type NOT IN ('ORDER_DEBIT','ORDER_RESERVE','ORDER_CAPTURE','ORDER_RELEASE','ORDER_REFUND')
          OR (reservation_id IS NOT NULL AND reference_id IS NOT NULL)))
      OR (hosting_claim_id IS NOT NULL AND reservation_id IS NULL AND reference_id IS NULL
        AND import_batch_id IS NULL AND type IN ('ORDER_RESERVE','ORDER_CAPTURE','ORDER_RELEASE')
        AND (hosting_previous_paid_until IS NULL OR isfinite(hosting_previous_paid_until))
        AND (hosting_charge_kind IS NULL OR hosting_charge_kind IN ('INITIAL','RENEWAL','ADDON_MMS','ADDON_VOICE'))
        AND hosting_bonus_points IS NOT NULL AND hosting_bonus_points BETWEEN 0 AND abs(frozen_delta::bigint))
    );

  DROP INDEX IF EXISTS point_ledger_hosting_period_action;
  CREATE UNIQUE INDEX point_ledger_hosting_period_action ON point_ledger (
    hosting_claim_id,
    COALESCE(hosting_charge_kind, CASE WHEN hosting_previous_paid_until IS NULL THEN 'INITIAL' ELSE 'RENEWAL' END),
    COALESCE(hosting_previous_paid_until, '-infinity'::timestamptz),
    (type='ORDER_RESERVE')
  ) WHERE hosting_claim_id IS NOT NULL;

  CREATE OR REPLACE FUNCTION guard_duplex_hosting_ledger() RETURNS trigger LANGUAGE plpgsql AS $guard$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM duplex_usimbox_hosting_claims WHERE id=NEW.hosting_claim_id AND user_id=NEW.user_id) THEN
      RAISE EXCEPTION 'Hosting charge must belong to the claim owner';
    END IF;
    IF NEW.type <> 'ORDER_RESERVE' AND NOT EXISTS (
      SELECT 1 FROM point_ledger r WHERE r.account_id=NEW.account_id AND r.type='ORDER_RESERVE'
        AND r.business_id=NEW.business_id AND r.hosting_claim_id=NEW.hosting_claim_id
        AND r.hosting_previous_paid_until IS NOT DISTINCT FROM NEW.hosting_previous_paid_until
        AND COALESCE(r.hosting_charge_kind, CASE WHEN r.hosting_previous_paid_until IS NULL THEN 'INITIAL' ELSE 'RENEWAL' END)
          = COALESCE(NEW.hosting_charge_kind, CASE WHEN NEW.hosting_previous_paid_until IS NULL THEN 'INITIAL' ELSE 'RENEWAL' END)
        AND r.frozen_delta::bigint = -NEW.frozen_delta::bigint AND r.hosting_bonus_points=NEW.hosting_bonus_points
    ) THEN
      RAISE EXCEPTION 'Hosting settlement must match the original reservation';
    END IF;
    RETURN NEW;
  END $guard$;

  -- 3. Inbound USIMBox -> NoonPing bridge request replay protection.
  CREATE TABLE IF NOT EXISTS duplex_hosting_bridge_requests (
    request_id uuid PRIMARY KEY,
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX IF NOT EXISTS duplex_hosting_bridge_requests_expiry
    ON duplex_hosting_bridge_requests (expires_at);

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'duplex_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE duplex_hosting_bridge_requests TO duplex_app;
  END IF;

  -- Mark pre-Phase-1B SMS-only hosted leases so SIP revocation sweep only targets hosted leases that had voice granted/bound.
  UPDATE ownline_leases l
     SET sip_revoked_at = clock_timestamp(),
         sip_revoke_outcome = COALESCE(l.sip_revoke_outcome, 'NO_VOICE_GRANTED')
   WHERE l.lease_source = 'USIMBOX_HOSTING'
     AND l.sip_revoked_at IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM duplex_usimbox_hosting_claims h
       WHERE h.lease_id = l.id AND h.voice_purchased = true
     );
END $duplex$;
