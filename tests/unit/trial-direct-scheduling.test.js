// Booking a free trial puts it straight on the learner's and trainer's
// timetables as a classroom session, and a trainer's other sessions close
// their trial times. Runs against a small in-memory stand-in for Prisma that
// understands the filters these flows use.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { reserveTrial, changeTrial, followTrialSession, withoutBusyTrainers, publicTimes, trainerBusy, EFFECTS } from "../../src/services/trialBookings.js";

const OPS = new Set(["not", "in", "lt", "lte", "gt", "gte", "equals", "contains", "endsWith", "some"]);
const value = (v) => (v instanceof Date ? +v : v);
function matches(row, where) {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return cond.some((w) => matches(row, w));
    if (key === "AND") return cond.every((w) => matches(row, w));
    if (key === "NOT") return !matches(row, cond);
    const v = row?.[key];
    if (cond === null) return v === null || v === undefined;
    if (cond instanceof Date || typeof cond !== "object") return value(v) === value(cond);
    const ops = Object.keys(cond);
    if (!ops.every((op) => OPS.has(op))) return v ? matches(v, cond) : false;
    return ops.every((op) => {
      const c = cond[op];
      if (op === "some") return (v || []).some((item) => matches(item, c));
      if (op === "not") return c !== null && typeof c === "object" && !(c instanceof Date) ? !matches({ [key]: v }, { [key]: c }) : value(v) !== value(c);
      if (op === "in") return c.map(value).includes(value(v));
      if (v === null || v === undefined) return false;
      if (op === "lt") return value(v) < value(c);
      if (op === "lte") return value(v) <= value(c);
      if (op === "gt") return value(v) > value(c);
      if (op === "gte") return value(v) >= value(c);
      if (op === "equals") return value(v) === value(c);
      return String(v).includes(String(c));
    });
  });
}

function fakeDb() {
  const tables = { trialSlot: [], trialBooking: [], session: [], sessionParticipant: [] };
  let next = 1;
  const parts = (sessionId) => tables.sessionParticipant.filter((p) => p.sessionId === sessionId).map((p) => ({ ...p }));
  const views = {
    trialBooking: (r) => {
      const session = r.sessionId ? tables.session.find((s) => s.id === r.sessionId) : null;
      return { ...r, slot: { ...tables.trialSlot.find((s) => s.id === r.slotId) }, session: session ? { ...session, participants: parts(session.id) } : null };
    },
    session: (r) => ({ ...r, participants: parts(r.id) }),
  };
  const view = (name, row) => (row ? (views[name] ? views[name](row) : { ...row }) : null);
  const apply = (row, data) => {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === "object" && "increment" in v) row[k] += v.increment;
      else if (v && typeof v === "object" && "decrement" in v) row[k] -= v.decrement;
      else row[k] = v;
    }
    if (row.reservedCount < 0) throw new Error("reservedCount below zero");
  };
  const model = (name) => ({
    findUnique: async ({ where }) => view(name, tables[name].find((r) => matches(view(name, r), where))),
    findFirst: async ({ where }) => view(name, tables[name].find((r) => matches(view(name, r), where))),
    findMany: async ({ where, orderBy } = {}) => {
      const rows = tables[name].filter((r) => matches(view(name, r), where)).map((r) => view(name, r));
      const order = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
      return rows.sort((a, b) => { for (const o of order) { const [[k, dir]] = Object.entries(o); if (typeof dir !== "string") continue; const d = value(a[k]) - value(b[k]); if (d) return dir === "asc" ? d : -d; } return 0; });
    },
    create: async ({ data }) => {
      const row = { id: name === "trialBooking" ? `b${next++}` : next++, status: name === "session" ? "scheduled" : name === "trialBooking" ? "RESERVED" : undefined, sessionId: null, notes: "", reservedCount: 0, enabled: true, bufferMin: 0, capacity: 1, ...data };
      tables[name].push(row);
      return view(name, row);
    },
    update: async ({ where, data }) => {
      const row = tables[name].find((r) => matches(r, where));
      if (!row) throw new Error(`${name} not found`);
      apply(row, data);
      return view(name, row);
    },
    updateMany: async ({ where, data }) => {
      const rows = tables[name].filter((r) => matches(view(name, r), where));
      rows.forEach((r) => apply(r, data));
      return { count: rows.length };
    },
  });
  const db = {
    tables,
    trialSlot: model("trialSlot"), trialBooking: model("trialBooking"), session: model("session"), sessionParticipant: model("sessionParticipant"),
    trialBookingSettings: { findUnique: async () => null },
    $executeRaw: async () => 0,
    $transaction: async (work) => work(db),
  };
  return db;
}

const DAY = 86400000, MIN = 60000;
const at = (hours) => new Date(Math.ceil((Date.now() + 2 * DAY) / 3600000) * 3600000 + hours * 3600000);
const slot = (db, trainerId, hours, length = 30) => db.trialSlot.create({ data: { startAt: at(hours), endAt: new Date(+at(hours) + length * MIN), trainerId, capacity: 1 } });
const booking = (slotId, extra = {}) => ({ token: randomBytes(32).toString("hex"), slotId, name: "Test Learner", phone: `+2010${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`, locale: "en", timezone: "Africa/Cairo", ...extra });
const TRAINER_A = 7, TRAINER_B = 8, LEARNER = 20;

test("a learner with an account books a trainer's time: the trial session is made and the booking is confirmed", async () => {
  const db = fakeDb();
  const s = await slot(db, TRAINER_A, 0);
  const result = await reserveTrial(booking(s.id, { learnerId: LEARNER }), db);
  assert.equal(result.created, true);
  assert.equal(result.booking.status, "CONFIRMED");
  const [session] = db.tables.session;
  assert.ok(session, "a classroom session exists");
  assert.equal(session.isTrial, true);
  assert.equal(session.teacherId, TRAINER_A);
  assert.equal(session.userId, LEARNER);
  assert.equal(+session.startAt, +s.startAt);
  assert.deepEqual(db.tables.sessionParticipant.map((p) => [p.sessionId, p.userId]), [[session.id, LEARNER]]);
  assert.equal(db.tables.trialBooking[0].sessionId, session.id);
  assert.equal(result.effects.booked.session.id, session.id);
  assert.equal(result.effects.booked.trainerId, TRAINER_A);
});

test("a booking with no account, or on a time with no trainer, waits for the team with the reason", async () => {
  const db = fakeDb();
  const noAccount = await reserveTrial(booking((await slot(db, TRAINER_A, 0)).id), db);
  assert.equal(noAccount.booking.status, "RESERVED");
  assert.equal(noAccount.effects.waiting, "NO_ACCOUNT");
  const noTrainer = await reserveTrial(booking((await slot(db, null, 3)).id, { learnerId: LEARNER }), db);
  assert.equal(noTrainer.booking.status, "RESERVED");
  assert.equal(noTrainer.effects.waiting, "NO_TRAINER");
  assert.equal(db.tables.session.length, 0);
});

test("a trainer's course lesson closes their trial time; another free trainer at that time is used instead", async () => {
  const db = fakeDb();
  const busy = await slot(db, TRAINER_A, 0);
  const free = await slot(db, TRAINER_B, 0);
  // A course lesson for trainer A overlapping the trial time.
  db.tables.session.push({ id: 900, status: "scheduled", teacherId: TRAINER_A, userId: 99, startAt: new Date(+busy.startAt - 15 * MIN), endAt: new Date(+busy.startAt + 45 * MIN) });
  const open = await withoutBusyTrainers(db, [busy, free]);
  assert.deepEqual(open.map((s) => s.id), [free.id]);
  assert.deepEqual(publicTimes(open).map((s) => s.id), [free.id]);
  // The learner was shown trainer A's row; trainer B gets the trial.
  const result = await reserveTrial(booking(busy.id, { learnerId: LEARNER }), db);
  assert.equal(db.tables.trialBooking[0].slotId, free.id);
  assert.equal(result.effects.booked.trainerId, TRAINER_B);
  // With no free trainer left at that time, the time is gone.
  await assert.rejects(reserveTrial(booking(busy.id, { learnerId: 21 }), db), { code: "SLOT_UNAVAILABLE" });
  // Cancelling the lesson opens trainer A's time again by itself.
  db.tables.session.find((x) => x.id === 900).status = "canceled";
  assert.deepEqual((await withoutBusyTrainers(db, [busy])).map((x) => x.id), [busy.id]);
});

test("the buffer counts, a training counts, and a session with no end is an hour", () => {
  const s = { trainerId: TRAINER_A, startAt: at(0), endAt: new Date(+at(0) + 30 * MIN), bufferMin: 10 };
  const lesson = (start, end, extra = {}) => ({ teacherId: TRAINER_A, startAt: new Date(+s.startAt + start * MIN), endAt: end === null ? null : new Date(+s.startAt + end * MIN), ...extra });
  assert.equal(trainerBusy(s, [lesson(35, 60)]), true, "starts inside the buffer after the trial");
  assert.equal(trainerBusy(s, [lesson(45, 60)]), false, "starts after the buffer");
  assert.equal(trainerBusy(s, [lesson(-60, -5)]), true, "ends inside the buffer before the trial");
  assert.equal(trainerBusy(s, [lesson(-50, null)]), true, "no end time: counted as an hour");
  assert.equal(trainerBusy(s, [{ ...lesson(0, 30), teacherId: 1, participants: [{ userId: TRAINER_A }] }]), true, "taking part in a training counts");
  assert.equal(trainerBusy({ ...s, trainerId: null }, [lesson(0, 30)]), false, "a time with no trainer is never busy");
});

test("moving the trial moves its session to the new time and trainer; cancelling cancels it", async () => {
  const db = fakeDb();
  const first = await slot(db, TRAINER_A, 0);
  const later = await slot(db, TRAINER_B, 5);
  const input = booking(first.id, { learnerId: LEARNER });
  await reserveTrial(input, db);
  const [session] = db.tables.session;

  const moved = await changeTrial({ token: input.token, action: "reschedule", slotId: later.id }, db);
  assert.equal(moved.status, "CONFIRMED");
  assert.equal(+session.startAt, +later.startAt);
  assert.equal(session.teacherId, TRAINER_B);
  assert.equal(db.tables.session.length, 1, "the same session moved; no second one");
  assert.equal(moved[EFFECTS].moved.previousTrainerId, TRAINER_A);
  assert.equal(+moved[EFFECTS].moved.previousStartAt, +first.startAt);
  assert.deepEqual([first, later].map((s) => db.tables.trialSlot.find((r) => r.id === s.id).reservedCount), [0, 1]);

  const cancelled = await changeTrial({ token: input.token, action: "cancel" }, db);
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(session.status, "canceled");
  assert.equal(cancelled[EFFECTS].cancelled.session.id, session.id);
  assert.equal(db.tables.trialSlot.find((r) => r.id === later.id).reservedCount, 0);
});

test("when the session changes elsewhere, the booking follows it", async () => {
  const db = fakeDb();
  const s = await slot(db, TRAINER_A, 0);
  await reserveTrial(booking(s.id, { learnerId: LEARNER }), db);
  const [session] = db.tables.session;
  const [row] = db.tables.trialBooking;

  // An admin gives the session to another trainer.
  session.teacherId = TRAINER_B;
  await followTrialSession({ sessionId: session.id }, db);
  assert.equal(row.trainerId, TRAINER_B);
  assert.equal(row.status, "CONFIRMED");

  // The session is cancelled (by the learner from their dashboard, or an admin).
  session.status = "canceled";
  await followTrialSession({ sessionId: session.id }, db);
  assert.equal(row.status, "CANCELLED");
  assert.equal(row.activePhone, null);
  assert.equal(db.tables.trialSlot[0].reservedCount, 0, "the time is free again");
  await followTrialSession({ sessionId: session.id }, db);
  assert.equal(db.tables.trialSlot[0].reservedCount, 0, "following twice changes nothing");
});

test("a deleted trial session cancels its booking", async () => {
  const db = fakeDb();
  const s = await slot(db, TRAINER_A, 0);
  await reserveTrial(booking(s.id, { learnerId: LEARNER }), db);
  const [row] = db.tables.trialBooking;
  db.tables.session.length = 0; row.sessionId = null; // what ON DELETE SET NULL leaves
  await followTrialSession({ bookingId: row.id }, db);
  assert.equal(row.status, "CANCELLED");
  assert.equal(db.tables.trialSlot[0].reservedCount, 0);
});
