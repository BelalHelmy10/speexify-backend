import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lookupInvite, reserveInvite, setInviteActive, createInvite, tokenHash, changeTrial } from "../../src/services/trialBookings.js";

// A small in-memory stand-in for the Prisma calls the personal-link flow makes.
function fakeDb() {
  const slots = new Map(), bookings = new Map(), invites = new Map();
  const withSlot = (b) => b && { ...b, slot: slots.get(b.slotId) };
  const withBooking = (i) => i && { ...i, booking: i.bookingId ? withSlot(bookings.get(i.bookingId)) : null };
  const find = (map, where) => [...map.values()].find((row) => Object.entries(where).every(([k, v]) => row[k] === v));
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
      findUnique: async ({ where }) => withSlot(find(bookings, where)) || null,
      updateMany: async () => ({ count: 0 }),
      create: async ({ data }) => { const row = { id: randomUUID(), status: "RESERVED", trainerId: null, ...data }; bookings.set(row.id, row); return withSlot(row); },
      update: async ({ where, data }) => { const row = Object.assign(bookings.get(where.id), data); return withSlot(row); },
    },
    trialInvite: {
      findUnique: async ({ where }) => withBooking(find(invites, where)) || null,
      create: async ({ data }) => { const row = { id: randomUUID(), createdAt: new Date(), revokedAt: null, bookingId: null, ...data }; invites.set(row.id, row); return withBooking(row); },
      update: async ({ where, data }) => withBooking(Object.assign(invites.get(where.id), data)),
    },
  };
  return db;
}
const addSlot = (db, id, hoursAhead = 24, capacity = 1) => {
  const startAt = new Date(Date.now() + hoursAhead * 3600000);
  db.slots.set(id, { id, startAt, endAt: new Date(+startAt + 1800000), bufferMin: 0, capacity, reservedCount: 0, enabled: true });
};

test("a personal link shows only the name and last digits, then books with the stored details", async () => {
  const db = fakeDb(); addSlot(db, 1); addSlot(db, 2, 30);
  const invite = await createInvite({ name: "Ahmed Ali", phone: "+201001234567", locale: "ar" }, db);
  assert.equal(invite.state, "WAITING");
  assert.match(invite.token, /^[a-f0-9]{64}$/);

  const before = await lookupInvite(invite.token, db);
  assert.deepEqual(before, { name: "Ahmed Ali", phoneEnding: "567", locale: "ar", booking: null });
  assert.ok(!JSON.stringify(before).includes("1001234567"), "a forwarded link must not reveal the full number");

  const first = await reserveInvite({ token: invite.token, slotId: 1, timezone: "Africa/Cairo" }, db);
  assert.equal(first.created, true);
  assert.equal(first.booking.name, "Ahmed Ali");
  assert.equal(first.booking.phone, "+201001234567");
  assert.equal(first.booking.locale, "ar");
  const stored = db.bookings.get(first.booking.id);
  assert.equal(stored.tokenHash, tokenHash(invite.token), "the same link manages the booking");
  assert.equal(db.invites.get(invite.id).bookingId, first.booking.id);
  assert.equal(db.slots.get(1).reservedCount, 1);

  const again = await reserveInvite({ token: invite.token, slotId: 2, timezone: "Africa/Cairo" }, db);
  assert.equal(again.created, false);
  assert.equal(again.booking.slot.id, 1, "opening the link again never books a second time");
  assert.equal(db.slots.get(2).reservedCount, 0);

  const after = await lookupInvite(invite.token, db);
  assert.equal(after.booking.id, first.booking.id);

  const moved = await changeTrial({ token: invite.token, action: "reschedule", slotId: 2 }, db);
  assert.equal(moved.slot.id, 2, "the personal link can change the time");
  await assert.rejects(setInviteActive(invite.id, false, db), { code: "INVITE_USED" });
});

test("expired, switched-off and unknown links cannot book, and can be switched back on", async () => {
  const db = fakeDb(); addSlot(db, 1);
  const invite = await createInvite({ name: "Mona", phone: "+966501234567", locale: "en", days: 1 }, db);
  db.invites.get(invite.id).expiresAt = new Date(Date.now() - 1000);
  await assert.rejects(lookupInvite(invite.token, db), { code: "INVITE_EXPIRED", status: 410 });
  await assert.rejects(reserveInvite({ token: invite.token, slotId: 1, timezone: "Africa/Cairo" }, db), { code: "INVITE_EXPIRED" });
  assert.equal(db.slots.get(1).reservedCount, 0);

  const renewed = await setInviteActive(invite.id, true, db);
  assert.equal(renewed.state, "WAITING");
  assert.ok(renewed.expiresAt > new Date(Date.now() + 13 * 86400000));

  const off = await setInviteActive(invite.id, false, db);
  assert.equal(off.state, "OFF");
  await assert.rejects(lookupInvite(invite.token, db), { code: "INVITE_EXPIRED" });

  await assert.rejects(lookupInvite("f".repeat(64), db), { code: "INVITE_NOT_FOUND", status: 404 });
});
