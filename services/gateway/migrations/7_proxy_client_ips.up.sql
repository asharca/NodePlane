CREATE TABLE IF NOT EXISTS proxy_account_client_ips (
    source         TEXT NOT NULL DEFAULT 'hysteria2',
    instance       TEXT NOT NULL,
    account        TEXT NOT NULL,
    client_ip      TEXT NOT NULL,
    ip_region      TEXT NOT NULL DEFAULT '',
    active_conns   INTEGER NOT NULL DEFAULT 0,
    connect_count  BIGINT NOT NULL DEFAULT 0,
    first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (source, instance, account, client_ip)
);

CREATE INDEX IF NOT EXISTS idx_proxy_client_ips_last_seen
    ON proxy_account_client_ips (last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_proxy_client_ips_ip
    ON proxy_account_client_ips (client_ip, last_seen_at DESC);
