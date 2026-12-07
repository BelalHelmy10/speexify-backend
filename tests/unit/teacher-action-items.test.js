import test from "node:test";
import assert from "node:assert/strict";
import { teacherActionItems, FEEDBACK_WINDOW_DAYS } from "../../src/services/teacherActionItems.js";

function fakeDb({ sessions = [], homework = [] } = {}) {
  const calls = [];
  return {
    calls,
    session: {
      count: async (args) => (calls.push(["session.count", args]), sessions.length),
      findMany: async (args) => (calls.push(["session.findMany", args]), sessions),
    },
    homeworkAssignment: {
      count: async (args) => (calls.push(["hw.count", args]), homework.length),
      findMany: async (args) => (calls.push(["hw.findMany", args]), homework),
    },
  };
}

test("action items ask only for this trainer's sessions without written feedback, last 30 days", async () => {
  const now = new Date("2026-12-07T12:00:00Z");
  const db = fakeDb();
  await teacherActionItems(db, 20, now);
  const where = db.calls.find(([name]) => name === "session.findMany")[1].where;
  assert.equal(where.teacherId, 20);
  assert.equal(where.status, "completed");
  assert.deepEqual(where.type, { not: "TRAINING" });
  assert.deepEqual(where.feedback, { is: null });
  assert.equal(where.teacherFeedbackComments, null);
  assert.equal(where.teacherFeedbackFutureSteps, null);
  assert.equal(where.teacherFeedbackMessageToLearner, null);
  assert.equal(now - where.startAt.gte, FEEDBACK_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  // It never looks at the learner's star rating (feedbackScore).
  assert.equal("feedbackScore" in where, false);

  const hwWhere = db.calls.find(([name]) => name === "hw.findMany")[1].where;
  assert.deepEqual(hwWhere, { teacherId: 20, status: "SUBMITTED" });
});

test("action items list learners once and fall back to email for names", async () => {
  const db = fakeDb({
    sessions: [
      {
        id: 5,
        title: "Group",
        type: "GROUP",
        startAt: new Date(),
        user: null,
        participants: [
          { user: { id: 1, name: "Nour", email: "n@x.test" } },
          { user: { id: 2, name: null, email: "ali@x.test" } },
          { user: { id: 1, name: "Nour", email: "n@x.test" } },
        ],
      },
    ],
    homework: [{ id: "hw1", title: "Unit 02", level: "A1", submittedAt: new Date(), learner: { id: 2, name: null, email: "ali@x.test" } }],
  });
  const items = await teacherActionItems(db, 20);
  assert.equal(items.feedbackDue.count, 1);
  assert.deepEqual(items.feedbackDue.items[0].learners, [
    { id: 1, name: "Nour" },
    { id: 2, name: "ali@x.test" },
  ]);
  assert.equal(items.homeworkToReview.count, 1);
  assert.deepEqual(items.homeworkToReview.items[0].learner, { id: 2, name: "ali@x.test" });
});
