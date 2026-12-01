// Runs the coach access rules against a real PostgreSQL database. It only
// runs on a local database named speexify_test (the one CI creates), so it
// can never touch real data.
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

test("placement reports: coach access, trial links, history and privacy on real PostgreSQL", { skip: !disposableDatabase() }, async (t) => {
  const { prisma } = await import("../../src/lib/prisma.js");
  const { default: router, placementReportNotifier } = await import("../../src/routes/placementReports.js");
  const { defaultReportContent, SKILLS } = await import("../../src/services/placementReportService.js");
  const { updateAdminBooking, learnerMatches } = await import("../../src/services/trialBookings.js");
  const sent = [];
  placementReportNotifier.published = async ({ report }) => sent.push(report.id);

  const userIds = [];
  const slotIds = [];
  t.after(async () => {
    await prisma.audit.deleteMany({ where: { actorId: { in: userIds } } });
    await prisma.placementReport.deleteMany({ where: { learnerId: { in: userIds } } });
    await prisma.session.deleteMany({ where: { teacherId: { in: userIds } } });
    await prisma.trialBooking.deleteMany({ where: { slotId: { in: slotIds } } });
    await prisma.trialSlot.deleteMany({ where: { id: { in: slotIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });
  const makeUser = async (role, over = {}) => {
    const user = await prisma.user.create({
      data: { role, name: `QA ${role}`, email: `${randomBytes(8).toString("hex")}@example.test`, hashedPassword: "test-only", ...over },
    });
    userIds.push(user.id);
    return user;
  };
  const digits = String(Date.now()).slice(-8);
  const [admin, coach, other, learner, classmate, trialLearner] = [
    await makeUser("admin"), await makeUser("teacher"), await makeUser("teacher"),
    await makeUser("learner"), await makeUser("learner"), await makeUser("learner", { phone: `+2010${digits}` }),
  ];
  const past = (hours) => new Date(Date.now() - hours * 3600000);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { user: { id: Number(req.headers["x-test-user"]) } };
    next();
  });
  app.use(router);
  const call = (method, path, user, body) => {
    const req = request(app)[method](path).set("x-test-user", String(user.id));
    return body ? req.send(body) : req;
  };
  const content = (band) => {
    const c = defaultReportContent(band);
    for (const skill of SKILLS) c.skills[skill] = band;
    return c;
  };
  const list = (person, who) => call("get", `/learners/${person.id}/placement-reports`, who);

  // A group lesson: the learner came, their classmate didn't.
  assert.equal((await list(learner, coach)).statusCode, 403);
  await prisma.session.create({
    data: {
      title: "QA", type: "GROUP", status: "completed", startAt: past(5), teacherId: coach.id,
      participants: { create: [{ userId: learner.id, status: "attended" }, { userId: classmate.id, status: "no_show" }] },
    },
  });
  assert.equal((await list(learner, coach)).statusCode, 200);
  assert.equal((await list(classmate, coach)).statusCode, 403);
  assert.equal((await list(learner, other)).statusCode, 403);

  // Write, publish, and refuse an out-of-date save.
  const created = await call("post", `/learners/${learner.id}/placement-reports`, coach, { content: content("A2.1") });
  assert.equal(created.statusCode, 201);
  const { id, updatedAt } = created.body.report;
  const edited = await call("put", `/placement-reports/${id}`, admin, { content: content("A2.2"), expectedUpdatedAt: updatedAt });
  assert.equal(edited.statusCode, 200);
  assert.equal((await call("put", `/placement-reports/${id}`, coach, { content: content("C1.1"), expectedUpdatedAt: updatedAt })).statusCode, 409);

  // Two people publish at the same moment: the learner is told once.
  const race = await Promise.all([coach, admin, coach, admin].map((who) => call("post", `/placement-reports/${id}/publish`, who, {})));
  assert.ok(race.every((r) => [200, 409].includes(r.statusCode)));
  assert.deepEqual(sent, [id]);
  assert.equal(await prisma.audit.count({ where: { entity: "PlacementReport", entityId: id, action: "placement_report_publish" } }), 1);

  // An older report, hidden and shown again, stays behind the newer one.
  const older = await call("post", `/learners/${learner.id}/placement-reports`, admin, { content: content("A1.1") });
  const oldId = older.body.report.id;
  await prisma.placementReport.update({ where: { id: oldId }, data: { status: "published", publishedAt: past(48) } });
  await call("post", `/placement-reports/${oldId}/unpublish`, admin, {});
  assert.equal((await call("post", `/placement-reports/${oldId}/publish`, admin, {})).body.notified, false);
  const mine = await call("get", "/me/placement-report", learner);
  assert.equal(mine.body.report.band, "A2.2");
  assert.equal(mine.body.state, "published");
  const history = (await list(learner, coach)).body.reports.find((r) => r.id === id).history;
  assert.deepEqual(history.map((h) => h.action), ["publish", "update", "create"]);

  // A trial opens the learner's reports only once an admin has linked it.
  const slot = await prisma.trialSlot.create({ data: { startAt: past(3), endAt: past(2.5), trainerId: coach.id, reservedCount: 1 } });
  slotIds.push(slot.id);
  const booking = await prisma.trialBooking.create({
    data: { tokenHash: randomBytes(32).toString("hex"), slotId: slot.id, name: "QA Trial", phone: `+2010${digits}`, status: "COMPLETED", trainerId: coach.id },
  });
  assert.equal((await list(trialLearner, coach)).statusCode, 403, "a matching phone number isn't enough");
  const before = (await call("get", "/placement-reports/learners", coach)).body;
  assert.deepEqual(before.learners.map((l) => l.id), [learner.id]);
  assert.deepEqual(before.unlinkedTrials.map((u) => u.id), [booking.id]);
  assert.deepEqual((await learnerMatches(booking.id)).map((u) => [u.id, u.samePhone]), [[trialLearner.id, true]]);

  await updateAdminBooking(booking.id, { learnerId: trialLearner.id }, undefined, { actorId: admin.id });
  assert.equal((await list(trialLearner, coach)).statusCode, 200);
  assert.equal((await list(trialLearner, other)).statusCode, 403);
  const after = (await call("get", "/placement-reports/learners", coach)).body;
  assert.ok(after.learners.some((l) => l.id === trialLearner.id && l.via === "trial"));
  assert.equal(after.unlinkedTrials.length, 0);

  // The privacy filters find this learner's history and leave everyone else's.
  const about = (entity, learnerId) => prisma.audit.count({ where: { entity, meta: { path: ["learnerId"], equals: learnerId } } });
  assert.equal(await about("TrialBooking", trialLearner.id), 1);
  assert.ok((await about("PlacementReport", learner.id)) >= 3);
  assert.equal(await about("PlacementReport", trialLearner.id), 0);
});
