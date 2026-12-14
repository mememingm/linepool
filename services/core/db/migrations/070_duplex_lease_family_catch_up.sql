-- Duplex catch-up (2026-11-18): 068 (buyer API keys) and 069 (PC-aligned rental terms) were written OwnLine-only, and
-- 067 moved only OwnLine's shop defaults to cents. This migration gives Duplex the same schema and cent defaults.
-- LinePool, ONCE and OwnLine record it without schema changes.
DO $duplex$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN RETURN; END IF;

  -- 068: buyer keys belong to one account on one selling shop. Only the digest and display suffix are retained.
  CREATE TABLE ownline_buyer_api_keys (
    user_id uuid PRIMARY KEY REFERENCES users(id),
    shop_id uuid NOT NULL REFERENCES shops(id),
    key_hash bytea NOT NULL UNIQUE CHECK (octet_length(key_hash)=32),
    suffix text NOT NULL CHECK (length(suffix)=6),
    created_at timestamptz NOT NULL DEFAULT now()
  );
  ALTER TABLE ownline_forward_targets DROP CONSTRAINT ownline_forward_targets_content_mode_check;
  ALTER TABLE ownline_forward_targets ADD CONSTRAINT ownline_forward_targets_content_mode_check
    CHECK (content_mode IN ('CODE_ONLY','FULL') OR (channel='WEBHOOK' AND content_mode='EVENT'));

  -- 069: PC-aligned rental terms, same shape as OwnLine.
  CREATE TABLE ownline_shop_term_pricing (
    shop_id uuid PRIMARY KEY REFERENCES shops(id),
    min_list_days integer NOT NULL DEFAULT 3 CHECK (min_list_days BETWEEN 1 AND 30),
    pool_size integer CHECK (pool_size IS NULL OR pool_size BETWEEN 1 AND 1000),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE ownline_shop_term_tiers (
    shop_id uuid NOT NULL REFERENCES ownline_shop_term_pricing(shop_id),
    max_days integer NOT NULL CHECK (max_days BETWEEN 1 AND 30),
    points_price integer NOT NULL CHECK (points_price > 0),
    PRIMARY KEY (shop_id, max_days)
  );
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

  -- OwnLine priced its existing official shop inside 069. A fresh Duplex database has no shop yet, so the official shop
  -- gets the same tiers (3–10 days $1.99 / 11–20 $3.99 / 21–30 $5.49, delist under 3 days, pool 50) when it becomes
  -- official and active. Existing pricing rows are never overwritten.
  CREATE FUNCTION seed_duplex_official_term_pricing() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.site_id<>'duplex' OR NEW.kind<>'OFFICIAL' OR NEW.status<>'ACTIVE' THEN RETURN NEW; END IF;
    INSERT INTO ownline_shop_term_pricing(shop_id, min_list_days, pool_size) VALUES (NEW.id, 3, 50)
      ON CONFLICT (shop_id) DO NOTHING;
    INSERT INTO ownline_shop_term_tiers(shop_id, max_days, points_price)
      SELECT NEW.id, t.max_days, t.points_price FROM (VALUES (10, 199), (20, 399), (30, 549)) AS t(max_days, points_price)
      ON CONFLICT (shop_id, max_days) DO NOTHING;
    RETURN NEW;
  END $$;
  CREATE TRIGGER duplex_official_term_pricing_on_insert AFTER INSERT ON shops
    FOR EACH ROW EXECUTE FUNCTION seed_duplex_official_term_pricing();
  CREATE TRIGGER duplex_official_term_pricing_on_update AFTER UPDATE OF kind,status ON shops
    FOR EACH ROW EXECUTE FUNCTION seed_duplex_official_term_pricing();
  INSERT INTO ownline_shop_term_pricing(shop_id, min_list_days, pool_size)
    SELECT id, 3, 50 FROM shops WHERE site_id='duplex' AND kind='OFFICIAL' AND status='ACTIVE'
    ON CONFLICT (shop_id) DO NOTHING;
  INSERT INTO ownline_shop_term_tiers(shop_id, max_days, points_price)
    SELECT p.shop_id, t.max_days, t.points_price FROM ownline_shop_term_pricing p
    CROSS JOIN (VALUES (10, 199), (20, 399), (30, 549)) AS t(max_days, points_price)
    ON CONFLICT (shop_id, max_days) DO NOTHING;

  -- 067 left Duplex shop defaults in old points. Duplex now uses the same cent prices as OwnLine.
  -- The OwnLine branch is kept byte-for-byte equivalent to 067.
  CREATE OR REPLACE FUNCTION seed_ownline_shop_commerce_defaults() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.site_id NOT IN ('ownline','duplex') OR NEW.status<>'ACTIVE' THEN RETURN NEW; END IF;
    INSERT INTO ownline_shop_hold_plans(shop_id,days,points_price)
      VALUES(NEW.id,30,499),(NEW.id,90,1399) ON CONFLICT(shop_id,days) DO NOTHING;
    IF NEW.kind='OFFICIAL' THEN
      INSERT INTO ownline_shop_plans(shop_id,days,points_price)
        VALUES(NEW.id,90,1899),(NEW.id,180,3599),(NEW.id,365,6599) ON CONFLICT(shop_id,days) DO NOTHING;
    END IF;
    RETURN NEW;
  END $$;
END
$duplex$;
