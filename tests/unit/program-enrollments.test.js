// Programs paid in installments: how the plan is split, how payments are
// spread over it, and when each payment is due (before its block's first
// session, once that session is booked).
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildInstallmentPlan,
  summarizeBook,
  summarizeProgram,
} from "../../src/services/programEnrollmentService.js";

const DAY = 86400_000;
const NOW = new Date("2027-01-10T12:00:00Z");
const START = new Date("2027-01-01T00:00:00Z");
const days = (n) => new Date(NOW.getTime() + n * DAY);

const EGP = (pounds) => pounds * 100;

function program({ status = "active", sessionsTotal = 24, sessionsBefore = 0, priceCents = EGP(5280), payments = 3, ...rest } = {}) {
  const plan = buildInstallmentPlan({ priceCents, paymentsCount: payments, sessionsTotal, startDate: START, perWeek: 2 });
  return {
    enrollment: {
      id: 1, userId: 10, title: "A2.1 · One-to-one", kind: "stage", stageId: "A2.1", format: "1on1",
      lessonType: "ONE_ON_ONE", minutesPerSession: 60, sessionsTotal, sessionsBefore, perWeek: 2,
      listPriceCents: EGP(5280), priceCents, currency: "EGP", paymentsCount: payments, startDate: START,
      status, createdAt: START, ...rest,
    },
    installments: plan.map((step, i) => ({ id: 100 + i, ...step })),
    payments: [],
    learner: { id: 10, name: "Sara Ali", email: "sara@example.test", phone: "+201000000000" },
    sessions: [],
  };
}

const pay = (amount, extra = {}) => ({ id: Math.random(), amountCents: EGP(amount), paidAt: START, method: "cash", ...extra });
const booking = (id, startAt, status = "scheduled") => ({ id, startAt, endAt: new Date(new Date(startAt).getTime() + 3600_000), status });

test("a stage splits into equal payments, each before an equal block of sessions", () => {
  const plan = buildInstallmentPlan({ priceCents: EGP(5280), paymentsCount: 3, sessionsTotal: 24, startDate: START, perWeek: 2 });
  assert.deepEqual(plan.map((p) => p.amountCents), [EGP(1760), EGP(1760), EGP(1760)]);
  assert.deepEqual(plan.map((p) => [p.fromSession, p.toSession]), [[1, 8], [9, 16], [17, 24]]);
  // Twice a week, session 9 starts four weeks in.
  assert.deepEqual(plan.map((p) => (p.dueDate - START) / DAY), [0, 28, 56]);
});

test("payments are whole pounds and add up exactly to the price", () => {
  const plan = buildInstallmentPlan({ priceCents: EGP(1000), paymentsCount: 3, sessionsTotal: 10, startDate: START });
  assert.deepEqual(plan.map((p) => p.amountCents), [EGP(333), EGP(333), EGP(334)]);
  assert.deepEqual(plan.map((p) => [p.fromSession, p.toSession]), [[1, 3], [4, 6], [7, 10]]);
});

test("a partial payment fills the first installment, then the next", () => {
  const row = program();
  row.payments = [pay(1760), pay(500)];
  const s = summarizeProgram(row, NOW);
  assert.equal(s.payState, "partial");
  assert.deepEqual(s.installments.map((i) => [i.state, i.paidCents, i.remainingCents]), [
    ["paid", EGP(1760), 0],
    ["partial", EGP(500), EGP(1260)],
    ["unpaid", 0, EGP(1760)],
  ]);
  assert.equal(s.money.paidCents, EGP(2260));
  assert.equal(s.money.outstandingCents, EGP(3020));
  assert.equal(s.nextDue.number, 2);
  assert.equal(s.nextDue.remainingCents, EGP(1260));
});

test("a voided payment counts for nothing", () => {
  const row = program();
  row.payments = [pay(1760, { voidedAt: NOW })];
  const s = summarizeProgram(row, NOW);
  assert.equal(s.payState, "unpaid");
  assert.equal(s.money.paidCents, 0);
});

test("the next payment is due at the block's first booked session, else on the planned date", () => {
  const row = program();
  row.payments = [pay(1760)];
  // Eight sessions done, one a day; session 9 is booked in three days.
  row.sessions = [
    ...Array.from({ length: 8 }, (_, i) => booking(i + 1, new Date(START.getTime() + i * DAY))),
    booking(9, days(3)),
  ];
  const s = summarizeProgram(row, NOW);
  const second = s.installments[1];
  assert.equal(second.dueBySession.number, 9);
  assert.equal(second.dueAt.getTime(), days(3).getTime());
  assert.equal(second.overdue, false);
  assert.equal(second.dueSoon, true);
  // Block 3 has no booking yet: its planned date counts.
  assert.equal(s.installments[2].dueBySession, null);
  assert.equal(s.installments[2].dueAt.getTime(), s.installments[2].dueDate.getTime());
  assert.equal(s.progress.booked, 9);
});

test("a canceled booking doesn't move the due date", () => {
  const row = program({ sessionsTotal: 4, payments: 2, priceCents: EGP(800) });
  row.payments = [pay(400)];
  row.sessions = [booking(1, days(-6)), booking(2, days(-4)), booking(3, days(-3), "canceled"), booking(4, days(2))];
  const s = summarizeProgram(row, NOW);
  // Session 3 of the program is the booking on day +2.
  assert.equal(s.installments[1].dueAt.getTime(), days(2).getTime());
});

test("unpaid past the due date is overdue; waived payments are not owed", () => {
  const row = program();
  // Nothing paid and the program started nine days ago: payment 1 is overdue.
  let s = summarizeProgram(row, NOW);
  assert.equal(s.installments[0].overdue, true);
  assert.equal(s.overdue, true);
  assert.equal(s.money.overdueCents, EGP(1760));

  row.installments[0].waivedAt = START;
  s = summarizeProgram(row, NOW);
  assert.equal(s.installments[0].state, "waived");
  assert.equal(s.overdue, false);
  assert.equal(s.money.dueTotalCents, EGP(3520));
  assert.equal(s.money.waivedCents, EGP(1760));
});

test("sessions done before tracking count toward progress and push bookings along", () => {
  // Joined at session 9: the first block was done before, payment 1 is settled.
  const row = program({ sessionsBefore: 8 });
  row.payments = [pay(1760)];
  row.sessions = [booking(1, days(1))];
  const s = summarizeProgram(row, NOW);
  // The first booking here is the program's session 9: payment 2 is due then.
  assert.equal(s.installments[1].dueBySession.number, 9);
  assert.equal(s.installments[1].dueAt.getTime(), days(1).getTime());
  assert.deepEqual(s.progress, { total: 24, before: 8, done: 8, booked: 9, upcoming: 1 });
});

test("paid in full, overpaid, and no warnings on canceled or paused programs", () => {
  const row = program();
  row.payments = [pay(5280), pay(100)];
  let s = summarizeProgram(row, NOW);
  assert.equal(s.payState, "paid");
  assert.equal(s.money.overpaidCents, EGP(100));
  assert.equal(s.nextDue, null);

  for (const status of ["canceled", "paused", "completed"]) {
    s = summarizeProgram(program({ status }), NOW);
    assert.equal(s.overdue, false, status);
    assert.equal(s.dueSoon, false, status);
  }
});

test("the book totals leave canceled programs out of what is owed", () => {
  const paid = program();
  paid.payments = [pay(5280)];
  const partial = program();
  partial.payments = [pay(1000)];
  const canceled = program({ status: "canceled" });
  canceled.payments = [pay(500)];
  const book = summarizeBook([paid, partial, canceled].map((row) => summarizeProgram(row, NOW)));
  assert.equal(book.counts.all, 3);
  assert.equal(book.counts.paid, 1);
  assert.equal(book.counts.partial, 1);
  assert.equal(book.counts.canceled, 1);
  assert.equal(book.money.collectedCents, EGP(6780));
  assert.equal(book.money.agreedCents, EGP(10560));
  assert.equal(book.money.outstandingCents, EGP(4280));
  // Partial: payment 1 (due at the start) has EGP 760 left and is overdue.
  assert.equal(book.money.overdueCents, EGP(760));
  assert.equal(book.counts.overdue, 1);
});
