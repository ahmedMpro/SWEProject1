// Central configuration. Everything comes from environment variables with safe development defaults.
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { fileURLToPath } from 'node:url';
import { checkEnv, formatEnvErrors } from './env-check.js';

// Load server/.env when present (variables already set in the environment win).
const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env');
// Tests never read the developer's .env: they must not depend on (or spend) a real AI key.
if (fs.existsSync(envFile) && process.env.NODE_ENV !== 'test') process.loadEnvFile(envFile);
// ...except the database URLs: the tests need the local PostgreSQL password, and nothing else is read.
if (fs.existsSync(envFile) && process.env.NODE_ENV === 'test') {
  const fromFile = util.parseEnv(fs.readFileSync(envFile, 'utf8'));
  for (const k of ['DATABASE_URL', 'TEST_DATABASE_URL'])
    if (fromFile[k] && process.env[k] === undefined) process.env[k] = fromFile[k];
}

process.env.TZ = process.env.APP_TZ || 'Africa/Cairo';

const env = process.env;
const isProd = env.NODE_ENV === 'production';

// Every setting is checked in one place (env-check.js). A bad one stops the server here, before it touches the database.
const isTest = env.NODE_ENV === 'test';
const { errors, warnings } = checkEnv(env, { isTest });
if (errors.length) {
  if (isTest) throw new Error(formatEnvErrors(errors));
  console.error(formatEnvErrors(errors));
  process.exit(1);
}
if (!isTest) for (const w of warnings) console.warn(`[config] ${w}`);

export const config = {
  isProd,
  isTest,
  port: Number(env.PORT || 4000),
  // Required everywhere except tests (checked above); there is no built-in fallback secret outside tests.
  jwtSecret: env.JWT_SECRET || (isTest ? 'test-only-secret-0123456789-0123456789' : ''),
  // PostgreSQL. Required everywhere except tests (checked above), which use testDatabaseUrl.
  databaseUrl: env.DATABASE_URL || (isTest ? 'postgres://postgres@localhost:5432/campus' : ''),
  // Always each developer's OWN local database (the tests empty it), never the shared one.
  testDatabaseUrl: env.TEST_DATABASE_URL || 'postgres://postgres@localhost:5432/campus_test',
  // Campus Simulator (docs/SIMULATOR.md): the separate simulator app signs its requests with this key. Empty = /api/sim is off.
  // Never available in production (env-check refuses it there).
  simKey: isProd ? '' : env.SIM_KEY || '',
  ingestKey: env.INGEST_KEY || '',
  // AI: Gemini when GEMINI_API_KEY is set, otherwise Anthropic when ANTHROPIC_API_KEY is set. AI_PROVIDER can force one.
  aiProvider: (env.AI_PROVIDER || '').toLowerCase(),
  geminiKey: env.GEMINI_API_KEY || '',
  // One model or a comma list. When a model is busy (503/429) or slow, the next one is tried.
  geminiModels: (env.GEMINI_MODEL || 'gemini-3.1-flash-lite,gemini-flash-latest,gemini-3-flash-preview')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean),
  geminiBaseUrl: (env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/$/, ''),
  anthropicKey: env.ANTHROPIC_API_KEY || '',
  anthropicBaseUrl: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
  // Anthropic: CHAT_MODEL / VISION_MODEL are also comma lists, tried in order. chatModel / visionModel stay as the first entry.
  anthropicModels: (env.CHAT_MODEL || 'claude-haiku-5-5')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean),
  anthropicVisionModels: (env.VISION_MODEL || env.CHAT_MODEL || 'claude-haiku-5-5')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean),
  chatModel: (env.CHAT_MODEL || 'claude-haiku-5-5').split(',')[0].trim(),
  visionModel: (env.VISION_MODEL || env.CHAT_MODEL || 'claude-haiku-5-5').split(',')[0].trim(),
  ai: {
    timeoutMs: Number(env.AI_TIMEOUT_MS || 30000), // one request to one model
    streamIdleMs: Number(env.AI_STREAM_IDLE_MS || 20000), // a stream that sends nothing for this long is cut
    maxRetries: Math.max(0, Number(env.AI_MAX_RETRIES ?? 2)), // extra passes over the model list after 429 / 5xx / network errors
    retryBaseMs: Math.max(0, Number(env.AI_RETRY_BASE_MS ?? 500)), // backoff: base * 2^pass (+ jitter), or the provider's Retry-After
    // Per signed-in user, counted in memory per server process (see services/llm.js).
    ratePerMin: Math.max(1, Number(env.AI_RATE_PER_MIN || 12)),
    ratePerHour: Math.max(1, Number(env.AI_RATE_PER_HOUR || 120)),
  },
  // Email: Brevo API is preferred; SMTP is the fallback. If neither is complete, messages remain in the outbox.
  mail: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || '',
    brevoKey: env.BREVO_API_KEY || '',
    brevoSenderEmail: env.BREVO_SENDER_EMAIL || env.MAIL_FROM || '',
    brevoSenderName: env.BREVO_SENDER_NAME || 'Campus in Motion',
    publicUrl: (env.PUBLIC_URL || env.CLIENT_ORIGIN || 'http://localhost:5173').replace(/\/$/, ''),
  },
  cookieSecure: env.COOKIE_SECURE === 'true',
  clientOrigin: env.CLIENT_ORIGIN || 'http://localhost:5173',
  // Development accounts only. In production there is NO default admin password: seeding creates no accounts there.
  seedAdminPassword: env.SEED_ADMIN_PASSWORD || (isProd ? '' : 'Admin#12345'),
  seedStudentPassword: env.SEED_STUDENT_PASSWORD || 'Student#12345',
  seedSupervisorPassword: env.SEED_SUPERVISOR_PASSWORD || (isProd ? '' : 'Supervisor#12345'),
  routing: {
    provider: env.ROUTING_PROVIDER || 'straight',
    osrmUrl: (env.OSRM_URL || 'https://router.project-osrm.org').replace(/\/$/, ''),
    googleKey: env.GOOGLE_MAPS_KEY || '',
  },
  errands: {
    campusWalkDefaultMin: Number(env.CAMPUS_WALK_DEFAULT_MIN || 5),
    walkToStopMaxM: Number(env.WALK_TO_STOP_MAX_M || 600),
    // e.g. MODE_COST_EGP={"taxi":[40,90]}. Fares are only shown when the office configures them.
    modeCostEgp: (() => {
      try {
        return JSON.parse(env.MODE_COST_EGP || '{}');
      } catch {
        return {};
      }
    })(),
  },
  stopMaxMin: Number(env.STOP_MAX_MIN || 4),
  staleAfterSec: 90,
  arrivalBufferMin: Number(env.ARRIVAL_BUFFER_MIN || 10),
  cookieNames: { student: 'cm_student', admin: 'cm_admin', supervisor: 'cm_supervisor' },
};
