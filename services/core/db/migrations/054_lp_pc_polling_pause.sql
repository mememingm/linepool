-- Admin pause for agent PC polling. Pausing stops message polling only; token refresh keeps running.
ALTER TABLE upstream_accounts
  ADD COLUMN polling_paused_at timestamptz,
  ADD COLUMN polling_paused_by uuid REFERENCES users(id),
  ADD COLUMN polling_pause_reason text CHECK (char_length(polling_pause_reason) BETWEEN 1 AND 200),
  ADD CONSTRAINT pc_polling_pause_shape CHECK (
    (polling_paused_at IS NULL AND polling_paused_by IS NULL AND polling_pause_reason IS NULL)
    OR (polling_paused_at IS NOT NULL AND polling_paused_by IS NOT NULL AND polling_pause_reason IS NOT NULL));
