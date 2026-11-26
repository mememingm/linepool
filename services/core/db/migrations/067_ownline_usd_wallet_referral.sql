-- OwnLine USD wallet (2026-11-18): one wallet unit is one US cent; a bonus bucket spent before cash; 6% referral rewards.
-- Lease-family sites only (OwnLine, Duplex); LinePool and ONCE record this migration without schema changes.
-- Shared point_accounts/point_ledger stay unchanged: available_points is the total spendable cents (cash + bonus) and
-- ownline_bonus_balances records how much of it is bonus. Referral credits use the existing ADJUSTMENT ledger type.
DO $ownline$
BEGIN
IF COALESCE(current_setting('app.site_id', true),'') NOT IN ('ownline','duplex') THEN RETURN; END IF;

CREATE TABLE ownline_bonus_balances (
  account_id uuid PRIMARY KEY REFERENCES point_accounts(id),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id),
  bonus_points integer NOT NULL DEFAULT 0 CHECK (bonus_points >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE ownline_bonus_balances IS
  'Bonus cents inside point_accounts.available_points (referral rewards, later promotions). Spent before cash; never withdrawable.';

-- Keep bonus <= available: any debit that bypasses the bonus-first order path (e.g. a shop-owner deduction) takes bonus
-- down with it instead of leaving bonus larger than the spendable balance.
CREATE FUNCTION clamp_ownline_bonus_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE ownline_bonus_balances SET bonus_points=GREATEST(NEW.available_points,0),updated_at=now()
    WHERE account_id=NEW.id AND bonus_points>NEW.available_points;
  RETURN NULL;
END $$;
CREATE TRIGGER ownline_bonus_balance_clamp AFTER UPDATE OF available_points ON point_accounts
  FOR EACH ROW WHEN (NEW.available_points < OLD.available_points) EXECUTE FUNCTION clamp_ownline_bonus_balance();

-- How each order was paid. Revenue = cash_points; bonus_points is marketing cost.
CREATE TABLE ownline_order_funding (
  order_id uuid PRIMARY KEY REFERENCES orders(id),
  user_id uuid NOT NULL REFERENCES users(id),
  total_points integer NOT NULL CHECK (total_points > 0),
  bonus_points integer NOT NULL CHECK (bonus_points >= 0),
  cash_points integer NOT NULL CHECK (cash_points >= 0),
  released_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (bonus_points::bigint + cash_points::bigint = total_points::bigint)
);

CREATE TABLE ownline_referral_codes (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{4,16}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One binding per invitee, written once at registration and never changed.
CREATE TABLE ownline_referrals (
  invitee_id uuid PRIMARY KEY REFERENCES users(id),
  inviter_id uuid NOT NULL REFERENCES users(id),
  bound_at timestamptz NOT NULL DEFAULT now(),
  reward_until timestamptz,
  CHECK (invitee_id <> inviter_id)
);
CREATE INDEX ownline_referrals_inviter ON ownline_referrals(inviter_id, bound_at DESC, invitee_id);
CREATE FUNCTION guard_ownline_referral() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Referral bindings are immutable';
END $$;
CREATE TRIGGER ownline_referral_guard BEFORE UPDATE OR DELETE ON ownline_referrals
  FOR EACH ROW EXECUTE FUNCTION guard_ownline_referral();

CREATE TABLE ownline_referral_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
  inviter_id uuid NOT NULL REFERENCES users(id),
  invitee_id uuid NOT NULL REFERENCES users(id),
  order_points integer NOT NULL CHECK (order_points > 0),
  rate_percent integer NOT NULL CHECK (rate_percent BETWEEN 1 AND 100),
  points integer NOT NULL CHECK (points > 0),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','GRANTED','REVOKED')),
  settle_at timestamptz NOT NULL,
  granted_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text,
  ledger_id uuid REFERENCES point_ledger(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status='GRANTED') = (granted_at IS NOT NULL AND ledger_id IS NOT NULL)),
  CHECK ((status='REVOKED') = (revoked_at IS NOT NULL))
);
CREATE INDEX ownline_referral_rewards_due ON ownline_referral_rewards(settle_at, id) WHERE status='PENDING';
CREATE INDEX ownline_referral_rewards_inviter ON ownline_referral_rewards(inviter_id, created_at DESC, id);

-- Official OwnLine prices in cents (cost basis ~$4/number/month: renewal $3 + hosting $1). Agent shops keep their own.
UPDATE ownline_shop_plans p SET points_price=v.cents,version=p.version+1,updated_at=now()
  FROM shops s, (VALUES (30,699),(90,1899),(180,3599),(365,6599)) AS v(days,cents)
  WHERE s.id=p.shop_id AND s.site_id='ownline' AND s.kind='OFFICIAL' AND p.days=v.days AND p.points_price<>v.cents;
UPDATE ownline_shop_hold_plans p SET points_price=v.cents,version=p.version+1,updated_at=now()
  FROM shops s, (VALUES (30,499),(90,1399)) AS v(days,cents)
  WHERE s.id=p.shop_id AND s.site_id='ownline' AND s.kind='OFFICIAL' AND p.days=v.days AND p.points_price<>v.cents;
UPDATE lease_plans SET points_price=699 WHERE storefront_id='ownline' AND days=30 AND points_price<>699;

-- New shops: OwnLine defaults in cents; Duplex keeps the 062 values.
CREATE OR REPLACE FUNCTION seed_ownline_shop_commerce_defaults() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.site_id NOT IN ('ownline','duplex') OR NEW.status<>'ACTIVE' THEN RETURN NEW; END IF;
  IF NEW.site_id='ownline' THEN
    INSERT INTO ownline_shop_hold_plans(shop_id,days,points_price)
      VALUES(NEW.id,30,499),(NEW.id,90,1399) ON CONFLICT(shop_id,days) DO NOTHING;
    IF NEW.kind='OFFICIAL' THEN
      INSERT INTO ownline_shop_plans(shop_id,days,points_price)
        VALUES(NEW.id,90,1899),(NEW.id,180,3599),(NEW.id,365,6599) ON CONFLICT(shop_id,days) DO NOTHING;
    END IF;
    RETURN NEW;
  END IF;
  INSERT INTO ownline_shop_hold_plans(shop_id,days,points_price)
    VALUES(NEW.id,30,60),(NEW.id,90,150) ON CONFLICT(shop_id,days) DO NOTHING;
  IF NEW.kind='OFFICIAL' THEN
    INSERT INTO ownline_shop_plans(shop_id,days,points_price)
      VALUES(NEW.id,90,540),(NEW.id,180,1020),(NEW.id,365,1920) ON CONFLICT(shop_id,days) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

-- One wallet unit = one cent: recharge converts 100 cents to 100 units.
UPDATE recharge_settings SET rules=jsonb_set(jsonb_set(rules,'{exchangeAmountMinor}','100'),'{exchangePoints}','100'),
    version=version+1,updated_at=now()
  WHERE storefront_id='ownline' AND rules IS NOT NULL AND jsonb_typeof(rules)='object'
    AND (rules->'exchangeAmountMinor' IS DISTINCT FROM '100'::jsonb OR rules->'exchangePoints' IS DISTINCT FROM '100'::jsonb);
END
$ownline$;
