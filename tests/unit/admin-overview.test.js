import test from "node:test";
import assert from "node:assert/strict";
import { adminOverview } from "../../src/services/adminOverview.js";

const NOW = new Date("2026-12-07T12:00:00Z");

function fakeDb(counts = {}) {
  const calls = [];
  const model = (name) => ({
    count: async ({ where }) => {
      calls.push([name, where]);
      return counts[name]?.shift?.() ?? 0;
    },
  });
  return {
    calls,
    session: model("session"),
    assessmentSubmission: model("assessmentSubmission"),
    supportTicket: model("supportTicket"),
    freeSessionRequest: model("freeSessionRequest"),
    order: model("order"),
    trialBooking: model("trialBooking"),
    sessionParticipant: model("sessionParticipant"),
    // Course payments read whole packages, not counts; none tracked here.
    packageBilling: { findMany: async () => [] },
  };
}

test("overview returns each queue's count in its own place", async () => {
  const db = fakeDb({
    session: [4, 1, 9, 6],
    assessmentSubmission: [3],
    supportTicket: [5, 2, 1],
    freeSessionRequest: [7],
    order: [2],
    trialBooking: [3],
    sessionParticipant: [2],
  });
  const o = await adminOverview(db, NOW);
  assert.deepEqual(o.sessions, { needsTeacher: 4, needsTeacherSoon: 1, missingFeedback: 9, next24h: 6 });
  assert.deepEqual(o.assessments, { toReview: 3 });
  assert.deepEqual(o.support, { active: 5, overdue: 2, unassigned: 1 });
  assert.deepEqual(o.freeSessions, { new: 7 });
  assert.deepEqual(o.payments, { stuck: 2 });
  assert.deepEqual(o.trials, { toLink: 3 });
  assert.deepEqual(o.absences, { toReview: 2 });
  assert.deepEqual(o.coursePayments, { overdue: 0, dueSoon: 0 });
});

test("overview counts use the same rules as the lists they link to", async () => {
  const db = fakeDb();
  await adminOverview(db, NOW);
  const sessions = db.calls.filter(([name]) => name === "session").map(([, where]) => where);

  const [needsTeacher, , missingFeedback] = sessions;
  assert.equal(needsTeacher.teacherId, null);
  assert.equal(needsTeacher.status, "scheduled");
  assert.deepEqual(needsTeacher.type, { not: "TRAINING" });
  assert.ok(needsTeacher.startAt.gt.getTime() === NOW.getTime());

  // Trainer feedback, never the learner's star rating.
  assert.equal(missingFeedback.status, "completed");
  assert.equal("feedbackScore" in missingFeedback, false);
  assert.deepEqual(missingFeedback.feedback, { is: null });
  // A session where every learner was absent needs no feedback.
  assert.deepEqual(missingFeedback.NOT, {
    participants: { some: {}, every: { status: { in: ["canceled", "no_show", "excused"] } } },
  });

  // Absences a trainer marked that no admin has reviewed yet.
  const absences = db.calls.find(([name]) => name === "sessionParticipant")[1];
  assert.deepEqual(absences.status, { in: ["no_show", "excused"] });
  assert.deepEqual(absences.absenceMarkedAt, { not: null });
  assert.equal(absences.absenceReviewedAt, null);

  const order = db.calls.find(([name]) => name === "order")[1];
  assert.equal(order.status, "pending");
  assert.equal(NOW - order.updatedAt.lte, 15 * 60 * 1000);

  const freeRequests = db.calls.find(([name]) => name === "freeSessionRequest")[1];
  assert.deepEqual(freeRequests, { status: "NEW" });

  // Trials given in the last 30 days that aren't on a learner account yet.
  const trials = db.calls.find(([name]) => name === "trialBooking")[1];
  assert.deepEqual(trials.AND[0], { learnerId: null });
  assert.equal(NOW - trials.AND[2].slot.startAt.gte, 30 * 24 * 60 * 60 * 1000);
  assert.equal(trials.AND[2].slot.startAt.lte, NOW);
});
