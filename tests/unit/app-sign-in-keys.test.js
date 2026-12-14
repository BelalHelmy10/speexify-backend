import test from "node:test";
import assert from "node:assert/strict";
import { KEY_IDLE_LIMIT_MS, createSignInKey, hashKey, removeSignInKey, useSignInKey } from "../../src/services/appSignInKeys.js";

function fakeDb(users) {
  let keys = [];
  let id = 1;
  let clock = 0;
  return {
    keys: () => keys,
    appSignInKey: {
      create: async ({ data }) => keys.push({ id: id++, createdAt: new Date(Date.now() + clock++), lastUsedAt: null, ...data }),
      findMany: async ({ where, skip }) =>
        keys.filter((k) => k.userId === where.userId).sort((a, b) => b.createdAt - a.createdAt).slice(skip),
      deleteMany: async ({ where }) => {
        const before = keys.length;
        keys = keys.filter((k) => !(where.id?.in ? where.id.in.includes(k.id) : where.id ? k.id === where.id : k.keyHash === where.keyHash));
        return { count: before - keys.length };
      },
      findUnique: async ({ where }) => {
        const k = keys.find((x) => x.keyHash === where.keyHash);
        return k ? { ...k, user: users.find((u) => u.id === k.userId) } : null;
      },
      updateMany: async ({ where, data }) => {
        const k = keys.find((x) => x.id === where.id && x.keyHash === where.keyHash);
        if (!k) return { count: 0 };
        Object.assign(k, data);
        return { count: 1 };
      },
    },
  };
}
const select = { id: true, email: true, isDisabled: true };

test("a key is stored only as a hash and signs the learner in once, with a new key each time", async () => {
  const db = fakeDb([{ id: 1, email: "a@x.com", isDisabled: false, passwordChangedAt: null }]);
  const key = await createSignInKey(db, 1);
  assert.equal(db.keys()[0].keyHash, hashKey(key));
  assert.ok(!db.keys().some((k) => k.keyHash === key));

  const first = await useSignInKey(db, key, select);
  assert.equal(first.user.id, 1);
  assert.ok(first.key && first.key !== key);
  assert.equal("passwordChangedAt" in first.user, false);

  // The old key no longer works; the new one does.
  assert.equal((await useSignInKey(db, key, select)).error, "unknown");
  assert.equal((await useSignInKey(db, first.key, select)).user.id, 1);
});

test("changing the password, a year unused, or a disabled account ends Face ID sign-in", async () => {
  const user = { id: 2, email: "b@x.com", isDisabled: false, passwordChangedAt: null };
  const db = fakeDb([user]);

  const k1 = await createSignInKey(db, 2);
  user.passwordChangedAt = new Date(Date.now() + 60_000);
  assert.equal((await useSignInKey(db, k1, select)).error, "expired");
  assert.equal(db.keys().length, 0);

  user.passwordChangedAt = null;
  const k2 = await createSignInKey(db, 2);
  const later = new Date(Date.now() + KEY_IDLE_LIMIT_MS + 60_000);
  assert.equal((await useSignInKey(db, k2, select, later)).error, "expired");

  const k3 = await createSignInKey(db, 2);
  user.isDisabled = true;
  assert.equal((await useSignInKey(db, k3, select)).error, "disabled");
});

test("removing a key ends it, and only the newest ten per learner are kept", async () => {
  const db = fakeDb([{ id: 3, isDisabled: false }]);
  const keys = [];
  for (let i = 0; i < 12; i++) keys.push(await createSignInKey(db, 3));
  assert.equal(db.keys().length, 10);
  assert.equal((await useSignInKey(db, keys[0], select)).error, "unknown");
  await removeSignInKey(db, keys[11]);
  assert.equal((await useSignInKey(db, keys[11], select)).error, "unknown");
});
