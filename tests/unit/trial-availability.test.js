import test from "node:test";
import assert from "node:assert/strict";
import { addSlots, bulkSlots, copyDays, editTrialSlot, publicTimes, reserveTrial } from "../../src/services/trialBookings.js";

// In-memory stand-in for the Prisma calls the availability code makes.
function fakeDb() {
  const slots = new Map(), bookings = [], users = new Map([[7, { id: 7, role: "teacher", isDisabled: false }], [8, { id: 8, role: "teacher", isDisabled: false }], [9, { id: 9, role: "learner", isDisabled: false }]]);
  let nextId = 1;
  const matches = (row, where = {}) => Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      if ("in" in cond) return cond.in.includes(value);
      if ("not" in cond) return value !== cond.not;
      return (cond.gte === undefined || value >= cond.gte) && (cond.lte === undefined || value <= cond.lte) && (cond.lt === undefined || value < cond.lt) && (cond.gt === undefined || value > cond.gt);
    }
    return cond instanceof Date ? +value === +cond : value === cond;
  });
  const withCount = (s) => ({ ...s, _count: { bookings: bookings.filter((b) => b.slotId === s.id).length } });
  const db = {
    slots, bookings,
    $transaction: (work) => work(db), $executeRaw: async () => 0,
    trialBookingSettings: { findUnique: async () => ({ leadHours: 0, horizonDays: 30, durationMin: 30, bufferMin: 0 }) },
    user: { findMany: async ({ where }) => [...users.values()].filter((u) => matches(u, where)) },
    session: { findMany: async () => [] },
    trialSlot: {
      findUnique: async ({ where }) => slots.get(where.id) || null,
      findMany: async ({ where, orderBy }) => {
        const list = [...slots.values()].filter((s) => matches(s, where)).map(withCount);
        if (orderBy) list.sort((a, b) => a.reservedCount - b.reservedCount || a.id - b.id);
        return list;
      },
      createMany: async ({ data }) => {
        for (const row of data) {
          if ([...slots.values()].some((s) => +s.startAt === +row.startAt && s.trainerId === row.trainerId)) throw new Error("unique violation");
          const id = nextId++; slots.set(id, { id, enabled: true, reservedCount: 0, ...row });
        }
        return { count: data.length };
      },
      update: async ({ where, data }) => {
        const s = slots.get(where.id);
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === "object" && "increment" in v) s[k] += v.increment;
          else if (v && typeof v === "object" && "decrement" in v) s[k] -= v.decrement;
          else s[k] = v;
        }
        return s;
      },
      updateMany: async ({ where, data }) => { const hit = [...slots.values()].filter((s) => matches(s, where)); hit.forEach((s) => Object.assign(s, data)); return { count: hit.length }; },
      deleteMany: async ({ where }) => { for (const id of where.id.in) slots.delete(id); return { count: where.id.in.length }; },
    },
    trialBooking: {
      findUnique: async ({ where }) => { const b = bookings.find((x) => matches(x, where)); return b ? { ...b, slot: slots.get(b.slotId) } : null; },
      findMany: async ({ where }) => bookings.filter((b) => matches(b, where)),
      updateMany: async ({ where, data }) => { const hit = bookings.filter((b) => matches(b, where)); hit.forEach((b) => Object.assign(b, data)); return { count: hit.length }; },
      create: async ({ data }) => { const b = { id: `b${bookings.length + 1}`, status: "RESERVED", ...data }; bookings.push(b); return { ...b, slot: slots.get(b.slotId) }; },
    },
  };
  return db;
}
const futureDate = (daysAhead) => new Date(Date.now() + daysAhead * 86400000).toISOString().slice(0, 10);
const base = { startTime: "17:00", endTime: "18:00", durationMin: 30, bufferMin: 0, capacity: 1 };
const rows = (db) => [...db.slots.values()];

test("each chosen trainer gets one place per time, on every chosen date", async () => {
  const db = fakeDb();
  const result = await addSlots({ ...base, dates: [futureDate(3), futureDate(4)], trainerIds: [7, 8] }, db);
  assert.deepEqual(result, { added: 8, skipped: 0 });
  assert.ok(rows(db).every((s) => s.capacity === 1 && [7, 8].includes(s.trainerId)));
  const times = publicTimes(rows(db));
  assert.equal(times.length, 4, "5:00 and 5:30 on two days, each shown once even with two trainers");

  const again = await addSlots({ ...base, dates: [futureDate(3)], trainerIds: [7] }, db);
  assert.deepEqual(again, { added: 0, skipped: 2 }, "repeating a trainer's existing times is skipped, not an error");
});

test("a trainer cannot be given overlapping times, and only active trainers can be chosen", async () => {
  const db = fakeDb();
  await addSlots({ ...base, dates: [futureDate(3)], trainerIds: [7] }, db);
  await assert.rejects(addSlots({ ...base, startTime: "17:15", endTime: "17:45", dates: [futureDate(3)], trainerIds: [7] }, db), { code: "TRAINER_SLOT_OVERLAP" });
  await assert.rejects(addSlots({ ...base, dates: [futureDate(3)], trainerIds: [9] }, db), { code: "INVALID_TRAINER" });
  const before = rows(db).length;
  await addSlots({ ...base, startTime: "17:15", endTime: "17:45", dates: [futureDate(3)], trainerIds: [8] }, db);
  assert.equal(rows(db).length, before + 1, "another trainer may start at 5:15");
});

test("times without a trainer keep adding places like before", async () => {
  const db = fakeDb();
  await addSlots({ ...base, endTime: "17:30", dates: [futureDate(3)] }, db);
  await addSlots({ ...base, endTime: "17:30", dates: [futureDate(3)] }, db);
  assert.equal(rows(db).length, 1);
  assert.equal(rows(db)[0].capacity, 2);
  assert.equal(rows(db)[0].trainerId, null);
});

test("a full trainer's time falls back to another trainer free at the same time", async () => {
  const db = fakeDb();
  await addSlots({ ...base, endTime: "17:30", dates: [futureDate(3)], trainerIds: [7, 8] }, db);
  const [first] = publicTimes(rows(db));
  const learner = (n) => ({ token: String(n).repeat(64).slice(0, 64), slotId: first.id, name: `Learner ${n}`, phone: `+20100000000${n}`, locale: "en", timezone: "Africa/Cairo" });
  const a = await reserveTrial(learner(1), db);
  const b = await reserveTrial(learner(2), db);
  assert.notEqual(a.booking.slot.id, b.booking.slot.id, "the second learner got the other trainer");
  assert.deepEqual(db.bookings.map((x) => x.trainerId).sort(), [7, 8], "bookings take the time's trainer");
  assert.equal(publicTimes(rows(db)).length, 0, "the time disappears once both trainers are booked");
  await assert.rejects(reserveTrial(learner(3), db), { code: "SLOT_UNAVAILABLE" });
});

test("deleting keeps times that have bookings; close and reopen work in bulk", async () => {
  const db = fakeDb();
  await addSlots({ ...base, dates: [futureDate(3)], trainerIds: [7] }, db);
  const [booked, empty] = rows(db);
  db.bookings.push({ id: "x", slotId: booked.id, status: "CANCELLED" });
  assert.deepEqual(await bulkSlots({ ids: [booked.id, empty.id], action: "close" }, db), { changed: 2, kept: 0 });
  assert.ok(rows(db).every((s) => !s.enabled));
  assert.deepEqual(await bulkSlots({ ids: [booked.id, empty.id], action: "delete" }, db), { changed: 1, kept: 1 });
  assert.deepEqual(rows(db).map((s) => s.id), [booked.id]);
});

test("copying a day carries trainers and refuses clashes; editing can change the trainer", async () => {
  const db = fakeDb();
  await addSlots({ ...base, endTime: "17:30", dates: [futureDate(3)], trainerIds: [7] }, db);
  assert.equal(await copyDays({ source: futureDate(3), targets: [futureDate(10), futureDate(17)] }, db), 2);
  assert.ok(rows(db).every((s) => s.trainerId === 7));
  await assert.rejects(copyDays({ source: futureDate(3), targets: [futureDate(10)] }, db), { code: "TARGET_DAY_CONFLICT" });

  const [slot] = rows(db);
  const moved = await editTrialSlot(slot.id, { trainerId: 8 }, db);
  assert.equal(moved.trainerId, 8);
  await assert.rejects(editTrialSlot(slot.id, { capacity: 2 }, db), { code: "TRAINER_ONE_PLACE" });
  const unassigned = await editTrialSlot(slot.id, { trainerId: null, capacity: 3 }, db);
  assert.equal(unassigned.capacity, 3);
});

test("learners never receive trainer details", async () => {
  const { publicBooking } = await import("../../src/services/trialBookings.js");
  const trainer = { id: 7, name: "Ahmed Yasser" };
  const slot = { id: 1, startAt: new Date(), endAt: new Date(), enabled: true, capacity: 1, reservedCount: 0, trainerId: 7, trainer };
  const shown = JSON.stringify([publicTimes([slot]), publicBooking({ id: "b", name: "L", phone: "+201", locale: "en", timezone: "Africa/Cairo", status: "CONFIRMED", trainerId: 7, trainer, slot })]);
  assert.ok(!/trainer|Ahmed/i.test(shown), shown);
});
