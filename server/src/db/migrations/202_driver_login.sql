-- M2 / Sprint 2: DRV driver view. A driver signs in with their own username + password (never a student or admin account).
-- The drivers table stays as it is (name, phone, license, active); the login lives beside it so no existing table changes.
-- Only a bcrypt hash is stored. The driver's own cookie (cm_driver) is separate from the student and admin cookies.
CREATE TABLE IF NOT EXISTS driver_credentials (
  driver_id INTEGER PRIMARY KEY REFERENCES drivers(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_driver_username ON driver_credentials (lower(username));
