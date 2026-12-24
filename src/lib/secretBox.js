// Encrypts a small secret before it is stored in the database (AES-256-GCM).
// The key comes from another secret that is never stored there, so a copy of
// the database alone gives nothing away.
import crypto from "node:crypto";

const VERSION = "v1";

function keyFrom(secret, purpose) {
  if (!secret) throw new Error("secretBox: a secret is required");
  return Buffer.from(crypto.hkdfSync("sha256", String(secret), "speexify", purpose, 32));
}

export function sealSecret(text, { secret, purpose }) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFrom(secret, purpose), iv);
  const body = Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/** The secret again, or null when it was sealed with another key or changed. */
export function openSecret(sealed, { secret, purpose }) {
  const [version, iv, tag, body] = String(sealed || "").split(".");
  if (version !== VERSION || !iv || !tag || !body) return null;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", keyFrom(secret, purpose), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
