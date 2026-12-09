CREATE TABLE IF NOT EXISTS lan_dns_host_minute_stats (
    bucket_ts    TIMESTAMPTZ NOT NULL,
    client_ip    TEXT NOT NULL,
    host         TEXT NOT NULL,
    domain_group TEXT NOT NULL DEFAULT '',
    hits         INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket_ts, client_ip, host)
);

CREATE INDEX IF NOT EXISTS idx_lan_dns_client_bucket
    ON lan_dns_host_minute_stats (client_ip, bucket_ts DESC);

CREATE INDEX IF NOT EXISTS idx_lan_dns_bucket
    ON lan_dns_host_minute_stats (bucket_ts DESC);

ALTER TABLE gateway_device_aliases
    ADD COLUMN IF NOT EXISTS owner_user_id TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS owner_display_name TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS oversea_access_requests (
    id                 UUID PRIMARY KEY,
    user_id            TEXT NOT NULL,
    username           TEXT NOT NULL DEFAULT '',
    user_display_name  TEXT NOT NULL DEFAULT '',
    user_email         TEXT NOT NULL DEFAULT '',
    device_ip          TEXT NOT NULL,
    mac_address        TEXT NOT NULL DEFAULT '',
    site               TEXT NOT NULL DEFAULT '',
    router_device      TEXT NOT NULL DEFAULT '',
    requested_duration TEXT NOT NULL DEFAULT 'today',
    reason             TEXT NOT NULL DEFAULT '',
    status             TEXT NOT NULL DEFAULT 'pending',
    reviewed_by        TEXT NOT NULL DEFAULT '',
    reviewed_by_name   TEXT NOT NULL DEFAULT '',
    review_note        TEXT NOT NULL DEFAULT '',
    reviewed_at        TIMESTAMPTZ,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_oversea_requests_status
    ON oversea_access_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_oversea_requests_user
    ON oversea_access_requests (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS oversea_access_grants (
    id                 UUID PRIMARY KEY,
    user_id            TEXT NOT NULL,
    username           TEXT NOT NULL DEFAULT '',
    user_display_name  TEXT NOT NULL DEFAULT '',
    user_email         TEXT NOT NULL DEFAULT '',
    device_ip          TEXT NOT NULL UNIQUE,
    mac_address        TEXT NOT NULL DEFAULT '',
    site               TEXT NOT NULL DEFAULT '',
    router_device      TEXT NOT NULL DEFAULT '',
    grant_mode         TEXT NOT NULL DEFAULT 'today',
    enabled            BOOLEAN NOT NULL DEFAULT false,
    revoked            BOOLEAN NOT NULL DEFAULT false,
    expires_at         TIMESTAMPTZ,
    session_expires_at TIMESTAMPTZ,
    approved_by        TEXT NOT NULL DEFAULT '',
    approved_by_name   TEXT NOT NULL DEFAULT '',
    approval_note      TEXT NOT NULL DEFAULT '',
    ros_synced         BOOLEAN NOT NULL DEFAULT false,
    ros_sync_error     TEXT NOT NULL DEFAULT '',
    ros_synced_at      TIMESTAMPTZ,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_oversea_grants_user
    ON oversea_access_grants (user_id);

CREATE INDEX IF NOT EXISTS idx_oversea_grants_active
    ON oversea_access_grants (enabled, revoked, expires_at);

CREATE TABLE IF NOT EXISTS oversea_audit_logs (
    id            BIGSERIAL PRIMARY KEY,
    actor_user_id TEXT NOT NULL DEFAULT '',
    actor_name    TEXT NOT NULL DEFAULT '',
    action        TEXT NOT NULL,
    device_ip     TEXT NOT NULL DEFAULT '',
    router_device TEXT NOT NULL DEFAULT '',
    detail        TEXT NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_oversea_audit_created
    ON oversea_audit_logs (created_at DESC);
