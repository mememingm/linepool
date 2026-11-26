-- PC-aligned rental terms (2026-11-18, official shop first).
-- A shop with a row in ownline_shop_term_pricing sells a number's remaining PC days as the first period, priced by
-- tier, optionally plus one of its regular plans; the buyer's lease never outlives the PC period it was sold from.
-- Shops without a row keep the fixed-duration plans. No existing table, function or order shape is changed.
DO $ownline$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'ownline' THEN RETURN; END IF;

  CREATE TABLE ownline_shop_term_pricing (
    shop_id uuid PRIMARY KEY REFERENCES shops(id),
    min_list_days integer NOT NULL DEFAULT 3 CHECK (min_list_days BETWEEN 1 AND 30),
    pool_size integer CHECK (pool_size IS NULL OR pool_size BETWEEN 1 AND 1000),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  -- A tier covers remaining days above the previous tier's max_days (or min_list_days) up to its own max_days.
  CREATE TABLE ownline_shop_term_tiers (
    shop_id uuid NOT NULL REFERENCES ownline_shop_term_pricing(shop_id),
    max_days integer NOT NULL CHECK (max_days BETWEEN 1 AND 30),
    points_price integer NOT NULL CHECK (points_price > 0),
    PRIMARY KEY (shop_id, max_days)
  );

  -- How a PC-aligned rental was priced: first period (remaining PC days) plus an optional regular plan.
  CREATE TABLE ownline_order_terms (
    order_id uuid PRIMARY KEY REFERENCES orders(id),
    shop_id uuid NOT NULL REFERENCES shops(id),
    lease_id uuid NOT NULL REFERENCES ownline_leases(id),
    first_days integer NOT NULL CHECK (first_days BETWEEN 1 AND 365),
    first_points integer NOT NULL CHECK (first_points > 0),
    add_days integer NOT NULL DEFAULT 0 CHECK (add_days BETWEEN 0 AND 365),
    add_points integer NOT NULL DEFAULT 0 CHECK (add_points >= 0),
    pricing_version integer NOT NULL,
    pc_expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((add_days = 0) = (add_points = 0))
  );
  CREATE INDEX ownline_order_terms_shop ON ownline_order_terms(shop_id, created_at DESC);
  CREATE TRIGGER ownline_order_terms_append_only BEFORE UPDATE OR DELETE ON ownline_order_terms
    FOR EACH ROW EXECUTE FUNCTION reject_ownline_append_only_mutation();

  -- Official shop: 3–10 days $1.99, 11–20 days $3.99, 21–30 days $5.49; delist under 3 days; 50 numbers on sale.
  INSERT INTO ownline_shop_term_pricing(shop_id, min_list_days, pool_size)
    SELECT id, 3, 50 FROM shops WHERE site_id='ownline' AND kind='OFFICIAL'
    ON CONFLICT (shop_id) DO NOTHING;
  INSERT INTO ownline_shop_term_tiers(shop_id, max_days, points_price)
    SELECT p.shop_id, t.max_days, t.points_price FROM ownline_shop_term_pricing p
    CROSS JOIN (VALUES (10, 199), (20, 399), (30, 549)) AS t(max_days, points_price)
    ON CONFLICT (shop_id, max_days) DO NOTHING;
END
$ownline$;
