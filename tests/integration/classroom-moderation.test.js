// The teacher's choices: whether learners may share their screen is saved for
// people who join or come back later, and removing a learner also cuts off
// their video, without making the teacher wait for the video server.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import request from "supertest";

const removals = [];
let answerRemovals;
const mayAnswer = new Promise((resolve) => { answerRemovals = resolve; });
const videoServer = http.createServer((req, res) => {
  const claims = JSON.parse(Buffer.from(req.headers.authorization.split(".")[1], "base64url").toString("utf8"));
  removals.push(claims);
  // Slow on purpose: it answers only once the test has seen the reply.
  void mayAnswer.then(() => {
    res.setHeader("Content-Type", "application/json");
    res.end('{"ok":true}');
  });
});
await new Promise((resolve) => videoServer.listen(0, "127.0.0.1", resolve));

// Read when the modules below load.
process.env.JITSI_APP_SECRET = "integration-test-secret-".padEnd(48, "x");
process.env.JITSI_ACCESS_URL = `http://127.0.0.1:${videoServer.address().port}/speexify-access/remove`;
const { default: router } = await import("../../src/routes/sessions/classroom.js");
const { prisma } = await import("../../src/lib/prisma.js");

const stored = { classroomState: { moderation: { locked: true } }, classroomStateVersion: 3 };
const lobby = new Map();
prisma.user.findUnique = async ({ where }) => ({
  id: where.id, name: `User ${where.id}`, email: `user-${where.id}@example.test`,
  role: where.id === 20 ? "teacher" : "learner", isDisabled: false, passwordChangedAt: null,
});
prisma.session.findUnique = async () => ({
  id: 42, type: "GROUP", userId: null, teacherId: 20, status: "scheduled", endAt: null, ...stored,
  participants: [10, 11].map((userId) => ({ userId, status: "booked" })),
});
prisma.session.updateMany = async ({ where, data }) => {
  if (where.classroomStateVersion !== stored.classroomStateVersion) return { count: 0 };
  stored.classroomState = data.classroomState;
  stored.classroomStateVersion += 1;
  return { count: 1 };
};
prisma.classroomLobbyEntry.findMany = async () => [];
prisma.classroomLobbyEntry.upsert = async ({ create }) => {
  lobby.set(create.userId, create.status);
  return create;
};

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.session = { user: { id: Number(req.headers["x-test-user"]) } };
  next();
});
app.use(router);
const as = (userId, call) => call.set("x-test-user", String(userId));

test.after(async () => {
  answerRemovals();
  videoServer.closeAllConnections();
  await new Promise((resolve) => videoServer.close(resolve));
});

test("the sharing setting is saved for everyone, and leaves the other settings alone", async () => {
  const change = (userId, learnerScreenShare) =>
    as(userId, request(app).patch("/sessions/42/classroom-state")).send({ state: { moderation: { learnerScreenShare } } });

  assert.equal((await change(10, true)).statusCode, 403, "a learner cannot change it");
  const saved = await change(20, false);
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.state.moderation.learnerScreenShare, false);

  const read = await as(10, request(app).get("/sessions/42/classroom-state"));
  assert.equal(read.body.state.moderation.learnerScreenShare, false);
  assert.equal(read.body.state.moderation.locked, true, "the lock is untouched");
});

test("removing a learner is saved at once and cuts off both their call and shared screen", async () => {
  const refused = await as(10, request(app).post("/sessions/42/lobby/deny")).send({ learnerId: 11 });
  assert.equal(refused.statusCode, 403);
  assert.equal(removals.length, 0);

  const startedAt = Date.now();
  const removed = await as(20, request(app).post("/sessions/42/lobby/deny")).send({ learnerId: 11 });
  assert.equal(removed.statusCode, 200);
  assert.ok(Date.now() - startedAt < 1500, "did not wait for the video server");
  assert.equal(lobby.get(11), "DENIED");

  for (let i = 0; i < 100 && removals.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(new Set(removals.map((claims) => claims.target_room)).size, 2);
  for (const claims of removals) {
    assert.equal(claims.target_user, "11");
    assert.equal(claims.aud, "speexify-access");
    assert.equal(claims.room, undefined);
  }
  answerRemovals();
});
