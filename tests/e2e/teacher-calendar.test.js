import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { once } from "node:events";
const url = process.env.CALENDAR_TEST_DATABASE_URL;
test("teacher calendar · authenticated hours and automatic trial lifecycle", { skip: !url }, async (t) => {
  const target = new URL(url);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.searchParams.get("application_name"), "speexify_calendar_qa");
  const db = new PrismaClient({ datasources: { db: { url } } });
  globalThis.prisma = db;
  const { default: router } = await import("../../src/routes/teacher-calendar.js");
  const userIds = [],
    slotIds = [];
  t.after(async () => {
    await db.trialBooking.deleteMany({ where: { slotId: { in: slotIds } } });
    await db.trialSlot.deleteMany({ where: { id: { in: slotIds } } });
    await db.session.deleteMany({ where: { teacherId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.$disconnect();
  });
  const make = async (role) => {
    const u = await db.user.create({
      data: { role, name: role, hashedPassword: "test", email: randomUUID() + "@example.test" },
    });
    userIds.push(u.id);
    return u.id;
  };
  const admin = await make("admin"),
    teacherId = await make("teacher"),
    other = await make("teacher"),
    learner = await make("learner");
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.session = { user: req.get("uid") ? { id: Number(req.get("uid")) } : null };
    next();
  });
  app.use(router);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const api = request(server),
    get = (date = "2027-01-03") =>
      api
        .get("/?date=" + date)
        .set("uid", String(admin))
        .expect(200)
        .then((res) => res.body);
  const post = (data, status = 204) =>
    api
      .post("/hours")
      .set("uid", String(admin))
      .send({ teacherId, ...data })
      .expect(status);
  await api.get("/").expect(401);
  await api.get("/").set("uid", String(learner)).expect(403);
  await api.post("/hours").set("uid", String(teacherId)).send({}).expect(403);
  const hours = { weekdays: [0, 3], startTime: "09:00", endTime: "13:00" };
  await post({ ...hours, teacherId: learner }, 404);
  await post({ ...hours, endTime: "09:00" }, 400);
  await post({ ...hours, weekdays: [], date: "2027-01-03" }, 400);
  await post(hours);
  await post({ ...hours, weekdays: [0, 5] }, 409);
  await post({ date: "2027-01-03", startTime: "15:00", endTime: "17:00" });
  const mine = (r) => r.hours.filter((x) => x.userId === teacherId);
  const initial = mine(await get());
  assert.equal(initial.length, 3);
  assert.equal(mine(await get("2027-07-04")).length, 2);
  assert.ok(mine(await get("2027-07-04")).every((x) => x.start.endsWith("09:00")));
  const { id, updatedAt } = initial.find((r) => r.dayOfWeek === 0);
  await post({ id, updatedAt, startTime: "09:30", endTime: "13:30" });
  await post({ id, updatedAt, remove: true }, 409);
  const changed = mine(await get()).find((r) => r.id === id);
  assert.equal(changed.start, "2027-01-03 09:30");
  const startAt = new Date("2027-01-03T08:00:00Z"),
    endAt = new Date(+startAt + 1800000);
  const session = await db.session.create({
    data: { title: "Manual trial", isTrial: true, userId: learner, teacherId, startAt, endAt },
  });
  const slot = await db.trialSlot.create({ data: { trainerId: teacherId, startAt, endAt, bufferMin: 10 } });
  slotIds.push(slot.id);
  const book = { slotId: slot.id, tokenHash: randomUUID(), phone: "private-test-phone", name: "Student" };
  const booking = await db.trialBooking.create({
    data: { ...book, trainerId: teacherId, sessionId: session.id },
  });
  const trials = (r) => r.events.filter((e) => e.kind === "trial" && userIds.includes(e.teacherId));
  const snapshot = await get();
  assert.equal(trials(snapshot).length, 1);
  assert.equal(snapshot.events.filter((e) => e.teacherId === teacherId && e.kind === "buffer").length, 2);
  assert.ok(!JSON.stringify(snapshot).includes(book.phone));
  await db.session.update({
    where: { id: session.id },
    data: {
      teacherId: other,
      startAt: new Date(+startAt + 7 * 86400000),
      endAt: new Date(+endAt + 7 * 86400000),
    },
  });
  assert.equal(trials(await get()).length, 0);
  assert.equal(trials(await get("2027-01-10"))[0].teacherId, other);
  await db.session.update({ where: { id: session.id }, data: { status: "canceled" } });
  assert.equal(trials(await get("2027-01-10")).length, 0);
  await db.trialBooking.update({ where: { id: booking.id }, data: { trainerId: null, sessionId: null } });
  assert.ok((await get()).events.some((e) => e.id === "b" + booking.id && e.teacherId === null));
  await db.trialBooking.update({ where: { id: booking.id }, data: { status: "CANCELLED" } });
  assert.ok(!(await get()).events.some((e) => e.id === "b" + booking.id));
  await db.session.create({ data: { title: "Unlinked", isTrial: true, teacherId, startAt, endAt } });
  await db.session.create({ data: { title: "Class", teacherId: other, startAt, endAt } });
  const last = await get();
  assert.equal(trials(last).length, 1);
  assert.ok(last.events.some((e) => e.teacherId === other && e.kind === "class"));
  await post({ id, updatedAt: changed.updatedAt, remove: true });
  assert.equal(mine(await get()).length, 2);
});
