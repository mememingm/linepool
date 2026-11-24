-- OwnLine launch campaigns (2026-11-23): free trial numbers, gift codes, invite bonus, first top-up bonus.
-- Lease-family sites only (OwnLine, Duplex); LinePool and ONCE record this migration without schema changes.
-- Every reward is bonus (ownline_bonus_balances, spent before cash, never withdrawable) written through the existing
-- ADJUSTMENT ledger type. Each campaign is switched and tuned in ownline_campaigns; nothing is fixed in code.
DO $ownline$
BEGIN
IF COALESCE(current_setting('app.site_id', true),'') NOT IN ('ownline','duplex') THEN RETURN; END IF;

CREATE TABLE ownline_campaigns (
  key text PRIMARY KEY CHECK (key IN ('trial_number','gift_codes','invite_bonus','first_topup')),
  enabled boolean NOT NULL DEFAULT false,
  starts_at timestamptz,
  ends_at timestamptz,
  config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config)='object'),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at>starts_at)
);
COMMENT ON TABLE ownline_campaigns IS
  'Launch campaigns, edited in the admin console. config holds the amounts and limits (cents, days, counts).';

-- Defaults agreed with the user on 2026-11-23: trial 10 a day / 50 in all, 1-10 days left; top up $10 get $2;
-- invite: both sides $1 once the friend makes a first paid order; gift codes on (batches are created by admins).
INSERT INTO ownline_campaigns(key,enabled,config) VALUES
  ('trial_number',true,'{"dailyLimit":10,"totalLimit":50,"minDays":1,"maxDays":10,"perIpPerDay":2}'),
  ('gift_codes',true,'{"maxAttemptsPerHour":10}'),
  ('invite_bonus',true,'{"inviterPoints":100,"inviteePoints":100,"minCashPoints":100}'),
  ('first_topup',true,'{"minPoints":1000,"bonusPoints":200}');

-- One free trial number per account and per device; ip_hash / device_hash are salted SHA-256, never raw values.
CREATE TABLE ownline_trial_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id),
  order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
  number_id uuid NOT NULL REFERENCES phone_numbers(id),
  days integer NOT NULL CHECK (days > 0),
  points integer NOT NULL CHECK (points > 0),
  device_hash text,
  ip_hash text,
  claimed_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ownline_trial_claims_device ON ownline_trial_claims(device_hash) WHERE device_hash IS NOT NULL;
CREATE INDEX ownline_trial_claims_ip ON ownline_trial_claims(ip_hash,claimed_at);
CREATE INDEX ownline_trial_claims_time ON ownline_trial_claims(claimed_at);

-- Gift codes. A batch is either many single-use codes (resold or handed out one by one) or one shared code with a
-- use limit (posted in a channel). Each account and each device can redeem a batch once.
CREATE TABLE ownline_gift_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  points integer NOT NULL CHECK (points BETWEEN 1 AND 100000),
  enabled boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ownline_gift_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES ownline_gift_batches(id),
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{6,24}$'),
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 100000),
  used integer NOT NULL DEFAULT 0 CHECK (used >= 0 AND used <= max_uses),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ownline_gift_codes_batch ON ownline_gift_codes(batch_id);
CREATE TABLE ownline_gift_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_id uuid NOT NULL REFERENCES ownline_gift_codes(id),
  batch_id uuid NOT NULL REFERENCES ownline_gift_batches(id),
  user_id uuid NOT NULL REFERENCES users(id),
  points integer NOT NULL CHECK (points > 0),
  ledger_id uuid,
  device_hash text,
  ip_hash text,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (batch_id,user_id)
);
CREATE UNIQUE INDEX ownline_gift_redemptions_device ON ownline_gift_redemptions(batch_id,device_hash) WHERE device_hash IS NOT NULL;
-- Failed attempts, for the per-account and per-IP brute-force limit.
CREATE TABLE ownline_gift_attempts (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  ip_hash text,
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ownline_gift_attempts_user ON ownline_gift_attempts(user_id,attempted_at);
CREATE INDEX ownline_gift_attempts_ip ON ownline_gift_attempts(ip_hash,attempted_at);

-- One-off campaign rewards (invite bonus for each side, first top-up bonus): one row per kind and subject user.
CREATE TABLE ownline_campaign_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('INVITE_INVITER','INVITE_INVITEE','FIRST_TOPUP')),
  user_id uuid NOT NULL REFERENCES users(id),
  subject_id uuid NOT NULL,
  points integer NOT NULL CHECK (points > 0),
  source_id uuid,
  ledger_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind,subject_id)
);
CREATE INDEX ownline_campaign_grants_user ON ownline_campaign_grants(user_id,created_at);
COMMENT ON TABLE ownline_campaign_grants IS
  'subject_id: the invitee for both invite rows (one bonus per friend, per side); the buyer for FIRST_TOPUP.';

-- Where accounts were created from (salted hashes), so an invite between two accounts of one person earns nothing.
CREATE TABLE ownline_user_signals (
  user_id uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('IP','DEVICE')),
  value_hash text NOT NULL,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,kind,value_hash)
);
CREATE INDEX ownline_user_signals_value ON ownline_user_signals(kind,value_hash);
END $ownline$;
