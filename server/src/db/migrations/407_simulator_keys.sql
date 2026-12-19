-- Campus Simulator (docs/SIMULATOR.md). The simulator is a separate app that plays the outside world: it sends GPS through the
-- same POST /api/ingest/batch door a real bus uses, with a device key. A key it was given is marked simulated = 1, so
--  * every position and stop passage that key produces is stored with source 'demo' (shown everywhere as "simulated"), and
--  * the "impossible jump" filter is skipped for it (the simulator can skip ahead along the route; a real device cannot).
-- Real keys (simulated = 0) behave exactly as before.
ALTER TABLE bus_device_keys ADD COLUMN IF NOT EXISTS simulated INTEGER NOT NULL DEFAULT 0 CHECK (simulated IN (0, 1));
