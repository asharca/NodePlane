CREATE TABLE IF NOT EXISTS gateway_relay_entries (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL,
    name             TEXT NOT NULL,
    protocol         TEXT NOT NULL,
    server           TEXT NOT NULL,
    port             INTEGER NOT NULL,
    sni              TEXT NOT NULL DEFAULT '',
    skip_cert_verify BOOLEAN NOT NULL DEFAULT FALSE,
    default_auth     TEXT NOT NULL DEFAULT '',
    up_mbps          INTEGER NOT NULL DEFAULT 0,
    down_mbps        INTEGER NOT NULL DEFAULT 0,
    extra_json       JSONB NOT NULL DEFAULT '{}'::jsonb,
    enabled          BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order       INTEGER NOT NULL DEFAULT 0,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gateway_relay_entries_user
    ON gateway_relay_entries (user_id, sort_order, created_at);

CREATE TABLE IF NOT EXISTS gateway_user_shares (
    id                   TEXT PRIMARY KEY,
    user_id              TEXT NOT NULL,
    name                 TEXT NOT NULL,
    token                TEXT NOT NULL UNIQUE,
    enabled              BOOLEAN NOT NULL DEFAULT TRUE,
    expires_at           TIMESTAMPTZ NULL,
    relay_mode           TEXT NOT NULL DEFAULT 'relay',
    relay_entry_ids      JSONB NOT NULL DEFAULT '[]'::jsonb,
    relay_auth_override  TEXT NOT NULL DEFAULT '',
    bound_proxy_source   TEXT NOT NULL DEFAULT '',
    bound_proxy_account  TEXT NOT NULL DEFAULT '',
    include_subs         JSONB NOT NULL DEFAULT '[]'::jsonb,
    exclude_subs         JSONB NOT NULL DEFAULT '[]'::jsonb,
    countries            JSONB NOT NULL DEFAULT '[]'::jsonb,
    platforms            JSONB NOT NULL DEFAULT '[]'::jsonb,
    min_speed_kbps       INTEGER NOT NULL DEFAULT 0,
    max_latency_ms       INTEGER NOT NULL DEFAULT 0,
    top_n                INTEGER NOT NULL DEFAULT 0,
    exclude_name         TEXT NOT NULL DEFAULT '',
    route_lan_via_relay  BOOLEAN NOT NULL DEFAULT FALSE,
    remark               TEXT NOT NULL DEFAULT '',
    pull_count           BIGINT NOT NULL DEFAULT 0,
    last_pulled_at       TIMESTAMPTZ NULL,
    last_client_ip       TEXT NOT NULL DEFAULT '',
    last_user_agent      TEXT NOT NULL DEFAULT '',
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gateway_user_shares_user
    ON gateway_user_shares (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS gateway_share_pull_logs (
    id         BIGSERIAL PRIMARY KEY,
    share_id   TEXT NOT NULL REFERENCES gateway_user_shares(id) ON DELETE CASCADE,
    client_ip  TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    target     TEXT NOT NULL DEFAULT 'mihomo',
    node_count INTEGER NOT NULL DEFAULT 0,
    pulled_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gateway_share_pull_logs_share
    ON gateway_share_pull_logs (share_id, pulled_at DESC);
