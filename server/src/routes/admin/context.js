// What every admin route module shares: the database, "load this row or 404", and the paged-list runner.
import { bad, notFound } from '../../util.js';
import { paging, pagedList, filters, listMeta } from '../../services/paging.js';

/** A list without ?limit returns every row up to this many (so the dropdowns that need every row keep working). */
const DEFAULT_LIST_CAP = 2000;
/** With ?limit, a page holds at most this many rows. */
const PAGE_MAX = 100;

/** Largest bus (seats) and so the largest number of seats a trip may open to other routes. */
export const MAX_BUS_CAPACITY = 120;

/** The admin who made the request: the actor of every audit line written by these routes. */
export const actor = (req) => req.user;

export function adminContext(db) {
  /** The row with this id, or a 404 "<label> not found". */
  const exists = async (table, id, label) => {
    const row = await db.get(`SELECT * FROM ${table} WHERE id = ?`, id);
    if (!row) throw notFound(`${label} not found`);
    return row;
  };
  /** An active driver (a bus or trip cannot be given to a deactivated one). */
  const activeDriver = async (id) => {
    const d = await exists('drivers', id, 'Driver');
    if (!d.active) throw bad('Driver is inactive');
    return d;
  };
  // ---- server-side lists (M3 Sprint 3): ?limit=&offset=&sort=&q= plus per-list filters; `total` is always returned.
  // Without ?limit the whole list comes back (up to `cap` rows), so the dropdowns that need every row keep working.
  const list = (q, { select, base, filter = filters(), sorts, defaultSort, cap = DEFAULT_LIST_CAP }) =>
    pagedList(db, {
      select,
      base,
      where: filter.where,
      params: filter.params,
      page: paging(q.limit ? q : { ...q, limit: cap }, { sorts, defaultSort, maxLimit: q.limit ? PAGE_MAX : cap }),
    });
  return { db, exists, activeDriver, list, meta: listMeta, filters };
}
