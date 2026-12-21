// Course payments: how a package's money side adds up from the price, the
// planned payments and the payments received (and a paid Paymob order).
import test from "node:test";
import assert from "node:assert/strict";
import { catalogPriceCents, courseState, summarizeBook, summarizeCourse } from "../../src/services/packageBillingService.js";

const DAY = 86400_000;
const NOW = new Date("2027-01-10T12:00:00Z");
const day = (n) => new Date(NOW.getTime() + n * DAY);
const EGP = (pounds) => pounds * 100;

const pack = (extra = {}) => ({
  id: 1, userId: 10, packageId: 3, orderId: null, title: "8 sessions · 1:1", lessonType: "ONE_ON_ONE",
  minutesPerSession: 60, sessionsTotal: 8, sessionsUsed: 2, partialMinutesUsed: 0, expiresAt: null,
  status: "active", createdAt: day(-20), ...extra,
});
const inst = (id, dueDays, amount, extra = {}) => ({ id, dueDate: dueDays === null ? null : day(dueDays), amountCents: EGP(amount), waivedAt: null, ...extra });
const pay = (amount, extra = {}) => ({ id: Math.random(), amountCents: EGP(amount), paidAt: day(-1), method: "cash", ...extra });
const billing = (price) => ({ id: 7, userPackageId: 1, priceCents: price === null ? null : EGP(price), currency: "EGP", notes: "" });

test("with no price and no payments, the price is simply not set", () => {
  const c = summarizeCourse({ pack: pack() }, NOW);
  assert.equal(c.payState, "unset");
  assert.equal(c.money.outstandingCents, null);
  assert.equal(c.overdue, false);
  assert.equal(c.state, "active");
});

test("payments fill the planned payments oldest first; a late one is overdue", () => {
  const c = summarizeCourse({
    pack: pack(),
    billing: billing(3000),
    installments: [inst(2, 20, 1000), inst(1, -5, 1000), inst(3, 50, 1000)],
    payments: [pay(1300)],
  }, NOW);
  assert.equal(c.payState, "partial");
  assert.deepEqual(c.plan.map((p) => [p.id, p.state, p.remainingCents]), [
    [1, "paid", 0],
    [2, "partial", EGP(700)],
    [3, "unpaid", EGP(1000)],
  ]);
  assert.equal(c.overdue, false);
  assert.equal(c.money.outstandingCents, EGP(1700));
  assert.equal(c.nextDue.id, 2);

  const late = summarizeCourse({ pack: pack(), billing: billing(3000), installments: [inst(1, -5, 1000)], payments: [pay(200)] }, NOW);
  assert.equal(late.overdue, true);
  assert.equal(late.money.overdueCents, EGP(800));
});

test("a payment due today is due soon, not overdue; within a week is due soon", () => {
  const today = summarizeCourse({ pack: pack(), billing: billing(1000), installments: [inst(1, 0, 1000)] }, NOW);
  assert.equal(today.overdue, false);
  assert.equal(today.dueSoon, true);
  const later = summarizeCourse({ pack: pack(), billing: billing(1000), installments: [inst(1, 12, 1000)] }, NOW);
  assert.equal(later.dueSoon, false);
});

test("payments without a plan just reduce what's left; no dates, no overdue", () => {
  const c = summarizeCourse({ pack: pack(), billing: billing(2400), payments: [pay(500), pay(700)] }, NOW);
  assert.equal(c.payState, "partial");
  assert.equal(c.money.outstandingCents, EGP(1200));
  assert.equal(c.overdue, false);
  assert.equal(c.nextDue, null);
});

test("voided payments count for nothing; waived ones aren't owed", () => {
  const c = summarizeCourse({
    pack: pack(),
    billing: billing(2000),
    installments: [inst(1, -10, 1000, { waivedAt: day(-2) }), inst(2, 10, 1000)],
    payments: [pay(1000, { voidedAt: day(-1) })],
  }, NOW);
  assert.equal(c.money.paidCents, 0);
  assert.equal(c.money.owedCents, EGP(1000));
  assert.equal(c.money.waivedCents, EGP(1000));
  assert.equal(c.overdue, false);
  assert.equal(c.plan[0].state, "waived");
});

test("a package bought online counts its paid order as paid in full", () => {
  const c = summarizeCourse({
    pack: pack({ orderId: "ord_1" }),
    order: { id: "ord_1", status: "paid", amountCents: EGP(3600), currency: "EGP", updatedAt: day(-20) },
  }, NOW);
  assert.equal(c.payState, "paid");
  assert.equal(c.paidOnline, true);
  assert.equal(c.money.priceCents, EGP(3600));
  // A pending order is not money received.
  const pending = summarizeCourse({ pack: pack({ orderId: "ord_2" }), order: { id: "ord_2", status: "pending", amountCents: EGP(3600) } }, NOW);
  assert.equal(pending.payState, "unset");
});

test("payments before a price is set show as partly paid", () => {
  const c = summarizeCourse({ pack: pack(), billing: billing(null), payments: [pay(500)] }, NOW);
  assert.equal(c.payState, "partial");
  assert.equal(c.money.paidCents, EGP(500));
});

test("a plan made after earlier payments lists them first, then what's left", () => {
  // Price 4000, 2000 paid before the plan: the page's Fill in adds an
  // "Already paid" line, then splits the other 2000.
  const plan = [inst(1, -5, 2000, { note: "Already paid" }), inst(2, 10, 1000), inst(3, 40, 1000)];
  const c = summarizeCourse({ pack: pack(), billing: billing(4000), installments: plan, payments: [pay(2000)] }, NOW);
  assert.deepEqual(c.plan.map((p) => p.state), ["paid", "unpaid", "unpaid"]);
  assert.equal(c.money.outstandingCents, EGP(2000));
  assert.equal(c.nextDue.id, 2);
  const later = summarizeCourse({ pack: pack(), billing: billing(4000), installments: plan, payments: [pay(2000), pay(1500)] }, NOW);
  assert.deepEqual(later.plan.map((p) => [p.state, p.remainingCents]), [["paid", 0], ["paid", 0], ["partial", EGP(500)]]);
});

test("unscheduled money is what's owed beyond the plan", () => {
  const c = summarizeCourse({ pack: pack(), billing: billing(3000), installments: [inst(1, 5, 1000)], payments: [] }, NOW);
  assert.equal(c.money.unscheduledCents, EGP(2000));
});

test("course state follows the sessions held, not just booked", () => {
  assert.equal(courseState(pack({ sessionsUsed: 0 }), NOW), "not_started");
  assert.equal(courseState(pack({ sessionsUsed: 8 }), NOW), "used_up");
  // All 8 booked, none held yet: not started, not used up.
  assert.equal(courseState(pack({ sessionsUsed: 8 }), NOW, 8), "not_started");
  // All booked, 5 held, 3 still ahead: running.
  assert.equal(courseState(pack({ sessionsUsed: 8 }), NOW, 3), "active");
  assert.equal(courseState(pack({ expiresAt: day(-1) }), NOW), "expired");
  assert.equal(courseState(pack({ status: "canceled" }), NOW), "canceled");
  assert.equal(courseState(pack(), NOW), "active");
});

test("sessions done leaves out the ones booked ahead", () => {
  const c = summarizeCourse({ pack: pack({ sessionsUsed: 4, sessionsTotal: 4 }), upcoming: [{ startAt: day(2) }, { startAt: day(5) }] }, NOW);
  assert.equal(c.sessions.done, 2);
  assert.equal(c.sessions.upcoming, 2);
  assert.equal(c.sessions.left, 0);
  assert.equal(c.state, "active");
});

test("catalog price is the package's base EGP amount, none for custom packages", () => {
  assert.equal(catalogPriceCents({ priceUSD: 3600, priceType: "BUNDLE" }), EGP(3600));
  assert.equal(catalogPriceCents({ priceUSD: 3600, priceType: "CUSTOM" }), null);
  assert.equal(catalogPriceCents({ priceUSD: null, priceType: "BUNDLE" }), null);
});

test("hidden packs leave the totals and only count as hidden", () => {
  const shown = summarizeCourse({ pack: pack({ id: 1 }), billing: billing(1000) }, NOW);
  const hidden = summarizeCourse({ pack: pack({ id: 2 }), billing: { ...billing(5000), hiddenAt: day(-1) } }, NOW);
  assert.equal(hidden.hidden, true);
  const book = summarizeBook([shown, hidden]);
  assert.equal(book.counts.all, 1);
  assert.equal(book.counts.hidden, 1);
  assert.equal(book.money.agreedCents, EGP(1000));
});

test("book totals add up across packages", () => {
  const courses = [
    summarizeCourse({ pack: pack({ id: 1 }), billing: billing(3000), payments: [pay(3000)] }, NOW),
    summarizeCourse({ pack: pack({ id: 2 }), billing: billing(2000), installments: [inst(1, -3, 2000)], payments: [pay(500)] }, NOW),
    summarizeCourse({ pack: pack({ id: 3 }) }, NOW),
  ];
  const book = summarizeBook(courses);
  assert.equal(book.counts.paid, 1);
  assert.equal(book.counts.partial, 1);
  assert.equal(book.counts.unset, 1);
  assert.equal(book.counts.overdue, 1);
  assert.equal(book.money.agreedCents, EGP(5000));
  assert.equal(book.money.collectedCents, EGP(3500));
  assert.equal(book.money.outstandingCents, EGP(1500));
  assert.equal(book.money.overdueCents, EGP(1500));
});
