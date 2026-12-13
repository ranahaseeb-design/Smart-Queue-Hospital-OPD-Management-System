'use strict';
/**
 * Central configuration. Loaded first by every entry point so that the hospital
 * time zone (TZ) is applied before any Date is created.
 */
const path = require('node:path');

const BACKEND_ROOT = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(BACKEND_ROOT, '.env') });

// All datetimes are hospital local time (contract: TZ=Asia/Karachi).
process.env.TZ = process.env.TZ || 'Asia/Karachi';

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

const nodeEnv = process.env.NODE_ENV || 'development';

const JWT_SECRET_MIN_LENGTH = 32;
// Values that were ever published (docs, .env.example, old fallbacks): anyone could forge tokens.
const KNOWN_PLACEHOLDER_SECRETS = new Set([
  'change-me-to-a-long-random-string',
  'dev-only-insecure-secret',
  'test-only-secret',
  'secret',
  'changeme',
]);
const JWT_SECRET_HINT =
  'Run `npm run setup` in backend/ (creates backend/.env with a generated JWT_SECRET), or generate one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))" ' +
  'and set JWT_SECRET in backend/.env or the environment.';

/**
 * JWT signing secret. Required in EVERY environment (no insecure fallback): the server refuses
 * to start when it is missing, shorter than 32 characters or a known placeholder.
 */
function validateJwtSecret(value) {
  const secret = value === undefined || value === null ? '' : String(value).trim();
  if (!secret) throw new Error(`JWT_SECRET is not set. ${JWT_SECRET_HINT}`);
  if (KNOWN_PLACEHOLDER_SECRETS.has(secret.toLowerCase())) {
    throw new Error(`JWT_SECRET is a published placeholder value. ${JWT_SECRET_HINT}`);
  }
  if (secret.length < JWT_SECRET_MIN_LENGTH) {
    throw new Error(`JWT_SECRET must be at least ${JWT_SECRET_MIN_LENGTH} characters. ${JWT_SECRET_HINT}`);
  }
  return secret;
}

const jwtSecret = validateJwtSecret(process.env.JWT_SECRET);

const config = {
  backendRoot: BACKEND_ROOT,
  env: nodeEnv,
  port: int(process.env.PORT, 4000),
  tz: process.env.TZ,
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  bcryptRounds: int(process.env.BCRYPT_ROUNDS, 10),
  corsOrigins: (process.env.CORS_ORIGINS ||
    'http://localhost:5173,http://localhost:5174,http://127.0.0.1:5173,http://127.0.0.1:5174')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  db: {
    client: 'mongodb',
    // Transactions need a replica set: a local single-node replica set (replSetName rs0) or
    // MongoDB Atlas. The database name is the URI path (default smart_opd).
    uri: (process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/smart_opd?replicaSet=rs0').trim(),
    name: 'smart_opd',
    serverSelectionTimeoutMS: int(process.env.MONGODB_TIMEOUT_MS, 10000),
  },
  ai: {
    url: (process.env.AI_SERVICE_URL === undefined ? 'http://localhost:8000' : process.env.AI_SERVICE_URL)
      .replace(/\/+$/, ''),
    timeoutMs: int(process.env.AI_TIMEOUT_MS, 1500),
    jobTimeoutMs: int(process.env.AI_JOB_TIMEOUT_MS, 600000),
    // Shared secret sent as X-AI-Service-Token; must equal the AI service's AI_SERVICE_TOKEN.
    serviceToken: (process.env.AI_SERVICE_TOKEN || '').trim(),
  },
  demoAlwaysOpen: bool(process.env.DEMO_ALWAYS_OPEN, false),
  // Section 4.1.2: a doctor with fewer completed OPD consultations than this gets the Eq. 4.1 baseline
  // even when a Random Forest is active (too little history for doctor-specific prediction).
  coldStartMinConsults: Math.max(0, int(process.env.COLD_START_MIN_CONSULTS, 30)),
  // FR-11: appointment reminder this many minutes before the slot (0 = off).
  appointmentReminderMinutes: Math.max(0, int(process.env.APPOINTMENT_REMINDER_MINUTES, 60)),
  // Demo / kiosk tools: walk-in guest check-in (POST /auth/guest) and the queue load simulator
  // (POST /demo/load-queue). On by default outside production; set DEMO_TOOLS=false to disable.
  demoTools: bool(process.env.DEMO_TOOLS, nodeEnv !== 'production'),
  // Smart OPD Care Navigator (patient AI assistant, POST /api/ai-assistant/chat). Claude credentials
  // come from ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN); without them the assistant runs its quick
  // actions on live data in offline mode.
  assistant: {
    enabled: bool(process.env.ASSISTANT_ENABLED, true),
    model: (process.env.ASSISTANT_MODEL || 'claude-opus-5-5').trim(),
    effort: (process.env.ASSISTANT_EFFORT || 'low').trim(),
    maxTokens: Math.max(1024, int(process.env.ASSISTANT_MAX_TOKENS, 8000)),
    timeoutMs: Math.max(5000, int(process.env.ASSISTANT_TIMEOUT_MS, 60000)),
    // Per user (or per IP when signed out): messages per window.
    rateLimit: Math.max(1, int(process.env.ASSISTANT_RATE_LIMIT, 30)),
    rateWindowMs: Math.max(1000, int(process.env.ASSISTANT_RATE_WINDOW_MS, 10 * 60 * 1000)),
  },
  jobsEnabled: bool(process.env.JOBS_ENABLED, nodeEnv !== 'test'),
  autoSeed: bool(process.env.AUTO_SEED, false),
  seedHistoryDays: Math.max(1, int(process.env.SEED_HISTORY_DAYS, 60)),
  logRequests: bool(process.env.LOG_REQUESTS, nodeEnv !== 'test'),
  // Address of the web app, used in e-mailed links (password reset).
  webAppUrl: (process.env.WEB_APP_URL || 'http://localhost:5174').replace(/\/+$/, ''),
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: int(process.env.SMTP_PORT, 587),
    secure: bool(process.env.SMTP_SECURE, false),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'Smart OPD <no-reply@opd.test>',
  },
};

Object.defineProperty(config, 'validateJwtSecret', { value: validateJwtSecret, enumerable: false });

module.exports = config;
