-- Lease-family PC receive webhooks: an optional per-connection callback address; NULL keeps the generated route.
DO $ownline$
BEGIN
  IF COALESCE(current_setting('app.site_id', true),'') NOT IN ('ownline','duplex') THEN
    RETURN;
  END IF;

  ALTER TABLE ownline_pc_webhooks ADD COLUMN callback_url text
    CHECK (callback_url IS NULL OR (length(callback_url) BETWEEN 1 AND 2048 AND callback_url ~* '^https?://'));
  COMMENT ON COLUMN ownline_pc_webhooks.callback_url IS
    'User-supplied receive endpoint; NULL uses the deployment public base and stable account route token.';
END
$ownline$;
