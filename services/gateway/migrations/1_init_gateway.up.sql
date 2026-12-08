CREATE TABLE IF NOT EXISTS gateway_config (
    user_id                 TEXT PRIMARY KEY,
    mihomo_api_url          TEXT NOT NULL DEFAULT 'http://host.docker.internal:9090',
    mihomo_secret           TEXT NOT NULL DEFAULT '',
    auto_refresh_after_check BOOLEAN NOT NULL DEFAULT true,
    auto_refresh_providers  JSONB NOT NULL DEFAULT '["Pool-Relay","Pool-AI","Pool-Fast","Pool-General","Rhzy"]'::jsonb,
    claude_guard_enabled    BOOLEAN NOT NULL DEFAULT true,
    claude_group_name       TEXT NOT NULL DEFAULT 'Claude',
    residential_group_name  TEXT NOT NULL DEFAULT '住宅IP',
    residential_proxy_names JSONB NOT NULL DEFAULT '["🏠静态住宅ip","住宅IP"]'::jsonb,
    celerity_panel_url      TEXT NOT NULL DEFAULT 'https://oversea.rhzy.ai',
    traffic_retention_days  INT NOT NULL DEFAULT 14,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS gateway_sync_logs (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL,
    trigger_type  TEXT NOT NULL,
    providers     JSONB NOT NULL DEFAULT '[]'::jsonb,
    status        TEXT NOT NULL,
    error_message TEXT NOT NULL DEFAULT '',
    duration_ms   INT NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gateway_sync_logs_user_time
    ON gateway_sync_logs (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS traffic_minute_stats (
    bucket_ts      TIMESTAMPTZ NOT NULL,
    source_ip      TEXT NOT NULL,
    host           TEXT NOT NULL,
    outbound       TEXT NOT NULL,
    rule_group     TEXT NOT NULL,
    process        TEXT NOT NULL,
    upload_bytes   BIGINT NOT NULL DEFAULT 0,
    download_bytes BIGINT NOT NULL DEFAULT 0,
    conn_hits      INT NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket_ts, source_ip, host, outbound, rule_group, process)
);

CREATE INDEX IF NOT EXISTS idx_traffic_bucket
    ON traffic_minute_stats (bucket_ts DESC);

CREATE INDEX IF NOT EXISTS idx_traffic_outbound_bucket
    ON traffic_minute_stats (outbound, bucket_ts DESC);

CREATE INDEX IF NOT EXISTS idx_traffic_group_bucket
    ON traffic_minute_stats (rule_group, bucket_ts DESC);
