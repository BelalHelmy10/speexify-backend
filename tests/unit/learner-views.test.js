import test from "node:test";
import assert from "node:assert/strict";
import { learnerView, trainerView } from "../../src/services/learnerViews.js";

// An admin's profile where everything that must stay with admins says SECRET.
const S = "SECRET";
const session = (id, coachId, over = {}) => ({
  id, title: "Lesson", type: "ONE_ON_ONE", isTrial: false, startAt: "2026-12-20T17:00:00Z", endAt: "2026-12-20T18:00:00Z", outcome: "attended",
  coach: { id: coachId, name: coachId === 9 ? "secret@example.test" : "Mona" }, feedbackWritten: true, messageToLearner: "Well done", futureSteps: "Past tenses", homeworkCount: 1,
  cancellation: null, absence: null, rating: null, [S]: S, ...over,
});
const profile = () => ({
  generatedAt: "2027-01-02T12:00:00Z",
  learner: { id: 1, name: "Sara", email: S, phone: S, whatsapp: S, avatarUrl: null, timezone: "Africa/Cairo", language: S, createdAt: "2026-10-01", lastSeenAt: S, app: [S], marketing: S, guardianConsentAt: S, emailConfirmed: S },
  stage: S,
  level: { band: "B1.1", number: 6, at: "2026-12-01" },
  attention: [
    { code: "missed_in_a_row", count: 2 }, { code: "payment_overdue", amountCents: S }, { code: "sessions_over" }, { code: "nothing_booked", left: S }, { code: "no_phone" },
    { code: "low_rating", stars: S }, { code: "support_open", count: S }, { code: "homework_to_review", count: 5 }, { code: "birthday", inDays: 3 },
  ],
  about: { goal: "Work abroad", focus: "Meetings", job: "Nurse", interests: "Cats", goodToKnow: "Shy", livesIn: "Cairo", foundUs: S, birthday: S, tags: [S] },
  summary: { attended: 2, missed: 1, excused: 0, cancelled: 1, upcoming: 0, unconfirmed: 0, total: 4, attendanceRate: 67, minutes: 120, attendedInARow: 1, missedInARow: 0, lastAt: null, nextAt: null, sessionsLeft: 3, hadPackage: true, rating: S, ratings: S },
  sessions: [
    session(1, 7, { rating: { stars: 5, text: "Loved it", at: S } }),
    session(2, 8, { rating: { stars: 1, text: S, at: S } }),
    session(3, 9, { outcome: "missed", absence: { note: "No answer", markedAt: S, toReview: S } }),
    session(4, 8, { outcome: "cancelled", cancellation: { by: "learner", byName: S, at: S, hoursBefore: S, counted: S } }),
  ],
  coaches: [{ id: 7, name: "Mona", sessions: 1, lastAt: null }, { id: 9, name: "secret@example.test", sessions: 1, lastAt: null }],
  homework: {
    items: [{ id: "a", teacherId: 7, title: "One", status: "SUBMITTED", late: false }, { id: "b", teacherId: 8, title: "Two", status: "SUBMITTED", late: false }, { id: "c", teacherId: 8, title: "Three", status: "ASSIGNED", late: true }],
    given: 3, done: 2, late: 1, toReview: 2, averageScore: 80,
  },
  reports: [{ id: 2, number: S, status: "draft", band: S, skills: { speaking: S }, author: S }, { id: 1, number: S, status: "published", band: "B1.1", skills: { speaking: "B1.1" }, publishedAt: "2026-12-01", author: "Mona" }],
  lessons: [{ id: 1, title: "Small talk", level: "B1.1", usedAt: null, sessionId: 1 }],
  courses: [{ id: 4, title: "12 sessions", state: "active", assignedAt: null, expiresAt: null, notes: S, money: { paidCents: S }, payState: S, plan: [S], learner: { phone: S }, sessions: { total: 12, used: 9, done: 9, upcoming: 0, left: 3 } }],
  paid: [{ currency: S, cents: S }], orders: [{ id: S }],
  told: { freeSession: { goal: "work", notes: S }, forms: [{ answers: { goals: ["Speak"], notes: S, phone: S } }], followUp: { note: S, goal: S }, trialNotes: [S] },
  assessments: [{ text: S }], tickets: [{ subject: S }], notes: [{ body: S }],
  [S]: S,
});
const text = (view) => JSON.stringify(view);

test("a trainer's version leaves out everything that is for admins", () => {
  const view = trainerView(profile(), 7);
  assert.doesNotMatch(text(view), /SECRET|secret@/);
  assert.deepEqual(Object.keys(view).sort(), ["about", "attention", "coaches", "generatedAt", "homework", "learner", "lessons", "level", "reports", "sessions", "summary", "told"]);
  assert.doesNotMatch(text(view), /sessionsLeft|package|email|phone|"tags"|"stage"/i);
  // Teaching signals only, and only their own homework to review.
  assert.deepEqual(view.attention, [{ code: "homework_to_review", count: 1 }, { code: "missed_in_a_row", count: 2 }, { code: "birthday", inDays: 3 }]);
  // Ratings: their own session's, never another trainer's.
  assert.deepEqual(view.sessions.map((s) => s.rating), [{ stars: 5, text: "Loved it" }, null, null, null]);
  assert.deepEqual(view.sessions.map((s) => s.mine), [true, false, false, false]);
  assert.equal(view.sessions[3].cancelledBy, "learner");
  assert.deepEqual(view.told, { goal: "work", answers: { goals: ["Speak"] } });
  assert.equal(view.about.goodToKnow, "Shy");
  assert.equal(view.coaches[1].name, null); // no email in place of a missing name
});

test("a learner's own version leaves out what is about them but not for them", () => {
  const view = learnerView(profile());
  assert.doesNotMatch(text(view), /SECRET|secret@/);
  assert.deepEqual(Object.keys(view).sort(), ["about", "coaches", "generatedAt", "homework", "learner", "level", "packages", "reports", "sessions", "summary"]);
  assert.deepEqual(view.about, { goal: "Work abroad", job: "Nurse", interests: "Cats" });
  assert.doesNotMatch(text(view), /Shy|Meetings|No answer|attendanceRate|"missed":|goodToKnow|cents/i);
  assert.equal(view.sessions[2].outcome, "missed"); // in their history, without the trainer's note
  assert.deepEqual(view.packages[0].sessions, { total: 12, done: 9, upcoming: 0, left: 3 });
  assert.equal(view.homework.waiting, 1);
  assert.deepEqual(view.sessions.map((s) => s.rating), [5, 1, null, null]);
});
