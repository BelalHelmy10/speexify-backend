// Tests must never reach the live system. The .env file on a developer's
// computer holds the live database, Redis and email keys, and both dotenv and
// Prisma load it by themselves. They never replace a value that is already
// set, so this sets safe ones first: import it before either of them.
//
// Outside a test this does nothing. In GitHub's checks the addresses are local
// ones, and those are kept.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const NOWHERE = "postgresql://tests:tests@127.0.0.1:1/blocked";
const KEYS = [
  "RESEND_API_KEY", "ADMIN_NOTIFICATION_EMAIL", "SENTRY_DSN",
  "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY",
  "PAYMOB_API_KEY", "PAYMOB_SECRET_KEY", "PAYMOB_PUBLIC_KEY", "PAYMOB_HMAC_SECRET",
  "GOOGLE_MEET_CLIENT_ID", "GOOGLE_MEET_CLIENT_SECRET",
  "SANITY_READ_TOKEN",
  "ANTHROPIC_API_KEY", "GEMINI_API_KEY",
];

function isLocal(address) {
  try {
    return LOCAL_HOSTS.has(new URL(address).hostname);
  } catch {
    return false;
  }
}

/** Under `node --test`, or a test file started on its own. */
export function runningTests(env = process.env, script = process.argv[1] || "") {
  return Boolean(env.NODE_TEST_CONTEXT) || /[\\/]tests[\\/].+\.test\.m?js$/.test(script);
}

export function isolateTests(env = process.env) {
  env.NODE_ENV ??= "test";
  for (const name of ["DATABASE_URL", "DIRECT_URL"]) if (!isLocal(env[name])) env[name] = NOWHERE;
  if (!isLocal(env.REDIS_URL)) env.REDIS_URL = "";
  // A test that sets a key of its own keeps it.
  for (const name of KEYS) env[name] ??= "";
}

if (runningTests()) isolateTests();
