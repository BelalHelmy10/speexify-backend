import { cancelBooking } from "../../../services/cancelBooking.js";
import { followTrialSessionQuietly } from "../../../services/trialBookings.js";
// src/routes/sessions/admin/updateRoutes.js

import {
  Router,
  prisma,
  requireAuth,
  requireAdmin,
  findSessionConflicts,
  logger,
  audit,
} from "./shared.js";
import { isTerminalSessionStatus } from "../../../services/sessionLifecycleService.js";
import {
  sendSessionUpdatedNotifications,
  sendCancellationNotifications,
  sendTeacherAssignmentNotifications,
} from "../../../services/notificationsService.js";

import { bookingTransaction, lockSession } from "../../../services/bookingTransaction.js";
import { adjustBookingCreditDuration } from "../../../services/sessionsService.js";
import { sessionDurationMinutes } from "../../../services/packageCredits.js";

const router = Router();

// PATCH /api/admin/sessions/:id - Update session
router.patch("/admin/sessions/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await prisma.session.findUnique({
      where: { id },
      select: {
        id: true,
        type: true,
        status: true,
        startAt: true,
        endAt: true,
        userId: true,
        teacherId: true,
        trainingAdminId: true,
        title: true,
        joinUrl: true,
        participants: { select: { userId: true, status: true } },
      },
    });

    if (!existing) return res.status(404).json({ error: "Not found" });
    if (existing.type === "TRAINING" && (req.body.userId !== undefined || req.body.capacity !== undefined)) {
      return res.status(400).json({ error: "Training participants are managed separately and capacity is unavailable" });
    }

    const patch = {};
    const allowed = [
      "title",
      "joinUrl",
      "status",
      "startAt",
      "endAt",
      "userId",
      "teacherId",
      "capacity",
      "notes",
    ];
    for (const k of allowed) {
      if (req.body[k] !== undefined) patch[k] = req.body[k];
    }

    if (patch.joinUrl === undefined && req.body.meetingUrl !== undefined) {
      patch.joinUrl = req.body.meetingUrl;
    }

    if (patch.joinUrl !== undefined) {
      patch.joinUrl = String(patch.joinUrl || "").trim() || null;
    }
    if (patch.notes !== undefined) {
      patch.notes = String(patch.notes || "").trim() || null;
    }

    const changesSchedule = ["startAt", "endAt"].some(
      (field) => patch[field] !== undefined
    );
    const changesStatus =
      patch.status !== undefined && patch.status !== existing.status;
    // Admins can still cancel a completed session; nothing else changes once it's over.
    const cancelsCompleted = existing.status === "completed" && patch.status === "canceled";
    if (isTerminalSessionStatus(existing.status) && (changesSchedule || (changesStatus && !cancelsCompleted))) {
      return res.status(409).json({
        code: "SESSION_TERMINAL",
        error: "Terminal sessions cannot be rescheduled or change status",
      });
    }

    const start = patch.startAt ? new Date(patch.startAt) : existing.startAt;
    const end = patch.endAt ? new Date(patch.endAt) : existing.endAt;
    const teacherId =
      patch.teacherId !== undefined ? Number(patch.teacherId) : existing.teacherId;

    if (patch.startAt || patch.endAt || patch.teacherId) {
      if (existing.type === "GROUP" || existing.type === "TRAINING") {
        const activeParticipants = (existing.participants || [])
          .filter((p) => p.status !== "canceled")
          .map((p) => p.userId);

        for (const participantId of activeParticipants) {
          const conflicts = await findSessionConflicts({
            startAt: start,
            endAt: end,
            userId: participantId,
            teacherId,
            excludeId: id,
          });
          if (conflicts.length) {
            return res.status(409).json({
              error: "Time conflict",
              conflictingUserId: participantId,
              conflicts,
            });
          }
        }
        if (existing.type === "TRAINING" && existing.trainingAdminId) {
          const conflicts = await findSessionConflicts({ startAt: start, endAt: end, userId: existing.trainingAdminId, excludeId: id });
          if (conflicts.length) return res.status(409).json({ error: "Admin trainer has a time conflict", conflicts });
        }
      } else {
        const userId = patch.userId !== undefined ? Number(patch.userId) : existing.userId;

        const conflicts = await findSessionConflicts({
          startAt: start,
          endAt: end,
          userId,
          teacherId,
          excludeId: id,
        });
        if (conflicts.length) {
          return res.status(409).json({ error: "Time conflict", conflicts });
        }
      }
    }

    if (patch.userId !== undefined) patch.userId = Number(patch.userId) || null;
    if (patch.teacherId !== undefined) patch.teacherId = Number(patch.teacherId) || null;
    if (existing.type === "TRAINING" && patch.teacherId !== undefined) {
      const teacher = await prisma.user.findUnique({ where: { id: patch.teacherId || 0 }, select: { role: true, isDisabled: true } });
      if (!teacher || teacher.role !== "teacher" || teacher.isDisabled) {
        return res.status(400).json({ error: "Training must be assigned to an active teacher" });
      }
    }
    if (patch.capacity !== undefined) patch.capacity = Number(patch.capacity) || null;
    if (patch.startAt !== undefined) patch.startAt = new Date(patch.startAt);
    if (patch.endAt !== undefined) patch.endAt = patch.endAt ? new Date(patch.endAt) : null;

    const prevStatus = existing.status;
    if (changesSchedule) {
      const newStart = patch.startAt ?? existing.startAt;
      const newEnd = patch.endAt === undefined ? existing.endAt : patch.endAt;
      if (!Number.isFinite(newStart.getTime()) || (newEnd && (
        !Number.isFinite(newEnd.getTime()) || newEnd <= newStart
      ))) {
        return res.status(400).json({ error: "Enter a valid start and end time." });
      }
    }
    const nextStatus = patch.status ?? existing.status;

    let shouldRefund = false;

    if (prevStatus !== "canceled" && nextStatus === "canceled") {
      shouldRefund = true;
    }

    const cancellation = shouldRefund ? await cancelBooking(id, { force: true }) : null;
    // A one-on-one has one learner. Changing it moves the learner's
    // participant row too, so the old learner doesn't stay on the session
    // (they'd still be counted for homework, absences and level reports).
    const swapsLearner =
      existing.type === "ONE_ON_ONE" && patch.userId !== undefined && patch.userId !== existing.userId;
    const swapLearner = async (db) => {
      if (existing.userId) {
        await db.sessionParticipant.deleteMany({ where: { sessionId: id, userId: existing.userId } });
      }
      if (patch.userId) {
        await db.sessionParticipant.upsert({
          where: { sessionId_userId: { sessionId: id, userId: patch.userId } },
          create: { sessionId: id, userId: patch.userId },
          update: {},
        });
      }
    };
    const updateSession = (db) => db.session.update({
      where: { id },
      data: patch,
      include: {
        user: { select: { id: true, name: true, email: true } },
        teacher: { select: { id: true, name: true, email: true } },
        participants: {
          select: {
            userId: true,
            status: true,
            user: { select: { id: true, name: true, email: true } },
          },
        },
      },
    });
    const update = (db) => {
      if (!swapsLearner) return updateSession(db);
      if (db === prisma) return prisma.$transaction(async (tx) => { await swapLearner(tx); return updateSession(tx); });
      return swapLearner(db).then(() => updateSession(db));
    };

    const duration = sessionDurationMinutes(patch.startAt ?? existing.startAt,
      patch.endAt === undefined ? existing.endAt : patch.endAt);
    const editsBookedTime = existing.type === "ONE_ON_ONE" && changesSchedule && !shouldRefund;
    const updated = editsBookedTime
      ? await bookingTransaction(async (tx) => {
          await lockSession(tx, id);
          const current = await tx.session.findUnique({
            where: { id }, select: { status: true, startAt: true, endAt: true },
          });
          if (current?.status !== existing.status ||
              current.startAt.getTime() !== existing.startAt.getTime() ||
              current.endAt?.getTime() !== existing.endAt?.getTime()) {
            throw Object.assign(new Error("The session changed. Refresh it and try again."), { statusCode: 409 });
          }
          if (duration !== sessionDurationMinutes(existing.startAt, existing.endAt) &&
              !await adjustBookingCreditDuration(tx, id, duration)) {
            throw Object.assign(new Error("The original package cannot cover the new session duration."), { statusCode: 422 });
          }
          return update(tx);
        })
      : await update(prisma);

    const creditResults = cancellation?.refundResults || [];
    // A trial's booking follows its session's trainer and learner.
    if (patch.teacherId !== undefined || patch.userId !== undefined) await followTrialSessionQuietly({ sessionId: id });

    await audit(req.user.id, "session_update", "Session", id, {
      ...patch,
      creditResults,
    });

    try {
      const learnerIds = updated.participants?.length
        ? updated.participants.filter((p) => p.status !== "canceled").map((p) => p.userId)
        : updated.userId ? [updated.userId] : [];
      if (nextStatus === "canceled" && prevStatus !== "canceled") {
        // Not for a session that already took place.
        if (prevStatus !== "completed") await sendCancellationNotifications({
          session: updated,
          learnerIds,
          teacherId: existing.teacherId,
          canceledBy: req.user.id,
          refunded: creditResults.some((result) => result.refunded),
        });
      } else if (patch.teacherId !== undefined && patch.teacherId !== existing.teacherId) {
        await sendTeacherAssignmentNotifications({
          session: updated,
          learnerIds,
          previousTeacherId: existing.teacherId,
          teacherId: updated.teacherId,
          changedBy: req.user.id,
        });
      } else if (changesSchedule) {
        await sendSessionUpdatedNotifications({
          session: updated,
          previousStartAt: existing.startAt,
          learnerIds,
          teacherId: updated.teacherId,
        });
      }
    } catch (notificationError) {
      logger.error({ err: notificationError, sessionId: id }, "session update notifications failed");
    }

    const activeParticipants = (updated.participants || []).filter(
      (p) => p.status !== "canceled"
    );

    return res.json({
      ...updated,
      participantCount: activeParticipants.length,
      learners:
        updated.type === "GROUP" || updated.type === "TRAINING"
          ? activeParticipants.map((p) => ({ ...p.user, status: p.status }))
          : updated.user
            ? [{ ...updated.user, status: "booked" }]
            : [],
      creditResults,
    });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    logger.error({ err }, "admin.sessions.patch error");
    return res.status(500).json({ error: "Failed to update session" });
  }
});

export default router;
