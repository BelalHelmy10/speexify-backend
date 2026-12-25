// Exercise course payments through the admin routes: list activated and
// tracked packages, set prices, plan payments and record or void payments.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";

const { default: router } = await import("../../src/routes/admin/coursePaymentsRoutes.js");
const { prisma } = await import("../../src/lib/prisma.js");
const { createMemoryDb, installMemoryDb } = await import("../fixtures/coursePaymentsMemoryDb.js");

const ADMIN = 1;
const TEACHER = 2;
const SARA = 10;
const OMAR = 11;
const DAY = 86400_000;
const days = (n) => new Date(Date.now() + n * DAY);

const person = (id, role, name, extra = {}) => ({
  id, role, name, email: `${id}@example.test`, phone: `+2010000000${id}`, language: "en",
  isDisabled: false, deletedAt: null, passwordChangedAt: null, avatarUrl: null, notificationPreferences: null, ...extra,
});
const userPackage = (id, userId, extra = {}) => ({
  id, userId, packageId: 3, orderId: null, title: "12 sessions · 1:1", lessonType: "ONE_ON_ONE", minutesPerSession: 60,
  sessionsTotal: 12, sessionsUsed: 3, partialMinutesUsed: 0, expiresAt: days(60), status: "active", createdAt: days(-10), ...extra,
});

const db = createMemoryDb({
  user: [person(ADMIN, "admin", "Admin"), person(TEACHER, "teacher", "Mona Trainer"), person(SARA, "learner", "Sara Ali"), person(OMAR, "learner", "Omar Hassan")],
  package: [
    { id: 3, title: "Standard 12", priceUSD: 4200, priceType: "BUNDLE" },
    { id: 4, title: "Monthly plan", priceUSD: 3000, priceType: "BUNDLE" },
  ],
  // Given from the backend, no order.
  userPackage: [
    userPackage(100, SARA),
    // Bought online.
    userPackage(101, OMAR, { packageId: 4, orderId: "ord_paid", title: "Monthly plan", sessionsUsed: 0, createdAt: days(-2) }),
    // Used up.
    userPackage(102, OMAR, { sessionsUsed: 12, createdAt: days(-90) }),
  ],
  order: [{ id: "ord_paid", status: "paid", amountCents: 300000, currency: "EGP", updatedAt: days(-2) }],
  session: [{ id: 500, title: "Lesson", startAt: days(2), status: "scheduled", teacherId: TEACHER }],
  creditDebit: [{ id: 1, sessionId: 500, userId: SARA, userPackageId: 100, reversedAt: null }],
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
  put: (url, body) => request(app).put(url).set("x-test-user", String(userId)).send(body),
});
const admin = as(ADMIN);
const creditsBefore = JSON.stringify(db.tables.userPackage);

test("only admins see course payments", async () => {
  assert.equal((await as(SARA).get("/admin/course-payments")).status, 403);
});

test("team-activated packs appear before billing setup", async () => {
  const res = await admin.get("/admin/course-payments?state=all");
  assert.equal(res.status, 200);
  const byId = Object.fromEntries(res.body.items.map((c) => [c.id, c]));
  // 101 was bought through Paymob and has no billing record yet.
  assert.deepEqual(Object.keys(byId).sort(), ["100", "102"]);
  assert.equal(byId[100].payState, "unset");
  assert.equal(byId[100].catalogPriceCents, 420000);
  assert.equal(byId[100].sessions.upcoming, 1);
  assert.equal(byId[100].state, "active");
  assert.equal(byId[102].state, "used_up");
  assert.equal(res.body.summary.counts.all, 2);

  // The default view is packs learners can still use.
  const current = await admin.get("/admin/course-payments");
  assert.deepEqual(current.body.items.map((c) => c.id), [100]);
  assert.equal(current.body.summary.counts.unset, 2);
});

test("setting a price, a plan with any amounts and dates, then payments", async () => {
  let res = await admin.patch("/admin/course-payments/100", { priceCents: 400000, notes: "Agreed 200 off" });
  assert.equal(res.status, 200);
  assert.equal(res.body.course.payState, "unpaid");
  assert.equal(res.body.course.notes, "Agreed 200 off");

  res = await admin.put("/admin/course-payments/100/schedule", {
    items: [
      { dueDate: days(-3).toISOString(), amountCents: 150000, note: "First" },
      { dueDate: days(4).toISOString(), amountCents: 100000 },
      { dueDate: null, amountCents: 150000, note: "When she can" },
    ],
  });
  assert.equal(res.status, 200);
  const c = res.body.course;
  assert.equal(c.plan.length, 3);
  assert.equal(c.overdue, true);
  assert.equal(c.money.overdueCents, 150000);

  res = await admin.post("/admin/course-payments/100/payments", { amountCents: 200000, method: "instapay", reference: "IP-9" });
  assert.equal(res.status, 201);
  const after = res.body.course;
  assert.deepEqual(after.plan.map((p) => p.state), ["paid", "partial", "unpaid"]);
  assert.equal(after.overdue, false);
  assert.equal(after.dueSoon, true);
  assert.equal(after.money.outstandingCents, 200000);
  assert.equal(after.payments[0].recordedBy, "Admin");
  assert.equal(after.sessionsList[0].teacher, "Mona Trainer");
});

test("too much needs a second look; voiding puts the balance back", async () => {
  let res = await admin.post("/admin/course-payments/100/payments", { amountCents: 500000, method: "cash" });
  assert.equal(res.status, 422);
  assert.equal(res.body.code, "OVERPAYMENT");

  res = await admin.post("/admin/course-payments/100/payments", { amountCents: 50000, method: "cash" });
  const id = res.body.paymentId;
  assert.equal(res.body.course.money.outstandingCents, 150000);
  res = await admin.post(`/admin/course-payments/100/payments/${id}/void`, { reason: "Entered twice" });
  assert.equal(res.status, 200);
  assert.equal(res.body.course.money.outstandingCents, 200000);
  assert.equal((await admin.post(`/admin/course-payments/100/payments/${id}/void`, { reason: "Again" })).status, 409);
});

test("waiving a planned payment, and saving the plan keeps the waiver", async () => {
  const current = (await admin.get("/admin/course-payments/100")).body.course;
  const items = current.plan.map((p, i) => ({
    id: p.id, dueDate: p.dueDate, amountCents: p.amountCents, note: p.note, waived: i === 2, waivedReason: i === 2 ? "Goodwill" : null,
  }));
  const res = await admin.put("/admin/course-payments/100/schedule", { items });
  assert.equal(res.body.course.plan[2].state, "waived");
  assert.equal(res.body.course.money.owedCents, 250000);
  assert.equal(res.body.course.money.outstandingCents, 50000);
});

test("filters, search and the learner view", async () => {
  let res = await admin.get("/admin/course-payments?pay=owing");
  assert.deepEqual(res.body.items.map((c) => c.id), [100]);
  res = await admin.get("/admin/course-payments?q=sara");
  assert.deepEqual(res.body.items.map((c) => c.id), [100]);
  res = await admin.get(`/admin/course-payments?userId=${OMAR}&state=all`);
  assert.deepEqual(res.body.items.map((c) => c.id), [102]);
});

test("hiding takes a pack off the list and its totals, nothing else; it can come back", async () => {
  const before = (await admin.get("/admin/course-payments?state=all")).body;
  let res = await admin.patch("/admin/course-payments/102", { hidden: true });
  assert.equal(res.status, 200);
  assert.equal(res.body.course.hidden, true);

  res = await admin.get("/admin/course-payments?state=all");
  assert.deepEqual(res.body.items.map((c) => c.id), [100]);
  assert.equal(res.body.summary.counts.all, before.summary.counts.all - 1);
  assert.equal(res.body.summary.counts.hidden, 1);
  res = await admin.get("/admin/course-payments?state=hidden");
  assert.deepEqual(res.body.items.map((c) => c.id), [102]);

  res = await admin.patch("/admin/course-payments/102", { hidden: false });
  assert.equal(res.body.course.hidden, false);
  res = await admin.get("/admin/course-payments?state=all");
  assert.equal(res.body.summary.counts.hidden, 0);
  const actions = (await admin.get("/admin/course-payments/102")).body.course.history.map((h) => h.action);
  assert.ok(actions.includes("course_hidden") && actions.includes("course_shown"));
});

test("the list keeps the order it was dragged into; new packs show on top", async () => {
  let res = await admin.get("/admin/course-payments?state=all");
  // Never arranged: newest first.
  assert.deepEqual(res.body.items.map((c) => c.id), [100, 102]);

  res = await request(app).put("/admin/course-payments/order").set("x-test-user", String(ADMIN)).send({ ids: [102, 100, 999] });
  assert.equal(res.status, 200);
  assert.equal(res.body.count, 2);
  res = await admin.get("/admin/course-payments?state=all");
  assert.deepEqual(res.body.items.map((c) => c.id), [102, 100]);

  // A pack activated after the list was arranged shows first, to be placed.
  db.tables.userPackage.push(userPackage(103, SARA, { title: "Starter", sessionsTotal: 4, sessionsUsed: 0, createdAt: new Date() }));
  res = await admin.get("/admin/course-payments?state=all");
  assert.deepEqual(res.body.items.map((c) => c.id), [103, 102, 100]);
  db.tables.userPackage.pop();

  assert.equal((await request(app).put("/admin/course-payments/order").set("x-test-user", String(ADMIN)).send({ ids: [] })).status, 400);
});

test("credits and sessions are never changed", () => {
  assert.equal(JSON.stringify(db.tables.userPackage), creditsBefore);
});

test("every change is in the history", async () => {
  const res = await admin.get("/admin/course-payments/100");
  const actions = res.body.course.history.map((h) => h.action);
  for (const action of ["course_price_set", "course_notes_saved", "course_schedule_saved", "course_payment_recorded", "course_payment_voided"]) {
    assert.ok(actions.includes(action), action);
  }
});

test("bad input is refused", async () => {
  assert.equal((await admin.get("/admin/course-payments/999")).status, 404);
  assert.equal((await admin.post("/admin/course-payments/100/payments", { amountCents: 100, method: "bitcoin" })).status, 400);
  assert.equal((await admin.put("/admin/course-payments/100/schedule", { items: [{ amountCents: -5 }] })).status, 400);
  assert.equal((await admin.patch("/admin/course-payments/100", {})).status, 400);
});

test("showing an online purchase includes the existing checkout payment once", async () => {
  const before = (await admin.get("/admin/course-payments?state=all")).body;
  const shown = await admin.patch("/admin/course-payments/101", { hidden: false });
  assert.equal(shown.status, 200);
  assert.equal(shown.body.course.online.id, "ord_paid");
  assert.deepEqual(shown.body.course.payments, []);

  const visible = (await admin.get("/admin/course-payments?pay=paid")).body;
  const course = visible.items.find((item) => item.id === 101);
  assert.equal(course.money.paidCents, 300000);
  assert.equal(course.money.outstandingCents, 0);
  assert.equal(visible.summary.money.collectedCents, before.summary.money.collectedCents + 300000);
  assert.equal(JSON.stringify(db.tables.userPackage), creditsBefore);

  assert.equal((await admin.patch("/admin/course-payments/101", { hidden: true })).status, 200);
  assert.deepEqual((await admin.get("/admin/course-payments?state=hidden")).body.items.map((item) => item.id), [101]);
  assert.equal((await admin.get("/admin/course-payments?state=all")).body.summary.money.collectedCents, before.summary.money.collectedCents);
});
