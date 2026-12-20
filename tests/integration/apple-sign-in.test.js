import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT, createLocalJWKSet, decodeProtectedHeader, exportJWK, exportPKCS8, generateKeyPair, jwtVerify } from "jose";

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
const { findOrCreateAppleUser, rememberAppleRefreshToken } = await import("../../src/routes/auth.js");
const { verifyAppleIdentityToken, AppleTokenError, appleApiConfig, exchangeAppleAuthorizationCode, revokeAppleRefreshToken } =
  await import("../../src/services/appleSignIn.js");
const { revokeAppleSignInForDeletion } = await import("../../src/services/privacyService.js");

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

/* ------------------- Apple's REST API: keep and revoke tokens ------------------- */

const signingKey = await generateKeyPair("ES256", { extractable: true });
const pem = await exportPKCS8(signingKey.privateKey);
const config = appleApiConfig({ APPLE_TEAM_ID: "TEAM123", APPLE_KEY_ID: "KEY123", APPLE_PRIVATE_KEY: pem.replace(/\n/g, "\\n") });

// A stand-in for Apple: records each call and answers with the given reply.
function fakeApple(reply) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, form: Object.fromEntries(new URLSearchParams(init.body)) });
    const { status = 200, body } = reply;
    return { ok: status < 300, status, json: async () => (body === undefined ? Promise.reject(new SyntaxError("empty")) : body) };
  };
  return { calls, fetchImpl };
}

test("the Sign in with Apple key is read from the environment, one-line .p8 keys included", () => {
  assert.equal(config.teamId, "TEAM123");
  assert.equal(config.clientId, "com.speexify.app");
  assert.match(config.privateKey, /^-----BEGIN PRIVATE KEY-----\n/);
  assert.equal(appleApiConfig({ APPLE_TEAM_ID: "T", APPLE_KEY_ID: "K" }), null);
});

test("an authorization code becomes a refresh token, asked with a client secret signed by our key", async () => {
  const apple = fakeApple({ body: { refresh_token: "r-123", access_token: "a", id_token: "i" } });
  assert.equal(await exchangeAppleAuthorizationCode("code-1", { config, fetchImpl: apple.fetchImpl }), "r-123");
  const [{ url, form }] = apple.calls;
  assert.equal(url, "https://appleid.apple.com/auth/token");
  assert.equal(form.grant_type, "authorization_code");
  assert.equal(form.code, "code-1");
  assert.equal(form.client_id, "com.speexify.app");
  assert.equal(decodeProtectedHeader(form.client_secret).kid, "KEY123");
  const { payload } = await jwtVerify(form.client_secret, signingKey.publicKey, { issuer: "TEAM123", audience: "https://appleid.apple.com" });
  assert.equal(payload.sub, "com.speexify.app");
});

test("no key set up: nothing is exchanged; a refused code is an error", async () => {
  const apple = fakeApple({ body: { refresh_token: "r" } });
  assert.equal(await exchangeAppleAuthorizationCode("code", { config: null, fetchImpl: apple.fetchImpl }), null);
  assert.equal(apple.calls.length, 0);
  await assert.rejects(
    exchangeAppleAuthorizationCode("used-code", { config, fetchImpl: fakeApple({ status: 400, body: { error: "invalid_grant" } }).fetchImpl }),
    (err) => err instanceof AppleTokenError && err.code === "apple_code_rejected" && /invalid_grant/.test(err.message)
  );
});

test("revoking sends the refresh token to Apple; refusals and a missing key are errors", async () => {
  const apple = fakeApple({}); // Apple answers a revoke with an empty 200.
  assert.equal(await revokeAppleRefreshToken("r-123", { config, fetchImpl: apple.fetchImpl }), true);
  assert.equal(apple.calls[0].url, "https://appleid.apple.com/auth/revoke");
  assert.equal(apple.calls[0].form.token, "r-123");
  assert.equal(apple.calls[0].form.token_type_hint, "refresh_token");
  await assert.rejects(
    revokeAppleRefreshToken("r", { config, fetchImpl: fakeApple({ status: 400, body: { error: "invalid_client" } }).fetchImpl }),
    (err) => err.code === "apple_revoke_failed"
  );
  await assert.rejects(revokeAppleRefreshToken("r", { config: null }), (err) => err.code === "apple_not_configured");
});

test("signing in with a code keeps Apple's refresh token on the account", async () => {
  users.length = 0;
  users.push({ id: 9, email: "a@example.com", appleSub: "s-9", appleRefreshToken: null });
  assert.equal(await rememberAppleRefreshToken(9, "code", { db: prisma, exchange: async () => "r-9" }), true);
  assert.equal(users[0].appleRefreshToken, "r-9");
  // Older app versions send no code; nothing changes.
  assert.equal(await rememberAppleRefreshToken(9, undefined, { db: prisma, exchange: async () => "other" }), false);
  assert.equal(users[0].appleRefreshToken, "r-9");
});

test("deleting an account revokes its Apple token, and says when it can't", async () => {
  users.length = 0;
  users.push(
    { id: 1, appleSub: null, appleRefreshToken: null },
    { id: 2, appleSub: "s-2", appleRefreshToken: null },
    { id: 3, appleSub: "s-3", appleRefreshToken: "r-3" }
  );
  const revoked = [];
  const revoke = async (token) => revoked.push(token);
  assert.deepEqual(await revokeAppleSignInForDeletion({ userId: 1, db: prisma, revoke }), { status: "not_apple" });
  assert.deepEqual(await revokeAppleSignInForDeletion({ userId: 2, db: prisma, revoke }), { status: "no_token" });
  assert.deepEqual(await revokeAppleSignInForDeletion({ userId: 3, db: prisma, revoke }), { status: "revoked" });
  assert.deepEqual(revoked, ["r-3"]);
  const failing = async () => {
    throw new AppleTokenError("apple_revoke_failed", "nope");
  };
  assert.deepEqual(await revokeAppleSignInForDeletion({ userId: 3, db: prisma, revoke: failing }), {
    status: "failed",
    error: "apple_revoke_failed",
  });
});
