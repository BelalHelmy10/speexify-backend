// Google Meet lessons through the website's own requests: an admin connects
// one Google account and chooses coaches; then the coach and the learner each
// read where their lesson is, through the answer every app version knows.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { meetLinksDb } from "../fixtures/meetLinksDb.js";
import { pretendGoogle } from "../fixtures/pretendGoogle.js";

process.env.GOOGLE_MEET_CLIENT_ID = "client-id";
process.env.GOOGLE_MEET_CLIENT_SECRET = "client-secret-for-tests";
process.env.FRONTEND_URL = "https://www.speexify.test";

const { prisma } = await import("../../src/lib/prisma.js");
const { default: adminRoutes } = await import("../../src/routes/meetLinks.js");
const { default: lessonRoutes } = await import("../../src/routes/backupMeeting.js");
const { default: activityRoutes } = await import("../../src/routes/sessions/crud.js");

const [ADMIN, COACH, LEARNER, STRANGER, NEW_COACH] = [1, 20, 10, 99, 21];
const MIN = 60_000;
const person = (id, role, more = {}) => ({
  id, role, name: `${role} ${id}`, email: `${id}@example.test`, isDisabled: false, deletedAt: null, passwordChangedAt: null,
  googleMeetEmail: null, callsOnMeet: false, backupMeetingUrl: null, ...more,
});
const db = meetLinksDb({
  users: [person(ADMIN, "admin"), person(COACH, "teacher"), person(LEARNER, "learner"), person(STRANGER, "learner"), person(NEW_COACH, "teacher")],
  sessions: [{
    id: 42, title: "A1 Unit 04", type: "ONE_ON_ONE", status: "scheduled", userId: LEARNER, teacherId: COACH, trainingAdminId: null, joinUrl: null,
    startAt: new Date(Date.now() + 20 * MIN), endAt: new Date(Date.now() + 50 * MIN), participants: [], classroomState: null,
    backupMeetingUrl: null, backupMeetingAt: null, backupMeetingById: null, backupMeetingReason: null, backupMeetingNote: null,
  }],
});
for (const table of ["session", "sessionMeeting", "meetLinkSettings"]) {
  for (const [method, run] of Object.entries(db[table])) prisma[table][method] = run;
}
for (const method of ["findUnique", "findMany", "update"]) prisma.user[method] = db.user[method];
prisma.meetLinkSettings.upsert = async ({ create, update }) => {
  if (db.tables.meetLinkSettings.length) return Object.assign(db.tables.meetLinkSettings[0], update);
  db.tables.meetLinkSettings.push({ mode: "off", googleEmail: null, refreshToken: null, connectedAt: null, pausedUntil: null, problem: null, problemAt: null, ...create });
  return db.tables.meetLinkSettings[0];
};
// Prisma writes to the link through its lesson; this store does it by hand.
const updateSession = prisma.session.update;
prisma.session.update = async ({ where, data: { meeting, ...data }, ...args }) => {
  await updateSession({ where, data });
  if (meeting) Object.assign(db.linkOf(where.id), meeting.update);
  return prisma.session.findUnique({ where, ...args });
};
const audits = [];
prisma.audit.create = async ({ data }) => { audits.push(data); return data; };

const google = pretendGoogle({ email: "links@gmail.test" });
globalThis.fetch = google.fetch;

const sessions = new Map();
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const id = Number(req.headers["x-test-user"]);
  if (!sessions.has(id)) sessions.set(id, { user: { id } });
  req.session = sessions.get(id);
  next();
});
app.use(adminRoutes, lessonRoutes, activityRoutes);
const as = (userId, call) => call.set("x-test-user", String(userId));
const lessonFor = (userId) => as(userId, request(app).get("/sessions/42/backup-meeting"));

async function connect() {
  const { body } = await as(ADMIN, request(app).post("/admin/meet-links/connect"));
  const url = new URL(body.url);
  return { url, state: url.searchParams.get("state") };
}

test("only admins reach the settings", async () => {
  for (const id of [COACH, LEARNER]) {
    assert.equal((await as(id, request(app).get("/admin/meet-links"))).status, 403);
    assert.equal((await as(id, request(app).get("/admin/meet-links/mode"))).status, 403);
    assert.equal((await as(id, request(app).put("/admin/meet-links/mode").send({ mode: "everyone" }))).status, 403);
    assert.equal((await as(id, request(app).post("/admin/meet-links/connect"))).status, 403);
  }
});

test("it starts switched off, and can't be switched on without a Google account", async () => {
  const { body } = await as(ADMIN, request(app).get("/admin/meet-links"));
  assert.deepEqual([body.mode, body.connected, body.configured], ["off", false, true]);
  assert.equal(body.redirectUrl, "https://www.speexify.test/admin/google-meet");
  assert.equal((await as(ADMIN, request(app).put("/admin/meet-links/mode").send({ mode: "everyone" }))).status, 409);
  assert.equal((await lessonFor(LEARNER)).body.active, false);
});

test("connecting: Google's answer counts only for the admin who asked, once, with every permission given", async () => {
  const { url, state } = await connect();
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  const finish = (body) => as(ADMIN, request(app).post("/admin/meet-links/connect/finish").send(body));
  assert.equal((await finish({ code: "code", state: "someone-elses" })).status, 400);
  // A wrong answer uses the attempt up.
  assert.equal((await finish({ code: "code", state })).status, 400);

  const done = await finish({ code: "code", state: (await connect()).state });
  assert.equal(done.status, 200);
  assert.equal(done.body.connected, true);
  assert.equal(done.body.googleEmail, "links@gmail.test");
  assert.equal(done.body.mode, "off");
  // The lasting permission is stored encrypted and never sent to a page.
  const stored = db.tables.meetLinkSettings[0].refreshToken;
  assert.ok(stored && !stored.includes("lasting-secret"));
  assert.ok(!JSON.stringify(done.body).includes(stored));
  assert.ok(!JSON.stringify(audits).includes("lasting-secret"));
});

test("connecting without one of the permissions is refused with what to do", async () => {
  const before = db.tables.meetLinkSettings[0].refreshToken;
  for (const given of ["calendar.events.owned", "meetings.space.settings"]) {
    const { url, state } = await connect();
    assert.ok(url.searchParams.get("scope").includes(given));
    globalThis.fetch = pretendGoogle({ scope: `openid email https://www.googleapis.com/auth/${given}` }).fetch;
    const done = await as(ADMIN, request(app).post("/admin/meet-links/connect/finish").send({ code: "code", state }));
    globalThis.fetch = google.fetch;
    assert.equal(done.status, 400);
    assert.match(done.body.error, /tick every box/);
    assert.equal(db.tables.meetLinkSettings[0].refreshToken, before);
  }
});

test("a coach's Google address can be saved, and isn't needed", async () => {
  const change = (body) => as(ADMIN, request(app).patch(`/admin/meet-links/coaches/${COACH}`).send(body));
  const without = await change({ onMeet: true });
  assert.deepEqual([without.status, without.body.coaches.find((c) => c.id === COACH).onMeet], [200, true]);
  assert.equal((await change({ googleEmail: "not an address" })).status, 400);
  assert.equal((await as(ADMIN, request(app).patch(`/admin/meet-links/coaches/${LEARNER}`).send({ onMeet: true }))).status, 404);
  const saved = await change({ googleEmail: " Mona@Gmail.test ", onMeet: true });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.coaches.find((c) => c.id === COACH), { id: COACH, name: "teacher 20", email: "20@example.test", googleEmail: "mona@gmail.test", onMeet: true });
  // Still switched off for everyone.
  assert.equal(google.liveEvents().length, 0);
});

test("switched on, the lesson has its link at once and each person reads what they need", async () => {
  const on = await as(ADMIN, request(app).put("/admin/meet-links/mode").send({ mode: "chosen" }));
  assert.equal(on.body.lessons[0].state, "meet");
  assert.deepEqual((await as(ADMIN, request(app).get("/admin/meet-links/mode"))).body, { mode: "chosen" });
  const { url } = on.body.lessons[0];
  assert.match(url, /^https:\/\/meet\.google\.com\//);

  const learner = (await lessonFor(LEARNER)).body;
  assert.deepEqual([learner.active, learner.planned, learner.url, learner.startedBy], [true, true, url, null]);
  assert.ok(!JSON.stringify(learner).includes("mona@gmail.test"), "learners never see the coach's Google address");
  assert.equal(google.isOpen(url), true);
  const coach = (await lessonFor(COACH)).body;
  assert.equal(coach.url, url);
  assert.match(coach.message, /رابط جلستك هنا/);
  assert.equal((await lessonFor(STRANGER)).status, 403);

  const page = (await as(LEARNER, request(app).get("/sessions/42"))).body.session;
  assert.deepEqual([page.backupMeetingUrl, page.onMeet, page.meeting], [url, true, undefined]);
  assert.equal((await as(COACH, request(app).get("/sessions/42"))).body.session.backupMeetingUrl, url);
});

test("a second tap on Google Meet changes nothing, and nobody is told anything moved", async () => {
  for (const id of [LEARNER, COACH]) {
    const { status, body } = await as(id, request(app).post("/sessions/42/backup-meeting").send({}));
    assert.deepEqual([status, body.alreadyActive, body.planned], [200, true, true]);
  }
  assert.equal(db.tables.session[0].backupMeetingAt, null);
});

test("the coach can bring the lesson back, and go to its own link again", async () => {
  const link = db.linkOf(42).url;
  assert.equal((await as(LEARNER, request(app).delete("/sessions/42/backup-meeting"))).status, 403);
  const back = await as(COACH, request(app).delete("/sessions/42/backup-meeting"));
  assert.equal(back.body.active, false);
  assert.equal((await lessonFor(LEARNER)).body.active, false);
  const { body } = await as(ADMIN, request(app).get("/admin/meet-links"));
  assert.equal(body.lessons[0].state, "moved_back");
  // Plan B then uses the lesson's link, though this coach saved none of their own.
  assert.equal((await lessonFor(LEARNER)).body.canMove, true);
  assert.equal((await lessonFor(COACH)).body.teacherLink, link);
  Object.assign(db.linkOf(42), { active: true, movedBackAt: null });
});

test("a test link is made on its own, and Google's setup problem is explained", async () => {
  const good = await as(ADMIN, request(app).post("/admin/meet-links/test").send({ googleEmail: "mona@gmail.test" }));
  assert.match(good.body.url, /^https:\/\/meet\.google\.com\//);
  google.failNext = [{ status: 403, reason: "accessNotConfigured" }];
  const bad = await as(ADMIN, request(app).post("/admin/meet-links/test").send({}));
  assert.equal(bad.status, 502);
  assert.match(bad.body.error, /Google Calendar API/);
  google.failMeet = [{ status: 403, reason: "PERMISSION_DENIED" }];
  const refused = await as(ADMIN, request(app).post("/admin/meet-links/test").send({}));
  assert.match(refused.body.error, /without asking/);
});

test("booking a class puts its Google Meet link in the learner's and the coach's email", async (t) => {
  const { sendBookingNotifications } = await import("../../src/services/notificationsService.js");
  const emails = [];
  const before = { delivery: prisma.notificationDelivery.create, notification: prisma.notification.create, suppressed: prisma.emailSuppression.findMany };
  t.after(() => {
    prisma.notificationDelivery.create = before.delivery;
    prisma.notification.create = before.notification;
    prisma.emailSuppression.findMany = before.suppressed;
  });
  prisma.notificationDelivery.create = async ({ data }) => { emails.push(data); return { id: emails.length }; };
  prisma.notification.create = async ({ data }) => ({ id: 1, ...data });
  prisma.emailSuppression.findMany = async () => [];
  db.tables.meetLinkSettings[0].mode = "everyone";

  for (const [id, isTrial] of [[77, false], [78, true]]) {
    emails.length = 0;
    const startAt = new Date(Date.now() + (60 + id) * 24 * 60 * MIN);
    const lesson = { ...db.tables.session[0], id, isTrial, startAt, endAt: new Date(+startAt + 30 * MIN), createdAt: new Date() };
    db.tables.session.push(lesson);
    await sendBookingNotifications({ session: lesson, learnerIds: [LEARNER], teacherId: COACH, bookedBy: ADMIN });
    const { url } = db.linkOf(id);
    assert.match(url, /^https:\/\/meet\.google\.com\//);
    for (const to of [LEARNER, COACH]) {
      const email = emails.find((e) => e.recipient === `${to}@example.test`);
      // Their own link, which records the click and goes on to this one.
      assert.match(email.bodyHtml, new RegExp(`/go/${id}-${to}-[\\w-]{16}\\?s=email&amp;m=${url.split("/").at(-1)}"`), `lesson ${id}, person ${to}`);
      assert.ok(!email.bodyHtml.includes(url));
    }
  }
  assert.notEqual(db.linkOf(77).url, db.linkOf(78).url);
  db.removeSession(77);
  db.removeSession(78);
});

test("switching off sends the lesson to the classroom even while Google is down", async () => {
  globalThis.fetch = async () => { throw new TypeError("down"); };
  const off = await as(ADMIN, request(app).put("/admin/meet-links/mode").send({ mode: "off" }));
  globalThis.fetch = google.fetch;
  assert.equal(off.status, 200);
  assert.equal(off.body.lessons[0].state, "classroom");
  assert.equal((await lessonFor(LEARNER)).body.active, false);
});

test("disconnecting tells Google and forgets the permission", async () => {
  const done = await as(ADMIN, request(app).delete("/admin/meet-links/connection"));
  assert.deepEqual([done.body.connected, done.body.mode], [false, "off"]);
  assert.equal(google.revoked, true);
  assert.equal(db.tables.meetLinkSettings[0].refreshToken, null);
});
