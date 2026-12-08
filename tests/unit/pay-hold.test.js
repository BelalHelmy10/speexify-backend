import test from "node:test";
import assert from "node:assert/strict";
import { PAY_HOLD_FROM, heldEarnings, heldTotals, holdMissing } from "../../src/services/payHold.js";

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
