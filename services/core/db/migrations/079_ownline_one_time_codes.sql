-- OwnLine one-time codes (2026-11-27): a buyer pays for one platform's code on a number for a 15-minute window.
-- One number is sold separately per platform (number × platform). The money is reserved at purchase, captured when a
-- code from that platform arrives inside the window, released when the window ends without one.
-- OwnLine only; other sites only advance the migration ledger.
-- orders_product_shape below is 062's definition (OwnLine and Duplex branches unchanged) plus one OTP branch.
-- OTP orders keep receiving_mode='HOSTED' (window_minutes=15 marks the window): LP's 047 triggers own 'ONE_TIME'.
DO $ownline$
BEGIN
IF COALESCE(current_setting('app.site_id', true),'') <> 'ownline' THEN RETURN; END IF;

CREATE TABLE ownline_otp_platforms (
  id varchar(32) PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9_]{1,31}$'),
  name varchar(40) NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  points_price integer NOT NULL CHECK (points_price BETWEEN 1 AND 100000),
  enabled boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  -- A message belongs to a platform when its sender equals one of `senders` or its body contains one of `keywords`
  -- (case-insensitive). A message matching two platforms goes to nobody.
  keywords text[] NOT NULL DEFAULT '{}',
  senders text[] NOT NULL DEFAULT '{}',
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (cardinality(keywords) + cardinality(senders) > 0)
);
COMMENT ON TABLE ownline_otp_platforms IS 'One-time code platforms: price in US cents and the sender/keyword routing rule.';

-- Test prices (user default 2026-11-27); the admin console changes them.
INSERT INTO ownline_otp_platforms(id,name,points_price,enabled,sort_order,keywords) VALUES
  ('telegram','Telegram',80,true,10,ARRAY['telegram']),
  ('whatsapp','WhatsApp',50,true,20,ARRAY['whatsapp']),
  ('google','Google',20,true,30,ARRAY['google']);

CREATE TABLE ownline_otp_orders (
  order_id uuid PRIMARY KEY REFERENCES orders(id),
  user_id uuid NOT NULL REFERENCES users(id),
  number_id uuid NOT NULL REFERENCES phone_numbers(id),
  platform_id varchar(32) NOT NULL REFERENCES ownline_otp_platforms(id),
  status varchar(8) NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING','SUCCESS','FAILED')),
  -- Bearer token of the public pickup link (/c/<token>); it only shows this order's code.
  link_token varchar(64) NOT NULL UNIQUE CHECK (link_token ~ '^[A-Za-z0-9_-]{32,64}$'),
  starts_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  -- The delivered code is copied here so SMS retention never changes a sold order.
  message_id uuid,
  code varchar(16),
  sender text,
  code_received_at timestamptz,
  settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > starts_at),
  -- A matched code is stored at once (the link shows it); the worker then captures the money and sets SUCCESS.
  CHECK ((message_id IS NULL) = (code IS NULL) AND (code IS NULL) = (code_received_at IS NULL)),
  CHECK (status <> 'SUCCESS' OR code IS NOT NULL),
  CHECK (status <> 'FAILED' OR code IS NULL),
  CHECK ((status = 'WAITING') = (settled_at IS NULL))
);
COMMENT ON TABLE ownline_otp_orders IS
  'One-time code orders. A number × platform is sold once: a waiting or successful order blocks another sale.';
CREATE UNIQUE INDEX ownline_otp_number_platform_sold ON ownline_otp_orders(number_id, platform_id)
  WHERE status IN ('WAITING','SUCCESS');
CREATE INDEX ownline_otp_waiting_expiry ON ownline_otp_orders(expires_at) WHERE status = 'WAITING';
CREATE INDEX ownline_otp_number_waiting ON ownline_otp_orders(number_id) WHERE status = 'WAITING';
CREATE INDEX ownline_otp_user_time ON ownline_otp_orders(user_id, created_at DESC, order_id);

-- Codes that reached a number with a waiting order but matched no platform, or more than one: nobody gets them.
CREATE TABLE ownline_otp_unmatched (
  message_id uuid PRIMARY KEY,
  number_id uuid NOT NULL REFERENCES phone_numbers(id),
  reason varchar(10) NOT NULL CHECK (reason IN ('UNKNOWN','AMBIGUOUS')),
  platforms text[] NOT NULL DEFAULT '{}',
  waiting_orders uuid[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ownline_otp_unmatched_time ON ownline_otp_unmatched(created_at DESC);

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
    AND ((operation_kind IN ('RENT','RENEW') AND quote_version IS NOT NULL AND duration_days BETWEEN 1 AND 365)
      OR (operation_kind='HOLD_EXTEND' AND quote_version IS NOT NULL AND duration_days BETWEEN 1 AND 365)
      OR (operation_kind='SMS_PACK' AND lease_plan_id IS NULL AND duration_days IS NULL)))
  OR (product_type='OWNLINE' AND sales_storefront_id='ownline' AND quantity=1 AND settlement_type='POINTS'
    AND service IS NULL AND plan IS NULL AND lease_id IS NULL AND lease_plan_id IS NULL
    AND target_number_id IS NOT NULL AND number_snapshot IS NOT NULL
    AND receiving_mode='HOSTED' AND window_minutes=15 AND duration_days IS NULL AND shop_id IS NULL AND shop_product_id IS NULL
    AND operation_kind='OTP' AND quote_version IS NOT NULL)
  OR (product_type='OWNLINE' AND sales_storefront_id='duplex' AND quantity=1 AND settlement_type='POINTS'
    AND service IS NULL AND plan IS NULL AND lease_id IS NULL AND target_number_id IS NOT NULL AND number_snapshot IS NOT NULL
    AND receiving_mode='HOSTED' AND window_minutes IS NULL AND shop_id IS NULL AND shop_product_id IS NULL
    AND ((operation_kind IN ('RENT','RENEW') AND quote_version IS NOT NULL AND duration_days BETWEEN 1 AND 365)
      OR (operation_kind='HOLD_EXTEND' AND quote_version IS NOT NULL AND duration_days BETWEEN 1 AND 365)
      OR (operation_kind='SMS_PACK' AND lease_plan_id IS NULL AND duration_days IS NULL)))) IS TRUE);

END $ownline$;
