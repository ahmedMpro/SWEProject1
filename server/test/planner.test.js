import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planErrands, UNCERTAINTY } from '../src/services/planner.js';

const MIN = 60000;
const NOW = new Date(2026, 0, 4, 9, 0).getTime(); // a Sunday, 09:00 local
const place = (name, extra = {}) => ({
  id: name,
  name_en: name,
  name_ar: '',
  area: 'campus',
  category: 'other',
  ...extra,
});
const ORIGIN = place('Campus');
const walk = (mins) => () => [{ mode: 'walk', nominal_min: mins, factor_key: 'walk', basis: 'Typical campus walk' }];
const stop = (name, stay = 10, extra = {}) => ({ place: place(name, extra.place), stay_min: stay, ...extra.stop });
const plan = (over) =>
  planErrands({ now: NOW, startAt: NOW, origin: ORIGIN, getLeg: walk(10), uncertainty: UNCERTAINTY, ...over });

// every leg: 10 min walk (9..11) + 10 min stay. Two stops: best 38, worst 42 minutes.
const two = [stop('Library'), stop('Bank')];

test('ERR-B verdict table: feasible / tight / not_feasible / no_deadline', () => {
  const cases = [
    ['feasible when the WORST case meets the deadline', 120, 'feasible'],
    ['tight when only the best case meets it', 40, 'tight'],
    ['not_feasible when even the best case misses it', 30, 'not_feasible'],
  ];
  for (const [name, mins, want] of cases)
    assert.equal(plan({ stops: two, finishBy: NOW + mins * MIN }).verdict, want, name);
  const none = plan({ stops: two });
  assert.equal(none.verdict, 'no_deadline');
  assert.equal(none.leave_by, null);
});

test('ERR-B finish range and leave_by come from the worst case', () => {
  const p = plan({ stops: two, finishBy: NOW + 120 * MIN });
  assert.equal(Math.round((p.finish_range[0] - NOW) / MIN), 38);
  assert.equal(Math.round((p.finish_range[1] - NOW) / MIN), 42);
  assert.equal(p.leave_by, NOW + 120 * MIN - 42 * MIN, 'latest start whose worst case still meets the deadline');
  assert.equal(p.legs[0].uncertainty_pct, 10);
  assert.ok(p.legs[0].minutes_min < p.legs[0].minutes_max);
  assert.ok(p.basis_notes.some((n) => n.key === 'taxi' && n.pct === 35));
});

test('ERR-B same input always gives the same output', () => {
  const a = plan({ stops: two, finishBy: NOW + 60 * MIN });
  const b = plan({ stops: two, finishBy: NOW + 60 * MIN });
  assert.deepEqual(a, b);
});

test('ERR-B a place that is closed at arrival is flagged', () => {
  const p = plan({
    stops: [stop('Bank', 10, { place: { opens: '10:00', closes: '18:00' } })],
    finishBy: NOW + 120 * MIN,
  });
  assert.ok(p.warnings.some((w) => w.code === 'closed' && /closed/.test(w.text)));
  const closedDay = plan({ stops: [stop('Bank', 10, { place: { closed_days: 'sun' } })] });
  assert.ok(closedDay.warnings.some((w) => w.code === 'closed'));
  const open = plan({ stops: [stop('Bank', 10, { place: { opens: '08:00', closes: '18:00' } })] });
  assert.equal(open.warnings.length, 0);
});

test('ERR-B a leg that cannot be estimated gives verdict unknown with a reason, not a guess', () => {
  const p = plan({
    stops: [stop('Far shop')],
    finishBy: NOW + 120 * MIN,
    getLeg: () => [{ mode: 'unknown', estimable: false, warnings: ['Far shop has no coordinates'] }],
  });
  assert.equal(p.verdict, 'unknown');
  assert.equal(p.finish_range, null);
  assert.match(p.warnings[0].text, /no coordinates/);
});

test('ERR-B when no bus is left in the worst case the plan warns instead of inventing one', () => {
  // leg 1 walks (best 9 min, worst 11 min); the bus on leg 2 can only be caught if you start before NOW + 10 min
  const getLeg = (_f, to, at) =>
    to.name_en !== 'Pharmacy'
      ? walk(10)()
      : at < NOW + 10 * MIN
        ? [{ mode: 'bus', nominal_min: 20, factor_key: 'bus_scheduled', basis: 'Scheduled estimate' }]
        : [];
  const p = plan({ stops: [stop('Library', 0), stop('Pharmacy')], finishBy: NOW + 90 * MIN, getLeg });
  assert.equal(p.legs[1].mode, 'bus');
  assert.ok(p.warnings.some((w) => w.code === 'no_later_option'));
  assert.notEqual(p.verdict, 'feasible', 'cannot be feasible when the worst case has no bus');
});

test('ERR-B drop-one suggestion turns a red plan green', () => {
  const three = [stop('A'), stop('B'), stop('C')];
  const p = plan({ stops: three, finishBy: NOW + 45 * MIN });
  assert.equal(p.verdict, 'not_feasible');
  assert.ok(p.suggestions.length > 0);
  assert.equal(p.suggestions[0].resulting_verdict, 'feasible');
  assert.equal(plan({ stops: two, finishBy: NOW + 120 * MIN }).suggestions.length, 0);
});

test('ERR-B arrive-by is checked per stop', () => {
  const p = plan({ stops: [stop('Class building', 10, { stop: { arrive_by: NOW + 5 * MIN } })] });
  assert.equal(p.stops[0].status, 'late');
  assert.ok(p.warnings.some((w) => w.code === 'arrive_by_late'));
});

test('ERR-D classes: default deadline, class already started, no class, two classes, conflicts', () => {
  const cls = (title, from, to) => ({ title, start: NOW + from * MIN, end: NOW + to * MIN });
  const one = plan({ stops: two, fixedBlocks: [cls('Anatomy', 90, 150)], bufferMin: 10 });
  assert.equal(one.finish_source, 'class');
  assert.equal(one.finish_by, NOW + 80 * MIN, 'class start minus the arrival buffer');
  assert.equal(one.verdict, 'feasible');
  assert.equal(one.leave_by, NOW + 80 * MIN - 42 * MIN);

  const started = plan({ stops: two, fixedBlocks: [cls('Already started', -30, 30)] });
  assert.equal(started.verdict, 'no_deadline', 'a class that has already started is not a deadline');
  assert.equal(started.conflicts.length, 1, 'but it overlaps the plan');

  assert.equal(plan({ stops: two, fixedBlocks: [] }).verdict, 'no_deadline');

  const twoClasses = plan({ stops: two, fixedBlocks: [cls('Later', 200, 260), cls('Sooner', 90, 150)], bufferMin: 10 });
  assert.equal(twoClasses.finish_by, NOW + 80 * MIN, 'the first class after the start is used');

  const explicit = plan({ stops: two, finishBy: NOW + 120 * MIN, fixedBlocks: [cls('Mid', 20, 50)] });
  assert.equal(explicit.finish_source, 'user');
  assert.equal(explicit.conflicts[0].title, 'Mid', 'a class inside the window is a conflict');
});
