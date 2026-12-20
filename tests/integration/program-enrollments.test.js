// Program payments, end to end through the admin routes: assigning a
// program gives the learner its sessions as credits, bookings on those
// credits set when each payment is due, payments (partial, voided, waived)
// keep the balance right, and pausing or canceling stops the credits.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";

const { default: router } = await import("../../src/routes/admin/programEnrollmentsRoutes.js");
const { prisma } = await import("../../src/lib/prisma.js");
const { createMemoryDb, installMemoryDb } = await import("../fixtures/programPaymentsMemoryDb.js");

const ADMIN = 1;
const TEACHER = 2;
const LEARNER = 10;
const OTHER_LEARNER = 11;
const DAY = 86400_000;

const person = (id, role, name, extra = {}) => ({
  id, role, name, email: `${id}@example.test`, phone: `+2010000000${id}`, language: "en",
  isDisabled: false, deletedAt: null, passwordChangedAt: null, avatarUrl: null, notificationPreferences: null, ...extra,
});

const db = createMemoryDb({
  user: [
    person(ADMIN, "admin", "Admin"),
    person(TEACHER, "teacher", "Mona Trainer"),
    person(LEARNER, "learner", "Sara Ali"),
    person(OTHER_LEARNER, "learner", "Omar Hassan"),
  ],
  package: [{ id: 1, title: "Program", catalogKey: "program", active: false }],
});
installMemoryDb(prisma, db);

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.session = { user: { id: Number(req.headers["x-test-user"]) }, destroy: (cb) => cb?.() };
  next();
});
app.use(router);

const as = (userId) => ({
  get: (url) => request(app).get(url).set("x-test-user", String(userId)),
  post: (url, body) => request(app).post(url).set("x-test-user", String(userId)).send(body),
  patch: (url, body) => request(app).patch(url).set("x-test-user", String(userId)).send(body),
});
const admin = as(ADMIN);

const today = new Date();
today.setUTCHours(0, 0, 0, 0);

const A21 = {
  userId: LEARNER,
  kind: "stage",
  stageId: "A2.1",
  title: "A2.1 · One-to-one",
  format: "1on1",
  minutesPerSession: 60,
  sessionsTotal: 24,
  perWeek: 2,
  listPriceCents: 528000,
  priceCents: 480000, // a EGP 480 discount
  paymentsCount: 3,
  startDate: today.toISOString(),
};

/** Book a session on the program's credits, the way a booking debits them. */
function book(userPackageId, startAt, status = "scheduled") {
  const session = { id: db.tables.session.length + 500, title: "Lesson", startAt, endAt: new Date(startAt.getTime() + 3600_000), status, teacherId: TEACHER };
  db.tables.session.push(session);
  db.tables.creditDebit.push({ id: db.tables.creditDebit.length + 1, sessionId: session.id, userId: LEARNER, userPackageId, minutes: 60, reversedAt: null });
  return session;
}

test("only admins see program payments", async () => {
  const res = await as(LEARNER).get("/admin/program-enrollments");
  assert.equal(res.status, 403);
});

let programId;
let creditsId;

test("assigning with a first payment starts the program and gives its sessions as credits", async () => {
  const res = await admin.post("/admin/program-enrollments", {
    ...A21,
    firstPayment: { amountCents: 160000, method: "instapay", reference: "IP-123" },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const p = res.body.program;
  programId = p.id;
  assert.equal(p.status, "active");
  assert.equal(p.payState, "partial");
  assert.equal(p.money.discountCents, 48000);
  assert.deepEqual(p.installments.map((i) => i.amountCents), [160000, 160000, 160000]);
  assert.deepEqual(p.installments.map((i) => i.state), ["paid", "unpaid", "unpaid"]);
  assert.equal(p.nextDue.number, 2);
  assert.equal(p.payments[0].recordedBy, "Admin");
  assert.equal(p.createdBy, "Admin");

  const enrollment = db.tables.programEnrollment.find((e) => e.id === programId);
  creditsId = enrollment.userPackageId;
  const credits = db.tables.userPackage.find((c) => c.id === creditsId);
  assert.equal(credits.userId, LEARNER);
  assert.equal(credits.packageId, 1);
  assert.equal(credits.sessionsTotal, 24);
  assert.equal(credits.lessonType, "ONE_ON_ONE");
  assert.equal(credits.minutesPerSession, 60);
  assert.equal(credits.status, "active");

  const history = db.tables.audit.filter((a) => a.entity === "ProgramEnrollment" && a.entityId === programId);
  assert.deepEqual(history.map((a) => a.action), ["program_assigned"]);
});

test("payment 2 is due at the first booked session of its block", async () => {
  // Sessions 1–8 done, session 9 booked two days from now.
  for (let i = 0; i < 8; i += 1) book(creditsId, new Date(Date.now() - (20 - i) * DAY), "completed");
  const ninth = book(creditsId, new Date(Date.now() + 2 * DAY));
  const res = await admin.get(`/admin/program-enrollments/${programId}`);
  const p = res.body.program;
  const second = p.installments[1];
  assert.equal(second.dueBySession.number, 9);
  assert.equal(new Date(second.dueAt).getTime(), ninth.startAt.getTime());
  assert.equal(second.dueSoon, true);
  assert.equal(p.dueSoon, true);
  assert.deepEqual(p.progress, { total: 24, before: 0, done: 8, booked: 9, upcoming: 1 });
  assert.equal(p.sessions.length, 9);
  assert.equal(p.sessions[8].teacher, "Mona Trainer");
});

test("a payment of more than what's owed needs a second look", async () => {
  const res = await admin.post(`/admin/program-enrollments/${programId}/payments`, { amountCents: 400000, method: "cash" });
  assert.equal(res.status, 422);
  assert.equal(res.body.code, "OVERPAYMENT");
});

test("a partial payment, then voiding a mistake, keeps the balance right", async () => {
  let res = await admin.post(`/admin/program-enrollments/${programId}/payments`, { amountCents: 100000, method: "vodafone_cash" });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body.program.installments.map((i) => i.state), ["paid", "partial", "unpaid"]);
  assert.equal(res.body.program.money.outstandingCents, 220000);

  res = await admin.post(`/admin/program-enrollments/${programId}/payments/${res.body.paymentId}/void`, { reason: "Entered twice" });
  assert.equal(res.status, 200);
  assert.equal(res.body.program.money.outstandingCents, 320000);
  assert.equal(res.body.program.payments[0].voidedBy, "Admin");
  assert.equal(res.body.program.payments[0].voidReason, "Entered twice");

  res = await admin.post(`/admin/program-enrollments/${programId}/payments/${res.body.program.payments[0].id}/void`, { reason: "Again" });
  assert.equal(res.status, 409);
});

test("waiving a payment and moving a planned date", async () => {
  const third = db.tables.programInstallment.find((i) => i.enrollmentId === programId && i.number === 3);
  let res = await admin.patch(`/admin/program-enrollments/${programId}/installments/${third.id}`, { waived: true, waivedReason: "Scholarship" });
  assert.equal(res.status, 200);
  assert.equal(res.body.program.installments[2].state, "waived");
  assert.equal(res.body.program.money.outstandingCents, 160000);

  const later = new Date(Date.now() + 40 * DAY);
  res = await admin.patch(`/admin/program-enrollments/${programId}/installments/${third.id}`, { waived: false, dueDate: later.toISOString() });
  assert.equal(res.body.program.installments[2].state, "unpaid");
  assert.equal(new Date(res.body.program.installments[2].dueDate).getTime(), later.getTime());

  res = await admin.patch(`/admin/program-enrollments/${programId}/installments/${third.id}`, { amountCents: 150000 });
  assert.equal(res.body.program.money.priceCents, 470000);
});

test("pausing stops the credits, resuming brings them back, canceling ends them", async () => {
  const credits = () => db.tables.userPackage.find((c) => c.id === creditsId).status;
  let res = await admin.post(`/admin/program-enrollments/${programId}/status`, { action: "pause" });
  assert.equal(res.body.program.status, "paused");
  assert.equal(credits(), "paused");
  // A paused program raises no warnings.
  assert.equal(res.body.program.dueSoon, false);

  res = await admin.post(`/admin/program-enrollments/${programId}/status`, { action: "complete" });
  assert.equal(res.body.program.status, "completed");
  assert.equal(credits(), "completed");

  res = await admin.post(`/admin/program-enrollments/${programId}/status`, { action: "reopen" });
  assert.equal(res.body.program.status, "active");
  assert.equal(credits(), "active");

  res = await admin.post(`/admin/program-enrollments/${programId}/status`, { action: "activate" });
  assert.equal(res.status, 409);
});

test("assigned without a payment, a program waits; its first payment starts it", async () => {
  let res = await admin.post("/admin/program-enrollments", {
    ...A21,
    userId: OTHER_LEARNER,
    stageId: "B1.1",
    title: "B1.1 · Group",
    format: "group",
    minutesPerSession: 90,
    sessionsTotal: 48,
    paymentsCount: 6,
    priceCents: 756000,
    listPriceCents: 756000,
    sessionsBefore: 12,
    startDate: new Date(Date.now() - 30 * DAY).toISOString(),
  });
  assert.equal(res.status, 201);
  const waiting = res.body.program;
  assert.equal(waiting.status, "pending");
  assert.equal(db.tables.programEnrollment.find((e) => e.id === waiting.id).userPackageId, null);
  assert.equal(waiting.installments.length, 6);
  // Its first payment was due 30 days ago.
  assert.equal(waiting.overdue, true);

  res = await admin.post(`/admin/program-enrollments/${waiting.id}/payments`, { amountCents: 126000, method: "cash" });
  assert.equal(res.body.activated, true);
  assert.equal(res.body.program.status, "active");
  const credits = db.tables.userPackage.find((c) => c.id === db.tables.programEnrollment.find((e) => e.id === waiting.id).userPackageId);
  assert.equal(credits.lessonType, "GROUP");
  assert.equal(credits.minutesPerSession, 90);
  // The twelve sessions done before are already used.
  assert.equal(credits.sessionsUsed, 12);
});

test("the list filters, searches and totals", async () => {
  let res = await admin.get("/admin/program-enrollments");
  assert.equal(res.status, 200);
  assert.equal(res.body.items.length, 2);
  assert.equal(res.body.summary.counts.all, 2);
  assert.equal(res.body.summary.counts.active, 2);

  res = await admin.get("/admin/program-enrollments?q=omar");
  assert.deepEqual(res.body.items.map((p) => p.title), ["B1.1 · Group"]);

  res = await admin.get("/admin/program-enrollments?pay=dueSoon");
  assert.deepEqual(res.body.items.map((p) => p.title), ["A2.1 · One-to-one"]);

  await admin.post(`/admin/program-enrollments/${programId}/status`, { action: "cancel" });
  res = await admin.get("/admin/program-enrollments");
  assert.deepEqual(res.body.items.map((p) => p.title), ["B1.1 · Group"]);
  res = await admin.get("/admin/program-enrollments?status=canceled");
  assert.deepEqual(res.body.items.map((p) => p.title), ["A2.1 · One-to-one"]);
  // Money received on a canceled program still counts as collected.
  assert.equal(res.body.summary.money.collectedCents, 160000 + 126000);
});

test("bad input is refused", async () => {
  let res = await admin.post("/admin/program-enrollments", { ...A21, paymentsCount: 30 });
  assert.equal(res.status, 400);
  res = await admin.post("/admin/program-enrollments", { ...A21, sessionsBefore: 24 });
  assert.equal(res.status, 422);
  res = await admin.post("/admin/program-enrollments", { ...A21, userId: 999 });
  assert.equal(res.status, 404);
  res = await admin.post(`/admin/program-enrollments/${programId}/payments`, { amountCents: 100, method: "bitcoin" });
  assert.equal(res.status, 400);
  res = await admin.get("/admin/program-enrollments/9999");
  assert.equal(res.status, 404);
});
