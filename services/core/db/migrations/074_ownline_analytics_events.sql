-- Official OwnLine buyer web events. Other sites only advance the migration ledger.
DO $ownline$
BEGIN
IF COALESCE(current_setting('app.site_id', true),'') <> 'ownline' THEN RETURN; END IF;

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
END;
$ownline$;
