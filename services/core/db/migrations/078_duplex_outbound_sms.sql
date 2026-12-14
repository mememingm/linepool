-- Duplex outbound SMS (2026-11-26, DUPLEX-SEND-PLAN T4). Duplex only; other sites only advance the migration ledger.
-- A buyer sends from a number they lease, only while the lease's tier includes SEND and sending is switched on.
-- PinClode's application API has no send-status webhook yet, so the Worker polls /sms/outbound/{id}.
DO $duplex$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN RETURN; END IF;

  -- One row, edited by the administrator. Sending starts switched off.
  CREATE TABLE duplex_site_settings (
    id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    send_enabled boolean NOT NULL DEFAULT false,
    updated_by uuid REFERENCES users(id),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  INSERT INTO duplex_site_settings(id) VALUES (1) ON CONFLICT (id) DO NOTHING;

  CREATE TABLE duplex_outbound_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lease_id uuid NOT NULL REFERENCES ownline_leases(id),
    user_id uuid NOT NULL REFERENCES users(id),
    number_id uuid NOT NULL REFERENCES phone_numbers(id),
    connection_id uuid NOT NULL REFERENCES upstream_accounts(id),
    sender_number text NOT NULL,
    recipient text NOT NULL CHECK (recipient ~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$'),
    content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 1600),
    idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SUBMITTING','QUEUED','SENDING','SENT','DELIVERED',
      'UNDELIVERABLE','FAILED','UNCERTAIN')),
    -- PinClode task id (OUT-<digits>); set once the send was accepted.
    provider_message_id text UNIQUE CHECK (provider_message_id IS NULL OR provider_message_id ~ '^OUT-[0-9]+$'),
    -- Submissions reuse the row id as PinClode's Idempotency-Key, so a retry after an unknown outcome returns the same
    -- task instead of a second SMS. After 3 unknown outcomes the row becomes UNCERTAIN.
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    claim_token uuid,
    claim_deadline timestamptz,
    next_check_at timestamptz NOT NULL DEFAULT now(),
    checks integer NOT NULL DEFAULT 0 CHECK (checks >= 0),
    error_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, idempotency_key),
    CHECK ((claim_token IS NULL) = (claim_deadline IS NULL))
  );
  CREATE INDEX duplex_outbound_lease_peer ON duplex_outbound_messages(lease_id, recipient, created_at DESC);
  CREATE INDEX duplex_outbound_due ON duplex_outbound_messages(next_check_at)
    WHERE status IN ('PENDING','SUBMITTING','QUEUED','SENDING','SENT');
END
$duplex$;
