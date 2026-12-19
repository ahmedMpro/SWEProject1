// M3: shared server-side paging/sorting for admin lists. Sort keys map to fixed SQL (never user text in ORDER BY).
import { bad, int, oneOf, likePattern, ymdParam } from '../util.js';

/** The zone service dates and "today" are counted in; timestamps are stored in UTC. */
export const SERVICE_TZ = 'Africa/Cairo';
export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;
const MAX_OFFSET = 1e7;

/**
 * Parse ?limit=&offset=&sort= into safe values.
 * `sorts` maps a sort key to a literal ORDER BY clause, e.g. { newest: 'x.id DESC', oldest: 'x.id ASC' }.
 */
export function paging(q, { sorts, defaultSort, defaultLimit = DEFAULT_PAGE_SIZE, maxLimit = MAX_PAGE_SIZE }) {
  const limit = int(q.limit, 'limit', { min: 1, max: maxLimit, optional: true }) ?? defaultLimit;
  const offset = int(q.offset, 'offset', { min: 0, max: MAX_OFFSET, optional: true }) ?? 0;
  const sort = oneOf(q.sort || defaultSort, 'sort', Object.keys(sorts));
  return { limit, offset, sort, orderBy: sorts[sort] };
}

/** ?from=&to= as YYYY-MM-DD (each optional), validated and ordered. */
export function dateRange(q) {
  const d = (v, name) => (v == null || v === '' ? null : ymdParam(v, name));
  const from = d(q.from, 'from');
  const to = d(q.to, 'to');
  if (from && to && from > to) throw bad('The start date must be before the end date');
  return { from, to };
}

/**
 * The WHERE conditions of a list and their parameters, built up from the query string. Every admin list used to push onto
 * two parallel arrays by hand (`where.push(...)`, `params.push(...)`), with the same search and flag code each time.
 */
export function filters(where = [], params = []) {
  const f = {
    where,
    params,
    /** Add one condition with its `?` parameters. */
    add(sql, ...values) {
      where.push(sql);
      params.push(...values);
      return f;
    },
    /** `col = value` when value is not null/undefined. */
    eq(col, value) {
      return value == null ? f : f.add(`${col} = ?`, value);
    },
    /** A 0/1 column filtered by ?x=1 or ?x=0 (anything else: not filtered). */
    flag(col, q) {
      return q === '1' || q === '0' ? f.add(`${col} = ?`, Number(q)) : f;
    },
    /** A search box over several text columns (case-insensitive, %/_ taken literally). */
    search(cols, q) {
      if (!q) return f;
      const s = likePattern(q);
      return f.add(`(${cols.map((c) => `${c} ILIKE ? ESCAPE '!'`).join(' OR ')})`, ...cols.map(() => s));
    },
  };
  return f;
}

/** Run a paged list: `base` is "FROM ... JOIN ...", `where` an array of SQL conditions with `params`. */
export async function pagedList(db, { select, base, where = [], params = [], page }) {
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await db.all(
    `SELECT ${select} ${base} ${w} ORDER BY ${page.orderBy} LIMIT ? OFFSET ?`,
    ...params,
    page.limit,
    page.offset,
  );
  const total = (await db.get(`SELECT COUNT(*) AS c ${base} ${w}`, ...params)).c;
  return { rows, total, limit: page.limit, offset: page.offset, sort: page.sort };
}

/** The paging fields every list answer carries next to its rows. */
export const listMeta = (out) => ({ total: out.total, limit: out.limit, offset: out.offset, sort: out.sort });
