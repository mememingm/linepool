-- OwnLine one-time codes without sign-in (2026-11-27). A visitor who is not signed in gets a password-less guest
-- account kept by this browser's session cookie; they pay for exactly one order through the normal recharge flow
-- (any payment provider) and, once the money lands, the order is placed automatically. A refund stays in the guest
-- wallet for the next purchase. OwnLine only; other sites only advance the migration ledger.
DO $ownline$
BEGIN
IF COALESCE(current_setting('app.site_id', true),'') <> 'ownline' THEN RETURN; END IF;

CREATE TABLE ownline_otp_guests (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  -- sha256 of the client IP, only to cap how many guest accounts one network opens per day.
  ip_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ownline_otp_guests_ip_time ON ownline_otp_guests(ip_hash, created_at DESC);
COMMENT ON TABLE ownline_otp_guests IS 'Password-less buyer accounts created by one-time code checkout; they cannot sign in.';

-- "Pay for this order": a recharge whose credit places one one-time order.
CREATE TABLE ownline_otp_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  idempotency_key varchar(128) NOT NULL,
  recharge_id uuid NOT NULL UNIQUE REFERENCES recharge_orders(id),
  platform_id varchar(32) NOT NULL REFERENCES ownline_otp_platforms(id),
  points integer NOT NULL CHECK (points > 0),
  quote_version integer NOT NULL CHECK (quote_version > 0),
  status varchar(8) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ORDERED','FAILED')),
  order_id uuid REFERENCES orders(id),
  failure_code varchar(40),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key),
  CHECK ((status = 'ORDERED') = (order_id IS NOT NULL)),
  CHECK (status <> 'FAILED' OR failure_code IS NOT NULL)
);
CREATE INDEX ownline_otp_intents_pending ON ownline_otp_intents(created_at) WHERE status = 'PENDING';
-- More platforms (user 2026-11-27 "使劲给我加"; finance and payment apps are not sold). Test prices in cents; the admin
-- console changes them. Keywords are matched case-insensitively against the SMS body; a message naming two platforms
-- goes to nobody. `[line]` and `your x` avoid common words ("online", "x days").
UPDATE ownline_otp_platforms SET sort_order=CASE id WHEN 'telegram' THEN 40 WHEN 'whatsapp' THEN 50 WHEN 'google' THEN 30 END
  WHERE id IN ('telegram','whatsapp','google');
INSERT INTO ownline_otp_platforms(id,name,points_price,enabled,sort_order,keywords) VALUES
  ('openai','OpenAI / ChatGPT',30,true,10,ARRAY['openai','chatgpt']),
  ('instagram','Instagram',10,true,20,ARRAY['instagram']),
  ('facebook','Facebook',10,true,60,ARRAY['facebook','fb-']),
  ('apple','Apple',20,true,70,ARRAY['apple']),
  ('amazon','Amazon',10,true,80,ARRAY['amazon']),
  ('yahoo','Yahoo',10,true,90,ARRAY['yahoo']),
  ('microsoft','Microsoft',10,true,100,ARRAY['microsoft','outlook','hotmail']),
  ('tiktok','TikTok',10,true,110,ARRAY['tiktok']),
  ('discord','Discord',10,true,120,ARRAY['discord']),
  ('twitter','X / Twitter',10,true,130,ARRAY['twitter','your x ']),
  ('snapchat','Snapchat',10,true,140,ARRAY['snapchat']),
  ('linkedin','LinkedIn',10,true,150,ARRAY['linkedin']),
  ('line','LINE',20,true,160,ARRAY['[line]']),
  ('wechat','WeChat',30,true,170,ARRAY['wechat','weixin','微信']),
  ('signal','Signal',20,true,180,ARRAY['signal']),
  ('tinder','Tinder',20,true,190,ARRAY['tinder']),
  ('uber','Uber',10,true,200,ARRAY['uber']);
END $ownline$;
