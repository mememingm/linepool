-- HeroSMS partner "Protocol API" (2026-12-03). HeroSMS asks us for numbers (GET_COUNT / GET_NUMBER), tells us how each
-- activation ended (FINISH_ACTIVATION) and receives every SMS of an active activation (PUSH_SMS, durable outbox below).
--
-- Exclusivity (HeroSMS ToS): a number may not be sold anywhere else within 2 months before or after a HeroSMS sale.
--   * A number joins the dedicated pool only when it is an official-shop number with no ACTIVE/HELD lease, no live
--     lock, no waiting one-time order, and no OwnLine lease or one-time activity in the past 60 days
--     (ownline_herosms_join_blocker, enforced by a trigger on the pool table).
--   * While in the pool, and for 60 days after it leaves (disabled_at), OwnLine never leases, holds, lists or sells it
--     as a one-time code: the service queries exclude it and triggers on ownline_leases, ownline_number_locks,
--     ownline_number_listings and ownline_otp_orders refuse it as a backstop.
-- OwnLine only (like 079, whose ownline_otp_orders it guards); other sites only advance the migration ledger.
DO $ownline$
BEGIN
IF COALESCE(current_setting('app.site_id', true),'') <> 'ownline' THEN RETURN; END IF;

CREATE TABLE ownline_herosms_numbers (
  number_id uuid PRIMARY KEY REFERENCES phone_numbers(id),
  enabled boolean NOT NULL DEFAULT true,
  -- The activation currently holding the number (one at a time). A column on the locked pool row, so concurrent
  -- GET_NUMBER statements re-check it under FOR UPDATE SKIP LOCKED and can never issue the same number twice.
  active_activation_id bigint,
  added_at timestamptz NOT NULL DEFAULT now(),
  added_by uuid REFERENCES users(id),
  -- Leaving the pool starts the 60-day exclusivity tail; OwnLine may sell the number again only after it.
  disabled_at timestamptz,
  disabled_by uuid REFERENCES users(id),
  note text CHECK (note IS NULL OR char_length(note) <= 200),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (enabled = (disabled_at IS NULL))
);
COMMENT ON TABLE ownline_herosms_numbers IS
  'Numbers dedicated to the HeroSMS partner pool. In the pool or within 60 days of disabled_at: never sold by OwnLine.';

CREATE TABLE ownline_herosms_activations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  number_id uuid NOT NULL REFERENCES ownline_herosms_numbers(number_id),
  -- Number with country code, exactly as given to HeroSMS (e.g. 12135550123).
  phone bigint NOT NULL CHECK (phone > 0),
  service varchar(32) NOT NULL,
  country varchar(64) NOT NULL,
  operator varchar(64) NOT NULL,
  activation_type varchar(32) NOT NULL,
  sum_amount numeric(14,2),
  currency integer,
  status varchar(8) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','FINISHED')),
  -- HeroSMS final status: 1 never again for this service, 3 sold, 4 cancelled, 5 refunded, 14/15/16 rental versions.
  finish_status smallint CHECK (finish_status IN (1,3,4,5,14,15,16)),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  CHECK ((status = 'FINISHED') = (finish_status IS NOT NULL)),
  CHECK ((finish_status IS NULL) = (finished_at IS NULL))
);
CREATE UNIQUE INDEX ownline_herosms_one_active ON ownline_herosms_activations(number_id) WHERE status = 'ACTIVE';
CREATE INDEX ownline_herosms_activations_number ON ownline_herosms_activations(number_id, started_at DESC);
ALTER TABLE ownline_herosms_numbers ADD CONSTRAINT ownline_herosms_numbers_active_fk
  FOREIGN KEY (active_activation_id) REFERENCES ownline_herosms_activations(id);

-- Per number × service history. blocked_at: finished with 1/3/14, never offered to that service again.
-- cancels: finished with 4/15; after 4 cancellations the number is no longer offered to that service.
CREATE TABLE ownline_herosms_service_history (
  number_id uuid NOT NULL REFERENCES ownline_herosms_numbers(number_id),
  service varchar(32) NOT NULL,
  blocked_at timestamptz,
  cancels integer NOT NULL DEFAULT 0 CHECK (cancels >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (number_id, service)
);

-- Durable PUSH_SMS outbox. id is the smsId sent to HeroSMS. A row is sent until HeroSMS answers SUCCESS, then never again.
CREATE TABLE ownline_herosms_sms_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id uuid NOT NULL UNIQUE REFERENCES ownline_messages(id),
  activation_id bigint NOT NULL REFERENCES ownline_herosms_activations(id),
  phone bigint NOT NULL,
  phone_from text NOT NULL CHECK (char_length(phone_from) BETWEEN 1 AND 200),
  -- A copy of the text, so SMS retention clearing ownline_messages never changes what is still to be pushed.
  body text NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','DELIVERED')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  CHECK ((status = 'DELIVERED') = (delivered_at IS NOT NULL))
);
CREATE INDEX ownline_herosms_outbox_due ON ownline_herosms_sms_outbox(next_attempt_at, id) WHERE status = 'PENDING';
CREATE INDEX ownline_herosms_outbox_activation ON ownline_herosms_sms_outbox(activation_id);

-- Why a number may not join the pool now (NULL = it may). One definition for the admin API and the trigger.
CREATE FUNCTION ownline_herosms_join_blocker(p_number uuid) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM phone_numbers n JOIN shops s ON s.connection_id=n.upstream_account_id
        AND s.kind='OFFICIAL' AND s.status='ACTIVE' WHERE n.id=p_number) THEN 'NOT_OFFICIAL'
    WHEN EXISTS (SELECT 1 FROM ownline_leases l WHERE l.number_id=p_number AND l.status IN ('ACTIVE','HELD')) THEN 'LEASED'
    WHEN EXISTS (SELECT 1 FROM ownline_number_locks k WHERE k.number_id=p_number AND k.expires_at>clock_timestamp()) THEN 'LOCKED'
    WHEN EXISTS (SELECT 1 FROM ownline_otp_orders o WHERE o.number_id=p_number AND o.status='WAITING') THEN 'OTP_WAITING'
    WHEN EXISTS (SELECT 1 FROM ownline_leases l WHERE l.number_id=p_number
        AND GREATEST(l.created_at, l.expires_at, COALESCE(l.released_at, l.created_at)) > now() - interval '60 days')
      OR EXISTS (SELECT 1 FROM ownline_lease_periods p WHERE p.number_id=p_number AND p.ends_at > now() - interval '60 days')
      THEN 'RECENT_LEASE'
    WHEN EXISTS (SELECT 1 FROM ownline_otp_orders o
        WHERE o.number_id=p_number AND GREATEST(o.created_at, COALESCE(o.settled_at, o.created_at)) > now() - interval '60 days')
      THEN 'RECENT_OTP'
  END
$f$;

CREATE FUNCTION ownline_herosms_numbers_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE reason text;
BEGIN
  IF NEW.enabled AND (TG_OP = 'INSERT' OR NOT OLD.enabled) THEN
    reason := ownline_herosms_join_blocker(NEW.number_id);
    IF reason IS NOT NULL THEN
      RAISE EXCEPTION 'OWNLINE_HEROSMS_INELIGIBLE:%', reason USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$f$;
CREATE TRIGGER ownline_herosms_numbers_guard BEFORE INSERT OR UPDATE OF enabled ON ownline_herosms_numbers
  FOR EACH ROW EXECUTE FUNCTION ownline_herosms_numbers_guard();

-- Backstop on every OwnLine allocation table: a pool number (or one within 60 days of leaving) is refused.
CREATE FUNCTION ownline_herosms_reserved(p_number uuid) RETURNS boolean LANGUAGE sql STABLE AS $f$
  SELECT EXISTS (SELECT 1 FROM ownline_herosms_numbers h WHERE h.number_id=p_number
    AND (h.enabled OR h.active_activation_id IS NOT NULL OR h.disabled_at > now() - interval '60 days'))
$f$;
CREATE FUNCTION ownline_herosms_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF ownline_herosms_reserved(NEW.number_id) THEN
    RAISE EXCEPTION 'OWNLINE_HEROSMS_RESERVED: number % is reserved for HeroSMS', NEW.number_id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$f$;
CREATE TRIGGER ownline_leases_herosms_guard BEFORE INSERT ON ownline_leases
  FOR EACH ROW EXECUTE FUNCTION ownline_herosms_allocation_guard();
CREATE TRIGGER ownline_number_locks_herosms_guard BEFORE INSERT ON ownline_number_locks
  FOR EACH ROW EXECUTE FUNCTION ownline_herosms_allocation_guard();
CREATE TRIGGER ownline_number_listings_herosms_guard BEFORE INSERT OR UPDATE OF listed ON ownline_number_listings
  FOR EACH ROW WHEN (NEW.listed) EXECUTE FUNCTION ownline_herosms_allocation_guard();
CREATE TRIGGER ownline_otp_orders_herosms_guard BEFORE INSERT ON ownline_otp_orders
  FOR EACH ROW EXECUTE FUNCTION ownline_herosms_allocation_guard();

END $ownline$;
