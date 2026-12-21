-- Cloud hosting write-stage telemetry (fast sync + 5-step progress) & USIMBox first-month cash prepay settlement.
-- Strictly scoped to SITE_ID=duplex (zero columns leaked onto ownline).
-- Next migration after 103_duplex_phase3_vouchers_and_ai_governance.sql (verified across all workspaces).
DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN
    RETURN;
  END IF;

  ALTER TABLE duplex_usimbox_hosting_claims
    ADD COLUMN IF NOT EXISTS pc_write_stage text
      CHECK (pc_write_stage IS NULL OR pc_write_stage IN ('QUEUED', 'WRITING', 'ACTIVATING', 'DELIVERED', 'FAILED', 'RELEASED')),
    ADD COLUMN IF NOT EXISTS pc_stage_updated_at timestamptz,
    ADD COLUMN IF NOT EXISTS usimbox_prepaid_points integer NOT NULL DEFAULT 0
      CHECK (usimbox_prepaid_points >= 0 AND usimbox_prepaid_points <= 100000),
    ADD COLUMN IF NOT EXISTS usimbox_prepay_ref text;

  CREATE INDEX IF NOT EXISTS duplex_hosting_claims_prepay_idx
    ON duplex_usimbox_hosting_claims(usimbox_prepay_ref)
    WHERE usimbox_prepay_ref IS NOT NULL;
END
$duplex$;
