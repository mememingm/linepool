-- Duplex catch-up for 071, 072, 074 and 075, plus Duplex capability tiers (2026-11-26).
-- 071/072/074/075 were written OwnLine-only; this gives the Duplex database the same schema. Their bodies are copied
-- unchanged except that 072's three storefront filters name 'duplex'. 073 already covers Duplex. 076 is not
-- included: it is not committed on feature/ownline yet; it needs its own catch-up once it is.
-- LinePool, ONCE and OwnLine only advance the migration ledger.
DO $duplex$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN RETURN; END IF;

  -- ===== 071 SMS retention (content cleared after N days): same as 071, applied to the Duplex database =====
  ALTER TABLE ownline_messages ADD COLUMN content_purged_at timestamptz;
  CREATE INDEX ownline_messages_retention ON ownline_messages(received_at) WHERE content_purged_at IS NULL;
  CREATE INDEX provider_receipts_text_retention ON provider_message_receipts(received_at)
    WHERE connection_id IS NOT NULL AND NOT (normalized_payload ? 'contentPurgedAt');

  -- True only for the exact retention rewrite, requested by the job via SET LOCAL ownline.sms_retention_purge='on'.
  CREATE FUNCTION ownline_receipt_text_purge(old_row provider_message_receipts, new_row provider_message_receipts)
  RETURNS boolean LANGUAGE sql STABLE AS $fn$
    SELECT COALESCE(current_setting('ownline.sms_retention_purge', true),'') = 'on'
      AND old_row.normalized_payload IS NOT NULL AND NOT (old_row.normalized_payload ? 'contentPurgedAt')
      AND new_row.normalized_payload ? 'contentPurgedAt'
      AND new_row.normalized_payload = old_row.normalized_payload
        || jsonb_build_object('content','','code',NULL,'contentPurgedAt',new_row.normalized_payload->'contentPurgedAt')
      AND new_row.raw_payload IS NOT DISTINCT FROM
        (CASE WHEN old_row.raw_payload IS NULL THEN NULL ELSE old_row.raw_payload || '{"body":""}'::jsonb END)
  $fn$;

  CREATE OR REPLACE FUNCTION guard_receipt_allocation() RETURNS trigger LANGUAGE plpgsql AS $fn$
  DECLARE message sms_messages%ROWTYPE; allocation number_allocations%ROWTYPE; resource phone_numbers%ROWTYPE; owner upstream_accounts%ROWTYPE;
  BEGIN
    IF TG_OP='UPDATE' AND (NEW.fingerprint IS DISTINCT FROM OLD.fingerprint OR NEW.provider IS DISTINCT FROM OLD.provider
      OR NEW.external_message_id IS DISTINCT FROM OLD.external_message_id OR NEW.upstream_account_id IS DISTINCT FROM OLD.upstream_account_id
      OR NEW.external_number_id IS DISTINCT FROM OLD.external_number_id OR NEW.external_project_id IS DISTINCT FROM OLD.external_project_id
      OR NEW.import_batch_id IS DISTINCT FROM OLD.import_batch_id
      OR NEW.connection_id IS DISTINCT FROM OLD.connection_id OR NEW.owner_agent_id IS DISTINCT FROM OLD.owner_agent_id
      OR NEW.number_id IS DISTINCT FROM OLD.number_id
      OR (OLD.message_id IS NOT NULL AND NEW.message_id IS DISTINCT FROM OLD.message_id)
      OR (OLD.allocation_id IS NOT NULL AND NEW.allocation_id IS DISTINCT FROM OLD.allocation_id)
      OR (NOT ownline_receipt_text_purge(OLD, NEW) AND (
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
    -- Customer branch retained from038, including strict SMS/allocation and trusted binding checks.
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

  -- ===== 072 receipt/event retention: same as 072, applied to the Duplex database =====
  CREATE INDEX provider_events_text_retention ON provider_event_receipts(received_at)
    WHERE event_kind='INBOUND';
  CREATE INDEX provider_event_conflicts_retention ON provider_event_conflicts(created_at);

  CREATE FUNCTION ownline_sms_retention_raw(payload jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $fn$
    SELECT CASE WHEN payload IS NULL THEN NULL
      WHEN jsonb_typeof(payload) <> 'object' THEN '{}'::jsonb
      ELSE (payload - (text_keys || ARRAY['data'])) ||
        CASE WHEN jsonb_typeof(payload->'data')='object'
          THEN jsonb_build_object('data',(payload->'data') - text_keys) ELSE '{}'::jsonb END
      END
    FROM (VALUES (ARRAY['body','content','title','code','verificationCode','verification_code','rawPayload'])) AS fields(text_keys)
  $fn$;

  CREATE FUNCTION ownline_sms_retention_digest(payload jsonb) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $fn$
    SELECT encode(sha256(convert_to((payload - ARRAY['title','code','connectionId','ownerAgentId','sourceConnectionId',
      'upstreamCreatedAt','quarantineReason','contentDigest','contentPurgedAt','rawPayload'])::text,'UTF8')),'hex')
  $fn$;

  CREATE FUNCTION ownline_sms_retention_normalized(payload jsonb, purged_at jsonb, legacy_digest text DEFAULT NULL)
    RETURNS jsonb LANGUAGE sql IMMUTABLE AS $fn$
    SELECT CASE WHEN payload IS NULL THEN NULL ELSE ownline_sms_retention_raw(payload) ||
      jsonb_build_object('title','','content','','code',NULL,
        'contentPurgedAt',COALESCE(payload->'contentPurgedAt',purged_at),
        'contentDigest',CASE WHEN payload ? 'contentDigest' THEN payload->>'contentDigest'
          WHEN payload ? 'contentPurgedAt' THEN legacy_digest ELSE ownline_sms_retention_digest(payload) END)
      END
  $fn$;

  CREATE FUNCTION ownline_sms_retention_receipt_normalized(receipt provider_message_receipts, purged_at jsonb)
    RETURNS jsonb LANGUAGE sql STABLE AS $fn$
    SELECT ownline_sms_retention_normalized(receipt.normalized_payload,purged_at,
      CASE WHEN receipt.normalized_payload ? 'contentPurgedAt' AND NOT (receipt.normalized_payload ? 'contentDigest') THEN (
        SELECT ownline_sms_retention_digest(e.normalized_payload) FROM provider_event_receipts e
        WHERE e.provider=receipt.provider AND e.external_message_id=receipt.external_message_id
          AND e.upstream_account_id=receipt.upstream_account_id AND e.event_kind='INBOUND'
          AND NOT (e.normalized_payload ? 'contentPurgedAt')
          AND (e.normalized_payload - ARRAY['content','code','contentPurgedAt']) =
              (receipt.normalized_payload - ARRAY['content','code','contentPurgedAt'])
        ORDER BY e.received_at,e.id LIMIT 1
      ) END)
  $fn$;

  CREATE OR REPLACE FUNCTION guard_receipt_allocation() RETURNS trigger LANGUAGE plpgsql AS $fn$
  DECLARE message sms_messages%ROWTYPE; allocation number_allocations%ROWTYPE; resource phone_numbers%ROWTYPE;
    owner upstream_accounts%ROWTYPE; retained provider_message_receipts%ROWTYPE;
  BEGIN
    -- Retention changes only payload columns. Existing routing and ownership references stay as recorded.
    IF TG_OP='UPDATE' AND COALESCE(current_setting('ownline.sms_retention_purge',true),'')='on'
      AND (NEW.raw_payload IS DISTINCT FROM OLD.raw_payload OR NEW.normalized_payload IS DISTINCT FROM OLD.normalized_payload)
      AND (NEW.normalized_payload IS NULL OR jsonb_typeof(NEW.normalized_payload->'contentPurgedAt')='string')
      AND EXISTS(SELECT 1 FROM upstream_accounts a WHERE a.id=OLD.upstream_account_id
        AND a.provider=OLD.provider AND a.storefront_id='duplex') THEN
      retained:=OLD;
      retained.raw_payload:=ownline_sms_retention_raw(OLD.raw_payload);
      retained.normalized_payload:=ownline_sms_retention_receipt_normalized(OLD,NEW.normalized_payload->'contentPurgedAt');
      IF NEW IS NOT DISTINCT FROM retained THEN RETURN NEW; END IF;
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

  CREATE OR REPLACE FUNCTION guard_provider_event() RETURNS trigger LANGUAGE plpgsql AS $fn$
  DECLARE inbound provider_message_receipts%ROWTYPE; outbound outbound_messages%ROWTYPE;
    retained provider_event_receipts%ROWTYPE;
  BEGIN
    IF TG_OP='UPDATE' THEN
      IF OLD.event_kind='INBOUND' AND COALESCE(current_setting('ownline.sms_retention_purge',true),'')='on'
        AND (NEW.payload IS DISTINCT FROM OLD.payload OR NEW.normalized_payload IS DISTINCT FROM OLD.normalized_payload)
        AND (NEW.normalized_payload IS NULL OR jsonb_typeof(NEW.normalized_payload->'contentPurgedAt')='string')
        AND EXISTS(SELECT 1 FROM upstream_accounts a WHERE a.id=OLD.upstream_account_id
          AND a.provider=OLD.provider AND a.storefront_id='duplex') THEN
        retained:=OLD;
        retained.payload:=ownline_sms_retention_raw(OLD.payload);
        retained.normalized_payload:=ownline_sms_retention_normalized(OLD.normalized_payload,NEW.normalized_payload->'contentPurgedAt');
        IF NEW IS NOT DISTINCT FROM retained THEN RETURN NEW; END IF;
      END IF;
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.provider IS DISTINCT FROM OLD.provider OR NEW.event_id IS DISTINCT FROM OLD.event_id
        OR NEW.event_kind IS DISTINCT FROM OLD.event_kind
        OR (OLD.external_message_id IS NOT NULL AND NEW.external_message_id IS DISTINCT FROM OLD.external_message_id)
        OR NEW.upstream_account_id IS DISTINCT FROM OLD.upstream_account_id
        OR NEW.import_batch_id IS DISTINCT FROM OLD.import_batch_id
        OR (OLD.number_id IS NOT NULL AND NEW.number_id IS DISTINCT FROM OLD.number_id)
        OR NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id
        OR (OLD.payload IS NOT NULL AND NEW.payload IS DISTINCT FROM OLD.payload)
        OR (OLD.normalized_payload IS NOT NULL AND NEW.normalized_payload IS DISTINCT FROM OLD.normalized_payload)
        OR (OLD.outbound_id IS NOT NULL AND NEW.outbound_id IS DISTINCT FROM OLD.outbound_id) THEN
        RAISE EXCEPTION 'Provider event identity and payload are immutable'; END IF;
    END IF;
    IF NEW.provider='demo' OR NEW.provider LIKE 'demo-inbox:%' THEN
      PERFORM assert_once_local_inbox_event(NEW);
      RETURN NEW;
    END IF;
    IF NEW.event_kind='INBOUND' AND NEW.external_message_id IS NOT NULL THEN
      SELECT * INTO inbound FROM provider_message_receipts WHERE provider=NEW.provider AND external_message_id=NEW.external_message_id;
      IF NOT FOUND OR inbound.upstream_account_id IS DISTINCT FROM NEW.upstream_account_id THEN
        RAISE EXCEPTION 'Inbound event requires matching trusted receipt and account'; END IF;
      IF NEW.status='IMPORTED' AND inbound.processing_status NOT IN ('IMPORTED','CONNECTION_IMPORTED') THEN
        RAISE EXCEPTION 'Imported inbound event requires imported receipt'; END IF;
      IF NEW.number_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM provider_resource_bindings b JOIN phone_numbers n ON n.id=b.number_id
        WHERE b.provider=NEW.provider AND b.number_id=NEW.number_id AND n.upstream_account_id=NEW.upstream_account_id
          AND b.external_number_id=NEW.normalized_payload->>'externalNumberId') THEN
        RAISE EXCEPTION 'Inbound event number must match trusted provider binding and account'; END IF;
    ELSIF NEW.event_kind='OUTBOUND' AND NEW.outbound_id IS NOT NULL THEN
      SELECT * INTO outbound FROM outbound_messages WHERE id=NEW.outbound_id;
      IF outbound.provider IS DISTINCT FROM NEW.provider OR outbound.upstream_account_id IS DISTINCT FROM NEW.upstream_account_id
        OR outbound.number_id IS DISTINCT FROM NEW.number_id OR outbound.provider_message_id IS DISTINCT FROM NEW.provider_message_id THEN
        RAISE EXCEPTION 'Outbound event does not match accepted message identity'; END IF;
    END IF;
    RETURN NEW;
  END $fn$;

  -- Backfill the content identity that 071 could not keep, while the linked events still hold the original payload.
  PERFORM set_config('ownline.sms_retention_purge','on',true);
  UPDATE provider_message_receipts r SET
    normalized_payload=ownline_sms_retention_receipt_normalized(r,r.normalized_payload->'contentPurgedAt'),
    raw_payload=ownline_sms_retention_raw(r.raw_payload)
  WHERE r.normalized_payload ? 'contentPurgedAt'
    AND (NOT (r.normalized_payload ? 'contentDigest') OR r.raw_payload IS DISTINCT FROM ownline_sms_retention_raw(r.raw_payload))
    AND EXISTS(SELECT 1 FROM upstream_accounts a WHERE a.id=r.upstream_account_id
      AND a.storefront_id='duplex' AND a.provider=r.provider);

  -- ===== 074 analytics events: same as 074, applied to the Duplex database =====
CREATE TABLE ownline_analytics_events (
  id bigserial PRIMARY KEY,
  event varchar(40) NOT NULL,
  source_kind varchar(10) NOT NULL CHECK (source_kind IN ('WEB', 'SERVER')),
  visitor_id uuid,
  session_id uuid,
  user_id uuid REFERENCES users(id),
  page varchar(200),
  referrer_host varchar(200),
  first_source jsonb,
  device varchar(20),
  lang varchar(8),
  country char(2),
  props jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(props) = 'object'),
  event_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((source_kind = 'WEB' AND event IN ('page_view','cta_click','area_select','number_view',
    'auth_fail','checkout_view','invite_share','code_copy')) OR
    (source_kind = 'SERVER' AND event IN ('number_hold','signup','login','recharge_create','recharge_paid',
    'recharge_cancel','rent_success','rent_fail','trial_claim','gift_redeem','first_sms','renew','pack_buy','forward_setup')))
);
CREATE INDEX ownline_analytics_event_time ON ownline_analytics_events(event, created_at);
CREATE INDEX ownline_analytics_user_time ON ownline_analytics_events(user_id, created_at);
CREATE INDEX ownline_analytics_visitor_time ON ownline_analytics_events(visitor_id, created_at);
CREATE INDEX ownline_analytics_time ON ownline_analytics_events(created_at);
-- A business transition may be observed by a request, callback, or retrying worker.
CREATE UNIQUE INDEX ownline_analytics_transition ON ownline_analytics_events(event, event_key) WHERE event_key IS NOT NULL;

-- Telegram verifies asynchronously. Keep its web origin on the short-lived challenge.
ALTER TABLE ownline_forward_verifications ADD COLUMN analytics_visitor_id uuid;

  -- ===== 075 buyer feedback: same as 075, applied to the Duplex database =====
CREATE TABLE ownline_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  contact text CHECK (contact IS NULL OR char_length(contact) <= 120),
  source varchar(16) NOT NULL DEFAULT 'APP' CHECK (source IN ('APP','WEB')),
  app_version varchar(32),
  device varchar(80),
  lang varchar(8),
  status varchar(10) NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','READ','DONE')),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE ownline_feedback IS
  'Feedback sent by signed-in buyers (text, optional contact, app version and device model). No message content or codes.';
CREATE INDEX ownline_feedback_time ON ownline_feedback(created_at DESC);
CREATE INDEX ownline_feedback_user_time ON ownline_feedback(user_id, created_at DESC);

  -- ===== Duplex capability tiers (2026-11-26, DUPLEX-SEND-PLAN section 4) =====
  -- What a number may do is sold as a cumulative tier on top of the OwnLine rental price:
  --   RECEIVE  receive SMS / codes          (OwnLine price, no surcharge)
  --   SEND     + send SMS
  --   MMS      + send/receive MMS           (placeholder: shown as coming soon, not purchasable)
  --   VOICE    + voice                      (placeholder: shown as coming soon, not purchasable)
  -- The surcharge is per 30 days in wallet cents and is prorated by the days sold. Prices are placeholders
  -- and are configured per shop by the administrator; nothing here is a cost calculation.
  CREATE TABLE duplex_capability_tiers (
    shop_id uuid NOT NULL REFERENCES shops(id),
    code varchar(10) NOT NULL CHECK (code IN ('RECEIVE','SEND','MMS','VOICE')),
    surcharge_per_30d integer NOT NULL CHECK (surcharge_per_30d >= 0),
    purchasable boolean NOT NULL DEFAULT false,
    sort smallint NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (shop_id, code),
    CHECK (code <> 'RECEIVE' OR (surcharge_per_30d = 0 AND purchasable))
  );

  -- The tier a lease currently has. Chosen at purchase; may change only at renewal (no mid-period upgrade in v1).
  ALTER TABLE ownline_leases ADD COLUMN capability_tier varchar(10) NOT NULL DEFAULT 'RECEIVE'
    CHECK (capability_tier IN ('RECEIVE','SEND','MMS','VOICE'));

  -- How each rent/renew order priced its tier, kept append-only like ownline_order_terms.
  CREATE TABLE duplex_order_capabilities (
    order_id uuid PRIMARY KEY REFERENCES orders(id),
    lease_id uuid NOT NULL REFERENCES ownline_leases(id),
    code varchar(10) NOT NULL CHECK (code IN ('RECEIVE','SEND','MMS','VOICE')),
    days integer NOT NULL CHECK (days BETWEEN 1 AND 730),
    surcharge integer NOT NULL CHECK (surcharge >= 0),
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX duplex_order_capabilities_lease ON duplex_order_capabilities(lease_id, created_at DESC);
  CREATE TRIGGER duplex_order_capabilities_append_only BEFORE UPDATE OR DELETE ON duplex_order_capabilities
    FOR EACH ROW EXECUTE FUNCTION reject_ownline_append_only_mutation();

  -- Placeholder prices for every existing Duplex shop: $0 / +$2 / +$4 / +$7 per 30 days.
  INSERT INTO duplex_capability_tiers(shop_id, code, surcharge_per_30d, purchasable, sort)
    SELECT s.id, t.code, t.surcharge, t.purchasable, t.sort FROM shops s
    CROSS JOIN (VALUES ('RECEIVE', 0, true, 1), ('SEND', 200, true, 2), ('MMS', 400, false, 3), ('VOICE', 700, false, 4))
      AS t(code, surcharge, purchasable, sort)
    WHERE s.site_id = 'duplex'
    ON CONFLICT (shop_id, code) DO NOTHING;
END
$duplex$;
