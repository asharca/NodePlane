ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE users ADD COLUMN IF NOT EXISTS oidc_issuer TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS oidc_sub TEXT;

UPDATE users SET role = 'admin' WHERE username = 'admin';

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_oidc_identity
    ON users (oidc_issuer, oidc_sub)
    WHERE oidc_sub IS NOT NULL;

CREATE TABLE IF NOT EXISTS oidc_states (
    state         TEXT PRIMARY KEY,
    nonce         TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    redirect_uri  TEXT NOT NULL,
    origin        TEXT NOT NULL,
    expires_at    TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS oidc_tickets (
    ticket     TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    id_token   TEXT NOT NULL DEFAULT '',
    origin     TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);
