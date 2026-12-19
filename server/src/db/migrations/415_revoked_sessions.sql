-- Fourth QA audit (2026-12-17): signing out really ends the session.
--
-- Logout used to clear the cookie only. The cookie is a signed token that stays valid for 8 hours, so a copy taken before
-- logout kept working. Logout now records the token's SHA-256 fingerprint here, and the sign-in check refuses a token whose
-- fingerprint is listed. Only that one token ends: the account's other devices stay signed in (bumping session_version
-- would have signed out everyone sharing an account, e.g. the transport office's admin login).
--
-- Rows are useless once the token has expired anyway; the daily job deletes them (services/auth.js purgeRevokedSessions).
-- Additive only.
CREATE TABLE IF NOT EXISTS revoked_sessions (
  token_hash TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS revoked_sessions_expires_idx ON revoked_sessions (expires_at);
