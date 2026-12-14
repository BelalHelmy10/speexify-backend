import test from "node:test";
import assert from "node:assert/strict";
import { APP_SESSION_MAX_AGE_MS, SESSION_MAX_AGE_MS, applyClientSessionLength } from "../../src/config/session.js";

function fakeReq(header) {
  const cookie = { originalMaxAge: SESSION_MAX_AGE_MS, maxAge: SESSION_MAX_AGE_MS };
  return { session: { cookie }, get: (name) => (name === "x-speexify-client" ? header : undefined) };
}

test("the learner app's sign-in lasts a year", () => {
  const req = fakeReq("app");
  applyClientSessionLength(req);
  assert.equal(req.session.cookie.maxAge, APP_SESSION_MAX_AGE_MS);
});

test("the website's sign-in keeps its 30 days", () => {
  for (const header of [undefined, "", "web"]) {
    const req = fakeReq(header);
    applyClientSessionLength(req);
    assert.equal(req.session.cookie.maxAge, SESSION_MAX_AGE_MS);
  }
});
