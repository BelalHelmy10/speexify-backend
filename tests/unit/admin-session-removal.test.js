import test from "node:test";
import assert from "node:assert/strict";
import { deleteSessionForAdmin } from "../../src/services/adminSessionRemoval.js";

function fakeDb({ earning = null } = {}) {
  const calls = [];
  const db = {
    calls,
    $transaction: async (work) => work(db),
    trialBooking: { findUnique: async () => null },
    teacherEarning: {
      findFirst: async ({ where }) => (earning && earning.status !== "PENDING" && where.status ? { id: 1 } : null),
      deleteMany: async ({ where }) => (calls.push(["earning.deleteMany", where]), { count: earning ? 1 : 0 }),
    },
    teacherEarningSnapshotJob: { deleteMany: async ({ where }) => (calls.push(["job.deleteMany", where]), { count: 1 }) },
    sessionFeedback: { deleteMany: async ({ where }) => (calls.push(["feedback.deleteMany", where]), { count: 1 }) },
    session: {
      delete: async ({ where }) => (calls.push(["session.delete", where]), { id: where.id }),
      update: async ({ where, data }) => (calls.push(["session.update", where, data]), { id: where.id }),
    },
  };
  return db;
}

test("deleting a session clears what would block it: feedback, unpaid pay and its payroll job", async () => {
  const db = fakeDb({ earning: { status: "PENDING" } });
  assert.deepEqual(await deleteSessionForAdmin(5, db), { deleted: true });
  assert.deepEqual(db.calls.map(([name]) => name), [
    "job.deleteMany",
    "earning.deleteMany",
    "feedback.deleteMany",
    "session.delete",
  ]);
  assert.deepEqual(db.calls[1][1], { sessionId: 5, status: "PENDING" }, "only unpaid pay is removed");
});

test("a session the trainer was already paid for is canceled instead, keeping the payout record", async () => {
  const db = fakeDb({ earning: { status: "PAID" } });
  assert.deepEqual(await deleteSessionForAdmin(5, db), { deleted: false, canceledInstead: true });
  assert.deepEqual(db.calls, [["session.update", { id: 5 }, { status: "canceled" }]]);
});
