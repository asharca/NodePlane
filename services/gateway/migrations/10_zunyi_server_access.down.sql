ALTER TABLE oversea_access_grants
    DROP COLUMN IF EXISTS zunyi_session_expires_at,
    DROP COLUMN IF EXISTS zunyi_server_enabled,
    DROP COLUMN IF EXISTS allow_zunyi_server,
    DROP COLUMN IF EXISTS allow_oversea;

ALTER TABLE oversea_access_requests
    DROP COLUMN IF EXISTS request_zunyi_server,
    DROP COLUMN IF EXISTS request_oversea;
