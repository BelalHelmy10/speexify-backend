// src/routes/sessions/admin/createRoutes.js

import {
  Router,
  prisma,
  requireAuth,
  requireAdmin,
  findSessionConflictsWithClient,
  lockSchedulingResources,
  consumeOneCreditWithClient,
  sendBookingNotifications,
  logger,
  audit,
} from "./shared.js";
import {
  getIdempotencyKeyFromRequest,
  beginIdempotentRequest,
  completeIdempotentRequest,
  abandonIdempotentRequest,
} from "../../../services/idempotencyService.js";
import {
  ADMIN_ALERT_TYPES,
  notifyAdmins,
} from "../../../services/adminAlertsService.js";

import { getBookingCreditPreview } from "../../../services/sessionsService.js";
import { sessionDurationMinutes } from "../../../services/packageCredits.js";

const router = Router();

function httpError(statusCode, body) {
  const err = new Error(body?.message || body?.error || "Request failed");
  err.statusCode = statusCode;
  err.responseBody = body;
  return err;
}

function normalizeSessionType(type) {
  return type === "GROUP" || type === "TRAINING" ? type : "ONE_ON_ONE";
}

function normalizeAllowNoCredit(value) {
  return value === true || value === "true";
}

function parseFinalCapacity(capacity) {
  if (capacity === undefined || capacity === null || capacity === "") return null;
  const parsed = Number(capacity);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw httpError(400, {
      error: "invalid_capacity",
      message: "capacity must be a positive integer",
    });
  }
  return parsed;
}

function uniqueLearnerIds(values) {
  return Array.from(
    new Set(
      values
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value > 0)
    )
  );
}

async function ensureTeacher(teacherId) {
  if (!teacherId) return null;

  const teacher = await prisma.user.findUnique({
    where: { id: Number(teacherId) },
    select: { id: true, role: true, isDisabled: true },
  });

  if (!teacher || teacher.isDisabled) {
    throw httpError(404, {
      error: "Teacher not found or disabled",
      teacherId: Number(teacherId),
    });
  }

  if (teacher.role !== "teacher" && teacher.role !== "admin") {
    throw httpError(400, {
      error: "teacherId must refer to a teacher or admin",
      teacherId: Number(teacherId),
      actualRole: teacher.role,
    });
  }

  return teacher;
}

async function ensureLearners(learnerIds) {
  const learners = await prisma.user.findMany({
    where: { id: { in: learnerIds } },
    select: { id: true, role: true, isDisabled: true },
  });
  const byId = new Map(learners.map((learner) => [learner.id, learner]));

  for (const learnerId of learnerIds) {
    const learner = byId.get(learnerId);
    if (!learner || learner.isDisabled) {
      throw httpError(404, {
        error: "User not found or disabled",
        learnerId,
      });
    }
    if (learner.role !== "learner" && learner.role !== "admin") {
      throw httpError(400, {
        error: "learnerIds must refer to learners",
        learnerId,
      });
    }
  }

  return learners;
}

async function ensureNoConflicts({ db = prisma, startAt, endAt, learnerIds, teacherId }) {
  const learnerChecks = await Promise.all(
    learnerIds.map(async (learnerId) => ({
      learnerId,
      conflicts: await findSessionConflictsWithClient(db, {
        startAt,
        endAt,
        userId: learnerId,
      }),
    }))
  );

  for (const check of learnerChecks) {
    if (check.conflicts.length) {
      throw httpError(409, {
        error: "Time conflict",
        learnerId: check.learnerId,
        conflicts: check.conflicts,
      });
    }
  }

  if (teacherId) {
    const conflicts = await findSessionConflictsWithClient(db, {
      startAt,
      endAt,
      teacherId: Number(teacherId),
    });

    if (conflicts.length) {
      throw httpError(409, {
        error: "Time conflict",
        teacherId: Number(teacherId),
        conflicts,
      });
    }
  }
}

async function ensureCredits({ db = prisma, learnerIds, sessionType, durationMin, allowNoCredit }) {
  if (allowNoCredit) return;

  for (const learnerId of learnerIds) {
    const credit = await getBookingCreditPreview(learnerId, db, sessionType, durationMin);
    if (!credit.hasCredit) {
      throw httpError(422, {
        error: "no_credits",
        message: "Learner has no remaining credits",
        learnerId,
      });
    }
  }
}

async function consumeCreditsInTransaction({ tx, learnerIds, allowNoCredit, sessionId }) {
  const creditResults = [];
  if (allowNoCredit) return creditResults;

  for (const learnerId of learnerIds) {
    const result = await consumeOneCreditWithClient(tx, learnerId, sessionId);
    if (!result.ok) {
      throw httpError(422, {
        error: "no_credits",
        message: "Learner has no remaining credits",
        learnerId,
      });
    }
    creditResults.push({
      learnerId,
      consumed: true,
      packId: result.packId,
      credits: result.credits,
      remaining: result.remaining,
    });
  }

  return creditResults;
}

// POST /api/admin/sessions - Create new session (1:1 or GROUP)
router.post("/admin/sessions", requireAuth, requireAdmin, async (req, res) => {
  let idempotency = null;

  try {
    const {
      type = "ONE_ON_ONE",
      learnerId,
      learnerIds,
      teacherIds,
      teacherId,
      capacity,
      title,
      startAt,
      durationMin,
      endAt,
      joinUrl,
      meetingUrl,
      notes,
      allowNoCredit = false,
      allowNoCreditReason = "",
      creditOverrideReason = "",
    } = req.body;

    if (!startAt) {
      return res.status(400).json({ error: "startAt is required" });
    }

    const start = new Date(startAt);
    if (Number.isNaN(start.getTime())) {
      return res.status(400).json({ error: "Invalid startAt datetime" });
    }

    const finalEndAt = endAt
      ? new Date(endAt)
      : new Date(start.getTime() + Number(durationMin || 60) * 60_000);

    if (
      Number.isNaN(finalEndAt.getTime()) ||
      finalEndAt.getTime() <= start.getTime()
    ) {
      return res.status(400).json({ error: "endAt must be after startAt" });
    }

    const finalType = normalizeSessionType(type);
    const isTraining = finalType === "TRAINING";
    // A trial is a one-on-one with its own rules: no learner credit is used,
    // and the trainer's pay also waits for a level report (services/payHold.js).
    const isTrial = type === "TRIAL";
    const finalTeacherId = teacherId ? Number(teacherId) : null;
    const finalCapacity = parseFinalCapacity(capacity);
    const finalTitle =
      String(title || "").trim() ||
      (finalType === "GROUP" ? "Group Session" : isTraining ? "Training Session" : isTrial ? "Trial Session" : "Lesson");
    const finalJoinUrl = (joinUrl ?? meetingUrl ?? "").trim() || null;
    if (finalJoinUrl) {
      try {
        const parsed = new URL(finalJoinUrl);
        if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Invalid protocol");
      } catch {
        return res.status(400).json({ error: "Meeting URL must be a valid http or https URL" });
      }
    }
    const finalNotes = (notes ?? "").trim() || null;
    const allowCreditOverride = !isTrial && normalizeAllowNoCredit(allowNoCredit);
    const noCreditUsed = isTraining || isTrial || allowCreditOverride;
    const overrideReason = String(
      allowNoCreditReason || creditOverrideReason || ""
    ).trim();

    if (isTraining && finalCapacity !== null) {
      return res.status(400).json({ error: "Training sessions cannot have capacity" });
    }
    const trainingTeacherIds = isTraining ? uniqueLearnerIds([...(Array.isArray(teacherIds) ? teacherIds : []), ...(finalTeacherId ? [finalTeacherId] : [])]) : [];
    const trainingLearnerIds = isTraining ? uniqueLearnerIds([...(Array.isArray(learnerIds) ? learnerIds : []), ...(learnerId ? [learnerId] : [])]) : [];
    const trainingParticipantIds = [...new Set([...trainingTeacherIds, ...trainingLearnerIds])];
    if (isTraining && !trainingParticipantIds.length) {
      return res.status(400).json({ error: "Choose at least one teacher or learner for training" });
    }
    if (isTraining && trainingTeacherIds.some((id) => trainingLearnerIds.includes(id))) {
      return res.status(400).json({ error: "A person cannot be both teacher and learner" });
    }

    const teacher = await ensureTeacher(finalTeacherId);
    if (isTraining && finalTeacherId && teacher?.role !== "teacher") return res.status(400).json({ error: "Training teachers must have the teacher role" });
    if (isTraining) {
      const people = await prisma.user.findMany({ where: { id: { in: trainingParticipantIds } }, select: { id: true, role: true, isDisabled: true } });
      const byId = new Map(people.map((person) => [person.id, person]));
      for (const id of trainingParticipantIds) {
        const person = byId.get(id);
        if (!person || person.isDisabled) return res.status(400).json({ error: `Participant ${id} was not found or is disabled` });
        if (person.role !== (trainingTeacherIds.includes(id) ? "teacher" : "learner")) return res.status(400).json({ error: `Participant ${id} has the wrong role` });
      }
    }

    const finalLearnerIds =
      isTraining
        ? []
        : finalType === "GROUP"
        ? uniqueLearnerIds(Array.isArray(learnerIds) ? learnerIds : [])
        : learnerId
          ? [Number(learnerId)]
          : [];

    if (!isTraining && !finalLearnerIds.length) {
      return res.status(400).json({
        error:
          finalType === "GROUP"
            ? "learnerIds[] is required for GROUP sessions"
            : "learnerId is required",
      });
    }

    if (finalLearnerIds.some((id) => !Number.isInteger(id) || id <= 0)) {
      return res.status(400).json({ error: "Learner IDs must be valid" });
    }

    if (finalTeacherId && finalLearnerIds.includes(finalTeacherId)) {
      return res.status(400).json({
        error:
          finalType === "GROUP"
            ? "Teacher cannot be a participant in the same session"
            : "Teacher cannot be the same as learner",
        teacherId: finalTeacherId,
      });
    }

    if (
      finalType === "GROUP" &&
      finalCapacity !== null &&
      finalLearnerIds.length > finalCapacity
    ) {
      return res.status(400).json({
        error: "capacity_exceeded",
        message: "learnerIds exceed session capacity",
      });
    }

    if (!isTraining) await ensureLearners(finalLearnerIds);
    idempotency = await beginIdempotentRequest({
      actorId: req.user.id,
      scope: "admin.sessions.create",
      key: getIdempotencyKeyFromRequest(req),
      payload: {
        type: finalType,
        learnerIds: finalLearnerIds,
        trainingParticipantIds,
        teacherId: finalTeacherId,
        capacity: finalCapacity,
        title: finalTitle,
        isTrial,
        startAt: start.toISOString(),
        endAt: finalEndAt.toISOString(),
        joinUrl: finalJoinUrl,
        notes: finalNotes,
        allowNoCredit: noCreditUsed,
        allowNoCreditReason: !isTraining && allowCreditOverride ? overrideReason : null,
      },
    });

    if (idempotency.state === "replay") {
      return res.status(idempotency.statusCode).json(idempotency.responseBody);
    }
    if (
      idempotency.state === "conflict" ||
      idempotency.state === "in_progress" ||
      idempotency.state === "error"
    ) {
      return res.status(idempotency.statusCode).json(idempotency.responseBody);
    }

    const { session, creditResults } = await prisma.$transaction(async (tx) => {
      await lockSchedulingResources(tx, {
        learnerIds: isTraining ? [...trainingParticipantIds, req.user.id] : finalLearnerIds,
        teacherId: finalTeacherId,
      });
      await ensureNoConflicts({
        db: tx,
        startAt: start,
        endAt: finalEndAt,
        learnerIds: isTraining ? [...trainingParticipantIds, req.user.id] : finalLearnerIds,
        teacherId: finalTeacherId,
      });
      await ensureCredits({
        db: tx,
        learnerIds: finalLearnerIds,
        sessionType: finalType,
        durationMin: sessionDurationMinutes(start, finalEndAt),
        allowNoCredit: noCreditUsed,
      });

      const createdSession = await tx.session.create({
        data: {
          type: finalType,
          userId: finalType === "ONE_ON_ONE" ? finalLearnerIds[0] : null,
          capacity: finalType === "GROUP" ? finalCapacity : null,
          teacherId: isTraining ? (trainingTeacherIds[0] || null) : finalTeacherId,
          trainingAdminId: isTraining ? req.user.id : null,
          title: finalTitle,
          isTrial,
          startAt: start,
          endAt: finalEndAt,
          joinUrl: finalJoinUrl,
          notes: finalNotes,
        },
      });

      if (finalType === "ONE_ON_ONE") {
        await tx.sessionParticipant.create({
          data: {
            sessionId: createdSession.id,
            userId: finalLearnerIds[0],
          },
        });
      } else if (finalType === "GROUP" || isTraining) {
        await tx.sessionParticipant.createMany({
          data: (isTraining ? trainingParticipantIds : finalLearnerIds).map((id) => ({
            sessionId: createdSession.id,
            userId: id,
          })),
          skipDuplicates: true,
        });
      }

      const consumedCredits = await consumeCreditsInTransaction({
        tx,
        learnerIds: finalLearnerIds,
        sessionId: createdSession.id,
        allowNoCredit: noCreditUsed,
      });

      return { session: createdSession, creditResults: consumedCredits };
    });

    await audit(req.user.id, "session_create", "Session", session.id, {
      type: finalType,
      isTrial,
      learnerIds: finalLearnerIds,
      learnerId: finalType === "ONE_ON_ONE" ? finalLearnerIds[0] : undefined,
      teacherId: finalTeacherId,
      trainingParticipantIds,
      capacity: finalCapacity,
      creditResults,
      creditConsumed: creditResults.some((result) => result.consumed),
      creditOverrideAllowed: !isTraining && allowCreditOverride,
      creditOverrideReason: !isTraining && allowCreditOverride ? overrideReason : null,
    });

    if (!isTraining && allowCreditOverride) {
      await notifyAdmins({
        type: ADMIN_ALERT_TYPES.CREDIT_ATTENTION,
        title: "Session created without available credits",
        body: `Session #${session.id} was scheduled without using learner credits.${overrideReason ? ` Note: ${overrideReason}` : ""}`,
        severity: "warning",
        adminPath: `/admin?section=sessions&sessionId=${session.id}`,
        data: { sessionId: session.id, learnerIds: finalLearnerIds, reason: overrideReason, actorId: req.user.id },
        dedupeKey: `credit-override:${session.id}`,
        dedupeWindowMs: null,
        excludeAdminIds: [req.user.id],
      });
    }

    const depletedLearnerIds = creditResults
      .filter((result) => result.consumed && result.remaining === 0)
      .map((result) => result.learnerId);
    if (depletedLearnerIds.length) {
      await notifyAdmins({
        type: ADMIN_ALERT_TYPES.CREDIT_ATTENTION,
        title: "Learner credits reached zero",
        body: `${depletedLearnerIds.length} learner account(s) used their final credit while booking session #${session.id}.`,
        severity: "warning",
        adminPath: `/admin?section=sessions&sessionId=${session.id}`,
        data: { sessionId: session.id, learnerIds: depletedLearnerIds },
        dedupeKey: `credits-zero:${session.id}:${depletedLearnerIds.sort((a, b) => a - b).join("-")}`,
        dedupeWindowMs: null,
      });
    }

    try {
      await sendBookingNotifications({
        session,
        learnerIds: isTraining ? trainingParticipantIds : finalLearnerIds,
        teacherId: isTraining ? (trainingTeacherIds[0] || null) : finalTeacherId,
        bookedBy: req.user.id,
      });
    } catch (e) {
      logger.error(
        { err: e, learnerIds: finalLearnerIds, sessionId: session.id },
        "booking notifications failed"
      );
    }

    const responseBody = { ok: true, session };
    if (idempotency?.state === "started") {
      await completeIdempotentRequest(idempotency.recordId, {
        statusCode: 201,
        responseBody,
        resourceId: session.id,
      });
    }

    return res.status(201).json(responseBody);
  } catch (e) {
    if (idempotency?.state === "started") {
      await abandonIdempotentRequest(idempotency.recordId);
    }
    if (e?.statusCode && e?.responseBody) {
      return res.status(e.statusCode).json(e.responseBody);
    }
    logger.error({ err: e }, "admin.createSession error");
    return res.status(500).json({ error: "Failed to create session" });
  }
});

export default router;
