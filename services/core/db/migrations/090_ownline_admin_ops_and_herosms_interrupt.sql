-- OwnLine Admin Ops, PC Drift Reconciliation & HeroSMS Service Interrupt (2026-12-10).
-- Forward-only migration after global max 089 across all worktrees.
-- Preserves both `ownline` and `duplex` branches in all replaced shared guard functions and constraints.

-- 1. Global PC drift schema & re-home guards (safe on all sites).
DO $global$
DECLARE check_name text;
BEGIN
  ALTER TABLE pc_connection_issues ADD COLUMN IF NOT EXISTS details jsonb;

  SELECT conname INTO check_name FROM pg_constraint
    WHERE conrelid='pc_connection_issues'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%SOURCE_MISSING%';
  IF check_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE pc_connection_issues DROP CONSTRAINT %I', check_name);
  END IF;
  ALTER TABLE pc_connection_issues ADD CONSTRAINT pc_connection_issues_kind_check
    CHECK (kind IN ('SOURCE_MISSING','SOURCE_UNAVAILABLE','RESOURCE_EXPIRED','ACCOUNT_CONFLICT'));

  CREATE OR REPLACE FUNCTION guard_s4_identity() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_TABLE_NAME='platforms' THEN
      IF NEW.id IS DISTINCT FROM OLD.id THEN
        RAISE EXCEPTION 'Platform identity is immutable'; END IF;
    ELSIF TG_TABLE_NAME='phone_numbers' THEN
      IF TG_OP='UPDATE' THEN
        -- Controlled audited admin re-home across two accounts on the same lease-family site.
        IF COALESCE(current_setting('ownline.admin_number_rehome', true), '') = 'on'
          AND NEW.id IS NOT DISTINCT FROM OLD.id
          AND NEW.phone_number IS NOT DISTINCT FROM OLD.phone_number
          AND NEW.region_id IS NOT DISTINCT FROM OLD.region_id
          AND NEW.upstream_account_id IS DISTINCT FROM OLD.upstream_account_id
          AND EXISTS(SELECT 1 FROM upstream_accounts a WHERE a.id=OLD.upstream_account_id AND a.storefront_id IN ('ownline','duplex'))
          AND EXISTS(SELECT 1 FROM upstream_accounts a WHERE a.id=NEW.upstream_account_id AND a.storefront_id IN ('ownline','duplex')) THEN
          RETURN NEW;
        END IF;
        IF (NEW.id IS DISTINCT FROM OLD.id OR NEW.upstream_account_id IS DISTINCT FROM OLD.upstream_account_id
          OR NEW.phone_number IS DISTINCT FROM OLD.phone_number OR NEW.region_id IS DISTINCT FROM OLD.region_id)
          AND (EXISTS(SELECT 1 FROM number_allocations WHERE number_id=OLD.id)
            OR EXISTS(SELECT 1 FROM provider_resource_bindings WHERE number_id=OLD.id)
            OR EXISTS(SELECT 1 FROM leases WHERE number_id=OLD.id)
            OR EXISTS(SELECT 1 FROM orders WHERE target_number_id=OLD.id)
            OR EXISTS(SELECT 1 FROM whole_number_reservations WHERE number_id=OLD.id)
            OR EXISTS(SELECT 1 FROM number_platforms WHERE number_id=OLD.id)) THEN
          RAISE EXCEPTION 'Referenced number identity is immutable'; END IF;
      END IF;
    ELSIF TG_TABLE_NAME='upstream_accounts' THEN
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.provider IS DISTINCT FROM OLD.provider
        OR NEW.external_account_id IS DISTINCT FROM OLD.external_account_id OR NEW.storefront_id IS DISTINCT FROM OLD.storefront_id THEN
        RAISE EXCEPTION 'Upstream account identity is immutable'; END IF;
    ELSIF TG_TABLE_NAME='storefronts' THEN
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.product IS DISTINCT FROM OLD.product THEN
        RAISE EXCEPTION 'Storefront product identity is immutable'; END IF;
    ELSIF TG_TABLE_NAME='provider_projects' THEN
      IF TG_OP='UPDATE' THEN
        IF NEW.provider IS DISTINCT FROM OLD.provider OR NEW.external_project_id IS DISTINCT FROM OLD.external_project_id
          OR NEW.platform_id IS DISTINCT FROM OLD.platform_id OR NEW.upstream_account_id IS DISTINCT FROM OLD.upstream_account_id THEN
          RAISE EXCEPTION 'Provider project identity is immutable'; END IF;
      END IF;
      IF NOT EXISTS(SELECT 1 FROM upstream_accounts a JOIN storefronts s ON s.id=a.storefront_id
        WHERE a.id=NEW.upstream_account_id AND a.provider=NEW.provider AND a.storefront_id='linepool' AND s.product='SMS_CODE') THEN
        RAISE EXCEPTION 'Projects are only valid for matching platform resource accounts'; END IF;
    END IF;
    RETURN NEW;
  END $$;

  CREATE OR REPLACE FUNCTION guard_resource_binding() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE resource record; project provider_projects%ROWTYPE;
  BEGIN
    IF TG_OP='UPDATE' AND (NEW.provider IS DISTINCT FROM OLD.provider
      OR (NEW.external_number_id IS DISTINCT FROM OLD.external_number_id
        AND COALESCE(current_setting('ownline.admin_number_rehome', true), '') <> 'on')
      OR NEW.number_id IS DISTINCT FROM OLD.number_id OR NEW.external_project_id IS DISTINCT FROM OLD.external_project_id) THEN
      RAISE EXCEPTION 'Resource binding identity is immutable'; END IF;
    SELECT n.upstream_account_id,a.provider,a.storefront_id,a.owner_kind,s.product INTO resource FROM phone_numbers n
      JOIN upstream_accounts a ON a.id=n.upstream_account_id JOIN storefronts s ON s.id=a.storefront_id WHERE n.id=NEW.number_id;
    IF NOT FOUND OR resource.provider IS DISTINCT FROM NEW.provider THEN RAISE EXCEPTION 'Resource binding account/provider mismatch'; END IF;
    IF resource.product='NUMBER_LEASE' THEN
      IF NEW.external_project_id IS NOT NULL OR resource.storefront_id NOT IN ('once','ownline','duplex') THEN
        RAISE EXCEPTION 'Whole-number binding must have no project and use its trusted lease account'; END IF;
    ELSIF resource.product='SMS_CODE' AND resource.owner_kind IN ('AGENT','SELF_SERVICE') AND resource.provider='pingcode' THEN
      IF resource.storefront_id IS DISTINCT FROM 'linepool' OR NEW.external_project_id IS NOT NULL THEN
        RAISE EXCEPTION 'Real LinePool binding must use its own connection without an inferred project'; END IF;
    ELSIF resource.product='SMS_CODE' THEN
      SELECT * INTO project FROM provider_projects WHERE provider=NEW.provider AND external_project_id=NEW.external_project_id;
      IF project.upstream_account_id IS DISTINCT FROM resource.upstream_account_id THEN RAISE EXCEPTION 'Resource binding requires same-account real project'; END IF;
    ELSE RAISE EXCEPTION 'Unsupported resource product'; END IF;
    RETURN NEW;
  END $$;
END $global$;

-- 2. Lease-family (OwnLine + Duplex) operational guards & $0 lease swap support.
DO $lease_family$
DECLARE check_name text;
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') NOT IN ('ownline','duplex') THEN RETURN; END IF;

  CREATE OR REPLACE FUNCTION guard_shop() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Shop history is immutable'; END IF;
    IF TG_OP='UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.site_id IS DISTINCT FROM OLD.site_id
      OR (NEW.kind IS DISTINCT FROM OLD.kind AND NOT (OLD.site_id IN ('ownline','duplex') AND NEW.site_id=OLD.site_id
        AND OLD.kind IN ('OFFICIAL','AGENT') AND NEW.kind IN ('OFFICIAL','AGENT')))
      OR NEW.agent_id IS DISTINCT FROM OLD.agent_id OR NEW.connection_id IS DISTINCT FROM OLD.connection_id
      OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR (OLD.status='SUSPENDED' AND NEW.status<>'SUSPENDED'
        AND NOT (NEW.status='ACTIVE' AND COALESCE(current_setting('ownline.admin_shop_unsuspend', true), '') = 'on'))) THEN
      RAISE EXCEPTION 'Shop identity is immutable and a suspended shop cannot reopen'; END IF;
    IF NOT EXISTS(SELECT 1 FROM upstream_accounts a JOIN agents g ON g.id=a.agent_id
      WHERE a.id=NEW.connection_id AND a.agent_id=NEW.agent_id AND a.owner_kind='AGENT' AND a.storefront_id=NEW.site_id
        AND NOT a.historical_only
        AND (a.provider='pingcode' OR (NEW.site_id IN ('ownline','duplex') AND a.provider='pingcode-mock'))) THEN
      RAISE EXCEPTION 'A shop must use its own agent''s real PinClode connection on the same site'; END IF;
    IF TG_OP='INSERT' AND NOT (
      EXISTS(SELECT 1 FROM users WHERE id=NEW.created_by AND role='ADMIN' AND account_status='ACTIVE')
      OR (NEW.site_id IN ('ownline','duplex') AND NEW.kind='AGENT' AND EXISTS(
        SELECT 1 FROM agents WHERE id=NEW.agent_id AND user_id=NEW.created_by))) THEN
      RAISE EXCEPTION 'Only an active administrator or the OwnLine agent can open a shop'; END IF;
    RETURN NEW;
  END $$;

  CREATE OR REPLACE FUNCTION guard_ownline_number_listing() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE shop_connection uuid; number_connection uuid;
  BEGIN
    IF TG_OP='DELETE' THEN
      IF COALESCE(current_setting('ownline.admin_number_rehome', true), '') = 'on' THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'Number listing history cannot be deleted';
    END IF;
    IF TG_OP='UPDATE' AND (NEW.number_id IS DISTINCT FROM OLD.number_id
      OR (NEW.shop_id IS DISTINCT FROM OLD.shop_id
        AND COALESCE(current_setting('ownline.admin_number_rehome', true), '') <> 'on')) THEN
      RAISE EXCEPTION 'Number listing identity is immutable'; END IF;
    SELECT connection_id INTO shop_connection FROM shops WHERE id=NEW.shop_id;
    SELECT upstream_account_id INTO number_connection FROM phone_numbers WHERE id=NEW.number_id;
    IF shop_connection IS DISTINCT FROM number_connection THEN
      RAISE EXCEPTION 'Listed number must use the shop connection'; END IF;
    RETURN NEW;
  END $$;

  -- Allow $0 ADMIN_SWAP orders on OwnLine & Duplex while preserving all LinePool / ONCE / OwnLine / Duplex branches.
  ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_settlement_shape;
  ALTER TABLE orders ADD CONSTRAINT orders_settlement_shape CHECK((
    (settlement_type='POINTS' AND unit_points>0 AND total_points>0)
    OR (settlement_type='COMPENSATION' AND product_type='NUMBER_LEASE'
      AND operation_kind IN ('ADMIN_ASSIGN','ADMIN_EXTEND') AND unit_points=0 AND total_points=0
      AND amount_minor=0 AND point_reservation_id IS NULL)
    OR (settlement_type='COMPENSATION' AND product_type='OWNLINE' AND sales_storefront_id IN ('ownline','duplex')
      AND operation_kind='ADMIN_SWAP' AND unit_points=0 AND total_points=0
      AND amount_minor=0 AND point_reservation_id IS NULL)
    OR (settlement_type='HISTORICAL_NON_POINT' AND import_batch_id IS NOT NULL
      AND unit_points>=0 AND total_points>=0 AND point_reservation_id IS NULL)) IS TRUE);

  ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_product_shape;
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
    OR (product_type='OWNLINE' AND sales_storefront_id='ownline' AND quantity=1 AND settlement_type='POINTS'
      AND service IS NULL AND plan IS NULL AND lease_id IS NULL AND lease_plan_id IS NULL
      AND target_number_id IS NOT NULL AND number_snapshot IS NOT NULL
      AND receiving_mode='HOSTED' AND window_minutes=15 AND duration_days IS NULL AND shop_id IS NULL AND shop_product_id IS NULL
      AND operation_kind='OTP' AND quote_version IS NOT NULL)
    OR (product_type='OWNLINE' AND sales_storefront_id='duplex' AND quantity=1 AND settlement_type='POINTS'
      AND service IS NULL AND plan IS NULL AND lease_id IS NULL AND target_number_id IS NOT NULL AND number_snapshot IS NOT NULL
      AND receiving_mode='HOSTED' AND window_minutes IS NULL AND shop_id IS NULL AND shop_product_id IS NULL
      AND ((operation_kind IN ('RENT','RENEW') AND quote_version IS NOT NULL AND duration_days BETWEEN 1 AND 365)
        OR (operation_kind='HOLD_EXTEND' AND quote_version IS NOT NULL AND duration_days BETWEEN 1 AND 365)
        OR (operation_kind='SMS_PACK' AND lease_plan_id IS NULL AND duration_days IS NULL)))
    OR (product_type='OWNLINE' AND sales_storefront_id IN ('ownline','duplex') AND quantity=1 AND settlement_type='COMPENSATION'
      AND service IS NULL AND plan IS NULL AND lease_id IS NULL AND lease_plan_id IS NULL
      AND target_number_id IS NOT NULL AND number_snapshot IS NOT NULL
      AND receiving_mode='HOSTED' AND window_minutes IS NULL AND shop_id IS NULL AND shop_product_id IS NULL
      AND operation_kind='ADMIN_SWAP' AND duration_days BETWEEN 1 AND 365)) IS TRUE);

  -- Allow exact remaining-time swap periods [now(), old_expires_at) without exposing pre-swap SMS.
  SELECT conname INTO check_name FROM pg_constraint
    WHERE conrelid='ownline_lease_periods'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%starts_at%interval%';
  IF check_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE ownline_lease_periods DROP CONSTRAINT %I', check_name);
  END IF;
  ALTER TABLE ownline_lease_periods ADD CONSTRAINT ownline_lease_periods_span_check
    CHECK (ends_at > starts_at AND ends_at <= starts_at + days * interval '24 hours');
END $lease_family$;

-- 3. OwnLine-specific receipt guard update & HeroSMS service interrupt controls.
DO $ownline$
DECLARE check_name text;
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'ownline' THEN RETURN; END IF;

  -- Allow marking historical connection receipts as read after an audited number re-home.
  CREATE OR REPLACE FUNCTION guard_receipt_allocation() RETURNS trigger LANGUAGE plpgsql AS $fn$
  DECLARE message sms_messages%ROWTYPE; allocation number_allocations%ROWTYPE; resource phone_numbers%ROWTYPE;
    owner upstream_accounts%ROWTYPE; retained provider_message_receipts%ROWTYPE; read_only provider_message_receipts%ROWTYPE;
  BEGIN
    -- Retention changes only payload columns. Existing routing and ownership references stay as recorded.
    -- Guard 072 helper calls so databases without 072 cleanly fall through to 071 ownline_receipt_text_purge.
    IF TG_OP='UPDATE' AND COALESCE(current_setting('ownline.sms_retention_purge',true),'')='on'
      AND (NEW.raw_payload IS DISTINCT FROM OLD.raw_payload OR NEW.normalized_payload IS DISTINCT FROM OLD.normalized_payload)
      AND (NEW.normalized_payload IS NULL OR jsonb_typeof(NEW.normalized_payload->'contentPurgedAt')='string')
      AND to_regprocedure('ownline_sms_retention_raw(jsonb)') IS NOT NULL
      AND to_regprocedure('ownline_sms_retention_receipt_normalized(provider_message_receipts,jsonb)') IS NOT NULL
      AND EXISTS(SELECT 1 FROM upstream_accounts a WHERE a.id=OLD.upstream_account_id
        AND a.provider=OLD.provider AND a.storefront_id='ownline') THEN
      retained:=OLD;
      retained.raw_payload:=ownline_sms_retention_raw(OLD.raw_payload);
      retained.normalized_payload:=ownline_sms_retention_receipt_normalized(OLD,NEW.normalized_payload->'contentPurgedAt');
      IF NEW IS NOT DISTINCT FROM retained THEN RETURN NEW; END IF;
    END IF;
    -- Stamping connection_read_at on a historical receipt remains valid even if the number was later re-homed.
    IF TG_OP='UPDATE' AND OLD.processing_status='CONNECTION_IMPORTED' AND OLD.connection_read_at IS NULL AND NEW.connection_read_at IS NOT NULL THEN
      read_only:=OLD;
      read_only.connection_read_at:=NEW.connection_read_at;
      IF NEW IS NOT DISTINCT FROM read_only THEN RETURN NEW; END IF;
    END IF;
    IF TG_OP='UPDATE' AND (NEW.fingerprint IS DISTINCT FROM OLD.fingerprint OR NEW.provider IS DISTINCT FROM OLD.provider
      OR NEW.external_message_id IS DISTINCT FROM OLD.external_message_id OR NEW.upstream_account_id IS DISTINCT FROM OLD.upstream_account_id
      OR NEW.external_number_id IS DISTINCT FROM OLD.external_number_id OR NEW.external_project_id IS DISTINCT FROM OLD.external_project_id
      OR NEW.import_batch_id IS DISTINCT FROM OLD.import_batch_id
      OR NEW.connection_id IS DISTINCT FROM OLD.connection_id OR NEW.owner_agent_id IS DISTINCT FROM OLD.owner_agent_id
      OR NEW.number_id IS DISTINCT FROM OLD.number_id
      OR (OLD.message_id IS NOT NULL AND NEW.message_id IS DISTINCT FROM OLD.message_id)
      OR (OLD.allocation_id IS NOT NULL AND NEW.allocation_id IS DISTINCT FROM OLD.allocation_id)
      OR (NOT ownline_receipt_text_purge(OLD,NEW) AND (
        (OLD.raw_payload IS NOT NULL AND NEW.raw_payload IS DISTINCT FROM OLD.raw_payload)
        OR (OLD.normalized_payload IS NOT NULL AND NEW.normalized_payload IS DISTINCT FROM OLD.normalized_payload)))
      OR (OLD.processing_status IN ('IMPORTED','CONNECTION_IMPORTED') AND NEW.processing_status IS DISTINCT FROM OLD.processing_status)
      OR (OLD.connection_read_at IS NOT NULL AND NEW.connection_read_at IS DISTINCT FROM OLD.connection_read_at)) THEN
      RAISE EXCEPTION 'Provider receipt identity and imported message are immutable'; END IF;
    IF NEW.connection_id IS NOT NULL OR NEW.owner_agent_id IS NOT NULL OR NEW.number_id IS NOT NULL
      OR NEW.processing_status='CONNECTION_IMPORTED' OR NEW.connection_read_at IS NOT NULL THEN
      SELECT * INTO owner FROM upstream_accounts WHERE id=NEW.connection_id;
      SELECT * INTO resource FROM phone_numbers WHERE id=NEW.number_id;
      IF NEW.processing_status IS DISTINCT FROM 'CONNECTION_IMPORTED' OR owner.owner_kind IS DISTINCT FROM 'AGENT'
        OR owner.agent_id IS DISTINCT FROM NEW.owner_agent_id OR NEW.owner_agent_id IS NULL
        OR NEW.connection_id IS DISTINCT FROM NEW.upstream_account_id OR resource.upstream_account_id IS DISTINCT FROM NEW.connection_id
        OR NEW.message_id IS NOT NULL OR NEW.allocation_id IS NOT NULL OR NEW.normalized_payload IS NULL
        OR owner.provider IS DISTINCT FROM NEW.provider
        OR NEW.normalized_payload->>'connectionId' IS DISTINCT FROM NEW.connection_id::text
        OR NEW.normalized_payload->>'ownerAgentId' IS DISTINCT FROM NEW.owner_agent_id::text
        OR NEW.normalized_payload->>'upstreamAccountId' IS DISTINCT FROM NEW.connection_id::text
        OR NEW.normalized_payload->>'phoneNumber' IS DISTINCT FROM resource.phone_number
        OR NOT EXISTS(SELECT 1 FROM provider_resource_bindings b WHERE b.provider=NEW.provider
          AND b.external_number_id=NEW.external_number_id AND b.number_id=NEW.number_id
          AND b.external_project_id IS NOT DISTINCT FROM NEW.external_project_id) THEN
        RAISE EXCEPTION 'Connection receipt requires immutable matching agent/account/resource ownership'; END IF;
      NEW.processed_at:=COALESCE(NEW.processed_at,now()); RETURN NEW;
    END IF;
    IF NEW.message_id IS NULL AND NEW.allocation_id IS NULL THEN RETURN NEW; END IF;
    SELECT * INTO message FROM sms_messages WHERE id=NEW.message_id FOR UPDATE;
    SELECT * INTO allocation FROM number_allocations WHERE id=NEW.allocation_id;
    SELECT * INTO resource FROM phone_numbers WHERE id=allocation.number_id;
    IF allocation.id IS NULL OR message.id IS NULL OR allocation.number_id IS DISTINCT FROM message.number_id
      OR allocation.user_id IS DISTINCT FROM message.user_id OR allocation.platform_id IS DISTINCT FROM message.platform_id
      OR resource.upstream_account_id IS DISTINCT FROM NEW.upstream_account_id
      OR (message.allocation_id IS NOT NULL AND message.allocation_id IS DISTINCT FROM NEW.allocation_id) THEN
      RAISE EXCEPTION 'Receipt allocation conflicts with SMS ownership or account'; END IF;
    IF NEW.provider NOT IN ('pingcode','pingcode-mock') THEN
      PERFORM assert_once_local_inbox_receipt(NEW);
    ELSIF NEW.normalized_payload IS NOT NULL THEN
      IF NOT EXISTS(SELECT 1 FROM upstream_accounts a WHERE a.id=NEW.upstream_account_id AND a.provider=NEW.provider)
        OR NOT EXISTS(SELECT 1 FROM provider_resource_bindings b WHERE b.provider=NEW.provider
          AND b.external_number_id=NEW.external_number_id AND b.number_id=message.number_id
          AND b.external_project_id IS NOT DISTINCT FROM NEW.external_project_id) THEN
        RAISE EXCEPTION 'Normalized receipt requires matching trusted provider/resource binding'; END IF;
    END IF;
    UPDATE sms_messages SET allocation_id=NEW.allocation_id WHERE id=NEW.message_id AND allocation_id IS NULL;
    NEW.processing_status:='IMPORTED'; NEW.processed_at:=COALESCE(NEW.processed_at,now()); RETURN NEW;
  END $fn$;

  -- HeroSMS persisted runtime service state (ACTIVE | PAUSED | INTERRUPTED).
  CREATE TABLE IF NOT EXISTS ownline_herosms_service_state (
    id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    mode varchar(16) NOT NULL DEFAULT 'ACTIVE' CHECK (mode IN ('ACTIVE','PAUSED','INTERRUPTED')),
    reason text CHECK (reason IS NULL OR char_length(reason) <= 500),
    updated_by uuid REFERENCES users(id),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  COMMENT ON TABLE ownline_herosms_service_state IS
    'Runtime control state for HeroSMS partner service: ACTIVE (normal), PAUSED (stop new allocations), INTERRUPTED (hard kill-switch).';
  INSERT INTO ownline_herosms_service_state(id, mode) VALUES (1, 'ACTIVE') ON CONFLICT (id) DO NOTHING;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ownline_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ownline_herosms_service_state TO ownline_app;
  END IF;

  -- Allow CANCELLED status on HeroSMS SMS outbox when an activation or service is force-interrupted.
  SELECT conname INTO check_name FROM pg_constraint
    WHERE conrelid='ownline_herosms_sms_outbox'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%DELIVERED%' AND pg_get_constraintdef(oid) LIKE '%PENDING%';
  IF check_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE ownline_herosms_sms_outbox DROP CONSTRAINT %I', check_name);
  END IF;
  ALTER TABLE ownline_herosms_sms_outbox ADD CONSTRAINT ownline_herosms_sms_outbox_status_check
    CHECK (status IN ('PENDING','DELIVERED','CANCELLED'));
END $ownline$;
