-- Hosting has no retail order. Its immutable ORDER_RESERVE row is the hold, including
-- the bonus/cash split. A matching ORDER_CAPTURE or ORDER_RELEASE settles it once.
DO $duplex$
BEGIN
  IF COALESCE(current_setting('app.site_id', true), '') <> 'duplex' THEN RETURN; END IF;

  ALTER TABLE point_ledger
    ADD COLUMN hosting_claim_id uuid REFERENCES duplex_usimbox_hosting_claims(id),
    ADD COLUMN hosting_previous_paid_until timestamptz,
    ADD COLUMN hosting_bonus_points integer,
    DROP CONSTRAINT point_ledger_order_reservation_shape,
    ADD CONSTRAINT point_ledger_order_reservation_shape CHECK (
      (hosting_claim_id IS NULL AND hosting_previous_paid_until IS NULL AND hosting_bonus_points IS NULL
        AND (type NOT IN ('ORDER_DEBIT','ORDER_RESERVE','ORDER_CAPTURE','ORDER_RELEASE','ORDER_REFUND')
          OR (reservation_id IS NOT NULL AND reference_id IS NOT NULL)))
      OR (hosting_claim_id IS NOT NULL AND reservation_id IS NULL AND reference_id IS NULL
        AND import_batch_id IS NULL AND type IN ('ORDER_RESERVE','ORDER_CAPTURE','ORDER_RELEASE')
        AND (hosting_previous_paid_until IS NULL OR isfinite(hosting_previous_paid_until))
        AND hosting_bonus_points IS NOT NULL AND hosting_bonus_points BETWEEN 0 AND abs(frozen_delta::bigint))
    );

  -- NULL identifies the initial purchase. Renewals are keyed by the previous paid boundary.
  CREATE UNIQUE INDEX point_ledger_hosting_period_action ON point_ledger (
    hosting_claim_id, COALESCE(hosting_previous_paid_until, '-infinity'::timestamptz), (type='ORDER_RESERVE')
  ) WHERE hosting_claim_id IS NOT NULL;

  CREATE FUNCTION guard_duplex_hosting_ledger() RETURNS trigger LANGUAGE plpgsql AS $guard$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM duplex_usimbox_hosting_claims WHERE id=NEW.hosting_claim_id AND user_id=NEW.user_id) THEN
      RAISE EXCEPTION 'Hosting charge must belong to the claim owner';
    END IF;
    IF NEW.type <> 'ORDER_RESERVE' AND NOT EXISTS (
      SELECT 1 FROM point_ledger r WHERE r.account_id=NEW.account_id AND r.type='ORDER_RESERVE'
        AND r.business_id=NEW.business_id AND r.hosting_claim_id=NEW.hosting_claim_id
        AND r.hosting_previous_paid_until IS NOT DISTINCT FROM NEW.hosting_previous_paid_until
        AND r.frozen_delta::bigint = -NEW.frozen_delta::bigint AND r.hosting_bonus_points=NEW.hosting_bonus_points
    ) THEN
      RAISE EXCEPTION 'Hosting settlement must match the original reservation';
    END IF;
    RETURN NEW;
  END $guard$;
  CREATE TRIGGER duplex_hosting_ledger_guard BEFORE INSERT ON point_ledger
    FOR EACH ROW WHEN (NEW.hosting_claim_id IS NOT NULL) EXECUTE FUNCTION guard_duplex_hosting_ledger();
END $duplex$;
