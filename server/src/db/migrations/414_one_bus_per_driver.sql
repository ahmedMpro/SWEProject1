-- Final Phase II audit (6.5): one driver drives one bus (QA-BR002), enforced by the database itself.
-- Drivers > Assign always emptied the driver's previous bus, but the bus form (POST/PUT /api/admin/buses) accepted any active
-- driver, so the same person could be the driver of two buses. The API now refuses that (409 driver_has_bus); this index stops
-- anything the API misses (two requests at once, a script, a manual UPDATE).
-- Same approach as 406: a database that already holds such a pair would make CREATE UNIQUE INDEX fail and block the server from
-- starting, so in that case the index is skipped with a warning (no row is changed or deleted). A migration runs only once, so
-- after fixing the pair (Admin > Drivers > Assign the driver to the bus they really drive: that empties the other one), create
-- the index by hand with the statement below.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM buses WHERE driver_id IS NOT NULL GROUP BY driver_id HAVING COUNT(*) > 1) THEN
    RAISE WARNING 'buses: a driver is assigned to more than one bus, unique index uq_buses_driver NOT created. List: SELECT driver_id, array_agg(number) FROM buses WHERE driver_id IS NOT NULL GROUP BY driver_id HAVING COUNT(*) > 1; fix them in Admin > Drivers > Assign, then run: CREATE UNIQUE INDEX IF NOT EXISTS uq_buses_driver ON buses (driver_id) WHERE driver_id IS NOT NULL;';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS uq_buses_driver ON buses (driver_id) WHERE driver_id IS NOT NULL;
  END IF;
END $$;
