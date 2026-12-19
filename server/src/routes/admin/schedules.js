// Admin: the weekly timetable (schedules) and the capacity suggestions that can become draft departures.
import { bad, conflict, notFound, str, int, oneOf, bool, hhmm, patched, hhmmToMinutes, DAY_KEYS } from '../../util.js';
import { audit } from '../../services/audit.js';
import { insertRow, updateRow } from '../../db/rows.js';
import { TRIP_CLASH_MIN, LEND_GAP_MIN } from '../../services/transit.js';
import { applyStandardTimetable } from '../../services/timetable.js';
import { optimise, reword, proposedTime, dayKeyOf } from '../../services/optimise.js';
import { actor } from './context.js';

/** Days a new departure runs on when none are given: the working week. */
const DEFAULT_SERVICE_DAYS = 'sun,mon,tue,wed,thu';
/** A departure before noon goes to campus, from noon on it leaves campus (when no direction is given). */
const NOON = '12:00';
const MAX_SUGGESTION_WEEKS = 52;
/** How many suggestions get an AI-written sentence per request. */
const AI_WORDED_SUGGESTIONS = 10;

// lent_from: the bus's home route when this schedule uses it on another route (QA-BR004), otherwise null
const schedSql = `SELECT s.*, r.code AS route_code, r.name AS route_name, b.number AS bus_number, d.name AS driver_name,
      CASE WHEN b.route_id IS NOT NULL AND b.route_id <> s.route_id THEN hr.code END AS lent_from
    FROM schedules s JOIN routes r ON r.id = s.route_id LEFT JOIN buses b ON b.id = s.bus_id LEFT JOIN drivers d ON d.id = s.driver_id
    LEFT JOIN routes hr ON hr.id = b.route_id`;

/** The days a schedule runs on: a list or comma string of day keys, at least one, each valid, no repeats. */
function serviceDays(days) {
  const list = String(Array.isArray(days) ? days.join(',') : days)
    .split(',')
    .filter(Boolean);
  if (!list.length || list.some((d) => !DAY_KEYS.includes(d))) throw bad('Choose at least one valid day');
  return [...new Set(list)].join(',');
}

const auditDetail = (v, lentFrom) => `${v.depart_time}${lentFrom ? `; bus lent from ${lentFrom}` : ''}`;

export function scheduleRoutes(r, { db, exists }) {
  const scheduleRow = (id) => db.get(`${schedSql} WHERE s.id = ?`, id);

  async function schedBody(b, cur = {}) {
    const route_id = int(b.route_id ?? cur.route_id, 'Route');
    const bus_id = patched(b, cur, 'bus_id', (v) => int(v, 'Bus', { optional: true }));
    const driver_id = patched(b, cur, 'driver_id', (v) => int(v, 'Driver', { optional: true }));
    await exists('routes', route_id, 'Route');
    if (bus_id != null) await exists('buses', bus_id, 'Bus');
    if (driver_id != null) await exists('drivers', driver_id, 'Driver');
    const days = serviceDays(b.days ?? cur.days ?? DEFAULT_SERVICE_DAYS);
    const depart_time = hhmm(b.depart_time ?? cur.depart_time, 'Departure time');
    const given = b.direction ?? cur.direction;
    const direction = given
      ? oneOf(given, 'Direction', ['to_campus', 'from_campus'])
      : depart_time < NOON
        ? 'to_campus'
        : 'from_campus';
    return {
      route_id,
      bus_id,
      driver_id,
      depart_time,
      direction,
      days,
      active: patched(b, cur, 'active', (v) => bool(v, 'Active'), 1),
    };
  }
  /**
   * A bus cannot be in two places at once (QA-BR004/008). On the same days: another active schedule of this bus on the SAME
   * route within TRIP_CLASH_MIN, or on a DIFFERENT route within LEND_GAP_MIN, is refused. Returns the home route code when
   * the schedule lends the bus to another route (so it can be recorded), else null.
   */
  async function checkClash(v, selfId = 0) {
    if (v.bus_id == null || !v.active) return null;
    const bus = await db.get(
      'SELECT b.*, r.code AS home_code FROM buses b LEFT JOIN routes r ON r.id = b.route_id WHERE b.id = ?',
      v.bus_id,
    );
    if (bus.status === 'out_of_service')
      throw conflict(
        `Bus ${bus.number} is out of service. Put it back in service before giving it a departure`,
        'bus_out_of_service',
      );
    const days = v.days.split(',');
    const others = await db.all(
      `SELECT s.id, s.route_id, s.depart_time, s.days, r.code FROM schedules s JOIN routes r ON r.id = s.route_id
       WHERE s.bus_id = ? AND s.id <> ? AND s.active = 1`,
      v.bus_id,
      selfId,
    );
    for (const o of others) {
      if (!o.days.split(',').some((d) => days.includes(d))) continue;
      const gap = Math.abs(hhmmToMinutes(o.depart_time) - hhmmToMinutes(v.depart_time));
      if (o.route_id === v.route_id && gap <= TRIP_CLASH_MIN)
        throw conflict('This bus already has a schedule at that time', 'bus_clash');
      if (o.route_id !== v.route_id && gap < LEND_GAP_MIN)
        throw conflict(
          `Bus ${bus.number} runs route ${o.code} at ${o.depart_time} on the same day, so it cannot be lent to this route within ${LEND_GAP_MIN} minutes of that`,
          'bus_busy_elsewhere',
        );
    }
    return bus.route_id != null && bus.route_id !== v.route_id ? bus.home_code : null;
  }
  // Final Phase II audit (6.9): the clash check and the save are one step, with the bus row locked (the same lock POST /trips
  // takes). Two identical saves at the same instant used to both pass the check and create the departure twice (so every
  // generated day got two identical trips); now the second waits, then sees the first and gets the clash 409.
  const lockScheduleBus = (busId) => {
    if (busId == null) return null;
    return db.get('SELECT id FROM buses WHERE id = ? FOR UPDATE', busId);
  };

  r.get('/schedules', async (_req, res) =>
    res.json({ schedules: await db.all(`${schedSql} ORDER BY r.code, s.depart_time`) }),
  );
  r.post('/schedules/standard', async (req, res) => {
    res.json({ created: await applyStandardTimetable(db, actor(req)) });
  });
  // ---- capacity suggestions (stretch): propose with evidence, the admin decides ----
  r.get('/optimise', async (req, res) => {
    const routeId = req.query.route ? int(req.query.route, 'route') : null;
    const out = await optimise(db, {
      routeId,
      weeks: req.query.weeks ? int(req.query.weeks, 'weeks', { min: 1, max: MAX_SUGGESTION_WEEKS }) : undefined,
    });
    if (req.query.wording === 'ai')
      for (const s of out.suggestions.slice(0, AI_WORDED_SUGGESTIONS))
        s.ai_sentence = await reword(s, req.query.lang === 'en' ? 'en' : 'ar');
    res.json(out);
  });
  r.post('/optimise/apply', async (req, res) => {
    const key = str(req.body?.suggestion_key, 'Suggestion', { max: 60 });
    const s = (await optimise(db, { weeks: req.body?.weeks })).suggestions.find((x) => x.key === key);
    if (!s) throw notFound('That suggestion is no longer supported by the data');
    if (s.type !== 'add')
      throw conflict(
        'Only added departures can be created as a draft. Review this slot in Schedules & trips.',
        'not_applicable',
      );
    const v = await schedBody({
      route_id: s.route_id,
      bus_id: null,
      depart_time: proposedTime(s.time),
      days: [dayKeyOf(s.weekday)],
      active: 0,
    });
    const { id } = await insertRow(db, 'schedules', { ...v, active: 0 }); // a draft: off until an admin turns it on
    await audit(db, {
      actor: actor(req),
      action: 'optimise.apply',
      entity: 'schedule',
      id,
      detail: `${key} -> draft ${v.depart_time}`,
    });
    res.status(201).json({ schedule: await scheduleRow(id) });
  });
  r.post('/schedules', async (req, res) => {
    const v = await schedBody(req.body ?? {});
    const { id, lentFrom } = await db.tx(async () => {
      await lockScheduleBus(v.bus_id);
      const lent = await checkClash(v);
      return { id: (await insertRow(db, 'schedules', v)).id, lentFrom: lent };
    });
    await audit(db, {
      actor: actor(req),
      action: 'schedule.create',
      entity: 'schedule',
      id,
      detail: auditDetail(v, lentFrom),
    });
    res.status(201).json({ schedule: await scheduleRow(id) });
  });
  r.put('/schedules/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const v = await schedBody(req.body ?? {}, await exists('schedules', id, 'Schedule'));
    const lentFrom = await db.tx(async () => {
      await lockScheduleBus(v.bus_id);
      const lent = await checkClash(v, id);
      await updateRow(db, 'schedules', id, v);
      return lent;
    });
    await audit(db, {
      actor: actor(req),
      action: 'schedule.update',
      entity: 'schedule',
      id,
      detail: auditDetail(v, lentFrom),
    });
    res.json({ schedule: await scheduleRow(id) });
  });
  r.delete('/schedules/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    await exists('schedules', id, 'Schedule');
    await db.run('DELETE FROM schedules WHERE id = ?', id);
    await audit(db, { actor: actor(req), action: 'schedule.delete', entity: 'schedule', id });
    res.json({ ok: true });
  });
}
