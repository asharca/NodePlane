ALTER TABLE oversea_access_requests
    ADD COLUMN IF NOT EXISTS request_oversea BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS request_zunyi_server BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE oversea_access_grants
    ADD COLUMN IF NOT EXISTS allow_oversea BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS allow_zunyi_server BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS zunyi_server_enabled BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS zunyi_session_expires_at TIMESTAMPTZ;
