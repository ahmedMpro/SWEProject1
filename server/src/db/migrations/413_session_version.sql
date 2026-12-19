-- Final Phase II audit (6.7): a session ends when the credentials behind it change.
--
-- A sign-in cookie is a signed token that lasts 8 hours. Until now, changing or resetting a password, replacing or removing a
-- driver's sign-in, or deactivating then reactivating a student left every cookie issued before still working. Each account now
-- has a session_version; the cookie carries the value it was issued with ("sv") and is refused once the account's value has
-- moved on. The value goes up on: password change, password reset, driver sign-in replaced or removed, student deactivated.
--
-- Additive only: existing rows get 0, and a cookie issued before this migration (no "sv") counts as 0, so nobody is signed out
-- by the upgrade itself.
ALTER TABLE users   ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;
