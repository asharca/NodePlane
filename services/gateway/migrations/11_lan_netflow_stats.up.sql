CREATE TABLE IF NOT EXISTS lan_netflow_host_minute_stats (
    bucket_ts      TIMESTAMPTZ NOT NULL,
    source_ip      TEXT NOT NULL,
    host           TEXT NOT NULL,
    upload_bytes   BIGINT NOT NULL DEFAULT 0,
    download_bytes BIGINT NOT NULL DEFAULT 0,
    packets        BIGINT NOT NULL DEFAULT 0,
    flow_hits      INTEGER NOT NULL DEFAULT 0,
    site           TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (bucket_ts, source_ip, host)
);

CREATE INDEX IF NOT EXISTS idx_lan_netflow_source_bucket
    ON lan_netflow_host_minute_stats (source_ip, bucket_ts DESC);

CREATE INDEX IF NOT EXISTS idx_lan_netflow_bucket
    ON lan_netflow_host_minute_stats (bucket_ts DESC);
