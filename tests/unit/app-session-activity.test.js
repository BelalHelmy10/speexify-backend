import test from "node:test";
import assert from "node:assert/strict";
import { appActivityFor, recordAppSessionActivity } from "../../src/services/appSessionActivity.js";

test("the app's call start and leave become join and leave rows", () => {
  assert.deepEqual(appActivityFor({ clientId: "app-mjq3k2-ab12cd34", sequence: 1, event: "jitsi_initializing" }), { action: "join", eventId: "app-mjq3k2-ab12cd34-join" });
  assert.deepEqual(appActivityFor({ clientId: "app-mjq3k2-ab12cd34", sequence: 7, event: "conference_left" }), { action: "leave", eventId: "app-mjq3k2-ab12cd34-leave-7" });
  // Heartbeats and joined-confirmations are not clicks.
  assert.equal(appActivityFor({ clientId: "app-mjq3k2-ab12cd34", sequence: 2, event: "conference_joined" }), null);
  assert.equal(appActivityFor({ clientId: "app-mjq3k2-ab12cd34", sequence: 3, event: "presence_heartbeat" }), null);
  // The website's own reports (UUIDs, "call-…") are left alone: it records its clicks itself.
  assert.equal(appActivityFor({ clientId: "0b6f8f1e-3c2a-4e7b-9a55-2d1c0f6e8a90", sequence: 1, event: "jitsi_initializing" }), null);
  assert.equal(appActivityFor({ clientId: "call-1797762846957-x1y2", sequence: 1, event: "jitsi_initializing" }), null);
  assert.equal(appActivityFor({ clientId: undefined, sequence: 1, event: "jitsi_initializing" }), null);
  assert.equal(appActivityFor({ clientId: "app-x", sequence: 1, event: "jitsi_initializing" }), null, "too short to be ours");
});

test("rows go in once, keyed so a retry or reconnect doesn't add another", async () => {
  const calls = [];
  const db = { $executeRaw: async (strings, ...values) => { calls.push({ sql: strings.join("?"), values }); return 1; } };
  const now = new Date("2026-12-20T17:00:00Z");
  assert.equal(await recordAppSessionActivity(db, { sessionId: 391, userId: 220, clientId: "app-mjq3k2-ab12cd34", sequence: 1, event: "jitsi_initializing", now }), true);
  assert.equal(await recordAppSessionActivity(db, { sessionId: 391, userId: 220, clientId: "app-mjq3k2-ab12cd34", sequence: 2, event: "presence_heartbeat", now }), false);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT INTO "SessionActivityEvent"/);
  assert.match(calls[0].sql, /ON CONFLICT \("eventId"\) DO NOTHING/);
  assert.deepEqual(calls[0].values, ["app-mjq3k2-ab12cd34-join", 391, 220, "join", now, "app"]);
});
