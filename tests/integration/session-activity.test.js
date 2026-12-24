import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router from "../../src/routes/sessions/activity.js";
import { prisma } from "../../src/lib/prisma.js";

test("session activity accepts assigned learners and teachers, and only admins can view it", async () => {
  const original = { user: prisma.user.findUnique, session: prisma.session.findUnique, execute: prisma.$executeRaw, query: prisma.$queryRaw };
  const writes = [];
  prisma.user.findUnique = async ({ where }) => ({ id: where.id, role: where.id === 1 ? "admin" : where.id === 2 ? "teacher" : "learner", isDisabled: false, passwordChangedAt: null });
  prisma.session.findUnique = async ({ select }) => select.participants ? { id: 42, teacherId: 2, userId: 3, participants: [{ userId: 3, status: "booked" }] } : { id: 42 };
  prisma.$executeRaw = async (parts, ...values) => { writes.push({ sql: parts.join("?"), values }); return 1; };
  prisma.$queryRaw = async () => [{ eventId: "event-test-1", userId: 3, action: "join", occurredAt: new Date(), name: "Learner" }];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: Number(req.headers["x-test-user"]) }, ...(req.headers["x-view-as"] ? { asUserId: Number(req.headers["x-view-as"]) } : {}) }; next(); });
  app.use(router);
  const data = { eventId: "event-test-1", action: "join", occurredAt: new Date().toISOString() };
  try {
    assert.equal((await request(app).post("/sessions/42/activity").set("x-test-user", "3").send(data)).statusCode, 200);
    assert.equal((await request(app).post("/sessions/42/activity").set("x-test-user", "2").send({ ...data, eventId: "event-test-2", action: "leave" })).statusCode, 200);
    assert.equal((await request(app).post("/sessions/42/activity").set("x-test-user", "4").send(data)).statusCode, 403);
    assert.equal((await request(app).post("/sessions/42/activity").set("x-test-user", "1").set("x-view-as", "3").send(data)).statusCode, 403);
    assert.equal((await request(app).post("/sessions/42/activity").set("x-test-user", "3").send({ ...data, action: "present" })).statusCode, 400);
    assert.equal(writes.length, 2);
    assert.equal((await request(app).post("/sessions/42/activity").set("x-test-user", "3").send({ ...data, eventId: "app-mjq3k2-ab12cd34" })).statusCode, 200);
    assert.deepEqual(writes.map(({ values }) => values.at(-1)), ["website", "website", "app"]);
    assert.match(writes[0].sql, /ON CONFLICT \("eventId"\) DO NOTHING/);
    assert.equal((await request(app).get("/admin/sessions/42/activity").set("x-test-user", "3")).statusCode, 403);
    const admin = await request(app).get("/admin/sessions/42/activity").set("x-test-user", "1");
    assert.equal(admin.statusCode, 200);
    assert.equal(admin.body.events[0].action, "join");
    assert.match(admin.headers["cache-control"], /no-store/);
  } finally {
    prisma.user.findUnique = original.user;
    prisma.session.findUnique = original.session;
    prisma.$executeRaw = original.execute;
    prisma.$queryRaw = original.query;
  }
});
