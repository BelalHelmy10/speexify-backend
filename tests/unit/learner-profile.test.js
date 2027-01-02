import test from "node:test";
import assert from "node:assert/strict";
import {
  belongsTo,
  daysToBirthday,
  sessionOutcome,
  stageOf,
  summarizeCredits,
  summarizeSessions,
} from "../../src/services/learnerProfile.js";

const now = new Date("2027-01-02T12:00:00Z");
const at = (days) => new Date(now.getTime() + days * 86400000);
const session = (days, status = "scheduled", over = {}) => ({ startAt: at(days), endAt: new Date(at(days).getTime() + 3600000), status, type: "ONE_ON_ONE", ...over });
const row = (days, outcome, over = {}) => ({ ...session(days), outcome, ...over });
const pack = (over = {}) => ({ status: "active", expiresAt: null, minutesPerSession: 60, sessionsTotal: 8, sessionsUsed: 3, partialMinutesUsed: 0, ...over });

test("what a session counts as for a learner", () => {
  const seat = (status) => ({ userId: 1, status });
  // Trainers only mark absences, so a finished session with no mark was attended.
  assert.equal(sessionOutcome(session(-1, "completed"), seat("booked"), now), "attended");
  assert.equal(sessionOutcome(session(-1, "completed"), undefined, now), "attended");
  assert.equal(sessionOutcome(session(-1), seat("attended"), now), "attended");
  assert.equal(sessionOutcome(session(-1, "completed"), seat("no_show"), now), "missed");
  assert.equal(sessionOutcome(session(-1, "completed"), seat("excused"), now), "excused");
  assert.equal(sessionOutcome(session(-1), seat("booked"), now), "unconfirmed");
  assert.equal(sessionOutcome(session(1), seat("booked"), now), "upcoming");
  // Running now still counts as ahead.
  assert.equal(sessionOutcome(session(-0.01), seat("booked"), now), "upcoming");
  // A cancelled session stays cancelled whatever the seat says, and a cancelled seat too.
  assert.equal(sessionOutcome(session(-1, "canceled"), seat("no_show"), now), "cancelled");
  assert.equal(sessionOutcome(session(-1, "completed"), seat("canceled"), now), "cancelled");
});

test("a seat left over from changing the learner, and staff training, don't count", () => {
  const participants = [{ userId: 1, status: "booked" }, { userId: 2, status: "booked" }];
  assert.equal(belongsTo({ type: "ONE_ON_ONE", userId: 2, participants }, 1), false);
  assert.equal(belongsTo({ type: "ONE_ON_ONE", userId: null, participants }, 1), true);
  assert.equal(belongsTo({ type: "GROUP", userId: null, participants }, 1), true);
  assert.equal(belongsTo({ type: "TRAINING", userId: null, participants }, 1), false);
});

test("counts, rate, hours and runs", () => {
  const rows = [
    row(-20, "attended", { isTrial: true }), row(-15, "missed"), row(-12, "attended"), row(-9, "attended"),
    row(-6, "cancelled"), row(-5, "excused"), row(-3, "attended"), row(2, "upcoming"), row(5, "upcoming"), row(-1, "unconfirmed"),
  ];
  const s = summarizeSessions(rows, now);
  assert.deepEqual([s.attended, s.missed, s.excused, s.cancelled, s.upcoming, s.unconfirmed, s.total], [4, 1, 1, 1, 2, 1, 10]);
  assert.equal(s.attendanceRate, 80); // excused and cancelled aren't held against them
  assert.equal(s.minutes, 240);
  assert.equal(s.attendedInARow, 3); // the cancelled and excused ones don't break it
  assert.equal(s.missedInARow, 0);
  assert.equal(s.freeSessions, 1);
  assert.equal(+s.nextAt, +at(2));
  assert.equal(+s.lastAt, +at(-3));
  assert.equal(s.daysSinceLast, 3);

  const missing = summarizeSessions([row(-9, "attended"), row(-6, "missed"), row(-4, "cancelled"), row(-2, "missed")], now);
  assert.equal(missing.missedInARow, 2);
  assert.equal(summarizeSessions([], now).attendanceRate, null);
});

test("sessions left and packages about to expire", () => {
  assert.deepEqual(summarizeCredits([], now), { left: 0, expiring: null, hadPackage: false });
  const c = summarizeCredits([pack(), pack({ expiresAt: at(5), sessionsUsed: 6, partialMinutesUsed: 30 }), pack({ expiresAt: at(-1) }), pack({ status: "canceled" })], now);
  assert.equal(c.left, 6.5);
  assert.deepEqual(c.expiring, { at: at(5), left: 1.5 });
  // Nothing left on it: nobody needs telling.
  assert.equal(summarizeCredits([pack({ expiresAt: at(5), sessionsUsed: 8 })], now).expiring, null);
});

test("where a learner stands", () => {
  const stage = (rows, packs, isDisabled = false) => stageOf({ isDisabled, sessions: summarizeSessions(rows, now), credits: summarizeCredits(packs, now) });
  const used = pack({ sessionsUsed: 8 });
  assert.equal(stage([], []), "signed_up");
  assert.equal(stage([row(1, "upcoming", { isTrial: true })], []), "trial_booked");
  assert.equal(stage([row(-1, "attended", { isTrial: true })], []), "trial_done");
  assert.equal(stage([row(-40, "attended"), row(1, "upcoming")], [used]), "learning");
  assert.equal(stage([row(-5, "attended")], [pack()]), "learning");
  assert.equal(stage([row(-20, "attended")], [pack()]), "quiet");
  assert.equal(stage([], [pack()]), "quiet"); // paid, never booked
  assert.equal(stage([row(-5, "attended")], [used]), "finished");
  assert.equal(stage([row(1, "upcoming")], [pack()], true), "off");
});

test("days to a birthday go by the calendar in Cairo", () => {
  const birthday = new Date("1995-01-03T00:00:00Z");
  assert.equal(daysToBirthday(birthday, now), 1);
  assert.equal(daysToBirthday(birthday, new Date("2027-01-02T23:00:00Z")), 0); // already the 3rd in Cairo
  assert.equal(daysToBirthday(new Date("1995-01-01T00:00:00Z"), now), 364);
  assert.equal(daysToBirthday(null, now), null);
});
