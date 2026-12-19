-- Campus Simulator (docs/SIMULATOR.md): raw fixes sent with a simulator key are kept in gps_fixes like any device's, marked
-- simulated = 1, so the GPS history never mixes real and simulated fixes. Real devices' fixes keep simulated = 0.
ALTER TABLE gps_fixes ADD COLUMN IF NOT EXISTS simulated INTEGER NOT NULL DEFAULT 0 CHECK (simulated IN (0, 1));
