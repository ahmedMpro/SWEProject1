-- M4: accessibility information per bus and per collection point. Each flag is three-state: 1 = yes, 0 = no, NULL = not
-- recorded. A bus or stop with no row at all is "not recorded" too: "unknown" must never be shown as "no".
CREATE TABLE IF NOT EXISTS bus_accessibility (
  bus_id INTEGER PRIMARY KEY REFERENCES buses(id) ON DELETE CASCADE,
  ramp INTEGER CHECK (ramp IN (0, 1)),
  priority_seats INTEGER CHECK (priority_seats IN (0, 1)),
  step_free INTEGER CHECK (step_free IN (0, 1)),
  note TEXT,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS stop_accessibility (
  stop_id INTEGER PRIMARY KEY REFERENCES stops(id) ON DELETE CASCADE,
  ramp INTEGER CHECK (ramp IN (0, 1)),
  priority_seats INTEGER CHECK (priority_seats IN (0, 1)),
  step_free INTEGER CHECK (step_free IN (0, 1)),
  note TEXT,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
