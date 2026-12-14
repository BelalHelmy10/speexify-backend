// Sign in with Apple (the iPhone app). The app gets an identity token from
// Apple: a JWT signed with one of Apple's published keys. Speexify checks the
// signature, that Apple issued it, that it was made for our app, and that it
// hasn't expired, then trusts its `sub` (Apple's stable id for the person)
// and email.

import { createRemoteJWKSet, jwtVerify } from "jose";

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
