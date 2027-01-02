import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router from "../../src/routes/sessions/learner.js";
import { prisma } from "../../src/lib/prisma.js";

// The learner's Feedback space marks what they haven't opened yet, so the
// list says when each one was read.
test("the feedback list says when the learner read each one", async (t) => {
  const readAt = new Date("2027-01-01T10:00:00Z");
  const sessions = [2, 1].map((id) => ({
    id, title: `Session ${id}`, startAt: new Date(), endAt: new Date(), type: "ONE_ON_ONE", status: "completed",
    teacher: { id: 20, name: "Sara" }, feedback: { id: `f${id}`, messageToLearner: "Good work", commentsOnSession: "", futureSteps: "" },
  }));
  const originals = {
    user: prisma.user.findUnique, sessions: prisma.session.findMany, count: prisma.session.count, progress: prisma.lessonProgress.findMany,
  };
  t.after(() => {
    prisma.user.findUnique = originals.user;
    prisma.session.findMany = originals.sessions;
    prisma.session.count = originals.count;
    prisma.lessonProgress.findMany = originals.progress;
  });
  let asked;
  prisma.user.findUnique = async () => ({ id: 10, role: "learner", isDisabled: false, passwordChangedAt: null });
  prisma.session.findMany = async () => sessions;
  prisma.session.count = async () => 2;
  prisma.lessonProgress.findMany = async ({ where }) => {
    asked = where;
    return [{ sessionId: 1, reviewedAt: readAt }];
  };

  const app = express();
  app.use((req, _res, next) => {
    req.session = { user: { id: 10, role: "learner" }, cookie: {} };
    req.user = { id: 10, role: "learner" };
    req.viewUserId = 10;
    next();
  });
  app.use(router);

  const { body } = await request(app).get("/me/feedback").expect(200);
  assert.deepEqual(body.feedbacks.map((f) => [f.id, f.reviewedAt]), [[2, null], [1, readAt.toISOString()]]);
  assert.deepEqual(asked, { learnerId: 10, sessionId: { in: [2, 1] } });
});
