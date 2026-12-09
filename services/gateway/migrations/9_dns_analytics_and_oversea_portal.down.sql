DROP TABLE IF EXISTS oversea_audit_logs;
DROP TABLE IF EXISTS oversea_access_grants;
DROP TABLE IF EXISTS oversea_access_requests;

ALTER TABLE gateway_device_aliases
    DROP COLUMN IF EXISTS owner_display_name,
    DROP COLUMN IF EXISTS owner_user_id;

DROP TABLE IF EXISTS lan_dns_host_minute_stats;
