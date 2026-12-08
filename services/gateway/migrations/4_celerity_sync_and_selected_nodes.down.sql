DROP INDEX IF EXISTS idx_gateway_user_shares_ext;
ALTER TABLE gateway_user_shares
    DROP COLUMN IF EXISTS selected_nodes,
    DROP COLUMN IF EXISTS external_id,
    DROP COLUMN IF EXISTS external_source;

DROP INDEX IF EXISTS idx_gateway_relay_entries_ext;
ALTER TABLE gateway_relay_entries
    DROP COLUMN IF EXISTS external_id,
    DROP COLUMN IF EXISTS external_source;
