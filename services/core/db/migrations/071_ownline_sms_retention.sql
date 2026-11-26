-- OwnLine SMS retention: clear SMS text and codes N days after receipt (default 30, OWNLINE_SMS_RETENTION_DAYS).
-- Records, delivery facts and metadata are kept; only content is removed. OwnLine database only.
-- guard_receipt_allocation is copied verbatim from 041; the only change lets the retention job replace
-- raw_payload.body / normalized_payload.content+code with empty values, once, inside a flagged transaction.
DO $ownline$
BEGIN
  IF COALESCE(current_setting('app.site_id', true),'') <> 'ownline' THEN
    RETURN;
  END IF;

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
END
$ownline$;
