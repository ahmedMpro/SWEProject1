// Startup configuration: every environment variable is validated in one place, with clear messages, and the real server
// refuses to start (before touching any database) when DATABASE_URL or JWT_SECRET is missing or weak.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEnv, formatEnvErrors, DEV_ADMIN_PASSWORD } from '../src/env-check.js';

const GOOD = {
  DATABASE_URL: 'postgres://u:p@db.example.com/campus?sslmode=require',
  JWT_SECRET: 'a'.repeat(8) + 'Zq9!xK2mWv4#Rt7y',
};
const PROD = { ...GOOD, NODE_ENV: 'production', JWT_SECRET: 'x7Kp2mQv9Rt4Wz8nB3cD6fG1hJ5kL0sA', COOKIE_SECURE: 'true' };
const errs = (env, o) => checkEnv(env, o).errors.map((e) => e.split(':')[0]);

test('CFG-01 DATABASE_URL and JWT_SECRET are required (except under test), each with a message that says how to fix it', () => {
  const { errors } = checkEnv({});
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^DATABASE_URL: is not set\./);
  assert.match(errors[1], /^JWT_SECRET: is not set\..*randomBytes/);
  assert.deepEqual(errs({}, { isTest: true }), [], 'tests use TEST_DATABASE_URL and a fixed secret');
  assert.deepEqual(errs(GOOD), []);
  assert.deepEqual(errs({ ...GOOD, DATABASE_URL: '' }), ['DATABASE_URL'], 'an empty value counts as missing');
  assert.deepEqual(errs({ ...GOOD, DATABASE_URL: 'mysql://x' }), ['DATABASE_URL']);
  assert.match(
    checkEnv({ ...GOOD, DATABASE_URL: 'postgres://USER:PASSWORD@HOST/campus' }).errors[0],
    /example placeholder/,
  );
});

test('CFG-02 JWT_SECRET: short or weak is refused in production, a placeholder only warns on a dev machine', () => {
  assert.deepEqual(errs({ ...PROD, JWT_SECRET: 'short' }), ['JWT_SECRET']);
  assert.deepEqual(errs({ ...PROD, JWT_SECRET: 'a'.repeat(40) }), ['JWT_SECRET'], 'repetitive');
  assert.deepEqual(
    errs({ ...PROD, JWT_SECRET: 'change-me-to-a-long-random-string-but-longer' }),
    [],
    'long enough and not an exact placeholder',
  );
  assert.deepEqual(
    errs({ ...PROD, JWT_SECRET: 'changeme'.repeat(5) }),
    ['JWT_SECRET'],
    'a repeated word has too few different characters',
  );
  assert.deepEqual(
    errs({ ...GOOD, JWT_SECRET: 'tooshort' }),
    ['JWT_SECRET'],
    'under 16 characters is refused everywhere',
  );
  const dev = checkEnv({ ...GOOD, JWT_SECRET: 'change-me-to-a-long-random-string' });
  assert.deepEqual(dev.errors, []);
  assert.match(dev.warnings.join('\n'), /JWT_SECRET: is the example placeholder/);
  assert.match(
    checkEnv({ ...PROD, JWT_SECRET: 'change-me-to-a-long-random-string' }).errors.join('\n'),
    /JWT_SECRET/,
    'but production refuses the placeholder (it is under 32 characters)',
  );
});

test('CFG-03 production: no default admin password, and unsafe settings are called out', () => {
  assert.deepEqual(errs({ ...PROD, SEED_ADMIN_PASSWORD: DEV_ADMIN_PASSWORD }), ['SEED_ADMIN_PASSWORD']);
  assert.deepEqual(errs({ ...PROD, SEED_ADMIN_PASSWORD: 'short' }), ['SEED_ADMIN_PASSWORD']);
  assert.deepEqual(errs({ ...PROD, SEED_ADMIN_PASSWORD: 'A-long-unique-admin-pass-9' }), []);
  assert.deepEqual(
    errs({ ...GOOD, SEED_ADMIN_PASSWORD: DEV_ADMIN_PASSWORD }),
    [],
    'the dev default is fine on a dev machine',
  );
  assert.deepEqual(checkEnv(PROD).warnings, []);
  const w = checkEnv({ ...PROD, COOKIE_SECURE: 'false', INGEST_KEY: 'abc' }).warnings.join('\n');
  assert.match(w, /COOKIE_SECURE/);
  assert.match(w, /INGEST_KEY/);
  assert.deepEqual(
    errs({ ...PROD, SIM_KEY: 'a-long-enough-simulator-key' }),
    ['SIM_KEY'],
    'the Campus Simulator never runs in production',
  );
});

test('CFG-04 every other variable is checked: numbers, booleans, URLs, enums, JSON, time zone, AI and email', () => {
  const bad = {
    ...GOOD,
    PORT: '99999',
    SIM_KEY: 'short',
    COOKIE_SECURE: '1',
    STOP_MAX_MIN: 'x',
    CLIENT_ORIGIN: 'not a url',
    OSRM_URL: 'ftp://x',
    APP_TZ: 'Mars/Base',
    ROUTING_PROVIDER: 'bing',
    MODE_COST_EGP: '{"taxi":[40]}',
    AI_PROVIDER: 'openai',
    GEMINI_MODEL: ' , ',
    AI_MAX_RETRIES: '9',
    AI_RATE_PER_MIN: '0',
    SMTP_PORT: 'abc',
    TEST_DATABASE_URL: 'sqlite://x',
  };
  assert.deepEqual(errs(bad).sort(), [
    'AI_MAX_RETRIES',
    'AI_PROVIDER',
    'AI_RATE_PER_MIN',
    'APP_TZ',
    'CLIENT_ORIGIN',
    'COOKIE_SECURE',
    'GEMINI_MODEL',
    'MODE_COST_EGP',
    'OSRM_URL',
    'PORT',
    'ROUTING_PROVIDER',
    'SIM_KEY',
    'SMTP_PORT',
    'STOP_MAX_MIN',
    'TEST_DATABASE_URL',
  ]);
  assert.deepEqual(
    errs({
      ...GOOD,
      PORT: '4000',
      SIM_KEY: 'a-long-enough-simulator-key',
      APP_TZ: 'Africa/Cairo',
      ROUTING_PROVIDER: 'osrm',
      MODE_COST_EGP: '{"taxi":[40,90]}',
      AI_PROVIDER: 'Gemini',
      GEMINI_MODEL: 'a,b',
    }),
    [],
  );
  assert.match(
    checkEnv({ ...GOOD, AI_PROVIDER: 'anthropic' }).warnings.join(),
    /AI is OFF/,
    'a forced provider without its key is called out',
  );
  assert.match(
    checkEnv({ ...GOOD, SMTP_HOST: 'smtp.x.com' }).warnings.join(),
    /NOT delivered/,
    'half-set SMTP is called out',
  );
  assert.deepEqual(
    checkEnv({ ...GOOD, SMTP_HOST: 'h', SMTP_USER: 'u', SMTP_PASS: 'p', MAIL_FROM: 'a@b.c' }).warnings,
    [],
  );
});

test('CFG-05 the message lists every problem at once', () => {
  const msg = formatEnvErrors(checkEnv({ PORT: 'x' }).errors);
  assert.match(msg, /3 problems/);
  assert.match(msg, /- DATABASE_URL:/);
  assert.match(msg, /- JWT_SECRET:/);
  assert.match(msg, /- PORT:/);
});

test('CFG-08 server/.env.example passes the startup check once the required values are filled in', () => {
  // Guards against the example file and env-check.js drifting apart (a fresh setup copying it must start).
  const example = {};
  for (const line of readFileSync(new URL('../.env.example', import.meta.url), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=(.*)$/);
    if (m) example[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  const filled = {
    ...example,
    DATABASE_URL: GOOD.DATABASE_URL,
    JWT_SECRET: GOOD.JWT_SECRET,
    TEST_DATABASE_URL: 'postgres://u:p@localhost/campus_test',
    SIM_KEY: 'a-long-enough-simulator-key',
  };
  assert.deepEqual(checkEnv(filled).errors, []);
  assert.deepEqual(
    errs({ ...GOOD, ROUTING_PROVIDER: 'straight' }),
    [],
    'the offline provider name used by services/routing.js',
  );
  assert.deepEqual(errs({ ...GOOD, ROUTING_PROVIDER: 'estimate' }), [], 'its old name still works');
});

// The real entry point, started as a child process. DATABASE_URL / JWT_SECRET are set to '' (not deleted) so that
// server/.env cannot fill them in; it exits before connecting to any database.
const server = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function start(env) {
  return spawnSync(process.execPath, ['--no-warnings', 'src/index.js'], {
    cwd: server,
    env: { ...process.env, NODE_ENV: 'development', ...env },
    encoding: 'utf8',
    timeout: 20000,
  });
}
test('CFG-06 the app refuses to start with a missing DATABASE_URL (exit 1, clear message, no database touched)', () => {
  const r = start({ DATABASE_URL: '', JWT_SECRET: GOOD.JWT_SECRET });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /The server cannot start: 1 problem/);
  assert.match(r.stderr, /DATABASE_URL: is not set/);
  assert.doesNotMatch(r.stdout + r.stderr, /Campus in Motion API on/);
});
test('CFG-07 the app refuses to start without JWT_SECRET, and in production with a weak one', () => {
  const a = start({ DATABASE_URL: GOOD.DATABASE_URL, JWT_SECRET: '' });
  assert.equal(a.status, 1);
  assert.match(a.stderr, /JWT_SECRET: is not set/);
  const b = start({ DATABASE_URL: GOOD.DATABASE_URL, JWT_SECRET: 'short', NODE_ENV: 'production' });
  assert.equal(b.status, 1);
  assert.match(b.stderr, /JWT_SECRET: is only 5 characters/);
});
