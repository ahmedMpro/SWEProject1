// All environment-variable validation lives here, in one place, with messages that say what is wrong and how to fix it.
// config.js runs it once at startup: any error stops the server before it touches the database; warnings are printed.
// Pure (takes the env object), so it is unit-tested without starting anything.

export const DEV_ADMIN_PASSWORD = 'Admin#12345';
export const JWT_PLACEHOLDERS = [
  'change-me-to-a-long-random-string',
  'changeme',
  'secret',
  'password',
  'jwt_secret',
  'dev-only-secret-not-for-production-use-0123456789',
];

const set = (v) => v !== undefined && v !== '';
const isUrl = (v, protocols) => {
  try {
    return protocols.includes(new URL(v).protocol);
  } catch {
    return false;
  }
};
const weakSecret = (s) => JWT_PLACEHOLDERS.includes(s.toLowerCase()) || /^(.)\1+$/.test(s) || new Set(s).size < 8;

/**
 * @param {Record<string,string|undefined>} env
 * @param {{ isTest?: boolean }} [opts] tests do not need DATABASE_URL / JWT_SECRET (they use TEST_DATABASE_URL and a fixed secret)
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function checkEnv(env, { isTest = false } = {}) {
  const errors = [];
  const warnings = [];
  const err = (name, problem, fix) => errors.push(`${name}: ${problem}${fix ? ` ${fix}` : ''}`);
  const warn = (name, problem, fix) => warnings.push(`${name}: ${problem}${fix ? ` ${fix}` : ''}`);
  const prod = env.NODE_ENV === 'production';

  const num = (name, { min = -Infinity, max = Infinity, int = false } = {}) => {
    if (!set(env[name])) return;
    const n = Number(env[name]);
    if (!Number.isFinite(n) || (int && !Number.isInteger(n)) || n < min || n > max) {
      err(
        name,
        `"${env[name]}" is not ${int ? 'a whole number' : 'a number'}${min > -Infinity || max < Infinity ? ` between ${min} and ${max === Infinity ? 'infinity' : max}` : ''}.`,
      );
    }
  };
  const bool = (name) => {
    if (set(env[name]) && !['true', 'false'].includes(env[name])) err(name, `"${env[name]}" must be true or false.`);
  };
  const url = (name, protocols = ['http:', 'https:']) => {
    if (set(env[name]) && !isUrl(env[name], protocols))
      err(name, `"${env[name]}" is not a valid ${protocols.map((p) => p.replace(':', '')).join('/')} URL.`);
  };

  // ---- required ----
  if (!['', 'development', 'production', 'test'].includes(env.NODE_ENV ?? ''))
    warn('NODE_ENV', `"${env.NODE_ENV}" is not development, production or test, so it is treated as development.`);
  if (!isTest) {
    if (!set(env.DATABASE_URL))
      err(
        'DATABASE_URL',
        'is not set.',
        'Set it to the PostgreSQL connection string (postgres://USER:PASSWORD@HOST/campus). See server/.env.example.',
      );
    else if (!isUrl(env.DATABASE_URL, ['postgres:', 'postgresql:']))
      err(
        'DATABASE_URL',
        'is not a valid postgres:// URL.',
        'Characters like @ : / # % in the password must be URL-encoded.',
      );
    else if (/USER:PASSWORD@HOST/.test(env.DATABASE_URL))
      err(
        'DATABASE_URL',
        'still contains the example placeholder USER:PASSWORD@HOST.',
        'Paste the real connection string.',
      );
    if (!set(env.JWT_SECRET))
      err(
        'JWT_SECRET',
        'is not set.',
        `Set it to a long random string, e.g. run: node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`,
      );
    else if (prod) {
      if (env.JWT_SECRET.length < 32)
        err(
          'JWT_SECRET',
          `is only ${env.JWT_SECRET.length} characters.`,
          'Use at least 32 random characters in production.',
        );
      else if (weakSecret(env.JWT_SECRET))
        err(
          'JWT_SECRET',
          'is a placeholder or too repetitive to be a secret.',
          'Use a long random string in production.',
        );
    } else if (env.JWT_SECRET.length < 16)
      err('JWT_SECRET', `is only ${env.JWT_SECRET.length} characters.`, 'Use at least 16 characters (32+ is better).');
    else if (weakSecret(env.JWT_SECRET))
      warn(
        'JWT_SECRET',
        'is the example placeholder. Fine on your own machine, but anyone who knows it can sign in as any user.',
        'Change it before deploying.',
      );
  }

  // ---- production-only rules ----
  if (prod) {
    if (
      set(env.SEED_ADMIN_PASSWORD) &&
      (env.SEED_ADMIN_PASSWORD === DEV_ADMIN_PASSWORD || env.SEED_ADMIN_PASSWORD.length < 12)
    ) {
      err(
        'SEED_ADMIN_PASSWORD',
        'is the default (or shorter than 12 characters) and NODE_ENV=production.',
        'Remove it (production creates no default accounts) or set a strong one. Create the first admin with: npm run seed -w server -- --create-admin <email> <name> <password>.',
      );
    }
    if (env.COOKIE_SECURE !== 'true')
      warn(
        'COOKIE_SECURE',
        'is not true in production, so session cookies are also sent over plain HTTP.',
        'Set COOKIE_SECURE=true when the site is served over HTTPS.',
      );
    if (set(env.SIM_KEY))
      err(
        'SIM_KEY',
        'is set in production. The Campus Simulator is a development and demonstration tool only.',
        'Remove SIM_KEY from the production environment.',
      );
    if (set(env.INGEST_KEY) && env.INGEST_KEY.length < 16)
      warn('INGEST_KEY', 'is shorter than 16 characters.', 'Use a long random key for GPS devices.');
    if (set(env.DATABASE_URL) && /@(localhost|127\.0\.0\.1)[:/]/.test(env.DATABASE_URL))
      warn('DATABASE_URL', 'points at this machine in production.');
  }

  // ---- formats ----
  num('PORT', { min: 1, max: 65535, int: true });
  bool('COOKIE_SECURE');
  if (!prod && set(env.SIM_KEY) && env.SIM_KEY.length < 16)
    err(
      'SIM_KEY',
      `is only ${env.SIM_KEY.length} characters.`,
      'Use at least 16 random characters; the simulator app asks for it when it opens.',
    );
  num('STOP_MAX_MIN', { min: 0 });
  num('ARRIVAL_BUFFER_MIN', { min: 0 });
  num('CAMPUS_WALK_DEFAULT_MIN', { min: 0 });
  num('WALK_TO_STOP_MAX_M', { min: 0 });
  url('CLIENT_ORIGIN');
  url('PUBLIC_URL');
  url('GEMINI_BASE_URL');
  url('ANTHROPIC_BASE_URL');
  url('OSRM_URL');
  if (set(env.TEST_DATABASE_URL) && !isUrl(env.TEST_DATABASE_URL, ['postgres:', 'postgresql:']))
    err('TEST_DATABASE_URL', 'is not a valid postgres:// URL.');
  if (set(env.APP_TZ)) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: env.APP_TZ });
    } catch {
      err('APP_TZ', `"${env.APP_TZ}" is not a valid time zone name.`, 'Example: Africa/Cairo.');
    }
  }
  // Same names as services/routing.js: 'straight' (offline), 'osrm', 'google'; 'estimate' is the old name of 'straight'.
  if (
    set(env.ROUTING_PROVIDER) &&
    !['straight', 'estimate', 'osrm', 'google'].includes(env.ROUTING_PROVIDER.toLowerCase())
  )
    err('ROUTING_PROVIDER', `"${env.ROUTING_PROVIDER}" must be straight, osrm or google.`);
  if (set(env.MODE_COST_EGP)) {
    let v = null;
    try {
      v = JSON.parse(env.MODE_COST_EGP);
    } catch {
      /* reported below */
    }
    if (
      !v ||
      typeof v !== 'object' ||
      Array.isArray(v) ||
      !Object.values(v).every((r) => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite))
    )
      err('MODE_COST_EGP', 'must be JSON like {"taxi":[40,90]} (a [min, max] pair per mode).');
  }

  // ---- AI ----
  const provider = (env.AI_PROVIDER ?? '').toLowerCase();
  if (provider && !['gemini', 'anthropic'].includes(provider))
    err('AI_PROVIDER', `"${env.AI_PROVIDER}" must be gemini or anthropic (or empty).`);
  if (provider === 'gemini' && !set(env.GEMINI_API_KEY))
    warn(
      'AI_PROVIDER',
      'is gemini but GEMINI_API_KEY is empty, so the AI is OFF.',
      'Set the key or clear AI_PROVIDER.',
    );
  if (provider === 'anthropic' && !set(env.ANTHROPIC_API_KEY))
    warn(
      'AI_PROVIDER',
      'is anthropic but ANTHROPIC_API_KEY is empty, so the AI is OFF.',
      'Set the key or clear AI_PROVIDER.',
    );
  for (const name of ['GEMINI_MODEL', 'CHAT_MODEL', 'VISION_MODEL']) {
    if (set(env[name]) && !env[name].split(',').some((m) => m.trim()))
      err(name, 'is set but names no model.', 'Use one model name or a comma-separated list.');
  }
  num('AI_TIMEOUT_MS', { min: 1000 });
  num('AI_STREAM_IDLE_MS', { min: 1000 });
  num('AI_MAX_RETRIES', { min: 0, max: 5, int: true });
  num('AI_RETRY_BASE_MS', { min: 0 });
  num('AI_RATE_PER_MIN', { min: 1, int: true });
  num('AI_RATE_PER_HOUR', { min: 1, int: true });

  // ---- email ----
  num('SMTP_PORT', { min: 1, max: 65535, int: true });
  const brevo = set(env.BREVO_API_KEY);
  if (brevo && !set(env.BREVO_SENDER_EMAIL) && !set(env.MAIL_FROM)) {
    warn(
      'Brevo',
      'BREVO_API_KEY is set but no sender email is configured.',
      'Set BREVO_SENDER_EMAIL or MAIL_FROM to a sender verified in Brevo.',
    );
  }
  const smtp = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM'];
  const given = smtp.filter((k) => set(env[k]));
  if (given.length && given.length < smtp.length)
    warn(
      'SMTP',
      `${smtp.filter((k) => !set(env[k])).join(', ')} not set, so emails are only recorded in the outbox and NOT delivered.`,
      'Set all of SMTP_HOST, SMTP_USER, SMTP_PASS and MAIL_FROM to send real email.',
    );

  return { errors, warnings };
}

/** The text printed when startup is refused. */
export function formatEnvErrors(errors) {
  return `\nThe server cannot start: ${errors.length} problem${errors.length > 1 ? 's' : ''} with its settings (server/.env or the environment):\n\n${errors.map((e) => `  - ${e}`).join('\n')}\n\nSee server/.env.example for every setting.\n`;
}
