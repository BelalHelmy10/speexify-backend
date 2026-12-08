// src/services/sessionsService.js
import { prisma } from "../lib/prisma.js";
import {
  completeSessionWithTeacherEarningOutbox,
  processTeacherEarningSnapshotJob,
} from "./teacherEarningsService.js";
import { logger } from "../lib/logger.js";
import { sendCompletionNotifications } from "./notificationsService.js";

import {
  bookingCreditMinutes,
  formatCreditAmount,
  minutesPerCredit,
  previewPackageCredits,
  remainingCreditMinutes,
  sessionDurationMinutes,
  usedCreditMinutes,
} from "./packageCredits.js";

async function completeSessionAndQueueTeacherPayroll(sessionId) {
  const completion = await completeSessionWithTeacherEarningOutbox(sessionId);
  if (completion.job) {
    try {
      const payroll = await processTeacherEarningSnapshotJob(completion.job.id);
      if (!payroll.ok) {
        logger.warn(
          { jobId: completion.job.id, sessionId },
          "teacher payroll snapshot queued for retry"
        );
      }
    } catch (error) {
      logger.error(
        { err: error, jobId: completion.job.id, sessionId },
        "teacher payroll snapshot processor unavailable"
      );
    }
  }

  try {
    const session = await prisma.session.findUnique({
      where: { id: Number(sessionId) },
      select: {
        id: true,
        title: true,
        type: true,
        startAt: true,
        endAt: true,
        teacherId: true,
        userId: true,
        participants: { select: { userId: true, status: true } },
      },
    });
    if (session) {
      const learnerIds = session.participants?.length
        ? session.participants.filter((participant) => participant.status !== "canceled").map((participant) => participant.userId)
        : session.userId ? [session.userId] : [];
      await sendCompletionNotifications({ session, learnerIds, teacherId: session.teacherId });
    }
  } catch (error) {
    logger.error(
      { err: error, sessionId },
      "lazy completion notifications failed"
    );
  }

  return completion;
}

// Re-used in many places to check time overlaps
export function overlapsFilter(startAt, endAt) {
  const end = endAt ? new Date(endAt) : new Date("2999-12-31");
  return {
    startAt: { lt: end },
    OR: [{ endAt: { gt: new Date(startAt) } }, { endAt: null }],
  };
}

/**
 * Find conflicting sessions for learner / teacher
 * Checks BOTH participant membership AND legacy userId field
 */
export async function findSessionConflictsWithClient(
  db,
  {
    startAt,
    endAt,
    userId,
    teacherId,
    excludeId,
  }
) {
  const whereCommon = {
    status: { not: "canceled" },
    ...(excludeId ? { id: { not: excludeId } } : {}),
    AND: [overlapsFilter(startAt, endAt)],
  };

  const clauses = [];

  // Learner conflict: legacy userId OR participant membership
  if (userId) {
    clauses.push({
      ...whereCommon,
      OR: [
        { userId: Number(userId) },
        { teacherId: Number(userId) },
        { trainingAdminId: Number(userId) },
        {
          participants: {
            some: { userId: Number(userId), status: { not: "canceled" } },
          },
        },
      ],
    });
  }

  // Teacher conflict: teacherId still lives on Session
  if (teacherId) {
    clauses.push({ ...whereCommon, OR: [
      { teacherId: Number(teacherId) },
      { participants: { some: { userId: Number(teacherId), status: { not: "canceled" } } } },
    ] });
  }

  if (!clauses.length) return [];

  return db.session.findMany({
    where: { OR: clauses },
    select: {
      id: true,
      title: true,
      startAt: true,
      endAt: true,
      userId: true,
      teacherId: true,
      status: true,
      type: true,
    },
    orderBy: { startAt: "asc" },
  });
}

export async function findSessionConflicts(args) {
  return findSessionConflictsWithClient(prisma, args);
}

/**
 * Serialize writes that can create overlapping sessions for the same
 * learner/teacher. PostgreSQL advisory locks are transaction-scoped, so the
 * lock is released automatically on commit/rollback and works across API
 * instances without a process-local mutex.
 */
export async function lockSchedulingResources(
  db,
  { learnerIds = [], teacherId = null } = {}
) {
  const keys = [
    ...learnerIds
      .map((id) => Number(id))
      .filter((id) => Number.isInteger(id) && id > 0)
      .map((id) => `user:${id}`),
    ...(teacherId ? [`user:${Number(teacherId)}`] : []),
  ];

  for (const key of [...new Set(keys)].sort()) {
    await db.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))
    `;
  }
}

const creditBalanceFields = {
  id: true,
  minutesPerSession: true,
  partialMinutesUsed: true,
  sessionsTotal: true,
  sessionsUsed: true,
};

function eligibleCreditPackages(userId, db, sessionType, durationMin = 0) {
  return db.userPackage.findMany({
    where: {
      userId: Number(userId),
      status: "active",
      ...(sessionType ? { lessonType: sessionType } : {}),
      ...(durationMin ? { minutesPerSession: { gte: durationMin } } : {}),
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: creditBalanceFields,
  });
}

export async function getRemainingCredits(userId, db = prisma, sessionType = null) {
  const packs = await eligibleCreditPackages(userId, db, sessionType);
  return formatCreditAmount(packs.reduce(
    (sum, pack) => sum + remainingCreditMinutes(pack) / minutesPerCredit(pack), 0
  ));
}

export async function getBookingCreditPreview(userId, db, sessionType, durationMin, count = 1) {
  const packs = await eligibleCreditPackages(userId, db, sessionType, durationMin);
  return previewPackageCredits(packs, sessionType, durationMin, count);
}

async function lockPackageBalance(tx, id) {
  await tx.$queryRaw`SELECT id FROM "UserPackage" WHERE id = ${id} FOR UPDATE`;
  return tx.userPackage.findUnique({
    where: { id },
    select: { ...creditBalanceFields, status: true, expiresAt: true },
  });
}

async function applyCreditMinutes(tx, pack, minutes) {
  const unit = minutesPerCredit(pack);
  const updatedMinutes = usedCreditMinutes(pack) + minutes;
  return tx.userPackage.update({
    where: { id: pack.id },
    data: { sessionsUsed: Math.floor(updatedMinutes / unit), partialMinutesUsed: updatedMinutes % unit },
    select: creditBalanceFields,
  });
}

/** Debit the newest eligible package that can cover the booking. */
export async function consumeOneCreditWithClient(tx, userId, sessionId) {
  const uid = Number(userId);
  sessionId = Number(sessionId);
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0) throw new Error("Session ID required for credit debit");
  const booking = await tx.session.findUnique({
    where: { id: sessionId }, select: { type: true, startAt: true, endAt: true },
  });
  if (!booking) throw new Error("Session not found for credit debit");
  const previous = await tx.creditDebit.findFirst({ where: { sessionId, userId: uid, reversedAt: null } });
  if (previous) {
    const pack = await tx.userPackage.findUnique({ where: { id: previous.userPackageId }, select: creditBalanceFields });
    return {
      ok: true, packId: pack.id, alreadyConsumed: true,
      credits: (previous.minutes ?? minutesPerCredit(pack)) / minutesPerCredit(pack),
      remaining: formatCreditAmount(remainingCreditMinutes(pack) / minutesPerCredit(pack)),
    };
  }

  const durationMin = sessionDurationMinutes(booking.startAt, booking.endAt);
  const candidates = await eligibleCreditPackages(uid, tx, booking.type, durationMin);
  for (const candidate of candidates) {
    const pack = await lockPackageBalance(tx, candidate.id);
    if (!pack || pack.status !== "active" || (pack.expiresAt && pack.expiresAt <= new Date()) ||
        (durationMin && !(pack.minutesPerSession >= durationMin))) continue;
    const minutes = bookingCreditMinutes(pack, booking.type, durationMin);
    if (remainingCreditMinutes(pack) < minutes) continue;
    const updated = await applyCreditMinutes(tx, pack, minutes);
    await tx.creditDebit.create({ data: { sessionId, userId: uid, userPackageId: pack.id, minutes } });
    return {
      ok: true, packId: pack.id, credits: minutes / minutesPerCredit(pack),
      remaining: formatCreditAmount(remainingCreditMinutes(updated) / minutesPerCredit(pack)),
    };
  }
  return { ok: false, reason: "no_credits" };
}

export async function consumeOneCredit(userId, sessionId) {
  return prisma.$transaction(tx => consumeOneCreditWithClient(tx, userId, sessionId));
}

export async function refundOneCreditWithClient(tx, userId, sessionId) {
  if (!Number.isSafeInteger(Number(sessionId)) || Number(sessionId) <= 0) throw new Error("Session ID required for refund");
  const debit = await tx.creditDebit.findFirst({
    where: { userId: Number(userId), sessionId: Number(sessionId), reversedAt: null },
  });
  if (!debit) return { ok: false, reason: "no_recorded_debit" };
  const pack = await lockPackageBalance(tx, debit.userPackageId);
  const claimed = await tx.creditDebit.updateMany({
    where: { id: debit.id, reversedAt: null }, data: { reversedAt: new Date() },
  });
  if (!claimed.count) return { ok: false, reason: "already_refunded" };
  const minutes = debit.minutes ?? minutesPerCredit(pack);
  if (usedCreditMinutes(pack) < minutes) throw new Error("Credit ledger and package balance disagree");
  await applyCreditMinutes(tx, pack, -minutes);
  return { ok: true, packId: pack.id, credits: formatCreditAmount(minutes / minutesPerCredit(pack)) };
}

export async function refundOneCredit(userId, sessionId) {
  return prisma.$transaction(tx => refundOneCreditWithClient(tx, userId, sessionId));
}

/** Reprice an existing paid booking when its duration changes. */
export async function adjustBookingCreditDuration(tx, sessionId, durationMin) {
  const debits = await tx.creditDebit.findMany({
    where: { sessionId, reversedAt: null }, orderBy: { userPackageId: "asc" },
  });
  for (const debit of debits) {
    const pack = await lockPackageBalance(tx, debit.userPackageId);
    const previous = debit.minutes ?? minutesPerCredit(pack);
    const minutes = bookingCreditMinutes(pack, "ONE_ON_ONE", durationMin);
    const change = minutes - previous;
    if (!change) continue;
    const canIncrease = pack.status === "active" && (!pack.expiresAt || pack.expiresAt > new Date()) &&
      remainingCreditMinutes(pack) >= change;
    if (minutes > minutesPerCredit(pack) || (change > 0 && !canIncrease)) return false;
    if (usedCreditMinutes(pack) + change < 0) throw new Error("Credit ledger and package balance disagree");
    await applyCreditMinutes(tx, pack, change);
    await tx.creditDebit.update({ where: { id: debit.id }, data: { minutes } });
  }
  return true;
}

/**
 * Auto-mark ended sessions as completed (lazy finalization) for a learner
 * This is called when a learner views their sessions.
 *
 * UPDATED: Credits are now consumed on BOOKING, not on completion.
 * This function only marks sessions as completed - no credit operations needed.
 */
const COMPLETION_GRACE_MIN = 2;

export async function finalizeExpiredSessionsForUser(userId) {
  const cutoff = new Date(Date.now() - COMPLETION_GRACE_MIN * 60 * 1000);
  const uid = Number(userId);

  const toFinalize = await prisma.session.findMany({
    where: {
      status: "scheduled", // Only finalize scheduled sessions
      OR: [
        { endAt: { lt: cutoff } },
        { AND: [{ endAt: null }, { startAt: { lt: cutoff } }] },
      ],
      AND: [
        {
          OR: [{ userId: uid }, { participants: { some: { userId: uid } } }],
        },
      ],
    },
    select: {
      id: true,
      userId: true,
      type: true,
      participants: { select: { userId: true, status: true } },
    },
    orderBy: { startAt: "asc" },
  });

  const results = [];

  for (const s of toFinalize) {
    try {
      await completeSessionAndQueueTeacherPayroll(s.id);

      // Credits are consumed on booking, not on completion
      // No credit operations needed here
      results.push({ sessionId: s.id, finalized: true });
    } catch (e) {
      logger.error(
        { err: e, sessionId: s.id },
        "[finalize] update failed for session"
      );
      results.push({ sessionId: s.id, finalized: false, error: e.message });
    }
  }

  return results;
}

/**
 * Same idea, but for teacher views
 *
 * UPDATED: Credits are now consumed on BOOKING, not on completion.
 * This function only marks sessions as completed - no credit operations needed.
 */
export async function finalizeExpiredSessionsForTeacher(teacherId) {
  const cutoff = new Date(Date.now() - COMPLETION_GRACE_MIN * 60 * 1000);
  const tid = Number(teacherId);

  const toFinalize = await prisma.session.findMany({
    where: {
      teacherId: tid,
      status: "scheduled", // Only finalize scheduled sessions
      OR: [
        { endAt: { lt: cutoff } },
        { AND: [{ endAt: null }, { startAt: { lt: cutoff } }] },
      ],
    },
    select: {
      id: true,
      userId: true,
      type: true,
      participants: { select: { userId: true, status: true } },
    },
    orderBy: { startAt: "asc" },
  });

  const results = [];

  for (const s of toFinalize) {
    try {
      await completeSessionAndQueueTeacherPayroll(s.id);

      // Credits are consumed on booking, not on completion
      // No credit operations needed here
      results.push({ sessionId: s.id, finalized: true });
    } catch (e) {
      logger.error(
        { err: e, sessionId: s.id },
        "[finalize-teacher] update failed"
      );
      results.push({ sessionId: s.id, finalized: false, error: e.message });
    }
  }

  return results;
}

/**
 * Get all active participants for a session (helper function)
 */
export async function getActiveParticipants(sessionId) {
  const session = await prisma.session.findUnique({
    where: { id: Number(sessionId) },
    select: {
      id: true,
      type: true,
      userId: true,
      participants: {
        where: { status: { not: "canceled" } },
        select: {
          userId: true,
          status: true,
          user: { select: { id: true, name: true, email: true } },
        },
      },
    },
  });

  if (!session) return [];

  if (session.type === "GROUP") {
    return session.participants.map((p) => ({
      userId: p.userId,
      status: p.status,
      ...p.user,
    }));
  }

  // ONE_ON_ONE: return legacy userId or first participant
  if (session.userId) {
    const user = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, name: true, email: true },
    });
    return user ? [{ userId: user.id, status: "booked", ...user }] : [];
  }

  if (session.participants.length) {
    const p = session.participants[0];
    return [{ userId: p.userId, status: p.status, ...p.user }];
  }

  return [];
}
