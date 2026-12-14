import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";

const users = [];
let nextId = 1;
const pick = (u, select) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, u[k] ?? null])) : u);
const prisma = {
  user: {
    findUnique: async ({ where, select }) => {
      const [[key, value]] = Object.entries(where);
      const u = users.find((x) => x[key] === value);
      return u ? pick(u, select) : null;
    },
    update: async ({ where, data }) => Object.assign(users.find((x) => x.id === where.id), data),
    create: async ({ data, select }) => {
      if (users.some((x) => x.email === data.email || (data.appleSub && x.appleSub === data.appleSub))) {
        throw Object.assign(new Error("unique"), { code: "P2002" });
      }
      const u = { id: nextId++, isDisabled: false, phone: null, ...data };
      users.push(u);
      return pick(u, select);
    },
  },
};
globalThis.prisma = prisma;
const { findOrCreateAppleUser } = await import("../../src/routes/auth.js");
const { verifyAppleIdentityToken, AppleTokenError } = await import("../../src/services/appleSignIn.js");

const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
const keys = createLocalJWKSet({ keys: [jwk] });

function appleToken(claims = {}, { issuer = "https://appleid.apple.com", audience = "com.speexify.app", key = privateKey, exp = "10m" } = {}) {
  return new SignJWT({ email: "learner@example.com", email_verified: "true", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(claims.sub ?? "apple-sub-1")
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(key);
}

test("a genuine Apple token gives Apple's id and the confirmed email", async () => {
  const identity = await verifyAppleIdentityToken(await appleToken(), { keys });
  assert.deepEqual(identity, { sub: "apple-sub-1", email: "learner@example.com", emailVerified: true });
});

test("tokens for another app, from another issuer, expired or forged are refused", async () => {
  const other = await generateKeyPair("RS256");
  const bad = [
    await appleToken({}, { audience: "com.someone.else" }),
    await appleToken({}, { issuer: "https://evil.example" }),
    await appleToken({}, { exp: Math.floor(Date.now() / 1000) - 600 }),
    await appleToken({}, { key: other.privateKey }),
    "not-a-token",
  ];
  for (const token of bad) {
    await assert.rejects(verifyAppleIdentityToken(token, { keys }), (err) => err instanceof AppleTokenError && err.code === "invalid_apple_token");
  }
});

test("an unconfirmed email is not trusted", async () => {
  const identity = await verifyAppleIdentityToken(await appleToken({ email_verified: "false" }), { keys });
  assert.equal(identity.emailVerified, false);
});

test("first Apple sign-in creates a learner; later ones find them by Apple's id", async () => {
  users.length = 0;
  const first = await findOrCreateAppleUser({ sub: "s-new", email: "new@privaterelay.appleid.com", emailVerified: true, name: "Mona" }, prisma);
  assert.equal(first.isNew, true);
  assert.equal(users[0].role, "learner");
  assert.equal(users[0].name, "Mona");
  assert.ok(users[0].emailVerifiedAt);
  // Apple may leave the email out later; the id is enough.
  const again = await findOrCreateAppleUser({ sub: "s-new", email: null, emailVerified: false }, prisma);
  assert.equal(again.isNew, false);
  assert.equal(again.user.id, first.user.id);
});

test("an existing website account with the same confirmed email is linked, not duplicated", async () => {
  users.length = 0;
  users.push({ id: 50, email: "web@example.com", name: "Web", role: "learner", isDisabled: false, emailVerifiedAt: null, appleSub: null });
  const { user, isNew } = await findOrCreateAppleUser({ sub: "s-web", email: "web@example.com", emailVerified: true }, prisma);
  assert.equal(isNew, false);
  assert.equal(user.id, 50);
  assert.equal(users[0].appleSub, "s-web");
  assert.ok(users[0].emailVerifiedAt);
  assert.equal(users.length, 1);
});

test("no account without a confirmed email, and no take-over of another Apple id's account", async () => {
  users.length = 0;
  assert.equal((await findOrCreateAppleUser({ sub: "s-x", email: "x@example.com", emailVerified: false }, prisma)).user, null);
  users.push({ id: 7, email: "taken@example.com", appleSub: "s-owner", isDisabled: false });
  const r = await findOrCreateAppleUser({ sub: "s-intruder", email: "taken@example.com", emailVerified: true }, prisma);
  assert.equal(r.user, null);
  assert.equal(r.conflict, true);
  assert.equal(users[0].appleSub, "s-owner");
});
