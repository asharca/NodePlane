CREATE TABLE IF NOT EXISTS gateway_clash_templates (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL,
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    yaml_content TEXT NOT NULL,
    is_default   BOOLEAN NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gateway_clash_templates_user
    ON gateway_clash_templates(user_id, created_at ASC);

ALTER TABLE gateway_user_shares
    ADD COLUMN IF NOT EXISTS clash_template_id TEXT NOT NULL DEFAULT '';
