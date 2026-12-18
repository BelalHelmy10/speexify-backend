import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import session from "express-session";
import request from "supertest";

// A free session tomorrow, for learner 7 with trainer 3.
const start = new Date(Date.now() + 24 * 60 * 60_000);
const sessions = new Map([[41, { id: 41, isTrial: true, status: "scheduled", startAt: start, endAt: new Date(start.getTime() + 30 * 60_000), userId: 7, participants: [{ userId: 7, status: "booked" }] }]]);
const users = new Map([[7, { id: 7, email: "learner@example.test", name: "Omar", role: "learner", phone: "+201012345678", isDisabled: false, deletedAt: null, avatarUrl: null, timezone: "Africa/Cairo", language: "ar" }]]);
const pick = (row, select) => (row && select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key] ?? null])) : row ?? null);
globalThis.prisma = {
  session: { findUnique: async ({ where, select }) => pick(sessions.get(where.id), select) },
  user: { findUnique: async ({ where, select }) => pick(users.get(where.id), select) },
};
const { default: authRoutes } = await import("../../src/routes/auth.js");
const { trialJoinToken } = await import("../../src/services/trialJoinLinks.js");

async function server(t) {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));
  // Stands in for a teammate already signed in on this browser.
  app.post("/test/sign-in-as-admin", (req, res) => { req.session.user = { id: 99, role: "admin", name: "Belal" }; req.session.save(() => res.json({ ok: true })); });
  app.get("/test/who", (req, res) => res.json({ user: req.session.user || null }));
  app.use("/api/auth", authRoutes);
  const listening = app.listen(0, "127.0.0.1");
  await once(listening, "listening");
  t.after(() => new Promise((resolve) => listening.close(resolve)));
  return request.agent(listening);
}

test("a join link signs the learner in without a password and says where to go", async (t) => {
  const agent = await server(t);
  const token = trialJoinToken(41, 7);
  const first = await agent.post("/api/auth/join-link").send({ token }).expect(200);
  assert.deepEqual(first.body, { sessionId: 41, open: false, signedIn: "now" });
  assert.match(first.headers["set-cookie"]?.join(";") || "", /connect\.sid=/);
  assert.equal((await agent.get("/test/who")).body.user.id, 7);
  // Opening it again on the same browser keeps the same sign-in.
  assert.equal((await agent.post("/api/auth/join-link").send({ token }).expect(200)).body.signedIn, "already");
});

test("a teammate who opens the link stays signed in as themselves", async (t) => {
  const agent = await server(t);
  await agent.post("/test/sign-in-as-admin").expect(200);
  const res = await agent.post("/api/auth/join-link").send({ token: trialJoinToken(41, 7) }).expect(200);
  assert.equal(res.body.signedIn, "staff");
  assert.equal((await agent.get("/test/who")).body.user.id, 99);
});

test("a forged, cancelled or ended link signs no one in", async (t) => {
  const agent = await server(t);
  const forged = trialJoinToken(41, 7).replace(/^41-7-/, "41-8-");
  assert.equal((await agent.post("/api/auth/join-link").send({ token: forged }).expect(404)).body.code, "invalid");
  sessions.set(41, { ...sessions.get(41), status: "canceled" });
  assert.equal((await agent.post("/api/auth/join-link").send({ token: trialJoinToken(41, 7) }).expect(410)).body.code, "cancelled");
  sessions.set(41, { ...sessions.get(41), status: "completed" });
  assert.equal((await agent.post("/api/auth/join-link").send({ token: trialJoinToken(41, 7) }).expect(410)).body.code, "ended");
  await agent.post("/api/auth/join-link").send({ token: "x" }).expect(400);
  assert.equal((await agent.get("/test/who")).body.user, null);
});
