-- Widen duplex_mms_media.content_type CHECK constraint to match contracts/API audio & image MIME types (2026-12-10).
-- Strictly scoped to duplex (no-op on ownline or when duplex_mms_media is absent). Additive CHECK widening only.
DO $duplex$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN
    RETURN;
  END IF;

  IF to_regclass('public.duplex_mms_media') IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE duplex_mms_media
    DROP CONSTRAINT IF EXISTS duplex_mms_media_content_type_check;

  ALTER TABLE duplex_mms_media
    ADD CONSTRAINT duplex_mms_media_content_type_check
    CHECK (content_type IN (
      'image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp',
      'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav',
      'video/mp4'
    ));
END
$duplex$;
