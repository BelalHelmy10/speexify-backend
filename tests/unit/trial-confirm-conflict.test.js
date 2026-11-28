import test from "node:test";
import assert from "node:assert/strict";
import { samePhone, updateAdminBooking } from "../../src/services/trialBookings.js";

function db(sessionPhone) {
  const start = new Date(Date.now() + 3 * 86400000);
  const booking = { id: "b1", status: "RESERVED", trainerId: 138, phone: "+201020646952", slotId: 1, slot: { startAt: start, endAt: new Date(+start + 1800000), bufferMin: 0 } };
  const fake = {
    $transaction: (work) => work(fake), $executeRaw: async () => 0,
    trialBooking: { findUnique: async () => booking, findMany: async () => [], update: async ({ data }) => ({ ...booking, ...data }) },
    user: { findUnique: async () => ({ id: 138, role: "teacher", isDisabled: false }) },
    session: { findMany: async () => [{ startAt: booking.slot.startAt, endAt: booking.slot.endAt, user: { phone: sessionPhone }, participants: [] }] },
  };
  return fake;
}

test("phone numbers match however they were typed", () => {
  assert.ok(samePhone("01020646952", "+201020646952"));
  assert.ok(samePhone("+20 102 064 6952", "00201020646952"));
  assert.ok(!samePhone("+201020646953", "+201020646952"));
  assert.ok(!samePhone(null, "+201020646952"));
});

test("confirming works when the trainer's classroom session is this learner's trial", async () => {
  const saved = await updateAdminBooking("b1", { status: "CONFIRMED", trainerId: 138 }, db("01020646952"));
  assert.equal(saved.status, "CONFIRMED");
});

test("confirming is still blocked by a different learner's session at that time", async () => {
  await assert.rejects(updateAdminBooking("b1", { status: "CONFIRMED", trainerId: 138 }, db("+201111111111")), { code: "TRAINER_CONFLICT" });
});
