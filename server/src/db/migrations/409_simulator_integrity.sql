-- Campus Simulator integrity (docs/SIMULATOR_AUDIT.md).
--
-- 1. Stop passages produced by a simulator key are stored as 'simulator'. The simulator can skip ahead and run at 2x/4x, so
--    those times are not how long a bus really takes: the smart ETA, the "slower than usual" check and the accuracy report never
--    learn from them. Seeded history keeps 'demo' (a recorded track driven at real speed, labelled "simulated history").
ALTER TABLE stop_passages DROP CONSTRAINT IF EXISTS stop_passages_source_check;
ALTER TABLE stop_passages ADD CONSTRAINT stop_passages_source_check CHECK (source IN ('device','driver','demo','simulator'));

-- 2. When the simulator app was last heard from for this key (POST /api/sim/heartbeat). A simulator key not heard from for a
--    few minutes was abandoned (tab closed, computer asleep) and is released by the server loop.
ALTER TABLE bus_device_keys ADD COLUMN IF NOT EXISTS sim_seen_at TIMESTAMPTZ;

-- 3. An anomaly raised for a bus whose position came from the simulator, so admins can tell it from a real one.
ALTER TABLE anomalies ADD COLUMN IF NOT EXISTS simulated INTEGER NOT NULL DEFAULT 0 CHECK (simulated IN (0, 1));
