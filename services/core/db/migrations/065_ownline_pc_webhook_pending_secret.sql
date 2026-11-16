-- Lease-family PC webhooks: PinClode asks for the callback URL before it reveals the signing secret, so an agent can
-- issue the URL first (secret NULL) and save the secret afterwards. Pushes are rejected until a secret is stored.
DO $ownline$
BEGIN
  IF COALESCE(current_setting('app.site_id', true),'') NOT IN ('ownline','duplex') THEN
    RETURN;
  END IF;

  ALTER TABLE ownline_pc_webhooks ALTER COLUMN secret_encrypted DROP NOT NULL;
END
$ownline$;
