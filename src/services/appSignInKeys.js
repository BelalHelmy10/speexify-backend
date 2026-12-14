// Face ID / fingerprint sign-in for the learner app. After signing in, the
// app asks for a key, keeps it in the phone's secure storage behind Face ID
// or a fingerprint, and later trades it for a session. Only a hash is kept
// here. Every use swaps the key for a new one, so a copied key works once at
// most; changing the password, a year unused, or turning Face ID off ends it.

import crypto from "node:crypto";

export const KEY_IDLE_LIMIT_MS = 365 * 24 * 60 * 60 * 1000;
const KEYS_PER_USER = 10;

export const hashKey = (key) => crypto.createHash("sha256").update(String(key)).digest("hex");
const newKey = () => crypto.randomBytes(32).toString("base64url");

export async function createSignInKey(db, userId) {
  const key = newKey();
  await db.appSignInKey.create({ data: { userId, keyHash: hashKey(key) } });
  // Keep the newest few (one per phone is typical).
  const old = await db.appSignInKey.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    skip: KEYS_PER_USER,
    select: { id: true },
  });
  if (old.length) await db.appSignInKey.deleteMany({ where: { id: { in: old.map((k) => k.id) } } });
  return key;
}

/**
 * Trades a key for its learner and a fresh key. Returns { user, key } or
 * { error } ("unknown", "expired", "disabled").
 */
export async function useSignInKey(db, key, userSelect, now = new Date()) {
  const found = await db.appSignInKey.findUnique({
    where: { keyHash: hashKey(key) },
    include: { user: { select: { ...userSelect, passwordChangedAt: true } } },
  });
  if (!found?.user) return { error: "unknown" };

  const { passwordChangedAt, ...user } = found.user;
  const lastUse = found.lastUsedAt ?? found.createdAt;
  const tooOld = now.getTime() - new Date(lastUse).getTime() > KEY_IDLE_LIMIT_MS;
  const passwordChanged = passwordChangedAt && new Date(passwordChangedAt) > new Date(found.createdAt);
  if (tooOld || passwordChanged) {
    await db.appSignInKey.deleteMany({ where: { id: found.id } });
    return { error: "expired" };
  }
  if (user.isDisabled) return { error: "disabled" };

  // Swap it: only one request may use a key.
  const next = newKey();
  const swapped = await db.appSignInKey.updateMany({
    where: { id: found.id, keyHash: found.keyHash },
    data: { keyHash: hashKey(next), lastUsedAt: now },
  });
  if (swapped.count !== 1) return { error: "unknown" };
  return { user, key: next };
}

export async function removeSignInKey(db, key) {
  await db.appSignInKey.deleteMany({ where: { keyHash: hashKey(key) } });
}
