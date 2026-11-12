-- OwnLine (专属号) base schema. Applies only to a database whose durable setting is app.site_id='ownline'.
-- In LinePool and ONCE databases this migration is recorded but changes nothing. Root AGENTS.md: later migrations that
-- replace guard_pc_connection, guard_resource_binding, guard_provider_scope, guard_shop or orders_product_shape must keep
-- the ownline branches below, or append an OwnLine conditional migration that restores them.
DO $ownline$
DECLARE check_name text;
BEGIN
IF current_setting('app.site_id', true) IS DISTINCT FROM 'ownline' THEN RETURN; END IF;

INSERT INTO storefronts(id,name,product) VALUES ('ownline','OwnLine','NUMBER_LEASE') ON CONFLICT (id) DO NOTHING;

-- Shops: OwnLine has an OFFICIAL shop (self-run) and AGENT showcase shops.
SELECT conname INTO check_name FROM pg_constraint
  WHERE conrelid='shops'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%site_id%';
IF check_name IS NULL THEN RAISE EXCEPTION 'shops site check constraint not found'; END IF;
EXECUTE format('ALTER TABLE shops DROP CONSTRAINT %I', check_name);
ALTER TABLE shops ADD CONSTRAINT shops_site_id_check CHECK (site_id IN ('linepool','ownline'));

-- Orders: product_type OWNLINE; lease linkage lives in ownline_* tables, so orders.lease_id stays NULL.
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
    AND ((operation_kind IN ('RENT','RENEW') AND lease_plan_id IS NOT NULL AND quote_version IS NOT NULL AND duration_days IN (7,30))
      OR (operation_kind='SMS_PACK' AND lease_plan_id IS NULL AND duration_days IS NULL)))) IS TRUE);

-- Guard functions: current definitions (048, 046, 049) with explicit ownline branches only.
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
    WHEN NEW.storefront_id='ownline' THEN ARRAY['NUMBER_LEASE']::text[] ELSE '{}'::text[] END) THEN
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
    IF NEW.external_project_id IS NOT NULL OR resource.storefront_id NOT IN ('once','ownline') THEN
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
      OR account.storefront_id NOT IN ('once','ownline')) THEN RAISE EXCEPTION 'Account sync requires a matching whole-number account'; END IF;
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
      AND (a.provider='pingcode' OR (NEW.site_id='ownline' AND a.provider='pingcode-mock'))) THEN
    RAISE EXCEPTION 'A shop must use its own agent''s real PinClode connection on the same site'; END IF;
  IF TG_OP='INSERT' AND NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.created_by AND role='ADMIN' AND account_status='ACTIVE') THEN
    RAISE EXCEPTION 'Only an active administrator can open a shop'; END IF;
  RETURN NEW;
END $$;

-- Pack prices (P10). Plans reuse lease_plans with storefront_id='ownline' (P3).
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

-- Agent stock purchases (P11). OwnLine records the order only, never its cost.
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

-- Idempotent replays for OwnLine writes that have no natural key of their own.
CREATE TABLE ownline_idempotency (
  user_id uuid NOT NULL REFERENCES users(id),
  scope text NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, scope, key)
);
END $ownline$;
