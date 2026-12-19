-- A bus runs one trip at a time: at most ONE of its trips may be "preparing" or "departed".
--
-- Before this, only a second DEPARTED trip was refused. A bus could prepare trip A, then depart trip B: A stayed "preparing"
-- for the rest of the day, and students on the route were shown "Preparing to leave, about 30 min" for a bus that had already
-- gone (found with the Campus Simulator, 19 Nov 2026). setTripStatus() now refuses it with a sentence; this index is the
-- guarantee when two requests (driver + admin, two taps) race.
--
-- 1. Repair what is already there, so the index can be created. For each bus with more than one open trip:
--    - a "preparing" trip next to another open trip goes back to "scheduled" (it never left: the departed one, or the most
--      recently scheduled preparing one, is kept);
--    - if two trips are both "departed" (only possible through the old race), the older one is closed as completed.
WITH ranked AS (
  SELECT id, status,
         ROW_NUMBER() OVER (PARTITION BY bus_id
                            ORDER BY (status = 'departed') DESC, COALESCE(actual_departure, scheduled_departure) DESC, id DESC) AS rn
  FROM trips WHERE status IN ('preparing', 'departed')
)
UPDATE trips t SET status = CASE WHEN r.status = 'preparing' THEN 'scheduled' ELSE 'completed' END,
                   completed_at = CASE WHEN r.status = 'departed' THEN now() ELSE t.completed_at END
FROM ranked r WHERE t.id = r.id AND r.rn > 1;

-- 2. The rule itself.
CREATE UNIQUE INDEX IF NOT EXISTS trips_one_open_per_bus ON trips (bus_id) WHERE status IN ('preparing', 'departed');
