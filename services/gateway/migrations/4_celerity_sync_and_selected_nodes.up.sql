ALTER TABLE gateway_relay_entries
    ADD COLUMN IF NOT EXISTS external_source TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS external_id TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_gateway_relay_entries_ext
    ON gateway_relay_entries (user_id, external_source, external_id)
    WHERE external_source <> '';

ALTER TABLE gateway_user_shares
    ADD COLUMN IF NOT EXISTS external_source TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS external_id TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS selected_nodes JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS idx_gateway_user_shares_ext
    ON gateway_user_shares (user_id, external_source, external_id)
    WHERE external_source <> '';
