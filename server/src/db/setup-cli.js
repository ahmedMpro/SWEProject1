// One-time local setup:  npm run db:setup
// Creates the databases named in DATABASE_URL and TEST_DATABASE_URL (server/.env) if they are missing.
// It only ever creates those two names; it never drops, empties or changes anything.
import { config } from '../config.js';
import { createDatabaseIfMissing } from './pool.js';

function describe(url) {
  const u = new URL(url);
  return {
    host: u.hostname || 'localhost',
    port: u.port || '5432',
    user: decodeURIComponent(u.username) || '(none)',
    db: decodeURIComponent(u.pathname.slice(1)),
  };
}

function explain(e, t) {
  const where = `${t.host}:${t.port}`;
  if (['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH'].includes(e.code)) {
    return `Cannot reach PostgreSQL at ${where}. Is the PostgreSQL service running (Windows: Services -> "postgresql-x64-<version>")?`;
  }
  if (e.code === '28P01')
    return `Wrong password for user "${t.user}" on ${where}. Set the password in DATABASE_URL in server/.env (the one you chose when installing PostgreSQL).`;
  if (e.code === '28000') return `PostgreSQL refused the login for user "${t.user}" on ${where}: ${e.message}`;
  if (e.message?.includes('client password must be a string') || e.message?.includes('SASL')) {
    return `No password given for user "${t.user}". Put it in DATABASE_URL in server/.env: postgres://${t.user}:YOURPASSWORD@${where}/${t.db}`;
  }
  if (e.code === '42501')
    return `User "${t.user}" is not allowed to create databases. Create "${t.db}" in pgAdmin or in your hosting provider's dashboard, then run this again.`;
  if (e.code === '3D000')
    return `"${t.db}" does not exist on ${where} and there is no "postgres" database to create it from. Create "${t.db}" in your hosting provider's dashboard, then run this again.`;
  if (/SSL|ssl/.test(e.message ?? ''))
    return `SSL problem talking to ${where}: ${e.message}. Hosted databases need "?sslmode=require" at the end of the URL.`;
  return `${e.code ? `[${e.code}] ` : ''}${e.message}`;
}

const targets = [
  { label: 'main', url: config.databaseUrl },
  { label: 'test', url: config.testDatabaseUrl },
];

try {
  for (const t of targets) {
    if (!t.url)
      throw new Error(
        `${t.label === 'main' ? 'DATABASE_URL' : 'TEST_DATABASE_URL'} is not set. Copy server/.env.example to server/.env and fill it in.`,
      );
    try {
      Object.assign(t, describe(t.url));
    } catch {
      throw new Error(`${t.label} database URL is not a valid postgres:// URL.`);
    }
    if (!/^[A-Za-z0-9_]+$/.test(t.db))
      throw new Error(`Refusing database name "${t.db}": use letters, digits and _ only.`);
  }
  const [main, test] = targets;
  if (main.db === test.db && main.host === test.host && main.port === test.port) {
    throw new Error(
      `DATABASE_URL and TEST_DATABASE_URL both name "${main.db}". The tests empty their database, so they must differ.`,
    );
  }
  if (!/test/i.test(test.db))
    throw new Error(
      `The test database name "${test.db}" must contain "test" (the tests refuse to empty anything else).`,
    );

  for (const t of targets) {
    let created;
    try {
      created = await createDatabaseIfMissing(t.url);
    } catch (e) {
      throw new Error(explain(e, t));
    }
    console.log(
      `${created ? 'created' : 'exists '}  ${t.label} database "${t.db}" on ${t.host}:${t.port} (user ${t.user})`,
    );
  }
  console.log('\nDone. Next: npm run seed');
} catch (e) {
  console.error(`db:setup failed: ${e.message}`);
  process.exitCode = 1;
}
