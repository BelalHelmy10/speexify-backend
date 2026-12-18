import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateTeacherEarning,
  durationMinutes,
  assertPayableSessionDurations,
  completeSessionWithTeacherEarningOutbox,
  ensureTeacherEarningForSession,
  getTeacherEarningsReconciliation,
  isTeacherEarningsUnavailable,
  processTeacherEarningSnapshotJob,
  syncTeacherEarnings,
  TEACHER_EARNINGS_CURRENCY,
  TEACHER_EARNING_SNAPSHOT_JOB_STATUS,
  validatePayoutEntries,
  getTeacherEarningsSummary,
  getLocalMonthKey,
  syncNoShowPay,
  fullEarningAmount,
} from "../../src/services/teacherEarningsService.js";

test("completed training is unpaid through completion and historical sync", async () => {
  let status = "scheduled";
  let snapshotWrites = 0;
  let earningWrites = 0;
  const db = {
    $transaction: async (work) => work(db),
    session: {
      updateMany: async ({ data }) => { status = data.status; return { count: 1 }; },
      findUnique: async () => ({ id: 91, type: "TRAINING", teacherId: 7, status }),
      findMany: async ({ where }) => {
        assert.deepEqual(where.type, { not: "TRAINING" });
        return [];
      },
    },
    teacherEarningSnapshotJob: { upsert: async () => { snapshotWrites += 1; } },
    teacherEarning: { create: async () => { earningWrites += 1; } },
  };

  const completed = await completeSessionWithTeacherEarningOutbox(91, db);
  assert.equal(completed.session.status, "completed");
  assert.equal(completed.job, null);
  assert.equal(await ensureTeacherEarningForSession(91, db), null);
  await syncTeacherEarnings(7, db, { allowHistoricalBackfill: true });
  assert.equal(snapshotWrites, 0);
  assert.equal(earningWrites, 0);
});

test("teacher earnings use EGP piastres and hourly duration", () => {
  const result = calculateTeacherEarning({ rateHourlyEgpPiastres: 12000, minutes: 45 });
  assert.equal(TEACHER_EARNINGS_CURRENCY, "EGP");
  assert.deepEqual(result, { amountMinor: 9000, rateType: "hourly", rateMinor: 12000 });
});

test("invalid or missing timestamps never default to a 60-minute duration", () => {
  assert.equal(durationMinutes(undefined, new Date("2026-09-20T12:00:00.000Z")), null);
  assert.equal(durationMinutes(new Date("2026-09-20T11:00:00.000Z"), null), null);
  assert.equal(durationMinutes("not-a-date", "2026-09-20T12:00:00.000Z"), null);
  assert.equal(
    durationMinutes("2026-09-20T12:00:00.000Z", "2026-09-20T11:00:00.000Z"),
    null
  );
  assert.equal(
    durationMinutes("2026-09-20T11:00:00.000Z", "2026-09-20T12:00:00.000Z"),
    60
  );
});

test("invalid earning minutes cannot be converted into a payable amount", () => {
  assert.throws(
    () => calculateTeacherEarning({ rateHourlyEgpPiastres: 12000 }),
    (error) => error.code === "INVALID_SESSION_DURATION"
  );
  assert.throws(
    () => calculateTeacherEarning({ rateHourlyEgpPiastres: 12000, minutes: 0 }),
    (error) => error.code === "INVALID_SESSION_DURATION"
  );
});

test("payout validation rejects earnings whose source session has invalid timestamps", () => {
  assert.doesNotThrow(() =>
    assertPayableSessionDurations([
      {
        sessionId: 1,
        session: {
          startAt: new Date("2026-09-20T11:00:00.000Z"),
          endAt: new Date("2026-09-20T12:00:00.000Z"),
        },
      },
    ])
  );
  assert.throws(
    () =>
      assertPayableSessionDurations([
        {
          sessionId: 2,
          session: {
            startAt: new Date("2026-09-20T11:00:00.000Z"),
            endAt: null,
          },
        },
      ]),
    (error) => error.code === "INVALID_SESSION_DURATION"
  );
});

test("earnings trend buckets use the teacher timezone at UTC month boundaries", () => {
  const instant = new Date("2026-08-31T22:30:00.000Z");
  assert.equal(getLocalMonthKey(instant, "UTC"), "2026-08");
  assert.equal(getLocalMonthKey(instant, "Africa/Cairo"), "2026-09");
});

test("per-session rates stay fixed regardless of duration", () => {
  const result = calculateTeacherEarning({ ratePerSessionEgpPiastres: 8500, minutes: 90 });
  assert.deepEqual(result, { amountMinor: 8500, rateType: "per_session", rateMinor: 8500 });
});

test("missing rates create a visible zero-value configuration entry", () => {
  const result = calculateTeacherEarning({ minutes: 60 });
  assert.deepEqual(result, { amountMinor: 0, rateType: "none", rateMinor: null });
});

test("legacy ambiguous rate fields are ignored by the EGP ledger", () => {
  const result = calculateTeacherEarning({ rateHourlyCents: 1000, minutes: 60 });
  assert.deepEqual(result, { amountMinor: 0, rateType: "none", rateMinor: null });
});

test("payout validation returns the exact EGP total for valid pending entries", () => {
  assert.equal(
    validatePayoutEntries([1, 2], [{ id: 1, amountMinor: 9000 }, { id: 2, amountMinor: 8500 }]),
    17500
  );
});

test("payout validation rejects missing, duplicate, and unconfigured entries", () => {
  assert.throws(
    () => validatePayoutEntries([1, 2], [{ id: 1, amountMinor: 9000 }]),
    (error) => error.code === "INVALID_EARNINGS"
  );
  assert.throws(
    () => validatePayoutEntries([1, 1], [{ id: 1, amountMinor: 9000 }]),
    (error) => error.code === "INVALID_EARNINGS"
  );
  assert.throws(
    () => validatePayoutEntries([1], [{ id: 1, amountMinor: 0 }]),
    (error) => error.code === "RATE_NOT_CONFIGURED"
  );
});

test("migration-unavailable errors are distinguishable from ordinary failures", () => {
  assert.equal(isTeacherEarningsUnavailable({ code: "P2021" }), true);
  assert.equal(isTeacherEarningsUnavailable(new Error('The table "TeacherEarning" does not exist')), true);
  assert.equal(isTeacherEarningsUnavailable(new Error("network timeout")), false);
});

test("completion snapshots the effective historical rate and payout keeps that amount after a rate change", async () => {
  const completionAt = new Date("2026-09-20T12:00:00.000Z");
  const historicalRate = {
    id: 41,
    effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
    rateHourlyEgpPiastres: 12000,
    ratePerSessionEgpPiastres: null,
  };
  let currentRate = 12000;
  let earning = null;
  const db = {
    session: {
      findUnique: async () => ({
        id: 7,
        teacherId: 3,
        status: "completed",
        startAt: new Date("2026-09-20T11:00:00.000Z"),
        endAt: completionAt,
        completedAt: completionAt,
        updatedAt: completionAt,
        teacher: {
          rateHourlyEgpPiastres: currentRate,
          ratePerSessionEgpPiastres: null,
        },
      }),
      findMany: async () => [{ id: 7 }],
    },
    teacherRateHistory: {
      findFirst: async () => historicalRate,
    },
    teacherEarning: {
      findUnique: async () => earning,
      create: async ({ data }) => {
        earning = { id: 99, ...data };
        return earning;
      },
    },
  };

  const created = await ensureTeacherEarningForSession(7, db);
  assert.equal(created.amountMinor, 12000);
  assert.equal(created.rateMinor, 12000);
  assert.equal(created.rateSnapshotSource, "history");
  assert.equal(created.rateSnapshotAt.toISOString(), completionAt.toISOString());
  assert.equal(created.rateEffectiveFrom.toISOString(), historicalRate.effectiveFrom.toISOString());

  currentRate = 24000;
  await syncTeacherEarnings(3, db);

  assert.equal(earning.amountMinor, 12000);
  assert.equal(
    validatePayoutEntries([earning.id], [earning]),
    12000,
    "payouts must use the immutable completion snapshot"
  );
});

test("normal synchronization does not create missing historical earnings", async () => {
  let createCalled = false;
  let createdData = null;
  const db = {
    session: {
      findMany: async () => [{ id: 8 }],
      findUnique: async () => ({
        id: 8,
        teacherId: 4,
        status: "completed",
        startAt: new Date("2026-09-20T11:00:00.000Z"),
        endAt: new Date("2026-09-20T12:00:00.000Z"),
        completedAt: new Date("2026-09-20T12:00:00.000Z"),
        updatedAt: new Date("2026-09-20T12:00:00.000Z"),
        teacher: { rateHourlyEgpPiastres: 24000, ratePerSessionEgpPiastres: null },
      }),
    },
    teacherRateHistory: {
      findFirst: async () => ({
        id: 52,
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        rateHourlyEgpPiastres: 12000,
        ratePerSessionEgpPiastres: null,
      }),
    },
    teacherEarning: {
      findUnique: async () => null,
      create: async ({ data }) => {
        createCalled = true;
        createdData = data;
        return { id: 100, ...data };
      },
    },
  };

  await syncTeacherEarnings(4, db);
  assert.equal(createCalled, false);

  await syncTeacherEarnings(4, db, { allowHistoricalBackfill: true });
  assert.equal(createCalled, true);
  assert.equal(createdData.rateMinor, 12000);
});

test("invalid session duration does not create an earning", async () => {
  let createCalled = false;
  const db = {
    session: {
      findUnique: async () => ({
        id: 14,
        teacherId: 4,
        status: "completed",
        startAt: new Date("2026-09-20T11:00:00.000Z"),
        endAt: null,
      }),
    },
    teacherEarning: {
      findUnique: async () => {
        throw new Error("existing earning lookup should follow duration validation");
      },
      create: async () => {
        createCalled = true;
        return null;
      },
    },
  };

  await assert.rejects(
    () => ensureTeacherEarningForSession(14, db),
    (error) => error.code === "INVALID_SESSION_DURATION"
  );
  assert.equal(createCalled, false);
});

test("invalid session duration leaves the snapshot job failed for review", async () => {
  const updates = [];
  const db = {
    teacherEarningSnapshotJob: {
      updateMany: async (args) => {
        updates.push(args);
        return { count: 1 };
      },
      findUnique: async () => ({
        id: 79,
        sessionId: 15,
        teacherId: 8,
        attempts: 0,
      }),
    },
    session: {
      findUnique: async () => ({
        id: 15,
        teacherId: 8,
        status: "completed",
        startAt: new Date("not-a-date"),
        endAt: new Date("2026-09-20T12:00:00.000Z"),
      }),
    },
  };

  const result = await processTeacherEarningSnapshotJob(79, db, {
    workerId: "test-worker-invalid-duration",
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, "INVALID_SESSION_DURATION");
  assert.equal(updates[1].data.status, TEACHER_EARNING_SNAPSHOT_JOB_STATUS.FAILED);
  assert.match(updates[1].data.lastError, /payroll requires review/);
});

test("earnings summary is read-only by default and bounds trend history to six months", async () => {
  let completedSessionScan = false;
  const trendQueries = [];
  const db = {
    session: { findMany: async () => { completedSessionScan = true; return []; } },
    teacherEarning: {
      aggregate: async () => ({ _sum: { amountMinor: 0 }, _count: { _all: 0 } }),
      // The pay-hold lookup (unreleased pending earnings) isn't a trend query.
      findMany: async ({ where }) => { if (!("holdReleasedAt" in where)) trendQueries.push(where); return []; },
    },
    teacherEarningAdjustment: {
      aggregate: async () => ({ _sum: { amountMinor: 0 }, _count: { _all: 0 } }),
      findMany: async ({ where }) => { trendQueries.push(where); return []; },
    },
    teacherPayout: { findMany: async () => [] },
  };

  const summary = await getTeacherEarningsSummary(4, db);

  assert.equal(completedSessionScan, false);
  assert.equal(summary.monthlyTrend.length, 6);
  assert.equal(summary.heldMinor, 0);
  assert.equal(summary.heldCount, 0);
  assert.equal(trendQueries.length, 2);
  assert.ok(trendQueries[0].OR, "session earnings should use a bounded trend window");
  assert.ok(trendQueries[1].createdAt.gte, "adjustments should use a bounded trend window");
});

test("session completion and payroll outbox insertion are atomic", async () => {
  const calls = [];
  const tx = {
    session: {
      updateMany: async ({ data }) => {
        calls.push({ type: "session.update", data });
        return { count: 1 };
      },
      findUnique: async () => ({ id: 12, teacherId: 8, status: "completed", completedAt: new Date() }),
    },
    teacherEarningSnapshotJob: {
      upsert: async ({ create }) => {
        calls.push({ type: "job.upsert", create });
        return { id: 77, ...create };
      },
    },
  };
  const db = { $transaction: async (callback) => callback(tx) };

  const result = await completeSessionWithTeacherEarningOutbox(12, db);

  assert.equal(result.job.status, TEACHER_EARNING_SNAPSHOT_JOB_STATUS.PENDING);
  assert.equal(result.job.sessionId, 12);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].type, "session.update");
  assert.equal(calls[1].type, "job.upsert");
});

test("failed snapshot delivery is persisted for a durable retry and alert", async () => {
  const updateCalls = [];
  const job = {
    id: 78,
    sessionId: 13,
    teacherId: 8,
    attempts: 0,
  };
  const db = {
    teacherEarningSnapshotJob: {
      updateMany: async (args) => {
        updateCalls.push(args);
        return { count: 1 };
      },
      findUnique: async () => job,
    },
    session: {
      findUnique: async () => ({
        id: 13,
        teacherId: 8,
        status: "completed",
        startAt: new Date("2026-09-20T11:00:00.000Z"),
        endAt: new Date("2026-09-20T12:00:00.000Z"),
        completedAt: new Date("2026-09-20T12:00:00.000Z"),
        updatedAt: new Date("2026-09-20T12:00:00.000Z"),
        teacher: { rateHourlyEgpPiastres: 12000, ratePerSessionEgpPiastres: null },
      }),
    },
    teacherEarning: {
      findUnique: async () => null,
      create: async () => {
        throw new Error("database temporarily unavailable");
      },
    },
    teacherRateHistory: {
      findFirst: async () => null,
    },
  };

  const result = await processTeacherEarningSnapshotJob(78, db, { workerId: "test-worker" });

  assert.equal(result.ok, false);
  assert.equal(result.claimed, true);
  assert.equal(result.attempts, 1);
  assert.equal(updateCalls[0].data.status, TEACHER_EARNING_SNAPSHOT_JOB_STATUS.PROCESSING);
  assert.equal(updateCalls[1].data.status, TEACHER_EARNING_SNAPSHOT_JOB_STATUS.FAILED);
  assert.equal(updateCalls[1].data.attempts, 1);
  assert.match(updateCalls[1].data.lastError, /database temporarily unavailable/);
});

test("payroll reconciliation reports completed sessions, earning rows, and job backlog", async () => {
  const db = {
    session: { count: async () => 10 },
    teacherEarning: { count: async () => 8 },
    teacherEarningSnapshotJob: {
      count: async ({ where }) => {
        if (where.status === "PENDING") return 1;
        if (where.status === "FAILED") return 1;
        return 0;
      },
    },
  };

  const result = await getTeacherEarningsReconciliation(db);

  assert.deepEqual(
    {
      completedSessions: result.completedSessions,
      earningRows: result.earningRows,
      missingEarnings: result.missingEarnings,
      coveragePct: result.coveragePct,
      pendingSnapshotJobs: result.pendingSnapshotJobs,
      failedSnapshotJobs: result.failedSnapshotJobs,
    },
    {
      completedSessions: 10,
      earningRows: 8,
      missingEarnings: 2,
      coveragePct: 80,
      pendingSnapshotJobs: 1,
      failedSnapshotJobs: 1,
    }
  );
});

function earningDb({ participants, earning: initial = null, isTrial = true }) {
  const completedAt = new Date("2026-12-10T12:00:00.000Z");
  const state = { participants, earning: initial };
  const db = {
    state,
    session: {
      findUnique: async ({ select }) => ({
        id: 70,
        teacherId: 3,
        status: "completed",
        type: "ONE_ON_ONE",
        isTrial,
        userId: 1,
        participants: state.participants,
        startAt: new Date("2026-12-10T11:00:00.000Z"),
        endAt: completedAt,
        completedAt,
        updatedAt: completedAt,
        teacher: { rateHourlyEgpPiastres: 12000, ratePerSessionEgpPiastres: null },
        ...(select?.teacherEarning ? { teacherEarning: state.earning } : {}),
      }),
    },
    teacherRateHistory: { findFirst: async () => null },
    teacherEarning: {
      findUnique: async () => state.earning,
      create: async ({ data }) => (state.earning = { id: 5, ...data }),
      updateMany: async ({ where, data }) => {
        if (state.earning?.id !== where.id || state.earning.status !== where.status) return { count: 0 };
        Object.assign(state.earning, data);
        return { count: 1 };
      },
    },
  };
  return db;
}

test("a trial completed after the learner was marked absent is paid half", async () => {
  const db = earningDb({ participants: [{ userId: 1, status: "no_show" }] });
  const created = await ensureTeacherEarningForSession(70, db);
  assert.equal(created.amountMinor, 6000);
  assert.equal(fullEarningAmount(created), 12000);
});

test("marking a trial absent after completion halves its unpaid pay; undoing puts it back", async () => {
  const db = earningDb({ participants: [{ userId: 1, status: "attended" }] });
  await ensureTeacherEarningForSession(70, db);
  assert.equal(db.state.earning.amountMinor, 12000);

  db.state.participants = [{ userId: 1, status: "no_show" }];
  const halved = await syncNoShowPay(70, db);
  assert.deepEqual(
    { noShow: halved.noShow, changed: halved.changed, amountMinor: db.state.earning.amountMinor },
    { noShow: true, changed: true, amountMinor: 6000 }
  );
  // Marking it again changes nothing.
  assert.equal((await syncNoShowPay(70, db)).changed, false);

  db.state.participants = [{ userId: 1, status: "attended" }];
  await syncNoShowPay(70, db);
  assert.equal(db.state.earning.amountMinor, 12000);
});

test("a regular session nobody came to is paid half too; marking the learner present puts it back", async () => {
  const db = earningDb({ isTrial: false, participants: [{ userId: 1, status: "no_show" }] });
  const created = await ensureTeacherEarningForSession(70, db);
  assert.equal(created.amountMinor, 6000);
  assert.equal(fullEarningAmount(created), 12000);

  db.state.participants = [{ userId: 1, status: "attended" }];
  const restored = await syncNoShowPay(70, db);
  assert.deepEqual(
    { noShow: restored.noShow, changed: restored.changed, amountMinor: db.state.earning.amountMinor },
    { noShow: false, changed: true, amountMinor: 12000 }
  );
});

test("a paid trial earning is never changed by a late absence", async () => {
  const db = earningDb({
    participants: [{ userId: 1, status: "no_show" }],
    earning: { id: 5, status: "PAID", amountMinor: 12000, rateType: "hourly", rateMinor: 12000, durationMinutes: 60 },
  });
  const result = await syncNoShowPay(70, db);
  assert.equal(result.paid, true);
  assert.equal(result.changed, false);
  assert.equal(db.state.earning.amountMinor, 12000);
});
