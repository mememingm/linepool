-- Duplex 5th capability tier: MMS_VOICE (MMS + audio/voice MMS) between MMS (image/text) and VOICE (+ SIP calling).
-- Also sets all 5 tiers purchasable at $0 initial surcharge for existing duplex shops so operators can test and adjust prices in /admin/tiers.
-- Strictly scoped to duplex (no-op on ownline). Expand-Contract safe: additive CHECK constraint widening only.
DO $duplex$
DECLARE
  rec record;
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN
    RETURN;
  END IF;

  -- Widen code/capability_tier CHECK constraints on duplex_capability_tiers, ownline_leases, and duplex_order_capabilities.
  FOR rec IN
    SELECT c.conrelid::regclass AS tbl, c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = current_schema()
      AND c.contype = 'c'
      AND t.relname IN ('duplex_capability_tiers', 'ownline_leases', 'duplex_order_capabilities')
      AND pg_get_constraintdef(c.oid) LIKE '%''MMS''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''VOICE''%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', rec.tbl, rec.conname);
  END LOOP;

  ALTER TABLE duplex_capability_tiers
    ADD CONSTRAINT duplex_capability_tiers_code_check
    CHECK (code IN ('RECEIVE','SEND','MMS','MMS_VOICE','VOICE'));

  ALTER TABLE ownline_leases
    ADD CONSTRAINT ownline_leases_capability_tier_check
    CHECK (capability_tier IN ('RECEIVE','SEND','MMS','MMS_VOICE','VOICE'));

  ALTER TABLE duplex_order_capabilities
    ADD CONSTRAINT duplex_order_capabilities_code_check
    CHECK (code IN ('RECEIVE','SEND','MMS','MMS_VOICE','VOICE'));

  -- Ensure every duplex shop has all 5 tiers configured, open for purchase at $0 initial surcharge (editable in /admin/tiers).
  INSERT INTO duplex_capability_tiers(shop_id, code, surcharge_per_30d, purchasable, sort, updated_at)
    SELECT s.id, t.code, t.surcharge, t.purchasable, t.sort, now()
    FROM shops s
    CROSS JOIN (VALUES
      ('RECEIVE',   0, true, 1),
      ('SEND',      0, true, 2),
      ('MMS',       0, true, 3),
      ('MMS_VOICE', 0, true, 4),
      ('VOICE',     0, true, 5)
    ) AS t(code, surcharge, purchasable, sort)
    WHERE s.site_id = 'duplex'
  ON CONFLICT (shop_id, code) DO UPDATE
    SET surcharge_per_30d = 0,
        purchasable = true,
        sort = EXCLUDED.sort,
        updated_at = now();
END
$duplex$;
