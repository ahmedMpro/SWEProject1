-- M1 / Sprint 3: indexes for the queries that were slowest on a realistic data size (see docs/PERFORMANCE.md).
-- Measured with EXPLAIN ANALYZE on ~56k trips, 560k reservations, 400k notifications, 300k audit rows (server/scripts/perf-explain.js).
-- Indexes only: no table is changed and no data moves. IF NOT EXISTS keeps the file safe to run twice.

-- "My reservations" / history: was a full scan of reservations for one student.
CREATE INDEX IF NOT EXISTS idx_res_user ON reservations(user_id, id DESC);
-- "My issue reports": was a full scan of issue_reports.
CREATE INDEX IF NOT EXISTS idx_issue_user ON issue_reports(user_id, id DESC);
-- Audit log filtered by entity: the total count scanned every row; now an index-only scan.
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, id DESC);
-- Everyone on a route (notification fan-out, route changes): was a full scan of users. Also serves the ON DELETE SET NULL of routes.
CREATE INDEX IF NOT EXISTS idx_users_route ON users(route_id);
-- Trips of a bus ("is this bus on a trip?", "does it have history?", and the cascade when a bus is deleted): was a full scan of trips.
CREATE INDEX IF NOT EXISTS idx_trips_bus ON trips(bus_id, status);
