import test from "node:test";
import assert from "node:assert/strict";
import { findTrialJoin, readTrialJoinToken, trialJoinToken, trialJoinUrl } from "../../src/services/trialJoinLinks.js";
import { bookingLearnerEmail, reminderEmail, sessionUpdatedLearnerEmail } from "../../src/services/emailTemplates.js";
import { buildSessionReminder } from "../../src/services/sessionReminderService.js";

const start = new Date("2026-12-20T16:00:00Z");
const end = new Date("2026-12-20T16:30:00Z");
const trial = (overrides = {}) => ({ id: 41, isTrial: true, status: "scheduled", startAt: start, endAt: end, userId: 7, participants: [{ userId: 7, status: "booked" }], ...overrides });
const learner = (overrides = {}) => ({ id: 7, email: "learner@example.com", name: "Omar", role: "learner", isDisabled: false, deletedAt: null, ...overrides });
const fakeDb = (session, user = learner()) => ({ session: { findUnique: async () => session }, user: { findUnique: async () => user } });
const at = (iso) => ({ now: new Date(iso) });

test("a join token names its session and learner and can't be altered", () => {
  const token = trialJoinToken(41, 7);
  assert.deepEqual(readTrialJoinToken(token), { sessionId: 41, userId: 7 });
  // Another learner's id with this signature is refused.
  assert.equal(readTrialJoinToken(token.replace(/^41-7-/, "41-8-")), null);
  assert.equal(readTrialJoinToken(token.slice(0, -1) + (token.endsWith("A") ? "B" : "A")), null);
  assert.equal(readTrialJoinToken("41-7-short"), null);
  assert.equal(readTrialJoinToken(""), null);
  assert.equal(trialJoinToken(0, 7), null);
});

test("the join link is on the site, in the learner's language", () => {
  assert.match(trialJoinUrl(41, 7, "ar"), /^https?:\/\/[^/]+\/ar\/join#token=41-7-[A-Za-z0-9_-]{43}$/);
  assert.match(trialJoinUrl(41, 7, "en"), /^https?:\/\/[^/]+\/join#token=41-7-[A-Za-z0-9_-]{43}$/);
});

test("the link opens the classroom from 15 minutes before until an hour after the end", async () => {
  const token = trialJoinToken(41, 7);
  const early = await findTrialJoin(token, { db: fakeDb(trial()), ...at("2026-12-19T10:00:00Z") });
  assert.equal(early.open, false);
  assert.equal(early.user.id, 7);
  assert.equal((await findTrialJoin(token, { db: fakeDb(trial()), ...at("2026-12-20T15:45:00Z") })).open, true);
  assert.equal((await findTrialJoin(token, { db: fakeDb(trial()), ...at("2026-12-20T17:29:00Z") })).open, true);
  assert.equal((await findTrialJoin(token, { db: fakeDb(trial()), ...at("2026-12-20T17:31:00Z") })).error, "ended");
});

test("the link stops working when the session is cancelled, done, or not a free session", async () => {
  const token = trialJoinToken(41, 7);
  const now = at("2026-12-20T16:00:00Z");
  assert.equal((await findTrialJoin(token, { db: fakeDb(trial({ status: "canceled" })), ...now })).error, "cancelled");
  assert.equal((await findTrialJoin(token, { db: fakeDb(trial({ status: "canceled", participants: [{ userId: 7, status: "canceled" }] })), ...now })).error, "cancelled");
  assert.equal((await findTrialJoin(token, { db: fakeDb(trial({ status: "completed" })), ...now })).error, "ended");
  assert.equal((await findTrialJoin(token, { db: fakeDb(trial({ isTrial: false })), ...now })).error, "invalid");
  assert.equal((await findTrialJoin(token, { db: fakeDb(null), ...now })).error, "invalid");
  assert.equal((await findTrialJoin("not-a-token", { db: fakeDb(trial()), ...now })).error, "invalid");
});

test("the link only signs in the learner who is on the session", async () => {
  const now = at("2026-12-20T16:00:00Z");
  // Learner 7 was taken off the session.
  const removed = trial({ userId: 9, participants: [{ userId: 7, status: "canceled" }, { userId: 9, status: "booked" }] });
  assert.equal((await findTrialJoin(trialJoinToken(41, 7), { db: fakeDb(removed), ...now })).error, "invalid");
  assert.equal((await findTrialJoin(trialJoinToken(41, 7), { db: fakeDb(trial(), learner({ role: "teacher" })), ...now })).error, "invalid");
  assert.equal((await findTrialJoin(trialJoinToken(41, 7), { db: fakeDb(trial(), learner({ isDisabled: true })), ...now })).error, "invalid");
  assert.equal((await findTrialJoin(trialJoinToken(41, 7), { db: fakeDb(trial(), learner({ deletedAt: new Date() })), ...now })).error, "invalid");
  assert.equal((await findTrialJoin(trialJoinToken(41, 7), { db: fakeDb(trial(), null), ...now })).error, "invalid");
});

test("trial emails carry the join button; other emails keep the session page", () => {
  const link = trialJoinUrl(41, 7, "en");
  const booked = bookingLearnerEmail({ name: "Omar", sessionTitle: "Free session", teacherName: "Sara", when: "Sun", sessionId: 41, joinLink: link, locale: "en" });
  assert.ok(booked.html.includes(link));
  assert.ok(booked.html.includes("Join your session"));
  assert.ok(!booked.html.includes("/dashboard/sessions/41"));
  const plain = bookingLearnerEmail({ name: "Omar", sessionTitle: "Lesson", teacherName: "Sara", when: "Sun", sessionId: 41, locale: "en" });
  assert.ok(plain.html.includes("/dashboard/sessions/41"));
  assert.ok(!plain.html.includes("/join#"));
  const moved = sessionUpdatedLearnerEmail({ name: "Omar", sessionTitle: "Free session", teacherName: "Sara", previousWhen: "Sat", when: "Sun", sessionId: 41, joinLink: trialJoinUrl(41, 7, "ar"), locale: "ar" });
  assert.ok(moved.html.includes("/ar/join#token=41-7-"));
  assert.ok(moved.html.includes("ادخل الجلسة"));
  const startNow = reminderEmail({ role: "learner", kind: "start", name: "Omar", sessionTitle: "Free session", teacherName: "Sara", when: "Sun", timeUntil: "now", joinUrl: "https://speexify.com/dashboard/sessions/41", joinLink: link, locale: "en" });
  assert.ok(startNow.html.includes(link));
  assert.ok(startNow.html.includes("Tap the button to join"));
});

test("a free session's reminder links the learner straight in, but not the trainer", () => {
  const session = { id: 41, isTrial: true, title: "Free session", startAt: start, endAt: end, userId: 7, teacherId: 3, teacher: { name: "Sara" }, participants: [{ userId: 7, status: "booked", user: { name: "Omar" } }] };
  const forLearner = buildSessionReminder(session, { id: 7, role: "learner", name: "Omar", timezone: "Africa/Cairo" }, "1h");
  assert.ok(forLearner.html.includes("/ar/join#token=41-7-"));
  assert.ok(forLearner.html.includes("/join#token=41-7-"));
  const forTrainer = buildSessionReminder(session, { id: 3, role: "teacher", name: "Sara", timezone: "Africa/Cairo", language: "en" }, "1h");
  assert.ok(!forTrainer.html.includes("/join#"));
  const lesson = buildSessionReminder({ ...session, isTrial: false }, { id: 7, role: "learner", name: "Omar", timezone: "Africa/Cairo" }, "1h");
  assert.ok(!lesson.html.includes("/join#"));
});

test("a sent link says so, and the answer carries the lesson's Google Meet", async () => {
  assert.match(trialJoinUrl(41, 7, "ar", "shared"), /\/ar\/join#token=41-7-[\w-]{43}&s=shared$/);
  const meeting = { url: "https://meet.google.com/abc-defg-hij", active: true };
  const at = { now: new Date("2026-12-20T15:50:00Z") };
  assert.equal((await findTrialJoin(trialJoinToken(41, 7), { db: fakeDb(trial({ meeting })), ...at })).meetUrl, meeting.url);
  assert.equal((await findTrialJoin(trialJoinToken(41, 7), { db: fakeDb(trial()), ...at })).meetUrl, null);
});
