import test from "node:test";
import assert from "node:assert/strict";
import { samePhone, updateAdminBooking } from "../../src/services/trialBookings.js";

function db(sessionPhone, { learnerId = 50, sessionLearnerId = 50 } = {}) {
  const start = new Date(Date.now() + 3 * 86400000);
  const booking = { id: "b1", status: "RESERVED", trainerId: 138, learnerId, sessionId: null, phone: "+201020646952", slotId: 1, slot: { startAt: start, endAt: new Date(+start + 1800000), bufferMin: 0 } };
  const session = { id: 77, status: "scheduled", teacherId: 138, userId: sessionLearnerId, startAt: booking.slot.startAt, endAt: booking.slot.endAt, user: { phone: sessionPhone }, participants: [] };
  const fake = {
    booking, created: [],
    $transaction: (work) => work(fake), $executeRaw: async () => 0,
    trialBooking: { findUnique: async () => ({ ...booking }), findFirst: async () => null, findMany: async () => [], update: async ({ data }) => Object.assign(booking, data) && { ...booking } },
    user: { findUnique: async () => ({ id: 138, role: "teacher", isDisabled: false }) },
    session: { findMany: async () => [session], create: async ({ data }) => { fake.created.push(data); return { id: 78, ...data }; } },
    sessionParticipant: { create: async () => ({}) },
  };
  return fake;
}

test("phone numbers match however they were typed", () => {
  assert.ok(samePhone("01020646952", "+201020646952"));
  assert.ok(samePhone("+20 102 064 6952", "00201020646952"));
  assert.ok(!samePhone("+201020646953", "+201020646952"));
  assert.ok(!samePhone(null, "+201020646952"));
});

test("confirming links the classroom session already made by hand for this learner, instead of making another", async () => {
  const fake = db("01020646952");
  const saved = await updateAdminBooking("b1", { status: "CONFIRMED", trainerId: 138 }, fake);
  assert.equal(saved.status, "CONFIRMED");
  assert.equal(fake.booking.sessionId, 77);
  assert.equal(fake.created.length, 0);
});

test("confirming is still blocked by a different learner's session at that time", async () => {
  await assert.rejects(updateAdminBooking("b1", { status: "CONFIRMED", trainerId: 138 }, db("+201111111111", { sessionLearnerId: 51 })), { code: "TRAINER_CONFLICT" });
});

test("confirming an upcoming trial needs the learner's account, because it makes the session", async () => {
  await assert.rejects(updateAdminBooking("b1", { status: "CONFIRMED", trainerId: 138 }, db("01020646952", { learnerId: null })), { code: "LEARNER_REQUIRED" });
});
