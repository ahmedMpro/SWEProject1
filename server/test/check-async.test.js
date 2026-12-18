import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findUnawaited } from '../scripts/check-async.js';

const lines = (src) => findUnawaited(src).map((h) => h.line);

test('CHK-01 awaited, returned and arrow-body db calls pass', () => {
  assert.deepEqual(
    lines(
      `const a = await db.get('x');\nreturn db.all('y');\nconst f = (db) => db.run('z');\nawait t.db.tx(async () => { await db.run('q'); });`,
    ),
    [],
  );
});
test('CHK-02 a dropped promise is reported with its line', () => {
  assert.deepEqual(lines(`const a = db.get('x');\nawait db.run('ok');\ndb.run('dropped');`), [1, 3]);
});
test('CHK-03 .map callbacks need Promise.all; comments and strings are ignored', () => {
  assert.deepEqual(lines(`const a = ids.map((id) => db.get('x', id));`), [1]);
  assert.deepEqual(lines(`const a = await Promise.all(ids.map((id) => db.get('x', id)));`), []);
  assert.deepEqual(lines(`// db.get('x')\nconst s = "db.run(1)";\n/* db.all('y') */`), []);
});
test('CHK-04 check-async-ok marks a deliberate fire-and-forget', () => {
  assert.deepEqual(lines(`db.run('x'); // check-async-ok`), []);
});
test('CHK-05 a db call that is one branch of a returned or awaited conditional passes', () => {
  assert.deepEqual(lines(`const any = (sql, list) => (list.length ? db.all(sql, list) : []);`), []);
  assert.deepEqual(lines(`function f() { return ok ? db.get('x') : null; }`), []);
  assert.deepEqual(lines(`function f() { return ok ? [] : db.all('x'); }`), []);
  assert.deepEqual(lines(`const r = await (cached || db.get('x'));`), []);
  assert.deepEqual(lines(`function f() { return a && db.run('x'); }`), []);
});
test('CHK-06 a conditional whose value is dropped, or a promise put in an object, is still reported', () => {
  assert.deepEqual(lines(`const a = ok ? db.get('x') : null;`), [1]);
  assert.deepEqual(lines(`ok && db.run('x');`), [1]);
  assert.deepEqual(lines(`const f = () => ({ rows: db.all('x') });`), [1]);
  assert.deepEqual(lines(`switch (k) { case 1: db.run('x'); }`), [1]);
});
