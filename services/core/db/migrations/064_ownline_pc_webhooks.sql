-- Lease-family PinClode receive webhooks: one secret and one routing token per agent PC connection, plus event dedup.
-- A verified push only schedules an immediate pull of that connection; messages are still imported by the Worker.
DO $ownline$
BEGIN
  IF COALESCE(current_setting('app.site_id', true),'') NOT IN ('ownline','duplex') THEN
    RETURN;
  END IF;

  CREATE TABLE ownline_pc_webhooks (
    connection_id uuid PRIMARY KEY REFERENCES upstream_accounts(id),
    -- Path token in the callback URL; identifies the connection before the body is trusted.
    route_token text NOT NULL UNIQUE CHECK (route_token ~ '^[A-Za-z0-9_-]{32,64}$'),
    -- AES-256-GCM (iv 12 | tag 16 | ciphertext) of the PinClode signing secret.
    secret_encrypted bytea NOT NULL CHECK (octet_length(secret_encrypted) > 28),
    enabled boolean NOT NULL DEFAULT true,
    last_event_at timestamptz,
    last_test_at timestamptz,
    last_rejected_at timestamptz,
    last_rejected_reason varchar(80),
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE ownline_pc_webhook_events (
    connection_id uuid NOT NULL REFERENCES upstream_accounts(id),
    event_id varchar(200) NOT NULL,
    event varchar(60) NOT NULL,
    test boolean NOT NULL DEFAULT false,
    received_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (connection_id, event_id)
  );
  CREATE INDEX ownline_pc_webhook_events_received ON ownline_pc_webhook_events(received_at);
END
$ownline$;
