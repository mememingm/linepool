-- Duplex Copilot thread summary precomputation cache (2026-12-10).
-- Shared across duplex-worker (inbound pre-warm) and duplex-api (zero-wait reads).
-- Strictly scoped to duplex (no-op on ownline).
DO $duplex$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN
    RETURN;
  END IF;

  IF to_regclass('public.ownline_leases') IS NULL THEN
    RETURN;
  END IF;

  CREATE TABLE IF NOT EXISTS duplex_copilot_summary_cache (
    lease_id uuid NOT NULL REFERENCES ownline_leases(id) ON DELETE CASCADE,
    peer text NOT NULL CHECK (char_length(peer) BETWEEN 1 AND 40),
    fingerprint text NOT NULL CHECK (char_length(fingerprint) = 64),
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
    PRIMARY KEY (lease_id, peer)
  );

  CREATE INDEX IF NOT EXISTS duplex_copilot_summary_cache_expires
    ON duplex_copilot_summary_cache(expires_at);

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'duplex_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE duplex_copilot_summary_cache TO duplex_app;
  END IF;
END
$duplex$;
