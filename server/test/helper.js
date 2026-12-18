process.env.NODE_ENV = 'test';
process.env.INGEST_KEY = 'test-ingest-key-123';
process.env.SIM_KEY = 'test-sim-key-0123456789';

const { openDb, createDatabaseIfMissing } = await import('../src/db/pool.js');
const { config } = await import('../src/config.js');
const { createApp } = await import('../src/app.js');
const { seedReference, seedUsers } = await import('../src/db/seed.js');
const { ensureTrips, createTrip } = await import('../src/services/transit.js');
const { ymd } = await import('../src/util.js');
const { settleNotifications } = await import('../src/services/notifier.js');
export { ymd, createTrip, ensureTrips };

/**
 * A fresh, seeded test database (TEST_DATABASE_URL, created when missing). Every boot() empties all tables first,
 * so test files never see each other's rows. Tests run one file at a time (--test-concurrency=1).
 */
export async function openTestDb() {
  const url = config.testDatabaseUrl;
  const name = new URL(url).pathname.slice(1);
  if (!/test/i.test(name))
    throw new Error(`Refusing to wipe "${name}": TEST_DATABASE_URL must name a database containing "test".`);
  // The team database is shared; the test database is emptied on every run, so it must be on this machine.
  const host = new URL(url).hostname;
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host) && process.env.TEST_DB_ALLOW_REMOTE !== 'true') {
    throw new Error(
      `Refusing to wipe a database on "${host}": TEST_DATABASE_URL must point at your own local PostgreSQL (set TEST_DB_ALLOW_REMOTE=true to override).`,
    );
  }
  await createDatabaseIfMissing(url);
  const db = await openDb(url);
  const tables = (
    await db.all("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'")
  ).map((r) => `"${r.tablename}"`);
  if (tables.length) await db.exec(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`);
  return db;
}

export async function boot() {
  const db = await openTestDb();
  await seedReference(db);
  await seedUsers(db);
  const app = createApp(db);
  const server = await new Promise((res) => {
    const s = app.listen(0, () => res(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  // close: stop taking requests, let observer notifications that are still being written finish, then end the pool.
  return {
    db,
    base,
    close: () =>
      new Promise((r) => {
        server.close(() =>
          settleNotifications()
            .then(() => db.close())
            .then(r, r),
        );
      }),
  };
}

/** Tiny cookie-keeping HTTP client. */
export class Client {
  constructor(base) {
    this.base = base;
    this.jar = {};
  }
  async req(method, path, body, { csrf = true, headers = {} } = {}) {
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (csrf) h['X-CSRF'] = '1';
    const cookie = Object.entries(this.jar)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    if (cookie) h.Cookie = cookie;
    const r = await fetch(this.base + path, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of r.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (v === '' || /expires=Thu, 01 Jan 1970/i.test(c)) delete this.jar[k];
      else this.jar[k] = v;
    }
    let json = null;
    try {
      json = await r.json();
    } catch {
      /* no body */
    }
    return { status: r.status, body: json };
  }
  get(p, o) {
    return this.req('GET', p, undefined, o);
  }
  post(p, b = {}, o) {
    return this.req('POST', p, b, o);
  }
  put(p, b = {}, o) {
    return this.req('PUT', p, b, o);
  }
  patch(p, b = {}, o) {
    return this.req('PATCH', p, b, o);
  }
  del(p, o) {
    return this.req('DELETE', p, undefined, o);
  }
}

export async function loginAs(base, role, email, password) {
  const c = new Client(base);
  const r = await c.post(`/api/${role}/auth/login`, { email, password });
  if (r.status !== 200) throw new Error(`login failed ${r.status}`);
  return c;
}
export const ADMIN = ['admin', 'admin@campus.test', 'Admin#12345'];
export const STUDENT = ['student', 'student@campus.test', 'Student#12345'];

/**
 * A clock for tests that must stay inside one service day (QA-TST001). Late in the evening, "now + 3 h" lands on tomorrow's
 * service date, so a test that checks "today" fails purely because of the time it was run. When fewer than `marginMin`
 * minutes are left in the day this returns today at 12:00 local time; otherwise the real time. Pass it as `now` to
 * services that accept one, and as `from` to futureTrip().
 */
export function sameDayNow(marginMin = 4 * 60, real = Date.now()) {
  const d = new Date(real);
  if (d.getHours() * 60 + d.getMinutes() + marginMin < 24 * 60) return real;
  d.setHours(12, 0, 0, 0);
  return d.getTime();
}

/** A scheduled trip `minutesAhead` after `opts.from` (default: the real time) on a given bus. */
export async function futureTrip(db, busNumber, minutesAhead = 30, { from = Date.now(), ...opts } = {}) {
  const bus = await db.get('SELECT * FROM buses WHERE number = ?', busNumber);
  const d = new Date(from + minutesAhead * 60000);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return await createTrip(
    db,
    { busId: bus.id, routeId: bus.route_id, date: ymd(d), time, source: 'manual', ...opts },
    null,
  );
}
export const SUPERVISOR = ['supervisor', 'supervisor@campus.test', 'Supervisor#12345'];
