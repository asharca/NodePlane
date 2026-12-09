ALTER TABLE gateway_device_aliases DROP COLUMN IF EXISTS is_infrastructure;
DROP INDEX IF EXISTS idx_traffic_source_bucket;
DROP TABLE IF EXISTS proxy_account_host_minute_stats;
