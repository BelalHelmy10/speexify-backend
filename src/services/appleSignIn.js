// Sign in with Apple (the iPhone app). The app gets an identity token from
// Apple: a JWT signed with one of Apple's published keys. Speexify checks the
// signature, that Apple issued it, that it was made for our app, and that it
// hasn't expired, then trusts its `sub` (Apple's stable id for the person)
// and email.
//
// Apple also requires that deleting an account revokes the person's Sign in
// with Apple tokens. So the app sends the one-time authorization code from
// Apple's sheet too; Speexify trades it for a refresh token, keeps it on the
// user, and revokes it when the account is deleted. That uses Speexify's
// Sign in with Apple key (Apple Developer › Keys), set as APPLE_TEAM_ID,
// APPLE_KEY_ID and APPLE_PRIVATE_KEY (the .p8 file's text). Without them,
// sign-in still works but no token is kept.

import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT } from "jose";

export const APPLE_ISSUER = "https://appleid.apple.com";
const APPLE_KEYS_URL = new URL("https://appleid.apple.com/auth/keys");

// The app's bundle id; more can be added (comma separated) without a release.
export const APPLE_AUDIENCES = String(process.env.APPLE_BUNDLE_IDS || "com.speexify.app")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

let appleKeys = null;
function defaultKeys() {
  appleKeys ??= createRemoteJWKSet(APPLE_KEYS_URL, { cooldownDuration: 60_000 });
  return appleKeys;
}

export class AppleTokenError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Returns { sub, email, emailVerified } for a genuine Apple identity token.
 * Throws AppleTokenError("invalid_apple_token") for anything else, or
 * AppleTokenError("apple_unavailable") when Apple's keys can't be fetched.
 */
export async function verifyAppleIdentityToken(token, { keys = defaultKeys(), audiences = APPLE_AUDIENCES } = {}) {
  let payload;
  try {
    ({ payload } = await jwtVerify(token, keys, {
      issuer: APPLE_ISSUER,
      audience: audiences,
      algorithms: ["RS256", "ES256"],
      clockTolerance: 60,
    }));
  } catch (err) {
    const code = err?.code || "";
    if (code === "ERR_JWKS_TIMEOUT" || (code === "ERR_JOSE_GENERIC" && /fetch|network/i.test(String(err?.message)))) {
      throw new AppleTokenError("apple_unavailable", "Apple sign-in could not be verified right now.");
    }
    throw new AppleTokenError("invalid_apple_token", `Apple token rejected: ${code || err?.message || "unknown"}`);
  }

  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!sub) throw new AppleTokenError("invalid_apple_token", "Apple token has no subject");

  const email = typeof payload.email === "string" ? payload.email.toLowerCase().trim() : "";
  // Apple sends this as a boolean or as the string "true".
  const emailVerified = payload.email_verified === true || payload.email_verified === "true";
  return { sub, email: email || null, emailVerified: Boolean(email) && emailVerified };
}

/* ---------------------- Apple's REST API: keep and revoke ---------------------- */

const APPLE_TOKEN_URL = "https://appleid.apple.com/auth/token";
const APPLE_REVOKE_URL = "https://appleid.apple.com/auth/revoke";

/** The Sign in with Apple key, or null when it isn't set up. */
export function appleApiConfig(env = process.env) {
  const teamId = String(env.APPLE_TEAM_ID || "").trim();
  const keyId = String(env.APPLE_KEY_ID || "").trim();
  // Hosting dashboards often keep the .p8 key on one line, with \n for breaks.
  const privateKey = String(env.APPLE_PRIVATE_KEY || "").replace(/\\n/g, "\n").trim();
  // The app's bundle id: the client the authorization codes were made for.
  const clientId = String(env.APPLE_BUNDLE_IDS || "com.speexify.app").split(",")[0].trim();
  return teamId && keyId && privateKey && clientId ? { teamId, keyId, privateKey, clientId } : null;
}

/** Apple's "client secret": a short-lived JWT signed with the Sign in with Apple key. */
export async function appleClientSecret({ teamId, keyId, privateKey, clientId }) {
  const key = await importPKCS8(privateKey, "ES256");
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: keyId })
    .setIssuer(teamId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .setAudience(APPLE_ISSUER)
    .setSubject(clientId)
    .sign(key);
}

async function postToApple(url, form, fetchImpl) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    // Apple answers a successful revoke with an empty body.
  }
  return { ok: res.ok, status: res.status, body };
}

/**
 * Trades the authorization code the app got from Apple's sheet (single use,
 * valid for five minutes) for a refresh token. Returns null when the Sign in
 * with Apple key isn't set up; throws AppleTokenError("apple_code_rejected")
 * when Apple refuses the code.
 */
export async function exchangeAppleAuthorizationCode(code, { config = appleApiConfig(), fetchImpl = fetch } = {}) {
  if (!config || !code) return null;
  const res = await postToApple(
    APPLE_TOKEN_URL,
    { client_id: config.clientId, client_secret: await appleClientSecret(config), code, grant_type: "authorization_code" },
    fetchImpl
  );
  const refreshToken = typeof res.body?.refresh_token === "string" ? res.body.refresh_token : "";
  if (!res.ok || !refreshToken) {
    throw new AppleTokenError("apple_code_rejected", `Apple refused the authorization code: ${res.body?.error || res.status}`);
  }
  return refreshToken;
}

/**
 * Revokes a refresh token, which also takes Speexify off the person's
 * "Sign in with Apple" list in their Apple Account. Throws AppleTokenError
 * ("apple_not_configured" or "apple_revoke_failed") when it can't.
 */
export async function revokeAppleRefreshToken(token, { config = appleApiConfig(), fetchImpl = fetch } = {}) {
  if (!config) throw new AppleTokenError("apple_not_configured", "The Sign in with Apple key isn't set up");
  const res = await postToApple(
    APPLE_REVOKE_URL,
    { client_id: config.clientId, client_secret: await appleClientSecret(config), token, token_type_hint: "refresh_token" },
    fetchImpl
  );
  if (!res.ok) throw new AppleTokenError("apple_revoke_failed", `Apple refused the revoke: ${res.body?.error || res.status}`);
  return true;
}
