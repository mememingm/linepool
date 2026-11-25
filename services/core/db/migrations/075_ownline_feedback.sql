-- OwnLine buyer feedback (2026-11-25): what users send from the app's 我的 → 意见反馈. Read in the admin console.
-- OwnLine only; other sites only advance the migration ledger.
DO $ownline$
BEGIN
IF COALESCE(current_setting('app.site_id', true),'') <> 'ownline' THEN RETURN; END IF;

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
END $ownline$;
