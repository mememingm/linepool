-- Extend 071 to OwnLine inbound events, receipt payloads, and quarantined conflict evidence.
DO $ownline$
BEGIN
  IF COALESCE(current_setting('app.site_id',true),'') <> 'ownline' THEN
    RETURN;
  END IF;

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
        AND a.provider=OLD.provider AND a.storefront_id='ownline') THEN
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
          AND a.provider=OLD.provider AND a.storefront_id='ownline') THEN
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
      AND a.storefront_id='ownline' AND a.provider=r.provider);
END
$ownline$;
