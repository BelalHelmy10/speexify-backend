import test from "node:test";
import assert from "node:assert/strict";
import { awakeHours, nudgeBookNext, nudgeHomeworkDue, nudgeOneSessionLeft } from "../../src/services/learnerNudges.js";

// 13:00 in Cairo (UTC+2).
const now = new Date("2026-12-16T11:00:00Z");
const pack = (overrides) => ({ id: 1, userId: 10, sessionsTotal: 8, sessionsUsed: 5, minutesPerSession: 50, partialMinutesUsed: 0, expiresAt: null, updatedAt: now, ...overrides });

function fakeDb({ sessions = [], upcoming = [], learners = [{ id: 10, timezone: "Africa/Cairo" }], packs = [pack()], homework = [], sent = [] } = {}) {
  return {
    session: { findMany: async ({ where }) => (where.status === "scheduled" ? upcoming : sessions) },
    user: { findMany: async () => learners },
    userPackage: { findMany: async () => packs },
    homeworkAssignment: { findMany: async () => homework },
    notification: { findMany: async () => sent.map((deliveryKey) => ({ deliveryKey })) },
  };
}

function recorder() {
  const notices = [];
  return { notices, notify: async (notice) => { notices.push(notice); return notice; } };
}

test("nudges wait for daytime where the learner is", () => {
  assert.equal(awakeHours(now, "Africa/Cairo"), true);
  assert.equal(awakeHours(new Date("2026-12-16T21:30:00Z"), "Africa/Cairo"), false);
  assert.equal(awakeHours(new Date("2026-12-16T05:00:00Z"), "Africa/Cairo"), false);
  assert.equal(awakeHours(now, "Not/AZone"), true, "unknown zones count as Cairo");
});

test("book your next session: after a session attended, nothing booked, sessions left", async () => {
  const sessions = [{ id: 5, userId: 10, participants: [{ userId: 10, status: "attended" }, { userId: 11, status: "no_show" }] }];
  let { notices, notify } = recorder();
  assert.equal(await nudgeBookNext({ db: fakeDb({ sessions }), now, notify }), 1);
  assert.equal(notices[0].type, "book_next");
  assert.equal(notices[0].deliveryKey, "book-next:5:10");
  assert.match(notices[0].body, /فاضل في باقتك ٣ جلسات/);

  for (const db of [
    fakeDb({ sessions, upcoming: [{ userId: null, participants: [{ userId: 10, status: "booked" }] }] }),
    fakeDb({ sessions, packs: [pack({ sessionsUsed: 8 })] }),
    fakeDb({ sessions, sent: ["book-next:5:10"] }),
    fakeDb({ sessions, learners: [] }),
  ]) {
    ({ notices, notify } = recorder());
    assert.equal(await nudgeBookNext({ db, now, notify }), 0);
  }
});

test("homework due tomorrow, once per due date", async () => {
  const dueAt = new Date(now.getTime() + 20 * 3600_000);
  const homework = [{ id: "hw1", learnerId: 10, sessionId: 5, dueAt, learner: { role: "learner", isDisabled: false, timezone: "Africa/Cairo" } }];
  const { notices, notify } = recorder();
  assert.equal(await nudgeHomeworkDue({ db: fakeDb({ homework }), now, notify }), 1);
  assert.equal(notices[0].title, "واجبك مطلوب بكرة | Homework due tomorrow");
  assert.equal(notices[0].deliveryKey, `homework-due:hw1:${dueAt.toISOString()}`);
  assert.equal(await nudgeHomeworkDue({ db: fakeDb({ homework, sent: [notices[0].deliveryKey] }), now, notify }), 0);
});

test("one session left across all their plans", async () => {
  const { notices, notify } = recorder();
  assert.equal(await nudgeOneSessionLeft({ db: fakeDb({ packs: [pack({ sessionsUsed: 7 })] }), now, notify }), 1);
  assert.equal(notices[0].deliveryKey, "plan-one-left:1");
  assert.equal(notices[0].type, "plan_one_left");
  // A second plan with sessions in it: not "one left".
  assert.equal(await nudgeOneSessionLeft({ db: fakeDb({ packs: [pack({ sessionsUsed: 7 }), pack({ id: 2, sessionsUsed: 0 })] }), now, notify }), 0);
});
