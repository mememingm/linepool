-- Lease-family hold extensions and long rental plan defaults.
-- Applies to OwnLine and Duplex only; LinePool and ONCE record this migration without schema changes.
DO $ownline$
BEGIN
IF COALESCE(current_setting('app.site_id', true),'') NOT IN ('ownline','duplex') THEN RETURN; END IF;

CREATE TABLE ownline_hold_durations (
  days integer PRIMARY KEY CHECK (days BETWEEN 1 AND 365),
  enabled boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ownline_hold_durations(days,enabled,sort_order) VALUES (30,true,30),(90,true,90),(180,false,180);

CREATE TABLE ownline_shop_hold_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  days integer NOT NULL REFERENCES ownline_hold_durations(days),
  points_price integer NOT NULL CHECK (points_price > 0),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, days)
);
CREATE FUNCTION guard_ownline_shop_hold_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Shop hold plan history cannot be deleted'; END IF;
  IF TG_OP='UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
    OR NEW.days IS DISTINCT FROM OLD.days
    OR (NEW.points_price IS DISTINCT FROM OLD.points_price AND NEW.version IS DISTINCT FROM OLD.version+1)) THEN
    RAISE EXCEPTION 'Shop hold plan identity and days are immutable; price changes require the next version'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ownline_shop_hold_plan_guard BEFORE UPDATE OR DELETE ON ownline_shop_hold_plans
  FOR EACH ROW EXECUTE FUNCTION guard_ownline_shop_hold_plan();
INSERT INTO ownline_shop_hold_plans(shop_id,days,points_price)
  SELECT s.id,defaults.days,defaults.points_price FROM shops s
  CROSS JOIN (VALUES (30,60),(90,150)) AS defaults(days,points_price)
  WHERE s.site_id IN ('ownline','duplex') AND s.status='ACTIVE';

CREATE TABLE ownline_order_hold_plans (
  order_id uuid PRIMARY KEY REFERENCES orders(id),
  shop_id uuid NOT NULL REFERENCES shops(id),
  shop_hold_plan_id uuid NOT NULL REFERENCES ownline_shop_hold_plans(id),
  lease_id uuid NOT NULL REFERENCES ownline_leases(id),
  plan_version integer NOT NULL CHECK (plan_version > 0),
  days integer NOT NULL CHECK (days BETWEEN 1 AND 365),
  points_price integer NOT NULL CHECK (points_price > 0),
  hold_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION guard_ownline_order_hold_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'OwnLine hold order snapshots are append-only'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM orders o
    JOIN ownline_leases l ON l.id=NEW.lease_id
    JOIN ownline_shop_hold_plans p ON p.id=NEW.shop_hold_plan_id
    JOIN shops s ON s.id=NEW.shop_id AND s.site_id IN ('ownline','duplex')
    WHERE o.id=NEW.order_id AND o.product_type='OWNLINE' AND o.sales_storefront_id=s.site_id
      AND o.operation_kind='HOLD_EXTEND' AND o.lease_id IS NULL
      AND o.user_id=l.user_id AND o.target_number_id=l.number_id AND l.shop_id=NEW.shop_id
      AND l.status IN ('ACTIVE','HELD') AND l.hold_until>now()
      AND o.duration_days=NEW.days AND o.quote_version=NEW.plan_version AND o.total_points=NEW.points_price
      AND p.shop_id=NEW.shop_id AND p.days=NEW.days AND p.points_price=NEW.points_price AND p.version=NEW.plan_version
      AND NEW.hold_until=l.hold_until AND NEW.hold_until>=l.expires_at
  ) THEN RAISE EXCEPTION 'OwnLine hold order snapshot must match its order, lease, and quoted plan'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ownline_order_hold_plan_guard BEFORE INSERT OR UPDATE OR DELETE ON ownline_order_hold_plans
  FOR EACH ROW EXECUTE FUNCTION guard_ownline_order_hold_plan();

-- The official shop defaults stay hidden until an administrator enables each duration.
INSERT INTO ownline_plan_durations(days,enabled,sort_order) VALUES (180,false,180),(365,false,365)
  ON CONFLICT(days) DO NOTHING;
INSERT INTO ownline_shop_plans(shop_id,days,points_price)
  SELECT s.id,defaults.days,defaults.points_price FROM shops s
  CROSS JOIN (VALUES (90,540),(180,1020),(365,1920)) AS defaults(days,points_price)
  WHERE s.site_id IN ('ownline','duplex') AND s.kind='OFFICIAL' AND s.status='ACTIVE'
  ON CONFLICT(shop_id,days) DO NOTHING;
CREATE FUNCTION seed_ownline_shop_commerce_defaults() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.site_id NOT IN ('ownline','duplex') OR NEW.status<>'ACTIVE' THEN RETURN NEW; END IF;
  INSERT INTO ownline_shop_hold_plans(shop_id,days,points_price)
    VALUES(NEW.id,30,60),(NEW.id,90,150) ON CONFLICT(shop_id,days) DO NOTHING;
  IF NEW.kind='OFFICIAL' THEN
    INSERT INTO ownline_shop_plans(shop_id,days,points_price)
      VALUES(NEW.id,90,540),(NEW.id,180,1020),(NEW.id,365,1920) ON CONFLICT(shop_id,days) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ownline_shop_commerce_defaults_on_insert AFTER INSERT ON shops
  FOR EACH ROW EXECUTE FUNCTION seed_ownline_shop_commerce_defaults();
CREATE TRIGGER ownline_shop_commerce_defaults_on_update AFTER UPDATE OF kind,status ON shops
  FOR EACH ROW EXECUTE FUNCTION seed_ownline_shop_commerce_defaults();

ALTER TABLE orders DROP CONSTRAINT orders_product_shape;
ALTER TABLE orders ADD CONSTRAINT orders_product_shape CHECK((
  (product_type='SMS_CODE' AND operation_kind='PURCHASE' AND settlement_type='POINTS'
    AND sales_storefront_id='linepool' AND service IS NOT NULL AND plan IS NOT NULL
    AND ((receiving_mode='HOSTED' AND duration_days IN (7,30) AND window_minutes IS NULL)
      OR (receiving_mode='ONE_TIME' AND duration_days IS NULL AND window_minutes=15 AND quantity=1))
    AND lease_id IS NULL AND lease_plan_id IS NULL AND target_number_id IS NULL)
  OR (product_type='NUMBER_LEASE' AND sales_storefront_id='once' AND quantity=1
    AND service IS NULL AND plan IS NULL AND target_number_id IS NOT NULL AND number_snapshot IS NOT NULL
    AND operation_kind IN ('RENT','RENEW','ADMIN_ASSIGN','ADMIN_EXTEND')
    AND (operation_kind IN ('RENT','ADMIN_ASSIGN') OR lease_id IS NOT NULL)
    AND (lease_plan_id IS NOT NULL OR operation_kind='ADMIN_EXTEND' OR settlement_type='HISTORICAL_NON_POINT')
    AND (settlement_type<>'POINTS' OR (operation_kind IN ('RENT','RENEW') AND quote_version IS NOT NULL
      AND amount_minor IS NOT NULL AND currency IS NOT NULL)) AND duration_days BETWEEN 1 AND 365)
  OR (product_type='OWNLINE' AND sales_storefront_id='ownline' AND quantity=1 AND settlement_type='POINTS'
    AND service IS NULL AND plan IS NULL AND lease_id IS NULL AND target_number_id IS NOT NULL AND number_snapshot IS NOT NULL
    AND receiving_mode='HOSTED' AND window_minutes IS NULL AND shop_id IS NULL AND shop_product_id IS NULL
    AND ((operation_kind IN ('RENT','RENEW') AND quote_version IS NOT NULL AND duration_days BETWEEN 1 AND 365)
      OR (operation_kind='HOLD_EXTEND' AND quote_version IS NOT NULL AND duration_days BETWEEN 1 AND 365)
      OR (operation_kind='SMS_PACK' AND lease_plan_id IS NULL AND duration_days IS NULL)))
  OR (product_type='OWNLINE' AND sales_storefront_id='duplex' AND quantity=1 AND settlement_type='POINTS'
    AND service IS NULL AND plan IS NULL AND lease_id IS NULL AND target_number_id IS NOT NULL AND number_snapshot IS NOT NULL
    AND receiving_mode='HOSTED' AND window_minutes IS NULL AND shop_id IS NULL AND shop_product_id IS NULL
    AND ((operation_kind IN ('RENT','RENEW') AND quote_version IS NOT NULL AND duration_days BETWEEN 1 AND 365)
      OR (operation_kind='HOLD_EXTEND' AND quote_version IS NOT NULL AND duration_days BETWEEN 1 AND 365)
      OR (operation_kind='SMS_PACK' AND lease_plan_id IS NULL AND duration_days IS NULL)))) IS TRUE);

END $ownline$;
