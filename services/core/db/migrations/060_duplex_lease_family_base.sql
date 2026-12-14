-- Duplex lease-family schema. The ownline_* objects and OWNLINE order type are shared by both sites.
-- Shared guards keep LP, ONCE and OwnLine branches while adding Duplex's receive-only lease branch.
DO $duplex$
DECLARE check_name text;
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN RETURN; END IF;

  INSERT INTO storefronts(id,name,product) VALUES ('duplex','Duplex','NUMBER_LEASE') ON CONFLICT (id) DO NOTHING;

  -- Shops retain the existing LinePool and OwnLine scope and add Duplex.
  SELECT conname INTO check_name FROM pg_constraint
    WHERE conrelid='shops'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%site_id%';
  IF check_name IS NULL THEN RAISE EXCEPTION 'shops site check constraint not found'; END IF;
  EXECUTE format('ALTER TABLE shops DROP CONSTRAINT %I', check_name);
  ALTER TABLE shops ADD CONSTRAINT shops_site_id_check CHECK (site_id IN ('linepool','ownline','duplex'));

  -- Orders: Duplex uses the shared OWNLINE product type and ownline_* lease tables.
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
    OR (product_type='OWNLINE' AND sales_storefront_id IN ('ownline','duplex') AND quantity=1 AND settlement_type='POINTS'
      AND service IS NULL AND plan IS NULL AND lease_id IS NULL AND target_number_id IS NOT NULL AND number_snapshot IS NOT NULL
      AND receiving_mode='HOSTED' AND window_minutes IS NULL AND shop_id IS NULL AND shop_product_id IS NULL
      AND ((operation_kind IN ('RENT','RENEW') AND lease_plan_id IS NOT NULL AND quote_version IS NOT NULL AND duration_days IN (7,30))
        OR (operation_kind='SMS_PACK' AND lease_plan_id IS NULL AND duration_days IS NULL)))) IS TRUE);

  -- Shared PC guards retain LP and ONCE and add the OwnLine and Duplex lease branches.
  CREATE OR REPLACE FUNCTION guard_pc_connection() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_OP='UPDATE' AND (NEW.owner_kind IS DISTINCT FROM OLD.owner_kind OR NEW.agent_id IS DISTINCT FROM OLD.agent_id
      OR NEW.id IS DISTINCT FROM OLD.id OR NEW.provider IS DISTINCT FROM OLD.provider
      OR NEW.external_account_id IS DISTINCT FROM OLD.external_account_id OR NEW.storefront_id IS DISTINCT FROM OLD.storefront_id
      OR (NEW.historical_only IS DISTINCT FROM OLD.historical_only
        AND NOT (OLD.historical_only=false AND NEW.historical_only=true AND OLD.owner_kind='SELF_SERVICE'))
      OR (OLD.application_id IS NOT NULL AND NEW.application_id IS DISTINCT FROM OLD.application_id)
      OR (OLD.issuer IS NOT NULL AND NEW.issuer IS DISTINCT FROM OLD.issuer)
      OR (OLD.subject IS NOT NULL AND NEW.subject IS DISTINCT FROM OLD.subject)) THEN
      RAISE EXCEPTION 'Connection owner and authorized identity are immutable'; END IF;
    IF NEW.historical_only AND (NEW.owner_kind<>'SELF_SERVICE' OR NEW.auth_status<>'UNAUTHORIZED' OR NEW.access_token IS NOT NULL
      OR NEW.refresh_token IS NOT NULL OR cardinality(NEW.capabilities)>0 OR cardinality(NEW.enabled_capabilities)>0) THEN
      RAISE EXCEPTION 'Historical provenance accounts cannot authorize or operate'; END IF;
    IF NEW.owner_kind='AGENT' AND NOT EXISTS(SELECT 1 FROM pc_agent_identities i WHERE i.agent_id=NEW.agent_id
      AND i.site_id=NEW.storefront_id AND i.application_id=NEW.application_id AND i.issuer=NEW.issuer AND i.subject=NEW.subject) THEN
      RAISE EXCEPTION 'Agent connection requires matching trusted identity'; END IF;
    IF NOT(NEW.capabilities <@ CASE WHEN NEW.storefront_id='linepool' THEN ARRAY['SMS_CODE']::text[]
      WHEN NEW.storefront_id='once' THEN ARRAY['NUMBER_LEASE','SEND_SMS']::text[]
      WHEN NEW.storefront_id IN ('ownline','duplex') THEN ARRAY['NUMBER_LEASE']::text[] ELSE '{}'::text[] END) THEN
      RAISE EXCEPTION 'Connection capabilities exceed storefront product'; END IF;
    RETURN NEW;
  END $$;

  CREATE OR REPLACE FUNCTION guard_resource_binding() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE resource record; project provider_projects%ROWTYPE;
  BEGIN
    IF TG_OP='UPDATE' AND (NEW.provider IS DISTINCT FROM OLD.provider OR NEW.external_number_id IS DISTINCT FROM OLD.external_number_id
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

  CREATE OR REPLACE FUNCTION guard_provider_scope() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE task provider_sync_tasks%ROWTYPE; account record;
  BEGIN
    IF TG_TABLE_NAME='provider_sync_tasks' THEN
      IF TG_OP='UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.provider IS DISTINCT FROM OLD.provider
        OR NEW.upstream_account_id IS DISTINCT FROM OLD.upstream_account_id
        OR NEW.scope_kind IS DISTINCT FROM OLD.scope_kind OR NEW.external_project_id IS DISTINCT FROM OLD.external_project_id) THEN
        RAISE EXCEPTION 'Sync task scope identity is immutable'; END IF;
      SELECT a.*,s.product INTO account FROM upstream_accounts a JOIN storefronts s ON s.id=a.storefront_id WHERE a.id=NEW.upstream_account_id;
      IF NEW.scope_kind='ACCOUNT' AND (account.product IS DISTINCT FROM 'NUMBER_LEASE' OR account.provider NOT IN ('pingcode','pingcode-mock')
        OR account.storefront_id NOT IN ('once','ownline','duplex')) THEN RAISE EXCEPTION 'Account sync requires a matching whole-number account'; END IF;
      IF NEW.scope_kind='PROJECT' AND (account.product IS DISTINCT FROM 'SMS_CODE'
        OR account.storefront_id IS DISTINCT FROM 'linepool' OR account.provider IS DISTINCT FROM NEW.provider) THEN
        RAISE EXCEPTION 'Project sync requires matching platform resource account'; END IF;
    ELSE
      IF TG_OP='UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id
        OR NEW.provider IS DISTINCT FROM OLD.provider OR NEW.scope_kind IS DISTINCT FROM OLD.scope_kind
        OR NEW.upstream_account_id IS DISTINCT FROM OLD.upstream_account_id
        OR NEW.external_project_id IS DISTINCT FROM OLD.external_project_id
        OR NEW.external_number_id IS DISTINCT FROM OLD.external_number_id OR NEW.conflict_type IS DISTINCT FROM OLD.conflict_type
        OR (OLD.number_id IS NOT NULL AND NEW.number_id IS DISTINCT FROM OLD.number_id)) THEN
        RAISE EXCEPTION 'Sync conflict scope/resource identity is immutable'; END IF;
      SELECT * INTO task FROM provider_sync_tasks WHERE id=NEW.task_id;
      IF task.id IS NULL OR NEW.provider IS DISTINCT FROM task.provider OR NEW.upstream_account_id IS DISTINCT FROM task.upstream_account_id
        OR NEW.scope_kind IS DISTINCT FROM task.scope_kind OR NEW.external_project_id IS DISTINCT FROM task.external_project_id THEN
        RAISE EXCEPTION 'Conflict scope must match task identity'; END IF;
      IF NEW.number_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM phone_numbers n WHERE n.id=NEW.number_id AND n.upstream_account_id=NEW.upstream_account_id) THEN
        RAISE EXCEPTION 'Sync conflict number/account mismatch'; END IF;
    END IF;
    RETURN NEW;
  END $$;

  CREATE OR REPLACE FUNCTION guard_shop() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Shop history is immutable'; END IF;
    IF TG_OP='UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.site_id IS DISTINCT FROM OLD.site_id OR NEW.kind IS DISTINCT FROM OLD.kind
      OR NEW.agent_id IS DISTINCT FROM OLD.agent_id OR NEW.connection_id IS DISTINCT FROM OLD.connection_id
      OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR (OLD.status='SUSPENDED' AND NEW.status<>'SUSPENDED')) THEN
      RAISE EXCEPTION 'Shop identity is immutable and a suspended shop cannot reopen'; END IF;
    IF NOT EXISTS(SELECT 1 FROM upstream_accounts a JOIN agents g ON g.id=a.agent_id
      WHERE a.id=NEW.connection_id AND a.agent_id=NEW.agent_id AND a.owner_kind='AGENT' AND a.storefront_id=NEW.site_id
        AND NOT a.historical_only
        AND (a.provider='pingcode' OR (NEW.site_id IN ('ownline','duplex') AND a.provider='pingcode-mock'))) THEN
      RAISE EXCEPTION 'A shop must use its own agent''s real PinClode connection on the same site'; END IF;
    IF TG_OP='INSERT' AND NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.created_by AND role='ADMIN' AND account_status='ACTIVE') THEN
      RAISE EXCEPTION 'Only an active administrator can open a shop'; END IF;
    RETURN NEW;
  END $$;

  -- Pack prices (P10). Plans reuse lease_plans with a lease-family storefront (P3).
  CREATE TABLE ownline_pack_prices (
    size integer PRIMARY KEY CHECK (size IN (100,300,500)),
    points integer NOT NULL CHECK (points > 0),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    active boolean NOT NULL DEFAULT true,
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  -- Ten-minute purchase locks (P6): one per number and one per buyer.
  CREATE TABLE ownline_number_locks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    number_id uuid NOT NULL UNIQUE REFERENCES phone_numbers(id),
    user_id uuid NOT NULL UNIQUE REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '60 minutes')
  );

  -- Leases (P1, P7, P8). ACTIVE: paid period; HELD: expired, renewable until hold_until; RELEASED: history only.
  CREATE TABLE ownline_leases (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id),
    number_id uuid NOT NULL REFERENCES phone_numbers(id),
    shop_id uuid NOT NULL REFERENCES shops(id),
    initial_order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','HELD','RELEASED')),
    started_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    hold_until timestamptz NOT NULL,
    released_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (expires_at > started_at AND hold_until >= expires_at),
    CHECK ((status='RELEASED') = (released_at IS NOT NULL))
  );
  CREATE UNIQUE INDEX ownline_leases_one_holder ON ownline_leases(number_id) WHERE status IN ('ACTIVE','HELD');
  CREATE INDEX ownline_leases_user ON ownline_leases(user_id, created_at DESC);
  CREATE INDEX ownline_leases_due ON ownline_leases(status, expires_at, hold_until) WHERE status IN ('ACTIVE','HELD');

  -- Paid periods. A buyer sees only messages inside the union of their own periods on that number (P2, P8).
  CREATE TABLE ownline_lease_periods (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lease_id uuid NOT NULL REFERENCES ownline_leases(id),
    number_id uuid NOT NULL REFERENCES phone_numbers(id),
    user_id uuid NOT NULL REFERENCES users(id),
    order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
    days integer NOT NULL CHECK (days IN (7,30)),
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    CHECK (ends_at = starts_at + days * interval '24 hours'),
    EXCLUDE USING gist (number_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
  );
  CREATE INDEX ownline_periods_lookup ON ownline_lease_periods(number_id, starts_at, ends_at);
  CREATE INDEX ownline_periods_user ON ownline_lease_periods(user_id, number_id);

  -- Release history: a released number stays PENDING until an administrator relists it after the cooldown (P8).
  CREATE TABLE ownline_number_releases (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    number_id uuid NOT NULL REFERENCES phone_numbers(id),
    lease_id uuid REFERENCES ownline_leases(id),
    released_at timestamptz NOT NULL DEFAULT now(),
    relist_available_at timestamptz NOT NULL,
    relisted_at timestamptz,
    relisted_by uuid REFERENCES users(id),
    relist_reason text,
    CHECK ((relisted_at IS NULL) = (relisted_by IS NULL) AND (relisted_at IS NULL) = (relist_reason IS NULL)),
    CHECK (relisted_at IS NULL OR relisted_at >= relist_available_at)
  );
  CREATE UNIQUE INDEX ownline_releases_one_pending ON ownline_number_releases(number_id) WHERE relisted_at IS NULL;

  -- Received SMS, stored per number.
  CREATE TABLE ownline_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    provider text NOT NULL,
    external_message_id text NOT NULL,
    number_id uuid NOT NULL REFERENCES phone_numbers(id),
    sender text NOT NULL,
    body text NOT NULL,
    code text,
    received_at timestamptz NOT NULL,
    ingested_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (provider, external_message_id),
    FOREIGN KEY (provider, external_message_id) REFERENCES provider_message_receipts(provider, external_message_id)
  );
  CREATE INDEX ownline_messages_number_time ON ownline_messages(number_id, received_at DESC, id);
  CREATE TABLE ownline_message_reads (
    message_id uuid NOT NULL REFERENCES ownline_messages(id),
    user_id uuid NOT NULL REFERENCES users(id),
    read_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, user_id)
  );

  -- Immutable delivery outcome per receipt; mutable retry state kept separately (mirrors 052 and 053).
  CREATE TABLE ownline_message_deliveries (
    provider text NOT NULL,
    external_message_id text NOT NULL,
    number_id uuid NOT NULL REFERENCES phone_numbers(id),
    outcome text NOT NULL CHECK (outcome IN ('DELIVERED','NO_LEASE')),
    lease_id uuid REFERENCES ownline_leases(id),
    message_id uuid NOT NULL UNIQUE REFERENCES ownline_messages(id),
    occurred_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, external_message_id),
    FOREIGN KEY (provider, external_message_id) REFERENCES provider_message_receipts(provider, external_message_id),
    CHECK ((outcome='DELIVERED') = (lease_id IS NOT NULL))
  );
  CREATE INDEX ownline_deliveries_created ON ownline_message_deliveries(created_at DESC);
  CREATE TABLE ownline_delivery_attempts (
    provider text NOT NULL,
    external_message_id text NOT NULL,
    connection_id uuid NOT NULL REFERENCES upstream_accounts(id),
    number_id uuid NOT NULL REFERENCES phone_numbers(id),
    attempts integer NOT NULL CHECK (attempts >= 1),
    last_error text NOT NULL CHECK (length(last_error) BETWEEN 1 AND 300),
    status text NOT NULL CHECK (status IN ('RETRYING','FAILED','RESOLVED')),
    next_attempt_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, external_message_id),
    FOREIGN KEY (provider, external_message_id) REFERENCES provider_message_receipts(provider, external_message_id)
  );
  CREATE INDEX ownline_attempts_due ON ownline_delivery_attempts(status, next_attempt_at);

  -- SMS packs (P10) and the quota shown to buyers (P9).
  CREATE TABLE ownline_sms_packs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
    lease_id uuid NOT NULL REFERENCES ownline_leases(id),
    number_id uuid NOT NULL REFERENCES phone_numbers(id),
    user_id uuid NOT NULL REFERENCES users(id),
    size integer NOT NULL CHECK (size IN (100,300,500)),
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPLIED','FAILED')),
    provider_ref text,
    failure_reason text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((status='FAILED') = (failure_reason IS NOT NULL))
  );
  CREATE INDEX ownline_packs_pending ON ownline_sms_packs(status, created_at) WHERE status='PENDING';
  CREATE TABLE ownline_quota_snapshots (
    number_id uuid PRIMARY KEY REFERENCES phone_numbers(id),
    state text NOT NULL CHECK (state IN ('OK','EXHAUSTED','UNKNOWN')),
    total integer CHECK (total >= 0),
    remaining integer CHECK (remaining >= 0),
    source text NOT NULL CHECK (source IN ('mock','pc')),
    checked_at timestamptz NOT NULL DEFAULT now()
  );

  -- Agent stock purchases (P11). Lease-family schema records the order only, never its cost.
  CREATE TABLE ownline_stock_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id uuid NOT NULL REFERENCES agents(id),
    connection_id uuid NOT NULL REFERENCES upstream_accounts(id),
    country text NOT NULL CHECK (country='us'),
    area_code text CHECK (area_code IS NULL OR area_code ~ '^[2-9][0-9]{2}$'),
    quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
    status text NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','PROCESSING','SUCCEEDED','FAILED')),
    provider_order_id text,
    delivered integer NOT NULL DEFAULT 0 CHECK (delivered BETWEEN 0 AND quantity),
    failure_reason text,
    idempotency_key text NOT NULL,
    request_payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (agent_id, idempotency_key),
    CHECK ((status='FAILED') = (failure_reason IS NOT NULL))
  );
  CREATE INDEX ownline_stock_open ON ownline_stock_orders(status, updated_at) WHERE status IN ('SUBMITTED','PROCESSING');

  -- Mock-only progression state for the Mock PC provider (stock, top-up). Never used with real PC.
  CREATE TABLE ownline_mock_operations (
    kind text NOT NULL CHECK (kind IN ('STOCK','TOP_UP')),
    ref text NOT NULL,
    scenario text NOT NULL DEFAULT 'SUCCESS' CHECK (scenario IN ('SUCCESS','FAILURE')),
    ready_at timestamptz NOT NULL,
    payload jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, ref)
  );

  -- Shop showcase profile (P13); the slug names the white-label preview route /s/:slug.
  CREATE TABLE ownline_shop_profiles (
    shop_id uuid PRIMARY KEY REFERENCES shops(id),
    slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'),
    name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 30),
    intro text NOT NULL DEFAULT '' CHECK (length(intro) <= 200),
    contact text NOT NULL DEFAULT '' CHECK (length(contact) <= 500),
    footer text NOT NULL DEFAULT '' CHECK (length(footer) <= 100),
    theme text NOT NULL DEFAULT 'teal' CHECK (theme IN ('teal','ink','amber','rose','violet','slate')),
    updated_by uuid NOT NULL REFERENCES users(id),
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  -- Idempotent replays for shared lease-family writes that have no natural key of their own.
  CREATE TABLE ownline_idempotency (
    user_id uuid NOT NULL REFERENCES users(id),
    scope text NOT NULL,
    key text NOT NULL,
    request_hash text NOT NULL,
    response jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, scope, key)
  );

  -- 057: self-service shops, listings, scoped buyers, grants, assets and domains.
  CREATE OR REPLACE FUNCTION guard_shop() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Shop history is immutable'; END IF;
    IF TG_OP='UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.site_id IS DISTINCT FROM OLD.site_id
      OR (NEW.kind IS DISTINCT FROM OLD.kind AND NOT (OLD.site_id IN ('ownline','duplex') AND NEW.site_id IN ('ownline','duplex')
        AND OLD.kind IN ('OFFICIAL','AGENT') AND NEW.kind IN ('OFFICIAL','AGENT')))
      OR NEW.agent_id IS DISTINCT FROM OLD.agent_id OR NEW.connection_id IS DISTINCT FROM OLD.connection_id
      OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR (OLD.status='SUSPENDED' AND NEW.status<>'SUSPENDED')) THEN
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

  CREATE UNIQUE INDEX shops_one_active_ownline_shop_per_agent ON shops(agent_id)
    WHERE site_id IN ('ownline','duplex') AND status='ACTIVE';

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
    JOIN lease_plans p ON p.storefront_id='duplex' AND p.days=30
    WHERE s.site_id='duplex' AND s.status='ACTIVE';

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
    OR (product_type='OWNLINE' AND sales_storefront_id IN ('ownline','duplex') AND quantity=1 AND settlement_type='POINTS'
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
    WHERE s.site_id='duplex' AND s.status='ACTIVE';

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

  -- 058: unique buyer email inside the official scope or a single agent shop.
  ALTER TABLE users DROP CONSTRAINT users_email_key;
  CREATE UNIQUE INDEX users_email_official ON users(email) WHERE shop_id IS NULL;
  CREATE UNIQUE INDEX users_email_per_shop ON users(shop_id, email) WHERE shop_id IS NOT NULL;

  -- 059: allow only the lease-family recharge provider state to evolve.
  EXECUTE $definition$
CREATE OR REPLACE FUNCTION guard_once_recharge() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE intent purchase_intents%ROWTYPE;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.order_number IS DISTINCT FROM OLD.order_number
      OR NEW.sales_storefront_id IS DISTINCT FROM OLD.sales_storefront_id OR NEW.purchase_intent_id IS DISTINCT FROM OLD.purchase_intent_id
      OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.fraction_digits IS DISTINCT FROM OLD.fraction_digits
      OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor OR NEW.points IS DISTINCT FROM OLD.points
      OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR NEW.request_payload IS DISTINCT FROM OLD.request_payload
      OR NEW.payment_method IS DISTINCT FROM OLD.payment_method OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
      OR NEW.conversion_snapshot IS DISTINCT FROM OLD.conversion_snapshot OR NEW.import_batch_id IS DISTINCT FROM OLD.import_batch_id
      OR (NEW.source_payload IS DISTINCT FROM OLD.source_payload
        AND (OLD.sales_storefront_id IS DISTINCT FROM 'ownline' AND OLD.sales_storefront_id IS DISTINCT FROM 'duplex'
          OR (NEW.source_payload - 'ownlineRecharge') IS DISTINCT FROM (OLD.source_payload - 'ownlineRecharge')))
      OR (OLD.mock_scenario IS NOT NULL AND NEW.mock_scenario IS DISTINCT FROM OLD.mock_scenario)
      OR (OLD.mock_payment_status IS NOT NULL AND NEW.mock_payment_status IS DISTINCT FROM OLD.mock_payment_status)
      OR (OLD.mock_observed_at IS NOT NULL AND NEW.mock_observed_at IS DISTINCT FROM OLD.mock_observed_at)
      OR (OLD.mock_provider_transaction_id IS NOT NULL AND NEW.mock_provider_transaction_id IS DISTINCT FROM OLD.mock_provider_transaction_id)
      OR (OLD.provider_transaction_id IS NOT NULL AND NEW.provider_transaction_id IS DISTINCT FROM OLD.provider_transaction_id)
      OR (OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at)
      OR (OLD.points_ledger_id IS NOT NULL AND NEW.points_ledger_id IS DISTINCT FROM OLD.points_ledger_id) THEN
      RAISE EXCEPTION 'Accepted recharge identity and conversion are immutable'; END IF;
  END IF;
  IF NEW.purchase_intent_id IS NOT NULL THEN
    SELECT * INTO intent FROM purchase_intents WHERE id=NEW.purchase_intent_id;
    IF intent.user_id IS DISTINCT FROM NEW.user_id OR intent.storefront_id IS DISTINCT FROM NEW.sales_storefront_id THEN
      RAISE EXCEPTION 'Recharge purchase intent owner/storefront mismatch'; END IF;
  END IF;
  RETURN NEW;
END $function$;
  $definition$;
END $duplex$;
