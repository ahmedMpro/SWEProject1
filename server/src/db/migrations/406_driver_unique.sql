-- QA-D003: two drivers can never share a phone number or a licence number, enforced by the database itself.
-- Phones are compared as digits and "+" only, so "+20 100 123 4567" and "+201001234567" are the same number; licences
-- ignore case. The API (routes/admin.js uniqueDriver) gives the friendly message first; these indexes stop anything the API
-- misses (two requests at once, a script, a manual INSERT).
-- A database that already holds duplicates (an old local copy) would make CREATE UNIQUE INDEX fail and block the server
-- from starting, so in that case the index is skipped with a warning; `npm run db:reset-demo -- --verify-only` lists them.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM drivers WHERE phone IS NOT NULL GROUP BY regexp_replace(phone, '[^0-9+]', '', 'g') HAVING COUNT(*) > 1) THEN
    RAISE WARNING 'drivers: duplicate phone numbers exist, unique index uq_drivers_phone NOT created. Fix the drivers and restart.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS uq_drivers_phone ON drivers ((regexp_replace(phone, '[^0-9+]', '', 'g'))) WHERE phone IS NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM drivers WHERE license_no IS NOT NULL GROUP BY lower(license_no) HAVING COUNT(*) > 1) THEN
    RAISE WARNING 'drivers: duplicate licence numbers exist, unique index uq_drivers_license NOT created. Fix the drivers and restart.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS uq_drivers_license ON drivers (lower(license_no)) WHERE license_no IS NOT NULL;
  END IF;
END $$;
