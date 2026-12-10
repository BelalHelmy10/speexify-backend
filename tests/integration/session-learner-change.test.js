import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import updateRouter from "../../src/routes/sessions/admin/updateRoutes.js";
import { prisma } from "../../src/lib/prisma.js";

test("changing a one-on-one's learner moves its participant row, so the old learner doesn't stay on it", async () => {
  const restores = [];
  const stub = (model, key, replacement) => {
    const original = model[key];
    model[key] = replacement;
    restores.push(() => { model[key] = original; });
  };
  const calls = [];
  let participants = [{ userId: 10, status: "booked" }];
  const existing = (type) => ({
    id: 50, type, status: "scheduled", startAt: new Date("2027-01-04T10:00:00Z"), endAt: new Date("2027-01-04T10:30:00Z"),
    userId: type === "ONE_ON_ONE" ? 10 : null, teacherId: 7, trainingAdminId: null, title: "Trial Session", joinUrl: null, participants,
  });
  let type = "ONE_ON_ONE";
  stub(prisma.user, "findUnique", async ({ where }) => ({ id: where.id, role: "admin", isDisabled: false }));
  stub(prisma.session, "findUnique", async () => existing(type));
  stub(prisma.session, "update", async ({ data }) => ({ ...existing(type), ...data, participants }));
  stub(prisma.sessionParticipant, "deleteMany", async ({ where }) => {
    calls.push(["delete", where.userId]);
    participants = participants.filter((p) => p.userId !== where.userId);
    return { count: 1 };
  });
  stub(prisma.sessionParticipant, "upsert", async ({ create }) => {
    calls.push(["add", create.userId]);
    participants = [...participants, { userId: create.userId, status: "booked" }];
    return create;
  });
  stub(prisma, "$transaction", async (work) => work(prisma));
  stub(prisma.audit, "create", async () => ({ id: 1 }));

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: 99 } }; next(); });
  app.use(updateRouter);
  try {
    const res = await request(app).patch("/admin/sessions/50").send({ userId: 11 });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(calls, [["delete", 10], ["add", 11]]);
    assert.deepEqual(participants.map((p) => p.userId), [11]);

    // Saving the same learner, or editing a group, leaves participants alone.
    calls.length = 0;
    participants = [{ userId: 10, status: "booked" }];
    assert.equal((await request(app).patch("/admin/sessions/50").send({ userId: 10, title: "Trial" })).statusCode, 200);
    type = "GROUP";
    assert.equal((await request(app).patch("/admin/sessions/50").send({ title: "Group" })).statusCode, 200);
    assert.deepEqual(calls, []);
  } finally {
    for (const restore of restores.reverse()) restore();
  }
});
