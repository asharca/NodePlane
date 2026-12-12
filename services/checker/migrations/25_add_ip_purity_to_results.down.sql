ALTER TABLE check_results
    DROP COLUMN IF EXISTS ip_isp,
    DROP COLUMN IF EXISTS ip_proxy,
    DROP COLUMN IF EXISTS ip_hosting;
