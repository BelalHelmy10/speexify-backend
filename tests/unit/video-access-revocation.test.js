import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { buildClassroomRoomName, buildScreenRoomName } from "../../src/services/jitsiTokenService.js";
import { revokeVideoAccess, signRemovalRequest } from "../../src/services/videoAccessRevocation.js";

const SECRET = "y".repeat(48);
const NOW = Date.UTC(2026, 11, 1, 12);
const quiet = { error() {} };
const claimsOf = (token) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
const answer = (status, body) => ({ ok: status < 400, status, json: async () => JSON.parse(body) });

test("a removal request is signed, short-lived and useless for joining a call", () => {
  const token = signRemovalRequest(
    { room: "speexify-abc", userId: 7, cutoff: 123 },
    { secret: SECRET, appId: "speexify", now: NOW }
  );
  const [header, payload, signature] = token.split(".");
  assert.equal(signature, crypto.createHmac("sha256", SECRET).update(`${header}.${payload}`).digest("base64url"));
  const claims = claimsOf(token);
  assert.equal(claims.aud, "speexify-access");
  assert.equal(claims.exp - claims.iat, 60);
  assert.equal(claims.target_user, "7");
  assert.equal(claims.room, undefined);
  assert.equal(claims.context, undefined);
});

test("nothing is sent until the video server is set up", async () => {
  const fetchImpl = async () => assert.fail("must not be called");
  assert.equal(await revokeVideoAccess({ sessionId: 1, userId: 7 }, { url: "", secret: SECRET, fetchImpl }), "disabled");
  assert.equal(await revokeVideoAccess({ sessionId: 1, userId: 7 }, { url: "https://x.test", secret: "", fetchImpl }), "disabled");
});

test("retries keep the moment of the removal, so someone let back in stays in", async () => {
  const cutoffs = [];
  const replies = [() => { throw new Error("offline"); }, () => answer(502, "{}"), () => answer(200, '{"ok":true}')];
  const result = await revokeVideoAccess(
    { sessionId: 42, userId: 7 },
    {
      url: "https://video.test/remove",
      secret: SECRET,
      roomNamesFor: (id) => [`speexify-room-${id}`],
      retryDelaysMs: [1, 1, 1],
      log: quiet,
      now: NOW,
      fetchImpl: async (_url, options) => {
        const claims = claimsOf(options.headers.Authorization.replace("Bearer ", ""));
        assert.equal(claims.target_room, "speexify-room-42");
        cutoffs.push(claims.cutoff);
        return replies.shift()();
      },
    }
  );
  assert.equal(result, "removed");
  assert.deepEqual(new Set(cutoffs), new Set([NOW / 1000 + 2]));
  assert.equal(cutoffs.length, 3);
});

test("a web page instead of a confirmation counts as a failure, and never throws", async () => {
  let logged = 0;
  const result = await revokeVideoAccess(
    { sessionId: 42, userId: 7 },
    {
      url: "https://video.test/remove",
      secret: SECRET,
      roomNamesFor: () => ["speexify-room"],
      retryDelaysMs: [1],
      log: { error: () => { logged += 1; } },
      fetchImpl: async () => answer(200, "<html></html>"),
    }
  );
  assert.equal(result, "failed");
  assert.equal(logged, 1);
});

test("a removal covers both the call and the shared screen", async () => {
  const rooms = [];
  const result = await revokeVideoAccess(
    { sessionId: 42, userId: 7 },
    {
      url: "https://video.test/remove",
      secret: SECRET,
      roomNamesFor: (id) => [buildClassroomRoomName(id, { secret: SECRET }), buildScreenRoomName(id, { secret: SECRET })],
      retryDelaysMs: [],
      log: quiet,
      fetchImpl: async (_url, options) => {
        rooms.push(claimsOf(options.headers.Authorization.replace("Bearer ", "")).target_room);
        // One room failing must be reported, not hidden by the other.
        return rooms.length === 1 ? answer(200, '{"ok":true}') : answer(500, "{}");
      },
    }
  );
  assert.equal(new Set(rooms).size, 2);
  assert.equal(result, "failed");
});
