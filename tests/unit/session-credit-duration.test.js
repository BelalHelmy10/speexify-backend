import assert from "node:assert/strict";
import test from "node:test";
import {
  adjustBookingCreditDuration,
  consumeOneCreditWithClient,
  refundOneCreditWithClient,
} from "../../src/services/sessionsService.js";
import {
  previewPackageCredits,
  serializePackageCredits,
} from "../../src/services/packageCredits.js";

function creditFixture({ minuteLengths = [30], type = "ONE_ON_ONE", minutesPerSession = 60, total = 1 } = {}) {
  const pack = {
    id: 1, minutesPerSession, sessionsTotal: total, status: "active",
    sessionsUsed: 0, partialMinutesUsed: 0,
  };
  const debits = [];
  const now = new Date("2027-01-01T10:00:00Z");
  const sessionRows = minuteLengths.map(minutes => ({
    type, startAt: now, endAt: new Date(now.getTime() + minutes * 60000),
  }));
  const matches = (data, expected) => Object.entries(expected).every(([key, value]) => data[key] === value);
  const tx = {
    $queryRaw: async () => [],
    session: { findUnique: async ({ where }) => sessionRows[where.id - 1] },
    userPackage: {
      findMany: async ({ where }) => where.minutesPerSession?.gte > pack.minutesPerSession ? [] : [{ ...pack }],
      findUnique: async () => ({ ...pack }),
      update: async ({ data }) => ({ ...Object.assign(pack, data) }),
    },
    creditDebit: {
      findFirst: async ({ where }) => debits.find(debit => matches(debit, where)),
      findMany: async ({ where }) => debits.filter(debit => matches(debit, where)),
      create: async ({ data }) => debits.push({ id: debits.length + 1, reversedAt: null, ...data }),
      update: async ({ where, data }) => Object.assign(debits.find(debit => matches(debit, where)), data),
      updateMany: async ({ where, data }) => {
        const debit = debits.find(entry => matches(entry, where));
        if (debit) Object.assign(debit, data);
        return { count: Number(Boolean(debit)) };
      },
    },
  };
  return { tx, pack, debits, balance: () => serializePackageCredits(pack) };
}

test("six half-hour 1:1 bookings debit three credits, and a cancellation returns half a credit once", async () => {
  const { tx, debits, balance } = creditFixture({ minuteLengths: Array(6).fill(30), total: 12 });
  for (let id = 1; id <= 6; id += 1) {
    const debit = await consumeOneCreditWithClient(tx, 10, id);
    assert.equal(debit.credits, 0.5);
  }
  assert.equal((await consumeOneCreditWithClient(tx, 10, 1)).alreadyConsumed, true);
  assert.equal(debits.length, 6);
  assert.equal(balance().remaining, 9);
  assert.equal((await refundOneCreditWithClient(tx, 10, 1)).credits, 0.5);
  assert.equal((await refundOneCreditWithClient(tx, 10, 1)).ok, false);
  assert.equal(balance().remaining, 9.5);
});

test("minutes stay exact across thirds of a credit, and partial balances cannot overdraw", async () => {
  const { tx, balance } = creditFixture({ minuteLengths: [20, 20, 20, 20] });
  for (let id = 1; id <= 3; id += 1) assert.equal((await consumeOneCreditWithClient(tx, 10, id)).ok, true);
  assert.equal(balance().remaining, 0);
  assert.equal((await consumeOneCreditWithClient(tx, 10, 4)).ok, false);
  await refundOneCreditWithClient(tx, 10, 2);
  assert.equal(balance().remaining, 0.3333);
  assert.equal((await consumeOneCreditWithClient(tx, 10, 4)).ok, true);
  assert.equal(balance().remaining, 0);
});

test("group bookings and full-length 30-minute package bookings use one credit", async () => {
  const group = creditFixture({ type: "GROUP", minutesPerSession: 90 });
  assert.equal((await consumeOneCreditWithClient(group.tx, 10, 1)).credits, 1);
  const short = creditFixture({ minutesPerSession: 30 });
  assert.equal((await consumeOneCreditWithClient(short.tx, 10, 1)).credits, 1);
});

test("duration changes reprice the existing debit, and a legacy debit still refunds its original whole credit", async () => {
  const { tx, pack, debits, balance } = creditFixture({ minuteLengths: [30, 30], total: 2 });
  await consumeOneCreditWithClient(tx, 10, 1);
  await consumeOneCreditWithClient(tx, 10, 2);
  assert.equal(await adjustBookingCreditDuration(tx, 1, 45), true);
  assert.equal(await adjustBookingCreditDuration(tx, 1, 90), false);
  assert.equal(balance().remaining, 0.75);
  assert.equal((await refundOneCreditWithClient(tx, 10, 1)).credits, 0.75);
  assert.equal(balance().remaining, 1.5);

  debits[1].minutes = null;
  pack.sessionsUsed = 1;
  pack.partialMinutesUsed = 0;
  assert.equal((await refundOneCreditWithClient(tx, 10, 2)).credits, 1);
  assert.equal(balance().remaining, 2);
});

test("booking preview uses package-specific credit sizes and does not pool fragments", () => {
  const short = { sessionsTotal: 1, sessionsUsed: 0, minutesPerSession: 30, partialMinutesUsed: 0 };
  const hour = { sessionsTotal: 1, sessionsUsed: 0, minutesPerSession: 60, partialMinutesUsed: 0 };
  assert.deepEqual(previewPackageCredits([short, hour], "ONE_ON_ONE", 30, 3), {
    remaining: 2, bookableSessions: 3, hasCredit: true, requiredCredits: 2, afterBooking: 0,
  });
  const fragment = { ...hour, partialMinutesUsed: 40 };
  assert.equal(previewPackageCredits([fragment, fragment], "ONE_ON_ONE", 30).hasCredit, false);
});
