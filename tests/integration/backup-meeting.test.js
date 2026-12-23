// Plan B: a teacher saves their Google Meet link once, then moves a failing
// lesson to it with one tap. Only Meet links are accepted, learners are told
// once, and they see the link but not the teacher's tools. A one-to-one
// learner who can't connect can move their own lesson; in a group, or when the
// teacher has no link, their tap only tells the teacher.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";

process.env.WHATSAPP_BACKUP_TEMPLATE = "class_moved_to_meet";
process.env.YCLOUD_API_KEY = "test-key";
process.env.WHATSAPP_FROM = "+201000000000";

const { default: router } = await import("../../src/routes/backupMeeting.js");
const { prisma } = await import("../../src/lib/prisma.js");

const TEACHER = 20;
const LEARNER = 10;
const OTHER_LEARNER = 11;
const STRANGER = 99;
const ADMIN = 1;

const users = new Map([
  [ADMIN, { id: ADMIN, role: "admin", name: "Admin" }],
  [TEACHER, { id: TEACHER, role: "teacher", name: "Mona Adel", backupMeetingUrl: null, backupMeetingCheckedAt: null }],
  [LEARNER, { id: LEARNER, role: "learner", name: "Sara Ali", email: "sara@example.test", phone: "01012345678" }],
  [OTHER_LEARNER, { id: OTHER_LEARNER, role: "learner", name: "Omar", email: "omar@example.test", phone: null }],
  [STRANGER, { id: STRANGER, role: "learner", name: "Stranger" }],
]);
const lesson = {
  id: 42, title: "A1 Unit 04", type: "GROUP", status: "scheduled", userId: null, teacherId: TEACHER, trainingAdminId: null,
  startAt: new Date(Date.now() - 10 * 60_000), endAt: new Date(Date.now() + 50 * 60_000),
  backupMeetingUrl: null, backupMeetingAt: null, backupMeetingById: null, backupMeetingReason: null, backupMeetingNote: null,
  participants: [{ userId: LEARNER, status: "booked" }, { userId: OTHER_LEARNER, status: "booked" }, { userId: STRANGER, status: "canceled" }],
};
const notifications = [];
const deliveries = [];
const emails = [];
const audits = [];

const withAuthFields = (user) => user && { email: `${user.id}@example.test`, isDisabled: false, passwordChangedAt: null, ...user };
prisma.user.findUnique = async ({ where }) => withAuthFields(users.get(where.id));
prisma.user.update = async ({ where, data }) => {
  Object.assign(users.get(where.id), data);
  return withAuthFields(users.get(where.id));
};
prisma.user.findMany = async ({ where }) => (where.id?.in || [...users.keys()])
  .map((id) => withAuthFields(users.get(id)))
  .filter((u) => u && (!where.role || where.role.in.includes(u.role)))
  .map((u) => ({ ...u, pushSubscriptions: [] }));
const sessionView = () => ({ ...lesson, teacher: { id: TEACHER, name: users.get(TEACHER).name, backupMeetingUrl: users.get(TEACHER).backupMeetingUrl } });
prisma.session.findUnique = async ({ where }) => (where.id === lesson.id ? sessionView() : null);
prisma.session.update = async ({ data }) => {
  Object.assign(lesson, data);
  return sessionView();
};
// Like the database: the move counts only if nobody moved the lesson first.
prisma.session.updateMany = async ({ where, data }) => {
  if (where.id !== lesson.id || where.backupMeetingUrl !== lesson.backupMeetingUrl) return { count: 0 };
  Object.assign(lesson, data);
  return { count: 1 };
};
prisma.session.findMany = async () => (lesson.backupMeetingAt ? [{ ...lesson, teacher: { name: "Mona Adel" } }] : []);
prisma.notification.create = async ({ data }) => {
  if (data.deliveryKey && notifications.some((n) => n.deliveryKey === data.deliveryKey)) throw Object.assign(new Error("duplicate"), { code: "P2002" });
  notifications.push(data);
  return { id: notifications.length, ...data };
};
prisma.notificationDelivery.createMany = async ({ data }) => {
  deliveries.push(...data);
  return { count: data.length };
};
prisma.notificationDelivery.create = async ({ data }) => {
  emails.push(data);
  return { id: emails.length };
};
prisma.emailSuppression.findMany = async () => [];
prisma.audit.create = async ({ data }) => {
  audits.push(data);
  return data;
};

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.session = { user: { id: Number(req.headers["x-test-user"]) } };
  next();
});
app.use(router);
const as = (userId, call) => call.set("x-test-user", String(userId));

test("a teacher saves only a real Google Meet link, written the standard way", async () => {
  const bad = await as(TEACHER, request(app).put("/me/backup-meeting").send({ url: "https://zoom.us/j/123" }));
  assert.equal(bad.status, 400);
  const lookalike = await as(TEACHER, request(app).put("/me/backup-meeting").send({ url: "https://meet.google.com.evil.test/abc-defg-hij" }));
  assert.equal(lookalike.status, 400);

  const saved = await as(TEACHER, request(app).put("/me/backup-meeting").send({ url: "  Meet.Google.com/ABC-defg-HIJ?authuser=0 " }));
  assert.equal(saved.status, 200);
  assert.equal(saved.body.url, "https://meet.google.com/abc-defg-hij");
  assert.equal(saved.body.checkedAt, null);

  const learner = await as(LEARNER, request(app).put("/me/backup-meeting").send({ url: "meet.google.com/abc-defg-hij" }));
  assert.equal(learner.status, 403);
});

test("an admin marks a link checked, and changing the link clears the check", async () => {
  const notAdmin = await as(TEACHER, request(app).patch(`/admin/backup-meetings/${TEACHER}`).send({ checked: true }));
  assert.equal(notAdmin.status, 403);
  const checked = await as(ADMIN, request(app).patch(`/admin/backup-meetings/${TEACHER}`).send({ checked: true }));
  assert.equal(checked.status, 200);
  assert.ok(checked.body.checkedAt);

  const same = await as(TEACHER, request(app).put("/me/backup-meeting").send({ url: "https://meet.google.com/abc-defg-hij" }));
  assert.ok(same.body.checkedAt, "saving the same link keeps the check");
  const changed = await as(TEACHER, request(app).put("/me/backup-meeting").send({ url: "https://meet.google.com/xyz-abcd-efg" }));
  assert.equal(changed.body.checkedAt, null);
  await as(TEACHER, request(app).put("/me/backup-meeting").send({ url: "https://meet.google.com/abc-defg-hij" }));
});

test("someone outside the lesson can neither see nor move it", async () => {
  for (const call of [request(app).get("/sessions/42/backup-meeting"), request(app).post("/sessions/42/backup-meeting").send({})]) {
    const stranger = await as(STRANGER, call);
    assert.equal(stranger.status, 403, "a canceled seat does not see the link");
  }
  const madeUp = await as(TEACHER, request(app).post("/sessions/42/backup-meeting").send({ reason: "bored" }));
  assert.equal(madeUp.status, 400);
  assert.equal(lesson.backupMeetingUrl, null);
});

test("in a group, a stuck learner's tap tells the teacher and moves nobody", async () => {
  const res = await as(OTHER_LEARNER, request(app).post("/sessions/42/backup-meeting").send({ url: "meet.google.com/bad-link-xxx" }));
  assert.equal(res.status, 200);
  assert.equal(res.body.requested, true);
  assert.equal(res.body.coachTold, true);
  assert.equal(res.body.canMove, false);
  assert.equal(res.body.active, false);
  assert.equal(res.body.url, null, "the teacher's link stays private until the lesson moves");
  assert.equal(res.body.teacherLink, undefined);
  assert.equal(lesson.backupMeetingUrl, null);
  assert.equal(notifications.length, 1);
  const [notice] = notifications;
  assert.equal(notice.userId, TEACHER);
  assert.equal(notice.type, "backup_requested");
  assert.equal(notice.title, "Omar can't connect to the lesson");
  assert.equal(notice.data.learnerName, "Omar");
  assert.equal(notice.data.joinUrl, undefined);

  await as(OTHER_LEARNER, request(app).post("/sessions/42/backup-meeting").send({}));
  assert.equal(notifications.length, 1, "tapping again doesn't ring the teacher again");
  notifications.length = 0;
});

test("switching moves the lesson and tells every learner once", async () => {
  const res = await as(TEACHER, request(app).post("/sessions/42/backup-meeting").send({ reason: "microphone", note: "No audio from Sara" }));
  assert.equal(res.status, 200);
  assert.equal(res.body.active, true);
  assert.equal(res.body.url, "https://meet.google.com/abc-defg-hij");
  assert.match(res.body.message, /Google Meet/);
  assert.equal(res.body.message.split("\n")[0], "جلستك اتنقلت لرابط بديل. ادخل من هنا:", "the Arabic line has no Latin text");
  assert.equal(res.body.notified.learners, 2);
  assert.equal(res.body.notified.whatsapp, 1, "only the learner with a phone gets WhatsApp");
  assert.equal(lesson.backupMeetingReason, "microphone");
  assert.equal(lesson.backupMeetingById, TEACHER);

  assert.deepEqual(notifications.map((n) => n.userId).sort(), [LEARNER, OTHER_LEARNER]);
  assert.equal(notifications[0].data.joinUrl, "https://meet.google.com/abc-defg-hij");
  assert.equal(emails.length, 2);
  const whatsapp = deliveries.find((d) => d.channel === "WHATSAPP");
  assert.equal(whatsapp.recipient, "+201012345678");
  assert.equal(whatsapp.payload.whatsapp.template, "class_moved_to_meet");
  assert.equal(whatsapp.payload.whatsapp.button, "abc-defg-hij");
  assert.ok(audits.some((a) => a.action === "session_backup_meeting_started"));

  const again = await as(TEACHER, request(app).post("/sessions/42/backup-meeting").send({ reason: "microphone" }));
  assert.equal(again.body.alreadyActive, true);
  assert.equal(notifications.length, 2, "a second click does not message learners again");
});

test("the teacher can say what went wrong after the move; a learner can't", async () => {
  const learner = await as(LEARNER, request(app).patch("/sessions/42/backup-meeting").send({ reason: "other" }));
  assert.equal(learner.status, 403);
  const empty = await as(TEACHER, request(app).patch("/sessions/42/backup-meeting").send({}));
  assert.equal(empty.status, 400);
  const saved = await as(TEACHER, request(app).patch("/sessions/42/backup-meeting").send({ reason: "slow_internet" }));
  assert.equal(saved.status, 200);
  assert.equal(saved.body.active, true);
  assert.equal(lesson.backupMeetingReason, "slow_internet");
  assert.equal(lesson.backupMeetingNote, "No audio from Sara", "the note stays");
  lesson.backupMeetingReason = "microphone";
});

test("learners see the link but not the teacher's tools", async () => {
  const res = await as(LEARNER, request(app).get("/sessions/42/backup-meeting"));
  assert.equal(res.status, 200);
  assert.equal(res.body.active, true);
  assert.equal(res.body.url, "https://meet.google.com/abc-defg-hij");
  assert.equal(res.body.teacherName, "Mona Adel");
  assert.equal(res.body.startedBy, "coach");
  assert.equal(res.body.message, undefined);
  assert.equal(res.body.reason, undefined);
});

test("going back to the classroom keeps the record for admin", async () => {
  const res = await as(TEACHER, request(app).delete("/sessions/42/backup-meeting"));
  assert.equal(res.status, 200);
  assert.equal(res.body.active, false);
  assert.ok(lesson.backupMeetingAt);
  assert.equal(lesson.backupMeetingReason, "microphone");
});

test("admin sees teachers' links and the recent switches with their reasons", async () => {
  const res = await as(ADMIN, request(app).get("/admin/backup-meetings"));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.teachers.map((t) => t.id), [TEACHER]);
  assert.equal(res.body.recent[0].reason, "microphone");
  assert.equal(res.body.recent[0].teacherName, "Mona Adel");
  const teacher = await as(TEACHER, request(app).get("/admin/backup-meetings"));
  assert.equal(teacher.status, 403);
});

test("the switch is closed long before or after the lesson", async () => {
  const start = lesson.startAt;
  const end = lesson.endAt;
  lesson.startAt = new Date(Date.now() + 2 * 60 * 60_000);
  lesson.endAt = new Date(Date.now() + 3 * 60 * 60_000);
  const early = await as(TEACHER, request(app).post("/sessions/42/backup-meeting").send({ reason: "other" }));
  assert.equal(early.status, 409);
  lesson.startAt = start;
  lesson.endAt = end;
});

test("a teacher with no saved link can paste one, and it is saved for next time", async () => {
  users.get(TEACHER).backupMeetingUrl = null;
  const missing = await as(TEACHER, request(app).post("/sessions/42/backup-meeting").send({ reason: "cant_join" }));
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, "NO_BACKUP_LINK");
  const pasted = await as(TEACHER, request(app).post("/sessions/42/backup-meeting").send({ reason: "cant_join", url: "meet.google.com/qrs-tuvw-xyz" }));
  assert.equal(pasted.status, 200);
  assert.equal(users.get(TEACHER).backupMeetingUrl, "https://meet.google.com/qrs-tuvw-xyz");
});

// ── One-to-one: the learner can start it ───────────────────────────────────

function oneToOne() {
  Object.assign(lesson, {
    type: "ONE_ON_ONE", userId: LEARNER, participants: [{ userId: LEARNER, status: "booked" }],
    backupMeetingUrl: null, backupMeetingAt: null, backupMeetingById: null, backupMeetingReason: null, backupMeetingNote: null,
  });
  users.get(TEACHER).backupMeetingUrl = "https://meet.google.com/abc-defg-hij";
  users.get(TEACHER).language = "en";
  notifications.length = 0; deliveries.length = 0; emails.length = 0;
}

test("a one-to-one learner who can't connect moves the lesson, and only the teacher is told", async () => {
  oneToOne();
  const before = await as(LEARNER, request(app).get("/sessions/42/backup-meeting"));
  assert.deepEqual([before.body.canMove, before.body.active, before.body.url], [true, false, null], "the link itself stays private");
  const res = await as(LEARNER, request(app).post("/sessions/42/backup-meeting").send({}));
  assert.equal(res.status, 200);
  assert.equal(res.body.startedBy, "learner");
  assert.equal(res.body.active, true);
  assert.equal(res.body.url, "https://meet.google.com/abc-defg-hij");
  assert.equal(res.body.coachTold, true);
  assert.equal(res.body.message, undefined);
  assert.equal(lesson.backupMeetingById, LEARNER);
  assert.equal(lesson.backupMeetingReason, "cant_join");
  assert.equal(emails.length, 0, "the learner isn't told what they just did");
  assert.deepEqual(notifications.map((n) => [n.userId, n.type, n.title]), [[TEACHER, "learner_on_backup", "Sara is waiting on Google Meet"]]);
  assert.equal(notifications[0].data.joinUrl, "https://meet.google.com/abc-defg-hij");

  const teacher = await as(TEACHER, request(app).post("/sessions/42/backup-meeting").send({}));
  assert.equal(teacher.body.alreadyActive, true);
  assert.equal(teacher.body.url, "https://meet.google.com/abc-defg-hij");
  assert.equal(notifications.length, 1, "joining the learner sends nothing new");
});

test("both tapping at once makes one move", async () => {
  oneToOne();
  const answers = await Promise.all([
    as(LEARNER, request(app).post("/sessions/42/backup-meeting").send({})),
    as(TEACHER, request(app).post("/sessions/42/backup-meeting").send({})),
  ]);
  assert.deepEqual(answers.map((r) => [r.status, r.body.active, r.body.url]), Array(2).fill([200, true, "https://meet.google.com/abc-defg-hij"]));
  assert.equal(notifications.length, 1);
});

test("without a saved link the teacher is asked for one, and the learner stays put", async () => {
  oneToOne();
  users.get(TEACHER).backupMeetingUrl = null;
  const res = await as(LEARNER, request(app).post("/sessions/42/backup-meeting").send({}));
  assert.equal(res.body.requested, true);
  assert.equal(res.body.active, false);
  assert.equal(notifications[0].type, "backup_requested");
  assert.equal(notifications[0].data.hasLink, false);
  assert.match(notifications[0].body, /Add your Google Meet link/);
});

test("a teacher whose account is in Arabic reads Arabic with no Latin letters in it", async () => {
  oneToOne();
  users.get(TEACHER).language = "ar";
  await as(LEARNER, request(app).post("/sessions/42/backup-meeting").send({}));
  assert.doesNotMatch(`${notifications[0].title} ${notifications[0].body}`, /[A-Za-z]/);
});

test("a finished or canceled lesson can't be moved by a learner", async () => {
  oneToOne();
  for (const status of ["completed", "canceled"]) {
    lesson.status = status;
    assert.equal((await as(LEARNER, request(app).post("/sessions/42/backup-meeting").send({}))).status, 409);
  }
  lesson.status = "scheduled";
  assert.equal(notifications.length, 0);
});
