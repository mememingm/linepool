DO $duplex$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN RETURN; END IF;

  ALTER TABLE ownline_leases
    ADD COLUMN sip_revoked_at timestamptz,
    ADD COLUMN sip_revoke_retry_at timestamptz NOT NULL DEFAULT now();

  CREATE INDEX duplex_lease_sip_revoke_due ON ownline_leases(sip_revoke_retry_at, expires_at, id)
    WHERE status IN ('HELD','RELEASED') AND (sip_revoked_at IS NULL OR sip_revoked_at<expires_at);

  ALTER TABLE duplex_outbound_messages ADD COLUMN sent_confirmed_at timestamptz;
END
$duplex$;
