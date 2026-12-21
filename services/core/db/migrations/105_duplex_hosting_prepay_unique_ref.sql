-- Enforce 1:1 uniqueness and non-empty reference invariant on USIMBox first-month cash prepay settlements.
-- Strictly scoped to SITE_ID=duplex (zero impact on ownline).
-- Next migration after 104_duplex_hosting_stage_and_prepay.sql.
DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'duplex_hosting_claims_prepay_ref_chk'
       AND conrelid = 'duplex_usimbox_hosting_claims'::regclass
  ) THEN
    ALTER TABLE duplex_usimbox_hosting_claims
      ADD CONSTRAINT duplex_hosting_claims_prepay_ref_chk
      CHECK (usimbox_prepaid_points = 0 OR (usimbox_prepay_ref IS NOT NULL AND length(trim(usimbox_prepay_ref)) > 0));
  END IF;

  DROP INDEX IF EXISTS duplex_hosting_claims_prepay_idx;
  CREATE UNIQUE INDEX IF NOT EXISTS duplex_hosting_claims_prepay_ref_uidx
    ON duplex_usimbox_hosting_claims(usimbox_prepay_ref)
    WHERE usimbox_prepay_ref IS NOT NULL;
END
$duplex$;
