// State pattern: one object per trip status. Each state knows
//   next             the statuses a trip may move to from here (the transition table)
//   opens            whether a trip in this status holds its bus and driver ("open": preparing or on the road)
//   enter(db, trip, ctx)   what entering this status writes (services/transit.js setTripStatus calls it)
//   operatorActions(busyElsewhere)  what the bus operator (driver screen, simulator) may press while the bus is in service
//   outOfService     what the operator may press while the bus is out of service
// setTripStatus and allowedActions used to spell all of this out as if/else chains on the status.
import { conflict, nowIso } from '../util.js';

const OUT_OF_SERVICE = Object.freeze({ actions: [], blocked: 'out_of_service' });
const nothing = () => ({ actions: [] });

/** Entering a status that only changes the status column. */
const plainEnter = (status) => (db, trip) => db.run('UPDATE trips SET status=? WHERE id=?', status, trip.id);

const scheduled = {
  next: ['preparing', 'departed', 'cancelled'],
  opens: false,
  enter: plainEnter('scheduled'),
  operatorActions: (busyElsewhere) =>
    busyElsewhere ? { actions: [], blocked: 'bus_busy' } : { actions: ['start', 'depart'] },
  outOfService: OUT_OF_SERVICE,
};

const preparing = {
  next: ['departed', 'cancelled', 'scheduled'],
  opens: true,
  enter: plainEnter('preparing'),
  // undoing "preparing" is always possible: it opens nothing and frees the bus (even out of service, or next to another trip)
  operatorActions: (busyElsewhere) =>
    busyElsewhere ? { actions: ['unprepare'], blocked: 'bus_busy' } : { actions: ['depart', 'unprepare'] },
  outOfService: { actions: ['unprepare'], blocked: 'out_of_service' },
};

const departed = {
  next: ['completed', 'cancelled'],
  opens: true,
  async enter(db, trip, { driverId }) {
    // QA-BR003: nobody may be shown "on the road" without a named driver. The bus's driver fills in for an unassigned trip.
    if (driverId == null)
      throw conflict('This trip has no driver. Assign a driver to the bus or the trip first', 'no_driver');
    await db.run(
      "UPDATE trips SET status='departed', actual_departure=?, progress_m=0, speed_mps=NULL, off_route=0, driver_id=? WHERE id=?",
      nowIso(),
      driverId,
      trip.id,
    );
  },
  operatorActions: () => ({ actions: ['complete'] }),
  outOfService: OUT_OF_SERVICE,
};

const completed = {
  next: [],
  opens: false,
  async enter(db, trip) {
    await db.run("UPDATE trips SET status='completed', completed_at=? WHERE id=?", nowIso(), trip.id);
    await db.run("UPDATE reservations SET status='completed' WHERE trip_id=? AND status='confirmed'", trip.id);
  },
  operatorActions: nothing,
  outOfService: OUT_OF_SERVICE,
};

const cancelled = {
  next: [],
  opens: false,
  async enter(db, trip) {
    await db.run("UPDATE trips SET status='cancelled', completed_at=? WHERE id=?", nowIso(), trip.id);
    await db.run(
      "UPDATE reservations SET status='cancelled', cancelled_at=?, cancelled_by='system' WHERE trip_id=? AND status='confirmed'",
      nowIso(),
      trip.id,
    );
  },
  operatorActions: nothing,
  outOfService: OUT_OF_SERVICE,
};

export const TRIP_STATES = Object.freeze({ scheduled, preparing, departed, completed, cancelled });
export const TRIP_STATUSES = Object.keys(TRIP_STATES);
/** The statuses in which a trip holds its bus (and driver): at most one open trip per bus (migration 410). */
export const OPEN_TRIP_STATUSES = TRIP_STATUSES.filter((s) => TRIP_STATES[s].opens);

export const canMove = (from, to) => Boolean(TRIP_STATES[from]?.next.includes(to));

/** What the operator may do with a trip right now (see services/transit.js allowedActions). */
export function operatorActions(trip, bus, busyElsewhere) {
  const state = TRIP_STATES[trip.status];
  if (bus?.status === 'out_of_service') return { ...(state?.outOfService ?? OUT_OF_SERVICE) };
  return state ? state.operatorActions(busyElsewhere) : { actions: [] };
}
