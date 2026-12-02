import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { reserveTrial, reserveInvite, createInvite, learnerTrial, changeOwnTrial } from "../../src/services/trialBookings.js";

// In-memory stand-in for the Prisma calls made when a learner books while signed in.
function fakeDb() {
  const slots = new Map(), bookings = new Map(), invites = new Map();
  const withSlot = (b) => b && { ...b, slot: slots.get(b.slotId), trainer: null };
  const matches = (row, where = {}) => Object.entries(where).every(([k, v]) => {
    if (k === "status" && v?.in) return v.in.includes(row.status);
    if (k === "slot") {
      const slot = slots.get(row.slotId);
      return Object.entries(v).every(([field, cond]) => (cond.gt ? slot[field] > cond.gt : true) && (cond.lt ? slot[field] < cond.lt : true));
    }
    return row[k] === v;
  });
  const db = {
    slots, bookings, invites,
    $transaction: (work) => work(db),
    $executeRaw: async () => 0,
    trialBookingSettings: { findUnique: async () => ({ leadHours: 0, horizonDays: 14, durationMin: 30, bufferMin: 0 }) },
    trialSlot: {
      findUnique: async ({ where }) => slots.get(where.id) || null,
      findMany: async () => [],
      update: async ({ where, data }) => {
        const slot = slots.get(where.id);
        if (data.reservedCount?.increment) slot.reservedCount += data.reservedCount.increment;
        if (data.reservedCount?.decrement) slot.reservedCount -= data.reservedCount.decrement;
        return slot;
      },
    },
    trialBooking: {
      findUnique: async ({ where }) => withSlot([...bookings.values()].find((r) => matches(r, where))) || null,
      findFirst: async ({ where }) => withSlot([...bookings.values()].filter((r) => matches(r, where)).sort((a, b) => slots.get(a.slotId).startAt - slots.get(b.slotId).startAt)[0]) || null,
      updateMany: async () => ({ count: 0 }),
      create: async ({ data }) => { const row = { id: randomUUID(), status: "RESERVED", trainerId: null, ...data }; bookings.set(row.id, row); return withSlot(row); },
      update: async ({ where, data }) => withSlot(Object.assign(bookings.get(where.id), data)),
    },
    trialInvite: {
      findUnique: async ({ where }) => { const row = [...invites.values()].find((i) => matches(i, where)); return row ? { ...row, booking: null } : null; },
      create: async ({ data }) => { const row = { id: randomUUID(), createdAt: new Date(), revokedAt: null, bookingId: null, ...data }; invites.set(row.id, row); return { ...row, booking: null }; },
      update: async ({ where, data }) => Object.assign(invites.get(where.id), data),
    },
  };
  return db;
}
const addSlot = (db, id, hoursAhead = 24) => {
  const startAt = new Date(Date.now() + hoursAhead * 3600000);
  db.slots.set(id, { id, startAt, endAt: new Date(+startAt + 1800000), bufferMin: 0, capacity: 1, reservedCount: 0, enabled: true, trainerId: null });
};
const input = (slotId, extra = {}) => ({ token: randomBytes(32).toString("hex"), slotId, name: "Mona Adel", phone: "+201001112223", locale: "ar", timezone: "Africa/Cairo", ...extra });

test("a booking made while signed in belongs to that learner account", async () => {
  const db = fakeDb(); addSlot(db, 1);
  const { booking } = await reserveTrial(input(1, { learnerId: 7 }), db);
  assert.equal(db.bookings.get(booking.id).learnerId, 7);
  const mine = await learnerTrial(7, db);
  assert.equal(mine.id, booking.id);
  assert.equal(mine.slot.id, 1);
  assert.equal(await learnerTrial(8, db), null, "another learner sees nothing");
});

test("a booking made signed out stays unlinked, as before", async () => {
  const db = fakeDb(); addSlot(db, 1);
  const { booking } = await reserveTrial(input(1), db);
  assert.equal(db.bookings.get(booking.id).learnerId, null);
});

test("one upcoming free session per account, whatever number is typed", async () => {
  const db = fakeDb(); addSlot(db, 1); addSlot(db, 2, 30);
  await reserveTrial(input(1, { learnerId: 7 }), db);
  await assert.rejects(reserveTrial(input(2, { learnerId: 7, phone: "+201009998887" }), db), { code: "ACTIVE_BOOKING_EXISTS" });
});

test("a personal link booked while signed in is linked too", async () => {
  const db = fakeDb(); addSlot(db, 1);
  const invite = await createInvite({ name: "Omar Said", phone: "+201005556667", locale: "en" }, db);
  const { booking } = await reserveInvite({ token: invite.token, slotId: 1, timezone: "Africa/Cairo", learnerId: 9 }, db);
  assert.equal(db.bookings.get(booking.id).learnerId, 9);
});

test("the learner can move and cancel their own booking, and nobody else's", async () => {
  const db = fakeDb(); addSlot(db, 1); addSlot(db, 2, 30);
  const { booking } = await reserveTrial(input(1, { learnerId: 7 }), db);
  await assert.rejects(changeOwnTrial({ learnerId: 8, bookingId: booking.id, action: "cancel" }, db), { code: "BOOKING_NOT_FOUND" });
  const moved = await changeOwnTrial({ learnerId: 7, bookingId: booking.id, action: "reschedule", slotId: 2 }, db);
  assert.equal(moved.slot.id, 2);
  assert.equal(db.slots.get(1).reservedCount, 0);
  assert.equal(db.slots.get(2).reservedCount, 1);
  const cancelled = await changeOwnTrial({ learnerId: 7, bookingId: booking.id, action: "cancel" }, db);
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(db.slots.get(2).reservedCount, 0);
});
