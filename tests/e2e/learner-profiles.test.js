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

test("learner pages for trainers and learners: who can open what, on real PostgreSQL", { skip: !disposableDatabase() }, async (t) => {
  const { prisma } = await import("../../src/lib/prisma.js");
  const { default: router } = await import("../../src/routes/learnerViews.js");
  const { buildUserPrivacyExport } = await import("../../src/services/privacyService.js");
  const userIds = [], slotIds = [];
  t.after(async () => {
    await prisma.trialBooking.deleteMany({ where: { slotId: { in: slotIds } } });
    await prisma.trialSlot.deleteMany({ where: { id: { in: slotIds } } });
    await prisma.session.deleteMany({ where: { teacherId: { in: userIds } } });
    await prisma.audit.deleteMany({ where: { actorId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });
  const days = (n) => new Date(Date.now() + n * 86400000);
  const makeUser = async (role, name, over = {}) => {
    const user = await prisma.user.create({ data: { role, name, email: `${randomBytes(8).toString("hex")}@example.test`, hashedPassword: "test-only", ...over } });
    userIds.push(user.id);
    return user;
  };
  const [admin, mona, karim] = [await makeUser("admin", "Admin"), await makeUser("teacher", "Mona"), await makeUser("teacher", "Karim")];
  const names = ["now", "ahead", "old", "cancelled", "leftover", "missedOnly", "group", "groupGone", "trial", "trialUnlinked", "karims"];
  const L = {};
  for (const name of names) L[name] = await makeUser("learner", name, { phone: "+201001234567" });
  const lesson = (day, teacher, over, seats) => prisma.session.create({ data: { title: "Lesson", startAt: days(day), endAt: new Date(+days(day) + 3600000), status: day > 0 ? "scheduled" : "completed", teacherId: teacher.id, ...over, participants: { create: seats } } });
  const own = (day, who, teacher = mona, over = {}, seat = "booked") => lesson(day, teacher, { userId: who.id, ...over }, [{ userId: who.id, status: seat }]);
  await own(-5, L.now); await own(3, L.ahead); await own(-120, L.old); await own(-5, L.cancelled, mona, { status: "canceled" });
  await own(-5, L.missedOnly, mona, {}, "no_show"); await own(-5, L.karims, karim);
  await lesson(-5, mona, { userId: L.now.id }, [{ userId: L.leftover.id }]);
  await lesson(-5, mona, { type: "GROUP" }, [{ userId: L.group.id }, { userId: L.groupGone.id, status: "canceled" }]);
  await lesson(-5, mona, { type: "TRAINING" }, [{ userId: L.karims.id }]);
  for (const [who, learnerId] of [[L.trial, L.trial.id], [L.trialUnlinked, null]]) {
    const slot = await prisma.trialSlot.create({ data: { startAt: days(-4 - slotIds.length), endAt: new Date(+days(-4 - slotIds.length) + 1800000) } });
    slotIds.push(slot.id);
    await prisma.trialBooking.create({ data: { tokenHash: randomBytes(16).toString("hex"), slotId: slot.id, name: who.name, phone: who.phone, status: "COMPLETED", trainerId: mona.id, learnerId } });
  }
  // The learner Mona and Karim share: Karim's rating is not Mona's to read.
  const shared = await own(-8, L.now, karim);
  await prisma.learnerSessionFeedback.create({ data: { sessionId: shared.id, learnerId: L.now.id, rating: 1, improvements: "private words" } });
  await prisma.learnerNote.create({ data: { learnerId: L.now.id, body: "private note" } });
  await prisma.learnerProfile.create({ data: { userId: L.now.id, goodToKnow: "starts shy", tags: ["private tag"] } });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: Number(req.headers["x-test-user"]) }, asUserId: Number(req.headers["x-view-as"]) || undefined, destroy: (cb) => cb?.() }; next(); });
  app.use(router);
  const send = (method, url, user, body, as) => request(app)[method](url).set("x-test-user", String(user.id)).set("x-view-as", String(as?.id || "")).send(body);

  const open = [];
  for (const name of names) if ((await send("get", `/teaching/learners/${L[name].id}`, mona)).status === 200) open.push(name);
  assert.deepEqual(open, ["now", "ahead", "missedOnly", "group", "trial"]);
  const list = (await send("get", "/teaching/learners", mona)).body.items;
  assert.deepEqual(list.map((l) => l.name).sort(), [...open].sort());
  assert.doesNotMatch(JSON.stringify(list), /@example|\+2010|stage|sessionsLeft|tags/);
  // An account that doesn't exist gets the same answer as someone else's learner.
  const [denied, missing] = [await send("get", `/teaching/learners/${L.karims.id}`, mona), await send("get", "/teaching/learners/999999999", mona)];
  assert.deepEqual([denied.status, denied.body], [missing.status, missing.body]);
  assert.equal(denied.status, 403);
  for (const who of [admin, L.now]) assert.equal((await send("get", "/teaching/learners", who)).status, 403);

  const page = JSON.stringify((await send("get", `/teaching/learners/${L.now.id}`, mona)).body);
  assert.match(page, /starts shy/);
  assert.doesNotMatch(page, /private|@example|\+2010/);
  // The learner's own page, and what they may change on it.
  const me = (await send("get", "/me/journey", L.now)).body;
  assert.equal(me.learner.name, "now");
  assert.doesNotMatch(JSON.stringify(me), /private|starts shy|@example|\+2010/);
  assert.equal((await send("patch", "/me/journey/about", L.now, { goal: " Travel " })).body.about.goal, "Travel");
  for (const bad of [{ goodToKnow: "x" }, { tags: ["x"] }, { focus: "x" }, {}]) assert.equal((await send("patch", "/me/journey/about", L.now, bad)).status, 400);
  const kept = await prisma.learnerProfile.findUnique({ where: { userId: L.now.id } });
  assert.deepEqual([kept.goal, kept.goodToKnow, kept.tags], ["Travel", "starts shy", ["private tag"]]);
  for (const who of [mona, admin]) assert.equal((await send("get", "/me/journey", who)).status, 403);
  // Their export has their own words, not the team's.
  const mine = JSON.stringify((await buildUserPrivacyExport(L.now.id)).datasets.aboutMe);
  assert.equal(mine, JSON.stringify({ goal: "Travel", job: null, interests: null }));

  // An admin viewing as them sees their version, and can't change it.
  assert.equal((await send("get", "/me/journey", admin, undefined, L.now)).status, 200);
  assert.equal((await send("patch", "/me/journey/about", admin, { goal: "x" }, L.now)).status, 403);
  assert.equal((await send("get", "/teaching/learners", admin, undefined, mona)).body.items.length, 5);
});
