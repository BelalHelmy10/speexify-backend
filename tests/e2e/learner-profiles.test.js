// Runs the learner profiles' server side against a real PostgreSQL database.
// It only runs on a local database named speexify_test (the one CI creates),
// so it can never touch real data.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import express from "express";
import request from "supertest";

function disposableDatabase() {
  try {
    const url = new URL(process.env.DATABASE_URL || "");
    return ["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/speexify_test";
  } catch {
    return false;
  }
}

test("learner profiles: the page, the list, notes, cancellations and privacy on real PostgreSQL", { skip: !disposableDatabase() }, async (t) => {
  const { prisma } = await import("../../src/lib/prisma.js");
  const { default: router } = await import("../../src/routes/admin/learnerProfilesRoutes.js");
  const { default: lifecycle } = await import("../../src/routes/sessions/lifecycle.js");
  const { anonymizeUserForPrivacyDeletion } = await import("../../src/services/privacyService.js");
  const userIds = [], packageIds = [];
  t.after(async () => {
    await prisma.creditDebit.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.sessionFeedback.deleteMany({ where: { teacherId: { in: userIds } } });
    await prisma.session.deleteMany({ where: { OR: [{ userId: { in: userIds } }, { teacherId: { in: userIds } }] } });
    await prisma.userPackage.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.order.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.package.deleteMany({ where: { id: { in: packageIds } } });
    await prisma.audit.deleteMany({ where: { actorId: { in: userIds } } });
    await prisma.notificationDelivery.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });
  const days = (n) => new Date(Date.now() + n * 86400000);
  const makeUser = async (role, over = {}) => {
    const user = await prisma.user.create({ data: { role, name: `QA ${role}`, email: `${randomBytes(8).toString("hex")}@example.test`, hashedPassword: "test-only", ...over } });
    userIds.push(user.id);
    return user;
  };
  const admin = await makeUser("admin");
  const coach = await makeUser("teacher", { name: "Coach Mona" });
  const sara = await makeUser("learner", { name: "Sara", phone: "01001234567" });
  const other = await makeUser("learner", { name: "Other" });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: Number(req.headers["x-test-user"]) }, destroy: (cb) => cb?.() }; next(); });
  app.use(router);
  app.use(lifecycle);
  const send = (method, url, body, user = admin.id) => request(app)[method](url).set("x-test-user", String(user)).send(body);
  const base = `/admin/learner-profiles/${sara.id}`;

  // Admins only, for every route.
  for (const person of [coach, sara]) {
    assert.equal((await send("get", "/admin/learner-profiles", undefined, person.id)).status, 403);
    assert.equal((await send("get", base, undefined, person.id)).status, 403);
    assert.equal((await send("patch", base, { job: "x" }, person.id)).status, 403);
    assert.equal((await send("post", `${base}/notes`, { body: "x" }, person.id)).status, 403);
  }
  assert.equal((await send("get", "/admin/learner-profiles/999999999")).body.code, "LEARNER_NOT_FOUND");
  assert.equal((await send("get", `/admin/learner-profiles/${coach.id}`)).body.code, "NOT_A_LEARNER");

  // A brand-new account opens without errors.
  const blank = (await send("get", `/admin/learner-profiles/${other.id}`)).body;
  assert.equal(blank.stage, "signed_up");
  assert.deepEqual(blank.attention.map((a) => a.code), ["no_phone"]);

  const catalog = await prisma.package.create({ data: { title: "QA pack" } });
  packageIds.push(catalog.id);
  const order = await prisma.order.create({ data: { id: `qa-${randomBytes(6).toString("hex")}`, amountCents: 400000, status: "paid", userId: sara.id, packageId: catalog.id } });
  const pack = await prisma.userPackage.create({ data: { userId: sara.id, packageId: catalog.id, orderId: order.id, title: "QA pack", minutesPerSession: 60, sessionsTotal: 8, sessionsUsed: 4 } });
  const lesson = (day, status, seat, over = {}) => prisma.session.create({
    data: {
      title: "Lesson", startAt: days(day), endAt: new Date(+days(day) + 3600000), status, userId: sara.id, teacherId: coach.id,
      participants: { create: { userId: sara.id, status: seat, ...(seat === "no_show" ? { absenceMarkedAt: new Date() } : {}) } }, ...over,
    },
  });
  const first = await lesson(-20, "completed", "booked");
  await prisma.sessionFeedback.create({ data: { sessionId: first.id, teacherId: coach.id, messageToLearner: "Great start" } });
  await prisma.learnerSessionFeedback.create({ data: { sessionId: first.id, learnerId: sara.id, rating: 3, improvements: "More speaking" } });
  await lesson(-10, "completed", "no_show");
  await lesson(-5, "completed", "no_show");
  const ahead = await lesson(4, "scheduled", "booked");
  const soon = await lesson(0.2, "scheduled", "booked");
  await prisma.creditDebit.createMany({ data: [ahead, soon].map((s) => ({ sessionId: s.id, userId: sara.id, userPackageId: pack.id, minutes: 60 })) });
  // Sara's seat on someone else's one-on-one is a leftover, not her session.
  await prisma.session.create({ data: { title: "Not hers", startAt: days(-3), endAt: days(-2.9), status: "completed", userId: other.id, teacherId: coach.id, participants: { create: [{ userId: sara.id }, { userId: other.id }] } } });
  // A group where only her seat was cancelled, by an admin.
  const group = await prisma.session.create({ data: { title: "Group", type: "GROUP", startAt: days(-7), endAt: days(-6.9), status: "completed", teacherId: coach.id, participants: { create: [{ userId: sara.id, status: "canceled" }, { userId: other.id }] } } });
  await prisma.audit.create({ data: { actorId: admin.id, action: "session_remove_participant", entity: "Session", entityId: group.id, meta: { removedUserId: sara.id } } });

  // She cancels one session in time and one too late: who, when and the credit are kept.
  assert.equal((await send("post", `/sessions/${ahead.id}/cancel`, {}, sara.id)).body.refunded, true);
  assert.equal((await send("post", `/sessions/${soon.id}/cancel`, {}, sara.id)).body.refunded, false);
  await send("post", `/sessions/${soon.id}/cancel`, {}, sara.id);
  assert.equal(await prisma.audit.count({ where: { action: "session_cancel", entityId: soon.id } }), 1);

  await prisma.appPushToken.create({ data: { userId: sara.id, token: `qa-${randomBytes(6).toString("hex")}`, platform: "ios" } });
  const page = (await send("get", base)).body;
  assert.deepEqual(page.learner.app, ["ios"]);
  const { attended, missed, cancelled, upcoming, attendanceRate, missedInARow, sessionsLeft } = page.summary;
  assert.deepEqual({ attended, missed, cancelled, upcoming, attendanceRate, missedInARow, sessionsLeft }, { attended: 1, missed: 2, cancelled: 3, upcoming: 0, attendanceRate: 33, missedInARow: 2, sessionsLeft: 5 });
  assert.equal(page.stage, "quiet");
  assert.equal(page.learner.whatsapp, "+201001234567");
  assert.ok(!page.sessions.some((s) => s.title === "Not hers"));
  const cancelOf = (id) => page.sessions.find((s) => s.id === id).cancellation;
  assert.deepEqual([cancelOf(ahead.id).by, cancelOf(ahead.id).counted], ["learner", false]);
  assert.deepEqual([cancelOf(soon.id).by, cancelOf(soon.id).counted], ["learner", true]);
  assert.ok(cancelOf(soon.id).hoursBefore < 5);
  assert.deepEqual([cancelOf(group.id).by, cancelOf(group.id).byName, cancelOf(group.id).counted], ["team", "QA admin", null]);
  assert.deepEqual(page.coaches.map((c) => [c.name, c.sessions]), [["Coach Mona", 1]]);
  assert.deepEqual(page.paid, [{ currency: "EGP", cents: 400000 }]);
  assert.equal(page.sessions.find((s) => s.id === first.id).messageToLearner, "Great start");
  assert.deepEqual(page.attention.map((a) => a.code), ["missed_in_a_row", "nothing_booked", "low_rating", "absence_to_review", "no_report"]);

  const listed = (await send("get", "/admin/learner-profiles")).body.items;
  const mine = listed.find((l) => l.id === sara.id);
  assert.ok(!listed.some((l) => l.id === coach.id));
  assert.deepEqual([mine.attended, mine.missed, mine.cancelled, mine.stage, mine.sessionsLeft, mine.coach.name], [1, 2, 3, "quiet", 5, "Coach Mona"]);

  // About: only what is sent changes, tags don't repeat.
  const about = (await send("patch", base, { job: " Accountant ", birthday: "1995-02-28", tags: ["VIP", "vip", "IELTS"] })).body.about;
  assert.deepEqual([about.job, about.birthday, about.tags], ["Accountant", "1995-02-28", ["VIP", "IELTS"]]);
  const again = (await send("patch", base, { job: "", goal: "Work abroad" })).body.about;
  assert.deepEqual([again.job, again.goal, again.birthday], ["", "Work abroad", "1995-02-28"]);
  for (const bad of [{}, { birthday: "1995-02-31" }, { birthday: "2099-01-01" }, { role: "admin" }, { tags: [""] }]) {
    assert.equal((await send("patch", base, bad)).status, 400, JSON.stringify(bad));
  }

  // Notes: pinned first; pinning isn't an edit; another learner's note can't be reached.
  const one = (await send("post", `${base}/notes`, { body: "Called her", kind: "call" })).body.note;
  await send("post", `${base}/notes`, { body: "Second" });
  assert.equal((await send("post", `${base}/notes`, { body: "  " })).status, 400);
  const pinned = (await send("patch", `${base}/notes/${one.id}`, { pinned: true })).body.note;
  assert.deepEqual([pinned.pinned, pinned.edited, pinned.author], [true, false, "QA admin"]);
  assert.deepEqual((await send("get", base)).body.notes.map((n) => n.body), ["Called her", "Second"]);
  assert.equal((await send("patch", `/admin/learner-profiles/${other.id}/notes/${one.id}`, { body: "x" })).status, 404);
  assert.equal((await send("delete", `${base}/notes/${one.id}`)).status, 200);
  assert.equal((await send("delete", `${base}/notes/${one.id}`)).status, 404);

  // Deleting the account removes what the team wrote about them.
  await anonymizeUserForPrivacyDeletion({ userId: sara.id });
  assert.equal(await prisma.learnerNote.count({ where: { learnerId: sara.id } }), 0);
  assert.equal(await prisma.learnerProfile.count({ where: { userId: sara.id } }), 0);
  assert.ok(!(await send("get", "/admin/learner-profiles")).body.items.some((l) => l.id === sara.id));
});
