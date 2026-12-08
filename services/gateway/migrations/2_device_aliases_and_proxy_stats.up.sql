CREATE TABLE IF NOT EXISTS gateway_device_aliases (
    ip             TEXT PRIMARY KEY,
    custom_name    TEXT NOT NULL DEFAULT '',
    dhcp_hostname  TEXT NOT NULL DEFAULT '',
    router_comment TEXT NOT NULL DEFAULT '',
    mac_address    TEXT NOT NULL DEFAULT '',
    site           TEXT NOT NULL DEFAULT '',
    last_seen      TIMESTAMPTZ,
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO gateway_device_aliases (ip, router_comment, site) VALUES
    ('10.0.10.1', '遵义主服务器 (10.0.10.2)', '遵义'),
    ('10.0.10.2', '遵义主服务器 (rhzy5468a)', '遵义'),
    ('192.168.122.1', 'Hysteria2 远程入口 (10.0.10.2)', '远程代理'),
    ('127.0.0.1', 's-ui 代理入站 (10.0.10.4)', '远程代理'),
    ('Inner', 'Mihomo 内部/DNS', '网关')
ON CONFLICT (ip) DO NOTHING;

CREATE TABLE IF NOT EXISTS proxy_account_minute_stats (
    bucket_ts      TIMESTAMPTZ NOT NULL,
    source         TEXT NOT NULL,
    instance       TEXT NOT NULL,
    account        TEXT NOT NULL,
    upload_bytes   BIGINT NOT NULL DEFAULT 0,
    download_bytes BIGINT NOT NULL DEFAULT 0,
    online_count   INT NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket_ts, source, instance, account)
);

CREATE INDEX IF NOT EXISTS idx_proxy_account_bucket
    ON proxy_account_minute_stats (bucket_ts DESC);
