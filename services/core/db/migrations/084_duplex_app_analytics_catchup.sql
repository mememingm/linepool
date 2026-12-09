-- Duplex (NoonPing) app analytics, visitor IP, and bidirectional SMS server events catch-up.
-- Strictly scoped to SITE_ID=duplex; other sites (including linepool) return immediately without schema changes.
DO $duplex$
DECLARE
  old_check text;
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN RETURN; END IF;

  ALTER TABLE ownline_analytics_events
    ADD COLUMN IF NOT EXISTS channel varchar(4) NOT NULL DEFAULT 'web' CHECK (channel IN ('web', 'app')),
    ADD COLUMN IF NOT EXISTS install_id uuid,
    ADD COLUMN IF NOT EXISTS app_version varchar(20),
    ADD COLUMN IF NOT EXISTS platform varchar(10),
    ADD COLUMN IF NOT EXISTS ip inet;

  SELECT conname INTO old_check
  FROM pg_constraint
  WHERE conrelid = 'ownline_analytics_events'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%page_view%'
    AND pg_get_constraintdef(oid) LIKE '%number_hold%';

  IF old_check IS NULL THEN
    RAISE EXCEPTION 'Duplex 077 analytics event check constraint not found';
  END IF;

  EXECUTE format('ALTER TABLE ownline_analytics_events DROP CONSTRAINT %I', old_check);

  ALTER TABLE ownline_analytics_events DROP CONSTRAINT IF EXISTS ownline_analytics_events_source_kind_check;
  ALTER TABLE ownline_analytics_events ADD CONSTRAINT ownline_analytics_events_source_kind_check
    CHECK (source_kind IN ('WEB', 'SERVER', 'APP'));

  ALTER TABLE ownline_analytics_events ADD CONSTRAINT ownline_analytics_events_event_check CHECK (
    (source_kind = 'WEB' AND channel = 'web' AND event IN (
      'page_view', 'cta_click', 'area_select', 'number_view',
      'auth_fail', 'checkout_view', 'invite_share', 'code_copy'
    )) OR
    (source_kind = 'SERVER' AND event IN (
      'number_hold', 'signup', 'login', 'recharge_create', 'recharge_paid',
      'recharge_cancel', 'rent_success', 'rent_fail', 'trial_claim', 'gift_redeem',
      'first_sms', 'renew', 'pack_buy', 'forward_setup',
      'outbound_sms', 'inbound_reply'
    )) OR
    (source_kind = 'APP' AND channel = 'app' AND install_id IS NOT NULL AND event ~ '^[a-z][a-z0-9_]{1,39}$')
  );

  ALTER TABLE ownline_analytics_events ADD CONSTRAINT ownline_analytics_events_app_check
    CHECK (channel = 'web' OR install_id IS NOT NULL);

  CREATE INDEX IF NOT EXISTS ownline_analytics_install_time
    ON ownline_analytics_events(install_id, created_at)
    WHERE install_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS ownline_analytics_channel_time
    ON ownline_analytics_events(channel, created_at);
END;
$duplex$;
