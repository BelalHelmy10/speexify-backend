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

// ---- Tips and offers (step 5) ----
import { nudgeComeBack } from "../../src/services/learnerNudges.js";

const DAY = 24 * 3600_000;
function comeBackDb({ learners = [{ id: 10, timezone: "Africa/Cairo" }], sessions = [], packs = [], plansEver = [], recent = [], sent = [] } = {}) {
  return {
    user: { findMany: async ({ where }) => (where.notificationPreferences ? learners : learners) },
    session: { findMany: async () => sessions },
    userPackage: { findMany: async ({ where }) => (where.status === "active" ? packs : plansEver) },
    notification: { findMany: async ({ where }) => (where.type ? recent : sent.map((deliveryKey) => ({ deliveryKey }))) },
  };
}
const past = (id, daysAgo, extra = {}) => ({ id, userId: 10, isTrial: false, status: "completed", startAt: new Date(now.getTime() - daysAgo * DAY - 3600_000), endAt: new Date(now.getTime() - daysAgo * DAY), participants: [{ userId: 10, status: "attended" }], ...extra });

test("tips and offers go only to learners who said yes", async () => {
  let where;
  const db = comeBackDb();
  db.user.findMany = async (args) => { where = args.where; return []; };
  assert.equal(await nudgeComeBack({ db, now, notify: async () => {} }), 0);
  assert.deepEqual(where.notificationPreferences, { path: ["tipsAndOffers"], equals: true });
  const { notificationLanguage, shouldDeliverInAppNotification, DEFAULT_NOTIFICATION_PREFERENCES } = await import("../../src/lib/notificationPreferences.js");
  assert.equal(DEFAULT_NOTIFICATION_PREFERENCES.tipsAndOffers, false);
  assert.equal(typeof notificationLanguage, "function");
  assert.equal(typeof shouldDeliverInAppNotification, "function");
});

test("after the free session: 2 days later, no plan bought, once", async () => {
  const { notices, notify } = recorder();
  const sessions = [past(30, 2.5, { isTrial: true })];
  assert.equal(await nudgeComeBack({ db: comeBackDb({ sessions }), now, notify }), 1);
  assert.equal(notices[0].type, "trial_followup");
  assert.equal(notices[0].deliveryKey, "comeback-trial:30:10");
  for (const db of [
    comeBackDb({ sessions, plansEver: [{ userId: 10, createdAt: now }] }),
    comeBackDb({ sessions: [past(30, 1, { isTrial: true })] }),
    comeBackDb({ sessions: [past(30, 2.5, { isTrial: true, participants: [{ userId: 10, status: "no_show" }] })] }),
    comeBackDb({ sessions, recent: [{ userId: 10 }] }),
    comeBackDb({ sessions, sent: ["comeback-trial:30:10"] }),
  ]) assert.equal(await nudgeComeBack({ db, now, notify }), 0);
});

test("sessions waiting after 10 quiet days; ready again monthly up to 3 months", async () => {
  const pack = { id: 1, userId: 10, sessionsTotal: 8, sessionsUsed: 5, minutesPerSession: 50, partialMinutesUsed: 0, expiresAt: null, updatedAt: now };
  let { notices, notify } = recorder();
  assert.equal(await nudgeComeBack({ db: comeBackDb({ sessions: [past(31, 11)], packs: [pack], plansEver: [{ userId: 10, createdAt: new Date(now - 40 * DAY) }] }), now, notify }), 1);
  assert.equal(notices[0].type, "sessions_waiting");
  assert.equal(notices[0].title, "لسه في باقتك ٣ جلسات | You still have 3 sessions");
  assert.equal(notices[0].deliveryKey, "comeback-credits:10:31");
  // A booked session, or a plan ending this week: no.
  ({ notices, notify } = recorder());
  assert.equal(await nudgeComeBack({ db: comeBackDb({ sessions: [past(32, -2), past(31, 11)], packs: [pack] }), now, notify }), 0);
  assert.equal(await nudgeComeBack({ db: comeBackDb({ sessions: [past(31, 11)], packs: [{ ...pack, expiresAt: new Date(now.getTime() + 3 * DAY) }] }), now, notify }), 0);

  ({ notices, notify } = recorder());
  assert.equal(await nudgeComeBack({ db: comeBackDb({ sessions: [past(33, 61)] }), now, notify }), 1);
  assert.equal(notices[0].type, "ready_again");
  assert.equal(notices[0].deliveryKey, "comeback-lapsed:10:33:2");
  assert.equal(await nudgeComeBack({ db: comeBackDb({ sessions: [past(33, 20)] }), now, notify }), 0, "not before a month");
});

test("tips and offers wait for midday to evening", async () => {
  const { notify } = recorder();
  const evening = new Date("2026-12-16T19:30:00Z"); // 21:30 in Cairo
  assert.equal(await nudgeComeBack({ db: comeBackDb({ sessions: [past(33, 61)] }), now: evening, notify }), 0);
});

// ---- Free session waiting (tips and offers) ----
import { nudgeFreeSessionWaiting } from "../../src/services/learnerNudges.js";
import { freeSessionOpen } from "../../src/services/freeSessionOpen.js";

function freeDb({ learners = [{ id: 10, timezone: "Africa/Cairo", phone: "+201001234567", createdAt: new Date(now.getTime() - 2 * 3600_000) }], trials = [], sessions = [], plans = [], recent = [], sent = [], minutes = 30 } = {}) {
  const calls = {};
  return {
    calls,
    user: { findMany: async (args) => { calls.user = args; return learners; } },
    trialBooking: { findMany: async (args) => { calls.trials = args; return trials; } },
    session: { findMany: async () => sessions },
    userPackage: { findMany: async () => plans },
    notification: { findMany: async ({ where }) => (where.type ? recent : sent.map((deliveryKey) => ({ deliveryKey }))) },
    trialBookingSettings: { findUnique: async () => ({ durationMin: minutes }) },
  };
}

test("free session waiting: only learners who said yes, an hour to a week after sign-up", async () => {
  const { notices, notify } = recorder();
  const db = freeDb();
  assert.equal(await nudgeFreeSessionWaiting({ db, now, notify }), 1);
  assert.deepEqual(db.calls.user.where.notificationPreferences, { path: ["tipsAndOffers"], equals: true });
  assert.equal(+db.calls.user.where.createdAt.lte, now.getTime() - 3600_000);
  assert.equal(+db.calls.user.where.createdAt.gte, now.getTime() - 7 * DAY);
  assert.equal(notices[0].type, "free_session_waiting");
  assert.equal(notices[0].deliveryKey, "free-session-waiting:10:1");
  assert.equal(notices[0].title, "جلستك المجانية مستنياك | Your free session is waiting");
  assert.match(notices[0].body, /^٣٠ دقيقة مع مدرّب/);
  assert.match(notices[0].body, /\n30 minutes with a coach/);
});

test("free session waiting: once more 3 days after sign-up, with the real session length", async () => {
  const { notices, notify } = recorder();
  const learners = [{ id: 10, timezone: "Africa/Cairo", phone: null, createdAt: new Date(now.getTime() - 4 * DAY) }];
  assert.equal(await nudgeFreeSessionWaiting({ db: freeDb({ learners, minutes: 45 }), now, notify }), 1);
  assert.equal(notices[0].deliveryKey, "free-session-waiting:10:2");
  assert.equal(notices[0].title, "جلستك المجانية لسه مستنياك | Your free session is still waiting");
  assert.match(notices[0].body, /٤٥ دقيقة/);
  assert.match(notices[0].body, /In 45 minutes/);
});

test("free session waiting stops once they book anything, and keeps tips 3 days apart", async () => {
  const { notify } = recorder();
  for (const db of [
    freeDb({ trials: [{ learnerId: 10, phone: "+201000000000" }] }),
    freeDb({ trials: [{ learnerId: null, phone: "+201001234567" }] }),
    freeDb({ sessions: [{ userId: null, participants: [{ userId: 10 }] }] }),
    freeDb({ sessions: [{ userId: 10, participants: [] }] }),
    freeDb({ plans: [{ userId: 10 }] }),
    freeDb({ recent: [{ userId: 10 }] }),
    freeDb({ sent: ["free-session-waiting:10:1"] }),
  ]) assert.equal(await nudgeFreeSessionWaiting({ db, now, notify }), 0);
  // 21:30 in Cairo: waits for the next afternoon.
  assert.equal(await nudgeFreeSessionWaiting({ db: freeDb(), now: new Date("2026-12-16T19:30:00Z"), notify }), 0);
});

test("free session open: matched by account or by the phone number they gave", async () => {
  const db = freeDb({ trials: [{ learnerId: null, phone: "+201002223333" }] });
  const open = await freeSessionOpen(db, [{ id: 1, phone: "+201002223333" }, { id: 2, phone: null }, { id: 3, phone: "+201009998888" }]);
  assert.deepEqual([...open].sort(), [2, 3]);
  assert.deepEqual(db.calls.trials.where.OR[1], { phone: { in: ["+201002223333", "+201009998888"] } });
  assert.equal((await freeSessionOpen(db, [])).size, 0);
});
