-- One table per driver: the sign-in that migration 202 kept in driver_credentials moves onto drivers itself, the same way
-- users holds the student/admin sign-in. A driver with username/password_hash NULL simply has no sign-in.
-- Runs inside the migration transaction (pool.js): the columns are added, every existing login is copied, then the old table is
-- dropped. If any step fails, nothing changes.
ALTER TABLE drivers
  ADD COLUMN IF NOT EXISTS username TEXT,
  ADD COLUMN IF NOT EXISTS password_hash TEXT,                  -- bcrypt only, never the password
  ADD COLUMN IF NOT EXISTS failed_logins INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS login_created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS login_created_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS login_updated_at TIMESTAMPTZ;

DO $$
BEGIN
  IF to_regclass('driver_credentials') IS NOT NULL THEN
    UPDATE drivers d SET
      username = c.username, password_hash = c.password_hash, failed_logins = c.failed_logins, locked_until = c.locked_until,
      last_login_at = c.last_login_at, login_created_by = c.created_by, login_created_at = c.created_at, login_updated_at = c.updated_at
    FROM driver_credentials c WHERE c.driver_id = d.id;
  END IF;
END $$;

-- Usernames stay unique regardless of case (as in 202); drivers without a sign-in (NULL) do not collide.
CREATE UNIQUE INDEX IF NOT EXISTS uq_drivers_username ON drivers (lower(username));
-- A sign-in is a username AND a hash, or neither.
ALTER TABLE drivers DROP CONSTRAINT IF EXISTS drivers_login_pair;
ALTER TABLE drivers ADD CONSTRAINT drivers_login_pair CHECK ((username IS NULL) = (password_hash IS NULL));

DROP TABLE IF EXISTS driver_credentials;
