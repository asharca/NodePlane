CREATE TABLE IF NOT EXISTS proxy_account_host_minute_stats (
    bucket_ts      TIMESTAMPTZ NOT NULL,
    account        TEXT NOT NULL,
    client_ip      TEXT NOT NULL DEFAULT '',
    host           TEXT NOT NULL,
    hits           INTEGER NOT NULL DEFAULT 0,
    upload_bytes   BIGINT NOT NULL DEFAULT 0,
    download_bytes BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket_ts, account, client_ip, host)
);

CREATE INDEX IF NOT EXISTS idx_pah_account_bucket
    ON proxy_account_host_minute_stats (account, bucket_ts DESC);

CREATE INDEX IF NOT EXISTS idx_pah_host_bucket
    ON proxy_account_host_minute_stats (host, bucket_ts DESC);

CREATE INDEX IF NOT EXISTS idx_pah_bucket
    ON proxy_account_host_minute_stats (bucket_ts DESC);

CREATE INDEX IF NOT EXISTS idx_traffic_source_bucket
    ON traffic_minute_stats (source_ip, bucket_ts DESC);

ALTER TABLE gateway_device_aliases
    ADD COLUMN IF NOT EXISTS is_infrastructure BOOLEAN NOT NULL DEFAULT false;

INSERT INTO gateway_device_aliases (ip, router_comment, site, is_infrastructure)
VALUES
    ('127.0.0.1', 'Hysteria2 独立入站 (28585)', '远程代理', true),
    ('192.168.122.1', 'Hysteria2 远程入口 (10.0.10.2)', '远程代理', true),
    ('Inner', '网关内部连接', '网关', true)
ON CONFLICT (ip) DO UPDATE SET is_infrastructure = true;
