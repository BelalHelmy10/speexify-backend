import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import sessionRouter from "../../src/routes/sessions/absence.js";
import adminRouter from "../../src/routes/adminAbsences.js";
import { prisma } from "../../src/lib/prisma.js";

// 10, 11 learners · 20 the session's trainer · 21 another trainer · 30 admin
const USERS = {
  10: { id: 10, role: "learner", name: "Nour", email: "nour@example.test" },
  11: { id: 11, role: "learner", name: "Ali", email: "ali@example.test" },
  20: { id: 20, role: "teacher", name: "Sara", email: "sara@example.test" },
  21: { id: 21, role: "teacher", name: "Omar", email: "omar@example.test" },
  30: { id: 30, role: "admin", name: "Admin", email: "admin@example.test" },
};

function setup(session) {
  const rows = new Map(session.participants.map((p) => [p.userId, { ...p }]));
  const writes = [];
  const current = () => ({ ...session, participants: [...rows.values()].map((r) => ({ userId: r.userId, status: r.status })) });
  const originals = {
    userFindUnique: prisma.user.findUnique,
    userFindMany: prisma.user.findMany,
    sessionFindUnique: prisma.session.findUnique,
    participant: { ...prisma.sessionParticipant },
    transaction: prisma.$transaction,
    auditCreate: prisma.audit.create,
  };
  prisma.user.findUnique = async ({ where }) => USERS[where.id] && { ...USERS[where.id], isDisabled: false, passwordChangedAt: null };
  prisma.user.findMany = async () => [];
  prisma.session.findUnique = async () => current();
  prisma.sessionParticipant.upsert = async ({ where, update, create }) => {
    const id = where.sessionId_userId.userId;
    const row = rows.has(id) ? { ...rows.get(id), ...update } : { ...create };
    rows.set(id, row);
    writes.push({ type: "upsert", userId: id, row });
    return row;
  };
  prisma.sessionParticipant.update = async ({ where, data }) => {
    const id = where.sessionId_userId.userId;
    rows.set(id, { ...rows.get(id), ...data });
    writes.push({ type: "update", userId: id, data });
    return rows.get(id);
  };
  prisma.sessionParticipant.updateMany = async ({ where, data }) => {
    writes.push({ type: "updateMany", where, data });
    return { count: where.id.in.length };
  };
  prisma.$transaction = async (ops) => Promise.all(ops);
  prisma.audit.create = async ({ data }) => (writes.push({ type: "audit", data }), { id: 1 });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { user: { id: Number(req.headers["x-test-user"]) } };
    next();
  });
  app.use(sessionRouter);
  app.use(adminRouter);
  const restore = () => {
    prisma.user.findUnique = originals.userFindUnique;
    prisma.user.findMany = originals.userFindMany;
    prisma.session.findUnique = originals.sessionFindUnique;
    Object.assign(prisma.sessionParticipant, originals.participant);
    prisma.$transaction = originals.transaction;
    prisma.audit.create = originals.auditCreate;
  };
  const as = (id) => ({ "x-test-user": String(id) });
  return { app, rows, writes, restore, as };
}

const started = new Date(Date.now() - 2 * 60 * 60 * 1000);
const oneToOne = () => ({
  id: 42,
  title: "1:1",
  type: "ONE_ON_ONE",
  status: "completed",
  startAt: started,
  teacherId: 20,
  userId: 10,
  participants: [],
});

test("the session's trainer marks a one-to-one learner absent: everyone absent, with who, when and why", async () => {
  const t = setup(oneToOne());
  try {
    const outsider = await request(t.app).post("/sessions/42/absence").set(t.as(21)).send({ learnerIds: [10] });
    assert.equal(outsider.status, 403);
    const learner = await request(t.app).post("/sessions/42/absence").set(t.as(10)).send({ learnerIds: [10] });
    assert.equal(learner.status, 403);
    const stranger = await request(t.app).post("/sessions/42/absence").set(t.as(20)).send({ learnerIds: [11] });
    assert.equal(stranger.status, 400);

    const res = await request(t.app)
      .post("/sessions/42/absence")
      .set(t.as(20))
      .send({ learnerIds: [10], note: "Didn't join, no reply on WhatsApp" });
    assert.equal(res.status, 200);
    assert.equal(res.body.everyoneAbsent, true);
    // The old one-to-one shape had no participant row: one is created.
    const row = t.rows.get(10);
    assert.equal(row.status, "no_show");
    assert.equal(row.sessionId, 42);
    assert.equal(row.absenceMarkedById, 20);
    assert.equal(row.absenceNote, "Didn't join, no reply on WhatsApp");
    assert.ok(row.absenceMarkedAt instanceof Date);
    assert.equal(row.absenceReviewedAt, null);
    assert.ok(t.writes.some((w) => w.type === "audit" && w.data.action === "session_learner_marked_absent"));
  } finally {
    t.restore();
  }
});

test("one learner absent from a group leaves the session needing feedback; undo marks them present", async () => {
  const t = setup({
    ...oneToOne(),
    type: "GROUP",
    userId: null,
    participants: [
      { userId: 10, status: "booked" },
      { userId: 11, status: "booked" },
    ],
  });
  try {
    const res = await request(t.app).post("/sessions/42/absence").set(t.as(20)).send({ learnerIds: [10] });
    assert.equal(res.status, 200);
    assert.equal(res.body.everyoneAbsent, false);

    const notAbsent = await request(t.app).delete("/sessions/42/absence/11").set(t.as(20));
    assert.equal(notAbsent.status, 409);
    const undo = await request(t.app).delete("/sessions/42/absence/10").set(t.as(30));
    assert.equal(undo.status, 200);
    const row = t.rows.get(10);
    assert.equal(row.status, "attended");
    assert.equal(row.absenceMarkedAt, null);
    assert.equal(row.absenceNote, null);
  } finally {
    t.restore();
  }
});

test("absence can't be marked before the session starts or on a cancelled session", async () => {
  const early = setup({ ...oneToOne(), startAt: new Date(Date.now() + 60 * 60 * 1000), status: "scheduled" });
  try {
    const res = await request(early.app).post("/sessions/42/absence").set(early.as(20)).send({ learnerIds: [10] });
    assert.equal(res.status, 400);
  } finally {
    early.restore();
  }
  const canceled = setup({ ...oneToOne(), status: "canceled" });
  try {
    const res = await request(canceled.app).post("/sessions/42/absence").set(canceled.as(20)).send({ learnerIds: [10] });
    assert.equal(res.status, 400);
  } finally {
    canceled.restore();
  }
});

test("only admins tick absences as reviewed", async () => {
  const t = setup(oneToOne());
  try {
    const trainer = await request(t.app).post("/admin/absences/review").set(t.as(20)).send({ participantIds: [5], reviewed: true });
    assert.equal(trainer.status, 403);
    const res = await request(t.app).post("/admin/absences/review").set(t.as(30)).send({ participantIds: [5, 6], reviewed: true });
    assert.equal(res.status, 200);
    const write = t.writes.find((w) => w.type === "updateMany");
    assert.deepEqual(write.where.status, { in: ["no_show", "excused"] });
    assert.equal(write.data.absenceReviewedById, 30);
    const undo = await request(t.app).post("/admin/absences/review").set(t.as(30)).send({ participantIds: [5], reviewed: false });
    assert.equal(undo.status, 200);
    assert.equal(t.writes.filter((w) => w.type === "updateMany")[1].data.absenceReviewedAt, null);
  } finally {
    t.restore();
  }
});

test("the absences list says when a lesson was held on Google Meet instead", async () => {
  const t = setup(oneToOne());
  const originals = {
    findMany: prisma.session.findMany,
    events: prisma.sessionActivityEvent.findMany,
    lobby: prisma.classroomLobbyEntry.findMany,
    groupBy: prisma.sessionParticipant.groupBy,
    count: prisma.sessionParticipant.count,
  };
  const movedAt = new Date(started.getTime() + 5 * 60_000);
  const lesson = (id, backupMeetingUrl) => ({
    ...oneToOne(), id, backupMeetingUrl, backupMeetingAt: movedAt, endAt: null, completedAt: null, joinUrl: null, teacher: USERS[20],
    participants: [{ id, userId: 10, status: "no_show", user: USERS[10], updatedAt: started }],
    feedback: null, teacherFeedbackComments: null, homeworkAssignments: [], teacherEarning: null,
  });
  // Only what the route asks for, so a field missing from its query shows up here.
  prisma.session.findMany = async ({ select }) =>
    [lesson(42, "https://meet.google.com/abc-defg-hij"), lesson(43, null)].map((row) => Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])));
  prisma.sessionActivityEvent.findMany = async () => [];
  prisma.classroomLobbyEntry.findMany = async () => [];
  prisma.sessionParticipant.groupBy = async () => [];
  prisma.sessionParticipant.count = async () => 0;
  try {
    const res = await request(t.app).get("/admin/absences").set(t.as(30));
    assert.equal(res.status, 200);
    const [moved, normal] = res.body.items.map((item) => item.session);
    assert.deepEqual([moved.backupMeeting, moved.backupMeetingAt], [true, movedAt.toISOString()]);
    assert.deepEqual([normal.backupMeeting, normal.backupMeetingAt], [false, null]);
    assert.equal(JSON.stringify(res.body).includes("meet.google.com"), false, "the link itself isn't needed here");
  } finally {
    prisma.session.findMany = originals.findMany;
    prisma.sessionActivityEvent.findMany = originals.events;
    prisma.classroomLobbyEntry.findMany = originals.lobby;
    prisma.sessionParticipant.groupBy = originals.groupBy;
    prisma.sessionParticipant.count = originals.count;
    t.restore();
  }
});
