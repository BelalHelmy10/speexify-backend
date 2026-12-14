// src/config/env.js
// Central place for environment variables & config

// NODE_ENV flag
export const isProd = process.env.NODE_ENV === "production";
export const isTest = process.env.NODE_ENV === "test";
export const isE2E = process.env.RUN_E2E === "1";

const DEV_SESSION_SECRET = "dev-secret-change-me";
const INSECURE_SECRET_VALUES = new Set([
  "dev-secret-change-me",
  "dev-secret",
  "secret",
  "changeme",
  "change-me",
]);

// Port
export const PORT = process.env.PORT ? Number(process.env.PORT) : 5050;

function parseBooleanEnv(name, fallback = false) {
  const rawValue = process.env[name];
  if (rawValue == null || rawValue === "") return fallback;

  const normalized = String(rawValue).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function parsePositiveIntEnv(name, fallback) {
  const rawValue = process.env[name];
  if (rawValue == null || rawValue === "") return fallback;

  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.floor(parsed);
}

function parsePositiveIntListEnv(name) {
  return String(process.env[name] || "")
    .split(",")
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
}

function parseNonNegativeNumberEnv(name, fallback) {
  const rawValue = process.env[name];
  if (rawValue == null || rawValue === "") return fallback;

  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

function parseUnitIntervalEnv(name, fallback) {
  const parsed = parseNonNegativeNumberEnv(name, fallback);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed > 1) return fallback;
  return parsed;
}

function readSecretEnv(name, fallback = "") {
  const rawValue = process.env[name];
  if (rawValue == null || rawValue === "") return fallback;
  return String(rawValue).trim();
}

function requireProductionSecret(name, value, { minLength = 32 } = {}) {
  if (!isProd) return;

  if (!value) {
    throw new Error(`${name} must be set in production`);
  }

  const normalized = String(value).trim().toLowerCase();
  if (
    INSECURE_SECRET_VALUES.has(normalized) ||
    normalized.includes("change-me") ||
    normalized.includes("dev-secret")
  ) {
    throw new Error(`${name} must not use an insecure development secret`);
  }

  if (String(value).length < minLength) {
    throw new Error(`${name} must be at least ${minLength} characters`);
  }
}

// Sessions / cookies
const rawSessionSecret = readSecretEnv("SESSION_SECRET");
export const SESSION_SECRET = rawSessionSecret || DEV_SESSION_SECRET;

if (isProd && !rawSessionSecret) {
  throw new Error("SESSION_SECRET must be set in production");
}

requireProductionSecret("SESSION_SECRET", SESSION_SECRET);

export const WS_AUTH_TOKEN_SECRET = readSecretEnv(
  "WS_AUTH_TOKEN_SECRET",
  SESSION_SECRET
);
requireProductionSecret("WS_AUTH_TOKEN_SECRET", WS_AUTH_TOKEN_SECRET);

// Jitsi (meet.speexify.com) token authentication. When JITSI_APP_SECRET is
// set, the backend issues short-lived per-room JWTs and derives unguessable
// room names; the Jitsi deployment must then run with ENABLE_AUTH=1,
// AUTH_TYPE=jwt and ENABLE_GUESTS=0 using the same JITSI_APP_ID/secret.
export const JITSI_DOMAIN = (process.env.JITSI_DOMAIN || "meet.speexify.com").trim();
export const JITSI_APP_ID = (process.env.JITSI_APP_ID || "speexify").trim();
export const JITSI_APP_SECRET = readSecretEnv("JITSI_APP_SECRET");
if (JITSI_APP_SECRET) {
  requireProductionSecret("JITSI_APP_SECRET", JITSI_APP_SECRET);
}
// Optional: where the video server accepts signed removal requests, for
// example https://meet.speexify.com/speexify-access/remove. Set it only after
// deploy/jitsi/access-control is installed there.
export const JITSI_ACCESS_URL = (process.env.JITSI_ACCESS_URL || "").trim();
export const JITSI_TOKEN_TTL_SECONDS = parsePositiveIntEnv("JITSI_TOKEN_TTL_SECONDS", 2 * 60 * 60);

// Classroom screen sharing goes browser to browser. STUN finds a direct
// path; a TURN relay (optional) carries it when networks block that.
// TURN_URLS is a comma-separated list. Either TURN_SECRET (coturn REST
// auth, short-lived credentials) or TURN_USERNAME + TURN_CREDENTIAL.
const splitList = (value) => String(value || "").split(",").map((item) => item.trim()).filter(Boolean);
export const SCREEN_SHARE_STUN_URLS = splitList(
  process.env.SCREEN_SHARE_STUN_URLS || "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302"
);
export const TURN_URLS = splitList(process.env.TURN_URLS);
export const TURN_SECRET = readSecretEnv("TURN_SECRET");
export const TURN_USERNAME = String(process.env.TURN_USERNAME || "").trim();
export const TURN_CREDENTIAL = readSecretEnv("TURN_CREDENTIAL");
export const TURN_CREDENTIAL_TTL_SECONDS = parsePositiveIntEnv("TURN_CREDENTIAL_TTL_SECONDS", 4 * 60 * 60);

export const CALENDAR_FEED_SECRET = readSecretEnv(
  "CALENDAR_FEED_SECRET",
  SESSION_SECRET
);
requireProductionSecret("CALENDAR_FEED_SECRET", CALENDAR_FEED_SECRET);

// OAuth audience is intentionally server-only. Never fall back to a public
// frontend variable in the backend, because a release must verify against the
// exact client registered in the Google Cloud project.
export const GOOGLE_CLIENT_ID = readSecretEnv("GOOGLE_CLIENT_ID");
if (isProd && !GOOGLE_CLIENT_ID) {
  throw new Error("GOOGLE_CLIENT_ID must be set in production");
}
// Optional: the iPhone app's own Google client, once it exists.
export const GOOGLE_IOS_CLIENT_ID = readSecretEnv("GOOGLE_IOS_CLIENT_ID");

// Uploads are opt-in in production. Render's free runtime has ephemeral
// storage, so keep uploads disabled until a durable external storage adapter
// and malware scanner are configured.
export const UPLOADS_ENABLED = parseBooleanEnv("UPLOADS_ENABLED", !isProd);
// Classroom PDFs can use private object storage independently of legacy uploads.
export const CLASSROOM_UPLOADS_ENABLED = parseBooleanEnv(
  "CLASSROOM_UPLOADS_ENABLED", UPLOADS_ENABLED
);
export const CLASSROOM_CLOUDINARY_MALWARE_SCAN = parseBooleanEnv("CLASSROOM_CLOUDINARY_MALWARE_SCAN", false);

// If uploads are enabled, they must be scanned before they are persisted or
// served. Disabled uploads do not require scanner infrastructure at startup.
export const UPLOAD_MALWARE_SCAN_COMMAND = readSecretEnv(
  "UPLOAD_MALWARE_SCAN_COMMAND"
);
const classroomRemoteScanning = CLASSROOM_CLOUDINARY_MALWARE_SCAN &&
  ["CLASSROOM_CLOUDINARY_CLOUD_NAME", "CLASSROOM_CLOUDINARY_API_KEY", "CLASSROOM_CLOUDINARY_API_SECRET"]
    .every((name) => Boolean(String(process.env[name] || "").trim()));
if (isProd && (UPLOADS_ENABLED || (CLASSROOM_UPLOADS_ENABLED && !classroomRemoteScanning)) && !UPLOAD_MALWARE_SCAN_COMMAND) {
  throw new Error(
    "UPLOAD_MALWARE_SCAN_COMMAND must point to the production malware scanner"
  );
}

// Redis
export const REDIS_URL = process.env.REDIS_URL || "";

if (isProd && !REDIS_URL) {
  throw new Error(
    "REDIS_URL must be set in production (required for sessions)",
  );
}

// Session runtime behavior
export const SESSION_FORCE_MEMORY =
  (!isE2E && isTest) || parseBooleanEnv("SESSION_FORCE_MEMORY", false);

if (isProd && SESSION_FORCE_MEMORY) {
  throw new Error(
    "SESSION_FORCE_MEMORY cannot be enabled in production; use Redis-backed sessions"
  );
}

export const SESSION_REDIS_STRICT = parseBooleanEnv(
  "SESSION_REDIS_STRICT",
  false,
) || isProd || isE2E;
export const SESSION_REDIS_CONNECT_TIMEOUT_MS = parsePositiveIntEnv(
  "SESSION_REDIS_CONNECT_TIMEOUT_MS",
  3000,
);

// Cookie domain (optional)
export const COOKIE_DOMAIN = process.env.COOKIE_DOMAIN || undefined;

// CORS allowed origins (comma-separated list in env)
const rawAllowedOrigins =
  process.env.ALLOWED_ORIGINS ||
  "http://localhost:3000,http://localhost:3001,http://127.0.0.1:3000,http://127.0.0.1:3001";

export const ALLOWED_ORIGINS = rawAllowedOrigins
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

// Paymob config
export const PAYMOB_API_KEY = (process.env.PAYMOB_API_KEY || "").trim();
export const PAYMOB_INTEGRATION_ID = (
  process.env.PAYMOB_INTEGRATION_ID || ""
).trim();
// Unified Checkout accepts multiple integration IDs. Keep the legacy single
// ID above for compatibility, while allowing cards + wallets (or other
// enabled methods) to be configured without changing application code.
export const PAYMOB_PAYMENT_METHOD_IDS = parsePositiveIntListEnv(
  "PAYMOB_PAYMENT_METHOD_IDS"
);
export const PAYMOB_IFRAME_ID = (process.env.PAYMOB_IFRAME_ID || "").trim();
export const PAYMOB_HMAC_SECRET = (process.env.PAYMOB_HMAC_SECRET || "").trim();
export const PAYMOB_SECRET_KEY = (process.env.PAYMOB_SECRET_KEY || "").trim();
export const PAYMOB_PUBLIC_KEY = (process.env.PAYMOB_PUBLIC_KEY || "").trim();

// Log level (pino): "debug", "info", "warn", "error"
export const LOG_LEVEL =
  process.env.LOG_LEVEL ||
  (process.env.NODE_ENV === "production" ? "info" : "debug");

// Observability: tracing
export const SENTRY_TRACES_SAMPLE_RATE = parseUnitIntervalEnv(
  "SENTRY_TRACES_SAMPLE_RATE",
  isProd ? 0.1 : 1
);
export const SENTRY_PROFILES_SAMPLE_RATE = parseUnitIntervalEnv(
  "SENTRY_PROFILES_SAMPLE_RATE",
  0
);

// Observability: metrics / alerting
export const OBS_METRICS_TOKEN = (process.env.OBS_METRICS_TOKEN || "").trim();
requireProductionSecret("OBS_METRICS_TOKEN", OBS_METRICS_TOKEN);

export const OBS_ALERTS_ENABLED = parseBooleanEnv("OBS_ALERTS_ENABLED", !isTest);
export const OBS_ALERT_WEBHOOK_URL = (process.env.OBS_ALERT_WEBHOOK_URL || "").trim();

export const OBS_ALERT_WINDOW_MS = parsePositiveIntEnv(
  "OBS_ALERT_WINDOW_MS",
  5 * 60 * 1000
);
export const OBS_ALERT_CHECK_INTERVAL_MS = parsePositiveIntEnv(
  "OBS_ALERT_CHECK_INTERVAL_MS",
  60 * 1000
);
export const OBS_ALERT_COOLDOWN_MS = parsePositiveIntEnv(
  "OBS_ALERT_COOLDOWN_MS",
  10 * 60 * 1000
);
export const OBS_ALERT_ERROR_RATE_PCT = parseNonNegativeNumberEnv(
  "OBS_ALERT_ERROR_RATE_PCT",
  5
);
export const OBS_ALERT_P95_MS = parsePositiveIntEnv(
  "OBS_ALERT_P95_MS",
  1200
);
export const OBS_ALERT_MIN_REQUESTS = parsePositiveIntEnv(
  "OBS_ALERT_MIN_REQUESTS",
  100
);

// Privacy / compliance
export const PRIVACY_CONTACT_EMAIL = (
  process.env.PRIVACY_CONTACT_EMAIL || "privacy@speexify.com"
)
  .trim()
  .toLowerCase();

export const PRIVACY_POLICY_VERSION = (
  process.env.PRIVACY_POLICY_VERSION || "2026-01"
).trim();

export const PRIVACY_RETENTION_DAYS_VERIFICATION_CODES = parsePositiveIntEnv(
  "PRIVACY_RETENTION_DAYS_VERIFICATION_CODES",
  30
);
export const PRIVACY_RETENTION_DAYS_NOTIFICATIONS = parsePositiveIntEnv(
  "PRIVACY_RETENTION_DAYS_NOTIFICATIONS",
  180
);
export const PRIVACY_RETENTION_DAYS_AUDITS = parsePositiveIntEnv(
  "PRIVACY_RETENTION_DAYS_AUDITS",
  730
);
export const PRIVACY_RETENTION_DAYS_SUPPORT_TICKETS = parsePositiveIntEnv(
  "PRIVACY_RETENTION_DAYS_SUPPORT_TICKETS",
  730
);
