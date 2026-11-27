-- OwnLine app analytics on the 074 event table. Other sites only advance the migration ledger.
-- channel separates official buyer web from the Android app; the web report keeps reading channel 'web' only.
-- App event names are validated by the API contract (packages/contracts ownlineAppEventNames), so a new app event
-- needs no migration; the database only checks their shape.
DO $ownline$
DECLARE
  old_check text;
BEGIN
IF COALESCE(current_setting('app.site_id', true),'') <> 'ownline' THEN RETURN; END IF;

ALTER TABLE ownline_analytics_events
  ADD COLUMN channel varchar(4) NOT NULL DEFAULT 'web' CHECK (channel IN ('web', 'app')),
  ADD COLUMN install_id uuid,
  ADD COLUMN app_version varchar(20),
  ADD COLUMN platform varchar(10);

-- 074's unnamed table check (the event whitelist per source) is replaced by one that also admits APP events.
SELECT conname INTO old_check FROM pg_constraint
WHERE conrelid = 'ownline_analytics_events'::regclass AND contype = 'c'
  AND pg_get_constraintdef(oid) LIKE '%page_view%' AND pg_get_constraintdef(oid) LIKE '%number_hold%';
IF old_check IS NULL THEN RAISE EXCEPTION 'OwnLine 074 event check not found'; END IF;
EXECUTE format('ALTER TABLE ownline_analytics_events DROP CONSTRAINT %I', old_check);

ALTER TABLE ownline_analytics_events DROP CONSTRAINT ownline_analytics_events_source_kind_check;
ALTER TABLE ownline_analytics_events ADD CONSTRAINT ownline_analytics_events_source_kind_check
  CHECK (source_kind IN ('WEB', 'SERVER', 'APP'));

ALTER TABLE ownline_analytics_events ADD CONSTRAINT ownline_analytics_events_event_check CHECK (
  (source_kind = 'WEB' AND channel = 'web' AND event IN ('page_view','cta_click','area_select','number_view',
    'auth_fail','checkout_view','invite_share','code_copy')) OR
  (source_kind = 'SERVER' AND event IN ('number_hold','signup','login','recharge_create','recharge_paid',
    'recharge_cancel','rent_success','rent_fail','trial_claim','gift_redeem','first_sms','renew','pack_buy','forward_setup')) OR
  (source_kind = 'APP' AND channel = 'app' AND install_id IS NOT NULL AND event ~ '^[a-z][a-z0-9_]{1,39}$')
);
ALTER TABLE ownline_analytics_events ADD CONSTRAINT ownline_analytics_events_app_check
  CHECK (channel = 'web' OR install_id IS NOT NULL);

CREATE INDEX ownline_analytics_install_time ON ownline_analytics_events(install_id, created_at) WHERE install_id IS NOT NULL;
CREATE INDEX ownline_analytics_channel_time ON ownline_analytics_events(channel, created_at);
END;
$ownline$;
