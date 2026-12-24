// The address the website asks when someone opens a lesson link.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router from "../../src/routes/sessions/activity.js";
import { prisma } from "../../src/lib/prisma.js";
import { lessonLink } from "../../src/services/sessionActivity.js";

const MEET = "https://meet.google.com/abc-defg-hij";
const writes = [];
let failing = false;
prisma.session.findUnique = async ({ where }) => {
  if (failing) throw new Error("database away");
  return where.id === 42 ? { id: 42, status: "scheduled", startAt: new Date(), endAt: new Date(Date.now() + 1_800_000), userId: 3, teacherId: 2, joinUrl: null, backupMeetingUrl: null, meeting: { url: MEET, active: true }, participants: [] } : null;
};
prisma.$executeRaw = async (_sql, ...values) => { writes.push(values); return 1; };
const app = express();
app.use((req, _res, next) => {
  const id = Number(req.headers["x-test-user"]);
  req.session = { ...(id ? { user: { id, role: req.headers["x-test-role"] } } : {}), ...(req.headers["x-view-as"] ? { asUserId: 3 } : {}) };
  next();
});
app.use(router);
const token = new URL(lessonLink({ sessionId: 42, userId: 3, source: "email" })).pathname.split("/").at(-1);
const ask = (query, headers = {}) => request(app).get(`/lesson-links/${token}?${query}`).set(headers);

test("nobody needs to be signed in, and only a real opening is saved", async () => {
  const answer = await ask("s=shared&click=1");
  assert.deepEqual([answer.status, answer.body], [200, { url: MEET, joined: true }]);
  assert.match(answer.headers["cache-control"], /no-store/);
  assert.deepEqual([writes.length, writes[0][1], writes[0][2], writes[0][5]], [1, 42, 3, "shared"]);
  assert.equal((await ask("s=shared")).body.url, MEET);
  assert.equal((await ask("s=shared&click=1", { "x-test-user": "1", "x-test-role": "admin" })).body.url, MEET);
  assert.equal((await ask("s=shared&click=1", { "x-test-user": "3", "x-test-role": "learner", "x-view-as": "1" })).body.url, MEET);
  assert.equal(writes.length, 1);
});

test("a made-up link leads nowhere, and trouble is reported as trouble", async () => {
  assert.equal((await request(app).get(`/lesson-links/${token.slice(0, -2)}xx?click=1`)).status, 404);
  failing = true;
  assert.equal((await ask("click=1")).status, 500);
  failing = false;
});
