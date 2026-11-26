-- Lease-family reference data: the US region that real PC number snapshots reference (PC_NUMBER_REGION=us).
-- Previously only db/ownline-seed.ts inserted it, so any unseeded database (a fresh sandbox or production)
-- failed every snapshot on phone_numbers_region_id_fkey. Values match the seed; existing rows are untouched.
DO $ownline$
BEGIN
  IF COALESCE(current_setting('app.site_id', true),'') NOT IN ('ownline','duplex') THEN
    RETURN;
  END IF;

  INSERT INTO regions(id,name,english,prefix,area) VALUES('us','美国','United States','+1','北美')
    ON CONFLICT(id) DO NOTHING;
END
$ownline$;
