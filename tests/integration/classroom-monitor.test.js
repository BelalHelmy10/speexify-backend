import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router from "../../src/routes/admin/classroomMonitorRoutes.js";
import { prisma } from "../../src/lib/prisma.js";

test("only admins can access classroom statuses, and the roster combines current signals", async () => {
  const original = { user: prisma.user.findUnique, sessions: prisma.session.findMany, query: prisma.$queryRaw };
  const now = new Date();
  prisma.user.findUnique = async ({ where }) => ({ id: where.id, role: where.id === 1 ? "admin" : "learner", isDisabled: false, passwordChangedAt: null });
  prisma.session.findMany = async () => [{
    id: 42, title: "Speaking", startAt: now, endAt: null, type: "ONE_ON_ONE", joinUrl: null,
    teacher: { id: 2, name: "Teacher", email: "teacher@example.com", phone: null, role: "teacher" },
    user: { id: 3, name: "Learner", email: "learner@example.com", phone: null, role: "learner" },
    participants: [{ user: { id: 3, name: "Learner", email: "learner@example.com", phone: null, role: "learner" } }],
    classroomLobbyEntries: [{ userId: 3, status: "WAITING", updatedAt: now }],
  }];
  prisma.$queryRaw = async () => [{ sessionId: 42, userId: 2, clientId: "call-12345", state: "joined", issue: null, issueAt: null, updatedAt: now }];
  const app = express();
  app.use((req, _res, next) => { req.session = { user: { id: Number(req.headers["x-test-user"]) } }; next(); });
  app.use(router);
  try {
    assert.equal((await request(app).get("/admin/classroom-monitor").set("x-test-user", "3")).statusCode, 403);
    const response = await request(app).get("/admin/classroom-monitor").set("x-test-user", "1");
    assert.equal(response.statusCode, 200);
    assert.match(response.headers["cache-control"], /no-store/);
    assert.equal(response.body.items[0].participants.length, 2);
    assert.equal(response.body.items[0].participants[0].status, "joined");
    assert.equal(response.body.items[0].participants[1].status, "waiting_requested");
  } finally {
    prisma.user.findUnique = original.user;
    prisma.session.findMany = original.sessions;
    prisma.$queryRaw = original.query;
  }
});
