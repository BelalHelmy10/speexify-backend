// Trainer–learner messages outside the classroom: a pair may message once they
// have a booking together (sessions and trials booked before the feature count
// too), one conversation per pair, nobody else can read it but admins, an
// admin "viewing as" can read but not send, and the other person hears about
// a new message live, on their phone, in their browser and, if it waits
// unread, by email.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

process.env.UPLOAD_STORAGE_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), "chat-test-"));
process.env.SESSION_SECRET ||= "chat-test-secret";

process.env.VAPID_PUBLIC_KEY = "test-public";
process.env.VAPID_PRIVATE_KEY = "test-private";

const { default: router } = await import("../../src/routes/chat.js");
const { prisma } = await import("../../src/lib/prisma.js");
const { appPushTransport } = await import("../../src/services/appPushService.js");
const { pushTransport } = await import("../../src/services/pushNotificationService.js");
const { subscribeNotificationStream } = await import("../../src/services/notificationStreamHub.js");
const { checkChatEmailDelivery, CHAT_EMAIL_EVENT } = await import("../../src/services/chatEmailDelivery.js");
const { cleanMessageBody } = await import("../../src/services/chatService.js");
const { cleanFileName, cleanLeftoverFiles, detectChatFile, signedFilePath } = await import("../../src/services/chatAttachments.js");

const ADMIN = 1;
const TEACHER = 20;
const OTHER_TEACHER = 21;
const TRIAL_TEACHER = 22;
const LEARNER = 10;
const GROUP_LEARNER = 11;
const STRANGER = 12;
const TRIAL_LEARNER = 13;
const CANCELED_LEARNER = 14;
const GROUP_LEARNER_2 = 15;

const users = new Map([
  [ADMIN, { id: ADMIN, role: "admin", name: "Admin" }],
  [TEACHER, { id: TEACHER, role: "teacher", name: "Mona Adel", language: "en" }],
  [OTHER_TEACHER, { id: OTHER_TEACHER, role: "teacher", name: "Karim" }],
  [TRIAL_TEACHER, { id: TRIAL_TEACHER, role: "teacher", name: "Hana" }],
  [LEARNER, { id: LEARNER, role: "learner", name: "Sara Ali" }],
  [GROUP_LEARNER, { id: GROUP_LEARNER, role: "learner", name: "Omar" }],
  [STRANGER, { id: STRANGER, role: "learner", name: "Stranger" }],
  [TRIAL_LEARNER, { id: TRIAL_LEARNER, role: "learner", name: "Laila" }],
  [CANCELED_LEARNER, { id: CANCELED_LEARNER, role: "learner", name: "Nour" }],
  [GROUP_LEARNER_2, { id: GROUP_LEARNER_2, role: "learner", name: "Youssef" }],
]);
const inAWeek = new Date(Date.now() + 7 * 86400_000);
const lastWeek = new Date(Date.now() - 7 * 86400_000);
// Booked before the chat existed: a 1:1, a group lesson, and a canceled one.
const sessions = [
  { id: 100, title: "A1 Unit 04", status: "scheduled", teacherId: TEACHER, userId: LEARNER, startAt: inAWeek, participants: [] },
  { id: 101, title: "A1 Unit 03", status: "completed", teacherId: TEACHER, userId: LEARNER, startAt: lastWeek, participants: [] },
  { id: 102, title: "Group talk", status: "scheduled", teacherId: TEACHER, userId: null, startAt: inAWeek,
    participants: [{ userId: GROUP_LEARNER, status: "booked" }, { userId: GROUP_LEARNER_2, status: "booked" }, { userId: CANCELED_LEARNER, status: "canceled" }] },
  { id: 103, title: "Canceled", status: "canceled", teacherId: OTHER_TEACHER, userId: STRANGER, startAt: inAWeek, participants: [] },
];
const trials = [
  { id: "t1", trainerId: TRIAL_TEACHER, learnerId: TRIAL_LEARNER, status: "CONFIRMED", sessionId: null, slot: { startAt: inAWeek } },
  // Not linked to an account yet: nobody to message.
  { id: "t2", trainerId: TRIAL_TEACHER, learnerId: null, status: "RESERVED", sessionId: null, slot: { startAt: inAWeek } },
];
const conversations = [];
const attachments = [];
const presence = new Map();
const messages = [];
const emails = [];
const appPushes = [];
const browserPushes = [];
const audits = [];
const appTokens = [{ id: 1, userId: LEARNER, token: "ExponentPushToken[sara]", channels: 4 }];
const browserSubscriptions = [{ id: 1, userId: TEACHER, endpoint: "https://push.example/mona", p256dh: "k", auth: "a" }];

// ─── a small in-memory database for the queries the chat makes ─────────────

const withAuthFields = (user) => user && { chatPresence: presence.has(user.id) ? { seenAt: presence.get(user.id) } : null, email: `${user.id}@example.test`, isDisabled: false, passwordChangedAt: null, deletedAt: null, avatarUrl: null, notificationPreferences: null, ...user };
const notCanceled = (value, cond) => (cond?.not ? value !== cond.not : true);
const activeParticipants = (s) => s.participants.filter((p) => p.status !== "canceled");
function matchesSession(s, where = {}) {
  if (where.id !== undefined && (where.id.in ? !where.id.in.includes(s.id) : s.id !== where.id)) return false;
  if (where.teacherId !== undefined) {
    if (where.teacherId?.not === null ? s.teacherId == null : typeof where.teacherId === "number" && s.teacherId !== where.teacherId) return false;
  }
  if (where.status && !notCanceled(s.status, where.status)) return false;
  if (where.OR && !where.OR.some((cond) => (cond.userId !== undefined && s.userId === cond.userId)
    || (cond.participants && s.participants.some((p) => p.userId === cond.participants.some.userId && notCanceled(p.status, cond.participants.some.status))))) return false;
  return true;
}
const sessionView = (s) => ({ ...s, participants: activeParticipants(s) });
prisma.session.findFirst = async ({ where }) => sessions.find((s) => matchesSession(s, where)) || null;
prisma.session.findMany = async ({ where }) => sessions.filter((s) => matchesSession(s, where)).map(sessionView);
prisma.session.findUnique = async ({ where }) => { const s = sessions.find((row) => row.id === where.id); return s ? sessionView(s) : null; };
function matchesTrial(t, where) {
  for (const key of ["trainerId", "learnerId"]) {
    if (where[key] === undefined) continue;
    if (where[key]?.not === null ? t[key] == null : t[key] !== where[key]) return false;
  }
  return notCanceled(t.status, where.status);
}
prisma.trialBooking.findFirst = async ({ where }) => trials.find((t) => matchesTrial(t, where)) || null;
prisma.trialBooking.findMany = async ({ where }) => trials.filter((t) => matchesTrial(t, where));

prisma.user.findUnique = async ({ where }) => withAuthFields(users.get(where.id)) || null;
prisma.user.findMany = async ({ where }) => [...users.values()].map(withAuthFields)
  .filter((u) => where.id.in.includes(u.id) && (!where.role || u.role === where.role) && !u.isDisabled);

const withPeople = (c) => c && { ...c, teacher: withAuthFields(users.get(c.teacherId)), learner: withAuthFields(users.get(c.learnerId)) };
function findConversation(where) {
  if (where.id !== undefined) return conversations.find((c) => c.id === where.id);
  const pair = where.teacherId_learnerId;
  return conversations.find((c) => c.teacherId === pair.teacherId && c.learnerId === pair.learnerId);
}
prisma.chatConversation.findUnique = async ({ where }) => withPeople(findConversation(where)) || null;
prisma.chatConversation.findMany = async ({ where }) => conversations
  .filter((c) => (where.teacherId === undefined || c.teacherId === where.teacherId) && (where.learnerId === undefined || c.learnerId === where.learnerId))
  .sort((a, b) => (b.lastMessageAt?.getTime() || 0) - (a.lastMessageAt?.getTime() || 0))
  .map((c) => ({
    ...withPeople(c),
    messages: messages.filter((m) => m.conversationId === c.id).slice(-1).map(withFiles),
    _count: { messages: messages.filter((m) => m.conversationId === c.id).length },
  }));
prisma.chatConversation.upsert = async ({ where, create }) => {
  const existing = findConversation(where);
  if (existing) return withPeople(existing);
  const row = { id: conversations.length + 1, lastMessageAt: null, teacherUnread: 0, learnerUnread: 0, teacherLastReadId: 0, learnerLastReadId: 0, createdAt: new Date(), ...create };
  conversations.push(row);
  return withPeople(row);
};
prisma.chatConversation.update = async ({ where, data }) => {
  const row = findConversation(where);
  for (const [key, value] of Object.entries(data)) row[key] = value?.increment ? row[key] + value.increment : value;
  return { ...row };
};
prisma.chatConversation.updateMany = async ({ where, data }) => {
  const { id, ...rest } = where;
  const row = conversations.find((c) => c.id === id && Object.entries(rest).every(([key, value]) => c[key] === value));
  if (row) Object.assign(row, data);
  return { count: row ? 1 : 0 };
};
prisma.$queryRaw = async () => [];
prisma.chatPresence.upsert = async ({ where, update }) => { presence.set(where.userId, update.seenAt); };
const withFiles = (m) => m && { ...m, attachments: attachments.filter((a) => a.messageId === m.id) };
const matchesFile = (a, where) => Object.entries(where).every(([key, value]) => {
  if (value?.in) return value.in.includes(a[key]);
  if (value?.lt) return a[key] < value.lt;
  if (value && typeof value === "object" && "not" in value) return a[key] !== value.not;
  return a[key] === value;
});
prisma.chatAttachment.create = async ({ data }) => { const row = { messageId: null, width: null, height: null, createdAt: new Date(), ...data }; attachments.push(row); return row; };
prisma.chatAttachment.findMany = async ({ where }) => attachments.filter((a) => matchesFile(a, where));
prisma.chatAttachment.findFirst = async ({ where }) => attachments.find((a) => matchesFile(a, where)) || null;
prisma.chatAttachment.findUnique = async ({ where }) => {
  const row = attachments.find((a) => a.id === where.id);
  return row ? { ...row, conversation: conversations.find((c) => c.id === row.conversationId) } : null;
};
prisma.chatAttachment.updateMany = async ({ where, data }) => {
  const rows = attachments.filter((a) => matchesFile(a, where));
  rows.forEach((row) => Object.assign(row, data));
  return { count: rows.length };
};
prisma.chatAttachment.deleteMany = async ({ where }) => {
  const rows = attachments.filter((a) => matchesFile(a, where));
  rows.forEach((row) => attachments.splice(attachments.indexOf(row), 1));
  return { count: rows.length };
};
prisma.chatMessage.count = async ({ where }) => messages.filter((m) => m.conversationId === where.conversationId && m.id > where.id.gt && m.senderId === where.senderId).length;
prisma.chatConversation.aggregate = async ({ where, _sum }) => {
  const field = Object.keys(_sum)[0];
  const side = where.teacherId !== undefined ? "teacherId" : "learnerId";
  const total = conversations.filter((c) => c[side] === where[side]).reduce((sum, c) => sum + c[field], 0);
  return { _sum: { [field]: total } };
};
prisma.chatMessage.create = async ({ data }) => {
  if (data.clientId && messages.some((m) => m.conversationId === data.conversationId && m.clientId === data.clientId)) {
    throw Object.assign(new Error("Unique constraint"), { code: "P2002" });
  }
  const row = { id: messages.length + 1, createdAt: new Date(), ...data };
  messages.push(row);
  return row;
};
prisma.chatMessage.findMany = async ({ where, orderBy, take }) => {
  let rows = messages.filter((m) => m.conversationId === where.conversationId
    && (where.id?.gt === undefined || m.id > where.id.gt)
    && (where.id?.lt === undefined || m.id < where.id.lt));
  rows = orderBy.id === "desc" ? [...rows].reverse() : rows;
  return rows.slice(0, take).map(withFiles);
};
prisma.chatMessage.findFirst = async ({ where }) => {
  const rows = messages.filter((m) => m.conversationId === where.conversationId && (where.clientId === undefined || m.clientId === where.clientId));
  return withFiles(rows.at(-1)) || null;
};
// Like a real transaction: a failed one leaves no message behind.
prisma.$transaction = async (fn) => {
  const before = messages.length;
  try { return await fn(prisma); } catch (error) { messages.length = before; throw error; }
};
prisma.notificationDelivery.findFirst = async ({ where }) => emails.find((e) => e.userId === where.userId
  && e.payload.conversationId === where.payload.equals && (e.createdAt || new Date()) > where.createdAt.gt) || null;
prisma.appPushToken.findMany = async ({ where }) => appTokens.filter((t) => t.userId === where.userId);
prisma.pushSubscription.findMany = async ({ where }) => browserSubscriptions.filter((s) => s.userId === where.userId);
prisma.emailSuppression.findMany = async () => [];
prisma.notificationDelivery.create = async ({ data }) => {
  if (emails.some((e) => e.deliveryKey && e.deliveryKey === data.deliveryKey)) throw Object.assign(new Error("dup"), { code: "P2002" });
  emails.push(data);
  return { id: emails.length };
};
prisma.audit.create = async ({ data }) => { audits.push(data); return data; };
appPushTransport.post = async (_url, body) => { appPushes.push(body); return { data: { data: { status: "ok", id: "ticket" } } }; };
pushTransport.sendNotification = async (subscription, payload) => { browserPushes.push({ subscription, payload: JSON.parse(payload) }); };

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.session = { user: { id: Number(req.headers["x-test-user"]) }, asUserId: Number(req.headers["x-view-as"]) || null };
  next();
});
app.use(router);
const as = (userId, call, viewAs) => {
  call.set("x-test-user", String(userId));
  return viewAs ? call.set("x-view-as", String(viewAs)) : call;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function listen(userId) {
  const events = [];
  subscribeNotificationStream(userId, {
    write: (chunk) => {
      const [eventLine, dataLine] = chunk.trim().split("\n");
      events.push({ event: eventLine.replace("event: ", ""), data: JSON.parse(dataLine.replace("data: ", "")) });
    },
    on: () => {},
  });
  return events;
}

// ─── tests ──────────────────────────────────────────────────────────────────

test("people booked before the chat existed find each other in Messages", async () => {
  const teacher = await as(TEACHER, request(app).get("/chat/conversations"));
  assert.equal(teacher.status, 200);
  const ids = teacher.body.items.map((item) => item.person.id).sort();
  // The 1:1 learner and the group learners, not the one who canceled their seat.
  assert.deepEqual(ids, [LEARNER, GROUP_LEARNER, GROUP_LEARNER_2].sort());
  const sara = teacher.body.items.find((item) => item.person.id === LEARNER);
  assert.equal(sara.id, null);
  assert.equal(sara.nextSession.id, 100);
  assert.equal(sara.lastSession.id, 101);

  const learner = await as(LEARNER, request(app).get("/chat/conversations"));
  assert.deepEqual(learner.body.items.map((item) => item.person.id), [TEACHER]);

  // A free trial counts once the learner's account is linked.
  const trial = await as(TRIAL_LEARNER, request(app).get("/chat/conversations"));
  assert.deepEqual(trial.body.items.map((item) => item.person.id), [TRIAL_TEACHER]);
  const trialTeacher = await as(TRIAL_TEACHER, request(app).get("/chat/conversations"));
  assert.deepEqual(trialTeacher.body.items.map((item) => item.person.id), [TRIAL_LEARNER]);
});

test("a conversation needs a booking together; canceled bookings don't count", async () => {
  const stranger = await as(STRANGER, request(app).post("/chat/conversations").send({ personId: TEACHER }));
  assert.equal(stranger.status, 403);
  assert.equal(stranger.body.code, "not_linked");
  const canceled = await as(STRANGER, request(app).post("/chat/conversations").send({ personId: OTHER_TEACHER }));
  assert.equal(canceled.status, 403);
  const seatCanceled = await as(TEACHER, request(app).post("/chat/conversations").send({ personId: CANCELED_LEARNER }));
  assert.equal(seatCanceled.status, 403);
  // Two trainers can't open one with each other, and admins don't take part.
  const peers = await as(TEACHER, request(app).post("/chat/conversations").send({ personId: OTHER_TEACHER }));
  assert.equal(peers.status, 404);
  const admin = await as(ADMIN, request(app).post("/chat/conversations").send({ personId: LEARNER }));
  assert.equal(admin.status, 403);
  assert.equal(conversations.length, 0);
});

test("one conversation per pair, from either side or from a session", async () => {
  const fromLearner = await as(LEARNER, request(app).post("/chat/conversations").send({ sessionId: 100 }));
  assert.equal(fromLearner.status, 200);
  assert.equal(fromLearner.body.conversation.person.id, TEACHER);
  const fromTeacher = await as(TEACHER, request(app).post("/chat/conversations").send({ personId: LEARNER }));
  assert.equal(fromTeacher.body.conversation.id, fromLearner.body.conversation.id);
  assert.equal(fromTeacher.body.conversation.person.id, LEARNER);
  // A group session needs the trainer to pick the learner.
  const group = await as(TEACHER, request(app).post("/chat/conversations").send({ sessionId: 102 }));
  assert.equal(group.status, 400);
  assert.equal(group.body.code, "pick_learner");
  // Someone else's session is not found.
  const notMine = await as(STRANGER, request(app).post("/chat/conversations").send({ sessionId: 100 }));
  assert.equal(notMine.status, 404);
  assert.equal(conversations.length, 1);
});

test("a message reaches the trainer live, in their browser, and by email if unread", async () => {
  const conversationId = conversations[0].id;
  const teacherEvents = listen(TEACHER);
  const sent = await as(LEARNER, request(app).post(`/chat/conversations/${conversationId}/messages`)
    .send({ body: "  Hi Mona!\n\n\n\n\nCan we go over the homework?  ", clientId: "msg-abc-123", sessionId: 100 }));
  assert.equal(sent.status, 201);
  assert.equal(sent.body.message.body, "Hi Mona!\n\n\nCan we go over the homework?");
  assert.equal(sent.body.message.fromMe, true);
  assert.equal(sent.body.message.about.sessionId, 100);
  await settle();

  const live = teacherEvents.find((e) => e.event === "chat");
  assert.equal(live.data.kind, "message");
  assert.equal(live.data.message.fromMe, false);
  assert.equal(live.data.unread, 1);

  assert.equal(browserPushes.length, 1);
  assert.equal(browserPushes[0].payload.title, "Sara Ali");
  assert.equal(browserPushes[0].payload.url, `/dashboard/messages?c=${conversationId}`);
  assert.equal(browserPushes[0].payload.userId, TEACHER);

  assert.equal(emails.length, 1);
  assert.equal(emails[0].eventType, CHAT_EMAIL_EVENT);
  assert.equal(emails[0].recipient, `${TEACHER}@example.test`);
  assert.ok(emails[0].nextAttemptAt > new Date(Date.now() + 10 * 60_000), "the email waits");
  assert.match(emails[0].subject, /Sara Ali/);

  const badge = await as(TEACHER, request(app).get("/chat/unread"));
  assert.equal(badge.body.enabled, true);
  assert.equal(badge.body.unreadTotal, 1);
});

test("a re-sent message is stored once, and a second unread one sends no second email", async () => {
  const conversationId = conversations[0].id;
  const again = await as(LEARNER, request(app).post(`/chat/conversations/${conversationId}/messages`)
    .send({ body: "Hi Mona!", clientId: "msg-abc-123" }));
  assert.equal(again.status, 200);
  assert.equal(messages.length, 1);
  await as(LEARNER, request(app).post(`/chat/conversations/${conversationId}/messages`).send({ body: "Also, Thursday?" }));
  await settle();
  assert.equal(messages.length, 2);
  assert.equal(emails.length, 1);
  assert.equal(conversations[0].teacherUnread, 2);
});

test("reading clears the badge, tells the learner, and calls off the email", async () => {
  const conversationId = conversations[0].id;
  const learnerEvents = listen(LEARNER);
  const page = await as(TEACHER, request(app).get(`/chat/conversations/${conversationId}/messages`));
  assert.equal(page.status, 200);
  assert.deepEqual(page.body.items.map((m) => m.body), ["Hi Mona!\n\n\nCan we go over the homework?", "Also, Thursday?"]);
  assert.equal(page.body.items[0].about.title, "A1 Unit 04");
  const read = await as(TEACHER, request(app).post(`/chat/conversations/${conversationId}/read`));
  assert.equal(read.status, 200);
  assert.equal(conversations[0].teacherUnread, 0);
  assert.equal(conversations[0].teacherLastReadId, 2);
  assert.deepEqual(learnerEvents.find((e) => e.event === "chat").data, { kind: "read", conversationId, side: "teacher", lastReadId: 2, unread: 0 });
  const badge = await as(TEACHER, request(app).get("/chat/unread"));
  assert.equal(badge.body.unreadTotal, 0);

  const check = await checkChatEmailDelivery({ payload: emails[0].payload });
  assert.equal(check.allowed, false);
  assert.equal(check.status, "CANCELED");
});

test("the trainer's reply reaches the learner's phone and opens the conversation", async () => {
  const conversationId = conversations[0].id;
  await as(TEACHER, request(app).post(`/chat/conversations/${conversationId}/messages`).send({ body: "Sure, Thursday works." }));
  await settle();
  assert.equal(appPushes.length, 1);
  assert.equal(appPushes[0].to, "ExponentPushToken[sara]");
  assert.equal(appPushes[0].title, "Mona Adel");
  assert.equal(appPushes[0].body, "Sure, Thursday works.");
  assert.deepEqual(appPushes[0].data, { path: `/messages/${conversationId}`, type: "chat_message", conversationId });
  assert.equal(appPushes[0].badge, 1, "the number on the app's icon");
  assert.equal(appPushes[0].channelId, "messages");
  assert.equal(appPushes[0].collapseId, `chat-${conversationId}`);
  // Learners' emails carry both languages.
  const learnerEmail = emails.at(-1);
  assert.equal(learnerEmail.recipient, `${LEARNER}@example.test`);
  assert.match(learnerEmail.subject, /رسالة جديدة من Mona Adel \| new message from Mona Adel/);
  assert.equal(conversations[0].teacherUnread, 0);
  assert.equal(conversations[0].learnerUnread, 1);

  // Polling for newer messages (the app while a thread is open).
  const newer = await as(LEARNER, request(app).get(`/chat/conversations/${conversationId}/messages?after=2`));
  assert.deepEqual(newer.body.items.map((m) => m.body), ["Sure, Thursday works."]);
  assert.equal(newer.body.conversation.otherLastReadId, 3);
});

test("nobody else can read or write in the conversation", async () => {
  const conversationId = conversations[0].id;
  for (const userId of [STRANGER, OTHER_TEACHER, GROUP_LEARNER]) {
    const read = await as(userId, request(app).get(`/chat/conversations/${conversationId}/messages`));
    assert.equal(read.status, 404, `user ${userId} read`);
    const write = await as(userId, request(app).post(`/chat/conversations/${conversationId}/messages`).send({ body: "hello" }));
    assert.equal(write.status, 404, `user ${userId} write`);
  }
});

test("messages must have something in them and stay under the limit", async () => {
  const conversationId = conversations[0].id;
  const empty = await as(LEARNER, request(app).post(`/chat/conversations/${conversationId}/messages`).send({ body: " \n\t " }));
  assert.equal(empty.status, 400);
  const long = await as(LEARNER, request(app).post(`/chat/conversations/${conversationId}/messages`).send({ body: "a".repeat(5001) }));
  assert.equal(long.status, 400);
  assert.equal(cleanMessageBody("a\u0000b\u0007c\r\nd"), "abc\nd");
});

test("an admin viewing as the learner reads but can't send or mark read", async () => {
  const conversationId = conversations[0].id;
  const before = conversations[0].learnerUnread;
  const read = await as(ADMIN, request(app).get(`/chat/conversations/${conversationId}/messages`), LEARNER);
  assert.equal(read.status, 200);
  assert.equal(read.body.items.at(-1).fromMe, false);
  const mark = await as(ADMIN, request(app).post(`/chat/conversations/${conversationId}/read`), LEARNER);
  assert.equal(mark.body.skipped, true);
  assert.equal(conversations[0].learnerUnread, before);
  const send = await as(ADMIN, request(app).post(`/chat/conversations/${conversationId}/messages`).send({ body: "hi" }), LEARNER);
  assert.equal(send.status, 403);
  assert.equal(send.body.code, "impersonating");
});

test("admins read every conversation, and each look is recorded", async () => {
  const forbidden = await as(TEACHER, request(app).get("/admin/chat/conversations"));
  assert.equal(forbidden.status, 403);
  const list = await as(ADMIN, request(app).get("/admin/chat/conversations"));
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].teacher.name, "Mona Adel");
  assert.equal(list.body.items[0].learner.name, "Sara Ali");
  assert.equal(list.body.items[0].messageCount, 3);
  const thread = await as(ADMIN, request(app).get(`/admin/chat/conversations/${conversations[0].id}/messages`));
  assert.equal(thread.status, 200);
  assert.equal(thread.body.conversation.teacher.id, TEACHER);
  assert.equal(thread.body.items.length, 3);
  assert.ok(thread.body.items.every((m) => m.fromMe === false));
  assert.deepEqual(audits.at(-1), { actorId: ADMIN, action: "chat_conversation_viewed", entity: "ChatConversation", entityId: conversations[0].id });
});

test("a conversation never closes, even long after the last booking", async () => {
  // Every booking between them is canceled later on; what they wrote stays and they can still write.
  const saved = sessions.map((s) => s.status);
  for (const s of sessions) s.status = "canceled";
  try {
    const list = await as(LEARNER, request(app).get("/chat/conversations"));
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.items[0].canSend, true);
    const send = await as(LEARNER, request(app).post(`/chat/conversations/${conversations[0].id}/messages`).send({ body: "Thanks!" }));
    assert.equal(send.status, 201);
  } finally {
    sessions.forEach((s, i) => { s.status = saved[i]; });
  }
});

test("a disabled account can't be written to", async () => {
  users.get(LEARNER).isDisabled = true;
  try {
    const send = await as(TEACHER, request(app).post(`/chat/conversations/${conversations[0].id}/messages`).send({ body: "Hello?" }));
    assert.equal(send.status, 403);
    assert.equal(send.body.code, "inactive");
  } finally {
    users.get(LEARNER).isDisabled = false;
  }
});

// ─── nothing gets missed ────────────────────────────────────────────────────

const lastId = () => messages.at(-1).id;
const sendAs = (userId, body) => as(userId, request(app).post(`/chat/conversations/${conversations[0].id}/messages`).send(body));
const readAs = (userId, body) => as(userId, request(app).post(`/chat/conversations/${conversations[0].id}/read`).send(body));

test("replying doesn't mark an unseen message as read", async () => {
  await readAs(LEARNER, { upTo: lastId() });
  await sendAs(TEACHER, { body: "Bring your book tomorrow" });
  const missed = lastId();
  // The learner's connection dropped: they write without ever having seen it.
  await sendAs(LEARNER, { body: "See you tomorrow!" });
  assert.equal(conversations[0].learnerUnread, 1, "the badge stays");
  assert.ok(conversations[0].learnerLastReadId < missed, "the trainer doesn't see a false Seen");
});

test("reading marks only what was on screen", async () => {
  await readAs(LEARNER, { upTo: lastId() });
  await sendAs(TEACHER, { body: "One" });
  const shown = lastId();
  await sendAs(TEACHER, { body: "Two" });
  const read = await readAs(LEARNER, { upTo: shown });
  assert.equal(read.body.lastReadId, shown);
  assert.equal(conversations[0].learnerUnread, 1);
  // Older app versions don't say what they showed: everything counts.
  await readAs(LEARNER);
  assert.equal(conversations[0].learnerUnread, 0);
  assert.equal(conversations[0].learnerLastReadId, lastId());
});

test("messages that keep waiting are emailed again after half a day, not before", async () => {
  emails.length = 0;
  await sendAs(TEACHER, { body: "First" });
  await settle();
  await sendAs(TEACHER, { body: "Second, right after" });
  await settle();
  assert.equal(emails.length, 1);
  emails[0].createdAt = new Date(Date.now() - 13 * 3600_000);
  await sendAs(TEACHER, { body: "Third, the next day" });
  await settle();
  assert.equal(emails.length, 2);
  assert.equal((await checkChatEmailDelivery({ payload: emails[1].payload })).allowed, true);
  await readAs(LEARNER);
});

test("a browser notification waits a day for a sleeping computer", async () => {
  browserPushes.length = 0;
  await sendAs(LEARNER, { body: "Are you there?" });
  await settle();
  assert.ok(Date.parse(browserPushes[0].payload.expiresAt) > Date.now() + 23 * 3600_000);
});

test("people show as online while Speexify is open, and an admin viewing as them doesn't count", async () => {
  const personFor = async (userId) => (await as(userId, request(app).get("/chat/conversations"))).body.items[0].person;
  assert.equal((await personFor(LEARNER)).online, true);
  presence.set(TEACHER, new Date(Date.now() - 10 * 60_000));
  const away = await personFor(LEARNER);
  assert.equal(away.online, false);
  assert.equal(away.lastSeenAt, presence.get(TEACHER).toISOString());
  await as(ADMIN, request(app).get("/chat/unread"), TEACHER);
  assert.equal((await personFor(LEARNER)).online, false);
});

// ─── files ──────────────────────────────────────────────────────────────────

const PNG = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(64, 1)]);
const PDF = Buffer.from("%PDF-1.7\nhello world\n%%EOF");
const attach = (userId, bytes, name, viewAs) => as(userId, request(app)
  .post(`/chat/conversations/${conversations[0].id}/attachments`).field("width", "640").field("height", "480").attach("file", bytes, name), viewAs);

test("a pasted picture and a PDF are sent with a message and only the pair can open them", async () => {
  const picture = await attach(TEACHER, PNG, "image.png");
  assert.equal(picture.status, 201);
  const { attachment } = picture.body;
  assert.equal(attachment.kind, "image");
  assert.equal(attachment.width, 640);
  assert.equal(attachment.storageKey, undefined);
  // Not sent yet: the learner can't open it.
  assert.equal((await as(LEARNER, request(app).get(attachment.path))).status, 404);

  const pdf = await attach(TEACHER, PDF, "الواجب 1.pdf");
  assert.equal(pdf.body.attachment.name, "الواجب 1.pdf");

  appPushes.length = 0;
  const sent = await sendAs(TEACHER, { attachmentIds: [attachment.id, pdf.body.attachment.id], clientId: "with-files-1" });
  assert.equal(sent.status, 201);
  assert.deepEqual(sent.body.message.attachments.map((a) => a.kind), ["image", "pdf"]);
  assert.equal(sent.body.message.clientId, "with-files-1");
  await settle();
  assert.equal(appPushes[0].body, "📷 صورة +1");

  const opened = await as(LEARNER, request(app).get(attachment.path));
  assert.equal(opened.status, 200);
  assert.equal(opened.headers["content-type"], "image/png");
  assert.equal(opened.headers["x-content-type-options"], "nosniff");
  assert.deepEqual(opened.body, PNG);
  const range = await as(LEARNER, request(app).get(pdf.body.attachment.path).set("Range", "bytes=0-4"));
  assert.equal(range.status, 206);
  const download = await as(LEARNER, request(app).get(`${pdf.body.attachment.path}?download=1`));
  assert.match(download.headers["content-disposition"], /^attachment; .*filename\*=UTF-8''%D8/);
  assert.equal((await as(LEARNER, request(app).get(attachment.path).set("If-None-Match", opened.headers.etag))).status, 304);
  for (const outsider of [STRANGER, OTHER_TEACHER]) assert.equal((await as(outsider, request(app).get(attachment.path))).status, 404);
  assert.equal((await as(ADMIN, request(app).get(attachment.path))).status, 200);

  const list = await as(LEARNER, request(app).get("/chat/conversations"));
  assert.deepEqual(list.body.items[0].lastMessage.file, { kind: "image", name: "image.png", count: 2 });

  // A sent file can't be taken back or sent again, even by its sender.
  await as(TEACHER, request(app).delete(attachment.path));
  assert.ok(attachments.some((a) => a.id === attachment.id));
  const count = messages.length;
  const again = await sendAs(TEACHER, { body: "again", attachmentIds: [attachment.id] });
  assert.equal(again.status, 409);
  assert.equal(messages.length, count);
});

test("nobody can send someone else's upload", async () => {
  const mine = await attach(LEARNER, PDF, "mine.pdf");
  const stolen = await sendAs(TEACHER, { attachmentIds: [mine.body.attachment.id] });
  assert.equal(stolen.status, 409);
  const removed = await as(LEARNER, request(app).delete(mine.body.attachment.path));
  assert.equal(removed.status, 200);
  assert.ok(!attachments.some((a) => a.id === mine.body.attachment.id));
});

test("the learner app gets links that open without its cookie; older versions get a line and a link", async () => {
  const pages = (query) => as(LEARNER, request(app).get(`/chat/conversations/${conversations[0].id}/messages${query}`).set("X-Speexify-Client", "app"));
  const now = (await pages("?files=1")).body.items.find((m) => m.attachments.length === 2);
  const link = now.attachments[1].path;
  assert.match(link, /^\/chat\/files\//);
  assert.equal((await request(app).get(link)).status, 200);
  assert.equal((await request(app).get(`${link}x`)).status, 404);
  const old = signedFilePath(now.attachments[1].id, Date.now() - 3 * 86400_000);
  assert.equal((await request(app).get(old)).status, 404, "an old link has expired");

  const before = (await pages("")).body.items.find((m) => m.id === now.id);
  assert.deepEqual(before.attachments, []);
  // Each file has its own link, and it opens the file with no sign-in at all.
  const links = before.body.match(/https:\/\/www\.speexify\.com\/api\S+/g);
  assert.equal(links.length, 2);
  assert.match(before.body, /📎 الواجب 1\.pdf\nhttps:/);
  const opened = await request(app).get(new URL(links[0]).pathname.replace(/^\/api/, ""));
  assert.equal(opened.status, 200);
  assert.equal(opened.headers["content-type"], "image/png");
});

test("only real pictures, PDFs, audio and Office files are taken, up to 10 MB", async () => {
  for (const [bytes, name] of [
    [Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"), "pic.svg"],
    [Buffer.from("<html><script>alert(1)</script></html>"), "homework.pdf"],
    [Buffer.from("MZ this is a program, not a picture"), "photo.png"],
  ]) {
    const response = await attach(TEACHER, bytes, name);
    assert.equal(response.status, 415, name);
  }
  assert.equal((await attach(TEACHER, Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]), "big.pdf")).body.code, "file_too_large");
  assert.equal((await attach(ADMIN, PNG, "a.png", LEARNER)).status, 403);
  assert.equal((await attach(STRANGER, PNG, "a.png")).status, 404);

  const head = (...parts) => Buffer.concat([Buffer.concat(parts.map((p) => Buffer.from(p, "latin1"))), Buffer.alloc(32)]);
  assert.equal(detectChatFile(head("ID3\x04"), "song.mp3").mime, "audio/mpeg");
  assert.equal(detectChatFile(head("\xff\xfb\x90"), "song.mp3").kind, "audio");
  assert.equal(detectChatFile(head("\0\0\0\x20ftypM4A "), "Recording.m4a").mime, "audio/mp4");
  assert.equal(detectChatFile(head("\0\0\0\x20ftypisom"), "film.mp4"), null);
  assert.equal(detectChatFile(head("PK\x03\x04"), "plan.docx").kind, "document");
  assert.equal(detectChatFile(head("PK\x03\x04"), "stuff.zip"), null);
  assert.equal(cleanFileName("../../etc/pass\u202ewd.exe", ".pdf"), "passwd.pdf");
  assert.equal(cleanFileName("me.JPEG", ".jpg"), "me.jpeg");
});

test("a file that was never sent is deleted after a day", async () => {
  const { body } = await attach(TEACHER, PNG, "forgotten.png");
  assert.equal(await cleanLeftoverFiles(TEACHER), 0);
  attachments.find((a) => a.id === body.attachment.id).createdAt = new Date(Date.now() - 25 * 3600_000);
  assert.equal(await cleanLeftoverFiles(TEACHER), 1);
});

test("CHAT_ENABLED=false turns the chat off and hides the icon", async () => {
  process.env.CHAT_ENABLED = "false";
  try {
    const badge = await as(LEARNER, request(app).get("/chat/unread"));
    assert.equal(badge.body.enabled, false);
    assert.equal(badge.body.unreadTotal, 0);
    assert.equal(badge.body.files.enabled, false);
    const list = await as(LEARNER, request(app).get("/chat/conversations"));
    assert.equal(list.status, 404);
  } finally {
    delete process.env.CHAT_ENABLED;
  }
});
