// Write a row from an object instead of a long list of positional `?` arguments, so a column and its value can never drift
// apart (an INSERT with 12 placeholders and 12 arguments in a separate list was the usual way to get them out of order).
// Column names come from code only, never from a request.

const COLUMN = /^[a-z_][a-z0-9_]*$/;
function columnsOf(row) {
  const cols = Object.keys(row);
  for (const c of cols) if (!COLUMN.test(c)) throw new Error(`Not a column name: ${c}`);
  return cols;
}
const quote = (c) => (c === 'end' ? '"end"' : c); // the one reserved word used as a column (class_sessions.end)

/** INSERT one row. `suffix` is appended as-is (e.g. 'ON CONFLICT (bus_id, ts) DO NOTHING'). Returns db.run's { changes, id }. */
export function insertRow(db, table, row, suffix = '') {
  const cols = columnsOf(row);
  return db.run(
    `INSERT INTO ${table} (${cols.map(quote).join(', ')}) VALUES (${cols.map(() => '?').join(',')})${suffix ? ` ${suffix}` : ''}`,
    ...cols.map((c) => row[c]),
  );
}

/** UPDATE the row with this id, setting exactly the given columns. Returns db.run's { changes }. */
export function updateRow(db, table, id, row) {
  const cols = columnsOf(row);
  return db.run(
    `UPDATE ${table} SET ${cols.map((c) => `${quote(c)}=?`).join(', ')} WHERE id=?`,
    ...cols.map((c) => row[c]),
    id,
  );
}
