import test from "node:test";
import assert from "node:assert/strict";
import {
  teacherActionItems,
  homeworkDone,
  hasTeacherFeedback,
  FEEDBACK_WINDOW_DAYS,
} from "../../src/services/teacherActionItems.js";
import { PAY_HOLD_FROM } from "../../src/services/payHold.js";

const NOW = new Date("2026-12-07T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function fakeDb({ sessions = [], trials = [], reports = [], homework = [] } = {}) {
  const calls = [];
  return {
    calls,
    session: {
      findMany: async (args) => (calls.push(["session.findMany", args]), sessions),
    },
    trialBooking: {
      findMany: async (args) => (calls.push(["trial.findMany", args]), trials),
    },
    placementReport: {
      findMany: async (args) => (calls.push(["report.findMany", args]), reports),
    },
    homeworkAssignment: {
      count: async (args) => (calls.push(["hw.count", args]), homework.length),
      findMany: async (args) => (calls.push(["hw.findMany", args]), homework),
    },
  };
}

const omar = { id: 1, name: "Omar", email: "o@x.test" };
const nour = { id: 2, name: null, email: "nour@x.test" };

function session(over = {}) {
  return {
    id: 10,
    title: "1:1",
    type: "ONE_ON_ONE",
    startAt: new Date(NOW - DAY),
    userId: omar.id,
    user: omar,
    participants: [],
    feedback: null,
    teacherFeedbackComments: null,
    teacherFeedbackFutureSteps: null,
    teacherFeedbackMessageToLearner: null,
    homeworkSkippedAt: null,
    homeworkAssignments: [],
    ...over,
  };
}

test("after-class cards ask for this trainer's finished sessions in the last 30 days", async () => {
  const db = fakeDb();
  await teacherActionItems(db, 20, NOW);
  const where = db.calls.find(([name]) => name === "session.findMany")[1].where;
  assert.equal(where.teacherId, 20);
  assert.equal(where.status, "completed");
  assert.deepEqual(where.type, { not: "TRAINING" });
  assert.equal(NOW - where.OR[0].startAt.gte, FEEDBACK_WINDOW_DAYS * DAY);
  // Sessions whose pay is held stay on the stack past 30 days (from the rule's start date).
  assert.deepEqual(where.OR[1], { completedAt: { gte: PAY_HOLD_FROM } });
  // It never looks at the learner's star rating (feedbackScore).
  assert.equal("feedbackScore" in where, false);

  const trialWhere = db.calls.find(([name]) => name === "trial.findMany")[1].where;
  assert.equal(trialWhere.trainerId, 20);

  const hwWhere = db.calls.find(([name]) => name === "hw.findMany")[1].where;
  assert.deepEqual(hwWhere, { teacherId: 20, status: "SUBMITTED" });
});

test("feedback counts as written from the new form or any legacy field", () => {
  assert.equal(hasTeacherFeedback(session()), false);
  assert.equal(hasTeacherFeedback(session({ feedback: { id: 1 } })), true);
  assert.equal(hasTeacherFeedback(session({ teacherFeedbackComments: "Good" })), true);
  assert.equal(hasTeacherFeedback(session({ teacherFeedbackMessageToLearner: "" })), true);
});

test("homework is done when every learner who attended has some, or it was skipped", () => {
  const group = session({
    type: "GROUP",
    userId: null,
    user: null,
    participants: [
      { userId: 1, status: "booked", user: omar },
      { userId: 2, status: "no_show", user: nour },
    ],
  });
  assert.equal(homeworkDone(group), false);
  // Nour missed the class, so only Omar needs homework.
  assert.equal(homeworkDone({ ...group, homeworkAssignments: [{ learnerId: 1 }] }), true);
  assert.equal(homeworkDone({ ...group, homeworkSkippedAt: NOW }), true);
});

test("a session drops off once feedback and homework are both done; partial ones show their steps", async () => {
  const db = fakeDb({
    sessions: [
      session({ id: 1, teacherFeedbackComments: "ok", homeworkAssignments: [{ learnerId: 1 }] }),
      session({ id: 2, feedback: { id: 9 } }),
      session({
        id: 3,
        type: "GROUP",
        userId: null,
        user: null,
        participants: [
          { userId: 1, status: "booked", user: omar },
          { userId: 2, status: "booked", user: nour },
          { userId: 1, status: "booked", user: omar },
        ],
      }),
    ],
  });
  const { afterClass } = await teacherActionItems(db, 20, NOW);
  assert.deepEqual(afterClass.items.map((c) => c.id), [2, 3]);
  assert.deepEqual(afterClass.items[0].steps, { feedback: true, homework: false });
  assert.deepEqual(afterClass.items[1].learners, [
    { id: 1, name: "Omar" },
    { id: 2, name: "nour@x.test" },
  ]);
  assert.equal(afterClass.count, 2);
});

test("a trial needs this trainer's report published after the trial; only linked trials are asked for", async () => {
  const trialAt = new Date(NOW - 2 * DAY);
  const db = fakeDb({
    trials: [
      { id: "t-done", name: "Salma", learnerId: 5, learner: { id: 5, name: "Salma Y" }, slot: { startAt: trialAt } },
      { id: "t-old", name: "Mona", learnerId: 6, learner: { id: 6, name: "Mona" }, slot: { startAt: trialAt } },
    ],
    reports: [
      { learnerId: 5, authorId: 20, publishedAt: new Date(NOW - DAY) },
      // Published before the trial and not edited since: an older report doesn't count.
      { learnerId: 6, authorId: 20, publishedAt: new Date(NOW - 10 * DAY), updatedAt: new Date(NOW - 10 * DAY) },
    ],
  });
  const { afterClass } = await teacherActionItems(db, 20, NOW);
  // Trials not yet linked to an account go to the admin, not the trainer.
  const trialWhere = db.calls.find(([name]) => name === "trial.findMany")[1].where;
  assert.deepEqual(trialWhere.learnerId, { not: null });
  const reportWhere = db.calls.find(([name]) => name === "report.findMany")[1].where;
  assert.deepEqual(reportWhere, {
    learnerId: { in: [5, 6] },
    status: "published",
    OR: [{ authorId: { in: [20] } }, { author: { role: "admin" } }],
  });

  assert.deepEqual(
    afterClass.items.map((c) => [c.id, c.title, c.steps.report]),
    [["t-old", "Mona", false]]
  );
  assert.equal(afterClass.count, 1);
});

test("cards come newest first and homework to review keeps learner names", async () => {
  const db = fakeDb({
    sessions: [session({ id: 1, startAt: new Date(NOW - 3 * DAY) })],
    trials: [{ id: "t", name: "Hany", learnerId: 8, learner: { id: 8, name: "Hany" }, slot: { startAt: new Date(NOW - DAY) } }],
    homework: [{ id: "hw1", title: "Unit 02", level: "A1", submittedAt: NOW, learner: nour }],
  });
  const items = await teacherActionItems(db, 20, NOW);
  assert.deepEqual(items.afterClass.items.map((c) => c.id), ["t", 1]);
  assert.equal(items.homeworkToReview.count, 1);
  assert.deepEqual(items.homeworkToReview.items[0].learner, { id: 2, name: "nour@x.test" });
});

test("a session where every learner was absent leaves the stack; a partly absent group lists who was absent", async () => {
  const db = fakeDb({
    sessions: [
      session({ id: 1, participants: [{ userId: 1, status: "no_show", user: omar }] }),
      session({
        id: 2,
        type: "GROUP",
        userId: null,
        user: null,
        participants: [
          { userId: 1, status: "no_show", user: omar },
          { userId: 2, status: "attended", user: nour },
        ],
      }),
    ],
  });
  const { afterClass } = await teacherActionItems(db, 20, NOW);
  assert.deepEqual(afterClass.items.map((c) => c.id), [2]);
  assert.deepEqual(afterClass.items[0].learners, [{ id: 2, name: "nour@x.test" }]);
  assert.deepEqual(afterClass.items[0].absent, [{ id: 1, name: "Omar" }]);
});

test("a trial session asks for feedback, homework and the level report, and clears once all three are done", async () => {
  const startAt = new Date(NOW - DAY);
  const trialSession = (over) => session({ isTrial: true, teacherId: 20, startAt, title: "Trial Session", ...over });
  const db = fakeDb({
    sessions: [
      trialSession({ id: 1, feedback: { id: 1 }, homeworkAssignments: [{ learnerId: 1 }] }),
      trialSession({ id: 2, userId: nour.id, user: nour, feedback: { id: 2 }, homeworkAssignments: [{ learnerId: 2 }] }),
      session({ id: 3 }),
    ],
    // Nour's report is published after the trial; Omar has none yet.
    reports: [{ learnerId: 2, authorId: 20, publishedAt: new Date(NOW - DAY / 2) }],
  });
  const { afterClass } = await teacherActionItems(db, 20, NOW);
  assert.deepEqual(afterClass.items.map((c) => c.id), [1, 3]);
  const [trialCard, plain] = afterClass.items;
  assert.equal(trialCard.isTrial, true);
  assert.deepEqual(trialCard.steps, { feedback: true, homework: true, report: false });
  assert.equal(trialCard.payHeld, false, "pay hold starts on 9 December; these sessions have no completedAt");
  assert.equal(plain.isTrial, false);
  assert.deepEqual(plain.steps, { feedback: false, homework: false });
});
