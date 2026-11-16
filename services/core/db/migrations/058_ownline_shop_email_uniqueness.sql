-- OwnLine only: make buyer email unique inside the official scope or a single agent shop.
-- Authentication, recovery, profile updates, administrator grants and seeds already resolve shop scope.
-- No shared guard function or LP/ONCE constraint is replaced by this migration.
DO $ownline$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'ownline' THEN
    RETURN;
  END IF;

  ALTER TABLE users DROP CONSTRAINT users_email_key;
  CREATE UNIQUE INDEX users_email_official ON users(email) WHERE shop_id IS NULL;
  CREATE UNIQUE INDEX users_email_per_shop ON users(shop_id, email) WHERE shop_id IS NOT NULL;
END
$ownline$;
