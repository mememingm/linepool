-- NoonPing (duplex) Phase 1A pool separation:
-- 1. Explicit upstream connection purpose (RETAIL_OFFICIAL / USIMBOX_HOSTING / B2B_TEAM), nullable for unknown.
-- 2. Conservative backfill: only connections proven to be the active/suspended official retail shop with no hosting/team usage.
-- 3. DB guards: unknown/hosted/team connections never sale-enabled or listed; retail holds, purchases, renewals,
--    hold extensions, capability upgrades and SMS packs only attach to explicitly retail official connections and
--    retail leases; hosting leases cannot be swapped into retail ownership or released through retail release records.
-- Strictly scoped to SITE_ID=duplex; preserves OwnLine branches and existing migration history.
DO $duplex$
DECLARE
  constraint_name text;
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN
    RETURN;
  END IF;

  -- 1. Expand: nullable first so unknown existing connections can be reviewed explicitly.
  ALTER TABLE upstream_accounts
    ADD COLUMN IF NOT EXISTS connection_purpose text;

  SELECT conname INTO constraint_name FROM pg_constraint
    WHERE conrelid = 'upstream_accounts'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%connection_purpose%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE upstream_accounts DROP CONSTRAINT %I', constraint_name);
  END IF;
  ALTER TABLE upstream_accounts
    ADD CONSTRAINT upstream_accounts_connection_purpose_check
    CHECK (connection_purpose IS NULL OR connection_purpose IN ('RETAIL_OFFICIAL', 'USIMBOX_HOSTING', 'B2B_TEAM'));

  -- 2. Safe explicit backfill: one validated official retail shop connection on duplex, with no hosting or team usage.
  -- Hosting, team and unclassified connections remain NULL until explicitly verified; unknown never sells.
  UPDATE upstream_accounts a
  SET connection_purpose = 'RETAIL_OFFICIAL'
  WHERE a.storefront_id = 'duplex'
    AND a.owner_kind = 'AGENT'
    AND a.agent_id IS NOT NULL
    AND NOT a.historical_only
    AND a.provider IN ('pingcode', 'pingcode-mock')
    AND a.connection_purpose IS NULL
    AND EXISTS (
      SELECT 1 FROM shops s
      WHERE s.connection_id = a.id AND s.site_id = 'duplex' AND s.kind = 'OFFICIAL'
        AND s.status IN ('ACTIVE', 'SUSPENDED')
    )
    AND NOT EXISTS (SELECT 1 FROM duplex_usimbox_hosting_claims c WHERE c.connection_id = a.id)
    AND NOT EXISTS (
      SELECT 1 FROM ownline_leases l JOIN phone_numbers n ON n.id = l.number_id
      WHERE n.upstream_account_id = a.id AND l.lease_source = 'USIMBOX_HOSTING'
    )
    AND NOT EXISTS (
      SELECT 1 FROM ownline_leases l
      WHERE l.lease_source = 'TEAM_ASSIGN'
        AND l.shop_id IN (SELECT s.id FROM shops s WHERE s.connection_id = a.id)
    )
    AND NOT EXISTS (
      SELECT 1 FROM duplex_team_members tm
      WHERE tm.agent_id = a.agent_id AND tm.member_status = 'ACTIVE'
    );

  -- 3. Clean existing exposure: only backfilled retail official connections may keep sale_enabled / active listings.
  UPDATE phone_numbers n
  SET sale_enabled = false
  FROM upstream_accounts a
  WHERE a.id = n.upstream_account_id
    AND a.storefront_id = 'duplex'
    AND a.connection_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL'
    AND n.sale_enabled;

  UPDATE ownline_number_listings li
  SET listed = false, updated_at = now()
  WHERE li.listed
    AND EXISTS (
      SELECT 1 FROM phone_numbers n JOIN upstream_accounts a ON a.id = n.upstream_account_id
      WHERE n.id = li.number_id AND a.storefront_id = 'duplex'
        AND a.connection_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL'
    );

  -- 4. Shared listing guard: keep all existing OwnLine/Duplex branch behavior, add Duplex retail purpose check.
  CREATE OR REPLACE FUNCTION guard_ownline_number_listing() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    shop_connection uuid;
    number_connection uuid;
    shop_site text;
    shop_kind text;
    v_purpose text;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      IF COALESCE(current_setting('ownline.admin_number_rehome', true), '') = 'on' THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'Number listing history cannot be deleted';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW.number_id IS DISTINCT FROM OLD.number_id
      OR (NEW.shop_id IS DISTINCT FROM OLD.shop_id
        AND COALESCE(current_setting('ownline.admin_number_rehome', true), '') <> 'on')) THEN
      RAISE EXCEPTION 'Number listing identity is immutable';
    END IF;
    SELECT connection_id, site_id, kind INTO shop_connection, shop_site, shop_kind
      FROM shops WHERE id = NEW.shop_id;
    SELECT upstream_account_id INTO number_connection FROM phone_numbers WHERE id = NEW.number_id;
    IF shop_connection IS DISTINCT FROM number_connection THEN
      RAISE EXCEPTION 'Listed number must use the shop connection';
    END IF;
    IF NEW.listed AND shop_site = 'duplex' THEN
      SELECT a.connection_purpose INTO v_purpose FROM upstream_accounts a WHERE a.id = number_connection;
      IF shop_kind IS DISTINCT FROM 'OFFICIAL' OR v_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL' THEN
        RAISE EXCEPTION 'Only explicitly retail official numbers can be listed';
      END IF;
    END IF;
    RETURN NEW;
  END $$;

  -- 5. Only explicitly retail connections may enable sale on a number. New/unknown connections fail closed.
  CREATE OR REPLACE FUNCTION guard_duplex_sale_purpose() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE v_purpose text;
  BEGIN
    IF NEW.sale_enabled THEN
      SELECT a.connection_purpose INTO v_purpose FROM upstream_accounts a WHERE a.id = NEW.upstream_account_id;
      IF v_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL' THEN
        IF TG_OP = 'UPDATE' AND OLD.sale_enabled IS NOT TRUE THEN
          RAISE EXCEPTION 'Only explicitly retail official connections can enable sale';
        END IF;
        NEW.sale_enabled := false;
      END IF;
    END IF;
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS phone_numbers_duplex_sale_purpose_guard ON phone_numbers;
  CREATE TRIGGER phone_numbers_duplex_sale_purpose_guard
    BEFORE INSERT OR UPDATE OF sale_enabled, upstream_account_id ON phone_numbers
    FOR EACH ROW EXECUTE FUNCTION guard_duplex_sale_purpose();

  -- 6. Lease ownership is immutable and must match the connection pool + selling shop.
  CREATE OR REPLACE FUNCTION guard_duplex_connection_purpose() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    number_connection uuid;
    v_purpose text;
    shop_connection uuid;
    shop_site text;
    shop_kind text;
  BEGIN
    IF TG_OP = 'UPDATE' THEN
      IF NEW.lease_source IS DISTINCT FROM OLD.lease_source
        OR NEW.number_id IS DISTINCT FROM OLD.number_id
        OR NEW.user_id IS DISTINCT FROM OLD.user_id
        OR NEW.initial_order_id IS DISTINCT FROM OLD.initial_order_id
        OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
        OR NEW.assigned_by_agent_id IS DISTINCT FROM OLD.assigned_by_agent_id THEN
        RAISE EXCEPTION 'Lease ownership and source are immutable';
      END IF;
      IF OLD.lease_source = 'USIMBOX_HOSTING' THEN
        IF NEW.capability_tier IS DISTINCT FROM OLD.capability_tier THEN
          RAISE EXCEPTION 'Hosted lease capability cannot change through retail upgrades';
        END IF;
        IF OLD.status = 'RELEASED' AND NEW.status <> 'RELEASED' THEN
          RAISE EXCEPTION 'Released hosted leases cannot be reactivated';
        END IF;
      END IF;
      RETURN NEW;
    END IF;

    SELECT n.upstream_account_id, a.connection_purpose INTO number_connection, v_purpose
      FROM phone_numbers n JOIN upstream_accounts a ON a.id = n.upstream_account_id
      WHERE n.id = NEW.number_id;
    SELECT s.connection_id, s.site_id, s.kind INTO shop_connection, shop_site, shop_kind
      FROM shops s WHERE s.id = NEW.shop_id;

    IF NEW.lease_source = 'USIMBOX_HOSTING' THEN
      IF v_purpose IS DISTINCT FROM 'USIMBOX_HOSTING' THEN
        RAISE EXCEPTION 'Hosted lease requires a USIMBOX_HOSTING connection';
      END IF;
    ELSIF NEW.lease_source = 'PURCHASE' THEN
      IF v_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL'
        OR shop_kind IS DISTINCT FROM 'OFFICIAL'
        OR shop_site IS DISTINCT FROM 'duplex'
        OR shop_connection IS DISTINCT FROM number_connection THEN
        RAISE EXCEPTION 'Retail lease requires an official shop on an explicitly retail connection';
      END IF;
    ELSIF NEW.lease_source = 'TEAM_ASSIGN' THEN
      IF v_purpose IS NOT NULL AND v_purpose <> 'B2B_TEAM' THEN
        RAISE EXCEPTION 'Team assignment requires a team connection';
      END IF;
      IF shop_connection IS DISTINCT FROM number_connection THEN
        RAISE EXCEPTION 'Team assignment must use the number connection shop';
      END IF;
      IF EXISTS (SELECT 1 FROM duplex_usimbox_hosting_claims c WHERE c.connection_id = number_connection) THEN
        RAISE EXCEPTION 'Hosting connections cannot receive team assignments';
      END IF;
    END IF;
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS ownline_leases_duplex_purpose_guard ON ownline_leases;
  CREATE TRIGGER ownline_leases_duplex_purpose_guard
    BEFORE INSERT OR UPDATE ON ownline_leases
    FOR EACH ROW EXECUTE FUNCTION guard_duplex_connection_purpose();

  -- 7. Lease periods: only retail PURCHASE leases may attach retail orders; team/hosting periods carry no retail order.
  CREATE OR REPLACE FUNCTION guard_duplex_lease_period_purpose() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    v_source text;
    v_purpose text;
  BEGIN
    IF TG_OP = 'UPDATE' AND NEW.lease_id IS NOT DISTINCT FROM OLD.lease_id
      AND NEW.number_id IS NOT DISTINCT FROM OLD.number_id
      AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
      AND NEW.order_id IS NOT DISTINCT FROM OLD.order_id THEN
      RETURN NEW;
    END IF;
    SELECT l.lease_source INTO v_source FROM ownline_leases l WHERE l.id = NEW.lease_id;
    SELECT a.connection_purpose INTO v_purpose
      FROM phone_numbers n JOIN upstream_accounts a ON a.id = n.upstream_account_id
      WHERE n.id = NEW.number_id;
    IF NEW.order_id IS NOT NULL THEN
      IF v_source IS DISTINCT FROM 'PURCHASE' OR v_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL' THEN
        RAISE EXCEPTION 'Retail lease periods require a retail purchase lease';
      END IF;
    ELSE
      IF v_source = 'PURCHASE' THEN
        RAISE EXCEPTION 'Retail purchase lease periods require a retail order';
      ELSIF v_source = 'USIMBOX_HOSTING' AND v_purpose IS DISTINCT FROM 'USIMBOX_HOSTING' THEN
        RAISE EXCEPTION 'Hosted lease periods require a hosting connection';
      ELSIF v_source = 'TEAM_ASSIGN' AND v_purpose IN ('USIMBOX_HOSTING', 'RETAIL_OFFICIAL') THEN
        RAISE EXCEPTION 'Team lease periods require a team connection';
      END IF;
    END IF;
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS ownline_lease_periods_duplex_purpose_guard ON ownline_lease_periods;
  CREATE TRIGGER ownline_lease_periods_duplex_purpose_guard
    BEFORE INSERT OR UPDATE ON ownline_lease_periods
    FOR EACH ROW EXECUTE FUNCTION guard_duplex_lease_period_purpose();

  -- 8. Retail checkout holds only on explicit retail official connections.
  CREATE OR REPLACE FUNCTION guard_duplex_retail_lock() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE v_purpose text;
  BEGIN
    IF TG_OP = 'UPDATE' AND NEW.number_id IS NOT DISTINCT FROM OLD.number_id AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
      RETURN NEW;
    END IF;
    SELECT a.connection_purpose INTO v_purpose
      FROM phone_numbers n JOIN upstream_accounts a ON a.id = n.upstream_account_id
      WHERE n.id = NEW.number_id;
    IF v_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL' THEN
      RAISE EXCEPTION 'Retail holds require an explicitly retail connection';
    END IF;
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS ownline_number_locks_duplex_purpose_guard ON ownline_number_locks;
  CREATE TRIGGER ownline_number_locks_duplex_purpose_guard
    BEFORE INSERT OR UPDATE ON ownline_number_locks
    FOR EACH ROW EXECUTE FUNCTION guard_duplex_retail_lock();

  -- 9. Retail extensions/add-ons only attach to retail purchase leases on retail connections.
  CREATE OR REPLACE FUNCTION guard_duplex_retail_lease_extension() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE v_source text; v_purpose text;
  BEGIN
    SELECT l.lease_source, a.connection_purpose INTO v_source, v_purpose
      FROM ownline_leases l
      JOIN phone_numbers n ON n.id = l.number_id
      JOIN upstream_accounts a ON a.id = n.upstream_account_id
      WHERE l.id = NEW.lease_id;
    IF v_source IS DISTINCT FROM 'PURCHASE' OR v_purpose IS DISTINCT FROM 'RETAIL_OFFICIAL' THEN
      RAISE EXCEPTION 'Retail extension requires a retail purchase lease';
    END IF;
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS ownline_order_hold_plans_duplex_purpose_guard ON ownline_order_hold_plans;
  CREATE TRIGGER ownline_order_hold_plans_duplex_purpose_guard
    BEFORE INSERT ON ownline_order_hold_plans
    FOR EACH ROW EXECUTE FUNCTION guard_duplex_retail_lease_extension();
  DROP TRIGGER IF EXISTS duplex_order_capabilities_duplex_purpose_guard ON duplex_order_capabilities;
  CREATE TRIGGER duplex_order_capabilities_duplex_purpose_guard
    BEFORE INSERT ON duplex_order_capabilities
    FOR EACH ROW EXECUTE FUNCTION guard_duplex_retail_lease_extension();
  DROP TRIGGER IF EXISTS ownline_sms_packs_duplex_purpose_guard ON ownline_sms_packs;
  CREATE TRIGGER ownline_sms_packs_duplex_purpose_guard
    BEFORE INSERT ON ownline_sms_packs
    FOR EACH ROW EXECUTE FUNCTION guard_duplex_retail_lease_extension();

  -- 10. Retail release history cannot absorb hosted leases.
  CREATE OR REPLACE FUNCTION guard_duplex_release_purpose() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE v_source text; v_purpose text;
  BEGIN
    IF NEW.lease_id IS NOT NULL THEN
      SELECT l.lease_source INTO v_source FROM ownline_leases l WHERE l.id = NEW.lease_id;
    END IF;
    SELECT a.connection_purpose INTO v_purpose
      FROM phone_numbers n JOIN upstream_accounts a ON a.id = n.upstream_account_id
      WHERE n.id = NEW.number_id;
    IF v_source = 'USIMBOX_HOSTING' OR v_purpose = 'USIMBOX_HOSTING' THEN
      RAISE EXCEPTION 'Hosted leases use the USIMBox hosting release flow';
    END IF;
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS ownline_number_releases_duplex_purpose_guard ON ownline_number_releases;
  CREATE TRIGGER ownline_number_releases_duplex_purpose_guard
    BEFORE INSERT ON ownline_number_releases
    FOR EACH ROW EXECUTE FUNCTION guard_duplex_release_purpose();
END $duplex$;
