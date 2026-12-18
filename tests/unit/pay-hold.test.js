import test from "node:test";
import assert from "node:assert/strict";
import { PAY_HOLD_FROM, heldEarnings, heldTotals, holdMissing, markLevelReports, learnerNoShow, noShowAmount } from "../../src/services/payHold.js";

const after = new Date(PAY_HOLD_FROM.getTime() + 60 * 60 * 1000);
const before = new Date(PAY_HOLD_FROM.getTime() - 60 * 60 * 1000);

function session(over = {}) {
  return {
    completedAt: after,
    userId: 1,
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

test("pay is held until feedback and homework are both done", () => {
  assert.deepEqual(holdMissing(session()), ["feedback", "homework"]);
  assert.deepEqual(holdMissing(session({ feedback: { id: 1 } })), ["homework"]);
  assert.deepEqual(holdMissing(session({ homeworkAssignments: [{ learnerId: 1 }] })), ["feedback"]);
  assert.deepEqual(holdMissing(session({ teacherFeedbackComments: "ok", homeworkSkippedAt: after })), []);
});

test("nothing is held when every learner was absent; one absent learner needs no homework", () => {
  const absent = { participants: [{ userId: 1, status: "no_show" }] };
  assert.deepEqual(holdMissing(session(absent)), []);
  assert.deepEqual(holdMissing(session({ participants: [{ userId: 1, status: "excused" }] })), []);
  const group = session({
    userId: null,
    participants: [
      { userId: 1, status: "no_show" },
      { userId: 2, status: "attended" },
    ],
  });
  assert.deepEqual(holdMissing(group), ["feedback", "homework"]);
  assert.deepEqual(holdMissing({ ...group, feedback: { id: 1 }, homeworkAssignments: [{ learnerId: 2 }] }), []);
});

test("sessions completed before the rule started are never held", () => {
  assert.deepEqual(holdMissing(session({ completedAt: before })), []);
  assert.deepEqual(holdMissing(session({ completedAt: null })), []);
});

test("paid or released earnings are never held", () => {
  assert.deepEqual(holdMissing(session(), { status: "PAID", holdReleasedAt: null }), []);
  assert.deepEqual(holdMissing(session(), { status: "PENDING", holdReleasedAt: after }), []);
  assert.deepEqual(holdMissing(session(), { status: "PENDING", holdReleasedAt: null }), ["feedback", "homework"]);
});

test("heldEarnings looks only at unpaid, unreleased earnings under the rule", async () => {
  let query;
  const db = {
    teacherEarning: {
      findMany: async (args) => {
        query = args;
        return [
          { id: 1, amountMinor: 30000, status: "PENDING", holdReleasedAt: null, session: session() },
          { id: 2, amountMinor: 45000, status: "PENDING", holdReleasedAt: null, session: session({ feedback: { id: 3 }, homeworkSkippedAt: after }) },
          { id: 3, amountMinor: 20000, status: "PENDING", holdReleasedAt: null, session: session({ feedback: { id: 4 } }) },
        ];
      },
    },
  };
  const held = await heldEarnings(db, { teacherId: 7 });
  assert.equal(query.where.teacherId, 7);
  assert.equal(query.where.status, "PENDING");
  assert.equal(query.where.holdReleasedAt, null);
  assert.deepEqual(query.where.session, { completedAt: { gte: PAY_HOLD_FROM } });
  assert.deepEqual([...held.keys()], [1, 3]);
  assert.deepEqual(held.get(3).missing, ["homework"]);
  assert.deepEqual(heldTotals(held), { heldMinor: 50000, heldCount: 2 });
});

// A trial session started an hour before it was completed, taught by trainer 20.
function trial(over = {}) {
  return session({ isTrial: true, teacherId: 20, startAt: new Date(after.getTime() - 30 * 60 * 1000), ...over });
}
const done = { feedback: { id: 1 }, homeworkAssignments: [{ learnerId: 1 }] };

test("a trial session's pay also waits for the level report", () => {
  assert.deepEqual(holdMissing(trial()), ["feedback", "homework", "report"]);
  assert.deepEqual(holdMissing(trial(done)), ["report"]);
  assert.deepEqual(holdMissing(trial({ ...done, levelReportDone: true })), []);
  // Nobody came: nothing is owed, the report included.
  assert.deepEqual(holdMissing(trial({ participants: [{ userId: 1, status: "no_show" }] })), []);
  // Ordinary sessions never ask for a report.
  assert.deepEqual(holdMissing(session(done)), []);
});

test("a level report counts when the trainer or an admin wrote it, published or edited on or after the trial", async () => {
  const start = new Date(after.getTime() - 30 * 60 * 1000);
  const older = new Date(start.getTime() - 24 * 60 * 60 * 1000);
  let where;
  const db = (reports) => ({
    placementReport: { findMany: async (args) => ((where = args.where), reports) },
  });
  const check = async (reports) => {
    const s = trial(done);
    await markLevelReports(db(reports), [s, session()]);
    return s.levelReportDone;
  };
  assert.equal(await check([{ learnerId: 1, authorId: 20, publishedAt: after }]), true);
  assert.deepEqual(where, {
    learnerId: { in: [1] },
    status: "published",
    OR: [{ authorId: { in: [20] } }, { author: { role: "admin" } }],
  });
  assert.equal(await check([{ learnerId: 1, authorId: 20, publishedAt: start }]), true);
  // Written by an admin on the trainer's behalf.
  assert.equal(await check([{ learnerId: 1, authorId: 1000, author: { role: "admin" }, publishedAt: after }]), true);
  // An older report the trainer edited after the trial (its publish date stays the first one).
  assert.equal(await check([{ learnerId: 1, authorId: 20, publishedAt: older, updatedAt: after }]), true);
  // An older report left as it was, another coach's report, or a hidden one doesn't count.
  assert.equal(await check([{ learnerId: 1, authorId: 20, publishedAt: older, updatedAt: older }]), false);
  assert.equal(await check([{ learnerId: 1, authorId: 99, author: { role: "teacher" }, publishedAt: after }]), false);
  assert.equal(await check([{ learnerId: 1, authorId: 20, status: "draft", publishedAt: after }]), false);
  assert.equal(await check([]), false);

  // No trial sessions: no query at all.
  let asked = false;
  await markLevelReports({ placementReport: { findMany: async () => ((asked = true), []) } }, [session()]);
  assert.equal(asked, false);
});

test("a one-on-one trial counts only its learner, not one left over from changing the learner", async () => {
  const s = trial({
    ...done,
    type: "ONE_ON_ONE",
    userId: 1,
    participants: [{ userId: 1, status: "booked" }, { userId: 7, status: "booked" }],
  });
  const db = { placementReport: { findMany: async () => [{ learnerId: 1, authorId: 20, publishedAt: after }] } };
  await markLevelReports(db, [s]);
  assert.equal(s.levelReportDone, true);
  assert.deepEqual(s.reportMissingFor, []);
  // A group keeps every participant.
  const group = trial({ ...done, type: "GROUP", userId: null, participants: [{ userId: 1, status: "booked" }, { userId: 7, status: "booked" }] });
  await markLevelReports(db, [group]);
  assert.deepEqual(group.reportMissingFor, [7]);
});

test("heldEarnings holds a trial until its report is published", async () => {
  const db = {
    teacherEarning: {
      findMany: async () => [
        { id: 1, amountMinor: 15000, status: "PENDING", holdReleasedAt: null, session: trial(done) },
        { id: 2, amountMinor: 15000, status: "PENDING", holdReleasedAt: null, session: trial({ ...done, userId: 2, homeworkAssignments: [{ learnerId: 2 }] }) },
      ],
    },
    placementReport: { findMany: async () => [{ learnerId: 2, authorId: 20, publishedAt: after }] },
  };
  const held = await heldEarnings(db, { teacherId: 20 });
  assert.deepEqual([...held.keys()], [1]);
  assert.deepEqual(held.get(1).missing, ["report"]);
});

test("a session nobody came to is a no-show, paid half, trial or not", () => {
  const absent = [{ userId: 1, status: "no_show" }];
  assert.equal(learnerNoShow(session({ isTrial: true, participants: absent })), true);
  assert.equal(learnerNoShow(session({ isTrial: false, participants: absent })), true, "regular sessions are halved too");
  assert.equal(learnerNoShow(session({ isTrial: false, participants: [{ userId: 1, status: "excused" }] })), true);
  assert.equal(learnerNoShow(session({ isTrial: false, participants: [{ userId: 1, status: "attended" }] })), false);
  assert.equal(learnerNoShow(session({ isTrial: true, userId: null, participants: [] })), false, "no learner booked");
  // A group is halved only when every learner was absent.
  const group = (participants) => session({ type: "GROUP", userId: null, participants });
  assert.equal(learnerNoShow(group([{ userId: 1, status: "no_show" }, { userId: 2, status: "excused" }])), true);
  assert.equal(learnerNoShow(group([{ userId: 1, status: "no_show" }, { userId: 2, status: "attended" }])), false);
  assert.equal(noShowAmount(12000), 6000);
  assert.equal(noShowAmount(9001), 4501);
  // Nothing is held for a no-show: no feedback, homework or report is due.
  assert.deepEqual(holdMissing(session({ isTrial: true, participants: absent })), []);
  assert.deepEqual(holdMissing(session({ isTrial: false, participants: absent })), []);
});
