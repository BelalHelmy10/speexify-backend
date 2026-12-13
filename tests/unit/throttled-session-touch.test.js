import test from "node:test";
import assert from "node:assert/strict";
import { withThrottledTouch } from "../../src/lib/throttledSessionTouch.js";

function fakeStore() {
  const calls = [];
  return {
    calls,
    touch(sid, _sess, cb) {
      calls.push(["touch", sid]);
      cb?.(null);
    },
    set(sid, _sess, cb) {
      calls.push(["set", sid]);
      cb?.(null);
    },
    destroy(sid, cb) {
      calls.push(["destroy", sid]);
      cb?.(null);
    },
  };
}

function touch(store, sid) {
  return new Promise((resolve, reject) =>
    store.touch(sid, {}, (err) => (err ? reject(err) : resolve()))
  );
}

test("touches a session once per interval and skips the rest", async () => {
  let clock = 0;
  const store = withThrottledTouch(fakeStore(), { intervalMs: 1000, now: () => clock });

  await touch(store, "a");
  clock = 500;
  await touch(store, "a");
  await touch(store, "b");
  clock = 1000;
  await touch(store, "a");

  assert.deepEqual(store.calls, [
    ["touch", "a"],
    ["touch", "b"],
    ["touch", "a"],
  ]);
});

test("a save counts as a touch, a destroy forgets the session", async () => {
  let clock = 0;
  const store = withThrottledTouch(fakeStore(), { intervalMs: 1000, now: () => clock });

  await new Promise((resolve) => store.set("a", {}, resolve));
  clock = 10;
  await touch(store, "a");
  await new Promise((resolve) => store.destroy("a", resolve));
  await touch(store, "a");

  assert.deepEqual(store.calls, [
    ["set", "a"],
    ["destroy", "a"],
    ["touch", "a"],
  ]);
});

test("a failed touch is retried on the next request", async () => {
  let fail = true;
  const base = fakeStore();
  base.touch = (sid, _sess, cb) => {
    base.calls.push(["touch", sid]);
    cb(fail ? new Error("redis down") : null);
  };
  const store = withThrottledTouch(base, { intervalMs: 1000, now: () => 0 });

  await assert.rejects(touch(store, "a"), /redis down/);
  fail = false;
  await touch(store, "a");
  await touch(store, "a");

  assert.equal(base.calls.length, 2);
});

test("keeps memory bounded", async () => {
  const store = withThrottledTouch(fakeStore(), {
    intervalMs: 1000,
    maxTrackedSessions: 2,
    now: () => 0,
  });

  await touch(store, "a");
  await touch(store, "b");
  await touch(store, "c"); // evicts "a"
  await touch(store, "a");

  assert.equal(store.calls.filter(([, sid]) => sid === "a").length, 2);
});
