import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router from "../../src/routes/teacherEarnings.js";
import { prisma } from "../../src/lib/prisma.js";
import { PAY_HOLD_FROM } from "../../src/services/payHold.js";

const USERS = {
  8: { id: 8, role: "teacher", name: "Sara", email: "sara@example.test" },
  30: { id: 30, role: "admin", name: "Admin", email: "admin@example.test" },
};
const after = new Date(PAY_HOLD_FROM.getTime() + 60 * 60 * 1000);

function heldSession() {
  return {
    completedAt: after,
    userId: 1,
    participants: [],
    feedback: null,
    teacherFeedbackComments: null,
    teacherFeedbackFutureSteps: null,
    teacherFeedbackMessageToLearner: null,
    homeworkSkippedAt: null,
    homeworkAssignments: [],
  };
}

function setup({ earnings }) {
  const writes = [];
  const originals = {
    userFindUnique: prisma.user.findUnique,
    earning: { ...prisma.teacherEarning },
    adjustment: { ...prisma.teacherEarningAdjustment },
    payout: { ...prisma.teacherPayout },
    auditCreate: prisma.audit.create,
    transaction: prisma.$transaction,
  };
  prisma.user.findUnique = async ({ where }) => USERS[where.id] && { ...USERS[where.id], isDisabled: false, passwordChangedAt: null };
  prisma.teacherEarning.findMany = async ({ where }) => {
    const ids = where.id?.in || (where.id ? [where.id] : null);
    return earnings
      .filter((e) => (ids ? ids.includes(e.id) : true))
      .filter((e) => e.status === "PENDING" && (!("holdReleasedAt" in where) || e.holdReleasedAt == null))
      .map((e) => ({ ...e, session: { ...e.session, startAt: new Date(after - 3600000), endAt: after } }));
  };
  prisma.teacherEarning.updateMany = async ({ where, data }) => {
    writes.push({ type: "earning.updateMany", where, data });
    return { count: Array.isArray(where.id?.in) ? where.id.in.length : 1 };
  };
  prisma.teacherEarningAdjustment.findMany = async () => [];
  prisma.teacherEarningAdjustment.updateMany = async () => ({ count: 0 });
  prisma.teacherPayout.create = async ({ data }) => {
    writes.push({ type: "payout.create", data });
    return { id: 99, paidAt: new Date(), ...data };
  };
  prisma.audit.create = async ({ data }) => (writes.push({ type: "audit", data }), { id: 1 });
  prisma.$transaction = async (fn) => fn(prisma);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { user: { id: Number(req.headers["x-test-user"]) } };
    next();
  });
  app.use(router);
  const restore = () => {
    prisma.user.findUnique = originals.userFindUnique;
    Object.assign(prisma.teacherEarning, originals.earning);
    Object.assign(prisma.teacherEarningAdjustment, originals.adjustment);
    Object.assign(prisma.teacherPayout, originals.payout);
    prisma.audit.create = originals.auditCreate;
    prisma.$transaction = originals.transaction;
  };
  return { app, writes, restore };
}

const payout = (earningIds) => ({ teacherId: 8, earningIds, paymentMethod: "cash" });

test("a payout can't include a session whose pay is on hold", async () => {
  const ctx = setup({
    earnings: [
      { id: 1, teacherId: 8, sessionId: 11, amountMinor: 30000, status: "PENDING", holdReleasedAt: null, session: heldSession() },
      { id: 2, teacherId: 8, sessionId: 12, amountMinor: 30000, status: "PENDING", holdReleasedAt: null, session: { ...heldSession(), feedback: { id: 5 }, homeworkSkippedAt: after } },
    ],
  });
  try {
    const blocked = await request(ctx.app).post("/admin/teacher-payouts").set("x-test-user", "30").send(payout([1, 2]));
    assert.equal(blocked.statusCode, 409);
    assert.match(blocked.body.error, /1 selected session is on hold/);
    assert.equal(ctx.writes.some((w) => w.type === "payout.create"), false);

    const ok = await request(ctx.app).post("/admin/teacher-payouts").set("x-test-user", "30").send(payout([2]));
    assert.equal(ok.statusCode, 201);
    assert.equal(ok.body.payout.totalMinor, 30000);
  } finally {
    ctx.restore();
  }
});

test("an admin can release a held session with a note; it's audited", async () => {
  const ctx = setup({
    earnings: [{ id: 1, teacherId: 8, sessionId: 11, amountMinor: 30000, status: "PENDING", holdReleasedAt: null, session: heldSession() }],
  });
  try {
    const noNote = await request(ctx.app).post("/admin/teacher-earnings/1/release-hold").set("x-test-user", "30").send({ note: "" });
    assert.equal(noNote.statusCode, 400);
    const teacher = await request(ctx.app).post("/admin/teacher-earnings/1/release-hold").set("x-test-user", "8").send({ note: "Learner left" });
    assert.equal(teacher.statusCode, 403);

    const ok = await request(ctx.app).post("/admin/teacher-earnings/1/release-hold").set("x-test-user", "30").send({ note: "Learner left" });
    assert.equal(ok.statusCode, 200);
    const update = ctx.writes.find((w) => w.type === "earning.updateMany");
    assert.deepEqual(update.where, { id: 1, status: "PENDING", holdReleasedAt: null });
    assert.equal(update.data.holdReleasedById, 30);
    assert.equal(update.data.holdReleaseNote, "Learner left");
    const audit = ctx.writes.find((w) => w.type === "audit");
    assert.equal(audit.data.action, "teacher_earning_hold_released");
    assert.deepEqual(audit.data.meta.missing, ["feedback", "homework"]);
  } finally {
    ctx.restore();
  }
});

test("releasing a session that isn't on hold is refused", async () => {
  const ctx = setup({
    earnings: [{ id: 1, teacherId: 8, sessionId: 11, amountMinor: 30000, status: "PENDING", holdReleasedAt: null, session: { ...heldSession(), feedback: { id: 1 }, homeworkSkippedAt: after } }],
  });
  try {
    const res = await request(ctx.app).post("/admin/teacher-earnings/1/release-hold").set("x-test-user", "30").send({ note: "Just in case" });
    assert.equal(res.statusCode, 409);
    assert.equal(ctx.writes.length, 0);
  } finally {
    ctx.restore();
  }
});
