-- Buyer keys belong to one account on one selling shop. Only the digest and display suffix are retained.
DO $ownline$
BEGIN
  IF current_setting('app.site_id', true) IS DISTINCT FROM 'ownline' THEN RETURN; END IF;

  CREATE TABLE ownline_buyer_api_keys (
    user_id uuid PRIMARY KEY REFERENCES users(id),
    shop_id uuid NOT NULL REFERENCES shops(id),
    key_hash bytea NOT NULL UNIQUE CHECK (octet_length(key_hash)=32),
    suffix text NOT NULL CHECK (length(suffix)=6),
    created_at timestamptz NOT NULL DEFAULT now()
  );
  ALTER TABLE ownline_forward_targets DROP CONSTRAINT ownline_forward_targets_content_mode_check;
  ALTER TABLE ownline_forward_targets ADD CONSTRAINT ownline_forward_targets_content_mode_check
    CHECK (content_mode IN ('CODE_ONLY','FULL') OR (channel='WEBHOOK' AND content_mode='EVENT'));
END
$ownline$;
