import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import createRouter from "../../src/routes/sessions/admin/createRoutes.js";
import previewRouter from "../../src/routes/sessions/admin/previewRoutes.js";
import bulkRouter from "../../src/routes/sessions/bulk-create.js";
import { prisma } from "../../src/lib/prisma.js";

test("normal bookings require explicit credit approval, but no reason; conflicts and admin checks remain", async () => {
  const restores = [];
  const stub = (model, key, replacement) => {
    const original = model[key];
    model[key] = replacement;
    restores.push(() => { model[key] = original; });
  };
  const audits = [];
  const sessions = [];
  const debits = [];
  let pack;
  let conflicts = false;
  stub(prisma.user, "findUnique", async ({ where }) => ({ id: where.id, name: `User ${where.id}`, email: `user${where.id}@example.test`, role: where.id === 99 ? "admin" : where.id === 7 ? "teacher" : "learner", isDisabled: false, timezone: "Africa/Cairo" }));
  stub(prisma.user, "findMany", async ({ where }) => (where.id?.in || []).map(id => ({ id, name: `Learner ${id}`, email: `user${id}@example.test`, role: "learner", timezone: "Africa/Cairo" })));
  stub(prisma.user, "findFirst", async () => null);
  stub(prisma.availability, "findMany", async () => []);
  stub(prisma.session, "findMany", async () => conflicts ? [{ id: 5, title: "Existing session" }] : []);
  stub(prisma.session, "create", async ({ data }) => { const session = { id: 100 + sessions.length, ...data }; sessions.push(session); return session; });
  stub(prisma.session, "findUnique", async ({ where }) => sessions.find(session => session.id === where.id));
  stub(prisma.sessionParticipant, "create", async ({ data }) => data);
  stub(prisma.sessionParticipant, "createMany", async ({ data }) => ({ count: data.length }));
  stub(prisma.userPackage, "findMany", async () => pack ? [{ ...pack }] : []);
  stub(prisma.userPackage, "findUnique", async () => pack ? { ...pack } : null);
  stub(prisma.userPackage, "update", async ({ data }) => {
    if (!pack) throw new Error("Override must not debit credits");
    return { ...Object.assign(pack, data) };
  });
  stub(prisma.creditDebit, "create", async ({ data }) => {
    if (!pack) throw new Error("Override must not create credit debits");
    debits.push(data);
    return data;
  });
  stub(prisma.creditDebit, "findFirst", async () => null);
  stub(prisma, "$transaction", async work => work(prisma));
  stub(prisma, "$queryRaw", async () => []);
  stub(prisma, "$executeRaw", async () => []);
  stub(prisma.audit, "create", async ({ data }) => { audits.push(data); return { id: 1 }; });
  stub(prisma.notification, "findFirst", async () => null);
  stub(prisma.notification, "create", async ({ data }) => ({ id: 1, ...data }));
  stub(prisma.emailSuppression, "findMany", async () => []);
  stub(prisma.notificationDelivery, "create", async () => ({ id: 1 }));

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: Number(req.headers["x-test-user"] || 99) } }; next(); });
  app.use(createRouter, previewRouter, bulkRouter);
  const payload = { type: "ONE_ON_ONE", learnerId: 10, teacherId: 7, title: "Speaking practice", startAt: "2027-01-04T10:00:00Z", durationMin: 60 };
  try {
    const blockedPreview = await request(app).post("/admin/sessions/preview").send(payload);
    assert.equal(blockedPreview.statusCode, 200);
    assert.equal(blockedPreview.body.canCreate, false);
    assert.equal((await request(app).post("/admin/sessions").send(payload)).statusCode, 422);

    for (const note of [undefined, "", "OK"]) {
      const approved = { ...payload, allowNoCredit: true, ...(note !== undefined ? { allowNoCreditReason: note } : {}) };
      const preview = await request(app).post("/admin/sessions/preview").send(approved);
      assert.equal(preview.body.canCreate, true, JSON.stringify(preview.body));
      const created = await request(app).post("/admin/sessions").send(approved);
      assert.equal(created.statusCode, 201, JSON.stringify(created.body));
      const audit = audits.findLast(row => row.action === "session_create");
      assert.equal(audit.actorId, 99);
      assert.equal(audit.meta.creditOverrideAllowed, true);
      assert.equal(audit.meta.creditOverrideReason, note || "");
      assert.equal(audit.meta.creditConsumed, false);
    }

    const series = { type: "ONE_ON_ONE", learnerId: 10, teacherId: 7, startDate: "2027-01-04", dayOfWeek: 1, time: "12:00", timeZone: "Africa/Cairo", numberOfSessions: 2 };
    const blockedSeries = await request(app).post("/admin/sessions/bulk-create").send(series);
    assert.equal(blockedSeries.statusCode, 422, JSON.stringify(blockedSeries.body));
    const approvedSeries = await request(app).post("/admin/sessions/bulk-create").send({ ...series, allowNoCredit: true });
    assert.equal(approvedSeries.statusCode, 201, JSON.stringify(approvedSeries.body));

    const group = { ...payload, type: "GROUP", learnerIds: [10, 11], capacity: 2, allowNoCredit: true };
    assert.equal((await request(app).post("/admin/sessions/preview").send(group)).body.canCreate, true);
    const groupCreated = await request(app).post("/admin/sessions").send(group);
    assert.equal(groupCreated.statusCode, 201, JSON.stringify(groupCreated.body));
    assert.equal(groupCreated.body.session.type, "GROUP");

    // A trial: a one-on-one that uses no credit, needs no approval, and is never
    // recorded as a "without credits" override, even if the form sent one.
    const trial = { type: "TRIAL", learnerId: 10, teacherId: 7, startAt: "2027-01-05T10:00:00Z", durationMin: 30 };
    const trialPreview = await request(app).post("/admin/sessions/preview").send(trial);
    assert.equal(trialPreview.body.canCreate, true, JSON.stringify(trialPreview.body));
    assert.equal(trialPreview.body.schedule.isTrial, true);
    assert.equal(trialPreview.body.schedule.title, "Trial Session");
    assert.equal(trialPreview.body.credit.requiresOverride, false);
    const trialCreated = await request(app).post("/admin/sessions").send({ ...trial, allowNoCredit: true });
    assert.equal(trialCreated.statusCode, 201, JSON.stringify(trialCreated.body));
    assert.equal(trialCreated.body.session.type, "ONE_ON_ONE");
    assert.equal(trialCreated.body.session.isTrial, true);
    assert.equal(trialCreated.body.session.title, "Trial Session");
    const trialAudit = audits.findLast(row => row.action === "session_create");
    assert.equal(trialAudit.meta.isTrial, true);
    assert.equal(trialAudit.meta.creditOverrideAllowed, false);
    assert.equal(trialAudit.meta.creditConsumed, false);

    pack = { id: 1, minutesPerSession: 60, sessionsTotal: 12, sessionsUsed: 0, partialMinutesUsed: 0, status: "active" };
    const singlePreview = await request(app).post("/admin/sessions/preview").send({ ...payload, durationMin: 30 });
    assert.equal(singlePreview.body.credit.requiredCredits, 0.5);
    assert.equal(singlePreview.body.credit.learners[0].afterBooking, 11.5);

    const shortSeries = { ...series, numberOfSessions: 6, durationMin: 30 };
    const bulkPreview = await request(app).get("/admin/sessions/bulk-credit-preview")
      .query({ learnerIds: "10", type: "ONE_ON_ONE", durationMin: 30, count: 6 }).expect(200);
    assert.equal(bulkPreview.body[0].bookableSessions, 24);
    assert.equal(bulkPreview.body[0].requiredCredits, 3);

    const shortBookings = await request(app).post("/admin/sessions/bulk-create").send(shortSeries).expect(201);
    assert.equal(shortBookings.body.created, 6);
    assert.equal(shortBookings.body.creditsConsumed, 3);
    assert.equal(shortBookings.body.creditsAfter, 9);
    assert.deepEqual(debits.map(debit => debit.minutes), [30, 30, 30, 30, 30, 30]);

    conflicts = true;
    const conflictPreview = await request(app).post("/admin/sessions/preview").send({ ...payload, allowNoCredit: true });
    assert.equal(conflictPreview.body.canCreate, false);
    assert.equal((await request(app).post("/admin/sessions").send({ ...payload, allowNoCredit: true })).statusCode, 409);
    assert.equal((await request(app).post("/admin/sessions").set("x-test-user", "10").send({ ...payload, allowNoCredit: true })).statusCode, 403);
  } finally {
    restores.reverse().forEach(restore => restore());
  }
});
