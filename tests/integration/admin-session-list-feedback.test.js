import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router from "../../src/routes/sessions/admin/listRoutes.js";
import { prisma } from "../../src/lib/prisma.js";

test("admin 'needs feedback' filter looks at the trainer's written feedback, not the learner's rating", async () => {
  const originals = {
    userFindUnique: prisma.user.findUnique,
    sessionFindMany: prisma.session.findMany,
    sessionCount: prisma.session.count,
  };
  const wheres = [];
  prisma.user.findUnique = async ({ where }) => ({ id: where.id, role: "admin", email: "a@example.test", isDisabled: false, passwordChangedAt: null });
  prisma.session.findMany = async ({ where }) => (wheres.push(where), []);
  prisma.session.count = async () => 0;
  try {
    const app = express();
    app.use((req, _res, next) => { req.session = { user: { id: 99 } }; next(); });
    app.use(router);
    const res = await request(app).get("/admin/sessions?needsFeedback=1");
    assert.equal(res.statusCode, 200);
    const where = wheres[0];
    assert.equal(where.status, "completed");
    assert.deepEqual(where.type, { not: "TRAINING" });
    assert.equal("feedbackScore" in where, false);
    assert.deepEqual(where.feedback, { is: null });
    assert.equal(where.teacherFeedbackComments, null);
    assert.equal(where.teacherFeedbackFutureSteps, null);
    assert.equal(where.teacherFeedbackMessageToLearner, null);
  } finally {
    Object.assign(prisma.user, { findUnique: originals.userFindUnique });
    prisma.session.findMany = originals.sessionFindMany;
    prisma.session.count = originals.sessionCount;
  }
});
