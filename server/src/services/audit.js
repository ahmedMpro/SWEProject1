import { insertRow } from '../db/rows.js';

/** The longest detail text kept in one audit line. */
export const AUDIT_DETAIL_MAX = 500;

/**
 * Write one audit_log row. Async: callers must `await audit(...)` (inside db.tx it joins the transaction).
 * `actor` is a users row, `{ id: null, name }` for a driver or the system, or null ('system').
 */
export async function audit(db, { actor = null, action, entity, id = null, detail = null }) {
  await insertRow(db, 'audit_log', {
    actor_id: actor?.id ?? null,
    actor_name: actor?.name ?? 'system',
    action,
    entity,
    entity_id: id ?? null,
    detail: detail ? String(detail).slice(0, AUDIT_DETAIL_MAX) : null,
  });
}
