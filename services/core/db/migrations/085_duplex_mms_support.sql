-- Duplex MMS outbound, inbound attachment metadata, and ephemeral public media hosting (2026-12-08).
-- Duplex only; other sites only advance the migration ledger.
DO $duplex$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN RETURN; END IF;

  -- 1. Extend outbound messages to support MMS (SMS rows default to message_kind = 'SMS').
  ALTER TABLE duplex_outbound_messages
    DROP CONSTRAINT IF EXISTS duplex_outbound_messages_content_check;
  ALTER TABLE duplex_outbound_messages
    ADD COLUMN IF NOT EXISTS message_kind text NOT NULL DEFAULT 'SMS'
      CHECK (message_kind IN ('SMS', 'MMS')),
    ADD COLUMN IF NOT EXISTS mms_subject text,
    ADD COLUMN IF NOT EXISTS media_type text
      CHECK (media_type IS NULL OR media_type IN ('image_text', 'audio', 'video')),
    ADD COLUMN IF NOT EXISTS media_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]'::jsonb;
  ALTER TABLE duplex_outbound_messages
    DROP CONSTRAINT IF EXISTS duplex_outbound_messages_content_or_media_check;
  ALTER TABLE duplex_outbound_messages
    ADD CONSTRAINT duplex_outbound_messages_content_or_media_check CHECK (
      (message_kind = 'SMS' AND char_length(content) BETWEEN 1 AND 1600)
      OR (message_kind = 'MMS' AND char_length(content) <= 4000
          AND (char_length(content) > 0 OR jsonb_array_length(media_urls) > 0))
    );

  -- 2. Extend inbound messages with optional MMS metadata (SMS rows stay 'SMS' with empty attachments).
  ALTER TABLE ownline_messages
    ADD COLUMN IF NOT EXISTS message_kind text NOT NULL DEFAULT 'SMS'
      CHECK (message_kind IN ('SMS', 'MMS')),
    ADD COLUMN IF NOT EXISTS mms_subject text,
    ADD COLUMN IF NOT EXISTS media_type text,
    ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]'::jsonb;

  -- 3. Public-fetchable ephemeral media store for outbound MMS (PinClode fetches mediaUrls asynchronously).
  CREATE TABLE IF NOT EXISTS duplex_mms_media (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id),
    lease_id uuid NOT NULL REFERENCES ownline_leases(id),
    token text NOT NULL UNIQUE CHECK (char_length(token) BETWEEN 24 AND 128),
    file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 180),
    content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/gif','image/webp','audio/mpeg','video/mp4')),
    byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 5242880),
    data bytea NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS duplex_mms_media_expires ON duplex_mms_media(expires_at);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'duplex_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE duplex_mms_media TO duplex_app;
  END IF;
END
$duplex$;
