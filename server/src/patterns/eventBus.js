// Observer pattern: the trip service announces what happened, and listeners decide what to do about it.
// This keeps trip logic free of notification code.
//
// Events (payload always includes `db`):
//   'trip.status'  { db, trip, bus }       a trip moved to preparing / departed / cancelled / ...
//   'trip.delay'   { db, trip, minutes }   an admin changed a trip's delay (`trip` is the row before the change)
import { EventEmitter } from 'node:events';

export const eventBus = new EventEmitter();
