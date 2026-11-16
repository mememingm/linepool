-- OwnLine agent self-service shops, shop plans, listings, scoped buyers, grants, assets and domains.
-- Applies only when app.site_id='ownline'; in LinePool and ONCE this migration is recorded but changes nothing.
-- AGENTS.md guard rule: when replacing guard_shop or orders_product_shape, preserve the LP/ONCE branches below verbatim
-- and preserve the OwnLine branch; later migrations must retain these guards or restore them conditionally.
DO $ownline$
BEGIN
IF current_setting('app.site_id', true) IS DISTINCT FROM 'ownline' THEN RETURN; END IF;

CREATE OR REPLACE FUNCTION guard_shop() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Shop history is immutable'; END IF;
  IF TG_OP='UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.site_id IS DISTINCT FROM OLD.site_id
    OR (NEW.kind IS DISTINCT FROM OLD.kind AND NOT (OLD.site_id='ownline' AND NEW.site_id='ownline'
      AND OLD.kind IN ('OFFICIAL','AGENT') AND NEW.kind IN ('OFFICIAL','AGENT')))
    OR NEW.agent_id IS DISTINCT FROM OLD.agent_id OR NEW.connection_id IS DISTINCT FROM OLD.connection_id
    OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (OLD.status='SUSPENDED' AND NEW.status<>'SUSPENDED')) THEN
    RAISE EXCEPTION 'Shop identity is immutable and a suspended shop cannot reopen'; END IF;
  IF NOT EXISTS(SELECT 1 FROM upstream_accounts a JOIN agents g ON g.id=a.agent_id
    WHERE a.id=NEW.connection_id AND a.agent_id=NEW.agent_id AND a.owner_kind='AGENT' AND a.storefront_id=NEW.site_id
      AND NOT a.historical_only
      AND (a.provider='pingcode' OR (NEW.site_id='ownline' AND a.provider='pingcode-mock'))) THEN
    RAISE EXCEPTION 'A shop must use its own agent''s real PinClode connection on the same site'; END IF;
  IF TG_OP='INSERT' AND NOT (
    EXISTS(SELECT 1 FROM users WHERE id=NEW.created_by AND role='ADMIN' AND account_status='ACTIVE')
    OR (NEW.site_id='ownline' AND NEW.kind='AGENT' AND EXISTS(
      SELECT 1 FROM agents WHERE id=NEW.agent_id AND user_id=NEW.created_by))) THEN
    RAISE EXCEPTION 'Only an active administrator or the OwnLine agent can open a shop'; END IF;
  RETURN NEW;
END $$;

CREATE UNIQUE INDEX shops_one_active_ownline_shop_per_agent ON shops(agent_id)
  WHERE site_id='ownline' AND status='ACTIVE';

CREATE TABLE ownline_plan_durations (
  days integer PRIMARY KEY CHECK (days BETWEEN 1 AND 365),
  enabled boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ownline_plan_durations(days,enabled) VALUES (30,true),(60,false),(90,false);

CREATE TABLE ownline_shop_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  days integer NOT NULL REFERENCES ownline_plan_durations(days),
  points_price integer NOT NULL CHECK (points_price > 0),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, days)
);
CREATE FUNCTION guard_ownline_shop_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Shop plan history cannot be deleted'; END IF;
  IF TG_OP='UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
    OR NEW.days IS DISTINCT FROM OLD.days
    OR (NEW.points_price IS DISTINCT FROM OLD.points_price AND NEW.version IS DISTINCT FROM OLD.version+1)) THEN
    RAISE EXCEPTION 'Shop plan identity and days are immutable; price changes require the next version'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ownline_shop_plan_guard BEFORE UPDATE OR DELETE ON ownline_shop_plans
  FOR EACH ROW EXECUTE FUNCTION guard_ownline_shop_plan();
INSERT INTO ownline_shop_plans(shop_id,days,points_price)
  SELECT s.id,30,p.points_price FROM shops s
  JOIN lease_plans p ON p.storefront_id='ownline' AND p.days=30
  WHERE s.site_id='ownline' AND s.status='ACTIVE';

CREATE TABLE ownline_order_plans (
  order_id uuid PRIMARY KEY REFERENCES orders(id),
  shop_id uuid NOT NULL REFERENCES shops(id),
  shop_plan_id uuid NOT NULL REFERENCES ownline_shop_plans(id),
  plan_version integer NOT NULL,
  days integer NOT NULL CHECK (days BETWEEN 1 AND 365),
  points_price integer NOT NULL CHECK (points_price > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION reject_ownline_append_only_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER ownline_order_plan_append_only BEFORE UPDATE OR DELETE ON ownline_order_plans
  FOR EACH ROW EXECUTE FUNCTION reject_ownline_append_only_mutation();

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
      OR (operation_kind='SMS_PACK' AND lease_plan_id IS NULL AND duration_days IS NULL)))) IS TRUE);

ALTER TABLE ownline_lease_periods DROP CONSTRAINT ownline_lease_periods_days_check;
ALTER TABLE ownline_lease_periods ADD CONSTRAINT ownline_lease_periods_days_check CHECK (days BETWEEN 1 AND 365);

CREATE TABLE ownline_number_listings (
  number_id uuid PRIMARY KEY REFERENCES phone_numbers(id),
  shop_id uuid NOT NULL REFERENCES shops(id),
  listed boolean NOT NULL DEFAULT false,
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION guard_ownline_number_listing() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE shop_connection uuid; number_connection uuid;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Number listing history cannot be deleted'; END IF;
  IF TG_OP='UPDATE' AND (NEW.number_id IS DISTINCT FROM OLD.number_id OR NEW.shop_id IS DISTINCT FROM OLD.shop_id) THEN
    RAISE EXCEPTION 'Number listing identity is immutable'; END IF;
  SELECT connection_id INTO shop_connection FROM shops WHERE id=NEW.shop_id;
  SELECT upstream_account_id INTO number_connection FROM phone_numbers WHERE id=NEW.number_id;
  IF shop_connection IS DISTINCT FROM number_connection THEN
    RAISE EXCEPTION 'Listed number must use the shop connection'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ownline_number_listing_guard BEFORE INSERT OR UPDATE OR DELETE ON ownline_number_listings
  FOR EACH ROW EXECUTE FUNCTION guard_ownline_number_listing();
INSERT INTO ownline_number_listings(number_id,shop_id,listed,updated_by)
  SELECT n.id,s.id,true,s.created_by FROM phone_numbers n
  JOIN shops s ON s.connection_id=n.upstream_account_id
  WHERE s.site_id='ownline' AND s.status='ACTIVE';

ALTER TABLE users ADD COLUMN shop_id uuid REFERENCES shops(id);
ALTER TABLE users ADD CONSTRAINT users_shop_scope_shape
  CHECK (shop_id IS NULL OR (auth_kind='LOCAL' AND role='USER'));
CREATE INDEX users_shop ON users(shop_id) WHERE shop_id IS NOT NULL;
CREATE FUNCTION guard_user_shop_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.shop_id IS DISTINCT FROM OLD.shop_id THEN RAISE EXCEPTION 'User shop scope is immutable after creation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_shop_identity_guard BEFORE UPDATE OF shop_id ON users
  FOR EACH ROW EXECUTE FUNCTION guard_user_shop_identity();

CREATE TABLE ownline_agent_point_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  buyer_user_id uuid NOT NULL REFERENCES users(id),
  ledger_id uuid NOT NULL UNIQUE REFERENCES point_ledger(id),
  delta integer NOT NULL CHECK (delta <> 0),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 2 AND 200),
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (actor_user_id, idempotency_key)
);
CREATE FUNCTION guard_ownline_agent_point_grant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Agent point grant records are append-only'; END IF;
  IF NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.buyer_user_id AND shop_id=NEW.shop_id) THEN
    RAISE EXCEPTION 'Point grant buyer must belong to the grant shop'; END IF;
  IF NOT EXISTS(SELECT 1 FROM shops s JOIN agents a ON a.id=s.agent_id
    WHERE s.id=NEW.shop_id AND a.user_id=NEW.actor_user_id) THEN
    RAISE EXCEPTION 'Point grant actor must be the shop agent'; END IF;
  IF NOT EXISTS(SELECT 1 FROM point_ledger l
    WHERE l.id=NEW.ledger_id AND l.user_id=NEW.buyer_user_id AND l.delta=NEW.delta) THEN
    RAISE EXCEPTION 'Point grant ledger entry must match the buyer and delta'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ownline_agent_point_grant_guard BEFORE INSERT OR UPDATE OR DELETE ON ownline_agent_point_grants
  FOR EACH ROW EXECUTE FUNCTION guard_ownline_agent_point_grant();

CREATE TABLE ownline_shop_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  kind text NOT NULL CHECK (kind IN ('LOGO','FAVICON')),
  content_type text NOT NULL CHECK (content_type IN ('image/png','image/jpeg','image/webp','image/x-icon')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 524288),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER ownline_shop_asset_append_only BEFORE UPDATE OR DELETE ON ownline_shop_assets
  FOR EACH ROW EXECUTE FUNCTION reject_ownline_append_only_mutation();
ALTER TABLE ownline_shop_profiles
  ADD COLUMN brand_color text CHECK (brand_color ~ '^#[0-9a-f]{6}$'),
  ADD COLUMN logo_asset_id uuid REFERENCES ownline_shop_assets(id),
  ADD COLUMN favicon_asset_id uuid REFERENCES ownline_shop_assets(id);
CREATE FUNCTION guard_ownline_shop_profile_assets() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.logo_asset_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM ownline_shop_assets
    WHERE id=NEW.logo_asset_id AND shop_id=NEW.shop_id AND kind='LOGO') THEN
    RAISE EXCEPTION 'Shop logo must reference a LOGO asset owned by the same shop'; END IF;
  IF NEW.favicon_asset_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM ownline_shop_assets
    WHERE id=NEW.favicon_asset_id AND shop_id=NEW.shop_id AND kind='FAVICON') THEN
    RAISE EXCEPTION 'Shop favicon must reference a FAVICON asset owned by the same shop'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ownline_shop_profile_asset_guard BEFORE INSERT OR UPDATE ON ownline_shop_profiles
  FOR EACH ROW EXECUTE FUNCTION guard_ownline_shop_profile_assets();

CREATE TABLE ownline_shop_domains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  hostname text NOT NULL UNIQUE CHECK (hostname = lower(hostname) AND hostname ~ '^[a-z0-9.-]{3,253}$' AND hostname !~ '\.$'),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','VERIFIED','ACTIVE','REDIRECTING','DISABLED')),
  is_primary boolean NOT NULL DEFAULT false,
  verification_token_hash text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  activated_at timestamptz,
  redirect_until timestamptz,
  disabled_at timestamptz,
  CHECK ((status NOT IN ('VERIFIED','ACTIVE','REDIRECTING') OR verified_at IS NOT NULL)
    AND (status<>'ACTIVE' OR activated_at IS NOT NULL)
    AND (status<>'REDIRECTING' OR redirect_until IS NOT NULL)
    AND (status<>'DISABLED' OR disabled_at IS NOT NULL)
    AND (NOT is_primary OR status='ACTIVE'))
);
CREATE UNIQUE INDEX ownline_shop_domains_one_primary_active
  ON ownline_shop_domains(shop_id) WHERE status='ACTIVE' AND is_primary;
CREATE FUNCTION guard_ownline_shop_domain() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Shop domains are permanently reserved'; END IF;
  IF TG_OP='UPDATE' THEN
    IF NEW.hostname IS DISTINCT FROM OLD.hostname OR NEW.shop_id IS DISTINCT FROM OLD.shop_id THEN
      RAISE EXCEPTION 'Shop domain hostname and ownership are immutable'; END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status<>'DISABLED'
      AND NOT ((OLD.status='PENDING' AND NEW.status='VERIFIED')
        OR (OLD.status='VERIFIED' AND NEW.status='ACTIVE')
        OR (OLD.status='ACTIVE' AND NEW.status='REDIRECTING')
        OR (OLD.status='REDIRECTING' AND NEW.status='DISABLED')) THEN
      RAISE EXCEPTION 'Shop domain status must advance one step or be disabled'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ownline_shop_domain_guard BEFORE UPDATE OR DELETE ON ownline_shop_domains
  FOR EACH ROW EXECUTE FUNCTION guard_ownline_shop_domain();

END $ownline$;
